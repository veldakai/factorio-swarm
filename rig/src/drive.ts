// Driving a car or tank with the keyboard: Return gets in and out, W and S are gas and brake, short presses of A and D
// turn it. steer() is the pure driver (what to press for this place on the way); driveWay() presses the keys, reads the
// own vehicle back several times a second and says how it went. The way comes from drive-path.ts.
import type { Player } from './player.ts';
import type { Bridge, Step } from './bridge.ts';
import { Cancelled, cleanup, inputStop, type StopReason } from './cancel.ts';
import { CAR, speedFor, speeds, STOPPING, STOPS_CAR, TANK, wrap, type Body, type Way } from './drive-path.ts';
import { KEYS } from './keys.ts';
import { CHARTED, query, type Pos } from './senses.ts';
import { BLOCK, type ReadBlock } from './wayfind.ts';

export const VEHICLES = ['car', 'tank'];
export const bodyOf = (name: string): Body => (name === 'tank' ? TANK : CAR);
/** What one tick of a held A or D turns the vehicle by (rad), measured on 2.1.28: 5.4 and 1.26 degrees. */
export const TURN_TICK: Record<string, number> = { car: 0.015 * 2 * Math.PI, tank: 0.0035 * 2 * Math.PI };
const turnTick = (name: string) => TURN_TICK[name] ?? TURN_TICK.car!;

/** The own vehicle as its window, its bars and the screen show it. speed in tiles/s, backwards negative; heading in rad, 0 north, clockwise. */
export type Vehicle = { tick: number; name: string; position: Pos; heading: number; speed: number; health: number; maxHealth: number; fuel: number; gas: number; wheel: number };

const VEHICLE = `local P = game.get_player(A.player)
local v, c = P.vehicle, P.character
if not v then return helpers.table_to_json{tick = game.tick, on_foot = true, position = P.position, alive = c ~= nil} end
local f, n = v.get_fuel_inventory(), 0
if f then for i = 1, #f do if f[i].valid_for_read then n = n + f[i].count end end end
local b = v.burner
local r = P.riding_state
return helpers.table_to_json{tick = game.tick, name = v.name, position = v.position, orientation = v.orientation, speed = v.speed, health = v.health, max = v.max_health,
  fuel = n + ((b and b.remaining_burning_fuel > 0) and 1 or 0), gas = r.acceleration, wheel = r.direction}`;

/** The vehicle this player sits in, or null on foot. */
export async function readVehicle(b: Bridge, player: string): Promise<Vehicle | null> {
  const r = await query(b, VEHICLE, { player });
  if (r.on_foot || typeof r.name !== 'string') return null;
  return { tick: r.tick, name: r.name, position: r.position, heading: wrap(r.orientation * 2 * Math.PI), speed: r.speed * 60, health: r.health, maxHealth: r.max, fuel: r.fuel, gas: r.gas, wheel: r.wheel };
}

/** An empty own-force vehicle standing on charted land, as the map and the screen show it; fuel as its window shows it. */
export type Parked = { name: string; position: Pos; dist: number; fuel: number };
const PARKED = `local P = game.get_player(A.player)
` + CHARTED + `
local o, out = P.position, {}
for _, e in ipairs(P.surface.find_entities_filtered{position = o, radius = A.radius, type = 'car', force = P.force}) do
  if shown(e) and not e.get_driver() and not e.get_passenger() and math.abs(e.speed) < 0.01 then
    local f, n = e.get_fuel_inventory(), 0
    if f then for i = 1, #f do if f[i].valid_for_read then n = n + f[i].count end end end
    out[#out + 1] = {name = e.name, position = e.position, dist = math.sqrt((e.position.x - o.x) ^ 2 + (e.position.y - o.y) ^ 2), fuel = n}
  end
end
table.sort(out, function(a, b) return a.dist < b.dist end)
return #out > 0 and helpers.table_to_json(out) or '[]'`;
const PEOPLE = `local P = game.get_player(A.player)
local o, me, own, out = P.position, P.character, P.vehicle, {}
for _, e in ipairs(P.surface.find_entities_filtered{position = o, radius = A.radius, type = {'character', 'car'}}) do
  local p = e.position
  local there
  if e.type == 'car' then there = e ~= own and (e.get_driver() or e.get_passenger()) else there = e ~= me and not (e.player and e.player.vehicle) end
  if there and P.force.is_chunk_visible(P.surface, {math.floor(p.x / 32), math.floor(p.y / 32)}) then out[#out + 1] = {x = p.x, y = p.y} end
end
return #out > 0 and helpers.table_to_json(out) or '[]'`;
/** Where other people are, on foot or in a vehicle, within radius and in sight. */
export const peopleNear = (b: Bridge, player: string, radius: number): Promise<Pos[]> => query(b, PEOPLE, { player, radius });

const TRUNK = `local v = game.get_player(A.player).vehicle
local t, out = v and v.type == 'car' and v.get_inventory(defines.inventory.car_trunk), {}
if t then for _, i in ipairs(t.get_contents()) do out[#out + 1] = {name = i.name, count = i.count} end end
table.sort(out, function(a, b) return a.count > b.count end)
return #out > 0 and helpers.table_to_json(out) or '[]'`;
/** What the trunk of the vehicle the player sits in holds: its inventory shows it beside the bag. Empty on foot. */
export const readTrunk = (b: Bridge, player: string): Promise<{ name: string; count: number }[]> => query(b, TRUNK, { player });

const TOUCHED = `local P = game.get_player(A.player)
local v = P.vehicle
if not v then return '{}' end
` + STOPS_CAR + `
local o, a, box = v.position, v.orientation * 2 * math.pi, v.prototype.collision_box.right_bottom
local fx, fy = math.sin(a), -math.cos(a)
local name, least = nil, A.gap
for _, e in ipairs(P.surface.find_entities_filtered{area = {{o.x - 3, o.y - 3}, {o.x + 3, o.y + 3}}, collision_mask = STOPS}) do
  if e ~= v and e.type ~= 'character' and not over(e) then
    -- From the vehicle to the nearest point of its box, along the vehicle and sideways.
    local b = e.bounding_box
    local dx = math.max(b.left_top.x, math.min(b.right_bottom.x, o.x)) - o.x
    local dy = math.max(b.left_top.y, math.min(b.right_bottom.y, o.y)) - o.y
    local along, side = dx * fx + dy * fy, math.abs(dy * fx - dx * fy)
    local gap = math.max(along - box.y, side - box.x)
    if along > 0 and gap < least then name, least = e.name, gap end
  end
end
return helpers.table_to_json{name = name}`;
/** What the front of the own vehicle stands against, by name: the screen shows it right there. Undefined: nothing that near. */
export const touched = async (b: Bridge, player: string): Promise<string | undefined> => (await query(b, TOUCHED, { player, gap: 0.6 })).name;

export const parkedNear = (b: Bridge, player: string, radius: number): Promise<Parked[]> => query(b, PARKED, { player, radius });

/** A tank the player sits in, one that stands empty within so many tiles, or one in the bag. */
export async function tankAtHand(b: Bridge, player: string, bag: { name: string }[], tiles: number): Promise<boolean> {
  return bag.some((i) => i.name === 'tank') || (await readVehicle(b, player))?.name === 'tank' || (await parkedNear(b, player, tiles)).some((c) => c.name === 'tank');
}

// ---------- the pure driver ----------

/** One press sent: the wheel to side for ticks, from game tick at on. */
export type Press = { at: number; ticks: number; side: 1 | -1 };
export type Plan = { /** Wheel: ticks to hold it, to the right positive. */ turn: number; gas: 1 | 0 | -1; /** Where on the way it is. */ index: number; /** Tiles beside the way. */ off: number };
/** The longest single press (ticks): between presses the driver looks again. */
export const PRESS_TICKS = 5;
const FAST_LOOK = 0.32, LEAST_LOOK = 2.5, MOST_LOOK = 9; // seconds and tiles the driver looks ahead
const LAST = 12; // points of the way (about a tile each) from its end on which it may count as there
const CREEP = 3; // tiles/s: the least while it is not there yet

/** Where the vehicle will be when a key pressed now takes effect: lag ticks on, with the presses still on their way. */
export function ahead(v: Vehicle, presses: Press[], lag: number): { position: Pos; heading: number } {
  const per = turnTick(v.name) * (v.speed < 0 ? -1 : 1);
  let { x, y } = v.position, heading = v.heading;
  for (let t = v.tick - lag; t < v.tick; t++) { // a press of tick t shows at t + lag
    for (const p of presses) if (t >= p.at && t < p.at + p.ticks) heading += p.side * per;
    x += (Math.sin(heading) * v.speed) / 60;
    y -= (Math.cos(heading) * v.speed) / 60;
  }
  return { position: { x, y }, heading };
}

/** What to press now to follow the way. from: the index on the way last time; most: not faster than this. */
export function steer(v: Vehicle, way: Way[], from: number, presses: Press[], lag: number, most = Infinity): Plan {
  const at = ahead(v, presses, lag);
  const d = (p: Pos) => Math.hypot(p.x - at.position.x, p.y - at.position.y);
  let index = from;
  for (let i = from; i < Math.min(way.length, from + 30); i++) if (d(way[i]!) <= d(way[index]!)) index = i;
  const off = d(way[index]!);
  const look = Math.max(LEAST_LOOK, Math.min(MOST_LOOK, 1.5 + FAST_LOOK * Math.abs(v.speed)));
  let k = index;
  while (k < way.length - 1 && d(way[k]!) < look) k++;
  const aim = way[k]!;
  const error = wrap(Math.atan2(aim.x - at.position.x, -(aim.y - at.position.y)) - at.heading);
  const per = turnTick(v.name);
  const end = index >= way.length - 2 || (index >= way.length - LAST && d(way.at(-1)!) < 1.5); // a loop ends where it began: near its end only late on it
  const turn = end ? 0 : Math.sign(error) * Math.min(PRESS_TICKS, Math.round(Math.abs(error) / per)) || 0;
  let want = end ? 0 : Math.min(most, Math.max(CREEP, way[index]!.v));
  // Beside the way or facing away from it: slowly, so that it turns within a tile or two.
  if (off > 1.5) want = Math.min(want, 8);
  if (Math.abs(error) > 0.7) want = Math.min(want, 5);
  // A slow client shows a key late: less speed, or it swings from one side of the way to the other.
  if (lag > 8) want *= Math.max(0.4, 1 - (lag - 8) * 0.03);
  const gas = v.speed < want - 0.3 ? 1 : v.speed > want + 1.2 || (end && v.speed > 0.3) ? -1 : 0;
  return { turn, gas, index, off };
}

// ---------- people ----------

const AHEAD = 40; // tiles of the way ahead that are watched for people
const ON_WAY = 2.4; // tiles from the way: the car would touch or nearly touch somebody there
const BESIDE = 10; // tiles beside the way from which somebody can step onto it before the car is past
const PASS = 7; // tiles/s past somebody that near: it stands within 3 tiles

/** Who stands on the next AHEAD tiles of the way, and the speed for those beside it. Somebody the car is just leaving is not on its way. */
export function heed(v: Vehicle, way: Way[], index: number, people: Pos[]): { on?: Pos; most: number } {
  let most = Infinity, on: Pos | undefined;
  const brake = bodyOf(v.name).brake * 0.8;
  for (const p of people) {
    let near = Infinity, at = index;
    for (let i = index; i < Math.min(way.length, index + AHEAD); i++) { const d = Math.hypot(way[i]!.x - p.x, way[i]!.y - p.y); if (d < near) { near = d; at = i; } }
    if (near < Math.min(ON_WAY, Math.hypot(v.position.x - p.x, v.position.y - p.y) - 0.3)) on ??= p;
    if (near < BESIDE && at > index) most = Math.min(most, Math.sqrt(PASS ** 2 + 2 * brake * Math.max(0, at - index - 6)));
  }
  return { ...(on ? { on } : {}), most };
}

/** Somebody right before the vehicle, where it would turn or start; somebody behind it, where it would roll back. */
export function besides(v: Pick<Vehicle, 'position' | 'heading'>, people: Pos[]): { front: boolean; behind: boolean } {
  const f = { x: Math.sin(v.heading), y: -Math.cos(v.heading) };
  const rel = people.map((p) => ({ x: p.x - v.position.x, y: p.y - v.position.y })).map((d) => ({ along: d.x * f.x + d.y * f.y, side: Math.abs(d.y * f.x - d.x * f.y) }));
  return { front: rel.some((d) => d.along > 0 && d.along < 4.5 && d.side < 1.8), behind: rel.some((d) => d.along <= 0 && d.along > -9 && d.side < 1.5) };
}

// ---------- away from enemies ----------

/** Tiles a nest that was not known when the way was made must be off it: a big worm reaches 38. */
export const NEST_CLEAR = 40;
/** So many enemies on the way ahead are a crowd: the vehicle does not drive into them. */
export const CROWD: Record<string, number> = { car: 12, tank: 30 };
/** Fewer are one for a car that still rolls slowly: they reach it before it is fast. */
const SLOW_SPEED = 10, SLOW_CROWD = 4, SLOW_AHEAD = 40;
const CROWD_AHEAD = 90, CROWD_BESIDE = 15; // tiles of the way ahead, and beside it
const HURT_SHARE = 0.08, HURT_UNITS = 4; // of its health lost in a few seconds, with so many ahead
const nearestTo = (way: Pos[], p: Pos, from: number, to: number): { d: number; at: number } => {
  let d = Infinity, at = from;
  for (let i = from; i < Math.min(way.length, to); i++) { const e = Math.hypot(way[i]!.x - p.x, way[i]!.y - p.y); if (e < d) { d = e; at = i; } }
  return { d, at };
};

export type Menace = { why: 'nest' | 'crowd' | 'hurt' | 'followed' | 'many'; at: Pos; /** Enemies on the way ahead. */ units: number };
/** What the vehicle turns away from: a nest by the way that the way was not made for, a crowd on it, or health lost with enemies on it or a nest in reach.
 *  More enemies behind it than ahead: it drives on. lost: health lost in the last seconds. */
export function menace(v: Pick<Vehicle, 'name' | 'position' | 'maxHealth' | 'speed'>, way: Way[], index: number, s: { fresh: Pos[]; nests: Pos[]; units: Pos[] }, lost: number): Menace | undefined {
  for (const n of s.fresh) if (nearestTo(way, n, index, Infinity).d < NEST_CLEAR) return { why: 'nest', at: { x: n.x, y: n.y }, units: 0 };
  const near = s.units.map((u) => ({ u, ...nearestTo(way, u, index, index + CROWD_AHEAD) })).filter((c) => c.d < CROWD_BESIDE);
  const on = near.filter((c) => c.at > index + 3), behind = near.length - on.length;
  if (on.length <= behind && on.length) return undefined;
  const mid = { x: on.reduce((n, c) => n + c.u.x, 0) / (on.length || 1), y: on.reduce((n, c) => n + c.u.y, 0) / (on.length || 1) };
  const slow = v.name === 'car' && Math.abs(v.speed) < SLOW_SPEED && on.filter((c) => Math.hypot(c.u.x - v.position.x, c.u.y - v.position.y) < SLOW_AHEAD).length >= SLOW_CROWD;
  if (slow || on.length >= (CROWD[v.name] ?? CROWD.car!)) return { why: 'crowd', at: mid, units: on.length };
  if (lost < v.maxHealth * HURT_SHARE) return undefined;
  if (on.length >= HURT_UNITS) return { why: 'hurt', at: mid, units: on.length };
  const nest = s.nests.find((n) => nearestTo(way, n, index, index + CROWD_AHEAD).d < NEST_CLEAR && nearestTo(way, n, index + 10, index + CROWD_AHEAD).d < Math.hypot(n.x - v.position.x, n.y - v.position.y));
  return nest && { why: 'hurt', at: { x: nest.x, y: nest.y }, units: on.length };
}

const WHEEL_SHARE = 0.7; // of the time the wheel is really down between two looks
export const ROUND_SPEED = 5;
/** Slowing down in a turn counted on (tiles/s2), a little under what was measured. */
export const ROUND_BRAKE: Record<string, number> = { car: 13, tank: 5 };
/** The curve in which the vehicle turns round to one side while it slows down, as steer() drives it. */
export function turnRound(v: Pick<Vehicle, 'name' | 'speed'>, at: { position: Pos; heading: number }, side: 1 | -1): Pos[] {
  const per = turnTick(v.name) * WHEEL_SHARE, slower = (ROUND_BRAKE[v.name] ?? ROUND_BRAKE.car!) / 60, out: Pos[] = [{ ...at.position }];
  let { x, y } = at.position, { heading } = at, speed = Math.max(ROUND_SPEED, Math.abs(v.speed));
  for (let turned = 0; turned < Math.PI; turned += per) {
    heading += side * per;
    speed = Math.max(ROUND_SPEED, speed - slower);
    x += (Math.sin(heading) * speed) / 60; y -= (Math.cos(heading) * speed) / 60;
    const last = out.at(-1)!;
    if (Math.hypot(x - last.x, y - last.y) >= 0.8) out.push({ x, y });
  }
  return out;
}

const JOIN = 8; // tiles from the end of the turn to where it is back on its own track
/** Where the vehicle was, a tile or more apart, with its speed there. */
export type Track = Pos & { v: number };
/** Turned round and back along the track it came on, on the side where the turn has room, the one farther from the danger first. None: no room at this speed. */
export async function turnBack(v: Vehicle, at: { position: Pos; heading: number }, track: Track[], from: Pos, open: (x: number, y: number) => Promise<boolean>, people: Pos[] = []): Promise<Way[] | undefined> {
  if (track.length < 2 * JOIN) return undefined;
  const turns = ([1, -1] as const).map((side) => turnRound(v, at, side)).sort((a, b) => Math.hypot(b.at(-1)!.x - from.x, b.at(-1)!.y - from.y) - Math.hypot(a.at(-1)!.x - from.x, a.at(-1)!.y - from.y));
  for (const turn of turns) {
    const end = turn.at(-1)!, k = Math.max(0, nearestTo(track, end, 0, track.length).at - JOIN), to = track[k]!;
    const n = Math.max(1, Math.round(Math.hypot(to.x - end.x, to.y - end.y)));
    const line = [...turn, ...Array.from({ length: n - 1 }, (_, i) => ({ x: end.x + ((to.x - end.x) * (i + 1)) / n, y: end.y + ((to.y - end.y) * (i + 1)) / n }))];
    let free = !line.some((p) => people.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 3.5));
    for (let i = 0; i < line.length && free; i++) for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) free &&= await open(Math.floor(line[i]!.x + dx), Math.floor(line[i]!.y + dy));
    if (!free) continue;
    const back = track.slice(0, k + 1).reverse(), fast = new Map<Pos, number>(back.map((p) => [p, Math.max(6, p.v)]));
    const all: Pos[] = [...line, ...back];
    const pace = speeds(all, bodyOf(v.name), (p) => ({ v: fast.get(p) ?? 13 }));
    return pace;
  }
  return undefined;
}

// ---------- the keys ----------

export type DriveHands = Pick<Player, 'bridge' | 'name' | 'seq' | 'key' | 'tap' | 'releaseAll' | 'until'>;
export type Drove = {
  ok: boolean; reason?: string; interrupted?: StopReason;
  position: Pos; seconds: number; tiles: number; crashes: number; health: number; maxHealth: number;
  /** What it ran into or stands against, by name ("a pipe-to-ground"). */
  hit?: string;
  /** The vehicle is gone: destroyed under way. */
  lost?: boolean;
  /** Enemies hold it up: back a little and on along the same way at once. */
  mob?: boolean;
  /** For the log: what was pressed and what the game showed of it when it did not move. */
  keys?: string;
  /** Somebody stands on the way, here; it stands before them. */
  person?: Pos;
  /** It stands because until() held. */
  ended?: boolean;
  /** Something stands on the way that was not known when it was made, or it ran into something: plan again from here. */
  again?: boolean;
  /** It turned away from this (danger()). away: the way back that away() gave, and it still rolls; none: it stands. */
  danger?: string; away?: Way[];
  /** Ticks until a key shows, as measured. */
  lag?: number;
};

const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LAG_TICKS = 5; // until the first key press has shown
const MOST_LAG = 60;
const OFF_TILES = 8, OFF_IN_MOB = 25;
const TICK_MS = 1000 / 60;
const STUCK_TICKS = 50; // full gas and not moving for so long
const CRASH_DROP = 7; // tiles/s lost between two looks without the brake
const STOP_MS = 1500;
const BRAKING = 2; // riding_state.acceleration
const PEDAL_TICKS = 3;
const PEOPLE_TICKS = 6; // between two looks for people
const ROOM = 5; // tiles beside the way that count for its speed
const LOOK_AHEAD = 90; // tiles of the way looked at again while it leads over land that was not charted
/** Game ticks between two looks for enemies in sight. With it, the lag and the turn the vehicle keeps some 45 tiles from a nest that comes in sight 64 tiles ahead (docs/routines.md, drive_to). */
export const SIGHT_TICKS = 10;

/** Gets into the vehicle beside the player; true when the player sits in one of that name. */
export async function enter(h: DriveHands, name: string): Promise<boolean> {
  let v = await readVehicle(h.bridge, h.name);
  // The key gets in and out: a second press before the first one shows would undo it, so the wait is long.
  for (let i = 0; i < 3 && !v; i++) {
    await h.tap('toggle-driving');
    v = (await h.until(() => readVehicle(h.bridge, h.name), (x) => x !== null, 3000)).value;
  }
  return v?.name === name;
}

/** Where the vehicle just left stands: waits up to a second until it does. Undefined: it still rolls, or somebody took it. */
export async function restingPlace(h: Pick<DriveHands, 'bridge' | 'name' | 'until'>, name: string): Promise<Pos | undefined> {
  const r = await h.until(async () => (await parkedNear(h.bridge, h.name, 15)).find((c) => c.name === name), (c) => c !== undefined, 1000, 50);
  return r.value?.position;
}

/** Brakes until the vehicle stands and gets out. True when on foot. */
export async function leave(h: DriveHands): Promise<boolean> {
  let v = await readVehicle(h.bridge, h.name);
  if (!v) return true;
  if (Math.abs(v.speed) > 0.5) await halt(h, STOP_MS);
  for (let i = 0; i < 2; i++) {
    v = await readVehicle(h.bridge, h.name);
    if (!v) return true;
    await h.tap('toggle-driving');
    if ((await h.until(() => readVehicle(h.bridge, h.name), (x) => x === null, 1500)).held) return true;
  }
  return false;
}

/** The brake (or the gas when it rolls backwards) until it stands. */
async function halt(h: DriveHands, ms: number): Promise<void> {
  const v = await readVehicle(h.bridge, h.name);
  if (!v || Math.abs(v.speed) < 0.3) return;
  const key = v.speed > 0 ? KEYS['move-down'] : KEYS['move-up'];
  const needs = (1200 * Math.abs(v.speed)) / bodyOf(v.name).brake; // a tank at full speed: over 3 s
  await h.key(key, true);
  try { await h.until(() => readVehicle(h.bridge, h.name), (x) => !x || Math.abs(x.speed) < 0.3 || Math.sign(x.speed) !== Math.sign(v.speed), Math.max(ms, needs), 20); } finally { await h.key(key, false); }
}

/** Rolls back some 5 tiles after it ran into something. */
export async function backOff(h: DriveHands, ms = 700): Promise<void> {
  await halt(h, 500);
  await rest(120); // the brake let go, or the key would go on braking instead of reversing
  await h.key(KEYS['move-down'], true);
  try { await rest(ms); } finally { await h.key(KEYS['move-down'], false); }
  await halt(h, 800);
}

const PIVOT_FROM = 1.2; // rad between the vehicle and its way: less is steered on the way
const PIVOT_MS = 1500;
/** From a stand with the way behind it: rolls backwards with the wheel held until the rest of the turn can be steered forwards, in some 3 tiles.
 *  Forwards it would drive a loop at walking speed, towards what it leaves, and into what stands before it. Only where the ground it sweeps is open. */
export async function turnRoundBackwards(h: DriveHands, way: Pos[], open: (x: number, y: number) => Promise<boolean>): Promise<void> {
  const v = await readVehicle(h.bridge, h.name), to = way[Math.min(way.length - 1, 8)];
  if (!v || !to) return;
  const wish = Math.atan2(to.x - v.position.x, -(to.y - v.position.y)), first = wrap(wish - v.heading), f = { x: Math.sin(v.heading), y: -Math.cos(v.heading) };
  if (Math.abs(first) < PIVOT_FROM) return;
  const free = async (side: 1 | -1) => { // it swings out to the side of the wheel
    for (let a = -3; a <= 1; a++) for (let b = -1; b <= 4; b++) if (!(await open(Math.floor(v.position.x + f.x * a - f.y * b * side), Math.floor(v.position.y + f.y * a + f.x * b * side)))) return false;
    return true;
  };
  // Backwards the wheel turns it the other way round. With nearly half a turn to make, either side will do.
  const near = first > 0 ? -1 : 1, side = await free(near) ? near : Math.abs(first) > 2 && await free(near === 1 ? -1 : 1) ? (near === 1 ? -1 : 1) : undefined;
  if (!side) return;
  const left = (x: Vehicle) => (((wish - x.heading) * -side) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI), start = left(v), lead = turnTick(v.name) * LAG_TICKS;
  const wheel = side === 1 ? KEYS['move-right'] : KEYS['move-left'];
  let rolled = false;
  const over = (x: Vehicle | null) => { if (x && x.speed < -2) rolled = true; return !x || left(x) <= PIVOT_FROM + lead || left(x) > start + 0.5 || (rolled && x.speed > -0.5); }; // the last: it ran into something
  await h.key(KEYS['move-down'], true);
  try {
    await h.key(wheel, true);
    try { await h.until(() => readVehicle(h.bridge, h.name), over, PIVOT_MS, 15); } finally { await h.key(wheel, false); }
  } finally { await h.key(KEYS['move-down'], false); }
  await rest(PEDAL_TICKS * TICK_MS); // both pedals up, or it goes on braking
}

/** Brakes to a stand: a new way is made from where the vehicle will be, not from where it was. */
export const standStill = (h: DriveHands): Promise<void> => halt(h, STOP_MS);

/** Drives along the way and stops at its end. The player sits in the vehicle before and after (unless it was destroyed). A stopped call brakes first. */
export async function driveWay(h: DriveHands, first: Way[], o: { maxMs: number; read?: ReadBlock; /** Asked every SIGHT_TICKS, whatever the land: why it must turn away from what lies ahead. */ danger?: (v: Vehicle, way: Way[], index: number) => Promise<string | undefined>;
  /** Then: the way back, from where the vehicle will be when a key shows. None yet: it brakes on and asks again. */ away?: (v: Vehicle, at: { position: Pos; heading: number }, people: Pos[]) => Promise<Way[] | undefined>;
  /** Ticks until a key shows, from the drive before. */ lag?: number;
  /** Enemies close by: then it pushes on where it would take a jolt for a crash. */ enemy?: () => Promise<boolean>;
  /** Where people are: it slows down beside them and brakes to a stand before one on the way. */ people?: () => Promise<Pos[]>;
  /** Asked five times a second: once it holds, the vehicle brakes to a stand (ended). */ until?: () => Promise<boolean>;
  /** Told of every look at the vehicle. */ seen?: (v: Vehicle) => void;
  /** Asked at every look: another way to follow from here on, without a stop between. It begins where the vehicle is about to be. */ next?: () => Way[] | undefined;
  /** A second decision at every look (the turret): its steps go out behind those of the driving. */ also?: (v: Vehicle) => Step[];
  /** Test seam: the pause between two looks. */ pause?: (ms: number) => Promise<unknown> }): Promise<Drove> {
  const t0 = Date.now();
  let way = first;
  let v = await readVehicle(h.bridge, h.name), gas: 0 | 1 | -1 = 0, index = 0, tiles = 0, lag = o.lag ?? LAG_TICKS;
  if (!v) return { ok: false, reason: 'not in a vehicle', position: way[0] ?? { x: 0, y: 0 }, seconds: 0, tiles: 0, crashes: 0, health: 0, maxHealth: 0 };
  const presses: Press[] = [];
  let people = await o.people?.() ?? [], failed: { error: unknown } | undefined, stand: Partial<Drove> & { reason: string } | undefined; // stand: brake to a stand and answer this
  let flee: string | undefined;
  let still = 0, looked = 0, blocked = '', asked = -Infinity, asking = false, looking = false, watched = v.tick, watching = false, wished = -Infinity, wishing = false, gasAt = -Infinity, measured = o.lag !== undefined;
  const shown = (ticks: number) => { const t = Math.max(2, Math.min(MOST_LAG, ticks)); lag = measured ? lag + (t - lag) * 0.4 : t; measured = true; };
  const mob = async () => !!o.enemy && await o.enemy().catch(() => false);
  /** A crash with the name of what it hit. A failed look is told, the crash counts all the same. */
  const crash = async (verb: string, unknown: string, more: Partial<Drove> = {}): Promise<Drove> => {
    let name: string | undefined, failure = '';
    try { name = await touched(h.bridge, h.name); } catch (e) { if (e instanceof Cancelled) throw e; failure = ` (what it was could not be read: ${(e as Error).message})`; }
    const hit = name && `${/^[aeiou]/.test(name) ? 'an' : 'a'} ${name}`;
    return done(false, hit ? `${verb} ${hit}` : unknown + failure, { again: true, crashes: 1, ...(hit ? { hit } : {}), ...more });
  };
  const done = (ok: boolean, reason?: string, more: Partial<Drove> = {}): Drove => ({ ok, ...(reason ? { reason } : {}), position: v!.position, seconds: (Date.now() - t0) / 1000, tiles, crashes: 0, health: v!.health, maxHealth: v!.maxHealth, lag, ...more });
  // Braking latches: with the other pedal pressed in the same frame, or held until it stands, the vehicle goes on braking for as long
  // as a pedal is down (measured on 2.1.28). So between two pedals, and once it stands, both are up for PEDAL_TICKS.
  const pedal = (want: 0 | 1 | -1): Step[] => {
    if (gas > 0 && v!.gas === BRAKING && Math.abs(v!.speed) < 0.3 && v!.tick - gasAt > lag + 2) want = 0;
    if (want === gas || (want && !gas && v!.tick - gasAt < PEDAL_TICKS)) return [];
    const up: Step[] = gas ? [{ op: 'key', key: gas > 0 ? KEYS['move-up'] : KEYS['move-down'], down: false }] : [];
    const down: Step[] = !gas && want ? [{ op: 'key', key: want > 0 ? KEYS['move-up'] : KEYS['move-down'], down: true }] : [];
    gas = gas ? 0 : want;
    gasAt = v!.tick;
    return [...up, ...down];
  };
  /** The next part of the way over land that was not charted before: charted by now, and free? Then it is driven at the speed its room allows: feeling its way a car is slower than a medium biter. */
  const lookOn = async (read: ReadBlock) => {
    const part = way.slice(index, index + LOOK_AHEAD).filter((p) => p.unknown), blocks = new Map<string, string>();
    const key = (x: number, y: number) => `${Math.floor(x / BLOCK)},${Math.floor(y / BLOCK)}`;
    for (const p of part) for (const dx of [-ROOM, ROOM]) for (const dy of [-ROOM, ROOM]) {
      const k = key(p.x + dx, p.y + dy);
      if (!blocks.has(k)) blocks.set(k, await read(Math.floor((p.x + dx) / BLOCK), Math.floor((p.y + dy) / BLOCK)));
    }
    const cell = (x: number, y: number) => blocks.get(key(x, y))![(Math.floor(y) - Math.floor(y / BLOCK) * BLOCK) * BLOCK + Math.floor(x) - Math.floor(x / BLOCK) * BLOCK]!;
    const seen: Way[] = [];
    for (const p of part) {
      let open = true;
      for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) {
        const c = cell(p.x + dx, p.y + dy);
        if (STOPPING.includes(c)) { blocked = 'something stands on the way'; return; }
        if (c === '?') open = false;
      }
      if (open) seen.push(p);
    }
    if (!seen.length) return;
    for (const p of seen) {
      let room = ROOM + 1;
      for (let dy = -ROOM; dy <= ROOM; dy++) for (let dx = -ROOM; dx <= ROOM; dx++) if (STOPPING.includes(cell(p.x + dx, p.y + dy))) room = Math.min(room, Math.hypot(dx, dy));
      delete p.unknown;
      p.v = speedFor(room, bodyOf(v!.name).top);
    }
    const on = way.slice(index);
    speeds(on, bodyOf(v!.name), (p) => ({ v: (p as Way).v })).forEach((p, i) => { on[i]!.v = p.v; });
  };
  /** One look and the keys for it. stopping: brake along the way until it stands. */
  const step = async (stopping: boolean): Promise<Drove | undefined> => {
    const was = v!, seen = await readVehicle(h.bridge, h.name);
    if (!seen) return done(false, 'the vehicle was destroyed', { lost: true });
    v = seen;
    o.seen?.(v);
    if (failed) throw failed.error;
    tiles += Math.hypot(v.position.x - was.position.x, v.position.y - was.position.y);
    while (presses[0] && presses[0].at + presses[0].ticks < v.tick - 60) presses.shift();
    // The wheel shows a press lag ticks after it was sent.
    const shows = v.wheel !== 1 ? presses.findLast((p) => p.at <= v!.tick && (p.side > 0) === (v!.wheel === 2)) : undefined;
    if (shows && was.wheel === 1) shown(v.tick - shows.at);
    else if (gas === 1 && v.gas === 1 && was.gas === 0) shown(v.tick - gasAt);
    const other = stopping ? undefined : o.next?.();
    if (other?.length) { way = other; index = 0; blocked = ''; }
    const round = heed(v, way, index, people);
    const p = steer(v, way, index, presses, Math.round(lag), round.most);
    index = p.index;
    if (stopping && Math.abs(v.speed) < 0.5) return done(true);
    const here = way[index]!, last = way.at(-1)!;
    if (!stopping && Math.abs(v.speed) < 0.5 && (index >= way.length - 2 || (index >= way.length - LAST && Math.hypot(v.position.x - last.x, v.position.y - last.y) < 2))) return done(true);
    if (!stopping && round.on) { stand = { reason: 'somebody stands on the way', again: true, person: round.on }; return undefined; }
    // A brake let go goes on for the lag: what the game shows counts, not the key.
    if (!stopping && gas !== -1 && was.gas !== BRAKING && v.gas !== BRAKING && was.speed - v.speed > CRASH_DROP && !(await mob())) return crash('ran into', 'ran into something');
    still = p.gas === 1 && Math.abs(v.speed) < 0.5 ? still + v.tick - was.tick : 0;
    if (!stopping && still > STUCK_TICKS / 2 && v.fuel && await mob()) return done(false, 'held up by enemies', { again: true, mob: true });
    if (!stopping && still > STUCK_TICKS) {
      const keys = `gas key ${gas} for ${v.tick - gasAt} ticks, the game shows ${v.gas}, lag ${Math.round(lag)}`;
      return v.fuel ? crash('did not move against', 'did not move', { keys }) : done(false, 'the fuel ran out', { again: false, keys });
    }
    if (!stopping && p.off > OFF_TILES && (p.off > OFF_IN_MOB || !(await mob()))) return done(false, 'came off the way', { again: true });
    if (!stopping && blocked) return done(false, blocked, { again: true });
    if (o.people && !watching && v.tick - watched >= PEOPLE_TICKS) {
      watching = true; watched = v.tick;
      void o.people().then((n) => { people = n; }).catch((error: unknown) => { failed ??= { error }; }).finally(() => { watching = false; });
    }
    if (o.until && !stopping && !wishing && v.tick - wished >= 12) {
      wishing = true; wished = v.tick;
      void o.until().then((yes) => { if (yes) stand ??= { reason: 'ended early', ended: true }; }).catch((error: unknown) => { failed ??= { error }; }).finally(() => { wishing = false; });
    }
    if (o.read && here && !looking && v.tick - looked > 40 && way.slice(index, index + LOOK_AHEAD).some((q) => q.unknown)) {
      looking = true; looked = v.tick;
      void lookOn(o.read).catch(() => {}).finally(() => { looking = false; });
    }
    if (o.danger && !stopping && !asking && v.tick - asked >= SIGHT_TICKS) {
      asking = true; asked = v.tick;
      void o.danger(v, way, index).then((d) => { flee ??= d; }).catch((error: unknown) => { failed ??= { error }; }).finally(() => { asking = false; });
    }
    const steps = pedal(stopping ? (v.speed > 0 ? -1 : 1) : p.gas);
    if (p.turn) {
      const key = p.turn > 0 ? KEYS['move-right'] : KEYS['move-left'], ticks = Math.abs(p.turn);
      presses.push({ at: v.tick, ticks, side: p.turn > 0 ? 1 : -1 });
      steps.push({ op: 'key', key, down: true }, { op: 'wait', ms: Math.round(ticks * TICK_MS) }, { op: 'key', key, down: false });
    }
    if (!stopping) steps.push(...(o.also?.(v) ?? []));
    if (steps.length) await h.seq(steps);
    await (o.pause ?? rest)(p.turn ? 8 : 25);
    return undefined;
  };
  const brake = async (more: Partial<Drove>): Promise<Drove> => { for (;;) { const c = inputStop(); if (c) throw c; const r = await step(true); if (r) return r.lost ? r : { ...r, ok: false, ...more }; } };
  try {
    for (;;) {
      const c = inputStop();
      if (c) throw c;
      if (Date.now() - t0 > o.maxMs) return await brake({ reason: 'out of time' });
      if (stand) return await brake(stand);
      if (flee) {
        const away = await o.away?.(v, ahead(v, presses, Math.round(lag)), people);
        if (away) return done(false, flee, { again: true, danger: flee, away });
        const r = await step(true);
        if (r) return r.lost ? r : { ...r, ok: false, reason: flee, again: true, danger: flee };
        continue;
      }
      const r = await step(false);
      if (r) return r;
    }
  } catch (e) {
    if (!(e instanceof Cancelled)) throw e;
    const r = await cleanup(async () => { gas = 0; gasAt = v!.tick; await h.releaseAll(); for (;;) { const x = await step(true); if (x) return x; } }, STOP_MS).catch(() => undefined);
    return { ...(r ?? done(false)), ok: false, reason: e.message, interrupted: e.why };
  } finally {
    await cleanup(() => h.releaseAll());
  }
}
