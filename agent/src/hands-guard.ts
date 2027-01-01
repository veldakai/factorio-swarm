// The one choke point for the hands. Every consumer that changes the world (the model's tools, wait_until's fillers, fuel upkeep, watch
// rounds, refuel_round, help tasks, the final sequence) gets hands that went through guardHands: the claims on the board are checked at
// every call, whatever path led there. A consumer is built from GuardedHands, a type only guardHands (or readOnlyHands) can make, so a
// raw Player cannot be handed to one by accident.
//
// Who built a thing never refuses an act: agents play as teammates and may fuel, empty, fix, extend and remove what a human or another
// agent built. What the hands do about it depends on the mode (agent/src/ownership.ts):
//   open    every touch of another's build is recorded on the board.
//   norm    (default) the same, and changing one (mine, pick up, rotate, set a recipe, build over) is also said in chat in one line.
// Only the area claim of another agent stops an act, so two agents do not build on the same spot. Inside it poles, what a player drew as ghosts, additive help, gathering by
// hand, what the holder asked for, and taking down, turning or resetting a thing with a reason (not one placed in the last 5 minutes) still pass,
// and what this agent placed itself is always its own to use.
//
// The hands carry no raw input operations (seq, call, tap, hover, select, bridge, until): the few routines that need some get a named
// capability below (gatherHands, buildHands, powerHands, planHands) that reaches them through a hidden key.
//
// Refusals are bounded: the first refusal at a spot gives the full reason and writes the board event; the same spot again gets a short
// stop line and nothing else while the claim holds; after MAX_REFUSALS in a run every further attempt gets one summary line. Upkeep,
// filler and gather ask hands.spots and skip a spot that was refused.
import type { Board, Rect } from './board.ts';
import { afterAct } from './after-act.ts';
import { clipChat, gpsTag, richLine, tagPlaces } from '../../rig/src/chat-text.ts';
import { isNatural, type Ownership, type OwnershipMode } from './ownership.ts';
import type { FullHands, Hands } from './tools.ts';
import type { GatherHands } from '../../rig/src/routines/gather.ts';
import type { BeltHands, InserterHands } from '../../rig/src/build.ts';
import type { PowerHands } from '../../rig/src/routines/power.ts';
import type { PlanHands } from '../../rig/src/routines/build-plan.ts';
import type { RouteHands } from '../../rig/src/routines/belt-route.ts';
import type { BaseHands } from '../../rig/src/routines/base-layout.ts';
import type { SmelterHands } from '../../rig/src/routines/smelter.ts';
import type { MineHands } from '../../rig/src/routines/mine.ts';
import type { FeedHands } from '../../rig/src/routines/coal-feed.ts';
import { limitChest, type LimitHands, type LimitResult } from '../../rig/src/chest-limit.ts';
import { setSpoilPriority, type PriorityResult, type SpoilHands } from '../../rig/src/routines/spoil-priority.ts';
import type { SpoilPriority } from '../../rig/src/spoilage.ts';
import { wireThings, type WireHands, type WireOptions, type WireResult } from '../../rig/src/routines/wire.ts';
import { fromHere, type GroundHands } from '../../rig/src/routines/ground-view.ts';
import { VEHICLES } from '../../rig/src/drive.ts';
import type { CarUser, DriveToOptions } from '../../rig/src/routines/drive-to.ts';
import { setItemFilter, type FilterHands, type FilterResult, type FilterWish } from '../../rig/src/item-filter.ts';

/** What a teammate placed this recently is not taken down by another agent. */
export const FRESH_TICKS = 5 * 3600;

declare const guarded: unique symbol;
export type Pos = { x: number; y: number };
/** What has been refused, for the routines that would otherwise try again. */
export type Spots = {
  /** A spot within r tiles was refused earlier in this run. */
  refused(p: Pos, r?: number): boolean;
  count(): number;
};
/** Hands that went through guardHands. Only that function and readOnlyHands make one. */
export type GuardedHands = Hands & { readonly [guarded]: true; readonly spots?: Spots; readonly act?: Act; readonly touches?: () => TouchStats;
  /** Whose claim keeps this agent out of any of these rectangles, and the reason as a refusal words it; undefined when none does. Only asks: no event, no refusal counted. */
  readonly claimOn?: (rects: Rect[]) => Promise<{ owner?: string; reason: string } | undefined>;
  /** The areas that claims of others close to this agent. Only asks. */ readonly closed?: () => Promise<Rect[]> };
/** The reason a tool call gives for changing another's build, carried to the hands for the duration of that call. */
export type Act = { run<T>(reason: string, fn: () => Promise<T>): Promise<T> };
/** robot_remove: what pick_up_entity is asked, for a thing robots shall take down: a refusal in words, or what to run around the marking. */
export type Removal = (e: { name: string; position: Pos }) => Promise<{ reason?: string; before?: () => Promise<void>; after?: () => Promise<void>; turned?: () => Promise<void> }>;
export type TouchStats = { mode: OwnershipMode; additive: number; changing: number; refusals: number };

/** Runs a tool's hands calls with the reason its input gave. Hands without a reason channel (a test fake) just run. */
export const actWith = <T>(h: object, reason: string, fn: () => Promise<T>): Promise<T> => ((h as { act?: Act }).act ? (h as { act: Act }).act.run(reason, fn) : fn());
/** Minimum gap between two chat notices of one agent. */
export const NOTICE_GAP_MS = 20_000;
/** A notice line to say; flush says the held one when the gap has passed, drain waits out the gap and says it (the end of a run). */
export type Notice = ((t: string) => Promise<void>) & { flush(): Promise<void>; drain(): Promise<void> };
/**
 * Says notices in chat only while a player who is not an agent is connected, at most one line per NOTICE_GAP_MS. Lines inside the gap are
 * held: the next line said is the latest one with a count of the others. Nothing speaks on a timer (typing would collide with the input
 * in flight): a held line goes out with the next notice or flush. Every touch is recorded whether said or not.
 */
export function chatNotice(o: { say: (t: string) => Promise<unknown>; online?: () => Promise<string[]>; isAgent: (name: string) => boolean; now?: () => number; sleep?: (ms: number) => Promise<unknown> }): Notice {
  const now = o.now ?? Date.now;
  let last = -Infinity, busy = false;
  let held: { line: string; count: number } | undefined;
  const flush = async () => {
    if (busy || !held || now() - last < NOTICE_GAP_MS) return;
    const { line, count } = held;
    held = undefined;
    if (!o.online) return;
    busy = true;
    try {
      if (!(await o.online()).some((n) => !o.isAgent(n))) return;
      last = now();
      const more = count > 1 ? ` (and ${count - 1} more change${count > 2 ? 's' : ''} before this)` : '';
      await o.say(clipChat(line, 200 - more.length) + more);
    } catch { /* chat is a courtesy */ } finally { busy = false; }
  };
  const drain = async () => {
    if (!held) return;
    const wait = last + NOTICE_GAP_MS - now();
    if (wait > 0) await (o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(wait);
    await flush();
  };
  return Object.assign(async (t: string) => { held = { line: t, count: (held?.count ?? 0) + 1 }; await flush(); }, { flush, drain });
}
/** The same hands for coded routines (upkeep, filler, watch rounds): their touches are recorded as coded. */
export const codedHands = <H extends object>(h: H): H => ((h as any)[CODED] as H | undefined) ?? h;

/** Whether the routines should leave this place alone: refused before (it lies in another agent's claim). */
export const offLimits = (h: { spots?: Spots }, p: Pos, r = 1.5): boolean => !!h.spots && h.spots.refused(p, r);

export const RAW_OPS = ['call', 'hover', 'select', 'tap', 'seq', 'until', 'bridge'];
const CAP = Symbol('capabilities');
const CODED = Symbol('coded');
/** Placing within this many tiles of another's build counts as building beside it; a pole counts when it reaches a machine within POLE_REACH (belts, pipes and walls carry no power). */
const BESIDE = 2, POLE_REACH = 3.5;
const POLE_CARRIES = new Set(['transport-belt', 'underground-belt', 'splitter', 'pipe', 'pipe-to-ground', 'wall', 'gate', 'straight-rail', 'curved-rail-a', 'curved-rail-b', 'electric-pole', 'lamp']);
/** Changing acts that only take items: recorded, but not worth a line in chat. */
const TAKES = new Set(['take_from', 'pick_from_slot']);
/** Changing acts told in chat only after they worked. */
const LATE = ['set_limit_on', 'set_filter_on', 'set_spoil_on', 'set_wire'];
export const MAX_REFUSALS = 40;

const SIZE: Record<string, number> = {
  'burner-mining-drill': 2, 'electric-mining-drill': 3, 'big-mining-drill': 5, 'stone-furnace': 2, 'steel-furnace': 2, 'electric-furnace': 3, 'wooden-chest': 1, 'iron-chest': 1, 'steel-chest': 1,
  boiler: 3, 'steam-engine': 5, 'rocket-silo': 9, 'offshore-pump': 2, 'small-electric-pole': 1, 'medium-electric-pole': 1, lab: 3, 'assembling-machine-1': 3, 'assembling-machine-2': 3,
  'transport-belt': 1, 'underground-belt': 1, splitter: 2, inserter: 1, 'burner-inserter': 1, 'long-handed-inserter': 1, 'fast-inserter': 1, 'bulk-inserter': 1, 'stack-inserter': 1, pipe: 1,
};
const UNKNOWN_SIZE = 3;
/** Items that lay a tile (2.1.28: place_as_tile_result): floor, not a building. */
export const TILE_ITEMS = new Set(['landfill', 'stone-brick', 'concrete', 'hazard-concrete', 'refined-concrete', 'refined-hazard-concrete', 'space-platform-foundation', 'foundation', 'ice-platform',
  'artificial-yumako-soil', 'overgrowth-yumako-soil', 'artificial-jellynut-soil', 'overgrowth-jellynut-soil']);
/** The longer side of an entity in tiles, for the footprint of a plan. */
export const sizeOf = (name: string): number => SIZE[name] ?? UNKNOWN_SIZE;
const MARGIN = 0.5;
const SKIP_TYPES = new Set(['character', 'corpse', 'item-entity', 'entity-ghost', 'resource', 'tree', 'fish', 'cliff', 'simple-entity']);

type Ent = { name: string; position: Pos };
const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const around = (p: Pos, half: number): Rect => ({ x1: p.x - half, y1: p.y - half, x2: p.x + half, y2: p.y + half });
const at = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
type Refusal = { ok: false; reason: string; refused: true; owner?: string; repeat?: true };
type Wrap = (f: (...a: any[]) => Promise<any>) => (...a: any[]) => Promise<any>;

export type GuardOptions = { board: Board; agent: string; own: Ownership; /** Default norm. */ mode?: OwnershipMode;
  /** The game tick, stamped on what this agent places. */ tick?: () => Promise<number>; now?: () => number;
  /** Says one line in game chat (norm: before an agent changes another's build). */ say?: (line: string) => Promise<unknown>;
  /** The other agents of the team: they hear on the board when coded upkeep takes fuel from a chest one of them placed. */ agentNames?: string[] };
/** What the fuel upkeep carries to machines: a take of it from a teammate agent's chest is told on the board. */
export const FUEL_ITEMS = ['coal', 'wood'];
/** Seconds between two board lines about coal taken from one teammate chest. */
export const FUEL_TAKE_NOTE_MS = 10 * 60 * 1000;

/** The hands, checked at every call that changes the world or a container. A refusal is {ok: false, reason, refused: true}. */
export function guardHands(rawIn: FullHands, o: GuardOptions): GuardedHands {
  const raw = rawIn;
  const mode: OwnershipMode = o.mode ?? 'norm';
  const now = o.now ?? Date.now;
  // ----- bookkeeping shared by the model's hands and the coded view -----
  const claimRefused = new Map<string, { p: Pos; still: () => Promise<boolean> }>(); // refused spots: where, and whether the claim still stops it (a request may have been posted since)
  let total = 0, capNoted = false;
  let reason = ''; // what the tool call in flight said it is for
  const stats = { additive: 0, changing: 0 };
  const key = (label: string, p: Pos) => label + '@' + Math.round(p.x * 2) + ',' + Math.round(p.y * 2);
  const spots: Spots = {
    refused: (p, r = 1.5) => [...claimRefused.values()].some((q) => Math.hypot(q.p.x - p.x, q.p.y - p.y) <= r),
    count: () => total,
  };
  const act: Act = { async run(r, fn) { reason = String(r ?? '').trim().slice(0, 160); try { return await fn(); } finally { reason = ''; } } };
  const touches = (): TouchStats => ({ mode, additive: stats.additive, changing: stats.changing, refusals: total });
  /** A refusal that need not be asked again: the cap, or this very spot refused before. */
  const early = async (label: string, p: Pos): Promise<Refusal | undefined> => {
    if (total >= MAX_REFUSALS) {
      total++;
      if (!capNoted) { capNoted = true; await afterAct(o.board, 'refusal cap', () => o.board.noted(o.agent, 'refusal_cap', { refusals: MAX_REFUSALS })); }
      return { ok: false, refused: true, repeat: true, reason: 'refused: ' + MAX_REFUSALS + ' refusals in this run. Stop trying what is refused and work on something else.' };
    }
    const again = claimRefused.get(key(label, p));
    if (!again) return undefined;
    if (await again.still()) { total++; return { ok: false, refused: true, repeat: true, reason: 'refused again: the ' + label + ' at ' + at(p) + ' is still inside a claim of someone else (the reason was given before). Ask the holder on the board, or use a spot outside the claim.' }; }
    claimRefused.delete(key(label, p));
    return undefined;
  };
  /** A refusal by a teammate's claim is remembered with the question to ask again. */
  const refuseClaim = (label: string, p: Pos, c: { reason: string; owner?: unknown }, still: () => Promise<boolean>): Refusal => {
    claimRefused.set(key(label, p), { p, still }); total++;
    return { ok: false, refused: true, reason: c.reason, owner: c.owner as string | undefined };
  };

  /** A held chat notice goes out before the next act (never with a slot window open: the slot acts do not call this). */
  const flushNotice = async () => { await (o.say as Partial<Notice> | undefined)?.flush?.(); };
  /** The one chat line about an act on another's build. */
  const sayAct = async (verb: string, e: Ent, why: string, ends: Ent[] = [e]) => {
    const named = ends.map((x) => `the ${richLine('{entity:' + x.name + '}', { known: new Set([x.name]) })} at ${gpsTag({ ...x.position, surface: o.board.surface })}`);
    // A wire call with one end is the logistic condition of that thing: no wire is laid.
    const did = ends.length > 1 ? 'set the wire between' : verb === 'set_wire' ? 'set the logistic condition of' : verb.replace(/_/g, ' ');
    const line = `${o.agent}: ${did} ${named.join(' and ')}${why ? ', ' + tagPlaces(why) : ''}`;
    try { await o.say?.(clipChat(line, 200)); } catch { /* chat is a courtesy */ }
  };

  type Group = 'additive' | 'changing';
  /** The event of a touch, with the time of the act: written late it says nothing about what was built there since. */
  const noteTouch = async (verb: string, fields: Record<string, unknown>): Promise<void> => {
    const when = o.board.time();
    await afterAct(o.board, `touch ${verb}`, () => o.board.noted(o.agent, 'touch', fields, when));
  };
  /** Records one touch of another's build, after the act: an event (who, whose, what act, group, reason, where) and the counters. */
  const touch = async (verb: string, group: Group, e: Ent, owner: string | undefined, why: string, coded: boolean, other?: Ent) => {
    stats[group]++;
    await noteTouch(verb, { act: verb, group, mode, entity: e.name, x: e.position.x, y: e.position.y, owner: owner ?? 'unknown', ...(why ? { reason: why } : {}), ...(coded ? { coded: true } : {}), ...(other ? { other: { entity: other.name, x: other.position.x, y: other.position.y, owner: o.own.ownerOf(other.name, other.position) ?? 'unknown' } } : {}) });
  };

  /** A teammate placed it within FRESH_TICKS: it is still building there. */
  const justPlaced = async (name: string, p: Pos): Promise<boolean> => {
    const at = o.own.placedAt(name, p);
    if (at === undefined || !o.tick) return false;
    const now = await o.tick().catch(() => undefined);
    return now !== undefined && now - at < FRESH_TICKS;
  };

  type Decision = { stop: Refusal } | { after?: (r?: any) => Promise<void>; before?: () => Promise<void> };
  const fuelNoted = new Map<string, number>(); // chest -> wall time of the last board line about a take from it
  /** The decision for one act on an entity: a refusal (another agent's claim), or what to do around the act. */
  const decide = async (verb: string, group: Group, e: Ent | undefined, coded: boolean, item?: unknown, ends?: Ent[]): Promise<Decision> => {
    const p = e?.position;
    if (!e || typeof e.name !== 'string' || !p || !isNum(p.x) || !isNum(p.y)) return { stop: { ok: false, refused: true, reason: 'refused: ' + verb + ' needs the entity and a finite position' } };
    // A dead player's bag is nobody's building: a claim laid over it is no reason to lose it.
    if ((verb === 'mine' || TAKES.has(verb)) && e.name === 'character-corpse') return {};
    const stop = await early(e.name, p);
    if (stop) return { stop };
    // What this agent placed itself is never refused: a claim laid over my own chest is no reason to lose it.
    if (!isNatural(e.name) && o.own.owns(e.name, p)) {
      // A removal of its own goes on the board too (no chat line, no touch count): teammates forget the machine instead of walking to it.
      if (verb !== 'mine' && verb !== 'pick_up_entity') return {};
      return { after: () => noteTouch(verb, { act: verb, group, mode, entity: e.name, x: p.x, y: p.y, owner: o.agent, ...(coded ? { coded: true } : {}) }) };
    }
    // Cooperation: additive help, taking items out and hand-gathering of natural things (ore not under another's drill) pass inside a
    // teammate's claim: a claim keeps two builders off one spot, what the machines make belongs to the team.
    // Taking down or correcting what stands there is help too when the agent says why: not what the teammate placed a moment ago, and not coded routines.
    const helping = !coded && reason.trim() !== '' && ['pick_up_entity', 'rotate', 'set_recipe', ...LATE].includes(verb) && !(await justPlaced(e.name, p));
    const help = group === 'additive' || TAKES.has(verb) || helping ? { additive: true } : verb === 'mine' && isNatural(e.name) && !o.own.drillOver(p) ? { natural: true } : undefined;
    const copts = help ? { help } : {};
    const c = await o.board.check(o.agent, [around(p, MARGIN)], verb, copts);
    const owner = o.own.ownerOf(e.name, p);
    if (!c.ok) {
      // a refusal says whose the thing is as well as which claim stops it
      const whose = owner ? ` (the ${e.name} at ${at(p)} was placed by ${owner})` : '';
      return { stop: refuseClaim(e.name, p, { ...c, reason: c.reason + whose }, async () => !(await o.board.check(o.agent, [around(p, MARGIN)], verb, { ...copts, probe: true })).ok) };
    }
    if (isNatural(e.name)) return {};
    const why = coded ? '' : reason; // the reason of a model call in flight is not the coded routine's
    // The teammate agent that placed a chest hears when the fuel upkeep takes from it, once per FUEL_TAKE_NOTE_MS (the routine puts the keep amount back).
    const fuelTake = coded && verb === 'take_from' && typeof item === 'string' && FUEL_ITEMS.includes(item) && owner !== undefined && (o.agentNames ?? []).includes(owner);
    // The line goes out before the act; a chest limit or a filter can be refused by the gesture itself (too many slots), so it is told afterwards.
    const tell = mode === 'norm' && group === 'changing' && !TAKES.has(verb), late = LATE.includes(verb);
    return {
      ...(tell && !late ? { before: () => sayAct(verb, e, why) } : {}),
      after: async (r) => {
        if (tell && late) await sayAct(verb, e, why, ends);
        await touch(verb, group, e, owner, why, coded, ends?.find((x) => x !== e));
        const k = key(e.name, p);
        if (!fuelTake || now() - (fuelNoted.get(k) ?? -Infinity) < FUEL_TAKE_NOTE_MS) return;
        fuelNoted.set(k, now());
        try { await o.board.message(o.agent, 'all', `${o.agent} took ${(r?.taken?.[item as string] ?? 0) as number} ${item} from the chest at ${at(p)} for the boiler`, o.tick ? await o.tick() : null); } catch { /* the board line is a courtesy */ }
      },
    };
  };

  const build = (coded: boolean) => {
    const gate = (verb: string, group: Group, onOk?: (r: any, a: any[]) => void): Wrap => (f) => async (...a: any[]) => {
      if (verb !== 'pick_from_slot' && verb !== 'put_in_slot') await flushNotice();
      const d = await decide(verb, group, a[0], coded, a[1]);
      if ('stop' in d) return d.stop;
      await d.before?.();
      const r = await f(...a);
      if (r?.ok) { onOk?.(r, a); await d.after?.(r); }
      return r;
    };
    const wrappers: Record<string, Wrap> = {
      walkTo: (f) => async (...a: any[]) => { try { return await f(...a); } finally { stepped(); } },
      mine: gate('mine', 'changing', (_r, a) => o.own.forget(a[0].name, a[0].position)),
      pickUpEntity: gate('pick_up_entity', 'changing', (_r, a) => o.own.forget(a[0].name, a[0].position)),
      rotateEntity: gate('rotate', 'changing'),
      // A swap keeps recipe, direction and contents: help, not a change. What was mine stays mine under its new name.
      replaceEntity: gate('upgrade', 'additive', (r, a) => {
        if (!o.own.owns(a[0].name, a[0].position)) return;
        o.own.forget(a[0].name, a[0].position);
        o.own.record(r.entity.name, r.entity.position);
      }),
      insertInto: gate('insert_into', 'additive'),
      takeFrom: gate('take_from', 'changing'),
      pickFromSlot: gate('pick_from_slot', 'changing'),
      putInSlot: gate('put_in_slot', 'additive'),
      stashInto: gate('stash_into', 'additive'),
      place: (f) => async (item: string, pos: Pos, ...rest: any[]) => {
        if (!pos || !isNum(pos.x) || !isNum(pos.y)) return { ok: false, refused: true, reason: 'refused: place needs a finite position' };
        await flushNotice();
        const label = String(item);
        const stop = await early(label, pos);
        if (stop) return stop;
        // A floor item takes one tile and changes nobody's build: a claim still stops it, nothing stands beside it or over it.
        const floor = TILE_ITEMS.has(label);
        const size = floor ? 1 : SIZE[label] ?? UNKNOWN_SIZE;
        const box = around(pos, size / 2 + MARGIN);
        // A thing the claim's holder asked for may go inside the claim; building beside the holder's work is judged below.
        const copts = { help: { item: label } };
        const c = await o.board.check(o.agent, [box], 'place', copts);
        if (!c.ok && typeof raw.nearby !== 'function') return refuseClaim(label, pos, c, async () => !(await o.board.check(o.agent, [box], 'place', { ...copts, probe: true })).ok);
        let after: (() => Promise<void>) | undefined, before: (() => Promise<void>) | undefined;
        let beside: { e: any; gap: number } | undefined;
        let pole = false, drawn = false; // drawn: a player planned this very thing here as a ghost
        // Building over something someone else placed is a change of it (the game may "place" onto a machine of the same name that already stands).
        if (!floor && typeof raw.nearby === 'function') {
          let list;
          try { list = await raw.nearby(size + 4, { center: pos, resources: false, limit: 60 }); } catch (e) {
            return { ok: false, refused: true, reason: 'refused: place could not see what stands at ' + at(pos) + ' (' + (e as Error).message.slice(0, 80) + ')' };
          }
          const mine = around(pos, size / 2 - 0.05);
          pole = /pole|substation/.test(label);
          drawn = list.some((e: any) => e.ghost === label && Math.hypot(e.position.x - pos.x, e.position.y - pos.y) < 0.6);
          for (const e of list) {
            if (isNatural(e.name, e.type) || SKIP_TYPES.has(e.type) || !e.box) continue;
            const b = e.box;
            if (b.right_bottom.x <= mine.x1 || b.left_top.x >= mine.x2 || b.right_bottom.y <= mine.y1 || b.left_top.y >= mine.y2) {
              // beside another's build (within 2 tiles), or a pole reaching another's machine: a helpful, additive touch
              const gap = Math.hypot(Math.max(b.left_top.x - mine.x2, mine.x1 - b.right_bottom.x, 0), Math.max(b.left_top.y - mine.y2, mine.y1 - b.right_bottom.y, 0));
              const reach = pole ? (POLE_CARRIES.has(e.type) ? -1 : POLE_REACH) : BESIDE;
              if (gap <= reach && !o.own.owns(e.name, e.position) && (!beside || gap < beside.gap)) beside = { e, gap };
              continue;
            }
            if (o.own.owns(e.name, e.position)) continue;
            const d = await decide('place', 'changing', { name: e.name, position: e.position }, coded);
            if ('stop' in d) return { ...d.stop, reason: d.stop.reason + ' (placing ' + item + ' at ' + at(pos) + ' would build over it)' };
            after = d.after; before = d.before;
            break;
          }
        }
        if (!c.ok) { // inside a teammate's claim, nothing asked for: allowed beside the holder's work, for a pole (it takes one tile and everybody needs the line) and for what a player drew there
          if ((!beside && !pole && !drawn) || after) return refuseClaim(label, pos, c, async () => !(await o.board.check(o.agent, [box], 'place', { ...copts, probe: true })).ok);
          const c2 = await o.board.check(o.agent, [box], 'place', { help: { additive: true } });
          if (!c2.ok) return refuseClaim(label, pos, c2, async () => !(await o.board.check(o.agent, [box], 'place', { ...copts, probe: true })).ok);
        }
        await before?.();
        const r = await f(item, pos, ...rest);
        if (r?.ok && !floor && !r.tile) {
          let tick: number | undefined;
          try { tick = await o.tick?.(); } catch { /* the stamp is a nicety */ }
          o.own.record(r.entity?.name ?? label, r.entity?.position ?? pos, tick);
          await after?.();
          if (!after && beside) {
            const why = coded ? '' : reason;
            await touch(pole ? 'place_pole' : 'place_beside', 'additive', { name: beside.e.name, position: beside.e.position }, o.own.ownerOf(beside.e.name, beside.e.position), why, coded);
            // a missing pole or part beside somebody's build is a fix worth a line: it names what was placed and where
            if (mode === 'norm') await sayAct('place', { name: r.entity?.name ?? label, position: r.entity?.position ?? pos }, why);
          }
        }
        return r;
      },
    };
    /** A look that finds something else (or nothing) where this agent recorded a placement: the record is dropped. */
    const lookAt: Wrap = (f) => async (...a: any[]) => {
      await flushNotice();
      const r = await f(...a);
      const e = a[0] as Ent | undefined;
      if (e?.position && isNum(e.position.x) && isNum(e.position.y)) {
        if (r?.ok && r.value?.position) o.own.confirm(r.value);
        else if (r && r.ok === false && /nothing there/.test(String(r.reason))) o.own.forget(e.name, e.position);
      }
      return r;
    };
    const lookWrappers: Record<string, Wrap> = { setRecipe: gate('set_recipe', 'changing'), feedLab: gate('feed_lab', 'additive'), at: lookAt };
    const wrapObj = <T extends object>(t: T, table: Record<string, Wrap>, over?: (k: string) => unknown): T => new Proxy(t, {
      get(target, k) {
        const v = Reflect.get(target, k, target);
        if (typeof k !== 'string') return v;
        const x = over?.(k);
        if (x !== undefined) return x;
        if (typeof v !== 'function') return v;
        const bound = v.bind(target);
        return table[k] ? table[k](bound) : bound;
      },
    });
    const looks = raw.looks ? wrapObj(raw.looks, lookWrappers) : raw.looks;
    // The red X of a chest (limitSlots below): a change like the others. No method of the Player, so it is added here.
    const limit = gate('set_limit_on', 'changing')((e: Ent, slots: number | 'none') => limitFromHere(raw as Hands, e, slots));
    const filter = gate('set_filter_on', 'changing')((e: Ent, wish: FilterWish) => filterFromHere(raw as Hands, e, wish));
    const spoil = gate('set_spoil_on', 'changing')((e: Ent, p: SpoilPriority) => spoilFromHere(raw as Hands, e, p));
    // A wire has two ends: each is judged, and one line and one record name both. The logistic condition has one.
    const wire = async (w: WireOptions) => {
      await flushNotice();
      // Claims and the ownership ledger know places on the ground only; a platform is the team's, as for platform_build.
      if (w.platform) return wireFromHere(raw as Hands, w);
      const ends = w.logistic ? [w.from] : [w.from, w.to];
      let after: ((r?: any) => Promise<void>) | undefined;
      // A teammate's end first: the record's owner is theirs.
      const theirs = (e: Ent) => !!o.own.ownerOf(e.name, e.position) && !o.own.owns(e.name, e.position);
      for (const e of [...ends].sort((a, b) => Number(theirs(b)) - Number(theirs(a)))) {
        const d = await decide('set_wire', 'changing', e, coded, undefined, ends);
        if ('stop' in d) return d.stop;
        after ??= d.after;
      }
      const r = await wireFromHere(raw as Hands, w);
      if (r.ok) await after?.(r);
      return r;
    };
    // A car is recorded where it stands, and after a drive it stands somewhere else.
    /** A walk got out of a car (after a killed call, or among enemies): its record names where it stands now. */
    const stepped = () => {
      const r = raw as { leftCar?: { name: string; position: Pos; loose: boolean } }, l = r.leftCar;
      if (!l) return;
      r.leftCar = undefined;
      if (o.own.hasLoose(l.name)) o.own.move(l.name, l.position, l.position, l.loose);
    };
    const cars: CarBook = {
      owns: (name, p, user) => { stepped(); return o.own.ownsCar(name, p, user); },
      moved: (name, from, to, loose, seen) => o.own.move(name, from, to, loose, seen),
      underWay: (name, from, to, seen) => { stepped(); o.own.move(name, from, to, true, seen); },
      where: () => { stepped(); return o.own.placesOf(VEHICLES); },
      gone: (name, at) => o.own.carGone(name, at),
    };
    return wrapObj(raw, wrappers, (k) => (k === 'looks' ? looks : k === 'limitChest' ? limit : k === 'setItemFilter' ? filter : k === 'spoilPriority' ? spoil : k === 'wireThings' ? wire : k === 'cars' ? cars : undefined));
  };
  const claimOn = async (rects: Rect[]) => { const c = await o.board.check(o.agent, rects, 'build', { probe: true }); return c.ok ? undefined : { owner: c.owner as string | undefined, reason: c.reason }; };
  const removal: Removal = async (e) => {
    const d = await decide('pick_up_entity', 'changing', e, false);
    if ('stop' in d) return { reason: d.stop.reason };
    const noted = async () => { await d.after?.({ ok: true }); };
    return { before: d.before, turned: noted, after: async () => { o.own.forget(e.name, e.position); await noted(); } };
  };
  const extras = { removal, spots, act, touches, claimOn, closed: () => o.board.closedTo(o.agent) };
  return hide(build(false), extras, hide(build(true), extras)) as unknown as GuardedHands;
}

/** The hands without the raw operations; the full set sits behind a key only the named capabilities know. */
function hide<T extends object>(full: T, extras?: Record<string, unknown>, coded?: object): T {
  return new Proxy(full, {
    get(target, k) {
      if (k === CAP) return target;
      if (k === CODED) return coded;
      if (typeof k === 'string') {
        if (RAW_OPS.includes(k)) return undefined;
        if (extras && k in extras) return extras[k];
      }
      const v = Reflect.get(target, k, target);
      return typeof v === 'function' ? v.bind(target) : v; // a method runs on the real object: its own bridge and helpers stay reachable
    },
  });
}

/** For an agent that has no board (no shared game): the hands as they are, minus the raw operations. The only place a raw Player becomes GuardedHands; run.ts uses it only when there is no board. */
export const noBoardHands = (raw: FullHands): GuardedHands => hide(raw) as unknown as GuardedHands;

/** Hands that change nothing: every changing call is refused. For a tool set that has no board (a wait without a waiter only looks). */
export function readOnlyHands(raw: Hands): GuardedHands {
  const no = (verb: string) => async () => ({ ok: false, refused: true, reason: `refused: ${verb} is not available here` });
  const mk = <T extends object>(t: T, names: Record<string, string>, looksOf?: unknown): T => new Proxy(t, {
    get(target, k) {
      if (typeof k === 'string') {
        if (names[k]) return no(names[k]);
        if (k === 'looks' && looksOf) return looksOf;
      }
      const v = Reflect.get(target, k, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  const looks = raw.looks ? mk(raw.looks, { setRecipe: 'set_recipe', feedLab: 'feed_lab' }) : undefined;
  return hide(mk(raw, { mine: 'mine', place: 'place', insertInto: 'insert_into', takeFrom: 'take_from', pickFromSlot: 'pick_from_slot', putInSlot: 'put_in_slot', stashInto: 'stash_into', rotateEntity: 'rotate', replaceEntity: 'upgrade', pickUpEntity: 'pick_up_entity', limitChest: 'set_limit_on', setItemFilter: 'set_filter_on', spoilPriority: 'set_spoil_on', wireThings: 'wire' }, looks)) as unknown as GuardedHands;
}

/** Whose a parked car is and where it was left (drive_to). */
export type CarBook = Required<Pick<DriveToOptions, 'moved' | 'underWay' | 'where' | 'gone'>> & { owns(name: string, p: Pos, user?: CarUser): boolean };
/** Undefined for hands without a board: every car is this agent's then. */
export const carBook = (h: object): CarBook | undefined => (h as { cars?: CarBook }).cars;

// ----- named capabilities: the raw operations a routine really needs -----
const fullOf = (h: object): any => (h as any)[CAP] ?? h; // hands that never went through hide (a test fake) are their own full set
const bindAll = <T extends object>(t: T, over: Record<string, unknown> = {}): T => new Proxy(t, {
  get(target, k) {
    if (typeof k === 'string' && k in over) return over[k];
    const v = Reflect.get(target, k, target);
    return typeof v === 'function' ? v.bind(target) : v;
  },
});

/** gather: its only raw operation is one read-only Lua query (what ore tiles lie around). */
export function gatherHands(h: Hands): GatherHands {
  const f = fullOf(h);
  return bindAll(f, { call: (req: { op?: string }) => { if (req?.op !== 'lua') throw new Error('gather may only ask a read-only lua query'); return f.call(req); } }) as GatherHands;
}
/** belt runs and inserters: hover, tap, seq, until and the bridge of the build gestures. */
export function buildHands(h: Hands): BeltHands & InserterHands { return bindAll(fullOf(h)) as BeltHands & InserterHands; }
/** set_filter: as limitSlots below. */
export function filterItems(h: Hands, e: { name: string; position: Pos }, wish: FilterWish): Promise<FilterResult> {
  const own = (h as any).setItemFilter as ((e: unknown, wish: unknown) => Promise<FilterResult>) | undefined;
  return own ? own(e, wish) : filterFromHere(h, e, wish);
}
/** set_spoil_priority: as limitSlots below. */
export function spoilPriority(h: Hands, e: { name: string; position: Pos }, wish: SpoilPriority): Promise<PriorityResult> {
  const own = (h as any).spoilPriority as ((e: unknown, wish: unknown) => Promise<PriorityResult>) | undefined;
  return own ? own(e, wish) : spoilFromHere(h, e, wish);
}
/** wire: as limitSlots below; a dry run changes nothing and is not gated. */
export function wireHands(h: Hands, o: WireOptions): Promise<WireResult> {
  const own = (h as any).wireThings as ((o: WireOptions) => Promise<WireResult>) | undefined;
  return own && !o.dryRun ? own(o) : wireFromHere(h, o);
}
/** limit_chest: guarded hands carry their own, checked like every change; hands of a run without a board run the gesture as they are. */
export function limitSlots(h: Hands, e: { name: string; position: Pos }, slots: number | 'none'): Promise<LimitResult> {
  const own = (h as any).limitChest as ((e: unknown, slots: unknown) => Promise<LimitResult>) | undefined;
  return own ? own(e, slots) : limitFromHere(h, e, slots);
}
/** In reach by hand, else from the map (ground-view.ts). */
const wireFromHere = (h: Hands, o: WireOptions): Promise<WireResult> => wireThings(buildHands(h) as unknown as WireHands, h.looks, o);
const filterFromHere = (h: Hands, e: Ent, wish: FilterWish): Promise<FilterResult> => fromHere(buildHands(h) as unknown as FilterHands & GroundHands, h.looks, e, (x) => setItemFilter(x, e, wish));
const spoilFromHere = (h: Hands, e: Ent, wish: SpoilPriority): Promise<PriorityResult> => fromHere(buildHands(h) as unknown as SpoilHands & GroundHands, h.looks, e, (x) => setSpoilPriority(x, e, wish));
const limitFromHere = (h: Hands, e: Ent, slots: number | 'none'): Promise<LimitResult> => fromHere(buildHands(h) as unknown as LimitHands & GroundHands, h.looks, e, (x) => limitChest(x, e, slots));
/** The same hands, routines' full set included, that tell of every item they put down. */
export function watchPlace(h: Hands, placed: (item: string, at: { x: number; y: number }) => Promise<void>, pickedUp?: (e: { name: string; position: { x: number; y: number } }) => Promise<void>): Hands {
  const watched = (t: any): any => new Proxy(t, {
    get(target, k) {
      const v = Reflect.get(target, k, target);
      if (k === CAP && v) return watched(v);
      if (typeof v !== 'function') return v;
      if (k === 'pickUpEntity' && pickedUp) return async (...a: any[]) => {
        const r = await v.apply(target, a);
        if (r?.ok) await pickedUp(a[0]);
        return r;
      };
      if (k !== 'place') return v.bind(target);
      return async (...a: any[]) => {
        const r = await v.apply(target, a);
        if (r?.ok) await placed(String(a[0]), r.entity?.position ?? a[1]);
        return r;
      };
    },
  });
  return watched(h);
}
/** drive_to: the keys and the bridge it reads its own vehicle through; putting the car down and fuelling it go through the guard. */
export function driveHands(h: Hands): FullHands { return bindAll(fullOf(h)) as FullHands; }
/** setup_power: select and the bridge, for reading placement spots and the status of what it built. */
export function powerHands(h: Hands): PowerHands { return bindAll(fullOf(h)) as PowerHands; }
/** build_plan: the bridge for its read-only site look, and the screen geometry it chooses standing spots with. Every place, turn and recipe goes through the guard. */
export function planHands(h: Hands): PlanHands { return bindAll(fullOf(h)) as PlanHands; }
/** route_belt: as build_plan, plus the memory its paths are kept in. */
export function routeHands(h: Hands): RouteHands { return bindAll(fullOf(h)) as unknown as RouteHands; }
/** base_layout: as route_belt, plus the map key, by which it sees how fast the game answers. */
export function baseHands(h: Hands): BaseHands { return bindAll(fullOf(h)) as unknown as BaseHands; }
/** build_mine: as route_belt, plus the screen box its check reads in. */
export function mineHands(h: Hands): MineHands { return bindAll(fullOf(h)) as unknown as MineHands; }
/** build_smelter: as route_belt, plus the look at what stands around and the hover of the check. */
export function smelterHands(h: Hands): SmelterHands { return bindAll(fullOf(h)) as unknown as SmelterHands; }
/** build_coal_feed: as route_belt, plus the hover looks and the first coal by hand. */
export function feedHands(h: Hands): FeedHands { return bindAll(fullOf(h)) as unknown as FeedHands; }
