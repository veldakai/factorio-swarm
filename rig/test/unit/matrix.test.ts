// Unit tests for the build matrix logic and the `swarm matrix` commands (on temporary copies only).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../../src/paths.ts';
import { listItems, parseMatrix, progress, readMatrix, setItemState, today, writeMatrix, type Matrix } from '../../src/matrix.ts';

const sample = (): Matrix => ({
  project: 'p',
  updated: '2000-01-01',
  states: ['todo', 'doing', 'done', 'blocked'],
  stages: [{ id: 's0', title: 'One', goal: 'g' }],
  tracks: [{ id: 't', title: 'T' }],
  cells: [{ track: 't', stage: 's0', items: [
    { id: 'a', title: 'A', state: 'done', note: 'old' },
    { id: 'b', title: 'B', state: 'todo' },
  ] }],
});

test('the real matrix file parses', () => {
  const m = readMatrix(path.join(ROOT, 'status/build-matrix.json'));
  assert.ok(progress(m).total > 0);
});

test('parseMatrix rejects broken input with a one-line message', () => {
  assert.throws(() => parseMatrix('{'), /not valid JSON/);
  const bad = sample();
  bad.cells[0].items[1].state = 'weird' as never;
  assert.throws(() => parseMatrix(JSON.stringify(bad)), /unknown state weird/);
  const dup = sample();
  dup.cells[0].items[1].id = 'a';
  assert.throws(() => parseMatrix(JSON.stringify(dup)), /duplicate item id a/);
  const orphan = sample();
  orphan.cells[0].track = 'zz';
  assert.throws(() => parseMatrix(JSON.stringify(orphan)), /unknown track zz/);
});

test('setItemState changes state, dates and note', () => {
  const m = sample();
  setItemState(m, 'b', 'doing', { note: 'working', today: '2026-12-19' });
  assert.deepEqual(m.cells[0].items[1], { id: 'b', title: 'B', state: 'doing', changed: '2026-12-19', note: 'working' });
  assert.equal(m.updated, '2026-12-19');
  setItemState(m, 'b', 'done', { today: '2026-12-20' });
  assert.equal(m.cells[0].items[1].note, 'working');
  setItemState(m, 'b', 'done', { note: '', today: '2026-12-20' });
  assert.equal(m.cells[0].items[1].note, undefined);
});

test('setItemState fails on unknown id or state', () => {
  assert.throws(() => setItemState(sample(), 'nope', 'done'), /unknown item nope/);
  assert.throws(() => setItemState(sample(), 'a', 'finished'), /unknown state finished/);
});

test('listItems filters by state; progress counts done', () => {
  const m = sample();
  assert.deepEqual(listItems(m, 'todo').map((l) => l.item.id), ['b']);
  assert.equal(listItems(m).length, 2);
  assert.deepEqual(progress(m), { done: 1, total: 2 });
});

test('today is YYYY-MM-DD', () => {
  assert.match(today(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(today(new Date(2026, 0, 5)), '2026-01-05');
});

test('swarm matrix set and list work on a temporary copy', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-'));
  const file = path.join(dir, 'm.json');
  writeMatrix(sample(), file);
  const swarm = (...args: string[]) => spawnSync('node', [path.join(ROOT, 'rig/src/cli.ts'), 'matrix', ...args], { env: { ...process.env, FSWARM_MATRIX: file }, encoding: 'utf8', timeout: 20_000 });
  const ok = swarm('set', 'b', 'blocked', '--note', 'waiting');
  assert.equal(ok.status, 0, ok.stderr);
  const written = fs.readFileSync(file, 'utf8');
  assert.ok(written.endsWith('}\n'));
  assert.ok(written.includes('\n  "project"'));
  const m = parseMatrix(written);
  assert.equal(m.cells[0].items[1].state, 'blocked');
  assert.equal(m.cells[0].items[1].note, 'waiting');
  assert.equal(m.updated, today());
  const list = swarm('list', '--state', 'blocked');
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /b\b.*blocked/);
  assert.doesNotMatch(list.stdout, /\ba\b.*done/);
  const bad = swarm('set', 'zz', 'done');
  assert.equal(bad.status, 1);
  assert.equal(bad.stderr.trim().split('\n').length, 1);
  assert.match(bad.stderr, /unknown item zz/);
  assert.equal(swarm('set', 'a', 'finished').status, 1);
  fs.rmSync(dir, { recursive: true });
});
