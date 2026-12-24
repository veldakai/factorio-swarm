// Unit: the hands of a teammate. An agent may fuel, empty, fix, extend and remove what a human or another agent built, whatever consumer
// holds the hands (model tools, filler steps, upkeep, help tasks, the final sequence); every touch is on record. Only the area claim of
// another agent stops an act.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { knownThings } from '../../src/known.ts';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered } from '../../../rig/src/senses.ts';
import { burnOf } from '../../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { gather, type GatherHands } from '../../../rig/src/routines/gather.ts';
import { Board, VERDICT_TTL_MS } from '../../src/board.ts';
import { boardTools, boardPrompt, withBoard, MAX_REQUESTS_PER_RUN } from '../../src/board-tools.ts';
import { actWith, guardHands, readOnlyHands, gatherHands, buildHands, powerHands, offLimits, codedHands, chatNotice, NOTICE_GAP_MS, MAX_REFUSALS, type GuardedHands } from '../../src/hands-guard.ts';
import type { Hands } from '../../src/tools.ts';
import { Ownership, isNatural, type OwnershipMode } from '../../src/ownership.ts';
import { fillerHandsOf, makeWaiter } from '../../src/filler.ts';
import { makeUpkeep, upkeepHandsOf } from '../../src/upkeep.ts';
import { runTask } from '../../src/loop.ts';
import { Budget } from '../../src/budget.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { runCharter } from '../../src/driver.ts';
import { Team, afterDonePrompt } from '../../src/team.ts';
import { STANDING_RULE, TEAMMATE_NORM } from '../../src/prompt.ts';
import { executeRun, touchLine } from '../../src/run.ts';
import { parseRunArgs } from '../../src/args.ts';
import { createTracer } from '../../src/trace.ts';
import type { Charter } from '../../src/goals.ts';
import { fakeHands } from './helpers.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'own-'));
const rm = (d: string) => fs.rmSync(d, { recursive: true, force: true });

/** One agent a1 with guarded fake hands on a fresh game folder; a2 is its partner (its record is in the same folder). */
function rig(over: Parameters<typeof fakeHands>[0] = {}, looksOver: Parameters<typeof fakeHands>[1] = {}, opts: { mode?: OwnershipMode; say?: (t: string) => Promise<unknown> } = {}) {
  const dir = tmp();
  const board = new Board(dir);
  const own = new Ownership(dir, 'a1');
  const f = fakeHands(over, looksOver);
  const clock = { t: 0 };
  const hands = guardHands(f.hands, { board, agent: 'a1', own, mode: 'norm', now: () => clock.t, ...opts });
  const partner = new Ownership(dir, 'a2');
  return { clock, dir, board, own, f, hands, h: hands as any, partner, ran: (verb: string) => f.calls.some((c) => c[0] === verb) };
}
const at = (name: string, x: number, y: number) => ({ name, position: { x, y } });

test('natural things are told apart from built ones', () => {
  for (const n of ['tree-01', 'dead-grey-trunk', 'dry-hairy-tree', 'rock-huge', 'rock-big', 'sand-rock-big', 'big-rock', 'iron-ore', 'coal', 'stone', 'fish', 'crash-site-spaceship-wreck-small-1', 'crash-site-chest-1']) assert.ok(isNatural(n), n);
  for (const n of ['stone-furnace', 'wooden-chest', 'burner-mining-drill', 'transport-belt', 'rocket-silo', 'steel-chest']) assert.ok(!isNatural(n), n);
});

test('norm: an agent fixes, empties, extends and removes what a human or another agent built; no reason is asked for and each touch is recorded', async () => {
  for (const owner of [undefined, 'a2']) { // undefined: on nobody's record, so a human built it
    const machine = { name: 'stone-furnace', type: 'furnace', position: { x: 90, y: 10 }, box: { left_top: { x: 89, y: 9 }, right_bottom: { x: 91, y: 11 } } };
    const r = rig({ nearby: async () => [machine] });
    const f = (i: number, name = 'stone-furnace') => { if (owner) r.partner.record(name, { x: 10 + 5 * i, y: 10 }); return at(name, 10 + 5 * i, 10); };
    if (owner) r.partner.record('stone-furnace', machine.position);
    const tries: [string, string, () => Promise<any>][] = [
      ['rotateEntity', 'rotate', () => r.h.rotateEntity(f(0, 'inserter'), 2 as any)], ['looks.setRecipe', 'set_recipe', () => r.h.looks.setRecipe(f(1, 'assembling-machine-1'), 'iron-gear-wheel')], // fix
      ['takeFrom', 'take_from', () => r.h.takeFrom(f(2), 'iron-plate')], ['pickFromSlot', 'pick_from_slot', () => r.h.pickFromSlot(f(3), 'output', 1)], // empty
      ['insertInto', 'insert_into', () => r.h.insertInto(f(4), 'coal', 5)], ['putInSlot', 'put_in_slot', () => r.h.putInSlot(f(5), 'fuel', 1)], ['looks.feedLab', 'feed_lab', () => r.h.looks.feedLab(f(6, 'lab'), 'automation-science-pack')], // feed
      ['place', 'place_pole', () => r.h.place('small-electric-pole', { x: 92.5, y: 10.5 })], // extend: the missing pole
      ['mine', 'mine', () => r.h.mine(f(7))], ['pickUpEntity', 'pick_up_entity', () => r.h.pickUpEntity(f(8))], ['place', 'place', () => r.h.place('stone-furnace', { x: 90, y: 10 })], // remove, replace
    ];
    for (const [verb, , go] of tries) {
      const out = await go();
      assert.equal(out.ok, true, `${verb} on a build of ${owner ?? 'a human'}: ${out.reason}`);
      assert.ok(r.ran(verb), verb);
    }
    assert.deepEqual(r.board.events('touch').map((e) => e.act), tries.map((x) => x[1]));
    assert.ok(r.board.events('touch').every((e) => e.owner === (owner ?? 'unknown')));
    assert.equal(r.h.touches().refusals, 0);
    rm(r.dir);
  }
});

test('R1: what the agent placed itself, by any hand, is its own; the record survives a restart', async () => {
  const r = rig();
  const p = await r.h.place('stone-furnace', { x: 5, y: 5 });
  assert.equal(p.ok, true);
  for (const go of [() => r.h.insertInto(at('stone-furnace', 5, 5), 'coal', 5), () => r.h.takeFrom(at('stone-furnace', 5, 5), 'iron-plate'), () => r.h.rotateEntity(at('stone-furnace', 5, 5), 2 as any)]) assert.equal((await go()).ok, true);
  // a new process: same folder, a new Ownership and new guarded hands
  const again = guardHands(fakeHands().hands, { board: r.board, agent: 'a1', own: new Ownership(r.dir, 'a1'), mode: 'norm' });
  assert.equal((await (again as any).takeFrom(at('stone-furnace', 5, 5), 'iron-plate')).ok, true);
  assert.equal(r.board.events('touch').length, 0); // its own: no touch of another's build
  assert.equal((await (again as any).takeFrom(at('stone-furnace', 6.5, 5), 'iron-plate')).ok, true);
  assert.equal(r.board.events('touch').length, 1); // another furnace, not within a tile
  // mining its own thing gives it up: it is no longer on record
  assert.equal((await (again as any).mine(at('stone-furnace', 5, 5))).ok, true);
  assert.equal(new Ownership(r.dir, 'a1').owns('stone-furnace', { x: 5, y: 5 }), false);
  rm(r.dir);
});

test('R1: natural things are nobody\'s: mining them is no touch of a build', async () => {
  const r = rig();
  for (const n of ['tree-01', 'iron-ore', 'rock-huge', 'crash-site-spaceship-wreck-small-1']) assert.equal((await r.h.mine(at(n, 3, 3))).ok, true, n);
  assert.equal((await r.h.takeFrom(at('crash-site-chest-1', 3, 3), 'iron-plate')).ok, true);
  assert.equal(r.board.events('touch').length, 0);
  rm(r.dir);
});

test('R1: place over someone else\'s entity goes ahead and is recorded as a change; own and free ground are not; the new one is on record', async () => {
  const foreign = { name: 'stone-furnace', type: 'furnace', position: { x: 20, y: 20 }, box: { left_top: { x: 19, y: 19 }, right_bottom: { x: 21, y: 21 } } };
  const mine = { name: 'transport-belt', type: 'transport-belt', position: { x: 30.5, y: 30.5 }, box: { left_top: { x: 30, y: 30 }, right_bottom: { x: 31, y: 31 } } };
  const tree = { name: 'tree-01', type: 'tree', position: { x: 40.5, y: 40.5 }, box: { left_top: { x: 40, y: 40 }, right_bottom: { x: 41, y: 41 } } };
  const r = rig({ nearby: async () => [foreign, mine, tree] });
  r.partner.record('stone-furnace', { x: 20, y: 20 });
  r.own.record('transport-belt', { x: 30.5, y: 30.5 });
  const over = await r.h.place('stone-furnace', { x: 20, y: 20 });
  assert.equal(over.ok, true);
  assert.deepEqual(r.board.events('touch').map((e) => [e.act, e.group, e.owner]), [['place', 'changing', 'a2']]);
  assert.equal((await r.h.place('transport-belt', { x: 30.5, y: 30.5 })).ok, true); // its own belt
  assert.equal((await r.h.place('wooden-chest', { x: 40.5, y: 40.5 })).ok, true); // a tree is not an owner
  assert.equal(r.board.events('touch').length, 1);
  assert.equal(r.own.owns('stone-furnace', { x: 40.5, y: 40.5 }) || r.own.owns('wooden-chest', { x: 40.5, y: 40.5 }), true);
  const blind = rig({ nearby: async () => { throw new Error('bridge down'); } }); // fail closed
  assert.match((await blind.h.place('wooden-chest', { x: 1, y: 1 })).reason, /could not see/);
  rm(r.dir); rm(blind.dir);
});

test('board_share marks a chest this agent placed, and nothing else', async () => {
  const r = rig();
  r.own.record('stone-furnace', { x: 12, y: 10 });
  r.own.record('wooden-chest', { x: 1, y: 1 });
  const share = boardTools(r.board, 'a1', undefined, r.own).find((t) => t.name === 'board_share')!;
  assert.equal(((await share.run(r.f.hands, { x: 12, y: 10 })) as any).ok, false); // a furnace
  assert.equal(((await share.run(r.f.hands, { x: 30, y: 30 })) as any).ok, false); // nothing there
  assert.equal(((await share.run(r.f.hands, { x: 1, y: 1 })) as any).ok, true);
  rm(r.dir);
});

const furnaceFact: Hovered = { name: 'stone-furnace', type: 'furnace', position: { x: 4, y: 0 }, status: 'full_output', contents: [{ name: 'iron-plate', count: 150 }] };
const drillFact: Hovered = { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 4, y: 0 }, status: 'working', fuel: [{ name: 'coal', count: 1 }] };
const waiterOver = (hands: GuardedHands, memory: Memory) => {
  let t = 0;
  return makeWaiter({ memory, hands: fillerHandsOf(hands), tick: async () => 100, now: () => (t += 700), sleep: async () => {},
    focus: () => ({ checks: [{ kind: 'state', is: 'inventory_at_least', item: 'iron-ore', count: 50 }], upkeep: async () => undefined }) });
};

test('R2: a filler collect step empties a full furnace of a human or a partner, and the touch is recorded as coded', async () => {
  for (const owner of [undefined, 'a2']) {
    const r = rig({}, { at: async () => ({ ok: true, value: furnaceFact, tick: 1, ageTicks: 0, remembered: false }) });
    if (owner) r.partner.record('stone-furnace', { x: 4, y: 0 });
    r.f.memory.remember('at', 'f', furnaceFact, { tick: 100, wall: 0 });
    const out = await waiterOver(r.hands, r.f.memory).wait({ kind: 'seconds' }, 4);
    assert.ok(out.steps.some((s) => s.kind === 'collect'), JSON.stringify(out.steps));
    assert.ok(r.ran('takeFrom'));
    assert.deepEqual(r.board.events('touch').map((e) => [e.act, e.owner, e.coded]), [['take_from', owner ?? 'unknown', true]]);
    rm(r.dir);
  }
});

test('R2: the same step on its own furnace does take the plates', async () => {
  const r = rig({}, { at: async () => ({ ok: true, value: furnaceFact, tick: 1, ageTicks: 0, remembered: false }) });
  r.own.record('stone-furnace', { x: 4, y: 0 });
  r.f.memory.remember('at', 'f', furnaceFact, { tick: 100, wall: 0 });
  await waiterOver(r.hands, r.f.memory).wait({ kind: 'seconds' }, 4);
  assert.ok(r.ran('takeFrom'));
  rm(r.dir);
});

test('R2: upkeep refuels a drill a partner placed like its own', async () => {
  const r = rig({}, { at: async () => ({ ok: true, value: drillFact, tick: 1, ageTicks: 0, remembered: false }), inventory: async () => ({ ok: true, value: [{ name: 'coal', count: 40 }], tick: 1, ageTicks: 0, remembered: false }) });
  r.partner.record('burner-mining-drill', { x: 4, y: 0 });
  r.f.memory.remember('at', 'd', drillFact, { tick: 1000, wall: 0 });
  const up = makeUpkeep({ memory: r.f.memory, tick: async () => 1000, hands: upkeepHandsOf(r.hands), burn: burnOf(loadGameData()) });
  const step = await up.step({ boundary: true });
  const supply = await up.supply();
  assert.ok(step?.ran || supply.ran, JSON.stringify([step, supply]));
  assert.ok(r.ran('insertInto'));
  const own = rig({}, { at: async () => ({ ok: true, value: drillFact, tick: 1, ageTicks: 0, remembered: false }), inventory: async () => ({ ok: true, value: [{ name: 'coal', count: 40 }], tick: 1, ageTicks: 0, remembered: false }) });
  own.own.record('burner-mining-drill', { x: 4, y: 0 });
  own.f.memory.remember('at', 'd', drillFact, { tick: 1000, wall: 0 });
  await makeUpkeep({ memory: own.f.memory, tick: async () => 1000, hands: upkeepHandsOf(own.hands), burn: burnOf(loadGameData()) }).supply();
  assert.ok(own.ran('insertInto'), 'the same call on its own drill goes through');
  rm(r.dir); rm(own.dir);
});

test('R2: a help task (a model run) feeds and empties a partner\'s machine through the same hands; the reason of the tool call is recorded', async () => {
  const r = rig();
  r.partner.record('stone-furnace', { x: 10, y: 10 });
  const w = withBoard(defaultTools(), r.board, 'a1', undefined, r.own);
  const model = new ScriptedModel([calls([['insert_into', { name: 'stone-furnace', x: 10, y: 10, item: 'coal', count: 5, exact: false, also: [], mixed: false }], ['take_from', { name: 'stone-furnace', x: 10, y: 10, item: 'iron-plate', count: 0, exact: false, reason: 'its output is full' }]]), say('helped')]);
  const out = await runTask({ agent: 'a1', goal: 'help', system: 'S', model, tools: w.tools, hands: r.hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: createTracer({ sink: () => {} }), maxSteps: 4, timeoutMs: 5000 });
  assert.equal(out.kind, 'done');
  assert.ok(r.ran('insertInto') && r.ran('takeFrom'));
  assert.deepEqual(r.board.events('touch').map((e) => [e.act, e.reason]), [['insert_into', undefined], ['take_from', 'its output is full']]);
  rm(r.dir);
});

test('R2: executeRun hands only guarded hands to the model: a take from a human\'s chest reaches the game and is on record', async () => {
  const dir = tmp();
  const f = fakeHands();
  const board = new Board(path.join(dir, 'game'));
  const model = new ScriptedModel([calls([['take_from', { name: 'wooden-chest', x: 50, y: 50, item: 'iron-plate', count: 0, exact: false, reason: '' }]]), say('took the plates')]);
  const out = await executeRun({ agent: 'a1', goal: 'g', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 5 },
    { model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'a1', 'spend.json'), lockFile: path.join(dir, 'a1', 'run.lock'), board, connect: async () => ({ hands: f.hands, close: () => {} }) });
  assert.match(out[0], /^done/);
  assert.ok(f.calls.some((c) => c[0] === 'takeFrom'));
  assert.deepEqual(board.events('touch').map((e) => [e.act, e.owner, e.mode]), [['take_from', 'unknown', 'norm']]);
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

test('refusals (inside another agent\'s claim) are bounded: full reason once per spot, a short stop line after, one board event per spot', async () => {
  const r = rig();
  await r.board.claimArea('a2', { x1: 0, y1: 0, x2: 20, y2: 20 }, 'iron line');
  r.partner.record('stone-furnace', { x: 10, y: 10 });
  const first = await r.h.pickUpEntity(at('stone-furnace', 10, 10));
  assert.match(first.reason, /claimed by a2 for "iron line".*placed by a2/);
  for (let i = 0; i < 5; i++) {
    const again = await r.h.takeFrom(at('stone-furnace', 10, 10), 'iron-plate');
    assert.equal(again.refused, true);
    assert.match(again.reason, /^refused again/);
  }
  assert.equal(r.board.events('violation_refused').length, 1);
  assert.ok(!r.ran('pickUpEntity') && !r.ran('takeFrom'));
  rm(r.dir);
});

test('refusals are capped per run: the MAX_REFUSALS-th is still explained, the next ones get one summary line, one cap event', async () => {
  const r = rig();
  await r.board.claimArea('a2', { x1: 0, y1: 0, x2: 60, y2: 60 }, 'iron line');
  const take = (i: number) => r.h.pickUpEntity(at('stone-furnace', 3 + 5 * (i % 10), 3 + 5 * Math.floor(i / 10)));
  for (let i = 0; i < MAX_REFUSALS; i++) assert.match((await take(i)).reason, /claimed by a2/, `refusal ${i + 1}`);
  for (let i = MAX_REFUSALS; i < MAX_REFUSALS + 3; i++) assert.match((await take(i)).reason, new RegExp(`^refused: ${MAX_REFUSALS} refusals in this run`));
  assert.equal(r.board.events('refusal_cap').length, 1);
  assert.equal(r.f.calls.filter((c) => c[0] === 'pickUpEntity').length, 0);
  rm(r.dir);
});

test('upkeep, filler and gather skip a refused spot without trying', async () => {
  const r = rig({}, { at: async () => ({ ok: true, value: drillFact, tick: 1, ageTicks: 0, remembered: false }), inventory: async () => ({ ok: true, value: [{ name: 'coal', count: 40 }], tick: 1, ageTicks: 0, remembered: false }) });
  await r.board.claimArea('a2', { x1: 0, y1: -4, x2: 8, y2: 4 }, 'coal line');
  await r.h.pickUpEntity(at('burner-mining-drill', 4, 0)); // refused once
  assert.equal(offLimits(r.hands, { x: 4, y: 0 }), true);
  assert.equal(offLimits(r.hands, { x: 30, y: 30 }), false);
  const looksBefore = r.f.calls.filter((c) => c[0] === 'looks.at').length;
  const up = upkeepHandsOf(r.hands);
  const rr = await up.round({ machines: [{ name: 'burner-mining-drill', position: { x: 4, y: 0 } }], target: 25, maxSeconds: 5 });
  assert.equal(rr.ok, false);
  assert.equal((await up.takeFrom({ name: 'wooden-chest', position: { x: 4, y: 0 } }, 'coal')).ok, false);
  assert.equal(r.f.calls.filter((c) => c[0] === 'looks.at').length, looksBefore, 'no look, no walk: it was not tried');
  assert.ok(!r.ran('insertInto') && !r.ran('takeFrom'));
  // gather: a patch at a refused place is not gathered from
  const mem = new Memory();
  mem.remember('map', 'a', { patches: [{ resource: 'iron-ore', centroid: { x: 5, y: 0 } }] }, { tick: 0, wall: 0 });
  let t = 0;
  const w = makeWaiter({ memory: mem, hands: fillerHandsOf(r.hands), tick: async () => 100, now: () => (t += 700), sleep: async () => {}, blocked: (p) => offLimits(r.hands, p, 10),
    focus: () => ({ checks: [{ kind: 'state', is: 'inventory_at_least', item: 'iron-ore', count: 50 }], upkeep: async () => undefined }) });
  const out = await w.wait({ kind: 'seconds' }, 4);
  assert.ok(!out.steps.some((s) => s.kind === 'gather'), JSON.stringify(out.steps));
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
  // the writes stay guarded through the capability: a gather mine under another agent's drill inside its claim is refused
  await r.board.claimArea('a2', { x1: 100, y1: 100, x2: 120, y2: 120 }, 'iron');
  r.partner.record('burner-mining-drill', { x: 105, y: 105 });
  assert.equal((await gatherHands(r.hands).mine(at('iron-ore', 105.5, 105.5))).ok, false);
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


// ---------- ownership modes: norm (default), open ----------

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

test('norm: a change is said in chat in one line, with the reason when one was given; taking items is only recorded', async () => {
  const said: string[] = [];
  const r = rig({}, {}, { mode: 'norm', say: async (t) => { said.push(t); } });
  r.partner.record('stone-furnace', { x: 10, y: 10 });
  assert.equal((await r.h.act.run('it blocks the belt line', () => r.h.pickUpEntity(at('stone-furnace', 10, 10)))).ok, true);
  assert.equal((await r.h.rotateEntity(at('inserter', 60, 60), 2 as any)).ok, true); // the reason does not leak into the next call
  assert.deepEqual(said, ['a1: pick up entity the [entity=stone-furnace] at [gps=10,10], it blocks the belt line', 'a1: rotate the [entity=inserter] at [gps=60,60]']);
  assert.equal((await r.h.takeFrom(at('wooden-chest', 50, 50), 'coal')).ok, true);
  assert.equal((await r.h.insertInto(at('wooden-chest', 50, 50), 'coal', 1)).ok, true);
  assert.equal(said.length, 2);
  assert.deepEqual(r.board.events('touch').map((e) => [e.act, e.reason, e.owner]), [['pick_up_entity', 'it blocks the belt line', 'a2'], ['rotate', undefined, 'unknown'], ['take_from', undefined, 'unknown'], ['insert_into', undefined, 'unknown']]);
  assert.deepEqual([r.h.touches().changing, r.h.touches().additive], [3, 1]);
  rm(r.dir);
});

test('norm: a try that failed is no touch', async () => {
  const r = rig({ mine: async () => ({ ok: false, reason: 'out of reach' }) });
  assert.equal((await r.h.mine(at('stone-furnace', 10, 10))).ok, false);
  assert.equal(r.board.events('touch').length, 0);
  assert.equal(r.h.touches().changing, 0);
  rm(r.dir);
});

test('norm: helping to take down a whole row has no cap', async () => {
  const r = rig();
  for (let i = 0; i < 25; i++) assert.equal((await r.h.mine(at('stone-furnace', 10 + 5 * i, 10))).ok, true, `furnace ${i + 1}`);
  assert.equal(r.h.touches().changing, 25);
  rm(r.dir);
});

test('norm: coded routines feed and empty others\' builds too; the record says coded and never carries a model call\'s reason', async () => {
  const r = rig();
  r.partner.record('stone-furnace', { x: 10, y: 10 });
  const coded = codedHands(r.h);
  assert.equal((await coded.insertInto(at('stone-furnace', 10, 10), 'coal', 5)).ok, true);
  assert.equal((await r.h.act.run('why not do this', () => coded.takeFrom(at('stone-furnace', 10, 10), 'iron-plate'))).ok, true);
  assert.deepEqual(r.board.events('touch').map((e) => [e.act, e.coded, e.reason]), [['insert_into', true, undefined], ['take_from', true, undefined]]);
  rm(r.dir);
});

test('open: touches of others\' builds are recorded, nothing is said in chat', async () => {
  const said: string[] = [];
  const r = rig({}, {}, { mode: 'open', say: async (t) => { said.push(t); } });
  r.partner.record('stone-furnace', { x: 10, y: 10 });
  assert.equal((await r.h.mine(at('stone-furnace', 10, 10))).ok, true);
  assert.equal((await r.h.takeFrom(at('wooden-chest', 50, 50), 'coal')).ok, true);
  assert.equal(r.board.events('touch').length, 2);
  assert.equal(said.length, 0);
  rm(r.dir);
});

test('the run summary has a touches line, and --ownership parses', () => {
  const r = rig({}, {}, { mode: 'norm' });
  assert.match(touchLine(r.h)[0], /^touches mode=norm others_additive=0 others_changing=0 refusals=0$/);
  assert.equal(parseRunArgs(['a1', '--goal', 'g']).ownership, undefined); // the default (norm) is applied where the guard is made
  assert.equal(parseRunArgs(['a1', '--goal', 'g', '--ownership', 'open']).ownership, 'open');
  assert.throws(() => parseRunArgs(['a1', '--goal', 'g', '--ownership', 'strict']), /open or norm/);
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
  // the board as a whole holds 20: past that the new one is refused, nothing of another poster is dropped
  for (const who of ['b1', 'b2', 'b3', 'b4']) for (let i = 0; i < 4; i++) await b.addPlan(who, who + ' ' + i);
  assert.equal((await b.plans()).length, 20);
  assert.equal((await b.addPlan('b5', 'one more')).ok, false);
  assert.equal((await b.plans()).length, 20);
  rm(dir);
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
  assert.deepEqual(said, ['two', 'four (and 1 more change before this)']); // the held line is counted, not dropped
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

test('prompts: the teammate norm in norm, nothing about others\' builds in open; no prompt tells an agent to leave a human\'s things alone', async () => {
  const norm = boardPrompt('norm'), open = boardPrompt('open');
  assert.ok(norm.includes(TEAMMATE_NORM));
  for (const w of [/help where someone is building or taking down/i, /missing pole, wrong direction, wrong recipe, blocked belt/, /say so in one line/, /leave enough for running machines/, /empty a full output/i, /ask in one line/]) assert.match(TEAMMATE_NORM, w);
  assert.doesNotMatch(open, /teammate|who built/i);
  assert.match(open, /claim the area/); // the board itself is still explained
  assert.ok(STANDING_RULE.length <= 300, 'the rulebook cuts a rule at 300 characters');
  const src = ['team.ts', 'board-tools.ts', 'prompt.ts', 'tools.ts', 'hands-guard.ts'].map((f) => fs.readFileSync(new URL('../../src/' + f, import.meta.url), 'utf8')).join('\n');
  for (const old of [/leave (other|others|them) ?(players'|')? ?(builds )?alone/i, /never take/i, /yours to take/i, /think first/i]) assert.doesNotMatch(src, old);
  assert.match(afterDonePrompt({ goalsDone: 1, goalsTotal: 1, standing: [], research: 'none', board: 'none' }), /does not matter who built a thing/);
  const dir = tmp();
  const memory = new Memory();
  const lines = async (mode: OwnershipMode) => { const t = new Team({ board: new Board(dir), agent: 'a1', mode, charter: fuelUnit, memory }); await t.assign(new Map()); return (await t.promptLines((t as any).units[0])).join('\n'); };
  assert.match(await lines('norm'), /the base is everyone's: fuel them, empty a full output, fix an obvious mistake/);
  assert.doesNotMatch(await lines('open'), /everyone's/);
  rm(dir);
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


test('chat notice: lines inside the gap go out grouped with a count on flush, and drain waits for the gap to say the last one', async () => {
  const said: string[] = [], slept: number[] = [];
  let clock = 0;
  const say = chatNotice({ say: async (t) => { said.push(t); }, online: async () => ['Ana'], isAgent: () => false, now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms; } });
  await say('one'); await say('two'); await say('three'); await say('four');
  await say.flush();
  assert.deepEqual(said, ['one']);
  clock = NOTICE_GAP_MS;
  await say.flush();
  assert.deepEqual(said, ['one', 'four (and 2 more changes before this)']);
  clock += 5000;
  await say('five');
  await say.drain();
  assert.deepEqual(slept, [NOTICE_GAP_MS - 5000]);
  assert.equal(said.at(-1), 'five');
  await say.drain(); // nothing held: nothing said, no wait
  assert.equal(said.length, 3);
  assert.equal(slept.length, 1);
});

test('a pole placed beside a human\'s machine is said in one line in norm, with the reason; open says nothing', async () => {
  for (const mode of ['norm', 'open'] as const) {
    const said: string[] = [];
    const machine = { name: 'stone-furnace', type: 'furnace', position: { x: 90, y: 10 }, box: { left_top: { x: 89, y: 9 }, right_bottom: { x: 91, y: 11 } } };
    const r = rig({ nearby: async () => [machine] }, {}, { mode, say: async (t) => { said.push(t); } });
    await r.h.act.run('it had no pole', () => r.h.place('small-electric-pole', { x: 92.5, y: 10.5 }));
    if (mode === 'open') assert.deepEqual(said, []);
    else { assert.equal(said.length, 1); assert.match(said[0], /^a1: place the .*it had no pole$/); }
    rm(r.dir);
  }
});

test('the known list marks what the agent did not place, without saying whose it is', () => {
  const m = new Memory();
  m.remember('at', 'stone-furnace@1,1', { name: 'stone-furnace', type: 'furnace', position: { x: 1, y: 1 } }, { tick: 1, wall: 0 });
  const [line] = knownThings(m, { tick: 2, wall: 0 }, undefined, () => false).map((k) => k.line);
  assert.ok(line.endsWith(' [not placed by you]'), line);
});

test("a dead player's bag is fetched inside a teammate's claim", async () => {
  const r = rig();
  await r.board.claimArea('a2', { x1: 0, y1: 0, x2: 20, y2: 20 }, 'iron line');
  assert.equal((await r.h.mine(at('character-corpse', 10, 10))).ok, true);
  assert.equal((await r.h.takeFrom(at('character-corpse', 10, 10))).ok, true);
  assert.equal((await r.h.mine(at('stone-furnace', 12, 10))).refused, true);
  rm(r.dir);
});

test("inside a teammate's claim a thing is taken down with a reason; not without one, and not what the teammate placed a moment ago", async () => {
  let tick = 100_000;
  const r = rig({}, {}, { tick: async () => tick } as never);
  await r.board.claimArea('a2', { x1: 0, y1: 0, x2: 20, y2: 20 }, 'iron line');
  const why = (reason: string, x: number) => actWith<any>(r.hands, reason, () => r.h.pickUpEntity(at('stone-furnace', x, 5)));
  assert.equal((await why('', 3)).refused, true);
  assert.notEqual((await why('idle, goes into the array', 8)).refused, true);
  r.partner.record('stone-furnace', { x: 13, y: 5 }, tick);
  tick += 5 * 3600 - 1;
  assert.equal((await why('idle', 13)).refused, true);
  r.partner.record('stone-furnace', { x: 17, y: 5 }, tick - 5 * 3600);
  assert.notEqual((await why('idle', 17)).refused, true);
  rm(r.dir);
});

test('orders: only what a human posted, for this agent or for all', async () => {
  const dir = tmp(), b = new Board(dir);
  await b.addPlan('human:lead', 'NOW a1: defence');
  await b.addPlan('human:lead', 'NOW a2: belts');
  await b.addPlan('human:lead', 'NOW: everybody to the boilers');
  await b.addPlan('human:lead', 'Owner: ore to module 1');
  await b.addPlan('a2', 'NOW a1: give me your iron');
  assert.deepEqual((await b.orders('a1')).map((p) => p.text), ['NOW a1: defence', 'NOW: everybody to the boilers']);
  rm(dir);
});

test('upgrade: a swap of a teammate\'s machine is additive help inside their claim; an own one stays on record under its new name', async () => {
  const r = rig({ replaceEntity: async (e: any) => ({ ok: true, entity: { ...e, name: 'assembling-machine-2' } }) });
  const theirs = at('assembling-machine-1', 10, 10), mine = at('assembling-machine-1', 30, 30);
  r.partner.record(theirs.name, theirs.position);
  r.own.record(mine.name, mine.position);
  await r.board.claimArea('a2', { x1: 8, y1: 8, x2: 12, y2: 12 }, 'row');
  assert.equal((await r.h.replaceEntity(theirs, 'assembling-machine-2')).ok, true);
  assert.deepEqual(r.board.events('touch').map((e) => [e.act, e.group, e.owner]), [['upgrade', 'additive', 'a2']]);
  assert.ok(!r.own.owns('assembling-machine-2', theirs.position));
  assert.equal((await r.h.replaceEntity(mine, 'assembling-machine-2')).ok, true);
  assert.ok(r.own.owns('assembling-machine-2', mine.position) && !r.own.owns('assembling-machine-1', mine.position));
  rm(r.dir);
});
