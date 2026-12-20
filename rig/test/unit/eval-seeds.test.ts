// Seed screening results: score, validity, the dev and held-out split, and the held-out guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TRAITS, chooseSets, isValid, requireNotHeldOut, scoreOf, seedSetOf, traitsOf, type ScreenRow, type SeedSets } from '../../src/eval/seeds.ts';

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

// A screened row with the given traits' raw measurements.
const full = (seed: number, score: number, o: { tree?: number | null; coal?: number; enemy?: number | null; water?: number | null } = {}): ScreenRow => {
  const r = { seed, spawn: { x: 0, y: 0 }, iron: score / 6, copper: score / 6, coal: o.coal ?? score / 6, stone: score / 6, water: o.water === undefined ? 50 : o.water, tree: o.tree === undefined ? 20 : o.tree, cliffs: 0, enemy: o.enemy === undefined ? 300 : o.enemy };
  return { ...r, score, valid: isValid(r) };
};
const pool = (): ScreenRow[] => {
  const rows = Array.from({ length: 40 }, (_, i) => full(100 + i, 100 + i * 5));
  rows[3] = full(103, 115, { tree: null }); rows[4] = full(104, 120, { tree: 60 });
  rows[10] = full(110, 150, { coal: 90 }); rows[30] = full(130, 250, { coal: 100 });
  rows[12] = full(112, 160, { enemy: 120 }); rows[33] = full(133, 265, { enemy: 140 });
  rows[14] = full(114, 170, { water: 20 }); rows[36] = full(136, 280, { water: 10 });
  rows[20] = full(120, 200, { water: 200 }); rows[38] = full(138, 290, { water: null });
  return rows;
};

test('traits come from the measurements, with the boundary values', () => {
  assert.deepEqual(traitsOf({ coal: 80, water: 30, tree: 40, enemy: 150 }), ['enemy-near', 'water-near']);
  assert.deepEqual(traitsOf({ coal: 81, water: 31, tree: 41, enemy: 151 }), ['no-trees', 'far-coal']);
  assert.deepEqual(traitsOf({ coal: 10, water: 150, tree: null, enemy: null }), ['no-trees']);
  assert.deepEqual(traitsOf({ coal: 10, water: null, tree: 5 }), ['water-far']);
  assert.deepEqual(traitsOf({ coal: 10, water: 151, tree: 5, enemy: undefined }), ['water-far']);
});

test('two sets of 8: disjoint, each with easy, typical and hard and every trait, and the reasons are written', () => {
  const { dev, heldout, missing } = chooseSets(pool());
  assert.deepEqual(missing, []);
  const all = [...dev, ...heldout].map((c) => c.seed);
  assert.equal(new Set(all).size, 16);
  for (const set of [dev, heldout]) {
    assert.equal(set.length, 8);
    for (const c of ['easy', 'typical', 'hard']) assert.ok(set.some((x) => x.class === c), c);
    for (const t of TRAITS) assert.ok(set.some((x) => x.traits?.includes(t)), t);
    assert.ok(set.every((x) => x.why && x.why.includes(x.class)));
  }
});

test('kept seeds stay in their own set; old held-out seeds never move to dev', () => {
  const keep = { dev: [100, 105, 120, 139], heldout: [101, 106, 121, 138] };
  const { dev, heldout } = chooseSets(pool(), keep);
  for (const s of keep.dev) assert.ok(dev.some((c) => c.seed === s && /kept/.test(c.why!)));
  for (const s of keep.heldout) assert.ok(heldout.some((c) => c.seed === s));
  assert.ok(!dev.some((c) => keep.heldout.includes(c.seed)));
});

test('a trait no screened seed has is reported, not an error; one with too few seeds is an error', () => {
  const rows = pool().map((r) => (r.water !== null && r.water > 150 ? full(r.seed, r.score) : r.water === null ? full(r.seed, r.score) : r));
  assert.deepEqual(chooseSets(rows).missing, ['water-far']);
  const one = pool().filter((r) => r.seed !== 133); // a single enemy-near start left: one set cannot have it
  assert.throws(() => chooseSets(one), /enemy base within 150/);
});

test('fewer than 16 valid seeds is an error that says what to do', () => {
  assert.throws(() => chooseSets(Array.from({ length: 15 }, (_, i) => row(i, 10 + i))), /need 16/);
  assert.throws(() => chooseSets(pool().slice(0, 15)), /need 16/);
});

test('the same input gives the same sets', () => assert.deepEqual(chooseSets(pool()), chooseSets(pool())));

test('a held-out seed is refused outside a gate, dev and ad hoc seeds are not', () => {
  const sets: SeedSets = { version: 1, screenedFrom: 1, screenedCount: 20, at: '', dev: [{ seed: 1, class: 'easy', score: 1 }], heldout: [{ seed: 2, class: 'easy', score: 1 }] };
  assert.throws(() => requireNotHeldOut(2, false, sets), /held out: only swarm eval gate/);
  assert.doesNotThrow(() => requireNotHeldOut(2, true, sets));
  assert.doesNotThrow(() => requireNotHeldOut(1, false, sets));
  assert.doesNotThrow(() => requireNotHeldOut(3, false, sets));
  assert.deepEqual([1, 2, 3].map((s) => seedSetOf(s, sets)), ['dev', 'heldout', 'adhoc']);
});
