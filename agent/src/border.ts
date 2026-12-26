// The border: no nest in the pollution cloud nor near its edge. From one look at the map: how many spawners stand there, which of them a gun of
// ours reaches, and beside which roboports the next artillery turret does most. Pure; the combat role's loop (combat.ts) looks and gives the turn.
import type { Pos } from '../../rig/src/senses.ts';
import { assess, direction, type ThreatRead } from '../../rig/src/threats.ts';
import { basesOf } from '../../rig/src/routines/tank-nest.ts';
import { GUARD_TILES, GUN_RANGE, NEST_SIDE_TURRETS, OTHER_SIDE_TURRETS } from './artillery-cover.ts';

/** A spawner this near to the edge of the cloud is dealt with before the cloud is there. */
export const EDGE_TILES = 100;
/** A gun stands so far from the nearest nest: out of reach of its worms, and with as many others as possible in its own. */
export const PLACE_NEAR = 80, PLACE_FAR = 115;
/** Counted for a place: a little under the range, since the gun stands beside the roboport. */
export const PLACE_REACH = 220;
/** Two places nearer to each other than this are the same choice. */
const APART = 50;
const PLACES = 3, GROUPS = 3, GUNS = 3;

/** What the map shows for the border. ports and guns undefined: they could not be read (unread says why). box: the part of the map looked at. */
export type BorderRead = ThreatRead & { from: Pos; ports?: Pos[]; guns?: Pos[]; unread?: string; box?: { left_top: Pos; right_bottom: Pos } };
export type Group = Pos & { spawners: number; inCloud: boolean; direction: string; distance: number; covered: boolean };
export type Place = Pos & { reaches: number; nearest: number };
export type Border = {
  /** Spawners in the cloud, and outside it within EDGE_TILES of its edge. */
  inCloud: number; near: number;
  /** Of both together: within range of a standing gun; and under fog, so known from before only. */
  covered: number; fogged: number;
  /** The nearest to our machines first; the place is a spawner. */
  groups: Group[]; moreGroups: number;
  /** Guns of ours with such spawners in range, the most first. */
  guns: (Pos & { spawners: number })[];
  places: Place[];
  /** No place: the nearest group no gun reaches, and the roboport nearest to it. */
  lacksPort?: { nest: Pos; port?: Pos & { distance: number } };
  unread?: string;
  /** Sides where the cloud goes on beyond the map looked at: nothing is counted there. */
  cut: string[];
};

const dist = (a: Pos, b: Pos): number => Math.hypot(a.x - b.x, a.y - b.y);
const nearestOf = (p: Pos, list: Pos[]): number => list.reduce((d, q) => Math.min(d, dist(p, q)), Infinity);

/** Tiles from p to the cloud, 0 in it. */
export function toCloud(p: Pos, polluted: ThreatRead['polluted']): number {
  let best = Infinity;
  for (const { cx, cy } of polluted) best = Math.min(best, Math.hypot(Math.max(cx * 32 - p.x, 0, p.x - (cx + 1) * 32), Math.max(cy * 32 - p.y, 0, p.y - (cy + 1) * 32)));
  return best;
}

/** Up to 3 roboports to put the next gun beside, by the spawners it would have in range that no gun has yet. */
export function gunPlaces(ports: Pos[], nests: ThreatRead['nests'], guns: Pos[]): Place[] {
  const open = nests.filter((n) => !n.worm && nearestOf(n, guns) > GUN_RANGE);
  const all = ports.map((p): Place => ({ x: p.x, y: p.y, reaches: open.filter((n) => dist(n, p) <= PLACE_REACH).length, nearest: nearestOf(p, nests) }))
    .filter((p) => p.reaches && p.nearest >= PLACE_NEAR && p.nearest <= PLACE_FAR).sort((a, b) => b.reaches - a.reaches || b.nearest - a.nearest);
  const out: Place[] = [];
  for (const p of all) if (out.length < PLACES && nearestOf(p, out) >= APART) out.push(p);
  return out;
}

export function borderOf(r: BorderRead): Border {
  const spawners = r.nests.filter((n) => !n.worm), guns = r.guns ?? [], base = assess({ ...r, nests: [] }, r.from).base;
  const inCloud = spawners.filter((n) => toCloud(n, r.polluted) === 0);
  const near = spawners.filter((n) => { const d = toCloud(n, r.polluted); return d > 0 && d <= EDGE_TILES; });
  const both = [...inCloud, ...near], reached = (n: Pos): boolean => nearestOf(n, guns) <= GUN_RANGE, own = r.own.length ? r.own : [r.from];
  const groups = basesOf(r.nests).flatMap((g): Group[] => {
    const mine = g.filter((n) => (both as Pos[]).includes(n)).sort((a, b) => nearestOf(a, own) - nearestOf(b, own));
    return mine.length ? [{ x: mine[0]!.x, y: mine[0]!.y, spawners: mine.length, inCloud: mine.some((n) => (inCloud as Pos[]).includes(n)), direction: direction(base, mine[0]!), distance: nearestOf(mine[0]!, own), covered: mine.every(reached) }] : [];
  }).sort((a, b) => a.distance - b.distance);
  const places = r.ports ? gunPlaces(r.ports, r.nests, guns) : [], open = groups.find((g) => !g.covered);
  const port = open && [...r.ports ?? []].sort((a, b) => dist(a, open) - dist(b, open))[0];
  return {
    inCloud: inCloud.length, near: near.length, covered: both.filter(reached).length, fogged: both.filter((n) => n.fogged).length,
    groups: groups.slice(0, GROUPS), moreGroups: Math.max(0, groups.length - GROUPS),
    guns: guns.map((g) => ({ x: g.x, y: g.y, spawners: both.filter((n) => dist(n, g) <= GUN_RANGE).length })).filter((g) => g.spawners).sort((a, b) => b.spawners - a.spawners),
    places, ...(r.ports && !places.length && open ? { lacksPort: { nest: { x: open.x, y: open.y }, ...(port ? { port: { x: port.x, y: port.y, distance: dist(port, open) } } : {}) } } : {}),
    ...(r.unread ? { unread: r.unread } : {}),
    cut: !r.box ? [] : ([['north', ({ cy }) => cy * 32 <= r.box!.left_top.y], ['east', ({ cx }) => (cx + 1) * 32 >= r.box!.right_bottom.x], ['south', ({ cy }) => (cy + 1) * 32 >= r.box!.right_bottom.y], ['west', ({ cx }) => cx * 32 <= r.box!.left_top.x]] as [string, (c: { cx: number; cy: number }) => boolean][])
      .filter(([, over]) => r.polluted.some(over)).map(([side]) => side),
  };
}

const at = (p: Pos): string => `${Math.round(p.x)}, ${Math.round(p.y)}`;
const counted = (n: number): string => `${n} spawner${n === 1 ? '' : 's'}`;
/** The two numbers of the role. */
export const borderCount = (b: Border): string => `${counted(b.inCloud)} in the pollution cloud, ${b.near} more within ${EDGE_TILES} tiles of its edge${b.cut.length ? ` (at least: the cloud goes on beyond the map looked at in the ${b.cut.join(' and ')})` : ''}`;
export const BORDER_GOAL = `no nest in the pollution cloud nor within ${EDGE_TILES} tiles of its edge, by artillery, before the cloud arrives`;

/** One thing to begin with. A gun that is there comes before a new one: it may lack shells, power or turrets, which the map does not show. */
function firstStep(b: Border): string {
  if (b.guns.length) return `the gun at ${at(b.guns[0]!)}: ${counted(b.guns[0]!.spawners)} in its range ${b.guns[0]!.spawners === 1 ? 'is' : 'are'} on the map still. Look whether its protection stands with power, then whether it has shells and how they come. If all is right, go on with the next place.`;
  if (b.places.length) return `place 1: look_robots, whether a network with free construction robots and power is there; bring there what lacks. Then the protection.`;
  if (b.unread) return 'look_robots, to find a roboport of ours 80 to 115 tiles from the nearest nest.';
  const p = b.lacksPort?.port;
  return `no roboport of ours stands ${PLACE_NEAR} to ${PLACE_FAR} tiles from the nearest nest and has spawners in range that no gun reaches${p ? ` (the nearest to the nest at ${at(b.lacksPort!.nest)} is at ${at(p)}, ${Math.round(p.distance)} tiles)` : ''}: build one with power about 100 tiles from that nest, on our side of it, linked to the network.`;
}

/** The turn for the model. */
export function borderText(b: Border): string {
  const total = b.inCloud + b.near;
  return [
    `Combat role, yours alone: the border (playbook combat, The border). Goal: ${BORDER_GOAL}, so that no attack comes any more.`,
    `Now: ${borderCount(b)}. Of these ${total}, ${b.unread ? `how many a gun of ours reaches is not known (${b.unread})` : `${b.covered} ${b.covered === 1 ? 'is' : 'are'} in range of a standing gun of ours`}${b.fogged ? `; ${b.fogged} under fog, seen earlier: only a radar near shows whether they still stand` : ''}.`,
    `Nearest: ${b.groups.map((g) => `${counted(g.spawners)} at ${at(g)} (${g.direction}, ${Math.round(g.distance)} tiles from our machines, ${g.inCloud ? 'in the cloud' : 'near it'}${g.covered ? ', a gun reaches it' : ''})`).join('; ')}${b.moreGroups ? `; ${b.moreGroups} more groups` : ''}.`,
    ...(b.guns.length ? [`Guns with such nests in range: ${b.guns.slice(0, GUNS).map((g) => `${at(g)} (${counted(g.spawners)})`).join('; ')}. Their shells are not known from the map.`] : []),
    ...(b.places.length ? [`Next gun, a proposal, you decide: ${b.places.map((p, i) => `${i + 1}. beside the roboport at ${at(p)}, ${counted(p.reaches)} in range that no gun has, nearest nest ${Math.round(p.nearest)} tiles`).join('; ')}.`] : []),
    `Rule: before the first shell, protection stands on every side and has power: ${NEST_SIDE_TURRETS} working turrets within ${GUARD_TILES} tiles on each side with a nest in range, ${OTHER_SIDE_TURRETS} on each other. laser_strike is for a nest no gun can reach.`,
    `First step now: ${firstStep(b)}`,
    'Go on from there in the order of the playbook as far as you get. Then call finish_task with status done, or blocked and what is missing.',
  ].join('\n');
}
