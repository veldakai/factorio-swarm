// Routine long_belt (plain code, no model): lays one belt over a long way of open land, in legs. Each call looks at the land and at the
// belts that stand (the open map), follows the run from its first tile, plans what is missing (planLong, pure) and builds it walking
// along. So a call goes on where the last one ended, whoever made it, and a gap is mended the same way. Only which tiles earlier calls
// with the same ends laid, and where enemies stopped them, is told by the caller (agent/src/long-ways.ts keeps it for the team).
// Pre: a character with health, a gun and magazines, belts in the bag (what is there is laid). Post (through): the belt was followed from
// the first tile to the last. Enemies near end the call: the body goes back along the belt until nothing follows. Expected situations come
// back as a result, never a throw.
import { createHash } from 'node:crypto';
import { Cancelled, STOP_WORDS, endWanted, rest, runningSignal, stoppable, stopReason, type StopHands, type StopReason } from '../cancel.ts';
import type { View } from '../player.ts';
import { readCombat } from '../combat.ts';
import { DIR_NUM, dirOf, opposite, protos, tileOf, vec, type Dir } from '../build.ts';
import { CHARTED, query, type Box, type Pos } from '../senses.ts';
import { enemiesInSight, knownTo, readThreats, seenSoFar, standing, type InSight } from '../threats.ts';
import { readNames } from '../wayfind.ts';
import { nestReach, type Danger } from '../safe-route.ts';
import { atOnce, BELTS, billOf, boxAround, buildParts, cellAt, copyGround, groundOf, guideSteps, JOINED, lacking, leftOut, mark, readTiles, routeSteps, said, TAKEN, UNDER, UNDER_EW, UNDER_NS, UNKNOWN,
  type Built, type Ground, type Joined, type RouteHands, type Steps } from './belt-route.ts';
import { stepBack } from './fight.ts';
import { whatStands } from './pipe-route.ts';
import { barrierSteps, cutPieces, liftable, nearestFree, type Piece as Call } from './long-belt-way.ts';
import type { PlanEntry, Problem } from './build-plan.ts';

export const LONG_BELT = { name: 'long_belt', version: 4 } as const;
/** Longest run, as tiles straight across and down. */
export const LONG_MAX = 1600;
/** One call builds this long. */
export const LONG_SECONDS = 420;
/** Tiles kept from nests and worms: the first that has a way. The first is more than the 60 within which nothing lost is rebuilt (safe-route.ts). */
export const KEEPS = [64, 45, 30];
/** Land looked at beside the straight way, then a wider strip when that has no way. */
export const STRIPS = [96, 288];
/** With no way in those, this much land beside the straight way is looked at, and a way found there is told as calls of their own. */
export const WIDE = 512;
/** The nearest free land to a taken end is looked for this far off. */
const FREE_NEAR = 128;
/** Enemies this near (tiles) stop the work; nearer where the way itself passes nearer to a nest. */
export const FOE_TILES = 40;
/** It goes back until no enemy is this near, for CALM_LOOKS looks; at most so far and so long. */
export const FOLLOW_TILES = 60;
export const BACK_TILES = 400, BACK_SECONDS = 90;
const CALM_LOOKS = 3, LEG_BACK = 25;
/** Faster than the body, and this near: it is shot at, where the caller can fight. */
export const CAUGHT_TILES = 16;
/** Magazines (in the gun and the bag) without which nothing is laid. */
export const LEAST_MAGAZINES = 40;
/** Enemies this near that come at the body at this many tiles a second: they run (medium biters 14, the body 9; those that stroll 2 to 4), so it does not wait for
 *  FOE_TILES. A wave comes in sight 64 to 96 tiles off: with every second lost here it gets 14 tiles nearer. */
export const COMING_TILES = 100, RUNNING = 6;
/** No biter is faster than this many tiles a second; enemies this near a nest are at home. */
const FASTEST = 25, HOME_TILES = 30;
/** Enemies seen by the next tile this lately: nobody goes there, unless a look shows that they are gone. */
export const CROWD_MS = 3 * 60_000;
/** A way that passes a known nest within this many tiles is told in the dry run. */
export const NEST_NEAR = 100;
/** Planning one way may take this long in all, and lets other work go on (self-defence) at least this often. */
export const PLAN_MS = 20_000, SLICE_MS = 25;
/** A piece of the run that stands loose is taken in over a gap of at most this many tiles; one that holds the last tile always. */
export const GAP_TILES = 120;
/** Measured live (docs/routines.md): seconds for a part laid, the walk along included. */
export const PART_SECONDS = 0.7;
const BLOCK = 128, MAX_ROUNDS = 12, CHECK_MS = 12_000, SIGHT_MS = 450, FAR_WALK = 12;

// ---------- the belts that stand ----------

/** kind: 0 belt, 1 underground input, 2 underground output, 3 splitter. pair: the other end of an underground. */
export type Piece = Pos & { d: Dir; kind: 0 | 1 | 2 | 3; name: string; pair?: string };
export type Belts = { at: Map<string, Piece>; /** Tiles an inserter or drill drops on. */ drops: Set<string> };
const key = (t: Pos) => `${t.x},${t.y}`;
const step = (t: Pos, d: Dir, n = 1): Pos => ({ x: t.x + vec(d).x * n, y: t.y + vec(d).y * n });
const walk = (a: Pos, b: Pos) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (t: Pos): Pos => ({ x: t.x + 0.5, y: t.y + 0.5 });

export const RUN = `local P = game.get_player(A.player)
${CHARTED}local belts, drops = {}, {}
local kinds = {['transport-belt'] = 0, ['underground-belt'] = 1, splitter = 3}
for _, e in ipairs(P.surface.find_entities_filtered{area = A.area, type = {'transport-belt', 'underground-belt', 'splitter'}}) do
  if shown(e) then
    local p, k, n = e.position, kinds[e.type], nil
    if k == 1 then
      n = e.underground_belt_neighbour
      if e.belt_to_ground_type == 'output' then k = 2 end
    end
    belts[#belts + 1] = {p.x, p.y, e.direction, k, e.name, n and math.floor(n.position.x) or nil, n and math.floor(n.position.y) or nil}
  end
end
for _, e in ipairs(P.surface.find_entities_filtered{area = A.area, force = P.force, type = {'inserter', 'mining-drill'}}) do
  if shown(e) then local d = e.drop_position drops[#drops + 1] = {math.floor(d.x), math.floor(d.y)} end
end
return helpers.table_to_json{belts = belts, drops = drops}`;

/** A box in pieces of at most BLOCK tiles a side: what one read of the client covers. */
export function blocks({ left_top: a, right_bottom: b }: Box): Box[] {
  const out: Box[] = [];
  for (let y = a.y; y < b.y; y += BLOCK) for (let x = a.x; x < b.x; x += BLOCK) out.push({ left_top: { x, y }, right_bottom: { x: Math.min(x + BLOCK, b.x), y: Math.min(y + BLOCK, b.y) } });
  return out;
}

/** The belts of an area and where things are dropped, as the map shows them; one read a block, one after the other. */
export async function readRun(h: Pick<RouteHands, 'bridge' | 'name'>, area: Box): Promise<Belts> {
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []); // an empty Lua table arrives as {}
  const at: Belts['at'] = new Map(), drops = new Set<string>();
  for (const box of blocks(area)) {
    const r: { belts: unknown; drops: unknown } = await query(h.bridge, RUN, { player: h.name, area: box });
    for (const [x, y] of list<[number, number]>(r.drops)) drops.add(`${x},${y}`);
    for (const [x, y, num, kind, name, px, py] of list<[number, number, number, Piece['kind'], string, number?, number?]>(r.belts)) {
    const d = dirOf(num);
    if (!d) continue;
    const half = kind !== 3 ? [0] : [-0.5, 0.5], flat = d === 'north' || d === 'south';
    for (const s of half) { const t = tileOf(flat ? { x: x + s, y } : { x, y: y + s }); at.set(key(t), { ...t, d, kind, name, ...(px !== undefined && py !== undefined ? { pair: `${px},${py}` } : {}) }); }
  }
  }
  return { at, drops };
}

/** Where a followed belt ends. last: it holds the tile looked for. open: the tile after it is free of belts. under: an underground input without its other end. */
type End = { why: 'last' | 'open' | 'under' } | { why: 'cut'; at: Pos; what: string };
export type Chain = { line: Piece[]; end: End };

/** Follows the belt from a standing piece the way the items go, to `last` when it comes there. */
export function follow(belts: Belts, from: Piece, last?: Pos): Chain {
  const line: Piece[] = [], seen = new Set<string>();
  const cut = (at: Pos, what: string): Chain => ({ line, end: { why: 'cut', at, what } });
  for (let p = from; ;) {
    line.push(p);
    seen.add(key(p));
    if (last && p.x === last.x && p.y === last.y) return { line, end: { why: 'last' } };
    if (p.kind === 3) return cut(p, 'a splitter stands in it');
    const over = p.kind === 1 ? p.pair : key(step(p, p.d)), n = over === undefined ? undefined : belts.at.get(over);
    if (p.kind === 1 && !n) return { line, end: { why: 'under' } };
    if (!n) return { line, end: { why: 'open' } };
    if (p.kind !== 1) {
      if (n.d === opposite(p.d)) return cut(n, 'it runs head on into a belt');
      if (n.kind === 3) return cut(n, 'it runs into a splitter');
      if (n.kind !== 0 && (n.d !== p.d || n.kind === 2)) return cut(n, 'it runs into the side of an underground belt');
    }
    if (seen.has(key(n))) return cut(n, 'it runs in a ring');
    p = n;
  }
}

/** Pieces of belt that nothing feeds and that end open (or hold the last tile): what stands of a run with gaps. No machine drops on them. */
export function loose(belts: Belts, last: Pos): Chain[] {
  const fed = new Set<string>();
  for (const p of belts.at.values()) {
    const over = p.kind === 1 ? p.pair : key(step(p, p.d)), n = over === undefined ? undefined : belts.at.get(over);
    if (n && (p.kind === 1 || n.d !== opposite(p.d))) fed.add(key(n));
  }
  return [...belts.at.values()].filter((p) => p.kind !== 3 && !fed.has(key(p))).map((p) => follow(belts, p, last))
    .filter((c) => c.end.why !== 'cut' && !c.line.some((p) => belts.drops.has(key(p))));
}

// ---------- the plan ----------

export type LongAsk = { from: Pos; to: Pos; endDirection?: Dir; join?: boolean; /** Most tiles an underground pair passes under. */ under: number };
/** A nest or worm, or (with a count) a crowd of enemies seen lately. */
export type LongNest = Danger & { count?: number };
export type LongLand = { ground: Ground; belts: Belts; /** Nests and worms known. */ nests: LongNest[]; /** Tiles ("x,y") laid by calls with these ends. A piece that stands loose is taken in only when it is of them. */ laid?: ReadonlySet<string> };
/** A line of somebody else that nothing feeds. */
export type Other = { from: Pos; to: Pos; belts: number };
/** line: the run from the first tile on, what stands and what is planned, in the order items travel. parts: what of it is to be built or turned.
 *  gets: with no way, the tile nearest to the last one that a way comes to. */
export type LongPlan = { ok: true; line: PlanEntry[]; parts: PlanEntry[]; /** Tiles kept from the nests; less than KEEPS[0] when no way keeps that. */ keep: number; gaps: number } | { ok: false; reason: string; at?: Pos; gets?: Pos; /** The end that something takes, or that is kept free. */ taken?: 'first' | 'last' };

const entryOf = (p: Piece): PlanEntry => ({ name: p.name, ...middle(p), direction: p.d, ...(p.kind === 1 ? { underground: 'input' as const } : p.kind === 2 ? { underground: 'output' as const } : {}) });
const underAt = (t: Pos, d: Dir, underground: 'input' | 'output'): PlanEntry => ({ name: UNDER, ...middle(t), direction: d, underground });
const axisOf = (d: Dir) => (d === 'north' || d === 'south' ? UNDER_NS : UNDER_EW);
const DIR4: Dir[] = ['north', 'east', 'south', 'west'];

const within = (g: Ground, p: Pos) => p.x >= g.x && p.y >= g.y && p.x < g.x + g.w && p.y < g.y + g.h;
/** The part of the ground in a box; the same tiles, fewer of them. */
function crop(g: Ground, box: Box): Ground {
  const x = Math.max(g.x, box.left_top.x), y = Math.max(g.y, box.left_top.y), w = Math.min(g.x + g.w, box.right_bottom.x + 1) - x, h = Math.min(g.y + g.h, box.right_bottom.y + 1) - y;
  if (w < 1 || h < 1) return groundOf(x, y, 0, 0);
  const out = { ...g, ...groundOf(x, y, w, h) };
  for (let j = 0; j < h; j++) out.cells.set(g.cells.subarray((y + j - g.y) * g.w + x - g.x, (y + j - g.y) * g.w + x - g.x + w), j * w);
  return out;
}
/** What is kept from one of them: less where an end itself lies nearer, but from a nest or worm never less than its reach (safe-route.ts). */
const keptFrom = (n: LongNest, keep: number, ends: Pos[]): number =>
  Math.max(n.count === undefined ? nestReach(n) : 0, Math.min(keep, ...ends.map((e) => dist(middle(e), n) - 2)));
/** Why an end cannot be there: it lies within the reach of a nest or worm. */
function endInReach(nests: LongNest[], A: Pos, B: Pos): { reason: string; at: Pos } | undefined {
  for (const [word, end] of [['first', A], ['last', B]] as const) {
    for (const n of nests) {
      const far = dist(middle(end), n), reach = nestReach(n);
      if (n.count !== undefined || far >= reach) continue;
      const what = n.name?.replace(/-turret$/, '').replaceAll('-', ' ') ?? (n.worm ? 'worm' : 'nest');
      return { reason: `the ${word} tile ${key(end)} lies ${Math.floor(far)} tiles from the ${what} at ${Math.round(n.x)},${Math.round(n.y)}, and a belt keeps ${reach} from it: choose an end farther off, or clear it first`, at: end };
    }
  }
  return undefined;
}
/** Why a part cannot be on one of these tiles. */
function partInReach(nests: LongNest[], tiles: Pos[]): { reason: string; at: Pos } | undefined {
  for (const t of tiles) {
    const n = nests.find((q) => q.count === undefined && dist(middle(t), q) < nestReach(q));
    if (n) return { reason: `the part at ${key(t)} would lie ${Math.floor(dist(middle(t), n))} tiles from the nest or worm at ${Math.round(n.x)},${Math.round(n.y)}, and a belt keeps ${nestReach(n)} from it`, at: t };
  }
  return undefined;
}
/** The ground with the land round the nests closed. */
function* shun(g: Ground, nests: LongNest[], keep: number, ends: Pos[]): Steps<Ground> {
  const out = copyGround(g);
  for (const [i, n] of nests.entries()) {
    if (i % 16 === 15) yield;
    const r = keptFrom(n, keep, ends);
    for (let y = Math.max(g.y, Math.floor(n.y - r)); y <= Math.min(g.y + g.h - 1, n.y + r); y++) for (let x = Math.max(g.x, Math.floor(n.x - r)); x <= Math.min(g.x + g.w - 1, n.x + r); x++) {
      if (dist(middle({ x, y }), n) < r) mark(out, { x, y }, UNKNOWN);
    }
  }
  return out;
}

/** What is missing of a run and how it is laid. Pure: the same land gives the same plan. */
export const planLong = (o: LongAsk, land: LongLand): LongPlan => atOnce(planSteps(o, land));
/** The same in steps. far: told how near to the last tile a way comes, as soon as that is known. */
export function* planSteps(o: LongAsk, land: LongLand, far: { at?: Pos } = {}): Steps<LongPlan> {
  const { belts, nests } = land, A = tileOf(o.from), B = tileOf(o.to), ground = copyGround(land.ground);
  const inReach = endInReach(nests, A, B);
  if (inReach) return { ok: false, ...inReach };
  // a run that would end in the side of one of these, where only one lane enters, is no way
  ground.unders = [...belts.at.values()].flatMap((p) => (p.kind === 1 || p.kind === 2 ? [{ x: p.x, y: p.y, direction: p.d, end: p.kind === 1 ? 'input' as const : 'output' as const }] : []));
  const line: PlanEntry[] = [], parts: PlanEntry[] = [], isB = (p: Pos) => p.x === B.x && p.y === B.y;
  let keep = KEEPS[0]!, gaps = 0, tail: Chain | undefined, why: { reason: string; at?: Pos; taken?: 'first' | 'last' } = { reason: 'no way found' };
  const reached = new Map<string, Int32Array>(); // what can be got to from a tile: asked first, since a way that is not there costs a look at all of the land
  /** The cheapest way that keeps as far from the nests as one can: near by first, then on all of the land. open: standing belts that may be turned. */
  const way = function* (from: Pos, to: Pos, arrive: Dir | undefined, endDirection: Dir | undefined, join: boolean, open: Pos[] = []): Steps<PlanEntry[] | null> {
    const close = nests.some((n) => n.x > ground.x - KEEPS[0]! && n.y > ground.y - KEEPS[0]! && n.x < ground.x + ground.w + KEEPS[0]! && n.y < ground.y + ground.h + KEEPS[0]!);
    const bad = partInReach(nests, [from, to]);
    if (bad) { why = bad; return null; }
    const at = function* (k: number): Steps<PlanEntry[] | null> {
      for (const near of walk(from, to) < 200 ? [true, false] : [false]) {
        const g = yield* shun(near ? crop(ground, boxAround([from, to], 40)) : ground, nests, k, [from, to]);
        for (const p of open) if (within(g, p)) g.cells[(p.y - g.y) * g.w + p.x - g.x] = UNDER_NS | UNDER_EW; // a belt there is turned, never changed for an underground
        const on = (list: Int32Array, p: Pos) => (within(g, p) ? list[(p.y - g.y) * g.w + p.x - g.x]! : 0);
        let guide: Int32Array | undefined;
        if (!near) {
          const id = [k, key(from), open.length, ...(nests.some((n) => dist(middle(to), n) - 2 < k) ? [key(to)] : [])].join(' ');
          const got = reached.get(id) ?? (yield* guideSteps(from, g, o.under));
          reached.set(id, got);
          if (!on(got, to)) {
            guide = new Int32Array(g.cells.length); // the search ends at once and says why
            const best = nearestOf(got, g, B);
            if (best && (!far.at || dist(best, B) < dist(far.at, B))) far.at = best;
            yield;
          }
        }
        guide ??= yield* guideSteps(to, g, o.under);
        const r = yield* routeSteps(from, to, g, { underground: o.under, join, guide, ...(arrive ? { arrive } : {}), ...(endDirection ? { endDirection } : {}) });
        if (r.ok) { keep = Math.min(keep, k); return r.entities; }
        why = { reason: r.reason, ...(r.at ? { at: r.at } : {}), ...(r.taken ? { taken: r.taken } : {}) };
        if (r.at) return null;
      }
      return null;
    };
    const best = yield* at(KEEPS[0]!);
    if (best || !close || why.at) return best;
    // what has no way with the least kept has none with more
    const had = keep, last = yield* at(KEEPS.at(-1)!);
    if (!last) return null;
    for (const k of KEEPS.slice(1, -1)) { const kept = keep; keep = had; const r = yield* at(k); if (r) return r; keep = kept; }
    return last;
  };
  /** again: the last belts of what stands, laid anew from there. */
  type Start = { from: Pos; arrive?: Dir; pre: PlanEntry[]; again?: Piece[] };
  /** Where the run goes on after what stands. */
  const starts = (): Start[] => {
    if (!tail) return [{ from: A, pre: [] }];
    const t = tail.line.at(-1)!, out: Start[] = [];
    if (tail.end.why !== 'under') {
      const front = step(t, t.d);
      if (!(cellAt(ground, front) & TAKEN)) return [{ from: front, arrive: t.d, pre: [] }];
      for (const back of TURN_BACK) { // something stands there: the last belts are turned round it
        const again = tail.line.slice(-back), came = tail.line.at(-back - 1);
        if (again.length < back || again.some((p) => p.kind !== 0)) break;
        out.push({ from: { x: again[0]!.x, y: again[0]!.y }, ...(came ? { arrive: came.d } : {}), pre: [], again });
      }
      return out.length ? out : [{ from: front, arrive: t.d, pre: [] }];
    }
    for (let k = 1; k <= o.under + 1; k++) {
      const up = step(t, t.d, k);
      if (cellAt(ground, up) & axisOf(t.d)) break; // it would pair with the end that stands there
      if (!(cellAt(ground, up) & TAKEN)) out.push({ from: step(up, t.d), arrive: t.d, pre: [underAt(up, t.d, 'output')] });
    }
    return out;
  };
  /** The parts that join the start to a loose piece. */
  const joinTo = function* (s: Start, c: Chain): Steps<PlanEntry[] | null> {
    const head = c.line[0]!, t = tail?.line.at(-1);
    if (t && !s.pre.length && !s.again && t.kind === 0) { // the last belt stands beside it and only faces the wrong way
      const d = DIR4.find((x) => key(step(t, x)) === key(head)), came = tail!.line.at(-2);
      if (d && d !== opposite(head.d) && (head.kind === 0 || (head.kind === 1 && d === head.d)) && (!came || key(step(t, d)) !== key(came))) return [{ ...entryOf(t), direction: d }];
    }
    if (s.pre.length && key(s.from) === key(head) && head.d === s.arrive && head.kind !== 2) return s.pre;
    const ends: { at: Pos; d: Dir; post: PlanEntry[] }[] = head.kind === 0 ? DIR4.filter((d) => d !== opposite(head.d)).map((d) => ({ at: step(head, d, -1), d, post: [] }))
      : head.kind === 1 ? [{ at: step(head, head.d, -1), d: head.d, post: [] }] : [];
    if (head.kind === 2) for (let k = 1; k <= o.under + 1; k++) { // its input is gone
      const down = step(head, head.d, -k);
      if (cellAt(ground, down) & TAKEN) continue;
      if (key(down) === key(s.from) && s.arrive === head.d) return [...s.pre, underAt(down, head.d, 'input')];
      ends.push({ at: step(down, head.d, -1), d: head.d, post: [underAt(down, head.d, 'input')] });
    }
    ends.sort((a, b) => walk(s.from, a.at) - walk(s.from, b.at));
    for (const e of ends) {
      if (cellAt(ground, e.at) & TAKEN && key(e.at) !== key(s.from)) continue;
      const r = yield* way(s.from, e.at, s.arrive, e.d, true, s.again);
      if (r && r.length <= 3 * walk(s.from, e.at) + 60) return [...s.pre, ...r, ...e.post];
    }
    return null;
  };
  const lay = (list: PlanEntry[], again: Piece[] = []) => {
    gaps++;
    if (again.length) line.splice(-again.length);
    for (const e of list) {
      const t = tileOf(e), old = line.findIndex((q) => q.x === e.x && q.y === e.y);
      if (old >= 0) line.splice(old, 1); // a belt that is only turned
      line.push(e);
      if (!again.some((p) => key(p) === key(t) && p.d === e.direction && p.name === e.name)) parts.push(e);
      mark(ground, t, TAKEN | BELTS | (e.underground ? axisOf(e.direction!) : 0));
    }
  };
  /** A gap is mended beside what stands without a search: no part of it may come within reach either. */
  const finish = (): LongPlan => {
    const bad = partInReach(nests, parts.map(tileOf));
    return bad ? { ok: false, ...bad } : { ok: true, line, parts, keep, gaps };
  };
  const take = (c: Chain) => { tail = c; line.push(...c.line.map(entryOf)); };
  const first = belts.at.get(key(A)), rest = loose(belts, B).filter((c) => key(c.line[0]!) !== key(A) && land.laid && c.line.every((p) => land.laid!.has(key(p)))
    // a few belts before a blocked tile: what was left when the run was turned round it
    && (isB(c.line.at(-1)!) || c.line.length > TURN_BACK.at(-1)! || !(cellAt(ground, step(c.line.at(-1)!, c.line.at(-1)!.d)) & TAKEN)));
  if (first) take(follow(belts, first, B));
  const no = (reason: { reason: string; at?: Pos }): LongPlan => ({ ok: false, ...reason, ...(far.at && !reason.at ? { gets: far.at } : {}) });
  for (let n = 0; n < 400; n++) {
    yield;
    if (tail && isB(tail.line.at(-1)!)) return finish();
    if (tail?.end.why === 'cut') return no({ reason: `the belt from ${key(A)} does not come to ${key(B)}: at ${key(tail.end.at)} ${tail.end.what}`, at: tail.end.at });
    const here = tail ? tail.line.at(-1)! : A;
    if (tail?.end.why === 'open' && !within(ground, step(here, tail.line.at(-1)!.d))) return no({ reason: `the belt from ${key(A)} runs off the land looked at, at ${key(here)}` }); // no `at`: the wider strip shows the rest of it
    const all = starts();
    const next = rest.filter((c) => isB(c.line.at(-1)!) || (dist(c.line[0]!, here) <= GAP_TILES && dist(c.line.at(-1)!, B) < dist(here, B)))
      .sort((a, b) => dist(a.line[0]!, here) - dist(b.line[0]!, here)).slice(0, 8);
    let done = false;
    for (const c of next) {
      const fits = (s: Start) => Number(s.pre.length > 0 && key(s.from) === key(c.line[0]!)); // an underground end just before the piece: the one that is gone
      for (const s of [...all].sort((a, b) => fits(b) - fits(a))) { const r = yield* joinTo(s, c); if (r) { lay(r, s.again); take(c); rest.splice(rest.indexOf(c), 1); reached.clear(); done = true; break; } }
      if (done) break;
    }
    if (done) continue;
    if (next.some((c) => isB(c.line.at(-1)!))) return no(why);
    for (const s of all) {
      const r = yield* way(s.from, B, s.arrive, o.endDirection, o.join === true, s.again);
      if (r) { lay([...s.pre, ...r], s.again); return finish(); }
    }
    return no(all.length ? why : { reason: `the underground belt at ${key(here)} has no room for its other end` });
  }
  return { ok: false, reason: 'more gaps than one call can plan' };
}
/** So many of the last belts are taken up into the way again when the tile after them is blocked: the fewest that do. */
const TURN_BACK = [1, 2, 4, 8];

/** The tile nearest to p of those a guide reaches. */
function nearestOf(guide: Int32Array, g: Ground, p: Pos): Pos | undefined {
  let best = -1, least = Infinity;
  for (let i = 0; i < guide.length; i++) {
    if (!guide[i]) continue;
    const dx = g.x + (i % g.w) - p.x, dy = g.y + Math.floor(i / g.w) - p.y, d = dx * dx + dy * dy;
    if (d < least) { least = d; best = i; }
  }
  return best < 0 ? undefined : { x: g.x + (best % g.w), y: g.y + Math.floor(best / g.w) };
}

/** Lines that nothing feeds, not laid with these ends, that come within a few tiles of the run: they are left alone, and that is said. */
export function othersBy(line: PlanEntry[], belts: Belts, last: Pos, laid: ReadonlySet<string> = new Set(), tiles = 12): Other[] {
  const own = new Set(line.map((e) => key(tileOf(e)))), cell = (p: Pos) => `${Math.floor(p.x / tiles)},${Math.floor(p.y / tiles)}`, by = new Map<string, PlanEntry[]>();
  for (const e of line) by.set(cell(e), [...(by.get(cell(e)) ?? []), e]);
  const near = (p: Pos) => [-1, 0, 1].some((i) => [-1, 0, 1].some((j) => by.get(cell({ x: p.x + i * tiles, y: p.y + j * tiles }))?.some((e) => dist(e, middle(p)) <= tiles)));
  return loose(belts, last).filter((c) => c.line.length >= 3 && !c.line.some((p) => own.has(key(p)) || laid.has(key(p))) && c.line.some(near))
    .map((c) => ({ from: { x: c.line[0]!.x, y: c.line[0]!.y }, to: { x: c.line.at(-1)!.x, y: c.line.at(-1)!.y }, belts: c.line.length }));
}

/** With no way over the charted land: the first tile off the map that a way over it would need. undefined: the map is not what stops it. */
export const offTheMap = (o: LongAsk, land: LongLand): Pos | undefined => atOnce(offSteps(o, land));
export function* offSteps(o: LongAsk, land: LongLand): Steps<Pos | undefined> {
  const g = copyGround(land.ground);
  let some = false;
  for (let i = 0; i < g.cells.length; i++) if (g.cells[i] === UNKNOWN) { g.cells[i] = 0; some = true; }
  const p = some ? yield* planSteps(o, { ...land, ground: g }) : undefined;
  const e = p?.ok ? p.parts.find((x) => cellAt(land.ground, tileOf(x)) === UNKNOWN) : undefined;
  return e && tileOf(e);
}

/** What stops a way that comes no nearer than `gets`: the tiles it could not cross on the straight line from there to the end. */
export function inTheWay(land: LongLand, gets: Pos, B: Pos): { tiles: Pos[]; nest?: Pos } {
  const n = Math.max(Math.abs(B.x - gets.x), Math.abs(B.y - gets.y)), tiles: Pos[] = [];
  let nest: Pos | undefined;
  for (let i = 1; i <= n; i++) {
    const p = { x: Math.round(gets.x + ((B.x - gets.x) * i) / n), y: Math.round(gets.y + ((B.y - gets.y) * i) / n) };
    const by = land.nests.find((q) => dist(middle(p), q) < keptFrom(q, KEEPS.at(-1)!, []));
    if (cellAt(land.ground, p) & TAKEN || by) { tiles.push(p); nest ??= by; } else if (tiles.length) break;
  }
  return { tiles, ...(nest ? { nest } : {}) };
}

/** The most tiles beside a taken end that are planned to, each to see that a way arrives. */
const TRIES = 6;
/** An end refused for water or for a nest's reach is looked for this far off. */
export const END_NEAR = 20;
/** The nearest tile to an end, from \`min\` to END_NEAR off, that is free, out of every nest's reach and has a way. At most TRIES are planned. */
async function nearestEnd(ask: LongAsk, land: LongLand, what: 'first' | 'last', min: number, planned: Planned): Promise<{ to: Pos; tiles: number } | undefined> {
  const [at, other] = what === 'first' ? [tileOf(ask.from), tileOf(ask.to)] : [tileOf(ask.to), tileOf(ask.from)], list: Pos[] = [];
  for (let dy = -END_NEAR; dy <= END_NEAR; dy++) for (let dx = -END_NEAR; dx <= END_NEAR; dx++) {
    const t = { x: at.x + dx, y: at.y + dy };
    if (Math.max(Math.abs(dx), Math.abs(dy)) >= min && !(cellAt(land.ground, t) & TAKEN) && key(t) !== key(other) && !partInReach(land.nests, [t])) list.push(t);
  }
  list.sort((a, b) => dist(a, at) - dist(b, at));
  for (const t of list.slice(0, TRIES)) {
    const r = await planned(planSteps({ ...ask, [what === 'first' ? 'from' : 'to']: t }, land));
    if (!r) return undefined;
    if (r.ok) return { to: t, tiles: Math.ceil(dist(t, at)) };
  }
  return undefined;
}

/** With no way, a call to the tile the way gets to is given only when it lies this near the wanted end: farther off it is a dead end. */
export const SHORT_TILES = 10;
type Planned = <T>(steps: Steps<T>) => Promise<T | undefined>;

/** For an end that cannot take its part: what stands there and one call that was planned and has a way. undefined: the reason of the plan stands. */
async function endSaid(h: Pick<RouteHands, 'bridge' | 'name'>, ask: LongAsk, land: LongLand, p: Extract<LongPlan, { ok: false }>, planned: Planned): Promise<{ reason: string; next?: string } | undefined> {
  const at = p.at!, what = p.taken ?? (key(at) === key(ask.to) && land.belts.at.has(key(at)) ? 'last' : undefined);
  if (!what || key(at) !== key(what === 'first' ? ask.from : ask.to)) return undefined;
  const arrives = async (o: LongAsk) => (await planned(planSteps(o, land)))?.ok === true;
  const word = what === 'first' ? 'from' : 'to', words = (t: Pos) => `call long_belt with ${word}_x ${t.x}, ${word}_y ${t.y}`;
  const belt = what === 'last' ? land.belts.at.get(key(at)) : undefined;
  if (belt) {
    const taken = `a belt stands already on the last tile ${key(at)}`;
    // join feeds the belt the last one faces. Ready only from behind into the open start of a line: anything else loads a line that works
    const fed = [...land.belts.at.values()].some((q) => {
      const over = q.kind === 1 ? q.pair : key(step(q, q.d));
      return over === key(at) && q.d !== opposite(belt.d);
    });
    if (belt.kind === 2) return { reason: `${taken}: the ${belt.name} there is the exit of an underground belt, part of a line: check what it carries, and choose another end` };
    if (belt.kind === 3 || fed || land.belts.drops.has(key(at))) return { reason: `${taken}: the ${belt.name} there, facing ${belt.d}: it is part of a line: check what it carries before joining; to join all the same call with join true, the end on the tile before that belt` };
    const to = step(at, belt.d, -1);
    if (cellAt(land.ground, to) & TAKEN || !(await arrives({ ...ask, to, endDirection: belt.d, join: true }))) return { reason: `${taken}: nothing feeds it, but no way to it from behind (${key(to)}) was planned, so no join is offered` };
    return { reason: taken, next: `${words(to)}, join true, end_direction ${belt.d}: it ends on the tile before that belt and feeds it` };
  }
  const other = what === 'first' ? ask.to : ask.from, near: Pos[] = [];
  const open = (t: Pos) => !(cellAt(land.ground, t) & TAKEN);
  // two tiles off, the tiles between must be free too: else the tile named lies behind a wall or a machine
  const half = (d: number) => (Math.abs(d) === 1 ? [0, d] : [d / 2]);
  const between = (dx: number, dy: number) => Math.max(Math.abs(dx), Math.abs(dy)) < 2 || half(dx).every((x) => half(dy).every((y) => open({ x: at.x + x, y: at.y + y })));
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (between(dx, dy)) near.push({ x: at.x + dx, y: at.y + dy });
  const free = near.filter((t) => open(t) && key(t) !== key(other)).sort((a, b) => dist(a, at) - dist(b, at));
  let found: string | undefined, tried = 0, late = false;
  for (const t of free.slice(0, TRIES)) {
    const r = await planned(planSteps({ ...ask, [word]: t }, land));
    if (!r) { late = true; break; }
    tried++;
    if (r.ok) { found = words(t); break; }
  }
  const beside = 'free tiles within 2 of it with nothing between';
  const none = !free.length ? 'no tile within 2 of it is free with nothing between'
    : late ? (tried ? `${tried} of ${free.length} ${beside} were tried before the planning time was over, none with a way` : `the planning time was over before one of ${free.length} ${beside} was tried`)
      : tried < free.length ? `no way to the ${tried} nearest of ${free.length} ${beside} (no more were tried)` : `no way to any of the ${free.length} ${beside}`;
  // a failed read comes back as whatStands' own words
  let water = false;
  const there = await whatStands(h, at, (on, under) => { water = !on && /water|wetland/.test(under ?? ''); return on ? `${on.name} at ${on.x},${on.y} stands there` : under ? `${under} is there` : 'nothing stands there, it is kept free in front of a belt, drill or inserter'; });
  // in open water no tile beside it is free: the nearest land farther off
  const shore = !found && water ? await nearestEnd(ask, land, what, 3, planned) : undefined;
  const next = found ?? (shore ? `${words(shore.to)} (${shore.tiles} tiles off)` : `choose an end tile farther off: ${none}`);
  return { reason: `the ${what} tile ${key(at)} is taken: ${there}`, next };
}

/** Runs planning in slices, with other work in between: a way that is not there takes long to look for. undefined: the time is over. */
export async function calmly<T>(steps: Steps<T>, until: number, signal?: AbortSignal): Promise<T | undefined> {
  for (;;) {
    const end = performance.now() + SLICE_MS;
    do { const r = steps.next(); if (r.done) return r.value; } while (performance.now() < end);
    await new Promise<void>((r) => { setImmediate(r); });
    if (signal?.aborted) throw new Cancelled(stopReason(signal)!);
    if (endWanted()) throw new Cancelled('takeover');
    if (performance.now() > until) return undefined;
  }
}

const lengthOf = (line: PlanEntry[]) => line.reduce((n, e, i) => n + (i ? walk(line[i - 1]!, e) : 1), 0);
/** The nests within `within` tiles of a run, a line for each group, the nearest first. */
export function nestsBy(line: PlanEntry[], nests: Pos[], within = 200): { x: number; y: number; tiles: number }[] {
  const out: { x: number; y: number; tiles: number }[] = [];
  for (const n of nests.map((n) => ({ x: Math.round(n.x), y: Math.round(n.y), tiles: Math.floor(Math.min(...line.map((e) => dist(e, n)))) })).filter((n) => n.tiles <= within).sort((a, b) => a.tiles - b.tiles)) {
    if (!out.some((o) => dist(o, n) <= 40)) out.push(n);
  }
  return out;
}

// ---------- doing it ----------

export type LongHands = RouteHands & StopHands;
export type LongOptions = {
  from: Pos; to: Pos; endDirection?: Dir; join?: boolean; dryRun?: boolean;
  /** Asked with the parts before the first is built: a reason holds the call back. */
  holds?: (parts: PlanEntry[]) => Promise<string | undefined>;
  /** Tiles ("x,y") that calls with the same ends laid before. Told of more before they are laid. */
  laid?: ReadonlySet<string>; laying?: (tiles: Pos[]) => Promise<void>;
  /** Enemies that stopped a call with these ends. Told of those that stop this one. */
  crowds?: Crowd[]; met?: (c: Crowd) => Promise<void>;
  /** Shoots at what has caught up with the body; without it the body only goes on. */
  defend?: (at: Pos, seconds: number) => Promise<{ ok: boolean; reason?: string }>;
  /** Least magazines (LEAST_MAGAZINES). */ magazines?: number;
  maxSeconds?: number; signal?: AbortSignal; now?: () => number;
  /** A dry run refused like this before: while the land looked at is still the same, it is answered so without a search. */
  before?: Seen & { reason: string; next?: string };
};
/** The land a refusal was made on: where, and a mark of what the map showed there. */
export type Seen = { box: Box; print: string };
/** Enemies that stopped the work: how many, where, when (ms of the caller's clock). */
export type Crowd = Pos & { count: number; at: number };
export type LongSummary = {
  /** Followed from the first tile to the last: every tile stands and faces the right way. */ through: boolean;
  /** Tiles from end to end, those passed underground included. */ tiles?: number;
  /** Parts of the run that stand, and that are missing. */ stand?: number; left?: number;
  /** The last tile of what stands without a gap from the first tile on. */ reached?: Pos;
  /** What the missing parts take, and what the bag lacks of it. */ needs?: Record<string, number>; missing?: Record<string, number>;
  /** Places passed underground: from, to, and what is there. */ crossings?: { from: Pos; to: Pos; over: string }[];
  nests?: { x: number; y: number; tiles: number }[]; /** Tiles kept from every nest. */ keep?: number;
  /** For the missing parts. */ minutes?: number; next_tile?: Pos;
  /** Lines of somebody else beside the way, left alone. */ others?: Other[];
  /** Dry run: from lies on a line not laid with these ends, and where the run would start. */ carried_on?: string;
  /** What is known of enemies by the way: a nest nearer than NEST_NEAR (dry run), a crowd that stopped an earlier call. */ danger?: string;
  /** With no way: how far one gets, and how many tiles that is. */ part?: { to: Pos; tiles?: number };
  joined?: Joined; placed: Record<string, number>; cleared: Record<string, number>; failed: Problem[];
  /** The parts of the run that stand (for the caller's memory). */ line?: PlanEntry[];
  /** With no way: the land it was said on (for the caller's memory). */ seen?: Seen;
  seconds: number;
};
export type LongResult = ({ ok: true; interrupted?: StopReason; next?: string } | { ok: false; reason: string; next?: string }) & LongSummary;

const AGAIN = 'call long_belt again with the same ends, it goes on from what stands';

/** What the open map shows of the land, the belts and the nests between two tiles. */
async function lookLand(h: LongHands, area: Box, B: Pos, start: Pos): Promise<{ ok: true; land: LongLand } | { ok: false; reason: string }> {
  const told = (await knownTo(h.bridge)?.dangers().catch(() => [])) ?? [];
  const belts: Belts = { at: new Map(), drops: new Set() }, nests = new Map<string, LongNest>();
  /** What one source does not know of a worm (its name), another may. */
  const note = (n: Danger) => nests.set(key(n), { ...nests.get(key(n)), x: n.x, y: n.y, ...(n.worm === undefined ? {} : { worm: n.worm }), ...(n.name ? { name: n.name } : {}) });
  const w = area.right_bottom.x - area.left_top.x, ground = groundOf(area.left_top.x, area.left_top.y, w, area.right_bottom.y - area.left_top.y);
  ground.cells.fill(UNKNOWN);
  const onMap: Danger[] = [];
  const shown: Box[] = [];
  /** Shows a box on the map, in halves when it does not fit, and does the reads while it is open. */
  const show = async (box: Box, reads: () => Promise<string | undefined>, depth = 0): Promise<string | undefined> => {
    const m = await h.looks.map(box, { refresh: true, keepOpen: true });
    if (!m.ok) {
      if (depth >= 4 || !/does not fit/.test(m.reason)) return `could not look at the land on the map: ${m.reason}`;
      const wide = box.right_bottom.x - box.left_top.x >= box.right_bottom.y - box.left_top.y;
      const mid = wide ? Math.floor((box.left_top.x + box.right_bottom.x) / 2) : Math.floor((box.left_top.y + box.right_bottom.y) / 2);
      const [a, b] = wide ? [{ left_top: box.left_top, right_bottom: { x: mid, y: box.right_bottom.y } }, { left_top: { x: mid, y: box.left_top.y }, right_bottom: box.right_bottom }]
        : [{ left_top: box.left_top, right_bottom: { x: box.right_bottom.x, y: mid } }, { left_top: { x: box.left_top.x, y: mid }, right_bottom: box.right_bottom }];
      return (await show(a, reads, depth + 1)) ?? show(b, reads, depth + 1);
    }
    shown.push(box);
    return reads();
  };
  const each = async (box: Box, read: (b: Box) => Promise<string | undefined>): Promise<string | undefined> => {
    for (const b of blocks(box)) {
      const no = await read(b);
      if (no) return no;
    }
    return undefined;
  };
  try {
    let no = await show(area, async () => {
      const box = shown.at(-1)!, r = await readRun(h, box);
      for (const [k, p] of r.at) belts.at.set(k, p);
      for (const d of r.drops) belts.drops.add(d);
      onMap.push(...(await readThreats(h.bridge, h.name, box, told.filter((n) => !n.died))).nests);
      return undefined;
    });
    if (no) return { ok: false, reason: no };
    // the tiles where the run and its loose pieces end are the places to go on from
    const first = belts.at.get(key(start)), free = [...(first ? [follow(belts, first, B)] : []), ...loose(belts, B)].map((c) => c.line.at(-1)!).map((p) => step(p, p.d));
    for (const box of [...shown]) {
      no = await each(box, async (b) => {
        const r = await readTiles(h, b, start, undefined, free);
        if (!r.ok) return r.reason;
        const g = r.ground;
        for (let y = 0; y < g.h; y++) ground.cells.set(g.cells.subarray(y * g.w, (y + 1) * g.w), (g.y + y - ground.y) * w + g.x - ground.x);
        if (g.guarded) ground.guarded = g.guarded;
        return undefined;
      });
      if (no) return { ok: false, reason: no };
    }
  } finally {
    await h.closeMap().catch(() => {});
  }
  // What is remembered counts only now: the map just shown may have shown some of it to be gone.
  for (const n of [...standing(h.bridge, [...seenSoFar(h.bridge), ...told.filter((n) => !n.died)]), ...onMap]) note(n);
  // A worm whose kind nobody has seen may be a big one.
  return { ok: true, land: { ground, belts, nests: [...nests.values()].map((n) => (n.worm && !n.name ? { ...n, name: 'big-worm-turret' } : n)) } };
}

/** The tiles under the pairs of these parts, and what the map shows there. */
async function crossingsOf(h: LongHands, parts: PlanEntry[]): Promise<NonNullable<LongSummary['crossings']>> {
  const pairs = parts.flatMap((e, i) => (e.underground === 'input' && parts[i + 1]?.underground === 'output' ? [[tileOf(e), tileOf(parts[i + 1]!), e.direction!] as const] : [])).slice(0, 60);
  const tiles = pairs.flatMap(([a, b, d], n) => Array.from({ length: walk(a, b) - 1 }, (_, i) => ({ n, ...step(a, d, i + 1) })));
  const names = tiles.length ? await readNames(h.bridge, h.name, tiles.map(({ x, y }) => ({ x, y }))) : [];
  return pairs.map(([a, b], n) => ({ from: a, to: b, over: [...new Set(names.filter((name, i) => tiles[i]!.n === n && name !== 'obstacle'))].join(', ') || 'open ground' }));
}

type Foe = { text: string; at: Pos; count?: number; nest?: boolean };

/** Why the body is not fit to go out there; undefined when it is. */
export async function unfit(h: Pick<LongHands, 'bridge' | 'name'>, least = LEAST_MAGAZINES): Promise<string | undefined> {
  const c = await readCombat(h.bridge, h.name), have = c.magazines + c.spare;
  if (c.health === null) return 'no character';
  if (c.health < c.maxHealth / 2) return `not started: your health is ${Math.round(c.health)} of ${c.maxHealth}, under half. It comes back by itself: wait in a safe place`;
  if (!c.gun) return 'not started: no gun in your weapon slot, and enemies may come out there';
  if (have < least) return `not started: ${have} magazines with you, ${least} are the least for this way`;
  return undefined;
}
const seenText = (c: Crowd, now: number): string => { const min = Math.round((now - c.at) / 60_000); return `${c.count} ${c.count === 1 ? 'enemy was' : 'enemies were'} seen at ${Math.round(c.x)},${Math.round(c.y)} ${min < 1 ? 'less than a minute' : `${min} min`} ago`; };

export async function layLongBelt(h: LongHands, o: LongOptions): Promise<LongResult> {
  const now = o.now ?? Date.now, t0 = now(), deadline = t0 + (o.maxSeconds ?? LONG_SECONDS) * 1000, signal = o.signal ?? runningSignal();
  const sum: LongSummary = { through: false, placed: {}, cleared: {}, failed: [], seconds: 0 };
  const summary = (): LongSummary => ({ ...sum, seconds: Math.round((now() - t0) / 100) / 10 });
  const fail = (reason: string, next?: string): LongResult => (signal?.aborted ? stopped(stopReason(signal)!) : { ok: false, reason, ...(next ? { next } : {}), ...summary() });
  const stopped = (why: StopReason): LongResult => ({ ok: true, interrupted: why, next: `${why === 'chat' ? 'stopped for a chat line: answer it, then' : `stopped (${STOP_WORDS[why]}):`} ${AGAIN}`, ...summary() });
  let A = tileOf(o.from), B = tileOf(o.to), note = '';
  const laid = new Set(o.laid), known = (o.crowds ?? []).filter((c) => now() - c.at < CROWD_MS);
  let nests: LongNest[] = [], plan: Extract<LongPlan, { ok: true }> | undefined;
  /** What stands after building, read without the map: which parts, and how far the run goes without a gap. */
  const count = async () => {
    if (!plan) return;
    // only the blocks the run goes through: the box round a long diagonal way is mostly other land
    const through = new Map<string, Pos[]>(), belts: Belts = { at: new Map(), drops: new Set() };
    for (const e of plan.line) { const k = `${Math.floor(e.x / BLOCK)},${Math.floor(e.y / BLOCK)}`, g = through.get(k); if (g) g.push(e); else through.set(k, [e]); }
    for (const g of through.values()) for (const [k, p] of (await readRun(h, boxAround(g, 2))).at) belts.at.set(k, p);
    const first = belts.at.get(key(A));
    const stands = plan.line.filter((e) => { const p = belts.at.get(key(tileOf(e))); return !!p && p.d === e.direction && p.name === e.name; });
    Object.assign(sum, { stand: stands.length, left: plan.line.length - stands.length, line: stands });
    if (first) { const c = follow(belts, first, B), end = c.line.at(-1)!; sum.reached = { x: end.x, y: end.y }; }
    const up = new Set(stands.map(key)), miss = plan.line.filter((e) => !up.has(key(e)));
    sum.needs = billOf(miss);
    sum.minutes = minutesFor(miss.length);
    if (miss[0]) sum.next_tile = tileOf(miss[0]); else delete sum.next_tile;
  };
  try {
    if (![A.x, A.y, B.x, B.y].every(Number.isFinite)) return fail('from and to need finite coordinates');
    if (walk(A, B) > LONG_MAX) return fail(`the ends are more than ${LONG_MAX} tiles apart: lay it in stretches`);
    const c = await h.closeGui();
    if (!c.ok) return fail(c.reason);
    const max = (await protos(h.bridge, [UNDER]))[UNDER]?.maxUnderground ?? 0;
    let ask: LongAsk = { from: A, to: B, under: Math.max(0, max - 1), ...(o.endDirection ? { endDirection: o.endDirection } : {}), ...(o.join ? { join: true } : {}) };
    const avoid = new Map<string, Pos>(); // tiles that would not take their part
    let size = 60, idle = 0, held = false;
    if (known.length) {
      sum.danger = `last time ${known.map((c) => seenText(c, now())).join('; ')}`;
      // the map shows the land round the body: a crowd that is not where it was, with that place in sight, is gone
      const me = await h.view(), chunk = (n: number) => Math.floor(n / 32), shown = (c: Pos) => Math.max(Math.abs(chunk(c.x) - chunk(me.position.x)), Math.abs(chunk(c.y) - chunk(me.position.y))) <= 2;
      const s = me.render_mode === 'game' && known.some(shown) ? await enemiesInSight(h.bridge, h.name) : undefined;
      if (s) for (const c of [...known]) if (shown(c) && !s.units.some((u) => dist(u, c) <= FOE_TILES)) known.splice(known.indexOf(c), 1);
      if (!known.length) sum.danger += ', and gone now';
    }
    if (o.dryRun && o.before) {
      const l = await lookLand(h, o.before.box, B, A);
      if (l.ok && printOf(l.land, laid, known) === o.before.print) {
        sum.seen = { box: o.before.box, print: o.before.print };
        return fail(`you asked this before, and the map shows nothing changed since: ${o.before.reason}`, o.before.next);
      }
    }
    for (let round = 0; ; round++) {
      // ----- look and plan -----
      let p: LongPlan = { ok: false, reason: 'not planned' }, land: LongLand | undefined, spent = 0, late = false;
      const far: { at?: Pos } = {};
      /** All the planning of this look together takes PLAN_MS at most. */
      const planned = async <T>(steps: Steps<T>): Promise<T | undefined> => { const t = performance.now(); try { const r = await calmly(steps, t + PLAN_MS - spent, signal); late ||= r === undefined; return r; } finally { spent += performance.now() - t; } };
      const LATE: LongPlan = { ok: false, reason: `no way found in ${PLAN_MS / 1000} s of planning` };
      for (const grow of STRIPS) {
        const l = await lookLand(h, boxAround([A, B], grow), B, A);
        if (!l.ok) return fail(l.reason);
        land = { ...l.land, laid };
        for (const t of avoid.values()) if (!land.belts.at.has(key(t))) mark(land.ground, t, TAKEN);
        // a crowd seen lately is gone round like a nest
        p = await planned(planSteps(ask, { ...land, nests: [...land.nests, ...known] }, far)) ?? LATE;
        if (p.ok || p.at || spent >= PLAN_MS) break;
      }
      if (!p.ok) {
        const all = { ...land!, nests: [...land!.nests, ...known] };
        if (p.at) {
          const end = await endSaid(h, ask, all, p, planned);
          if (end) {
            if (!p.taken || end.next?.startsWith('call long_belt')) return fail(end.reason, end.next);
            const what = p.taken, word = what === 'first' ? 'from' : 'to';
            const free = nearestFree(all.ground, p.at, FREE_NEAR, (t) => key(t) !== key(what === 'first' ? B : A) && !partInReach(all.nests, [t]));
            if (!free) return fail(end.reason, end.next);
            const said = `${end.reason}. The nearest free land is ${key(free)}, ${Math.ceil(dist(free, p.at))} ${Math.ceil(dist(free, p.at)) === 1 ? 'tile' : 'tiles'} off`;
            // a dry run answers for that tile at once
            if (!o.dryRun || note) return fail(said, `a dry run with ${word}_x ${free.x}, ${word}_y ${free.y} tells the way from there; choose that end if it serves`);
            note = said;
            ask = { ...ask, [word]: free };
            if (what === 'first') A = free; else B = free;
            continue;
          }
          const inReach = endInReach(all.nests, A, B);
          if (!inReach || inReach.reason !== p.reason) return fail(p.reason);
          const what = key(inReach.at) === key(A) ? 'first' as const : 'last' as const, found = await nearestEnd(ask, all, what, 1, planned), word = what === 'first' ? 'from' : 'to';
          return found ? fail(p.reason, `call long_belt with ${word}_x ${found.to.x}, ${word}_y ${found.to.y}: ${found.tiles} tiles off, out of reach, and a way was planned to it`) : fail(`${p.reason} (a way was found to none of the nearest tried within ${END_NEAR} of it)`);
        }
        // much more of the land known: a way there is told as calls that each find theirs
        spent = 0;
        late = false;
        const l = await lookLand(h, boxAround([A, B], WIDE), B, A);
        const wide = l.ok ? { ...l.land, laid, nests: [...l.land.nests, ...known] } : undefined;
        if (wide) for (const t of avoid.values()) if (!wide.belts.at.has(key(t))) mark(wide.ground, t, TAKEN);
        if (wide) sum.seen = { box: boxAround([A, B], WIDE), print: printOf(l.ok ? l.land : wide, laid, known) };
        const round = wide && await planned(planSteps(ask, wide));
        if (round?.ok && !round.parts.length) { // it stands, on a way that leaves the strips
          Object.assign(sum, { tiles: lengthOf(round.line), stand: round.line.length, left: 0, line: round.line, through: true, needs: {}, missing: {} });
          delete sum.next_tile;
          return { ok: true, ...summary() };
        }
        if (round?.ok) {
          const calls = await checked(ask, wide!, round.line, planned);
          if (calls) {
            const needs = billOf(round.parts);
            Object.assign(sum, { tiles: lengthOf(round.line), needs, missing: await lacking(h, needs), minutes: minutesFor(round.parts.length), stand: round.line.length - round.parts.length, left: round.parts.length, nests: nestsBy(round.line, wide!.nests).slice(0, 6) });
            const words = `no way within ${STRIPS.at(-1)} tiles of the straight line, but one over the land known: ${sum.tiles} tiles, ${said(needs)}`;
            const next = `lay it as ${calls.length} calls of their own, in this order: ${calls.map((c, i) => `${i + 1}) from_x ${c.from.x} from_y ${c.from.y} to_x ${c.to.x} to_y ${c.to.y}${c.direction ? ` end_direction ${c.direction}` : ''}`).join('; ')}`;
            return o.dryRun ? { ok: true, next: `${note ? `${note}. ` : ''}${words[0]!.toUpperCase()}${words.slice(1)}. To build, ${next}`, ...summary() } : fail(`${note ? `${note}. ` : ''}${words}`, next);
          }
        }
        // a search that ran out of time says nothing about the land, and is searched again when asked again
        const unknown = () => { delete sum.seen; return fail(`${note ? `${note}. ` : ''}the planning time (${PLAN_MS / 1000} s) ran out before the search from ${key(A)} to ${key(B)} was over: whether there is a way is not known. Ask for a shorter stretch`); };
        if (late) return unknown();
        if (round?.ok) return fail(`${note ? `${note}. ` : ''}a way of ${lengthOf(round.line)} tiles over the land known was found, but it could not be cut into calls that each find theirs: ask for a shorter stretch`);
        const stood = standingRun(wide ?? all, A, B);
        const head = `${note ? `${note}. ` : ''}${stood ? `The run from ${key(A)} stands ${stood.length} ${stood.length === 1 ? 'belt' : 'belts'} to ${key(stood.at(-1)!)}. ` : ''}`;
        spent = 0;
        const lift = await liftSaid(ask, wide ?? all, stood, planned);
        if (lift) return fail(`${head}no way past the loose belts that stand. With ${lift.tiles.length} of them lifted a way was planned: ${lift.length} tiles. Nothing feeds them and no machine drops on them; look that nothing takes from them: ${lift.tiles.join(' ')}`,
          `lift the belts at ${lift.tiles.join(' ')} (pick_up_entity or robot_remove); then a dry run with from_x ${A.x} from_y ${A.y} to_x ${B.x} to_y ${B.y} tells how to lay it`);
        if (late) return unknown();
        late = false;
        const off = await planned(offSteps(ask, land!)), gets = p.gets ?? far.at;
        let nearer: string | undefined; // the same call to the tile the way gets to, when that has a way
        if (gets && key(gets) !== key(B)) { // the best that can be laid, and what stops it there
          const short = await planned(planSteps({ ...ask, to: gets }, all));
          sum.part = { to: gets, ...(short?.ok ? { tiles: lengthOf(short.line) } : {}) };
          if (short?.ok && key(gets) !== key(A) && dist(gets, B) <= SHORT_TILES) nearer = `call long_belt with to_x ${gets.x}, to_y ${gets.y}`;
        }
        spent = 0;
        const crossing = wide && !off ? await crossingSaid(h, ask, wide, stood, planned) : undefined;
        if (off) return fail(`${head}${p.reason}: the land at ${off.x},${off.y} is not on the map yet. Go there first (drive_to or walk_to), then call again${gets && sum.part ? `. A belt over the land known gets as far as ${key(gets)}` : ''}`);
        const got = sum.part ? `. A belt gets as far as ${key(gets!)}${sum.part.tiles ? ` (${sum.part.tiles} tiles)` : ''}, ${Math.round(dist(gets!, B))} tiles short of the end` : '';
        if (crossing) return fail(`${head}no land way from ${stood ? `the run's end ${key(stood.at(-1)!)}` : key(A)} to ${key(B)} on the charted land. ${crossing}${got}`, nearer);
        return fail(head + (sum.part ? `${p.reason}${got}; ${await stopsIt(h, ask, land!, gets!, B, planned)}${nearer ? '' : '. No call to there is given: that belt would end nowhere. Choose another end, or a way round, or clear what is in the way'}` : p.reason), nearer);
      }
      plan = p;
      nests = land!.nests;
      const stands = (e: PlanEntry) => land!.belts.at.has(key(tileOf(e)));
      const stood = p.line.filter((e) => !p.parts.includes(e)), firstOpen = p.parts[0], by = nestsBy(p.line, nests); // what stands may lie nearer than the plan keeps
      Object.assign(sum, { tiles: lengthOf(p.line), stand: stood.length, left: p.parts.length, needs: billOf(p.parts.filter((e) => !stands(e))), nests: by.slice(0, 6), keep: Math.min(p.keep, by[0]?.tiles ?? p.keep), line: stood, through: !p.parts.length });
      const others = othersBy(p.line, land!.belts, B, laid);
      if (others.length) sum.others = others; else delete sum.others;
      sum.missing = await lacking(h, sum.needs!);
      sum.minutes = minutesFor(p.parts.length);
      if (firstOpen) sum.next_tile = tileOf(firstOpen); else delete sum.next_tile;
      const last = p.line.at(-1)!, front = step(tileOf(last), last.direction!);
      if (o.join && land!.belts.at.has(key(front))) {
        const e: { name?: string; direction?: number } = await query(h.bridge, JOINED, { player: h.name, ...front });
        if (e.name && e.direction === DIR_NUM[opposite(last.direction!)]) return fail(`the last belt would face the standing belt at ${key(front)} head on`);
        if (e.name) sum.joined = { name: e.name, ...front, from: e.direction === DIR_NUM[last.direction!] ? 'behind' : 'side' };
      }
      const tail = land!.belts.at.get(key(A));
      if (tail) {
        const chain = follow(land!.belts, tail, B).line, end = chain.at(-1)!;
        sum.reached = { x: end.x, y: end.y };
        if (o.dryRun && firstOpen && !laid.has(key(A))) sum.carried_on = `a belt that no call with these ends laid stands at ${key(A)} and runs ${chain.length} ${chain.length > 1 ? 'belts' : 'belt'} to ${key(end)}: the run would be carried on from there, the first new part at ${key(tileOf(firstOpen))}`;
      }
      if (o.dryRun && by[0] && by[0].tiles < NEST_NEAR) sum.danger = [sum.danger, `the way passes ${by[0].tiles} tiles from the nest at ${by[0].x},${by[0].y}: under ${NEST_NEAR}, its biters may come while you lay there`].filter(Boolean).join('; ');
      if (o.dryRun) { sum.crossings = await crossingsOf(h, p.line); return { ok: true, ...(note ? { next: `${note}; this is the plan to there: call long_belt with from_x ${A.x} from_y ${A.y} to_x ${B.x} to_y ${B.y}` } : {}), ...summary() }; }
      if (sum.through) return { ok: true, ...summary() };
      if (round >= MAX_ROUNDS || idle >= 3) return fail(`${p.parts.length} parts could not be built: ${leftOut(sum.failed)}`, AGAIN);
      if (!held) {
        const no = await unfit(h, o.magazines) ?? await o.holds?.(p.parts);
        if (no) return fail(no);
        const there = known.find((c) => dist(c, firstOpen!) < FOE_TILES + 10);
        if (there) return fail(`not gone there: ${seenText(there, now())}, ${Math.round(dist(there, firstOpen!))} tiles from the next tile ${key(tileOf(firstOpen!))}`, `wait ${Math.max(1, Math.ceil((CROWD_MS - (now() - there.at)) / 60_000))} min in a safe place or fight them, then ${AGAIN}`);
        held = true;
      }

      // ----- build what the bag has parts for -----
      const me = await h.self();
      if (!me.reach) return fail('no character');
      const bag = new Map<string, number>();
      for (const s of [...me.inventory, ...(me.cursor ? [me.cursor] : [])]) bag.set(s.name, (bag.get(s.name) ?? 0) + s.count);
      let n = 0;
      for (; n < p.parts.length; n++) {
        const e = p.parts[n]!, has = bag.get(e.name) ?? 0;
        if (stands(e)) continue; // it is only turned
        if (has < 1) break;
        bag.set(e.name, has - 1);
      }
      if (n && n < p.parts.length && p.parts[n - 1]!.underground === 'input') n--;
      if (!n) return fail(`nothing laid: the bag is short of ${said(sum.missing)}`);
      const todo = p.parts.slice(0, n), off = (q: Pos) => Math.min(...plan!.line.map((e) => dist(e, q))), least = Math.min(...nests.map(off));
      let foe: Foe | undefined, looked = -Infinity, before: Pos[] = [], beforeAt = 0;
      const watch = async (): Promise<StopReason | undefined> => {
        if (foe) return 'alarm';
        if (Date.now() - looked < SIGHT_MS) return undefined;
        looked = Date.now();
        const v: View = await h.view();
        if (v.render_mode !== 'game') return undefined; // the map is open: what is read is round its centre, not the body
        const s = await enemiesInSight(h.bridge, h.name);
        // where the way itself passes a nest, those at home there do not count
        const by = Math.min(least, ...s.nests.filter((q) => !nests.some((k) => dist(k, q) < 1)).map(off));
        foe = foeOf(s, v.position, Math.min(FOE_TILES, Math.max(15, by - 20)), nests, todo);
        const near = comes(before, s.units, v.position, (looked - beforeAt) / 1000, [...nests, ...s.nests]);
        before = s.units;
        beforeAt = looked;
        if (!foe && near !== undefined) foe = foeOf(s, v.position, near + 20, nests, todo);
        if (foe?.nest) await Promise.resolve(knownTo(h.bridge)?.saw?.(s.nests, s.tick)).catch(() => {});
        return foe && 'alarm';
      };
      for (const e of todo) laid.add(key(tileOf(e)));
      await o.laying?.(todo.map(tileOf));
      const b: Built = { placed: sum.placed, already: 0, turned: 0, failed: [], cleared: sum.cleared, stop: null };
      const had = total(sum.placed);
      const end = deadline - CHECK_MS;
      let walked: string | undefined, goal = tileOf(todo[0]!);
      const run = await stoppable(async (sig) => {
        for (const near of together(todo)) {
          goal = tileOf(near[0]!);
          walked = await goTo(h, middle(goal), () => end - now());
          if (walked || endWanted()) return;
          delete b.builtAt; // the walk there is no time without a part placed
          await buildParts(h, near, { deadline: end, now, signal: sig, into: b, size, leaveOut: true });
          if (b.stop || sig.aborted) return;
        }
      }, { hands: h, limitMs: Math.max(1000, end - now()) + 60_000, watch, settleMs: 5000, ...(signal ? { signals: [signal] } : {}) });
      const cut = signal?.aborted ? stopReason(signal)! : run.why !== 'alarm' && b.stop?.interrupted; // the second: asked to end soon (endWanted)
      if (!cut && run.why !== 'alarm' && endWanted()) { await count().catch(() => {}); return stopped('takeover'); }
      if (cut) { await count().catch(() => {}); return stopped(cut); }
      if (run.error && !(run.error instanceof Cancelled)) throw run.error;
      sum.failed = b.failed;
      idle = total(sum.placed) > had || b.turned ? 0 : idle + 1;
      if (run.why === 'alarm' && foe) {
        const seen = foe as Foe;
        if (seen.nest) { nests.push({ ...seen.at }); if (now() < end - 20_000) continue; }
        let back = '';
        if (!seen.nest) { // off at once, the counting comes after
          void Promise.resolve(o.met?.({ x: seen.at.x, y: seen.at.y, count: seen.count ?? 1, at: now() })).catch(() => {});
          const body = (await h.self()).position, last = todo.reduce((best, e, i) => (dist(e, body) < dist(todo[best]!, body) ? i : best), 0), ahead = new Set(todo.slice(last + 1));
          back = await goBack(h, p.line.filter((e) => !ahead.has(e)), { nests, now, until: now() + BACK_SECONDS * 1000, defend: o.defend, ...(signal ? { signal } : {}) });
        }
        await count().catch(() => {});
        return fail(`stopped: ${seen.text}.${back} ${sum.stand} of ${plan.line.length} parts stand`, `${seen.nest ? '' : 'fight them or wait until they are gone, then '}${AGAIN}`);
      }
      if (b.belts_broken) { await count(); return fail(b.stop?.reason ?? 'a standing belt is broken'); }
      if (walked) { await count(); return fail(`could not get to the next tile ${key(goal)}: ${walked}`, `go near ${key(goal)} first (drive_to), then ${AGAIN}`); }
      if (now() >= end - 5000 || run.why === 'timeout') { // a stretch that took longer than its own share is planned again
        await count();
        const words = `${sum.stand} of ${plan.line.length} parts stand${sum.reached ? `, without a gap to ${key(sum.reached)}` : ''}`;
        return total(sum.placed) || b.turned ? { ok: true, next: `not finished, the time of this call is over: ${words}. ${AGAIN[0]!.toUpperCase()}${AGAIN.slice(1)}`, ...summary() } : fail(`time ran out with nothing laid: ${words}${b.failed.length ? `: ${leftOut(b.failed)}` : ''}`, AGAIN);
      }
      if (n < p.parts.length && !b.failed.length) {
        await count();
        sum.missing = await lacking(h, sum.needs!);
        return fail(`the bag is empty of ${Object.keys(sum.missing).join(' and ')}: ${sum.stand} of ${plan.line.length} parts stand, ${said(sum.missing)} more needed`, `fetch them, then ${AGAIN}`);
      }
      // What would not be built is gone round; a wood is cleared in smaller bites.
      if (b.failed.some((f) => /trees and rocks on the site are more than/.test(f.reason))) size = 6;
      else for (const f of b.failed) if (!NOT_REACHED.test(f.reason)) avoid.set(key(tileOf(f.position)), tileOf(f.position));
      if (b.failed.some((f) => NOT_REACHED.test(f.reason)) || idle) await stepOut(h, p.line.filter((e) => !todo.includes(e) || stands(e)));
    }
  } catch (e) {
    await h.releaseAll().catch(() => {});
    await h.clearCursor().catch(() => {});
    if (e instanceof Cancelled) return stopped(stopReason(signal) ?? e.why);
    const m = e instanceof Error ? e.message : String(e);
    return fail(/no character|character is nil|nil value/i.test(m) ? 'no character' : `error: ${m}`);
  }
}

/** The parts in groups a body builds in one place after another: holes far apart are walked to one by one. */
function together(list: PlanEntry[]): PlanEntry[][] {
  const out: PlanEntry[][] = [];
  for (const [i, e] of list.entries()) if (i && dist(list[i - 1]!, e) <= 20) out.at(-1)!.push(e); else out.push([e]);
  return out;
}

/** The body did not come near enough: nothing is wrong with the tile. */
const NOT_REACHED = /could not walk there|no place found|not reached|^stuck|^timeout|^no path/;

/** A body caught between trees (its walk keeps trying a gap that is too narrow) gets out over the nearest belt tiles, which are open ground. */
async function stepOut(h: LongHands, line: PlanEntry[]): Promise<void> {
  const from = (await h.self()).position;
  for (const e of [...line].sort((a, b) => dist(a, from) - dist(b, from)).filter((_, i) => i % 3 === 0).slice(0, 4)) {
    await h.walkTo({ x: e.x, y: e.y }, 0.6, 4000);
    if (dist((await h.self()).position, from) > 1.5) return;
  }
}

const total = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
const minutesFor = (parts: number) => Math.ceil((parts * PART_SECONDS) / 6) / 10;

/** How far off the nearest enemy is that runs at the body: nearer to where the body is now than any was a look ago, and one of them can have come from there. One that
 *  only came in sight or hatched does not run, and those within HOME_TILES of a nest are at home. */
export function comes(before: Pos[], units: Pos[], body: Pos, seconds: number, nests: Pos[]): number | undefined {
  const t = Math.max(0.4, seconds), out = (l: Pos[]) => l.filter((u) => !nests.some((n) => dist(n, u) < HOME_TILES)), was = out(before);
  const least = Math.min(...was.map((u) => dist(u, body)));
  const far = out(units).filter((u) => dist(u, body) <= COMING_TILES && least - dist(u, body) >= RUNNING * t && was.some((w) => dist(w, u) <= FASTEST * t + 1)).map((u) => dist(u, body));
  return far.length ? Math.min(...far) : undefined;
}

/** What of the enemies in sight stops the work: some near the body, or a nest nobody knew within reach of what is still to be laid. */
export function foeOf(s: InSight, body: Pos, near: number, known: Pos[], todo: PlanEntry[]): Foe | undefined {
  const units = s.units.filter((u) => dist(u, body) <= near);
  if (units.length) {
    const at = units.reduce((a, b) => (dist(b, body) < dist(a, body) ? b : a));
    return { text: `${units.length} ${units.length > 1 ? 'enemies' : 'enemy'} within ${Math.round(near)} tiles, the nearest ${Math.round(dist(at, body))} tiles off at ${Math.round(at.x)},${Math.round(at.y)}`, at, count: units.length };
  }
  const nest = s.nests.find((n) => !known.some((k) => dist(k, n) < 1) && todo.some((e) => dist(e, n) < KEEPS[0]!));
  return nest && { text: `a nest nobody had seen lies ${Math.round(Math.min(...todo.map((e) => dist(e, nest))))} tiles from the way, at ${Math.round(nest.x)},${Math.round(nest.y)}`, at: { ...nest }, nest: true };
}

/** Walks to within reach of a place however far, in stretches; the reason when it does not get there. */
async function goTo(h: LongHands, to: Pos, left: () => number): Promise<string | undefined> {
  for (let was = Infinity; ;) {
    const far = dist((await h.self()).position, to);
    if (far <= FAR_WALK) return undefined;
    if (left() < 5000) return 'time ran out on the way there';
    // a walk takes up to 100 s: a new order ends it on the way
    const r = await stoppable(() => h.walkTo(to, FAR_WALK - 4, Math.min(100_000, left())), { hands: { releaseAll: () => h.releaseAll() }, limitMs: 130_000, watch: async () => (endWanted() ? 'takeover' : undefined) });
    if (endWanted()) return undefined;
    if (r.error) throw r.error;
    const w = r.value ?? { ok: false, reason: 'the walk was stopped' };
    if (w.ok) return undefined;
    const now = dist((await h.self()).position, to);
    if (now > Math.min(was, far) - 20) return w.reason;
    was = now;
  }
}

/** The next place to go back to: along the belt, on the side of it that leads away from them, else any way that does (the step back of a fight). */
export function nextBack(line: PlanEntry[], at: Pos, foes: Pos[], nests: Pos[]): Pos | undefined {
  const i = line.reduce((best, e, k) => (dist(e, at) < dist(line[best]!, at) ? k : best), 0), near = (p: Pos) => Math.min(...foes.map((f) => dist(f, p)));
  const along = !line.length || dist(line[i]!, at) > 30 ? [] : [-1, 1].flatMap((d) => {
    let k = i;
    while (line[k + d] && dist(line[k]!, at) < LEG_BACK) k += d;
    // at the end of the belt the other way along it leads to them again
    return dist(line[k]!, at) < 5 || near(line[k]!) < near(at) + 3 ? [] : [{ x: line[k]!.x, y: line[k]!.y }];
  }).sort((a, b) => near(b) - near(a));
  for (const came of along) { const p = stepBack(at, LEG_BACK + 10, { came, enemies: foes, nests, worms: [] }); if (p && dist(p, came) < 1) return came; }
  return stepBack(at, LEG_BACK, { ...(along[0] ? { came: along[0] } : {}), enemies: foes, nests, worms: [] });
}

/** Goes back until no enemy follows; what catches up is shot at. Says how it went. */
async function goBack(h: LongHands, line: PlanEntry[], o: { nests: Pos[]; now: () => number; until: number; defend?: LongOptions['defend']; signal?: AbortSignal }): Promise<string> {
  let gone = 0, calm = 0, fought = 0, stood = 0, at = (await h.self()).position;
  const words = (end: string) => `${gone < 3 ? '' : ` You went back ${Math.round(gone)} tiles${line.some((e) => dist(e, at) < 6) ? ' along the belt' : ''} to ${Math.round(at.x)},${Math.round(at.y)}`}${fought ? `${gone < 3 ? ' You' : ' and'} shot at those that caught up` : ''}${gone < 3 && !fought ? ' You' : ','} ${end}.`;
  while (o.now() < o.until && gone < BACK_TILES && !o.signal?.aborted) {
    const foes = (await enemiesInSight(h.bridge, h.name)).units.filter((u) => dist(u, at) <= FOLLOW_TILES), near = Math.min(...foes.map((f) => dist(f, at)));
    if (!foes.length) {
      if (++calm >= CALM_LOOKS) return words(gone < 3 && !fought ? 'did not have to go back: they are gone' : 'nothing follows');
      await rest(700, o.signal);
      continue;
    }
    calm = 0;
    if (near <= CAUGHT_TILES && o.defend && fought < 6) {
      fought++;
      await o.defend(foes.reduce((a, b) => (dist(b, at) < dist(a, at) ? b : a)), Math.max(10, Math.min(45, (o.until - o.now()) / 1000)));
    } else {
      const to = nextBack(line, at, foes, o.nests);
      if (!to && ++stood >= 3) return words('found no place farther from them');
      if (to) await h.walkTo(to, 3, 6000); else await rest(700, o.signal);
    }
    const p = (await h.self()).position;
    gone += dist(p, at);
    at = p;
  }
  return words('they still follow');
}

/** The pieces of a way found on the wide land, each planned as its own call would: undefined when one of them has none. */
async function checked(ask: LongAsk, land: LongLand, line: PlanEntry[], planned: Planned): Promise<Call[] | undefined> {
  const calls = cutPieces(line);
  for (const [i, c] of (calls ?? []).entries()) {
    const ground = crop(land.ground, boxAround([c.from, c.to], STRIPS[0]!));
    const r = await planned(planSteps({ from: c.from, to: c.to, under: ask.under, ...(c.direction ? { endDirection: c.direction } : i === calls!.length - 1 && ask.endDirection ? { endDirection: ask.endDirection } : {}), ...(i === calls!.length - 1 && ask.join ? { join: true } : {}) }, { ...land, ground }));
    if (!r?.ok) return undefined;
    if (!c.direction && ask.endDirection) c.direction = ask.endDirection;
  }
  return calls;
}

/** With no way on the wide land: the narrowest water that keeps off the nests, as tiles of landfill, and the nest that blocks. */
/** The belts that stand from the first tile on. */
function standingRun(land: LongLand, A: Pos, B: Pos): Piece[] | undefined {
  const first = land.belts.at.get(key(A));
  return first && follow(land.belts, first, B).line;
}
/** The loose belts that must go for a way: planned without all of them, then again without only those the way takes. */
async function liftSaid(ask: LongAsk, land: LongLand, stood: Piece[] | undefined, planned: Planned): Promise<{ tiles: string[]; length: number } | undefined> {
  const g = land.ground, edge = (t: Pos) => [[-2, 0], [2, 0], [0, -2], [0, 2]].some(([x, y]) => cellAt(g, { x: t.x + x!, y: t.y + y! }) === UNKNOWN);
  const lines = liftable(land.belts.at, land.belts.drops, new Set(stood?.map(key)), edge);
  const without = async (tiles: string[]) => {
    const ground = copyGround(g), at = new Map(land.belts.at);
    for (const k of tiles) { const p = at.get(k)!; ground.cells[(p.y - g.y) * g.w + p.x - g.x] = 0; at.delete(k); }
    const r = await planned(planSteps(ask, { ...land, ground, belts: { at, drops: land.belts.drops } }));
    return r?.ok ? r : undefined;
  };
  // those near where the run ends first: a far stretch of belt is more likely something that is still wanted
  const end: Pos = stood?.at(-1) ?? tileOf(ask.from);
  let tried = 0;
  for (const near of [...LIFT_NEAR, Infinity]) {
    const those = lines.filter((l) => l.some((k) => dist(land.belts.at.get(k)!, end) <= near)), all = [...new Set(those.flat())];
    if (all.length === tried) continue;
    tried = all.length;
    const free = await without(all);
    if (!free) continue;
    const used = new Set(free.parts.map((e) => key(tileOf(e))));
    const few = all.filter((k) => used.has(k));
    for (const k of [...few]) { const pair = land.belts.at.get(k)!.pair; if (pair && all.includes(pair) && !few.includes(pair)) few.push(pair); }
    for (const tiles of [few, [...new Set(those.filter((l) => l.some((k) => used.has(k))).flat())]]) {
      const r = tiles.length && tiles.length <= MOST_LIFTED ? await without(tiles) : undefined;
      if (r) return { tiles, length: lengthOf(r.line) };
    }
  }
  return undefined;
}
const LIFT_NEAR = [20, 60];
/** More belts than this are a line, not something left lying. */
const MOST_LIFTED = 60;
/** What the map showed, as one short mark. */
function printOf(land: LongLand, laid: ReadonlySet<string>, crowds: Crowd[]): string {
  const h = createHash('sha1').update(land.ground.cells);
  h.update(JSON.stringify([[...land.belts.at.values()].map((p) => `${p.x},${p.y},${p.d},${p.kind}`).sort(), [...land.belts.drops].sort(),
    land.nests.map((n) => `${Math.round(n.x)},${Math.round(n.y)}`).sort(), laid.size, crowds.map(key)]));
  return h.digest('hex');
}
/** What stops a way, measured from where the run ends. */
async function crossingSaid(h: LongHands, ask: LongAsk, land: LongLand, stood: Piece[] | undefined, planned: Planned): Promise<string | undefined> {
  const end = stood?.at(-1), front = end && step(end, end.d);
  const A = front && !(cellAt(land.ground, front) & TAKEN) ? front : end ? { x: end.x, y: end.y } : tileOf(ask.from), B = tileOf(ask.to), out: string[] = [];
  const from = end ? "the run's end" : 'the first tile';
  const shut = land.nests.map((n) => ({ n, r: keptFrom(n, KEEPS.at(-1)!, [A, B]) }));
  const runs = await planned(barrierSteps(land.ground, A, B, ask.under, (t) => shut.some((s) => dist(middle(t), s.n) < s.r)));
  if (runs?.length) {
    const tiles = runs.flat(), read = await readNames(h.bridge, h.name, tiles.slice(0, 200));
    const wet = tiles.filter((_, i) => /water|wetland/.test(read[i] ?? ''));
    const where = runs.map((r) => `${r.length} tiles from ${key(r[0]!)} to ${key(r.at(-1)!)}`).join(', ');
    if (wet.length) {
      const ground = copyGround(land.ground);
      for (const t of wet) ground.cells[(t.y - ground.y) * ground.w + t.x - ground.x] = 0;
      const ok = (await planned(planSteps(ask, { ...land, ground })))?.ok === true;
      out.push(`Narrowest water to cross: ${where}; landfill on ${wet.length} water tiles ${ok ? 'lets the belt pass (a way was planned so)' : 'alone gives no way'}`);
    } else out.push(`Narrowest barrier: ${where} (${[...new Set(read.filter((n) => n !== 'obstacle'))].slice(0, 4).join(', ') || 'things that stand there'})`);
  }
  const open = land.nests.length ? await planned(planSteps(ask, { ...land, nests: [] })) : undefined;
  if (open?.ok) {
    const near = (n: LongNest) => Math.min(...open.line.map((e) => dist(e, n)));
    const by = land.nests.filter((n) => near(n) < keptFrom(n, KEEPS.at(-1)!, [A, B])).sort((a, b) => dist(middle(A), a) - dist(middle(A), b))[0];
    if (by) out.push(`The nest at ${Math.round(by.x)},${Math.round(by.y)}, ${Math.round(dist(middle(A), by))} tiles from ${from}, blocks: without it a way passes ${Math.floor(near(by))} tiles from it`);
  }
  return out.length ? out.join('. ') : undefined;
}

/** What stands between the tile a way gets to and the end, in words. */
async function stopsIt(h: LongHands, ask: LongAsk, land: LongLand, gets: Pos, B: Pos, planned: Planned): Promise<string> {
  const { tiles, nest } = inTheWay(land, gets, B), a = tiles[0], b = tiles.at(-1);
  if (!a || !b) return 'what stands beyond is not on the straight line';
  if (nest) return `the nest at ${Math.round(nest.x)},${Math.round(nest.y)} is in the way there`;
  const dark = tiles.filter((t) => cellAt(land.ground, t) === UNKNOWN).length;
  const read = dark === tiles.length ? [] : await readNames(h.bridge, h.name, tiles.slice(0, 100));
  const names = [...new Set(read.filter((n) => n !== 'obstacle'))].slice(0, 4);
  const said = `in the way there, on the straight line: ${[...names, ...(dark ? ['land that is not on the map'] : [])].join(', ') || 'things that stand there'} from ${key(a)} to ${key(b)}`;
  const long = tiles.length > ask.under ? ` (${tiles.length} tiles, more than the ${ask.under} an underground-belt hides; fast 6, express 8, turbo 10, by hand with build_plan)` : '';
  const wet = tiles.filter((_, i) => read[i] === 'water');
  if (!wet.length) return said + long;
  // would the run pass with this water filled?
  const ground = copyGround(land.ground);
  for (const t of wet) ground.cells[(t.y - ground.y) * ground.w + t.x - ground.x] = 0;
  const filled = (await planned(planSteps(ask, { ...land, ground })))?.ok === true;
  return `${said}${long}. Landfill on those ${wet.length} water tiles ${filled ? 'lets the belt pass (a way was planned so)' : 'alone does not open a way'}`;
}
