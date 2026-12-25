// Goals: a charter (what a run is for) holds a tree of goals, each with a check that says done or not done.
// Pure: no game access. State checks read only the look Memory (an agent knows a goal is met only by having
// looked); event checks read a list of recorded events passed in; rate checks need a look that does not exist yet.
// An entity check reads the hover looks ("at") of that entity: only fresh looks count, a stale one gives unknown.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRUST, type Memory, type Clock } from '../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../rig/src/senses.ts';
import type { Around } from '../../rig/src/looks.ts';
import { CHEST_TICKS, ownChests, type Chest } from './chests.ts';
import { KEPT_TICKS, machinesElsewhere, madeItem, madeOn, ratesElsewhere, type Planets } from './planets.ts';
import { plan, type Options as CalcOptions, type Plan } from '../../rig/src/calc.ts';
import { loadGameData } from '../../rig/src/gamedata.ts';
import { screensOf } from '../../rig/src/seen.ts';
import { frameFor, FRAMES, onTargetRun, type Frame, type ProductionView, type ProductionSample } from '../../rig/src/production.ts';

export const CHARTERS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'charters');
export const TICKS_PER_HOUR = 60 * 60 * 60;

/** The names of a check's entity: one, or any of a list. */
export const entityNames = (c: { entity: string | string[] }): string[] => (Array.isArray(c.entity) ? c.entity : [c.entity]);

export type StateCheck =
  | { kind: 'state'; is: 'inventory_at_least'; item: string; count: number }
  /** entity may be one name or a list: any of them counts (a chest that is wooden or iron). */
  | { kind: 'state'; is: 'seen_at_least'; entity: string | string[]; count: number }
  | { kind: 'state'; is: 'machine_status'; entity: string; status: string }
  /** At least count looked-at entities whose output lands in one of the named entities (a drill into a furnace or chest); with on, the same entity must also mine that resource. */
  | { kind: 'state'; is: 'output_into'; entity: string; into: string[]; count: number; on?: string }
  /** At least count looked-at entities that mine the named resource (a drill standing on ore). */
  | { kind: 'state'; is: 'on_resource'; entity: string; resource: string; count: number }
  /** At least count looked-at entities that hold fuel, min items or more each (default 1). */
  | { kind: 'state'; is: 'has_fuel'; entity: string; count: number; min?: number }
  /** At least count looked-at entities (chests, machines, turrets) that hold min or more of an item in their contents, fuel or ammunition. */
  | { kind: 'state'; is: 'holds_item'; entity: string | string[]; item: string; min: number; count: number }
  /** At least count looked-at entities with status working. */
  | { kind: 'state'; is: 'working_count'; entity: string; count: number }
  /** At least count machines of the entity (that make item, when given) whose inputs all arrive by themselves, as look_by_hand saw them. */
  | { kind: 'state'; is: 'runs_itself'; entity: string | string[]; count: number; item?: string; /** Labs: judged on these science packs only, whatever else the research needs. */ packs?: string[] }
  /** At least count machines of the entity (that make item, when given) with a module in them, as look_by_hand saw them. */
  | { kind: 'state'; is: 'has_modules'; entity: string | string[]; count: number; item?: string }
  /** At least count chests with a limit set (the red X on their slots). */
  | { kind: 'state'; is: 'limited'; entity: string | string[]; count: number }
  /** At most count drills that mine nothing any more still stand, by at least DRILLS_SEEN drills look_by_hand saw lately. */
  | { kind: 'state'; is: 'dead_at_most'; count: number }
  /** A technology is started (current, queued or finished) or finished. */
  | { kind: 'state'; is: 'research'; tech: string; state: 'started' | 'done' };
export type GameEvent = { tick: number; name: string; data?: Record<string, unknown> };
export type EventCheck = { kind: 'event'; name: string; where?: Record<string, unknown> };
export type RateCheck = { kind: 'rate'; item: string; perMinute: number; windowMinutes: number };
export type Check = StateCheck | EventCheck | RateCheck;

/** What a rate goal requires (machines, raw inputs, power, build order), from the game data dump. */
export function rateRequires(c: RateCheck, opts: CalcOptions = {}): Plan {
  return plan(loadGameData(), { [c.item]: c.perMinute }, opts);
}

/** later: the reason this goal is not reachable with today's hands. It is checked and shown but never handed out, and a run is complete without it. */
export type Goal = { id: string; title: string; kind: 'milestone' | 'task'; check?: Check; deadlineHours?: number; children?: Goal[]; later?: string;
  /** The check must hold at every evaluation for this many game minutes, ended by one fresh look that still shows it holding. */
  sustainMinutes?: number;
  /** With sustainMinutes on a working_count check: a machine that works in bursts (an inserter is working about 1 s in 10). It holds when its run since the last broken look spans the window and at least one look in it read working; idle looks cost nothing. */
  duty?: boolean };
export type Charter = { name: string; version: number; text: string; profile: Record<string, unknown>; goals: Goal[]; /** Player names whose chat may become rules. */ owners?: string[];
  /** Goal hashes (charterSig) this version had before an edit that keeps the meaning of every goal it had: progress saved under them still counts. */ was?: string[];
  /** The charter that follows this one in a play session (--stay): moved to when this one is complete. A chain, never a cycle. */ next?: string;
  /** Playbooks of this stage, loaded in addition to the session's. */ playbooks?: string[];
  /** A base where one of these holds is this far already: play starts in this stage, or moves to it, whatever earlier stages leave open. */ entry?: StateCheck[] };

export type Status = 'done' | 'not_done' | 'unknown' | 'late';
/** look names the look tool that would settle an unknown. untold: fresh looks do not tell it, and more of the same will not (runsItself). */
export type Verdict = { status: Status; reason: string; look?: string; untold?: true; /** Set when the verdict is a teammate's word (beliefs.ts), not this agent's own look. */ source?: 'told'; /** It does not hold only because a look on another planet is over KEPT_TICKS old: once done it stays so (beliefs.ts). */ old?: true };
export type Results = Map<string, Verdict>;
/** since: goal id to the tick from which its check held at every evaluation; the caller keeps it between evaluations (sustainMinutes goals). */
export type EvalInput = { memory: Memory; events: GameEvent[]; tick: number; since?: Map<string, number>; looks?: Map<string, LookSample[]>;
  /** The chests the whole team looked into (chests.ts); without them only this agent's own looks count. */
  chests?: Chest[];
  /** What the team knows is made on the other planets (planets.ts): a goal about making an item is met on any of them. */
  planets?: Planets;
  /** The final check: reckoned fuel counts only with a margin of FINAL_FUEL_MARGIN items, else it asks for a look. */
  final?: boolean };

/** One look at a machine, as a window check remembers it: when the fact was made and what the machine showed. */
export type LookSample = { tick: number; status: string };

const NAME = /^[a-z0-9][a-z0-9-]*$/;
const STATES = ['inventory_at_least', 'seen_at_least', 'machine_status', 'output_into', 'on_resource', 'has_fuel', 'holds_item', 'working_count', 'runs_itself', 'has_modules', 'limited', 'dead_at_most', 'research'];

// ---------- loading ----------

/** Reads charters/NAME.json. Throws a one-line error for a missing file, bad JSON or an invalid tree. */
export function loadCharter(name: string, dir: string = CHARTERS_DIR, chain: string[] = []): Charter {
  if (!NAME.test(name)) throw new Error(`charter "${name}": name must be lowercase letters, digits and dashes`);
  const file = path.join(dir, `${name}.json`);
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { throw new Error(`charter "${name}": no such file ${file}`); }
  const bad = (why: string) => new Error(`charter "${name}": ${why}`);
  let j: any;
  try { j = JSON.parse(text); } catch (e) { throw bad(`not valid JSON (${(e as Error).message.slice(0, 80)})`); }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw bad('the file must hold one JSON object');
  if (j.name !== name) throw bad(`name "${j.name}" does not match the file name`);
  if (!Number.isInteger(j.version) || j.version < 1) throw bad(`version must be a whole number, 1 or more, not ${JSON.stringify(j.version)}`);
  if (typeof j.text !== 'string' || !j.text) throw bad('text is missing');
  if (j.profile !== undefined && (typeof j.profile !== 'object' || j.profile === null || Array.isArray(j.profile))) throw bad('profile must be an object');
  if (j.owners !== undefined && (!Array.isArray(j.owners) || j.owners.some((o: unknown) => typeof o !== 'string' || !o))) throw bad('owners must be a list of player names');
  if (j.was !== undefined && (!Array.isArray(j.was) || j.was.some((s: unknown) => typeof s !== 'string' || !/^[0-9a-f]{16}$/.test(s)))) throw bad('was must be a list of earlier goal hashes (16 hex digits each)');
  if (!Array.isArray(j.goals) || !j.goals.length) throw bad('goals must be a non-empty list');
  if (j.playbooks !== undefined && (!Array.isArray(j.playbooks) || j.playbooks.some((p: unknown) => typeof p !== 'string' || !NAME.test(p)))) throw bad('playbooks must be a list of playbook names');
  if (j.next !== undefined) {
    if (typeof j.next !== 'string' || !NAME.test(j.next)) throw bad('next must be a charter name');
    if (j.next === name || chain.includes(j.next)) throw bad(`next "${j.next}" makes a cycle (${[...chain, name, j.next].join(' -> ')})`);
    try { loadCharter(j.next, dir, [...chain, name]); } catch (e) { throw bad(`next "${j.next}" cannot be loaded: ${(e as Error).message}`); }
  }
  if (j.entry !== undefined) {
    if (!Array.isArray(j.entry) || !j.entry.length) throw bad('entry must be a non-empty list of state checks');
    for (const c of j.entry) { if (c?.kind !== 'state') throw bad('entry must be a non-empty list of state checks'); checkOk(c, 'entry', bad); }
  }
  const ids = new Set<string>();
  const node = (g: any, where: string): void => {
    if (!g || typeof g !== 'object') throw bad(`${where} is not an object`);
    if (typeof g.id !== 'string' || !NAME.test(g.id)) throw bad(`${where}: id must be lowercase letters, digits and dashes`);
    if (ids.has(g.id)) throw bad(`duplicate goal id "${g.id}"`);
    ids.add(g.id);
    if (typeof g.title !== 'string' || !g.title) throw bad(`goal "${g.id}" has no title`);
    if (g.kind !== 'milestone' && g.kind !== 'task') throw bad(`goal "${g.id}": kind must be milestone or task, not ${JSON.stringify(g.kind)}`);
    if (g.deadlineHours !== undefined && !(typeof g.deadlineHours === 'number' && g.deadlineHours > 0)) throw bad(`goal "${g.id}": deadlineHours must be a number above 0`);
    if (g.sustainMinutes !== undefined && !(typeof g.sustainMinutes === 'number' && g.sustainMinutes > 0)) throw bad(`goal "${g.id}": sustainMinutes must be a number above 0`);
    if (g.duty !== undefined && !(g.duty === true && g.sustainMinutes !== undefined && g.check?.kind === 'state' && g.check.is === 'working_count')) throw bad(`goal "${g.id}": duty is true only with sustainMinutes on a working_count check`);
    if (g.later !== undefined && (typeof g.later !== 'string' || !g.later)) throw bad(`goal "${g.id}": later must be the reason, as text`);
    if (g.check !== undefined) checkOk(g.check, g.id, bad);
    const kids = g.children;
    if (kids !== undefined && !Array.isArray(kids)) throw bad(`goal "${g.id}": children must be a list`);
    if (g.check === undefined && !kids?.length) throw bad(`goal "${g.id}" has neither a check nor children`);
    for (const c of kids ?? []) node(c, `child of "${g.id}"`);
  };
  for (const g of j.goals) node(g, 'a top-level goal');
  return { name, version: j.version, text: j.text, profile: j.profile ?? {}, goals: j.goals, ...(j.was ? { was: j.was } : {}), ...(j.owners ? { owners: j.owners } : {}), ...(j.next ? { next: j.next } : {}), ...(j.playbooks ? { playbooks: [...new Set<string>(j.playbooks)] } : {}), ...(j.entry ? { entry: j.entry } : {}) };
}

/** The furthest stage of the chain this base has reached by what the agent saw (Charter.entry); 0 when no entry holds. */
export function stageOfBase(chain: Charter[], memory: Memory, tick: number): number {
  return Math.max(0, chain.findLastIndex((c) => c.entry?.some((e) => runCheck(e, { memory, events: [], tick }).status === 'done')));
}

/** The charters of a chain, first to last: the named one, then its next, and so on. Every one passed loadCharter, so the chain has no unknown name and no cycle. */
export function charterChain(first: Charter, dir: string = CHARTERS_DIR): Charter[] {
  const out = [first];
  for (let c = first; c.next; ) { c = loadCharter(c.next, dir); out.push(c); }
  return out;
}

function checkOk(c: any, id: string, bad: (why: string) => Error): void {
  const pos = (v: unknown, what: string) => { if (typeof v !== 'number' || !(v > 0)) throw bad(`goal "${id}": ${what} must be a number above 0`); };
  const str = (v: unknown, what: string) => { if (typeof v !== 'string' || !v) throw bad(`goal "${id}": ${what} is missing`); };
  const names = (v: unknown) => { if (!(typeof v === 'string' && v) && !(Array.isArray(v) && v.length && v.every((n) => typeof n === 'string' && n))) throw bad(`goal "${id}": entity must be a name or a list of names`); };
  if (!c || typeof c !== 'object') throw bad(`goal "${id}": check must be an object`);
  if (c.kind === 'state') {
    if (!STATES.includes(c.is)) throw bad(`goal "${id}": unknown state word "${c.is}" (known: ${STATES.join(', ')})`);
    if (c.is === 'machine_status') { str(c.entity, 'entity'); str(c.status, 'status'); }
    else if (c.is === 'output_into') {
      str(c.entity, 'entity'); pos(c.count, 'count');
      if (c.on !== undefined) str(c.on, 'on');
      if (!Array.isArray(c.into) || !c.into.length || c.into.some((n: unknown) => typeof n !== 'string' || !n)) throw bad(`goal "${id}": into must be a list of entity names`);
    } else if (c.is === 'on_resource') { str(c.entity, 'entity'); str(c.resource, 'resource'); pos(c.count, 'count'); }
    else if (c.is === 'has_fuel') { str(c.entity, 'entity'); pos(c.count, 'count'); if (c.min !== undefined) pos(c.min, 'min'); }
    else if (c.is === 'holds_item') { names(c.entity); str(c.item, 'item'); pos(c.min, 'min'); pos(c.count, 'count'); }
    else if (c.is === 'working_count') { str(c.entity, 'entity'); pos(c.count, 'count'); }
    else if (c.is === 'dead_at_most') pos(c.count, 'count');
    else if (c.is === 'limited') { names(c.entity); pos(c.count, 'count'); }
    else if (c.is === 'has_modules') { names(c.entity); pos(c.count, 'count'); if (c.item !== undefined) str(c.item, 'item'); }
    else if (c.is === 'runs_itself') { names(c.entity); pos(c.count, 'count'); if (c.item !== undefined) str(c.item, 'item');
      if (c.packs !== undefined && (c.entity !== 'lab' || !Array.isArray(c.packs) || !c.packs.length || c.packs.some((n: unknown) => typeof n !== 'string' || !n))) throw bad(`goal "${id}": packs is a list of science packs, for labs only`); }
    else if (c.is === 'research') {
      str(c.tech, 'tech');
      if (c.state !== 'started' && c.state !== 'done') throw bad(`goal "${id}": research state must be started or done`);
    } else if (c.is === 'seen_at_least') { names(c.entity); pos(c.count, 'count'); }
    else { str(c.is === 'inventory_at_least' ? c.item : c.entity, c.is === 'inventory_at_least' ? 'item' : 'entity'); pos(c.count, 'count'); }
  } else if (c.kind === 'event') {
    str(c.name, 'event name');
    if (c.where !== undefined && (typeof c.where !== 'object' || c.where === null || Array.isArray(c.where))) throw bad(`goal "${id}": where must be an object`);
  } else if (c.kind === 'rate') {
    str(c.item, 'item'); pos(c.perMinute, 'perMinute'); pos(c.windowMinutes, 'windowMinutes');
  } else throw bad(`goal "${id}": unknown check kind "${c.kind}" (known: state, event, rate)`);
}

// ---------- evaluating ----------

/**
 * How a check kind is kept. latched: the first read that shows it done counts for the run (a placed entity, ore under a drill, a plate count
 * that later work spends, an event). final: true now, so the driver reads it again with fresh looks before it calls the charter complete
 * (fuel, working, where the output goes, what a chest holds, drills on empty ore: more run dry; research queued: a queue entry can be removed). Sustained goals are final too.
 */
export function latchOf(c: Check): 'latched' | 'final' {
  if (c.kind === 'rate') return 'final'; // a line can stop: a rate that was met once is not met later
  if (c.kind !== 'state') return 'latched';
  if (['has_fuel', 'holds_item', 'working_count', 'output_into', 'machine_status', 'runs_itself', 'dead_at_most'].includes(c.is)) return 'final';
  return 'latched';
}

/** latchOf for a goal: a sustained goal that held its window once is an achievement ("the base ran for two minutes"), kept like a latched one. */
export function goalLatch(g: Goal): 'latched' | 'final' {
  if (!g.check) return 'latched';
  return g.sustainMinutes !== undefined ? 'latched' : latchOf(g.check);
}

/**
 * Whether a final goal drains by normal play: fuel in a machine, a chest's or machine's contents, machines working, a machine status, a rate.
 * Such a goal that held earlier in a stage and does not hold now is left to upkeep when the team moves to the next stage. A structural
 * final goal (output_into: where a machine drops) stays true until someone changes it, so it must hold at the stage end.
 */
export function drains(g: Goal): boolean {
  const c = g.check;
  if (!c || goalLatch(g) !== 'final') return false;
  if (c.kind === 'rate') return true;
  return c.kind === 'state' && ['has_fuel', 'holds_item', 'working_count', 'machine_status'].includes(c.is);
}

/** Every node's verdict, by id. A parent with its own check uses it; without one it rolls up its children. */
export function evaluate(charter: Charter, input: EvalInput): Results {
  const out: Results = new Map();
  const visit = (g: Goal): Verdict => {
    const kids = (g.children ?? []).map(visit);
    let v = g.check ? anyPlanet(g, runCheck(g.check, input), input) : rollUp(g, kids, input.tick);
    if (g.check?.kind === 'rate' && g.sustainMinutes !== undefined) v = rateSustained(g, g.check, input.memory, { tick: input.tick, wall: 0 }, input.chests);
    else if (g.check?.kind === 'state' && g.check.is === 'working_count' && g.sustainMinutes !== undefined) v = windowed(g, g.check, input);
    else if (g.check && g.sustainMinutes !== undefined) v = sustained(g, v, input);
    if (g.check) v = dated(g, v, input.tick);
    out.set(g.id, v);
    return v;
  };
  for (const g of charter.goals) visit(g);
  return out;
}

/** The verdict of a goal about making an item (madeItem) with what the team knows of the other planets: a rate counts what all of them make together, machines count where they stand together. */
function anyPlanet(g: Goal, here: Verdict, { memory, tick, planets }: EvalInput): Verdict {
  const item = madeItem(g), c = g.check, now = { tick, wall: 0 };
  if (!planets || !item || here.status === 'done') return here;
  if (c?.kind === 'rate') {
    const frame = frameFor(c.windowMinutes), all = frame ? ratesElsewhere(planets, memory.surface, item, frame, tick).filter((r) => r.n > 0) : [];
    if (!frame || !all.length) return here;
    const f = memory.recall<ProductionView>(`production_${frame}`, 'me', now), own = f && !f.stale ? f.value.rows.find((r) => r.item === item)?.produced ?? 0 : undefined;
    const sum = all.reduce((n, r) => n + (r.age <= KEPT_TICKS ? r.n : 0), own ?? 0);
    const parts = [own === undefined ? `${memory.surface} not looked at lately` : `${own} on ${memory.surface}`, ...all.map((r) => `${r.n} on ${r.surface} ${Math.round(r.age / 3600)} min ago${r.age > KEPT_TICKS ? ', too old to count' : ''}`)];
    const reason = `${Math.round(sum * 100) / 100} of ${c.perMinute} ${item} per minute over ${FRAMES[frame].minutes} minutes on all planets (${parts.join('; ')})`;
    if (sum >= c.perMinute) return { status: 'done', reason };
    const last = all.reduce((n, r) => n + r.n, f?.value.rows.find((r) => r.item === item)?.produced ?? 0);
    return { ...here, reason, ...(last >= c.perMinute && madeOn(planets, memory.surface, item) ? { old: true as const } : {}) };
  }
  if (c?.kind !== 'state' || (c.is !== 'runs_itself' && c.is !== 'has_modules')) return here;
  const all = machinesElsewhere(planets, memory.surface, item, tick).map((o) => ({ on: o.surface, v: c.is === 'runs_itself' ? runsItself(o.memory, now, c, KEPT_TICKS) : runCheck(c, { memory: o.memory, events: [], tick }) }));
  const met = all.find((o) => o.v.status === 'done');
  if (met) return { status: 'done', reason: `on ${met.on}: ${met.v.reason}` };
  const old = c.is === 'runs_itself' && !!madeOn(planets, memory.surface, item) && machinesElsewhere(planets, memory.surface, item, tick).some((o) => runsItself(o.memory, now, c, Infinity).status === 'done');
  return all.length ? { ...here, reason: `${here.reason}; ${all.map((o) => `on ${o.on}: ${o.v.reason}`).join('; ')}`, ...(old ? { old: true as const } : {}) } : here;
}

/**
 * A sustained goal: the plain check must be done at every evaluation from the first done one until now, for
 * sustainMinutes of game time. A not-done sample starts the count again; an unknown one (stale looks) neither
 * counts nor resets. It is done only when the newest sample is done and the window has passed.
 */
function sustained(g: Goal, v: Verdict, input: EvalInput): Verdict {
  const since = input.since ?? new Map<string, number>();
  const need = g.sustainMinutes! * 3600;
  if (v.status === 'not_done') { since.delete(g.id); return { ...v, reason: `${v.reason}; the ${g.sustainMinutes} minute count restarts` }; }
  if (v.status !== 'done') return v;
  if (!since.has(g.id)) since.set(g.id, input.tick);
  const held = input.tick - since.get(g.id)!;
  if (held >= need) return { status: 'done', reason: `${v.reason}, held ${Math.floor(held / 3600)} game minutes` };
  const left = Math.ceil((need - held) / 3600 * 10) / 10;
  return { status: 'not_done', reason: `${v.reason}, held ${(held / 3600).toFixed(1)} of ${g.sustainMinutes} game minutes: wait about ${left} more, then look again`, look: v.look };
}

/** Seen in these states, a machine has stopped for a reason of its own, not between two deliveries. */
const FAILED = new Set(['no_fuel', 'full_output', 'waiting_for_space_in_destination', 'no_power']);
/** Share of looks that must show working: two thirds. */
const WORKING_SHARE = 2 / 3;
const KEEP_LOOKS = 60;
/** A duty machine (see Goal.duty) is broken in these states; every other state, idle ones included, is between two bursts. */
const BROKEN = new Set(['no_power', 'no_fuel', 'not_connected']);

/**
 * A sustained working check judges the window, not each sample. Every look at a machine of the entity (a fact in Memory, counted once by
 * its tick) is a sample. A machine's run is its samples since its last failure: any no_fuel, full_output or blocked output, or two idle
 * samples in a row (idle: not working, e.g. no_ingredients between two ore arrivals), ends the run and drops it. A machine holds when its
 * run spans sustainMinutes of game time, its newest sample is fresh, and at least two thirds of its samples show working. The goal is done
 * when c.count machines hold. One idle sample between deliveries therefore costs nothing.
 */
function windowed(g: Goal, c: { entity: string; count: number }, input: EvalInput): Verdict {
  if (zeroTarget(g.check!)) return zeroVerdict(g.check!);
  const { memory, tick } = input;
  const store = input.looks ?? new Map<string, LookSample[]>();
  const now = { tick, wall: 0 };
  const need = g.sustainMinutes! * 3600;
  let seen = 0, holds = 0, waiting = 0, stale = 0, stopped = 0, mostSpan = 0;
  for (const key of memory.keys('at')) {
    const f = memory.recall<Hovered>('at', key, now);
    if (!f || f.value.name !== c.entity) continue;
    seen++;
    const id = `${g.id}|${key}`;
    const list = store.get(id) ?? [];
    if (!list.some((s) => s.tick === f.tick)) { list.push({ tick: f.tick, status: f.value.status ?? 'unknown' }); list.sort((a, b) => a.tick - b.tick); }
    if (list.length > KEEP_LOOKS) list.splice(0, list.length - KEEP_LOOKS);
    store.set(id, list);
    let run: LookSample[] = [];
    for (const s of list) {
      const idle = s.status !== 'working';
      if (g.duty) { if (BROKEN.has(s.status)) run = []; else run.push(s); continue; }
      if (FAILED.has(s.status) || (idle && run.length && run[run.length - 1].status !== 'working')) run = [];
      else run.push(s);
    }
    if (!run.length) { stopped++; continue; }
    if (f.stale) { stale++; continue; }
    const span = run[run.length - 1].tick - run[0].tick;
    const working = run.filter((s) => s.status === 'working').length;
    if (g.duty ? working < 1 : working < run.length * WORKING_SHARE) { waiting++; continue; }
    mostSpan = Math.max(mostSpan, span);
    if (span >= need) holds++; else waiting++;
  }
  const text = `${holds} of ${c.count} ${c.entity} working through the ${g.sustainMinutes} game minute window`;
  if (holds >= c.count) return { status: 'done', reason: text };
  if (!seen) return { status: 'unknown', reason: `no ${c.entity} looked at`, look: 'look_at' };
  if (holds + stale >= c.count) return { status: 'unknown', reason: `${text}; ${stale} look${stale === 1 ? '' : 's'} stale`, look: 'look_at' };
  if (holds + waiting >= c.count) {
    const left = Math.max(0, Math.ceil((need - mostSpan) / 360) / 10);
    return { status: 'not_done', reason: `${text}; the looks cover ${(mostSpan / 3600).toFixed(1)} minutes: look at each one again in about ${left} minutes`, look: 'look_at' };
  }
  return { status: 'not_done', reason: `${text}; ${stopped} stopped (no fuel, output full, or idle in two looks in a row: the window starts again), ${stale} with a stale look, ${seen} looked at` };
}

/** A goal that is not done at its deadline is late. */
function dated(g: Goal, v: Verdict, tick: number): Verdict {
  if (g.deadlineHours === undefined || v.status === 'done' || tick < g.deadlineHours * TICKS_PER_HOUR) return v;
  return { status: 'late', reason: `not done after ${g.deadlineHours} game hours (${v.reason})`, ...(v.look ? { look: v.look } : {}) };
}

/** The verdict of a goal without a check of its own, from the verdicts of its parts. */
export function rollUp(g: Goal, kids: Verdict[], tick: number): Verdict { return dated(g, parts(kids), tick); }
function parts(kids: Verdict[]): Verdict {
  const n = kids.length;
  const count = (s: Status) => kids.filter((k) => k.status === s).length;
  if (count('done') === n) return { status: 'done', reason: `all ${n} done` };
  const rest = `${count('done')} of ${n} done`;
  for (const [s, why] of [['late', 'late'], ['not_done', 'not done'], ['unknown', 'unknown']] as const) {
    if (count(s)) return { status: s === 'late' ? 'late' : s, reason: `${rest}, ${count(s)} ${why}` };
  }
  return { status: 'unknown', reason: rest };
}

/** The leaf goals of a part. */
export const tasksOf = (g: Goal): Goal[] => (g.children?.length ? g.children.flatMap(tasksOf) : [g]);
/** The leaf goals of a part that are unknown in these verdicts (the part is not done while there is one). */
export const unknownIn = (g: Goal, results: Results): Goal[] => tasksOf(g).filter((t) => !t.later && results.get(t.id)?.status === 'unknown');
/** The leaf goals of a part whose last look says they do not hold (an old look is unknown, not broken). */
export const brokenIn = (g: Goal, results: Results): Goal[] => tasksOf(g).filter((t) => !t.later && ['not_done', 'late'].includes(results.get(t.id)?.status ?? ''));

/** The first leaf, depth first, that is not done: what an operator would be handed. */
export function next(charter: Charter, results: Results): Goal | undefined {
  const find = (gs: Goal[]): Goal | undefined => {
    for (const g of gs) {
      if (g.later) continue;
      if (g.children?.length && !g.check) { const f = find(g.children); if (f) return f; continue; }
      if (results.get(g.id)?.status !== 'done') return g;
    }
    return undefined;
  };
  return find(charter.goals);
}

/** A state check whose target count is 0 is met by nothing at all: it proves nothing. */
const zeroTarget = (c: Check): boolean => c.kind === 'state' && 'count' in c && !(c.count > 0);
const zeroVerdict = (c: Check): Verdict => ({ status: 'unknown', reason: `the target count is ${(c as { count: number }).count}, which proves nothing (a count of 0 is met by looking at no machine)`, look: 'look_at' });

function runCheck(c: Check, { memory, events, tick, final, chests }: EvalInput): Verdict {
  const now = { tick, wall: 0 };
  switch (c.kind) {
    case 'rate':
      return rateCheck(memory, now, c, false, chests);
    case 'event': {
      const hit = events.find((e) => e.name === c.name && Object.entries(c.where ?? {}).every(([k, v]) => e.data?.[k] === v));
      return hit ? { status: 'done', reason: `${c.name} happened at tick ${hit.tick}` } : { status: 'not_done', reason: `no ${c.name} recorded yet` };
    }
    case 'state':
      break;
  }
  const unknown = (reason: string, look: string): Verdict => ({ status: 'unknown', reason, look });
  if (zeroTarget(c)) return zeroVerdict(c);
  if (c.is === 'inventory_at_least') {
    const f = memory.recall<{ name: string; count: number }[]>('inventory', 'me', now);
    if (!f) return unknown('inventory never looked at', 'look_inventory');
    if (f.stale) return unknown(`inventory look is ${f.ageTicks} ticks old`, 'look_inventory');
    const have = f.value.filter((i) => i.name === c.item).reduce((s, i) => s + i.count, 0);
    return have >= c.count ? { status: 'done', reason: `${have} ${c.item} in the inventory` } : { status: 'not_done', reason: `${have} of ${c.count} ${c.item} in the inventory` };
  }
  if (c.is === 'output_into') return entityCount(memory, now, c, (h) => !!h.drop_target && c.into.includes(h.drop_target.name) && (!c.on || h.mining_target?.name === c.on), `${c.on ? `on ${c.on} with its ` : ''}output into a ${c.into.join(' or ')}`, 'static');
  if (c.is === 'on_resource') return entityCount(memory, now, c, (h) => h.mining_target?.name === c.resource, `standing on ${c.resource}`, 'static');
  if (c.is === 'has_fuel') { const min = c.min ?? 1; return entityCount(memory, now, c, (h) => fuelCount(h) >= min, min > 1 ? `with ${min} or more fuel` : 'with fuel', 'fuel', { min, final }); }
  if (c.is === 'holds_item') {
    const v = entityCount(memory, now, c, (h) => [...(h.contents ?? []), ...(h.fuel ?? []), ...(h.ammo ?? [])].filter((i) => i.name === c.item).reduce((s, i) => s + i.count, 0) >= c.min, `holding ${c.min} or more ${c.item}`, 'status');
    const idle = v.status === 'done' || !entityNames(c).every((n) => /chest$/.test(n)) ? undefined : stockLasts(memory, now, c.item, 0, c.min * c.count, chests);
    return idle ? { status: 'done', reason: `${idle}; ${v.reason}` } : v;
  }
  if (c.is === 'working_count') return entityCount(memory, now, c, (h) => h.status === 'working', 'working', 'status');
  if (c.is === 'runs_itself') return runsItself(memory, now, c);
  if (c.is === 'limited') { // a limit stays until somebody takes it away: the newest look at each chest counts, however old, also one a tool marked stale
    const of = memory.keys('at').flatMap((k) => { const f = memory.recall<Hovered>('at', k, now); return f && entityNames(c).includes(f.value.name) && !seenGone(memory, now, f.value.name, f.value.position, f.tick) ? [f.value] : []; });
    const have = of.filter((h) => h.limit !== undefined).length;
    if (!of.length) return unknown('no chest looked at', 'look_at');
    return { status: have >= c.count ? 'done' : 'not_done', reason: `${have} of ${c.count} chests with a limit (${of.length} looked at)`, look: 'look_at' };
  }
  if (c.is === 'has_modules' || c.is === 'dead_at_most') {
    // Modules do not change by themselves and ore does not come back: a look of any age counts until a later one shows the machine gone. That a drill still has ore is good for DRILLS_TICKS.
    const seen = memory.keys('byhand').flatMap((k) => { const f = memory.recall<ByHand & { modules?: number }>('byhand', k, now); return f && !seenGone(memory, now, f.value.name, f.value.position, f.tick) ? [{ ...f.value, ageTicks: f.ageTicks }] : []; });
    if (c.is === 'has_modules') {
      const of = seen.filter((m) => entityNames(c).includes(m.name) && (c.item === undefined || m.makes.includes(c.item))), have = of.filter((m) => m.modules).length;
      const what = `${entityNames(c).join(' or ')}${c.item ? ` making ${c.item}` : ''}`;
      if (!of.length) return unknown(`no ${what} seen by look_by_hand`, 'look_by_hand');
      return { status: have >= c.count ? 'done' : 'not_done', reason: `${have} of ${c.count} ${what} with modules`, look: 'look_by_hand' };
    }
    const all = seen.filter((m) => m.name in game().drills), drills = all.filter((m) => m.ageTicks <= DRILLS_TICKS), dead = all.filter((m) => m.output?.startsWith('mines nothing'));
    // Too many dead ones are too many, however few were seen; "few are dead" needs a look at most of the base.
    if (dead.length <= c.count && drills.length < DRILLS_SEEN) return unknown(`${drills.length} drills seen by look_by_hand in the last ${DRILLS_TICKS / 3600} minutes, ${dead.length} known without ore: at least ${DRILLS_SEEN} must be seen`, 'look_by_hand, several looks of radius 60 side by side');
    return { status: dead.length <= c.count ? 'done' : 'not_done', look: 'look_by_hand',
      reason: `${dead.length} drills without ore stand, ${c.count} at most${dead.length > c.count ? `: ${dead.slice(0, 3).map((m) => `${m.name} at ${m.position.x}, ${m.position.y}`).join('; ')}` : ''}` };
  }
  if (c.is === 'research') return researchCheck(memory, now, c);
  // The other two read what was seen on screen or hovered; the freshest looks that are still fresh count.
  // Existence: what the agent placed or hovered is there until a later look around shows its spot empty (or a tool took it); what it only saw in a look around is there for 10 game minutes.
  if (c.is === 'seen_at_least') {
    const names = entityNames(c);
    const things = existingThings(memory, now, names);
    let loose = 0, anyAround = false, recent = false;
    for (const key of memory.keys('around')) {
      const f = memory.recall<Around>('around', key, now);
      if (!f) continue;
      anyAround = true;
      if (f.ageTicks > TRUST.aroundSeen) continue;
      recent = true;
      loose = Math.max(loose, f.value.entities.filter((e) => names.includes(e.name) && !e.position).length);
    }
    const best = Math.max(things.length, loose);
    const what = names.join(' or ');
    if (best >= c.count) return { status: 'done', reason: `${best} ${what} seen` };
    if (!recent) return unknown(anyAround ? 'the looks around are older than 10 minutes' : 'never looked around', 'look_around');
    return { status: 'not_done', reason: `${best} of ${c.count} ${what} seen` };
  }
  let named = 0, fresh = 0;
  let last: string | undefined;
  for (const key of memory.keys('at')) {
    const f = memory.recall<{ name: string; status?: string }>('at', key, now);
    if (!f || f.value.name !== c.entity) continue;
    named++;
    if (f.stale) continue;
    fresh++;
    last = f.value.status;
    if (last === c.status) return { status: 'done', reason: `a ${c.entity} was ${c.status}` };
  }
  if (!fresh) return unknown(named ? `the last look at a ${c.entity} is stale` : `no ${c.entity} looked at`, 'look_at');
  return { status: 'not_done', reason: `${c.entity} seen ${last ?? 'with no status'}, not ${c.status}` };
}

/** dead_at_most is done only by this many drills seen in the last DRILLS_TICKS (30 minutes). Dead ones count at any age until a look shows them gone. */
export const DRILLS_SEEN = 60;
export const DRILLS_TICKS = 30 * 3600;

/** A look_by_hand fact is good for this many ticks (2 minutes), and no longer once a tool changed the world. */
export const BY_HAND_TICKS = 7200;

/** A line of look_by_hand about an input that may come from where the look did not reach: that is not fed by hand. */
const UNTOLD = /^[^:]+: unknown,/;
/** Of these the ones a larger radius can tell: a belt or an inserter takes from beyond the edge of the look. */
const FROM_OUTSIDE = /outside the area looked at/;

/** Machines of the entity whose inputs all arrive by themselves, from the facts look_by_hand remembered. */
function runsItself(memory: Memory, now: Clock, c: { entity: string | string[]; count: number; item?: string; packs?: string[] }, /** How old a look may be. */ good = BY_HAND_TICKS): Verdict {
  // A goal that names packs ignores what a lab lacks of other packs. "science packs" is the line when no research names any.
  const counts = (line: string) => !c.packs || [...c.packs, 'science packs'].some((p) => line.startsWith(`${p}:`));
  let total = 0, fresh = 0, ok = 0, untold = 0;
  let missing: string | undefined, outside = false, other: string | undefined;
  for (const key of memory.keys('byhand')) {
    const f = memory.recall<{ name: string; makes: string[]; missing: string[] }>('byhand', key, now);
    if (!f || !entityNames(c).includes(f.value.name) || (c.item !== undefined && !f.value.makes.includes(c.item))) continue;
    total++;
    if (f.invalid || f.ageTicks > good) continue;
    fresh++;
    const lacks = f.value.missing.filter(counts), known = lacks.find((l) => !UNTOLD.test(l));
    if (known) { missing ??= `one still has ${known}`; continue; }
    if (!lacks.length) { ok++; continue; }
    untold++;
    outside ||= lacks.some((l) => FROM_OUTSIDE.test(l));
    other ??= lacks.find((l) => !FROM_OUTSIDE.test(l))?.replace(': unknown,', ':');
  }
  const names = entityNames(c).join(' or '), what = c.item ? `${names} making ${c.item}` : names;
  const text = `${ok} of ${c.count} ${what} run by themselves`;
  if (ok >= c.count) return { status: 'done', reason: text };
  if (!total) return { status: 'unknown', reason: `no ${what} seen by look_by_hand`, look: 'look_by_hand' };
  if (!fresh || ok + total - fresh >= c.count) return { status: 'unknown', reason: `${text}; the look is old or something was changed since`, look: 'look_by_hand' };
  if (ok + total - fresh + untold >= c.count) {
    const why = [...(outside ? ['a supply comes from outside the area looked at'] : []), ...(other ? [other] : [])].join('; ');
    return { status: 'unknown', reason: `${text}; of ${untold} it cannot be told: ${why}`, look: outside ? 'look_by_hand with a larger radius' : 'look_by_hand', untold: true };
  }
  return { status: 'not_done', reason: missing ? `${text}; ${missing}` : text, look: 'look_by_hand' };
}

/** Seconds since the newest look a state check reads (the fact's age), or undefined when it reads none. For a verdict that is unknown: how old the look is. */
export function lookAgeSeconds(memory: Memory, now: Clock, c: Check): number | undefined {
  const ages: number[] = [];
  if (c.kind === 'state' && (c.is === 'runs_itself' || c.is === 'has_modules' || c.is === 'dead_at_most')) {
    for (const key of memory.keys('byhand')) {
      const f = memory.recall<{ name: string }>('byhand', key, now);
      if (f && (c.is === 'dead_at_most' ? f.value.name in game().drills : entityNames(c).includes(f.value.name))) ages.push(f.ageTicks);
    }
  } else if (c.kind === 'state' && 'entity' in c) {
    for (const key of memory.keys('at')) {
      const f = memory.recall<Hovered>('at', key, now);
      if (f && entityNames(c).includes(f.value.name)) ages.push(f.ageTicks);
    }
  } else if (c.kind === 'state' && c.is === 'inventory_at_least') {
    const f = memory.recall('inventory', 'me', now);
    if (f) ages.push(f.ageTicks);
  } else if (c.kind === 'rate') {
    const frame = frameFor(c.windowMinutes);
    const f = frame ? memory.recall(`production_${frame}`, 'me', now) : undefined;
    if (f) ages.push(f.ageTicks);
  }
  return ages.length ? Math.round(Math.min(...ages) / 60) : undefined;
}

/** The rate checks of a charter, for gap_report without arguments. */
export function rateChecks(charter: Charter): RateCheck[] {
  const out: RateCheck[] = [];
  const visit = (g: Goal) => { if (g.check?.kind === 'rate') out.push(g.check); (g.children ?? []).forEach(visit); };
  charter.goals.forEach(visit);
  return out;
}

/** The time frames the rate goals of a charter need: what a final evaluation looks at before it answers. */
export function rateFrames(charter: Charter): Frame[] {
  const out = new Set<Frame>();
  const visit = (g: Goal) => { if (g.check?.kind === 'rate') { const f = frameFor(g.check.windowMinutes); if (f) out.add(f); } (g.children ?? []).forEach(visit); };
  charter.goals.forEach(visit);
  return [...out];
}

/** A look at a machine this old still says whether what it makes is wanted (10 minutes). */
export const WANTED_TICKS = 10 * 3600;
/** The machine waits for somebody to take what it made. */
const FULL = new Set(['full_output', 'waiting_for_space_in_destination']);
type ByHand = { name: string; position: Pos; makes: string[]; status?: string; output?: string };
/** A machine by its newest look. taken: look_by_hand saw something take its output away. */
type SeenMachine = { name: string; makes: string[]; recipe?: string; status?: string; tick: number; taken: boolean; holds: string[] };

/** The drills, crafting machines, labs and boilers this agent looked at, one by one or with look_by_hand, in the last WANTED_TICKS. */
function machinesSeen(memory: Memory, now: Clock): SeenMachine[] {
  const d = game(), at = (h: { name: string; position: Pos }) => `${h.name}@${h.position.x},${h.position.y}`;
  const known = (name: string) => name in d.drills || name in d.machines || name in d.labs || name === d.power.boiler.name;
  const out = new Map<string, SeenMachine>();
  for (const key of memory.keys('byhand')) {
    const f = memory.recall<ByHand>('byhand', key, now);
    if (f && known(f.value.name)) out.set(at(f.value), { name: f.value.name, makes: f.value.makes, status: f.value.status, tick: f.tick, taken: !f.value.output, holds: [] });
  }
  for (const key of memory.keys('at')) {
    const f = memory.recall<Hovered>('at', key, now), h = f?.value;
    if (!f || !h?.position || !known(h.name)) continue;
    const old = out.get(at(h));
    if (old && f.tick < old.tick) continue;
    const makes = h.mining_target ? d.resources[h.mining_target.name]?.results.map((r) => r.name) ?? [h.mining_target.name] : h.recipe ? d.recipes[h.recipe]?.results.map((r) => r.name) ?? [h.recipe] : old?.makes ?? [];
    out.set(at(h), { name: h.name, makes, ...(h.recipe ? { recipe: h.recipe } : {}), status: h.status, tick: f.tick, taken: old?.taken ?? false, holds: (h.contents ?? []).map((c) => c.name) });
  }
  return [...out.values()].filter((m) => now.tick - m.tick <= WANTED_TICKS);
}

/** The recipes a machine may be running: the one its panel shows, else those that make what it makes; for a furnace that never smelted, all it could. */
function recipesOf(m: SeenMachine): ReturnType<typeof game>['recipes'][string][] {
  const d = game(), shown = m.recipe ? d.recipes[m.recipe] : undefined, can = d.machines[m.name]?.categories ?? [];
  if (shown) return [shown];
  if (!m.makes.length && !can.includes('smelting')) return [];
  const key = `${m.name} ${m.makes.join()}`; // asked for every machine and every rate goal
  let of = making.get(key);
  if (!of) making.set(key, (of = Object.values(d.recipes).filter((r) => r.categories.some((c) => can.includes(c)) && (!m.makes.length || r.results.some((x) => m.makes.includes(x.name))))));
  return of;
}
const making = new Map<string, ReturnType<typeof recipesOf>>();

/** How many of the item a machine makes in a minute at full speed, modules and mining bonuses left out. */
function makesPerMinute(m: SeenMachine, item: string): number {
  const d = game(), of = (list: { name: string; amount: number }[]) => list.find((x) => x.name === item)?.amount ?? 0, drill = d.drills[m.name];
  if (drill) return Math.max(0, ...Object.values(d.resources).filter((r) => drill.categories.includes(r.category)).map((r) => 60 * drill.speed / r.time * of(r.results)));
  return Math.max(0, ...recipesOf(m).map((r) => 60 * (d.machines[m.name]?.speed ?? 0) / r.time * of(r.results)));
}

/** The machine waits for something to go in. */
const HUNGRY = new Set(['no_ingredients', 'item_ingredient_shortage', 'missing_science_packs']);
/** What uses the item, by what was seen. supplied: there is some, and each works, stands on full output itself, or shows the item inside. starved: one waits for goods or fuel without the item inside. */
function usersOf(seen: SeenMachine[], item: string): { supplied: boolean; starved: boolean } {
  const d = game(), burnt = d.fuels[item]?.category;
  const burns = (m: SeenMachine) => { const x = d.drills[m.name] ?? d.machines[m.name] ?? (m.name === d.power.boiler.name ? d.power.boiler : undefined); return !!burnt && !!x?.fuelCategories.includes(burnt); };
  const uses = (m: SeenMachine) => d.labs[m.name]?.inputs.includes(item) || (recipesOf(m).some((r) => r.ingredients.some((i) => i.name === item))
    && (m.makes.length > 0 || !makesPerMinute(m, item))); // a furnace that never smelted may be meant to make plates, not to use them
  const goesIn = seen.filter(uses), fired = seen.filter((m) => !goesIn.includes(m) && burns(m));
  return {
    supplied: goesIn.length + fired.length > 0 && goesIn.every((m) => m.status === 'working' || FULL.has(m.status ?? '') || m.holds.includes(item)) && fired.every((m) => !!m.status && m.status !== 'no_fuel'),
    starved: goesIn.some((m) => HUNGRY.has(m.status ?? '') && !m.holds.includes(item)) || fired.some((m) => m.status === 'no_fuel'),
  };
}

/**
 * Why nobody needs more of a rate goal's item, by what the agent saw. Either the team's chests hold enough of it (stockLasts). Or more than half of all machines that make it stand on full output, and those that ever made it could make
 * the rate. Full counts only when look_by_hand saw something take the output away: one without an inserter is full because the line is not
 * finished; a furnace that never smelted counts as not full. No machine that uses the item may be seen waiting for it; for a rate that must
 * hold (sustained), and for drills (they drop onto a belt that may end nowhere), such machines must be seen supplied.
 */
function notNeeded(memory: Memory, now: Clock, c: RateCheck, sustained: boolean, chests?: Chest[]): string | undefined {
  const seen = machinesSeen(memory, now), ran = seen.filter((m) => m.makes.includes(c.item));
  const makers = [...ran, ...seen.filter((m) => !m.makes.length && recipesOf(m).some((r) => r.results.some((x) => x.name === c.item)))];
  const users = usersOf(seen, c.item);
  const full = ran.filter((m) => m.taken && FULL.has(m.status ?? '')), could = ran.reduce((n, m) => n + makesPerMinute(m, c.item), 0);
  if (full.length * 2 > makers.length && could >= c.perMinute && (users.supplied || (!users.starved && !sustained && !full.every((m) => m.name in game().drills)))) {
    return `not needed: ${full.length} of ${makers.length} ${makers.every((m) => /furnace$/.test(m.name)) ? 'furnace' : 'machine'}${makers.length === 1 ? '' : 's'} on full output`;
  }
  return stockLasts(memory, now, c.item, c.perMinute, 0, chests);
}

/** A stock that lasts longer than this many minutes ends a rate or stock goal. */
export const STOCK_MINUTES = 30;
/**
 * Why the chests hold enough of an item: more than STOCK_MINUTES of its use, and least at least. Its use is what the goal makes a minute, or
 * what the newest production looks showed used, when that is more; of a stock goal only the latter is known, and without it nothing is said. From each chest goes what was
 * used since it was seen. A chest that feeds a machine or turret is no stock, unless it holds science packs: those are there for the labs.
 * Looks older than CHEST_TICKS do not count, nor do own looks a tool marked stale (without the team's list).
 */
function stockLasts(memory: Memory, now: Clock, item: string, perMinute: number, least: number, chests: Chest[] = ownChests(memory)): string | undefined {
  const used = (['10m', '1h'] as const).map((f) => memory.recall<ProductionView>(`production_${f}`, 'me', now)).filter((f) => f && !f.stale).map((f) => f!.value.rows.find((r) => r.item === item)?.consumed ?? 0);
  const use = Math.max(perMinute, ...used);
  const of = chests.filter((x) => now.tick - x.tick <= CHEST_TICKS && (!x.feeds || item.endsWith('-science-pack'))).map((x) => ({ n: x.items[item] ?? 0, minutes: Math.max(0, now.tick - x.tick) / 3600 }));
  const seen = of.reduce((n, x) => n + x.n, 0), stock = Math.floor(of.reduce((n, x) => n + Math.max(0, x.n - use * x.minutes), 0));
  return use > 0 && stock >= least && stock > STOCK_MINUTES * use ? `not needed: ${seen} ${item} in the team's chests${stock < seen ? ` when looked at, about ${stock} now` : ''}, more than ${STOCK_MINUTES} minutes of its use` : undefined;
}

/**
 * A rate goal reads the production window look of the frame that covers its window (1, 10 or 60 minutes, rounded up), made
 * items per minute, not net of use. Never looked or stale gives unknown naming look_production and the frame. For a rate that
 * must hold for a while, give the goal sustainMinutes: the same check is then evaluated at every evaluation and counted.
 * Below the rate, or without a look, it is done all the same while nobody needs more (notNeeded).
 */
function rateCheck(memory: Memory, now: Clock, c: RateCheck, sustained = false, chests?: Chest[]): Verdict {
  const v = rateSeen(memory, now, c), idle = v.status === 'done' ? undefined : notNeeded(memory, now, c, sustained, chests);
  return idle ? { status: 'done', reason: v.status === 'not_done' ? `${idle}; ${v.reason}` : idle } : v;
}

function rateSeen(memory: Memory, now: Clock, c: RateCheck): Verdict {
  const frame = frameFor(c.windowMinutes);
  if (!frame) return { status: 'unknown', reason: `the production window shows at most 60 minutes, not ${c.windowMinutes}` };
  const look = `look_production ${frame}`;
  const f = memory.recall<ProductionView>(`production_${frame}`, 'me', now);
  if (!f) return { status: 'unknown', reason: `production never looked at (frame ${frame})`, look };
  if (f.stale) return { status: 'unknown', reason: `the production look (frame ${frame}) is ${f.ageTicks} ticks old`, look };
  const have = f.value.rows.find((r) => r.item === c.item)?.produced ?? 0;
  const text = `${have} of ${c.perMinute} ${c.item} per minute over ${FRAMES[frame].minutes} minutes`;
  if (have >= c.perMinute) return { status: 'done', reason: text };
  const diluted = dilution(memory, now, c.item, frame);
  return { status: 'not_done', reason: diluted ? `${text}; ${diluted}` : text };
}

/** A frame averages over its whole length: a line younger than that shows only part of its rate. Says so when that may be why the number is low. */
function dilution(memory: Memory, now: Clock, item: string, frame: Frame): string | null {
  if (frame === '1m') return null;
  const frameTicks = FRAMES[frame].minutes * 3600;
  const history = memory.recall<ProductionSample[]>(`production_${frame}`, 'history', now)?.value ?? [];
  const first = history.find((s) => (s.rows.find((r) => r.item === item)?.produced ?? 0) > 0);
  if (!first) return `possibly diluted: a line younger than ${FRAMES[frame].minutes} minutes shows only part of its rate in this frame (look_production 1m shows the last minute)`;
  const age = now.tick - first.tick;
  return age < frameTicks ? `possibly diluted: the item was first seen ${Math.round(age / 60)} s ago, less than the ${FRAMES[frame].minutes} minute frame` : null;
}

/**
 * A rate that must hold for sustainMinutes: judged from the looks of its frame (kept in Memory), not from evaluations. The looks must be
 * a frame apart or closer, all on target, the newest one fresh; the time they cover is the first look minus a frame up to the last.
 * Below target restarts it; stale or missing looks give unknown. The reason says how long to wait before the next look.
 */
function rateSustained(g: Goal, c: RateCheck, memory: Memory, now: Clock, chests?: Chest[]): Verdict {
  const v = rateCheck(memory, now, c, true, chests);
  if (v.status === 'unknown' || v.status === 'not_done') return v;
  const idle = notNeeded(memory, now, c, true, chests);
  if (idle) return { status: 'done', reason: idle }; // it holds for as long as nobody needs more
  const frame = frameFor(c.windowMinutes)!;
  const history = memory.recall<ProductionSample[]>(`production_${frame}`, 'history', now)?.value ?? [];
  const run = onTargetRun(history, c.item, c.perMinute, frame);
  const need = g.sustainMinutes! * 3600;
  const span = run?.spanTicks ?? 0;
  if (run && span >= need) return { status: 'done', reason: `${v.reason}, on target in ${run.looks} looks covering ${(span / 3600).toFixed(1)} game minutes` };
  const frameMin = FRAMES[frame].minutes;
  return { status: 'not_done', reason: `${v.reason}, on target for ${(span / 3600).toFixed(1)} of ${g.sustainMinutes} game minutes: look again within ${frameMin} minute${frameMin === 1 ? '' : 's'} of the last look, after about ${Math.max(0, Math.ceil((need - span) / 600) / 6).toFixed(1)} more`, look: `look_production ${frame}` };
}

/** Ground truth about fuel from game data: burn rate in watts of a burner machine at full load, and the energy of a fuel item. */
let GAME: ReturnType<typeof loadGameData> | undefined;
const game = () => (GAME ??= loadGameData());
export function burnWatts(name: string): number | undefined {
  const d = game();
  const m = d.drills[name] ?? d.machines[name] ?? (name === d.power.boiler.name ? d.power.boiler : undefined);
  return m && m.source === 'burner' && m.watts > 0 ? m.watts : undefined;
}
/** Fuel items in the machine's fuel slot (the item burning right now is not counted). */
export const fuelCount = (h: Hovered): number => (h.fuel ?? []).reduce((s, i) => s + i.count, 0);
/** A final check reckons only when this many fuel items are left over. */
export const FINAL_FUEL_MARGIN = 2;

/**
 * The tick up to which a hover with fuel F at tick T still has at least min items by reckoning: T + (F - min) x seconds per item at full burn x 60,
 * at most TRUST.fuelReckoned after T. Undefined when it cannot be reckoned (fewer than min items, an unknown machine or fuel). The burning item
 * is not in the count, so the real fuel is a little longer than reckoned.
 */
export function fuelHoldsUntil(h: Hovered, tick: number, min: number, margin = 0): number | undefined {
  const w = burnWatts(h.name);
  const n = fuelCount(h);
  if (!w || !n) return undefined;
  let joules = 0;
  for (const i of h.fuel ?? []) { const fj = game().fuels[i.name]?.joules; if (!fj) return undefined; joules += i.count * fj; }
  const spare = n - Math.max(min, 1) - margin;
  if (spare < 0) return undefined;
  const ticks = Math.floor((spare * (joules / n) / w) * 60 + 1e-6);
  return tick + Math.min(ticks, TRUST.fuelReckoned);
}

const inBox = (b: { left_top: Pos; right_bottom: Pos }, p: Pos, inset = 1) =>
  p.x >= b.left_top.x + inset && p.x <= b.right_bottom.x - inset && p.y >= b.left_top.y + inset && p.y <= b.right_bottom.y - inset;
const near = (a: Pos, b: Pos) => Math.abs(a.x - b.x) < 0.75 && Math.abs(a.y - b.y) < 0.75;
const MAX_LISTED = 500; // entitiesIn's limit: a list this long may be cut, so an absence in it proves nothing

/** A look around newer than the sighting that covers the spot and does not list the entity there: the entity is gone (removed by a teammate, destroyed). Noticed at the next look at the spot; until then it counts. */
function seenGone(memory: Memory, now: Clock, name: string, pos: Pos | undefined, since: number): boolean {
  if (!pos) return false;
  for (const f of screensOf(memory)) {
    if (f.tick <= since) return false; // the newest come first
    if (!f.value.rect || !f.value.entities || f.value.entities.length >= MAX_LISTED || !inBox(f.value.rect, pos)) continue;
    if (!f.value.entities.some((e) => e.name === name && e.position && near(e.position, pos))) return true;
  }
  return false;
}

/** Entities named in names that exist by what the agent knows: placed by it, hovered, or seen in a look around not older than TRUST.aroundSeen; none seen gone since. Position-less entries are skipped. */
function existingThings(memory: Memory, now: Clock, names: string[]): { name: string; position: Pos; tick: number }[] {
  const out: { name: string; position: Pos; tick: number }[] = [];
  const add = (name: string, position: Pos | undefined, tick: number) => {
    if (!names.includes(name) || !position) return;
    const same = out.find((o) => o.name === name && near(o.position, position));
    if (same) same.tick = Math.max(same.tick, tick); else out.push({ name, position, tick });
  };
  for (const kind of ['placed', 'at']) {
    for (const key of memory.keys(kind)) { const f = memory.recall<{ name: string; position?: Pos }>(kind, key, now); if (f) add(f.value.name, f.value.position, f.tick); }
  }
  for (const key of memory.keys('around')) {
    const f = memory.recall<Around>('around', key, now);
    if (f && f.ageTicks <= TRUST.aroundSeen) for (const e of f.value.entities) add(e.name, e.position, f.tick);
  }
  return out.filter((o) => !seenGone(memory, now, o.name, o.position, o.tick));
}

/**
 * At least c.count entities named c.entity, among those hovered, for which holds is true. How long a look is good depends on mode:
 * static (position, ore, drop target): for as long as the entity is not seen gone, a stale look that holds counts, one that does not is unknown;
 * fuel: a fresh look as it showed, an older one by reckoning from its fuel count and the burn rate (a tool-marked one never);
 * status (working, contents): fresh looks only. With no fresh look at all, or a stale one that might have made the count, the verdict is unknown.
 */
function entityCount(memory: Memory, now: Clock, c: { entity: string | string[]; count: number }, holds: (h: Hovered) => boolean, what: string,
  mode: 'static' | 'fuel' | 'status', opt: { min?: number; final?: boolean } = {}): Verdict {
  let total = 0, ok = 0, fresh = 0;
  const reckoned: number[] = [];
  for (const key of memory.keys('at')) {
    const f = memory.recall<Hovered>('at', key, now);
    if (!f || !entityNames(c).includes(f.value.name) || seenGone(memory, now, f.value.name, f.value.position, f.tick)) continue;
    total++;
    if (mode === 'static' && !f.invalid && holds(f.value)) { ok++; fresh++; continue; }
    if (!f.stale) { fresh++; if (holds(f.value)) ok++; continue; }
    if (mode !== 'fuel' || f.invalid) continue;
    const until = fuelHoldsUntil(f.value, f.tick, opt.min ?? 1, opt.final ? FINAL_FUEL_MARGIN : 0);
    if (until !== undefined && now.tick <= until) { ok++; fresh++; reckoned.push(Math.round(f.ageTicks / 3600)); }
  }
  const what_ = entityNames(c).join(' or ');
  const stale = total - fresh;
  const by = reckoned.length ? ` (${reckoned.length} by reckoning from ${reckoned.length === 1 ? 'a look' : 'looks'} ${reckoned.sort((a, b) => a - b).join(' and ')} minutes ago)` : '';
  const text = `${ok} of ${c.count} ${what_} ${what}${by}`;
  if (ok >= c.count) return { status: 'done', reason: text };
  if (!total) return { status: 'unknown', reason: `no ${what_} looked at`, look: 'look_at' };
  if (!fresh || ok + stale >= c.count) return { status: 'unknown', reason: `${text}; ${stale} look${stale === 1 ? '' : 's'} at a ${what_} ${stale === 1 ? 'is' : 'are'} stale`, look: 'look_at' };
  return { status: 'not_done', reason: `${text} (${fresh} looked at; look_at each one)` };
}

/**
 * Research from the research screen look (technologies) and the HUD glance (research). A finished technology stays finished: any look that ever
 * listed it counts, however old. A started one is the same once seen (current, queued or on the HUD). Only "not yet" needs a fresh look.
 */
function researchCheck(memory: Memory, now: Clock, c: { tech: string; state: 'started' | 'done' }): Verdict {
  const screen = memory.recall<{ current: { name: string } | null; queue: string[]; researched?: string[] }>('technologies', 'me', now);
  const hud = memory.recall<{ name: string } | null>('research', 'me', now);
  const screenOk = screen && !screen.stale ? screen.value : undefined;
  const hudFresh = !!hud && !hud.stale;
  if (screen?.value.researched?.includes(c.tech)) return { status: 'done', reason: `${c.tech} is researched` };
  if (c.state === 'done') {
    if (!screenOk || !screenOk.researched) return { status: 'unknown', reason: screen ? `the research screen look is ${screen.ageTicks} ticks old` : 'the research screen was never looked at', look: 'look_technologies' };
    return { status: 'not_done', reason: `${c.tech} is not researched yet${screenOk.current ? ` (researching ${screenOk.current.name})` : ''}` };
  }
  if (screen && (screen.value.current?.name === c.tech || screen.value.queue.includes(c.tech))) return { status: 'done', reason: `${c.tech} is being researched` };
  if (hud?.value?.name === c.tech) return { status: 'done', reason: `${c.tech} is being researched` };
  if (!screenOk && !hud) return { status: 'unknown', reason: 'research never looked at', look: 'look_research' };
  if (!screenOk && !hudFresh) return { status: 'unknown', reason: 'the research looks are stale', look: 'look_research' };
  return { status: 'not_done', reason: `${c.tech} is not being researched` };
}
