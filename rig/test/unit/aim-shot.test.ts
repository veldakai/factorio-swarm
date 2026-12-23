// Unit: which enemy the mouse goes to while the shoot key is held, and where on screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AIM_TILES, aimShot, aimTarget, type AimHands } from '../../src/routines/aim.ts';

const foe = (kind: string, x: number) => ({ kind, distance: Math.abs(x), nearest: { x, y: 0 } });
const smg = (...enemies: ReturnType<typeof foe>[]) => ({ gun: 'submachine-gun', enemies });

test('the nearest enemy that comes at the body is first, before any spawner', () => {
  assert.deepEqual(aimTarget(smg(foe('unit-spawner', 3), foe('unit', -16), foe('unit', 12))), { x: 12, y: 0 });
});

test('with no biter in reach it is the furthest spawner or worm the gun reaches, the range included', () => {
  assert.deepEqual(aimTarget(smg(foe('turret', 12), foe('unit-spawner', 18), foe('unit-spawner', 19), foe('unit', 30))), { x: 18, y: 0 });
  assert.deepEqual(aimTarget({ gun: 'pistol', enemies: [foe('turret', 12), foe('unit-spawner', 16)] }), { x: 12, y: 0 });
  assert.equal(aimTarget(smg(foe('unit', 19))), undefined);
});

test('the mouse goes toward a far enemy, beside the body for a near one, and moves only on a change', async () => {
  const moves: number[] = [];
  const h: AimHands = { view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: 'game', density: 1 }), toScreen: (p) => p, moveMouse: async (p) => { moves.push(p.x); } };
  const me = { x: 0, y: 0 };
  const far = await aimShot(h, me, { x: -15, y: 0 });
  assert.equal(moves.at(-1), -AIM_TILES);
  assert.equal(await aimShot(h, me, { x: -15, y: 0 }, far), far);
  assert.equal(moves.length, 2);
  await aimShot(h, me, { x: 9, y: 0 }, far);
  assert.equal(moves.at(-1), 1);
});
