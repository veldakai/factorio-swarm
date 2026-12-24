// Unit: the duty that empties landed cargo pods, against a small world of pods, chests and a bag, with the real board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import type { Chest } from '../../src/chests.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { placesFor, unclaimedDuty, unclaimedHandsOf, BASE_TILES, ENEMY_TILES, LOOK_MS, NEST_TILES, NO_WAY_MS, REACH_TILES, ROOM, TRIP_GAP_MS, type UnclaimedDutyOptions, type UnclaimedHands } from '../../src/unclaimed-duty.ts';

type Bag = Record<string, number>;
type P = { x: number; y: number };
const chest = (x: number, items: Bag = {}, more: Partial<Chest> = {}): Chest => ({ name: 'iron-chest', x, y: 0, items, tick: 1, ...more });

function world(o: { pods?: { x: number; y?: number; holds: Bag }[]; chests?: Chest[]; bag?: Bag; touched?: number[]; feeds?: number[]; real?: Record<number, Bag>; free?: number[] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unclaimed-')), board = new Board(dir);
  const st = { ms: Date.now(), me: { x: 0, y: 0 }, opened: 'none', cursor: null as unknown, enemies: [] as P[], alerts: [] as object[], hunted: false, walks: [] as number[], health: 250 as number | null };
  const pods = (o.pods ?? [{ x: 10, holds: { inserter: 20 } }]).map((p) => ({ y: 0, ...p })), chests = o.chests ?? [chest(30, { inserter: 5 })], bag: Bag = { ...o.bag };
  const inside = new Map(chests.map((c) => [c.x, { ...(o.real?.[c.x] ?? c.items) }])), puts: [number, string, number | undefined][] = [], free = [...(o.free ?? [])];
  const hands: UnclaimedHands = {
    self: async () => ({ position: st.me, opened: st.opened, cursor: st.cursor, inventory: Object.entries(bag).map(([name, count]) => ({ name, count })) }),
    combat: async () => ({ tick: 10_000, health: st.health, enemies: st.enemies.map((p) => ({ name: 'worm', kind: 'turret', count: 1, nearest: p, distance: Math.hypot(p.x - st.me.x, p.y - st.me.y) })), alerts: st.alerts }) as never,
    pods: async () => pods.filter((p) => Object.keys(p.holds).length).map((p) => ({ name: 'cargo-pod-container', x: p.x, y: p.y, onScreen: true })),
    hunted: async () => st.hunted, freeSlots: async () => free.shift() ?? 40,
    walkTo: async (p) => { st.walks.push(p.x); st.me = { x: p.x, y: p.y }; return { ok: true }; },
    take: async (t) => { const p = pods.find((q) => q.x === t.position.x)!, taken = p.holds; p.holds = {}; for (const [k, n] of Object.entries(taken)) bag[k] = (bag[k] ?? 0) + n; return { ok: true, taken }; },
    look: async (c) => inside.get(c.position.x), worked: async (c) => { const out = !!o.feeds?.includes(c.position.x); return { out, any: out || !!o.touched?.includes(c.position.x) }; },
    put: async (c, item, n) => { const k = n ?? bag[item]!; puts.push([c.position.x, item, n]); bag[item]! -= k; if (!bag[item]) delete bag[item]; const i = inside.get(c.position.x)!; i[item] = (i[item] ?? 0) + k; return { ok: true, moved: k }; },
    changed: () => {},
  };
  const make = (agent = 'mira', more: Partial<UnclaimedDutyOptions> = {}) => unclaimedDuty({ agent, hands, board, chests: async () => chests, trouble: () => false, now: () => st.ms, ...more });
  return { st, board, hands, bag, puts, pods, make, texts: () => board.events('message').map((m) => String(m.text)), end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('takes the items, puts them into the chest that holds them, and says so on the board', async () => {
  const w = world({ bag: { wood: 3 } }), r = await w.make()();
  assert.equal(r!.line, 'Unclaimed items (done for you): Took 20 inserter out of the landed pod at 10, 0. Put 20 inserter into the iron-chest at 30, 0.');
  assert.deepEqual([r!.ran, r!.ok, (r as any).reminder], [true, true, true]);
  assert.deepEqual(w.puts, [[30, 'inserter', undefined]]);
  assert.deepEqual(w.bag, { wood: 3 });
  assert.deepEqual(w.texts(), ['Unclaimed items near 10, 0: mira takes them.', 'Unclaimed items: Took 20 inserter out of the landed pod at 10, 0. Put 20 inserter into the iron-chest at 30, 0.']);
  w.end();
});

test('what the agent carried before stays with it', async () => {
  const w = world({ bag: { inserter: 7 } });
  await w.make()();
  assert.deepEqual(w.puts, [[30, 'inserter', 20]]);
  assert.deepEqual(w.bag, { inserter: 7 });
  w.end();
});

test('an item nobody holds goes where nothing takes from, as it is on the spot; else it stays in the bag', async () => {
  // 20: an inserter works at it. 25: known to feed. 28: a requester chest. 40: free.
  const list = [chest(20), chest(25, {}, { feeds: true }), chest(28, {}, { name: 'requester-chest' }), chest(40)];
  const w = world({ chests: list, touched: [20] });
  await w.make()();
  assert.deepEqual(w.puts.map((p) => p[0]), [40]);
  w.end();
  const none = world({ chests: list.slice(0, 3), touched: [20] }), r = await none.make()();
  assert.deepEqual(none.puts, []);
  assert.match(r!.line, /20 inserter stays in your bag: no fitting chest is known\.$/);
  none.end();
});

test('a chest that no longer holds the item is judged by what it holds now', async () => {
  const w = world({ chests: [chest(30, { inserter: 5 }), chest(50)], real: { 30: { coal: 9 } } });
  await w.make()();
  assert.deepEqual(w.puts.map((p) => p[0]), [50]);
  w.end();
});

test('a chest that feeds a machine gets what it holds already, and nothing else', () => {
  const p = placesFor(['coal', 'pipe'], [chest(5, { coal: 10 }, { feeds: true })], { x: 0, y: 0 }, new Set());
  assert.deepEqual([...p.values()].map((e) => [e.items, e.store]), [[['coal'], []]]);
});

test('one trip in ten minutes on a surface, whoever makes it, also after a restart', async () => {
  const w = world(), mira = w.make();
  await mira();
  w.pods[0]!.holds = { pipe: 50 };
  const started = w.board.events('message')[0]!.at;
  w.st.ms = started + TRIP_GAP_MS - 1;
  assert.equal(await mira(), undefined);
  assert.equal(await w.make()(), undefined, 'restarted');
  assert.equal(await w.make('kit')(), undefined, 'a teammate');
  assert.equal(w.st.walks.filter((x) => x === 10).length, 1);
  w.st.ms = started + TRIP_GAP_MS;
  assert.equal((await w.make('kit')())!.ran, true);
  w.end();
});

test('a teammate that is at it keeps the others off', async () => {
  const w = world();
  await w.board.claimFuel('kit', ['unclaimed-items'], 60_000);
  assert.equal(await w.make()(), undefined);
  assert.deepEqual([w.st.walks, w.texts()], [[], []]);
  w.end();
});

test('no trip: busy hands, an attack, news, a full bag, enemies, nests, a demolisher, too far, no base, a claimed place, a trip held back', async () => {
  const cases: [string, (w: ReturnType<typeof world>) => Partial<UnclaimedDutyOptions> | void | Promise<void>, Parameters<typeof world>[0]?][] = [
    ['window', (w) => { w.st.opened = 'entity'; }], ['hand', (w) => { w.st.cursor = { name: 'pipe' }; }], ['dead', (w) => { w.st.health = null; }],
    ['attack', (w) => { w.st.alerts = [{ type: 'entity_destroyed', name: 'pipe', x: 0, y: 0, tick: 9_999 }]; }],
    ['trouble', () => ({ trouble: () => true })], ['news', () => ({ interrupt: async () => true })], ['bag', () => {}, { free: [ROOM - 1] }],
    ['enemy', (w) => { w.st.enemies = [{ x: 10, y: ENEMY_TILES }]; }], ['nest', () => ({ nests: () => [{ x: 10, y: NEST_TILES }] })], ['demolisher', (w) => { w.st.hunted = true; }],
    ['far', () => {}, { pods: [{ x: REACH_TILES + 1, holds: { pipe: 1 } }], chests: [chest(REACH_TILES)] }], ['no base', () => {}, { chests: [chest(10 + BASE_TILES + 1)] }],
    ['claimed', async (w) => { await w.board.claimArea('kit', { x1: 5, y1: -5, x2: 15, y2: 5 }, 'mine'); }], ['held back', () => ({ waits: async () => true })],
  ];
  for (const [name, set, o] of cases) {
    const w = world(o), more = await set(w);
    assert.equal(await w.make('mira', more ?? {})(), undefined, name);
    assert.deepEqual([w.st.walks, w.texts()], [[], []], name);
    w.end();
  }
  // at exactly the bounds it goes
  const w = world({ pods: [{ x: REACH_TILES, holds: { pipe: 1 } }], chests: [chest(REACH_TILES - BASE_TILES)], free: [ROOM] });
  assert.equal((await w.make('mira', { nests: () => [{ x: REACH_TILES, y: NEST_TILES + 1 }] })())!.ran, true);
  w.end();
});

test('a full bag ends the taking; the next pod waits', async () => {
  const w = world({ pods: [{ x: 10, holds: { inserter: 20 } }, { x: 12, holds: { pipe: 50 } }], free: [ROOM, 0] }), r = await w.make()();
  assert.match(r!.line, /Not all: your bag is full\.$/);
  assert.deepEqual(w.pods[1]!.holds, { pipe: 50 });
  assert.deepEqual(w.puts, [[30, 'inserter', undefined]]);
  w.end();
});

test('stopped after the taking, it puts the items away at its next turn without a second trip', async () => {
  const w = world(), stop = new AbortController(), take = w.hands.take;
  w.hands.take = async (t) => { const r = await take(t); stop.abort(); return r; };
  const duty = w.make(), first = await duty(stop.signal);
  assert.match(first!.line, /Still to put away: 20 inserter \(something else came first\)/);
  const next = await duty();
  assert.equal(next!.line, 'Unclaimed items you took (20 inserter): Put 20 inserter into the iron-chest at 30, 0.');
  assert.equal(await duty(), undefined);
  assert.equal(w.st.walks.filter((x) => x === 10).length, 1);
  w.end();
});

test('a sense that fails is told, gives the claim back and is no crash', async () => {
  const w = world(), errors: string[] = [];
  w.hands.take = async () => { throw new Error('there is no character'); };
  assert.equal(await w.make('mira', { failed: (e) => { errors.push((e as Error).message); } })(), undefined);
  assert.deepEqual(errors, ['there is no character']);
  assert.deepEqual(await w.board.claimFuel('kit', ['unclaimed-items'], 1000), ['unclaimed-items']);
  w.end();
});

test('without pods the chests are not asked for, and it looks once a minute', async () => {
  const w = world({ pods: [] });
  let looks = 0, asked = 0;
  w.hands.pods = async () => { looks++; return []; };
  const duty = w.make('mira', { chests: async () => { asked++; return []; } });
  await duty(); await duty();
  w.st.ms += LOOK_MS;
  await duty();
  assert.deepEqual([looks, asked], [2, 0]);
  w.end();
});

test('the real hands: a pod taken from is no longer remembered as full, and an inserter either way or a drill makes a chest unfit', async () => {
  const memory = new Memory(), beside: object[] = [];
  memory.remember('at', 'cargo-pod-container@-9.5,8.13', { name: 'cargo-pod-container' }, { tick: 1, wall: 1 });
  const h = unclaimedHandsOf({ takeFrom: async () => ({ ok: true, taken: { pipe: 1 } }), nearby: async () => beside, looks: { changed: (k: string, key?: string) => memory.invalidate(k, key) } } as never);
  await h.take({ name: 'cargo-pod-container', position: { x: -9.5, y: 8.126 } });
  assert.equal(memory.recall('at', 'cargo-pod-container@-9.5,8.13', { tick: 1, wall: 1 })!.invalid, true);
  const c = { name: 'iron-chest', position: { x: 0.5, y: 0.5 } }, at = async (e: object) => { beside.splice(0, 9, e); const w = await h.worked(c); return [w.out, w.any]; };
  const inserter = (x: number, direction: number) => ({ name: 'inserter', type: 'inserter', position: { x, y: 0.5 }, direction });
  assert.deepEqual([await at(inserter(1.5, 12)), await at(inserter(1.5, 4)), await at(inserter(1.5, 0)), await at({ name: 'electric-mining-drill', type: 'mining-drill', position: { x: 2, y: 0 } })], [[true, true], [false, true], [false, false], [false, true]]);
  const loader = (x: number, y: number) => ({ name: 'loader', type: 'loader', position: { x, y }, direction: 4 });
  assert.deepEqual([await at(loader(2, 0.5)), await at(loader(2, 1.5))], [[true, true], [false, false]], 'in line with the chest, and one that runs past it');
});

test('a chest of packs that feeds a line stays untouched although a stray magazine lies in it, known or seen only on the spot', async () => {
  const pods = () => [{ x: 10, holds: { 'firearm-magazine': 600 } }], packs = { 'automation-science-pack': 900, 'firearm-magazine': 1 };
  const known = world({ pods: pods(), chests: [chest(20, packs, { feeds: true }), chest(40)], feeds: [20] });
  await known.make()();
  assert.deepEqual(known.puts.map((p) => p[0]), [40]);
  known.end();
  // the inserter is news; the look on the spot shows the packs; the packs were there at the last look and are used up now
  for (const [items, real] of [[packs, packs], [{ 'firearm-magazine': 1 }, packs], [packs, { 'firearm-magazine': 1 }]] as Bag[][]) {
    const w = world({ pods: pods(), chests: [chest(20, items!), chest(40)], real: { 20: real! }, feeds: [20] });
    await w.make()();
    assert.deepEqual(w.puts.map((p) => p[0]), [40]);
    w.end();
  }
  const none = world({ pods: pods(), chests: [chest(20, packs)], feeds: [20] });
  assert.match((await none.make()())!.line, /600 firearm-magazine stays in your bag/);
  assert.deepEqual(none.puts, []);
  none.end();
  // one that feeds and holds this item alone is its supply
  const own = world({ pods: pods(), chests: [chest(20, { 'firearm-magazine': 9 }, { feeds: true }), chest(40)], feeds: [20] });
  await own.make()();
  assert.deepEqual(own.puts.map((p) => p[0]), [20]);
  own.end();
});

test('a pod that cannot be reached is left alone for an hour by everybody and said once', async () => {
  const w = world(), walk = w.hands.walkTo, said = 'Unclaimed items at 10, 0 cannot be reached (no path): left alone for an hour.';
  w.hands.walkTo = async (p, r, ms) => { const a = await walk(p, r, ms); return p.x === 10 ? { ok: false, reason: 'no path' } : a; };
  assert.equal((await w.make()())!.line, `Unclaimed items (done for you): ${said}`);
  const at = w.board.events('message').at(-1)!.at;
  for (const ms of [at + TRIP_GAP_MS, at + NO_WAY_MS - 1]) for (const who of ['mira', 'kit']) { w.st.ms = ms; assert.equal(await w.make(who)(), undefined); }
  assert.deepEqual(w.texts(), ['Unclaimed items near 10, 0: mira takes them.', said]);
  w.st.ms = at + NO_WAY_MS;
  await w.make('kit')();
  assert.equal(w.st.walks.length, 2);
  w.end();
  // without a board this process remembers it
  const alone = world(), duty = alone.make('mira', { board: undefined });
  alone.hands.walkTo = async (p) => { alone.st.walks.push(p.x); return { ok: false, reason: 'no path' }; };
  await duty();
  alone.st.ms += NO_WAY_MS - 1;
  assert.equal(await duty(), undefined);
  assert.equal(alone.st.walks.length, 1);
  alone.end();
});

test('a walk that an order ended says nothing about the way', async () => {
  const w = world(), stop = new AbortController();
  w.hands.walkTo = async () => { stop.abort(); return { ok: false, reason: 'stopped' }; };
  assert.match((await w.make()(stop.signal))!.line, /Not all: something else came first\.$/);
  assert.equal(w.texts().length, 1);
  w.end();
});

test('magazines that went into the gun are named and not looked for in the bag', async () => {
  const w = world({ pods: [{ x: 10, holds: { 'firearm-magazine': 100 } }], chests: [chest(30, { 'firearm-magazine': 5 })], bag: { 'firearm-magazine': 50 } }), take = w.hands.take;
  w.hands.take = async (t) => { const r = await take(t); w.bag['firearm-magazine']! -= 40; return { ...r, in_ammo_slots: { 'firearm-magazine': 40 } }; };
  assert.match((await w.make()())!.line, /Took 100 firearm-magazine out of .* Of these 40 firearm-magazine went into your gun's ammunition slots \(in_ammo_slots\)\. Put 60 firearm-magazine into/);
  assert.deepEqual(w.puts, [[30, 'firearm-magazine', 60]], 'the 50 carried before stay');
  w.end();
});

test('a take whose cursor missed is tried once more, another failure is not', async () => {
  for (const [reason, misses, takes, ran] of [['the cursor is not on the target: nothing clicked', 1, 2, true], ['the cursor is not on the target: nothing clicked', 9, 2, false], ['out of reach', 9, 1, false]] as const) {
    const w = world(), take = w.hands.take;
    let n = 0;
    w.hands.take = async (t) => (n++ < misses ? { ok: false, reason } : take(t));
    assert.equal((await w.make()())!.ran, ran);
    assert.equal(n, takes, reason);
    w.end();
  }
});
