// Two burner drills on coal that feed each other are the coal supply: one of them is emptied, never both, and no fuel round visits them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../src/memory.ts';
import { coalChests, coalPairs, estimateFuel, takeCoalFromChests, type Burn } from '../../src/routines/refuel.ts';

const A = { x: -27, y: 77 }, B = { x: -25, y: 77 };
const drill = (at: { x: number; y: number }, to: { x: number; y: number }, coal: number) => ({ name: 'burner-mining-drill', type: 'mining-drill', position: at, status: 'working', fuel: coal ? [{ name: 'coal', count: coal }] : [], mining_target: { name: 'coal', position: at }, drop_target: { name: 'burner-mining-drill', position: to } });
const mem = (a: number, b: number) => { const m = new Memory(); m.remember('at', 'a', drill(A, B, a), { tick: 0, wall: 0 }); m.remember('at', 'b', drill(B, A, b), { tick: 0, wall: 0 }); return m; };
const now = { tick: 0, wall: 0 };

test('a pair is known by its drop targets, and refills with time up to a stack', () => {
  assert.deepEqual(coalPairs(mem(20, 0), now).map((p) => p.holds), [20, 0]);
  assert.deepEqual(coalPairs(mem(20, 0), { tick: 60 * 60, wall: 0 }).map((p) => p.holds), [32, 12]);
  assert.deepEqual(coalPairs(mem(50, 45), { tick: 60 * 600, wall: 0 }).map((p) => p.holds), [50, 50]);
  assert.equal(coalPairs(mem(0, 0), now).length, 0); // stopped for good: it needs fuel by hand
  const one = new Memory(); one.remember('at', 'a', drill(A, { x: 0, y: 0 }, 20), now);
  assert.equal(coalPairs(one, now).length, 0);
});

test('a drill whose partner is empty is no source: taking its coal would stop the pair', () => {
  assert.equal(coalChests(mem(40, 0), now, A).length, 0);
  assert.equal(coalChests(mem(40, 10), now, A).length, 2);
});

test('one drill of the pair is taken from, a few coal stay in it, the other is left alone', async () => {
  let bag = 0; const took: number[] = []; let left = 0;
  const hands = { carried: async () => bag, position: async () => A, walkTo: async () => ({ ok: true }), changed: () => {}, look: async () => {}, putBack: async (_e: unknown, _i: string, n: number) => { left += n; bag -= n; return { ok: true }; }, putStacks: async () => { throw new Error('no stacks into a drill'); },
    takeFrom: async (e: { position: { x: number } }) => { took.push(e.position.x); bag += 40; return { ok: true, taken: { coal: 40 } }; } };
  const r = await takeCoalFromChests(hands as any, mem(40, 40), { now, need: 100, left: () => 60_000 });
  assert.deepEqual(took, [A.x]);
  assert.equal(left, 5); // a teammate may empty the partner next: this one still runs
  assert.equal(r.carried, 35);
});

test('the fuel upkeep does not visit a pair, and visits a drill that no partner feeds', () => {
  const burn: Burn = { watts: () => 150_000, joules: () => 4e6 };
  assert.equal(estimateFuel(mem(4, 4), now, burn).length, 0);
  assert.equal(estimateFuel(mem(0, 0), now, burn).length, 2);
});
