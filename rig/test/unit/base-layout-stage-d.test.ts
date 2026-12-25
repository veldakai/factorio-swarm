// Unit: stage D of the Vulcanus base as an agent built it on 24 Dec 2026 (order p3081), its calls replayed on a fake world with real wiring,
// belt and pipe rules: x, y one tile beside the anchor, the ends of the lines, the poles of the far groups, the check of the stage.
import './skip-waits.ts';
import { setImmediate as turn } from 'node:timers/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseLayout, type BaseHands, type BaseOptions } from '../../src/routines/base-layout.ts';
import { BIG_POLE, entryOf, followBelt, keyOf, polesBetween, readBase, type Base, type Line } from '../../src/routines/base-plan.ts';
import { layRoute, type RouteHands } from '../../src/routines/belt-route.ts';
import { layPipe } from '../../src/routines/pipe-route.ts';
import { boxAt, DIR_NUM, snap, tileOf, type Dir, type Proto } from '../../src/build.ts';
import { Memory } from '../../src/memory.ts';
import { protosOf } from './base-protos.ts';

type T = { x: number; y: number };
const P = (x: number, y: number): T => ({ x, y });
const D = readBase('vulcanus-first') as Base;
const SIZE3 = /drill|pumpjack/, WIRE: Record<string, [wire: number, supply: number]> = { 'medium-electric-pole': [9, 3.5], [BIG_POLE]: [32, 2], 'small-electric-pole': [7.5, 2.5], substation: [18, 9] };
const TYPE = (n: string): string => (/plant|refinery|foundry|assembling/.test(n) ? 'assembling-machine' : /drill|pumpjack/.test(n) ? 'mining-drill' : /pole/.test(n) ? 'electric-pole' : /inserter/.test(n) ? 'inserter' : /chest/.test(n) ? 'container' : n === 'steam-engine' ? 'generator' : n);
const lua = (n: string): any => {
  const p = (protosOf([n]) as any)[n], r = 1.4;
  if (SIZE3.test(n)) Object.assign(p, { tile_width: 3, tile_height: 3, box: { left_top: P(-r, -r), right_bottom: P(r, r) } });
  if (WIRE[n]) Object.assign(p, { wire: WIRE[n]![0], supply_area: WIRE[n]![1], supports_direction: false });
  return { ...p, pipe_underground: n === 'pipe-to-ground' ? 10 : undefined };
};
const proto = (n: string): Proto => { const p = lua(n); return { name: n, item: n, supportsDirection: p.supports_direction, box: p.box, tileWidth: p.tile_width, tileHeight: p.tile_height, fluidboxes: [] }; };
type Ent = { name: string; x: number; y: number; dir: number; recipe?: string };
const NAMES = ['north', 'east', 'south', 'west'] as const;
const boxOf = (e: Ent) => boxAt(proto(e.name), e, NAMES[(e.dir / 4) % 4]!);
const covers = (e: Ent, t: T) => { const b = boxOf(e); return t.x + 0.5 > b.left_top.x && t.x + 0.5 < b.right_bottom.x && t.y + 0.5 > b.left_top.y && t.y + 0.5 < b.right_bottom.y; };
const cut = (a: any, b: any) => a.left_top.x < b.right_bottom.x && b.left_top.x < a.right_bottom.x && a.left_top.y < b.right_bottom.y && b.left_top.y < a.right_bottom.y;
const STEP: Record<number, T> = { 0: P(0, -1), 4: P(1, 0), 8: P(0, 1), 12: P(-1, 0) };
const step = (t: T, d: number, n = 1) => P(t.x + STEP[d]!.x * n, t.y + STEP[d]!.y * n);
const same = (a: T, b: T) => a.x === b.x && a.y === b.y;
const some = <X>(l: X[]): X[] | object => (l.length ? l : {}); // an empty Lua table
const at = { geyser: P(97.5, 34.5), block: P(59.5, 133.5), mine: P(63.5, 174.5), chem: P(35.5, 91.5), coal: P(-67.5, 54.5), geyser2: P(106.5, 51.5) };

/** Rows of groups as they stand in the world. */
const rows = (stage: string, groups: string[], a: T): Ent[] => D.stages.find((s) => s.id === stage)!.groups.filter((g) => groups.includes(g.name)).flatMap((g) => g.rows).map((r) => {
  const e = entryOf(r, a), d = r.direction ?? 'north';
  return { name: r.name, ...snap(proto(r.name), d, e), dir: DIR_NUM[d], ...(r.recipe ? { recipe: r.recipe } : {}) };
});
const BAG = { 'electric-mining-drill': 20, foundry: 2, pipe: 400, 'pipe-to-ground': 200, inserter: 20, 'fast-inserter': 20, 'transport-belt': 900, 'medium-electric-pole': 30, 'steel-chest': 5, 'oil-refinery': 2, 'chemical-plant': 8, 'steam-engine': 6, 'assembling-machine-2': 2, pumpjack: 2, [BIG_POLE]: 30 };

function world(o: { ents?: Ent[]; bag?: Record<string, number>; lava?: (t: T) => boolean; /** Under the fog of the map. */ dark?: (t: T) => boolean; /** Without stage A and its engines. */ bare?: boolean; /** No machine has what its recipe needs. */ idle?: boolean } = {}) {
  const st = { pos: P(60, 120), bag: { ...BAG, ...o.bag } as Record<string, number>, asked: [] as string[], maps: [] as any[],
    // Stages A to C, and big poles from the geyser to the block, one of them near the chemistry.
    ents: [...(o.bare ? [] : rows('A', ['power', 'power-engines'], at.geyser)), ...rows('C', ['first-packs', 'iron'], at.block), ...rows('C', ['calcite-mine'], at.mine),
      ...[P(80, 55), P(60, 70), P(56, 97), P(54, 118), P(60, 145), P(62, 168)].map((p) => ({ name: BIG_POLE, ...p, dir: 0 })), ...(o.ents ?? [])] as Ent[] };
  let index = new Map<string, Ent>(), of: Ent[] | undefined, n = -1; // what stands on a tile, made again when something was built or taken up
  const on = (t: T) => {
    if (of !== st.ents || n !== st.ents.length) {
      [index, of, n] = [new Map(), st.ents, st.ents.length];
      for (const e of st.ents) { const b = boxOf(e); for (let y = Math.floor(b.left_top.y); y < b.right_bottom.y; y++) for (let x = Math.floor(b.left_top.x); x < b.right_bottom.x; x++) if (covers(e, P(x, y))) index.set(`${x},${y}`, e); }
    }
    return index.get(`${t.x},${t.y}`);
  }, there = (n: string, p: T) => st.ents.find((e) => e.name === n && Math.abs(e.x - p.x) < 0.1 && Math.abs(e.y - p.y) < 0.1);
  /** Poles in reach of each other are one line; the first pole of a line names it. */
  const nets = () => {
    const poles = st.ents.filter((e) => WIRE[e.name]), id = new Map<Ent, number>();
    poles.forEach((p, i) => { if (id.has(p)) return; const go = [p]; for (const q of go) if (!id.has(q)) { id.set(q, i + 1); go.push(...poles.filter((r) => !id.has(r) && Math.hypot(r.x - q.x, r.y - q.y) <= Math.min(WIRE[q.name]![0], WIRE[r.name]![0]))); } });
    return id;
  };
  const netAt = (e: Ent, id = nets()) => [...id].find(([p]) => { const s = WIRE[p.name]![1]; return cut(boxOf(e), { left_top: P(p.x - s, p.y - s), right_bottom: P(p.x + s, p.y + s) }); })?.[1];
  const home = (id = nets()) => netAt(st.ents.find((e) => e.name === 'steam-engine')!, id);
  // ----- pipes: a pipe joins its four neighbours, a pipe-to-ground its mouth and its pair; of the machines only the pumpjack has a port here -----
  const ports = (e: Ent): T[] => { const t = tileOf(e); return e.name === 'pipe' ? [0, 4, 8, 12].map((d) => step(t, d)) : e.name === 'pipe-to-ground' ? [step(t, e.dir)] : e.name === 'pumpjack' ? [P(t.x + 1, t.y - 2)] : []; };
  const pair = (e: Ent): Ent | undefined => { for (let n = 1; n <= 10; n++) { const q = st.ents.find((x) => x.name === 'pipe-to-ground' && same(tileOf(x), step(tileOf(e), e.dir, -n))); if (q && q.dir === (e.dir + 8) % 16) return q; } return undefined; };
  const linked = (e: Ent) => [...ports(e).map((p) => { const q = on(p); return { at: p, ...(q && ports(q).some((x) => covers(e, x)) ? { to: tileOf(q) } : {}), ...(e.name === 'pumpjack' ? { fluid: 'sulfuric-acid' } : {}) }; }),
    ...(e.name === 'pipe-to-ground' ? [{ at: step(tileOf(e), e.dir, -10), under: true, ...(pair(e) ? { to: tileOf(pair(e)!) } : {}) }] : [])];
  const isBelt = (e?: Ent) => e?.name === 'transport-belt';
  const answer = (code: string): unknown => {
    const A = JSON.parse(code.match(/\[==\[(.*)\]==\]/s)![1]!);
    const within = (e: T) => e.x >= A.x && e.y >= A.y && e.x < A.x + A.w && e.y < A.y + A.h;
    if (code.includes('fluidbox_prototypes') && A.names) return Object.fromEntries(A.names.map((n: string) => [n, lua(n)]));
    if (code.includes('get_territory_for_chunk')) {
      st.asked.push('land');
      const line = (j: number) => Array.from({ length: A.w }, (_, i) => (o.lava?.(P(A.x + i, A.y + j)) ? '3' : on(P(A.x + i, A.y + j)) ? '4' : '0')).join('');
      return { rows: Array.from({ length: A.h }, (_, j) => line(j)), ore: Array.from({ length: A.h }, () => '.'.repeat(A.w)), ores: {}, wells: some([at.geyser, at.geyser2].map((w) => ({ name: 'sulfuric-acid-geyser', ...w, yield: 300 }))), rocks: {},
        own: some(st.ents.filter((e) => within(e) && (A.own === 'all' || A.own.includes?.(e.name))).map((e) => ({ name: e.name, x: e.x, y: e.y, ...(/belt|inserter|pipe-to/.test(e.name) ? { dir: e.dir } : {}) }))) };
    }
    if (code.includes('r and r.enabled then o[#o + 1]')) return A.names;
    if (code.includes('get_fluid_count')) return A.list.map((c: any) => { const e = there(c.name, c)!; return /engine|chest|inserter|belt|pipe/.test(e.name) ? {} : o.dark?.(e) ? { hidden: true } : netAt(e) === home() ? (o.idle ? { status: 'item_ingredient_shortage', lacks: ['coal', 'calcite', 'sulfuric-acid'] } : { status: 'working' }) : { status: 'no_power', ...(e.name === 'chemical-plant' ? { lacks: ['steam'] } : {}) }; });
    if (code.includes('o.hits[#o.hits+1]')) return A.list.map((c: any) => {
      const t = there(c.name, c.position), hits = st.ents.filter((e) => e !== t && cut(boxOf(e), c.box)).map((e) => ({ name: e.name, type: TYPE(e.name), position: P(e.x, e.y), natural: false }));
      return { type: TYPE(c.name), ...(/plant|refinery/.test(c.name) ? { front: 'always' } : /foundry/.test(c.name) ? { front: 'late' } : {}), water: false, hits: some(hits), ...(t ? { there: { name: t.name, direction: t.dir, recipe: t.recipe } } : {}), ...(c.recipe ? { recipe: { known: true, enabled: true, can: true } } : {}) };
    });
    if (A.belt !== undefined) return Array.from({ length: A.h }, (_, j) => Array.from({ length: A.w }, (_, i) => { // route_belt's and route_pipe's ground
      const t = P(A.x + i, A.y + j), e = on(t), own = (A.own ?? []) as T[], end = (A.ends ?? []).some((x: T) => same(x, t));
      if (o.lava?.(t)) return 'f';
      if (e) return isBelt(e) && !A.fluid ? 'h' : '1';
      if (A.fluid) return !end && [0, 4, 8, 12].some((d) => { const q = on(step(t, d)); return q && ports(q).length && !own.some((x) => same(x, tileOf(q))); }) ? '1' : '0';
      return !(A.start && same(A.start, t)) && [0, 4, 8, 12].some((d) => { const q = on(step(t, d)); return isBelt(q) && same(step(tileOf(q!), q!.dir), t); }) ? '1' : '0';
    }).join(''));
    if (code.includes('can_place_entity') && A.list) return A.list.map((c: any) => { const b = boxOf({ name: c.name, ...c.position, dir: c.direction ?? 0 }), hit = st.ents.find((e) => cut(boxOf(e), b)); return hit ? [false, hit.name] : [true, false]; });
    if (code.includes('c.underground or e.belt_to_ground_type')) return A.list.map((c: any) => { const e = there(c.name, c); return !!e && (c.direction === undefined || e.dir === c.direction); });
    if (code.includes("position = {t.x, t.y}, limit = 1}[1]")) return some(A.tiles.flatMap((t: T) => { const e = on(tileOf(t)); return isBelt(e) ? [{ x: e!.x, y: e!.y, direction: e!.dir }] : []; }));
    if (code.includes("type = {'transport-belt', 'underground-belt', 'splitter'}}[1]")) { const e = on(P(A.x, A.y)); return isBelt(e) ? { name: e!.name, direction: e!.dir } : {}; }
    if (code.includes('local function boxFluid')) return some(st.ents.filter((e) => ports(e).length && e.x >= A.x && e.y >= A.y && e.x < A.x + A.w && e.y < A.y + A.h).map((e) => { const b = boxOf(e); return { name: e.name, type: TYPE(e.name), d: e.dir, x0: Math.floor(b.left_top.x), y0: Math.floor(b.left_top.y), x1: Math.ceil(b.right_bottom.x) - 1, y1: Math.ceil(b.right_bottom.y) - 1, mine: true, conns: linked(e) }; }));
    if (code.includes('flow = c.flow_direction')) { const t = P(A.x, A.y), e = on(t); return e ? { joined: some(linked(e).flatMap((c) => { const q = c.to && on(c.to); return q && !A.own.some((x: T) => covers(q, x)) ? [{ name: q.name, position: P(q.x, q.y), fluidbox: 1, flow: 'input' }] : []; })) } : {}; }
    if (code.includes("iron('pipe')")) return [1, 5];
    if (code.includes("'electric-pole', 'generator', 'boiler'")) {
      const id = nets(), b = A.box, seen = (e: T) => e.x >= b.left_top.x && e.x <= b.right_bottom.x && e.y >= b.left_top.y && e.y <= b.right_bottom.y;
      return { poles: some([...id].filter(([p]) => seen(p)).map(([p, network]) => ({ name: p.name, position: P(p.x, p.y), network }))), engines: some(st.ents.filter((e) => e.name === 'steam-engine' && seen(e)).map((e) => ({ name: e.name, position: P(e.x, e.y), box: boxOf(e), network: netAt(e, id), status: 'working' }))), boilers: {} };
    }
    if (code.includes('ghost = e.type')) return []; // obstacles
    return {}; // demolisher areas and the like: none
  };
  const h: any = {
    name: 'a1', window: { w: 1280, h: 720, pxPerPt: 2 }, bridge: { raw: async (r: any) => ({ ok: true, result: JSON.stringify(answer(r.code)) }) },
    self: async () => ({ tick: 1, surface: 'vulcanus', position: st.pos, reach: { build: 10, reach: 10, resource: 2.7 }, render_mode: 'game', scale: 1.25, opened: 'none', cursor: null, inventory: Object.entries(st.bag).map(([name, count]) => ({ name, count })) }),
    view: async () => ({ position: st.pos, zoom: 1.5, render_mode: 'game', density: 2 }), ptsPerTile: () => 48, guiRects: async () => [],
    closeGui: async () => ({ ok: true }), closeMap: async () => ({ ok: true }), openMap: async () => ({ ok: true, render_mode: 'chart' }), clearCursor: async () => ({ ok: true }), releaseAll: async () => {},
    walkTo: async (p: T) => { st.pos = P(p.x, p.y); return { ok: true, position: p }; },
    mine: async (e: { name: string; position: T }) => { st.ents = st.ents.filter((x) => x !== there(e.name, e.position)); return { ok: true, gained: {} }; },
    place: async (item: string, p: T, opts: { direction?: Dir } = {}) => {
      if (!st.bag[item]) return { ok: false, reason: 'not in inventory' };
      const e: Ent = { name: item, x: p.x, y: p.y, dir: DIR_NUM[opts.direction ?? 'north'] }, hit = st.ents.find((x) => cut(boxOf(x), boxOf(e)));
      if (hit) return { ok: false, reason: `${hit.name} in the way` };
      st.bag[item]!--; st.ents.push(e);
      return { ok: true, entity: { ...e, position: P(e.x, e.y) } };
    },
    rotateEntity: async (e: { name: string; position: T }, d: Dir) => { const t = there(e.name, e.position)!; t.dir = DIR_NUM[d]; return { ok: true, entity: t }; },
    looks: { memory: new Memory(), map: async (a: any) => { st.maps.push(a); return { ok: true, value: { rect: { left_top: P(a.left_top.x - 1, a.left_top.y - 1), right_bottom: P(a.right_bottom.x + 1, a.right_bottom.y + 1) } } }; }, setRecipe: async (e: { name: string; position: T }, r: string) => { there(e.name, e.position)!.recipe = r; return { ok: true, recipe: r }; } },
  };
  for (const a of ['geyser', 'block', 'mine'] as const) h.looks.memory.remember('base', keyOf(D, a), at[a], { tick: 1, wall: 1 });
  const call = (group: string, p?: T, more: Partial<BaseOptions> = {}) => baseLayout(h as BaseHands, { base: D, stage: 'D', group, ...(p ? { at: p } : {}), maxSeconds: 3000, ...more });
  const point = (s: string) => { const [x, y] = s.split(', ').map(Number); return P(x!, y!); };
  const lay = (l: Line, over: { to?: T; dryRun?: boolean } = {}) => (l.with === 'route_pipe' ? layPipe(h as RouteHands, { from: point(l.from), to: point(l.to), maxSeconds: 3000, ...over })
    : layRoute(h as RouteHands, { from: point(l.from), to: point(l.to), underground: false, join: true, ...(l.end_direction ? { endDirection: l.end_direction } : {}), maxSeconds: 3000, ...over }));
  const powered = (n: string, p: T) => netAt(there(n, p)!) === home();
  return { h, st, call, lay, powered, there };
}
const line = (r: { lines?: Line[] }, why: string): Line => r.lines!.find((l) => l.why.startsWith(why))!;
const said = (r: unknown) => JSON.stringify(r).slice(0, 3000);

test('the calls of the morning: every group at its real place, all lines joined, both far groups powered', async () => {
  const w = world();
  assert.equal((await w.call('calcite-tap')).finished, true);
  const s = await w.call('structures');
  assert.equal(s.finished, true, said(s));
  assert.match(s.power as string, /in the network of the base/);
  assert.equal((await w.call('calcite-more')).finished, true);
  const c = await w.call('chem-power', at.chem);
  assert.deepEqual([c.finished, c.stands, w.there(BIG_POLE, P(32, 80)) !== undefined], [true, '58 of 58', true], said(c));

  // x 35, y 92 is the tile below the place that the search had named.
  for (const [x, y, dryRun] of [[35, 92, true], [35.5, 92.5, false]] as const) {
    const r = await w.call('plastic', P(x, y), { dryRun });
    assert.deepEqual(r.at, at.chem, said(r));
    assert.match(r.notes![0]!, new RegExp(`^x ${x}, y ${y} is beside the chem: its groups stand at 35.5, 91.5`));
    assert.deepEqual([line(r, 'coal').to, line(r, 'calcite').to, line(r, 'sulfuric').to, line(r, 'plastic').from], ['36.5, 75.5', '40.5, 75.5', '29.5, 83.5', '32.5, 103.5']);
    if (!dryRun) assert.deepEqual([r.finished, r.lines!.map((l) => l.state)], [true, ['not looked at: its places are not known yet', 'open: not laid yet', 'not looked at: its places are not known yet', 'open: not laid yet']], said(r));
  }
  const f = await w.call('rocket-fuel', P(35.5, 92.5));
  assert.deepEqual([f.finished, f.at, w.there('oil-refinery', P(42.5, 86.5)) !== undefined], [true, at.chem, true], said(f));
  for (const why of ['calcite', 'plastic']) { const r = await w.lay(line(f, why)); assert.ok(r.ok && !('beside' in r), said(r)); }

  const m = await w.call('coal-mine', at.coal);
  assert.deepEqual([m.finished, w.powered('electric-mining-drill', at.coal)], [true, true], said(m));
  assert.match(m.power as string, /^joined to the network of the base by \d big-electric-pole$/);
  const coal = line(m, 'coal');
  assert.deepEqual([coal.from, coal.to, coal.state], ['-54.5, 56.5', '36.5, 75.5', 'open: not laid yet']);
  const off = await w.lay(coal, { to: P(36.5, 76.5), dryRun: true });
  assert.match(off.beside!, /^the end 36.5, 76.5 lies beside 36.5, 75.5, an open end of the line for coal .*the right tile is 36.5, 75.5$/, said(off));
  const laid = await w.lay(coal);
  assert.ok(laid.ok && !laid.beside && 'joined' in laid && laid.joined, said(laid));

  const a = await w.call('acid', at.geyser2);
  assert.deepEqual([a.finished, w.powered('pumpjack', at.geyser2)], [true, true], said(a));
  const acid = line(a, 'sulfuric');
  assert.equal(acid.to, '29.5, 83.5');
  const wrong = await w.lay(acid, { to: P(29.5, 84.5), dryRun: true });
  assert.match(wrong.beside!, /the right tile is 29.5, 83.5$/, said(wrong));
  const pipe = await w.lay(acid);
  assert.ok(pipe.ok && !pipe.beside && 'to_end' in pipe && pipe.to_end!.joined.length === 1, said(pipe));

  const all = await w.call('""'); // as the agent wrote an empty group
  assert.deepEqual(all.lines!.map((l) => l.state), Array(4).fill('laid, joined at both ends'), said(all.lines));
  assert.equal(all.finished, true, said([all.line, all.next, all.check]));
  assert.ok(all.check!.filter((g) => g.group !== 'silo-feed').every((g) => g.power === 'yes' && !g.still && !g.off), said(all.check));

  // The same stage where no engine of the base is on the map: everything stands, the power is not seen.
  w.st.ents = w.st.ents.filter((e) => e.name !== 'steam-engine' || Math.abs(e.x - at.geyser.x) > 30);
  const dim = await w.call('');
  assert.deepEqual([dim.lines!.every((l) => l.state === 'laid, joined at both ends'), dim.finished, / 0 without power, 3 not seen/.test(dim.line!)], [true, false, true], said([dim.line, dim.check]));
  assert.match(dim.next!, /look_at a machine of chem-power near/);
});

/** Stage D as it stood after that run: plastic and rocket-fuel one tile low, two lines one tile off, no big poles to the far groups. */
const MORNING = [...rows('D', ['calcite-tap', 'structures'], at.block), ...rows('D', ['calcite-more'], at.mine), ...rows('D', ['chem-power'], at.chem), ...rows('D', ['plastic', 'rocket-fuel'], P(35.5, 92.5)), ...rows('D', ['coal-mine'], at.coal), ...rows('D', ['acid'], at.geyser2)];
const remember = (w: ReturnType<typeof world>, places: Record<string, T>) => { for (const [a, p] of Object.entries(places)) w.h.looks.memory.remember('base', keyOf(D, a), p, { tick: 1, wall: 1 }); };

test('the check of the stage as it stood that morning names the groups beside their place, the poles and the ends of the lines', async () => {
  const w = world({ ents: MORNING });
  remember(w, { chem: at.chem, coal: at.coal, geyser2: at.geyser2 });
  const coal: Line = { why: 'coal', with: 'route_belt', from: '-54.5, 56.5', to: '36.5, 76.5', end_direction: 'east' };
  assert.ok((await w.lay(coal)).ok);
  const pipe = await w.lay({ why: 'acid', with: 'route_pipe', from: '107.5, 49.5', to: '29.5, 84.5' });
  assert.ok(pipe.ok, said(pipe));
  const before = w.st.ents.length, r = await w.call('');
  assert.deepEqual([r.ok, r.finished, w.st.ents.length], [true, false, before], said(r));
  const g = (n: string) => r.check!.find((x) => x.group === n)!;
  assert.match(g('plastic').off!, /^38 of its parts stand at 35.5, 92.5, beside the place of chem at 35.5, 91.5/);
  assert.match(g('rocket-fuel').off!, /^24 of its parts stand at 35.5, 92.5/);
  assert.deepEqual([g('chem-power').stands, g('chem-power').off, g('chem-power').power], ['58 of 58', undefined, 'yes']);
  assert.match(g('coal-mine').power!, /^no: its medium-electric-pole at .* is not in the network of the big-electric-pole at/);
  assert.match(g('coal-mine').still![0]!, /^8 electric-mining-drill at -67.5, 54.5 and .* and more: no_power$/);
  assert.match(g('acid').power!, /^no: /);
  assert.equal(line(r, 'coal').state, 'laid, but it ends at 36.5, 76.5 and joins nothing there: its end is 36.5, 75.5');
  assert.match(line(r, 'sulfuric').state!, /^laid, but it ends at (29.5, 84.5|28.5, 83.5) and joins nothing there: its end is 29.5, 83.5$/); // both lie beside the end
  assert.match(r.next!, /take up plastic at 35.5, 92.5 and build it again at 35.5, 91.5/);
  assert.match(r.next!, /mine the last belt at 36.5, 76.5, then route_belt from there to 36.5, 75.5, undergrounds true, join true, end_direction east/);
  assert.match(r.next!, /route_pipe from 107.5, 49.5 to 29.5, 83.5 again: it goes on from the open end/);
});

test('a mended line: what the check says to do joins it', async () => {
  const w = world({ ents: [...rows('D', ['chem-power', 'plastic', 'rocket-fuel'], at.chem), ...rows('D', ['coal-mine'], at.coal), ...rows('D', ['acid'], at.geyser2)] });
  remember(w, { chem: at.chem, coal: at.coal, geyser2: at.geyser2 });
  assert.ok((await w.lay({ why: 'coal', with: 'route_belt', from: '-54.5, 56.5', to: '36.5, 76.5', end_direction: 'east' })).ok);
  assert.ok((await w.lay({ why: 'acid', with: 'route_pipe', from: '107.5, 49.5', to: '29.5, 84.5' })).ok);
  await w.h.mine({ name: 'transport-belt', position: P(36.5, 76.5) });
  const belt = await w.lay({ why: 'coal', with: 'route_belt', from: '36.5, 76.5', to: '36.5, 75.5', end_direction: 'east' });
  assert.ok(belt.ok, said(belt));
  const pipe = await w.lay({ why: 'acid', with: 'route_pipe', from: '107.5, 49.5', to: '29.5, 83.5' });
  assert.ok(pipe.ok, said(pipe));
  const r = await w.call('');
  assert.deepEqual([line(r, 'coal').state, line(r, 'sulfuric').state], Array(2).fill('laid, joined at both ends'), said(r.lines));
});

test('no big poles in the bag, or a dry run: not finished, with the two nearest poles and the places between, ready for build_plan', async () => {
  for (const [bag, dryRun, next] of [[0, false, /^get \d big-electric-pole, then the same call again/], [30, true, /^the same call with dry_run false: it builds the \d big-electric-pole/]] as const) {
    const w = world({ ents: rows('D', ['coal-mine'], at.coal), bag: { [BIG_POLE]: bag } }), r = await w.call('coal-mine', at.coal, { dryRun });
    assert.deepEqual([r.ok, r.finished, r.stands], [true, false, '23 of 23'], said(r));
    assert.match(r.next!, next);
    const p = r.power as { from: string; to: string; poles: { name: string; x: number; y: number }[] };
    assert.match(p.from, /^big-electric-pole at /);
    assert.match(p.to, /^medium-electric-pole at -\d/);
    assert.equal(r.missing?.[BIG_POLE], bag ? undefined : p.poles.length);
    const { buildPlan } = await import('../../src/routines/build-plan.ts');
    w.st.bag[BIG_POLE] = 30;
    assert.ok((await buildPlan(w.h, { entities: p.poles as any, maxSeconds: 1000 })).ok);
    assert.ok(w.powered('electric-mining-drill', at.coal));
    assert.equal((await w.call('coal-mine', at.coal)).finished, true);
  }
});

test('places for big poles keep off lava and the ground of groups still to be built, each within reach of the next', async () => {
  const lava = (t: T) => t.x > -10 && t.x < 12, w = world({ ents: rows('D', ['coal-mine'], at.coal), lava });
  remember(w, { chem: at.chem });
  const r = await w.call('coal-mine', at.coal, { dryRun: true }), poles = (r.power as { poles: T[] }).poles, ground = rows('D', ['chem-power', 'plastic', 'rocket-fuel'], at.chem);
  assert.ok(poles.length >= 3, said(r));
  poles.forEach((p, i) => {
    for (const t of [P(p.x - 1, p.y - 1), P(p.x, p.y - 1), P(p.x - 1, p.y), P(p.x, p.y)]) assert.ok(!lava(t) && !ground.some((e) => covers(e, t)), `${t.x},${t.y}`);
    if (i) assert.ok(Math.hypot(p.x - poles[i - 1]!.x, p.y - poles[i - 1]!.y) <= 28);
  });
  assert.equal(await polesBetween([{ name: BIG_POLE, x: 0, y: 0, wire: 32 }], [{ name: BIG_POLE, x: 90, y: 0, wire: 32 }], { left_top: P(-5, -5), right_bottom: P(95, 5) }, (t) => (t.x > 20 && t.x < 60 ? Infinity : 0)), undefined);
});

test('a second geyser and a place far off are places of their own; six tiles are still the same place, seven are not', async () => {
  const w = world({ ents: rows('D', ['chem-power'], at.chem) });
  remember(w, { chem: at.chem });
  assert.deepEqual((await w.call('plastic', P(41.5, 91.5), { dryRun: true })).at, at.chem);
  const far = await w.call('plastic', P(42.5, 91.5), { dryRun: true });
  assert.deepEqual(far.at, P(42.5, 91.5));
  assert.match(far.notes!.join(), /the chem had its place at 35.5, 91.5/);
  // Another agent, that remembers nothing: what stands says it.
  const other = world({ ents: rows('D', ['chem-power'], at.chem) });
  assert.deepEqual((await other.call('plastic', P(35.5, 92.5), { dryRun: true })).at, at.chem);
  const wells = world({ ents: rows('D', ['acid'], P(103.5, 51.5)) });
  remember(wells, { geyser2: P(103.5, 51.5) });
  assert.deepEqual((await wells.call('acid', at.geyser2, { dryRun: true })).at, at.geyser2);
});

/** All of stage D where it belongs, without its lines. */
const FINISHED = [...rows('D', ['calcite-tap', 'structures'], at.block), ...rows('D', ['calcite-more'], at.mine), ...rows('D', ['chem-power', 'plastic', 'rocket-fuel'], at.chem), ...rows('D', ['coal-mine'], at.coal), ...rows('D', ['acid'], at.geyser2)];

test('a place remembered a tile off: the check goes by what stands, and the call with x 0, y 0 builds nothing and mends the memory', async () => {
  const w = world({ ents: FINISHED }), low = P(35.5, 92.5), kept = () => w.h.looks.memory.recall('base', keyOf(D, 'chem'), { tick: 0, wall: 0 }).value, before = w.st.ents.length;
  remember(w, { chem: low, coal: at.coal, geyser2: at.geyser2 });
  const r = await w.call('');
  assert.deepEqual(r.check!.filter((g) => g.off).map((g) => g.group), [], said(r.check));
  assert.ok(!/take up/.test(r.next!), r.next);
  assert.deepEqual(r.check!.filter((g) => /chem-power|plastic|rocket/.test(g.group)).map((g) => [g.at, g.stands]), [['35.5, 91.5', '58 of 58'], ['35.5, 91.5', '38 of 38'], ['35.5, 91.5', '24 of 24']]);
  assert.deepEqual([line(r, 'coal').to, line(r, 'calcite').to, line(r, 'sulfuric').to, line(r, 'plastic').from], ['36.5, 75.5', '40.5, 75.5', '29.5, 83.5', '32.5, 103.5']);
  assert.deepEqual(r.notes, ['the chem was remembered at 35.5, 92.5, but its groups stand at 35.5, 91.5: all here is for 35.5, 91.5']);
  assert.deepEqual(kept(), low); // a look changes nothing

  // Another group with a line to that anchor gives the right end too.
  const s = await w.call('structures', undefined, { dryRun: true });
  assert.deepEqual([line(s, 'calcite').to, kept()], ['40.5, 75.5', low], said(s));
  const p = await w.call('plastic');
  assert.deepEqual([p.finished, p.stands, p.placed, p.at, w.st.ents.length, kept()], [true, '38 of 38', undefined, at.chem, before, at.chem], said(p));
  assert.match(p.notes![0]!, /^the chem was remembered at 35.5, 92.5, but its groups stand at 35.5, 91.5/);
  // Also when nothing of the group itself stands or can be built yet.
  const poor = world({ ents: rows('D', ['chem-power', 'plastic'], at.chem) });
  for (const n of Object.keys(poor.st.bag)) poor.st.bag[n] = 0;
  remember(poor, { chem: low });
  const f = await poor.call('rocket-fuel');
  assert.deepEqual([f.at, f.stands, poor.h.looks.memory.recall('base', keyOf(D, 'chem'), { tick: 0, wall: 0 }).value], [at.chem, '0 of 24', at.chem], said(f));
});

test('an old place a tile off is not called a place apart; one farther off is', async () => {
  const w = world({ ents: rows('D', ['chem-power'], at.chem) });
  remember(w, { chem: P(35.5, 92.5) });
  const near = await w.call('plastic', at.chem, { dryRun: true }), far = await w.call('plastic', P(43.5, 92.5), { dryRun: true });
  assert.deepEqual([near.at, near.notes![0]], [at.chem, 'the chem was remembered at 35.5, 92.5, a few tiles off: all here is for 35.5, 91.5']);
  assert.match(far.notes![0]!, /this is for 43.5, 92.5, apart from the groups there$/);
});

test('one pole left at the old place says nothing: the place given is taken and the pole is named', async () => {
  const pole = rows('D', ['coal-mine'], at.coal).find((e) => e.name === 'medium-electric-pole')!, w = world({ ents: [pole] }), to = P(at.coal.x + 4, at.coal.y);
  remember(w, { coal: at.coal });
  const r = await w.call('coal-mine', to, { dryRun: true });
  assert.deepEqual([r.at, r.stands], [to, '0 of 23'], said(r));
  assert.equal(r.notes![0], `the coal had its place at -67.5, 54.5, but only 1 of its parts are left there: medium-electric-pole at ${pole.x}, ${pole.y}. This is for -63.5, 54.5; pick them up when nothing needs them`);
});

test('a group of two parts says where it stands when both are there', async () => {
  const w = world({ ents: rows('D', ['acid'], at.geyser2) });
  const r = await w.call('acid', P(107.5, 51.5), { dryRun: true });
  assert.deepEqual([r.at, r.stands], [at.geyser2, '2 of 2'], said(r));
});

test('machines out of sight: the check says so, not that they work', async () => {
  const w = world({ ents: FINISHED, dark: (t) => t.x < 0 });
  remember(w, { chem: at.chem, coal: at.coal, geyser2: at.geyser2 });
  const r = await w.call(''), g = (n: string) => r.check!.find((x) => x.group === n)!;
  assert.deepEqual([g('coal-mine').not_in_sight, g('coal-mine').still, g('chem-power').not_in_sight], ['8 machines: whether they work is not known', undefined, undefined], said(r.check));
  assert.match(r.line!, /, those of 1 groups are not in sight$/);
});

test('power that was not seen: the group is not finished, and what to look at is named; its own engines do not count', async () => {
  const w = world({ bare: true, ents: rows('D', ['chem-power', 'plastic'], at.chem) });
  remember(w, { chem: at.chem });
  for (const [group, dryRun] of [['plastic', true], ['plastic', false], ['chem-power', false]] as const) {
    const r = await w.call(group, undefined, { dryRun });
    assert.deepEqual([r.ok, r.finished, r.power], [true, false, 'not seen: no steam engine of the base was on the map looked at'], said(r));
    assert.match(r.next!, new RegExp(`look_at a machine of ${group} near .*: when it has power that is well, else fix_power there$`));
  }
});

test('the check of the finished groups of stage D is short, without the list and the rules of the places', async () => {
  for (const idle of [false, true]) { // also when every machine waits, no line is laid and two groups have no power
    const w = world({ ents: FINISHED, idle });
    remember(w, { chem: at.chem, coal: at.coal, geyser2: at.geyser2 });
    const r = await w.call('');
    assert.deepEqual([r.ok, r.stages, r.notes, !!r.check!.find((g) => g.group === 'plastic')!.still], [true, undefined, undefined, idle]);
    assert.match(r.next!, /; then lay the open lines as lines says, undergrounds true for the belts: coal, calcite, sulfuric acid, plastic$/);
    assert.ok(JSON.stringify(r).length < 3000, String(JSON.stringify(r).length));
  }
});

test('big poles keep off the ends of lines, closed areas and the ground of groups to be built, there where they would stand else', async () => {
  const plan = async (more: Partial<BaseOptions> = {}, places: Record<string, T> = {}, lava?: (t: T) => boolean) => {
    const w = world({ ents: rows('D', ['coal-mine'], at.coal), ...(lava ? { lava } : {}) });
    remember(w, places);
    return (await w.call('coal-mine', at.coal, { dryRun: true, ...more })).power as { poles: T[] };
  };
  const spot = (await plan()).poles[1]!, off = (p: T) => Math.max(Math.abs(p.x - spot.x), Math.abs(p.y - spot.y));
  const base = structuredClone(D);
  base.stages.find((s) => s.id === 'D')!.runs!.find((r) => r.why === 'coal')!.from = `coal ${spot.x + 0.5 - at.coal.x},${spot.y + 0.5 - at.coal.y}`;
  // A band of lava round the end of the line, too wide for one wire, with one place for a pole in it, so many free tiles east of the end.
  const pad = (free: number) => (t: T) => Math.abs(t.x - spot.x) < 17 && !(t.x > spot.x + free && t.x <= spot.x + free + 2 && Math.abs(t.y - spot.y - 0.5) < 1);
  assert.ok((await plan({ base }, {}, pad(3))).poles.some((p) => p.x === spot.x + 5));
  assert.equal((await plan({ base }, {}, pad(2))).poles, undefined);
  assert.ok((await plan({}, {}, pad(2))).poles.some((p) => p.x === spot.x + 4)); // no end there
  const shut = { left_top: P(spot.x - 6, spot.y - 6), right_bottom: P(spot.x + 6, spot.y + 6) };
  for (const p of (await plan({ closed: async () => [shut] })).poles) assert.ok(off(p) >= 7, `${p.x}, ${p.y}`);
  const mine = D.stages.find((s) => s.id === 'F')!.groups.find((g) => g.anchor === 'tungsten')!, drill = mine.rows.find((r) => /drill/.test(r.name))!, tungsten = P(spot.x + 0.5 - drill.x, spot.y + 0.5 - drill.y);
  const ground = rows('F', [mine.name], tungsten);
  assert.ok(ground.some((e) => covers(e, spot)));
  for (const p of (await plan({}, { tungsten })).poles) for (const t of [P(p.x - 1, p.y - 1), P(p.x, p.y - 1), P(p.x - 1, p.y), P(p.x, p.y)]) assert.ok(!ground.some((e) => covers(e, t)), `${t.x}, ${t.y}`);
});

test('a claim on the way of the big poles refuses them: none is built and its owner is asked', async () => {
  const w = world({ ents: rows('D', ['coal-mine'], at.coal) }), before = w.st.ents.length;
  const r = await w.call('coal-mine', at.coal, { claimed: async (parts) => (parts.some((p) => p.name === BIG_POLE) ? { owner: 'ruda', reason: 'claimed by ruda for "copper line"' } : undefined) });
  assert.deepEqual([r.finished, r.owner, w.st.ents.length], [false, 'ruda', before], said(r));
  assert.match(r.problems![0]!, /big poles refused: claimed by ruda/);
  assert.match(r.next!, /^ask ruda on the board/);
});

test('a wide search for big poles lets the rest of the process go on, and ends when it is stopped', async () => {
  const box = { left_top: P(0, 0), right_bottom: P(420, 420) }, a = [{ name: BIG_POLE, x: 5, y: 5, wire: 32 }], b = [{ name: BIG_POLE, x: 415, y: 415, wire: 32 }];
  let longest = 0, turns = 0, last = process.cpuUsage(), over = false; // of its own work: the load of the machine does not count
  const watch = (async () => { while (!over) { await turn(); const now = process.cpuUsage(last); longest = Math.max(longest, (now.user + now.system) / 1000); turns++; last = process.cpuUsage(); } })();
  const way = await polesBetween(a, b, box, () => 0).finally(() => { over = true; });
  await watch;
  assert.ok(way && way.length >= 20 && longest < 200 && turns > 20, `${longest} ms, ${turns} turns`);
  let n = 0;
  await assert.rejects(polesBetween(a, b, box, () => 0, async () => { if (++n === 3) throw new Error('stop'); }), /stop/);
});

test('a belt line is followed through an underground pair and a splitter, and not head on', () => {
  const b = (x: number, dir = 4, name = 'transport-belt', y = 0.5) => ({ name, x: x + 0.5, y, dir });
  const l = [b(0), b(1, 4, 'underground-belt'), b(5, 4, 'underground-belt'), b(6, 4, 'splitter', 1), b(7), b(8, 12)];
  assert.deepEqual(followBelt(l, P(0, 0), 5).map((t) => t.x), [0, 1, 5, 6, 7]);
  assert.deepEqual(followBelt(l, P(0, 0), 3).map((t) => t.x), [0, 1]);
  assert.deepEqual(followBelt(l, P(3, 3), 5), []);
});

// ---------- stage G, the plastic block: cells of the same rows, each at an anchor of its own ----------

const cell = { one: P(0.5, 0.5), two: P(0.5, 18.5), three: P(0.5, 36.5) }, CELLS = { oil: 6, plants: 15 };
const cells = (...a: T[]) => a.flatMap((p) => rows('G', ['plastic-cell-1'], p));
const G = { stage: 'G' }, STOCK = { 'oil-refinery': CELLS.oil, 'chemical-plant': CELLS.plants, substation: 3, 'long-handed-inserter': 9, pipe: 400 };

test('three cells one below the other: found, built and joined at places of their own, without a line between them', async () => {
  const w = world({ bag: STOCK, ents: rows('D', ['chem-power', 'plastic'], at.chem) });
  remember(w, { chem: at.chem });
  const early = await w.call('plastic-cell-2', undefined, { ...G, find: true });
  assert.deepEqual([early.ok, early.reason], [false, 'plastic-cell-2 goes on from the cell-1, which has no place yet']);
  const first = await w.call('plastic-cell-1', cell.one, G);
  assert.deepEqual([first.finished, first.at, first.lines!.length], [true, cell.one, 4], said(first)); // nothing yet of cells that are not wanted
  for (const [group, to] of [['plastic-cell-2', cell.two], ['plastic-cell-3', cell.three]] as const) {
    const f = await w.call(group, undefined, { ...G, find: true });
    assert.deepEqual({ x: f.places![0]!.x, y: f.places![0]!.y }, to, said(f));
    assert.match(f.places![0]!.why, /^it meets the cell-[12] there: belts, pipes and power join without a line/);
    const r = await w.call(group, to, G);
    assert.deepEqual([r.finished, r.at, r.stands], [true, to, first.stands], said(r));
  }
  const s = await w.call('', undefined, G), g = (n: string) => s.check!.find((x) => x.group === n)!;
  assert.deepEqual(['plastic-cell-1', 'plastic-cell-2', 'plastic-cell-3'].map((n) => [g(n).at, g(n).stands, g(n).off, g(n).power]), [cell.one, cell.two, cell.three].map((p) => [`${p.x}, ${p.y}`, first.stands, undefined, 'yes']), said(s));
  for (const n of [2, 3]) for (const what of ['coal on', 'calcite on', 'plastic of']) assert.equal((line(s, `${what}${what === 'plastic of' ? '' : ' to'} cell ${n}`) as { state?: string }).state, 'laid, joined at both ends', said(s.lines));
  const d = await w.call('plastic', undefined, { dryRun: true });
  assert.deepEqual([d.at, d.stands], [at.chem, '38 of 38'], said(d));
});

test('a cell and the plastic of stage D are never taken for each other, with or without memory', async () => {
  const w = world({ bag: STOCK, ents: rows('D', ['chem-power', 'plastic'], at.chem) });
  const f = await w.call('plastic-cell-1', P(at.chem.x, at.chem.y), { ...G, find: true });
  assert.ok(f.places!.length && f.places!.every((p) => !/stand there already/.test(p.why)), said(f));
  const v = world({ ents: cells(cell.one) });
  remember(v, { 'cell-1': cell.one });
  const p = await v.call('plastic', cell.one, { find: true });
  assert.ok(p.places!.length && p.places!.every((q) => !/stand there already/.test(q.why)), said(p));
});

test('the third cell a tile beside its place, with two of the same rows standing: the right place is taken', async () => {
  const w = world({ bag: STOCK, ents: cells(cell.one, cell.two, cell.three).slice(0, -20) });
  remember(w, { 'cell-1': cell.one, 'cell-2': cell.two });
  const r = await w.call('plastic-cell-3', P(cell.three.x, cell.three.y + 1), { ...G, dryRun: true });
  assert.deepEqual(r.at, cell.three, said(r));
  // Nothing of it stands yet: the place given counts, though rows of the second cell fit a few tiles on.
  const v = world({ bag: STOCK, ents: cells(cell.one, cell.two) });
  remember(v, { 'cell-1': cell.one, 'cell-2': cell.two });
  assert.deepEqual((await v.call('plastic-cell-3', cell.three, { ...G, dryRun: true })).at, cell.three);
  // An acid line that fits the acid pipe of a cell six tiles higher (seen in the lab) is no cell.
  const acid = (x: number, y: number, name = 'pipe', dir = 0): Ent => ({ name, x: cell.two.x + 9 + x, y: cell.two.y - 6 + y, dir });
  const u = world({ bag: STOCK, ents: [...cells(cell.one), acid(2, 0), acid(2, 1, 'pipe-to-ground'), acid(2, 11, 'pipe-to-ground', 8), acid(2, 12)] });
  remember(u, { 'cell-1': cell.one });
  assert.deepEqual((await u.call('plastic-cell-2', cell.two, { ...G, dryRun: true })).at, cell.two);
});

test('big drills are the choice only when the bag has all six', async () => {
  for (const [n, says] of [[5, /cell-coal-1 is for the same place and the better choice now: the bag has not all big-mining-drill/], [6, undefined]] as const) {
    const r = await world({ bag: { 'big-mining-drill': n } }).call('cell-coal-big', at.coal, { ...G, dryRun: true });
    assert.equal(says ? says.test(r.notes!.join()) : !r.notes?.some((x) => /better choice/.test(x)), true, said(r));
  }
});

test('next of a cell: a part missing, a step failed with the bag holding the rest, and everything there', async () => {
  // A part missing, dry run: what to get, and that the bag's parts are built at once.
  const poor = world({ bag: { ...STOCK, 'long-handed-inserter': 0 } });
  const dry = await poor.call('plastic-cell-1', cell.one, { ...G, dryRun: true });
  assert.match(dry.next!, /^get \d+ long-handed-inserter, then the same call again with dry_run false \(it builds at once what the bag has\)$/);
  // A step fails while the bag holds the rest: the same call goes on first, then what is missing.
  const w = world({ bag: { ...STOCK, 'long-handed-inserter': 0 } }), placed = w.h.place;
  w.h.place = async (item: string, p: T, opts?: { direction?: Dir }) => (item === 'substation' ? { ok: false, reason: 'not reached' } : placed(item, p, opts));
  const stopped = await w.call('plastic-cell-1', cell.one, G);
  assert.match(stopped.next!, /^the same call again: it goes on with the building; then for the rest get \d+ long-handed-inserter$/, said(stopped));
  const again = await w.call('plastic-cell-1', cell.one, { ...G, dryRun: true });
  assert.match(again.next!, /^the same call again with dry_run false: it goes on with the building; then for the rest get /, said(again));
  // The step works now; only the missing part is left.
  w.h.place = placed;
  const rest = await w.call('plastic-cell-1', cell.one, G);
  assert.match(rest.next!, /^get \d+ long-handed-inserter, then the same call again$/, said(rest));
  // A step fails and nothing is missing.
  const f = world({ bag: STOCK }), fPlace = f.h.place;
  f.h.place = async (item: string, p: T, opts?: { direction?: Dir }) => (item === 'substation' ? { ok: false, reason: 'not reached' } : fPlace(item, p, opts));
  assert.equal((await f.call('plastic-cell-1', cell.one, G)).next, 'the same call again');
  // Everything there.
  f.h.place = fPlace;
  const done = await f.call('plastic-cell-1', cell.one, G);
  assert.deepEqual([done.finished, /^nothing by hand, .*; then the lines$/.test(done.next!)], [true, true], said(done));
});

test('a geyser holds one pumpjack: a second acid group there is refused and a free geyser is named', async () => {
  const w = world({ bag: { pumpjack: 3 } });
  remember(w, { 'cell-acid-1': at.geyser2, geyser: at.geyser });
  assert.equal((await w.call('cell-acid-1', at.geyser2, G)).finished, true);
  for (const dryRun of [true, false]) {
    const r = await w.call('cell-acid-2', at.geyser2, { ...G, dryRun });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'the geyser at 106.5, 51.5 is taken by cell 1: the pumpjack of its cell-acid-1 stands on it', said(r));
    assert.match(r.next!, /^no free geyser near it on the map/, said(r));
  }
  const f = await w.call('cell-acid-2', at.geyser2, { ...G, find: true });
  assert.ok(!f.places?.some((p) => Math.abs(p.x - at.geyser2.x) < 2 && Math.abs(p.y - at.geyser2.y) < 2), said(f));
  // With a free geyser in sight it is named with its place and yield.
  const v = world({ bag: { pumpjack: 3 }, ents: [] });
  remember(v, { 'cell-acid-1': at.geyser2 });
  v.st.ents = v.st.ents.filter((e) => e.name !== 'pumpjack');
  await v.call('cell-acid-1', at.geyser2, G);
  const r = await v.call('cell-acid-2', at.geyser2, { ...G, dryRun: true });
  assert.equal(r.next, 'the same call with x 97.5, y 34.5: a free geyser of 300 % yield', said(r));
});
