// board_platform and drop_to_planet: the character itself travels, from a rocket silo to a space platform in orbit and from a platform down
// to the planet it stands over. Only mouse and keyboard, every step verified by reading. The game takes a passenger with worn armour
// and guns only, so the bag and the ammunition go into a chest first, after everything else was checked. Expected problems come back
// as ok false, each naming the next step. Measured on 2.1.28 (docs/routines.md, board_platform).
import * as senses from '../senses.ts';
import { centre, destinationRows, passengerButtons, planetRows, readTree, siloButtons, type Tree } from '../layout.ts';
import { describe, listOrder, readPart, readPlatforms, SILO, siloState, words, type Counts, type PartRecipe, type Platform, type SiloState } from './launch-rocket.ts';
import { readPlaces } from './platform-go.ts';
import { Cancelled, cleanup, type StopReason } from '../cancel.ts';
import { Refused, wait } from './platform-view.ts';
import { bagOff, readBag, trashToBag, type BagHands } from './bag-request.ts';
import type { Player } from '../player.ts';
import type { Entity, Pos } from '../senses.ts';

export const BOARD = { name: 'board_platform', version: 2 } as const;
export const DROP = { name: 'drop_to_planet', version: 1 } as const;
/** What a call may take: two walks, robots emptying the trash slots, emptying a full bag, the flight. */
export const BOARD_SECONDS = 280;
export const DROP_SECONDS = 60;
const FLIGHT_MS = 70_000;
const LANDING_MS = 45_000;
/** So long robots get to empty the trash slots. */
const TRASH_MS = 30_000;
/** Seconds from the click to standing there (measured), and what is left of them by the state of the pod. */
const UP: Record<string, number> = { awaiting_launch: 36, ascending: 28, surface_transition: 9, descending: 8, parking: 2 };
const DOWN: Record<string, number> = { awaiting_launch: 19, ascending: 17, surface_transition: 11, descending: 10, parking: 1 };
/** A game tick is 1/60 s; a platform's speed is given in kilometres a tick. */
const TICKS = 60;

export type Leg = { from: string; to: string; length: number; distance: number; speed: number; target: string | null; state: string };
export type Trip = {
  surface: string; planet: string | null; x: number; y: number;
  /** Travelling to platforms is unlocked (any planet discovered). */
  unlocked: boolean;
  /** The platform the character is aboard of, where it stands, or the leg it flies. */
  aboard?: { name: string; location: string | null; leg?: Leg };
  /** The cargo pod the character sits in, and where it goes. */
  pod?: { state: string; platform?: string; planet?: string };
};
export type Worn = { armour: string | null; guns: string[]; ammo: Counts; trash: Counts };
export type Planets = { names: string[]; silos: number; spawn: Pos | null };

const TRIP = `local P = game.get_player(A.player)
local s = P.physical_surface
local o = {surface = s.name, planet = s.planet and s.planet.name or nil, x = P.physical_position.x, y = P.physical_position.y, unlocked = P.force.unlock_travel_to_space_platforms}
local pod, q = P.cargo_pod, s.platform
if pod then
  local d = pod.cargo_pod_destination
  local st = d and d.station
  local on = st and st.valid and st.surface.platform or nil
  o.pod = {state = pod.cargo_pod_state, platform = on and on.name or nil, planet = d and d.surface and d.surface.valid and d.surface.planet and d.surface.planet.name or nil}
elseif q then
  local states = {}
  for k, v in pairs(defines.space_platform_state) do states[v] = k end
  local c, plan = q.space_connection, q.schedule
  local r = plan and plan.records[plan.current]
  o.aboard = {name = q.name, location = q.space_location and q.space_location.name or nil,
    leg = c and {from = c.from.name, to = c.to.name, length = c.length, distance = q.distance, speed = q.speed, target = r and r.station or nil, state = states[q.state]} or nil}
end
return helpers.table_to_json(o)`;
type Reads = Pick<Player, 'bridge' | 'name'>;
/** Where the character is and how it travels: what the screen shows from the ground, in a pod and aboard. */
export async function readTrip(h: Reads): Promise<Trip> {
  const r = await senses.query(h.bridge, TRIP, { player: h.name });
  return { ...r, planet: r.planet ?? null, ...(r.aboard ? { aboard: { ...r.aboard, location: r.aboard.location ?? null, ...(r.aboard.leg ? { leg: { ...r.aboard.leg, target: r.aboard.leg.target ?? null } } : {}) } } : {}) };
}

const WORN = `local P = game.get_player(A.player)
local d = defines.inventory
local function count(i)
  local o, iv = {}, P.character and P.character.get_inventory(i)
  for _, c in ipairs(iv and iv.get_contents() or {}) do o[c.name] = (o[c.name] or 0) + c.count end
  return o
end
return helpers.table_to_json{armour = count(d.character_armor), guns = count(d.character_guns), ammo = count(d.character_ammo), trash = count(d.character_trash)}`;
const counts = (v: unknown): Counts => (Array.isArray(v) || !v ? {} : (v as Counts));
/** What the character wears and has in its weapon and trash slots, as its own window shows it. */
export async function readWorn(h: Reads): Promise<Worn> {
  const r = await senses.query(h.bridge, WORN, { player: h.name });
  return { armour: Object.keys(counts(r.armour))[0] ?? null, guns: Object.keys(counts(r.guns)), ammo: counts(r.ammo), trash: counts(r.trash) };
}

/** The own side's silos on the character's planet: own buildings stay on the map. */
const SILOS = `local P = game.get_player(A.player)
local o = {}
for _, e in ipairs(P.physical_surface.find_entities_filtered{name = A.silo, force = P.force}) do o[#o+1] = e.position end
return #o > 0 and helpers.table_to_json(o) or '[]'`;
export const readSilos = (h: Reads): Promise<Pos[]> => senses.query(h.bridge, SILOS, { player: h.name, silo: SILO });

/** The planets in the order of the game's list to drop to (measured), and on the one named the own silos and the spawn point. */
const PLANETS = `local P = game.get_player(A.player)
local l = {}
for n, p in pairs(prototypes.space_location) do if p.type == 'planet' and not p.hidden and P.force.is_space_location_unlocked(n) then l[#l+1] = {n = n, o = p.order} end end
table.sort(l, function(a, b) if a.o ~= b.o then return a.o < b.o end return a.n < b.n end)
local names = {}
for i, p in ipairs(l) do names[i] = p.n end
local q = game.planets[A.planet]
local s = q and q.surface
return helpers.table_to_json{names = names, silos = s and s.count_entities_filtered{name = A.silo, force = P.force} or 0, spawn = s and P.force.get_spawn_position(s) or nil}`;
export async function readPlanets(h: Reads, planet: string): Promise<Planets> {
  const r = await senses.query(h.bridge, PLANETS, { player: h.name, planet, silo: SILO });
  return { names: Array.isArray(r.names) ? r.names : [], silos: r.silos ?? 0, spawn: r.spawn ?? null };
}

const at = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
const secondsLeft = (t: Trip): number => (t.pod?.platform ? UP : DOWN)[t.pod?.state ?? ''] ?? 20;
/** Where the character is, in plain words. */
export function whereabouts(t: Trip): string {
  if (t.pod) return t.pod.platform ? `you are in the rocket to ${t.pod.platform}, aboard in about ${secondsLeft(t)} s` : `you are dropping to ${t.pod.planet ?? 'a planet'}, down in about ${secondsLeft(t)} s`;
  if (t.aboard) return `you are aboard ${t.aboard.name}, which ${t.aboard.location ? `stands over ${t.aboard.location}` : flight(t.aboard.leg)}`;
  return `you are on the ground of ${t.planet ?? t.surface} at ${at(t)}`;
}
/** The numbers of a flight towards its goal: km left and km/s. */
function toGo(l?: Leg): { km?: number; speed?: number } {
  const goal = l && (l.target === l.from || l.target === l.to) ? l.target : null;
  return l && goal && l.state === 'on_the_path' ? { km: Math.round((goal === l.from ? l.distance : 1 - l.distance) * l.length), speed: Math.round(Math.abs(l.speed) * TICKS) } : {};
}
/** How far a flying platform still has to go, and how long that takes at its speed now. */
export function flight(l?: Leg): string {
  if (!l) return 'is between the planets';
  const goal = l.target === l.from || l.target === l.to ? l.target : null;
  const km = Math.round((goal === l.from ? l.distance : 1 - l.distance) * l.length), speed = Math.abs(l.speed) * TICKS;
  if (l.state !== 'on_the_path') return `is stopped between ${l.from} and ${l.to} (${l.state.replaceAll('_', ' ')})`;
  if (!goal) return `flies between ${l.from} and ${l.to}${l.target ? ` on its way to ${l.target}` : ''}`;
  return `flies to ${goal}, ${km} km left${speed > 1 ? `, about ${Math.ceil(km / speed)} s at ${Math.round(speed)} km/s` : ''}`;
}
/** What a look at an own platform says to somebody who waits until it stands over a planet. stopped: it does not come by itself, and why; never: waiting is no use. */
export type PlatformSight = { there: boolean; flying: boolean; line: string; stopped?: string; never?: boolean; /** Names this flight or stop, when the ship goes on by itself. */ leg?: string; /** Of a flight, where the view shows them. */ km?: number; speed?: number };
export type LookHands = Pick<Player, 'bridge' | 'name' | 'openMap' | 'closeMap'>;
/** On the ground the list of platforms is looked at with the map open: not more often than this. */
export const SIGHT_MS = 20_000;
const STOPPED: Record<string, string> = { paused: 'is paused', no_schedule: 'has no flight plan', no_path: 'has a flight plan with no way to its next stop' };
const WHO = 'It does not leave by itself: platform_go with its stops and start true starts it. If a teammate has that job, tell them with board_message (they do not read chat), then wait again';
export function platformSight(name: string, planet: string, list: Platform[], places: string[], trip: Trip): PlatformSight {
  const not = { there: false, flying: false };
  if (!places.includes(planet)) return { ...not, never: true, line: `there is no ${planet} to fly to. Next: name one of ${places.join(', ')}` };
  if (trip.pod) return { ...not, line: whereabouts(trip) };
  const mine = trip.aboard?.name === name ? trip.aboard : undefined, named = list.filter((p) => p.name === name);
  const p = mine ? named.find((x) => x.location === mine.location) : named.find((x) => x.location === planet) ?? named[0];
  if (!p) return { ...not, ...(named.length ? {} : { never: true }), line: named.length ? `${name} could not be told from another platform of that name this moment` : `you have no platform called ${name}. Next: ${list.length ? `name one of ${list.map((x) => x.name).join(', ')}` : 'launch_rocket, target new'}` };
  if (p.location === planet) return { there: true, flying: false, line: `${name} stands over ${planet}` };
  const where = p.location ? ` over ${p.location}` : ' between the planets';
  if (STOPPED[p.state]) return { ...not, stopped: p.state + where, line: `${name} ${STOPPED[p.state]}${where}. ${WHO}` };
  if (p.state === 'on_the_path') {
    const to = mine?.leg?.target;
    return { there: false, flying: true, leg: `flight${to ? ` to ${to}` : ''}`, ...toGo(mine?.leg), line: `${name} ${mine?.leg ? flight(mine.leg) : 'is on its way'}${to && to !== planet ? ` (its next stop is not ${planet})` : ''}` };
  }
  return { ...not, ...(p.location ? { leg: `stop at ${p.location}` } : {}), line: `${name} ${p.location ? `stands${where} and leaves by itself once what its stop waits for is there` : 'is not ready to fly'} (${p.state.replaceAll('_', ' ')})` };
}
/** The look for a wait: aboard the view shows the platform, from the ground the list beside the map does. */
export function platformLook(hands: () => LookHands): (name: string, planet: string) => Promise<PlatformSight> {
  let seen: Platform[] = [], places: string[] = [], at = -Infinity;
  return async (name, planet) => {
    const h = hands(), trip = await readTrip(h), away = !!trip.aboard || !!trip.pod;
    if (away || Date.now() - at >= SIGHT_MS) {
      if (!away) { const m = await h.openMap(); if (!m.ok) throw new Error(`no look at the list of platforms: ${m.reason}`); }
      try { seen = (await readPlatforms(h)).list; places = await readPlaces(h); at = away ? -Infinity : Date.now(); } finally { if (!away) await h.closeMap(); }
    }
    return platformSight(name, planet, seen, places, trip);
  };
}
/** The silo's part of the checks: why it takes no passenger now, with the next step; null when it does. */
export function siloFault(s: SiloState, where: Pos): string | null {
  const it = `the silo at ${at(where)}`;
  if (s.status === 'no_power') return `${it} has no power. Next: call fix_power on it`;
  if (!s.ready) {
    const need = Object.keys(s.missing).length ? `put ${words(s.missing)} into it with insert_into (or wait, when inserters feed it), then call again` : 'call again in half a minute';
    return `${it} has no rocket ready: ${describe(s)}. Next: ${need}`;
  }
  if (Object.keys(s.cargo).length) return `the rocket in ${it} holds cargo (${words(s.cargo)}). Next: take it out with take_from, or send it first with launch_rocket`;
  return null;
}
/** Whether a way back up exists on the planet. */
export const wayBack = (planet: string, silos: number): string => (silos
  ? `the way back up is your rocket silo there`
  : `there is no way back from ${planet} until a rocket silo of yours stands there and has made a rocket`);

export type TravelHands = Pick<Player, 'self' | 'nearby' | 'walkTo' | 'openEntity' | 'insertInto' | 'takeFromAmmoSlot' | 'select' | 'aim' | 'ctrlClick' | 'clearCursor' | 'closeGui' | 'openMap' | 'closeMap' | 'click' | 'until' | 'bridge' | 'name' | 'window'> & BagHands;
export type TravelResult = {
  ok: boolean; reason?: string; interrupted?: StopReason;
  /** One line for a person. */
  line?: string; next?: string; note?: string;
  platform?: string; planet?: string; surface?: string; position?: Pos;
  /** What the traveller keeps on. */
  wears?: string;
  /** What this call put into the chest, and where that stands. */
  left_in_chest?: { chest: string; planet: string | null; x: number; y: number; items: Counts };
};

const bagOf = (inv: { name: string; count: number }[]): Counts => { const o: Counts = {}; for (const i of inv) o[i.name] = (o[i.name] ?? 0) + i.count; return o; };
/** The biggest of them by count; the whole list is in left_in_chest. */
const some = (c: Counts, max = 8): string => {
  const all = Object.entries(c).sort((a, b) => b[1] - a[1]);
  return all.slice(0, max).map(([n, k]) => `${k} ${n}`).join(', ') + (all.length > max ? ` and ${all.length - max} more kinds` : '');
};
const wearing = (w: Worn): string => [w.armour ?? 'no armour', ...(w.guns.length ? w.guns : ['no gun'])].join(', ');
const tree = (h: TravelHands): Promise<Tree | null> => readTree(h.bridge, h.window.pxPerPt);
const refuse = (why: string): never => { throw new Refused(why); };

/** A list is filled within 10 ms of the click that opens it (measured), but a click can be without effect: so long is waited for the rows, and so often clicked. */
const ROWS_MS = 1500, ROWS_CLICKS = 3;
/** The rows of a list, opened when it is not open yet. A click on the button of an open list closes it, so it is clicked only while a read shows no list (null). A read that failed (undefined) says nothing: it is made again. */
async function openList<R>(h: TravelHands, read: () => Promise<R[] | null | undefined>, n: number, click: () => Promise<void>): Promise<R[]> {
  const full = async () => (await h.until(read, (x) => x?.length === n, ROWS_MS, 100)).value;
  const known = async (x: R[] | null | undefined) => (x === undefined ? (await h.until(read, (y) => y !== undefined, ROWS_MS, 100)).value : x);
  let rows = await known(await read());
  for (let i = 0; i < ROWS_CLICKS && rows === null; i++) { await click(); rows = await known(await full()); }
  if (rows?.length !== n) rows = await known(await full());
  return rows === undefined ? refuse('the open window could not be read, so nothing was chosen in it. Next: call again; when it stays so, tell a person') : rows ?? [];
}

/** Waits for the end of a flight in a pod; the last trip read. */
async function ride(h: TravelHands, ms: number): Promise<Trip> {
  const end = Date.now() + ms;
  for (;;) {
    const t = await readTrip(h);
    if (!t.pod || Date.now() > end) return t;
    await wait(500);
  }
}
/** Runs the work and turns what ended it into the answer. moving: the click that starts the journey was made. */
async function answer(h: TravelHands, res: TravelResult, tool: string, moving: () => boolean, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (e) {
    res.ok = false;
    res.reason = (e as Error).message;
    if (e instanceof Cancelled) res.interrupted = e.why;
    else if (!(e instanceof Refused)) res.reason = `broke off: ${res.reason}. Next: call ${tool} with dry_run true`;
    // The journey goes on without the call: say where the character is now.
    if (moving() && !(e instanceof Refused)) {
      const t = await readTrip(h).catch(() => null);
      res.reason += `. The journey goes on by itself: ${t ? whereabouts(t) : 'where you are could not be read'}. Next: call ${tool} again with the same inputs, it waits for the arrival`;
    }
  }
}

/** Whether somebody ordered a journey to one of these names (a platform, a planet). Without it the caller answers for that itself. */
export type Ordered = (names: string[]) => Promise<boolean>;
/** Keeps a silo for this traveller until the returned function is called; null when another one is boarding there. */
export type Reserve = (silo: { planet: string } & Pos) => (() => void) | null;
const NO_ORDER = 'ask a person in chat for an order that tells you to travel, for example "travel to vulcanus" (one to build or load the ship is not enough), and go on with your work until the order is there';
const unordered = (names: string): string => `you travel only on an order, and no open order of yours tells you to travel to ${names} (nothing was done). Next: ${NO_ORDER}`;

export async function boardPlatform(h: TravelHands, o: { platform: string; chest: Pos; dryRun?: boolean; ordered?: Ordered; reserve?: Reserve }): Promise<TravelResult> {
  const res: TravelResult = { ok: false };
  let moving = false, windows = false, free: (() => void) | null = null;
  const stowed: Counts = {};
  let loaded: string[] = []; // the kinds of ammunition the weapon slots held

  const arrived = async (t: Trip): Promise<void> => {
    if (t.pod) refuse(`still under way: ${whereabouts(t)}. Next: call again`);
    if (!t.aboard) return refuse(`the flight ended elsewhere: ${whereabouts(t)}. Next: look_around`);
    res.platform = t.aboard.name;
    res.wears = wearing(await readWorn(h));
    res.ok = true;
    res.line = `${whereabouts(t)}. You wear ${res.wears}, your bag is empty`;
    res.next = `drop_to_planet when ${t.aboard.name} stands over the planet you want`;
  };
  const goTo = async (e: Entity, what: string): Promise<void> => {
    if (e.reachable) return;
    const w = await h.walkTo(e.position, 8, 60_000);
    if (!w.ok) refuse(`could not walk to ${what}: ${w.reason}. Next: walk_to a place beside it, then call again`);
  };
  let recipe: PartRecipe | undefined;
  const lookSilo = async (silo: Entity): Promise<SiloState> => {
    windows = true;
    const r = await h.openEntity(silo);
    if (!r.ok) return refuse(`the silo's window did not open: ${r.reason}. Next: close_gui, then call again`);
    recipe ??= await readPart(h, r.opened.recipe ?? 'rocket-part');
    return siloState(r.opened, recipe);
  };
  /** Bag first, the trash slots through the bag, then what the weapon slots hold: filling the gun up is what a transfer of magazines does by itself. */
  const stow = async (chest: Entity): Promise<string | undefined> => {
    let why: string | undefined;
    const put = (item: string, n: number) => {
      stowed[item] = (stowed[item] ?? 0) + n;
      res.left_in_chest = { chest: chest.name, planet: res.planet ?? null, ...chest.position, items: stowed };
    };
    for (let round = 0; round < 3; round++) {
      let bag = bagOf((await h.self()).inventory);
      if (!Object.keys(bag).length && Object.keys((await readWorn(h)).trash).length) {
        const out = await trashToBag(h);
        if (!out.ok) return `your trash slots: ${out.reason}`;
        bag = bagOf((await h.self()).inventory);
      }
      if (!Object.keys(bag).length) break;
      for (const [item, n] of Object.entries(bag)) {
        const r = await h.insertInto(chest, item, n) as { ok: boolean; reason?: string; why?: string; moved?: number; interrupted?: StopReason };
        if (r.moved) put(item, r.moved);
        if (r.interrupted) throw new Cancelled(r.interrupted);
        if ((r.moved ?? 0) < n) { why = `${item}: ${r.why ?? r.reason ?? 'not all of it went in'}`; if (/full/.test(why)) return why; }
      }
    }
    for (let i = 0; i < 6; i++) {
      const [item] = Object.keys((await readWorn(h)).ammo);
      if (!item) break;
      const up = await h.takeFromAmmoSlot(item);
      if (!up.ok) return `${item} in your weapon slot: ${up.reason}`;
      const hand = async () => (await h.self()).cursor?.count ?? 0;
      const sel = await h.select(chest);
      const aimed = sel.ok ? await h.aim(sel.at, sel.screen, { entity: chest }) : sel;
      if (!aimed.ok) { await h.clearCursor(); return `${item} from your weapon slot: ${aimed.reason}`; }
      const had = await hand();
      await h.ctrlClick(aimed.screen); // the whole stack in hand goes into the chest
      const left = (await h.until(hand, (n) => n < had, 1000)).value;
      if (left < had) put(item, had - left);
      if (left) { await h.clearCursor(); return `the ${chest.name} took ${had - left} of ${had} ${item} from your weapon slot: it is full`; }
    }
    return why;
  };

  const run = async (): Promise<void> => {
    const now = await readTrip(h);
    if (now.pod?.platform) { moving = true; return arrived(await ride(h, FLIGHT_MS)); }
    if (now.pod) refuse(`${whereabouts(now)}. Next: call again on the ground, beside a rocket silo`);
    if (now.aboard) {
      if (now.aboard.name === o.platform) return arrived(now);
      refuse(`${whereabouts(now)}, not ${o.platform}. Next: drop_to_planet, then board ${o.platform} from a silo there`);
    }
    const planet = now.planet ?? now.surface;
    res.planet = planet;
    if (!now.unlocked) refuse('travelling to a platform is not unlocked. Next: start_research a planet discovery, for example planet-discovery-vulcanus');
    // An order to another planet needs a platform too; one that names the planet underfoot is no order to leave it.
    const may = !o.ordered || await o.ordered([o.platform, ...(await readPlanets(h, planet)).names.filter((n) => n !== planet)]);
    if (!may && !o.dryRun) refuse(unordered(`${o.platform || 'a platform'} or another planet`));

    // The list of surfaces beside the map names the platforms, and the map shows the own silos.
    windows = true;
    const m = await h.openMap();
    if (!m.ok) refuse(`could not look at the list of platforms: ${m.reason}. Next: close_gui, then call again`);
    const seen = await readPlatforms(h), silos = await readSilos(h);
    const closed = await h.closeMap();
    if (!closed.ok) refuse(`the map is still open: ${closed.reason}. Next: close_map, then call again`);
    const here = seen.list.filter((p) => p.hub && p.location !== null && p.location === seen.here), same = here.filter((p) => p.name === o.platform).length;
    if (same !== 1) {
      const other = seen.list.find((p) => p.name === o.platform);
      const names = here.length ? `name one in orbit here: ${here.map((p) => p.name).join(', ')}` : `no platform is in orbit over ${planet}: wait for one, or make one with launch_rocket, target new`;
      refuse(same ? `${same} platforms over ${planet} are called ${o.platform}: the list does not tell them apart. Next: have a person rename one`
        : `${other ? `${o.platform} is ${other.location ? `over ${other.location}` : 'travelling'}, not over ${planet}` : `you have no platform called ${o.platform || '(empty)'}`}. Next: ${names}`);
    }
    const near = silos.sort((a, b) => Math.hypot(a.x - o.chest.x, a.y - o.chest.y) - Math.hypot(b.x - o.chest.x, b.y - o.chest.y))[0];
    if (!near) refuse(`you have no rocket silo on ${planet}. Next: place one (launch_rocket says what it needs)`);
    const findSilo = async () => (await h.nearby(4, { center: near, names: [SILO], limit: 1, reach: true }))[0] ?? refuse(`the silo at ${at(near)} was not found. Next: walk_to it, then call again`);
    let silo: Entity = await findSilo();
    // One rocket takes one passenger: from here until it has left nobody else puts his things away for it.
    if (!o.dryRun && o.reserve && !(free = o.reserve({ planet, ...near }))) refuse(`another agent is boarding at the silo at ${at(near)}, and a rocket takes one passenger (nothing was put away). Next: call again in a minute, with dry_run true`);
    await goTo(silo, 'the silo');
    const fault = siloFault(await lookSilo(silo), near);
    if (fault) refuse(`${fault} (nothing was put away)`);
    await h.closeGui();

    if (!o.dryRun) {
      // robots would fill the bag again while it is emptied; the bag duty switches it on again in the next network with robots
      const b = await readBag(h);
      if (b?.on && b.sections.some((s) => s.slots.length)) {
        const off = await bagOff(h);
        if (!off.ok) refuse(`personal logistics could not be switched off: ${off.reason} (nothing was put away)`);
      }
      if (b?.net?.all && Object.keys(b.trash).length) await h.until(() => readWorn(h), (w) => !Object.keys(w.trash).length, TRASH_MS, 500);
    }
    const self = await h.self(), worn = await readWorn(h);
    loaded = Object.keys(worn.ammo);
    if (self.crafting.length) refuse('you are still crafting, and what is made would land in your bag. Next: wait until it is done, or cancel_craft, then call again');
    if (self.cursor) await h.clearCursor();
    const bag = bagOf(self.inventory), carried = { ...bag };
    if (self.cursor && !bag[self.cursor.name]) carried[self.cursor.name] = self.cursor.count;
    for (const [n, k] of [...Object.entries(worn.ammo), ...Object.entries(worn.trash)]) carried[n] = (carried[n] ?? 0) + k;
    let chest: Entity | undefined;
    if (Object.keys(carried).length) {
      chest = (await h.nearby(1.5, { center: o.chest, reach: true, limit: 8 })).filter((e) => /chest/.test(e.name))
        .sort((a, b) => Math.hypot(a.position.x - o.chest.x, a.position.y - o.chest.y) - Math.hypot(b.position.x - o.chest.x, b.position.y - o.chest.y))[0];
      if (!chest) refuse(`no chest stands at ${at(o.chest)}, and you carry ${some(carried)}: the game takes a passenger with armour and guns only. Next: place a chest near the silo at ${at(near)} and call again with its x, y`);
    }
    if (o.dryRun) {
      res.ok = true;
      res.platform = o.platform;
      res.wears = wearing(worn);
      res.line = `the rocket at ${at(near)} is ready and ${o.platform} is in orbit over ${planet}. ${chest ? `Into the ${chest.name} at ${at(chest.position)} go ${some(carried)}` : 'Your bag is empty'}; you keep on ${res.wears}. The flight takes about ${UP.awaiting_launch} s`;
      res.next = may ? 'call board_platform with dry_run false' : `${NO_ORDER}: without one dry_run false is refused`;
      return;
    }

    if (chest) {
      await goTo(chest, 'the chest');
      const why = await stow(chest);
      await h.closeGui();
      const left = bagOf((await h.self()).inventory), { ammo, trash } = await readWorn(h), still = { ...ammo, ...trash, ...left };
      if (Object.keys(still).length) {
        refuse(`not boarded: you still carry ${some(still)}${why ? ` (${why})` : ''}. Next: call again with the x, y of another chest that has room`);
      }
    }

    silo = await findSilo();
    await goTo(silo, 'the silo');
    const late = siloFault(await lookSilo(silo), near);
    if (late) refuse(late);
    const names = listOrder(here.map((p) => p.name));
    const b = (await h.until(async () => { const t = await tree(h); return t && siloButtons(t); }, (x) => !!x, ROWS_MS, 100)).value;
    if (!b) refuse('the launch buttons were not found in the silo window: clicked nothing. Next: call again; when it stays so, tell a person');
    const rows = await openList(h, async () => { const t = await tree(h); return t ? destinationRows(t) : undefined; }, names.length, () => h.click(centre(b!.travel)));
    if (!rows.length) refuse('the game did not open the list of platforms: it takes a passenger with armour and guns only. Next: look_inventory, then call again');
    if (rows.length !== names.length) refuse(`the list shows ${rows.length} rows, not the ${names.length} platforms in orbit here: clicked none. Next: call again; when it stays so, tell a person`);
    const row = rows[names.indexOf(o.platform)];
    if (!row.shown) refuse(`${o.platform} is below the visible part of the list: clicked nothing. Next: tell a person`);
    moving = true;
    await h.click(centre(row.rect));
    const off = await h.until(() => readTrip(h), (t) => !!t.pod || !!t.aboard, 6000, 200);
    if (!off.held) refuse(`${o.platform} was clicked but the rocket did not take you. Next: call with dry_run true and look at the silo`);
    windows = false; // the silo's window closed when the rocket took the character
    const end = await ride(h, FLIGHT_MS);
    await arrived(end);
    if (end.aboard!.name !== o.platform) res.note = `the rocket went to ${end.aboard!.name}, not ${o.platform}`;
  };

  try { await answer(h, res, BOARD.name, () => moving, run); } finally { (free as (() => void) | null)?.(); }
  if (res.left_in_chest) {
    const c = res.left_in_chest, lies = `Your things lie in the ${c.chest} at ${at(c)} on ${c.planet}`;
    if (res.ok) res.line += `. ${lies}: ${some(c.items)}`; else {
      res.reason += `. ${lies}`;
      const ammo = Object.fromEntries(Object.entries(c.items).filter(([n]) => loaded.includes(n)));
      const gone = moving && await readTrip(h).then((t) => !!t.pod || !!t.aboard, () => true);
      if (Object.keys(ammo).length && !gone) res.reason += `. Unless you board at once, take ${words(ammo)} back from that chest with take_from: your weapon needs it`;
    }
  }
  // Aboard the remote view is the only view there is: nothing to close. A stopped call may send nothing, its caller tidies up.
  if (windows && !res.interrupted) await cleanup(async () => { await h.closeMap().catch(() => {}); await h.closeGui().catch(() => {}); }, 4000);
  return res;
}

export async function dropToPlanet(h: TravelHands, o: { planet: string; dryRun?: boolean; ordered?: Ordered }): Promise<TravelResult> {
  const res: TravelResult = { ok: false };
  let moving = false;
  const landed = async (t: Trip): Promise<void> => {
    if (t.pod) refuse(`still under way: ${whereabouts(t)}. Next: call again`);
    if (t.aboard) refuse(`the drop did not take you down: ${whereabouts(t)}. Next: call again`);
    Object.assign(res, { ok: true, planet: t.planet ?? t.surface, surface: t.surface, position: { x: t.x, y: t.y } });
    res.wears = wearing(await readWorn(h));
    const p = await readPlanets(h, t.planet ?? '');
    res.line = `you stand on ${res.planet} at ${at(t)}, with ${res.wears} and what your bag holds; ${wayBack(res.planet!, p.silos)}`;
    res.next = 'look_around; goods in the hub of a platform overhead come down with orbital_drop';
  };

  await answer(h, res, DROP.name, () => moving, async () => {
    const now = await readTrip(h), asked = o.planet.trim().toLowerCase();
    if (now.pod?.platform) refuse(`${whereabouts(now)}. Next: call again then`);
    if (now.pod) { moving = true; return landed(await ride(h, LANDING_MS)); }
    if (!now.aboard) refuse(`${whereabouts(now)}, not aboard a platform. Next: board_platform first`);
    const a = now.aboard!;
    res.platform = a.name;
    if (!a.location) refuse(`${whereabouts(now)}: a drop needs a platform that stands over the planet. Next: call again when it has arrived`);
    const p = await readPlanets(h, a.location!);
    if (!p.names.includes(asked)) refuse(`there is no planet ${o.planet || '(empty)'} to drop to. Next: name one of ${p.names.join(', ')}; ${a.name} stands over ${a.location}`);
    if (asked !== a.location) refuse(`${a.name} stands over ${a.location}, not over ${asked}. Next: have it fly to ${asked} and call again there, or drop to ${a.location}`);
    res.planet = asked;
    const may = !o.ordered || await o.ordered([asked, a.name]);
    if (!may && !o.dryRun) refuse(unordered(`${asked} or ${a.name}`));
    if (o.dryRun) {
      res.ok = true;
      res.line = `${a.name} stands over ${asked}: the drop takes about ${DOWN.awaiting_launch} s and ends near the spawn point${p.spawn ? ` (${at(p.spawn)})` : ''}; ${wayBack(asked, p.silos)}`;
      res.next = may ? 'call drop_to_planet with dry_run false' : `${NO_ORDER}: without one dry_run false is refused`;
      return;
    }
    const buttons = async () => { const t = await tree(h); return t && passengerButtons(t); };
    const list = async () => { const t = await tree(h); return t ? planetRows(t) : undefined; };
    const rows = await openList(h, list, p.names.length, async () => {
      await h.closeGui();
      const b = (await h.until(buttons, (x) => !!x, 2000, 100)).value;
      if (!b) refuse('the button Drop to a planet was not found on screen: clicked nothing. Next: call again; when it stays so, tell a person');
      await h.click(centre(b!.drop));
    });
    if (rows.length !== p.names.length) refuse(`the list of planets shows ${rows.length} rows, not the ${p.names.length} you know: clicked none. Next: call again; when it stays so, tell a person`);
    const row = rows[p.names.indexOf(asked)];
    if (!row.shown) refuse(`${asked} is below the visible part of the list of planets: clicked nothing. Next: tell a person`);
    moving = true;
    await h.click(centre(row.rect));
    const off = await h.until(() => readTrip(h), (t) => !!t.pod || !t.aboard, 15_000, 200);
    if (!off.held) { // the order stays and would drop the player later: take it back
      const b = await buttons();
      if (b) await h.click(centre(b.cancelDrop));
      refuse(`no cargo pod left with you within 15 s${b ? ', so the drop was taken back' : ''}: ${whereabouts(off.value)}. Next: call again`);
    }
    await landed(await ride(h, LANDING_MS));
  });
  return res;
}
