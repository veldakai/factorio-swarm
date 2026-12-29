// Unit tests: the charter driver with a scripted model, a counting game clock and a hand-driven Memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Budget } from '../../src/budget.ts';
import { MAX_ORDER_TURNS, runCharter, goalText, type CharterResult } from '../../src/driver.ts';
import type { Charter, GameEvent } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { ModelError, ScriptedModel, calls, say } from '../../src/model.ts';
import { executeRun } from '../../src/run.ts';
import { Board } from '../../src/board.ts';
import { Team } from '../../src/team.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const charter: Charter = {
  name: 'tiny', version: 3, text: 'Collect a little.', profile: { speed: 'relaxed', preferences: ['near start', 'by hand'] },
  goals: [{ id: 'root', title: 'Collect', kind: 'milestone', children: [
    { id: 'wood', title: 'Carry 2 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } },
    { id: 'stone', title: 'Carry 3 stone', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'stone', count: 3 } },
  ] }],
};

type Task = { say: string; look?: (look: (items: Record<string, number>) => void) => void };

/** One task per entry, in order: it first "looks" (writes Memory), then the scripted model answers. */
function rig(tasks: Task[], over: { maxAttempts?: number; model?: ScriptedModel; maxSteps?: number; cap?: number } = {}) {
  const memory = new Memory();
  const events: GameEvent[] = [];
  const spans: SpanRecord[] = [];
  const model = over.model ?? new ScriptedModel(tasks.map((t) => say(t.say)));
  let tick = 100;
  let i = 0;
  const hands = fakeHands().hands;
  const budget = new Budget({ capUsdPerHour: over.cap ?? 100 });
  const tracer = createTracer({ sink: (r) => spans.push(r) });
  const look = (items: Record<string, number>) => memory.remember('inventory', 'me', Object.entries(items).map(([name, count]) => ({ name, count })), { tick, wall: 0 });
  const run = (): Promise<CharterResult> => runCharter({
    agent: 'a1', charter, memory, events, tracer, clock: { tick: async () => (tick += 10) },
    limits: { maxAttempts: over.maxAttempts },
    runOne: async (goal, t) => {
      tasks[i++]?.look?.(look);
      return runTask({ agent: 'a1', goal, system: 'S', model, tools: defaultTools(), hands, budget, tracer: t, maxSteps: over.maxSteps ?? 5, timeoutMs: 5000 });
    },
  });
  return { run, model, events, spans, look };
}
const firstGoal = (m: ScriptedModel, n: number) => (m.requests[n].messages[0].content as string);

test('a watch round visits every machine the goal names, whoever placed it', async () => {
  const memory = new Memory(), ac = new AbortController();
  let watched: number[] = [];
  for (const x of [1, 30]) memory.remember('at', 'f' + x, { name: 'stone-furnace', type: 'furnace', position: { x, y: 1 }, status: 'no_fuel' }, { tick: 100, wall: 0 });
  await runCharter({ agent: 'a1', memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 }, signal: ac.signal,
    charter: { ...charter, goals: [{ id: 'work', title: 'Furnaces work', kind: 'task', sustainMinutes: 2, check: { kind: 'state', is: 'working_count', entity: 'stone-furnace', count: 2 } }] },
    mine: (_name, p) => p.x === 1, // the other one is a teammate's
    upkeep: { step: async (o: any) => { if (o.watch) watched = o.watch.machines.map((m: any) => m.position.x); return undefined; } } as any,
    runOne: async (_goal, _t, hooks) => { await hooks.beforeStep?.(); ac.abort(new Error('over')); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok' } as any; } });
  assert.deepEqual(watched, [1, 30]);
});

test('a charter is completed over several tasks, each handed the next unfinished goal', async () => {
  const r = rig([
    { say: 'got wood', look: (l) => l({ wood: 2 }) },
    { say: 'got stone', look: (l) => l({ wood: 2, stone: 3 }) },
  ]);
  const out = await r.run();
  assert.equal(out.outcome, 'complete');
  assert.equal(out.tasks, 2);
  assert.ok(out.steps >= 2 && out.costUsd > 0);
  assert.match(firstGoal(r.model, 0), /Your goal now: Carry 2 wood/);
  assert.match(firstGoal(r.model, 1), /Your goal now: Carry 3 stone/);
  assert.deepEqual(out.goals.map((g) => [g.id, g.depth, g.status]), [['root', 0, 'done'], ['wood', 1, 'done'], ['stone', 1, 'done']]);
});

test('a goal that became done stays done when its fact later changes', async () => {
  const r = rig([
    { say: 'got wood', look: (l) => l({ wood: 2 }) },
    { say: 'made a chest from the wood', look: (l) => l({ stone: 3 }) }, // wood is gone now
  ]);
  const out = await r.run();
  assert.equal(out.outcome, 'complete');
  assert.equal(out.goals.find((g) => g.id === 'wood')!.status, 'done');
  assert.deepEqual(r.events.filter((e) => e.name === 'goal_done').map((e) => e.data!.id), ['wood', 'stone', 'root']);
  assert.ok(r.events.every((e) => typeof e.tick === 'number'));
  assert.equal(r.model.requests.length, 2);
});

test('an unknown goal tells the model how it is checked and which look would settle it', async () => {
  const r = rig([{ say: 'ok', look: (l) => l({ wood: 2 }) }, { say: 'ok', look: (l) => l({ wood: 2, stone: 3 }) }]);
  await r.run();
  const text = firstGoal(r.model, 0);
  assert.match(text, /Charter tiny v3: Collect a little\./);
  assert.match(text, /Profile: speed: relaxed; preferences: near start, by hand/);
  assert.match(text, /looked at your inventory and it holds at least 2 wood/);
  assert.match(text, /unknown/);
  assert.match(text, /look_inventory/);
  const stone = goalText(charter, charter.goals[0].children![1], { status: 'not_done', reason: '1 of 3 stone in the inventory' });
  assert.match(stone, /Right now: 1 of 3 stone/);
  assert.doesNotMatch(stone, /last attempt/);
});

test('the same goal handed out three times without becoming done ends the run as stuck', async () => {
  const r = rig([{ say: 'PROBLEM tried: x saw: y need: z' }, { say: 'PROBLEM again' }, { say: 'PROBLEM third failure' }]);
  const out = await r.run();
  assert.equal(out.outcome, 'stuck');
  assert.equal(out.tasks, 3);
  assert.match(out.detail, /wood not done after 3 attempts; last report: PROBLEM third failure/);
  assert.equal(r.model.requests.length, 3);
});

test('a stopped task stops the run with its reason', async () => {
  const budget = await rig([{ say: 'x' }], { cap: 0 }).run();
  assert.deepEqual([budget.outcome, budget.stopReason, budget.tasks], ['stopped', 'budget', 1]);
  // A task that uses all its steps is an attempt, not an error: three of them on one goal end the run as stuck.
  const steps = await rig([{ say: '' }], { model: new ScriptedModel([calls([['glance', {}]]), calls([['glance', {}]]), calls([['glance', {}]])]), maxSteps: 1 }).run();
  assert.deepEqual([steps.outcome, steps.stopReason, steps.tasks, steps.capped], ['stuck', undefined, 3, 3]);
  const err = await rig([{ say: '' }], { model: new ScriptedModel([new ModelError('api', 'boom')]) }).run();
  assert.deepEqual([err.outcome, err.stopReason], ['stopped', 'model_down']);
  assert.match(err.detail, /boom/);
  assert.equal(err.goals.find((g) => g.id === 'wood')!.status, 'unknown');
});

test('a small spend cap stops the run in the middle of a charter with the budget reason', async () => {
  const r = rig([{ say: 'got wood', look: (l) => l({ wood: 2 }) }, { say: 'never asked' }], { cap: 1e-9 });
  const out = await r.run();
  assert.deepEqual([out.outcome, out.stopReason, out.tasks], ['stopped', 'budget', 2]);
  assert.equal(out.goals.find((g) => g.id === 'wood')!.status, 'done');
  assert.notEqual(out.goals.find((g) => g.id === 'stone')!.status, 'done');
  assert.equal(r.model.requests.length, 1);
});

test('an attempt that ended with no text says so in the next goal text', async () => {
  const r = rig([{ say: '' }, { say: 'PROBLEM x' }]);
  await r.run().catch(() => {});
  assert.match(firstGoal(r.model, 1), /last attempt ended without a report/);
  assert.doesNotMatch(firstGoal(r.model, 1), /last attempt reported/);
});

test('the last attempt report is carried into the next attempt, nothing else is', async () => {
  const r = rig([
    { say: 'PROBLEM tried: walking to the tree saw: water need: a way round' },
    { say: 'got wood', look: (l) => l({ wood: 2 }) },
    { say: 'got stone', look: (l) => l({ wood: 2, stone: 3 }) },
  ]);
  const out = await r.run();
  assert.equal(out.outcome, 'complete');
  assert.doesNotMatch(firstGoal(r.model, 0), /last attempt/);
  assert.match(firstGoal(r.model, 1), /last attempt reported: PROBLEM tried: walking to the tree saw: water need: a way round/);
  assert.doesNotMatch(firstGoal(r.model, 2), /last attempt/); // a new goal starts clean
  assert.equal(r.model.requests[1].messages.length, 1); // fresh conversation
});

test('the trace has one charter span over the task spans and the goal results after each evaluation', async () => {
  const r = rig([{ say: 'got wood', look: (l) => l({ wood: 2 }) }, { say: 'got stone', look: (l) => l({ wood: 2, stone: 3 }) }]);
  await r.run();
  const charterSpans = r.spans.filter((s) => s.name === 'charter');
  assert.equal(charterSpans.length, 1);
  const c = charterSpans[0];
  assert.equal(c.parentSpanId, null);
  assert.deepEqual([c.attributes['swarm.charter'], c.attributes['swarm.charter_version'], c.attributes['swarm.outcome'], c.attributes['swarm.goals_done']], ['tiny', 3, 'complete', 3]);
  assert.match(String(c.attributes['swarm.goal.wood']), /^done:/);
  const tasks = r.spans.filter((s) => s.name === 'task');
  assert.equal(tasks.length, 2);
  assert.ok(tasks.every((t) => t.parentSpanId === c.spanId && t.traceId === c.traceId));
  const evals = r.spans.filter((s) => s.name === 'evaluate');
  assert.equal(evals.length, 3); // before each task and once at the end
  assert.deepEqual(evals.map((e) => e.attributes['swarm.goals_done']), [0, 1, 3]);
  assert.match(String(evals[0].attributes['swarm.goal.wood']), /^unknown:/);
  assert.ok(evals.every((e) => e.parentSpanId === c.spanId));
});

test('executeRun with a charter prints one line per goal, and a missing charter fails before the game is touched', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-charter-'));
  try {
    fs.mkdirSync(path.join(dir, 'charters'));
    fs.writeFileSync(path.join(dir, 'charters', 'tiny.json'), JSON.stringify(charter));
    const h = fakeHands();
    h.memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }, { name: 'stone', count: 3 }], { tick: 1000, wall: 0 });
    let connected = 0;
    const d = { model: new ScriptedModel([]), run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: path.join(dir, 'charters'),
      connect: async () => { connected++; return { hands: h.hands, close() {}, memory: h.memory, tick: async () => 1010 }; } };
    const args = { agent: 'a1', charter: 'tiny', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 5 };
    const lines = await executeRun(args, d);
    assert.match(lines[0], /^complete: charter tiny v3/);
    assert.deepEqual(lines.slice(1, 4).map((l) => l.trim().split(':')[0]), ['[done] root', '[done] wood', '[done] stone']);
    assert.match(lines[4], /^tasks 0, steps 0, cost \$0\.0000/);
    assert.match(lines[5], /^trace .*a1\.jsonl$/);
    connected = 0;
    await assert.rejects(executeRun({ ...args, charter: 'nope' }, d), /charter "nope": no such file/);
    assert.equal(connected, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('with a planner and an empty tree after the start plan, the run stops with the plan\'s reason instead of calling it complete', async () => {
  const spans: SpanRecord[] = [];
  let asked = 0;
  const planner = { due: () => true, ownerChanged: () => false, hint: () => undefined, plan: async () => { asked++; return { kind: 'rejected' as const, reason: 'the plan was rejected twice: the tree is empty', costUsd: 0.07 }; } };
  let ran = 0;
  const out = await runCharter({ agent: 'a1', charter: { name: 'intent', version: 1, text: 't', profile: {}, goals: [] }, memory: new Memory(), events: [], tracer: createTracer({ sink: (r) => spans.push(r) }), clock: { tick: async () => 100 },
    runOne: async () => { ran++; throw new Error('no task may run'); }, planner });
  assert.equal(out.outcome, 'stopped');
  assert.equal(out.stopReason, 'planner');
  assert.match(out.detail, /planner: .*rejected: the plan was rejected twice/);
  assert.equal(out.goals.length, 0);
  assert.equal(out.costUsd, 0.07);
  assert.equal(asked, 1);
  assert.equal(ran, 0);
  assert.equal(spans.find((s) => s.name === 'charter')!.status.code, 'ERROR');
});

const refusedRun = async (reports: ((skip: unknown) => object)[]) => {
  const memory = new Memory();
  const c: Charter = { ...charter, goals: [{ id: 'fuel', title: 'Fuel a drill', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } }] };
  let ticks = 0;
  const tick = async () => (++ticks <= 1 ? 100 : 50000); // the drill look is fresh at the first evaluation (latched), stale at the final one
  memory.remember('at', 'd', { name: 'burner-mining-drill', position: { x: 1, y: 1 }, fuel: [{ name: 'coal', count: 5 }], status: 'working' }, { tick: 100, wall: 0 });
  const skips: unknown[] = [];
  const upkeep = { step: async () => undefined, supply: async (s: { skip?: unknown } = {}) => { skips.push(s.skip); return reports[Math.min(skips.length - 1, reports.length - 1)](s.skip); }, rounds: () => 0, notes: () => 0, watches: () => 0 };
  const prompts: string[] = [];
  const out = await runCharter({
    agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick }, upkeep: upkeep as any, limits: { maxFinalAttempts: 3 },
    runOne: (goal, t) => { prompts.push(goal); return runTask({ agent: 'a1', goal, system: 'S', model: new ScriptedModel([say('no coal')]), tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 }); },
  });
  return { out, skips, prompts };
};

test('a supply report with no refusal keeps the supply running in every final sequence, even when its text says "refused":false', async () => {
  const { out, skips, prompts } = await refusedRun([() => ({ ran: true, ok: false, line: 'Final supply: carried no coal, so it only looked', detail: { refused: false, note: 'off limits: none' } })]);
  assert.equal(out.outcome, 'stuck');
  assert.ok(skips.length >= 3); // a supply in every final sequence (none turned off)
  assert.ok(skips.every((s) => s === undefined)); // nothing skipped
  assert.doesNotMatch(prompts[0], /refused earlier/);
});

test('a refusal at one chest skips that chest in the next final sequence (by position) and the supply still runs for the others', async () => {
  const { out, skips, prompts } = await refusedRun([() => ({ ran: true, ok: false, line: 'Final supply: could not take', refused: [{ x: 40, y: 0 }] })]);
  assert.equal(out.outcome, 'stuck');
  assert.ok(skips.length >= 3); // the supply was not turned off
  assert.equal(skips[0], undefined);
  assert.deepEqual(skips[1], [{ x: 40, y: 0 }]);
  assert.ok(skips.slice(1).every((s) => JSON.stringify(s) === '[{"x":40,"y":0}]')); // remembered once, not twice
  assert.match(prompts[1], /A coal source was refused earlier in this run: do not take from it again/);
});


test('the final check passes final to evaluate: reckoned fuel with only 1 item to spare is not enough, with 2 it is', async () => {
  const go = async (coalN: number) => {
    const spans: any[] = [];
    const memory = new Memory();
    const c: Charter = { ...charter, goals: [{ id: 'fuel', title: 'Fuel a drill', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } }] };
    let ticks = 0;
    const tick = async () => (++ticks <= 1 ? 100 : 50000); // the look is stale at the final check: 34 coal last (by reckoning) to tick 49700 with the margin, 53000 without
    memory.remember('at', 'd', { name: 'burner-mining-drill', position: { x: 1, y: 1 }, fuel: [{ name: 'coal', count: coalN }], status: 'working' }, { tick: 100, wall: 0 });
    const upkeep = { step: async () => undefined, supply: async () => ({ ran: false, ok: true, line: '' }), rounds: () => 0, notes: () => 0, watches: () => 0 };
    const out = await runCharter({
      agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: (s: any) => { spans.push(s); } }), clock: { tick }, upkeep: upkeep as any, limits: { maxFinalAttempts: 1 },
      runOne: (goal, t) => runTask({ agent: 'a1', goal, system: 'S', model: new ScriptedModel([say('no')]), tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 }),
    });
    return [out.outcome, spans.filter((s) => s.name === 'evaluate').map((s) => [s.attributes['swarm.final'], s.attributes['swarm.goal.fuel']])];
  };
  assert.equal((await go(34))[0], 'stuck'); // without the margin 34 coal would hold to tick 53000: the final check asks for a look
  assert.equal((await go(35))[0], 'complete'); // with the margin 35 coal hold to 51300
});

test('the prompt of the final check carries the first job', async () => {
  const memory = new Memory(), prompts: string[] = [];
  const c: Charter = { ...charter, goals: [{ id: 'fuel', title: 'Fuel a drill', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } }] };
  let ticks = 0;
  memory.remember('at', 'd', { name: 'burner-mining-drill', position: { x: 1, y: 1 }, fuel: [{ name: 'coal', count: 34 }], status: 'working' }, { tick: 100, wall: 0 });
  await runCharter({ agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (++ticks <= 1 ? 100 : 50000) }, limits: { maxFinalAttempts: 1 },
    upkeep: { step: async () => undefined, supply: async () => ({ ran: false, ok: true, line: '' }), rounds: () => 0, notes: () => 0, watches: () => 0 } as any,
    orders: async () => ['NOW a1: move the iron belt'],
    runOne: async (goal) => { prompts.push(goal); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [] } as any; } });
  const final = prompts.filter((p) => /Final check:/.test(p));
  assert.ok(final.length > 0);
  assert.match(final[0]!, /Your FIRST job[^\n]*move the iron belt/);
});

test('a task that ends with an order open is followed by that order; only its end is passed on', async () => {
  const prompts: string[] = [], ended: unknown[] = [], ac = new AbortController();
  await runCharter({ agent: 'a1', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 }, signal: ac.signal,
    orders: async () => (ended.length ? [] : ['p650: NOW a1: swap the engine machines']),
    orderEnded: async (id, claim) => { ended.push([id, claim.status, claim.reason]); },
    runOne: async (goal) => { if (prompts.push(goal) === 3) ac.abort(new Error('over')); return { kind: 'done', steps: 1, costUsd: 0, text: `turn ${prompts.length}`, claim: { status: 'done', reason: `turn ${prompts.length}` }, messages: [] } as any; } });
  assert.doesNotMatch(prompts[0]!, /Your task now is this order/);
  assert.match(prompts[1]!, /Your task now is this order[^\n]*swap the engine machines/);
  assert.deepEqual(ended, [['p650', 'done', 'turn 2']]);
});

test('stay mode: an order comes before mending, a second one does not wait for the first, and each rests longer after every block', async () => {
  const prompts: string[] = [], texts: string[] = [], ac = new AbortController();
  let waited = 0;
  await runCharter({ agent: 'a1', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 + (prompts.length + waited) * 3600 }, signal: ac.signal, // a task takes a minute, and so does a wait
    sleep: async () => { if (prompts.length + ++waited >= 25) ac.abort(new Error('over')); }, stay: { waitMs: 1 }, mend: async () => 'Build the turret again.',
    orders: async () => ['p1: NOW a1: first', 'p2: NOW a1: second'],
    orderEnded: async (id, _claim, text) => { texts.push(`${id} ${text}`); },
    runOne: async (goal) => { if (prompts.push(goal) + waited >= 25) ac.abort(new Error('over')); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', claim: { status: 'blocked', reason: 'no steel' }, messages: [] } as any; } });
  const which = prompts.map((p) => p.match(/Your task now is this order[^\n]*?(first|second)/)?.[1]).filter(Boolean);
  assert.match(prompts[0]!, /this order[^\n]*first/);
  assert.match(prompts[1]!, /this order[^\n]*second/);
  assert.equal(which.filter((x) => x === 'first').length, 4, 'in 26 minutes; both lack the same steel, so the first rests with the second');
  assert.ok(prompts.filter((p) => p.includes('Build the turret again.')).length > 3, 'a rebuild job beside orders that rest after a block: at its normal pace');
  assert.equal(which.filter((x) => x === 'second').length, 3);
  assert.equal(texts[0], 'p1 NOW a1: first');
});

test('stay mode: the combat step comes after the orders; its job gets a model turn, and the holder mends nothing', async () => {
  const run = async (drops: boolean) => {
    const prompts: string[] = [], ac = new AbortController(), done: number[] = [];
    let given = false;
    await runCharter({ agent: 'a1', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 + prompts.length * 3600 }, signal: ac.signal,
      stay: {}, mend: async () => 'Build the turret again.', orders: async () => (prompts.length ? [] : ['p1: NOW a1: first']),
      combat: { drops: async () => drops, step: async () => (given ? 'idle' : (given = true, { text: 'Combat role, yours alone: get 5 cannon-shell.', done: (n: number) => { done.push(n); } })) },
      runOne: async (goal) => { if (prompts.push(goal) === 3) ac.abort(new Error('over')); return { kind: 'done', steps: 7, costUsd: 0, text: 'ok' } as any; } });
    return { prompts, done };
  };
  const holder = await run(true), other = await run(false);
  assert.match(holder.prompts[0]!, /this order[^\n]*first/);
  assert.match(holder.prompts[1]!, /^Combat role, yours alone/);
  assert.deepEqual(holder.done, [7]);
  assert.ok(!holder.prompts.some((p) => p.includes('Build the turret again.')));
  assert.ok(other.prompts.some((p) => p.includes('Build the turret again.')));
});

test('stay mode: a lone combat holder looks at the stores', async () => {
  const ac = new AbortController();
  let looks = 0, ticks = 0;
  await runCharter({ agent: 'a1', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 }, signal: ac.signal,
    stay: { waitMs: 1 }, combat: { drops: async () => true, step: async () => 'idle' }, watch: async () => { looks++; ac.abort(new Error('over')); },
    sleep: async () => { if (++ticks > 500) ac.abort(new Error('over')); },
    runOne: async () => ({ kind: 'done', steps: 1, costUsd: 0, text: 'ok' }) as any });
  assert.ok(looks >= 1);
});

test('a new attack puts its line into the next prompt', async () => {
  const prompts: string[] = [], ac = new AbortController();
  let said = false;
  await runCharter({ agent: 'a1', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 }, signal: ac.signal,
    attack: { pending: async () => !said, wake: async () => false, line: async () => (said ? undefined : (said = true, 'ATTACK at 76, -12: burner-mining-drill hit 8 s ago. Go and fight (fight tool), or say who does.')) },
    runOne: async (goal) => { prompts.push(goal); ac.abort(new Error('over')); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok' } as any; } });
  assert.match(prompts[0]!, /ATTACK at 76, -12/);
});

test('what a human put first on the board stands in the prompt of the agent it names', async () => {
  const prompts: string[] = [], ac = new AbortController();
  await runCharter({ agent: 'a1', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 }, signal: ac.signal,
    orders: async () => ['NOW a1: take the iron belt out of the coal patch'],
    runOne: async (goal) => { prompts.push(goal); ac.abort(new Error('over')); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok' } as any; } });
  assert.match(prompts[0]!, /Your FIRST job, before your goal, .*NOW a1: take the iron belt[^]*Your goal after that: /);
  assert.equal(prompts[0]!.split('Your FIRST job').length, 2, 'said once');
});

test('stay mode: the combat holder that waits on team work gets one turn for each new attack call', async (c) => {
  const prompts: string[] = [], ac = new AbortController();
  // calls arrive on the 1st and 2nd wait; then nothing new
  let waits = 0, open: string | undefined, woken = 0, ticks = 0;
  const calls = ['ATTACK at 76, -12', 'ATTACK at 200, 5'];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'combat-wait-'));
  c.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const board = new Board(dir);
  await board.heartbeat('a2');
  await board.setCombat('a1');
  const team = new Team({ board, agent: 'a1', charter });
  await runCharter({ agent: 'a1', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 }, signal: ac.signal,
    team, stay: { waitMs: 1 }, combat: { drops: async () => true, step: async () => 'idle' },
    attack: { pending: async () => !!open, line: async () => { const l = open; open = undefined; return l; },
      wake: async () => { if (!open || woken === waits) return false; woken = waits; return true; } },
    sleep: async () => { if (!open && calls.length) { open = calls.shift(); waits++; } if (++ticks > 500) ac.abort(new Error('over')); },
    runOne: async (goal) => { prompts.push(goal); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok' } as any; } });
  assert.deepEqual(prompts.map((p) => p.match(/ATTACK at [-0-9, ]+/)?.[0]), ['ATTACK at 76, -12', 'ATTACK at 200, 5']);
});
