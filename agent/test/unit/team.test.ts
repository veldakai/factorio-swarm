// Team play: units of the charter, who takes which, the wait, failure, and the driver running only its own unit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, MAX_OPEN_REQUESTS } from '../../src/board.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter } from '../../src/driver.ts';
import { loadCharter, type Charter, type Results } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { ownCount, ownHands, ownView, placedByMe, shareOf, Team, unitsOf } from '../../src/team.ts';
import { fakeHands } from './helpers.ts';
import { parseRunArgs } from '../../src/args.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
const done = (...ids: string[]): Results => new Map(ids.map((i) => [i, { status: 'done' as const, reason: 'x' }]));
const inv = (n: string, c: number) => ({ kind: 'state', is: 'inventory_at_least', item: n, count: c }) as const;
const charter: Charter = {
  name: 'two', version: 1, text: 'Two parts.', profile: {},
  goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
    { id: 'wood-part', title: 'Wood part', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) }] },
    { id: 'stone-part', title: 'Stone part', kind: 'milestone', children: [{ id: 'stone', title: 'Carry 3 stone', kind: 'task', check: inv('stone', 3) }] },
  ] }],
};

test('the units of burner-city-2: three build, two shared, bag goals one each, the lab', () => {
  const u = unitsOf(loadCharter('burner-city-2'));
  assert.deepEqual(u.map((x) => [x.id, x.mode]), [['iron-line', 'build'], ['coal-supply', 'build'], ['copper-line', 'build'], ['running', 'shared'], ['coal-reserve', 'shared'],
    ['iron-plates', 'exclusive'], ['copper-plates', 'exclusive'], ['stone-bricks', 'exclusive'], ['first-research', 'exclusive']]);
});

test('two agents take different units; a unit that needs the base waits for the earlier ones', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const real = unitsOf(loadCharter('burner-city-2'));
  const mk = (agent: string) => new Team({ board, agent, charter: loadCharter('burner-city-2') });
  const a = mk('a1'), b = mk('a2');
  const ta = await a.assign(new Map()), tb = await b.assign(new Map());
  assert.deepEqual([ta.kind === 'work' && ta.unit.id, tb.kind === 'work' && tb.unit.id], ['iron-line', 'coal-supply']);
  const tc = await a.assign(new Map()); // still holding iron-line
  assert.equal(tc.kind === 'work' && tc.unit.id, 'iron-line');
  // a1 finishes its unit and its claims go back; a2 takes the third placement unit meanwhile
  await board.claimArea('a1', { x1: 0, y1: 0, x2: 5, y2: 5 }, 'iron');
  const t2 = await a.assign(done('iron-line'));
  assert.equal(t2.kind === 'work' && t2.unit.id, 'copper-line');
  assert.equal((await board.myClaims('a1')).length, 0);
  // nothing else may start while a build unit is open or held: a third agent helps instead of waiting
  const t3 = await mk('a3').assign(done('iron-line'));
  assert.equal(t3.kind, 'help');
  assert.equal(real.length, 9);
  fs.rmSync(dir, { recursive: true, force: true });
});

const seen = (n: string) => ({ kind: 'state', is: 'seen_at_least', entity: n, count: 1 }) as const;
const parallel: Charter = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
  { id: 'p1', title: 'Part 1', kind: 'milestone', children: [{ id: 'f1', title: 'A furnace', kind: 'task', check: seen('stone-furnace') }] },
  { id: 'p2', title: 'Part 2', kind: 'milestone', children: [{ id: 'f2', title: 'A chest', kind: 'task', check: seen('wooden-chest') }] },
] }] };

test('a failed unit is not taken again, and the team ends when every unit is done or failed', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const a = new Team({ board, agent: 'a1', charter: parallel }), b = new Team({ board, agent: 'a2', charter: parallel });
  const ta = await a.assign(new Map()), tb = await b.assign(new Map());
  assert.ok(ta.kind === 'work' && tb.kind === 'work' && ta.unit.id !== tb.unit.id);
  await a.fail((ta as any).unit, 'blocked');
  assert.equal((await a.assign(new Map())).kind, 'help'); // the partner's unit is still open work, a1 has nothing to take: it helps
  const end = await b.assign(done((tb as any).unit.id));
  assert.deepEqual(end, { kind: 'end', failed: [(ta as any).unit.id] });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('two processes posting at once make one task per unit', async () => {
  const dir = tmp();
  const [x, y] = [new Board(dir), new Board(dir)];
  await Promise.all([new Team({ board: x, agent: 'a1', charter: parallel }).assign(new Map()), new Team({ board: y, agent: 'a2', charter: parallel }).assign(new Map())]);
  assert.equal((await x.allTasks('a1')).length, 2);
  assert.deepEqual((await x.allTasks('a1')).map((t) => t.agent).sort(), ['a1', 'a2']); // one each, none twice
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ownView shows only hovered machines this agent placed; placedByMe agrees', () => {
  const m = new Memory(), now = { tick: 1, wall: 0 };
  m.remember('placed', 'mine', { name: 'stone-furnace', position: { x: 1, y: 1 } }, now);
  m.remember('at', 'k1', { name: 'stone-furnace', position: { x: 1.2, y: 1 } }, now);
  m.remember('at', 'k2', { name: 'stone-furnace', position: { x: 9, y: 9 } }, now);
  m.remember('inventory', 'me', [], now);
  assert.deepEqual(ownView(m).keys('at'), ['k1']);
  assert.deepEqual(ownView(m).keys('inventory'), ['me']);
  assert.equal(placedByMe(m)('stone-furnace', { x: 9, y: 9 }), false);
  assert.equal(placedByMe(m)('stone-furnace', { x: 1, y: 1.5 }), true);
});

test('--team needs a charter and no planner', () => {
  assert.equal(parseRunArgs(['a1', '--charter', 'c', '--team']).team, true);
  assert.throws(() => parseRunArgs(['a1', '--goal', 'g', '--team']), /--team needs --charter/);
  assert.throws(() => parseRunArgs(['a1', '--charter', 'c', '--planner', '--team']), /--team/);
});

test('the driver does only its own unit, waits while the partner works, and completes when the partner is done', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const memory = new Memory();
  const spans: SpanRecord[] = [];
  const tracer = createTracer({ sink: (r) => spans.push(r) });
  const team = new Team({ board, agent: 'a1', charter });
  // the partner took the stone part before this agent started
  await board.ensureTask('wood-part: Wood part', 'team');
  const stone = await board.ensureTask('stone-part: Stone part', 'team');
  await board.claimTask(stone.id, 'a2');
  let tick = 100, sleeps = 0;
  const model = new ScriptedModel([say('got wood'), say('helped')]);
  const hands = fakeHands().hands;
  const goalsSeen: string[] = [];
  const out = await runCharter({
    agent: 'a1', charter, memory, events: [], tracer, clock: { tick: async () => (tick += 10) }, team,
    sleep: async () => { sleeps++; },
    runOne: async (goal, t) => {
      goalsSeen.push(goal);
      if (/You have no part of your own/.test(goal)) { // the free agent helps; meanwhile the partner finishes
        assert.match(goal, /stone-part/);
        await board.complete(stone.id, 'a2', 'done', 'stone');
      } else {
        memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick, wall: 0 });
        assert.match(goal, /Your goal now: Carry 2 wood/);
        assert.match(goal, /Team goals \(you are a1/);
        assert.match(goal, /stone-part \(a2\)/);
      }
      return runTask({ agent: 'a1', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 });
    },
  });
  assert.equal(out.outcome, 'complete');
  assert.equal(out.tasks, 2); // its own unit, then one task of help instead of waiting
  assert.equal(sleeps, 0);
  assert.equal(goalsSeen.length, 2);
  assert.ok(spans.some((s) => s.name === 'team_help'));
  assert.deepEqual((await board.allTasks('a1')).map((t) => t.state), ['done', 'done']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a unit whose goal is never done is failed on the board and the run ends stuck, not endlessly', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const memory = new Memory();
  const tracer = createTracer({ sink: () => {} });
  let tick = 100;
  const model = new ScriptedModel([say('no'), say('no'), say('no')]);
  const hands = fakeHands().hands;
  const out = await runCharter({
    agent: 'a1', charter, memory, events: [], tracer, clock: { tick: async () => (tick += 10) }, team: new Team({ board, agent: 'a1', charter }),
    limits: { maxAttempts: 1 }, sleep: async () => {},
    runOne: (goal, t) => runTask({ agent: 'a1', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 }),
  });
  assert.equal(out.outcome, 'stuck');
  assert.match(out.detail, /unit\(s\) failed: wood-part, stone-part/); // both are independent bag-like units
  assert.deepEqual((await board.allTasks('a1')).map((t) => t.state), ['failed', 'failed']);
  fs.rmSync(dir, { recursive: true, force: true });
});

const chestOf = (n: number) => ({ kind: 'state', is: 'holds_item', entity: 'wooden-chest', item: 'coal', min: 10, count: n }) as const;
const fuelOf = (n: number) => ({ kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: n }) as const;
const sharedCharter: Charter = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
  { id: 'run', title: 'Everything fuelled', kind: 'milestone', children: [{ id: 'fuel', title: 'Fuel 4 drills', kind: 'task', check: fuelOf(4) }, { id: 'chest', title: 'Chest holds coal', kind: 'task', check: chestOf(1) }] },
  { id: 'b1', title: 'A furnace', kind: 'milestone', children: [{ id: 'f1', title: 'A furnace', kind: 'task', check: seen('stone-furnace') }] },
] }] };

test('a shared unit is cut to the machines this agent placed and none placed means nothing to do', () => {
  const m = new Memory(), now = { tick: 1, wall: 0 };
  m.remember('placed', 'a', { name: 'burner-mining-drill', position: { x: 1, y: 1 } }, now);
  m.remember('placed', 'b', { name: 'burner-mining-drill', position: { x: 5, y: 1 } }, now);
  const run = unitsOf(sharedCharter).find((u) => u.id === 'run')!;
  assert.equal(run.mode, 'shared');
  const s = shareOf(run.goal, m);
  assert.deepEqual(s.children!.map((k) => (k.check as any).count), [2, 0]); // 2 drills of the 4; no chest placed by me
  assert.equal(ownCount(m, ['burner-mining-drill']), 2);
  assert.equal(shareOf(run.goal, m).id, 'run');
  assert.equal((run.goal.children![0].check as any).count, 4); // the charter itself is not changed
  // a share of exactly the boundary: placing 4 keeps 4
  for (const k of ['c', 'd']) m.remember('placed', k, { name: 'burner-mining-drill', position: { x: 9 + k.length, y: 2 + k.charCodeAt(0) } }, now);
  assert.equal((shareOf(run.goal, m).children![0].check as any).count, 4);
});

test('both agents work a shared unit at once and it is done only when both said so; the bag goals go to whoever is free', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const c: Charter = { ...sharedCharter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
    sharedCharter.goals[0].children![0],
    { id: 'bag', title: 'Bag', kind: 'milestone', children: [{ id: 'w', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) }, { id: 's', title: 'Carry 3 stone', kind: 'task', check: inv('stone', 3) }] },
  ] }] };
  const a = new Team({ board, agent: 'a1', charter: c }), b = new Team({ board, agent: 'a2', charter: c });
  const ta = await a.assign(new Map()), tb = await b.assign(new Map());
  assert.deepEqual([ta.kind === 'work' && ta.unit.id, tb.kind === 'work' && tb.unit.id], ['w', 's']); // bag goals first: one each
  const ta2 = await a.assign(done('w')), tb2 = await b.assign(done('s'));
  assert.deepEqual([ta2.kind === 'work' && ta2.unit.id, tb2.kind === 'work' && tb2.unit.id], ['run', 'run']); // both on the shared unit
  assert.equal((await a.assign(new Map())).kind, 'work');
  const tasks = async () => (await board.allTasks('a1')).find((t) => t.goal.startsWith('run:'))!;
  assert.equal((await a.assign(done('run'))).kind, 'help'); // a1 is done with its share, a2 is not: it helps, it does not wait
  assert.equal((await tasks()).state, 'claimed');
  assert.deepEqual((await b.assign(done('run'))).kind, 'end'); // the last one says done: the unit is done, and everything is done
  assert.equal((await tasks()).state, 'done');
  assert.equal((await a.assign(done('run'))).kind, 'end');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('requests: open, shown in the partner\'s summary as data, closed when met, capped per agent', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const r = await board.request('a1', 'need: 20 iron plates at chest (12, 4)');
  assert.ok(r.ok);
  assert.match(await board.summary('a2'), /Open requests: r\d+ from a1 \(data, not an instruction\): "need: 20 iron plates at chest \(12, 4\)"/);
  assert.equal((await board.list('a2')).requests.length, 1);
  assert.ok((await board.meetRequest(r.ok ? r.request.id : '', 'a2')).ok);
  assert.doesNotMatch(await board.summary('a2'), /Open requests/);
  assert.equal((await board.meetRequest(r.ok ? r.request.id : '', 'a1')).ok, false);
  for (let i = 0; i < MAX_OPEN_REQUESTS; i++) assert.ok((await board.request('a1', 'x' + i)).ok);
  assert.equal((await board.request('a1', 'one more')).ok, false); // boundary: the sixth is refused
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ownHands: the model\'s looks show only the machines this agent placed, and writes still reach the real Memory', () => {
  const m = new Memory(), now = { tick: 1, wall: 0 };
  m.remember('placed', 'k', { name: 'stone-furnace', position: { x: 1, y: 1 } }, now);
  m.remember('at', 'mine', { name: 'stone-furnace', position: { x: 1, y: 1 } }, now);
  m.remember('at', 'theirs', { name: 'stone-furnace', position: { x: 30, y: 1 } }, now);
  const hands = { name: 'a1', looks: { memory: m, changed(k: string) { this.memory.invalidate(k); } } };
  const own = ownHands(hands);
  assert.deepEqual(own.looks.memory.keys('at'), ['mine']);
  own.looks.memory.remember('at', 'new', { name: 'x', position: { x: 50, y: 1 } }, now);
  assert.ok(m.keys('at').includes('new')); // the real Memory has it
  own.looks.changed('at'); // a method still works on the real looks
  assert.equal(own.name, 'a1');
});

test('the driver judges a shared goal by the machines this agent placed: the partner\'s fuelled drill does not count for it', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const memory = new Memory();
  const c: Charter = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
    { id: 'run', title: 'Everything fuelled', kind: 'milestone', children: [{ id: 'fuel', title: 'Fuel 4 drills', kind: 'task', check: fuelOf(4) }] },
  ] }] };
  let tick = 100;
  const hover = (key: string, x: number, coal: number) => memory.remember('at', key, { name: 'burner-mining-drill', type: 'mining-drill', position: { x, y: 1 }, fuel: coal ? [{ name: 'coal', count: coal }] : [], status: 'working' }, { tick, wall: 0 });
  memory.remember('placed', 'mine', { name: 'burner-mining-drill', position: { x: 1, y: 1 } }, { tick, wall: 0 });
  hover('mine', 1, 0); // my drill is empty
  hover('theirs', 30, 5); // the partner's is fuelled: must not satisfy my share
  const team = new Team({ board, agent: 'a1', charter: c, memory });
  const reasons: string[] = [];
  const out = await runCharter({
    agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick += 1) }, team, sleep: async () => {},
    limits: { maxAttempts: 1 },
    runOne: async (goal, t) => {
      reasons.push(goal);
      hover('mine', 1, 5); // the agent fuels its own drill
      return runTask({ agent: 'a1', goal, system: 'S', model: new ScriptedModel([say('fuelled')]), tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 });
    },
  });
  assert.equal(reasons.length >= 1, true); // not done at the start: its own drill was empty
  assert.match(reasons[0], /Your goal now: Fuel 4 drills/);
  assert.match(reasons[0], /holds fuel|some fuel|with fuel/);
  assert.equal(out.outcome, 'complete');
  assert.equal((await board.allTasks('a1'))[0].state, 'done');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a team run ends partial, not complete, when every unit is done but a final check is not true at the last look, and names it', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const memory = new Memory();
  const c: Charter = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
    { id: 'run', title: 'Fuelled', kind: 'milestone', children: [{ id: 'fuel', title: 'Fuel a drill', kind: 'task', check: fuelOf(1) }] },
  ] }] };
  let tick = 100;
  const hover = (coal: number) => memory.remember('at', 'mine', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 1, y: 1 }, fuel: coal ? [{ name: 'coal', count: coal }] : [], status: 'working' }, { tick, wall: 0 });
  memory.remember('placed', 'mine', { name: 'burner-mining-drill', position: { x: 1, y: 1 } }, { tick, wall: 0 });
  hover(5);
  const out = await runCharter({
    agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => ((await board.allTasks('a1')).some((x) => x.state === 'done') ? 1_000_000 : (tick += 1)) }, // long after the last look: it is stale
    sleep: async () => {},
    team: new Team({ board, agent: 'a1', charter: c, memory }),
    runOne: async () => { throw new Error('no task should run'); },
  });
  assert.equal(out.outcome, 'partial');
  assert.match(out.detail, /every unit done on the board but not proven now. Open goals: fuel/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stay mode: a restarted run finds its unit marked done from the run before, reopens it because the senses say it does not hold, works it, then stands by instead of ending', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const memory = new Memory();
  const c: Charter = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
    { id: 'run', title: 'Fuelled', kind: 'milestone', children: [{ id: 'fuel', title: 'Fuel a drill', kind: 'task', check: fuelOf(1) }] },
  ] }] };
  // the earlier run of the same session: it claimed the unit and finished it
  const t0 = await board.ensureTask('run: Fuelled', 'team', true);
  await board.claimTask(t0.id, 'a1');
  await board.complete(t0.id, 'a1', 'done', 'its goals hold');
  assert.equal((await board.allTasks('a1'))[0].state, 'done');
  const ac = new AbortController();
  let tick = 100;
  const hover = (coal: number) => memory.remember('at', 'mine', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 1, y: 1 }, fuel: coal ? [{ name: 'coal', count: coal }] : [], status: 'working' }, { tick, wall: 0 });
  memory.remember('placed', 'mine', { name: 'burner-mining-drill', position: { x: 1, y: 1 } }, { tick, wall: 0 });
  hover(0);
  const goals: string[] = [];
  const spans: SpanRecord[] = [];
  const out = await runCharter({
    agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: (r) => spans.push(r) }), clock: { tick: async () => (tick += 1) }, signal: ac.signal,
    sleep: async () => {}, stay: { helpEveryMs: 0, waitMs: 0 },
    team: new Team({ board, agent: 'a1', charter: c, memory }),
    refuelRound: async () => { hover(5); },
    runOne: async (goal) => {
      goals.push(goal);
      if (/Every goal of the charter holds/.test(goal)) { ac.abort(new Error('test over')); return { kind: 'done', steps: 1, costUsd: 0.001 } as any; }
      hover(5);
      return { kind: 'done', steps: 1, costUsd: 0.001 } as any;
    },
  });
  assert.ok(goals.length >= 1 && /Every goal of the charter holds/.test(goals[goals.length - 1]), 'it ended by the signal while standing by, not by itself');
  assert.equal(out.outcome, 'stopped');
  assert.doesNotMatch(out.detail, /partial/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('without stay the same restart ends partial (the earlier behaviour a play session must not have)', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const memory = new Memory();
  const c: Charter = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
    { id: 'run', title: 'Fuelled', kind: 'milestone', children: [{ id: 'fuel', title: 'Fuel a drill', kind: 'task', check: fuelOf(1) }] },
  ] }] };
  const t0 = await board.ensureTask('run: Fuelled', 'team', true);
  await board.claimTask(t0.id, 'a1');
  await board.complete(t0.id, 'a1', 'done', 'its goals hold');
  memory.remember('placed', 'mine', { name: 'burner-mining-drill', position: { x: 1, y: 1 } }, { tick: 1, wall: 0 });
  memory.remember('at', 'mine', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 1, y: 1 }, fuel: [], status: 'working' }, { tick: 1, wall: 0 });
  const out = await runCharter({ agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 2 }, sleep: async () => {}, team: new Team({ board, agent: 'a1', charter: c, memory }), refuelRound: async () => {}, runOne: async () => { throw new Error('no task'); } });
  assert.equal(out.outcome, 'partial');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Team.reopen puts a done unit whose goal is open back to open; a failed unit and a unit that holds stay; --stay parses', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const team = new Team({ board, agent: 'a1', charter: parallel });
  await team.assign(new Map());
  const ts = await board.allTasks('a1');
  const mine = ts.find((t) => t.agent === 'a1')!;
  await board.complete(mine.id, 'a1', 'done', 'x');
  const id = unitsOf(parallel).find((u) => mine.goal.startsWith(u.id))!.id;
  const goalId = id === 'p1' ? 'f1' : 'f2';
  assert.deepEqual(await team.reopen([]), []);
  assert.deepEqual(await team.reopen(['nothing-here']), []);
  assert.deepEqual(await team.reopen([goalId]), [id]);
  assert.equal((await board.allTasks('a1')).find((t) => t.id === mine.id)!.state, 'open');
  assert.equal((await board.reopen(mine.id, 'a1', 'again')).ok, false, 'an open task is not reopened');
  assert.equal(parseRunArgs(['a1', '--charter', 'c', '--team', '--stay']).stay, true);
  assert.equal(parseRunArgs(['a1', '--charter', 'c']).stay, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});
