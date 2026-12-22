// The charter driver: hands the operator the next unfinished goal, lets it work one task, checks the goal
// from what the agent has looked at (Memory), and repeats until the charter is done or the run must stop.
// Pure logic: the task runner, the Memory, the game clock and the tracer are passed in.
import type { Memory } from '../../rig/src/memory.ts';
import { deathLine, DEATH_KIND, DEATH_SLICE_MS, type DeathFact, type DeathWatch } from './death.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { Beliefs, type LatchState } from './beliefs.ts';
import { contradicted, knownLines, knownNames, knownSignature, knownThings, staleOf, toldLines } from './known.ts';
import { BURNERS } from '../../rig/src/routines/refuel.ts';
import { frameFor, type Frame } from '../../rig/src/production.ts';
import { entityNames, evaluate, rateFrames, tasksOf, type Charter, type Goal, type GameEvent, type LookSample, type Results, type Verdict } from './goals.ts';
import type { Outcome, StopCause } from './loop.ts';
import type { Span, Tracer } from './trace.ts';
import type { Planner, PlanEvent, TaskOutcome } from './planner.ts';
import type { Upkeep, WatchSpec } from './upkeep.ts';
import { afterDonePrompt, FREE_PLAY_SLOW_MS, FreePlay, type Team, type Unit } from './team.ts';
import type { Focus } from './filler.ts';
export { charterSig, latchMatches, type LatchEntry, type LatchState } from './beliefs.ts';
import { ALL_DONE_LINE, MODEL_BACK_LINE, MODEL_DOWN_LINE, WAITING_RESPAWN_LINE, plainWords, stageDoneLine, stageOpenLine, stuckLine } from './chat-words.ts';

/** Longest a team member waits in one run for a unit to become claimable (partner busy, earlier units open). */
export const MAX_TEAM_WAIT_MS = 10 * 60_000;
const TEAM_POLL_MS = 5000;
/** Stay mode, team: a wait that has lasted this long makes the agent available for other work (a teammate's request, then free play). */
export const WAIT_WORK_AFTER_MS = 30_000;
/** Stay mode, team: the waited goal is evaluated again this often during a wait. */
export const WAIT_RECHECK_MS = 2 * 60_000;
/** Tasks one run spends helping a partner's part; after that it waits. */
export const MAX_HELP_TURNS = 8;
/** A stage end that has not closed this long after every goal first read done is said once on the board and in a span, with what is open. */
export const STAGE_BOUND_MS = 6 * 60_000;

/** A stand-by model call at least this often (stay mode). */
export const STAND_BY_MS = 5 * 60_000;
/** Stay mode: a blocked goal is tried again this many game ticks after its last failure (2, 5, then every 10 minutes), and after a quarter of that when something relevant changed. Never given up. */
export const RETRY_TICKS = [2, 5, 10].map((min) => min * 3600);
/** Stay mode, the charter has a next stage: a goal blocked for this long (5 game minutes) no longer holds the stage; it moves on as an open duty. */
export const STAGE_HOLD_TICKS = 5 * 3600;
/** Stay mode, the model does not answer: waits before the next try (the last one repeats), and how long without a successful call before the run ends. */
export const MODEL_BACKOFF_MS = [30_000, 60_000, 120_000];
export const MODEL_DOWN_MAX_MS = 15 * 60_000;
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
  /** Called with the goal progress after every evaluation (a snapshot the caller may keep). */
  onLatch?: (s: LatchState) => void;
  /** The state a run of the same game left: goals of the same charter name and version that were done stay done, attempts and look turns carry on. */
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
  /** Blocked claims that contradicted Memory or a goal done before and were refused (an attempt, not a blocked verdict). */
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
export type PromptExtras = { team?: string[]; known?: string[]; hover?: string[]; /** The goal is about burner machines: refuel_round settles it in one call. */ refuel?: boolean; /** The goal was blocked: what unblockLines says. */ blocked?: string[]; /** Goals earlier stages left open (dutyLines). */ duties?: string[] };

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
  lines.push(...extras.blocked ?? [], ...extras.team ?? []);
  lines.push(...extras.known ?? [], ...extras.duties ?? []);
  if (lastReport !== undefined) lines.push(lastReport ? `last attempt reported: ${lastReport}` : 'last attempt ended without a report');
  lines.push('When you are done, or cannot go on, call finish_task with status done or blocked and a short reason (what you did and saw; for blocked, what stops you). Your claim is recorded next to what the checks say, and the task stops there. The task also ends by itself when the check turns done after one of your looks.');
  return lines.join('\n');
}

/** "all 6 goals done (5 tasks, 1 milestones)": counts the goals the tree lists, later ones apart. */
function completeText({ nodes }: Beliefs): string {
  const now = nodes.filter((n) => !n.later), later = nodes.length - now.length;
  const part = `${now.filter((n) => n.g.kind === 'task').length} tasks, ${now.filter((n) => n.g.kind === 'milestone').length} milestones`;
  return later ? `all ${now.length} goals not marked later done (${part}); ${later} later goals open` : `all ${now.length} goals done (${part})`;
}

/** What a retry of blocked goals is told: each failing check as it reads now, the entities it names with their places, the last failures, and that any fix is fine. */
export function unblockLines(memory: Memory, tick: number, goals: Goal[], view: Results, fails: string[], from?: Pos): string[] {
  const names = [...new Set(goals.flatMap((g) => (g.check?.kind === 'state' ? [...('entity' in g.check ? entityNames(g.check) : []), ...('into' in g.check ? g.check.into : [])] : [])))];
  const things = knownThings(memory, { tick, wall: 0 }, from).filter((k) => names.includes(k.name)).slice(0, 12);
  return ['This was tried and did not work, so do not repeat it: find out why the check fails, then fix that.',
    ...goals.map((g) => `Failing check: "${g.title}" counts as done ${howChecked(g)}. It reads now: ${view.get(g.id)?.reason ?? 'not looked at'}.`),
    ...(things.length ? [`The entities it is about: ${things.map((k) => k.line).join('; ')}.`] : names.length ? [`You know of no ${names.join(' or ')} yet.`] : []),
    `What the last tries reported: ${fails.map((f) => JSON.stringify(f)).join('; ')}.`,
    'Any sensible fix is allowed, also one nobody planned: turn, move, replace or rebuild a machine, or meet the check with another one somewhere else.'];
}

/** A goal an earlier stage left open: kept in Memory (kind 'duty', key goal id), so it survives the change of stage and, with the saved Memory, a restart. */
type Duty = { goal: Goal; stage: string; why: string };
const DUTY = 'duty';
/** The open duties of earlier stages, each with its check as it reads now; one that holds is forgotten. held keeps the sustained goals' counts between calls. */
export function dutyLines(memory: Memory, tick: number, charter: Charter, held: { since: Map<string, number>; looks: Map<string, LookSample[]> }): string[] {
  const all = memory.keys(DUTY).flatMap((k) => { const d = memory.recall<Duty>(DUTY, k, { tick, wall: 0 })?.value; return d ? [d] : []; });
  const now = evaluate({ ...charter, goals: all.map((d) => d.goal) }, { memory, events: [], tick, ...held });
  const open = all.filter((d) => { const done = now.get(d.goal.id)?.status === 'done'; if (done) memory.forget(DUTY, d.goal.id); return !done; });
  return open.length ? ['Open duties from earlier stages (they were blocked then; do one when you see how, any sensible fix is allowed):',
    ...open.map((d) => `- ${d.goal.title}: counts as done ${howChecked(d.goal)}. Now: ${now.get(d.goal.id)?.reason}. Last failure: ${JSON.stringify(d.why)}`)] : [];
}

const FINAL = 'final-check';

export async function runCharter(o: DriverOptions): Promise<CharterResult> {
  const { memory, events } = o;
  let charter = o.charter; // the planner may replace the tree
  const maxAttempts = o.limits?.maxAttempts ?? MAX_ATTEMPTS, maxFinal = o.limits?.maxFinalAttempts ?? MAX_FINAL_ATTEMPTS;
  const b = new Beliefs({ charter, memory, events, moving: !!(o.stay && charter.next), ...(o.team ? { word: (id: string) => o.team!.toldGoal(id), owns: (id: string) => o.team!.owns(id) } : {}) });
  const attempts = new Map<string, number>();
  const reports = new Map<string, string>();
  const blockedBy = new Map<string, string>(); // the reason of the last blocked claim on a goal, cleared by any other attempt

  const span = o.tracer.startSpan('charter', { attributes: {
    'swarm.agent': o.agent, 'swarm.charter': charter.name, 'swarm.charter_version': charter.version, 'swarm.goals_total': b.nodes.length,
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

  /** Evaluates the goals from Memory, squares them with the teammates' words on the board, saves the state and, unless quiet, writes the evaluate span. */
  const check = async (quiet = false, final = false): Promise<void> => {
    const tick = await o.clock.tick();
    b.evaluate(tick, final);
    if (o.team) {
      // This agent's own later look at an entity of a told unit that reads not_done wins: the unit stops being told and is re-opened on the board with the reason (once).
      for (const { g } of b.nodes) {
        const t = g.check ? o.team.toldGoal(g.id) : undefined;
        if (t && o.team.contradicts(g, b.now(g.id))) o.team.dropTold(o.team.unitOf(g.id)?.id ?? '', `${t.by}'s word contradicted by my own look: ${g.id}: ${b.now(g.id).reason}`.slice(0, 200));
      }
      const note = (attributes: Record<string, string | boolean>) => o.tracer.startSpan('team_reopen', { parent: span, attributes }).end();
      try { const back = await o.team.reopenContradicted(); if (back.length) note({ 'swarm.team_reopened': back.join(','), 'swarm.team_contradicted': true }); } catch { /* the next evaluation does not retry: the unit stays dropped for this process */ }
      // The word follows the teller's knowledge: a unit this agent finished whose goals read not_done now is taken back on the board.
      try { const w = await o.team.withdrawFailing(b.standings()); if (w.length) note({ 'swarm.team_withdrawn': w.join(',') }); } catch { /* the next evaluation asks again, at most once per unit per WITHDRAW_EVERY_MS */ }
    }
    emitLatch();
    if (quiet) return;
    // Progress shows what was reached once; the final evaluation shows what stands now.
    const report = b.report(), shown = final ? report : b.reached();
    o.tracer.startSpan('evaluate', { parent: span, attributes: { 'swarm.goals_done': b.countDone(shown), 'swarm.goals_total': b.nodes.length, 'swarm.tick': b.tick,
      'swarm.finals_open': b.failing().length, 'swarm.final': final, ...b.attributes(shown, report) } }).end();
  };
  /** Blocked goals that no longer hold the stage: they move on as open duties. */
  const duties = (): Blocked[] => (o.stay && charter.next ? setAside().filter((x) => b.tick - x.since >= STAGE_HOLD_TICKS) : []);
  /** The conditions that hold up the end of the stage or run. */
  const blocking = (): Goal[] => { const left = new Set([...b.leftToUpkeep().map((g) => g.id), ...duties().flatMap((x) => [...x.goals.keys()])]); return b.failing().filter((g) => !left.has(g.id)); };
  const nowReads = (g: Goal): string => b.now(g.id).reason;
  const outline = (): string[] => {
    const reached = b.reached(), broken = new Set(o.stay ? b.broken().map((g) => g.id) : []);
    return b.nodes.filter((n) => n.g.check && !n.later).map((n) => { const v = reached.get(n.g.id)!; return `${'  '.repeat(Math.max(0, n.depth - 1))}[${v.status === 'done' && !broken.has(n.g.id) ? 'x' : ' '}] ${n.g.title}${v.source ? ` (${v.reason})` : ''}`; });
  };

  let waitSinceCheck = 0, teamWaitMs = 0, idleTurns = 0, helpTurns = 0, toldSeen = '[]'; // toldSeen: the teammates' words the verdicts above were evaluated with
  const lookTurns = new Map<string, number>(); // look turns per unknown goal id
  const lookRefunds = new Map<string, number>(); // look turns not counted because they made progress, per goal
  let doneSaid = false; // the 'all goals done' line was said (this run or, by the seed, an earlier run of the same game)
  const emitLatch = () => { try { o.onLatch?.(b.save((id) => ({ attempts: attempts.get(id) ?? 0, lookTurns: lookTurns.get(id) ?? 0 }), doneSaid)); } catch { /* the keeper must never stop the run */ } };
  const seed = o.seed;
  if (b.load(seed)) {
    doneSaid = seed.doneSaid === true;
    // A goal that is not done starts the new process with its look turns back (the remembered looks are stale after a restart, the old count would
    // end the run without one look) and at least 2 attempts left.
    for (const [id, e] of Object.entries(seed.goals)) if (e && !e.done && e.attempts > 0) attempts.set(id, Math.max(0, Math.min(e.attempts, maxAttempts - 2)));
  }
  const refusedSources: { x: number; y: number }[] = []; // coal sources the final supply was refused at (by position): later final sequences skip them, not the others
  let tasks = 0, steps = 0, costUsd = 0, capped = 0, refusedBlocked = 0, upkeepRounds = 0, watchRounds = 0;
  const refusedWith = new Map<string, string>(); // goal id to what the agent knew when its blocked claim was refused
  const claims: Claim[] = [];
  const end = (outcome: CharterResult['outcome'], detail: string, stopReason?: StopCause | 'planner'): CharterResult => {
    const spent = costUsd + inflight; // the task that was abandoned (killed) still cost what its calls cost
    // The summary is what stands now: a goal that can decay and does not hold now is not reported done.
    const shown = b.report();
    span.setAttributes({ 'swarm.outcome': outcome, 'swarm.tasks': tasks, 'swarm.steps': steps, 'swarm.cost_usd': spent, 'swarm.upkeep_rounds': upkeepRounds, 'swarm.watch_rounds': watchRounds, 'swarm.goals_done': b.countDone(shown), 'swarm.capped_tasks': capped, ...b.attributes(shown, shown) });
    for (const c of claims) span.setAttributes({ [`swarm.claim.${c.goal}`]: `${c.status}: ${c.reason} | check ${c.check}: ${c.checkReason}` });
    if (outcome === 'complete') span.setStatus('OK'); else span.setStatus('ERROR', `${outcome}: ${detail}`);
    span.end();
    return { outcome, detail, ...(stopReason ? { stopReason } : {}), goals: b.nodes.map(({ g, depth }) => ({ id: g.id, title: g.title, depth, ...shown.get(g.id)! })), tasks, steps, costUsd: spent, claims, capped, refusedBlocked, upkeepRounds, watchRounds };
  };

  // What Memory holds of what the agent built, for the prompts, and the entities the goals done so far already stand for.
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
        if (v?.name === c.entity && v.position && !machines.some((m) => Math.hypot(m.position.x - v.position!.x, m.position.y - v.position!.y) < 0.5)) machines.push({ name: v.name, position: v.position });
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
  const doneEntities = (): string[] => b.nodes.filter((n) => b.everDone(n.g.id) && n.g.check?.kind === 'state' && 'entity' in n.g.check).flatMap((n) => entityNames(n.g.check as { entity: string | string[] }));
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
    ...b.failing().map((g) => `- ${g.title} (it counts when ${howChecked(g)}); now: ${nowReads(g)}`),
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
    const r = await p.plan(ev, { goals: charter.goals, results: b.reached(), outcomes, tick, parent: span });
    costUsd += r.costUsd;
    planFail = r.kind === 'plan' ? undefined : `${r.kind}: ${r.reason}`;
    if (r.kind !== 'plan' || !r.changed) return false;
    charter = { ...charter, goals: r.goals };
    b.setCharter(charter);
    if (goalId) attempts.delete(goalId);
    span.setAttributes({ 'swarm.goals_total': b.nodes.length, 'swarm.replans': replans });
    await check();
    return true;
  };
  const newMilestones = () => { const r = b.reached(); return b.nodes.filter((n) => n.g.kind === 'milestone' && r.get(n.g.id)?.status === 'done' && !seenMilestones.has(n.g.id)).map((n) => { seenMilestones.add(n.g.id); return n.g.id; }); };

  /** The final check, in code: refuel and hover every burner machine when a final check is open, look at production for the rate frames, evaluate (a span). */
  let chatAborted = false; // a chat line has stopped a final sequence in this run
  const finalSequence = async (): Promise<void> => {
    await check(true, true); // the facts may have aged since the last evaluation; a final check, so reckoned fuel keeps its margin
    let ran = false;
    let chatWatch: ReturnType<typeof setInterval> | undefined;
    const seq = o.tracer.startSpan('final_sequence', { parent: span, attributes: { 'swarm.finals_open': b.failing().length } });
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
      if (supply && b.failing().length && !killed) {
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
      if (ran && !killed) await check(false, true); // the evaluate span, whatever happened above (a kill has written its own)
      seq.setAttributes({ 'swarm.finals_open_after': b.failing().length });
      seq.end();
    }
  };

  let reopenedAt = -1; // the count of model turns when the final pass last reopened units: once per turn, so a check that flips cannot spin
  let allDoneAt: number | undefined, boundSaid = false; // the first final pass of this process; the 6 minute bound was said (both per process)
  let down: { ms: number; step: number } | undefined; // stay mode, the model does not answer (model_down): how long it has been waited for
  /** The turn ended at a limit of its own: its steps, and in stay mode its time or that of one tool. That is an attempt that failed; the run goes on. */
  const limited = (out: Outcome): boolean => out.kind === 'stopped' && (out.reason === 'max_steps' || (!!o.stay && (out.reason === 'task_limit' || out.reason === 'tool_timeout')));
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
    if (down && (out.kind === 'done' || limited(out))) { down = undefined; await sayLine(MODEL_BACK_LINE); }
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
  let playSig: string | undefined, news = true, exhaustedSaid = false; // the board and the upkeep warning at the last slice; whether something changed since the last turn
  /**
   * Stay mode, no goal can be worked (all hold, the rest is blocked, or a teammate's word is awaited): one slice of play, then the caller looks at the
   * goals again. A chat line is answered at once; a free-play turn comes at most every helpEveryMs (default FREE_PLAY_EVERY_MS), at the slow cadence
   * after MAX_FREE_NOEFFECT turns in a row that changed nothing, until a chat line, a board change or an upkeep warning; else a short pause.
   */
  const playSlice = async (pauseMs = TEAM_POLL_MS): Promise<void> => {
    const waits = setAside();
    if (fp.lastAt === undefined) fp.begin(); // the first turn is due one cadence after the work ran out
    await sayBlocked();
    const chat = await o.stay?.chatWaiting?.().catch(() => false);
    const sig = JSON.stringify([o.team ? await o.team.changeSig(false).catch(() => '') : '', lastLow]);
    if (chat || (playSig !== undefined && sig !== playSig)) { fp.reset(); news = true; exhaustedSaid = false; }
    playSig = sig;
    if (chat && waits.length) {
      const out = await standCall('You are stuck on part of the charter. A player said something in chat (it is in this prompt): answer it, and do what it asks if you can. Then call finish_task with status done and a short reason.', 'stuck_chat');
      if (out.steps > 1) for (const x of waits) x.tries = ASKED; // it did something besides answering (a step beyond finish_task): the blocked goals get a fresh start
      return;
    }
    if (chat || fp.ready(o.stay?.helpEveryMs)) {
      const fsp = o.tracer.startSpan('free_play', { parent: span, attributes: { 'swarm.free_play_state': waits.length ? 'blocked' : 'after_done', 'swarm.free_play_changed': news, 'swarm.free_play_streak': fp.streak } });
      fp.begin(); news = false;
      const text = afterDonePrompt({ goalsDone: b.countDone(b.report()), goalsTotal: b.nodes.length, blocked: waits.flatMap((x) => [...x.goals].map(([id, f]) => `- ${titleOf(id)}: ${f.at(-1)}`)), standing: [...await known(), ...await openDuties()], ...(lastLow ? { low: lastLow } : {}), research: researchLine(), board: o.team ? await o.team.boardLine().catch(() => 'the board could not be read.') : 'you play alone; what humans said in chat is in this prompt.' });
      const out = await standCall((chat ? 'A player said something in chat (it is in this prompt): answer it first, and do what it asks if you can.\n' : '') + text, 'stand_by');
      fsp.end();
      if (out.kind !== 'stopped' || limited(out)) fp.record(out.messages ?? []); // a stopped or failed turn is no turn without effect
      return;
    }
    if (fp.exhausted() && !exhaustedSaid) { exhaustedSaid = true; o.tracer.startSpan('team_wait', { parent: span, attributes: { 'swarm.team_wait_reason': `${waits.length ? 'nothing open but blocked goals' : 'all goals done'}; free-play turns exhausted (${fp.streak} in a row changed nothing); one slow turn every ${FREE_PLAY_SLOW_MS / 60_000} min` } }).end(); }
    const ws = waits.length ? o.tracer.startSpan('stuck_wait', { parent: span, attributes: { 'swarm.wait_reason': `waiting, nothing else to do:${waitNote().slice(1)}`.slice(0, 500), 'swarm.wait_for': waits.flatMap((x) => [...x.goals.keys()]).join(',') } }) : undefined;
    await pause(Math.min(o.stay?.waitMs ?? pauseMs, 30_000));
    ws?.end();
  };
  /** The fuel upkeep between two polls of a wait; what runs low is kept for the next free-play prompt. */
  const upkeepStep = async (): Promise<void> => { try { if (o.upkeep && !killed) { const u = await o.upkeep.step({ boundary: true }); if (u?.line) lastLow = u.line; } } catch { /* upkeep reports to the model only */ } };
  /** Stay mode, every goal holds: the agent plays on. Returns when a final goal stops holding (the run takes it up) or the run is killed. */
  const standBy = async (): Promise<void> => {
    if (!doneSaid) { // one line, from the agent whose name sorts first, once per game (it is in the saved state)
      doneSaid = true; emitLatch();
      if (!o.team || await o.team.speaksFirst().catch(() => false)) await sayLine(ALL_DONE_LINE);
    }
    for (;;) {
      if (killed) return;
      await upkeepStep();
      await check(true);
      if (b.failing().length || (!o.team && b.nextOpen())) { fp.reset(); news = true; return; } // a goal stopped holding: work comes first
      await playSlice();
    }
  };
  /**
   * Stay mode, the stage is over (every goal held, or only goals blocked for STAGE_HOLD_TICKS are left) and the charter has a next: the blocked goals are
   * kept as open duties for the next stage's prompts, one line from the first-named agent (once per stage, kept in the saved state), then the run ends
   * and the caller moves on.
   */
  const advance = async (): Promise<CharterResult> => {
    const open = duties().flatMap((x) => [...x.goals].flatMap(([id, f]) => { const g = b.nodes.find((n) => n.g.id === id)?.g; return g ? [{ goal: g, stage: charter.name, why: f.at(-1)! }] : []; }));
    for (const d of open) memory.remember<Duty>(DUTY, d.goal.id, d, { tick: b.tick, wall: Date.now() });
    const left = b.leftToUpkeep().filter((g) => !open.some((d) => d.goal.id === g.id));
    if (left.length || open.length) o.tracer.startSpan('stage_left_to_upkeep', { parent: span, attributes: { 'swarm.left_to_upkeep': left.map((g) => `${g.id}: ${nowReads(g)}`).join('; ').slice(0, 1000), 'swarm.left_count': left.length + open.length,
      ...(open.length ? { 'swarm.open_duties': open.map((d) => `${d.goal.id}: ${d.why}`).join('; ').slice(0, 1000) } : {}) } }).end();
    const leftText = left.length ? `; left to upkeep: ${left.map((g) => `${g.title} (${nowReads(g)})`).join('; ')}`.slice(0, 600) : '';
    if (!doneSaid) {
      doneSaid = true; emitLatch();
      if (!o.team || await o.team.speaksFirst().catch(() => false)) await sayLine(open.length ? stageOpenLine(charter.name, charter.next!, open.map((d) => d.goal.title)) : stageDoneLine(charter.name, charter.next!));
    }
    const how = open.length ? `${b.countDone(b.report())} of ${b.nodes.length} goals done; open duties: ${open.map((d) => `${d.goal.title} (${d.why})`).join('; ')}`.slice(0, 600) : completeText(b);
    return { ...end(open.length ? 'partial' : 'complete', `${how}; next stage ${charter.next}${leftText}`), advance: charter.next! };
  };
  /** One model turn of a stay-mode wait (the chat is in the prompt). */
  const standCall = async (text: string, spanName: string): Promise<Outcome> => {
    const ss = o.tracer.startSpan(spanName, { parent: span });
    inflight = 0;
    o.filler?.setFocus(undefined);
    const out = await runModel((o.team ? `${await o.team.identityLine()}\n` : '') + text, tracer, { afterTool: async () => (killed ? 'stop' : undefined) });
    ss.end();
    costUsd += out.costUsd; inflight = 0; tasks++; steps += out.steps; lastModelAt = Date.now();
    if (out.kind === 'stopped' && !limited(out) && !(out.reason === 'model_down' && await modelWait(false))) await pause(out.reason === 'model_down' ? MODEL_BACKOFF_MS.at(-1)! : o.stay?.waitMs ?? TEAM_POLL_MS); // no answer: the same back-off as the other paths, and after its cap keep waiting; a spent budget stops the call at once: do not spin
    return out;
  };

  // Blocked goals (stay mode): a goal that ran out of attempts is set aside with its reason, the agent does other work, and it is tried again when due.
  // In a team the key is the unit: its other goals are worked first, then it is failed on the board with every goal of it that does not hold, so a teammate
  // may help; alone the key is the goal. Kept for this process only: after a restart a failed unit is met again on the board and its clock starts anew.
  type Blocked = { /** The goals that do not hold, each with why its last three rounds failed, newest last. None when a teammate failed a unit that holds for this agent: it is taken back at the same pace, so the two cannot spin. */ goals: Map<string, string[]>; /** Tick it was first set aside: it has not held since. */ since: number; /** Tick of the last failure. */ at: number; /** Rounds that failed before the last, or ASKED. */ tries: number; /** A new round is under way. */ trying: boolean; /** changeSig at the last failure. */ sig: string; /** Every item name the bag held at one of its failures: only a name not in here is a change (a bag that rotates is none). */ bag: Set<string>; said: boolean };
  /** tries of a goal a person spoke about: due at once, with a full set of attempts. */
  const ASKED = -1;
  const blocked = new Map<string, Blocked>();
  const setAside = (): Blocked[] => [...blocked.values()].filter((x) => !x.trying);
  const held = { since: new Map<string, number>(), looks: new Map<string, LookSample[]>() };
  const openDuties = async (): Promise<string[]> => dutyLines(memory, await gameTick(), charter, held);
  /** What could end a block, as one string (next to a new item in the bag): the research on the screen or the HUD, the other units done on the board. A message is no change (a chatty partner would keep it retrying), nor is the goal's own verdict (it turns unknown when its look ages). */
  const changeSig = async (ids: string[]): Promise<string> => {
    const now = { tick: 0, wall: 0 };
    const tech = memory.recall<{ current: { name: string } | null; researched?: string[] }>('technologies', 'me', now)?.value;
    const hud = memory.recall<{ name: string } | null>('research', 'me', now)?.value;
    return JSON.stringify([tech?.researched?.length ?? 0, tech?.current?.name ?? '', hud?.name ?? '', await o.team?.doneElsewhere(ids).catch(() => [])]);
  };
  const bagNames = (): string[] => (memory.recall<{ name: string; count: number }[]>('inventory', 'me', { tick: 0, wall: 0 })?.value ?? []).filter((s) => s.count > 0).map((s) => s.name);
  /** Whether something changed that could end this block. */
  const changedFor = async (x: Blocked): Promise<boolean> => bagNames().some((n) => !x.bag.has(n)) || await changeSig([...x.goals.keys()]) !== x.sig;
  /** One line for the trace: what a wait is for (the blocked units and why, the research under way). */
  const waitNote = (): string => {
    const lines = [...blocked].filter(([, x]) => !x.trying).map(([key, x]) => `${key} (${[...x.goals].map(([id, f]) => `${id}: ${f.at(-1)!.slice(0, 80)}`).join('; ')})`);
    if (!lines.length) return '';
    const hud = memory.recall<{ name: string; progress?: number } | null>('research', 'me', { tick: 0, wall: 0 })?.value;
    return `; blocked: ${lines.join(', ')}${hud ? `; research ${hud.name} at ${Math.round((hud.progress ?? 0) * 100)}%` : ''}; tried again after ${RETRY_TICKS.map((t) => t / 3600).join(', ')} minutes, sooner when the board or the research changes or the bag holds a new item`;
  };
  const gameTick = async (): Promise<number> => { try { return await o.clock.tick(); } catch { return b.tick; } };
  /** One line in game chat (directly, no model turn, so no human line is swallowed) and on the board. */
  const sayLine = async (line: string): Promise<void> => {
    try { await o.stay?.say?.(line); } catch { /* the board line stays */ }
    try { await o.team?.tell(line); } catch { /* the log line stays */ }
  };
  const titleOf = (id: string): string => b.nodes.find((n) => n.g.id === id)?.g.title ?? id;
  /** Ids in a reason become the goal's title: what is typed in chat is for people. */
  const idTitles = (): Map<string, string> => new Map(b.nodes.map((n) => [n.g.id, n.g.title]));
  /** The agent has nothing else to do because of the blocked goals: each is said once in chat and on the board. */
  const sayBlocked = async (): Promise<void> => {
    for (const x of setAside()) if (!x.said) {
      x.said = true;
      const line = stuckLine([...x.goals.keys()].map(titleOf).join('; '), plainWords([...x.goals.values()][0]?.at(-1) ?? '', idTitles()));
      o.tracer.startSpan('stuck_said', { parent: span, attributes: { 'swarm.stuck_line': line } }).end();
      await sayLine(line);
    }
  };
  /** What the last attempt at a goal said. */
  const lastReport = (id: string): string => blockedBy.get(id) || reports.get(id) || 'the last attempt ended without a report';
  /** Sets goals aside, each with its reason: a unit this agent holds is failed on the board (its claims go back); the goals' attempt counts start over at the next try. */
  const block = async (key: string, ids: string[], reason: (id: string) => string, unit?: Unit): Promise<void> => {
    const old = blocked.get(key), t = await gameTick();
    const goals = new Map(ids.map((id) => [id, [...old?.goals.get(id) ?? [], reason(id).replace(/\s+/g, ' ').slice(0, 300)].slice(-3)]));
    const why = [...goals].map(([id, f]) => `${id}: ${f.at(-1)}`).join('; ');
    if (o.team && unit) try { await o.team.fail(unit, why.slice(0, 200)); } catch { /* the board line stays */ }
    for (const id of [key, ...ids]) { attempts.delete(id); reports.delete(id); blockedBy.delete(id); lookTurns.delete(id); }
    await check();
    blocked.set(key, { goals, since: old?.since ?? t, at: t, tries: old ? old.tries + 1 : 0, trying: false, sig: await changeSig(ids), bag: new Set([...old?.bag ?? [], ...bagNames()]), said: old?.said ?? !ids.length });
    o.tracer.startSpan('team_park', { parent: span, attributes: { 'swarm.park_unit': key, 'swarm.park_reason': why.slice(0, 1000), 'swarm.parked': blocked.size } }).end();
  };
  /** Takes a blocked unit back on the board, also one a teammate failed or whose own look held; false when a teammate works it now. Alone there is nothing to take. */
  const takeBack = async (key: string, ids: string[], why: string): Promise<boolean> => !o.team || (await o.team.retryFailed([key], false, `retry: ${why}`).catch(() => [])).length > 0 || (await o.team.reopen(ids).catch(() => [])).length > 0;
  /** Before every turn: a block whose goals all hold now is over. */
  const closeHeld = async (): Promise<void> => {
    const view = b.standings();
    for (const [key, { goals, trying }] of [...blocked]) if (goals.size && [...goals.keys()].every((id) => !b.nodes.some((n) => n.g.id === id) || view.get(id)?.status === 'done')) {
      if (!trying) await takeBack(key, [], 'its goals hold now');
      blocked.delete(key);
    }
  };
  /**
   * Nothing else is open: the blocked goal that waited longest of those due is tried again (RETRY_TICKS after its last failure, a quarter of that when
   * something changed, at once when a person asked). A retry by the clock is one attempt per goal, the others a full set. False when none is due.
   */
  const retryNext = async (): Promise<boolean> => {
    const t = await gameTick();
    for (const [key, b] of [...blocked].filter(([, x]) => !x.trying).sort(([, x], [, y]) => x.at - y.at)) {
      const ids = [...b.goals.keys()], wait = RETRY_TICKS[Math.min(b.tries, RETRY_TICKS.length - 1)] ?? 0, age = t - b.at, byClock = age >= wait && b.tries !== ASKED;
      const why = b.tries === ASKED ? 'a player asked' : byClock ? `${wait / 3600} minutes passed` : age >= wait / 4 && await changedFor(b) ? 'the research, the bag or the board changed' : '';
      if (!why) continue;
      if (!await takeBack(key, ids, why)) { b.at = t; continue; } // a teammate works it now
      b.trying = true;
      if (byClock) for (const id of [key, ...ids]) { attempts.set(id, (id === FINAL ? maxFinal : maxAttempts) - 1); lookTurns.set(id, MAX_LOOK_TURNS - 1); }
      o.tracer.startSpan('team_retry', { parent: span, attributes: { 'swarm.team_retried': key, 'swarm.retry_reason': why, 'swarm.stuck_round': b.tries + 1 } }).end();
      return true;
    }
    return false;
  };
  /**
   * Stay mode, a model call stopped on a provider error or a model-call timeout: waits (upkeep keeps running, no model call) with a backoff of
   * 30 s, 60 s, 120 s, then 120 s again, and says so in chat once. The retry is the real task call (there is no probe call), so it offers a waiting
   * chat line to the Ears poll and a failure counts toward its drop after 3 offers; fixing that needs a change in ears.ts (not done here). Returns false when 15 minutes passed without a successful call: the run ends as today.
   */
  const modelWait = async (chatBreaks = true): Promise<boolean> => {
    if (!down) { down = { ms: 0, step: 0 }; await sayLine(MODEL_DOWN_LINE); }
    if (down.ms >= MODEL_DOWN_MAX_MS) return false; // waited time, not the wall clock: a paused session is no outage
    const wait = MODEL_BACKOFF_MS[Math.min(down.step++, MODEL_BACKOFF_MS.length - 1)]!;
    for (let waited = 0; waited < wait && !killed; waited += TEAM_POLL_MS) {
      await upkeepStep();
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
    const out = await runModel(`${await o.team!.identityLine()}\n${chat ? 'A player said something in chat (it is in this prompt): answer it, and do what it asks if you can.' : 'Look at the base and the board.'} You have no part of your own to take now: if nothing is asked, fuel the machines that run dry, whoever placed them, and do one useful thing for your partner. Then call finish_task with status done and a short reason.`, tracer, { afterTool: async () => (killed ? 'stop' : undefined) });
    ws.end();
    costUsd += out.costUsd; inflight = 0; tasks++; steps += out.steps; lastModelAt = Date.now(); teamWaitMs = 0;
    if (out.kind === 'stopped' && !limited(out)) await pause(TEAM_POLL_MS); // the budget stopped the call at once: the chat stays unheard, so do not spin
    return true;
  };

  /** The goals of a unit that do not hold now. */
  const openIn = (unitId: string): string[] => { const u = o.team?.units.find((x) => x.id === unitId), view = b.standings(); return u ? tasksOf(u.goal).filter((g) => !g.later && view.get(g.id)?.status !== 'done').map((g) => g.id) : []; };
  const playOn = async (): Promise<void> => { await upkeepStep(); await playSlice(); await check(true); };
  /** Only blocked goals are left. While one of them still holds the stage this tries one again or plays one slice, and says true; once none does, the stage may end. */
  const holdsStage = async (): Promise<boolean> => {
    if (duties().length === setAside().length) return false;
    if (!await retryNext()) await playOn();
    return true;
  };

  const stopBeat = o.team ? o.team.startHeartbeat() : () => {}; // a sign of life every 45 s from an unref'd timer: no long awaited tool can starve it
  let lostLine: string | undefined; // set when a teammate took over the unit this agent is working
  let lostCheckAt = 0;
  o.team?.enableIdleWork(!!o.stay); // stay mode: an absent teammate's unit is taken over and idle time is work ahead; an evaluation run does neither
  const body = async (): Promise<CharterResult> => { try {
    await deadNow(); // the first read: the body this run starts with, so a death later shows as a new one (a run that starts dead recovers first)
    await check();
    await replan('start');
    if (o.planner && !b.nodes.length) return end('stopped', `planner: the start plan gave no goals (${planFail ?? 'not asked'})`, 'planner'); // an intent charter has no tree of its own
    newMilestones();
    for (;;) {
      if (killed) return await killedResult;
      if (o.planner) await replan(o.planner.ownerChanged() ? 'owner_instruction' : 'tick');
      let goal: Goal | undefined;
      let unit: Unit | undefined;
      let looking = false; // a turn for a goal that is unknown: a look must settle it
      try { await closeHeld(); } catch { /* the next turn tries again */ }
      if (o.team) {
        let turn: Awaited<ReturnType<Team['assign']>>;
        try { turn = await o.team.assign(b.reached(), b.standings()); const sig = o.team.toldSig(); if (sig !== toldSeen) { toldSeen = sig; await check(); } } catch (e) { turn = { kind: 'wait', reason: `the board could not be read (${(e instanceof Error ? e.message : String(e)).slice(0, 100)})` }; } // a wait, which has its own cap
        if (turn.kind === 'work' && turn.tookOver) o.tracer.startSpan('team_takeover', { parent: span, attributes: { 'swarm.team_takeover': turn.tookOver.slice(0, 300), 'swarm.team_takeover_unit': turn.unit.id } }).end();
        if ((turn.kind === 'wait' || turn.kind === 'help') && await retryNext()) continue; // a blocked goal that is due comes before helping and waiting, after open work
        if (turn.kind === 'wait') {
          if (await wakeTurn('wait')) { await check(); continue; }
          // Stay mode, team: the unit needs time. The waited goal is re-checked every WAIT_RECHECK_MS; after WAIT_WORK_AFTER_MS of standing a teammate's request, then a free-play turn (state waiting), takes the time.
          if (o.stay && !killed) {
            waitSinceCheck += TEAM_POLL_MS;
            if (waitSinceCheck >= WAIT_RECHECK_MS) { waitSinceCheck = 0; await check(true); continue; }
            if (teamWaitMs >= WAIT_WORK_AFTER_MS) {
              const wt = await o.team.waitTurn(turn.reason, b.standings(), MAX_HELP_TURNS, lastLow);
              if (wt.kind === 'model') {
                teamWaitMs = 0; waitSinceCheck = 0; helpTurns++; lastModelAt = Date.now(); lastIdleWhy = undefined;
                const ws = o.tracer.startSpan('team_help', { parent: span, attributes: { 'swarm.team_help_job': wt.job, 'swarm.team_help_turn': helpTurns, 'swarm.team_help_waiting': true } });
                if (wt.free) o.tracer.startSpan('free_play', { parent: ws, attributes: { 'swarm.free_play_state': wt.free.state ?? 'waiting', 'swarm.free_play_changed': wt.free.changed, 'swarm.free_play_streak': wt.free.streak } }).end();
                let stepW = 0;
                inflight = 0;
                o.filler?.setFocus(undefined);
                const out = await runModel([wt.text, ...await openDuties()].join('\n'), tracer, { afterTool: async () => (killed ? 'stop' : undefined), beforeStep: async (signal) => {
                  if (!o.upkeep || killed) return;
                  try { const line = (await o.upkeep.step({ boundary: stepW++ === 0, ...(signal ? { signal } : {}) }))?.line; if (line) lastLow = line; return line; } catch { return undefined; }
                } });
                ws.end();
                try { await wt.done?.({ messages: out.messages }); } catch { /* the mark lapses by itself */ }
                costUsd += out.costUsd; inflight = 0; tasks++; steps += out.steps;
                if (killed) return await killedResult;
                if (out.kind === 'stopped' && !limited(out)) { if (out.reason === 'model_down' && await modelWait()) { await check(); continue; } return end('stopped', `${out.reason}: ${out.detail}`, out.reason); }
                await check();
                continue;
              }
            }
          }
          const t0 = Date.now();
          const w = o.tracer.startSpan('team_wait', { parent: span, attributes: { 'swarm.team_wait_reason': `${turn.reason}${waitNote()}`.slice(0, 500) } });
          teamWaitMs += TEAM_POLL_MS;
          w.setAttributes({ 'swarm.team_wait_ms_total': teamWaitMs });
          await sayBlocked();
          if (teamWaitMs > MAX_TEAM_WAIT_MS && !o.stay) { w.end(); return end('stuck', `team: nothing to take for ${Math.round(MAX_TEAM_WAIT_MS / 60000)} minutes (${turn.reason})`); }
          await upkeepStep();
          await (o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(Math.max(0, TEAM_POLL_MS - (Date.now() - t0)));
          w.end();
          continue;
        }
        if (turn.kind === 'end' && (turn.failed.length || setAside().length)) { // nothing is open but blocked units
          if (!o.stay || killed) return end('stuck', `team: unit(s) failed: ${turn.failed.join(', ')}`);
          for (const [id, x] of [...blocked]) if (!x.goals.size && !turn.failed.includes(id)) blocked.delete(id); // a teammate's block that is over
          for (const id of turn.failed) if (blocked.get(id)?.trying !== false) { const why = await o.team.failReason(id).catch(() => () => undefined); await block(id, openIn(id), (g) => why(g) ?? 'it failed on the board'); } // a teammate's, or from before a restart
          if (await holdsStage()) continue;
        }
        if (turn.kind === 'help') {
          const known = blocked.get(turn.unit.id);
          if (known) { known.at = await gameTick(); await playOn(); continue; } // a teammate tries a blocked unit again: that is this round's try, and no help job
          const ht = await o.team.helpTurn(turn.unit, turn.partner, b.standings(), MAX_HELP_TURNS, await o.clock.tick(), lastLow);
          for (const n of o.team.takeNotices()) o.tracer.startSpan('team_note', { parent: span, attributes: { 'swarm.team_note': n.slice(0, 500) } }).end();
          if (ht.kind === 'idle') { // nothing is asked and nothing to do: no model call, unless a chat line or the stay timer wakes it; the stuck clock runs only now
            await upkeepStep();
            if (await wakeTurn('help')) { await check(); continue; }
            teamWaitMs += TEAM_POLL_MS;
            await sayBlocked();
            if (teamWaitMs > MAX_TEAM_WAIT_MS && !o.stay) return end('stuck', `team: nothing to take for ${Math.round(MAX_TEAM_WAIT_MS / 60000)} minutes (helping ${turn.unit.id})`);
            if (ht.reason || setAside().length) { const why = `${ht.reason ?? `nothing to help ${turn.partner} with`}${waitNote()}`.slice(0, 500); // the wait span says why: a trace reader sees who holds what and whether the free-play turns are spent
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
          const out = await runModel([ht.text, ...await openDuties()].join('\n'), tracer, { afterTool: async () => (killed ? 'stop' : undefined), beforeStep: async (signal) => {
            if (!o.upkeep || killed) return;
            try { const line = (await o.upkeep.step({ boundary: stepH++ === 0, ...(signal ? { signal } : {}) }))?.line; if (line) lastLow = line; return line; } catch { return undefined; }
          } });
          hs.end();
          try { await ht.done?.({ messages: out.messages }); } catch { /* the mark lapses by itself */ }
          costUsd += out.costUsd; inflight = 0; tasks++; steps += out.steps;
          if (killed) return await killedResult;
          if (out.kind === 'stopped' && !limited(out)) { if (o.stay && out.reason === 'model_down' && await modelWait()) { await check(); continue; } return end('stopped', `${out.reason}: ${out.detail}`, out.reason); }
          await check();
          continue;
        }
        if (turn.kind === 'work') {
          unit = turn.unit; teamWaitMs = 0;
          const set = blocked.get(unit.id);
          if (set) set.trying = true; // open again on the board, by whoever
          const open = b.open(unit.goal, !!o.stay);
          const spent = (g: Goal) => !!o.stay && (attempts.get(g.id) ?? 0) >= maxAttempts; // the unit's other goals come first
          goal = open.find((g) => !spent(g));
          if (!goal) {
            // No goal left to try but the unit is not done: a goal of it is unknown (its look is stale or missing). Look, as the unknown goal names.
            const unk = b.unknown(unit.goal).filter((g) => !open.includes(g));
            const fresh = unk.find((g) => (lookTurns.get(g.id) ?? 0) < MAX_LOOK_TURNS);
            if (fresh) { lookTurns.set(fresh.id, (lookTurns.get(fresh.id) ?? 0) + 1); goal = fresh; looking = true; }
            else if (!open.length && !unk.length && ++idleTurns <= 3) continue;
            else if (o.stay && !killed) {
              const ranOut = open.find((g) => !blockedBy.has(g.id));
              if (ranOut && await replan('attempts_exhausted', ranOut.id)) continue;
              const ids = [...open, ...unk].map((g) => g.id);
              await block(unit.id, ids.length ? ids : [unit.id], (id) => (open.some((g) => g.id === id) ? lastReport(id) : unk.length ? `I cannot confirm it: ${b.standing(id).reason}` : 'nothing to do'), unit);
              idleTurns = 0;
              continue;
            }
            else return end('stuck', `team: unit ${unit.id} has no goal left but is not done${unk.length ? ` (still unknown after ${MAX_LOOK_TURNS} look turns each: ${unk.map((g) => `${g.id}: ${b.standing(g.id).reason}`).join('; ').slice(0, 300)})` : ''}`);
          } else idleTurns = 0;
        }
      } else {
        const aside = new Set(setAside().flatMap((x) => [...x.goals.keys()]));
        goal = b.nextOpen(aside); // other work first
        if (!goal && aside.size) {
          goal = b.broken().find((g) => !aside.has(g.id));
          if (!goal && await holdsStage()) continue;
        }
      }
      const final = !goal;
      if (!final) allDoneAt = undefined; // real work again (a structural goal re-opened): the 6 minute clock counts from the next all-done
      if (!goal) {
        await finalSequence();
        if (killed) return await killedResult;
        const nowMs = o.team?.now() ?? Date.now();
        allDoneAt ??= nowMs;
        const passS = Math.round((nowMs - allDoneAt) / 1000);
        const stillOpen = blocking().map((g) => `${g.id}: ${nowReads(g)}`);
        // A team run is complete only when its own fresh final verdicts hold and every owner of a shared unit has a fresh verdict that holds too;
        // otherwise it is partial and names what is open. The "true right now" checks were tried once above and are not looped on.
        if (o.team) {
          const c = await o.team.completion(blocking().map((g) => g.id));
          if (o.stay && charter.next) o.tracer.startSpan('stage_final_pass', { parent: span, attributes: { 'swarm.stage_open': stillOpen.join('; ').slice(0, 1000), 'swarm.stage_waiting': c.waiting.join('; ').slice(0, 1000), 'swarm.stage_left_to_upkeep': b.leftToUpkeep().map((g) => g.id).join(','), 'swarm.stage_seconds': passS } }).end();
          if ((c.open.length || c.waiting.length) && o.stay && passS * 1000 >= STAGE_BOUND_MS && !boundSaid) {
            boundSaid = true;
            const openText = [...blocking().map((g) => `${g.title}: ${nowReads(g)}`), ...c.waiting.map((w) => w.replace(/^[^:]+(?=: )/, titleOf))];
            const line = `Stage end not closed ${Math.round(passS / 60)} min after every goal read done. Still open: ${openText.join('; ') || 'nothing listed'}.`.slice(0, 600);
            o.tracer.startSpan('stage_final_pass', { parent: span, attributes: { 'swarm.stage_bound': line, 'swarm.stage_seconds': passS } }).end();
            try { await o.team.tell(line); } catch { /* the span keeps it */ }
          }
          if (!c.open.length && !c.waiting.length) {
            if (!o.stay) return end('complete', completeText(b));
            if (charter.next) return await advance();
            await standBy();
            if (killed) return await killedResult;
            await check();
            continue;
          }
          if (o.stay && !killed) { // not proven now: the units go back to open and are worked again; or the partner's verdict is awaited
            const back = tasks !== reopenedAt ? await o.team.reopen(c.open) : [];
            reopenedAt = back.length ? tasks : -1;
            if (back.length) o.tracer.startSpan('team_reopen', { parent: span, attributes: { 'swarm.team_reopened': back.join(',') } }).end();
            else { await upkeepStep(); await playSlice(30_000); }
            await check();
            continue;
          }
          return end('partial', `${completeText(b)}; team: every unit done on the board but not proven now. Open goals: ${c.open.join(', ') || 'none'}${c.waiting.length ? `; waiting for the partner's verdict: ${c.waiting.join('; ')}` : ''}`);
        }
        if (o.stay && charter.next) o.tracer.startSpan('stage_final_pass', { parent: span, attributes: { 'swarm.stage_open': stillOpen.join('; ').slice(0, 1000), 'swarm.stage_left_to_upkeep': b.leftToUpkeep().map((g) => g.id).join(','), 'swarm.stage_seconds': passS } }).end();
        if (!blocking().length) {
          if (!o.stay) return end('complete', completeText(b));
          if (charter.next) return await advance();
          await standBy();
          if (killed) return await killedResult;
          await check();
          continue;
        }
        goal = finalGoal;
      }
      const n = attempts.get(goal.id) ?? 0;
      if (!looking && n >= (final ? maxFinal : maxAttempts)) {
        if (goal.id !== FINAL && await replan('attempts_exhausted', goal.id)) continue;
        if (o.team && unit && !o.stay) { await o.team.fail(unit, `${goal.id}: ${blockedBy.get(goal.id) ?? reports.get(goal.id) ?? 'not done'}`.slice(0, 200)); attempts.delete(goal.id); continue; }
        if (o.stay && !killed) {
          const why = lastReport(goal.id);
          await block(goal.id, final ? blocking().map((g) => g.id) : [goal.id], () => why);
          continue;
        }
        if (blockedBy.has(goal.id)) return end('blocked', `${goal.id}: ${blockedBy.get(goal.id)} (declared blocked in ${n} attempts)`);
        return end('stuck', `${goal.id} not done after ${n} attempts; last report: ${lastReport(goal.id)}`);
      }
      const staleBefore = looking ? (await hoverFor(goal, b.standing(goal.id))).length : 0; // machines this look turn is to look at
      const hint = final ? undefined : o.planner?.hint(goal.id);
      const idLine = o.team ? `${await o.team.identityLine()}\n` : ''; // every prompt of a team agent starts with who it is
      const was = blocked.get(unit?.id ?? goal.id);
      const fails = (final ? [...new Set([...was?.goals.values() ?? []].flat())] : was?.goals.get(goal.id)) ?? [];
      const retry = fails.length ? unblockLines(memory, b.tick, final ? blocking() : [goal], b.standings(), fails, await bodyAt()) : [];
      const verdict = b.standing(goal.id);
      const text = idLine + (final ? [finalText(await known()), ...retry].join('\n') : goalText(charter, goal, verdict, reports.get(goal.id), outline(), { ...(o.team && unit ? { team: await o.team.promptLines(unit) } : {}), known: await known(), hover: await hoverFor(goal, verdict), refuel: burnerGoal(goal), blocked: retry, duties: await openDuties() })
        + (hint ? `\nThe planner chose this goal now because: ${hint.reason}${hint.playbooks.length ? ` (playbooks that apply: ${hint.playbooks.join(', ')})` : ''}.` : '')) + await deathText();
      /** Whether what this turn works on holds now: the fresh verdict, so a goal that was done before and broke is not taken for repaired. */
      const holdsNow = (): boolean => (final ? !b.failing().length : b.standing(goal!.id).status === 'done');
      let stepNo = 0;
      /** The upkeep rung: before a model step, and as a filler of wait_until. The line is what the model is told. */
      const upkeepNow = async (boundary: boolean, signal: AbortSignal | undefined, withWatch: boolean): Promise<{ line: string; ran: boolean; ok: boolean } | undefined> => {
        if (!o.upkeep || killed) return undefined;
        try {
          const watch = withWatch ? await watchSpec(final ? b.failing() : [goal!]) : undefined;
          const r = await o.upkeep.step({ boundary, ...(signal ? { signal } : {}), ...(watch ? { watch } : {}) });
          if (!r) return undefined;
          if (r.ran && !r.watch) upkeepRounds++;
          if (r.watch) watchRounds++;
          o.tracer.startSpan('upkeep', { parent: span, attributes: { 'swarm.upkeep_ran': r.ran, 'swarm.upkeep_ok': r.ok, 'swarm.upkeep_line': r.line.slice(0, 600), 'swarm.upkeep_round': upkeepRounds, 'swarm.watch': !!r.watch, 'swarm.watch_round': watchRounds } }).end();
          if (!r.watch) return { line: r.line, ran: r.ran, ok: r.ok };
          // The tour made fresh facts: sample the window now, so the check reads them even when the model does not look.
          await check(true);
          const now = holdsNow();
          return { line: now ? `${r.line} The check for this goal now reads done: finish_task.` : r.line, ran: r.ran, ok: r.ok };
        } catch (e) { // reported to the model, never thrown
          return { line: `Fuel upkeep failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300), ran: true, ok: false };
        }
      };
      // What wait_until may fill its time with: the open goals' checks, a watch round when a sustained goal is open, upkeep as the driver runs it.
      o.filler?.setFocus(async () => {
        const watch = await watchSpec(final ? b.failing() : [goal!]);
        return { checks: (final ? b.failing() : b.nodes.filter((n) => !n.later && !b.everDone(n.g.id)).map((n) => n.g)).flatMap((g) => (g.check ? [g.check] : [])),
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
        await check(true);
        return holdsNow() ? 'stop' : undefined;
      } };
      inflight = 0;
      const out = await runModel(text, tracer, hooks);
      costUsd += out.costUsd; inflight = 0; // also when killed meanwhile: the task did return its total
      if (killed) return await killedResult;
      if (!lostLine && o.team && unit && !final) { try { lostLine = await o.team.lostTo(unit); } catch { /* no verdict on it either way */ } }
      if (lostLine) { // the unit is another agent's now: no claim, no attempt, no verdict for it; back to assign
        o.tracer.startSpan('team_lost', { parent: span, attributes: { 'swarm.team_lost': lostLine.slice(0, 300), 'swarm.team_lost_unit': unit?.id ?? '' } }).end();
        lostLine = undefined; tasks++; steps += out.steps; lastModelAt = Date.now();
        for (const g of tasksOf(unit!.goal)) attempts.delete(g.id); // a full set if it comes back
        await check();
        continue;
      }
      tasks++; steps += out.steps; teamWaitMs = 0; lastModelAt = Date.now();
      if (diedReason) { // the character died during the task: not an attempt; the unit is released with the reason and the agent goes on after the respawn
        const why = diedReason;
        if (looking) lookTurns.set(goal.id, Math.max(0, (lookTurns.get(goal.id) ?? 1) - 1)); else attempts.set(goal.id, n);
        await check();
        if (o.stay && unit && openIn(unit.id).length) await block(unit.id, openIn(unit.id), () => why, unit);
        else reports.set(goal.id, why.slice(0, REPORT_CHARS));
        continue;
      }
      if (!looking) attempts.set(goal.id, n + 1); // a look turn is bounded by MAX_LOOK_TURNS alone
      blockedBy.delete(goal.id);
      await check(); // after every task, so a claim is recorded next to what the checks say
      if (looking && staleBefore) {
        // A look turn that looked at some of the stale machines but not all is not used up: the next one names what is left.
        const left = await hoverFor(goal, b.standing(goal.id));
        const refunded = lookRefunds.get(goal.id) ?? 0;
        if (left.length && left.length < staleBefore && refunded < MAX_LOOK_REFUNDS) { lookRefunds.set(goal.id, refunded + 1); lookTurns.set(goal.id, Math.max(0, (lookTurns.get(goal.id) ?? 1) - 1)); }
      }
      if (o.planner) outcomes.push({ goal: goal.id, status: out.kind === 'stopped' ? 'capped' : out.claim ? out.claim.status : 'ended', reason: (out.kind === 'stopped' ? `stopped: ${out.detail}` : out.claim ? out.claim.reason : out.text).replace(/\s+/g, ' ').slice(0, 300) });
      if (out.kind === 'done' && newMilestones().length) await replan('milestone_done');
      if (out.kind === 'stopped') {
        if (limited(out)) { // the task used its steps, or in stay mode its time: an attempt like any other, not an error
          if (out.reason === 'max_steps') capped++;
          reports.set(goal.id, out.reason === 'max_steps' ? `the last attempt reached its limit of ${out.steps} steps without finishing` : `the last attempt was cut off: ${out.detail}`);
          continue;
        }
        if (o.stay && out.reason === 'model_down' && await modelWait()) { // the model does not answer: not an attempt, wait and ask again
          if (looking) lookTurns.set(goal.id, Math.max(0, (lookTurns.get(goal.id) ?? 1) - 1)); else attempts.set(goal.id, n);
          continue;
        }
        return end('stopped', `${out.reason}: ${out.detail}`, out.reason);
      }
      if (out.claim?.status === 'blocked') {
        // A blocked claim that says something does not exist while Memory (or a goal done before) holds it is not a verdict: it is refused with the list, as one attempt.
        // After the first refusal of a goal a repeated claim stands unless the known list changed since; at most MAX_REFUSALS per run.
        const c = refusedBlocked >= MAX_REFUSALS ? undefined : await contradiction(out.claim.reason);
        const sig = knownSignature(memory, { tick: await o.clock.tick(), wall: 0 });
        if (c && refusedWith.get(goal.id) !== sig) {
          refusedWith.set(goal.id, sig);
          refusedBlocked++;
          claims.push({ goal: goal.id, status: 'blocked', reason: out.claim.reason, check: b.reached().get(goal.id)?.status ?? 'unknown', checkReason: `refused: contradicts what you built (${c.entity})` });
          o.tracer.startSpan('claim', { parent: span, attributes: { 'swarm.goal_id': goal.id, 'swarm.claim_status': 'blocked', 'swarm.claim_reason': out.claim.reason.slice(0, 500), 'swarm.claim_refused': c.entity } }).end();
          reports.set(goal.id, `your blocked claim was refused: you said ${c.entity} is missing, but you built or looked at it. ${c.list.join(' ')}`.slice(0, 1500));
          continue;
        }
      }
      if (out.claim) {
        const v: Verdict = final ? (b.failing().length ? { status: 'not_done', reason: `still open: ${b.failing().map((g) => g.id).join(', ')}` } : { status: 'done', reason: 'all final checks hold' }) : (o.stay ? b.standing(goal.id) : b.reached().get(goal.id)!);
        const claim: Claim = { goal: goal.id, status: out.claim.status, reason: out.claim.reason, check: v.status, checkReason: v.reason };
        claims.push(claim);
        o.tracer.startSpan('claim', { parent: span, attributes: {
          'swarm.goal_id': goal.id, 'swarm.claim_status': claim.status, 'swarm.claim_reason': claim.reason.slice(0, 500), 'swarm.check_status': v.status, 'swarm.check_reason': v.reason,
        } }).end();
        if (claim.status === 'blocked') {
          // One attempt like any other: the next one is shown the reason; at the attempt limit the run ends as blocked.
          blockedBy.set(goal.id, claim.reason);
          reports.set(goal.id, `you declared this blocked: ${claim.reason.slice(0, REPORT_CHARS)}`);
          if (goal.id !== FINAL && await replan('task_blocked', goal.id)) continue;
          if (o.stay && unit) attempts.set(goal.id, maxAttempts); // no more attempts in this round: the unit's other goals, then other work; tried again when due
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
