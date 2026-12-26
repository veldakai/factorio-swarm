// The border: no nest in the pollution cloud nor near its edge. The base is larger than one map window: Survey says where to look next and lays
// the windows together. From them: how many spawners stand there, which of them a gun of ours reaches, beside which roboport the next artillery
// turret does most, and which sides nobody has looked at. Pure; the combat role's loop (combat.ts) looks and gives the turn.
import type { Pos } from '../../rig/src/senses.ts';
import { assess, COMPASS, direction, type ThreatRead } from '../../rig/src/threats.ts';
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
const PLACES = 3;

type Area = { left_top: Pos; right_bottom: Pos };
/** What the map shows for the border. ports and guns undefined: they could not be read (unread says why). box: the part of the map looked at, all of it when not given. */
export type BorderRead = ThreatRead & { from: Pos; ports?: Pos[]; guns?: Pos[]; unread?: string; box?: Area };
/** All windows together. unseen: middles of the chunks to look at still. seen: when the oldest and the newest window were looked at (ms). */
export type Surveyed = BorderRead & { unseen?: Pos[]; seen?: { oldest: number; newest: number }; windows?: Shown[] };
/** One window: the ground it showed and when (ms); of several the newest comes first. */
type Shown = { at: number; box?: Area };
export type Group = Pos & { spawners: number; inCloud: boolean; direction: string; distance: number; covered: boolean };
export type Place = Pos & { reaches: number; nearest: number };
export type Border = {
  /** Spawners in the cloud, and outside it within EDGE_TILES of its edge. */
  inCloud: number; near: number;
  /** Of both together: within range of a standing gun; and under fog, so known from before only. */
  covered: number; fogged: number;
  /** Of both together: no gun seen so far reaches them, but ground in gun range of them was not looked at yet. No place and no roboport is proposed for these. */
  unsure: number;
  /** The nearest to our machines first; the place is a spawner. */
  groups: Group[];
  /** Guns of ours with such spawners in range, the most first. seen: when the part of its range looked at longest ago was (ms), -Infinity: some of it never. */
  guns: (Pos & { spawners: number; seen?: number })[];
  places: Place[];
  /** No place: the nearest group no gun reaches, and the roboport nearest to it. */
  lacksPort?: { nest: Pos; port?: Pos & { distance: number } };
  unread?: string;
  /** Sides of the base with ground not looked at yet: nothing is counted there. */
  unseen: string[];
  seen?: Surveyed['seen'];
};

const dist = (a: Pos, b: Pos): number => Math.hypot(a.x - b.x, a.y - b.y);
const nearestOf = (p: Pos, list: Pos[]): number => list.reduce((d, q) => Math.min(d, dist(p, q)), Infinity);

/** Tiles from p to the nearest point of a chunk, 0 in it. */
const toChunk = (p: Pos, cx: number, cy: number): number => Math.hypot(Math.max(cx * 32 - p.x, 0, p.x - (cx + 1) * 32), Math.max(cy * 32 - p.y, 0, p.y - (cy + 1) * 32));
/** Tiles from p to the cloud, 0 in it. */
export function toCloud(p: Pos, polluted: ThreatRead['polluted']): number {
  let best = Infinity;
  for (const { cx, cy } of polluted) best = Math.min(best, toChunk(p, cx, cy));
  return best;
}

/** Up to 3 roboports to put the next gun beside, by the spawners it would have in range that no gun has yet. unsure: spawners not to be counted, a gun nobody saw yet may have them. */
export function gunPlaces(ports: Pos[], nests: ThreatRead['nests'], guns: Pos[], unsure: (n: Pos) => boolean = () => false): Place[] {
  const open = nests.filter((n) => !n.worm && nearestOf(n, guns) > GUN_RANGE && !unsure(n));
  const all = ports.map((p): Place => ({ x: p.x, y: p.y, reaches: open.filter((n) => dist(n, p) <= PLACE_REACH).length, nearest: nearestOf(p, nests) }))
    .filter((p) => p.reaches && p.nearest >= PLACE_NEAR && p.nearest <= PLACE_FAR).sort((a, b) => b.reaches - a.reaches || b.nearest - a.nearest);
  const out: Place[] = [];
  for (const p of all) if (out.length < PLACES && nearestOf(p, out) >= APART) out.push(p);
  return out;
}

const CHUNK = 32, BAND = Math.ceil(EDGE_TILES / CHUNK);
const chunkOf = (n: number): number => Math.floor(n / CHUNK);
const inside = (p: Pos, b?: Area): boolean => !b || (p.x >= b.left_top.x && p.x < b.right_bottom.x && p.y >= b.left_top.y && p.y < b.right_bottom.y);
/** Whether any of the chunk, or all of it, is in the area. */
const touches = (cx: number, cy: number, b?: Area): boolean => !b || ((cx + 1) * CHUNK > b.left_top.x && cx * CHUNK < b.right_bottom.x && (cy + 1) * CHUNK > b.left_top.y && cy * CHUNK < b.right_bottom.y);
const within = (cx: number, cy: number, b?: Area): boolean => !b || (cx * CHUNK >= b.left_top.x && (cx + 1) * CHUNK <= b.right_bottom.x && cy * CHUNK >= b.left_top.y && (cy + 1) * CHUNK <= b.right_bottom.y);

/** Middles of the chunks with our things or the cloud, and up to EDGE_TILES round them, that no window showed whole. */
function unseenOf(r: BorderRead, boxes: (Area | undefined)[]): Pos[] {
  const id = (cx: number, cy: number): number => cx * 100_000 + cy, seeds = new Map<number, [number, number]>(), out: Pos[] = [], looked = new Set<number>();
  for (const { cx, cy } of r.polluted) seeds.set(id(cx, cy), [cx, cy]);
  for (const p of [...r.own, ...r.ports ?? [], ...r.guns ?? []]) seeds.set(id(chunkOf(p.x), chunkOf(p.y)), [chunkOf(p.x), chunkOf(p.y)]);
  for (const [sx, sy] of seeds.values()) if (!boxes.some((b) => within(sx - BAND, sy - BAND, b) && within(sx + BAND, sy + BAND, b))) for (let cx = sx - BAND; cx <= sx + BAND; cx++) for (let cy = sy - BAND; cy <= sy + BAND; cy++) {
    const key = id(cx, cy);
    if (looked.has(key) || Math.hypot(Math.max(0, Math.abs(cx - sx) - 1), Math.max(0, Math.abs(cy - sy) - 1)) * CHUNK > EDGE_TILES) continue;
    looked.add(key);
    if (!boxes.some((b) => within(cx, cy, b))) out.push({ x: cx * CHUNK + CHUNK / 2, y: cy * CHUNK + CHUNK / 2 });
  }
  return out;
}

/** When the ground in range of a gun was looked at, by the part looked at longest ago; -Infinity: some of it never. */
function rangeSeen(gun: Pos, windows: Shown[]): number {
  let oldest = Infinity;
  for (let cx = chunkOf(gun.x - GUN_RANGE); cx <= chunkOf(gun.x + GUN_RANGE); cx++) for (let cy = chunkOf(gun.y - GUN_RANGE); cy <= chunkOf(gun.y + GUN_RANGE); cy++)
    if (toChunk(gun, cx, cy) <= GUN_RANGE) oldest = Math.min(oldest, windows.find((w) => within(cx, cy, w.box))?.at ?? -Infinity);
  return oldest;
}

type Window = { aim: Pos; at: number; read: BorderRead };
/** The map window by window, one a look, until the base, the cloud and EDGE_TILES round both were seen; then again, the oldest first. Not kept over a restart. */
export class Survey {
  private windows: Window[] = []; // the newest first
  /** The first window that showed our machines: the others are laid beside it. */
  private first: Window | undefined;
  private readonly missed = new Set<string>();
  private together: Surveyed | undefined;

  /** The middle of the next window; undefined: the middle of the base. spot: the place last given, which is looked at more often. */
  next(now: number, spot?: Pos): Pos | undefined {
    if (!this.first) return undefined;
    const { unseen, from } = this.all()!, box = this.first.read.box, aims = new Map<string, { aim: Pos; n: number }>();
    for (const p of unseen ?? []) {
      const tile = (axis: 'x' | 'y'): number => {
        const step = box ? Math.max(1, Math.floor((box.right_bottom[axis] - box.left_top[axis]) / CHUNK) - 2) * CHUNK : CHUNK, a = this.first!.aim[axis];
        return a + Math.round((p[axis] - a) / step) * step;
      };
      const beside = { x: tile('x'), y: tile('y') }, aim = this.windows.some((w) => at(w.aim) === at(beside)) ? p : beside; // looked at from there, and this was not shown
      const was = aims.get(at(aim));
      if (was) was.n++; else if (!this.missed.has(at(aim))) aims.set(at(aim), { aim, n: 1 });
    }
    const best = [...aims.values()].sort((a, b) => b.n - a.n || dist(a.aim, from) - dist(b.aim, from))[0];
    if (best) return best.aim;
    this.missed.clear(); // tried again after a window that can be looked at
    const due = (w: Window): number => (now - w.at) * (w.read.unread || (spot && inside(spot, w.read.box)) ? 3 : 1);
    return [...this.windows].sort((a, b) => due(b) - due(a))[0]!.aim;
  }

  add(now: number, read: BorderRead): void {
    const w: Window = { aim: read.from, at: now, read };
    if (!this.first) { this.windows = []; if (read.own.length) this.first = w; } // without a machine of ours it was not the base
    this.windows = [w, ...this.windows.filter((o) => at(o.aim) !== at(w.aim))];
    this.together = undefined;
  }

  /** This window could not be looked at: the others come first. */
  failed(aim: Pos | undefined): void { if (aim) this.missed.add(at(aim)); }

  /** The windows laid together: where two show the same ground the newer one counts. */
  all(): Surveyed | undefined {
    if (this.together || !this.windows.length) return this.together;
    const boxes = this.windows.map((w) => w.read.box);
    const of = <T>(list: (r: BorderRead) => T[] | undefined, on: (t: T, b?: Area) => boolean): T[] =>
      this.windows.flatMap((w, i) => (list(w.read) ?? []).filter((t) => !boxes.slice(0, i).some((b) => on(t, b))));
    const unread = this.windows.find((w) => w.read.unread)?.read.unread, known = this.windows.some((w) => w.read.ports);
    const r: BorderRead = {
      from: (this.first ?? this.windows[0]!).aim, nests: of((w) => w.nests, inside), own: of((w) => w.own, inside), turrets: of((w) => w.turrets, inside),
      polluted: of((w) => w.polluted, (c, b) => touches(c.cx, c.cy, b)),
      ...(known ? { ports: of((w) => w.ports, inside), guns: of((w) => w.guns, inside) } : {}), ...(unread ? { unread } : {}),
    };
    return this.together = { ...r, unseen: unseenOf(r, boxes), seen: { oldest: Math.min(...this.windows.map((w) => w.at)), newest: this.windows[0]!.at }, windows: this.windows.map((w) => ({ at: w.at, ...(w.read.box ? { box: w.read.box } : {}) })) };
  }
}

export function borderOf(r: Surveyed): Border {
  const spawners = r.nests.filter((n) => !n.worm), guns = r.guns ?? [], base = assess({ ...r, nests: [] }, r.from).base;
  const inCloud = spawners.filter((n) => toCloud(n, r.polluted) === 0);
  const near = spawners.filter((n) => { const d = toCloud(n, r.polluted); return d > 0 && d <= EDGE_TILES; });
  const both = [...inCloud, ...near], reached = (n: Pos): boolean => nearestOf(n, guns) <= GUN_RANGE, own = r.own.length ? r.own : [r.from];
  const unsure = (n: Pos): boolean => !reached(n) && !!r.unseen?.some((p) => toChunk(n, chunkOf(p.x), chunkOf(p.y)) <= GUN_RANGE);
  const groups = basesOf(r.nests).flatMap((g): Group[] => {
    const mine = g.filter((n) => (both as Pos[]).includes(n)).sort((a, b) => nearestOf(a, own) - nearestOf(b, own));
    return mine.length ? [{ x: mine[0]!.x, y: mine[0]!.y, spawners: mine.length, inCloud: mine.some((n) => (inCloud as Pos[]).includes(n)), direction: direction(base, mine[0]!), distance: nearestOf(mine[0]!, own), covered: mine.every(reached) }] : [];
  }).sort((a, b) => a.distance - b.distance);
  const places = r.ports && !r.unread ? gunPlaces(r.ports, r.nests, guns, unsure) : [], open = groups.find((g) => !g.covered && !unsure(g));
  const port = open && [...r.ports ?? []].sort((a, b) => dist(a, open) - dist(b, open))[0];
  return {
    inCloud: inCloud.length, near: near.length, covered: both.filter(reached).length, fogged: both.filter((n) => n.fogged).length, unsure: both.filter(unsure).length,
    groups,
    guns: guns.map((g) => ({ x: g.x, y: g.y, spawners: both.filter((n) => dist(n, g) <= GUN_RANGE).length, ...(r.windows ? { seen: rangeSeen(g, r.windows) } : {}) })).filter((g) => g.spawners).sort((a, b) => b.spawners - a.spawners),
    places, ...(r.ports && !r.unread && !places.length && open ? { lacksPort: { nest: { x: open.x, y: open.y }, ...(port ? { port: { x: port.x, y: port.y, distance: dist(port, open) } } : {}) } } : {}),
    ...(r.unread ? { unread: r.unread } : {}),
    unseen: r.own.length ? COMPASS.filter((d) => r.unseen?.some((p) => direction(base, p) === d)) : ['the base itself'],
    ...(r.seen ? { seen: r.seen } : {}),
  };
}

const at = (p: Pos): string => `${Math.round(p.x)}, ${Math.round(p.y)}`;
const counted = (n: number): string => `${n} spawner${n === 1 ? '' : 's'}`;
/** The two numbers of the role, how old they are, and what they leave out: 0 counted is not a safe border while a side was not looked at. */
export function borderCount(b: Border, now: number): string {
  const min = (t: number): number => Math.round((now - t) / 60_000), [from, to] = b.seen ? [min(b.seen.newest), min(b.seen.oldest)] : [0, 0];
  return `${counted(b.inCloud)} in the pollution cloud, ${b.near} more within ${EDGE_TILES} tiles of its edge (seen ${from === to ? from : `${from} to ${to}`} min ago). ` +
    `${b.unseen.length ? `Not looked at yet: ${b.unseen.join(', ')}; nobody knows whether it is safe there. ` : ''}Nests under fog that none of us saw are not counted.`;
}
export const BORDER_GOAL = `no nest in the pollution cloud nor within ${EDGE_TILES} tiles of its edge, by artillery, before the cloud arrives`;

export type Spot = { gun: Border['guns'][number]; place?: undefined } | { place: Place; gun?: undefined };
/** The gun or the place a turn is about: a gun that is there first (it may lack shells, power or turrets, which the map does not show), then the places; of
 *  these one not given yet, else the one given longest ago. A gun stays listed when its nests are dead but under fog. given: at() of a spot to the number of its turn. */
export function nextSpot(b: Border, given: ReadonlyMap<string, number>): Spot | undefined {
  const all: Spot[] = [...b.guns.map((gun) => ({ gun })), ...b.places.map((place) => ({ place }))], turn = (s: Spot): number => given.get(spotKey(s)) ?? 0;
  return all.sort((a, c) => turn(a) - turn(c))[0];
}
export const spotKey = (s: Spot): string => at(s.gun ?? s.place);

function firstStep(b: Border, spot: Spot | undefined): string {
  if (spot?.gun) return 'look whether its protection stands with power, then whether it has shells and how they come. If all is right, prepare the next place.';
  if (spot) return 'look_robots, whether a network with free construction robots and power is there; bring what lacks. Then the protection.';
  if (b.unread) return `look_robots, to find a roboport of ours ${PLACE_NEAR} to ${PLACE_FAR} tiles from the nearest nest.`;
  const p = b.lacksPort;
  if (!p) return 'none for a new gun yet: the ground round these nests is still being looked at.';
  return `no roboport of ours stands ${PLACE_NEAR} to ${PLACE_FAR} tiles from the nearest nest and has spawners in range that no gun reaches${p.port ? ` (the nearest to the nest at ${at(p.nest)} is at ${at(p.port)}, ${Math.round(p.port.distance)} tiles)` : ''}: build one with power about 100 tiles from that nest, on our side of it, linked to the network.`;
}

/** The turn for the model: numbers, place, rule, first step. before: the place for a gun given last, which may be half built. */
export function borderText(b: Border, now: number, spot = nextSpot(b, new Map()), before?: Pos): string {
  const g = b.groups[0], seen = spot?.gun?.seen;
  return [
    `Combat role, yours alone: the border (playbook combat, The border). Goal: ${BORDER_GOAL}.`,
    `Now: ${borderCount(b, now)} ${b.unread ? `How many a gun of ours reaches is not known (${b.unread}).` : `In range of a gun of ours: ${b.covered}.${b.unsure ? ` Not known yet for ${b.unsure}: ground round them was not looked at.` : ''}`}${b.fogged ? ` Under fog, seen earlier, maybe dead: ${b.fogged}.` : ''}${g ? ` Nearest: ${at(g)} (${g.direction}).` : ''}`,
    ...(spot?.gun ? [`Gun: ours at ${at(spot.gun)}, ${counted(spot.gun.spawners)} in its range ${spot.gun.spawners === 1 ? 'is' : 'are'} on the map still.${seen === undefined ? '' : seen === -Infinity ? ' Not all of its range was looked at.' : ` Its range was seen ${Math.round((now - seen) / 60_000)} min ago.`}`] : []),
    ...(spot?.place ? [`Next gun, a proposal: beside the roboport at ${at(spot.place)}, ${counted(spot.place.reaches)} in range that no gun has, nearest nest ${Math.round(spot.place.nearest)} tiles. The ground was not checked.`] : []),
    ...(before && !(spot?.place && at(spot.place) === at(before)) ? [`The place given before: ${at(before)}. If its protection is begun and not whole, finish it first.`] : []),
    `Rule: before the first shell ${NEST_SIDE_TURRETS} working turrets with power within ${GUARD_TILES} tiles on each side with a nest in range, ${OTHER_SIDE_TURRETS} on each other.`,
    `First step: ${firstStep(b, spot)}`,
    'Then go on in the order of the playbook. End with finish_task: done, or blocked and what is missing.',
  ].join('\n');
}
