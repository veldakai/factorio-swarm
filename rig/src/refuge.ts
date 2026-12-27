// Against a crowd the fight does not stand: how many are too many for this gun, when a hurt body steps back, and where it goes
// (loaded gun turrets this player has seen, else a teammate, else away). Turrets and teammates are remembered from the screen reads of
// combat.ts, one memory per bridge and surface, so it is lost on a restart.
import type { Combat, Enemy } from './combat.ts';
import { placeKey } from './place.ts';
import type { Pos } from './senses.ts';

/** Enemies that move and are this near count: for the crowd and for when to step back. */
export const CROWD_TILES = 20;
/** A longer walk than this to a turret is not made. */
export const REFUGE_TILES = 80;
/** Enemies this near the player, the place or the way between are weighed before walking into the open. */
export const WEIGH_TILES = 40;
/** Turrets this close to the nearest one are one group. */
const GROUP_TILES = 8;
/** A gun turret's reach. */
const TURRET_COVERS = 18;
/** Stand this far behind the group, seen from the enemy: still well inside the turrets' 18 tiles. */
const BEHIND = 8;
const TURRET_TICKS = 15 * 60 * 60, FRIEND_TICKS = 60 * 60;
/** A negative age is a memory of another game. */
const fresh = (age: number, most: number) => age >= 0 && age <= most;

/** From data/base prototypes, 2.1.25. A small biter: 15 health, runs 12 tiles/s (a player 9), bites 7 every 35 ticks. A plain
 *  magazine does 5 a shot, so 3 shots a small biter; the submachine gun fires 10 a second to 18 tiles, the pistol 4 to 15. */
const GUNS: Record<string, { perSecond: number; range: number }> = { pistol: { perSecond: 4, range: 15 }, 'submachine-gun': { perSecond: 10, range: 18 } };
const BITER_SPEED = 12, BITER_DPS = 12, SHOTS_PER_BITER = 3, HEALTH_BUDGET = 250 * 0.75;
/** How many small biters one of these is worth (by the shots it takes, capped). */
const WORTH: Record<string, number> = { 'small-spitter': 0.7, 'medium-spitter': 3, 'medium-biter': 7, 'big-spitter': 10, 'big-biter': 10, 'behemoth-spitter': 10, 'behemoth-biter': 10 };

/** Small biters one player can stand against: those shot while they run in from the gun's range, plus those whose bites,
 *  while the rest is shot, cost no more than three quarters of the health. Submachine gun 15, pistol (and anything else) 8. */
export function crowdLimit(gun: string | null): number {
  const g = GUNS[gun ?? ''] ?? GUNS.pistol!;
  const kills = g.perSecond / SHOTS_PER_BITER;
  return Math.floor(kills * (g.range - 0.5) / BITER_SPEED + Math.sqrt(2 * kills * HEALTH_BUDGET / BITER_DPS));
}

export const moves = (e: Enemy): boolean => e.kind !== 'turret' && e.kind !== 'unit-spawner';

/** The distance of p from the straight way from a to b. */
export const offWay = (a: Pos, b: Pos, p: Pos): number => {
  const dx = b.x - a.x, dy = b.y - a.y;
  const k = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - dx * k, p.y - a.y - dy * k);
};

/** What one loaded gun turret holds, in small biters. Measured with 6 turrets against mixed waves at evolution 0.45:
 *  58 was held (one turret lost), 117 overran them. */
export const TURRET_WORTH = 15;

/** What is seen near the player, the place or the way there, in small biters (and in heads). A group counts by its nearest one. */
export function weigh(c: Pick<Combat, 'enemies' | 'position'>, target: Pos): { worth: number; count: number } {
  const seen = c.enemies.filter((e) => moves(e) && offWay(c.position, target, e.nearest) <= WEIGH_TILES);
  return { worth: seen.reduce((n, e) => n + e.count * (WORTH[e.name] ?? 1), 0), count: seen.reduce((n, e) => n + e.count, 0) };
}

const ARMOUR: Record<string, number> = { 'light-armor': 1.2, 'heavy-armor': 1.5, 'modular-armor': 2, 'power-armor': 2.5, 'power-armor-mk2': 3, 'mech-armor': 3 };
/** Below this share of health the limit shrinks with it. */
const WHOLE = 0.7;

/** How much this player takes on in the open, in small biters: gun, armour, health, and teammates beside it. Turrets are not
 *  counted here: they are where a player goes when this is too little (pickRefuge). */
export function capacity(c: Pick<Combat, 'gun' | 'armour' | 'health' | 'maxHealth' | 'friends' | 'position'>): number {
  const hp = c.health === null ? 0 : c.health / c.maxHealth;
  const beside = (c.friends ?? []).filter((f) => Math.hypot(f.x - c.position.x, f.y - c.position.y) <= CROWD_TILES).length;
  return crowdLimit(c.gun) * (ARMOUR[c.armour ?? ''] ?? 1) * (hp < WHOLE ? hp : 1) * (1 + beside);
}
/** How many of this kind are within CROWD_TILES. */
const close = (e: Enemy) => e.near ?? (e.distance <= CROWD_TILES ? e.count : 0);
export const closeCount = (c: Pick<Combat, 'enemies'>): number => c.enemies.filter(moves).reduce((n, e) => n + close(e), 0);
export const strength = (c: Pick<Combat, 'enemies'>): number => c.enemies.filter(moves).reduce((n, e) => n + close(e) * (WORTH[e.name] ?? 1), 0);

/** Health share under which a fight gives up: a quarter against up to 3, 5 points more for each further enemy, at most three quarters. */
export const giveUpBelow = (near: number): number => Math.min(0.75, 0.25 + 0.05 * Math.max(0, near - 3));
/** And under which it steps back while shooting. */
export const retreatBelow = (near: number): number => giveUpBelow(near) + 0.15;

/** The key a turret or place is remembered by. */
export const spot = (p: Pos): string => `${p.x},${p.y}`;
type Seen = Pos & { tick: number };
export type Memo = { turrets: Map<string, Seen>; friends: Map<string, Seen> };
const memos = new WeakMap<object, Memo>();

/** The read keeps this many turrets (combat.ts): a full list says nothing about what it left out. */
const TURRETS_READ = 24;

/** Adds what this screen shows to what is known; a turret seen empty is forgotten, and with inSight (whether a place is on the
 *  screen) one whose place shows without it is too. */
export function noteSeen(owner: object, c: Pick<Combat, 'tick' | 'turrets' | 'friends'>, inSight?: (p: Pos) => boolean): Memo {
  const key = placeKey(owner);
  let m = memos.get(key);
  if (!m) memos.set(key, (m = { turrets: new Map(), friends: new Map() }));
  for (const t of c.turrets) {
    const key = spot(t);
    if (t.loaded === false) m.turrets.delete(key);
    else if (t.loaded) m.turrets.set(key, { x: t.x, y: t.y, tick: c.tick });
  }
  if (inSight && c.turrets.length < TURRETS_READ) {
    const there = new Set(c.turrets.map(spot));
    for (const [key, t] of m.turrets) if (!there.has(key) && inSight(t)) m.turrets.delete(key);
  }
  for (const f of c.friends ?? []) m.friends.set(f.name, { x: f.x, y: f.y, tick: c.tick });
  return m;
}

type Box = { x1: number; y1: number; x2: number; y2: number };
/** tick: of the screen read that showed it last. */
type Worm = Pos & { name?: string; tick?: number };
const wormMemos = new WeakMap<object, Map<string, Worm>>();

/** Adds worms seen; with the box of a read that lists every worm in it, those in the box and not listed are forgotten. */
export function noteWorms(owner: object, worms: Worm[], box?: Box): Worm[] {
  const place = placeKey(owner);
  let m = wormMemos.get(place);
  if (!m) wormMemos.set(place, (m = new Map()));
  if (box) for (const [key, w] of m) if (w.x > box.x1 + 2 && w.x < box.x2 - 2 && w.y > box.y1 + 2 && w.y < box.y2 - 2) m.delete(key);
  for (const w of worms) { const had = m.get(spot(w)), name = w.name ?? had?.name, tick = w.tick ?? had?.tick; m.set(spot(w), { x: w.x, y: w.y, ...(name ? { name } : {}), ...(tick === undefined ? {} : { tick }) }); } // the map tells no size
  return [...m.values()];
}

type Kinds = Pick<Combat, 'tick' | 'surface' | 'enemies'>;
const kindMemos = new WeakMap<object, Map<string, { name: string; surface: string; tick: number }>>();
/** Adds the kinds of moving enemies this screen shows, by surface. They do not get weaker again, so nothing is forgotten but another game. */
export function noteKinds(owner: object, c: Kinds): void {
  let m = kindMemos.get(owner);
  if (!m) kindMemos.set(owner, (m = new Map()));
  const surface = c.surface ?? '';
  for (const [key, k] of m) if (k.tick > c.tick) m.delete(key);
  for (const e of c.enemies) if (moves(e)) m.set(`${surface} ${e.name}`, { name: e.name, surface, tick: c.tick });
}
/** The kinds of moving enemies this client has had on its screen on that surface. */
export const seenKinds = (owner: object, surface = ''): string[] => [...(kindMemos.get(owner)?.values() ?? [])].filter((k) => k.surface === surface).map((k) => k.name);
/** The same with when each was last seen (game tick), to be kept over a restart; and what was kept, put back. */
export const kindTicks = (owner: object, surface = ''): Record<string, number> => Object.fromEntries([...(kindMemos.get(owner)?.values() ?? [])].filter((k) => k.surface === surface).map((k) => [k.name, k.tick]));
export function seedKinds(owner: object, surface: string, ticks: Record<string, number>): void {
  let m = kindMemos.get(owner);
  if (!m) kindMemos.set(owner, (m = new Map()));
  for (const [name, tick] of Object.entries(ticks)) if (!m.has(`${surface} ${name}`)) m.set(`${surface} ${name}`, { name, surface, tick });
}
export const isWorm = (e: { name: string; kind: string }): boolean => e.kind === 'turret' && /worm/.test(e.name);

/** The same memory less the given spots. */
export const without = (m: Memo, bad: Set<string>): Memo => ({
  turrets: new Map([...m.turrets].filter(([, t]) => !bad.has(spot(t)))),
  friends: new Map([...m.friends].filter(([, f]) => !bad.has(spot(f)))),
});

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const along = (from: Pos, to: Pos, step: number): Pos => {
  const d = dist(from, to) || 1;
  return { x: Math.round((from.x + (to.x - from.x) / d * step) * 10) / 10, y: Math.round((from.y + (to.y - from.y) / d * step) * 10) / 10 };
};

export type Refuge = { kind: 'turrets' | 'teammate' | 'away'; to: Pos; turrets: Pos[] };

/** Where to go from a crowd whose nearest member is at `enemy`. A turret or teammate that lies towards the enemy is left out,
 *  except a turret that stands between the player and the enemy: behind it is the place to be. */
export function pickRefuge(c: Pick<Combat, 'tick' | 'position'>, enemy: Pos, known: Memo | undefined, attacked?: Pos): Refuge {
  const at = c.position, behind = (t: Pos) => (dist(at, t) <= 8 && dist(at, t) < dist(at, enemy)) || // beside it, and not beyond the enemy
    ((t.x - at.x) * (enemy.x - at.x) + (t.y - at.y) * (enemy.y - at.y)) / (dist(at, t) * (dist(at, enemy) || 1)) < 0.3;
  const between = (t: Pos) => dist(at, t) < dist(at, enemy) && dist(t, enemy) < dist(at, enemy);
  const shields = (t: Pos) => !!attacked && offWay(enemy, attacked, t) <= TURRET_COVERS && dist(t, attacked) < dist(enemy, attacked) + TURRET_COVERS;
  const turrets = [...(known?.turrets.values() ?? [])].filter((t) => fresh(c.tick - t.tick, TURRET_TICKS) && dist(at, t) <= REFUGE_TILES && (behind(t) || between(t)))
    // first those between the enemy and what it attacks, then the nearest
    .sort((a, b) => Number(!shields(a)) - Number(!shields(b)) || dist(at, a) - dist(at, b));
  if (turrets.length) {
    const group = turrets.filter((t) => dist(t, turrets[0]!) <= GROUP_TILES);
    const mid = { x: group.reduce((n, t) => n + t.x, 0) / group.length, y: group.reduce((n, t) => n + t.y, 0) / group.length };
    return { kind: 'turrets', to: along(mid, { x: 2 * mid.x - enemy.x, y: 2 * mid.y - enemy.y }, BEHIND), turrets: group.map((t) => ({ x: t.x, y: t.y })) };
  }
  const friend = [...(known?.friends.values() ?? [])].filter((f) => fresh(c.tick - f.tick, FRIEND_TICKS) && dist(at, f) > 6 && dist(at, f) <= REFUGE_TILES && behind(f))
    .sort((a, b) => dist(at, a) - dist(at, b))[0];
  if (friend) return { kind: 'teammate', to: { x: friend.x, y: friend.y }, turrets: [] };
  return { kind: 'away', to: along(at, { x: 2 * at.x - enemy.x, y: 2 * at.y - enemy.y }, 15), turrets: [] };
}

export type FellBack = { /** Turrets that were missing where it went: it stood far behind them. */ short?: number; /** It did not go in: gun turrets that would be needed to hold what was seen. */ need?: number; /** hurt: health was low and falling, whatever the number */ why?: 'hurt'; enemies: number; limit: number; gun: string | null; toward: Refuge['kind']; at: Pos; turrets: number; reached: boolean };

/** What the model reads after falling back. */
export function fallBackText(f: FellBack, lasers = false): string {
  const to = `${Math.round(f.at.x)}, ${Math.round(f.at.y)}`;
  const head = f.why ? `your health was low and falling with ${f.enemies} enemies near` : `${f.enemies} enemies seen there, too many to meet in the open with your ${f.gun ?? 'gun'} (about ${f.limit} small biters)`;
  // with laser turrets researched no gun turret gets ammunition
  if (lasers) return `${head}; ${f.toward === 'turrets' ? `the gun turrets at ${to} ${f.short ? 'cannot hold them' : `are where you ${f.reached ? 'fell back to' : 'were falling back to'}`}` : f.toward === 'teammate' ? `you ran towards a teammate at ${to}` : 'you stayed out of their reach'}. Put laser-turrets on power there, well back from them; once a laser-turret there has power, take down with robot_remove only gun turrets that no inserter feeds (their rounds go to military science), and call the team in chat. Do not walk into them.`;
  if (f.toward === 'turrets' && f.short) return `${head}, and the ${f.turrets} loaded gun turrets at ${to} cannot hold them: you stood far behind them. Missing: about ${f.short} more gun turrets with 10 magazines each, or a second agent. Do not go up to them; call the team in chat.`;
  if (f.toward === 'turrets') return `${head}: you ${f.reached ? 'fell back behind' : 'were falling back to'} ${f.turrets} loaded gun turret${f.turrets === 1 ? '' : 's'} at ${to}. Put more gun turrets with ammunition there and call the team in chat.`;
  return `${head}, and no loaded gun turret is known within ${REFUGE_TILES} tiles: you ${f.toward === 'teammate' ? `ran towards a teammate at ${to}` : 'stayed out of their reach and did not go in'}. Missing: ${f.need ? `about ${f.need} gun turrets` : 'gun turrets'} with 10 magazines each between you and them, or a second agent with magazines. Do not walk into them: build the turrets well back from them, or call the team in chat.`;
}

/** Enemies that move, where this client last saw them, per bridge and surface: a place counts once per enemy. In memory only: a restart forgets them. */
const mobs = new WeakMap<object, (Pos & { tick: number })[]>();
/** So long a sighting is kept: 10 minutes. */
export const MOB_TICKS = 10 * 60 * 60;
/** What a look showed of them. covers: whether the look showed this place: who is not there any more has gone. */
export function noteMobs(owner: object, tick: number, units: Pos[], covers: (p: Pos) => boolean): void {
  const key = placeKey(owner);
  mobs.set(key, [...(mobs.get(key) ?? []).filter((u) => u.tick >= tick - MOB_TICKS && u.tick <= tick && !covers(u)), ...units.map((u) => ({ x: u.x, y: u.y, tick }))]);
}
/** Those seen at most MOB_TICKS before this tick. */
export const seenMobs = (owner: object, tick: number): (Pos & { tick: number })[] => (mobs.get(placeKey(owner)) ?? []).filter((u) => u.tick >= tick - MOB_TICKS);
