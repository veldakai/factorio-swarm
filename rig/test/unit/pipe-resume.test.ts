// Unit: route_pipe going on with a line: a foreign pipe laid across it between two calls, a half-laid line with no remembered path,
// uncharted land in the way, and what a partial result says. The world is a fake; the parts are "built" straight into it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layPipe, longestWall, PIPES } from '../../src/routines/pipe-route.ts';
import type { RouteHands } from '../../src/routines/belt-route.ts';
import { Memory } from '../../src/memory.ts';
import { DIR_NUM, tileOf } from '../../src/build.ts';
import { notePlace } from '../../src/place.ts';
import { keyOf, readBase, type Base } from '../../src/routines/base-plan.ts';
import { reservedGround } from '../../src/routines/reserved.ts';
import { protosOf } from './base-protos.ts';

type T = { x: number; y: number };
const P = (x: number, y: number): T => ({ x, y });
const key = (t: T) => `${t.x},${t.y}`;
const STEP: Record<number, T> = { 0: P(0, -1), 4: P(1, 0), 8: P(0, 1), 12: P(-1, 0) };
const add = (a: T, b: T, n = 1) => P(a.x + b.x * n, a.y + b.y * n);

type Thing = { name: 'pipe' | 'pipe-to-ground'; d: number; fluid?: string; /** The teammate that placed it; else the player did. */ by?: string };
type Machine = { name: string; x0: number; y0: number; x1: number; y1: number; fluid?: string; conns: { at: T; fluid: string }[] };
/** A world of pipes. Pipes join their neighbours, a pipe-to-ground its mouth and its pair. */
function world(uncharted: (t: T) => boolean = () => false) {
  const at = new Map<string, Thing>();
  /** Blocked tiles without fluid, and machines with a fluid per connection. */
  const walls = new Set<string>(), named = new Map<string, string>(), machines: Machine[] = [];
  const covers = (m: Machine, t: T) => t.x >= m.x0 && t.x <= m.x1 && t.y >= m.y0 && t.y <= m.y1;
  const port = (t: T) => machines.some((m) => m.conns.some((c) => key(c.at) === key(t)));
  const sides = (t: T, x: Thing) => (x.name === 'pipe' ? [0, 4, 8, 12] : [x.d]).map((d) => add(t, STEP[d]));
  const meets = (t: T, u: T) => { const x = at.get(key(u)); return !!x && sides(u, x).some((s) => key(s) === key(t)); };
  const pair = (t: T, x: Thing): T | undefined => {
    for (let n = 1; n <= 10; n++) {
      const u = add(t, STEP[x.d], -n), y = at.get(key(u));
      if (y?.name === 'pipe-to-ground' && y.d === (x.d + 8) % 16) return u;
    }
    return undefined;
  };
  const pieces = (a: any) => [...machines.map((m) => ({ ...m, type: m.name, d: 0, conns: m.conns.map((c) => ({ ...c, ...(at.has(key(c.at)) ? { to: c.at } : {}) })) })), ...[...at].flatMap(([k, x]) => {
    const [px, py] = k.split(',').map(Number), t = P(px, py);
    if (px < a.x || py < a.y || px >= a.x + a.w || py >= a.y + a.h) return [];
    const under = x.name === 'pipe-to-ground', u = under ? pair(t, x) : undefined;
    return [{ name: x.name, type: x.name, d: x.d, x0: px, y0: py, x1: px, y1: py, fluid: x.fluid, ...(under && !x.by ? { mine: true } : {}),
      conns: [...sides(t, x).map((s) => ({ at: s, ...(meets(t, s) || machines.some((m) => covers(m, s) && m.conns.some((c) => key(c.at) === key(t))) ? { to: s } : {}) })), ...(under ? [{ at: u ?? add(t, STEP[x.d], -10), under: true, ...(u ? { to: u } : {}) }] : [])] }];
  })];
  const ground = (a: any) => Array.from({ length: a.h }, (_, j) => Array.from({ length: a.w }, (_, i) => {
    const t = P(a.x + i, a.y + j), own = new Set((a.own ?? []).map(key)), end = a.ends.some((e: T) => key(e) === key(t));
    if (uncharted(t)) return '7';
    if (at.has(key(t)) || walls.has(key(t)) || machines.some((m) => covers(m, t)) || (!end && port(t))) return '1';
    return !end && [0, 4, 8, 12].some((d) => { const u = add(t, STEP[d]); return at.has(key(u)) && !own.has(key(u)); }) ? '1' : '0';
  }).join(''));
  /** What stands on a tile, as the WHAT read says it. */
  const what = (t: T) => {
    const x = at.get(key(t)), m = machines.find((m) => covers(m, t));
    return { on: x ? [{ name: x.name, x: t.x, y: t.y, fluid: x.fluid }] : m ? [{ name: m.name, x: t.x, y: t.y }] : walls.has(key(t)) ? [{ name: named.get(key(t)) ?? 'medium-electric-pole', x: t.x, y: t.y }] : {}, beside: {} };
  };
  let mapOpen = false;
  const h = {
    name: 'a1', looks: { memory: new Memory(), map: async (box: any) => { mapOpen = true; return { ok: true, value: { rect: box } }; } },
    window: { w: 1280, h: 720, pxPerPt: 2 },
    closeMap: async () => { mapOpen = false; return { ok: true }; },
    // as in the game: with the map open nothing in the world is under the mouse
    mine: async (e: { position: T }) => (mapOpen ? { ok: false, reason: 'off screen' } : at.delete(key(tileOf(e.position))) ? { ok: true, gained: {} } : { ok: false, reason: 'not found' }),
    closeGui: async () => ({ ok: true }), releaseAll: async () => {}, clearCursor: async () => ({ ok: true }),
    self: async () => ({ tick: 1, render_mode: 'chart', inventory: [{ name: 'pipe', count: 500 }, { name: 'pipe-to-ground', count: 500 }] }),
    view: async () => ({ position: P(0, 0), zoom: 1, render_mode: 'chart', density: 2 }),
    bridge: { raw: async (r: any) => {
      const A = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]), code: string = r.code;
      const answer = code.includes('fluidbox_prototypes') ? { 'pipe-to-ground': { name: 'pipe-to-ground', pipe_underground: 10, box: { left_top: P(0, 0), right_bottom: P(1, 1) }, fluidboxes: {} } }
        : code.includes('string.format') ? ground(A)
        : code.includes('e.ghost') || code.includes('c.under') || code.includes("connection_type == 'underground'") ? pieces(A)
        : code.includes('iron(') ? [1, 5]
        : code.includes('local function things') ? what(P(A.x, A.y))
        : {};
      return { ok: true, result: JSON.stringify(answer) };
    } },
  } as unknown as RouteHands;
  /** Stands in for buildParts: places up to limit pieces in all, then the call is out of time. */
  const builder = (limit: number) => {
    let n = 0;
    return (async (_h: unknown, part: any[], o: any) => {
      for (const e of part) {
        const t = tileOf(e);
        if (at.has(key(t))) { o.into.already++; continue; }
        if (n >= limit) { o.into.stop = { why: 'time', reason: 'time ran out' }; break; }
        n++; at.set(key(t), { name: e.name, d: e.direction ? DIR_NUM[e.direction as 'east'] : 0 });
        o.into.placed[e.name] = (o.into.placed[e.name] ?? 0) + 1;
      }
      return o.into;
    }) as any;
  };
  const pipes = (fluid: string, ...tiles: T[]) => { for (const t of tiles) at.set(key(t), { name: 'pipe', d: 0, fluid }); };
  return { h, at, builder, pipes, walls, named, machines };
}
const RUN = { from: P(0, 0), to: P(120, 0) };
const column = (x: number) => Array.from({ length: 11 }, (_, i) => P(x, i - 5));
const lost = (w: ReturnType<typeof world>) => { (w.h.looks as any).memory = new Memory(); };

test('the sense the fake answers is the pipes one', () => assert.match(PIPES, /connection_type == 'underground'/));

test('a partial result says how many tiles are left and where the same call goes on', async () => {
  const w = world(), r = await layPipe(w.h, { ...RUN, build: w.builder(10) });
  assert.ok(!r.ok && r.next && /^\d+ of \d+ parts stand, \d+ missing: time ran out/.test(r.reason), JSON.stringify(r));
  assert.match(r.next, /^time ran out, \d+ tiles left: call route_pipe again with the same ends, it goes on from \d+,0$/);
  const [, left, x] = r.next.match(/(\d+) tiles left.*from (\d+),0/)!;
  assert.equal(Number(left) + Number(x), 120);
  assert.ok(w.at.has(`${x},0`));
});

test('a long run is pairs: the dry run says the surface tiles, and no stretch walls a player in', async () => {
  const w = world(), r = await layPipe(w.h, { from: P(0, 0), to: P(270, 0), dryRun: true });
  assert.ok(r.ok && r.surface_tiles! <= 60 && r.longest_wall! <= 3, JSON.stringify(r));
  assert.equal(longestWall([{ name: 'pipe', x: 0.5, y: 0.5 }, { name: 'pipe', x: 1.5, y: 0.5 }, { name: 'pipe', x: 9.5, y: 0.5 }]), 2);
});

test('a teammate water pipe laid across between two calls is not joined: a new way goes round it', async () => {
  const w = world(), first = await layPipe(w.h, { ...RUN, build: w.builder(10) });
  assert.ok(!first.ok && first.next, JSON.stringify(first));
  w.pipes('water', ...column(80));
  const r = await layPipe(w.h, { ...RUN, build: w.builder(999) });
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  for (const t of column(80)) assert.deepEqual(w.at.get(key(t)), { name: 'pipe', d: 0, fluid: 'water' });
  // nothing of ours beside the water
  for (const t of column(80)) for (const dx of [-1, 1]) assert.equal(w.at.has(`${t.x + dx},${t.y}`), false, `ours at ${t.x + dx},${t.y}`);
  assert.ok(w.at.has('120,0'));
});

test('a foreign pipe already joined to the line stops the call and is named', async () => {
  const w = world(), first = await layPipe(w.h, { ...RUN, build: w.builder(1) });
  assert.ok(!first.ok && first.next, JSON.stringify(first));
  w.pipes('water', P(0, 1), P(0, 2));
  const r = await layPipe(w.h, { ...RUN, build: w.builder(999) });
  assert.ok(!r.ok && /holding water at 0,1.*not of this line/.test(r.reason), JSON.stringify(r));
});

test('a wall of foreign pipe too wide to pass is named', async () => {
  const w = world(), first = await layPipe(w.h, { ...RUN, build: w.builder(1) });
  assert.ok(!first.ok && first.next, JSON.stringify(first));
  for (let x = 60; x <= 75; x++) for (let y = -90; y <= 90; y++) w.pipes('water', P(x, y));
  const r = await layPipe(w.h, { ...RUN, build: w.builder(999) });
  assert.ok(!r.ok && /the pipe.* holding water at \d+,-?\d+ is across the way/.test(r.reason), JSON.stringify(r));
});

for (const limit of [3, 10, 11]) {
  test(`with no remembered path the half-laid line of ${limit} pieces is followed and finished`, async () => {
    const w = world(), first = await layPipe(w.h, { ...RUN, build: w.builder(limit) });
    assert.ok(!first.ok && first.next, JSON.stringify(first));
    const had = w.at.size;
    lost(w);
    const r = await layPipe(w.h, { ...RUN, build: w.builder(999) });
    assert.ok(r.ok && !r.next && w.at.size > had && w.at.has('120,0'), JSON.stringify(r));
  });
}

/** The pipe-to-ground pieces that join nothing under the ground. */
const lone = (w: ReturnType<typeof world>) => [...w.at].filter(([, x]) => x.name === 'pipe-to-ground').filter(([k, x]) => {
  const [px, py] = k.split(',').map(Number);
  return !Array.from({ length: 10 }, (_, n) => w.at.get(key(add(P(px, py), STEP[x.d], -n - 1)))).some((y) => y?.name === 'pipe-to-ground' && y.d === (x.d + 8) % 16);
}).map(([k]) => k);

test('a call that ends early at any piece leaves no end of a pair without the other one', async () => {
  for (let limit = 1; limit < 24; limit++) {
    const w = world(), r = await layPipe(w.h, { ...RUN, build: w.builder(limit) });
    assert.deepEqual(lone(w), [], `${limit} pieces: ${JSON.stringify(r)}`);
    const more = await layPipe(w.h, { ...RUN, build: w.builder(999) });
    assert.ok(more.ok && !more.next && w.at.has('120,0'), `${limit}: ${JSON.stringify(more)}`);
  }
});

test('a lone end left by a call that was cut off is taken up and the line goes on; a dry run touches nothing', async () => {
  const w = world();
  w.pipes('water', P(0, 0), P(1, 0));
  w.at.set('2,0', { name: 'pipe-to-ground', d: 12, fluid: 'water' });
  const dry = await layPipe(w.h, { ...RUN, dryRun: true });
  assert.ok(w.at.has('2,0'), JSON.stringify(dry));
  const r = await layPipe(w.h, { ...RUN, build: w.builder(999) });
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  assert.deepEqual([r.taken_up, lone(w)], [[P(2, 0)], []]);
});

test('a lone end that a teammate placed on the joined line stays: it is named, not taken up', async () => {
  const w = world(), theirs: Thing = { name: 'pipe-to-ground', d: 12, fluid: 'water', by: 'b1' };
  w.pipes('water', P(0, 0), P(1, 0));
  w.at.set('2,0', theirs);
  for (const t of ['-1,0', '0,-1', '0,1', '1,-1', '1,1']) w.walls.add(t); // no other open end of the line has a way out
  const r = await layPipe(w.h, { ...RUN, build: w.builder(999) });
  assert.deepEqual([w.at.get('2,0'), w.at.size, r.taken_up], [theirs, 3, undefined], JSON.stringify(r));
  assert.ok(!r.ok && /pipe-to-ground without its pair at 2,0: leave it standing/.test(r.reason), JSON.stringify(r));
});

test('an own lone piece that joins nothing is said to be picked up; a teammate\'s piece whose mouth joins a pipe is left standing', async () => {
  const own = world();
  own.at.set('0,0', { name: 'pipe-to-ground', d: 12, fluid: 'water' });
  const a = await layPipe(own.h, { ...RUN, dryRun: true });
  assert.match((a as any).reason, /without its pair at 0,0: pick it up, then call again/);
  const w = world();
  w.pipes('water', P(0, 0), P(1, 0));
  w.at.set('2,0', { name: 'pipe-to-ground', d: 12, fluid: 'water', by: 'b1' });
  for (const t of ['-1,0', '0,-1', '0,1', '1,-1', '1,1']) w.walls.add(t);
  const b = await layPipe(w.h, { ...RUN, dryRun: true });
  assert.match((b as any).reason, /without its pair at 2,0: leave it standing/);
  assert.doesNotMatch((b as any).reason, /pick it up/);
});

test('a call that ends early leaves a teammate\'s end on its way standing', async () => {
  const w = world();
  await layPipe(w.h, { ...RUN, build: w.builder(1) });
  const way = (w.h.looks.memory as Memory).recall<{ entities: { x: number; y: number; name: string; direction: 'west' }[] }>('route', 'pipe:0,0>120,0', { tick: 0, wall: 0 })!.value.entities;
  assert.equal(way[1]!.name, 'pipe-to-ground');
  const at = key(tileOf(way[1]!));
  w.at.set(at, { name: 'pipe-to-ground', d: DIR_NUM[way[1]!.direction], by: 'b1' });
  const r = await layPipe(w.h, { ...RUN, build: w.builder(0) });
  assert.ok(!r.ok && w.at.has(at) && !r.taken_up, JSON.stringify(r));
});

/** The world on Vulcanus, with the chemistry of the ready base remembered round 0,0. */
function chemistry(open: (t: T) => boolean = () => true) {
  const w = world((t) => !open(t)), h = w.h as any, raw = h.bridge.raw, self = h.self;
  h.self = async () => ({ ...(await self()), surface: 'vulcanus' });
  h.bridge.raw = async (r: any) => {
    const names: string[] | undefined = r.code.includes('fluidbox_prototypes') ? JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]).names : undefined;
    return names && names.join() !== 'pipe-to-ground' ? { ok: true, result: JSON.stringify(protosOf(names)) } : raw(r);
  };
  h.looks.memory.remember('base', keyOf(readBase('vulcanus-first') as Base, 'chem'), P(0.5, 0.5), { tick: 1, wall: 1 });
  return w;
}
const ACROSS = { from: P(-20, 0), to: P(30, 0) };

test('a pipe keeps off the ground of the groups of a remembered place', async () => {
  const w = chemistry(), r = await layPipe(w.h, { ...ACROSS, build: w.builder(999) });
  assert.ok(r.ok && !r.next && !r.crosses && w.at.has('30,0'), JSON.stringify(r));
  const kept = (await reservedGround(w.h as any, [ACROSS.from, ACROSS.to], { reach: 10 }))!;
  assert.deepEqual(kept.under([...w.at.keys()].map((t) => { const [x, y] = t.split(',').map(Number); return P(x!, y!); })), []);
});

test('no way round that ground: the first call names the groups and builds nothing, the same call again builds', async () => {
  const run = { from: P(-20, -5), to: P(30, -5) }; // through both refineries: wider than a pair reaches
  const w = chemistry((t) => t.y === -5), r = await layPipe(w.h, { ...run, build: w.builder(999) });
  assert.ok(!r.ok && /^nothing built yet: no way keeps off the ground of .*plastic.*same call again/.test(r.reason), JSON.stringify(r));
  assert.equal(w.at.size, 0);
  const again = await layPipe(w.h, { ...run, build: w.builder(999) });
  assert.ok(again.ok && /plastic/.test(again.crosses!) && w.at.has('30,-5'), JSON.stringify(again));
});

test('a remembered way that leads into the area of a demolisher known since is not gone on with', async () => {
  const w = world(), first = await layPipe(w.h, { ...RUN, build: w.builder(4) }), had = w.at.size, h = w.h as any, raw = h.bridge.raw;
  assert.ok(!first.ok && had > 0);
  h.bridge.raw = async (r: any) => (r.code.includes('get_territories') ? { ok: true, result: JSON.stringify({ surface: 'vulcanus', areas: [[[2, 0]]], dark: {} }) } : raw(r));
  notePlace(h.bridge, { surface: 'vulcanus' });
  const r = await layPipe(w.h, { ...RUN, build: w.builder(999) });
  assert.ok(!r.ok && /^not started: \d+,0 on the way lies in the area of a living demolisher/.test(r.reason), JSON.stringify(r));
  assert.equal(w.at.size, had);
});

test('uncharted land in the middle is said, with the tile', async () => {
  const w = world((t) => t.x >= 50 && t.x < 70), r = await layPipe(w.h, { ...RUN, dryRun: true });
  assert.ok(!r.ok && /50,0 on the way is not charted/.test(r.reason), JSON.stringify(r));
});

/** A 5x5 refinery from x0,y0: water and crude in below (water is its first box), petroleum out above. */
const refinery = (x0: number, y0: number): Machine => ({ name: 'oil-refinery', x0, y0, x1: x0 + 4, y1: y0 + 4, fluid: 'water',
  conns: [{ at: P(x0 + 1, y0 + 5), fluid: 'water' }, { at: P(x0 + 3, y0 + 5), fluid: 'crude-oil' }, { at: P(x0 + 2, y0 - 1), fluid: 'petroleum-gas' }] });
const plant = (x0: number, y0: number): Machine => ({ name: 'chemical-plant', x0, y0, x1: x0 + 2, y1: y0 + 2,
  conns: [{ at: P(x0 - 1, y0), fluid: 'petroleum-gas' }] });

test('refinery petroleum output to a chemical plant: the port gives the fluid, not the first box; joined crude is foreign', async () => {
  const w = world();
  w.machines.push(refinery(-2, 1), plant(31, 0)); // petroleum out at 0,0, the plant takes it at 30,0
  w.pipes('petroleum-gas', P(0, 0));
  const run = { from: P(0, 0), to: P(30, 0) };
  const r = await layPipe(w.h, { ...run, build: w.builder(999) });
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  assert.ok(w.at.has('30,0'));
  w.pipes('crude-oil', P(0, -1));
  const again = await layPipe(w.h, { ...run, build: w.builder(999) });
  assert.ok(!again.ok && /holding crude-oil at 0,-1.*not of this line/.test(again.reason), JSON.stringify(again));
});

test('a crude line into the refinery crude input beside its water input is accepted', async () => {
  const w = world();
  w.machines.push(refinery(30, -5)); // crude in at 33,0, water in at 31,0
  w.pipes('crude-oil', P(0, 0));
  const r = await layPipe(w.h, { from: P(0, 0), to: P(33, 0), build: w.builder(999) });
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  assert.ok(w.at.has('33,0'));
});

test('a pumpjack output gives crude to the line', async () => {
  const w = world();
  w.machines.push({ name: 'pumpjack', x0: -3, y0: -1, x1: -1, y1: 1, conns: [{ at: P(0, 0), fluid: 'crude-oil' }] });
  const r = await layPipe(w.h, { from: P(0, 0), to: P(30, 0), build: w.builder(999) });
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  w.pipes('water', P(0, 1));
  lost(w);
  const again = await layPipe(w.h, { from: P(0, 0), to: P(30, 0), build: w.builder(999) });
  assert.ok(!again.ok && /holding water at 0,1/.test(again.reason), JSON.stringify(again));
});

/** A crude line from 0,0 back to -12,0, with blocked tiles on both sides of its first n pipes and ahead of it. */
function wedged(n: number) {
  const w = world();
  for (let x = 0; x >= -12; x--) w.pipes('crude-oil', P(x, 0));
  w.walls.add('1,0');
  for (let x = 0; x > -n; x--) for (const y of [-1, 1]) w.walls.add(`${x},${y}`);
  return w;
}

test('a start wedged in: the way begins at the nearest open end of the line that has a way out, and says which', async () => {
  const w = wedged(3), r = await layPipe(w.h, { from: P(0, 0), to: P(40, 0), build: w.builder(999) });
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  assert.deepEqual(r.began_at, P(-3, 0));
  assert.ok(w.at.has('40,0'));
});

test('six wedged open ends are tried and no more', async () => {
  const w = wedged(6), r = await layPipe(w.h, { from: P(0, 0), to: P(40, 0), build: w.builder(999) });
  assert.ok(!r.ok && /tried 6 open ends/.test(r.reason), JSON.stringify(r));
});

test('a taken last tile names another end that has a way: a free port, the tile beside a standing pipe, and never another fluid', async () => {
  const w = world();
  w.machines.push({ name: 'chemical-plant', x0: 20, y0: -1, x1: 22, y1: 1, conns: [{ at: P(19, 0), fluid: 'water' }] });
  const port = await layPipe(w.h, { from: P(0, 0), to: P(21, 0), dryRun: true });
  assert.match((port as any).reason, /the last tile 21,0 is taken.*Next: call route_pipe with to_x 19.5, to_y 0.5 \(a free port of the chemical-plant \(water\): there is a way to it\)$/);
  w.pipes('water', P(0, 20), P(21, 20));
  const join = await layPipe(w.h, { from: P(0, 20), to: P(21, 20), dryRun: true });
  assert.ok(join.ok, 'a standing pipe of the same water is ended on: ' + JSON.stringify(join));
  w.pipes('water', P(0, 40));
  w.pipes('heavy-oil', P(21, 40));
  const other = await layPipe(w.h, { from: P(0, 40), to: P(21, 40), dryRun: true });
  assert.match((other as any).reason, /the last tile 21,40 holds heavy-oil, this line carries water: never joined/);
  assert.doesNotMatch((other as any).reason, /with to_x/);
});

test('a taken pipe-to-ground names only the tile at its mouth', async () => {
  const w = world();
  w.at.set('21,0', { name: 'pipe-to-ground', d: 4, fluid: 'water' });
  const r = await layPipe(w.h, { from: P(0, 0), to: P(21, 0), dryRun: true });
  assert.match((r as any).reason, /Next: call route_pipe with to_x 22.5, to_y 0.5 /);
});

test('another end is never of another fluid: a nearer port, a tile a foreign pipe feeds', async () => {
  const w = world();
  w.pipes('water', P(0, 0), P(0, 40));
  // both nearer tiles could be joined by a pipe-to-ground that turns its mouth to the water beside them
  w.machines.push({ name: 'chemical-plant', x0: 20, y0: -1, x1: 22, y1: 1, conns: [{ at: P(19, 0), fluid: 'heavy-oil' }, { at: P(23, 0), fluid: 'water' }] });
  w.pipes('water', P(19, -1));
  const port = await layPipe(w.h, { from: P(0, 0), to: P(21, 0), dryRun: true });
  assert.match((port as any).reason, /Next: call route_pipe with to_x 23.5, to_y 0.5 \(a free port of the chemical-plant \(water\)/);
  // a pipe-to-ground has one tile to offer, its mouth to the west
  w.at.set('21,40', { name: 'pipe-to-ground', d: 12, fluid: 'water' });
  w.pipes('heavy-oil', P(19, 40));
  const fed = await layPipe(w.h, { from: P(0, 40), to: P(21, 40), dryRun: true });
  assert.match((fed as any).reason, /the last tile 21,40 is taken/);
  assert.doesNotMatch((fed as any).reason, /to_x 20.5, to_y 40.5/);
});

test('a same-fluid pipe on the end tile that is joined: the next call names the fluid, and it succeeds', async () => {
  const w = world();
  w.pipes('water', P(0, 0), P(21, 0), P(22, 0));
  const r = await layPipe(w.h, { from: P(0, 0), to: P(21, 0), dryRun: true });
  assert.equal((r as any).reason, 'the pipe on the last tile 21,0 is joined to the pipe at 22,0: never joined. Next: call route_pipe with the same ends and fluid "water": it ends on that pipe');
  const again = await layPipe(w.h, { from: P(0, 0), to: P(21, 0), fluid: 'water', dryRun: true });
  assert.ok(again.ok, JSON.stringify(again));
});

test('a machine on the end tile: a blocked port names what blocks it, a port with its pipe is ended on', async () => {
  const w = world();
  w.machines.push({ name: 'chemical-plant', x0: 20, y0: -1, x1: 22, y1: 1, conns: [{ at: P(19, 0), fluid: 'water' }] });
  w.walls.add('19,0');
  const r = await layPipe(w.h, { from: P(0, 0), to: P(21, 0), dryRun: true });
  assert.equal((r as any).reason, 'the last tile 21,0 is taken; in the way: chemical-plant at 21,0. Its port at 19,0 is blocked by the medium-electric-pole at 19,0');
  w.walls.delete('19,0');
  w.pipes('water', P(0, 0), P(19, 0));
  const piped = await layPipe(w.h, { from: P(0, 0), to: P(21, 0), dryRun: true });
  assert.match((piped as any).reason, /Next: call route_pipe with to_x 19.5, to_y 0.5 and fluid "water": /);
});

// ---------- what a refusal may advise, and a dry run of pipes that already feeds machines ----------

const NO_LIFT = /pick (it )?up|pick_up_entity|take (that|them) up/;
/** A dry pipe run from 0,20 east into the water ports of two crackers. */
const crackers = () => {
  const w = world();
  w.pipes('', P(0, 20), P(1, 20), P(2, 20));
  w.machines.push({ name: 'oil-refinery', x0: 3, y0: 19, x1: 5, y1: 21, conns: [{ at: P(2, 20), fluid: 'water' }] },
    { name: 'chemical-plant', x0: 0, y0: 21, x1: 2, y1: 23, conns: [{ at: P(1, 20), fluid: 'water' }] });
  return w;
};

test('a dry pipe run that feeds machines of the named fluid is ended on', async () => {
  const w = crackers();
  const r = await layPipe(w.h, { from: P(0, 0), to: P(0, 20), fluid: 'water', dryRun: true });
  assert.ok(r.ok, JSON.stringify(r));
  const unnamed = await layPipe(w.h, { from: P(0, 0), to: P(0, 20), dryRun: true });
  assert.match((unnamed as any).reason, /Next: call route_pipe with the same ends and fluid "water": it ends on that pipe$/);
});

test('a dry run that also touches a port of another fluid stays refused, and nothing is to be picked up', async () => {
  const w = crackers();
  w.machines.push({ name: 'chemical-plant', x0: -3, y0: 19, x1: -1, y1: 21, conns: [{ at: P(0, 20), fluid: 'heavy-oil' }] });
  const r = await layPipe(w.h, { from: P(0, 0), to: P(0, 20), fluid: 'water', dryRun: true });
  assert.ok(!r.ok, JSON.stringify(r));
  assert.doesNotMatch(r.reason, NO_LIFT);
});

test('a working pipe of another fluid and a pipe-to-ground with a partner are never offered for pick-up', async () => {
  const w = world();
  w.pipes('heavy-oil', P(21, 0), P(22, 0));
  const pipe = await layPipe(w.h, { from: P(0, 0), to: P(21, 0), fluid: 'water', dryRun: true });
  assert.match((pipe as any).reason, /The line there belongs to heavy-oil: leave it standing and end the pipe elsewhere, at a port or pipe of your own fluid$/);
  assert.doesNotMatch((pipe as any).reason, NO_LIFT);
  assert.doesNotMatch((pipe as any).reason, /(to|from)_[xy]|Next:/);
  w.at.set('21,40', { name: 'pipe-to-ground', d: 4, fluid: 'heavy-oil' });
  w.at.set('17,40', { name: 'pipe-to-ground', d: 12, fluid: 'heavy-oil' });
  const under = await layPipe(w.h, { from: P(0, 40), to: P(21, 40), fluid: 'water', dryRun: true });
  assert.ok(!under.ok, JSON.stringify(under));
  assert.doesNotMatch(under.reason, NO_LIFT);
});

test('a belt on the end tile is never to be picked up: a free tile beside it, or only what stands there', async () => {
  const w = world();
  w.walls.add('21,0');
  w.named.set('21,0', 'transport-belt');
  const r = await layPipe(w.h, { from: P(0, 0), to: P(21, 0), dryRun: true });
  assert.match((r as any).reason, /transport-belt at 21,0\. Next: call route_pipe with to_x 20.5, to_y 0.5 /);
  for (const t of ['20,0', '22,0', '21,-1', '21,1']) w.walls.add(t);
  const shut = await layPipe(w.h, { from: P(0, 0), to: P(21, 0), dryRun: true });
  assert.ok(!shut.ok, JSON.stringify(shut));
  assert.doesNotMatch(shut.reason, NO_LIFT);
  assert.doesNotMatch(shut.reason, /Next:/);
});

test('a refinery on the end tile with a free port: the call gives that port', async () => {
  const w = world();
  w.machines.push({ name: 'oil-refinery', x0: 19, y0: -2, x1: 23, y1: 2, conns: [{ at: P(19, 3), fluid: 'water' }] });
  const r = await layPipe(w.h, { from: P(0, 0), to: P(21, 0), fluid: 'water', dryRun: true });
  assert.match((r as any).reason, /Next: call route_pipe with to_x 19.5, to_y 3.5 \(a free port of the oil-refinery \(water\): there is a way to it\)$/);
});

// ---------- a fluid named: standing lines of it are tapped and extended ----------

const SOL = 'holmium-solution';
/** An empty feed line from 0,0 west into the port of a plant, and a standing line of the solution at 10,0 and east of it. */
function feed() {
  const w = world();
  w.machines.push({ name: 'electromagnetic-plant', x0: -5, y0: -1, x1: -3, y1: 1, conns: [{ at: P(-2, 0), fluid: SOL }] });
  for (let x = -2; x <= 0; x++) w.at.set(`${x},0`, { name: 'pipe', d: 0 });
  w.pipes(SOL, P(10, 0), P(11, 0), P(12, 0));
  return w;
}
const TAP = { from: P(0, 0), to: P(10, 0), fluid: SOL };

test('without a fluid the feed line joined to a port is refused, with the hint', async () => {
  const w = feed(), r = await layPipe(w.h, { from: TAP.from, to: TAP.to, build: w.builder(999) });
  assert.ok(!r.ok && /electromagnetic-plant holding holmium-solution at -3,0, which is not of this line.*call again with fluid set to it$/.test(r.reason), JSON.stringify(r));
});

test('with the fluid the start line joined to its port is extended onto the standing pipe of it', async () => {
  const w = feed(), r = await layPipe(w.h, { ...TAP, build: w.builder(999) });
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  assert.ok(w.at.size > 6, JSON.stringify([...w.at]));
});

test('with the fluid a way ends beside a standing pipe of it and joins', async () => {
  const w = world();
  w.pipes(SOL, P(11, 0), P(12, 0));
  const r = await layPipe(w.h, { ...TAP, build: w.builder(999) });
  assert.ok(r.ok && !r.next && w.at.has('10,0'), JSON.stringify(r));
});

test('with the fluid a standing pipe-to-ground of it is ended on at its mouth', async () => {
  const w = world();
  w.at.set('10,0', { name: 'pipe-to-ground', d: 12, fluid: SOL });
  const r = await layPipe(w.h, { ...TAP, build: w.builder(999) });
  assert.ok(r.ok && !r.next && w.at.has('9,0'), JSON.stringify(r));
  const had = w.at.size, again = await layPipe(w.h, { ...TAP, build: w.builder(999) });
  assert.ok(again.ok && w.at.size === had, JSON.stringify(again));
});

test('with the fluid a pipe of another fluid in the way still refuses and is named', async () => {
  const w = feed();
  for (const t of [P(10, -1), P(10, 1), P(13, 0)]) w.pipes('water', t);
  w.pipes(SOL, P(10, 0));
  w.walls.add('9,0');
  const r = await layPipe(w.h, { from: P(0, 0), to: P(9, -3), fluid: SOL, dryRun: true });
  w.walls.add('8,-3'); w.walls.add('10,-3'); w.walls.add('9,-4'); w.pipes('water', P(9, -2));
  const no = await layPipe(w.h, { from: P(0, 0), to: P(9, -3), fluid: SOL, build: w.builder(999) });
  assert.ok(r.ok && !no.ok && /Blocking: pipe at 9,-2 \(water\)/.test(no.reason) && !/fluid set to it/.test(no.reason), JSON.stringify([r, no]));
});

test('with the fluid a port of another fluid at an end, and an empty pipe of another line, are refused', async () => {
  const w = world();
  w.machines.push({ name: 'chemical-plant', x0: 11, y0: -1, x1: 13, y1: 1, conns: [{ at: P(10, 0), fluid: 'water' }] });
  const port = await layPipe(w.h, { ...TAP, build: w.builder(999) });
  assert.ok(!port.ok && /takes or gives water at 10,0/.test(port.reason) && w.at.size === 0, JSON.stringify(port));
  const e = world();
  for (const t of [P(10, 0), P(11, 0), P(12, 0)]) e.at.set(key(t), { name: 'pipe', d: 0 });
  const empty = await layPipe(e.h, { ...TAP, build: e.builder(999) });
  assert.ok(!empty.ok && /the pipe on the last tile 10,0 is joined to/.test(empty.reason) && e.at.size === 3, JSON.stringify(empty));
});

for (const [what, second, hint] of [['one fluid', 'water', true], ['two fluids', 'light-oil', false]] as const) {
  test(`no way past pipes of ${what}: the hint is ${hint ? 'said' : 'left out'}`, async () => {
    const w = world();
    for (const t of ['29,0', '31,0', '30,1', '30,-1']) w.walls.add(t);
    w.pipes('water', P(30, 3));
    w.pipes(second, P(30, -3));
    const r = await layPipe(w.h, { from: P(0, 0), to: P(30, 0), dryRun: true });
    assert.ok(!r.ok && /Blocking: /.test(r.reason), JSON.stringify(r));
    assert.equal(/call again with fluid set to it\./.test((r as any).reason), hint, (r as any).reason);
  });
}

for (const [end, at, beyond] of [['to', TAP.to, P(11, 0)], ['from', TAP.from, P(-1, 0)]] as const) {
  test(`with the fluid an empty line beside the '${end}' end that leads to another fluid is not joined`, async () => {
    const w = world();
    w.pipes(SOL, beyond);
    for (const dy of [1, 2]) w.at.set(key(P(at.x, dy)), { name: 'pipe', d: 0 });
    w.machines.push({ name: 'chemical-plant', x0: at.x - 1, y0: 3, x1: at.x + 1, y1: 5, conns: [{ at: P(at.x, 2), fluid: 'light-oil' }] });
    const r = await layPipe(w.h, { ...TAP, build: w.builder(999) });
    const built = w.at.get(key(at));
    assert.ok(r.ok && !r.next && built?.name === 'pipe-to-ground', JSON.stringify([r, built]));
  });
}
