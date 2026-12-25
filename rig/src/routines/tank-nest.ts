// Clear a small biter nest from inside a tank with a block of gun turrets behind it (docs/nests.md, tank and block). The block goes
// down out of every worm's reach on a side of the nest with room (tank-room.ts); the tank drives out between its turrets, shoots while it turns
// 28 tiles from the target, never standing out there, and comes back between them when a crowd follows or its health is low. The model only names the nest: everything here is code.
// The hands are tank.ts (gun, driving, repair) and Player (turrets placed, loaded and picked up from the seat).
import { cleanup, inputStop, rest, Cancelled, type StopReason } from '../cancel.ts';
import { readCombat } from '../combat.ts';
import { enter, leave, parkedNear, peopleNear, readVehicle, turnRound, type Parked, type Vehicle } from '../drive.ts';
import { planDrive, readGround, smooth, speedFor, speeds, STOPPING, TANK, type Drive, type Way } from '../drive-path.ts';
import { ENEMY_CLOSE, OUT_TILES, type Player } from '../player.ts';
import { noteKinds } from '../refuge.ts';
import { query, type Pos } from '../senses.ts';
import { face, faceWay, GUN_NAMES, unstick, type Tried, loadTank, MAGAZINE, readSight, readTank, repairTank, SHELL, shootFrom, shootWhileDriving, shuttle, wideView, type Loaded, type FuelItem, type Mended, type Rode, type Fired, type Sight, type TankState } from '../tank.ts';
import { BLOCK, type ReadBlock } from '../wayfind.ts';
import { aside, behindOf, clearOf, drivable, HALF, inside, lanesTo, loopIn, type Clear, type Found, type Lane } from './tank-room.ts';
import { ARMOUR, linkedBase, readScreen, TURRET, whatStands, wormRange, type Nest } from './clear-nest.ts';
import { FUELS, FETCH_TILES, spotsFor, carUsers, type CarUser, type DriveToHands } from './drive-to.ts';
import { PACK } from './repair-area.ts';

export const TANK_NEST = { name: 'tank_nest', version: 1 } as const;
/** Seconds of one call; on top comes the way back behind the turrets, with all that is done there. After both nothing more is driven, shot or repaired. */
export const MAX_SECONDS = 420, HOME_SECONDS = 60;
/** A large nest: placing 40 turrets (3 s each), a fight of 450 to 560 s in the lab and picking up, about 15 minutes with the way home. */
export const LARGE_SECONDS = 840;
/** Spawners and worms together (docs/nests.md): up to SMALL the smallest kit; up to PLAIN the tank waits between its turrets; above it waits
 *  behind the block; up to MEDIUM with 20 turrets; up to MOST with 40. */
export const SMALL = 6, PLAIN = 8, MEDIUM = 14, MOST = 30;
export const TURRETS = 20, LARGE_TURRETS = 40, PER_TURRET = 20;
export const turretsFor = (size: number): number => (size > MEDIUM ? LARGE_TURRETS : TURRETS);
export const secondsFor = (size: number): number => (size > MEDIUM ? LARGE_SECONDS : MAX_SECONDS);
/** Sizes with one kit and one kind of block. */
const kitClass = (size: number): number => (size > MEDIUM ? 2 : size > PLAIN ? 1 : 0);
/** Magazines that go to the tank itself at the start. */
const tankMagazines = (size: number): number => (size > MEDIUM ? 500 : size > PLAIN ? 400 : 200);
/** The front rows of a block lie this far before its middle, and the tank flees this far behind the front (above PLAIN). */
const FRONT = 6, BACK_BEHIND = 24;
/** Where the tank stops along the lane to reach all of a 40-turret block from its seat. */
const DEEP_STOPS = [4, 0, -4];
const DEEP_LEAST = 30;
/** Seconds to put one turret down and load it from the seat of the tank (measured: 48 to 69 s for 16 to 20), and of a call without the way there and that (docs/nests.md). */
const PLACE_SECONDS = 4, REST_SECONDS = 160, LARGE_REST_SECONDS = 560;
/** Fewer magazines than this in the machine gun of the tank: it is loaded again between the turrets. */
export const FEW_MAGAZINES = 5;
const RELOAD_MAGAZINES = 100;
/** Fewer own turrets than this left of a block: it holds no crowd any more. */
export const FEWEST = 8;
/** The block stands this far from every known nest, and this far outside the reach of every worm. */
export const OFF_NEST = 58, OFF_REACH = 17;
/** A target farther than this from the block: the block moves. */
export const FAR_TARGET = 82;
/** So many biters within so many tiles, or less health than this: back to the turrets. */
export const CROWD_BACK = 6, CROWD_TILES = 24, BACK_HEALTH = 0.7;
/** Under this the call ends, and up to this it repairs when nothing is near. */
export const END_HEALTH = 0.4, MEND_HEALTH = 0.85;
/** Where it waits for what follows, along the lane from the middle of the block: between the turrets. 13 tiles before them, as at first, spitters
 *  15 tiles off stood out of the turrets' reach and the tank in their acid. The next one is taken when acid has hit it at the last. */
export const STANDS = [-3, -7.5, -12];
/** The lane of the block opens here, and the lane to the nest begins there (its first 9 tiles are the turn at its end). */
const GATE = 9, OUTSIDE = GATE + HALF - 1;
/** So many spitters within so many tiles: back too. They spit from 13 to 16, and a tank in the acid of two kinds gets slow. */
export const SPITTERS_BACK = 3, SPITTER_TILES = 20;
const LANE = 3; // half the lane's width
const SEAT_REACH = 8.3; // tiles from the seat a turret is put down, loaded and picked up
const FIT_TILES = 5; // the block's place may move so much to where the tank comes to a stand
const NEAR = 28; // biters nearer than this are waited for at the turrets
const ENEMIES_NEAR = `enemies within ${OUT_TILES} tiles`; // why it was not repaired
const HEARTBEAT = 500;
const READS = 4, READ_AGAIN_MS = 150; // a look that fails is made again so often
const MAP_LOOKS = 3; // and one at the map: on a machine under load it did not open in time once
const HOME_MS = 25_000, HOME_TRIES = 3; // one drive to the block
const MEND_MS = 15_000; // getting out for a repair and in again, beside the repair itself
const FROM_HOME = 15; // tiles: farther from its block the tank did not get back
const NO_GROUND = 'no free ground to shoot from';
const OTHER_SIDE = 45; // tiles between the old place of the block and the next, when a target cannot be hit from the first
const WAYS_TRIED = 6, SPREAD = 20; // places for the block to which a way is planned; then as many again that lie so far apart
/** No longer way is driven here, neither to the first place nor to another side: beyond the known land lie other nests, and only drive_to turns away from them. */
export const MOST_WAY = 250;
/** So many biters round the tank on the way, with no turrets down: back where it came from. */
export const WAY_CROWD = 10;
const OWN_OFF = 26; // tiles a lane keeps from the others of the same nest
const BESIDE = 2; // so often it drives again to a place it had missed
const MOST_ROUNDS = 40, MOST_FAILS = 6, MOST_SITES = 4;
const NEWS_MS = 1000;
/** A nest that comes on the map this near the way ends the drive for a new one. */
const NEWS_TILES = 45;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const at = (p: Pos) => `${Math.round(p.x)}, ${Math.round(p.y)}`;
type Item = { name: string; count: number };
const count = (inv: Item[], name: string) => inv.reduce((n, i) => n + (i.name === name ? i.count : 0), 0);

// ---------- size and needs ----------

/** Why this nest is not gone at; undefined: it is. */
export function refuses(nests: Nest[]): string | undefined {
  const behemoth = nests.find((n) => /^behemoth-worm/.test(n.name ?? ''));
  if (behemoth) return `too strong: a ${behemoth.name} at ${at(behemoth)}, never measured against a tank`;
  if (nests.length > MOST) return `too big: ${whatStands(nests)}, ${nests.length} together; a tank with ${LARGE_TURRETS} turrets was measured up to 29 together, ${MOST} is the limit (docs/nests.md)`;
  return undefined;
}

export type Needs = { shells: number; magazines: number; turrets: number; packs: number };
/** magazines: for the tank's machine gun and the turrets together. The lab's numbers with a margin (docs/nests.md). size: of the nest the
 *  block was put down for, when some of it is dead by now. */
export function needs(nests: Nest[], size = nests.length): Needs {
  const turrets = turretsFor(size), mags = size <= SMALL ? 100 : size <= PLAIN ? 400 : size <= MEDIUM ? 600 : 500;
  return { shells: size <= SMALL ? 20 : 50, magazines: mags + turrets * PER_TURRET, turrets, packs: size <= SMALL ? 15 : size <= PLAIN ? 30 : size <= MEDIUM ? 40 : 50 };
}

/** The tank burns 600 kW: a coal in 6.7 s, 60 in a call. Fuel in pieces of coal. */
export const FUEL_COAL = 60, FUEL_LOW = 12;
const MJ: Record<string, number> = { wood: 2, coal: 4, 'solid-fuel': 12, 'rocket-fuel': 100 }, FILL: Record<string, number> = { wood: 100, coal: 50, 'solid-fuel': 25, 'rocket-fuel': 5 };
export const asCoal = (items: Item[]): number => items.reduce((s, i) => s + (i.count * (MJ[i.name] ?? 0)) / 4, 0);
const FUEL_SLOTS = 2;
/** Of the shells asked for so much is enough to go: the lab cleared large nests with 11 to 35, 50 are asked (docs/nests.md). */
export const SHELLS_ENOUGH = 0.8;
export const enoughShells = (wish: number): number => Math.ceil(wish * SHELLS_ENOUGH);
/** What is to lie in the fuel slots of the tank, one entry a slot: of what the bag and the tank hold the stacks that drive longest, until they last for a call. */
export function fuelPlan(bag: Item[], lies: Item[], want = FUEL_COAL): FuelItem[] {
  const stacks = FUELS.flatMap(([name]) => {
    const has = count(bag, name) + count(lies, name), full = FILL[name] ?? 20;
    return Array.from({ length: FUEL_SLOTS }, (_, i) => ({ name, count: Math.min(full, has - i * full) })).filter((s) => s.count > 0);
  }).sort((a, b) => asCoal([b]) - asCoal([a]));
  const out: FuelItem[] = [];
  for (const s of stacks) if (out.length < FUEL_SLOTS && asCoal(out) < want) out.push(s);
  return out;
}
/** Magazines, of whatever kind, in the machine gun; undefined: the tank shows no such gun. */
const inMachineGun = (t: TankState | null): number | undefined => t?.guns.find((g) => g.gun === GUN_NAMES['machine gun'])?.count;
const inGun = (t: TankState | null, item: string): number => t?.guns.find((g) => g.ammo === item)?.count ?? 0;
/** What is to be loaded of what the bag and the tank with its trunk have. spare: magazines that stay in the bag, for the turrets.
 *  turrets, packs: so many are to be in the bag, out of the trunk as far as they lie there. */
export function loadOf(bag: Item[], t: TankState | null, most: { shells: number; magazines: number; spare: number; turrets?: number; packs?: number }): { shells: number; magazines: number; fuel: FuelItem[]; unpack: Record<string, number> } {
  const all = (item: string) => count(bag, item) + inGun(t, item) + count(t?.trunk ?? [], item);
  const shells = Math.min(most.shells, all(SHELL)), magazines = Math.max(20, Math.min(most.magazines, all(MAGAZINE) - most.spare));
  const trunk = t?.trunk ?? [], fuel = fuelPlan([...bag, ...trunk], t?.fuel ?? []), unpack: Record<string, number> = { [SHELL]: shells - inGun(t, SHELL), [MAGAZINE]: magazines - inGun(t, MAGAZINE) + most.spare };
  for (const [item, n] of [[TURRET, most.turrets ?? 0], [PACK, most.packs ?? 0], ...FUELS.map(([f]) => [f, count(fuel, f) - count(t?.fuel ?? [], f)] as const)] as const) if (n > 0 && count(trunk, item)) unpack[item] = n;
  return { shells, magazines, fuel, unpack };
}
/** The own tank and what it holds, gun and trunk together. away: parked farther off than this call fetches it from. */
export type KitTank = { where: 'seat' | 'parked' | 'away' | 'bag'; fuel: number; shells?: number; magazines?: number; turrets?: number; packs?: number };
/** What a tank with this in it has for the kit. */
export const kitOf = (where: KitTank['where'], t: Pick<TankState, 'guns' | 'fuel' | 'trunk'> | null | undefined): KitTank => {
  const all = (item: string) => (t?.guns.find((g) => g.ammo === item)?.count ?? 0) + count(t?.trunk ?? [], item);
  return { where, fuel: asCoal([...(t?.fuel ?? []), ...(t?.trunk ?? [])]), shells: all(SHELL), magazines: all(MAGAZINE), turrets: count(t?.trunk ?? [], TURRET), packs: count(t?.trunk ?? [], PACK) };
};
export type Kit = { inventory: Item[]; armour: string | null; tank: KitTank | null; /** Own turrets of an earlier call that stand there. */ standing?: number; /** Those of them known to be empty. */ empty?: number };
/** What is missing, in words; empty: go. What the tank holds is at hand, wherever it stands. The shells are a wish: enoughShells of them do. going: a call that goes on, so less of what is used up is asked for. */
export function lacking(n: Needs, k: Kit, going = false): string[] {
  const out: string[] = [], has = (name: string) => count(k.inventory, name);
  const shells = has(SHELL) + (k.tank?.shells ?? 0), turrets = has(TURRET) + (k.tank?.turrets ?? 0) + (k.standing ?? 0), packs = has(PACK) + (k.tank?.packs ?? 0), magazines = has(MAGAZINE) + (k.tank?.magazines ?? 0) + ((k.standing ?? 0) - (k.empty ?? 0)) * PER_TURRET;
  const want = going ? { shells: 10, magazines: 100, turrets: n.turrets > TURRETS ? n.turrets / 2 : FEWEST + 2, packs: 5 } : n;
  if (!k.tank) out.push(`a tank within ${FETCH_TILES} tiles or in your bag`);
  const enough = going ? want.shells : enoughShells(want.shells);
  if (shells < enough) out.push(`${want.shells - shells} more ${SHELL} (you have ${shells}, need ${want.shells}${going ? '' : `; ${enough} are enough to go`})`);
  if (turrets < want.turrets) out.push(`${want.turrets - turrets} more ${TURRET} (you have ${turrets}, need ${want.turrets})`);
  if (magazines < want.magazines) out.push(`${want.magazines - magazines} more ${MAGAZINE} (you have ${magazines}, need ${want.magazines}: ${PER_TURRET} a turret, the rest for the tank)`);
  if (packs < want.packs) out.push(`${want.packs - packs} more ${PACK} (you have ${packs}, need ${want.packs})`);
  const fuel = going ? 25 : FUEL_COAL;
  if ((k.tank?.fuel ?? 0) + asCoal(k.inventory) < fuel) out.push(`fuel for the tank: ${fuel} coal, ${Math.ceil(fuel / 3)} solid-fuel or ${Math.ceil(fuel / 25)} rocket-fuel in all`);
  if (!ARMOUR.includes(k.armour ?? '')) out.push(`heavy-armor or better worn (you wear ${k.armour ?? 'none'})`);
  return out;
}

// ---------- the block ----------

/** Unit vector the lane points along, towards the nest. */
export type Front = { x: number; y: number };
/** wait: where the tank waits for what follows. behind: it lies so far along the lane, behind the block (absent: between the turrets).
 *  of: the size of the nest the block was put down for. placed: turrets that stood when it was finished (absent: it never was).
 *  home: where the tank was before it first drove out. */
export type Block = { centre: Pos; front: Front; spots: Pos[]; wait: Pos; behind?: number; of?: number; placed?: number; home?: Pos };
const FRONTS: Front[] = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }];
/** Places of turrets along the lane and beside it, all in reach of the seat in its middle, the nearest rows first. */
const PATTERN: { along: number; side: number }[] = [4, 6, 8].flatMap((side) => [0, 2, -2, 4, -4, 6, -6].map((along) => ({ along, side })))
  .filter((s) => Math.hypot(s.along, s.side) <= SEAT_REACH).sort((a, b) => Math.hypot(a.along, a.side) - Math.hypot(b.along, b.side));
/** The same with the lane, deeper, for 40: the front rows first. Only places the seat reaches from one of the stops. */
const DEEP: { along: number; side: number }[] = [6, 4, 2, 0, -2, -4, -6, -8, -10].flatMap((along) => [4, 6, 8].map((side) => ({ along, side })))
  .filter((s) => DEEP_STOPS.some((a) => Math.hypot(s.along - a, s.side) <= SEAT_REACH));
const turn = (c: Pos, f: Front, along: number, side: number): Pos => ({ x: c.x + f.x * along - f.y * side, y: c.y + f.y * along + f.x * side });

/** Reads ground cell by cell, each block once. */
export function cellsOf(read: ReadBlock): (x: number, y: number) => Promise<string> {
  const blocks = new Map<string, Promise<string>>();
  return async (x, y) => {
    const bx = Math.floor(x / BLOCK), by = Math.floor(y / BLOCK), k = `${bx},${by}`;
    if (!blocks.has(k)) blocks.set(k, read(bx, by));
    return (await blocks.get(k)!)[(Math.floor(y) - by * BLOCK) * BLOCK + Math.floor(x) - bx * BLOCK] ?? '?';
  };
}

/** The block round a lane through this place, or undefined where the lane is not free or fewer than least turrets find ground. */
export async function fitBlock(cell: (x: number, y: number) => Promise<string>, middle: Pos, front: Front, least = TURRETS, turrets = TURRETS, retreat = turrets > TURRETS): Promise<Block | undefined> {
  const centre = { x: Math.round(middle.x), y: Math.round(middle.y) };
  for (let a = STANDS.at(-1)! - 2; a <= GATE; a++) for (let s = -LANE; s < LANE; s++) {
    const p = turn(centre, front, a, s + 0.5);
    if (!'0b'.includes(await cell(Math.floor(p.x), Math.floor(p.y)))) return undefined;
  }
  const halves: Pos[][] = [[], []];
  const deepest = [0, 0];
  for (const [h, sign] of [1, -1].entries()) for (const q of turrets > TURRETS ? DEEP : PATTERN) {
    const p = turn(centre, front, q.along, q.side * sign);
    let free = true;
    for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]] as const) free &&= (await cell(p.x + dx, p.y + dy)) === '0';
    if (free) halves[h]!.push(p);
  }
  const each = turrets / 2, spare = (h: number) => Math.max(0, each - halves[1 - h]!.length);
  const spots = halves.flatMap((l, h) => l.slice(0, each + spare(h)));
  if (spots.length < least || Math.min(...halves.map((l) => l.length)) < turrets / 5) return undefined;
  if (!retreat) return { centre, front, spots, wait: turn(centre, front, STANDS[0]!, 0) };
  // The place behind the block: clear of the last row, and the lane to it free.
  const last = Math.min(...spots.map((p) => (p.x - centre.x) * front.x + (p.y - centre.y) * front.y));
  const behind = await behindOf(cell, (along, side) => turn(centre, front, along, side), FRONT - BACK_BEHIND, Math.min(last - 4, STANDS.at(-1)!), STANDS.at(-1)!);
  return behind === undefined ? undefined : { centre, front, spots, behind, wait: turn(centre, front, behind, 0) };
}

/** How far the block has to stand from this one. */
export const keepOff = (n: Nest, extra = 0): number => Math.max(OFF_NEST, n.worm && n.name ? wormRange(n) + OFF_REACH : 0) + extra;
/** Above PLAIN the front of the block, not its middle, keeps the distance. */
const extraOf = (size: number): number => (size > PLAIN ? FRONT : 0);
/** Tiles a place has beyond what it has to keep from all known nests; under 0: too near. */
export const slack = (p: Pos, nests: Nest[], extra = 0): number => nests.reduce((m, n) => Math.min(m, dist(p, n) - keepOff(n, extra)), Infinity);
/** The fronts to try there, the one that looks most at the nest first. */
export const frontsTo = (from: Pos, to: Pos): Front[] => [...FRONTS].sort((a, b) => b.x * (to.x - from.x) + b.y * (to.y - from.y) - a.x * (to.x - from.x) - a.y * (to.y - from.y)).slice(0, 2);

/** The side that came nearest to having room. */
export type Side = { side: string; block: Pos; /** Free tiles to either side of its lane, and where it is narrowest. */ half: number; at: Pos; reaches: number };
export type Site = { ok: true; block: Block; way: Extract<Drive, { ok: true }>; /** Tiles to the nearest of the nest. */ off: number; /** How many of the nest it has a lane to. */ reaches: number } | { ok: false; reason: string; /** A place on the nest that has to go first. */ first?: Pos; nearest?: Side; /** What to do about it. */ next?: string };

/** Where the lanes to the nest begin, and what a lane to this target keeps off: other nests, and those of its own that stand when it is driven (the nearer ones are dead by then). */
const outside = (b: Pick<Block, 'centre' | 'front'>): Pos => turn(b.centre, b.front, OUTSIDE, 0);
const keepsOff = (b: Pick<Block, 'centre'>, target: Nest, nest: Nest[], all: Nest[]): { at: Pos; tiles: number }[] => [
  ...all.filter((n) => !nest.includes(n)).map((n) => ({ at: n, tiles: Math.max(KEEP_OTHERS, wormRange(n)) })),
  ...nest.filter((n) => n !== target && dist(n, b.centre) >= dist(target, b.centre)).map((n) => ({ at: n, tiles: OWN_OFF }))];
/** The lanes to a target from a block, the best first. */
export const lanesOf = (clear: Clear, b: Pick<Block, 'centre' | 'front'>, target: Nest, nest: Nest[], all: Nest[]): Found[] => lanesTo(clear, outside(b), target, keepsOff(b, target, nest, all));
/** The land round a nest and a place beside it. */
const landOf = (read: ReadBlock, l: Pos[], more: number): Promise<Clear> => clearOf(read, { x0: Math.min(...l.map((p) => p.x)) - more, y0: Math.min(...l.map((p) => p.y)) - more, x1: Math.max(...l.map((p) => p.x)) + more, y1: Math.max(...l.map((p) => p.y)) + more });
const COMPASS = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'];
const sideOf = (from: Pos, p: Pos): string => COMPASS[(Math.round(Math.atan2(p.y - from.y, p.x - from.x) / (Math.PI / 4)) + 8) % 8]!;

/** Places for the middle of the block, the best first: out of reach of all, near the target, and not far from the tank. */
export function candidates(from: Pos, nest: Nest[], all: Nest[], extra = 0): Pos[] {
  const out: { p: Pos; cost: number }[] = [], seen = new Set<string>();
  for (const n of nest) for (let k = 0; k < 48; k++) for (const more of [1, 4, 8, 13, 18]) {
    const r = keepOff(n, extra) + more, a = (k * Math.PI) / 24, p = { x: Math.round(n.x + Math.cos(a) * r), y: Math.round(n.y + Math.sin(a) * r) };
    const s = slack(p, all, extra), key = `${Math.round(p.x / 3)},${Math.round(p.y / 3)}`;
    if (s < 0 || seen.has(key)) continue;
    seen.add(key);
    const near = Math.min(...nest.map((m) => dist(m, p))), far = Math.max(...nest.map((m) => dist(m, p)));
    if (near > FAR_TARGET - 4) continue;
    // A target beyond FAR_TARGET costs a move of the block; the way there is short beside that.
    out.push({ p, cost: near + 3 * Math.max(0, far - FAR_TARGET) + 0.35 * dist(p, from) });
  }
  return out.sort((a, b) => a.cost - b.cost).map((c) => c.p);
}

/** Bases among these: linked by gaps of 40 tiles, as everywhere (threats.ts). */
export function basesOf(nests: Nest[]): Nest[][] {
  const out: Nest[][] = [];
  let rest = [...nests];
  while (rest.length) { const b = linkedBase(rest, rest[0]!); out.push(b); rest = rest.filter((n) => !b.includes(n)); }
  return out;
}

/** Where the block goes and the way there. Distances are kept to every known nest, not only to this one. */
export async function findSite(read: ReadBlock, from: Pos, nest: Nest[], all: Nest[], o: { people?: Pos[]; not?: Pos[]; size?: number } = {}): Promise<Site> {
  const size = o.size ?? nest.length, turrets = turretsFor(size), extra = extraOf(size);
  const cell = cellsOf(read), list = candidates(from, nest, all, extra).filter((p) => !o.not?.some((q) => dist(p, q) < OTHER_SIDE)), middle = { x: nest.reduce((s, n) => s + n.x, 0) / nest.length, y: nest.reduce((s, n) => s + n.y, 0) / nest.length };
  if (!list.length && o.not?.length) return { ok: false, reason: 'no place for the turrets on another side of the nest' };
  if (!list.length) {
    const others = basesOf(all.filter((n) => !nest.includes(n))).sort((a, b) => Math.min(...a.map((n) => dist(n, middle))) - Math.min(...b.map((n) => dist(n, middle))));
    const frees = others.find((b) => candidates(from, nest, all.filter((n) => !b.includes(n)), extra).length) ?? others[0], first = frees?.[0];
    return { ok: false, reason: `no place for the turrets keeps ${OFF_NEST} tiles from every known nest${first ? `: the nest at ${at(first)} (${whatStands(frees!)}) has to go first` : ''}`, ...(first ? { first: { x: first.x, y: first.y } } : {}) };
  }
  // Every place that takes the block, and to which of the nest it has a lane with room.
  const clear = await landOf(read, nest, keepOff({ x: 0, y: 0, worm: false }) + 60), sites: { block: Block; reach: boolean[]; half: number; at: Pos }[] = [];
  for (const p of list) for (const f of frontsTo(p, middle)) {
    const block = await fitBlock(cell, p, f, turrets, turrets, size > PLAIN);
    if (!block) continue;
    const best = nest.map((n) => lanesOf(clear, block, n, nest, all)[0]), worst = best.reduce((a, b) => (!a || (b && b.half >= a.half) ? a : b));
    sites.push({ block, reach: best.map((l) => !!l && l.half >= HALF), half: worst?.half ?? 0, at: worst?.at ?? p });
    break;
  }
  if (!sites.length) return { ok: false, reason: `no free ground there for a lane and ${turrets} turrets${size > PLAIN ? ' with room behind them for the tank' : ''}: trees, cliffs, water, buildings or land not on the map` };
  const reaches = (s: { reach: boolean[] }) => s.reach.filter(Boolean).length;
  const order = [...sites].sort((a, b) => reaches(b) - reaches(a)); // stable: the nearest first among those that reach as many
  // It begins only where all of the nest can be shot at with room, from this block or, after one move, from another side.
  const good = order.filter((s) => reaches(s) && nest.every((_, i) => s.reach[i] || (!o.not?.length && sites.some((q) => q.reach[i] && dist(q.block.centre, s.block.centre) >= OTHER_SIDE))));
  if (!good.length) {
    const s = [...sites].sort((a, b) => reaches(b) - reaches(a) || b.half - a.half)[0]!, side = sideOf(middle, s.block.centre), n = reaches(s);
    return { ok: false, nearest: { side, block: s.block.centre, half: Math.floor(s.half), at: { x: Math.round(s.at.x), y: Math.round(s.at.y) }, reaches: n },
      reason: `no side of the nest has room for a tank to turn (a free lane ${2 * HALF} tiles wide to every spawner and worm): the ${side} side comes nearest, with a block at ${at(s.block.centre)} it reaches ${n} of ${nest.length}, and its lane is only ${2 * Math.floor(s.half)} tiles wide at ${at(s.at)} (water, cliffs, trees or buildings)` };
  }
  let why = '', far: { tiles: number; to: Pos; sure: boolean } | undefined;
  const ways = good.slice(0, WAYS_TRIED); // the best lie close together: after them others on each side of the nest
  for (const s of good) if (ways.length < 2 * WAYS_TRIED && ways.every((q) => dist(q.block.centre, s.block.centre) >= SPREAD)) ways.push(s);
  for (const s of ways) {
    const way = await planDrive(read, from, s.block.centre, TANK, all, 1.5, o.people ?? []);
    if (way.ok && way.gap <= FIT_TILES && way.tiles > MOST_WAY) {
      // drive_to may end short of it, on the wrong side of water or of the nest: a place counts from which the next call gets on.
      const c = s.block.centre, there = await planDrive(read, from, c, TANK, nest, undefined, o.people ?? []), end = there.ok ? there.way.at(-1) : undefined;
      const on = end && await planDrive(read, end, c, TANK, all, 1.5, o.people ?? []), sure = !!on?.ok && on.gap <= FIT_TILES && on.tiles <= MOST_WAY;
      const tiles = sure && there.ok ? there.tiles + on.tiles : way.tiles;
      if (!far || (sure && !far.sure) || (sure === far.sure && tiles < far.tiles)) far = { tiles, to: c, sure };
      continue;
    }
    if (way.ok && way.gap <= FIT_TILES) return { ok: true, block: s.block, way, off: Math.min(...nest.map((n) => dist(n, s.block.centre))), reaches: reaches(s) };
    why = way.ok ? `a tank comes no nearer to ${at(s.block.centre)} than ${Math.round(way.gap)} tiles` : way.reason;
  }
  if (far) return { ok: false, reason: `the way to the side with room is ${Math.round(far.tiles)} tiles, more than the ${MOST_WAY} it drives by itself`, next: `drive_to ${at(far.to)} with the tank, then the same call` };
  return { ok: false, reason: why };
}

// ---------- decisions ----------

export const crowd = (s: Pick<Sight, 'foes'>, from: Pos, tiles: number): number => s.foes.filter((f) => f.kind !== 'turret' && f.kind !== 'unit-spawner' && dist(f, from) <= tiles).length;
/** Why the tank goes back to its turrets now; undefined: it goes on. */
export function goBack(s: Pick<Sight, 'foes' | 'position' | 'health' | 'maxHealth'>): string | undefined {
  const n = crowd(s, s.position, CROWD_TILES);
  if (n >= CROWD_BACK) return `${n} biters within ${CROWD_TILES} tiles`;
  const spit = s.foes.filter((f) => /spitter$/.test(f.name) && f.kind === 'unit' && dist(f, s.position) <= SPITTER_TILES).length;
  if (spit >= SPITTERS_BACK) return `${spit} spitters within ${SPITTER_TILES} tiles`;
  return s.health < s.maxHealth * BACK_HEALTH ? `health ${Math.round((100 * s.health) / s.maxHealth)} %` : undefined;
}

// ---------- the hands ----------

export type Ride = { shoot?: { gun?: 'cannon' | 'machine gun'; at?: Pos }; until?: () => Promise<boolean>; maxMs?: number; off?: Pos[] };
/** gate: where the lane between the turrets opens. */
export type Pass = { back: () => Promise<boolean>; lane: Lane; gate: Pos; clear: Clear; maxMs: number };
/** What the routine does and looks at; a test gives its own. */
export type Moves = {
  now(): number;
  me(): Promise<{ position: Pos; inventory: Item[]; armour: string | null; health: number | null }>;
  tank(): Promise<TankState | null>;
  sight(): Promise<Sight | null>;
  /** Enemies within so many tiles. */ close(tiles: number): Promise<number>;
  /** Own gun turrets on the screen. */ turrets(): Promise<Pos[]>;
  /** Those of them that show no ammunition. */ empty(): Promise<Pos[]>;
  people(): Promise<Pos[]>;
  ground: ReadBlock;
  /** The own tanks standing near. */ parked(): Promise<Parked[]>;
  /** What the own tank standing there holds. */ holds(at: Pos): Promise<TankState | null>;
  board(): Promise<string | undefined>;
  load(o: { shells: number; magazines: number; fuel: FuelItem[]; unpack: Record<string, number> }): Promise<Loaded>;
  drive(to: Pos, o: Ride): Promise<Rode>;
  /** Turns the tank on the spot to look along this. */ face(front: Front): Promise<void>;
  /** Drives the loop to its end without a stop, shooting; once back() holds it turns round in the lane, or goes on when it is past the turn. Out there it never leaves the lane. */
  sweep(loop: Way[], home: Pos, o: Pass): Promise<Rode>;
  fire(o: { gun?: 'cannon' | 'machine gun'; at?: Pos; maxMs?: number; quietMs?: number; until?: (s: Sight) => boolean }): Promise<Fired>;
  mend(maxSeconds: number): Promise<Mended>;
  place(at: Pos): Promise<{ ok: boolean; reason?: string }>;
  fill(at: Pos[]): Promise<{ ok: boolean; reason?: string }>;
  pick(at: Pos): Promise<{ ok: boolean; reason?: string }>;
  tidy(): Promise<void>;
  /** The view zoomed out for the whole call; the function given back restores it. */ wide(): Promise<() => Promise<void>>;
  /** On foot: to a place, shooting nothing. */ run(to: Pos): Promise<void>;
  release(): Promise<void>;
};

export type TankNestOptions = {
  target: Pos;
  /** Opens the map there and reads every nest and worm the team knows of, and the own turrets it shows. */ look: () => Promise<{ nests: Nest[]; turrets: Pos[] }>;
  /** Nests come on the map under way: read from what this client sees now, no gesture. */ news?: (from: Pos) => Promise<Nest[]>;
  dryRun?: boolean; maxSeconds?: number;
  /** The block of an earlier call that broke off. */ again?: Block;
  /** Somebody waits (an order, a chat line): the tank goes back behind its turrets, then the call ends. */ ask?: () => Promise<boolean>;
  /** Whether this standing tank may be taken. Default: any. */ mine?: (c: Parked & CarUser) => boolean;
  /** Where the own tank was left, farther off than it is fetched from, and what it held when it was last seen (absent: nobody looked in). */ away?: AwayTank;
  /** Told where the tank stood that it got into. */ boarded?: (from: Pos) => void;
  note?: (line: string) => void;
};
export type AwayTank = { position: Pos; holds?: Pick<TankState, 'guns' | 'fuel' | 'trunk'> };
export type TankNestResult = {
  ok: boolean; reason?: string; cleared: boolean; nest?: string; left: Nest[];
  seconds?: number; shells_used?: number; rounds_used?: number; turrets_lost?: number; tank_health?: string; lowest_health?: string;
  /** Own turrets still standing out there, and their block for the next call. */ left_standing?: Pos[]; standing?: Block; seated?: boolean; next?: string; interrupted?: StopReason;
  /** Given up for good: the tank drove home and left its turrets. */ broke_off?: boolean;
  /** Dry run: the own tank that stands somewhere, away when it has to be walked to first, and what it holds. */ tank?: { where: 'parked' | 'away'; x: number; y: number; tiles: number; holds?: Record<string, number> };
  dry_run?: boolean; bring?: Needs; lacking?: string[]; block?: { x: number; y: number; from_nest: number }; way?: { tiles: number; seconds: number }; first?: Pos; /** No side has room: the one that came nearest. */ nearest?: Side; advice?: string;
  /** Nests killed by this call, for the team's records. */ killed: Nest[];
};

export async function tankNest(p: Player, o: TankNestOptions, m: Moves = movesOf(p, o)): Promise<TankNestResult> {
  let size = 0, maxMs = Math.min(o.maxSeconds ?? MAX_SECONDS, MAX_SECONDS) * 1000; // known once the map was looked at
  const t0 = m.now(), left = () => maxMs - (m.now() - t0);
  /** Until the call has to be over, the way home included. */
  const budget = () => left() + HOME_SECONDS * 1000;
  /** So long at the most, and no longer than the call has. */
  const within = (ms: number) => Math.min(ms, Math.max(1000, budget()));
  const note = (line: string) => o.note?.(`${((m.now() - t0) / 1000).toFixed(1)} ${line}`);
  let known: Nest[] = [], nest: Nest[] = [], block: Block | undefined, killed: Nest[] = [], placed = 0, picked = 0, started = false, lost = false, unzoom: (() => Promise<void>) | undefined;
  let home: Pos | undefined;
  let checked = 0; // the class of kit that was checked and loaded
  let shells = 0, rounds = 0, health = 0, maxHealth = 0, lowest = Infinity, why = '', after: string | undefined, asked = -Infinity, waiting = false, mine: Pos[] = [], unmended = '';
  let silent = ''; // why the gun of the tank does not fire, though it is loaded: from then on nothing counts on it
  /** Own turrets that stay where a block stood that has moved on. */
  const behind: Pos[] = [];
  const cannot = (reason: string, more: Partial<TankNestResult> = {}): TankNestResult => ({ ok: false, reason, cleared: false, left: nest, killed, ...more });
  const answer = (ok: boolean, reason: string | undefined, more: Partial<TankNestResult> = {}): TankNestResult => ({
    ok, ...(reason ? { reason } : {}), cleared: started && !nest.length, left: nest, killed, seconds: Math.round((m.now() - t0) / 1000), shells_used: shells, rounds_used: rounds,
    turrets_lost: Math.max(0, placed - picked - mine.length - behind.length), tank_health: lost ? 'destroyed' : `${Math.round(health)}/${maxHealth}`, ...(lowest < Infinity ? { lowest_health: `${Math.round((100 * lowest) / (maxHealth || 1))} %` } : {}),
    ...(mine.length + behind.length ? { left_standing: [...mine, ...behind], ...(block && mine.length ? { standing: block } : {}) } : {}), seated: !lost, ...more });
  const used = <T extends { rounds: { cannon: number; 'machine gun': number }; health: number; maxHealth: number; lost?: boolean; interrupted?: StopReason; reason?: string }>(r: T): T => {
    shells += r.rounds.cannon; rounds += r.rounds['machine gun'];
    if (r.maxHealth) { health = r.health; maxHealth = r.maxHealth; lowest = Math.min(lowest, health); }
    if (r.lost || r.reason === 'the tank was destroyed') { lost = true; lowest = 0; throw new Lost(); }
    if (r.interrupted) throw new Cancelled(r.interrupted);
    return r;
  };
  /** What a look from the seat says: the nests that stand, those that are gone, the health. */
  const see = (s: Sight): Sight => {
    const seen = s.foes.filter((f) => f.kind === 'turret' || f.kind === 'unit-spawner').map((f): Nest => ({ x: f.x, y: f.y, worm: f.kind === 'turret', name: f.name }));
    const shown = (n: Pos) => Math.abs(n.x - s.position.x) < s.half.x - 2 && Math.abs(n.y - s.position.y) < s.half.y - 2 && dist(n, s.position) < SEEN_TILES;
    const gone = s.render_mode === 'game' ? known.filter((n) => shown(n) && !seen.some((q) => dist(q, n) < 2)) : [];
    for (const n of gone) if (nest.some((q) => dist(q, n) < 2)) { killed.push(n); note(`dead: ${n.worm ? n.name ?? 'worm' : 'spawner'} at ${at(n)}`); }
    known = [...seen, ...known.filter((n) => !gone.includes(n) && !seen.some((q) => dist(q, n) < 2))];
    nest = linkedBase(known, o.target, nest);
    health = s.health; maxHealth = s.maxHealth; lowest = Math.min(lowest, health);
    return s;
  };
  const look = async (): Promise<Sight> => {
    let failed = '';
    for (let i = 0; i < READS; i++) {
      if (i) await rest(READ_AGAIN_MS);
      const c = inputStop();
      if (c) throw c;
      try {
        const s = await m.sight();
        if (s) return see(s);
        if (!(await m.tank())) { lost = true; lowest = 0; throw new Lost(); }
      } catch (e) {
        if (e instanceof Lost || e instanceof Cancelled) throw e;
        failed = `: ${(e as Error).message}`;
      }
    }
    throw new Error(`the screen could not be read${failed}`);
  };
  /** Under fog the map still has what the tank saw die: that does not come back. */
  const alive = (l: Nest[]): Nest[] => l.filter((n) => !killed.some((k) => dist(k, n) < 2));
  const lookAtMap = async (): Promise<{ nests: Nest[]; turrets: Pos[] }> => {
    for (let i = 1; ; i++) {
      try { const l = await o.look(); return { ...l, nests: alive(l.nests) }; } catch (e) {
        const c = inputStop();
        if (c) throw c;
        if (e instanceof Cancelled || i >= MAP_LOOKS) throw e;
        note((e as Error).message);
      }
    }
  };
  /** Why the call ends now, whatever it does. */
  const over = async (): Promise<string | undefined> => {
    const c = inputStop();
    if (c) throw c;
    if (silent) return silent;
    if (left() <= 0) return 'out of time';
    if (maxHealth && health < maxHealth * END_HEALTH) return `the tank is down to ${Math.round((100 * health) / maxHealth)} % health`;
    if (!waiting && o.ask && m.now() - asked > HEARTBEAT) { asked = m.now(); waiting = await o.ask().catch(() => false); }
    return waiting ? 'somebody waits for you: a new order or a chat line' : undefined;
  };
  const widen = async (): Promise<void> => { const b = await m.wide(), first = unzoom; unzoom = async () => { await b(); await first?.(); }; };
  const gun = { gun: 'machine gun' } as const;
  let stand = 0;
  /** Shoots from where it stands until no biter is near. Between its turrets it rolls to the next stand as soon as acid is on it: the
   *  puddles stay 30 s, and in those of two kinds of spitters it does not start any more. */
  const quiet = async (ms = 30_000): Promise<void> => {
    if (silent) return;
    for (const end = m.now() + Math.min(ms, budget()); m.now() < end;) {
      const s = await look();
      if (!crowd(s, s.position, NEAR)) return;
      const spots = block && dist(s.position, block.centre) < 14 && !s.acid ? STANDS.length - 1 : 0;
      let wet = false;
      const f = used(await m.fire({ ...gun, maxMs: Math.max(1000, end - m.now()), quietMs: 1500, until: (x) => { see(x); return (wet = stand < spots && (x.acid ?? 0) > 0) || !crowd(x, x.position, NEAR); } }));
      if (f.mute && !f.empty) { silent = f.reason ?? 'the machine gun does not fire'; note(silent); return; } // an empty one is loaded between the turrets
      if (!wet) return;
      note(`acid: to the next stand, health ${Math.round(health)}`);
      used(await m.drive(turn(block!.centre, block!.front, STANDS[++stand]!, 0), { shoot: gun, maxMs: within(6000) }));
    }
  };

  /** Places of the block from which something could not be hit. */
  const tried: Pos[] = [];
  /** Takes up how large the nest shows by now. A class of kit above the checked one: the bag is checked and the tank loaded for it. true: the
   *  block is to be chosen anew; a string: why the call ends. */
  const grown = async (): Promise<string | boolean> => {
    size = Math.max(size, nest.length);
    maxMs = Math.min(o.maxSeconds ?? secondsFor(size), secondsFor(size)) * 1000;
    if (kitClass(size) <= checked) return false;
    const big = refuses(nest);
    if (big) return big;
    const me = await m.me(), t = await m.tank(), bring = needs(nest, size);
    const lack = lacking(bring, { inventory: me.inventory, armour: me.armour, standing: mine.length, tank: t ? kitOf('seat', t) : null });
    if (lack.length) { after = 'bring what is lacking, then the same call'; return `lacking: ${lack.join('; ')}`; }
    const l = await m.load(loadOf(me.inventory, t, { shells: 100, magazines: tankMagazines(size), spare: Math.max(0, turretsFor(size) - mine.length) * PER_TURRET, turrets: Math.max(0, turretsFor(size) - mine.length), packs: bring.packs }));
    if (!l.ok) return `the tank could not be loaded: ${l.reason}`;
    checked = kitClass(size);
    note(`the nest is larger than it showed: ${size} together`);
    return true;
  };
  /** Drives to where the block goes and puts it down. Undefined: it stands. */
  const setUp = async (): Promise<string | undefined> => {
    let fails = 0, last = '', beside = 0;
    for (let go = 0; go < 8 && fails < MOST_SITES; go++) {
      const end = await over();
      if (end) return end;
      const here = (await look()).position;
      const larger = await grown(); // it may be larger than the first look showed
      if (typeof larger === 'string') return larger;
      const turrets = turretsFor(size), retreat = size > PLAIN, extra = extraOf(size);
      const site = await findSite(m.ground, here, nest, known, { people: await m.people(), not: tried, size });
      if (!site.ok) { after = site.next; return site.reason; }
      note(`block at ${at(site.block.centre)}, ${Math.round(site.off)} from the nest, with room to shoot at ${site.reaches} of ${nest.length}, ${Math.round(site.way.tiles)} tiles to drive`);
      let fresh = false, stop: string | undefined, many = 0, newsAt = m.now();
      if (dist(here, site.block.centre) > 2.5) {
        const r = used(await m.drive(site.block.centre, { shoot: gun, off: known, maxMs: Math.max(1000, left()), until: async () => {
          if ((stop = await over())) return true;
          const s = await look();
          if ((many = crowd(s, s.position, CROWD_TILES)) >= WAY_CROWD) return true;
          if (!o.news || m.now() - newsAt < NEWS_MS) return false;
          newsAt = m.now();
          const t = await m.tank(), more = alive(await o.news(t?.position ?? here)).filter((n) => !known.some((q) => dist(q, n) < 2));
          if (more.length) { known.push(...more); nest = linkedBase(known, o.target, nest); }
          return (fresh ||= more.some((n) => dist(n, site.block.centre) < keepOff(n, extra) || site.way.way.some((q) => dist(q, n) < NEWS_TILES)));
        } }));
        if (stop) return stop;
        if (many >= WAY_CROWD) {
          note(`${many} biters on the way: back to ${at(here)}`);
          used(await m.drive(here, { shoot: gun, maxMs: within(40_000) }));
          await quiet();
          after = 'clear the way first, or another nest';
          return `${many} biters came at the tank on the way to the place for the turrets: it went back`;
        }
        if (fresh) { note('a nest came on the map beside the way: a new one'); continue; }
        if (!r.ok) { fails++; last = r.reason ?? ''; note(last); continue; }
      }
      // From here the map shows the nest as it is now.
      const now = await lookAtMap();
      known = merge(known, now.nests); nest = linkedBase(known, o.target, nest);
      await quiet();
      if (!nest.length) return undefined;
      const big = refuses(nest);
      if (big) return big;
      const seat = (await look()).position;
      const more = await grown();
      if (typeof more === 'string') return more;
      if (more) continue;
      if (slack(seat, known, extra) < -3) { note('the nest reaches nearer than the map had shown'); continue; }
      // Where the tank came to stand decides which block it is: the one with room to shoot at the most of the nest.
      const cell = cellsOf(m.ground), land = await landOf(m.ground, [seat, ...nest], 45);
      let fit: Block | undefined, most = 0;
      const reached = (b: Block, q: Pos) => (turrets > TURRETS ? DEEP_STOPS.some((a) => dist(q, turn(b.centre, b.front, a, 0)) <= SEAT_REACH) : dist(q, seat) <= SEAT_REACH);
      for (const least of [turrets, turrets * 0.8]) for (const c of [site.block.centre, seat, ...[1, -1].flatMap((d) => [{ x: seat.x + d, y: seat.y }, { x: seat.x, y: seat.y + d }])]) for (const f of [site.block.front, ...frontsTo(seat, nearestTo(nest, seat))]) {
        if (dist(c, seat) > 2.6 || most === nest.length) continue;
        const b = await fitBlock(cell, c, f, least, turrets, retreat), spots = b?.spots.filter((q) => reached(b, q) && !hits(q, seat)) ?? [];
        if (!b || spots.length < least) continue;
        const n = nest.filter((q) => (lanesOf(land, b, q, nest, known)[0]?.half ?? 0) >= HALF).length;
        if (n > most) { fit = { ...b, spots }; most = n; }
      }
      if (!fit) {
        fails++; last = 'the ground there takes no block with room to shoot from'; note(last);
        // It can come to a stand some tiles beside the place: then it drives there again before the place is given up.
        if (dist(seat, site.block.centre) <= 1 || ++beside > BESIDE) tried.push(site.block.centre);
        continue;
      }
      note(`room to shoot at ${most} of ${nest.length} from ${at(fit.centre)}`);
      block = { ...fit, of: size, ...(home ? { home } : {}) };
      await m.face(fit.front); // turning later in the lane it would ram its turrets
      await widen(); // a turret off the screen cannot be placed
      let unloaded = 0, stopped: string | undefined;
      /** One turret down and loaded. A reason: the call ends. */
      const putDown = async (q: Pos): Promise<string | undefined> => {
        const e = await over();
        if (e) return e;
        if (await m.close(NEAR)) await quiet();
        const r = await m.place(q);
        if (!r.ok) { note(`not placed at ${at(q)}: ${r.reason}`); return undefined; }
        mine.push(q); placed++;
        const f = await m.fill([q]); // at once: a call that ends in the middle leaves no empty ones
        if (f.ok) return undefined;
        if (unloaded++) return `the turrets could not be loaded: ${f.reason}`;
        note(`not loaded at ${at(q)}: ${f.reason}`); // one that got none is taken up again and the block goes on without it
        if ((await m.pick(q)).ok) { picked++; mine = mine.filter((u) => u !== q); }
        return undefined;
      };
      if (turrets > TURRETS) { // more than one seat reaches: from stop to stop along the lane
        const pending = new Set(fit.spots);
        await visit(() => [...pending], async (q) => { pending.delete(q); stopped ??= await putDown(q); }, () => !!stopped, [...DEEP_STOPS, ...Array(6).fill(undefined)]);
      } else for (const q of fit.spots) if ((stopped = await putDown(q))) break;
      if (stopped) return stopped;
      await m.tidy();
      note(`${mine.length} turrets stand, loaded`);
      if (mine.length < (turrets > TURRETS ? DEEP_LEAST : 12)) return `only ${mine.length} turrets could be put down`;
      block = { ...block!, placed: mine.length };
      return undefined;
    }
    return `the tank did not get to a place for the block${last ? `: ${last}` : ''}`;
  };
  /** Which of the own turrets still stand: those on the screen. */
  const count_ = async () => {
    const s = await m.sight(), up = await m.turrets();
    if (s) mine = mine.filter((q) => Math.abs(q.x - s.position.x) > s.half.x - 2 || Math.abs(q.y - s.position.y) > s.half.y - 2 || up.some((u) => dist(u, q) < 1));
  };
  /** Turns to a near place before driving there: swinging round beside the lane it rams the turrets. */
  const toward = async (to: Pos): Promise<void> => {
    const here = (await look()).position, d = dist(here, to);
    if (d > 2.5 && d < 25) await m.face({ x: (to.x - here.x) / d, y: (to.y - here.y) / d });
  };
  /** Back between the turrets, and shoots there until nothing follows. blind: after a failure, without a look: it may be the looks that fail. Whether it got there. */
  const back = async (ms = 40_000, blind = false): Promise<boolean> => {
    let there = false;
    if (!block || budget() <= 0) return there;
    for (let i = 0; i < HOME_TRIES && budget() > 0; i++) {
      const to = i % 2 ? block.centre : block.wait;
      if (!blind) {
        const here = (await look()).position;
        if ((there = (block.behind !== undefined ? [block.behind] : STANDS).some((a) => dist(here, turn(block!.centre, block!.front, a, 0)) < 2.5))) break;
        await toward(to);
      }
      const r = used(await m.drive(to, { shoot: gun, maxMs: within(HOME_MS) }));
      stand = 0;
      if ((there = r.ok)) break;
      note(`back: ${r.reason}`);
    }
    if (blind) return there;
    await quiet(ms);
    await count_();
    return there;
  };
  const mend = async (below: number): Promise<void> => {
    const most = Math.min(60, Math.floor((budget() - MEND_MS) / 1000));
    if (most < 5 || health >= maxHealth * below) return;
    if (await m.close(OUT_TILES)) { unmended = ENEMIES_NEAR; return; }
    const r = await m.mend(most);
    unmended = r.ok ? '' : r.reason ?? 'it did not get whole';
    note(`repair ${JSON.stringify(r)}`);
    if (r.maxHealth) { health = r.health; maxHealth = r.maxHealth; }
    if (r.interrupted) throw new Cancelled(r.interrupted);
    if (!r.seated) { const e = await m.board(); if (e) throw new Error(`not in the tank after the repair: ${e}`); }
  };
  /** From stop to stop along the lane until which() is empty: act for each in reach of the seat. enough: time to stop. */
  const stopsOf = (b: Block): (number | undefined)[] => ((b.of ?? 0) > MEDIUM ? [...DEEP_STOPS, ...Array(8).fill(undefined)] : [0, 5, -5, undefined, undefined, undefined]);
  const visit = async (which: () => Pos[], act: (q: Pos) => Promise<void>, enough: () => boolean, stops?: (number | undefined)[]): Promise<void> => {
    if (!block || !which().length) return;
    for (const stop of stops ?? stopsOf(block)) {
      if (enough()) return;
      await count_();
      const one = which()[0];
      if (!one) break;
      await m.tidy(); // no turret in the hand while it drives
      // The last stops are beside one that was out of reach: the tank comes to a stand up to 2.5 tiles off.
      const along = stop ?? (one.x - block.centre.x) * block.front.x + (one.y - block.centre.y) * block.front.y;
      const to = turn(block.centre, block.front, along, 0);
      await toward(to);
      const r = used(await m.drive(to, { shoot: gun, maxMs: within(HOME_MS) }));
      if (!r.ok) note(`to the turrets: ${r.reason}`);
      const seat = (await look()).position;
      for (const q of which().filter((x) => dist(x, seat) <= SEAT_REACH)) {
        if (enough()) return;
        if (await m.close(NEAR)) await quiet();
        await act(q);
      }
    }
  };
  const pick = async (q: Pos): Promise<void> => {
    const x = await m.pick(q);
    if (x.ok) { picked++; mine = mine.filter((u) => u !== q); } else note(`not picked up at ${at(q)}: ${x.reason}`);
  };
  const pickUp = (): Promise<void> => visit(() => mine, pick, () => left() < -HOME_SECONDS * 1000 / 2);
  /** Turrets of an earlier call that stand empty get magazines again as far as the bag and the trunk go; the others are picked up. Why the call ends; undefined: it goes on. */
  const refill = async (pickDry = true): Promise<string | undefined> => {
    const none = await m.empty(), dry = new Set(mine.filter((q) => none.some((e) => dist(e, q) < 1)));
    if (!dry.size || (!pickDry && count((await m.me()).inventory, MAGAZINE) + count((await m.tank())?.trunk ?? [], MAGAZINE) < PER_TURRET)) return undefined;
    const inBag = async () => count((await m.me()).inventory, MAGAZINE), want = dry.size * PER_TURRET;
    let has = await inBag();
    if (has < want && count((await m.tank())?.trunk ?? [], MAGAZINE)) { await m.load({ shells: 0, magazines: 0, fuel: [], unpack: { [MAGAZINE]: want } }); has = await inBag(); }
    note(`${dry.size} turrets of the block are empty, ${has} magazines in the bag`);
    await visit(() => mine.filter((q) => dry.has(q)), async (q) => {
      if (has >= PER_TURRET) {
        const f = await m.fill([q]);
        if (f.ok) { has -= PER_TURRET; dry.delete(q); return; }
        note(`not loaded at ${at(q)}: ${f.reason}`);
      }
      if (pickDry) await pick(q); // an empty one holds nothing up
      else dry.delete(q);
    }, () => left() <= 0 || !!silent);
    await back();
    return mine.length < FEWEST && has < PER_TURRET ? 'the magazines are used up' : undefined;
  };
  /** The block is given up for another place; what could not be picked up is remembered. With a gun that does not fire it stays for the next call. */
  const moveOn = async (): Promise<void> => { if (silent) return; await pickUp(); behind.push(...mine); mine = []; block = undefined; };
  let clear: { of: Block; at: Clear } | undefined;
  /** One pass at a target: out of the block, along a lane with room, round at its end and back, never standing between. */
  const strike = async (target: Nest, turnAt: number): Promise<{ back?: string; hit: boolean; reason?: string }> => {
    let why_: string | undefined;
    const b = block!, before = killed.length;
    if (clear?.of !== b) clear = { of: b, at: await landOf(m.ground, [b.centre, ...nest], 45) };
    const lanes = lanesOf(clear.at, b, target, nest, known).filter((l) => l.half >= HALF);
    if (!lanes.length) return { hit: false, reason: NO_GROUND };
    const lane = lanes[(turnAt >> 1) % Math.min(3, lanes.length)]!, gate = turn(b.centre, b.front, GATE, 0), here = (await look()).position;
    await m.face(b.front);
    stand = 0;
    const loop = loopIn(lane, dist(here, b.centre) < Math.max(14, 4 - (b.behind ?? 0)) ? here : b.wait, gate, b.wait, turnAt % 2 ? -1 : 1, clear.at);
    const r = used(await m.sweep(loop, b.wait, { lane, gate, clear: clear.at, maxMs: within(90_000), back: async () => { const s = await look(); why_ = goBack(s) ?? await over(); return !!why_; } }));
    return { ...(why_ ? { back: why_ } : {}), hit: killed.length > before, ...(r.ok ? {} : { reason: r.reason ?? 'it stopped' }) };
  };

  try {
    const first = await lookAtMap();
    known = [...first.nests]; nest = linkedBase(known, o.target);
    const again = o.again && { ...o.again, wait: turn(o.again.centre, o.again.front, o.again.behind ?? STANDS[0]!, 0), spots: o.again.spots.filter((q) => first.turrets.some((t) => dist(t, q) < 1.5)) };
    const standing = again?.spots.length ?? 0;
    const none = standing ? await m.empty() : [], shown = standing ? await m.turrets() : [], isAt = (l: Pos[], q: Pos) => l.some((e) => dist(e, q) < 1);
    const empty = again?.spots.filter((q) => isAt(none, q)).length ?? 0, unseen = again?.spots.filter((q) => !isAt(shown, q)).length ?? 0;
    if (!nest.length && !standing) return cannot(`no worm or spawner is known within 40 tiles of ${at(o.target)}`);
    const what = whatStands(nest), big = nest.length ? refuses(nest) : undefined;
    size = Math.max(nest.length, standing ? again!.of ?? 0 : 0);
    const turrets = turretsFor(size);
    checked = kitClass(size);
    maxMs = Math.min(o.maxSeconds ?? secondsFor(size), secondsFor(size)) * 1000;
    const me = await m.me(), now0 = await m.tank(), t = now0?.seated && now0.name === 'tank' ? now0 : null, parked = t ? undefined : (await m.parked())[0];
    const held = t ?? (parked ? await m.holds(parked.position) : null), away = !t && !parked && !count(me.inventory, 'tank') ? o.away : undefined;
    if (parked && !held) note('what the parked tank holds could not be read: only its fuel counts');
    const tank: Kit['tank'] = t ? kitOf('seat', t) : parked ? { ...kitOf('parked', held), ...(held ? {} : { fuel: parked.fuel }) } : away ? kitOf('away', away.holds) : count(me.inventory, 'tank') ? { where: 'bag', fuel: 0 } : null;
    // A tank nobody has looked into: what it lacks shows only there.
    const bring = needs(nest, size), lack = away && !away.holds ? [] : lacking(bring, { inventory: me.inventory, armour: me.armour, tank, standing, empty }, standing > 0);
    const from = t ? t.position : parked?.position ?? away?.position ?? me.position;
    const own = parked?.position ?? away?.position, inside = parked ? held : away?.holds, walk = away && `walk to your tank, it stands at ${at(away.position)}, ${Math.round(dist(away.position, me.position))} tiles from you`;
    home = (standing ? again!.home : undefined) ?? from;
    if (o.dryRun) {
      const site = nest.length && !big ? await findSite(m.ground, from, nest, known, { people: await m.people(), size }) : undefined;
      const seconds = site?.ok ? Math.round(5 + site.way.way.reduce((s, q, i, w) => s + (i ? dist(w[i - 1]!, q) / Math.max(4, q.v) : 0), 0)) : 0;
      const holds = inside && Object.fromEntries([...inside.guns.flatMap((g) => (g.ammo ? [{ name: g.ammo, count: g.count }] : [])), ...inside.fuel, ...inside.trunk].reduce((s, i) => s.set(i.name, (s.get(i.name) ?? 0) + i.count), new Map<string, number>()));
      return { ok: true, dry_run: true, cleared: false, killed, left: nest, nest: what, bring, lacking: lack, ...(own ? { tank: { where: away ? 'away' as const : 'parked' as const, x: own.x, y: own.y, tiles: Math.round(dist(own, me.position)), ...(holds ? { holds } : {}) } } : {}), ...(standing ? { left_standing: again!.spots, standing: again! } : {}),
        ...(site?.ok ? { block: { ...site.block.centre, from_nest: Math.round(site.off) }, way: { tiles: Math.round(site.way.tiles), seconds } } : {}), ...(site && !site.ok && site.first ? { first: site.first } : {}), ...(site && !site.ok && site.nearest ? { nearest: site.nearest } : {}),
        advice: big ? `do not: ${big}${standing ? `; your ${standing} turrets still stand at ${at(again!.centre)}: the same call without dry_run picks them up` : ''}` : site && !site.ok && lack.length && site.next?.startsWith('drive_to') ? `get what is lacking first: ${lack.join('; ')}. Then ${site.next} (${site.reason})`
          : walk && !lack.length && (!site || site.ok || site.next?.startsWith('drive_to')) ? `first ${walk}; then the same call`
          : site && !site.ok ? `not now: ${site.reason}${site.next ? `: ${site.next}` : ''}` : lack.length ? `get what is lacking first: ${lack.join('; ')}` : `go: about ${seconds + (turrets > TURRETS ? LARGE_REST_SECONDS : REST_SECONDS) + Math.max(0, turrets - standing) * PLACE_SECONDS} seconds` };
    }
    const named = standing ? { left_standing: again!.spots, standing: again! } : {};
    if (big && !standing) return cannot(big);
    if (walk && (big || !nest.length || !lack.length)) return cannot(`your tank is not here: ${walk}`, { ...named, next: `walk_to ${at(away!.position)}, then the same call` });
    if (big && slack(again!.centre, known) < -OFF_REACH) return cannot(`${big}; it has grown up to the ${standing} turrets of your block (left_standing)`, { ...named, next: 'leave those turrets, or pick them up when nothing is near' });
    if (lack.length && nest.length && !big) return cannot(`lacking: ${lack.join('; ')}`, { lacking: lack, bring, ...named });
    if (nest.length && !standing) { // before anything is loaded or moved: is there a side with room?
      const site = await findSite(m.ground, from, nest, known, { people: await m.people(), size });
      if (!site.ok) return cannot(site.reason, { ...(site.nearest ? { nearest: site.nearest } : {}), ...(site.first ? { first: site.first } : {}), next: site.next ?? 'another nest' });
    }
    const seat = await m.board();
    if (seat) return cannot(big ? `${big}; ${seat}` : seat, { ...named, ...(standing ? { next: `get to your tank: the same call picks up the ${standing} turrets in left_standing` } : {}) });
    o.boarded?.((await m.tank())?.position ?? from);
    started = true;
    if (again && standing) {
      // One that was never finished but holds enough is used as finished: it is given up when half of these are gone.
      block = again.behind !== undefined && again.placed === undefined && standing >= DEEP_LEAST ? { ...again, placed: standing } : again;
      mine = [...again.spots]; placed = mine.length;
    }
    const sat = await m.tank();
    const loaded = await m.load(loadOf(me.inventory, sat, { shells: 100, magazines: tankMagazines(size), spare: (Math.max(0, turrets - standing) + empty + unseen) * PER_TURRET, turrets: Math.max(0, turrets - standing), packs: bring.packs })); // those off the screen may be empty
    note(`loaded ${JSON.stringify(loaded.ok ? loaded.gave : loaded)}`);
    if (!loaded.ok) return answer(false, `the tank could not be loaded: ${loaded.reason}`);
    await widen();
    if (big) { // too much for this tank by now: only the turrets are fetched, on a way that keeps off the nest
      const r = used(await m.drive(again!.centre, { shoot: gun, off: known, maxMs: Math.max(1000, left()) }));
      if (r.ok) await pickUp(); else note(`to the turrets: ${r.reason}`);
      return answer(false, big, { next: mine.length ? `the same call picks up the ${mine.length} turrets in left_standing${r.ok ? '' : ` (the tank did not get there: ${r.reason})`}` : 'another nest' });
    }
    // A tank that comes damaged is repaired before it drives anywhere: under END_HEALTH the call would end at once, and so would the next.
    await look();
    await mend(MEND_HEALTH);
    // A large block that was never finished is taken up and put down again.
    if (standing && standing < (again!.behind !== undefined && again!.placed === undefined ? DEEP_LEAST : FEWEST)) await moveOn(); else if (await back() && standing && nest.length) why = (await refill()) ?? ''; // the tank may stand anywhere near its block
    let fails = 0, turnAt = 0;
    const unhit = new Set<Nest>();
    let missed: Nest | undefined; // passed once in reach with nothing hit: twice is enough from this side
    for (let n = 0; n < MOST_ROUNDS * (size > MEDIUM ? 2 : 1) && !why; n++) {
      if (!nest.length && !(await look(), nest.length)) break;
      if ((why = (await over()) ?? '')) break;
      if (block && dist(nearestTo(nest, block.centre), block.centre) > FAR_TARGET) { note('the block moves'); await back(); await moveOn(); if (silent) continue; }
      if (!block || !mine.length) { why = (await setUp()) ?? ''; if (!why && nest.length) await back(); continue; }
      await quiet();
      if (silent) continue; // over() says it
      await count_();
      // Behind a large block: half of it gone and it is over. Else under FEWEST hold no crowd.
      if (mine.length < (block.behind !== undefined && block.placed !== undefined ? Math.max(FEWEST, Math.ceil(block.placed / 2)) : FEWEST)) { why = `only ${mine.length} of the turrets are left`; break; }
      await mend(MEND_HEALTH);
      if (!nest.length) break; // the looks since have shown the last of it dead
      if (block.behind !== undefined && !(await m.close(NEAR))) { await refill(false); if ((why = (await over()) ?? '')) break; }
      const now = await m.tank();
      const low = now !== null && asCoal(now.fuel) < FUEL_LOW, empty = now !== null && !now.guns.some((g) => g.ammo === SHELL && g.count > 2), few = (inMachineGun(now) ?? Infinity) < FEW_MAGAZINES;
      if (now && (low || empty || few)) {
        await back();
        const bag = (await m.me()).inventory;
        if (empty && !count(bag, SHELL) && !count(now.trunk, SHELL)) { why = 'the cannon shells are used up'; break; }
        if (few && !count(bag, MAGAZINE) && !count(now.trunk, MAGAZINE)) { why = 'the magazines are used up'; break; }
        if (low && !asCoal(bag)) { why = 'the fuel is used up'; break; }
        const l = await m.load(loadOf(bag, now, { shells: 50, magazines: few ? RELOAD_MAGAZINES : 50, spare: 0 }));
        if (few && (inMachineGun(await m.tank()) ?? 0) < FEW_MAGAZINES) { why = `the machine gun could not be loaded: ${l.ok ? l.short?.join('; ') ?? 'nothing went in' : l.reason}`; break; }
      }
      const free = nest.filter((q) => ![...unhit].some((u) => dist(u, q) < 1));
      if (!free.length) {
        if (tried.length) { why = `no free ground to shoot from at the ${whatStands(nest)} left: trees, cliffs or water stand round it`; break; }
        note('what is left cannot be hit from this side: the block moves');
        tried.push(block.centre); unhit.clear();
        await back(); await moveOn();
        continue;
      }
      const target = nearestTo(free, block.centre), r = await strike(target, turnAt++);
      note(`at ${target.worm ? target.name ?? 'worm' : 'spawner'} ${at(target)}: ${r.hit ? 'hit' : 'no kill'}${r.back ? `, back: ${r.back}` : ''}${r.reason ? `, ${r.reason}` : ''}, health ${Math.round(health)}, ${nest.length} left`);
      if (r.reason === NO_GROUND) { unhit.add(target); continue; }
      if (r.hit || !missed || dist(target, missed) > 1) { missed = r.hit || r.back ? undefined : target; } else if (!r.back) { unhit.add(target); missed = undefined; }
      fails = r.hit ? 0 : fails + (r.back ? 0.5 : 1);
      // A large nest: what turns it back from every pass may be its own health, which it cannot mend with enemies about.
      if (fails >= MOST_FAILS) why = size > PLAIN && r.back && unmended === ENEMIES_NEAR && health < maxHealth * BACK_HEALTH
        ? `enemies stay too near to repair the tank: at ${Math.round((100 * health) / maxHealth)} % health it turns back from every pass`
        : `no way to hit the ${target.worm ? 'worm' : 'spawner'} at ${at(target)}: trees, cliffs or water stand round it`;
      await back();
      if (silent) why = silent; // that is why nothing was hit
    }
    if (nest.length && !why) why = 'too many rounds';
    let then = afterwards(why, after, turretsFor(size));
    if (block) { await back(); await mend(why ? 0.95 : MEND_HEALTH); }
    const worn = !!maxHealth && health < maxHealth * END_HEALTH;
    const lowTank = worn && /% health/.test(why);
    if (block?.behind !== undefined && nest.length && (lowTank || /of the turrets are left/.test(why))) {
      const reason = `broke off for good: ${lowTank ? `the tank is down to ${Math.round((100 * health) / maxHealth)} % health and could not be repaired${unmended ? ` (${unmended})` : ''}` : why}`;
      note(`${reason}: home`);
      const r = used(await m.drive(home, { shoot: gun, off: known, maxMs: within(HOME_MS * 2) }));
      const stays = mine.length;
      block = undefined; // not taken up again
      return answer(false, reason, { broke_off: true, next: `leave the ${stays} turrets that stand out there${r.ok ? '' : `; the tank did not get home: ${r.reason}`}; repair and restock before another nest` });
    }
    if (/% health/.test(why) && !after) then = { ...then, next: health >= maxHealth * BACK_HEALTH ? `the tank is repaired (${Math.round((100 * health) / maxHealth)} %): ${GOES_ON}`
      : `repair the tank first${unmended ? ` (here it was not: ${unmended})` : ''}: ${PACK} in your bag, nothing near, then repair_area at ${at((await m.tank())?.position ?? o.target)} with radius 5; then ${GOES_ON}` };
    if (!nest.length) {
      if (left() > -HOME_SECONDS * 500) await pickUp();
      const l = await o.look().catch(() => undefined); // the map over the dead nest: the team's record of it
      if (l) nest = linkedBase(alive(l.nests), o.target);
    } else if (!then.keep) await pickUp();
    await count_();
    const stays = mine.length + behind.length, stands = block && mine.length ? (await m.tank())?.position : undefined;
    const far = stands && Math.min(dist(stands, block!.centre), dist(stands, block!.wait)) > FROM_HOME ? `the tank did not get back between its turrets: it stands at ${at(stands)}, they at ${at(block!.centre)}; ` : '';
    const first_ = behind.length ? `pick up the ${behind.length} turrets that stand where the block was before (in left_standing) yourself; ` : '';
    if (nest.length) return answer(false, why || 'some of it still stands', { next: `${far}${first_}${!then.keep && mine.length ? `pick up the ${mine.length} turrets in left_standing, then ` : ''}${then.next}` });
    return answer(true, undefined, stays ? { next: `${far}${first_}${mine.length ? 'the same call picks the turrets up' : 'nothing else is left to do'}` } : {});
  } catch (x) {
    let e = x, home = false;
    if (block && !(e instanceof Lost || e instanceof Cancelled)) {
      note(`${(e as Error).message}: home to the block`);
      try { home = await back(0, true); } catch (y) { if (y instanceof Lost || y instanceof Cancelled) e = y; else note(`home: ${(y as Error).message}`); }
    }
    if (e instanceof Lost) {
      note('the tank is lost');
      if (block) await m.run(block.centre).catch(() => {});
      return answer(false, 'the tank was destroyed', { next: block ? 'you are on foot: stay between the turrets until nothing is near' : 'you are on foot: walk away from the nest' });
    }
    if (e instanceof Cancelled) return answer(false, e.message, { interrupted: e.why, next: 'you may sit in the tank still: the same call goes on from here' });
    return answer(false, (e as Error).message, block ? { next: home ? 'the tank is back between its turrets: the same call goes on from here' : `the tank did not get back to its turrets at ${at(block.centre)}: the same call drives on from there` } : started ? { next: 'no turrets are down: the same call again' } : {});
  } finally {
    await cleanup(() => m.release()).catch(() => {});
    await unzoom?.().catch(() => {});
  }
}

class Lost extends Error {}
const GOES_ON = 'the same call goes on from here';
/** After a call that ended for this reason: whether the block stays for the next one, and what comes next. */
export function afterwards(why: string, after?: string, turrets = TURRETS): { keep: boolean; next: string } {
  if (after) return { keep: false, next: after };
  if (/^only \d+ turrets could be put down/.test(why)) return { keep: false, next: `the same call again, with ${turrets} ${TURRET} in your bag` };
  if (/^the turrets could not be loaded/.test(why)) return { keep: false, next: `the same call again, with ${turrets * PER_TURRET} ${MAGAZINE} for the turrets in your bag` };
  if (/^the tank did not get to a place/.test(why)) return { keep: false, next: 'another nest' };
  if (/does not fire|could not be chosen|^the machine gun could not be loaded/.test(why)) return { keep: true, next: GOES_ON };
  const used = /shells/.test(why) ? `20 ${SHELL} or more` : /magazines are used up/.test(why) ? `${RELOAD_MAGAZINES} ${MAGAZINE} or more for the tank and ${PER_TURRET} for each empty turret` : /fuel/.test(why) ? `${FUEL_COAL} coal, ${FUEL_COAL / 3} solid-fuel or 3 rocket-fuel` : /turrets are left/.test(why) ? `${turrets} ${TURRET} in all` : '';
  if (used) return { keep: true, next: `bring ${used} in your bag, then ${GOES_ON}` };
  if (/health/.test(why)) return { keep: true, next: `repair the tank, then ${GOES_ON}` };
  return /out of time|somebody waits|too many rounds/.test(why) ? { keep: true, next: GOES_ON } : { keep: false, next: 'another nest' };
}
/** A nest missing in a look this near is dead: farther off its chunk may lie under fog. */
const SEEN_TILES = 60;
/** Tiles kept from the nests that are not the target's, or their worms' reach. */
const KEEP_OTHERS = 40;
const LOOK_MS = 150; // between two decisions, with the look itself about five a second
const PASSED_TILES = 6;
const MOST_LEGS = 11;
const AHEAD_S = 0.2; // seconds until a new way is followed
const nearestTo = (l: Nest[], p: Pos): Nest => l.reduce((a, b) => (dist(b, p) < dist(a, p) ? b : a));
/** The map tells no worm sizes: those seen on the screen are kept. */
const merge = (known: Nest[], map: Nest[]): Nest[] => map.map((n) => ({ ...n, ...(n.name ? {} : { name: known.find((k) => dist(k, n) < 2)?.name }) })).map(({ name, ...n }) => (name ? { ...n, name } : n));
/** A turret there would stand on the tank. */
const hits = (q: Pos, seat: Pos): boolean => dist(q, seat) < 3;

/** The way through these places, in their order, with its corners rounded and the speeds for the whole of it. Undefined: no way to the last. */
export async function through(ground: ReadBlock, from: Pos, places: Pos[], off: Pos[], people: Pos[]): Promise<Way[] | undefined> {
  const blocks = new Map<string, string>(), read: ReadBlock = async (x, y) => { const k = `${x},${y}`; if (!blocks.has(k)) blocks.set(k, await ground(x, y)); return blocks.get(k)!; };
  const line: Pos[] = [from];
  for (const [i, to] of places.entries()) {
    const here = line.at(-1)!;
    if (dist(here, to) < 2.5) continue;
    const d = await planDrive(read, here, to, TANK, off, 1.5, people);
    if (d.ok && d.gap <= 4) line.push(...d.way.slice(1).map(({ x, y }) => ({ x, y }))); else if (i === places.length - 1) return undefined;
  }
  if (line.length < 2) return [];
  const xs = line.map((p) => Math.floor(p.x / BLOCK)), ys = line.map((p) => Math.floor(p.y / BLOCK));
  for (let y = Math.min(...ys) - 1; y <= Math.max(...ys) + 1; y++) for (let x = Math.min(...xs) - 1; x <= Math.max(...xs) + 1; x++) await read(x, y);
  const room = (p: Pos): number => {
    let least = 6;
    for (let j = -6; j <= 6; j++) for (let i = -6; i <= 6; i++) {
      const d = Math.hypot(i, j), x = Math.floor(p.x) + i, y = Math.floor(p.y) + j, bx = Math.floor(x / BLOCK), by = Math.floor(y / BLOCK);
      if (d < least && STOPPING.includes(blocks.get(`${bx},${by}`)?.[(y - by * BLOCK) * BLOCK + x - bx * BLOCK] ?? '0')) least = d;
    }
    return least;
  };
  return speeds(smooth(line, room), TANK, (p) => ({ v: speedFor(room(p), TANK.top) }));
}

/** Where it turns round to go home from here: a turn that stays in the lane, to its middle first. None: there is no room for it here. */
export function homeward(v: Pick<Vehicle, 'name' | 'speed' | 'position' | 'heading'>, home: Pos, o: Pick<Pass, 'lane' | 'gate' | 'clear'>): Way[] | undefined {
  const s = v.speed * AHEAD_S, at = { position: { x: v.position.x + Math.sin(v.heading) * s, y: v.position.y - Math.cos(v.heading) * s }, heading: v.heading };
  const turns = ([1, -1] as const).map((side) => turnRound(v, at, side)).filter((l) => l.every((p) => aside(o.lane, p) <= HALF - 1.5)).sort((a, b) => aside(o.lane, a.at(-1)!) - aside(o.lane, b.at(-1)!));
  return turns[0] && drivable([...turns[0], o.lane.from, o.gate, home], o.clear);
}

/** Moves.sweep with the real keys. */
async function sweep(p: Player, ground: ReadBlock, loop: Way[], home: Pos, o: Pass): Promise<Rode> {
  const t0 = Date.now(), v = await readVehicle(p.bridge, p.name);
  const out = (ok: boolean, reason?: string, more: Partial<Rode> = {}): Rode => ({ ok, ...(reason ? { reason } : {}), position: v?.position ?? home, tiles: 0, seconds: (Date.now() - t0) / 1000, crashes: 0, health: v?.health ?? 0, maxHealth: v?.maxHealth ?? 0, rounds: { cannon: 0, 'machine gun': 0 }, ...more });
  if (!v) return out(false, 'the tank was destroyed', { lost: true });
  let on = true, other: Way[] | undefined, failed: unknown, now = v, turned = false, index = 0, tiles = 0, crashes = 0, jam: Tried | undefined;
  const rounds = { cannon: 0, 'machine gun': 0 };
  const farthest = loop.reduce((m, q, i) => (dist(q, home) > dist(loop[m]!, home) ? i : m), 0);
  const watch = (async () => {
    try {
      for (; on && !turned; await rest(LOOK_MS)) {
        if (!(await o.back())) continue;
        if (index >= farthest - PASSED_TILES) turned = true; // the loop leads home from here
        else if ((other = homeward(now, home, o))) turned = true;
      }
    } catch (e) { failed = e; }
  })();
  const seen = (x: Vehicle) => {
    now = x;
    if (!turned) for (let i = index; i < Math.min(loop.length, index + 20); i++) if (dist(loop[i]!, x.position) <= dist(loop[index]!, x.position)) index = i;
    if (failed) throw failed;
  };
  try {
    for (let leg = 0; ; leg++) {
      if (failed) throw failed;
      // After anything that stopped it: home, inside the lane as long as there is a way.
      const people = leg ? await peopleNear(p.bridge, p.name, 100) : [];
      const way = !leg ? loop : (await through(inside(ground, o.lane, home, o.gate), now.position, [home], [], people)) ?? (await through(ground, now.position, [home], [], people));
      if (!way?.length) return out(!!way, way ? undefined : `no way for a tank back to ${at(home)}`, { tiles, crashes, rounds });
      other = undefined;
      if (leg) await faceWay(p, now, way);
      const r = await shootWhileDriving(p, way, { maxMs: Math.max(1000, o.maxMs - (Date.now() - t0)), read: ground, people: () => peopleNear(p.bridge, p.name, 60), seen,
        enemy: async () => ((await query(p.bridge, ENEMY_CLOSE, { player: p.name, tiles: 10 })) as { close: number }).close > 0, next: () => { const w = leg ? undefined : other; other = undefined; return w; } });
      tiles += Math.round(r.tiles); crashes += r.crashes; rounds.cannon += r.rounds.cannon; rounds['machine gun'] += r.rounds['machine gun'];
      const end = { position: r.position, tiles, crashes, rounds, health: r.health, maxHealth: r.maxHealth };
      if (r.ok || r.interrupted || r.lost || !r.again || leg >= MOST_LEGS) return out(r.ok, r.reason, { ...end, ...(r.lost ? { lost: true } : {}), ...(r.interrupted ? { interrupted: r.interrupted } : {}) });
      turned = true;
      const stood = await readVehicle(p.bridge, p.name);
      if ((r.crashes || r.mob) && stood) jam = await unstick(p, stood, jam);
      now = (await readVehicle(p.bridge, p.name)) ?? now;
    }
  } finally {
    on = false;
    await watch;
  }
}

export function movesOf(p: Player, o: Pick<TankNestOptions, 'mine' | 'away'>): Moves {
  const drive = (r: Ride) => ({ shoot: r.shoot ?? false as const, ...(r.until ? { until: r.until } : {}), maxMs: r.maxMs ?? 60_000 });
  const near = async () => {
    const l = (await parkedNear(p.bridge, p.name, FETCH_TILES)).filter((c) => c.name === 'tank'), users = o.mine ? await carUsers(p.bridge, p.name, l.map((c) => c.position)) : [];
    return l.filter((c, i) => o.mine?.({ ...c, ...users[i] }) ?? true);
  };
  // The own tank is not in its own way, neither with the player in it nor standing beside.
  const wrapGround: ReadBlock = async (x, y) => readGround(p.bridge, p.name, (await readVehicle(p.bridge, p.name))?.position ?? (await near())[0]?.position ?? o.away?.position)(x, y);
  return {
    now: Date.now,
    me: async () => { const [s, c] = await Promise.all([p.self(), readCombat(p.bridge, p.name)]); noteKinds(p.bridge, c); return { position: s.position, inventory: s.inventory, armour: c.armour, health: c.health }; },
    tank: () => readTank(p.bridge, p.name),
    sight: () => readSight(p.bridge, p.name),
    close: async (tiles) => ((await query(p.bridge, ENEMY_CLOSE, { player: p.name, tiles })) as { close: number }).close,
    turrets: async () => (await readScreen(p.bridge, p.name)).turrets,
    empty: async () => (await readCombat(p.bridge, p.name)).turrets.filter((t) => t.empty),
    people: () => peopleNear(p.bridge, p.name, 200),
    ground: wrapGround,
    parked: near,
    holds: (at) => readTank(p.bridge, p.name, at),
    board: async () => {
      const v = await readVehicle(p.bridge, p.name);
      if (v?.name === 'tank') return undefined;
      if (v && !(await leave(p))) return `you sit in a ${v.name} and could not get out`;
      let to = (await near())[0]?.position;
      if (!to) {
        for (const s of await spotsFor(p as unknown as DriveToHands, (await p.self()).position)) { const r = await p.place('tank', s); if (r.ok) { to = r.entity.position; break; } }
        if (!to) return 'no tank of yours near, and none could be put down here';
      }
      await p.clearCursor(); await p.closeGui();
      if (dist((await p.self()).position, to) > 3.5) { const w = await p.walkTo(to, 2.6, 30_000); if (!w.ok && dist((await p.self()).position, to) > 4) return `could not get to the tank: ${w.reason}`; }
      return (await enter(p, 'tank')) ? undefined : 'could not get into the tank';
    },
    load: (l) => loadTank(p, l),
    drive: (to, r) => shuttle(p, to, { ...drive(r), off: r.off ?? [] }),
    sweep: (loop, home, r) => sweep(p, wrapGround, loop, home, r),
    wide: () => wideView(p),
    face: (f) => face(p, Math.atan2(f.x, -f.y)),
    fire: (f) => shootFrom(p, f),
    mend: (maxSeconds) => repairTank(p, { maxSeconds }),
    place: (q) => p.place(TURRET, q, { walk: false, keepCursor: true }),
    fill: async (l) => (l[0] ? p.insertInto({ name: TURRET, position: l[0] }, MAGAZINE, PER_TURRET, { exact: true, also: l.slice(1) }) : { ok: true }),
    pick: (q) => p.pickUpEntity({ name: TURRET, position: q }),
    tidy: async () => { await p.clearCursor(); },
    run: async (to) => { await p.walkTo(to, 1.5, 15_000); },
    release: () => p.releaseAll(),
  };
}
