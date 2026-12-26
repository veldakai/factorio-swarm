// Unit: which model the task texts of the real builders get (driver.ts, order-watch.ts, run through a charter run).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter, unblockLines } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { calls, type Model } from '../../src/model.ts';
import { KnownOrders, orderWatch } from '../../src/order-watch.ts';
import { ordersBeside } from '../../src/reflect.ts';
import { ToolRegistry, finishTask } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { TwoModels } from '../../src/two-models.ts';
import { fakeHands } from './helpers.ts';

const charter: Charter = {
  name: 'tiny', version: 1, text: 'Collect.', profile: { speed: 'relaxed', preferences: [] },
  goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }],
};
const named = (id: string): Model => ({ id, call: async () => ({ ...calls([['finish_task', { status: 'done', reason: 'all of it is done' }]]), model: id }) });
const two = () => new TwoModels({ every: named('everyday'), strong: named('strong'), budget: new Budget({ capUsdPerHour: 1000 }) });
const chosen = (text: string): string => { const m = two(); m.begin(text); return m.id; };

test('the notices of orderWatch that carry an order get the stronger model, a withdrawn one does not', async () => {
  const said = async (posted: string[], own?: string): Promise<string> => (await orderWatch({ posted: async () => posted, known: new KnownOrders(), ...(own ? { own } : {}) })())!;
  for (const text of [
    await said(['p1: NOW a1: fuel']),
    await said(['p1: NOW a1: fuel', 'p2: NOW a1: URGENT power'], 'p1: NOW a1: fuel'),
    await said(['p1: NOW a1: ore'], 'p1: NOW a1: fuel'),
  ]) assert.equal(chosen(`${text}\nLook at the board.`), 'strong', text);
  assert.equal(chosen(await said([], 'p1: NOW a1: fuel')), 'everyday');
});

test('the retry lines of a blocked goal get the stronger model; open orders only named beside another task do not', () => {
  assert.equal(chosen(unblockLines(new Memory(), 1, charter.goals, new Map(), ['no']).join('\n')), 'strong');
  assert.equal(chosen(ordersBeside(['p1: NOW a1: fuel']).join('\n')), 'everyday');
});

test('in a charter run the order tasks, new and gone on with, get the stronger model; a task without an order the everyday one', async () => {
  const m = two(), ac = new AbortController(), tracer = createTracer({ sink: () => {} }), budget = new Budget({ capUsdPerHour: 1000 }), hands = fakeHands().hands;
  const tools = new ToolRegistry().add(finishTask), seen: { text: string; model: string }[] = [];
  let orders: string[] = [], tick = 100;
  const run = runCharter({
    agent: 'a1', charter, memory: new Memory(), events: [], tracer, clock: { tick: async () => (tick += 10) }, signal: ac.signal,
    stay: { waitMs: 1 }, limits: { maxAttempts: 1000 }, orders: async () => [...orders],
    orderNotes: () => ['half of it stands'],
    orderEnded: async (id) => { orders = orders.filter((x) => !x.startsWith(id + ':')); },
    runOne: (goal, t, hooks) => {
      m.begin(goal);
      seen.push({ text: goal, model: m.id });
      if (seen.length === 1) orders = ['p1: NOW a1: fuel the boilers'];
      if (seen.length >= 3 || (seen.length > 1 && !orders.length)) ac.abort(new Error('over'));
      return runTask({ agent: 'a1', goal, system: 'S', model: m, tools, hands, budget, tracer: t, maxSteps: 5, timeoutMs: 60_000, ...(hooks.ordered ? { ordered: hooks.ordered } : {}) });
    },
  });
  await run;
  assert.equal(seen[0]!.model, 'everyday', seen[0]!.text);
  const order = seen.filter((s) => s.text.includes('Your task now is this order'));
  assert.ok(order.length, seen.map((s) => s.text.slice(0, 200)).join('\n---\n'));
  for (const s of order) {
    assert.equal(s.model, 'strong', s.text);
    assert.match(s.text, /It was worked on before/);
    assert.equal(chosen(s.text.slice(s.text.indexOf('Your task now'))), 'strong'); // also without the notice above it
  }
});
