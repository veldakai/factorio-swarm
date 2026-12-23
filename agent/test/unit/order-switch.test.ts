// Orders that change while a task runs: the task ends, the next one starts, fights and builds are not cut, and nothing storms.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { endWanted } from '../../../rig/src/cancel.ts';
import { Board } from '../../src/board.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter, type DriverOptions } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { calls, type Model, type ModelResponse } from '../../src/model.ts';
import { KnownOrders, orderWatch } from '../../src/order-watch.ts';
import { ToolRegistry, finishTask, type Tool } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const charter: Charter = {
  name: 'tiny', version: 1, text: 'Collect.', profile: { speed: 'relaxed', preferences: [] },
  goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }],
};

/** A tool that runs until it is stopped or told to end. */
const long = (name: string, seen: { aborted?: boolean; soft?: boolean }, started: () => void): Tool => ({
  name, description: 'long', input_schema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  async run(_h, _i, ctx) {
    started();
    const until = Date.now() + 5000;
    while (!ctx!.signal.aborted && !endWanted() && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    seen.aborted = ctx!.signal.aborted; seen.soft = endWanted();
    return { ok: true };
  },
});

/** A model that answers from a function and keeps the first message of every task. */
function scripted(answer: (prompt: string, n: number) => ModelResponse) {
  const m = { n: 0, prompts: [] as string[] };
  const model: Model = { id: 'claude-sonnet-5-5', call: async (req) => {
    const prompt = req.messages[0]!.content as string;
    if (req.messages.length === 1) m.prompts.push(prompt);
    return { ...answer(prompt, m.n++), model: 'claude-sonnet-5-5' };
  } };
  return { model, m };
}

/** A charter run over an order board that is a plain list. */
function drive(board: { orders: string[] }, model: Model, tools: ToolRegistry, over: Partial<DriverOptions> = {}) {
  const ac = new AbortController(), reported: string[] = [], tracer = createTracer({ sink: () => {} });
  const budget = new Budget({ capUsdPerHour: 1000 }), hands = fakeHands().hands;
  let tick = 100;
  const run = runCharter({
    agent: 'a1', charter, memory: new Memory(), events: [], tracer, clock: { tick: async () => (tick += 10) }, signal: ac.signal,
    limits: { maxAttempts: 1000 }, orders: async () => [...board.orders],
    orderEnded: async (id) => { reported.push(id); board.orders = board.orders.filter((x) => !x.startsWith(id + ':')); },
    runOne: (goal, t, hooks) => runTask({ agent: 'a1', goal, system: 'S', model, tools, hands, budget, tracer: t, maxSteps: 5, timeoutMs: 60_000, ...(hooks.ordered ? { ordered: hooks.ordered } : {}) }),
    ...over,
  });
  return { run, stop: () => ac.abort(new Error('over')), reported };
}
const done = () => calls([['finish_task', { status: 'done', reason: 'all of it is done' }]]);
const orderIn = (p: string) => p.match(/Your task now is this order[^\n]*?NOW a1: ([\w ]+)/)?.[1];

test('a changed order stops its long tool within 2 s, and the next task hears it and does the new one', async () => {
  const board = { orders: ['p1: NOW a1: upgrade machines'] }, seen: { aborted?: boolean } = {};
  let changedAt = 0, stoppedAfter = 0;
  const tools = new ToolRegistry().add(long('walk_to', seen, () => { board.orders = ['p2: NOW a1: coal to the boilers']; changedAt = Date.now(); }), finishTask);
  const s = scripted((_p, n) => { if (n === 1) { stoppedAfter = Date.now() - changedAt; d.stop(); } return n === 0 ? calls([['walk_to', {}]]) : done(); });
  const d = drive(board, s.model, tools, { stay: { waitMs: 1 } });
  await d.run;
  assert.equal(seen.aborted, true);
  assert.ok(stoppedAfter < 2000, `${stoppedAfter} ms`);
  assert.equal(orderIn(s.m.prompts[1]!), 'coal to the boilers');
  assert.match(s.m.prompts[1]!, /^Your order was withdrawn\./);
  assert.equal(s.m.n, 2, 'no model call for the old order after the change');
});

test('an edited order says what it says now', async () => {
  const watch = orderWatch({ posted: async () => ['p1: NOW a1: b'], known: new KnownOrders(), own: 'p1: NOW a1: a' });
  assert.match((await watch())!, /^Your order was changed to: "p1: NOW a1: b"/);
});

test('a new order ends a task that is no order task, asks a build to end at a safe point, and waits out a fight', async () => {
  for (const name of ['walk_to', 'build_plan', 'fight']) {
    const board = { orders: [] as string[] }, seen: { aborted?: boolean; soft?: boolean } = {};
    const tools = new ToolRegistry().add(long(name, seen, () => { board.orders = ['p1: NOW a1: fuel']; setTimeout(() => { fighting = false; }, 700); }), finishTask);
    let fighting = false;
    const s = scripted((p, n) => { if (orderIn(p)) d.stop(); return n === 0 ? calls([[name, {}]]) : done(); });
    const d = drive(board, s.model, tools, { fighting: () => fighting });
    await d.run;
    assert.deepEqual([seen.aborted, seen.soft], name === 'walk_to' ? [true, false] : name === 'build_plan' ? [false, true] : [false, false], name);
    assert.equal(orderIn(s.m.prompts.at(-1)!), 'fuel');
    assert.match(s.m.prompts.at(-1)!, /^A new order from the owner's side/);
  }
  const fought = orderWatch({ posted: async () => ['p1: NOW a1: x'], known: new KnownOrders(), fighting: () => true });
  assert.equal(await fought(), undefined);
});

test('an urgent order stops the task of another order, which stays open and comes back', async () => {
  for (const word of ['URGENT', 'POWER']) {
    const board = { orders: ['p1: NOW a1: build a mall'] };
    const tools = new ToolRegistry().add(long('walk_to', {}, () => { board.orders = [...board.orders, `p2: NOW a1: ${word} restore`]; }), finishTask);
    const s = scripted((_p, n) => { if (n === 2) d.stop(); return n === 0 ? calls([['walk_to', {}]]) : done(); });
    const d = drive(board, s.model, tools, { stay: { waitMs: 1 } });
    await d.run;
    assert.deepEqual(s.m.prompts.map(orderIn).slice(0, 3), ['build a mall', `${word} restore`, 'build a mall'], word);
  }
  const plain = orderWatch({ posted: async () => ['p1: NOW a1: a', 'p2: NOW a1: a bit of power'], known: new KnownOrders(), own: 'p1: NOW a1: a' });
  assert.equal(await plain(), undefined);
});

test('one order never stops twice, and the same text posted again is no change', async () => {
  let now = ['p1: NOW a1: a'];
  const known = new KnownOrders(), watch = (own?: string) => orderWatch({ posted: async () => now, known, ...(own ? { own } : {}) });
  assert.ok(await watch()());
  assert.equal(await watch()(), undefined);
  now = ['p7: NOW a1: a'];
  assert.equal(await watch()(), undefined, 'reposted under another id');
  assert.equal(await watch('p1: NOW a1: a')(), undefined, 'the task of the old id goes on');
});

test('the board answers orders without writing, and sees a change', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-'));
  const b = new Board(dir);
  const p = (await b.addPlan('human:lead', 'NOW a1: a') as { plan: { id: string } }).plan;
  const before = fs.statSync(path.join(dir, 'board.json')).ino;
  assert.equal((await b.orders('a1')).length, 1);
  assert.equal(fs.statSync(path.join(dir, 'board.json')).ino, before);
  await b.report(p.id, 'a1', 'done', 'yes');
  assert.deepEqual([(await b.orders('a1')).length, (await b.posted('a1')).length], [0, 1]);
  await b.removePlan('human:lead', p.id);
  assert.equal((await b.posted('a1')).length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an hour with orders that change every 5 minutes costs no model call beyond the work', async () => {
  const CALL_S = 20, HOUR = 3600 / CALL_S, EVERY = 300 / CALL_S;
  const board = { orders: [] as string[] };
  let changes = 0, stops = 0, empty = 0, tasks = 0;
  const tools = new ToolRegistry().add(finishTask, { name: 'walk_to', description: 'w', input_schema: { type: 'object', additionalProperties: false, properties: {}, required: [] }, run: async () => ({ ok: true }) });
  const s = scripted((prompt, n) => {
    if (n % EVERY === 3) { changes++; board.orders = changes % 4 === 0 ? [] : [`p${changes}: NOW a1: job ${changes}`]; }
    if (n >= HOUR - 1) d.stop();
    return orderIn(prompt) && n % EVERY === 7 ? done() : calls([['walk_to', {}]]);
  });
  const d = drive(board, s.model, tools, {
    runOne: async (goal, t, hooks) => {
      tasks++;
      const r = await runTask({ agent: 'a1', goal, system: 'S', model: s.model, tools, hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 1000 }), tracer: t, maxSteps: 40, timeoutMs: 60_000, ...(hooks.ordered ? { ordered: hooks.ordered } : {}) });
      if (r.kind === 'stopped' && r.reason === 'order') stops++;
      if (!r.steps) empty++;
      return r;
    },
  });
  await d.run;
  assert.ok(s.m.n <= HOUR + 1, `${s.m.n} model calls`);
  assert.ok(stops >= 1 && stops <= changes, `${stops} stops for ${changes} changes`);
  assert.equal(empty, 0, 'no task ended before its first model call');
  assert.ok(tasks <= HOUR / 4, `${tasks} tasks`);
});
