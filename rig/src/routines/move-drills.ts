// Routine move_drills (plain code, no model; build_mine with move_empty): takes up the drills of one belt that stand on mined-out ground and
// puts them back in rows along a new belt on the nearest rich ore of the same field, joined to the belt they fed, with poles from the network
// there. planMove is the pure part. Pre: a character on that surface, belts and poles in the bag. Post (ok): every drill that found a place
// stands and was read back; wrong names each that does not work. A stopped call is gone on with by the same call. Expected situations come
// back as a result, never a throw.
//
//   D D | D D |      two drills, a gap with a pole, two drills; big drills have a pole between any two
//   >>>>>>>>>>>>>>   the new belt, on to the old one: behind its first tile (both lanes) or into its side (one lane)
//   D D | D D |
import { Cancelled, STOP_WORDS, runningSignal, stopReason, type StopReason } from '../cancel.ts';
import { DIRS, tileOf, turn, vec, opposite, type Dir } from '../build.ts';
import { clusters, DRILLS, dugAt, EMPTY, FIELD_GAP, LINE_ORES, LINES, noteDug, oneOre } from '../dry-drills.ts';
import type { Player } from '../player.ts';
import type { Looks } from '../looks.ts';
import type { Memory } from '../memory.ts';
import { readPlace } from '../place.ts';
import { inAreas } from '../demolishers.ts';
import { CHARTED, query, resources, type Pos } from '../senses.ts';
import { seenSoFar } from '../threats.ts';
import { BELT, billOf, boxAround, buildParts, copyGround, lacking, lookGround, mark, NATURAL, parts, routeBelt, said, showBox, TAKEN, UNDER, type Built, type Ground, type RouteHands } from './belt-route.ts';
import type { PlanEntry, Problem } from './build-plan.ts';

export const MOVE_DRILLS = { name: 'move_drills', version: 2 } as const;
export const MOVE_SECONDS = 420;
/** Ground with less ore than this many minutes of digging under a drill is no place for it. */
export const MIN_MINUTES = 60;
/** From this much on (minutes) more ore under the drills is worth no longer way. */
export const RICH_MINUTES = 600;
/** Tiles round the empty drills that are looked at: ore in there is the same field. */
export const LOOK = 44;
/** Tiles a basic underground pair passes under. */
const UNDERPASS = 4;
/** Rows of belt one call may lay, each with its own join. */
const MAX_ROWS = 3;
/** A nest this near to the straight way to the next field is named. */
const NEST_NEAR = 60;
/** How far off the empty drills may be from the point given. */
const AT_NEAR = 40;

export const POLES: Record<string, { size: number; supply: number; wire: number }> = {
  'medium-electric-pole': { size: 1, supply: 3.5, wire: 9 },
  'small-electric-pole': { size: 1, supply: 2.5, wire: 7.5 },
  substation: { size: 2, supply: 9, wire: 18 },
  'big-electric-pole': { size: 2, supply: 2, wire: 32 },
};
const TIERS = ['transport-belt', 'fast-transport-belt', 'express-transport-belt', 'turbo-transport-belt'];
const underOf = (belt: string) => belt.replace('transport-belt', 'underground-belt');

export type SeenBelt = { name: string; type: string; x: number; y: number; direction: Dir; end?: 'input' | 'output' };
export type SeenDrill = { name: string; x: number; y: number; drop: Pos; status: string; /** Under the fog of the map: its status is not known. */ hidden?: boolean; /** An empty one: the ores of the whole line of belt it drops on. */ carries: string[]; /** What it digs. */ ore?: string; /** An empty one: what this player last saw it dig. */ dug?: string; digs: boolean };
export type MoveLook = {
  ground: Ground;
  /** Ore of the wanted kind, a number a tile of the ground: what the game writes at the hand that holds a drill over it. */ ore: Float64Array;
  /** Tiles with another ore. */ other: Uint8Array;
  drills: SeenDrill[]; belts: SeenBelt[]; poles: { name: string; x: number; y: number }[];
  /** Seconds one piece of this ore takes at speed 1. */ time: number;
  /** The ore needs a fluid to be dug. */ fluid?: string;
};
/** What has to find a place: drills of one kind, the tiles they dropped on, and the ground they leave. */
export type MoveWish = { kind: string; count: number; drops: Pos[]; leave: Pos[]; bag: Record<string, number> };
export type Placed = { name: string; x: number; y: number; direction: Dir; minutes: number };
export type MovePlan = {
  belts: PlanEntry[]; drills: Placed[]; poles: PlanEntry[];
  /** Where each new belt runs into the old one. */ joins: { x: number; y: number; into: 'start' | 'side' }[];
  notes: string[];
};
type Target = { to: Pos; way: Dir; belt: Pos; into: 'start' | 'side' };

const key = (x: number, y: number) => `${x},${y}`;
const at = (p: Pos) => `${p.x}, ${p.y}`;
const tk = (p: Pos) => key(Math.floor(p.x), Math.floor(p.y));
const far = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

// ---------- the old belt ----------

/** The belts by tile, and for each belt those it runs into. */
function network(belts: SeenBelt[]) {
  const on = new Map<string, number>();
  const tiles = (b: SeenBelt): Pos[] => { const v = vec(b.direction); return b.type === 'splitter' ? [-0.5, 0.5].map((k) => ({ x: b.x + k * v.y, y: b.y + k * v.x })) : [b]; };
  belts.forEach((b, i) => { for (const t of tiles(b)) on.set(tk(t), i); });
  const outs = belts.map((b): number[] => {
    const v = vec(b.direction);
    if (b.end === 'input') {
      for (let k = 1; k <= 10; k++) { const j = on.get(tk({ x: b.x + k * v.x, y: b.y + k * v.y })), e = j === undefined ? undefined : belts[j]!; if (e?.name === b.name && e.end === 'output' && e.direction === b.direction) return [j!]; }
      return [];
    }
    return tiles(b).flatMap((t) => { const j = on.get(tk({ x: t.x + v.x, y: t.y + v.y })); return j === undefined || belts[j]!.direction === opposite(b.direction) || belts[j]!.end === 'output' ? [] : [j]; });
  });
  const ins: number[][] = belts.map(() => []);
  outs.forEach((l, i) => { for (const j of l) ins[j]!.push(i); });
  return { on, ins, outs };
}

/** The places where a new belt can join the line these tiles are on: its first tile, else the side of a tile the drills dropped on. */
export function targetsOf(belts: SeenBelt[], drops: Pos[], ground: Ground): Target[] {
  const { on, ins } = network(belts), out = new Map<string, Target>();
  const start = drops.flatMap((d) => on.get(key(d.x, d.y)) ?? []), up = new Set(start);
  for (const i of up) for (const j of ins[i]!) up.add(j);
  const inside = (b: SeenBelt) => b.x > ground.x + 2 && b.y > ground.y + 2 && b.x < ground.x + ground.w - 2 && b.y < ground.y + ground.h - 2;
  const add = (b: SeenBelt, into: Target['into']) => { for (const way of DIRS) if (way !== opposite(b.direction) && (into === 'start' || way !== b.direction)) { const v = vec(way), to = { x: b.x - v.x, y: b.y - v.y }; out.set(`${at(to)} ${way}`, { to, way, belt: { x: b.x, y: b.y }, into }); } };
  for (const i of new Set(start)) if (belts[i]!.type === 'transport-belt') add(belts[i]!, 'side');
  // A first tile bends to what feeds it, so both lanes stay full whichever side it comes from.
  for (const i of up) if (!ins[i]!.length && belts[i]!.type === 'transport-belt' && inside(belts[i]!)) add(belts[i]!, 'start');
  return [...out.values()];
}

export type EmptyGroup = { drills: SeenDrill[]; /** Empty drills there that another call moves. */ rest: number; beltless: number; /** The nearest empty drill whose line is not known to be of this ore alone, and the ores known of that line. */ strange?: { at: Pos; ores: string[] } };
/** The empty drills round a point that one call moves: of one kind, on one line of belt known to be of this ore alone, joined by FIELD_GAP. */
export function emptyGroup(look: Pick<MoveLook, 'drills' | 'belts'>, ore: string, near: Pos): EmptyGroup {
  const all = look.drills.filter((d) => d.status === EMPTY && !d.hidden && DRILLS[d.name]);
  const { on, ins, outs } = network(look.belts), line = new Map<number, number>();
  look.belts.forEach((_, i) => { if (line.has(i)) return; const todo = [i]; line.set(i, i); while (todo.length) { const j = todo.pop()!; for (const k of [...ins[j]!, ...outs[j]!]) if (!line.has(k)) { line.set(k, i); todo.push(k); } } });
  const lineOf = (d: SeenDrill) => { const b = on.get(key(d.drop.x, d.drop.y)); return b === undefined ? undefined : line.get(b); };
  const known = new Map<number, Set<string>>();
  for (const d of all) { const l = lineOf(d); if (l !== undefined) known.set(l, new Set([...known.get(l) ?? [], ...d.carries, ...(d.dug ? [d.dug] : [])])); }
  const onBelt = all.filter((d) => lineOf(d) !== undefined), oresOf = (d: SeenDrill) => [...known.get(lineOf(d)!)!].sort();
  const fed = onBelt.filter((d) => d.digs && oneOre(oresOf(d)) === ore);
  const odd = onBelt.filter((d) => oneOre(oresOf(d)) !== ore && far(d, near) <= AT_NEAR).sort((a, b) => far(a, near) - far(b, near))[0];
  const groups = clusters(fed, (a, b) => a.name === b.name && lineOf(a) === lineOf(b) && far(a, b) <= FIELD_GAP).map((l) => ({ l, d: Math.min(...l.map((x) => far(x, near))) })).filter((g) => g.d <= AT_NEAR).sort((a, b) => a.d - b.d);
  const drills = groups[0]?.l ?? [];
  return { drills, rest: fed.length - drills.length, beltless: all.length - onBelt.length, ...(odd ? { strange: { at: { x: odd.x, y: odd.y }, ores: oresOf(odd) } } : {}) };
}

/** Why no drill for this ore goes on a line, and what to do. */
export function strangeLine(ore: string, line: { at: Pos; ores: string[] }): { reason: string; next: string } {
  const { ores } = line, others = ores.filter((x) => x !== ore);
  return others.length
    ? { reason: `the line of belt at ${at(line.at)} is not of ${ore} alone: ${ores.join(' and ')} ${ores.length > 1 ? 'are' : 'is'} on it or was dug for it. No ${ore} drill goes there`,
      next: ores.length > 1 ? 'check what the belt feeds and where the wrong ore comes from; when it is off the belt, the same call again' : `check what the belt feeds; if that is ${ores[0]}, the same call with ore ${ores[0]}` }
    : { reason: `the ore of the line of belt at ${at(line.at)} is not known: no ore is on it, and you never saw its drills dig`,
      next: `check what the belt feeds; if that is ${ore}, pick these drills up, build_mine a new mine and route_belt its output to that belt` };
}

// ---------- the plan ----------

/** Plans where the drills go. Pure. used up: no place with MIN_MINUTES of ore is left in the look. */
export function planMove(look: MoveLook, o: MoveWish): { ok: true; plan: MovePlan } | { ok: false; reason: string; usedUp?: boolean } {
  if (look.fluid) return { ok: false, reason: `this ore needs ${look.fluid} at every drill: move these drills by hand` };
  // The pole the bag has enough of; when none does, the medium one, which needs no wood.
  let first: ReturnType<typeof planWith> | undefined;
  for (const pole of Object.keys(POLES)) if ((o.bag[pole] ?? 0) > 0) {
    const r = planWith(look, o, pole);
    if (r.ok && r.plan.poles.every((p) => (o.bag[p.name] ?? 0) >= r.plan.poles.filter((q) => q.name === p.name).length)) return r;
    first ??= r;
  }
  return first ?? planWith(look, o, 'medium-electric-pole');
}

function planWith(look: MoveLook, o: MoveWish, poleName: string): { ok: true; plan: MovePlan } | { ok: false; reason: string; usedUp?: boolean } {
  const g = copyGround(look.ground), { w: W, h: H } = g, d = DRILLS[o.kind]!, half = (d.size - 1) / 2, rate = d.perMinute / look.time;
  // The ground of the empty drills is free once they are up.
  for (const p of o.leave) for (let x = -half; x <= half; x++) for (let y = -half; y <= half; y++) { const cx = Math.floor(p.x + x) - g.x, cy = Math.floor(p.y + y) - g.y; if (cx >= 0 && cy >= 0 && cx < W && cy < H) g.cells[cy * W + cx] = 0; }
  const plan: MovePlan = { belts: [], drills: [], poles: [], joins: [], notes: [] };
  const targets = targetsOf(look.belts, o.drops, g);
  if (!targets.length) return { ok: false, reason: 'the belt these drills fed is gone: build_mine a new mine and route_belt its output' };
  /** How many drills share a tile of ore. */
  const share = new Uint8Array(W * H);
  const cover = (p: Pos, kind: string) => { const r = DRILLS[kind]!.reach; for (let x = -r; x <= r; x++) for (let y = -r; y <= r; y++) { const cx = Math.floor(p.x) + x - g.x, cy = Math.floor(p.y) + y - g.y; if (cx >= 0 && cy >= 0 && cx < W && cy < H) share[cy * W + cx]!++; } };
  for (const s of look.drills) if (DRILLS[s.name] && s.status !== EMPTY && !o.leave.some((l) => l.x === s.x && l.y === s.y)) cover(s, s.name);
  let why: { reason: string; usedUp?: boolean } | undefined;
  for (let n = 0; n < MAX_ROWS && plan.drills.length < o.count; n++) {
    const row = nextRow(look, g, share, targets, o.count - plan.drills.length, o.kind, poleName, rate);
    if (!row.ok) { why = row; break; }
    plan.drills.push(...row.drills); plan.belts.push(...row.belts); plan.poles.push(...row.poles); plan.joins.push(row.join);
    for (const x of row.drills) { cover(x, o.kind); for (let a = -half; a <= half; a++) for (let b = -half; b <= half; b++) mark(g, tileOf({ x: x.x + a, y: x.y + b }), TAKEN); }
    for (const x of [...row.belts, ...row.poles.flatMap(poleTiles)]) mark(g, tileOf(x), TAKEN);
  }
  if (!plan.drills.length) return { ok: false, ...why! };
  for (const x of plan.drills) x.minutes = Math.floor(minutesAt(look, share, x, d.reach) / rate);
  const poor = plan.drills.filter((x) => x.minutes < MIN_MINUTES);
  if (poor.length) plan.notes.push(`${poor.length} of the new places have less than ${MIN_MINUTES} minutes of ore, as the drills share it: ${poor.map((x) => `${at(x)} (${x.minutes})`).join('; ')}`);
  if (plan.drills.length < o.count) plan.notes.push(`${o.count - plan.drills.length} drills find no place on this field and stay in your bag`);

  // ----- power: the new poles among each other, then to the network the empty drills hung on -----
  const kinds = [poleName, ...(poleName !== 'big-electric-pole' ? ['big-electric-pole'] : [])];
  const old = look.poles.filter((p) => POLES[p.name]);
  const live = old.filter((p) => { const k = POLES[p.name]!; return o.leave.some((l) => Math.abs(l.x - p.x) < k.supply + d.size / 2 && Math.abs(l.y - p.y) < k.supply + d.size / 2); });
  const wired = (a: { name: string } & Pos, b: { name: string } & Pos) => far(a, b) <= Math.min(POLES[a.name]!.wire, POLES[b.name]!.wire);
  const chain = (from: { name: string } & Pos, to: { name: string } & Pos): PlanEntry[] | null => {
    for (const name of kinds) {
      const k = POLES[name]!, list: PlanEntry[] = [], ground = copyGround(g);
      for (let cur: { name: string } & Pos = from; !wired(cur, to);) {
        let best: PlanEntry | undefined, least = far(cur, to) - 0.5;
        const r = Math.min(POLES[cur.name]!.wire, k.wire), off = k.size === 2 ? 0 : 0.5;
        for (let x = Math.ceil(cur.x - r); x <= cur.x + r; x++) for (let y = Math.ceil(cur.y - r); y <= cur.y + r; y++) {
          const p: PlanEntry = { name, x: x + off, y: y + off };
          if (far(p, cur) <= r && far(p, to) < least && poleTiles(p).every((t) => isFree(ground, t))) { least = far(p, to); best = p; }
        }
        if (!best || list.length > 12) { list.length = 0; break; }
        list.push(best); for (const t of poleTiles(best)) mark(ground, tileOf(t), TAKEN);
        cur = best;
      }
      if (list.length) return list;
    }
    return null;
  };
  const join = (list: ({ name: string } & Pos)[], more: ({ name: string } & Pos)[]): boolean => {
    const pair = list.flatMap((a) => more.map((b) => ({ a, b, d: far(a, b) }))).sort((x, y) => x.d - y.d)[0];
    if (!pair || list.some((a) => more.some((b) => wired(a, b)))) return !!pair;
    const extra = chain(pair.a, pair.b);
    if (!extra) return false;
    plan.poles.push(...extra); for (const p of extra) for (const t of poleTiles(p)) mark(g, tileOf(t), TAKEN);
    return true;
  };
  for (let k = 0; k < 8; k++) {
    const nets = clusters([...plan.poles], wired);
    if (nets.length < 2 || !join(nets[0]!, nets.slice(1).flat())) break;
  }
  if (!join([...plan.poles], live.length ? live : old)) plan.notes.push(old.length ? 'no way for poles to the network there: join them yourself' : 'no pole of a network is near: join the new poles yourself');
  return { ok: true, plan };
}

const poleTiles = (p: { name: string } & Pos): Pos[] => (POLES[p.name]!.size === 1 ? [p] : [{ x: p.x - 0.5, y: p.y - 0.5 }, { x: p.x + 0.5, y: p.y - 0.5 }, { x: p.x - 0.5, y: p.y + 0.5 }, { x: p.x + 0.5, y: p.y + 0.5 }]);
const isFree = (g: Ground, p: Pos): boolean => { const x = Math.floor(p.x) - g.x, y = Math.floor(p.y) - g.y; return x >= 0 && y >= 0 && x < g.w && y < g.h && !(g.cells[y * g.w + x]! & TAKEN); };
/** Ore under a drill, a tile that several dig in parts. */
function minutesAt(look: MoveLook, share: Uint8Array, p: Pos, reach: number): number {
  const g = look.ground;
  let sum = 0;
  for (let x = -reach; x <= reach; x++) for (let y = -reach; y <= reach; y++) {
    const cx = Math.floor(p.x) + x - g.x, cy = Math.floor(p.y) + y - g.y;
    if (cx >= 0 && cy >= 0 && cx < g.w && cy < g.h) { const i = cy * g.w + cx; sum += look.ore[i]! / Math.max(1, share[i]!); }
  }
  return sum;
}

type RowPlan = { ok: true; drills: Placed[]; belts: PlanEntry[]; poles: PlanEntry[]; join: MovePlan['joins'][number] };
/** The best row of belt with drills on both sides for up to `count` drills: near the old belt, short, and with much ore under it. */
function nextRow(look: MoveLook, g: Ground, share: Uint8Array, targets: Target[], count: number, kind: string, poleName: string, rate: number): RowPlan | { ok: false; reason: string; usedUp?: boolean } {
  const { w: W, h: H } = g, { size: S, reach } = DRILLS[kind]!, half = (S - 1) / 2, pole = POLES[poleName]!, gap = pole.size;
  const group = 2 * S + gap <= pole.wire ? 2 : 1, period = group * S + gap;
  /** Sums over any rectangle of tiles in four steps. */
  const table = (f: (i: number) => number) => {
    const t = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) t[(y + 1) * (W + 1) + x + 1] = f(y * W + x) + t[y * (W + 1) + x + 1]! + t[(y + 1) * (W + 1) + x]! - t[y * (W + 1) + x]!;
    return (x1: number, y1: number, x2: number, y2: number) => { // both ends included, cut to the ground
      const a = Math.max(0, x1), b = Math.max(0, y1), c = Math.min(W, x2 + 1), e = Math.min(H, y2 + 1);
      return c <= a || e <= b ? 0 : t[e * (W + 1) + c]! - t[b * (W + 1) + c]! - t[e * (W + 1) + a]! + t[b * (W + 1) + a]!;
    };
  };
  const taken = table((i) => (g.cells[i]! & TAKEN ? 1 : 0)), ore = table((i) => look.ore[i]! / (share[i]! + 1)), other = table((i) => look.other[i]!);
  const least = MIN_MINUTES * rate;
  type Column = { u: number; sides: number[]; /** Ore under the poorer of its drills. */ poor: number };
  type Try = { flow: Dir; v: number; cols: Column[]; phase: number; cost: number; head: Pos };
  const best = new Map<string, Try>();
  let anyOre = false;
  for (const flow of DIRS) {
    const across = flow === 'east' || flow === 'west', U = across ? W : H, V = across ? H : W;
    const tile = (u: number, v: number): Pos => (flow === 'east' ? { x: u, y: v } : flow === 'west' ? { x: W - 1 - u, y: v } : flow === 'south' ? { x: v, y: u } : { x: v, y: H - 1 - u });
    const rect = (f: (a: number, b: number, c: number, d: number) => number, u1: number, v1: number, u2: number, v2: number) => { const a = tile(u1, v1), b = tile(u2, v2); return f(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)); };
    for (let v = 1; v < V - 1; v++) {
      if (!rect(ore, 0, v - S - reach, U - 1, v + S + reach)) continue;
      const open = (u: number) => u >= 0 && u < U && !rect(taken, u, v, u, v);
      for (let phase = 0; phase < period; phase++) {
        const cols: Column[] = [];
        for (let k = 0; ; k++) {
          const u = phase + Math.floor(k / group) * period + (k % group) * S + half;
          if (u + half >= U - 1) break;
          let poor = Infinity;
          const sides = open(u) ? [-1, 1].filter((s) => {
            const c = v + s * (half + 1);
            if (c - half < 0 || c + half >= V || rect(taken, u - half, c - half, u + half, c + half)) return false;
            const under = rect(ore, u - reach, c - reach, u + reach, c + reach);
            if (under > 0) anyOre = true;
            if (under < least || rect(other, u - reach, c - reach, u + reach, c + reach)) return false;
            poor = Math.min(poor, under);
            return true;
          }) : [];
          cols.push({ u, sides, poor });
        }
        for (let i = 0; i < cols.length; i++) {
          if (!cols[i]!.sides.length) continue;
          let n = 0, shut = 0, dives = 0, end = -1, poor = Infinity;
          const use: Column[] = [];
          for (let j = i; j < cols.length && n < count; j++) {
            const c = cols[j]!;
            for (let u = j === i ? c.u : cols[j - 1]!.u + half + 1; u <= c.u + half; u++) { if (open(u)) { if (shut) dives++; shut = 0; } else if (++shut > UNDERPASS) break; }
            if (shut > UNDERPASS) break;
            if (!c.sides.length || shut) continue;
            use.push({ ...c, sides: c.sides.slice(0, count - n) }); poor = Math.min(poor, c.poor); n += Math.min(c.sides.length, count - n); end = c.u;
          }
          if (!n || !open(end + half + 1)) continue;
          // the drills share the ore under all of them, and the poorest one runs dry first
          const u1 = use[0]!.u, head = tile(end + half + 1, v), sum = rect(ore, u1 - reach, v - (half + 1) - reach, end + reach, v + half + 1 + reach), minutes = Math.min(sum / n, poor) / rate;
          if (minutes < MIN_MINUTES) continue;
          const way = Math.min(...targets.map((t) => Math.abs(t.to.x - 0.5 - g.x - head.x) + Math.abs(t.to.y - 0.5 - g.y - head.y) + (t.into === 'side' ? 15 : 0)));
          const cost = way + (end - u1) / 2 + 40 * (count - n) + 10 * dives + 60 * Math.max(0, Math.log2(RICH_MINUTES / minutes));
          const k = `${flow}${v >> 1}`;
          if (cost < (best.get(k)?.cost ?? Infinity)) best.set(k, { flow, v, cols: use, phase, cost, head });
        }
      }
    }
  }
  const a = look.ground.guarded;
  if (!best.size && a && look.ore.some((n, i) => n > 0 && inAreas(a, { x: g.x + (i % W) + 0.5, y: g.y + Math.floor(i / W) + 0.5 }))) return { ok: false, usedUp: true, reason: 'the ore left there lies in the area of a living demolisher: kill_demolisher frees it' };
  if (!best.size) return { ok: false, usedUp: true, reason: anyOre ? `what is left of this field is under ${MIN_MINUTES} minutes of ore a drill, or has no room for drills beside a belt` : 'no ore of this kind is left within reach of these drills' };

  // ----- the likely ones in full: belt, way to the old belt, poles -----
  let done: (RowPlan & { cost: number }) | undefined, refused = '';
  for (const t of [...best.values()].sort((a, b) => a.cost - b.cost).slice(0, 14)) {
    if (done && t.cost >= done.cost) break;
    const f = vec(t.flow), r = vec(turn(t.flow, 1)), flip = t.flow === 'east' || t.flow === 'north' ? 1 : -1;
    /** The middle of a tile of the row: u along the belt from the head back, v across. */
    const headAt = { x: g.x + t.head.x + 0.5, y: g.y + t.head.y + 0.5 }, headU = t.cols.at(-1)!.u + half + 1;
    const spot = (u: number, side: number): Pos => ({ x: headAt.x + (u - headU) * f.x + side * flip * r.x, y: headAt.y + (u - headU) * f.y + side * flip * r.y });
    const ground = copyGround(g), take = (p: Pos) => mark(ground, tileOf(p), TAKEN);
    const drills: Placed[] = t.cols.flatMap((c) => c.sides.map((s) => ({ name: kind, ...spot(c.u, s * (half + 1)), direction: turn(t.flow, s * flip > 0 ? 3 : 1), minutes: 0 })));
    for (const x of drills) for (let a = -half; a <= half; a++) for (let b = -half; b <= half; b++) take({ x: x.x + a, y: x.y + b });
    // the row's own belt, under what is in the way
    const belts: PlanEntry[] = [], from = t.cols[0]!.u;
    for (let u = from; u < headU; u++) {
      let k = u + 1;
      while (k < headU && !isFree(g, spot(k, 0))) k++;
      if (k > u + 1) { belts.push({ name: UNDER, ...spot(u, 0), direction: t.flow, underground: 'input' }, { name: UNDER, ...spot(k, 0), direction: t.flow, underground: 'output' }); u = k; continue; }
      belts.push({ name: BELT, ...spot(u, 0), direction: t.flow });
    }
    for (const b of belts) take(b);
    // poles in the gaps beside the drills, before the way to the old belt, which can go round them
    const poles: PlanEntry[] = [], mid = (pole.size - 1) / 2;
    const covers = (p: PlanEntry, x: Pos) => Math.abs(p.x - x.x) < pole.supply + S / 2 - 0.01 && Math.abs(p.y - x.y) < pole.supply + S / 2 - 0.01;
    const lit = (x: Pos) => poles.some((p) => covers(p, x));
    const gaps = [...new Set(t.cols.flatMap((c) => { const n = Math.floor((c.u - t.phase) / period), k = Math.round((c.u - half - t.phase - n * period) / S); return [...(k === 0 ? [t.phase + n * period - gap] : []), ...(k === group - 1 ? [t.phase + (n + 1) * period - gap] : [])]; }))].sort((a, b) => a - b);
    for (const u of gaps) for (let round = 0; round < 2; round++) {
      const beside = drills.filter((x) => !lit(x) && Math.abs((x.x - spot(u + mid, 0).x) * f.x + (x.y - spot(u + mid, 0).y) * f.y) < S);
      if (!beside.length) break;
      let pick: { p: PlanEntry; n: number } | undefined;
      for (let m = 1; m <= S - gap + 1; m++) for (const s of [-1, 1]) {
        const p: PlanEntry = { name: poleName, ...spot(u + mid, s * (m + mid)) };
        const n = beside.filter((x) => covers(p, x)).length;
        if (n > (pick?.n ?? 0) && poleTiles(p).every((q) => isFree(ground, q))) pick = { p, n };
      }
      if (!pick) break;
      poles.push(pick.p); for (const q of poleTiles(pick.p)) take(q);
    }
    if (drills.some((x) => !lit(x))) { refused ||= 'no room for poles beside the drills'; continue; }
    const near = [...targets].sort((a, b) => far(a.to, headAt) + (a.into === 'side' ? 15 : 0) - far(b.to, headAt) - (b.into === 'side' ? 15 : 0)).slice(0, 6);
    let way: { cost: number; list: PlanEntry[]; to: Target } | undefined;
    for (const under of [0, UNDERPASS]) {
      for (const to of near) {
        const w = routeBelt(headAt, to.to, ground, { arrive: t.flow, endDirection: to.way, join: true, ...(under ? { underground: under } : {}) });
        const cost = w.ok ? w.cost + (to.into === 'side' ? 15 : 0) : Infinity;
        if (w.ok && cost < (way?.cost ?? Infinity)) way = { cost, list: w.entities, to };
      }
      if (way) break;
    }
    if (!way) { refused = 'no way for a belt from the new place to the old one'; continue; }
    const straight = Math.min(...targets.map((x) => Math.abs(x.to.x - headAt.x) + Math.abs(x.to.y - headAt.y) + (x.into === 'side' ? 15 : 0))), cost = t.cost - straight + way.cost;
    if (cost < (done?.cost ?? Infinity)) done = { ok: true, cost, drills, belts: [...belts, ...way.list], poles, join: { ...way.to.belt, into: way.to.into } };
  }
  return done ?? { ok: false, reason: refused };
}

// ---------- the look ----------

/** What the map and the screen show in a box that was just shown: the own drills with their status icon, belts, poles, and the ore a tile. The
 *  line of belt an empty drill drops on is followed past the box, as one pans along it. */
export const MOVE_LOOK = `local P = game.get_player(A.player)
${CHARTED}local s = P.surface
${LINES}local ways = {[0] = 'north', [4] = 'east', [8] = 'south', [12] = 'west'}
local ore, other, drills, belts, poles, status = {}, {}, {}, {}, {}, {}
local area = {{A.x, A.y}, {A.x + A.w, A.y + A.h}}
for k, v in pairs(defines.entity_status) do status[v] = k end
local proto = prototypes.entity[A.ore]
if not proto or proto.type ~= 'resource' then return helpers.table_to_json{strange = true} end
for _, e in ipairs(s.find_entities_filtered{area = area, type = 'resource'}) do
  if shown(e) then
    local x, y = math.floor(e.position.x), math.floor(e.position.y)
    if e.name == A.ore then ore[#ore + 1] = {x, y, e.amount} else other[#other + 1] = {x, y} end
  end
end
for _, e in ipairs(s.find_entities_filtered{area = area, force = P.force, type = {'mining-drill', 'transport-belt', 'underground-belt', 'splitter', 'electric-pole'}}) do
  if shown(e) then
    local p, t = e.position, e.type
    if t == 'electric-pole' then poles[#poles + 1] = {name = e.name, x = p.x, y = p.y}
    elseif t == 'mining-drill' then
      local d = e.drop_position
      local o = {name = e.name, x = p.x, y = p.y, drop = {x = math.floor(d.x), y = math.floor(d.y)}, carries = {}, digs = e.prototype.resource_categories[proto.resource_category] == true}
      if P.force.is_chunk_visible(s, chunk(p.x, p.y)) then
        o.status = e.status and status[e.status] or 'unknown'
        if o.status == 'no_minable_resources' then o.line = lineAt(o.drop.x, o.drop.y) else o.ore = e.mining_target and e.mining_target.name or nil end
      else o.status = 'unknown' o.hidden = true end
      drills[#drills + 1] = o
    else belts[#belts + 1] = {name = e.name, type = t, x = p.x, y = p.y, direction = ways[e.direction], ['end'] = t == 'underground-belt' and e.belt_to_ground_type or nil} end
  end
end
for _, o in ipairs(drills) do if o.ore then digs(o.drop.x, o.drop.y, o.ore) end end
for _, o in ipairs(drills) do if o.line then o.carries = names(lines[o.line]) o.line = nil end end
return helpers.table_to_json{ore = ore, other = other, drills = drills, belts = belts, poles = poles, time = proto.mineable_properties.mining_time, fluid = proto.mineable_properties.required_fluid}`;

/** What some drills on the screen show, and whether the belts at some places run on into another belt. */
export const MOVE_STATE = `local P = game.get_player(A.player)
${CHARTED}local names, drills, joins = {}, {}, {}
for k, v in pairs(defines.entity_status) do names[v] = k end
for i, c in ipairs(A.drills) do
  local e = P.surface.find_entities_filtered{name = c.name, position = {c.x, c.y}, radius = 0.3, force = P.force}[1]
  drills[i] = not e and 'gone' or P.force.is_chunk_visible(P.surface, chunk(c.x, c.y)) and names[e.status] or 'not in sight'
end
for i, c in ipairs(A.joins) do
  local e = P.surface.find_entities_filtered{type = {'transport-belt', 'underground-belt'}, position = {c.x, c.y}, force = P.force}[1]
  joins[i] = e ~= nil and shown(e) and #e.belt_neighbours.outputs > 0
end
return helpers.table_to_json{drills = drills, joins = joins}`;

// ---------- the routine ----------

export type MoveHands = RouteHands & Pick<Player, 'pickUpEntity'> & { looks: Pick<Looks, 'map' | 'setRecipe' | 'memory'> };
export type MoveOptions = { ore: string; at: Pos; dryRun?: boolean; maxSeconds?: number; signal?: AbortSignal; now?: () => number };
export type MoveResult = {
  ok: boolean; reason?: string; next?: string; interrupted?: StopReason;
  /** What is taken up, and where its middle is. */ from?: string;
  drills?: { at: string; faces: Dir; minutes_of_ore: number }[]; joins?: string[];
  needs?: Record<string, number>; missing?: Record<string, number>; picked_up: number; placed: Record<string, number>; cleared: Record<string, number>; failed: Problem[];
  /** Drills by status at the end. */ status?: Record<string, number>; /** Each that does not work, and why. */ wrong?: string[];
  /** Where the same ore lies next, when this field is used up. */ next_field?: { at: string; tiles: number; ore_tiles: number; nests_on_the_way: string[] };
  notes: string[]; built: PlanEntry[]; seconds: number;
};
/** Kept until all of it stands. failed: the plan cannot be built as it is, the next call makes a new one for the drills left. */
export type Saved = { at: Pos; wish: MoveWish; plan: MovePlan; belt: string; from: string; failed?: boolean; done?: boolean };
const KIND = 'move-drills';
/** The moves on this surface that were begun and not ended (kept over a restart): the same call goes on with each. */
export const unfinishedMoves = (m: Pick<Memory, 'keys' | 'recall'>): { ore: string; at: Pos; kind: string; from: string }[] => m.keys(KIND).flatMap((ore) => { const s = m.recall<Saved>(KIND, ore, { tick: 0, wall: 0 })!.value; return s.done ? [] : [{ ore, at: s.at, kind: s.wish.kind, from: s.from }]; });
const FINE = /^(working|waiting_for_space_in_destination)$/;
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []); // an empty Lua table arrives as {}
const entries = (p: MovePlan, belt: string): PlanEntry[] => [...p.belts.map((b) => ({ ...b, name: b.name === UNDER ? underOf(belt) : belt })), ...p.poles, ...p.drills.map(({ minutes: _, ...d }) => d)];

export async function moveDrills(h: MoveHands, o: MoveOptions): Promise<MoveResult> {
  const now = o.now ?? Date.now, started = now(), signal = o.signal ?? runningSignal(), deadline = started + (o.maxSeconds ?? MOVE_SECONDS) * 1000;
  const b: Built = { placed: {}, already: 0, turned: 0, failed: [], cleared: {}, stop: null };
  const res: MoveResult = { ok: false, picked_up: 0, placed: b.placed, cleared: b.cleared, failed: b.failed, notes: [], built: [], seconds: 0 };
  const done = (r: Partial<MoveResult>): MoveResult => Object.assign(res, r, { seconds: Math.round((now() - started) / 100) / 10 });
  const again = 'the same call again goes on from what stands';
  const stopped = (why: StopReason) => done({ ok: true, interrupted: why, next: `${STOP_WORDS[why]}: ${again}` });
  const bagOf = async () => { const bag: Record<string, number> = {}; for (const i of (await h.self()).inventory) bag[i.name] = (bag[i.name] ?? 0) + i.count; return bag; };

  const look = async (): Promise<MoveLook | string> => {
    const l = await lookGround(h, boxAround([o.at], LOOK));
    if (!l.ok) return l.reason;
    const g = l.ground, r = await query(h.bridge, MOVE_LOOK, { player: h.name, x: g.x, y: g.y, w: g.w, h: g.h, ore: o.ore });
    if (r.strange) return `${o.ore} is no ore`;
    const ore = new Float64Array(g.w * g.h), other = new Uint8Array(g.w * g.h), i = (x: number, y: number) => (x < g.x || y < g.y || x >= g.x + g.w || y >= g.y + g.h ? -1 : (y - g.y) * g.w + x - g.x);
    for (const [x, y, n] of list<[number, number, number]>(r.ore)) if (i(x, y) >= 0) ore[i(x, y)] = n;
    for (const [x, y] of list<[number, number]>(r.other)) if (i(x, y) >= 0) other[i(x, y)] = 1;
    const drills = list<SeenDrill>(r.drills), { memory } = h.looks;
    noteDug(memory, drills, { tick: (await h.self()).tick, wall: now() });
    return { ground: g, ore, other, drills: drills.map((d) => { const dug = d.status === EMPTY ? dugAt(memory, d) : undefined; return { ...d, carries: list<string>(d.carries), ...(dug ? { dug } : {}) }; }), belts: list<SeenBelt>(r.belts).filter((x) => x.direction), poles: list(r.poles), time: r.time, ...(r.fluid ? { fluid: String(r.fluid) } : {}) };
  };

  const nextField = async (): Promise<MoveResult['next_field']> => {
    const all = (await resources(h.bridge, h.name)).filter((p) => p.resource === o.ore && (Math.abs(p.centroid.x - o.at.x) > LOOK || Math.abs(p.centroid.y - o.at.y) > LOOK) && p.tiles >= 40);
    const p = all.sort((x, y) => far(x.centroid, o.at) - far(y.centroid, o.at))[0];
    if (!p) return undefined;
    const c = { x: Math.round(p.centroid.x), y: Math.round(p.centroid.y) }, d = far(c, o.at);
    await showBox(h, boxAround([c], 20)); // the map, panned there
    const off = (n: Pos) => { const t = Math.max(0, Math.min(1, ((n.x - o.at.x) * (c.x - o.at.x) + (n.y - o.at.y) * (c.y - o.at.y)) / (d * d))); return far(n, { x: o.at.x + t * (c.x - o.at.x), y: o.at.y + t * (c.y - o.at.y) }); };
    const nests = clusters(seenSoFar(h.bridge).filter((n) => off(n) <= NEST_NEAR), (x, y) => far(x, y) <= 30);
    return { at: at(c), tiles: Math.round(d), ore_tiles: p.tiles, nests_on_the_way: nests.slice(0, 6).map((n) => `${n.length} at ${Math.round(n[0]!.x)}, ${Math.round(n[0]!.y)}`) };
  };

  const run = async (): Promise<MoveResult> => {
    const me = await h.self();
    if (!me.reach) return done({ reason: 'no character' });
    const closed = await h.closeGui();
    if (!closed.ok) return done({ reason: closed.reason });
    await readPlace(h.bridge, h.name); // the areas of demolishers go by the planet the body is on
    let kept = h.looks.memory.recall<Saved>(KIND, o.ore, { tick: 0, wall: 0 })?.value;
    if (kept?.done || (kept && far(kept.at, o.at) > AT_NEAR)) kept = undefined;
    const keep = async (s: Saved) => h.looks.memory.remember(KIND, o.ore, s, { tick: (await h.self()).tick, wall: now() });

    // ----- 1. look and plan -----
    let s = kept && !kept.failed ? kept : undefined;
    if (!s) {
      let seen = await look();
      if (typeof seen === 'string') return done({ reason: seen });
      if (seen.drills.some((d) => d.hidden && far(d, o.at) <= AT_NEAR)) { // under the fog no icon shows: go and see
        const w = await h.walkTo(o.at, 12, 90_000);
        if (!w.ok) return done({ reason: `the drills there are not in sight and there is no way: ${w.reason}` });
        seen = await look();
        if (typeof seen === 'string') return done({ reason: seen });
      }
      const g = emptyGroup(seen, o.ore, o.at), bag = await bagOf();
      if (!g.drills.length && !kept && g.strange) return done(strangeLine(o.ore, g.strange));
      if (!g.drills.length && !kept) return done({ reason: g.beltless ? `${g.beltless} empty drills there drop on no belt: pick them up and build_mine a new mine` : `no empty ${Object.keys(DRILLS).join(' or ')} within ${AT_NEAR} tiles of ${at(o.at)} that dug ${o.ore}` });
      const wish: MoveWish = kept ? { ...kept.wish, bag } : { kind: g.drills[0]!.name, count: g.drills.length, drops: g.drills.map((d) => d.drop), leave: g.drills.map((d) => ({ x: d.x, y: d.y })), bag };
      res.from = kept?.from ?? `${wish.count} ${wish.kind} round ${at(g.drills[0]!)} without ore`;
      const p = planMove(seen, wish);
      if (!p.ok) {
        if (!p.usedUp) return done({ reason: p.reason });
        const f = await nextField();
        return done({ reason: `no place for these drills on the ${o.ore} field at ${at(o.at)}: ${p.reason}`, ...(f ? { next_field: f } : {}), next: f
          ? `the next ${o.ore} lies ${f.tiles} tiles away at ${f.at}${f.nests_on_the_way.length ? `, nests near the way: ${f.nests_on_the_way.join('; ')}` : ', no nest known near the way'}: pick these drills up, build_mine there and route_belt its output to the old belt`
          : `no other ${o.ore} is on the map: explore` });
      }
      if (g.rest) res.notes.push(`${g.rest} more empty drills there are of another belt or kind: call again for them`);
      // Belts as the old line has them when the bag has enough, else any it has enough of.
      const had = seen.belts.find((x) => x.type === 'transport-belt' && wish.drops.some((d) => tk(x) === key(d.x, d.y)))?.name ?? BELT;
      const need = billOf(p.plan.belts), fits = (t: string) => (bag[t] ?? 0) >= (need[BELT] ?? 0) && (bag[underOf(t)] ?? 0) >= (need[UNDER] ?? 0);
      s = { at: o.at, wish, plan: p.plan, belt: [had, ...TIERS].find(fits) ?? had, from: res.from };
    } else { res.from = s.from; res.notes.push('goes on with the plan of the earlier call'); }
    // Once more for the tiles themselves: a plan of an earlier call was made for the line as it was then.
    const ores = list<string>((await query(h.bridge, LINE_ORES, { player: h.name, at: s.wish.drops })).ores);
    if (ores.some((x) => x !== o.ore)) return done(strangeLine(o.ore, { at: s.wish.drops[0]!, ores }));
    const { plan, wish } = s, all = entries(plan, s.belt), kind = wish.kind;
    res.notes.push(...plan.notes);
    res.drills = plan.drills.map((d) => ({ at: at(d), faces: d.direction, minutes_of_ore: d.minutes }));
    res.joins = plan.joins.map((j) => (j.into === 'start' ? `behind the first belt at ${at(j)}` : `into the side of the belt at ${at(j)}: one lane`));
    const parts_ = all.filter((e) => e.name !== kind);
    res.needs = billOf(parts_);
    const stands = list<string>((await query(h.bridge, MOVE_STATE, { player: h.name, drills: all.map((e) => ({ name: e.name, x: e.x, y: e.y })), joins: [] })).drills);
    res.missing = await lacking(h, billOf(all.filter((e, i) => e.name !== kind && stands[i] === 'gone')));
    if (o.dryRun) return done({ ok: true, next: Object.keys(res.missing).length ? `get ${said(res.missing)}, then the same call with dry_run false` : 'the same call with dry_run false' });
    if (Object.keys(res.missing).length) return done({ reason: `not started: the bag is short of ${said(res.missing)}` });
    await keep(s);

    // ----- 2. take the drills up, the nearest first, then what grows on the new ground -----
    let here = (await h.self()).position;
    const missed = new Set<Pos>();
    for (const left = [...wish.leave]; left.length;) {
      if (signal?.aborted) return stopped(stopReason(signal)!);
      if (now() > deadline - 10_000) return done({ ok: true, next: `time ran out: ${again}` });
      const p = left.sort((x, y) => far(x, here) - far(y, here)).shift()!, r = await h.pickUpEntity({ name: kind, position: p });
      if (!r.ok) {
        if (r.reason === 'not found') continue; // up already
        if (signal?.aborted) return stopped(stopReason(signal)!);
        if (/nothing clicked/.test(r.reason) && !missed.has(p)) { missed.add(p); left.push(p); continue; } // the hover came late (a planet just made): once more
        return done({ reason: `the ${kind} at ${at(p)} could not be taken up: ${r.reason}`, next: again });
      }
      here = p; res.picked_up++;
      for (const [item, n] of Object.entries(r.gained)) if (/-module/.test(item)) res.notes.push(`${n} ${item} came out of the drill at ${at(p)}: they are in your bag`);
    }

    // ----- 3. build: belts, then poles, then drills, so that nothing drops on the ground and each starts at once -----
    res.built = all;
    for (const l of [all.slice(0, plan.belts.length), all.slice(plan.belts.length, plan.belts.length + plan.poles.length), all.slice(plan.belts.length + plan.poles.length)].flatMap((x) => parts(x, 20))) {
      await buildParts(h, l, { deadline, now, signal, into: b, size: 20 });
      // Only the mouse missed: the drills are in the bag by now, so the same parts again (what stands is kept).
      for (let n = 0; n < 2 && b.stop?.why === 'failed' && b.failed.length && b.failed.every((f) => /nothing clicked/.test(f.reason)); n++) {
        b.stop = null; b.failed.length = 0;
        await buildParts(h, l, { deadline, now, signal, into: b, size: 20 });
      }
      if (b.stop?.why === 'interrupted') return stopped(b.stop.interrupted!);
      if (b.stop?.why === 'time') return done({ ok: true, next: `time ran out: ${again}` });
      if (b.stop) {
        // What stands of the drills has its place; the next call finds one for the others.
        const st = list<string>((await query(h.bridge, MOVE_STATE, { player: h.name, drills: plan.drills.map((d) => ({ name: d.name, x: d.x, y: d.y })), joins: [] })).drills), open = st.filter((x) => x === 'gone').length;
        await keep({ ...s, wish: { ...wish, leave: [], count: open }, failed: open > 0, done: !open });
        return done({ reason: `${b.stop.reason}: ${open} drills are in your bag`, next: 'the same call again plans a new place for them' });
      }
    }
    await keep({ ...s, done: true });

    // ----- 4. does it run -----
    const ends = plan.joins.map((j) => { const e = plan.belts.find((x) => { const v = vec(x.direction!); return x.x + v.x === j.x && x.y + v.y === j.y; }); return { x: e?.x ?? j.x, y: e?.y ?? j.y }; });
    let st: { drills: string[]; joins: boolean[] } = { drills: [], joins: [] };
    for (let i = 0; i < 8; i++) { // a new drill shows its status a moment after its power
      st = await query(h.bridge, MOVE_STATE, { player: h.name, drills: plan.drills.map((d) => ({ name: d.name, x: d.x, y: d.y })), joins: ends });
      if (list<string>(st.drills).every((x) => FINE.test(x)) || signal?.aborted) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    res.status = {}; res.wrong = [];
    list<string>(st.drills).forEach((x, i) => {
      res.status![x] = (res.status![x] ?? 0) + 1;
      if (FINE.test(x)) return;
      const d = plan.drills[i]!, p = x === 'no_power' || x === 'low_power' ? [...plan.poles].sort((a, z) => far(a, d) - far(z, d))[0] : undefined;
      res.wrong!.push(`${kind} at ${at(d)}: ${x.replaceAll('_', ' ')}${p ? `, its pole is at ${at(p)}: fix_power there` : ''}`);
    });
    list<boolean>(st.joins).forEach((x, i) => { if (!x) res.wrong!.push(`the new belt does not run on into the old one at ${at(plan.joins[i]!)}`); });
    return done({ ok: true, ...(res.wrong.length ? { next: 'see wrong' } : {}) });
  };

  let r: MoveResult;
  try { r = await run(); } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    r = e instanceof Cancelled ? stopped(stopReason(signal) ?? e.why) : done({ ok: false, reason: /no character|character is nil|nil value/i.test(m) ? 'no character' : `error: ${m}` });
  }
  try { await h.releaseAll(); } catch (e) { r = done({ ok: false, reason: `could not release the keys: ${(e as Error).message}` }); }
  return r;
}
