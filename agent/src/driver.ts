// The charter driver: hands the operator the next unfinished goal, lets it work one task, checks the goal
// from what the agent has looked at (Memory), and repeats until the charter is done or the run must stop.
// Pure logic: the task runner, the Memory, the game clock and the tracer are passed in.
import type { Memory } from '../../rig/src/memory.ts';
import { deathLine, DEATH_KIND, DEATH_SLICE_MS, type DeathFact, type DeathWatch } from './death.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { createHash } from 'node:crypto';
import { contradicted, knownLines, knownNames, knownSignature, staleOf, toldLines } from './known.ts';
import { BURNERS } from '../../rig/src/routines/refuel.ts';
import { frameFor, type Frame } from '../../rig/src/production.ts';
import { drains, entityNames, evaluate, goalLatch, lookAgeSeconds, next, rateFrames, type Charter, type Goal, type GameEvent, type LookSample, type Results, type Verdict } from './goals.ts';
import type { Outcome, StopCause } from './loop.ts';
import type { Span, Tracer } from './trace.ts';
import type { Planner, PlanEvent, TaskOutcome } from './planner.ts';
import type { Upkeep, WatchSpec } from './upkeep.ts';
import { afterDonePrompt, FREE_PLAY_EVERY_MS, FREE_PLAY_SLOW_MS, FreePlay, tasksOf, unknownIn, type Team, type Unit } from './team.ts';
import type { Focus } from './filler.ts';
import { ALL_DONE_LINE, MODEL_BACK_LINE, MODEL_DOWN_LINE, WAITING_RESPAWN_LINE, plainWords, retiredLine, stageDoneLine, stuckAgainLine, stuckParkedLine } from './chat-words.ts';

/** Longest a team member waits in one run for a unit to become claimable (partner busy, earlier units open). */
export const MAX_TEAM_WAIT_MS = 10 * 60_000;
const TEAM_POLL_MS = 5000;
/** Stay mode, team: a wait that has lasted this long makes the agent available for other work (a teammate's request, then free play). */
export const WAIT_WORK_AFTER_MS = 30_000;
/** Stay mode, team: the waited goal is evaluated again this often during a wait. */
export const WAIT_RECHECK_MS = 2 * 60_000;
/** Tasks one run spends helping a partner's part; after that it waits. */
export const MAX_HELP_TURNS = 8;
/** Times one stay-mode run reopens units found done on the board that do not hold now. */
export const MAX_REOPENS = 20;
/** A stage end that has not closed this long after every goal first read done is said once on the board and in a span, with what is open. */
export const STAGE_BOUND_MS = 6 * 60_000;
/** What the driver keeps of one goal between evaluations: whether it latched done, why, when, and the model attempts and look turns spent on it. */
export type LatchEntry = { done: boolean; reason: string; tick: number; attempts: number; lookTurns: number };
/** The latched state of one charter run, saved by the resume keeper and handed back to a run of the same charter name and version. */
export type LatchState = { charter: string; version: number; /** Hash of the charter's goal tree (charterSig): a seed with another or no sig seeds nothing. */ sig?: string; goals: Record<string, LatchEntry>; /** The 'all goals done' line was said in this game (the file belongs to one game): a restart does not say it again. */ doneSaid?: true };
const stable = (v: unknown): unknown => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, stable(x)])) : v;
const sigGoal = (g: Goal): unknown => ({ id: g.id, kind: g.kind, check: g.check, sustainMinutes: g.sustainMinutes, deadlineHours: g.deadlineHours, later: g.later, ...(g.duty ? { duty: true } : {}), children: g.children?.map(sigGoal) });
/** A short hash of the goal tree (ids, kinds, checks, sustain minutes, limits) in stable key order: an edited goal changes it, a retitled one does not. */
export function charterSig(c: { goals: Goal[] }): string { return createHash('sha256').update(JSON.stringify(stable(c.goals.map(sigGoal)))).digest('hex').slice(0, 16); }
/** Whether a saved latch belongs to this charter: name, version and goal sig all equal. */
export const latchMatches = (s: LatchState | undefined, c: { name: string; version: number; goals: Goal[] }): s is LatchState => !!s && s.charter === c.name && s.version === c.version && s.sig === charterSig(c);

/** A stand-by model call at least this often (stay mode). */
export const STAND_BY_MS = 5 * 60_000;
/** Stay mode: a stuck unit is tried again after this many game ticks (2 minutes), or earlier when the board, the research or the bag changed. */
export const STUCK_RETRY_TICKS = 2 * 3600;
/** Stay mode: a blocked unit is retried for a changed condition at most this often (30 game seconds), and at most MAX_PARK_ROUNDS times without a goal getting done. */
export const PARK_RETRY_TICKS = 1800;
export const MAX_PARK_ROUNDS = 3;
/** Stay mode: progress on other goals gives a parked unit at most one extra single-attempt round per this many ticks (5 minutes); a change gives the rounds back (MAX_PARK_ROUNDS more) at most once per RESET_ROUNDS_TICKS (10 minutes). */
export const PROGRESS_RETRY_TICKS = 5 * 3600;
export const RESET_ROUNDS_TICKS = 10 * 3600;
/** Stay mode: at most one early retry (chat, board) per this many game ticks (2 minutes). */
export const EARLY_RETRY_TICKS = 2 * 3600;
/** Stay mode, the model does not answer: waits before the next try (the last one repeats), and how long without a successful call before the run ends. */
export const MODEL_BACKOFF_MS = [30_000, 60_000, 120_000];
export const MODEL_DOWN_MAX_MS = 15 * 60_000;
/** Stay mode: rounds on the same stuck goals without a goal getting done, then the agent stops retrying them on its own. */
export const MAX_STUCK_ROUNDS = 3;
/** A look turn that left fewer stale machines than it found is not counted, at most this many times per goal and run. */
export const MAX_LOOK_REFUNDS = 8;

export const MAX_ATTEMPTS = 3;
/** Look turns per run for a team unit that has no open goal but is not done (a goal of it is unknown). */
export const MAX_LOOK_TURNS = 4;
/** Blocked claims refused for contradicting Memory, per run. */
export const MAX_REFUSALS = 3;
/** Model attempts at the final check, each after the coded sequence (refuel round, production look, evaluate). */
export const MAX_FINAL_ATTEMPTS = 2;
const SIGNAL_CHECK_MS = 8000;
/** Plans one run may ask for, a stop against a planner that keeps changing the tree. */
export const MAX_REPLANS = 30;
const REPORT_CHARS = 400;

/** Runs one task for this goal text. It must open its task span through the tracer it is given. */
export type RunOne = (goal: string, tracer: Tracer, hooks: TaskHooks) => Promise<Outcome>;
/** Passed to runTask as afterTool: after each look the driver evaluates the charter, latches what is done, and stops the task when its goal is. */
export type TaskHooks = {
  afterTool(tool: string): Promise<'stop' | void>;
  /** Called before each model step: the fuel upkeep rung. A line it returns is shown to the model. */
  beforeStep?(signal?: AbortSignal): Promise<string | undefined>;
};

export type DriverOptions = {
  agent: string;
  charter: Charter;
  memory: Memory;
  /** Recorded game events; the driver appends goal_done. */
  events: GameEvent[];
  runOne: RunOne;
  /** The game tick, for fact ages and deadlines. */
  clock: { tick(): Promise<number> };
  tracer: Tracer;
  limits?: { maxAttempts?: number; maxFinalAttempts?: number };
  /** Where the body stands, for the nearest-first order of the known list. Without it the list is not ordered by distance. */
  where?: () => Promise<Pos | undefined>;
  /** The refuel round (tops up every remembered burner machine and hovers it). Run by the final sequence when a final check is open and there is no upkeep (with upkeep, upkeep.supply is the one code path); its result goes on the span. */
  refuelRound?: () => Promise<unknown>;
  /** The fuel upkeep rung (agent/src/upkeep.ts): run between model steps, one line to the model when it acted. Without it nothing is refuelled unasked. */
  upkeep?: Upkeep;
  /** wait_until's filler (agent/src/filler.ts): told what the open goals are before every task, and cleared at the end of the run. */
  filler?: { setFocus(f: (() => Promise<Focus | undefined>) | undefined): void };
  /** SIGINT or SIGTERM of the process: the driver writes one last evaluate span and ends the run as stopped (interrupted). */
  signal?: AbortSignal;
  /** Makes the production look for these frames (the gesture: open the statistics window, pick the frame). Called before a run is called complete. */
  lookProduction?: (frames: Frame[]) => Promise<void>;
  /** The planner rung (swarm agent run --planner). Without it the charter's tree is walked as written. */
  planner?: Pick<Planner, 'due' | 'plan' | 'ownerChanged' | 'hint'>;
  /** Team play (agent/src/team.ts): the agent takes one part of the charter at a time from the board. Without it the whole charter is walked. */
  team?: Team;
  /** Whether an entity is one this agent placed (known list: the others are marked as not yours). */
  mine?: (name: string, position: Pos) => boolean;
  /** Called with the latched state after every evaluation (a snapshot the caller may keep). */
  onLatch?: (s: LatchState) => void;
  /** The state a run of the same game left: goals of the same charter name and version that were latched done stay done, attempts and look turns carry on. */
  seed?: LatchState;
  /** Death and respawn (agent/src/death.ts): after each tool a cheap read tells if the character died; the task then ends at once, the respawn is awaited without a model call, and the unit is released with the reason. */
  death?: DeathWatch;
  /** Waits in team mode, milliseconds; a test replaces them. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Play-session mode (--stay): the run does not end while goals are open and it can act (units marked done by an earlier run are reopened when the
   * senses say they do not hold), and when everything holds it stands by: upkeep, and one model call every helpEveryMs or when chatWaiting says a chat line arrived.
   */
  stay?: { chatWaiting?: () => Promise<boolean>; helpEveryMs?: number; waitMs?: number; /** Says one line in game chat (hands.chat, no model turn). Without it the stuck line goes to the board only. */ say?: (line: string) => Promise<void>; /** An order or a line naming this agent is waiting: after one chat abort of a final sequence only this stops the next one. */ chatUrgent?: () => Promise<boolean>; /** Empties the hand and closes any window: run after a final sequence was stopped by chat. */ settle?: () => Promise<void> };
};

export type GoalLine = { id: string; title: string; depth: number; status: Verdict['status']; reason: string };

/** What the operator declared with finish_task, next to what the checks said right after that task. */
export type Claim = { goal: string; status: 'done' | 'blocked'; reason: string; check: Verdict['status']; checkReason: string };

export type CharterResult = {
  /** blocked: the operator declared a goal blocked. stopped: budget, timeout, refusal or model error (a task that hit its step cap is not one). */
  outcome: 'complete' | 'partial' | 'stuck' | 'blocked' | 'stopped';
  /** Why it ended: the last report for stuck, the claim for blocked, the stop reason and detail for stopped. */
  detail: string;
  stopReason?: StopCause | 'planner';
  goals: GoalLine[];
  tasks: number;
  steps: number;
  costUsd: number;
  claims: Claim[];
  /** Tasks that ended at their step cap. They count as attempts, not as errors. */
  capped: number;
  /** Blocked claims that contradicted Memory or a latched goal and were refused (an attempt, not a blocked verdict). */
  refusedBlocked: number;
  /** Refuel rounds the upkeep rung ran by itself. */
  upkeepRounds: number;
  /** Watch rounds (looks at the machines of a sustained working goal) the upkeep rung ran. */
  watchRounds: number;
  /** Stay mode only: the charter is complete and names a next one: the run ends here and the caller continues in that charter (a new stage). */
  advance?: string;
};

/** How a goal's check reads in plain words. */
export function howChecked(g: Goal): string {
  const s = howCheck(g);
  return g.sustainMinutes ? `${s}, and it still holds after ${g.sustainMinutes} game minutes of looking again (wait_until lets time pass)` : s;
}
function howCheck(g: Goal): string {
  const c = g.check;
  if (!c) return 'when all its parts are done';
  if (c.kind === 'event') {
    const where = Object.entries(c.where ?? {}).map(([k, v]) => `${k} ${JSON.stringify(v)}`).join(', ');
    return `when the game records the event "${c.name}"${where ? ` (${where})` : ''}`;
  }
  if (c.kind === 'rate') return `when the production window (look_production, time frame ${frameFor(c.windowMinutes) ?? 'none: at most 60 minutes'}) shows ${c.item} made at ${c.perMinute} per minute or more`;
  if (c.is === 'output_into') return `when you have looked at ${c.count} ${c.entity} (hover each)${c.on ? ` that mines ${c.on} and` : ''} whose output arrow points into a ${c.into.join(' or ')}`;
  if (c.is === 'on_resource') return `when you have looked at ${c.count} ${c.entity} (hover each) and it is mining ${c.resource}`;
  if (c.is === 'has_fuel') return `when you have looked at ${c.count} ${c.entity} (hover each) and each holds ${(c.min ?? 1) > 1 ? `at least ${c.min}` : 'some'} fuel`;
  if (c.is === 'holds_item') return `when you have looked at ${c.count} ${entityNames(c).join(' or ')} (hover each) and each holds at least ${c.min} ${c.item}`;
  if (c.is === 'working_count') return `when you have looked at ${c.count} ${c.entity} (hover each) and its status is working`;
  if (c.is === 'research') return c.state === 'done' ? `when the research screen (look_technologies) shows ${c.tech} researched` : `when ${c.tech} is being researched or queued (look_technologies or look_research)`;
  if (c.is === 'inventory_at_least') return `when you have looked at your inventory and it holds at least ${c.count} ${c.item}`;
  if (c.is === 'seen_at_least') return `when you have looked around and seen at least ${c.count} ${entityNames(c).join(' or ')}`;
  return `when you have looked at a ${c.entity} and its status is ${c.status}`;
}

/** What the prompt adds from Memory: the known list, and the remembered ones a look_at should go to. */
export type PromptExtras = { team?: string[]; known?: string[]; hover?: string[]; /** The goal is about burner machines: refuel_round settles it in one call. */ refuel?: boolean };

/** The goal text one task gets: the charter, the goal, what Memory holds of what the agent built, and the short last-attempt line. */
export function goalText(charter: Charter, goal: Goal, verdict: Verdict | undefined, lastReport?: string, outline?: string[], extras: PromptExtras = {}): string {
  const profile = Object.entries(charter.profile).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`).join('; ');
  const lines = [
    `Charter ${charter.name} v${charter.version}: ${charter.text}`,
    ...(profile ? [`Profile: ${profile}`] : []),
    ...(outline?.length ? ['The charter expects these goals, in this order (x = done):', ...outline] : []),
    `Your goal now: ${goal.title}`,
    `It counts as done ${howChecked(goal)}. Only what you have looked at counts, so look before you finish.`,
  ];
  if (verdict?.status === 'unknown' && verdict.look) lines.push(`Right now it is unknown (${verdict.reason}); the look ${verdict.look} would settle it.`);
  else if (verdict) lines.push(`Right now: ${verdict.reason}.`);
  if (extras.hover?.length) lines.push(`Look at these with look_at (name and position), they are what the check needs: ${extras.hover.join('; ')}.${extras.refuel ? ' Fastest: refuel_round with target 20, reserve 10 and machines [] fuels and looks at all of them in one call.' : ''}`);
  if (extras.team?.length) lines.push(...extras.team);
  if (extras.known?.length) lines.push(...extras.known);
  if (lastReport !== undefined) lines.push(lastReport ? `last attempt reported: ${lastReport}` : 'last attempt ended without a report');
  lines.push('When you are done, or cannot go on, call finish_task with status done or blocked and a short reason (what you did and saw; for blocked, what stops you). Your claim is recorded next to what the checks say, and the task stops there. The task also ends by itself when the check turns done after one of your looks.');
  return lines.join('\n');
}

const flatten = (gs: Goal[], depth = 0, later = false): { g: Goal; depth: number; later: boolean }[] =>
  gs.flatMap((g) => { const l = later || !!g.later; return [{ g, depth, later: l }, ...flatten(g.children ?? [], depth + 1, l)]; });

/** "all 6 goals done (5 tasks, 1 milestones)": counts the goals the tree lists, later ones apart. */
function completeText(nodes: { g: Goal; later: boolean }[]): string {
  const now = nodes.filter((n) => !n.later), later = nodes.length - now.length;
  const part = `${now.filter((n) => n.g.kind === 'task').length} tasks, ${now.filter((n) => n.g.kind === 'milestone').length} milestones`;
  return later ? `all ${now.length} goals not marked later done (${part}); ${later} later goals open` : `all ${now.length} goals done (${part})`;
}

const FINAL = 'final-check';

export async function runCharter(o: DriverOptions): Promise<CharterResult> {
  const { memory, events } = o;
  let charter = o.charter; // the planner may replace the tree
  const maxAttempts = o.limits?.maxAttempts ?? MAX_ATTEMPTS;
  let nodes = flatten(charter.goals);
  const latched = new Map<string, Verdict>();
  const since = new Map<string, number>();
  const looks = new Map<string, LookSample[]>(); // what each sustained working check saw, look by look
  const attempts = new Map<string, number>();
  const latchTicks = new Map<string, number>(); // the tick each goal latched, kept for the saved state
  const reports = new Map<string, string>();
  const blockedBy = new Map<string, string>(); // the reason of the last blocked claim on a goal, cleared by any other attempt
  const doneCount = (r: Results) => nodes.filter((n) => r.get(n.g.id)?.status === 'done').length;
  // Checks that are true only now (fuel, working, where a drill drops) are read again, with fresh looks, before the run is complete.
  const finalsOf = () => nodes.filter((n) => !n.later && n.g.check && goalLatch(n.g) === 'final' && (!o.team || o.team.owns(n.g.id))).map((n) => n.g);
  let finals = finalsOf();

  const span = o.tracer.startSpan('charter', { attributes: {
    'swarm.agent': o.agent, 'swarm.charter': charter.name, 'swarm.charter_version': charter.version, 'swarm.goals_total': nodes.length,
  } });
  // Task spans the runner opens without a parent hang under the charter span.
  // The cost of the model calls of the task in flight, read off their spans: a task that is killed never returns its total.
  let inflight = 0;
  const tracer: Tracer = { startSpan: (name, opts) => {
    const s = o.tracer.startSpan(name, { ...opts, parent: opts?.parent ?? span });
    if (!name.startsWith('chat ')) return s;
    return { traceId: s.traceId, spanId: s.spanId, setStatus: (c, m) => s.setStatus(c, m), end: () => s.end(),
      setAttributes: (a) => { if (typeof a['swarm.cost_usd'] === 'number') inflight += a['swarm.cost_usd']; s.setAttributes(a); } };
  }, ...(o.tracer.record ? { record: o.tracer.record } : {}) };

  // Evaluate from Memory. A goal whose check is latched stays done once it was; final ones are also kept in live (the verdict now).
  let live: Results = new Map();
  let lastTick = 0; // the tick of the last evaluation, for the age of the looks in the summary
  const check = async (quiet = false, final = false): Promise<Results> => {
    const tick = await o.clock.tick();
    lastTick = tick;
    const raw = evaluate(charter, { memory, events, tick, since, looks, final });
    live = raw;
    const out: Results = new Map();
    // Team: a goal of a unit a teammate finished reads done by its word. This agent's own later look at such an entity that reads not_done wins:
    // the unit stops being told and is re-opened on the board with the reason (once).
    if (o.team) for (const n of nodes) {
      const t = n.g.check ? o.team.toldGoal(n.g.id) : undefined;
      if (t && o.team.contradicts(n.g, raw.get(n.g.id))) o.team.dropTold(o.team.unitOf(n.g.id)?.id ?? '', `${t.by}'s word contradicted by my own look: ${n.g.id}: ${raw.get(n.g.id)!.reason}`.slice(0, 200));
    }
    const settle = (g: Goal): Verdict => {
      const kids = (g.children ?? []).map(settle);
      let v = latched.get(g.id) ?? raw.get(g.id)!;
      let told = false;
      if (!latched.has(g.id) && !g.check && kids.length && kids.every((k) => k.status === 'done')) { v = { status: 'done', reason: `all ${kids.length} done` }; told = kids.some((k) => toldMark.has(k)); }
      if (v.status !== 'done') { const t = toldVerdict(g.id); if (t) { v = t; told = true; } }
      if (told && !latched.has(g.id)) { if (!toldMark.has(v)) { v = { ...v, reason: `${v.reason} (told)` }; toldMark.add(v); } } // by word: never latched, so it can be withdrawn
      else if (v.status === 'done' && !latched.has(g.id)) {
        if (g.sustainMinutes !== undefined && g.check) v = { ...v, reason: `${v.reason} (held the full window once, at tick ${tick}: kept for the final check)` };
        latched.set(g.id, v);
        latchTicks.set(g.id, tick);
        events.push({ tick, name: 'goal_done', data: { id: g.id } });
      }
      out.set(g.id, v);
      return v;
    };
    for (const g of charter.goals) settle(g);
    if (o.team) try { const back = await o.team.reopenContradicted(); if (back.length) o.tracer.startSpan('team_reopen', { parent: span, attributes: { 'swarm.team_reopened': back.join(','), 'swarm.team_contradicted': true } }).end(); } catch { /* the next evaluation does not retry: the unit stays dropped for this process */ }
    // Team: the word follows the teller's knowledge: a unit this agent finished whose goals read not_done now is taken back on the board.
    if (o.team && reopens < MAX_REOPENS) try { const w = await o.team.withdrawFailing(stageView(out)); if (w.length) { reopens++; o.tracer.startSpan('team_reopen', { parent: span, attributes: { 'swarm.team_withdrawn': w.join(','), 'swarm.team_reopens': reopens } }).end(); } } catch { /* the next evaluation asks again, at most once per unit per WITHDRAW_EVERY_MS */ }
    emitLatch();
    if (!quiet) {
      // Progress reads the latch; the final evaluation reads the fresh verdict of every goal whose check can become untrue again.
      const fresh = reported(out);
      const shown = final ? fresh : out;
      const ev = o.tracer.startSpan('evaluate', { parent: span, attributes: {
        'swarm.goals_done': doneCount(shown), 'swarm.goals_total': nodes.length, 'swarm.tick': tick,
        'swarm.finals_open': finalsOpen().length, 'swarm.final': final,
      } });
      for (const n of nodes) { const v = shown.get(n.g.id)!; ev.setAttributes({ [`swarm.goal.${n.g.id}`]: `${v.status}: ${v.reason}`, ...verdictAttrs(n.g, tick, fresh) }); }
      ev.end();
    }
    return out;
  };
  /** Verdicts that came from a teammate's word on the board, not from this agent's own looks. */
  const toldMark = new WeakSet<object>();
  const toldAge = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);
  const toldVerdict = (id: string): Verdict | undefined => {
    const t = o.team?.toldGoal(id);
    if (!t) return undefined;
    const v: Verdict = { status: 'done', reason: `told by ${t.by}${t.ageMs !== undefined ? ` ${toldAge(t.ageMs)} ago` : ''}` };
    toldMark.add(v);
    return v;
  };
  const finalsOpen = () => (o.team ? finalsOf() : finals).filter((g) => live.get(g.id)?.status !== 'done');
  // Moving to the next stage (stay mode, the charter has a next): a draining goal that latched done earlier in the stage and does not hold now
  // does not block; it is left to upkeep (the fuel upkeep and the next stage carry it). The last stage and a charter without next stay strict.
  const leftToUpkeep = (): Goal[] => (o.stay && charter.next ? finalsOpen().filter((g) => drains(g) && latched.get(g.id)?.status === 'done') : []);
  /** reported() for the team's unit decisions when moving on: a draining goal that latched done counts as held (left to upkeep), not as open or unknown. */
  const stageView = (r: Results): Results => {
    const v = reported(r);
    if (!(o.stay && charter.next)) return v;
    for (const n of nodes) if (drains(n.g) && latched.get(n.g.id)?.status === 'done' && v.get(n.g.id)?.status !== 'done') v.set(n.g.id, { status: 'done', reason: `held earlier, left to upkeep (now: ${v.get(n.g.id)?.reason ?? 'not looked at'})` });
    return v;
  };
  const blocking = (): Goal[] => { const left = new Set(leftToUpkeep().map((g) => g.id)); return finalsOpen().filter((g) => !left.has(g.id)); };
  /** The verdicts as they stand now: a goal whose check can become untrue again (fuel, working, output, a rate) reads its fresh verdict, never the latch. */
  const reported = (r: Results): Results => {
    const out: Results = new Map();
    const visit = (g: Goal): Verdict => {
      const kids = (g.children ?? []).map(visit);
      let v = r.get(g.id) ?? { status: 'unknown' as const, reason: 'not evaluated' };
      if (g.check && goalLatch(g) === 'final') v = live.get(g.id) ?? v;
      else if (!g.check && v.status === 'done' && kids.some((k) => k.status !== 'done')) {
        const l = live.get(g.id);
        v = l && l.status !== 'done' ? l : { status: 'not_done', reason: `${kids.filter((k) => k.status !== 'done').length} of ${kids.length} parts not done now` };
      }
      if (v.status !== 'done') v = toldVerdict(g.id) ?? v;
      out.set(g.id, v);
      return v;
    };
    for (const g of charter.goals) visit(g);
    return out;
  };
  /** swarm.verdict.ID is done, not_done, unknown or late as of the last read; swarm.verdict_age_s.ID is how old the look behind it is. */
  const verdictAttrs = (g: Goal, tick: number, view: Results): Record<string, string | number> => {
    const v = view.get(g.id);
    if (!v) return {};
    const told = toldMark.has(v) ? o.team?.toldGoal(g.id) : undefined;
    if (told) return { [`swarm.verdict.${g.id}`]: v.status, [`swarm.verdict_source.${g.id}`]: 'told', [`swarm.told_by.${g.id}`]: told.by, ...(told.ageMs !== undefined ? { [`swarm.told_age_s.${g.id}`]: Math.round(told.ageMs / 1000) } : {}) };
    const age = g.check ? lookAgeSeconds(memory, { tick, wall: 0 }, g.check) : undefined;
    return { [`swarm.verdict.${g.id}`]: v.status, ...(age !== undefined ? { [`swarm.verdict_age_s.${g.id}`]: age } : {}) };
  };  const lines = (r: Results): GoalLine[] => nodes.map((n) => ({ id: n.g.id, title: n.g.title, depth: n.depth, ...(r.get(n.g.id) ?? { status: 'unknown' as const, reason: 'not evaluated' }) }));
  const outline = (r: Results) => nodes.filter((n) => n.g.check && !n.later).map((n) => `${'  '.repeat(Math.max(0, n.depth - 1))}[${r.get(n.g.id)?.status === 'done' ? 'x' : ' '}] ${n.g.title}${toldMark.has(r.get(n.g.id) ?? {}) ? ` (${r.get(n.g.id)!.reason})` : ''}`);

  let waitSinceCheck = 0, teamWaitMs = 0, idleTurns = 0, helpTurns = 0, toldSeen = '[]'; // toldSeen: the teammates' words the verdicts above were evaluated with
  const lookTurns = new Map<string, number>(); // look turns per unknown goal id
  const lookRefunds = new Map<string, number>(); // look turns not counted because they made progress, per goal
  /** The latched state as a snapshot, for the resume file. */
  let doneSaid = false; // the 'all goals done' line was said (this run or, by the seed, an earlier run of the same game)
  const latchState = (): LatchState => {
    const goals: Record<string, LatchEntry> = {};
    for (const n of nodes) {
      const id = n.g.id, v = latched.get(id), a = attempts.get(id) ?? 0, l = lookTurns.get(id) ?? 0;
      if (v || a || l) goals[id] = { done: !!v, reason: v?.reason ?? '', tick: latchTicks.get(id) ?? 0, attempts: a, lookTurns: l };
    }
    return { charter: charter.name, version: charter.version, sig: charterSig(charter), goals, ...(doneSaid ? { doneSaid: true as const } : {}) };
  };
  const emitLatch = () => { try { o.onLatch?.(latchState()); } catch { /* the keeper must never stop the run */ } };
  // A seed from the same charter name, version and goal sig (an edited goal without a version bump seeds nothing): what latched done stays done as it was (a final goal is still read fresh by reported() and the final sequence).
  if (latchMatches(o.seed, charter)) {
    if (o.seed.doneSaid === true) doneSaid = true;
    for (const n of nodes) {
      const e = o.seed.goals[n.g.id];
      if (!e) continue;
      if (e.done && !latched.has(n.g.id)) { latched.set(n.g.id, { status: 'done', reason: e.reason }); latchTicks.set(n.g.id, e.tick); events.push({ tick: e.tick, name: 'goal_done', data: { id: n.g.id } }); }
      // A goal that is not done starts the new process with its look turns back (the remembered looks are stale after a restart, the old count would
      // end the run without one look) and at least 2 attempts left.
      if (!e.done && e.attempts > 0) attempts.set(n.g.id, Math.max(0, Math.min(e.attempts, maxAttempts - 2)));
    }
  }
  const refusedSources: { x: number; y: number }[] = []; // coal sources the final supply was refused at (by position): later final sequences skip them, not the others
  let tasks = 0, steps = 0, costUsd = 0, capped = 0, refusedBlocked = 0, upkeepRounds = 0, watchRounds = 0;
  const refusedWith = new Map<string, string>(); // goal id to what the agent knew when its blocked claim was refused
  const claims: Claim[] = [];
  let results: Results = new Map();
  const end = (outcome: CharterResult['outcome'], detail: string, stopReason?: StopCause | 'planner'): CharterResult => {
    const spent = costUsd + inflight; // the task that was abandoned (killed) still cost what its calls cost
    // The summary is the fresh verdict, not the latch: a goal that can decay and does not hold now is not reported done.
    const shown = reported(results);
    span.setAttributes({ 'swarm.outcome': outcome, 'swarm.tasks': tasks, 'swarm.steps': steps, 'swarm.cost_usd': spent, 'swarm.upkeep_rounds': upkeepRounds, 'swarm.watch_rounds': watchRounds, 'swarm.goals_done': doneCount(shown), 'swarm.capped_tasks': capped });
    for (const n of nodes) { const v = shown.get(n.g.id); if (v) span.setAttributes({ [`swarm.goal.${n.g.id}`]: `${v.status}: ${v.reason}`, ...verdictAttrs(n.g, lastTick, shown) }); }
    for (const c of claims) span.setAttributes({ [`swarm.claim.${c.goal}`]: `${c.status}: ${c.reason} | check ${c.check}: ${c.checkReason}` });
    if (outcome === 'complete') span.setStatus('OK'); else span.setStatus('ERROR', `${outcome}: ${detail}`);
    span.end();
    return { outcome, detail, ...(stopReason ? { stopReason } : {}), goals: lines(shown), tasks, steps, costUsd: spent, claims, capped, refusedBlocked, upkeepRounds, watchRounds };
  };

  // What Memory holds of what the agent built, for the prompts, and the entities the latched goals already stand for.
  const bodyAt = async (): Promise<Pos | undefined> => { try { return await o.where?.(); } catch { return undefined; } };
  const known = async (): Promise<string[]> => [...knownLines(memory, { tick: await o.clock.tick(), wall: 0 }, await bodyAt(), undefined, o.mine), ...(o.team ? toldLines(memory, o.team.now()) : [])];
  /** The machines a sustained working goal names, from Memory (hover and placement facts), for the watch round. */
  const watchSpec = async (gs: Goal[]): Promise<WatchSpec | undefined> => {
    const g = gs.find((x) => x.sustainMinutes && x.check?.kind === 'state' && x.check.is === 'working_count');
    const c = g?.check;
    if (!g || c?.kind !== 'state' || c.is !== 'working_count') return undefined;
    const now = { tick: await o.clock.tick(), wall: 0 };
    const machines: { name: string; position: Pos }[] = [];
    for (const kind of ['at', 'placed']) {
      for (const key of memory.keys(kind)) {
        const v = memory.recall<{ name?: string; position?: Pos }>(kind, key, now)?.value;
        if (v?.name === c.entity && v.position && (!o.mine || o.mine(v.name, v.position)) && !machines.some((m) => Math.hypot(m.position.x - v.position!.x, m.position.y - v.position!.y) < 0.5)) machines.push({ name: v.name, position: v.position });
      }
    }
    return { goal: g.id, entity: c.entity, sustainMinutes: g.sustainMinutes!, machines };
  };
  const hoverFor = async (g: Goal, v: Verdict | undefined): Promise<string[]> => {
    const c = g.check;
    if (v?.status !== 'unknown' || c?.kind !== 'state' || !('entity' in c)) return [];
    const now = { tick: await o.clock.tick(), wall: 0 }, from = await bodyAt();
    return entityNames(c).flatMap((n) => staleOf(memory, now, n, from));
  };
  const burnerGoal = (g: Goal): boolean => { const c = g.check; return c?.kind === 'state' && 'entity' in c && entityNames(c).some((n) => BURNERS.includes(n)) && ['has_fuel', 'holds_item', 'working_count', 'output_into', 'machine_status', 'on_resource'].includes(c.is); };
  const doneEntities = (): string[] => nodes.filter((n) => latched.has(n.g.id) && n.g.check?.kind === 'state' && 'entity' in n.g.check).flatMap((n) => entityNames(n.g.check as { entity: string | string[] }));
  const contradiction = async (reason: string): Promise<{ entity: string; list: string[] } | undefined> => {
    const now = { tick: await o.clock.tick(), wall: 0 };
    const entity = contradicted(reason, knownNames(memory, now, doneEntities()));
    return entity ? { entity, list: knownLines(memory, now, await bodyAt()) } : undefined;
  };

  // A kill: one last evaluate span, then the run ends as stopped. The task in flight is abandoned; the caller exits.
  let killed = false;
  let killedDone: (r: CharterResult) => void = () => {};
  const killedResult = new Promise<CharterResult>((r) => { killedDone = r; });
  const onAbort = () => {
    killed = true;
    void (async () => {
      try { await Promise.race([check(), new Promise((r) => setTimeout(r, SIGNAL_CHECK_MS))]); } catch { /* the span of the last task stays */ }
      const why = o.signal?.reason instanceof Error ? o.signal.reason.message : 'signal';
      killedDone(end('stopped', `interrupted: ${why}`, 'interrupted'));
    })();
  };
  if (o.signal?.aborted) onAbort(); else o.signal?.addEventListener('abort', onAbort, { once: true });
  const drop = () => { o.signal?.removeEventListener('abort', onAbort); o.filler?.setFocus(undefined); };
  const finalGoal: Goal = { id: FINAL, title: 'Final check', kind: 'task' };
  const finalText = (knownList: string[]) => [
    `Charter ${charter.name} v${charter.version}: ${charter.text}`,
    'Final check: every goal below was true once, but these are true only right now. Look at each one again now (hover each machine, open the chest), fix what is no longer true, and look again. The run is complete only when all of them hold at the same time.',
    ...finalsOpen().map((g) => `- ${g.title} (it counts when ${howChecked(g)}); now: ${live.get(g.id)?.reason ?? 'not looked at'}`),
    ...knownList,
    ...(refusedSources.length ? ['A coal source was refused earlier in this run: do not take from it again. Use another source, or finish with status blocked and say which coal source you lack.'] : []),
    ...(reports.get(FINAL) ? [`last attempt reported: ${reports.get(FINAL)}`] : []),
    'When you are done, or cannot go on, call finish_task with status done or blocked and a short reason. The task also ends by itself when everything holds after one of your looks.',
  ].join('\n');

  // The planner rung: asked at the start, on a finished milestone, a blocked or exhausted goal, an owner instruction, and every N game minutes.
  const outcomes: TaskOutcome[] = [];
  const seenMilestones = new Set<string>();
  let replans = 0;
  let planFail: string | undefined; // why the last plan was not taken
  /** True when the planner was asked and changed the tree; the goal's attempts then start again. */
  const replan = async (ev: PlanEvent, goalId?: string): Promise<boolean> => {
    const p = o.planner;
    if (!p || replans >= MAX_REPLANS) return false;
    const tick = await o.clock.tick();
    if (!p.due(ev, tick)) return false;
    replans++;
    const r = await p.plan(ev, { goals: charter.goals, results, outcomes, tick, parent: span });
    costUsd += r.costUsd;
    planFail = r.kind === 'plan' ? undefined : `${r.kind}: ${r.reason}`;
    if (r.kind !== 'plan' || !r.changed) return false;
    charter = { ...charter, goals: r.goals };
    nodes = flatten(charter.goals);
    finals = finalsOf();
    if (goalId) attempts.delete(goalId);
    span.setAttributes({ 'swarm.goals_total': nodes.length, 'swarm.replans': replans });
    results = await check();
    return true;
  };
  const newMilestones = () => nodes.filter((n) => n.g.kind === 'milestone' && results.get(n.g.id)?.status === 'done' && !seenMilestones.has(n.g.id)).map((n) => { seenMilestones.add(n.g.id); return n.g.id; });

  /** The final check, in code: refuel and hover every burner machine when a final check is open, look at production for the rate frames, evaluate (a span). */
  let chatAborted = false; // a chat line has stopped a final sequence in this run
  const finalSequence = async (): Promise<void> => {
    results = await check(true, true); // the facts may have aged since the last evaluation; a final check, so reckoned fuel keeps its margin
    let ran = false;
    let chatWatch: ReturnType<typeof setInterval> | undefined;
    const seq = o.tracer.startSpan('final_sequence', { parent: span, attributes: { 'swarm.finals_open': finalsOpen().length } });
    try {
      // The upkeep's supply is the one code path: coal from a remembered chest first, then the round. Without upkeep the plain round runs.
      // A chat line that arrives during the supply stops it at its next safe point (once; a line already waiting at the start does not), so the owner is not left waiting for the round.
      const chatStop = new AbortController();
      // After one such stop in this run, chatter does not stop the next final sequence: only an order or a line naming this agent does (chatUrgent).
      const watch = chatAborted ? o.stay?.chatUrgent : o.stay?.chatWaiting;
      const chatAtStart = await watch?.().catch(() => false);
      chatWatch = watch && !chatAtStart ? setInterval(() => { void watch().then((w) => { if (w) chatStop.abort(); }).catch(() => {}); }, 2000) : undefined;
      const sig = o.signal ? AbortSignal.any([o.signal, chatStop.signal]) : chatStop.signal;
      const supply = o.upkeep ? () => o.upkeep!.supply({ signal: sig, ...(refusedSources.length ? { skip: [...refusedSources] } : {}) }) : o.refuelRound;
      if (supply && finalsOpen().length && !killed) {
        ran = true;
        try {
          const res = await supply();
          for (const p of (res as { refused?: { x: number; y: number }[] } | undefined)?.refused ?? []) if (!refusedSources.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 0.5)) refusedSources.push({ x: p.x, y: p.y });
          seq.setAttributes({ 'swarm.refuel': JSON.stringify(res).slice(0, 1500) });
        } catch (e) { seq.setAttributes({ 'swarm.refuel': `failed: ${(e as Error).message}`.slice(0, 300) }); }
        if (chatStop.signal.aborted && !o.signal?.aborted) {
          // The supply stops only between chests and between machines, where the hand is empty; the cleanup makes sure of it. The checks below still run, and the next final check runs the sequence again.
          chatAborted = true;
          try { await o.stay?.settle?.(); } catch { /* best effort */ }
          seq.setAttributes({ 'swarm.chat_abort': 'supply stopped by a chat line; hand cleared, window closed; the model attempt at the final goal follows and the sequence runs again at the next final check (chatter no longer stops it in this run, only an order or a line naming this agent)' });
        }
      }
      const frames = rateFrames(charter);
      if (o.lookProduction && frames.length && !killed) { ran = true; try { await o.lookProduction(frames); } catch (e) { seq.setAttributes({ 'swarm.production_look': `failed: ${(e as Error).message}`.slice(0, 300) }); } }
    } finally {
      if (chatWatch) clearInterval(chatWatch);
      if (ran && !killed) results = await check(false, true); // the evaluate span, whatever happened above (a kill has written its own)
      seq.setAttributes({ 'swarm.finals_open_after': finalsOpen().length });
      seq.end();
    }
  };

  let reopens = 0;
  let allDoneAt: number | undefined, boundSaid = false; // the first final pass of this process; the 6 minute bound was said (both per process)
  // Stay mode, the model does not answer: a provider error or a timeout of a model call (not auth, billing or a bad request, which no wait cures).
  let down: { wall: number; ms: number; step: number } | undefined;
  const modelTrouble = (out: Outcome): boolean => out.kind === 'stopped' && ((out.reason === 'model_error' && !/^(auth|billing|bad_request|client):/.test(out.detail)) || (out.reason === 'timeout' && /during a model call/.test(out.detail)));
  // Death: afterTool reads whether the character died (one cheap read) and stops the task; runModel then waits for the respawn, with no model call.
  let pendingDeath: DeathFact | undefined;
  let diedReason: string | undefined; // set by runModel when the task ended in a death: the callers do not count it as an attempt
  const deadNow = async (): Promise<boolean> => {
    if (!o.death || killed) return false;
    try { pendingDeath = await o.death.probe(); } catch { pendingDeath = undefined; }
    return !!pendingDeath;
  };
  const settleDeath = async (): Promise<string | undefined> => {
    if (!o.death || killed) return undefined;
    if (!pendingDeath) await deadNow(); // a death that came after the last tool (while the model thought)
    const d = pendingDeath;
    if (!d) return undefined;
    pendingDeath = undefined;
    let r = await o.death.recover(d, o.signal);
    // No respawn within the bound: no model call while the player is dead. Stay mode keeps waiting in slices; without it the run ends.
    for (let slices = 0; !r.ok && o.stay && !killed && !o.signal?.aborted; slices++) {
      o.tracer.startSpan('death_wait', { attributes: { 'swarm.agent': o.agent, 'swarm.death_wait_reason': r.reason, 'swarm.death_wait_slice': slices } }).end();
      if (slices === 0) await sayLine(WAITING_RESPAWN_LINE);
      r = await o.death.recover(d, o.signal, DEATH_SLICE_MS);
    }
    if (!r.ok && !o.stay && !killed && !o.signal?.aborted) { // the same end as a kill, with the reason: the character is dead and no respawn came
      killed = true;
      o.signal?.removeEventListener('abort', onAbort);
      killedDone(end('stopped', `interrupted: ${r.reason}`, 'interrupted'));
    }
    o.tracer.startSpan('death', { attributes: {
      'swarm.agent': o.agent, 'swarm.death_x': d.at.x, 'swarm.death_y': d.at.y, 'swarm.death_tick': d.tick, 'swarm.death_cause': d.cause,
      'swarm.death_respawn_s': r.respawnS, 'swarm.death_recovered': r.ok, ...(d.corpse ? { 'swarm.death_corpse_x': d.corpse.x, 'swarm.death_corpse_y': d.corpse.y } : {}),
    } }).end();
    return r.reason;
  };
  const deathText = async (): Promise<string> => {
    if (!o.death) return '';
    const f = memory.recall<DeathFact>(DEATH_KIND, 'me', { tick: 0, wall: 0 })?.value;
    const line = deathLine(f, await gameTick() ?? 0);
    return line ? `\n${line}` : '';
  };
  const runModel = async (...a: Parameters<RunOne>): Promise<Outcome> => {
    diedReason = undefined;
    const hooks = o.death ? { ...a[2], afterTool: async (tool: string) => ((await deadNow()) ? 'stop' as const : a[2].afterTool(tool)) } : a[2];
    const out = await o.runOne(a[0], a[1], hooks);
    diedReason = await settleDeath();
    if (down && (out.kind === 'done' || (out.kind === 'stopped' && out.reason === 'max_steps'))) { down = undefined; await sayLine(MODEL_BACK_LINE); }
    return out;
  };
  const pause = (ms: number) => (o.sleep ?? ((m) => new Promise<void>((r) => setTimeout(r, m))))(ms);
  /** What the agent knows of the research: the technologies look, as one short line. */
  const researchLine = (): string => {
    const t = memory.recall<{ current: { name: string; progress?: number } | null; queue: string[]; available?: { name: string }[]; researched?: string[] }>('technologies', 'me', { tick: 0, wall: 0 })?.value;
    if (!t) return 'not looked at yet: open the research screen (look_technologies) first.';
    return `${t.researched?.length ?? 0} researched; now ${t.current ? `${t.current.name}${t.current.progress !== undefined ? ` at ${Math.round(t.current.progress * 100)}%` : ''}` : 'nothing (the lab is idle: start the next one)'}; queued ${t.queue.slice(0, 4).join(', ') || 'none'}; available to research: ${(t.available ?? []).slice(0, 8).map((x) => x.name).join(', ') || 'none known'}.`;
  };
  // The free-play turns: the team's own object when there is a team (the idle turns use it too), else one of this agent's.
  const fp = o.team?.free ?? new FreePlay(() => Date.now());
  /**
   * Stay mode, every goal holds: the agent plays on. Upkeep between waits; a free-play turn at most every helpEveryMs (default FREE_PLAY_EVERY_MS),
   * at once for a chat line; none after MAX_FREE_NOEFFECT turns in a row that changed nothing, until a chat line, a board change or an upkeep warning.
   * Returns when a final goal stops holding (the run takes it up as before) or the run is killed.
   */
  const standBy = async (): Promise<void> => {
    const every = o.stay?.helpEveryMs ?? FREE_PLAY_EVERY_MS;
    if (fp.lastAt === undefined) fp.begin(); // the first turn is due one cadence after the last goal turned done
    if (!doneSaid) { // one line, from the agent whose name sorts first, once per game (it is in the saved state)
      doneSaid = true; emitLatch();
      if (!o.team || await o.team.speaksFirst().catch(() => false)) await sayLine(ALL_DONE_LINE);
    }
    let sig = o.team ? await o.team.changeSig(false).catch(() => '') : '';
    let low0 = lastLow, changed = true, exhaustedSaid = false;
    for (;;) {
      if (killed) return;
      try { if (o.upkeep) { const u = await o.upkeep.step({ boundary: true }); if (u?.line) lastLow = u.line; } } catch { /* upkeep reports to the model only */ }
      results = await check(true);
      if (finalsOpen().length || (!o.team && next(charter, results))) { fp.reset(); return; } // a goal stopped holding: work comes first
      const chat = await o.stay?.chatWaiting?.().catch(() => false);
      const sig2 = o.team ? await o.team.changeSig(false).catch(() => sig) : sig;
      if (chat || sig2 !== sig || lastLow !== low0) { fp.reset(); changed = true; exhaustedSaid = false; sig = sig2; low0 = lastLow; }
      if (chat || (fp.exhausted() ? fp.due(FREE_PLAY_SLOW_MS) : fp.due(every))) { // after the stop: a slow look round every 10 minutes
        const streakBefore = fp.streak;
        fp.begin();
        const fsp = o.tracer.startSpan('free_play', { parent: span, attributes: { 'swarm.free_play_state': 'after_done', 'swarm.free_play_changed': changed, 'swarm.free_play_streak': streakBefore } });
        changed = false;
        const total = nodes.length, done = nodes.filter((n) => results.get(n.g.id)?.status === 'done').length;
        const text = afterDonePrompt({ goalsDone: done, goalsTotal: total, standing: await known(), ...(lastLow ? { low: lastLow } : {}), research: researchLine(), board: o.team ? await o.team.boardLine().catch(() => 'the board could not be read.') : 'you play alone; what humans said in chat is in this prompt.' });
        const out = await standCall((chat ? 'A player said something in chat (it is in this prompt): answer it first, and do what it asks if you can.\n' : '') + text, 'stand_by');
        fsp.end();
        if (out.kind === 'stopped' && out.reason !== 'max_steps') { // a stopped or failed turn is no turn without effect
          if (modelTrouble(out) && !(await modelWait(false))) await pause(MODEL_BACKOFF_MS[MODEL_BACKOFF_MS.length - 1]!); // the same back-off as the other paths; after its cap, keep waiting
          continue;
        }
        fp.record(out.messages ?? []);
        continue;
      }
      if (fp.exhausted() && !exhaustedSaid) { exhaustedSaid = true; o.tracer.startSpan('team_wait', { parent: span, attributes: { 'swarm.team_wait_reason': `all goals done; free-play turns exhausted (${fp.streak} in a row changed nothing); one slow turn every ${FREE_PLAY_SLOW_MS / 60_000} min` } }).end(); }
      await pause(o.stay?.waitMs ?? TEAM_POLL_MS);
    }
  };
  /** Stay mode, the charter is complete and has a next: one line from the first-named agent (once per stage, kept in the saved state), then the run ends and the caller moves on. */
  const advance = async (): Promise<CharterResult> => {
    const left = leftToUpkeep();
    if (left.length) o.tracer.startSpan('stage_left_to_upkeep', { parent: span, attributes: { 'swarm.left_to_upkeep': left.map((g) => `${g.id}: ${live.get(g.id)?.reason ?? 'not looked at'}`).join('; ').slice(0, 1000), 'swarm.left_count': left.length } }).end();
    const leftText = left.length ? `; left to upkeep: ${left.map((g) => `${g.title} (${live.get(g.id)?.reason ?? 'not looked at'})`).join('; ')}`.slice(0, 600) : '';
    if (!doneSaid) {
      doneSaid = true; emitLatch();
      if (!o.team || await o.team.speaksFirst().catch(() => false)) await sayLine(stageDoneLine(charter.name, charter.next!));
    }
    return { ...end('complete', `${completeText(nodes)}; next stage ${charter.next}${leftText}`), advance: charter.next! };
  };
  /** One model turn of a stay-mode wait (the chat is in the prompt). */
  const standCall = async (text: string, spanName: string): Promise<Outcome> => {
    const ss = o.tracer.startSpan(spanName, { parent: span });
    inflight = 0;
    o.filler?.setFocus(undefined);
    const out = await runModel((o.team ? `${await o.team.identityLine()}\n` : '') + text, tracer, { afterTool: async () => (killed ? 'stop' : undefined) });
    ss.end();
    costUsd += out.costUsd; inflight = 0; tasks++; steps += out.steps; lastModelAt = Date.now();
    if (out.kind === 'stopped' && out.reason !== 'max_steps' && !modelTrouble(out)) await pause(o.stay?.waitMs ?? TEAM_POLL_MS); // the budget stopped the call at once: the chat stays unheard, so do not spin
    return out;
  };

  // Stay mode: a run that would end stuck says so once (chat and board) and waits as a stand-by agent does, then tries again.
  const stuckRounds = new Map<string, number>(); // rounds per set of stuck goals, until one of the goals gets done
  const stuckDone = new Map<string, number>(); // goals done when the set was last tried
  const stuckSaid = new Set<string>();
  const stuckSaidAt = new Map<string, number>();
  const STUCK_SAY_GAP_MS = 10 * 60 * 1000;
  /** Stay mode, team: units that ended blocked or failed. They are released on the board with the reason and the agent goes on to other work; serviceParked takes them back when due. */
  type Parked = { done: number; ids: string[]; titles: string; why: string; world: string; sigs: { inbox: string; state: string } | undefined; tick: number | undefined; wall: number };
  const parked = new Map<string, Parked>();
  const MIN = (ticks: number) => ticks / 60 * 1000;
  /** What the agent knows that could end a block: the research on the screen or the HUD, the item names in the bag, and the verdicts of the goals. */
  const worldSig = (ids: string[]): string => {
    const now = { tick: 0, wall: 0 };
    const inv = memory.recall<{ name: string; count: number }[]>('inventory', 'me', now)?.value ?? [];
    const tech = memory.recall<{ current: { name: string } | null; researched?: string[] }>('technologies', 'me', now)?.value;
    const hud = memory.recall<{ name: string } | null>('research', 'me', now)?.value;
    return JSON.stringify([inv.filter((s) => s.count > 0).map((s) => s.name).sort(), tech?.researched?.length ?? 0, tech?.current?.name ?? '', hud?.name ?? '', ids.map((i) => results.get(i)?.status ?? '')]);
  };
  /** One line for the trace: what a wait is for (the blocked units and why, the research under way). */
  const waitNote = (): string => {
    if (!parked.size) return '';
    const hud = memory.recall<{ name: string; progress?: number } | null>('research', 'me', { tick: 0, wall: 0 })?.value;
    return `; blocked: ${[...parked].map(([id, p]) => `${id} (${p.why.replace(/\s+/g, ' ').slice(0, 80)})`).join(', ')}${hud ? `; research ${hud.name} at ${Math.round((hud.progress ?? 0) * 100)}%` : ''}; retry within ${STUCK_RETRY_TICKS / 3600} minutes or when the board, the research or the bag changes`;
  };
  /** Counts one round on a set of stuck goals. Without a team a goal done since the last count starts over; a team unit's rounds start over only by a change that concerns it (serviceParked) or a chat line. */
  const countRound = (key: string, resetOnDone = !o.team): number => {
    const doneNow = doneCount(results);
    if (resetOnDone && (stuckDone.get(key) ?? doneNow) < doneNow) { stuckRounds.set(key, 0); stuckSaid.clear(); }
    stuckDone.set(key, doneNow);
    const round = (stuckRounds.get(key) ?? 0) + 1;
    stuckRounds.set(key, round);
    return round;
  };
  const gameTick = async (): Promise<number | undefined> => { try { return await o.clock.tick(); } catch { return undefined; } };
  /** One line in game chat (directly, no model turn, so no human line is swallowed) and on the board. */
  const sayLine = async (line: string): Promise<void> => {
    try { await o.stay?.say?.(line); } catch { /* the board line stays */ }
    try { await o.team?.tell(line); } catch { /* the log line stays */ }
  };
  /** Ids in a reason become the goal's title: what is typed in chat is for people. */
  const idTitles = (): Map<string, string> => new Map(nodes.map((n) => [n.g.id, n.g.title]));
  const stuckLine = (titles: string, why: string): string => stuckParkedLine(titles, plainWords(why, idTitles()));
  const tellOnce = async (key: string, line: string): Promise<void> => {
    if (stuckSaid.has(key)) return;
    const last = stuckSaidAt.get(key);
    if (last !== undefined && !key.endsWith('|retired') && Date.now() - last < STUCK_SAY_GAP_MS) return; // the same goal is not announced again within 10 minutes
    stuckSaid.add(key);
    stuckSaidAt.set(key, Date.now());
    o.tracer.startSpan('stuck_said', { parent: span, attributes: { 'swarm.stuck_line': line } }).end();
    await sayLine(line);
  };
  /**
   * Stay mode: the run would end stuck on these goals. Says it once, does upkeep, and returns when a retry is due: 2 game minutes (until the
   * rounds are used up), a board request or message for this agent (until the rounds are used up), a state change of the stuck unit or of a
   * unit it waits for, or a change of the research or the bag (MAX_PARK_ROUNDS); at most one such early retry per EARLY_RETRY_TICKS. A chat line is answered at once by its own model turn whatever the
   * limit; it gives the rounds back, and the goals are retried only when that turn did more than answer. After MAX_STUCK_ROUNDS rounds without a
   * goal getting done it says so once and then returns only for a state change, which counts as a round and does not give the rounds back (only
   * a chat line does). The caller resets the counters of the goals.
   */
  let lastEarly: { tick?: number; wall: number } | undefined;
  const earlyOk = async (): Promise<boolean> => {
    if (!lastEarly) return true;
    const t = await gameTick();
    return t !== undefined && lastEarly.tick !== undefined ? t - lastEarly.tick >= EARLY_RETRY_TICKS : Date.now() - lastEarly.wall >= EARLY_RETRY_TICKS / 60 * 1000;
  };
  const markEarly = async (): Promise<void> => { const t = await gameTick(); lastEarly = { ...(t !== undefined ? { tick: t } : {}), wall: Date.now() }; };
  const stuckStay = async (ids: string[], titles: string, why: string, quiet = false): Promise<void> => {
    const key = [...ids].sort().join(',');
    const round = countRound(key);
    const retired = round >= MAX_STUCK_ROUNDS;
    if (retired) await tellOnce(`${key}|retired`, retiredLine(titles, MAX_STUCK_ROUNDS));
    else if (!quiet) await tellOnce(key, stuckAgainLine(titles, plainWords(why, idTitles())));
    const sig0 = await o.team?.wakeSigs(ids).catch(() => undefined);
    const world0 = worldSig(ids);
    const t0 = await gameTick(), w0 = Date.now();
    let lastWorld = t0 ?? 0, endedBy = 'killed';
    // A wait for game time: one span names what it is for, so a reviewer reads "waiting for research automation" and not a bare wait.
    const ws = o.tracer.startSpan('stuck_wait', { parent: span, attributes: { 'swarm.wait_reason': `waiting, nothing else to do: ${why.replace(/\s+/g, ' ').slice(0, 160)}${waitNote()}`.slice(0, 500), 'swarm.wait_for': key, 'swarm.stuck_round': round } });
    try {
      for (;;) {
        if (killed) return;
        try { if (o.upkeep) await o.upkeep.step({ boundary: true }); } catch { /* upkeep reports to the model only */ }
        if (await o.stay?.chatWaiting?.().catch(() => false)) { // a human line always gets its model turn at once: the 2-minute limit is for board and state events only
          const out = await standCall('You are stuck on part of the charter. A player said something in chat (it is in this prompt): answer it, and do what it asks if you can. Then call finish_task with status done and a short reason.', 'stuck_chat');
          stuckRounds.set(key, 0); stuckSaid.delete(`${key}|retired`); for (const id of ids) if (parked.has(id)) { stuckRounds.set(id, 0); stuckSaid.delete(`${id}|retired`); } // a person asked again: three more rounds, and the stop is said again
          if (out.steps > 1) { await markEarly(); endedBy = 'chat'; return; } // it did something besides answering (a step beyond finish_task): the stuck goals get a fresh start. A chat turn is not a round and spends no look turns
        }
        if (o.team && sig0) {
          const now = await o.team.wakeSigs(ids).catch(() => sig0);
          if ((now.state !== sig0.state || (!retired && now.inbox !== sig0.inbox)) && await earlyOk()) { await markEarly(); endedBy = 'board'; return; }
        }
        // The research finished or the missing item reached the bag (what the agent already knows): retry, at most once per PARK_RETRY_TICKS and MAX_PARK_ROUNDS times.
        if (round < MAX_PARK_ROUNDS && worldSig(ids) !== world0) {
          const t = await gameTick();
          if (t !== undefined ? t - lastWorld >= PARK_RETRY_TICKS : Date.now() - w0 >= MIN(PARK_RETRY_TICKS)) { endedBy = 'world'; return; }
        }
        if (!retired) { const t = await gameTick(); if (t !== undefined && t0 !== undefined ? t - t0 >= STUCK_RETRY_TICKS : Date.now() - w0 >= MIN(STUCK_RETRY_TICKS)) { endedBy = 'timer'; return; } }
        await pause(Math.min(o.stay?.waitMs ?? TEAM_POLL_MS, 30_000));
      }
    } finally { ws.setAttributes({ 'swarm.wait_ended_by': endedBy, 'swarm.wait_ms': Date.now() - w0 }); ws.end(); }
  };
  /**
   * Stay mode, team: the unit ended blocked or failed. It is failed on the board with the reason (the partner sees why and may help; its claims
   * go back), the stuck line is said once, and the agent goes on at once: assign() gives it another unit, a help turn or, when nothing is left,
   * the wait of stuckStay. serviceParked takes the unit back when its condition may have changed.
   */
  const stuckOnUnit = async (unit: Unit | undefined, ids: string[], titles: string, why: string): Promise<void> => {
    if (!(o.team && unit)) { await stuckStay(ids, titles, why); return; }
    try { await o.team.fail(unit, `${ids.join(', ')}: ${why}`.slice(0, 200)); } catch { /* the board line stays */ }
    const sigs = await o.team.wakeSigs(ids).catch(() => undefined);
    parked.set(unit.id, { done: doneCount(results), ids, titles, why, world: worldSig(ids), sigs, tick: await gameTick(), wall: Date.now() });
    o.tracer.startSpan('team_park', { parent: span, attributes: { 'swarm.park_unit': unit.id, 'swarm.park_reason': why.replace(/\s+/g, ' ').slice(0, 300), 'swarm.parked': parked.size } }).end();
    // No chat line here: while there is other work the board entry with the reason is enough; sayParked says it when the agent is about to wait.
  };
  /** The agent has nothing else to do because of the parked units: each says once in chat what it is stuck on. */
  const sayParked = async (): Promise<void> => { for (const [uid, p] of [...parked]) await tellOnce(uid, stuckLine(p.titles, p.why)); };
  /**
   * Before every team turn: a parked unit is taken back when something that concerns it changed (the board or the inbox moved, the research or
   * the bag changed: at most once per PARK_RETRY_TICKS, MAX_PARK_ROUNDS rounds, then the rounds start over at most once per RESET_ROUNDS_TICKS)
   * or STUCK_RETRY_TICKS passed with nothing changed (MAX_STUCK_ROUNDS rounds, then it stays parked). A goal done elsewhere does not start the
   * rounds over: it gives one extra single-attempt round per PROGRESS_RETRY_TICKS. A change gets a full set of attempts, the other two get one.
   */
  const resetAt = new Map<string, { tick?: number; wall: number }>();
  const serviceParked = async (): Promise<void> => {
    if (!o.team || killed || !parked.size) return;
    const t = await gameTick();
    for (const [uid, p] of [...parked]) {
      const ageMs = t !== undefined && p.tick !== undefined ? MIN(t - p.tick) : Date.now() - p.wall;
      const sigs = await o.team.wakeSigs(p.ids).catch(() => undefined);
      const moved = worldSig(p.ids) !== p.world ? 'the research or the bag changed' : sigs && p.sigs && (sigs.state !== p.sigs.state || sigs.inbox !== p.sigs.inbox) ? 'the board changed' : '';
      const aged = ageMs >= MIN(STUCK_RETRY_TICKS);
      const progress = doneCount(results) > p.done && ageMs >= MIN(PROGRESS_RETRY_TICKS);
      let rounds = stuckRounds.get(uid) ?? 0;
      let kind: 'moved' | 'timer' | 'progress' | '' = '';
      if (moved && ageMs >= MIN(PARK_RETRY_TICKS)) {
        const r0 = resetAt.get(uid);
        if (rounds >= MAX_PARK_ROUNDS && (!r0 || (t !== undefined && r0.tick !== undefined ? MIN(t - r0.tick) : Date.now() - r0.wall) >= MIN(RESET_ROUNDS_TICKS))) {
          rounds = 0; stuckRounds.set(uid, 0); stuckSaid.delete(`${uid}|retired`); resetAt.set(uid, { ...(t !== undefined ? { tick: t } : {}), wall: Date.now() });
        }
        if (rounds < MAX_PARK_ROUNDS) kind = 'moved';
      }
      if (!kind && !moved && aged) {
        if (rounds < MAX_STUCK_ROUNDS) kind = 'timer';
        else await tellOnce(`${uid}|retired`, retiredLine(p.titles, MAX_STUCK_ROUNDS));
      }
      if (!kind && progress) kind = 'progress';
      if (!kind) continue;
      if (kind !== 'progress') countRound(uid, false);
      parked.delete(uid);
      const why = kind === 'moved' ? moved : kind === 'progress' ? 'a goal got done elsewhere' : `${STUCK_RETRY_TICKS / 3600} minutes passed`;
      const back = await o.team.retryFailed([uid], true, `retry: ${why}`).catch(() => [] as string[]);
      if (!back.length) continue; // the partner took it, or it is not failed any more
      const u = o.team.units.find((x) => x.id === uid);
      for (const g of u ? tasksOf(u.goal) : []) {
        if (kind === 'moved') { attempts.delete(g.id); reports.delete(g.id); blockedBy.delete(g.id); lookTurns.delete(g.id); }
        else { attempts.set(g.id, Math.max(0, maxAttempts - 1)); lookTurns.set(g.id, MAX_LOOK_TURNS - 1); }
      }
      o.tracer.startSpan('team_retry', { parent: span, attributes: { 'swarm.team_retried': back.join(','), 'swarm.retry_reason': why, 'swarm.stuck_round': rounds + 1 } }).end();
    }
  };
  /** The failed units of the board: after the wait this agent takes them back (also the partner's, nothing else is left), with fresh counters. */
  const retryFailedUnits = async (ids: string[]): Promise<void> => {
    if (!o.team || killed) return;
    const back = await o.team.retryFailed(ids, false).catch(() => [] as string[]);
    for (const id of back) {
      parked.delete(id);
      const u = o.team.units.find((x) => x.id === id);
      for (const g of u ? tasksOf(u.goal) : []) { attempts.delete(g.id); reports.delete(g.id); blockedBy.delete(g.id); lookTurns.delete(g.id); }
    }
    if (back.length) o.tracer.startSpan('team_retry', { parent: span, attributes: { 'swarm.team_retried': back.join(',') } }).end();
  };
  /**
   * Stay mode, a model call stopped on a provider error or a model-call timeout: waits (upkeep keeps running, no model call) with a backoff of
   * 30 s, 60 s, 120 s, then 120 s again, and says so in chat once. The retry is the real task call (there is no probe call), so it offers a waiting
   * chat line to the Ears poll and a failure counts toward its drop after 3 offers; fixing that needs a change in ears.ts (not done here). Returns false when 15 minutes passed without a successful call: the run ends as today.
   */
  const modelWait = async (chatBreaks = true): Promise<boolean> => {
    if (!down) { down = { wall: Date.now(), ms: 0, step: 0 }; await sayLine(MODEL_DOWN_LINE); }
    if (Math.max(Date.now() - down.wall, down.ms) >= MODEL_DOWN_MAX_MS) return false;
    const wait = MODEL_BACKOFF_MS[Math.min(down.step++, MODEL_BACKOFF_MS.length - 1)]!;
    for (let waited = 0; waited < wait && !killed; waited += TEAM_POLL_MS) {
      try { if (o.upkeep) await o.upkeep.step({ boundary: true }); } catch { /* upkeep reports to the model only */ }
      if (chatBreaks && await o.stay?.chatWaiting?.().catch(() => false)) break; // a person wrote: try now (the stand-by passes false: its waiting line would end every wait at once)
      await pause(o.stay?.waitMs ?? TEAM_POLL_MS);
      down.ms += TEAM_POLL_MS;
    }
    return true;
  };

  const LOST_CHECK_MS = 10_000; // the takeover check after a tool runs at most this often
  let lastModelAt = Date.now();
  let lastLow: string | undefined; // the last line the upkeep rung said (what runs low), for the free-play prompt
  let lastIdleWhy: string | undefined; // the last stand-by reason put on a wait span
  /**
   * An agent that sits without a model call (nothing to help with, nothing to take) still wakes at once for a chat line from a human, and in
   * stay mode every helpEveryMs: the same wake-ups as the stand-by. Returns whether it ran a model turn (the chat is in the prompt, as in any
   * other turn).
   */
  const wakeTurn = async (where: string): Promise<boolean> => {
    if (killed || !o.stay) return false;
    const chat = await o.stay.chatWaiting?.().catch(() => false);
    if (!chat && Date.now() - lastModelAt < (o.stay.helpEveryMs ?? STAND_BY_MS)) return false;
    const ws = o.tracer.startSpan('team_wake', { parent: span, attributes: { 'swarm.team_wake_where': where, 'swarm.team_wake_reason': chat ? 'chat' : 'timer' } });
    inflight = 0;
    o.filler?.setFocus(undefined);
    const out = await runModel(`${await o.team!.identityLine()}\n${chat ? 'A player said something in chat (it is in this prompt): answer it, and do what it asks if you can.' : 'Look at the base and the board.'} You have no part of your own to take now: if nothing is asked, keep your machines fuelled and do one useful thing for your partner. Then call finish_task with status done and a short reason.`, tracer, { afterTool: async () => (killed ? 'stop' : undefined) });
    ws.end();
    if (chat) for (const id of parked.keys()) { stuckRounds.set(id, 0); stuckSaid.delete(`${id}|retired`); } // a person spoke: the parked units get their rounds back
    costUsd += out.costUsd; inflight = 0; tasks++; steps += out.steps; lastModelAt = Date.now(); teamWaitMs = 0;
    if (out.kind === 'stopped' && out.reason !== 'max_steps') await pause(TEAM_POLL_MS); // the budget stopped the call at once: the chat stays unheard, so do not spin
    return true;
  };

  const stopBeat = o.team ? o.team.startHeartbeat() : () => {}; // a sign of life every 45 s from an unref'd timer: no long awaited tool can starve it
  let lostLine: string | undefined; // set when a teammate took over the unit this agent is working
  let lostCheckAt = 0;
  o.team?.enableIdleWork(!!o.stay); // stay mode: an absent teammate's unit is taken over and idle time is work ahead; an evaluation run does neither
  const body = async (): Promise<CharterResult> => { try {
    await deadNow(); // the first read: the body this run starts with, so a death later shows as a new one (a run that starts dead recovers first)
    results = await check();
    await replan('start');
    if (o.planner && !nodes.length) return end('stopped', `planner: the start plan gave no goals (${planFail ?? 'not asked'})`, 'planner'); // an intent charter has no tree of its own
    newMilestones();
    for (;;) {
      if (killed) return await killedResult;
      if (o.planner) await replan(o.planner.ownerChanged() ? 'owner_instruction' : 'tick');
      let goal: Goal | undefined;
      let unit: Unit | undefined;
      let lookVerdict: Verdict | undefined; // the fresh verdict of a goal the latch calls done but a look must settle
      if (o.team) {
        let turn: Awaited<ReturnType<Team['assign']>>;
        try { await serviceParked(); } catch { /* the next turn tries again */ }
        try { turn = await o.team.assign(results, stageView(results)); const sig = o.team.toldSig(); if (sig !== toldSeen) { toldSeen = sig; results = await check(); } } catch (e) { turn = { kind: 'wait', reason: `the board could not be read (${(e instanceof Error ? e.message : String(e)).slice(0, 100)})` }; } // a wait, which has its own cap
        if (turn.kind === 'work' && turn.tookOver) o.tracer.startSpan('team_takeover', { parent: span, attributes: { 'swarm.team_takeover': turn.tookOver.slice(0, 300), 'swarm.team_takeover_unit': turn.unit.id } }).end();
        if (turn.kind === 'wait') {
          if (await wakeTurn('wait')) { results = await check(); continue; }
          // Stay mode, team: the unit needs time. The waited goal is re-checked every WAIT_RECHECK_MS; after WAIT_WORK_AFTER_MS of standing a teammate's request, then a free-play turn (state waiting), takes the time.
          if (o.stay && !killed) {
            waitSinceCheck += TEAM_POLL_MS;
            if (waitSinceCheck >= WAIT_RECHECK_MS) { waitSinceCheck = 0; results = await check(true); continue; }
            if (teamWaitMs >= WAIT_WORK_AFTER_MS) {
              const wt = await o.team.waitTurn(turn.reason, stageView(results), MAX_HELP_TURNS, lastLow);
              if (wt.kind === 'model') {
                teamWaitMs = 0; waitSinceCheck = 0; helpTurns++; lastModelAt = Date.now(); lastIdleWhy = undefined;
                const ws = o.tracer.startSpan('team_help', { parent: span, attributes: { 'swarm.team_help_job': wt.job, 'swarm.team_help_turn': helpTurns, 'swarm.team_help_waiting': true } });
                if (wt.free) o.tracer.startSpan('free_play', { parent: ws, attributes: { 'swarm.free_play_state': wt.free.state ?? 'waiting', 'swarm.free_play_changed': wt.free.changed, 'swarm.free_play_streak': wt.free.streak } }).end();
                let stepW = 0;
                inflight = 0;
                o.filler?.setFocus(undefined);
                const out = await runModel(wt.text, tracer, { afterTool: async () => (killed ? 'stop' : undefined), beforeStep: async (signal) => {
                  if (!o.upkeep || killed) return;
                  try { const line = (await o.upkeep.step({ boundary: stepW++ === 0, ...(signal ? { signal } : {}) }))?.line; if (line) lastLow = line; return line; } catch { return undefined; }
                } });
                ws.end();
                try { await wt.done?.({ messages: out.messages }); } catch { /* the mark lapses by itself */ }
                costUsd += out.costUsd; inflight = 0; tasks++; steps += out.steps;
                if (killed) return await killedResult;
                if (out.kind === 'stopped' && out.reason !== 'max_steps') { if (modelTrouble(out) && await modelWait()) { results = await check(); continue; } return end('stopped', `${out.reason}: ${out.detail}`, out.reason); }
                results = await check();
                continue;
              }
            }
          }
          const t0 = Date.now();
          const w = o.tracer.startSpan('team_wait', { parent: span, attributes: { 'swarm.team_wait_reason': `${turn.reason}${waitNote()}`.slice(0, 500) } });
          teamWaitMs += TEAM_POLL_MS;
          w.setAttributes({ 'swarm.team_wait_ms_total': teamWaitMs });
          await sayParked();
          if (teamWaitMs > MAX_TEAM_WAIT_MS && !o.stay) { w.end(); return end('stuck', `team: nothing to take for ${Math.round(MAX_TEAM_WAIT_MS / 60000)} minutes (${turn.reason})`); }
          try { if (o.upkeep && !killed) await o.upkeep.step({ boundary: true }); } catch { /* upkeep reports to the model only */ }
          await (o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(Math.max(0, TEAM_POLL_MS - (Date.now() - t0)));
          w.end();
          continue;
        }
        if (turn.kind === 'end' && turn.failed.length) {
          if (o.stay && !killed) { // nothing else is open or held: wait in short slices (stuckStay), and take the failed units back when due
            const titles = turn.failed.map((id) => parked.get(id)?.titles).filter(Boolean).join('; ') || nodes.filter((n) => !n.later && n.g.check && results.get(n.g.id)?.status !== 'done').slice(0, 1).map((n) => n.g.title).join('') || 'the current work';
            await sayParked();
            await stuckStay(turn.failed, titles, turn.failed.map((id) => parked.get(id)?.why).filter(Boolean).join('; ') || nodes.filter((n) => !n.later && n.g.check && results.get(n.g.id)?.status !== 'done').slice(0, 1).map((n) => results.get(n.g.id)?.reason ?? '').join(''), parked.size > 0);
            await retryFailedUnits(turn.failed); results = await check(); continue;
          }
          return end('stuck', `team: unit(s) failed: ${turn.failed.join(', ')}`);
        }
        if (turn.kind === 'help') {
          const ht = await o.team.helpTurn(turn.unit, turn.partner, stageView(results), MAX_HELP_TURNS, await o.clock.tick(), lastLow);
          for (const n of o.team.takeNotices()) o.tracer.startSpan('team_note', { parent: span, attributes: { 'swarm.team_note': n.slice(0, 500) } }).end();
          if (ht.kind === 'idle') { // nothing is asked and nothing to do: no model call, unless a chat line or the stay timer wakes it; the stuck clock runs only now
            try { if (o.upkeep && !killed) { const u = await o.upkeep.step({ boundary: true }); if (u?.line) lastLow = u.line; } } catch { /* upkeep reports to the model only */ }
            if (await wakeTurn('help')) { results = await check(); continue; }
            teamWaitMs += TEAM_POLL_MS;
            await sayParked();
            if (teamWaitMs > MAX_TEAM_WAIT_MS && !o.stay) return end('stuck', `team: nothing to take for ${Math.round(MAX_TEAM_WAIT_MS / 60000)} minutes (helping ${turn.unit.id})`);
            if (ht.reason || parked.size) { const why = `${ht.reason ?? `nothing to help ${turn.partner} with`}${waitNote()}`.slice(0, 500); // the wait span says why: a trace reader sees who holds what and whether the free-play turns are spent
            if (why !== lastIdleWhy) { lastIdleWhy = why; o.tracer.startSpan('team_wait', { parent: span, attributes: { 'swarm.team_wait_reason': why, 'swarm.team_wait_ms_total': teamWaitMs } }).end(); } }
            await (o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(TEAM_POLL_MS);
            continue;
          }
          helpTurns++; teamWaitMs = 0; lastModelAt = Date.now(); lastIdleWhy = undefined;
          const hs = o.tracer.startSpan('team_help', { parent: span, attributes: { 'swarm.team_help_unit': turn.unit.id, 'swarm.team_help_job': ht.job, 'swarm.team_help_turn': helpTurns } });
          if (ht.free) o.tracer.startSpan('free_play', { parent: hs, attributes: { 'swarm.free_play_state': 'idle', 'swarm.free_play_changed': ht.free.changed, 'swarm.free_play_streak': ht.free.streak } }).end();
          let stepH = 0;
          inflight = 0;
          o.filler?.setFocus(undefined); // helping the partner: no goal of mine to fill a wait with
          const out = await runModel(ht.text, tracer, { afterTool: async () => (killed ? 'stop' : undefined), beforeStep: async (signal) => {
            if (!o.upkeep || killed) return;
            try { const line = (await o.upkeep.step({ boundary: stepH++ === 0, ...(signal ? { signal } : {}) }))?.line; if (line) lastLow = line; return line; } catch { return undefined; }
          } });
          hs.end();
          try { await ht.done?.({ messages: out.messages }); } catch { /* the mark lapses by itself */ }
          costUsd += out.costUsd; inflight = 0; tasks++; steps += out.steps;
          if (killed) return await killedResult;
          if (out.kind === 'stopped' && out.reason !== 'max_steps') { if (o.stay && modelTrouble(out) && await modelWait()) { results = await check(); continue; } return end('stopped', `${out.reason}: ${out.detail}`, out.reason); }
          results = await check();
          continue;
        }
        if (turn.kind === 'work') {
          unit = turn.unit; teamWaitMs = 0;
          goal = next({ ...charter, goals: [o.team.goalOf(unit)] }, results);
          if (!goal) {
            // No open goal but the unit is not done: a goal of it is unknown (its look is stale or missing). Look, as the unknown goal names.
            const view = stageView(results);
            const unk = unknownIn(unit.goal, view);
            const fresh = unk.find((g) => (lookTurns.get(g.id) ?? 0) < MAX_LOOK_TURNS);
            if (fresh) { lookTurns.set(fresh.id, (lookTurns.get(fresh.id) ?? 0) + 1); goal = fresh; lookVerdict = view.get(goal.id); }
            else if (o.stay && !killed && (unk.length || idleTurns + 1 > 3)) {
              await stuckOnUnit(unit, unk.length ? unk.map((g) => g.id) : [unit.id], unk.length ? unk.map((g) => g.title).join('; ') : unit.title, unk.length ? `I cannot confirm it: ${view.get(unk[0]!.id)?.reason}` : 'nothing to do');
              for (const g of unk) lookTurns.delete(g.id);
              idleTurns = 0; results = await check();
              continue;
            }
            else if (unk.length || ++idleTurns > 3) return end('stuck', `team: unit ${unit.id} has no goal left but is not done${unk.length ? ` (still unknown after ${MAX_LOOK_TURNS} look turns each: ${unk.map((g) => `${g.id}: ${view.get(g.id)?.reason}`).join('; ').slice(0, 300)})` : ''}`);
            else continue;
          } else idleTurns = 0;
        }
      } else goal = next(charter, results);
      const final = !goal;
      if (!final) allDoneAt = undefined; // real work again (a structural goal re-opened): the 6 minute clock counts from the next all-done
      if (!goal) {
        await finalSequence();
        if (killed) return await killedResult;
        const nowMs = o.team?.now() ?? Date.now();
        allDoneAt ??= nowMs;
        const passS = Math.round((nowMs - allDoneAt) / 1000);
        const stillOpen = blocking().map((g) => `${g.id}: ${live.get(g.id)?.reason ?? 'not looked at'}`);
        // A team run is complete only when its own fresh final verdicts hold and every owner of a shared unit has a fresh verdict that holds too;
        // otherwise it is partial and names what is open. The "true right now" checks were tried once above and are not looped on.
        if (o.team) {
          const c = await o.team.completion(blocking().map((g) => g.id));
          if (o.stay && charter.next) o.tracer.startSpan('stage_final_pass', { parent: span, attributes: { 'swarm.stage_open': stillOpen.join('; ').slice(0, 1000), 'swarm.stage_waiting': c.waiting.join('; ').slice(0, 1000), 'swarm.stage_left_to_upkeep': leftToUpkeep().map((g) => g.id).join(','), 'swarm.stage_seconds': passS } }).end();
          if ((c.open.length || c.waiting.length) && o.stay && passS * 1000 >= STAGE_BOUND_MS && !boundSaid) {
            boundSaid = true;
            const titled = (id: string) => nodes.find((n) => n.g.id === id)?.g.title ?? id;
            const openText = [...blocking().map((g) => `${g.title}: ${live.get(g.id)?.reason ?? 'not looked at'}`), ...c.waiting.map((w) => w.replace(/^[^:]+(?=: )/, titled))];
            const line = `Stage end not closed ${Math.round(passS / 60)} min after every goal read done. Still open: ${openText.join('; ') || 'nothing listed'}.`.slice(0, 600);
            o.tracer.startSpan('stage_final_pass', { parent: span, attributes: { 'swarm.stage_bound': line, 'swarm.stage_seconds': passS } }).end();
            try { await o.team.tell(line); } catch { /* the span keeps it */ }
          }
          if (!c.open.length && !c.waiting.length) {
            if (!o.stay) return end('complete', completeText(nodes));
            if (charter.next) return await advance();
            await standBy();
            if (killed) return await killedResult;
            results = await check();
            continue;
          }
          if (o.stay && !killed) { // not proven now: the units go back to open and are worked again; or the partner's verdict is awaited
            const back = reopens < MAX_REOPENS ? await o.team.reopen(c.open) : [];
            if (back.length) { reopens++; o.tracer.startSpan('team_reopen', { parent: span, attributes: { 'swarm.team_reopened': back.join(','), 'swarm.team_reopens': reopens } }).end(); }
            else { try { if (o.upkeep) await o.upkeep.step({ boundary: true }); } catch { /* reported to the model only */ } await pause(o.stay?.waitMs ?? 30_000); }
            results = await check();
            continue;
          }
          return end('partial', `${completeText(nodes)}; team: every unit done on the board but not proven now. Open goals: ${c.open.join(', ') || 'none'}${c.waiting.length ? `; waiting for the partner's verdict: ${c.waiting.join('; ')}` : ''}`);
        }
        if (o.stay && charter.next) o.tracer.startSpan('stage_final_pass', { parent: span, attributes: { 'swarm.stage_open': stillOpen.join('; ').slice(0, 1000), 'swarm.stage_left_to_upkeep': leftToUpkeep().map((g) => g.id).join(','), 'swarm.stage_seconds': passS } }).end();
        if (!blocking().length) {
          if (!o.stay) return end('complete', completeText(nodes));
          if (charter.next) return await advance();
          await standBy();
          if (killed) return await killedResult;
          results = await check();
          continue;
        }
        goal = finalGoal;
      }
      const n = attempts.get(goal.id) ?? 0;
      if (!lookVerdict && n >= (final ? (o.limits?.maxFinalAttempts ?? MAX_FINAL_ATTEMPTS) : maxAttempts)) {
        if (goal.id !== FINAL && await replan('attempts_exhausted', goal.id)) continue;
        if (o.team && unit && !o.stay) { await o.team.fail(unit, `${goal.id}: ${blockedBy.get(goal.id) ?? reports.get(goal.id) ?? 'not done'}`.slice(0, 200)); attempts.delete(goal.id); continue; }
        if (o.stay && !killed) {
          await stuckOnUnit(unit, [goal.id], goal.title, blockedBy.get(goal.id) || reports.get(goal.id) || 'the last attempt ended without a report');
          attempts.delete(goal.id); reports.delete(goal.id); blockedBy.delete(goal.id);
          results = await check();
          continue;
        }
        if (blockedBy.has(goal.id)) return end('blocked', `${goal.id}: ${blockedBy.get(goal.id)} (declared blocked in ${n} attempts)`);
        return end('stuck', `${goal.id} not done after ${n} attempts; last report: ${reports.get(goal.id) || 'the last attempt ended without a report'}`);
      }
      const staleBefore = lookVerdict ? (await hoverFor(goal, lookVerdict)).length : 0; // machines this look turn is to look at
      const hint = final ? undefined : o.planner?.hint(goal.id);
      const idLine = o.team ? `${await o.team.identityLine()}\n` : ''; // every prompt of a team agent starts with who it is
      const text = idLine + (final ? finalText(await known()) : goalText(charter, goal, lookVerdict ?? results.get(goal.id), reports.get(goal.id), outline(results), { ...(o.team && unit ? { team: await o.team.promptLines(unit) } : {}), known: await known(), hover: await hoverFor(goal, lookVerdict ?? results.get(goal.id)), refuel: burnerGoal(goal) })
        + (hint ? `\nThe planner chose this goal now because: ${hint.reason}${hint.playbooks.length ? ` (playbooks that apply: ${hint.playbooks.join(', ')})` : ''}.` : '')) + await deathText();
      let stepNo = 0;
      /** The upkeep rung: before a model step, and as a filler of wait_until. The line is what the model is told. */
      const upkeepNow = async (boundary: boolean, signal: AbortSignal | undefined, withWatch: boolean): Promise<{ line: string; ran: boolean; ok: boolean } | undefined> => {
        if (!o.upkeep || killed) return undefined;
        try {
          const watch = withWatch ? await watchSpec(final ? finalsOpen() : [goal!]) : undefined;
          const r = await o.upkeep.step({ boundary, ...(signal ? { signal } : {}), ...(watch ? { watch } : {}) });
          if (!r) return undefined;
          if (r.ran && !r.watch) upkeepRounds++;
          if (r.watch) watchRounds++;
          o.tracer.startSpan('upkeep', { parent: span, attributes: { 'swarm.upkeep_ran': r.ran, 'swarm.upkeep_ok': r.ok, 'swarm.upkeep_line': r.line.slice(0, 600), 'swarm.upkeep_round': upkeepRounds, 'swarm.watch': !!r.watch, 'swarm.watch_round': watchRounds } }).end();
          if (!r.watch) return { line: r.line, ran: r.ran, ok: r.ok };
          // The tour made fresh facts: sample the window now, so the check reads them even when the model does not look.
          const v = await check(true);
          const now = final ? finalsOpen().length === 0 : v.get(goal!.id)?.status === 'done';
          return { line: now ? `${r.line} The check for this goal now reads done: finish_task.` : r.line, ran: r.ran, ok: r.ok };
        } catch (e) { // reported to the model, never thrown
          return { line: `Fuel upkeep failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300), ran: true, ok: false };
        }
      };
      // What wait_until may fill its time with: the open goals' checks, a watch round when a sustained goal is open, upkeep as the driver runs it.
      o.filler?.setFocus(async () => {
        const watch = await watchSpec(final ? finalsOpen() : [goal!]);
        return { checks: (final ? finalsOpen() : nodes.filter((n) => !n.later && !latched.has(n.g.id)).map((n) => n.g)).flatMap((g) => (g.check ? [g.check] : [])),
          ...(watch ? { watch: { machines: watch.machines } } : {}), upkeep: (s) => upkeepNow(true, s.signal, s.watch), tracer };
      });
      const hooks: TaskHooks = { beforeStep: async (signal) => (await upkeepNow(stepNo++ === 0, signal, true))?.line, afterTool: async (tool) => {
        if (killed) return 'stop';
        if (o.team && unit && !final && Date.now() - lostCheckAt >= LOST_CHECK_MS) { // a teammate took this unit over meanwhile: end the turn, no finish_task
          lostCheckAt = Date.now();
          try { lostLine = await o.team.lostTo(unit); } catch { /* the next tool asks again */ }
          if (lostLine) return 'stop';
        }
        if (!tool.startsWith('look_')) return; // only a look adds a fact
        const r = await check(true);
        return (final ? finalsOpen().length === 0 : r.get(goal!.id)?.status === 'done') ? 'stop' : undefined;
      } };
      inflight = 0;
      const out = await runModel(text, tracer, hooks);
      costUsd += out.costUsd; inflight = 0; // also when killed meanwhile: the task did return its total
      if (killed) return await killedResult;
      if (!lostLine && o.team && unit && !final) { try { lostLine = await o.team.lostTo(unit); } catch { /* no verdict on it either way */ } }
      if (lostLine) { // the unit is another agent's now: no claim, no attempt, no verdict for it; back to assign
        o.tracer.startSpan('team_lost', { parent: span, attributes: { 'swarm.team_lost': lostLine.slice(0, 300), 'swarm.team_lost_unit': unit?.id ?? '' } }).end();
        lostLine = undefined; tasks++; steps += out.steps; lastModelAt = Date.now();
        results = await check();
        continue;
      }
      tasks++; steps += out.steps; teamWaitMs = 0; lastModelAt = Date.now();
      if (diedReason) { // the character died during the task: not an attempt; the unit is released with the reason and the agent goes on after the respawn
        const why = diedReason;
        if (lookVerdict) lookTurns.set(goal.id, Math.max(0, (lookTurns.get(goal.id) ?? 1) - 1)); else attempts.set(goal.id, n);
        results = await check();
        if (o.stay && o.team && unit && goal.id !== FINAL) {
          await stuckOnUnit(unit, [goal.id], goal.title, why);
          attempts.delete(goal.id); reports.delete(goal.id); blockedBy.delete(goal.id);
          results = await check();
        } else reports.set(goal.id, why.slice(0, REPORT_CHARS));
        continue;
      }
      if (!lookVerdict) attempts.set(goal.id, n + 1); // a look turn is bounded by MAX_LOOK_TURNS alone
      blockedBy.delete(goal.id);
      results = await check(); // after every task, so a claim is recorded next to what the checks say
      if (lookVerdict && staleBefore) {
        // A look turn that looked at some of the stale machines but not all is not used up: the next one names what is left.
        const fresh = reported(results).get(goal.id), left = fresh?.status === 'unknown' ? await hoverFor(goal, fresh) : [];
        const refunded = lookRefunds.get(goal.id) ?? 0;
        if (left.length && left.length < staleBefore && refunded < MAX_LOOK_REFUNDS) { lookRefunds.set(goal.id, refunded + 1); lookTurns.set(goal.id, Math.max(0, (lookTurns.get(goal.id) ?? 1) - 1)); }
      }
      if (o.planner) outcomes.push({ goal: goal.id, status: out.kind === 'stopped' ? 'capped' : out.claim ? out.claim.status : 'ended', reason: (out.kind === 'stopped' ? `stopped: ${out.detail}` : out.claim ? out.claim.reason : out.text).replace(/\s+/g, ' ').slice(0, 300) });
      if (out.kind === 'done' && newMilestones().length) await replan('milestone_done');
      if (out.kind === 'stopped') {
        if (out.reason === 'max_steps') { // the task used its steps: an attempt like any other, not an error
          capped++;
          reports.set(goal.id, `the last attempt reached its limit of ${out.steps} steps without finishing`);
          continue;
        }
        if (o.stay && modelTrouble(out) && await modelWait()) { // the model does not answer: not an attempt, wait and ask again
          if (lookVerdict) lookTurns.set(goal.id, Math.max(0, (lookTurns.get(goal.id) ?? 1) - 1)); else attempts.set(goal.id, n);
          continue;
        }
        return end('stopped', `${out.reason}: ${out.detail}`, out.reason);
      }
      if (out.claim?.status === 'blocked') {
        // A blocked claim that says something does not exist while Memory (or a latched goal) holds it is not a verdict: it is refused with the list, as one attempt.
        // After the first refusal of a goal a repeated claim stands unless the known list changed since; at most MAX_REFUSALS per run.
        const c = refusedBlocked >= MAX_REFUSALS ? undefined : await contradiction(out.claim.reason);
        const sig = knownSignature(memory, { tick: await o.clock.tick(), wall: 0 });
        if (c && refusedWith.get(goal.id) !== sig) {
          refusedWith.set(goal.id, sig);
          refusedBlocked++;
          claims.push({ goal: goal.id, status: 'blocked', reason: out.claim.reason, check: results.get(goal.id)?.status ?? 'unknown', checkReason: `refused: contradicts what you built (${c.entity})` });
          o.tracer.startSpan('claim', { parent: span, attributes: { 'swarm.goal_id': goal.id, 'swarm.claim_status': 'blocked', 'swarm.claim_reason': out.claim.reason.slice(0, 500), 'swarm.claim_refused': c.entity } }).end();
          reports.set(goal.id, `your blocked claim was refused: you said ${c.entity} is missing, but you built or looked at it. ${c.list.join(' ')}`.slice(0, 1500));
          continue;
        }
      }
      if (out.claim) {
        const v: Verdict = final ? (finalsOpen().length ? { status: 'not_done', reason: `still open: ${finalsOpen().map((g) => g.id).join(', ')}` } : { status: 'done', reason: 'all final checks hold' }) : results.get(goal.id)!;
        const claim: Claim = { goal: goal.id, status: out.claim.status, reason: out.claim.reason, check: v.status, checkReason: v.reason };
        claims.push(claim);
        o.tracer.startSpan('claim', { parent: span, attributes: {
          'swarm.goal_id': goal.id, 'swarm.claim_status': claim.status, 'swarm.claim_reason': claim.reason.slice(0, 500), 'swarm.check_status': v.status, 'swarm.check_reason': v.reason,
        } }).end();
        if (claim.status === 'blocked') {
          // One attempt like any other: the next one is shown the reason; at the attempt limit the run ends as blocked.
          blockedBy.set(goal.id, claim.reason);
          reports.set(goal.id, `you declared this blocked: ${claim.reason.slice(0, REPORT_CHARS)}`);
          if (goal.id !== FINAL) await replan('task_blocked', goal.id);
          if (o.stay && o.team && unit && goal.id !== FINAL && !killed) { // a blocked unit is released with the reason at once; the agent does other work and retries it when something changed
            await stuckOnUnit(unit, [goal.id], goal.title, claim.reason);
            attempts.delete(goal.id); reports.delete(goal.id); blockedBy.delete(goal.id);
            results = await check();
          }
          continue;
        }
        reports.set(goal.id, v.status === 'done' ? claim.reason.slice(0, REPORT_CHARS)
          : `you declared this done, but the check says ${v.status}: ${v.reason}${v.look ? ` (${v.look} would settle it)` : ''}`);
        continue;
      }
      reports.set(goal.id, out.text.replace(/\s+/g, ' ').trim().slice(0, REPORT_CHARS));
    }
  } catch (e) {
    span.setAttributes({ 'swarm.tasks': tasks });
    span.setStatus('ERROR', (e as Error).message);
    span.end();
    throw e;
  } };
  try {
    return await Promise.race([body(), killedResult]);
  } finally {
    drop(); stopBeat();
  }
}

/** The lines the CLI prints. The first starts with complete, stuck, blocked or stopped. */
export function describeCharter(r: CharterResult, charter: Charter, traceFile: string): string[] {
  const head = r.outcome === 'complete' ? `complete: charter ${charter.name} v${charter.version}, ${r.detail}`
    : r.outcome === 'partial' ? `partial: charter ${charter.name} v${charter.version}, ${r.detail}`
    : r.outcome === 'stuck' ? `stuck: ${r.detail}` : r.outcome === 'blocked' ? `blocked: the operator declared ${r.detail}`
      : `stopped (${r.stopReason}): ${r.detail.slice(r.detail.indexOf(': ') + 2)}`;
  return [head, ...r.goals.map((g) => `${'  '.repeat(g.depth)}[${g.status}] ${g.id}: ${g.reason}`),
    ...r.claims.map((c) => `claim ${c.goal}: ${c.status} (${c.reason.slice(0, 200)}); the check says ${c.check}: ${c.checkReason}`),
    `tasks ${r.tasks}${r.capped ? ` (${r.capped} at the step limit)` : ''}, steps ${r.steps}, cost $${r.costUsd.toFixed(4)}`, `trace ${traceFile}`];
}
