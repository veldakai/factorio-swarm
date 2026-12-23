// Clear a small biter nest by turret creep: put gun turrets just inside their range of the nearest worm or spawner, load them,
// wait, move them forward, and pick everything up afterwards. Only the hands of the Player and read-only looks at the screen.
import type { Bridge } from '../bridge.ts';
import { MAGAZINES } from './arm.ts';
import { Cancelled, cleanup, stoppable } from '../cancel.ts';
import { readCombat, MAX_HALF, type Combat } from '../combat.ts';
import { noteSeen, spot as turretKey } from '../refuge.ts';
import { query, type Entity, type Pos } from '../senses.ts';
import { LINK_TILES, readThreats } from '../threats.ts';
import { findSafeWay, KEEP, readBlock, searchArea, type Way } from '../wayfind.ts';
import { aimShot, aimTarget } from './aim.ts';
import { unarmed, SHOOT_KEY, type FightHands } from './fight.ts';
import { noteWorms } from '../refuge.ts';

/** Beside every walk the screen is read this often: a cut walk stands within a second, so attackers are met in under 2 s. */
export const LOOK_MS = 1000;

export const CLEAR_NEST = { name: 'clear_nest', version: 9 };
export const MAX_CLEAR_SECONDS = 420;
export const TURRET = 'gun-turret', AMMO = 'firearm-magazine';
export const MIN_TURRETS = 4, PER_TURRET = 10, SPARE_AMMO = 40;
/** Loaded against a worm: enough to kill one small worm (health 200, 50 a magazine); what is in a turret the worms destroy is gone. */
export const PER_WORM = 6;
export const MIN_AMMO = MIN_TURRETS * PER_TURRET + SPARE_AMMO;
/** The biggest nest it cleared and came back from in every live run; bigger ones ate the turrets and the time. */
export const MAX_SPAWNERS = 5, MAX_WORMS = 5, MAX_NEST = 8;
/** A second, wider size with fewer spawners and more worms, and what it takes. 4 spawners and 6 small worms: no death in the
 *  runs with 20 turrets (with 14 the body died); 7 spawners and 3 worms killed it with 14 and with 20, so no more spawners. */
export const WIDE_SPAWNERS = 4, WIDE_WORMS = 6, WIDE_NEST = 10, WIDE_TURRETS = 20, WIDE_AMMO = 1100;
/** Near a medium worm the body goes back sooner and waits until it is nearly whole: the acid took it from 250 to 4. */
const RETREAT_MEDIUM = 0.75, BACK_MEDIUM = 0.95;
/** With medium worms (reach 30, a turret's 18): what it takes, and how many. Piercing rounds go into the turrets; the body,
 *  in heavy armour, builds from as near to a medium worm as to a small one, which is inside its reach. */
export const MEDIUM_WORMS = 1, MEDIUM_SMALL = 3, MEDIUM_SPAWNERS = 5, MEDIUM_NEST = 9, MEDIUM_TURRETS = 20, MEDIUM_AMMO = 900, MEDIUM_PIERCING = 400;
export const PIERCING = 'piercing-rounds-magazine';
export const ARMOUR = ['heavy-armor', 'modular-armor', 'power-armor', 'power-armor-mk2', 'mech-armor'];
/** Turrets on a medium worm before waiting to see it die (it has 500 health and armour against bullets, and spits them away). */
const WANT_MEDIUM = 6;
/** More than this and the crowd round the nest is met differently: a larger first group further out, lured, and more turrets a target. */
export const SMALL_SPAWNERS = 2, SMALL_WORMS = 3;
/** Turrets and magazines for a large nest, by what is in it. */
const LARGE_AMMO_MIN = 300, AMMO_PER_SPAWNER = 40, AMMO_PER_WORM = 20;
/** What cleared 5 spawners and 3 worms 3 times of 3 (10 turrets and 300 magazines: 3 of 5), with a submachine gun; also asked
 *  for with 4 or 5 worms (2 spawners and 4 small worms: cleared 3 of 3 with 12 turrets). */
const FULL_TURRETS = 12, FULL_AMMO = 400;
/** Ways round the first target tried for the first group, in degrees from the home side, when the ground takes no turret. */
const SIDES = [0, 60, -60];
/** The first group of a large nest: at most this many turrets, loaded this much, this far from the outermost target. */
const LARGE_GROUP = 6, GROUP_LOAD = 15, LARGE_STAGE_AT = 52;
/** The bait never stands nearer than this to a worm or spawner; biters this near are coming for it. */
const BAIT_FROM = 30, BAIT_STEP = 4, BAIT_SEES = 22, BAITS = 7;
/** Behind the first group, on the home side: where the body takes a charge. */
const POST = 5;
const WANT_LARGE = 4, PER_TURRET_LARGE = 12;
/** On the way to a target a turret goes down at most this far ahead of the foremost one, so that the others cover it. */
const CREEP = 8, RETREAT_LARGE = 0.6;
/** Nests this near the given point belong to the one to clear, and so does all that is linked to them by gaps of LINK_TILES. */
export const NEST_RADIUS = 40;
export const RETREAT_BELOW = 0.4, GIVE_UP_BELOW = 0.25;
/** A turret this near a nest covers it (gun turret range 18, and the nest is a tile or two wide). */
export const COVER = 19;
/** Turrets put on one target before waiting to see it die; one more for each wait that does not. */
export const WANT = 2;
// The body builds from a narrow band: a small worm reaches 25 tiles, a turret is put down from at most 8.5 (build reach 10 less the click margin).
const PLACE_AT = 18.4, STAND_BACK = 7.8, HAND_REACH = 8.5;
/** How far each worm reaches, in tiles; one whose size has not been seen is taken as small. */
const WORM_RANGE: Record<string, number> = { 'medium-worm-turret': 30, 'big-worm-turret': 38, 'behemoth-worm-turret': 48 };
export const wormRange = (n: Nest): number => WORM_RANGE[n.name ?? ''] ?? 25;
/** Near a worm not yet seen on screen (size unknown) the approach goes in short legs. */
const SIZE_SIGHT = 45, SHORT_LEG = 3, LEG = 10;
/** Farther than this a way is planned over the known map before the first step; on the way in it ends PRE tiles short of the
 *  stage place, where the looked-at legs start. A nest is gone to in at most MAX_FARS such walks. */
const FAR = 70, PRE = 40, MAX_FARS = 8;
/** A walk that comes to no place NEW_GROUND tiles from all it has been to for STILL_MS has ended: fights and searches do not count. */
export const NEW_GROUND = 5, STILL_MS = 12_000;
/** The longest search for a way, the searches of one walk, and from how far nests are read from the map again for a way back. */
export const PLAN_MS = 15_000;
const MAX_PLANS = 8, READ_FROM = 30;
/** A walk is planned anew when it comes nearer than this to a nest that is not its aim, at most MAX_SHIES times. */
const SHY = 30, MAX_SHIES = 3;
/** Biters left alone for this long after a fight that did not end them (behind water), unless they are at arm's length. */
const SPARE_MS = 6000, BITES = 6;
/** A leg that brings the body less than GAIN tiles nearer counts as lost; after two, legs turned by these degrees, then one long walk. */
const GAIN = 2, TURNS = [30, -30, 60, -60], TURNED_LEG = 6, TURNED_MS = 2500, RETRY_MS = 4000;
/** From farther than this the first group's place is not judged: the body did not get there. */
const STAGE_NEAR = 15;
/** A walk back to own turrets, and what a walk home takes over the bare walking: fights, corners. */
const BACK_MS = 30_000, HOME_SPARE = 1.25, HOME_EXTRA_MS = 5000;
/** Nearer than this to a small worm nothing is built or loaded. */
export const WORM_SAFE = 25.6;
/** Walking speed in tiles a second: a short step is a key press of the right length, as walkTo coasts a tile or two past its goal on a slow client. */
const SPEED = 8.9;
/** The first group goes down this far from the outermost worm, out of its reach, and takes what charges. */
const STAGE_AT = 31, STAGE_WAIT_MS = 20_000;
/** The screen is zoomed out (about 15 notches at 1280 x 720, measured) until it shows this far up and down: a medium worm (range 30) is then seen before the body is in its reach. */
export const SEE_HALF = 33, MAX_NOTCHES = 24;
/** At home it shoots until no biter is this near: the ones that follow arrive after the body does. */
const HOME_CLEAR = 24, HOME_CALM_MS = 1500;
/** The body does not stand this near to acid on the ground: a worm's puddle took 20 health a second (measured) and stays after the worm is dead. */
export const ACID_CLEAR = 3;
/** Magazines that stay in the own gun. */
const GUN_RESERVE = 10;
/** A stop by chat ends this many tiles behind the rearmost turret, on the home side. */
const BEHIND = 4, CHAT_EVERY_MS = 500;
/** Seconds kept back for picking the turrets up again. */
const PACK_SECONDS = 35;
/** The walk home comes on top of the time of a call, at most this much. */
export const HOME_MAX_MS = 120_000;
/** How long after its time the call may still be on the walk home. */
const LATE_MS = 25_000;
const WAIT_MS = 300, REFILL_MS = 5000, QUIET_MS = 2000;
/** The longest walk out of worm reach on the way out of a call. */
const STEP_OUT_MS = 15_000;

/** A crowd: this many biters on screen with the nearest this close, or any this close, is met behind turrets. */
export const CROWD_MANY = 10, CROWD_AT = 40, CROWD_NEAR = 20;
/** More biters than the nest was measured with are drawn off first, until fewer than LURE_UNTIL are seen. */
export const CROWD_MEASURED = 45, LURE_UNTIL = 30, MAX_LURES = 4;
/** Biters are counted when the nearest is this close: the edge of sight, before they see the body. */
const COUNT_AT = 60;
/** A group met with a crowd, its hops towards the nest, and what each turret gets at once and in all. */
const CROWD_GROUP = 8, HOP_GROUP = 4, HOP = 10, FIRST_LOAD = 5, HOPS = 8, CROWD_LEG = 5;
/** An own loaded turret this near is cover; a group of turrets to draw biters to is at least this many. */
const COVERED = 14, REFUGE_MIN = 3;
/** Biters are faster than a player (small 0.2, medium 0.24, player 0.15 tiles a tick): turrets farther than this are no cover. */
export const REFUGE_REACH = 45;
/** What a crowd above the measured number asks for, measured. */
export const CROWD_TURRETS = 14, CROWD_AMMO = 500;
/** Placements refused in a row before the ground is taken to hold no turret, and the moves to other ground after that. */
const NO_ROOM = 4, MAX_SHIFTS = 2, SHIFT = 12;
/** The body draws them from this close. */
const DRAW_AT = 30;
/** Just behind the middle of the group while the drawn biters run in: all its turrets then shoot what reaches the body. */
const LURE_POST = 3;
/** Out of time with biters near: the longest they are shot from behind cover before the walk home. */
const COVER_MS = 12_000;
/** The draw goes forward by these steps and stops as soon as the nearest has come this much closer while the body stood. */
const DRAW_STEP = 3, LURE_TURRETS = 14, LURE_LOAD = 10, DRAW_WAIT_MS = 300, COMING = 1.5;

export const biters = (c: Pick<Combat, 'enemies'>): number => c.enemies.filter((e) => e.kind === 'unit').reduce((n, e) => n + e.count, 0);
const nearestBiter = (c: Pick<Combat, 'enemies'>) => c.enemies.filter((e) => e.kind === 'unit').sort((a, b) => a.distance - b.distance)[0];

export type Nest = { x: number; y: number; worm: boolean; name?: string };
export type Screen = {
  box: { x1: number; y1: number; x2: number; y2: number };
  nests: Nest[]; turrets: Pos[];
  /** Acid puddles and fire on the ground. */
  acid: Pos[];
};

const SCREEN = `local P = game.get_player(A.player)
local surf, o = P.surface, P.position
local ppt = 32 * P.zoom * P.display_density_scale
local hw = math.min(P.display_resolution.width / ppt / 2, A.half.x)
local hh = math.min(P.display_resolution.height / ppt / 2, A.half.y)
local box = {x1 = o.x - hw, y1 = o.y - hh, x2 = o.x + hw, y2 = o.y + hh}
local area = {{box.x1, box.y1}, {box.x2, box.y2}}
local function seen(p) return p.x >= box.x1 and p.x <= box.x2 and p.y >= box.y1 and p.y <= box.y2
  and P.force.is_chunk_visible(surf, {math.floor(p.x / 32), math.floor(p.y / 32)}) end
local out = {box = box, nests = {}, turrets = {}, acid = {}}
for _, e in ipairs(surf.find_entities_filtered{area = area, force = 'enemy', type = {'turret', 'unit-spawner'}}) do
  local p = e.position
  if seen(p) then out.nests[#out.nests+1] = {x = p.x, y = p.y, worm = e.type == 'turret', name = e.name} end
end
for _, e in ipairs(surf.find_entities_filtered{area = area, force = P.force, name = 'gun-turret'}) do
  if seen(e.position) then out.turrets[#out.turrets+1] = e.position end
end
for _, e in ipairs(surf.find_entities_filtered{area = area, type = 'fire'}) do
  if seen(e.position) then out.acid[#out.acid+1] = e.position end
end
return helpers.table_to_json(out)`;

/** Worms, spawners, own gun turrets and acid on this player's screen. Reads only. */
export async function readScreen(b: Bridge, player: string): Promise<Screen> {
  const r = await query(b, SCREEN, { player, half: MAX_HALF });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  noteWorms(b, list<Nest>(r.nests).filter((n) => n.worm), r.box); // the screen lists every worm on it: a remembered one missing there is gone
  return { box: r.box, nests: list<Nest>(r.nests), turrets: list<Pos>(r.turrets), acid: list<Pos>(r.acid) };
}

export type NestHands = FightHands & {
  self(): Promise<{ inventory: { name: string; count: number }[] }>;
  tap(key: string, holdMs?: number): Promise<void>;
  place(item: string, pos: Pos, opts?: { walk?: boolean }): Promise<{ ok: boolean; reason?: string; entity?: Entity }>;
  insertInto(e: { name: string; position: Pos }, item: string, count?: number, opts?: { exact?: boolean }): Promise<{ ok: boolean; reason?: string }>;
  pickUpEntity(e: { name: string; position: Pos }): Promise<{ ok: boolean; reason?: string }>;
  clearCursor(): Promise<unknown>;
  /** Mouse wheel: negative zooms out, as a player does to watch a fight. */
  wheel(notches: number): Promise<unknown>;
};
export type ClearOptions = {
  target: Pos; maxSeconds: number; signal?: AbortSignal;
  /** True when a chat line is waiting: the body is brought out of reach first, then the call ends. */
  chat?: () => Promise<boolean>;
  /** Worms and spawners round the target as the map shows them. */
  charted: Nest[];
  /** Own turrets the map shows, to draw biters to when none seen loaded is remembered. */
  own?: Pos[];
  /** Set when an earlier call began on this nest and broke off: less is asked for, and `left` are the turrets it left out there. */
  again?: { left: Pos[] };
  /** For tests: one line per step. */
  note?: (line: string) => void;
  read?: () => Promise<Combat>; screen?: () => Promise<Screen>; now?: () => number; sleep?: (ms: number) => Promise<void>;
  /** Nests the map knows round a way, and a way over the known map that keeps off the given ones. */
  around?: (from: Pos, to: Pos) => Promise<Nest[]>; way?: (from: Pos, to: Pos, foes: Pos[]) => Promise<Way & { keeps?: number }>;
};
export type ClearResult = {
  ok: boolean; cleared: boolean; reason: string;
  spawners_left: number; worms_left: number; health: number | null;
  turrets_back: number; turrets_lost: number; magazines_left: number;
  /** Own turrets still standing out there. */
  left_standing: Pos[];
  /** Where the character died, with what it carried. */
  remains?: { x: number; y: number; turrets: number; magazines: number };
  interrupted?: 'chat';
};

class ChatStop extends Error {}
type Step = { ok: boolean; reason?: string; interrupted?: string; /** Why it was cut. */ cut?: string };
/** How a walk ended: `ended` by its own `ends`, `nests`: no way keeps off them. */
type Went = { end: 'there' | 'ended' | 'stuck' | 'time' | 'nests'; why?: string };
type Going = {
  /** Nests and worms to keep off. */
  foes: () => Nest[];
  /** Attackers are met with the gun, or a crowd also with turrets; without it the walk goes on, shooting. */
  fight?: 'gun' | 'all';
  /** No way at all rather than one that keeps only 25 tiles off. */
  strict?: boolean;
  /** Search a way at once. */
  plan?: boolean;
  /** Stop this many tiles of way short of the goal. */
  less?: number;
  ends?: (c: Combat) => boolean;
};
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const count = (inv: { name: string; count: number }[], name: string) => inv.reduce((n, i) => n + (i.name === name ? i.count : 0), 0);
const mediumWorm = (n: Nest) => n.name === 'medium-worm-turret';
const bigWorm = (n: Nest) => !!n.name && /^(big|behemoth)-worm/.test(n.name);
export const hasMedium = (nests: Nest[]): boolean => nests.some(mediumWorm);
/** Over the sizes for small worms, but within the size with medium ones while some worm's size has not been seen (the map
 *  shows none): gone to armed for medium worms, and judged again when they are on screen. */
const mayBeMedium = (nests: Nest[]): boolean => {
  const spawners = nests.filter((n) => !n.worm).length, worms = nests.length - spawners;
  return nests.some((n) => n.worm && !n.name) && !isWide(nests) && (spawners > MAX_SPAWNERS || worms > MAX_WORMS || nests.length > MAX_NEST)
    && spawners <= MEDIUM_SPAWNERS && worms <= MEDIUM_SMALL + MEDIUM_WORMS && nests.length <= MEDIUM_NEST;
};
const forMedium = (nests: Nest[]) => hasMedium(nests) || mayBeMedium(nests);
const towards = (from: Pos, to: Pos, d: number, turn = 0): Pos => {
  const a = Math.atan2(to.y - from.y, to.x - from.x) + turn * Math.PI / 180;
  return { x: from.x + Math.cos(a) * d, y: from.y + Math.sin(a) * d };
};

/** Why this nest should be left alone; undefined when it is small enough. */
export function tooBig(nests: Nest[], unseen = false): string | undefined {
  const spawners = nests.filter((n) => !n.worm).length, worms = nests.length - spawners, big = nests.find(bigWorm);
  const medium = nests.filter(mediumWorm).length;
  if (unseen && !medium && !big && mayBeMedium(nests)) return undefined; // `unseen`: the caller will look again
  if (medium && !big) {
    // While the caller will look again, a worm not yet seen may still be the medium one: only those seen count as small.
    const smalls = nests.filter((n) => n.worm && !mediumWorm(n) && (n.name || !unseen)).length;
    if (spawners <= MEDIUM_SPAWNERS && medium <= MEDIUM_WORMS && smalls <= MEDIUM_SMALL && worms <= MEDIUM_SMALL + MEDIUM_WORMS && nests.length <= MEDIUM_NEST) return undefined;
    return `too big: ${spawners} spawners, ${worms - medium} small and ${medium} medium-worm-turret there; with a medium worm this method takes at most ${MEDIUM_SPAWNERS} spawners, ${MEDIUM_SMALL} small and ${MEDIUM_WORMS} medium worm, ${MEDIUM_NEST} together`;
  }
  if ((spawners > MAX_SPAWNERS || worms > MAX_WORMS || nests.length > MAX_NEST) && !isWide(nests)) return `too big: ${spawners} spawners and ${worms} worms there, this method takes at most ${MAX_SPAWNERS} spawners and ${MAX_WORMS} small worms, ${MAX_NEST} together, or up to ${WIDE_SPAWNERS} spawners and ${WIDE_WORMS} small worms, ${WIDE_NEST} together, with ${WIDE_TURRETS} gun-turret and ${WIDE_AMMO} firearm-magazine`;
  if (big) return `too big: it has a ${big.name}, which outranges this method`;
  return undefined;
}

const sameNest = (a: Pos, b: Pos) => dist(a, b) < 2;

const fromLine = (p: Pos, a: Pos, b: Pos) => {
  const x = b.x - a.x, y = b.y - a.y, k = Math.max(0, Math.min(1, ((p.x - a.x) * x + (p.y - a.y) * y) / (x * x + y * y || 1)));
  return Math.hypot(a.x + x * k - p.x, a.y + y * k - p.y);
};

/** The known nests with what is on screen put in: what is seen (and so has a name) replaces what was charted there. */
export const mergeNests = (known: Nest[], seen: Nest[]): Nest[] => [...seen, ...known.filter((n) => !seen.some((m) => sameNest(m, n)))];

/** The whole base to clear: the nests near the target (and those counted before), and all linked to them by short gaps. */
export function linkedBase(all: Nest[], target: Pos, before: Nest[] = []): Nest[] {
  const base = all.filter((n) => dist(n, target) <= NEST_RADIUS || before.some((m) => sameNest(m, n)));
  const rest = all.filter((n) => !base.includes(n));
  for (let i = 0; i < base.length; i++)
    for (let j = rest.length - 1; j >= 0; j--) if (dist(base[i], rest[j]) <= LINK_TILES) base.push(...rest.splice(j, 1));
  return base;
}

const counted = (nests: Nest[]) => ({ spawners: nests.filter((n) => !n.worm).length, worms: nests.filter((n) => n.worm).length });
/** Past the first size and within the wider one. */
const isWide = (nests: Nest[]): boolean => {
  const { spawners, worms } = counted(nests);
  return (spawners > MAX_SPAWNERS || worms > MAX_WORMS || nests.length > MAX_NEST) && spawners <= WIDE_SPAWNERS && worms <= WIDE_WORMS && nests.length <= WIDE_NEST;
};
export const isLarge = (nests: Nest[]): boolean => { const n = counted(nests); return n.spawners > SMALL_SPAWNERS || n.worms > SMALL_WORMS; };

/** The least to bring for this nest; less to go on with one already begun (measured: about 30 magazines a spawner). */
export type Needs = { turrets: number; magazines: number; gun?: string; /** Of the magazines. */ piercing?: number; armour?: string };
export function needs(nests: Nest[], again = false): Needs {
  if (forMedium(nests)) {
    // The full kit also on a second call while the medium worm lives (turrets still standing there count); dead, it is not asked here.
    return { turrets: MEDIUM_TURRETS, magazines: MEDIUM_AMMO, piercing: MEDIUM_PIERCING, gun: 'submachine-gun', armour: 'heavy-armor' };
  }
  if (!isLarge(nests)) return { turrets: MIN_TURRETS, magazines: MIN_AMMO };
  const n = counted(nests);
  if (isWide(nests)) return { turrets: WIDE_TURRETS, magazines: WIDE_AMMO, gun: 'submachine-gun' };
  if (again) return { turrets: Math.max(6, n.spawners + n.worms + 2), magazines: Math.max(MIN_AMMO, AMMO_PER_SPAWNER * n.spawners + AMMO_PER_WORM * n.worms) };
  if (n.spawners >= MAX_SPAWNERS || n.worms > SMALL_WORMS) return { turrets: FULL_TURRETS, magazines: FULL_AMMO, gun: 'submachine-gun' };
  return { turrets: Math.max(8, n.spawners + n.worms + 4), magazines: Math.max(LARGE_AMMO_MIN, AMMO_PER_SPAWNER * n.spawners + AMMO_PER_WORM * n.worms) };
}

/** A large nest's first group is what is carried less 3, so this many in the bag stand one at all. */
export const GROUP_CARRY = 4;

/** What to bring: what the nest needs, and at least the crowd's parts with more biters in sight than were measured. */
export function bring(nests: Nest[], again = false, crowd = false): Needs {
  const want = needs(nests, again);
  return crowd ? { ...want, turrets: Math.max(want.turrets, CROWD_TURRETS), magazines: Math.max(want.magazines, CROWD_AMMO) } : want;
}

/** What the bag and the gun lack for the job; empty when everything is there. `turrets` counts those left out there, `carried` does not;
 *  `piercing` counts the piercing rounds in bag and gun. */
export function lacking(c: Combat, turrets: number, nests: Nest[] = [], again = false, carried = turrets, crowd = false, piercing = 0): string[] {
  const out: string[] = [], why = unarmed(c), want = bring(nests, again, crowd);
  if (why) out.push(why);
  if (turrets < want.turrets) out.push(`${want.turrets - turrets} more gun-turret (you carry ${turrets}, need ${want.turrets})`);
  else if (isLarge(nests) && carried < GROUP_CARRY) out.push(`${GROUP_CARRY - carried} more gun-turret in the bag (you carry ${carried}, the first group takes ${GROUP_CARRY}: fetch those left out)`);
  const ammo = c.magazines + c.spare;
  if (ammo < want.magazines && want.piercing) out.push(`${want.magazines - ammo} more magazines (you carry ${ammo}, need ${want.magazines} in all, the piercing ones among them)`);
  else if (ammo < want.magazines) out.push(`${want.magazines - ammo} more firearm-magazine or piercing-rounds-magazine (you carry ${ammo}, need ${want.magazines}${crowd ? ' for this crowd' : isLarge(nests) ? ' for this many spawners and worms' : `: ${PER_TURRET} a turret and ${SPARE_AMMO} spare`})`);
  if (want.piercing && piercing < want.piercing) out.push(`${want.piercing - piercing} more ${PIERCING} (you carry ${piercing}, need ${want.piercing}: a medium worm and its biters shrug off firearm-magazine)`);
  if (want.armour && !ARMOUR.includes(c.armour ?? '')) out.push(`${want.armour} worn (you wear ${c.armour ?? 'none'}: the turrets go down inside a medium worm's reach)`);
  return out;
}

export async function clearNest(hands: NestHands, o: ClearOptions): Promise<ClearResult> {
  /** The hands, with every walk watched. */
  const h = new Proxy(hands, { get: (t, k) => { if (k === 'walkTo') return step; const v = Reflect.get(t, k) as unknown; return typeof v === 'function' ? v.bind(t) : v; } });
  const read = o.read ?? (() => readCombat(h.bridge, h.name));
  const screen = o.screen ?? (() => readScreen(h.bridge, h.name));
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let known: Nest[] = o.charted; // every worm and spawner seen or charted: all worms are kept clear of
  let nests = linkedBase(known, o.target); // the base to clear
  let mine: Pos[] = [...(o.again?.left ?? [])]; // own turrets put down for this nest and still standing
  const unseen = new Set(mine); // left by an earlier call and not yet seen standing: somebody may have fetched them
  let back = 0, lost = 0, held = false, cleared = false, reason = '', last: Combat | undefined, s: Screen | undefined;
  let alive: Combat | undefined, seenTurrets: Pos[] = [], lures = 0, hops = 0, shifts = 0, noRoom = false;
  const empty = new Set<string>(); // own turrets last seen without ammunition
  let chart: Nest[] | undefined; // nests the map shows round the whole way, read once
  let approaching = true, outLen = 0, winding = 1; // the way out as walked, and how much longer it was than the straight line
  let luring = false; // drawing biters back and forth is no way out
  const told: string[] = [];
  /** Something that could not be read or found on a walk: it stands in the answer. */
  const tell = (what: string) => { if (!told.includes(what)) told.push(what); note(what); };
  let aimed: string | undefined;
  /** The mouse follows the enemy to shoot; called again at each look while the key is down. */
  const aim = async (): Promise<void> => { aimed = await aimShot(h, last?.position, last && aimTarget(last), held ? aimed : undefined); };
  const hold = async (down: boolean) => {
    if (down === held) return;
    if (down) await aim();
    held = true;
    await h.key(SHOOT_KEY, down);
    held = down;
  };
  const stopped = () => { if (o.signal?.aborted) throw new Error(`stopped: ${(o.signal.reason as Error | undefined)?.message ?? 'interrupted'}`); };
  let asked = -Infinity, waiting = false, chatted = false; // once stopped by chat the line is not asked for again
  /** A worm that reaches the body, or biters near it: a chat line waits until neither is so. */
  const onAgent = () => !!last && (worms().some((n) => dist(n, last!.position) <= wormRange(n) + 1) || last.enemies.some((e) => e.kind === 'unit' && e.distance <= CROWD_NEAR));
  const heard = async () => {
    if (chatted || !o.chat) return;
    if (!waiting) {
      if (now() - asked < CHAT_EVERY_MS) return;
      asked = now();
      if (!(await o.chat().catch(() => false))) return;
      waiting = true;
    }
    if (!last || onAgent()) return;
    chatted = true;
    throw new ChatStop('stopped: a chat line is waiting');
  };
  const look = async () => {
    stopped();
    await heard(); // with the last look's position and screen
    const was = last?.position, c = last = await read();
    if (c.health === null) throw new Error('you died');
    if (approaching && !luring && was) outLen += dist(was, c.position);
    alive = c;
    seenTurrets = [...noteSeen(h.bridge ?? h, c).turrets.values()];
    for (const t of c.turrets) if (t.loaded === false) empty.add(turretKey(t)); else empty.delete(turretKey(t));
    s = await screen();
    const b = s.box, inside = (p: Pos) => p.x > b.x1 + 2 && p.x < b.x2 - 2 && p.y > b.y1 + 2 && p.y < b.y2 - 2;
    // What should be on screen and is not there is dead.
    known = mergeNests(known.filter((n) => !inside(n)), s.nests);
    chart = chart?.filter((n) => !inside(n));
    nests = linkedBase(known, o.target, nests);
    const gone = mine.filter((t) => inside(t) && !s!.turrets.some((u) => dist(u, t) < 1.5));
    for (const t of mine) if (inside(t) && !gone.includes(t)) unseen.delete(t);
    // Gone before it was ever seen: fetched since, so it was never brought to this call.
    const fetched = gone.filter((t) => unseen.has(t)).length;
    brought -= fetched;
    lost += gone.length - fetched;
    mine = mine.filter((t) => !gone.includes(t));
    if (held) await aim();
    return c;
  };
  const note = (what: string) => o.note?.(`${what} me=${last && [Math.round(last.position.x - o.target.x), Math.round(last.position.y - o.target.y)]} hp=${last?.health && Math.round(last.health)} mine=${mine.length} nests=${nests.map((n) => `${n.worm ? 'w' : 's'}${Math.round(n.x - o.target.x)},${Math.round(n.y - o.target.y)}`).join(' ')}`);
  /** One walk of the hands with a look every LOOK_MS beside it: what is known stays fresh and the gun follows the enemy. The walk
   *  keeps the way it has planned; it is cut when `stop` says why. */
  const watched = async (to: Pos, tolerance: number, ms: number, detours: number, round: boolean, stop: (c: Combat) => string | undefined): Promise<Step> => {
    const cut = new AbortController();
    let done = false, why: string | undefined, failed: unknown;
    const walk = stoppable(() => hands.walkTo(to, tolerance, ms, detours, round), { hands: { releaseAll: () => hands.releaseAll() }, limitMs: 2 * ms, signals: o.signal ? [cut.signal, o.signal] : [cut.signal] })
      .then((r) => { done = true; return r; });
    while (!done) {
      await Promise.race([walk, sleep(LOOK_MS)]);
      if (done) break;
      try { why = stop(await look()); } catch (e) { failed = e; }
      if (why || failed) { cut.abort(new Cancelled('takeover')); break; }
    }
    const r = await walk;
    if (r.why && !o.signal?.aborted) held = false; // the cut released every key; after a stop of the call the cleanup lets go once more
    if (failed) throw failed;
    if (r.error && !(r.error instanceof Cancelled)) throw r.error;
    return r.why || !r.value ? { ok: false, reason: why ?? 'timeout', ...(why ? { cut: why } : {}) } : r.value;
  };
  /** A short walk. It may take up to twice its time while it still gets on: a way round something is not cut off in the middle. */
  const step = (to: Pos, tolerance = 0.5, ms = 60_000, detours = 4, round = true, stop?: (c: Combat) => string | undefined): Promise<Step> => {
    const from = now();
    let at = last?.position, moved = from;
    return watched(to, tolerance, ms, detours, round, (c) => {
      const t = now();
      if (!at || dist(c.position, at) >= 1) { at = c.position; moved = t; }
      return stop?.(c) ?? (t >= latest() || t - from >= 2 * ms || (t - from >= ms && t - moved >= 2 * LOOK_MS) ? 'timeout' : undefined);
    });
  };
  const bag = async (name: string) => count((await h.self()).inventory, name);
  const ammo = async () => { const c = await read(); return c.magazines + c.spare; };
  let medium = false; // a medium worm was there: piercing rounds in the turrets, and it may be built at
  const piercing = async () => (await bag(PIERCING)) + (last?.ammo === PIERCING ? last.magazines : 0);
  const loadSome = async (t: Pos, n: number) => {
    const have = await ammo();
    if (have <= GUN_RESERVE) return; // the own gun keeps some
    // insertInto would walk to a turret out of reach by itself, through worm range if need be.
    const behind = towards(t, home, STAND_BACK);
    if (dist((await look()).position, t) > HAND_REACH - 0.05 && (unsafe(behind) || !(await standAt(behind, t)))) { note('load: no safe way'); return; }
    // insertInto takes from the gun's own slot when the bag holds none, as most crafted magazines sit there.
    // The best kind in the bag (an older one in the turret is changed out), else what the gun holds.
    const inv = (await h.self()).inventory;
    const kind = MAGAZINES.find((m) => count(inv, m) >= 5) ?? (await read()).ammo ?? AMMO;
    const r = await h.insertInto({ name: TURRET, position: t }, kind, Math.min(n, have - GUN_RESERVE), { exact: true });
    note(`load ${JSON.stringify(r)}`);
  };
  /** With biters about a few magazines first, so that it shoots soon, and the rest after a look round. */
  const load = async (t: Pos, n: number) => {
    await guard();
    const hurry = last!.enemies.some((e) => e.kind === 'unit' && e.distance <= 28);
    await loadSome(t, hurry ? 3 : n);
    if (hurry) { await guard(); await loadSome(t, n - 3); }
  };
  const pickUp = async (t: Pos): Promise<boolean> => {
    stopped();
    const me = (await read()).position;
    if (dist(me, t) > 8) { await hold(true); await h.walkTo(towards(t, me, 6), 1.5, 8000, 4, false); await settle(); } // a body that still coasts loses the turret under the mouse
    await hold(false);
    const r = await h.pickUpEntity({ name: TURRET, position: t });
    if (!r.ok) return false;
    mine = mine.filter((u) => u !== t);
    back++;
    return true;
  };
  /** Stand back from the target on the home side and put one loaded turret inside its range of the target. */
  const putDown = async (target: Nest, home: Pos): Promise<boolean> => {
    for (const [turn, d] of [[0, PLACE_AT], [12, PLACE_AT], [-12, PLACE_AT], [24, PLACE_AT], [-24, PLACE_AT], [40, PLACE_AT], [-40, PLACE_AT], [0, 19.2], [55, 18.4], [-55, 18.4]] as const) {
      stopped();
      // A large nest: forward in short steps from the foremost turret, never alone far ahead.
      const front = large && mine.length ? Math.min(...mine.map((t) => dist(t, target))) : 0, far = front > PLACE_AT + CREEP ? front - CREEP : PLACE_AT;
      const p = towards(target, home, d + far - PLACE_AT, turn * PLACE_AT / far), spot = { x: Math.round(p.x), y: Math.round(p.y) };
      if (mine.some((t) => dist(t, spot) < 2.5) || nests.some((n) => dist(n, spot) < 11)) continue;
      await hold(false);
      // Behind the spot, on the far side from the target: the body stays outside worm range while it builds and loads.
      const gap = dist(target, spot), stand = towards(target, spot, gap + Math.min(Math.max(WORM_SAFE + 0.6 - gap, STAND_BACK), HAND_REACH - 0.3));
      if (worms().some((n) => dist(n, stand) < wormSafe(n) + 0.3)) continue;
      if (s!.acid.some((a) => dist(a, stand) < ACID_CLEAR)) continue;
      await hold(true); // on the way the own gun keeps the biters off
      const there = await standAt(stand, spot);
      note(`at stand ${there}`);
      if (!there) continue;
      await fend(8, 600);
      await hold(false);
      if (last!.health! / last!.maxHealth < (medium ? RETREAT_MEDIUM : large ? RETREAT_LARGE : RETREAT_BELOW)) return true; // the main loop walks back first
      const r = await h.place(TURRET, spot, { walk: false });
      note(`place ${r.ok ? 'ok' : r.reason}`);
      if (!r.ok) continue;
      const at = r.entity?.position ?? spot;
      mine.push(at);
      await load(at, large ? PER_TURRET_LARGE : target.worm ? PER_WORM : PER_TURRET);
      last = await read();
      note('loaded');
      return true;
    }
    return false;
  };

  const worms = () => known.filter((n) => n.worm);
  const wormSafe = (n: Nest) => (mediumWorm(n) && medium ? WORM_SAFE : wormRange(n) + WORM_SAFE - 25);
  /** Inside a worm's range, or in acid. */
  const unsafe = (p: Pos) => worms().some((n) => dist(n, p) < wormSafe(n)) || s!.acid.some((a) => dist(a, p) < ACID_CLEAR - 1);
  /** Looks until the body stands still: a released key takes effect late. */
  const settle = async () => {
    let c = await look();
    for (let i = 0; i < 8; i++) {
      const p = c.position;
      await sleep(120);
      c = await look();
      if (dist(p, c.position) < 0.05) break;
    }
    return c.position;
  };
  /** Brings the body to a place that is safe and from which the spot can be clicked; false when it does not get there. */
  const standAt = async (stand: Pos, spot: Pos): Promise<boolean> => {
    for (let i = 0; i < 7; i++) {
      const me = await settle();
      if (!unsafe(me) && dist(me, spot) <= HAND_REACH - 0.05) return true;
      if (dist(me, stand) > 4) { await h.walkTo(stand, 2, 8000, 4, false); continue; }
      for (const [d, key] of [[stand.x - me.x, stand.x > me.x ? 'move-right' : 'move-left'], [stand.y - me.y, stand.y > me.y ? 'move-down' : 'move-up']] as const) {
        if (Math.abs(d) > 0.2) await h.tap(key, Math.max(30, Math.round(Math.abs(d) / SPEED * 1000)));
      }
    }
    return false;
  };
  /** Between two steps of handiwork: out of acid and worm range, and shoot what bites. Leaves the shoot key up. */
  const guard = async () => {
    const c = await look();
    if (unsafe(c.position)) { await hold(true); await h.walkTo(towards(c.position, home, 4), 1, 3000, 4, false); note('stepped back'); }
    if (last!.enemies.some((e) => e.kind === 'unit' && e.distance <= 10)) await fend(10, 300);
    await hold(false);
  };

  /** Shoots what charges until nothing that moves is within `tiles` for `calmMs`, at most 12 s: nothing is built under teeth. */
  const fend = async (tiles: number, calmMs: number, floor = GIVE_UP_BELOW) => {
    await hold(true);
    const until = Math.min(now() + 12_000, Math.max(latest(), now() + calmMs));
    for (let calm = 0; calm < calmMs && now() < until; ) {
      const c = await look();
      if (c.health! / c.maxHealth < floor) break;
      calm = c.enemies.some((e) => e.kind === 'unit' && e.distance <= tiles) ? 0 : calm + WAIT_MS;
      await sleep(WAIT_MS);
    }
  };
  /** After a stop by chat: out of reach behind the own turrets, or home when none stands, shooting what follows. */
  const retreat = async (start: Pos) => {
    await h.closeMap(); // a window left open would keep the body from walking
    await h.closeGui();
    const me = (await look()).position;
    let to = start;
    if (mine.length) {
      const near = (p: Pos) => Math.min(...known.map((n) => dist(n, p)));
      const rear = mine.reduce((a, b) => (near(b) > near(a) ? b : a));
      let d = BEHIND;
      while (d < dist(rear, start) && worms().some((n) => dist(n, towards(rear, start, d)) <= wormRange(n) + 1)) d += 2;
      if (d < dist(rear, start)) to = towards(rear, start, d);
    }
    if (dist(me, to) > 2) {
      const r = await go(to, 1, latest(), { foes: allNests, ...(mine.length ? {} : { fight: 'all' }) }); // to the turrets without a stop
      if (r.end !== 'there') throw new Error(notBack(r));
    }
    await fend(mine.length ? 12 : HOME_CLEAR, HOME_CALM_MS, 0);
    reason += mine.length ? '; you stepped back behind your turrets' : '; you walked back to where you started';
  };
  /** Every way out of a call ends here: out of the reach of every worm that still lives plus 1 tile, to the clear place
   *  nearest home. Uses the hands and the reads alone: a stopped call may not look(). */
  const stepOut = async () => {
    const until = now() + STEP_OUT_MS;
    for (let i = 0; i < 8 && now() < until; i++) {
      const c = last = await read();
      if (c.health === null) return;
      const me = c.position;
      if (!worms().some((n) => dist(n, me) <= wormRange(n) + 1)) return;
      const clear = (p: Pos) => worms().every((n) => dist(n, p) > wormRange(n) + 2);
      let to: Pos | undefined;
      for (let d = 2; d <= 80 && !to; d += 2)
        to = Array.from({ length: 24 }, (_, k) => towards(me, { x: me.x + 1, y: me.y }, d, 15 * k)).filter(clear).sort((a, b) => dist(a, home) - dist(b, home))[0];
      if (!to) return;
      await hold(true).catch(() => {}); // shooting what follows
      await hands.walkTo(to, 0.5, Math.max(1, until - now()), 4, false);
    }
  };
  /** The nest to take next: the outermost, worms before spawners. */
  const outermost = (from: Pos) => [...nests].sort((a, b) => (dist(a, from) - (mediumWorm(a) ? 30 : a.worm ? 12 : 0)) - (dist(b, from) - (mediumWorm(b) ? 30 : b.worm ? 12 : 0)))[0];
  const middle = (list: Pos[]): Pos => ({ x: list.reduce((n, p) => n + p.x, 0) / list.length, y: list.reduce((n, p) => n + p.y, 0) / list.length });
  /** Behind a group, seen from the nest. */
  const behindGroup = (group: Pos, from: Pos, by = POST) => towards(group, { x: 2 * group.x - from.x, y: 2 * group.y - from.y }, by);
  /** Loaded turrets put down now, towards `ahead`: a few magazines each first so that all shoot soon, then the rest. */
  const group = async (at: Pos, ahead: Pos, k: number, full: number, late = false): Promise<Pos[]> => {
    const a = Math.atan2(ahead.y - at.y, ahead.x - at.x), put: Pos[] = [];
    let refused = 0;
    noRoom = false;
    for (let i = 0; i < 12 && put.length < k && (late || !timeUp()); i++) {
      stopped();
      const c = await look();
      if (c.health! / c.maxHealth < GIVE_UP_BELOW || c.magazines + c.spare <= GUN_RESERVE) break; // no turret that cannot be loaded
      const side = [0, 2.5, -2.5, 5, -5, 7.5, -7.5, 10, -10, 0, 2.5, -2.5][i]!, forward = i > 8 ? 5 : 2.5;
      const spot = { x: Math.round(at.x + Math.cos(a) * forward - Math.sin(a) * side), y: Math.round(at.y + Math.sin(a) * forward + Math.cos(a) * side) };
      await hold(false);
      const r = await h.place(TURRET, spot);
      note(`group ${r.ok ? 'ok' : r.reason}`);
      if (!r.ok) {
        if (++refused >= NO_ROOM && !put.length) { noRoom = true; break; }
        continue;
      }
      refused = 0;
      const t = r.entity?.position ?? spot;
      mine.push(t);
      put.push(t);
      await loadSome(t, FIRST_LOAD);
    }
    for (const t of put) {
      const c = await look();
      if (c.health! / c.maxHealth < RETREAT_LARGE || (await ammo()) <= GUN_RESERVE) break;
      await hold(false);
      await loadSome(t, full - FIRST_LOAD);
    }
    return put;
  };
  /** Behind the group, shooting, until what came is dead. */
  const takeCharge = async (turrets: Pos[], from: Pos) => {
    await hold(true);
    await h.walkTo(behindGroup(middle(turrets), from), 1, 8000, 4, false);
    await calm(CROWD_NEAR);
  };
  /** Picks own turrets up, the farthest from `target` first, until the bag holds `want`; `keep` stay. */
  const takeUp = async (target: Pos, want: number, keep: Pos[] = []) => {
    const failed: Pos[] = [];
    for (let i = 0; i < 16 && (await bag(TURRET)) < want; i++) {
      const c = await look();
      if (c.health! / c.maxHealth < GIVE_UP_BELOW) return;
      const t = mine.filter((u) => !keep.includes(u) && !failed.includes(u) && !worms().some((w) => dist(u, w) <= wormRange(w) + 1)).sort((a, b) => dist(b, target) - dist(a, target))[0];
      if (!t) return;
      if (await pickUp(t)) back--; else failed.push(t); // carried on, not brought home
    }
  };
  /** A crowd and no cover: a group right here, the charge, then group by group towards `dest`, turrets first. */
  const meet = async (dest: Pos, ahead: Pos) => {
    let c = await look();
    if (c.magazines + c.spare <= GUN_RESERVE) { reason = 'broke off: out of spare magazines'; return; }
    const many = biters(c) >= CROWD_MANY, want = many ? CROWD_GROUP : 3;
    await takeUp(c.position, Math.min(want, HOP_GROUP));
    const k = Math.min(want, await bag(TURRET));
    if (!k) { await fend(CROWD_NEAR, 900); return; }
    note(`crowd ${biters(c)}: group of ${k} here`);
    let front = await group((await look()).position, nearestBiter(last!)?.nearest ?? ahead, k, large ? GROUP_LOAD : PER_TURRET);
    if (!front.length) { if (noRoom) await shift(); return; }
    await takeCharge(front, ahead);
    while (many && hops < HOPS && !timeUp()) {
      c = await look();
      const at = middle(front);
      if (dist(at, dest) <= HOP || c.health! / c.maxHealth < RETREAT_LARGE || (await ammo()) <= GUN_RESERVE) break;
      hops++;
      await takeUp(ahead, HOP_GROUP, front);
      const n = Math.min(HOP_GROUP, await bag(TURRET));
      if (!n) break;
      const next = towards(at, dest, HOP);
      await hold(true);
      await h.walkTo(towards(next, at, 3), 1, 6000, 4, false);
      const put = await group(towards(next, at, 3), ahead, n, large ? GROUP_LOAD : PER_TURRET);
      if (!put.length) break;
      front = put;
      await takeCharge(front, ahead);
    }
  };
  /** The nearest own turret group between here and home; undefined when none is known. */
  const groupOnTheWay = (me: Pos, start: Pos, ahead: Pos): Pos[] | undefined => {
    const all = [...mine, ...seenTurrets, ...(o.own ?? []).filter((t) => !seenTurrets.length || dist(t, me) > 30)];
    const way = all.filter((t) => dist(t, me) <= REFUGE_REACH && !empty.has(turretKey(t)) && dist(t, ahead) >= dist(me, ahead) - 5 && dist(t, start) <= dist(me, start) + 8).sort((a, b) => dist(a, me) - dist(b, me));
    for (const first of way) {
      const near = way.filter((t) => dist(t, first) <= 10);
      const own = near.filter((t, i) => near.findIndex((u) => dist(u, t) < 1) === i);
      if (own.length >= REFUGE_MIN) return own;
    }
    return undefined;
  };
  /** Draws biters and runs home to a turret group that kills them. False when there is no group and none can be set.
   *  The group is first made up to LURE_TURRETS from the bag: 8 turrets did not hold 60 biters arriving at once. */
  const lure = async (start: Pos, ahead: Pos): Promise<boolean> => {
    let c = await look();
    let cover = groupOnTheWay(c.position, start, ahead);
    if (!cover) {
      const k = Math.min(CROWD_GROUP, await bag(TURRET));
      if (k < REFUGE_MIN || c.magazines + c.spare <= GUN_RESERVE) return false;
      cover = await group(c.position, nearestBiter(c)?.nearest ?? ahead, k, GROUP_LOAD);
      if (noRoom) { await shift(); return true; }
      if (cover.length < REFUGE_MIN) return false;
    }
    const post = behindGroup(middle(cover), ahead, LURE_POST);
    if (c.health! / c.maxHealth < RETREAT_LARGE) { // too hurt to draw: wait behind the group
      await go(post, 1.5, now() + BACK_MS, { foes: allNests });
      await calm(CROWD_NEAR);
      await sleep(REFILL_MS);
      return true;
    }
    const more = Math.min(LURE_TURRETS - cover.length, await bag(TURRET));
    if (more > 0) {
      await go(post, 1.5, now() + BACK_MS, { foes: allNests });
      cover = [...cover, ...await group(post, ahead, more, LURE_LOAD)];
    }
    lures++;
    await hold(true);
    for (let i = 0; i < 16; i++) {
      c = await look();
      const b = nearestBiter(c);
      if (!b || b.distance <= DRAW_AT || c.health! / c.maxHealth < RETREAT_LARGE) break;
      const next = towards(c.position, b.nearest, Math.min(DRAW_STEP, b.distance - DRAW_AT + 2));
      if (unsafe(next) || dist(next, post) > REFUGE_REACH) break; // never farther out than the way back allows
      await h.walkTo(next, 0.5, 4000, 4, false);
      // Standing a moment: biters that close in by themselves have seen us, and that is enough of them.
      const before = nearestBiter(await look());
      await sleep(DRAW_WAIT_MS);
      const after = nearestBiter(await look());
      if (before && after && before.distance - after.distance >= COMING) break;
    }
    note(`lure ${lures}: ${biters(last!)} seen, back to ${cover.length} turrets`);
    const home = await go(post, 1.5, now() + BACK_MS, { foes: allNests });
    note(`lure home ${JSON.stringify(home)} post ${Math.round(post.x)},${Math.round(post.y)}`);
    await calm(CROWD_NEAR);
    for (const t of cover.filter((t) => mine.includes(t))) { if ((await ammo()) <= LARGE_AMMO_MIN) break; await hold(false); await load(t, 5); }
    return true;
  };
  /** Out of time with biters near: behind standing loaded turrets, or a group set here, until it is quiet or for a short while. */
  const coverUp = async (start: Pos) => {
    const c = await look(), b = nearestBiter(c), ahead = outermost(start) ?? o.target;
    if (!b || b.distance > HOME_CLEAR || c.health! / c.maxHealth < GIVE_UP_BELOW) return;
    let cover = groupOnTheWay(c.position, start, ahead);
    if (!cover) cover = await group(c.position, b.nearest, Math.min(CROWD_GROUP, await bag(TURRET)), large ? GROUP_LOAD : PER_TURRET, true);
    if (!cover.length) return;
    note('out of time: behind cover');
    await hold(true);
    await h.walkTo(behindGroup(middle(cover), ahead, LURE_POST), 1.5, 8000, 4, false);
    await calm(CROWD_NEAR, COVER_MS);
  };
  /** To the staging point in legs, looking after each: a worm's size shows only on screen, and a big one ends the job here.
   *  A crowd above the measured number is drawn off first; any crowd is met behind turrets. */
  const around = o.around ?? (async (from: Pos, to: Pos): Promise<Nest[]> => {
    const a = searchArea(from, to);
    return (await readThreats(h.bridge, h.name, { left_top: { x: a.x0, y: a.y0 }, right_bottom: { x: a.x1, y: a.y1 } })).nests;
  });
  const wayRound = async (from: Pos, to: Pos, foes: Pos[], over: () => void): Promise<Way & { keeps?: number }> => {
    if (o.way) return o.way(from, to, foes);
    const block = readBlock(h.bridge, h.name);
    return findSafeWay((x, y) => { over(); return block(x, y); }, from, to, 2, foes);
  };
  const said = (e: unknown) => (e as Error).message;
  const readChart = async (from: Pos, to: Pos) => {
    if (chart) return;
    try { chart = await around(from, to); } catch (e) { stopped(); tell(`the map could not be read for nests on the way (${said(e)}): only those known before and seen were kept clear of`); }
  };
  const allNests = () => mergeNests(chart ?? [], known);
  /** The known nests that are not the base to clear. */
  const otherNests = () => { const all = allNests(), base = linkedBase(all, o.target, nests); return all.filter((n) => !base.some((m) => sameNest(m, n))); };
  /** A nest the straight line comes nearer to than KEEP and than its ends are. */
  const inTheWay = (from: Pos, to: Pos, foes: Nest[]) => foes.find((n) => fromLine(n, from, to) < Math.min(KEEP[0]!, dist(n, from) - 2, dist(n, to) - 2));
  /** The search for a way, with looks beside it; attackers are met meanwhile. Throws when it fails or takes over PLAN_MS. */
  const search = async (from: Pos, to: Pos, foes: Nest[], fight?: Going['fight']): Promise<Way & { keeps?: number }> => {
    const until = now() + PLAN_MS, over = () => { if (now() >= until) throw new Error(`it took over ${PLAN_MS / 1000} s`); };
    let got: { way?: Way & { keeps?: number }; error?: unknown } | undefined;
    const work = wayRound(from, to, foes, over).then((way) => { got = { way }; }, (error: unknown) => { got = { error }; });
    for (;;) {
      await Promise.race([work, sleep(LOOK_MS)]);
      if (got) break;
      const c = await look();
      if (fight && attacked(c)) await repel(fight); else over();
    }
    if (got.error) throw got.error;
    return got.way!;
  };
  let spareUntil = -Infinity;
  const attacked = (c: Combat) => { const b = nearestBiter(c); return !!b && b.distance <= CROWD_NEAR && now() >= spareUntil; };
  /** Attackers on a walk are met standing: with the gun, a crowd from behind turrets, which come along again afterwards. */
  const repel = async (how: 'gun' | 'all') => {
    const c = last!, b = nearestBiter(c)!, before = [...mine];
    note(`attacked by ${biters(c)}`);
    await hold(true);
    if (how === 'all' && biters(c) >= CROWD_MANY && c.magazines + c.spare > GUN_RESERVE && !c.turrets.some((t) => t.loaded && dist(t, c.position) <= COVERED)) {
      const put = await group(c.position, b.nearest, Math.min(CROWD_GROUP, await bag(TURRET)), PER_TURRET, true);
      if (put.length) { await takeCharge(put, b.nearest); await takeUp(b.nearest, Infinity, before); }
    }
    await fend(CROWD_NEAR, 900, approaching ? GIVE_UP_BELOW : 0);
    if (attacked(last!)) spareUntil = now() + SPARE_MS;
  };
  /** The way less its last `tiles`. */
  const shorten = (from: Pos, points: Pos[], tiles: number): Pos[] => {
    const out = [...points];
    for (let left = tiles; left > 0 && out.length; ) {
      const b = out.pop()!, a = out.at(-1) ?? from, d = dist(a, b);
      if (d > left) out.push(towards(b, a, left));
      left -= d;
    }
    return out;
  };
  /**
   * A walk to `goal` round water, walls and nests. A short one with nothing in the way goes straight; else, and when the straight one
   * fails, the way is searched once and followed point by point. A look every LOOK_MS: attackers are met, a nest it comes too
   * near to means a new search, and standing still for STILL_MS or two failures at one place end it.
   */
  const go = async (goal: Pos, tolerance: number, until: number, g: Going): Promise<Went> => {
    const trail: Pos[] = [];
    let points: Pos[] | undefined, whole = true, keep = Infinity, plans = 0, shies = 0, plan = !!g.plan, gained = false, why: string | undefined, newAt = now();
    const cover = (p: Pos) => { if (trail.some((q) => dist(p, q) < NEW_GROUND)) return; trail.push({ ...p }); newAt = now(); gained = true; };
    /** Time that is not walking. */
    const aside = async <T>(work: () => Promise<T>): Promise<T> => { const t = now(); try { return await work(); } finally { newAt += now() - t; } };
    if (dist(last?.position ?? (await look()).position, goal) > READ_FROM) await readChart(last!.position, goal);
    for (;;) {
      const c = await look(), me = c.position;
      cover(me);
      if (dist(me, goal) <= tolerance) return { end: 'there' };
      if (g.ends?.(c)) return { end: 'ended' };
      if (now() >= until) return { end: 'time', why: 'the time is over' };
      if (g.fight && attacked(c)) { await aside(() => repel(g.fight!)); continue; }
      if (points && !points.length) { if (whole) return { end: 'there' }; points = undefined; plan = true; }
      if (!points) {
        const foes = g.foes(), near = inTheWay(me, goal, foes);
        points = [goal]; whole = true; keep = Infinity;
        if (plan || near || dist(me, goal) > FAR) {
          if (++plans > MAX_PLANS) return { end: 'stuck', why: why ?? 'no way found' };
          const between = near && `a nest at ${Math.round(near.x)},${Math.round(near.y)} is in the way`;
          let way: Way & { keeps?: number } | undefined;
          try { way = await aside(() => search(me, goal, foes, g.fight)); } catch (e) {
            stopped();
            if (last?.health === null || chatted && e instanceof ChatStop) throw e;
            if (between) return { end: 'nests', why: `${between}, and a way round it could not be searched (${said(e)})` };
            tell(`the way could not be searched (${said(e)}): it walked straight`);
          }
          note(`way ${way ? (way.ok ? `${way.points.length} points${way.keeps ? ` keeping ${way.keeps}` : ''}` : `none${way.foes ? ' past nests' : ''}`) : 'not searched'}`);
          if (way?.ok) {
            if (way.keeps && g.strict) return { end: 'nests', why: between };
            if (way.keeps) tell(`the way passed within ${KEEP[0]} tiles of a nest, keeping ${way.keeps}: there was no other`);
            const end = way.points.at(-1);
            keep = (way.keeps ?? KEEP[0]!) - 3;
            whole = !end || dist(end, goal) <= 4; // a far goal is planned in stages
            points = whole ? [...way.points.slice(0, -1), goal] : [...way.points];
          } else if (way && (near || way.foes)) {
            if (near || g.strict) return { end: 'nests', why: between ?? 'nests are in the way' };
          } else if (way && !way.ok && way.near && way.near.points.length && way.near.gap <= STAGE_NEAR) points = [...way.near.points];
          else if (way && !way.ok) why ??= way.closed ? 'walled in' : 'the known map shows no way';
          if (whole && g.less) points = shorten(me, points, g.less);
          plan = gained = false;
          continue;
        }
        if (whole && g.less) points = shorten(me, points, g.less);
        if (!points.length) continue;
      }
      // Pushed on past a corner by a fight: it is not gone back to.
      if (points.length > 1 && dist(me, points[1]!) < dist(points[0]!, points[1]!) && !inTheWay(me, points[1]!, g.foes()) && dist(me, points[0]!) < NEW_GROUND) points.shift();
      await hold(true);
      const r = await watched(points[0]!, points.length > 1 ? 1.2 : tolerance, Math.max(1, until - now()), 4, false, (x) => {
        cover(x.position);
        if (now() >= until || g.ends?.(x)) return 'ended';
        if (g.fight && attacked(x)) return 'attacked';
        if (now() - newAt >= STILL_MS) return 'still';
        const shy = (n: Nest) => Math.min(Math.max(SHY, n.worm ? wormRange(n) + 3 : 0), keep, dist(n, me) - 2, dist(n, goal) - 2);
        return shies < MAX_SHIES && g.foes().some((n) => dist(n, x.position) < shy(n)) ? 'nest' : undefined;
      });
      cover(last!.position);
      if (r.ok) { points.shift(); continue; }
      if (r.cut === 'nest') { note('too near a nest: another way'); shies++; points = undefined; plan = true; continue; }
      if (r.cut === 'ended' || r.cut === 'attacked') continue;
      if (r.cut === 'still') return { end: 'stuck', why: why ?? `no new ground in ${STILL_MS / 1000} s` };
      why = r.reason;
      note(`leg ${why}`);
      if (plans && !gained) return { end: 'stuck', ...(why ? { why } : {}) };
      points = undefined; plan = true;
    }
  };
  const notBack = (r: Went) => { const p = last!.position; return `could not walk back: stopped at ${Math.round(p.x)},${Math.round(p.y)}, ${r.why ?? 'no way'}`; };
  const approach = async (from: Pos, short: number) => {
    let noCover = false, far = true, fars = 0, best = Infinity, idle = 0, turned = 0, rounded = false, why: string | undefined;
    const fresh = () => { best = Infinity; idle = turned = 0; rounded = false; far = true; };
    const crowded = (c: Combat) => { const b = nearestBiter(c); return !!b && b.distance <= COUNT_AT && biters(c) >= CROWD_MANY; };
    /** The planned walk; it ends for what the loop below acts on. */
    const longWalk = async (to: Pos, less: number) => {
      const r = await go(to, 2, end, { foes: otherNests, fight: 'all', strict: true, plan: !less, less, ends: (c) => !!reason || !nests.length || !!unfit() || timeUp() || c.health! / c.maxHealth < GIVE_UP_BELOW || crowded(c) });
      note(`long walk ${r.end}`);
      if (r.why) why = r.why;
      if (r.end === 'nests') reason = `broke off: no way to the nest keeps ${KEEP[0]} tiles from the other nests (${r.why}): clear that one first or come from another side`;
      return r.end;
    };
    /** Near enough to the stage place is for stage() to judge. */
    const stuck = () => {
      const p = last!.position;
      if (dist(p, towards(outermost(from), from, short)) <= STAGE_NEAR) return;
      reason = `broke off: did not get to the nest: stuck at ${Math.round(p.x)},${Math.round(p.y)}, no way towards the nest${why ? ` (${why})` : ''}`;
    };
    const here = (await look()).position;
    if (nests.length) await readChart(here, towards(outermost(from), from, short));
    for (let i = 0; i < 60 && nests.length; i++) {
      const c = await look();
      if (reason || unfit()) return;
      if (c.health! / c.maxHealth < GIVE_UP_BELOW) { reason = 'broke off: too hurt'; return; }
      if (timeUp()) { reason = TIME_OVER; return; }
      const me = c.position, ahead = outermost(from), at = towards(ahead, from, short), d = dist(me, at);
      const b = nearestBiter(c), n = biters(c), covered = c.turrets.some((t) => t.loaded && dist(t, me) <= COVERED);
      if (b && (b.distance <= COUNT_AT || d <= 2)) {
        if (!noCover && lures < MAX_LURES && n >= (lures ? LURE_UNTIL : CROWD_MEASURED + 1)) {
          const stood = last!.position;
          luring = true;
          noCover = !(await lure(from, ahead));
          luring = false;
          outLen = Math.max(0, outLen - dist(last!.position, stood)); // the way back up to there is counted again
          if (!noCover) { fresh(); continue; }
        }
        if (!covered && hops < HOPS && ((n >= CROWD_MANY && b.distance <= CROWD_AT) || b.distance <= CROWD_NEAR)) {
          hops++;
          await meet(at, ahead);
          fresh();
          continue;
        }
      }
      // A group drawn to is no longer needed once the crowd is thin: it goes along. So does one met with far from the nest.
      const beside = mine.filter((t) => dist(t, me) <= (d > FAR ? READ_FROM : 15));
      if (beside.length && (d > FAR ? far && !(b && b.distance <= COUNT_AT) : lures && beside.length === mine.length && n < LURE_UNTIL)) await takeUp(ahead, Infinity, mine.filter((t) => !beside.includes(t)));
      if (d <= 2) return;
      if (far && fars < MAX_FARS && !crowded(c) && (d > FAR || inTheWay(me, at, otherNests()))) {
        fars++;
        const got = await longWalk(at, d > FAR ? PRE : 0);
        best = dist(last!.position, at);
        // A walk that found no way counts for the straight legs and the way round: only the turned legs are left.
        idle = got === 'stuck' ? 2 : 0;
        turned = 0;
        rounded = got === 'stuck';
        far = got === 'ended';
        continue;
      }
      if (d <= best - GAIN) { best = d; idle = turned = 0; rounded = false; far = true; }
      await hold(true);
      const sizing = worms().some((w) => !w.name && dist(w, me) < SIZE_SIGHT);
      const leg = sizing ? SHORT_LEG : b ? CROWD_LEG : LEG;
      const free = !(b && b.distance <= CROWD_NEAR), met = (x: Combat) => (free && attacked(x) ? 'attacked' : undefined);
      if (idle < 2) {
        const r = await step(d <= leg ? at : towards(me, at, leg), 1, idle ? RETRY_MS : 8000, 4, false, met);
        if (r.cut === 'attacked') continue;
        if (!r.ok) why = r.reason;
        idle++;
      } else if (turned < TURNS.length) {
        const r = await step(towards(me, at, Math.min(leg, TURNED_LEG, d), TURNS[turned++]), 1, TURNED_MS, 1, false, met);
        if (!r.ok && r.cut !== 'attacked') why = r.reason;
      } else if (!rounded) {
        rounded = true; // round whatever it is, over the known map
        await longWalk(at, 0);
      } else return stuck();
    }
    if (nests.length) stuck();
  };
  /** Waits at the post, shooting, until nothing is coming; false when too hurt to stay. */
  const calm = async (near: number, ms = STAGE_WAIT_MS) => {
    await hold(true);
    const until = now() + ms;
    for (let quiet = 0; quiet < 8 && now() < until; ) {
      const c = await look();
      if (c.health! / c.maxHealth < RETREAT_BELOW) return false;
      quiet = c.enemies.some((e) => e.kind === 'unit' && e.distance <= near) ? 0 : quiet + 1;
      await sleep(WAIT_MS);
    }
    return true;
  };
  /** Draws the crowd onto the group: a few steps forward, and back behind the turrets when it comes. */
  const bait = async (at: Pos, ahead: Nest, home: Pos) => {
    const post = towards(at, home, POST);
    let step = BAIT_STEP;
    for (let i = 0; i < BAITS; i++) {
      const probe = towards(at, ahead, step);
      if (nests.some((n) => dist(n, probe) < BAIT_FROM) || nests.length === 0) break;
      await hold(true);
      await h.walkTo(probe, 1, 6000, 4, false);
      let drew = false;
      for (let t = 0; t < 6 && !drew; t++) {
        const c = await look();
        drew = c.enemies.some((e) => e.kind === 'unit' && e.distance <= BAIT_SEES);
        if (!drew) await sleep(WAIT_MS);
      }
      note(`bait ${i} at ${step}: ${drew ? 'they come' : 'nothing'}, ${last!.enemies.filter((e) => e.kind === 'unit').length} units seen`);
      if (drew) {
        await h.walkTo(post, 1, 6000, 4, false);
        if (!(await calm(BAIT_SEES))) break;
      } else step += BAIT_STEP;
    }
    await h.walkTo(post, 1, 6000, 4, false);
    await calm(12);
  };
  /** The first group: loaded turrets out of worm reach, to take what charges and to fall back on. Says why when none stands:
   *  the body did not get there, every spot was out of reach, or the ground refused. */
  const stage = async (at: Pos, ahead: Nest, home: Pos): Promise<'stood' | 'away' | 'reach' | 'ground'> => {
    const walked = await go(at, 1, now() + 20_000, { foes: otherNests, fight: 'gun' });
    await fend(12, 3000);
    const here = (await look()).position;
    if (dist(here, at) > STAGE_NEAR && !mine.some((t) => dist(t, at) <= 12)) {
      stageWhy ??= walked.why;
      return 'away';
    }
    let refused = 0, unreached = 0;
    const there = mine.filter((t) => dist(t, at) <= 12).length; // a group that came along with a crowd counts
    const k = Math.min((large ? LARGE_GROUP : 3) - there, await bag(TURRET) - (large ? 3 : 2)), a = Math.atan2(ahead.y - at.y, ahead.x - at.x);
    const before = mine.length;
    for (let i = 0; i < k; i++) {
      stopped();
      await guard();
      if (unfit()) return 'stood';
      if (timeUp()) { reason = TIME_OVER; return 'stood'; }
      if (last!.magazines + last!.spare <= GUN_RESERVE) { reason = 'broke off: out of spare magazines'; return 'stood'; }
      const side = [0, 3, -3, 6, -6, 9][i], forward = i ? 2 : 3;
      const spot = { x: Math.round(at.x + Math.cos(a) * forward - Math.sin(a) * side), y: Math.round(at.y + Math.sin(a) * forward + Math.cos(a) * side) };
      await hold(false);
      const r = await h.place(TURRET, spot);
      note(`stage ${r.ok ? 'ok' : r.reason}`);
      if (!r.ok) {
        refused++;
        if (/out of reach|cannot stand/.test(r.reason ?? '')) { unreached++; stageWhy = r.reason; }
        continue;
      }
      mine.push(r.entity?.position ?? spot);
      await load(mine[mine.length - 1], large ? GROUP_LOAD : PER_TURRET);
    }
    if (k > 0 && mine.length === before && !there) return refused && unreached === refused ? 'reach' : 'ground';
    if (large) {
      note('group stands');
      if (lures) await calm(CROWD_NEAR); // what would come has been drawn off already
      else await bait(at, ahead, home);
      for (const t of mine.slice(before)) { if ((await ammo()) <= LARGE_AMMO_MIN / 2) break; await hold(false); await load(t, 5); }
    } else await calm(Infinity);
    note('staged');
    return 'stood';
  };

  let stageWhy: string | undefined;
  /** What the body set out with; a worm's size may show only on arrival. */
  let armed: { c: Combat; brought: number; carried: number; piercing: number } | undefined;
  /** Why this nest is not to be gone on with: too big, or a medium worm and the parts for it were not brought. */
  const unfit = (): string | undefined => {
    const big = tooBig(nests, true);
    if (big || !hasMedium(nests)) return big;
    medium = large = true;
    const lack = armed ? lacking(armed.c, armed.brought, nests, !!o.again, armed.carried, false, armed.piercing) : [];
    return lack.length ? `broke off: a medium-worm-turret there and you lack: ${lack.join('; ')}` : undefined;
  };
  const TIME_OVER = 'broke off: the time is over; call clear_nest again to go on with what is left';
  /** What the walk home from here takes, by the way out as it was walked. */
  const homeMs = () => {
    const d = began && last ? dist(last.position, began) : 0;
    return d <= 3 ? 0 : (approaching ? Math.max(d, outLen) : d * winding) / SPEED * 1000 * HOME_SPARE + Math.min(HOME_EXTRA_MS, d * 100);
  };
  /** The end of the run: the time given is for the way out and the fight, the walk home is added to it. Never taken back
   *  while the body walks home and the estimate shrinks. */
  let added = 0;
  const runEnd = () => end + (added = Math.max(added, Math.min(HOME_MAX_MS, homeMs())));
  /** Only a walk home estimated at over HOME_MAX_MS shortens the fight. */
  const timeUp = () => now() >= end - PACK_SECONDS * 1000 - Math.max(0, homeMs() - HOME_MAX_MS);
  /** No walk or fight goes on after this: a late one still comes home before the tool's deadline. */
  const latest = () => runEnd() + LATE_MS;
  /** Where no turret goes down: shoot what is near and try other ground towards home; after a few such moves end the call. */
  const shift = async () => {
    await fend(CROWD_NEAR, 600);
    if (shifts >= MAX_SHIFTS) { reason = `broke off: the ground takes no turret here or at ${MAX_SHIFTS} places nearer home (water, cliffs, trees or rocks in the way): go at the nest from another side`; return; }
    shifts++;
    const me = (await look()).position;
    note('no room here: other ground');
    await hold(true);
    await h.walkTo(dist(me, home) <= SHIFT ? home : towards(me, home, SHIFT), 1, 6000, 4, false);
  };

  let zoomed = 0, home: Pos = o.target, began: Pos | undefined, large = false, brought = 0;
  const end = now() + Math.min(o.maxSeconds, MAX_CLEAR_SECONDS) * 1000;
  try {
    await h.closeMap();
    await h.closeGui();
    let c = await look();
    const start = home = began = c.position;
    let refill = now() + REFILL_MS, quiet: number | undefined, extra = 0, targetKey = '', resting = false;
    const big = tooBig(nests, true);
    const carried = await bag(TURRET);
    brought = carried + mine.length;
    armed = { c, brought, carried, piercing: (await bag(PIERCING)) + (c.ammo === PIERCING ? c.magazines : 0) };
    const lack = lacking(c, brought, nests, !!o.again, carried, false, armed.piercing);
    large = isLarge(nests) || forMedium(nests);
    medium = forMedium(nests);
    if (big) reason = big;
    else if (lack.length) reason = `not started, you lack: ${lack.join('; ')}`;
    else {
      for (let i = 0; i < 2 && c.selectedSlot !== c.loadedSlot && !(c.gun && c.magazines); i++) { await h.tap('Tab'); await sleep(200); c = await look(); }
      while (zoomed < MAX_NOTCHES && (s!.box.y2 - s!.box.y1) / 2 < SEE_HALF) { await h.wheel(-1); zoomed++; await sleep(150); c = await look(); }
      const half = (s!.box.y2 - s!.box.y1) / 2;
      if (half < SEE_HALF) throw new Error(`not started: the screen shows only ${Math.round(half)} tiles up and down zoomed out, a medium worm would be seen too late`);
      await approach(start, large ? LARGE_STAGE_AT : STAGE_AT);
      winding = Math.min(3, Math.max(1, outLen / Math.max(1, dist(last!.position, start))));
      approaching = false;
      note(`way out ${Math.round(outLen)}`);
      if (!reason && nests.length && !unfit()) {
        const first = outermost(start);
        const failed: ('away' | 'reach' | 'ground')[] = [];
        for (const turn of SIDES) {
          if (reason) break;
          const got = await stage(towards(first, start, large ? LARGE_STAGE_AT : STAGE_AT, turn), first, start);
          if (got === 'stood') break;
          failed.push(got);
        }
        if (failed.length === SIDES.length) {
          const p = last!.position, where = `${Math.round(p.x)},${Math.round(p.y)}`, said = stageWhy ? ` (${stageWhy})` : '';
          const ground = failed.filter((f) => f === 'ground').length;
          reason ||= ground === SIDES.length ? 'broke off: the ground takes no turret on any of three sides of the nest (water, cliffs, trees or rocks in the way): it needs clear ground, or go at it from another place'
            : ground ? `broke off: the ground takes no turret on ${ground} of three sides of the nest, and the others could not be reached from ${where}${said}`
            : failed.includes('reach') ? `broke off: every spot for the first turrets is out of reach from ${where}${said}`
            : `broke off: did not get to a place for the first turrets: stopped at ${where}${said}`;
        }
      }
      for (; !reason;) {
        c = await look();
        const me = c.position, hurt = c.health! / c.maxHealth;
        const bigNow = unfit();
        if (bigNow) { reason = bigNow; break; }
        const movers = c.enemies.filter((e) => e.kind !== 'turret' && e.kind !== 'unit-spawner' && e.distance <= 20);
        if (!nests.length) {
          if (movers.length) { quiet = undefined; await hold(true); await sleep(WAIT_MS); if (now() < end - PACK_SECONDS * 500) continue; }
          quiet ??= now();
          if (now() - quiet < QUIET_MS) { await sleep(WAIT_MS); continue; }
          cleared = true; reason = 'the nest is destroyed';
          break;
        }
        if (hurt < GIVE_UP_BELOW) { reason = 'broke off: too hurt'; break; }
        if (large && lost * 2 >= brought) { reason = `broke off: ${lost} of your ${brought} turrets are lost`; break; }
        if (c.loadedSlot === null) { reason = 'broke off: your gun is out of ammunition'; break; }
        if (timeUp()) { reason = TIME_OVER; break; }
        // The outermost first: nothing else then reaches the place we work from.
        const nearest = outermost(start);
        const inRange = worms().find((n) => dist(n, me) < wormSafe(n) - 0.6);
        const key = `${nearest.x},${nearest.y}`;
        if (key !== targetKey) { targetKey = key; extra = 0; refill = now() + REFILL_MS; }
        if (hurt < (medium ? RETREAT_MEDIUM : large ? RETREAT_LARGE : RETREAT_BELOW)) resting = true;
        else if (hurt > (medium ? BACK_MEDIUM : 0.7)) resting = false;
        if (resting) {
          await hold(true);
          const safe = towards(nearest, mine[0] && dist(mine[0], nearest) > dist(me, nearest) ? mine[0] : start, 32);
          if (large && mine.length) { // behind the rearmost turret, where the others shoot what follows
            const rear = mine.reduce((a, b) => (dist(b, nearest) > dist(a, nearest) ? b : a));
            let by = POST; // hurt: out of every worm's reach, not only far enough to build from
            while (by < 30 && worms().some((n) => dist(n, towards(rear, start, by)) < wormRange(n) + 1)) by += 2;
            const post = towards(rear, start, by);
            if (dist(me, post) > 2) await h.walkTo(post, 1, 6000, 4, false); else await sleep(WAIT_MS);
          } else if (dist(me, nearest) < 28) await h.walkTo(safe, 2, 5000, 4, false); else await sleep(WAIT_MS);
          continue;
        }
        note('loop');
        if (inRange) { // out of the worm's reach first
          await hold(true);
          await h.walkTo(towards(inRange, start, wormSafe(inRange) + 2.4), 1, 4000, 4, false);
        }
        const covering = mine.filter((t) => dist(t, nearest) <= COVER);
        if (covering.length < (mediumWorm(nearest) ? WANT_MEDIUM : large ? WANT_LARGE : WANT) + extra) {
          let have = await bag(TURRET), reused = false;
          if (!have) { // leapfrog: take one that covers nothing any more
            const idle = mine.filter((t) => !nests.some((n) => dist(t, n) <= COVER)).sort((a, b) => dist(b, nearest) - dist(a, nearest))[0];
            if (idle) { await hold(false); if (await pickUp(idle)) { have = 1; reused = true; } }
          }
          if (have && (await ammo()) > GUN_RESERVE) {
            if (await putDown(nearest, start) /* from the side we came from: what is behind us is clear */) { if (reused) back--; refill = now() + REFILL_MS; continue; }
            if (!covering.length) { reason = 'broke off: no free spot for a turret in range of the nest'; break; }
          } else if (!covering.length) { reason = have ? 'broke off: out of spare magazines' : 'broke off: no turrets left'; break; }
        }
        await hold(true);
        if (now() >= refill) {
          await hold(false);
          for (const t of covering) await load(t, large ? 4 : 6);
          if (extra < 2) extra++; // it is not dying: one more turret
          refill = now() + REFILL_MS;
          continue;
        }
        await sleep(WAIT_MS);
      }
      if (reason === TIME_OVER) await coverUp(start);
      // Pack up: everything that can be fetched without walking into a worm.
      await hold(false);
      if (!reason.startsWith('too hurt') && last!.health! / last!.maxHealth >= GIVE_UP_BELOW) {
        const skip: Pos[] = [], failed: Pos[] = []; // a second try for each
        for (let i = 0; i < 16 && now() < runEnd() - homeMs(); i++) {
          c = await look();
          if (c.health! / c.maxHealth < GIVE_UP_BELOW) break;
          if (c.enemies.some((e) => e.kind === 'unit' && e.distance <= 10)) { await fend(10, 300); await hold(false); }
          const t = mine.filter((u) => !skip.includes(u) && !worms().some((w) => dist(u, w) <= wormRange(w) + 1)).sort((a, b) => dist(a, c.position) - dist(b, c.position))[0];
          if (!t) break;
          if (!(await pickUp(t))) (failed.includes(t) ? skip : failed).push(t);
        }
      }
      // Home, shooting what follows.
      if (dist((await look()).position, start) > 3) {
        const r = await go(start, 3, Math.max(end, Math.min(now() + homeMs(), latest())), { foes: allNests, fight: 'all' });
        if (r.end !== 'there') reason += `; ${notBack(r)}`;
      }
      await fend(HOME_CLEAR, HOME_CALM_MS, 0); // whatever the health: letting go of the gun saves nothing
    }
    if (waiting && !chatted) { chatted = true; reason += '; a chat line is waiting'; }
  } catch (e) {
    reason = (e as Error).message;
    if (e instanceof ChatStop && began) {
      try { await retreat(began); } catch (again) { reason += `; ${(again as Error).message}`; }
    }
  } finally {
    // cleanup: these still go through after a chat or death stop, which blocks all other input
    await cleanup(async () => {
      // an open window would keep the body from walking
      await h.closeMap().catch(() => {});
      await h.closeGui().catch(() => {});
      await stepOut().catch((e: unknown) => tell(`it could not walk out of worm reach (${(e as Error).message})`));
    }, STEP_OUT_MS + 5000);
    await cleanup(async () => {
      if (held) {
        try { await h.key(SHOOT_KEY, false); } catch { await h.releaseAll().catch(() => {}); }
      }
      // an open window would take the wheel and scroll instead of zooming
      await h.closeMap().catch(() => {});
      await h.closeGui().catch(() => {});
      await h.clearCursor().catch(() => {});
      if (zoomed) await h.wheel(zoomed).catch(() => {});
    }, 10_000);
  }
  try { last = await read(); } catch { /* keep the last read */ }
  let remains: ClearResult['remains'];
  if (last && last.health === null && alive) {
    remains = { x: Math.round(alive.position.x), y: Math.round(alive.position.y), turrets: Math.max(0, brought - mine.length - lost), magazines: alive.magazines + alive.spare };
    reason += `; your remains lie at ${remains.x}, ${remains.y} with the ${remains.turrets} gun-turret and ${remains.magazines} magazines you carried`;
  }
  if (told.length) reason += `; ${told.join('; ')}`;
  if (mine.length) reason += `; ${mine.length} of your turrets still stand at ${mine.map((t) => `${Math.round(t.x)}, ${Math.round(t.y)}`).join(' and ')}: fetch them, with the magazines in them, when it is safe`;
  else if (chatted) reason += '; none of your turrets were left out';
  return {
    ok: cleared, cleared, reason,
    spawners_left: nests.filter((n) => !n.worm).length, worms_left: nests.filter((n) => n.worm).length,
    health: last?.health == null ? null : Math.round(last.health),
    turrets_back: back, turrets_lost: lost, magazines_left: last ? last.magazines + last.spare : 0,
    left_standing: mine,
    ...(remains ? { remains } : {}),
    ...(chatted ? { interrupted: 'chat' as const } : {}),
  };
}
