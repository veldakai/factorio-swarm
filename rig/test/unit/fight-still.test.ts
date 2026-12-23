// Unit: the fight loop when nothing happens: a hop that does not move and a gun that does not hit, and where the mouse goes.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Combat } from '../../src/combat.ts';
import { fight, STALL_MS, type FightHands } from '../../src/routines/fight.ts';
import type { Pos } from '../../src/senses.ts';

/** A lone small spitter `at` from a body that no walk moves. */
function stuck(at: Pos) {
  const walks: { to: Pos; round?: boolean; t: number }[] = [], mouse: Pos[] = [];
  let t = 0;
  const hands: FightHands = {
    bridge: undefined as never, name: 'x',
    key: async () => {}, tap: async () => {}, closeMap: async () => {}, closeGui: async () => {}, wheel: async () => {}, releaseAll: async () => {},
    walkTo: async (to, _tolerance, ms = 0, _detours, round) => { walks.push({ to, round, t }); t += ms; return { ok: false, reason: 'stuck: assembling-machine-1 near you' }; },
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, density: 1, render_mode: 'game' }),
    toScreen: (w) => ({ x: w.x, y: w.y }),
    moveMouse: async (p) => { mouse.push(p); },
  };
  const distance = Math.hypot(at.x, at.y);
  const read = async (): Promise<Combat> => ({
    tick: 0, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 100,
    loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, alerts: [], turrets: [],
    enemies: [{ name: 'small-spitter', kind: 'unit', count: 1, distance, nearest: at, hp: 10 }],
  });
  const run = () => fight(hands, { target: at, maxSeconds: 40, read, now: () => t, sleep: async (ms) => { t += ms; } });
  return { walks, mouse, run };
}

test('not moved and no harm done for 3 s: the four sides are tried, the result says what blocked', async () => {
  const s = stuck({ x: 11, y: 0 });
  const r = await s.run();
  assert.ok(s.walks[0]!.t >= STALL_MS, 'no other side before 3 s');
  assert.deepEqual(s.walks.slice(0, 4).map((w) => w.to), [{ x: 18, y: 0 }, { x: 11, y: 7 }, { x: 4, y: 0 }, { x: 11, y: -7 }]);
  assert.ok(s.walks.every((w) => w.round === false), 'a hop searches the map');
  assert.match(r.blocked!, /small-spitter.*assembling-machine-1/);
  assert.equal(r.ok, false);
  assert.match(r.reason, /^could not hit the lone small-spitter at 11, 0: /);
});

test('the mouse goes toward an enemy the body-side mouse would not reach, and stays by the body for a near one', async () => {
  const far = stuck({ x: -11, y: 0 });
  await far.run();
  assert.deepEqual(far.mouse.at(1), { x: -8, y: 0 });
  const near = stuck({ x: -9, y: 0 });
  await near.run();
  assert.deepEqual(near.mouse.at(1), { x: 1, y: 0 });
});
