// A car and the land nobody has seen: what the answer says of the way, which way is preferred, how fast it goes there, and that it turns back when enemies come after it.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { driveTo, FOLLOWERS, LATE_MS } from '../../src/routines/drive-to.ts';
import { planDrive, CAR } from '../../src/drive-path.ts';
import { BLOCK } from '../../src/wayfind.ts';
import { useKnown } from '../../src/threats.ts';
import type { Danger } from '../../src/safe-route.ts';
import type { Pos } from '../../src/senses.ts';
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
const chunk = (n: number) => Math.floor(n / 32), sees = (p: Pos) => Math.abs(chunk(p.x) - chunk(car.x)) <= 2 && Math.abs(chunk(p.y) - chunk(car.y)) <= 2;
/** Dark where dark() says, until the car has come within 2 chunks. */
const darkness = (dark: (x: number, y: number) => boolean) => { const seen = new Set<string>(); return (x: number, y: number) => { if (!dark(x, y)) return false; const k = `${chunk(x)},${chunk(y)}`; if (sees({ x, y })) seen.add(k); return !seen.has(k); }; };
/** n biters that come out of the land beside the way and run at the car (14 tiles/s, medium ones) once it is so many tiles past them; bite: health a tick they take from it, each. */
function pack(at: Pos, n: number, past: number, bite = 0.3) {
  let units = Array.from({ length: n }, (_, i) => ({ x: at.x + i, y: at.y })), awake = false, bitten = 0;
  return {
    step() {
      awake ||= car.x > at.x + past;
      if (awake) units = units.map((u) => { const d = dist(u, car); if (d < 2) { car.health -= bite; bitten++; return u; } return { x: u.x + ((car.x - u.x) / d) * 14.4 / 60, y: u.y + ((car.y - u.y) / d) * 14.4 / 60 }; });
    },
    world: { units: () => (awake ? units.filter(sees) : []), mob: () => awake && units.some((u) => sees(u) && dist(u, car) <= 25) } as Partial<World>, get awake() { return awake; }, get bitten() { return bitten; }, closest: () => Math.min(...units.map((u) => dist(u, car))),
  };
}

test('kit, 2026-12-24: 6 enemies come after the car on its way into the dark, too few for a crowd: it turns back and ends safe on its way home', async () => {
  const p = pack({ x: 160, y: -30 }, 6, 10);
  car = new SimCar({ solid: () => false, uncharted: darkness((x) => x > 130), ...p.world }, { x: 0.5, y: 0.5 }, Math.PI / 2);
  const h = car.hands(), logs: string[] = [];
  let most = 0;
  known(h, [], [{ x: -600, y: 0 }]);
  car.onTick = () => { p.step(); most = Math.max(most, car.x); };
  const r = await driveTo(h, { x: 700.5, y: 0.5 }, { log: (l) => logs.push(l) }) as any;
  assert.ok(p.awake);
  assert.equal(r.ok, false, JSON.stringify([r, logs]));
  assert.match(r.reason, /^turned back from 6 enemies that came after it at .*: the way on leads through land nobody has seen; at/);
  assert.match(r.next, /over known land, place by place, or take a tank \(2000 health, a car has 450\)/);
  assert.ok(most < 420, String(most));
  assert.ok(car.x < 130 && p.closest() > 64, `${car.x}, the nearest ${p.closest()}: ${JSON.stringify(logs)}`);
  assert.ok(car.health > 225, String(car.health));
  assert.equal(car.seated, true);
  assert.equal(car.down.size, 0);
});

test('one bite on the way into the dark turns it back; a jolt with nobody about does not, nor fewer than a crowd behind it that do not bite', async () => {
  const run = async (n: number, hit: number) => {
    car = new SimCar({ solid: () => false, uncharted: darkness((x) => x > 130), units: () => (n ? Array.from({ length: n }, (_, i) => ({ x: car.x - 30 - i, y: car.y })) : []) }, { x: 0.5, y: 0.5 }, Math.PI / 2);
    const h = car.hands();
    let done = false;
    known(h);
    car.onTick = () => { if (!done && car.x > 110) { done = true; car.health -= hit; } if (car.x < 90 && done) car.world.units = undefined; };
    return await driveTo(h, { x: 400.5, y: 0.5 }) as any;
  };
  assert.match((await run(1, 5)).reason, /^turned back from 1 enemies/);
  assert.equal((await run(0, 40)).ok, true);
  assert.equal((await run(FOLLOWERS - 1, 0)).ok, true);
  assert.match((await run(FOLLOWERS, 0)).reason, /^turned back from 4 enemies/);
});

/** 4 enemies stay 30 tiles behind the car from second from on, which rolls at most top tiles a tick. */
const chased = async (turrets: Pos[], from: number, maxSeconds: number, top: number, nests: Danger[] = []) => {
  const start = 1000 + from * 60;
  car = new SimCar({ solid: () => false, uncharted: darkness((x) => x > 300), units: () => (car.tick < start ? [] : Array.from({ length: FOLLOWERS }, (_, i) => ({ x: car.x - 30 * Math.sign(Math.sin(car.heading)) - i, y: car.y }))) }, { x: 0.5, y: 0.5 }, Math.PI / 2);
  const h = car.hands();
  known(h, nests, turrets);
  car.onTick = () => { car.v = Math.min(car.v, top); };
  const r = await driveTo(h, { x: 700.5, y: 0.5 }, { maxSeconds }) as any;
  return { r, seconds: (car.tick - 1000) / 60 };
};
test('turned back after the time of the call was over and chased all the way: the last limit ends it, seated, and says that no safe place came', async () => {
  const { r, seconds } = await chased([{ x: -1300, y: 0 }], 10, 1, 0.15, Array.from({ length: 36 }, (_, i) => ({ x: i * 60 - 1300, y: 70, worm: false }))); // no safe place beside the nests
  assert.match(r.reason, /^turned back from 4 enemies/, JSON.stringify(r));
  assert.equal(r.ended, true);
  assert.match(r.note, /no safe place came in 120 s/);
  assert.equal(car.seated, true);
  assert.equal(car.down.size, 0);
  assert.ok(seconds > 1 + LATE_MS / 1000 + 3, `${seconds}: the seconds for a safe place count from the turn`);
});
test('turned back: to the nearest loaded turrets of the team; those over 1500 tiles off do not count, then to where the call began', async () => {
  const west = await chased([{ x: -900, y: 0 }, { x: -260, y: 40 }], 5, 240, 1);
  assert.ok(dist(car, { x: -260, y: 40 }) < 30, `${car.x},${car.y} ${JSON.stringify(west.r)}`);
  const home = await chased([{ x: -1700, y: 0 }], 5, 240, 1);
  assert.ok(dist(car, { x: 0, y: 0 }) < 30, `${car.x},${car.y} ${JSON.stringify(home.r)}`);
});

test('over known land it does not turn back: it is faster than they are', async () => {
  const p = pack({ x: 160, y: -40 }, 6, 10);
  car = new SimCar({ solid: () => false, ...p.world }, { x: 0.5, y: 0.5 }, Math.PI / 2);
  const h = car.hands();
  known(h);
  car.onTick = () => p.step();
  const r = await driveTo(h, { x: 700.5, y: 0.5 }) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(p.awake);
});

test('the dry run says how much of the way lies in the dark and past which nests it leads', async () => {
  car = new SimCar({ solid: () => false, uncharted: (x) => x > 200 }, { x: 0.5, y: 0.5 }, Math.PI / 2);
  let h = car.hands();
  known(h, [{ x: 100, y: 60, worm: false }, { x: 106, y: 64, worm: true }]);
  const r = await driveTo(h, { x: 300.5, y: 0.5 }, { dryRun: true }) as any;
  const dark = /(\d+) of its (\d+) tiles lead through land nobody has seen: nests there are not known/.exec(r.note);
  assert.ok(dark && +dark[1]! > 85 && +dark[1]! < 105, r.note);
  assert.match(r.note, /it passes nests: 10\d,6\d at (5\d|60) tiles/);
  car = new SimCar({ solid: () => false }, { x: 0.5, y: 0.5 }, Math.PI / 2);
  h = car.hands();
  known(h);
  assert.doesNotMatch((await driveTo(h, { x: 300.5, y: 0.5 }, { dryRun: true }) as any).note, /nobody has seen|passes nests/);
});

test('known land is preferred to a shorter way through the dark, also at 1.8 times its length', async () => {
  // A dark strip between here and there, with a known way round it.
  const read = (round: number) => async (bx: number, by: number) => { let s = ''; for (let y = by * BLOCK; y < (by + 1) * BLOCK; y++) for (let x = bx * BLOCK; x < (bx + 1) * BLOCK; x++) s += x > 60 && x < 240 && y < round ? '?' : '0'; return s; };
  // Without the extra price of the dark, its lower speed alone (12 against about 25 tiles/s) would not be worth this way round.
  const short = await planDrive(read(170), { x: 0.5, y: 0.5 }, { x: 300.5, y: 0.5 }, CAR);
  assert.ok(short.ok && !short.way.some((p) => p.dark && p.y < 167) && short.tiles > 500, JSON.stringify(short.ok && [short.tiles, short.way.filter((p) => p.dark).map((p) => [Math.round(p.x), Math.round(p.y)])]));
  const none = await planDrive(read(10_000), { x: 0.5, y: 0.5 }, { x: 300.5, y: 0.5 }, CAR);
  assert.ok(none.ok && none.way.some((p) => p.dark), 'nothing else is left: through it');
});

test('dark land that shows free is driven at the speed of open land: faster than a medium biter (14.4 tiles/s)', async () => {
  car = new SimCar({ solid: () => false, uncharted: darkness((x) => x > 100) }, { x: 0.5, y: 0.5 }, Math.PI / 2);
  const speeds: number[] = [], h = car.hands();
  known(h);
  car.onTick = () => { if (car.x > 200 && car.x < 420) speeds.push(car.v * 60); };
  const r = await driveTo(h, { x: 500.5, y: 0.5 }) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  const mean = speeds.reduce((a, b) => a + b, 0) / speeds.length;
  assert.ok(mean > 15.5, `${mean}; the simulated car does 18 at the most`);
});
