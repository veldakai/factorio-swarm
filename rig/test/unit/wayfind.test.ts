// Unit: the long way round over a fake map: the pocket by the power plant, a long lake shore, a closed ring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLOCK, describeRing, findSafeWay, findWay, type ReadBlock } from '../../src/wayfind.ts';

type Rect = [number, number, number, number]; // x0, y0, x1, y1 in tiles, inclusive
const inside = (x: number, y: number, [a, b, c, d]: Rect) => x >= a && x <= c && y >= b && y <= d;
const map = (solid: Rect[], unknown: (x: number, y: number) => boolean = () => false): ReadBlock => async (bx, by) => {
  let s = '';
  for (let y = by * BLOCK; y < (by + 1) * BLOCK; y++) for (let x = bx * BLOCK; x < (bx + 1) * BLOCK; x++) {
    s += unknown(x, y) ? '?' : solid.some((r) => inside(x, y, r)) ? '1' : '0';
  }
  return s;
};

/** Every straight piece of the way, sampled: none crosses a blocked tile. */
const dry = (from: { x: number; y: number }, points: { x: number; y: number }[], solid: Rect[]) => {
  let a = from;
  for (const b of points) {
    for (let t = 0; t <= 1; t += 0.01) {
      const x = Math.floor(a.x + (b.x - a.x) * t), y = Math.floor(a.y + (b.y - a.y) * t);
      assert.ok(!solid.some((r) => inside(x, y, r)), `way crosses ${x},${y}`);
    }
    a = b;
  }
};

// The pocket of the live game: a lake west, the power plant a closed row to the south and on the north side a shore,
// open only east of x 6.
const lake: Rect = [-200, -140, -21, -57], plant: Rect = [-20, -69, 6, -57], north: Rect = [-20, -100, 6, -90];
const pocket = [lake, plant, north];
const me = { x: -22 + 2, y: -70.5 };

test('a pocket opening away from the target: the way first leads east, then round', async () => {
  const way = await findWay(map(pocket), me, { x: -60, y: 40 }, 1);
  assert.ok(way.ok, JSON.stringify(way));
  assert.ok(way.points.some((p) => p.x > 6), 'leaves by the east opening');
  dry(me, way.points, pocket);
  const end = way.points.at(-1)!;
  assert.ok(Math.hypot(end.x + 60, end.y - 40) <= 1.5, JSON.stringify(end));
  let a = me;
  for (const p of way.points) { assert.ok(Math.hypot(p.x - a.x, p.y - a.y) <= 32.5); a = p; }
});

test('a long lake shore is followed to its end, and a target far off is reached in one search', async () => {
  const shore: Rect[] = [[-40, -200, -30, 150]];
  const way = await findWay(map(shore), { x: 0.5, y: 0.5 }, { x: -293, y: 100 }, 1);
  assert.ok(way.ok);
  assert.ok(way.points.some((p) => p.y > 150 || p.y < -200));
  dry({ x: 0.5, y: 0.5 }, way.points, shore);
});

test('a target beyond one search is approached in a stage towards it, over uncharted land too', async () => {
  const way = await findWay(map([], (x) => x < -100), { x: 0.5, y: 0.5 }, { x: -2000, y: 0 }, 1);
  assert.ok(way.ok);
  assert.ok(way.points.at(-1)!.x < -400, JSON.stringify(way.points.at(-1)));
});

test('a really closed ring is told apart, with what closes it, nearest first', async () => {
  const ring: Rect[] = [[-6, -6, -5, 6], [-4, -6, 10, -5], [-4, 5, 10, 6], [9, -4, 10, 4]];
  const way = await findWay(map(ring), { x: 0.5, y: 0.5 }, { x: 60, y: 0 }, 1);
  assert.ok(!way.ok && way.closed && way.ring.length > 20, JSON.stringify(way).slice(0, 200));
  const names = way.ring.map((t) => (t.x < -4 ? 'water' : 'pipe'));
  assert.match(describeRing({ x: 0.5, y: 0.5 }, way.ring, names), /^(pipe from -?\d+,-?\d+ to -?\d+,-?\d+; water on the west|water on the west; pipe from .*)$/);
});

test('a target walled in is not a walled-in start', async () => {
  const cage: Rect[] = [[58, -3, 63, -2], [58, 2, 63, 3], [58, -1, 59, 1], [62, -1, 63, 1]];
  const way = await findWay(map(cage), { x: 0.5, y: 0.5 }, { x: 60.5, y: 0.5 }, 0.5);
  assert.ok(!way.ok && !way.closed);
});

test('a start touching a wall, inside its tile, does not leave through the wall', async () => {
  const wall: Rect[] = [[-4, -30, -4, 30]];
  const way = await findWay(map(wall), { x: -3.008, y: 0 }, { x: -60, y: 0 }, 1);
  assert.ok(way.ok);
  dry({ x: -2.5, y: 0.5 }, way.points, wall);
});

test('a gap one tile wide, as underground pipes leave, is a way through', async () => {
  const wall: Rect[] = [[20, -300, 20, -1], [20, 1, 20, 300]];
  const way = await findWay(map(wall), { x: 0.5, y: 0.5 }, { x: 40, y: 0.5 }, 1);
  assert.ok(way.ok);
  dry({ x: 0.5, y: 0.5 }, way.points, wall);
});

/** The nearest the way's straight pieces come to `at`. */
const closest = (from: { x: number; y: number }, points: { x: number; y: number }[], at: { x: number; y: number }) => {
  let best = Infinity, a = from;
  for (const b of points) {
    for (let t = 0; t <= 1; t += 0.01) best = Math.min(best, Math.hypot(a.x + (b.x - a.x) * t - at.x, a.y + (b.y - a.y) * t - at.y));
    a = b;
  }
  return best;
};

test('way points keep 45 tiles from a nest, 25 when there is no other way, which is said', async () => {
  const from = { x: 0.5, y: 0.5 }, to = { x: 200.5, y: 0.5 }, nest = { x: 100, y: 0 };
  const way = await findSafeWay(map([]), from, to, 1, [nest]);
  assert.ok(way.ok && way.keeps === undefined);
  assert.ok(closest(from, way.points, nest) >= 44, String(closest(from, way.points, nest)));
  // a corridor 30 tiles to either side of the nest, so only 25 tiles can be kept
  const corridor: Rect[] = [[-300, -300, 300, -31], [-300, 31, 300, 300]];
  const close = await findSafeWay(map(corridor), from, to, 1, [nest]);
  assert.ok(close.ok && close.keeps === 25);
  assert.ok(closest(from, close.points, nest) >= 24, String(closest(from, close.points, nest)));
  const none = await findSafeWay(map([[-300, -300, 300, -11], [-300, 11, 300, 300]]), from, to, 1, [nest]);
  assert.ok(!none.ok && none.foes);
});

test('a target inside a nest circle is reached, from the side where the circle is entered last', async () => {
  const from = { x: 0.5, y: 0.5 }, to = { x: 120.5, y: 0.5 }, nest = { x: 120, y: 0 }, other = { x: 60, y: 0 };
  const way = await findSafeWay(map([]), from, to, 1, [nest, other]);
  assert.ok(way.ok);
  assert.ok(Math.hypot(way.points.at(-1)!.x - to.x, way.points.at(-1)!.y - to.y) <= 1.5);
  assert.ok(closest(from, way.points, other) >= 44);
});
