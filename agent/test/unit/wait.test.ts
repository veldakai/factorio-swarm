// Unit: the one wait (wait.ts): what ends it, the span from start to end, the upkeep in between, and the guard against spinning.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { MAX_AT_ONCE, POLL_MS, Waiter, type WaiterDeps } from '../../src/wait.ts';

const MS = 1e6;
/** A waiter whose sleep is simulated; onSleep gets the number of the poll that begins. */
function setup(d: Partial<WaiterDeps> & { onSleep?: (n: number) => void } = {}) {
  const spans: SpanRecord[] = [], tracer = createTracer({ sink: (s) => spans.push(s) });
  const state = { sleeps: 0, upkeeps: 0, killed: false };
  const waiter = new Waiter({ tracer, parent: tracer.startSpan('charter'), killed: () => state.killed, upkeep: async () => { state.upkeeps++; },
    sleep: async () => { state.sleeps++; d.onSleep?.(state.sleeps); }, ...d });
  return { waiter, spans, state };
}

test('time: it stands for maxMs in polls, with the upkeep before each, and writes one span with its reason', async () => {
  const s = setup();
  assert.deepEqual(await s.waiter.waitFor({ reason: 'the partner holds it', maxMs: 30_000, wakeOn: [] }), { woke: 'time', ms: 30_000 });
  assert.deepEqual([s.state.sleeps, s.state.upkeeps, s.waiter.stood], [6, 6, 30_000]);
  assert.deepEqual(s.spans.map((x) => [x.name, x.attributes]), [['team_wait', { 'swarm.team_wait_reason': 'the partner holds it', 'swarm.wait_woke': 'time', 'swarm.team_wait_ms_total': 30_000 }]]);
});

test('the span runs from the start of the wait to its end, on the real clock', async () => {
  const s = setup({ sleep: undefined, pollMs: 40 });
  await s.waiter.waitFor({ reason: 'x', maxMs: 3 * POLL_MS, wakeOn: [], blocked: ['iron', 'coal'] });
  const [w] = s.spans, ms = (Number(w!.endTimeUnixNano) - Number(w!.startTimeUnixNano)) / MS;
  assert.equal(w!.name, 'stuck_wait');
  assert.deepEqual([w!.attributes['swarm.wait_for'], w!.attributes['swarm.wait_reason']], ['iron,coal', 'x']);
  assert.ok(ms >= 110, `three polls of 40 ms: ${ms}`);
});

for (const [cause, name] of [['chat', 'a chat line'], ['board', 'a change of the board'], ['world', 'a change of the goals'], ['due', 'something due']] as const) {
  test(`${name} during the wait ends it at the next poll; one not asked for does not`, async () => {
    let now = 'a';
    const seen = { chat: async () => now === 'b', board: async () => now, world: async () => now }, onSleep = (n: number) => { if (n === 2) now = 'b'; };
    const due = cause === 'due' ? { due: () => now === 'b' } : {};
    const s = setup({ ...seen, onSleep });
    assert.deepEqual(await s.waiter.waitFor({ reason: 'x', maxMs: 60_000, wakeOn: cause === 'due' ? [] : [cause], ...due }), { woke: cause, ms: 2 * POLL_MS });
    now = 'a';
    const other = setup({ ...seen, onSleep });
    assert.equal((await other.waiter.waitFor({ reason: 'x', maxMs: 60_000, wakeOn: [] })).woke, 'time');
  });
}

test('killed: no upkeep and no sleep after the kill; before the wait it returns at once, however often', async () => {
  const s = setup({ onSleep: (n) => { if (n === 2) s.state.killed = true; } });
  assert.deepEqual(await s.waiter.waitFor({ reason: 'x', maxMs: 60_000, wakeOn: ['chat'] }), { woke: 'killed', ms: 2 * POLL_MS });
  for (let i = 0; i < 3 * MAX_AT_ONCE; i++) assert.deepEqual(await s.waiter.waitFor({ reason: 'x', maxMs: 60_000, wakeOn: [] }), { woke: 'killed', ms: 0 });
  assert.equal(s.state.sleeps, 2);
});

test('the guard: a cause that is there before the wait returns it at once 3 times in a row, then the wait stands for a poll', async () => {
  const s = setup({ chat: async () => true });
  const ms = async (o: { due?: boolean } = {}): Promise<number> => (await s.waiter.waitFor({ reason: 'x', maxMs: 60_000, wakeOn: o.due ? [] : ['chat'], ...(o.due ? { due: () => true } : {}) })).ms;
  const got: number[] = [];
  for (let i = 0; i < 8; i++) got.push(await ms());
  assert.deepEqual(got, [0, 0, 0, POLL_MS, 0, 0, 0, POLL_MS]);
  assert.equal(s.spans.length, 2, 'a wait that did not stand writes no span');
  await ms(); await ms(); await ms();
  assert.equal(await ms({ due: true }), 0, 'another cause counts anew');
  assert.equal(await ms(), 0);
});

test('a source that cannot be read is no change', async () => {
  const s = setup({ chat: async () => { throw new Error('x'); }, board: async () => { throw new Error('x'); } });
  assert.equal((await s.waiter.waitFor({ reason: 'x', maxMs: 10_000, wakeOn: ['chat', 'board'] })).woke, 'time');
});
