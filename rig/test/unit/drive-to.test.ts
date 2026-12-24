// drive_to as a whole over the simulated car: which car it takes, fuel, what it answers, and that the player is out of the car however it ends.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { driveTo, LEAST_TILES, OUT_TILES } from '../../src/routines/drive-to.ts';
import { Cancelled, endingSoon, stoppable } from '../../src/cancel.ts';
import { useKnown } from '../../src/threats.ts';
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
    place: async (item: string, p: { x: number; y: number }) => { did.push(['place', item]); car.x = p.x; car.y = p.y; return { ok: true, entity: { name: item, position: p } }; },
    nearby: async () => [{ name: 'car', position: { x: car.x, y: car.y } }],
    putInSlot: async (_e: unknown, role: string, slot: number, o: unknown) => { did.push([role, slot, o]); return { ok: true }; },
  });
  const r = await driveTo(h, TO, { mine: () => false });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(did, [['place', 'car'], ['fuel', 1, { item: 'solid-fuel', n: 10 }]]);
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

test('a new order among biters: it drives on and gets out where none is near', async () => {
  parked();
  car.world.mob = (x) => x > 60 && x < 180;
  let wanted = false, out: number | undefined;
  car.onTick = () => { if (car.x > 80) wanted = true; if (car.x > 80 && !car.seated) out ??= car.x; };
  const r = await endingSoon(() => wanted, () => driveTo(car.hands(), TO)) as any;
  assert.equal(r.ok, false);
  assert.equal(r.ended, true);
  assert.match(r.reason, /a new order came at/);
  assert.equal(r.interrupted, undefined);
  assert.equal(car.seated, false);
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
