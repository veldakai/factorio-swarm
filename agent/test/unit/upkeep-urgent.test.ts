// Coded upkeep gives way to an urgent order: it does not start while one waits, stops when one arrives, and runs again after.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { rest } from '../../../rig/src/cancel.ts';
import type { Hovered, Pos } from '../../../rig/src/senses.ts';
import type { Burn, RefuelResult } from '../../../rig/src/routines/refuel.ts';
import type { Outcome } from '../../src/loop.ts';
import { runCharter } from '../../src/driver.ts';
import { urgentOrder } from '../../src/order-watch.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { Turns } from '../../src/turn.ts';
import { Waiter } from '../../src/wait.ts';
import { makeUpkeep, type UpkeepHands } from '../../src/upkeep.ts';

// A drill burns 100 kW and an item of fuel is 2.4 MJ.
const burn: Burn = { watts: (n) => (n === 'burner-mining-drill' ? 100000 : undefined), joules: () => 2.4e6 };
const P: Pos = { x: 10, y: 10 };
let gameTick = 1000;

/** The real upkeep and the real Turns over a fake body; a round walks until walk says it is there, or it is stopped. */
function setup(walk: (signal?: AbortSignal) => Promise<void> = async () => {}, runOne: () => Outcome = () => ({}) as Outcome) {
  const memory = new Memory(), orders: string[] = [], rounds: boolean[] = [], spans: SpanRecord[] = [];
  memory.remember('at', `burner-mining-drill@${P.x},${P.y}`, { name: 'burner-mining-drill', type: 'mining-drill', position: P, status: 'working', fuel: [{ name: 'coal', count: 1 }] } as Hovered, { tick: 1000, wall: 0 });
  const hands: UpkeepHands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => ({ x: 0, y: 0 }), carried: async () => 100,
    walkTo: async () => ({ ok: true }), takeFrom: async () => ({ ok: false, reason: 'no' }), changed: () => {},
    round: async (r) => {
      await walk(r.signal);
      const there = !r.signal?.aborted;
      rounds.push(there);
      // As the real routine: what a stopped round did not get to is listed as unreachable.
      const unreachable = there ? [] : r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, reason: 'aborted' }));
      return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: 100, left: 75, unreachable, seconds: 1, routine: 'refuel', version: 1,
        machines: there ? r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, had: 1, added: 24, now: 25, status: 'working' })) : [] } as RefuelResult;
    },
  };
  const upkeep = makeUpkeep({ memory, tick: async () => gameTick, hands, burn, now: () => 0 });
  const tracer = createTracer({ sink: (s) => spans.push(s) }), parent = tracer.startSpan('charter');
  const waiter = new Waiter({ tracer, parent, killed: () => false, upkeep: () => turns.upkeep({ boundary: true }), sleep: async () => {} });
  const turns = new Turns({ agent: 'kit', tracer, parent, stay: true, killed: () => false, waiter, say: async () => {}, upkeep,
    urgent: async () => orders.some(urgentOrder), runOne: async () => runOne() });
  return { turns, upkeep, orders, rounds };
}

test('the observed case: the task was stopped for an URGENT order; no upkeep starts while it waits', async () => {
  const s = setup();
  s.orders.push('p1: NOW kit: URGENT the furnaces have no ore: repair the belt');
  assert.equal(await s.turns.upkeep({ boundary: true }), undefined);
  assert.deepEqual([s.rounds, s.upkeep.rounds()], [[], 0]);
});

test('an urgent order in the middle of a walk stops it within seconds; what was left stays due', async () => {
  let arrive = true;
  const s = setup(async (signal) => {
    if (!arrive) return;
    arrive = false;
    s.orders.push('p1: NOW kit: URGENT repair');
    await rest(10_000, signal);
  });
  const from = Date.now();
  await s.turns.upkeep({ boundary: true });
  assert.ok(Date.now() - from < 3000, `${Date.now() - from} ms`);
  assert.deepEqual([s.rounds, s.upkeep.rounds()], [[false], 0]);
  s.orders.length = 0; // reported done; the same game tick: no gap was used up
  assert.equal((await s.turns.upkeep({ boundary: true }))?.ran, true);
  assert.deepEqual(s.rounds, [false, true]);
});

test('two rounds stopped by urgent orders do not mark a machine as unreachable', async () => {
  let stopping = true;
  const s = setup(async (signal) => {
    if (!stopping) return;
    s.orders.push('p1: NOW kit: URGENT repair');
    await rest(10_000, signal);
  });
  for (let i = 0; i < 2; i++) { await s.turns.upkeep({ boundary: true }); s.orders.length = 0; gameTick += 60; }
  stopping = false;
  const r = await s.turns.upkeep({ boundary: true });
  assert.deepEqual(s.rounds, [false, false, true]);
  assert.doesNotMatch(r!.line, /reach/);
});

/** An hour of a standing-by agent (its one goal holds) with an order that is always blocked: the model calls and the longest time without an upkeep step. */
async function hour(t: { mock: { method: any } }, order?: string) {
  let ms = 0, last = 0, gap = 0, calls = 0;
  t.mock.method(Date, 'now', () => ms);
  const ac = new AbortController(), memory = new Memory(), tick = () => Math.floor(ms * 0.06);
  const pass = async (d: number) => { ms += d; if (ms >= 3600_000) ac.abort(new Error('over')); };
  const look = () => memory.remember('inventory', 'me', [{ name: 'wood', count: 99 }], { tick: tick(), wall: 0 });
  look();
  await runCharter({
    agent: 'kit', memory, events: [], tracer: createTracer({ sink: () => {} }), signal: ac.signal,
    charter: { name: 'tiny', version: 1, text: 'Collect.', profile: { speed: 'relaxed', preferences: [] }, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] },
    clock: { tick: async () => tick() }, sleep: pass, stay: {},
    orders: async () => (order ? [order] : []), orderEnded: async () => {},
    upkeep: { step: async () => { gap = Math.max(gap, ms - last); last = ms; return undefined; }, supply: async () => ({ line: '', ran: false, ok: true }), rounds: () => 0, notes: () => 0, watches: () => 0 } as any,
    runOne: async (_goal, _t, hooks) => {
      calls++;
      await hooks.beforeStep?.(new AbortController().signal);
      await pass(30_000); look();
      return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', claim: { status: 'blocked', reason: 'no steel' }, messages: [] } as any;
    },
  });
  return { calls, gapMin: Math.max(gap, ms - last) / 60_000 };
}

test('an hour with an urgent order that can never be met: upkeep every 5 minutes, and no more model calls than for an ordinary order', async (t) => {
  const usual = await hour(t, 'p1: NOW kit: build a mall'), urgent = await hour(t, 'p1: NOW kit: URGENT build a mall');
  t.diagnostic(JSON.stringify({ none: await hour(t), usual, urgent }));
  assert.ok(urgent.gapMin < 5, `${urgent.gapMin} minutes without upkeep`);
  assert.ok(urgent.calls <= usual.calls, `${urgent.calls} model calls, usual ${usual.calls}`);
});

test('with an ordinary order open upkeep runs as before', async () => {
  const s = setup();
  s.orders.push('p1: NOW kit: build a mall');
  assert.equal((await s.turns.upkeep({ boundary: true }))?.ran, true);
  assert.deepEqual([s.rounds, s.upkeep.rounds()], [[true], 1]);
});

test('ten urgent orders in a row, after which upkeep runs again', async () => {
  const s = setup();
  for (let i = 0; i < 10; i++) {
    s.orders.splice(0, 1, `p${i}: NOW kit: URGENT repair ${i}`);
    assert.equal(await s.turns.upkeep({ boundary: true }), undefined);
  }
  assert.deepEqual(s.rounds, []);
  s.orders.length = 0;
  assert.equal((await s.turns.upkeep({ boundary: true }))?.ran, true);
  assert.deepEqual(s.rounds, [true]);
});

const down = (reason: string) => ({ kind: 'stopped', reason, detail: 'out', steps: 1, costUsd: 0, messages: [] }) as unknown as Outcome;

/** An hour, or until the order is asked for, of a driver whose model is spent or down until backS: the upkeep steps meanwhile and the first task after. */
async function waiting(t: { mock: { method: any } }, order: string, reason: 'budget' | 'model_down', backS = Infinity) {
  let ms = 0, steps = 0, first: string | undefined;
  t.mock.method(Date, 'now', () => ms);
  const ac = new AbortController(), tick = () => Math.floor(ms * 0.06);
  await runCharter({
    agent: 'kit', memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), signal: ac.signal,
    charter: { name: 'tiny', version: 1, text: 'Collect.', profile: { speed: 'relaxed', preferences: [] }, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] },
    clock: { tick: async () => tick() }, sleep: async (d) => { ms += d; if (ms >= 3600_000) ac.abort(new Error('over')); }, stay: {},
    orders: async () => [order], orderEnded: async () => {},
    upkeep: { step: async () => { steps++; return undefined; }, supply: async () => ({ line: '', ran: false, ok: true }), rounds: () => 0, notes: () => 0, watches: () => 0 } as any,
    runOne: async (goal) => {
      if (ms < backS * 1000) return down(reason);
      first = goal; ac.abort(new Error('over'));
      return down(reason);
    },
  });
  return { steps, first };
}

test('a spent budget with an untried urgent order for an hour: upkeep as with an ordinary order', async (t) => {
  const usual = await waiting(t, 'p1: NOW kit: build a mall', 'budget'), urgent = await waiting(t, 'p1: NOW kit: URGENT build a mall', 'budget');
  assert.ok(usual.steps > 500, `${usual.steps} steps`);
  assert.equal(urgent.steps, usual.steps);
});

test('a model outage of 5 minutes: upkeep goes on, and the urgent order is the first task after it', async (t) => {
  const r = await waiting(t, 'p1: NOW kit: URGENT repair', 'model_down', 300);
  assert.ok(r.steps >= 50, `${r.steps} steps`);
  assert.match(r.first!, /Your task now is this order.*URGENT repair/);
});

test('an urgent order holds no round back while the model is waited for; after it, one holds and stops a walk as before', async () => {
  let arrive = false;
  const s = setup(async (signal) => {
    if (!arrive) return;
    s.orders.push('p1: NOW kit: URGENT repair');
    await rest(10_000, signal);
  }, () => down('model_down'));
  s.orders.push('p1: NOW kit: URGENT repair');
  await s.turns.modelTurn('work', 'go');
  assert.deepEqual(s.rounds, [true]);
  gameTick += 301 * 60;
  assert.equal(await s.turns.upkeep({ boundary: true }), undefined); // the model is asked again: the order goes first
  s.orders.length = 0;
  arrive = true;
  await s.turns.upkeep({ boundary: true });
  assert.deepEqual(s.rounds, [true, false]);
});
