// A way on Gleba past pentapods the agent has looked at (13 deaths on 2027-01-02): walk_to warns and goes when the call accepts that; a coded trip
// does not go. Only with neither armour nor ammunition, or at a group it died at before. No look of its own: the combat view, the nests already
// known, the turrets on the board.
import type { Combat } from '../../rig/src/combat.ts';
import { offWay } from '../../rig/src/refuge.ts';
import { nestReach } from '../../rig/src/safe-route.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { beyondLine } from './turret-line.ts';

/** How near a way may pass a pentapod that moves: a medium strafer reaches 28 tiles (gleba-eggs). */
export const PENTAPOD_TILES = 30;
/** A destination this near behind the loaded turrets is home. */
const HOME_TILES = 6;

export type PentapodFacts = { /** The team's loaded turrets. */ turrets?: Pos[]; /** This agent died at that group before. */ died?: (group: Pos) => boolean };

/** What is said of the group the straight way from a to b passes within reach of; undefined: no warning. Never on the way home or away from it. */
export function pentapodWay(c: Pick<Combat, 'surface' | 'armour' | 'magazines' | 'spare' | 'enemies'>, nests: (Pos & { worm?: boolean; name?: string })[], from: Pos, to: Pos, f: PentapodFacts = {}): string | undefined {
  if (c.surface !== 'gleba' || (beyondLine(to, f.turrets ?? []) ?? Infinity) <= HOME_TILES) return undefined;
  const bare = !c.armour && c.magazines + c.spare <= 0;
  const d = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
  const groups = [
    ...nests.map((n) => ({ p: n as Pos, reach: nestReach(n), what: 'pentapod raft' })),
    ...c.enemies.filter((e) => e.name.includes('pentapod')).flatMap((e) => (e.groups ?? [{ ...(e.mean ?? e.nearest), count: e.count }]).map((g) => ({ p: g as Pos, reach: PENTAPOD_TILES, what: `${g.count} ${e.name}` }))),
  ];
  const hit = groups.filter((g) => offWay(from, to, g.p) <= g.reach && !(d(from, g.p) <= offWay(from, to, g.p) + 0.01 && d(to, g.p) > d(from, g.p)) && (bare || f.died?.(g.p)))
    .sort((a, b) => d(from, a.p) - d(from, b.p))[0];
  return hit && `the way passes within reach of ${hit.what} at ${Math.round(hit.p.x)}, ${Math.round(hit.p.y)} and ${bare ? 'you carry no armour and no ammunition' : 'you died there before'}`;
}
