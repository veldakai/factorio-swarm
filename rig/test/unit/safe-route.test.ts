// Unit: the pure planner of a walk that keeps off nests, and the real Player.walkTo walking its way points over a fake map.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEEP_TILES, LEG_TILES, LONGEST, planRoute, SHORT_TILES } from '../../src/safe-route.ts';
import { Player } from '../../src/player.ts';

type Pos = { x: number; y: number };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const cluster = (x: number, y: number): Pos[] => [{ x, y }, { x: x + 4, y: y + 3 }, { x: x - 5, y: y + 2 }, { x: x + 2, y: y - 4 }];
/** The nearest the way from `from` through `points` comes to any of the nests. */
const nearest = (from: Pos, points: Pos[], nests: Pos[]) => {
  let best = Infinity, a = from;
  for (const b of points) {
    for (let k = 0; k <= 200; k++) for (const n of nests) best = Math.min(best, dist(n, { x: a.x + ((b.x - a.x) * k) / 200, y: a.y + ((b.y - a.y) * k) / 200 }));
    a = b;
  }
  return best;
};
const length = (from: Pos, points: Pos[]) => points.reduce((s, p, i) => s + dist(i ? points[i - 1]! : from, p), 0);
const START = { x: -290, y: 270 }, TARGET = { x: 20, y: 192 };
const LIVE = [...cluster(-200, 272), ...cluster(-230, 300)];

test('the live case: from the oil field to 20,192 the way keeps off both nests', () => {
  const r = planRoute(START, TARGET, LIVE);
  assert.equal(r.kind, 'round');
  if (r.kind !== 'round') return;
  assert.deepEqual(r.points.at(-1), TARGET);
  assert.ok(nearest(START, r.points, LIVE) >= KEEP_TILES - 1, `${nearest(START, r.points, LIVE)}`);
  assert.ok(length(START, r.points) <= LONGEST * dist(START, TARGET));
  r.points.forEach((p, i) => assert.ok(dist(i ? r.points[i - 1]! : START, p) <= LEG_TILES + 0.01));
});

test('no way round: a line of nests across the whole way', () => {
  const wall = Array.from({ length: 81 }, (_, i) => ({ x: 200, y: -1600 + i * 40 }));
  const r = planRoute({ x: 0, y: 0 }, { x: 400, y: 0 }, wall);
  assert.equal(r.kind, 'blocked');
});

test('a target near a nest: only the part outside goes round', () => {
  const nests = [{ x: 300, y: 0 }, { x: 150, y: 5 }], from = { x: 0, y: 0 }, to = { x: 290, y: 20 };
  const r = planRoute(from, to, nests);
  assert.equal(r.kind, 'round');
  if (r.kind !== 'round') return;
  assert.ok(nearest(from, r.points, [nests[1]!]) >= KEEP_TILES - 1);
  assert.deepEqual(r.points.at(-1), to);
  // With only the nest the target stands beside, there is nothing to change.
  assert.equal(planRoute(from, to, [nests[0]!]).kind, 'straight');
});

test('a short walk and a clear line go straight', () => {
  assert.equal(planRoute({ x: 0, y: 0 }, { x: SHORT_TILES, y: 0 }, [{ x: 30, y: 2 }]).kind, 'straight');
  assert.equal(planRoute({ x: 0, y: 0 }, { x: 400, y: 0 }, [{ x: 200, y: KEEP_TILES + 1 }]).kind, 'straight');
});

test('200 nest objects are planned within the time allowed', () => {
  const nests = Array.from({ length: 200 }, (_, i) => ({ x: -200 + (i % 20) * 3, y: 230 + Math.floor(i / 20) * 8 }));
  planRoute(START, TARGET, nests); // warm up
  const t = performance.now();
  planRoute(START, TARGET, nests);
  assert.ok(performance.now() - t < 100, `${performance.now() - t} ms`); // about 50 ms is the aim; this machine is shared
});

/** The real Player over a fake map with these nests; `legs` records what steer is asked for. */
function fake(nests: Pos[], stop?: number) {
  const legs: { to: Pos; round: boolean }[] = [];
  const bridge = { raw: async () => ({ ok: true, result: JSON.stringify({ nests }) }) };
  const p = new Player(bridge as never, 't') as any;
  let at = START as Pos;
  p.view = async () => ({ position: at, render_mode: 'game' });
  p.steer = async (to: Pos, _t: number, _ms: number, _d: number, round: boolean) => {
    legs.push({ to, round });
    if (legs.length === stop) return { ok: false, reason: 'stopped: alarm', interrupted: 'alarm', position: at };
    at = to;
    return { ok: true, position: to };
  };
  return { p, legs };
}

test('walkTo walks the way points in order and says that it went round', async () => {
  const route = planRoute(START, TARGET, LIVE);
  assert.equal(route.kind, 'round');
  if (route.kind !== 'round') return;
  const { p, legs } = fake(LIVE);
  const r = await p.walkTo(TARGET);
  assert.equal(r.ok, true);
  assert.match(r.note, /^went round the nest at -?\d+,-?\d+ to keep clear$/);
  assert.deepEqual(legs.map((l) => l.to), route.points);
  assert.deepEqual(legs.map((l) => l.round), route.points.map((_, i) => i === route.points.length - 1));
});

test('an alarm on the way ends the walk there', async () => {
  const { p, legs } = fake(LIVE, 2);
  const r = await p.walkTo(TARGET);
  assert.equal(r.interrupted, 'alarm');
  assert.equal(legs.length, 2);
  assert.ok(Math.abs(r.distance - dist(legs[0]!.to, TARGET)) < 1e-9);
});

test('a call that says detours and round is not a journey: fights and clear_nest steer as before', async () => {
  const { p, legs } = fake(LIVE);
  await p.walkTo(TARGET, 1, 6000, 4, false);
  assert.deepEqual(legs, [{ to: TARGET, round: false }]);
});
