// Unit: the shape of slanted things (cliffs): the box test, the walk planned past them, and a start the map calls blocked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bounds, boxesNear, gapTo, hits } from '../../src/boxes.ts';
import { enclosedBy, planPath, planWays } from '../../src/player.ts';

const P = (x: number, y: number) => ({ x, y });
// Two cliffs as the game gives them on 2.1.28, the cliff at 0,0: 'west-to-north' and 'none-to-south'.
const WEST_NORTH = [-2.31, -2.87, -0.19, 1.37, 0.125], NONE_SOUTH = [0.14, -0.77, 0.85, 2.77, 0.125];

test('an upright box: touching is not overlapping', () => {
  const b = [0, 0, 2, 1];
  assert.equal(hits(b, P(2.2, 0.5), 0.2), false);
  assert.equal(hits(b, P(2.19, 0.5), 0.2), true);
  assert.deepEqual(bounds(b), b);
  assert.equal(gapTo(b, P(5, 5)), 5);
  assert.equal(gapTo(b, P(1, 0.5)), 0);
});

test('a slanted box is hit where it lies, not where its upright box is', () => {
  // the middle is -1.25,-0.75; its long side (4.24) runs from the north east to the south west
  assert.equal(hits(WEST_NORTH, P(0.1, -2.1), 0.2), true, 'its north east end, outside the upright box');
  assert.equal(hits(WEST_NORTH, P(-2.6, 0.6), 0.2), true, 'its south west end');
  assert.equal(hits(WEST_NORTH, P(-2.3, -2.6), 0.2), false, 'the upright box has a corner here, the cliff has not');
  assert.equal(hits(WEST_NORTH, P(-0.2, 1.2), 0.2), false);
  const [x0, y0, x1, y1] = bounds(WEST_NORTH);
  for (const [got, want] of [[x0, -3.5], [y0, -3], [x1, 1], [y1, 1.5]] as const) assert.ok(Math.abs(got - want) < 0.01, `${got} for ${want}`);
  assert.ok(Math.abs(gapTo(WEST_NORTH, P(-1.25 + 3, -0.75 + 3)) - (3 * Math.SQRT2 - 1.06)) < 0.01);
  assert.equal(gapTo(WEST_NORTH, P(-1.25, -0.75)), 0);
});

test('a quarter turn swaps the sides', () => {
  const b = [-2, -0.5, 2, 0.5, 0.25];
  assert.equal(hits(b, P(0, 2.1), 0.2), true);
  assert.equal(hits(b, P(1.5, 0), 0.2), false);
  assert.equal(boxesNear([b], P(0, 3), 1.1).length, 1);
  assert.equal(boxesNear([b], P(3, 0), 1.1).length, 0);
});

test('a character on open ground inside the upright box of a cliff is not enclosed and walks off', () => {
  const at = P(-2.3, -2.6), obs = { boxes: [WEST_NORTH], water: [], names: ['cliff'] };
  assert.equal(enclosedBy(at, obs), null);
  assert.ok(planWays(at, P(-12, -8), 0.5, obs, P(-7, -5), 20));
});

test('a path past a wall of slanted cliffs never touches one', () => {
  const boxes = [-3, -2, -1, 0, 1, 2, 3].map((k) => { const [a, b, c, d] = NONE_SOUTH; return [a! + 2 * k, b! - 2 * k, c! + 2 * k, d! - 2 * k, 0.125]; });
  const from = P(-3, -3), to = P(4, 4), path = planPath(from, to, 0.5, { boxes, water: [] }, P(0, 0), 20)!;
  assert.ok(path);
  let at = from;
  for (const w of path) {
    for (let t = 0; t <= 1; t += 0.02) for (const b of boxes) assert.equal(hits(b, P(at.x + (w.x - at.x) * t, at.y + (w.y - at.y) * t), 0.2), false, `touches at ${at.x},${at.y} to ${w.x},${w.y}`);
    at = w;
  }
  assert.ok(path.length > 1, 'round the end, not straight through');
});

test('a start the map calls blocked leaves by the free spot nearest to it', () => {
  const block = { boxes: [[-1, -1, 1, 1]], water: [] as number[][], names: ['cliff'] };
  const path = planWays(P(0.6, 0), P(12, 0), 0.5, block, P(6, 0), 18);
  assert.ok(path, 'no way from inside');
  assert.ok(path[0]!.x > 0.6 && Math.abs(path[0]!.y) < 0.7, JSON.stringify(path));
  assert.equal(enclosedBy(P(0.6, 0), block), null);
});

test('a blocked start inside a closed ring is still enclosed', () => {
  const ring = { boxes: [[-2, -2, -1, 2], [1, -2, 2, 2], [-2, -2, 2, -1], [-2, 1, 2, 2]], water: [] as number[][], names: ['cliff', 'cliff', 'cliff', 'cliff'] };
  assert.deepEqual(enclosedBy(P(0.9, 0), ring), ['cliff']);
});
