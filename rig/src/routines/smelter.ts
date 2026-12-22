// Routine build_smelter (plain code, no model): builds a smelting column that feeds itself, connected to the ends of an ore belt and
// a coal belt, and says afterwards whether ore, coal and plates move, or which link is broken.
//
// Design (drawn running east; every other direction is the same turned):
//   row 0      feed belt: ore on one lane, coal on the other. Its first tile (the head) is fed from both sides, the ore belt from
//              one and the coal belt from the other, and a side feed fills only the near lane. An empty stub belt behind the head
//              keeps it straight, so the lanes are right even while only one of the two belts has arrived.
//   row 1      input inserters, one per furnace: they take ore and coal from either lane.
//   rows 2, 3  stone furnaces, on one side of the feed belt or on both.
//   row 4      output inserters (electric).
//   row 5      plate belt. With two sides the far plate belt runs round the end of the feed belt and joins the near one on its other lane.
//   electric   (default when a pole stands near) one small pole between two furnaces powers their four inserters; at the end of
//              the plate belt enough inserters put the plates into chests.
//   burner     a burner inserter refuels only from coal it carries, never from the furnace it empties. So the output inserter stands
//              beside the furnace in row 2, where a second inserter brings it coal from the feed belt; two furnaces share the chest
//              between them (or a belt down to row 5 when the plates go to a given point: no coal comes by a chest at its end).
import type { Player } from '../player.ts';
import type { Looks } from '../looks.ts';
import { obstacles, query, type Box, type Entity, type Hovered, type Pos } from '../senses.ts';
import { dirOf, dropOf, opposite, turn, turnsFor, vec, type Dir } from '../build.ts';
import { buildPlan, MAX_ENTRIES, planSeconds, type PlanEntry, type PlanHands, type Problem, type Standing } from './build-plan.ts';

export const SMELTER = { name: 'build_smelter', version: 1 } as const;
export const MIN_FURNACES = 4;
export const MAX_FURNACES = 24;
/** One stone furnace: a plate (or a brick) every 3.2 s. */
export const PLATES_PER_SECOND = 1 / 3.2;
/** One inserter from a belt into a chest, rounded down from what the game shows for it (0.83 a second). */
const CHEST_INSERTER_PER_SECOND = 0.8;
/** Small poles: tiles between two of them (the wire reaches 7.5). */
const WIRE = 7.4;

export type InserterKind = 'electric' | 'burner';
export type Side = 'left' | 'right' | 'both';
export type SmelterSpec = {
  furnaces: number;
  /** Where the furnaces stand, seen along the feed belt. */ side: Side;
  inserter: InserterKind;
  /** The way the feed belt runs. Default east. */ runs?: Dir;
  /** The side the ore belt comes from; coal comes from the other. Default left. */ oreFrom?: 'left' | 'right';
  /** chest (default): plates end in chests. belt: the plate belt just ends, to be led on. */ output?: 'chest' | 'belt';
};
export type FurnaceSpot = { position: Pos; input: Pos; output: Pos; /** Burner: the inserter that brings coal to the output inserter. */ fuel?: Pos };
export type SmelterLayout = {
  /** Relative to the centre of the head tile: give that as the anchor of build_plan. */ entries: PlanEntry[];
  /** Items needed, by name. */ bill: Record<string, number>;
  furnaces: FurnaceSpot[];
  /** The feed belt from the head to its last tile. */ feed: Pos[];
  /** The tile beside the head whose belt must run into it with ore, and the one with coal; direction is the way that belt runs. */ oreIn: { position: Pos; direction: Dir }; coalIn: { position: Pos; direction: Dir };
  /** The last tile of the plate belt; null when chests stand between the furnaces. */ plateEnd: { position: Pos; direction: Dir } | null;
  chests: { position: Pos; inserter: Pos }[];
  /** Tiles the dead ends of the belts point at: nothing that carries items may stand there. */ keepFree: Pos[];
};

export const billOf = (entries: { name: string }[]): Record<string, number> => {
  const o: Record<string, number> = {};
  for (const e of entries) o[e.name] = (o[e.name] ?? 0) + 1;
  return o;
};

/** The column as a list for buildPlan. Pure: no game, no map. */
export function layoutSmelter(spec: SmelterSpec): SmelterLayout {
  const { furnaces: n, side, inserter } = spec;
  if (!Number.isInteger(n) || n < MIN_FURNACES || n > MAX_FURNACES) throw new Error(`furnaces must be a whole number from ${MIN_FURNACES} to ${MAX_FURNACES}, not ${n}`);
  const electric = inserter === 'electric', runs = spec.runs ?? 'east', q = turnsFor('east', runs);
  const hand = electric ? 'inserter' : 'burner-inserter';
  const toChest = (spec.output ?? 'chest') === 'chest', ownChests = toChest && !electric;
  // Drawn running east with x along the belt and y to its right, then turned.
  const spin = (x: number, y: number): Pos => { for (let k = 0; k < q; k++) [x, y] = [-y, x]; return { x: x + 0, y: y + 0 }; }; // + 0: never -0
  const facing = (d: Dir) => turn(d, q);
  const entries: PlanEntry[] = [], feed: Pos[] = [], spots: FurnaceSpot[] = [], chests: SmelterLayout['chests'] = [], keepFree: Pos[] = [];
  const put = (name: string, x: number, y: number, d?: Dir) => { const p = spin(x, y); entries.push({ name, ...p, ...(d ? { direction: facing(d) } : {}) }); return p; };
  const belt = (x: number, y: number, d: Dir) => put('transport-belt', x, y, d);

  const main = side === 'left' ? -1 : 1; // the row whose plate belt goes on; with two sides it has the odd furnace
  const rows = side === 'both' ? [{ m: 1, count: Math.ceil(n / 2) }, { m: -1, count: Math.floor(n / 2) }] : [{ m: main, count: n }];
  // Along the belt: x of each furnace's first tile, of what the two furnaces of a pair share between them, and the last tile used.
  const along = (count: number) => {
    const list: { x: number; second: boolean }[] = [], between: number[] = [];
    let last = 0;
    for (let k = 0; k < count; k++) {
      const second = k % 2 === 1, x = 1 + Math.floor(k / 2) * (electric ? 5 : 7) + (second ? (electric ? 3 : 5) : 0);
      list.push({ x, second });
      last = second ? x + 1 : x + (electric ? 2 : 3); // the first of a pair: up to the pole, or the chest, it shares with the second
      if (!second) between.push(last);
    }
    return { list, between, last };
  };
  const rowsAlong = rows.map((r) => ({ ...r, ...along(r.count) }));
  const last = Math.max(...rowsAlong.map((r) => r.last)), feedEnd = Math.max(...rowsAlong.flatMap((r) => r.list.map((f) => (electric || f.second ? f.x : f.x + 2))));

  belt(-1, 0, 'east'); // the stub
  for (let x = 0; x <= feedEnd; x++) feed.push(belt(x, 0, 'east'));
  keepFree.push(spin(feedEnd + 1, 0));
  for (const r of rowsAlong) {
    const back: Dir = r.m > 0 ? 'north' : 'south'; // an inserter's direction is the side it picks up from
    for (const f of r.list) {
      // the furnace covers x..x+1 and rows 2..3; its centre is the corner between them
      const position = put('stone-furnace', f.x + 0.5, r.m * 2.5), input = put(hand, f.x, r.m, back);
      if (electric) { spots.push({ position, input, output: put(hand, f.x, r.m * 4, back) }); continue; }
      const beside = f.second ? f.x - 1 : f.x + 2;
      spots.push({ position, input, output: put(hand, beside, r.m * 2, f.second ? 'east' : 'west'), fuel: put(hand, beside, r.m, back) });
    }
    for (const x of r.between) {
      if (electric) put('small-electric-pole', x, r.m * 2);
      else if (ownChests) chests.push({ position: put('wooden-chest', x, r.m * 2), inserter: spin(x - 1, r.m * 2) });
      else for (let y = 2; y < 5; y++) belt(x, r.m * y, opposite(back));
    }
  }

  let plateEnd: SmelterLayout['plateEnd'] = null;
  if (!ownChests) {
    const m = rowsAlong[0].m, first = electric ? rowsAlong[0].list[0].x : rowsAlong[0].between[0];
    let end = last + (side === 'both' ? 1 : 0); // the last tile of the plate belt; with two sides its corner is where the other belt joins
    const bank = end + 1;
    let placed = 0;
    const wanted = toChest ? Math.ceil((n * PLATES_PER_SECOND) / CHEST_INSERTER_PER_SECOND) : 0;
    for (let c = bank; placed < wanted; c++) {
      const pole = (c - bank) % 5 === 2; // one pole powers the inserters two tiles either way
      for (const s of [-1, 1]) { // the side toward the feed belt first
        if (s === -1 && pole) { put('small-electric-pole', c, m * 4); continue; }
        if (placed >= wanted) continue;
        const inserter = put(hand, c, m * (5 + s), m * s > 0 ? 'north' : 'south');
        chests.push({ position: put('wooden-chest', c, m * (5 + 2 * s)), inserter });
        placed++; end = c;
      }
    }
    if (wanted && (end - bank) % 5 < 2) put('small-electric-pole', bank + 5 * Math.floor((end - bank) / 5) + 2, m * 4); // a short last group ends before its pole
    for (let x = first; x <= end; x++) belt(x, m * 5, 'east');
    if (side === 'both') {
      for (let x = first; x <= last; x++) belt(x, -5, 'east');
      for (let y = -5; y < 5; y++) belt(last + 1, y, 'south');
    }
    plateEnd = { position: spin(end, m * 5), direction: runs };
    keepFree.push(spin(end + 1, m * 5));
  }
  const ore = (spec.oreFrom ?? 'left') === 'left' ? -1 : 1;
  const into = (y: number) => ({ position: spin(0, y), direction: facing(y < 0 ? 'south' : 'north') });
  return { entries, bill: billOf(entries), furnaces: spots, feed, oreIn: into(ore), coalIn: into(-ore), plateEnd, chests, keepFree };
}

// ---------- where it goes ----------

export type BeltEnd = { position: Pos; direction: Dir };
const tile = (p: Pos): Pos => ({ x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + 0.5 });
const step = (p: Pos, d: Dir, n = 1): Pos => ({ x: p.x + n * vec(d).x, y: p.y + n * vec(d).y });
const key = (p: Pos) => `${Math.floor(p.x)},${Math.floor(p.y)}`;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const at = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
const plus = (a: Pos, b: Pos): Pos => ({ x: a.x + b.x, y: a.y + b.y });
const tilesOf = (e: { name: string; x: number; y: number }): Pos[] => (e.name === 'stone-furnace' ? [-0.5, 0.5].flatMap((dx) => [-0.5, 0.5].map((dy) => ({ x: e.x + dx, y: e.y + dy }))) : [{ x: e.x, y: e.y }]);

/**
 * The shortest belt from the end of a standing belt to a tile, or null: the first new tile is the one that belt runs into, the last one
 * faces to.direction when it is given. free says which tiles a belt may stand on.
 */
export function routeBelt(from: BeltEnd, to: { position: Pos; direction?: Dir }, free: (p: Pos) => boolean, max = 80): PlanEntry[] | null {
  const goal = key(to.position), a = tile(from.position);
  if (key(a) === goal) return !to.direction || to.direction === from.direction ? [] : null;
  type Node = { p: Pos; d: Dir; prev: Node | null; n: number }; // d: the way items enter the tile
  const start: Node = { p: step(a, from.direction), d: from.direction, prev: null, n: 1 };
  if (!free(start.p)) return null;
  const seen = new Set([key(start.p) + start.d]);
  for (const queue = [start]; queue.length;) {
    const c = queue.shift()!;
    if (key(c.p) === goal && to.direction !== opposite(c.d)) {
      const path: Node[] = [];
      for (let k: Node | null = c; k; k = k.prev) path.unshift(k);
      if (new Set(path.map((k) => key(k.p))).size < path.length) return null; // it would cross itself
      return path.map((k, i) => ({ name: 'transport-belt', x: k.p.x, y: k.p.y, direction: path[i + 1]?.d ?? to.direction ?? k.d }));
    }
    if (c.n >= max) continue;
    for (const d of [c.d, turn(c.d, 1), turn(c.d, 3)]) { // straight on first: fewer corners at the same length
      const p = step(c.p, d);
      if (seen.has(key(p) + d) || !free(p)) continue;
      seen.add(key(p) + d);
      queue.push({ p, d, prev: c, n: c.n + 1 });
    }
  }
  return null;
}

export type Standing1 = Pick<Entity, 'name' | 'type' | 'position' | 'box' | 'direction'>;
/** What the map look showed: the entities and water inside rect, and the ore fields. */
export type Survey = { rect: Box; entities: Standing1[]; water: [number, number][]; ore: Box[] };
export type Site = {
  head: Pos; runs: Dir; side: Side; inserter: InserterKind; layout: SmelterLayout;
  /** World coordinates, in the order they are built: furnaces, the poles from the network (one by one), the rest, the head tile last. */ furnaces: PlanEntry[]; poles: PlanEntry[]; rest: PlanEntry[]; headBelt: PlanEntry;
  /** Entries that stand already. */ standing: number;
  trees: number;
};
export type SiteWish = { furnaces: number; ore: BeltEnd; coal: BeltEnd; inserter: 'auto' | InserterKind; to?: Pos; /** The ore belt is led on at least this far (a drill needs one tile of belt under its output). */ minLead?: number };
/** How far (tiles) the ore belt is led on at most to reach a place where the column fits. */
export const MAX_LEAD = 20;
/** Trees and rocks on the site at most: each takes a few seconds to clear. */
const MAX_TREES = 20;
/** With auto, a pole this near the ore belt's end means electric inserters. */
export const POLE_NEAR = 30;
const MAX_POLES = 12;
const LOOSE = new Set(['resource', 'item-entity', 'corpse', 'character-corpse', 'entity-ghost', 'tile-ghost', 'fish', 'character']);

/**
 * The places where the column can stand, best first: the feed belt runs across the ore belt, at its end or up to MAX_LEAD tiles on, with
 * furnaces on one side or both. Pure. A place where part of this very column already stands comes first, so a second call goes on there.
 */
export function findSites(w: Survey, o: SiteWish, limit = 5): { sites: Site[]; why: string } {
  const ground = new Map<string, Standing1>(), water = new Set(w.water.map(([x, y]) => `${Math.floor(x)},${Math.floor(y)}`));
  for (const e of w.entities) if (!LOOSE.has(e.type)) for (let x = Math.floor(e.box.left_top.x + 0.05); x < e.box.right_bottom.x - 0.05; x++) for (let y = Math.floor(e.box.left_top.y + 0.05); y < e.box.right_bottom.y - 0.05; y++) ground.set(`${x},${y}`, e);
  const natural = (e: Standing1) => e.type === 'tree' || e.type === 'simple-entity';
  const open = (p: Pos) => p.x > w.rect.left_top.x && p.y > w.rect.left_top.y && p.x < w.rect.right_bottom.x && p.y < w.rect.right_bottom.y && !water.has(key(p));
  const same = (e: PlanEntry, s: Standing1) => s.name === e.name && dist(s.position, e) < 0.1 && (!/belt|inserter/.test(e.name) || dirOf(s.direction) === e.direction);
  const poles = w.entities.filter((e) => e.type === 'electric-pole');
  const ore = { position: tile(o.ore.position), direction: o.ore.direction }, coal = { position: tile(o.coal.position), direction: o.coal.direction };
  const near = poles.some((p) => dist(p.position, ore.position) <= POLE_NEAR);
  const kinds: InserterKind[] = o.inserter === 'auto' ? (near ? ['electric', 'burner'] : ['burner']) : [o.inserter];
  const no = new Map<string, number>(); // why places fall out, counted
  const out = (why: string) => { no.set(why, (no.get(why) ?? 0) + 1); return null; };

  type Draft = { score: number; furnaces: number; make: () => Site | null };
  const drafts: Draft[] = [];
  for (const inserter of kinds) for (const side of ['right', 'left', 'both'] as const) for (const across of [1, 3]) for (let lead = o.minLead ?? 0; lead <= MAX_LEAD; lead++) {
    const runs = turn(ore.direction, across), oreFrom = across === 1 ? 'right' as const : 'left' as const; // seen along runs, the side ore comes from
    const layout = layoutSmelter({ furnaces: o.furnaces, side, inserter, runs, oreFrom, output: o.to ? 'belt' : 'chest' });
    const head = step(ore.position, ore.direction, lead + 1);
    const column = layout.entries.map((e) => ({ ...e, ...plus(e, head) }));
    const leadBelts: PlanEntry[] = Array.from({ length: lead }, (_, k) => ({ name: 'transport-belt', ...step(ore.position, ore.direction, k + 1), direction: ore.direction }));
    // Going on with a column begun earlier: only then may its own parts stand on the spots.
    const begun = column.filter((e) => e.name === 'stone-furnace').filter((e) => tilesOf(e).some((t) => { const s = ground.get(key(t)); return s && same(e, s); })).length;
    const trees = new Set<Standing1>(), taken = new Set<string>();
    let standing = 0, bad: string | null = null;
    const claim = (e: PlanEntry) => {
      for (const t of tilesOf(e)) {
        taken.add(key(t));
        if (!open(t)) { bad ??= water.has(key(t)) ? 'water' : 'not on the map yet'; continue; }
        const s = ground.get(key(t));
        if (!s) continue;
        if (begun && same(e, s)) { standing += 1 / tilesOf(e).length; continue; }
        if (natural(s)) trees.add(s); else bad ??= s.name;
      }
    };
    for (const e of [...column, ...leadBelts]) { claim(e); if (bad) break; }
    if (!bad) for (const p of layout.keepFree) { const t = plus(p, head), s = ground.get(key(t)); taken.add(key(t)); if (s && !natural(s)) bad = s.name; }
    if (bad) { out(`${bad} in the way`); continue; }
    if (trees.size > MAX_TREES) { out('too many trees'); continue; }
    const onOre = w.ore.some((b) => column.some((e) => e.x > b.left_top.x && e.x < b.right_bottom.x && e.y > b.left_top.y && e.y < b.right_bottom.y));
    const two = o.furnaces > 8; // a long single row is a long walk for the plates
    const base = lead + 1.5 * trees.size + ((side === 'both') === two ? 0 : 8) + (onOre ? 10 : 0) + (inserter === kinds[0] ? 0 : 1000);
    const make = (): Site | null => {
      const free = (p: Pos) => { const s = ground.get(key(p)); return open(p) && !taken.has(key(p)) && !s; };
      // a belt of the first call may stand on the way: it is walked over when it runs the same way as the route, checked below
      const passable = (p: Pos) => { const s = ground.get(key(p)); return free(p) || (begun > 0 && open(p) && !taken.has(key(p)) && s?.name === 'transport-belt'); };
      const lay = (from: BeltEnd, to: { position: Pos; direction?: Dir }): PlanEntry[] | null => {
        for (const ok of begun ? [passable, free] : [free]) {
          const r = routeBelt(from, to, ok);
          if (r?.every((e) => { const s = ground.get(key(e)); return !s || same(e, s); })) return r;
        }
        return null;
      };
      const coalRoute = lay(coal, { position: plus(layout.coalIn.position, head), direction: layout.coalIn.direction });
      if (!coalRoute) return out('no way for the coal belt');
      for (const e of coalRoute) taken.add(key(e));
      let plateRoute: PlanEntry[] | null = [];
      if (o.to) {
        const end = layout.plateEnd!;
        for (const p of layout.keepFree) if (key(p) === key(step(end.position, end.direction))) taken.delete(key(plus(p, head))); // the plate belt goes on there
        plateRoute = lay({ position: plus(end.position, head), direction: end.direction }, { position: tile(o.to) });
        if (!plateRoute) return out('no way for the plate belt');
        for (const e of plateRoute) taken.add(key(e));
      }
      const chain: PlanEntry[] = [];
      if (inserter === 'electric') {
        const own = column.filter((e) => e.name === 'small-electric-pole');
        const net = poles.filter((p) => !own.some((e) => dist(e, p.position) < 0.1)).map((p) => tile(p.position));
        if (net.length) {
          const pairs = net.flatMap((p) => own.map((q) => ({ p, q, d: dist(p, q) }))).sort((a, b) => a.d - b.d);
          const goal: Pos = { x: pairs[0].q.x, y: pairs[0].q.y };
          for (let cur = pairs[0].p; dist(cur, goal) > WIRE;) {
            let best: Pos | null = null;
            for (let dx = -7; dx <= 7; dx++) for (let dy = -7; dy <= 7; dy++) {
              const p = { x: cur.x + dx, y: cur.y + dy };
              if (dist(p, cur) <= WIRE && free(p) && dist(p, goal) < dist(best ?? cur, goal) - 0.01) best = p;
            }
            if (!best || chain.length >= MAX_POLES) return out('no way for the poles');
            chain.push({ name: 'small-electric-pole', ...best });
            taken.add(key(best));
            cur = best;
          }
        }
      }
      const headBelt = column.find((e) => e.name === 'transport-belt' && dist(e, head) < 0.1)!;
      const belts = [...leadBelts, ...coalRoute, ...plateRoute];
      for (const e of [...coalRoute, ...plateRoute]) if (ground.has(key(e))) standing++;
      const along = (e: PlanEntry) => e.x * vec(runs).x + e.y * vec(runs).y;
      const rest = column.filter((e) => e !== headBelt && e.name !== 'stone-furnace').sort((a, b) => along(a) - along(b));
      return { head, runs, side, inserter, layout, furnaces: column.filter((e) => e.name === 'stone-furnace'), poles: chain, rest: [...rest, ...belts], headBelt, standing: Math.round(standing), trees: trees.size };
    };
    drafts.push({ score: base, furnaces: begun, make });
  }
  drafts.sort((a, b) => b.furnaces - a.furnaces || a.score - b.score);
  const sites: Site[] = [];
  for (const d of drafts.slice(0, 60)) { const s = d.make(); if (s) sites.push(s); if (sites.length >= limit) break; }
  return { sites, why: [...no].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k).join(', ') };
}

// ---------- does it run ----------

export type Lanes = { left: string[]; right: string[] };
/** The items lying on belts, lane by lane, as a player sees them on the screen. Only for tiles that are in view. */
const LANES = `local P = game.get_player(A.player)
local out = {}
for i, p in ipairs(A.list) do
  local e = P.surface.find_entities_filtered{position = p, radius = 0.3, type = 'transport-belt'}[1]
  local o = {}
  if e then for k, side in ipairs{'left', 'right'} do
    local names = {}
    for _, it in ipairs(e.get_transport_line(k).get_contents()) do names[#names + 1] = it.name end
    if #names > 0 then o[side] = names end
  end end
  out[i] = o
end
return helpers.table_to_json(out)`;
async function lanesAt(h: SmelterHands, list: Pos[]): Promise<Lanes[]> {
  const r = await query(h.bridge, LANES, { player: h.name, list });
  return list.map((_, i) => ({ left: r[i]?.left ?? [], right: r[i]?.right ?? [] }));
}
const COAL = 'coal';
const PRODUCT = /-plate$|^stone-brick$/;
const onBelt = (l: Lanes) => [...l.left, ...l.right];
const isOre = (n: string) => n !== COAL && !PRODUCT.test(n);

export type Need = 'ore' | 'coal' | 'plates';
export type Link = { what: string; position: Pos; ok: boolean };
/**
 * The first link of the chain, in the way things travel, that does not carry what is missing, as one sentence; when every belt carries it,
 * the inserter between belt and machine is the broken one, and its hover says why.
 */
export function brokenLink(need: Need, chain: Link[], hand: { position: Pos; status?: string } | null): string {
  const gap = chain.findIndex((l) => !l.ok);
  const thing = need === 'plates' ? 'plates' : need;
  if (gap === 0) return `no ${thing} at ${chain[0].what} (${at(chain[0].position)})`;
  if (gap > 0) return `${thing} stops between ${chain[gap - 1].what} (${at(chain[gap - 1].position)}) and ${chain[gap].what} (${at(chain[gap].position)})`;
  const why = hand?.status === 'no_power' ? 'has no power: check the poles that lead to it, the boiler and the steam engine' : hand?.status === 'no_fuel' ? 'has no fuel: put one coal in it' : hand?.status ? `shows ${hand.status}` : 'was not seen';
  return hand ? `${thing} is there, but the inserter at ${at(hand.position)} ${why}` : `${thing} moves slowly: look again in a minute`;
}

export type Flow = {
  /** Seen at the first and at the last furnace (ore, coal), and at the end of the plates' way. Each is true once seen. */ ore: boolean; coal: boolean; plates: boolean;
  /** The link that is broken; absent when all three move. */ broken?: string;
  first?: string; last?: string; seconds: number;
};

// ---------- the routine ----------

export type SmelterHands = PlanHands & Pick<Player, 'nearby'> & { looks: Pick<Looks, 'map' | 'setRecipe' | 'at'> };
export type SmelterOptions = SiteWish & {
  /** Only look, choose the place and count the items. */ dryRun?: boolean;
  /** Default 240. */ maxSeconds?: number;
  /** Asked between entities with nothing held down: true ends the call as ok with what stands so far. */ interrupted?: () => Promise<boolean>;
  now?: () => number;
  /** How the check waits between two looks (tests). */ sleep?: (ms: number) => Promise<unknown>;
};
export type SmelterSummary = {
  site?: { head: Pos; runs: Dir; side: Side; inserter: InserterKind; furnaces: Pos[]; chests: Pos[]; plates_end?: Pos; trees: number };
  /** Everything the column needs, standing parts included. */ bill: Record<string, number>;
  /** What the bag is short of for the parts that do not stand yet. */ missing: Record<string, number>;
  placed: Standing[]; already: number; failed: Problem[]; note?: string; flow?: Flow; seconds: number;
};
export type SmelterResult = ({ ok: true; interrupted?: 'chat'; next?: string } & SmelterSummary) | ({ ok: false; reason: string } & SmelterSummary);
export const SMELTER_SECONDS = 240;
/** Seconds the check waits for ore and coal at the first furnace, at the last one, and for plates at the end of their way. */
export const FLOW_WAITS = { first: 40, last: 60, plates: 60 } as const;
const AGAIN = 'call build_smelter again with the same arguments: it goes on where it stopped';

export async function buildSmelter(h: SmelterHands, o: SmelterOptions): Promise<SmelterResult> {
  const now = o.now ?? Date.now, sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const t0 = now(), deadline = t0 + (o.maxSeconds ?? SMELTER_SECONDS) * 1000;
  const left = () => (deadline - now()) / 1000;
  const sum: Omit<SmelterSummary, 'seconds'> = { bill: {}, missing: {}, placed: [], already: 0, failed: [] };
  const done = () => ({ ...sum, seconds: Math.round((now() - t0) / 100) / 10 });
  const fail = (reason: string): SmelterResult => ({ ok: false, reason, ...done() });
  const asked = async () => { try { return (await o.interrupted?.()) === true; } catch { return false; } };

  const run = async (): Promise<SmelterResult> => {
    if (!Number.isInteger(o.furnaces) || o.furnaces < MIN_FURNACES || o.furnaces > MAX_FURNACES) return fail(`furnaces must be a whole number from ${MIN_FURNACES} to ${MAX_FURNACES}`);
    if (!(await h.self()).reach) return fail('no character');

    // ----- 1. look at the ground on the map and choose the place -----
    const span = 12 + (o.furnaces > 8 ? Math.ceil(o.furnaces / 2) : o.furnaces) * 3.5 + MAX_LEAD / 2;
    const points = [o.ore.position, o.coal.position, ...(o.to ? [o.to] : [])];
    const area: Box = {
      left_top: { x: Math.min(o.ore.position.x - span, ...points.map((p) => p.x - 6)), y: Math.min(o.ore.position.y - span, ...points.map((p) => p.y - 6)) },
      right_bottom: { x: Math.max(o.ore.position.x + span, ...points.map((p) => p.x + 6)), y: Math.max(o.ore.position.y + span, ...points.map((p) => p.y + 6)) },
    };
    const m = await h.looks.map(area, { refresh: true });
    if (!m.ok) return fail(`could not look at the ground on the map: ${m.reason}`);
    const rect = m.value.rect, mid = { x: (area.left_top.x + area.right_bottom.x) / 2, y: (area.left_top.y + area.right_bottom.y) / 2 };
    const radius = Math.max(area.right_bottom.x - area.left_top.x, area.right_bottom.y - area.left_top.y) / 2;
    const within = (p: Pos) => p.x >= rect.left_top.x && p.x <= rect.right_bottom.x && p.y >= rect.left_top.y && p.y <= rect.right_bottom.y;
    const [all, obs] = [await h.nearby(radius * Math.SQRT2, { center: mid, limit: 5000, resources: false }), await obstacles(h.bridge, h.name, mid, radius)];
    const survey: Survey = { rect, entities: all.filter((e) => within(e.position)), water: obs.water as [number, number][], ore: m.value.patches.map((p) => p.box) };
    const notes: string[] = [], wish: SiteWish = { furnaces: o.furnaces, ore: o.ore, coal: o.coal, inserter: o.inserter, ...(o.to ? { to: o.to } : {}) };
    for (const what of ['ore', 'coal'] as const) {
      const end = o[what], s = survey.entities.find((e) => e.type === 'transport-belt' && dist(e.position, tile(end.position)) < 0.1);
      const drill = s ? undefined : survey.entities.find((e) => e.type === 'mining-drill' && dist(e.position, end.position) < 1.6);
      if (drill) { // the belt starts under its output
        const d = await dropOf(h.bridge, h.name, drill), way = dirOf(drill.direction);
        if (!d || !way) return fail(`the output of the ${drill.name} at ${at(drill.position)} could not be seen`);
        wish[what] = { position: step(tile(d.drop), opposite(way)), direction: way };
        if (what === 'ore') wish.minLead = 1;
        continue;
      }
      if (s && dirOf(s.direction) !== end.direction) return fail(`the ${what} belt at ${at(s.position)} runs ${dirOf(s.direction)}, not ${end.direction}: give the last tile of the belt and the way it runs`);
      if (!s) notes.push(`no belt stands at ${at(tile(end.position))} yet: end the ${what} belt there, running ${end.direction}`);
    }
    if (notes.length) sum.note = notes.join('; ');
    const found = findSites(survey, wish);
    if (!found.sites.length) return fail(`no place for ${o.furnaces} furnaces within ${MAX_LEAD} tiles of the end of the ore belt: ${found.why || 'nothing fits'}. Clear the ground there or end the ore belt somewhere more open`);

    // ----- 2. check the place entry by entry before anything is touched; the next one when the game says no -----
    let site: Site | null = null, why = '';
    for (const s of found.sites) {
      let bad: Problem | undefined;
      for (const part of chunks([...s.furnaces, ...s.poles, ...s.rest, s.headBelt])) {
        const r = await buildPlan(h, { entities: part, dryRun: true, now });
        if (r.failed.length) { bad = r.failed[0]; break; }
        if (!r.ok && !Object.keys(r.missing).length) return fail(r.reason); // dead, no map: not a matter of the place
      }
      if (!bad) { site = s; break; }
      why = `${bad.name} at ${at(bad.position)}: ${bad.reason}`;
      if (s.standing) break; // a column begun here is finished here or not at all
    }
    if (!site) return fail(`no place fits: ${why}`);
    const l = site.layout, abs = (p: Pos) => plus(p, site.head);
    sum.site = {
      head: site.head, runs: site.runs, side: site.side, inserter: site.inserter, furnaces: l.furnaces.map((f) => abs(f.position)), chests: l.chests.map((c) => abs(c.position)),
      ...(o.to ? { plates_end: tile(o.to) } : {}), trees: site.trees,
    };
    const parts = [...site.furnaces, ...site.poles, ...site.rest, site.headBelt];
    sum.bill = billOf(parts);
    const there = (e: PlanEntry) => survey.entities.some((s) => s.name === e.name && dist(s.position, e) < 0.1);
    const bag: Record<string, number> = {};
    for (const s of (await h.self()).inventory) bag[s.name] = (bag[s.name] ?? 0) + s.count;
    for (const [name, n] of Object.entries(billOf(parts.filter((e) => !there(e))))) if (n > (bag[name] ?? 0)) sum.missing[name] = n - (bag[name] ?? 0);
    const short = Object.entries(sum.missing).map(([k, n]) => `${n} ${k}`).join(', ');
    if (short && !o.dryRun) return fail(`not started: the bag is short of ${short}`);
    if (o.dryRun) return { ok: true, ...done() };

    // ----- 3. build: furnaces first (they mark the place for a second call), the head tile last (no ore moves before the lanes are right) -----
    const stopped = (chat: boolean): SmelterResult => ({ ok: true, ...(chat ? { interrupted: 'chat' as const } : {}), next: `${chat ? 'stopped for a chat line: answer it, then' : 'time ran out:'} ${AGAIN}`, ...done() });
    for (const part of [site.furnaces, ...site.poles.map((p) => [p]), ...chunks(site.rest), [site.headBelt]]) {
      if (await asked()) return stopped(true);
      if (left() < 5) return stopped(false);
      const r = await buildPlan(h, { entities: part, now, maxSeconds: Math.min(planSeconds(part), left()), ...(o.interrupted ? { interrupted: o.interrupted } : {}) });
      sum.placed.push(...r.placed, ...r.rotated);
      sum.already += r.already.length;
      if (!r.ok) { sum.failed = r.failed; return fail(`${r.reason}. When that is solved, ${AGAIN}`); }
      if (r.interrupted || r.next) return stopped(r.interrupted === 'chat');
    }

    // ----- 4. does it run -----
    if (left() < 20) return { ok: true, next: 'everything stands, no time left to see it run: call build_smelter again with the same arguments, it only looks', ...done() };
    const seen = await watch(site, survey, parts, wish);
    if (seen === 'chat') return { ok: true, interrupted: 'chat', next: 'everything stands. Answer the chat line, then call build_smelter again with the same arguments: it only looks whether ore, coal and plates move', ...done() };
    sum.flow = seen;
    return { ok: true, ...(seen.broken ? { next: `the column stands but does not run: ${seen.broken}` } : {}), ...done() };
  };

  /** Looks at the first and the last furnace and at the end of the plates' way, waiting for things to arrive. */
  const watch = async (site: Site, survey: Survey, parts: PlanEntry[], wish: SiteWish): Promise<Flow | 'chat'> => {
    const l = site.layout, abs = (p: Pos) => plus(p, site.head), start = now();
    const no = new Set<string>(parts.flatMap(tilesOf).map(key));
    for (const e of survey.entities) if (!LOOSE.has(e.type)) for (let x = Math.floor(e.box.left_top.x + 0.05); x < e.box.right_bottom.x - 0.05; x++) for (let y = Math.floor(e.box.left_top.y + 0.05); y < e.box.right_bottom.y - 0.05; y++) no.add(`${x},${y}`);
    for (const [x, y] of survey.water) no.add(`${Math.floor(x)},${Math.floor(y)}`);
    /** Walks to where p is well on the screen, unless it is already. */
    const goTo = async (p: Pos) => {
      const me = (await h.self()).position;
      if (Math.abs(p.x - me.x) <= 8 && Math.abs(p.y - me.y) <= 5) return;
      const spots: Pos[] = [];
      for (let dx = -7; dx <= 7; dx++) for (let dy = -4; dy <= 4; dy++) { const s = step(step(tile(p), 'east', dx), 'south', dy); if (!no.has(key(s))) spots.push(s); }
      for (const s of spots.sort((a, b) => dist(a, me) - dist(b, me)).filter((_, k) => k % 7 === 0).slice(0, 3)) if ((await h.walkTo(s, 0.6, 20000)).ok) return;
    };
    const hover = async (name: string, p: Pos): Promise<Hovered | null> => { const r = await h.looks.at({ name, position: p }, { refresh: true }); return r.ok ? r.value : null; };
    const hand = site.inserter === 'electric' ? 'inserter' : 'burner-inserter';
    const handAt = async (p: Pos) => { await goTo(p); const v = await hover(hand, p); return { position: p, ...(v?.status ? { status: v.status } : {}) }; };
    /** Asks until yes, at most this long; chat ends it. */
    const until = async (seconds: number, f: () => Promise<boolean>): Promise<boolean | 'chat'> => {
      for (const end = Math.min(now() + seconds * 1000, deadline - 10_000);;) {
        if (await f()) return true;
        if (await asked()) return 'chat';
        if (now() >= end) return false;
        await sleep(1500);
      }
    };
    const along = (p: Pos) => p.x * vec(site.runs).x + p.y * vec(site.runs).y;
    const order = [...l.furnaces].sort((a, b) => along(a.position) - along(b.position));
    const flow: Flow = { ore: false, coal: false, plates: false, seconds: 0 };
    const end = (broken?: string): Flow => ({ ...flow, ...(broken ? { broken } : {}), seconds: Math.round((now() - start) / 100) / 10 });
    const head = site.head, oreIn = abs(l.oreIn.position), coalIn = abs(l.coalIn.position);
    /** Where the ore or coal is first seen on a belt: the last tile of the given belt, or the tile under the drill's output. */
    const source = (need: 'ore' | 'coal') => { const b = wish[need], given = tile(o[need].position); return key(b.position) === key(given) && survey.entities.some((e) => e.type === 'transport-belt' && dist(e.position, given) < 0.1) ? given : step(tile(b.position), b.direction); };
    /** The way of ore or coal to a furnace: each belt is looked at from nearby. */
    const trace = async (need: 'ore' | 'coal', f: FurnaceSpot): Promise<string> => {
      const has = async (p: Pos) => { await goTo(p); return onBelt((await lanesAt(h, [p]))[0]).some(need === 'ore' ? isOre : (n) => n === COAL); };
      const chain: Link[] = [];
      for (const [what, position] of [[`the ${need} belt`, source(need)], ['the side of the feed belt', need === 'ore' ? oreIn : coalIn], ['the start of the feed belt', head], ['the feed belt at the furnace', abs(step(f.input, opposite(carries(l, f.input))))]] as [string, Pos][]) {
        chain.push({ what, position, ok: await has(position) });
        if (!chain.at(-1)!.ok) break;
      }
      return brokenLink(need, chain, chain.every((c) => c.ok) ? await handAt(abs(f.input)) : null);
    };

    for (const [which, f, wait] of [['first', order[0], FLOW_WAITS.first], ['last', order.at(-1)!, FLOW_WAITS.last]] as const) {
      const p = abs(f.position);
      await goTo(p);
      let v: Hovered | null = null, ore = false, coal = false;
      const ok = await until(wait, async () => {
        v = await hover('stone-furnace', p);
        if (v) flow[which] = v.status;
        ore ||= v?.status === 'working' || (v?.contents ?? []).some((c) => isOre(c.name));
        coal ||= v?.status === 'working' || (v?.fuel ?? []).length > 0;
        return ore && coal;
      });
      if (ok === 'chat') return 'chat';
      if (!ok) {
        if (which === 'last') { flow.ore = ore; flow.coal = coal; }
        if (!v) return end(`the ${which} furnace at ${at(p)} could not be looked at`);
        const text = await trace(ore ? 'coal' : 'ore', f);
        return end(`${which} furnace: ${text}`);
      }
    }
    flow.ore = flow.coal = true;
    // Plates: from the last furnace to the chest nearest the start of the bank, or to the end of the belt.
    const chest = l.chests[0], f = order.at(-1)!, plateEnd = o.to ? tile(o.to) : chest ? abs(chest.position) : abs(l.plateEnd!.position);
    await goTo(plateEnd);
    const arrived = await until(FLOW_WAITS.plates, async () => (chest
      ? ((await hover('wooden-chest', plateEnd))?.contents ?? []).some((c) => PRODUCT.test(c.name))
      : onBelt((await lanesAt(h, [plateEnd]))[0]).some((n) => PRODUCT.test(n))));
    if (arrived === 'chat') return 'chat';
    flow.plates = arrived;
    if (arrived) return end();
    const drop = abs(step(f.output, carries(l, f.output)));
    if (l.plateEnd) {
      const chain: Link[] = [];
      const has = async (p: Pos) => { await goTo(p); return onBelt((await lanesAt(h, [p]))[0]).some((n) => PRODUCT.test(n)); };
      for (const [what, position] of [['the plate belt behind the last furnace', drop], ['the end of the plate belt', o.to ? tile(o.to) : abs(l.plateEnd.position)]] as [string, Pos][]) chain.push({ what, position, ok: await has(position) });
      if (!chain[0].ok) return end(brokenLink('plates', [], await handAt(abs(f.output))));
      return end(brokenLink('plates', chain, chain[1].ok && chest ? await handAt(abs(chest.inserter)) : null));
    }
    return end(brokenLink('plates', [], await handAt(abs(chest.inserter))));
  };

  let r: SmelterResult;
  try { r = await run(); } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    r = fail(/no character|character is nil|nil value/i.test(m) ? 'no character' : `error: ${m}`);
  }
  try { await h.releaseAll(); } catch (e) { r = fail(`could not release the keys: ${(e as Error).message}`); }
  return r;
}

const chunks = (list: PlanEntry[]): PlanEntry[][] => Array.from({ length: Math.ceil(list.length / MAX_ENTRIES) }, (_, k) => list.slice(k * MAX_ENTRIES, (k + 1) * MAX_ENTRIES));
/** The way an inserter of the layout carries: it picks up on the other side. */
const carries = (l: SmelterLayout, p: Pos): Dir => opposite(l.entries.find((e) => e.x === p.x && e.y === p.y)!.direction!);
