// Unit: three faults seen in play. Long-handed inserters are placed with their reach; a drawn ghost that cannot be built is left
// for an hour with one chat line; a name the game does not have is answered with what stands there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { placeInserter, INSERTERS, armReach, type InserterHands } from '../../../rig/src/build.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { buildGhostsTool, ghostsLine } from '../../src/ghosts-tool.ts';
import { ghostSweep, TAKEN_MS, GIVEN_UP_MS, SWEEP_MS } from '../../src/ghost-sweep.ts';
import { Board } from '../../src/board.ts';
import { unbuildable, useUnbuildable, currentOrder, namedIn, tilesTo, AGAIN_MS, LASTING_MS, OTHER_GAME_TICKS } from '../../src/unbuildable.ts';
import { nearTarget } from '../../src/near.ts';
import { defaultTools, type Tool } from '../../src/tools.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'faults-'));

test('place_inserter offers every inserter item', () => {
  const spec = defaultTools().specs().find((s) => s.name === 'place_inserter')!;
  assert.deepEqual((spec.input_schema as unknown as { properties: { item: { enum: string[] } } }).properties.item.enum, [...INSERTERS]);
  assert.ok(INSERTERS.includes('long-handed-inserter') && armReach('fast-inserter') === 1);
});

test('a long-handed inserter is checked two tiles behind and two in front; one tile is wrong for it', async () => {
  const run = async (item: string, reach: number) => {
    let picked = 0;
    const ends = { pickup: { x: 10.5 - reach, y: 5.5 }, drop: { x: 10.5 + reach, y: 5.5 } };
    const h = { name: 'a', place: async () => ({ ok: true, entity: { name: item, position: { x: 10.5, y: 5.5 } } }), closeGui: async () => ({ ok: true }), select: async () => ({ ok: true }),
      pickUpEntity: async () => { picked++; return { ok: true }; }, releaseAll: async () => {}, clearCursor: async () => {},
      bridge: { raw: async () => ({ ok: true, result: JSON.stringify(ends) }) } } as unknown as InserterHands;
    return { r: await placeInserter(h, { at: { x: 10.5, y: 5.5 }, carries: 'east', item }), picked };
  };
  const long = await run('long-handed-inserter', 2);
  assert.deepEqual([long.r.ok, long.r.ok && long.r.pickupTile, long.r.ok && long.r.dropTile], [true, { x: 8, y: 5 }, { x: 12, y: 5 }]);
  assert.equal((await run('fast-inserter', 1)).r.ok, true);
  const bad = await run('long-handed-inserter', 1);
  assert.deepEqual([bad.r.ok, bad.picked], [false, 1]);
});

const DRILL = { name: 'electric-mining-drill', x: -236.5, y: 98.5 };
const ghostOf = (g: { name: string; x: number; y: number }) => ({ name: 'entity-ghost', type: 'entity-ghost', ghost: g.name, position: { x: g.x, y: g.y }, direction: 0 });

test('one hour, three agents, one board: a drill without ore is tried twice and said once; a part that is missing is tried on', async () => {
  const dir = tmp(), PIPE = { name: 'pipe', x: -230.5, y: 98.5 };
  let t = 1_000_000;
  const tries: Record<string, number> = {}, said: string[] = [];
  const plan = { name: 'build_plan', description: '', input_schema: {}, run: async (_h: unknown, i: { entities: { name: string; x: number; y: number }[] }) => {
    const failed = i.entities.map((e) => { tries[e.name] = (tries[e.name] ?? 0) + 1; return { name: e.name, at: `${e.x}, ${e.y}`, reason: e.name === 'pipe' ? 'no pipe left in the bag' : 'no ore under it that this drill mines' }; });
    return { ok: false, reason: `${failed.length} of ${failed.length} entries cannot be built`, failed };
  } } as unknown as Tool;
  const tool = buildGhostsTool(plan);
  const agents = ['ada', 'bo', 'cy'].map(() => {
    const memory = new Memory();
    useUnbuildable(memory, unbuildable(dir, () => t));
    const h = { nearby: async () => [ghostOf(DRILL), ghostOf(PIPE)], self: async () => ({ position: { x: 0, y: 0 }, tick: t * 60 / 1000 }), chat: async (s: string) => { said.push(s); return { ok: true }; },
      looks: { memory, combat: async () => ({ tick: t * 60 / 1000, position: { x: 0, y: 0 }, enemies: [], turrets: [], alerts: [] }), inventory: async () => ({ value: [{ name: 'electric-mining-drill', count: 1 }, { name: 'pipe', count: 5 }] }) } };
    return { memory, call: () => tool.run(h as never, { x: -236.5, y: 98.5, dry_run: false, area: '' }, undefined as never) };
  });
  const start = t;
  for (; t < start + LASTING_MS - 60_000; t += 5 * 60_000) for (const a of agents) await a.call();
  assert.equal(tries['electric-mining-drill'], 2);
  assert.ok(tries.pipe! > 30, 'missing parts are tried again as before');
  assert.equal(said.length, 1);
  assert.match(said[0]!, /^Leaving the drawn electric mining drill at \[gps=-236,99\] unbuilt for an hour: there is no ore under it\.$/);
  t = start + LASTING_MS - 1000;
  const r = await agents[2]!.call() as unknown as { left_unbuilt: string[]; ghosts_left: number };
  assert.deepEqual([r.left_unbuilt.length, r.ghosts_left], [1, 1]);
  assert.match(ghostsLine(agents[0]!.memory, t * 60 / 1000)!, /\(1 seen\)/, 'the pipe stays an open job, the drill does not');
  t += LASTING_MS;
  await agents[0]!.call();
  assert.equal(tries['electric-mining-drill'], 3, 'after an hour it is tried again');
});

function sweepWorld() {
  const dir = tmp(), w = { t: 1_000_000, said: [] as string[] };
  const memory = new Memory(), book = unbuildable(dir, () => w.t);
  useUnbuildable(memory, book);
  const board = { dir, message: async (_f: string, _to: string, text: string) => { w.said.push(text); return {} as never; }, orders: async () => [] as never, losses: async (_a: string, f: (b: never) => unknown) => f({ anchors: [], list: [] } as never) as never };
  const ghost = { name: 'small-electric-pole', type: 'electric-pole', x: 0.5, y: 0.5, direction: 0, dark: ['1,1'] };
  const hands = { self: async () => ({ position: { x: 0, y: 0 }, opened: 'none', cursor: null }), combat: async () => ({ tick: w.t * 60 / 1000, alerts: [], enemies: [] }) as never,
    bag: async () => ({ 'small-electric-pole': 5 }), look: async () => [ghost] };
  const agent = ghostSweep({ agent: 'ada', hands, board, memory, now: () => w.t, trouble: () => false });
  return { w, agent, book };
}

test('the sweep gives no job for a place the team left unbuilt', async () => {
  const { w, agent, book } = sweepWorld();
  const fail = [{ name: 'small-electric-pole', at: { x: 0.5, y: 0.5 }, reason: 'water in the way' }];
  await book.failed(fail, 1); await book.failed(fail, 2);
  assert.equal(await agent.job(), undefined);
  w.t += LASTING_MS;
  assert.ok(await agent.job());
});

test('a given-up place is tried again after three hours, without a second line', async () => {
  const { w, agent } = sweepWorld();
  let jobs = 0;
  for (let i = 0; i < 4; i++, w.t += TAKEN_MS) if (await agent.job()) jobs++;
  assert.equal(jobs, 2);
  w.t += GIVEN_UP_MS;
  assert.ok(await agent.job());
  w.t += SWEEP_MS;
  assert.equal(w.said.length, 1);
});

test('a name the game does not have is answered with what stands there', async () => {
  const stands = { name: 'iron-chest', type: 'container', position: { x: 1.5, y: 2.5 } };
  const h = { nearby: async (_r: number, o: { names?: string[] }) => { if (o.names?.includes('chest')) throw new Error('Unknown entity name: chest'); return [stands]; } };
  const tool = nearTarget({ name: 'open_entity', run: async () => { throw new Error('not reached'); } } as unknown as Tool);
  const r = await tool.run(h as never, { name: 'chest', x: 1.5, y: 2.5 }, undefined as never) as { ok: boolean; reason: string };
  assert.equal(r.ok, false);
  assert.match(r.reason, /no entity called "chest": near 1\.5, 2\.5 stands iron-chest at 1\.5, 2\.5/);
});

test('three agents on one board: calls that overlap with older ticks do not erase the rest of a ghost', async () => {
  const dir = tmp(), [ada, bo, cy] = [0, 1, 2].map(() => unbuildable(dir, () => 1_000_000));
  const fail = [{ name: DRILL.name, at: DRILL, reason: 'no ore under it' }], key = `${DRILL.name}@${DRILL.x},${DRILL.y}`;
  await ada!.failed(fail, 5000);
  assert.equal((await bo!.failed(fail, 4000)).length, 1, 'the older tick counts as the second failure');
  assert.deepEqual(await cy!.failed(fail, 3000), [], 'left already');
  assert.ok(cy!.left(key, 3000));
  assert.ok(ada!.left(key, 5000 - OTHER_GAME_TICKS));
  assert.equal(ada!.left(key, 4999 - OTHER_GAME_TICKS), undefined, 'far later stamp: another game');
});

function restingWorld() {
  const dir = tmp(), w = { t: 1_000_000, tries: 0, ghosts: [ghostOf(DRILL)] };
  const board = new Board(dir);
  const plan = { name: 'build_plan', description: '', input_schema: {}, run: async () => {
    w.tries++;
    return { ok: false, failed: [{ name: DRILL.name, at: `${DRILL.x}, ${DRILL.y}`, reason: 'no ore under it' }] };
  } } as unknown as Tool;
  const tool = buildGhostsTool(plan);
  const agents = ['ada', 'bo', 'cy'].map((name) => {
    const memory = new Memory();
    useUnbuildable(memory, unbuildable(dir, () => w.t), () => board.orders(name));
    const h = { nearby: async () => w.ghosts, self: async () => ({ position: { x: 0, y: 0 }, tick: 100 }), chat: async () => ({ ok: true }),
      looks: { memory, combat: async () => ({ tick: 100, position: { x: 0, y: 0 }, enemies: [], turrets: [], alerts: [] }), inventory: async () => ({ value: [{ name: DRILL.name, count: 1 }] }) } };
    return () => tool.run(h as never, { x: DRILL.x, y: DRILL.y, dry_run: false, area: '' }, undefined as never) as Promise<{ ghosts_left?: number }>;
  });
  const rest = async () => { await agents[0]!(); await agents[0]!(); assert.equal(w.tries, 2); w.tries = 0; };
  /** 30 calls in 5 minutes, the three agents at once. */
  const fiveMinutes = async () => {
    const out: { ghosts_left?: number }[] = [];
    for (let i = 0; i < 10; i++, w.t += 30_000) out.push(...await Promise.all(agents.map((call) => call())));
    return out;
  };
  return { w, board, agents, rest, fiveMinutes };
}

test('a resting ghost under an order that names its place gets one try more for the whole team', async () => {
  const { w, board, agents, rest, fiveMinutes } = restingWorld();
  await rest();
  await board.addPlan('human:lead', `NOW: build the drill at ${DRILL.x}, ${DRILL.y}`);
  const out = await fiveMinutes();
  assert.equal(w.tries, 1);
  assert.ok(out.every((r) => !r.ghosts_left), 'the refused ghost is not reported as left to build');
  assert.equal((await agents[1]!()).ghosts_left, undefined);
  w.t = 1_000_000 + AGAIN_MS - 1;
  await agents[1]!();
  assert.equal(w.tries, 1);
  w.t += 1;
  assert.equal((await agents[1]!()).ghosts_left, 0);
  assert.equal(w.tries, 2, 'ten minutes later, one more');
});

test('without an order that names the place a resting ghost is left; 5 tiles names it, more does not', async () => {
  const { w, board, rest, fiveMinutes } = restingWorld();
  await rest();
  await board.addPlan('human:ann', `NOW: build at ${DRILL.x + 5.5}, ${DRILL.y}`);
  await board.addPlan('ada', `build at ${DRILL.x}, ${DRILL.y}`);
  await fiveMinutes();
  assert.equal(w.tries, 0);
  await board.addPlan('human:ann', `NOW: build at ${DRILL.x + 5}, ${DRILL.y}`);
  await fiveMinutes();
  assert.equal(w.tries, 1);
});

test('a resting ghost that was drawn again gets one try more', async () => {
  const { w, agents, rest, fiveMinutes } = restingWorld();
  await rest();
  w.ghosts = [];
  await agents[0]!();
  w.ghosts = [ghostOf(DRILL)];
  await fiveMinutes();
  assert.equal(w.tries, 1);
});

test('a ghost just refused is not left to build: of two calls, the second says 0', async () => {
  const { w, board, agents } = restingWorld();
  await board.addPlan('human:ann', `NOW: build at ${DRILL.x}, ${DRILL.y}`);
  assert.equal((await agents[0]!()).ghosts_left, 0);
  assert.equal((await agents[0]!()).ghosts_left, 0);
  assert.equal(w.tries, 2);
});

test('places: x= y=, ranges, and a count of things is no place', () => {
  assert.deepEqual(namedIn('build at x=-236 y=98'), [{ x: -236, y: 98 }]);
  assert.deepEqual(namedIn('the drills, x -240..-230, y 95..100'), [{ x: -240, y: 95, x2: -230, y2: 100 }]);
  assert.equal(tilesTo(namedIn('x -240..-230, y 95..100')[0]!, DRILL), 0);
  assert.deepEqual(namedIn('craft 5, 10 belts and 2, 4 transport belts'), []);
  assert.deepEqual(namedIn('at 5, 10 build the belts'), [{ x: 5, y: 10 }]);
  assert.deepEqual(namedIn('5, 10 belts'), []);
  for (const end of ['.', ',', ')', '.\nnext']) assert.deepEqual(namedIn(`build at -236.5, 98.5${end}`), [{ x: -236.5, y: 98.5 }], end);
  assert.deepEqual(namedIn('at -236.5, 98.5\n'), [{ x: -236.5, y: 98.5 }]);
  assert.deepEqual(namedIn('the -236, 98 ore patch'), [{ x: -236, y: 98 }]);
});

test('only the order of the current task counts', async () => {
  const { board } = restingWorld();
  await board.addPlan('human:ann', 'NOW: build at 1, 2');
  await board.addPlan('human:ann', 'NOW: build at 3, 4');
  const doing = currentOrder(() => board.orders('ada'));
  assert.deepEqual(await doing.orders(), []);
  const second = (await board.orders('ada'))[1]!;
  doing.running(second.id);
  assert.deepEqual((await doing.orders()).map((o) => o.text), [second.text]);
  doing.running();
  assert.deepEqual(await doing.orders(), []);
});

test('open_entity with an empty name is answered like an unknown name', async () => {
  const h = { nearby: async () => [{ name: 'iron-chest', type: 'container', position: { x: 1.5, y: 2.5 } }] };
  const tool = nearTarget({ name: 'open_entity', run: async () => { throw new Error('not reached'); } } as unknown as Tool);
  const r = await tool.run(h as never, { name: '', x: 1.5, y: 2.5 }, undefined as never) as { reason: string };
  assert.match(r.reason, /no entity called "": near 1\.5, 2\.5 stands iron-chest/);
});
