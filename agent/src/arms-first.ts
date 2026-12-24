// A job of the coded kind (a rebuild, a gap in a line) that leads out of the loaded turrets is for an agent armed for the way: an agent
// with a pistol, or short of rounds, met eight biters out there and died. What the stocks hold is fetched first (losses.ts, stocks.ts);
// what they do not hold lets the job rest for this agent while a teammate who is armed may take it. With no such teammate it goes all
// the same: a place without care is worse. Orders of a human and calls to a fight do not come this way.
import { TURRET_TILES } from '../../rig/src/safe-route.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { LossBook } from './board.ts';
import type { Crew } from './losses.ts';

/** More than this many tiles in a row with no loaded turret in range: the way leads outside. */
export const OUTSIDE_TILES = 60;
/** Magazines of its own an agent has out there, beyond what the job loads into turrets. */
export const OWN_ROUNDS = 40;
/** So long a job rests for an agent that is not armed for it. In this process only: after a restart it is asked again. */
export const ARMS_REST_MS = 5 * 60_000;
/** Nobody came in this time after it first rested: the job is taken as this agent is. */
export const ARMS_WAIT_MS = 3 * ARMS_REST_MS;
/** So long after it first rested, a job at that place is another one. */
export const ARMS_FORGET_MS = 60 * 60_000;
const STEP = 1;

/** gun: the one in hand; magazines: in the gun and the bag. */
export type Arms = { gun: string | null; magazines: number };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

/** A pistol is no gun for out there: a third of the shots of a submachine gun. */
export const hasGun = (a: Pick<Arms, 'gun'>): boolean => a.gun !== null && a.gun !== 'pistol';
/** load: the magazines the job puts into turrets. */
export const armedFor = (a: Arms, load = 0): boolean => hasGun(a) && a.magazines >= OWN_ROUNDS + load;

/** Whether the straight way has more than OUTSIDE_TILES in a row out of range of every loaded turret. */
export function leadsOutside(from: Pos, to: Pos, turrets: Pos[]): boolean {
  const all = dist(from, to), n = Math.max(1, Math.ceil(all / STEP));
  let bare = 0;
  for (let k = 0; k <= n; k++) {
    const p = { x: from.x + (to.x - from.x) * k / n, y: from.y + (to.y - from.y) * k / n };
    if (turrets.some((t) => dist(t, p) <= TURRET_TILES)) bare = 0;
    else if (k && (bare += all / n) > OUTSIDE_TILES) return true;
  }
  return false;
}
export const loadedTurrets = (book: Pick<LossBook, 'turrets'>): Pos[] => book.turrets.filter((t) => !t.dead && t.ammo > 0);

/** A living teammate on this surface who is armed for the job as it is (two who both lack its rounds do not wait for each other) and not kept by an urgent order or a rocket. */
export const armedMate = (book: Crew, agent: string, load = 0): boolean => (book.who ?? []).some((w) => w.name !== agent && !w.busy && !w.urgent && w.arms !== undefined && armedFor(w.arms, load));

/** The jobs that rest for one agent, by place. */
export class ArmsRest {
  private readonly spots = new Map<string, { since: number; until: number }>();
  on(key: string, now: number): boolean { return (this.spots.get(key)?.until ?? 0) > now; }
  /** Lets it rest; false when it has rested long enough and nobody came. */
  add(key: string, now: number): boolean {
    for (const [k, s] of this.spots) if (now - s.since > ARMS_FORGET_MS) this.spots.delete(k); // another job by now
    const since = this.spots.get(key)?.since ?? now;
    if (now - since >= ARMS_WAIT_MS) return false;
    this.spots.set(key, { since, until: now + ARMS_REST_MS });
    return true;
  }
}
