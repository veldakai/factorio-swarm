// Goals: a charter (what a run is for) holds a tree of goals, each with a check that says done or not done.
// Pure: no game access. State checks read only the look Memory (an agent knows a goal is met only by having
// looked); event checks read a list of recorded events passed in; rate checks need a look that does not exist yet.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Memory } from '../../rig/src/memory.ts';
import { plan, type Options as CalcOptions, type Plan } from '../../rig/src/calc.ts';
import { loadGameData } from '../../rig/src/gamedata.ts';

export const CHARTERS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'charters');
export const TICKS_PER_HOUR = 60 * 60 * 60;

export type StateCheck =
  | { kind: 'state'; is: 'inventory_at_least'; item: string; count: number }
  | { kind: 'state'; is: 'seen_at_least'; entity: string; count: number }
  | { kind: 'state'; is: 'machine_status'; entity: string; status: string };
export type GameEvent = { tick: number; name: string; data?: Record<string, unknown> };
export type EventCheck = { kind: 'event'; name: string; where?: Record<string, unknown> };
export type RateCheck = { kind: 'rate'; item: string; perMinute: number; windowMinutes: number };
export type Check = StateCheck | EventCheck | RateCheck;

/** What a rate goal requires (machines, raw inputs, power, build order), from the game data dump. */
export function rateRequires(c: RateCheck, opts: CalcOptions = {}): Plan {
  return plan(loadGameData(), { [c.item]: c.perMinute }, opts);
}

export type Goal = { id: string; title: string; kind: 'milestone' | 'task'; check?: Check; deadlineHours?: number; children?: Goal[] };
export type Charter = { name: string; version: number; text: string; profile: Record<string, unknown>; goals: Goal[]; /** Player names whose chat may become rules. */ owners?: string[] };

export type Status = 'done' | 'not_done' | 'unknown' | 'late';
/** look names the look tool that would settle an unknown. */
export type Verdict = { status: Status; reason: string; look?: string };
export type Results = Map<string, Verdict>;
export type EvalInput = { memory: Memory; events: GameEvent[]; tick: number };

const NAME = /^[a-z0-9][a-z0-9-]*$/;
const STATES = ['inventory_at_least', 'seen_at_least', 'machine_status'];

// ---------- loading ----------

/** Reads charters/NAME.json. Throws a one-line error for a missing file, bad JSON or an invalid tree. */
export function loadCharter(name: string, dir: string = CHARTERS_DIR): Charter {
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
  if (!Array.isArray(j.goals) || !j.goals.length) throw bad('goals must be a non-empty list');
  const ids = new Set<string>();
  const node = (g: any, where: string): void => {
    if (!g || typeof g !== 'object') throw bad(`${where} is not an object`);
    if (typeof g.id !== 'string' || !NAME.test(g.id)) throw bad(`${where}: id must be lowercase letters, digits and dashes`);
    if (ids.has(g.id)) throw bad(`duplicate goal id "${g.id}"`);
    ids.add(g.id);
    if (typeof g.title !== 'string' || !g.title) throw bad(`goal "${g.id}" has no title`);
    if (g.kind !== 'milestone' && g.kind !== 'task') throw bad(`goal "${g.id}": kind must be milestone or task, not ${JSON.stringify(g.kind)}`);
    if (g.deadlineHours !== undefined && !(typeof g.deadlineHours === 'number' && g.deadlineHours > 0)) throw bad(`goal "${g.id}": deadlineHours must be a number above 0`);
    if (g.check !== undefined) checkOk(g.check, g.id, bad);
    const kids = g.children;
    if (kids !== undefined && !Array.isArray(kids)) throw bad(`goal "${g.id}": children must be a list`);
    if (g.check === undefined && !kids?.length) throw bad(`goal "${g.id}" has neither a check nor children`);
    for (const c of kids ?? []) node(c, `child of "${g.id}"`);
  };
  for (const g of j.goals) node(g, 'a top-level goal');
  return { name, version: j.version, text: j.text, profile: j.profile ?? {}, goals: j.goals, ...(j.owners ? { owners: j.owners } : {}) };
}

function checkOk(c: any, id: string, bad: (why: string) => Error): void {
  const pos = (v: unknown, what: string) => { if (typeof v !== 'number' || !(v > 0)) throw bad(`goal "${id}": ${what} must be a number above 0`); };
  const str = (v: unknown, what: string) => { if (typeof v !== 'string' || !v) throw bad(`goal "${id}": ${what} is missing`); };
  if (!c || typeof c !== 'object') throw bad(`goal "${id}": check must be an object`);
  if (c.kind === 'state') {
    if (!STATES.includes(c.is)) throw bad(`goal "${id}": unknown state word "${c.is}" (known: ${STATES.join(', ')})`);
    if (c.is === 'machine_status') { str(c.entity, 'entity'); str(c.status, 'status'); }
    else { str(c.is === 'inventory_at_least' ? c.item : c.entity, c.is === 'inventory_at_least' ? 'item' : 'entity'); pos(c.count, 'count'); }
  } else if (c.kind === 'event') {
    str(c.name, 'event name');
    if (c.where !== undefined && (typeof c.where !== 'object' || c.where === null || Array.isArray(c.where))) throw bad(`goal "${id}": where must be an object`);
  } else if (c.kind === 'rate') {
    str(c.item, 'item'); pos(c.perMinute, 'perMinute'); pos(c.windowMinutes, 'windowMinutes');
  } else throw bad(`goal "${id}": unknown check kind "${c.kind}" (known: state, event, rate)`);
}

// ---------- evaluating ----------

/** Every node's verdict, by id. A parent with its own check uses it; without one it rolls up its children. */
export function evaluate(charter: Charter, input: EvalInput): Results {
  const out: Results = new Map();
  const visit = (g: Goal): Verdict => {
    const kids = (g.children ?? []).map(visit);
    let v = g.check ? runCheck(g.check, input) : rollUp(kids);
    if (g.deadlineHours !== undefined && v.status !== 'done' && input.tick >= g.deadlineHours * TICKS_PER_HOUR) {
      v = { status: 'late', reason: `not done after ${g.deadlineHours} game hours (${v.reason})`, ...(v.look ? { look: v.look } : {}) };
    }
    out.set(g.id, v);
    return v;
  };
  for (const g of charter.goals) visit(g);
  return out;
}

function rollUp(kids: Verdict[]): Verdict {
  const n = kids.length;
  const count = (s: Status) => kids.filter((k) => k.status === s).length;
  if (count('done') === n) return { status: 'done', reason: `all ${n} done` };
  const rest = `${count('done')} of ${n} done`;
  for (const [s, why] of [['late', 'late'], ['not_done', 'not done'], ['unknown', 'unknown']] as const) {
    if (count(s)) return { status: s === 'late' ? 'late' : s, reason: `${rest}, ${count(s)} ${why}` };
  }
  return { status: 'unknown', reason: rest };
}

/** The first leaf, depth first, that is not done: what an operator would be handed. */
export function next(charter: Charter, results: Results): Goal | undefined {
  const find = (gs: Goal[]): Goal | undefined => {
    for (const g of gs) {
      if (g.children?.length && !g.check) { const f = find(g.children); if (f) return f; continue; }
      if (results.get(g.id)?.status !== 'done') return g;
    }
    return undefined;
  };
  return find(charter.goals);
}

function runCheck(c: Check, { memory, events, tick }: EvalInput): Verdict {
  const now = { tick, wall: 0 };
  switch (c.kind) {
    case 'rate':
      return { status: 'unknown', reason: 'needs the production statistics look' };
    case 'event': {
      const hit = events.find((e) => e.name === c.name && Object.entries(c.where ?? {}).every(([k, v]) => e.data?.[k] === v));
      return hit ? { status: 'done', reason: `${c.name} happened at tick ${hit.tick}` } : { status: 'not_done', reason: `no ${c.name} recorded yet` };
    }
    case 'state':
      break;
  }
  const unknown = (reason: string, look: string): Verdict => ({ status: 'unknown', reason, look });
  if (c.is === 'inventory_at_least') {
    const f = memory.recall<{ name: string; count: number }[]>('inventory', 'me', now);
    if (!f) return unknown('inventory never looked at', 'look_inventory');
    if (f.stale) return unknown(`inventory look is ${f.ageTicks} ticks old`, 'look_inventory');
    const have = f.value.filter((i) => i.name === c.item).reduce((s, i) => s + i.count, 0);
    return have >= c.count ? { status: 'done', reason: `${have} ${c.item} in the inventory` } : { status: 'not_done', reason: `${have} of ${c.count} ${c.item} in the inventory` };
  }
  // The other two read what was seen on screen or hovered; the freshest looks that are still fresh count.
  if (c.is === 'seen_at_least') {
    let best = -1, any = false;
    for (const key of memory.keys('around')) {
      const f = memory.recall<{ entities: { name: string }[] }>('around', key, now);
      if (!f) continue;
      any = true;
      if (f.stale) continue;
      best = Math.max(best, f.value.entities.filter((e) => e.name === c.entity).length);
    }
    if (best < 0) return unknown(any ? 'the last look around is stale' : 'never looked around', 'look_around');
    return best >= c.count ? { status: 'done', reason: `${best} ${c.entity} seen` } : { status: 'not_done', reason: `${best} of ${c.count} ${c.entity} seen` };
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
