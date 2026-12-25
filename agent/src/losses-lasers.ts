// Once laser turrets are researched, a destroyed gun turret is not set up again by hand: where powered lasers cover its place
// it is written off and its ghost taken away, elsewhere a laser turret goes up in its place (docs/team.md). A gun turret that
// an inserter feeds, or that an assault put down, stays a gun turret.
import type { Memory } from '../../rig/src/memory.ts';
import { removeGhosts, type GhostHands } from '../../rig/src/routines/remove-ghosts.ts';
import type { LossBook } from './board.ts';
import { LASER } from './carry.ts';
import { powerHands } from './hands-guard.ts';
import { knownStanding, type Entry, type Loss } from './losses.ts';
import type { Hands } from './tools.ts';

type Pos = { x: number; y: number };
/** A gun turret's range (18): two powered lasers this near reach all the ground beside its place that it held, and one may fail. */
export const LASER_COVER_TILES = 18;
export const LASER_COVER = 2;
/** An inserter this near the turret's middle (either axis) is taken to feed it: beside it, or a long-handed one. */
const FEED_REACH = 2.6;
/** Half the side of what each pole supplies and how far its wire goes (data/base). */
const POLES: Record<string, { supply: number; wire: number }> = {
  'small-electric-pole': { supply: 2.5, wire: 7.5 }, 'medium-electric-pole': { supply: 3.5, wire: 9 }, 'big-electric-pole': { supply: 2, wire: 30 }, substation: { supply: 9, wire: 18 },
};

export const lasersKnown = (memory: Memory | undefined): boolean =>
  !!memory?.recall<{ researched?: string[] }>('technologies', 'me', { tick: 0, wall: 0 })?.value.researched?.includes(LASER);

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const beside = (a: Pos, b: Pos) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= FEED_REACH;

/** A lost gun turret that stays one: an assault put it down, or an inserter feeds its place. */
export function keptGun(book: LossBook, l: Loss, memory: Memory, inserters: Pos[] = []): boolean {
  return book.assault.some((t) => !t.name && dist(t, l) < 0.5) || inserters.some((p) => beside(p, l))
    || book.list.some((o) => o.name.includes('inserter') && beside(o, l)) || knownStanding(memory).some((t) => t.name.includes('inserter') && beside(t, l));
}

/** A lost gun turret that is to be a laser turret or nothing. */
export const forLaser = (book: LossBook, l: Loss, memory: Memory, inserters: Pos[] = []): boolean =>
  l.name === 'gun-turret' && lasersKnown(memory) && !keptGun(book, l, memory, inserters);

export const covered = (book: LossBook, p: Pos): boolean =>
  (book.lasers ?? []).filter((n) => n.power && !n.dead && dist(n, p) <= LASER_COVER_TILES).length >= LASER_COVER;

/** Closes the covered ones and marks their ghosts to be taken away. */
export function writeOffCovered(book: LossBook, memory: Memory, inserters: Pos[] = []): Loss[] {
  const out = book.list.filter((l) => !l.done && !l.running && forLaser(book, l, memory, inserters) && covered(book, l));
  for (const l of out) {
    l.done = true; l.closed = 'written off: powered laser turrets cover the place'; l.ghostOff = 2;
    delete l.by;
  }
  return out;
}

/** Takes the gun-turret ghosts of these places off the map, from afar; only those, whatever else lies between them. */
export async function dropGunGhosts(h: Hands, spots: Pos[], remove: typeof removeGhosts = removeGhosts): Promise<boolean> {
  if (!spots.length) return true;
  const xs = spots.map((s) => s.x), ys = spots.map((s) => s.y);
  try {
    const r = await remove(Object.assign(powerHands(h), { looks: h.looks }) as unknown as GhostHands, {
      x1: Math.min(...xs) - 1, y1: Math.min(...ys) - 1, x2: Math.max(...xs) + 1, y2: Math.max(...ys) + 1, names: ['gun-turret'],
      spare: async (ghosts) => new Map(ghosts.filter((g) => !spots.some((s) => dist(s, g) < 0.5)).map((g) => [g, 'not a written-off turret'])),
    });
    return r.ok;
  } catch { return false; } finally { for (const k of ['at', 'around', 'map']) h.looks.changed(k); }
}

/**
 * How a laser at p gets power from the poles that stand: {} a pole supplies it, {pole} one small pole set beside it does,
 * undefined no way. Whether the network has power is not read here.
 */
export function powerFor(p: Pos, poles: (Pos & { name: string })[]): { pole?: Entry } | undefined {
  const known = poles.filter((q) => POLES[q.name]);
  if (known.some((q) => Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y)) < POLES[q.name]!.supply + 1)) return {};
  // tile middles just off the laser's two by two
  const sides = [[1.5, 0.5], [-1.5, -0.5], [0.5, -1.5], [-0.5, 1.5]].map(([dx, dy]) => ({ x: p.x + dx!, y: p.y + dy! }));
  const best = sides.flatMap((s) => known.map((q) => ({ s, d: dist(s, q), q }))).filter((c) => c.d <= Math.min(7.5, POLES[c.q.name]!.wire)).sort((a, b) => a.d - b.d)[0];
  return best ? { pole: { name: 'small-electric-pole', ...best.s } } : undefined;
}

export type Swap = { /** The entries of the plan with lasers in place of the guns, poles added at the end. */ entries: Entry[]; missing?: string };

/** Puts a laser turret into the plan for each of these losses (guns), as far as the lasers go and power reaches. have: how many are to be had. */
export function swapEntries(entries: Entry[], guns: Set<string>, have: number, poles: (Pos & { name: string })[], dark: (p: Pos) => boolean = () => false): Swap & { swapped: Entry[] } {
  const out: Entry[] = [], extra: Entry[] = [], swapped: Entry[] = [];
  let noLaser = 0, noPower = 0, left = have;
  for (const e of entries) {
    if (e.name !== 'gun-turret' || !guns.has(`${e.x},${e.y}`)) { out.push(e); continue; }
    const power = dark(e) ? undefined : powerFor(e, [...poles, ...extra]);
    if (!left) noLaser++; else if (!power) noPower++;
    if (!left || !power) { out.push(e); continue; }
    left--;
    if (power.pole) extra.push(power.pole);
    swapped.push(e);
    out.push({ name: LASER, x: e.x, y: e.y });
  }
  const what = [noLaser ? `lasers for ${noLaser} (none left in the bag, a team chest or the robot network): make laser turrets` : '', noPower ? `power for ${noPower} (no pole with power reaches): run a pole line there` : ''].filter(Boolean);
  return { entries: [...out, ...extra], swapped, ...(what.length ? { missing: `Gun turrets stood in for them, load 10 magazines into each. The job that ends it: ${what.join('; ')}.` } : {}) };
}
