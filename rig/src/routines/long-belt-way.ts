// The pure parts of long_belt's answers when the strips beside the straight way hold no way: a way found on much more land cut into calls
// of their own, the narrowest barrier to cross, and the nearest free land to an end.
import { vec } from '../build.ts';
import type { Pos } from '../senses.ts';
import { TAKEN, UNKNOWN, cellAt, type Ground, type Steps } from './belt-route.ts';
import type { PlanEntry } from './build-plan.ts';

/** A piece keeps within this many tiles of the box round its ends: less than the first strip a call looks at. */
const PIECE_SIDE = 90, PIECE_TILES = 600, STEP = 32768;

/** One long_belt call of a way: its first and last tile, and the way the last belt faces (towards the next piece). */
export type Piece = { from: Pos; to: Pos; direction?: PlanEntry['direction'] };

/** Cuts a planned run into pieces that each end on a plain belt whose next tile is a plain belt too. undefined: there is no such cut. */
export function cutPieces(line: PlanEntry[]): Piece[] | undefined {
  const tile = (e: PlanEntry): Pos => ({ x: Math.floor(e.x), y: Math.floor(e.y) }), out: Piece[] = [];
  /** The next belt goes on from it: its tile is the one it faces. */
  const cuttable = (i: number) => {
    const a = line[i]!, b = line[i + 1]!, v = vec(a.direction!);
    return !a.underground && !b.underground && a.x + v.x === b.x && a.y + v.y === b.y;
  };
  for (let s = 0; s < line.length;) {
    const a = tile(line[s]!);
    let x0 = a.x, x1 = a.x, y0 = a.y, y1 = a.y, best = -1;
    for (let j = s; j < line.length && j - s < PIECE_TILES; j++) {
      const t = tile(line[j]!);
      x0 = Math.min(x0, t.x); x1 = Math.max(x1, t.x); y0 = Math.min(y0, t.y); y1 = Math.max(y1, t.y);
      const fits = Math.min(a.x, t.x) - x0 <= PIECE_SIDE && x1 - Math.max(a.x, t.x) <= PIECE_SIDE && Math.min(a.y, t.y) - y0 <= PIECE_SIDE && y1 - Math.max(a.y, t.y) <= PIECE_SIDE;
      if (fits && (j === line.length - 1 || cuttable(j))) best = j;
    }
    if (best < 0) return undefined;
    out.push({ from: a, to: tile(line[best]!), ...(best < line.length - 1 ? { direction: line[best]!.direction } : {}) });
    s = best + 1;
  }
  return out;
}

/** The runs of taken tiles, each longer than an underground pair passes, on the way from A to B that crosses the fewest taken tiles.
 *  Tiles not on the map and tiles `closed` says are never crossed. undefined: there is no way even so. */
export function* barrierSteps(ground: Ground, A: Pos, B: Pos, under: number, closed: (t: Pos) => boolean): Steps<Pos[][] | undefined> {
  const { x, y, w, h, cells } = ground, at = (p: Pos) => (p.y - y) * w + p.x - x;
  if (cellAt(ground, A) === UNKNOWN || cellAt(ground, B) === UNKNOWN) return undefined;
  const prev = new Int32Array(w * h), done = new Uint8Array(w * h), goal = at(B), first = at(A);
  let level: number[] = [first], next: number[] = [], n = 0;
  prev[first] = first + 1;
  const cost = new Int32Array(w * h).fill(0x7fffffff);
  cost[first] = 0;
  for (let c = 0; level.length; c++, level = next, next = []) {
    for (let i = 0; i < level.length; i++) { // first in, first out: of the ways with the fewest taken tiles a short one
      const cell = level[i]!;
      if (done[cell]) continue;
      done[cell] = 1;
      if (!(++n % STEP)) yield;
      if (cell === goal) {
        const path: Pos[] = [];
        for (let i = cell; i !== first; i = prev[i]! - 1) path.push({ x: x + (i % w), y: y + Math.floor(i / w) });
        path.reverse();
        const runs: Pos[][] = [];
        let run: Pos[] = [];
        for (const t of [...path, undefined]) {
          if (t && cellAt(ground, t) & TAKEN) run.push(t);
          else { if (run.length > under) runs.push(run); run = []; }
        }
        return runs;
      }
      const cx = cell % w, cy = (cell - cx) / w;
      for (const [nx, ny] of [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]] as const) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const t = ny * w + nx;
        if (done[t] || cells[t] === UNKNOWN || closed({ x: x + nx, y: y + ny })) continue;
        const wet = cells[t]! & TAKEN ? 1 : 0;
        if (c + wet >= cost[t]!) continue;
        cost[t] = c + wet;
        prev[t] = cell + 1;
        (wet ? next : level).push(t);
      }
    }
  }
  return undefined;
}

/** The free tile nearest to `at`, at most `max` off, that `ok` allows. */
export function nearestFree(ground: Ground, at: Pos, max: number, ok: (t: Pos) => boolean): Pos | undefined {
  let best: Pos | undefined, least = Infinity;
  for (let r = 1; r <= max && r < least; r++) {
    for (let d = -r; d <= r; d++) for (const t of [{ x: at.x + d, y: at.y - r }, { x: at.x + d, y: at.y + r }, { x: at.x - r, y: at.y + d }, { x: at.x + r, y: at.y + d }]) {
      const far = Math.hypot(t.x - at.x, t.y - at.y);
      if (far < least && !(cellAt(ground, t) & TAKEN) && ok(t)) { least = far; best = t; }
    }
  }
  return best;
}

const DOWN = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] } as const;
type Standing = { x: number; y: number; d: keyof typeof DOWN; kind: number; pair?: string };

/** Belts ("x,y") that nothing feeds and no machine drops on, followed from their start up to where something else joins them: what may
 *  be lifted out of a way. Never a splitter, nor the run `own`, nor a line that comes in at the edge of the land looked at. */
export function liftable(at: ReadonlyMap<string, Standing>, drops: ReadonlySet<string>, own: ReadonlySet<string>, edge: (t: Pos) => boolean): string[][] {
  const next = (p: Standing) => (p.kind === 1 ? p.pair : `${p.x + DOWN[p.d][0]},${p.y + DOWN[p.d][1]}`);
  const feeders = new Map<string, number>();
  for (const p of at.values()) {
    const k = next(p), n = k === undefined ? undefined : at.get(k);
    const facing = n && DOWN[p.d][0] === -DOWN[n.d][0] && DOWN[p.d][1] === -DOWN[n.d][1];
    if (n && (p.kind === 1 || !facing)) feeders.set(k!, (feeders.get(k!) ?? 0) + 1);
  }
  const out: string[][] = [];
  for (const [head, p] of at) {
    if (feeders.has(head) || p.kind === 3 || edge(p)) continue;
    const line: string[] = [];
    let dropped = false;
    for (let k: string | undefined = head, first = true; k !== undefined && !line.includes(k); first = false) {
      const q: Standing | undefined = at.get(k);
      if (!q || q.kind === 3 || (!first && (feeders.get(k) ?? 0) > 1) || (!first && !feeders.has(k))) break;
      dropped ||= drops.has(k);
      line.push(k);
      k = next(q);
    }
    // what runs on below is worked by a machine: the whole line stays
    if (!dropped && !line.some((k) => own.has(k))) out.push(line);
  }
  return out;
}
