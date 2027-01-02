// The coded trips (trips.ts): their records, where they may go, and what ends them; the last tests drive the real Player and the real chain.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Player } from '../../../rig/src/player.ts';
import { inputStop } from '../../../rig/src/cancel.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import type { ArmHands } from '../../../rig/src/routines/arm.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { armer, Stocks } from '../../src/stocks.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { AGAIN_TILES, ATTACK_TILES, CALM_MS, HELD_BACK, PAST_MS, PAST_TILES, REST_MS, TRIP_MAGAZINES, Trips, type TripOptions } from '../../src/trips.ts';
import { behindLine, beyondLine, beyondOnWay, GROUP_TILES, HELD_TILES } from '../../src/turret-line.ts';
import { DutyBook, dutyChain } from '../../src/duties.ts';

type P = { x: number; y: number };
const LINE: P[] = [{ x: 0, y: 0 }, { x: 98, y: 46 }, { x: 60, y: 100 }, { x: -40, y: 60 }];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** walkMs: how long a walk takes; it stops where the call is stopped. */
function world(o: Partial<TripOptions> & { walkMs?: number } = {}) {
  const spans: SpanRecord[] = [];
  const st = { ms: 1_000_000, orders: ['p1: go west'], c: { tick: 60_000, position: { x: 50, y: 50 }, health: 250, maxHealth: 250, gun: 'submachine-gun', magazines: 10, spare: 0, armour: 'heavy-armor', alerts: [], enemies: [], turrets: [] } as unknown as Combat, walked: [] as P[] };
  // the real Player: only the way itself is pretended
  const p = Object.assign(Object.create(Player.prototype), { name: 'a1',
    travel: async (to: P) => {
      st.walked.push(to);
      for (let t = 0; t < (o.walkMs ?? 0); t += 50) { if (inputStop()) return { ok: false, reason: 'stopped' }; await pause(50); }
      st.c.position = { x: to.x, y: to.y };
      return { ok: true, position: to };
    } }) as Player;
  const trips = new Trips({ agent: 'a1', tracer: createTracer({ sink: (s) => spans.push(s) }), hands: {}, now: () => st.ms, read: async () => structuredClone(st.c), turrets: async () => LINE, nests: () => [{ x: 200, y: 160 }], leash: Infinity, orders: async () => st.orders, ...o });
  trips.guard(p);
  const go = (to: P, kind = 'fuel') => trips.run(kind, async () => { const r = await p.walkTo(to); return r.ok ? 'there' : r.reason; });
  const records = (name = 'coded_trip') => spans.filter((s) => s.name === name).map((s) => s.attributes);
  return { st, p, trips, go, records };
}
const alarm = (x: number, y: number, age = 0) => ({ type: 'turret_fire', name: 'gun-turret', x, y, tick: 60_000 - age * 60 }) as const;

test('a trip leaves one record when it starts and one when it ends: kind, reason, start, target, seconds, how it ended', async () => {
  const w = world();
  await w.trips.run('repair', async () => { await w.p.walkTo({ x: 60, y: 50 }); w.st.ms += 7000; await w.p.walkTo({ x: 62, y: 50 }); return { line: 'mended' }; });
  const [start] = w.records('coded_trip_start'), [end] = w.records();
  assert.deepEqual([w.records('coded_trip_start').length, w.records().length], [1, 1]);
  assert.deepEqual([start!['swarm.trip'], start!['swarm.trip_reason'], start!['swarm.trip_from'], start!['swarm.trip_target']], ['repair', 'something damaged is near', '50, 50', '60, 50']);
  assert.deepEqual([end!['swarm.trip'], end!['swarm.trip_from'], end!['swarm.trip_targets'], end!['swarm.trip_seconds'], end!['swarm.trip_ended'], end!['swarm.trip_result']], ['repair', '50, 50', '60, 50; 62, 50', 7, 'done', 'mended']);
});

test('the record at the end is written too when the work fails and when the body dies on the way', async () => {
  const w = world();
  await assert.rejects(w.trips.run('fuel', async () => { await w.p.walkTo({ x: 60, y: 50 }); throw new Error('no window'); }), /no window/);
  await w.trips.run('armour', async () => { await w.p.walkTo({ x: 60, y: 50 }); w.st.c.health = null; });
  assert.deepEqual(w.records().map((r) => r['swarm.trip_ended']), ['failed: no window', 'the body died']);
});

test('work without a walk is no trip; a walk outside a trip is neither recorded nor held back', async () => {
  const w = world();
  await w.trips.run('gear', async () => 'put on a gun');
  w.st.c.alerts = [alarm(98, 46)];
  assert.equal((await w.p.walkTo({ x: 95, y: 46 })).ok, true);
  assert.deepEqual([w.records('coded_trip_start'), w.records(), w.st.walked], [[], [], [{ x: 95, y: 46 }]]);
});

test('no trip to within 60 tiles of an attack that runs or ran in the last minute, whatever is carried; 61 tiles off or a minute later it goes', async () => {
  const w = world();
  w.st.c.spare = 396;
  w.st.c.alerts = [alarm(100, 50)];
  const r = await w.go({ x: 100 - ATTACK_TILES, y: 50 });
  assert.equal(w.st.walked.length, 1, 'away from it: from 50 tiles to 60');
  w.st.c.position = { x: 0, y: 50 };
  const no = await w.go({ x: 100 - ATTACK_TILES, y: 50 });
  assert.match(String(no.value), /^not walked to 40, 50: an attack 60 tiles from it, at 100, 50, 0 s ago$/);
  assert.equal(w.st.walked.length, 1);
  assert.equal((await w.go({ x: 100 - ATTACK_TILES - 1, y: 50 })).value, 'there');
  // the alert is gone from the game's list; what was seen still counts
  w.st.c.alerts = []; w.st.c.position = { x: 0, y: 50 };
  w.st.ms += CALM_MS;
  assert.match(String((await w.go({ x: 90, y: 50 })).value), /^not walked/);
  w.st.ms += 1;
  assert.equal((await w.go({ x: 90, y: 50 })).value, 'there');
  assert.equal(r.value, 'there');
});

test('an attack the team noted on the board and a group on the screen count like an alert; one stray does not', async () => {
  const board = world({ attacks: async () => [{ x: 100, y: 50, at: 1_000_000 - 30_000 }] });
  assert.match(String((await board.go({ x: 90, y: 50 })).value), /30 s ago/);
  const group = (count: number) => [{ name: 'small-biter', kind: 'unit', count, nearest: { x: 70, y: 50 }, distance: 20 }];
  const w = world();
  w.st.c.enemies = group(2);
  assert.equal((await w.go({ x: 60, y: 50 })).value, 'there');
  w.st.c.position = { x: 50, y: 50 }; w.st.c.enemies = group(3);
  assert.match(String((await w.go({ x: 60, y: 50 })).value), /^not walked/);
});

test('no trip past an attack either: none begins, one under way is turned back, and one that has it behind goes on', async () => {
  const w = world(), to = { x: 165, y: 50 };
  w.st.c.position = { x: 0, y: 50 }; w.st.c.spare = 400;
  w.st.c.alerts = [alarm(100, 50)];
  assert.match(String((await w.go(to)).value), /^not walked to 165, 50: an attack 0 tiles from the way there, at 100, 50, 0 s ago$/);
  // beside the way: 60 tiles off it counts, 61 not
  for (const [y, goes] of [[50 + ATTACK_TILES, false], [51 + ATTACK_TILES, true]] as const) {
    const side = world({ turrets: async () => [] });
    side.st.c.position = { x: 0, y: 50 }; side.st.c.alerts = [alarm(80, y)];
    assert.equal((await side.go(to)).value === 'there', goes, String(y));
  }
  const way = world({ walkMs: 1500, turrets: async () => [] });
  way.st.c.position = { x: 0, y: 50 };
  setTimeout(() => { way.st.c.alerts = [alarm(100, 50)]; }, 300);
  await way.go(to);
  assert.match(String(way.records()[0]!['swarm.trip_ended']), /^turned back on the way to 165, 50: an attack 0 tiles from the way there/);
  const past = world({ walkMs: 1500, turrets: async () => [] });
  past.st.c.position = { x: 0, y: 50 };
  setTimeout(() => { past.st.c.position = { x: 110, y: 50 }; past.st.c.alerts = [alarm(100, 50)]; }, 300);
  assert.equal((await past.go(to)).value, 'there');
});

test('magazines for a fight are fetched beside the attack, with the real arming; another trip there is not made', async () => {
  for (const [kind, urgent] of [['magazines for an attack', true], ['magazines before a fight', true], ['fuel', false]] as const) {
    const w = world(), chest = { x: 160, y: 10 }, attack = { x: 200, y: 0 }, memory = new Memory(), held = { n: 400 };
    Object.assign(w.st.c, { position: { x: 0, y: 0 }, magazines: 5, armour: null, alerts: [alarm(attack.x, attack.y)] });
    memory.remember('at', 'chest', { name: 'iron-chest', type: 'container', position: chest, contents: [{ name: 'firearm-magazine', count: held.n }] }, { tick: 59_000, wall: 0 });
    const tick = async () => 60_000, stocks = new Stocks({ agent: 'a1', memory, tick, now: () => w.st.ms }), hands = {
      self: async () => ({ position: w.st.c.position, reach: { reach: 10 }, opened: 'none', cursor: null, inventory: [] }), walkTo: (p: P) => w.p.walkTo(p), opened: async () => null, clearCursor: async () => ({ ok: true }), closeGui: async () => ({ ok: true }), space: async () => 1000,
      openEntity: async () => ({ ok: true, opened: { inventories: { contents: { size: 32, items: [{ slot: 1, name: 'firearm-magazine', count: held.n }] } } } }),
      pickFromSlot: async (_e: unknown, _r: string, _s: number, n: number) => { held.n -= n; w.st.c.spare += n; return { ok: true, item: 'firearm-magazine', count: n }; },
    } as unknown as ArmHands;
    const arms = armer({ stocks, hands, combat: async () => structuredClone(w.st.c), tick, agent: 'a1', memory, look: async () => {} });
    const r = await w.trips.run(kind, () => arms.urgent(undefined, attack));
    assert.equal(w.st.c.magazines + w.st.c.spare, urgent ? 205 : 5, kind);
    assert.equal(w.records('coded_trip_start').length, urgent ? 1 : 0, 'it is recorded');
    if (urgent) assert.match(String(r.value), /you fetched 200 firearm-magazine at 160,10/);
  }
});

test('arming after a death goes past an attack too: it chooses its chests itself; a spare set for others does not', async () => {
  for (const [kind, goes] of [['arming after a respawn', true], ['arming', true], ['a spare gun and armour', false]] as const) {
    const w = world(), chest = { x: 60, y: 60 };
    w.st.c.alerts = [alarm(70, 60)] as never;
    assert.equal((await w.go(chest, kind)).value === 'there', goes, kind);
    assert.equal(w.records('coded_trip').length, 1, 'recorded either way');
  }
});

test('between two groups of turrets the land is open: a trip across it only with 60 magazines of its own, good armour and ten quiet minutes; what is missing is said', async () => {
  const group = (x: number): P[] => [{ x, y: 0 }, { x: x + 20, y: 0 }, { x: x + 20, y: 20 }, { x, y: 20 }], both = [...group(0), ...group(170)];
  assert.ok(beyondLine({ x: 95, y: 10 }, both)! > 60 && beyondLine({ x: 10, y: 10 }, both)! < 0 && beyondLine({ x: 180, y: 12 }, both)! < 0, 'the middle is outside, both groups are inside');
  assert.ok(beyondOnWay({ x: 10, y: 10 }, { x: 180, y: 12 }, both)! > 60 && beyondOnWay({ x: 2, y: 2 }, { x: 18, y: 12 }, both)! < 0);
  assert.ok(beyondLine({ x: 20 + GROUP_TILES / 2, y: 10 }, [...group(0), ...group(20 + GROUP_TILES)])! < 0, 'nearer to each other they are one');
  const to = { x: 180, y: 12 }, quiet = { turrets: async () => both, nests: () => [{ x: 100, y: 100 }] };
  const send = async (c: object, o: Partial<TripOptions> = {}, delivers = 0, before?: (w: ReturnType<typeof world>) => void) => {
    const w = world({ ...quiet, ...o });
    Object.assign(w.st.c, { position: { x: 10, y: 10 }, spare: TRIP_MAGAZINES - 10, ...c });
    before?.(w);
    return String((await w.trips.run('turret ammunition', async () => { w.trips.delivers(delivers); const r = await w.p.walkTo(to); return r.ok ? 'there' : r.reason; })).value);
  };
  assert.equal(await send({}), 'there');
  assert.match(await send({ armour: null }), /^not walked to 180, 12: the way there leads \d+ tiles beyond the loaded turrets; missing for that: heavy armour or better \(you wear none\)$/);
  assert.match(await send({ armour: 'light-armor', spare: TRIP_MAGAZINES - 11 }), /missing for that: 1 more magazines \(59 of your own, 60 are needed\), heavy armour or better \(you wear light-armor\)$/);
  assert.match(await send({ spare: 200 }, {}, 151), /1 more magazines \(59 of your own beside the 151 you bring, 60 are needed\)$/);
  assert.equal(await send({ spare: 200 }, {}, 150), 'there');
  // what the team noted, 40 tiles from the way and up to ten minutes ago
  const noted = (y: number, age: number, what = 'a death') => ({ past: async () => [{ x: 95, y, at: 1_000_000 - age, what }] });
  assert.match(await send({}, noted(11 + PAST_TILES - 1, PAST_MS)), /missing for that: ten quiet minutes on the way \(a death at 95, 50 10 min ago\)$/);
  assert.equal(await send({}, noted(11 + PAST_TILES + 1, PAST_MS)), 'there');
  assert.equal(await send({}, noted(11, PAST_MS + 1)), 'there');
  // one enemy this agent saw there itself, five minutes ago
  const saw = (w: ReturnType<typeof world>) => { w.trips.note({ ...w.st.c, enemies: [{ name: 'small-biter', kind: 'unit', count: 1, nearest: { x: 95, y: 20 }, distance: 20 }] } as never); w.st.ms += 5 * 60_000; };
  assert.match(await send({}, {}, 0, saw), /\(enemies at 95, 20 5 min ago\)$/);
  // inside one group nothing is asked
  const home = world(quiet);
  Object.assign(home.st.c, { position: { x: 2, y: 2 }, armour: null, spare: 0 });
  assert.equal((await home.go({ x: 18, y: 12 })).value, 'there');
});

test('turrets 100 tiles apart around an empty middle: the middle is open land, at more than 60 tiles from every turret; a trip through it needs what open land needs, one along the turrets nothing', async () => {
  const ring: P[] = [0, 100, 200, 300].flatMap((x) => [0, 100, 200, 300].map((y) => ({ x, y }))).filter((p) => p.x % 300 === 0 || p.y % 300 === 0);
  assert.equal(beyondLine({ x: 150, y: 150 }, ring), Math.hypot(50, 150));
  assert.ok(beyondLine({ x: 100, y: HELD_TILES }, ring)! < 0 && beyondLine({ x: 100, y: HELD_TILES + 1 }, ring) === HELD_TILES + 1, 'the boundary');
  assert.ok(beyondOnWay({ x: 5, y: 100 }, { x: 295, y: 200 }, ring)! > 100 && beyondOnWay({ x: 5, y: 100 }, { x: 5, y: 295 }, ring)! <= 6, 'both ends of the first are beside turrets');
  const send = async (from: P, to: P, armour: string | null) => {
    const w = world({ turrets: async () => ring, nests: () => [{ x: 150, y: 250 }] });
    Object.assign(w.st.c, { position: from, armour, spare: TRIP_MAGAZINES });
    return String((await w.go(to)).value);
  };
  assert.match(await send({ x: 5, y: 100 }, { x: 295, y: 200 }, null), /^not walked to 295, 200: the way there leads 1\d\d tiles beyond the loaded turrets; missing for that: heavy armour/);
  assert.match(await send({ x: 5, y: 100 }, { x: 150, y: 150 }, null), /^not walked to 150, 150: it lies 158 tiles beyond the outermost loaded turrets/);
  assert.equal(await send({ x: 5, y: 100 }, { x: 295, y: 200 }, 'heavy-armor'), 'there');
  assert.equal(await send({ x: 5, y: 100 }, { x: 5, y: 295 }, null), 'there');
  assert.equal(await send({ x: 150, y: 150 }, { x: 100, y: 5 }, null), 'there', 'back out of the middle');
});

test('the turrets of a real base: four places inside their outline but over 60 tiles from each are beyond, and no machine, chest or boiler of it nor a way between them is; from those places a bare body may walk home', async () => {
  const at = ([x, y]: number[]): P => ({ x: x!, y: y! }), f = JSON.parse(fs.readFileSync(new URL('../fixtures/base-positions.json', import.meta.url), 'utf8')) as Record<'turrets' | 'home', number[][]>;
  const turrets = f.turrets.map(at), home = f.home.map(at), some = home.filter((_, i) => i % 9 === 0);
  for (const [x, y] of [[-200, 272], [-164, 224], [-187, 282], [-177, 280]]) assert.ok(beyondLine({ x: x!, y: y! }, turrets)! > HELD_TILES, `${x}, ${y}`);
  assert.ok(beyondLine({ x: 0, y: 0 }, turrets)! < 0);
  const w = world({ turrets: async () => turrets, nests: () => [{ x: -190, y: 260 }] }), bare = { armour: null, spare: 0 };
  for (const [x, y] of [[-200, 272], [-164, 224], [-187, 282], [-177, 280]]) {
    for (const to of some) { Object.assign(w.st.c, bare, { position: { x, y } }); assert.equal(await w.trips.barred(to), undefined, `${x}, ${y} to ${to.x}, ${to.y}`); }
    Object.assign(w.st.c, bare, { position: { x: -130, y: 150 } });
    assert.match(String(await w.trips.barred({ x: x!, y: y! })), /tiles beyond the outermost loaded turrets; missing for that: 50 more magazines/, 'but not go there');
  }
  assert.deepEqual(home.filter((p) => beyondLine(p, turrets)! > 6), []);
  assert.deepEqual(some.flatMap((a) => some.filter((b) => beyondOnWay(a, b, turrets)! > 6).map((b) => [a, b])), []);
});

test('not beyond the outermost loaded turrets with 59 magazines, without a gun or without good armour; with 60, or back from there, it goes', async () => {
  const w = world(), out = { x: 130, y: 48 };
  w.st.c.spare = TRIP_MAGAZINES - 10 - 1;
  assert.match(String((await w.go(out)).value), /tiles beyond the outermost loaded turrets; missing for that: 1 more magazines \(59 of your own/);
  assert.equal((await w.go({ x: 98, y: 48 })).value, 'there', 'beside the turret');
  w.st.c.spare = 400; w.st.c.gun = null;
  assert.match(String((await w.go(out)).value), /missing for that: a gun$/);
  w.st.c.gun = 'submachine-gun'; w.st.c.armour = null;
  assert.match(String((await w.go(out)).value), /missing for that: heavy armour or better/);
  w.st.c.armour = 'heavy-armor';
  w.st.c.spare = TRIP_MAGAZINES - 10;
  assert.equal((await w.go(out)).value, 'there');
  w.st.c.spare = 0;
  assert.equal((await w.go({ x: 120, y: 48 })).value, 'there', 'back towards the turrets');
  // no nest known about: an early game is not held back
  const early = world({ nests: () => [] });
  assert.equal((await early.go(out)).value, 'there');
});

test('an attack that begins at the target ends a trip on its way; a flight is neither held back nor ended', async () => {
  for (const held of [false, true]) {
    const w = world({ walkMs: 1500, held: () => held });
    setTimeout(() => { w.st.c.alerts = [alarm(100, 50)]; w.st.orders = ['p2: other']; }, 300);
    await w.go({ x: 90, y: 50 });
    const end = String(w.records()[0]!['swarm.trip_ended']);
    if (held) assert.equal(end, 'done'); else assert.match(end, /^turned back on the way to 90, 50: an attack 10 tiles from it/);
  }
});

test('a new order ends a trip at once on safe ground; near an attack it goes on until the ground is safe', async () => {
  const w = world({ walkMs: 5000 }), from = Date.now();
  setTimeout(() => { w.st.orders = ['p3055: now go north']; }, 700);
  const r = await w.go({ x: 60, y: 50 });
  assert.ok(Date.now() - from < 2500, `${Date.now() - from} ms`);
  assert.deepEqual([r.order, w.records()[0]!['swarm.trip_ended'], w.st.c.position], [true, 'ended by a new order', { x: 50, y: 50 }]);
  const hot = world({ walkMs: 2500 });
  hot.st.c.alerts = [alarm(50, 20)];
  setTimeout(() => { hot.st.orders = ['p3055: now go north']; }, 700);
  const away = await hot.go({ x: 50, y: 90 });
  assert.deepEqual([away.order, away.value], [false, 'there']);
});

test('in the chain: an order that ended a duty lets no other begin, and what a step did is told by duty and place', async () => {
  const w = world({ walkMs: 3000 }), ran: string[] = [];
  const book = new DutyBook({ agent: 'a1', tracer: createTracer({ sink: () => {} }) });
  const chain = dutyChain({ book, trip: (k, f, s) => w.trips.run(k, f, s), ordered: async () => false, fuel: { step: async () => { ran.push('fuel'); return undefined; } } as never,
    turns: ['repair', 'belts'].map((name) => ({ name, run: async () => { ran.push(name); if (name === 'repair') await w.p.walkTo({ x: 60, y: 50 }); return undefined; } })) });
  setTimeout(() => { w.st.orders = ['p9: new']; }, 700);
  await chain.step({ boundary: true });
  assert.deepEqual(ran, ['fuel', 'repair']);
  assert.match(chain.did!(), /^fuel 0 s, looked only; repair \d s, walked to 60, 50 \(ended by a new order\)$/);
});

test('a trip of 400 tiles with an attack of 20 s at tile 300 every 2 minutes: at most 10 starts in an hour', async () => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 });
  try {
    const t0 = Date.now(), ms = () => Date.now() - t0, spans: SpanRecord[] = [], me = { x: 0, y: 0 };
    const read = async () => { const wave = Math.floor(ms() / 120_000) * 120_000, tick = 60_000 + Math.round(ms() * 0.06);
      return { tick, position: { ...me }, health: 250, maxHealth: 250, gun: 'submachine-gun', magazines: 10, spare: 100, armour: 'heavy-armor', enemies: [], turrets: [], alerts: ms() - wave < 20_000 ? [{ type: 'turret_fire', name: 'gun-turret', x: 300, y: 0, tick }] : [] } as unknown as Combat; };
    const trips = new Trips({ agent: 'a1', tracer: createTracer({ sink: (s) => spans.push(s) }), hands: {}, read, turrets: async () => [], nests: () => [], leash: Infinity });
    const p = Object.assign(Object.create(Player.prototype), { name: 'a1', travel: async (to: P) => {
      while (me.x < to.x) { if (inputStop()) return { ok: false, reason: 'stopped' }; me.x += 3; await pause(500); } // 6 tiles a second
      return { ok: true, position: to };
    } }) as Player;
    trips.guard(p);
    let over = false;
    const work = (async () => { while (ms() < 3600_000) { await trips.run('fuel', async () => { await p.walkTo({ x: 400, y: 0 }); }); me.x = 0; await pause(5000); } })().finally(() => { over = true; });
    while (!over) { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); mock.timers.tick(500); }
    await work;
    const starts = spans.filter((s) => s.name === 'coded_trip_start').length;
    assert.ok(starts >= 3 && starts <= 10, String(starts));
  } finally { mock.timers.reset(); }
});

test('after an attack turned a trip back the same kind of trip to within 40 tiles rests 2, 4, 8 and 8 minutes; other kinds, places farther off and work run through anyway do not; an arrival ends it', async () => {
  const w = world({ walkMs: 900, turrets: async () => [] }), to = { x: 200, y: 50 };
  const turn = async () => { // an attack that begins while it walks; then the calm minute passes
    setTimeout(() => { w.st.c.alerts = [alarm(150, 50)]; }, 100);
    const n = w.st.walked.length, r = await w.go(to);
    assert.deepEqual([w.st.walked.length, /turned back on the way to 200, 50: an attack/.test(r.went!)], [n + 1, true], r.went);
    w.st.c.alerts = []; w.trips.note({ ...w.st.c, alerts: [] }); w.st.ms += CALM_MS + 1;
  };
  for (const minutes of [2, 4, 8, 8]) {
    await turn();
    const left = minutes * 60_000 - CALM_MS - 1, n = w.st.walked.length;
    const no = await w.go({ x: 200, y: 50 + AGAIN_TILES });
    assert.equal(no.value, `not walked to 200, 90: an attack turned the last such trip back, the next one goes in ${Math.ceil(left / 1000)} s`);
    assert.match(String(no.value), HELD_BACK);
    assert.equal((await w.trips.run('fuel', () => w.trips.waits(to))).value, true, 'work that asks first is told the same');
    w.st.ms += left - 1;
    assert.match(String((await w.go(to)).value), /goes in 1 s$/);
    assert.equal(w.st.walked.length, n);
    w.st.ms += 1;
  }
  await turn();
  const from = { ...w.st.c.position };
  for (const go of [() => w.go({ x: 200, y: 51 + AGAIN_TILES }), () => w.go(to, 'repair'), () => w.go(to, 'magazines before a fight'),
    () => w.trips.run('fuel', () => w.trips.anyway(async () => { await w.p.walkTo({ x: 230, y: 50 }); return 'there'; }))]) {
    w.st.c.position = { ...from };
    assert.equal((await go()).value, 'there');
  }
  // the last one was of the same kind and arrived within 40 tiles: free again, and the next rest is the short one
  w.st.c.position = { ...from };
  assert.equal((await w.go(to)).value, 'there');
  w.st.c.position = { ...from };
  await turn();
  assert.match(String((await w.go(to)).value), /goes in 60 s$/);
  assert.equal(REST_MS, 120_000);
});

test('ten seconds of walking over open land read the board for what happened there at most 6 times; on another surface it is read anew', async () => {
  let reads = 0;
  const both: P[] = [0, 170].flatMap((x) => [{ x, y: 0 }, { x: x + 20, y: 0 }, { x: x + 20, y: 20 }, { x, y: 20 }]), to = { x: 180, y: 12 };
  const w = world({ turrets: async () => both, nests: () => [{ x: 100, y: 100 }], past: async () => { reads++; return []; } });
  Object.assign(w.st.c, { position: { x: 10, y: 10 }, spare: TRIP_MAGAZINES });
  for (let ms = 0; ms <= 10_000; ms += 500) { assert.equal(await w.trips.barred(to), undefined); w.st.ms += 500; } // as the watch asks on the way
  assert.ok(reads >= 2 && reads <= 6, String(reads));
  const n = reads;
  w.st.ms -= 500;
  w.trips.moved();
  await w.trips.barred(to);
  assert.equal(reads, n + 1);
});

test('the line of the turrets: tiles beyond it, none with two turrets, and the place behind the turret nearest to an attack', () => {
  const square: P[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  assert.deepEqual([beyondLine({ x: 130, y: 50 }, square), beyondLine({ x: 80, y: 50 }, square), beyondLine({ x: 130, y: 50 }, square.slice(2))], [30, -20, undefined]);
  const at = behindLine({ x: 120, y: 0 }, square, 40)!;
  assert.deepEqual([at.x, at.y], [95, 0]);
  assert.equal(behindLine({ x: 60, y: 50 }, square, 40), undefined, 'inside: gone to as it is');
  assert.equal(behindLine({ x: 200, y: 0 }, square, 40), undefined, 'no turret near it');
});

test('barred with a combat read at hand makes none of its own', async () => {
  let reads = 0;
  const w = world({ read: async () => { reads++; return undefined as never; } });
  w.st.c.alerts = [alarm(100, 50)];
  assert.match(String(await w.trips.barred({ x: 100, y: 50 }, false, w.st.c)), /an attack/);
  assert.equal(reads, 0);
});

test('a combat read handed on again later does not renew its alerts', async () => {
  const w = world(), seen = { ...w.st.c, alerts: [alarm(100, 50)] };
  assert.match(String(await w.trips.barred({ x: 100, y: 50 }, false, seen)), /an attack/);
  w.st.ms += 29_000;
  await w.trips.barred({ x: 100, y: 50 }, false, seen);
  w.st.ms += CALM_MS - 29_000 + 1000;
  assert.doesNotMatch(String(await w.trips.barred({ x: 100, y: 50 }, false, { ...w.st.c, alerts: [] })), /an attack/);
});

test('no coded trip goes past pentapods on Gleba with neither armour nor ammunition; a trip for arms does', async () => {
  const w = world();
  Object.assign(w.st.c, { surface: 'gleba', armour: null, magazines: 0, position: { x: 0, y: 0 } });
  assert.match(String(await w.trips.barred({ x: 400, y: 320 })), /pentapod raft at 200, 160 and you carry no armour and no ammunition/);
  for (const kind of ['armour before a trip', 'arming']) {
    const t = await w.trips.run(kind, async () => String(await w.trips.barred({ x: 400, y: 320 })));
    assert.doesNotMatch(t.value!, /pentapod/, kind);
  }
  w.st.c.magazines = 10;
  assert.doesNotMatch(String(await w.trips.barred({ x: 400, y: 320 })), /pentapod/);
});
