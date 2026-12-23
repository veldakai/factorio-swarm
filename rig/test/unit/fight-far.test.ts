// Unit: a fight asked for far away walks there round the nests (safe-route.ts) before its own approach, on time of its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Combat } from '../../src/combat.ts';
import { APPROACH_MS, APPROACH_TILES, fight, type FightHands } from '../../src/routines/fight.ts';
import { KEEP_TILES, planRoute } from '../../src/safe-route.ts';
import type { Pos } from '../../src/senses.ts';

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

/** A body that moves `step` tiles per read. A journey (no detours, no round) follows the route round `nest` until it is let go. */
function world(target: Pos, o: { nest?: Pos; step?: number; tickMs?: number } = {}) {
  const step = o.step ?? 5;
  const w = { at: { x: 0, y: 0 }, t: 0, walks: [] as { journey: boolean; from: Pos; end?: Pos }[], path: [] as Pos[] };
  let points: Pos[] = [], release: (() => void) | undefined;
  const hands: FightHands = {
    bridge: undefined as never, name: 'x',
    key: async () => {}, tap: async () => {}, closeMap: async () => {}, closeGui: async () => {}, wheel: async () => {},
    releaseAll: async () => { release?.(); release = undefined; },
    walkTo: async (to, tolerance, _ms, detours, round) => {
      const walk = { journey: detours === undefined && round === undefined, from: { ...w.at } } as (typeof w.walks)[number];
      w.walks.push(walk);
      if (!walk.journey) { w.at = { ...to }; return { ok: true }; }
      const route = planRoute(w.at, to, o.nest ? [o.nest] : []);
      points = route.kind === 'round' ? [...route.points] : [to];
      await new Promise<void>((r) => { release = r; });
      points = [];
      walk.end = { ...w.at };
      return { ok: false, interrupted: 'takeover' };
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
    }
    return {
      tick: 0, position: w.at, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 100,
      loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, alerts: [], turrets: [], enemies: [],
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
