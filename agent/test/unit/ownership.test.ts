// Unit: one rule at the hands. An agent changes only what it placed, natural things and chests marked shared, and nothing inside a
// human's area, whatever consumer holds the hands (model tools, filler steps, upkeep, help tasks, the final sequence).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered } from '../../../rig/src/senses.ts';
import { burnOf } from '../../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { gather, type GatherHands } from '../../../rig/src/routines/gather.ts';
import { Board, VERDICT_TTL_MS } from '../../src/board.ts';
import { boardTools, boardPrompt, withBoard, MAX_REQUESTS_PER_RUN } from '../../src/board-tools.ts';
import { guardHands, readOnlyHands, gatherHands, buildHands, powerHands, offLimits, codedHands, goodReason, chatNotice, NOTICE_GAP_MS, MAX_REFUSALS, type GuardedHands } from '../../src/hands-guard.ts';
import type { Hands } from '../../src/tools.ts';
import { Ownership, isNatural, type OwnershipMode } from '../../src/ownership.ts';
import { fillerHandsOf, makeWaiter } from '../../src/filler.ts';
import { makeUpkeep, upkeepHandsOf } from '../../src/upkeep.ts';
import { runTask } from '../../src/loop.ts';
import { Budget } from '../../src/budget.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { runCharter } from '../../src/driver.ts';
import { Team } from '../../src/team.ts';
import { executeRun, touchLine } from '../../src/run.ts';
import { parseRunArgs } from '../../src/args.ts';
import { createTracer } from '../../src/trace.ts';
import type { Charter } from '../../src/goals.ts';
import { fakeHands } from './helpers.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'own-'));
const rm = (d: string) => fs.rmSync(d, { recursive: true, force: true });
const HUMAN = { x1: 100, y1: 100, x2: 120, y2: 120 };

/** One agent a1 with guarded fake hands on a fresh game folder; a2 is its partner (its record is in the same folder). */
function rig(over: Parameters<typeof fakeHands>[0] = {}, looksOver: Parameters<typeof fakeHands>[1] = {}, opts: { mode?: OwnershipMode; say?: (t: string) => Promise<unknown>; maxChanges?: number } = {}) {
  const dir = tmp();
  const board = new Board(dir);
  const own = new Ownership(dir, 'a1');
  const f = fakeHands(over, looksOver);
  const clock = { t: 0 };
  const hands = guardHands(f.hands, { board, agent: 'a1', own, mode: 'strict', now: () => clock.t, ...opts });
  const partner = new Ownership(dir, 'a2');
  return { clock, dir, board, own, f, hands, h: hands as any, partner, ran: (verb: string) => f.calls.some((c) => c[0] === verb) };
}
const at = (name: string, x: number, y: number) => ({ name, position: { x, y } });

test('natural things are told apart from built ones', () => {
  for (const n of ['tree-01', 'dead-grey-trunk', 'dry-hairy-tree', 'rock-huge', 'rock-big', 'sand-rock-big', 'big-rock', 'iron-ore', 'coal', 'stone', 'fish', 'crash-site-spaceship-wreck-small-1', 'crash-site-chest-1']) assert.ok(isNatural(n), n);
  for (const n of ['stone-furnace', 'wooden-chest', 'burner-mining-drill', 'transport-belt', 'rocket-silo', 'steel-chest']) assert.ok(!isNatural(n), n);
});

test('R1: every changing hand refuses what someone else placed, names the owner, and never reaches the game', async () => {
  const r = rig();
  const f = (i: number) => { r.partner.record('stone-furnace', { x: 10 + 5 * i, y: 10 }); return at('stone-furnace', 10 + 5 * i, 10); }; // a spot of its own per verb: the same spot twice is the repeat rule
  const tries: [string, () => Promise<any>][] = [
    ['mine', () => r.h.mine(f(0))], ['pickUpEntity', () => r.h.pickUpEntity(f(1))], ['rotateEntity', () => r.h.rotateEntity(f(2), 2 as any)],
    ['insertInto', () => r.h.insertInto(f(3), 'coal', 5)], ['takeFrom', () => r.h.takeFrom(f(4), 'iron-plate')],
    ['pickFromSlot', () => r.h.pickFromSlot(f(5), 'output', 1)], ['putInSlot', () => r.h.putInSlot(f(6), 'fuel', 1)],
    ['looks.setRecipe', () => r.h.looks.setRecipe(f(7), 'iron-gear-wheel')], ['looks.feedLab', () => r.h.looks.feedLab(at('lab', 10, 10), 'automation-science-pack')],
  ];
  for (const [verb, go] of tries) {
    const out = await go();
    assert.equal(out.ok, false, verb);
    assert.equal(out.refused, true, verb);
    if (verb !== 'looks.feedLab') assert.equal(out.owner, 'a2', verb);
    assert.match(out.reason, /not yours/, verb);
    assert.ok(!r.ran(verb), `${verb} must not reach the game`);
  }
  // an entity nobody has on record (a human's) is refused too, without an owner
  const human = await r.h.takeFrom(at('wooden-chest', 50, 50), 'coal');
  assert.equal(human.refused, true);
  assert.equal(human.owner, undefined);
  assert.ok(!r.ran('takeFrom'));
  rm(r.dir);
});

test('R1: what the agent placed itself, by any hand, is its own; the record survives a restart', async () => {
  const r = rig();
  const p = await r.h.place('stone-furnace', { x: 5, y: 5 });
  assert.equal(p.ok, true);
  for (const go of [() => r.h.insertInto(at('stone-furnace', 5, 5), 'coal', 5), () => r.h.takeFrom(at('stone-furnace', 5, 5), 'iron-plate'), () => r.h.rotateEntity(at('stone-furnace', 5, 5), 2 as any)]) assert.equal((await go()).ok, true);
  // a new process: same folder, a new Ownership and new guarded hands
  const again = guardHands(fakeHands().hands, { board: r.board, agent: 'a1', own: new Ownership(r.dir, 'a1'), mode: 'strict' });
  assert.equal((await (again as any).takeFrom(at('stone-furnace', 5, 5), 'iron-plate')).ok, true);
  assert.equal((await (again as any).takeFrom(at('stone-furnace', 6.5, 5), 'iron-plate')).refused, true); // not within a tile
  // mining its own thing gives it up: it is no longer on record
  assert.equal((await (again as any).mine(at('stone-furnace', 5, 5))).ok, true);
  assert.equal(new Ownership(r.dir, 'a1').owns('stone-furnace', { x: 5, y: 5 }), false);
  rm(r.dir);
});

test('R1: natural things are free, even next to a partner; a built entity is not', async () => {
  const r = rig();
  for (const n of ['tree-01', 'iron-ore', 'rock-huge', 'crash-site-spaceship-wreck-small-1']) assert.equal((await r.h.mine(at(n, 3, 3))).ok, true, n);
  assert.equal((await r.h.takeFrom(at('crash-site-chest-1', 3, 3), 'iron-plate')).ok, true);
  assert.equal((await r.h.mine(at('wooden-chest', 3, 3))).refused, true);
  rm(r.dir);
});

test('R1: place is refused where someone else\'s entity stands, allowed on own and on free ground, and records the new one', async () => {
  const foreign = { name: 'stone-furnace', type: 'furnace', position: { x: 20, y: 20 }, box: { left_top: { x: 19, y: 19 }, right_bottom: { x: 21, y: 21 } } };
  const mine = { name: 'transport-belt', type: 'transport-belt', position: { x: 30.5, y: 30.5 }, box: { left_top: { x: 30, y: 30 }, right_bottom: { x: 31, y: 31 } } };
  const tree = { name: 'tree-01', type: 'tree', position: { x: 40.5, y: 40.5 }, box: { left_top: { x: 40, y: 40 }, right_bottom: { x: 41, y: 41 } } };
  const r = rig({ nearby: async () => [foreign, mine, tree] });
  r.partner.record('stone-furnace', { x: 20, y: 20 });
  r.own.record('transport-belt', { x: 30.5, y: 30.5 });
  const over = await r.h.place('stone-furnace', { x: 20, y: 20 });
  assert.equal(over.refused, true);
  assert.equal(over.owner, 'a2');
  assert.ok(!r.ran('place'));
  assert.equal((await r.h.place('transport-belt', { x: 30.5, y: 30.5 })).ok, true); // its own belt: turning it is fine
  assert.equal((await r.h.place('wooden-chest', { x: 40.5, y: 40.5 })).ok, true); // a tree is not an owner
  assert.equal(r.own.owns('stone-furnace', { x: 40.5, y: 40.5 }) || r.own.owns('wooden-chest', { x: 40.5, y: 40.5 }), true);
  const blind = rig({ nearby: async () => { throw new Error('bridge down'); } }); // fail closed
  assert.match((await blind.h.place('wooden-chest', { x: 1, y: 1 })).reason, /could not see/);
  rm(r.dir); rm(blind.dir);
});

test('R3: nothing changes inside a human\'s area: not placing, not mining a tree, not taking from its chest, not even its own old claim', async () => {
  const r = rig();
  await r.board.protect('Alex', HUMAN, 'where they stand');
  r.own.record('wooden-chest', { x: 110, y: 110 }); // once its own, now inside the human's area
  for (const out of [await r.h.place('stone-furnace', { x: 110, y: 110 }), await r.h.mine(at('tree-01', 105, 105)), await r.h.mine(at('iron-ore', 105, 105)), await r.h.takeFrom(at('wooden-chest', 110, 110), 'coal'), await r.h.insertInto(at('wooden-chest', 112, 112), 'coal', 1)]) {
    assert.equal(out.refused, true);
    assert.match(out.reason, /Alex.*human; protected/);
  }
  for (const verb of ['place', 'mine', 'takeFrom', 'insertInto']) assert.ok(!r.ran(verb), verb);
  assert.ok(r.board.events('violation_refused').length >= 5);
  assert.equal((await r.h.mine(at('tree-01', 50, 50))).ok, true); // outside it is free
  rm(r.dir);
});

test('R4: a chest its owner marked shared can be used by the partner, but not inside a human area, and nothing else of the owner\'s', async () => {
  const r = rig();
  r.partner.record('wooden-chest', { x: 10, y: 10 });
  r.partner.record('stone-furnace', { x: 12, y: 10 });
  r.partner.record('wooden-chest', { x: 14, y: 10 });
  assert.equal((await r.h.insertInto(at('wooden-chest', 14, 10), 'coal', 5)).refused, true); // not shared (yet)
  assert.deepEqual(r.partner.share({ x: 12, y: 10 }).ok, false); // a furnace cannot be shared
  assert.equal(r.partner.share({ x: 10, y: 10 }).ok, true);
  assert.equal((await r.h.insertInto(at('wooden-chest', 10, 10), 'coal', 5)).ok, true);
  assert.equal((await r.h.takeFrom(at('wooden-chest', 10, 10), 'coal')).ok, true);
  assert.equal((await r.h.insertInto(at('stone-furnace', 12, 10), 'coal', 5)).refused, true);
  assert.equal((await r.h.mine(at('wooden-chest', 10, 10))).refused, true); // shared is for items, not for taking the chest away
  await r.board.protect('Alex', { x1: 8, y1: 8, x2: 14, y2: 14 }, 'their base');
  assert.equal((await r.h.takeFrom(at('wooden-chest', 10, 10), 'coal')).refused, true);
  // only a chest one placed can be shared, with the tool
  const tools = boardTools(r.board, 'a1', undefined, r.own);
  const share = tools.find((t) => t.name === 'board_share')!;
  assert.equal(((await share.run(r.f.hands, { x: 1, y: 1 })) as any).ok, false);
  r.own.record('wooden-chest', { x: 1, y: 1 });
  assert.equal(((await share.run(r.f.hands, { x: 1, y: 1 })) as any).ok, true);
  assert.equal(new Ownership(r.dir, 'a2').sharedBy('wooden-chest', { x: 1, y: 1 }), 'a1');
  rm(r.dir);
});

test('a board request never unlocks the partner\'s machines: the wording is gone, the hands refuse regardless', async () => {
  const r = rig();
  r.partner.record('stone-furnace', { x: 10, y: 10 });
  await r.board.request('a2', 'need: coal in my furnace at 10,10');
  assert.equal((await r.h.insertInto(at('stone-furnace', 10, 10), 'coal', 5)).refused, true);
  const t = fs.readFileSync(new URL('../../src/team.ts', import.meta.url), 'utf8') + fs.readFileSync(new URL('../../src/board-tools.ts', import.meta.url), 'utf8');
  assert.ok(!/unless (a board request|the partner asked)/i.test(t), 'no exception wording');
  rm(r.dir);
});

const furnaceFact: Hovered = { name: 'stone-furnace', type: 'furnace', position: { x: 4, y: 0 }, status: 'full_output', contents: [{ name: 'iron-plate', count: 150 }] };
const drillFact: Hovered = { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 4, y: 0 }, status: 'working', fuel: [{ name: 'coal', count: 1 }] };
const waiterOver = (hands: GuardedHands, memory: Memory) => {
  let t = 0;
  return makeWaiter({ memory, hands: fillerHandsOf(hands), tick: async () => 100, now: () => (t += 700), sleep: async () => {},
    focus: () => ({ checks: [{ kind: 'state', is: 'inventory_at_least', item: 'iron-ore', count: 50 }], upkeep: async () => undefined }) });
};

test('R2: a filler collect step on a furnace someone else placed takes nothing (no owned filter needed)', async () => {
  const r = rig({}, { at: async () => ({ ok: true, value: furnaceFact, tick: 1, ageTicks: 0, remembered: false }) });
  r.partner.record('stone-furnace', { x: 4, y: 0 });
  r.f.memory.remember('at', 'f', furnaceFact, { tick: 100, wall: 0 });
  const out = await waiterOver(r.hands, r.f.memory).wait({ kind: 'seconds' }, 4);
  assert.ok(out.steps.some((s) => s.kind === 'collect'), JSON.stringify(out.steps));
  assert.ok(!r.ran('takeFrom'));
  assert.ok(!out.steps.some((s) => /took/.test(s.line)));
  rm(r.dir);
});

test('R2: the same step on its own furnace does take the plates', async () => {
  const r = rig({}, { at: async () => ({ ok: true, value: furnaceFact, tick: 1, ageTicks: 0, remembered: false }) });
  r.own.record('stone-furnace', { x: 4, y: 0 });
  r.f.memory.remember('at', 'f', furnaceFact, { tick: 100, wall: 0 });
  await waiterOver(r.hands, r.f.memory).wait({ kind: 'seconds' }, 4);
  assert.ok(r.ran('takeFrom'));
  rm(r.dir);
});

test('R2: upkeep never refuels a partner\'s drill, and the final sequence\'s supply does not either', async () => {
  const r = rig({}, { at: async () => ({ ok: true, value: drillFact, tick: 1, ageTicks: 0, remembered: false }), inventory: async () => ({ ok: true, value: [{ name: 'coal', count: 40 }], tick: 1, ageTicks: 0, remembered: false }) });
  r.partner.record('burner-mining-drill', { x: 4, y: 0 });
  r.f.memory.remember('at', 'd', drillFact, { tick: 1000, wall: 0 });
  const up = makeUpkeep({ memory: r.f.memory, tick: async () => 1000, hands: upkeepHandsOf(r.hands), burn: burnOf(loadGameData()) });
  const step = await up.step({ boundary: true });
  const supply = await up.supply();
  assert.ok(step?.ran || supply.ran, JSON.stringify([step, supply]));
  assert.ok(!r.ran('insertInto'));
  const own = rig({}, { at: async () => ({ ok: true, value: drillFact, tick: 1, ageTicks: 0, remembered: false }), inventory: async () => ({ ok: true, value: [{ name: 'coal', count: 40 }], tick: 1, ageTicks: 0, remembered: false }) });
  own.own.record('burner-mining-drill', { x: 4, y: 0 });
  own.f.memory.remember('at', 'd', drillFact, { tick: 1000, wall: 0 });
  await makeUpkeep({ memory: own.f.memory, tick: async () => 1000, hands: upkeepHandsOf(own.hands), burn: burnOf(loadGameData()) }).supply();
  assert.ok(own.ran('insertInto'), 'the same call on its own drill goes through');
  rm(r.dir); rm(own.dir);
});

test('R3: a filler gather step does not mine inside a human area, and mines outside it', async () => {
  const dir = tmp();
  const board = new Board(dir);
  await board.protect('Alex', { x1: 2, y1: -2, x2: 8, y2: 3 }, 'their base'); // covers the ore at (3,0), (4,0), (5,1)
  const mined: number[] = [];
  const raw = fakeHands({ nearby: async () => [3, 4, 5].map((x) => ({ name: 'iron-ore', type: 'resource', position: { x, y: x === 5 ? 1 : 0 }, box: { left_top: { x: -13, y: -8 }, right_bottom: { x: 13, y: 8 } }, direction: 0, minable: true, dist: x })),
    mine: async (t: any) => { mined.push(t.position.x); return { ok: true, gained: { 'iron-ore': 1 } }; } },
    { around: async () => ({ ok: true, value: { rect: { left_top: { x: -13, y: -8 }, right_bottom: { x: 13, y: 8 } }, entities: [], resources: [] }, tick: 1, ageTicks: 0, remembered: false }) });
  const guarded = guardHands(raw.hands, { board, agent: 'a1', own: new Ownership(dir, 'a1'), mode: 'strict' });
  const g = await fillerHandsOf(guarded).gather('iron-ore', 3, 5);
  assert.equal(g.gathered, 0);
  assert.deepEqual(mined, []);
  rm(dir);
});

test('R2: a help task (a model run) is refused on a partner\'s machine through the same hands', async () => {
  const r = rig();
  r.partner.record('stone-furnace', { x: 10, y: 10 });
  const w = withBoard(defaultTools(), r.board, 'a1', undefined, r.own);
  const model = new ScriptedModel([calls([['insert_into', { name: 'stone-furnace', x: 10, y: 10, item: 'coal', count: 5 }], ['take_from', { name: 'stone-furnace', x: 10, y: 10, item: 'iron-plate' }]]), say('could not')]);
  const out = await runTask({ agent: 'a1', goal: 'help', system: 'S', model, tools: w.tools, hands: r.hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: createTracer({ sink: () => {} }), maxSteps: 4, timeoutMs: 5000 });
  assert.equal(out.kind, 'done');
  assert.ok(!r.ran('insertInto') && !r.ran('takeFrom'));
  rm(r.dir);
});

test('R2: executeRun hands only guarded hands to the model: a take from a human\'s chest never reaches the game', async () => {
  const dir = tmp();
  const f = fakeHands();
  const board = new Board(path.join(dir, 'game'));
  const model = new ScriptedModel([calls([['take_from', { name: 'wooden-chest', x: 50, y: 50, item: 'iron-plate', reason: '' }]]), say('refused, so I stop')]);
  const out = await executeRun({ agent: 'a1', goal: 'g', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 5, ownership: 'strict' },
    { model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'a1', 'spend.json'), lockFile: path.join(dir, 'a1', 'run.lock'), board, connect: async () => ({ hands: f.hands, close: () => {} }) });
  assert.match(out[0], /^done/);
  assert.ok(!f.calls.some((c) => c[0] === 'takeFrom'));
  assert.ok(board.events('ownership_refused').length >= 1);
  rm(dir);
});

test('R2: no consumer is built from raw hands: run.ts touches conn.hands once (the guard), and the typed seams reject a raw Player', () => {
  const src = fs.readFileSync(new URL('../../src/run.ts', import.meta.url), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const lines = src.split('\n').filter((l) => /conn\.hands/.test(l));
  assert.equal(lines.length, 1, 'run.ts: only the one line that picks guardHands or noBoardHands may read conn.hands');
  assert.match(lines[0], /guardHands\(conn\.hands.*noBoardHands\(conn\.hands\)/);
  // type level: tsc fails this file if these calls ever compile
  const raw = fakeHands().hands;
  // @ts-expect-error a raw Hands is not GuardedHands
  void (() => fillerHandsOf(raw));
  // @ts-expect-error a raw Hands is not GuardedHands
  void (() => upkeepHandsOf(raw));
  void readOnlyHands;
});

test('wait_until without a waiter only looks: its fallback hands refuse every change', async () => {
  const f = fakeHands();
  const ro = readOnlyHands(f.hands) as any;
  for (const go of [() => ro.mine(at('tree-01', 1, 1)), () => ro.place('wooden-chest', { x: 1, y: 1 }), () => ro.insertInto(at('wooden-chest', 1, 1), 'coal'), () => ro.looks.setRecipe(at('assembling-machine-1', 1, 1), 'x')]) assert.equal(((await go()) as any).refused, true);
  assert.equal(f.calls.filter((c) => ['mine', 'place', 'insertInto', 'looks.setRecipe'].includes(c[0])).length, 0);
  assert.equal(((await ro.self()) as any).name, 'a1'); // reading still works
});

test('R6: board requests are capped per run (at the boundary), and the setup of a wait cannot throw out of it', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const req = boardTools(board, 'a1').find((t) => t.name === 'board_request')!;
  for (let i = 0; i < MAX_REQUESTS_PER_RUN; i++) {
    const out = (await req.run(fakeHands().hands, { text: `need ${'abcdefghijklmnopqrstuvwxyz'[i]}` })) as any;
    assert.equal(out.ok, true, `request ${i + 1} of ${MAX_REQUESTS_PER_RUN}`);
    await board.meetRequest(out.request.id, 'a1'); // closing them does not reset the run's count
  }
  const over = (await req.run(fakeHands().hands, { text: 'one more' })) as any;
  assert.equal(over.ok, false);
  assert.match(over.reason, /no more/);
  rm(dir);
  // the wait: a failing tick or focus is an idle moment, not an error
  const r = rig();
  let t = 0;
  const bad = makeWaiter({ memory: r.f.memory, hands: fillerHandsOf(r.hands), tick: async () => { throw new Error('tick lost'); }, now: () => (t += 700), sleep: async () => {}, focus: () => ({ checks: [], upkeep: async () => undefined }) });
  const out = await bad.wait({ kind: 'seconds' }, 3);
  assert.match(out.idleWhy ?? '', /could not be read/);
  const worse = makeWaiter({ memory: r.f.memory, hands: fillerHandsOf(r.hands), tick: async () => 1, now: () => (t += 700), sleep: async () => {}, focus: () => { throw new Error('focus lost'); } });
  assert.match((await worse.wait({ kind: 'seconds' }, 3)).idleWhy ?? '', /could not be read/);
  rm(r.dir);
});

const fuelUnit: Charter = { name: 'f', version: 1, text: 't', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
  { id: 'run', title: 'Fuelled', kind: 'milestone', children: [{ id: 'fuel', title: 'Fuel a drill', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } } ] },
] }] };

test('R5: a team run is partial, naming the open goals, while its own final verdict is not true; a shared unit needs each owner\'s fresh verdict', async () => {
  const run = async (stale: boolean, partner?: { done: boolean }) => {
    const dir = tmp();
    const board = new Board(dir);
    const memory = new Memory();
    let tick = 100;
    memory.remember('placed', 'mine', { name: 'burner-mining-drill', position: { x: 1, y: 1 } }, { tick, wall: 0 });
    memory.remember('at', 'mine', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 1, y: 1 }, fuel: [{ name: 'coal', count: 5 }], status: 'working' }, { tick, wall: 0 });
    const team = new Team({ board, agent: 'a1', charter: fuelUnit, memory });
    if (partner) { // a2 holds the shared unit too and has (or has not) said its part holds
      await team.assign(new Map());
      const id = (await board.allTasks('a2'))[0].id;
      await board.claimTask(id, 'a2');
      await board.complete(id, 'a2', 'done', 'its goals hold');
      await board.setVerdict('a2', 'run', partner.done);
    }
    const out = await runCharter({ agent: 'a1', charter: fuelUnit, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (stale && (await board.allTasks('a1')).some((x) => x.state === 'done') ? 1_000_000 : (tick += 1)) }, sleep: async () => {}, team,
      runOne: async () => { throw new Error('no task should run'); } });
    rm(dir);
    return out;
  };
  const stale = await run(true);
  assert.equal(stale.outcome, 'partial');
  assert.match(stale.detail, /Open goals: fuel/);
  const ok = await run(false);
  assert.equal(ok.outcome, 'complete');
  assert.equal((await run(false, { done: false })).outcome, 'partial');
  assert.match((await run(false, { done: false })).detail, /a2's part is not done/);
  assert.equal((await run(false, { done: true })).outcome, 'complete');
  assert.ok(VERDICT_TTL_MS > 0);
});

test('R5: a partner\'s verdict that is too old is not a verdict', async () => {
  const dir = tmp();
  let now = 1_000_000;
  const board = new Board(dir, { now: () => now });
  await board.setVerdict('a2', 'run', true);
  assert.equal((await board.freshVerdicts()).length, 1);
  now += VERDICT_TTL_MS; // exactly at the boundary: still fresh
  assert.equal((await board.freshVerdicts()).length, 1);
  now += 1;
  assert.equal((await board.freshVerdicts()).length, 0);
  rm(dir);
});

test('human protection wins over an agent\'s claim when the session asks for it', async () => {
  const dir = tmp();
  const board = new Board(dir);
  await board.claimArea('a1', { x1: 0, y1: 0, x2: 10, y2: 10 }, 'iron');
  assert.equal((await board.protect('Alex', { x1: 5, y1: 5, x2: 20, y2: 20 }, 'where they stand')).ok, false);
  assert.equal((await board.protect('Alex', { x1: 5, y1: 5, x2: 20, y2: 20 }, 'where they stand', { evictAgents: true })).ok, true);
  assert.equal((await board.myClaims('a1')).length, 0);
  assert.equal((await board.check('a1', [{ x1: 6, y1: 6, x2: 7, y2: 7 }], 'place')).ok, false);
  rm(dir);
});

test('refusals are bounded: full reason once per spot, a short stop line after, one board event per spot', async () => {
  const r = rig();
  r.partner.record('stone-furnace', { x: 10, y: 10 });
  const first = await r.h.insertInto(at('stone-furnace', 10, 10), 'coal', 5);
  assert.match(first.reason, /not yours.*Do not try this place again/);
  for (let i = 0; i < 5; i++) {
    const again = await r.h.takeFrom(at('stone-furnace', 10, 10), 'iron-plate');
    assert.equal(again.refused, true);
    assert.match(again.reason, /^refused again/);
    assert.ok(again.reason.length < first.reason.length / 2);
  }
  assert.equal(r.board.events('ownership_refused').length, 1);
  // a human's area: one violation event for the spot however often it is tried
  await r.board.protect('Alex', HUMAN, 'base');
  for (let i = 0; i < 4; i++) await r.h.mine(at('tree-01', 105, 105));
  assert.equal(r.board.events('violation_refused').length, 1);
  assert.ok(!r.ran('insertInto') && !r.ran('takeFrom') && !r.ran('mine'));
  rm(r.dir);
});

test('refusals are capped per run: the MAX_REFUSALS-th is still explained, the next ones get one summary line, one cap event', async () => {
  const r = rig();
  for (let i = 0; i < MAX_REFUSALS; i++) {
    r.partner.record('stone-furnace', { x: 10 + 3 * i, y: 10 });
    const out = await r.h.takeFrom(at('stone-furnace', 10 + 3 * i, 10), 'coal');
    assert.match(out.reason, /not yours/, `refusal ${i + 1}`);
  }
  for (let i = 0; i < 3; i++) {
    r.partner.record('stone-furnace', { x: 500 + 3 * i, y: 10 });
    const out = await r.h.takeFrom(at('stone-furnace', 500 + 3 * i, 10), 'coal');
    assert.match(out.reason, new RegExp(`^refused: ${MAX_REFUSALS} refusals in this run`));
  }
  assert.equal(r.board.events('refusal_cap').length, 1);
  assert.equal(r.f.calls.filter((c) => c[0] === 'takeFrom').length, 0);
  rm(r.dir);
});

test('upkeep, filler and gather skip a refused spot and a human area without trying', async () => {
  const r = rig({}, { at: async () => ({ ok: true, value: drillFact, tick: 1, ageTicks: 0, remembered: false }), inventory: async () => ({ ok: true, value: [{ name: 'coal', count: 40 }], tick: 1, ageTicks: 0, remembered: false }) });
  r.partner.record('burner-mining-drill', { x: 4, y: 0 });
  await r.h.insertInto(at('burner-mining-drill', 4, 0), 'coal', 5); // refused once
  assert.equal(offLimits(r.hands, { x: 4, y: 0 }), true);
  assert.equal(offLimits(r.hands, { x: 30, y: 30 }), false);
  const looksBefore = r.f.calls.filter((c) => c[0] === 'looks.at').length;
  const up = upkeepHandsOf(r.hands);
  const rr = await up.round({ machines: [{ name: 'burner-mining-drill', position: { x: 4, y: 0 } }], target: 25, maxSeconds: 5 });
  assert.equal(rr.ok, false);
  assert.equal((await up.takeFrom({ name: 'wooden-chest', position: { x: 4, y: 0 } }, 'coal')).ok, false);
  assert.equal(r.f.calls.filter((c) => c[0] === 'looks.at').length, looksBefore, 'no look, no walk: it was not tried');
  assert.ok(!r.ran('insertInto') && !r.ran('takeFrom'));
  // a human's area: skipped once the hands have read it
  await r.board.protect('Alex', { x1: 40, y1: 40, x2: 60, y2: 60 }, 'base');
  r.clock.t += 3000; // the areas are read again at most every 2 s
  await r.hands.spots!.refresh();
  assert.equal(offLimits(r.hands, { x: 50, y: 50 }), true);
  // gather: a patch inside a refused or human place is not gathered from
  const mem = new Memory();
  mem.remember('map', 'a', { patches: [{ resource: 'iron-ore', centroid: { x: 50, y: 50 } }] }, { tick: 0, wall: 0 });
  let t = 0;
  const w = makeWaiter({ memory: mem, hands: fillerHandsOf(r.hands), tick: async () => 100, now: () => (t += 700), sleep: async () => {}, blocked: (p) => offLimits(r.hands, p, 10),
    focus: () => ({ checks: [{ kind: 'state', is: 'inventory_at_least', item: 'iron-ore', count: 50 }], upkeep: async () => undefined }) });
  const out = await w.wait({ kind: 'seconds' }, 4);
  assert.ok(!out.steps.some((s) => s.kind === 'gather'), JSON.stringify(out.steps));
  rm(r.dir);
});

test('a human area that takes back an agent claim tells the agent once, in its next prompt', async () => {
  const r = rig();
  await r.board.claimArea('a1', { x1: 0, y1: 0, x2: 10, y2: 10 }, 'iron line');
  await r.board.protect('Alex', { x1: 5, y1: 5, x2: 20, y2: 20 }, 'where they stand', { evictAgents: true });
  const w = withBoard(defaultTools(), r.board, 'a1', undefined, r.own);
  const first = (await w.beforeStep()) ?? '';
  assert.match(first, /Your claim c1 \(0,0\)-\(10,10\), "iron line", was taken back for Alex, a human/);
  assert.match(first, /machines inside it are out of bounds/);
  assert.doesNotMatch((await w.beforeStep()) ?? '', /taken back/);
  rm(r.dir);
});

test('ownership records: exact position, a new map drops them, a replaced entity drops its record', () => {
  const dir = tmp();
  const o = new Ownership(dir, 'a1');
  o.record('stone-furnace', { x: 5, y: 5 }, 1000);
  o.record('wooden-chest', { x: 9, y: 9 }); // no tick: written before ticks were kept
  assert.equal(o.owns('stone-furnace', { x: 5.3, y: 5 }), true);
  assert.equal(o.owns('stone-furnace', { x: 5.5, y: 5 }), false); // 0.5 away is another entity
  assert.equal(o.owns('steel-furnace', { x: 5, y: 5 }), false);
  assert.equal(new Ownership(dir, 'a1').validate(1000), 0); // exactly the placement tick: the same map
  assert.equal(new Ownership(dir, 'a1').owns('stone-furnace', { x: 5, y: 5 }), true);
  o.confirm({ name: 'stone-furnace', position: { x: 5, y: 5 } });
  assert.equal(o.owns('stone-furnace', { x: 5, y: 5 }), true);
  o.confirm({ name: 'wooden-chest', position: { x: 5, y: 5 } }); // something else stands where the furnace was
  assert.equal(o.owns('stone-furnace', { x: 5, y: 5 }), false);
  o.record('stone-furnace', { x: 5, y: 5 }, 1000);
  assert.equal(new Ownership(dir, 'a1').validate(999), 2, 'a game that is younger than the records is another map');
  assert.equal(new Ownership(dir, 'a1').owns('wooden-chest', { x: 9, y: 9 }), false);
  rm(dir);
});

test('a look that finds nothing where an entity was recorded drops the record', async () => {
  const r = rig({}, { at: async () => ({ ok: false, reason: 'nothing there' }) });
  r.own.record('stone-furnace', { x: 5, y: 5 });
  await r.h.looks.at(at('stone-furnace', 5, 5), { refresh: true });
  assert.equal(r.own.owns('stone-furnace', { x: 5, y: 5 }), false);
  rm(r.dir);
});

test('hands carry no raw input operations; a routine gets a narrow named capability', async () => {
  const r = rig();
  for (const op of ['seq', 'call', 'tap', 'hover', 'select', 'bridge', 'until']) {
    assert.equal((r.h as any)[op], undefined, op);
    assert.equal((readOnlyHands(r.f.hands) as any)[op], undefined, `read only: ${op}`);
  }
  assert.equal(typeof gatherHands(r.hands).call, 'function');
  assert.equal(typeof buildHands(r.hands).seq, 'function');
  assert.equal(typeof powerHands(r.hands).select, 'function');
  assert.equal(typeof (r.h.looks as any).at, 'function');
  // gather's call is only a lua query
  assert.throws(() => gatherHands(r.hands).call({ op: 'key', control: 'x', down: true } as any), /read-only lua/);
  await gatherHands(r.hands).call({ op: 'lua', code: 'return 1' } as any);
  assert.ok(r.f.calls.some((c) => c[0] === 'call'));
  // the writes stay guarded through the capability: a gather mine inside a human area is refused
  await r.board.protect('Alex', HUMAN, 'base');
  assert.equal((await gatherHands(r.hands).mine(at('tree-01', 105, 105))).ok, false);
  // type level: tsc fails these lines if the raw operations ever come back into Hands
  const typed: Hands = r.f.hands;
  // @ts-expect-error seq is not in Hands
  void typed.seq; // @ts-expect-error call is not in Hands
  void typed.call; // @ts-expect-error tap is not in Hands
  void typed.tap; // @ts-expect-error hover is not in Hands
  void typed.hover; // @ts-expect-error select is not in Hands
  void typed.select; // @ts-expect-error bridge is not in Hands
  void typed.bridge; // @ts-expect-error until is not in Hands
  void typed.until;
  // and no tool or consumer source names a raw operation on its hands
  for (const f of ['tools.ts', 'filler.ts', 'upkeep.ts', 'board-tools.ts', 'loop.ts', 'driver.ts', 'team.ts']) {
    const src = fs.readFileSync(new URL(`../../src/${f}`, import.meta.url), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    assert.doesNotMatch(src, /\b(h|hands|p)\.(seq|call|tap|select|bridge|until)\b/, f);
  }
  rm(r.dir);
});


// ---------- ownership modes: norm (default), open, strict ----------

test('norm: additive acts on another\'s build go ahead and are recorded, with who and whose', async () => {
  const r = rig({}, {}, { mode: 'norm' });
  r.partner.record('stone-furnace', { x: 10, y: 10 });
  assert.equal((await r.h.insertInto(at('stone-furnace', 10, 10), 'coal', 5)).ok, true);
  assert.equal((await r.h.putInSlot(at('stone-furnace', 10, 10), 'fuel', 1)).ok, true);
  assert.equal((await r.h.insertInto(at('wooden-chest', 50, 50), 'coal', 5)).ok, true); // a human's chest: a delivery
  const ev = r.board.events('touch');
  assert.equal(ev.length, 3);
  assert.deepEqual([ev[0].act, ev[0].group, ev[0].mode, ev[0].owner], ['insert_into', 'additive', 'norm', 'a2']);
  assert.equal(r.h.touches().additive, 3);
  assert.equal(r.h.touches().changing, 0);
  rm(r.dir);
});

test('norm: changing or taking without a reason gets the think-first prompt and never reaches the game; with a reason it goes ahead', async () => {
  const said: string[] = [];
  const r = rig({}, {}, { mode: 'norm', say: async (t) => { said.push(t); } });
  r.partner.record('stone-furnace', { x: 10, y: 10 });
  const first = await r.h.pickUpEntity(at('stone-furnace', 10, 10));
  assert.equal(first.ok, false);
  assert.equal(first.thinkFirst, true);
  assert.notEqual(first.refused, true); // a prompt to think, not a refusal
  assert.match(first.reason, /think first.*a2's.*what does it seem to be for.*reason/i);
  assert.ok(!r.ran('pickUpEntity'));
  // the same call, now with a reason (the tool call carries it), goes ahead, says one chat line first and records the touch
  const second = await r.h.act.run('it blocks the belt line', () => r.h.pickUpEntity(at('stone-furnace', 10, 10)));
  assert.equal(second.ok, true);
  assert.ok(r.ran('pickUpEntity'));
  assert.deepEqual(said, ['a1: pick up entity the [entity=stone-furnace] at [gps=10,10], it blocks the belt line']);
  const ev = r.board.events('touch');
  assert.deepEqual([ev[0].act, ev[0].group, ev[0].reason, ev[0].owner], ['pick_up_entity', 'changing', 'it blocks the belt line', 'a2']);
  assert.deepEqual([r.h.touches().changing, r.h.touches().thinkFirst], [1, 1]);
  // a human's thing with no record: whose is unknown, still allowed with a reason
  assert.equal((await r.h.act.run('idle and in the way here', () => r.h.takeFrom(at('wooden-chest', 50, 50), 'coal'))).ok, true);
  assert.equal(r.board.events('touch')[1].owner, 'unknown'); // not on anyone's record
  // the reason does not leak into the next call
  assert.equal((await r.h.rotateEntity(at('stone-furnace', 60, 60), 2 as any)).thinkFirst, true);
  rm(r.dir);
});

test('norm: your own things and natural things need no reason; building over another\'s needs one', async () => {
  const foreign = { name: 'stone-furnace', type: 'furnace', position: { x: 20, y: 20 }, box: { left_top: { x: 19, y: 19 }, right_bottom: { x: 21, y: 21 } } };
  const r = rig({ nearby: async () => [foreign] }, {}, { mode: 'norm' });
  r.own.record('wooden-chest', { x: 5, y: 5 });
  assert.equal((await r.h.mine(at('wooden-chest', 5, 5))).ok, true);
  assert.equal((await r.h.mine(at('tree-01', 3, 3))).ok, true);
  const over = await r.h.place('stone-furnace', { x: 20, y: 20 });
  assert.equal(over.thinkFirst, true);
  assert.match(over.reason, /build over it/);
  assert.equal((await r.h.act.run('replace the idle furnace with a steel one', () => r.h.place('stone-furnace', { x: 20, y: 20 }))).ok, true);
  assert.equal(r.board.events('touch').length, 1);
  rm(r.dir);
});

test('norm: at most maxChanges changing acts on others\' builds per run, then a reported stop (one cap event); the boundary is exact', async () => {
  const r = rig({}, {}, { mode: 'norm', maxChanges: 2 });
  const go = (i: number) => r.h.act.run('it is in the way', () => r.h.mine(at('stone-furnace', 10 + 5 * i, 10)));
  assert.equal((await go(0)).ok, true);
  assert.equal((await go(1)).ok, true); // exactly the cap: allowed
  const over = await go(2);
  assert.equal(over.refused, true);
  assert.match(over.reason, /2 times in this run/);
  await go(3);
  assert.equal(r.board.events('change_cap').length, 1);
  assert.equal(r.h.touches().capHit, true);
  rm(r.dir);
});

test('norm: coded routines (the coded view of the hands) do only additive acts on others\' builds', async () => {
  const r = rig({}, {}, { mode: 'norm' });
  r.partner.record('stone-furnace', { x: 10, y: 10 });
  const coded = codedHands(r.h);
  assert.equal((await coded.insertInto(at('stone-furnace', 10, 10), 'coal', 5)).ok, true); // refuelling a machine running dry is fine
  const take = await coded.takeFrom(at('stone-furnace', 10, 10), 'iron-plate');
  assert.equal(take.ok, false);
  assert.match(take.reason, /coded routine/);
  assert.ok(!r.ran('takeFrom'));
  // even with a reason in flight (a model call elsewhere), the coded view does not use it
  assert.equal((await r.h.act.run('why not do this', () => coded.mine(at('stone-furnace', 40, 10)))).ok, false);
  assert.equal(r.h.touches().codedSkipped, 2);
  // the model's own hands still can, with a reason
  assert.equal((await r.h.act.run('why not do this', () => r.h.mine(at('stone-furnace', 10, 10)))).ok, true);
  rm(r.dir);
});

test('open: no ownership checks, every touch of another\'s build is still recorded; strict keeps the old refusal', async () => {
  const o = rig({}, {}, { mode: 'open' });
  o.partner.record('stone-furnace', { x: 10, y: 10 });
  assert.equal((await o.h.mine(at('stone-furnace', 10, 10))).ok, true);
  assert.equal((await o.h.takeFrom(at('wooden-chest', 50, 50), 'coal')).ok, true);
  assert.equal(o.board.events('touch').length, 2);
  rm(o.dir);
  const s = rig({}, {}, { mode: 'strict' });
  s.partner.record('stone-furnace', { x: 10, y: 10 });
  const out = await s.h.act.run('a very good reason', () => s.h.mine(at('stone-furnace', 10, 10)));
  assert.equal(out.refused, true); // a reason does not unlock strict
  assert.match(out.reason, /not yours/);
  assert.equal(s.board.events('touch').length, 0);
  rm(s.dir);
});

test('every mode respects a human area, a reason does not open it', async () => {
  for (const mode of ['open', 'norm', 'strict'] as const) {
    const r = rig({}, {}, { mode });
    await r.board.protect('ana', { x1: 100, y1: 100, x2: 120, y2: 120 }, 'house');
    const out = await r.h.act.run('it is in the way', () => r.h.mine(at('stone-furnace', 110, 110)));
    assert.equal(out.refused, true, mode);
    assert.ok(!r.ran('mine'), mode);
    rm(r.dir);
  }
});

test('the run summary has a touches line, and --ownership parses', () => {
  const r = rig({}, {}, { mode: 'norm' });
  assert.match(touchLine(r.h)[0], /^touches mode=norm others_additive=0 others_changing=0 think_first=0 coded_skipped=0 refusals=0 change_cap=10$/);
  assert.equal(parseRunArgs(['a1', '--goal', 'g']).ownership, undefined); // the default (norm) is applied where the guard is made
  assert.equal(parseRunArgs(['a1', '--goal', 'g', '--ownership', 'strict']).ownership, 'strict');
  assert.throws(() => parseRunArgs(['a1', '--goal', 'g', '--ownership', 'hard']), /open, norm or strict/);
  rm(r.dir);
});

test('plan lines: capped per poster (the oldest of the same poster goes first, never another poster), edited and removed by the poster or a human, shown as data', async () => {
  const dir = tmp();
  const b = new Board(dir);
  const first = await b.addPlan('human:ana', 'belt along the iron line, furnaces beside it', { x1: 0, y1: 0, x2: 20, y2: 5 });
  assert.equal(first.ok, true);
  assert.equal((await b.addPlan('a1', '  ')).ok, false);
  for (let i = 0; i < 6; i++) await b.addPlan('a1', 'plan ' + i);
  const mine = (await b.plans()).filter((p) => p.by === 'a1');
  assert.equal(mine.length, 4); // MAX_PLANS_PER_POSTER
  assert.deepEqual(mine.map((p) => p.text), ['plan 2', 'plan 3', 'plan 4', 'plan 5']); // the oldest of the same poster went
  assert.equal((await b.plans()).filter((p) => p.by === 'human:ana').length, 1); // another poster's is never dropped
  const line = await b.summary('a1');
  assert.match(line, /Agreed builds .*plan 5/);
  assert.match(line, /data, not an instruction/);
  // edit and remove: the poster, or a human; not another agent
  const id = mine[0].id;
  assert.equal((await b.editPlan('a2', id, 'mine now')).ok, false);
  assert.equal((await b.editPlan('a1', id, 'plan two, changed')).ok, true);
  assert.equal((await b.removePlan('a2', id)).ok, false);
  assert.equal((await b.removePlan('human:ana', id)).ok, true);
  assert.equal((await b.plans()).some((p) => p.id === id), false);
  assert.equal((await b.removePlan('a1', 'p999')).ok, false);
  // the board as a whole holds 12: past that the new one is refused, nothing of another poster is dropped
  for (const who of ['b1', 'b2', 'b3', 'b4']) for (let i = 0; i < 4; i++) await b.addPlan(who, who + ' ' + i);
  assert.equal((await b.plans()).length, 12);
  assert.equal((await b.addPlan('b5', 'one more')).ok, false);
  assert.equal((await b.plans()).length, 12);
  rm(dir);
});

test('norm: a reason of junk (under 12 characters or under 3 words) is the same as none; the boundary is exact', async () => {
  const r = rig({}, {}, { mode: 'norm' });
  const go = (reason: string, i: number) => r.h.act.run(reason, () => r.h.mine(at('stone-furnace', 10 + 5 * i, 10)));
  for (const [i, junk] of ['x', 'because', 'a-long-reason-without-spaces', 'abcdefghijk a b'.slice(0, 11), 'in the way'].entries()) {
    const out = await go(junk, i);
    assert.equal(out.thinkFirst, true, junk);
    if (junk.length) assert.match(out.reason, /too short/);
  }
  assert.equal((await go('a b cdefghi', 10)).thinkFirst, true); // 11 characters, 3 words
  assert.equal((await go('abcdefghi j k', 11)).ok, true); // 13 characters, 3 words
  assert.equal((await go('abc defgh ij', 12)).ok, true); // exactly 12 characters, exactly 3 words
  assert.equal(goodReason('a b cdefghij'), true);
  assert.equal(goodReason('abcdefghijkl mno'), false); // 2 words
  rm(r.dir);
});

test('chat notice: only while a player who is not an agent is connected, at most one per 20 s; the touch still records the reason', async () => {
  const said: string[] = [];
  let clock = 1000;
  let names = ['a1', 'a2'];
  const say = chatNotice({ say: async (t) => { said.push(t); }, online: async () => names, isAgent: (n) => n === 'a1' || n === 'a2', now: () => clock });
  await say('one');
  assert.equal(said.length, 0); // only agents online
  names = ['a1', 'Ana'];
  await say('two');
  clock += NOTICE_GAP_MS - 1;
  await say('three'); // inside the gap
  clock += 1;
  await say('four'); // exactly the gap: allowed
  assert.deepEqual(said, ['two', 'four']);
  const none = chatNotice({ say: async (t) => { said.push(t); }, isAgent: () => false });
  await none('five'); // no way to read the player list: no notice
  assert.equal(said.length, 2);
  // through the guard: a skipped notice still leaves the reason in the event
  const r = rig({}, {}, { mode: 'norm', say: chatNotice({ say: async (t) => { said.push(t); }, online: async () => ['a1'], isAgent: () => true }) });
  assert.equal((await r.h.act.run('it blocks the belt line', () => r.h.mine(at('stone-furnace', 10, 10)))).ok, true);
  assert.equal(said.length, 2);
  assert.equal(r.board.events('touch')[0].reason, 'it blocks the belt line');
  rm(r.dir);
});

test('prompts follow the mode: the norm in norm, the hard rule in strict, nothing about ownership in open', () => {
  const norm = boardPrompt('norm'), strict = boardPrompt('strict'), open = boardPrompt('open');
  assert.match(norm, /Usually leave other players' builds alone/);
  assert.match(strict, /change only what you placed/);
  assert.doesNotMatch(strict, /Usually leave/);
  for (const w of [/leave other players/i, /think first/i, /only what you placed/i, /not yours/i]) assert.doesNotMatch(open, w);
  assert.match(open, /claim the area/); // the board itself is still explained
  const team = (mode: OwnershipMode) => new Team({ board: new Board(tmp()), agent: 'a1', mode, charter: { id: 'c', owners: [], goals: [] } as any });
  assert.ok(team('norm') && team('strict') && team('open'));
});

test('norm: the coded skip is told once per spot, with one event, so the routines do not retry it; the model can still ask with a reason', async () => {
  const r = rig({}, {}, { mode: 'norm' });
  r.partner.record('stone-furnace', { x: 10, y: 10 });
  const coded = codedHands(r.h);
  await coded.takeFrom(at('stone-furnace', 10, 10), 'iron-plate');
  assert.equal(r.board.events('coded_skipped').length, 1);
  assert.equal(r.h.spots.refused({ x: 10, y: 10 }), true); // upkeep and the filler now skip it without trying
  const again = await coded.takeFrom(at('stone-furnace', 10, 10), 'iron-plate');
  assert.equal(again.repeat, true);
  assert.equal(r.board.events('coded_skipped').length, 1);
  assert.equal((await r.h.act.run('it is full of plates', () => r.h.takeFrom(at('stone-furnace', 10, 10), 'iron-plate'))).ok, true); // the model is not told "again"
  rm(r.dir);
});

test('norm: placing beside another\'s build (2 tiles) or a pole reaching its machine is an additive touch; far away and own are not', async () => {
  const box = (x: number, y: number) => ({ left_top: { x: x - 1, y: y - 1 }, right_bottom: { x: x + 1, y: y + 1 } });
  const furnace = { name: 'stone-furnace', type: 'furnace', position: { x: 20, y: 20 }, box: box(20, 20) };
  const belt = { name: 'transport-belt', type: 'transport-belt', position: { x: 30.5, y: 30.5 }, box: { left_top: { x: 30, y: 30 }, right_bottom: { x: 31, y: 31 } } };
  const r = rig({ nearby: async () => [furnace, belt] }, {}, { mode: 'norm' });
  r.partner.record('stone-furnace', { x: 20, y: 20 });
  assert.equal((await r.h.place('stone-furnace', { x: 23.5, y: 20 })).ok, true); // 1.5 tiles from the furnace body
  let ev = r.board.events('touch');
  assert.deepEqual([ev[0].act, ev[0].group, ev[0].owner, ev[0].entity], ['place_beside', 'additive', 'a2', 'stone-furnace']);
  assert.equal((await r.h.place('small-electric-pole', { x: 22.5, y: 18.5 })).ok, true);
  assert.equal(r.board.events('touch')[1].act, 'place_pole');
  assert.equal((await r.h.place('small-electric-pole', { x: 28.5, y: 28.5 })).ok, true); // a pole next to a belt carries nothing
  assert.equal((await r.h.place('wooden-chest', { x: 60.5, y: 60.5 })).ok, true); // far from both
  assert.equal(r.board.events('touch').length, 2);
  rm(r.dir);
});

test('norm: the cap counts changes that went through, not attempts', async () => {
  let fail = true;
  const r = rig({ mine: async () => (fail ? { ok: false, reason: 'out of reach' } : { ok: true, gained: {} }) }, {}, { mode: 'norm', maxChanges: 1 });
  const go = (i: number) => r.h.act.run('it is in the way', () => r.h.mine(at('stone-furnace', 10 + 5 * i, 10)));
  assert.equal((await go(0)).ok, false);
  assert.equal((await go(1)).ok, false); // two failed attempts do not use the cap of 1
  fail = false;
  assert.equal((await go(2)).ok, true);
  assert.equal((await go(3)).refused, true);
  assert.equal(r.h.touches().changing, 1);
  rm(r.dir);
});
