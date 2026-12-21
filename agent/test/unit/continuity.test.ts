// Unit tests: what a task prompt carries from earlier work (the known list, the stale looks to repeat), a blocked claim that
// contradicts Memory, the coded final sequence (also on a cap and on a kill), and the tools that keep Memory true.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter, type CharterResult } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { contradicted, knownLines, knownNames, staleOf } from '../../src/known.ts';
import { runTask } from '../../src/loop.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const DRILL = 'burner-mining-drill';
const fuelGoal: Charter = {
  name: 'fc', version: 1, text: 'Keep drills fuelled.', profile: {},
  goals: [{ id: 'fuelled', title: 'Two drills hold fuel', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: DRILL, count: 2 } }],
};
const hover = (m: Memory, x: number, y: number, tick: number, extra: Record<string, unknown> = {}) =>
  m.remember('at', `${DRILL}@${x},${y}`, { name: DRILL, type: 'mining-drill', position: { x, y }, status: 'working', mining_target: { name: 'coal', position: { x, y } }, drop_target: { name: 'wooden-chest', position: { x, y: y - 2 } }, ...extra }, { tick, wall: 0 });

// ---------- 1. the known list and the stale looks ----------

test('the known list: entity, position, what it feeds, age; stale and nearest first; ore and trees left out; capped', () => {
  const m = new Memory();
  hover(m, 10, 0, 2000, { fuel: [{ name: 'coal', count: 4 }] }); // fresh at tick 9000
  hover(m, 40, 0, 0); // stale
  hover(m, 20, 0, 0); // stale, nearer
  m.remember('at', 'iron-ore@3,3', { name: 'iron-ore', type: 'resource', position: { x: 3, y: 3 }, amount: 100 }, { tick: 0, wall: 0 });
  m.remember('at', 'tree@4,4', { name: 'tree-01', type: 'tree', position: { x: 4, y: 4 } }, { tick: 0, wall: 0 });
  m.remember('at', 'crash@0,0', { name: 'crash-site-spaceship', type: 'container', position: { x: 0, y: 0 }, contents: [{ name: 'firearm-magazine', count: 8 }] }, { tick: 8000, wall: 0 });
  m.remember('placed', 'stone-furnace@5,5', { name: 'stone-furnace', position: { x: 5, y: 5 } }, { tick: 0, wall: 0 });
  m.remember('placed', `${DRILL}@10,0`, { name: DRILL, position: { x: 10, y: 0 } }, { tick: 0, wall: 0 }); // already hovered: listed once
  const lines = knownLines(m, { tick: 9000, wall: 0 }, { x: 0, y: 0 });
  assert.match(lines[0], /^What you have built and know/);
  const body = lines.slice(1);
  assert.equal(body.length, 4);
  assert.match(body[0], /stone-furnace at 5, 5: you placed it, not looked at yet/); // stale first (never looked), nearest of the stale
  assert.match(body[1], new RegExp(`${DRILL} at 20, 0: on coal; output into wooden-chest at 20, -2; no fuel; working; looked 3 min ago \\(stale: look_at it again\\)`));
  assert.match(body[2], /at 40, 0/);
  assert.match(body[3], /at 10, 0: on coal;.*fuel 4 coal.*looked 2 min ago/); // fresh last
  assert.ok(!body.some((l) => /iron-ore|tree|crash-site/.test(l)));
  // capped, with the rest counted
  const big = new Memory();
  for (let i = 0; i < 15; i++) hover(big, i * 10, 0, 0);
  const capped = knownLines(big, { tick: 9000, wall: 0 }, { x: 0, y: 0 });
  assert.equal(capped.length, 1 + 12 + 1);
  assert.equal(capped[capped.length - 1], '- and 3 more');
  assert.deepEqual(knownLines(new Memory(), { tick: 1, wall: 0 }), []);
});

test('a task prompt carries the known list, and an unknown goal names the positions to look at', async () => {
  const memory = new Memory();
  hover(memory, 12, 3, 0);
  hover(memory, 30, 9, 0);
  const model = new ScriptedModel([say('PROBLEM nothing'), say('PROBLEM nothing')]);
  let tick = 20000; // every look is stale
  const out = await runCharter({
    agent: 'a1', charter: fuelGoal, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick += 1) }, limits: { maxAttempts: 2 },
    where: async () => ({ x: 0, y: 0 }),
    runOne: (goal, t) => runTask({ agent: 'a1', goal, system: 'S', model, tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 }),
  });
  assert.equal(out.outcome, 'stuck');
  const text = model.requests[0].messages[0].content as string;
  assert.match(text, /Look at these with look_at \(name and position\).*burner-mining-drill at 12, 3 \(last look 6 min old\); burner-mining-drill at 30, 9/);
  assert.match(text, /What you have built and know[^\n]*\n- burner-mining-drill at 12, 3: on coal.*\n- burner-mining-drill at 30, 9/);
  assert.ok(text.indexOf('burner-mining-drill at 12, 3') < text.indexOf('burner-mining-drill at 30, 9'));
  assert.match(text, /Fastest: refuel_round with target 20, reserve 10 and machines \[\] fuels and looks at all of them in one call/);
  assert.deepEqual(staleOf(memory, { tick: 20000, wall: 0 }, DRILL, { x: 0, y: 0 }).length, 2);
  assert.deepEqual(staleOf(memory, { tick: 20000, wall: 0 }, 'lab'), []);
});

// ---------- 3. a blocked claim against Memory ----------

test('contradicted: says an entity is missing or alone while Memory holds more; ordinary blocked reasons pass', () => {
  const names = new Map([[DRILL, 2], ['stone-furnace', 1], ['wooden-chest', 1]]);
  for (const t of ['only one drill exists', 'There is no burner mining drill on coal', 'I have no drills placed', 'the wooden chest does not exist', 'zero stone furnaces built'])
    assert.ok(contradicted(t, names), t);
  for (const t of ['no stone furnace in inventory', 'no coal in the chest', 'no working drill', 'cannot reach the water, no path', 'no more furnaces to place', 'only one iron patch charted', 'no drill spots left on the patch', 'no drill positions free on the ore'])
    assert.equal(contradicted(t, names), undefined, t);
  assert.equal(contradicted('only one furnace exists', names), undefined); // one known, one claimed: no contradiction
  assert.equal(contradicted('no furnace exists', knownNames(new Memory(), { tick: 0, wall: 0 }, ['stone-furnace'])), 'stone-furnace'); // a latched goal stands for it
});

function blockedRun(reason: string, memory: Memory, attempts = 3) {
  const spans: SpanRecord[] = [];
  const block = () => calls([['finish_task', { status: 'blocked', reason }]]);
  const model = new ScriptedModel(Array.from({ length: attempts }, block));
  const hands = fakeHands().hands;
  const run = (): Promise<CharterResult> => runCharter({
    agent: 'a1', charter: fuelGoal, memory, events: [], tracer: createTracer({ sink: (r) => spans.push(r) }), clock: { tick: async () => 100 }, limits: { maxAttempts: attempts },
    runOne: (goal, t) => runTask({ agent: 'a1', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 }),
  });
  return { run, model, spans };
}

test('a blocked claim that says the drills do not exist is refused with the list, as an attempt, not accepted as blocked', async () => {
  const memory = new Memory();
  hover(memory, 12, 3, 50);
  hover(memory, 30, 9, 50);
  const r = blockedRun('Blocked: only one drill exists, I cannot fuel two', memory);
  const out = await r.run();
  assert.equal(out.outcome, 'blocked'); // refused once; the same claim again with the same known list stands
  assert.equal(out.tasks, 3);
  assert.equal(out.refusedBlocked, 1);
  const second = r.model.requests[1].messages[0].content as string;
  assert.match(second, /your blocked claim was refused: you said burner-mining-drill is missing, but you built or looked at it/);
  assert.match(second, /burner-mining-drill at 12, 3/);
  assert.match(second, /burner-mining-drill at 30, 9/);
  const refused = r.spans.filter((s) => s.name === 'claim' && s.attributes['swarm.claim_refused'] === DRILL);
  assert.equal(refused.length, 1);
});

test('a repeated blocked claim is refused again while the known list changes, at most 3 times per run', async () => {
  const memory = new Memory();
  hover(memory, 12, 3, 50);
  hover(memory, 30, 9, 50);
  const r = blockedRun('Blocked: only one drill exists, I cannot fuel two', memory, 6);
  const out = await runCharter({
    agent: 'a1', charter: fuelGoal, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 }, limits: { maxAttempts: 6 },
    runOne: async (goal, t) => { hover(memory, 40 + memory.keys('at').length, 9, 50); return runTask({ agent: 'a1', goal, system: 'S', model: r.model, tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 }); },
  });
  assert.equal(out.refusedBlocked, 3); // the cap, though the list changed every attempt
  assert.equal(out.outcome, 'blocked');
});

test('an ordinary blocked claim still counts as blocked, three of them end the run as blocked', async () => {
  const memory = new Memory();
  hover(memory, 12, 3, 50);
  const out = await blockedRun('the lake is cut off by cliffs, no path to the coal patch', memory).run();
  assert.equal(out.outcome, 'blocked');
  assert.equal(out.refusedBlocked, 0);
});

// ---------- 4. the final sequence ----------

const finalCharter: Charter = {
  name: 'fin', version: 1, text: 'Fuel.', profile: {},
  goals: [
    { id: 'fuelled', title: 'Two drills hold fuel', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: DRILL, count: 1 } },
    { id: 'rate', title: 'Plates later', kind: 'task', later: 'not yet', check: { kind: 'rate', item: 'iron-plate', perMinute: 5, windowMinutes: 10 } },
  ],
};

function finalRig(o: { refresh?: boolean; maxSteps?: number; signal?: AbortSignal; hang?: boolean; finalAttempts?: number; killIn?: AbortController } = {}) {
  const memory = new Memory();
  hover(memory, 12, 3, 0, { fuel: [{ name: 'coal', count: 5 }] }); // fuelled now: latched at the first evaluation
  const order: string[] = [];
  const spans: SpanRecord[] = [];
  const tracer = createTracer({ sink: (r) => { spans.push(r); if (r.name === 'evaluate') order.push('evaluate'); if (r.name === 'task') order.push('task'); } });
  let n = 0, tick = 0; // the first evaluation is fresh, every later one finds the look stale
  const model = new ScriptedModel([calls([['glance', {}]]), calls([['glance', {}]]), calls([['glance', {}]])]);
  const hands = fakeHands().hands;
  const run = () => runCharter({
    agent: 'a1', charter: finalCharter, memory, events: [], tracer, clock: { tick: async () => (tick = n++ === 0 ? 0 : 8000 + n) },
    limits: { maxFinalAttempts: o.finalAttempts ?? 2 },
    refuelRound: async () => {
      order.push('refuel');
      if (o.killIn) { o.killIn.abort(new Error('SIGTERM')); await new Promise((res) => setTimeout(res, 40)); } // the kill lands while the round is running
      if (o.refresh) hover(memory, 12, 3, tick, { fuel: [{ name: 'coal', count: 20 }] });
      return { ok: true, machines: [{ name: DRILL, added: 15 }] };
    },
    lookProduction: async (frames) => { order.push(`production ${frames.join(',')}`); },
    ...(o.signal ? { signal: o.signal } : {}),
    runOne: o.hang ? () => new Promise(() => {}) : (goal, t) => runTask({ agent: 'a1', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: o.maxSteps ?? 1, timeoutMs: 5000 }),
  });
  return { run, order, spans, model, memory };
}

test('the final phase is coded: refuel round, production look for the rate frames, evaluate; a model is not asked when that settles it', async () => {
  const r = finalRig({ refresh: true });
  const out = await r.run();
  assert.equal(out.outcome, 'complete');
  assert.equal(out.tasks, 0);
  assert.equal(r.model.requests.length, 0);
  const tail = r.order.slice(r.order.indexOf('refuel'));
  assert.deepEqual(tail, ['refuel', 'production 10m', 'evaluate']);
  const seq = r.spans.find((s) => s.name === 'final_sequence')!;
  assert.match(String(seq.attributes['swarm.refuel']), /"added":15/);
  assert.equal(seq.attributes['swarm.finals_open_after'], 0);
});

test('a final check that stays open is handed to the model only after the sequence, with an evaluate span after every capped task, and a cap on attempts', async () => {
  const r = finalRig({ finalAttempts: 2 });
  const out = await r.run();
  assert.equal(out.outcome, 'stuck');
  assert.match(out.detail, /final-check not done after 2 attempts/);
  assert.equal(out.tasks, 2);
  assert.equal(out.capped, 2);
  // refuel, look, evaluate, then a task and its evaluate span, twice; the sequence also runs once more after the last attempt, which may settle it
  const tail = r.order.slice(r.order.indexOf('refuel'));
  assert.deepEqual(tail, ['refuel', 'production 10m', 'evaluate', 'task', 'evaluate', 'refuel', 'production 10m', 'evaluate', 'task', 'evaluate', 'refuel', 'production 10m', 'evaluate']);
  assert.match(r.model.requests[0].messages[0].content as string, /Final check: .*Two drills hold fuel/s);
});

test('a kill during the final sequence writes exactly one evaluate span, not a second one from the abandoned sequence', async () => {
  const ctl = new AbortController();
  const r = finalRig({ killIn: ctl, signal: ctl.signal });
  const out = await r.run();
  assert.equal(out.outcome, 'stopped');
  assert.deepEqual(r.order.slice(r.order.indexOf('refuel')), ['refuel', 'evaluate']);
});

test('a kill (SIGTERM) in the middle of a task writes one last evaluate span and ends the run as stopped, interrupted', async () => {
  const ctl = new AbortController();
  const r = finalRig({ hang: true, signal: ctl.signal });
  // the first goals are all done at the first evaluation, so the final task is the one that hangs
  const done = r.run();
  setTimeout(() => ctl.abort(new Error('SIGTERM')), 30);
  const out = await done;
  assert.deepEqual([out.outcome, out.stopReason], ['stopped', 'interrupted']);
  assert.match(out.detail, /SIGTERM/);
  const charter = r.spans.find((s) => s.name === 'charter')!;
  assert.equal(charter.attributes['swarm.outcome'], 'stopped');
  const evals = r.spans.filter((s) => s.name === 'evaluate');
  const lastTask = r.order.lastIndexOf('task');
  assert.ok(lastTask === -1); // the task never ended: no task span, but the evaluate span after the kill exists
  assert.ok(evals.length >= 3);
  assert.ok(evals[evals.length - 1].endTimeUnixNano >= charter.startTimeUnixNano);
  // a signal that arrived before the run started: no task is run
  const early = new AbortController();
  early.abort(new Error('SIGINT'));
  const e = await finalRig({ hang: true, signal: early.signal }).run();
  assert.equal(e.stopReason, 'interrupted');
});

// ---------- tools that keep Memory true ----------

const run = (name: string, h: any, input: Record<string, unknown> = {}): Promise<any> => defaultTools().get(name)!.run(h, input);

test('place remembers what it put down, pick_up_entity forgets it, a failed place remembers nothing', async () => {
  const { hands, memory } = fakeHands({ place: async () => ({ ok: true, entity: { name: DRILL, position: { x: 7.5, y: 8.5 } } }) });
  await run('place', hands, { item: DRILL, x: 7, y: 8 });
  assert.deepEqual(memory.recall('placed', `${DRILL}@7.5,8.5`, { tick: 2000, wall: 0 })!.value, { name: DRILL, position: { x: 7.5, y: 8.5 } });
  assert.match(knownLines(memory, { tick: 2000, wall: 0 })[1], /burner-mining-drill at 7.5, 8.5: you placed it, not looked at yet/);
  await run('pick_up_entity', hands, { name: DRILL, x: 7.5, y: 8.5 });
  assert.deepEqual(memory.keys('placed'), []);
  const bad = fakeHands({ place: async () => ({ ok: false, reason: 'not placed (blocked or out of reach)' }) });
  await run('place', bad.hands, { item: DRILL, x: 1, y: 1 });
  assert.deepEqual(bad.memory.keys('placed'), []);
});

test('insert_into leaves the fact fresh and says what the machine holds now; a failed insert or hover leaves it stale', async () => {
  const held = { name: DRILL, type: 'mining-drill', position: { x: 4, y: 4 }, status: 'working', fuel: [{ name: 'coal', count: 20 }] };
  const f = fakeHands({}, { at: async () => ({ ok: true, value: held, tick: 1, ageTicks: 0, remembered: false }) });
  const r = await run('insert_into', f.hands, { name: DRILL, x: 4, y: 4, item: 'coal', count: 15 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.now_in_it, { status: 'working', fuel: [{ name: 'coal', count: 20 }] });
  const calls = f.calls.map((c) => c[0] + (c[0] === 'looks.at' ? JSON.stringify(c.slice(1)) : ''));
  assert.ok(calls.indexOf('looks.changed') < calls.findIndex((c) => c.startsWith('looks.at'))); // read after the change was noted
  assert.deepEqual(f.calls.find((c) => c[0] === 'looks.at')!.slice(1), [{ name: DRILL, position: { x: 4, y: 4 } }, { refresh: true }]);
  // with the real fake look the fact is remembered fresh by the hover
  const g = fakeHands({ insertInto: async () => ({ ok: false, reason: 'nothing moved (full, or it does not take this item)', moved: 0 }) });
  const bad = await run('insert_into', g.hands, { name: DRILL, x: 4, y: 4, item: 'coal' });
  assert.equal(bad.ok, false);
  assert.ok(!g.calls.some((c) => c[0] === 'looks.at')); // no hover after a failure
  const off = fakeHands({}, { at: async () => ({ ok: false, reason: 'off screen' }) });
  const o = await run('insert_into', off.hands, { name: DRILL, x: 4, y: 4, item: 'coal' });
  assert.equal(o.ok, true);
  assert.equal(o.now_in_it, undefined);
});

test('the refuel_round tool: arguments are checked, a bad machine name is refused, the routine name is on the tool', async () => {
  const tool = defaultTools().get('refuel_round')!;
  assert.deepEqual(tool.routine, { name: 'refuel_round', version: 4 });
  assert.deepEqual(tool.input_schema.required, ['target', 'reserve', 'machines']);
  const { hands } = fakeHands();
  assert.deepEqual(await tool.run(hands, { target: 20, reserve: 10, machines: ['nonsense'] }), { ok: false, reason: 'machines: cannot read "nonsense", write name@x,y' });
  const r = await tool.run(hands, { target: 20, reserve: 10, machines: [] });
  assert.equal(r.ok, false); // nothing remembered in the fake world
  assert.match((r as { reason: string }).reason, /no burner machine remembered/);
});

test('insert_into marks only the machine it filled stale: the hover facts of the others stay fresh', async () => {
  const f = fakeHands({}, { at: async () => ({ ok: false, reason: 'off screen' }) });
  const fact = (x: number) => ({ name: DRILL, type: 'mining-drill', position: { x, y: 4 }, status: 'working' });
  for (const x of [4, 20, 40]) f.memory.remember('at', `${DRILL}@${x},4`, fact(x), { tick: 1, wall: 0 });
  f.memory.invalidate('at', `${DRILL}@40,4`); // already stale before: stays stale
  const r = await run('insert_into', f.hands, { name: DRILL, x: 4, y: 4, item: 'coal', count: 5 });
  assert.equal(r.ok, true);
  const now = { tick: 2, wall: 0 };
  assert.deepEqual([4, 20, 40].map((x) => f.memory.recall('at', `${DRILL}@${x},4`, now)!.stale), [true, false, true]);
  // take_from is the same: one machine emptied, the rest untouched
  const g = fakeHands();
  for (const x of [4, 20]) g.memory.remember('at', `${DRILL}@${x},4`, fact(x), { tick: 1, wall: 0 });
  await run('take_from', g.hands, { name: DRILL, x: 20, y: 4 });
  assert.deepEqual([4, 20].map((x) => g.memory.recall('at', `${DRILL}@${x},4`, now)!.stale), [false, true]);
  // a mining tool stales the facts near what it mined (an ore tile under a drill)
  await run('mine', g.hands, { name: 'iron-ore', x: 5, y: 5 }); // 1.4 tiles from the drill (mining looks within 2 tiles of the target)
  assert.equal(g.memory.recall('at', `${DRILL}@4,4`, now)!.stale, true);
});

test('mine, gather and place stale only what they can have changed: the neighbourhood of the target, and a mined entity is forgotten', async () => {
  const f = fakeHands();
  const furnace = (x: number) => ({ name: 'stone-furnace', type: 'furnace', position: { x, y: 0 }, status: 'working' });
  for (const x of [2, 40]) f.memory.remember('at', `stone-furnace@${x},0`, furnace(x), { tick: 1, wall: 0 });
  const now = { tick: 2, wall: 0 };
  const stale = (x: number) => f.memory.recall('at', `stone-furnace@${x},0`, now)?.stale;
  await run('mine', f.hands, { name: 'tree-01', x: 3, y: 1 }); // the furnace 40 tiles away survives, the one beside the tree does not
  assert.deepEqual([stale(2), stale(40)], [true, false]);
  await run('gather', f.hands, { resource: 'coal', count: 5 });
  assert.equal(stale(40), false); // gather touches ore and trees only
  await run('place', f.hands, { item: 'burner-mining-drill', x: 38, y: 2 }); // a machine placed beside it may feed it
  assert.equal(stale(40), true);
  const g = fakeHands();
  for (const x of [2, 40]) g.memory.remember('at', `stone-furnace@${x},0`, furnace(x), { tick: 1, wall: 0 });
  const r = await run('mine', g.hands, { name: 'stone-furnace', x: 40, y: 0 });
  assert.equal(r.ok, true);
  assert.deepEqual(g.memory.keys('at'), ['stone-furnace@2,0']); // the mined one is removed, not kept stale
  assert.equal(g.memory.recall('at', 'stone-furnace@2,0', now)!.stale, false);
});
