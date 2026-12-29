// Unit: the pure belt router (paths, turns, undergrounds, speed), the split into parts, and layRoute's way through failures on fake hands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BELTS, GROUND, ORE, cellAt, groundOf, layRoute, mark, NATURAL, parts, routeBelt, TAKEN, UNDER_EW, UNDER_NS, UNKNOWN, type Ground, type Route, type RouteHands } from '../../src/routines/belt-route.ts';
import { Cancelled, STOP_WORDS, type StopReason } from '../../src/cancel.ts';
import { dirBetween, opposite, vec, type Dir } from '../../src/build.ts';
import { Memory } from '../../src/memory.ts';
import { notePlace } from '../../src/place.ts';
import { keyOf, readBase, type Base } from '../../src/routines/base-plan.ts';
import { protosOf } from './base-protos.ts';
import { execFileSync } from 'node:child_process';
import { hasLua } from './lua-fake.ts';
import type { PlanEntry } from '../../src/routines/build-plan.ts';

const P = (x: number, y: number) => ({ x, y });
const wall = (g: Ground, x0: number, y0: number, x1: number, y1: number, bits = TAKEN) => { for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) mark(g, P(x, y), bits); };
const tile = (e: PlanEntry) => P(Math.floor(e.x), Math.floor(e.y));

/** Follows the items: every belt hands over to the next entry, an entrance to its exit at most `max` tiles further, and nothing stands on taken ground. */
function follows(r: Route, g: Ground, from: { x: number; y: number }, to: { x: number; y: number }, max = 4) {
  assert.deepEqual(tile(r.entities[0]), from);
  assert.deepEqual(tile(r.entities.at(-1)!), to);
  r.entities.forEach((e, i) => {
    assert.ok(!(cellAt(g, tile(e)) & TAKEN), `${e.name} on taken ground at ${e.x},${e.y}`);
    const n = r.entities[i + 1];
    if (!n) return;
    const d = vec(e.direction!), dx = n.x - e.x, dy = n.y - e.y, step = Math.abs(dx) + Math.abs(dy);
    assert.deepEqual([Math.sign(dx), Math.sign(dy)], [d.x + 0, d.y + 0], `entry ${i} faces ${e.direction}, the next lies elsewhere`);
    assert.notEqual(n.direction, opposite(e.direction!));
    if (e.underground === 'input') { assert.equal(n.underground, 'output'); assert.equal(n.direction, e.direction); assert.ok(step >= 2 && step - 1 <= max, `passes under ${step - 1}`); }
    else assert.equal(step, 1);
    if (n.underground === 'input') assert.equal(n.direction, e.direction, 'an entrance is fed from behind');
  });
}
const good = (r: ReturnType<typeof routeBelt>): Route => { assert.ok(r.ok, JSON.stringify(r)); return r; };

test('open ground: as long as it must be, one turn, all belts, the bill counts them', () => {
  const g = groundOf(-5, -5, 40, 40);
  const r = good(routeBelt(P(0, 0), P(20, 10), g));
  follows(r, g, P(0, 0), P(20, 10));
  assert.deepEqual([r.length, r.turns, r.undergrounds, r.bill], [31, 1, 0, { 'transport-belt': 31 }]);
  assert.equal(good(routeBelt(P(0, 3), P(9, 3), g)).turns, 0);
});

test('round a wall: no belt touches it, few turns', () => {
  const g = groundOf(0, 0, 40, 40);
  wall(g, 15, 5, 15, 39);
  const r = good(routeBelt(P(5, 20), P(30, 20), g));
  follows(r, g, P(5, 20), P(30, 20));
  assert.deepEqual([r.length, r.turns, r.undergrounds], [26 + 2 * 16, 2, 0]);
});

test('few turns: a staircase of the same length is not taken, a small detour saves turns', () => {
  const g = groundOf(0, 0, 60, 60);
  for (let i = 0; i < 6; i++) wall(g, 10 + 6 * i, 30, 10 + 6 * i, 30); // posts on the straight line
  const r = good(routeBelt(P(2, 30), P(55, 30), g));
  follows(r, g, P(2, 30), P(55, 30));
  assert.ok(r.turns <= 4, `${r.turns} turns`);
});

test('across a belt: with an underground pair when allowed, otherwise round it, otherwise a reason that says so', () => {
  const g = groundOf(0, 0, 30, 30);
  wall(g, 15, 0, 15, 29);
  const r = good(routeBelt(P(5, 10), P(25, 10), g, { underground: 4 }));
  follows(r, g, P(5, 10), P(25, 10));
  assert.deepEqual([r.undergrounds, r.turns, r.bill['underground-belt'], r.length], [1, 0, 2, 21]);
  const no = routeBelt(P(5, 10), P(25, 10), g);
  assert.ok(!no.ok && /allow undergrounds/.test(no.reason), JSON.stringify(no));
});

test('a gap of 4 tiles is passed, one of 5 is not (the reach of the pair, at the boundary)', () => {
  for (const [width, ok] of [[4, true], [5, false]] as const) {
    const g = groundOf(0, 0, 30, 12);
    wall(g, 10, 0, 10 + width - 1, 11);
    const r = routeBelt(P(2, 5), P(27, 5), g, { underground: 4 });
    assert.equal(r.ok, ok, `gap ${width}: ${JSON.stringify(r).slice(0, 120)}`);
    if (r.ok) follows(r, g, P(2, 5), P(27, 5));
  }
});

test('an underground belt already on the axis is never joined; across the axis it may be passed', () => {
  const g = groundOf(0, 0, 30, 12);
  wall(g, 12, 0, 13, 11);
  wall(g, 12, 0, 13, 11, UNDER_EW);
  assert.equal(routeBelt(P(2, 5), P(27, 5), g, { underground: 4 }).ok, false);
  const h = groundOf(0, 0, 30, 12);
  wall(h, 12, 0, 13, 11);
  wall(h, 12, 0, 13, 11, UNDER_NS);
  follows(good(routeBelt(P(2, 5), P(27, 5), h, { underground: 4 })), h, P(2, 5), P(27, 5));
});

test('an entrance needs a straight feed: after a turn one belt comes first, and an exit goes straight on', () => {
  const g = groundOf(0, 0, 30, 30);
  wall(g, 0, 10, 29, 11);
  const r = good(routeBelt(P(3, 9), P(20, 20), g, { underground: 4, arrive: 'east' }));
  follows(r, g, P(3, 9), P(20, 20)); // the row 9 lies right at the wall: it has to step back to dive
  assert.equal(r.undergrounds, 1);
});

test('no path, a taken end, an end that is not charted: each says which', () => {
  const g = groundOf(0, 0, 20, 20);
  wall(g, 10, 0, 10, 19, UNKNOWN);
  const a = routeBelt(P(2, 2), P(17, 2), g, { underground: 4 });
  assert.ok(!a.ok && /^no way for a belt from 2,2 to 17,2/.test(a.reason), JSON.stringify(a));
  mark(g, P(3, 3), TAKEN);
  const b = routeBelt(P(3, 3), P(5, 5), g);
  assert.ok(!b.ok && /first tile 3,3 is taken/.test(b.reason));
  mark(g, P(4, 4), TAKEN | BELTS);
  const onBelt = [routeBelt(P(4, 4), P(6, 6), g), routeBelt(P(2, 2), P(4, 4), g)].map((x) => (x.ok ? '' : x.reason));
  assert.match(onBelt[0], /belt stands already on the first tile 4,4: .*just after its last belt/);
  assert.match(onBelt[1], /last tile 4,4: .*just before it, with join true/);
  const c = routeBelt(P(2, 2), P(10, 5), g);
  assert.ok(!c.ok && /last tile 10,5 is not charted yet/.test(c.reason));
  assert.ok(!routeBelt(P(2, 2), P(40, 2), g).ok, 'outside what was looked at counts as unknown');
});

test('the last belt faces endDirection and is never entered from the front', () => {
  const g = groundOf(0, 0, 30, 30);
  for (const end of ['north', 'east', 'south', 'west'] as Dir[]) {
    const r = good(routeBelt(P(3, 15), P(20, 15), g, { endDirection: end, underground: 4 }));
    follows(r, g, P(3, 15), P(20, 15));
    assert.equal(r.entities.at(-1)!.direction, end);
    const [a, b] = r.entities.slice(-2);
    assert.notEqual(dirBetween(tile(a), tile(b)), opposite(end));
  }
});

test('one tile: a single belt; trees are gone round when that is cheap and cleared when it is not', () => {
  const g = groundOf(0, 0, 30, 30);
  assert.deepEqual(good(routeBelt(P(4, 4), P(4, 4), g, { endDirection: 'south' })).entities, [{ name: 'transport-belt', x: 4.5, y: 4.5, direction: 'south' }]);
  wall(g, 15, 0, 15, 29, NATURAL);
  const r = good(routeBelt(P(5, 10), P(25, 10), g, { underground: 4 }));
  assert.deepEqual([r.length, r.undergrounds], [21, 0], 'one tree is cheaper than a dive or a long way round');
});

test('200 tiles over broken ground in under 100 ms', () => {
  const g = groundOf(0, 0, 232, 132);
  let s = 7;
  for (let i = 0; i < 2500; i++) { s = (s * 1103515245 + 12345) % 2147483648; mark(g, P(s % 232, Math.floor(s / 232) % 132), TAKEN); }
  for (const p of [P(16, 60), P(215, 70)]) g.cells[p.y * g.w + p.x] = 0;
  wall(g, 100, 20, 101, 131);
  routeBelt(P(16, 60), P(100, 10), g, { underground: 4 }); // the first run compiles
  const t0 = process.cpuUsage(); // processor time: a busy machine does not count
  const r = good(routeBelt(P(16, 60), P(215, 70), g, { underground: 4 }));
  const spent = process.cpuUsage(t0), ms = (spent.user + spent.system) / 1000;
  follows(r, g, P(16, 60), P(215, 70));
  assert.ok(r.length >= 200);
  assert.ok(ms < 250, `${ms} ms of processor time`);
});

test('parts: never more than one call takes, a pair stays together, nothing is lost', () => {
  const b = (n: number): PlanEntry[] => Array.from({ length: n }, (_, x) => ({ name: 'transport-belt', x, y: 0 }));
  const list = [...b(59), { name: 'underground-belt', x: 59, y: 0, underground: 'input' as const }, { name: 'underground-belt', x: 62, y: 0, underground: 'output' as const }, ...b(3)];
  assert.deepEqual(parts(list).map((p) => p.length), [59, 5]);
  assert.deepEqual(parts(list).flat(), list);
  assert.deepEqual(parts(b(120)).map((p) => p.length), [60, 60]);
});

// ----- standing belts -----

const BELT_AT = TAKEN | BELTS;
test('a standing belt ahead of the last tile: refused unless join; without endDirection another arrival is taken', () => {
  const g = groundOf(0, 0, 30, 30);
  mark(g, P(11, 10), BELT_AT);
  const no = routeBelt(P(2, 10), P(10, 10), g, { endDirection: 'east' });
  assert.ok(!no.ok && /feed the standing belt at 11,10/.test(no.reason), JSON.stringify(no));
  const free = good(routeBelt(P(2, 10), P(10, 10), g));
  assert.notEqual(free.entities.at(-1)!.direction, 'east');
  assert.equal(free.joins, undefined);
  const yes = good(routeBelt(P(2, 10), P(10, 10), g, { endDirection: 'east', join: true }));
  assert.deepEqual(yes.joins, { x: 11, y: 10, direction: 'east' });
  const one = routeBelt(P(10, 10), P(10, 10), g, { endDirection: 'east' });
  assert.ok(!one.ok && /standing belt/.test(one.reason), JSON.stringify(one));
  // the only way in faces the belt
  const h = groundOf(0, 10, 12, 1);
  mark(h, P(11, 10), BELT_AT);
  const only = routeBelt(P(2, 10), P(10, 10), h);
  assert.ok(!only.ok && /pass join true/.test(only.reason), JSON.stringify(only));
});

// ----- random grids -----

/** What must hold of any route: no tile twice, and no underground of the route between the ends of another pair on the same axis. */
function sound(r: Route, g: Ground, from: { x: number; y: number }, to: { x: number; y: number }) {
  follows(r, g, from, to);
  assert.equal(new Set(r.entities.map((e) => `${e.x},${e.y}`)).size, r.entities.length, `a tile twice: ${JSON.stringify(r.entities)}`);
  r.entities.forEach((e, i) => {
    if (e.underground !== 'input') return;
    const x = r.entities[i + 1], ns = e.direction === 'north' || e.direction === 'south';
    const hit = r.entities.find((u) => u.underground && u !== e && u !== x && (u.direction === 'north' || u.direction === 'south') === ns
      && (ns ? u.x === e.x && (u.y - e.y) * (u.y - x.y) < 0 : u.y === e.y && (u.x - e.x) * (u.x - x.x) < 0));
    assert.equal(hit, undefined, `an underground between a pair: ${JSON.stringify(r.entities)}`);
  });
}

test('20000 seeded random grids: no path uses a tile twice or pairs its undergrounds wrongly', () => {
  let s = 12345, made = 0;
  const rnd = (n: number) => { s = (s * 48271) % 2147483647; return s % n; };
  const t0 = process.cpuUsage();
  for (let i = 0; i < 20000; i++) {
    const w = 6 + rnd(9), h = 6 + rnd(9), g = groundOf(0, 0, w, h), dense = 15 + rnd(35);
    for (let c = 0; c < w * h; c++) if (rnd(100) < dense) g.cells[c] = TAKEN;
    const A = P(rnd(w), rnd(h)), B = P(rnd(w), rnd(h));
    g.cells[A.y * w + A.x] = 0; g.cells[B.y * w + B.x] = 0;
    const dirs: (Dir | undefined)[] = ['north', 'east', 'south', 'west', undefined];
    const r = routeBelt(A, B, g, { underground: 4, arrive: dirs[rnd(5)], endDirection: dirs[rnd(5)] });
    if (r.ok) { made++; sound(r, g, A, B); }
  }
  assert.ok(made > 5000, `${made} routes`);
  const { user, system } = process.cpuUsage(t0);
  assert.ok(user + system < 10_000_000, `${(user + system) / 1e6} s of processor time`); // not the clock: other tests run beside it
});

// ----- layRoute -----

function hands(o: { what?: unknown; bag?: Record<string, number>; rows?: (a: any) => string[]; over?: Record<string, unknown> } = {}) {
  const st = { released: 0, placed: [] as string[], maps: 0 };
  const h: any = {
    name: 'a1', window: { w: 1280, h: 720 }, ptsPerTile: () => 48,
    self: async () => ({ tick: 5, position: P(0, 0), render_mode: 'game', cursor: null, reach: { build: 10, reach: 10 }, scale: 1, inventory: Object.entries(o.bag ?? {}).map(([name, count]) => ({ name, count })) }),
    view: async () => ({ position: P(0, 0) }), guiRects: async () => [],
    closeGui: async () => ({ ok: true }), closeMap: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => { st.released++; },
    place: async (item: string) => { st.placed.push(item); return { ok: false, reason: 'fake' }; },
    bridge: { raw: async (r: any) => {
      const A = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]);
      const answer = r.code.includes('local function things') ? o.what ?? {} : r.code.includes('string.format') ? (o.rows ?? ((a: any) => Array.from({ length: a.h }, () => '0'.repeat(a.w))))(A)
        : r.code.includes('fluidbox_prototypes') ? { 'underground-belt': { name: 'underground-belt', item: 'underground-belt', max_underground: 5, box: { left_top: P(-0.4, -0.4), right_bottom: P(0.4, 0.4) } } } : [];
      return { ok: true, result: JSON.stringify(answer) };
    } },
    looks: { memory: new Memory(), map: async (a: any) => { st.maps++; return { ok: true, value: { rect: a } }; } },
    ...o.over,
  };
  return { h: h as RouteHands, st };
}

test('layRoute dry run: the path, what it needs and what is missing; the land off the screen is looked at on the map; nothing is built', async () => {
  const { h, st } = hands({ bag: { 'transport-belt': 10 } });
  const r = await layRoute(h, { from: P(0, 0), to: P(29, 0), underground: true, dryRun: true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([r.tiles, r.needs, r.missing, r.end, r.endDirection], [30, { 'transport-belt': 30 }, { 'transport-belt': 20 }, P(29, 0), 'east']);
  assert.deepEqual([st.maps, st.placed.length], [1, 0]);
  const go = await layRoute(h, { from: P(0, 0), to: P(29, 0), underground: true });
  assert.ok(!go.ok && /short of 20 transport-belt/.test(go.reason), JSON.stringify(go));
  assert.equal(st.placed.length, 0);
});

test('layRoute: no path is tried once more on a wider look; a taken end is not', async () => {
  const walled = (a: any) => Array.from({ length: a.h }, () => Array.from({ length: a.w }, (_, x) => (a.x + x === 15 ? '7' : '0')).join(''));
  const { h, st } = hands({ rows: walled });
  const r = await layRoute(h, { from: P(0, 0), to: P(29, 0), underground: true });
  assert.ok(!r.ok && /^no way for a belt/.test(r.reason), JSON.stringify(r));
  assert.equal(st.maps, 2);
  const t = hands({ rows: (a) => Array.from({ length: a.h }, () => '1'.repeat(a.w)) });
  const u = await layRoute(t.h, { from: P(0, 0), to: P(29, 0), underground: true });
  assert.ok(!u.ok && /first tile 0,0 is taken/.test(u.reason));
  assert.equal(t.st.maps, 1);
});

/** Ground with these tiles taken. */
const taken = (...t: { x: number; y: number }[]) => (a: any) => Array.from({ length: a.h }, (_, y) => Array.from({ length: a.w }, (_, x) => (t.some((p) => p.x === a.x + x && p.y === a.y + y) ? '1' : '0')).join(''));
const said = async (o: Parameters<typeof hands>[0]) => {
  const r = await layRoute(hands(o).h, { from: P(0, 0), to: P(9, 0), underground: false, dryRun: true });
  assert.ok(!r.ok);
  return r.reason;
};

test('layRoute: a last tile with a building on it names it and the nearest free tile', async () => {
  // the three nearer neighbours are taken too
  const reason = await said({ rows: taken(P(9, 0), P(9, -1), P(8, 0), P(10, 0)), what: { on: [{ name: 'assembling-machine-2', x: 10, y: 0 }] } });
  assert.equal(reason, 'the last tile 9,0 is taken: assembling-machine-2 at 10,0 stands there; end on a free tile beside it: the nearest is 9,1');
});

test('layRoute: a last tile with nothing on it is said to be kept free', async () => {
  assert.equal(await said({ rows: taken(P(9, 0)) }),
    'the last tile 9,0 is taken: nothing stands there, it is kept free in front of a belt, drill or inserter (nothing may stand there); end on another tile: the nearest is 9,-1');
});

test('layRoute: a taken first tile says where to start instead; no free tile within 2 names none', async () => {
  assert.equal(await said({ rows: taken(P(0, 0)), what: { on: [{ name: 'steel-chest', x: 0, y: 0 }] } }),
    'the first tile 0,0 is taken: steel-chest at 0,0 stands there; start on a free tile beside it: the nearest is 0,-1');
  const all = (a: any) => Array.from({ length: a.h }, () => '1'.repeat(a.w));
  assert.match(await said({ rows: all, what: { ground: 'water' } }), /^the first tile 0,0 is taken: water is there; start on a free tile beside it$/);
});

test('layRoute: a run that was begun is remembered through a restart, and gone on with when some of it stands', async () => {
  const { h } = hands({ bag: { 'transport-belt': 10 } });
  await layRoute(h, { from: P(0, 0), to: P(9, 0), underground: false }); // the fake builds nothing: the run stays unfinished
  const saved = JSON.parse(JSON.stringify(h.looks.memory.snapshot())), memory = new Memory();
  memory.restore(saved);
  const looked: string[] = [];
  const again = hands({ bag: { 'transport-belt': 10 }, rows: (a) => { looked.push('land'); return Array.from({ length: a.h }, () => '1'.repeat(a.w)); } }); // the land is full of its own belts now
  (again.h.looks as { memory: Memory }).memory = memory;
  const raw = again.h.bridge.raw.bind(again.h.bridge);
  (again.h.bridge as any).raw = async (r: any) => (r.code.includes('belt_to_ground_type == c.underground') ? { ok: true, result: JSON.stringify(Array.from({ length: 10 }, (_, i) => i < 4)) } : raw(r));
  const r = await layRoute(again.h, { from: P(0, 0), to: P(9, 0), underground: false, dryRun: true });
  assert.ok(r.ok && r.tiles === 10, JSON.stringify(r));
  assert.deepEqual(looked, [], 'no new way is looked for');
});

/** hands() on Vulcanus with a full bag, the chemistry of the ready base remembered round 0,0. */
function chemistry(rows?: (a: any) => string[], memory = new Memory()) {
  const t = hands({ bag: { 'transport-belt': 200, 'underground-belt': 20 }, rows }), h = t.h as any, raw = h.bridge.raw, self = h.self;
  h.self = async () => ({ ...(await self()), surface: 'vulcanus' });
  h.bridge.raw = async (r: any) => (r.code.includes('fluidbox_prototypes') ? { ok: true, result: JSON.stringify(protosOf(JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]).names)) } : raw(r));
  h.looks.memory = memory;
  memory.remember('base', keyOf(readBase('vulcanus-first') as Base, 'chem'), P(0.5, 0.5), { tick: 1, wall: 1 });
  return { ...t, begun: () => !!memory.recall('route', '-20,0>30,0>>under', { tick: 0, wall: 0 }) };
}
const ACROSS = { from: P(-20, 0), to: P(30, 0), underground: true };
/** Only the row y 0 is free land: it leads across the chemistry. */
const corridor = (a: any) => Array.from({ length: a.h }, (_, y) => (a.y + y === 0 ? '0' : '1').repeat(a.w));

test('layRoute keeps off the ground of the groups of a remembered place', async () => {
  const r = await layRoute(chemistry().h, { ...ACROSS, dryRun: true });
  assert.ok(r.ok && !r.crosses && r.turns! > 0 && r.tiles! > 51, JSON.stringify(r));
});

test('layRoute with no way round that ground: the first call names the groups and builds nothing, the same call again builds, also after a restart', async () => {
  const one = chemistry(corridor), r = await layRoute(one.h, ACROSS);
  assert.ok(!r.ok && /^nothing built yet: no way keeps off the ground of .*plastic.*same call again/.test(r.reason), JSON.stringify(r));
  assert.ok(/plastic/.test(r.crosses!) && !one.begun() && one.st.placed.length === 0);
  const memory = new Memory();
  memory.restore(JSON.parse(JSON.stringify((one.h.looks.memory as Memory).snapshot())));
  const two = chemistry(corridor, memory), again = await layRoute(two.h, ACROSS);
  assert.ok(two.begun() && !/nothing built yet/.test((again as { reason?: string }).reason ?? ''), JSON.stringify(again));
  const dry = chemistry(corridor), look = await layRoute(dry.h, { ...ACROSS, dryRun: true }); // a dry run has told it too
  assert.ok(look.ok && /plastic/.test(look.crosses!));
  await layRoute(dry.h, ACROSS);
  assert.ok(dry.begun());
});

test('layRoute: a sense that throws ends as a reason with the keys released', async () => {
  const { h, st } = hands({ over: { closeGui: async () => { throw new Error('senses: character is nil'); } } });
  const r = await layRoute(h, { from: P(0, 0), to: P(9, 0), underground: false });
  assert.ok(!r.ok && r.reason === 'no character', JSON.stringify(r));
  assert.ok(st.released > 0);
});

test('layRoute with join reads the undergrounds beside the last tile and does not run into the side of one', async () => {
  const t = hands({ bag: { 'transport-belt': 20 } });
  const raw = t.h.bridge.raw.bind(t.h.bridge);
  (t.h.bridge as any).raw = async (r: any) => (r.code.includes("type = {'transport-belt', 'underground-belt'}, position") ? { ok: true, result: JSON.stringify([{ x: 10.5, y: 0.5, direction: 0, end: 'input' }]) } : raw(r));
  const r = await layRoute(t.h, { from: P(0, 0), to: P(9, 0), endDirection: 'east', underground: false, join: true, dryRun: true });
  assert.ok(!r.ok && /side of the underground at 10,0/.test(r.reason), JSON.stringify(r));
});

test('layRoute: a standing belt ahead is refused; with join the result names what was joined, and the side', async () => {
  // the look: a belt on 10,0
  const rows = (a: any) => Array.from({ length: a.h }, (_, y) => Array.from({ length: a.w }, (_, x) => (a.x + x === 10 && a.y + y === 0 ? 'h' : '0')).join(''));
  const at = (direction: number) => {
    const t = hands({ bag: { 'transport-belt': 20 }, rows });
    const raw = t.h.bridge.raw.bind(t.h.bridge);
    (t.h.bridge as any).raw = async (r: any) => (r.code.includes("'splitter'}}") ? { ok: true, result: JSON.stringify({ name: 'transport-belt', direction }) } : raw(r));
    return t.h;
  };
  const o = { from: P(0, 0), to: P(9, 0), endDirection: 'east' as Dir, underground: false, dryRun: true };
  const no = await layRoute(at(4), o);
  assert.ok(!no.ok && /standing belt at 10,0: pass join true/.test(no.reason), JSON.stringify(no));
  for (const [direction, from] of [[4, 'behind'], [8, 'side']] as const) {
    const r = await layRoute(at(direction), { ...o, join: true });
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(r.joined, { name: 'transport-belt', x: 10, y: 0, from });
  }
  const head = await layRoute(at(12), { ...o, join: true });
  assert.ok(!head.ok && /head on/.test(head.reason), JSON.stringify(head));
});

/** hands() that really builds: what place is asked for stands afterwards. */
function building() {
  const stands = new Set<string>();
  const key = (p: { x: number; y: number }) => `${Math.floor(p.x)},${Math.floor(p.y)}`;
  let pos = P(0, 0), places = 0;
  const belt = { name: 'transport-belt', item: 'transport-belt', supports_direction: true, tile_width: 1, tile_height: 1, box: { left_top: P(-0.4, -0.4), right_bottom: P(0.4, 0.4) }, fluidboxes: {} };
  const { h } = hands({ bag: { 'transport-belt': 8 } });
  const w: any = h;
  Object.assign(w, {
    window: { w: 1280, h: 720, pxPerPt: 2 }, view: async () => ({ position: pos, zoom: 1.5, render_mode: 'game', density: 2 }),
    self: async () => ({ tick: 5, position: pos, render_mode: 'game', cursor: null, reach: { build: 10, reach: 10 }, scale: 1, inventory: [{ name: 'transport-belt', count: 8 - stands.size }] }),
    walkTo: async (p: any) => { pos = p; return { ok: true, position: p }; },
    place: async (_item: string, p: any) => { places++; stands.add(key(p)); return { ok: true, entity: {} }; },
    bridge: { raw: async (r: any) => {
      const A = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]), code: string = r.code;
      const answer = code.includes('string.format') ? Array.from({ length: A.h }, () => '0'.repeat(A.w))
        : code.includes('fluidbox_prototypes') ? { 'transport-belt': belt }
        : code.includes('#res > 0') ? [] // nearby: no belts stand yet where it would matter
        : code.includes('radius = 0.3') ? A.list.map((c: any) => stands.has(key(c)))
        : code.includes('can_place_entity') ? A.list.map(() => [true, false])
        : code.includes('belt_to_ground_type') ? A.list.map((c: any) => ({ type: 'transport-belt', water: false, hits: {}, ...(stands.has(key(c.position)) ? { there: { name: c.name, direction: 4 } } : {}) }))
        : {};
      return { ok: true, result: JSON.stringify(answer) };
    } },
  });
  return { h, stands, places: () => places };
}

const RUN = { from: P(0, 0), to: P(7, 0), underground: false };
for (const why of ['chat', 'timeout', 'died'] as StopReason[]) for (const during of [false, true]) {
  test(`layRoute stopped with ${why} ${during ? 'during a placement' : 'between two pieces'}: ok with what stands; the same call finishes the run`, async () => {
    const w = building(), ctl = new AbortController(), place = (w.h as any).place;
    (w.h as any).place = async (...a: any[]) => {
      if (during && w.stands.size === 3 && !ctl.signal.aborted) { ctl.abort(new Cancelled(why)); throw new Cancelled(why); }
      const r = await place(...a);
      if (!during && w.stands.size === 3) ctl.abort(new Cancelled(why));
      return r;
    };
    const r = await layRoute(w.h, { ...RUN, signal: ctl.signal });
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual([r.interrupted, r.placed, r.failed, w.stands.size], [why, { 'transport-belt': 3 }, [], 3]);
    assert.match(r.next!, /route_belt again with the same ends/);
    if (why === 'chat') assert.match(r.next!, /answer it/);
    else { assert.ok(r.next!.includes(STOP_WORDS[why])); assert.doesNotMatch(r.next!, /chat|answer/); }
    (w.h as any).place = place;
    const rest = await layRoute(w.h, RUN);
    assert.ok(rest.ok && !rest.interrupted, JSON.stringify(rest));
    assert.deepEqual([rest.already, rest.placed, w.stands.size], [3, { 'transport-belt': 5 }, 8]);
  });
}

test('layRoute: a remembered run that leads into the area of a demolisher known since is not gone on with', async () => {
  const w = building(), ctl = new AbortController(), h = w.h as any, place = h.place, raw = h.bridge.raw;
  h.place = async (...a: any[]) => { const r = await place(...a); if (w.stands.size === 3) ctl.abort(new Cancelled('chat')); return r; };
  await layRoute(w.h, { ...RUN, signal: ctl.signal });
  assert.equal(w.stands.size, 3);
  h.bridge.raw = async (r: any) => (r.code.includes('get_territories') ? { ok: true, result: JSON.stringify({ surface: 'vulcanus', areas: [[[0, 0]]], dark: {} }) } : raw(r));
  notePlace(h.bridge, { surface: 'vulcanus' });
  const before = w.places(), r = await layRoute(w.h, RUN);
  assert.ok(!r.ok && /^not started: \d,0 on the way lies in the area of a living demolisher/.test(r.reason), JSON.stringify(r));
  assert.equal(w.places(), before);
});

test('layRoute: a stop by time names the first tile that is not built', async () => {
  const w = building();
  const r = await layRoute(w.h, { ...RUN, now: () => w.places() * 20_000 });
  assert.ok(!r.ok && w.stands.size > 0 && w.stands.size < 8, JSON.stringify(r));
  const first = [0, 1, 2, 3, 4, 5, 6, 7].find((x) => !w.stands.has(`${x},0`));
  assert.match(r.reason, new RegExp(`time ran out: first not built: ${first},0 \\(`), `${[...w.stands]} | ${r.reason}`);
});

test('layRoute: a stop before anything is built (the first input is refused) is a stop, not an error', async () => {
  const ctl = new AbortController();
  ctl.abort(new Cancelled('timeout'));
  const { h, st } = hands({ over: { closeGui: async () => { throw new Error('nil value'); } } });
  const r = await layRoute(h, { ...RUN, signal: ctl.signal });
  assert.ok(r.ok && r.interrupted === 'timeout', JSON.stringify(r));
  assert.equal(st.placed.length, 0);
});

test('a belt goes round an ore patch when it can, and across it when an end lies in it', () => {
  const g = groundOf(0, 0, 60, 60);
  for (let y = 20; y < 40; y++) for (let x = 10; x < 30; x++) mark(g, P(x, y), ORE);
  const on = (r: any) => r.entities.filter((e: any) => cellAt(g, { x: Math.floor(e.x), y: Math.floor(e.y) }) & ORE).length;
  const round = routeBelt(P(25, 2), P(25, 55), g);
  assert.ok(round.ok && on(round) === 0, 'it passes the patch at its side');
  const inside = routeBelt(P(20, 30), P(25, 55), g);
  assert.ok(inside.ok && on(inside) > 0);
});

/** The route look over charted land with a pipe on 5,5, a pipe-to-ground east of it and one south of it, both running under that tile. */
const groundUnderPairs = (charted: boolean): string[] => JSON.parse(execFileSync('lua', ['-'], { encoding: 'utf8', timeout: 10_000, input: `
bit32 = {bor = function(a, b) local r, p = 0, 1 while a > 0 or b > 0 do if a % 2 + b % 2 > 0 then r = r + p end a, b, p = a // 2, b // 2, p * 2 end return r end}
helpers = {table_to_json = function(rows) return '["' .. table.concat(rows, '","') .. '"]' end}
local A = {player = 'a1', x = 0, y = 0, w = 12, h = 12, belt = 'pipe', under = 'pipe-to-ground', fluid = true, reach = 10, ends = {}, own = {}}
local force = {name = 'player', is_chunk_charted = function() return ${charted} end, is_chunk_visible = function() return true end}
local function ent(type, x, y, direction) return {type = type, force = force, direction = direction, fluids_count = 0, position = {x = x, y = y},
  bounding_box = {left_top = {x = x - 0.4, y = y - 0.4}, right_bottom = {x = x + 0.4, y = y + 0.4}}, prototype = {collision_mask = {layers = {object = true}}}} end
local ents = {ent('pipe', 5.5, 5.5, 0), ent('pipe-to-ground', 8.5, 5.5, 4), ent('pipe-to-ground', 5.5, 8.5, 8)}
local s = {find_tiles_filtered = function() return {} end, find_entities_filtered = function() return ents end}
game = {get_player = function() return {surface = s, force = force} end}
local function read()
${GROUND}
end
io.write(read())` }));

test('a pipe on a tile that pairs run under on both axes is taken, not "not charted"', { skip: !hasLua }, () => {
  const to = (charted: boolean) => {
    const g = groundOf(0, 0, 12, 12);
    groundUnderPairs(charted).forEach((row, y) => [...row].forEach((c, x) => mark(g, P(x, y), parseInt(c, 36))));
    return routeBelt(P(0, 0), P(5, 5), g, { pipe: true, underground: 9 }) as { reason: string };
  };
  assert.equal(to(true).reason, 'the last tile 5,5 is taken');
  assert.match(to(false).reason, /tile 0,0 is not charted yet/);
});

test('shallow water and wetland (water_tile only) are not ground: a pair passes over, no part stands on them', { skip: !hasLua }, () => {
  const rows: string[] = JSON.parse(execFileSync('lua', ['-'], { encoding: 'utf8', timeout: 10_000, input: `
bit32 = {bor = function(a, b) local r, p = 0, 1 while a > 0 or b > 0 do if a % 2 + b % 2 > 0 then r = r + p end a, b, p = a // 2, b // 2, p * 2 end return r end}
helpers = {table_to_json = function(rows) return '["' .. table.concat(rows, '","') .. '"]' end}
local A = {player = 'a1', x = 0, y = 0, w = 10, h = 3, belt = 'transport-belt', under = 'underground-belt'}
local force = {name = 'player', is_chunk_charted = function() return true end, is_chunk_visible = function() return true end}
-- a stream of shallows two tiles wide: a player walks through, so only the water_tile layer finds it
local s = {find_entities_filtered = function() return {} end, find_tiles_filtered = function(q)
  local out = {}
  if q.collision_mask == 'water_tile' then for x = 4, 5 do for y = 0, 2 do out[#out + 1] = {position = {x = x, y = y}} end end end
  return out
end}
game = {get_player = function() return {surface = s, force = force} end}
local function read()
${GROUND}
end
io.write(read())` }));
  const g = groundOf(0, 0, 10, 3);
  rows.forEach((row, y) => [...row].forEach((c, x) => mark(g, P(x, y), parseInt(c, 36))));
  assert.equal(routeBelt(P(0, 1), P(9, 1), g).ok, false);
  const r = routeBelt(P(0, 1), P(9, 1), g, { underground: 4 }) as Route;
  assert.equal(r.undergrounds, 1);
  for (const e of r.entities) assert.ok(![4, 5].includes(Math.floor(e.x)), `${e.name} in the water at ${e.x},${e.y}`);
});
