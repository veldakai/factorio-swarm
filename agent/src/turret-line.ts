// Where the outermost loaded gun turrets of the team stand, group by group, seen from the middle of each group: what lies beyond them, also
// between two groups, is open to the enemy. So is a place far from every loaded turret, wherever it lies.
// Plain geometry, used by the coded trips (trips.ts) and by the answer to an attack (fight-tool.ts).
import type { Pos } from '../../rig/src/senses.ts';

/** Fewer loaded turrets than this make no line: early in a game nothing is held back by it. */
export const LINE_TURRETS = 3;
/** Turrets no farther apart than this belong to one group; the land between them is held. */
export const GROUP_TILES = 110;
/** Farther than this from every loaded turret a place is beyond them, also inside the outline of a group. */
export const HELD_TILES = 60;
/** A way is judged every so many tiles. */
const STEP = 8;
/** How far behind a turret the body stands. */
const BEHIND = 5;
/** A place within this many tiles inside the line is still at it. */
const AT_LINE = 8;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (l: Pos[]): Pos => ({ x: l.reduce((n, p) => n + p.x, 0) / l.length, y: l.reduce((n, p) => n + p.y, 0) / l.length });

const made = new WeakMap<Pos[], Pos[][]>(); // the same list is asked about many times
/** The turrets in groups: each is within GROUP_TILES of another of its group. */
function groupsOf(loaded: Pos[]): Pos[][] {
  const known = made.get(loaded);
  if (known) return known;
  const left = new Set(loaded), out: Pos[][] = [];
  for (const first of loaded) {
    if (!left.delete(first)) continue;
    const group = [first];
    for (const t of group) for (const o of left) if (dist(t, o) <= GROUP_TILES) { left.delete(o); group.push(o); } // the list grows while it is walked
    out.push(group);
  }
  made.set(loaded, out);
  return out;
}
/** Tiles that p lies beyond the outermost turret of this group, in its own direction from their middle; negative inside. */
function beyondGroup(p: Pos, group: Pos[]): number {
  const m = middle(group), far = dist(m, p);
  if (far < 1) return -Infinity;
  const u = { x: (p.x - m.x) / far, y: (p.y - m.y) / far };
  return far - Math.max(...group.map((t) => (t.x - m.x) * u.x + (t.y - m.y) * u.y));
}
/** The group p lies in or least far outside of, and how far. */
const nearestGroup = (p: Pos, loaded: Pos[]) => groupsOf(loaded).map((group) => ({ group, out: beyondGroup(p, group) })).reduce((a, b) => (b.out < a.out ? b : a));

/** The tiles from p to the nearest loaded turret when no turret holds it any more; else nothing. */
const farOff = (p: Pos, loaded: Pos[]): number => { const d = Math.min(...loaded.map((t) => dist(t, p))); return d > HELD_TILES ? d : -Infinity; };

/**
 * Tiles that p lies beyond the loaded turrets: by the group it is least far outside of, negative inside one; where none stands within
 * HELD_TILES at least the tiles to the nearest. Undefined: no line.
 */
export function beyondLine(p: Pos, loaded: Pos[]): number | undefined {
  return loaded.length < LINE_TURRETS ? undefined : Math.max(nearestGroup(p, loaded).out, farOff(p, loaded));
}
/** The same for the straight way from a to b, the most of all of it; within one group the outline is asked about its end only. */
export function beyondOnWay(a: Pos, b: Pos, loaded: Pos[]): number | undefined {
  if (loaded.length < LINE_TURRETS) return undefined;
  const end = nearestGroup(b, loaded), one = nearestGroup(a, loaded).group === end.group, n = Math.max(1, Math.ceil(dist(a, b) / STEP));
  return Math.max(end.out, ...Array.from({ length: n + 1 }, (_, i) => { const p = { x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n }; return one ? farOff(p, loaded) : beyondLine(p, loaded)!; }));
}

/** The place BEHIND tiles behind this turret, seen from the attacked place. */
export function behindTurret(t: Pos, attacked: Pos): Pos {
  const d = dist(attacked, t) || 1;
  return { x: t.x + ((t.x - attacked.x) / d) * BEHIND, y: t.y + ((t.y - attacked.y) / d) * BEHIND };
}

/** For an attack at the line or outside it, at most `within` tiles from a loaded turret: the place behind that turret. Undefined: inside the line, or no turret near. */
export function behindLine(attacked: Pos, loaded: Pos[], within: number): Pos | undefined {
  const out = beyondLine(attacked, loaded);
  if (out === undefined || out < -AT_LINE) return undefined;
  const t = loaded.reduce((a, b) => (dist(b, attacked) < dist(a, attacked) ? b : a)), group = groupsOf(loaded).find((g) => g.includes(t))!, m = middle(group.length > 1 ? group : loaded);
  if (dist(t, attacked) > within) return undefined;
  // away from the attacked place when it lies well before the turret, else towards the middle
  const from = dist(t, attacked) > BEHIND ? attacked : { x: 2 * t.x - m.x, y: 2 * t.y - m.y }, d = dist(from, t) || 1;
  return { x: t.x + ((t.x - from.x) / d) * BEHIND, y: t.y + ((t.y - from.y) / d) * BEHIND };
}
