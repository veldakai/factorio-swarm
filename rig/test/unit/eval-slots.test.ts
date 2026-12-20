// Slot lists, the pre-flight refusal and the client start stagger of the evaluation runner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SLOTS, RAMP_MS, STAGGER_MS, claimClientStart, expandSlots, preflight, resetStagger, resetStarts, watchLoad, NoRoomError, slotNames, staggerClientStart } from '../../src/eval/slots.ts';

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
  const read = () => ({ availableGb: 6, load: 1, cores: 18 }); // room for two clients (2.5 GB each) at a time
  const results = await Promise.all(Array.from({ length: 8 }, () => claimClientStart({ timeoutMs: 0, now, wait, read }).then(() => 'ok', (e: Error) => e.message)));
  assert.equal(results.filter((r) => r === 'ok').length, 2);
  assert.match(results.find((r) => r !== 'ok')!, /timed out after 0 s waiting for the machine.*need 7\.5 GB/);
});

test('a client start is counted as still growing for RAMP_MS, then the room is read again', async () => {
  resetStagger(); resetStarts();
  let clock = 5_000_000;
  const now = () => clock;
  const wait = async (ms: number) => { clock += ms; };
  const read = () => ({ availableGb: 6, load: 1, cores: 18 });
  await claimClientStart({ timeoutMs: 0, now, wait, read });
  await claimClientStart({ timeoutMs: 0, now, wait, read });
  await assert.rejects(claimClientStart({ timeoutMs: 0, now, wait, read }), /timed out/);
  clock += RAMP_MS; // the first two have ramped up: the reading shows them
  await claimClientStart({ timeoutMs: 0, now, wait, read });
});

test('load limit: the average plus an allowance per running slot must stay under the share of the cores, boundary included', () => {
  const o = { availableGb: 40, load: 4, cores: 18, newClients: 1, loadFraction: 0.6, loadPerSlot: 2 };
  assert.equal(preflight({ ...o, running: 3 }), undefined); // 4 + 6 = 10 <= 10.8
  assert.equal(preflight({ ...o, load: 4.8, running: 3 }), undefined); // exactly 10.8
  assert.match(preflight({ ...o, load: 4.9, running: 3 })!, /load average 4\.9 plus 6\.0 for 3 running slot\(s\) is above 60% of the 18 cores \(10\.8\)/);
  assert.equal(preflight({ ...o, load: 10.8 }), undefined);
  assert.match(preflight({ ...o, load: 10.9 })!, /above 60%/);
});

test('a worker waits while the load is too high, says so once, and starts when it falls; with no fall it times out clearly', async () => {
  resetStagger(); resetStarts();
  let clock = 9_000_000, load = 12;
  const now = () => clock;
  const wait = async (ms: number) => { clock += ms; if (clock > 9_003_000) load = 3; };
  const said: string[] = [];
  await claimClientStart({ timeoutMs: 60_000, now, wait, read: () => ({ availableGb: 40, load, cores: 18 }), log: (s) => said.push(s), loadFraction: 0.6 });
  assert.equal(said.length, 1); assert.match(said[0], /waits to start its client.*60%/);
  assert.ok(clock >= 9_003_000);
  resetStagger(); resetStarts();
  await assert.rejects(claimClientStart({ timeoutMs: 5_000, now, wait: async (ms) => { clock += ms; }, read: () => ({ availableGb: 40, load: 15, cores: 18 }), log: () => {}, loadFraction: 0.6 }), /timed out after 5 s waiting for the machine.*60%/);
  resetStagger(); resetStarts();
  await assert.rejects(claimClientStart({ timeoutMs: 0, now, wait, read: () => ({ availableGb: 40, load: 15, cores: 18 }), log: () => {}, loadFraction: 0.6 }), NoRoomError); // the runner tells this from a fault
});

test('running slots count against the limit: the fourth client waits where the first three did not', async () => {
  resetStagger(); resetStarts();
  let clock = 20_000_000;
  const now = () => clock;
  const wait = async (ms: number) => { clock += ms + 20_000; }; // past the ramp window each round
  const read = () => ({ availableGb: 80, load: 3, cores: 18 }); // limit 10.8: 3 + 2n <= 10.8 allows n = 0..3 running
  for (let i = 0; i < 4; i++) await claimClientStart({ timeoutMs: 0, now, wait, read, log: () => {}, loadFraction: 0.6 });
  await assert.rejects(claimClientStart({ timeoutMs: 0, now, wait, read, log: () => {}, loadFraction: 0.6 }), /4 running slot/);
});

test('watchLoad reports the highest reading, including the last one at stop', () => {
  const seq = [2, 9];
  let i = 0;
  const w = watchLoad(() => seq[Math.min(i++, seq.length - 1)], 1_000_000); // reads 2 at the start, 9 at the stop
  assert.equal(w.stop(), 9);
  let j = 0;
  const v = watchLoad(() => [9, 2][Math.min(j++, 1)], 1_000_000);
  assert.equal(v.stop(), 9); // the start reading counts too
});
