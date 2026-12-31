// Unit: the pure planner of a walk that keeps off nests, and the real Player.walkTo walking its way points over a fake map.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEEP_TILES, LEG_TILES, LONGEST, planRoute, SHORT_TILES } from '../../src/safe-route.ts';
import { Player } from '../../src/player.ts';
import { Cancelled } from '../../src/cancel.ts';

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
  assert.ok(performance.now() - t < 500, `${performance.now() - t} ms`); // about 50 ms is the aim; very loose, as this machine is shared
});

/** The real Player over a fake map with these nests; `legs` records what steer is asked for. */
function fake(nests: Pos[], stop?: number, start: Pos = START) {
  const legs: { to: Pos; round: boolean; ms: number }[] = [];
  const bridge = { raw: async () => ({ ok: true, result: JSON.stringify({ nests }) }) };
  const p = new Player(bridge as never, 't') as any;
  let at = start;
  p.view = async () => ({ position: at, render_mode: 'game' });
  p.steer = async (to: Pos, _t: number, _ms: number, _d: number, round: boolean) => {
    legs.push({ to, round, ms: _ms });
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
  assert.deepEqual(legs, [{ to: TARGET, round: false, ms: 6000 }]);
});

for (const [name, nest] of [['ahead of the start', { x: 30, y: 0 }], ['before the target', { x: 270, y: 0 }]] as const) {
  test(`a nest ${name}, its circle holding that end, is gone round at the side`, () => {
    const from = { x: 0, y: 0 }, to = { x: 300, y: 0 };
    const r = planRoute(from, to, [nest]);
    assert.equal(r.kind, 'round');
    if (r.kind !== 'round') return;
    assert.deepEqual(r.points.at(-1), to);
    // The end itself is 30 tiles from the nest: no nearer than 5 tiles less.
    assert.ok(nearest(from, r.points, [nest]) >= 24, `${nearest(from, r.points, [nest])}`);
  });
}

test('a client without an agent goes between nests that leave no way 60 tiles off, and says how near', async () => {
  const from = { x: 0, y: 0 }, to = { x: 200, y: 0 }, nests = Array.from({ length: 41 }, (_, i) => ({ x: 100, y: (i - 20) * 105, worm: false }));
  const { p, legs } = fake(nests, undefined, from);
  const r = await p.walkTo(to);
  assert.equal(r.ok, true);
  assert.match(r.note, /^the way passes a nest at 100,-?\d+ \(\d+ tiles off\): no way farther off was found$/);
  assert.ok(nearest(from, legs.map((l) => l.to), nests) >= KEEP_TILES - 1);
});

test('a detour that does not fit into 15 s: the walk goes straight and names the nest', async () => {
  const from = { x: 0, y: 0 }, to = { x: 120, y: 0 }, nests = [{ x: 60, y: 0 }];
  const tight = fake(nests, undefined, from);
  const r = await tight.p.walkTo(to, 0.5, 15000);
  assert.equal(r.ok, true);
  assert.equal(r.note, 'the way passes a nest at 60,0: no time to go round');
  assert.deepEqual(tight.legs, [{ to, round: true, ms: 15000 }]);
  const roomy = fake(nests, undefined, from);
  assert.match((await roomy.p.walkTo(to, 0.5, 45000)).note, /^went round/);
});

test('a way point fails and the known map has no way: the plain walk follows', async () => {
  const { p, legs } = fake(LIVE);
  const steer = p.steer;
  let asked = false; // every leg fails until the known map is asked
  p.steer = async (...a: unknown[]) => {
    const r = await steer(...a);
    return asked ? r : { ok: false, reason: 'stuck', position: r.position };
  };
  p.walkRound = async () => { asked = true; return { ok: false, reason: 'no way', position: START, distance: 1 }; };
  const r = await p.walkTo(TARGET);
  assert.equal(r.ok, true);
  assert.match(r.note, /^found no way round, walked the plain way: the way passes a nest at -?\d+,-?\d+$/);
  assert.ok(legs.length >= 2);
  assert.deepEqual(legs.at(-1)!.to, TARGET);
  assert.ok(legs.at(-1)!.ms > 0);
});

test('a stop while the known map is searched ends the walk as interrupted', async () => {
  const { p, legs } = fake(LIVE);
  p.steer = async () => ({ ok: false, reason: 'stuck', position: START });
  p.walkRound = async () => { throw new Cancelled('alarm'); };
  p.standing = async (at: Pos) => at;
  const r = await p.walkTo(TARGET);
  assert.equal(r.interrupted, 'alarm');
  assert.equal(legs.length, 0);
});
