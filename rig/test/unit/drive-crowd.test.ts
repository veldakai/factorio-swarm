// No drive ends among its followers or beside a nest: every end of drive_to, a crowd that holds a standing vehicle fast, and the way out of one.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { driveTo, followersOn, JOIN_SPEED, turnsOnto } from '../../src/routines/drive-to.ts';
import { driveAway } from '../../src/routines/drive-away.ts';
import { bodyOf, driveWay } from '../../src/drive.ts';
import { speeds } from '../../src/drive-path.ts';
import { quickWay } from '../../src/escape.ts';
import { useKnown } from '../../src/threats.ts';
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
const chunk = (n: number) => Math.floor(n / 32), sees = (p: Pos) => Math.abs(chunk(p.x) - chunk(car.x)) <= 2 && Math.abs(chunk(p.y) - chunk(car.y)) <= 2;
const HOME = { x: 0.5, y: 0.5 }, NEST = Array.from({ length: 17 }, (_, i) => ({ x: 685 + (i % 5) * 5, y: -8 + Math.floor(i / 5) * 5 }));

/** A crowd that runs at the vehicle at 14 tiles/s once it wakes, bites it, and holds it fast when it is slow among them. */
class Crowd {
  units: Pos[]; awake = false; held = 0; readonly wake: () => boolean;
  constructor(at: Pos, n: number, wake: () => boolean) { this.wake = wake; this.units = Array.from({ length: n }, (_, i) => ({ x: at.x + (i % 10) * 1.5, y: at.y + Math.floor(i / 10) * 1.5 })); }
  step() {
    this.awake ||= this.wake();
    if (!this.awake) return;
    this.units = this.units.map((u) => { const d = dist(u, car); if (d < 2.2) { car.health -= car.world.name === 'tank' ? 0.03 : 0.3; return u; } return { x: u.x + ((car.x - u.x) / d) * 14 / 60, y: u.y + ((car.y - u.y) / d) * 14 / 60 }; });
    // Those before its nose hold it, while it is slow.
    const f = { x: Math.sin(car.heading) * Math.sign(car.v || 1), y: -Math.cos(car.heading) * Math.sign(car.v || 1) };
    if (Math.abs(car.v) < 0.05 && this.units.filter((u) => dist(u, car) < 2.6 && (u.x - car.x) * f.x + (u.y - car.y) * f.y > 0.8).length >= 3) { car.v = 0; this.held++; }
    if (car.health <= 0) car.seated = false;
  }
  near = (tiles: number) => this.units.filter((u) => dist(u, car) <= tiles).length;
}
type Scene = { crowd?: Crowd; vehicle?: 'tank' | 'car'; world?: Partial<World>; turrets?: Pos[]; to?: Pos; max?: number; tick?: () => void; /** A wall across at this x that no map shows. */ wall?: number };
/** Turrets shoot: every 4 ticks one enemy within their 18 tiles is dead. */
const shoot = (s: Scene) => { if (car.tick % 4 || !s.crowd) return; const i = s.crowd.units.findIndex((u) => s.turrets?.some((t) => dist(t, u) <= 18)); if (i >= 0) s.crowd.units.splice(i, 1); };
/** One drive, and how slow it was between the turn and its end. */
async function go(s: Scene) {
  const name = s.vehicle ?? 'tank', logs: string[] = [];
  car = new SimCar({ solid: () => false, name, ...(name === 'tank' ? { rot: 0.0035 } : {}), units: () => s.crowd?.units.filter(sees) ?? [], mob: () => (s.crowd?.near(25) ?? 0) > 0, ...s.world }, HOME, Math.PI / 2);
  car.health = name === 'tank' ? 2000 : 450;
  const h = car.hands(), raw = h.bridge.raw;
  let looks = false;
  if (s.wall !== undefined) {
    car.world.solid = (x) => x === s.wall && !looks;
    h.bridge.raw = async (r: any) => { if (!r.code.includes('table.concat(cell)')) return raw(r); looks = true; const x = await raw(r); looks = false; return x; };
  }
  useKnown(h.bridge, { dangers: async () => [], turrets: async () => s.turrets ?? [], allows: async () => undefined, noClearing: async () => false });
  const stops: Pos[] = [];
  let turned = false, far = 0, health = car.health;
  car.onTick = () => { s.crowd?.step(); shoot(s); s.tick?.(); far = Math.max(far, car.x); if (turned && Math.abs(car.v) < 0.01) stops.push({ x: car.x, y: car.y }); health = Math.min(health, car.health); };
  const r = await driveTo(h, s.to ?? { x: 700.5, y: 0.5 }, { ...(s.max ? { maxSeconds: s.max } : {}), log: (l) => { logs.push(l); if (/^turned/.test(l)) turned = true; if (/ended early/.test(l)) turned = false; } }) as any;
  assert.equal(car.down.size, 0, 'no key is held');
  const stood = stops.filter((p) => dist(p, car) > 20).length; // where it ends it may stand
  return { r, logs, stood, far, health, why: JSON.stringify([r, logs, Math.round(car.x), Math.round(car.y), Math.round(car.health)]) };
}
/** Where a call may end: under loaded turrets, or with no nest within 80 tiles and at most 5 near. */
const safe = (s: Scene, nests: Pos[] = []) => (s.turrets ?? []).some((t) => dist(t, car) <= 18) || ((s.crowd?.near(64) ?? 0) <= 5 && nests.every((n) => dist(n, car) > 80));
const behindAt = (x: number) => () => car.x > x;

test('juno, 2026-12-24: a nest of 17 at the place, 30 behind the tank: it turns when it sees the nest, never stands, and ends at the turrets at home', async () => {
  const s: Scene = { crowd: new Crowd({ x: 300, y: 50 }, 30, behindAt(350)), world: { fogged: NEST }, turrets: [HOME] };
  const { r, stood, far, health, why } = await go(s);
  assert.match(r.reason, /^turned away: a new nest at 6\d\d,-?\d \(1\d spawners\) is less than 45 tiles from the place at/, why);
  assert.ok(safe(s, NEST), why);
  assert.ok(far < 685 - 30, why);
  assert.equal(stood, 0, why);
  assert.ok(health > 1500, why);
  assert.match(r.note, /drove back from the enemies there, to/);
});

test('119 behind the tank: it turns home long before the place; 40 do not turn it, 41 do; 15 and 16 for a car', async () => {
  const s: Scene = { crowd: new Crowd({ x: 200, y: 40 }, 119, behindAt(230)), turrets: [HOME] };
  const { r, far, stood, why } = await go(s);
  assert.match(r.reason, /^turned home: \d+ enemies come after it, more than a tank stands where it stops; at/, why);
  assert.match(r.next, /stay among loaded turrets/);
  assert.ok(far < 500 && safe(s) && stood === 0 && car.health > 1500, why);
  for (const [vehicle, n, turns] of [['tank', 40, false], ['tank', 41, true], ['car', 15, false], ['car', 16, true]] as const) {
    const one: Scene = { vehicle, crowd: new Crowd({ x: 0, y: 0 }, 0, () => true), to: { x: 1400.5, y: 0.5 }, turrets: [HOME, { x: 1400, y: 5 }] };
    one.turrets = [HOME];
    // They keep 45 to 60 tiles behind it, each apart.
    one.crowd!.step = () => { one.crowd!.units = car.x > 150 && car.x < 1000 && Math.sin(car.heading) > 0.5 ? Array.from({ length: n }, (_, i) => ({ x: car.x - 45 - (i % 3) * 5, y: (i - n / 2) * 0.8 })) : []; };
    one.tick = () => { car.v = Math.min(car.v, 0.25); }; // no faster than they are
    const x = await go(one);
    assert.equal(/^turned home: /.test(x.r.reason ?? ''), turns, `${vehicle} ${n}: ${x.why}`);
  }
});

test('120 behind the tank: the way home is joined at speed, not in a turn on the spot, and it ends when the turrets have shot all but a few', async () => {
  const s: Scene = { crowd: new Crowd({ x: 200, y: 40 }, 120, behindAt(230)), turrets: [HOME] };
  let slowest = Infinity, joined = 0;
  s.tick = () => { if (joined && car.tick > joined && s.crowd!.near(20) > 5) slowest = Math.min(slowest, car.v * 60); if (!joined && s.crowd!.awake && car.x < 255 && Math.sin(car.heading) < -0.5) joined = car.tick; };
  const { r, why } = await go(s);
  assert.match(r.reason, /^turned home: 1\d\d enemies/, why);
  assert.ok(joined && slowest > 8, `${slowest} tiles/s ${why}`);
  assert.ok(s.crowd!.near(64) <= 5 && car.health > 1500, why);
});

test('no turn onto the way home is slow with followers near, and none leads through what is closed', async () => {
  const back = Array.from({ length: 300 }, (_, i) => ({ x: 300 - i, y: 0 }));
  const at = { position: { x: 300, y: 0 }, heading: Math.PI / 2 }, turns = await turnsOnto('tank', at, back, async () => true);
  assert.ok(turns.length >= 2);
  assert.ok(turns.some((t) => t.some((p) => p.y > 5)) && turns.some((t) => t.some((p) => p.y < -5)), 'to either side');
  const wood = await turnsOnto('tank', at, back, async (p) => p.y < 5); // trees on the right
  assert.ok(wood.length && wood.every((t) => t.every((p) => p.y < 5)));
  assert.deepEqual(await turnsOnto('tank', at, back, async () => false), []);
  const pace = (line: Pos[]) => speeds(line, bodyOf('tank'), () => ({ v: 17 })), behind = [{ x: 285, y: 0 }];
  assert.ok(followersOn(pace([{ x: 299, y: 0 }, ...back]), 17, behind).least < JOIN_SPEED, 'the bare join turns on the spot');
  assert.ok(turns.some((t) => followersOn(pace(t), 17, behind).least >= JOIN_SPEED));
  assert.equal(followersOn(pace(back), 17, []).least, Infinity);
});

test('30 biters at a tank 10 tiles from a turret: it leaves, more than 100 tiles', async () => {
  const crowd = new Crowd({ x: -4, y: -30 }, 30, () => true);
  car = new SimCar({ solid: () => false, name: 'tank', rot: 0.0035, units: () => crowd.units.filter(sees), mob: () => crowd.near(25) > 0 }, HOME, Math.PI / 2);
  car.health = 1500;
  const h = car.hands();
  useKnown(h.bridge, { dangers: async () => [], turrets: async () => [{ x: 0, y: -10 }], allows: async () => undefined, noClearing: async () => false });
  let far = 0;
  car.onTick = () => { crowd.step(); far = Math.max(far, dist(car, HOME)); };
  car.run(3000);
  assert.ok(crowd.near(10) === 30);
  await driveAway(h);
  assert.ok(far > 100 && car.health > 0, `${far} tiles, health ${car.health}`);
  assert.equal(car.down.size, 0);
});

test('away from a crowd: it keeps 42 tiles from a nest that only the team knows, from the first way on', async () => {
  const crowd = new Crowd({ x: 40, y: -7 }, 30, () => true), nest = { x: -70, y: 0 };
  car = new SimCar({ solid: () => false, name: 'tank', rot: 0.0035, units: () => crowd.units.filter(sees), mob: () => crowd.near(25) > 0 }, HOME, -Math.PI / 2);
  car.health = 2000;
  const h = car.hands();
  useKnown(h.bridge, { dangers: async () => [{ ...nest, worm: false }], turrets: async () => [], allows: async () => undefined, noClearing: async () => false });
  let near = Infinity;
  car.onTick = () => { crowd.step(); near = Math.min(near, dist(car, nest)); };
  await driveAway(h);
  assert.ok(near >= 42, `${near} tiles`);
});

test('two groups of 3 beside the way home: it keeps off them when more than 5 come after it', async () => {
  const s: Scene = { crowd: new Crowd({ x: 330, y: 70 }, 60, behindAt(300)), turrets: [HOME] }, groups = [{ x: 262, y: 12 }, { x: 262, y: -34 }];
  const three = groups.flatMap((g) => [0, 1, 2].map((i) => ({ x: g.x + i, y: g.y })));
  s.world = { units: () => [...s.crowd!.units, ...three].filter(sees) };
  let near = Infinity, back = false;
  s.tick = () => { back ||= s.crowd!.awake && Math.sin(car.heading) < 0; if (back) near = Math.min(near, ...three.map((u) => dist(u, car))); };
  const { r, why } = await go(s);
  assert.match(r.reason, /^turned home: /, why);
  assert.ok(near > 20, `${near} tiles ${why}`);
});

test('the answer says drove on when it ended farther from where it began than it turned', async () => {
  const s: Scene = { crowd: new Crowd({ x: 200, y: 40 }, 60, behindAt(230)), turrets: [{ x: 420, y: 90 }], to: { x: 1400.5, y: 0.5 } };
  const { r, why } = await go(s);
  assert.match(r.reason, /^turned home: /, why);
  assert.match(r.note, /drove on from the enemies there, to 4\d\d,/, why);
});

test('it does not go and stand at a place with 6 behind it; 5, or a place with loaded turrets, it drives to', async () => {
  const run = async (n: number, turrets: Pos[] = []) => { const s: Scene = { crowd: new Crowd({ x: 430, y: 30 }, n, behindAt(470)), turrets }; return { s, ...(await go(s)) }; };
  const six = await run(6);
  assert.match(six.r.reason, /^turned home before the place: 6 enemies come after it and no loaded turret stands there; at/, six.why);
  assert.ok(safe(six.s) && six.stood === 0, six.why);
  assert.equal((await run(5)).r.ok, true);
  assert.equal((await run(40, [{ x: 700, y: 5 }])).r.ok, true);
});

test('a car does not stand with 4 medium biters upon it, with 3 it does; those far behind do not count', async () => {
  const run = async (n: number, x: number) => { const s: Scene = { vehicle: 'car', crowd: new Crowd({ x, y: 42 }, n, behindAt(x)), to: { x: 500.5, y: 0.5 }, turrets: [HOME] }; return { s, ...(await go(s)) }; };
  const four = await run(4, 440);
  assert.match(four.r.reason ?? '', /^turned home before the place: 4 enemies come after it and no loaded turret stands there; at/, four.why);
  assert.ok(car.health > 300, four.why);
  assert.equal((await run(3, 440)).r.ok, true);
  const far = await run(5, 250);
  assert.equal(far.r.ok, true, far.why);
});

test('a car turns round at once before the first group of more than 3 ahead and drives home without a stop; 3 it passes, a tank passes 9', async () => {
  for (const [n, x, wake] of [[4, 300, 1e9], [9, 300, 1e9], [9, 300, 200], [30, 420, 300]] as const) {
    const s: Scene = { vehicle: 'car', crowd: new Crowd({ x, y: 5 }, n, behindAt(wake)), turrets: [HOME] };
    let near = Infinity;
    s.tick = () => { near = Math.min(near, ...s.crowd!.units.map((u) => dist(u, car))); };
    const { r, why, stood, far } = await go(s);
    assert.match(r.reason, new RegExp(`^turned home: \\d+ enemies ahead at \\d+,\\d+, more than a car gets past; at`), why);
    assert.match(r.next, /^take the tank .*, or walk there behind gun turrets/);
    assert.ok(far < x - 40 && near > 15 && car.health === 450, `${n}: ${near} tiles ${why}`);
    assert.equal(stood, 0, why);
    assert.ok(dist(car, HOME) <= 18, why);
  }
  const three = await go({ vehicle: 'car', crowd: new Crowd({ x: 300, y: 5 }, 3, () => false) });
  assert.equal(three.r.ok, true, three.why);
  const tank = await go({ crowd: new Crowd({ x: 300, y: 5 }, 9, () => false) });
  assert.equal(tank.r.ok, true, tank.why);
});

test('a car on its way home does not drive into the 8 it left behind out of sight', async () => {
  const s: Scene = { vehicle: 'car', crowd: new Crowd({ x: 280, y: 40 }, 8, behindAt(330)), turrets: [HOME], world: { fogged: NEST, units: () => (s.crowd!.awake ? s.crowd!.units.filter(sees) : []) } }; // not seen before it is past them
  let near = Infinity;
  s.tick = () => { near = Math.min(near, ...s.crowd!.units.map((u) => dist(u, car))); };
  const { r, why } = await go(s);
  assert.match(r.reason, /^turned away: a new nest/, why);
  assert.ok(near > 10 && car.health === 450, `${near} tiles ${why}`);
});

test('every other end with a crowd near: no way any more, its own failure, the time limit: at a safe place, by its reason', async () => {
  let shut = false;
  const crowd = () => new Crowd({ x: 330, y: 60 }, 12, behindAt(330));
  const ends: [string, RegExp, Scene][] = [
    ['no way', /^the map shows no way for a car: .* at 4\d\d,/, { crowd: crowd(), world: { solid: (x) => shut && x === 420 } }],
    ['stuck', /^(stuck: it (ran into something|did not move)|held up by \d+ enemies) again and again at 4\d\d,/, { crowd: crowd(), wall: 420 }],
    ['time', /^the time for this call ran out at/, { crowd: crowd(), max: 5, to: { x: 1400.5, y: 0.5 }, tick: () => { if (car.x < 700) car.v = Math.min(car.v, 0.2); } }],
  ];
  for (const [what, reason, s] of ends) {
    shut = false;
    if (what === 'no way') s.tick = () => { shut = car.x > 300; };
    const x = await go(s);
    assert.match(x.r.reason ?? '', reason, x.why);
    assert.ok(safe(s), `${what}: ${x.why}`);
  }
});

test('a nest 70 tiles from where it gives up, nobody near: it goes on until none is within 100', async () => {
  const s: Scene = { world: { fogged: [{ x: 420, y: 70 }], solid: (x) => car?.x > 300 && x === 420 } };
  const x = await go(s);
  assert.equal(x.r.ok, false, x.why);
  assert.ok(dist(car, { x: 420, y: 70 }) > 100, x.why);
});

test('self-defence in a crowd: off at once, on the side where the fewest are, the gun of the tank held while they are near and let go at the end', async () => {
  const s: Scene = { crowd: new Crowd({ x: 0, y: 0 }, 0, () => true) };
  s.crowd!.units = Array.from({ length: 60 }, (_, i) => ({ x: 34 + (i % 8) * 1.5, y: -20 + Math.floor(i / 8) * 5 }));
  car = new SimCar({ solid: () => false, name: 'tank', rot: 0.0035, units: () => s.crowd!.units.filter(sees), mob: () => s.crowd!.near(25) > 0 }, HOME, Math.PI / 2);
  car.health = 1987;
  const h = car.hands(), from = car.tick;
  useKnown(h.bridge, { dangers: async () => [], turrets: async () => [{ x: 900, y: 0 }], allows: async () => undefined, noClearing: async () => false }); // the turrets lie behind the crowd
  let off = 0;
  car.onTick = () => { s.crowd!.step(); if (!off && Math.hypot(car.x, car.y) > 15) off = car.tick - from; };
  const r = await driveAway(h) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(off && off < 240, `15 tiles away after ${off} ticks`);
  assert.ok(car.health > 1500, String(car.health));
  assert.ok(car.sent.some((k) => k.key === 'Space' && k.down), 'it shoots');
  assert.equal(car.down.size, 0);
});

test('the way out: away from a crowd on one side, off a nest, never through what is closed', async () => {
  const from = { position: { x: 0.5, y: 0.5 }, heading: Math.PI / 2 }, v = { name: 'tank', speed: 15 };
  const end = async (o: { units?: Pos[]; nests?: Pos[]; open?: (x: number, y: number) => Promise<boolean> }) => (await quickWay(v, from, { open: async () => true, units: [], nests: [], ...o }))?.at(-1);
  const ahead = await end({ units: Array.from({ length: 30 }, (_, i) => ({ x: 50 + i % 6, y: -9 + i / 3 })) });
  assert.ok(ahead && dist(ahead, { x: 53, y: -4 }) > 60, JSON.stringify(ahead));
  const nest = await end({ nests: [{ x: 90, y: 0 }] });
  assert.ok(nest && dist(nest, { x: 90, y: 0 }) > 42, JSON.stringify(nest));
  const wall = await end({ open: async (x) => x < 40 });
  assert.ok(wall && wall.x < 40, JSON.stringify(wall));
  assert.equal(await end({ open: async () => false }), undefined);
});

test('another way is taken in motion', async () => {
  car = new SimCar({ solid: () => false }, HOME, Math.PI / 2);
  const line = (n: number, f: (i: number) => Pos) => Array.from({ length: n }, (_, i) => ({ ...f(i), v: i === n - 1 ? 0 : 15 }));
  let given = false, slowest = Infinity;
  car.onTick = () => { if (car.x > 60 && car.y < 60) slowest = Math.min(slowest, car.v); };
  const r = await driveWay(car.hands(), line(200, (i) => ({ x: i, y: 0.5 })), { maxMs: 60_000, pause: car.pause, next: () => { if (given || car.x < 80) return undefined; given = true; const x = car.x; return line(120, (i) => ({ x: x + i / Math.SQRT2, y: 0.5 + i / Math.SQRT2 })); } });
  assert.equal(r.ok, true, r.reason);
  assert.ok(car.y > 70, String(car.y));
  assert.ok(slowest > 0.05, String(slowest));
});

test('the dry run into land nobody has seen round the place says so; charted land is not named', async () => {
  const note = async (dark: (x: number) => boolean) => (await go({ world: { uncharted: dark } }), car = new SimCar({ solid: () => false, uncharted: dark }, HOME), useKnown(car.hands().bridge, { dangers: async () => [], turrets: async () => [], allows: async () => undefined, noClearing: async () => false }), (await driveTo(car.hands(), { x: 700.5, y: 0.5 }, { dryRun: true }) as any).note as string);
  assert.match(await note((x) => x > 500), /nobody has seen the land within 100 tiles of the place: a nest there is likely as far out as this/);
  assert.match(await note((x) => x > 700), /nobody has seen (4|5)\d % of the land within 100 tiles of the place/);
  assert.doesNotMatch(await note(() => false), /nobody has seen/);
});
