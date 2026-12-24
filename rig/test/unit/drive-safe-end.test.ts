// Where a drive may end for an order or its time, and the drive away from enemies: over the simulated car.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { driveTo, LATE_MS, SAFE_NEST_TILES, SCREEN_TILES } from '../../src/routines/drive-to.ts';
import { AWAY_TILES, CAR_BESIDE, driveAway } from '../../src/routines/drive-away.ts';
import { endingSoon, type EndWish } from '../../src/cancel.ts';
import { useKnown } from '../../src/threats.ts';
import type { Danger } from '../../src/safe-route.ts';
import type { Pos } from '../../src/senses.ts';
import { turnRoundBackwards } from '../../src/drive.ts';
import { wrap } from '../../src/drive-path.ts';
import { SimCar, type World } from './drive-sim.ts';

const open: World = { solid: () => false };
let car: SimCar;
const real = globalThis.setTimeout, clock = Date.now;
// Waiting is what lets the game go on, and the clock is the game's.
before(() => {
  (globalThis as any).setTimeout = (f: () => void, ms?: number, ...a: unknown[]) => { if ((ms ?? 0) <= 700) { car?.run(ms ?? 0); return real(f, 0, ...a); } return real(f, ms, ...a); };
  Date.now = () => (car ? Math.round((car.tick * 1000) / 60) : clock());
});
after(() => { globalThis.setTimeout = real; Date.now = clock; });
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const known = (h: { bridge: object }, k: { dangers?: Danger[]; turrets?: Pos[] } = {}) => useKnown(h.bridge, { dangers: async () => k.dangers ?? [], turrets: async () => k.turrets ?? [], allows: async () => undefined, noClearing: async () => false });
const nest = (x: number, y: number): Danger => ({ x, y, worm: false });

/** Biters that run at the car from where they start, 12 tiles/s, once it is time. They show only in the land in sight, as on the map. */
function pack(from: Pos, n: number, speed = 12) {
  let units: Pos[] = Array.from({ length: n }, (_, i) => ({ x: from.x + (i % 5), y: from.y + Math.floor(i / 5) })), near = Infinity, bites = 0;
  const chunk = (v: number) => Math.floor(v / 32), sees = (p: Pos) => Math.abs(chunk(p.x) - chunk(car.x)) <= 2 && Math.abs(chunk(p.y) - chunk(car.y)) <= 2;
  return {
    step() {
      units = units.map((u) => { const d = dist(u, car); return d < 1.5 ? u : { x: u.x + ((car.x - u.x) / d) * speed / 60, y: u.y + ((car.y - u.y) / d) * speed / 60 }; });
      const d = Math.min(...units.map((u) => dist(u, car)));
      near = Math.min(near, d);
      if (d < 2) bites++;
    },
    shown: () => units.filter(sees), closest: () => Math.min(...units.map((u) => dist(u, car))), get near() { return near; }, get bites() { return bites; },
  };
}
const drivingWorld = (p: { shown(): Pos[] }, over: Partial<World> = {}): World => ({ ...open, units: () => p.shown(), mob: () => p.shown().some((u) => dist(u, car) <= 25), ...over });

test('juno, 2026-12-24: an order at 545,-9 with a nest near and a group from 120 tiles behind: the drive goes on and ends far from both', async () => {
  const p = pack({ x: 665, y: -9 }, 24);
  let ordered = 0; // they come out of the land it left behind, not from beside its way
  car = new SimCar(drivingWorld({ shown: () => (ordered ? p.shown() : []) }), { x: 700.5, y: 0.5 }, -Math.PI / 2);
  const h = car.hands(), nests = [nest(560, 85), nest(470, -90)];
  known(h, { dangers: nests });
  const speeds: number[] = [];
  car.onTick = () => { if (!ordered && car.x < 545) ordered = car.tick; if (ordered) { p.step(); if (car.tick < ordered + 300) speeds.push(car.v * 60); } };
  const r = await endingSoon(() => ordered > 0, () => driveTo(h, { x: 40.5, y: 120.5 })) as any;
  assert.ok(ordered);
  assert.equal(r.ended, true, JSON.stringify(r));
  assert.match(r.reason, /^a new order came at/);
  assert.ok(car.x < 470 && nests.every((n) => dist(n, car) > SAFE_NEST_TILES), `${car.x},${car.y}`);
  assert.ok(Math.min(...speeds) > 8, 'it does not brake where the order came');
  assert.ok(p.closest() > SCREEN_TILES, String(p.closest()));
  assert.equal(car.seated, true);
  assert.equal(p.bites, 0);
  assert.equal(car.down.size, 0);
});

test('safe means: no known nest within 100 tiles, by the exact tile, unless loaded turrets of the team stand there', async () => {
  const at = async (dangers: Danger[], turrets: Pos[] = []) => {
    car = new SimCar({ ...open }, { x: 0.5, y: 0.5 }, Math.PI / 2);
    const h = car.hands();
    known(h, { dangers, turrets });
    const r = await endingSoon(() => true, () => driveTo(h, { x: 600.5, y: 0.5 })) as any;
    return { r, x: car.x, seated: car.seated };
  };
  const free = await at([]);
  assert.ok(free.x < 40, String(free.x));
  const by = await at([nest(0, 60)]);
  assert.equal(by.r.ended, true);
  assert.ok(dist(nest(0, 60), { x: by.x, y: 0.5 }) > SAFE_NEST_TILES && by.x < 140, String(by.x));
  const guarded = await at([nest(0, 60)], [{ x: 10, y: 5 }]);
  assert.ok(guarded.x < 40, String(guarded.x));
  assert.equal(guarded.seated, false, 'under the turrets it gets out');
});

test('no safe place comes in 90 s on the way: it leaves the way for one, ends there, in the car, and says so', async () => {
  car = new SimCar({ ...open }, { x: 0.5, y: 0.5 }, Math.PI / 2);
  const h = car.hands();
  known(h, { dangers: Array.from({ length: 30 }, (_, i) => nest(i * 60, 70)) });
  let ordered = 0;
  car.onTick = () => { car.v = Math.min(car.v, 0.15); if (!ordered && car.x > 50) ordered = car.tick; }; // 9 tiles/s: it does not get there before
  const r = await endingSoon(() => ordered > 0, () => driveTo(h, { x: 1400.5, y: 0.5 })) as any;
  const late = (car.tick - ordered) / 60;
  assert.equal(r.ended, true, JSON.stringify(r));
  assert.match(r.note, /drove back from the enemies there, to/);
  for (let i = 0; i < 30; i++) assert.ok(dist(nest(i * 60, 70), car) > SAFE_NEST_TILES, `${car.x},${car.y}`);
  assert.ok(late >= LATE_MS / 1000 && late <= LATE_MS / 1000 + 30, String(late));
  assert.equal(car.seated, true);
});

test('the time limit in sight of a nest: it drives on, ends where it is safe and says that the same call goes on', async () => {
  car = new SimCar({ ...open }, { x: 0.5, y: 0.5 }, Math.PI / 2);
  const h = car.hands();
  known(h, { dangers: [nest(150, 60)] });
  const r = await driveTo(h, { x: 900.5, y: 0.5 }, { maxSeconds: 6 }) as any;
  assert.equal(r.ended, true, JSON.stringify(r));
  assert.match(r.reason, /^the time for this call ran out at/);
  assert.equal(r.next, 'the same call goes on from here');
  assert.ok(dist(nest(150, 60), car) > SAFE_NEST_TILES, String(car.x));
  assert.equal(car.seated, true);
});

test('an urgent order in enemy land: it turns towards the turrets of the team; another order keeps the way', async () => {
  for (const [wish, home] of [['urgent', true], ['order', false]] as [EndWish, boolean][]) {
    car = new SimCar({ ...open }, { x: 0.5, y: 0.5 }, Math.PI / 2);
    const h = car.hands(), dangers = Array.from({ length: 12 }, (_, i) => nest(150 + i * 80, -75));
    known(h, { dangers, turrets: [{ x: 300, y: 400 }] });
    let wanted = false, logs = '';
    car.onTick = () => { if (car.x > 300) wanted = true; };
    const r = await endingSoon(() => wanted && wish, () => driveTo(h, { x: 1300.5, y: 0.5 }, { log: (l) => { logs += l; } })) as any;
    assert.equal(r.ended, true, JSON.stringify(r));
    assert.match(r.reason, home ? /^an urgent order came at/ : /^a new order came at/);
    assert.equal(/towards the turrets at 300,400/.test(logs), home);
    if (home) assert.ok(car.y > 20 && car.x < 700, `${car.x},${car.y}`); else assert.ok(car.x > 1000, String(car.x));
  }
});

test('an order every 20 s: called again each time, the drive still arrives', async () => {
  car = new SimCar({ ...open }, { x: 0.5, y: 0.5 }, Math.PI / 2);
  const h = car.hands(), to = { x: 1400.5, y: 0.5 };
  known(h, { dangers: Array.from({ length: 6 }, (_, i) => nest(200 + i * 220, 70)) });
  let next = car.tick + 20 * 60, calls = 0, r: any;
  for (; calls < 12; calls++) {
    r = await endingSoon(() => car.tick >= next, () => driveTo(h, to));
    if (r.ok) break;
    assert.equal(r.ended, true, JSON.stringify(r));
    assert.equal(car.seated, true);
    while (next <= car.tick) next += 20 * 60;
  }
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(calls >= 2, String(calls));
  assert.ok(dist(car, to) < 10);
});

// ----- away from enemies

test('seated idle with 15 biters coming: away towards the turrets, in the car, out of their sight; without turrets away from them', async () => {
  for (const turrets of [[{ x: 400, y: 0 }], []]) {
    const p = pack({ x: -38, y: 0 }, 15);
    car = new SimCar(drivingWorld(p), { x: 0.5, y: 0.5 }, 0);
    const h = car.hands();
    known(h, { turrets });
    car.onTick = () => p.step();
    const r = await driveAway(h) as any;
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.toward, turrets.length ? 'turrets' : 'away');
    assert.ok(p.closest() > SCREEN_TILES || (turrets.length && dist(car, turrets[0]!) < 20), String(p.closest()));
    assert.ok(car.x > 60, String(car.x));
    assert.equal(car.seated, true);
    assert.equal(car.down.size, 0);
  }
});

test('the biters come from ahead, a wall right before the car: it turns round backwards and leaves at once, with 45 tiles between them', async () => {
  for (const heading of [0, Math.PI / 2, -Math.PI / 2, Math.PI]) {
    const f = { x: Math.sin(heading), y: -Math.cos(heading) }, p = pack({ x: f.x * 45, y: f.y * 45 }, 15, 14);
    car = new SimCar(drivingWorld(p, { solid: (x, y) => Math.round((x - 0.5) * f.x + (y - 0.5) * f.y) === 3 && Math.abs((x - 0.5) * f.y - (y - 0.5) * f.x) < 30 }), { x: 0.5, y: 0.5 }, heading);
    const h = car.hands();
    known(h);
    car.onTick = () => p.step();
    const r = await driveAway(h) as any;
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(car.hits, 0, String(heading));
    assert.ok(p.near > 12, `${heading}: ${p.near}`);
    assert.equal(p.bites, 0);
  }
});

test('turning round backwards: only over open ground, to the free side, and a hidden tree ends it at once', async () => {
  const run = async (solid: World['solid'], hidden = false) => {
    car = new SimCar({ solid }, { x: 0.5, y: 0.5 }, 0);
    let held = 0; // ticks the pedal is held while it stands
    car.onTick = () => { if (car.down.has('S') && Math.abs(car.v) < 0.001) held++; };
    await turnRoundBackwards(car.hands(), Array.from({ length: 30 }, (_, i) => ({ x: 0.5, y: 0.5 + i })), async (x, y) => hidden || !solid(x, y));
    return { x: car.x, y: car.y, heading: Math.abs(wrap(car.heading)), held, down: car.down.size };
  };
  const free = await run(() => false), left = await run((x) => x > 2), shut = await run((x) => Math.abs(x) > 2), tree = await run((_x, y) => y > 1, true);
  assert.ok(free.heading > 1.2 && Math.hypot(free.x, free.y) < 5, JSON.stringify(free));
  assert.ok(left.heading > 1.2 && left.x < 0.5, JSON.stringify(left));
  assert.deepEqual([shut.x, shut.y], [0.5, 0.5]);
  assert.ok(tree.held < 25, `the pedal was held against it for ${tree.held} ticks`);
  for (const r of [free, left, shut, tree]) assert.equal(r.down, 0);
});

test('on foot beside the own car: in and away; no fuel, or none beside: said, and nothing is driven', async () => {
  const p = pack({ x: -60, y: 0 }, 15);
  car = new SimCar(drivingWorld(p), { x: 0.5, y: 0.5 }, Math.PI / 2);
  car.seated = false;
  car.onTick = () => p.step();
  let h = car.hands();
  known(h);
  const r = await driveAway(h) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(car.seated, true);
  assert.ok(car.x > 60 && car.x < AWAY_TILES + 20, String(car.x));
  for (const seated of [true, false]) {
    car = new SimCar({ ...open }, { x: 0.5, y: 0.5 });
    car.seated = seated; car.fuel = 0; car.bag.length = 0;
    h = car.hands();
    const dry = await driveAway(h) as any;
    assert.match(dry.reason, seated ? /the car has no fuel/ : new RegExp(`no car of yours with fuel stands within ${CAR_BESIDE} tiles`));
    assert.equal(car.sent.length, 0);
  }
  car = new SimCar({ ...open }, { x: 0.5, y: 0.5 });
  car.seated = false;
  assert.match((await driveAway(car.hands(), { mine: () => false }) as any).reason, /no car of yours/);
});

test('a sense that throws under way: ok false with the reason, no key held', async () => {
  const p = pack({ x: -38, y: 0 }, 15);
  car = new SimCar(drivingWorld(p), { x: 0.5, y: 0.5 }, Math.PI / 2);
  const h = car.hands(), raw = h.bridge.raw;
  h.bridge.raw = async (q: any) => { if (car.x > 30) throw new Error('the bridge is gone'); return raw(q); };
  const r = await driveAway(h) as any;
  assert.equal(r.ok, false);
  assert.match(r.reason, /the bridge is gone/);
  assert.equal(car.down.size, 0);
});
