// Unit tests for the loader's incremental reading: offsets, half-written lines, truncated and replaced
// files, the stat cache, which rows are written again, and the pause between passes.
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { rowMemory, stamped, tail } from '../../../obs/incremental.ts';
import { MAX_PAUSE_MS, nextPause, statements } from '../../../obs/loader.ts';
import { TABLES } from '../../../obs/rows.ts';
import { USAGE_EVERY_MS, usageNow } from '../../../obs/env.ts';
import { isRunning } from '../../src/proc.ts';

function scratch(t: { after: (f: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-inc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'f.jsonl');
}
const lines = () => {
  const fed: string[] = [];
  return { fed, read: tail<string[]>(() => [], (s, text) => { fed.push(text); s.push(...text.split('\n').filter(Boolean)); }) };
};

test('tail reads only what was appended and nothing from an unchanged file', (t) => {
  const f = scratch(t), { fed, read } = lines();
  fs.writeFileSync(f, 'a\nb\n');
  const first = read(f);
  assert.deepEqual(first.state, ['a', 'b']);
  assert.equal(read(f).version, first.version);
  fs.appendFileSync(f, 'c\n');
  assert.deepEqual(read(f).state, ['a', 'b', 'c']);
  assert.deepEqual(fed, ['a\nb\n', 'c\n']);
});

test('tail leaves a half-written last line until its newline', (t) => {
  const f = scratch(t), { fed, read } = lines();
  fs.writeFileSync(f, 'a\n{"half":');
  assert.deepEqual(read(f).state, ['a']);
  fs.appendFileSync(f, '1}\n');
  assert.deepEqual(read(f).state, ['a', '{"half":1}']);
  assert.deepEqual(fed, ['a\n', '{"half":1}\n']);
});

test('tail starts over on a truncated, a rewritten and a replaced file', (t) => {
  const f = scratch(t), { read } = lines();
  fs.writeFileSync(f, 'aaaa\nbbbb\n');
  read(f);
  fs.writeFileSync(f, 'c\n'); // truncated
  assert.deepEqual(read(f).state, ['c']);
  fs.writeFileSync(f, 'dddd\neeee\n'); // same inode, longer, other bytes before the old offset
  assert.deepEqual(read(f).state, ['dddd', 'eeee']);
  fs.writeFileSync(f + '.new', 'dddd\neeee\nffff\n');
  fs.renameSync(f + '.new', f); // another inode
  assert.deepEqual(read(f).state, ['dddd', 'eeee', 'ffff']);
});

test('tail reads a file whose state was let go from the start', (t) => {
  const f = scratch(t);
  let keep = true;
  const read = tail<string[]>(() => [], (s, text) => s.push(text), () => keep);
  fs.writeFileSync(f, 'a\n');
  read(f);
  keep = false;
  fs.appendFileSync(f, 'b\n');
  assert.deepEqual(read(f).state, ['a\nb\n']);
});

test('tail keeps lines and characters whole across read chunks', (t) => {
  const f = scratch(t), { read } = lines();
  const long = 'é'.repeat((4 << 20) / 2 + 5);
  fs.writeFileSync(f, `x\n${long}\ny\n`);
  const got = read(f).state;
  assert.equal(got.length, 3);
  assert.equal(got[1], long);
});

test('stamped loads again only when size or mtime changed', (t) => {
  const f = scratch(t);
  let loads = 0;
  const get = stamped((p) => { loads++; return fs.readFileSync(p, 'utf8'); });
  fs.writeFileSync(f, 'a');
  assert.equal(get(f), 'a');
  assert.equal(get(f), 'a');
  assert.equal(loads, 1);
  fs.writeFileSync(f, 'ab');
  assert.equal(get(f), 'ab');
  assert.equal(loads, 2);
});

test('only new or changed rows are written, and a failed table is offered again', () => {
  const m = rowMemory();
  const row = (id: string, ord: number) => ({ id, title: id, ord });
  assert.equal(m.delta(TABLES.track, [row('a', 0), row('b', 1)]).rows.length, 2);
  assert.equal(m.delta(TABLES.track, [row('a', 0)]).rows.length, 1); // not committed: again
  m.commit('track');
  assert.equal(m.delta(TABLES.track, [row('a', 0)]).changed, false); // equal content in a new object
  assert.deepEqual(m.delta(TABLES.track, [row('a', 2), row('c', 1)]).rows.map((r) => r.id), ['a', 'c']);
  assert.equal(m.delta(TABLES.track, [], true).changed, true); // with exact, a row that is gone is a change
  m.forget('track');
  assert.equal(m.delta(TABLES.track, [row('a', 0)]).rows.length, 1);
});

test('statements: an unchanged pass lists the table with no SQL; a scoped prune keeps the whole changed scope', () => {
  const m = rowMemory();
  const goal = (trace_id: string, goal_id: string) => ({ trace_id, goal_id, status: 's', reason: null });
  const rows = [goal('t1', 'a'), goal('t1', 'b'), goal('t2', 'c')];
  assert.ok(statements({ goal_result: rows }, m).some(([, sql]) => sql.includes('goal_result-pruned')));
  m.commit('goal_result');
  assert.deepEqual(statements({ goal_result: rows }, m), [['goal_result', '']]);
  const prune = statements({ goal_result: [rows[0], rows[2]] }, m).at(-1)![1];
  assert.match(prune, /'t1', 'a'/);
  assert.doesNotMatch(prune, /t2/);
});

test('the pause doubles while nothing is new, up to the cap, and news resets it', () => {
  assert.equal(nextPause(20_000, 20_000, false), 40_000);
  assert.equal(nextPause(30_000, 30_000, false), MAX_PAUSE_MS);
  assert.equal(nextPause(MAX_PAUSE_MS, 30_000, false), MAX_PAUSE_MS);
  assert.equal(nextPause(MAX_PAUSE_MS, 30_000, true), 30_000);
});

test('client usage is sampled again after its interval or when the processes change', async () => {
  let samples = 0;
  const sample = async () => { samples++; return []; };
  const a = [{ agent: 'a1', pid: 1 }];
  await usageNow(a, sample, 1000);
  await usageNow(a, sample, 1000 + USAGE_EVERY_MS - 1);
  assert.equal(samples, 1);
  await usageNow(a, sample, 1000 + USAGE_EVERY_MS);
  assert.equal(samples, 2);
  await usageNow([{ agent: 'a1', pid: 2 }], sample, 1000 + USAGE_EVERY_MS);
  assert.equal(samples, 3);
});

test('isRunning: a gone process is not running; a live one is matched by its command', () => {
  assert.equal(isRunning(2 ** 22, 'node'), false);
  assert.equal(isRunning(process.pid, 'node'), true);
  assert.equal(isRunning(process.pid, 'no-such-command'), false);
});
