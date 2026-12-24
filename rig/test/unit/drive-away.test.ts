// Unit: which vehicle the body runs to when enemies come: how far off, and only when it is there before them.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { carBeside, driveAway } from '../../src/routines/drive-away.ts';
import { noteKinds } from '../../src/refuge.ts';
import type { Pos } from '../../src/senses.ts';
import { SimCar } from './drive-sim.ts';

let car: SimCar;
const real = globalThis.setTimeout, clock = Date.now;
before(() => {
  (globalThis as any).setTimeout = (f: () => void, ms?: number, ...a: unknown[]) => { if ((ms ?? 0) <= 700) { car?.run(ms ?? 0); return real(f, 0, ...a); } return real(f, ms, ...a); };
  Date.now = () => (car ? Math.round((car.tick * 1000) / 60) : clock());
});
after(() => { globalThis.setTimeout = real; Date.now = clock; });
/** A tank at 0, the body so many tiles east of it, enemies at these places. kind: what was on the screen before. */
function scene(off: number, units: Pos[] = [], kind?: string) {
  car = new SimCar({ solid: () => false, name: 'tank', foot: { x: off, y: 0 }, units: () => units }, { x: 0, y: 0 }, Math.PI / 2);
  car.seated = false;
  const h = car.hands();
  if (kind) noteKinds(h.bridge, { tick: 1, surface: 'nauvis', enemies: [{ name: kind, kind: 'unit', count: 1, nearest: { x: 0, y: 0 }, distance: 1 }] });
  return h;
}
const west = (d: number, n = 15): Pos[] => Array.from({ length: n }, () => ({ x: -d, y: 0 }));

test('the own vehicle counts as beside the body up to 20 tiles, not farther', async () => {
  assert.equal((await carBeside(scene(20)))?.name, 'tank');
  assert.equal(await carBeside(scene(20.1)), undefined);
  assert.equal(await carBeside(scene(15), () => false), undefined);
});

test('a vehicle the enemies reach first is no way out: by the speed of the kinds seen and of the body', async () => {
  const taken = async (off: number, units: Pos[], kind?: string) => (await carBeside(scene(off, units, kind))) !== undefined;
  // 15 tiles off, 12.4 to run at 9 tiles/s: 1.38 s. A medium biter runs 19.8 tiles in that, a behemoth 24.8, a small one 16.5.
  assert.equal(await taken(15, west(22.6)), true, 'none seen yet: as medium ones');
  assert.equal(await taken(15, west(22.2)), false);
  assert.equal(await taken(15, west(22.6), 'behemoth-biter'), false);
  assert.equal(await taken(15, west(27.6), 'behemoth-biter'), true);
  assert.equal(await taken(15, west(19.4), 'small-biter'), true);
  assert.equal(await taken(20, [{ x: 60, y: 0 }]), true, 'from the other side');
  assert.equal(await taken(2.6, west(3)), true, 'the body stands at it');
  assert.equal(await taken(6, [{ x: 4, y: 1 }, { x: 5, y: -1 }]), true, 'those that bite the body already do not count');
  assert.equal(await taken(15, [{ x: 10, y: 0 }]), true, 'at 5 tiles it is at the body');
  assert.equal(await taken(15, [{ x: 9.9, y: 0 }]), false);
});

test('away on foot: it runs to the tank it reaches first and drives; where the enemies are first it does not take a step', async () => {
  let h = scene(15, west(60));
  const r = await driveAway(h) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(car.seated && car.x > 4.5, `${car.x}: more than 64 tiles from them it is safe`);
  h = scene(15, west(15));
  const none = await driveAway(h) as any;
  assert.equal(none.ok, false);
  assert.equal(none.seated, false);
  assert.match(none.reason, /that you reach before the enemies/);
  assert.deepEqual([car.world.foot, car.sent.length], [{ x: 15, y: 0 }, 0]);
});
