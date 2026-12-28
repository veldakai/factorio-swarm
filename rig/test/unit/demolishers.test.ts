// Unit: the areas of living demolishers: when they are read, the geometry, and that no way of building goes into them (fake bridge, no game).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AREAS_MS, areasIn, areasOf, areaWords, demolisherAreas, freeSide, inAreas } from '../../src/demolishers.ts';
import { notePlace } from '../../src/place.ts';
import { canPlace } from '../../src/build.ts';
import { lookGround, routeBelt } from '../../src/routines/belt-route.ts';
import { Player } from '../../src/player.ts';
import { KEYS } from '../../src/keys.ts';

type Pos = { x: number; y: number };
const BOX = { left_top: { x: -0.4, y: -0.4 }, right_bottom: { x: 0.4, y: 0.4 } };
/** A client on a surface whose areas are these chunks; bodies are the demolishers it sees. */
function world(o: { surface?: string; areas?: [number, number][][]; none?: boolean; bodies?: () => Pos[] } = {}) {
  const asked = { areas: 0, bodies: 0, all: 0 };
  const bridge = { raw: async (r: { op: string; code?: string }) => {
    if (r.op !== 'lua') return { ok: true };
    asked.all++;
    const code = r.code!, A = JSON.parse(/\[==\[(.*)\]==\]/s.exec(code)![1]!), is = (v: unknown) => ({ ok: true, result: JSON.stringify(v) });
    if (code.includes('get_territories')) { asked.areas++; const surface = o.surface ?? 'vulcanus'; return is(o.none ? { surface, none: true } : { surface, areas: o.areas ?? {}, dark: {} }); }
    if (code.includes('get_segmented_units')) { asked.bodies++; return is((o.bodies?.() ?? []).map((b) => [b.x, b.y])); }
    if (code.includes('PLACE') || /local place = /.test(code)) return is({ surface: o.surface ?? 'vulcanus' });
    if (code.includes('hit[#hit+1]')) return is(A.list.map(() => [true, false]));
    if (code.includes('fluidbox_prototypes') && A.names) return is(Object.fromEntries(A.names.map((n: string) => [n, { item: n, box: n === 'big' ? { left_top: { x: -1.4, y: -1.4 }, right_bottom: { x: 1.4, y: 1.4 } } : BOX, tile_width: 1, tile_height: 1 }])));
    if (code.includes('string.format')) return is(Array.from({ length: A.h }, () => '0'.repeat(A.w)));
    if (code.includes('place_result')) return is({ name: A.item, type: A.item === 'car' ? 'car' : 'container', rot: false });
    return is({ nests: {}, own: {}, polluted: {}, turrets: {} });
  } };
  notePlace(bridge, { surface: o.surface ?? 'vulcanus' });
  return { bridge: bridge as any, asked };
}
const spot = (name: string, x: number, y: number) => ({ name, position: { x, y }, direction: 'north' as const });

test('on Nauvis and aboard a platform nothing is asked; on a planet without demolishers once', async () => {
  const home = world({ surface: 'nauvis' });
  assert.equal((await demolisherAreas(home.bridge, 'a')).chunks.size, 0);
  assert.equal(home.asked.all, 0);
  const ship = world({ surface: 'platform-1' });
  notePlace(ship.bridge, { surface: 'platform-1', platform: 'one' });
  await demolisherAreas(ship.bridge, 'a');
  assert.equal(ship.asked.all, 0);
  const gleba = world({ surface: 'gleba', none: true });
  await demolisherAreas(gleba.bridge, 'a', { maxAgeMs: 0 });
  await demolisherAreas(gleba.bridge, 'a', { maxAgeMs: 0 });
  assert.equal(gleba.asked.areas, 1);
});

test('a read holds for a minute, and a body seen on another planet is noticed', async () => {
  const w = world({ areas: [[[2, 0]]] }), real = Date.now, t0 = real();
  try {
    Date.now = () => t0;
    assert.ok((await demolisherAreas(w.bridge, 'a')).chunks.has('2,0'));
    Date.now = () => t0 + AREAS_MS - 1;
    await demolisherAreas(w.bridge, 'a');
    assert.equal(w.asked.areas, 1);
    Date.now = () => t0 + AREAS_MS;
    await demolisherAreas(w.bridge, 'a');
    assert.equal(w.asked.areas, 2);
  } finally { Date.now = real; }
  const landed = world({ areas: [[[2, 0]]] });
  notePlace(landed.bridge, { surface: 'nauvis' });
  assert.equal((await demolisherAreas(landed.bridge, 'a')).chunks.size, 0);
  assert.equal((await demolisherAreas(landed.bridge, 'a', { surface: 'vulcanus' })).chunks.size, 1);
});

test('a read while the body was on another surface than the place last known does not count for that place', async () => {
  const o: Parameters<typeof world>[0] = { areas: [[[2, 0]]] }, w = world(o); // last known: Vulcanus
  Object.assign(o, { surface: 'platform-1', none: true });
  assert.equal((await demolisherAreas(w.bridge, 'a')).chunks.size, 0, 'the platform was read');
  Object.assign(o, { surface: 'vulcanus', none: false });
  assert.ok((await demolisherAreas(w.bridge, 'a')).chunks.has('2,0'));
  assert.ok((await demolisherAreas(w.bridge, 'a', { surface: 'vulcanus' })).chunks.has('2,0'));
  assert.equal(w.asked.areas, 2, 'and the read of Vulcanus holds');
});

test('the edge: exactly 10 tiles off is outside a margin of 10, the first tile of the chunk is in', () => {
  const a = areasOf([[[2, 0]]]); // x 64 to 96, y 0 to 32
  assert.ok(inAreas(a, { x: 64, y: 0 }) && inAreas(a, { x: 95.9, y: 31.9 }) && !inAreas(a, { x: 63.9, y: 5 }) && !inAreas(a, { x: 96, y: 5 }));
  assert.ok(!inAreas(a, { x: 54, y: 5 }, 10) && inAreas(a, { x: 54.1, y: 5 }, 10) && !inAreas(a, { x: 106, y: 5 }, 10) && inAreas(a, { x: 105.9, y: 5 }, 10));
  assert.ok(inAreas(areasOf([[[-1, -1]]]), { x: -0.5, y: -0.5 }));
});

test('the nearest free side: past the edge with room, never on uncharted land', () => {
  assert.deepEqual(freeSide(areasOf([[[2, 0], [2, 1]]]), { x: 70, y: 40 }), { x: 61, y: 40, tiles: 9, side: 'west' });
  assert.equal(freeSide(areasOf([[[2, 0], [2, 1]]], [[1, 0], [1, 1], [1, 2]]), { x: 70, y: 40 })!.side, 'south');
});

test('with every neighbour of the area dark no free ground is named: nobody knows whether what lies behind is charted', () => {
  const ring = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((y) => [2 + x, y] as [number, number])).filter(([x, y]) => x !== 2 || y !== 0);
  const a = areasOf([[[2, 0]]], ring);
  assert.equal(freeSide(a, { x: 70, y: 10 }), undefined);
  assert.match(areaWords(a, { x: 70, y: 10 }), /, no charted free ground beside it$/);
  assert.equal(freeSide(areasOf([[[2, 0]]], ring.filter(([x, y]) => x !== 3 || y !== 1)), { x: 70, y: 10 })!.side, 'south-east', 'the one charted corner');
});

test('the areas in a picture as rectangles, only what lies in it', () => {
  const a = areasOf([[[0, 0], [1, 0], [0, 1], [1, 1], [2, 1]], [[20, 20]]]), rect = (x1: number, y1: number, x2: number, y2: number) => ({ left_top: { x: x1, y: y1 }, right_bottom: { x: x2, y: y2 } });
  assert.deepEqual(areasIn(a, rect(-50, -50, 200, 200)), ['x 0 to 64, y 0 to 64', 'x 64 to 96, y 32 to 64']);
  assert.equal(areasIn(a, rect(-50, -50, 0, 0)), undefined);
});

test('canPlace: green for the game, red in an area, also for a big thing that reaches in; a character may stand there', async () => {
  const w = world({ areas: [[[2, 0]]] });
  const r = await canPlace(w.bridge, 'a', [spot('belt', 63.5, 5.5), spot('belt', 64.5, 5.5), spot('big', 63.5, 5.5), spot('character', 70, 5)]);
  assert.deepEqual(r.map((x) => x.ok), [true, false, false, true]);
  assert.match(r[1]!.guarded!, /area of a living demolisher .*nearest free ground 4 tiles west at 61, 6/);
  const home = world({ surface: 'nauvis', areas: [[[2, 0]]] });
  assert.deepEqual(await canPlace(home.bridge, 'a', [spot('belt', 64.5, 5.5)]), [{ ok: true }]);
  assert.equal(home.asked.all, 1, 'one read as before');
});

test('the ground of every planner: a belt goes round the area, an end in it is refused with the free side', async () => {
  const w = world({ areas: [[[2, 0]]] });
  const h = { bridge: w.bridge, name: 'a', self: async () => ({ render_mode: 'chart' }), looks: { map: async (a: unknown) => ({ ok: true, value: { rect: a } }) } } as any;
  const g = await lookGround(h, { left_top: { x: 40, y: -20 }, right_bottom: { x: 120, y: 50 } });
  assert.ok(g.ok);
  const r = routeBelt({ x: 50, y: 10 }, { x: 110, y: 10 }, g.ground);
  assert.ok(r.ok && r.entities.every((e) => !(e.x > 64 && e.x < 96 && e.y > 0 && e.y < 32)), JSON.stringify(r));
  const end = routeBelt({ x: 50, y: 10 }, { x: 70, y: 10 }, g.ground);
  assert.match((end as { reason: string }).reason, /the last tile 70,10 lies in the area of a living demolisher .*tiles west/);
});

test('a free tile pipes pass under on both axes, inside an area, is in the area and not "not charted"', async () => {
  const w = world({ areas: [[[2, 0]]] });
  const raw = w.bridge.raw;
  w.bridge.raw = async (r: { op: string; code?: string }) => {
    const out = await raw(r);
    if (!r.code?.includes('string.format')) return out;
    return { ok: true, result: JSON.stringify((JSON.parse(out.result) as string[]).map((row) => row.replaceAll('0', '6'))) };
  };
  const h = { bridge: w.bridge, name: 'a', self: async () => ({ render_mode: 'chart' }), looks: { map: async (a: unknown) => ({ ok: true, value: { rect: a } }) } } as any;
  const g = await lookGround(h, { left_top: { x: 40, y: 0 }, right_bottom: { x: 120, y: 20 } });
  assert.ok(g.ok);
  assert.match((routeBelt({ x: 70, y: 10 }, { x: 50, y: 10 }, g.ground) as { reason: string }).reason, /the first tile 70,10 lies in the area/);
});

/** A real Player whose steer is replaced: it goes to each point it is given and tells of it. */
function walker(w: ReturnType<typeof world>, from: Pos, at = { ...from }) {
  const p = new Player(w.bridge, 'a') as any, legs: Pos[] = [];
  p.view = async () => ({ position: { ...at }, render_mode: 'game', surface: 'vulcanus' });
  p.self = async () => ({ position: { ...at }, surface: 'vulcanus', render_mode: 'game', reach: { build: 10, reach: 10 }, inventory: [], cursor: null });
  p.steer = async (to: Pos) => { legs.push(to); Object.assign(at, to); const why = await p.bodyNear(at); return why ? { ok: false, reason: why, position: { ...at }, distance: 1 } : { ok: true, position: { ...at } }; };
  return { p, legs };
}

test('Player.place refuses in an area before a step is taken; a car may stand there', async () => {
  const { p, legs } = walker(world({ areas: [[[2, 0]]] }), { x: 0, y: 5 });
  const r = await p.place('iron-chest', { x: 70.5, y: 5.5 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /^not built: 70\.5, 5\.5 lies in the area of a living demolisher/);
  assert.deepEqual(legs, []);
  await p.place('car', { x: 70.5, y: 5.5 }).catch(() => {});
  assert.ok(legs.length > 0, 'the car is walked to');
});

test('a walk keeps 25 tiles off a body, a short one too, and says that it came through an area', async () => {
  const body = { x: 80, y: 6 }, { p, legs } = walker(world({ areas: [[[2, 0]]], bodies: () => [body] }), { x: 55, y: 45 });
  const far = await p.walkTo({ x: 20, y: 6 });
  assert.ok(far.ok && !far.note, JSON.stringify(far));
  legs.length = 0;
  const r = await p.walkTo({ x: 140, y: 6 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.note, /went round the demolisher at 80,6/);
  const all = [{ x: 20, y: 6 }, ...legs];
  for (let i = 1; i < all.length; i++) for (let k = 0; k <= 20; k++) {
    const q = { x: all[i - 1]!.x + ((all[i]!.x - all[i - 1]!.x) * k) / 20, y: all[i - 1]!.y + ((all[i]!.y - all[i - 1]!.y) * k) / 20 };
    assert.ok(Math.hypot(q.x - body.x, q.y - body.y) >= 25, JSON.stringify([q, legs]));
  }
  const on = await p.walkTo({ x: 90, y: 6 });
  assert.equal(on.ok, false);
  assert.match(on.reason, /a demolisher is 10 tiles from there, at 80,6, and a body in its way dies/);
  const cross = walker(world({ areas: [[[2, 0]]] }), { x: 50, y: 5 });
  cross.p.steer = async (to: Pos) => { await cross.p.bodyNear({ x: 70, y: 5 }); return { ok: true, position: to }; };
  assert.match((await cross.p.walkTo({ x: 110, y: 5 })).note, /through the area of a living demolisher/);
});

test('the real steer stops when a demolisher comes near on the way, lets the keys go, and the walk goes round it', async () => {
  const at = { x: 0, y: 5 }, held = new Set<string>(), real = { now: Date.now, timeout: globalThis.setTimeout }, t0 = real.now();
  let t = 0, nearest = Infinity;
  // It comes from the south, 3 tiles a second, and stays 12 tiles off the straight way. At the start the way is free.
  const body = () => ({ x: 75, y: Math.max(17, 40 - (3 * t) / 1000) });
  const p = new Player(world({ areas: [[[2, 0]]], bodies: () => [body()] }).bridge, 'a') as any;
  p.seq = async (steps: { key: string; down: boolean }[]) => { for (const s of steps) if (s.down) held.add(s.key); else held.delete(s.key); };
  // Each look is 35 ms later; a held key has moved the player a quarter of a tile.
  p.view = async () => {
    t += 35;
    for (const [k, x, y] of [['move-right', 1, 0], ['move-left', -1, 0], ['move-down', 0, 1], ['move-up', 0, -1]] as const) if (held.has(KEYS[k])) { at.x += x / 4; at.y += y / 4; }
    nearest = Math.min(nearest, Math.hypot(at.x - body().x, at.y - body().y));
    return { position: { ...at }, render_mode: 'game', surface: 'vulcanus' };
  };
  const steer = p.steer, ends: { reason?: string; held: number }[] = [];
  p.steer = async (...a: unknown[]) => { const r = await steer.apply(p, a); ends.push({ reason: r.reason, held: held.size }); return r; };
  try {
    Date.now = () => t0 + t;
    globalThis.setTimeout = ((f: () => void, ms = 0) => real.timeout(f, ms <= 50 ? 0 : ms)) as typeof setTimeout; // the pause between two looks
    const r = await p.walkTo({ x: 110, y: 5 });
    assert.ok(r.ok, JSON.stringify([r, ends]));
    assert.match(ends[0]!.reason!, /^stopped: a demolisher is 2\d tiles away at 75,/);
    assert.ok(ends.every((e) => e.held === 0), 'no key stays held');
    assert.ok(nearest > 18, `came within ${nearest} tiles`); // 25 less what both move between two reads
    assert.match(r.note, /went round the demolisher at 75,/);
  } finally { Date.now = real.now; globalThis.setTimeout = real.timeout; }
});

test('a demolisher that comes near on the way: the walk is planned anew, at most six times', async () => {
  let n = 0;
  const w = world({ areas: [[[2, 0]]], bodies: () => { n++; return [{ x: 200, y: 200 }]; } }), { p } = walker(w, { x: 0, y: 0 });
  let tries = 0;
  p.travel = ((plain) => async function (this: any, ...a: unknown[]) { if (!this.shy) return plain.apply(this, a); tries++; this.shy.met = { x: 1, y: 1 }; return { ok: false, reason: 'stopped: a demolisher', position: { x: 0, y: 0 }, distance: 9 }; })(Object.getPrototypeOf(p).travel);
  const r = await p.walkTo({ x: 100, y: 0 });
  assert.equal(r.ok, false);
  assert.equal(tries, 6);
  assert.equal(p.shy, undefined, 'fights steer as before afterwards');
  assert.ok(n >= 6);
});
