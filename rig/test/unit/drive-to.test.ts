// drive_to as a whole over the simulated car: which car it takes, fuel, what it answers, and that the player is out of the car however it ends.
import './skip-waits.ts';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { CAR_CHOICE, chasing, CHASE_NEAR, CHASE_SPEED, driveTo, groupAhead, LEAST_TILES, OUT_TILES } from '../../src/routines/drive-to.ts';
import { Cancelled, endingSoon, stoppable } from '../../src/cancel.ts';
import { noteMobs, noteWorms, seenMobs } from '../../src/refuge.ts';
import { readCombat } from '../../src/combat.ts';
import { enemiesInSight, useKnown } from '../../src/threats.ts';
import type { Danger } from '../../src/safe-route.ts';
import { SimCar, type World } from './drive-sim.ts';

const open: World = { solid: () => false };
let car: SimCar;
const real = globalThis.setTimeout;
// Waiting is what lets the game go on.
before(() => { (globalThis as any).setTimeout = (f: () => void, ms?: number, ...a: unknown[]) => { if ((ms ?? 0) <= 700) { car?.run(ms ?? 0); return real(f, 0, ...a); } return real(f, ms, ...a); }; });
after(() => { globalThis.setTimeout = real; });
const parked = (world: World = open) => { car = new SimCar({ ...world }, { x: 0.5, y: 0.5 }); car.seated = false; return car; };
const TO = { x: 300.5, y: 0.5 };

test('it takes the parked car, drives, gets out within reach and says where the car stands', async () => {
  parked();
  const moves: unknown[] = [];
  const r = await driveTo(car.hands(), TO, { moved: (...a) => moves.push(a) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(r.from_target <= 9, String(r.from_target));
  assert.ok(r.tiles > 280 && r.tiles < 320);
  assert.equal(r.car.health, '450/450');
  assert.equal(r.crashes, undefined);
  assert.equal(car.seated, false);
  assert.equal(moves.length, 1);
  assert.deepEqual((moves[0] as unknown[])[0], 'car');
  assert.equal(car.down.size, 0);
});

test('dry_run presses nothing and says what it would do', async () => {
  parked();
  const r = await driveTo(car.hands(), TO, { dryRun: true });
  assert.ok(r.ok);
  assert.match(r.note!, /takes your car at .*on foot about 34 s/);
  assert.equal(car.sent.length, 0);
});

test("somebody else's car is not taken; one in the bag is put down and fuelled", async () => {
  parked();
  const not = await driveTo(car.hands(), TO, { mine: () => false });
  assert.match(String((not as any).reason), /none of yours stands within 50 tiles and none is in your bag\. The car at .* is somebody else's/);
  const did: unknown[] = [];
  const bag = [{ name: 'car', count: 1 }, { name: 'coal', count: 7 }, { name: 'solid-fuel', count: 30 }];
  const h = car.hands({
    self: async () => ({ position: { x: car.x, y: car.y }, reach: {}, inventory: bag, health: 250 }),
    place: async (item: string, p: { x: number; y: number }) => { did.push(['place', item]); car.x = p.x; car.y = p.y; car.fuel = 0; return { ok: true, entity: { name: item, position: p } }; },
    putInSlot: async (_e: unknown, role: string, slot: number, o: unknown) => { did.push([role, slot, o]); car.fuel = 30; return { ok: true }; },
  });
  const r = await driveTo(h, TO, { mine: () => false });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(did, [['place', 'car'], ['fuel', 1, { item: 'solid-fuel', n: 30, min: 1 }]]);
});

test('the car is put down where it has room ahead; without such a spot on any free 5 x 5 tiles', async () => {
  for (const [solid, room] of [[(x: number, y: number) => y === -6 && x < 2, true], [(_x: number, y: number) => Math.abs(y + 1) === 4 || Math.abs(y + 1) === 9 || Math.abs(y + 1) === 14, false]] as const) {
    parked({ solid });
    const spots: { x: number; y: number }[] = [];
    const h = car.hands({
      self: async () => ({ position: { x: 0.5, y: 0.5 }, reach: {}, inventory: [{ name: 'car', count: 1 }, { name: 'coal', count: 20 }], health: 250 }),
      place: async (_i: string, p: { x: number; y: number }) => { spots.push(p); return { ok: false, reason: 'enough seen' }; },
    });
    assert.match(String((await driveTo(h, { x: 300.5, y: 40.5 }, { mine: () => false }) as any).reason), /enough seen/);
    const p = spots[0]!;
    let free = true;
    for (let j = -10; j <= 2; j++) for (let i = -2; i <= 2; i++) if (solid(Math.floor(p.x) + i, Math.floor(p.y) + j)) free = false;
    assert.equal(free, room, JSON.stringify(p));
  }
});

test('a spot the game refuses: the next one is tried', async () => {
  parked();
  const tried: { x: number; y: number }[] = [];
  const h = car.hands({
    self: async () => ({ position: { x: 0.5, y: 0.5 }, reach: {}, inventory: [{ name: 'car', count: 1 }, { name: 'coal', count: 20 }], health: 250 }),
    place: async (_i: string, p: { x: number; y: number }) => { tried.push(p); if (tried.length < 3) return { ok: false, reason: 'not placed' }; car.x = p.x; car.y = p.y; return { ok: true, entity: { name: 'car', position: p } }; },
    nearby: async () => [{ name: 'car', position: { x: car.x, y: car.y } }], putInSlot: async () => ({ ok: true }),
  });
  const r = await driveTo(h, TO, { mine: () => false });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(new Set(tried.map((p) => p.x + ',' + p.y)).size, 3);
});

test('a nest that comes on the map under way is driven round', async () => {
  let seen = false;
  const nest = { x: 200, y: 5 };
  parked({ solid: () => false, uncharted: (x) => x > 120 && !seen, nests: () => (seen ? [nest] : []) });
  let near = Infinity;
  car.onTick = () => { if (car.x > 70) seen = true; near = Math.min(near, Math.hypot(car.x - nest.x, car.y - nest.y)); };
  const r = await driveTo(car.hands(), TO);
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(near > 40, String(near));
});

test('unknown land that turns out closed: it stops when the way grows too long, says so, and is out of the car', async () => {
  parked({ solid: () => false, water: (x, y) => x === 150 && y < 700 && y > -700, uncharted: (x, y) => x > 100 && Math.hypot(x - car.x, y - car.y) > 60 });
  const r = await driveTo(car.hands(), TO) as any;
  assert.equal(r.ok, false);
  assert.match(r.reason, /grows too long/);
  assert.match(r.next, /goes back over known land/);
  assert.equal(car.seated, false);
  assert.equal(car.hits, 0);
});

test('biters on the way: it pushes on, also after a jolt and after standing, and never stops to make a new way', async () => {
  parked();
  const logs: string[] = [];
  let jolts = 0, held = 0;
  car.world.mob = (x) => x > 95 && x < 130;
  car.onTick = () => {
    if (car.x > 100 && !jolts) { jolts = 1; car.v = 0.08; } // one run over
    if (car.x > 110 && held < 40) { held++; car.v = 0; } // a crowd holds it for 40 ticks
  };
  const r = await driveTo(car.hands(), TO, { log: (l) => logs.push(l) });
  assert.ok(r.ok, JSON.stringify([r, logs]));
  assert.equal(r.crashes, undefined);
  assert.deepEqual(logs.filter((l) => !/held up by enemies/.test(l)), []);
  assert.equal(logs.length, 1);
});

test('the car destroyed under way: said so, no car in the answer', async () => {
  parked();
  car.onTick = () => { if (car.x > 100) car.seated = false; };
  const r = await driveTo(car.hands(), TO) as any;
  assert.equal(r.ok, false);
  assert.match(r.reason, /destroyed/);
  assert.equal(r.car, undefined);
});

test('no fuel, a short way, no way: told before anything is pressed', async () => {
  parked();
  const none = car.hands({ self: async () => ({ position: { x: 0, y: 0 }, reach: {}, inventory: [{ name: 'car', count: 1 }], health: 250 }) });
  assert.match(String((await driveTo(none, TO, { mine: () => false }) as any).reason), /no fuel for the car: bring coal/);
  assert.match(String((await driveTo(car.hands(), { x: LEAST_TILES - 1, y: 0.5 }) as any).reason), /only 3\d tiles: walk_to/);
  parked({ solid: (x) => x === 100 });
  assert.match(String((await driveTo(car.hands(), TO) as any).reason), /no way for a car/);
  assert.equal(car.sent.length, 0);
});

test('a pipe end the map read did not show: the drive goes on round it, and the answer names it', async () => {
  parked();
  const wall = (x: number, y: number) => x === 150 && Math.abs(y) < 6;
  car.world.solid = wall;
  const h = car.hands(), raw = h.bridge.raw;
  h.bridge.raw = async (r: any) => {
    if (r.code.includes('A.gap')) return { ok: true, result: JSON.stringify({ name: 'pipe-to-ground' }) };
    if (!r.code.includes('table.concat(cell)') || car.hits) return raw(r);
    car.world.solid = () => false;
    try { return await raw(r); } finally { car.world.solid = wall; }
  };
  const r = await driveTo(h, TO);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.crashes, 1);
  assert.match(r.note!, /it ran into a pipe-to-ground at 14\d,-?\d/);
});

test('parked in a ring of pipe ends with 2 tiles free, facing away from the place: it gets out between them, the car and the tank', async () => {
  const side = (a: number, b: number) => Math.abs(a) === 8 && Math.abs(b) <= 8 && ((b + 8) % 3 === 0 || b === 8);
  for (const more of [{}, { name: 'tank', rot: 0.0035, brake: 0.00114 }]) {
    parked({ solid: () => false, ends: (x, y) => side(x, y) || side(y, x), ...more });
    const r = await driveTo(car.hands(), TO);
    assert.ok(r.ok, JSON.stringify(r));
    assert.ok(r.from_target <= 9, JSON.stringify(r));
    // The tank cannot turn within the ring: it touches a pipe end, backs off and goes on from there.
    assert.ok((r.crashes ?? 0) <= ('name' in more ? 2 : 0), JSON.stringify(r));
    assert.equal(car.down.size, 0);
  }
});

test('a place ringed by pipe ends with 1 tile free: it drives up to them, touches nothing and says walk_to for the rest', async () => {
  const side = (a: number, b: number) => Math.abs(a) === 16 && Math.abs(b) <= 16 && b % 2 === 0;
  parked({ solid: () => false, ends: (x, y) => side(x - 300, y) || side(y, x - 300) });
  const r = await driveTo(car.hands(), TO);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.crashes, undefined);
  assert.equal(car.hits, 0);
  assert.ok(r.from_target >= 16, JSON.stringify(r));
  assert.match(r.next!, /walk_to/);
  assert.equal(car.down.size, 0);
});

test('an unseen wall that cannot be passed: it gives up after a few tries, says where, and stands beside the car', async () => {
  parked({ solid: () => false });
  car.world.solid = (x) => x === 150 && car.gas !== undefined && hidden;
  let hidden = false;
  car.onTick = () => { hidden = true; };
  const h = car.hands(), raw = h.bridge.raw;
  // the map read never shows the wall
  h.bridge.raw = async (r: any) => { if (!r.code.includes('table.concat(cell)')) return raw(r); hidden = false; const x = await raw(r); hidden = true; return x; };
  const r = await driveTo(h, TO) as any;
  assert.equal(r.ok, false);
  assert.match(r.reason, /stuck: it (ran into something|did not move) again and again at 14\d,/);
  assert.match(r.next, /drive_to again or walk_to/);
  assert.equal(r.crashes >= 3, true);
  assert.equal(car.seated, false);
  assert.equal(car.down.size, 0);
});

test('stopped under way: it brakes, gets out, records the car and presses nothing afterwards', async () => {
  parked();
  const stop = new AbortController(), moves: unknown[] = [], h = car.hands();
  car.onTick = () => { if (car.x > 100 && !stop.signal.aborted) stop.abort(new Cancelled('takeover')); };
  const c = await stoppable(() => driveTo(h, TO, { moved: (...a) => moves.push(a) }), { limitMs: 60_000, hands: h, signals: [stop.signal] });
  assert.equal((c.value as any)?.interrupted, 'takeover', JSON.stringify(c));
  assert.equal(car.seated, false);
  assert.equal(moves.length, 1);
  assert.equal(car.down.size, 0);
  const n = car.sent.length;
  await new Promise((r) => real(r, 50));
  assert.equal(car.sent.length, n);
});

test('a sense that throws under way: ok false with the reason, out of the car', async () => {
  parked();
  const h = car.hands(), raw = h.bridge.raw;
  let threw = 0;
  h.bridge.raw = async (r: any) => { if (car.x > 80 && threw < 2) { threw++; throw new Error('senses: broken'); } return raw(r); };
  const r = await driveTo(h, TO) as any;
  assert.equal(r.ok, false);
  assert.match(r.reason, /senses: broken/);
  assert.equal(car.seated, false);
  assert.equal(car.down.size, 0);
});

// ----- teammates

const WALK = 8.9 / 60; // tiles a tick
test('a teammate who stands on the straight way is driven round; one who steps onto it is waited for or driven round: neither is touched', async () => {
  const standing = parked({ ...open, people: () => [{ x: 150.5, y: 0.5 }] });
  const a = await driveTo(standing.hands(), TO);
  assert.ok(a.ok, JSON.stringify(a));
  assert.equal(standing.ran.ticks, 0);
  for (const [from, at] of [[12, 90], [9, 110], [6, 125], [30, 60]] as const) { // walks from so far beside the way when the car is there, and stays on it
    const sim = parked();
    let since: number | undefined;
    sim.world.people = (tick) => { if (sim.x > at) since ??= tick; return [{ x: 150.5, y: 0.5 + Math.max(0, from - (since === undefined ? 0 : (tick - since) * WALK)) }]; };
    const logs: string[] = [], r = await driveTo(sim.hands(), TO, { log: (l) => logs.push(l) });
    assert.ok(r.ok, JSON.stringify([from, r, logs]));
    assert.equal(sim.ran.ticks, 0, `from ${from} tiles beside, car at ${at}: ${sim.ran.speed} tiles/s`);
    assert.equal(r.crashes, undefined);
  }
});

test('a teammate in the only gap: it waits before them and never drives at them; it goes on when they leave, else it says whom to ask', async () => {
  const wall = (x: number, y: number) => x === 150 && Math.abs(y) > 3;
  for (const leaves of [true, false]) {
    const sim = parked({ solid: wall });
    let since: number | undefined;
    sim.world.people = (tick) => { if (sim.x > 80) since ??= tick; return since === undefined || (leaves && tick - since > 300) ? [] : [{ x: 150.5, y: 0.5 }]; };
    const r = await driveTo(sim.hands(), TO) as any;
    assert.equal(sim.ran.ticks, 0);
    assert.equal(r.ok, leaves, JSON.stringify(r));
    if (leaves) continue;
    assert.match(r.reason, /somebody stands in the only way for a car, at 151,1/);
    assert.match(r.next, /ask them in chat to step aside/);
    assert.equal(sim.seated, false);
  }
});

test('teammates right before and beside the car at the start are not touched; shut in between two it does not start', async () => {
  for (const people of [[{ x: 0.5, y: -1.8 }], [{ x: 2.2, y: 0.5 }], [{ x: 0.5, y: -1.8 }, { x: -1.3, y: 0.5 }]]) {
    const sim = parked({ ...open, people: () => people }), r = await driveTo(sim.hands(), TO);
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(sim.ran.ticks, 0, JSON.stringify(people));
  }
  const shut = parked({ ...open, people: () => [{ x: 0.5, y: -1.8 }, { x: 0.5, y: 2.8 }] }), r = await driveTo(shut.hands(), TO) as any;
  assert.match(r.reason, /somebody stands right before the car/);
  assert.equal(shut.ran.ticks, 0);
  assert.ok(Math.hypot(shut.x - 0.5, shut.y - 0.5) < 0.1);
});

// ----- enemies close by

test('a new order among biters: it drives on, ends where none is near and stays in the car out there', async () => {
  parked();
  car.world.mob = (x) => x > 60 && x < 180;
  let wanted = false, out: number | undefined;
  car.onTick = () => { if (car.x > 80) wanted = true; if (car.x > 80 && Math.abs(car.v) < 0.005) out ??= car.x; };
  const r = await endingSoon(() => wanted, () => driveTo(car.hands(), TO)) as any;
  assert.equal(r.ok, false);
  assert.equal(r.ended, true);
  assert.match(r.reason, /a new order came at/);
  assert.match(r.next, /the new order waits; the same call goes on from here/);
  assert.match(r.note, /you still sit in the car, safer than on foot out here/);
  assert.equal(r.interrupted, undefined);
  assert.equal(car.seated, true);
  assert.ok(out! >= 180 && out! < 270, String(out));
  assert.equal(car.down.size, 0);
});

test('biters all along: a new order never puts it out, nor does the end of the way or a stop', async () => {
  parked();
  car.world.mob = () => true;
  const r = await endingSoon(() => true, () => driveTo(car.hands({ walkTo: async (p: unknown) => ({ ok: true, position: p }) }), TO)) as any;
  assert.match(r.reason, /new order came before you got into the car/); // on foot it does not get in first
  assert.equal(car.sent.length, 0);
  let wanted = false;
  car.onTick = () => { if (car.x > 80) wanted = true; };
  const there = await endingSoon(() => wanted, () => driveTo(car.hands(), TO)) as any;
  assert.equal(there.ok, true, JSON.stringify(there));
  assert.match(there.note, new RegExp(`enemies within ${OUT_TILES} tiles: you still sit in the car`));
  assert.match(there.next, /drive_to a place away from the enemies: a walk does not get out among them/);
  assert.equal(car.seated, true);
  parked();
  car.world.mob = () => true;
  const stop = new AbortController(), h = car.hands(), moves: unknown[][] = [];
  car.onTick = () => { if (car.x > 100 && !stop.signal.aborted) stop.abort(new Cancelled('timeout')); };
  const c = await stoppable(() => driveTo(h, TO, { moved: (...a) => moves.push(a) }), { limitMs: 60_000, hands: h, signals: [stop.signal] });
  assert.equal((c.value as any).interrupted, 'timeout');
  assert.ok(car.x < 130, String(car.x));
  assert.equal(car.seated, true);
  assert.equal(moves.at(-1)![3], true); // recorded as last seen there
  assert.equal(car.down.size, 0);
});

test('its own failure among biters: it drives back until none is near, then gets out; with no fuel it stays in the car', async () => {
  const shut: World = { solid: () => false, water: (x, y) => x === 150 && y < 700 && y > -700, uncharted: (x, y) => x > 100 && Math.hypot(x - car.x, y - car.y) > 60, mob: (x) => x > 70 };
  parked(shut);
  let out: number | undefined;
  car.onTick = () => { if (car.x > 30 && !car.seated) out ??= car.x; };
  const r = await driveTo(car.hands(), TO) as any;
  assert.match(r.reason, /grows too long/);
  assert.match(r.note, /drove back from the enemies there, to/);
  assert.equal(car.seated, false);
  assert.ok(out! <= 70, String(out));
  parked();
  car.world.mob = (x) => x > 70;
  car.onTick = () => { if (car.x > 100) { car.fuel = 0; car.v = 0; } };
  const dry = await driveTo(car.hands(), TO) as any;
  assert.match(dry.reason, /the fuel ran out/);
  assert.match(dry.note, /you still sit in the car/);
  assert.equal(car.seated, true);
});

test('among biters a walk gets out only after a drive_to that failed there: not after one that arrived, was too far or was stopped', async () => {
  const walk = async (p: ReturnType<SimCar['player']>['p']) => { await p.walkTo({ x: car.x, y: car.y }, 1, 300, 4, false); return !car.seated; };
  parked();
  car.world.mob = () => true;
  let { p } = car.player();
  const there = await driveTo(car.hands({ bridge: p.bridge }), TO) as any;
  assert.equal(there.ok, true, JSON.stringify(there));
  assert.equal(await walk(p), false);
  assert.match((await driveTo(car.hands({ bridge: p.bridge }), { x: 5000, y: 0 }) as any).reason, /too far/);
  assert.equal(await walk(p), false);
  const stop = new AbortController(), h = car.hands({ bridge: p.bridge });
  car.onTick = () => { if (car.x < 200 && !stop.signal.aborted) stop.abort(new Cancelled('timeout')); };
  const cut = await stoppable(() => driveTo(h, { x: 0.5, y: 0.5 }), { limitMs: 60_000, hands: h, signals: [stop.signal] });
  assert.equal((cut.value as any).interrupted, 'timeout');
  assert.equal(await walk(p), false);
  car.onTick = undefined;
  // No way, the fuel gone under way, no fuel at all.
  for (const [what, set, next] of [
    ['no way', () => { car.world.water = (x: number) => x === Math.floor(car.x) + 20; }, /when the car cannot drive, walk_to gets out now|walk_to/],
    ['runs dry', () => { car.onTick = () => { if (car.x > 60) { car.fuel = 0; car.v = 0; } }; }, /when the car cannot drive, walk_to gets out now/],
    ['no fuel', () => { car.fuel = 0; }, /^walk_to gets out/],
  ] as const) {
    car = new SimCar({ ...open, mob: () => true }, { x: 0.5, y: 0.5 }, Math.PI / 2);
    ({ p } = car.player());
    set();
    const bag = what === 'no fuel' ? [] : [{ name: 'coal', count: 50 }];
    const r = await driveTo(car.hands({ bridge: p.bridge, self: async () => ({ position: { x: car.x, y: car.y }, reach: {}, inventory: bag, health: 250 }) }), TO) as any;
    assert.equal(r.ok, false, what);
    assert.match(r.next, next, what);
    assert.equal(car.seated, true, what);
    assert.equal(await walk(p), true, what);
  }
});

// ----- what only the team knows

/** Drives past what the team tells of; how near it came to (150, 0). */
const past = async (dangers: Danger[], world: World = open) => {
  parked(world);
  const h = car.hands();
  useKnown(h.bridge, { dangers: async () => dangers, turrets: async () => [], allows: async () => undefined, noClearing: async () => false });
  let near = Infinity;
  car.onTick = () => { near = Math.min(near, Math.hypot(car.x - 150, car.y)); };
  return { r: await driveTo(h, TO) as any, near };
};

test('the drive keeps off a nest only the team knows and off the place where a teammate died, as the walks do', async () => {
  assert.ok((await past([])).near < 5);
  for (const danger of [{ x: 150, y: 0, worm: false }, { x: 150, y: 0, tiles: 45, died: 'mira died there' }] as Danger[]) {
    const { r, near } = await past([danger]);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(near > 40, `${JSON.stringify(danger)}: ${near}`);
  }
});

test('where the only way passes a place where a teammate died it is driven and said; past a nest it is not', async () => {
  const lane: World = { solid: (_x, y) => Math.abs(y) > 8 };
  const died = await past([{ x: 150, y: 0, tiles: 45, died: 'mira died there' }], lane);
  assert.equal(died.r.ok, true, JSON.stringify(died.r));
  assert.match(died.r.note, /no way keeps off the places where one of the team died: it may pass one/);
  const nest = await past([{ x: 150, y: 0, worm: false }], lane);
  assert.match(nest.r.reason, /no way for a car keeps 28 tiles from the known nests/);
});

test('a known worm is passed no nearer than its reach and 4 tiles, one of unknown size as a big one; spawners at 28 when nothing else is left', async () => {
  const gate: World = { solid: (x, y) => x === 150 && Math.abs(y) > 4 }, at = { x: 150, y: 35 };
  const go = async (danger: Danger, world: World = gate, seen?: string) => {
    parked(world);
    const h = car.hands();
    useKnown(h.bridge, { dangers: async () => [danger], turrets: async () => [], allows: async () => undefined, noClearing: async () => false });
    if (seen) noteWorms(h.bridge, [{ x: danger.x, y: danger.y, name: seen }]);
    let near = Infinity;
    car.onTick = () => { near = Math.min(near, Math.hypot(car.x - danger.x, car.y - danger.y)); };
    return { r: await driveTo(h, TO) as any, near };
  };
  const tank = { ...gate, ...TANKLIKE };
  const spawner = await go({ ...at, worm: false }, tank);
  assert.equal(spawner.r.ok, true, JSON.stringify(spawner.r));
  assert.match(spawner.r.note, /the way passes 28 tiles from a nest/);
  const small = await go({ ...at, worm: true, name: 'small-worm-turret' }, tank);
  assert.equal(small.r.ok, true, JSON.stringify(small.r));
  assert.match(small.r.note, /the way passes 29 tiles from a nest/);
  assert.match((await go({ ...at, worm: true, name: 'big-worm-turret' })).r.reason, /no way for a car keeps 42 tiles from the known nests/);
  assert.match((await go({ ...at, worm: true })).r.reason, /no way for a car keeps 42 tiles from the known nests/);
  assert.match((await go({ ...at, worm: true }, gate, 'behemoth-worm-turret')).r.reason, /no way for a car keeps 52 tiles from the known nests/, 'its size was seen on the screen');
  const wide = await go({ x: 150, y: 0, worm: true, name: 'behemoth-worm-turret' }, open);
  assert.equal(wide.r.ok, true);
  assert.ok(wide.near > 50, String(wide.near));
});

test('what the team knows still counts when the look at the map fails, and that is said', async () => {
  parked();
  const h = car.hands(), raw = h.bridge.raw;
  h.bridge.raw = async (r: any) => { if (r.code.includes('polluted = polluted')) throw new Error('no answer'); return raw(r); };
  useKnown(h.bridge, { dangers: async () => [{ x: 150, y: 0, worm: false }], turrets: async () => [], allows: async () => undefined, noClearing: async () => false });
  let near = Infinity;
  car.onTick = () => { near = Math.min(near, Math.hypot(car.x - 150, car.y)); };
  const r = await driveTo(h, TO) as any;
  assert.ok(near > 40, String(near));
  assert.match(r.note, /nests could not be read \(no answer\)/);
});

// ----- nests and crowds nobody had told of, on land charted long ago

const TANKLIKE: Partial<World> = { name: 'tank', rot: 0.0035, brake: 0.0015 };
const NEST = [{ x: 200, y: 5 }, { x: 206, y: -4 }];
/** A drive with what lies under fog; how near it came to a spawner, and what the team was told. */
const intoFog = async (world: Partial<World>, to = TO, on?: () => void) => {
  parked({ ...open, fogged: NEST, ...world });
  const h = car.hands(), told: unknown[] = [], logs: string[] = [];
  useKnown(h.bridge, { dangers: async () => [], turrets: async () => [], allows: async () => undefined, noClearing: async () => false, saw: async (n) => { told.push(...n); } });
  let near = Infinity;
  car.onTick = () => { for (const n of car.world.fogged ?? []) near = Math.min(near, Math.hypot(car.x - n.x, car.y - n.y)); on?.(); };
  return { r: await driveTo(h, to, { log: (l) => logs.push(l) }) as any, near, told, logs };
};

test('a nest under fog on charted land: car and tank turn away, go round it, and the team is told at once', async () => {
  for (const [what, world, least] of [['car', {}, 42], ['tank', TANKLIKE, 42], ['slow client', { lag: 20 }, 40], ['forest beside the way', { solid: (_x: number, y: number) => y === 9 || y === -300 }, 42]] as const) {
    const { r, near, told, logs } = await intoFog(world as Partial<World>);
    assert.ok(r.ok, JSON.stringify([what, r, logs]));
    assert.ok(near > least, `${what}: ${near}`);
    assert.equal(car.hits, 0, what);
    assert.equal(new Set((told as { x: number; y: number }[]).map((n) => `${n.x},${n.y}`)).size, 2, what); // the replan's map read tells the same two again
    assert.match(r.note, /turned away from a new nest at 203,1 \(2 spawners\) and drove round/, what);
    assert.match(logs[0]!, /^a nest nobody had seen came in sight by the way/);
    assert.equal(car.down.size, 0);
  }
});

test('a new nest beside the place itself, or in the only lane: the drive ends far off it, names it and says what next', async () => {
  const at = await intoFog({}, { x: 230.5, y: 0.5 });
  assert.equal(at.r.ok, false);
  assert.match(at.r.reason, /turned away: a new nest at 203,1 \(2 spawners\) is less than 45 tiles from the place at/);
  assert.match(at.r.next, /tell the team; drive_to a place more than 45 tiles from 2\d\d,-?\d, or clear the nest first \(clear_nest with x 2/);
  assert.ok(at.near > 42, String(at.near));
  assert.ok(Math.hypot(car.x - 203, car.y - 1) > 100, `${car.x},${car.y}: it ends only where no nest is within 100 tiles`);
  const lane = await intoFog({ solid: (_x, y) => Math.abs(y) > 8 });
  assert.match(lane.r.reason, /turned away from a new nest at 203,1 \(2 spawners\), and no way for a car keeps 42 tiles from the known nests/);
  assert.ok(lane.near > 38, String(lane.near));
  assert.equal(car.hits, 0);
});

test('beside a new nest it drives on only where the way keeps 42 tiles off it', async () => {
  for (const half of [32, 42]) {
    const { r, near } = await intoFog({ fogged: [{ x: 200, y: 0 }], solid: (_x, y) => Math.abs(y) > half });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.match(r.reason, /turned away from a new nest at 200,0 \(1 spawner\), and no way for a car keeps 42 tiles from the known nests/);
    assert.ok(near > 42, `${half}: ${near}`);
  }
  const wide = await intoFog({ fogged: [{ x: 200, y: 0 }], solid: (_x, y) => Math.abs(y) > 45 });
  assert.ok(wide.r.ok, JSON.stringify(wide.r));
  assert.ok(wide.near > 41, String(wide.near));
  assert.match(wide.r.note, /the way passes 42 tiles from a nest/);
});

test('a nest that shows only while it stands and makes a new way counts as a new one too', async () => {
  parked({ solid: (_x, y) => Math.abs(y) > 34, fogged: [{ x: 200, y: 0 }] });
  let step = 0;
  car.world.people = (tick) => { if (!step && car.x > 118) step = tick; return step && tick < step + 180 ? [{ x: 150, y: 0.5 }] : []; };
  const h = car.hands(), raw = h.bridge.raw;
  h.bridge.raw = async (r: any) => { if (r.code.includes('units = units') && Math.abs(car.v) > 0.05) throw new Error('too late'); return raw(r); };
  let near = Infinity;
  car.onTick = () => { near = Math.min(near, Math.hypot(car.x - 200, car.y)); };
  const r = await driveTo(h, TO) as any;
  assert.ok(step, 'somebody stood on the way');
  assert.match(r.reason ?? 'ok', /no way for a car keeps 42 tiles from the known nests/);
  assert.ok(near > 42, String(near));
});

test('the way back from a stand keeps off the nests that came in sight', async () => {
  // The gap it came through is closed on the way back: it runs into it, and makes a way from there. The near gap lies beside a new nest, the far one does not.
  parked({ solid: (x, y) => x === 60 && !(Math.abs(y + 60) < 5 || Math.abs(y - 90) < 5 || (y > -5 && y < 5 && !shut)), fogged: [], units: (c) => (shut && c.x > 50 ? [{ x: c.x + 25, y: c.y }] : []) });
  let shut = false, near = Infinity;
  const beside = { x: 60, y: -75 }, h = car.hands(), logs: string[] = [];
  car.onTick = () => {
    if (!shut && car.x > 125) { shut = true; car.world.nests = () => [beside, { x: 190, y: 0 }]; }
    near = Math.min(near, Math.hypot(car.x - beside.x, car.y - beside.y));
  };
  useKnown(h.bridge, { dangers: async () => [], turrets: async () => [], allows: async () => undefined, noClearing: async () => false });
  const r = await driveTo(h, TO, { log: (l) => logs.push(l) }) as any;
  assert.ok(logs.some((l) => /turned away: ran into something|turned away: something stands|turned away: did not move/.test(l)), JSON.stringify([r, logs]));
  assert.ok(near > 41, `${near} ${JSON.stringify(logs)}`);
});

test('a second turn leads back the way it came, not over the way of the first excursion', async () => {
  parked({ ...open, fogged: [{ x: 200, y: 0 }] });
  const h = car.hands(), logs: string[] = [];
  let furthest = -Infinity, turnedAt = 0, on = Infinity;
  useKnown(h.bridge, { dangers: async () => [], turrets: async () => [], allows: async () => undefined, noClearing: async () => false });
  car.onTick = () => {
    if (car.tick > on) { on = Infinity; car.world.fogged = [-90, -45, 0, 45, 90].map((y) => ({ x: 150, y })); }
    if (turnedAt) furthest = Math.max(furthest, car.x);
  };
  await driveTo(h, TO, { log: (l) => {
    logs.push(l);
    const turns = logs.filter((x) => /^a nest nobody/.test(x)).length;
    if (/^new way/.test(l) && turns === 1) on = car.tick + 60; // rolling again, off the way out
    if (/^a nest nobody/.test(l) && turns === 2) turnedAt = car.x;
    if (/^turned away/.test(l) && turnedAt) car.onTick = undefined;
  } });
  assert.ok(turnedAt, JSON.stringify(logs));
  assert.ok(furthest < turnedAt + 12, `turned at ${turnedAt}, came to ${furthest}: ${JSON.stringify(logs)}`);
});

test('chasers are the enemies within 40 tiles and those that come closer, not any that is in sight', () => {
  const at = { x: 0, y: 0 }, near = { x: CHASE_NEAR, y: 0 }, idle = { x: 0, y: 101 };
  assert.deepEqual(chasing([near, { x: CHASE_NEAR + 0.1, y: 0 }, idle], at), [near]);
  assert.deepEqual(chasing([idle], at, [idle], 1), []);
  const from = (d: number) => [{ x: 0, y: d }];
  assert.equal(chasing([idle], at, from(101 + CHASE_SPEED), 1).length, 1);
  assert.equal(chasing([idle], at, from(101 + CHASE_SPEED - 0.1), 1).length, 0);
  assert.equal(chasing([idle], at, from(90), 1).length, 0, 'it goes away');
  assert.equal(chasing([idle], at, from(130), 1).length, 0, 'another one, farther off than a biter runs');
});

test('after a crowd an idle biter far off does not send it back to the start; one that comes after it does', async () => {
  const ring = Array.from({ length: 30 }, (_, i) => ({ x: 200 + (i % 4), y: i / 4 - 2 }));
  const back = async (extra: (c: SimCar) => { x: number; y: number }[]) => {
    let turned = false, least = Infinity;
    const { r, logs } = await intoFog({ ...TANKLIKE, fogged: [], units: (c) => [...(Math.abs(c.x - 200) < 80 ? ring : []), ...extra(c)] }, TO, () => { turned ||= car.x > 110; if (turned) least = Math.min(least, car.x); });
    assert.match(logs[0]!, /^30 enemies stand on the way/);
    return { least, r };
  };
  const none = await back(() => []), idle = await back(() => [{ x: 100, y: 101 }]);
  assert.ok(idle.r.ok, JSON.stringify(idle.r));
  assert.ok(Math.abs(idle.least - none.least) < 5, `${idle.least} ${none.least}`);
  const biter = { x: 115, y: 150, tick: 0 };
  const comes = await back((c) => { // 12 tiles/s towards the car, once that is near the crowd
    if (c.x < 115 && !biter.tick) return [];
    const run = biter.tick ? (c.tick - biter.tick) / 5 : 0, d = Math.hypot(c.x - biter.x, c.y - biter.y);
    if (d > run) { biter.x += ((c.x - biter.x) / d) * run; biter.y += ((c.y - biter.y) / d) * run; }
    biter.tick = c.tick;
    return d > 45 ? [{ x: biter.x, y: biter.y }] : [];
  });
  assert.ok(comes.least < none.least - 20, `${comes.least} ${none.least}`);
});

test('the car destroyed beside a new nest: the answer names the nest and the way off', async () => {
  const near = await intoFog({ fogged: [{ x: 100, y: 5 }] }, TO, () => { if (car.x > 34) car.seated = false; });
  assert.match(near.r.reason, /the vehicle was destroyed, near a new nest at 100,5 \(1 spawner\), at \d+,/);
  assert.match(near.r.next, /walk_to a place away from the nest at 100,5/);
  assert.equal(near.r.car, undefined);
});

test('a crowd on the way ahead of a tank: it turns away; one behind it does not; hurt with a few ahead it turns, hurt with the way clear it drives on', async () => {
  const ring = (x: number, n: number) => Array.from({ length: n }, (_, i) => ({ x: x + (i % 4), y: i / 4 - 2 }));
  let near = Infinity;
  const crowd = await intoFog({ ...TANKLIKE, fogged: [], units: (c) => (Math.abs(c.x - 200) < 80 ? ring(200, 30) : []) }, TO, () => { near = Math.min(near, Math.hypot(car.x - 200, car.y)); });
  assert.ok(crowd.r.ok, JSON.stringify(crowd.r));
  assert.ok(near > 35, String(near));
  assert.match(crowd.r.note, /turned away from 30 enemies at 20\d,/);
  const few = await intoFog({ ...TANKLIKE, fogged: [], units: (c) => (Math.abs(c.x - 200) < 80 ? ring(200, 29) : []) });
  assert.deepEqual(few.logs, [], '29 are no crowd');
  const behind = await intoFog({ ...TANKLIKE, fogged: [], units: (c) => ring(c.x - 12, 3) }, TO, () => { if (car.x > 100 && car.health === 450) car.health = 380; });
  assert.deepEqual(behind.logs, []);
  assert.ok(behind.r.ok);
  const hurt = await intoFog({ ...TANKLIKE, fogged: [], units: (c) => (c.x > 100 ? ring(170, 4) : []) }, TO, () => { if (car.x > 110 && car.health === 450) car.health = 380; });
  assert.match(hurt.logs[0]!, /^it was hurt, with enemies on the way ahead/);
  const alone = await intoFog({ ...TANKLIKE, fogged: [] }, TO, () => { if (car.x > 110 && car.health === 450) car.health = 380; });
  assert.deepEqual(alone.logs, []);
});

// ----- where a car does not drive

test('a car does not start on a way that passes within 40 tiles of a nest or a worm: refused before a key, in a dry run too, with the choice; a tank drives', async () => {
  const lane: World = { solid: (x, y) => x > 100 && x < 200 && Math.abs(y) > 4 };
  for (const worm of [false, true]) for (const dryRun of [false, true]) for (const tank of [false, true]) {
    parked(tank ? { ...lane, ...TANKLIKE } : lane);
    const h = car.hands();
    useKnown(h.bridge, { dangers: async () => [{ x: 150, y: 35, worm, ...(worm ? { name: 'small-worm-turret' } : {}) }], turrets: async () => [], allows: async () => undefined, noClearing: async () => false });
    const r = await driveTo(h, TO, { dryRun }) as any;
    assert.equal(r.ok, tank, JSON.stringify(r));
    if (tank) continue;
    assert.match(r.reason, new RegExp(`^a car does not drive there: the way passes 3\\d tiles from the ${worm ? 'worm' : 'nest'} at 150,35$`));
    assert.equal(r.next, CAR_CHOICE);
    assert.match(CAR_CHOICE, /^take the tank .* or walk there behind gun turrets/);
    assert.equal(car.sent.length, 0);
  }
});

test('nor past more than 3 enemies the agent saw in the last 10 minutes; in the open it drives round them; what stands round the start does not hold it', async () => {
  const lane: World = { solid: (x, y) => x > 100 && x < 200 && Math.abs(y) > 4 }, seen = async (world: World, n: number, ago: number, at = { x: 150, y: 30 }) => {
    parked(world);
    const h = car.hands();
    let near = Infinity;
    noteMobs(h.bridge, car.tick - ago, Array.from({ length: n }, (_, i) => ({ x: at.x + i, y: at.y })), () => false);
    car.onTick = () => { near = Math.min(near, Math.hypot(car.x - at.x, car.y - at.y)); };
    return { r: await driveTo(h, TO) as any, near };
  };
  const nine = await seen(lane, 9, 7200);
  assert.match(nine.r.reason, /^a car does not drive there: the way passes \d+ tiles from 9 enemies you saw at 154,30 2 min ago$/);
  assert.equal(nine.r.next, CAR_CHOICE);
  assert.equal(car.sent.length, 0);
  assert.equal((await seen(lane, 3, 60)).r.ok, true, 'three');
  assert.equal((await seen(lane, 4, 36_000)).r.ok, false, '10 minutes ago');
  assert.equal((await seen(lane, 4, 36_001)).r.ok, true, 'longer ago');
  const round = await seen(open, 9, 60, { x: 150, y: 0 });
  assert.ok(round.r.ok && round.near > 40, `${round.near} ${JSON.stringify(round.r)}`);
  assert.equal((await seen(open, 9, 60, { x: -20, y: 0 })).r.ok, true, 'behind it at the start');
  assert.equal((await seen({ ...lane, ...TANKLIKE }, 9, 60)).r.ok, true, 'a tank');
});

test('ahead of a car: more than 3 within 40 tiles of the way, not those behind it nor 3', () => {
  const way = Array.from({ length: 200 }, (_, x) => ({ x, y: 0 })), group = (n: number, x: number, y: number) => Array.from({ length: n }, () => ({ x, y }));
  assert.deepEqual(groupAhead(group(4, 100, 40), way, 50), { x: 100, y: 40, units: 4 });
  assert.equal(groupAhead(group(4, 100, 40.1), way, 50), undefined);
  assert.equal(groupAhead(group(3, 100, 0), way, 50), undefined);
  assert.equal(groupAhead(group(9, 30, 0), way, 50), undefined, 'behind');
  assert.equal(groupAhead([...group(9, 160, 5), ...group(5, 90, 5)], way, 50)?.x, 90, 'the first one');
  assert.equal(groupAhead([...group(3, 90, 5), ...group(3, 150, 5)], way, 50), undefined, 'two threes apart');
});

test('what a look showed of enemies is remembered until a look shows the place without them, on the map as on the screen', async () => {
  let sight: object = {}, combat: object = {};
  const b = { raw: async (r: { code: string }) => ({ ok: true, result: JSON.stringify(r.code.includes('units = units') ? sight : combat) }) } as any, xs = (tick: number) => seenMobs(b, tick).map((u) => u.x).sort((p, q) => p - q);
  sight = { tick: 100, at: { x: 0, y: 0 }, nests: {}, units: [{ x: 90, y: 0 }, { x: 10, y: 0 }] };
  await enemiesInSight(b, 't');
  sight = { tick: 200, at: { x: 200, y: 0 }, nests: {}, units: {} }; // 90 is 4 chunks off, out of sight now
  await enemiesInSight(b, 't');
  assert.deepEqual(xs(200), [10, 90]);
  sight = { tick: 300, at: { x: 40, y: 0 }, nests: {}, units: [{ x: 12, y: 0 }] };
  await enemiesInSight(b, 't');
  assert.deepEqual(xs(300), [12], 'one moved, one gone');
  combat = { tick: 400, position: { x: 0, y: 0 }, half: { x: 20, y: 11 }, turrets: {}, friends: {}, alerts: {}, enemies: [{ name: 'medium-biter', kind: 'unit', count: 4, distance: 15, nearest: { x: 15, y: 0 }, groups: [{ x: 15, y: 0, count: 4 }] }, { name: 'biter-spawner', kind: 'unit-spawner', count: 1, distance: 15, nearest: { x: 15, y: 5 }, groups: [{ x: 15, y: 5, count: 1 }] }] };
  await readCombat(b, 't');
  assert.deepEqual(xs(400), [15, 15, 15, 15]);
  combat = { ...combat, tick: 500, half: undefined, enemies: {} }; // the map is open
  await readCombat(b, 't');
  assert.equal(xs(500).length, 4);
  assert.deepEqual([xs(36_400).length, xs(36_401).length], [4, 0], '10 minutes');
});

test('a look for enemies that fails is said in the answer', async () => {
  parked();
  const h = car.hands(), raw = h.bridge.raw;
  h.bridge.raw = async (r: any) => { if (r.code.includes('units = units')) throw new Error('no answer'); return raw(r); };
  const r = await driveTo(h, TO) as any;
  assert.ok(r.ok);
  assert.match(r.note, /enemies in sight could not be read \(no answer\)/);
});

// ----- its own car

test('a car in doubt is not taken: whoever used it last is told to the record, and a rolling record is neither given up nor called standing', async () => {
  parked({ ...open, user: 'other' });
  const asked: any[] = [], gone: unknown[] = [];
  const r = await driveTo(car.hands(), TO, { mine: (c) => { asked.push(c); return c.by === 'you'; }, where: () => [{ name: 'car', position: { x: 30, y: 0 }, within: 40 }], gone: (...a) => gone.push(a) }) as any;
  assert.equal(r.ok, false);
  assert.equal(asked[0].by, 'other');
  assert.equal(typeof asked[0].tick, 'number');
  assert.match(r.reason, /Your car was last seen rolling at 30,0: it stands within 40 tiles of there/);
  assert.match(r.reason, /The car at 1,1 is somebody else's/);
  assert.deepEqual(gone, []);
  car.world.user = 'you';
  assert.equal((await driveTo(car.hands(), TO, { mine: (c) => c.by === 'you' })).ok, true);
});

test('no car near: the refusal names where its own car stands; one that is not there any more is said and forgotten, not in a dry run', async () => {
  parked();
  car.gone = true;
  const gone: unknown[] = [], o = { mine: () => false, where: () => [{ name: 'car', position: { x: 20, y: 0 } }, { name: 'tank', position: { x: 400, y: 30 } }], gone: (...a: unknown[]) => gone.push(a) };
  const dry = await driveTo(car.hands(), TO, { ...o, dryRun: true }) as any;
  assert.match(dry.reason, /Your car is not at 20,0 any more: destroyed, or somebody took it\. Your tank stands at 400,30, 401 tiles from you/);
  assert.match(dry.next, /walk_to 400,30, then drive_to again/);
  assert.deepEqual(gone, []);
  await driveTo(car.hands(), TO, o);
  assert.deepEqual(gone, [['car', { x: 20, y: 0 }]]);
});

test('the place is recorded once the car stands, however it still rolls; under way it is told about once a second', async () => {
  parked();
  const moves: any[] = [], way: any[] = [], h = car.hands(), tap = h.tap;
  h.tap = async (k: string) => { const was = car.seated; await tap(k); if (was && !car.seated) car.v = 0.02; }; // it rolls on when the player gets out
  car.onTick = () => { if (!car.seated && car.v < 0.0155) car.v = 0; };
  const r = await driveTo(h, TO, { moved: (...a) => moves.push(a), underWay: (...a) => way.push(a) }) as any;
  assert.ok(r.ok);
  assert.equal(moves.length, 1);
  assert.deepEqual([moves[0][2], moves[0][3]], [{ x: car.x, y: car.y }, undefined]);
  assert.ok(way.length > 8 && way.length < 40, String(way.length));
  assert.deepEqual(moves[0][1], way.at(-1)[2]); // each report starts where the one before ended
});

test('cargo in the trunk is said, also what was lost with the car', async () => {
  parked({ ...open, trunk: [{ name: 'iron-plate', count: 250 }, { name: 'coal', count: 40 }] });
  assert.match((await driveTo(car.hands(), TO) as any).note, /the trunk holds 250 iron-plate, 40 coal/);
  parked({ ...open, trunk: [{ name: 'iron-plate', count: 250 }] });
  car.onTick = () => { if (car.x > 100) car.seated = false; };
  const gone: unknown[] = [];
  assert.match((await driveTo(car.hands(), TO, { gone: (n) => gone.push(n) }) as any).note, /the trunk held 250 iron-plate/);
  assert.deepEqual(gone, ['car']);
});

test('it cannot get in: how far the car stands and what to do; a car that rolled away is recorded at its new place', async () => {
  parked();
  const moves: unknown[][] = [], h = car.hands({ tap: async () => {}, self: async () => ({ position: { x: 0.5, y: 0.5 }, reach: {}, inventory: [{ name: 'coal', count: 50 }], health: 250 }) });
  const near = await driveTo(h, TO) as any;
  assert.match(near.reason, /could not get into the car: it stands at 1,1, 0 tiles from you/);
  assert.match(near.next, /walk round it to a free side/);
  h.tap = async () => { car.x = 9.5; };
  const far = await driveTo(h, TO, { moved: (...a) => moves.push(a) }) as any;
  assert.match(far.reason, /it rolled to 10,1, 9 tiles from you, and one gets in from 4 tiles at the most/);
  assert.match(far.next, /walk_to 10,1, then drive_to again/);
  assert.equal(moves.length, 1);
  h.tap = async () => { car.gone = true; };
  assert.match((await driveTo(h, TO) as any).reason, /no empty one stands at 10,1 any more/);
});
