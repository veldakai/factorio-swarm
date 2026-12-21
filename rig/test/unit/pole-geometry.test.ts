// Pole geometry: where one more pole goes so that a machine is powered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { covers, suggestPole, boxGap, type PoleKind, type StandingPole } from '../../src/pole-geometry.ts';
import type { Box, Pos } from '../../src/senses.ts';

const small: PoleKind = { name: 'small-electric-pole', supply: 2.5, wire: 7.5 };
const pole = (x: number, y: number, k: PoleKind = small): StandingPole => ({ ...k, position: { x, y } });
const tile = (x: number, y: number): Box => ({ left_top: { x: x - 0.5, y: y - 0.5 }, right_bottom: { x: x + 0.5, y: y + 0.5 } });
const allFree = async (s: Pos[]) => s.map(() => true);

test('a spot is within wire reach of the pole and its supply square covers the machine', async () => {
  const box = tile(10.5, 0.5), p = pole(4.5, 0.5); // 6 tiles away: no pole covers it
  assert.equal(covers(p, box), false);
  const r = await suggestPole({ box, poles: [p], kind: small, free: allFree });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.ok(Math.hypot(r.spot.x - 4.5, r.spot.y - 0.5) <= 7.5);
  assert.ok(covers({ position: r.spot, supply: 2.5 }, box));
  assert.equal(r.from, p);
});

test('a machine only touching the supply square is not covered (the boundary)', () => {
  assert.equal(covers(pole(0.5, 0.5), tile(3.5, 0.5)), false); // its edge is exactly 2.5 tiles from the pole
  assert.equal(covers(pole(0.5, 0.5), tile(2.5, 0.5)), true);
});

test('tiles the probe refuses are skipped; the next free one is taken', async () => {
  const box = tile(10.5, 0.5), p = pole(4.5, 0.5);
  const first = await suggestPole({ box, poles: [p], kind: small, free: allFree });
  assert.ok(first.ok);
  const refused = new Set<string>();
  const r = await suggestPole({ box, poles: [p], kind: small, free: async (s) => s.map((t) => { if (!refused.size) { refused.add(`${t.x},${t.y}`); return false; } return true; }) });
  assert.ok(r.ok && first.ok);
  if (r.ok && first.ok) assert.notDeepEqual(r.spot, first.spot);
});

test('a spot that is not on screen is not suggested', async () => {
  const box = tile(10.5, 0.5), p = pole(4.5, 0.5);
  const screen: Box = { left_top: { x: -20, y: -20 }, right_bottom: { x: 6, y: 20 } }; // the machine itself is off screen
  const r = await suggestPole({ box, poles: [p], kind: small, free: allFree, within: screen });
  assert.equal(r.ok, false);
});

test('none possible: the pole is too far to chain from, or nothing is free', async () => {
  const box = tile(30.5, 0.5);
  const far = await suggestPole({ box, poles: [pole(4.5, 0.5)], kind: small, free: allFree });
  assert.deepEqual([far.ok, !far.ok && far.reason, !far.ok && far.nearest?.position], [false, 'no spot', { x: 4.5, y: 0.5 }]);
  const none = await suggestPole({ box: tile(10.5, 0.5), poles: [pole(4.5, 0.5)], kind: small, free: async (s) => s.map(() => false) });
  assert.equal(none.ok, false);
  const nopole = await suggestPole({ box, poles: [], kind: small, free: allFree });
  assert.deepEqual(nopole, { ok: false, reason: 'no pole' });
});

test('several poles: the nearest one that can reach is used', async () => {
  const box = tile(10.5, 0.5);
  const near = pole(5.5, 0.5), farther = pole(3.5, 3.5);
  const r = await suggestPole({ box, poles: [farther, near], kind: small, free: allFree });
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.from, near);
  // the nearest pole cannot reach any tile (its wire is short): the next one is used
  const r2 = await suggestPole({ box, poles: [farther, { ...near, wire: 2 }], kind: small, free: allFree });
  assert.ok(r2.ok);
  if (r2.ok) assert.equal(r2.from, farther);
  assert.ok(boxGap(near.position, box) < boxGap(farther.position, box));
});

test('a medium pole reaches the shorter of the two wires', async () => {
  const medium: PoleKind = { name: 'medium-electric-pole', supply: 3.5, wire: 9 };
  const r = await suggestPole({ box: tile(9.5, 0.5), poles: [pole(0.5, 0.5, medium)], kind: small, free: allFree });
  assert.ok(r.ok);
  if (r.ok) assert.ok(Math.hypot(r.spot.x - 0.5, r.spot.y - 0.5) <= 7.5);
  const out = await suggestPole({ box: tile(10.5, 0.5), poles: [pole(0.5, 0.5, medium)], kind: small, free: allFree }); // 8 tiles: the medium pole's 9 would do, the small pole's 7.5 does not
  assert.equal(out.ok, false);
});
