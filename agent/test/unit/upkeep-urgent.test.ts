// Coded upkeep gives way to an urgent order: it does not start while one waits, stops when one arrives, and runs again after.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { rest } from '../../../rig/src/cancel.ts';
import type { Hovered, Pos } from '../../../rig/src/senses.ts';
import type { Burn, RefuelResult } from '../../../rig/src/routines/refuel.ts';
import type { Outcome } from '../../src/loop.ts';
import { urgentOrder } from '../../src/order-watch.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { Turns } from '../../src/turn.ts';
import { Waiter } from '../../src/wait.ts';
import { makeUpkeep, type UpkeepHands } from '../../src/upkeep.ts';

// A drill burns 100 kW and an item of fuel is 2.4 MJ.
const burn: Burn = { watts: (n) => (n === 'burner-mining-drill' ? 100000 : undefined), joules: () => 2.4e6 };
const P: Pos = { x: 10, y: 10 };

/** The real upkeep and the real Turns over a fake body; a round walks until walk says it is there, or it is stopped. */
function setup(walk: (signal?: AbortSignal) => Promise<void> = async () => {}) {
  const memory = new Memory(), orders: string[] = [], rounds: boolean[] = [], spans: SpanRecord[] = [];
  memory.remember('at', `burner-mining-drill@${P.x},${P.y}`, { name: 'burner-mining-drill', type: 'mining-drill', position: P, status: 'working', fuel: [{ name: 'coal', count: 1 }] } as Hovered, { tick: 1000, wall: 0 });
  const hands: UpkeepHands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => ({ x: 0, y: 0 }), carried: async () => 100,
    walkTo: async () => ({ ok: true }), takeFrom: async () => ({ ok: false, reason: 'no' }), changed: () => {},
    round: async (r) => {
      await walk(r.signal);
      const there = !r.signal?.aborted;
      rounds.push(there);
      return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: 100, left: 75, unreachable: [], seconds: 1, routine: 'refuel', version: 1,
        machines: there ? r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, had: 1, added: 24, now: 25, status: 'working' })) : [] } as RefuelResult;
    },
  };
  const upkeep = makeUpkeep({ memory, tick: async () => 1000, hands, burn, now: () => 0 });
  const tracer = createTracer({ sink: (s) => spans.push(s) }), parent = tracer.startSpan('charter');
  const waiter = new Waiter({ tracer, parent, killed: () => false, upkeep: async () => {}, sleep: async () => {} });
  const turns = new Turns({ agent: 'kit', tracer, parent, stay: true, killed: () => false, waiter, say: async () => {}, upkeep,
    urgent: async () => orders.some(urgentOrder), runOne: async () => ({}) as Outcome });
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
