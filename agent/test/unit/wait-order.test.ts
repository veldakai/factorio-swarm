// A timed wait does not stand while a newer order for this agent waits to be begun.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { callTool, runTask } from '../../src/loop.ts';
import { calls, type Model, type ModelResponse } from '../../src/model.ts';
import { askedBeforeFinish } from '../../src/order-pace.ts';
import { KnownOrders, orderWatch } from '../../src/order-watch.ts';
import { ToolRegistry, finishTask, type Tool } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const OLD = 'p1: NOW a1: take the lasers to the pole and wait there for my places';
const NEW = 'p2: NOW a1: that was fast, the eastern front';

/** wait_until that only counts its runs and, when told to, goes on until it is stopped. */
function waiting(ran: unknown[], long = false, started: () => void = () => {}): Tool {
  return {
    name: 'wait_until', description: 'w', input_schema: { type: 'object', additionalProperties: false, properties: { until: { type: 'string', description: 'what' } }, required: [] },
    async run(_h, input, ctx) {
      ran.push(input.until);
      started();
      const until = Date.now() + (long ? 5000 : 0);
      while (!ctx!.signal.aborted && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
      return { ok: true };
    },
  };
}
const watchOf = (open: () => string[], own: string, untried: (x: string) => boolean = () => true) =>
  orderWatch({ posted: async () => open(), known: new KnownOrders(), own, untried: async (xs) => xs.filter(untried) });
const reason = (c: { result: unknown }) => (c.result as { reason?: string }).reason ?? '';

test('a timed wait is refused once, naming the newer order; other waits, the newer order\'s own task and a fight are untouched', async () => {
  for (const until of ['seconds', 'research']) {
    const ran: unknown[] = [], ordered = watchOf(() => [OLD, NEW], OLD);
    const call = () => callTool(waiting(ran), fakeHands().hands, { until }, { limitMs: 5000, ordered });
    assert.match(reason(await call()), /not begun: "p2: NOW a1: that was fast.*finish_task.*p1.*your orders next/);
    assert.deepEqual(ran, [], until);
    await call();
    assert.deepEqual(ran, [until], 'the same order refuses only once in a task');
  }
  for (const [name, input, ordered] of [
    ['own task of the newer order', 'seconds', watchOf(() => [OLD, NEW], NEW)],
    ['another kind of wait', 'items', watchOf(() => [OLD, NEW], OLD)],
    ['the other order had its task', 'seconds', watchOf(() => [OLD, NEW], OLD, () => false)],
    ['a fight', 'seconds', orderWatch({ posted: async () => [OLD, NEW], known: new KnownOrders(), own: OLD, untried: async (xs) => xs, fighting: () => true })],
  ] as const) {
    const ran: unknown[] = [];
    const c = await callTool(waiting(ran), fakeHands().hands, { until: input }, { limitMs: 5000, ordered });
    assert.deepEqual([ran.length, reason(c)], [1, ''], name);
  }
});

test('a newer order that comes during a timed wait ends it', async () => {
  let open = [OLD];
  const ran: unknown[] = [], tool = waiting(ran, true, () => { open = [OLD, NEW]; });
  const at = Date.now();
  const c = await callTool(tool, fakeHands().hands, { until: 'seconds' }, { limitMs: 10_000, ordered: watchOf(() => open, OLD) });
  assert.ok(Date.now() - at < 3000);
  assert.match(reason(c), /not begun: "p2: .*wait_until was ended for it/);
});

test('the order came after the task began: the wait is refused, and after finish_task the driver hands the new order out', async () => {
  const charter: Charter = { name: 'tiny', version: 1, text: 'Collect.', profile: { speed: 'relaxed', preferences: [] }, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] };
  let orders = [OLD], tick = 100;
  const ran: unknown[] = [], prompts: string[] = [], results: string[] = [], ac = new AbortController();
  const tools = new ToolRegistry().add(waiting(ran), finishTask);
  const wait = () => calls([['wait_until', { until: 'seconds' }]]), done = () => calls([['finish_task', { status: 'done', reason: 'done' }]]);
  let n = 0;
  const model: Model = { id: 'claude-sonnet-5-5', call: async (req) => {
    if (req.messages.length === 1) prompts.push(req.messages[0]!.content as string);
    results.push(JSON.stringify(req.messages.at(-1)!.content));
    const i = n++;
    if (i === 0) orders = [OLD, NEW]; // posted while the model thinks
    if (i >= 2) ac.abort(new Error('over'));
    const r: ModelResponse = i === 0 ? wait() : done();
    return { ...r, model: 'claude-sonnet-5-5' };
  } };
  const budget = new Budget({ capUsdPerHour: 1000 }), hands = fakeHands().hands;
  await runCharter({
    agent: 'a1', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick += 10) }, signal: ac.signal,
    limits: { maxAttempts: 1000 }, stay: { waitMs: 1 }, orders: async () => [...orders],
    orderEnded: async (id) => { orders = orders.filter((x) => !x.startsWith(id + ':')); },
    runOne: (goal, t, hooks) => runTask({ agent: 'a1', goal, system: 'S', model, tools, hands, budget, tracer: t, maxSteps: 5, timeoutMs: 60_000, ...(hooks.ordered ? { ordered: hooks.ordered } : {}) }),
  });
  assert.deepEqual(ran, []);
  assert.match(results[1]!, /not begun: .{0,10}p2: NOW a1/);
  assert.match(prompts[1]!, /Your task now is this order[^\n]*that was fast/);
});

test('of two newer orders the one handed out next is named, and only it', async () => {
  const ordered = watchOf(() => [OLD, NEW, 'p3: NOW a1: then the western front'], OLD);
  assert.match((await ordered(false, true)) ?? '', /not begun: "p2: /);
  assert.equal(await ordered(false, true), undefined);
});

test('a wait refused for a newer order lets one finish_task blocked end an order of several lines, and the newer one is next', async () => {
  const charter: Charter = { name: 'tiny', version: 1, text: 'Collect.', profile: { speed: 'relaxed', preferences: [] }, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] };
  const lines = 'p1: NOW a1:\n1. take the lasers to the pole\n2. wait there for my places';
  let orders = [lines], tick = 100;
  const prompts: string[] = [], at: number[] = [], ac = new AbortController(), tools = new ToolRegistry().add(waiting([]), finishTask);
  let n = 0;
  const model: Model = { id: 'claude-sonnet-5-5', call: async (req) => {
    const i = n++;
    if (req.messages.length === 1) { prompts.push(req.messages[0]!.content as string); at.push(i); }
    if (i === 0) orders = [lines, NEW];
    if (i >= 2) ac.abort(new Error('over'));
    const r: ModelResponse = i === 0 ? calls([['wait_until', { until: 'seconds' }]]) : calls([['finish_task', { status: 'blocked', reason: 'a newer order waits' }]]);
    return { ...r, model: 'claude-sonnet-5-5' };
  } };
  const budget = new Budget({ capUsdPerHour: 1000 }), hands = fakeHands().hands;
  await runCharter({
    agent: 'a1', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick += 10) }, signal: ac.signal,
    limits: { maxAttempts: 1000 }, stay: { waitMs: 1 }, orders: async () => [...orders],
    runOne: (goal, t, hooks) => runTask({ agent: 'a1', goal, system: 'S', model, tools: askedBeforeFinish(tools, hooks.finish && ((claim) => hooks.finish!(claim, 20))), hands, budget, tracer: t, maxSteps: 20, timeoutMs: 60_000, ...(hooks.ordered ? { ordered: hooks.ordered } : {}) }),
  });
  assert.equal(at[1], 2, 'the wait and one finish_task, then the next task');
  assert.match(prompts[1] ?? '', /Your task now is this order[^\n]*that was fast/);
});

test('for a ship the order in hand is no other work; a second open order is', async () => {
  const charter: Charter = { name: 'tiny', version: 1, text: 'Collect.', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] };
  for (const [orders, want] of [[[OLD], []], [[OLD, NEW], ['order:p2']]] as const) {
    const ac = new AbortController(), seen: string[][] = [];
    let jobs: ((forFlight?: boolean) => Promise<{ key: string }[]>) | undefined, tick = 100;
    await runCharter({
      agent: 'a1', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick += 10) }, signal: ac.signal,
      stay: { waitMs: 1 }, orders: async () => [...orders], filler: { setFocus: () => {}, setJobs: (f) => { jobs = f; } },
      runOne: async () => { seen.push((await jobs!(true)).map((j) => j.key)); ac.abort(new Error('over')); return { kind: 'done', steps: 1, costUsd: 0, text: '', messages: [] } as never; },
    });
    assert.deepEqual(seen[0], want);
  }
});
