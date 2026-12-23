import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ghostSweep, rankGaps, markLinks, canMake, SWEEP_MS, TAKEN_MS, BAG_TICKS, type SweepHands } from '../../src/ghost-sweep.ts';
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
  const w = { ghosts, t: 1_000_000, looks: 0, writes: 0, opens: 0, said: [] as string[], fight: false };
  const board = { dir, message: async (_f: string, _t: string, text: string) => { w.said.push(text); return {} as never; }, orders: async () => (o.orders ?? []).map((text) => ({ text })) as never, losses: async (_a: string, f: (b: never) => unknown) => { w.writes++; return f({ anchors: [{ x: 0, y: 0 }], list: [] } as never) as never; } };
  const hands = (memory: Memory): SweepHands => ({
    self: async () => ({ position: { x: 0, y: 0 }, opened: 'none', cursor: null }),
    combat: async () => ({ tick: w.t * 60 / 1000, alerts: [], enemies: o.enemies ?? [] }) as never,
    bag: async () => {
      w.opens++;
      const bag = o.bag ?? { 'small-electric-pole': 20, 'transport-belt': 20 };
      memory.remember('inventory', 'me', Object.entries(bag).map(([name, count]) => ({ name, count })), { tick: w.t * 60 / 1000, wall: w.t });
      return bag;
    },
    look: async () => { w.looks++; return w.ghosts; },
  });
  const agent = (name: string) => { const memory = new Memory(); return ghostSweep({ agent: name, hands: hands(memory), board, memory, now: () => w.t, trouble: () => w.fight }); };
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

test('700 ghosts are ranked in no time (about 10 ms alone)', () => {
  const many = Array.from({ length: 700 }, (_, i) => (i % 2 ? g('transport-belt', (i % 100) + 0.5, Math.floor(i / 100) + 0.5) : pole((i % 90) * 1.0, 20 + i / 10)));
  const t = performance.now();
  rankGaps(many);
  const ms = performance.now() - t;
  console.log(`rankGaps, 700 ghosts: ${ms.toFixed(1)} ms`);
  assert.ok(ms < 300); // very loose: the machine is shared with the game
});

test('the bag is opened only for a place about to be offered, and remembered for two minutes', async () => {
  const empty = world([pole(0.5, 0.5, ['1,1'])], { bag: {} });
  const a = empty.agent('ada');
  for (let i = 0; i < 40; i++, empty.wait(11_000)) await a.job();
  assert.equal(empty.opens, 1, 'what the remembered bag cannot make is no reason to look again');
  const w = world([pole(0.5, 0.5, ['1,1'])]);
  const b = w.agent('bo');
  await b.job(); w.wait(11_000);
  assert.ok(await b.job());
  w.wait(BAG_TICKS / 60 * 1000);
  w.ghosts = [pole(20.5, 0.5, ['1,1'])];
  w.wait(SWEEP_MS);
  await b.job(); w.wait(11_000);
  assert.ok(await b.job());
  assert.equal(w.opens, 2, 'older than two minutes: looked at again');
});

test('a missing link with a dark part behind it ranks before poles beside dark machines', async () => {
  const link = [pole(6.5, 0.5), pole(12.5, 0.5)];
  const ghosts = [pole(50.5, 50.5, ['1,1', '2,2']), ...link, ...belts(0.5, 20.5, 2)];
  const poles = [{ position: { x: 0.5, y: 0.5 }, network: 1 }, { position: { x: 18.5, y: 0.5 }, network: 2 }, { position: { x: 30.5, y: 0.5 }, network: 2 }];
  const marked = await markLinks(ghosts, poles, async (p) => p.position.x === 30.5);
  const [first] = rankGaps(marked);
  assert.deepEqual([first!.link, first!.need['small-electric-pole']], [true, 2]);
  assert.ok((await markLinks(ghosts, poles, async () => false)).every((x) => !x.link), 'both parts have power');
  assert.ok((await markLinks(ghosts, poles.map((p) => ({ ...p, network: 1 })), async () => true)).every((x) => !x.link), 'one network: nothing is cut off');
});

test('two tries that did not close a place: left out until it changes, said once', async () => {
  const w = world([pole(0.5, 0.5, ['1,1'])]);
  const a = w.agent('ada');
  let jobs = 0;
  for (let i = 0; i < 4; i++, w.wait(TAKEN_MS)) if (await a.job()) jobs++;
  assert.equal(jobs, 2);
  assert.equal(w.said.length, 1);
  assert.match(w.said[0]!, /1 small-electric-pole at 0\.5, 0\.5/);
  w.ghosts = [pole(0.5, 0.5, ['1,1', '2,2'])];
  w.wait(SWEEP_MS);
  assert.ok(await a.job());
});

test('an empty feeding belt is not a fed one', () => {
  const at = (behind: number) => rankGaps([g('transport-belt', 0.5, 0.5, { behind, ahead: 0 })])[0]!.rank;
  assert.deepEqual([at(-1), at(0), at(1)], [2, 2, 1]);
});

test('no offer while an enemy is on the screen, however far from the place', async () => {
  const far = [{ name: 'small-biter', kind: 'unit', count: 1, distance: 40, nearest: { x: -40, y: 0 } }] as never;
  assert.equal(await world([pole(0.5, 0.5, ['1,1'])], { enemies: far }).agent('ada').job(), undefined);
});

test('a place beside one that is being worked on is still given out', async () => {
  const w = world([...belts(0.5, 0.5, 1), ...belts(0.5, 6.5, 1)]);
  assert.equal((await places(w, ['ada', 'bo', 'cy'])).length, 2);
});

test('one hour: three agents, a gap every five minutes, 80 turret ghosts, 20 that cannot be built', async () => {
  const stuck = Array.from({ length: 20 }, (_, i) => g('pipe', 10.5 + 6 * i, -20.5));
  const w = world([...turrets, ...stuck], { bag: { 'small-electric-pole': 50, pipe: 50 } }); // the 20: parts there, the place blocked
  const agents = ['ada', 'bo', 'cy'].map((n) => w.agent(n));
  const walks = new Map<string, number>();
  let built = 0, made = 0;
  let openings = 0;
  // the second hour shows what becomes of the 20 once both tries are over
  for (let s = 0; s < 7200; s += 10, w.wait(10_000)) {
    if (s === 3600) openings = w.opens;
    if (s < 3600 && s % 300 === 0) w.ghosts = [...w.ghosts, pole(0.5 + 10 * made++, 40.5, ['1,1'])];
    for (const a of agents) {
      const job = await a.job();
      if (!job) continue;
      const at = /destroyed at (-?[\d.]+), (-?[\d.]+)/.exec(job.text)!;
      const x = Number(at[1]), y = Number(at[2]);
      if (y === 40.5) { built++; w.ghosts = w.ghosts.filter((p) => !(p.x === x && p.y === y)); }
      else walks.set(`${x},${y}`, (walks.get(`${x},${y}`) ?? 0) + 1);
    }
  }
  console.log(`one hour: ${openings} inventory openings, ${built}/${made} gaps built, ${[...walks.values()].reduce((a, b) => a + b, 0)} walks to the 20, ${w.said.length} board lines`);
  assert.equal(built, made);
  assert.ok(openings <= 20, `${openings} openings`);
  assert.ok(w.said.length >= 1 && w.said.length <= 3, `${w.said.length} board lines`);
  assert.equal(w.said.join().match(/1 pipe at/g)!.length, 20, 'each place said once');
  assert.equal(walks.size, 20);
  assert.ok([...walks.values()].every((n) => n === 2), 'no walk to a place given up');
});
