// Turning back on the way to a fight, with a fake whose body moves: survival stays on during the walk back and at its end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Combat, Enemy } from '../../../rig/src/combat.ts';
import { fight, type FightHands } from '../../../rig/src/routines/fight.ts';

type P = { x: number; y: number };
const TURRET = { x: 0, y: 20, loaded: true };
/** The body walks east from 0, 0 towards 200, 0; at x = 30 it is hurt, and `then` says what is on the screen from there on. */
function world(then: (at: P, ms: number) => { count: number; distance: number } | undefined, turrets: (typeof TURRET)[] = []) {
  let at: P = { x: 0, y: 0 }, t = 0, hurtAt: number | undefined;
  const walks: P[] = [], keys: boolean[] = [];
  const hands = {
    bridge: undefined as never, name: 'x',
    key: async (_c: string, down: boolean) => { keys.push(down); },
    tap: async () => {},
    walkTo: async (to: P) => {
      walks.push(to);
      const d = Math.hypot(to.x - at.x, to.y - at.y), k = d ? Math.min(1, 10 / d) : 0;
      at = { x: at.x + (to.x - at.x) * k, y: at.y + (to.y - at.y) * k };
      t += 1000;
      return { ok: true };
    },
    closeMap: async () => {}, closeGui: async () => {}, wheel: async () => {}, releaseAll: async () => {},
    view: async () => ({ position: at, zoom: 1, density: 1, render_mode: 'game' }),
    toScreen: (w: P) => ({ x: (w.x - at.x) * 10 + 100, y: (w.y - at.y) * 10 + 100 }),
    moveMouse: async () => {},
  } satisfies FightHands;
  const read = async (): Promise<Combat> => {
    if (at.x >= 30) hurtAt ??= t;
    const foes = hurtAt === undefined ? undefined : then(at, t - hurtAt);
    const enemies: Enemy[] = foes ? [{ name: 'small-biter', kind: 'unit', ...foes, nearest: { x: at.x + foes.distance, y: at.y } }] : [];
    return {
      tick: 1000, position: at, health: hurtAt === undefined ? 250 : 120, maxHealth: 250, gun: 'pistol', ammo: 'firearm-magazine',
      magazines: 5, loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, enemies, alerts: [],
      turrets: Math.abs(at.x) < 8 && at.y < 8 ? turrets : [],
    };
  };
  const run = () => fight(hands, { target: { x: 200, y: 0 }, maxSeconds: 60, read, now: () => t, sleep: async (ms) => { t += ms; } });
  return { run, walks, keys, where: () => at, time: () => t };
}

test('turning back: the walk goes back to the start and ends there', async () => {
  const w = world(() => undefined);
  const r = await w.run();
  assert.match(r.reason, /turned back/);
  assert.ok(Math.hypot(w.where().x, w.where().y) <= 4);
});

test('turning back picks a remembered turret', async () => {
  const w = world(() => undefined, [TURRET]);
  const r = await w.run();
  assert.deepEqual(r.turned_back, { x: 0, y: 20 });
  assert.ok(Math.hypot(w.where().x, w.where().y - 20) <= 4);
});

test('a crowd while turning back: it falls back from it', async () => {
  const w = world(() => ({ count: 12, distance: 10 }));
  const r = await w.run();
  assert.equal(r.fell_back?.toward, 'away');
  assert.ok(w.walks.some((p) => p.x < w.where().x + 0.1 && p.x < 30));
});

test('back and still hunted: it shoots and goes on to the known turrets', async () => {
  // One biter follows; the only turret lies ahead of where it turned, so it goes to its start first.
  const w = world(() => ({ count: 1, distance: 6 }), [{ x: 35, y: 3, loaded: true }]);
  const r = await w.run();
  assert.ok(w.keys.includes(true));
  assert.deepEqual(r.turned_back, { x: 35, y: 3 });
  assert.ok(Math.hypot(w.where().x - 35, w.where().y - 3) <= 4);
});

test('an idle enemy far off does not keep it from ending', async () => {
  const w = world((at) => ({ count: 1, distance: 60 - at.x }));
  const r = await w.run();
  assert.match(r.reason, /turned back/);
});

test('back there, a biter standing out of reach does not hold the fight open until the time ends', async () => {
  const w = world(() => ({ count: 1, distance: 20 }));
  const r = await w.run();
  assert.match(r.reason, /turned back/);
  assert.ok(w.time() < 30_000, `ended at ${w.time()} ms`);
});

test('back there, a slowly approaching biter keeps the fight open', async () => {
  const w = world((_at, ms) => ({ count: 1, distance: 24 - ms / 5000 }));
  const r = await w.run();
  assert.match(r.reason, /could not hit|time is over/);
  assert.ok(w.time() >= 60_000);
});
