// Team verdicts told: a teammate's finished unit is known by word (not open work, not re-checked, its places told apart from looks),
// an own contradicting look wins once, charter completion with one unit each, and a single-agent run is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter } from '../../src/driver.ts';
import { evaluate, type Charter, type Results } from '../../src/goals.ts';
import { toldLines } from '../../src/known.ts';
import { runTask } from '../../src/loop.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { Team, RECHECK_DONE_AFTER_MS } from '../../src/team.ts';
import { fakeHands } from './helpers.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'told-'));
const done = (...ids: string[]): Results => new Map(ids.map((i) => [i, { status: 'done' as const, reason: 'x' }]));
const unknown = (...ids: string[]): Results => new Map(ids.map((i) => [i, { status: 'unknown' as const, reason: 'stale look' }]));
const seen = (n: string) => ({ kind: 'state', is: 'seen_at_least', entity: n, count: 1 }) as const;
const T0 = 1_000_000;
const PLANT = ['plant', 'boiler', 'engine', 'fuelled'];
/** A plant unit (placements and a fuel check: an exclusive unit) and a bag unit. */
const charter: Charter = {
  name: 'plant-and-bag', version: 1, text: 'Plant and bag.', profile: {},
  goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
    { id: 'plant', title: 'Steam plant', kind: 'milestone', children: [
      { id: 'boiler', title: 'A boiler', kind: 'task', check: seen('boiler') },
      { id: 'engine', title: 'A steam engine', kind: 'task', check: seen('steam-engine') },
      { id: 'fuelled', title: 'A fuelled boiler', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'boiler', count: 1 } },
    ] },
    { id: 'bag', title: 'Wood', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] },
  ] }],
};
const sustained: Charter = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
  { id: 'plant', title: 'Steam plant', kind: 'milestone', children: [
    { id: 'boiler', title: 'A boiler', kind: 'task', check: seen('boiler') },
    { id: 'working', title: 'The boiler keeps working', kind: 'task', sustainMinutes: 1, check: { kind: 'state', is: 'working_count', entity: 'boiler', count: 1 } },
  ] },
  { id: 'bag', title: 'Wood', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] },
] }] };

/** pax builds the plant and the board says so; juno has not looked at it. */
async function setup(ch: Charter = charter) {
  const dir = tmp();
  let clock = T0;
  const board = new Board(dir, { now: () => clock });
  const paxMem = new Memory(), junoMem = new Memory();
  paxMem.remember('placed', 'b', { name: 'boiler', position: { x: 12, y: 40 } }, { tick: 1, wall: T0 });
  paxMem.remember('placed', 'e', { name: 'steam-engine', position: { x: 14.04, y: 40 } }, { tick: 1, wall: T0 });
  paxMem.remember('placed', 'x', { name: 'stone-furnace', position: { x: 1, y: 1 } }, { tick: 1, wall: T0 }); // not of the unit
  const pax = new Team({ board, agent: 'pax', charter: ch, memory: paxMem, now: () => clock });
  const juno = new Team({ board, agent: 'juno', charter: ch, memory: junoMem, now: () => clock });
  const t = await pax.assign(new Map());
  assert.ok(t.kind === 'work' && t.unit.id === 'plant');
  const j = await juno.assign(new Map()); // juno takes the bag unit while pax builds
  assert.ok(j.kind === 'work' && j.unit.id === 'bag');
  await pax.assign(done(...PLANT, 'working'));
  return { dir, board, pax, juno, paxMem, junoMem, at: (ms: number) => { clock = T0 + ms; }, clock: () => clock };
}

test('the finisher posts what it built with where: the unit entities only, from its placements and looks; a reopen forgets the report', async () => {
  const s = await setup();
  const t = (await s.board.allTasks('pax')).find((x) => x.goal.startsWith('plant:'))!;
  assert.equal(t.state, 'done');
  assert.deepEqual(t.report, { by: 'pax', at: T0, built: [{ name: 'boiler', x: 12, y: 40 }, { name: 'steam-engine', x: 14, y: 40 }] });
  await s.board.reopen(t.id, 'pax', 'again');
  assert.equal((await s.board.allTasks('pax')).find((x) => x.id === t.id)!.report, undefined);
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('a teammate finished unit: its goals read done by word in the prompt and the evaluate span, are not open work, take no turn, and the other agent does its own unit', async () => {
  const s = await setup();
  s.at(4 * 60_000);
  const spans: SpanRecord[] = [];
  const tracer = createTracer({ sink: (r) => spans.push(r) });
  const goalsSeen: string[] = [];
  let tick = 100;
  const model = new ScriptedModel([say('got wood')]);
  const out = await runCharter({
    agent: 'juno', charter, memory: s.junoMem, events: [], tracer, clock: { tick: async () => (tick += 10) }, team: s.juno, sleep: async () => {},
    runOne: async (goal, tr) => {
      goalsSeen.push(goal);
      s.junoMem.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick, wall: s.clock() });
      return runTask({ agent: 'juno', goal, system: 'S', model, tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: tr, maxSteps: 3, timeoutMs: 5000 });
    },
  });
  assert.equal(out.outcome, 'complete');
  assert.equal(goalsSeen.length, 1); // one turn: its own unit, none spent on the plant
  const g = goalsSeen[0]!;
  assert.match(g, /Your goal now: Carry 2 wood/);
  assert.match(g, /\[x\] A boiler \(told by pax 4 min ago\)/);
  assert.match(g, /\[x\] A fuelled boiler \(told by pax 4 min ago\)/);
  assert.match(g, /pax says \(plant, 4 min ago\): boiler at 12, 40; steam-engine at 14, 40/);
  assert.doesNotMatch(g, /\[ \] A boiler/);
  const ev = spans.filter((x) => x.name === 'evaluate').at(-1)!.attributes;
  assert.equal(ev['swarm.verdict.boiler'], 'done');
  assert.equal(ev['swarm.verdict_source.boiler'], 'told');
  assert.equal(ev['swarm.told_by.boiler'], 'pax');
  assert.equal(ev['swarm.told_age_s.boiler'], 240);
  assert.equal(ev['swarm.goal.boiler'], 'done: told by pax 4 min ago');
  assert.equal(ev['swarm.verdict_source.wood'], undefined); // its own verdict carries no source
  assert.equal(ev['swarm.verdict_source.plant'], 'told'); // the unit as a whole
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('told places are not looks: no goal check reads them, they are not in the own facts, and they are rendered apart', async () => {
  const s = await setup();
  s.at(60_000);
  const tasks = await s.board.allTasks('juno');
  await (s.juno as any).refreshTold(tasks);
  assert.deepEqual(s.junoMem.keys('at'), []);
  assert.deepEqual(s.junoMem.keys('placed'), []);
  assert.equal(s.junoMem.keys('told').length, 2);
  const r = evaluate(charter, { memory: s.junoMem, events: [], tick: 100 });
  assert.notEqual(r.get('boiler')!.status, 'done'); // the check sees no look
  assert.notEqual(r.get('engine')!.status, 'done');
  const lines = toldLines(s.junoMem, s.clock());
  assert.match(lines[0]!, /not your looks/);
  assert.deepEqual(lines.slice(1), ['- pax says (plant, 60 s ago): boiler at 12, 40; steam-engine at 14, 40']);
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('this agent\'s own later look that contradicts the word re-opens the unit once, with the reason, and the word is withdrawn', async () => {
  const s = await setup();
  s.at(60_000);
  const spans: SpanRecord[] = [];
  const tracer = createTracer({ sink: (r) => spans.push(r) });
  const goalsSeen: string[] = [];
  let tick = 100;
  const model = new ScriptedModel(Array.from({ length: 12 }, () => say('no')));
  const out = await runCharter({
    agent: 'juno', charter, memory: s.junoMem, events: [], tracer, clock: { tick: async () => (tick += 10) }, team: s.juno, sleep: async () => {},
    runOne: async (goal, tr) => {
      goalsSeen.push(goal);
      if (goalsSeen.length === 1) { // looks at the boiler: it has no fuel (a look taken after the report)
        s.junoMem.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick, wall: s.clock() });
        s.at(120_000);
        s.junoMem.remember('at', 'k', { name: 'boiler', type: 'boiler', position: { x: 12, y: 40 }, fuel: [] }, { tick, wall: s.clock() });
      }
      return runTask({ agent: 'juno', goal, system: 'S', model, tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: tr, maxSteps: 3, timeoutMs: 5000 });
    },
  });
  assert.equal(out.outcome, 'stuck'); // it works the plant now and does not manage it in this script
  assert.match(goalsSeen[1]!, /Your goal now: A steam engine/); // the unit is its own work again, nothing of it taken by word
  assert.doesNotMatch(goalsSeen[1]!, /pax says/);
  const rs = s.board.events('task_reopened').filter((e) => e.agent === 'juno');
  assert.equal(rs.length, 1);
  assert.match(String(rs[0]!.reason), /pax's word contradicted by my own look: fuelled/);
  const reopens = spans.filter((x) => x.name === 'team_reopen' && x.attributes['swarm.team_contradicted']);
  assert.equal(reopens.length, 1); // once
  assert.equal(s.junoMem.keys('told').length, 0);
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('a look that does not contradict (the entity is fuelled) keeps the word; an unknown or older look does not re-open', async () => {
  const s = await setup();
  s.at(60_000);
  await (s.juno as any).refreshTold(await s.board.allTasks('juno'));
  const g = (id: string) => (s.juno.units[0]!.goal.children!.find((c) => c.id === id))!;
  assert.equal(s.juno.contradicts(g('fuelled'), { status: 'unknown', reason: 'x' }), false);
  assert.equal(s.juno.contradicts(g('fuelled'), { status: 'not_done', reason: 'x' }), false); // no look of a boiler at all
  s.junoMem.remember('at', 'k', { name: 'boiler', position: { x: 12, y: 40 } }, { tick: 1, wall: T0 - 1 }); // a look from before the report
  assert.equal(s.juno.contradicts(g('fuelled'), { status: 'not_done', reason: 'x' }), false);
  s.junoMem.remember('at', 'k', { name: 'boiler', position: { x: 12, y: 40 } }, { tick: 2, wall: T0 + 5 });
  assert.equal(s.juno.contradicts(g('fuelled'), { status: 'not_done', reason: 'x' }), true);
  assert.equal(s.juno.dropTold('plant', 'why'), true);
  assert.equal(s.juno.dropTold('plant', 'why'), false); // once per unit
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('charter completion with one unit each: the finisher\'s own final check settles its unit; the other agent takes it by word, unless the finisher\'s fresh final check says it does not hold', async () => {
  const s = await setup();
  s.at(60_000);
  await s.juno.assign(done('bag', 'wood'));
  assert.deepEqual(await s.juno.completion([]), { open: [], waiting: [] }); // no verdict of pax yet: its done mark stands
  assert.deepEqual(await s.pax.completion([]), { open: [], waiting: [] });
  assert.deepEqual(await s.juno.completion([]), { open: [], waiting: [] }); // pax's final check held
  // pax's final check no longer holds: it says so, juno waits for it and does not hold the unit by word
  await s.pax.completion(['fuelled']);
  assert.deepEqual((await s.juno.completion([])).waiting, ["plant: pax's own final check says it does not hold"]);
  await (s.juno as any).refreshTold(await s.board.allTasks('juno'));
  assert.equal(s.juno.toldGoal('boiler'), undefined);
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('help turns: a unit the board shows done is not looked at again, unless a teammate asked or a sustained goal was finished long ago', async () => {
  const s = await setup(sustained);
  const unk = unknown('working');
  s.at(60_000);
  const jobOf = async (team: Team) => { const h = await team.helpTurn(team.units[0]!, 'pax', unk, 8); return h.kind === 'model' ? h.job : 'idle'; };
  assert.notEqual(await jobOf(s.juno), 'recheck'); // done a minute ago
  assert.notEqual(await jobOf(s.pax), 'recheck'); // its own finished unit, too (the lab8 pattern)
  await s.board.message('pax', 'juno', 'please check plant, the engine looks off', null);
  assert.equal(await jobOf(s.juno), 'recheck'); // the teammate asked
  fs.rmSync(s.dir, { recursive: true, force: true });
  const l = await setup(sustained);
  l.at(RECHECK_DONE_AFTER_MS - 1);
  assert.notEqual(await jobOf(l.juno), 'recheck'); // sustained, not long enough ago (boundary)
  l.at(RECHECK_DONE_AFTER_MS);
  assert.equal(await jobOf(l.juno), 'recheck'); // sustained and long ago
  fs.rmSync(l.dir, { recursive: true, force: true });
  // a unit that is not done is looked at as before
  const d = tmp();
  const board = new Board(d);
  const a = new Team({ board, agent: 'a', charter }), b = new Team({ board, agent: 'b', charter });
  assert.ok((await a.assign(new Map())).kind === 'work');
  const h = await b.helpTurn(b.units[0]!, 'a', unknown('boiler'), 8);
  assert.ok(h.kind === 'model' && h.job === 'recheck');
  // a unit nobody started has nothing to look at (the lab8 pattern: re-checks of units still open)
  const o = await b.helpTurn(b.units[0]!, 'a', unknown('wood'), 8);
  assert.ok(o.kind === 'idle' || o.job !== 'recheck');
  fs.rmSync(d, { recursive: true, force: true });
});

test('a single agent run is unchanged: no source attribute, no told lines, the prompt has no told word', async () => {
  const spans: SpanRecord[] = [];
  const tracer = createTracer({ sink: (r) => spans.push(r) });
  const memory = new Memory();
  const goalsSeen: string[] = [];
  let tick = 100;
  const model = new ScriptedModel([say('ok')]);
  const out = await runCharter({
    agent: 'solo', charter: { ...charter, goals: [charter.goals[0]!.children![1]!] }, memory, events: [], tracer, clock: { tick: async () => (tick += 10) },
    runOne: async (goal, tr) => {
      goalsSeen.push(goal);
      memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick, wall: 0 });
      return runTask({ agent: 'solo', goal, system: 'S', model, tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: tr, maxSteps: 3, timeoutMs: 5000 });
    },
  });
  assert.equal(out.outcome, 'complete');
  assert.doesNotMatch(goalsSeen.join('\n'), /told|says \(/);
  assert.ok(!spans.some((x) => Object.keys(x.attributes).some((k) => /verdict_source|told_/.test(k))));
});
