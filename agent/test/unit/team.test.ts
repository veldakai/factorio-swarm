// Team play: units of the charter, who takes which, the wait, failure, and the driver running only its own unit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, MAX_OPEN_REQUESTS } from '../../src/board.ts';
import { Budget } from '../../src/budget.ts';
import { BUDGET_WAIT_MS, MAX_LOOK_TURNS, runCharter } from '../../src/driver.ts';
import { evaluate, loadCharter, type Charter, type Results } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { ownCount, placedByMe, Team, unitsOf } from '../../src/team.ts';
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

test('placedByMe: this agent placed a machine of that name within a tile', () => {
  const m = new Memory(), now = { tick: 1, wall: 0 };
  m.remember('placed', 'mine', { name: 'stone-furnace', position: { x: 1, y: 1 } }, now);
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

test('a shared unit counts the charter\'s numbers over every machine looked at, whoever placed it; none looked at is unknown, never done', () => {
  const m = new Memory(), now = { tick: 1, wall: 0 };
  m.remember('placed', 'a', { name: 'burner-mining-drill', position: { x: 1, y: 1 } }, now); // placed, but never looked at
  const run = unitsOf(sharedCharter).find((u) => u.id === 'run')!;
  assert.equal(run.mode, 'shared');
  assert.equal(ownCount(m, ['burner-mining-drill']), 1);
  assert.equal((run.goal.children![0]!.check as any).count, 4); // the charter's count, not the number this agent placed
  const v0 = evaluate(sharedCharter, { memory: m, events: [], tick: 2 });
  assert.equal(v0.get('fuel')!.status, 'unknown');
  assert.equal(v0.get('fuel')!.look, 'look_at');
  assert.match(v0.get('fuel')!.reason, /no burner-mining-drill looked at/);
  assert.equal(v0.get('run')!.status, 'unknown');
  // two of mine and two of the partner's, all looked at and fuelled: the charter's 4 are met
  const hov = (k: string, x: number) => m.remember('at', k, { name: 'burner-mining-drill', position: { x, y: 1 }, fuel: [{ name: 'coal', count: 5 }], status: 'working' }, now);
  for (const [k, x] of [['m1', 1], ['m2', 2], ['t1', 30], ['t2', 31]] as const) hov(k, x);
  assert.equal(evaluate(sharedCharter, { memory: m, events: [], tick: 2 }).get('fuel')!.status, 'done');
});

test('a goal whose target count is 0 is unknown with the look that settles it, also in a sustained window', () => {
  const m = new Memory();
  const zero = { id: 'z', title: 'z', kind: 'task', check: { kind: 'state', is: 'working_count', entity: 'burner-mining-drill', count: 0 }, sustainMinutes: 2 } as const;
  const fuel0 = { id: 'f', title: 'f', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'stone-furnace', count: 0 } } as const;
  const r = evaluate({ ...charter, goals: [zero, fuel0] }, { memory: m, events: [], tick: 5 });
  for (const id of ['z', 'f']) { assert.equal(r.get(id)!.status, 'unknown'); assert.equal(r.get(id)!.look, 'look_at'); assert.match(r.get(id)!.reason, /target count is 0/); }
});

test('two agents work a shared unit: a1 says done, a2 has an unknown goal until it has looked, then the unit is done', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const c: Charter = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
    { id: 'run', title: 'Everything fuelled', kind: 'milestone', children: [{ id: 'fuel', title: 'Fuel 2 drills', kind: 'task', check: fuelOf(2) }] },
  ] }] };
  const a = new Team({ board, agent: 'a1', charter: c }), b = new Team({ board, agent: 'a2', charter: c });
  const ta = await a.assign(new Map()), tb = await b.assign(new Map());
  assert.deepEqual([ta.kind === 'work' && ta.unit.id, tb.kind === 'work' && tb.unit.id], ['run', 'run']); // both on the shared unit
  const tasks = async () => (await board.allTasks('a1')).find((t) => t.goal.startsWith('run:'))!;
  assert.equal((await a.assign(done('run', 'fuel'))).kind, 'help'); // a1 is done with its share, a2 is not: it helps, it does not wait
  const unknown: Results = new Map([['run', { status: 'done', reason: 'x' }], ['fuel', { status: 'unknown', reason: 'no drill looked at', look: 'look_at' }]]);
  const t2 = await b.assign(done('run', 'fuel'), unknown); // a2 says done, but its goal is unknown now: it has not looked at the machines
  assert.equal(t2.kind, 'work');
  assert.equal((await tasks()).state, 'claimed');
  assert.equal((await b.assign(done('run', 'fuel'))).kind, 'end'); // looked, the goals hold: the unit is done and everything is done
  assert.equal((await tasks()).state, 'done');
  assert.equal((await a.assign(done('run', 'fuel'))).kind, 'end');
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

test('a unit is not done on the board while one of its goals is unknown', async () => {
  const board = new Board(tmp());
  const team = new Team({ board, agent: 'a1', charter });
  const wood = (await board.allTasks('a1'))[0] ?? (await board.ensureTask('wood-part: Wood part', 'team'));
  await board.ensureTask('stone-part: Stone part', 'team');
  await board.claimTask(wood.id, 'a1');
  const unknown = new Map(done('wood-part', 'wood', 'stone-part', 'stone')); unknown.set('wood', { status: 'unknown', reason: 'no look', look: 'look_inventory' });
  const t1 = await team.assign(done('wood-part', 'wood', 'stone-part', 'stone'), unknown);
  assert.equal(t1.kind, 'work'); // not completed: its goal is unknown now
  assert.equal(((t1 as any).unit).id, 'wood-part');
  assert.equal((await board.allTasks('a1')).find((t) => t.goal.startsWith('wood-part'))!.state, 'claimed');
  const t2 = await team.assign(done('wood-part', 'wood', 'stone-part', 'stone'));
  assert.equal((await board.allTasks('a1')).find((t) => t.goal.startsWith('wood-part'))!.state, 'done'); // with no unknown it is done
  assert.notEqual(t2.kind, 'end');
});

test('a unit with no open goal but an unknown one leads to a look turn, not a stuck exit', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const memory = new Memory();
  const c: Charter = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
    { id: 'run', title: 'Run', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) }, { id: 'fuel', title: 'Fuel a drill', kind: 'task', check: fuelOf(1) }] },
  ] }] };
  let tick = 100;
  const hover = () => memory.remember('at', 'd', { name: 'burner-mining-drill', position: { x: 1, y: 1 }, fuel: [{ name: 'coal', count: 5 }], status: 'working' }, { tick, wall: 0 });
  hover(); // fresh now: the fuel goal latches done at the first evaluation
  const prompts: string[] = [];
  const out = await runCharter({
    agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => tick }, team: new Team({ board, agent: 'a1', charter: c, memory }), sleep: async () => {},
    runOne: async (goal, t) => {
      prompts.push(goal);
      if (prompts.length === 1) { memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick: tick + 20000, wall: 0 }); tick += 20000; } // the wood is carried; the drill look is stale by now
      else hover(); // the look turn: the agent looks at the drill again
      return runTask({ agent: 'a1', goal, system: 'S', model: new ScriptedModel([say('ok')]), tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 });
    },
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /Your goal now: Fuel a drill/);
  assert.match(prompts[1], /unknown.*look_at/s);
  assert.equal(out.outcome, 'complete');
  assert.equal((await board.allTasks('a1'))[0].state, 'done');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the look-turn limit is per goal: when it is reached the run ends stuck naming the unknown goals', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const memory = new Memory();
  const c: Charter = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
    { id: 'run', title: 'Run', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) }, { id: 'fuel', title: 'Fuel a drill', kind: 'task', check: fuelOf(1) }] },
  ] }] };
  let tick = 100;
  memory.remember('at', 'd', { name: 'burner-mining-drill', position: { x: 1, y: 1 }, fuel: [{ name: 'coal', count: 5 }], status: 'working' }, { tick, wall: 0 });
  let turns = 0;
  const out = await runCharter({
    agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => tick }, team: new Team({ board, agent: 'a1', charter: c, memory }), sleep: async () => {},
    // default attempt limits: look turns do not count as attempts. The drill look is fresh at the first evaluation, stale once the first turn has passed
    runOne: async (goal, t) => { turns++; if (turns === 1) { memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick: tick + 20000, wall: 0 }); tick += 20000; } /* then the agent never looks: the drill stays stale */ return runTask({ agent: 'a1', goal, system: 'S', model: new ScriptedModel([say('ok')]), tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 }); },
  });
  assert.equal(out.outcome, 'stuck', `${turns} ${out.detail}`);
  assert.equal(turns, 1 + MAX_LOOK_TURNS, out.detail); // the wood turn, then the limit of that goal exactly
  assert.match(out.detail, /still unknown after 4 look turns each: fuel: /);
  assert.equal((await board.allTasks('a1')).some((x) => x.state === 'failed'), false); // the attempts rule did not fail the unit
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the driver counts a partner\'s fuelled drill for a shared goal: the charter\'s count over every machine looked at', async () => {
  const dir = tmp();
  const board = new Board(dir);
  const memory = new Memory();
  const c: Charter = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
    { id: 'run', title: 'Everything fuelled', kind: 'milestone', children: [{ id: 'fuel', title: 'Fuel 2 drills', kind: 'task', check: fuelOf(2) }] },
  ] }] };
  let tick = 100;
  const hover = (key: string, x: number, coal: number) => memory.remember('at', key, { name: 'burner-mining-drill', type: 'mining-drill', position: { x, y: 1 }, fuel: coal ? [{ name: 'coal', count: coal }] : [], status: 'working' }, { tick, wall: 0 });
  memory.remember('placed', 'mine', { name: 'burner-mining-drill', position: { x: 1, y: 1 } }, { tick, wall: 0 });
  hover('mine', 1, 0); // my drill is empty
  hover('theirs', 30, 5); // the partner's is fuelled: it counts, mine is the second of two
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
  assert.match(reasons[0], /Your goal now: Fuel 2 drills/);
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

// ---- helper role: identity, no repeats, useful work ----
const helperCharter: Charter = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
  { id: 'run', title: 'Everything fuelled', kind: 'milestone', children: [{ id: 'fuel', title: 'Fuel 2 drills', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 2 } }] },
] }] };
const unitRun = () => unitsOf(helperCharter)[0]!;

test('helper: the help prompt names the agent and its partner, first line', async () => {
  const dir = tmp(); const board = new Board(dir);
  const a = new Team({ board, agent: 'mira', charter: helperCharter }), b = new Team({ board, agent: 'kit', charter: helperCharter });
  await a.assign(new Map()); await b.assign(new Map());
  const h = await a.helpTurn(unitRun(), 'kit', done('run', 'fuel'));
  assert.equal(h.kind, 'model');
  if (h.kind === 'model') {
    assert.equal(h.text.split('\n')[0], 'You are mira, one of the players on this team; your teammate is kit.');
    assert.match(h.text, /Your partner kit works "run: /);
    assert.doesNotMatch(h.text, /partner mira/);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('helper: an own finished shared unit is not offered as the partner\'s; with the partner on it, the partner is named', async () => {
  const dir = tmp(); const board = new Board(dir);
  const a = new Team({ board, agent: 'mira', charter: helperCharter }), b = new Team({ board, agent: 'kit', charter: helperCharter });
  await board.allTasks('kit'); // kit is on the board but not on the unit
  assert.equal((await a.assign(new Map())).kind, 'work');
  const t = await a.assign(done('run', 'fuel')); // mira says done; kit has not worked it
  assert.notEqual(t.kind, 'help');
  await b.assign(new Map()); // kit joins the unit
  const t2 = await a.assign(done('run', 'fuel'));
  assert.equal(t2.kind, 'help');
  assert.equal(t2.kind === 'help' && t2.partner, 'kit');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('helper: no model call for an unchanged help turn; a new request makes one', async () => {
  const dir = tmp(); const board = new Board(dir);
  const a = new Team({ board, agent: 'mira', charter: helperCharter }), b = new Team({ board, agent: 'kit', charter: helperCharter });
  await a.assign(new Map()); await b.assign(new Map());
  const all = done('run', 'fuel');
  assert.equal((await a.helpTurn(unitRun(), 'kit', all)).kind, 'model'); // first: one general task
  assert.equal((await a.helpTurn(unitRun(), 'kit', all)).kind, 'idle');
  assert.equal((await a.helpTurn(unitRun(), 'kit', all)).kind, 'idle');
  await board.request('kit', 'need: 20 iron plates in your chest');
  const h = await a.helpTurn(unitRun(), 'kit', all);
  assert.equal(h.kind === 'model' && h.job, 'requests');
  assert.equal((await a.helpTurn(unitRun(), 'kit', all)).kind, 'idle'); // the same request, nothing new
  fs.rmSync(dir, { recursive: true, force: true });
});

test('helper: with a unit unknown, exactly one of two agents takes the re-check', async () => {
  const dir = tmp(); const board = new Board(dir);
  const a = new Team({ board, agent: 'mira', charter: helperCharter }), b = new Team({ board, agent: 'kit', charter: helperCharter });
  await a.assign(new Map()); await b.assign(new Map());
  const unknown: Results = new Map([['run', { status: 'done', reason: 'x' }], ['fuel', { status: 'unknown', reason: 'no drill looked at', look: 'look_at' }]]);
  const ha = await a.helpTurn(unitRun(), 'kit', unknown), hb = await b.helpTurn(unitRun(), 'mira', unknown);
  const jobs = [ha, hb].map((h) => (h.kind === 'model' ? h.job : 'idle'));
  assert.equal(jobs.filter((j) => j === 'recheck').length, 1);
  const taker = ha.kind === 'model' && ha.job === 'recheck' ? ha : hb;
  assert.match((taker as { text: string }).text, /Re-check unit "run".*fuel: no drill looked at/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('helper: carrying plates, it delivers them (before the filler)', async () => {
  const dir = tmp(); const board = new Board(dir); const memory = new Memory();
  memory.remember('inventory', 'me', [{ name: 'iron-plate', count: 20 }, { name: 'wood', count: 3 }], { tick: 1, wall: 0 });
  const a = new Team({ board, agent: 'mira', charter: helperCharter, memory }), b = new Team({ board, agent: 'kit', charter: helperCharter });
  await a.assign(new Map()); await b.assign(new Map());
  const h = await a.helpTurn(unitRun(), 'kit', new Map([['run', { status: 'done', reason: 'x' }]]), 8, 100);
  assert.equal(h.kind === 'model' && h.job, 'deliver');
  assert.match((h as { text: string }).text, /carry 20 iron-plate/);
  assert.doesNotMatch((h as { text: string }).text, /wood/);
  assert.doesNotMatch((h as { text: string }).text, /First open your inventory/); // the look is fresh
  fs.rmSync(dir, { recursive: true, force: true });
});

test('helper: the stuck clock does not run while the filler acts; it runs when nothing is done', async () => {
  const dir = tmp(); const board = new Board(dir); const memory = new Memory();
  const tracer = createTracer({ sink: () => {} });
  const team = new Team({ board, agent: 'a1', charter });
  await board.ensureTask('wood-part: Wood part', 'team');
  const stone = await board.ensureTask('stone-part: Stone part', 'team');
  await board.claimTask(stone.id, 'a2');
  let tick = 100, sleeps = 0; const prompts: string[] = [];
  const model = new ScriptedModel([say('ok'), say('ok'), say('ok'), say('ok'), say('ok'), say('ok')]);
  const hands = fakeHands().hands;
  const out = await runCharter({
    agent: 'a1', charter, memory, events: [], tracer, clock: { tick: async () => (tick += 10) }, team,
    sleep: async () => { if (++sleeps === 3) await board.complete(stone.id, 'a2', 'done', 'stone'); },
    runOne: async (goal, t) => { prompts.push(goal); memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick, wall: 0 }); return runTask({ agent: 'a1', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 }); },
  });
  assert.equal(out.outcome, 'complete');
  const help = prompts.filter((p) => /You have no part of your own/.test(p));
  assert.equal(help.length, 3); // three filler tasks, then idle: only the idle iterations slept
  assert.ok(help.every((p) => p.startsWith('You are a1, one of the players on this team; your teammate is a2.')));
  assert.equal(sleeps, 3);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- the board tools: no message to oneself, no repeats ----
import { boardTools, REPEAT_TICKS } from '../../src/board-tools.ts';
test('board_message: refused to oneself; the same words (numbers ignored) are not sent again within 5 game minutes; the last three only; the boundary is exact', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rep-')); const board = new Board(dir);
  let tick = 1000;
  const tools = boardTools(board, 'mira', async () => tick);
  const msg = tools.find((t) => t.name === 'board_message')!, req = tools.find((t) => t.name === 'board_request')!;
  const send = async (text: string, to = 'kit') => (await msg.run(fakeHands().hands, { to, text })) as { ok: boolean; reason?: string };
  const self = await send('hello', 'mira');
  assert.equal(self.ok, false); assert.match(self.reason!, /to yourself/);
  assert.equal((await send('I hold 69 iron, 86 copper, tell me where to put them')).ok, true);
  tick += 600;
  const again = await send('I hold 70 iron, 87 copper, tell me where to put them');
  assert.equal(again.ok, false); assert.match(again.reason!, /already said ".*nothing has changed/);
  assert.equal(((await req.run(fakeHands().hands, { text: 'i hold 5 iron 6 copper tell me where to put them' })) as { ok: boolean }).ok, true); // a request has its own key: numbers count
  tick = 1000 + REPEAT_TICKS; // exactly 5 minutes: still a repeat
  assert.equal((await send('I hold 1 iron, 2 copper, tell me where to put them')).ok, false);
  tick = 1000 + REPEAT_TICKS + 1;
  assert.equal((await send('I hold 1 iron, 2 copper, tell me where to put them')).ok, true);
  for (const w of ['alpha', 'bravo', 'charlie']) assert.equal((await send(w)).ok, true); // three others push it out of the last three
  assert.equal((await send('I hold 3 iron, 4 copper, tell me where to put them')).ok, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- review fixes: chat wakes an idle helper, the idle clock, the re-check cap, repeat keys, own entries, fresh looks ----
type HelperCtl = { setChat: (v: boolean) => void; ctl: AbortController };
const helperRun = async (sleepHook: (n: number, c: HelperCtl) => void) => {
  const dir = tmp(); const board = new Board(dir); const memory = new Memory();
  const tracer = createTracer({ sink: () => {} });
  const team = new Team({ board, agent: 'a1', charter });
  await board.ensureTask('wood-part: Wood part', 'team');
  const stone = await board.ensureTask('stone-part: Stone part', 'team');
  await board.claimTask(stone.id, 'a2');
  let tick = 100, sleeps = 0, chat = false; const prompts: string[] = []; const ctl = new AbortController();
  const model = new ScriptedModel(Array.from({ length: 12 }, () => say('ok')));
  const hands = fakeHands().hands;
  const c: HelperCtl = { setChat: (v) => { chat = v; }, ctl };
  const out = await runCharter({
    agent: 'a1', charter, memory, events: [], tracer, clock: { tick: async () => (tick += 10) }, team, signal: ctl.signal,
    stay: { chatWaiting: async () => chat, helpEveryMs: 1e12, waitMs: 0 },
    sleep: async () => { sleepHook(++sleeps, c); },
    runOne: async (goal, t) => { prompts.push(goal); if (/said something in chat/.test(goal)) chat = false; memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick, wall: 0 }); return runTask({ agent: 'a1', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 }); },
  });
  fs.rmSync(dir, { recursive: true, force: true });
  return { out, prompts, sleeps };
};

test('helper: a chat line arriving while the helper is idle makes a model call on the next turn, with the chat handling', async () => {
  const r = await helperRun((n, c) => { if (n === 3) c.setChat(true); if (n === 4) c.ctl.abort(); });
  const help = r.prompts.filter((p) => /You have no part of your own/.test(p));
  assert.equal(help.length, 5); // three filler tasks, one free-play turn, then idle (3 sleeps), then the chat wake
  assert.match(help[4]!, /said something in chat/);
  assert.ok(help[4]!.startsWith('You are a1, one of the players on this team; your teammate is a2.'));
  assert.equal(r.sleeps, 4); // three idle sleeps, the chat wake without a sleep, then one idle sleep that aborts the run
});

test('helper: a wake turn stopped by the spend cap is tried again after a wait, with chat always waiting; only the abort ends the run', async () => {
  const dir = tmp(); const board = new Board(dir); const memory = new Memory();
  const team = new Team({ board, agent: 'a1', charter });
  await board.ensureTask('wood-part: Wood part', 'team');
  const stone = await board.ensureTask('stone-part: Stone part', 'team');
  await board.claimTask(stone.id, 'a2');
  let tick = 100, sleeps = 0, wakes = 0, models = 0; const ctl = new AbortController();
  const model = new ScriptedModel(Array.from({ length: 12 }, () => say('ok')));
  const hands = fakeHands().hands;
  const out = await runCharter({
    agent: 'a1', charter, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick += 10) }, team, signal: ctl.signal,
    stay: { chatWaiting: async () => true, helpEveryMs: 1e12, waitMs: 0 },
    sleep: async () => { if (++sleeps === 100) ctl.abort(); },
    runOne: async (goal, t) => {
      if (/said something in chat/.test(goal)) { wakes++; return { kind: 'stopped', reason: 'budget', detail: 'spend cap', steps: 0, costUsd: 0, messages: [] } as const; }
      models++; memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick, wall: 0 });
      return runTask({ agent: 'a1', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 });
    },
  });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(wakes >= 3, `the wake turn is tried again after each wait: ${wakes}`);
  assert.ok(sleeps >= (wakes - 1) * (BUDGET_WAIT_MS / 5000), `a whole wait follows every stopped wake turn: ${sleeps} sleeps, ${wakes} turns`);
  assert.deepEqual([out.stopReason, sleeps], ['interrupted', 100], 'it ends only by the abort');
  assert.equal(models, 5); // only the own unit, three filler tasks and one free-play turn reach the model; the stopped wake turns never do
});

test('helper: the idle clock resets after an action, so idle time never adds up to stuck', async () => {
  const idle = 100; // 100 polls of 5 s are under the 10 minutes; two stretches of it are over
  const r = await helperRun((n, c) => { if (n === 3 + idle) c.setChat(true); if (n === 3 + 2 * idle + 1) c.ctl.abort(); });
  assert.notEqual(r.out.outcome, 'stuck');
});

test('helper in stay mode: with no action for over the 10 minute cap the run does not end as stuck (it ends only by the abort)', async () => {
  const r = await helperRun((n, c) => { if (n === 3 + 200) c.ctl.abort(); }); // 200 idle polls of 5 s are 16 minutes
  assert.equal(r.out.outcome, 'stopped');
});

test('helper: the third re-check of a unit is not started; its unknown goals go to the partner once', async () => {
  const dir = tmp(); const board = new Board(dir);
  const a = new Team({ board, agent: 'mira', charter: helperCharter }), b = new Team({ board, agent: 'kit', charter: helperCharter });
  await a.assign(new Map()); await b.assign(new Map());
  const unknown: Results = new Map([['run', { status: 'done', reason: 'x' }], ['fuel', { status: 'unknown', reason: 'no drill looked at', look: 'look_at' }]]);
  const realNow = Date.now, base = realNow();
  try {
    const jobs: string[] = [];
    for (let k = 0; k < 4; k++) {
      Date.now = () => base + k * 6 * 60_000; // each re-check in its own 5-minute window
      const h = await a.helpTurn(unitRun(), 'kit', unknown);
      jobs.push(h.kind === 'model' ? h.job : 'idle');
      if (h.kind === 'model') await h.done?.();
    }
    assert.deepEqual(jobs.slice(0, 2), ['recheck', 'recheck']);
    assert.ok(jobs.slice(2).every((j) => j !== 'recheck'));
    assert.equal((await board.list('kit')).messages.filter((m) => /stays unknown after 2 re-checks/.test(m.text)).length, 1);
    assert.equal(a.takeNotices().length, 1);
  } finally { Date.now = realNow; }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('helper: the board signature leaves out the agent\'s own entries (messages, requests, re-check marks)', async () => {
  const dir = tmp(); const board = new Board(dir);
  const a = new Team({ board, agent: 'mira', charter: helperCharter }), b = new Team({ board, agent: 'kit', charter: helperCharter });
  await a.assign(new Map()); await b.assign(new Map());
  const all = done('run', 'fuel');
  assert.equal((await a.helpTurn(unitRun(), 'kit', all)).kind, 'model');
  assert.equal((await a.helpTurn(unitRun(), 'kit', all)).kind, 'idle');
  await board.message('mira', 'kit', 'hello', null);
  await board.request('mira', 'need 5 plates');
  const mark = await board.ensureTask('recheck run #1', 'team'); await board.claimTask(mark.id, 'mira');
  assert.equal((await a.helpTurn(unitRun(), 'kit', all)).kind, 'idle');
  await board.message('kit', 'mira', 'hi', null); // the partner's message does wake it

  assert.equal((await a.helpTurn(unitRun(), 'kit', all)).kind, 'model');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('helper: a stale inventory look is looked at again first; a fresh one is not; the boundary is the memory window', async () => {
  const dir = tmp(); const board = new Board(dir); const memory = new Memory();
  memory.remember('inventory', 'me', [{ name: 'iron-plate', count: 20 }], { tick: 0, wall: 0 });
  const mk = async (tick: number) => {
    const a = new Team({ board, agent: 'mira', charter: helperCharter, memory }); await a.assign(new Map());
    return (await a.helpTurn(unitRun(), 'kit', done('run', 'fuel'), 8, tick)) as { job: string; text: string };
  };
  const fresh = await mk(1800), stale = await mk(1801);
  assert.equal(fresh.job, 'deliver'); assert.doesNotMatch(fresh.text, /First open your inventory/);
  assert.equal(stale.job, 'deliver'); assert.match(stale.text, /First open your inventory \(look_inventory\)/);
  assert.match(stale.text, /You carried 20 iron-plate at your last look/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('board_request: numbers count in the key; a met request may be asked again; the refusal says what and when', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rep-')); const board = new Board(dir);
  let tick = 1000;
  const tools = boardTools(board, 'mira', async () => tick);
  const req = tools.find((t) => t.name === 'board_request')!;
  const ask = async (text: string) => (await req.run(fakeHands().hands, { text })) as { ok: boolean; reason?: string; request?: { id: string } };
  const r50 = await ask('need 50 plates');
  assert.equal(r50.ok, true);
  assert.equal((await ask('need 100 plates')).ok, true); // another number, another request
  tick += 120;
  const again = await ask('need 50 plates');
  assert.equal(again.ok, false);
  assert.match(again.reason!, /already asked "need 50 plates" 2 game seconds ago/);
  await board.meetRequest(r50.request!.id, 'kit');
  assert.equal((await ask('need 50 plates')).ok, true); // its earlier copy is met
  fs.rmSync(dir, { recursive: true, force: true });
});

test('board_request: what the agent itself saw lying is offered first, once; an old or unseen item is asked for', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lie-')); const board = new Board(dir);
  const f = fakeHands(); const m = f.hands.looks.memory;
  const furnace = (x: number, count: number, wall: number) => m.remember('at', `stone-furnace@${x},-8`, { name: 'stone-furnace', type: 'furnace', position: { x, y: -8 }, contents: [{ name: 'iron-plate', count }] }, { tick: 1, wall });
  furnace(80, 20, Date.now() - 30_000); furnace(82, 55, Date.now() - 60_000); furnace(84, 99, Date.now() - 11 * 60_000);
  const req = boardTools(board, 'kit').find((t) => t.name === 'board_request')!;
  const ask = async (text: string) => (await req.run(f.hands, { text })) as { ok: boolean; reason?: string };
  assert.equal((await ask('need: 10 copper plates at me')).ok, true);
  const first = await ask('need: 30 iron plates handed to kit');
  assert.equal(first.ok, false);
  assert.match(first.reason!, /not sent yet: you saw 55 iron-plate in the stone-furnace at 82, -8 \(60 s ago\); 20 iron-plate in the stone-furnace at 80, -8/);
  assert.doesNotMatch(first.reason!, /84, -8/);
  assert.equal((await ask('need: 30 iron plates handed to kit')).ok, true, 'asked again: sent');
  fs.rmSync(dir, { recursive: true, force: true });
});
