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
import { Details, factsOf, MAX_DETAILS, merge, WRITE_EVERY_MS } from '../../src/details.ts';
import { lossTracker, planOf, rebuildText } from '../../src/losses.ts';
import { rebuildTool, underAttack, ENEMY_TILES, HIT_MS } from '../../src/rebuild.ts';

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
  let built = 0;
  const all = await s.board.losses('kit', (b) => b.list), lost = all.reduce((a, l) => (l.x > a!.x ? l : a), all[0]), east = lost!.x;
  const c = { tick: 10_000, enemies: [] as unknown[], alerts: [] as unknown[] };
  const h = { self: async () => ({ crafting: [] }), craft: async () => ({ ok: true }), nearby: async () => [],
    looks: { combat: async () => c, inventory: async () => ({ ok: true, value: [{ name: lost!.name, count: 50 }] }), changed: () => {} } };
  const tool = rebuildTool(s.board, 'kit', (async () => { built++; return { ok: false, reason: 'x', placed: [], already: [], rotated: [], missing: {}, failed: [] }; }) as never);
  const call = async (x = 3) => (await tool.run(h as never, { x, y: 1, radius: 10 }) as { reason: string }).reason;
  // a hit of a moment ago, with the longest to wait
  assert.match(await call(), /still under attack: .* was hit 0 s ago\. Wait at most 8 s/);
  s.clock.t += HIT_MS - 1;
  assert.match(await call(), /still under attack/);
  // an enemy seen within ENEMY_TILES: named with its place
  s.clock.t += 1;
  c.enemies = [{ name: 'small-biter', count: 3, nearest: { x: lost!.x + ENEMY_TILES, y: lost!.y } }];
  assert.match(await call(), /3 small-biter at .*at most 30 s/);
  // an alert that stays listed is no hit, and an enemy beyond the range does not count: it builds
  c.enemies = [{ name: 'small-biter', count: 3, nearest: { x: east + ENEMY_TILES + 1, y: lost!.y } }];
  c.alerts = [{ type: 'entity_under_attack', name: 'pipe', x: lost!.x, y: lost!.y, tick: c.tick - HIT_MS * 60 / 1000 }];
  assert.equal(built, 0);
  const said = await call();
  assert.equal(built, 1, said);
  assert.match(await call(90), /no open loss/);
  s.end();
});

test('a loss that stands as a ghost the robots build is left to them: not reserved, not built by hand', async () => {
  const s = setup();
  await lossTracker({ board: s.board, agent: 'mira', memory: builder(), read: s.read, now: () => s.clock.t }).scan();
  const list = await s.board.losses('kit', (b) => b.list);
  const items = Object.entries(list.reduce((m, l) => ({ ...m, [l.name]: 99 }), {} as Record<string, number>)).map(([name, count]) => ({ name, count }));
  const view = { ports: [{ name: 'roboport', position: { x: 0, y: 0 }, construction: 55, logistic: 25, network: 1, on: true }], chests: [], networks: [{ id: 1, construction: { free: 5, all: 5 }, logistic: { free: 0, all: 0 }, items }], omitted: { ports: 0, chests: 0 } };
  let built = 0;
  const h = { self: async () => ({ crafting: [] }), craft: async () => ({ ok: true }),
    nearby: async () => list.map((l) => ({ ghost: l.name, position: { x: l.x, y: l.y } })), openMap: async () => ({ ok: true }), closeMap: async () => {},
    looks: { p: { bridge: { raw: async () => ({ ok: true, result: JSON.stringify(view) }) }, name: 'kit' }, combat: async () => ({ tick: 10_000, enemies: [], alerts: [] }), changed: () => {} } };
  const r = await rebuildTool(s.board, 'kit', (async () => { built++; }) as never).run(h as never, { x: 3, y: 1, radius: 20 }) as { ok: boolean; reason: string };
  assert.deepEqual([r.ok, built], [false, 0]);
  assert.match(r.reason, /left to your construction robots .* call again in 120 s/);
  assert.equal((await s.board.losses('kit', (b) => b.list)).filter((l) => l.by || l.done).length, 0);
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

test('a recipe set by hand is kept, the newest one wins, and a later look beats it', async () => {
  const s = setup();
  const m = builder();
  const at = { x: 4.5, y: 0.5 }, machine = { name: 'assembling-machine-1', position: at };
  const recipe = (store: Details) => store.lookup()(machine.name, at)?.recipe;
  m.remember('recipe', '4.5,0.5', { ...machine, recipe: 'copper-cable' }, { tick: 20, wall: 0 });
  // a teammate's look around, later but showing no recipe, is in the store first
  const d = new Details(s.dir);
  await new Details(s.dir).add([{ name: machine.name, ...at, recipe: 'iron-gear-wheel', tick: 10 }], 100);
  await new Details(s.dir).add([{ name: machine.name, ...at, direction: 0, tick: 30 }], 100);
  await d.add(factsOf(m), 100);
  assert.equal(recipe(d), 'copper-cable');
  m.remember('at', 'x', { ...machine, recipe: 'pipe' }, { tick: 40, wall: 0 });
  await new Details(s.dir).add(factsOf(m), 100);
  assert.equal(recipe(new Details(s.dir)), 'pipe');
  s.end();
});

test('the store is written at most every ten seconds, what waits is seen at once, and a full one stays under 100 KB', async () => {
  const s = setup();
  let t = 0;
  const d = new Details(s.dir, MAX_DETAILS, () => t);
  const fact = (n: number) => ({ name: 'assembling-machine-1', x: -1000.5 - n, y: -1000.5, direction: 12, recipe: 'electronic-circuit', tick: 10_000_000 + n });
  await d.add([fact(0)], 20_000_000);
  t = WRITE_EVERY_MS - 1;
  await d.add([fact(1)], 20_000_000);
  const onDisk = () => !!new Details(s.dir).lookup()(fact(1).name, fact(1));
  assert.equal(onDisk(), false);
  assert.ok(d.lookup()(fact(1).name, fact(1)));
  t = WRITE_EVERY_MS;
  await d.add([], 20_000_000);
  assert.equal(onDisk(), true);
  t = 2 * WRITE_EVERY_MS;
  await d.add(Array.from({ length: MAX_DETAILS }, (_, n) => fact(n)), 20_000_000);
  const size = fs.statSync(path.join(s.dir, 'layout.json')).size;
  assert.ok(size < 100_000, `${size}`);
  s.end();
});

/** One lost drill; build_plan is told what to refuse, the characters on the spot are read before and after it. */
async function drillRun(reason: string, characters: [boolean, boolean], entry: object = {}) {
  const s = setup();
  await s.board.losses('mira', (b) => { b.list.push({ name: 'electric-mining-drill', kind: 'mining-drill', x: 1.5, y: 1.5, direction: 0, tick: 1, at: 0, ...entry }); });
  let reads = 0, built = 0;
  const h = {
    nearby: async () => (characters[reads++] ? [{ name: 'character' }] : []), self: async () => ({ crafting: [] }), craft: async () => ({ ok: true }),
    looks: { combat: async () => ({ tick: 0, enemies: [], alerts: [] }), inventory: async () => ({ ok: true, value: [{ name: 'electric-mining-drill', count: 1 }] }), changed: () => {} },
  };
  const build = (async () => { built++; return { ok: false, reason: 'x', placed: [], already: [], rotated: [], missing: {}, failed: [{ index: 0, name: 'electric-mining-drill', position: { x: 1.5, y: 1.5 }, reason }] }; }) as never;
  await rebuildTool(s.board, 'kit', build).run(h as never, { x: 1.5, y: 1.5, radius: 3 });
  const [l] = await s.board.losses('kit', (b) => b.list);
  s.end();
  return { l: l!, built };
}

test('no ore closes a drill only when no character was on its spot, before and after', async () => {
  const no = 'no ore under it that this drill mines';
  assert.equal((await drillRun(no, [false, false])).l.closed, `not possible: ${no}`);
  for (const who of [[true, false], [false, true], [true, true]] as [boolean, boolean][]) {
    const { l } = await drillRun(no, who);
    assert.ok(!l.done && !l.tried && l.pauses === 1, `${who}`);
  }
});

test('rebuild_losses called there takes up what was given up, for one try', async () => {
  const { l, built } = await drillRun('stuck', [false, false], { left: true, tried: ['mira', 'kit'], gaveUp: 2 });
  assert.equal(built, 1);
  assert.ok(!l.left && !l.done && !l.gaveUp);
  const again = await drillRun('the game does not allow it there', [false, false], { left: true, tried: ['mira', 'kit'] });
  assert.ok(again.built === 1 && again.l.left);
});

test('under attack compares world positions: an enemy far from 0,0 counts by where it is, not by how far it is from the character', () => {
  const lost = [{ name: 'gun-turret', x: 1000, y: -800, at: 0 }] as never;
  const c = (nearest: { x: number; y: number }, distance: number) => ({ tick: 0, alerts: [], enemies: [{ name: 'small-biter', kind: 'unit', count: 1, distance, nearest }] }) as never;
  assert.match(underAttack(c({ x: 1005, y: -800 }, 900), lost, 1e6)!, /small-biter at 1005, -800/);
  assert.equal(underAttack(c({ x: 5, y: 0 }, 5), lost, 1e6), undefined);
});
