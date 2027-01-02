// A way on Gleba past pentapods the agent has looked at, without armour or ammunition (13 deaths on 2027-01-02): walk_to warns and goes when the
// call accepts that; a coded trip does not go. No look of its own: the combat view and the nests already known.
import type { Combat } from '../../rig/src/combat.ts';
import { offWay } from '../../rig/src/refuge.ts';
import { nestReach } from '../../rig/src/safe-route.ts';
import type { Pos } from '../../rig/src/senses.ts';

/** How near a way may pass a pentapod that moves: a medium strafer reaches 28 tiles (gleba-eggs). */
export const PENTAPOD_TILES = 30;

/** The group the straight way from a to b passes within reach of and what is missing; undefined: armed, no group, or the way leads off from it. */
export function pentapodWay(c: Pick<Combat, 'surface' | 'armour' | 'magazines' | 'spare' | 'enemies'>, nests: (Pos & { worm?: boolean; name?: string })[], from: Pos, to: Pos): string | undefined {
  if (c.surface !== 'gleba') return undefined;
  const missing = [...(c.armour ? [] : ['armour']), ...(c.magazines + c.spare > 0 ? [] : ['ammunition'])];
  if (!missing.length) return undefined;
  const d = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
  const groups = [
    ...nests.map((n) => ({ p: n as Pos, reach: nestReach(n), what: 'pentapod raft' })),
    ...c.enemies.filter((e) => e.name.includes('pentapod')).flatMap((e) => (e.groups ?? [{ ...(e.mean ?? e.nearest), count: e.count }]).map((g) => ({ p: g as Pos, reach: PENTAPOD_TILES, what: `${g.count} ${e.name}` }))),
  ];
  const hit = groups.filter((g) => offWay(from, to, g.p) <= g.reach && !(d(from, g.p) <= offWay(from, to, g.p) + 0.01 && d(to, g.p) > d(from, g.p)))
    .sort((a, b) => d(from, a.p) - d(from, b.p))[0];
  return hit && `the way passes within reach of ${hit.what} at ${Math.round(hit.p.x)}, ${Math.round(hit.p.y)} and you carry no ${missing.join(' and no ')}`;
}
