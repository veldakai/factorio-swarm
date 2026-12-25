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
export const ROBOTS_PER_PART = 1.2;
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

export type Block = { lasers: Thing[]; poles: Thing[]; box: Box; /** The two ends of the last pole line, where the ways back begin. */ ends: [Pos, Pos] };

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
    const lats = Array.from({ length: Math.max(2, Math.ceil(width / 12)) }, (_, i, l = Math.max(2, Math.ceil(width / 12))) => Math.round((width * (2 * i + 1)) / (2 * l)));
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

/** The lasers of the block a point lies in, by its pattern: from the nearest one on along rows and columns, 3 tiles apart, 5 over the substations, 6 where one fell. Blocks beside it are out of step and stay. */
export function blockOf<T extends Pos>(all: T[], at: Pos): T[] {
  const linked = (a: Pos, b: Pos) => { const [s, l] = [Math.abs(a.x - b.x), Math.abs(a.y - b.y)].sort((p, q) => p - q) as [number, number]; return s < 0.1 && [PITCH, PITCH + 2, 2 * PITCH].some((d) => Math.abs(l - d) < 0.1); };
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

export type Have = { lasers: number; poles: number; packs: number; robots: number; /** Watts the network can still give. */ watts: number; /** Watts of one laser that fires. */ each: number };
/** What the store has to hold. */
export type Stock = { lasers: number; poles: number; packs: number };
/** What is missing for so many lasers and poles, each with the next step; empty: go. What has to be carried there is one line: when any of it falls short of
 *  the least, it names all that the whole job takes, so that one trip brings it. */
export function lacking(n: number, poles: number, kind: string, trees: number, have: Have, where: { chest: string }, job: { /** The least to go. */ least?: Partial<Stock>; whole?: Partial<Stock> } = {}): string[] {
  const out: string[] = [], need = Math.ceil((n + poles + trees) * ROBOTS_PER_PART), mw = (w: number) => Math.round(w / 1e5) / 10;
  const least: Stock = { lasers: n, poles: SPARE_POLES * poles, packs: n, ...job.least }, names = { lasers: LASER, poles: kind, packs: 'repair-pack' };
  const keys = ['lasers', 'poles', 'packs'] as const, all = (k: typeof keys[number]) => Math.max(least[k], job.whole?.[k] ?? 0);
  if (keys.some((k) => have[k] < least[k])) out.push(`bring in one trip into ${where.chest}: ${keys.filter((k) => have[k] < all(k)).map((k) => `${all(k) - Math.max(0, have[k])} ${names[k]} (${Math.max(0, have[k])} of ${all(k)})`).join(', ')}`);
  if (have.robots < need) out.push(`${need - have.robots} idle construction robots (${have.robots} of ${need}, ${ROBOTS_PER_PART} for each of ${n + poles + trees} parts): insert_into the roboport more, or wait until they have charged`);
  if (have.watts < n * have.each) out.push(`${mw(n * have.each - Math.max(0, have.watts))} MW power (${mw(Math.max(0, have.watts))} MW to spare, ${n} lasers draw ${mw(n * have.each)} MW while they fire): add generators first`);
  return out;
}
/** What the window of a pole says of its network: watts, and joules in the accumulators. */
export type Power = { satisfaction: number; /** Of steam, nuclear and all else that runs day and night. */ steady: number; /** What the panels give now. */ solar: number; demand: number; stored: number };
/** Watts the network can give on top of its demand for so many seconds, whatever the hour: nothing of the panels, of the accumulators only what is in them. */
export const lastingWatts = (p: Power, seconds: number): number => p.steady + p.stored / seconds - p.demand;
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
  Math.min(wanted, have.lasers, have.packs, Math.floor(have.robots / ROBOTS_PER_PART) - poles - trees, Math.floor(have.watts / have.each));
