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
import { Cancelled, STOP_WORDS, rest, runningSignal, stopReason, type StopReason } from '../cancel.ts';
import type { Player } from '../player.ts';
import type { Looks } from '../looks.ts';
import { query, type Box, type Entity, type Hovered, type Pos } from '../senses.ts';
import { centre, dirOf, dropOf, opposite, tileOf, turn, turnsFor, vec, type Dir } from '../build.ts';
import { viewRect } from '../looks.ts';
import { buildPlan, type PlanEntry, type Problem } from './build-plan.ts';
import { BELT, billOf, boxAround, buildParts, cellAt, copyGround, lacking, lookGround, mark, NATURAL, parts, routeBelt, said, showBox, standing, TAKEN, UNKNOWN, type Built, type Ground, type RouteHands } from './belt-route.ts';

export const SMELTER = { name: 'build_smelter', version: 3 } as const;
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
const step = (p: Pos, d: Dir, n = 1): Pos => ({ x: p.x + n * vec(d).x, y: p.y + n * vec(d).y });
const same = (a: Pos, b: Pos) => a.x === b.x && a.y === b.y;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const at = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
const plus = (a: Pos, b: Pos): Pos => ({ x: a.x + b.x, y: a.y + b.y });
/** The tiles (top left corners) a part of the column stands on. */
const tilesOf = (e: { name: string; x: number; y: number }): Pos[] => (e.name === 'stone-furnace' ? [-0.5, 0.5].flatMap((dx) => [-0.5, 0.5].map((dy) => tileOf({ x: e.x + dx, y: e.y + dy }))) : [tileOf(e)]);
const covers = (e: Pick<Entity, 'box'>, p: Pos) => p.x > e.box.left_top.x - 0.4 && p.x < e.box.right_bottom.x + 0.4 && p.y > e.box.left_top.y - 0.4 && p.y < e.box.right_bottom.y + 0.4;

/** What the map look showed: the tiles as a belt sees them, the buildings, and the ore fields. */
export type Survey = { ground: Ground; entities: Pick<Entity, 'name' | 'type' | 'position' | 'box' | 'direction'>[]; ore: Box[] };
/** World coordinates, in the order they are built: furnaces, poles (from the network on, one by one), the rest, the head tile last. */
export type Site = { head: Pos; runs: Dir; side: Side; inserter: InserterKind; layout: SmelterLayout; furnaces: PlanEntry[]; poles: PlanEntry[]; rest: PlanEntry[]; headBelt: PlanEntry; trees: number };
export type SiteWish = { furnaces: number; ore: BeltEnd; coal: BeltEnd; inserter: 'auto' | InserterKind; to?: Pos; /** The ore belt is led on at least this far (a drill needs a tile of belt under its output). */ minLead?: number };
/** How far (tiles) the ore belt is led on at most to reach a place where the column fits. */
export const MAX_LEAD = 20;
/** Tiles with a tree or rock on the site at most: each takes a few seconds to clear. */
const MAX_TREES = 20;
/** With auto, a pole this near the end of the ore belt means electric inserters. */
export const POLE_NEAR = 30;
const MAX_POLES = 12;
/** Tiles a basic underground pair passes under. */
const UNDERPASS = 4;
/** Drafts whose belts and poles are worked out; the best of them by the length of everything are kept. */
const WORKED_OUT = 12;
export const partsOf = (s: Site): PlanEntry[] => [...s.furnaces, ...s.poles, ...s.rest, s.headBelt];

/**
 * The places where the column can stand, best first: the feed belt runs across the ore belt, at its end or up to MAX_LEAD tiles on, with
 * furnaces on one side or on both; the coal belt, the plate belt and the poles must find a way. Pure.
 */
export function findSites(w: Survey, o: SiteWish, limit = 4): { sites: Site[]; why: string } {
  const ore = { position: centre(o.ore.position), direction: o.ore.direction }, coal = { position: centre(o.coal.position), direction: o.coal.direction };
  const base = copyGround(w.ground);
  // The tile in front of a belt's end counts as taken for every other belt; for the two belts that go on here it is the way.
  for (const p of [step(ore.position, ore.direction), step(coal.position, coal.direction)]) {
    const t = tileOf(p), i = (t.y - base.y) * base.w + t.x - base.x;
    if (cellAt(base, t) === TAKEN && !w.entities.some((e) => covers(e, p) && e.type !== 'character')) base.cells[i] = 0;
  }
  const poles = w.entities.filter((e) => e.type === 'electric-pole').map((e) => centre(e.position));
  const inserter: InserterKind = o.inserter !== 'auto' ? o.inserter : poles.some((p) => dist(p, ore.position) <= POLE_NEAR) ? 'electric' : 'burner';
  const no = new Map<string, number>(); // why places fall out, counted
  const out = (why: string) => { no.set(why, (no.get(why) ?? 0) + 1); return null; };

  const drafts: { score: number; make: () => (Site & { score: number }) | null }[] = [];
  for (const side of ['right', 'left', 'both'] as const) for (const across of [1, 3]) for (let lead = o.minLead ?? 0; lead <= MAX_LEAD; lead++) {
    const runs = turn(ore.direction, across), oreFrom = across === 1 ? 'right' as const : 'left' as const; // the side ore comes from, seen along runs
    const layout = layoutSmelter({ furnaces: o.furnaces, side, inserter, runs, oreFrom, output: o.to ? 'belt' : 'chest' });
    const head = step(ore.position, ore.direction, lead + 1), abs = (p: Pos) => plus(p, head);
    const column = layout.entries.map((e) => ({ ...e, ...abs(e) }));
    const leadBelts: PlanEntry[] = Array.from({ length: lead }, (_, k) => ({ name: BELT, ...step(ore.position, ore.direction, k + 1), direction: ore.direction }));
    const own = [...column, ...leadBelts].flatMap(tilesOf);
    let trees = 0, bad: string | null = null;
    for (const t of [...own, ...layout.keepFree.map((p) => tileOf(abs(p)))]) {
      const c = cellAt(base, t);
      if (c === UNKNOWN) bad = 'land that is not on the map yet';
      else if (c & TAKEN) { const e = w.entities.find((x) => covers(x, centre(t)) && x.type !== 'character' && x.type !== 'resource'); bad = `${e?.name ?? 'water or a cliff, or the end of another belt'} in the way`; } else if (c & NATURAL) trees++;
      if (bad) break;
    }
    if (bad) { out(bad); continue; }
    if (trees > MAX_TREES) { out('too many trees'); continue; }
    const onOre = w.ore.some((b) => column.some((e) => e.x > b.left_top.x && e.x < b.right_bottom.x && e.y > b.left_top.y && e.y < b.right_bottom.y));
    const score = lead + 1.5 * trees + ((side === 'both') === o.furnaces > 8 ? 0 : 8) + (onOre ? 10 : 0); // a long single row is a long way for the plates
    const make = () => {
      const g = copyGround(base);
      const take = (list: Pos[]) => { for (const t of list) mark(g, t, TAKEN); };
      take([...own, ...layout.keepFree.map((p) => tileOf(abs(p)))]);
      /** On the surface when there is a way, else with undergrounds. */
      const lay = (from: Pos, to: Pos, more: { arrive: Dir; endDirection?: Dir }): PlanEntry[] | null => {
        for (const underground of [0, UNDERPASS]) { const r = routeBelt(from, to, g, { ...more, underground }); if (r.ok) { take(r.entities.map(tileOf)); return r.entities; } }
        return null;
      };
      const coalTo = abs(layout.coalIn.position), joined = same(coal.position, coalTo) && coal.direction === layout.coalIn.direction;
      const coalBelts = joined ? [] : lay(step(coal.position, coal.direction), coalTo, { arrive: coal.direction, endDirection: layout.coalIn.direction });
      if (!coalBelts) return out('no way for the coal belt');
      let plateBelts: PlanEntry[] | null = [];
      if (o.to) {
        const end = layout.plateEnd!, from = step(abs(end.position), end.direction), t = tileOf(from);
        g.cells[(t.y - g.y) * g.w + t.x - g.x] = 0; // the plate belt goes on there
        plateBelts = lay(from, centre(o.to), { arrive: end.direction });
        if (!plateBelts) return out('no way for the plate belt');
      }
      const chain: PlanEntry[] = [];
      if (inserter === 'electric' && poles.length) {
        const own2 = column.filter((e) => e.name === 'small-electric-pole');
        const [first] = poles.flatMap((p) => own2.map((q) => ({ p, q: { x: q.x, y: q.y }, d: dist(p, q) }))).sort((x, y) => x.d - y.d);
        for (let cur = first.p; dist(cur, first.q) > WIRE;) {
          let best: Pos | null = null;
          for (let dx = -7; dx <= 7; dx++) for (let dy = -7; dy <= 7; dy++) {
            const p = { x: cur.x + dx, y: cur.y + dy };
            if (dist(p, cur) <= WIRE && cellAt(g, tileOf(p)) === 0 && dist(p, first.q) < dist(best ?? cur, first.q) - 0.01) best = p;
          }
          if (!best || chain.length >= MAX_POLES) return out('no way for the poles');
          chain.push({ name: 'small-electric-pole', ...best });
          take([tileOf(best)]);
          cur = best;
        }
      }
      const headBelt = column.find((e) => same(e, head))!, along = (e: PlanEntry) => e.x * vec(runs).x + e.y * vec(runs).y;
      const rest = column.filter((e) => e !== headBelt && e.name !== 'stone-furnace').sort((x, y) => along(x) - along(y));
      return { head, runs, side, inserter, layout, furnaces: column.filter((e) => e.name === 'stone-furnace'), poles: chain, rest: [...rest, ...leadBelts, ...coalBelts, ...plateBelts], headBelt, trees,
        score: score + 0.5 * (coalBelts.length + plateBelts.length) + chain.length };
    };
    drafts.push({ score, make });
  }
  const sites: (Site & { score: number })[] = [];
  for (const d of drafts.sort((a, b) => a.score - b.score)) { const s = d.make(); if (s) sites.push(s); if (sites.length >= WORKED_OUT) break; }
  return { sites: sites.sort((a, b) => a.score - b.score).slice(0, limit).map(({ score: _, ...s }) => s), why: [...no].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k).join(', ') };
}

// ---------- the belts that lead to it ----------

export type Belt = Survey['entities'][number];
const BELTS = ['transport-belt', 'underground-belt'];
/** What a belt tile runs into: a belt ahead that does not face it, or the other end of an underground pair. */
export function nextBelt(entities: Belt[], b: Belt): Belt | undefined {
  const d = dirOf(b.direction);
  if (!d) return undefined;
  for (let n = 1; n <= (b.type === 'underground-belt' ? UNDERPASS + 1 : 1); n++) {
    const p = step(b.position, d, n), e = entities.find((x) => BELTS.includes(x.type) && dist(x.position, p) < 0.1);
    if (e && (n === 1 || (e.type === 'underground-belt' && e.direction === b.direction))) return dirOf(e.direction) === opposite(d) ? undefined : e;
  }
  return undefined;
}
export function endOf(entities: Belt[], from: Belt): Belt {
  const seen = new Set<Belt>();
  let b = from;
  for (let next = nextBelt(entities, b); next && !seen.has(next); next = nextBelt(entities, b)) { seen.add(b); b = next; }
  return b;
}
/** The belt tile at end and those that lead into it, nearest first. */
function upstream(entities: Belt[], end: Pos): Pos[] {
  const out = entities.filter((e) => e.type === 'transport-belt' && dist(e.position, end) < 0.1);
  for (let k = 0; k < out.length && out.length < 40; k++) out.push(...entities.filter((e) => BELTS.includes(e.type) && !out.includes(e) && nextBelt(entities, e) === out[k]));
  return out.filter((e) => e.type === 'transport-belt').map((e) => e.position);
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
export async function lanesAt(h: Pick<SmelterHands, 'bridge' | 'name'>, list: Pos[]): Promise<Lanes[]> {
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
  /** Seen at the first and at the last furnace (ore, coal; when one of the two lacks something, what that one has), and at the end of the plates' way. True once seen: it says things arrived, not that they keep coming. */ ore: boolean; coal: boolean; plates: boolean;
  /** The link that is broken; absent when all three move. */ broken?: string;
  first?: string; last?: string; seconds: number;
};

// ---------- the routine ----------

export type SmelterHands = RouteHands & Pick<Player, 'nearby' | 'view'> & { looks: Pick<Looks, 'at'> };
export type SmelterOptions = Omit<SiteWish, 'minLead'> & {
  /** Only look, choose the place and count the items. */ dryRun?: boolean;
  /** Default SMELTER_SECONDS. */ maxSeconds?: number;
  /** Aborted (rig/src/cancel.ts): the call ends within a moment as ok with what stands so far and interrupted: the reason. Default: the signal of the call it runs in. */ signal?: AbortSignal;
  now?: () => number;
  /** How the check waits between two looks (tests). */ sleep?: (ms: number) => Promise<unknown>;
};
export type SmelterSummary = {
  site?: { head: Pos; runs: Dir; side: Side; inserter: InserterKind; furnaces: Pos[]; chests: Pos[]; trees: number };
  /** Everything the column needs, standing parts included. */ bill: Record<string, number>;
  /** What the bag is short of for the parts that do not stand yet. */ missing: Record<string, number>;
  /** Counts by name. */ placed: Record<string, number>; already: number; failed: Problem[];
  /** Parts that stand for sure: the steps that were finished. */ built: PlanEntry[];
  note?: string; flow?: Flow; seconds: number;
};
export type SmelterResult = ({ ok: true; interrupted?: StopReason; next?: string } & SmelterSummary) | ({ ok: false; reason: string } & SmelterSummary);
export const SMELTER_SECONDS = 240;
/** Seconds the check waits at most for ore and coal at the first furnace, at the last one, and for plates at the end of their way. */
export const FLOW_WAITS = { first: 40, last: 60, plates: 60 } as const;
const AGAIN = 'call build_smelter again with the same arguments: it goes on where it stopped';
type Kept = { site: Site; wish: SiteWish };

export async function buildSmelter(h: SmelterHands, o: SmelterOptions): Promise<SmelterResult> {
  const now = o.now ?? Date.now, sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const t0 = now(), deadline = t0 + (o.maxSeconds ?? SMELTER_SECONDS) * 1000;
  const b: Built = { placed: {}, already: 0, turned: 0, failed: [], cleared: {}, stop: null };
  const sum: Omit<SmelterSummary, 'seconds' | 'placed' | 'already' | 'failed'> = { bill: {}, missing: {}, built: [] };
  const done = (): SmelterSummary => ({ ...sum, placed: b.placed, already: b.already, failed: b.failed, seconds: Math.round((now() - t0) / 100) / 10 });
  const signal = o.signal ?? runningSignal();
  let standsAll = false;
  const stopped = (why: StopReason): SmelterResult => ({
    ok: true, interrupted: why, ...done(),
    next: `${standsAll ? 'everything stands. ' : ''}${why === 'chat' ? 'Stopped for a chat line: answer it, then' : `Stopped (${STOP_WORDS[why]}):`} ${standsAll ? 'call build_smelter again with the same arguments: it only looks whether ore, coal and plates move' : AGAIN}`,
  });
  // A look or a click that ran into a stop is no failure of its own.
  const fail = (reason: string): SmelterResult => (signal?.aborted ? stopped(stopReason(signal)!) : { ok: false, reason, ...done() });

  /** Walks near the end of a source belt and looks at what lies on the part of it that is on the screen. */
  const wrongLoad = async (entities: Survey['entities'], what: 'ore' | 'coal', end: Pos): Promise<string | null> => {
    const tiles = upstream(entities, centre(end));
    if (!tiles.length) return null;
    const me = (await h.self()).position, p = tiles[0];
    if (Math.abs(p.x - me.x) > 8 || Math.abs(p.y - me.y) > 5) await h.walkTo({ x: p.x + 2, y: p.y }, 2, 20000); // not there: what is on screen is still looked at
    const v = viewRect(h as unknown as Player, await h.view());
    const seen = tiles.filter((t) => t.x > v.left_top.x && t.x < v.right_bottom.x && t.y > v.left_top.y && t.y < v.right_bottom.y);
    const lanes = await lanesAt(h, seen);
    for (const [k, t] of seen.entries()) {
      const item = onBelt(lanes[k]).find((n) => (what === 'ore' ? n === COAL || PRODUCT.test(n) : n !== COAL));
      if (item) return `the ${what} belt carries ${item} at ${at(t)}: ${what === 'ore' ? 'the ore belt must bring only ore' : 'the coal belt must bring only coal'}. Are the two belt ends swapped or wrong? Give the belt with ore as ore and the belt with coal as coal`;
    }
    return null;
  };

  /** Looks at the ground on the map and chooses the place; the next one when the game says no to an entry. */
  const choose = async (): Promise<Kept | string> => {
    const span = 12 + (o.furnaces > 8 ? Math.ceil(o.furnaces / 2) : o.furnaces) * 3.5, ends = [o.ore.position, o.coal.position, ...(o.to ? [o.to] : [])];
    const near = boxAround([o.ore.position], span), far = boxAround(ends, 8);
    const area: Box = {
      left_top: { x: Math.floor(Math.min(near.left_top.x, far.left_top.x)), y: Math.floor(Math.min(near.left_top.y, far.left_top.y)) },
      right_bottom: { x: Math.ceil(Math.max(near.right_bottom.x, far.right_bottom.x)), y: Math.ceil(Math.max(near.right_bottom.y, far.right_bottom.y)) },
    };
    const m = await h.looks.map(area, { refresh: true });
    if (!m.ok) return `could not look at the ground on the map: ${m.reason}`;
    const g = await lookGround(h, area);
    if (!g.ok) return g.reason;
    const mid = { x: (area.left_top.x + area.right_bottom.x) / 2, y: (area.left_top.y + area.right_bottom.y) / 2 };
    const all = await h.nearby(dist(area.left_top, mid), { center: mid, limit: 5000, resources: false });
    const v = m.value.rect, entities = all.filter((e) => e.position.x > v.left_top.x && e.position.y > v.left_top.y && e.position.x < v.right_bottom.x && e.position.y < v.right_bottom.y);
    const notes: string[] = [], wish: SiteWish = { furnaces: o.furnaces, ore: o.ore, coal: o.coal, inserter: o.inserter, ...(o.to ? { to: o.to } : {}) };
    for (const what of ['ore', 'coal'] as const) {
      const end = o[what], belt = entities.find((e) => e.type === 'transport-belt' && dist(e.position, centre(end.position)) < 0.1);
      const drill = belt ? undefined : entities.find((e) => e.type === 'mining-drill' && covers(e, end.position));
      const give = (b: Belt) => { const last = endOf(entities, b); return `it ends at ${at(last.position)} running ${dirOf(last.direction)}: give that tile and direction`; };
      if (drill) { // the belt starts under its output
        const d = await dropOf(h.bridge, h.name, drill), way = dirOf(drill.direction);
        if (!d || !way) return `the output of the ${drill.name} at ${at(drill.position)} could not be seen`;
        wish[what] = { position: step(centre(d.drop), opposite(way)), direction: way };
        if (what === 'ore') wish.minLead = 1;
      } else if (!belt) {
        const tile = centre(end.position), off = (e: Belt) => Math.max(Math.abs(e.position.x - tile.x), Math.abs(e.position.y - tile.y));
        const [near] = entities.filter((e) => BELTS.includes(e.type) && off(e) <= 2)
          .sort((a, b) => Number(dirOf(b.direction) === end.direction) - Number(dirOf(a.direction) === end.direction) || dist(a.position, tile) - dist(b.position, tile));
        if (near) return `there is no ${what} belt at ${at(tile)}, but one near it: ${give(near)}`;
        notes.push(`nothing brings ${what} to ${at(tile)} yet: end the ${what} belt there, running ${end.direction}`);
      } else if (dirOf(belt.direction) !== end.direction) return `the ${what} belt at ${at(belt.position)} runs ${dirOf(belt.direction)}, not ${end.direction}: give the last tile of the belt and the way it runs`;
      else if (nextBelt(entities, belt)) return `the ${what} belt goes on past ${at(belt.position)}: ${give(belt)}`;
    }
    for (const what of ['ore', 'coal'] as const) {
      const wrong = await wrongLoad(entities, what, wish[what].position);
      if (wrong) return wrong;
    }
    if (notes.length) sum.note = notes.join('; ');
    const found = findSites({ ground: g.ground, entities, ore: m.value.patches.map((p) => p.box) }, wish);
    if (!found.sites.length) return `no place for ${o.furnaces} furnaces within ${MAX_LEAD} tiles of the end of the ore belt: ${found.why || 'nothing fits'}. Clear the ground there or end the ore belt somewhere more open`;
    let why = '';
    for (const site of found.sites) {
      let bad: Problem | undefined;
      for (const part of parts(partsOf(site))) {
        const r = await buildPlan(h, { entities: part, dryRun: true, now, ...(signal ? { signal } : {}) });
        bad = r.failed[0];
        if (bad) break;
        if (!r.ok && !Object.keys(r.missing).length) return r.reason; // dead, no map: not a matter of the place
      }
      if (!bad) return { site, wish };
      why = `${bad.name} at ${at(bad.position)}: ${bad.reason}`;
    }
    return `no place fits: ${why}`;
  };

  const run = async (): Promise<SmelterResult> => {
    if (!Number.isInteger(o.furnaces) || o.furnaces < MIN_FURNACES || o.furnaces > MAX_FURNACES) return fail(`furnaces must be a whole number from ${MIN_FURNACES} to ${MAX_FURNACES}`);
    if (!(await h.self()).reach) return fail('no character');
    const c = await h.closeGui();
    if (!c.ok) return fail(c.reason);

    // ----- 1. the place: the one of an earlier call that began this column, unless nothing of it is left; else a new one -----
    const end = (e: BeltEnd) => `${at(centre(e.position))} ${e.direction}`, key = [end(o.ore), end(o.coal), o.furnaces, o.inserter, o.to ? at(centre(o.to)) : 'chests'].join('|');
    let kept = h.looks.memory.recall<Kept>('smelter', key, { tick: 0, wall: 0 })?.value, stands: boolean[] = [];
    if (kept) {
      const s = await showBox(h, boxAround(partsOf(kept.site), 2));
      if (!s.ok) return fail(s.reason);
      stands = await standing(h, partsOf(kept.site));
      if (!stands.some(Boolean)) kept = undefined;
    }
    if (!kept) {
      const k = await choose();
      if (typeof k === 'string') return fail(k);
      kept = k; stands = [];
    }
    const { site, wish } = kept, all = partsOf(site), abs = (p: Pos) => plus(p, site.head);
    sum.site = { head: site.head, runs: site.runs, side: site.side, inserter: site.inserter, furnaces: site.furnaces.map(({ x, y }) => ({ x, y })), chests: site.layout.chests.map((x) => abs(x.position)), trees: site.trees };
    sum.bill = billOf(all);
    sum.missing = await lacking(h, billOf(all.filter((_, i) => !stands[i])));
    if (o.dryRun) return { ok: true, ...done() };
    if (Object.keys(sum.missing).length) return fail(`not started: the bag is short of ${said(sum.missing)}`);

    // ----- 2. build: the head tile last, so no ore moves before the lanes are right -----
    h.looks.memory.remember('smelter', key, kept, { tick: (await h.self()).tick, wall: now() });
    for (const list of [site.furnaces, ...site.poles.map((p) => [p]), site.rest, [site.headBelt]]) { // poles one by one: a chain cut short still hangs on the network
      await buildParts(h, list, { deadline, now, signal, into: b });
      if (b.stop?.interrupted) return stopped(b.stop.interrupted);
      if (b.stop?.why === 'failed') return fail(`${b.stop.reason}. When that is solved, ${AGAIN}`);
      if (b.stop) return { ok: true, next: `${b.stop.reason}: ${AGAIN}`, ...done() };
      sum.built.push(...list);
    }

    // ----- 3. does it run -----
    standsAll = true;
    if (signal?.aborted) return stopped(stopReason(signal)!);
    if ((deadline - now()) / 1000 < 20) return { ok: true, next: 'everything stands, no time left to see it run: call build_smelter again with the same arguments, it only looks', ...done() };
    const seen = await watch(site, wish);
    if (seen === 'stopped' || signal?.aborted) return stopped(stopReason(signal)!);
    sum.flow = seen;
    return { ok: true, ...(seen.broken ? { next: `the column stands but does not run: ${seen.broken}` } : {}), ...done() };
  };

  /** Looks at the first and the last furnace and at the end of the plates' way, waiting for things to arrive. */
  const watch = async (site: Site, wish: SiteWish): Promise<Flow | 'stopped'> => {
    const l = site.layout, abs = (p: Pos) => plus(p, site.head), start = now();
    const own = new Set(partsOf(site).flatMap(tilesOf).map(at));
    /** Walks to where p is well on the screen, unless it is already. */
    const goTo = async (p: Pos) => {
      const me = (await h.self()).position;
      if (Math.abs(p.x - me.x) <= 8 && Math.abs(p.y - me.y) <= 5) return;
      const spots: Pos[] = [];
      for (let dx = -7; dx <= 7; dx++) for (let dy = -4; dy <= 4; dy++) { const s = plus(centre(p), { x: dx, y: dy }); if (!own.has(at(tileOf(s)))) spots.push(s); }
      for (const s of spots.sort((x, y) => dist(x, me) - dist(y, me)).filter((_, k) => k % 7 === 0).slice(0, 3)) if ((await h.walkTo(s, 0.6, 20000)).ok) return; // a tree or a wall: another spot
    };
    const hover = async (name: string, p: Pos): Promise<Hovered | null> => { const r = await h.looks.at({ name, position: p }, { refresh: true }); return r.ok ? r.value : null; };
    const hand = site.inserter === 'electric' ? 'inserter' : 'burner-inserter';
    const handAt = async (p: Pos) => { await goTo(p); const v = await hover(hand, p); return { position: p, ...(v?.status ? { status: v.status } : {}) }; };
    /** Asks until yes, at most this long; a stop ends it. */
    const until = async (seconds: number, f: () => Promise<boolean>): Promise<boolean | 'stopped'> => {
      for (const end = Math.min(now() + seconds * 1000, deadline - 10_000);;) {
        if (await f()) return true;
        if (signal?.aborted) return 'stopped';
        if (now() >= end) return false;
        await Promise.race([sleep(1500), ...(signal ? [rest(1500, signal)] : [])]);
      }
    };
    const along = (p: Pos) => p.x * vec(site.runs).x + p.y * vec(site.runs).y;
    const order = [...l.furnaces].sort((a, b) => along(a.position) - along(b.position));
    const flow: Flow = { ore: false, coal: false, plates: false, seconds: 0 };
    const end = (broken?: string): Flow => ({ ...flow, ...(broken ? { broken } : {}), seconds: Math.round((now() - start) / 100) / 10 });
    const head = site.head, oreIn = abs(l.oreIn.position), coalIn = abs(l.coalIn.position);
    /** Where ore or coal is first seen on a belt: the last tile of the given belt, or the tile under the drill's output. */
    const source = (need: 'ore' | 'coal') => (same(wish[need].position, o[need].position) ? centre(o[need].position) : step(wish[need].position, wish[need].direction));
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
      if (ok === 'stopped') return 'stopped';
      if (!ok) {
        flow.ore = ore; flow.coal = coal;
        if (!v) return end(`the ${which} furnace at ${at(p)} could not be looked at`);
        const text = await trace(ore ? 'coal' : 'ore', f);
        return end(`${which} furnace: ${text}`);
      }
    }
    flow.ore = flow.coal = true;
    // Plates: from the last furnace to the chest nearest the start of the bank, or to the end of the belt.
    const chest = l.chests[0], f = order.at(-1)!, plateEnd = o.to ? centre(o.to) : chest ? abs(chest.position) : abs(l.plateEnd!.position);
    await goTo(plateEnd);
    const arrived = await until(FLOW_WAITS.plates, async () => (chest
      ? ((await hover('wooden-chest', plateEnd))?.contents ?? []).some((c) => PRODUCT.test(c.name))
      : onBelt((await lanesAt(h, [plateEnd]))[0]).some((n) => PRODUCT.test(n))));
    if (arrived === 'stopped') return 'stopped';
    flow.plates = arrived;
    if (arrived) return end();
    const drop = abs(step(f.output, carries(l, f.output)));
    if (l.plateEnd) {
      const chain: Link[] = [];
      const has = async (p: Pos) => { await goTo(p); return onBelt((await lanesAt(h, [p]))[0]).some((n) => PRODUCT.test(n)); };
      for (const [what, position] of [['the plate belt behind the last furnace', drop], ['the end of the plate belt', o.to ? centre(o.to) : abs(l.plateEnd.position)]] as [string, Pos][]) chain.push({ what, position, ok: await has(position) });
      if (!chain[0].ok) return end(brokenLink('plates', [], await handAt(abs(f.output))));
      return end(brokenLink('plates', chain, chain[1].ok && chest ? await handAt(abs(chest.inserter)) : null));
    }
    return end(brokenLink('plates', [], await handAt(abs(chest.inserter))));
  };

  let r: SmelterResult;
  try { r = await run(); } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    r = e instanceof Cancelled ? stopped(stopReason(signal) ?? e.why) : fail(/no character|character is nil|nil value/i.test(m) ? 'no character' : `error: ${m}`);
  }
  try { await h.releaseAll(); } catch (e) { r = fail(`could not release the keys: ${(e as Error).message}`); }
  return r;
}

/** The way an inserter of the layout carries: it picks up on the other side. */
const carries = (l: SmelterLayout, p: Pos): Dir => opposite(l.entries.find((e) => e.x === p.x && e.y === p.y)!.direction!);
