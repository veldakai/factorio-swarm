// Which magazines the own gun and the stocks take first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wantsAmmo, GUN } from '../../src/routines/gear-up.ts';
import { MAGAZINES } from '../../src/routines/arm.ts';

const F = 'firearm-magazine', P = 'piercing-rounds-magazine';
const gear = (ammo: string) => ({ guns: [GUN], ammo: [{ name: ammo, count: 10 }] }) as any;

test('plain magazines in the gun are changed when the bag holds 5 better ones, not 4, and never for worse ones', () => {
  assert.equal(wantsAmmo(gear(F), [{ name: P, count: 5 }]), true);
  assert.equal(wantsAmmo(gear(F), [{ name: P, count: 4 }]), false);
  assert.equal(wantsAmmo(gear(P), [{ name: F, count: 50 }]), false);
});

test('stocks are asked for the best kind first', () => {
  assert.deepEqual(MAGAZINES, ['uranium-rounds-magazine', P, F]);
});
