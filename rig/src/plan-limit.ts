// The limits of the owner's Claude plan, as the claude program reports them with its answers: how much of each window is used and when it
// resets. All agents and swarm play status share one file, so one agent's news stops the others too, and a restart does not forget it.
// Nothing here falls back to a paid way: over the limit the calls stop until the reset.
import fs from 'node:fs';
import path from 'node:path';
import { RUNTIME, readJson } from './paths.ts';

/** The agents stop at this share of a window, so the owner's own Claude Code work keeps the rest. */
export const DEFAULT_MAX_SHARE = 50;
export function parseMaxShare(s: string | undefined): number {
  const n = Number(s ?? DEFAULT_MAX_SHARE);
  if (!Number.isFinite(n) || n <= 0 || n > 100) throw new Error('--max-share must be a percentage, more than 0 and at most 100');
  return n;
}

export type Window = { utilization?: number; resetsAt?: number; status?: string };
type RawScope = { usage_scope?: string; utilization?: number; resets_at?: number; at_limit?: boolean };
/**
 * rate_limit_info of a rate_limit_event; resetsAt in seconds. usageScopes: limits that some models have to themselves, under an id that names no
 * model. claimed is the one the request counted toward, others the rest. Only others was seen so far, so claimed is read both as one entry and by id.
 */
export type RateLimitInfo = { status?: string; resetsAt?: number; rateLimitType?: string; isUsingOverage?: boolean; unifiedWindows?: Record<string, Window>;
  usageScopes?: { claimed?: RawScope | Record<string, RawScope>; others?: Record<string, RawScope> } };
export type Scope = { utilization?: number; resetsAt?: number; atLimit?: boolean };
export type PlanState = { at: number; windows: Record<string, Window>; /** The pace level of each window at the last report, for the gap of paceOf. */ pace?: Record<string, Level>; /** Limits of some models only, by id. */ scopes?: Record<string, Scope>; /** Model -> the scope its calls count toward, learned from its own answers. */ scopeOf?: Record<string, string>; /** Calls stopped by the plan itself: refused, or (paid) the next one would use paid extra usage. until in ms. */ shut?: { until: number; why: string; paid?: true } };

export const planFile = (root: string = RUNTIME): string => path.join(root, 'claude-plan.json');
export const readPlan = (file: string = planFile()): PlanState | undefined => { const s = readJson<PlanState>(file); return s && typeof s.at === 'number' && s.windows ? s : undefined; };

const NAMES: Record<string, string> = { five_hour: '5 h', seven_day: 'week' };
const nameOf = (w: string): string => NAMES[w] ?? w.replaceAll('_', ' ');
const clock = (ms: number, now: number): string => { const d = new Date(ms); return (d.toDateString() === new Date(now).toDateString() ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} `) + d.toTimeString().slice(0, 5); };
/** A refusal that names no reset time is tried again after this. */
const UNKNOWN_RESET_MS = 5 * 60_000;

const scopeFrom = (r: RawScope): Scope => ({ ...(typeof r.utilization === 'number' ? { utilization: r.utilization } : {}), ...(typeof r.resets_at === 'number' ? { resetsAt: r.resets_at } : {}), ...(r.at_limit === true ? { atLimit: true } : {}) });
/** The report comes from outside: a scope that is null (or no object) is skipped, the rest of the report still counts. */
const isObject = (r: unknown): r is RawScope => typeof r === 'object' && r !== null && !Array.isArray(r);
const scopesIn = (o: unknown): [string, RawScope][] => (isObject(o) ? Object.entries(o as Record<string, unknown>).filter((e): e is [string, RawScope] => isObject(e[1])) : []);
function claimedOf(c: NonNullable<RateLimitInfo['usageScopes']>['claimed'], model: string | undefined): [string, RawScope] | undefined {
  if (!isObject(c)) return undefined;
  if (['usage_scope', 'utilization', 'resets_at', 'at_limit'].some((k) => k in c)) { const one = c as RawScope, id = one.usage_scope ?? model; return id ? [id, one] : undefined; }
  return scopesIn(c)[0];
}

/** The state after one event, which came with an answer of this model. */
export function noteLimit(old: PlanState | undefined, i: RateLimitInfo, now: number, model?: string): PlanState {
  const windows = { ...(old?.windows ?? {}), ...(i.unifiedWindows ?? {}) };
  if (i.rateLimitType && !i.unifiedWindows?.[i.rateLimitType]) windows[i.rateLimitType] = { ...windows[i.rateLimitType], status: i.status, resetsAt: i.resetsAt };
  const claimed = claimedOf(i.usageScopes?.claimed, model);
  const scopes = { ...(old?.scopes ?? {}), ...Object.fromEntries([...scopesIn(i.usageScopes?.others), ...(claimed ? [claimed] : [])].map(([k, r]) => [k, scopeFrom(r)])) };
  const scopeOf = { ...(old?.scopeOf ?? {}) };
  if (model && i.usageScopes) { if (claimed) scopeOf[model] = claimed[0]; else delete scopeOf[model]; }
  /** Refused by the limit of this model alone: the others play on. */
  const ownOnly = claimed?.[1].at_limit === true && !Object.values(i.unifiedWindows ?? {}).some((w) => w.status === 'rejected');
  const until = i.resetsAt ? i.resetsAt * 1000 : now + UNKNOWN_RESET_MS;
  const of = i.rateLimitType ? ` (${nameOf(i.rateLimitType)})` : '';
  const shut = i.status === 'rejected' && !ownOnly ? { until, why: `the plan limit is reached${of}` } : i.isUsingOverage ? { until, why: `the plan limit is reached${of} and calls would use paid extra usage`, paid: true as const }
    : old?.shut?.paid && old.shut.until > now ? old.shut : undefined; // an answer to another agent does not lift it; a plain refusal is lifted by one
  const next: PlanState = { at: now, windows, ...(old?.pace ? { pace: old.pace } : {}), ...(Object.keys(scopes).length ? { scopes } : {}), ...(Object.keys(scopeOf).length ? { scopeOf } : {}), ...(shut ? { shut } : {}) };
  const { levels } = paceOf(next, now);
  if (Object.keys(levels).length) next.pace = levels; else delete next.pace;
  return next;
}

/** 0: as usual. 1: the strong model only where it counts (two-models.ts). 2: only the everyday model, at low effort. */
export type Level = 0 | 1 | 2;
export type Pace = { level: Level; /** The window that decides, in words; '' without a live one. */ reason: string; /** Windows above 0. */ levels: Record<string, Level> };
const HOURS: Record<string, number> = { five_hour: 5, seven_day: 168 };
/** A window that resets within this counts for nothing, unless it is nearly full. */
const SOON_MS = 20 * 60_000;
/** A level is left only this many percent below where it began, so that it does not flutter. */
const GAP = 5;

/** How much faster than time the plan is used, and what that asks of the agents. */
export function paceOf(s: PlanState | undefined, now: number): Pace {
  const levels: Record<string, Level> = {};
  let top: { level: Level; ahead: number; reason: string } | undefined;
  for (const [k, w] of Object.entries(s?.windows ?? {})) {
    const span = (HOURS[k] ?? 0) * 3_600_000, left = (w.resetsAt ?? 0) * 1000 - now;
    if (!span || left <= 0 || w.utilization === undefined) continue;
    const used = Math.round(w.utilization * 1000) / 10, gone = Math.max(0, 100 * (1 - left / span)), was = s?.pace?.[k] ?? 0;
    const at = (level: Level, limit: number): number => (was >= level ? limit - GAP : limit);
    const level: Level = left <= SOON_MS ? (used >= 95 ? 2 : 0)
      : used >= at(2, 90) ? 2
      : (gone >= 5 || used >= 10) && used * 100 > at(1, 95) * gone ? 1 : 0;
    if (level) levels[k] = level;
    const ahead = used - gone;
    if (!top || level > top.level || (level === top.level && ahead > top.ahead)) top = { level, ahead, reason: `${nameOf(k)} ${Math.round(used)} % used with ${Math.round(gone)} % of its time gone` };
  }
  return { level: top?.level ?? 0, reason: top?.reason ?? '', levels };
}

/** GAME/pace/settings.json, read before every task, so a change needs no restart. No file: on. Anything but true for on, or no JSON: off, somebody meant to. */
export function paceOn(gameDir: string | undefined): boolean {
  if (!gameDir) return true;
  let text: string;
  try { text = fs.readFileSync(path.join(gameDir, 'pace', 'settings.json'), 'utf8'); } catch { return true; }
  try { const on = (Object(JSON.parse(text)) as { on?: unknown }).on; return on === undefined || on === true; } catch { return false; }
}

const PACE_WORDS = ['as usual', "the strong model only for urgent orders, the owner's words and failed goals", 'only the everyday model, at low effort'];
/** For swarm play status. */
export function paceLine(s: PlanState | undefined, on: boolean, now: number = Date.now()): string {
  if (!on) return 'switched off (pace/settings.json): level 0, as usual';
  const p = paceOf(s, now);
  return `${p.reason || 'no report of the plan for a window that runs'}: level ${p.level}, ${PACE_WORDS[p.level]}`;
}

/** An owner who allows this share or more wants the plan used up: a warning of the plan does not slow the agents then. */
export const USE_UP_SHARE = 90;

export type Verdict = { stop?: { untilMs: number; reason: string }; slow: boolean };
/** How the reason of every stop by the plan begins (the money cap has other words). */
export const PLAN_STOP = 'subscription: ';
/** What the state means at this moment for agents that may use maxShare percent of each window, and for calls to this model. A window whose reset time has passed counts for nothing. */
export function judgeLimit(s: PlanState | undefined, maxShare: number, now: number, model?: string): Verdict {
  if (!s) return { slow: false };
  const own = model ? s.scopes?.[s.scopeOf?.[model] ?? ''] : undefined, ownUsed = (own?.utilization ?? 0) * 100;
  const live = Object.entries(s.windows).filter(([, w]) => (w.resetsAt ?? 0) * 1000 > now);
  const stops = [
    ...(s.shut && s.shut.until > now ? [{ untilMs: s.shut.until, why: s.shut.why }] : []),
    ...live.filter(([, w]) => (w.utilization ?? 0) * 100 >= maxShare).map(([k, w]) => ({ untilMs: w.resetsAt! * 1000, why: `${Math.round(w.utilization! * 100)} % of the ${nameOf(k)} window is used, the agents may use it up to ${maxShare} % (--max-share)` })),
    ...(own && (own.resetsAt ?? 0) * 1000 > now && (own.atLimit || ownUsed >= maxShare) ? [{ untilMs: own.resetsAt! * 1000, why: own.atLimit ? `the plan's own limit for ${model} is reached` : `${Math.round(ownUsed)} % of the plan's own limit for ${model} is used, the agents may use it up to ${maxShare} % (--max-share)` }] : []),
  ].sort((a, b) => b.untilMs - a.untilMs);
  return { ...(stops[0] ? { stop: { untilMs: stops[0].untilMs, reason: `${PLAN_STOP}${stops[0].why}; no calls until ${clock(stops[0].untilMs, now)}` } } : {}), slow: maxShare < USE_UP_SHARE && live.some(([, w]) => /warning/.test(w.status ?? '')) };
}

/** For swarm play status. */
export function planLine(s: PlanState | undefined, maxShare: number, now: number = Date.now()): string {
  const v = judgeLimit(s, maxShare, now);
  const used = Object.entries(s?.windows ?? {}).filter(([, w]) => (w.resetsAt ?? 0) * 1000 > now && w.utilization !== undefined).map(([k, w]) => `${nameOf(k)} ${Math.round(w.utilization! * 100)} %`);
  const models = Object.keys(s?.scopeOf ?? {});
  for (const [id, w] of Object.entries(s?.scopes ?? {})) {
    if ((w.resetsAt ?? 0) * 1000 <= now || w.utilization === undefined) continue;
    const of = models.filter((m) => s!.scopeOf![m] === id);
    used.push(`${of.length ? `own limit of ${of.join(' and ')}` : 'a limit of models the agents have not used'} ${Math.round(w.utilization * 100)} %`);
  }
  const held = v.stop ? [] : models.flatMap((m) => { const r = judgeLimit(s, maxShare, now, m).stop; return r ? [`; no calls to ${m}: ${r.reason.slice(PLAN_STOP.length)}`] : []; });
  return `Claude subscription${used.length ? ` (used: ${used.join(', ')}; agents stop at ${maxShare} %)` : ` (agents stop at ${maxShare} % of a window)`}${v.stop ? `; STOPPED: ${v.stop.reason.slice(PLAN_STOP.length)}` : v.slow ? '; near the limit: half pace' : ''}${held.join('')}`;
}

/** The week as the first report of a session showed it, for how much was used since. */
export type PlanMark = { at: number; utilization: number; resetsAt?: number };
export function markWeek(s: PlanState | undefined): PlanMark | undefined {
  const w = s?.windows.seven_day;
  return s && w?.utilization !== undefined ? { at: s.at, utilization: w.utilization, ...(w.resetsAt !== undefined ? { resetsAt: w.resetsAt } : {}) } : undefined;
}
/** For swarm play status: the share of the week used since the mark. The reports are whole percentages of all use of the plan. */
export function weekLine(from: PlanMark | undefined, s: PlanState | undefined, now: number = Date.now()): string {
  const to = markWeek(s);
  if (!from || !to || to.at < from.at) return 'week: no report of the agents yet';
  const pc = (n: number): number => Math.round(n * 100), said = `(report of ${clock(to.at, now)}; your own use is in it)`;
  // another reset time: a new week began, and what the old one still got is not known
  if (Math.abs((to.resetsAt ?? 0) - (from.resetsAt ?? 0)) > 3600) return `week: reset since ${clock(from.at, now)}; ${pc(to.utilization)} % of the new week used ${said}`;
  return `week: ${pc(from.utilization)} % at ${clock(from.at, now)}, now ${pc(to.utilization)} %: ${pc(to.utilization) - pc(from.utilization)} % since then ${said}`;
}

/** The longest extra wait of the half pace: a slow tool before the call is no reason to stand still as long again. */
export const PACE_MAX_MS = 30_000;

/** The gate every call to the subscription goes through. */
export class PlanLimit {
  private readonly file: string;
  private readonly maxShare: number;
  private readonly now: () => number;
  private doneAt?: number;
  constructor(o: { maxShare?: number; file?: string; now?: () => number } = {}) { this.file = o.file ?? planFile(); this.maxShare = o.maxShare ?? DEFAULT_MAX_SHARE; this.now = o.now ?? Date.now; }

  private verdict(model?: string): Verdict { return judgeLimit(readPlan(this.file), this.maxShare, this.now(), model); }
  /** Set while no call to this model may be made (Budget asks this before every step). */
  hold = (model?: string): { untilMs: number; reason: string } | undefined => this.verdict(model).stop;

  note(i: RateLimitInfo, model?: string): void {
    const next = noteLimit(readPlan(this.file), i, this.now(), model);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next));
    fs.renameSync(tmp, this.file);
  }

  /** Near the limit: how long to wait before the next call, so that the time from one answer to the next request doubles, at least the length of the last answer. */
  paceMs(lastAnswerMs: number): number {
    if (!this.verdict().slow || this.doneAt === undefined) return 0;
    return Math.min(PACE_MAX_MS, this.now() - this.doneAt + lastAnswerMs);
  }
  answered(): void { this.doneAt = this.now(); }
}
