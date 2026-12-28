// launch_rocket: from a standing rocket silo to a launched rocket. It walks to the silo, reads its window, puts in the parts and
// the cargo the bag holds, and launches it to a new space platform (starter pack as cargo) or to one that is in orbit here. While
// the rocket is assembling it waits at the silo as long as the caller allows, else it returns with the time to come back. Every click goes to a control found on screen (layout.ts) and is verified by reading the window or the list of
// platforms. Expected problems come back as ok false, each naming the next step. Measured on 2.1.28 (docs/routines.md).
import * as senses from '../senses.ts';
import { centre, destinationRows, newPlatformButton, readTree, siloButtons, type Tree } from '../layout.ts';
import { totals, type Opened } from '../machines.ts';
import { Cancelled, type StopReason } from '../cancel.ts';
import { platformBuild, type BuildHands } from './platform-build.ts';
import { crowded, hubFull, hurtText, jammed, LEAST_FREE } from './platform-look.ts';
import { MAGAZINE, PLATES_BETTER } from './platform-layout.ts';
import { autoText, noteBox, readAuto, siloAuto, wasUnticked, type Auto } from './silo-auto.ts';
import { readPadAsks, type PadAsk } from './pad-request.ts';
import { askedAgain } from '../asked-again.ts';
import { fromHere, type MapLook } from './ground-view.ts';
import type { Player } from '../player.ts';
import type { Entity, Pos } from '../senses.ts';

export const LAUNCH = { name: 'launch_rocket', version: 5 } as const;
export const SILO = 'rocket-silo';
export const STARTER_PACK = 'space-platform-starter-pack';
/** The target that makes a new platform; any other target is a platform's name. */
export const NEW_PLATFORM = 'new';
/** What a call may take: the walk, putting things in, the flight (28 s from Create to a platform) and ticking the silo's box again. A wait for the parts comes on top. */
export const LAUNCH_SECONDS = 200;
/** The longest wait for the rocket in one call. */
export const MAX_WAIT_SECONDS = 300;
const WAIT_POLL_MS = 2000;
/** A silo in which no part is made for this long (game time) is not waited for, and its rate of before says nothing any more. */
const IDLE_TICKS = 60 * 60;
/** The rate of the silo is taken from what was seen in the last minutes, over this long at least. */
const RATE_TICKS = 10 * 3600, RATE_LEAST_TICKS = 30 * 60;
/** Seconds a rocket part takes without modules, and to raise the finished rocket. */
const PART_SECONDS = 3;
const RAISE_SECONDS = 15;
const FLIGHT_MS = 75_000;
/** The silo works ahead of what is put in: a fresh stack goes in when it holds less than this many parts' worth. */
const REFILL_PARTS = 10;

/** Stages of defines.rocket_silo_status: the finished rocket is being raised, or it is on its way out. */
const RAISING = new Set(['create_rocket', 'lights_blinking_open', 'doors_opening', 'doors_opened', 'rocket_rising', 'arms_advance']);
const LEAVING = new Set(['launch_started', 'launch_starting', 'engine_starting', 'arms_retract', 'rocket_flying']);
const READY = 'rocket_ready';

export type Counts = Record<string, number>;
export type PartRecipe = { name: string; amount: number; stack: number }[];
export type SiloState = {
  parts: number; parts_needed: number; stage: string; status: string;
  /** The rocket stands and waits for its launch. */
  ready: boolean;
  /** What the silo still has to be given for this rocket (nothing once it is built). */
  missing: Counts;
  in_silo: Counts; cargo: Counts;
  /** In the silo's own module slots: not cargo, the rocket does not carry it. */
  modules?: Counts;
};
/** The state as an answer gives it: beside a finished rocket the counter is the next rocket's and is called so. */
export type ShownSilo = Omit<SiloState, 'parts' | 'parts_needed'> & { parts?: number; parts_needed?: number; next_rocket_parts?: string };
export type Platform = { index: number; name: string; location: string | null; state: string; hub: boolean };
export type Platforms = { here: string | null; list: Platform[] };

export type LaunchHands = Pick<Player, 'self' | 'nearby' | 'walkTo' | 'openEntity' | 'opened' | 'insertInto' | 'putInSlot' | 'clearCursor' | 'closeGui' | 'openMap' | 'closeMap' | 'click' | 'until' | 'bridge' | 'name' | 'window'> & BuildHands & { /** With them a dry run opens the silo from the map. */ looks?: MapLook };
/** One kind of cargo. count: how many are in the rocket at the end; 0 or omitted: all that fits. */
export type Cargo = { item: string; count?: number };
/** What the item's own description says of it, and what the silo's rocket lifts; weights in grams. */
export type Kind = { unknown?: boolean; module?: boolean; stack?: number; weight?: number; lift?: number };
/** The rocket as asked for: every kind with its count, the weight, and the stacks (cargo slots) it makes. */
export type Load = { items: Counts; kg: number; lifts_kg: number; slots: number };
export type LaunchOptions = {
  at: Pos;
  /** 'new' for a new platform, else the name of a platform in orbit here. */
  target: string;
  /** What to load, one kind or several; for a new platform the starter pack is taken by itself. */
  cargo?: Cargo | Cargo[];
  dryRun?: boolean;
  /** How long to stand at the silo for a rocket that is not finished; 0 or omitted: not at all. */
  waitSeconds?: number;
};
export type LaunchResult = {
  ok: boolean; reason?: string; interrupted?: StopReason;
  launched: boolean;
  /** One line for a person: what the silo shows. */
  line?: string;
  silo?: ShownSilo & { x: number; y: number };
  /** What the call's cargo comes to; what the rocket held at its launch. */
  load?: Load; on_board?: Counts;
  /** Seconds stood at the silo for the rocket. */
  waited_seconds?: number;
  /** A better cargo for this ship. */
  advice?: string;
  /** The silo's box for automatic requests is ticked: what it does by itself (silo-auto.ts). Or what became of a box silo_auto had unticked. */
  automatic?: string;
  /** A dry run looked into the silo from the map; or why it could not and walked. */
  from_map?: true; not_from_map?: string;
  /** What endangers the ship: a full or nearly full hub, a vital part badly damaged. */
  warning?: string;
  put_in?: Counts; platform?: Platform; platforms?: Omit<Platform, 'index'>[]; next?: string; note?: string;
};

const PLATFORMS = `local P = game.get_player(A.player)
local names = {}
for k, v in pairs(defines.space_platform_state) do names[v] = k end
local out = {}
for _, q in pairs(P.force.platforms) do
  if q.valid then out[#out+1] = {index = q.index, name = q.name, location = q.space_location and q.space_location.name or false, state = names[q.state], hub = q.hub ~= nil} end
end
local home = P.physical_surface.planet
return helpers.table_to_json{here = home and home.name or false, list = out}`;

/** The own side's space platforms, as the list of surfaces beside the remote view shows them, and the planet the character is on. */
export async function readPlatforms(h: Pick<Player, 'bridge' | 'name'>): Promise<Platforms> {
  const r = await senses.query(h.bridge, PLATFORMS, { player: h.name });
  return { here: r.here || null, list: (Array.isArray(r.list) ? r.list : []).map((p: Platform & { location: string | false }) => ({ ...p, location: p.location || null })) };
}

const PART = `local r = prototypes.recipe[A.recipe]
local out = {}
for _, i in ipairs(r and r.ingredients or {}) do
  if i.type == 'item' then out[#out+1] = {name = i.name, amount = i.amount, stack = prototypes.item[i.name].stack_size} end
end
return #out > 0 and helpers.table_to_json(out) or '[]'`;

const ITEM = `local p = prototypes.item[A.item]
return helpers.table_to_json{unknown = p == nil, module = p ~= nil and p.type == 'module', stack = p and p.stack_size or 1, weight = p and p.weight or 0, lift = prototypes.entity[A.silo].lift_weight or 0}`;

/** What one rocket part is made of: the recipe the silo window shows. */
export const readPart = (h: Pick<Player, 'bridge'>, recipe: string): Promise<PartRecipe> => senses.query(h.bridge, PART, { recipe });

/** Stack size and weight of an item, whether it is a module, and the lift of the silo's rocket: what their descriptions show. */
export const readKind = (h: Pick<Player, 'bridge'>, item: string): Promise<Kind> => senses.query(h.bridge, ITEM, { item, silo: SILO });

/** The state of the silo from its open window and the recipe of a rocket part. */
export function siloState(o: Opened, recipe: PartRecipe): SiloState {
  const r = o.rocket ?? { parts: 0, parts_needed: 0, stage: 'unknown' };
  const in_silo = totals(o.inventories.input), missing: Counts = {};
  if (r.stage !== READY && !RAISING.has(r.stage) && !LEAVING.has(r.stage)) {
    const left = r.parts_needed - r.parts - ((o.progress ?? 0) > 0 ? 1 : 0); // the part in work has its material already
    for (const i of recipe) { const n = left * i.amount - (in_silo[i.name] ?? 0); if (n > 0) missing[i.name] = n; }
  }
  return { parts: r.parts, parts_needed: r.parts_needed, stage: r.stage, status: o.status, ready: r.stage === READY, missing, in_silo, cargo: totals(o.inventories.cargo),
    ...(o.inventories.modules?.items.length ? { modules: totals(o.inventories.modules) } : {}) };
}

export const words = (c: Counts): string => Object.entries(c).map(([n, k]) => `${k} ${n}`).join(', ');
/** What is missing that the bag does not hold. */
export function lacking(missing: Counts, bag: Counts): Counts {
  const out: Counts = {};
  for (const [n, k] of Object.entries(missing)) if (k > (bag[n] ?? 0)) out[n] = k - (bag[n] ?? 0);
  return out;
}
/** The names in the order the game's destination list shows them (measured: by letter, capitals alike). */
export const listOrder = (names: string[]): string[] => [...names].sort((a, b) => { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; });

/** The finished rocket stands, is being raised or leaves: the part counter is the next one's. */
const built = (stage: string): boolean => stage === READY || RAISING.has(stage) || LEAVING.has(stage);
/** Whether a finished rocket stands in a silo and what is in it: the first words of every answer about one (look_at too). */
export function rocketText(stage: string, cargo: Counts): string {
  const full = Object.keys(cargo).length > 0;
  if (stage === READY) return full ? `a finished rocket stands in the silo with ${words(cargo)} in it` : 'a finished rocket stands in the silo, empty';
  const load = full ? `cargo: ${words(cargo)}` : 'no cargo';
  return RAISING.has(stage) ? `the rocket is built and being raised (about 15 s); ${load}` : LEAVING.has(stage) ? `a rocket is leaving; ${load}` : `no finished rocket stands in the silo yet; ${load}`;
}
/** The same as advice: a loaded one is to be launched. */
export const launchText = (stage: string, cargo: Counts): string => (stage !== READY ? rocketText(stage, cargo) : Object.keys(cargo).length ? `ready: launch now, ${rocketText(stage, cargo)}` : `${rocketText(stage, cargo)}: load it and launch`);
export const nextParts = (parts: number, needed: number): string => `${parts} of ${needed} parts made for the next rocket`;
/** The silo as an answer shows it. */
export function shownSilo({ parts, parts_needed, ...s }: SiloState): ShownSilo {
  return { ...s, ...(built(s.stage) ? { next_rocket_parts: `${parts} of ${parts_needed}` } : { parts, parts_needed }) };
}

const autoCall = (p: Pos): string => `silo_auto with x ${p.x}, y ${p.y}, on "true"`;
/** Puts the words about the box before everything else the answer says. */
function sayOff(res: LaunchResult, off: string): void {
  res.automatic = 'off';
  if (res.reason !== undefined) res.reason = `${off}. ${res.reason}`;
  else res.line = res.line ? `${off}. ${res.line}` : off;
}

/**
 * silo_auto unticked this silo's box so that it could be loaded by hand. After a launch the box is ticked again, with silo_auto's own
 * gesture. Where that did not happen the answer begins with OFF and the call; before a launch it stays off, a tick would trash the cargo.
 */
async function boxAgain(h: LaunchHands, p: Pos, res: LaunchResult, clicked: boolean, stopped: boolean): Promise<void> {
  const call = autoCall(p), off = `AUTOMATIC IS OFF on the silo at ${at(p)}`;
  const set = res.launched && !stopped ? await siloAuto(h, { at: p, on: true }) : undefined;
  if (set?.automatic) {
    res.automatic = 'on again (silo_auto had unticked it for this launch)';
    const on = 'Automatic requests of the silo are on again';
    res.line = res.line ? `${res.line}. ${on}` : on;
    return;
  }
  sayOff(res, res.launched ? `${off}: call ${call}${set?.reason ? ` (it could not be ticked here: ${set.reason})` : ''}`
    : clicked ? `${off} (silo_auto unticked it): the launch was clicked and not confirmed, so it was not ticked again. When a look with dry_run shows the rocket gone, call ${call}`
    : `${off} (silo_auto unticked it): the launch by this tool ticks it again; if you give up on the launch, call ${call}, which moves cargo put in by hand into the silo's trash`);
}

/** One line for a person: whether a rocket stands and what it carries, how far the one in work is, what is missing. */
export function describe(s: SiloState): string {
  const count = built(s.stage) ? `; ${nextParts(s.parts, s.parts_needed)}` : `; ${s.parts} of ${s.parts_needed} rocket parts made`;
  const need = Object.keys(s.missing).length ? `; still to put in: ${words(s.missing)}` : '';
  const modules = s.modules ? `; in the silo's own module slots, not cargo: ${words(s.modules)}` : '';
  return `${launchText(s.stage, s.cargo)}${count}${need}${modules}${s.status === 'no_power' || s.status === 'low_power' ? `; status ${s.status}` : ''}`;
}

const PACK_NEXT = `make one ${STARTER_PACK} (20 steel-plate, 20 processing-unit, 60 space-platform-foundation: craft does it by hand, 60 s) and carry it here`;

const OR_WAIT = ', or wait, the belt brings them, when inserters feed the silo';

/** Cargo that is not the load planned, kind for kind: both named, or null. */
export function changedCargo(cargo: Counts, planned: Counts): string | null {
  const kinds = [...new Set([...Object.keys(cargo), ...Object.keys(planned)])];
  if (kinds.every((n) => (cargo[n] ?? 0) === (planned[n] ?? 0))) return null;
  const plan = Object.fromEntries(Object.entries(planned).filter(([, k]) => k > 0));
  return `the rocket holds ${words(cargo) || 'no cargo'}, not ${words(plan) || 'no cargo'} as planned: clicked nothing`;
}

/** One rocket's lift in grams, when the silo's own could not be read. */
export const LIFT = 1_000_000;
const KG = 1000;
/** Item weights are fractions (300 processing-unit are a ton less a hair): half a gram is no difference. */
const HAIR = 0.5;
export const howMany = (grams: number, weight: number): number => (weight > 0 ? Math.max(0, Math.floor((grams + HAIR) / weight)) : Infinity);

/** The kinds asked for, each once: the same item twice is added up, and once without a count means all that fits. */
export function kindsOf(cargo: Cargo | Cargo[] | undefined): Required<Cargo>[] {
  const out = new Map<string, number>();
  for (const { item, count = 0 } of cargo === undefined ? [] : [cargo].flat()) if (item) out.set(item, out.has(item) && (!count || !out.get(item)) ? 0 : (out.get(item) ?? 0) + count);
  return [...out].map(([item, count]) => ({ item, count }));
}

/**
 * The load a call asks for, what lies in the rocket counted in. Kinds with a count come first, those without share the room that is
 * left, in the order of the list; of a rocket part's ingredient the bag keeps what this rocket still needs. One kind alone is cut to
 * what a rocket lifts (another rocket takes the rest); several that are too heavy are not cut: heavy says what fits of them.
 */
export function planLoad(s: SiloState, bag: Counts, cargo: Required<Cargo>[], kinds: Record<string, Kind>): Load & { heavy?: string } {
  const lift = Object.values(kinds).find((k) => k.lift)?.lift ?? LIFT;
  const weight = (n: string) => kinds[n]?.weight ?? 0;
  const goal: Counts = {};
  let grams = 0;
  for (const { item, count } of [...cargo].sort((a, b) => Number(!a.count) - Number(!b.count))) {
    const inRocket = s.cargo[item] ?? 0, room = howMany(lift - grams, weight(item));
    goal[item] = count ? (cargo.length > 1 ? count : Math.min(count, room)) : Math.max(inRocket, Math.min(room, inRocket + Math.max(0, (bag[item] ?? 0) - (s.missing[item] ?? 0))));
    grams += goal[item] * weight(item);
  }
  const items = Object.fromEntries(cargo.map(({ item }) => [item, goal[item]]));
  const load: Load = { items, kg: Math.round(grams / KG * 10) / 10, lifts_kg: lift / KG, slots: cargo.reduce((n, { item }) => n + Math.ceil(goal[item] / (kinds[item]?.stack ?? 1)), 0) };
  // A kind without a count that gets no room is named, however full the rocket is: it must not be left behind unsaid.
  const full = cargo.filter(({ item, count }) => !count && !goal[item] && (bag[item] ?? 0) > (s.missing[item] ?? 0)).map(({ item }) => item);
  if (grams <= lift + HAIR && !full.length) return load;
  let left = lift;
  const fits = cargo.map(({ item, count }) => { const n = Math.min(goal[item], howMany(left, weight(item))); left -= n * weight(item); return `${n} of ${goal[item] || count || bag[item]} ${item}`; });
  return { ...load, heavy: `${full.length ? `${words(items)} fill the rocket: no room for ${full.join(', ')}` : `the cargo weighs ${load.kg} kg (${words(items)}) and one rocket lifts ${load.lifts_kg} kg`}: nothing was loaded. In the order of your list it takes ${fits.join(', ')}. Next: call with counts that fit, and send the rest with the next rocket` };
}

const holding = (s: SiloState): string => (Object.keys(s.cargo).length ? words(s.cargo) : 'no cargo');

/** Cargo in the rocket that was not asked for, or more of a kind than asked: named. */
export function otherCargo(s: SiloState, cargo: Required<Cargo>[]): string | null {
  const asked = cargo.map(({ item, count }) => `${count || 'any number of'} ${item}`).join(', ');
  const other = Object.entries(s.cargo).filter(([n, k]) => { const c = cargo.find((x) => x.item === n); return !c || (c.count && k > c.count); });
  if (!other.length) return null;
  return `the silo holds ${holding(s)}, not what was asked (${asked})${cargo.length > 1 || Object.keys(s.cargo).length > 1 ? `: ${other.map(([n, k]) => { const c = cargo.find((x) => x.item === n); return c ? `${k - c.count} ${n} too many` : `${k} ${n} not on the list`; }).join(', ')}` : ''}. Next: take that out with take_from, or call with empty cargo to send what is in it`;
}

/** The free hub slots a load takes: what still goes onto stacks the hub has already takes none (measured: the game counts it so). */
export const hubSlots = (items: Counts, stock: Counts, kinds: Record<string, Kind>): number => Object.entries(items).reduce((n, [item, k]) => {
  const stack = kinds[item]?.stack;
  if (!stack) return n; // not known: no reason to hold the rocket back
  const open = (stack - (stock[item] ?? 0) % stack) % stack;
  return n + Math.ceil(Math.max(0, k - open) / stack);
}, 0);

/** What the rocket and the bag together do not have of the cargo asked for. */
export function shortCargo(s: SiloState, bag: Counts, cargo: Required<Cargo>[]): string | null {
  const short = cargo.map(({ item, count }) => ({ item, n: Math.max(count, 1) - (s.cargo[item] ?? 0) - (bag[item] ?? 0) })).filter((x) => x.n > 0);
  if (!short.length) return null;
  const own = short.filter(({ item }) => s.modules?.[item]).map(({ item }) => `${s.modules![item]}${cargo.length > 1 ? ` ${item}` : ''} are in the silo's own module slots, take_from gets them back`);
  return `the silo holds ${holding(s)} and your bag ${short.map(({ item }) => `${bag[item] ?? 0} ${item}`).join(', ')}: missing ${short.map(({ item, n }) => `${n} ${item}`).join(', ')}. Next: ${own.length ? own.join('; ') : 'get them'}, then call again`;
}

/** Seconds until the silo wants something again: a refill from the bag, else the finished rocket. */
export function comeBack(s: SiloState, recipe: PartRecipe): number {
  if (RAISING.has(s.stage)) return RAISE_SECONDS;
  const refills = recipe.filter((i) => (s.missing[i.name] ?? 0) > 0).map((i) => (s.in_silo[i.name] ?? 0) / i.amount * PART_SECONDS);
  return Math.max(5, Math.ceil(refills.length ? Math.min(...refills) : (s.parts_needed - s.parts) * PART_SECONDS + RAISE_SECONDS));
}

/** Parts counted at a tick, a finished rocket's included: the counter starts again with each. */
export type Made = { tick: number; parts: number; made: number };
/** Adds what the counter shows now; what is older than the last minutes, or from another game, goes. */
export function countParts(seen: Made[], tick: number, parts: number, needed: number): Made[] {
  const last = seen.at(-1);
  if (!last || tick < last.tick || tick - last.tick > RATE_TICKS) return [{ tick, parts, made: parts }];
  const more = parts - last.parts;
  return [...seen.filter((x) => tick - x.tick <= RATE_TICKS), { tick, parts, made: last.made + (more < 0 ? more + needed : more) }];
}
/** Seconds until the rocket stands: from what lies ready in the silo, else at the rate of the last minutes; undefined when that is not known. */
export function secondsLeft(s: SiloState, seen: Made[], recipe: PartRecipe): number | undefined {
  if (s.ready) return 0;
  if (RAISING.has(s.stage) || !Object.keys(s.missing).length) return comeBack(s, recipe);
  const a = seen[0], b = seen.at(-1);
  if (!a || !b || b.tick - a.tick < RATE_LEAST_TICKS || b.made <= a.made) return undefined;
  if (b.tick - seen.find((x) => x.made === b.made)!.tick >= IDLE_TICKS) return undefined; // made by hand feeding, or the belt ran dry
  return Math.ceil((s.parts_needed - s.parts) * (b.tick - a.tick) / 60 / (b.made - a.made)) + RAISE_SECONDS;
}
/** The ingredient that holds the silo up: the one it has the fewest parts' worth of. */
export function scarce(s: SiloState, recipe: PartRecipe): string {
  const worth = (i: PartRecipe[number]) => (s.in_silo[i.name] ?? 0) / i.amount;
  const open = recipe.filter((i) => s.missing[i.name]), least = Math.min(...open.map(worth));
  return open.filter((i) => worth(i) === least).map((i) => `${i.name} (${s.in_silo[i.name] ?? 0} in the silo, ${s.missing[i.name]} still to come)`).join(', ');
}
const span = (seconds: number): string => (seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} minutes`);
/** What was seen of each silo's counter, for the next call too. Lost with the process: then the rate is taken anew. */
const counted = new Map<string, Made[]>();

/** What to do next, from what the silo, the bag and the list of platforms show. asked: cargo was named. */
export function nextStep(s: SiloState, bag: Counts, target: string, here: Platform[], asked = true): string {
  if (s.status === 'no_power') return 'the silo has no power: call fix_power on it';
  const short = lacking(s.missing, bag), steps: string[] = [];
  if (Object.keys(short).length) steps.push(`bring ${words(short)}${OR_WAIT}`);
  if (target === NEW_PLATFORM) {
    if (!s.cargo[STARTER_PACK]) {
      if (Object.keys(s.cargo).length) steps.push(`take ${words(s.cargo)} out of the rocket (take_from): a starter pack fills it alone`);
      if (!bag[STARTER_PACK]) steps.push(PACK_NEXT);
    }
  } else if (!here.some((p) => p.name === target)) steps.push(here.length ? `name a platform in orbit here: ${here.map((p) => p.name).join(', ')}` : `no platform is in orbit here: target ${NEW_PLATFORM} makes the first`);
  else if (!asked && !Object.keys(s.cargo).length) steps.push('name the cargo');
  return steps.length ? steps.join('; ') : s.ready ? 'launch now: call launch_rocket with the same inputs and dry_run false' : `call launch_rocket with dry_run false, and wait_seconds up to ${MAX_WAIT_SECONDS} to stand by until it flies`;
}
/** What target new does, said before all else: it founds a platform, whatever is in orbit already. */
export const foundsText = (list: Pick<Platform, 'name' | 'location'>[]): string => (list.length
  ? `target ${NEW_PLATFORM} would found ANOTHER platform; you have ${list.map((p) => `${p.name} (${p.location ?? 'on its way'})`).join(', ')}: to send cargo to one of them give its name as target`
  : `target ${NEW_PLATFORM} would found your first platform`);

const bagOf = (inv: { name: string; count: number }[]): Counts => { const o: Counts = {}; for (const i of inv) o[i.name] = (o[i.name] ?? 0) + i.count; return o; };
const at = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;

/** A refusal: it ends the run with what was done so far. */
class Refused extends Error {}

/** Kinds that were sent although the pad below asks for them: target, silo, item. */
const padPassed = new WeakMap<object, Set<string>>();

export async function launchRocket(h: LaunchHands, o: LaunchOptions): Promise<LaunchResult> {
  const res: LaunchResult = { ok: false, launched: false };
  const put: Counts = {};
  const refuse = (why: string): never => { throw new Refused(why); };
  const tree = (): Promise<Tree | null> => readTree(h.bridge, h.window.pxPerPt);
  const leave = async () => { await h.closeMap().catch(() => {}); await h.closeGui().catch(() => {}); };

  /** Set just before the click that launches: from then on the rocket may be on its way. */
  let clicked = false;
  /** Cargo is going in: a stop now may leave some in the rocket that was not read back. */
  let loading = false;
  /** Standing by for the rocket. */
  let waiting = false;
  let silo: Entity | undefined, recipe: PartRecipe | undefined;
  /** The silo's window as last looked at. */
  let shown: Opened | undefined, last: SiloState | undefined, auto: Auto | null = null;
  /** Reads the clock beside the counter of the last look. */
  const count = async (s: SiloState): Promise<Made[]> => {
    const key = `${h.name} ${at(silo!.position)}`, tick = await senses.tick(h.bridge).catch(() => NaN);
    if (Number.isFinite(tick)) counted.set(key, countParts(counted.get(key) ?? [], tick, s.parts, s.parts_needed));
    return counted.get(key) ?? [];
  };
  const goThere = async (): Promise<void> => {
    const w = await h.walkTo(silo!.position, 8, 60_000);
    if (!w.ok) refuse(`could not walk to the silo: ${w.reason}. Next: walk_to a place beside it, then call again`);
  };
  /** Opens the silo's window (or finds it open) and reads it: a dry run from the map when the silo is out of reach. */
  const look = async (): Promise<SiloState> => {
    const open = async (hands: Pick<LaunchHands, 'openEntity'>) => { const w = await hands.openEntity(silo!); if (w.ok) { auto = await readAuto(h); if (auto?.on) noteBox(h, silo!.position, true); } return w; };
    let r = await fromHere(h, o.dryRun ? h.looks : undefined, silo!, open);
    if (!r.ok && r.interrupted) { const stop = new Cancelled(r.interrupted); stop.message = r.reason; throw stop; }
    if (r.from_map) res.from_map = true;
    if (r.not_from_map) { res.not_from_map = r.not_from_map; await goThere(); r = await open(h); }
    if (!r.ok) return refuse(`the silo's window did not open: ${r.reason}. Next: close_gui, then call again`);
    if (!r.opened.rocket) return refuse('the silo window shows no rocket progress. Next: look_at the silo');
    recipe ??= await readPart(h, r.opened.recipe ?? 'rocket-part');
    shown = r.opened;
    const s = siloState(r.opened, recipe);
    last = s;
    if (auto?.on) res.automatic = autoText(auto); else delete res.automatic;
    res.silo = { ...shownSilo(s), x: silo!.position.x, y: silo!.position.y };
    res.line = describe(s);
    return s;
  };
  const insert = async (item: string, count?: number) => {
    const r = await h.insertInto(silo!, item, count);
    if (r.moved) put[item] = (put[item] ?? 0) + (r.moved as number);
    if (!r.ok && r.interrupted) throw new Cancelled(r.interrupted as StopReason); // what went in before the stop is counted
    return r as { ok: boolean; reason?: string; moved?: number };
  };

  /**
   * For an item a quick transfer gives to the silo itself (a module, a rocket part's ingredient): up to n from the bag are
   * clicked into cargo slots. Returns why it stopped short, if it did.
   */
  const intoCargo = async (item: string, n: number, stack: number): Promise<string | undefined> => {
    let why: string | undefined;
    try {
      for (let i = 0; i < 20 && n > 0 && !why; i++) {
        const cargo = shown!.inventories.cargo;
        const slot = cargo?.items.find((x) => x.name === item && x.count < stack)?.slot
          ?? Array.from({ length: Math.max((cargo?.size ?? 0) + 1, 10) }, (_, k) => k + 1).find((k) => !cargo?.items.some((x) => x.slot === k));
        if (slot === undefined) return 'no cargo slot is free';
        const bag = (await h.self()).inventory.filter((x) => x.name === item).reduce((a, x) => a + x.count, 0);
        const k = Math.min(n, bag, stack - (cargo?.items.find((x) => x.slot === slot)?.count ?? 0));
        if (k <= 0) break;
        const r = await h.putInSlot(silo!, 'cargo', slot, { item, n: k, min: k });
        if (r.ok) { n -= r.count; put[item] = (put[item] ?? 0) + r.count; }
        else why = r.reason;
        await h.clearCursor(); // what is left in the hand goes back to the bag
        await look();
      }
    } finally {
      await h.clearCursor().catch(() => {});
    }
    return why;
  };

  const run = async (): Promise<void> => {
    [silo] = await h.nearby(4, { center: o.at, names: [SILO], limit: 1, reach: true });
    if (!silo) refuse(`no rocket silo stands at ${at(o.at)}. Next: find it with look_around, or place one (9 x 9 tiles, needs electricity)`);
    if (!silo!.reachable && !(o.dryRun && h.looks)) await goThere();
    // The list of surfaces beside the remote view names the platforms.
    const m = await h.openMap();
    if (!m.ok) refuse(`could not look at the list of platforms: ${m.reason}. Next: close_gui, then call again`);
    const seen = await readPlatforms(h);
    // What the landing pad below the ship asks for: it takes that out of the hub again. Looked at while the map is open.
    let asks: PadAsk[] = [];
    if (o.target !== NEW_PLATFORM && seen.here) {
      try { asks = await readPadAsks(h, seen.here); } catch (e) { res.note = `the landing pad's requests could not be read (${(e as Error).message})`; }
    }
    await h.closeMap();
    /** The platforms in orbit here, of the list as just read. */
    const inOrbit = (now: Platforms): Platform[] => {
      res.platforms = now.list.map(({ index: _, ...p }) => p);
      return now.list.filter((p) => p.hub && p.location !== null && p.location === now.here);
    };
    let here = inOrbit(seen);

    const warn = (text: string) => { if (text) res.warning = [res.warning, text].filter(Boolean).join('. '); };
    /** The slots each kind takes. */
    const slotsOf = async (stock: Counts): Promise<Counts> => {
      const out: Counts = {};
      for (const [n, k] of Object.entries(stock)) out[n] = Math.ceil(k / ((await readKind(h, n)).stack || 1));
      return out;
    };
    let hubHas: { free: number; stock: Counts } | undefined;
    // A full hub takes no rocket: look into it in remote view, as platform_build does, before anything is loaded.
    if (o.target !== NEW_PLATFORM && here.filter((p) => p.name === o.target).length === 1) {
      const hub = await platformBuild(h, { platform: o.target, dryRun: true, fresh: true });
      // An alarm or a stop during the look ends this call too: nothing is loaded or clicked while the character is wanted.
      if (hub.interrupted) {
        const stop = new Cancelled(hub.interrupted);
        stop.message = [hub.reason ?? stop.message, hub.next].filter(Boolean).join('. ');
        throw stop;
      }
      // The look leaves the platform view; loading and clicking need the ground, so see that it did.
      const back = await h.closeMap();
      if (!back.ok) refuse(`the platform view is still open after the look into the hub (${back.reason}): nothing was loaded. Next: call close_map, then launch_rocket again`);
      warn(hurtText(hub.hurt ?? [], (hub.stock?.['repair-pack'] ?? 0) + Number(kindsOf(o.cargo).some((c) => c.item === 'repair-pack'))));
      if (hub.slots?.free === 0) {
        warn(jammed(hub.slots, hub.stock!, await slotsOf(hub.stock!), (await readKind(h, MAGAZINE)).stack));
        await look();
        refuse(hubFull(o.target, hub.slots, hub.stock!));
      }
      if (hub.plates_feed && kindsOf(o.cargo).some((c) => c.item === MAGAZINE)) res.advice = `${o.target} ${PLATES_BETTER}`;
      if (hub.slots) hubHas = { free: hub.slots.free, stock: hub.stock ?? {} };
      else res.note = (res.note ? `${res.note}. ` : '') + `the hub's free slots could not be read (${hub.reason ?? 'no count'})`;
    }

    let s = await look();
    const held = s.cargo; // what empty cargo asks to send
    let bag = bagOf((await h.self()).inventory);
    const fresh = o.target === NEW_PLATFORM;
    const cargo = kindsOf(o.cargo), names = cargo.map((c) => c.item).join(', ');
    const kinds: Record<string, Kind> = {};
    if (!fresh) for (const item of new Set([...cargo.map((c) => c.item), ...Object.keys(s.cargo)])) kinds[item] = await readKind(h, item);
    /** Why the target is not the one platform of its name in orbit here, or null. */
    const wrongTarget = (): string | null => {
      const same = here.filter((p) => p.name === o.target).length;
      if (fresh || same === 1) return null;
      return same ? `${same} platforms are called ${o.target}: the list does not tell them apart. Next: have a person rename one` : `no platform called ${o.target} is in orbit here. Next: ${nextStep({ ...s, missing: {}, status: '' }, bag, o.target, here)}`;
    };
    /** The game holds a rocket back when the hub has no room for all of its cargo. */
    const noRoom = (items: Counts): string | null => {
      const takes = hubHas ? hubSlots(items, hubHas.stock, kinds) : 0;
      return !hubHas || takes <= hubHas.free ? null : `the hub of ${o.target} has ${hubHas.free} free slot${hubHas.free === 1 ? '' : 's'} and ${words(items)} takes ${takes}: the game lets a rocket go only when all of it fits. Next: free slots with orbital_drop, or send fewer kinds, then call again`;
    };
    /** With its box for automatic requests ticked the game lets nobody put cargo into the silo (measured). */
    const boxed = (load: boolean): string | null => (load && auto?.on
      ? `${autoText(auto)}. While its box for automatic requests is on the silo takes no cargo by hand: nothing was loaded. Next: ship_request has the robots bring it; or silo_auto with on "false", then this call again: after its launch it ticks the box again by itself` : null);
    /** What speaks against the cargo asked for, before anything is moved; the load it comes to goes into the result. */
    const check = (): string | null => {
      if (!cargo.length) return noRoom(s.cargo);
      const unknown = cargo.filter(({ item }) => kinds[item].unknown).map(({ item }) => item);
      if (unknown.length) return `the game has no item called ${unknown.join(', ')}: nothing was loaded. Next: call again with the item's own name, for example iron-plate; several kinds go as a list, [{"item": "speed-module", "count": 4}, {"item": "pipe", "count": 100}]`;
      const { heavy, ...load } = planLoad(s, bag, cargo, kinds);
      res.load = load;
      res.line = `${describe(s)}; the cargo asked for: ${words(load.items)}, ${load.kg} of ${load.lifts_kg} kg, ${load.slots} cargo slot${load.slots === 1 ? '' : 's'}`;
      return boxed(cargo.some(({ item }) => (s.cargo[item] ?? 0) < load.items[item])) ?? otherCargo(s, cargo) ?? heavy ?? shortCargo(s, bag, cargo) ?? noRoom(load.items);
    };
    /** Said before it is sent: how little room this load leaves in the hub. */
    const room = async (): Promise<void> => {
      const items = cargo.length ? res.load!.items : s.cargo;
      if (!hubHas || !Object.keys(items).length) return;
      const left = hubHas.free - hubSlots(items, hubHas.stock, kinds);
      if (left >= LEAST_FREE) return;
      const all = { ...hubHas.stock };
      for (const [n, k] of Object.entries(items)) all[n] = (all[n] ?? 0) + k;
      warn(crowded(left, all, await slotsOf(all)));
    };
    /** The requests of the pad below that are not filled yet, for a kind of this cargo. */
    const padWants = (): PadAsk[] => {
      const items = cargo.length ? cargo.map((c) => c.item) : Object.keys(s.cargo);
      return asks.filter((a) => a.has < a.count && items.includes(a.item));
    };
    /** What the pad below would take straight back, in words with the way out, or ''. */
    const padTakes = (): string => {
      const mine = padWants();
      if (!mine.length || !here.some((p) => p.name === o.target)) return '';
      const what = mine.map((a) => `the cargo-landing-pad at ${a.x}, ${a.y} on ${here[0].location} asks for ${a.count} ${a.item} (holds ${a.has})`).join(' and ');
      const out = mine.map((a) => `pad_request x ${a.x}, y ${a.y}, item "${a.item}", count 0`).join(', then ');
      return `${what}: what arrives on ${o.target} goes straight back down to it while it holds less. Way out: ${out}, then this same launch`;
    };
    if (o.dryRun) {
      warn(padTakes());
      const looked = !fresh && !LEAVING.has(s.stage) && !wrongTarget(), fault = looked ? check() : null;
      if (fault) refuse(fault);
      if (looked) await room();
      res.next = nextStep(s, bag, o.target, here, cargo.length > 0);
      const left = secondsLeft(s, await count(s), recipe!);
      if (left && Object.keys(s.missing).length) res.line += `; at the rate of the last minutes it is finished in about ${span(left)}, it waits for ${scarce(s, recipe!)}`;
      if (fresh) { res.line = `${foundsText(seen.list)}. ${res.line}`; if (auto?.on && !s.cargo[STARTER_PACK]) res.next = `silo_auto with on "false" first: with its box on the silo takes no cargo by hand; ${res.next}`; }
      res.ok = true;
      return;
    }

    if (fresh && cargo.some((c) => c.item !== STARTER_PACK)) refuse(`a rocket for a new platform carries the ${STARTER_PACK} alone (it weighs the whole ton). Next: call again without cargo, then send ${names} with the next rocket to the platform by name`);
    const nowhere = wrongTarget();
    if (nowhere) refuse(nowhere);
    const taken = padTakes();
    // Sent all the same once: while the rocket holds that cargo it is not asked again, however late the next call comes.
    const passed = padPassed.get(h.bridge) ?? new Set<string>(), sent = padWants().map((a) => `${o.target} ${at(o.at)} ${a.item}`);
    padPassed.set(h.bridge, passed);
    if (taken && !(sent.every((k) => passed.has(k)) && padWants().some((a) => s.cargo[a.item]))) {
      const gate = askedAgain(h.bridge, `pad ${o.target} ${at(o.at)} ${cargo.map((c) => `${c.item}:${c.count}`).join()}`);
      gate.note();
      if (gate.again) for (const k of sent) passed.add(k);
      else refuse(`not launched, nothing was loaded: ${taken}. To send it all the same, make the same call again within 2 minutes`);
    }
    if (!fresh && !cargo.length && !Object.keys(s.cargo).length) refuse('the rocket is empty and no cargo was named. Next: call again with cargo');
    if (LEAVING.has(s.stage)) {
      await h.closeGui();
      await h.until(async () => { s = await look(); return s; }, (x) => !LEAVING.has(x.stage), 45_000, 1000);
      if (LEAVING.has(s.stage)) refuse('the last rocket is still leaving. Next: call again in half a minute');
    }

    const wrong = fresh ? boxed(!s.cargo[STARTER_PACK]) : check();
    if (wrong) refuse(wrong);
    if (!fresh) await room();

    // The cargo goes in first: the silo takes it before the rocket is built.
    const problems: string[] = [];
    if (fresh) {
      if (Object.keys(s.cargo).some((n) => n !== STARTER_PACK)) refuse(`the rocket holds ${words(s.cargo)}, and a ${STARTER_PACK} needs it empty. Next: take that out with take_from, or send it to a platform by name`);
      if (!s.cargo[STARTER_PACK]) {
        if (!bag[STARTER_PACK]) problems.push(`no ${STARTER_PACK} in the rocket or your bag: ${PACK_NEXT}`);
        else {
          const r = await insert(STARTER_PACK, 1);
          if (!r.moved) refuse(`could not load ${STARTER_PACK}: ${r.reason}. Next: look at the rocket's cargo with dry_run; one rocket lifts one ton`);
        }
      }
    }
    // Several kinds: modules and parts first, they are clicked into slots that are easy to find while the rocket is empty.
    const own = (item: string) => !!kinds[item].module || recipe!.some((i) => i.name === item);
    for (const { item, count } of [...cargo].sort((a, b) => (fresh ? 0 : Number(own(b.item)) - Number(own(a.item))))) {
      if (fresh) break;
      loading = true;
      const goal = res.load!.items[item], want = goal - (s.cargo[item] ?? 0);
      let why: string | undefined;
      if (want > 0 && own(item)) why = await intoCargo(item, want, kinds[item].stack ?? 1);
      else if (want > 0) {
        const had = s;
        for (let i = 0, left = want; i < 20 && left > 0; i++) { // a stack or 50 pieces at a time
          const r = await insert(item, left);
          if (!r.moved) { why = r.reason; break; }
          left -= r.moved;
        }
        s = await look();
        // A quick transfer may give an item to the silo itself: the window says so.
        const kept = [s.modules, s.in_silo].reduce((a, c, i) => a + Math.max(0, (c?.[item] ?? 0) - ([had.modules, had.in_silo][i]?.[item] ?? 0)), 0);
        if (kept) refuse(`${kept} ${item} went into the silo itself, not into the rocket. Next: take_from the silo, then tell a person`);
      }
      if (want > 0) {
        s = (await h.until(look, (x) => (x.cargo[item] ?? 0) >= goal, 1500, 200)).value;
        const now = s.cargo[item] ?? 0;
        if (now < goal) problems.push(`only ${now} of ${goal} ${item} are in the rocket${why ? ` (${why})` : ''}: call again with the same cargo, what is in it counts`);
      }
      if (count > goal) res.note = `${res.note ? `${res.note}; ` : ''}one rocket lifts ${goal} ${item}, not ${count}: the rest needs another rocket`;
    }
    loading = false;

    // The parts: what the bag holds goes in, a stack of each.
    let short: Counts = {}, failed: string[] = [];
    const feed = async (): Promise<void> => {
      failed = [];
      if (built(s.stage)) { short = {}; return; } // nothing is to be brought any more
      bag = bagOf((await h.self()).inventory);
      short = lacking(s.missing, bag);
      let moved = false;
      for (const i of recipe!) {
        const holds = s.in_silo[i.name] ?? 0;
        const n = Math.min(s.missing[i.name] ?? 0, bag[i.name] ?? 0, i.stack - holds);
        if (n <= 0 || holds >= REFILL_PARTS * i.amount) continue;
        const r = await insert(i.name, n);
        if (r.moved) moved = true;
        else failed.push(`could not put ${i.name} into the silo: ${r.reason}`);
      }
      if (moved) s = await look(); // the result shows the silo as it was left
    };
    s = await look();
    if (!s.ready) {
      await feed();
      let seen = await count(s), left = secondsLeft(s, seen, recipe!);
      const most = Math.min(o.waitSeconds ?? 0, MAX_WAIT_SECONDS) * 1000, from = Date.now(), dark = () => s.status === 'no_power';
      if (most > 0 && !problems.length && !failed.length && !dark()) {
        // Stands here until the rocket is up. Not when it takes longer than the wait: the caller has time for something else then.
        waiting = true;
        let made = seen.at(-1); // the count when a part was last made, or when the wait began
        const idle = () => !built(s.stage) && !!made && seen.at(-1)!.tick - made.tick >= IDLE_TICKS;
        await h.until(async () => {
          s = await look();
          await feed();
          seen = await count(s);
          left = secondsLeft(s, seen, recipe!);
          if (seen.at(-1)?.made !== made?.made) made = seen.at(-1);
          return s;
        }, (x) => x.ready || failed.length > 0 || dark() || idle() || (left ?? 0) * 1000 > Math.max(0, most - (Date.now() - from)) + RAISE_SECONDS * 1000, most, WAIT_POLL_MS);
        waiting = false;
        res.waited_seconds = Math.round((Date.now() - from) / 1000);
        if (idle()) left = undefined; // the rate of before says nothing any more
      }
      problems.push(...failed);
      if (dark()) problems.unshift('the silo has no power: call fix_power on it');
      // While parts are being made this is no reason to give up: the time is said, and what to bring.
      const lacks = Object.keys(short).length > 0, about = left === undefined ? '' : `about ${span(left)}`;
      if (lacks && !s.ready && (!about || problems.length)) problems.push(`the rocket needs more than you carry: bring ${words(short)}${OR_WAIT}`);
      if (!s.ready && problems.length) refuse(`not launched, ${describe(s)}. Next: ${problems.join('; ')}; then call again`);
      if (!s.ready) {
        res.ok = true;
        res.line = `assembling, come back in ${about || `about ${comeBack(s, recipe!)} s`}${lacks ? ` (at the rate of the last minutes; it waits for ${scarce(s, recipe!)})` : ''}: ${describe(s)}`;
        // By itself comes only a rocket whose parts all lie in the silo.
        const parts = lacks ? `this is no failure, but the silo needs more than you carry: bring ${words(short)}, unless inserters feed the silo. Then`
          : Object.keys(s.missing).length ? 'this is no failure, your bag has the parts that are still to go in: do something else meanwhile, then'
          : 'this is no failure, the rocket comes by itself: do something else meanwhile, then';
        res.next = `${parts} call launch_rocket again with the same inputs: it goes on, and launches when the rocket is ready. With wait_seconds up to ${MAX_WAIT_SECONDS} it stands by for the last part`;
        return;
      }
    }
    if (problems.length) refuse(`the rocket is ready, not launched. Next: ${problems.join('; ')}; then call again`);
    if (!Object.keys(s.cargo).length) refuse('the rocket is ready but shows no cargo. Next: call with dry_run, then again with cargo');

    // The call may have stood here for minutes: the platforms and the cargo are compared again, just before the first click.
    here = inOrbit(await readPlatforms(h));
    const gone = wrongTarget();
    if (gone) refuse(`the platforms in orbit have changed, clicked nothing: ${gone}`);
    const other = changedCargo(s.cargo, fresh ? { [STARTER_PACK]: 1 } : cargo.length ? res.load!.items : held);
    if (other) refuse(`${other}. Next: look with dry_run; take out what does not belong with take_from, then call again with the cargo you want (what is in the rocket counts)`);

    const b = await tree().then((t) => t && siloButtons(t));
    if (!b) refuse('the launch buttons were not found in the silo window: clicked nothing. Next: call again; when it stays so, tell a person');
    if (fresh) await launchNew(b!.build);
    else await deliver(b!.deliver, listOrder(here.map((p) => p.name)), s.cargo);
  };

  /** Build new space platform, Create, then the rocket flies by itself; the remote view the game opens lists the new platform. */
  const launchNew = async (button: Parameters<typeof centre>[0]): Promise<void> => {
    const before = new Set((await readPlatforms(h)).list.map((p) => p.index));
    await h.click(centre(button));
    const dialog = await h.until(async () => { const t = await tree(); return t && newPlatformButton(t); }, (x) => !!x, 3000, 100);
    if (!dialog.held) refuse('the game did not open the New space platform dialog: nothing launched. Next: call with dry_run and look at the rocket');
    clicked = true;
    await h.click(centre(dialog.value!));
    const mine = async () => (await readPlatforms(h)).list.find((p) => !before.has(p.index));
    const made = await h.until(mine, (p) => !!p, 5000, 200);
    if (!made.held) refuse('Create was clicked but no new platform shows in the list. Next: call with dry_run before you try again');
    res.launched = true;
    res.platform = made.value;
    const up = await h.until(mine, (p) => !!p?.hub, FLIGHT_MS, 500);
    res.platform = up.value ?? made.value;
    if (!up.held) refuse(`the rocket was launched but platform ${made.value!.name} has no hub yet (${res.platform!.state}). Next: call with dry_run in half a minute`);
    res.ok = true;
    res.line = `launched: platform ${res.platform!.name} is in orbit above ${res.platform!.location}`;
    delete res.silo; // read before the launch
    res.next = `platform ${res.platform!.name} is in orbit: send it what it needs with launch_rocket, target ${res.platform!.name}`;
  };

  /** Deliver cargo, the platform's row in the list, then the silo shows the rocket leaving. */
  const deliver = async (button: Parameters<typeof centre>[0], names: string[], aboard: Counts): Promise<void> => {
    await h.click(centre(button));
    const list = await h.until(async () => { const t = await tree(); return t && destinationRows(t); }, (x) => !!x?.length, 3000, 100);
    const rows = list.value ?? [];
    if (rows.length !== names.length) refuse(`the list of destinations shows ${rows.length} rows, not the ${names.length} platforms in orbit here: clicked none. Next: call again; when it stays so, tell a person`);
    const row = rows[names.indexOf(o.target)];
    if (!row.shown) refuse(`${o.target} is below the visible part of the list of destinations: clicked nothing. Next: tell a person`);
    clicked = true;
    await h.click(centre(row.rect));
    let s: SiloState | undefined;
    const went = await h.until(async () => { s = await look(); return s; }, (x) => LEAVING.has(x.stage), 6000, 300);
    if (!went.held) refuse('the destination was clicked but the rocket does not leave: the game holds it back when the hub has no room for all of its cargo. Next: call with dry_run and look at it');
    res.launched = true;
    res.on_board = aboard;
    const gone = await h.until(async () => { s = await look(); return s; }, (x) => !LEAVING.has(x.stage), 45_000, 500);
    if (!gone.held) refuse('the rocket was launched but the silo still shows it leaving. Next: call with dry_run in half a minute');
    res.platform = (await readPlatforms(h)).list.find((p) => p.name === o.target);
    res.ok = true;
    res.line = `launched: the rocket has left for ${o.target} with ${words(aboard)}`;
    res.next = `the cargo reaches ${o.target} within half a minute`;
  };

  let stopped = false;
  try {
    await run();
  } catch (e) {
    res.ok = false;
    // Every answer says first whether a finished rocket stands there; after the launch click nobody knows until the next look.
    const stands = last && !clicked && !(e as Error).message.startsWith('not launched, ') ? `${rocketText(last.stage, last.cargo)}. ` : '';
    res.reason = `${e instanceof Refused ? stands : ''}${(e as Error).message}`;
    if (e instanceof Cancelled) { stopped = true; res.interrupted = e.why; }
    else if (!(e instanceof Refused)) res.reason = `broke off: ${res.reason}. Next: call with dry_run and look at the silo`;
    if (stopped && waiting) res.reason += ` while you stood by for the rocket (${describe(last!)}). Next: the same call goes on`;
    if (stopped && loading) {
      res.reason += '. Some of the cargo may be in the rocket. Next: call again with the same cargo, what is in the rocket counts';
      delete res.silo; // read before the loading
      delete res.line;
    }
    // Cut off after the launch click: whether the rocket left was not seen.
    if (clicked && !(e instanceof Refused)) res.reason = `launch clicked, then ${stopped ? 'stopped' : `broke off: ${(e as Error).message}`}. Next: look at the platforms (dry_run) before launching again`;
  }
  if (!stopped) await leave(); // a stopped call may send no input: its caller puts the view back
  if (Object.keys(put).length) res.put_in = put;
  if (silo && wasUnticked(h, silo.position)) await boxAgain(h, silo.position, res, clicked, stopped);
  // Off with no memory of unticking it (a restart, another player): said, not ticked, someone may want it off.
  else if (silo && (auto as Auto | null)?.on === false && (res.launched || clicked)) {
    const p = silo.position, call = autoCall(p);
    sayOff(res, `AUTOMATIC IS OFF on the silo at ${at(p)}: ${res.launched ? `to turn it on call ${call}` : `the launch was clicked and not confirmed. To turn it on, when a look with dry_run shows the rocket gone, call ${call}`}`);
  }
  // The words before the lists: a reader who stops early has read what matters.
  const { ok, reason, line, next, ...rest } = res;
  return { ok, ...(reason === undefined ? {} : { reason }), ...(line === undefined ? {} : { line }), ...(next === undefined ? {} : { next }), ...rest };
}
