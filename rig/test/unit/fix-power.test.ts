// Unit: fix_power on a small fake world with real wiring rules: poles within wire reach are one line, a line with a steaming engine has
// power, a machine in a pole's square hangs on its line. The main case is the one of a live game: a gap of 7.62 tiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aroundMe, bridgeGap, fixPower, hasPower, nearestPair, type FixHands } from '../../src/routines/fix-power.ts';
import { Cancelled } from '../../src/cancel.ts';
import { fixPlant, steamTrouble, type SteamNet, type Source } from '../../src/routines/fix-plant.ts';
import type { Boiler, Plant } from '../../src/plant.ts';

type XY = { x: number; y: number };
const P = (x: number, y: number): XY => ({ x, y });
const box = (p: XY, hx: number, hy = hx) => ({ left_top: P(p.x - hx, p.y - hy), right_bottom: P(p.x + hx, p.y + hy) });
const dist = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);
const WEST = [[-13.5, -57.5], [-13.5, -54.5], [-7.5, -51.5], [-1.5, -48.5], [4.5, -45.5]];
const EAST = [[11.5, -42.5], [17.5, -39.5], [23.5, -36.5], [29.5, -33.5], [35.5, -30.5], [41.5, -27.5], [47.5, -24.5], [53.5, -21.5], [59.5, -18.5], [65.5, -15.5], [71.5, -12.5], [77.5, -14.5], [76.5, -13.5], [81.5, -14.5]];
/** Wire and half the side of the powered square of the larger poles. */
const KIND: Record<string, [wire: number, supply: number, half: number]> = { 'small-electric-pole': [7.5, 2.5, 0.15], 'medium-electric-pole': [9, 3.5, 0.15], 'big-electric-pole': [32, 2, 0.65] };
type Pole = XY & { name?: string };
const kindOf = (p: Pole) => KIND[p.name ?? 'small-electric-pole']!;
const DRILL = { name: 'electric-mining-drill', position: P(79.5, -12.5) };

function world(o: { poles?: number[][]; drill?: XY; coal?: number; water?: boolean; bag?: Record<string, number>; engine?: boolean; low?: boolean; blocked?: (p: XY) => boolean; claimed?: boolean; /** The engine is not joined to the boiler. */ loose?: boolean; boiler?: boolean; over?: Record<string, unknown>; surface?: string; /** What makes the steam on the engine's pipe, when not the boiler. */ pipe?: unknown[]; /** The first pole's line has power without an engine. */ fed?: boolean; /** A second engine that works. */ second?: boolean; /** Poles of other kinds beside those of poles. */ large?: Pole[] } = {}) {
  const st = { pos: P(70, -10), poles: [...(o.poles ?? [...WEST, ...EAST]).map(([x, y]) => P(x, y)), ...(o.large ?? [])] as Pole[], coal: o.coal ?? 5, bag: { 'small-electric-pole': 5, ...(o.bag ?? {}) } as Record<string, number>,
    selected: null as null | { name: string; position: XY }, log: [] as string[], maps: [] as any[], boxes: [] as any[], releases: 0 };
  const drill = { ...DRILL, position: o.drill ?? DRILL.position };
  const engine = { name: 'steam-engine', position: P(-16.5, -61.5) }, boiler = { name: 'boiler', position: P(-16.5, -58) };
  const lineOf = (): number[] => { // equal numbers: one line
    const id = st.poles.map((_, i) => i + 1);
    for (let again = true; again;) { again = false; st.poles.forEach((p, i) => st.poles.forEach((q, j) => { if (id[i] < id[j] && dist(p, q) <= Math.min(kindOf(p)[0], kindOf(q)[0])) { id[j] = id[i]; again = true; } })); }
    return id;
  };
  const netOf = (p: XY, hx: number, hy = hx) => { const ids = lineOf(); const k = st.poles.findIndex((q) => Math.abs(q.x - p.x) < kindOf(q)[1] + hx && Math.abs(q.y - p.y) < kindOf(q)[1] + hy); return k < 0 ? undefined : ids[k]; };
  const steam = () => st.coal > 0 && o.water !== false && !o.loose;
  const status = () => { const n = netOf(drill.position, 1.4); if (o.fed) return n !== undefined && n === lineOf()[0] ? 'working' : 'no_power'; return n !== undefined && o.engine !== false && n === netOf(engine.position, 1.25, 2.35) && steam() ? (o.low ? 'low_power' : 'working') : 'no_power'; };
  const inside = (p: XY, b: any) => p.x >= b.left_top.x && p.x <= b.right_bottom.x && p.y >= b.left_top.y && p.y <= b.right_bottom.y;
  const answer = (code: string): unknown => {
    const A = JSON.parse(code.match(/\[==\[(.*)\]==\]/s)![1]);
    if (code.includes('fluidbox_prototypes')) return Object.fromEntries(Object.entries(KIND).map(([name, [wire, supply_area, half]]) => [name, { name, item: name, supports_direction: false, box: box(P(0, 0), half), tile_width: half > 0.5 ? 2 : 1, tile_height: half > 0.5 ? 2 : 1, fluidboxes: [], supply_area, wire }]));
    if (code.includes('can_place_entity')) return A.list.map((c: any) => [!(o.blocked?.(c.position) || st.poles.some((p) => dist(p, c.position) < 0.5) || inside(c.position, box(drill.position, 1.5))), false]);
    if (code.includes('local e = P.selected')) {
      if (!st.selected) return {};
      if (st.selected.name === 'chemical-plant') return { name: 'chemical-plant', type: 'assembling-machine', position: st.selected.position, status: 'fluid_ingredient_shortage' };
      if (st.selected.name === 'boiler') return { name: 'boiler', type: 'boiler', position: boiler.position, status: o.water === false ? 'no_input_fluid' : st.coal ? 'working' : 'no_fuel', ...(st.coal ? { fuel: [{ name: 'coal', count: st.coal }] } : {}) };
      const s = status();
      return { name: drill.name, type: 'mining-drill', position: drill.position, status: s, electric: netOf(drill.position, 1.4) === undefined ? { connected: false } : { connected: true, charge: s === 'working' ? 1 : 0 } };
    }
    if (code.includes("'electric-pole', 'generator', 'boiler'")) {
      st.boxes.push(A.box);
      const ids = lineOf();
      const poles = st.poles.map((p, i) => ({ name: p.name ?? 'small-electric-pole', position: P(p.x, p.y), network: ids[i] })).filter((p) => inside(p.position, A.box));
      const seesPlant = o.engine !== false && inside(engine.position, A.box);
      return { poles: poles.length ? poles : {}, engines: seesPlant ? [{ ...engine, box: box(engine.position, 1.25, 2.35), network: netOf(engine.position, 1.25, 2.35), status: steam() ? 'working' : 'no_input_fluid' },
        ...(o.second ? [{ ...engine, position: P(-13.5, -61.5), box: box(P(-13.5, -61.5), 1.25, 2.35), network: netOf(engine.position, 1.25, 2.35), status: 'working' }] : [])] : {},
        boilers: seesPlant && o.boiler !== false ? [boiler] : {}, machine: { box: box(drill.position, 1.4), network: netOf(drill.position, 1.4) } };
    }
    if (code.includes('local start = S.find_entities_filtered')) return { engines: [{ ...engine, ...engine.position, steam: steam() ? 100 : 0 }], sources: o.pipe ?? (o.boiler !== false && !o.loose ? [{ ...boiler, ...boiler.position, type: 'boiler' }] : {}) };
    throw new Error('unexpected lua ' + code.slice(0, 80));
  };
  const hands: any = {
    name: 'a1', bridge: { raw: async (r: any) => ({ ok: true, result: JSON.stringify(answer(r.code)) }) },
    self: async () => ({ ...(o.surface ? { surface: o.surface } : {}), position: st.pos, reach: { build: 10, reach: 10, resource: 2.7 }, inventory: Object.entries(st.bag).map(([name, count]) => ({ name, count })), cursor: null, crafting: [] }),
    nearby: async (_r: number, q: any) => (q.names?.includes(drill.name) && dist(q.center, drill.position) <= 1.5 ? [{ ...drill, type: 'mining-drill', box: box(drill.position, 1.4), direction: 8, minable: true, dist: 0 }]
      : q.types ? [{ ...drill, type: 'mining-drill', box: box(drill.position, 1.5), direction: 8, minable: true, dist: 0 }] : []),
    walkTo: async (p: XY) => { st.log.push('walk'); st.pos = p; return { ok: true, position: p }; },
    select: async (e: any) => { st.selected = e; return { ok: true, screen: P(0, 0) }; },
    closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => { st.releases++; },
    craft: async (item: string, n: number) => { st.log.push(`craft ${n}`); if (!((st.bag.wood ?? 0) >= n)) return { ok: false, reason: 'missing ingredients', why: 'you lack 1 wood' }; st.bag.wood -= n; st.bag[item] = (st.bag[item] ?? 0) + 2 * n; return { ok: true, queued: n }; },
    place: async (item: string, p: XY) => {
      if (o.claimed) return { ok: false, reason: 'refused: claimed by kit', refused: true };
      if (!st.bag[item]) return { ok: false, reason: 'not in inventory' };
      st.bag[item]--; st.poles.push({ ...p, name: item }); st.log.push('place');
      return { ok: true, entity: { name: item, position: p } };
    },
    insertInto: async (e: any, item: string, n: number) => { st.log.push(`insert ${e.name} ${n}`); st.bag[item] -= n; st.coal += n; return { ok: true, moved: n, requested: n }; },
    ...(o.over ?? {}),
  };
  const map = async (a: any) => { st.maps.push(a); return { ok: true as const, value: { rect: { left_top: P(a.left_top.x - 1, a.left_top.y - 1), right_bottom: P(a.right_bottom.x + 1, a.right_bottom.y + 1) } } }; };
  let t = 0;
  /** The boiler as plant.ts reads it, without a fault but its fuel. */
  const sound = (more: Partial<Boiler> = {}): Plant => ({ boilers: [{ name: 'boiler', ...boiler.position, direction: 0, box: box(boiler.position, 1.29, 0.79), water: 200, steam: 0, ports: [], out: [{ x: -16.5, y: -59.5, dx: 0, dy: -1, to: 'steam-engine' }], run: 1, ...more }], engines: [], pumps: [], runs: [] });
  const go = (more: Record<string, unknown> = {}) => fixPower(hands as FixHands, { machine: drill, map, remembered: [engine], gapMs: 0, now: () => (t += 20), plant: async () => sound(), sources: async () => [], window: async () => ({}), feed: async () => null, ...more });
  const lines = async () => (answer(`[==[${JSON.stringify({ box: box(P(0, 0), 1000) })}]==] 'electric-pole', 'generator', 'boiler'`) as any).poles;
  return { st, go, sound, lines };
}

test('the live case: a gap of 7.62 tiles is named and one pole at about 8, -44 mends it', async () => {
  const w = world();
  const r = await w.go();
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.placed.length, 1);
  assert.ok(dist(r.placed[0].position, P(8, -44)) < 1, JSON.stringify(r.placed));
  assert.match(r.cause, /^the pole line is broken: the poles at 4\.5, -45\.5 and 11\.5, -42\.5 are 7\.62 tiles apart and a small pole's wire reaches 7\.5$/);
  assert.equal(r.status, 'working');
  assert.deepEqual(w.st.log.filter((l) => l !== 'walk'), ['place']);
});

test('the map is opened before the line is read, and only the rectangle it showed is read', async () => {
  const w = world();
  assert.ok((await w.go()).ok);
  assert.equal(w.st.maps.length, 1);
  for (const b of w.st.boxes) assert.deepEqual(b, { left_top: P(w.st.maps[0].left_top.x - 1, w.st.maps[0].left_top.y - 1), right_bottom: P(w.st.maps[0].right_bottom.x + 1, w.st.maps[0].right_bottom.y + 1) });
});

test('a plant nobody remembers: the map is zoomed out until an engine shows', async () => {
  const w = world();
  const r = await w.go({ remembered: [] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(w.st.maps.length, 2);
});

test('power already: it says so, opens no map and changes nothing', async () => {
  const w = world({ poles: [...WEST, [8.5, -43.5], ...EAST] });
  const r = await w.go();
  assert.ok(r.ok && /has power/.test(r.cause), JSON.stringify(r));
  assert.deepEqual([w.st.maps.length, w.st.log.includes('place')], [0, false]);
});

test('no pole reaches the machine: poles from the line with power to it', async () => {
  const w = world({ poles: [...WEST, [8.5, -43.5], ...EAST.slice(0, 9)] });
  const r = await w.go();
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.cause, /^no pole reaches the electric-mining-drill at 79\.5, -12\.5: the nearest is at 59\.5, -18\.5/);
  assert.ok(r.placed.length >= 2 && r.placed.length <= 4, JSON.stringify(r.placed));
});

test('two causes in one call: the gap, then the empty boiler', async () => {
  const w = world({ coal: 0, bag: { coal: 30 } });
  const r = await w.go();
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.cause, /pole line is broken.*; then the boiler at -16\.5, -58 has no fuel/);
  assert.ok(r.did.includes('put 20 coal in the boiler at -16.5, -58'), r.did.join());
});

test('an empty boiler of a plant that cannot be read, or that is not seen on the map, is not fed, and that is said', async () => {
  for (const [plant, why] of [[async () => { throw new Error('bridge timeout'); }, /the boilers and pipes could not be read: bridge timeout/], [async () => ({ boilers: [], engines: [], pumps: [], runs: [] }), /it was not seen on the map/]] as const) {
    const w = world({ poles: [...WEST, [8.5, -43.5], ...EAST], coal: 0, bag: { coal: 30 } }), r = await w.go({ plant });
    assert.ok(!r.ok && /^nothing was put in the boiler at -16\.5, -58/.test(r.reason) && why.test(r.reason), JSON.stringify(r));
    assert.equal(w.st.bag.coal, 30);
  }
});

test('an empty boiler beside a belt: left to an inserter with power, fed by hand when the inserter has none', async () => {
  for (const [status, moved] of [['waiting_for_source_items', 0], ['no_power', 20], ['not_plugged_in_electric_network', 20]] as const) {
    const w = world({ poles: [...WEST, [8.5, -43.5], ...EAST], coal: 0, bag: { coal: 30 } });
    const r = await w.go({ plant: async () => w.sound({ fuel: w.st.coal, belt: { x: -16.5, y: -55.5, status } }) });
    assert.equal(30 - w.st.bag.coal!, moved, JSON.stringify(r));
    assert.equal(r.ok, moved > 0, JSON.stringify(r));
  }
});

test('an empty boiler and no coal in the bag: says what to bring', async () => {
  const r = await world({ poles: [...WEST, [8.5, -43.5], ...EAST], coal: 0 }).go();
  assert.ok(!r.ok && /you carry no coal/.test(r.reason) && r.missing?.coal, JSON.stringify(r));
});

test('no water, no engine: setup_power is named, nothing is placed', async () => {
  const line = [...WEST, [8.5, -43.5], ...EAST];
  const dry = await world({ poles: line, water: false }).go();
  assert.ok(!dry.ok && /setup_power/.test(dry.reason) && /has no water/.test(dry.cause), JSON.stringify(dry));
  const none = await world({ poles: line, engine: false }).go();
  assert.ok(!none.ok && /no steam engine on the map .*setup_power/.test(none.reason), JSON.stringify(none));
});

test('an engine on no pole is joined to the line; one without a boiler or not joined to it is left to setup_power', async () => {
  const r = await world({ poles: [...WEST.slice(2), [8.5, -43.5], ...EAST] }).go();
  assert.ok(r.ok && r.placed.length >= 1, JSON.stringify(r));
  assert.match(r.cause, /^the steam-engine at -16\.5, -61\.5 is not joined to any pole/);
  const line = [...WEST, [8.5, -43.5], ...EAST];
  for (const [o, cause] of [[{ loose: true }, /not joined to it/], [{ boiler: false, coal: 0 }, /no boiler stands beside it/]] as const) {
    const w = world({ poles: line, ...o }), s = await w.go();
    assert.ok(!s.ok && /setup_power/.test(s.reason) && cause.test(s.cause) && !w.st.log.includes('place'), JSON.stringify(s));
  }
});

test('too many machines: said, not mended', async () => {
  const w = world({ poles: [...WEST, [8.5, -43.5], ...EAST], low: true });
  const r = await w.go();
  assert.ok(!r.ok && /more machines hang on it than it can feed/.test(r.cause), JSON.stringify(r));
  assert.ok(!w.st.log.includes('place'));
});

test('no poles: made by hand with wood in the bag; without wood the missing pole and its parts are named and nothing is placed', async () => {
  const w = world({ bag: { 'small-electric-pole': 0, wood: 1 } });
  const r = await w.go();
  assert.ok(r.ok && w.st.log.includes('craft 1'), JSON.stringify(r));
  const no = await world({ bag: { 'small-electric-pole': 0 } }).go();
  assert.ok(!no.ok, 'cannot');
  assert.match(no.reason, /^missing 1 small-electric-pole \(one craft of 1 wood and copper cable makes 2\): you lack 1 wood$/);
  assert.deepEqual(no.missing, { 'small-electric-pole': 1 });
});

test('a spot inside a teammate\'s claim ends the call with the reason', async () => {
  const r = await world({ claimed: true }).go();
  assert.ok(!r.ok && /claimed by kit/.test(r.reason), JSON.stringify(r));
});

test('stopped by a chat line, out of time, a sense that throws: a result with what was done, hands released', async () => {
  const c = new AbortController();
  const w = world({ over: { closeGui: async () => { c.abort(new Cancelled('chat')); return { ok: true }; } } });
  const r = await w.go({ signal: c.signal });
  assert.ok(!r.ok && r.interrupted === 'chat' && /Call fix_power again/.test(r.reason) && w.st.releases > 0, JSON.stringify(r));
  const late = await world().go({ maxSeconds: 0.06 });
  assert.ok(!late.ok && /^out of time/.test(late.reason), JSON.stringify(late));
  const bad = world({ over: { place: async () => { throw new Error('No manual crafter'); } } });
  const b = await bad.go();
  assert.ok(!b.ok && /error: No manual crafter/.test(b.reason) && bad.st.releases > 0, JSON.stringify(b));
});

test('bridgeGap: as few poles as the wire allows, every step within it, blocked tiles avoided; null when nothing is free', async () => {
  const all = async (t: XY[]) => t.map(() => true);
  for (const [b, n] of [[P(14, 0), 1], [P(15, 0), 2], [P(40, 9), 5]] as const) {
    const a = P(0.5, 0.5), to = P(b.x + 0.5, b.y + 0.5);
    const chain = (await bridgeGap(a, to, 7.4, all))!;
    assert.equal(chain.length, n, JSON.stringify(chain));
    [a, ...chain, to].reduce((p, q) => { assert.ok(dist(p, q) <= 7.4, JSON.stringify([p, q])); return q; });
  }
  const wet = (await bridgeGap(P(4.5, -45.5), P(11.5, -42.5), 7.4, async (t) => t.map((p) => p.x > 9)))!;
  assert.ok(wet.length === 1 && wet[0].x > 9);
  assert.equal(await bridgeGap(P(0.5, 0.5), P(14.5, 0.5), 7.4, async (t) => t.map(() => false)), null);
});

test('nearestPair and hasPower', () => {
  const p = (x: number) => ({ position: P(x, 0) });
  assert.deepEqual(nearestPair([p(0), p(5)], [p(20), p(12)])?.gap, 7);
  assert.equal(nearestPair([], [p(1)]), null);
  const v = (status: string, electric?: { connected: boolean; charge?: number }) => hasPower({ name: 'd', type: 'mining-drill', position: P(0, 0), status, electric });
  assert.deepEqual([v('working', { connected: true, charge: 1 }), v('no_power', { connected: true, charge: 0 }), v('low_power', { connected: true, charge: 0.4 }), v('waiting', { connected: false }), v('no_ingredients', { connected: true, charge: 0 })], [true, false, false, false, false]);
});

test('a map area centred a few tiles beside the character is centred on it and still holds all of the area; a far one stays', () => {
  const a = { left_top: P(-64, -64), right_bottom: P(64, 64) };
  assert.deepEqual(aroundMe(a, P(3, -2)), { left_top: P(-64, -68), right_bottom: P(70, 64) });
  assert.deepEqual(aroundMe(a, P(10, 0)), { left_top: P(-64, -64), right_bottom: P(84, 64) });
  assert.equal(aroundMe(a, P(10.1, 0)), a);
});

// Vulcanus: the plant in the west and a far group on medium poles, joined by nothing.
const PLANT = [{ ...P(-14, -59), name: 'big-electric-pole' }], FAR = [{ ...P(79.5, -15.5), name: 'medium-electric-pole' }];
const gapOf = (more: Parameters<typeof world>[0] = {}) => world({ poles: [], large: [...PLANT, ...FAR], surface: 'vulcanus', bag: { 'small-electric-pole': 0 }, ...more });

test('no wood on the planet: a gap of 102 tiles is closed with big poles from the bag, never with small ones', async () => {
  const w = gapOf({ bag: { 'small-electric-pole': 0, 'medium-electric-pole': 2, 'big-electric-pole': 6 } }), r = await w.go();
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([[...new Set(r.placed.map((p) => p.name))], r.placed.length, w.st.log.some((l) => l.startsWith('craft'))], [['big-electric-pole'], 4, false]);
  assert.ok(r.placed.every((p) => Number.isInteger(p.position.x) && Number.isInteger(p.position.y)));
});

test('no wood and no poles: the answer asks for the larger kind that lacks least; one small pole in the bag changes nothing', async () => {
  for (const small of [0, 1]) {
    const r = await gapOf({ bag: { 'small-electric-pole': small } }).go();
    assert.deepEqual([r.ok, (r as any).missing], [false, { 'big-electric-pole': 4 }], JSON.stringify(r));
    assert.doesNotMatch(JSON.stringify(r), /1 wood/);
  }
});

test('a short gap between a big and a medium pole takes one medium pole, and asks for one when the small ones do not do', async () => {
  const near = [...PLANT, { ...P(63, -14), name: 'big-electric-pole' }, ...[[13, -46], [40, -30]].map(([x, y]) => ({ ...P(x!, y!), name: 'big-electric-pole' }))];
  const w = gapOf({ large: [...near, ...FAR], bag: { 'small-electric-pole': 0, 'medium-electric-pole': 1, 'big-electric-pole': 1 } }), r = await w.go();
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.placed.map((p) => p.name), ['medium-electric-pole']);
  const lacks = await gapOf({ large: [...near, ...FAR], bag: { 'small-electric-pole': 1 } }).go();
  assert.deepEqual((lacks as any).missing, { 'medium-electric-pole': 1 }, JSON.stringify(lacks));
});

test('on Nauvis small poles stay the first choice, and what the answer asks for when all kinds lack', async () => {
  const w = world({ surface: 'nauvis', bag: { 'small-electric-pole': 1, 'medium-electric-pole': 5 } }), r = await w.go();
  assert.deepEqual([r.ok, r.placed.map((p) => p.name)], [true, ['small-electric-pole']], JSON.stringify(r));
  const none = await world({ surface: 'nauvis', bag: { 'small-electric-pole': 0 } }).go();
  assert.deepEqual((none as any).missing, { 'small-electric-pole': 1 });
  const medium = await world({ surface: 'nauvis', bag: { 'small-electric-pole': 0, 'medium-electric-pole': 5 } }).go();
  assert.deepEqual(medium.placed.map((p) => p.name), ['medium-electric-pole'], JSON.stringify(medium));
});

// The live case of the steam: engines fed by pipe from chemical plants with acid-neutralisation; no boiler and no water anywhere.
const ENGINE = { name: 'steam-engine', type: 'generator', position: P(98.5, 14.5) };
const ACID: Source = { name: 'chemical-plant', type: 'assembling-machine', x: 97.5, y: 34.5, recipe: 'acid-neutralisation', needs: [{ name: 'calcite' }, { name: 'sulfuric-acid', fluid: true }] };

function steamPlant(o: { /** The status by the x of the source hovered. */ statusAt?: Record<number, string>; sources?: Source[]; /** Steam in the asked engine and in another one, look by look. */ looks?: [number, number?][]; status?: string; surface?: string; leaves?: boolean; contents?: { name: string; count: number }[] } = {}) {
  const st = { reads: 0, hovered: [] as string[], causes: [] as string[], maps: 0 };
  const looks = o.looks ?? [[0]];
  const net = (): SteamNet => { const [a, b] = looks[Math.min(st.reads, looks.length - 1)]!; return { engines: [{ name: 'steam-engine', ...ENGINE.position, steam: a }, ...(b === undefined ? [] : [{ name: 'steam-engine', x: 102.5, y: 14.5, steam: b }])], sources: o.sources ?? [ACID], ...(o.leaves ? { leaves: true } : {}) }; };
  const run = () => fixPlant({
    h: { name: 'a1', self: async () => ({ surface: o.surface ?? 'vulcanus', inventory: [] }) } as any,
    map: async (area) => { st.maps++; return { rect: area }; }, left: () => 60_000, because: (c) => st.causes.push(c), did: [], pumps: [], now: Date.now, gapMs: 0,
    look: async (e) => { st.hovered.push(`${e.name} ${e.position.x},${e.position.y}`); return { v: { name: e.name, type: 'assembling-machine', position: e.position, status: o.statusAt?.[e.position.x] ?? o.status ?? 'fluid_ingredient_shortage', contents: o.contents } }; },
    read: async () => ({ boilers: [], engines: [{ name: 'steam-engine', ...ENGINE.position, box: box(ENGINE.position, 1.25, 2.35), steam: looks[0]![0], ports: [] }], pumps: [], runs: [] }),
    steam: async () => { const n = net(); st.reads++; return n; },
  }, ENGINE);
  return { st, run };
}
const BUILD = /place a boiler with|setup_power|boiler is missing/;

test('steam from a chemical plant: it is named with its place and what it lacks, and no boiler is asked for', async () => {
  for (const [status, contents, lack] of [['fluid_ingredient_shortage', [], 'sulfuric-acid'], ['item_ingredient_shortage', [], 'calcite'], ['no_ingredients', [{ name: 'calcite', count: 3 }], 'sulfuric-acid'], ['no_power', [], 'power']] as const) {
    const w = steamPlant({ status, contents: [...contents] }), r = await w.run();
    assert.ok(!r.ok && r.reason.includes('the chemical-plant at 97.5, 34.5 (recipe acid-neutralisation)') && r.reason.includes(lack) && !BUILD.test(r.reason), JSON.stringify(r));
    assert.deepEqual(w.st.hovered, ['chemical-plant 97.5,34.5']);
    assert.match(w.st.causes.join(), /^the steam-engine at 98\.5, 14\.5 has no steam: the chemical-plant/);
  }
});

test('a source that is joined, an engine that works or a pipe that goes on: never advise a boiler', async () => {
  for (const o of [{ status: 'working' }, { status: 'full_output' }, { sources: [], looks: [[0, 100]] as [number, number][] }, { sources: [], leaves: true }, { sources: [], looks: [[0, 100]] as [number, number][], surface: 'nauvis' }]) {
    const w = steamPlant(o), r = await w.run();
    assert.ok(!r.ok && !BUILD.test(r.reason), JSON.stringify(r));
    assert.equal(w.st.maps, o.leaves ? 2 : 1);
  }
});

test('a pipe with no source at all: acid-neutralisation where there is no water, a boiler elsewhere', async () => {
  const v = await steamPlant({ sources: [], surface: 'vulcanus' }).run();
  assert.ok(!v.ok && /acid-neutralisation/.test(v.reason) && !BUILD.test(v.reason), JSON.stringify(v));
  const p = await steamPlant({ sources: [], surface: 'platform-1' }).run();
  assert.ok(!p.ok && /heat exchanger.*solar/.test(p.reason) && !/acid/.test(p.reason) && !BUILD.test(p.reason), JSON.stringify(p));
  const r = await steamPlant({ sources: [], surface: 'nauvis' }).run();
  assert.ok(!r.ok && /place a boiler/.test(r.reason), JSON.stringify(r));
});

test('engines with steam at one look and none at the next: the source is too small; with steam at every look nothing is read twice', async () => {
  for (const status of ['working', 'fluid_ingredient_shortage']) {
    const w = steamPlant({ status, looks: [[0, 100], [100, 0], [100, 100]] }), r = await w.run();
    assert.ok(!r.ok && /too small/.test(r.reason) && /chemical-plant at 97\.5, 34\.5/.test(r.reason), JSON.stringify(r));
    assert.equal(w.st.reads, 2);
  }
  const fine = steamPlant({ looks: [[100, 100]] }), r = await fine.run();
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([fine.st.reads, fine.st.hovered], [1, []]);
});

test('from a dark machine: engines fed by a chemical plant, the answer names it and not setup_power', async () => {
  for (const boiler of [false, true]) {
    const w = world({ poles: [...WEST, [8.5, -43.5], ...EAST], coal: 0, boiler, surface: 'vulcanus', pipe: [{ ...ACID, x: -16.5, y: -40.5 }] }), r = await w.go();
    assert.ok(!r.ok && /chemical-plant at -16\.5, -40\.5 .* too little sulfuric-acid/.test(r.reason) && !BUILD.test(r.reason), JSON.stringify(r));
  }
});

test('a boiler just fuelled from a belt warms up: dry then wet is no source that is too small', async () => {
  let reads = 0;
  const engine = () => ({ name: 'steam-engine', ...ENGINE.position, box: box(ENGINE.position, 1.25, 2.35), steam: reads++ ? 100 : 0, ports: [] });
  const boiler: Boiler = { name: 'boiler', x: 98.5, y: 18, direction: 0, box: box(P(98.5, 18), 1.29, 0.79), water: 200, steam: 0, fuel: 5, ports: [], out: [{ x: 98.5, y: 16.5, dx: 0, dy: -1, to: 'steam-engine' }], run: 1 };
  const r = await fixPlant({
    h: { name: 'a1', self: async () => ({ surface: 'nauvis', inventory: [] }) } as any,
    map: async (area) => ({ rect: area }), left: () => 60_000, because: () => {}, did: [], pumps: [], now: Date.now, gapMs: 0,
    look: async (e) => ({ v: { name: e.name, type: 'boiler', position: e.position, status: 'working' } }),
    read: async () => ({ boilers: [boiler], engines: [engine()], pumps: [], runs: [] }),
    steam: async () => ({ engines: [{ name: 'steam-engine', ...ENGINE.position, steam: 100 }], sources: [{ name: 'boiler', type: 'boiler', x: 98.5, y: 18 }] }),
  }, ENGINE);
  assert.ok(r.ok, JSON.stringify(r));
});

test('a starved fourth source is hovered and named', async () => {
  const sources = [1, 2, 3, 4].map((i) => ({ ...ACID, x: 90 + i }));
  const w = steamPlant({ sources, statusAt: { 91: 'working', 92: 'working', 93: 'working' } }), r = await w.run();
  assert.ok(!r.ok && /at 94, 34\.5 .* too little sulfuric-acid/.test(r.reason), JSON.stringify(r));
  assert.equal(w.st.hovered.length, 4);
});

test('the time running out is passed on; a pipe that cannot be read is said', async () => {
  class OutOfTime extends Error {}
  const call = (more: Record<string, unknown>) => steamTrouble({ h: {} as any, left: () => 60_000, because: () => {}, look: async () => ({ why: 'no' }), map: async (rect) => ({ rect }), gapMs: 0, steam: async () => ({ engines: [{ name: 'steam-engine', x: 0, y: 0, steam: 0 }], sources: [] }), ...more }, box(P(0, 0), 40), { name: 'steam-engine', x: 0, y: 0 }, true);
  let n = 0;
  await assert.rejects(call({ left: () => { if (n++) throw new OutOfTime(); return 60_000; } }), OutOfTime);
  const r = await call({ steam: async () => { throw new Error('bridge timeout'); } });
  assert.match(r!.reason, /could not be read/);
});

test('four boilers on one header, one of them far off: the near one still gets coal', async () => {
  const header = [-58, -90, -93, -96].map((y) => ({ name: 'boiler', type: 'boiler', x: -16.5, y }));
  const w = world({ poles: [...WEST, [8.5, -43.5], ...EAST], coal: 0, bag: { coal: 30 }, pipe: header }), r = await w.go();
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(w.st.log.includes('insert boiler 20'), w.st.log.join());
});

test('one dry engine among working ones: the answer of a plain plant, unless its steam comes from no boiler', async () => {
  const o = { poles: [...WEST, [8.5, -43.5], ...EAST], loose: true, second: true, surface: 'nauvis' };
  const plain = await world({ ...o, pipe: [{ name: 'boiler', type: 'boiler', x: -16.5, y: -90 }] }).go();
  assert.ok(!plain.ok && plain.reason === 'too little power: build one more boiler and steam engine, or take machines off the line', JSON.stringify(plain));
  const acid = await world({ ...o, pipe: [{ ...ACID, x: -16.5, y: -40.5 }] }).go();
  assert.ok(!acid.ok && /chemical-plant at -16\.5, -40\.5/.test(acid.reason) && !BUILD.test(acid.reason), JSON.stringify(acid));
});

// A grid without a steam plant: panels and accumulators.
const solar = (w: ReturnType<typeof world>, at: [number, string, number][]) => async () => {
  const poles = ((await w.lines()) as { position: XY; network: number }[]);
  return at.flatMap(([pole, name, n]) => { const p = w.st.poles[pole]!; const net = poles.find((q) => dist(q.position, p) < 0.1)!.network; return Array.from({ length: n }, () => ({ name, position: P(p.x, p.y - 3), network: net })); });
};

test('no steam engine: the gap to the network with the accumulators is named with both counts and bridged', async () => {
  const w = world({ engine: false, fed: true, surface: 'gleba' });
  const r = await w.go({ remembered: [], sources: solar(w, [[0, 'solar-panel', 54], [0, 'accumulator', 16], [WEST.length, 'solar-panel', 16]]) });
  assert.match(r.cause, /^the pole line is broken: the poles at 4\.5, -45\.5 and 11\.5, -42\.5 are 7\.62 tiles apart .*machine's network has 16 solar-panel and no accumulator, the network across has 54 solar-panel and 16 accumulator/);
  assert.ok(r.ok && r.placed.length === 1, JSON.stringify(r));
  assert.doesNotMatch(JSON.stringify(r), /steam|boiler/);
});

test('no steam engine and a whole line that is dark: no charged accumulator, with the counts', async () => {
  const w = world({ engine: false, surface: 'gleba', poles: [...WEST, [8.5, -43.5], ...EAST] });
  const r = await w.go({ remembered: [], sources: solar(w, [[0, 'solar-panel', 70], [0, 'accumulator', 17]]) });
  assert.ok(!r.ok && /no charged accumulator \(70 solar-panel and 17 accumulator\)/.test(r.reason), JSON.stringify(r));
  assert.doesNotMatch(JSON.stringify(r), /steam|boiler/);
});

test('no steam engine and no pole at the machine: poles of a held kind from the powered grid, or the kinds that would do', async () => {
  const none = world({ engine: false, surface: 'fulgora', poles: [...WEST, [8.5, -43.5], ...EAST.slice(0, 9)], bag: { 'small-electric-pole': 0 } });
  const src = (w: typeof none) => solar(w, [[0, 'lightning-rod', 2], [0, 'accumulator', 4]]);
  const lacks = await none.go({ remembered: [], sources: src(none) });
  assert.ok(!lacks.ok && /you carry no pole: medium-electric-pole, big-electric-pole or substation would do/.test(lacks.reason), JSON.stringify(lacks));
  const held = world({ engine: false, fed: true, surface: 'fulgora', poles: [...WEST, [8.5, -43.5], ...EAST.slice(0, 9)], bag: { 'small-electric-pole': 0, 'medium-electric-pole': 8 } });
  const r = await held.go({ remembered: [], sources: src(held) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.cause, /^no pole reaches the electric-mining-drill/);
  assert.deepEqual([...new Set(r.placed.map((p) => p.name))], ['medium-electric-pole']);
});

/** What the pole's electricity window lists, faked. */
const fed = (...names: string[]) => async () => ({ network: true, producers: Object.fromEntries(names.map((n) => [n, 1000])) });

/** A line along the engine's row to a drill 300 tiles off, the character standing at the drill. */
const longLine = (coal: number) => {
  const row = Array.from({ length: 44 }, (_, i) => [-16.5 + 7 * i, -58.5]);
  const w = world({ coal, drill: P(284.5, -60.5), poles: [...row, [284.5, -45.5]], bag: { coal: 50 } });
  w.st.pos = P(280, -60);
  return w;
};

test('an engine on the machine\'s network 300 tiles off, 4 panels on the line, a solar outpost beside it: the boiler is named, no pole is set', async () => {
  const w = longLine(0), outpost = w.st.poles.length - 1;
  const r = await w.go({ remembered: [{ name: 'boiler', position: P(-16.5, -58) }], feed: fed('steam-engine', 'solar-panel'), plant: async () => w.sound({ fuel: w.st.coal }), sources: solar(w, [[outpost - 1, 'solar-panel', 4], [outpost, 'solar-panel', 54], [outpost, 'accumulator', 16]]) });
  assert.match(r.cause, /fed by steam .*and no engine is on the map shown.*boiler remembered at -16\.5, -58/);
  assert.equal(r.placed.length, 0);
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(w.st.log.some((l) => l.startsWith('insert boiler')), JSON.stringify(w.st.log));
});

test('a boiler remembered 400 tiles off on no shared line: the gap to the accumulators is named and bridged, and the boiler too', async () => {
  const w = world({ engine: false, fed: true, surface: 'gleba' });
  const r = await w.go({ remembered: [{ name: 'boiler', position: P(479.5, -12.5) }], feed: fed('solar-panel'), sources: solar(w, [[0, 'solar-panel', 54], [0, 'accumulator', 16], [WEST.length, 'solar-panel', 16]]) });
  assert.match(r.cause, /^the pole line is broken: /);
  assert.ok(r.ok && r.placed.length === 1, JSON.stringify(r));
  assert.doesNotMatch(JSON.stringify(r), /steam|boiler/);
  assert.ok(!w.st.maps.some((a) => a.right_bottom.x > 400), 'no look toward the old boiler');
});

test('a dark line fed by a fusion generator alone has too little power, it is not told to add accumulators for the night', async () => {
  const w = world({ engine: false, surface: 'aquilo', poles: [...WEST, [8.5, -43.5], ...EAST] });
  const r = await w.go({ remembered: [], sources: solar(w, [[0, 'fusion-generator', 1]]) });
  assert.ok(!r.ok && /too little power for the machines/.test(r.reason), JSON.stringify(r));
  assert.doesNotMatch(r.cause + (r.ok ? '' : r.reason), /night|charged accumulator/);
});

test('a network fed by steam, no boiler remembered and no source shown: it says to follow the line, and sets no pole', async () => {
  const w = longLine(0);
  const r = await w.go({ remembered: [], feed: fed('steam-turbine') });
  assert.ok(!r.ok && /you remember no boiler/.test(r.reason), JSON.stringify(r));
  assert.equal(r.placed.length, 0);
});

// The window's totals are history: a farm once joined to a steam line still lists steam-engine.
for (const [what, remembered] of [['a remembered boiler', [{ name: 'boiler', position: P(479.5, -12.5) }]], ['no boiler remembered', []]] as const) {
  test(`stale steam totals, ${what}: the solar farm across the gap is still bridged`, async () => {
    const w = world({ engine: false, fed: true, surface: 'gleba' });
    const r = await w.go({ remembered, feed: fed('steam-engine', 'solar-panel'), sources: solar(w, [[0, 'solar-panel', 54], [0, 'accumulator', 16], [WEST.length, 'solar-panel', 16]]) });
    assert.ok(r.ok && r.placed.length === 1, JSON.stringify(r));
    assert.match(r.cause, /fed by steam .*; then .*the pole line is broken: /);
    assert.ok(w.st.maps.length >= 2, 'the map around the machine is opened again');
  });
}

test('the pole window is opened before the producers are read; without a window they are unknown and nothing is read', async () => {
  for (const window of [{}, undefined]) {
    const w = world({ engine: false, fed: true, surface: 'gleba' }), seen: string[] = [];
    const r = await w.go({ remembered: [],
      window: async (p: { position: XY }) => { seen.push(w.st.poles.some((q) => dist(q, p.position) < 0.1) ? 'window' : 'window at no pole'); return window; },
      feed: async () => { seen.push('producers'); return fed('solar-panel')(); },
      sources: solar(w, [[0, 'solar-panel', 54], [0, 'accumulator', 16], [WEST.length, 'solar-panel', 16]]) });
    assert.deepEqual(seen, window ? ['window', 'producers'] : ['window']);
    assert.ok(r.ok, JSON.stringify(r));
  }
});
