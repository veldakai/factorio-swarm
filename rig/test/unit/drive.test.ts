// The driver over a simulated car: it stays on the way, slows in curves, brakes to a stop at the end, gets going again
// after the brake, notices what stands on the way, and leaves no key held.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ahead, backOff, besides, driveWay, heed, leave, steer, TURN_TICK, type Vehicle } from '../../src/drive.ts';
import { CAR, planDrive, readGround, TANK, type Body, type Drive } from '../../src/drive-path.ts';
import { Cancelled, stoppable } from '../../src/cancel.ts';
import { FAILED_DRIVE_MS, noteFailedDrive } from '../../src/player.ts';
import { SimCar, type World } from './drive-sim.ts';

type Pos = { x: number; y: number };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const open: World = { solid: () => false };
const plan = async (car: SimCar, to: Pos, body: Body = CAR): Promise<Extract<Drive, { ok: true }>> => {
  const d = await planDrive(readGround(car.hands().bridge, 't'), { x: car.x, y: car.y }, to, body);
  assert.ok(d.ok, JSON.stringify(d));
  return d;
};
/** Drives there; the farthest it strayed from the way and its highest speed. */
async function go(world: World, from: Pos, to: Pos, heading = 0, body: Body = CAR) {
  const car = new SimCar(world, from, heading), d = await plan(car, to, body), t0 = car.tick;
  let off = 0, top = 0;
  car.onTick = () => { off = Math.max(off, Math.min(...d.way.map((p) => dist(p, car)))); top = Math.max(top, car.v * 60); };
  const r = await driveWay(car.hands(), d.way, { maxMs: 60_000, pause: car.pause, read: readGround(car.hands().bridge, 't') });
  return { car, r, off, top, seconds: (car.tick - t0) / 60, d };
}
/** A forest: a tree on every 7th or so tile, the same every time. */
const forest = (x: number, y: number) => { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return n - Math.floor(n) < 0.02; };

test('600 tiles of open ground: near full speed, on the way, standing at its end, no key held', async () => {
  const { car, r, off, top, seconds } = await go(open, { x: 0.5, y: 0.5 }, { x: 600.5, y: 80.5 });
  assert.equal(r.ok, true, r.reason);
  assert.ok(dist(car, { x: 600.5, y: 80.5 }) < 10, `${car.x},${car.y}`);
  assert.ok(Math.abs(car.v) < 0.01);
  assert.ok(top > 20 && seconds < 45, `${top} tiles/s, ${seconds} s`);
  assert.ok(off < 2.5, String(off));
  assert.equal(car.down.size, 0);
});

test('a forest and a lake: driven round without touching anything', async () => {
  const lake = (x: number, y: number) => Math.hypot(x - 150, y - 10) < 45;
  for (const to of [{ x: 300.5, y: 20.5 }, { x: 280.5, y: -90.5 }]) {
    const { car, r } = await go({ solid: (x, y) => forest(x, y) && Math.hypot(x, y) > 5, water: lake }, { x: 0.5, y: 0.5 }, to, Math.PI);
    assert.equal(r.ok, true, r.reason);
    assert.equal(car.hits, 0);
  }
});

test('a gap five tiles wide in a long wall is found and passed slowly, a gap of one tile is not', async () => {
  const wall = (gap: number): World => ({ solid: (x, y) => x === 100 && Math.abs(y - 60) >= gap });
  const { car, r } = await go(wall(3), { x: 0.5, y: 0.5 }, { x: 200.5, y: 0.5 });
  assert.equal(r.ok, true, r.reason);
  assert.equal(car.hits, 0);
  const shut = await planDrive(readGround(new SimCar(wall(1), { x: 0, y: 0 }).hands().bridge, 't'), { x: 0.5, y: 0.5 }, { x: 200.5, y: 0.5 }, CAR);
  assert.match(String((shut as { reason?: string }).reason), /the map shows no way for a car/);
});

test('a slower wheel (a tank) and a slow client (20 ticks lag) still follow the way', async () => {
  const bend: World = { solid: (x, y) => x === 60 && y > -30 };
  const tank = await go({ ...bend, rot: 0.0035, name: 'tank' }, { x: 0.5, y: 0.5 }, { x: 130.5, y: 0.5 }, 0, TANK);
  assert.equal(tank.r.ok, true, tank.r.reason);
  assert.equal(tank.car.hits, 0);
  const slow = await go({ ...bend, lag: 20 }, { x: 0.5, y: 0.5 }, { x: 130.5, y: 0.5 });
  assert.equal(slow.r.ok, true, slow.r.reason);
  assert.equal(slow.car.hits, 0);
});

test('the brake that goes on showing after it is let go is no crash; up to 20 ticks of lag it keeps to the way, with 30 it swings wide but touches nothing', async () => {
  for (const lag of [4, 12, 20, 30]) {
    const { car, r, off } = await go({ solid: (x, y) => (x === 60 && y > -30) || (x === 120 && y < 30), lag }, { x: 0.5, y: 0.5 }, { x: 230.5, y: 0.5 });
    assert.equal(r.ok, true, `lag ${lag}: ${r.reason}`);
    assert.equal(car.hits, 0, `lag ${lag}`);
    assert.ok(off < (lag > 20 ? 9 : 5), `lag ${lag}: ${off} tiles off`);
  }
});

test('a wall that was not charted when the way was made: it stops before it and asks for a new way', async () => {
  let seen = false;
  const world: World = { solid: (x, y) => x === 150 && Math.abs(y) < 20, uncharted: (x) => x > 100 && !seen };
  const car = new SimCar(world, { x: 0.5, y: 0.5 }, Math.PI / 2), d = await plan(car, { x: 250.5, y: 0.5 });
  assert.ok(d.way.some((p) => p.unknown));
  car.onTick = () => { if (car.x > 40) seen = true; };
  const r = await driveWay(car.hands(), d.way, { maxMs: 60_000, pause: car.pause, read: readGround(car.hands().bridge, 't') });
  assert.equal(r.ok, false);
  assert.equal(r.again, true);
  assert.match(r.reason!, /something stands on the way/);
  assert.equal(car.hits, 0);
});

test('a crash is told, and backing off brings it 2 to 8 tiles back', async () => {
  let wall = false;
  const car = new SimCar({ solid: (x) => wall && x === 60 }, { x: 0.5, y: 0.5 }, Math.PI / 2), d = await plan(car, { x: 200.5, y: 0.5 });
  wall = true; // built since the map was read
  const r = await driveWay(car.hands(), d.way, { maxMs: 60_000, pause: car.pause });
  assert.equal(r.again, true);
  assert.equal(r.crashes, 1);
  const at = car.x, real = setTimeout;
  (globalThis as any).setTimeout = (f: () => void, ms?: number) => { car.run(ms ?? 0); return real(f, 0); };
  try { await backOff(car.hands()); } finally { globalThis.setTimeout = real; }
  assert.ok(at - car.x > 2 && at - car.x < 8, String(at - car.x));
  assert.equal(car.down.size, 0);
});

test('a destroyed car ends the drive as lost', async () => {
  const car = new SimCar(open, { x: 0.5, y: 0.5 }), d = await plan(car, { x: 200.5, y: 0.5 });
  car.onTick = () => { if (car.x > 60) car.seated = false; };
  const r = await driveWay(car.hands(), d.way, { maxMs: 60_000, pause: car.pause });
  assert.equal(r.lost, true);
  assert.equal(car.down.size, 0);
});

test('a stopped call brakes along the way, then holds nothing', async () => {
  const car = new SimCar(open, { x: 0.5, y: 0.5 }, Math.PI / 2), d = await plan(car, { x: 400.5, y: 0.5 });
  const stop = new AbortController();
  car.onTick = () => { if (car.x > 80 && !stop.signal.aborted) stop.abort(new Cancelled('takeover')); };
  const h = car.hands();
  const c = await stoppable(() => driveWay(h, d.way, { maxMs: 60_000, pause: car.pause }), { limitMs: 60_000, hands: h, signals: [stop.signal] });
  assert.equal(c.value?.interrupted, 'takeover');
  assert.ok(Math.abs(car.v) < 0.01, String(car.v));
  assert.equal(car.down.size, 0);
});

test('a read that fails under way: the error is passed on with no key held', async () => {
  const car = new SimCar(open, { x: 0.5, y: 0.5 }, Math.PI / 2), d = await plan(car, { x: 400.5, y: 0.5 }), h = car.hands(), raw = h.bridge.raw;
  h.bridge.raw = async (r: any) => { if (car.x > 50) throw new Error('bridge connection closed'); return raw(r); };
  await assert.rejects(driveWay(h, d.way, { maxMs: 60_000, pause: car.pause }), /connection closed/);
  assert.equal(car.down.size, 0);
});

test('leave: brakes first, then gets out; on foot it presses nothing', async () => {
  const car = new SimCar(open, { x: 0.5, y: 0.5 });
  car.v = 0.3;
  assert.equal(await leave(car.hands()), true);
  assert.equal(car.seated, false);
  assert.ok(Math.abs(car.v) < 0.01);
  const n = car.sent.length;
  assert.equal(await leave(car.hands()), true);
  assert.equal(car.sent.length, n);
});

test('steer: presses still on their way are counted, so it does not turn twice', () => {
  const way = Array.from({ length: 40 }, (_, i) => ({ x: i, y: 0, v: 10 }));
  const v: Vehicle = { tick: 100, name: 'car', position: { x: 0, y: 0 }, heading: Math.PI / 2 - 0.4, speed: 6, health: 450, maxHealth: 450, fuel: 5, gas: 1, wheel: 1 };
  const first = steer(v, way, 0, [], 4);
  assert.ok(first.turn >= 3, String(first.turn));
  const sent = [{ at: 97, ticks: first.turn, side: 1 as const }];
  assert.ok(ahead(v, sent, 4).heading > v.heading + 2 * TURN_TICK.car!);
  assert.ok(steer(v, way, 0, sent, 4).turn < first.turn);
});

test('the real Player: walk_to in a car that is left over from a killed call gets out before it presses a walking key', async () => {
  const car = new SimCar(open, { x: 0.5, y: 0.5 }), { p } = car.player();
  await p.walkTo({ x: 5, y: 0.5 }, 0.5, 300, 0, false);
  const keys = car.sent.filter((s) => s.op === 'key' && s.down).map((s) => s.key);
  assert.equal(keys[0], 'Return', keys.join(' '));
  assert.equal(car.seated, false);
  assert.ok(keys.includes('D'));
  assert.deepEqual(p.leftCar, { name: 'car', position: { x: 0.5, y: 0.5 }, loose: false });
});

// The three ways walks are asked for: a journey (walk_to and most tools), a leg of a fight, and a target the body stands at already.
const WALKS: [string, (p: ReturnType<SimCar['player']>['p']) => Promise<any>][] = [
  ['journey', (p) => p.walkTo({ x: 5, y: 0.5 }, 0.5, 300)], ['leg of a fight', (p) => p.walkTo({ x: 5, y: 0.5 }, 1, 300, 4, false)], ['there already', (p) => p.walkTo({ x: 0.5, y: 0.5 }, 1, 300, 4, false)],
];

test('the real Player: with an enemy within 25 tiles no walk gets out of the car; it presses nothing and names drive_to', async () => {
  for (const [what, walk] of WALKS) {
    const car = new SimCar({ ...open, mob: () => true }, { x: 0.5, y: 0.5 }), { p, asked } = car.player();
    const r = await walk(p);
    assert.equal(r.ok, false, what);
    assert.match(r.reason, /you sit in the car and an enemy is within 25 tiles.*drive_to a place away from there first/, what);
    assert.equal(car.seated, true, what);
    assert.deepEqual(car.sent.filter((s) => s.op === 'key' && s.down), [], what);
    assert.equal(p.leftCar, undefined);
    assert.ok(asked.some((c) => c.includes('close = n') && c.includes('"tiles":25')), what);
  }
});

test('a look for enemies that fails leaves the player in the car, and it is said', async () => {
  const car = new SimCar(open, { x: 0.5, y: 0.5 }), { p } = car.player(), b = p.bridge as any, raw = b.raw;
  b.raw = async (r: any) => { if (r.code?.includes('close = n')) throw new Error('query failed'); return raw(r); };
  const r = await p.walkTo({ x: 5, y: 0.5 }, 1, 300, 4, false) as any;
  assert.match(r.reason, /could not look for enemies \(query failed\)/);
  assert.equal(car.seated, true);
});

test('among enemies a walk gets out of a car under 25 % of its health, not at 25 %, and says so', async () => {
  for (const [what, walk] of WALKS) for (const [health, out] of [[112.5, false], [112.4, true]] as const) {
    const car = new SimCar({ ...open, mob: () => true }, { x: 0.5, y: 0.5 }), { p } = car.player();
    car.health = health;
    const r = await walk(p);
    assert.equal(car.seated, !out, `${what} ${health}`);
    if (out) assert.match(r.ok ? r.note : r.reason, /got out of the car though an enemy is within 25 tiles, because its health is under 25 %/, what);
  }
});

test('among enemies a walk gets out where drive_to has just failed: for two minutes and within 5 tiles', async (c) => {
  const now = Date.now;
  c.after(() => { Date.now = now; });
  for (const [later, off, out] of [[0, 0, true], [FAILED_DRIVE_MS - 1000, 5, true], [FAILED_DRIVE_MS, 0, false], [0, 5.1, false]] as const) {
    const car = new SimCar({ ...open, mob: () => true }, { x: 0.5, y: 0.5 }), { p } = car.player();
    noteFailedDrive(p.bridge, { x: 0.5 + off, y: 0.5 });
    Date.now = () => now() + later;
    const r = await p.walkTo({ x: 0.5, y: 0.5 }, 1, 300, 4, false) as any;
    Date.now = now;
    assert.equal(car.seated, !out, `${later} ms, ${off} tiles`);
    if (out) assert.match(r.note, /because drive_to has just failed there/);
  }
});

test('heed: on the way under 2.4 tiles from it, not at 2.4; slower beside it, and not for somebody it leaves behind', () => {
  const way = Array.from({ length: 60 }, (_, i) => ({ x: i, y: 0, v: 26 }));
  const v = { name: 'car', position: { x: 0, y: 0 }, heading: Math.PI / 2 } as Vehicle;
  assert.deepEqual(heed(v, way, 0, [{ x: 20, y: 2.39 }]).on, { x: 20, y: 2.39 });
  const beside = heed(v, way, 0, [{ x: 20, y: 2.4 }]);
  assert.equal(beside.on, undefined);
  assert.ok(beside.most < 21, String(beside.most));
  assert.equal(heed(v, way, 0, [{ x: 20, y: 10 }]).most, Infinity);
  assert.equal(heed(v, way, 0, [{ x: 6, y: 9.9 }]).most, 7);
  assert.deepEqual(heed(v, way, 0, [{ x: -1.5, y: 0 }]), { most: Infinity });
  assert.equal(heed(v, way, 0, [{ x: 43, y: 0 }]).on, undefined); // looked at when it is nearer
  assert.deepEqual(besides(v, [{ x: 3, y: 1 }]), { front: true, behind: false });
  assert.deepEqual(besides(v, [{ x: -3, y: 1 }]), { front: false, behind: true });
  assert.deepEqual(besides(v, [{ x: 0, y: 2.5 }]), { front: false, behind: false });
});

test('somebody on the way who was not known when it was made: it stands before them and asks for a new way', async () => {
  for (const lag of [4, 20]) {
    const car = new SimCar({ ...open, lag }, { x: 0.5, y: 0.5 }, Math.PI / 2), d = await plan(car, { x: 300.5, y: 0.5 });
    car.world.people = () => [{ x: 150.5, y: 0.5 }];
    const r = await driveWay(car.hands(), d.way, { maxMs: 60_000, pause: car.pause, people: async () => (car.x > 60 ? car.world.people!(car.tick) : []) });
    assert.equal(r.again, true);
    assert.deepEqual(r.person, { x: 150.5, y: 0.5 });
    assert.equal(car.ran.ticks, 0, `lag ${lag}`);
    assert.ok(Math.abs(car.v) < 0.01 && car.x > 100, String(car.x));
    assert.equal(car.down.size, 0);
  }
});

test('a look for people that fails ends the drive with its error and no key held', async () => {
  const car = new SimCar(open, { x: 0.5, y: 0.5 }, Math.PI / 2), d = await plan(car, { x: 300.5, y: 0.5 });
  await assert.rejects(driveWay(car.hands(), d.way, { maxMs: 60_000, pause: car.pause, people: async () => { if (car.x > 60) throw new Error('people not read'); return []; } }), /people not read/);
  assert.equal(car.down.size, 0);
});

test('until: it brakes to a stand once it holds; also: a second decision goes out with every look until then', async () => {
  const car = new SimCar(open, { x: 0.5, y: 0.5 }, Math.PI / 2), d = await plan(car, { x: 300.5, y: 0.5 });
  let looks = 0;
  const r = await driveWay(car.hands(), d.way, { maxMs: 60_000, pause: car.pause, until: async () => car.x > 100, also: (v) => { looks++; return v.position.x > 50 && v.position.x < 51 ? [{ op: 'key', key: 'Space', down: true }, { op: 'key', key: 'Space', down: false }] : []; } });
  assert.deepEqual([r.ok, r.ended], [false, true]);
  assert.ok(car.x > 100 && car.x < 140 && Math.abs(car.v) < 0.01, String(car.x));
  assert.ok(looks > 50);
  assert.ok(car.sent.some((s) => s.key === 'Space'));
  assert.equal(car.down.size, 0);
});

/** The tank's brake as measured on 2.1.28: 5.4 tiles/s2 from full speed to a stand, 1.3 of it the friction. */
const TANK_WORLD: World = { solid: () => false, name: 'tank', rot: 0.0035, brake: 0.00114 };
test('a tank at full speed stands before somebody it sees 40 tiles ahead, and at the end of its way; standStill waits until it stands', async () => {
  const car = new SimCar({ ...TANK_WORLD }, { x: 0.5, y: 0.5 }, Math.PI / 2), d = await plan(car, { x: 300.5, y: 0.5 }, TANK);
  let top = 0;
  car.onTick = () => { top = Math.max(top, car.v * 60); };
  car.world.people = () => [{ x: 150.5, y: 0.5 }];
  const r = await driveWay(car.hands(), d.way, { maxMs: 60_000, pause: car.pause, people: async () => (car.x > 105 ? car.world.people!(car.tick) : []) });
  assert.ok(top > 14, String(top));
  assert.deepEqual(r.person, { x: 150.5, y: 0.5 });
  assert.equal(car.ran.ticks, 0, `touched at ${car.ran.speed} tiles/s`);
  assert.ok(Math.abs(car.v) < 0.01, String(car.v));
  const end = new SimCar({ ...TANK_WORLD }, { x: 0.5, y: 0.5 }, Math.PI / 2), way = await plan(end, { x: 200.5, y: 0.5 }, TANK);
  const e = await driveWay(end.hands(), way.way, { maxMs: 60_000, pause: end.pause });
  assert.ok(e.ok && Math.abs(end.x - way.way.at(-1)!.x) < 2.5, `${end.x} for ${way.way.at(-1)!.x}`);
});

test('a way that ends where it begins is driven once round; another way given on the drive is followed with no stop between', async () => {
  const ring = Array.from({ length: 160 }, (_, i) => ({ x: 25 - 25 * Math.cos(i * Math.PI / 80), y: -25 * Math.sin(i * Math.PI / 80), v: i === 159 ? 0 : 6 }));
  const car = new SimCar(open, { x: 0, y: 0 }, 0);
  const r = await driveWay(car.hands(), ring, { maxMs: 60_000, pause: car.pause });
  assert.ok(r.ok && r.tiles > 130, JSON.stringify(r));
  const two = new SimCar(open, { x: 0.5, y: 0.5 }, Math.PI / 2), d = await plan(two, { x: 300.5, y: 0.5 });
  let least = Infinity, given = false;
  two.onTick = () => { if (two.x > 100 && two.y < 100) least = Math.min(least, two.v * 60); };
  const turnAt = Array.from({ length: 200 }, (_, i) => ({ x: i < 40 ? 120 + i : 160, y: i < 40 ? 0.5 : i - 39, v: i === 199 ? 0 : 10 }));
  const s = await driveWay(two.hands(), turnAt.length ? d.way : [], { maxMs: 60_000, pause: two.pause, next: () => { if (given || two.x < 119) return undefined; given = true; return turnAt; } });
  assert.ok(s.ok && given && Math.abs(two.x - 160) < 2 && Math.abs(two.y - 160) < 3, `${two.x},${two.y} ${s.reason}`);
  assert.ok(least > 4, String(least));
});
