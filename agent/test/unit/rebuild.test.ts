// The case of the night: a belt round a corner, an underground pair, an assembler with its recipe and inserters are destroyed
// and the team rebuilds them from what its builder knew. The building itself (rebuild_losses) is checked live.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LossRead, Lost } from '../../../rig/src/losses.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { Details, factsOf, merge } from '../../src/details.ts';
import { lossTracker, planOf, QUIET_MS, rebuildText } from '../../src/losses.ts';
import { rebuildTool } from '../../src/rebuild.ts';

const thing = (name: string, x: number, y: number, direction: number, more: { recipe?: string; underground?: 'input' | 'output' } = {}) => ({ name, x, y, direction, ...more });
const LINE = [
  thing('transport-belt', 0.5, 0.5, 4), thing('transport-belt', 1.5, 0.5, 8), thing('transport-belt', 1.5, 1.5, 8), // a corner
  thing('underground-belt', 1.5, 2.5, 8, { underground: 'input' }), thing('underground-belt', 1.5, 5.5, 8, { underground: 'output' }),
  thing('inserter', 2.5, 0.5, 12), thing('assembling-machine-1', 4.5, 0.5, 0, { recipe: 'iron-gear-wheel' }), thing('inserter', 6.5, 0.5, 12),
];
const kind = (name: string) => (name.startsWith('assembling') ? 'assembling-machine' : name);

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rebuild-')), clock = { t: 1_000_000 };
  const board = new Board(dir, { now: () => clock.t });
  const lost: Lost[] = [...LINE, thing('inserter', 8.5, 0.5, 0)].map((t) => ({ name: t.name, x: t.x, y: t.y, kind: kind(t.name), tick: 500 }));
  const hot: { x: number; y: number }[] = [];
  const read = async (): Promise<LossRead> => ({ tick: 1000, position: { x: 0, y: 0 }, lost, hot, places: [] });
  return { dir, board, clock, hot, read, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** The builder's own memory of what it put down (rig/src/routines/build-plan.ts notes these). */
function builder(): Memory {
  const m = new Memory();
  for (const { x, y, ...t } of LINE) m.remember('built', `${x},${y}`, { ...t, position: { x, y } }, { tick: 10, wall: 0 });
  return m;
}

test('a teammate that never saw the line gets it back from what its builder knew; the unknown part is named', async () => {
  const s = setup();
  await lossTracker({ board: s.board, agent: 'mira', memory: builder(), read: s.read, now: () => s.clock.t }).scan();
  const list = await s.board.losses('kit', (b) => b.list);
  const plan = planOf(list);
  assert.equal(plan.entries.length, LINE.length);
  const by = (x: number, y: number) => plan.entries.find((e) => e.x === x && e.y === y)!;
  assert.deepEqual([by(0.5, 0.5).direction, by(1.5, 0.5).direction, by(1.5, 1.5).direction], ['east', 'south', 'south']);
  assert.deepEqual([by(1.5, 2.5).underground, by(1.5, 5.5).underground], ['input', 'output']);
  assert.equal(by(4.5, 0.5).recipe, 'iron-gear-wheel');
  assert.equal(by(2.5, 0.5).direction, 'west');
  assert.deepEqual(plan.unknown.map((l) => [l.x, l.y]), [[8.5, 0.5]]);
  const text = rebuildText(list);
  assert.match(text, /1 assembling-machine-1 \(iron-gear-wheel\)/);
  assert.match(text, /call rebuild_losses with x \d+, y \d+, radius \d+/);
  assert.match(text, /not known: inserter at 8.5, 0.5/);
  assert.ok(text.length < 900, `${text.length}`);
  s.end();
});

test('a place under attack is left until it is quiet', async () => {
  const s = setup();
  s.hot.push({ x: 3, y: 1 });
  await lossTracker({ board: s.board, agent: 'mira', memory: builder(), read: s.read, now: () => s.clock.t }).scan();
  const tool = rebuildTool(s.board, 'kit');
  const call = () => tool.run({} as never, { x: 3, y: 1, radius: 10 });
  assert.match((await call() as { reason: string }).reason, /still under attack/);
  s.clock.t += QUIET_MS - 1;
  assert.match((await call() as { reason: string }).reason, /still under attack/);
  assert.match((await tool.run({} as never, { x: 90, y: 90, radius: 3 }) as { reason: string }).reason, /no open loss/);
  s.end();
});

test('a later look adds to what is known, another thing on the tile replaces it, and the oldest go first', async () => {
  const s = setup();
  const m = builder();
  m.remember('around', 'a', { entities: [{ name: 'assembling-machine-1', position: { x: 4.5, y: 0.5 }, direction: 0 }, { name: 'iron-ore', position: { x: 9, y: 9 }, direction: 0 }] }, { tick: 20, wall: 0 });
  const store = new Map();
  merge(store, factsOf(m));
  assert.equal(store.get('4.5,0.5').recipe, 'iron-gear-wheel');
  assert.equal(store.get('9,9'), undefined);
  merge(store, [{ name: 'transport-belt', x: 4.5, y: 0.5, direction: 4, tick: 30 }]);
  assert.equal(store.get('4.5,0.5').recipe, undefined);
  const d = new Details(s.dir, 2);
  await d.add([1, 2, 3].map((n) => ({ name: 'inserter', x: n, y: 0, direction: 4, tick: n })), 100);
  const get = d.lookup();
  assert.deepEqual([1, 2, 3].map((n) => !!get('inserter', { x: n, y: 0 })), [false, true, true]);
  await d.add([], 2); // a tick from the future is another game's
  assert.equal(d.lookup()('inserter', { x: 3, y: 0 }), undefined);
  s.end();
});
