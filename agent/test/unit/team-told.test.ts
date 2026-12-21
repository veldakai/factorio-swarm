// Team verdicts told: a teammate's finished unit is known by word (not open work, not re-checked, its places told apart from looks),
// an own contradicting look wins once, charter completion with one unit each, and a single-agent run is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, MAX_BUILT, PRESENCE_MS, VERDICT_TTL_MS, orderBuilt } from '../../src/board.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter } from '../../src/driver.ts';
import { evaluate, type Charter, type Results, type Verdict } from '../../src/goals.ts';
import { toldLines } from '../../src/known.ts';
import { runTask } from '../../src/loop.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { Team, RECHECK_DONE_AFTER_MS, WITHDRAW_EVERY_MS } from '../../src/team.ts';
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
  assert.ok(!spans.some((x) => x.name === 'team_reopen')); // no board, no told code: nothing withdrawn or re-opened
});

const nd = (id: string): Results => new Map([[id, { status: 'not_done' as const, reason: 'no fuel' }]]);
const freshReasons = async (s: Awaited<ReturnType<typeof setup>>) => (await s.board.allTasks('pax')).find((x) => x.goal.startsWith('plant:'))!;

test('the teller takes its report back when its own evaluation reads not_done, once per unit per 5 minutes, never on unknown', async () => {
  const s = await setup();
  s.at(60_000);
  assert.deepEqual(await s.pax.withdrawFailing(unknown('fuelled')), []); // unknown is no reason
  assert.equal((await freshReasons(s)).state, 'done');
  assert.deepEqual(await s.pax.withdrawFailing(nd('fuelled')), ['plant']);
  const t = await freshReasons(s);
  assert.equal(t.state, 'open');
  assert.match(t.reason, /my report is withdrawn: fuelled: no fuel/);
  assert.equal(t.report, undefined);
  await (s.juno as any).refreshTold(await s.board.allTasks('juno'));
  assert.equal(s.juno.toldGoal('boiler'), undefined); // the listener's word is gone with it
  // pax takes it again and finishes it; not_done again soon after is not withdrawn again, at 5 minutes it is (boundary)
  assert.ok((await s.pax.assign(new Map())).kind === 'work');
  await s.pax.assign(done(...PLANT, 'working'));
  s.at(60_000 + WITHDRAW_EVERY_MS - 1);
  assert.deepEqual(await s.pax.withdrawFailing(nd('fuelled')), []);
  s.at(60_000 + WITHDRAW_EVERY_MS);
  assert.deepEqual(await s.pax.withdrawFailing(nd('fuelled')), ['plant']);
  assert.equal(s.board.events('task_reopened').filter((e) => e.agent === 'pax').length, 2);
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('the listener at completion: an old word on a sustained unit asks the teller once; a fresh verdict settles it; existence units are not asked', async () => {
  const s = await setup(sustained);
  await s.juno.assign(done('bag', 'wood'));
  s.at(VERDICT_TTL_MS); // exactly as old as the limit: not older
  await s.board.list('pax'); // pax is on the board
  await (s.juno as any).refreshTold(await s.board.allTasks('juno'));
  assert.deepEqual(await s.juno.completion([]), { open: [], waiting: [] });
  s.at(VERDICT_TTL_MS + 1);
  await s.board.list('pax');
  const c = await s.juno.completion([]);
  assert.deepEqual(c, { open: [], waiting: ['plant: asked pax for a fresh verdict'] });
  await s.juno.completion([]);
  const asks = (await s.board.list('pax')).messages.filter((m) => m.from === 'juno');
  assert.equal(asks.length, 1); // one board line
  assert.match(asks[0]!.text, /fresh verdict/);
  await s.pax.completion([]); // pax's fresh verdict: it holds
  assert.deepEqual(await s.juno.completion([]), { open: [], waiting: [] });
  fs.rmSync(s.dir, { recursive: true, force: true });
  // existence only: nothing asked, whatever the age
  const dir = tmp();
  let clock = T0;
  const board = new Board(dir, { now: () => clock });
  const ex: Charter = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [{ ...charter.goals[0]!.children![0]!, children: charter.goals[0]!.children![0]!.children!.slice(0, 2) }] }] };
  const paxMem = new Memory();
  paxMem.remember('placed', 'b', { name: 'boiler', position: { x: 12, y: 40 } }, { tick: 1, wall: T0 });
  const pax = new Team({ board, agent: 'pax', charter: ex, memory: paxMem, now: () => clock }), juno = new Team({ board, agent: 'juno', charter: ex, memory: new Memory(), now: () => clock });
  assert.ok((await pax.assign(new Map())).kind === 'work');
  await pax.assign(done('plant', 'boiler', 'engine'));
  clock = T0 + RECHECK_DONE_AFTER_MS * 3;
  await juno.assign(new Map());
  assert.ok(juno.toldGoal('boiler')); // told, and old
  assert.deepEqual(await juno.completion([]), { open: [], waiting: [] });
  assert.equal((await board.list('pax')).messages.length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the listener at completion: a teller silent for more than 5 minutes is gone; its word is dropped and the unit goes back for the listener\'s own look', async () => {
  const s = await setup(sustained);
  await s.juno.assign(done('bag', 'wood'));
  s.at(VERDICT_TTL_MS + 1); // pax last did something on the board at T0
  await (s.juno as any).refreshTold(await s.board.allTasks('juno'));
  assert.ok(s.juno.toldGoal('boiler'));
  const c = await s.juno.completion([]);
  assert.match(c.waiting[0]!, /plant: pax is gone/);
  assert.deepEqual(c.open, ['boiler', 'working']);
  assert.equal(s.juno.toldGoal('boiler'), undefined);
  assert.deepEqual(await s.juno.reopen(c.open), ['plant']);
  const t = await freshReasons(s);
  assert.equal(t.state, 'open');
  assert.match(t.reason, /pax is gone .* boiler at 12,40/);
  assert.equal((await s.board.list('pax')).messages.length, 0); // nobody to ask
  assert.ok((await s.juno.assign(new Map())).kind === 'work'); // it takes the unit, and looks itself
  fs.rmSync(s.dir, { recursive: true, force: true });
  // presence boundary: exactly PRESENCE_MS of silence is still present
  const p = await setup(sustained);
  await p.juno.assign(done('bag', 'wood'));
  p.at(VERDICT_TTL_MS + 1);
  await p.board.list('pax'); // seen now
  p.at(VERDICT_TTL_MS + 1 + PRESENCE_MS);
  await (p.juno as any).refreshTold(await p.board.allTasks('juno'));
  assert.deepEqual((await p.juno.completion([])).waiting, ['plant: asked pax for a fresh verdict']);
  fs.rmSync(p.dir, { recursive: true, force: true });
});

test('the report keeps the engine when 20 belts stand: goal entities first, one per name before repeats, belts and poles last, then the cap', async () => {
  const dir = tmp();
  const board = new Board(dir, { now: () => T0 });
  const ch: Charter = { name: 'belts', version: 1, text: 'x', profile: {}, goals: [{ id: 'line', title: 'Line', kind: 'milestone', children: [
    { id: 'belts', title: 'Belts', kind: 'task', check: seen('transport-belt') },
    { id: 'engine', title: 'Engine', kind: 'task', check: seen('steam-engine') },
  ] }] };
  const mem = new Memory();
  for (let i = 0; i < 20; i++) mem.remember('placed', 'b' + i, { name: 'transport-belt', position: { x: 10 + i, y: 5 } }, { tick: 1, wall: T0 });
  mem.remember('placed', 'e', { name: 'steam-engine', position: { x: 3, y: 4 } }, { tick: 1, wall: T0 });
  const team = new Team({ board, agent: 'pax', charter: ch, memory: mem, now: () => T0 });
  assert.ok((await team.assign(new Map())).kind === 'work');
  await team.assign(done('line', 'belts', 'engine'));
  const t = (await board.allTasks('pax')).find((x) => x.goal.startsWith('line:'))!;
  assert.equal(t.report!.built.length, MAX_BUILT);
  assert.equal(t.report!.built[0]!.name, 'steam-engine');
  // the board orders too: a plain list of 20 belts and an engine, belts first in memory order
  const list = [...Array.from({ length: 20 }, (_, i) => ({ name: 'transport-belt', x: i, y: 0 })), { name: 'steam-engine', x: 3, y: 4 }, { name: 'small-electric-pole', x: 0, y: 1 }, { name: 'boiler', x: 1, y: 1 }];
  assert.deepEqual(orderBuilt(list).slice(0, 3).map((b) => b.name), ['steam-engine', 'boiler', 'transport-belt']);
  await board.reopen(t.id, 'pax', 'again');
  await board.claimTask(t.id, 'pax');
  await board.complete(t.id, 'pax', 'done', 'x', list);
  const r = (await board.allTasks('pax')).find((x) => x.id === t.id)!.report!;
  assert.equal(r.built.length, MAX_BUILT);
  assert.ok(r.built.some((b) => b.name === 'steam-engine') && r.built.some((b) => b.name === 'boiler'));
  assert.equal(r.built.at(-1)!.name, 'transport-belt'); // poles and belts after the rest, the cap cuts them
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a look contradicts only at the reported place: a machine of the same name elsewhere does not, a look around over the place that does not show it does', async () => {
  const s = await setup();
  s.at(60_000);
  await (s.juno as any).refreshTold(await s.board.allTasks('juno'));
  const g = (s.juno.units[0]!.goal.children!.find((c) => c.id === 'fuelled'))!;
  const no: Verdict = { status: 'not_done', reason: 'x' };
  s.junoMem.remember('at', 'mine', { name: 'boiler', position: { x: 30, y: 40 } }, { tick: 2, wall: T0 + 5 }); // its own boiler elsewhere
  assert.equal(s.juno.contradicts(g, no), false);
  s.junoMem.remember('at', 'near', { name: 'boiler', position: { x: 12.9, y: 40.2 } }, { tick: 3, wall: T0 + 6 }); // within a tile of the reported place
  assert.equal(s.juno.contradicts(g, no), true);
  s.junoMem.forget('at', 'near');
  const box = { left_top: { x: 0, y: 30 }, right_bottom: { x: 20, y: 50 } };
  s.junoMem.remember('around', 'a', { rect: { left_top: { x: 50, y: 30 }, right_bottom: { x: 70, y: 50 } }, entities: [] }, { tick: 4, wall: T0 + 7 }); // does not cover the place
  assert.equal(s.juno.contradicts(g, no), false);
  s.junoMem.remember('around', 'a', { rect: box, entities: [{ name: 'boiler', position: { x: 12, y: 40 } }] }, { tick: 5, wall: T0 + 8 }); // shows it
  assert.equal(s.juno.contradicts(g, no), false);
  s.junoMem.remember('around', 'a', { rect: box, entities: [{ name: 'boiler', position: { x: 18, y: 45 } }] }, { tick: 6, wall: T0 + 9 }); // covers the place, shows another one
  assert.equal(s.juno.contradicts(g, no), true);
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('driver: the teller\'s own look reading not_done takes its report back on the board, once, and traces it', async () => {
  const s = await setup();
  s.at(60_000);
  s.paxMem.remember('at', 'k', { name: 'boiler', type: 'boiler', position: { x: 12, y: 40 }, fuel: [] }, { tick: 90, wall: s.clock() }); // pax looks: no fuel
  const spans: SpanRecord[] = [];
  const tracer = createTracer({ sink: (r) => spans.push(r) });
  let tick = 100;
  const model = new ScriptedModel(Array.from({ length: 12 }, () => say('no')));
  await runCharter({
    agent: 'pax', charter, memory: s.paxMem, events: [], tracer, clock: { tick: async () => (tick += 10) }, team: s.pax, sleep: async () => {},
    runOne: async (goal, tr) => runTask({ agent: 'pax', goal, system: 'S', model, tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: tr, maxSteps: 3, timeoutMs: 5000 }),
  });
  const rs = s.board.events('task_reopened').filter((e) => e.agent === 'pax');
  assert.equal(rs.length, 1); // once, not each evaluation
  assert.match(String(rs[0]!.reason), /my report is withdrawn: fuelled/);
  assert.equal(spans.filter((x) => x.name === 'team_reopen' && x.attributes['swarm.team_withdrawn'] === 'plant').length, 1);
  fs.rmSync(s.dir, { recursive: true, force: true });
});
