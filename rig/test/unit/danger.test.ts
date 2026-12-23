// Unit: the fight does not stand in a worm's reach or on acid, and falls back behind own turrets when health runs low.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Combat, Enemy } from '../../src/combat.ts';
import { acidAt, reaching, wayOut, wormText } from '../../src/danger.ts';
import { noteSeen, noteWorms } from '../../src/refuge.ts';
import { fight, type FightHands } from '../../src/routines/fight.ts';
import type { Pos } from '../../src/senses.ts';

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const WORM = { x: 24, y: 0, worm: true, name: 'small-worm-turret' };
const TURRETS = [-14, -12, -10].flatMap((x) => [{ x, y: -2 }, { x, y: 2 }]);

/** A body at 0, 0 with a biter on it that dies once the body has stood by its turrets (or after 20 s). */
function world(o: { worms?: typeof WORM[]; turrets?: Pos[]; health?: number[]; acid?: Pos[]; biters?: boolean } = {}) {
  let t = 0, i = 0, covered = 0;
  const at: Pos = { x: 0, y: 0 }, walks: Pos[] = [];
  const worms = o.worms ?? [], turrets = o.turrets ?? [], acid = o.acid ?? [];
  const read = async (): Promise<Combat> => {
    const health = o.health ? o.health[Math.min(i++, o.health.length - 1)]! : 200;
    const b = { x: at.x + 6, y: at.y };
    const biter: Enemy[] = o.biters !== false && covered < 4 && t < 20_000 ? [{ name: 'small-biter', kind: 'unit', count: 2, nearest: b, distance: 6 }] : [];
    const worm: Enemy[] = worms.map((w) => ({ name: w.name, kind: 'turret', count: 1, nearest: w, distance: dist(w, at) }));
    return {
      tick: Math.round(t * 0.06), position: { ...at }, health, maxHealth: 250, gun: 'pistol', ammo: 'firearm-magazine', magazines: 100,
      loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, alerts: [], enemies: [...biter, ...worm], turrets: turrets.map((p) => ({ ...p, loaded: true })),
    };
  };
  const hands = {
    bridge: {} as never, name: 'x', key: async () => {}, tap: async () => {},
    walkTo: async (to: Pos) => { walks.push(to); const d = dist(at, to), s = Math.min(d, 9); if (d) { at.x += (to.x - at.x) / d * s; at.y += (to.y - at.y) / d * s; } t += 1000; return { ok: true }; },
    closeMap: async () => {}, closeGui: async () => {}, wheel: async () => {}, releaseAll: async () => {},
    view: async () => ({ position: { ...at }, zoom: 1, density: 1, render_mode: 'game' }),
    toScreen: (w: Pos, v: { position: Pos }) => ({ x: 640 + (w.x - v.position.x) * 32, y: 352 + (w.y - v.position.y) * 32 }), moveMouse: async () => {},
  } as FightHands;
  const sleep = async (ms: number) => { t += ms; if (turrets.some((p) => dist(p, at) <= 18)) covered += ms / 1000; };
  const screen = async () => ({ box: { x1: at.x - 40, y1: at.y - 22, x2: at.x + 40, y2: at.y + 22 }, nests: worms, turrets, acid });
  const run = (target: Pos = at) => fight(hands, { target: { ...target }, maxSeconds: 45, read, screen, sleep, now: () => t });
  return { at, walks, hands, run, time: () => t };
}

test('reach, acid and the way out: the boundaries', () => {
  assert.ok(reaching({ x: 0, y: 0 }, [{ ...WORM, x: 25.9 }]));
  assert.equal(reaching({ x: 0, y: 0 }, [{ ...WORM, x: 26 }]), undefined);
  assert.ok(acidAt({ x: 0, y: 0 }, [{ x: 2.9, y: 0 }]));
  assert.equal(acidAt({ x: 0, y: 0 }, [{ x: 3, y: 0 }]), undefined);
  const to = wayOut({ tick: 0, position: { x: 0, y: 0 } }, WORM, WORM, noteSeen({}, { tick: 0, turrets: [] }));
  assert.deepEqual(to, { x: -5, y: 0 });
  assert.match(wormText(WORM), /small-worm at 24, 0 reaches 25 tiles/);
});

test('worms are remembered and forgotten when their place shows without them', () => {
  const owner = {};
  noteWorms(owner, [WORM]);
  assert.equal(noteWorms(owner, [], { x1: 0, y1: -10, x2: 25, y2: 10 }).length, 1, 'at the edge of the box nothing is known');
  assert.equal(noteWorms(owner, [], { x1: 0, y1: -10, x2: 40, y2: 10 }).length, 0);
});

test('at 24 tiles from a small worm with turrets behind: it leaves the reach towards them first', async () => {
  const w = world({ worms: [WORM], turrets: TURRETS });
  const r = await w.run();
  assert.ok(w.walks[0]!.x < -14, JSON.stringify(w.walks[0]));
  assert.ok(dist(w.at, WORM) >= 26, JSON.stringify(w.at));
  assert.equal(r.worm?.name, 'small-worm-turret');
  assert.equal(r.ok, true, r.reason);
  assert.ok(w.time() < 45_000);
});

test('on acid with no worm: it steps off', async () => {
  const w = world({ acid: [{ x: 1, y: 0 }], health: [210, 200, 190] });
  const r = await w.run();
  assert.equal(r.acid, true);
  assert.ok(dist(w.at, { x: 1, y: 0 }) >= 3);
});

test('health low and falling: behind the turrets, and it stays until 80 percent', async () => {
  const w = world({ turrets: TURRETS, health: [130, 100, 90, 90, 90, 90, 90, 90, 210] });
  const r = await w.run();
  assert.equal(r.fell_back?.why, 'hurt');
  assert.equal(r.fell_back?.toward, 'turrets');
  assert.equal(r.fell_back?.reached, true);
  assert.equal(r.ok, true, r.reason);
  assert.match(r.reason, /health is back|no enemy/);
});

test('health low and falling without turrets: away from the enemy; turrets further than 40 are no cover', async () => {
  const w = world({ turrets: [{ x: 0, y: 60 }], health: [130, 100, 90] });
  const r = await w.run();
  assert.equal(r.fell_back?.toward, 'away');
  assert.ok(w.walks[0]!.x < 0);
});

test('at 45 percent exactly it does not fall back, and not twice in 15 s', async () => {
  const at45 = await world({ turrets: TURRETS, health: [130, 112.5, 112.5] }).run();
  assert.equal(at45.fell_back, undefined);
  const w = world({ turrets: TURRETS, health: [130, 100, 210, 130, 100, 210] });
  assert.ok((await w.run()).fell_back);
  const first = w.time();
  const again = await w.run();
  if (first < 15_000) assert.equal(again.fell_back, undefined);
});

test('a worm beside the path: it does not walk into its reach and back, it names the worm', async () => {
  const beside = { ...WORM, x: 20, y: 20 }, w = world({ worms: [beside], biters: false });
  const r = await w.run({ x: 40, y: 0 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /way passes in reach of a small-worm at 20, 20/);
  assert.deepEqual(w.walks, []);
});

test('a remembered worm that is gone from the screen no longer keeps the fight away', async () => {
  const w = world({ biters: false });
  noteWorms(w.hands.bridge, [WORM]);
  const r = await w.run({ x: 22, y: 0 });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.worm, undefined);
});

test('the way out does not lead past biters to own turrets', () => {
  const c = { tick: 0, position: { x: 0, y: 0 }, turrets: [{ x: -14, y: 0, loaded: true }] };
  const biter: Enemy = { name: 'small-biter', kind: 'unit', count: 3, nearest: { x: -7, y: 1 }, distance: 7 };
  assert.ok(wayOut(c, WORM, WORM, noteSeen({}, c)).x < -14);
  assert.deepEqual(wayOut({ ...c, enemies: [biter] }, WORM, WORM, noteSeen({}, c)), { x: -5, y: 0 });
});

test('it does not walk to a place a worm reaches', async () => {
  const far = { ...WORM, x: 40 }, w = world({ worms: [far], biters: false });
  const r = await w.run({ x: 38, y: 0 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /worm reaches/);
  assert.deepEqual(w.walks, []);
});
