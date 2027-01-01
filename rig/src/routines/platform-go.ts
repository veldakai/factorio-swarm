// platform_go: from the ground, in remote view, look at an own space platform as a pilot does (where it is, its plan, fuel, magazines, damage),
// set its flight plan in the hub window, and let it depart or pause it. A platform that is not ready does not depart. Only mouse and keyboard;
// every step is read back from the open window. However a call ends, it leaves the remote view. Measured on 2.1.28 (docs/routines.md, platform_go).
import path from 'node:path';
import { readJson, RUNTIME, writeJson } from '../paths.ts';
import { query, type Pos } from '../senses.ts';
import { centre, signalPicker, type ConditionRow, type Tree } from '../layout.ts';
import { readItems } from '../item-filter.ts';
import { KEYS, MOUSE } from '../keys.ts';
import { shownName } from '../shown-names.ts';
import { readHub, totals } from './orbital-drop.ts';
import { fitZoom, FOUNDATION } from './platform-build.ts';
import { layoutNames, PLATE, PLATES_BETTER, platesFeed, readLayout, shipOf, type Layout, type Rate } from './platform-layout.ts';
import { hurtText, hurtVitals, jammed, readSurface } from './platform-look.ts';
import { readKind } from './launch-rocket.ts';
import { readShip, whyWaits } from './ship-request.ts';
import { otherPlatforms, platformView, wait, type ViewHands, type ViewResult } from './platform-view.ts';
import { cleanup } from '../cancel.ts';
import { askedAgain } from '../asked-again.ts';
import { leftPaused, loadStill, type Load, type Paused, mendGroups, readGroups, recordEmptied, recordOff, recordPaused, switchGroups, wasEmptied } from './ship-groups.ts';
import { SLOTS_LUA, type Slot } from './request-window.ts';
import { COMPARE, CONDITION_ROWS, scheduleWindow } from './schedule-window.ts';
import { pickSignal, takeWire } from './wire.ts';
import { ammoGates, ledgerLines, NO_SLOT, RAILGUN_AMMO, ROCKETS, type Reactor, type Weapon } from './ship-ledger.ts';
import type { Player } from '../player.ts';

export const PLATFORM_GO = { name: 'platform_go', version: 23 } as const;
/** A plan with facts and latest times over both planets is some 15 conditions, 3 s each, twice that on a loaded machine. */
export const GO_SECONDS = 180;
/** A turret with fewer magazines than this keeps the platform from departing. */
export const TURRET_MAGAZINES = 10;
/** With fewer in a turret and a full hub it departs from no planet: nothing can load the guns any more. */
export const GUN_DRY = 5;
/** Magazines the hub must hold for a departure, unless the call says otherwise: a round trip of the measured Vulcanus ship used up to 744. */
export const HUB_MAGAZINES = 900;
/** Parts without which a hit under way strands the ship: one of each at least belongs in the hub, which rebuilds only from what it holds. */
export const CRITICAL_SPARES = ['thruster', FOUNDATION, 'pipe', 'storage-tank'] as const;
/** What one leg of the measured ships used of each fluid, rounded up: away from Nauvis with full tanks (a ship without a layout needs that much to depart there), and back
 *  with 14000 or less on board. A leg uses less the less is on board: cargo-ship 10700 with 25000, 6000 with 12500 (docs/ship.md). */
export const LEG_FLUID = { out: 12_000, back: 6_500 } as const;
/** Of each fluid, before a ship that makes its own leaves another planet, also by its plan: with 5000 every one came home, with 4000 most hung there; a fifth on top (docs/ship.md). */
export const BACK_LEAST = 6_000;
/** Of each fluid, the least a plan leaves Nauvis with when its latest time is over: a leg from 12000 uses about 6000 (between two measured ones) and arrives with about BACK_LEAST. From 10000 it arrived with
 *  4600, and by the measured rates the magazines over Vulcanus fell under 400 before the rest was made: it could never leave (docs/ship.md). */
export const OUT_LEAST = 12_000;
/** The longest a stop waits for cargo where the ship was measured (Vulcanus): its guns use more magazines than it makes, and cargo nobody makes would hold it for ever. */
export const CARGO_WAIT = 1_200;
/** So many magazines over what the way home needs, some five minutes of its guns, a stop for cargo lets the ship go: later it could no more, and would wait there until they are gone. */
export const SINK = 40;
/** The most magazines a way out was measured to use: 321 with the rounds in belt and turrets, 264 from the hub on 2026-12-25 (docs/ship.md, table of legs). */
export const OUT_MAGAZINES = 321;
/** So long a ship that goes for cargo can stay over the other planet before its guns have it at the way out by sinking magazines. */
export const STAY_MINUTES = 10;
/** The slower of what the two measured ships make a minute over Nauvis: for a ship without a layout. */
const RATE: Rate = { fluid: 350, magazines: 7 };
/** Magazines in the hub before a ready ship leaves another planet for home: a way back used up to 396 (docs/ship.md). */
export const BACK_MAGAZINES = 400;
/** Over a planet without supply (no_supply of the layout) magazines only fall: a stop there ends after so many seconds at the latest, also when a call names more, */
export const NO_SUPPLY_SECONDS = 900;
/** or as soon as no more than so many magazines are left: what the way home needs and a reserve. Nothing on board holds the ship there. */
export const NO_SUPPLY_MAGAZINES = BACK_MAGAZINES + SINK;
/** Where a lack of parts holds the platform back; from another planet cargo comes up only when a silo stands there. */
const HOME = 'nauvis';
/** What a stop waits when several are given and one names no condition: without any the platform would not stop there. */
export const DEFAULT_WAIT = 30;
/** The same where cargo comes up by rocket (a planet the ship was measured at): shorter, and it flies home empty. */
export const LOAD_WAIT = 600;
export const MAX_STOPS = 8;
/** Loads from Nauvis one stop waits for by item and count: the time of a call sets no more. */
const LOADS = 8;
const MAX_WAIT = 86_400, MAX_COUNT = 1_000_000;
export const MAGAZINES = ['firearm-magazine', 'piercing-rounds-magazine', 'uranium-rounds-magazine'];
const FUEL = 'thruster-fuel', OXIDIZER = 'thruster-oxidizer', THRUSTER = 'thruster', TURRET = 'gun-turret';
/** The window is drawn anew within this time after the plan changed. */
const DRAWN_MS = 120;
/** The tool that the shortcut for the red wire puts into the hand. */
const WIRE = 'red-wire';
/** Kinds of ghosts named in an answer; the rest is counted. */
const GHOST_KINDS = 6;

/** Magazines a leg between Nauvis and this planet used on cargo-ship, fewest and most measured (27 Dec 2026, Gleba 29 Dec 2026: 104 to 186 over four round trips). Fewest decides what provably does not last. */
export const LEG_MAGAZINES: Record<string, readonly [number, number]> = { vulcanus: [150, 170], fulgora: [240, 310], gleba: [104, 186] };
/** Magazines a ship with a plate inserter makes a minute from iron-plate in its hub (PLATES_BETTER), and the minutes of a leg (95 to 140 s measured). */
export const MADE_A_MINUTE = 12, LEG_MINUTES = 2;
/** Follows advice to use go_anyway: an agent's tool refuses it without such an order. */
const MAY = " (operator, or an order with 'This once: go_anyway'; else wait or ask the lead)";
/** go_anyway with this min_magazines: losing the ship is accepted. No ordinary order carries it. */
export const LOSE_SHIP = 1;
export type Leg = { from: string; to: string; least: number; most: number };
/** The legs flown from a planet through these stops until the first where something can be sent up. Between two planets that are not Nauvis it passes over Nauvis without loading. */
export function legsToLoad(from: string, planets: string[], noSupply: (p: string) => boolean): Leg[] {
  const legs: Leg[] = [];
  let at = from;
  for (const to of planets) {
    if (to === at) continue;
    for (const [a, b] of at !== HOME && to !== HOME ? [[at, HOME], [HOME, to]] : [[at, to]]) {
      const [least, most] = LEG_MAGAZINES[a === HOME ? b : a] ?? [0, 0]; // never measured: nothing is proven
      legs.push({ from: a, to: b, least, most });
    }
    at = to;
    if (!noSupply(to)) break;
  }
  return legs;
}
/** A stop: all it names must hold before the platform leaves again. requests: every request of the hub is satisfied; item, count: the hub holds at least so many;
 *  Set by safeStops only: magazines, the same for firearm-magazine beside another item; fluid, the wired tanks hold so many of each fluid; counts, more items of
 *  the hub, a cargo that is gone ('=' 0) or a load that is on board; bound, after so many seconds (from the arrival) the magazines let it go, with least of each fluid in wired tanks;
 *  sinks, beside bound: it goes too as soon as no more than so many magazines are left, while they are still enough for the way.
 *  ends: over a planet without supply. It leaves after so many seconds, or with NO_SUPPLY_MAGAZINES or fewer, or with its cargo (item, counts, requests), whichever comes first. */
export type Stop = { planet: string; wait_seconds?: number; item?: string; count?: number; magazines?: number; requests?: boolean; fluid?: number; counts?: Count[]; bound?: number; least?: number; sinks?: number; ends?: number };
export type Count = { item: string; sign: '=' | '≥'; count: number };
/** A stop as the window shows it. other: conditions this routine does not set. */
export type Shown = Stop & { other?: string[] };
export type Schedule = { current: number; automatic: boolean; stops: Shown[]; interrupts: number };
export type Flight = { state: string; paused: boolean; at: string | null; from?: string; to?: string; km?: number; length?: number; speed: number; tons: number };
export type Part = { name: string; x: number; y: number };
/** tiles: damaged foundation. ghosts, floor: parts (by name) and foundation tiles that are planned and not built. */
export type Parts = { parts: Part[]; damaged: { name: string; x: number; y: number; health: number }[]; tiles: number; ghosts: Record<string, number>; floor: number };
export type Hover = { name: string; x: number; y: number; fluids: Record<string, number>; ammo: Record<string, number>; temperature?: number; fuel?: Record<string, number>; burnt?: Record<string, number> };
/** What the look found, as far as it decides on a departure. */
export type Ready = { fuel: number; oxidizer: number; thrusters: { x: number; y: number; fuel: number; oxidizer: number }[]; turrets: { x: number; y: number; magazines: number }[]; hub_magazines: number; ghosts?: Record<string, number>; floor?: number; tiles?: number; /** The hub has no room for a magazine. */ jammed?: boolean; /** Every ammunition turret of every kind with what is in it. */ weapons?: Weapon[]; /** Free slots of the hub. */ free?: number; /** What the hub holds of rockets and railgun rounds. */ rockets?: number; railgun_ammo?: number; fluids?: Record<string, number>; reactors?: Reactor[] };

/** What a departure needs: magazines in the hub (over Nauvis, by the plan), fluid (of each, tanks and thrusters) over Nauvis, and what the ship makes a minute over a planet. known: measured for this ship. plates: its layout makes magazines from iron-plate in the hub. */
export type Need = { magazines: number; /** min_rockets and min_railgun_ammo of the call. */ rockets?: number; railgun?: number; /** min_magazines of the call. */ asked?: number; fluid: number; per_minute: Record<string, Rate>; known: boolean; plates?: boolean; /** Its tanks are wired to the hub, or can be: the plan sees what they hold. */ wired?: boolean; /** What the hub requests from Nauvis. */ load?: { item: string; count: number }[]; /** Planets where nothing can be sent up to it. */ no_supply?: Layout['no_supply']; /** Of each fluid at the latest time over Nauvis, when it is not OUT_LEAST. */ least?: number };
/** What a round trip needs that goes only to planets without supply: a number of its own, for such a stop turns the ship round in time. */
const shortTrip = (ship: Layout | null, trip: Stop[]): number | undefined => {
  const away = trip.filter((s) => s.planet !== HOME).map((s) => ship?.no_supply?.[s.planet]?.depart);
  return away.length && away.every((n) => n !== undefined) ? Math.max(...away as number[]) : undefined;
};
/** anyway: the number asked for may be under what the ship needs, now and in the plan. trip: the stops it flies. */
export const needOf = (ship: Layout | null, asked?: number, anyway = true, trip: Stop[] = []): Need =>
  ({ ...(ship?.no_supply ? { no_supply: ship.no_supply } : {}), ...(shortTrip(ship, trip) !== undefined ? { least: ship!.depart_fluid } : {}),
    magazines: anyway && asked !== undefined ? asked : Math.max(asked ?? 0, shortTrip(ship, trip) ?? ship?.depart ?? HUB_MAGAZINES), asked, fluid: ship?.depart_fluid ?? LEG_FLUID.out, per_minute: ship?.per_minute ?? { [HOME]: RATE }, known: !!ship?.per_minute,
    plates: !!ship?.groups.some((g) => g.rows.some((r) => r.name.endsWith('inserter') && r.filters?.includes('iron-plate'))) });

type Eyes = Pick<Player, 'bridge' | 'name'>;
export type GoHands = ViewHands & Pick<Player, 'type' | 'zoom' | 'wheel'>;
export type GoOptions = { platform?: string; stops?: Stop[]; start?: boolean; dryRun?: boolean; minMagazines?: number; /** The hub must hold so many rockets, railgun rounds, to depart. */ minRockets?: number; minRailgunAmmo?: number; /** Only read the ledger of the ship: nothing is clicked in the hub but to open it, and nothing changes. */ ledgerOnly?: boolean; /** Depart now although the pad below asks for goods (once stuck), a silo loads, the stop waits, or the magazines are under the need. Not to an unproven planet, nor on to another planet than Nauvis with vital parts hurt, missing or ghosts, or fluids short: only min_magazines LOSE_SHIP with it does. The plan is the safe one all the same. */ goAnyway?: boolean; /** Only stay longer at the stop where it is: stops holds that one and its new wait. */ hold?: boolean; /** Between planets: fly back to the first stop named, when the magazines last. Without it nothing turns the ship. */ turnRound?: boolean; /** What the team sent up by rocket lately, of every platform. */ launched?: Launched[]; /** Who tuned this platform's wait conditions with ship_wait since platform_go last wrote them, and when (ms). Without it stops are written as asked. */ tuned?: (platform: string) => Tuned | undefined; /** Write the stops over conditions that were tuned. */ replaceSchedule?: boolean };
export type Tuned = { by: string; at: number };
/** One rocket: the game tick of its launch, the platform and the planet it stood over, and what it carried. */
export type Launched = { tick: number; platform: string; over: string; items: Record<string, number> };
/** So long a launch is looked for in the hub. */
export const LAUNCHED_TICKS = 20 * 3600;
/** What a ship uses up by itself (ammunition, fuel, repair packs): fewer of these aboard says nothing about a loss. */
const USED_UP = /(-magazine|-ammo|-fuel-cell)$|^(rocket|explosive-rocket|atomic-bomb|coal|solid-fuel|rocket-fuel|nuclear-fuel|repair-pack)$/;
/** The kinds sent to this platform over the planet where it is, not long ago, of which the hub holds less than was sent: "1000 of 2000 plastic-bar".
 *  plates: the ship makes magazines from iron-plate, so it uses that up too. */
export function notAboard(launched: Launched[], platform: string, at: string, tick: number, stock: Record<string, number>, plates = false): string[] {
  const sent: Record<string, number> = {};
  for (const l of launched) {
    if (l.platform !== platform || l.over !== at || l.tick > tick || tick - l.tick > LAUNCHED_TICKS) continue; // a later tick: another game
    for (const [n, k] of Object.entries(l.items)) sent[n] = (sent[n] ?? 0) + k;
  }
  return Object.entries(sent).filter(([n, k]) => !USED_UP.test(n) && n !== FOUNDATION && !(plates && n === PLATE) && (stock[n] ?? 0) < k).map(([n, k]) => `${stock[n] ?? 0} of ${k} ${n}`);
}
export type GoResult = ViewResult & {
  line?: string; state?: string; at?: string; speed_km_s?: number; km_to_go?: number; plan?: string; stops?: Shown[]; started?: boolean; /** Set when tuned wait conditions were written over (the tool drops the mark of them). */ schedule_written?: boolean; /** Set when replace_schedule took stops or tuned waits from the plan: the new stops and what went (the tool posts it). */ replaced?: { stops: string[]; lost: string[] }; /** Set when the launched cargo was looked for in the hub in this call. */ cargo_checked?: boolean;
  fuel?: number; oxidizer?: number; thrusters?: Ready['thrusters']; turrets?: Ready['turrets']; hub_magazines?: number; /** With start true: what the hub holds, without the ship's critical spares. */ hub_cargo?: Record<string, number>; /** What the hub must hold to leave where it is, as used in this call. */ min_magazines?: number;
  /** The ready layout this ship is, when it is one. */ layout?: string;
  damaged?: string[]; /** What is missing or broken; line, note and reason say whether it holds the platform. */ not_ready?: string[]; note?: string;
  /** What endangers the ship: a full hub, a vital part badly damaged; each with the way out. */ warning?: string;
  /** The ship's whole state, a line a group: in a look and in a refusal. */ ledger?: string[];
  /** With too few magazines in the hub: the better cargo, for a ship that turns iron-plate into them. */ advice?: string;
};

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const counts = (v: unknown): Record<string, number> => (Array.isArray(v) || !v ? {} : v as Record<string, number>);

/** The panel beside the remote view of a platform: state, place, way done, speed and mass. Answered only while the view shows an own platform. */
const FLIGHT = `local P = game.get_player(A.player)
local q = P.surface.platform
if not q or q.force ~= P.force then return '{}' end
local state = '' for k, v in pairs(defines.space_platform_state) do if v == q.state then state = k end end
local c, l = q.space_connection, q.space_location
return helpers.table_to_json{state = state, paused = q.paused, at = l and l.name or nil, from = c and c.from.name or nil, to = c and c.to.name or nil,
  km = c and q.distance * c.length or nil, length = c and c.length or nil, speed = q.speed * 60, tons = q.weight / 1000000}`;
export async function readFlight(h: Eyes): Promise<Flight | null> {
  const r = await query(h.bridge, FLIGHT, { player: h.name });
  return r.state ? { ...r, at: r.at ?? null } : null;
}

/** The plan in the open hub window. */
const PLAN = `local P = game.get_player(A.player)
local h = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not h or not h.valid or h.type ~= 'space-platform-hub' or h.force ~= P.force then return '{}' end
local q = h.surface.platform
local z, stops = q.get_schedule(), {}
for i, r in ipairs(z.get_records() or {}) do
  local s = {planet = r.station or '', conditions = {}}
  for k, c in ipairs(r.wait_conditions or {}) do
    local d = c.condition
    s.conditions[k] = {type = c.type, mode = c.compare_type, ticks = c.ticks, item = d and d.first_signal and d.first_signal.name or nil, kind = d and d.first_signal and d.first_signal.type or nil, sign = d and d.comparator or nil, count = d and d.constant or nil}
  end
  stops[i] = s
end
return helpers.table_to_json{name = q.name, current = z.current, automatic = not q.paused, stops = stops, interrupts = z.interrupt_count}`;
export type Condition = { type: string; mode?: string; ticks?: number; item?: string; /** 'fluid'; an item has none. */ kind?: string; sign?: string; count?: number };
/** What two conditions on the wired tanks ask of each fluid, when they are such a pair. */
const tankLevel = (c: Condition[]): number | undefined =>
  (c.length === 2 && c[0].count === c[1].count && c.every((x) => x.type === 'circuit' && x.kind === 'fluid' && x.sign === '≥' && x.mode !== 'or') && [FUEL, OXIDIZER].every((n) => c.some((x) => x.item === n)) ? c[0].count : undefined);
/** A condition a stopped call has added and not filled in: the game never sees it hold, so the ship would wait for ever. */
const openEnd = (c: Condition): boolean => (c.type === 'item_count' || c.type === 'circuit') && (!c.item || (c.sign === '<' && !c.count));
/** The same in the words of asStop. */
const unfinished = (other: string): boolean => /^(or )?(item count|circuit)( \S+ < 0)?$/.test(other);
/** A stop's conditions as this routine sets them; any other goes into other. */
export function asStop(planet: string, conditions: Condition[]): Shown {
  // The latest time with its magazines and fluids, the same for magazines that run out, and all the facts: three groups, the second only where the guns use more than is made.
  const ors = conditions.flatMap((c, i) => (i > 0 && c.mode === 'or' ? [i] : [])), [t, m] = conditions, size = ors[0], facts = ors.at(-1);
  const least = size === 4 ? tankLevel(conditions.slice(2, 4)) : undefined, isMag = (c: Condition, sign: string): boolean => c.type === 'item_count' && c.item === MAGAZINES[0] && c.sign === sign;
  if ((size === 2 || least) && (ors.length === 1 || (ors.length === 2 && facts === 2 * size)) && t.type === 'time' && isMag(m, '≥')) {
    const s = asStop(planet, conditions.slice(facts).map((c, i) => (i ? c : { ...c, mode: 'and' }))), run = ors.length === 2 ? conditions.slice(size, facts) : null;
    const sinks = run && isMag(run[0], '≤') && isMag(run[1], '≥') && run[1].count === m.count && tankLevel(run.slice(2)) === least ? run[0].count : undefined;
    if ((s.fluid || !s.other) && magazinesOf(s) === m.count && (!run || sinks)) return { ...s, bound: (t.ticks ?? 0) / 60, ...(least ? { least } : {}), ...(sinks ? { sinks } : {}) };
  }
  // Over a planet without supply: the time, or few magazines, or the cargo.
  if (t?.type === 'time' && t.ticks && m && size === 1 && isMag(m, '≤') && m.count === NO_SUPPLY_MAGAZINES && (conditions.length === 2 || (ors.length === 2 && facts === 2))) {
    const s = asStop(planet, conditions.slice(2).map((c, i) => (i ? c : { ...c, mode: 'and' })));
    if (s.wait_seconds === undefined && !s.fluid && !magazinesOf(s) && (s.other ?? []).every(unfinished)) return { ...s, ends: t.ticks / 60 };
  }
  const s: Shown = { planet }, other: string[] = [], tanks = conditions.filter((c) => c.type === 'circuit' && c.kind === 'fluid' && c.sign === '≥' && c.mode !== 'or'), level = tankLevel(tanks);
  if (level) s.fluid = level;
  for (const [i, c] of conditions.entries()) {
    const and = i === 0 || c.mode !== 'or';
    if (and && c.type === 'time' && s.wait_seconds === undefined) s.wait_seconds = (c.ticks ?? 0) / 60;
    else if (and && c.type === 'all_requests_satisfied') s.requests = true;
    else if (and && c.type === 'item_count' && c.sign === '≥' && c.item && c.count !== undefined && !s.item) { s.item = c.item; s.count = c.count; }
    else if (and && c.type === 'item_count' && c.sign === '≥' && c.item === MAGAZINES[0] && s.magazines === undefined) s.magazines = c.count;
    else if (and && c.type === 'item_count' && c.sign === '≥' && c.item && c.count !== undefined && s.item === MAGAZINES[0] && s.magazines === undefined) Object.assign(s, { magazines: s.count, item: c.item, count: c.count }); // magazines first
    else if (and && s.fluid && tanks.includes(c)) continue;
    else if (and && c.type === 'item_count' && (c.sign === '≥' || c.sign === '=') && c.item && c.count !== undefined) (s.counts ??= []).push({ item: c.item, sign: c.sign, count: c.count });
    else other.push(`${and ? '' : 'or '}${c.type.replaceAll('_', ' ')}${c.item ? ` ${c.item} ${c.sign} ${c.count}` : c.ticks ? ` ${c.ticks / 60} s` : ''}`);
  }
  return other.length ? { ...s, other } : s;
}
type Raw = { name?: string; current: number; automatic: boolean; interrupts: number; stops: { planet: string; conditions: Condition[] }[] };
/** The plan with every condition as the window lists it, also one that is not filled in yet. */
export async function readStops(h: Eyes): Promise<Raw | null> {
  const r = await query(h.bridge, PLAN, { player: h.name });
  if (r.automatic === undefined) return null;
  return { name: r.name, current: r.current, automatic: r.automatic, interrupts: r.interrupts ?? 0, stops: list<{ planet: string; conditions: unknown }>(r.stops).map((s) => ({ planet: s.planet, conditions: list(s.conditions) })) };
}
export async function readPlan(h: Eyes): Promise<Schedule | null> {
  const r = await readStops(h);
  return r && { ...r, stops: r.stops.map((s) => asStop(s.planet, s.conditions)) };
}

/** The places the list under 'Add station' names, in its order. */
const PLACES = `local P = game.get_player(A.player)
local l = {}
for n, p in pairs(prototypes.space_location) do if not p.hidden and P.force.is_space_location_unlocked(n) then l[#l+1] = {n = n, o = p.order} end end
table.sort(l, function(a, b) if a.o ~= b.o then return a.o < b.o end return a.n < b.n end)
local o = {} for i, x in ipairs(l) do o[i] = x.n end
return #o > 0 and helpers.table_to_json(o) or '[]'`;
export const readPlaces = async (h: Eyes): Promise<string[]> => list(await query(h.bridge, PLACES, { player: h.name }));

/** What of the platform on screen matters for a flight: where its thrusters, tanks and turrets stand, what shows a health bar or cracks, and what is only a ghost. */
const PARTS = `local P = game.get_player(A.player)
local q = P.surface.platform
if not q or q.force ~= P.force then return '{}' end
local parts, damaged, ghosts, floor = {}, {}, {}, 0
for _, e in ipairs(P.surface.find_entities_filtered{force = P.force}) do
  if e.type == 'thruster' or e.type == 'storage-tank' or e.type == 'ammo-turret' or e.type == 'reactor' then parts[#parts+1] = {name = e.name, x = e.position.x, y = e.position.y} end
  if e.type == 'entity-ghost' then ghosts[e.ghost_name] = (ghosts[e.ghost_name] or 0) + 1 elseif e.type == 'tile-ghost' then floor = floor + 1 end
  if e.health and e.type ~= 'character' and e.health < e.max_health then damaged[#damaged+1] = {name = e.name, x = e.position.x, y = e.position.y, health = e.health / e.max_health} end
end
return helpers.table_to_json{parts = parts, damaged = damaged, tiles = #q.damaged_tiles, ghosts = ghosts, floor = floor}`;
export async function readParts(h: Eyes): Promise<Parts> {
  const r = await query(h.bridge, PARTS, { player: h.name });
  return { parts: list(r.parts), damaged: list(r.damaged), tiles: r.tiles ?? 0, ghosts: counts(r.ghosts), floor: r.floor ?? 0 };
}

/** The panel of the thruster, tank or turret under the cursor: its fluids and its ammunition. */
const HOVER = `local P = game.get_player(A.player)
local e = P.selected
if not e or e.force ~= P.force or not (e.type == 'thruster' or e.type == 'storage-tank' or e.type == 'ammo-turret' or e.type == 'reactor') then return '{}' end
local fluids, ammo = {}, {}
if e.type == 'reactor' then
  local function held(iv) local o = {} for _, c in ipairs(iv and iv.get_contents() or {}) do o[c.name] = (o[c.name] or 0) + c.count end return o end
  return helpers.table_to_json{name = e.name, x = e.position.x, y = e.position.y, fluids = fluids, ammo = ammo, temperature = e.temperature, fuel = held(e.get_fuel_inventory()), burnt = held(e.get_burnt_result_inventory())}
end
if e.type == 'ammo-turret' then
  for _, c in ipairs(e.get_inventory(defines.inventory.turret_ammo).get_contents()) do ammo[c.name] = (ammo[c.name] or 0) + c.count end
else
  for i = 1, e.fluids_count do local f = e.get_fluid(i) if f then fluids[f.name] = (fluids[f.name] or 0) + f.amount end end
end
return helpers.table_to_json{name = e.name, x = e.position.x, y = e.position.y, fluids = fluids, ammo = ammo}`;
export async function readHover(h: Eyes): Promise<Hover | null> {
  const r = await query(h.bridge, HOVER, { player: h.name });
  return r.name ? { ...r, fluids: counts(r.fluids), ammo: counts(r.ammo), ...(r.temperature === undefined ? {} : { fuel: counts(r.fuel), burnt: counts(r.burnt) }) } : null;
}

/** What the player sees of the wires on the platform: for each tank whether it hangs on a wire with the hub, or one reaches; whether the hub gives the signals to the plan. */
const WIRES = `local P = game.get_player(A.player)
local q = P.surface.platform
if not q or q.force ~= P.force or not q.hub then return '{}' end
local hub, ids, tanks = q.hub, {defines.wire_connector_id.circuit_red, defines.wire_connector_id.circuit_green}, {}
local function net(e, id) local n = e.get_circuit_network(id) return n and n.network_id or nil end
for _, e in ipairs(P.surface.find_entities_filtered{force = P.force, type = 'storage-tank'}) do
  local wired = false
  for _, id in ipairs(ids) do local n = net(hub, id) if n and net(e, id) == n then wired = true end end
  tanks[#tanks+1] = {x = e.position.x, y = e.position.y, wired = wired, reach = hub.can_wires_reach(e)}
end
local b, t = hub.get_control_behavior(), P.force.technologies['circuit-network']
return helpers.table_to_json{known = t ~= nil and t.researched, sends = b == nil or b.send_to_platform, tanks = tanks}`;
export type Wires = { known: boolean; sends: boolean; tanks: { x: number; y: number; wired: boolean; reach: boolean }[] };
export async function readWires(h: Eyes): Promise<Wires | null> {
  const r = await query(h.bridge, WIRES, { player: h.name });
  return r.known === undefined ? null : { known: r.known, sends: r.sends, tanks: list(r.tanks) };
}
/** Whether every tank hangs on the hub's wire, or can. */
export const wirable = (w: Wires | null): boolean => !!w && w.sends && w.tanks.length > 0 && w.tanks.every((t) => t.wired || (w.known && t.reach));
/** The hand while it draws a wire, and what the cursor is on. */
const HAND = `local P = game.get_player(A.player)
local c, e = P.cursor_stack, P.selected
return helpers.table_to_json{hand = c and c.valid_for_read and c.name or '', name = e and e.name or '', x = e and e.position.x or 0, y = e and e.position.y or 0, alt = P.game_view_settings.show_entity_info}`;
type Hand = { hand: string; name: string; x: number; y: number; alt: boolean };
export const readHand = (h: Eyes): Promise<Hand> => query(h.bridge, HAND, { player: h.name });

/** The requests in the open hub window. */
const ASKED = SLOTS_LUA + `local P = game.get_player(A.player)
local h = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not h or not h.valid or h.type ~= 'space-platform-hub' or h.force ~= P.force then return '[]' end
local o = {}
for _, s in ipairs(h.get_logistic_sections().sections) do if s.is_manual and s.active then for _, x in ipairs(slots(s)) do o[#o+1] = x end end end
return #o > 0 and helpers.table_to_json(o) or '[]'`;
export const readAsked = async (h: Eyes): Promise<Slot[]> => list(await query(h.bridge, ASKED, { player: h.name }));
/** The loads a stop over Nauvis can wait for: what the hub requests from there. Not iron-plate, which the magazine machine eats as it comes, nor magazines, for which the stop waits anyway. */
const fromHome = (asked: Slot[]): Slot[] => asked.filter((x) => x.min > 0 && (!x.from || x.from === HOME) && x.name !== PLATE && !MAGAZINES.includes(x.name));
export const loadsOf = (asked: Slot[]): { item: string; count: number }[] => fromHome(asked).filter((x) => x.plain).slice(0, LOADS).map((x) => ({ item: x.name, count: x.min }));
/** The others: more than one stop can name, or of a quality. */
export const unawaited = (asked: Slot[]): string[] => { const some = fromHome(asked).filter((x) => x.plain).slice(0, LOADS); return fromHome(asked).filter((x) => !some.includes(x)).map((x) => x.name); };

const sum = (c: Record<string, number>, names: string[]): number => names.reduce((n, k) => n + (c[k] ?? 0), 0);
const at = (p: Pos): string => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;

/** What keeps the platform over any planet: it could not fly, or would break. */
function faults(r: Ready): string[] {
  const out: string[] = [];
  if (!r.thrusters.length) out.push('no thruster');
  for (const t of r.thrusters) {
    const lacks = [...(t.fuel < 1 ? [FUEL] : []), ...(t.oxidizer < 1 ? [OXIDIZER] : [])];
    if (lacks.length) out.push(`the thruster at ${at(t)} has no ${lacks.join(' and no ')}`);
  }
  if (!r.turrets.length) out.push('no gun-turret: asteroids would break the platform');
  return out;
}
/** What is only a ghost, by name: only over Nauvis does this keep it, elsewhere the hub may lack the part and no silo may stand below to bring it. */
function unbuilt(r: Ready): string[] {
  const kinds = Object.entries(r.ghosts ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)), rest = kinds.slice(GHOST_KINDS).reduce((n, [, c]) => n + c, 0);
  const what = [...kinds.slice(0, GHOST_KINDS).map(([name, n]) => `${n} ${name}`), ...(rest ? [`${rest} other parts`] : []), ...(r.floor ? [`${r.floor} foundation tiles`] : [])];
  return what.length ? [`still ghosts: ${what.join(', ')} (platform_build finishes them when the hub has the parts)`] : [];
}
/** A planet other than Nauvis where this ship was measured: it makes fuel there, and what it must have for the way home is known. */
const measured = (at: string | null, need: Need): boolean => at !== null && at !== HOME && !!need.per_minute[at];
/** A planet where nothing can be sent up to this ship: no lack on board holds it there, waiting only makes it worse. */
const noSupply = (at: string | null | undefined, need: Need): boolean => !!at && !!need.no_supply?.[at];
const hubNeed = (at: string | null, need: Need): number => (noSupply(at, need) ? 0 : measured(at, need) ? Math.min(BACK_MAGAZINES, need.magazines) : need.magazines);
/** What the hub must hold to leave now: never under the number the call asked for, while hubNeed is what a stop of the plan waits for. */
const leaveNeed = (at: string | null, need: Need): number => noSupply(at, need) ? 0 : Math.max(need.asked ?? 0, hubNeed(at, need));
const hubShort = (r: Ready, at: string | null, need: Need): string[] => (r.hub_magazines < leaveNeed(at, need) ? [`the hub has ${r.hub_magazines} magazines, ${leaveNeed(at, need)} are needed`] : []);
/** Too few magazines: this keeps it over Nauvis and where the ship was measured (Vulcanus), over any other planet it is only said, unless the call named a number. */
function shortage(r: Ready, place: string | null, need: Need): string[] {
  const out: string[] = [];
  for (const t of r.turrets) if (t.magazines < TURRET_MAGAZINES) out.push(`the gun-turret at ${at(t)} has ${t.magazines} magazines, ${TURRET_MAGAZINES} are needed`);
  return [...out, ...hubShort(r, place, need)];
}
/** Of each fluid, what must be on board at this place: elsewhere only for a ship that was seen to make its own there, any other could be locked in. */
const fluidNeed = (at: string | null, need: Need): number => (at === HOME ? need.fluid : measured(at, need) ? BACK_LEAST : 0);
function lowTanks(r: Ready, at: string | null, need: Need): string[] {
  const n = fluidNeed(at, need);
  return r.fuel >= n && r.oxidizer >= n ? [] : [`${r.fuel} ${FUEL} and ${r.oxidizer} ${OXIDIZER} are on board, ${n} of each are needed`];
}
/** Away from Nauvis with parts that are only ghosts: what makes its fluids may be among them, so no time can be named. */
const wrecked = (r: Ready, at: string | null): boolean => at !== null && at !== HOME && unbuilt(r).length > 0;
/** What the ship lacks and makes by itself where it stands, and about how long that takes at the measured rate, or ''. */
export function madeIn(r: Ready, at: string | null, need: Need): string {
  const rate = at === null ? undefined : need.per_minute[at], n = fluidNeed(at, need);
  if (!rate || wrecked(r, at)) return '';
  const fluids = [[n - r.fuel, FUEL], [n - r.oxidizer, OXIDIZER]] as const, magazines = at === HOME && !r.jammed ? need.magazines - r.hub_magazines : 0;
  const missing = [...fluids, [magazines, 'magazines'] as const].filter(([k]) => k > 0).map(([k, what]) => `${k} ${what}`);
  if (!missing.length) return '';
  const fill = Math.max(0, ...fluids.map(([k]) => Math.ceil(k / rate.fluid))), make = at === HOME && rate.magazines ? Math.ceil(magazines / rate.magazines) : 0;
  const sooner = make > fill ? ` (${fill ? `about ${fill}` : 'at once'} when launch_rocket brings the magazines)` : '';
  return `wait about ${Math.max(fill, make)} minutes${sooner}: ${need.known ? 'at its measured rate' : 'if it works like our measured ship'} it makes the missing ${missing.join(', ')} by itself${at === HOME ? '' : meanwhile(r, at!, need, fill)}`;
}
/** What to do during a wait over Vulcanus: the guns shoot more than the ship makes, and it is lost some time after the last magazine. */
function meanwhile(r: Ready, at: string, need: Need, minutes: number): string {
  const shot = -(need.per_minute[at].magazines ?? 0), bring = leaveNeed(at, need) + shot * minutes - r.hub_magazines;
  return `. Its guns use about ${shot} magazines a minute more than it makes${bring > 0 ? `: bring ${bring} with launch_rocket from a silo on ${at}` : ''}`;
}
/** How long a stop over Nauvis fills empty tanks for the next trip, at the measured rate. */
export const refillSeconds = (need: Need): number => Math.ceil(need.fluid / need.per_minute[HOME].fluid) * 60;
/** A stop that waits by facts ends after so long all the same, once the magazines are there, for a request or a full landing pad may hold it for ever: a full refill of this ship and a fifth. */
export const boundSeconds = (need: Need): number => refillSeconds(need) + Math.ceil(refillSeconds(need) / 5);
/** All that is missing or broken. Damaged foundation is named, it holds nothing back. */
export const notReady = (r: Ready, at: string | null = HOME, need = needOf(null)): string[] =>
  [...faults(r), ...unbuilt(r), ...shortage(r, at, need), ...shortAmmo(r, need, true), ...lowTanks(r, at, need), ...(r.tiles ? [`${r.tiles} foundation tiles are damaged`] : [])];
/** The gates beside magazines and fluids that are short. gunsSaid: shortage() names the gun turrets already. */
const shortAmmo = (r: Ready, need: Need, gunsSaid: boolean): string[] =>
  ammoGates({ ...r, weapons: r.weapons?.filter((t) => !gunsSaid || t.name !== TURRET) }, { rockets: need.rockets, railgun: need.railgun }).flatMap((g) => (g.short ? [g.short] : []));
const JAMMED = 'the hub is full and the guns are nearly empty', ROOM = 'free slots in the hub with orbital_drop';
/** The part of it that keeps the platform from departing. at: the planet it is over; under way (null) nothing does, paused it would drift on among the asteroids. */
export const holds = (r: Ready, at: string | null, need = needOf(null)): string[] =>
  (at === null || (noSupply(at, need) && r.thrusters.length) ? [] : [...faults(r), ...(at === HOME ? unbuilt(r) : []), ...(at === HOME || measured(at, need) ? shortage(r, at, need) : need.asked !== undefined ? hubShort(r, at, need) : []), ...shortAmmo(r, need, at === HOME || measured(at, need)), ...lowTanks(r, at, need), ...(r.jammed && r.turrets.some((t) => t.magazines < GUN_DRY) ? [JAMMED] : [])].filter((x, _, all) => x !== NO_SLOT || !all.includes(JAMMED)));

/** Away from Nauvis: what is on board when it is less than the way back needs, or ''. at: the planet it leaves, null under way. start false keeps an automatic platform here, or, once it has left, over the next planet; '': it is paused already. */
export function lowFuel(fuel: number, oxidizer: number, at: string | null, hold: 'here' | 'next' | ''): string {
  const leg = LEG_FLUID.back;
  if (at === HOME || (fuel >= leg && oxidizer >= leg)) return ''; // over Nauvis lowTanks holds it
  return `low fuel: ${fuel} ${FUEL} and ${oxidizer} ${OXIDIZER} in tanks and thrusters, the measured ship used about ${leg} of each on the way back to ${HOME}; with less it is slower. Under ${BACK_LEAST} fill the tanks first${hold === 'here' ? ': the same stops with start false hold it here' : hold ? ': over the next planet the same stops with start false hold it' : ''}`;
}

/** The critical spares the hub has none of, in words, or ''. at: the planet it leaves; under way (null) nothing can be done about it. */
export function lowSpares(hub: Record<string, number>, at: string | null, silo = true): string {
  if (at === null) return '';
  const none = CRITICAL_SPARES.filter((n) => !hub[n]);
  return none.length ? `no spare ${none.join(', ')} in the hub: when asteroids break one under way, the hub cannot rebuild it and the ship may be stranded${at === HOME ? '; launch_rocket brings them up before it departs' : !silo ? `; launch_rocket brings them up over ${HOME}` : `; launch_rocket brings them up from a silo on ${at}, or over ${HOME}`}` : '';
}
/** The planets of a new plan that would be a first flight into the unknown: not proven for this ship, and it does not stand there. Under way (at null) the planets of the plan it has are let through: they were allowed when it left. Of a ship that is no ready layout: what no layout is proven for, or one without supply there. */
export function firstFlights(stops: Stop[], ship: Layout | null, plan: Shown[], at: string | null): string[] {
  const proven = ship?.proven ?? layoutNames().flatMap((n) => { const l = readLayout(n) as Layout; return (l.proven ?? []).filter((p) => !l.no_supply?.[p]); });
  return [...new Set(stops.map((s) => s.planet))].filter((p) => p !== at && !proven.includes(p) && !(at === null && plan.some((s) => s.planet === p)));
}

/** The stops of a call as they will be set, or what is wrong with them. places: the known planets. */
export function checkStops(given: Stop[], places: string[]): { stops: Stop[] } | { fault: string } {
  if (given.length > MAX_STOPS) return { fault: `at most ${MAX_STOPS} stops` };
  const stops: Stop[] = [];
  for (const [i, s] of given.entries()) {
    const planet = s.planet.trim().toLowerCase().replaceAll(' ', '-'), n = `stop ${i + 1}`;
    if (!places.includes(planet)) return { fault: `${n}: ${planet || 'no planet named'} is not a place you can fly to; known: ${places.join(', ')}` };
    if (planet === stops.at(-1)?.planet) return { fault: `${n} is ${planet} again: join the two` };
    if (s.wait_seconds !== undefined && !(Number.isInteger(s.wait_seconds) && s.wait_seconds >= 1 && s.wait_seconds <= MAX_WAIT)) return { fault: `${n}: wait_seconds is a whole number from 1 to ${MAX_WAIT}` };
    if (s.item ? !(Number.isInteger(s.count) && s.count! >= 1 && s.count! <= MAX_COUNT) : s.count !== undefined) return { fault: `${n}: item and count go together, count is 1 to ${MAX_COUNT}` };
    const none = s.wait_seconds === undefined && !s.item && !s.requests;
    stops.push({ planet, ...(s.wait_seconds !== undefined ? { wait_seconds: s.wait_seconds } : none && given.length > 1 ? { wait_seconds: DEFAULT_WAIT } : {}),
      ...(s.item ? { item: s.item, count: s.count } : {}), ...(s.requests ? { requests: true } : {}) });
  }
  return { stops };
}
/** The clock of a wait starts only with the plan: so the stop where the ship stands, checked, goes to the end, unless it waits for cargo. */
export function inTurn(stops: Stop[], place: string | null): Stop[] {
  const [first, ...rest] = stops;
  return rest.length && first.planet === place && rest.at(-1)!.planet !== place && !first.requests && (!first.item || first.item === MAGAZINES[0]) ? [...rest, first] : stops;
}
/** The least a stop by facts lasts: what the landing pad asks for goes down in waves of three pods, some 22 s each, so the whole hub is down by then (measured). The tanks fill for longer. */
const UNLOAD_SECONDS = 120;
/** So long after a stop began, a plan that replaces it says what cargo it still waited for. */
const REPLACED_TICKS = 20 * 3600;
/** The stop over Nauvis of a ship with wired tanks: it leaves when magazines and fluids are enough for the round trip, the cargo of the other stops is unloaded and
 *  what the hub requests from Nauvis is on board. A time in the call is only the latest. */
function byFacts(s: Stop, asked: Stop[], need: Need): Stop {
  const mag = MAGAZINES[0], magazines = Math.max(hubNeed(HOME, need), stayMagazines(asked, need), s.item === mag ? s.count! : 0);
  const cargo = [...new Set(asked.flatMap((x) => (x.planet !== HOME && x.item && !MAGAZINES.includes(x.item) ? [x.item] : [])))];
  const own = s.item && s.item !== mag ? [{ item: s.item, count: s.count! }] : [], load = [...own, ...(need.load ?? []).filter((x) => x.item !== s.item && !cargo.includes(x.item))];
  const counts: Count[] = [...cargo.filter((item) => item !== s.item).map((item): Count => ({ item, sign: '=', count: 0 })), ...load.slice(1).map((x): Count => ({ ...x, sign: '≥' }))];
  return { planet: s.planet, ...(load.length ? { ...load[0], magazines } : { item: mag, count: magazines }), ...(s.requests ? { requests: true } : {}), fluid: need.fluid, wait_seconds: UNLOAD_SECONDS,
    ...(counts.length ? { counts } : {}), bound: Math.max(boundSeconds(need), s.wait_seconds ?? 0), least: outLeast(need) };
}
/** What the guns over a stop use a minute more than the ship makes there, where a stop for cargo is measured; else 0. */
const cargoShot = (s: Stop, need: Need): number => (measured(s.planet, need) && forCargo(s) ? Math.max(0, -(need.per_minute[s.planet].magazines ?? 0)) : 0);
/** What the hub must hold to leave Nauvis for cargo, so that the ship can stay STAY_MINUTES where it loads; 0: no such stop. Never more than the 900 that are known to fit the hub. */
export const stayMagazines = (stops: Stop[], need: Need): number => Math.max(0, ...stops.filter((s) => cargoShot(s, need)).map((s) =>
  Math.min(HUB_MAGAZINES, OUT_MAGAZINES + hubNeed(s.planet, need) + SINK + STAY_MINUTES * cargoShot(s, need))));
/** Said of a plan that leaves Nauvis with too few magazines to stay for its cargo, or with a number raised for that; else ''. */
export function stayNote(plan: Shown[], need: Need): string {
  const want = stayMagazines(plan, need), home = plan.find((s) => s.planet === HOME), has = home ? magazinesOf(home) : 0;
  if (!want || !has || (has >= want && want <= need.magazines)) return '';
  const cargo = plan.find((s) => cargoShot(s, need))!, shot = cargoShot(cargo, need), back = hubNeed(cargo.planet, need), mag = MAGAZINES[0];
  const why = `up to ${OUT_MAGAZINES} for the way out, ${back} for the way home, ${SINK} spare and ${STAY_MINUTES * shot} for ${STAY_MINUTES} minutes of its guns over ${cargo.planet}`;
  if (has >= want) return `for cargo it leaves ${HOME} only with ${has} ${mag} (at least ${want}: ${why})`;
  const arrive = has - OUT_MAGAZINES, minutes = Math.floor((arrive - (cargo.sinks ?? back + SINK)) / shot);
  return `this plan lets it leave ${HOME} with ${has} ${mag}: it arrives over ${cargo.planet} with about ${arrive} and ${minutes > 0 ? `stays only about ${minutes} minutes` : 'turns round at once on arrival, without cargo that is not up yet'}. It needs ${want}: ${why}. The same stops with start true set that`;
}
const outLeast = (need: Need): number => need.least ?? Math.min(OUT_LEAST, need.fluid);
/** The least a way out of a stop over this planet must hold, as safeStops sets it for the leg that follows; 0: the plan waits for none there.
 *  plan: all stops of the plan. fluid counts only where the plan sees the tanks. */
export function waitFloor(planet: string, plan: Stop[], need: Need): { magazines: number; fluid: number } {
  if (plan.length < 2 || noSupply(planet, need) || (planet !== HOME && !measured(planet, need))) return { magazines: 0, fluid: 0 };
  return planet === HOME ? { magazines: Math.max(hubNeed(HOME, need), stayMagazines(plan, need)), fluid: outLeast(need) } : { magazines: hubNeed(planet, need), fluid: BACK_LEAST };
}
/** Whether a stop waits for goods that somebody must bring. */
const forCargo = (s: Stop): boolean => !!s.requests || (!!s.item && s.item !== MAGAZINES[0]);
/** The same round with Nauvis first: over it a ship with wired tanks starts with that stop, whose facts let it go at once when all is there. */
const homeFirst = (stops: Stop[]): Stop[] => { const i = stops.findIndex((s) => s.planet === HOME); return i > 0 ? [...stops.slice(i), ...stops.slice(0, i)] : stops; };
/** The stop over a planet without supply: no number of magazines or fluid is waited for, and cargo only up to the latest time. */
function shortStop(s: Stop): Stop {
  const cargo = !!s.item && !MAGAZINES.includes(s.item), out = { planet: s.planet, ...(cargo ? { item: s.item, count: s.count } : {}), ...(s.requests ? { requests: true } : {}) };
  return { ...out, ends: forCargo(out) ? NO_SUPPLY_SECONDS : Math.min(s.wait_seconds ?? NO_SUPPLY_SECONDS, NO_SUPPLY_SECONDS) };
}
/** Whether a stop there ends by itself in time. */
const endsSoon = (s: Shown | undefined): boolean => s?.ends !== undefined && s.ends <= NO_SUPPLY_SECONDS;
/** The stops of a round trip as they are set, so that the later trips are safe with nobody looking. Over Nauvis each waits for the magazines and long enough to fill
 *  the tanks, which no condition of the game sees without a wire; where the ship was measured, for the magazines of the way home. here: it stands over Nauvis. */
export function safeStops(asked: Stop[], need: Need, here: boolean): Stop[] {
  if (asked.length < 2) return asked;
  const mag = MAGAZINES[0];
  return inTurn(asked, here && !need.wired ? HOME : null).map((s) => {
    if (noSupply(s.planet, need)) return shortStop(s);
    if (s.planet !== HOME && !measured(s.planet, need)) return s;
    const least = s.planet === HOME ? Math.max(hubNeed(HOME, need), stayMagazines(asked, need)) : hubNeed(s.planet, need);
    if (s.planet === HOME && need.wired) return byFacts(s, asked, need);
    const { wait_seconds, ...rest } = s, away = s.planet !== HOME, tanks = away && need.wired;
    // Where the ship was measured the cargo has a latest time, at least CARGO_WAIT, and with wired tanks the fuel for the way home counts whatever else is there.
    const out: Stop = !away ? { ...s, wait_seconds: Math.max(wait_seconds ?? 0, refillSeconds(need)) } : forCargo(s) ? { ...rest, bound: Math.max(CARGO_WAIT, wait_seconds ?? 0), ...(tanks ? { least: BACK_LEAST } : {}), ...(least ? { sinks: least + SINK } : {}) } : s;
    return { ...out, ...(tanks ? { fluid: BACK_LEAST } : {}),
      ...(!least ? {} : !s.item || s.item === mag ? { item: mag, count: Math.max(s.count ?? 0, least) } : { magazines: least }) };
  });
}
/** Adds "the hub holds at least count of item" to a stop, or raises the number it has. Not beside a wait until none of it is left. */
function atLeast(out: Shown, item: string, count: number): void {
  const mag = MAGAZINES[0], more = out.counts?.findIndex((c) => c.item === item) ?? -1;
  if (item === mag && out.magazines !== undefined) out.magazines = Math.max(out.magazines, count);
  else if (out.item === item) out.count = Math.max(out.count!, count);
  else if (more >= 0) { if (out.counts![more].sign === '≥') out.counts = out.counts!.with(more, { item, sign: '≥', count: Math.max(out.counts![more].count, count) }); }
  else if (!out.item) Object.assign(out, { item, count });
  else if (item === mag) out.magazines = count;
  else if (out.item === mag && out.magazines === undefined) Object.assign(out, { magazines: out.count, item, count });
  else out.counts = [...(out.counts ?? []), { item, sign: '≥', count }];
}
/** The stop p of the plan in force with what a call wants (a, as safeStops sets it) added: nothing it waits for is dropped or lowered. */
export function stricter(p: Shown, a: Stop): Shown {
  if (a.ends !== undefined) {
    const out: Shown = { planet: p.planet, ...(p.item && p.item !== MAGAZINES[0] ? { item: p.item, count: p.count } : {}), ...(p.requests || a.requests ? { requests: true } : {}), ...(p.counts ? { counts: p.counts } : {}), ...(p.other ? { other: p.other } : {}) };
    if (a.item) atLeast(out, a.item, a.count!);
    return { ...out, ends: Math.min(NO_SUPPLY_SECONDS, Math.max(a.ends, p.ends ?? p.bound ?? p.wait_seconds ?? 0)) };
  }
  const out: Shown = { ...p }, facts = p.bound !== undefined;
  // The clock of a ship whose tanks are not wired is only the latest for one that waits by facts.
  if (facts || a.bound !== undefined) out.bound = Math.max(p.bound ?? p.wait_seconds ?? 0, a.bound ?? a.wait_seconds ?? 0);
  else if (a.wait_seconds !== undefined) out.wait_seconds = Math.max(p.wait_seconds ?? 0, a.wait_seconds);
  if (facts && a.bound !== undefined && a.wait_seconds !== undefined) out.wait_seconds = Math.max(p.wait_seconds ?? 0, a.wait_seconds);
  if (a.fluid !== undefined && (facts || p.planet !== HOME)) out.fluid = Math.max(p.fluid ?? 0, a.fluid);
  if (out.bound !== undefined && a.least !== undefined) out.least = Math.max(p.least ?? 0, a.least);
  if (a.requests) out.requests = true;
  if (a.magazines) atLeast(out, MAGAZINES[0], a.magazines);
  if (a.item) atLeast(out, a.item, a.count!);
  if (p.sinks || a.sinks) out.sinks = magazinesOf(out) + SINK;
  for (const c of a.counts ?? []) {
    if (c.sign === '≥') atLeast(out, c.item, c.count);
    else if (out.item !== c.item && !out.counts?.some((x) => x.item === c.item)) out.counts = [...(out.counts ?? []), c];
  }
  return out;
}
/** The stop over Nauvis as it was written from the hub's requests, without the loads that are neither requested from there now nor named by the call:
 *  a request that was removed or moved must not hold the ship. requested: every item the hub requests from Nauvis. Magazines, fluids, the time and
 *  "none of it left" counts stay. Returns p itself when nothing is stale. */
export function dropStale(p: Shown, requested: ReadonlySet<string>, named: ReadonlySet<string>): Shown {
  if (p.planet !== HOME || p.fluid === undefined) return p;
  const mag = MAGAZINES[0], stale = (item: string): boolean => item !== mag && !requested.has(item) && !named.has(item);
  const own = !!p.item && stale(p.item), gone = (p.counts ?? []).filter((c) => c.sign === '≥' && stale(c.item));
  if (!own && !gone.length) return p;
  const out: Shown = { ...p }, counts = (p.counts ?? []).filter((c) => !gone.includes(c));
  if (own) {
    const k = counts.findIndex((c) => c.sign === '≥');
    if (k >= 0) Object.assign(out, { item: counts[k]!.item, count: counts.splice(k, 1)[0]!.count });
    else if (p.magazines !== undefined) { Object.assign(out, { item: mag, count: p.magazines }); delete out.magazines; }
    else { delete out.item; delete out.count; }
  }
  if (counts.length) out.counts = counts; else delete out.counts;
  return out;
}
/** The items a stop waits for at least. */
const loadItems = (p: Shown | undefined): string[] => [...(p?.item ? [p.item] : []), ...(p?.counts ?? []).filter((c) => c.sign === '≥').map((c) => c.item)];
/** Loads over Nauvis added on purpose (hold, or ship_wait before the plan was written over), by ship: dropStale leaves them.
 *  The game keeps no mark on a condition, so they are noted on disk beside the ships file and survive a restart. */
const keptFile = (): string => (process.env.FSWARM_SHIPS_FILE ?? path.join(RUNTIME, 'ships.json')) + '.kept';
export const keptLoads = (key: string): string[] => readJson<Record<string, string[]>>(keptFile())?.[key] ?? [];
const recordKept = (key: string, items: string[]): void => {
  if (key) writeJson(keptFile(), { ...readJson<Record<string, string[]>>(keptFile()), [key]: [...new Set(items)] });
};
/** The conditions platform_go writes for a stop, as setWaits adds them. */
export function templateConditions(s: Stop): Condition[] {
  const mag = MAGAZINES[0], out: Condition[] = [];
  const time = (seconds: number): void => { out.push({ type: 'time', ticks: seconds * 60 }); };
  const item = (name: string, sign: string, count: number): void => { out.push({ type: 'item_count', item: name, sign, count }); };
  const fluids = (level: number): void => { for (const f of [FUEL, OXIDIZER]) out.push({ type: 'circuit', kind: 'fluid', item: f, sign: '≥', count: level }); };
  if (s.ends !== undefined) { time(s.ends); item(mag, '≤', NO_SUPPLY_MAGAZINES); }
  else if (s.bound !== undefined) { time(s.bound); item(mag, '≥', magazinesOf(s)); if (s.least) fluids(s.least); }
  if (s.sinks) { item(mag, '≤', s.sinks); item(mag, '≥', magazinesOf(s)); if (s.least) fluids(s.least); }
  if (s.wait_seconds !== undefined) time(s.wait_seconds);
  if (s.item) item(s.item, '≥', s.count!);
  if (s.magazines) item(mag, '≥', s.magazines);
  if (s.requests) out.push({ type: 'all_requests_satisfied' });
  if (s.fluid) fluids(s.fluid);
  for (const c of s.counts ?? []) item(c.item, c.sign, c.count);
  return out;
}
/** What writing these stops would take from the plan in force: lost or changed conditions, then added ones. Empty when every stop
 *  waits for the same. A condition that is not filled in counts for nothing. */
export function conditionLoss(now: { planet: string; conditions: Condition[] }[], stops: Stop[]): string[] {
  const value = (c: Condition): number | undefined => (c.type === 'time' ? (c.ticks ?? 0) / 60 : c.count);
  const kind = (c: Condition): string => `${c.type} ${c.item ?? ''} ${c.item ? c.sign : ''}`;
  const word = (c: Condition): string => (c.type === 'time' ? 'time' : c.item ? `${c.item} ${c.sign}` : c.type.replaceAll('_', ' '));
  const num = (c: Condition): string => (c.type === 'time' ? ` ${value(c)} s` : c.item ? ` ${value(c) ?? 0}` : '');
  const lost: string[] = [], added: string[] = [], left = [...stops];
  for (const stop of now) {
    const at = left.findIndex((s) => s.planet === stop.planet);
    const want = at < 0 ? [] : templateConditions(left.splice(at, 1)[0]);
    const has = stop.conditions.filter((c) => !openEnd(c)).filter((c) => {
      const k = want.findIndex((w) => kind(w) === kind(c) && value(w) === value(c));
      if (k >= 0) want.splice(k, 1);
      return k < 0;
    });
    for (const c of has) {
      const k = want.findIndex((w) => kind(w) === kind(c));
      const [w] = k >= 0 ? want.splice(k, 1) : [];
      lost.push(`${stop.planet} ${word(c)}${num(c)} ${w ? `would become${num(w)}` : 'would be removed'}`);
    }
    added.push(...want.map((w) => `${stop.planet} ${word(w)}${num(w)} would be added`));
  }
  if (now.length) for (const s of left) added.push(...templateConditions(s).map((w) => `${s.planet} ${word(w)}${num(w)} would be added`));
  return [...lost, ...added];
}
/** The one next call a refusal over tuned conditions names: other stops asked for, the standing plan, or a start of that plan while paused. */
export type Asked = 'anew' | 'stands' | 'add' | 'start' | 'pause' | 'send';
const AGAIN_REPLACING = 'send the same call with replace_schedule true (your tuned waits are then written anew by the tool)';
const NEXT: Record<Asked, string> = {
  anew: 'To fly these stops instead, send the same call with replace_schedule true (your tuned waits are then written anew by the tool)',
  stands: 'The plan stands; to change one wait use ship_wait action set with stop, group, item and value (action look numbers them)',
  add: 'The plan stands; to add a wait use ship_wait action add with stop, group, item and value (action look numbers them)',
  start: `The plan stands, paused; to start it ${AGAIN_REPLACING}`,
  pause: `The plan stands; to pause the ship ${AGAIN_REPLACING}`,
  send: `The plan stands; to send the ship off with go_anyway ${AGAIN_REPLACING}`,
};
/** What was tuned, by whom and when (UTC), and what the stops of a call would take from it. */
const tunedWords = (who: Tuned, loss: string[], dropped: string[] = []): string => {
  // Dropped stops are all named; of the conditions four, those of stops that stay first, or a dropped stop's would push them out.
  const gone = (l: string): number => Number(dropped.includes(l.split(' ')[0]!)), rest = [...loss].sort((a, b) => gone(a) - gone(b));
  return `these stops would replace tuned wait conditions: ${[...droppedWords(dropped), ...rest.slice(0, 4)].join('; ')}${rest.length > 4 ? `; and ${rest.length - 4} more` : ''} (${who.by} tuned them with ship_wait at ${new Date(who.at).toISOString().slice(11, 16)} UTC)`;
};
/** The answer to stops over wait conditions that were tuned with ship_wait. */
export const lossRefusal = (who: Tuned, loss: string[], asked: Asked = 'anew', dropped: string[] = []): string => `${tunedWords(who, loss, dropped)}. ${NEXT[asked]}${dropped.length ? `. ${ONLY_START}` : ''}`;
const ONLY_START = 'To only start or unpause the ship send stops [] with start true';
/** The answer to stops that would take planets out of the standing plan (had), or leave it fewer stops. */
export const shrinkRefusal = (had: string[], next: string[]): string => {
  const gone = [...new Set(had)].filter((p) => !next.includes(p));
  return `these stops would ${gone.length ? `take ${gone.join(' and ')} out of the standing plan` : `cut the standing plan from ${had.length} stops to ${next.length}`} (${had.join(', ')}). ${ONLY_START}; to really fly the new stops send the same call with replace_schedule true`;
};
/** The planets of the plan in force that no stop of the new one names. */
export const droppedStops = (now: { planet: string }[], stops: { planet: string }[]): string[] => [...new Set(now.map((s) => s.planet))].filter((p) => !stops.some((s) => s.planet === p));
const droppedWords = (dropped: string[]): string[] => dropped.map((p) => `stop ${p} is dropped`);
/** Whether the stops of a call are the plan that stands: the same planets in the same round, with no wait or cargo that is not in it already. */
export function standsAs(asked: Stop[], plan: { planet: string; conditions: Condition[] }[]): boolean {
  return asked.length === plan.length && plan.some((_, k) => asked.every((a, j) => {
    const p = plan[(j + k) % plan.length];
    return a.planet === p.planet
      && (a.wait_seconds === undefined || p.conditions.some((c) => c.type === 'time' && c.ticks === a.wait_seconds! * 60))
      && (a.item === undefined || p.conditions.some((c) => c.item === a.item && (a.count === undefined || c.count === a.count)))
      && (!a.requests || p.conditions.some((c) => c.type === 'all_requests_satisfied'));
  }));
}
/** The stops of a call turned to begin with the one the ship stands at (i, from 0), when it asks for the same planets in the same round; else null. */
export function sameWay(asked: Stop[], shown: Shown[], i: number): Stop[] | null {
  if (asked.length < 2 || asked.length !== shown.length) return null;
  const turn = <T>(l: T[], k: number): T[] => [...l.slice(k), ...l.slice(0, k)], plan = turn(shown, i);
  const k = asked.findIndex((_, n) => turn(asked, n).every((s, j) => s.planet === plan[j].planet));
  return k < 0 ? null : turn(asked, k);
}
/** The game takes up a plan that was touched over a planet only when the thrust is switched to automatic with no rocket loaded for the ship or on its way up. Else it shows no schedule, also long after that rocket has come, until the switch goes off and on once more (measured). */
const hangs = (f: Flight): boolean => f.state === 'no_schedule' && f.at !== null;
/** The first words of a look at such a ship. The start it advises names them. later: a silo must have loaded first. */
const notRunning = (name: string, over: string, stops: { planet: string }[], later: boolean): string =>
  `SCHEDULE NOT RUNNING: ${name} stands over ${over} and will not move. Start it${later ? ' once ship_request shows the requests in its hub' : ''}: platform_go with platform ${name}, the same stops as in its plan (${stops.map((x) => x.planet).join(', ')}) and start true`;
/** A stop that waits for requests, while a silo loads again after it was emptied once: only its cargo helps. next: the planet to send it to. */
const AGAIN = (next?: string): string => `a silo below loads for the requests of this stop, or its rocket is on the way up, and until all that has come the plan stands still, its latest time too. The silo is not emptied again, that would only begin the load anew. Next: other work until ship_request shows the requests in the hub, then the same call starts the plan${next ? `. To send the ship off without them: the same stops with ${next} first and go_anyway true` : ''}`;
/** From the start of a rocket until its cargo is in the hub it takes some 35 s; so long a call goes on trying. */
const RISE_MS = 50_000;
/** So long may the load stand still, and so long may it take in all, before a call lets the ship go on without it. */
const LOAD_TICKS = 180 * 60, LOAD_LATEST = 600 * 60;
/** Seconds until a call may let the ship go on without the rocket; 0: now. */
const loadLeft = (l: Load): number => Math.max(0, Math.ceil(Math.min(LOAD_TICKS - l.still, LOAD_LATEST - l.all) / 60));
/** What the landing pads below still ask for and the open hub holds, how much is on its way down to them, and how long the wait at this stop has lasted, in ticks. */
const BELOW = SLOTS_LUA + `local P = game.get_player(A.player)
local e = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not e or not e.valid or e.type ~= 'space-platform-hub' or e.force ~= P.force then return '{}' end
local q = e.surface.platform
local l, iv = q.space_location, e.get_inventory(defines.inventory.hub_main)
local w, want = l and game.planets[l.name], {}
local o, load = {goods = {}, way = 0, tick = game.tick, waited = q.get_schedule().ticks_in_station}, {}
for _, z in ipairs(w and w.surface and w.surface.find_entities_filtered{type = 'rocket-silo', force = P.force} or {}) do
  local t = z.transitional_request_target
  if t and t.valid and t == q then
    local n = 0
    for _, i in ipairs{defines.inventory.rocket_silo_rocket, defines.inventory.rocket_silo_trash} do local v = z.get_inventory(i) if v then n = n + v.get_item_count() end end
    load[#load+1] = z.unit_number .. ':' .. z.rocket_silo_status .. ':' .. n
  end
end
if #load > 0 then o.load = table.concat(load, ' ') end
for _, z in ipairs(w and w.surface and w.surface.find_entities_filtered{name = 'cargo-landing-pad', force = P.force} or {}) do
  local has, way, asks, lp = z.get_inventory(1), {}, {}, z.get_requester_point()
  if lp then for _, d in ipairs(lp.targeted_items_deliver) do way[d.name] = (way[d.name] or 0) + d.count o.way = o.way + d.count end end
  for _, s in ipairs(z.get_logistic_sections().sections) do if s.active then for _, x in ipairs(slots(s)) do if prototypes.item[x.name] then asks[x.name] = (asks[x.name] or 0) + x.min end end end end
  for n, k in pairs(asks) do want[n] = (want[n] or 0) + math.max(0, k - has.get_item_count(n) - (way[n] or 0)) end
end
for n, k in pairs(want) do local c = math.min(k, iv.get_item_count(n)) if c > 0 then o.goods[#o.goods+1] = {item = n, count = c, stack = prototypes.item[n].stack_size} end end
table.sort(o.goods, function(a, b) return a.item < b.item end)
return helpers.table_to_json(o)`;
/** load: the rockets that silos below load for the ship, their stage and how much is in them, not the parts made for the next rocket; it changes as the load grows. */
type Below = { load?: string; goods: { item: string; count: number; stack?: number }[]; way: number; tick: number; waited: number };
export const readBelow = async (h: Eyes): Promise<Below> => { const r = await query(h.bridge, BELOW, { player: h.name }); return { ...(r.load ? { load: r.load } : {}), goods: list(r.goods), way: r.way ?? 0, tick: r.tick ?? 0, waited: r.waited ?? 0 }; };
/** Since when nothing has gone down, by agent, platform and planet. Lost when the agent's process ends: it then counts anew. */
const unloads = new Map<string, { left: number; at: number; seen: number }>();
/** Until all of it has left the hub: a pod takes 10 stacks of one item, three go at a time, the next ones when those have landed after some 20 s (measured). */
export const unloadSeconds = (b: Below): number => 22 * Math.ceil(b.goods.reduce((n, x) => n + Math.ceil(x.count / ((x.stack ?? 100) * 10)), 0) / 3);
const STUCK_TICKS = 3600, FORGET_TICKS = 36_000;
/** For how many ticks these goods have stood still in the hub, as seen by the calls of this agent. */
export function standsStill(key: string, b: Below): number {
  const left = b.goods.reduce((n, x) => n + x.count, 0), was = unloads.get(key), still = !!was && !b.way && was.left === left && b.tick - was.seen < FORGET_TICKS;
  const at = still ? was.at : b.tick;
  unloads.set(key, { left, at, seen: b.tick });
  return b.tick - at;
}
const bare = (s: Stop): boolean => s.wait_seconds === undefined && !s.item && !s.requests;
/** The checked stops of a round trip: one that named nothing (asked) waits LOAD_WAIT where the ship was measured. */
const loadWaits = (asked: Stop[], stops: Stop[], need: Need): Stop[] =>
  stops.map((s, i) => (stops.length > 1 && bare(asked[i]) && (measured(s.planet, need) || noSupply(s.planet, need)) ? { ...s, wait_seconds: noSupply(s.planet, need) ? NO_SUPPLY_SECONDS : LOAD_WAIT } : s));
/** Said of the stops of a round trip where cargo comes up by rocket and the call names a short time or nothing to wait for. stops, shown: the checked ones, the plan in force. */
export function loadWords(asked: Stop[], stops: Stop[], shown: Shown[], need: Need): string {
  if (stops.length < 2) return '';
  const short = stops.filter((s, i) => measured(s.planet, need) && !s.item && !s.requests && (bare(asked[i]) || s.wait_seconds! < LOAD_WAIT)).map((s) => s.planet);
  return [...new Set(short)].map((p) => {
    const seconds = shown.find((x) => x.planet === p)?.wait_seconds ?? 0;
    return `over ${p} it waits ${seconds} s for cargo${seconds < LOAD_WAIT ? ', too short to load it by rocket' : ''}: better give that stop item and count, as in "until the hub holds 2000 plastic-bar"`;
  }).join('. ');
}
/** How many conditions stand in front of the facts: the group of the latest time. */
const ahead = (s: Shown): number => (s.ends !== undefined ? 2 : s.bound === undefined ? 0 : (s.least ? 4 : 2) * (s.sinks ? 2 : 1));
/** What kinds of conditions a stop has. */
const kinds = (s: Shown): string[] => [...(s.wait_seconds !== undefined ? ['time'] : []), ...(s.item ? [`${s.item}≥`] : []), ...(s.magazines !== undefined ? [`${MAGAZINES[0]}≥`] : []), ...(s.requests ? ['requests'] : []), ...(s.fluid ? ['fluid'] : []), ...(s.counts ?? []).map((c) => c.item + c.sign)];
/** Whether a stop of the plan becomes the other by numbers and more conditions at its end alone. */
const fits = (has: Shown, want: Shown): boolean => { const w = kinds(want); return ahead(has) === ahead(want) && (has.ends === undefined) === (want.ends === undefined) && !has.sinks === !want.sinks && kinds(has).every((k) => w.includes(k)); };
/** Whether a stop has conditions of another kind than those that stay: a stopped call left them. */
const strange = (has: Shown, want: Shown): boolean => !!has.other?.some((x) => !want.other?.includes(x));
const magazinesOf = (s: Shown): number => s.magazines ?? (s.item === MAGAZINES[0] ? s.count! : 0);
/** Whether a stop over Nauvis lasts until the tanks are filled: by what they hold, or by the clock. */
const fills = (s: Shown, need: Need): boolean => (s.fluid !== undefined && s.bound !== undefined ? s.fluid >= need.fluid && s.bound >= refillSeconds(need) && (s.least ?? 0) >= outLeast(need) : (s.wait_seconds ?? 0) >= refillSeconds(need));
const enough = (s: Shown, need: Need): boolean => magazinesOf(s) >= hubNeed(s.planet, need);
/** Whether a stop where the ship was measured waits for the fuel of the way home, when the plan can see it, and not for ever for cargo. */
const endsSafely = (s: Shown, need: Need): boolean => (!forCargo(s) || (s.bound !== undefined && (!!s.sinks || !magazinesOf(s)))) && (!need.wired || ((s.fluid ?? 0) >= BACK_LEAST && (s.bound === undefined || (s.least ?? 0) >= BACK_LEAST)));
const safeStop = (s: Shown, need: Need): boolean => (noSupply(s.planet, need) ? endsSoon(s) : s.planet === HOME ? fills(s, need) && enough(s, need) : !measured(s.planet, need) || (enough(s, need) && endsSafely(s, need)));
/** Whether its next stop is one over Nauvis that waits as safeStops sets it, and it flies by itself. */
export function waitsSafely(s: Schedule, need: Need): boolean {
  const stop = s.stops[s.current - 1];
  return s.automatic && s.stops.length > 1 && stop?.planet === HOME && safeStop(stop, need);
}
/** The same at another planet where the ship was measured: it leaves by itself once the hub holds the magazines for the way home. */
export function waitsThere(s: Schedule, at: string | null, need: Need): boolean {
  const stop = s.stops[s.current - 1];
  return s.automatic && s.stops.length > 1 && measured(at, need) && stop?.planet === at && enough(stop, need);
}
/** Said of a round trip that would leave Nauvis, or a planet where the ship was measured, as it is: an older plan. */
export function unsafePlan(s: Schedule, need: Need, at: string | null): string {
  const all = s.stops.length > 1 ? s.stops.filter((x) => !safeStop(x, need)) : [], bad = all.filter((x) => !noSupply(x.planet, need));
  const caught = [...new Set(all.filter((x) => noSupply(x.planet, need)).map((x) => `its plan may keep it over ${x.planet} until its guns are empty: the same stops with start true set that it leaves in time`))].join('. ');
  // Set with a lower min_magazines it does wait: said as it is, without the advice to set it anew.
  const lower = bad.filter((x) => magazinesOf(x) > 0 && !enough(x, need) && (x.planet === HOME ? fills(x, need) : endsSafely(x, need))), loose = [...new Set(bad.filter((x) => !lower.includes(x)).map((x) => x.planet))];
  const fewer = [...new Set(lower.map((x) => `over ${x.planet} its plan waits for ${magazinesOf(x)} magazines, ${hubNeed(x.planet, need)} are what this ship needs: min_magazines sets that`))].join('. ');
  const what = loose.map((p) => `over ${p} for ${p === HOME ? 'magazines and full tanks' : `${hubNeed(p, need)} magazines${need.wired ? ` and ${BACK_LEAST} of each fluid` : ''}, for cargo only up to a latest time`}`).join(' nor ');
  return [caught, fewer, what && `its plan does not wait ${what}: give the same stops again${at === null ? ' over the next planet' : at === HOME ? '' : ' over the next planet, here that sends it off'}`].filter(Boolean).join('. ');
}
/** Where the guns shoot more than the ship makes, waiting for magazines ends only when some come up: how long those in the hub last, and what to send.
 *  here: it waits there now; else said ahead of a plan that stops there. */
/** sinks: the stop it stands at lets it go when only so many are left. */
export function gunsUse(hub: number, at: string, need: Need, here: boolean, sinks?: number): string {
  const shot = -(need.per_minute[at]?.magazines ?? 0), least = hubNeed(at, need), mag = MAGAZINES[0];
  if (!measured(at, need) || shot <= 0) return '';
  const uses = `its guns use about ${shot} a minute more than it makes`, from = `with launch_rocket from a silo on ${at}`;
  const send = need.plates ? `iron-plate ${from}: 1000 become 250 ${mag} on board once its inserter for iron-plate stands; ready ones only for empty guns` : `${mag} ${from}, 100 a rocket`;
  if (!here) return `over ${at} it leaves only with ${least} ${mag} in the hub, and ${uses}: 100 last about ${Math.floor(100 / shot)} minutes. With fewer it waits there until more come up: send up ${send}`;
  if (hub < least) return `over ${at} it waits until the hub holds ${least} ${mag}, it has ${hub}, and ${uses}: ${hub ? `these last about ${Math.floor(hub / shot)} minutes` : 'none are left'}, without any it breaks up. Send up now ${send}`;
  if (sinks) return `over ${at} ${uses}: ${hub > sinks ? `in about ${Math.floor((hub - sinks) / shot)} minutes only ${sinks} ${mag} are left, then it leaves` : `only ${hub} ${mag} are left, so it leaves`} with the cargo it has. To keep it there longer send up ${send}`;
  return `over ${at} ${uses}: in about ${Math.floor((hub - least) / shot)} minutes the hub is under the ${least} ${mag} it leaves with, then it waits until more come up. Send up ${send}`;
}
/** Over a planet where the guns use more than the ship makes, with fewer in the hub than the way home needs: what to do at once and how long there is, or ''. */
export function magazinesGone(hub: number, at: string | null, need: Need): string {
  const shot = at === null ? 0 : -(need.per_minute[at]?.magazines ?? 0), least = hubNeed(at, need);
  if (!measured(at, need) || shot <= 0 || hub >= least) return '';
  const left = Math.floor(hub / shot), lacks = least + SINK - hub, load = need.plates ? `${1000 * Math.ceil(lacks / 250)} iron-plate` : `${100 * Math.ceil(lacks / 100)} ${MAGAZINES[0]}`;
  return `ALARM, tell the team now: over ${at} the hub has ${hub} of the ${least} ${MAGAZINES[0]} for the way home and the ship does not leave without them. ${hub ? `Its guns have used them up in about ${left} minutes, then` : 'When the guns have shot what is in them,'} it breaks up. Load ${load} with launch_rocket from a silo on ${at} ${hub ? 'before that' : 'at once'}${need.plates ? ' (1000 become 250 in about 20 minutes)' : ''}`;
}
/** The latest time of a stop for cargo, in words, or ''. */
export const latestWords = (stops: Shown[], need: Need): string => (stops.length < 2 ? [] : stops.filter((x) => measured(x.planet, need) && x.bound !== undefined)).map((x) =>
  `over ${x.planet} it waits for its cargo until ${x.bound} s after it came at the latest, then it leaves without the rest as soon as ${magazinesOf(x)} ${MAGAZINES[0]}${x.least ? ` and ${x.least} of each fluid` : ''} are on board; a longer wait_seconds of that stop makes it longer${x.sinks ? `. Its guns use more magazines than it makes: when only ${x.sinks} are left it goes at once, while they last for the way. Iron-plate for its magazine machine keeps it there longer` : ''}`).join('. ');
/** Said of a plan with a stop over a planet without supply: when that ends. asked: the stops of the call. */
export const shortWords = (stops: Shown[], need: Need, asked: Stop[] = []): string => (stops.length < 2 ? [] : stops.filter((x) => noSupply(x.planet, need) && x.ends !== undefined)).map((x) => {
  const over = asked.find((a) => a.planet === x.planet && (a.wait_seconds ?? 0) > NO_SUPPLY_SECONDS), least = need.no_supply![x.planet].depart;
  return `over ${x.planet} nothing can be sent up to it, so it leaves by itself: after ${x.ends} s, or as soon as only ${NO_SUPPLY_MAGAZINES} ${MAGAZINES[0]} are left${forCargo(x) ? ', or with its cargo on board' : ''}, whichever comes first${over ? ` (wait_seconds ${over.wait_seconds} is cut to ${NO_SUPPLY_SECONDS})` : ''}. ${least} ${MAGAZINES[0]} over ${HOME} are enough to fly, but then it turns round soon after it came: with a passenger or goods to go down give min_magazines 800 in every call${forCargo(x) ? '. Cargo that is on board already when it comes ends the stop at once: name none to unload there' : ''}`;
}).join('. ');
/** Said of a round trip that waits over Nauvis by the clock although its tanks are, or can be, wired to the hub. */
export function byClock(s: Schedule, need: Need, at: string | null): string {
  const p = s.stops.length > 1 && need.wired ? s.stops.find((x) => x.planet === HOME && x.fluid === undefined && x.wait_seconds) : undefined;
  return p ? `over ${HOME} its plan waits ${p.wait_seconds} s by the clock: ${at ? 'the same stops' : 'over the next planet the same stops'} with start true let it leave as soon as fluids, magazines and cargo are there` : '';
}
/** Whether a stop in force waits by facts for all that the call itself names: what the hub requests and whether the wires stand may have changed since. */
const factsKept = (p: Shown, a: Stop, need: Need): boolean => p.fluid !== undefined && p.bound !== undefined && safeStop(p, need) && sameStop(stricter(p, a), p);
/** Whether a plan in force is these stops, each condition as asked or as safeStops sets it: an older plan of the tool. */
const olderPlan = (plan: Shown[], asked: Stop[], safe: Stop[], need: Need): boolean => plan.length === asked.length && plan.every((p, i) =>
  !p.other && p.planet === asked[i].planet && (noSupply(p.planet, need) ? sameStop(p, safe[i]) : (need.wired && p.planet === HOME && !p.magazines && p.item === MAGAZINES[0] && safeStop(p, need)) || factsKept(p, asked[i], need) || !!p.requests === !!asked[i].requests && (['wait_seconds', 'item', 'count', 'magazines'] as const).every((k) => p[k] === asked[i][k] || p[k] === safe[i][k])));
const tally = (s: Stop): string => (s.counts ?? []).map((c) => `${c.item}${c.sign}${c.count}`).sort().join();
const sameStop = (a: Shown, b: Shown): boolean => a.planet === b.planet && a.magazines === b.magazines && a.wait_seconds === b.wait_seconds && a.item === b.item && a.count === b.count && !!a.requests === !!b.requests && a.fluid === b.fluid && a.bound === b.bound && a.least === b.least && a.sinks === b.sinks && a.ends === b.ends && tally(a) === tally(b) && !a.other && !b.other;
export const samePlan = (a: Shown[], b: Shown[]): boolean => a.length === b.length && a.every((s, i) => sameStop(s, b[i]));
/** The same stops in the same round, whichever comes first. */
export const sameRound = (a: Shown[], b: Shown[]): boolean => a.some((_, i) => samePlan([...a.slice(i), ...a.slice(0, i)], b));

/** Whether the plan in force keeps it where it stands until the hub holds enough magazines to leave: only then nothing has to be done. */
export function planHolds(s: Schedule, hub: number, need: Need): boolean {
  const stop = s.stops[s.current - 1];
  return s.stops.length === 1 || (!!stop && !stop.other?.some((x) => x.startsWith('or ')) && magazinesOf(stop) > hub && (stop.planet === HOME ? safeStop(stop, need) : enough(stop, need)));
}
/** Why a ship between two planets is not sent to another stop than the one it flies to, or ''. first: the first stop of the new plan. anyway (turn_round): it may turn when the
 *  magazines last for that way, at the most a measured flight used (of any other ship nobody knows), or when that way is at most half as long as the way on. */
export function turning(f: Flight, s: Schedule, first: string, hub: number, need: Need, anyway: boolean): string {
  const target = s.stops[s.current - 1]?.planet;
  if (f.at !== null || !target || first === target) return '';
  const left = toGo(f, target), back = toGo(f, first), use = need.known && back !== undefined ? Math.ceil((BACK_MAGAZINES * back) / f.length!) : undefined;
  // To a third planet the way is not known: a measured ship is not sent there blind.
  if (anyway && (!need.known || (use !== undefined && hub >= use) || (left !== undefined && back !== undefined && back <= left / 2))) return '';
  const lands = left !== undefined && !f.paused && f.speed >= 1 ? ` and lands in about ${Math.ceil(left / f.speed)} s` : '';
  const why = anyway && back === undefined ? `the way to ${first} from here is not known, so turn_round does not turn it either` : anyway ? `the ${back} km to ${first} take about ${use} magazines, so turn_round does not turn it either` : `turning round to ${first} costs as many shots as flying on${back === undefined ? '' : `: ${back} km back${use === undefined ? '' : `, about ${use} magazines`}, and the way so far is lost; turn_round true does it`}`;
  return `it is not turned round: it flies to ${target}, ${left === undefined ? '' : `${left} km to go, `}has ${hub} magazines${lands}; ${why}. Set the new plan when it is there, or now with ${target} as the first stop`;
}
/** The stop where it stands with the new wait added: nothing it waits for already is dropped or lowered. One that waits by facts is let go by the second group of
 *  its conditions at the latest: a hold lifts that time, for a cargo to the longest there is. Null: two items are all a stop by the clock can name, or it waits until none is left. */
export function holdStop(p: Shown, a: Stop): Stop | null {
  const out: Stop = { ...p }, mag = MAGAZINES[0], cargo = !!a.item && a.item !== mag;
  if (p.ends !== undefined) { // over a planet without supply: a longer time up to its latest, and cargo; no magazines
    if (cargo && p.counts?.some((c) => c.item === a.item && c.sign === '=')) return null;
    out.ends = Math.min(NO_SUPPLY_SECONDS, cargo || a.requests ? NO_SUPPLY_SECONDS : Math.max(p.ends, a.wait_seconds ?? 0));
    if (a.requests) out.requests = true;
    if (cargo) atLeast(out, a.item!, a.count!);
    return out;
  }
  if (a.wait_seconds !== undefined) out.wait_seconds = Math.max(a.wait_seconds, p.wait_seconds ?? 0);
  if (p.bound !== undefined) out.bound = Math.max(p.bound, out.wait_seconds ?? 0, p.planet === HOME && (a.requests || cargo) ? MAX_WAIT : 0); // elsewhere the guns run dry
  if (a.requests) out.requests = true;
  if (!a.item) return out;
  if (cargo && (p.counts?.some((c) => c.item === a.item && c.sign === '=') || (p.bound === undefined && p.item && p.item !== a.item && (p.item !== mag || p.magazines !== undefined)))) return null;
  atLeast(out, a.item, a.count!);
  if (p.sinks) out.sinks = magazinesOf(out) + SINK;
  return out;
}

/** The plan from the stop it stands at or heads for on. */
const fromHere = (s: Schedule): Shown[] => [...s.stops.slice(s.current - 1), ...s.stops.slice(0, s.current - 1)];
/** For the record of a call that pauses the ship over a planet: the plan it had. The one of a call stopped before (cut) counts on, what is there now is only half changed. */
const stood = (s: Schedule, at: string | null, cut?: Paused): Pick<Paused, 'was' | 'ran'> =>
  (at === null ? {} : cut?.was?.[0]?.planet === at ? { was: cut.was, ran: cut.ran } : s.stops[s.current - 1]?.planet === at ? { was: fromHere(s), ran: s.automatic } : {});

/** The plan in plain words. */
export function planText(stops: Shown[]): string {
  if (!stops.length) return 'no stops';
  const one = (s: Shown): string => {
    if (s.ends !== undefined) {
      const cargo = [...(s.item ? [`the hub holds ${s.count} ${s.item}`] : []), ...(s.counts ?? []).map((c) => `the hub holds ${c.sign === '=' ? 'just ' : ''}${c.count} ${c.item}`), ...(s.requests ? ['all requests of the hub are satisfied'] : []), ...(s.other ?? [])].join(' and ');
      return `${s.planet} (leaves after ${s.ends} s, or as soon as only ${NO_SUPPLY_MAGAZINES} ${MAGAZINES[0]} are left${cargo && `, or as soon as ${cargo}`})`;
    }
    const waits = [...(s.wait_seconds !== undefined ? [`waits ${s.wait_seconds} s`] : []), ...(s.item ? [`until the hub holds ${s.count} ${s.item}`] : []), ...(s.magazines ? [`until the hub holds ${s.magazines} ${MAGAZINES[0]}`] : []), ...(s.requests ? ['until all requests of the hub are satisfied'] : []), ...(s.fluid ? [`until the tanks hold ${s.fluid} of each fluid`] : []),
      ...(s.counts ?? []).map((c) => (c.sign === '=' && !c.count ? `until no ${c.item} is left in the hub` : `until the hub holds ${c.sign === '=' ? 'just ' : ''}${c.count} ${c.item}`)), ...(s.other ?? []), ...(s.bound ? [`at the latest after ${s.bound} s once the hub holds ${magazinesOf(s)} ${MAGAZINES[0]}${s.least ? ` and the tanks ${s.least} of each fluid` : ''}`] : []), ...(s.sinks ? [`or as soon as only ${s.sinks} to ${magazinesOf(s)} ${MAGAZINES[0]} are left`] : [])];
    return `${s.planet} (${waits.join(', and ').replace(', and or as soon', ', or as soon') || (stops.length > 1 ? 'does not wait' : 'stays there')})`;
  };
  return `${stops.map((s, i) => `${i + 1}. ${one(s)}`).join(', ')}${stops.length > 1 ? ', then again from 1' : ''}`;
}
/** Where it is and what it does. target: the stop it heads for or stands at. */
export function flightText(f: Flight, target?: string): string {
  const speed = `${Math.round(f.speed)} km/s`;
  if (f.at) return f.paused ? `paused over ${f.at}` : f.state === 'waiting_at_station' ? `waiting at ${f.at}` : `over ${f.at} (${f.state.replaceAll('_', ' ')})`;
  const left = toGo(f, target), way = target && left !== undefined ? `to ${target}, ${left} km to go` : `between ${f.from} and ${f.to}`;
  return f.paused ? `paused between ${f.from} and ${f.to}, drifting at ${speed}${target ? `; next ${target}` : ''}` : `on the way ${way}, ${speed}${f.state === 'on_the_path' ? '' : ` (${f.state.replaceAll('_', ' ')})`}`;
}
/** Kilometres left on this leg, when it ends at the target. */
export const toGo = (f: Flight, target?: string): number | undefined =>
  (f.at || f.km === undefined || f.length === undefined ? undefined : target === f.to ? Math.round(f.length - f.km) : target === f.from ? Math.round(f.km) : undefined);

export async function platformGo(h: GoHands, o: GoOptions): Promise<GoResult> {
  const res: GoResult = { ok: false };
  /** Who tuned this ship's wait conditions since they were last written. */
  let tuned: Tuned | undefined;
  /** The stops as asked: kept with the pause record, for a call that only repeats a stopped one finishes it. */
  const call = JSON.stringify([o.stops ?? [], !!o.hold]), pausedFor = (key: string, p: Paused): void => recordPaused(key, { ...p, call } as Paused);
  const gamble = o.goAnyway === true && o.minMagazines === LOSE_SHIP;
  if (gamble) o = { ...o, minMagazines: undefined }; // the plan keeps its own numbers
  /** Said when the magazines last for the thriftiest flight measured but not for the worst. */
  let thin = '';
  const remote = platformView(h, res);
  const { refuse, tree, guard, until, pointOf } = remote;
  let need = needOf(null, o.minMagazines, o.goAnyway === true);
  /** The ledger of the ship, once all it is made of was read; look: the call only looked. */
  let ledger: (() => string[]) | undefined, looked = false;
  const again = 'Next: call again; when it stays so, tell a person';
  /** Said whatever else the call answers. */
  const told: string[] = [];
  let half = false, groupsOff = false;
  /** Why a stop for requests does not run yet, and what helps. */
  let loadsAgain = '';
  /** The tanks this call has wired to the hub. */
  let standing: string[] = [];

  const flight = async (): Promise<Flight> => (await readFlight(h)) ?? refuse(`the remote view does not show the platform. ${again}`);
  const plan = async (): Promise<Schedule> => (await readPlan(h)) ?? refuse(`the hub window closed during the call. ${again}`);
  const tell = (f: Flight, s: Schedule) => {
    const target = s.stops[s.current - 1]?.planet, left = toGo(f, target);
    Object.assign(res, { state: f.state.replaceAll('_', ' '), at: f.at ?? undefined, speed_km_s: Math.round(f.speed), km_to_go: left, plan: planText(s.stops), stops: s.stops, started: s.automatic });
    res.line = `${res.platform}: ${flightText(f, target)}. Plan: ${res.plan}${s.interrupts ? `; ${s.interrupts} interrupts can change it` : ''}`;
  };

  let hurt: string[] = [];
  /** The zoom that shows all of these, as platform_build does it. */
  const fit = async (hub: Pos, things: Pos[]) => {
    const reach = (a: 'x' | 'y') => Math.max(4, ...things.map((p) => Math.abs(p[a] - hub[a]) + 1)), v = await h.view();
    const zoom = fitZoom(reach('x'), reach('y'), h.window, (32 * v.density) / h.window.pxPerPt);
    const notches = Math.floor(Math.log(zoom / v.zoom) / Math.log(2 ** (1 / 3)) + 1e-6);
    if (notches < 0) { await h.zoom(notches); await wait(200); }
  };
  /** Points at every thruster, tank and turret and reads its panel. */
  const lookAround = async (hub: Pos): Promise<Ready> => {
    const { parts, damaged, tiles, ghosts, floor } = await readParts(h);
    if (damaged.length) hurt = hurtVitals((await readSurface(h)).things);
    await fit(hub, parts);
    const ready: Ready = { fuel: 0, oxidizer: 0, thrusters: [], turrets: [], hub_magazines: 0, ghosts, floor, tiles, weapons: [], fluids: {}, reactors: [] };
    for (const p of parts) {
      await h.moveMouse(await pointOf(p));
      const got = await until(() => readHover(h), (x) => !!x && x.name === p.name && Math.hypot(x.x - p.x, x.y - p.y) < 0.1, 1500);
      const x = got.held ? got.value! : refuse(`the ${p.name} at ${at(p)} could not be looked at (the cursor did not select it). ${again}`);
      const f = Math.floor(x.fluids[FUEL] ?? 0), ox = Math.floor(x.fluids[OXIDIZER] ?? 0);
      ready.fuel += f; ready.oxidizer += ox;
      for (const [n, k] of Object.entries(x.fluids)) ready.fluids![n] = Math.floor((ready.fluids![n] ?? 0) + k);
      if (p.name.endsWith('-turret')) ready.weapons!.push({ name: p.name, x: p.x, y: p.y, ammo: x.ammo });
      if (x.temperature !== undefined) ready.reactors!.push({ name: p.name, x: p.x, y: p.y, temperature: x.temperature, fuel: x.fuel ?? {}, burnt: x.burnt ?? {} });
      if (p.name === THRUSTER) ready.thrusters.push({ x: p.x, y: p.y, fuel: f, oxidizer: ox });
      if (p.name === TURRET) ready.turrets.push({ x: p.x, y: p.y, magazines: sum(x.ammo, MAGAZINES) });
    }
    Object.assign(res, { fuel: ready.fuel, oxidizer: ready.oxidizer, thrusters: ready.thrusters, turrets: ready.turrets });
    res.damaged = [...damaged.map((d) => `${d.name} ${at(d)}: ${Math.max(1, Math.floor(d.health * 100))} % health`), ...(tiles ? [`foundation tiles: ${tiles}`] : [])];
    return ready;
  };

  const { press, open, row, number } = scheduleWindow(h, { guard, tree, until, refuse }, again);
  /** Waits until the open window shows it. */
  const shows = async (ok: (s: Schedule) => boolean, what: string, ms = 1500): Promise<Schedule> => {
    const r = await until(plan, ok, ms);
    return r.held ? r.value : refuse(`${what}. ${again}`);
  };
  const setSwitch = async (automatic: boolean): Promise<Schedule> => {
    const now = await plan();
    if (now.automatic === automatic) return now;
    await press(automatic ? 'automatic' : 'paused');
    return shows((s) => s.automatic === automatic, `the switch between automatic and paused thrust did not move`);
  };
  const cond = (stop: number, condition: number, part: keyof ConditionRow) => press({ stop, condition, part });
  const conditions = async (i: number): Promise<Condition[]> => (await readStops(h))?.stops[i]?.conditions ?? [];
  /** Draws the red wire from each tank that has none to the hub, as a player does in remote view; true when the hub then sees them all. When it does not,
   *  this call's wires are taken away again; standing names the tanks whose wire of this call is there. */
  const wireTanks = async (hub: Pos, w: Wires): Promise<boolean> => {
    const open = w.tanks.filter((t) => !t.wired), hand = () => readHand(h), { alt } = await hand();
    /** One wire, or the same once more, which takes it away. */
    const draw = async (t: Pos): Promise<boolean> => {
      let done = true, pressed = false;
      for (const p of [t, hub]) {
        await guard();
        const to = await pointOf(p);
        await h.moveMouse(to);
        done = (await until(hand, (x) => Math.hypot(x.x - p.x, x.y - p.y) < 0.1 && x.name === (p === hub ? 'space-platform-hub' : 'storage-tank'), 1000)).held;
        if (!done) break;
        await h.click(to);
        pressed = true;
        await wait(200);
      }
      if (pressed) await h.tap('clear-cursor'); // ends this wire, the tool stays in the hand
      await wait(150);
      return done;
    };
    const mine = async (): Promise<Pos[]> => { const now = await readWires(h); return open.filter((t) => now?.tanks.some((x) => x.wired && x.x === t.x && x.y === t.y)); };
    try {
      await takeWire(h, 'red');
      if (!(await until(hand, (x) => x.hand === WIRE, 1000)).held) return false;
      let ok = true;
      for (const t of open) if (!(ok = await draw(t))) break;
      ok &&= (await until(() => readWires(h), (x) => !!x?.tanks.every((t) => t.wired), 1500)).held;
      if (!ok) for (const t of await mine()) await draw(t);
      return ok;
    } finally {
      await cleanup(async () => {
        // The hand reads as before for a moment after the key. The same key over the hub with an empty hand picks the hub as a ghost, and the next click opens no window: so no second one before the first had its time.
        for (let n = 0; n < 2 && (await hand()).hand === WIRE; n++) {
          await h.tap('clear-cursor');
          for (const end = Date.now() + 1200; Date.now() < end && (await hand()).hand === WIRE;) await new Promise((r) => setTimeout(r, 50));
        }
        if ((await hand()).alt !== alt) await h.tap('show-info');
        standing = (await mine()).map(at);
      }, 3500);
    }
  };
  const addCondition = async (i: number, k: number, index: number): Promise<void> => {
    await press({ stop: i, part: 'add' });
    await row('conditions', index, CONDITION_ROWS.all);
    if (!(await until(() => conditions(i), (c) => c.length === k + 1, 1500)).held) refuse(`the wait condition was not added. ${again}`);
  };
  /** Chooses the item of a wait condition in the selection window. */
  const chooseItem = (i: number, k: number, item: string): Promise<void> =>
    pickSignal(h, item, { press: () => cond(i, k, 'item'), chosen: async () => (await conditions(i))[k]?.item, refuse, tree, open });

  /** The same for a fluid: its name leaves one cell. */
  const chooseFluid = async (i: number, k: number, fluid: string): Promise<void> => {
    await cond(i, k, 'item');
    const first = await open(signalPicker, 'the selection window'), all = first.cells.length;
    if (!first.field) await h.click(centre(first.search));
    await open((t) => (signalPicker(t)?.field ? true : null), 'the search box');
    await wait(250); // the box takes the keyboard a frame after it shows
    await h.type(shownName(fluid));
    await wait(300);
    const s = await open((t) => { const x = signalPicker(t); return x && x.cells.length < all ? x : null; }, 'the search in the selection window');
    if (s.cells.length !== 1) refuse(`the selection window shows ${s.cells.length} signals for ${fluid}, not one. ${again}`);
    await h.click(centre(s.cells[0]));
    await wait(150);
    const t = await tree(), confirm = t && signalPicker(t)?.confirm;
    if (confirm) await h.click(centre(confirm));
    if (!(await until(() => conditions(i), (c) => c[k]?.item === fluid && c[k].kind === 'fluid', 1000)).held) refuse(`${fluid} could not be chosen in the selection window. ${again}`);
  };

  /** Brings the conditions of a stop to what it shall wait for: adds what is missing, changes numbers that differ, removes nothing. */
  const setWaits = async (i: number, s: Stop): Promise<void> => {
    // With a bound, time, magazines and the least of the fluids are a group of their own in front, and the first of the facts begins the other one.
    const has = await conditions(i), base = ahead(s), size = s.sinks ? base / 2 : base, ors = s.ends !== undefined ? [1, 2] : base ? [size, base] : [];
    let n = has.length, spare = has.findIndex(openEnd);
    const add = async (index: number): Promise<number> => {
      const k = n++;
      await addCondition(i, k, index);
      if (ors.includes(k)) { await cond(i, k, 'mode'); if (!(await until(() => conditions(i), (c) => c[k]?.mode === 'or', 1500)).held) refuse(`the switch between and and or did not move. ${again}`); }
      return k;
    };
    const seconds = async (at: number, want: number): Promise<void> => {
      const k = at < 0 ? await add(CONDITION_ROWS.time) : at;
      if (has[k]?.ticks === want * 60) return;
      await cond(i, k, 'time');
      await number(want);
      if (!(await until(() => conditions(i), (c) => c[k]?.ticks === want * 60, 1500)).held) refuse(`the ${want} s were not taken. ${again}`);
    };
    const count = async (at: number, item: string, sign: '=' | '≥' | '≤', want: number, fluid = false): Promise<void> => {
      if (at >= 0 && has[at].count === want) return;
      const mine = at < 0 && has[spare]?.type === (fluid ? 'circuit' : 'item_count') ? spare : -1; // begun by a stopped call
      if (mine >= 0) spare = -1;
      const k = at >= 0 ? at : mine >= 0 ? mine : await add(fluid ? CONDITION_ROWS.circuit : CONDITION_ROWS.item);
      if (at < 0) {
        await (fluid ? chooseFluid : chooseItem)(i, k, item);
        // The choice was lost once on a fast lab server: the sign is read back.
        for (let n = 0; n < 2; n++) {
          await cond(i, k, 'compare');
          await row('compare', COMPARE[sign], COMPARE.all);
          await wait(200);
          if ((await until(() => conditions(i), (c) => c[k]?.sign === sign, 1000)).held) break;
        }
      }
      if (sign !== '=' || (await conditions(i))[k]?.count !== want) { await cond(i, k, 'number'); await number(want); }
      if (!(await until(() => conditions(i), (c) => c[k]?.item === item && c[k].sign === sign && c[k].count === want, 1500)).held) refuse(`the count of ${item} was not taken. ${again}`);
    };
    const find = (ok: (c: Condition) => boolean): number => has.findIndex((c, k) => k >= base && ok(c)), ofItem = (item: string, sign: string) => find((c) => c.type === 'item_count' && c.item === item && c.sign === sign);
    const there = has.length > 0, front = async (from: number): Promise<void> => {
      await count(there ? from + 1 : -1, MAGAZINES[0], '≥', magazinesOf(s));
      if (s.least) for (const f of [FUEL, OXIDIZER]) await count(has.findIndex((c, k) => k >= from && k < from + size && c.type === 'circuit' && c.item === f), f, '≥', s.least, true);
    };
    if (s.ends !== undefined) { await seconds(there ? 0 : -1, s.ends); await count(there ? 1 : -1, MAGAZINES[0], '≤', NO_SUPPLY_MAGAZINES); }
    else if (base) { await seconds(there ? 0 : -1, s.bound!); await front(0); }
    if (s.sinks) { await count(there ? size : -1, MAGAZINES[0], '≤', s.sinks); await front(size); }
    if (s.wait_seconds !== undefined) await seconds(find((c) => c.type === 'time'), s.wait_seconds);
    if (s.item) await count(ofItem(s.item, '≥'), s.item, '≥', s.count!);
    if (s.magazines) await count(ofItem(MAGAZINES[0], '≥'), MAGAZINES[0], '≥', s.magazines);
    if (s.requests && find((c) => c.type === 'all_requests_satisfied') < 0) { await add(CONDITION_ROWS.requests); if (!(await until(() => conditions(i), (c) => c.some((x) => x.type === 'all_requests_satisfied'), 1500)).held) refuse(`the condition for requests was not taken. ${again}`); }
    if (s.fluid) for (const f of [FUEL, OXIDIZER]) await count(find((c) => c.type === 'circuit' && c.item === f), f, '≥', s.fluid, true);
    for (const c of s.counts ?? []) await count(ofItem(c.item, c.sign), c.item, c.sign, c.count);
  };
  const addStop = async (i: number, s: Stop, places: string[]): Promise<void> => {
    await press({ part: 'station', stops: i });
    await row('stations', places.indexOf(s.planet), places.length);
    await shows((x) => x.stops[i]?.planet === s.planet, `${s.planet} was not added as a stop`);
    await setWaits(i, s);
  };
  const removeStop = async (now: Schedule, k: number): Promise<Schedule> => {
    await press({ stop: k, part: 'remove' });
    const next = await shows((s) => s.stops.length < now.stops.length, 'a stop could not be removed');
    await wait(DRAWN_MS);
    return next;
  };
  /** Keeps the stop at `at` (it is target[0]) and, of those after it, each that already waits as the next of target does; removes all others.
   *  kept: how many of target stand now, from the first on; what is missing is only added at the end. */
  const prune = async (now: Schedule, at: number, target: Stop[]): Promise<{ now: Schedule; at: number; kept: number }> => {
    let kept = 1;
    for (let k = 0; k < now.stops.length;) {
      if (k === at) k++;
      else if (k > at && kept < target.length && sameStop(now.stops[k], target[kept])) { kept++; k++; }
      else { now = await removeStop(now, k); if (k < at) at--; }
    }
    return { now, at, kept };
  };
  /** Replaces the plan. The platform is paused meanwhile, so that it follows no half plan. Where its next stop is the first wanted one as it stands, that one
   *  and the following ones that match are left, so that a repeat of a call that was cut off goes on where it stopped. */
  const setPlan = async (stops: Stop[], places: string[]): Promise<void> => {
    half = true;
    let now = await setSwitch(false), kept = 0;
    if (now.current === 1 && stops.length && now.stops[0] && sameStop(now.stops[0], stops[0])) ({ now, kept } = await prune(now, 0, stops));
    else while (now.stops.length) now = await removeStop(now, 0);
    for (const [i, s] of stops.entries()) if (i >= kept) await addStop(i, s, places);
    half = false;
  };

  /** Changes the plan in force where it differs, the stop where the ship stands (i, from 0) first in target. That one is only added to, never taken out: without it the
   *  game would send the ship to the next. The platform is paused meanwhile. */
  const changeHere = async (i: number, target: Shown[], places: string[]): Promise<Schedule> => {
    half = true;
    let now = await setSwitch(false), at = i;
    if (now.stops[i]?.other?.some((x) => x.startsWith('or ') || unfinished(x)) || strange(now.stops[i], target[0]) || !fits(now.stops[i], target[0])) {
      await setPlan(target, places);
      half = true; at = 0;
      now = await plan();
    }
    const other = target.flatMap((x, k) => (k && !sameStop(x, now.stops[(at + k) % target.length] ?? { planet: '' }) ? [k] : [])), there0 = (k: number): Shown => now.stops[(at + k) % target.length];
    // Conditions change in place; a stop with one too many, or in front of its others one too few, is taken out and added again.
    const differs = now.stops.length !== target.length || other.some((k) => there0(k).planet !== target[k].planet || !!there0(k).other || !fits(there0(k), target[k]));
    let kept = 1;
    if (differs) ({ now, at, kept } = await prune(now, at, target));
    await setWaits(at, target[0]);
    if (differs) for (const [k, s] of target.entries()) { if (k >= kept) await addStop(k, s, places); }
    else for (const k of other) await setWaits((at + k) % target.length, target[k]);
    now = await plan();
    const there = (x: Shown): Shown => ({ ...x, other: undefined });
    if (now.current !== at + 1 || now.stops.length !== target.length || !target.every((x, k) => sameStop(k ? x : there(x), k ? now.stops[(at + k) % target.length] : there(now.stops[at])))) refuse(`the plan reads: ${planText(now.stops)}, stop ${now.current} is next; the platform stays paused. ${again}`);
    half = false;
    return now;
  };

  const run = async (): Promise<void> => {
    await guard();
    let asked = o.stops ?? [];
    let stops: Stop[] = [], places: string[] = [];
    if (asked.length) {
      places = await readPlaces(h);
      const c = checkStops(asked, places);
      if ('fault' in c) return refuse(`${c.fault}; nothing was changed`);
      stops = c.stops;
      const unknown = (await readItems(h, '-', stops.flatMap((s) => (s.item ? [s.item] : [])))).unknown;
      if (unknown.length) refuse(`no such item: ${unknown.join(', ')}; nothing was changed`);
    }
    const { hub, others: fleet } = await remote.enter(o.platform);
    const ready = await lookAround(hub), ship = shipOf(ready.thrusters, hub), wires = ship ? await readWires(h) : null;
    const now = await flight(), open = wires?.tanks.filter((t) => !t.wired) ?? [];
    // Wires are drawn only over a planet, and only after all that may refuse this call: until then it is judged as if they hung.
    let wired = stops.length !== 1 && wirable(wires) && (!open.length || now.at !== null);
    const openHub = async (): Promise<void> => {
      const opened = async (): Promise<boolean> => { await h.click(await pointOf(hub)); return (await until(() => readHub(h), (x) => x !== null, 2000)).held; };
      if (await opened()) return;
      await remote.emptyHand(); // whatever took the click: a ghost in the hand, a window
      await remote.closeWindows();
      if (!(await opened())) refuse(`the hub window did not open. ${again}`);
    };
    await openHub();
    const mended = o.ledgerOnly ? '' : await mendGroups(h, tree);
    if (mended) told.push(mended);
    const inHub = await readHub(h), stock = totals(inHub?.stacks ?? []);
    const full = inHub && !inHub.free ? jammed(inHub, stock, totals(inHub.stacks.map((x) => ({ name: x.name, count: 1 }))), (await readKind(h, MAGAZINES[0])).stack) : '';
    ready.jammed = !!full;
    if (o.start) res.hub_cargo = Object.fromEntries(Object.entries(stock).filter(([n]) => !(CRITICAL_SPARES as readonly string[]).includes(n)));
    if (full || hurt.length) res.warning = [full, hurtText(hurt, stock['repair-pack'] ?? 0)].filter(Boolean).join('. ');
    // What hangs in the drop slots has not gone down, and leaves with the ship.
    const hung = (o.dryRun || o.start) && now.at !== null ? Object.entries(totals(inHub?.drop ?? [])).map(([n, k]) => `${k} ${n}`).join(', ') : '';
    if (hung) res.warning = [res.warning, `the drop slots still hold ${hung}: not gone down to ${now.at} yet, a ship that leaves takes them along`].filter(Boolean).join('. ');
    ready.hub_magazines = res.hub_magazines = sum(stock, MAGAZINES);
    Object.assign(ready, { free: inHub?.free, rockets: sum(stock, ROCKETS), railgun_ammo: sum(stock, RAILGUN_AMMO) });
    if (ship) res.layout = ship.name;
    const requests = wired ? await readAsked(h) : [];
    let s = await plan();
    const asked_ = wired ? requests : await readAsked(h);
    const ledgerOf = (below: Below): (() => string[]) => () => {
      const over = now.at, held = noSupply(over, need) && ready.thrusters.length > 0, covered = over === HOME || measured(over, need), magazines = leaveNeed(over, need);
      const gates = [{ label: 'magazines in the hub', have: ready.hub_magazines, need: magazines, ...(holds(ready, over, need).some((x) => hubShort(ready, over, need).includes(x)) ? { short: 'magazines' } : {}) },
        ...ammoGates(ready, { rockets: need.rockets, railgun: need.railgun }, covered ? TURRET_MAGAZINES : 1),
        ...([[FUEL, ready.fuel], [OXIDIZER, ready.oxidizer]] as const).map(([label, have]) => ({ label, have, need: fluidNeed(over, need), ...(have < fluidNeed(over, need) ? { short: label } : {}) }))];
      return ledgerLines({ size: inHub?.size ?? 0, free: inHub?.free ?? 0, hub: stock, weapons: ready.weapons ?? [], fluids: ready.fluids ?? {}, thrusters: ready.thrusters, reactors: ready.reactors ?? [], requests: asked_, over, atRisk: below.goods,
        gates, ...(held ? { gateNote: `nothing holds it over ${over}, no rocket comes up there` } : {}) });
    };
    if (o.ledgerOnly) {
      need = { ...needOf(ship, o.minMagazines, false, s.stops), rockets: o.minRockets, railgun: o.minRailgunAmmo };
      tell(now, s);
      ledger = ledgerOf(now.at === null ? { goods: [], way: 0, tick: 0, waited: 0 } : await readBelow(h));
      looked = true;
      res.ok = true;
      return;
    }
    /** No stops with start true for a ship that does not run: the plan that stands, from the stop it is at, is checked like any start and switched on; no stop of it is written. */
    const asIs = !asked.length && o.start === true && !o.dryRun && !o.hold && s.stops.length > 0 && (!s.automatic || hangs(now));
    if (asIs) asked = stops = [...s.stops.slice(s.current - 1), ...s.stops.slice(0, s.current - 1)].map((x) => ({ planet: x.planet, ...(x.wait_seconds !== undefined ? { wait_seconds: x.wait_seconds } : {}) }));
    const trip = stops.length && !o.hold ? stops : s.stops;
    need = { ...needOf(ship, o.minMagazines, o.goAnyway === true, trip), wired, load: loadsOf(requests), ...(o.minRockets ? { rockets: o.minRockets } : {}), ...(o.minRailgunAmmo ? { railgun: o.minRailgunAmmo } : {}) };
    /** Nothing can be sent up to it where it stands. */
    const cutOff = noSupply(now.at, need);
    if (cutOff && hurt.length && !stock['repair-pack']) res.warning = `${res.warning}. No rocket can come up over ${now.at}: repair it over ${HOME}`;
    /** What is said of a round trip whose tanks the plan does not see. */
    const unwired = (x: Schedule, old: boolean): string => {
      const stop = stops.length > 1 && ship && !need.wired ? x.stops.find((p) => p.planet === HOME) : undefined;
      if (!stop || (old && stop.fluid === undefined)) return '';
      const why = !wires?.tanks.length ? 'it has no storage-tank' : !wires.known ? 'circuit-network is not researched' : now.at === null && wirable(wires) ? 'wires are drawn only over a planet: give the same stops again there' : `its tanks could not be wired to the hub${standing.length ? `, only the one at ${standing.join(' and the one at ')} is` : ''}`;
      return stop.fluid === undefined ? `over ${HOME} it waits for its tanks by the clock: ${why}. Elsewhere its plan does not look at the fuel` : `the plan does not see its tanks: ${why}. ${stop.least === undefined ? `Over ${HOME} it leaves after ${stop.bound} s` : 'So it leaves no planet by itself any more, it waits for their fuel: put that right, or go_anyway true sends it off straight home to nauvis, elsewhere only with fluids enough'}`;
    };
    let given = stops, plain = loadWaits(asked, stops, need); // as asked and checked
    stops = plain;
    const flies = ready.thrusters.length > 0, planned = !flies && !!ready.ghosts?.[THRUSTER];
    if (flies && !o.hold) res.min_magazines = leaveNeed(now.at, need); // hold names what its stop waits for
    const lacks = flies ? notReady(ready, now.at, need) : planned ? ['the thruster is still a ghost: it cannot fly yet', ...unbuilt(ready)] : ['no thruster: it cannot fly'];
    const finish = 'finish the platform with platform_build, or wait until the hub has built the thruster';
    if (lacks.length) res.not_ready = lacks;
    /** Ends what is said of a platform that cannot fly: which others there are. */
    const elsewhere = `${otherPlatforms(fleet)}${fleet.length ? '. The list shows no thrusters: platform_go with dry_run true and a name says whether that one flies' : ''}`;
    if (flies && now.at !== null && hubShort(ready, now.at, need).length && platesFeed((await readSurface(h)).things)) res.advice = `${res.platform} ${PLATES_BETTER}`;
    tell(now, s);
    // Under what the way home needs no condition lets it go any more: said in every answer, while the magazines on board still give time to bring some.
    const alarm = flies ? magazinesGone(ready.hub_magazines, now.at, need) : '';
    if (alarm) res.warning = [res.warning, alarm].filter(Boolean).join('. ');
    const below: Below = now.at === null ? { goods: [], way: 0, tick: 0, waited: 0 } : await readBelow(h), idle = standsStill(`${h.name}|${res.platform}|${now.at}`, below);
    ledger = ledgerOf(below);
    const unloading = below.goods.map((x) => `${x.count} ${x.item}`).join(', ');
    const groups = await readGroups(h), load = groups && now.at !== null && loadStill(groups.key, below.load ?? null, groups.tick);
    // A person or another call has let it go meanwhile: what was left unfinished is over.
    if (groups && s.automatic) { recordPaused(groups.key, undefined); if (!hangs(now)) recordEmptied(groups.key, undefined); }
    /** A call stopped half way has paused it, and its plan may lack stops and conditions. */
    const cut: (Paused & { call?: string }) | undefined = groups ? leftPaused(groups.key) : undefined;
    // A bare start would switch on what that call left half written, and clear the record that a repeat of it needs.
    if (asIs && cut && !cut.hold) refuse(`a call of platform_go was stopped while it changed the plan, and what stands may be only half of it: ${planText(s.stops)}. Nothing was changed. Next: repeat that full call, with all its stops and start true`);
    const low = (from: string | null, hold: 'here' | 'next' | ''): string => (flies && !noSupply(from ?? heads, need) && !lowTanks(ready, from, need).length ? lowFuel(res.fuel!, res.oxidizer!, from, hold) : '');
    const say = (...parts: string[]): string => parts.filter(Boolean).join('. ');
    /** The plan waits for fluids it does not see: true of a look, and of a call that changed nothing. */
    const blind = !wires || !s.stops.some((x) => x.fluid) || (wirable(wires) && !open.length) ? '' : `its plan waits for fuel it does not see, so it may never leave by itself: ${!wires.tanks.length ? 'it has no storage-tank' : open.length ? `the tank at ${open.map(at).join(' and the one at ')} has no wire to the hub` : 'the hub does not send its signals to the plan'}. ${wirable(wires) ? `The same stops with start true ${now.at === null ? 'over the next planet ' : ''}draw the wire again` : `${wires.tanks.length ? 'Wire it to the hub again' : 'Build the tank again with platform_build'}, or go_anyway true with the next planet first sends it off (another planet than ${HOME} only with fluids and vital parts in order)${MAY}`}`;
    const spares = flies ? lowSpares(stock, now.at, !cutOff) : '', first = flies ? firstFlights(stops, ship, s.stops, now.at) : [];
    const unproven = !!ship && !ship.proven!.length;
    const unknown = !first.length ? '' : unproven ? `${ship.name} has no proven route yet: no flight of it to ${first.join(', ')} is on record, and the asteroids there may break it` : ship ? `${ship.name} was flown only between ${ship.proven!.join(' and ')}, never to ${first.join(', ')}: the asteroids there may break it` : `no ship was measured on a flight to ${first.join(', ')}: the asteroids there may break it`;
    const anyway = `go_anyway true lets it fly all the same${MAY}`, gambleOnly = `only go_anyway with min_magazines ${LOSE_SHIP} flies all the same, and the ship may be lost${MAY}`;
    /** The plan this order finds: after a stopped call the one the ship had before that, for what it waited for is not dropped by an order that never came to its end. */
    const had = stood(s, now.at, cut), before: Schedule = { automatic: !!had.ran, current: 1, stops: had.was ?? [], interrupts: 0 };
    // Loads the hub no longer requests are not carried over into a plan this call writes. Only a plan that sees the tanks is written from the requests.
    // A hold, a ship tuned with ship_wait and loads noted as kept are left as they are.
    const requested = new Set(requests.filter((x) => x.min > 0 && (!x.from || x.from === HOME)).map((x) => x.name));
    const named = new Set((o.stops ?? []).flatMap((x) => (x.item ? [x.item] : []))), kept = keptLoads(groups?.key ?? '');
    const byHand = o.tuned?.(res.platform!), spared = new Set([...named, ...kept]);
    const fresh = (x: Shown): Shown => (wired && !byHand && !o.hold ? dropStale(x, requested, spared) : x);
    /** What the tuned plan waits for over Nauvis that neither a request nor the call asks for. */
    const handed = byHand ? loadItems(s.stops.find((x) => x.planet === HOME)).filter((x) => !requested.has(x) && !named.has(x)) : [];
    before.stops = before.stops.map(fresh);
    const stale = s.stops.some((x) => fresh(x) !== x);
    // go_anyway lifts what holds this departure, never what the plan waits for later: so the stop where it stands goes last over Vulcanus too.
    const stop = s.stops[s.current - 1], here = now.at !== null && stop?.planet === now.at, i = s.current - 1;
    /** Between planets the same round in another order is the same plan: it goes on to the stop it flies to, whichever the call names first. */
    const heads = now.at === null ? cut?.to ?? stop?.planet : undefined, broken = heads !== undefined && heads !== stop?.planet || !sameWay(given, s.stops, i), begun = cut?.to ? given.findIndex((x) => x.planet === cut.to) : -1;
    const circle = !heads || o.turnRound || o.hold ? null : !broken ? sameWay(given, s.stops, i) : begun < 0 ? null : [...given.slice(begun), ...given.slice(0, begun)], later = circle ? given.indexOf(circle[0]) : 0;
    const under = circle ? `the ship is already under way to ${heads}` : '';
    if (later) { const turn = <T>(l: T[]): T[] => [...l.slice(later), ...l.slice(0, later)]; asked = turn(asked); given = turn(given); plain = turn(plain); }
    /** The ship stands at the first stop the call names, whatever its plan is, also paused, as a stopped call leaves it: the order has been carried out, or it is a new one.
     *  It is not sent off: this stop is kept, and it goes on automatic. A single stop has no other to be sent to. */
    const arrived = !asIs && now.at !== null && o.start === true && o.goAnyway === true && !o.hold && given[0]?.planet === now.at && (given.length > 1 || !s.automatic);
    /** The plan in force is just what this call would set. */
    const repeats = (): boolean => arrived && here && stops.length === s.stops.length && stops.every((x, k) => sameStop(x, s.stops[(i + k) % s.stops.length]));
    // From where nothing can be sent up the start for another planet needs no go_anyway.
    const home = now.at === HOME, off = cutOff && (o.start === true || !!o.dryRun) && !o.hold && !!given.length && given[0].planet !== now.at;
    const leave = off || o.goAnyway === true && o.start === true && !arrived && (home || measured(now.at, need)), wanted = leave ? inTurn(plain, now.at) : plain;
    // The plan is known in either order (over Nauvis it waits then at its first stop) and, under way, also an older one: set anew it could turn the ship round.
    const set = (here: boolean): Stop[] => { if (arrived) return safeStops(plain, need, false); const r = safeStops(wanted, need, here); return need.wired && here && !leave ? homeFirst(r) : r; };
    const older = (here: boolean): boolean => !stayShort(s.stops) && olderPlan(s.stops, inTurn(given, here ? HOME : null), safeStops(wanted, { ...need, wired: false }, here), need);
    /** Its plan in force would not let it stay for its cargo: set anew also under way. */
    const stayShort = (plan: Shown[]): boolean => { const home = plan.find((x) => x.planet === HOME); return !!home && magazinesOf(home) > 0 && magazinesOf(home) < stayMagazines(plan, need); };
    /** How a call sends it off from where it stands. */
    const sendOff = (next: string): string => `the same stops with ${next} first and ${cutOff ? 'start true' : `go_anyway true${MAY}`}`;
    let known = false, turned = '', refusals: string[] = [];
    /** The plan in force changed where it differs: from the stop where the ship stands, whose wait is only added to, on. Null: the stops are set as they are. */
    let place: Shown[] | null = null, wants: Stop | null = null, odd = '';
    const own = ({ other, ...x }: Shown): Shown => x;
    const decide = (): void => {
      stops = set(home);
      refusals = []; turned = ''; thin = '';
      // Set anew the plan would begin with its first stop and send the ship off from a stop it still waits at. By the clock over Nauvis it is set anew all the same: by facts it leaves sooner, and a ready ship at once.
      const inRound = before.stops.length && !o.goAnyway && !leave && !o.hold && flies && (!home || before.stops[0].bound !== undefined) ? sameWay(stops, before.stops, 0) : null, shown = fromHere(s);
      place = inRound && inRound.map((x, k) => (!k || (before.stops[k].fluid !== undefined && x.fluid === undefined) ? stricter(k ? own(before.stops[k]) : before.stops[k], x) : x));
      // Waiting at its stop over Nauvis a ready ship would sit out the hour, a paused one from the start again: set anew it leaves. So does one that shall leave anyway.
      const anew = (o.start === true || off) && (leave || (home && (!s.automatic || !holds(ready, HOME, need).length))) && stops[0]?.planet !== now.at && here;
      // While it waits safely over Nauvis for what it lacks, setting the same round anew would only pause it.
      const waiting = home && !o.goAnyway && waitsSafely(s, need) && holds(ready, HOME, need).length > 0;
      const same = (x: Stop): Stop => (x.planet === HOME && !x.fluid ? { ...x, wait_seconds: Math.max(x.wait_seconds ?? 0, s.stops.find((p) => p.planet === HOME)?.wait_seconds ?? 0) } : x); // an older plan with a longer wait
      // "Or" may let it go: such a stop is set anew with all its conditions as and.
      const either = !!before.stops[0]?.other?.some((x) => x.startsWith('or ') || unfinished(x));
      if (place && either) place = place.map(own);
      known = arrived ? repeats() : heads && o.turnRound && stops[0]?.planet !== heads ? false : circle ? samePlan(stops, shown) || !cut && !stayShort(shown) && olderPlan(shown, given, safeStops(plain, { ...need, wired: false }, false), need) : place ? !either && place.length === shown.length && !strange(shown[0], place[0]) && place.every((x, k) => sameStop(k ? x : own(x), k ? shown[k] : own(shown[k]))) : !anew && ((waiting && sameRound(stops.map(same), s.stops)) || samePlan(stops, s.stops) || samePlan(set(!home), s.stops) || (now.at === null && !cut && (older(false) || older(true))));
      if (stale && !arrived) known = false;
      if (asIs) { known = true; place = null; }
      wants = !asIs && inRound?.[0] || null;
      /** Why this call would not start it, or not turn it: a look with the same stops says it beforehand. */
      const least = hubNeed(now.at, needOf(ship, undefined, true, trip));
      if (flies && !o.goAnyway && o.minMagazines !== undefined && o.minMagazines < least) refusals.push(`min_magazines ${o.minMagazines} is under the ${least} this ship needs${now.at ? ` over ${now.at}` : ''}: go_anyway true sets it lower${MAY}, 0 takes the safe number`);
      if (flies && stops.length && !o.hold) {
        turned = known || place ? '' : turning(now, heads ? { ...s, current: 1, stops: [{ planet: heads }] } : s, stops[0].planet, ready.hub_magazines, need, o.turnRound === true);
        if (turned) refusals.push(turned);
        const n = leaveNeed(now.at, need), off = !known && !place && stops[0].planet !== now.at, waitsFor = here ? magazinesOf(place?.[0] ?? stop) : 0, soon = (known || !!place) && s.stops.length > 1 && waitsFor < n;
        // Waiting by a plan that holds it, it is safer than paused with a new one. Over Nauvis the new plan is the safer one, there it is set.
        if (here && !home && s.automatic && !o.goAnyway && (off || soon) && planHolds(s, ready.hub_magazines, need) && holds(ready, now.at, need).some((x) => hubShort(ready, now.at, need).includes(x)))
          refusals.push(`${off ? `this sends it off now with ${ready.hub_magazines} of ${n} magazines` : `the hub has ${ready.hub_magazines} of ${n} magazines, and its plan lets it leave with ${waitsFor}`}. It waits on by its plan. To keep it here longer: hold true with ${now.at} as the only stop and its new wait; to let it go: go_anyway true${MAY}`);
        odd = stops.length === 1 && noSupply(stops[0].planet, need) ? `over ${stops[0].planet} nothing can be sent up to it, and with a single stop it would stay there until its guns are empty: give ${HOME} as the second stop`
          : !cutOff && place && either && before.stops[0].other!.some((x) => !x.startsWith('or ') && !unfinished(x)) ? `the stop over ${now.at} has conditions this tool does not know (${before.stops[0].other!.join(', ')}) and cannot be added to` : '';
        if (odd) refusals.push(odd);
        // What the pad below asks for flies another round when the ship leaves before it is down. A stop here waits long enough, also one by facts (UNLOAD_SECONDS).
        const next = place?.[0] ?? (known ? stop : stops[0]), away = next.planet !== now.at;
        if (unloading && away && (o.goAnyway || !holds(ready, now.at, need).length) && !((o.goAnyway || cutOff) && idle >= STUCK_TICKS) && !(cutOff && ready.hub_magazines <= NO_SUPPLY_MAGAZINES))
          refusals.push(`the landing pad on ${now.at} asks for what the hub still holds: ${unloading}. ${idle >= STUCK_TICKS ? `Nothing has gone down for ${Math.floor(idle / 60)} s, the pad may be full: make room in it, or go_anyway true lets it leave with them${MAY}` : `They go down by themselves in about ${unloadSeconds(below)} s: call again then. When nothing goes down for 60 s, ${cutOff ? 'the same call' : 'go_anyway true'} lets it leave with them${cutOff ? '' : MAY}`}`);
        if (below.load && load && away && !o.goAnyway && !cutOff && loadLeft(load) && !holds(ready, now.at, need).length)
          refusals.push(`a silo on ${now.at} loads a rocket for this ship, and it is waited for. When it has not come in ${loadLeft(load)} s, the same stops with start true let the ship go without it (${LOAD_TICKS / 60} s without growth of the load, ${LOAD_LATEST / 60} s in all); go_anyway true at once${MAY}`);
        // Flying straight home is always allowed: over a planet without a silo waiting only costs more.
        const planets = given.map((x) => x.planet), homeOnly = (to: string): boolean => now.at !== HOME && to === HOME;
        if (need.known && now.at !== null && away && !homeOnly(next.planet) && (o.goAnyway || !holds(ready, now.at, need).length)) short(now.at, planets);
        // Parts hurt, missing or dry tanks: go_anyway does not send it on with them, the gamble does. Straight home stays free.
        const dest = planets.find((p) => p !== now.at);
        if (now.at !== null && (o.start === true || o.dryRun) && !gamble && dest && dest !== HOME) {
          const ghosts = unbuilt(ready), dry = o.goAnyway ? lowTanks(ready, now.at, need) : [];
          // Without go_anyway holds() has these over Nauvis already, and fluids too; over a planet without supply it holds nothing.
          const broken = [...hurt, ...(o.goAnyway || noSupply(now.at, need) ? [...faults(ready), ...ghosts] : now.at !== HOME ? ghosts : [])];
          const ways = [...(broken.length ? ['platform_build and repair-pack in the hub put the parts right'] : []), ...(dry.length ? [madeIn(ready, now.at, need) || 'wait or bring fuel'] : [])];
          if (ways.length) refusals.push(`it cannot go on to ${dest} like this: ${[...broken, ...dry].join('; ')}. ${ways.join('; ')}. Only go_anyway with min_magazines ${LOSE_SHIP} flies all the same, and the ship may be lost${MAY}${s.automatic ? '. Its plan may still fly it: the same stops with start false hold it' : ''}`);
        }
        // Where it stands named first: it leaves by itself once that stop is over, for the planets named after.
        if (need.known && now.at !== null && !away && (o.start === true || o.dryRun)) {
          const k = Math.max(0, planets.indexOf(now.at)), round = [...planets.slice(k), ...planets.slice(0, k)], to = round.find((p) => p !== now.at);
          if (to && !homeOnly(to)) short(now.at, round, next);
        }
      }
    };
    /** stays: the stop it waits at first. One that itself waits for enough magazines, and lets it go with no fewer, is safe with any number on board. */
    const short = (from: string, planets: string[], stays?: Shown): void => {
      const legs = legsToLoad(from, planets, (p) => noSupply(p, need)), inHub = need.plates ? Math.floor((stock[PLATE] ?? 0) / 4) : 0;
      const plates = Math.min(inHub, legs.length * LEG_MINUTES * MADE_A_MINUTE), have = ready.hub_magazines + plates;
      const total = (k: 'least' | 'most'): number => legs.reduce((n, l) => n + l[k], 0), needed = total('least'), most = total('most'), end = legs.at(-1)?.to;
      if (stays && magazinesOf(stays) >= needed && !stays.sinks && !stays.other?.some((x) => x.startsWith('or '))) return;
      const aboard = `${have} magazines aboard${plates ? ` (${ready.hub_magazines} in the hub, ${plates} made from iron-plate on the way)` : ''}`, way = legs.map((l) => `${l.from} to ${l.to} ${l.least}`).join(', ');
      if (have >= needed) {
        if (have < most) thin = `the magazines may not last: ${aboard}, up to ${most} were measured for ${way.replace(/ \d+/g, '')}`;
        return;
      }
      if (gamble) return;
      let used = 0;
      const dry = legs.find((l) => (used += l.least) > have)!;
      const send = noSupply(from, need) ? `name ${HOME} as the first stop, nothing can be sent up over ${from}` : `send up ${most - have} ${MAGAZINES[0]} with launch_rocket from a silo on ${from}`;
      // Where the hub gains magazines, more plates than the legs have time for can close the gap by waiting.
      const gain = need.per_minute[from]?.magazines ?? 0, gap = needed - have;
      const wait = ready.hub_magazines + inHub < needed || have >= ready.hub_magazines + inHub ? ''
        : gain > 0 ? `. Or wait: iron-plate needs time to become magazines, about ${Math.ceil(gap / gain)} minutes here over ${from}, then call again`
        : `. The iron-plate on board needs time, and waiting over ${from} does not gain magazines: its guns use more than it makes`;
      refusals.push(`the magazines do not last: ${aboard}, at least ${needed} are needed until it can load again${end && !noSupply(end, need) ? ` over ${end}` : ''} (${way}), it runs dry on the way from ${dry.from} to ${dry.to}; ${send}${wait}. Only to lose the ship on purpose: go_anyway true with min_magazines ${LOSE_SHIP}${MAY}`);
    };
    decide();
    tuned = stops.length ? o.tuned?.(res.platform!) : undefined;
    /** What this call's stops would take from tuned conditions: nothing when it writes none, or repeats a stopped call. */
    let stands = false, adds = false;
    const loses = async (): Promise<string[]> => {
      if (!tuned || known || cut?.call === call || !flies) return [];
      const now = (await readStops(h))?.stops ?? [];
      stands = !!o.hold || standsAs(o.stops ?? [], now);
      if (!o.hold) return conditionLoss(now, place ?? stops);
      const i = s.current - 1, p = s.stops[i];
      if (!p || !now[i] || given[0]?.planet !== p.planet) return [];
      adds = [given[0].item, o.minMagazines ? MAGAZINES[0] : ''].some((x) => x && !now[i]!.conditions.some((c) => c.type === 'item_count' && c.item === x));
      return conditionLoss([now[i]], [holdStop(p, given[0]) ?? p]);
    };
    /** Which next call the refusal names, by what this call asked for. */
    const askedFor = (): Asked => {
      if (!stands) return 'anew';
      if (o.hold) return adds ? 'add' : 'stands';
      if (!s.automatic) return o.start ? 'start' : 'stands';
      if (!o.start) return 'pause';
      return o.goAnyway && now.at !== null && o.stops![0]!.planet !== now.at ? 'send' : 'stands';
    };
    let loss: string[] = [], dropped: string[] = [];
    /** The stops this call's plan would no longer have; after a stopped call, of the plan the ship had before it. */
    const drops = (): string[] => (known || cut?.call === call || !flies || o.hold || !stops.length ? [] : droppedStops(before.stops.length ? before.stops : s.stops, place ?? stops));
    /** The stops of the plan this call's stops would take planets from, or cut: it is written over only with replace_schedule. None: nothing goes. */
    const shrinks = (): string[] => {
      const had = (before.stops.length ? before.stops : s.stops).map((x) => x.planet), next = place ?? stops;
      return known || cut?.call === call || !flies || o.hold || !next.length || (next.length >= had.length && !droppedStops(had.map((planet) => ({ planet })), next).length) ? [] : had;
    };
    /** For the tool's line on the team board: what replace_schedule took. */
    const taken = (): void => {
      const had = shrinks(), cutTo = had.length && !dropped.length ? [`the plan is cut from ${had.length} to ${(place ?? stops).length} stops`] : [];
      const lost = [...droppedWords(dropped), ...cutTo, ...loss];
      if (o.replaceSchedule && lost.length) res.replaced = { stops: (o.hold ? s.stops : place ?? stops).map((x) => x.planet), lost };
    };
    const keep = async (): Promise<void> => {
      loss = await loses();
      if (loss.length && !o.replaceSchedule) refuse(`nothing was changed: ${lossRefusal(tuned!, loss, askedFor(), drops())}`);
      const had = shrinks();
      if (had.length && !o.replaceSchedule) refuse(`nothing was changed: ${shrinkRefusal(had, (place ?? stops).map((x) => x.planet))}`);
    };
    const replacedWords = (loss: string[]): string => (loss.length ? `replace_schedule changes these wait conditions: ${loss.join('; ')}` : '');
    if (o.dryRun || (!stops.length && !o.hold)) {
      looked = true;
      loss = await loses(); // a look refuses nothing: it says what a real call would meet
      dropped = drops();
      const leaves = s.automatic && now.at !== null && s.stops.some((x) => x.planet !== now.at), little = low(now.at, leaves ? 'here' : s.automatic && now.at === null ? 'next' : '');
      const goesOn = (held: string[]): boolean => (waitsThere(s, now.at, need) && planHolds(s, ready.hub_magazines, need) && onlyHub(ready, now.at, held, stop)) || waitsFuel(ready, now.at, held, place?.[0]);
      const loose = flies && !asked.length ? say(unsafePlan(s, need, now.at), byClock(s, need, now.at)) : '';
      const stuck = holds(ready, now.at, need), guns = flies && waitsThere(s, now.at, need) ? gunsUse(ready.hub_magazines, now.at!, need, true, s.stops[s.current - 1]?.sinks) : '', no = refusals.length ? `with start true refused: ${refusals.join('; ')}` : stops.length && here && !home && s.automatic && !known && !o.hold && (place ? stuck.length && !goesOn(stuck) : stops[0].planet !== now.at)
        ? (stuck.length && !o.goAnyway ? `with start true this plan is set and the ship is paused here: ${stuck.join('; ')}` : 'with start true this sends it off now')
        : place && !known && (!stuck.length || o.goAnyway || goesOn(stuck)) ? `with start true the plan is changed where it differs, over ${now.at} it goes on waiting` : !known && stops.length && !o.hold && flies && s.automatic && now.at === null ? 'with start true this plan is set anew, which pauses the ship under way for about 8 s' : '';
      const goes = under && later ? `${under}: this round in another order would not turn it` : '';
      const stay = flies ? say(stayNote(s.stops, need) || stayNote(stops, need), shortWords(stops, need, asked)) : '';
      const single = flies && !o.hold && s.stops.length === 1 ? `its plan has only one stop, ${s.stops[0].planet}: ${cut ? 'a call was stopped half way, and' : ''} it does not leave there by itself. For a round trip give all its stops with start true`.replace(':  ', ': ') : '';
      if (blind || no || goes || little || spares || unknown || loose || guns || stay || single) res.note = say(blind, single, goes, no, unknown, spares, guns, stay, little, loose);
      res.next = planned ? say(finish, elsewhere) : !flies ? say('this platform cannot fly', elsewhere) : say(blind, unknown && ship ? `${unknown}; ${gambleOnly}` : '', advice(now.at, leaves, s, ready, !!little), wrecked(ready, now.at) && holds(ready, now.at, need).length ? '' : spares, guns, little, loose); // a wreck is told once what to send up
      const short = here && s.automatic && stop.item && (stock[stop.item] ?? 0) < stop.count! ? stop.item : '', asks = short && await readShip(h), why = asks ? whyWaits(asks, short) : '';
      if (why) res.note = say(res.note ?? '', why);
      const had = shrinks(), refusedToo = (loss.length > 0 || had.length > 0) && !o.replaceSchedule;
      if (!refusedToo) res.note = say(res.note ?? '', ...droppedWords(dropped), replacedWords(loss)) || undefined;
      else res.note = say(res.note ?? '', `without replace_schedule true a real call of this is refused: ${loss.length ? tunedWords(tuned!, loss, dropped) : shrinkRefusal(had, (place ?? stops).map((x) => x.planet))}`);
      if (s.automatic && hangs(now)) {
        const again = groups && below.load && wasEmptied(groups.key) ? AGAIN(s.stops.find((x) => x.planet !== now.at)?.planet) : '';
        res.note = say(notRunning(res.platform!, now.at!, s.stops, !!again), 'the game shows no schedule: the plan was touched while a rocket was loaded for the ship or on its way up, and does not go on by itself. ' + (again || 'The same stops with start true start it'), res.note ?? '');
        res.line = `SCHEDULE NOT RUNNING (see note). ${res.line}`;
      }
      res.ok = true;
      return;
    }
    if (planned) refuse(`the thruster of this platform is still a ghost, it cannot fly yet; nothing was changed. Next: ${finish}. ${elsewhere}`);
    if (!flies) refuse(`this platform has no thruster and cannot fly; nothing was changed. Next: ${fleet.length ? 'where the order means a ship that flies, name that one' : 'finish it with platform_build'}. ${elsewhere}`);
    if (o.hold) {
      await keep();
      await holdHere(now, s, given[0], given.length, stock, ready.hub_magazines, o.minMagazines || undefined, groups?.key ?? '', cut);
      if (loss.length) res.note = say(res.note ?? '', replacedWords(loss));
      if (s.stops.length > 1) taken();
      return;
    }
    if (unknown && ship && !gamble && !(o.start === false && first.every((p) => s.stops.some((x) => x.planet === p)))) refuse(`${unknown}; nothing was changed. Next: ${unproven ? `for its first flight load it in full, then ${gambleOnly}` : `stops among ${ship.proven!.join(', ')}; ${gambleOnly}`}`);
    if (turned) refuse(`${turned}. Nothing was changed`);
    const doneAlready = (): void => {
      const next = s.stops[(i + 1) % s.stops.length].planet;
      res.line = `done already, nothing was changed: this plan is in force and the ship arrived here, its wait began ${Math.floor(below.waited / 60)} s ago${unloading || below.way ? `, unloading${unloading ? `: ${unloading} still on board` : ''}` : ''}. ${stop.ends !== undefined ? 'Its plan there' : 'It leaves when all of this holds'}: ${planText([stop, stop]).split(', 2. ')[0].slice(3)}. ${res.line}`;
      res.next = `other work, it leaves by itself. To send it off now: ${sendOff(next)}`;
      res.ok = true;
    };
    // A wire is gone, by a break or a hand: this call draws it again, until then the plan never sees the fuel.
    let rewired = '';
    if (repeats() && s.automatic && !hangs(now) && !(wired && open.length)) return doneAlready();
    const refused = (): void => {
      if (o.start && refusals.length) refuse(`not started: ${refusals.join('; ')}. Nothing was changed`);
      if (odd) refuse(`${odd}. Nothing was changed`);
    };
    refused();
    await keep();
    const gone = o.start && now.at !== null ? notAboard(o.launched ?? [], res.platform!, now.at, below.tick, stock, need.plates) : [];
    if (gone.length) {
      const gate = askedAgain(h.bridge, `aboard ${res.platform} ${now.at} ${gone.map((x) => x.split(' ').at(-1)).join()}`);
      gate.note();
      if (!gate.again) refuse(`not started, nothing was changed: not all aboard ${res.platform}: the hub holds ${gone.join(', ')} sent up by rocket in the last ${LAUNCHED_TICKS / 3600} minutes (the pad below may have taken it, see pad_request; a rocket still on its way takes about 35 s). To start all the same, make the same call again within 2 minutes`);
    }
    if (o.start && now.at !== null) res.cargo_checked = true;
    if (wired && open.length && plain.some((x) => x.planet === HOME)) {
      await h.tap('toggle-menu');
      if (!(await until(() => readHub(h), (x) => x === null, 1500)).held) refuse(`the hub window did not close. Nothing was changed. ${again}`);
      wired = await wireTanks(hub, wires!);
      if (wired && s.stops.some((x) => x.fluid)) rewired = 'a tank had lost its wire to the hub: drawn again. ';
      await openHub();
      if (!wired) { need = { ...need, wired, load: [] }; decide(); if (repeats() && s.automatic) return doneAlready(); refused(); await keep(); }
      s = await plan();
    }
    const old = planText(s.stops), t0 = Date.now(), ran = s.automatic, flew = !known && s.automatic && now.at === null, was = waitsThere(before, now.at, need) && planHolds(before, ready.hub_magazines, need);
    // The same round is changed where it differs, each stop where it is: only another round is set from nothing.
    if (repeats()) known = true;
    // Written before the first click, for whoever repeats a call that is stopped now: that it was paused, and where it flew.
    if (groups && (!known || !s.automatic)) pausedFor(groups.key, { on: o.start === true, ...(heads ? { to: heads } : {}), ...stood(s, now.at, cut) });
    if (tuned && !known) res.schedule_written = true;
    dropped = drops();
    if (!known) taken();
    if (!known && ((place && here) || (((arrived && here) || circle) && !broken))) s = await changeHere(i, place ?? stops, places);
    else if (!known) {
      const all = place ?? stops;
      await setPlan(all, places);
      s = await plan();
      if (!samePlan(all, s.stops)) refuse(`the plan reads: ${planText(s.stops)}; the platform stays paused. ${again}`);
    }
    // What the plan that was here still waited for, when it was set or the ship came less than 20 minutes ago (the game's clock of the stop).
    const lost = !known && !place && here && ran && below.waited < REPLACED_TICKS ? [...(stop.item && stop.item !== MAGAZINES[0] ? [{ item: stop.item, count: stop.count! }] : []), ...(stop.counts ?? []).filter((c) => c.sign === '≥')]
      .filter((c) => (stock[c.item] ?? 0) < c.count).map((c) => `${c.count} ${c.item} (the hub has ${stock[c.item] ?? 0})`) : [];
    const replaced = lost.length ? `the plan this replaces still waited over ${now.at} for ${lost.join(' and ')}` : '';
    const over = (await flight()).at, held = holds(ready, over, need), more = others(ready, over, held);
    // A stop that waits by facts holds it from the switch to automatic on; one by the clock only while it runs already. Elsewhere so does one that itself waits for the fluids, when nothing else is missing.
    const waits = held.length > 0 && (over === HOME ? !more.length && waitsSafely(need.wired || place ? { ...s, automatic: true } : s, need) : onlyHub(ready, over, held, s.stops[s.current - 1]) && waitsThere(waitsFuel(ready, over, held, s.stops[s.current - 1]) || (place && was) ? { ...s, automatic: true } : s, over, need) && magazinesOf(s.stops[s.current - 1]) >= leaveNeed(over, need)), go = o.start === true && (!held.length || waits || o.goAnyway === true);
    s = await setSwitch(go);
    if (groups) recordPaused(groups.key, undefined);
    if (groups && !known && (kept.length || handed.length)) {
      const written = loadItems((place ?? stops).find((x) => x.planet === HOME));
      recordKept(groups.key, [...kept, ...handed].filter((x) => written.includes(x)));
    }
    const slowed = flew && go ? `to set the plan the ship was paused under way for about ${Math.max(1, Math.round((Date.now() - t0) / 1000))} s and lost speed` : '';
    if (go) await until(flight, (f) => !f.paused && f.state !== 'paused', 1000);
    let f = await flight();
    let cargo = '', rocket = '';
    if (go && hangs(f)) {
      const stop = s.stops[s.current - 1]?.planet, over = f.at, loads = (await readBelow(h)).load;
      const since = Date.now(), taken = await begin();
      s = await plan(); f = await flight();
      // The plan stands as wanted and only a rocket is in the way: success, but the game does not start it by itself afterwards.
      if (!taken) rocket = loadsAgain ? `it does not move yet: ${loadsAgain}` : `a rocket for the ship is on its way up, or is being loaded (tried for ${Math.round((Date.now() - since) / 1000)} s). It does not move by itself when that is in: the same stops with start true once more then start it, without that it stays over ${over}`;
      if (loads && taken) cargo = stop === over && f.at === null ? `it left ${over} without the rocket a silo below was loading for it: what else its stop there waits for let it go (the latest time, magazines that run low)` : stop === over ? 'a silo below was loading a rocket for the ship: that cargo went back into the silo for a moment, or the game would not take up the plan; it is loaded again' : 'it left without the rocket a silo below was loading for it: that cargo lies in the silo, the requests stay';
    }
    if (rocket) delete res.cargo_checked; // it has not left: the launch records stay
    tell(f, s);
    res.line = `${rewired}${under ? `${under}, ${known ? 'nothing was changed' : 'only what its stops wait for was changed'}. ` : ''}${rocket ? 'set, leaves when the rocket is in and this call is made again. ' : ''}${known ? 'the plan was set already' : 'plan set'}${go ? ', automatic' : ', paused'}. ${res.line}`;
    const little = low(over, !go ? '' : f.at === null ? 'next' : 'here'); // it may have left within this call
    const there = waitsThere(s, over, need), stays = go && (over === HOME ? held.length > 0 && !more.length && waitsSafely(s, need) : waits), made = madeIn(ready, over, need);
    const guns = there ? gunsUse(ready.hub_magazines, over!, need, true, s.stops[s.current - 1]?.sinks) : s.stops.length < 2 ? '' : say(...new Set(s.stops.filter((x) => safeStop(x, need)).map((x) => gunsUse(0, x.planet, need, false))));
    const atNow = place && s.stops[s.current - 1], keeps = atNow && !home && here && !sameStop(own(atNow), wants!) ? `over ${over} it goes on waiting for all its plan named there before (${planText([atNow]).slice(3)}); ${cutOff ? `${HOME} as the first stop` : `go_anyway true sends it off (another planet than ${HOME} only with fluids and vital parts in order)${MAY}`}` : '';
    const left = s.stops.length > 1 && s.stops.some((x) => x.planet === HOME && x.fluid !== undefined) ? unawaited(requests) : [], leaves = left.length ? `over ${HOME} its plan does not wait for these requests: ${left.join(', ')}` : '';
    const note = say(rocket, stays ? `over ${over} it waits by its plan${over === HOME && made ? `: ${made}` : ''}` : go && lacks.length && !rocket ? `it flies ${over === null ? 'on ' : ''}although: ${lacks.join('; ')}` : '', slowed, replaced, go ? thin : '', unknown, spares, guns, loadWords(asked, given, s.stops, need), little, keeps, leaves, arrived && f.at !== null && stops.length > 1 ? `${known ? 'the ship was paused' : `the plan in force was another (${old}): this one is set`}, and over ${f.at} the ship leaves when its ${known ? '' : 'new '}wait holds. To send it off now: ${sendOff(stops[1].planet)}` : '', cargo, latestWords(s.stops, need), stayNote(s.stops, need), shortWords(s.stops, need, asked), unwired(s, known), unsafePlan(s, need, f.at), byClock(s, need, f.at), ...droppedWords(dropped), replacedWords(loss));
    if (note) res.note = note;
    if (o.start && !go) {
      // With a turret empty the refusal says what to load and does not offer the switch.
      const bare = (ready.weapons ?? []).some((w) => !Object.values(w.ammo).some((n) => n > 0));
      const fewer = !bare && held.some((x) => hubShort(ready, over, need).includes(x)) ? '; min_magazines under that needs go_anyway' : '';
      // go_anyway is not offered for what only the gamble flies with.
      const dest = given.find((x) => x.planet !== over)?.planet, unsafe = !cutOff && dest !== HOME && [...faults(ready), ...unbuilt(ready), ...lowTanks(ready, over, need)].some((x) => held.includes(x));
      refuse(`not started: ${held.join('; ')}${fewer}. The plan is set and the platform stays paused. Next: ${todo(ready, over, held)}, then call again with the same stops${bare ? '' : `; ${unsafe ? gambleOnly : given.length > 1 && given[0].planet === over ? `go_anyway true with ${given[1].planet} as first stop sends it off all the same${MAY}` : anyway}`}${spares && !wrecked(ready, over) ? `. ${spares}` : ''}`);
    }
    if (go && f.state === 'no_path') refuse('the platform does not leave: the game says no path. Next: call with other stops');
    res.next = say(rocket ? (loadsAgain ? 'other work until ship_request shows the requests in the hub, then the same call' : 'in half a minute the same stops with start true once more') : go ? 'call platform_go with dry_run true to see where it is' : cutOff ? `${flyHome(now.at!)}, paused it never leaves` : 'call again with the same stops and start true to let it fly', little);
    res.ok = true;
  };
  /** Makes the game take up the plan: the switch off and on, with the requests off meanwhile when a silo loads for them. A rocket on its way up must come first.
   *  A stop here that waits for all requests holds with none asked for: there they are on again before the switch, and once a stay only (on record), or its rocket never fills. */
  const begin = async (hold = false): Promise<boolean> => {
    const p = await plan(), asks = p.stops[p.current - 1]?.planet === (await flight()).at && (await conditions(p.current - 1)).some((c) => c.type === 'all_requests_satisfied');
    const key = (await readGroups(h))?.key ?? '';
    let once = asks && wasEmptied(key);
    pausedFor(key, { on: true, ...(hold ? { hold: true } : {}), ...stood({ ...p, automatic: true }, (await flight()).at) });
    for (const end = Date.now() + RISE_MS; ;) {
      const free: boolean = !(asks && once) && !!(await readBelow(h)).load && await freed(asks);
      once ||= free;
      if (free && asks) recordEmptied(key, true);
      if (!free) {
        half = true;
        await setSwitch(false);
        await setSwitch(true);
        half = false;
      }
      if ((await until(flight, (x) => !x.paused && x.state !== 'paused' && !hangs(x), 1500)).held) {
        if (asks) await until(flight, (x) => x.at === null, 1500); // whether it stands: the caller reads it again
        recordPaused(key, undefined); recordEmptied(key, undefined);
        return true;
      }
      if (Date.now() > end) {
        recordPaused(key, undefined);
        if (asks && once) loadsAgain = AGAIN(p.stops.find((x) => x.planet !== p.stops[p.current - 1].planet)?.planet);
        return false;
      }
      await wait(4000);
    }
  };
  /** A silo loads a rocket for the requests of the ship, and the game starts no touched plan before that has come (measured: "no schedule", for ever when the cargo is
   *  not to be had). With the requests off for the moment of the switch it goes. A rocket on its way up still holds the ship.
   *  asks: they are on again before the ship is on automatic (not seen in the game yet, docs/routines.md). */
  const freed = async (asks: boolean): Promise<boolean> => {
    const g = await readGroups(h), mine = (g?.on ?? []).flatMap((x, k) => (x ? [k] : []));
    if (!g || !mine.length) return false;
    recordOff(g.key, mine); // before the first click: a stopped call or a killed agent leaves the record, and the next call mends it
    try {
      if (!(await switchGroups(h, tree, mine, false))) return false;
      half = true;
      await setSwitch(false);
      if (asks && !(await switchGroups(h, tree, mine, true))) { groupsOff = true; refuse('the requests of its hub could not be switched on again, so the ship stays paused: without them it would leave with no cargo'); }
      await setSwitch(true);
      half = false;
    } finally {
      await cleanup(async () => { if (await switchGroups(h, tree, mine, true)) recordOff(g.key, undefined); else groupsOff = true; }, 1800).catch(() => { groupsOff = true; });
    }
    if (groupsOff) refuse('the ship was let go, but the requests of its hub could not be switched on again');
    return true;
  };
  /** hold: the stop where it is waits longer. The other stops stay as they are, and the switch ends as it was. min: min_magazines of the call, for this stop too.
   *  cut: a stopped call has paused it. After a hold it was on automatic and only this stop may be unfinished. After any other call the plan may lack stops and conditions
   *  anywhere: nothing here can tell what they were, so it stays paused. */
  const holdHere = async (now: Flight, s: Schedule, want: Stop | undefined, count: number, stock: Record<string, number>, hub: number, min: number | undefined, key: string, cut?: Paused): Promise<void> => {
    const i = s.current - 1, p = s.stops[i], place = now.at, none = 'Nothing was changed';
    if (place === null) return refuse(`it is under way and can be held only over a planet: ${flightText(now, p?.planet)}. ${none}. Next: call again when it is there`);
    if (count !== 1 || want!.planet !== place) return refuse(`hold takes one stop, ${place}, where it is now, and its new wait. ${none}`);
    if (bare(want!) && !min) return refuse(`hold needs what to wait for: wait_seconds, item with count, or until. ${none}`);
    if (cut && !cut.hold && !s.automatic) return refuse(`a call of platform_go was stopped while it changed the plan, and the ship stays paused over ${place} with what is left of it: ${planText(s.stops)}. ${none}. Next: call with all stops and start true, ${place} first with its new wait and go_anyway true keeps it here`);
    if (noSupply(place, need)) {
      if (p?.planet !== place || !endsSoon(p) || s.stops.length < 2) return refuse(`its plan does not end the stop over ${place} by itself. ${none}. Next: ${flyHome(place)}; with ${place} as the first stop it waits there up to ${NO_SUPPLY_SECONDS} s`);
      if (hub <= NO_SUPPLY_MAGAZINES) return refuse(`only ${hub} ${MAGAZINES[0]} are left, so it leaves ${place} at once and nothing holds it. ${none}. Next: ${flyHome(place)}`);
      if (want!.wait_seconds === undefined && !want!.requests && (!want!.item || want!.item === MAGAZINES[0])) return refuse(`no number of magazines holds it over ${place}: ${none.toLowerCase()}. Next: ${flyHome(place)}`);
    }
    if (p?.planet !== place) return refuse(`its plan does not wait over ${place} now: ${planText(s.stops)}. ${none}. Next: set a plan with ${place} as the first stop`);
    if (s.stops.length < 2) { res.line = `held already, a single stop has no end. ${res.line}`; res.next = 'new stops with start true let it go'; res.ok = true; return; }
    const strange = p.other?.filter((x) => !unfinished(x)) ?? [];
    if (strange.length) return refuse(`the stop over ${place} has conditions this tool does not know (${strange.join(', ')}). ${none}. Next: the same stops with start false hold it`);
    const items = [...(want!.item ? [[want!.item, want!.count!] as const] : []), ...(min && !noSupply(place, need) ? [[MAGAZINES[0], min] as const] : [])];
    if (want!.wait_seconds === undefined && !want!.requests && items.every(([n, k]) => (stock[n] ?? 0) >= k)) return refuse(`the hub holds ${items.map(([n]) => `${stock[n]} ${n}`).join(' and ')} already, that keeps it no longer. ${none}`);
    const first = holdStop(p, want!), longer = first && min ? holdStop(first, { planet: place, item: MAGAZINES[0], count: min }) : first;
    if (!longer && p.counts?.some((c) => c.sign === '=' && c.item === want!.item)) return refuse(`the stop over ${place} waits until no ${want!.item} is left. ${none}`);
    if (!longer) return refuse(`the stop over ${place} waits for two items already: ${planText([p, p])}. ${none}`);
    // A higher number is one click. Anything else is unfinished for a moment and starts the clock of the stop anew: it is paused meanwhile.
    const pause = s.automatic && (want!.wait_seconds !== undefined || !!longer.requests !== !!p.requests || longer.item !== p.item || (longer.magazines === undefined) !== (p.magazines === undefined) || tally(longer) !== tally(p));
    if (place === HOME) recordKept(key, [...keptLoads(key), ...items.map(([n]) => n)]);
    if (pause) { pausedFor(key, { on: true, hold: true, ...stood(s, place, cut) }); half = true; await setSwitch(false); }
    await setWaits(i, longer);
    const wants = s.stops.map((x, k) => (k === i ? longer : x)), got = await plan();
    if (!samePlan(got.stops.map((x) => ({ ...x, other: undefined })), wants.map((x) => ({ ...x, other: undefined }))) || got.current !== s.current) refuse(`the plan reads: ${planText(got.stops)}. ${again}`);
    if (got.stops[i].other) refuse(`the stop over ${place} has a condition that a stopped call left unfinished. Next: call with all stops and start true`);
    half = false;
    s = pause || cut?.hold ? await setSwitch(true) : got;
    recordPaused(key, undefined);
    const f = await flight();
    tell(f, s);
    if (magazinesOf(longer)) res.min_magazines = magazinesOf(longer);
    if (f.at !== place) refuse(`it left ${place} before the new wait was set`);
    res.line = `${s.automatic ? `held over ${place}${pause ? `, its time counts from now${(longer.ends ?? longer.wait_seconds) === undefined ? '' : `: all ${longer.ends ?? longer.wait_seconds} s`}` : ''}` : `the wait is set, it stays paused over ${place}`}. ${res.line}`;
    const guns = gunsUse(hub, place, need, true, longer.sinks);
    const more = [s.automatic && hangs(f) && !(await begin(true)) ? `the game has not taken up the plan yet: ${loadsAgain || 'a rocket for the ship is on its way up. The same call again in half a minute starts it'}` : '', guns, shortWords(s.stops, need, [want!])].filter(Boolean).join('. ');
    if (more) res.note = more;
    if (s.automatic && hangs(f) && (await flight()).at !== place) refuse(`it left ${place} before the new wait held`);
    res.next = `${s.automatic ? `it leaves by itself when ${longer.ends === undefined ? 'all' : 'one'} of this holds` : 'call with all stops and start true to let it fly'}; the new wait stays in the plan for later trips too`;
    res.ok = true;
  };
  /** Whether nothing but the magazines in the hub holds it. */
  const onlyHub = (r: Ready, over: string | null, held: string[], stop?: Shown): boolean => { const own = [...hubShort(r, over, need), ...((stop?.fluid ?? 0) >= fluidNeed(over, need) ? lowTanks(r, over, need) : [])]; return held.every((x) => own.includes(x)); };
  /** Whether nothing but fluids is missing over a planet where the ship was measured, and this stop itself waits for them: on automatic it leaves once they are made. */
  const waitsFuel = (r: Ready, over: string | null, held: string[], stop?: Shown): boolean =>
    over !== HOME && held.length > 0 && stop?.planet === over && !hubShort(r, over, need).length && onlyHub(r, over, held, stop) && endsSafely(stop, need);
  /** How what holds it can be put right where it is. */
  const remedy = (r: Ready, over: string | null, held: string[]): string[] => {
    const all = held.filter((x) => x !== JAMMED && x !== NO_SLOT);
    if (!all.length) return [];
    const ammo = ammoSteps(r, over, all), sent = ammo.send.includes(MAGAZINES[0]!);
    const missing = ammo.rest.filter((x) => !sent || !hubShort(r, over, need).includes(x));
    if (over === HOME) return [...ammo.steps, ...(missing.length ? ['bring what is missing'] : [])];
    const guns = all.filter((x) => x.includes(' magazines, ')).length;
    if (wrecked(r, over)) return [`platform_build first, parts of it are only ghosts: it names what is missing. Send that${[guns ? 'magazines' : '', ...ammo.send.filter((x) => x !== MAGAZINES[0])].filter(Boolean).map((x) => ` and ${x}`).join('')} up with launch_rocket from a silo on ${over}`];
    const hub = missing.filter((x) => x.includes(' magazines, ')).length;
    return [...ammo.steps, ...(hub ? [`bring magazines with launch_rocket from a silo on ${over}`] : []), ...(hub < missing.length ? ['put it right on board (fluids are made there, parts come out of the hub)'] : [])];
  };
  /** One step for each ammunition a turret or a minimum of the call is short of: send it when the hub has none or too few, else the turret's inserter does not feed it.
   *  send: what has to come up. rest: what of `held` is no such gate. */
  const ammoSteps = (r: Ready, over: string | null, held: string[]): { steps: string[]; send: string[]; rest: string[] } => {
    const gunLine = (x: string): boolean => x.startsWith(`the ${TURRET} at `), counted = over === HOME || measured(over, need);
    const short = ammoGates(r, { rockets: need.rockets, railgun: need.railgun }, counted ? TURRET_MAGAZINES : 1)
      .filter((g) => g.item && g.short && (held.includes(g.short) || (g.item === MAGAZINES[0] && held.some(gunLine))));
    const aboard: Record<string, number | undefined> = { [MAGAZINES[0]!]: r.hub_magazines, rocket: r.rockets, 'railgun-ammo': r.railgun_ammo };
    // A minimum of the call has no turrets: what the hub holds of it is too little.
    const send = [...new Set(short.filter((g) => !g.turrets || !aboard[g.item!]).map((g) => g.item!))];
    const steps = [...send.map((item) => (over === HOME ? `ship_request ${item} for the hub (it holds ${aboard[item] ?? 0})` : `bring ${item} with launch_rocket from a silo on ${over}`)),
      ...short.filter((g) => !send.includes(g.item!)).map((g) => `the hub holds ${g.item}: look at the inserter of the ${g.turrets}`)];
    return { steps, send, rest: held.filter((x) => !gunLine(x) && !short.some((g) => g.short === x)) };
  };
  /** What holds it beside the fluids and magazines it makes by itself. */
  const others = (r: Ready, over: string | null, held: string[]): string[] => { const own = madeIn({ ...r, jammed: false }, over, need) ? [...lowTanks(r, over, need), ...(over === HOME ? hubShort(r, over, need) : [])] : []; return held.filter((x) => !own.includes(x)); };
  const todo = (r: Ready, over: string | null, held: string[]): string => [...(r.jammed || r.free === 0 ? [ROOM] : []), ...remedy(r, over, others(r, over, held)), ...[madeIn(r, over, need)].filter(Boolean)].join(', ');
  /** The way out from a planet without supply. */
  const flyHome = (place: string): string => `fly home now: stops ${HOME}, then ${place}, with start true and replace_schedule true (stops [] does not turn it home)`;
  /** What a look says to do next. leaves: it stands over a planet and its plan takes it away by itself. little: too little fuel for a leg. */
  const advice = (place: string | null, leaves: boolean, s: Schedule, ready: Ready, little: boolean): string => {
    const held = holds(ready, place, need), ghosts = unbuilt(ready), short = shortage(ready, place, need), lacks = [...faults(ready), ...ghosts, ...short, ...shortAmmo(ready, need, place === HOME || measured(place, need)), ...lowTanks(ready, place, need)];
    const cargo = [...(ghosts.length ? ['parts'] : []), ...(short.length ? ['magazines'] : [])].join(' and ');
    if (place === null) {
      if (!s.automatic) return 'it drifts between planets: call platform_go with stops and start true, under way nothing holds it back';
      return lacks.length ? `it flies on by itself although: ${lacks.join('; ')}. ${noSupply(s.stops[s.current - 1]?.planet, need) ? 'It goes on from the next planet by itself: do not hold it there' : 'Over the next planet the same stops with start false hold it'}` : 'nothing: it flies its plan by itself';
    }
    if (noSupply(place, need)) {
      const own = s.stops[s.current - 1], left = ready.hub_magazines, few = left <= NO_SUPPLY_MAGAZINES;
      if (leaves && own?.planet !== place) return 'nothing: it flies its plan by itself';
      if (leaves && endsSoon(own) && !few) return `nothing: it leaves by its plan. Sooner: ${flyHome(place)}`;
      return `${flyHome(place)}: ${!s.automatic ? 'it is paused and' : !leaves ? 'its plan has no other stop, so it' : !endsSoon(own) ? 'its plan' : `only ${left} ${MAGAZINES[0]} are left. It`} ${!s.automatic || !leaves ? 'never leaves by itself' : !endsSoon(own) ? 'may keep it there for ever' : 'leaves by its plan too'}. Nothing can be sent up to it there, waiting only uses up its magazines`;
    }
    if (leaves) {
      if (!lacks.length) return little ? 'it departs by itself' : 'nothing: it flies its plan by itself';
      if (place === HOME && !others(ready, place, held).length && waitsSafely(s, need)) return `nothing: over ${HOME} it waits by its plan. If it shall leave: ${todo(ready, place, held)}`;
      if (waitsThere(s, place, need) && onlyHub(ready, place, lacks, s.stops[s.current - 1])) return `nothing to click: over ${place} it waits by its plan`;
      return `it departs by itself although: ${lacks.join('; ')}. The same stops with start false hold it${held.length ? `, then ${todo(ready, place, held)}` : `; ${cargo} come up from a silo on ${place}, or over ${HOME}`}`;
    }
    if (held.length) return `before a departure: ${held.join('; ')}${madeIn(ready, place, need) || wrecked(ready, place) || ready.jammed || ready.free === 0 || ammoSteps(ready, place, held).steps.length ? `. Next: ${todo(ready, place, held)}` : ''}`;
    if (lacks.length) return `it may depart although: ${lacks.join('; ')}. Call platform_go with start true and stops; ${cargo} come up from a silo on ${place}, or over ${HOME}`;
    return little ? 'call platform_go with stops and start true when the tanks are filled' : 'ready: call platform_go with stops and start true';
  };

  await remote.run(run, GO_SECONDS);
  if (ledger) Object.assign(res, { [looked || !res.ok ? 'ledger' : 'seen_ledger']: ledger() }); // seen_ledger: for the stall rule, not shown (go-tool.ts)
  if (told.length) res.note = [...told, res.note].filter(Boolean).join('. ');
  if (!res.ok && standing.length) res.reason = `${res.reason} (this call wired the tank at ${standing.join(' and the one at ')} to the hub; the wire stays)`;
  if (groupsOff) res.reason = `${res.reason ?? ''} (request groups of the hub are off, no rocket is loaded for them: the next call of platform_go or ship_request switches them on again)`.trim();
  if (half) {
    for (const k of ['line', 'plan', 'stops', 'started'] as const) delete res[k]; // as they were before
    res.reason = `${res.reason} (the platform is paused with an unfinished plan: call again with all stops)`;
  }
  return res;
}
