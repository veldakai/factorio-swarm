// No drive strands the agent: fuel for the whole way before it starts, the last time limit and a failure end it seated, and the way home leads round those that follow.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { crowdsOf, driveTo, FOLLOW_TILES, fuelFor, FUEL_MARGIN, LATE_MS, running } from '../../src/routines/drive-to.ts';
import { driveAway } from '../../src/routines/drive-away.ts';
import { useKnown } from '../../src/threats.ts';
import type { Danger } from '../../src/safe-route.ts';
import type { Pos } from '../../src/senses.ts';
import { Cancelled } from '../../src/cancel.ts';
import { SimCar, type World } from './drive-sim.ts';

let car: SimCar;
const real = globalThis.setTimeout, clock = Date.now;
before(() => {
  (globalThis as any).setTimeout = (f: () => void, ms?: number, ...a: unknown[]) => { if ((ms ?? 0) <= 700) { car?.run(ms ?? 0); return real(f, 0, ...a); } return real(f, ms, ...a); };
  Date.now = () => (car ? Math.round((car.tick * 1000) / 60) : clock());
});
after(() => { globalThis.setTimeout = real; Date.now = clock; });
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const known = (h: { bridge: object }, dangers: Danger[] = [], turrets: Pos[] = []) => useKnown(h.bridge, { dangers: async () => dangers, turrets: async () => turrets, allows: async () => undefined, noClearing: async () => false });
const FAR = { x: 950.5, y: 0.5 };
/** A tank that uses its fuel up, 0.01 MJ a tick. */
const tank = (coal: number, over: Partial<World> = {}) => { car = new SimCar({ solid: () => false, name: 'tank', burn: 0.01, bag: [], ...over }, { x: 0.5, y: 0.5 }, Math.PI / 2); car.fuel = coal; const h = car.hands(); known(h); return h; };

test('a tank with 3 coal and 950 tiles to go is fuelled first, seated, from the bag or the trunk, and arrives', async () => {
  for (const over of [{ bag: [{ name: 'coal', count: 50 }] }, { trunk: [{ name: 'coal', count: 40 }] }] as Partial<World>[]) {
    const r = await driveTo(tank(3, over), FAR) as any;
    assert.ok(r.ok, JSON.stringify(r));
    assert.ok(dist(car, FAR) < 10, String(car.x));
    assert.equal(car.hits, 0);
  }
  tank(0, { bag: [{ name: 'coal', count: 50 }] });
  const r = await driveTo(car.hands(), FAR) as any;
  assert.ok(r.ok, `empty, seated, 50 coal in the bag: ${JSON.stringify(r)}`);
});

test('fuel that does not reach: it says how much is missing and presses nothing; a dry run says it too', async () => {
  const h = tank(3, { bag: [{ name: 'wood', count: 2 }] });
  const r = await driveTo(h, FAR) as any;
  assert.equal(r.ok, false);
  const [, takes, has, missing] = /tiles take (\d+) coal, .* hold as much as (\d+): (\d+) coal are missing/.exec(r.reason)!.map(Number);
  assert.deepEqual([has, missing], [4, takes! - 4]);
  assert.ok(takes! >= 10 && takes! <= 25, String(takes));
  assert.match(r.next, /put it into your bag or the trunk, then drive_to again/);
  assert.equal(car.sent.length, 0);
  assert.match((await driveTo(h, FAR, { dryRun: true }) as any).note, /coal are missing/);
});

test('at the place already with one coal left it is not refused for want of fuel: it gets out', async () => {
  const r = await driveTo(tank(1), { x: 3.5, y: 0.5 }) as any;
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(car.seated, false);
});

test('a stop or a failed read while it is fuelled: it stays seated with 14 enemies 84 tiles off, and gets out only under loaded turrets of the team', async () => {
  const units = () => Array.from({ length: 14 }, (_, i) => ({ x: i % 3, y: 84 }));
  for (const error of [new Error('senses: broken'), new Cancelled('chat')]) for (const [turrets, seated] of [[[], true], [[{ x: 18, y: 0.5 }], false]] as [Pos[], boolean][]) {
    tank(3, { bag: [{ name: 'coal', count: 50 }], units });
    const h = car.hands({ putInSlot: async () => { throw error; } });
    known(h, [], turrets);
    const r = await driveTo(h, FAR) as any;
    assert.equal(r.ok, false);
    assert.match(r.reason, /broken|chat line/);
    assert.equal(car.seated, seated, JSON.stringify(r));
    if (seated) { assert.match(r.note, /you still sit in the tank/); assert.match(r.next, /the same call goes on from here; walk_to gets out/); }
    assert.equal(car.down.size, 0);
  }
});

test('the fuel cannot be put in: who sat in the tank stays in it, who got in for the drive gets out again', async () => {
  for (const sat of [true, false]) {
    tank(3, { bag: [{ name: 'coal', count: 50 }] });
    car.seated = sat;
    const h = car.hands({ putInSlot: async () => ({ ok: false, reason: 'the slot is blocked' }) });
    known(h);
    const r = await driveTo(h, FAR) as any;
    assert.match(r.reason, /the fuel does not reach.*what you carry could not all be put in: the slot is blocked/);
    assert.equal(car.seated, sat);
    assert.equal(/you still sit in the tank/.test(r.note ?? ''), sat);
  }
});

test('a longer way shows up under way and the fuel does not reach any more: it stops seated with some left and says so', async () => {
  const seen = new Set<string>(), k = (x: number, y: number) => `${Math.floor(x / 32)},${Math.floor(y / 32)}`;
  const h = tank(30, { uncharted: (x, y) => { if (x < 640) return false; if (Math.hypot(x - car.x, y - car.y) < 80) seen.add(k(x, y)); return !seen.has(k(x, y)); }, water: (x, y) => x > 700 && x < 704 && Math.abs(y) < 260 });
  let less = false;
  car.onTick = () => { if (!less && car.x > 600) { less = true; car.fuel = 3; } };
  const r = await driveTo(h, FAR) as any;
  assert.match(r.reason, /^the fuel does not reach any more: \d+ tiles are left to drive/, JSON.stringify(r));
  assert.match(r.next, /drive_to a nearer place where there is coal, or back \(it began at/);
  assert.ok(car.fuel > 0);
});

test('fuel for a way: power, seconds and half more; a car takes a quarter of a tank', () => {
  const way = Array.from({ length: 101 }, (_, i) => ({ x: i * 10, y: 0, v: 20 }));
  assert.ok(Math.abs(fuelFor('tank', way) - 0.6 * 65 * FUEL_MARGIN) < 1e-9);
  assert.equal(fuelFor('tank', way.slice(0, 1)), 0);
  assert.ok(Math.abs(fuelFor('car', way) - fuelFor('tank', way) / 4) < 1e-9);
});

test('away from enemies with an empty tank and coal in the trunk: fuelled and gone', async () => {
  const h = tank(0, { trunk: [{ name: 'coal', count: 300 }], units: () => [{ x: -60, y: 0 }] });
  const r = await driveAway(h) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(car.x > 5 && car.fuel > 0, `${car.x}, ${car.fuel} coal`);
});

test('the last time limit comes before a safe place: it leaves the way for one, ends seated, says so, and the same call goes on', async () => {
  car = new SimCar({ solid: () => false }, { x: 0.5, y: 0.5 }, Math.PI / 2);
  const h = car.hands();
  known(h, Array.from({ length: 40 }, (_, i) => ({ x: i * 60, y: 70, worm: false })));
  let slow = true;
  car.onTick = () => { if (slow) car.v = Math.min(car.v, 0.15); };
  const from = car.tick, r = await driveTo(h, { x: 1400.5, y: 0.5 }, { maxSeconds: 6 }) as any;
  assert.equal(r.ended, true, JSON.stringify(r));
  assert.match(r.reason, /^the time for this call ran out at/);
  assert.match(r.note, /drove back from the enemies there, to .*you still sit in the car/);
  assert.match(r.next, /the same call goes on from here/);
  assert.equal(car.seated, true);
  assert.ok((car.tick - from) / 60 < 6 + LATE_MS / 1000 + 30, String((car.tick - from) / 60));
  slow = false;
  const on = await driveTo(h, { x: 1400.5, y: 0.5 }) as any;
  assert.ok(on.ok, JSON.stringify(on));
});

test('after its own failure it stays seated with 14 enemies 84 tiles off, gets out where nobody is, and says when the fuel is gone', async () => {
  const stuck = async (over: Partial<World>, dry = false) => {
    car = new SimCar({ solid: () => false, ...over }, { x: 0.5, y: 0.5 }, Math.PI / 2);
    let hidden = false;
    if (!dry) car.world.solid = (x) => x === 150 && hidden;
    car.onTick = () => { hidden = true; if (dry && car.x > 100) { car.fuel = 0; car.burning = 0; } };
    const h = car.hands(), raw = h.bridge.raw;
    known(h);
    h.bridge.raw = async (r: any) => { if (!r.code.includes('table.concat(cell)')) return raw(r); hidden = false; const x = await raw(r); hidden = true; return x; };
    return await driveTo(h, { x: 300.5, y: 0.5 }) as any;
  };
  const crowd = { units: (c: SimCar) => Array.from({ length: 14 }, (_, i) => ({ x: c.x + 5 + i % 3, y: c.y + 84 })) };
  const r = await stuck(crowd);
  assert.match(r.reason, /stuck/);
  assert.equal(car.seated, true, JSON.stringify(r));
  assert.match(r.note, /you still sit in the car/);
  assert.match(r.next, /walk_to, which gets out/);
  await stuck({});
  assert.equal(car.seated, false);
  const dry = await stuck({ ...crowd, bag: [], burn: 0.0025 }, true);
  assert.match(dry.reason, /the fuel ran out/);
  assert.equal(car.seated, true);
  assert.match(dry.note, /you still sit in the car.*it has no fuel/);
  assert.match(dry.next, /mine coal or bring some/);
});

test('crowds are kept apart: a place each, never the empty middle between two', () => {
  const two = crowdsOf([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 200, y: 0 }, { x: 20, y: 0 }]);
  assert.deepEqual(two.map((c) => [c.x, c.units]), [[10, 3], [200, 1]]);
});

test('a tank followed by one crowd, a second one before it: it goes on home round them, not to and fro between the two', async () => {
  const chunk = (n: number) => Math.floor(n / 32), sees = (p: Pos) => Math.abs(chunk(p.x) - chunk(car.x)) <= 2 && Math.abs(chunk(p.y) - chunk(car.y)) <= 2;
  const crowd = (at: Pos, wake: number) => ({ at, wake, awake: false, units: Array.from({ length: 32 }, (_, i) => ({ x: at.x + (i % 8), y: at.y + Math.floor(i / 8) })) });
  const crowds = [crowd({ x: 260, y: 0 }, 80), crowd({ x: 330, y: 75 }, 60), crowd({ x: 330, y: -75 }, 60)];
  const all = () => crowds.flatMap((c) => c.units).filter(sees);
  car = new SimCar({ solid: () => false, name: 'tank', rot: 0.0035, units: all, mob: () => all().some((u) => dist(u, car) <= 10) }, { x: 0.5, y: 0.5 }, Math.PI / 2);
  car.health = 2000;
  const h = car.hands(), logs: string[] = [];
  known(h, [], [{ x: 900, y: 0 }]);
  let turns = 0, east = true, bites = 0;
  car.onTick = () => {
    for (const c of crowds) {
      c.awake ||= dist(c.at, car) < c.wake;
      if (c.awake) c.units = c.units.map((u) => { const d = dist(u, car); if (d < 2) { bites++; car.health -= 0.3; return u; } return { x: u.x + ((car.x - u.x) / d) * 0.2, y: u.y + ((car.y - u.y) / d) * 0.2 }; }); // 12 tiles/s
    }
    const goes = Math.sin(car.heading) * car.v;
    if (Math.abs(goes) > 0.05 && goes > 0 !== east) { east = !east; turns++; }
  };
  const r = await driveTo(h, { x: 900.5, y: 0.5 }, { log: (l) => logs.push(l) }) as any;
  assert.ok(r.ok, JSON.stringify([r, logs]));
  assert.equal(turns, 2, JSON.stringify(logs)); // away from the first and on again
  assert.ok(car.health > 1300, `${car.health} after ${bites} bites`);
});

test('biters that ran after it on the way are told at its end: more than 5 of them, not those that stand at a nest, not beside loaded turrets', async () => {
  const run = async (n: number, o: { stand?: boolean; turrets?: Pos[] } = {}) => {
    let units = Array.from({ length: n }, (_, i) => ({ x: 60 + (i % 6) * 1.5, y: 45 + Math.floor(i / 6) * 1.5 }));
    car = new SimCar({ solid: () => false, name: 'tank', rot: 0.0035, units: () => units.filter((u) => dist(u, car) <= 96) }, { x: 0.5, y: 0.5 }, Math.PI / 2);
    const h = car.hands();
    known(h, [], o.turrets);
    car.onTick = () => { if (!o.stand && car.x > 90) units = units.map((u) => { const d = dist(u, car); return d < 2 ? u : { x: u.x + ((car.x - u.x) / d) * 0.2, y: u.y + ((car.y - u.y) / d) * 0.2 }; }); }; // 12 tiles/s
    const r = await driveTo(h, { x: 600.5, y: 0.5 }) as any;
    assert.ok(r.ok, JSON.stringify(r));
    return r;
  };
  const r = await run(36), n = Number(/^(\d+) follow you: go on at once, or stop only beside loaded turrets/.exec(r.note ?? '')?.[1]);
  assert.ok(n > 25 && n <= 36, JSON.stringify(r));
  assert.match(r.next, /drive_to on at once/);
  for (const [k, o] of [[5, {}], [36, { stand: true }], [36, { turrets: [{ x: 600, y: 5 }] }]] as const) assert.doesNotMatch(JSON.stringify(await run(k, o as never)), /follow you/, JSON.stringify([k, o]));
});

test('who runs after it: a crowd as fast as the tank counts, one farther than 100 tiles or running elsewhere does not', () => {
  const was = [{ x: -40, y: 0 }, { x: -44, y: 0 }], ran = (dx: number, dy: number) => was.map((u) => ({ x: u.x + dx, y: u.y + dy }));
  assert.equal(running(ran(14, 0), { x: 14, y: 0 }, was, 1), 2);
  assert.equal(running(ran(0, 14), { x: 14, y: 0 }, was, 1), 0);
  assert.equal(running(ran(2, 0), { x: 14, y: 0 }, was, 1), 0, 'they wander');
  assert.equal(running(ran(14, 0), { x: -29.5 + FOLLOW_TILES, y: 0 }, was, 1), 1, 'the nearer at 96.5, the other at 100.5');
});
