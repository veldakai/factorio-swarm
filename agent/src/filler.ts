// Wait until: what the wait tool does. The model says what it is waiting for (a typed condition) and for how long at most; this
// code fills the time with short, safe, coded work in a fixed order (fuel upkeep when due, a watch round, collecting furnace
// output, hand-gathering what the open goals are short of, queueing crafts, walking to the next known work), looks at the
// condition between the steps with the look that fits it (hover the machine, open the inventory) and ends the moment it holds.
// When nothing useful is left it idles in short chunks and says so. One actor on the hands: it runs awaited inside the tool call.
// Safety is upkeep's: no step while a window is open or the hand holds an item, an own wall budget per wait and run-wide caps,
// no error escapes (a failing step is reported and its kind pauses), only machines this agent placed when an owned filter is given.
// State (caps, pauses) lives in this object: a new process starts with fresh caps. Each step and each look is a "filler" span:
// swarm flow counts the visible ones as active time and the rest of the tool call as an idle wait.
import type { Clock, Memory } from '../../rig/src/memory.ts';
import type { Hovered, Item, Pos } from '../../rig/src/senses.ts';
import { FURNACE_OUTPUTS, HALF_STACK, type Machine, type RefuelOptions, type RefuelResult } from '../../rig/src/routines/refuel.ts';
import { GATHER_RESOURCES } from '../../rig/src/routines/gather.ts';
import { entityNames, type Check } from './goals.ts';
import type { UpkeepHands } from './upkeep.ts';
import { blockerOf, type Blocker } from './power-feedback.ts';
import type { Hands } from './tools.ts';
import { UPKEEP_TARGET } from './upkeep.ts';
import type { Tracer } from './trace.ts';
import { codedHands, offLimits, powerHands, type GuardedHands } from './hands-guard.ts';
import { gatherClear } from './gather-nests.ts';
import { refuelRound, type RefuelHands } from '../../rig/src/routines/refuel.ts';
import { platformLook, type LookHands, type PlatformSight } from '../../rig/src/routines/passenger.ts';
import { loadGameData } from '../../rig/src/gamedata.ts';
import { STOP_WORDS, rest, stopReason, type StopReason } from '../../rig/src/cancel.ts';

const recipesOf = () => loadGameData().recipes;

/** The longest one wait may be (the wait ends at once on a chat line; the tool declares its own, longer deadline). */
export const MAX_WAIT_SECONDS = 150;
/** The longest a wait for a platform may be, under the time limit of a task: while the platform flies the wait goes on past the seconds asked for (15000 km at 10 km/s). */
export const PLATFORM_WAIT_SECONDS = 1500;
/** A flight seen under way holds the wait for this long, until the next look. */
const FLIGHT_HOLD_MS = 60_000;
/** Of a ship whose numbers are not read: a leg, and when a stop is worth another look. */
const LEG_MS = 2 * 60_000, LOOK_MS = 5 * 60_000;
/** A flight this long over its time, seen again, is taken for the next one. */
const LATE_MS = 5 * 60_000;
/** That a platform does not start by itself ends one wait at once, then not again for this long: who was told it may wait for the start. */
export const STOPPED_AGAIN_MS = 10 * 60_000;
/** One filler step: at most this many wall seconds. */
export const STEP_SECONDS = 10;
/** Idle sleeps in chunks of this size, looking at the condition and at the fillers again after each. */
export const IDLE_CHUNK_SECONDS = 5;
/** A hand-gathering step goes only when a charted patch of the resource is this close (tiles). */
export const PATCH_TILES = 25;
/** A step that failed pauses its kind for this many game ticks (30 s). */
export const PAUSE_TICKS = 1800;
/** Run-wide caps: wall seconds of filler steps, steps, items gathered, craft calls, walks. */
export const MAX_FILLER_SECONDS = 1200;
export const MAX_STEPS = 300;
export const MAX_GATHERED = 150;
export const MAX_CRAFTS = 20;
export const MAX_WALKS = 60;
/** A machine is worth a walk only when it is farther than this (tiles); the machine a wait is about, farther than WALK_NEAR. */
const WALK_FAR = 15;
/** A wait never walks back to known work further than this. */
export const WALK_MAX = 250;
const WALK_NEAR = 8;
/** A walk to work the wait is not about needs this much of the wait left: a short wait is spent where the body stands. */
const WALK_LEFT_MS = 15_000;
const GATHER_PER_STEP = 5;
const CRAFT_PER_STEP = 5;

type Result<T = object> = ({ ok: true } & T) | { ok: false; reason: string };
export type CraftResult = { ok: true; queued: number } | { ok: false; reason: string; craftable?: number };

/** What it waits for. items: at least count of an item in the inventory or in a named machine or chest; status: a machine shows this status; platform: an own platform stands over this planet. */
export type Condition =
  | { kind: 'items'; item: string; count: number; at: 'inventory' | Machine }
  | { kind: 'status'; status: string; at: Machine }
  | { kind: 'research'; tech: string }
  | { kind: 'platform'; name: string; planet: string }
  | { kind: 'seconds' };

const NAME = /^[a-z0-9][a-z0-9-]*$/;
export const parsePlace = (s: string): Machine | undefined => {
  const m = /^\s*([a-z0-9-]+)\s*[@ ]\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(s);
  return m ? { name: m[1], position: { x: Number(m[2]), y: Number(m[3]) } } : undefined;
};

/** The tool's four words to a typed condition, or the one-line problem. */
export function parseCondition(i: { until: string; what: string; where: string; count: number }): { ok: true; cond: Condition } | { ok: false; reason: string } {
  const what = String(i.what ?? '').trim(), where = String(i.where ?? '').trim();
  if (i.until === 'seconds') return { ok: true, cond: { kind: 'seconds' } };
  if (i.until === 'platform') {
    const planet = where.toLowerCase();
    if (!what) return { ok: false, reason: '"what" must be the name of the platform, for example the one you are aboard of' };
    if (!NAME.test(planet)) return { ok: false, reason: '"where" must be the planet it shall stand over, for example vulcanus' };
    return { ok: true, cond: { kind: 'platform', name: what, planet } };
  }
  if (!NAME.test(what)) return { ok: false, reason: `"what" must name the ${i.until === 'research' ? 'technology' : i.until === 'status' ? 'status' : 'item'}, in lower case with dashes` };
  if (i.until === 'research') return { ok: true, cond: { kind: 'research', tech: what } };
  const at = where === 'inventory' ? 'inventory' as const : parsePlace(where);
  if (i.until === 'items') {
    if (!at) return { ok: false, reason: '"where" must be "inventory" or a machine or chest written name@x,y, for example stone-furnace@12.5,-3' };
    if (!(i.count >= 1)) return { ok: false, reason: '"count" must be at least 1' };
    return { ok: true, cond: { kind: 'items', item: what, count: i.count, at } };
  }
  if (i.until === 'status') {
    if (!at || at === 'inventory') return { ok: false, reason: '"where" must be the machine written name@x,y, for example stone-furnace@12.5,-3' };
    return { ok: true, cond: { kind: 'status', status: what, at } };
  }
  return { ok: false, reason: 'until must be items, status, research, platform or seconds' };
}

const at2 = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const count = (list: Item[] | undefined, item: string) => (list ?? []).filter((i) => i.name === item).reduce((s, i) => s + i.count, 0);

/** What the filler uses of the body: upkeep's hands (window, hand, walking, rounds) and the few more it needs, all through the same primitives and looks the tools use. */
export type FillerHands = UpkeepHands & {
  /** The hover look of one machine or chest (the gesture: point at it), fresh. */
  hover(m: Machine): Promise<Result<{ hovered: Hovered }>>;
  /** The inventory as the character screen shows it; fresh repeats the look, otherwise the remembered one. Null when it could not be read. */
  inventory(fresh: boolean): Promise<Item[] | null>;
  /** A technology: researched, being researched now, or neither; unknown when the screens could not be read. */
  tech(name: string): Promise<'done' | 'current' | 'other' | 'unknown'>;
  /** What the gather routine got in this time, with the reason when it stopped short. */
  gather(resource: string, count: number, maxSeconds: number): Promise<{ gathered: number; reason?: string }>;
  /** Where an own platform is on its way to this planet, as the view aboard or the list beside the map shows it. */
  platform(name: string, planet: string): Promise<PlatformSight>;
  craft(recipe: string, count: number): Promise<CraftResult>;
  /** The hand-crafting queue has something in it. */
  crafting(): Promise<boolean>;
};

/** What the driver tells the filler about the work in hand, read again at every wait. */
export type Focus = {
  /** The checks of the goals that are not done yet (the open goals), in charter order. */
  checks: Check[];
  /** The machines of a sustained working goal, when one is open: a watch round is a filler too. */
  watch?: { machines: Machine[] };
  /** Upkeep as the driver runs it between steps (spans, counters and the window sample included). Undefined when nothing was due. */
  upkeep(s: { signal?: AbortSignal; watch: boolean }): Promise<{ line: string; ran: boolean; ok: boolean } | undefined>;
  tracer?: Tracer;
};

/** Open work the agent could do instead of letting time pass: what it is and how to start. */
export type Job = { key: string; job: string; step: string };
/** A wait this short may belong to a job (something about to come out of a machine): one a minute passes without the question. */
export const SHORT_WAIT_SECONDS = 15;
const SHORT_EVERY_MS = 60_000;
/** A job refuses one wait, then not again for this long: a model that cannot do it repeats the wait and gets it. Run-wide cap on refusals. */
export const REOFFER_MS = 10 * 60_000;
export const MAX_REFUSALS_OF_WAITS = 60;
/**
 * While a job is open that already refused its wait, a wait that only passes time is cut to these lengths: the next one for every such wait
 * in a row, so an agent that ignores the job does not call the model every few seconds. Back to the first when the agent acted (acted()) or a
 * new job appears.
 */
export const REFUSED_WAIT_SECONDS = [10, 20, 40, 60];

export type FillerKind = 'fuel' | 'watch' | 'collect' | 'gather' | 'craft' | 'walk';
export type Step = { kind: FillerKind; ok: boolean; line: string; seconds: number };
export type WaitOutcome = {
  /** held: the condition held (ended early). max: the time ran out. */
  ended: 'held' | 'max' | 'blocked' | 'open_work';
  /** Set when a wait that only passes time was refused or cut short for this job. */
  job?: Job;
  /** Set when the wait ended at once because the machine cannot reach the condition for a reason visible now (no power, no fuel, no recipe, full output). */
  blocked?: { machine: Machine; why: string; electric?: 'unconnected' | 'dry' };
  /** Set when the wait for a platform ended at once: why it does not come by itself, and who can start it. */
  halted?: string;
  /** Whether the condition held at the last look; null for plain seconds, undefined-looking never. */
  held: boolean | null;
  /** Set when the wait was stopped: a chat line is waiting, the character died, and so on. */
  interrupted?: StopReason;
  waited: number;
  idle: number;
  seen?: string;
  steps: Step[];
  notes: string[];
  /** Why the hands stood still, when they did. */
  idleWhy?: string;
  lines: [string, string];
};

export type WaiterOptions = {
  memory: Memory;
  hands: FillerHands;
  tick: () => Promise<number>;
  focus?: () => Promise<Focus | undefined> | Focus | undefined;
  /** The open work of the team that this agent could do, most pressing first. Without it no wait is refused. */
  jobs?: (forFlight?: boolean) => Promise<Job[]> | Job[];
  /** Machines the filler may work on (a team game: only what this agent placed). Without it every remembered machine. */
  owned?: (m: Machine) => boolean;
  /** Places the filler must not work at (refused earlier): a patch there is not gathered from. */
  blocked?: (p: Pos) => boolean;
  /** Whether hand-crafting can make this item. Default: the game data says so. */
  canCraft?: (item: string) => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  tracer?: Tracer;
  caps?: Partial<{ seconds: number; steps: number; gathered: number; crafts: number; walks: number }>;
};
/** signal: aborted (rig/src/cancel.ts), the wait and the step in progress end within a moment, with interrupted: the reason. */
export type Waiter = { /** It is told the open work, so a long wait on research needs no cut by the caller. */ watchesJobs?: boolean; /** The agent did something other than looking and waiting. */ acted?(): void; wait(c: Condition, maxSeconds: number, signal?: AbortSignal): Promise<WaitOutcome>; stats(): { steps: number; seconds: number; gathered: number; crafts: number; walks: number } };

const COLLECT = { items: FURNACE_OUTPUTS, above: HALF_STACK };
const FURNACES = ['stone-furnace', 'steel-furnace'];
const keyOf = (m: Machine) => `${m.name}@${Math.round(m.position.x * 2)},${Math.round(m.position.y * 2)}`;

export function makeWaiter(o: WaiterOptions): Waiter {
  const { hands, memory } = o;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const cap = { seconds: MAX_FILLER_SECONDS, steps: MAX_STEPS, gathered: MAX_GATHERED, crafts: MAX_CRAFTS, walks: MAX_WALKS, ...o.caps };
  const owned = o.owned ?? (() => true);
  const used = { steps: 0, ms: 0, gathered: 0, crafts: 0, walks: 0 };
  const pausedUntil = new Map<string, number>(); // kind or "kind:key" -> game tick
  const refusedAt = new Map<string, number>(); // job key -> when it last refused a wait
  let refusals = 0, shortAt = -Infinity;
  const cuts = new Map<string, number>(); // job key -> waits cut short for it in a row
  /** offer: the job that refuses this wait; open: the keys of the open work, offered before or not. */
  const jobFor = async (): Promise<{ offer?: Job; open: string[] }> => {
    try {
      const jobs = await o.jobs?.() ?? [];
      const offer = refusals >= MAX_REFUSALS_OF_WAITS ? undefined : jobs.find((j) => now() - (refusedAt.get(j.key) ?? -Infinity) >= REOFFER_MS);
      return { ...(offer ? { offer } : {}), open: jobs.map((j) => j.key) };
    } catch { return { open: [] }; }
  };
  let recipes: ((i: string) => boolean) | undefined;
  const canCraft = o.canCraft ?? ((item: string) => {
    if (!recipes) {
      try { const r = recipesOf(); recipes = (i) => { const x = r[i]; return !!x && x.categories.some((c) => /crafting/.test(c)) && !x.categories.includes('smelting'); }; } catch { recipes = () => false; }
    }
    return recipes(item);
  });

  const span = (kind: string, visible: boolean, attrs: Record<string, string | number | boolean> = {}) =>
    o.tracer?.startSpan('filler', { attributes: { 'swarm.filler': kind, 'swarm.visible': visible, ...attrs } });

  // ---------- the condition: the look that fits it ----------
  const stoppedAt = new Map<string, number>(); // platform and state -> when a wait last ended for it
  // A flight or a loading stop is not stood through while other work is open: one answer for each, then the wait is a wait again. Not kept over a restart.
  const answered = new Map<string, { leg: string; until: number }>(); // platform -> the flight or stop already answered for
  const clock = (ms: number): string => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const shipNews = (name: string, s: PlatformSight): { text: string; until: number } => {
    const t = now(), read = memory.recall<{ km: number; speed: number }>('ship', name, { tick: 0, wall: t }); // the last platform_go or ship_status
    let { km, speed } = s;
    if (s.flying && km === undefined && read && read.value.speed >= 1) { const left = read.value.km - read.value.speed * (t - read.wall) / 1000; if (left > 0) ({ km, speed } = { km: Math.round(left), speed: read.value.speed }); }
    const eta = km !== undefined && speed !== undefined && speed >= 1 ? t + Math.ceil(km / speed) * 1000 : undefined, look = eta ?? t + (s.flying ? LEG_MS : LOOK_MS);
    const numbers = !s.flying ? 'speed 0, no arrival time until it leaves'
      : eta !== undefined ? `${km} km left at ${speed} km/s, arrives about ${clock(eta)}` : `distance and speed not read, a leg takes about ${LEG_MS / 60_000} min`;
    return { text: `${s.line}; ${numbers}. It is ${clock(t)} now: do other work; look again with ship_status after ${clock(look + 59_000)}`, until: s.flying ? look + LATE_MS : Infinity };
  };
  const look = async (c: Condition): Promise<{ held: boolean | undefined; seen: string; blocked?: Blocker; halted?: string; flying?: boolean; sight?: PlatformSight }> => {
    if (c.kind === 'seconds') return { held: undefined, seen: '' };
    if (c.kind === 'platform') {
      const s = await hands.platform(c.name, c.planet);
      if (s.there || s.flying) return { held: s.there, seen: s.line, flying: s.flying, sight: s };
      const key = `${c.name}|${s.stopped}`, told = !!s.stopped && now() - (stoppedAt.get(key) ?? -Infinity) < STOPPED_AGAIN_MS;
      if (s.stopped && !told) stoppedAt.set(key, now());
      return { held: false, seen: s.line, sight: s, ...(s.never || (s.stopped && !told) ? { halted: s.line } : {}) };
    }
    if (c.kind === 'research') {
      const s = await hands.tech(c.tech);
      return s === 'done' ? { held: true, seen: `${c.tech} is researched` } : s === 'current' ? { held: false, seen: `${c.tech} is still being researched` }
        : s === 'other' ? { held: false, seen: `${c.tech} is not being researched` } : { held: undefined, seen: 'could not read the research screen' };
    }
    if (c.kind === 'items' && c.at === 'inventory') {
      const inv = await hands.inventory(true);
      if (!inv) return { held: undefined, seen: 'could not read the inventory' };
      const n = count(inv, c.item);
      return { held: n >= c.count, seen: `${n} ${c.item} in your inventory` };
    }
    const place = (c as { at: Machine }).at;
    const h = await hands.hover(place);
    if (!h.ok) return { held: undefined, seen: `could not look at the ${place.name} at ${at2(place.position)} (${h.reason})` };
    const held = c.kind === 'status' ? h.hovered.status === c.status : count(h.hovered.contents, c.item) + count(h.hovered.fuel, c.item) >= c.count;
    const blocked = held ? undefined : blockerOf(h.hovered, c.kind === 'status' ? c.status : undefined);
    if (c.kind === 'status') return { held, seen: `the ${place.name} at ${at2(place.position)} is ${h.hovered.status ?? 'without a status'}`, ...(blocked ? { blocked } : {}) };
    const n = count(h.hovered.contents, c.item) + count(h.hovered.fuel, c.item);
    return { held, seen: `${n} ${c.item} in the ${place.name} at ${at2(place.position)}${!held && h.hovered.status ? `, which is ${h.hovered.status}` : ''}`, ...(blocked ? { blocked } : {}) };
  };

  // ---------- facts from Memory ----------
  const facts = (clock: Clock): Hovered[] => memory.keys('at').map((k) => memory.recall<Hovered>('at', k, clock)?.value).filter((v): v is Hovered => !!v?.position);
  const placedCount = (entity: string, clock: Clock): number => {
    const seen: Pos[] = [];
    const add = (p: Pos) => { if (!seen.some((q) => dist(p, q) < 0.5)) seen.push(p); };
    for (const h of facts(clock)) if (h.name === entity) add(h.position);
    for (const k of memory.keys('placed')) { const v = memory.recall<Machine>('placed', k, clock)?.value; if (v?.name === entity) add(v.position); }
    return seen.length;
  };
  const patchNear = (resource: string, from: Pos, clock: Clock): Pos | undefined => {
    const list: Pos[] = [];
    for (const kind of ['map', 'around']) for (const k of memory.keys(kind)) {
      const v = memory.recall<{ patches?: { resource: string; centroid: Pos }[]; resources?: { resource: string; centroid: Pos }[] }>(kind, k, clock)?.value;
      for (const p of [...(v?.patches ?? []), ...(v?.resources ?? [])]) if (p.resource === resource && p.centroid && dist(p.centroid, from) <= PATCH_TILES && !(o.blocked?.(p.centroid))) list.push(p.centroid);
    }
    return list.sort((a, b) => dist(a, from) - dist(b, from))[0];
  };

  // ---------- what the open goals need ----------
  const GATHERABLE: Record<string, string> = { 'iron-ore': 'iron-ore', 'copper-ore': 'copper-ore', coal: 'coal', stone: 'stone', 'stone-brick': 'stone' };
  const shortOf = (checks: Check[], inv: Item[] | null): { resource: string; short: number }[] => {
    const out = new Map<string, number>();
    for (const c of checks) {
      if (c.kind !== 'state' || c.is !== 'inventory_at_least') continue;
      const resource = GATHERABLE[c.item];
      if (!resource || !(GATHER_RESOURCES as readonly string[]).includes(resource)) continue;
      const short = c.count - count(inv ?? [], c.item);
      if (short > 0) out.set(resource, Math.max(out.get(resource) ?? 0, short));
    }
    return [...out].map(([resource, short]) => ({ resource, short }));
  };
  const craftsWanted = (checks: Check[], inv: Item[] | null, clock: Clock): { item: string; n: number }[] => {
    const out = new Map<string, number>();
    const want = (item: string, n: number) => { if (n > 0 && canCraft(item)) out.set(item, Math.max(out.get(item) ?? 0, n)); };
    for (const c of checks) {
      if (c.kind !== 'state') continue;
      if (c.is === 'inventory_at_least') want(c.item, c.count - count(inv ?? [], c.item));
      else if (c.is === 'seen_at_least' || c.is === 'on_resource' || c.is === 'output_into') {
        const entity = entityNames(c)[0];
        want(entity, c.count - placedCount(entity, clock) - count(inv ?? [], entity));
      }
    }
    return [...out].map(([item, n]) => ({ item, n: Math.min(n, CRAFT_PER_STEP) }));
  };

  // ---------- the fillers, in order ----------
  type Ctx = { cond: Condition; focus: Focus; signal: AbortSignal; leftMs: () => number; tick: number; clock: Clock; me: Pos; notes: string[] };
  type Filler = { kind: FillerKind; ready: (c: Ctx) => boolean; run: (c: Ctx) => Promise<Omit<Step, 'seconds' | 'kind'> | undefined> };
  const stepMs = (c: Ctx) => Math.max(1000, Math.min(STEP_SECONDS * 1000, c.leftMs()));
  const cut = (s: string, n = 140) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

  const upkeepFiller = (kind: 'fuel' | 'watch'): Filler => ({
    kind, ready: (c) => kind === 'fuel' || !!c.focus.watch,
    run: async (c) => {
      const r = await c.focus.upkeep({ signal: c.signal, watch: kind === 'watch' });
      if (!r) return undefined;
      if (!r.ran) { c.notes.push(cut(r.line, 220)); return undefined; } // a note (no coal anywhere): told, not a step
      return { ok: r.ok, line: cut(r.line) };
    },
  });
  const furnacesFull = (c: Ctx): Machine[] => {
    const out: Machine[] = [];
    for (const h of facts(c.clock)) {
      if (!FURNACES.includes(h.name) || !(h.contents ?? []).some((i) => FURNACE_OUTPUTS.includes(i.name) && i.count > HALF_STACK)) continue;
      const m = { name: h.name, position: h.position };
      if (owned(m) && !((pausedUntil.get(`collect:${keyOf(m)}`) ?? 0) > c.tick)) out.push(m);
    }
    return out.sort((a, b) => dist(a.position, c.me) - dist(b.position, c.me)).slice(0, 3);
  };
  const collect: Filler = {
    kind: 'collect', ready: (c) => furnacesFull(c).length > 0,
    run: async (c) => {
      const machines = furnacesFull(c);
      for (const m of machines) pausedUntil.set(`collect:${keyOf(m)}`, c.tick + 3600); // one try per machine and minute, whatever came of it
      const opts: Parameters<UpkeepHands['round']>[0] = { machines, target: UPKEEP_TARGET, maxSeconds: stepMs(c) / 1000, lookOnly: true, collect: COLLECT, signal: c.signal };
      const r: RefuelResult = await hands.round(opts);
      hands.changed('inventory'); // the round re-read every machine it took from (and made a failed re-read stale itself): no look of a machine is voided here
      const took = r.machines.filter((m) => m.took).map((m) => `took ${Object.entries(m.took!).map(([n, k]) => `${k} ${n}`).join(' and ')} from the ${m.name} at ${m.x}, ${m.y}`);
      const line = took.length ? took.join('; ') : r.ok ? 'looked at the full furnaces, nothing to take' : `collecting failed: ${r.reason}`;
      return { ok: r.ok, line: [line, ...(r.feeds ?? [])].join('; ') };
    },
  };
  let invCache: Item[] | null = null;
  const gather: Filler = {
    kind: 'gather',
    ready: (c) => used.gathered < cap.gathered && shortOf(c.focus.checks, invCache).some((s) => (pausedUntil.get(`gather:${s.resource}`) ?? 0) <= c.tick && !!patchNear(s.resource, c.me, c.clock)),
    run: async (c) => {
      const s = shortOf(c.focus.checks, invCache).find((x) => (pausedUntil.get(`gather:${x.resource}`) ?? 0) <= c.tick && !!patchNear(x.resource, c.me, c.clock))!;
      const n = Math.min(s.short, GATHER_PER_STEP, cap.gathered - used.gathered);
      const r = await hands.gather(s.resource, n, stepMs(c) / 1000);
      hands.changed('inventory'); hands.changed('around');
      const got = r.gathered;
      used.gathered += got;
      if (!got) pausedUntil.set(`gather:${s.resource}`, c.tick + PAUSE_TICKS);
      return { ok: got > 0, line: got > 0 ? `gathered ${got} ${s.resource}` : `could not gather ${s.resource} (${r.reason ?? 'nothing mined'})` };
    },
  };
  const craftList = (c: Ctx) => craftsWanted(c.focus.checks, invCache, c.clock).filter((w) => (pausedUntil.get(`craft:${w.item}`) ?? 0) <= c.tick);
  const craft: Filler = {
    kind: 'craft', ready: (c) => used.crafts < cap.crafts && craftList(c).length > 0,
    run: async (c) => {
      if (await hands.crafting()) return undefined; // the queue is busy: that is visible work already
      const w = craftList(c)[0];
      used.crafts++;
      let r = await hands.craft(w.item, w.n);
      if (!r.ok && r.reason === 'missing ingredients' && (r.craftable ?? 0) > 0) r = await hands.craft(w.item, Math.min(w.n, r.craftable!));
      hands.changed('inventory'); hands.changed('crafting');
      if (!r.ok) pausedUntil.set(`craft:${w.item}`, c.tick + PAUSE_TICKS);
      return { ok: r.ok, line: r.ok ? `queued ${r.queued} ${w.item}` : `could not craft ${w.item} (${r.reason})` };
    },
  };
  const walkTarget = (c: Ctx): Machine | undefined => {
    if ((c.cond.kind === 'items' && c.cond.at !== 'inventory') || c.cond.kind === 'status') {
      const m = (c.cond as { at: Machine }).at;
      if (dist(m.position, c.me) > WALK_NEAR && !((pausedUntil.get(`walk:${keyOf(m)}`) ?? 0) > c.tick)) return m;
    }
    if (c.leftMs() < WALK_LEFT_MS) return undefined;
    const wanted = new Set<string>([...c.focus.checks.flatMap((k) => (k.kind === 'state' && 'entity' in k ? entityNames(k) : []))]);
    const list: Machine[] = [...(c.focus.watch?.machines ?? [])];
    for (const h of facts(c.clock)) if (wanted.has(h.name)) list.push({ name: h.name, position: h.position });
    const mine = list.filter((m) => owned(m) && !((pausedUntil.get(`walk:${keyOf(m)}`) ?? 0) > c.tick)).sort((a, b) => dist(a.position, c.me) - dist(b.position, c.me));
    return mine.length && dist(mine[0].position, c.me) > WALK_FAR && dist(mine[0].position, c.me) <= WALK_MAX ? mine[0] : undefined; // already near known work: stay, never tour from machine to machine
  };
  const walk: Filler = {
    kind: 'walk', ready: (c) => used.walks < cap.walks && !!walkTarget(c),
    run: async (c) => {
      const m = walkTarget(c)!;
      used.walks++;
      const r = await hands.walkTo(m.position, 4, stepMs(c));
      hands.changed('around');
      const after = await hands.position().catch(() => c.me);
      const moved = dist(after, c.me) > 3;
      if (!r.ok && !moved) pausedUntil.set(`walk:${keyOf(m)}`, c.tick + PAUSE_TICKS);
      return { ok: r.ok || moved, line: `walked toward the ${m.name} at ${at2(m.position)}${r.ok ? '' : moved ? ' (not there yet)' : ` (could not: ${r.reason})`}` };
    },
  };
  const FILLERS: Filler[] = [upkeepFiller('fuel'), upkeepFiller('watch'), collect, gather, craft, walk];

  // ---------- one wait ----------
  const wait = async (cond: Condition, maxSeconds: number, signal?: AbortSignal): Promise<WaitOutcome> => {
    const t0 = now(), longest = cond.kind === 'platform' ? Math.max(maxSeconds, PLATFORM_WAIT_SECONDS) : maxSeconds;
    let deadline = t0 + Math.max(1, maxSeconds) * 1000, limit = maxSeconds;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), Math.max(1, longest) * 1000 + 1500); // a round in flight winds down after the deadline
    const stepSignal = signal ? AbortSignal.any([ctl.signal, signal]) : ctl.signal;
    const steps: Step[] = [], notes: string[] = [];
    let interrupted: StopReason | undefined;
    let job: Job | undefined;
    let shortened = false;
    // Only a wait that does nothing but pass time is questioned: items and status waits belong to a job.
    let passive = cond.kind === 'seconds' || cond.kind === 'research';
    if (passive && maxSeconds <= SHORT_WAIT_SECONDS && t0 - shortAt >= SHORT_EVERY_MS) { shortAt = t0; passive = false; }
    let idleMs = 0, seen: string | undefined, held: boolean | undefined, idleWhy: string | undefined, blocked: Blocker | undefined, halted: string | undefined;
    let soft: Blocker | undefined, softFrom = 0; // no_fuel and full_output: the filler's own step may fix them, so they end the wait only after a round of steps (or when no step is left)
    const sleepFor = async (ms: number) => { const sp = span('idle', false); const a = now(); try { await Promise.race([sleep(ms), ...(signal ? [rest(ms, signal)] : [])]); } finally { idleMs += now() - a; sp?.end(); } };
    try {
      for (;;) {
        if ((interrupted = stopReason(signal))) break;
        const stopping = o.signal?.aborted;
        let tooBad: string | undefined;
        try { tooBad = (await hands.guiOpen()) ? 'a window is open' : (await hands.cursor()) ? 'the hand holds an item' : undefined; } catch (e) { tooBad = `the body could not be read (${(e as Error).message.slice(0, 80)})`; }
        if (cond.kind !== 'seconds' && !tooBad && !stopping) {
          const sp = span('check', true);
          try {
            const c = await look(cond);
            seen = c.seen; held = c.held;
            sp?.setAttributes({ 'swarm.filler_line': cut(c.seen, 200) });
            if (c.held) break;
            if (c.halted) { halted = c.halted; break; }
            if (c.flying) { deadline = Math.max(deadline, Math.min(t0 + longest * 1000, now() + FLIGHT_HOLD_MS)); limit = Math.round((deadline - t0) / 1000); }
            const leg = c.sight?.leg, told = cond.kind === 'platform' ? answered.get(cond.name) : undefined;
            if (cond.kind === 'platform' && leg && !stopping && !(told?.leg === leg && now() < told.until)) {
              const other = await Promise.resolve(o.jobs?.(true)).catch(() => undefined);
              if (other?.[0]) { const news = shipNews(cond.name, c.sight!); answered.set(cond.name, { leg, until: news.until }); job = other[0]; seen = news.text; break; }
            }
            if (c.blocked && !c.blocked.soft) { blocked = c.blocked; break; } // no power, no recipe: nothing the wait does fixes it: end now, say why
            if (!c.blocked) soft = undefined;
            else if (!soft || soft.why !== c.blocked.why) { soft = c.blocked; softFrom = steps.length; }
            else if (steps.length > softFrom) { blocked = soft; break; } // a round of steps ran and the status is the same
          } catch (e) { seen = `the look failed (${(e as Error).message.slice(0, 80)})`; sp?.setStatus('ERROR', seen); } finally { sp?.end(); }
        }
        if ((interrupted = stopReason(signal))) break;
        if (passive && !stopping) {
          const { offer, open } = await jobFor();
          if (offer) { job = offer; refusals++; refusedAt.set(offer.key, now()); break; }
          if (open.length && !shortened) {
            shortened = true;
            // The newest job sets the length.
            const most = REFUSED_WAIT_SECONDS[Math.min(REFUSED_WAIT_SECONDS.length - 1, ...open.map((k) => cuts.get(k) ?? 0))]!;
            for (const k of open) cuts.set(k, (cuts.get(k) ?? 0) + 1);
            if (limit > most) { limit = most; deadline = t0 + limit * 1000; }
          }
        }
        const leftMs = () => deadline - now();
        if (stopping || leftMs() <= 0) { if (stopping) idleWhy ??= 'the run is stopping'; break; }
        let step: Step | undefined;
        let focus: Focus | undefined;
        try { focus = tooBad ? undefined : await o.focus?.(); } catch (e) { idleWhy ??= `the goals could not be read (${(e instanceof Error ? e.message : String(e)).slice(0, 80)})`; }
        if (tooBad) idleWhy = `the hands stayed still: ${tooBad}`;
        else if (!focus) idleWhy ??= 'nothing useful left to do (no goal in hand)';
        else if (used.steps >= cap.steps || used.ms >= cap.seconds * 1000) idleWhy ??= 'the filler budget for this run is used up';
        else {
          let tick = 0, clock: Clock = { tick: 0, wall: 0 }, ctx: Ctx | undefined;
          try { // the setup reads the game too: a failure here is an idle moment, not an error out of the wait
            tick = await o.tick();
            clock = { tick, wall: 0 };
            invCache = await hands.inventory(false).catch(() => null);
            ctx = { cond, focus, signal: stepSignal, leftMs, tick, clock, me: await hands.position(), notes };
          } catch (e) { idleWhy ??= `the game state could not be read (${(e instanceof Error ? e.message : String(e)).slice(0, 80)})`; }
          if (ctx) for (const f of FILLERS) {
            if ((pausedUntil.get(f.kind) ?? 0) > tick) continue;
            let ready = false;
            try { ready = f.ready(ctx); } catch { ready = false; }
            if (!ready) continue;
            const sp = span(f.kind, true);
            const a = now();
            let r: Awaited<ReturnType<Filler['run']>>;
            try { r = await f.run(ctx); } catch (e) { r = { ok: false, line: `${f.kind} failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}` }; hands.changed('inventory'); hands.changed('at'); }
            const ms = now() - a;
            if (!r) { sp?.setAttributes({ 'swarm.filler': 'probe', 'swarm.visible': false }); sp?.end(); continue; } // nothing was due: a look at memory, not work the player could see
            used.steps++; used.ms += ms;
            if (!r.ok && !signal?.aborted) pausedUntil.set(f.kind, tick + PAUSE_TICKS); // a stopped step did not fail
            step = { kind: f.kind, ok: r.ok, line: r.line, seconds: Math.round(ms / 100) / 10 };
            sp?.setAttributes({ 'swarm.filler_ok': r.ok, 'swarm.filler_line': cut(r.line, 300), ...(f.kind === 'craft' && r.ok ? { 'swarm.craft_recipe': r.line.split(' ')[2] ?? '', 'swarm.craft_count': Number(r.line.split(' ')[1]) || 1 } : {}) });
            sp?.end();
            break;
          }
          if (!step) idleWhy ??= 'nothing useful left to do';        }
        if (!step && soft && !tooBad) { blocked = soft; break; } // no step is left that could fix it
        if (step) { steps.push(step); continue; }
        await sleepFor(Math.max(1, Math.min(IDLE_CHUNK_SECONDS * 1000, leftMs())));
      }
    } finally {
      clearTimeout(timer);
    }
    const waited = Math.round((now() - t0) / 100) / 10;
    const idle = Math.round(idleMs / 100) / 10;
    const ended = held ? 'held' : job ? 'open_work' : blocked || halted ? 'blocked' : 'max';
    const machine = (cond.kind === 'status' || (cond.kind === 'items' && cond.at !== 'inventory')) ? (cond as { at: Machine }).at : undefined;
    const what = cond.kind === 'seconds' ? 'time to pass' : cond.kind === 'research' ? `${cond.tech} to finish` : cond.kind === 'platform' ? `the platform ${cond.name} to stand over ${cond.planet}` : cond.kind === 'status' ? `the ${cond.at.name} at ${at2(cond.at.position)} to be ${cond.status}` : `${cond.count} ${cond.item} in ${cond.at === 'inventory' ? 'your inventory' : `the ${cond.at.name} at ${at2(cond.at.position)}`}`;
    const l1 = interrupted === 'chat' ? `Waited ${waited} s${held ? ` for ${what}: it holds now (${seen})` : ''}: stopped because a chat line is waiting for you.`
      : interrupted ? `Waited ${waited} s: stopped because ${STOP_WORDS[interrupted]}.`
      : job && cond.kind === 'platform' ? `Not waiting: ${seen}. Job: ${job.job}. First step: ${job.step}`
      : job ? `Waited ${waited} s and stopped: do not wait, there is open work you can do. Job: ${job.job}. First step: ${job.step}`
      : cond.kind === 'seconds' ? `Waited ${waited} s (plain time).`
      : held ? `Waited ${waited} s for ${what}: it holds now (${seen}).`
      : halted ? `Waited ${waited} s for ${what}: ended early: ${halted}.`
      : blocked && machine ? `Waited ${waited} s for ${what}: ended early because it cannot happen now: the ${machine.name} at ${at2(machine.position)} ${blocked.why}.`
        : `Waited ${waited} s for ${what}: not yet (${seen ?? 'not looked at'}), the ${limit} s maximum is used up.`;
    const did = steps.map((s) => `${s.line}${s.ok ? '' : ' (failed)'} [${s.seconds} s]`);
    const l2 = `Meanwhile: ${did.length ? did.join('; ') : 'no work'}${idle >= 1 ? `; idle ${idle} s${idleWhy ? ` (${idleWhy})` : ''}` : idleWhy && !did.length ? ` (${idleWhy})` : ''}${notes.length ? `. Note: ${[...new Set(notes)].join(' ')}` : ''}.`;
    return { ended, held: cond.kind === 'seconds' ? null : !!held, ...(blocked && machine ? { blocked: { machine, ...blocked } } : {}), ...(halted ? { halted } : {}), ...(interrupted ? { interrupted } : {}), ...(job ? { job } : {}), waited, idle, ...(seen ? { seen } : {}), steps, notes, ...(idleWhy ? { idleWhy } : {}), lines: [l1, l2] };
  };
  return { wait, watchesJobs: !!o.jobs, acted: () => cuts.clear(), stats: () => ({ steps: used.steps, seconds: Math.round(used.ms / 100) / 10, gathered: used.gathered, crafts: used.crafts, walks: used.walks }) };
}

/** The filler's hands over a real Player with its looks: the same primitives and looks the tools use. Only guarded hands (agent/src/hands-guard.ts) are accepted, so every step is checked one by one. */
export function fillerHandsOf(hIn: GuardedHands, /** The hands to look at platforms with, when hIn hides that. */ eyes: Hands = hIn): FillerHands {
  const h = codedHands(hIn); // what it does to others' builds is recorded as coded
  const p = h as unknown as GuardedHands & RefuelHands;
  const ship = platformLook(() => powerHands(eyes) as unknown as LookHands);
  return {
    guiOpen: async () => (await h.self()).opened !== 'none',
    position: async () => (await h.self()).position,
    carried: async (item) => { const inv = await h.looks.inventory({ refresh: true }); return inv.ok ? count(inv.value, item) : null; },
    cursor: async () => (await h.self()).cursor?.name ?? null,
    walkTo: (pos, reach, ms) => h.walkTo(pos, reach, ms),
    takeFrom: async (e, item) => (offLimits(h, e.position) ? { ok: false as const, reason: 'off limits to you (refused before): skipped' } : h.takeFrom(e, item)),
    round: (r) => refuelRound(p, { reserve: 0, ...r, machines: r.machines.filter((m) => !offLimits(h, m.position)) }),
    changed: (k) => h.looks.changed(k),
    hover: async (m) => { const r = await h.looks.at({ name: m.name, position: m.position }, { refresh: true }); return r.ok ? { ok: true, hovered: r.value } : { ok: false, reason: r.reason }; },
    inventory: async (fresh) => { const r = await h.looks.inventory({ refresh: fresh }); return r.ok ? r.value : null; },
    tech: async (name) => {
      const hud = await h.looks.research({ refresh: true });
      if (hud.ok && hud.value?.name === name) return 'current';
      const screen = await h.looks.technologies({ refresh: true });
      if (!screen.ok) return 'unknown';
      const v = screen.value as { researched?: string[]; current?: { name: string } | null };
      return v.researched?.includes(name) ? 'done' : v.current?.name === name ? 'current' : v.researched ? 'other' : 'unknown';
    },
    platform: ship,
    gather: async (resource, n, maxSeconds) => {
      const r = await gatherClear(h, { resource: resource as 'coal', count: n, maxSeconds });
      return { gathered: r.gathered, ...(r.ok ? {} : { reason: r.reason }) };
    },
    craft: async (recipe, n) => { const r = await h.craft(recipe, n); return r.ok ? { ok: true, queued: r.queued } : { ok: false, reason: r.reason, ...('craftable' in r ? { craftable: Number(r.craftable) } : {}) }; },
    crafting: async () => { const r = await h.looks.crafting({ refresh: true }); return r.ok && (r.value?.length ?? 0) > 0; },
  };
}

