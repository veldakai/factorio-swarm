// Routine build_mine (plain code, no model): rows of big or electric mining drills along belts on an ore patch, electric poles (small, or medium where no small ones are) that power them,
// and one output belt to route on from. It is safe to call again: what stands already is kept and the rest is added.
//
// Design (drawn with the output to the east; every other side is the same turned):
//   row -4   small poles (shared with the trunk above)
//   row -3..-1  drills, 3x3, side by side, dropping south onto the belt
//   row  0   the trunk belt, running east
//   row  1..3   drills dropping north onto the belt, so both lanes fill
//   row  4   small poles
// Big drills (5x5) stand the same way: rows 1 to 5, poles in row 6, trunks 12 rows apart. One mine holds one kind of drill.
// Trunks are 8 rows apart. A pole at the west end of each trunk joins its two pole rows. A second trunk and every further one turns
// north east of the drills and joins the northmost trunk through a splitter, which keeps both lanes.
import { Cancelled, STOP_WORDS, runningSignal, stopReason, type StopReason } from '../cancel.ts';
import { addLosses, type Losses, type Player } from '../player.ts';
import { viewRect, type Looks } from '../looks.ts';
import { CHARTED, query, type Box, type Pos } from '../senses.ts';
import { turn, turnsFor, vec, type Dir } from '../build.ts';
import type { PlanEntry, Problem } from './build-plan.ts';
import { billOf, boxAround, buildParts, cellAt, lacking, lookGround, parts, routeBelt, said, showBox, TAKEN, type Built, type Ground, type RouteHands, type Route, type NoRoute } from './belt-route.ts';
import { lanesAt, type Lanes } from './smelter.ts';
import { DRILLS } from '../dry-drills.ts';
import { loadGameData, type Recipe } from '../gamedata.ts';
import { shortfall } from '../craft-why.ts';

export const MINE = { name: 'build_mine', version: 3 } as const;
export const MIN_DRILLS = 4;
export const MAX_DRILLS = 60;
/** One electric mining drill: 0.5 ore a second. */
export const ORE_PER_MINUTE = 30;
/** A yellow belt carries 15 items a second. */
export const BELT_PER_MINUTE = 900;
export const MINE_SECONDS = 420;
export const ELECTRIC = 'electric-mining-drill', BIG = 'big-mining-drill';
export type DrillName = typeof ELECTRIC | typeof BIG;
/** What a drill puts out a minute from an ore that takes 1 s (the big one takes half of that out of the ground: DRILLS), and its power. Game data 2.1.28. */
const KIND: Record<DrillName, { out: number; kw: number }> = { [ELECTRIC]: { out: ORE_PER_MINUTE, kw: 90 }, [BIG]: { out: 150, kw: 300 } };
/** Seconds of an ore that takes longer than 1 s. Only a big drill digs these. */
const HARD: Record<string, number> = { 'tungsten-ore': 5 };
/** Tiles a drill covers each way from the tile of its centre; it drops on the tile after them. */
const halfOf = (name: string) => ((DRILLS[name]?.size ?? 1) - 1) / 2;
const isDrill = (name: string): name is DrillName => name in DRILLS;
/** The big drills that bring as much ore as this many electric ones, and never more than the output belt carries. */
export const bigFor = (electric: number, ore = ''): number => {
  const t = HARD[ore] ?? 1;
  return Math.ceil(Math.min(electric * ORE_PER_MINUTE / t, BELT_PER_MINUTE) / (KIND[BIG].out / t));
};
const countFor = (drill: DrillName, o: { drills: number; ore: string }) => (drill === BIG ? bigFor(o.drills, o.ore) : o.drills);
const plainName = (drill: DrillName) => (drill === BIG ? 'big mining drills' : 'electric mining drills');
const POLE = 'small-electric-pole', MEDIUM = 'medium-electric-pole', BELT = 'transport-belt', UNDER = 'underground-belt', SPLITTER = 'splitter';
/** Small pole: supplies 5x5, wires reach 7.5. A medium one (7x7, 9) does all of that, so it stands on the same places. */
const WIRE = 7.4, SUPPLY = 2;
/** Tiles a basic underground pair passes under. */
const UNDERPASS = 4;
/** How far (tiles) from the given point the patch is looked at, each way. */
export const LOOK = 32;

export type Stand = { name: string; type: string; x: number; y: number; direction: Dir | null; underground?: 'input' | 'output' };
/** What the look showed. ore: the resource names on a tile, by "x,y" of the tile. */
/** amounts: what hovering a few ore tiles showed (tile coordinates). Without them ore is counted in tiles. */
export type MineSurvey = { ground: Ground; ore: Map<string, string[]>; entities: Stand[]; amounts?: Sample[] };
export type Sample = { x: number; y: number; amount: number };
/** mine: "x,y" of the drills an earlier call of the same arguments planned; only these, standing, count toward the number asked for. */
export type MineWish = { ore: string; at: Pos; side: Dir; drills: number; to?: Pos; mine?: Set<string>;
  /** The kind of drill; the planner takes electric ones when it is left out. */ drill?: DrillName;
  /** Plan only the completion of an unfinished mine that stands, of this ore and output side; its number of drills replaces drills.
   * With big drills, drills then tells a lost last drill from an odd number of them (0: the number asked for says nothing about it). */ finish?: boolean };
/** A row whose drills would have no ore left sooner than this is not built. */
export const DRY_MINUTES = 30;
/** Ore tiles between two hovered samples, and how many are hovered at most. */
const SAMPLE_STEP = 6, MAX_SAMPLES = 6;
/** No further hover is started after this long: one takes about 3 s, and the whole look stays under 20 s. */
const HOVER_MS = 12_000;
/** Trees this near a part are cleared too: the builder has to stand beside it. */
const CLEAR_MARGIN = 1.5;
export type MinePlan = {
  drill: DrillName;
  /** Belts and splitters, then drills, then poles, in the order they are built. World coordinates. */
  belts: PlanEntry[]; drills: PlanEntry[]; poles: PlanEntry[];
  /** How many of them stood already, right name and direction. */ standing: number;
  output: { position: Pos; direction: Dir }; trunks: number; perMinute: number;
  /** Ore under the drills and how long it lasts, estimated from the samples; absent without them. */ oreTotal?: number; hours?: number;
  /** Drills standing on the patch that are not counted toward the number asked for. */ others: number;
  notes: string[];
};
export const entriesOf = (p: MinePlan): PlanEntry[] => [...p.belts, ...p.drills, ...p.poles];

const key = (x: number, y: number) => `${x},${y}`;
const at = (p: Pos) => `${p.x}, ${p.y}`;
const centreOf = (p: Pos): Pos => ({ x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + 0.5 });

/** The wanted ore connected (gaps of one tile allowed) to the tile nearest the given point, as "x,y" of tiles; null when none is near. */
export function patchOf(ore: Map<string, string[]>, name: string, near: Pos): Set<string> | null {
  const xy = (k: string) => k.split(',').map(Number) as [number, number];
  let seed: string | undefined, best = 8;
  for (const [k, n] of ore) {
    if (!n.includes(name)) continue;
    const [x, y] = xy(k), d = Math.hypot(x + 0.5 - near.x, y + 0.5 - near.y);
    if (d < best) { best = d; seed = k; }
  }
  if (!seed) return null;
  const patch = new Set([seed]), todo = [seed];
  while (todo.length) {
    const [x, y] = xy(todo.pop()!);
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
      const k = key(x + dx, y + dy);
      if (!patch.has(k) && ore.get(k)?.includes(name)) { patch.add(k); todo.push(k); }
    }
  }
  return patch;
}

/** A few tiles spread over the patch to hover: the free one nearest the middle of each square of a coarse grid. covered: tiles something stands on. */
export function sampleTiles(patch: Set<string>, covered: Set<string>): Pos[] {
  const free = [...patch].filter((k) => !covered.has(k)).map((k) => k.split(',').map(Number));
  if (!free.length) return [];
  const x0 = Math.min(...free.map((p) => p[0])), y0 = Math.min(...free.map((p) => p[1]));
  for (let step = SAMPLE_STEP; ; step++) {
    const cells = new Map<string, { d: number; p: Pos }>();
    for (const [x, y] of free) {
      const k = key(Math.floor((x - x0) / step), Math.floor((y - y0) / step));
      const d = Math.hypot((x - x0) % step - (step - 1) / 2, (y - y0) % step - (step - 1) / 2);
      if (!cells.has(k) || d < cells.get(k)!.d) cells.set(k, { d, p: { x: x + 0.5, y: y + 0.5 } });
    }
    if (cells.size <= MAX_SAMPLES) return [...cells.values()].map((c) => c.p);
  }
}

/** Plans the mine from what the look showed. Pure. */
export function planMine(seen: MineSurvey, o: MineWish): { ok: true; plan: MinePlan } | { ok: false; reason: string; notes?: string[]; /** The free last place of a big mine taken as finished with an odd number of drills. */ odd?: string } {
  const DRILL = o.drill ?? ELECTRIC, { size: SIZE, reach: MINES } = DRILLS[DRILL], HALF = halfOf(DRILL);
  /** Rows from the belt to the middle of a drill, from the belt to the poles, and from trunk to trunk. */
  const OFF = HALF + 1, POLES = SIZE + 1, PITCH = 2 * POLES;
  const slow = HARD[o.ore] ?? 1, OUT = KIND[DRILL].out / slow, /** Ore a drill needs under it for DRY_MINUTES. */ ENOUGH = DRILLS[DRILL].perMinute / slow * DRY_MINUTES;
  if (DRILL !== BIG && o.ore in HARD) return { ok: false, reason: `only big mining drills dig ${o.ore}` };
  // A ghost (left by a destroyed part) is built over, so it is nothing that stands.
  const w = { ...seen, entities: seen.entities.filter((e) => e.type !== 'entity-ghost') };
  const q = turnsFor('east', o.side), anchor = centreOf(o.at), g = w.ground;
  const spin = (u: number, v: number): Pos => { for (let k = 0; k < q; k++) [u, v] = [-v, u]; return { x: anchor.x + u, y: anchor.y + v }; };
  const back = (p: Pos): Pos => { let u = p.x - anchor.x, v = p.y - anchor.y; for (let k = 0; k < (4 - q) % 4; k++) [u, v] = [-v, u]; return { x: u + 0, y: v + 0 }; };
  const facing = (d: Dir) => turn(d, q);
  const tileKey = (p: Pos) => key(Math.floor(p.x), Math.floor(p.y));

  // ----- the patch: the wanted ore connected (gaps of one tile allowed) to the tile nearest the given point -----
  const xy = (k: string) => k.split(',').map(Number) as [number, number];
  const patch = patchOf(w.ore, o.ore, o.at);
  if (!patch) return { ok: false, reason: `no ${o.ore} seen within 8 tiles of ${at(o.at)}: give a point on the patch` };
  /** The amount on an ore tile, taken from the nearest sample; 1 (a tile count) without samples. */
  const amountAt = new Map<string, number>();
  const amountOn = (k: string): number => {
    if (!w.amounts?.length) return 1;
    const known = amountAt.get(k);
    if (known !== undefined) return known;
    const [x, y] = xy(k), n = w.amounts.reduce((a, b) => (Math.hypot(b.x - x, b.y - y) < Math.hypot(a.x - x, a.y - y) ? b : a)).amount;
    amountAt.set(k, n);
    return n;
  };
  /** Ore under a set of drills, each tile once. */
  const oreUnder = (list: { tiles: string[] }[]) => [...new Set(list.flatMap((d) => d.tiles))].reduce((n, k) => n + amountOn(k), 0);
  const local = [...patch].map((k) => { const [x, y] = xy(k); return back({ x: x + 0.5, y: y + 0.5 }); });
  const u1 = Math.min(...local.map((p) => p.x)), u2 = Math.max(...local.map((p) => p.x));
  const v1 = Math.min(...local.map((p) => p.y)), v2 = Math.max(...local.map((p) => p.y));

  // ----- what stands -----
  const stands = new Map<string, Stand>(); // by name and centre
  for (const e of w.entities) stands.set(`${e.name}@${e.x},${e.y}`, e);
  const isThere = (e: PlanEntry): boolean => {
    const s = stands.get(`${e.name}@${e.x},${e.y}`);
    return !!s && (!e.direction || s.direction === e.direction) && (!e.underground || s.underground === e.underground);
  };
  /** Tiles an entity of the list covers. */
  const tiles = (e: { name: string; x: number; y: number; direction?: Dir }): string[] => {
    const half = isDrill(e.name) ? [halfOf(e.name), halfOf(e.name)] : e.name === SPLITTER ? (e.direction === 'east' || e.direction === 'west' ? [0, 0.5] : [0.5, 0]) : [0, 0];
    const out: string[] = [];
    for (let x = e.x - half[0]; x <= e.x + half[0]; x++) for (let y = e.y - half[1]; y <= e.y + half[1]; y++) out.push(tileKey({ x, y }));
    return out;
  };
  const occupied = new Set(w.entities.flatMap((e) => tiles({ ...e, direction: e.direction ?? undefined })));
  const free = (p: Pos) => {
    const c = cellAt(g, { x: Math.floor(p.x), y: Math.floor(p.y) });
    return c !== 7 && !(c & TAKEN) && !occupied.has(tileKey(p));
  };
  /** A tile an entry may use: free, or one of its own name already stands exactly there. A tile only marked taken because an own belt or drill drops on it is free. */
  const dropped = new Set<string>();
  for (const e of w.entities) if (e.direction && (e.type === 'transport-belt' || e.type === 'mining-drill' || e.type === 'splitter')) {
    const n = e.type === 'mining-drill' ? (isDrill(e.name) ? halfOf(e.name) + 1 : 1.5) : 1, p = { x: e.x + n * vec(e.direction).x, y: e.y + n * vec(e.direction).y };
    dropped.add(tileKey(p));
    if (e.type === 'splitter') dropped.add(tileKey({ x: p.x + Math.abs(vec(e.direction).y) * 0.5, y: p.y + Math.abs(vec(e.direction).x) * 0.5 })).add(tileKey({ x: p.x - Math.abs(vec(e.direction).y) * 0.5, y: p.y - Math.abs(vec(e.direction).x) * 0.5 }));
  }
  const open = (p: Pos) => free(p) || (dropped.has(tileKey(p)) && !occupied.has(tileKey(p)) && cellAt(g, { x: Math.floor(p.x), y: Math.floor(p.y) }) !== 7);
  const fits = (e: PlanEntry) => isThere(e) || tiles(e).every((k) => { const [x, y] = xy(k); return open({ x: x + 0.5, y: y + 0.5 }); });

  /** Local rows on which standing drills of the other kind drop: such a belt belongs to a mine of that kind. */
  const foreign = new Set(w.entities.filter((e) => isDrill(e.name) && e.name !== DRILL && e.direction && onOre(e).some((k) => patch.has(k))).flatMap((e) => {
    const n = halfOf(e.name) + 1, way = vec(e.direction!), p = back(e), d = back({ x: e.x + n * way.x, y: e.y + n * way.y });
    return d.x === p.x ? [d.y] : [];
  }));

  // ----- drills -----
  let mixed = 0;
  /** Standing drills that are part of this mine. */
  const mine = new Set(o.mine);
  const mixedSeen = new Set<string>();
  /** The drill at local (u, v), v the side of the trunk at row r; null when it cannot or must not stand. tiles: the ore tiles the drill mines. */
  const drillAt = (u: number, r: number, s: -1 | 1) => {
    const e: PlanEntry = { name: DRILL, ...spin(u, r + OFF * s), direction: facing(s < 0 ? 'south' : 'north') };
    const ore: string[] = [];
    let other = false;
    for (let du = -MINES; du <= MINES; du++) for (let dv = -MINES; dv <= MINES; dv++) {
      const k = tileKey(spin(u + du, r + OFF * s + dv)), names = w.ore.get(k);
      if (names?.includes(o.ore)) ore.push(k);
      if (names?.some((n) => n !== o.ore)) other = true;
    }
    // It drops onto the belt tile beside it: no belt there, no drill.
    if (!ore.length || !fits({ name: BELT, ...spin(u, r), direction: facing('east') })) return null;
    if (other) { const k = key(e.x, e.y); if (!mixedSeen.has(k)) { mixedSeen.add(k); mixed++; } return null; }
    const there = isThere(e);
    // A standing drill no earlier call of this kind planned is somebody's: left alone and not counted.
    if (there && !mine.has(key(e.x, e.y))) return null;
    return fits(e) ? { u, s, e, tiles: ore, there } : null;
  };
  type Drill = NonNullable<ReturnType<typeof drillAt>>;

  /**
   * The trunks that stand: rows of straight belts toward the output side, and rows that own drills drop on with no belt there
   * (never built, or destroyed). Pieces of one row are one trunk. None unless something is missing: a belt under a drill, a drill
   * beside a trunk belt, or power. Far places whose ore is not worth a drill are named, not built.
   */
  const unfinished = (): { rows: { r: number; drills: Drill[] }[]; notes: string[]; odd?: string } => {
    const east = facing('east');
    const parts = new Map<string, Stand>(); // belt parts by local tile
    for (const e of w.entities) if (e.type === 'transport-belt' || e.type === 'underground-belt' || e.type === 'splitter') for (const k of tiles({ ...e, direction: e.direction ?? undefined })) {
      const [x, y] = xy(k), p = back({ x: x + 0.5, y: y + 0.5 });
      parts.set(key(p.x, p.y), e);
    }
    const along = (u: number, v: number) => { const e = parts.get(key(u, v)); return e?.direction === east ? e : undefined; };
    type Trunk = { r: number; tail?: number; head: number; long: boolean; us: number[]; beltless: number[] };
    const trunks = new Map<number, Trunk>();
    for (const [k, e] of parts) {
      const [u, v] = xy(k);
      if (e.direction !== east || e.type === 'splitter' || along(u - 1, v) && along(u - 1, v)!.type !== 'splitter' && along(u - 1, v)!.underground !== 'input') continue;
      // Turned into from the side: the last leg into a splitter, not a trunk.
      if ((['north', 'south'] as const).some((d) => parts.get(key(u, v - vec(d).y))?.direction === facing(d))) continue;
      let head = u;
      for (;;) {
        let next = head + 1;
        if (along(head, v)!.underground === 'input') while (next <= head + UNDERPASS + 1 && along(next, v)?.underground !== 'output') next++;
        if (!along(next, v)) break;
        head = next;
      }
      const t = trunks.get(v) ?? { r: v, tail: u, head, long: false, us: [], beltless: [] };
      t.tail = Math.min(t.tail!, u); t.head = Math.max(t.head, head); t.long ||= head - u >= 5;
      trunks.set(v, t);
    }
    const drills = w.entities.filter((e) => e.name === DRILL && e.direction && onOre(e).some((k) => patch.has(k)));
    for (const e of drills) {
      const way = vec(e.direction!), p = back(e), d = back({ x: e.x + OFF * way.x, y: e.y + OFF * way.y });
      if (d.x !== p.x || foreign.has(d.y)) continue; // it drops along the output side or against it: not of such a mine
      const belt = along(d.x, d.y);
      if (!belt && occupied.has(tileKey(spin(d.x, d.y)))) continue;
      let t = trunks.get(d.y);
      if (!t) trunks.set(d.y, t = { r: d.y, head: d.x, long: false, us: [], beltless: [] });
      t.us.push(p.x);
      if (!belt) t.beltless.push(p.x);
      mine.add(key(e.x, e.y));
    }
    // A short piece of belt without any drill is no trunk.
    // The drills an earlier call planned, standing or destroyed since, show how far a row went.
    const planned = [...(o.mine ?? [])].map((k) => { const [x, y] = xy(k); return back({ x, y }); });
    const own = [...trunks.values()].filter((t) => t.us.length);
    // Beside a mine of the other kind a belt without drills is of this one only at this kind's distance from a belt that has some.
    // A big mine's belt for one column is short: it is known by the turn north that joins it to the first.
    const joining = (t: Trunk) => DRILL === BIG && parts.get(key(t.head + 1, t.r))?.direction === facing('north') && own.some((x) => (t.r - x.r) % PITCH === 0);
    const found = [...trunks.values()].filter((t) => !foreign.has(t.r) && (t.us.length || joining(t) || t.long && (!foreign.size || own.some((x) => (t.r - x.r) % PITCH === 0)))).sort((a, b) => a.r - b.r);
    if (!found.length) return { rows: [], notes: [] };
    const r0 = found[0].r;
    // How far east the drill columns went: the first splitter stands two past the first trunk that turns north, and that one just past the drills.
    const marks = found.flatMap((t) => [...parts].flatMap(([k, e]) => {
      const [u, v] = xy(k);
      if (t.r === r0) return v === r0 && e.type === 'splitter' && e.direction === east ? [u - HALF - 3] : [];
      return v === t.r && e.direction === facing('north') && e.type !== 'splitter' ? [u - HALF - 1] : [];
    }));
    const remembered = (r: number) => planned.filter((p) => Math.abs(p.y - r) === OFF).map((p) => p.x);
    const last = Math.max(...found.flatMap((t) => [...t.us, ...remembered(t.r)]));
    const end = marks.length ? Math.max(last, Math.min(...marks)) : Math.max(last, found.length === 1 ? found[0].head - OFF : last > -Infinity ? last : Math.min(...found.map((t) => t.head)) - OFF);
    const poles = w.entities.filter((e) => e.type === 'electric-pole');
    const phase = found.find((t) => t.us.length)?.us[0];
    let open = false;
    const notes: string[] = [];
    const out = found.flatMap((t) => {
      const seen = Math.min(t.tail ?? Infinity, ...t.us, ...remembered(t.r));
      // The pole that joins the two pole rows stands on the belt row just before the first drill: it shows a start that was destroyed.
      const joins = poles.map((p) => back(p)).filter((p) => p.y === t.r && p.x < seen && p.x >= seen - 2 * POLES).map((p) => p.x + 1);
      const from = Math.min(seen, ...joins);
      const column = t.us[0] ?? phase ?? from;
      const first = from + ((((column - from) % SIZE) + SIZE) % SIZE);
      let list: Drill[] = [];
      for (let u = first; u <= end; u += SIZE) for (const s of [-1, 1] as const) { const d = drillAt(u, t.r, s); if (d) list.push(d); }
      if (!list.length || (!t.us.length && !w.amounts?.length && !list.some((d) => d.u === first))) return [];
      const free = list.filter((d) => !d.there);
      // One free place at the far end opposite a drill is an odd number of drills: named, not filled. Electric drills are filled up when the ore was read, big ones are judged below.
      const odd = DRILL !== BIG && !w.amounts?.length && !t.beltless.length && free.length === 1 && list.some((d) => d.there && d.u === free[0].u) && list.every((d) => d.u >= free[0].u);
      const poor = odd ? free : w.amounts?.length ? free.filter((d) => oreUnder([d]) < ENOUGH) : [];
      if (poor.length) {
        notes.push(`drill places left empty (${!w.amounts?.length ? 'the ore there was not read' : odd ? 'the mine has an odd number of drills' : `under ${ENOUGH} ore`}): ${poor.map((d) => at(d.e)).join('; ')}`);
        list = list.filter((d) => !poor.includes(d));
      }
      if (t.beltless.length) open = true;
      return list.length ? [{ r: t.r, drills: list, belted: !t.beltless.length }] : [];
    });
    const left = DRILL === BIG ? lastPlace(out) : undefined;
    if (left) notes.push(left.note);
    if (out.some((c) => c.drills.some((d) => !d.there))) open = true;
    // Power: every standing drill under a pole, and those poles on one network.
    const standing = out.flatMap((c) => c.drills).filter((d) => d.there);
    const powers = (p: Pos, d: Pos) => Math.abs(p.x - d.x) <= SUPPLY + HALF + 0.5 && Math.abs(p.y - d.y) <= SUPPLY + HALF + 0.5;
    const used = poles.filter((p) => standing.some((d) => powers(p, d.e)));
    const net = new Set(used.slice(0, 1));
    for (const a of net) for (const q of poles) if (Math.hypot(a.x - q.x, a.y - q.y) <= WIRE) net.add(q);
    if (standing.some((d) => !poles.some((p) => powers(p, d.e))) || used.some((p) => !net.has(p))) open = true;
    return { rows: open ? out : [], notes, odd: left?.odd };
  };

  /**
   * A mine is planned with both sides of a column, except the last column of an odd number. So a free place opposite a drill in the
   * last column of a row is an odd number, or a drill that was lost or never built. Belts and poles are the same for both: the number
   * asked for decides, because the same call planned that many, or as many as fit when they are fewer. Takes a place that stays empty
   * out of the rows. odd: where one stays empty.
   */
  const lastPlace = (rows: { drills: Drill[]; belted: boolean }[]): { note: string; odd?: string } | undefined => {
    const places = rows.reduce((n, c) => n + c.drills.length, 0), free = rows.flatMap((c) => c.drills).filter((d) => !d.there).length;
    // The side built last first; of several rows the poorest, which is the one planned last.
    const ends = rows.flatMap((c) => {
      const u = Math.min(...c.drills.map((d) => d.u)), last = c.drills.filter((d) => d.u === u);
      return last.length === 2 ? last.filter((d) => !d.there).map((d) => ({ c, d })) : [];
    }).sort((a, b) => b.d.s - a.d.s || oreUnder(a.c.drills) - oreUnder(b.c.drills));
    if (!ends.length) return;
    const known = mixed, count = o.drills > places ? best().count : o.drills;
    mixed = known; // the places looked at only to count what fits are not reported
    if (count === places) return free === 1 ? { note: `assumed: the empty drill place at ${at(ends[0].d.e)} is a lost or unbuilt drill, because ${places - 1} big mining drills stand and this call plans ${places}. If that mine was finished, call again with drill ${ELECTRIC} for a separate one` } : undefined;
    const empty = count === places - 1 ? ends.slice(0, 1) : ends.filter(({ c }) => c.belted && c.drills.filter((d) => !d.there).length === 1);
    if (!empty.length) return;
    for (const { c, d } of empty) c.drills = c.drills.filter((x) => x !== d);
    const where = empty.map(({ d }) => at(d.e)).join('; ');
    return { note: `drill places left empty (assumed: the mine has an odd number of drills): ${where}`, odd: where };
  };

  /** One choice of trunk rows and drill columns, filled with the richest rows first. */
  const lay = (phaseU: number, phaseV: number) => {
    let dry = 0;
    const rows: { r: number; drills: Drill[]; ore: number; there: number }[] = [];
    for (let r = v1 - OFF + phaseV; r <= v2 + OFF; r += PITCH) {
      if (foreign.has(r)) continue;
      let drills: Drill[] = [];
      for (let u = u1 - 1 + phaseU; u <= u2 + 1; u += SIZE) for (const s of [-1, 1] as const) { const d = drillAt(u, r, s); if (d) drills.push(d); }
      // A big drill reaches ore from far off the patch: one with too little of it is no use there.
      if (DRILL === BIG && w.amounts?.length && drills.length) {
        drills = drills.filter((d) => d.there || oreUnder([d]) >= ENOUGH);
        if (!drills.length) { dry++; continue; }
      }
      // The belt has to get out east: drills behind something too long to pass under are no use.
      for (let u = Math.min(...drills.map((d) => d.u), u2 + OFF + 1), gap = 0; u <= u2 + OFF + 1; u++) {
        if (fits({ name: BELT, ...spin(u, r), direction: facing('east') }) || isThere({ name: UNDER, ...spin(u, r), direction: facing('east') })) gap = 0;
        else if (++gap > UNDERPASS) drills = drills.filter((d) => d.u > u);
      }
      if (!drills.length) continue;
      const ore = oreUnder(drills), there = drills.filter((d) => d.there).length;
      if (w.amounts?.length && !there && ore < drills.length * ENOUGH) { dry++; continue; }
      rows.push({ r, drills, ore, there });
    }
    rows.sort((a, b) => b.there - a.there || b.ore - a.ore || a.r - b.r);
    const chosen: { r: number; drills: Drill[] }[] = [];
    let left = o.drills;
    for (const row of rows) {
      if (left <= 0) break;
      // standing ones first, then from the output end back, both sides of a column together
      const take = [...row.drills].sort((a, b) => Number(b.there) - Number(a.there) || b.u - a.u || a.s - b.s).slice(0, left);
      left -= take.length;
      chosen.push({ r: row.r, drills: take });
    }
    const all = chosen.flatMap((c) => c.drills);
    return { chosen: chosen.sort((a, b) => a.r - b.r), count: all.length, ore: oreUnder(all), there: all.filter((d) => d.there).length, dry };
  };
  /** The best of all choices. */
  const best = () => {
    let pick: ReturnType<typeof lay> | undefined;
    for (let pu = 0; pu < SIZE; pu++) for (let pv = 0; pv < PITCH; pv++) {
      const l = lay(pu, pv);
      const better = !pick || l.there > pick.there || (l.there === pick.there && (l.count > pick.count || (l.count === pick.count && (l.chosen.length < pick.chosen.length || (l.chosen.length === pick.chosen.length && l.ore > pick.ore)))));
      if (better) pick = l;
    }
    return pick!;
  };
  let pick: ReturnType<typeof lay>;
  let kept: string[] = [];
  if (o.finish) {
    const found = unfinished(), rows = found.rows;
    kept = found.notes;
    if (!rows.length) return { ok: false, reason: 'nothing unfinished', notes: kept, ...(found.odd ? { odd: found.odd } : {}) };
    const all = rows.flatMap((c) => c.drills);
    pick = { chosen: rows, count: all.length, ore: oreUnder(all), there: all.filter((d) => d.there).length, dry: 0 };
  } else pick = best();
  if (!pick.count && pick.dry) return { ok: false, reason: `the ${o.ore} at ${at(o.at)} is nearly mined out: every row would run dry within ${DRY_MINUTES} minutes` };
  if (!pick.count) return { ok: false, reason: `no drill fits on the ${o.ore} at ${at(o.at)}${mixed ? `: ${mixed} places would mine another ore too` : ': the ground is taken'}` };
  const { chosen } = pick;

  // ----- belts -----
  const notes: string[] = [...kept];
  const belts: PlanEntry[] = [], used = new Set<string>(chosen.flatMap((c) => c.drills.flatMap((d) => tiles(d.e))));
  const put = (list: PlanEntry[], e: PlanEntry) => { list.push(e); for (const k of tiles(e)) used.add(k); };
  const belt = (u: number, v: number, d: Dir) => put(belts, { name: BELT, ...spin(u, v), direction: facing(d) });
  /** Belt tiles from a to b (inclusive) on one line, going under what is in the way; a reason when there is no way. */
  const run = (from: [number, number], to: [number, number], d: Dir): string | null => {
    const step = vec(d), n = (to[0] - from[0]) * step.x + (to[1] - from[1]) * step.y;
    const p = (i: number): [number, number] => [from[0] + i * step.x, from[1] + i * step.y];
    const ok = (i: number) => fits({ name: BELT, ...spin(...p(i)), direction: facing(d) }) && !used.has(tileKey(spin(...p(i))));
    for (let i = 0; i <= n; i++) {
      const under = (name: 'input' | 'output', j: number): PlanEntry => ({ name: UNDER, ...spin(...p(j)), direction: facing(d), underground: name });
      if (isThere(under('input', i))) {
        let j = i + 1; while (j <= i + UNDERPASS + 1 && !isThere(under('output', j))) j++;
        if (j <= i + UNDERPASS + 1) { put(belts, under('input', i)); put(belts, under('output', j)); i = j; continue; }
      }
      if (ok(i) && (i === n || ok(i + 1))) { belt(...p(i), d); continue; }
      let j = i + 1; while (j <= n && j <= i + UNDERPASS + 1 && !ok(j)) j++;
      if (i < n && ok(i) && j <= n && j <= i + UNDERPASS + 1 && fits(under('input', i)) && fits(under('output', j))) { put(belts, under('input', i)); put(belts, under('output', j)); i = j; continue; }
      if (ok(i)) { belt(...p(i), d); continue; }
      return `the belt cannot pass ${at(spin(...p(i)))}`;
    }
    return null;
  };
  // A drill whose drop tile the belt cannot use (behind a long obstacle) is left out: each trunk begins after the last such gap.
  const east = Math.max(...chosen.flatMap((c) => c.drills.map((d) => d.u)));
  const trunks: { r: number; start: number; drills: Drill[] }[] = [];
  for (const c of chosen) {
    let start = Math.min(...c.drills.map((d) => d.u)), gap = 0;
    for (let u = start; u <= east + HALF; u++) {
      if (fits({ name: BELT, ...spin(u, c.r), direction: facing('east') }) || isThere({ name: UNDER, ...spin(u, c.r), direction: facing('east') })) gap = 0;
      else if (++gap > UNDERPASS) start = u + 1;
    }
    while (start <= east && !fits({ name: BELT, ...spin(start, c.r), direction: facing('east') })) start++;
    const drills = c.drills.filter((d) => d.u >= start);
    if (drills.length < c.drills.length) notes.push(`${c.drills.length - drills.length} drills left out: an obstacle on the belt row at ${at(spin(start - 1, c.r))}`);
    if (drills.length) trunks.push({ r: c.r, start: Math.min(...drills.map((d) => d.u)), drills });
  }
  if (!trunks.length) return { ok: false, reason: 'obstacles on every belt row' };
  const r0 = trunks[0].r, n = trunks.length;
  // Splitter i (from 1) at column s(i), over rows r0 and r0+1; trunk i turns north at column c(i).
  const c = (i: number) => east + OFF + 4 * (i - 1), s = (i: number) => c(i) + 2;
  for (let i = 1; i < n; i++) {
    const e: PlanEntry = { name: SPLITTER, ...spin(s(i), r0 + 0.5), direction: facing('east') };
    if (!fits(e)) return { ok: false, reason: `no room for a splitter at ${at(e)}` };
    put(belts, e);
    // Its second output stays empty.
    used.add(tileKey(spin(s(i) + 1, r0 + 1)));
  }
  let end = n > 1 ? s(n - 1) + 2 : east + OFF;
  const ways: (string | null)[] = [];
  // The northmost trunk, through the splitters to the output.
  let from = trunks[0].start;
  for (let i = 1; i < n; i++) { ways.push(run([from, r0], [s(i) - 1, r0], 'east')); from = s(i) + 1; }
  ways.push(run([from, r0], [end, r0], 'east'));
  for (let i = 1; i < n; i++) {
    const t = trunks[i];
    ways.push(run([t.start, t.r], [c(i) - 1, t.r], 'east'), run([c(i), t.r], [c(i), r0 + 2], 'north'), run([c(i), r0 + 1], [s(i) - 1, r0 + 1], 'east'));
  }
  const wrong = ways.find((x) => x);
  if (wrong) return { ok: false, reason: wrong };

  // ----- poles -----
  const poles: PlanEntry[] = [], standingPoles = w.entities.filter((e) => e.type === 'electric-pole').map((e) => back(e));
  /** A small or medium pole that stands is kept under its own name. */
  const standingName = polesAt(w.entities);
  const poleAt = (u: number, v: number): PlanEntry => { const p = spin(u, v); return { name: standingName.get(tileKey(p)) ?? POLE, ...p }; };
  const poleFree = (u: number, v: number) => { const e = poleAt(u, v); return isThere(e) || (!used.has(tileKey(e)) && fits(e)); };
  const place = (u: number, v: number) => { if (!poles.some((p) => p.x === poleAt(u, v).x && p.y === poleAt(u, v).y)) put(poles, poleAt(u, v)); };
  const lines = new Map<number, { us: number[]; link: number }>();
  let unpowered = 0;
  for (const t of trunks) {
    const link = [t.start - 1, t.start - 2].find((u) => poleFree(u, t.r)) ?? t.start - 1;
    if (poleFree(link, t.r)) place(link, t.r);
    else notes.push(`no room for the pole that joins the two pole rows at ${at(spin(link, t.r))}`);
    for (const d of t.drills) {
      const v = t.r + POLES * d.s, l = lines.get(v) ?? { us: [], link };
      l.us.push(d.u); l.link = Math.min(l.link, link); lines.set(v, l);
    }
  }
  for (const [v, l] of [...lines].sort((a, b) => a[0] - b[0])) {
    // The first pole of a row reaches the joining pole on the belt row, so it is at most 6 tiles along (4 with big drills).
    let last = l.link, k = 0, step = Math.floor(Math.sqrt(WIRE ** 2 - POLES ** 2));
    const us = [...new Set(l.us)].sort((a, b) => a - b);
    const covered = (u: number) => poles.map((p) => back(p)).some((p) => p.y === v && Math.abs(p.x - u) <= SUPPLY + HALF);
    while (k < us.length) {
      const u = us[k];
      if (covered(u)) { k++; continue; }
      // the farthest pole that still powers this drill and reaches back to the one before
      let found = standingPoles.filter((p) => p.y === v && p.x > last && p.x <= Math.min(u + SUPPLY + HALF, last + step)).map((p) => p.x).sort((a, b) => b - a)[0] as number | undefined;
      for (let p = Math.min(u + SUPPLY + HALF, last + step, east + HALF); p > last && found === undefined; p--) if (poleFree(p, v)) found = p;
      if (found === undefined) { unpowered++; k++; continue; }
      place(found, v);
      last = found;
      step = 7;
    }
  }
  if (unpowered) notes.push(`${unpowered} drill columns have no free tile for a pole`);
  if (pick.dry) notes.push(`${pick.dry} rows left out: their drills would run dry within ${DRY_MINUTES} minutes`);
  const others = w.entities.filter((e) => isDrill(e.name) && !(e.name === DRILL && mine.has(key(e.x, e.y))) && onOre(e).some((k) => patch.has(k))).length;
  if (others) notes.push(`${others} drills that stand on the patch already are not counted`);
  if (mixed) notes.push(`${mixed} drill places skipped: they would mine another ore too`);

  const drills = trunks.flatMap((t) => [...t.drills].sort((a, b) => b.u - a.u || a.s - b.s).map((d) => d.e));
  if (!o.finish && drills.length < o.drills) notes.push(`only ${drills.length} of ${o.drills} drills fit on this patch`);

  // ----- on to the exit -----
  if (o.to) {
    const blocked = { ...g, cells: g.cells.slice() };
    for (const k of used) { const [x, y] = xy(k), i = (y - g.y) * g.w + x - g.x; if (x >= g.x && y >= g.y && x < g.x + g.w && y < g.y + g.h) blocked.cells[i] |= TAKEN; }
    const start = spin(end + 1, r0);
    let r: Route | NoRoute = routeBelt(start, centreOf(o.to), blocked, { arrive: o.side });
    if (!r.ok) r = routeBelt(start, centreOf(o.to), blocked, { arrive: o.side, underground: UNDERPASS });
    if (!r.ok) return { ok: false, reason: `no way for the belt from ${at(start)} to ${at(centreOf(o.to))}: ${r.reason}. Give no exit and route_belt from the output` };
    belts.push(...r.entities);
  }
  const last = o.to ? belts.at(-1)! : { ...spin(end, r0), direction: o.side };
  const planned = [...belts, ...drills, ...poles];
  // Each side of the trunks fills one lane of the output belt.
  const perMinute = ([-1, 1] as const).reduce((n, s) => n + Math.min(BELT_PER_MINUTE / 2, trunks.flatMap((t) => t.drills).filter((d) => d.s === s).length * OUT), 0);
  const dug = perMinute * DRILLS[DRILL].perMinute / KIND[DRILL].out;
  const total = w.amounts?.length ? Math.round(oreUnder(trunks.flatMap((t) => t.drills))) : undefined;
  return { ok: true, plan: {
    ...(total === undefined ? {} : { oreTotal: total, hours: Math.round(total / dug / 6) / 10 }), others, drill: DRILL,
    belts, drills, poles, standing: planned.filter(isThere).length, output: { position: { x: last.x, y: last.y }, direction: last.direction as Dir }, trunks: n,
    perMinute, notes,
  } };
}

// ---------- which pole ----------

/** The small and medium poles that stand, by "x,y" of their tile. */
const polesAt = (entities: Stand[]) => new Map(entities.filter((e) => e.type === 'electric-pole' && (e.name === POLE || e.name === MEDIUM)).map((e) => [key(Math.floor(e.x), Math.floor(e.y)), e.name]));
/** Planets where no wood grows. */
const TREELESS = ['vulcanus', 'fulgora'];

/**
 * The pole for the n that are still to be built: small when the bag holds them or they can be crafted from it, else medium on
 * the same terms. neither: none of both; the pole is then the one to fetch, medium where no trees grow, and both are named.
 */
export function choosePole(n: number, bag: Map<string, number>, surface: string, recipes: Record<string, Recipe>): { pole: string; neither?: string } {
  const can = (pole: string) => {
    const lack = n - (bag.get(pole) ?? 0), r = recipes[pole];
    if (lack <= 0) return true;
    return !!r && !shortfall(recipes, pole, Math.ceil(lack / (r.results[0]?.amount || 1)), bag, new Set(['crafting'])).short.length;
  };
  const found = [POLE, MEDIUM].find(can);
  if (found) return { pole: found };
  const order = TREELESS.includes(surface) ? [MEDIUM, POLE] : [POLE, MEDIUM];
  const made = (pole: string) => { const r = recipes[pole]; return r ? ` (${r.results[0]?.amount || 1} made of ${r.ingredients.map((i) => `${i.amount} ${i.name}`).join(' and ')})` : ''; };
  return { pole: order[0]!, neither: `not enough poles for this mine in the bag, nor parts to craft them: it takes ${order.map((p) => `${n} ${p}${made(p)}`).join(' or ')}` };
}

// ---------- the look ----------

/** The resources and the buildings in a box that was just shown: what the map and the screen draw there, with the way each part faces. */
export const MINE_LOOK = `local P = game.get_player(A.player)
${CHARTED}local s = P.surface
local area = {{A.x1, A.y1}, {A.x2, A.y2}}
local ways = {[0] = 'north', [4] = 'east', [8] = 'south', [12] = 'west'}
local ore, ents, nature = {}, {}, {}
for _, e in ipairs(s.find_entities_filtered{area = area, type = {'tree', 'simple-entity'}, force = 'neutral'}) do
  if e.minable and shown(e) then
    local b = e.bounding_box
    nature[#nature + 1] = {name = e.name, x = e.position.x, y = e.position.y, x1 = b.left_top.x, y1 = b.left_top.y, x2 = b.right_bottom.x, y2 = b.right_bottom.y}
  end
end
for _, e in ipairs(s.find_entities_filtered{area = area, type = 'resource'}) do
  if shown(e) then ore[#ore + 1] = {math.floor(e.position.x), math.floor(e.position.y), e.name} end
end
for _, e in ipairs(s.find_entities_filtered{area = area, force = P.force}) do
  if e.type ~= 'character' and shown(e) then
    ents[#ents + 1] = {name = e.name, type = e.type, x = e.position.x, y = e.position.y, direction = e.supports_direction and ways[e.direction] or nil,
      underground = e.type == 'underground-belt' and e.belt_to_ground_type or nil}
  end
end
return helpers.table_to_json{ore = ore, ents = ents, nature = nature}`;

/** What the drills in a box on the screen show: the status icon over each. */
export const MINE_DRILLS = `local P = game.get_player(A.player)
${CHARTED}local out = {}
for _, e in ipairs(P.surface.find_entities_filtered{area = {{A.x1, A.y1}, {A.x2, A.y2}}, name = {'electric-mining-drill', 'big-mining-drill'}, force = P.force}) do
  if shown(e) then
    local status = 'unknown'
    for k, v in pairs(defines.entity_status) do if v == e.status then status = k end end
    out[#out + 1] = {x = e.position.x, y = e.position.y, status = status}
  end
end
return helpers.table_to_json(out)`;

// ---------- which plan ----------

/** What a call keeps of its plan, so that the same call again builds exactly that. completes: it was an unfinished mine that stood. */
export type SavedMine = { plan: MinePlan; completes: boolean };
/** say: which kind of drill was taken and why. bigMissing: how many big drills the bag lacks for a new mine that was therefore planned with electric ones. */
export type Choice = { ok: true; plan: MinePlan; mine: MineCase; completes: boolean; say: string[]; bigMissing?: number } | { ok: false; reason: string };

/** The parts of a saved plan that stand now, when it still holds: any of them stands, or nothing else is built on its tiles. */
function standingOf(entities: Stand[], plan: MinePlan): number | null {
  const real = entities.filter((e) => e.type !== 'entity-ghost');
  const n = entriesOf(plan).filter((p) => real.some((e) => e.name === p.name && e.x === p.x && e.y === p.y
    && (!p.direction || e.direction === p.direction) && (!p.underground || e.underground === p.underground))).length;
  if (n) return n;
  const taken = under(real.map((e) => ({ name: e.name, x: e.x, y: e.y, x1: e.x - halfOf(e.name) - 0.4, y1: e.y - halfOf(e.name) - 0.4, x2: e.x + halfOf(e.name) + 0.4, y2: e.y + halfOf(e.name) + 0.4 })), entriesOf(plan));
  return taken.length ? null : 0;
}

/**
 * The same call again builds the plan it made before, part for part. Else an unfinished mine of this ore and output side comes first,
 * whatever the call asks for, with the kind of drill it has; else a new one is planned: of the kind asked for, or else of big drills
 * when the bag holds enough of them (big: how many it holds), of electric ones when not.
 */
export function chooseMine(seen: MineSurvey, o: MineWish, saved?: SavedMine, big = 0): Choice {
  const need = bigFor(o.drills, o.ore), kind: DrillName = o.drill ?? (big >= need || o.ore in HARD ? BIG : ELECTRIC);
  const standing = saved ? standingOf(seen.entities, saved.plan) : null;
  // A plan of the other kind of which nothing stands holds nobody to it.
  if (saved && standing !== null && (standing || saved.plan.drill === kind)) {
    const had = new Set(saved.plan.drills.map((d) => key(d.x, d.y))), patch = patchOf(seen.ore, o.ore, o.at);
    const others = seen.entities.filter((e) => isDrill(e.name) && e.type !== 'entity-ghost' && !had.has(key(e.x, e.y)) && onOre(e).some((k) => patch?.has(k))).length;
    return { ok: true, plan: { ...saved.plan, standing, others, notes: [...saved.plan.notes] }, mine: 'same', completes: saved.completes, say: rate(saved.plan, o) };
  }
  const beside: string[] = [];
  for (const drill of [kind, kind === BIG ? ELECTRIC : BIG] as const) {
    // A call that names electric drills did not plan the big mine that stands: its number says nothing about it.
    const rest = planMine(seen, { ...o, drill, drills: drill === BIG && o.drill === ELECTRIC ? 0 : countFor(drill, o), finish: true });
    if (!rest.ok && rest.odd) beside.push(`assumed: the mine of big mining drills that stands here is finished with an odd number of them, its free place at ${rest.odd} stays empty`);
    if (rest.ok) return { ok: true, plan: rest.plan, mine: 'completed', completes: true, say: drill === kind ? [] : [`it is completed with ${plainName(drill)}, the kind it was begun with`] };
  }
  const plan = (drill: DrillName) => planMine(seen, { ...o, drill, drills: countFor(drill, o) });
  const fresh = plan(kind);
  // Big drills reach far, so beside another ore or on broken ground few places are left: then electric ones may bring more.
  if (kind === BIG && !o.drill && !(o.ore in HARD) && (!fresh.ok || fresh.plan.drills.length < need)) {
    const other = plan(ELECTRIC);
    if (other.ok && (!fresh.ok || other.plan.perMinute > fresh.plan.perMinute)) return { ok: true, plan: other.plan, mine: 'new', completes: false,
      say: [...beside, `electric mining drills used: big ones ${fresh.ok ? `would bring only ${fresh.plan.perMinute} ore a minute here` : `do not fit here (${fresh.reason})`}`] };
  }
  if (!fresh.ok) return fresh;
  const lacks = !o.drill && kind === ELECTRIC;
  return { ok: true, plan: fresh.plan, mine: 'new', completes: false, ...(lacks ? { bigMissing: need - big } : {}),
    say: [...beside, ...(lacks ? [`electric mining drills used: this mine takes ${need} big mining drills, the bag holds ${big}, ${need - big} missing`] : rate(fresh.plan, o))] };
}
/** The tiles that tell which patch a standing drill is on, as "x,y": those it covers, and all that a big one digs, for it may stand beside the ore. */
function onOre(e: Stand): string[] {
  const n = e.name === BIG ? DRILLS[BIG].reach : halfOf(e.name), out: string[] = [];
  for (let dx = -n; dx <= n; dx++) for (let dy = -n; dy <= n; dy++) out.push(key(Math.floor(e.x) + dx, Math.floor(e.y) + dy));
  return out;
}
/** Said when big drills stand for the number asked for. */
function rate(plan: MinePlan, o: MineWish): string[] {
  if (plan.drill !== BIG) return [];
  const n = plan.drills.length, full = o.drills * ORE_PER_MINUTE / (HARD[o.ore] ?? 1) > BELT_PER_MINUTE ? ', all that one output belt carries' : '';
  return [`${n} big mining drills used in place of the ${o.drills} electric ones asked for: ${plan.perMinute} ore a minute${full}, ${n * KIND[BIG].kw} kW`];
}

/** Said whenever a mine holds fewer drills than the call asks for. */
export function shortNote(asked: number, plan: MinePlan, standing: number, completes: boolean): string | null {
  const places = plan.drills.length;
  if (places >= asked) return null;
  const why = completes ? `this mine was completed from the unfinished one that stood, which has places for only ${places}`
    : `only ${places} drill places could be planned on this patch`;
  return `asked for ${asked} drills, ${standing} stand, ${asked - standing} missing: ${why}`;
}

// ---------- the routine ----------

/** A tree or rock: its place and the box it takes up. */
export type Nature = { name: string; x: number; y: number; x1: number; y1: number; x2: number; y2: number };
/** The trees and rocks that stand where an entry goes. */
export function under(nature: Nature[], list: PlanEntry[], margin = 0): Nature[] {
  return nature.filter((t) => list.some((e) => {
    const w = isDrill(e.name) ? halfOf(e.name) + 0.5 : e.name === SPLITTER && (e.direction === 'north' || e.direction === 'south') ? 1 : 0.5;
    const hh = isDrill(e.name) ? halfOf(e.name) + 0.5 : e.name === SPLITTER && (e.direction === 'east' || e.direction === 'west') ? 1 : 0.5;
    return t.x1 < e.x + w + margin && t.x2 > e.x - w - margin && t.y1 < e.y + hh + margin && t.y2 > e.y - hh - margin;
  }));
}

export type MineHands = RouteHands & Pick<Player, 'view'> & { looks: Pick<Looks, 'richness'> };
export type MineOptions = MineWish & { dryRun?: boolean; maxSeconds?: number; signal?: AbortSignal; now?: () => number };
export type MineCheck = {
  /** Drills seen, by status. */ status: Record<string, number>;
  /** Drills that are not working, with where and why. */ wrong: string[];
  /** Items on the output tile, per lane, at that moment. */ output?: Lanes;
};
/** completed: an unfinished mine that stood; same: the mine of an earlier identical call; new: a new one. */
export type MineCase = 'completed' | 'same' | 'new';
type MineSummary = {
  mine?: MineCase; /** The kind of drill of the mine. */ drill?: DrillName; /** Big drills the bag lacked for this mine, which is why it is of electric ones. */ bigMissing?: number;
  output?: { position: Pos; direction: Dir }; drills?: number; trunks?: number; orePerMinute?: number; oreTotal?: number; hours?: number;
  /** Drills standing already: of this mine, and others on the patch. */ drillsThere?: number; cleared: Record<string, number>; needs: Record<string, number>; missing: Record<string, number>;
  placed: Record<string, number>; already: number; failed: Problem[]; built: PlanEntry[]; notes: string[]; check?: MineCheck; seconds: number;
} & Losses;
export type MineResult = ({ ok: true; interrupted?: StopReason; next?: string } & MineSummary) | ({ ok: false; reason: string; next?: string } & MineSummary);
const AGAIN = 'call build_mine again with the same arguments: it keeps what stands';

export async function buildMine(h: MineHands, o: MineOptions): Promise<MineResult> {
  const now = o.now ?? Date.now, started = now(), signal = o.signal ?? runningSignal();
  const deadline = started + (o.maxSeconds ?? MINE_SECONDS) * 1000;
  const b: Built = { placed: {}, already: 0, turned: 0, failed: [], cleared: {}, stop: null };
  const sum: MineSummary = { needs: {}, missing: {}, placed: b.placed, cleared: b.cleared, already: 0, failed: b.failed, built: [], notes: [], seconds: 0 };
  /** Set once there is a plan: the note on a mine smaller than asked, with what stands at the end of the call. */
  let short: (() => string | null) | undefined;
  const done = () => {
    sum.already = b.already; sum.seconds = Math.round((now() - started) / 100) / 10;
    const note = short?.();
    if (note && !sum.notes.includes(note)) sum.notes.unshift(note);
    return sum;
  };
  const fail = (reason: string): MineResult => ({ ok: false, reason, ...done() });
  const stopped = (why: StopReason): MineResult => ({ ok: true, interrupted: why, next: `${STOP_WORDS[why]}: ${AGAIN}`, ...done() });

  const run = async (): Promise<MineResult> => {
    if (!Number.isInteger(o.drills) || o.drills < MIN_DRILLS || o.drills > MAX_DRILLS) return fail(`drills must be a whole number from ${MIN_DRILLS} to ${MAX_DRILLS}`);
    if (!(await h.self()).reach) return fail('no character');
    const closed = await h.closeGui();
    if (!closed.ok) return fail(closed.reason);

    // ----- 1. look and plan -----
    const area = boxAround([o.at, ...(o.to ? [o.to] : [])], LOOK);
    const ground = await lookGround(h, area);
    if (!ground.ok) return fail(ground.reason);
    const gr = ground.ground;
    const seen = await query(h.bridge, MINE_LOOK, { player: h.name, x1: gr.x, y1: gr.y, x2: gr.x + gr.w, y2: gr.y + gr.h });
    const ore = new Map<string, string[]>();
    for (const [x, y, name] of Object.values(seen.ore ?? {}) as [number, number, string][]) ore.set(key(x, y), [...(ore.get(key(x, y)) ?? []), name]);
    const entities = Object.values(seen.ents ?? {}) as Stand[], nature = Object.values(seen.nature ?? {}) as Nature[];
    const patch = patchOf(ore, o.ore, o.at);
    const amounts = patch ? await hoverAmounts(patch, entities, nature) : { seen: [], failed: 0 };
    if (signal?.aborted) return stopped(stopReason(signal)!);
    const memo = `${o.ore}|${Math.round(o.at.x)},${Math.round(o.at.y)}|${o.side}|${o.drills}|${o.to ? at(o.to) : ''}|${o.drill ?? ''}`;
    const saved = h.looks.memory.recall<SavedMine>('mine', memo, { tick: 0, wall: 0 })?.value;
    const stoodDrills = new Set(entities.filter((e) => isDrill(e.name)).map((e) => key(e.x, e.y)));
    const inBag = countFor(BIG, o) - ((await lacking(h, { [BIG]: countFor(BIG, o) }))[BIG] ?? 0);
    const planned = chooseMine({ ground: gr, ore, entities, amounts: amounts.seen }, o, saved, inBag);
    if (!planned.ok) return fail(planned.reason);
    const { plan, completes, mine: which, say } = planned, drill = plan.drill;
    // The pole is chosen by what the bag holds now, also for a remembered plan; a pole that stands stays what it is.
    const stoodPoles = polesAt(entities), nameAt = (p: PlanEntry) => stoodPoles.get(key(Math.floor(p.x), Math.floor(p.y)));
    const newPoles = plan.poles.filter((p) => !nameAt(p)).length, me = await h.self();
    const bag = new Map<string, number>();
    for (const i of [...me.inventory, ...(me.cursor ? [me.cursor] : [])]) bag.set(i.name, (bag.get(i.name) ?? 0) + i.count);
    let recipes: Record<string, Recipe> = {};
    try { recipes = loadGameData().recipes; } catch { /* no game data: only what the bag holds counts */ }
    const choice = newPoles ? choosePole(newPoles, bag, me.surface, recipes) : { pole: POLE };
    plan.poles = plan.poles.map((p) => ({ ...p, name: nameAt(p) ?? choice.pole }));
    const all = entriesOf(plan);
    // Kept as planned: the notes added below are of this call only.
    const keep: SavedMine = { plan: { ...plan, notes: [...plan.notes] }, completes };
    sum.mine = which; sum.drill = drill;
    if (planned.bigMissing) sum.bigMissing = planned.bigMissing;
    plan.notes.unshift(...say);
    if (choice.neither) plan.notes.push(choice.neither);
    short = () => shortNote(countFor(drill, o), plan, plan.drills.filter((e) => stoodDrills.has(key(e.x, e.y))).length + (b.placed[drill] ?? 0), completes);
    if (which === 'completed') plan.notes.unshift('an unfinished mine of this ore and output side stands: it is completed, no new one is started');
    if (patch && !amounts.seen.length) plan.notes.push('the amount of no ore tile could be read: rows are ranked by ore tiles and none is left out as dry');
    else if (amounts.failed) plan.notes.push(`${amounts.failed} of ${amounts.failed + amounts.seen.length} sample tiles showed no amount`);
    Object.assign(sum, { output: plan.output, drills: plan.drills.length, trunks: plan.trunks, orePerMinute: plan.perMinute, oreTotal: plan.oreTotal, hours: plan.hours, notes: plan.notes });
    sum.drillsThere = plan.others + plan.drills.filter((e) => stoodDrills.has(key(e.x, e.y))).length;
    sum.needs = billOf(all);
    const stands = new Set(Object.values(seen.ents ?? {}).map((e: any) => `${e.name}@${e.x},${e.y}`));
    const toBuild = all.filter((e) => !stands.has(`${e.name}@${e.x},${e.y}`));
    sum.missing = await lacking(h, billOf(toBuild));
    if (o.dryRun) return { ok: true, ...done() };
    if (Object.keys(sum.missing).length) return fail(`not started: the bag is short of ${said(sum.missing)}${choice.neither ? `. ${choice.neither}` : ''}`);

    h.looks.memory.remember('mine', memo, keep, { tick: (await h.self()).tick, wall: now() });

    // ----- 2. clear the trees and rocks under the plan, then build: the belts first, so no drill drops on the ground -----
    const trouble = await clear(under(nature, toBuild, CLEAR_MARGIN));
    if (signal?.aborted) return stopped(stopReason(signal)!);
    if (trouble === 'time') return { ok: false, reason: `time ran out while clearing trees and rocks, the mine is not built: ${AGAIN}`, next: AGAIN, ...done() };
    if (trouble) return fail(trouble);
    for (const list of [plan.belts, plan.drills, plan.poles].flatMap((l) => parts(l, 20))) {
      await stepOff(list, all);
      await buildParts(h, list, { deadline, now, signal, into: b, size: 20 });
      if (b.stop?.why === 'interrupted') { sum.built = all; return stopped(b.stop.interrupted!); }
      if (b.stop?.why === 'failed') { sum.built = all; return fail(`${b.stop.reason}. When that is solved, ${AGAIN}`); }
      if (b.stop) { sum.built = all; return { ok: false, reason: `${b.already + Object.values(b.placed).reduce((n, x) => n + x, 0)} of ${all.length} parts stand, the mine is not all built: ${b.stop.reason} (${AGAIN})`, next: AGAIN, ...done() }; }
    }
    sum.built = all;

    // ----- 3. does it run -----
    if (signal?.aborted) return stopped(stopReason(signal)!);
    if ((deadline - now()) / 1000 < 20) return { ok: true, next: 'everything stands, no time left to check it: call build_mine again with the same arguments, it only looks', ...done() };
    sum.check = await check(plan);
    if (signal?.aborted) return stopped(stopReason(signal)!);
    return { ok: true, ...(sum.check.wrong.length ? { next: `the mine stands but ${sum.check.wrong.length} drills do not work: see wrong` } : {}), ...done() };
  };

  /** Hovers a few ore tiles on the map, as a player does to see how rich a patch is. */
  const hoverAmounts = async (patch: Set<string>, entities: Stand[], nature: Nature[]) => {
    const covered = new Set<string>();
    for (const e of entities) { const n = halfOf(e.name); for (let dx = -n; dx <= n; dx++) for (let dy = -n; dy <= n; dy++) covered.add(key(Math.floor(e.x) + dx, Math.floor(e.y) + dy)); }
    // A tree is selected from about two tiles above its foot and one beside it, so those tiles show the tree, not the ore.
    for (const t of nature) for (let x = Math.floor(t.x1) - 1; x < t.x2 + 1; x++) for (let y = Math.floor(t.y1) - 2; y < t.y2; y++) covered.add(key(x, y));
    const out: { seen: Sample[]; failed: number } = { seen: [], failed: 0 };
    const from = now();
    for (const tile of sampleTiles(patch, covered)) {
      if (signal?.aborted || now() > deadline || now() - from >= HOVER_MS) break;
      const r = await h.looks.richness({ resource: o.ore, centroid: tile });
      if (r.ok) out.seen.push({ x: Math.floor(r.value.position.x), y: Math.floor(r.value.position.y), amount: r.value.amount });
      else out.failed++;
    }
    return out;
  };

  /** Mines the trees and rocks in the way, nearest first. 'time' when the time ends, a reason when the character is gone. */
  const clear = async (list: Nature[]): Promise<string | null> => {
    for (let left = list, missed = 0; left.length;) {
      if (signal?.aborted) return null;
      if (now() > deadline - 5000) return 'time';
      const me = (await h.self()).position;
      left.sort((a, z) => Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(z.x - me.x, z.y - me.y));
      const t = left.shift()!;
      const r = await h.mine({ name: t.name, position: { x: t.x, y: t.y } });
      addLosses(sum, r);
      if (r.ok) { b.cleared[t.name] = (b.cleared[t.name] ?? 0) + 1; missed = 0; continue; }
      if (r.reason === 'no character') return r.reason;
      // Left standing, it shows when the entry above it is built, which names it.
      sum.notes.push(`${t.name} at ${at(t)} was not cleared: ${r.reason}`);
      if (++missed >= 5) return null;
    }
    return null;
  };

  /**
   * build_plan judges a place before it walks, and a body standing in it refuses the whole part ("no ore under it"): so leave the
   * footprints of the next part first, for a spot that no drill of the plan covers.
   */
  const stepOff = async (list: PlanEntry[], all: PlanEntry[]) => {
    const inside = (p: Pos, e: PlanEntry) => { const half = (isDrill(e.name) ? halfOf(e.name) + 0.5 : e.name === SPLITTER ? 1 : 0.5) + 0.35; return Math.abs(p.x - e.x) < half && Math.abs(p.y - e.y) < half; };
    const solid = list.filter((e) => e.name !== BELT && e.name !== UNDER);
    const me = (await h.self()).position;
    if (!solid.some((e) => inside(me, e))) return;
    const spots: Pos[] = [];
    for (let dx = -10; dx <= 10; dx++) for (let dy = -10; dy <= 10; dy++) {
      const p = { x: Math.floor(me.x) + dx + 0.5, y: Math.floor(me.y) + dy + 0.5 };
      if (!all.some((e) => isDrill(e.name) && inside(p, e)) && !solid.some((e) => inside(p, e))) spots.push(p);
    }
    for (const p of spots.sort((a, z) => Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(z.x - me.x, z.y - me.y)).filter((_, i) => i % 5 === 0).slice(0, 3)) {
      if ((await h.walkTo(p, 0.4, 15000)).ok) return;
    }
  };

  /** Walks past the drills and reads what each shows while it is on the screen, then the output tile. */
  const check = async (plan: MinePlan): Promise<MineCheck> => {
    const out: MineCheck = { status: {}, wrong: [] };
    const left = new Map(plan.drills.map((d) => [key(d.x, d.y), d]));
    const read = async () => {
      const v = viewRect(h as unknown as Player, await h.view());
      const box: Box = { left_top: { x: v.left_top.x + 1, y: v.left_top.y + 1 }, right_bottom: { x: v.right_bottom.x - 1, y: v.right_bottom.y - 1 } };
      const rows = Object.values(await query(h.bridge, MINE_DRILLS, { player: h.name, x1: box.left_top.x, y1: box.left_top.y, x2: box.right_bottom.x, y2: box.right_bottom.y })) as { x: number; y: number; status: string }[];
      const poles = Object.values((await query(h.bridge, MINE_LOOK, { player: h.name, x1: box.left_top.x - 4, y1: box.left_top.y - 4, x2: box.right_bottom.x + 4, y2: box.right_bottom.y + 4 })).ents ?? {}) as Stand[];
      for (const r of rows) {
        const d = left.get(key(r.x, r.y));
        if (!d) continue;
        left.delete(key(r.x, r.y));
        out.status[r.status] = (out.status[r.status] ?? 0) + 1;
        // Full: the output belt backs up because nothing takes from it yet. The mine is not at fault.
        if (r.status === 'working' || r.status === 'waiting_for_space_in_destination') continue;
        const way = vec(d.direction!), off = halfOf(d.name) + 1, drop = { x: d.x + off * way.x, y: d.y + off * way.y };
        let why = `drill at ${at(d)} (drops at ${at(drop)}): ${r.status}`;
        if (r.status === 'no_power') {
          const near = poles.filter((p) => p.type === 'electric-pole').map((p) => ({ p, d: Math.hypot(p.x - d.x, p.y - d.y) })).sort((a, z) => a.d - z.d)[0];
          why += near ? `, nearest pole at ${at(near.p)}, ${Math.round(near.d * 10) / 10} tiles off: is it on a live network?` : ', no pole in sight';
        }
        out.wrong.push(why);
      }
    };
    const near = async (p: Pos) => {
      const me = (await h.self()).position;
      if (Math.abs(p.x - me.x) <= 6 && Math.abs(p.y - me.y) <= 4) return true;
      for (const [dx, dy] of [[0, 4], [0, -4], [5, 0], [-5, 0]]) if ((await h.walkTo({ x: p.x + dx, y: p.y + dy }, 2, 20000)).ok) return true;
      return false;
    };
    await read();
    while (left.size && !signal?.aborted && now() < deadline - 10_000) {
      const [k, d] = left.entries().next().value!;
      await near(d);
      await read();
      if (left.delete(k)) out.wrong.push(`drill at ${at(d)} could not be seen`);
    }
    if (left.size) out.wrong.push(`${left.size} drills were not looked at`);
    if (!signal?.aborted && now() < deadline - 10_000 && await near(plan.output.position)) out.output = (await lanesAt(h, [plan.output.position]))[0];
    return out;
  };

  let r: MineResult;
  try { r = await run(); } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    r = e instanceof Cancelled ? stopped(stopReason(signal) ?? e.why) : fail(/no character|character is nil|nil value/i.test(m) ? 'no character' : `error: ${m}`);
  }
  try { await h.releaseAll(); } catch (e) { r = fail(`could not release the keys: ${(e as Error).message}`); }
  return r;
}
