// A long walk keeps clear of the enemy nests and worms on the player's map, as a player who looks at it would: the sense
// reads spawners and worm turrets in charted chunks (read only, no moving biters), planRoute is pure geometry over them.
// Water and buildings are not planned here: the walk goes round those itself (player.ts).
import type { Bridge } from './bridge.ts';
import { CHARTED, query, type Pos } from './senses.ts';

/** A walk this short goes straight. */
export const SHORT_TILES = 60;
/** Tiles kept from a nest or worm. */
export const KEEP_TILES = 45;
/** A way round longer than this many times the straight line is not taken. */
export const LONGEST = 2.5;
/** Tiles between way points at most: the 8-way steering strays from a long leg. */
export const LEG_TILES = 32;
const CLUSTER_TILES = 8;
const INSIDE_COST = 8; // in a circle that holds the start or the target: no deeper than needed
const MAX_NESTS = 4000;

const NESTS = `local P = game.get_player(A.player)
` + CHARTED + `
local out = {}
for _, e in ipairs(P.surface.find_entities_filtered{area = {{A.x0, A.y0}, {A.x1, A.y1}}, force = 'enemy', type = {'unit-spawner', 'turret'}}) do
  local p = e.position
  if #out < A.max and charted(p.x, p.y) then out[#out+1] = {x = p.x, y = p.y} end
end
return helpers.table_to_json({nests = out})`;

export type Area = { x0: number; y0: number; x1: number; y1: number };

/** Spawners and worm turrets in the charted chunks of `area`: what the map shows a player there. */
export async function readNests(b: Bridge, player: string, area: Area): Promise<Pos[]> {
  const r = await query(b, NESTS, { player, ...area, max: MAX_NESTS });
  return Array.isArray(r.nests) ? (r.nests as Pos[]) : []; // an empty Lua table arrives as {}
}

/** The ground a way of at most LONGEST times the straight line, and the circles round it, can lie in. */
export function routeArea(from: Pos, to: Pos): Area {
  const m = Math.ceil(dist(from, to) * Math.sqrt(LONGEST ** 2 - 1) / 2) + KEEP_TILES;
  return { x0: Math.min(from.x, to.x) - m, y0: Math.min(from.y, to.y) - m, x1: Math.max(from.x, to.x) + m, y1: Math.max(from.y, to.y) + m };
}

export type Route =
  | { kind: 'straight' }
  /** points: way points after the start, the last is the target. nest: the one the straight line passed. */
  | { kind: 'round'; points: Pos[]; nest: Pos }
  /** No way keeps off within the length allowed. */
  | { kind: 'blocked'; nest: Pos };

type Circle = Pos & { r: number; inside: boolean };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const fromSegment = (p: Pos, a: Pos, b: Pos) => {
  const dx = b.x - a.x, dy = b.y - a.y;
  const k = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - dx * k, p.y - a.y - dy * k);
};

/** Nests within a few tiles of one another, as one circle that holds the KEEP_TILES of each. */
function clusters(nests: Pos[], from: Pos, to: Pos): Circle[] {
  const groups = new Map<string, Pos[]>();
  for (const n of nests) {
    const key = `${Math.floor(n.x / CLUSTER_TILES)},${Math.floor(n.y / CLUSTER_TILES)}`;
    const g = groups.get(key);
    if (g) g.push(n); else groups.set(key, [n]);
  }
  return [...groups.values()].map((g) => {
    const c = { x: g.reduce((s, n) => s + n.x, 0) / g.length, y: g.reduce((s, n) => s + n.y, 0) / g.length };
    const r = KEEP_TILES + Math.max(...g.map((n) => dist(c, n)));
    return { ...c, r, inside: dist(c, from) < r || dist(c, to) < r };
  });
}

export function planRoute(from: Pos, to: Pos, nests: Pos[]): Route {
  const straight = dist(from, to);
  if (straight <= SHORT_TILES) return { kind: 'straight' };
  const circles = clusters(nests, from, to);
  // A circle that holds an end is passed anyway: only the others make a walk go round.
  const hit = circles.filter((c) => !c.inside && fromSegment(c, from, to) < c.r).sort((a, b) => dist(a, from) - dist(b, from))[0];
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
  const zone = new Uint8Array(w * h); // 1: too near, 2: near one that holds an end
  for (const c of circles) {
    for (let j = Math.max(0, Math.floor((c.y - c.r - a.y0) / cell)); j <= Math.min(h - 1, Math.ceil((c.y + c.r - a.y0) / cell)); j++) {
      for (let i = Math.max(0, Math.floor((c.x - c.r - a.x0) / cell)); i <= Math.min(w - 1, Math.ceil((c.x + c.r - a.x0) / cell)); i++) {
        if (Math.hypot(x(i) - c.x, y(j) - c.y) >= c.r) continue;
        const k = j * w + i;
        if (!c.inside) zone[k] = 1; else if (!zone[k]) zone[k] = 2;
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
