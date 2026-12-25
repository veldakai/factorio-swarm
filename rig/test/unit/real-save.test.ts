// Unit: swarm lab real-save names the read that throws a client out, with a fake game: the log line comes LAG ms after the checksum.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CRC_MS, hunt, labArgs, newestSave, readsOf, recorded, sweep, type Lab, type Step } from '../../src/real-save.ts';

const LAG = 700;
/** A game whose client a bad read breaks; the next checksum shows it. once: that read breaks it the first time only. */
function game(bad: string[], once: string[] = []) {
  const g = { clock: 0, broken: false, due: Infinity, ran: [] as string[], joins: 0, crcs: 0 };
  const step = (name: string): Step => ({ name, run: async () => {
    g.clock += 20; g.ran.push(name);
    if (bad.includes(name) || (once.includes(name) && g.ran.filter((n) => n === name).length === 1)) g.broken = true;
    return { name, ok: true, ms: 20, bytes: 1 };
  } });
  const lab: Lab = {
    crc: async () => { g.crcs++; if (g.broken) g.due = Math.min(g.due, g.clock + LAG); },
    dropped: () => (g.clock >= g.due ? 'received playerDesynced' : undefined),
    rejoin: async () => { g.joins++; g.broken = false; g.due = Infinity; },
    sleep: async (ms) => { g.clock += ms; }, now: () => g.clock, say: () => {},
  };
  return { g, lab, steps: (names: string[]) => names.map(step) };
}

test('clean reads: a checksum after each, none named, the client never joins again', async () => {
  const { g, lab, steps } = game([]);
  const r = await hunt(steps(['a', 'b', 'c']), lab);
  assert.deepEqual([r.culprits, r.unsure, r.outcomes.length, g.joins], [[], [], 3, 0]);
  assert.ok(g.crcs >= 4 && g.clock >= CRC_MS, 'the last one is waited for');
});

test('the culprit is named although others ran before the log told, and the rest still run', async () => {
  const names = ['a', 'b', 'bad', 'c', 'd', 'e', 'f', 'g', 'h'], { g, lab, steps } = game(['bad']);
  const r = await hunt(steps(names), lab);
  assert.deepEqual(r.culprits.map((c) => c.name), ['bad']);
  assert.deepEqual(r.unsure, []);
  assert.deepEqual(r.outcomes.map((o) => o.name), names);
  assert.equal(g.ran.filter((n) => n === 'bad').length, 2, 'seen twice');
  assert.equal(g.broken, false, 'the client is whole again at the end');
});

test('two culprits, one of them the last read: both named; at the next place neither runs again', async () => {
  const { g, lab, steps } = game(['bad', 'worse']), named = new Set<string>();
  const r = await hunt(steps(['a', 'bad', 'b', 'worse']), lab, named);
  assert.deepEqual(r.culprits.map((c) => c.name).sort(), ['bad', 'worse']);
  const before = g.ran.length;
  await hunt(steps(['a', 'bad', 'worse']), lab, named);
  assert.deepEqual(g.ran.slice(before), ['a']);
});

test('a desync that none of the reads repeats alone is reported, not swallowed', async () => {
  const { lab, steps } = game([], ['odd']);
  const r = await hunt(steps(['a', 'odd']), lab);
  assert.deepEqual(r.culprits, []);
  assert.deepEqual(r.unsure.map((u) => u.names.sort()), [['a', 'odd']]);
});

test('the newest whole save is taken, never one that is being written', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-saves-'));
  try {
    assert.throws(() => newestSave(dir), /no save/);
    for (const [f, at] of [['_autosave1.zip', 100], ['_autosave2.zip', 300], ['first.zip', 200], ['_autosave3.tmp.zip', 400], ['notes.txt', 500]] as const) { fs.writeFileSync(path.join(dir, f), 'x'); fs.utimesSync(path.join(dir, f), at, at); }
    assert.equal(newestSave(dir), path.join(dir, '_autosave2.zip'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the reads of a file: a .lua file is one query, a module gives its default, anything else is refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-reads-'));
  try {
    fs.writeFileSync(path.join(dir, 'one.lua'), 'return 1');
    fs.writeFileSync(path.join(dir, 'two.ts'), "export default [{ name: 'x', run: async () => 1 }, { name: 'y', run: async () => 2 }];");
    fs.writeFileSync(path.join(dir, 'none.ts'), 'export const a = 1;');
    assert.deepEqual((await readsOf(path.join(dir, 'one.lua'))).map((r) => r.name), ['one.lua']);
    assert.deepEqual((await readsOf(path.join(dir, 'two.ts'))).map((r) => r.name), ['x', 'y']);
    await assert.rejects(readsOf(path.join(dir, 'none.ts')), /default export/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('options: defaults, --only needs a file, the bounds of --spots, an unknown one', () => {
  assert.deepEqual(labArgs({}), { save: undefined, server: 'first', run: undefined, only: false, spots: 8 });
  assert.equal(labArgs({ run: 'f.ts', only: true, spots: '1' }).spots, 1);
  for (const bad of [{ only: true }, { spots: '0' }, { spots: '9' }, { sopts: '3' }] as Record<string, string | true>[]) assert.throws(() => labArgs(bad));
});

test('a killed run leaves nothing: what it started is removed, a run that lives is left alone, a starting client is waited for', async () => {
  const done: string[] = [];
  const owners: Record<string, { owner?: number }> = { 'rsv-dead': { owner: 1 }, 'rsv-live': { owner: 2 }, 'rsv-old': {}, 'rsv-oldup': {} };
  await sweep({
    servers: () => [...Object.keys(owners), 'rsv-foreign', 'first'],
    clients: () => ['rsv-dead', 'rsv-live', 'rsv-old', 'rsv-orphan', 'rsv-orphanup', 'mira'],
    marker: (n) => owners[n], alive: (pid) => pid === 2,
    serverRunning: (n) => n !== 'rsv-old', clientRunning: (n) => n === 'rsv-dead' || n === 'rsv-orphanup',
    stopClient: async (n) => { done.push('client ' + n); }, discard: async (n) => { done.push('server ' + n); },
  }, () => {});
  assert.deepEqual(done, ['client rsv-dead', 'server rsv-dead', 'client rsv-old', 'server rsv-old', 'client rsv-orphan']);
  let written = false;
  const start = new Promise<void>(() => {});
  setTimeout(() => { written = true; }, 150);
  await recorded(start, () => written, 5000);
  assert.ok(written);
});
