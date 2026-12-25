// Where a body must not stand outside clear_nest: in the reach of a worm (its own or remembered) or on acid, and the way out of it.
// Ranges and the acid margin are those of the turret creep (routines/clear-nest.ts).
import { ACID_CLEAR, wormRange } from './routines/clear-nest.ts';
import { moves, offWay, pickRefuge, type Memo } from './refuge.ts';
import type { Combat, Enemy } from './combat.ts';
import type { Pos } from './senses.ts';

/** A longer walk than this to own turrets is not made when hurt or leaving a worm. */
export const COVER_TILES = 40;
/** This far beyond the reach, so that a step back and forth does not enter it again. */
const BEYOND = 4;
export type Worm = Pos & { name?: string };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const range = (w: Worm) => wormRange({ ...w, worm: true });
/** Kept beyond a worm's reach by a fight that is told the worms of the team, for where it stands and where it walks. */
export const WORM_CLEAR = 3;
/** The worm that reaches this place; beyond: tiles added to its range. */
export const reaching = (at: Pos, worms: Worm[], beyond = 1): Worm | undefined => worms.find((w) => dist(w, at) < range(w) + beyond);
/** The worm whose reach the straight way from `from` to `to` passes through. */
export const inWay = (from: Pos, to: Pos, worms: Worm[], beyond = 1): Worm | undefined => worms.find((w) => {
  const dx = to.x - from.x, dy = to.y - from.y;
  const k = Math.max(0, Math.min(1, ((w.x - from.x) * dx + (w.y - from.y) * dy) / (dx * dx + dy * dy || 1)));
  return !!reaching({ x: from.x + dx * k, y: from.y + dy * k }, [w], beyond);
});
/** A turret with a moving enemy on the straight way to it, or close beside that way, lies behind that enemy. */
const pastEnemies = (at: Pos, t: Pos, enemies: Enemy[]): boolean => enemies.some((e) => moves(e) && dist(at, e.nearest) < dist(at, t) &&
  ((t.x - at.x) * (e.nearest.x - at.x) + (t.y - at.y) * (e.nearest.y - at.y)) / (dist(at, t) * dist(at, e.nearest) || 1) > 0.7);
export const acidAt = (at: Pos, acid: Pos[]): Pos | undefined => acid.find((a) => dist(a, at) < ACID_CLEAR);
/** A point beside the first acid on the straight way, to walk round it; undefined when the way is clear or both sides have acid. */
export function roundAcid(from: Pos, to: Pos, acid: Pos[]): Pos | undefined {
  const hit = acid.filter((a) => offWay(from, to, a) < ACID_CLEAR && dist(a, from) >= ACID_CLEAR && dist(a, to) >= ACID_CLEAR)
    .sort((a, b) => dist(a, from) - dist(b, from))[0];
  if (!hit) return undefined;
  const d = dist(from, to) || 1, px = -(to.y - from.y) / d, py = (to.x - from.x) / d, far = ACID_CLEAR + 2;
  return [1, -1].map((s) => ({ x: Math.round((hit.x + px * far * s) * 10) / 10, y: Math.round((hit.y + py * far * s) * 10) / 10 })).find((p) => !acidAt(p, acid));
}

/** The remembered turrets worth walking to: near enough and out of every worm's reach. */
export const cover = (m: Memo, at: Pos, worms: Worm[]): Memo => ({
  turrets: new Map([...m.turrets].filter(([, t]) => dist(at, t) <= COVER_TILES && !reaching(t, worms))),
  friends: m.friends,
});

/** Where to go out of the reach of a worm, else off the acid: behind own turrets away from it (not past biters), else straight away. */
export function wayOut(c: Pick<Combat, 'tick' | 'position'> & { enemies?: Enemy[] }, from: Pos, worm: Worm | undefined, known: Memo): Pos {
  const turrets = new Map([...known.turrets].filter(([, t]) => !pastEnemies(c.position, t, c.enemies ?? [])));
  const refuge = pickRefuge(c, from, { turrets, friends: new Map() });
  if (refuge.kind === 'turrets' && !(worm && dist(refuge.to, worm) < range(worm) + 1)) return refuge.to;
  const d = dist(from, c.position) || 1, far = worm ? range(worm) + BEYOND : d + ACID_CLEAR + 2;
  const to = d < 0.1 ? { x: from.x + far, y: from.y } : { x: from.x + (c.position.x - from.x) / d * far, y: from.y + (c.position.y - from.y) / d * far };
  return { x: Math.round(to.x * 10) / 10, y: Math.round(to.y * 10) / 10 };
}

export const wormText = (w: Worm): string =>
  `A ${w.name?.replace(/-turret$/, '') ?? 'worm'} at ${Math.round(w.x)}, ${Math.round(w.y)} reaches ${range(w)} tiles round it: do not walk or stand there.`;
