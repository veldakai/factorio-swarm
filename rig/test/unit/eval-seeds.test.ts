// Seed screening results: score, validity, the dev and held-out split, and the held-out guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseSets, isValid, requireNotHeldOut, scoreOf, seedSetOf, type ScreenRow, type SeedSets } from '../../src/eval/seeds.ts';

const row = (seed: number, d: number, valid = true): ScreenRow => {
  const r = { seed, spawn: { x: 0, y: 0 }, iron: d, copper: d, coal: d, stone: valid ? d : 400, water: d, tree: null, cliffs: 0 };
  return { ...r, score: scoreOf(r), valid: isValid(r) };
};

test('a missing tree or water counts as the measured radius; a resource beyond 150 is invalid', () => {
  assert.equal(scoreOf({ iron: 10, copper: 20, coal: 30, stone: 40, water: null, tree: null }), 100 + 160 + 160);
  assert.equal(isValid({ iron: 150, copper: 1, coal: 1, stone: 1 }), true);
  assert.equal(isValid({ iron: 151, copper: 1, coal: 1, stone: 1 }), false);
  assert.equal(isValid({ iron: null, copper: 1, coal: 1, stone: 1 }), false);
});

test('twenty screened seeds give two disjoint sets of 4 with one easy, two typical, one hard each', () => {
  const rows = Array.from({ length: 20 }, (_, i) => row(100 + i, 10 + i * 5)).concat([row(999, 5, false)]);
  const { dev, heldout } = chooseSets(rows);
  for (const s of [dev, heldout]) assert.deepEqual(s.map((c) => c.class).sort(), ['easy', 'hard', 'typical', 'typical']);
  const all = [...dev, ...heldout].map((c) => c.seed);
  assert.equal(new Set(all).size, 8);
  assert.ok(!all.includes(999), 'invalid seeds are never chosen');
  assert.equal(dev.find((c) => c.class === 'easy')!.seed, 100);
  assert.equal(dev.find((c) => c.class === 'hard')!.seed, 119);
  assert.ok(Math.max(...heldout.filter((c) => c.class === 'easy').map((c) => c.score)) < Math.min(...dev.filter((c) => c.class === 'typical').map((c) => c.score)));
});

test('fewer than 8 valid seeds is an error that says what to do', () => {
  assert.throws(() => chooseSets(Array.from({ length: 7 }, (_, i) => row(i, 10 + i))), /need 8/);
  assert.doesNotThrow(() => chooseSets(Array.from({ length: 8 }, (_, i) => row(i, 10 + i))));
});

test('a held-out seed is refused outside a gate, dev and ad hoc seeds are not', () => {
  const sets: SeedSets = { version: 1, screenedFrom: 1, screenedCount: 20, at: '', dev: [{ seed: 1, class: 'easy', score: 1 }], heldout: [{ seed: 2, class: 'easy', score: 1 }] };
  assert.throws(() => requireNotHeldOut(2, false, sets), /held out: only swarm eval gate/);
  assert.doesNotThrow(() => requireNotHeldOut(2, true, sets));
  assert.doesNotThrow(() => requireNotHeldOut(1, false, sets));
  assert.doesNotThrow(() => requireNotHeldOut(3, false, sets));
  assert.deepEqual([1, 2, 3].map((s) => seedSetOf(s, sets)), ['dev', 'heldout', 'adhoc']);
});
