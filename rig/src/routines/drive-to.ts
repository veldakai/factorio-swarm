// drive_to: get into the own car (or put one down from the bag), fuel it, drive to a place over the known map, get out.
// The way is drive-path.ts, the driving drive.ts. Fuel for the way is reckoned first and filled up from the bag and the trunk. An
// attack on the way does not stop it: a car outruns biters. A call ends with the player beside the car, or still in it when enemies are
// close by or, after a failure, the place is not safe. Teammates are driven round, never at. No drive ends among enemies or beside a nest,
// whatever the reason: it goes on to a safe place first (run), without a stop. Out there the player stays in the car.
import { ENEMY_CLOSE, noteFailedDrive, OUT_TILES, type Player, type Result } from '../player.ts';
import { Cancelled, cleanup, endWanted, endWish, inputStop, type EndWish, type StopReason } from '../cancel.ts';
import { ahead, backOff, besides, bodyOf, driveWay, enter, leave, menace, parkedNear, peopleNear, readTrunk, readVehicle, restingPlace, standStill, turnBack, turnRoundBackwards, VEHICLES, type Menace, type Parked, type Track, type Vehicle } from '../drive.ts';
import { FARTHEST, KEEP, planDrive, readGround, speeds, wrap, type Drive, type Foe, type Way } from '../drive-path.ts';
import { quickWay } from '../escape.ts';
import { KEYS } from '../keys.ts';
import { aimNear, type AimHands } from './aim.ts';
import { noteWorms, seenMobs } from '../refuge.ts';
import { wormRange } from './clear-nest.ts';
import { routeArea, TURRET_TILES, type Danger } from '../safe-route.ts';
import type { Step } from '../bridge.ts';
import { query, type Pos } from '../senses.ts';
import { enemiesInSight, knownTo, LINK_TILES, readThreats, seenSoFar, type InSight, type Nested } from '../threats.ts';
import { BLOCK } from '../wayfind.ts';

export const DRIVE_TO = { name: 'drive_to', version: 1 } as const;
/** A parked car this near is fetched. */
export const FETCH_TILES = 50;
/** An own car not found at its place is not lost with an empty one of its name this near to there (it was pushed), or somebody this near (one who sits in it). */
const NUDGE_TILES = 5, IN_CAR_TILES = 2;
/** Nearer than this one walks. */
export const LEAST_TILES = 40;
export const DRIVE_SECONDS = 240;
/** What a vehicle is fuelled with and what one piece gives (MJ), the best first. */
export const FUELS: [item: string, mj: number][] = [['rocket-fuel', 100], ['solid-fuel', 12], ['coal', 4], ['wood', 2]];
/** What the engine takes (MW), with the gas held. */
const ENGINE: Record<string, number> = { car: 0.15, tank: 0.6 };
/** So much more than the planned way takes must be there, or the drive does not start. */
export const FUEL_MARGIN = 1.5;
const THERE_AND_BACK = 2; // filled up to so many times that, when there is as much
const AWAY_SECONDS = 20; // of driving: with less in it, it is fuelled also before a drive away from enemies
const MOST_REFUELS = 3; // under way in one call
const MOST_BLIND = 30; // new ways in one call because something showed on land nobody had seen
const MOST_CRASHES = 8, SAME_PLACE = 3, SAME_TILES = 6;
const LEAVE_MS = 1500;
const END_MS = 5000; // after LATE_MS the drive is stopped wherever it is
const ROOM_AHEAD = 10;
const MOST_MOBS = 12;
const MOB_TILES = 10;
/** With an enemy this near the player stays in the car, and a new order waits. */
export { OUT_TILES };
/** A drive that is to end (an order, its time) ends where no known nest is this near and no enemy is on the screen, or under loaded turrets of the team. */
export const SAFE_NEST_TILES = 100;
export const SCREEN_TILES = 64;
/** For such a place it drives on at most so long. */
export const LATE_MS = 90_000;
type Wish = EndWish | 'time' | 'away' | 'turned';
const WISHES: Record<Wish, string> = { order: 'a new order came', urgent: 'an urgent order came', time: 'the time for this call ran out', turned: 'turned back', away: 'away from the enemies' };
const WAITS: Record<Wish, string> = { order: 'the new order waits; ', urgent: 'the urgent order waits; ', time: '', away: '', turned: '' };
const CLEAR_TILES = 35, CLEAR_MS = 20_000; // away from enemies after a failure: until none is this near, at most so long
/** After turning away it goes back until the nests that came in sight are this far off, and plans there. */
const SAFE_TILES = 80;
const GROUP_TILES = 20; // enemies nearer to one another are one crowd
const FLEE_MS = 30_000; // the way back at the most
/** The drive to a safe place, without a stop, takes at most so long. */
export const RUN_MS = 120_000;
/** Nobody comes after it any more: none seen that does for so many ticks. */
const CALM_TICKS = 300, LOST_TICKS = 900; // the second: when more than it may stand with came after it
/** With no more than so many after it a vehicle stands at a place without turrets. Measured on 2.1.28: 5 medium biters destroyed a car with 267 health before it was off again, 3 took 170 of its 450; a big one takes 6 of the 2000 of a tank with a bite. */
export const STANDS_WITH: Record<string, number> = { car: 3, tank: 5 };
const JOIN_AHEAD = 45; // tiles: the way home joins its way so far ahead, more when it was planned too slowly
/** With followers near, no turn onto the way home is slower than this (tiles/s): slower, they are upon it and hold it. */
export const JOIN_SPEED = 9;
const JOIN_NEAR = 20; // tiles: so near they count for that
const JOIN_SHARE = [1, 0.8, 0.6]; // of full speed, in the turns tried
const JOIN_LOOK = 150, JOIN_TURN = 80; // tiles of the way home a turn may meet it on; tiles from the join in which it may not be slow
const JOIN_BEND = 0.6; // rad between the end of the turn and the way home there
const JOIN_HURT = 0.05, HURT_A_SECOND = 15, MOST_PATIENCE = 4; // of its health the followers may take in the turn, reckoned for each second one is at it; more with every refusal for that, up to so many times
const JOIN_AGAIN = 60; // ticks to the next try after a turn that is not taken
const MEETS: Record<string, number> = { car: 1.5, tank: 0 }; // measured on 2.1.28: a car that met 3 medium biters stood for 6 s and lost 170 health, one that met 8 was destroyed
const FOLLOWER_SPEED = 14, FOLLOWER_REACH = 4, PICK_UP = 5; // tiles/s, tiles, tiles/s2
const PASS_TILES = 35; // tiles before the end of the way home it goes on past the turrets when a crowd comes after it: later it would have slowed down for the end
const TO_THE_END = 150; // tiles of the way to turrets it drives on, though it is safe already
const END_TILES = 12; // before the end of the way home: not safe there, it goes on
const PASS_AGAIN = 60, MOST_PASSES = 4; // tiles from the turrets after which it comes past them again, with followers left, and how often
const MOST_HELD = 4; // times held up by more than STANDS_WITH on the way out: then it goes to safety
const MOST_TRIES = 25; // new starts on that drive
const GUN_TILES = 20; // the machine gun of a tank reaches so far
/** With more than so many after it nothing is reached any more: it turns home. Measured on 2.1.28, drives with so many sent after it: a car with 15 came home with 412 and 450 of 450 health, a tank with 40 with 1994 of 2000. */
export const MOST_FOLLOWERS: Record<string, number> = { car: 15, tank: 40 };
const MANY_TICKS = 60; // for so long
/** A car drives no way that comes so near to a nest, a worm or a group of more than STANDS_WITH.car enemies it knows of, and turns home when such a group comes in sight that near to its way.
 *  Measured on 2.1.28: a car that came past 9 medium biters was lost. A tank has rules of its own (menace, MOST_FOLLOWERS). */
export const CAR_KEEP = 40;
const CAR_NEARER = 5; // tiles: what stands within CAR_KEEP of the start counts only when the way comes so much nearer to it
const CAR_AHEAD = 140; // tiles of the way ahead: all it sees
/** What to do where a car does not drive. */
export const CAR_CHOICE = 'take the tank (drive_to with a tank within 50 tiles or in your bag), or walk there behind gun turrets: put them down loaded, go on from their cover, pick them up and put them down again';
const STOP_SECONDS = 1; // more than the way takes at its speed now
const ARRIVING = 80; // tiles left of the way: with more than FOLLOWED behind it, or more than STANDS_WITH upon it there, it does not go and stand there
const CHASE_CLEAR = 15; // tiles an enemy stands before the nests, seen from the car: it comes after it
/** An enemy in sight this near is one that comes after it; one farther off when it came so much nearer (tiles/s) since a look some ticks ago. Biters run 9 to 18 tiles/s. */
export const CHASE_NEAR = 40, CHASE_SPEED = 4;
const CHASE_FASTEST = 20;
export const CHASE_TICKS = [20, 120] as const;
/** No way comes nearer to a nest that came in sight in this call, nor to a worm whose size nobody has seen: a big worm reaches 38. A known worm: its reach and REACH_MARGIN. */
export const NEW_NEST_KEEP = 42, REACH_MARGIN = 4;
const CHASE_TRACK = 24; // tiles driven: with less there is no way back, and it pushes on through enemies
const MOST_TURNS = 5; // away from enemies in one call
const HURT_TICKS = 240; // health lost within so long counts
/** A car (450 health) that goes on into land nobody has seen turns back when an enemy hurts it, or when so many come after it for so long (ticks). */
export const FOLLOWERS = 4, FOLLOW_TICKS = 180;
/** More enemies than this that ran after it within FOLLOW_TILES are told at the end of a drive: they catch up with whoever stands there. */
export const FOLLOWED = 5, FOLLOW_TILES = 100;
const WANDER = 3; // tiles an idle one moves between two looks
const FOLLOW_KEEP = 3600; // ticks: those seen longer ago have given up or are far behind
/** The dry run says how much of the land so near to the place nobody has seen. */
const UNSEEN_TILES = 100;
/** Nests this near to the way are named in the answer. */
const NEST_TOLD = 100;
const PEOPLE_PLAN = 200, PEOPLE_DRIVE = 60; // tiles in which people are looked for: for a new way, and under way
const MOST_YIELDS = 12, MOST_WAITS = 10, WAIT_MS = 500; // for somebody on the way
const ENTER_TILES = 4; // entering worked from 4 tiles and failed from 5
/** A drive may grow to this many times its first length while new land comes on the map. */
const LONGER = 1.5;
const WALK_SPEED = 8.9; // tiles/s, for the comparison in a dry run

export type DriveToHands = Pick<Player, 'bridge' | 'name' | 'seq' | 'key' | 'tap' | 'releaseAll' | 'until' | 'self' | 'walkTo' | 'place' | 'putInSlot' | 'pickFromSlot' | 'clearCursor' | 'closeGui' | 'closeMap' | 'nearby'> & Partial<AimHands>;
export type DriveToOptions = {
  dryRun?: boolean; maxSeconds?: number;
  /** Whether this standing car may be taken. Default: any. */ mine?: (c: Parked & CarUser) => boolean;
  /** Told of every new start on the way and why (live tests print it). */ log?: (line: string) => void;
  /** The car stands somewhere else now. loose: it was last seen there, rolling or with the player in it. */ moved?: (name: string, from: Pos, to: Pos, loose?: boolean, seen?: Rolling) => void;
  /** Told once a second where the car is under way, so that a killed call does not lose it. */ underWay?: (name: string, from: Pos, to: Pos, seen: Rolling) => void;
  /** Where this agent's own cars stand by its record. within: last seen rolling there, it stands at most so many tiles from it. */ where?: () => { name: string; position: Pos; within?: number }[];
  /** This car is not there any more. */ gone?: (name: string, at: Pos) => void;
  /** Only away from the enemies in sight (drive-away.ts): ends at the first safe place, and the player stays in the car. */ away?: boolean;
};
/** How a car moved when it was last seen: tiles/s, and the game tick. */
export type Rolling = { speed: number; tick: number };
/** Who used a standing car last, as its description on the screen names them ("Last user"), and the tick of the look. No by: the game does not say. */
export type CarUser = { by?: 'you' | 'other'; tick?: number };
type Car = { name: string; x: number; y: number };
export type DriveToResult = Result<{ position: Pos; from_target: number; tiles: number; seconds: number; car: Car & { health: string }; crashes?: number; note?: string; next?: string }>;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const r1 = (n: number) => Math.round(n * 10) / 10;
const spotKey = (p: Pos) => `${p.x},${p.y}`;
const place = (p: Pos) => `${Math.round(p.x)},${Math.round(p.y)}`;
const carAt = (name: string, p: Pos): Car => ({ name, x: r1(p.x), y: r1(p.y) });

/** A free spot of 5 x 5 tiles without belts to put a car down, near but not under the player. It is put down facing north: a spot with room ahead first. */
export async function spotsFor(h: DriveToHands, at: Pos): Promise<Pos[]> {
  const read = readGround(h.bridge, h.name), blocks = new Map<string, string>();
  const cell = async (x: number, y: number) => {
    const bx = Math.floor(x / BLOCK), by = Math.floor(y / BLOCK), k = `${bx},${by}`;
    if (!blocks.has(k)) blocks.set(k, await read(bx, by));
    return blocks.get(k)![(y - by * BLOCK) * BLOCK + x - bx * BLOCK];
  };
  const spots: Pos[] = [];
  for (let dy = -7; dy <= 7; dy++) for (let dx = -7; dx <= 7; dx++) {
    const p = { x: Math.floor(at.x) + dx + 0.5, y: Math.floor(at.y) + dy + 0.5 }, d = dist(p, at);
    if (d >= 2.5 && d <= 7) spots.push(p);
  }
  spots.sort((a, b) => dist(a, at) - dist(b, at));
  const out: Pos[] = []; // a few, apart from one another: the game may still refuse one
  for (const ahead of [ROOM_AHEAD, 2]) for (const p of spots) {
    if (out.length >= 4 || out.some((q) => dist(p, q) < 2.5)) continue;
    let free = true;
    for (let j = -ahead; j <= 2 && free; j++) for (let i = -2; i <= 2 && free; i++) free = (await cell(Math.floor(p.x) + i, Math.floor(p.y) + j)) === '0';
    if (free) out.push(p);
  }
  return out;
}

const CAR_USERS = `local P = game.get_player(A.player)
local out = {}
for i, q in ipairs(A.at) do
  for _, e in ipairs(P.surface.find_entities_filtered{position = q, radius = 0.3, type = 'car', force = P.force}) do
    local u = e.last_user
    if u then out[#out + 1] = {i = i, by = u.index == P.index and 'you' or 'other'} end
  end
end
return helpers.table_to_json{tick = game.tick, users = out}`;
/** Who used the cars standing at these places last, in their order. */
export async function carUsers(b: Player['bridge'], player: string, at: Pos[]): Promise<CarUser[]> {
  if (!at.length) return [];
  const r = await query(b, CAR_USERS, { player, at: at.map((p) => ({ x: p.x, y: p.y })) }) as { tick: number; users: { i: number; by: 'you' | 'other' }[] };
  const users = Array.isArray(r.users) ? r.users : []; // an empty Lua table arrives as {}
  return at.map((_, k) => { const by = users.find((u) => u.i === k + 1)?.by; return { tick: r.tick, ...(by ? { by } : {}) }; });
}

const AWAY = 'drive_to a place away from the enemies: a walk does not get out among them';
const AWAY_ON_FOOT = 'drive_to another place away from the enemies; when the car cannot drive, walk_to gets out now';
const ASK = 'ask them in chat to step aside, then drive_to again';
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Open ground for some 7 tiles behind the vehicle. */
async function freeBehind(h: DriveToHands, v: Vehicle): Promise<boolean> {
  const read = readGround(h.bridge, h.name, v.position), f = { x: Math.sin(v.heading), y: -Math.cos(v.heading) };
  for (let a = 1; a <= 8; a++) for (const s of [-1, 0, 1]) {
    const x = Math.floor(v.position.x - f.x * a - f.y * s), y = Math.floor(v.position.y - f.y * a + f.x * s), bx = Math.floor(x / BLOCK), by = Math.floor(y / BLOCK);
    if (!'0b'.includes((await read(bx, by))[(y - by * BLOCK) * BLOCK + x - bx * BLOCK]!)) return false;
  }
  return true;
}

const rolling = (way: Way[]) => way.reduce((s, p, i) => s + (i ? dist(way[i - 1]!, p) / Math.max(4, p.v) : 0), 0);
const secondsFor = (way: Way[]) => 5 + 1.2 * rolling(way);

// ---------- fuel

const FUEL = `local P = game.get_player(A.player)
local e = P.vehicle
if A.at then e = P.surface.find_entities_filtered{position = A.at, radius = 0.3, type = 'car', force = P.force}[1] end
if not e then return 'null' end
local fuel_slots, trunk = {}, {}
local f, t, b = e.get_fuel_inventory(), e.get_inventory(defines.inventory.car_trunk), e.burner
for i = 1, f and #f or 0 do
  local s = f[i]
  fuel_slots[i] = s.valid_for_read and {name = s.name, count = s.count, stack = s.prototype.stack_size, mj = s.prototype.fuel_value / 1e6} or {count = 0}
end
for i = 1, t and #t or 0 do
  local s = t[i]
  if s.valid_for_read and A.kinds[s.name] then trunk[#trunk + 1] = {slot = i, name = s.name, count = s.count} end
end
return helpers.table_to_json{fuel_slots = fuel_slots, burning = b and b.remaining_burning_fuel or 0, trunk = trunk}`;
export type FuelState = { /** The fuel slots, an empty one without a name. */ slots: { name?: string; count: number; stack?: number; mj?: number }[]; /** MJ left of the piece that burns. */ burning: number; /** Fuel in the trunk by slot. */ trunk: { slot: number; name: string; count: number }[] };
/** Fuel of the vehicle the player sits in, or of the own one standing at this place, as its window shows it: slots, the burning piece, and fuel in its trunk. */
export async function readFuel(b: Player['bridge'], player: string, at?: Pos): Promise<FuelState | null> {
  const r = await query(b, FUEL, { player, kinds: Object.fromEntries(FUELS.map(([n]) => [n, true])), ...(at ? { at: { x: at.x, y: at.y } } : {}) });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []); // an empty Lua table arrives as {}
  return r ? { slots: list(r.fuel_slots), burning: (r.burning ?? 0) / 1e6, trunk: list(r.trunk) } : null;
}
type Lot = { name: string; count: number };
const worth = (name: string | undefined) => FUELS.find(([n]) => n === name)?.[1] ?? 0;
const energyOf = (l: Lot[]) => l.reduce((s, i) => s + i.count * worth(i.name), 0);
const holds = (f: FuelState | null) => (f ? f.burning + f.slots.reduce((n, s) => n + s.count * (s.mj ?? worth(s.name)), 0) : 0);
/** MJ this vehicle takes for the way, with the margin. */
export const fuelFor = (name: string, way: Way[]): number => (ENGINE[name] ?? ENGINE.tank!) * Math.min(secondsFor(way), 3 * rolling(way)) * FUEL_MARGIN; // at the place already: none
const inCoal = (mj: number) => Math.ceil(mj / worth('coal'));

/** Fuel from the trunk and the bag into the vehicle the player sits in, stack by stack in its window, until it holds want MJ. A slot with a
 *  poorer kind is emptied only while there is less than enough. The vehicle must stand. */
export async function fillUp(h: Pick<DriveToHands, 'bridge' | 'name' | 'self' | 'putInSlot' | 'pickFromSlot' | 'clearCursor' | 'closeGui' | 'closeMap'>, want: number, enough: number): Promise<{ has: number; why?: string }> {
  let f = await readFuel(h.bridge, h.name), has = holds(f), why = '', opened = false;
  const emptied = new Set<number>();
  try {
    for (let i = 0; i < 12 && f && has < want; i++) {
      const v = await readVehicle(h.bridge, h.name);
      if (!v) break;
      const bag = (await h.self()).inventory, e = { name: v.name, position: v.position };
      const stock = FUELS.map(([name]) => ({ name, bag: bag.reduce((n, x) => n + (x.name === name ? x.count : 0), 0), slot: f!.trunk.find((t) => t.name === name)?.slot })).filter((s) => s.bag || s.slot);
      const put = stock.map((s) => ({ ...s, to: [f!.slots.findIndex((q) => q.name === s.name && q.count < (q.stack ?? 0)), f!.slots.findIndex((q) => !q.name)].find((k) => k >= 0) })).find((s) => s.to !== undefined);
      const poor = put || has >= enough || !stock.length ? -1 : f.slots.findIndex((q, k) => !emptied.has(k) && worth(q.name) < worth(stock[0]!.name));
      if (!put && poor < 0) break;
      if (!opened) { opened = true; await h.closeMap(); await h.clearCursor(); }
      if (put) {
        const slot = f.slots[put.to!]!, room = (slot.stack ?? Infinity) - slot.count;
        let r: { ok: boolean; reason?: string };
        if (put.slot) { r = await h.pickFromSlot(e, 'contents', put.slot); if (r.ok) r = await h.putInSlot(e, 'fuel', put.to! + 1); } else {
          const n = Math.min(room, put.bag, 50);
          r = await h.putInSlot(e, 'fuel', put.to! + 1, { item: put.name, n, min: Math.min(n, Math.max(1, Math.ceil((want - has) / worth(put.name)))) });
        }
        if (!r.ok) why = r.reason ?? 'it did not go in';
      } else {
        emptied.add(poor);
        const r = await h.pickFromSlot(e, 'fuel', poor + 1);
        if (!r.ok) why = r.reason;
      }
      await h.clearCursor();
      f = await readFuel(h.bridge, h.name);
      const now = holds(f);
      if (put && now <= has) { why ||= 'nothing went in'; break; }
      has = now;
    }
  } finally { if (opened) { await h.clearCursor(); await h.closeGui(); } }
  return { has, ...(why ? { why } : {}) };
}
/** Whether there is any fuel in the vehicle (the one the player sits in, or the own one at this place), its trunk or the bag. */
export const anyFuel = async (h: Pick<DriveToHands, 'bridge' | 'name' | 'self'>, at?: Pos): Promise<boolean> => { const f = await readFuel(h.bridge, h.name, at); return holds(f) + energyOf([...(f?.trunk ?? []), ...(await h.self()).inventory]) > 0; };
/** Groups of enemies: a place each. One mean of two crowds would lie between them, where nobody is. */
export function crowdsOf(units: Pos[]): (Danger & { units: number })[] {
  const out: { of: Pos[] }[] = [];
  for (const u of units) {
    const near = out.filter((g) => g.of.some((q) => dist(q, u) <= GROUP_TILES));
    const g = near[0] ?? (out.push({ of: [] }), out.at(-1)!);
    g.of.push(u);
    for (const o of near.slice(1)) { g.of.push(...o.of); out.splice(out.indexOf(o), 1); }
  }
  return out.map((g) => ({ x: g.of.reduce((n, u) => n + u.x, 0) / g.of.length, y: g.of.reduce((n, u) => n + u.y, 0) / g.of.length, worm: false, units: g.of.length }));
}

const enemyNear = async (h: DriveToHands, tiles = MOB_TILES): Promise<boolean> => ((await query(h.bridge, ENEMY_CLOSE, { player: h.name, tiles })) as { close: number }).close > 0;

const nearestOf = (way: Way[], p: Pos) => way.reduce((b, q, i) => (dist(q, p) < dist(way[b]!, p) ? i : b), 0);

/** Which of these enemies come after a car at this place. was: where enemies stood so many seconds before. */
export function chasing(units: Pos[], at: Pos, was: Pos[] = [], seconds = 0, near = CHASE_NEAR): Pos[] {
  return units.filter((u) => {
    if (dist(u, at) <= near) return true;
    if (!was.length || !seconds) return false;
    const w = was.reduce((a, b) => (dist(b, u) < dist(a, u) ? b : a)); // they have no names: the one that stood nearest is taken for it
    return dist(w, u) <= CHASE_FASTEST * seconds + 1 && dist(w, at) - dist(u, at) >= CHASE_SPEED * seconds;
  });
}

/** How many of these enemies run after a vehicle at this place. One as fast as they are they never get nearer to, so it counts that they ran towards it; those that stand or wander at a nest do not. In a dense column some are taken for standing: it is the least there are. */
export const running = (units: Pos[], at: Pos, was: Pos[], seconds: number): number => runs(units, at, was, seconds).length;
function runs(units: Pos[], at: Pos, was: Pos[], seconds: number): Pos[] {
  if (!seconds) return [];
  return units.filter((u) => dist(u, at) <= FOLLOW_TILES && !was.some((w) => dist(w, u) < WANDER) && was.some((w) => {
    const d = dist(w, u);
    return d >= CHASE_SPEED * seconds && d <= CHASE_FASTEST * seconds + 1 && (u.x - w.x) * (at.x - u.x) + (u.y - w.y) * (at.y - u.y) >= 0.7 * d * dist(u, at);
  }));
}

/** What followers do to a vehicle on this way, from its point join on, when all of them run at it: the seconds they are at it, each counted, and its least speed with one near.
 *  meets: the seconds one costs that it meets before its nose: a car is held by them, a tank pushes them aside. */
export function followersOn(way: Way[], speed: number, units: Pos[], join = 0, meets = 0): { at: number; least: number } {
  const near = units.filter((u) => dist(u, way[0]!) <= FOLLOW_TILES).map((u) => ({ ...u, met: false }));
  let v = Math.max(1, Math.abs(speed)), at = 0, least = Infinity;
  for (let i = 1; i < Math.min(way.length - 5, 2 * JOIN_LOOK); i++) {
    const o = way[i - 1]!, p = way[i]!, dt = dist(o, p) / v;
    v = Math.max(1, Math.min(p.v, v + PICK_UP * dt));
    for (const u of near) {
      const d = dist(u, p), go = Math.min(FOLLOWER_SPEED * dt, Math.max(0, d - 1.5));
      if (d > 0) { u.x += ((p.x - u.x) / d) * go; u.y += ((p.y - u.y) / d) * go; }
      if (i <= join) continue;
      if (d - go <= FOLLOWER_REACH) at += dt;
      if (!u.met && d <= FOLLOWER_REACH && (u.x - p.x) * (p.x - o.x) + (u.y - p.y) * (p.y - o.y) > 0) { u.met = true; at += meets; }
      if (i <= join + JOIN_TURN && d - go <= JOIN_NEAR) least = Math.min(least, p.v);
    }
  }
  return { at, least };
}

/** Turns at speed from a place on the way it drives onto the way home, the shortest first: an arc to either side, straight on, and into the way home, the shortest of each kind that is free. Each is the whole way from there. */
export async function turnsOnto(name: string, at: { position: Pos; heading: number }, home: Pos[], free: (p: Pos) => Promise<boolean>): Promise<Pos[][]> {
  const body = bodyOf(name), found: { line: Pos[]; tiles: number }[] = [], looked = new Map<string, Promise<boolean>>();
  const bearing = (a: Pos, b: Pos) => Math.atan2(b.x - a.x, -(b.y - a.y));
  const clear = (p: Pos) => { const k = `${Math.floor(p.x)},${Math.floor(p.y)}`; let r = looked.get(k); if (!r) looked.set(k, (r = free(p))); return r; };
  await Promise.all(JOIN_SHARE.flatMap((share) => [1, -1].map(async (side) => {
    const radius = (1.1 * body.top * share) / body.turn, arc: Pos[] = [{ ...at.position }], ways: { i: number; k: number; tiles: number }[] = [];
    for (let i = 0, heading = at.heading; i / radius < 1.5 * Math.PI; i++) {
      const a = arc.at(-1)!;
      if (i && !(await clear(a))) break;
      for (let k = 6; k < Math.min(home.length - 4, JOIN_LOOK); k += 3) {
        const w = home[k]!, straight = dist(a, w);
        if (straight >= 4 && Math.abs(wrap(bearing(a, w) - heading)) <= 2 / straight && Math.abs(wrap(bearing(w, home[k + 4]!) - heading)) <= JOIN_BEND) ways.push({ i, k, tiles: i + straight + home.length - k });
      }
      heading += side / radius;
      arc.push({ x: a.x + Math.sin(heading), y: a.y - Math.cos(heading) });
    }
    for (const { i, k, tiles } of ways.sort((a, b) => a.tiles - b.tiles)) {
      const a = arc[i]!, w = home[k]!, n = Math.round(dist(a, w)), line = [...arc.slice(0, i + 1), ...Array.from({ length: n - 1 }, (_, t) => ({ x: a.x + ((w.x - a.x) * (t + 1)) / n, y: a.y + ((w.y - a.y) * (t + 1)) / n }))], meet = line.length;
      let open = true;
      for (let j = i + 1; j < meet && open; j++) open = await clear(line[j]!);
      if (!open) continue;
      line.push(...home.slice(k).map(({ x, y }) => ({ x, y })));
      const to = Math.min(line.length - 1, meet + 12);
      for (let round = 0; round < 30; round++) for (let j = Math.max(1, meet - 12); j < to; j++) line[j] = { x: line[j]!.x / 2 + (line[j - 1]!.x + line[j + 1]!.x) / 4, y: line[j]!.y / 2 + (line[j - 1]!.y + line[j + 1]!.y) / 4 };
      for (let j = Math.max(1, meet - 12); j < to && open; j++) open = await clear(line[j]!);
      if (open) { found.push({ line, tiles }); break; }
    }
  })));
  return found.sort((a, b) => a.tiles - b.tiles).map((f) => f.line);
}

/** The first group of more than a car stands with on the way ahead of it or beside it; those behind it are followers. */
export function groupAhead(units: Pos[], way: Pos[], index: number): (Pos & { units: number }) | undefined {
  const on = units.flatMap((u) => {
    let d = Infinity, at = index;
    for (let i = index; i < Math.min(way.length, index + CAR_AHEAD); i++) { const e = dist(way[i]!, u); if (e < d) { d = e; at = i; } }
    return d <= CAR_KEEP && at > index + 3 ? [{ x: u.x, y: u.y, at }] : [];
  });
  const first = crowdsOf(on).filter((g) => g.units > STANDS_WITH.car!).map((g) => ({ g, at: Math.min(...on.filter((u) => dist(u, g) <= GROUP_TILES).map((u) => u.at)) })).sort((a, b) => a.at - b.at)[0];
  return first && { x: first.g.x, y: first.g.y, units: first.g.units };
}

/** Which of these cars, all within reach of a look, are gone from where the record has them: none of the name stands empty near there (nudged: the one that does), and nobody sits in one there. */
export async function lostCars<C extends { name: string; position: Pos }>(h: Pick<DriveToHands, 'bridge' | 'name'>, missed: C[]): Promise<{ lost: C[]; nudged: (c: C) => Parked | undefined }> {
  const beside = missed.length ? await parkedNear(h.bridge, h.name, FETCH_TILES + NUDGE_TILES) : [], who = missed.length ? await peopleNear(h.bridge, h.name, FETCH_TILES + IN_CAR_TILES) : [];
  const nudged = (c: C) => beside.find((n) => n.name === c.name && dist(n.position, c.position) <= NUDGE_TILES);
  return { lost: missed.filter((c) => !nudged(c) && !who.some((p) => dist(p, c.position) <= IN_CAR_TILES)), nudged };
}

export async function driveTo(h: DriveToHands, target: Pos, o: DriveToOptions = {}): Promise<DriveToResult> {
  const could = { drive: false }, r = await driveThere(h, target, o, could);
  if (r.ok || o.dryRun || could.drive || r.interrupted || r.ended) return r;
  const v = await readVehicle(h.bridge, h.name).catch(() => null);
  if (v) noteFailedDrive(h.bridge, v.position); // from here a walk gets out, also among enemies
  return r;
}

/** could.drive: set when a call that failed says nothing against the car. */
async function driveThere(h: DriveToHands, target: Pos, o: DriveToOptions, could: { drive: boolean }): Promise<DriveToResult> {
  const t0 = Date.now(), maxMs = (o.maxSeconds ?? DRIVE_SECONDS) * 1000, left = () => maxMs + LATE_MS + END_MS - (Date.now() - t0);
  let car: Car | undefined, seated = false, tiles = 0, crashes = 0;
  let took: { name: string; from: Pos } | undefined; // the car it sits in or sat in, and where the record has it
  let stays = '', sits = ''; // why it stays in the car: enemies close by; else because the call ended out there
  let dry = false; // no fuel in it, in the bag or in the trunk
  let thin = false; // some is left, too little for the way
  /** Whether the place is known to be safe on foot after a failure. Until it drives only loaded turrets of the team say so. */
  let safeOnFoot = async (): Promise<boolean> => { const v = await readVehicle(h.bridge, h.name), guns = (await knownTo(h.bridge)?.turrets()) ?? []; return !!v && guns.some((t) => dist(t, v.position) <= TURRET_TILES); };
  /** Out of the car, and the car recorded where it stands now. False: still in it, by choice: an enemy close by (stays), or seat, asked when there is none (sits). */
  const getOut = async (at: Pos | undefined, seat?: () => Promise<boolean>): Promise<boolean> => {
    let out = false;
    const v = await readVehicle(h.bridge, h.name).catch(() => null);
    const near = v !== null && await enemyNear(h, OUT_TILES).catch(() => false); // a look that fails says nothing: out, as on foot it can at least walk
    if (v && (near || o.away || await seat?.())) {
      await h.releaseAll();
      seated = true;
      const empty = dry ? ', and it has no fuel' : '';
      if (near) stays = `enemies within ${OUT_TILES} tiles: you still sit in the ${v.name}${empty}`; else sits = `you still sit in the ${v.name}, safer than on foot out here${empty}`;
      if (took) { car = carAt(v.name, v.position); o.moved?.(took.name, took.from, v.position, true, { speed: v.speed, tick: v.tick }); }
      return false;
    }
    for (let i = 0; i < 3 && !out; i++) out = await leave(h).catch((e) => { if (e instanceof Cancelled) throw e; return false; });
    seated = !out;
    if (!took) return out;
    const { name, from } = took;
    const stands = out ? await restingPlace(h, name).catch(() => undefined) : undefined;
    const p = stands ?? (await readVehicle(h.bridge, h.name).catch(() => null))?.position ?? at;
    if (p) { car = carAt(name, p); if (stands) o.moved?.(name, from, p); else o.moved?.(name, from, p, true); }
    return out;
  };
  const seconds = () => Math.round((Date.now() - t0) / 1000);
  const fail = (reason: string, more: Record<string, unknown> = {}): DriveToResult => ({ ok: false, reason, ...(car ? { car } : {}), ...(tiles > 1 ? { tiles: Math.round(tiles), seconds: seconds() } : {}), ...(crashes ? { crashes } : {}), ...more });
  try {
    const me = await h.self();
    if (!me.reach) return fail('you have no character now');
    const far = dist(me.position, target);
    let v = await readVehicle(h.bridge, h.name);
    if (!v && far < LEAST_TILES) return fail(`only ${Math.round(far)} tiles: walk_to`);
    if (far > FARTHEST) { could.drive = true; return fail(`${Math.round(far)} tiles is too far for one drive (at most ${FARTHEST}): drive to a place between first`); }
    // ----- which car
    let parked: Parked | undefined, item: string | undefined, spots: Pos[] = [];
    if (!v) {
      const near = await parkedNear(h.bridge, h.name, FETCH_TILES);
      const users = o.mine ? await carUsers(h.bridge, h.name, near.map((c) => c.position)) : [];
      parked = near.find((c, i) => o.mine?.({ ...c, ...users[i] }) ?? true);
      item = parked ? undefined : VEHICLES.find((n) => me.inventory.some((i) => i.name === n));
      if (!parked && !item) {
        const own = (o.where?.() ?? []).sort((a, b) => dist(a.position, me.position) - dist(b.position, me.position));
        const missed = own.filter((c) => dist(c.position, me.position) + (c.within ?? 0) < FETCH_TILES), stands = own.find((c) => !missed.includes(c));
        // Missed is not lost: near names only empty, standing cars, and the record takes one only at its exact place.
        const { lost, nudged } = await lostCars(h, missed), kept = missed.find((c) => !lost.includes(c)), at = kept && nudged(kept);
        const theirs = near.find((n) => !missed.some((c) => c.name === n.name && dist(n.position, c.position) <= NUDGE_TILES));
        const other = theirs ? `. The ${theirs.name} at ${place(theirs.position)} is somebody else's: ask for it` : '';
        if (!o.dryRun) for (const c of lost) o.gone?.(c.name, c.position);
        const mine = [...(kept ? [at ? `The ${at.name} at ${place(at.position)} may be yours, moved a little: your record has it at ${place(kept.position)}` : `Somebody sits in your ${kept.name} at ${place(kept.position)}, or stands beside it`] : []),
          ...(lost[0] ? [`Your ${lost[0].name} is not at ${place(lost[0].position)} any more: destroyed, or somebody took it`] : []),
          ...(stands ? [stands.within ? `Your ${stands.name} was last seen rolling at ${place(stands.position)}: it stands within ${Math.ceil(stands.within)} tiles of there`
            : `Your ${stands.name} stands at ${place(stands.position)}, ${Math.round(dist(stands.position, me.position))} tiles from you`] : [])].map((s) => `. ${s}`).join('');
        return fail(`no car: none of yours stands within ${FETCH_TILES} tiles and none is in your bag${mine}${other}`, { next: stands ? `walk_to ${place(stands.position)}, then drive_to again; or craft a car` : kept ? `ask in chat about the car at ${place(at?.position ?? kept.position)}; or craft a car, or walk_to` : 'craft a car, or walk_to' });
      }
      if (item && !(spots = await spotsFor(h, me.position)).length) return fail(`no free ground of 5 x 5 tiles beside you to put the ${item} down`, { next: 'walk_to open ground, then drive_to again' });
    }
    const name = v?.name ?? parked?.name ?? item!, start = v?.position ?? parked?.position ?? spots[0]!;
    const inside = item ? null : await readFuel(h.bridge, h.name, v ? undefined : start), fuelIn = holds(inside), stocked = energyOf(me.inventory) + energyOf(inside?.trunk ?? []);
    if (!fuelIn && !stocked) return fail(`no fuel for the ${name}: bring coal, wood or solid-fuel in your bag or its trunk`, { next: `${v ? 'walk_to gets out; ' : ''}take coal from a chest, then drive_to again` });
    // ----- the way
    const crowds: Danger[] = []; // enemies it turned away from in this call
    let coming: Danger[] = []; // where those stand that come after it, for the next way only
    let unread = '', deaths = '', known: Danger[] = [], teamNests: Danger[] = [];
    let goal = target; // an urgent order: towards the team's turrets
    const sizes = new Map<string, string>(); // worms by place whose kind somebody saw: the look at the map below forgets it
    const noteSizes = (list: Danger[]) => { for (const n of list) if (n.name) sizes.set(spotKey(n), n.name); };
    const fresh = new Map<string, Nested>(); // nests that came in sight in this call and nobody had told of
    /** The same with the tiles no way comes nearer than: by the reach of the worm where that is known. For known spawners the planner's last choice stays. */
    const keptOff = (list: Danger[]): Foe[] => {
      const worms = noteWorms(h.bridge, []);
      noteSizes(worms);
      const places = new Set(worms.map(spotKey));
      return list.map((n) => {
        const key = spotKey(n), name = sizes.get(key);
        const reach = n.died || !(n.worm || places.has(key)) ? 0 : name ? wormRange({ ...n, worm: true, name }) + REACH_MARGIN : NEW_NEST_KEEP;
        const least = Math.max(reach, fresh.has(key) ? NEW_NEST_KEEP : 0);
        return { x: n.x, y: n.y, ...(least ? { least } : {}) };
      });
    };
    /** The nests and the places of a death that the team knows. */
    const readTeam = async (): Promise<Danger[]> => {
      let told: Danger[] = [];
      unread = '';
      try { told = (await knownTo(h.bridge)?.dangers()) ?? []; teamNests = told.filter((n) => !n.died); } catch (e) {
        if (e instanceof Cancelled) throw e;
        unread = `what the team knows of nests could not be read (${(e as Error).message})`;
      }
      return told;
    };
    /** What the way keeps off, as a walk does (player.ts foes): nests and worms on the map, those only the team knows, and the places where one of the team died. */
    const nests = async (from: Pos): Promise<Danger[]> => {
      const a = routeArea(from, goal), told = await readTeam(), died = told.filter((n) => n.died);
      noteSizes([...told, ...noteWorms(h.bridge, [])]);
      try { return known = [...(await readThreats(h.bridge, h.name, { left_top: { x: a.x0, y: a.y0 }, right_bottom: { x: a.x1, y: a.y1 } }, told.filter((n) => !n.died))).nests, ...noteWorms(h.bridge, []), ...died]; } catch (e) {
        if (e instanceof Cancelled) throw e;
        unread = `nests could not be read (${(e as Error).message}): the way may pass them`;
        return known = [...seenSoFar(h.bridge), ...told]; // those remembered still count
      }
    };
    const people = (radius: number) => peopleNear(h.bridge, h.name, radius);
    const plan = async (from: Pos): Promise<Drive> => {
      const foes = [...(await nests(from)), ...crowds, ...coming], near = await people(PEOPLE_PLAN);
      const search = (off: Danger[]) => planDrive(readGround(h.bridge, h.name, from), from, goal, bodyOf(name), keptOff(off), undefined, near);
      deaths = '';
      const d = await search(foes);
      if (d.ok || d.person || !foes.some((n) => n.died)) return d;
      // A place where somebody died is passed when nothing else is left; a nest is not.
      const past = await search(foes.filter((n) => !n.died));
      if (past.ok) deaths = 'no way keeps off the places where one of the team died: it may pass one';
      return past.ok || past.person ? past : d;
    };
    // ----- where a car does not drive
    const timid = name === 'car' && !o.away;
    let packs: (Danger & { units: number; tick: number })[] = [], tick0 = 0;
    /** The groups of more than a car stands with that this player saw in the last 10 minutes, where it last saw them. */
    const readMobs = (): void => { const seen = seenMobs(h.bridge, tick0); packs = crowdsOf(seen).filter((g) => g.units > STANDS_WITH.car!).map((g) => ({ ...g, tick: Math.max(...seen.filter((u) => dist(u, g) <= GROUP_TILES).map((u) => u.tick)) })); };
    if (timid) {
      try { tick0 = (await enemiesInSight(h.bridge, h.name)).tick; readMobs(); } catch (e) { if (e instanceof Cancelled) throw e; unread = `enemies in sight could not be read (${(e as Error).message})`; }
    }
    /** Why a car does not drive this way from there: a nest, a worm or a group within CAR_KEEP of it. */
    const carOff = (way: Pos[], from: Pos): string | undefined => {
      if (!timid) return undefined;
      const near = (p: Pos): number => way.reduce((d, q) => Math.min(d, dist(p, q)), Infinity), meets = (p: Pos, d = near(p)): boolean => d <= CAR_KEEP && (dist(p, from) > CAR_KEEP || d < dist(p, from) - CAR_NEARER);
      const nest = known.filter((n) => !n.died && meets(n)).sort((a, b) => near(a) - near(b))[0], mob = packs.find((g) => meets(g));
      return mob ? `a car does not drive there: the way passes ${Math.round(near(mob))} tiles from ${mob.units} enemies you saw at ${place(mob)} ${mob.tick >= tick0 - 60 ? 'just now' : `${Math.max(1, Math.round((tick0 - mob.tick) / 3600))} min ago`}`
        : nest ? `a car does not drive there: the way passes ${Math.round(near(nest))} tiles from the ${nest.worm ? 'worm' : 'nest'} at ${place(nest)}` : undefined;
    };
    // Away from enemies nothing is planned from a stand: run() does it on the way.
    crowds.push(...packs.filter((g) => dist(g, start) > CAR_KEEP).map(({ x, y, worm }) => ({ x, y, worm }))); // round them, where there is a way
    let drive: Drive = o.away ? { ok: true, way: [], tiles: 0, gap: 0 } : await plan(start);
    if (!drive.ok && !drive.person && crowds.length) { crowds.length = 0; drive = await plan(start); }
    const noWay = (d: Extract<Drive, { ok: false }>) => fail(d.reason, { next: d.person ? ASK : 'walk_to' });
    if (!drive.ok) return noWay(drive);
    const off = carOff(drive.way, start);
    if (off) return fail(off, { next: CAR_CHOICE });
    /** How far the way leads through the dark, and past which nests at what distance. */
    const leads = (d: Drive): string[] => {
      if (!d.ok || !d.way.length) return [];
      const dark = d.way.filter((p) => p.dark).length, groups: { at: Pos; off: number }[] = [];
      for (const n of [...known, ...fresh.values()].filter((k) => !(k as Danger).died).map((k) => ({ at: { x: k.x, y: k.y }, off: Math.min(...d.way.map((p) => dist(p, k))) })).filter((k) => k.off <= NEST_TOLD).sort((a, b) => a.off - b.off))
        if (!groups.some((g) => dist(g.at, n.at) <= 2 * LINK_TILES)) groups.push(n);
      return [dark ? `${dark} of its ${Math.round(d.tiles)} tiles lead through land nobody has seen: nests there are not known` : '',
        groups.length ? `it passes nests: ${groups.slice(0, 4).map((g) => `${place(g.at)} at ${Math.round(g.off)} tiles`).join(', ')}` : ''].filter(Boolean);
    };
    const planned = leads(drive);
    /** How much of the land round the place nobody has seen: a drive there may end before a nest that no map shows. */
    const unseenThere = async (): Promise<string> => {
      const read = readGround(h.bridge, h.name), blocks = new Map<string, Promise<string>>();
      let all = 0, dark = 0;
      for (let dy = -96; dy <= 96; dy += 16) for (let dx = -96; dx <= 96; dx += 16) if (Math.hypot(dx, dy) <= UNSEEN_TILES) {
        const x = Math.floor(target.x + dx), y = Math.floor(target.y + dy), bx = Math.floor(x / BLOCK), by = Math.floor(y / BLOCK), k = `${bx},${by}`;
        if (!blocks.has(k)) blocks.set(k, read(bx, by));
        all++;
        if ((await blocks.get(k)!)[(y - by * BLOCK) * BLOCK + x - bx * BLOCK] === '?') dark++;
      }
      const share = dark / all;
      return share < 0.1 ? '' : `nobody has seen ${share > 0.9 ? 'the land' : `${Math.round(share * 100)} % of the land`} within ${UNSEEN_TILES} tiles of the place: a nest there is likely as far out as this`;
    };
    const reckon = (d: Drive): number => (d.ok ? o.away ? Math.min((ENGINE[name] ?? ENGINE.tank!) * AWAY_SECONDS, fuelIn + stocked) : fuelFor(name, d.way) : 0);
    let need = reckon(drive); // MJ
    const short = (has: number): string => `the fuel does not reach: ${Math.round(drive.ok ? drive.tiles : far)} tiles take ${inCoal(need)} coal, half of it more than reckoned to be safe, and the ${name}, its trunk and your bag hold as much as ${Math.floor(has / worth('coal'))}: ${inCoal(need - has)} coal are missing (a solid-fuel counts as 3, two wood as 1)`;
    const SHORT_NEXT = 'mine coal or take some from a chest, put it into your bag or the trunk, then drive_to again; or drive_to a nearer place';
    const notes = () => [...planned, drive.ok && drive.keeps ? `the way passes ${drive.keeps} tiles from a nest` : '', drive.ok && drive.narrow ? 'the way is narrow in places' : '', deaths, unread].filter(Boolean);
    if (o.dryRun) {
      const note = [v ? `you sit in the ${name}` : parked ? `takes your ${name} at ${place(parked.position)}` : `puts down the ${name} from your bag`,
        fuelIn + stocked < need ? short(fuelIn + stocked) : fuelIn < need ? `puts in fuel first: the way takes ${inCoal(need)} coal` : '', drive.gap > 12 ? `the car comes no nearer than ${Math.round(drive.gap)} tiles` : '', `on foot about ${Math.round(far / WALK_SPEED)} s`, await unseenThere(), ...notes()].filter(Boolean).join('; ');
      return { ok: true, position: me.position, from_target: r1(drive.gap), tiles: Math.round(drive.tiles), seconds: Math.round(secondsFor(drive.way)), car: { ...carAt(name, start), health: v ? `${Math.round(v.health)}/${v.maxHealth}` : '' }, note };
    }
    if (fuelIn + stocked < need) return fail(short(fuelIn + stocked), { next: SHORT_NEXT });
    // ----- into the car
    let stood = start;
    const satThere = v !== null;
    if (!v) {
      await h.closeMap(); await h.closeGui(); await h.clearCursor();
      if (item) {
        let p = await h.place(item, spots[0]!);
        for (const s of spots.slice(1)) { if (p.ok || inputStop()) break; o.log?.(`not put down: ${p.reason}`); await h.clearCursor(); p = await h.place(item, s); }
        if (!p.ok) return fail(`could not put the ${item} down: ${p.reason}`, { next: 'walk_to open ground, then drive_to again' });
        stood = p.entity.position;
        if (dist(stood, start) > 2) { drive = await plan(stood); if (!drive.ok) { car = carAt(name, stood); return noWay(drive); } need = reckon(drive); }
      }
      car = carAt(name, stood);
      const at = stood;
      const w = await h.walkTo(at, 2.6, Math.min(30_000, left()));
      if (!w.ok && dist(w.position as Pos ?? me.position, at) > 4) return fail(`could not get to the ${name}: ${w.reason}`, w.interrupted ? { interrupted: w.interrupted as StopReason } : {});
      if (endWanted()) return fail('a new order came before you got into the car', { ended: true });
      seated = true; // from here on the way out is through leave()
      if (!(await enter(h, name))) {
        if (!(await getOut(undefined))) return fail(`could not get into your ${name}`, { note: stays || 'you still sit in another vehicle', next: AWAY_ON_FOOT });
        const p = (await h.self()).position, now = (await parkedNear(h.bridge, h.name, FETCH_TILES)).filter((c) => c.name === name).sort((a, b) => dist(a.position, at) - dist(b.position, at))[0];
        if (!now) return fail(`could not get into the ${name}: no empty one stands at ${place(at)} any more, somebody may sit in it`, { next: 'look_around, or ask in chat who took it' });
        const d = dist(now.position, p), rolled = dist(now.position, at) > 0.5;
        if (rolled) o.moved?.(name, at, now.position);
        car = carAt(name, now.position);
        return fail(`could not get into the ${name}: it ${rolled ? 'rolled to' : 'stands at'} ${place(now.position)}, ${r1(d)} tiles from you, and one gets in from ${ENTER_TILES} tiles at the most`,
          { next: d > ENTER_TILES ? `walk_to ${place(now.position)}, then drive_to again` : 'walk round it to a free side, then drive_to again' });
      }
      v = await readVehicle(h.bridge, h.name);
      if (v && dist(v.position, at) > 1.5) { // another one of that name stood nearer
        const other = v.position;
        await getOut(undefined);
        return fail(`got into another ${name}, at ${place(other)}: two stand close together`, { ...(stays ? { note: stays } : {}), next: 'walk_to the free side of your car, then drive_to again' });
      }
    }
    seated = true;
    took = { name, from: stood };
    let told = -Infinity;
    const seen = (x: Vehicle) => {
      if (x.tick - told < 60) return;
      told = x.tick;
      o.underWay?.(name, took!.from, x.position, { speed: x.speed, tick: x.tick });
      took!.from = x.position;
    };
    seen(v!);
    // ----- fuel: up to there and back, when there is time and as much
    const wanted = o.away || await enemyNear(h, CHASE_NEAR) ? need : need * THERE_AND_BACK;
    if (stocked && fuelIn < wanted) {
      await standStill(h);
      const f = await fillUp(h, wanted, need);
      if (f.has < need && !(o.away && f.has)) {
        await getOut(undefined, async () => satThere);
        return fail(`${short(f.has)}${f.why ? `; what you carry could not all be put in: ${f.why}` : ''}`, { ...(stays || sits ? { note: stays || sits } : {}), next: SHORT_NEXT });
      }
      v = await readVehicle(h.bridge, h.name) ?? v;
    }
    const thereNeed = need, thereTiles = drive.tiles;
    let refuels = 0;
    let cargo = '';
    try {
      const t = await readTrunk(h.bridge, h.name);
      if (t.length) cargo = `the trunk holds ${t.slice(0, 5).map((i) => `${i.count} ${i.name}`).join(', ')}${t.length > 5 ? ` and ${t.length - 5} things more` : ''}`;
    } catch (e) { if (e instanceof Cancelled) throw e; cargo = `the trunk could not be read (${(e as Error).message})`; }
    const health0 = v!.health;
    // ----- the drive
    const hits: Pos[] = [];
    const struck = new Set<string>(); // what it ran into, by name, and where
    let end = v!, why: string | undefined, interrupted: StopReason | undefined, lost = false, back = false, asks = false;
    let first = drive.tiles;
    // ----- enemies in sight, whatever the land: nests spread, also where the map was charted long ago
    const track: Track[] = [{ ...stood, v: 6 }]; // where it drove, for the way back
    const healths: { tick: number; health: number }[] = [];
    const sights: { tick: number; units: Pos[] }[] = [];
    let trail = { count: 0, tick: -Infinity }; // the most that ran after it, and when
    let last = v!, threat: Menace | undefined, turns = 0, detour = 0, // detour: tiles driven away from enemies, and on again
       telling: Promise<unknown> = Promise.resolve(), sight = '';
    const ground = readGround(h.bridge, h.name, start), blocks = new Map<string, { at: number; cells: Promise<string> }>();
    const open = async (x: number, y: number): Promise<boolean> => {
      const bx = Math.floor(x / BLOCK), by = Math.floor(y / BLOCK), k = `${bx},${by}`;
      let b = blocks.get(k);
      if (!b || Date.now() - b.at > 5000) blocks.set(k, (b = { at: Date.now(), cells: ground(bx, by) }));
      return '0b'.includes((await b.cells)[(y - by * BLOCK) * BLOCK + x - bx * BLOCK]!);
    };
    const follow = (x: Vehicle) => {
      last = x;
      if (dist(track.at(-1)!, x.position) >= 1) track.push({ ...x.position, v: Math.abs(x.speed) });
      healths.push({ tick: x.tick, health: x.health });
      while (healths[0]!.tick < x.tick - HURT_TICKS) healths.shift();
      seen(x);
    };
    const look = async (): Promise<InSight | undefined> => {
      let s: InSight;
      try { s = await enemiesInSight(h.bridge, h.name); } catch (e) {
        if (e instanceof Cancelled) throw e;
        sight = `enemies in sight could not be read (${(e as Error).message})`;
        return undefined;
      }
      while (sights[0] && sights[0].tick < s.tick - CHASE_TICKS[1]) sights.shift();
      sights.push({ tick: s.tick, units: s.units });
      const then = sights[0]!, n = s.tick - then.tick >= CHASE_TICKS[0] ? running(s.units, last.position, then.units, (s.tick - then.tick) / 60) : 0;
      if (n >= trail.count || s.tick - trail.tick > FOLLOW_KEEP) trail = { count: n, tick: s.tick };
      const news = s.nests.filter((n) => !fresh.has(spotKey(n)) && !known.some((k) => dist(k, n) < 1));
      for (const n of news) fresh.set(spotKey(n), n);
      if (news.length) telling = Promise.allSettled([telling, Promise.resolve(knownTo(h.bridge)?.saw?.(news, s.tick)).catch((e) => { sight = `the team could not be told of the nest (${(e as Error).message})`; })]);
      return s;
    };
    let since: number | undefined; // the tick from which a crowd came after it
    let pressed = false; // it turned away once and some came after it: a second crowd does not turn it round again, or it would go to and fro between them
    /** For a car whose way leads on into the dark: hurt with enemies about, or a crowd behind it for some seconds. Over known land it drives on: there it is faster than they are. */
    const followed = (x: Vehicle, way: Way[], index: number, s: InSight): Menace | undefined => {
      const was = sights.findLast((l) => l.tick <= s.tick - CHASE_TICKS[0]), after = chasing(s.units, x.position, was?.units, was && (s.tick - was.tick) / 60);
      since = after.length >= FOLLOWERS ? since ?? s.tick : undefined;
      if (name !== 'car' || o.away || turnedFrom || !after.length || !way.slice(index).some((p) => p.dark)) return undefined;
      const lost = Math.max(...healths.map((q) => q.health), 0) - x.health;
      if (lost < 1 && !(since !== undefined && s.tick - since >= FOLLOW_TICKS)) return undefined;
      return { why: 'followed', at: { x: after.reduce((n, u) => n + u.x, 0) / after.length, y: after.reduce((n, u) => n + u.y, 0) / after.length }, units: after.length };
    };
    /** Why it turns away from what lies ahead. What the way was made for (known) is a reason only when it does harm. */
    const danger = async (x: Vehicle, way: Way[], index: number): Promise<string | undefined> => {
      const s = await look();
      if (!s) return undefined;
      const group = timid ? groupAhead(s.units, way, index) : undefined;
      if (group) { // at once, whatever else is there: beside them it is held and lost
        threat = { why: 'crowd', at: { x: group.x, y: group.y }, units: group.units };
        homeFor = `turned home: ${group.units} enemies ahead at ${place(group)}, more than a car gets past;`; choice = true;
        return `${group.units} enemies stand ahead of a car`;
      }
      threat = menace(x, way, index, { fresh: s.nests.filter((n) => !known.some((k) => dist(k, n) < 1)), nests: s.nests, units: s.units }, Math.max(...healths.map((q) => q.health), 0) - x.health);
      const n = runners(s), at = [...fresh.values()].find((q) => dist(q, goal) < KEEP[0]!), guarded = (await turrets()).some((t) => dist(t, goal) <= CHASE_NEAR);
      if (at) threat = { why: 'nest', at: { x: at.x, y: at.y }, units: 0 }; // the place itself fell away: seen is enough, however far off it is
      threat ??= followed(x, way, index, s);
      const many = n > most, rest = way.length - index, arriving = rest <= ARRIVING && (n > FOLLOWED || upon(s, x, way, rest) > few);
      manyFrom = many ? manyFrom ?? s.tick : undefined;
      if (!threat && !guarded && track.length >= CHASE_TRACK && (arriving || (manyFrom !== undefined && s.tick - manyFrom >= MANY_TICKS))) threat = { why: 'many', at: middle(s.units, x.position), units: Math.max(n, arriving ? upon(s, x, way, rest) : 0) };
      if (threat && threat.why !== 'nest' && threat.why !== 'many' && (pressed || turnedFrom)) return undefined;
      if (threat && threat.why !== 'nest' && track.length < CHASE_TRACK) return undefined; // nowhere to go back to: standing would be worse
      if (!threat) return undefined;
      homeFor = at ? `turned away: ${menaceText(threat)} is less than ${KEEP[0]} tiles from the place`
        : threat.why === 'nest' && n > FOLLOWED ? `turned away from ${menaceText(threat)} by the way, with ${n} enemies behind it`
        : threat.why === 'followed' ? `turned back from ${menaceText(threat)}: the way on leads through land nobody has seen;`
        : threat.why !== 'many' ? undefined : many ? `turned home: ${n} enemies come after it, more than ${name === 'car' ? 'a car' : 'a tank'} stands where it stops;`
        : `turned home before the place: ${threat.units} enemies come after it and no loaded turret stands there;`;
      return threat.why === 'nest' ? 'a nest nobody had seen came in sight by the way' : threat.why === 'followed' || threat.why === 'many' ? `${threat.units} enemies come after it` : threat.why === 'crowd' ? `${threat.units} enemies stand on the way` : 'it was hurt, with enemies on the way ahead';
    };
    const middle = (units: Pos[], x: Pos): Pos => { const u = units.filter((q) => dist(q, x) <= FOLLOW_TILES); return { x: u.reduce((k, q) => k + q.x, 0) / (u.length || 1), y: u.reduce((k, q) => k + q.y, 0) / (u.length || 1) }; };
    const few = STANDS_WITH[name] ?? STANDS_WITH.car!;
    const most = MOST_FOLLOWERS[name] ?? MOST_FOLLOWERS.car!;
    let choice = false; // ended where a car does not drive
    let homeless = false; // it was there, and they came after it: only away from them now
    let homeFor: string | undefined, manyFrom: number | undefined; // homeFor: why it gives the place up and drives to a safe one without a stop
    /** How many come after it by this look. */
    const followers = (s: { tick: number; units: Pos[] } | undefined = sights.at(-1)): number => {
      if (!s) return 0;
      const was = sights.findLast((l) => l.tick <= s.tick - CHASE_TICKS[0]), sec = was ? (s.tick - was.tick) / 60 : 0;
      return Math.max(chasing(s.units, last.position, was?.units, sec).length, was ? running(s.units, last.position, was.units, sec) : 0);
    };
    /** How many run after it: not those that stand about, also near by. */
    const runners = (s: { tick: number; units: Pos[] }): number => {
      const was = sights[0]!, n = s.tick - was.tick >= MANY_TICKS ? running(s.units, last.position, was.units, (s.tick - was.tick) / 60) : 0;
      if (n > few) followedAt = s.tick;
      return n;
    };
    /** How many of those after it are upon it when it stands at the end of this way. */
    const upon = (s: { tick: number; units: Pos[] }, x: Vehicle, way: Way[], rest: number): number => {
      const takes = rest / Math.max(8, 0.8 * Math.abs(x.speed)) + STOP_SECONDS;
      // Against the oldest look and against a late one: a group that has just set off shows in the late one only.
      return Math.max(...[sights[0], sights.findLast((l) => l.tick <= s.tick - CHASE_TICKS[0])].map((was) => (was ? runs(s.units, x.position, was.units, (s.tick - was.tick) / 60).filter((u) => dist(u, way.at(-1)!) - FOLLOWER_SPEED * takes <= OUT_TILES).length : 0)));
    };
    let followedAt = -Infinity; // the tick at which more than it may stand with ran after it
    const nestsKnown = (): Danger[] => [...known, ...teamNests, ...fresh.values(), ...seenSoFar(h.bridge)].filter((n) => !(n as Danger).died);
    /** At once, from the ground round it: the way on which the fewest of them reach it. A car keeps off a group that would hold it as off a nest: straight through is short, but it does not get through. */
    const quick = async (x: Vehicle, at: { position: Pos; heading: number }, near: Pos[], straight = false): Promise<Way[] | undefined> =>
      quickWay(x, at, { open, units: sights.at(-1)?.units ?? [], nests: [...nestsKnown().filter((n) => dist(n, x.position) <= FOLLOW_TILES * 2), ...(name === 'car' ? crowdsOf(sights.at(-1)?.units ?? []).filter((g) => g.units > few) : [])], ...(homeless ? {} : { home: await haven() }), people: near }, straight);
    /** Where nothing comes after it: the nearest loaded turrets of the team, else where the call began. */
    const haven = async (): Promise<Pos> => (o.away ? target : (await turrets()).filter((t) => dist(t, last.position) <= FARTHEST).sort((a, b) => dist(a, last.position) - dist(b, last.position))[0] ?? stood);
    const away = async (x: Vehicle, at: { position: Pos; heading: number }, near: Pos[]): Promise<Way[] | undefined> =>
      (homeFor ? await quick(x, at, near) : undefined) ?? turnBack(x, at, track, threat?.at ?? x.position, open, near);
    /** The new nest at this place with all that came in sight beside it. */
    const nestText = (p: Pos): string => {
      const group = [...fresh.values()].filter((n) => dist(n, p) <= LINK_TILES), worms = group.filter((n) => n.worm).length, spawners = group.length - worms;
      const c = group.length ? { x: group.reduce((n, q) => n + q.x, 0) / group.length, y: group.reduce((n, q) => n + q.y, 0) / group.length } : p;
      return `a new nest at ${place(c)} (${[spawners ? `${spawners} spawner${spawners > 1 ? 's' : ''}` : '', worms ? `${worms} worm${worms > 1 ? 's' : ''}` : ''].filter(Boolean).join(', ') || 'seen from far'})`;
    };
    const menaceText = (m: Menace): string => (m.why === 'nest' || [...fresh.values()].some((n) => dist(n, m.at) <= LINK_TILES) ? nestText(m.at) : m.why === 'followed' || m.why === 'many' ? `${m.units} enemies that came after it at ${place(m.at)}` : m.why === 'crowd' ? `${m.units} enemies at ${place(m.at)}` : `the enemies at ${place(m.at)}`);
    /** Enemies in sight that come after it: nearer than the nests, and close by or coming closer. */
    const chasers = async (): Promise<Pos[]> => {
      const s = await look();
      if (!s) return [];
      const at = last.position, home = Math.min(Infinity, ...[...s.nests, ...fresh.values()].map((n) => dist(n, at)));
      const was = sights.findLast((l) => l.tick <= s.tick - CHASE_TICKS[0]);
      return chasing(s.units, at, was?.units, was && (s.tick - was.tick) / 60).filter((u) => dist(u, at) < home - CHASE_CLEAR);
    };
    /** What the next way leads round: each group that comes after it, and every other crowd in sight. */
    const roundThem = async (): Promise<Danger[]> => {
      const after = crowdsOf(await chasers());
      return [...after, ...crowdsOf(sights.at(-1)?.units ?? []).filter((g) => g.units >= FOLLOWERS && !after.some((a) => dist(a, g) <= GROUP_TILES))].map(({ x, y, worm }) => ({ x, y, worm }));
    };
    // ----- to be ended: an order, the time
    let turnedFrom: string | undefined; // why it goes back where it came from
    let wishedAt: number | undefined, guns: Pos[] | undefined, homeward = false;
    const wish = (): Wish | undefined => (turnedFrom ? 'turned' : undefined) ?? endWish() ?? (o.away ? 'away' as const : Date.now() - t0 >= maxMs ? 'time' as const : undefined);
    const late = (): boolean => { if (!wish()) return false; wishedAt ??= Date.now(); return Date.now() - wishedAt >= LATE_MS; };
    /** The team's loaded turrets, read once in a call. */
    const turrets = async (): Promise<Pos[]> => (guns ??= await Promise.resolve(knownTo(h.bridge)?.turrets()).catch((e) => { if (e instanceof Cancelled) throw e; return undefined; }) ?? []);
    const covered = async (): Promise<boolean> => (await turrets()).some((t) => dist(t, last.position) <= TURRET_TILES);
    /** Where the car can be left standing while the agent thinks. A look that fails says it is not. */
    const safeHere = async (): Promise<boolean> => {
      if (await enemyNear(h, OUT_TILES)) return false;
      if (await covered()) return true;
      const at = last.position;
      if ([...known, ...teamNests, ...fresh.values(), ...seenSoFar(h.bridge)].some((n) => !(n as Danger).died && dist(n, at) <= SAFE_NEST_TILES)) return false;
      const s = await look();
      if (!s) return false;
      const was = sights.findLast((l) => l.tick <= s.tick - CHASE_TICKS[0]);
      return !s.units.some((u) => dist(u, at) <= SCREEN_TILES) && !chasing(s.units, at, was?.units, was && (s.tick - was.tick) / 60).length;
    };
    /** Where the player may get out after a failure: under loaded turrets, or no nest near and no enemy at all in sight. */
    safeOnFoot = async () => await safeHere() && !(await look())?.units.some((u) => dist(u, last.position) <= SCREEN_TILES) && (await covered() || !sights.at(-1)?.units.length);
    /** For an urgent order not at a safe place: the nearest loaded turrets of the team, once, unless the drive goes there anyway or enemies are too close to stop for a new way. */
    const homewards = async (): Promise<Pos | undefined> => {
      if (homeward || wish() !== 'urgent' || await enemyNear(h, CHASE_NEAR)) return undefined;
      const to = (await turrets()).reduce<Pos | undefined>((a, t) => (!a || dist(t, last.position) < dist(a, last.position) ? t : a), undefined);
      if (!to || dist(to, target) <= SAFE_NEST_TILES || dist(to, last.position) > FARTHEST) { homeward = true; return undefined; }
      return to;
    };
    /** Back along its own track until nobody comes after it, no enemy is near and the new nests are far enough off to plan. way: with the turn; else it plans one from a stand. */
    const retreat = async (way: Way[] | undefined, lag?: number): Promise<void> => {
      const before = tiles;
      let home: Way[] | undefined; // the last way back: it ends where the drive began
      const far = () => [...fresh.values(), ...(threat ? [threat.at] : [])].every((n) => dist(n, last.position) >= SAFE_TILES);
      for (let i = 0, until = Date.now() + FLEE_MS; i < 4 && Date.now() < until && !lost && !interrupted; i++) {
        if (!way) {
          await standStill(h);
          const now = await readVehicle(h.bridge, h.name);
          if (!now) { lost = true; return; }
          last = now;
          if (!now.fuel || dist(now.position, stood) < LEAST_TILES || (far() && !(await chasers()).length)) break;
          const near = await people(PEOPLE_PLAN), d = await planDrive(ground, now.position, stood, bodyOf(name), keptOff([...known, ...fresh.values()]), undefined, near);
          if (!d.ok || !d.way.length || besides(now, near).front) break;
          way = d.way;
        }
        home = way;
        const r = await driveWay(h, way, { ...looks, maxMs: Math.min(left(), until - Date.now()), ...(lag === undefined ? {} : { lag }), until: async () => { const after = await chasers(); return far() && !after.length && !(await enemyNear(h, CLEAR_TILES)); } });
        way = undefined; lag = undefined;
        tiles += r.tiles; crashes += r.crashes; if (r.hit) struck.add(`${r.hit} at ${place(r.position)}`); interrupted = r.interrupted; lost = !!r.lost;
        end = { ...end, position: r.position, health: r.health };
        o.log?.(`turned away: ${r.reason ?? 'back at the start'} at ${place(r.position)}, health ${Math.round(r.health)}`);
        if (r.ok || r.ended) break;
        if (r.crashes || r.mob) await back5(r.mob ? 350 : undefined);
      }
      detour += 2 * (tiles - before);
      // The way out to here is what is left of the way back. The excursion is no part of it: a second turn would lead over it, to the enemies.
      if (home) track.splice(0, track.length, ...home.slice(nearestOf(home, last.position)).reverse().map(({ x, y, v }) => ({ x, y, v })));
    };
    let ran: 'safe' | 'not' | undefined, turnedAt: Pos | undefined; // whether the drive to a safe place came to one, and where it began
    /** Nothing ends here: enemies come after it, or a nest is near. */
    const unsafe = async (): Promise<boolean> => {
      if (await enemyNear(h, OUT_TILES)) return true;
      await look();
      if (followers() > few) return true;
      return !(await covered()) && nestsKnown().some((n) => dist(n, last.position) <= SAFE_TILES);
    };
    /** To a safe place without a stop: at once over the ground round it, away from them; on the way the way to loaded turrets, or to where the call began, is planned
     *  and taken in motion. Held up it tries another way at once. A tank shoots at what is near. way: the one it rolls on already. */
    const run = async (way?: Way[], lag?: number): Promise<void> => {
      const from = Date.now(), over = from + (o.away ? LATE_MS : RUN_MS);
      let current: Way[] = [], next: Way[] | undefined, leads = false, planning = false, there = false, fails = 0, slow = 0, tries = 0, met = -Infinity, fire = false;
      let refused = 0, planAt = -Infinity, passes = 0, crowdAt = followers() > FOLLOWED ? last.tick : -Infinity; // turns onto the way home that were not taken; the tick from which it plans again; times past the turrets; the tick at which more than FOLLOWED came after it
      ran = 'not'; turnedAt = last.position;
      if (o.away && !known.length) await readTeam(); // before the first way: a nest only the team knows is no way out
      if (followers()) met = last.tick;
      if (name === 'tank' && h.view && h.toScreen && h.moveMouse) await aimNear(h as AimHands).catch((e) => { if (e instanceof Cancelled) throw e; }); // the key shoots what is nearest to the mouse
      let mapped = false;
      /** The way it drives, up to the join, and the way home from there: with the turn between in which followers get least at it. None: every one is too slow for those near it, or leads among them. */
      const joined = async (before: Way[], home: Way[]): Promise<Way[] | undefined> => {
        const body = bodyOf(name), at = before.at(-1)!, back = before[Math.max(0, before.length - 4)]!, units = sights.at(-1)?.units ?? [], near = await people(PEOPLE_DRIVE);
        const of = new Map<string, Way>(home.map((p) => [spotKey(p), p])), off = nestsKnown().filter((n) => dist(n, at) <= FOLLOW_TILES * 2 && dist(n, at) > NEW_NEST_KEEP);
        const heading = before.length > 1 ? Math.atan2(at.x - back.x, -(at.y - back.y)) : last.heading;
        const free = async (p: Pos): Promise<boolean> => {
          if (near.some((q) => dist(p, q) < 3.5) || off.some((n) => dist(n, p) < NEW_NEST_KEEP)) return false;
          for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) if (!(await open(Math.floor(p.x + dx), Math.floor(p.y + dy)))) return false;
          return true;
        };
        const lines: Pos[][] = [home, ...await turnsOnto(name, { position: at, heading }, home, free)];
        let best: { way: Way[]; at: number } | undefined;
        for (const line of lines) {
          const way = speeds([...before.slice(0, -1), ...line], body, (p) => { const w = of.get(spotKey(p)); return w ? { v: w.v, ...(w.unknown ? { unknown: true } : {}) } : { v: body.top }; });
          const does = followersOn(way, last.speed, units, before.length - 1, MEETS[name]);
          if (does.least >= JOIN_SPEED && !(best && does.at >= best.at)) best = { way, at: does.at };
        }
        if (best && best.at * HURT_A_SECOND <= JOIN_HURT * end.maxHealth * Math.min(MOST_PATIENCE, 1 + refused)) return best.way;
        if (best) refused++;
        o.log?.(`no turn homewards yet: ${best ? `${Math.round(best.at)} seconds of enemies at it` : `${lines.length - 1} turns have room, all too slow`}`);
        return undefined;
      };
      const planHome = async (): Promise<void> => {
        const mine = current, to = await haven();
        if (o.away && !mapped) { mapped = true; await nests(last.position); }
        const i = nearestOf(mine, last.position), j = Math.min(mine.length - 1, i + JOIN_AHEAD * (1 + slow)), join = mine[j]!;
        if (dist(join, to) < TURRET_TILES) { there = homeless = true; return; }
        // Those behind it are some way nearer to the join by then; a crowd before it stays one to be driven round, and with many after it every small group.
        const least = followers() > few ? 1 : FOLLOWERS;
        const groups = crowdsOf(sights.at(-1)?.units ?? []).filter((g) => g.units >= least && dist(g, join) > GROUP_TILES).map(({ x, y, worm }) => ({ x, y, worm }));
        const d = await planDrive(ground, join, to, bodyOf(name), keptOff([...known, ...fresh.values(), ...(fails ? [] : groups)]), undefined, await people(PEOPLE_PLAN));
        if (!d.ok || !d.way.length) { fails++; return; }
        if (current !== mine) return;
        const k = nearestOf(mine, last.position);
        if (k >= j - 3) { slow++; return; }
        const way = await joined(mine.slice(k, j + 1), d.way);
        if (current !== mine) return;
        if (!way) { planAt = last.tick + JOIN_AGAIN; return; }
        next = current = way.slice(nearestOf(way.slice(0, j - k), last.position));
        leads = true; refused = 0;
        o.log?.(`home in motion: ${Math.round(d.tiles)} tiles to ${place(to)}`);
      };
      const arrived = async (): Promise<boolean> => {
        const s = await look();
        if (!s) return false;
        if (followers(s)) met = s.tick;
        if (followers(s) > few) followedAt = s.tick;
        if (followers(s) > FOLLOWED) crowdAt = s.tick;
        if (homeless && dist(last.position, stood) <= TURRET_TILES && followers(s) <= FOLLOWED && s.tick - crowdAt >= CALM_TICKS && !(await enemyNear(h, OUT_TILES))) return true; // home, with a few after it
        // Turrets are a safe place only when no crowd arrives there with it: standing among one it is lost, turrets or not.
        // Out of sight for less than CALM_TICKS it is seconds behind; shot by the turrets or left behind it does not show again.
        if (await covered()) {
          if (s.units.filter((u) => dist(u, last.position) <= SCREEN_TILES).length > FOLLOWED) crowdAt = s.tick; // in a dense column some are taken for standing
          return s.tick - crowdAt >= CALM_TICKS && await safeHere();
        }
        if ((there || passes) && passes < MOST_PASSES && (await turrets()).length) return false; // past the turrets with a crowd: back to them, not to a stand beside them
        // More than it may stand with that came after it are still on their way, also out of sight.
        // Turned round before a group it goes home, not only out of its sight.
        if (choice && !there && fails < 3 && dist(last.position, await haven()) > TURRET_TILES) return false;
        return s.tick - met >= CALM_TICKS && (o.away || s.tick - followedAt >= LOST_TICKS) && await safeHere();
      };
      const think = async (): Promise<boolean> => {
        const i = nearestOf(current, last.position), rest = current.length - i;
        // Safe already on the last tiles of the way home: to its end, among the turrets. Braking here it would stand before or behind them.
        if (await arrived()) return !(leads && rest > 3 && rest < TO_THE_END && (await turrets()).some((t) => dist(t, current.at(-1)!) <= TURRET_TILES));
        const s = sights.at(-1)!;
        const bad = menace(last, current, i, { fresh: [...fresh.values()].filter((n) => !leads || !known.includes(n)), nests: [], units: s.units }, 0);
        if (leads && (rest < END_TILES || (rest < PASS_TILES && (followers(s) > FOLLOWED || await enemyNear(h, OUT_TILES))))) there = homeless = true;
        else if (there && passes < MOST_PASSES && (await turrets()).length && dist(last.position, await haven()) > PASS_AGAIN) { passes++; there = homeless = false; } // past the turrets again, for them to shoot at what is left
        // Those it left behind out of sight come towards it on the way home: a car does not drive into them.
        const into = leads && name === 'car' && followersOn(current.slice(i), last.speed, s.units, 0, MEETS.car).at * HURT_A_SECOND > JOIN_HURT * MOST_PATIENCE * end.maxHealth;
        if ((bad && (leads || bad.why === 'nest')) || into || (rest < JOIN_AHEAD && (!leads || homeless))) {
          const w = await quick(last, ahead(last, [], 8), await people(PEOPLE_DRIVE));
          if (w) { next = current = w; leads = false; }
        }
        if (!leads && !there && !planning && fails < 3 && s.tick >= planAt) { planning = true; void planHome().catch(() => { fails++; }).finally(() => { planning = false; }); }
        return false;
      };
      const gun = (x: Vehicle): Step[] => {
        const near = name === 'tank' && (sights.at(-1)?.units.some((u) => dist(u, x.position) <= GUN_TILES) ?? false);
        if (near === fire) return [];
        fire = near;
        return [{ op: 'key', key: KEYS['shoot-enemy'], down: near }];
      };
      while (!lost && !interrupted && Date.now() < over && tries <= MOST_TRIES) {
        if (!way) {
          let now = await readVehicle(h.bridge, h.name);
          if (!now) { lost = true; break; }
          last = now;
          if (await arrived()) { ran = 'safe'; break; }
          if (!now.fuel) {
            const f = refuels++ < MOST_REFUELS ? await fillUp(h, fuelFor(name, track), 1) : { has: 0 };
            if (!f.has) { dry = true; break; }
          }
          const near = await people(PEOPLE_DRIVE);
          if (Math.abs(now.speed) < 1) { // from a stand: turned on the spot or backwards, then off
            const w = await quick(now, now, near, true);
            if (w && !besides(now, near).behind) await turnRoundBackwards(h, w, open);
            now = await readVehicle(h.bridge, h.name);
            if (!now) { lost = true; break; }
            last = now;
          }
          way = besides(now, near).front ? undefined : await quick(now, ahead(now, [], 5), near);
          if (!way) { tries++; const c = inputStop(); if (c) { interrupted = c.why; break; } await back5(600); continue; }
        }
        current = way; leads = false; next = undefined; fire = false;
        const r = await driveWay(h, way, { ...looks, maxMs: over - Date.now(), ...(lag === undefined ? {} : { lag }), next: () => { const n = next; next = undefined; return n; }, also: gun, until: think });
        way = undefined; lag = undefined;
        tiles += r.tiles; crashes += r.crashes; if (r.hit) struck.add(`${r.hit} at ${place(r.position)}`); interrupted = r.interrupted; lost = !!r.lost;
        end = { ...end, position: r.position, health: r.health };
        o.log?.(`on the way to safety: ${r.reason ?? 'at the end of the way'} at ${place(r.position)}, health ${Math.round(r.health)}`);
        if (r.ended) { ran = 'safe'; break; }
        if (r.mob || r.crashes) { tries++; if (!lost && !interrupted) await back5(tries % 2 ? 350 : 900); } else if (r.ok || r.again) tries++;
      }
      if (!lost) { const now = await readVehicle(h.bridge, h.name); if (now) { last = now; end = now; } }
    };
    let blind = 0, mobs = 0, yields = 0, waits = 0, ended = false, outOfTime = false, chased = false, on: Way[] | undefined, from: Menace | undefined; // from: the last thing it turned away from
    /** Backwards only where nobody stands. */
    const back5 = async (ms?: number) => { const now = await readVehicle(h.bridge, h.name); if (now && !besides(now, await people(PEOPLE_DRIVE)).behind) await backOff(h, ms); };
    const looks = { read: readGround(h.bridge, h.name), people: () => people(PEOPLE_DRIVE), enemy: () => enemyNear(h), seen: follow };
    if (o.away) {
      await run();
      if (!interrupted) { why = lost ? 'the vehicle was destroyed' : ran === 'safe' ? WISHES.away : dry ? 'the fuel ran out' : 'it did not get away from the enemies'; ended = ran === 'safe'; }
      else why = inputStop()?.message ?? 'stopped';
    } else for (let leg = 0; ; leg++) {
      if (on) drive = { ...drive, way: on } as typeof drive;
      else if (leg) {
        await standStill(h);
        const now = await readVehicle(h.bridge, h.name);
        if (!now) { lost = true; why = 'the vehicle was destroyed'; break; }
        end = now;
        last = now;
        await look(); // a nest that shows only now counts as one that came in sight, also for this way
        if (timid) { tick0 = last.tick; readMobs(); }
        const t1 = Date.now();
        drive = await plan(end.position);
        o.log?.(`new way of ${drive.ok ? Math.round(drive.tiles) : 0} tiles in ${Date.now() - t1} ms`);
        coming = [];
        if (drive.ok && !o.away && refuels < MOST_REFUELS) {
          const f = await readFuel(h.bridge, h.name), takes = fuelFor(name, drive.way), has = holds(f);
          const more = f && has < takes ? energyOf([...f.trunk, ...(await h.self()).inventory]) : 0, sure = takes / FUEL_MARGIN;
          if (more && (has < sure || !(await enemyNear(h, CHASE_NEAR)))) { refuels++; await fillUp(h, takes, takes); }
          // Better to stop with some left than to stand dry on the way: with it the agent still gets away, or to coal.
          else if (f && has < sure && !(await enemyNear(h, CHASE_NEAR))) { thin = true; why = `the fuel does not reach any more: ${Math.round(drive.tiles)} tiles are left to drive and take some ${inCoal(sure)} coal, ${Math.floor(has / worth('coal'))} are left and none is in the trunk or your bag;`; break; }
        }
        if (!drive.ok && drive.person && waits++ < MOST_WAITS) { await pause(WAIT_MS); const c = inputStop(); if (c) { interrupted = c.why; why = c.message; break; } continue; }
        if (!drive.ok && turnedFrom && goal !== stood) { goal = stood; continue; }
        if (!drive.ok && !turnedFrom && goal !== target) { goal = target; continue; } // no way home: on to the place
        if (!drive.ok) { why = from ? `turned away from ${menaceText(from)}, and ${drive.reason}` : drive.reason; asks = !!drive.person; break; }
        const off = goal === target ? carOff(drive.way, end.position) : undefined;
        if (off) { why = `${off};`; choice = true; break; }
        // Past a nest in its reach a second time it would be hurt the same way.
        if (from?.why === 'hurt' && drive.keeps) { why = `hurt by ${menaceText(from)}, and the only other way passes ${drive.keeps} tiles from a nest`; break; }
        if (tiles - detour + drive.tiles > LONGER * first + 150) { why = from ? `turned away from ${menaceText(from)}, and the way round it grows too long (${Math.round(drive.tiles)} tiles more)` : `the way through land not on the map grows too long (${Math.round(drive.tiles)} tiles more)`; back = true; break; }
      }
      on = undefined;
      if (!drive.ok || !drive.way.length) break;
      const now = await readVehicle(h.bridge, h.name);
      if (!now) { lost = true; why = 'the vehicle was destroyed'; break; }
      {
        const by = besides(now, await people(PEOPLE_DRIVE));
        if (by.front) { // it cannot start without touching them
          const c = inputStop();
          if (c) { interrupted = c.why; why = c.message; break; }
          if (waits++ >= MOST_WAITS) { why = `somebody stands right before the ${name}`; asks = true; break; }
          if (!by.behind && waits % 3 === 1 && await freeBehind(h, now)) await backOff(h); else await pause(WAIT_MS);
          continue;
        }
      }
      const r = await driveWay(h, drive.way, { ...looks, maxMs: left(), danger, away, until: async () => !!wish() && (late() || await safeHere() || !!(await homewards())) });
      tiles += r.tiles; crashes += r.crashes; if (r.hit) struck.add(`${r.hit} at ${place(r.position)}`);
      end = { ...end, position: r.position, health: r.health };
      if (r.ok) break;
      interrupted = r.interrupted; lost = !!r.lost;
      o.log?.(`${r.reason} at ${r1(r.position.x)},${r1(r.position.y)} after ${Math.round(r.tiles)} tiles, health ${Math.round(r.health)}${r.keys ? ` (${r.keys})` : ''}`);
      if (r.ended) { // a new order; enemies that came near while it braked: on, and it ends later
        if (late() || await safeHere()) { why = WISHES[wish() ?? 'order']; ended = true; break; }
        const home = await homewards();
        if (home) { o.log?.(`an urgent order: towards the turrets at ${place(home)}`); goal = home; homeward = true; first = Infinity; continue; }
        on = drive.way.slice(nearestOf(drive.way, r.position));
        if (leg >= 40) { why = 'too many new starts'; break; }
        continue;
      }
      if (r.reason === 'the fuel ran out') {
        const rest = drive.way.slice(nearestOf(drive.way, r.position)), takes = fuelFor(name, rest);
        if (refuels++ < MOST_REFUELS && (await fillUp(h, takes, takes)).has > 0) { on = rest; continue; }
        dry = true;
      }
      if (r.reason === 'out of time') { why = WISHES[wish() ?? 'time']; ended = true; outOfTime = true; break; } // the last limit, before a safe place came
      if (r.danger && !r.lost && threat) {
        const m = threat;
        if (homeFor) {
          why = homeFor; from = m.why === 'nest' ? m : undefined; chased = m.why === 'many';
          if (m.why === 'followed') { turnedFrom = menaceText(m); ended = true; }
          o.log?.(why);
          await run(r.away, r.away && r.lag);
          break;
        }
        await retreat(r.away, r.away && r.lag);
        if (lost) { why = 'the vehicle was destroyed'; break; }
        if (interrupted) { why = inputStop()?.message ?? 'stopped'; break; }
        // What it turned away from and the way round it: the end of the drive when the place itself lies there, or it goes on for too long.
        if (m.why !== 'nest') crowds.push({ ...m.at, worm: false });
        const close = [...fresh.values(), ...crowds].find((n) => dist(n, goal) < KEEP[0]!);
        if (close) { from = { ...m, at: { x: close.x, y: close.y } }; why = `turned away: ${menaceText(from)} is less than ${KEEP[0]} tiles from the place`; break; }
        const after = await chasers();
        if (after.length) { pressed = true; coming = await roundThem(); } else coming = [];
        if (after.length) o.log?.(`${after.length} enemies come after it, the nearest ${Math.round(Math.min(...after.map((u) => dist(u, last.position))))} tiles off`);
        if (++turns >= MOST_TURNS) { why = `turned away ${turns} times, the last time from ${menaceText(m)}`; from = m; break; }
        from = m;
        continue;
      }
      if (r.reason === 'something stands on the way' && ++blind >= MOST_BLIND) { why = `the way through land not on the map grows too long (${blind} new ways, and still ${Math.round(dist(r.position, goal))} tiles off)`; back = true; break; }
      if (!r.again) { why = r.reason; break; }
      if (r.person && ++yields > MOST_YIELDS) { why = `somebody stood on the way ${yields} times`; asks = true; break; }
      if (r.mob && ++mobs <= MOST_MOBS && drive.way.length > 2) { // no time for a new way among biters: a run-up, then on
        await back5(350);
        on = drive.way.slice(nearestOf(drive.way, r.position));
      } else if (r.crashes) {
        hits.push(r.position);
        if (crashes >= MOST_CRASHES || hits.filter((p) => dist(p, r.position) < SAME_TILES).length >= SAME_PLACE) { why = `stuck: it ${r.reason} again and again`; break; }
        await back5();
      }
      const c = inputStop();
      if (c) { interrupted = c.why; why = c.message; break; }
      if (leg >= 40) { why = 'too many new starts'; break; }
      if (r.mob && mobs >= MOST_HELD && !(await covered()) && followers() > few) { why = `held up by ${followers()} enemies again and again`; await run(); break; }
      // No standing and planning with so many behind it: they are upon it before the new way is there.
      if (!r.mob && !r.person && !(await covered()) && followers() > most / 2) { why = `${r.reason} with ${followers()} enemies behind it`; await run(); break; }
    }
    if (!why && !lost && goal !== target) { why = WISHES[wish() ?? 'urgent']; ended = true; } // at the turrets, not at the place
    // It came there after all with a crowd behind it.
    if (!why && !lost && !interrupted && goal === target && last.tick - followedAt <= 10 * MANY_TICKS && !(await covered()) && (await look(), followers()) > few) { why = `came to the place, but ${followers()} enemies came after it and no loaded turret stands there;`; chased = true; }
    let fled = '';
    // No end among enemies or beside a nest, whatever the reason was: on to a safe place first.
    if (why && !ran && !lost && !interrupted && !dry && (dist(end.position, stood) > LEAST_TILES || followers() > few) && await unsafe()) {
      if (crashes) await back5();
      await run();
    }
    const failedAt = turnedAt ?? end.position;
    if (lost && ran && !o.away) why = `${why} at ${place(failedAt)}, and the vehicle was destroyed on the way to safety`;
    if (lost) { seated = false; car = undefined; o.gone?.(name, took.from); }
    const killer = lost ? [...fresh.values()].find((n) => dist(n, end.position) <= SAFE_TILES) : undefined;
    if (killer) why = `${why ?? 'the vehicle was destroyed'}, near ${nestText(killer)},`;
    if (ran && !lost && !o.away) {
      could.drive = true; // it says nothing against the car
      fled = ran === 'safe' ? `drove ${dist(end.position, stood) > dist(turnedAt ?? end.position, stood) ? 'on' : 'back'} from the enemies there, to ${place(end.position)}` : `no safe place came in ${RUN_MS / 1000} s: enemies or a nest may be near`;
    }
    // Out there the agent thinks about what came sitting in the car: on foot biters that nobody saw yet are upon it in seconds.
    const seat = ended || (!why && endWish()) ? async () => !(await covered() && (!ran || await safeOnFoot())) : interrupted ? async () => !(await safeHere()) : why ? async () => !(await safeOnFoot()) : undefined;
    const out = lost || await (interrupted ? cleanup(() => getOut(end.position, seat), LEAVE_MS) : getOut(end.position, seat)); // a stopped call may still get out
    await cleanup(() => Promise.race([telling, pause(LEAVE_MS)])); // the team knows before the answer
    const me2 = lost ? end.position : (await h.self()).position;
    const gap = dist(me2, target), hurt = Math.round(health0 - end.health);
    let fuelLeft = '';
    if (!lost && !interrupted && !o.away && !dry) try {
      const f = await readFuel(h.bridge, h.name, seated ? undefined : car), has = holds(f) + energyOf(f?.trunk ?? []);
      if (f && !thin && has < thereNeed) fuelLeft = `fuel for some ${Math.floor((thereTiles * has) / thereNeed)} tiles is left in it and its trunk: load more before the way back`;
    } catch (e) { if (e instanceof Cancelled) throw e; fuelLeft = `its fuel could not be read (${(e as Error).message})`; }
    const trailed = !lost && !o.away && ran !== 'safe' && trail.count > FOLLOWED && last.tick - trail.tick <= FOLLOW_KEEP && !(await covered()) ? `${trail.count} follow you: go on at once, or stop only beside loaded turrets` : '';
    const note = [trailed, fled, fuelLeft, hurt > 0 ? `the ${name} took ${hurt} damage` : '', struck.size ? `it ran into ${[...struck].slice(0, 3).join(', ')}` : '', ...(end.health < end.maxHealth * 0.4 && !lost ? ['repair it with repair_area'] : []), out ? '' : stays || sits || 'you still sit in it', ...(ended && !ran && (late() || outOfTime) ? [`no safe place came in ${LATE_MS / 1000} s: enemies or a nest may be near`] : []), ...(!why && endWish() ? [`${WISHES[endWish()!]}: it waits`] : []), cargo && lost ? cargo.replace('holds', 'held') : cargo, ...(from && !why ? [`turned away from ${menaceText(from)} and drove round`] : []), sight, ...notes()].filter(Boolean).join('; ');
    if (why) {
      const clear = !lost && from && [...fresh.values()].some((n) => dist(n, from!.at) <= LINK_TILES) && !(await knownTo(h.bridge)?.noClearing().catch(() => true));
      const next = killer ? `walk_to a place away from the nest at ${place(killer)}, and tell the team` : lost ? 'walk_to' : choice && !stays ? CAR_CHOICE : chased && ran === 'safe' ? 'stay among loaded turrets until those that followed are dead; then another way, or fewer enemies first: more turrets on that side, or clear a nest by the way' : stays && ended ? `${WAITS[wish() ?? 'order']}the same call goes on from here, away from the enemies: a walk does not get out among them` : stays ? (interrupted ? AWAY : AWAY_ON_FOOT) : dry ? `${seated ? 'walk_to gets out; ' : ''}mine coal or bring some, put it into the ${name} or your bag, then drive_to again` : thin ? `drive_to a nearer place where there is coal, or back (it began at ${place(stood)}, ${Math.round(dist(end.position, stood))} tiles off); then drive_to again` : asks ? ASK : from && /turned away|hurt by/.test(why) ? `tell the team; drive_to a place more than ${KEEP[0]} tiles from ${place(from.at)}${clear ? `, or clear the nest first (clear_nest with x ${Math.round(from.at.x)}, y ${Math.round(from.at.y)}, dry_run true says what it takes)` : ''}` : turnedFrom && ended ? 'tell the team; go on over known land, place by place, or take a tank (2000 health, a car has 450)' : ended ? `${WAITS[wish() ?? 'order']}the same call goes on from here` : interrupted ? 'the same call goes on from here' : back ? `drive_to ${place(stood)} goes back over known land; or drive_to a nearer place` : `look_around, then drive_to again or walk_to${seated ? ', which gets out' : ''} (${Math.round(gap)} tiles left)`;
      return fail(`${why} at ${place(failedAt)}`, { position: me2, from_target: r1(gap), ...(interrupted ? { interrupted } : {}), ...(ended ? { ended } : {}), ...(note ? { note } : {}), next });
    }
    return { ok: true, position: { x: r1(me2.x), y: r1(me2.y) }, from_target: r1(gap), tiles: Math.round(tiles), seconds: seconds(), car: { ...car!, health: `${Math.round(end.health)}/${end.maxHealth}` },
      ...(crashes ? { crashes } : {}), ...(note ? { note } : {}), ...(stays ? { next: AWAY } : trailed ? { next: 'drive_to on at once, in one drive to a place beside loaded turrets or far off' } : gap > 12 ? { next: `the car comes no nearer: walk_to ${place(target)}, ${Math.round(gap)} tiles` } : {}) };
  } catch (e) {
    // Stopped, or a read or key that failed: out of the car where that is known to be safe.
    if (seated) await cleanup(async () => { await h.releaseAll(); await getOut(undefined, async () => !(await safeOnFoot().catch(() => false))); }, LEAVE_MS).catch(() => {});
    return fail((e as Error).message, { ...(seated ? { note: stays || sits || 'you still sit in the car', next: sits ? 'the same call goes on from here; walk_to gets out' : e instanceof Cancelled ? AWAY : AWAY_ON_FOOT } : {}), ...(e instanceof Cancelled ? { interrupted: e.why } : {}) });
  }
}
