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
/** rate_limit_info of a rate_limit_event; resetsAt in seconds. */
export type RateLimitInfo = { status?: string; resetsAt?: number; rateLimitType?: string; isUsingOverage?: boolean; unifiedWindows?: Record<string, Window> };
export type PlanState = { at: number; windows: Record<string, Window>; /** Calls stopped by the plan itself: refused, or (paid) the next one would use paid extra usage. until in ms. */ shut?: { until: number; why: string; paid?: true } };

export const planFile = (root: string = RUNTIME): string => path.join(root, 'claude-plan.json');
export const readPlan = (file: string = planFile()): PlanState | undefined => { const s = readJson<PlanState>(file); return s && typeof s.at === 'number' && s.windows ? s : undefined; };

const NAMES: Record<string, string> = { five_hour: '5 h', seven_day: 'week' };
const nameOf = (w: string): string => NAMES[w] ?? w.replaceAll('_', ' ');
const clock = (ms: number, now: number): string => { const d = new Date(ms); return (d.toDateString() === new Date(now).toDateString() ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} `) + d.toTimeString().slice(0, 5); };
/** A refusal that names no reset time is tried again after this. */
const UNKNOWN_RESET_MS = 5 * 60_000;

/** The state after one event. */
export function noteLimit(old: PlanState | undefined, i: RateLimitInfo, now: number): PlanState {
  const windows = { ...(old?.windows ?? {}), ...(i.unifiedWindows ?? {}) };
  if (i.rateLimitType && !i.unifiedWindows?.[i.rateLimitType]) windows[i.rateLimitType] = { ...windows[i.rateLimitType], status: i.status, resetsAt: i.resetsAt };
  const until = i.resetsAt ? i.resetsAt * 1000 : now + UNKNOWN_RESET_MS;
  const of = i.rateLimitType ? ` (${nameOf(i.rateLimitType)})` : '';
  const shut = i.status === 'rejected' ? { until, why: `the plan limit is reached${of}` } : i.isUsingOverage ? { until, why: `the plan limit is reached${of} and calls would use paid extra usage`, paid: true as const }
    : old?.shut?.paid && old.shut.until > now ? old.shut : undefined; // an answer to another agent does not lift it; a plain refusal is lifted by one
  return { at: now, windows, ...(shut ? { shut } : {}) };
}

export type Verdict = { stop?: { untilMs: number; reason: string }; slow: boolean };
/** What the state means at this moment for agents that may use maxShare percent of each window. A window whose reset time has passed counts for nothing. */
export function judgeLimit(s: PlanState | undefined, maxShare: number, now: number): Verdict {
  if (!s) return { slow: false };
  const live = Object.entries(s.windows).filter(([, w]) => (w.resetsAt ?? 0) * 1000 > now);
  const stops = [
    ...(s.shut && s.shut.until > now ? [{ untilMs: s.shut.until, why: s.shut.why }] : []),
    ...live.filter(([, w]) => (w.utilization ?? 0) * 100 >= maxShare).map(([k, w]) => ({ untilMs: w.resetsAt! * 1000, why: `${Math.round(w.utilization! * 100)} % of the ${nameOf(k)} window is used, the agents may use it up to ${maxShare} % (--max-share)` })),
  ].sort((a, b) => b.untilMs - a.untilMs);
  return { ...(stops[0] ? { stop: { untilMs: stops[0].untilMs, reason: `subscription: ${stops[0].why}; no calls until ${clock(stops[0].untilMs, now)}` } } : {}), slow: live.some(([, w]) => /warning/.test(w.status ?? '')) };
}

/** For swarm play status. */
export function planLine(s: PlanState | undefined, maxShare: number, now: number = Date.now()): string {
  const v = judgeLimit(s, maxShare, now);
  const used = Object.entries(s?.windows ?? {}).filter(([, w]) => (w.resetsAt ?? 0) * 1000 > now && w.utilization !== undefined).map(([k, w]) => `${nameOf(k)} ${Math.round(w.utilization! * 100)} %`).join(', ');
  return `Claude subscription${used ? ` (used: ${used}; agents stop at ${maxShare} %)` : ` (agents stop at ${maxShare} % of a window)`}${v.stop ? `; STOPPED: ${v.stop.reason.replace(/^subscription: /, '')}` : v.slow ? '; near the limit: half pace' : ''}`;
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

  private verdict(): Verdict { return judgeLimit(readPlan(this.file), this.maxShare, this.now()); }
  /** Set while no call may be made (Budget asks this before every step). */
  hold = (): { untilMs: number; reason: string } | undefined => this.verdict().stop;

  note(i: RateLimitInfo): void {
    const next = noteLimit(readPlan(this.file), i, this.now());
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
