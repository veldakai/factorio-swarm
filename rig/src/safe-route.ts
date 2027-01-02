// A long walk keeps clear of the enemy nests and worms the player has seen on its map (player.ts gives them, see
// threats.ts). planRoute is pure geometry over them. Water and buildings are not planned here: the walk goes round those itself (player.ts).
import { wormRange } from './routines/clear-nest.ts';
import type { Pos } from './senses.ts';

/** An agent that cannot fight (threats.ts Known.wary) goes no nearer a nest than this, nor a seen enemy or a place it died at than SEEN_TILES. */
export const WARY_TILES = 55, SEEN_TILES = 40;
/** A walk this short goes straight. */
export const SHORT_TILES = 60;
/** Tiles kept from something whose kind is not told, and the least a way keeps from any nest or worm. */
export const KEEP_TILES = 45;
/** Kept from a spawner, and this far beyond a worm's own range: the one distance rule, for places (agent/src/losses-nests.ts) and for ways.
 *  mira died twice at 54 and 58 tiles from a spawner, on a way that kept 48. */
export const SPAWNER_TILES = 60;
export const WORM_MARGIN = 10;
export const nestReach = (n: Pos & { worm?: boolean; name?: string }): number => (n.worm ? wormRange({ ...n, worm: true }) + WORM_MARGIN : SPAWNER_TILES);
/** What a way keeps clear of: a nest or worm, or a place where a teammate died (tiles: how far, died: in words). */
export type Danger = Pos & { worm?: boolean; name?: string; tiles?: number; died?: string };
const wayKeep = (n: Danger): number => n.tiles ?? (n.worm === undefined ? KEEP_TILES : Math.max(KEEP_TILES, nestReach(n)));
/** The same as a number on each nest, for the search over the known map (wayfind.ts). */
export const withKeep = (nests: Danger[]): (Danger & { keep: number })[] => nests.map((n) => ({ ...n, keep: wayKeep(n) }));
/** A loaded gun turret of ours covers what is this near: its range. */
export const TURRET_TILES = 18;
/** Every part of the straight way that comes too near to a nest lies under loaded turrets of ours. */
export function covered(from: Pos, to: Pos, nests: Danger[], turrets: Pos[]): boolean {
  if (!turrets.length) return false;
  const n = Math.max(1, Math.ceil(dist(from, to) / 4));
  for (let k = 0; k <= n; k++) {
    const p = { x: from.x + ((to.x - from.x) * k) / n, y: from.y + ((to.y - from.y) * k) / n };
    if (nests.some((o) => dist(o, p) < wayKeep(o)) && !turrets.some((t) => dist(t, p) <= TURRET_TILES)) return false;
  }
  return true;
}
/** The walking keys (player.ts steer) use an axis while it carries this share of what is left: diagonal first, then straight. */
export const AXIS_SHARE = 0.38;
/** A leg is not halved below this to keep the keys off a nest. */
export const LEG_MIN = 2;
/** The walking keys held from a to b leave the straight line by up to a fifth of its length. The nest whose reach that takes them into
 *  although the line stays out of it, or over a tile deeper in than the line goes, away from our turrets. */
export function strays(a: Pos, b: Pos, nests: Danger[], turrets: Pos[] = []): Danger | undefined {
  const limits = nests.map((n) => { const line = fromSegment(n, a, b), keep = wayKeep(n); return { n, least: line >= keep ? keep : line - 1 }; });
  for (let p = a, k = Math.ceil(dist(a, b) * 4); k > 0 && dist(p, b) > 0.5; k--) {
    const dx = b.x - p.x, dy = b.y - p.y, d = Math.hypot(dx, dy);
    const sx = Math.abs(dx) > d * AXIS_SHARE ? Math.sign(dx) : 0, sy = Math.abs(dy) > d * AXIS_SHARE ? Math.sign(dy) : 0, step = Math.min(0.5, d) / Math.hypot(sx, sy);
    p = { x: p.x + sx * step, y: p.y + sy * step };
    const hit = limits.find((l) => dist(l.n, p) < l.least);
    if (hit && !turrets.some((t) => dist(t, p) <= TURRET_TILES)) return hit.n;
  }
  return undefined;
}
/** The same way with each leg halved until the keys, held over it, do not stray (see strays). */
export function keptLegs(from: Pos, points: Pos[], nests: Danger[], turrets: Pos[] = []): Pos[] {
  const split = (a: Pos, b: Pos): Pos[] => {
    if (dist(a, b) < LEG_MIN * 2 || !strays(a, b, nests, turrets)) return [b];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    return [...split(a, mid), ...split(mid, b)];
  };
  return points.flatMap((b, i) => split(i ? points[i - 1]! : from, b));
}
/** A walk held at once that strays: the way in legs along the line, and the nest it would have neared. Else undefined. */
export function followed(from: Pos, to: Pos, nests: Danger[], turrets: Pos[] = []): Extract<Route, { kind: 'round' }> | undefined {
  const nest = strays(from, to, nests, turrets);
  return nest && { kind: 'round', points: keptLegs(from, legs([from, to]), nests, turrets), nest };
}
/** A way round longer than this many times the straight line is not taken. */
export const LONGEST = 2.5;
/** Tiles between way points at most: the 8-way steering strays from a long leg. */
export const LEG_TILES = 32;
const CLUSTER_TILES = 8;
const INSIDE_COST = 8; // in a circle that holds the start or the target: no deeper than needed
/** How much deeper than that end already is a way may go into such a circle. */
const END_SLACK = 5;

export type Area = { x0: number; y0: number; x1: number; y1: number };

/** The ground a way of at most LONGEST times the straight line, and the circles round it, can lie in. */
export function routeArea(from: Pos, to: Pos): Area {
  const m = Math.ceil(dist(from, to) * Math.sqrt(LONGEST ** 2 - 1) / 2) + SPAWNER_TILES;
  return { x0: Math.min(from.x, to.x) - m, y0: Math.min(from.y, to.y) - m, x1: Math.max(from.x, to.x) + m, y1: Math.max(from.y, to.y) + m };
}

export type Route =
  | { kind: 'straight' }
  /** points: way points after the start, the last is the target. nest: the one the straight line passed. */
  | { kind: 'round'; points: Pos[]; nest: Danger }
  /** No way keeps off within the length allowed. */
  | { kind: 'blocked'; nest: Danger };

/** hard: no way goes nearer than this. It is r, or less for a circle that holds the start or the target. */
type Circle = Pos & { r: number; hard: number };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const fromSegment = (p: Pos, a: Pos, b: Pos) => {
  const dx = b.x - a.x, dy = b.y - a.y;
  const k = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - dx * k, p.y - a.y - dy * k);
};

/** Nests within a few tiles of one another, as one circle that holds what is kept from each. */
function clusters(nests: Danger[], from: Pos, to: Pos): Circle[] {
  const groups = new Map<string, Danger[]>();
  for (const n of nests) {
    const key = `${Math.floor(n.x / CLUSTER_TILES)},${Math.floor(n.y / CLUSTER_TILES)}`;
    const g = groups.get(key);
    if (g) g.push(n); else groups.set(key, [n]);
  }
  return [...groups.values()].map((g) => {
    const c = { x: g.reduce((s, n) => s + n.x, 0) / g.length, y: g.reduce((s, n) => s + n.y, 0) / g.length };
    const r = Math.max(...g.map((n) => dist(c, n) + wayKeep(n)));
    const ends = [dist(c, from), dist(c, to)].filter((d) => d < r);
    return { ...c, r, hard: ends.length ? Math.max(0, Math.min(...ends) - END_SLACK) : r };
  });
}

/** short: a way up to this long is not looked at; 0 for a way that must keep clear however short it is. */
export function planRoute(from: Pos, to: Pos, nests: Danger[], short: number = SHORT_TILES): Route {
  const straight = dist(from, to);
  if (straight <= short || !straight) return { kind: 'straight' };
  const circles = clusters(nests, from, to);
  // A circle that holds an end counts only when the line goes clearly deeper into it than that end is.
  const hit = circles.filter((c) => fromSegment(c, from, to) < c.hard).sort((a, b) => dist(a, from) - dist(b, from))[0];
  if (!hit) return { kind: 'straight' };
  const nest = nests.reduce((best, n) => (dist(n, hit) < dist(best, hit) ? n : best));
  const path = search(from, to, circles);
  if (!path) return { kind: 'blocked', nest };
  const pulled = straighten(path, circles);
  const length = pulled.reduce((s, p, i) => s + (i ? dist(pulled[i - 1]!, p) : 0), 0);
  if (length > LONGEST * straight) return { kind: 'blocked', nest };
  return { kind: 'round', points: legs(pulled), nest };
}

/** A* over square cells; the ends are the true start and target. null: no way within the length allowed. */
function search(from: Pos, to: Pos, circles: Circle[]): Pos[] | null {
  const straight = dist(from, to), most = LONGEST * straight;
  const cell = Math.max(6, Math.min(16, straight / 80));
  const a = routeArea(from, to);
  const w = Math.ceil((a.x1 - a.x0) / cell), h = Math.ceil((a.y1 - a.y0) / cell);
  const x = (i: number) => a.x0 + (i + 0.5) * cell, y = (j: number) => a.y0 + (j + 0.5) * cell;
  const zone = new Uint8Array(w * h); // 1: too near, 2: near, in one that holds an end
  for (const c of circles) {
    for (let j = Math.max(0, Math.floor((c.y - c.r - a.y0) / cell)); j <= Math.min(h - 1, Math.ceil((c.y + c.r - a.y0) / cell)); j++) {
      for (let i = Math.max(0, Math.floor((c.x - c.r - a.x0) / cell)); i <= Math.min(w - 1, Math.ceil((c.x + c.r - a.x0) / cell)); i++) {
        if (Math.hypot(x(i) - c.x, y(j) - c.y) >= c.r) continue;
        const k = j * w + i;
        if (Math.hypot(x(i) - c.x, y(j) - c.y) < c.hard) zone[k] = 1; else if (!zone[k]) zone[k] = 2;
      }
    }
  }
  const index = (p: Pos) => Math.floor((p.y - a.y0) / cell) * w + Math.floor((p.x - a.x0) / cell);
  const start = index(from), goal = index(to);
  const g = new Float64Array(w * h).fill(Infinity), prev = new Int32Array(w * h).fill(-1), done = new Uint8Array(w * h);
  const heap: [number, number][] = [];
  const push = (f: number, k: number) => {
    heap.push([f, k]);
    for (let i = heap.length - 1; i > 0;) { const p = (i - 1) >> 1; if (heap[p]![0] <= heap[i]![0]) break; [heap[p], heap[i]] = [heap[i]!, heap[p]!]; i = p; }
  };
  const pop = () => {
    const top = heap[0]!, last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1; let s = i;
        if (l < heap.length && heap[l]![0] < heap[s]![0]) s = l;
        if (r < heap.length && heap[r]![0] < heap[s]![0]) s = r;
        if (s === i) break; [heap[s], heap[i]] = [heap[i]!, heap[s]!]; i = s;
      }
    }
    return top[1];
  };
  g[start] = 0;
  push(straight, start);
  while (heap.length) {
    const k = pop();
    if (done[k]) continue;
    done[k] = 1;
    if (k === goal) {
      const path: Pos[] = [to];
      for (let p = prev[k]!; p >= 0 && p !== start; p = prev[p]!) path.unshift({ x: x(p % w), y: y(Math.floor(p / w)) });
      return [from, ...path];
    }
    const i = k % w, j = (k - i) / w;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const bi = i + di, bj = j + dj, n = bj * w + bi;
      if ((!di && !dj) || bi < 0 || bj < 0 || bi >= w || bj >= h || done[n] || (zone[n] === 1 && n !== goal)) continue;
      const p = { x: x(bi), y: y(bj) };
      if (dist(from, p) + dist(p, to) > most + cell) continue;
      const cost = g[k]! + (di && dj ? Math.SQRT2 : 1) * cell * (zone[n] === 2 ? INSIDE_COST : 1);
      if (cost < g[n]!) { g[n] = cost; prev[n] = k; push(cost + dist(p, to), n); }
    }
  }
  return null;
}

/** Cuts the corners of the cell path where the straight cut goes no nearer to any nest than the cells it replaces. */
function straighten(path: Pos[], circles: Circle[]): Pos[] {
  const out = [path[0]!];
  for (let n = 0; n < path.length - 1;) {
    const near = circles.map((c) => Math.min(c.r, dist(c, path[n]!)));
    let next = n + 1;
    for (let m = n + 1; m < path.length; m++) {
      circles.forEach((c, i) => { near[i] = Math.min(near[i]!, dist(c, path[m]!)); });
      if (circles.every((c, i) => fromSegment(c, path[n]!, path[m]!) >= near[i]! - 0.5)) next = m;
    }
    out.push(path[next]!);
    n = next;
  }
  return out;
}

/** The way points after the start, no two farther apart than LEG_TILES. */
function legs(points: Pos[]): Pos[] {
  return points.slice(1).flatMap((b, i) => {
    const a = points[i]!, n = Math.max(1, Math.ceil(dist(a, b) / LEG_TILES));
    return Array.from({ length: n }, (_, k) => (k === n - 1 ? b : { x: a.x + ((b.x - a.x) * (k + 1)) / n, y: a.y + ((b.y - a.y) * (k + 1)) / n }));
  });
}
