// Unit: which vehicle the body runs to when enemies come: how far off, and only when it is there before them.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { carBeside, driveAway } from '../../src/routines/drive-away.ts';
import { noteKinds } from '../../src/refuge.ts';
import type { Pos } from '../../src/senses.ts';
import { useKnown } from '../../src/threats.ts';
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

test('flight, and the turrets it stood at were dry with an old note that says loaded: the next flight goes to other turrets, or just away', async () => {
  const DRY = { x: 0, y: 0 };
  for (const other of [{ x: 0, y: 400 }, undefined]) for (const gone of [false, true]) {
    const noted = [DRY, ...(other ? [other] : [])], spent = new Set<Pos>();
    let foes: Pos[] = west(40), told = 0;
    car = new SimCar({ solid: () => false, name: 'tank', units: () => foes }, { x: 6, y: 0 }, Math.PI / 2);
    const h = car.hands(), raw = h.bridge.raw;
    h.bridge.raw = async (r: { op: string; code: string }) => (r.code.includes('maxAlerts') ? { ok: true, result: JSON.stringify({ tick: car.tick, position: { x: car.x, y: car.y }, half: { x: 20, y: 11 }, health: 250, enemies: {}, alerts: {}, turrets: !gone && Math.abs(car.x) < 20 && Math.abs(car.y) < 11 ? [{ ...DRY, loaded: false }] : {} }) } : raw(r));
    useKnown(h.bridge, { dangers: async () => [], turrets: async () => noted.filter((t) => !spent.has(t)), allows: async () => undefined, noClearing: async () => false,
      turretsSeen: async (c) => { told++; if (Math.abs(c.position.x) < 19 && Math.abs(c.position.y) < 10 && !c.turrets.some((t) => t.loaded)) spent.add(DRY); } });
    const first = await driveAway(h) as any;
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.toward, other ? 'turrets' : 'away');
    const from = { x: car.x, y: car.y };
    const off = () => Math.hypot(car.x - foes[0]!.x, car.y - foes[0]!.y);
    assert.ok(off() > 60, `it does not take the dry ones for cover: ${JSON.stringify(from)}`);
    foes = Array.from({ length: 15 }, () => ({ x: from.x + 30, y: from.y })); // now from the other side: the dry ones are the nearest on the way
    const second = await driveAway(h) as any;
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(second.toward, other ? 'turrets' : 'away');
    assert.ok(off() > 60, `${car.x}, ${car.y}`);
    if (other) assert.ok(Math.hypot(car.x - other.x, car.y - other.y) < Math.hypot(from.x - other.x, from.y - other.y), 'towards the others');
    assert.equal(told, 2);
  }
});

test('a look at the own turrets that fails does not stop the flight', async () => {
  const said: string[] = [], h = scene(2, west(60)), raw = h.bridge.raw;
  h.bridge.raw = async (r: { op: string; code: string }) => { if (r.code.includes('maxAlerts')) throw new Error('no answer'); return raw(r); };
  useKnown(h.bridge, { dangers: async () => [], turrets: async () => [], allows: async () => undefined, noClearing: async () => false, turretsSeen: async () => {} });
  assert.equal((await driveAway(h, { log: (l) => said.push(l) }) as any).ok, true);
  assert.equal(said[0], 'own turrets on the screen: no answer');
});
