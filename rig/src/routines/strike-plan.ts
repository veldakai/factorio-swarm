// Where a block of laser turrets goes beside a nest and what it takes: the plain arithmetic of laser_strike (laser-strike.ts). Two or three rows of
// lasers across the way to the nest, the front 16 to 20 tiles from the nearest worm (a laser shoots 24), pole lines between and behind the
// rows joined like a ladder, and two lines of poles back to the standing network, so that no single lost pole darkens the block.
import { bridgeGap } from './fix-power.ts';
import type { Box, Pos } from '../senses.ts';

export const LASER = 'laser-turret';
export const LASER_RANGE = 24;
/** What a laser turret draws while it fires without pause: 800 kJ a shot, 1.5 shots a second (measured from the prototype, 2.1.28). */
export const LASER_WATTS = 1.2e6;
/** The front row's distance to the nearest worm. Farther, the second row reaches nothing; nearer, the lasers stand among the spawners. */
export const FRONT = { near: 16, far: 20 } as const;
/** No laser this near to a spawner: its biters stand there. */
const SPAWNER_TILES = 10;
/** The nest of a call: worms and spawners this near to the point given. */
export const NEST_TILES = 40;
/** Fewer lasers than this are shot down one by one; more than this no robots bring at once and no list holds with its poles. */
export const LASERS = { least: 8, most: 30 } as const;
/** So much of the full number is still a strike (measured without research on a nest that asks for 23: 20 held three times, 13 fell twice). */
export const GO = 0.85;
/** So much of the block has to stand and have power, or it is given up. */
export const ENOUGH = 2 / 3;
/** Idle robots asked for: half as many as the parts of one stage (the poles, then the lasers), and no fewer than this. Fewer only take longer. */
export const robotsFor = (stage: number): number => Math.max(10, Math.ceil(stage / 2));
/** A store this near to a worm or spawner is forward and gets a guard: the one that was overrun stood 75 tiles from the nest. */
export const FORWARD = 100;
/** The guard of a forward store: so many charged lasers this near to the roboport make one; round it so many are drawn. */
export const GUARD = { least: 6, most: 8, tiles: 15 } as const;
/** Places of the guard's lasers round the middle of the roboport, the best first: one free tile or more between two. */
export const GUARD_SPOTS: Pos[] = [[5, 0], [-5, 0], [0, 5], [0, -5], [5, 5], [-5, 5], [5, -5], [-5, -5], [6, 0], [-6, 0], [0, 6], [0, -6], [6, 3], [-6, 3], [6, -3], [-6, -3], [3, 6], [-3, 6], [3, -6], [-3, -6], [6, 6], [-6, 6], [6, -6], [-6, -6]]
  .map(([x, y]) => ({ x: x!, y: y! }));
/** A laser at one of the guard's places round one of these roboports. */
export const atGuardSpot = (l: Pos, ports: Pos[]): boolean => ports.some((p) => GUARD_SPOTS.some((o) => Math.abs(l.x - p.x - o.x) < 0.1 && Math.abs(l.y - p.y - o.y) < 0.1));
/** The lasers that guard a roboport which stands: those on its guard spots. A block beside it is none. */
export const guardOf = <T extends Pos>(lasers: T[], ports: Pos[]): T[] => lasers.filter((l) => atGuardSpot(l, ports));
export const SPARE_POLES = 2;
/** Up to this many lasers in two rows; the third row stands 24 tiles off the worms and shoots only what comes. */
const TWO_ROWS = 16;
const PITCH = 3;
/** Tiles kept below the wire's reach. */
const SLACK = 0.1;
/** Poles of one line back to the network. */
const MOST_LINE = 8;
/** Trees and rocks the robots may clear for a block; each costs a robot's flight. */
export const MOST_TREES = 4;
/** Reaches of the worms, for one the map shows under fog without its name. */
const WORM_REACH: Record<string, number> = { 'small-worm-turret': 25, 'medium-worm-turret': 30, 'big-worm-turret': 38, 'behemoth-worm-turret': 48 };
const WEIGHT: Record<string, number> = { 'big-worm-turret': 2, 'behemoth-worm-turret': 4 };

export type Enemy = Pos & { name?: string; worm: boolean; range?: number };
export type Thing = { name: string; x: number; y: number };
export type Kind = { name: string; /** Half the side of the square it feeds. */ supply: number; wire: number };
export type StandPole = Pos & { wire: number };
export type Square = Pos & { half: number };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const nearest = <T extends Pos>(p: Pos, l: T[]): T | undefined => l.reduce<T | undefined>((a, b) => (!a || dist(p, b) < dist(p, a) ? b : a), undefined);
export const reachOf = (w: Enemy): number => w.range ?? WORM_REACH[w.name ?? ''] ?? WORM_REACH['big-worm-turret']!;
export const nestAt = (aim: Pos, all: Enemy[]): Enemy[] => all.filter((e) => dist(aim, e) <= NEST_TILES);

/** Lasers for each point of a nest while nothing of laser damage or speed is researched. */
const EACH = 1.75;
/** How many lasers: a spawner or worm is one point, a big worm two, a behemoth four; 1.75 lasers for each point, fewer as research
 *  makes them stronger, by the root of it (strength: damage times speed, 1 without research): fewer lasers also mean fewer that are shot at. More than LASERS.most: too strong for one block. Every spawner keeps about 7 biters by it, and those come first. */
export const lasersFor = (nest: Enemy[], strength = 1, /** Lasers of an earlier block that stand near: half of them count. */ behind = 0): number =>
  Math.max(LASERS.least, Math.ceil((EACH * nest.reduce((n, e) => n + (e.worm ? WEIGHT[e.name ?? ''] ?? 1 : 1), 0)) / Math.sqrt(strength) - behind / 2));
/** The strength from which on one block of the most lasers is enough. */
export const strengthFor = (nest: Enemy[]): number => (lasersFor(nest) / LASERS.most) ** 2;
/** The spots in as few groups as it takes so that a rectangle over the middles of each touches none of the boxes; a spot alone is a group whatever is beside it. */
export function groupsClearOf<T extends Pos>(spots: T[], others: Box[], /** Tiles that the rectangle reaches beyond the middles, with what the pointer may miss. */ margin = 0.6): T[][] {
  if (spots.length < 2) return spots.length ? [spots] : [];
  const xs = spots.map((s) => s.x), ys = spots.map((s) => s.y), l = Math.min(...xs) - margin, r = Math.max(...xs) + margin, t = Math.min(...ys) - margin, b = Math.max(...ys) + margin;
  const hit = others.find((o) => o.left_top.x < r && o.right_bottom.x > l && o.left_top.y < b && o.right_bottom.y > t);
  if (!hit) return [spots];
  const cut = (k: 'x' | 'y', at: number) => [spots.filter((s) => s[k] < at), spots.filter((s) => s[k] >= at)] as const;
  const mid = (k: 'x' | 'y') => (hit.left_top[k] + hit.right_bottom[k]) / 2, larger = (c: readonly [T[], T[]]) => Math.max(c[0].length, c[1].length);
  let best = [cut('x', mid('x')), cut('y', mid('y'))].sort((a, c) => larger(a) - larger(c))[0]!;
  if (larger(best) === spots.length) { const k = r - l > b - t ? 'x' : 'y', list = [...spots].sort((a, c) => a[k] - c[k]), half = list.length >> 1; best = [list.slice(0, half), list.slice(half)]; }
  return [...groupsClearOf(best[0], others, margin), ...groupsClearOf(best[1], others, margin)];
}
export const leastOf = (wanted: number): number => Math.ceil(wanted * GO);

export type Block = { lasers: Thing[]; poles: Thing[]; box: Box; /** A block on its own, out of every reach: the lasers in front cannot cover a next one. */ alone?: boolean; /** The two ends of the last pole line, where the ways back begin. */ ends: [Pos, Pos] };

/** The block with its front edge at `at`, its rows going back along `back` (a step of one tile on one axis). Middle of the front row at `at`. */
export function blockAt(at: Pos, back: Pos, n: number, kind: Kind): Block {
  const rows = n > TWO_ROWS ? 3 : 2, cols = Math.ceil(n / rows), width = cols * PITCH - 1;
  const side = { x: -back.y, y: back.x }, start = -Math.floor(width / 2);
  const place = (lat: number, deep: number): Pos => ({ x: Math.floor(at.x) + side.x * (start + lat) + back.x * deep, y: Math.floor(at.y) + side.y * (start + lat) + back.y * deep });
  const lasers: Thing[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols && lasers.length < n; c++) lasers.push({ name: LASER, ...place(c * PITCH + 1, r * PITCH + 1) });
  const poles: Thing[] = [];
  let ends: [Pos, Pos];
  if (kind.supply >= 6) { // substations: one line behind the first two rows feeds three rows deep and nine tiles to each side
    const count = width <= 17 ? 1 : Math.max(2, Math.ceil(width / 12)); // one substation feeds a narrow block
    const lats = Array.from({ length: count }, (_, i) => Math.round((width * (2 * i + 1)) / (2 * count)));
    for (const lat of lats) poles.push({ name: kind.name, ...place(lat, 6) });
    if (rows === 3) for (const t of lasers.slice(2 * cols)) { t.x += back.x * 2; t.y += back.y * 2; }
    ends = [poles[0]!, poles.at(-1)!];
  } else {
    const lats: number[] = [];
    for (let c = 0; c < cols; c += 2) lats.push(Math.min(c, cols - 2) * PITCH + 2.5);
    for (const deep of [2.5, 5.5]) for (const lat of lats) poles.push({ name: kind.name, ...place(lat, deep) });
    ends = [poles[lats.length]!, poles.at(-1)!];
  }
  const all = [...lasers.map((p) => ({ p, h: 1 })), ...poles.map((p) => ({ p, h: kind.supply >= 6 ? 1 : 0.5 }))];
  const box = { left_top: { x: Math.min(...all.map((a) => a.p.x - a.h)), y: Math.min(...all.map((a) => a.p.y - a.h)) }, right_bottom: { x: Math.max(...all.map((a) => a.p.x + a.h)), y: Math.max(...all.map((a) => a.p.y + a.h)) } };
  return { lasers, poles, box, ends };
}

/** Two lasers of one block by its pattern. */
const linked = (a: Pos, b: Pos): boolean => { const [s, l] = [Math.abs(a.x - b.x), Math.abs(a.y - b.y)].sort((p, q) => p - q) as [number, number]; return s < 0.1 && [PITCH, PITCH + 2, 2 * PITCH].some((d) => Math.abs(l - d) < 0.1); };
/** The lasers of the block a point lies in, by its pattern: from the nearest one on along rows and columns, 3 tiles apart, 5 over the substations, 6 where one fell. Blocks beside it are out of step and stay. */
export function blockOf<T extends Pos>(all: T[], at: Pos): T[] {
  const first = [...all].sort((a, b) => Math.hypot(a.x - at.x, a.y - at.y) - Math.hypot(b.x - at.x, b.y - at.y))[0];
  const out = new Set<T>(first ? [first] : []);
  for (const t of out) for (const o of all) if (!out.has(o) && linked(t, o)) out.add(o);
  return [...out];
}

const inSquares = (p: Pos, half: number, squares: Square[]) => squares.some((q) => Math.abs(q.x - p.x) + half <= q.half && Math.abs(q.y - p.y) + half <= q.half);

/** The front's distance to the nearest worm (without worms: spawner), and whether the block may stand there. */
export function stands(b: Block, foes: Enemy[], squares: Square[]): { ok: boolean; front: number; /** The share of lasers with something of the nest in reach. */ shoot: number } {
  const worms = foes.filter((f) => f.worm), spawners = foes.filter((f) => !f.worm), aims = worms.length ? worms : spawners;
  const front = Math.min(...b.lasers.map((l) => Math.min(...aims.map((w) => dist(l, w)))));
  const clear = !worms.length || b.lasers.every((l) => spawners.every((s) => dist(l, s) >= SPAWNER_TILES));
  const shoot = b.lasers.filter((l) => foes.some((f) => dist(l, f) <= LASER_RANGE)).length / b.lasers.length;
  return { ok: front >= FRONT.near && front <= FRONT.far && clear && [...b.lasers, ...b.poles].every((p) => inSquares(p, 1, squares)), front, shoot };
}

/** Every place for the block that suits the nest and lies in the squares, the best first: many lasers with something in reach, the short way home. */
export function places(nest: Enemy[], all: Enemy[], home: Pos, squares: Square[], n: number, kind: Kind): (Block & { front: number })[] {
  const mid = { x: nest.reduce((s, e) => s + e.x, 0) / nest.length, y: nest.reduce((s, e) => s + e.y, 0) / nest.length };
  const out: { b: Block; front: number; score: number }[] = [];
  for (const back of [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }]) {
    // Between the nest and home: at its flank the robots fly past every worm. Both axes when home lies about diagonally.
    if ((home.x - mid.x) * back.x + (home.y - mid.y) * back.y < dist(home, mid) * 0.6) continue;
    for (let lat = -24; lat <= 24; lat += 2) for (let deep = 0; deep <= 72; deep++) {
      const b = blockAt({ x: mid.x + back.x * deep + (back.y ? lat : 0), y: mid.y + back.y * deep + (back.x ? lat : 0) }, back, n, kind);
      const s = stands(b, all, squares);
      if (s.ok) out.push({ b, front: s.front, score: 2 * s.shoot - Math.min(dist(b.ends[0], home), dist(b.ends[1], home)) / 8 - Math.abs(s.front - 18) / 4 });
    }
  }
  return out.sort((a, b) => b.score - a.score).map(({ b, front }) => ({ ...b, front }));
}

type Free = (list: Thing[]) => Promise<boolean[]>;
export type Ways = { poles: Thing[]; joins: Pos[] } | { why: string };

/** Two lines of poles from the block's ends to standing poles of the network, to two different ones when there are two. */
export async function waysBack(b: Block, standing: StandPole[], kind: Kind, free: Free): Promise<Ways> {
  const taken = [...b.lasers, ...b.poles], poles: Thing[] = [], joins: Pos[] = [], big = kind.supply >= 6;
  const wire = kind.wire - SLACK;
  // bridgeGap thinks in middles of tiles; a substation is 2 x 2 and stands on the corner.
  const put = (p: Pos): Thing => ({ name: kind.name, x: big ? Math.floor(p.x) : p.x, y: big ? Math.floor(p.y) : p.y });
  for (const end of b.ends) {
    const targets = [...standing].sort((p, q) => dist(p, end) - dist(q, end)), fresh = targets.filter((t) => !joins.some((j) => dist(j, t) < 0.1));
    let done = false;
    for (const t of [...fresh.slice(0, 4), ...targets.slice(0, 1)]) {
      const last = Math.min(wire, t.wire - SLACK);
      if (dist(end, t) <= last) { joins.push(t); done = true; break; }
      if (Math.ceil((dist(end, t) - last) / wire) > MOST_LINE) continue;
      const chain = await bridgeGap(end, t, wire - (big ? 1 : 0), async (tiles) => {
        const list = tiles.map(put), ok = await free(list);
        return list.map((p, i) => ok[i]! && [...taken, ...poles].every((q) => Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y)) >= (big ? 2 : q.name === LASER ? 1.5 : 1)));
      }, [wire - (big ? 1 : 0), last - (big ? 1 : 0)]);
      if (!chain || chain.length > MOST_LINE) continue;
      poles.push(...chain.map(put));
      joins.push(t);
      done = true;
      break;
    }
    if (!done) {
      const t = targets[0];
      return { why: t ? `the pole line does not join the network: from the block's pole at ${end.x}, ${end.y} to the nearest pole with power at ${t.x}, ${t.y} are ${Math.round(dist(end, t))} tiles, one wire reaches ${Math.min(kind.wire, t.wire)}, and at most ${MOST_LINE} poles on free ground do not close it`
        : 'no pole of the network of the roboport is on the map near' };
    }
  }
  return { poles, joins };
}

/** Whether every pole of the plan hangs on the network by wires that reach (the smaller of the two), and still does when any one of them is lost. */
export function joined(poles: Pos[], standing: StandPole[], wire: number): { all: boolean; single?: Pos } {
  const lit = (left: Pos[]) => {
    const on = new Set<Pos>(left.filter((p) => standing.some((s) => dist(p, s) <= Math.min(wire, s.wire))));
    for (let grew = true; grew;) { grew = false; for (const p of left) if (!on.has(p) && [...on].some((q) => dist(p, q) <= wire)) { on.add(p); grew = true; } }
    return on.size === left.length;
  };
  return { all: lit(poles), ...(() => { const single = poles.find((p) => !lit(poles.filter((q) => q !== p))); return single ? { single } : {}; })() };
}

/** Rings of places for a roboport: out of every worm's reach, 35 to 50 tiles from the nearest worm, the way home first. */
export function portSpots(nest: Enemy[], all: Enemy[], home: Pos): Pos[] {
  const worms = nest.some((e) => e.worm) ? nest.filter((e) => e.worm) : nest, near = nearest(home, worms)!, out: Pos[] = [];
  const to = Math.atan2(home.y - near.y, home.x - near.x);
  for (const turn of [0, 0.3, -0.3, 0.6, -0.6, 0.9, -0.9, 1.2, -1.2]) for (let r = 36; r <= 50; r += 2) {
    const p = { x: Math.round(near.x + Math.cos(to + turn) * r), y: Math.round(near.y + Math.sin(to + turn) * r) };
    if (all.every((e) => dist(p, e) >= (e.worm ? Math.max(35, reachOf(e) + 4) : 35)) && worms.some((w) => dist(p, w) <= 50)) out.push(p);
  }
  return out;
}

// ---------- creep: block by block towards the nest ----------
/** Tiles the front goes on with each step; lasers of a step; so many charged lasers cover each new one, from so near that they shoot well past it. A step
 *  comes this near to a worm at the most, nearer than a strike: what stands behind it shoots too. */
export const CREEP = { ahead: [10, 9, 8], least: 4, most: 12, cover: 4, coverTiles: 16, worm: 12 } as const;
/** Of the lasers a step takes so many more lie in the store: they replace what falls. */
export const SPARE_LASERS = 0.5;
/** The first block of a creep stands this far beyond the reach of every worm. */
const BEYOND = { near: 2, far: 14 } as const;
const MOST_STEPS = 12;
/** Lasers of a step for a nest that asks for so many in one block. */
export const stepLasers = (full: number): number => Math.min(CREEP.most, Math.max(CREEP.least, Math.ceil(full / 3)));
/** Enough lasers have it in reach to kill it. */
export const shotAt = (lasers: Pos[], e: Pos): boolean => lasers.length > 0 && lasers.filter((l) => dist(l, e) <= LASER_RANGE).length >= Math.min(CREEP.cover, lasers.length);
const AXES = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }];
type Placed = Block & { front: number };
const frontOf = (b: Block, aims: Enemy[]): number => Math.min(...b.lasers.map((l) => Math.min(...aims.map((w) => dist(l, w)))));
const aimsOf = (nest: Enemy[]): Enemy[] => (nest.some((e) => e.worm) ? nest.filter((e) => e.worm) : nest);
const centreOf = (l: Pos[]): Pos => ({ x: l.reduce((s, e) => s + e.x, 0) / l.length, y: l.reduce((s, e) => s + e.y, 0) / l.length });

/** Those of the charged lasers from which the creep goes on: near enough to the nest that no first block is needed. */
export const creepFront = <T extends Pos>(charged: T[], nest: Enemy[], all: Enemy[]): T[] => {
  const far = Math.max(LASER_RANGE, ...all.filter((e) => e.worm).map(reachOf)) + BEYOND.far;
  return charged.filter((l) => nest.some((e) => dist(l, e) <= far));
};

/** Places for a block out of every worm's reach, the nearest to the nest first: its biters come to it, its worms cannot. */
export function outside(nest: Enemy[], all: Enemy[], home: Pos, squares: Square[], n: number, kind: Kind): Placed[] {
  const worms = all.filter((e) => e.worm);
  if (!worms.length) return places(nest, all, home, squares, n, kind);
  const mid = centreOf(nest), out: { b: Block; score: number }[] = [];
  for (const back of AXES) {
    if ((home.x - mid.x) * back.x + (home.y - mid.y) * back.y < dist(home, mid) * 0.6) continue;
    for (let lat = -24; lat <= 24; lat += 2) for (let deep = LASER_RANGE; deep <= 110; deep++) {
      const b = blockAt({ x: mid.x + back.x * deep + (back.y ? lat : 0), y: mid.y + back.y * deep + (back.x ? lat : 0) }, back, n, kind), parts = [...b.lasers, ...b.poles];
      if (!parts.every((p) => inSquares(p, 1, squares))) continue;
      const beyond = Math.min(...parts.map((p) => Math.min(...worms.map((w) => dist(p, w) - reachOf(w)))));
      if (beyond < BEYOND.near || beyond > BEYOND.far || nest.some((e) => !e.worm && b.lasers.some((l) => dist(l, e) < LASER_RANGE))) continue;
      out.push({ b, score: beyond + Math.min(dist(b.ends[0], home), dist(b.ends[1], home)) / 8 });
    }
  }
  return out.sort((a, b) => a.score - b.score).map(({ b }) => ({ ...b, front: frontOf(b, aimsOf(nest)) }));
}

/** Living worms that shoot at these lasers and are not reached by them. The block is bait then: it keeps them busy, and shoots the biters that run at it. */
export const outranged = (lasers: Pos[], all: Enemy[]): Enemy[] => all.filter((e) => e.worm && lasers.some((l) => dist(l, e) <= reachOf(e)) && !shotAt(lasers, e));

/** Places for the next block: its front 8 to 10 tiles ahead of the charged lasers, towards the nearest of the nest, each of its lasers covered by them. */
export function ahead(nest: Enemy[], all: Enemy[], charged: Pos[], squares: Square[], n: number, kind: Kind): Placed[] {
  if (!charged.length || !nest.length) return [];
  const [to, from] = nest.map((e) => [e, nearest(e, charged)!] as const).reduce((a, b) => (dist(b[0], b[1]) < dist(a[0], a[1]) ? b : a)), far = dist(to, from);
  const least = Math.min(CREEP.cover, charged.length), out: { b: Block; score: number }[] = [];
  for (const back of AXES) {
    if ((from.x - to.x) * back.x + (from.y - to.y) * back.y < far * 0.6) continue;
    for (const step of CREEP.ahead) for (let lat = -10; lat <= 10; lat++) {
      const b = blockAt({ x: from.x - back.x * (step + 1) + (back.y ? lat : 0), y: from.y - back.y * (step + 1) + (back.x ? lat : 0) }, back, n, kind);
      if (![...b.lasers, ...b.poles].every((p) => inSquares(p, 1, squares) && charged.every((c) => Math.max(Math.abs(c.x - p.x), Math.abs(c.y - p.y)) >= 2))) continue;
      if (!b.lasers.every((l) => charged.filter((c) => dist(c, l) <= CREEP.coverTiles).length >= least && all.every((e) => dist(l, e) >= (e.worm ? CREEP.worm : SPAWNER_TILES)))) continue;
      // In step with the block behind it take_back would take both.
      out.push({ b, score: dist(centreOf(b.lasers.slice(0, Math.ceil(n / 2))), to) + (b.lasers.some((l) => charged.some((c) => linked(l, c))) ? 3 : 0) });
    }
  }
  return out.sort((a, b) => a.score - b.score).map(({ b }) => ({ ...b, front: frontOf(b, aimsOf(nest)) }));
}

/** Under the fire of worms the block that reaches the nearest of them stands with its front 16 to 20 tiles from it; before that, one still out of its own reach
 *  is better than one that reaches with a corner. */
const answers = (b: Block, worms: Enemy[]): number => {
  const d = Math.min(...worms.map((w) => dist(w, nearest(w, b.lasers)!)));
  return d < FRONT.near ? 3 : d <= FRONT.far ? 0 : d > LASER_RANGE ? 1 : 2;
};
/** So many tiles at least a block on its own stands nearer to the nest than the lasers in front, or it is no step forward. */
const ONWARD = CREEP.ahead.at(-1)!;
/** Places for a block where the front cannot cover one (a few lasers ahead, the rest far behind): out of every worm's reach like a first block, a step
 *  nearer to the nest than the front. No block covers it, so it has all the lasers one block takes for the nest, never fewer than a guard. */
export function onward(nest: Enemy[], all: Enemy[], front: Pos[], home: Pos, squares: Square[], full: number, kind: Kind): Placed[] {
  const near = (l: Pos[]) => Math.min(...l.map((p) => Math.min(...nest.map((e) => dist(p, e))))), best = near(front) - ONWARD;
  return outside(nest, all, home, squares, Math.max(GUARD.least, Math.min(LASERS.most, full)), kind).filter((b) => near(b.lasers) <= best).map((b) => ({ ...b, alone: true }));
}

/** The places for the next block of a creep, the best first: a step ahead of the front (where none stands, a block on its own), or the first block. */
export const creepPlaces = (o: { nest: Enemy[]; all: Enemy[]; /** creepFront of the charged lasers. */ front: Pos[]; home: Pos; squares: Square[]; /** Lasers of one block for the whole nest. */ full: number; kind: Kind }): Placed[] =>
  (o.front.length >= CREEP.cover ? [...((l, w = outranged(o.front, o.all)) => (w.length ? l.map((b) => ({ b, k: answers(b, w) })).sort((x, y) => x.k - y.k).map(({ b }) => b) : l))(ahead(o.nest, o.all, o.front, o.squares, stepLasers(o.full), o.kind)),
      ...onward(o.nest, o.all, o.front, o.home, o.squares, o.full, o.kind)]
    : (o.full > LASERS.most ? outside : places)(o.nest, o.all, o.home, o.squares, Math.min(LASERS.most, o.full), o.kind));

/** idle: it reaches no worm, or, when none lives, nothing. bait: worms it does not reach shoot at it, after what it kills is dead. */
export type WayBlock = Placed & { idle: boolean; bait: boolean };
/** How many blocks from the next one on the store must carry before the next is drawn: up to the first that is not idle, and one more where the
 *  next is bait. 0: the next would be bait with none after it in these squares that reaches anything. */
export function wave(blocks: WayBlock[]): number {
  const hits = blocks.findIndex((b) => !b.idle), first = blocks[0];
  if (!first) return 0;
  if (hits < 0) return first.bait ? 0 : 1;
  return Math.min(blocks.length, hits === 0 && first.bait ? 2 : hits + 1);
}

/** The whole way as the map lets it be planned: block after block until nothing of the nest is left or the squares end (left: what stands beyond). What
 *  a block reaches counts as dead for the next. The ground is not asked. */
export function creepWay(o: { nest: Enemy[]; all: Enemy[]; charged: Pos[]; home: Pos; squares: Square[]; full: number; kind: Kind; /** A block it accepts. */ clear?: (b: Block) => boolean }): { blocks: WayBlock[]; left: Enemy[] } {
  const charged = [...o.charged], blocks: WayBlock[] = [], alive = (l: Enemy[]) => l.filter((e) => !shotAt(charged, e));
  let left = alive(o.nest), all = alive(o.all);
  while (left.length && blocks.length < MOST_STEPS) {
    const b = creepPlaces({ ...o, nest: left, all, front: creepFront(charged, left, all) }).find(o.clear ?? (() => true));
    if (!b) break;
    const worms = all.filter((e) => e.worm), idle = !(worms.length ? worms : all).some((e) => shotAt(b.lasers, e));
    charged.push(...b.lasers);
    [left, all] = [alive(left), alive(all)];
    blocks.push({ ...b, idle, bait: outranged(b.lasers, all).length > 0 });
  }
  return { blocks, left };
}

/** So much nearer to the nest than the best one that stands a new roboport has to be. */
export const PORT_GAIN = 15;
export const nearerPorts = (spots: Pos[], ports: Pos[], nest: Pos[]): Pos[] => {
  const off = (p: Pos) => Math.min(...nest.map((e) => dist(p, e))), best = Math.min(...ports.map(off));
  return spots.filter((p) => off(p) <= best - PORT_GAIN);
};

/** Places for the next roboport where the square ends: behind the front, in the square so that robots build it, out of the reach of what lives. */
export function nextPorts(front: Pos[], all: Enemy[], home: Pos, squares: Square[]): Pos[] {
  const mid = centreOf(front), to = Math.atan2(home.y - mid.y, home.x - mid.x), out: Pos[] = [];
  for (let r = 6; r <= 46; r += 4) for (const turn of [0, 0.4, -0.4, 0.8, -0.8]) {
    const p = { x: Math.round(mid.x + Math.cos(to + turn) * r), y: Math.round(mid.y + Math.sin(to + turn) * r) };
    if (inSquares(p, 2, squares) && all.every((e) => dist(p, e) >= (e.worm ? reachOf(e) + 4 : 35))) out.push(p);
  }
  return out;
}

export type Have = { lasers: number; poles: number; packs: number; robots: number; /** Watts the network can still give. */ watts: number; /** Watts of one laser that fires. */ each: number; /** When the sun brings so many watts more; null: it does not. */ sun?: (short: number) => Sun | null };
export type Sun = { minutes: number; /** Of the panels at full strength. */ watts: number };
/** What the store has to hold. */
export type Stock = { lasers: number; poles: number; packs: number };
/** What is missing for so many lasers and poles, each with the next step; empty: go. What has to be carried there is one line: when any of it falls short of
 *  the least, it names for all of it what is needed, there and missing, and what the whole job takes. */
export function lacking(n: number, poles: number, kind: string, trees: number, have: Have, where: { chest: string }, job: { /** The least to go. */ least?: Partial<Stock>; whole?: Partial<Stock>; /** Parts robots carry besides. */ besides?: number; /** Parts of the largest stage, when n and poles hold more than one. */ stage?: number } = {}): string[] {
  const out: string[] = [], stage = job.stage ?? Math.max(n + (job.besides ?? 0), poles + trees), need = robotsFor(stage), mw = (w: number) => Math.round(w / 1e5) / 10;
  const least: Stock = { lasers: n, poles: SPARE_POLES * poles, packs: n, ...job.least }, names = { lasers: LASER, poles: kind, packs: 'repair-pack' };
  // least.packs 0: a creep, its bait is replaced and not mended, so no pack is asked for or listed.
  const keys = (['lasers', 'poles', 'packs'] as const).filter((k) => k !== 'packs' || least.packs > 0), there = (k: typeof keys[number]) => Math.max(0, have[k]);
  if (keys.some((k) => have[k] < least[k])) out.push(`bring in one trip into ${where.chest}: ${keys.map((k) => `${names[k]} needed ${least[k]}, there ${there(k)}, missing ${Math.max(0, least[k] - there(k))} (whole nest ${Math.max(least[k], job.whole?.[k] ?? 0)})`).join('; ')}`);
  if (have.robots < need) out.push(`${need - have.robots} idle construction robots (${have.robots} of ${need}: half of the ${stage} parts of one stage, at least 10; more are not needed, fewer only take longer): insert_into the roboport more, or wait until they have charged`);
  const later = have.watts < n * have.each ? have.sun?.(n * have.each - have.watts) : null;
  if (have.watts < n * have.each) out.push(`${mw(n * have.each - Math.max(0, have.watts))} MW power (the network can feed ${mw(Math.max(0, have.watts))} MW of them, ${n} lasers draw ${mw(n * have.each)} MW while they fire): ${later ? `wait about ${later.minutes} minutes, the sun then brings ${mw(later.watts)} MW` : 'add generators first'}`);
  return out;
}
/** What the window of a pole says of its network: watts, and joules in the accumulators. */
export type Power = { satisfaction: number; /** Of steam, nuclear and all else that runs day and night. */ steady: number; /** What the panels give now. */ solar: number; demand: number; stored: number; /** The surface's clock; absent: no panel counts. */ day?: Day; /** Peak watts of the force's panels, read only when they give nothing. */ peak?: number };
/** daytime 0 is noon; full sun from dawn over 0 to dusk, none from evening to morning, linear between. */
export type Day = { daytime: number; dusk: number; evening: number; morning: number; dawn: number; ticks_per_day: number };
/** So long the panels have to give what is counted of them: a block fires for seconds, a creep step takes one or two minutes. */
export const SOLAR_SECONDS = 120;
const sunAt = (d: Day, t: number): number => {
  const x = t % 1;
  return x <= d.dusk || x >= d.dawn ? 1 : x < d.evening ? (d.evening - x) / (d.evening - d.dusk) : x <= d.morning ? 0 : (x - d.morning) / (d.dawn - d.morning);
};
/** The least strength of the sun, 0 to 1, in the seconds from this time of day. A night that falls inside gives 0, however short it is. */
export function leastSun(d: Day, at = d.daytime, seconds = SOLAR_SECONDS): number {
  const span = (seconds * 60) / d.ticks_per_day, toNight = (d.evening - (at % 1) + 1) % 1;
  return toNight <= span ? 0 : Math.min(sunAt(d, at), sunAt(d, at + span));
}
/** The least the panels give in the next SOLAR_SECONDS. */
export const lowestSolar = (p: Power): number => {
  const now = p.day ? sunAt(p.day, p.day.daytime) : 0;
  return now > 0 ? (p.solar * leastSun(p.day!)) / now : 0;
};
/** When the panels give so many watts more than lowestSolar counts now, for SOLAR_SECONDS on end. Null: not within a day, or the panels are unknown. */
export function sunAfter(p: Power, short: number): Sun | null {
  const d = p.day;
  if (!d) return null;
  const now = sunAt(d, d.daytime), full = now > 0 && p.solar > 0 ? p.solar / now : (p.peak ?? 0), need = lowestSolar(p) + short;
  if (full < need) return null;
  for (let s = 1; s <= d.ticks_per_day / 60; s++) if (full * leastSun(d, d.daytime + (s * 60) / d.ticks_per_day) >= need) return { minutes: Math.ceil(s / 60), watts: full };
  return null;
}
/** Watts the network can give on top of its demand: of the panels the least of the next SOLAR_SECONDS, of the accumulators what is in them. */
export const lastingWatts = (p: Power, seconds: number): number => p.steady + lowestSolar(p) + p.stored / seconds - p.demand;
/** So long a block has to get its full draw in one go, and so much of it over the whole strike: lasers fire for seconds, not without pause. */
export const BURST_SECONDS = 30, LASTING_SHARE = 0.5;
/** The full draw of lasers the network can feed in a strike of so many seconds: the whole of it for BURST_SECONDS, LASTING_SHARE of it over all. */
export const fireWatts = (p: Power, seconds: number): number => Math.min(lastingWatts(p, BURST_SECONDS), lastingWatts(p, seconds) / LASTING_SHARE);
/** When the sun brings enough that fireWatts is so many watts higher (sunAfter). The accumulators count only while nothing drains them until then. */
export function sunFor(p: Power, seconds: number, short: number): Sun | null {
  const want = fireWatts(p, seconds) + short, then = { ...p, stored: p.steady >= p.demand ? p.stored : 0 };
  return sunAfter(p, Math.max(want - lastingWatts(then, BURST_SECONDS), want * LASTING_SHARE - lastingWatts(then, seconds)));
}
/** More than this share of the chunks in reach out of sight: the place is not known well enough for a strike. */
export const MOST_DIM = 1 / 4;
/** The chunks (as chunk coordinates) from which a worm that shoots so far may hit something in the box. */
export function dimChunks(b: Box, reach: number): Pos[] {
  const out: Pos[] = [], lt = b.left_top, rb = b.right_bottom, off = (c: number, a: number, z: number) => Math.max(a - (c + 1) * 32, c * 32 - z, 0);
  for (let y = Math.floor((lt.y - reach) / 32); y * 32 < rb.y + reach; y++) for (let x = Math.floor((lt.x - reach) / 32); x * 32 < rb.x + reach; x++)
    if (Math.hypot(off(x, lt.x, rb.x), off(y, lt.y, rb.y)) < reach) out.push({ x, y });
  return out;
}
/** The most lasers these stocks carry, at most the wanted number. */
export const carried = (wanted: number, poles: number, trees: number, have: Have): number =>
  Math.min(wanted, have.lasers, have.packs, have.robots * 2, Math.floor(have.watts / have.each));
