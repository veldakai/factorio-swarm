// Unit: the smelter column as a plan (no game): nothing overlaps, every inserter picks up and drops where it should, the belts are
// continuous, and ore and coal end up on a lane each. Then the choice of the place, the belt routes, and the routine on a fake world.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brokenLink, buildSmelter, findSites, layoutSmelter, MAX_FURNACES, MIN_FURNACES, partsOf, PLATES_PER_SECOND, POLE_NEAR, type SiteWish, type SmelterHands, type SmelterLayout, type SmelterSpec, type Survey } from '../../src/routines/smelter.ts';
import { Cancelled, STOP_WORDS } from '../../src/cancel.ts';
import { DIR_NUM, DIRS, dirOf, opposite, turn, vec, type Dir } from '../../src/build.ts';
import { groundOf, mark, NATURAL, TAKEN, UNKNOWN } from '../../src/routines/belt-route.ts';
import { Memory } from '../../src/memory.ts';
import type { PlanEntry } from '../../src/routines/build-plan.ts';

type P = { x: number; y: number };
const key = (p: P) => p.x + ',' + p.y;
const step = (p: P, d: Dir, n = 1): P => ({ x: p.x + n * vec(d).x, y: p.y + n * vec(d).y });
const tilesOf = (e: PlanEntry): P[] => (e.name === 'stone-furnace' ? [-0.5, 0.5].flatMap((dx) => [-0.5, 0.5].map((dy) => ({ x: e.x + dx, y: e.y + dy }))) : [{ x: e.x, y: e.y }]);
const every: SmelterSpec[] = [];
for (let furnaces = MIN_FURNACES; furnaces <= MAX_FURNACES; furnaces++) for (const side of ['left', 'right', 'both'] as const) for (const inserter of ['electric', 'burner'] as const)
  for (const output of ['chest', 'belt'] as const) for (const [k, runs] of DIRS.entries()) every.push({ furnaces, side, inserter, output, runs, oreFrom: k % 2 ? 'left' : 'right' });

/** What stands on each tile, checked for overlaps on the way. */
function grid(l: SmelterLayout, why: string): Map<string, PlanEntry> {
  const m = new Map<string, PlanEntry>();
  for (const e of l.entries) for (const t of tilesOf(e)) {
    assert.ok(Number.isInteger(t.x) && Number.isInteger(t.y), why + ': on the grid');
    assert.ok(!m.has(key(t)), why + ': overlap at ' + key(t));
    m.set(key(t), e);
  }
  return m;
}
const isBelt = (e?: PlanEntry) => e?.name === 'transport-belt';
const isHand = (e?: PlanEntry) => /inserter$/.test(e?.name ?? '');
/** direction of an inserter is the side it picks up from. */
const ends = (g: Map<string, PlanEntry>, p: P) => { const e = g.get(key(p))!; return { from: g.get(key(step(p, e.direction!))), to: g.get(key(step(p, opposite(e.direction!)))), fromAt: step(p, e.direction!) }; };

test('every size, side, kind, output and direction: no overlaps, every furnace fed and emptied, every inserter powered or fuelled', () => {
  for (const s of every) {
    const why = JSON.stringify(s), l = layoutSmelter(s), g = grid(l, why);
    const feed = new Set(l.feed.map(key));
    assert.equal(l.furnaces.length, s.furnaces, why);
    assert.equal(l.bill['stone-furnace'], s.furnaces, why);
    assert.equal(Object.values(l.bill).reduce((a, b) => a + b, 0), l.entries.length, why);
    const used = new Set<string>();
    for (const f of l.furnaces) {
      const furnace = g.get(key({ x: f.position.x - 0.5, y: f.position.y - 0.5 }))!;
      assert.deepEqual([furnace.name, furnace.x, furnace.y], ['stone-furnace', f.position.x, f.position.y], why);
      const i = ends(g, f.input), o = ends(g, f.output);
      assert.ok(isHand(g.get(key(f.input))) && feed.has(key(i.fromAt)) && i.to === furnace, why + ': input takes from the feed belt');
      assert.ok(o.from === furnace && (isBelt(o.to) || o.to?.name === 'wooden-chest'), why + ': output empties the furnace');
      assert.ok(!feed.has(key(step(f.output, opposite(g.get(key(f.output))!.direction!)))), why + ': plates never go on the feed belt');
      used.add(key(f.input)).add(key(f.output));
      if (s.inserter === 'burner') {
        const c = ends(g, f.fuel!);
        assert.ok(feed.has(key(c.fromAt)) && c.to === g.get(key(f.output)), why + ': coal reaches the output inserter');
        used.add(key(f.fuel!));
      }
    }
    for (const c of l.chests) {
      const e = ends(g, c.inserter);
      assert.ok(e.to?.name === 'wooden-chest' && key(e.to) === key(c.position), why);
      used.add(key(c.inserter));
    }
    const hands = l.entries.filter((e) => isHand(e));
    assert.equal(used.size, hands.length, why + ': no inserter without a job');
    if (s.inserter === 'electric') {
      const poles = l.entries.filter((e) => e.name === 'small-electric-pole');
      for (const h of hands) assert.ok(poles.some((p) => Math.abs(p.x - h.x) <= 2.5 && Math.abs(p.y - h.y) <= 2.5), why + ': power at ' + key(h));
      const joined = [poles[0]]; // one network by wire reach
      for (let k = 0; k < joined.length; k++) for (const p of poles) if (!joined.includes(p) && Math.hypot(p.x - joined[k].x, p.y - joined[k].y) <= 7.4) joined.push(p);
      assert.equal(joined.length, poles.length, why + ': the poles are one network');
    } else assert.equal(l.bill['small-electric-pole'], undefined, why);
  }
});

test('the belts are continuous: every tile leads on to the end of its line, nothing leaks from the feed belt, dead ends stay free', () => {
  for (const s of every) {
    const why = JSON.stringify(s), l = layoutSmelter(s), g = grid(l, why), feed = new Set(l.feed.map(key));
    const next = (p: P) => step(p, g.get(key(p))!.direction!);
    l.feed.forEach((p, k) => { assert.equal(g.get(key(p))!.direction, s.runs, why); if (k) assert.deepEqual(next(l.feed[k - 1]), p, why); });
    assert.deepEqual(l.feed[0], { x: 0, y: 0 }, why);
    for (const b of l.entries.filter(isBelt)) {
      let p: P = b, n = 0;
      while (isBelt(g.get(key(next(p)))) && n++ < 200) p = next(p);
      const last = key(p);
      assert.ok(last === key(l.feed.at(-1)!) || last === key(l.plateEnd!.position), why + ': line from ' + key(b) + ' ends at ' + last);
      if (last !== key(l.feed.at(-1)!)) assert.ok(!feed.has(key(b)), why);
      assert.ok(!g.has(key(next(p))), why + ': a dead end points at open ground');
      assert.ok(l.keepFree.some((f) => key(f) === key(next(p))), why);
    }
    assert.equal(l.plateEnd === null, s.inserter === 'burner' && s.output === 'chest', why);
    if (s.output === 'belt') assert.equal(l.chests.length, 0, why);
    else if (s.inserter === 'electric') assert.ok(l.chests.length * 0.83 >= s.furnaces * PLATES_PER_SECOND, why + ': the chests keep up');
  }
});

test('lanes: the head has a belt behind it (so it stays straight) and ore and coal come in from opposite sides, each on its near lane', () => {
  for (const s of every) {
    const l = layoutSmelter(s), why = JSON.stringify(s), g = grid(l, why), left = vec(turn(s.runs!, 3));
    const behind = g.get(key(step({ x: 0, y: 0 }, opposite(s.runs!))));
    assert.ok(isBelt(behind) && behind!.direction === s.runs, why);
    const ore = s.oreFrom === 'left' ? left : { x: -left.x, y: -left.y };
    assert.deepEqual([l.oreIn.position, l.coalIn.position].map(key), [key({ x: ore.x + 0, y: ore.y + 0 }), key({ x: 0 - ore.x, y: 0 - ore.y })], why);
    for (const i of [l.oreIn, l.coalIn]) { assert.deepEqual(step(i.position, i.direction), { x: 0, y: 0 }, why); assert.ok(!g.has(key(i.position)), why); }
  }
});

test('sizes outside 4 to 24 are refused, the limits are not', () => {
  for (const n of [MIN_FURNACES - 1, MAX_FURNACES + 1, 5.5]) assert.throws(() => layoutSmelter({ furnaces: n, side: 'right', inserter: 'burner' }), /from 4 to 24/);
  for (const n of [MIN_FURNACES, MAX_FURNACES]) assert.equal(layoutSmelter({ furnaces: n, side: 'right', inserter: 'burner' }).furnaces.length, n);
});

// ---------- the place ----------

const END = (x: number, y: number, direction: Dir) => ({ position: { x, y }, direction });
const wish = (o: Partial<SiteWish> = {}): SiteWish => ({ furnaces: 8, inserter: 'auto', ore: END(0.5, 0.5, 'south'), coal: END(20.5, 0.5, 'south'), ...o });
const land = (o: { poles?: P[]; taken?: P[]; trees?: P[] } = {}): Survey => {
  const ground = groundOf(-80, -80, 160, 160);
  for (const t of o.taken ?? []) mark(ground, t, TAKEN);
  for (const t of o.trees ?? []) mark(ground, t, NATURAL);
  for (const e of [wish().ore, wish().coal]) for (let k = 0; k < 6; k++) { const p = step(e.position, 'north', k); mark(ground, { x: Math.floor(p.x), y: Math.floor(p.y) }, TAKEN); }
  mark(ground, { x: 0, y: 1 }, TAKEN); mark(ground, { x: 20, y: 1 }, TAKEN); // the look marks the tile a belt's end points at
  return { ground, ore: [], entities: (o.poles ?? []).map((position) => ({ name: 'small-electric-pole', type: 'electric-pole', position, direction: 0, box: { left_top: position, right_bottom: position } })) };
};
const tilesKey = (e: PlanEntry) => tilesOf(e).map((t) => Math.floor(t.x) + ',' + Math.floor(t.y));
/** Follows the belts of a site from a tile until they end; the tiles in order. */
const follow = (parts: PlanEntry[], from: P): string[] => {
  const m = new Map(parts.filter((e) => e.name === 'transport-belt').map((e) => [e.x + ',' + e.y, e])), out: string[] = [];
  for (let p = from, e = m.get(key(p)); e && out.length < 300; p = step(p, e.direction!), e = m.get(key(p))) out.push(key(p));
  return out;
};

test('the place: both belts lead to the head from their own side, nothing overlaps, nothing stands on taken ground', () => {
  for (const n of [4, 8, 9, 24]) for (const inserter of ['electric', 'burner'] as const) {
    const w = land({ taken: n === 24 ? [] : Array.from({ length: 30 }, (_, k) => ({ x: k - 15, y: 4 })) }); // a wall across, 3 tiles south of the ore belt's end
    const r = findSites(w, wish({ furnaces: n, inserter, coal: END(20.5, 0.5, 'south') }));
    assert.ok(r.sites.length > 0, n + inserter + r.why);
    for (const s of r.sites) {
      const all = partsOf(s), keys = all.flatMap(tilesKey);
      assert.equal(new Set(keys).size, keys.length, 'no overlap');
      if (n < 24) for (const k of keys) { const [x, y] = k.split(',').map(Number); assert.ok(!(y === 4 && x >= -15 && x < 15), 'not on the wall'); }
      const oreWay = follow(all, step({ x: 0.5, y: 0.5 }, 'south')), coalWay = follow(all, step({ x: 20.5, y: 0.5 }, 'south'));
      assert.ok(oreWay.includes(key(s.head)) && coalWay.includes(key(s.head)), 'both reach the head');
      const before = (way: string[]) => way[way.indexOf(key(s.head)) - 1] ?? key({ x: 0.5, y: 0.5 });
      const side = vec(turn(s.runs, 1)), a = key(step(s.head, turn(s.runs, 1))), b = key({ x: s.head.x - side.x, y: s.head.y - side.y });
      assert.deepEqual([before(oreWay), before(coalWay)].sort(), [a, b].sort(), 'from opposite sides');
    }
  }
});

test('auto: electric with a pole at exactly the limit, burner one tile further; the poles reach the column in steps the wire can do', () => {
  const near = findSites(land({ poles: [{ x: 0.5, y: 0.5 - POLE_NEAR }] }), wish()).sites[0], far = findSites(land({ poles: [{ x: 0.5, y: -0.5 - POLE_NEAR }] }), wish()).sites[0];
  assert.deepEqual([near.inserter, far.inserter, far.poles.length], ['electric', 'burner', 0]);
  let at: P = { x: 0.5, y: 0.5 - POLE_NEAR };
  assert.ok(near.poles.length > 0);
  for (const p of near.poles) { assert.ok(Math.hypot(p.x - at.x, p.y - at.y) <= 7.5); at = p; }
  assert.ok(near.rest.some((e) => e.name === 'small-electric-pole' && Math.hypot(e.x - at.x, e.y - at.y) <= 7.5));
});

test('no place: the reason says what is in the way; land that is not charted is not built on; trees are avoided', () => {
  const full = land(); full.ground.cells.fill(TAKEN);
  assert.match(findSites(full, wish()).why, /in the way/);
  const dark = land(); dark.ground.cells.fill(UNKNOWN);
  assert.match(findSites(dark, wish()).why, /not on the map/);
  const wood = land({ trees: [-1, -2, -3, -4, -5, -6].flatMap((x) => [1, 2, 3, 4, 5, 6].map((y) => ({ x, y }))) });
  assert.equal(findSites(wood, wish()).sites[0].trees, 0);
});

test('plates to a point: the plate belt ends there', () => {
  for (const s of findSites(land(), wish({ to: { x: 30.5, y: 30.5 } })).sites) {
    const end = plus2(s.layout.plateEnd!.position, s.head);
    assert.equal(follow(partsOf(s), end).at(-1), '30.5,30.5');
    assert.equal(s.layout.chests.length, 0);
  }
});
const plus2 = (a: P, b: P): P => ({ x: a.x + b.x, y: a.y + b.y });

test('the broken link: the first belt that lacks it, else the inserter with what its hover says', () => {
  const l = (what: string, ok: boolean) => ({ what, position: { x: 1, y: 2 }, ok });
  assert.equal(brokenLink('ore', [l('the ore belt', false)], null), 'no ore at the ore belt (1, 2)');
  assert.match(brokenLink('coal', [l('the coal belt', true), l('the start of the feed belt', false)], null), /^coal stops between the coal belt .* and the start of the feed belt/);
  assert.match(brokenLink('plates', [], { position: { x: 3, y: 4 }, status: 'no_power' }), /inserter at 3, 4 has no power/);
  assert.match(brokenLink('ore', [l('a', true)], { position: { x: 3, y: 4 }, status: 'no_fuel' }), /has no fuel/);
});

// ---------- the routine on a fake world ----------

type Ent = { name: string; type: string; x: number; y: number; dir: number };
const TYPES: Record<string, [string, number]> = { 'stone-furnace': ['furnace', 0.7], 'transport-belt': ['transport-belt', 0.4], inserter: ['inserter', 0.15], 'burner-inserter': ['inserter', 0.15], 'small-electric-pole': ['electric-pole', 0.15], 'wooden-chest': ['container', 0.35], 'underground-belt': ['underground-belt', 0.4] };
/** ore, coal: what the given belts carry. dead: the hover status of every inserter when it does not work. */
function world(o: { bag?: Record<string, number>; ore?: boolean; coal?: boolean; dead?: string; refuse?: (n: number, item: string) => boolean; over?: (h: any) => void } = {}) {
  const st = { pos: { x: 0, y: 10 } as P, ents: [] as Ent[], bag: { ...(o.bag ?? {}) } as Record<string, number>, placed: [] as string[], releases: 0, t: 0 };
  const add = (name: string, x: number, y: number, d: Dir) => st.ents.push({ name, type: TYPES[name][0], x, y, dir: DIR_NUM[d] });
  add('transport-belt', 0.5, 0.5, 'south'); add('transport-belt', 20.5, 0.5, 'south');
  const half = (n: string) => TYPES[n][1], cut = (a: { name: string; x: number; y: number }, b: { name: string; x: number; y: number }) => Math.abs(a.x - b.x) < half(a.name) + half(b.name) && Math.abs(a.y - b.y) < half(a.name) + half(b.name);
  const find = (name: string, p: P, eps = 0.1) => st.ents.find((e) => e.name === name && Math.abs(e.x - p.x) < eps && Math.abs(e.y - p.y) < eps);
  const complete = () => st.ents.some((e) => e.name === 'stone-furnace');
  const answer = (code: string): unknown => {
    const A = JSON.parse(code.match(/\[==\[(.*)\]==\]/s)![1]);
    if (code.includes('fluidbox_prototypes')) return Object.fromEntries(A.names.map((n: string) => [n, { name: n, item: n, supports_direction: /belt|inserter/.test(n), tile_width: n === 'stone-furnace' ? 2 : 1, tile_height: n === 'stone-furnace' ? 2 : 1, box: { left_top: { x: -half(n), y: -half(n) }, right_bottom: { x: half(n), y: half(n) } }, fluidboxes: {} }]));
    if (code.includes('can_place_entity{name = c.name')) return A.list.map((c: any) => { const hit = st.ents.find((e) => cut(e, { name: c.name, ...c.position })); return hit ? [false, hit.name] : [true, false]; });
    if (code.includes('belt_to_ground_type or nil')) return A.list.map((c: any) => { const t = find(c.name, c.position); return { type: TYPES[c.name][0], water: false, hits: {}, ...(t ? { there: { name: t.name, direction: t.dir } } : {}) }; });
    if (code.includes('get_transport_line')) return A.list.map((p: P) => { const own = p.x === 0.5 && p.y <= 0.5 ? o.ore !== false && 'iron-ore' : p.x === 20.5 && p.y <= 0.5 ? o.coal !== false && 'coal' : false; return own ? { left: [own], right: [own] } : complete() && find('transport-belt', p) && !(p.x === 0.5 && p.y <= 0.5) && !(p.x === 20.5 && p.y <= 0.5) && (o.ore !== false && o.coal !== false) ? { left: ['iron-ore'], right: ['coal'] } : {}; });
    if (code.includes('string.format')) { // the ground, a row a string
      const g = groundOf(A.x, A.y, A.w, A.h);
      for (const e of st.ents) { const p = { x: Math.floor(e.x), y: Math.floor(e.y) }; mark(g, p, TAKEN); if (e.type === 'transport-belt') mark(g, step(p, dirOf(e.dir)!), TAKEN); }
      return Array.from({ length: A.h }, (_, y) => Array.from({ length: A.w }, (_, x) => g.cells[y * A.w + x].toString(16)).join(''));
    }
    if (code.includes('out[i] = e and shown(e)')) return A.list.map((c: any) => { const e = find(c.name, c, 0.3); return !!e && (c.direction === undefined || c.direction === e.dir); });
    if (code.includes('collision_mask')) return {}; // obstacles: open ground
    throw new Error('unexpected lua ' + code.slice(0, 80));
  };
  const h: any = {
    name: 'a1', window: { w: 1280, h: 720, pxPerPt: 2 }, bridge: { raw: async (r: any) => ({ ok: true, result: JSON.stringify(answer(r.code)) }) },
    self: async () => ({ tick: (st.t += 5), position: st.pos, reach: { build: 10, reach: 10, resource: 2.7 }, render_mode: 'game', scale: 1.25, opened: 'none', cursor: null, inventory: Object.entries(st.bag).map(([name, count]) => ({ name, count })) }),
    view: async () => ({ position: st.pos, zoom: 1.5, render_mode: 'game', density: 2 }), ptsPerTile: () => 48, guiRects: async () => [],
    closeGui: async () => ({ ok: true }), closeMap: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => { st.releases++; },
    walkTo: async (p: P) => { st.pos = { x: p.x, y: p.y }; return { ok: true, position: p }; },
    nearby: async () => st.ents.map((e) => ({ name: e.name, type: e.type, position: { x: e.x, y: e.y }, direction: e.dir, box: { left_top: { x: e.x - half(e.name), y: e.y - half(e.name) }, right_bottom: { x: e.x + half(e.name), y: e.y + half(e.name) } } })),
    place: async (item: string, p: P, q: any = {}) => {
      if (!st.bag[item]) return { ok: false, reason: 'not in inventory' };
      if (o.refuse?.(st.placed.length, item)) return { ok: false, reason: 'not placed (blocked or out of reach)' };
      st.bag[item]--; st.placed.push(item + '@' + p.x + ',' + p.y); add(item, p.x, p.y, q.direction ?? 'north');
      return { ok: true, entity: {} };
    },
    looks: {
      memory: new Memory(),
      map: async (a: any) => ({ ok: true, value: { rect: { left_top: { x: a.left_top.x - 1, y: a.left_top.y - 1 }, right_bottom: { x: a.right_bottom.x + 1, y: a.right_bottom.y + 1 } }, patches: [] } }),
      at: async (e: any) => {
        const running = o.ore !== false && o.coal !== false && !o.dead;
        if (/inserter/.test(e.name)) return { ok: true, value: { name: e.name, position: e.position, status: o.dead ?? 'working' } };
        if (e.name === 'stone-furnace') return { ok: true, value: { name: e.name, position: e.position, status: running ? 'working' : o.dead || o.ore === false ? 'no_ingredients' : 'no_fuel', contents: running || (o.ore !== false && !o.dead) ? [{ name: 'iron-ore', count: 2 }] : [], fuel: running ? [{ name: 'coal', count: 1 }] : [] } };
        return { ok: true, value: { name: e.name, position: e.position, contents: running ? [{ name: 'iron-plate', count: 3 }] : [] } };
      },
    },
  };
  o.over?.(h);
  let clock = 0;
  return { h: h as SmelterHands, st, opts: { now: () => clock, sleep: async (ms: number) => { clock += ms; } }, tick: (ms: number) => { clock += ms; } };
}
const BAG = { 'transport-belt': 200, 'burner-inserter': 72, inserter: 80, 'stone-furnace': 24, 'small-electric-pole': 30, 'wooden-chest': 20 };
const built = (w: ReturnType<typeof world>) => w.st.ents.slice(2).map((e) => e.name + '@' + e.x + ',' + e.y).sort();

test('builds every part of the place it chose, the head tile last, and sees it run; the same call again builds nothing', async () => {
  const w = world({ bag: BAG });
  const r = await buildSmelter(w.h, { ...wish({ furnaces: 9 }), ...w.opts });
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  assert.deepEqual([r.flow!.ore, r.flow!.coal, r.flow!.plates, r.flow!.broken], [true, true, true, undefined]);
  assert.deepEqual(built(w), r.built.map((e) => e.name + '@' + e.x + ',' + e.y).sort());
  assert.deepEqual(r.bill, Object.fromEntries(Object.keys(r.bill).map((k) => [k, r.built.filter((e) => e.name === k).length])));
  assert.match(w.st.placed[0], /^stone-furnace/);
  assert.equal(w.st.placed.at(-1), 'transport-belt@' + key(r.site!.head));
  assert.ok(w.st.releases > 0);
  const n = w.st.placed.length, again = await buildSmelter(w.h, { ...wish({ furnaces: 9 }), ...w.opts });
  assert.ok(again.ok && !again.next && again.already === n && w.st.placed.length === n, JSON.stringify(again));
});

test('dry run and a short bag: the bill and what is missing, nothing is touched', async () => {
  const w = world({ bag: { ...BAG, 'stone-furnace': 5 } });
  const dry = await buildSmelter(w.h, { ...wish(), dryRun: true, ...w.opts });
  assert.ok(dry.ok && dry.site, JSON.stringify(dry));
  assert.equal(dry.bill['stone-furnace'], 8);
  assert.deepEqual(dry.missing, { 'stone-furnace': 3 });
  const no = await buildSmelter(w.h, { ...wish(), ...w.opts });
  assert.ok(!no.ok && /short of 3 stone-furnace/.test(no.reason), JSON.stringify(no));
  assert.deepEqual(w.st.placed, []);
});

test('stopped by a chat line or by a failed part: the next call goes on at the same place and finishes', async () => {
  const w = world({ bag: BAG });
  const ctl = new AbortController(), place = (w.h as any).place;
  (w.h as any).place = async (...a: any[]) => { const x = await place(...a); if (w.st.placed.length === 20) ctl.abort(new Cancelled('chat')); return x; };
  const cut = await buildSmelter(w.h, { ...wish(), ...w.opts, signal: ctl.signal });
  (w.h as any).place = place;
  assert.ok(cut.ok && cut.interrupted === 'chat' && /same arguments/.test(cut.next!), JSON.stringify(cut));
  assert.equal(w.st.placed.length, 20);
  const r = await buildSmelter(w.h, { ...wish(), ...w.opts });
  assert.ok(r.ok && r.already === 20 && !r.next, JSON.stringify(r));
  assert.deepEqual(r.site, cut.site);
  let once = true;
  const f = world({ bag: BAG, refuse: (n) => n === 30 && once && !(once = false) });
  const no = await buildSmelter(f.h, { ...wish(), ...f.opts });
  assert.ok(!no.ok && no.failed.length === 1 && /same arguments/.test(no.reason), JSON.stringify(no));
  const fin = await buildSmelter(f.h, { ...wish(), ...f.opts });
  assert.ok(fin.ok && !fin.next, JSON.stringify(fin));
  assert.deepEqual(built(f), built(w));
});

test('stopped with timeout or died, during a placement or while the finished column is watched: named, no chat answer asked', async () => {
  for (const why of ['timeout', 'died'] as const) for (const during of ['placement', 'watch'] as const) {
    const w = world({ bag: BAG, ...(during === 'watch' ? { ore: false } : {}) }), ctl = new AbortController(), h = w.h as any;
    const place = h.place, at = h.looks.at;
    if (during === 'placement') h.place = async (...a: any[]) => { if (w.st.placed.length === 20) { ctl.abort(new Cancelled(why)); throw new Cancelled(why); } return place(...a); };
    else h.looks.at = async (e: any) => { ctl.abort(new Cancelled(why)); return at(e); };
    const r = await buildSmelter(w.h, { ...wish(), ...w.opts, signal: ctl.signal });
    assert.ok(r.ok && r.interrupted === why, during + JSON.stringify(r));
    assert.ok(r.next!.includes(STOP_WORDS[why]) && /same arguments/.test(r.next!), r.next);
    assert.doesNotMatch(r.next!, /chat|answer/);
  }
});

test('it stands but does not run: the broken link is named', async () => {
  for (const [o, why] of [[{ ore: false }, /first furnace: no ore at the ore belt \(0\.5, 0\.5\)/], [{ coal: false }, /first furnace: no coal at the coal belt \(20\.5, 0\.5\)/], [{ dead: 'no_fuel' }, /ore is there, but the inserter at .* has no fuel/]] as const) {
    const w = world({ bag: BAG, ...o });
    const r = await buildSmelter(w.h, { ...wish(), ...w.opts });
    assert.ok(r.ok && r.flow?.broken && why.test(r.flow.broken) && /does not run/.test(r.next!), JSON.stringify(r.ok ? r.flow : r));
    assert.equal(r.flow!.plates, false);
  }
});

test('a belt that runs another way is refused; no belt yet is a note; a sense that throws comes back as a result with the keys released', async () => {
  const w = world({ bag: BAG });
  const turned = await buildSmelter(w.h, { ...wish({ ore: END(0.5, 0.5, 'east') }), ...w.opts });
  assert.ok(!turned.ok && /runs south, not east/.test(turned.reason), JSON.stringify(turned));
  const none = await buildSmelter(w.h, { ...wish({ coal: END(25.5, 0.5, 'south') }), dryRun: true, ...w.opts });
  assert.ok(none.ok && /nothing brings coal to 25.5, 0.5 yet/.test(none.note!), JSON.stringify(none));
  const dead = world({ bag: BAG, over: (h) => { h.looks.at = async () => { throw new Error('senses: lua: character is nil'); }; } });
  const r = await buildSmelter(dead.h, { ...wish(), ...dead.opts });
  assert.ok(!r.ok && r.reason === 'no character' && r.built.length > 0 && dead.st.releases > 0, JSON.stringify(r));
  assert.match((await buildSmelter(w.h, { ...wish({ furnaces: 25 }), ...w.opts }) as any).reason, /from 4 to 24/);
});

test('a belt end given one ahead, one short or one aside is refused with the right tile and direction, and nothing is built', async () => {
  const w = world({ bag: BAG });
  (w.st.ents as Ent[]).push({ name: 'transport-belt', type: 'transport-belt', x: 0.5, y: -0.5, dir: DIR_NUM.south });
  for (const [ore, why] of [
    [END(0.5, 1.5, 'south'), /no ore belt at 0\.5, 1\.5, but one near it: it ends at 0\.5, 0\.5 running south/],
    [END(0.5, -0.5, 'south'), /ore belt goes on past 0\.5, -0\.5: it ends at 0\.5, 0\.5 running south/],
    [END(1.5, 0.5, 'south'), /no ore belt at 1\.5, 0\.5, but one near it: it ends at 0\.5, 0\.5 running south/],
  ] as const) {
    const r = await buildSmelter(w.h, { ...wish({ ore }), ...w.opts });
    assert.ok(!r.ok && why.test(r.reason), JSON.stringify(r));
  }
  assert.deepEqual(w.st.placed, []);
});

test('swapped belts: coal seen on the ore belt, or anything but coal on the coal belt, is refused before building', async () => {
  const w = world({ bag: BAG });
  const swapped = await buildSmelter(w.h, { ...wish({ ore: END(20.5, 0.5, 'south'), coal: END(0.5, 0.5, 'south') }), ...w.opts });
  assert.ok(!swapped.ok && /the ore belt carries coal at 20\.5, 0\.5/.test(swapped.reason), JSON.stringify(swapped));
  const two = await buildSmelter(w.h, { ...wish({ coal: END(0.5, 0.5, 'south'), ore: END(25.5, 0.5, 'south') }), ...w.opts });
  assert.ok(!two.ok && /the coal belt carries iron-ore at 0\.5, 0\.5/.test(two.reason), JSON.stringify(two));
  assert.deepEqual(w.st.placed, []);
});
