// Unit: the choice of pump spots to offer (nearest first, a standing tile each, no touching neighbours) and the standing tiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseSpots, clipBox, standCandidates, SPOT_GAP, SHORE_SPOTS } from '../../src/shore.ts';
import type { ShoreSpot } from '../../src/build.ts';

const spot = (x: number, y: number, direction: ShoreSpot['direction'] = 'south'): ShoreSpot => ({ position: { x, y }, direction });
const yes = () => true;

test('stand tiles lie inland, away from the water the pump faces, nearest first', () => {
  assert.deepEqual(standCandidates(spot(10.5, 20.5, 'south')), [{ x: 10.5, y: 18.5 }, { x: 10.5, y: 17.5 }, { x: 10.5, y: 16.5 }]);
  assert.deepEqual(standCandidates(spot(10.5, 20.5, 'east'))[0], { x: 8.5, y: 20.5 });
  assert.deepEqual(standCandidates(spot(10.5, 20.5, 'north'))[0], { x: 10.5, y: 22.5 });
});

test('spots come nearest first with their facing, stand tile and distance', () => {
  const r = chooseSpots([spot(40.5, 0.5), spot(5.5, 0.5, 'west'), spot(20.5, 0.5)], yes, { x: 0, y: 0 });
  assert.deepEqual(r.map((s) => s.position.x), [5.5, 20.5, 40.5]);
  assert.equal(r[0].direction, 'west');
  assert.deepEqual(r[0].stand, { x: 7.5, y: 0.5 });
  assert.equal(r[0].distance, 5.5);
});

test('a spot with no free standing tile is left out; the next free candidate is used', () => {
  const blocked = new Set(['10.5,18.5']);
  const r = chooseSpots([spot(10.5, 20.5), spot(30.5, 20.5)], (p) => !blocked.has(p.x + ',' + p.y) && p.x !== 30.5, { x: 10, y: 20 });
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].stand, { x: 10.5, y: 17.5 });
});

test('neighbours closer than SPOT_GAP are one choice; exactly SPOT_GAP apart are two', () => {
  const r = chooseSpots([spot(0.5, 0.5), spot(0.5 + SPOT_GAP - 1, 0.5), spot(0.5 + SPOT_GAP, 0.5)], yes, { x: 0, y: 0 });
  assert.deepEqual(r.map((s) => s.position.x), [0.5, 0.5 + SPOT_GAP]);
});

test('at most SHORE_SPOTS (or the limit) come back; nothing in, nothing out', () => {
  const many = Array.from({ length: 30 }, (_, i) => spot(0.5 + i * SPOT_GAP, 0.5));
  assert.equal(chooseSpots(many, yes, { x: 0, y: 0 }).length, SHORE_SPOTS);
  assert.equal(chooseSpots(many, yes, { x: 0, y: 0 }, 2).length, 2);
  assert.deepEqual(chooseSpots([], yes, { x: 0, y: 0 }), []);
});

test('clipBox: the read box never reaches beyond what the gesture showed', () => {
  const B = (a: number, b: number, c: number, d: number) => ({ left_top: { x: a, y: b }, right_bottom: { x: c, y: d } });
  assert.deepEqual(clipBox(B(-40, -40, 40, 40), B(-30, -20, 50, 20)), B(-30, -20, 40, 20)); // 80 box, smaller view
  assert.deepEqual(clipBox(B(0, 0, 10, 10), B(-5, -5, 20, 20)), B(0, 0, 10, 10)); // inside: unchanged
  assert.equal(clipBox(B(0, 0, 10, 10), B(10, 0, 20, 10)), null); // only touches: nothing shown
  assert.equal(clipBox(B(0, 0, 10, 10), B(50, 50, 60, 60)), null);
});
