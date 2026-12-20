// Slot lists, the pre-flight refusal and the client start stagger of the evaluation runner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SLOTS, RAMP_MS, STAGGER_MS, claimClientStart, expandSlots, preflight, resetStagger, resetStarts, slotNames, staggerClientStart } from '../../src/eval/slots.ts';

test('--slots N gives ev1..evN, a list is kept, 8 is the most', () => {
  assert.deepEqual(expandSlots('3'), ['ev1', 'ev2', 'ev3']);
  assert.deepEqual(expandSlots('ev2,ev5'), ['ev2', 'ev5']);
  assert.equal(expandSlots(String(MAX_SLOTS)).length, 8);
  assert.throws(() => expandSlots('9'), /1 to 8/);
  assert.throws(() => expandSlots('0'), /1 to 8/);
  assert.throws(() => expandSlots('ev1,ev1'), /twice/);
  assert.throws(() => expandSlots('ev9'), /ev1 to ev8/);
});

test('slot names map to servers and clients up to ev8', () => {
  assert.deepEqual(slotNames('ev8'), { server: 'ev8', client: 'e81' });
  assert.throws(() => slotNames('ev0'));
});

test('pre-flight: 2.5 GB per new client, boundary included; load above the cores refuses', () => {
  const ok = { availableGb: 10, load: 4, cores: 18, newClients: 4 };
  assert.equal(preflight(ok), undefined);
  assert.equal(preflight({ ...ok, availableGb: 10, newClients: 4 }), undefined);
  assert.match(preflight({ ...ok, availableGb: 9.9 })!, /need 10.0 GB/);
  assert.match(preflight({ ...ok, newClients: 5 })!, /5 new client/);
  assert.equal(preflight({ ...ok, load: 18 }), undefined);
  assert.match(preflight({ ...ok, load: 18.1 })!, /load average 18.1 is above the 18 cores/);
  assert.equal(preflight({ ...ok, newClients: 0, availableGb: 0 }), undefined);
});

test('client starts are spaced by the stagger, the first one at once', async () => {
  resetStagger();
  let t = 1000;
  const waits: number[] = [];
  const now = () => t;
  const wait = async (ms: number) => { waits.push(ms); t += ms; };
  await staggerClientStart(now, wait);
  await staggerClientStart(now, wait);
  await staggerClientStart(now, wait);
  assert.deepEqual(waits, [STAGGER_MS, STAGGER_MS]);
  resetStagger();
});

test('eight workers claiming a client start at once do not all pass on the same free memory', async () => {
  resetStagger(); resetStarts();
  let clock = 1_000_000;
  const now = () => clock;
  const wait = async (ms: number) => { clock += ms; };
  const read = () => ({ availableGb: 6, load: 1, cores: 8 }); // room for two clients (2.5 GB each) at a time
  const results = await Promise.all(Array.from({ length: 8 }, () => claimClientStart({ timeoutMs: 0, now, wait, read }).then(() => 'ok', (e: Error) => e.message)));
  assert.equal(results.filter((r) => r === 'ok').length, 2);
  assert.match(results.find((r) => r !== 'ok')!, /timed out waiting for room.*need 7\.5 GB/);
});

test('a client start is counted as still growing for RAMP_MS, then the room is read again', async () => {
  resetStagger(); resetStarts();
  let clock = 5_000_000;
  const now = () => clock;
  const wait = async (ms: number) => { clock += ms; };
  const read = () => ({ availableGb: 6, load: 1, cores: 8 });
  await claimClientStart({ timeoutMs: 0, now, wait, read });
  await claimClientStart({ timeoutMs: 0, now, wait, read });
  await assert.rejects(claimClientStart({ timeoutMs: 0, now, wait, read }), /timed out/);
  clock += RAMP_MS; // the first two have ramped up: the reading shows them
  await claimClientStart({ timeoutMs: 0, now, wait, read });
});
