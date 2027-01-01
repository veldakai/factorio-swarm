// Unit tests: an item that lies in the robots' store or a team chest is named with the way to get it (agent/src/store.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';
import type { Chest } from '../../src/chests.ts';
import { inStore, lookAtStore, namesStore, netsAt, noteStore, OPENED_TICKS, ORE_WORTH, placesIn, STORE_TICKS, storeAt, storeEyes, storeLine } from '../../src/store.ts';
import { robotsTool } from '../../src/robots-tool.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { finishTask, ToolRegistry, type ToolResult } from '../../src/tools.ts';
import type { RobotView } from '../../../rig/src/robots.ts';
import { fakeHands } from './helpers.ts';

const robots = (all: number) => ({ free: all, all });
const view = (items: Record<string, number>, logistic = 20): RobotView => ({
  networks: [{ id: 1, construction: robots(5), logistic: robots(logistic), items: Object.entries(items).map(([name, count]) => ({ name, count })) }, { id: 2, construction: robots(5), logistic: robots(5), items: [{ name: 'calcite', count: 3 }] }],
  ports: [{ name: 'roboport', position: { x: 100, y: 0 }, construction: 55, logistic: 25, network: 1 }, { name: 'roboport', position: { x: 20, y: 8 }, construction: 55, logistic: 25, network: 1 }, { name: 'roboport', position: { x: 2, y: 2 }, construction: 55, logistic: 25, network: 2 }],
  chests: [], omitted: { ports: 0, chests: 0 },
});
/** Hands whose client answers a read of the networks with this view. */
function hands(v: () => RobotView | undefined) {
  const f = fakeHands();
  (f.hands.looks as any).p = { name: 'mira', bridge: { raw: async () => ({ ok: true, result: JSON.stringify(v()) }) } };
  return f;
}
const read = (v: RobotView) => (async () => v) as never;

test('the store says how many, how to get them and the nearest roboport of the network that has most', () => {
  const v = view({ calcite: 2400 });
  assert.equal(inStore(v, 'calcite'), 2403);
  assert.equal(storeLine(v, 'calcite', 200, { x: 0, y: 0 }), "the robots' store on this planet holds 2,400 calcite: bag_request calcite 200, robots bring it while you stand in that network (its roboport nearest to you is at 20, 8)");
  assert.match(storeLine(v, 'calcite', 9000, { x: 0, y: 0 }), /bag_request calcite 2400,/);
  assert.match(storeLine(v, 'calcite', 200, { x: 0, y: 0 }, undefined, 4), /bag_request calcite 204,/, 'bag_request fills up to the count');
  assert.equal(storeLine(v, 'coal', 5, { x: 0, y: 0 }), '');
  assert.match(storeLine(view({ calcite: 2400 }, 0), 'calcite', 5, { x: 0, y: 0 }), /holds 3 calcite/, 'a network without logistic robots brings nothing');
});

test('the look is made with the map open and closes it again, also when the read fails; hands without a client say nothing', async () => {
  const f = fakeHands();
  assert.equal(await lookAtStore(f.hands as never), undefined);
  assert.deepEqual(f.calls, []);
  (f.hands.looks as any).p = { name: 'mira', bridge: {} };
  assert.equal(inStore((await lookAtStore(f.hands as never, read(view({ calcite: 7 }))))!, 'calcite'), 10);
  assert.equal(await lookAtStore(f.hands as never, (async () => { throw new Error('gone'); }) as never), undefined);
  assert.deepEqual(f.calls.map((c) => c[0]), ['openMap', 'closeMap', 'openMap', 'closeMap']);
});

const T = 990;
const chest = (items: Record<string, number>): Chest => ({ name: 'steel-chest', x: 9, y: 0, items, tick: T });
async function withTeam(run: (board: Board) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
  try { await run(new Board(dir)); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('board_request: not sent while the store holds all of it; in the same words again it is sent; a part is told beside it', () => withTeam(async (board) => {
  const f = hands(() => view({ calcite: 2400, 'iron-plate': 30 }));
  const ask = withBoard(new ToolRegistry(), board, 'mira', async () => T).tools.get('board_request')!;
  const open = async () => (await board.list('juno')).requests.length;
  const no = await ask.run(f.hands, { text: 'need: 500 calcite at the foundries' }) as { ok: boolean; reason: string };
  assert.equal(no.ok, false);
  assert.match(no.reason, /^not sent: the robots' store on this planet holds 2,400 calcite: bag_request calcite 500/);
  assert.equal(await open(), 0);
  const other = await ask.run(f.hands, { text: 'need: 2400 calcite at the foundries' });
  assert.equal(other.ok, false, 'exactly all the one network holds');
  const again = await ask.run(f.hands, { text: 'need: 500 calcite at the foundries' }) as ToolResult & { in_store: string };
  assert.equal(again.ok, true);
  assert.match(again.in_store, /2,400 calcite/);
  const part = await ask.run(f.hands, { text: 'need: 80 iron plates at the smelter' }) as ToolResult & { in_store: string };
  assert.equal(part.ok, true);
  assert.match(part.in_store, /^a part of it is there meanwhile: .*30 iron-plate/);
  assert.equal(await open(), 2);
}));

const mine = (r: ToolResult = { ok: true }) => { const reg = new ToolRegistry().add(finishTask); for (const name of ['build_mine', 'walk_to']) reg.add({ name, description: '', input_schema: { type: 'object', additionalProperties: false, required: [], properties: {} }, run: async () => r }); return reg; };

test('build_mine builds and says that the ore lies in store, from ORE_WORTH on; moving drills is no such case', async () => {
  const at = async (n: number, i: object = {}) => (await namesStore(mine(), 20).get('build_mine')!.run(hands(() => view({ 'iron-ore': n })).hands, { ore: 'iron-ore', dry_run: true, ...i })) as { ok: boolean; in_store?: string };
  assert.match((await at(ORE_WORTH)).in_store!, /holds 100 iron-ore: bag_request iron-ore 100/);
  assert.equal((await at(ORE_WORTH)).ok, true);
  assert.equal((await at(ORE_WORTH - 1)).in_store, undefined);
  assert.equal((await at(5000, { move_empty: true })).in_store, undefined);
});

test('finish_task blocked for want of what lies there is refused once a task, not in its second half; done and other needs pass', () => withTeam(async (board) => {
  const f = hands(() => view({ calcite: 2400 })), blocked = { status: 'blocked', reason: 'the foundries need calcite', waits_for: 'calcite 300' };
  const team = { board, agent: 'mira' }, reg = namesStore(mine(), 20, team), end = (i: object, r = reg) => r.get('finish_task')!.run(f.hands, i as never) as Promise<{ ok: boolean; reason?: string }>;
  const no = await end(blocked);
  assert.equal(no.ok, false);
  assert.match(no.reason!, /^the task goes on: calcite is there: the robots' store on this planet holds 2,400 calcite: bag_request calcite 300/);
  assert.equal((await end(blocked)).ok, true);
  assert.equal((await end({ ...blocked, status: 'done' }, namesStore(mine(), 20))).ok, true);
  assert.equal((await end({ ...blocked, waits_for: 'technology foundry' }, namesStore(mine(), 20))).ok, true);
  assert.equal((await end({ ...blocked, waits_for: 'coal 5' }, namesStore(mine(), 20))).ok, true);
  const late = namesStore(mine(), 20, team);
  for (let n = 0; n < 9; n++) await late.get('walk_to')!.run(f.hands, {});
  assert.equal((await end(blocked, late)).ok, true, 'the tenth call of twenty steps');
  // a team chest, seen by a teammate
  await board.chests('juno', () => [{ ...chest({ 'steel-plate': 400 }), tick: 1 }]);
  assert.match((await end({ status: 'blocked', reason: 'x', waits_for: 'steel-plate 100' }, namesStore(mine(), 20, team))).reason!, /chests here hold it \(take_from\): 400 steel-plate in the steel-chest at 9, 0/);
}));

test('blocked for want of what may lie in an own machine or chest not opened for 3 minutes is refused once, naming them', async () => {
  const f = hands(() => view({})), { memory } = f.hands.looks, { tick } = await f.hands.self();
  const see = (name: string, x: number, ago: number, more: object = {}) => memory.remember('at', `${x},0`, { name, position: { x, y: 0 }, ...more }, { tick: tick - ago, wall: 0 });
  see('recycler', 5, OPENED_TICKS);
  see('steel-chest', 6, OPENED_TICKS - 1, { contents: [{ name: 'concrete', count: 3 }] }); // opened just now, too few to be named as stock
  see('iron-chest', 7, OPENED_TICKS, { contents: [{ name: 'coal', count: 9 }] }); // seen without it
  memory.remember('placed', 'iron-chest@8,0', { name: 'iron-chest', position: { x: 8, y: 0 } }, { tick, wall: 0 }); // never looked into
  const reg = namesStore(mine(), 20), end = () => reg.get('finish_task')!.run(f.hands, { status: 'blocked', reason: 'no concrete', waits_for: 'concrete 30' } as never) as Promise<{ ok: boolean; reason?: string }>;
  const no = await end();
  assert.equal(no.ok, false);
  assert.match(no.reason!, /^the task goes on: concrete may lie where you have not looked for 3 minutes: the recycler at 5, 0, the iron-chest at 8, 0\./);
  assert.equal((await end()).ok, true);
});

test('a chest never looked into is named to one task only, also after a restart; one over 100 tiles away is not named', async () => {
  const f = hands(() => view({})), { memory } = f.hands.looks, { tick, position } = await f.hands.self();
  const place = (dx: number) => memory.remember('built', `c${dx}`, { name: 'iron-chest', position: { x: position.x + dx, y: position.y } }, { tick, wall: 0 });
  const end = async (m = memory) => (await namesStore(mine(), 20).get('finish_task')!.run({ ...f.hands, looks: { ...f.hands.looks, memory: m } } as never, { status: 'blocked', reason: 'no concrete', waits_for: 'concrete 30' } as never)) as { ok: boolean; reason?: string };
  place(300);
  place(101);
  assert.equal((await end()).ok, true);
  place(100);
  assert.match((await end()).reason!, new RegExp(`the iron-chest at ${position.x + 100}, ${position.y}\\. Open`));
  assert.equal((await end()).ok, true, 'the second task');
  const restarted = new Memory();
  restarted.restore(JSON.parse(JSON.stringify(memory.snapshot())));
  assert.equal((await end(restarted)).ok, true);
  assert.equal(memory.keys('built').length, 3);
});

/** Two networks far from each other: 1 round 0, 0 and 2 round 500, 0. */
const apart = (one: Record<string, number>, two: Record<string, number>): RobotView => {
  const v = view(one);
  v.networks[1]!.items = Object.entries(two).map(([name, count]) => ({ name, count }));
  v.ports = [{ ...v.ports[0]!, position: { x: 0, y: 0 }, network: 1 }, { ...v.ports[0]!, position: { x: 500, y: 0 }, network: 2 }];
  return v;
};

test('only a network whose robots come to the agent or to the place counts, up to the edge of the logistic square; never below 0', () => {
  const v = apart({ coal: 40 }, { coal: 900 });
  assert.deepEqual([[0, 0], [25, 25], [25.5, 0], [500, 0]].map(([x, y]) => storeAt(v, 'coal', [{ x: x!, y: y! }])), [40, 40, 0, 900]);
  assert.equal(storeAt(v, 'coal', [{ x: 0, y: 0 }, { x: 490, y: 0 }]), 900, 'the most one of them holds, no sum');
  assert.deepEqual(netsAt({ ...v, ports: v.ports.map((p) => ({ ...p, on: false })) }, [{ x: 0, y: 0 }]), [], 'a roboport without power');
  const less = apart({ 'iron-plate': -30 }, {});
  assert.deepEqual([storeAt(less, 'iron-plate', [{ x: 0, y: 0 }]), inStore(less, 'iron-plate'), storeLine(less, 'iron-plate', 5, { x: 0, y: 0 })], [0, 0, '']);
});

test('board_request is held back only when one network that comes there holds all that is asked', () => withTeam(async (board) => {
  const go = async (v: RobotView, text: string) => await withBoard(new ToolRegistry(), board, 'mira', async () => T).tools.get('board_request')!.run(hands(() => v).hands, { text }) as { ok: boolean; reason?: string; in_store?: string };
  const far = await go(apart({}, { calcite: 900 }), 'need: 500 calcite at the foundries');
  assert.deepEqual([far.ok, far.in_store], [true, undefined], 'the network is 500 tiles away');
  assert.match((await go(apart({}, { calcite: 900 }), 'need: 501 calcite in the chest at 490.5,3.5')).reason!, /^not sent: .*holds 900 calcite: bag_request calcite 501/, 'it comes to the chest asked for');
  const halves = await go(apart({ calcite: 300 }, { calcite: 300 }), 'need: 502 calcite in the chest at 490.5,3.5');
  assert.equal(halves.ok, true, 'two halves in two networks');
  assert.match(halves.in_store!, /^a part of it is there meanwhile: .*300 calcite/);
  const two = await go(apart({ calcite: 900 }, { coal: 900 }), 'need: 503 calcite and 503 coal in the chest at 490.5,3.5');
  assert.equal(two.ok, true, 'each network holds one of the two items');
  const none = await go(apart({ 'iron-plate': -30 }, {}), 'need: 30 iron plates');
  assert.deepEqual([none.ok, none.in_store], [true, undefined]);
}));

test('for code beside other work the map is opened once in five minutes at most, not when look_robots was used, and not while hands or screen are busy', async () => {
  let tick = 100, n = 7, busy = false;
  const memory = new Memory(), f = hands(() => apart({ coal: n }, {})), opens = () => f.calls.filter((c) => c[0] === 'openMap').length, coal = async () => { const v = await eyes(); return v && storeAt(v, 'coal', [{ x: 0, y: 0 }]); };
  (f.hands.looks as any).memory = memory; // the hands of an agent keep what they look at here
  const eyes = storeEyes({ hands: f.hands as never, memory, tick: async () => tick, quiet: async (look) => { if (!busy) await look(); } });
  assert.deepEqual([await coal(), opens()], [7, 1]);
  assert.deepEqual(f.calls.map((c) => c[0]), ['openMap', 'closeMap'], 'the gesture, and closed again');
  n = 9; tick += STORE_TICKS - 1;
  assert.deepEqual([await coal(), opens()], [7, 1]);
  tick++; busy = true;
  assert.deepEqual([await coal(), opens()], [undefined, 1], 'busy: not known, and no map');
  busy = false;
  assert.deepEqual([await Promise.all([coal(), coal()]), opens()], [[9, 9], 2], 'two that ask at once share one look');
  tick += STORE_TICKS;
  await robotsTool(async () => apart({ coal: 50 }, {})).run({ ...f.hands, looks: f.hands.looks, self: async () => ({ tick }) } as never, {});
  const before = opens();
  assert.deepEqual([await coal(), opens()], [50, before], 'look_robots has shown it');
  memory.moveTo('vulcanus');
  assert.deepEqual([await coal(), opens()], [9, before + 1], 'another planet is another store');
  noteStore(memory, { ...apart({ coal: 1 }, {}), omitted: { ports: 3, chests: 0 } }, tick);
  assert.equal(await coal(), 9, 'a look that left roboports out does not say who comes to a place');
});

test('places are read from a text; the numbers of its lines and steps are none', () => {
  assert.deepEqual(placesIn('pipes at -78.5,113.5 and 26, 138'), [{ x: -78.5, y: 113.5 }, { x: 26, y: 138 }]);
  assert.deepEqual(placesIn('lines 2, 3, 4 and steps 3 to 7 are open'), []);
  assert.deepEqual(placesIn('line 2, 78,57 needs power'), [{ x: 78, y: 57 }]);
});

test('counts and clock times in an order are no places', () => {
  for (const text of ['calcite 2,000', '1,089', '2,000', '12,000 plates', '3,429k', '3,429k iron', '05:08, 05:09', '05:40 UTC', 'at 05:40, 06:10 and 07:00',
    '115,110 calcite', '150,250 plates', '300,500 a minute', '120,500k', '250,300 MW', 'calcite 115,110', 'ore > 115,110', '>= 200,500', '1,234,567'])
    assert.deepEqual(placesIn(text), [], text);
  const keep: [string, number, number][] = [['7,8', 7, 8], ['115,110', 115, 110], ['-155,115', -155, 115], ['70.5,110.5', 70.5, 110.5], ['100.5, 12.5', 100.5, 12.5], ['-216,88', -216, 88],
    ['x -200 to -190, y 74', -190, 74], ['470,-120', 470, -120], ['360.5,-124.5', 360.5, -124.5], ['at 115,110 by 05:40', 115, 110]];
  for (const [text, x, y] of keep) assert.deepEqual(placesIn(text), [{ x, y }], text);
});

/** The answer of a first finish_task blocked, with a store holding these items. */
const blockedOn = async (items: Record<string, number>, reason: string, waits_for?: string) =>
  (await namesStore(mine(), 20).get('finish_task')!.run(hands(() => view(items)).hands, { status: 'blocked', reason, ...(waits_for === undefined ? {} : { waits_for }) } as never)) as { ok: boolean; reason?: string };

test('the store check goes by the item waits_for names, never by one the reason merely mentions', async () => {
  const reason = 'no advanced-circuit, and plastic is the limit';
  assert.equal((await blockedOn({ 'advanced-circuit': 29915 }, reason, 'plastic-bar 200')).ok, true);
  const no = await blockedOn({ 'advanced-circuit': 29915, 'plastic-bar': 17179 }, reason, 'plastic-bar 200');
  assert.match(no.reason!, /^the task goes on: plastic-bar is there: .*bag_request plastic-bar 200/);
  assert.doesNotMatch(no.reason!, /advanced-circuit/);
});

test('waits_for that names no item (a place, a ship state) leaves the store check out', async () => {
  for (const waits of ['clear 10,20', 'platform Nirahiel back over vulcanus']) {
    assert.equal((await blockedOn({ 'advanced-circuit': 500 }, 'no advanced-circuit', waits)).ok, true, waits);
  }
});

test('with waits_for empty or absent the reason says what is lacking', async () => {
  for (const waits of ['', undefined]) {
    assert.match((await blockedOn({ 'advanced-circuit': 500 }, 'no advanced-circuit', waits)).reason!, /^the task goes on: advanced-circuit is there/);
  }
});

// Real refused reports of 30 December (runtime/traces/20261230-*/mira.jsonl): each speaks of a rate.
const RATE_REPORTS = [
  { reason: "Production-science-pack on Vulcanus runs 11.7/min of 45. Two AM2 pack machines (78.5,60.5 and 79.5,66.5) work with full inputs. 45/min needs 450 rail, 15 electric furnaces and 15 productivity modules a minute; the factory makes 103 rail, 3.5 furnaces and 3.7 modules. Rail is the first lack.", waits_for: "rail 450 a minute (103 made now)" },
  { reason: "Pack rate on Vulcanus still 11.7/min against 45 wanted. The 450 plastic-bar it waits for are not in any chest: the plastic-bar store reads 0, and the 95 a minute made are all used by the advanced circuits (40.5 a minute). I hold 1 plastic-bar. Posted a board request (r23661) for any holder. Plastic cannot be hand-crafted; more plastic needs more chemical plants and refinery gas, a build of its own.", waits_for: "plastic-bar 450" },
  { reason: "Pack rate is 11.4/min against 45. Heavy oil is not the lack: both pack machines (78.5,60.5 and 79.5,66.5) run with full inputs. The chain ends at productivity modules: 3.6/min made, 15/min needed, which needs about 75 advanced circuits/min against 43 made. Rail 128/min made, 102 used, so rail is fine; electric furnaces 3.9/min made, 100 in store.", waits_for: "advanced-circuit 75 a minute (for productivity modules at 15 a minute)" },
];

test('a blocked report about a rate is not refused for the store or an unopened chest; a missing item still is', async () => {
  const end = async (i: object, items: Record<string, number>) =>
    (await namesStore(mine(), 20).get('finish_task')!.run(hands(() => view(items)).hands, { status: 'blocked', ...i } as never)) as { ok: boolean; reason?: string };
  const stocked = { rail: 392, 'plastic-bar': 500, 'advanced-circuit': 44, 'steel-plate': 4764 };
  for (const r of RATE_REPORTS) assert.equal((await end(r, stocked)).ok, true, r.waits_for);
  const no = await end({ reason: 'blocked: no steel-plate' }, stocked);
  assert.equal(no.ok, false);
  assert.match(no.reason!, /^the task goes on: steel-plate is there: the robots' store on this planet holds 4,764 steel-plate/);
  const f = hands(() => view({}));
  f.hands.looks.memory.remember('built', 'c', { name: 'steel-chest', position: { x: 3, y: 3 } }, { tick: 1000, wall: 0 });
  const run = (reason: string) => namesStore(mine(), 20).get('finish_task')!.run(f.hands, { status: 'blocked', reason, waits_for: 'concrete 30' } as never) as Promise<{ ok: boolean }>;
  assert.equal((await run('concrete at 12 against 45')).ok, true);
  assert.equal((await run('no concrete')).ok, false);
});

test('a blocked reason with brackets does not crash finish_task (juno, 1 Jan)', async () => {
  const reason = 'my map tools reach only this planet (find_on_map lab: 0; Nauvis landing pad 26,138: not found), so I cannot read the pack machines (x) production';
  const r = await namesStore(mine(), 20).get('finish_task')!.run(hands(() => view({})).hands, { status: 'blocked', reason, waits_for: '' } as never) as { ok: boolean };
  assert.equal(r.ok, true);
});
