import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ghostSweep, rankGaps, canMake, SWEEP_MS, TAKEN_MS, type SweepHands } from '../../src/ghost-sweep.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { Memory } from '../../../rig/src/memory.ts';
import type { GapGhost } from '../../../rig/src/ghost-gaps.ts';
import type { Combat } from '../../../rig/src/combat.ts';

const g = (name: string, x: number, y: number, more: Partial<GapGhost> = {}): GapGhost => ({ name, type: name === 'small-electric-pole' ? 'electric-pole' : name, x, y, direction: 4, ...more });
const pole = (x: number, y: number, dark: string[] = []) => g('small-electric-pole', x, y, dark.length ? { dark } : {});
const belts = (x: number, y: number, n: number) => Array.from({ length: n }, (_, i) => g('transport-belt', x + i, y, { behind: i === 0 ? 4 : -1, ahead: i === n - 1 ? 0 : -1 }));
/** The four cases of the night: three poles at the power plant, one belt, three belts, one pole. */
const night = () => [
  pole(0.5, 0.5, ['1,1', '3,1', '5,1']), pole(6.5, 0.5, ['7,1', '9,1']), pole(12.5, 0.5, ['13,1', '15,1', '17,1', '19,1', '21,1']),
  ...belts(-78.5, 112.5, 1), ...belts(-85.5, 101.5, 3), pole(40.5, 60.5, ['41,61']),
];
const turrets = Array.from({ length: 80 }, (_, i) => g('gun-turret', 100 + 3 * i, 30, { type: 'ammo-turret' }));

function world(ghosts: GapGhost[], o: { orders?: string[]; bag?: Record<string, number>; enemies?: Combat['enemies'] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-'));
  const w = { ghosts, t: 1_000_000, looks: 0, writes: 0, fight: false };
  const board = { dir, orders: async () => (o.orders ?? []).map((text) => ({ text })) as never, losses: async (_a: string, f: (b: never) => unknown) => { w.writes++; return f({ anchors: [{ x: 0, y: 0 }], list: [] } as never) as never; } };
  const hands: SweepHands = {
    self: async () => ({ position: { x: 0, y: 0 }, opened: 'none', cursor: null }),
    combat: async () => ({ tick: w.t * 60 / 1000, alerts: [], enemies: o.enemies ?? [] }) as never,
    bag: async () => o.bag ?? { 'small-electric-pole': 20, 'transport-belt': 20 },
    look: async () => { w.looks++; return w.ghosts; },
  };
  const agent = (name: string) => ghostSweep({ agent: name, hands, board, memory: new Memory(), now: () => w.t, trouble: () => w.fight });
  return Object.assign(w, { agent, wait: (ms: number) => { w.t += ms; } });
}
const places = async (w: ReturnType<typeof world>, names: string[]) => {
  const got: string[] = [];
  const agents = names.map((n) => w.agent(n));
  for (let round = 0; round < 6; round++, w.wait(11_000)) for (const a of agents) { const j = await a.job(); if (j) got.push(j.text); }
  return got;
};

test('the gaps of the night come first, each to one agent only, past a drawing of 80 turrets', async () => {
  const w = world([...turrets, ...night()]);
  const got = await places(w, ['ada', 'bo', 'cy']);
  assert.equal(got.length, 4);
  assert.match(got[0]!, /3 small-electric-pole destroyed .* 10 machines beside have no power/);
  assert.match(got[1]!, /1 small-electric-pole/);
  assert.match(got.join(), /1 transport-belt destroyed at -78.5, 112.5/);
  assert.match(got.join(), /3 transport-belt destroyed at -84.5, 101.5/);
  assert.equal(w.looks, 1);
  assert.equal(w.writes, 1);
});

test('ranking: dark poles, then breaks in a fed belt, then the rest; long runs are left', () => {
  const r = rankGaps([pole(50.5, 50.5), ...belts(0.5, 10.5, 20), ...belts(0.5, 0.5, 5), pole(80.5, 80.5, ['1,1'])]);
  assert.deepEqual(r.map((x) => x.rank), [0, 1, 2]);
});

test('a quiet base: one look each five minutes for the team, no job and no walk', async () => {
  const w = world([]);
  const a = w.agent('ada'), b = w.agent('bo');
  assert.equal(await a.job(), undefined);
  w.wait(11_000);
  assert.equal(await b.job(), undefined);
  assert.equal(w.looks, 1);
  w.wait(SWEEP_MS);
  await a.job();
  assert.equal(w.looks, 2);
});

test('after a fight the next quiet call looks at once; during it nothing is done', async () => {
  const w = world([]);
  const a = w.agent('ada');
  await a.job();
  w.fight = true; w.wait(11_000);
  assert.equal(await a.job(), undefined);
  assert.equal(w.looks, 1);
  w.fight = false; w.wait(11_000);
  await a.job();
  assert.equal(w.looks, 2);
});

test('a place given out is not given again before TAKEN_MS; enemies in sight and an empty bag give nothing', async () => {
  const w = world([pole(0.5, 0.5, ['1,1'])]);
  assert.equal((await places(w, ['ada'])).length, 1);
  w.wait(TAKEN_MS - 80_000);
  assert.equal(await w.agent('bo').job(), undefined);
  w.wait(80_000);
  assert.ok(await w.agent('cy').job());
  assert.equal(await world([pole(0.5, 0.5)], { enemies: [{ name: 'small-biter', kind: 'unit', count: 1, distance: 9, nearest: { x: 5, y: 5 } }] as never }).agent('ada').job(), undefined);
  assert.equal(await world([pole(0.5, 0.5)], { bag: {} }).agent('ada').job(), undefined);
});

test('under an order: a small gap within 40 tiles is closed on the way, a far or big one is not', async () => {
  const near = world([pole(30.5, 0.5, ['1,1'])], { orders: ['build the mall'] });
  assert.equal(await near.agent('ada').job(), undefined);
  near.wait(11_000);
  assert.match((await near.agent('ada').offer())!, /on the way.*build_ghosts/);
  assert.equal(await world([pole(41.5, 0.5)], { orders: ['x'] }).agent('ada').offer(), undefined);
  assert.equal(await world(belts(0.5, 0.5, 5).concat(pole(0.5, 2.5)), { orders: ['attack the nest'] }).agent('ada').offer(), undefined);
});

test('parts: in the bag or made by hand from it', () => {
  const r = loadGameData().recipes;
  assert.equal(canMake({ 'small-electric-pole': 3 }, { wood: 2, 'copper-plate': 2 }, r), true);
  assert.equal(canMake({ 'transport-belt': 3 }, { 'iron-plate': 2 }, r), false);
});

test('700 ghosts are ranked well within 60 ms', () => {
  const many = Array.from({ length: 700 }, (_, i) => (i % 2 ? g('transport-belt', (i % 100) + 0.5, Math.floor(i / 100) + 0.5) : pole((i % 90) * 1.0, 20 + i / 10)));
  const t = performance.now();
  rankGaps(many);
  const ms = performance.now() - t;
  console.log(`rankGaps, 700 ghosts: ${ms.toFixed(1)} ms`);
  assert.ok(ms < 60);
});
