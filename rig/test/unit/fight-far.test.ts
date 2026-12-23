// Unit: a fight asked for far away walks there round the nests (safe-route.ts) before its own approach, on time of its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Combat } from '../../src/combat.ts';
import { APPROACH_MS, APPROACH_TILES, fight, type FightHands } from '../../src/routines/fight.ts';
import { noteWorms } from '../../src/refuge.ts';
import { KEEP_TILES, planRoute } from '../../src/safe-route.ts';
import type { Pos } from '../../src/senses.ts';

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

/** A body that moves `step` tiles per read. A journey (no detours, no round) follows the route round `nest` until it is let go. */
function world(target: Pos, o: { nest?: Pos; step?: number; tickMs?: number; worms?: (Pos & { name: string })[]; say?: string; health?: (at: Pos) => number; enemies?: (at: Pos) => Combat['enemies'] } = {}) {
  const step = o.step ?? 5;
  const w = { at: { x: 0, y: 0 }, t: 0, walks: [] as { journey: boolean; from: Pos; end?: Pos }[], path: [] as Pos[] };
  let points: Pos[] = [], release: (() => void) | undefined, arrive: (() => void) | undefined;
  const bridge = {} as never;
  if (o.worms) noteWorms(bridge, o.worms);
  const hands: FightHands = {
    bridge, name: 'x',
    key: async () => {}, tap: async () => {}, closeMap: async () => {}, closeGui: async () => {}, wheel: async () => {},
    releaseAll: async () => { release?.(); release = undefined; },
    walkTo: async (to, tolerance, _ms, detours, round) => {
      const walk = { journey: detours === undefined && round === undefined, from: { ...w.at } } as (typeof w.walks)[number];
      w.walks.push(walk);
      if (!walk.journey) { w.at = { ...to }; return { ok: true }; }
      const route = planRoute(w.at, to, o.nest ? [o.nest] : []);
      points = route.kind === 'round' ? [...route.points] : [to];
      const arrived = await new Promise<boolean>((r) => { release = () => r(false); arrive = () => r(true); });
      points = [];
      walk.end = { ...w.at };
      return arrived ? { ok: true, position: w.at, note: o.say } : { ok: false, position: w.at, reason: `stopped; ${o.say}`, interrupted: 'takeover' };
    },
    view: async () => ({ position: w.at, zoom: 1, density: 1, render_mode: 'game' }),
    toScreen: (p) => ({ x: p.x, y: p.y }),
    moveMouse: async () => {},
  };
  const read = async (): Promise<Combat> => {
    if (points.length) {
      w.t += o.tickMs ?? 500;
      for (let left = step; left > 0 && points.length;) {
        const d = dist(w.at, points[0]!);
        if (d <= left) { w.at = points.shift()!; left -= d; } else {
          w.at = { x: w.at.x + ((points[0]!.x - w.at.x) * left) / d, y: w.at.y + ((points[0]!.y - w.at.y) * left) / d };
          left = 0;
        }
        w.path.push(w.at);
      }
      if (!points.length) arrive?.();
    }
    return {
      tick: 0, position: w.at, health: o.health?.(w.at) ?? 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 100,
      loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, alerts: [], turrets: [], enemies: o.enemies?.(w.at) ?? [],
    };
  };
  const run = (maxSeconds = 10, leash?: number) => fight(hands, { target, maxSeconds, leash, read, now: () => w.t, sleep: async (ms) => { w.t += ms; } });
  return { w, run };
}

test('far: round the nest to about 40 tiles before the place, then the present approach', async () => {
  const target = { x: 160, y: 0 }, nest = { x: 70, y: 0 };
  const f = world(target, { nest });
  const r = await f.run();
  assert.equal(r.ok, true, r.reason);
  const [first, second] = f.w.walks;
  assert.equal(first!.journey, true);
  const off = dist(first!.end!, target);
  assert.ok(off <= APPROACH_TILES && off > APPROACH_TILES - 6, `left the far walk ${off} tiles off`);
  assert.ok(f.w.path.every((p) => dist(p, nest) >= KEEP_TILES - 5), 'never near the nest');
  assert.equal(second!.journey, false);
  assert.deepEqual(f.w.at, target);
});

test('60 tiles off or nearer, and in self-defence: only the present approach', async () => {
  for (const [x, leash] of [[60, undefined], [100, 20]] as const) {
    const f = world({ x, y: 0 });
    await f.run(10, leash);
    assert.deepEqual(f.w.walks.map((w) => w.journey), [false]);
  }
});

test('the far walk is not the fight time: max_seconds shorter than the walk still arrives', async () => {
  const f = world({ x: 160, y: 0 }, { tickMs: 2000 });
  const r = await f.run(10);
  assert.ok(f.w.t > 40_000);
  assert.equal(r.reason, 'no enemy on screen any more');
  assert.deepEqual(f.w.at, { x: 160, y: 0 });
});

test('a walk longer than its allowance ends saying how far the place still is', async () => {
  const f = world({ x: 160, y: 0 }, { tickMs: APPROACH_MS / 10 });
  const r = await f.run(10);
  assert.equal(r.ok, false);
  assert.match(r.reason, /^the place at 160, 0 is still 110 tiles away: call fight again to go on$/);
  assert.equal(f.w.walks.length, 1);
});

test('hurt on the way: over 60 tiles the way back is a journey round the nest too', async () => {
  const nest = { x: 90, y: 0 };
  let hurt = false;
  const f = world({ x: 220, y: 0 }, { nest, health: (at) => ((hurt ||= at.x > 140) ? 110 : 250) });
  const r = await f.run(60);
  assert.ok(r.turned_back, r.reason);
  assert.deepEqual(f.w.walks.map((w) => w.journey).slice(0, 2), [true, true]);
  assert.ok(f.w.path.every((p) => dist(p, nest) >= KEEP_TILES - 5), `near the nest: ${Math.min(...f.w.path.map((p) => dist(p, nest)))}`);
  assert.ok(dist(f.w.at, { x: 0, y: 0 }) <= 4, 'back at the start');
});

test('far with no way round the worms: refused as for a short walk', async () => {
  const worms = Array.from({ length: 31 }, (_, i) => ({ x: 100, y: (i - 15) * 30, name: 'small-worm-turret' }));
  const target = { x: 200, y: 0 };
  assert.equal(planRoute({ x: 0, y: 0 }, target, worms).kind, 'blocked');
  const f = world(target, { worms });
  const r = await f.run();
  assert.equal(r.ok, false);
  assert.match(r.reason, /^not walking there: the way passes in reach of a small-worm at 100, 0/);
  assert.equal(f.w.walks.length, 0);
});

test('far with a way round the worm on the line: walked, not refused', async () => {
  const f = world({ x: 200, y: 0 }, { worms: [{ x: 100, y: 0, name: 'small-worm-turret' }] });
  await f.run();
  assert.equal(f.w.walks[0]?.journey, true);
});

test('the result repeats what the far walk said about nests, also when it was cut short', async () => {
  for (const say of ['the way passes a nest at 70,-3', 'found no way round, walked the plain way: the way passes a nest at -200,210', 'the way passes a nest at 70,0: no time to go round']) {
    const cut = world({ x: 160, y: 0 }, { say });
    const r = await cut.run();
    assert.equal(cut.w.walks[0]!.end!.x < 160, true);
    assert.equal(r.reason, `no enemy on screen any more; ${say}`);
  }
});

test('a nest seen beside the way of a far fight is neither walked to nor cuts the walk; it is told as standing', async () => {
  const at = { x: 100, y: 50 }, target = { x: 200, y: 0 };
  const seenFrom = (p: Pos) => dist(p, at) < 80;
  const f = world(target, { enemies: (p) => (seenFrom(p) ? [
    { name: 'biter-spawner', kind: 'unit-spawner', count: 1, nearest: at, distance: dist(p, at) },
    { name: 'small-biter', kind: 'unit', count: 2, nearest: at, distance: dist(p, at) },
  ].filter((e) => dist(p, at) > 25) : []) });
  const r = await f.run();
  assert.deepEqual(f.w.walks.map((w) => w.journey), [true, false]);
  assert.deepEqual(f.w.at, target);
  assert.ok(f.w.path.every((p) => dist(p, at) >= 45));
  assert.equal(r.ok, true, r.reason);
});
