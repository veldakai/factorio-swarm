// kill_demolisher, the pure part: how many gun turrets and rounds a demolisher takes with this research, where the block of turrets goes,
// where the body stands for each handful of them, and when the fight is lost. Measured on lab servers, 2.1.28 (docs/vulcanus.md).
import { inAreas, type Areas } from '../demolishers.ts';
import type { Pos } from '../senses.ts';
import { landAt, L_BLOCKED, L_GUARDED, L_LAVA, L_NATURE, L_OUTSIDE, L_THING, L_UNKNOWN, type Land } from './base-plan.ts';

export const TURRET = 'gun-turret', ROUNDS = 'piercing-rounds-magazine';
export const SMALL = 'small-demolisher';
const CHUNK = 32;

/** From the prototypes and the bonuses the technology and turret windows show. */
export type Power = {
  /** Damage of one round, rounds in a magazine, ticks between two shots of a turret. */ damage: number; magazine: number; cooldown: number;
  /** Added by research: to bullets, to the gun turret, to its shooting speed (0.8 is 80 %). */ bullets: number; turret: number; speed: number;
  /** By name: health, healing a second, share of a bullet's damage its armour takes. */ foes: Record<string, { health: number; heals: number; resists: number }>;
};
/** At full fire, beside its healing, the health has to go in this time. 80 turrets at damage 5 and speed 4 (233 damage a second each) do just
 *  that: they killed 13 of 13 small ones; 64 with 10 magazines killed 5 of 5; 64 at speed 3 (194 each) one of three. */
const KILL_SECONDS = 1.85;
/** So many more are asked for: turrets fall from the first second. With fewer than the least it does not begin. */
const SPARE = 1.25;
/** Longest fight measured with enough turrets, less the time the first ones need to fire; and never fewer magazines than were tried. */
const FIRE_SECONDS = 4.4, LEAST_ROUNDS = 8;
/** More than these do not all reach it from beside the border (range 18). */
export const MOST_TURRETS = 120;

export type Need = { /** Damage a second of one turret on it. */ each: number; least: number; turrets: number; /** Magazines in each. */ rounds: number; magazines: number };
export function reckon(p: Power, kind = SMALL): Need {
  const f = p.foes[kind]!, shots = 60 / p.cooldown * (1 + p.speed);
  const each = p.damage * (1 + p.bullets) * (1 + p.turret) * (1 - f.resists) * shots;
  const least = Math.ceil((f.health / KILL_SECONDS + f.heals) / each - 0.05), turrets = Math.ceil(least * SPARE);
  const rounds = Math.max(LEAST_ROUNDS, Math.ceil(shots / p.magazine * FIRE_SECONDS));
  return { each: Math.round(each), least, turrets, rounds, magazines: turrets * rounds };
}
/** Why it is not fought whatever is in the bag; undefined when it may be. */
export function refusal(kind: string | undefined, need: Need): string | undefined {
  if (kind && kind !== SMALL) return `it is a ${kind}: in the lab 100 and 160 gun turrets with 12 piercing magazines each were all lost against a medium one, a big one was never fought. Take another area, whose demolisher is small`;
  if (need.least > MOST_TURRETS) return `with the present research it takes ${need.least} gun turrets and only about ${MOST_TURRETS} reach it at a time: research physical-projectile-damage and weapon-shooting-speed first`;
  return undefined;
}

// ---------- the place ----------

/** The bait lies this deep in the area, the first turret's middle this far outside it. */
const BAIT_DEEP = 3, FIRST_ROW = 2;
/** A turret farther from the bait than this does not reach a demolisher that is at it (range 18, a head of 3 tiles, and it comes on). */
const FAR = 25, REACHES = 20;
/** Another demolisher's area is at least this far from the bait: turrets shoot what passes within 18 tiles, and that one then comes too. */
const OTHERS = 42;
/** Where the body waits: this far from the bait. It shoots 64 tiles once it is hit, at the nearest first: 45 to 85 tiles off, a body stayed whole in 35 of 36 fights against small ones. */
export const STAY_FROM = 48, STAY_TO = 62;
/** Where it runs to when the fight is lost. */
const AWAY = 95;
const ALONG = 4;
/** A bait in another chunk is at most this far from the block's own. */
const BAIT_FAR = 34;

export type Block = { /** On the border. */ at: Pos; /** From the area outwards. */ out: Pos; bait: Pos; /** Middles of the turrets, the nearest to the bait first; those that stand already among them. */ spots: Pos[]; standing: Pos[];
  /** The body waits here, and runs there. */ stay: Pos; away: Pos; /** Distance of the farthest turret from the bait. */ far: number };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const SHUT = L_LAVA | L_BLOCKED | L_THING | L_NATURE | L_UNKNOWN | L_OUTSIDE;
const inFree = (l: Land, x: number, y: number) => landAt(l, x, y) === 0 && l.ore[(y - l.y) * l.w + x - l.x] === 0;
/** The four tiles of a turret by its middle. */
const tilesOf = (c: Pos): Pos[] => [{ x: c.x - 1, y: c.y - 1 }, { x: c.x, y: c.y - 1 }, { x: c.x - 1, y: c.y }, { x: c.x, y: c.y }];
const key = (p: Pos) => `${p.x},${p.y}`;

/** Which area a place lies in; -1 for none. */
export const areaAt = (a: Areas, p: Pos): number => { const x = Math.floor(p.x / CHUNK), y = Math.floor(p.y / CHUNK); return a.list.findIndex((l) => l.some(([i, j]) => i === x && j === y)); };
const only = (list: Areas['list']): Areas => ({ list, chunks: new Set(list.flat().map(([x, y]) => `${x},${y}`)), dark: new Set() });

/** The middle of the charted free chunk beside area `mine` that is nearest to a place. */
export function borderNear(a: Areas, mine: number, p: Pos): Pos | undefined {
  let best: Pos | undefined;
  for (const [x, y] of a.list[mine]!) for (const [i, j] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
    const n = `${x + i},${y + j}`, c = { x: (x + i + 0.5) * CHUNK, y: (y + j + 0.5) * CHUNK };
    if (!a.chunks.has(n) && !a.dark.has(n) && (!best || dist(c, p) < dist(best, p))) best = c;
  }
  return best;
}

/** The spots round one point of the border: first in rows, then whatever still fits between rocks and cliffs. */
function spotsAt(l: Land, at: Pos, out: Pos, bait: Pos, want: number, standing: Pos[]): Pos[] {
  const spots = [...standing], used = new Set(standing.flatMap(tilesOf).map(key));
  const world = (o: number, k: number): Pos => ({ x: at.x + out.x * o + (out.x ? 0 : k), y: at.y + out.y * o + (out.y ? 0 : k) });
  for (const step of [2, 1]) {
    const list: Pos[] = [];
    for (let o = FIRST_ROW; o <= FAR; o += step) for (let k = -FAR + (FAR % 2); k <= FAR; k += step) { const p = world(o, k); if (dist(p, bait) <= FAR) list.push(p); }
    for (const p of list.sort((a, b) => dist(a, bait) - dist(b, bait))) {
      if (spots.length >= want) break;
      const tiles = tilesOf(p);
      if (tiles.some((t) => used.has(key(t)) || !inFree(l, t.x, t.y))) continue;
      spots.push(p);
      for (const t of tiles) used.add(key(t));
    }
  }
  return spots;
}

/** Where the body can go from the block over open land outside every area: the tiles it reaches, with the length of the way. */
function reached(l: Land, from: Pos[], shut: Set<string>): Map<string, { p: Pos; way: number }> {
  const seen = new Map<string, { p: Pos; way: number }>(), queue: { p: Pos; way: number }[] = [];
  const add = (p: Pos, way: number) => { const k = key(p); if (seen.has(k) || shut.has(k) || landAt(l, p.x, p.y) & (SHUT | L_GUARDED)) return; const e = { p, way }; seen.set(k, e); queue.push(e); };
  for (const p of from) add(p, 0);
  for (let i = 0; i < queue.length; i++) { const { p, way } = queue[i]!; add({ x: p.x + 1, y: p.y }, way + 1); add({ x: p.x - 1, y: p.y }, way + 1); add({ x: p.x, y: p.y + 1 }, way + 1); add({ x: p.x, y: p.y - 1 }, way + 1); }
  return seen;
}

/** Whether some of the land outside that has to be free of other areas is not charted: an area there would not show. */
function dark(l: Land, at: Pos, out: Pos): boolean {
  for (let o = 8; o <= OTHERS; o += 17) for (let k = -OTHERS; k <= OTHERS; k += 14) if (landAt(l, at.x + out.x * o + (out.x ? 0 : k), at.y + out.y * o + (out.y ? 0 : k)) & L_UNKNOWN) return true;
  return false;
}

/** The place beside the border of area `mine` for so many turrets, nearest to `near`; or why there is none. */
export function findBlock(l: Land, a: Areas, mine: number, want: number, least: number, near: Pos, from: Pos): Block | { reason: string; most: number } {
  const own = a.list[mine]!, inOwn = new Set(own.map(([x, y]) => `${x},${y}`)), others = only(a.list.filter((_, i) => i !== mine));
  const turrets = (l.own ?? []).filter((t) => t.name === TURRET && !inAreas(a, t));
  const found: { score: number; at: Pos; out: Pos; bait: Pos; spots: Pos[]; standing: Pos[]; far: number }[] = [];
  let most = 0, besideOthers = 0, uncharted = 0;
  for (const [cx, cy] of own) for (const out of [{ x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }]) {
    const n = `${cx + out.x},${cy + out.y}`;
    if (inOwn.has(n) || a.chunks.has(n) || a.dark.has(n)) continue;
    for (let k = 2; k < CHUNK; k += ALONG) {
      const at = { x: cx * CHUNK + (out.x ? (out.x > 0 ? CHUNK : 0) : k), y: cy * CHUNK + (out.y ? (out.y > 0 ? CHUNK : 0) : k) };
      const b = { x: Math.floor(at.x - out.x * BAIT_DEEP), y: Math.floor(at.y - out.y * BAIT_DEEP) };
      if (landAt(l, b.x, b.y) !== L_GUARDED) continue;
      const bait = { x: b.x + 0.5, y: b.y + 0.5 };
      if (inAreas(others, at, OTHERS)) { besideOthers++; continue; }
      if (dark(l, at, out)) { uncharted++; continue; }
      const standing = turrets.filter((t) => dist(t, bait) <= FAR).map((t) => ({ x: t.x, y: t.y }));
      const spots = spotsAt(l, at, out, bait, Math.max(want, standing.length), standing);
      most = Math.max(most, spots.length);
      if (spots.length < least) continue;
      const far = Math.max(...spots.map((s) => dist(s, bait)));
      found.push({ at, out, bait, spots, standing, far, score: dist(at, near) + dist(at, from) * 0.3 + 10 * Math.max(0, far - REACHES) + 5 * (want - spots.length) - (standing.length >= 5 ? 10 * standing.length : 0) });
    }
  }
  for (const f of found.sort((p, q) => p.score - q.score)) {
    const shut = new Set(f.spots.flatMap(tilesOf).map(key));
    const ways = [...reached(l, f.spots.flatMap((s) => [{ x: s.x + 1, y: s.y }, { x: s.x - 2, y: s.y }, { x: s.x, y: s.y + 1 }, { x: s.x, y: s.y - 2 }]), shut).values()].sort((p, q) => p.way - q.way);
    const at = (lo: number, hi: number) => ways.find(({ p }) => { const d = dist(p, f.bait); return d >= lo && d <= hi && !inAreas(a, p, 8); })?.p;
    const stay = at(STAY_FROM, STAY_TO), away = at(AWAY, Infinity);
    if (!stay) continue;
    const mid = (p: Pos) => ({ x: p.x + 0.5, y: p.y + 0.5 });
    return { at: f.at, out: f.out, bait: f.bait, spots: f.spots, standing: f.standing, far: Math.round(f.far), stay: mid(stay), away: mid(away ?? stay) };
  }
  return { most, reason: found.length ? 'beside its border there is room, but no open way back from it to a safe distance'
    : `no place beside its border takes ${least} gun turrets clear of lava, cliffs, rocks, ore and what stands there (the best takes ${most})${besideOthers ? `; parts of the border lie too near to the area of another demolisher` : ''}${uncharted ? '; the land beside other parts is not charted' : ''}. Mine the rocks beside the border, or chart more of it` };
}

/** Where baits go: the demolisher looks into one chunk of its area after another, by chance, so buildings in several chunks draw it
 *  sooner (lab, mean until it sets out: 10 chunks 40 s, 4 chunks 100 s, 1 chunk 185 s with one chest, 230 s with ten). Each on the free tile of its chunk that is nearest to
 *  the block's own bait, so that it sees the next one from each (32 tiles) and ends before the turrets. The farthest first, the block's own last. */
export function baitTiles(l: Land, a: Areas, mine: number, bait: Pos): Pos[] {
  const own = new Set(a.list[mine]!.map(([x, y]) => `${x},${y}`)), cx = Math.floor(bait.x / CHUNK), cy = Math.floor(bait.y / CHUNK), out: Pos[] = [];
  for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) {
    if ((x === cx && y === cy) || !own.has(`${x},${y}`)) continue;
    let best: Pos | undefined;
    for (let i = x * CHUNK + 1; i < (x + 1) * CHUNK - 1; i++) for (let j = y * CHUNK + 1; j < (y + 1) * CHUNK - 1; j++) {
      const p = { x: i + 0.5, y: j + 0.5 };
      if (landAt(l, i, j) === L_GUARDED && dist(p, bait) <= BAIT_FAR && (!best || dist(p, bait) < dist(best, bait))) best = p;
    }
    if (best) out.push(best);
  }
  return [...out.sort((p, q) => dist(q, bait) - dist(p, bait)), bait];
}

// ---------- the hands ----------

/** How far the hands reach from the middle of the body, less a margin; a turret goes down no nearer than this. */
export const HAND = 7.8, OWN_ROOM = 1.5;
/** The screen shows 7.5 tiles up and down at the usual zoom, and the quickbar covers some of them. */
const UP_DOWN = 6;
const cheb = (a: Pos, b: Pos) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
/** The next place to stand: from where most of `todo` are in reach, the nearer one of two that are as good. solid: the turrets that stand; can: whether a way leads there. */
export function nextStand(l: Land, todo: Pos[], solid: Pos[], me: Pos, not: Pos[] = [], can: (p: Pos) => boolean = () => true): { stand: Pos; spots: Pos[] } | undefined {
  const tried = new Set<string>();
  let best: { stand: Pos; spots: Pos[]; score: number } | undefined;
  for (const t of todo) for (let dx = -8; dx <= 8; dx += 2) for (let dy = -8; dy <= 8; dy += 2) {
    const tile = { x: 2 * Math.floor((t.x + dx) / 2), y: 2 * Math.floor((t.y + dy) / 2) }, k = key(tile);
    if (tried.has(k)) continue;
    tried.add(k);
    if (landAt(l, tile.x, tile.y) & (SHUT & ~L_THING)) continue;
    const stand = { x: tile.x + 0.5, y: tile.y + 0.5 };
    if (solid.some((s) => cheb(s, stand) < OWN_ROOM) || not.some((n) => dist(n, stand) < 1)) continue;
    if (landAt(l, tile.x, tile.y) & L_THING && !(l.own ?? []).some((o) => o.name === TURRET && cheb(o, stand) < OWN_ROOM)) continue; // under a turret that is gone by now
    if (!can(stand)) continue;
    const spots = todo.filter((s) => dist(s, stand) <= HAND && Math.abs(s.y - stand.y) <= UP_DOWN && cheb(s, stand) >= OWN_ROOM);
    const score = spots.length - dist(me, stand) * 0.1;
    if (spots.length && (!best || score > best.score)) best = { stand, spots, score };
  }
  return best && { stand: best.stand, spots: best.spots };
}

// ---------- the end ----------

export type Sight = { /** Of the turrets that were put down. */ stand: number; of: number; /** The demolisher's health bar, 0 to 1; undefined when it is not in sight. */ health?: number; /** Its area is still striped on the map. */ living: boolean; /** Own health, 0 to 1; null dead. */ body: number | null };
export type End = 'killed' | 'lost' | 'dead' | undefined;
/** Half the turrets gone and over half its health left: lost, the body goes. All gone is lost whatever is left of it. */
export function endOf(s: Sight): End {
  if (s.body === null) return 'dead';
  if (!s.of) return undefined; // nothing was put down yet
  if (!s.living) return 'killed';
  if (s.stand === 0) return 'lost';
  if (s.stand * 2 <= s.of && (s.health ?? 1) > 0.5) return 'lost';
  return undefined;
}
