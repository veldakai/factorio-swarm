// Puts a train stop beside a straight ground rail, and puts a train (locomotive, cargo wagon, a second locomotive facing back) on the
// rail and fuels it, by hand: the gestures of a player, each checked by what then stands there. Measured on 2.1.28:
// - a stop goes 2 tiles to the right of the rail, as seen in the driving direction, and takes that direction by itself;
// - a freshly picked locomotive faces east on an east-west rail and north on a north-south one; one R turns it round;
// - carriages placed 7 tiles apart couple; a train drives only the way a locomotive faces, so a line without a loop needs both ends;
// - Ctrl+click on a locomotive with fuel in the hand moves the whole stack into it, with no window.
import type { Player } from '../player.ts';
import { query, type Pos } from '../senses.ts';

export type Heading = 'north' | 'east' | 'south' | 'west';
export const AHEAD: Record<Heading, Pos> = { north: { x: 0, y: -1 }, east: { x: 1, y: 0 }, south: { x: 0, y: 1 }, west: { x: -1, y: 0 } };
export const BACK: Record<Heading, Heading> = { north: 'south', east: 'west', south: 'north', west: 'east' };
/** What a carriage's orientation reads, and how many R presses turn a freshly picked locomotive that way. */
const ORIENTATION: Record<Heading, number> = { north: 0, east: 0.25, south: 0.5, west: 0.75 };
const PRESSES: Record<Heading, number> = { north: 0, east: 0, south: 1, west: 1 };
/** From the front locomotive back to the cargo wagon and the second locomotive, in tiles. */
export const SPACING = 7;

export type TrainHands = Pick<Player, 'bridge' | 'name' | 'self' | 'nearby' | 'place' | 'pickItem' | 'closeGui' | 'closeMap' | 'clearCursor' | 'tap' | 'hover' | 'ctrlClick' | 'walkTo' | 'releaseAll'>;
export type Fail = { ok: false; reason: string; done?: string[] };
export type Stop = { name: string; x: number; y: number };
export type StopResult = { ok: true; stop: Stop; rail: Pos; heading: Heading } | Fail;
export type TrainResult = { ok: true; locomotive: Pos; wagon: Pos; back?: Pos; fuelled: number; carriages: number; heading: Heading } | Fail;

/** The train stops of the own force on this surface, as the map and the station list of a locomotive show them. */
export const STOPS = `local P = game.get_player(A.player)
local out = {}
for _, s in ipairs(game.train_manager.get_train_stops{force = P.force, surface = P.surface}) do
  local r = s.connected_rail
  out[#out + 1] = {name = s.backer_name, x = s.position.x, y = s.position.y, rail = r ~= nil}
end
return helpers.table_to_json{stops = out}`;
export const readStops = async (b: Player['bridge'], player: string): Promise<(Stop & { rail: boolean })[]> => {
  const s = (await query(b, STOPS, { player })).stops;
  return Array.isArray(s) ? s : [];
};

/** The carriage that stands at a place: which way it points and how many carriages its train has. */
export const CARRIAGE = `local P = game.get_player(A.player)
local e = P.surface.find_entities_filtered{position = A.position, radius = 1, name = A.item}[1]
if not e then return 'null' end
return helpers.table_to_json{orientation = e.orientation, carriages = #e.train.carriages, x = e.position.x, y = e.position.y}`;
type Carriage = { orientation: number; carriages: number; x: number; y: number };
export const carriage = (h: Pick<TrainHands, 'bridge' | 'name'>, item: string, position: Pos): Promise<Carriage | null> => query(h.bridge, CARRIAGE, { player: h.name, item, position });

/** The centre of the 2 x 2 rail cell a point lies in. */
export const cell = (v: number): number => 2 * Math.floor(v / 2) + 1;
const along = (p: Pos, h: Heading, tiles: number): Pos => ({ x: p.x + AHEAD[h].x * tiles, y: p.y + AHEAD[h].y * tiles });
/** A straight ground rail of the wanted axis in the cell of p. */
async function railAt(h: TrainHands, p: Pos, heading: Heading): Promise<boolean> {
  const at = { x: cell(p.x), y: cell(p.y) }, eastWest = AHEAD[heading].x !== 0;
  const found = await h.nearby(0.5, { center: at, names: ['straight-rail'], limit: 4 });
  return found.some((e) => (e.direction % 8 === 4) === eastWest);
}
/** What the hover panel of the locomotive at a place shows of its fuel: the items in the slot, and whether one burns now. */
export const LOCO_FUEL = `local P = game.get_player(A.player)
local e = P.surface.find_entities_filtered{position = A.position, radius = 1, name = 'locomotive'}[1]
if not e then return 'null' end
local b = e.burner
return helpers.table_to_json{fuel = e.get_fuel_inventory().get_item_count(), burning = b ~= nil and b.remaining_burning_fuel > 0}`;
export const locoFuel = (h: Pick<TrainHands, 'bridge' | 'name'>, position: Pos): Promise<{ fuel: number; burning: boolean } | null> => query(h.bridge, LOCO_FUEL, { player: h.name, position });
const count = async (h: TrainHands, item: string): Promise<number> => {
  const s = await h.self();
  return s.inventory.filter((i) => i.name === item).reduce((n, i) => n + i.count, 0) + (s.cursor?.name === item ? s.cursor.count : 0);
};

/** Never lets a sense or motor error out: releases what is held and says what was done. */
async function safe<T>(h: TrainHands, done: string[], run: () => Promise<T | Fail>): Promise<T | Fail> {
  try {
    const g = await h.closeGui();
    if (!g.ok) return { ok: false, reason: g.reason };
    const m = await h.closeMap();
    if (!m.ok) return { ok: false, reason: m.reason };
    return await run();
  } catch (e) {
    await h.releaseAll().catch(() => {});
    return { ok: false, reason: (e as Error).message, ...(done.length ? { done } : {}) };
  } finally {
    await h.closeGui().catch(() => {});
    await h.closeMap().catch(() => {});
    await h.clearCursor().catch(() => {});
  }
}

/** A stop for trains that pass the rail at `rail` going `heading`. One already there is returned as it is. */
export async function placeTrainStop(h: TrainHands, o: { rail: Pos; heading: Heading }): Promise<StopResult> {
  const done: string[] = [];
  return safe<StopResult & { ok: true }>(h, done, async () => {
    const rail = { x: cell(o.rail.x), y: cell(o.rail.y) };
    if (!(await railAt(h, rail, o.heading))) return { ok: false, reason: `no straight ground rail running ${o.heading === 'east' || o.heading === 'west' ? 'east-west' : 'north-south'} at ${rail.x}, ${rail.y}` };
    const u = AHEAD[o.heading], at = { x: rail.x - 2 * u.y, y: rail.y + 2 * u.x };
    const there = async () => (await readStops(h.bridge, h.name)).find((s) => Math.abs(s.x - at.x) < 0.5 && Math.abs(s.y - at.y) < 0.5);
    if (!(await there())) {
      const r = await h.place('train-stop', at);
      if (!r.ok) return { ok: false, reason: `the train stop at ${at.x}, ${at.y}: ${r.reason}` };
    }
    const s = await there();
    if (!s?.rail) return { ok: false, reason: `a train stop stands at ${at.x}, ${at.y} but is not joined to the rail` };
    return { ok: true, stop: { name: s.name, x: s.x, y: s.y }, rail, heading: o.heading };
  });
}

/** One carriage onto the rail, turned as wanted. */
async function put(h: TrainHands, item: string, at: Pos, heading: Heading | null): Promise<Fail | null> {
  const old = await carriage(h, item, at);
  if (!old) {
    await h.clearCursor(); // a fresh stack faces the default way again
    const pick = await h.pickItem(item);
    if (!pick.ok) return { ok: false, reason: `${item}: ${pick.reason}` };
    const g = await h.closeGui();
    if (!g.ok) return { ok: false, reason: g.reason };
    for (let i = heading ? PRESSES[heading] : 0; i > 0; i--) await h.tap('rotate');
    const r = await h.place(item, at);
    if (!r.ok) return { ok: false, reason: `the ${item} at ${at.x}, ${at.y}: ${r.reason}` };
  }
  const now = await carriage(h, item, at);
  if (!now) return { ok: false, reason: `no ${item} is at ${at.x}, ${at.y} after placing it` };
  if (heading && Math.abs(now.orientation - ORIENTATION[heading]) > 0.01) return { ok: false, reason: `the ${item} at ${at.x}, ${at.y} does not face ${heading}: pick it up and call again` };
  return null;
}

/** The pointer on the locomotive at p, walking there first when it is out of reach. */
async function onLoco(h: TrainHands, p: Pos): Promise<{ x: number; y: number } | Fail> {
  const me = await h.self();
  if (me.reach && Math.hypot(p.x - me.position.x, p.y - me.position.y) > me.reach.reach - 1) await h.walkTo(p, me.reach.reach - 2);
  let hover = await h.hover(p);
  // Measured on 2.1.28: just after the bag window closes with an item in the hand, the game may still have the rail under the locomotive
  // selected; 300 ms later it has the locomotive.
  for (let i = 0; i < 3 && hover.ok && hover.selected?.name !== 'locomotive'; i++) {
    await new Promise((r) => setTimeout(r, 300));
    hover = await h.hover(p);
  }
  if (!hover.ok) return { ok: false, reason: hover.reason };
  if (hover.selected?.name !== 'locomotive') return { ok: false, reason: `the pointer is on ${hover.selected?.name ?? 'nothing'}, not the locomotive at ${p.x}, ${p.y}` };
  return hover.screen;
}

/** One stack of fuel into the locomotive at p (Ctrl+click), when the bag has some; gives how many went in. */
async function fuelUp(h: TrainHands, p: Pos, fuel: string): Promise<number | Fail> {
  const before = await count(h, fuel);
  if (!before) return 0;
  const pick = await h.pickItem(fuel);
  if (!pick.ok) return { ok: false, reason: `${fuel}: ${pick.reason}` };
  const g = await h.closeGui();
  if (!g.ok) return { ok: false, reason: g.reason };
  const screen = await onLoco(h, p);
  if ('ok' in screen) return screen;
  await h.ctrlClick(screen);
  // The bag shows it a few ticks late: wait for the count to drop, at most 1.5 s.
  let left = before;
  for (const end = Date.now() + 1500; left === before && Date.now() < end; ) {
    await new Promise((r) => setTimeout(r, 100));
    left = await count(h, fuel);
  }
  const moved = before - left;
  await h.clearCursor();
  return moved;
}

/**
 * A train facing `heading` with its front locomotive at `at` on a straight ground rail: the wagon ${SPACING} tiles behind, then (back, the
 * default) a second locomotive facing the other way. Each locomotive gets one stack of `fuel`; one that has fuel already may take more.
 * A locomotive with no fuel after that is a refusal.
 * A carriage that stands there already is kept, so a stopped call may be made again.
 */
export async function placeTrain(h: TrainHands, o: { at: Pos; heading: Heading; fuel: string; back?: boolean }): Promise<TrainResult> {
  const done: string[] = [];
  return safe<TrainResult & { ok: true }>(h, done, async () => {
    const eastWest = AHEAD[o.heading].x !== 0;
    const front = eastWest ? { x: Math.round(o.at.x), y: cell(o.at.y) } : { x: cell(o.at.x), y: Math.round(o.at.y) };
    const two = o.back !== false;
    const wagon = along(front, o.heading, -SPACING), back = along(front, o.heading, -2 * SPACING);
    // Every cell under the train.
    for (let d = 2; d >= -(two ? 2 : 1) * SPACING - 2; d -= 2) {
      const p = along(front, o.heading, d);
      if (!(await railAt(h, p, o.heading))) return { ok: false, reason: `the rail is not straight and whole under the train: nothing at ${cell(p.x)}, ${cell(p.y)}` };
    }
    const parts: [string, Pos, Heading | null][] = [['locomotive', front, o.heading], ['cargo-wagon', wagon, null], ...(two ? [['locomotive', back, BACK[o.heading]] as [string, Pos, Heading]] : [])];
    const need: Record<string, number> = {};
    for (const [item, p] of parts) if (!(await carriage(h, item, p))) need[item] = (need[item] ?? 0) + 1;
    for (const [item, n] of Object.entries(need)) {
      const have = await count(h, item);
      if (have < n) return { ok: false, reason: `need ${n} ${item} in the bag, have ${have}` };
    }
    // With nothing to put in, the call goes on only for a train that stands already: its locomotives may have fuel.
    if (need.locomotive && !(await count(h, o.fuel))) return { ok: false, reason: `no ${o.fuel} in the bag to fuel the train with` };
    for (const [item, p, heading] of parts) {
      const bad = await put(h, item, p, heading);
      if (bad) return { ...bad, ...(done.length ? { done } : {}) };
      done.push(`${item} at ${p.x}, ${p.y}`);
    }
    const coupled = await carriage(h, 'locomotive', front);
    if (coupled?.carriages !== parts.length) return { ok: false, reason: `the carriages are not coupled into one train of ${parts.length} (the front one's has ${coupled?.carriages ?? 0})`, done };
    let fuelled = 0;
    for (const [item, p] of parts) {
      if (item !== 'locomotive') continue;
      const n = await fuelUp(h, p, o.fuel);
      if (typeof n !== 'number') return { ...n, done };
      fuelled += n;
      const screen = await onLoco(h, p); // the hover panel shows the fuel
      if ('ok' in screen) return { ...screen, done };
      const has = await locoFuel(h, p);
      if (!has?.fuel && !has?.burning) return { ok: false, reason: `the locomotive at ${p.x}, ${p.y} has no fuel: no ${o.fuel} went in (none left in the bag, or it is not a fuel a locomotive burns); bring fuel and call again`, done };
    }
    return { ok: true, locomotive: front, wagon, ...(two ? { back } : {}), fuelled, carriages: parts.length, heading: o.heading };
  });
}
