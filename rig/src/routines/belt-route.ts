// Routine route_belt (plain code, no model): finds a way for a belt over the charted land and builds it. routeBelt is the pure part: a
// shortest path on a tile grid that prefers few turns, goes round what stands there and dives under it with an underground pair when that
// is allowed. lookGround reads the grid (charted land only, after the map was opened there), layRoute builds the path with buildPlan.
// Pre: the belts in the bag, a character. Post (ok): every tile of the path holds its belt, read back. The path is remembered by its two
// ends, so the same call again finishes or repairs it. Expected situations come back as a result, never a throw.
import { Cancelled, STOP_WORDS, runningSignal, stopReason, type StopReason } from '../cancel.ts';
import type { Player } from '../player.ts';
import { viewRect, type Looks } from '../looks.ts';
import { areaWords, AREAS_BUILD_MS, demolisherAreas, inAreas, type Areas } from '../demolishers.ts';
import { CHARTED, query, type Box, type Pos } from '../senses.ts';
import { beltsAt, centre, DIR_NUM, DIRS, dirOf, laneIn, NOT_CHARTED, opposite, protos, tileOf, vec, type BeltAt, type Dir } from '../build.ts';
import type { Mend } from './belt-guard.ts';
import { crossesSaid, reservedGround, tellCrossing, TOLD } from './reserved.ts';
import { besideSaid, endsBeside, KIND } from './base-plan.ts';
import { readTile } from './pipe-route.ts';
import { buildPlan, IDLE_MS, MAX_ENTRIES, type PlanEntry, type PlanHands, type PlanResult, type Problem } from './build-plan.ts';

export const ROUTE_BELT = { name: 'route_belt', version: 8 } as const;
export const BELT = 'transport-belt', UNDER = 'underground-belt';

// ---------- the grid ----------

/** What a tile means to a belt, as bits. */
export const TAKEN = 1; // no belt on the surface
export const UNDER_NS = 2, UNDER_EW = 4; // an underground belt runs or ends here on that axis: another one on the same axis would join it
/** For a pipe only (it never meets BELTS): free, but a plain pipe here would join something beside it. A pipe-to-ground stands here. */
export const BESIDE = 16;
export const NATURAL = 8; // a tree or rock: can be cleared, so it costs a little
export const ORE = 32; // ore lies here and nothing else: drills go there, so a belt passes by when it can
export const BELTS = 16; // a belt, underground or splitter stands here (with TAKEN): a belt that faces it would feed it
/** Not on the map: nothing is known, neither above nor below. */
export const UNKNOWN = TAKEN | UNDER_NS | UNDER_EW;
/** Lava: nothing stands on it, and no underground belt or pipe connects under it (underground_collision_mask in the game's data). Under water they do. */
export const LAVA = UNKNOWN | NATURAL;
/** A rectangle of tiles; everything outside it is UNKNOWN. */
export type Ground = { x: number; y: number; w: number; h: number; cells: Uint8Array; /** Standing underground ends beside the last tile (read only for join). */ unders?: BeltAt[];
  /** The areas of living demolishers, when some of these tiles lie in one: those are TAKEN. */ guarded?: Areas };
export const groundOf = (x: number, y: number, w: number, h: number): Ground => ({ x, y, w, h, cells: new Uint8Array(w * h) });
export const cellAt = (g: Ground, t: Pos): number => {
  const cx = t.x - g.x, cy = t.y - g.y;
  return cx < 0 || cy < 0 || cx >= g.w || cy >= g.h ? UNKNOWN : g.cells[cy * g.w + cx];
};
export const mark = (g: Ground, t: Pos, bits: number): void => {
  const cx = t.x - g.x, cy = t.y - g.y;
  if (cx >= 0 && cy >= 0 && cx < g.w && cy < g.h) g.cells[cy * g.w + cx] |= bits;
};
export const copyGround = (g: Ground): Ground => ({ ...g, cells: g.cells.slice() });

// ---------- the path ----------

export type RouteOptions = {
  /** Most tiles an underground pair may pass under (4 for the basic belt); 0 or absent: stay on the surface. */
  underground?: number;
  /** The way items already travel when they reach `from`. */
  arrive?: Dir;
  /** The way the last belt faces. Default: the way the run was going. */
  endDirection?: Dir;
  /** The last belt may face a standing belt and so feed it, from the side or from behind. */
  join?: boolean;
  /** guideSteps to the same last tile on the same ground: the search then goes there straight, however far the way round is. */
  guide?: Int32Array;
  /** A pipe instead of a belt: pipe and pipe-to-ground, pairs preferred at any length, single pipes at both ends. underground is then
   *  the most tiles a pipe pair passes under. */
  pipe?: boolean;
  /** Pipe only: what the first and the last tile allow (PipeEndRule); absent: a single pipe stands there. */
  first?: PipeEndRule;
  last?: PipeEndRule;
};
/** dive: the ways a pipe-to-ground on that end may run so that its mouth meets what is to be joined (first tile: away from it, last: towards
 *  it). tight: a plain pipe there would join something foreign, so it must be a pipe-to-ground. */
export type PipeEndRule = { dive: Dir[]; tight: boolean };
export type Route = {
  ok: true;
  /** In the order items travel, ready for buildPlan. */
  entities: PlanEntry[];
  /** Tiles from end to end, those passed underground included. */
  length: number; turns: number; undergrounds: number;
  bill: Record<string, number>;
  cost: number;
  /** The tile of the standing belt the last belt feeds (only with join), and the way the last belt faces. */
  joins?: Pos & { direction: Dir };
};
export type NoRoute = { ok: false; reason: string; at?: Pos; /** The end that something takes, or that is kept free. */ taken?: 'first' | 'last'; /** The tile nearest the goal that the search came to and could not use. */ blocked?: Pos };

// Costs in tiles of belt. A turn is worth a detour of 2, a dive one of 8 (two undergrounds cost as much iron as about ten belts), a tree one of 4.
const TURN = 2, DIVE = 8, CLEAR = 4, ON_ORE = 8;
// A pipe pair costs the same however far it goes, so the longest one wins, and a pair beats as many pipes as it spans.
const PIPE_DIVE = 3;
export const PIPE = 'pipe', PIPE_UNDER = 'pipe-to-ground';

// A search knows only the standing belts, so a path may use one of its own tiles twice, or put an underground between the two ends of
// another pair on the same axis. Such a path is searched for again without the offending step, this many times.
const RETRIES = 12;
type Banned = { states: Set<number>; dives: Set<string> };

/** The first step of a path that clashes with an earlier part of it, or null. */
function clash(states: number[], w: number): { state: number } | { dive: string } | null {
  const tiles = new Set<number>();
  for (const s of states) {
    if (tiles.has(s >> 3)) return { state: s };
    tiles.add(s >> 3);
  }
  // [index of the entrance in states, its exit follows it]
  const pairs = states.flatMap((s, i) => (i && s & 1 ? [i - 1] : []));
  for (const i of pairs) {
    const a = states[i] >> 3, b = states[i + 1] >> 3, ns = (states[i + 1] >> 1) % 2 === 0;
    const line = (c: number) => (ns ? c % w : Math.floor(c / w)), along = (c: number) => (ns ? Math.floor(c / w) : c % w);
    for (const j of pairs) {
      if (i === j || ((states[j + 1] >> 1) % 2 === 0) !== ns) continue;
      const inside = [states[j] >> 3, states[j + 1] >> 3].some((c) => line(c) === line(a) && (along(c) - along(a)) * (along(c) - along(b)) < 0);
      if (inside) { const k = Math.max(i, j); return { dive: `${states[k] >> 3}>${states[k + 1] >> 3}` }; }
    }
  }
  return null;
}

/** The tile in front of `from` facing d when a belt stands there: the belt on `from` would feed it. build_plan asks the same. */
export const beltAhead = (ground: Ground, from: Pos, d: Dir): Pos | undefined => { const t = { x: from.x + vec(d).x, y: from.y + vec(d).y }; return cellAt(ground, t) & BELTS ? t : undefined; };
export const feedsSaid = (tiles: Pos[]): string => `the last belt would feed the standing belt at ${tiles.map((t) => `${t.x},${t.y}`).join(' and ')}: pass join true to join it, or end elsewhere`;

/** Work in small steps, so that who runs it can let other work go on in between. */
export type Steps<T> = Generator<void, T>;
/** Runs it to its end in one go. */
export function atOnce<T>(steps: Steps<T>): T { for (;;) { const r = steps.next(); if (r.done) return r.value; } }
/** Tiles a search looks at in one step: a few milliseconds. */
const STEP_TILES = 8192;

/** The cheapest belt path from one tile to another, both ends included. Pure: the same ground gives the same path. It never uses a tile
 *  twice, never pairs its undergrounds wrongly, and feeds a standing belt only with join. */
export const routeBelt = (from: Pos, to: Pos, ground: Ground, o: RouteOptions = {}): Route | NoRoute => atOnce(routeSteps(from, to, ground, o));
export function* routeSteps(from: Pos, to: Pos, ground: Ground, o: RouteOptions = {}): Steps<Route | NoRoute> {
  const banned: Banned = { states: new Set(), dives: new Set() };
  for (let i = 0; i <= RETRIES; i++) {
    const r = yield* search(from, to, ground, o, banned);
    if (!('clash' in r)) return r;
    if ('state' in r.clash) banned.states.add(r.clash.state); else banned.dives.add(r.clash.dive);
  }
  return { ok: false, reason: 'no way found that does not run into itself: lay it in stretches' };
}

/** For every tile the least that a belt from there to `to` costs, turns left out, plus 1; 0: no way at all. A way there and one back are the same tiles,
 *  so it also tells what can be reached from `to`. One look at each tile, not at every way of arriving on it as in the search. */
export function* guideSteps(to: Pos, ground: Ground, max: number): Steps<Int32Array> {
  const { w, h, cells } = ground, out = new Int32Array(w * h), x0 = to.x - ground.x, y0 = to.y - ground.y;
  if (x0 < 0 || y0 < 0 || x0 >= w || y0 >= h) return out;
  const span = max + 2 + DIVE + CLEAR + ON_ORE, ring: number[][] = Array.from({ length: span }, () => []); // by cost, round and round
  const extra = (c: number) => (c & NATURAL ? CLEAR : 0) + (c & ORE ? ON_ORE : 0);
  const DX = [0, 1, 0, -1], DY = [-1, 0, 1, 0];
  out[y0 * w + x0] = 1;
  ring[1 % span]!.push(y0 * w + x0);
  let n = 0;
  for (let c = 1, idle = 0; idle < span; c++) {
    const now = ring[c % span]!;
    if (!now.length) { idle++; continue; }
    idle = 0;
    for (const cell of now) {
      if (out[cell] !== c) continue; // a cheaper way was found meanwhile
      if (!(++n % (STEP_TILES * 2))) yield;
      const x = cell % w, y = (cell - x) / w, enter = extra(cells[cell]);
      for (let d = 0; d < 4; d++) {
        const axis = d % 2 ? UNDER_EW : UNDER_NS;
        for (let k = 1; k <= max + 1; k++) {
          const nx = x + DX[d] * k, ny = y + DY[d] * k;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) break;
          const t = ny * w + nx;
          if (!(cells[t] & TAKEN) && (k === 1 || !((cells[t] | cells[cell]) & axis))) {
            const cost = c + enter + (k === 1 ? 1 : k + DIVE);
            if (!out[t] || cost < out[t]) { out[t] = cost; ring[cost % span]!.push(t); }
          }
          if (cells[t] & axis) break;
        }
      }
    }
    ring[c % span] = [];
  }
  return out;
}

function* search(from: Pos, to: Pos, ground: Ground, o: RouteOptions, banned: Banned): Steps<Route | NoRoute | { clash: NonNullable<ReturnType<typeof clash>> }> {
  const A = tileOf(from), B = tileOf(to), { w, h, cells } = ground;
  /** The standing belt a last belt on B facing d would feed, when that is not asked for or is. */
  const ahead = (d: Dir): Pos | undefined => beltAhead(ground, B, d);
  /** The underground end a last belt on B facing d would run into from the side: that shuts a lane, so no path ends like that. */
  const sideInto = (d: Dir): BeltAt | undefined => ground.unders?.find((u) => Math.floor(u.x) === B.x + vec(d).x && Math.floor(u.y) === B.y + vec(d).y && !!u.end && laneIn(u.end, u.direction, d) !== null);
  const shut = (u: BeltAt): NoRoute => {
    const t = tileOf(u), back = vec(u.direction);
    const instead = u.end === 'input' ? `end on the tile behind it, ${t.x - back.x},${t.y - back.y}, with end_direction ${u.direction}` : 'feed a plain belt past it instead';
    return { ok: false, reason: `the last belt would run into the side of the underground at ${t.x},${t.y}, where only one lane enters: ${instead}`, at: t };
  };
  const feeds = (t: Pos): NoRoute => ({ ok: false, reason: feedsSaid([t]), at: t });
  if (!o.join && o.endDirection && ahead(o.endDirection)) return feeds(ahead(o.endDirection)!);
  for (const [t, what] of [[A, 'first'], [B, 'last']] as const) {
    const c = cellAt(ground, t);
    if (c === UNKNOWN) return { ok: false, reason: `the ${what} tile ${t.x},${t.y} is ${NOT_CHARTED}`, at: t };
    if (ground.guarded && inAreas(ground.guarded, centre(t))) return { ok: false, reason: `the ${what} tile ${t.x},${t.y} lies in ${areaWords(ground.guarded, centre(t))}`, at: t };
    if (c & BELTS) return { ok: false, reason: `a belt stands already on the ${what} tile ${t.x},${t.y}: ${what === 'first' ? 'to carry that belt on, start on the free tile just after its last belt' : 'to feed it, end on the free tile just before it, with join true and end_direction towards it'}`, at: t };
    if (c & TAKEN) return { ok: false, reason: `the ${what} tile ${t.x},${t.y} is taken`, at: t, taken: what };
  }
  if (A.x === B.x && A.y === B.y) {
    if (o.first?.tight) return { ok: false, reason: `no way for a pipe on ${A.x},${A.y}: a single pipe there would join another fluid`, blocked: A };
    const direction = o.endDirection ?? o.arrive ?? 'east';
    if (o.arrive && direction === opposite(o.arrive)) return { ok: false, reason: 'the last belt would face back the way the items come', at: B };
    const t = o.pipe ? undefined : ahead(direction);
    if (t && !o.join) return feeds(t);
    const u = sideInto(direction);
    if (u) return shut(u);
    if (o.pipe) return { ok: true, entities: [{ name: PIPE, ...centre(A) }], length: 1, turns: 0, undergrounds: 0, bill: { [PIPE]: 1 }, cost: 1 };
    return { ok: true, entities: [{ name: BELT, ...centre(A), direction }], length: 1, turns: 0, undergrounds: 0, bill: { [BELT]: 1 }, cost: 1, ...(t ? { joins: { ...t, direction } } : {}) };
  }
  const max = o.underground ?? 0;
  const DX = [0, 1, 0, -1], DY = [-1, 0, 1, 0]; // in the order of DIRS
  const axis = [UNDER_NS, UNDER_EW, UNDER_NS, UNDER_EW];
  const bx = B.x - ground.x, by = B.y - ground.y;
  const goal = by * w + bx, end = o.endDirection ? DIRS.indexOf(o.endDirection) : -1;
  // A state is a tile, the way items arrive on it, and whether it is the far end of a dive (it can only go straight on).
  const N = w * h * 8;
  const cost = new Int32Array(N), prev = new Int32Array(N), done = new Uint8Array(N); // cost 0: not seen yet; prev is one more than the state, 0: none
  const heap = new Heap();
  const perTile = o.pipe && max ? Math.min(1, PIPE_DIVE / (max + 2)) : 1; // the estimate must not exceed what a tile can cost
  const guide = o.guide, left = (x: number, y: number) => (guide ? guide[y * w + x] - 1 : (Math.abs(x - bx) + Math.abs(y - by)) * perTile);
  let fed: Pos | undefined; // an arrival at the end that was refused because it would feed a standing belt
  let sided: BeltAt | undefined; // the same, because it would run into the side of an underground
  const push = (cell: number, d: number, dived: number, c: number, p: number, x: number, y: number) => {
    const s = (cell * 4 + d) * 2 + dived;
    if ((cost[s] && c >= cost[s]) || (guide && !guide[cell]) || (cell === goal && end >= 0 && (end === (d + 2) % 4 || (dived && end !== d)))) return;
    if (banned.states.has(s) || (o.pipe && cell === goal && (dived ? !o.last?.dive.includes(DIRS[d]) : o.last?.tight))) return;
    if (cell === goal && !o.join && !o.pipe) { const t = ahead(DIRS[end >= 0 ? end : d]); if (t) { fed = t; return; } }
    if (cell === goal) { const u = sideInto(DIRS[end >= 0 ? end : d]); if (u) { sided = u; return; } }
    cost[s] = c; prev[s] = p + 1;
    heap.push(c + left(x, y) + (cell === goal && end >= 0 && end !== d ? TURN : 0), s);
  };
  const ax = A.x - ground.x, ay = A.y - ground.y, first = ay * w + ax;
  const starts = o.arrive ? [DIRS.indexOf(o.arrive)] : [0, 1, 2, 3];
  for (const d of starts) { const s = (first * 4 + d) * 2; cost[s] = 1; heap.push(1 + left(ax, ay), s); }
  let last = -1, looked = 0;
  while (heap.size) {
    if (!(++looked % STEP_TILES)) yield;
    const s = heap.pop();
    if (done[s]) continue;
    done[s] = 1;
    const dived = s & 1, d = (s >> 1) & 3, cell = s >> 3;
    if (cell === goal) { last = s; break; }
    const x = cell % w, y = (cell - x) / w, c = cost[s];
    // a pipe tile that may not hold a plain pipe: the only way on from it is a pipe-to-ground pair
    const tight = !!o.pipe && !dived && (cell === first ? !!o.first?.tight : !!(cells[cell] & BESIDE));
    for (let q = 0; q < 4 && !tight; q++) {
      if (q === (d + 2) % 4 || (dived && q !== d) || (cell === first && !o.arrive && q !== d)) continue;
      const nx = x + DX[q], ny = y + DY[q];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const n = ny * w + nx;
      if (!(cells[n] & TAKEN)) push(n, q, 0, c + 1 + (q !== d ? TURN : 0) + (cells[n] & NATURAL ? CLEAR : 0) + (cells[n] & ORE ? ON_ORE : 0), s, nx, ny);
    }
    // A dive goes on the way the items arrive: an entrance fed from the side takes only one lane. The first tile qualifies when it is known what feeds it.
    if (max < 1 || dived || (cell === first && (o.pipe ? !o.first?.dive.includes(DIRS[d]) : !o.arrive)) || (cells[cell] & axis[d])) continue;
    for (let k = 1; k <= max + 1; k++) {
      const nx = x + DX[d] * k, ny = y + DY[d] * k;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) break;
      const n = ny * w + nx;
      if (cells[n] & axis[d]) break;
      if (k >= 2 && !(cells[n] & TAKEN) && !banned.dives.has(`${cell}>${n}`)) push(n, d, 1, c + (o.pipe ? PIPE_DIVE : k + DIVE) + (cells[n] & NATURAL ? CLEAR : 0) + (cells[n] & ORE ? ON_ORE : 0), s, nx, ny);
    }
  }
  if (last < 0 && fed) return feeds(fed);
  if (last < 0 && sided) return shut(sided);
  if (last < 0 && o.pipe) {
    // what stopped it: of the tiles beside those reached, the one nearest the goal that is taken or lets only a pipe-to-ground stand
    let blocked: Pos | undefined, least = Infinity;
    for (let s = 0; s < N; s++) {
      if (!done[s]) continue;
      const cell = s >> 3, x = cell % w, y = (cell - x) / w;
      for (let q = 0; q < 4; q++) {
        const nx = x + DX[q], ny = y + DY[q], far = Math.abs(nx - bx) + Math.abs(ny - by);
        if (far && far < least && nx >= 0 && ny >= 0 && nx < w && ny < h && cells[ny * w + nx] & (TAKEN | BESIDE)) { least = far; blocked = { x: ground.x + nx, y: ground.y + ny }; }
      }
    }
    return { ok: false, reason: `no way for a belt from ${A.x},${A.y} to ${B.x},${B.y}${max ? '' : ' on the surface: allow undergrounds'}${ground.guarded ? '; the areas of living demolishers in between (red on the map) are not built on' : ''}`, ...(blocked ? { blocked } : {}) };
  }
  if (last < 0) return { ok: false, reason: `no way for a belt from ${A.x},${A.y} to ${B.x},${B.y}${max ? '' : ' on the surface: allow undergrounds'}${ground.guarded ? '; the areas of living demolishers in between (red on the map) are not built on' : ''}` };

  const states: number[] = [];
  for (let s = last; s >= 0; s = prev[s] - 1) states.push(s);
  states.reverse();
  const bad = clash(states, w);
  if (bad) return { clash: bad };
  const entities: PlanEntry[] = [];
  let turns = 0, undergrounds = 0;
  states.forEach((s, i) => {
    const cell = s >> 3, x = cell % w, at = { x: ground.x + x + 0.5, y: ground.y + (cell - x) / w + 0.5 };
    const next = states[i + 1], arrive = (s >> 1) & 3;
    const out = next === undefined ? (end >= 0 ? end : arrive) : (next >> 1) & 3;
    if (i > 0 && out !== arrive) turns++;
    const dives = next !== undefined && (next & 1) === 1;
    if (dives) undergrounds++;
    if (o.pipe) { // a pipe-to-ground faces its open mouth: back along the way at the entrance, on along it at the exit
      entities.push(dives ? { name: PIPE_UNDER, ...at, direction: opposite(DIRS[out]) } : s & 1 ? { name: PIPE_UNDER, ...at, direction: DIRS[arrive] } : { name: PIPE, ...at });
      return;
    }
    entities.push({ name: dives || s & 1 ? UNDER : BELT, ...at, direction: DIRS[out], ...(dives ? { underground: 'input' as const } : s & 1 ? { underground: 'output' as const } : {}) });
  });
  let length = 1;
  for (let i = 1; i < entities.length; i++) length += Math.abs(entities[i].x - entities[i - 1].x) + Math.abs(entities[i].y - entities[i - 1].y);
  const out = entities[entities.length - 1].direction, t = out && !o.pipe ? ahead(out) : undefined;
  return { ok: true, entities, length, turns, undergrounds, bill: billOf(entities), cost: cost[last], ...(t && out ? { joins: { ...t, direction: out } } : {}) };
}

/** Items a list of entities needs: every entity here is placed by the item of its name. */
export function billOf(list: { name: string }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of list) out[e.name] = (out[e.name] ?? 0) + 1;
  return out;
}

/** A binary heap of (key, state); equal keys come out in no particular but fixed order. */
class Heap {
  private readonly keys: number[] = [];
  private readonly vals: number[] = [];
  get size() { return this.keys.length; }
  push(k: number, v: number): void {
    const { keys, vals } = this;
    let i = keys.length;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= k) break;
      keys[i] = keys[p]; vals[i] = vals[p]; i = p;
    }
    keys[i] = k; vals[i] = v;
  }
  pop(): number {
    const { keys, vals } = this;
    const out = vals[0], k = keys.pop()!, v = vals.pop()!, n = keys.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= k) break;
        keys[i] = keys[c]; vals[i] = vals[c]; i = c;
      }
      keys[i] = k; vals[i] = v;
    }
    return out;
  }
}

// ---------- the look ----------

// One base-36 digit a tile (the bits above; ore only where it stands alone or with the first two), a string a row. Tiles in front of a standing belt's end, and tiles an inserter or drill takes from
// or drops on, count as taken: a new belt there would mix with it. Cliffs are asked by the build check, tile by tile.
export const GROUND = `local P = game.get_player(A.player)
${CHARTED}local s = P.surface
local X, Y, W, H = A.x, A.y, A.w, A.h
local c = {}
for i = 1, W * H do c[i] = 0 end
local function set(x, y, b)
  if x >= X and y >= Y and x < X + W and y < Y + H then local i = (y - Y) * W + (x - X) + 1 c[i] = bit32.bor(c[i], b) end
end
local function tile(p, b) set(math.floor(p.x or p[1]), math.floor(p.y or p[2]), b) end
-- Where a belt, drill or inserter drops: taken for a belt passing by, but just the place to begin one that carries those items on.
local free = {}
for _, p in ipairs(A.free or {}) do free[p.x .. ',' .. p.y] = true end
local function drop(x, y) if not (A.start and x == A.start.x and y == A.start.y) and not free[x .. ',' .. y] then set(x, y, 1) end end
local area = {{X, Y}, {X + W, Y + H}}
-- For a pipe (A.fluid): the tiles beside anything with a fluid box are taken, except the two ends, which are there to join.
local beside = {}
local function isOwn(e) for _, p in ipairs(A.own or {}) do if p.x == math.floor(e.position.x) and p.y == math.floor(e.position.y) then return true end end return false end
local function isEnd(x, y) for _, p in ipairs(A.ends or {}) do if p.x == x and p.y == y then return true end end return false end
for _, t in ipairs(s.find_tiles_filtered{area = area, collision_mask = 'player'}) do set(math.floor(t.position.x), math.floor(t.position.y), 1) end
-- Shallow water and wetland let a player walk and nothing be built: they have water_tile only. A pair still passes over them.
for _, t in ipairs(s.find_tiles_filtered{area = area, collision_mask = 'water_tile'}) do set(math.floor(t.position.x), math.floor(t.position.y), 1) end
for _, t in ipairs(s.find_tiles_filtered{area = area, collision_mask = 'lava_tile'}) do set(math.floor(t.position.x), math.floor(t.position.y), 15) end
local skip = {resource = true, ['item-entity'] = true, corpse = true, ['character-corpse'] = true, ['entity-ghost'] = true, ['tile-ghost'] = true, fish = true, character = true}
local step = {[0] = {0, -1}, [4] = {1, 0}, [8] = {0, 1}, [12] = {-1, 0}}
for _, e in ipairs(s.find_entities_filtered{area = A.fluid and {{X - 1, Y - 1}, {X + W + 1, Y + H + 1}} or area}) do
  local m = e.prototype.collision_mask
  if not skip[e.type] and m and next(m.layers) and shown(e) then
    local b = e.bounding_box
    local x0, y0, x1, y1 = math.floor(b.left_top.x + 0.1), math.floor(b.left_top.y + 0.1), math.ceil(b.right_bottom.x - 0.1) - 1, math.ceil(b.right_bottom.y - 0.1) - 1
    if e.type == 'cliff' then
      for x = x0 - 1, x1 + 1 do for y = y0 - 1, y1 + 1 do
        if charted(x, y) and not s.can_place_entity{name = A.belt, position = {x + 0.5, y + 0.5}, force = P.force, build_check_type = defines.build_check_type.manual} then set(x, y, 1) end
      end end
    else
      local natural = e.minable and (e.type == 'tree' or e.type == 'simple-entity') and e.force.name == 'neutral'
      local belt = e.type == 'transport-belt' or e.type == 'splitter' or e.type == 'underground-belt'
      for x = x0, x1 do for y = y0, y1 do set(x, y, natural and 8 or ((belt and not A.fluid) and 17 or 1)) end end
      if A.fluid and e.fluids_count > 0 and not isOwn(e) then
        for x = x0, x1 do for y = y0, y1 do
          for _, q in pairs(step) do if not isEnd(x + q[1], y + q[2]) then beside[#beside + 1] = {x + q[1], y + q[2]} end end
        end end
      end
      -- a standing pipe-to-ground owns the line behind it as far as a pair reaches
      if A.fluid and e.type == 'pipe-to-ground' and step[e.direction] then
        local q = step[e.direction]
        for k = 0, A.reach do set(math.floor(e.position.x) - q[1] * k, math.floor(e.position.y) - q[2] * k, q[1] == 0 and 2 or 4) end
      end
      local d = not A.fluid and step[e.direction]
      if d and (e.type == 'transport-belt' or e.type == 'splitter' or (e.type == 'underground-belt' and e.belt_to_ground_type == 'output')) then
        for x = x0, x1 do for y = y0, y1 do drop(x + d[1], y + d[2]) end end
      end
      if e.type == 'inserter' then tile(e.pickup_position, 1) drop(math.floor(e.drop_position.x), math.floor(e.drop_position.y)) end
      if e.type == 'mining-drill' and not A.fluid then drop(math.floor(e.drop_position.x), math.floor(e.drop_position.y)) end
      if e.type == 'underground-belt' and e.name == A.under and d then
        local b2 = d[1] == 0 and 2 or 4
        tile(e.position, b2)
        local n = e.underground_belt_neighbour
        if n then
          for x = math.floor(math.min(e.position.x, n.position.x)), math.floor(math.max(e.position.x, n.position.x)) do
            for y = math.floor(math.min(e.position.y, n.position.y)), math.floor(math.max(e.position.y, n.position.y)) do set(x, y, b2) end
          end
        end
      end
    end
  end
end
for _, b in ipairs(beside) do set(b[1], b[2], 16) end
if A.ore then
  for _, e in ipairs(s.find_entities_filtered{area = area, type = 'resource'}) do
    local x, y = math.floor(e.position.x), math.floor(e.position.y)
    if x >= X and y >= Y and x < X + W and y < Y + H then local i = (y - Y) * W + (x - X) + 1 if c[i] < 4 then c[i] = bit32.bor(c[i], 32) end end
  end
end
local rows = {}
-- '7' says not charted. A taken tile that pipe or belt pairs run under on both axes has the same three bits: it gets 8 too.
for i = 1, W * H do if c[i] == 7 then c[i] = 15 end end
for y = 0, H - 1 do
  local r = {}
  for x = 0, W - 1 do r[x + 1] = charted(X + x, Y + y) and string.format('%c', (c[y * W + x + 1] < 10 and 48 or 87) + c[y * W + x + 1]) or '7' end
  rows[y + 1] = table.concat(r)
end
return helpers.table_to_json(rows)`;

export type RouteHands = PlanHands & { looks: Pick<Looks, 'map' | 'setRecipe' | 'memory'> };
const inside = (a: Box, b: Box) => a.left_top.x >= b.left_top.x && a.left_top.y >= b.left_top.y && a.right_bottom.x <= b.right_bottom.x && a.right_bottom.y <= b.right_bottom.y;

/** Shows a box as a player would (on the screen, else the map opened and panned there) and returns the part that was shown. */
export async function showBox(h: RouteHands, box: Box): Promise<{ ok: true; box: Box } | { ok: false; reason: string }> {
  const me = await h.self();
  if (me.render_mode === 'game' && inside(box, viewRect(h as unknown as Player, await h.view()))) return { ok: true, box };
  const m = await h.looks.map(box, { refresh: true });
  if (!m.ok) return { ok: false, reason: `could not look at the land on the map: ${m.reason}` };
  const v = m.value.rect;
  return { ok: true, box: {
    left_top: { x: Math.max(box.left_top.x, Math.ceil(v.left_top.x)), y: Math.max(box.left_top.y, Math.ceil(v.left_top.y)) },
    right_bottom: { x: Math.min(box.right_bottom.x, Math.floor(v.right_bottom.x)), y: Math.min(box.right_bottom.y, Math.floor(v.right_bottom.y)) },
  } };
}

/** The tiles of an area as a belt sees them. The area is shown first; what it did not show, or is not charted, is UNKNOWN. */
export async function lookGround(h: RouteHands, area: Box, /** The tile a new belt begins on: what drops there does not take it. */ start?: Pos,
  /** For a pipe: its two end tiles, how far a pipe-to-ground pair reaches, and the standing pipes of the line that may be gone on from. */ fluid?: { ends: Pos[]; reach: number; own?: Pos[] }): Promise<{ ok: true; ground: Ground } | { ok: false; reason: string }> {
  const s = await showBox(h, { left_top: tileOf(area.left_top), right_bottom: { x: Math.ceil(area.right_bottom.x), y: Math.ceil(area.right_bottom.y) } });
  if (!s.ok) return s;
  return readTiles(h, s.box, start, fluid);
}

/** lookGround without the look: the caller has the area on the screen or the open map. free: more tiles that count as open although a standing belt ends there. */
export async function readTiles(h: Pick<RouteHands, 'bridge' | 'name'>, { left_top: a, right_bottom: b }: Box, start?: Pos, fluid?: { ends: Pos[]; reach: number; own?: Pos[] }, free?: Pos[]): Promise<{ ok: true; ground: Ground } | { ok: false; reason: string }> {
  const w = b.x - a.x, hh = b.y - a.y;
  if (w < 1 || hh < 1) return { ok: false, reason: 'the map did not show the land' };
  const rows: string[] = await query(h.bridge, GROUND, { player: h.name, x: a.x, y: a.y, w, h: hh, belt: fluid ? PIPE : BELT, under: fluid ? PIPE_UNDER : UNDER,
    ...(start ? { start: tileOf(start), ore: true } : {}), ...(free?.length ? { free } : {}), ...(fluid ? { fluid: true, ends: fluid.ends.map(tileOf), reach: fluid.reach, own: (fluid.own ?? []).map(tileOf) } : {}) });
  const g = groundOf(a.x, a.y, w, hh);
  rows.forEach((r, y) => { for (let x = 0; x < w; x++) g.cells[y * w + x] = parseInt(r[x], 36); });
  const areas = await demolisherAreas(h.bridge, h.name, { maxAgeMs: AREAS_BUILD_MS });
  if (areas.chunks.size) for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) if (inAreas(areas, { x: a.x + x + 0.5, y: a.y + y + 0.5 })) { g.cells[y * w + x] |= g.cells[y * w + x] === (UNDER_NS | UNDER_EW) ? TAKEN | NATURAL : TAKEN; g.guarded = areas; }
  return { ok: true, ground: g };
}

/** The box round some points, grown on every side. */
export const boxAround = (list: Pos[], grow: number): Box => ({
  left_top: { x: Math.min(...list.map((p) => p.x)) - grow, y: Math.min(...list.map((p) => p.y)) - grow },
  right_bottom: { x: Math.max(...list.map((p) => p.x)) + grow, y: Math.max(...list.map((p) => p.y)) + grow },
});
/** Land looked at beside the straight way: a first try, then a wide one when that has no path. */
export const MARGINS = [16, 60];

// ---------- building it ----------

/** Whether an entry is the pipe-to-ground that begins a pair with the next one: that one lies behind it. */
export function opensPair(list: PlanEntry[], i: number): boolean {
  const a = list[i], b = list[i + 1];
  if (a?.name !== PIPE_UNDER || b?.name !== PIPE_UNDER || !a.direction || b.direction !== opposite(a.direction)) return false;
  const v = vec(a.direction);
  return (b.x - a.x) * v.x + (b.y - a.y) * v.y < 0;
}
/** Splits a list into calls buildPlan takes; an underground pair stays together. */
export function parts(list: PlanEntry[], size = MAX_ENTRIES): PlanEntry[][] {
  const out: PlanEntry[][] = [];
  for (let i = 0; i < list.length;) {
    let n = Math.min(size, list.length - i);
    if (n > 1 && i + n < list.length && (list[i + n - 1].underground === 'input' || opensPair(list, i + n - 1))) n--;
    out.push(list.slice(i, i + n));
    i += n;
  }
  return out;
}

export type Built = Mend & {
  /** When a part last stood (leaveOut). */ builtAt?: number;
  placed: Record<string, number>; already: number; turned: number; failed: Problem[]; cleared: Record<string, number>;
  /** Why it stopped before the end; null when all of it stands. */
  /** interrupted: the call was stopped, and why. */
  stop: { why: 'interrupted' | 'time' | 'failed'; reason: string; interrupted?: StopReason } | null;
};
const add = (to: Record<string, number>, from: Record<string, number>) => { for (const [k, n] of Object.entries(from)) to[k] = (to[k] ?? 0) + n; };

/** Builds a list of any length in order, part by part, with buildPlan. Stops at the first part that does not stand in full. */
export async function buildParts(h: PlanHands, list: PlanEntry[], o: { deadline: number; now: () => number; signal?: AbortSignal; into?: Built; size?: number; /** A part that cannot be built is left out (into failed) and the others are built. */ leaveOut?: boolean }): Promise<Built> {
  const b: Built = o.into ?? { placed: {}, already: 0, turned: 0, failed: [], cleared: {}, stop: null };
  const signal = o.signal ?? runningSignal();
  const stopped = (why: StopReason) => { b.stop = { why: 'interrupted', reason: STOP_WORDS[why], interrupted: why }; return b; };
  for (const part of parts(list, o.size)) {
    if (signal?.aborted) return stopped(stopReason(signal)!);
    const left = (o.deadline - o.now()) / 1000;
    if (left < 5) { b.stop = { why: 'time', reason: 'time ran out' }; return b; }
    const began = o.now();
    const r: PlanResult = await buildPlan(h, { entities: part, maxSeconds: Math.min(left, 30 + 2 * part.length), now: o.now, ...(o.leaveOut ? { partial: true, tries: 2 } : {}), ...(signal ? { signal } : {}) });
    add(b.placed, billOf(r.placed)); add(b.cleared, r.started ? r.clear : {});
    b.already += r.already.length; b.turned += r.rotated.length; b.failed.push(...r.failed);
    if (r.belts_repaired) (b.belts_repaired ??= []).push(...r.belts_repaired);
    if (r.belts_broken) (b.belts_broken ??= []).push(...r.belts_broken);
    if (r.ok && r.interrupted) return stopped(r.interrupted);
    if (!r.ok && o.leaveOut && !r.belts_broken && /^\d+ of \d+ entries (were not|cannot be) built$/.test(r.reason)) {
      // parts left out one after another, with none standing for a while: the call ends
      if (r.placed.length || r.already.length) b.builtAt = o.now();
      else if (o.now() - (b.builtAt ??= began) >= IDLE_MS) { b.stop = { why: 'failed', reason: `no part placed for ${IDLE_MS / 1000} s` }; return b; }
      continue;
    }
    if (!r.ok) { b.stop = { why: /^timeout/.test(r.reason) ? 'time' : 'failed', reason: r.reason }; return b; }
    b.builtAt = o.now();
    if (r.next) { b.stop = { why: 'time', reason: 'time ran out' }; return b; }
  }
  return b;
}

/** What the bag and the hand lack of a bill. */
export async function lacking(h: PlanHands, bill: Record<string, number>): Promise<Record<string, number>> {
  const me = await h.self();
  const have = (item: string) => me.inventory.filter((i) => i.name === item).reduce((n, i) => n + i.count, 0) + (me.cursor?.name === item ? me.cursor.count : 0);
  return Object.fromEntries(Object.entries(bill).map(([k, n]) => [k, n - have(k)] as const).filter(([, n]) => n > 0));
}
export const said = (o: Record<string, number>): string => Object.entries(o).map(([k, n]) => `${n} ${k}`).join(', ');

/** Which entries stand already, by tile, name, direction and underground end (read where the land was just looked at). */
const STANDS = `local P = game.get_player(A.player)
${CHARTED}local out = {}
for i, c in ipairs(A.list) do
  local e = P.surface.find_entities_filtered{name = c.name, position = {c.x, c.y}, radius = 0.3}[1]
  out[i] = e and shown(e) and (not c.direction or e.direction == c.direction) and (not c.underground or e.belt_to_ground_type == c.underground) or false
end
return helpers.table_to_json(out)`;
export async function standing(h: RouteHands, list: PlanEntry[]): Promise<boolean[]> {
  return list.length ? query(h.bridge, STANDS, { player: h.name, list: list.map((e) => ({ name: e.name, x: e.x, y: e.y, direction: e.direction && DIR_NUM[e.direction], underground: e.underground })) }) : [];
}

export type LayOptions = {
  from: Pos; to: Pos; endDirection?: Dir;
  /** Undergrounds may be used. */
  underground: boolean;
  /** The run may end by feeding a standing belt, from the side or from behind. */
  join?: boolean;
  dryRun?: boolean;
  /** Asked with the path before anything is built: a reason holds the run back. */
  holds?: (entities: PlanEntry[]) => Promise<string | undefined>;
  maxSeconds?: number;
  /** Aborted (rig/src/cancel.ts): the call ends within a moment as ok with what stands so far and interrupted: the reason. Default: the signal of the call it runs in. */
  signal?: AbortSignal;
  now?: () => number;
};
type LaySummary = Mend & { tiles?: number; turns?: number; undergrounds?: number; needs?: Record<string, number>; missing?: Record<string, number>; end?: Pos; endDirection?: Dir;
  joined?: Joined; /** It lies on ground that a group of a ready base still needs. */ crosses?: string; /** An end lies beside an open end of a line of a ready base: the right tile. */ beside?: string; placed: Record<string, number>; already: number; cleared: Record<string, number>; failed: Problem[]; seconds: number };
/** The standing belt a run feeds: what it is, its tile, and the side it is fed from. */
export type Joined = { name: string; x: number; y: number; from: 'behind' | 'side' };
export const JOINED = `local P = game.get_player(A.player)
${CHARTED}local e = P.surface.find_entities_filtered{area = {{A.x + 0.1, A.y + 0.1}, {A.x + 0.9, A.y + 0.9}}, type = {'transport-belt', 'underground-belt', 'splitter'}}[1]
return helpers.table_to_json(e and shown(e) and {name = e.name, direction = e.direction} or {})`;
export type LayResult = ({ ok: true; interrupted?: StopReason; next?: string } & LaySummary) | ({ ok: false; reason: string; next?: string } & LaySummary);
/** Which parts are missing and why, for a result's reason. */
export const leftOut = (failed: Problem[]): string => failed.slice(0, 5).map((f) => `${f.name} at ${tileOf(f.position).x},${tileOf(f.position).y}: ${f.reason}`).join('; ') + (failed.length > 5 ? ` and ${failed.length - 5} more` : '');
export const ROUTE_MAX_SECONDS = 240;
/** Longest run asked for, as tiles straight across and down. */
export const MAX_RUN = 300;

/** Why a way is not begun: a part still to be built lies in the area of a living demolisher. A new way goes round them; one remembered from
 *  before the area was known may lead into it, and half a line up to its edge helps nobody. */
export async function intoArea(h: Pick<RouteHands, 'bridge' | 'name'>, todo: PlanEntry[]): Promise<string | undefined> {
  const areas = await demolisherAreas(h.bridge, h.name, { maxAgeMs: AREAS_BUILD_MS }), e = todo.find((x) => inAreas(areas, x));
  return e && `not started: ${tileOf(e).x},${tileOf(e).y} on the way lies in ${areaWords(areas, e)}. Lay it to another end, or in stretches round the area`;
}

/** Ends of a belt that lie beside an open end of a line of a ready base and join nothing, with the right tile. */
async function beltBeside(h: RouteHands, A: Pos, B: Pos, route: Route, joined: boolean): Promise<string | undefined> {
  const same = (a: Pos, b: Pos) => a.x === b.x && a.y === b.y, at = (key: string) => h.looks.memory.recall<Pos>(KIND, key, { tick: 0, wall: 0 })?.value;
  const near = endsBeside(at, (await h.self()).surface, joined ? [A] : [A, B], true).filter((e) => !route.entities.some((x) => same(tileOf(x), e.right)));
  if (!near.length) return undefined;
  const round = DIRS.map((d) => ({ x: A.x + vec(d).x, y: A.y + vec(d).y }));
  const belts = await beltsAt(h.bridge, h.name, [...near.map((e) => e.right), ...round]);
  const fed = belts.some((b) => b.end !== 'input' && same(A, { x: Math.floor(b.x) + vec(b.direction).x, y: Math.floor(b.y) + vec(b.direction).y }));
  return near.filter((e) => !(fed && same(e.tile, A)) && !belts.some((b) => same(tileOf(b), e.right))).map(besideSaid).join('; ') || undefined;
}

/** For an end that is taken: what stands there, the next step, and the nearest tile within 2 that the grid knows as free (not the other end). */
async function takenSaid(h: Pick<RouteHands, 'bridge' | 'name'>, ground: Ground, t: Pos, what: 'first' | 'last', other: Pos): Promise<string> {
  const near: Pos[] = [];
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) near.push({ x: t.x + dx, y: t.y + dy });
  const far = (p: Pos) => (p.x - t.x) ** 2 + (p.y - t.y) ** 2;
  const free = near.sort((a, b) => far(a) - far(b)).find((p) => !(cellAt(ground, p) & TAKEN) && !(p.x === other.x && p.y === other.y) && !(ground.guarded && inAreas(ground.guarded, centre(p))));
  const nearest = free ? `: the nearest is ${free.x},${free.y}` : '';
  const verb = what === 'first' ? 'start' : 'end';
  try {
    const { on, ground: under } = await readTile(h, t);
    const thing = on ? `${on.name} at ${on.x},${on.y} stands there` : under ? `${under} is there` : undefined;
    return thing ? `${thing}; ${verb} on a free tile beside it${nearest}`
      : `nothing stands there, it is kept free in front of a belt, drill or inserter (nothing may stand there); ${verb} on another tile${nearest}`;
  } catch (e) {
    return `what stands there could not be read (${e instanceof Error ? e.message : String(e)}); ${verb} on another tile${nearest}`;
  }
}

export async function layRoute(h: RouteHands, o: LayOptions): Promise<LayResult> {
  const now = o.now ?? Date.now, t0 = now(), deadline = t0 + (o.maxSeconds ?? ROUTE_MAX_SECONDS) * 1000;
  const b: Built = { placed: {}, already: 0, turned: 0, failed: [], cleared: {}, stop: null };
  let crosses: string | undefined, beside: string | undefined;
  let route: Route | undefined, joined: Joined | undefined, missing: Record<string, number> = {};
  const summary = (): LaySummary => ({
    ...(route ? { tiles: route.length, turns: route.turns, undergrounds: route.undergrounds, needs: route.bill, end: tileOf(route.entities[route.entities.length - 1]), endDirection: route.entities[route.entities.length - 1].direction } : {}),
    ...(joined ? { joined } : {}), ...(crosses ? { crosses } : {}), ...(beside ? { beside } : {}),
    ...(Object.keys(missing).length ? { missing } : {}), placed: b.placed, already: b.already, cleared: b.cleared, failed: b.failed, seconds: Math.round((now() - t0) / 100) / 10,
    ...(b.belts_repaired ? { belts_repaired: b.belts_repaired } : {}), ...(b.belts_broken ? { belts_broken: b.belts_broken } : {}),
  });
  const signal = o.signal ?? runningSignal();
  const stopped = (why: StopReason): LayResult => ({
    ok: true, interrupted: why, ...summary(),
    next: `${why === 'chat' ? 'stopped for a chat line: answer it, then' : `stopped (${STOP_WORDS[why]}):`} call route_belt again with the same ends, it continues`,
  });
  // A look or a click that ran into a stop is no failure of its own.
  const fail = (reason: string): LayResult => (signal?.aborted ? stopped(stopReason(signal)!) : { ok: false, reason, ...summary() });
  try {
    const A = tileOf(o.from), B = tileOf(o.to);
    if (![A.x, A.y, B.x, B.y].every(Number.isFinite)) return fail('from and to need finite coordinates');
    if (Math.abs(A.x - B.x) + Math.abs(A.y - B.y) > MAX_RUN) return fail(`the ends are more than ${MAX_RUN} tiles apart: use long_belt`);
    const c = await h.closeGui();
    if (!c.ok) return fail(c.reason);
    const max = o.underground ? (await protos(h.bridge, [UNDER]))[UNDER]?.maxUnderground ?? 0 : 0;
    const key = `${A.x},${A.y}>${B.x},${B.y}>${o.endDirection ?? ''}>${max ? 'under' : 'surface'}${o.join ? '>join' : ''}`;
    const old = h.looks.memory.recall<Route>('route', key, { tick: 0, wall: 0 })?.value;
    let stands: boolean[] = [];
    if (old) { // the same run was begun before: go on with it, unless nothing of it is left
      const s = await showBox(h, boxAround(old.entities, 2));
      if (!s.ok) return fail(s.reason);
      stands = await standing(h, old.entities);
      if (stands.some(Boolean)) route = old;
    }
    if (!route) {
      let why = '', taken = false;
      const kept = await reservedGround(h, [A, B]), looked: Ground[] = [];
      // First round the ground that groups still to be built need, then without that.
      for (const keep of kept ? [kept, undefined] : [undefined]) {
        for (const [n, grow] of MARGINS.entries()) {
          if (!looked[n]) {
            const g = await lookGround(h, boxAround([A, B], grow), A);
            if (!g.ok) return fail(g.reason);
            // A read that fails leaves the run as it was judged without it.
            if (o.join) g.ground.unders = (await beltsAt(h.bridge, h.name, DIRS.map((d) => ({ x: B.x + vec(d).x, y: B.y + vec(d).y }))).catch(() => [])).filter((u) => u.end);
            looked[n] = g.ground;
          }
          const r = routeBelt(A, B, keep ? keep.on(looked[n]!) : looked[n]!, { underground: max ? max - 1 : 0, endDirection: o.endDirection, join: o.join });
          if (r.ok) { route = r; break; }
          why = r.taken ? `${r.reason}: ${await takenSaid(h, keep ? keep.on(looked[n]!) : looked[n]!, r.taken === 'first' ? A : B, r.taken, r.taken === 'first' ? B : A)}` : r.reason;
          if ((taken = !!r.at)) break; // an end that is taken stays taken
        }
        if (route || taken) break;
      }
      const on = route && kept ? kept.under(route.entities) : [];
      if (on.length) crosses = crossesSaid(on);
      if (!route) return fail(why);
      stands = [];
    }
    if (route.joins) {
      const { x, y, direction } = route.joins;
      const e: { name?: string; direction?: number } = await query(h.bridge, JOINED, { player: h.name, x, y });
      if (e?.name) {
        if (e.direction === DIR_NUM[opposite(direction)]) return fail(`the last belt would face the standing belt at ${x},${y} head on`);
        joined = { name: e.name, x, y, from: e.direction === DIR_NUM[direction] ? 'behind' : 'side' };
      }
    }
    beside = await beltBeside(h, A, B, route, !!joined);
    missing = await lacking(h, billOf(route.entities.filter((_, i) => !stands[i])));
    const barred = await intoArea(h, route.entities.filter((_, i) => !stands[i]));
    if (barred) return fail(barred);
    if (o.dryRun) { await tellCrossing(h, key, crosses, now()); return { ok: true, ...summary() }; }
    if (Object.keys(missing).length) return fail(`not started: the bag is short of ${said(missing)}`);
    // A run begun before was asked about then. Both reasons in one answer: the same call again goes on.
    const held = [await tellCrossing(h, key, crosses, now()), !stands.some(Boolean) && await o.holds?.(route.entities)].filter(Boolean).join('; ');
    if (held) return fail(held);
    h.looks.memory.forget(TOLD, key);
    h.looks.memory.remember('route', key, route, { tick: (await h.self()).tick, wall: now() });
    await buildParts(h, route.entities, { deadline, now, signal, into: b, leaveOut: true });
    if (b.belts_broken) return { ok: false, reason: b.stop?.reason ?? 'a standing belt is broken', ...summary() }; // a stop does not make this ok
    if (!b.stop && !b.failed.length) return { ok: true, ...summary() };
    if (b.stop?.interrupted) return stopped(b.stop.interrupted);
    const total = route.entities.length, stand = Math.min(total, b.already + b.turned + Object.values(b.placed).reduce((n, x) => n + x, 0));
    const next = 'call route_belt again with the same ends, it continues';
    let first = '';
    if (b.stop?.why === 'time') {
      const up = await standing(h, route.entities).catch(() => undefined), e = up && route.entities.find((_, i) => !up[i]);
      first = !up ? 'the first tile not built could not be read' : e ? `first not built: ${tileOf(e).x},${tileOf(e).y}` : '';
    }
    const why = [b.stop?.reason, first, leftOut(b.failed)].filter(Boolean).join(': ');
    return { ok: false, reason: `${stand} of ${total} parts stand, ${total - stand} missing: ${why} (${next})`, next, ...summary() };
  } catch (e) {
    await h.releaseAll().catch(() => {});
    await h.clearCursor().catch(() => {});
    if (e instanceof Cancelled) return stopped(stopReason(signal) ?? e.why);
    const m = e instanceof Error ? e.message : String(e);
    return fail(/no character|character is nil|nil value/i.test(m) ? 'no character' : `error: ${m}`);
  }
}
