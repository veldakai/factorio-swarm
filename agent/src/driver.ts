// The charter driver: hands the operator the next unfinished goal, lets it work one task, checks the goal
// from what the agent has looked at (Memory), and repeats until the charter is done or the run must stop.
// Pure logic: the task runner, the Memory, the game clock and the tracer are passed in.
import type { Memory } from '../../rig/src/memory.ts';
import { dropLines } from './drops.ts';
import { deathsNear, ownBodies } from './bodies.ts';
import { deathLine, DEATH_KIND, type DeathFact, type DeathWatch } from './death.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { namesSurface } from './board-surface.ts';
import { Beliefs, type LatchState } from './beliefs.ts';
import { contradicted, knownLines, knownNames, knownSignature, knownThings, staleOf, toldLines } from './known.ts';
import { BURNERS } from '../../rig/src/routines/refuel.ts';
import type { ScienceJob } from './science.ts';
import type { Reflection } from './reflect-run.ts';
import { ordersBeside } from './reflect.ts';
import { FIRST_JOB, ORDER_TASK, TRIED_BEFORE } from './order-texts.ts';
import { frameFor, type Frame, type ProductionView } from '../../rig/src/production.ts';
import { namedItems, type Chest } from './chests.ts';
import { PLAIN_CHEST, placesIn } from './store.ts';
import { itemsOf, lookedLongAgo, madeItem, madeOn, noteBlocked, noteMade, restsFor, type Planets } from './planets.ts';
import { DRILLS_SEEN, DRILLS_TICKS, entityNames, evaluate, rateFrames, STOCK_MINUTES, tasksOf, type Charter, type Goal, type GameEvent, type LookSample, type Results, type Verdict } from './goals.ts';
import { ghostsLine } from './ghosts-tool.ts';
import type { CombatLoop } from './combat.ts';
import type { AttackWatch } from './fight-tool.ts';
import type { FinishClaim, StopCause } from './loop.ts';
import type { Attrs, Tracer } from './trace.ts';
import type { Planner, PlanEvent, TaskOutcome } from './planner.ts';
import { ORDER_STOP, type Upkeep } from './upkeep.ts';
import { afterDonePrompt, FREE_PLAY_SLOW_MS, FreePlay, researchLine, type HelpTurn, type Team, toolCalls, type Unit, unitText } from './team.ts';
import { KnownOrders, idOf, orderWatch, textOf, urgentOrder } from './order-watch.ts';
import { blockedText, goOnText, gotSomethingDone, linesFree, ofShip, OrderPace, orderLines, placesOf, refuseBlocked, sameReason, SIDE_EVERY_TICKS, SideTurns, REST_WORK_MS, REAL_WORK_MS, MAX_CHAINED_ROUNDS, type Seen } from './order-pace.ts';
import { LEASH_TILES } from './trips.ts';
import { FIRST, isMet, needIn, needLine, needRule, needWords, type Known, type Need, type NeedRule } from './needs.ts';
import type { Wanted } from './projects.ts';
import { headline, shortNote, type Msg, type Proposal } from './board.ts';
import { didWork, newWork } from './tool-work.ts';
import { ranItsCourse, Turns, watchSpec, type RunOne, type TurnKind, type TurnOptions, type TurnResult } from './turn.ts';
import { stillAboard, type Away } from './whereabouts.ts';
import { names, tellsToTravel } from './passenger-tool.ts';
import { HOME } from '../../rig/src/place.ts';
import { MAX_WAIT_MS, POLL_MS, Waiter, type Waited, type WaitOptions } from './wait.ts';
import type { Focus, Job } from './filler.ts';
export { MAX_ORDER_TURNS, ORDER_REST_TICKS } from './order-pace.ts';
export { charterSig, latchMatches, type LatchEntry, type LatchState } from './beliefs.ts';
export { BUDGET_WAIT_MS, MODEL_BACKOFF_MS, MODEL_DOWN_MAX_MS, REFUSAL_WAIT_MS, type RunOne, type TaskHooks } from './turn.ts';
import { ALL_DONE_LINE, plainWords, stageDoneLine, stageOpenLine, stageSkipLine, stuckLine } from './chat-words.ts';

/** Longest a team member waits in one run for a unit to become claimable (partner busy, earlier units open). */
export const MAX_TEAM_WAIT_MS = 10 * 60_000;
/** Stay mode, team: a wait that has lasted this long makes the agent available for other work (a teammate's request, then free play). */
export const WAIT_WORK_AFTER_MS = 30_000;
/** Tasks one run spends helping a partner's part; after that it waits. */
export const MAX_HELP_TURNS = 8;
/** A stage end that has not closed this long after every goal first read done is said once on the board and in a span, with what is open. */
export const STAGE_BOUND_MS = 6 * 60_000;

/** A stand-by model call at least this often (stay mode). */
export const STAND_BY_MS = 5 * 60_000;
/** Away from Nauvis, after AWAY_IDLE_TURNS stand-by turns in a row that did no work, the next one comes only this long after. */
export const AWAY_IDLE_MS = 30 * 60_000, AWAY_IDLE_TURNS = 2;
/** The same while an order rests after a block, and for free play then: so an hour with such an order holds little more idle time than when it was tried again and again. The other work costs some more model calls (about 20 an hour in the simulation). */
const REST_STAND_BY_MS = 3 * 60_000, REST_PLAY_MS = 75_000;
/** Stay mode: a blocked goal is tried again this many game ticks after its last failure (2, 5, then every 10 minutes), and after a quarter of that when something relevant changed. Never given up. */
export const RETRY_TICKS = [2, 5, 10].map((min) => min * 3600);
/** A goal whose fresh looks could not tell it when its task ended (Verdict.untold) is not handed out again for this many game ticks (30 minutes): more looks do not tell more. Kept for this process only. */
export const UNTOLD_TICKS = 30 * 3600;
/** Stay mode, the charter has a next stage: a goal blocked for this long (5 game minutes) no longer holds the stage; it moves on as an open duty. */
export const STAGE_HOLD_TICKS = 5 * 3600;
/** Running research whose progress reads the same in two looks this far apart is starved: it waits for packs, not for time. */
export const STARVED_TICKS = 2 * 3600;
/** How the reason of a goal set aside for research starts: it is nobody's job, holds the stage and is not said in chat. */
const RESEARCH_WAIT = 'waiting for the research of ';
const ON_BOARD = 'it failed on the board';
/** How the reason starts of a goal that is not worked here: its item is made on another planet, or it was blocked here twice for one reason (planets.ts). Nothing here can end it, so nobody is told to. */
const MADE_ELSEWHERE = 'its goods are on ', RESTS_HERE = 'it rests here, blocked twice for the same reason: ';
const notHere = (why: string): boolean => why.startsWith(MADE_ELSEWHERE) || why.startsWith(RESTS_HERE);
/** A look turn that left fewer stale machines than it found is not counted, at most this many times per goal and run. */
export const MAX_LOOK_REFUNDS = 8;

export const MAX_ATTEMPTS = 3;
/** Look turns per run for a team unit that has no open goal but is not done (a goal of it is unknown). */
export const MAX_LOOK_TURNS = 4;
/** The team's chests are read again for the goal checks after this many game ticks (30 s). */
export const CHESTS_EVERY_TICKS = 1800;
/** Blocked claims refused for contradicting Memory, per run. */
export const MAX_REFUSALS = 3;
/** Model attempts at the final check, each after the coded sequence (refuel round, production look, evaluate). */
export const MAX_FINAL_ATTEMPTS = 2;
const SIGNAL_CHECK_MS = 8000;
/** Plans one run may ask for, a stop against a planner that keeps changing the tree. */
export const MAX_REPLANS = 30;
const REPORT_CHARS = 400;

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
  /** What the whole team saw in chests (chests.ts allTeamChests): a product they hold plenty of needs no more making. */
  chests?: () => Promise<Chest[]>;
  /** How many of an item the robots can bring to the agent or to one of these places; undefined: not known now. It may open the map, seldom (store.ts storeEyes). */
  inStore?: (item: string, places: Pos[]) => Promise<number | undefined>;
  /** The chat lines of humans after this tick of the chat's clock, oldest first. */
  humansSaid?: (since: number) => Promise<{ tick: number; text: string }[]>;
  /** What is used up next on this planet, in words (science.ts). */
  runsOut?: () => Promise<string | undefined>;
  /** The refuel round (tops up every remembered burner machine and hovers it). Run by the final sequence when a final check is open and there is no upkeep (with upkeep, upkeep.supply is the one code path); its result goes on the span. */
  refuelRound?: () => Promise<unknown>;
  /** The fuel upkeep rung (agent/src/upkeep.ts): run between model steps, one line to the model when it acted. Without it nothing is refuelled unasked. */
  upkeep?: Upkeep;
  /** wait_until's filler (agent/src/filler.ts): told what the open goals are before every task, and cleared at the end of the run. */
  filler?: { setFocus(f: (() => Promise<Focus | undefined>) | undefined): void; setJobs?(f: ((forFlight?: boolean) => Promise<Job[]>) | undefined): void };
  /** This agent is called to mend a broken line (agent/src/losses-line.ts): a wait ends, mend does it. */
  lineCalled?: () => boolean;
  /** The job of building again what an attack destroyed (agent/src/losses.ts), when it is this agent's turn. Stay mode only. */
  mend?: () => Promise<string | undefined>;
  /** Mends a broken line this agent is called to (losses-line.ts), by code: always, whatever the orders. Stay mode only. */
  mendLines?: () => Promise<void>;
  /** The job of closing a gap in poles, belts or pipes (agent/src/ghost-sweep.ts), when it is this agent's. Stay mode only. */
  gaps?: () => Promise<{ text: string; done(): Promise<void> } | undefined>;
  /** The job of clearing a reported belt jam (agent/src/belt-duty.ts), when it is this agent's. Stay mode only. */
  jam?: () => Promise<{ text: string; done(): Promise<void> } | undefined>;
  /** The job of moving drills off mined-out ground (agent/src/drill-duty.ts) or of a good that fell (fall-duty.ts), when it is this agent's; on every planet.
   *  waits: every open order of the agent waits, so the job is taken before it stands (not all: openOrder in drill-duty.ts). left: the task was cut off. Stay mode only. */
  /** A look for the team that is nobody's job (supply-duty.ts): taken between tasks whatever the role. */
  watch?: () => Promise<void>;
  drills?: (waits: boolean) => Promise<{ text: string; done(): Promise<void>; left?(): Promise<void> } | undefined>;
  /** The team's job for the step that holds science back (agent/src/science.ts), when it is this agent's. Stay mode only. */
  science?: () => Promise<ScienceJob | undefined>;
  /** The job of filling the research queue (agent/src/research-duty.ts), when it is this agent's turn. Stay mode only. */
  research?: () => Promise<string | undefined>;
  /** The agent's own look back every 15 minutes (agent/src/reflect-run.ts). Stay mode only. */
  reflect?: Pick<Reflection, 'between' | 'taskEnded' | 'lines' | 'task'>;
  /** The base has no power at all: no look back begins. */
  powerOut?: () => Promise<boolean>;
  /** The standing combat role (agent/src/combat.ts). Stay mode only. */
  combat?: Pick<CombatLoop, 'drops' | 'step'> & Partial<Pick<CombatLoop, 'held'>>;
  /** New attack alerts (agent/src/fight-tool.ts): one line in the next prompt, and it ends a wait. */
  attack?: AttackWatch;
  /** What a human put first for this agent on the board (Board.orders), as text. */
  orders?: () => Promise<string[]>;
  /** What the model is told beside this order (its id) when its places are on another surface than the agent (whereabouts.ts orderFrom). Never part of the order's text, by which orders are known. */
  orderPlace?: (id: string) => string | undefined;
  /** Every order posted for this agent, reported ones too (Board.posted): what the running task is checked against. Default: orders. */
  posted?: () => Promise<string[]>;
  /** Set while the agent is not on Nauvis (whereabouts.ts): the goals and the team's work are of the base at home and wait. Stay mode only. */
  away?: () => Away | undefined;
  /** Whether there is a fight or a fall-back: orders end no task meanwhile. */
  fighting?: () => boolean;
  /** The task made for an order (its plan id) ended with finish_task (Board.orderTaskEnded). */
  orderEnded?: (id: string, claim: FinishClaim, text: string, /** What the order waits for after it. */ needs: NeedRule) => Promise<unknown>;
  /** What this order (its plan id) waits for by its last task (Board.need). */
  orderNeed?: (id: string) => Need | undefined;
  /** What was done on this order (its plan id) before, as one line (Board.workedNote). */
  orderWorked?: (id: string) => string | undefined;
  /** A task for this order begins (its plan id), or has ended (undefined): Board.orderRunning. */
  orderRunning?: (id?: string) => Promise<unknown>;
  /** The notes on this order (its plan id) on the board, the newest last: what its tasks reported. */
  orderNotes?: (id: string) => string[];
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
  /** Whether the base is past this stage (run.ts: a later stage begins in a base like this, or a teammate plays it). Stay mode, a charter with a next only. */
  outgrown?: () => Promise<boolean>;
  /** Waits in team mode, milliseconds; a test replaces them. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Play-session mode (--stay): the run does not end while goals are open and it can act (units marked done by an earlier run are reopened when the
   * senses say they do not hold), and when everything holds it stands by: upkeep, and one model call every helpEveryMs or when chatWaiting says a chat line arrived.
   */
  stay?: { chatWaiting?: () => Promise<boolean>; helpEveryMs?: number; waitMs?: number; /** Says one line in game chat (hands.chat, no model turn). Without it the stuck line goes to the board only. */ say?: (line: string) => Promise<void>; /** An order or a line naming this agent is waiting: after one chat abort of a final sequence only this stops the next one. */ chatUrgent?: () => Promise<boolean>; /** Owner lines served so far: a turn in which it grew says nothing about its goal by claiming blocked. */ served?: () => number; /** A full stop of an owner holds: the team's build job rests. */ stopped?: () => boolean; /** Empties the hand and closes any window: run after a final sequence was stopped by chat. */ settle?: () => Promise<void> };
};

export type GoalLine = { id: string; title: string; depth: number; status: Verdict['status']; reason: string };

/** What the operator declared with finish_task, next to what the checks said right after that task. */
export type Claim = { goal: string; status: FinishClaim['status']; reason: string; check: Verdict['status']; checkReason: string };

export type CharterResult = {
  /** blocked: the operator declared a goal blocked. stopped: budget, timeout, refusal or model error (a task that hit its step cap is not one; in stay mode those are waited out, turn.ts). */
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
  if (c.kind === 'rate') return `when the production window (look_production, time frame ${frameFor(c.windowMinutes) ?? 'none: at most 60 minutes'}) shows ${c.item} made at ${c.perMinute} per minute or more, or when nobody needs more: machines that could make that much were seen and over half of all that make it stand on full output (look_by_hand, at most 10 minutes ago)${g.sustainMinutes === undefined ? '' : ', with the machines that use it seen supplied'}, or the chests your team looked into hold more than ${STOCK_MINUTES} minutes of it`;
  if (c.is === 'output_into') return `when you have looked at ${c.count} ${c.entity} (hover each)${c.on ? ` that mines ${c.on} and` : ''} whose output arrow points into a ${c.into.join(' or ')}`;
  if (c.is === 'on_resource') return `when you have looked at ${c.count} ${c.entity} (hover each) and it is mining ${c.resource}`;
  if (c.is === 'has_fuel') return `when you have looked at ${c.count} ${c.entity} (hover each) and each holds ${(c.min ?? 1) > 1 ? `at least ${c.min}` : 'some'} fuel`;
  if (c.is === 'holds_item') return `when you have looked at ${c.count} ${entityNames(c).join(' or ')} (hover each) and each holds at least ${c.min} ${c.item}`;
  if (c.is === 'working_count') return `when you have looked at ${c.count} ${c.entity} (hover each) and its status is working`;
  if (c.is === 'has_modules') return `when look_by_hand has seen ${c.count} ${entityNames(c).join(' or ')}${c.item ? ` making ${c.item}` : ''} with a module inside`;
  if (c.is === 'limited') return `when you have looked at ${c.count} ${entityNames(c).join(' or ')} (hover each) with a limit on their slots`;
  if (c.is === 'dead_at_most') return `when look_by_hand has seen at least ${DRILLS_SEEN} drills in the last ${DRILLS_TICKS / 3600} minutes (several looks of radius 60 side by side: a large base is more than one look reads) and at most ${c.count} of them stand without ore (look again where you took them down)`;
  if (c.is === 'runs_itself') return `when look_by_hand shows ${c.count} ${entityNames(c).join(' or ')}${c.item ? ` making ${c.item}` : ''} ${c.packs ? `whose ${c.packs.join(' and ')} arrive by themselves (none carried or filled by hand; other packs do not count here)` : 'whose inputs all arrive by themselves (none carried or filled by hand)'}`;
  if (c.is === 'research') return c.state === 'done' ? `when the research screen (look_technologies) shows ${c.tech} researched` : `when ${c.tech} is being researched or queued (look_technologies or look_research)`;
  if (c.is === 'inventory_at_least') return `when you have looked at your inventory and it holds at least ${c.count} ${c.item}`;
  if (c.is === 'seen_at_least') return `when you have looked around and seen at least ${c.count} ${entityNames(c).join(' or ')}`;
  return `when you have looked at a ${c.entity} and its status is ${c.status}`;
}

/** What the prompt adds from Memory: the known list, and the remembered ones a look_at should go to. */
export type PromptExtras = { /** Jobs that come before the goal: they stand above it. */ first?: string[]; team?: string[]; known?: string[]; hover?: string[]; /** The goal is about burner machines: refuel_round settles it in one call. */ refuel?: boolean; /** The goal was blocked: what unblockLines says. */ blocked?: string[]; /** Goals earlier stages left open (dutyLines). */ duties?: string[] };

/** The goal text one task gets: the charter, the goal, what Memory holds of what the agent built, and the short last-attempt line. */
export function goalText(charter: Charter, goal: Goal, verdict: Verdict | undefined, lastReport?: string, outline?: string[], extras: PromptExtras = {}): string {
  const profile = Object.entries(charter.profile).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`).join('; ');
  const lines = [
    `Charter ${charter.name} v${charter.version}: ${charter.text}`,
    ...(profile ? [`Profile: ${profile}`] : []),
    ...(outline?.length ? ['The charter expects these goals, in this order (x = done):', ...outline] : []),
    ...extras.first ?? [],
    `Your goal ${extras.first?.length ? 'after that' : 'now'}: ${goal.title}`,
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
  return [`${TRIED_BEFORE}, so do not repeat it: find out why the check fails, then fix that.`,
    ...goals.map((g) => `Failing check: "${g.title}" counts as done ${howChecked(g)}. It reads now: ${view.get(g.id)?.reason ?? 'not looked at'}.`),
    ...(things.length ? [`The entities it is about: ${things.map((k) => k.line).join('; ')}.`] : names.length ? [`You know of no ${names.join(' or ')} yet.`] : []),
    `What the last tries reported: ${fails.map((f) => JSON.stringify(f)).join('; ')}.`,
    'Any sensible fix is allowed, also one nobody planned: turn, move, replace or rebuild a machine, or meet the check with another one somewhere else.'];
}

/** A goal an earlier stage left open: kept in Memory (kind 'duty', key goal id), so it survives the change of stage and, with the saved Memory, a restart. */
type Duty = { goal: Goal; stage: string; why: string };
const DUTY = 'duty';
/** The open duties of earlier stages, each with its check as it reads now; one that holds is forgotten. held keeps the sustained goals' counts between calls. */
export function dutyLines(memory: Memory, tick: number, charter: Charter, held: { since: Map<string, number>; looks: Map<string, LookSample[]>; planets?: Planets }): string[] {
  const all = memory.keys(DUTY).flatMap((k) => { const d = memory.recall<Duty>(DUTY, k, { tick, wall: 0 })?.value; return d ? [d] : []; });
  const now = evaluate({ ...charter, goals: all.map((d) => d.goal) }, { memory, events: [], tick, ...held });
  const open = all.filter((d) => { const done = now.get(d.goal.id)?.status === 'done'; if (done) memory.forget(DUTY, d.goal.id); return !done && !madeOn(held.planets, memory.surface, madeItem(d.goal)); });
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

  // The run is over: a kill, or a turn after which it cannot go on. Everything in flight is abandoned; the body stops at its next look at this.
  let killed = false;
  let killedDone: (r: CharterResult) => void = () => {};
  const killedResult = new Promise<CharterResult>((r) => { killedDone = r; });
  const say = (line: string): Promise<void> => sayLine(line), chatWaiting = o.stay?.chatWaiting;
  const waiter = new Waiter({
    tracer: o.tracer, parent: span, killed: () => killed, upkeep: () => turns.upkeep({ boundary: true }),
    ...(chatWaiting ? { chat: chatWaiting } : {}), ...(o.team ? { board: () => o.team!.waitSig() } : {}),
    world: async () => { await check(true); return JSON.stringify([[...b.standings().values()].map((v) => v.status), b.failing().map((g) => g.id), turns.low]); },
    ...(o.sleep ? { sleep: o.sleep } : {}), ...(o.stay?.waitMs !== undefined ? { pollMs: Math.min(o.stay.waitMs, MAX_WAIT_MS) } : {}),
  });
  /** An URGENT or POWER order waits to be tried, or is worked on: coded upkeep waits for it. One given back, blocked or resting does not. */
  const urgentWaits = async (): Promise<boolean> => (await awake(await orderTexts())).some((x) => urgentOrder(x) && (x === workingOrder || !pace.tried(x)));
  const turns = new Turns({
    urgent: urgentWaits,
    agent: o.agent, runOne: o.runOne, tracer: o.tracer, parent: span, stay: !!o.stay, killed: () => killed, waiter, say,
    ...(o.signal ? { signal: o.signal } : {}), ...(o.upkeep ? { upkeep: o.upkeep } : {}), ...(o.filler ? { filler: o.filler } : {}), ...(o.death ? { death: o.death } : {}), ...(chatWaiting ? { chat: chatWaiting } : {}),
  });

  const alone: Planets = {};
  let planets: Planets | undefined, planetsAt = -Infinity; // read and written at the pace of the chests
  /** Changes what the team knows of the planets; a busy board leaves it as it was read last. */
  const changePlanets = async (change: (p: Planets) => void): Promise<void> => {
    try { if (o.team) planets = await o.team['board'].planets(change); else change(planets = alone); } catch { /* the next one tries again */ }
  };
  /** Shares what this agent's looks showed of the charter's items, wherever it is, and reads what the others saw. */
  const sharePlanets = async (tick: number): Promise<void> => {
    if ((tick >= planetsAt && tick - planetsAt < CHESTS_EVERY_TICKS) || !itemsOf(charter.goals).length) return;
    planetsAt = tick;
    await changePlanets((p) => noteMade(p, memory, charter, o.agent, tick));
    held.planets = planets;
  };
  let chestsAt: number | undefined, teamsChests: Chest[] | undefined; // read from the board at most every CHESTS_EVERY_TICKS: a check follows every tool
  /** Evaluates the goals from Memory, squares them with the teammates' words on the board, saves the state and, unless quiet, writes the evaluate span. */
  const check = async (quiet = false, final = false): Promise<void> => {
    if (off() && !final) return; // what is seen elsewhere says nothing of the goals at home
    const tick = await o.clock.tick();
    if (o.chests && (chestsAt === undefined || tick - chestsAt >= CHESTS_EVERY_TICKS || tick < chestsAt)) { chestsAt = tick; teamsChests = await o.chests().catch(() => teamsChests); }
    await sharePlanets(tick);
    b.evaluate(tick, final, teamsChests, planets);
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
  const duties = (): Blocked[] => (o.stay && charter.next ? setAside().filter((x) => !onResearch(x) && b.tick - x.since >= STAGE_HOLD_TICKS) : []);
  /** The conditions that hold up the end of the stage or run. */
  const blocking = (): Goal[] => { const left = new Set([...b.leftToUpkeep().map((g) => g.id), ...duties().flatMap((x) => [...x.goals.keys()])]); return b.failing().filter((g) => !left.has(g.id)); };
  const nowReads = (g: Goal): string => b.now(g.id).reason;
  const outline = (): string[] => {
    const reached = b.reached(), broken = new Set(o.stay ? b.broken().map((g) => g.id) : []);
    return b.nodes.filter((n) => n.g.check && !n.later).map((n) => { const v = reached.get(n.g.id)!; return `${'  '.repeat(Math.max(0, n.depth - 1))}[${v.status === 'done' && !broken.has(n.g.id) ? 'x' : ' '}] ${n.g.title}${v.source ? ` (${v.reason})` : ''}`; });
  };

  const idle = { unit: '', n: 0 }; // how often in a row a unit was handed out with nothing to do in it
  let helpTurns = 0, toldSeen = '[]'; // toldSeen: the teammates' words the verdicts above were evaluated with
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
  let refusedBlocked = 0;
  const refusedWith = new Map<string, string>(); // goal id to what the agent knew when its blocked claim was refused
  const claims: Claim[] = [];
  const record = (c: Claim, check: Attrs): void => { claims.push(c); o.tracer.startSpan('claim', { parent: span, attributes: { 'swarm.goal_id': c.goal, 'swarm.claim_status': c.status, 'swarm.claim_reason': c.reason.slice(0, 500), ...check } }).end(); };
  const end = (outcome: CharterResult['outcome'], detail: string, stopReason?: StopCause | 'planner'): CharterResult => {
    const { tasks, steps, capped, upkeepRounds, watchRounds, costUsd } = turns; // the cost has that of a task that was abandoned (killed) in it
    // The summary is what stands now: a goal that can decay and does not hold now is not reported done.
    const shown = b.report();
    span.setAttributes({ 'swarm.outcome': outcome, 'swarm.tasks': tasks, 'swarm.steps': steps, 'swarm.cost_usd': costUsd, 'swarm.upkeep_rounds': upkeepRounds, 'swarm.watch_rounds': watchRounds, 'swarm.goals_done': b.countDone(shown), 'swarm.capped_tasks': capped, ...b.attributes(shown, shown) });
    for (const c of claims) span.setAttributes({ [`swarm.claim.${c.goal}`]: `${c.status}: ${c.reason} | check ${c.check}: ${c.checkReason}` });
    if (outcome === 'complete') span.setStatus('OK'); else span.setStatus('ERROR', `${outcome}: ${detail}`);
    span.end();
    return { outcome, detail, ...(stopReason ? { stopReason } : {}), goals: b.nodes.map(({ g, depth }) => ({ id: g.id, title: g.title, depth, ...shown.get(g.id)! })), tasks, steps, costUsd, claims, capped, refusedBlocked, upkeepRounds, watchRounds };
  };

  // What Memory holds of what the agent built, for the prompts, and the entities the goals done so far already stand for.
  const bodyAt = async (): Promise<Pos | undefined> => { try { return await o.where?.(); } catch { return undefined; } };
  const known = async (): Promise<string[]> => [...knownLines(memory, { tick: await o.clock.tick(), wall: 0 }, await bodyAt(), undefined, o.mine), ...(o.team ? toldLines(memory, o.team.now()) : [])];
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
  const onAbort = () => {
    killed = true;
    void (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([check(), new Promise((r) => { timer = setTimeout(r, SIGNAL_CHECK_MS); })]); } catch { /* the span of the last task stays */ }
      clearTimeout(timer); // it would keep the process up
      const why = o.signal?.reason instanceof Error ? o.signal.reason.message : 'signal';
      killedDone(end('stopped', `interrupted: ${why}`, 'interrupted'));
    })();
  };
  if (o.signal?.aborted) onAbort(); else o.signal?.addEventListener('abort', onAbort, { once: true });
  const drop = () => { o.signal?.removeEventListener('abort', onAbort); o.filler?.setFocus(undefined); o.filler?.setJobs?.(undefined); };
  /** A model turn (turn.ts). After a result with which the run cannot go on it ends here, the same for every kind of turn. */
  // A walk of the task that found the body walled in, with no walk arriving after it: the team is told, once for each ring.
  const walledSaid = new Set<string>();
  const sayWalledIn = async (messages: Parameters<typeof toolCalls>[0] = []): Promise<void> => {
    const last = toolCalls(messages).filter((c) => c.name === 'walk_to').at(-1), why = String(last && !last.ok ? last.out.reason : '');
    const ring = /walled in, no path: (the ring round you is .*?)(?=; way out|; no single|$)/.exec(why)?.[1];
    if (!ring) return;
    // The nearest group comes first and water's side depends on where the body stands: neither makes another ring.
    const key = ring.replace('the ring round you is ', '').split('; ').map((g) => g.replace(/^water on the \w+$/, 'water')).sort().join('; ');
    if (walledSaid.has(key)) return;
    walledSaid.add(key);
    try { await o.team?.['board']?.message(o.agent, 'all', `I am walled in: ${ring}. I need a way out.`); } catch { walledSaid.delete(key); }
  };

  const modelTurn = async (kind: TurnKind, text: string, opts: TurnOptions & { /** The order this task is for ("ID: text"). */ order?: string; /** A wait of the task was ended or refused for a newer order. */ onNamed?: () => void; /** Nothing of the last look back stands in it. */ bare?: boolean } = {}): Promise<TurnResult> => {
    const posted = o.posted ?? o.orders, note = orderNote, { order: own, onNamed, bare, ...rest } = opts, seen = o.stay && !bare && kind !== 'stuck_chat' && !o.stay.stopped?.() ? o.reflect?.lines() ?? [] : [], full = [...(note ? [note] : []), text, ...dropLines(memory), ...seen].join('\n');
    orderNote = undefined;
    const watch = posted ? orderWatch({ posted, ...(o.orders ? { open: o.orders } : {}), known: knownOrders, ...(own ? { own, untried: async (xs: string[]) => (await awake(xs)).filter((x) => !pace.tried(x)).sort(byWork(xs)), ...(onNamed ? { onNamed } : {}) } : {}), ...(o.fighting ? { fighting: o.fighting } : {}) }) : undefined;
    const waiting = besides;
    let over: string | undefined;
    const ordered = watch && (async (inFight?: boolean, idle?: boolean): Promise<string | undefined> => {
      const said = await watch(inFight, idle);
      if (said || inFight || idle || over || !waiting.length || o.fighting?.()) return said ?? over;
      const x = (await ripe(waiting, true))[0]; // what would wake it: its time, news, the lead's word
      return over = x && `Your order ${idOf(x)} may go on now: this other work ends, the order goes first.`;
    });
    const r = await turns.modelTurn(kind, full, { ...rest, ...(ordered ? { ordered } : {}) });
    await sayWalledIn(r.messages);
    if (r.kind === 'ordered') orderNote = r.why;
    else if (note && !r.steps) orderNote = note; // the model was not called: still to be said
    taskEnded = true;
    if (ranItsCourse(r)) o.reflect?.taskEnded(r.kind === 'claim' ? `${r.claim.status}: ${r.claim.reason}` : r.kind === 'done' ? `ended: ${r.text}` : r.kind === 'capped' || r.kind === 'tool_timeout' ? `cut off: ${r.detail}` : '');
    if (r.kind === 'budget' || r.kind === 'stopped') {
      await check();
      if (!killed) { killed = true; drop(); killedDone(end('stopped', `${r.reason}: ${r.detail}`, r.reason)); }
    }
    return r;
  };
  let taskEnded = false; // a task ended since the last one made for an order
  const knownOrders = new KnownOrders(); // this run
  let orderNote: string | undefined; // why the last task was ended by the orders: the first line of the next one
  const pace = new OrderPace(); // this run (not kept over a restart)
  let workingOrder: string | undefined; // the order whose own task runs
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
    turns.addCost(r.costUsd);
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
    let chatWatch: ReturnType<typeof setInterval> | undefined, orderWatcher: typeof chatWatch;
    const seq = o.tracer.startSpan('final_sequence', { parent: span, attributes: { 'swarm.finals_open': b.failing().length } });
    try {
      // The upkeep's supply is the one code path: coal from a remembered chest first, then the round. Without upkeep the plain round runs.
      // A chat line that arrives during the supply stops it at its next safe point (once; a line already waiting at the start does not), so the owner is not left waiting for the round.
      const chatStop = new AbortController();
      // After one such stop in this run, chatter does not stop the next final sequence: only an order or a line naming this agent does (chatUrgent).
      const watch = chatAborted ? o.stay?.chatUrgent : o.stay?.chatWaiting;
      const chatAtStart = await watch?.().catch(() => false);
      chatWatch = watch && !chatAtStart ? setInterval(() => { void watch().then((w) => { if (w) chatStop.abort(); }).catch(() => {}); }, 2000) : undefined;
      // An urgent order stops the supply the same way, or keeps it from starting; the next final check runs it.
      const orderStop = new AbortController(), urgentLook = async () => { if (await urgentWaits()) orderStop.abort(ORDER_STOP); };
      await urgentLook();
      orderWatcher = setInterval(() => { void urgentLook().catch(() => {}); }, 2000);
      const sig = AbortSignal.any([...(o.signal ? [o.signal] : []), chatStop.signal, orderStop.signal]);
      const supply = o.upkeep ? () => o.upkeep!.supply({ signal: sig, ...(refusedSources.length ? { skip: [...refusedSources] } : {}) }) : o.refuelRound;
      if (supply && b.failing().length && !killed && !orderStop.signal.aborted) {
        ran = true;
        try {
          const res = await supply();
          for (const p of (res as { refused?: { x: number; y: number }[] } | undefined)?.refused ?? []) if (!refusedSources.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 0.5)) refusedSources.push({ x: p.x, y: p.y });
          seq.setAttributes({ 'swarm.refuel': JSON.stringify(res).slice(0, 1500) });
          if (orderStop.signal.aborted) seq.setAttributes({ 'swarm.order_abort': 'supply stopped by an urgent order' });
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
      if (orderWatcher) clearInterval(orderWatcher);
      if (ran && !killed) await check(false, true); // the evaluate span, whatever happened above (a kill has written its own)
      seq.setAttributes({ 'swarm.finals_open_after': b.failing().length });
      seq.end();
    }
  };

  let reopenedAt = -1; // the count of model turns when the final pass last reopened units: once per turn, so a check that flips cannot spin
  let allDoneAt: number | undefined, boundSaid = false; // the first final pass of this process; the 6 minute bound was said (both per process)
  /** What Memory holds of the agent itself, however old. */
  const own = <T>(kind: string): T | undefined => memory.recall<T>(kind, 'me', { tick: 0, wall: 0 })?.value;
  const deathText = async (): Promise<string> => {
    const f = o.death && own<DeathFact>(DEATH_KIND);
    if (!f) return '';
    const from = await bodyAt(), bodies = ownBodies(memory), emptied = bodies.some((b) => b.gone && b.died === f.tick && b.x === f.corpse?.x && b.y === f.corpse.y);
    const before = deathsNear(bodies.filter((b) => b.by === o.agent && b.died !== undefined && b.died < f.tick), { ...f.at, surface: f.surface ?? HOME });
    const line = deathLine(f, await gameTick(), memory.surface, { ...(from ? { from } : {}), ...(emptied ? { emptied } : {}), before });
    return line ? `\n${line}` : '';
  };
  // The free-play turns: the team's own object when there is a team (the idle turns use it too), else one of this agent's.
  const fp = o.team?.free ?? new FreePlay(() => Date.now());
  let playSig: string | undefined, news = true; // the board and the upkeep warning at the last slice; whether something changed since the last turn
  /** A new attack call ended a wait: the combat holder owes it one turn. */
  let calledOut = false;
  const attackCall = async (): Promise<boolean> => { const is = !!await o.attack?.wake(); calledOut ||= is; return is; };
  /** One wait (wait.ts): up to 30 s, ended by a chat line, a change of the board or the goals, a blocked goal that is due, or what the caller names. An evaluation run waits for its partner's work on the board alone. */
  const rest = (reason: string, w: Partial<WaitOptions> = {}): Promise<Waited> => waiter.waitFor({ reason, maxMs: MAX_WAIT_MS, wakeOn: o.stay ? ['chat', 'board', 'world'] : ['board'], ...w, due: async () => !!o.lineCalled?.() || await attackCall() || !!await w.due?.() || await newOrder() || await orderDue() || (await dueBlocks()).length > 0 });
  const identity = async (): Promise<string> => (o.team ? `${await o.team.identityLine()}\n` : '');
  /** The combat role with a teammate playing: no timed turn, no science, nothing of the base's work is asked. Chat is answered. */
  const dropped = async (): Promise<boolean> => !!o.stay && !!await o.combat?.drops();
  const answerOnly = async (chat: unknown): Promise<string> => `${await identity()}${chat ? 'A player said something in chat (it is in this prompt): answer it, and do what it asks if you can.' : 'Look at what is in this prompt and at the board, and answer what calls for you.'} You hold the combat role: the work of the base is the others'. Then call finish_task with status done and a short reason.`;
  /**
   * Stay mode, no goal can be worked (all hold, the rest is blocked, or a teammate's word is awaited: awaiting says whose): one slice of play, then the
   * caller looks at the goals again. A chat line is answered at once; a free-play turn comes at most every helpEveryMs (default FREE_PLAY_EVERY_MS), at the
   * slow cadence after MAX_FREE_NOEFFECT turns in a row that changed nothing, until a chat line, a board change or an upkeep warning; else a wait.
   */
  const playSlice = async (awaiting?: string): Promise<void> => {
    if (await orderOrMend() || await keptForOrder() || await scienceTurn()) return;
    const waits = setAside();
    if (fp.lastAt === undefined) fp.begin(); // the first turn is due one cadence after the work ran out
    await sayBlocked();
    const chat = await chatWaiting?.().catch(() => false);
    const out = await dropped();
    const sig = JSON.stringify([o.team ? await o.team.changeSig(false).catch(() => '') : '', turns.low]);
    if (chat || (playSig !== undefined && sig !== playSig)) { fp.reset(); news = true; }
    playSig = sig;
    if (chat && waits.length && !out) {
      const r = await modelTurn('stuck_chat', [`${await identity()}You are stuck on part of the charter. A player said something in chat (it is in this prompt): answer it, and do what it asks if you can. Then call finish_task with status done and a short reason.`, ...await openDuties()].join('\n'));
      if (r.steps > 1) for (const x of waits) x.tries = ASKED; // it did something besides answering (a step beyond finish_task): the blocked goals get a fresh start
      return;
    }
    const attacked = !!await o.attack?.pending(); // the line itself is in openDuties
    const ordered = await newOrder();
    if (ordered) { fp.reset(); news = true; }
    if (out && (chat || attacked || ordered)) {
      await modelTurn('stand_by', await answerOnly(chat));
      return;
    }
    if (!out && !attacked && !ordered && await carryTurn()) return;
    const beside = await sideDue();
    if (!out && (chat || attacked || ordered || (beside && (restBegan() || fp.ready(everyMs()))))) {
      if (!chat && !attacked && !ordered) await sideTook();
      const free = { state: waits.length ? 'blocked' : 'after_done', changed: news, streak: fp.streak };
      fp.begin(); news = false;
      const reasons = waits.flatMap((x) => [...x.goals].map(([id, f]) => ({ line: `- ${titleOf(id)}: ${f.at(-1)}`, away: notHere(f.at(-1)!) })));
      const text = afterDonePrompt({ goalsDone: b.countDone(b.report()), goalsTotal: b.nodes.length, blocked: reasons.filter((r) => !r.away).map((r) => r.line), notHere: reasons.filter((r) => r.away).map((r) => r.line), standing: [...await known(), ...await openDuties()], ...(turns.low ? { low: turns.low } : {}), research: researchLine(memory), combat: !!o.combat?.held?.(), board: o.team ? await o.team.boardLine().catch(() => 'the board could not be read.') : 'you play alone; what humans said in chat is in this prompt.' });
      const r = await modelTurn('stand_by', `${await identity()}${chat ? 'A player said something in chat (it is in this prompt): answer it first, and do what it asks if you can.\n' : ''}${text}`, { free });
      if (ranItsCourse(r)) fp.record(r.messages); // a turn that was cut off is no turn without effect
      return;
    }
    const spent = fp.exhausted() ? `; free-play turns exhausted (${fp.streak} in a row changed nothing); one slow turn every ${FREE_PLAY_SLOW_MS / 60_000} min` : '';
    await rest(`${waits.length ? `waiting, nothing else to do:${waitNote().slice(1)}` : awaiting ?? 'all goals done'}${spent}`, {
      due: async () => !out && (restBegan() || fp.ready(everyMs())) && await sideDue(), ...(awaiting ? { wakeOn: ['chat'] } : {}), ...(waits.length ? { blocked: waits.flatMap((x) => [...x.goals.keys()]) } : {}) });
  };
  /** Stay mode, every goal holds: the agent plays on. Returns when a final goal stops holding (the run takes it up) or the run is killed. */
  const standBy = async (): Promise<void> => {
    await sayDone(ALL_DONE_LINE);
    while (!killed) {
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
    await sayDone(open.length ? stageOpenLine(charter.name, charter.next!, open.map((d) => d.goal.title)) : stageDoneLine(charter.name, charter.next!));
    const how = open.length ? `${b.countDone(b.report())} of ${b.nodes.length} goals done; open duties: ${open.map((d) => `${d.goal.title} (${d.why})`).join('; ')}`.slice(0, 600) : completeText(b);
    return { ...end(open.length ? 'partial' : 'complete', `${how}; next stage ${charter.next}${leftText}`), advance: charter.next! };
  };

  // Blocked goals (stay mode): a goal that ran out of attempts is set aside with its reason, the agent does other work, and it is tried again when due.
  // In a team the key is the unit: its other goals are worked first, then it is failed on the board with every goal of it that does not hold, so a teammate
  // may help; alone the key is the goal. Kept for this process only: after a restart a failed unit is met again on the board and its clock starts anew.
  type Blocked = { /** The goals that do not hold, each with why its last three rounds failed, newest last. None when a teammate failed a unit that holds for this agent: it is taken back at the same pace, so the two cannot spin. */ goals: Map<string, string[]>; /** Tick it was first set aside: it has not held since. */ since: number; /** Tick of the last failure. */ at: number; /** Rounds that failed before the last, or ASKED. */ tries: number; /** A new round is under way. */ trying: boolean; /** changeSig at the last failure. */ sig: string; /** Every item name the bag held at one of its failures: only a name not in here is a change (a bag that rotates is none). */ bag: Set<string>; said: boolean };
  /** tries of a goal a person spoke about: due at once, with a full set of attempts. */
  const ASKED = -1;
  const blocked = new Map<string, Blocked>();
  const untold = new Map<string, number>(); // goal id to the tick until which it rests (UNTOLD_TICKS)
  const rests = (id: string): boolean => (untold.get(id) ?? -Infinity) > b.tick;
  /** After a task that ended by itself: a goal nobody can tell rests, as if its attempts were used up. An unknown for want of a fresh look does not: building made the look old. */
  const restUntold = (g: Goal): void => {
    if (!o.stay) return;
    if (!b.standing(g.id).untold) { untold.delete(g.id); return; }
    untold.set(g.id, b.tick + UNTOLD_TICKS);
    attempts.set(g.id, maxAttempts);
  };
  const setAside = (): Blocked[] => [...blocked.values()].filter((x) => !x.trying);
  const onResearch = (x: Pick<Blocked, 'goals'>): boolean => [...x.goals.values()].some((f) => f.at(-1)!.startsWith(RESEARCH_WAIT));
  const held: { since: Map<string, number>; looks: Map<string, LookSample[]>; planets?: Planets } = { since: new Map(), looks: new Map() };
  /** What the owner's side put first for this agent: in a goal's prompt it stands above the goal. */
  const orderTexts = async (): Promise<string[]> => {
    const open = await o.orders?.().catch(() => undefined);
    if (open) knownOrders.keep(open);
    allOpen = open ?? [];
    // One this agent reported done waits for the lead: it is served no more. The board keeps a done whose words read as unfinished as a note
    // only (saidDone): that one waits too, until the lead writes or the order changes.
    if (saidDone.size) {
      const lead = Math.max(0, ...(await mail()).filter((m) => m.from === 'lead' || m.from === 'human:lead').map((m) => m.id));
      for (const [text, since] of saidDone) if (lead > since) saidDone.delete(text);
    }
    return allOpen.filter((x) => proposalOf(x)?.state !== 'proposed-done' && !saidDone.has(textOf(x)));
  };
  const saidDone = new Map<string, number>(); // order text without its number -> the newest message when it was reported (this run only)
  let allOpen: string[] = []; // as last read, with those reported done
  /** An open order of the lead that is not reported done, awake or resting: no review, project or goal beside it. */
  const holds = async (): Promise<boolean> => !!o.stay && (await orderTexts()).length > 0;
  /** An open order may have a task now: none of its waits or rests holds it. Else the orders leave room for other work (keptForOrder, awaySlice). */
  const canGo = async (): Promise<boolean> => {
    const ready = await awake(await orderTexts()), tick = await gameTick();
    return ready.some((x) => pace.left(x, tick) === 0);
  };
  let besides: string[] = []; // the waiting orders a running side turn has to end for
  /** Runs other work beside waiting orders: its task ends when one of them may go on (modelTurn). */
  const beside = async <T>(run: () => Promise<T>): Promise<T> => {
    besides = await orderTexts();
    besides = besides.filter((x) => !replaced(besides, x));
    try { return await run(); } finally { besides = []; }
  };
  /** What a side turn is told about the waiting orders: not its work, and the distance is for this turn only. */
  const leash = (here: string, orders: string[]): string => {
    const from = restPlace(here), ids = orders.filter((x) => !replaced(orders, x)).map(idOf), one = ids.length < 2;
    return ` This turn is other useful work while your ${one ? 'order' : 'orders'} ${ids.join(', ')} ${one ? 'rests' : 'rest'}. Nothing of ${one ? 'that order' : 'those orders'} is to be done or reported now (no board_done, no finish_task about ${one ? 'it' : 'them'}): ${one ? 'it returns' : 'they return'} to you by ${one ? 'itself' : 'themselves'}. finish_task here is about this other work only. So that you are near then, keep this other work within ${LEASH_TILES} tiles of ${from ? `${Math.round(from.x * 10) / 10}, ${Math.round(from.y * 10) / 10}` : 'where you stand'}. That distance is for this turn, not for ${one ? 'the order' : 'the orders'}: going to a place an order names, on this planet or another, is part of that order's own turn.`;
  };
  /** An order that was parked and has had a newer one posted since: it gets no task while that one is open. */
  let replaced = (_open: string[], _x: string): boolean => false;
  const posted = new Set<string>(); // open orders as awake has seen them
  /** Not resting after a block or MAX_ORDER_TURNS; a rest that is over is forgotten. */
  const awake = async (texts: string[]): Promise<string[]> => {
    const tick = await gameTick();
    pace.wake(tick);
    // A new order, or a word of the lead since an order's last task, sets its rests back to the shortest.
    const fresh = texts.some((x) => !posted.has(x));
    for (const x of texts) posted.add(x);
    const heardLead = texts.some((x) => pace.tried(x)) ? await mail() : [];
    for (const x of texts) if (fresh || heardLead.some((m) => m.id > pace.mail(x) && (m.from === 'lead' || m.from === 'human:lead'))) pace.restart(x);
    for (const x of texts) await parkProposed(x, tick);
    for (const x of texts) if (pace.blocked(x)) { if (off()?.aboard) pace.unrest(x); else { if (await spokenOf(x) || await answered(x)) pace.come(x); if (heardLead.some((m) => m.id > pace.mail(x) && m.to === o.agent && (m.from === 'lead' || m.from === 'human:lead'))) pace.come(x, true); if (pace.blocked(x) && await cameSince(x, tick)) { pace.come(x, true); pace.restart(x); } } }
    return texts.filter((x) => !pace.resting(x) && !replaced(texts, x));
  };
  const heard = new Map<string, number>(); // order text -> the reports on it (Proposal.times) that have had their rest
  const proposalOf = (x: string): Proposal | undefined => { try { return o.team?.['board'].proposal(idOf(x), o.agent); } catch { return undefined; } };
  /** A report on an order of the lead waits for the lead (Board.report): the order rests like a blocked one, once per report. Not while its own task runs. */
  const parkProposed = async (x: string, tick: number): Promise<void> => {
    const p = x === workingOrder ? undefined : proposalOf(x);
    if (!p || p.times <= (heard.get(x) ?? 0)) return;
    heard.set(x, p.times);
    const lacking = p.state === 'proposed-failed' ? p.line : ''; // a "done" awaits no thing
    const want = lacking ? needIn({ status: 'blocked', reason: lacking }, needOf(x)) : undefined, places = placesIn(`${x} ${p.line}`);
    const had = want?.kind === 'item' ? await stockOf(want.what, places).catch(() => undefined) : undefined;
    blockOf.set(x, { proposed: true, open: new Set((await orderTexts(), allOpen).map(textOf)), tick, looked: tick, places, chat: Math.max(blockOf.get(x)?.chat ?? 0, ...(await o.humansSaid?.(0).catch(() => []) ?? []).map((l) => l.tick)), ...(want ? { want } : {}), broken: lacking ? brokenIn(lacking, want) : [], ...(had === undefined ? {} : { had }) });
    pace.park(x, { tick, report: lacking, seen: { ...goodsNow(), mail: Math.max(0, ...(await mail()).map((m) => m.id)) } });
    restFrom = turns.tasks; restDid = undefined; restStood = stoodAt();
  };
  /** The lead wrote since the report: any word of his ends the rest. */
  const answered = async (x: string): Promise<boolean> => !!blockOf.get(x)?.proposed && (await mail()).some((m) => m.id > pace.mail(x) && (m.from === 'lead' || m.from === 'human:lead'));
  const proposalNote = (x: string): string => { const p = proposalOf(x); return p ? ` Your report ${JSON.stringify(shortNote(p.line))} is with the lead and the order stays yours: do any step of it that can still be done or improved, and say on the board what you need.` : ''; };
  const ordersSeen = new Set<string>(); // orders that stood in a prompt of this run
  /** An order no prompt has carried yet: in stay mode it ends a stand and gets a turn at once. */
  const newOrder = async (): Promise<boolean> => !!o.stay && (await orderTexts()).some((x) => !ordersSeen.has(x));
  /** The order of work: those without a task yet, then the urgent ones; of several new urgent ones the newest, else the one whose last task is longest ago. */
  const byWork = (open: string[]) => (x: string, y: string): number => {
    const newer = (z: string): number => (urgentOrder(z) ? open.indexOf(z) : -1);
    return Number(pace.tried(x)) - Number(pace.tried(y)) || Number(urgentOrder(y)) - Number(urgentOrder(x)) || pace.nth(x) - pace.nth(y) || newer(y) - newer(x);
  };
  const placeNote = (x: string): string => { const line = o.orderPlace?.(idOf(x)); return line ? ` ${line}` : ''; };
  const workedNote = (x: string): string => { const line = o.orderWorked?.(idOf(x)); return line ? ` ${line}` : ''; };
  /** Only the next order to do is given whole, so a task's text does not carry every long order. */
  const firstJobs = async (): Promise<string[]> => {
    if (besides.length) return []; // side work beside waiting orders asks for none of them
    const texts = await awake((await orderTexts()).map((x) => (ordersSeen.add(x), knownOrders.add(x), x))), next = [...texts].sort(byWork(texts))[0];
    const shown = (x: string): string => (x === next || headline(x) === x ? JSON.stringify(x) : JSON.stringify(headline(x)) + ' (read the whole order with board_list before you do it)');
    return texts.map((x) => `${FIRST_JOB}, from the owner's side: ${shown(x)}.${placeNote(x)}${x === next ? workedNote(x) : ''} Do it now, whatever else is open, and look that it works. When it is done (also if it stood already) or cannot be done, say so once in chat and report it with board_done (its plan id): do it only once.`);
  };
  /**
   * The project (projects.ts) or review of this agent, for an agent without an open order: it takes the
   * job by being told. With one it lets go of a review, and of its project after a while; while the owner's stop holds it keeps the job and is not told. unit: it has a part of its own (Board.carryJob). Not aboard a platform.
   */
  const carryJob = async (unit = false): Promise<{ id: string; line: string } | undefined> => {
    if (!o.stay || !o.team || killed || o.stay.stopped?.()) return undefined;
    try { return await o.team.carryJob(!await holds() && !off()?.aboard && (unit ? 'unit' : true)); } catch { return undefined; } // the board is busy: the next turn has it
  };
  /** withFirst: the orders too. carry: the project or review as well, for an agent with nothing of its own to do. Ghosts seen somewhere are no job
   *  beside an open order: on 2026-12-25 they led otto 300 tiles away from one, twice. */
  const openDuties = async (withFirst = true, carry = withFirst): Promise<string[]> => { const job = carry ? await carryJob() : undefined; const attack = await o.attack?.line(), t = await gameTick(), orders = await orderTexts(), ordered = await awake(orders).then((l) => l.length > 0, () => false), rest = ordered ? undefined : await restLine(orders, t), drawn = ordered ? undefined : ghostsLine(memory, t); return [...(attack ? [attack] : []), ...(rest ? [rest] : []), ...(withFirst ? await firstJobs() : []), ...(job ? [job.line] : []), ...(drawn ? [drawn] : []), ...dutyLines(memory, t, charter, held)]; };
  /** What could end a block, as one string (next to a new item in the bag): the research on the screen or the HUD, the other units done on the board. A message is no change (a chatty partner would keep it retrying), nor is the goal's own verdict (it turns unknown when its look ages). */
  const changeSig = async (ids: string[]): Promise<string> => {
    const tech = own<{ current: { name: string } | null; researched?: string[] }>('technologies'), hud = own<{ name: string } | null>('research');
    const starved = researchNow(await gameTick()).starved;
    return JSON.stringify([tech?.researched?.length ?? 0, tech?.current?.name ?? '', hud?.name ?? '', starved, await o.team?.doneElsewhere(ids).catch(() => [])]);
  };
  const bagNames = (): string[] => (own<{ name: string; count: number }[]>('inventory') ?? []).filter((s) => s.count > 0).map((s) => s.name);
  /** Whether something changed that could end this block. */
  const changedFor = async (x: Blocked): Promise<boolean> => bagNames().some((n) => !x.bag.has(n)) || await changeSig([...x.goals.keys()]) !== x.sig;
  /** One line for the trace: what a wait is for (the blocked units and why, the research under way). */
  const waitNote = (): string => {
    const lines = [...blocked].filter(([, x]) => !x.trying).map(([key, x]) => `${key} (${[...x.goals].map(([id, f]) => `${id}: ${f.at(-1)!.slice(0, 80)}`).join('; ')})`);
    if (!lines.length) return '';
    const hud = own<{ name: string; progress?: number } | null>('research');
    return `; blocked: ${lines.join(', ')}${hud ? `; research ${hud.name} at ${Math.round((hud.progress ?? 0) * 100)}%` : ''}; tried again after ${RETRY_TICKS.map((t) => t / 3600).join(', ')} minutes, sooner when the board or the research changes or the bag holds a new item`;
  };
  const gameTick = async (): Promise<number> => { try { return await o.clock.tick(); } catch { return b.tick; } };
  /** One line in game chat (directly, no model turn, so no human line is swallowed) and on the board. */
  const sayLine = async (line: string): Promise<void> => {
    try { await o.stay?.say?.(line); } catch { /* the board line stays */ }
    try { await o.team?.tell(line); } catch { /* the log line stays */ }
  };
  /** The end of the goals: one line, from the agent whose name sorts first, once per game or stage (it is in the saved state). */
  const sayDone = async (line: string): Promise<void> => {
    if (doneSaid) return;
    doneSaid = true; emitLatch();
    if (!o.team || await o.team.speaksFirst().catch(() => false)) await sayLine(line);
  };
  const titleOf = (id: string): string => b.nodes.find((n) => n.g.id === id)?.g.title ?? id;
  /** The agent has nothing else to do because of the blocked goals: each is said once in chat and on the board. */
  const sayBlocked = async (): Promise<void> => {
    for (const x of setAside()) if (!x.said) {
      // Waiting for research is not being stuck, also as a teammate reads it on the board (its cut-off reasons read 'it failed on the board').
      const stuck = [...x.goals].filter(([, f]) => !f.at(-1)!.startsWith(RESEARCH_WAIT) && !notHere(f.at(-1)!) && !(onResearch(x) && f.at(-1) === ON_BOARD));
      if (x.goals.size && !stuck.length) continue;
      x.said = true;
      const line = stuckLine(stuck.map(([id]) => titleOf(id)).join('; '), plainWords(stuck[0]?.[1].at(-1) ?? '', new Map(b.nodes.map((n) => [n.g.id, n.g.title])))); // titles for ids: chat is for people
      o.tracer.startSpan('stuck_said', { parent: span, attributes: { 'swarm.stuck_line': line } }).end();
      await sayLine(line);
    }
  };
  /** What the last attempt at a goal said. */
  const lastReport = (id: string): string => blockedBy.get(id) || reports.get(id) || 'the last attempt ended without a report';
  /** Sets goals aside, each with its reason: a unit this agent holds is failed on the board (its claims go back); the goals' attempt counts start over at the next try. */
  const block = async (key: string, ids: string[], reason: (id: string) => string, unit?: Unit, quiet = false): Promise<void> => {
    const old = blocked.get(key), t = await gameTick();
    const goals = new Map(ids.map((id) => [id, [...old?.goals.get(id) ?? [], reason(id).replace(/\s+/g, ' ').slice(0, 300)].slice(-3)]));
    const why = [...goals].map(([id, f]) => `${id}: ${f.at(-1)}`).join('; ');
    if (o.team && unit) try { await o.team.fail(unit, why.slice(0, 200)); } catch { /* the board line stays */ }
    for (const id of [key, ...ids]) { attempts.delete(id); reports.delete(id); blockedBy.delete(id); lookTurns.delete(id); }
    await check();
    // A wait for research that became a failure starts its own stage hold.
    const waited = old && onResearch(old) && !onResearch({ goals });
    blocked.set(key, { goals, since: waited ? t : old?.since ?? t, at: t, tries: old ? old.tries + 1 : 0, trying: false, sig: await changeSig(ids), bag: new Set([...old?.bag ?? [], ...bagNames()]), said: quiet || (old?.said ?? !ids.length) });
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
  /** The blocked goals whose next try is due, the one that waited longest first: RETRY_TICKS after its last failure, a quarter of that when something changed, at once when a person asked. */
  const dueBlocks = async (): Promise<{ key: string; x: Blocked; why: string; byClock: boolean }[]> => {
    const t = await gameTick(), due = [];
    for (const [key, x] of [...blocked].filter(([, x]) => !x.trying).sort(([, x], [, y]) => x.at - y.at)) {
      if (x.tries === ASKED) for (const id of x.goals.keys()) untold.delete(id);
      else if (x.goals.size && [...x.goals.keys()].every(rests)) continue;
      const wait = RETRY_TICKS[Math.min(x.tries, RETRY_TICKS.length - 1)] ?? 0, age = t - x.at, byClock = age >= wait && x.tries !== ASKED;
      const why = x.tries === ASKED ? 'a player asked' : byClock ? `${wait / 3600} minutes passed` : age >= wait / 4 && await changedFor(x) ? 'the research, the bag or the board changed' : '';
      if (why) due.push({ key, x, why, byClock });
    }
    return due;
  };
  /** Nothing else is open: tries a blocked goal that is due again. A retry by the clock is one attempt per goal, the others a full set. False when none is due. */
  const retryNext = async (): Promise<boolean> => {
    for (const { key, x, why, byClock } of await dueBlocks()) {
      const ids = [...x.goals.keys()];
      if (!await takeBack(key, ids, why)) { x.at = await gameTick(); continue; } // a teammate works it now
      x.trying = true;
      if (byClock) for (const id of [key, ...ids]) { attempts.set(id, (id === FINAL ? maxFinal : maxAttempts) - 1); lookTurns.set(id, MAX_LOOK_TURNS - 1); }
      o.tracer.startSpan('team_retry', { parent: span, attributes: { 'swarm.team_retried': key, 'swarm.retry_reason': why, 'swarm.stuck_round': x.tries + 1 } }).end();
      return true;
    }
    return false;
  };

  type Screen = { current: { name: string; progress?: number } | null; queue: string[]; researched?: string[]; available?: { name: string; packs: Record<string, number> }[] };
  let progressed: { tech: string; progress: number; since: number; at: number } | undefined; // the current research, as the looks showed it (this process only)
  /** What fresh looks show of the research queue, and whether the current one is starved (its progress stands). */
  const researchNow = (tick: number): { queued: string[]; current?: string; starved: boolean } => {
    const now = { tick, wall: 0 };
    const screen = memory.recall<Screen>('technologies', 'me', now), hud = memory.recall<{ name: string; progress?: number } | null>('research', 'me', now);
    const fresh = [hud && !hud.stale && hud.value ? { ...hud.value, at: hud.tick } : undefined, screen && !screen.stale && screen.value.current ? { ...screen.value.current, at: screen.tick } : undefined]
      .flatMap((x) => (x ? [x] : [])).sort((x, y) => y.at - x.at);
    const cur = fresh[0];
    if (cur?.progress !== undefined && (!progressed || cur.at > progressed.at || cur.name !== progressed.tech)) {
      const same = progressed?.tech === cur.name && progressed.progress === cur.progress;
      progressed = { tech: cur.name, progress: cur.progress, since: same ? progressed!.since : cur.at, at: cur.at };
    }
    const queued = [...(screen && !screen.stale ? screen.value.queue : []), ...fresh.map((x) => x.name)];
    return { queued, ...(cur ? { current: cur.name } : {}), starved: !!cur && progressed?.tech === cur.name && progressed.at - progressed.since >= STARVED_TICKS };
  };
  /** The "researched" goal's technology when a fresh look shows it running or queued and not researched. */
  const inQueue = async (g: Goal): Promise<{ tech: string; current?: string; starved: boolean } | undefined> => {
    const c = g.check;
    if (c?.kind !== 'state' || c.is !== 'research' || c.state !== 'done') return undefined;
    const tick = await gameTick(), r = researchNow(tick);
    if (memory.recall<Screen>('technologies', 'me', { tick, wall: 0 })?.value.researched?.includes(c.tech) || !r.queued.includes(c.tech)) return undefined;
    return { tech: c.tech, ...(r.current ? { current: r.current } : {}), starved: r.starved };
  };
  /** The technology a goal only waits for: queued research that progresses. Nobody can do anything for it. */
  const waitsOnResearch = async (g: Goal): Promise<string | undefined> => {
    if (b.now(g.id).status === 'done') return undefined;
    const r = await inQueue(g);
    return r && !r.starved ? r.tech : undefined;
  };
  let packsLookedAt = -Infinity;
  /**
   * What the production window showed of the last minute, from a minute inside the standstill and at most STARVED_TICKS old; else the window
   * is opened, at most once in STARVED_TICKS. Undefined: not known.
   */
  const madeSince = async (since: number): Promise<ProductionView | undefined> => {
    const seen = async () => { const tick = await gameTick(), m = memory.recall<ProductionView>('production_1m', 'me', { tick, wall: 0 }); return m && tick - m.tick <= STARVED_TICKS && m.tick - 3600 >= since ? m.value : undefined; };
    const known = await seen(), tick = await gameTick();
    if (known || !o.lookProduction || tick - packsLookedAt < STARVED_TICKS) return known;
    packsLookedAt = tick;
    try { await o.lookProduction(['1m']); } catch { return undefined; }
    return seen();
  };
  /** For a goal whose research is starved: the job is the packs. Names those of its packs that are not being made, when that is known. */
  const starvedLine = async (g: Goal): Promise<string | undefined> => {
    const r = await inQueue(g);
    if (!r?.starved || !r.current || !progressed) return undefined;
    const stood = progressed, now = { tick: await gameTick(), wall: 0 };
    const needs = Object.keys(memory.recall<Screen>('technologies', 'me', now)?.value.available?.find((t) => t.name === r.current)?.packs ?? {});
    const made = await madeSince(stood.since);
    const missing = made ? needs.filter((p) => !made.rows.some((x) => x.item === p && x.produced > 0)) : [];
    const what = missing.length
      ? `no ${missing.map((p) => p.replace(/-/g, ' ')).join(' and no ')} is being made (production window). Supply that: make it, or carry it to a lab (feed_lab)`
      : 'which science pack the labs lack is not known. Look into a lab (open_entity), supply what is missing (feed_lab)';
    return `Research ${r.current} stands at ${Math.round(stood.progress * 100)}%: ${what}, and look that the labs work and have power.`;
  };
  const forResearch = (tech: string | undefined) => `${RESEARCH_WAIT}${tech}`;
  const researched = (): string[] => own<{ researched?: string[] }>('technologies')?.researched ?? [];
  /** Why nobody here is given this goal now, without a model call: its research is under way, its item is made on another planet, or it rests here. */
  const waitsFor = async (g: Goal): Promise<string | undefined> => {
    const tech = await waitsOnResearch(g);
    if (tech) return forResearch(tech);
    if (b.standing(g.id).status === 'done') return undefined;
    const on = madeOn(planets, HOME, madeItem(g));
    if (on) return `${MADE_ELSEWHERE}${on.surface}, where ${on.n} a minute are made: more of it is made there, not here`;
    const rest = restsFor(planets, g, HOME, await gameTick(), researched());
    return rest && `${RESTS_HERE}${rest}`;
  };
  /** The goals that are worked on the planet this agent is on, for one that has nothing else to do there. */
  const goalsHere = async (surface: string): Promise<string[]> => {
    const tick = await gameTick();
    await sharePlanets(tick);
    const mine = b.nodes.filter(({ g, later }) => !later && madeOn(planets, HOME, madeItem(g))?.surface === surface).map((n) => n.g);
    const now = mine.length ? evaluate({ ...charter, goals: mine }, { memory, events: [], tick, planets }) : undefined;
    const open = mine.filter((g) => now!.get(g.id)?.status !== 'done');
    const again = (g: Goal): string => { const old = lookedLongAgo(planets, surface, madeItem(g), tick); return old === undefined ? '' : `. The last look at it here is ${Math.round(old / 3600)} min old, nobody else can look: look_production 10m first`; };
    return open.length ? ['Goals of the team that are worked here, where their goods are; they come first:', ...open.map((g) => `- ${g.title}: counts as done ${howChecked(g)}. Now: ${now!.get(g.id)?.reason}${again(g)}`)] : [];
  };
  let inHand: { goal: Goal; unit?: Unit } | undefined; // the goal of the model turn that is running
  /** What a waiting agent could do instead (stay mode), for wait_until: the goal in hand, else what it gets next, open duties, a teammate's requests. */
  const openJobs = async (forFlight?: boolean): Promise<Job[]> => {
    if (!o.stay || killed) return [];
    const jobs: Job[] = [], cur = inHand, own = new Map<string, Goal>();
    for (const g of cur ? [cur.goal, ...(cur.unit ? b.open(cur.unit.goal, true) : [])] : []) if (g.check && b.now(g.id).status !== 'done' && !await waitsFor(g)) own.set(g.id, g);
    for (const g of own.values()) jobs.push({ key: `goal:${g.id}`, job: g.title, step: await starvedLine(g) ?? `look at what is still missing for it and build, connect or fill that; it counts ${howChecked(g)}` });
    const leave = 'call finish_task (status done, say that you wait for research): you get this job next';
    // What is open to all is dealt out by name order, so the agents are not all sent to the same thing.
    const names = o.team ? await o.team.present() : [o.agent];
    const mine = (i: number, among = names): boolean => among[i % among.length] === o.agent;
    if (!own.size && o.team) {
      // Team has no public view of the open units yet: the board is read through it, nothing is written.
      const tasks = await o.team['board'].allTasks(o.agent), stateOf = (u: Unit) => tasks.find((t) => t.goal === unitText(u))?.state;
      const built = o.team.units.filter((u) => u.mode === 'build').every((u) => stateOf(u) === 'done' || stateOf(u) === 'failed');
      const open = o.team.units.filter((u) => stateOf(u) === 'open' && (u.mode === 'build' || built));
      for (const [i, u] of open.entries()) if (mine(i) && !blocked.has(u.id)) jobs.push({ key: `unit:${u.id}`, job: `${u.title} (nobody works on it)`, step: leave });
    } else if (!own.size) {
      const next = b.nextOpen(new Set([...(cur ? [cur.goal.id] : []), ...setAside().flatMap((x) => [...x.goals.keys()])]));
      if (next && !await waitsFor(next)) jobs.push({ key: `goal:${next.id}`, job: next.title, step: leave });
    }
    const tick = await gameTick(), duty = dutyLines(memory, tick, charter, held).slice(1); // after it, DUTY holds the open ones only
    const goals = memory.keys(DUTY).flatMap((k) => { const d = memory.recall<Duty>(DUTY, k, { tick, wall: 0 })?.value; return d && !madeOn(held.planets, memory.surface, madeItem(d.goal)) ? [d.goal] : []; }); // as dutyLines
    for (const [i, line] of duty.entries()) if (mine(i) && !await waitsOnResearch(goals[i]!)) jobs.push({ key: `duty:${line.split(':')[0]}`, job: 'an open duty from an earlier stage', step: await starvedLine(goals[i]!) ?? line.slice(2) });
    const requests = o.team ? (await o.team['board'].list(o.agent)).requests.filter((r) => r.state === 'open') : [];
    for (const [i, r] of requests.entries()) if (r.from !== o.agent && mine(i, names.filter((n) => n !== r.from))) jobs.push({ key: `request:${r.id}`, job: `${r.from} asks (data): ${JSON.stringify(r.text.slice(0, 160))}`, step: `bring or fix what is asked, then board_request_met ${r.id}` });
    if (!forFlight) return jobs;
    // For a ship (filler.ts): only work that is not the thing in hand, which may need just that flight. Under an order: another order or a request.
    if (!workingOrder) return jobs.filter((j) => !(j.key.startsWith('goal:') && own.has(j.key.slice(5))));
    const other = o.orders ? (await orderTexts()).filter((x) => x !== workingOrder && !pace.blocked(x)) : [];
    return [...other.map((x) => ({ key: `order:${idOf(x)}`, job: `your order ${idOf(x)}`, step: 'call finish_task status goes_on for the order in hand: that one is your next task' })), ...jobs.filter((j) => j.key.startsWith('request:'))];
  };
  o.filler?.setJobs?.(openJobs);

  /** An agent without a part of its own still wakes for a chat line, and in stay mode when it had no model turn for helpEveryMs. */
  const off = (): Away | undefined => (o.stay ? o.away?.() : undefined);
  /** The planet the agent stood over or on when it last worked an order; none on the way. */
  let stoodOver: string | undefined;
  const standsOver = (): string | undefined => { const h = off(); return h ? (h.aboard ? h.over : h.surface) : HOME; };
  /** Aboard, and the platform has come over a planet since: what an open order waited for may be there. */
  const landfall = (): boolean => {
    const h = off();
    if (!h?.aboard) return false;
    if (!h.over) stoodOver = undefined;
    return !!h.over && h.over !== stoodOver;
  };
  const arrivedFor = new Set<string>(); // orders an arrival gave one more task, until that task was a try
  /** Whether this arrival is one the order may wait for: the journey of the passenger, or it names the platform or the planet. One that rests goes on only over a planet it names. */
  const waitedFor = (order: string, here: Away): boolean => {
    const text = textOf(order), ship = /space platform ("(?:[^"\\]|\\.)*")/.exec(here.text)?.[1];
    if (names(text, [here.over!])) return true;
    return !pace.resting(order) && (tellsToTravel(text) || (!!ship && names(text, [JSON.parse(ship) as string])));
  };
  const doubted = new Map<string, string>(); // order text -> what its next task is told, because it was reported done aboard; once per order and process
  let restFrom: number | undefined; // the turns there were when an order began to rest: until there is one more, other work comes at once, not at the stand-by pace
  const restBegan = (): boolean => restFrom === turns.tasks;
  /** Whether the last turn away during the current rest did something; unset: none has run. Kept for this run only. */
  let restDid: boolean | undefined;
  /**
   * The turns there were after a look round that did new work and took REAL_WORK_MS: until there is another, the next comes at once,
   * MAX_CHAINED_ROUNDS times in a row. A repeat of work already done (newWork) chains nothing. lookNew: the last round's work was new.
   */
  let workedAt: number | undefined, chained = 0, lookNew: boolean | undefined;
  const seenWork = new Set<string>();
  const looked = (r: TurnResult, since: number, atOnce: boolean): void => {
    lookNew = ranItsCourse(r) && newWork(r.messages, seenWork);
    chained = atOnce ? chained + 1 : 0;
    workedAt = lookNew && chained < MAX_CHAINED_ROUNDS && Date.now() - since >= REAL_WORK_MS ? turns.tasks : undefined;
  };
  const justWorked = (): boolean => workedAt === turns.tasks;
  /** Where the agent stood when the current rest began, and on which planet. */
  let restStood: (Pos & { surface: string }) | undefined;
  const stoodAt = (): (Pos & { surface: string }) | undefined => { const board = o.team?.['board'], at = board?.positionOf(o.agent); return at ? { ...at, surface: board!.surface } : undefined; };
  /** The point on this planet a resting agent is held to: where the rest began here, never a place read from the order's text; none: no point. */
  const restPlace = (here: string): Pos | undefined => (restStood?.surface === here ? restStood : undefined);
  /** The orders, when every one of them rests and at least one after a block; else none. */
  const restingOrders = async (): Promise<string[]> => { const orders = await orderTexts(); return (await awake(orders)).length ? [] : orders.filter((x) => pace.blocked(x) && !replaced(orders, x)); };
  const side = new SideTurns();
  /** An open order holds other work back, unless it rests after a block or on a report that waits for the lead. */
  const underOrder = async (): Promise<boolean> => !!o.stay && (await orderTexts()).some((x) => !pace.blocked(x));
  /** Whether work beside the orders may have a turn now (SideTurns). */
  const sideDue = async (): Promise<boolean> => !await underOrder() || side.due(true, await gameTick()); // no order: no reading of the tick
  const sideTook = async (): Promise<void> => (await underOrder() ? side.took(true, await gameTick()) : side.took(false, 0));
  /**
   * A lead order is open (holds): no review, project or goal. A chat line or an attack gets a turn of its own; else one wait without a model
   * call, which ends when the order may go on. False: nothing holds the agent.
   */
  const keptForOrder = async (): Promise<boolean> => {
    if (killed || !await holds()) return false;
    const chat = await chatWaiting?.().catch(() => false), attacked = !!await o.attack?.pending();
    if (chat || attacked) {
      const call = calledOut ? await o.attack?.line() : undefined;
      calledOut = false;
      const text = await dropped() ? await answerOnly(chat) : `${await identity()}${chat ? 'A player said something in chat (it is in this prompt): answer it, and do what it asks if you can.' : 'The base is under attack (it is in this prompt): answer the call if you can.'} Then call finish_task with status done and a short reason.`;
      await modelTurn('wake', [text, ...(call ? [call] : []), ...await openDuties()].join('\n'), { attributes: { 'swarm.team_wake_where': 'order', 'swarm.team_wake_reason': chat ? 'chat' : 'attack' } });
      if (!killed) await check();
      return true;
    }
    await o.team?.leaveUnits(`${o.agent} works on an order of the lead first`).catch(() => {}); // nobody holds a unit while it waits
    // Every order waits: a science job or a look round takes the time, no goal, unit or project.
    const idle = async (): Promise<boolean> => !await canGo() && !await dropped();
    if (await idle() && await beside(async () => await scienceTurn() || await wakeTurn('order'))) return true;
    await waiter.waitFor({ reason: `an order of the lead is open: no review, project or goal beside it${await waitsNote()}`, maxMs: MAX_WAIT_MS, wakeOn: ['chat'],
      due: async () => !!o.lineCalled?.() || await attackCall() || await orderDue() || (await idle() && wakeDue() && await sideDue()) });
    return true;
  };
  /** The times between two turns without an order, shorter while one rests: what its tasks took before goes to other work. */
  const everyMs = (): number | undefined => o.stay?.helpEveryMs ?? (pace.anyBlocked() ? REST_PLAY_MS : undefined), standByMs = (): number => o.stay?.helpEveryMs ?? (pace.anyBlocked() ? REST_STAND_BY_MS : STAND_BY_MS);
  const wakeDue = (): boolean => !!o.stay && (restBegan() || justWorked() || Date.now() - turns.lastAt >= standByMs());
  const wakeTurn = async (where: string): Promise<boolean> => {
    const chat = o.stay && await chatWaiting?.().catch(() => false);
    const out = await dropped();
    // The line is told once: a call that another turn has said already gives no turn here.
    const call = out && calledOut ? await o.attack?.line() : undefined;
    calledOut = false;
    if (killed || (!chat && !call && (out || !wakeDue() || !await sideDue()))) return false;
    const held = where === 'order' ? [await restLine(await orderTexts(), await gameTick()), leash(HOME, await orderTexts()).trim()].filter((x): x is string => !!x) : [];
    const since = Date.now(), atOnce = justWorked(), r = await modelTurn('wake', out ? [await answerOnly(chat), ...(call ? [call] : [])].join('\n') : [...held, `${await identity()}${chat ? 'A player said something in chat (it is in this prompt): answer it, and do what it asks if you can.' : 'Look at the base and the board.'} You have no part of your own to take now: if nothing is asked, build what is missing (a job below, a belt or inserter where something is still carried by hand); only when nothing can be built now, fuel the machines that run dry, whoever placed them, or do one useful thing for your partner. Then call finish_task with status done and a short reason.`, ...await openDuties()].join('\n'),
      { attributes: { 'swarm.team_wake_where': where, 'swarm.team_wake_reason': chat ? 'chat' : call ? 'attack' : 'timer' } });
    looked(r, since, atOnce);
    if (!chat && !call) await sideTook();
    if (!killed) await check();
    return true;
  };
  /** What the bag and the looked-at machines and chests hold: a name new among these may be what an order waited for. */
  const goodsNow = (): Omit<Seen, 'mail'> => ({ bag: bagNames(), goods: new Map(memory.keys('at').map((k) => [k, (memory.recall<{ contents?: { name: string }[] }>('at', k, { tick: 0, wall: 0 })?.value.contents ?? []).map((i) => i.name)])) });
  const mail = async (): Promise<Msg[]> => (await o.team?.['board'].list(o.agent).catch(() => undefined))?.messages.filter((m) => !m.quiet) ?? [];
  const notesOf = (x: string): string[] => { try { return o.orderNotes?.(idOf(x)) ?? []; } catch { return []; } };
  const triedFor = new Map<string, number>(); // order text -> when its last task began that was to get the need and ended without a word: the board keeps the others (needs.ts tried)
  const needOf = (x: string): Need | undefined => { try { const n = o.orderNeed?.(idOf(x)), at = triedFor.get(x); return n && at ? { ...n, tried: Math.max(n.tried ?? 0, at) } : n; } catch { return undefined; } };
  /** What a need is judged by. The team's chests are read from the board only for a task (with). */
  const knownNow = async (chests = false): Promise<Known> => {
    const bag = new Map<string, number>();
    for (const s of own<{ name: string; count: number }[]>('inventory') ?? []) bag.set(s.name, (bag.get(s.name) ?? 0) + s.count);
    return { bag, researched: researched(), chests: chests ? await o.chests?.().catch(() => []) ?? [] : [], now: Date.now(), fights: !!o.combat?.held?.(), madeOn: (item) => madeOn(planets, off()?.surface ?? HOME, item) };
  };
  /** What an order that rests after a block waits for: want, how many there were then (had), the machines its report speaks of that did not work. looked: the tick of the last count. places: where it may be brought to. chat: the newest line of a human then. */
  type Block = { /** Not blocked: its report waits for the lead. */ proposed?: true; /** The orders open then, by text. */ open: Set<string>; tick: number; looked: number; places: Pos[]; chat: number; want?: Wanted; had?: number; broken: string[] };
  const blockOf = new Map<string, Block>();
  const wanted = new Map<string, Block>(); // order text -> the block of its own last blocked report that named a thing, when no line of it could go on
  replaced = (_open, x) => { const b = blockOf.get(x); return !!b && allOpen.slice(allOpen.indexOf(x) + 1).some((y) => !b.open.has(textOf(y)) && proposalOf(y)?.state !== 'proposed-done'); };
  const fetched = new Set<string>(); // order text and item: a block for want of it, while it lay there, had its one task at once
  /** Since the block the lead or a human wrote or said something that names the order (its number or its goal), or a teammate wrote its number: agents post every few minutes. */
  const spokenOf = async (x: string): Promise<boolean> => (await mail()).some((m) => m.id > pace.mail(x) && pace.names(x, m.text, m.from === 'lead' || m.from === 'human:lead'))
    || (await o.humansSaid?.(blockOf.get(x)?.chat ?? 0).catch(() => []) ?? []).some((l) => pace.names(x, l.text));
  /** In the bag, the chests the team saw and the robots' store. Undefined: the store could not be read. */
  const stockOf = async (item: string, places: Pos[]): Promise<number | undefined> => {
    const { bag, chests } = await knownNow(true), store = o.inStore ? await o.inStore(item, places).catch(() => undefined) : 0;
    if (store === undefined) return undefined;
    // a chest of a robot network is in the store's count
    return (bag.get(item) ?? 0) + store + chests.reduce((n, c) => n + (c.feeds || (o.inStore && !PLAIN_CHEST.test(c.name)) ? 0 : c.items[item] ?? 0), 0);
  };
  const lookedAt = (key: string) => memory.recall<{ name?: string; type?: string; status?: string; position?: Pos }>('at', key, { tick: 0, wall: 0 });
  /** The machines a report speaks of, by their place when it gives one, else by name, that did not work when looked at. With an item named only machines of that name. */
  const brokenIn = (report: string, want?: Wanted): string[] => {
    const at = placesIn(report), named = namedItems(report, []);
    return memory.keys('at').filter((k) => { const v = lookedAt(k)?.value; return !!v?.status && v.status !== 'working' && !!v.position && (want?.kind !== 'item' || want.what === v.name) && (at.length ? at.some((p) => Math.hypot(p.x - v.position!.x, p.y - v.position!.y) <= 2) : named.has(v.name ?? '')); });
  };
  /** The thing the block named is there now, and was not then: enough of the item, the technology, or the machine works. What was there already ends no rest: it was no help. */
  const cameSince = async (x: string, tick: number): Promise<boolean> => {
    const b = blockOf.get(x);
    if (!b) return false;
    if (b.broken.some((k) => { const f = lookedAt(k); return !!f && f.tick > b.tick && f.value.status === 'working'; }) || await needCame(x) || (!b.want?.count && pace.gotNew(x, goodsNow()))) return true;
    if (b.want?.kind === 'technology') return researched().includes(b.want.what);
    if (b.want?.kind !== 'item' || (tick >= b.looked && tick - b.looked < CHESTS_EVERY_TICKS)) return false;
    b.looked = tick;
    const n = await stockOf(b.want.what, b.places), enough = b.want.count ?? 1, had = b.had;
    if (n !== undefined) b.had ??= n;
    return n !== undefined && had !== undefined && had < enough && n >= enough;
  };
  /** For an agent whose orders all rest: which, until when, and what comes before them. */
  const restLine = async (orders: string[], tick: number): Promise<string | undefined> => {
    const resting = orders.filter((x) => x !== workingOrder && pace.blocked(x) && !replaced(orders, x)); // never said in the order's own task
    if (!resting.length || off()?.aboard) return undefined;
    return `${resting.map((x) => { const { want, proposed } = blockOf.get(x) ?? {}; return `Your order ${idOf(x)} is not done: ${proposed ? 'your report on it is with the lead' : 'it was reported blocked'} (${JSON.stringify(headline(textOf(x)).replace(/^NOW(?: +[\w-]+)? *: */, ''))}). It is your task again as soon as ${want ? `${needWords(want)} is there` : 'what it waits for is there'}${pace.parked(x) ? ' or a message names it; it is parked' : ''}, at the latest in ${Math.ceil(pace.left(x, tick) / 3600)} min.`; }).join(' ')} Until then nothing of ${resting.length < 2 ? 'it' : 'them'} is to be done or reported: ${resting.length < 2 ? 'it comes' : 'they come'} back to you by ${resting.length < 2 ? 'itself' : 'themselves'}.`;
  };
  const cameFor = new Map<string, number>(); // order text -> the need (when it was named) whose coming gave it a task: it ends one wait only
  const needCame = async (x: string): Promise<boolean> => { const n = needOf(x); return !!n && cameFor.get(x) !== n.at && isMet(n, await knownNow()); };
  /** What the last report on this order said was missing has come since: in the bag, in a machine or chest, or a teammate writes of it. */
  const newsFor = async (x: string): Promise<boolean> => await needCame(x) || pace.gotNew(x, goodsNow()) || (await mail()).some((m) => m.id > pace.mail(x) && (pace.isAbout(x, m.text) || (pace.workless(x) && m.to === o.agent)));
  /**
   * An order that had a task goes on: at once when that task got something done, else after its wait or when there is news for it. In flight only
   * an arrival, news or another task that ended counts: the time alone changes nothing there.
   */
  const goesOn = async (x: string, tick: number): Promise<boolean> => pace.goesWell(x) || (pace.left(x, tick) === 0 && (taskEnded || !off()?.aboard)) || await newsFor(x);
  /** The orders that may have a task now. between: an urgent need of the base had its chance since the last task. */
  const ripe = async (open: string[], between: boolean): Promise<string[]> => {
    const ready = await awake(open), tick = await gameTick(), out: string[] = [];
    for (const x of open) if (arrivedFor.has(x) || (ready.includes(x) && (taskEnded || (!!o.stay && (between || !pace.tried(x)))) && (!pace.tried(x) || await goesOn(x, tick)))) out.push(x);
    return out;
  };
  /** For the span of a wait: the open orders that wait, and how long. */
  const waitsNote = async (): Promise<string> => { const tick = await gameTick(); return (await orderTexts()).map((x) => ({ x, min: Math.ceil(pace.left(x, tick) / 3600) })).filter((w) => w.min > 0).map((w) => pace.parked(w.x) ? `; order ${idOf(w.x)} is parked until what it waits for is there or a message names it, at the latest ${w.min} min` : `; order ${idOf(w.x)} goes on in ${w.min} min, sooner when there is news for it`).join(''); };
  /** Stay mode: an open order may go on, which ends a wait. */
  const orderDue = async (): Promise<boolean> => !!o.stay && !!o.orders && !killed && (await ripe(await orderTexts(), true)).length > 0;
  /**
   * An open order is the next task: at once when it has had none (stay mode) or the platform arrived where it goes on; one that had its task when
   * goesOn says so, and after another order's task only once an urgent need had its chance (orderOrMend). Which of several: byWork. A death or a model outage is no try.
   */
  const orderTurn = async (between = false): Promise<boolean> => {
    if (killed || !o.orders) return false;
    const open = await orderTexts();
    const text = (await ripe(open, between && !!o.stay)).sort(byWork(open))[0];
    if (!text) return false;
    const id = idOf(text), several = text.includes('\n'), start = await gameTick(), doubt = (off()?.aboard && doubted.get(text)) || '';
    ordersSeen.add(text);
    stoodOver = standsOver();
    for (const x of open) knownOrders.add(x); // what is open now was weighed here: it does not stop this task
    const running = async (now?: string) => { try { await o.orderRunning?.(now); } catch { /* the board is busy: this order holds as one not begun */ } };
    await running(id);
    const need = needOf(text), knows = need && await knownNow(true), met = !!need && isMet(need, knows!), notes = notesOf(text);
    if (need && met) cameFor.set(text, need.at);
    // A plain item need the bag covers is dropped and not spoken of, also when it held that many as it was named.
    const held = !!need && !met && need.kind === 'item' && (knows!.bag.get(need.what) ?? 0) >= (need.count ?? 1);
    const waits = need && !held ? needLine(need, knows!, await o.where?.().catch(() => undefined), start, notes.at(-1)) : '';
    const begun = Date.now();
    workingOrder = text;
    let refused = false; // once per task; never after a wait named a newer order, which the task has to end for
    const r = await modelTurn('help', [`${await identity()}${ORDER_TASK}: ${JSON.stringify(text)}.${placeNote(text)}${workedNote(text)}${proposalNote(text)}${doubt}${goOnText(notes, several, waits.startsWith(FIRST))}${waits}${blockedText(notes, pace.why(text))} When all of it is done (also if it stood already), call finish_task with status done: that reports it. An order that asks only for an answer: post it once, finish done, do not read it again. Blocked for the same thing twice: message the lead once with what you need, then finish blocked. When a step is blocked, do the next step of the order that can be done. Only when no step can be done, call finish_task with status blocked and say what it waits for, the one thing that must come first in waits_for: it stays open. If it is only not finished yet, status goes_on.${several ? ' The order has several lines: work every line; report done only when each line is done, else call finish_task with status blocked and name the open line.' : ''}`, ...await openDuties(false, true)].join('\n'),
      { attributes: { 'swarm.order': id }, order: text, onNamed: () => { refused = true; }, finish: (claim, step, maxSteps) => { const no = refused ? undefined : refuseBlocked(text, claim, step, maxSteps); refused ||= !!no; return no; } }).finally(() => { workingOrder = undefined; return running(); });
    if (r.kind === 'ordered' || r.kind === 'died' || r.kind === 'model_down') { if (!killed) await check(); return true; } // ended by the orders, a death or an outage: no try
    taskEnded = false;
    arrivedFor.delete(text);
    if (r.kind !== 'claim' && waits.startsWith(FIRST)) triedFor.set(text, begun);
    const goesOnSaid = r.kind === 'claim' && r.claim.status === 'goes_on', did = gotSomethingDone(r.messages, text, pace.been(text)), over = await gameTick();
    // Work that goes on does not rest for a report on the way: that report has had its rest.
    const sent = goesOnSaid && did ? proposalOf(text) : undefined;
    if (sent) heard.set(text, sent.times);
    const claim = r.kind === 'claim' && r.claim.status === 'blocked' ? r.claim : undefined, want = claim && needIn(claim, need);
    // A block that is no reason to rest: a line of the order can go on or nothing is named as missing for its lines, a journey or work with a ship, or the agent is aboard one.
    // A journey or ship order blocked twice in a row on the same named thing rests after all, unless it is urgent: it waits for that thing, not for where a ship stands.
    const before = pace.why(text), stuck = !!want && !urgentOrder(text) && before !== undefined && sameReason(before, claim!.reason);
    const goes = !!claim && ((orderLines(text).length > 0 && (!want || linesFree(text, claim.reason).length > 0)) || (ofShip(text) && !stuck) || !!off()?.aboard);
    // Another open order waits for the very same thing by its last blocked report (kind and name, a count aside): both rest, a ship order too.
    const lacks = !!want && !off()?.aboard && !urgentOrder(text) && !(orderLines(text).length && linesFree(text, claim!.reason).length);
    const peers = lacks ? (await orderTexts()).filter((y) => y !== text && !blockOf.get(y)?.proposed && wanted.get(y)?.want?.kind === want.kind && wanted.get(y)!.want!.what === want.what) : [];
    const rests = !!claim && (!goes || peers.length > 0);
    // What it waits for lies there already: the next task is told to fetch it (needLine), once.
    const places = placesIn(`${text} ${claim?.reason ?? ''} ${claim?.waits_for ?? ''}`), had = (rests || lacks) && want?.kind === 'item' ? await stockOf(want.what, places).catch(() => undefined) : undefined, there = rests && had !== undefined && had >= (want!.count ?? 1), key = `${text} ${want?.what}`;
    const blocked = rests && !(there && !fetched.has(key));
    if (there) fetched.add(key);
    if (blocked) { restFrom = turns.tasks; restDid = undefined; restStood = stoodAt(); }
    else if (!did && lookNew !== false) restFrom = turns.tasks; // cooling: a look round at once, unless the last one found nothing new
    // Each order keeps its own block, also one that does not rest by itself: a tie shares only the rest.
    const block: Block | undefined = blocked || lacks ? { open: new Set((await orderTexts(), allOpen).map(textOf)), tick: over, looked: over, places, chat: Math.max(blockOf.get(text)?.chat ?? 0, ...(await o.humansSaid?.(0).catch(() => []) ?? []).map((l) => l.tick)), ...(want ? { want } : {}), broken: brokenIn(`${claim!.reason} ${claim!.waits_for ?? ''}`, want), ...(had === undefined ? {} : { had }) } : undefined;
    if (lacks) wanted.set(text, block!); else if (r.kind === 'claim') wanted.delete(text);
    if (!blocked) blockOf.delete(text); else blockOf.set(text, block!);
    pace.ended(text, { tick: over, did, goesOn: goesOnSaid, done: r.kind === 'claim' && r.claim.status === 'done', blocked, why: claim?.reason, waits: claim?.waits_for, places: placesOf(text, r.messages), report: r.kind === 'claim' ? r.claim.reason + (goesOnSaid && r.claim.waits_for ? `. waits for ${r.claim.waits_for}` : '') : notesOf(text).at(-1) ?? textOf(text), seen: { ...goodsNow(), mail: Math.max(pace.mail(text), ...(await mail()).map((m) => m.id)) } });
    if (blocked) for (const y of peers) { pace.restWith(y, text); blockOf.set(y, wanted.get(y)!); }
    const here = off(), early = r.kind === 'claim' && r.claim.status === 'done' && !doubted.has(text) && here ? stillAboard(textOf(text), here) : undefined;
    if (early) { doubted.set(text, early); pace.forget(text); } // not reported: it gets one more task at once
    // The same order posted again meanwhile has another id: the report goes to the one that stands now.
    else if (r.kind === 'claim') try {
      const now = await orderTexts(), at = now.includes(text) ? text : now.find((x) => textOf(x) === textOf(text)) ?? text;
      await o.orderEnded?.(idOf(at), r.claim, textOf(at), needRule(r.claim, textOf(at), await knownNow(r.claim.status !== 'done'), met || held, waits, begun));
      // Reported done, yet the board kept it as a note: the lead is told, and it is not given again before a word of his.
      const board = o.team?.['board'];
      if (board && r.claim.status === 'done' && !proposalOf(at) && (await orderTexts()).includes(at)) {
        await board.message(o.agent, 'lead', `Order ${idOf(at)}: I report it done, yours to confirm or decline: ${shortNote(r.claim.reason)}`);
        saidDone.set(textOf(at), Math.max(0, ...(await mail()).map((m) => m.id)));
      }
    } catch { /* the order stays open and comes again */ }
    await awake([text]); // a report of this task that waits for the lead: the order rests from here
    if (!killed) await check();
    return true;
  };

  /** A turn for the team, as Team.helpTurn or Team.waitTurn gave it. */
  const assist = async (kind: 'help' | 'wait_work', job: Extract<HelpTurn, { kind: 'model' }>, attributes: Attrs, /** The orders wait: they stand beside the job, not before it. */ beside = false): Promise<TurnResult> => {
    const r = await modelTurn(kind, [...(beside ? [] : await firstJobs()), job.text, ...(beside ? ordersBeside(await orderTexts()) : []), ...await openDuties(false)].join('\n'), { // the owner's order stands first
      attributes: { ...attributes, 'swarm.team_help_job': job.job, 'swarm.team_help_turn': ++helpTurns },
      ...(job.free ? { free: { state: kind === 'help' ? 'idle' : 'waiting', ...job.free } } : {}) });
    const died = r.kind === 'died' && job.job === 'carry'; // a try of that job, which would else come back for ever
    const cut = job.job === 'carry' && !!o.stay?.stopped?.(); // the owner's stop ended it: no try
    const claim = r.kind === 'claim' ? r.claim : undefined, want = claim?.status === 'blocked' ? needIn(claim) : undefined;
    if (!cut && (ranItsCourse(r) || died)) try { await job.done?.({ messages: r.messages, ...(died ? { died: r.why } : {}), ...(claim ? { claim, ...(want ? { want } : {}) } : {}) }); } catch { /* the mark lapses by itself */ }
    if (!killed) await check();
    return r;
  };

  let goalNext = false; // the last turn went to a project or review: with a unit the next one is the goal's
  /** A project or review gets a turn of its own, before fuel rounds and filler work; with a unit, one between two goal turns. A chat line comes first. */
  const carryTurn = async (unit = false): Promise<boolean> => {
    if (!o.team || !o.stay || killed || await chatWaiting?.().catch(() => false)) return false;
    if (await dropped()) { await o.team.carryJob(false).catch(() => undefined); return false; }
    const job = await carryJob(unit);
    if (!job) return false;    goalNext = true;
    await sideTook();
    await assist('help', await o.team.carryTurn(job, unit), { 'swarm.team_carry': job.id });
    return true;
  };

  /** What biters destroyed is built again before anything else (losses.ts). */
  const mendTurn = async (): Promise<boolean> => {
    if (o.stay && !killed) await o.mendLines?.().catch(() => {}); // a broken line never waits for the side turn
    // a small gap that stops a lot comes before building turrets, furnaces and drills back
    const gap = o.stay && !killed ? await o.gaps?.().catch(() => undefined) : undefined;
    if (gap) { await assist('help', { kind: 'model', job: 'generic', text: gap.text, done: () => gap.done() }, { 'swarm.team_ghost_gap': true }); return true; }
    const text = o.stay && !killed && await sideDue() ? await o.mend?.().catch(() => undefined) : undefined;
    if (text) { await sideTook(); await assist('help', { kind: 'model', job: 'generic', text }, { 'swarm.team_rebuild': true }); return true; }
    const jam = o.stay && !killed ? await o.jam?.().catch(() => undefined) : undefined;
    if (jam) { await assist('help', { kind: 'model', job: 'generic', text: jam.text, done: () => jam.done() }, { 'swarm.team_belt_jam': true }); return true; }
    const waits = !!o.drills && !!o.stay && !killed && !await orderDue(), dry = o.stay && !killed && await sideDue() ? await o.drills?.(waits).catch(() => undefined) : undefined;
    if (dry) {
      await sideTook();
      const r = await assist('help', { kind: 'model', job: 'generic', text: dry.text, done: () => dry.done() }, { 'swarm.team_dry_drills': true }, waits);
      if (!ranItsCourse(r) && !killed) await dry.left?.().catch(() => {}); // a new order, a death: nobody is on it now
      return true;
    }
    const research = o.stay && !killed ? await o.research?.().catch(() => undefined) : undefined;
    if (research) await assist('help', { kind: 'model', job: 'generic', text: research }, { 'swarm.team_research_queue': true });
    return !!research;
  };

  /** Only a new URGENT order ends the role's attack; a plain one waits until it is over and is then done first. */
  const attackOrders = async () => {
    const posted = o.posted ?? o.orders;
    if (!posted) return undefined;
    const known = new KnownOrders();
    try { for (const x of await posted()) known.add(x); } catch { /* unreadable now: what stands already is weighed as new */ }
    const watch = orderWatch({ posted, ...(o.orders ? { open: o.orders } : {}), known, urgentOnly: true });
    return () => watch();
  };

  /** Taking the combat role with a teammate playing: the team units held are given back, once. */
  let roleTaken = false;
  const takeRole = async (): Promise<void> => {
    const on = !!o.combat && !!o.stay && !off() && await o.combat.drops();
    roleTaken = on && (roleTaken || !o.team || await o.team.leaveUnits().then(() => true, () => false));
  };

  /** The combat role's step: after the orders, before everything else. */
  const combatTurn = async (): Promise<boolean> => {
    if (!o.combat || !o.stay || killed || off()) return false;
    const job = await o.combat.step(attackOrders, orderDue).catch((e: unknown) => { o.tracer.startSpan('combat_failed', { parent: span, attributes: { 'swarm.combat_reason': (e instanceof Error ? e.message : String(e)).slice(0, 300) } }).end(); return 'idle' as const; });
    if (job === 'idle') return false;
    if (job !== 'acted') {
      const call = await o.attack?.line();
      job.done((await modelTurn('help', [job.text, ...(call ? [call] : [])].join('\n'), { attributes: { 'swarm.team_combat': true }, bare: true })).steps);
    }
    if (!killed) await check();
    return true;
  };

  /** Between two tasks: takes the answer of a look back or begins one. The next task does not wait for it. */
  const lookBack = async (): Promise<void> => {
    if (!o.reflect || !o.stay || killed) return;
    const calm = async (): Promise<boolean> => !killed && !o.fighting?.() && !await o.attack?.pending().catch(() => true) && !await urgentWaits() && !await o.powerOut?.().catch(() => true) && !await turns.deadNow();
    let tick: number;
    try { tick = await o.clock.tick(); } catch { return; } // a tick of before would look like an older save
    await o.reflect.between({ tick, calm, ...(turns.low ? { low: turns.low } : {}) });
  };
  /** What the agent decided in its look back, as a task of its own: no order is to be worked now. None while the owner's stop holds or aboard a platform. */
  const ownTurn = async (): Promise<boolean> => {
    if (!o.reflect || !o.stay || killed || o.stay.stopped?.() || off()?.aboard || await dropped() || !await sideDue()) return false;
    const own = o.reflect.task(await gameTick());
    if (!own) return false;
    own.begun();
    await sideTook();
    const r = await modelTurn('help', [`${await identity()}${own.text}`, ...ordersBeside(await orderTexts()), ...await openDuties(false)].join('\n'), { attributes: { 'swarm.reflect_task': true }, bare: true });
    if (ranItsCourse(r)) own.ended(r.kind === 'claim' ? r.claim : undefined);
    if (!killed) await check();
    return true;
  };

  /** Orders first, then what cannot wait (a broken line, lost buildings, low turrets), then what teammates ask for, then an order on which work goes forward: these get their turn between two tasks of a long order, and nothing else does. */
  const orderOrMend = async (): Promise<boolean> => {
    await lookBack();
    await takeRole();
    if (await orderTurn() || await combatTurn()) return true;
    if (o.stay && !killed) await o.watch?.().catch(() => {}); // after the fight and the orders; the combat holder too
    if (!await o.combat?.drops() && await mendTurn()) return true;
    // turrets and teammates keep their place also while every order is parked
    const due = await orderDue();
    if (!due && (killed || !o.stay || !(await orderTexts()).length)) return ownTurn();
    if (!due) await countParked();
    const job = o.team && !off() ? await o.team.turretsFirst(b.standings()).catch(() => undefined) : undefined;
    if (job) { await assist('help', job, { 'swarm.team_turrets': true }); return true; }
    const asked = await o.team?.requestsFirst(pace.tasks + parkedMinutes).catch(() => undefined); // away: what is asked there
    if (asked) { const { kind } = await assist('help', asked.job, { 'swarm.team_requests': true }); if (kind === 'ordered' || kind === 'model_down') asked.cutOff(); return true; }
    return due ? orderTurn(true) : ownTurn();
  };
  /** RequestPace counts in order tasks, and none come while the orders are parked: each game minute of that counts as one. */
  let parkedMinutes = 0, countedAt: number | undefined;
  const countParked = async (): Promise<void> => {
    const tick = await gameTick();
    if (countedAt === undefined || tick < countedAt || tick - countedAt >= 3600) { countedAt = tick; parkedMinutes++; }
  };

  let awayFor: string | undefined; // the surface the last turn away was for
  /** Stand-by turns away in a row without work (didWork). at: the model turns there were after the last one, so any other turn ends the row. mail: the newest message to this agent by then. */
  const workless = { n: 0, at: -1, mail: 0 };
  const longWait = (): boolean => workless.n >= AWAY_IDLE_TURNS && workless.at === turns.tasks;
  const awayDue = (): boolean => (longWait() ? restBegan() || Date.now() - turns.lastAt >= AWAY_IDLE_MS : wakeDue());
  const newestToMe = async (): Promise<number> => Math.max(0, ...(await mail()).filter((m) => m.to === o.agent).map((m) => m.id));
  /** In the long wait only: a board message to this agent by name came. */
  const written = async (): Promise<boolean> => longWait() && await newestToMe() > workless.mail;
  /**
   * Not on Nauvis: no goal, unit or help of the base at home. Orders and losses came before this. A chat line or an attack gets a turn at once;
   * on another planet a turn comes on arrival and then at the stand-by pace. Aboard a platform nothing else calls the model: it waits, and when the platform
   * comes over a planet the orders that may wait for that go on (waitedFor), each once per flight; their tries and the rest of the others stand.
   */
  const awaySlice = async (): Promise<void> => {
    const here = off();
    if (!here || killed) return;
    if (landfall()) {
      stoodOver = here.over;
      const open = await orderTexts();
      await awake(open); // forgets the rests that are over
      const on = open.filter((x) => waitedFor(x, here));
      for (const x of on) arrivedFor.add(x);
      if (on.length) return;
    }
    const chat = await chatWaiting?.().catch(() => false), attacked = !!await o.attack?.pending();
    // While the orders rest after a block, work of this planet does not wait for the stand-by pace: goals worked here, or more of what just did something.
    const resting = here.aboard ? [] : await restingOrders(), goals = resting.length ? await goalsHere(here.surface) : [];
    const working = (): boolean => !!resting.length && (restDid === undefined ? !!goals.length : restDid && Date.now() - turns.lastAt >= REST_WORK_MS);
    const held = await canGo(); // then only a chat line or an attack gets a turn here
    const due = async () => !here.aboard && !await canGo() && (awayFor !== here.surface || ((awayDue() || working()) && await sideDue()));
    const messaged = async () => !here.aboard && !held && await written();
    const note = await messaged();
    if (chat || attacked || note || await due()) {
      const why = chat ? 'chat' : attacked ? 'attack' : note ? 'message' : awayFor === here.surface && !awayDue() ? 'rest_work' : 'timer';
      if (!chat && !attacked && !note) await sideTook();
      const standingBy = (why === 'timer' || why === 'rest_work') && awayFor === here.surface;
      const row = workless.at === turns.tasks ? workless.n : 0, seen = await newestToMe();
      awayFor = here.surface;
      const attack = await o.attack?.line(), orders = await orderTexts(), rest = (await awake(orders)).length ? undefined : await restLine(orders, await gameTick());
      const near = resting.length || (!held && orders.length) ? leash(here.surface, orders) : '';
      const turn = async () => modelTurn('wake', [`${await identity()}${chat ? 'A player said something in chat (it is in this prompt): answer it, and do what it asks if you can.' : here.aboard ? '' : note ? 'A message to you is on the board (board_list): read it, and answer it or do what it asks. Then look at what stands round you and at the board, and do the most useful thing there is to do on this planet.' : 'Look at what stands round you and at the board, and do the most useful thing there is to do on this planet.'} The base at home is the others' work now.${near} Then call finish_task with status done and a short reason.`, ...(attack ? [attack] : []), ...(rest ? [rest] : []), ...(here.aboard || held ? [] : goals.length ? goals : await goalsHere(here.surface)), ...await firstJobs()].join('\n'),
        { attributes: { 'swarm.team_wake_where': 'away', 'swarm.team_wake_reason': why } });
      const since = Date.now(), atOnce = justWorked(), r = held || here.aboard ? await turn() : await beside(turn);
      if (resting.length) restDid = ranItsCourse(r) && gotSomethingDone(r.messages);
      looked(r, since, atOnce);
      const idle = standingBy && (r.kind === 'done' || (r.kind === 'claim' && r.claim.status !== 'blocked')) && !didWork(r.messages);
      Object.assign(workless, { n: idle ? row + 1 : 0, at: turns.tasks, mail: seen });
      return;
    }
    await waiter.waitFor({ reason: here.aboard ? 'aboard a platform, nothing to do' : `on ${here.surface}, nothing to do now${await waitsNote()}`, maxMs: MAX_WAIT_MS, wakeOn: ['chat'],
      due: async () => off()?.surface !== here.surface || landfall() || await messaged() || await due() || !!await o.attack?.wake() || (!held && await newOrder()) || await orderDue() });
  };

  /** One agent at a time works on what holds science back (science.ts); asked only in a quiet moment. */
  const scienceTurn = async (): Promise<boolean> => {
    const job = o.stay && !killed && !await dropped() && await sideDue() ? await o.science?.().catch(() => undefined) : undefined;
    if (!job) return false;
    await sideTook();
    try { await assist('help', { kind: 'model', job: 'generic', text: job.text + (besides.length ? leash(HOME, besides) : '') }, { 'swarm.team_science': true }); } finally { await job.done().catch(() => {}); }
    return true;
  };

  /** The goals of a unit that do not hold now. */
  const openIn = (unitId: string): string[] => { const u = o.team?.units.find((x) => x.id === unitId), view = b.standings(); return u ? tasksOf(u.goal).filter((g) => !g.later && view.get(g.id)?.status !== 'done').map((g) => g.id) : []; };
  const playOn = async (): Promise<void> => { await playSlice(); if (!killed) await check(true); };
  /** Only blocked goals are left. While one of them still holds the stage this tries one again or plays one slice, and says true; once none does, the stage may end. */
  const holdsStage = async (): Promise<boolean> => {
    if (duties().length === setAside().length) return false;
    if (!await retryNext()) await playOn();
    return true;
  };

  /** Nothing to take on the board: one wait (early: only until a wait-work turn may come). An evaluation run that has stood too long is over: its result. */
  const standInTeam = async (reason: string, why: string, early = 0): Promise<CharterResult | undefined> => {
    await sayBlocked();
    if (waiter.stood >= MAX_TEAM_WAIT_MS && !o.stay) return end('stuck', `team: nothing to take for ${Math.round(MAX_TEAM_WAIT_MS / 60000)} minutes (${why})`);
    const out = await dropped();
    await rest(`${reason}${waitNote()}`, early > 0 ? { maxMs: early } : { due: async () => !out && (wakeDue() || (!!o.stay && fp.ready())) && await sideDue() });
  };

  const stopBeat = o.team ? o.team.startHeartbeat() : () => {}; // a sign of life every 45 s from an unref'd timer: no long awaited tool can starve it
  o.team?.enableIdleWork(!!o.stay); // stay mode: an absent teammate's unit is taken over and idle time is work ahead; an evaluation run does neither
  const body = async (): Promise<CharterResult> => { try {
    await turns.deadNow(); // the first read: the body this run starts with, so a death later shows as a new one (a run that starts dead recovers first)
    await check();
    // A new run starts with fresh eyes (often with new code): what this agent had set aside before is tried again in the order of the charter, not after everything else.
    if (o.stay && o.team) try { await o.team.retryFailed(o.team.units.map((u) => u.id), true, 'retry: the run started again'); } catch { /* the board: the later retries stand */ }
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
      if (await orderOrMend()) continue; // above team work and the goals; attacks and the own weapon are guards within every turn
      if (o.stay && charter.next && await o.outgrown?.().catch(() => false)) { // whatever is open in this stage: the next one asks for what the base needs now
        await sayDone(stageSkipLine(charter.next));
        return { ...end('partial', `${b.countDone(b.report())} of ${b.nodes.length} goals done; the base is past this stage; next stage ${charter.next}`), advance: charter.next };
      }
      // units that were done before the charter gave them a new goal; also from another planet, for a teammate at home may be the one to work it
      if (o.team && b.added.length) try { await o.team.reopen(b.added); b.added = []; } catch { /* the next turn tries again */ }
      if (off()) { await sharePlanets(await gameTick()); if (!await carryTurn()) await awaySlice(); continue; }
      if (await keptForOrder()) continue; // before assign: an agent that waits takes no unit
      if (o.team) {
        let turn: Awaited<ReturnType<Team['assign']>>;
        try { turn = await o.team.assign(b.reached(), b.standings()); const sig = o.team.toldSig(); if (sig !== toldSeen) { toldSeen = sig; await check(); } } catch (e) { turn = { kind: 'wait', reason: `the board could not be read (${(e instanceof Error ? e.message : String(e)).slice(0, 100)})` }; } // a wait, which has its own cap
        if (turn.kind === 'work' && turn.tookOver) o.tracer.startSpan('team_takeover', { parent: span, attributes: { 'swarm.team_takeover': turn.tookOver.slice(0, 300), 'swarm.team_takeover_unit': turn.unit.id } }).end();
        if (turn.kind !== 'work' || turn.unit.id !== idle.unit) idle.n = 0; // in a row only: a unit that comes back later starts anew
        if (turn.kind === 'turrets') { await o.team.carryJob(false).catch(() => undefined); await assist('help', turn.job, { 'swarm.team_turrets': true }); continue; }
        if ((turn.kind === 'wait' || turn.kind === 'help') && await retryNext()) continue; // a blocked goal that is due comes before helping and waiting, after open work
        if (turn.kind === 'wait') {
          if (await newOrder()) { await playOn(); continue; }
          if (await wakeTurn('wait')) continue;
          if (await scienceTurn() || await carryTurn()) continue;
          // Stay mode: the unit needs time. After WAIT_WORK_AFTER_MS of standing a teammate's request, then a free-play turn (state waiting), takes the time.
          const early = WAIT_WORK_AFTER_MS - waiter.stood;
          const job = o.stay && early <= 0 ? await o.team.waitTurn(turn.reason, b.standings(), MAX_HELP_TURNS, turns.low) : undefined;
          if (job?.kind === 'model') { await sideTook(); await assist('wait_work', job, { 'swarm.team_help_waiting': true }); continue; }
          const over = await standInTeam(turn.reason, turn.reason, early);
          if (over) return over;
          continue;
        }
        if (turn.kind === 'end' && (turn.failed.length || setAside().length)) { // nothing is open but blocked units
          if (!o.stay || killed) return end('stuck', `team: unit(s) failed: ${turn.failed.join(', ')}`);
          for (const [id, x] of [...blocked]) if (!x.goals.size && !turn.failed.includes(id)) blocked.delete(id); // a teammate's block that is over
          for (const id of turn.failed) if (blocked.get(id)?.trying !== false) { const why = await o.team.failReason(id).catch(() => () => undefined); await block(id, openIn(id), (g) => why(g) ?? ON_BOARD); } // a teammate's, or from before a restart
          if (await holdsStage()) continue;
        }
        if (turn.kind === 'help') {
          const known = blocked.get(turn.unit.id);
          if (known) { known.at = await gameTick(); await playOn(); continue; } // a teammate tries a blocked unit again: that is this round's try, and no help job
          if (await scienceTurn() || await carryTurn()) continue;
          const ht = await o.team.helpTurn(turn.unit, turn.partner, b.standings(), MAX_HELP_TURNS, await o.clock.tick(), turns.low);
          for (const n of o.team.takeNotices()) o.tracer.startSpan('team_note', { parent: span, attributes: { 'swarm.team_note': n.slice(0, 500) } }).end();
          if (ht.kind === 'model') { await sideTook(); await assist('help', ht, { 'swarm.team_help_unit': turn.unit.id }); continue; }
          // Nothing is asked and nothing to do: no model call, unless a chat line or the stay timer wakes it.
          if (await wakeTurn('help')) continue;
          const over = await standInTeam(ht.reason ?? `nothing to help ${turn.partner} with`, `helping ${turn.unit.id}`);
          if (over) return over;
          continue;
        }
        if (turn.kind === 'work') {
          unit = turn.unit;
          if (!goalNext && await carryTurn(true)) continue; // the unit stays its own meanwhile
          const set = blocked.get(unit.id);
          if (set) set.trying = true; // open again on the board, by whoever
          const open = b.open(unit.goal, !!o.stay);
          const spent = (g: Goal) => !!o.stay && ((attempts.get(g.id) ?? 0) >= maxAttempts || rests(g.id)); // the unit's other goals come first
          // A goal that only waits, or is not worked here (waitsFor), is left without a model call and looked at again at the blocked goals' retry.
          const parked = new Map<string, string>();
          if (o.stay) for (const g of open) { const why = await waitsFor(g); if (why) parked.set(g.id, why); }
          goal = open.find((g) => !spent(g) && !parked.has(g.id));
          if (!goal && parked.size) {
            await block(unit.id, open.map((g) => g.id), (id) => parked.get(id) ?? lastReport(id), unit, true);
            idle.n = 0;
            continue;
          }
          if (!goal) {
            // No goal left to try but the unit is not done: a goal of it is unknown (its look is stale or missing). Look, as the unknown goal names.
            const unk = b.unknown(unit.goal).filter((g) => !open.includes(g));
            if (o.stay) for (const g of unk) { const why = await waitsFor(g); if (why) parked.set(g.id, why); }
            const fresh = unk.find((g) => !parked.has(g.id) && !rests(g.id) && (lookTurns.get(g.id) ?? 0) < MAX_LOOK_TURNS);
            if (fresh) { lookTurns.set(fresh.id, (lookTurns.get(fresh.id) ?? 0) + 1); goal = fresh; looking = true; idle.n = 0; }
            else if (!open.length && !unk.length && ++idle.n <= 3) { // just taken and it holds already: the next round reports it done
              idle.unit = unit.id;
              if (idle.n > 1) await rest(`nothing left to do in ${unit.id}, but the board still has it open`, { maxMs: POLL_MS });
              continue;
            }
            else if (o.stay && !killed) {
              const ranOut = open.find((g) => !blockedBy.has(g.id));
              if (ranOut && await replan('attempts_exhausted', ranOut.id)) continue;
              const ids = [...open, ...unk].map((g) => g.id);
              await block(unit.id, ids.length ? ids : [unit.id], (id) => parked.get(id) ?? (open.some((g) => g.id === id) ? lastReport(id) : unk.length ? `I cannot confirm it: ${b.standing(id).reason}` : 'nothing to do'), unit);
              idle.n = 0;
              continue;
            }
            else return end('stuck', `team: unit ${unit.id} has no goal left but is not done${unk.length ? ` (still unknown after ${MAX_LOOK_TURNS} look turns each: ${unk.map((g) => `${g.id}: ${b.standing(g.id).reason}`).join('; ').slice(0, 300)})` : ''}`);
          } else idle.n = 0;
        }
      } else {
        const aside = new Set(setAside().flatMap((x) => [...x.goals.keys()]));
        goal = b.nextOpen(aside); // other work first
        for (let why: string | undefined; goal && o.stay && (why = await waitsFor(goal)); goal = b.nextOpen(aside)) {
          const said = why;
          await block(goal.id, [goal.id], () => said, undefined, true);
          aside.add(goal.id);
        }
        if (!goal && aside.size) {
          goal = b.broken().find((g) => !aside.has(g.id));
          if (!goal && await holdsStage()) continue;
        }
      }
      const final = !goal;
      if (!final) allDoneAt = undefined; // real work again (a structural goal re-opened): the 6 minute clock counts from the next all-done
      if (!goal) {
        await finalSequence();
        if (killed) continue;
        const nowMs = o.team?.now() ?? Date.now();
        allDoneAt ??= nowMs;
        const passS = Math.round((nowMs - allDoneAt) / 1000);
        const stillOpen = blocking().map((g) => `${g.id}: ${nowReads(g)}`);
        const c = await o.team?.completion(blocking().map((g) => g.id));
        if (o.stay && charter.next) o.tracer.startSpan('stage_final_pass', { parent: span, attributes: { 'swarm.stage_open': stillOpen.join('; ').slice(0, 1000), ...(c ? { 'swarm.stage_waiting': c.waiting.join('; ').slice(0, 1000) } : {}), 'swarm.stage_left_to_upkeep': b.leftToUpkeep().map((g) => g.id).join(','), 'swarm.stage_seconds': passS } }).end();
        // A team run is complete only when its own fresh final verdicts hold and every owner of a shared unit has a fresh verdict that holds too.
        if (c ? !c.open.length && !c.waiting.length : !stillOpen.length) {
          if (!o.stay) return end('complete', completeText(b));
          if (charter.next) return await advance();
          await standBy();
          if (!killed) await check();
          continue;
        }
        if (c && o.stay && !killed) { // not proven now: the units go back to open and are worked again; or the partner's verdict is awaited
          if (passS * 1000 >= STAGE_BOUND_MS && !boundSaid) {
            boundSaid = true;
            const openText = [...blocking().map((g) => `${g.title}: ${nowReads(g)}`), ...c.waiting.map((w) => w.replace(/^[^:]+(?=: )/, titleOf))];
            const line = `Stage end not closed ${Math.round(passS / 60)} min after every goal read done. Still open: ${openText.join('; ') || 'nothing listed'}.`.slice(0, 600);
            o.tracer.startSpan('stage_final_pass', { parent: span, attributes: { 'swarm.stage_bound': line, 'swarm.stage_seconds': passS } }).end();
            try { await o.team!.tell(line); } catch { /* the span keeps it */ }
          }
          const back = turns.tasks !== reopenedAt ? await o.team!.reopen(c.open) : [];
          reopenedAt = back.length ? turns.tasks : -1;
          if (back.length) o.tracer.startSpan('team_reopen', { parent: span, attributes: { 'swarm.team_reopened': back.join(',') } }).end();
          else await playSlice(`waiting for the team: ${c.waiting.join('; ') || c.open.join(', ')}`);
          if (!killed) await check();
          continue;
        }
        // The "true right now" checks were tried once above and are not looped on: the run is partial and names what is open.
        if (c) return end('partial', `${completeText(b)}; team: every unit done on the board but not proven now. Open goals: ${c.open.join(', ') || 'none'}${c.waiting.length ? `; waiting for the partner's verdict: ${c.waiting.join('; ')}` : ''}`);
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
      const was = blocked.get(unit?.id ?? goal.id);
      const fails = (final ? [...new Set([...was?.goals.values() ?? []].flat())] : was?.goals.get(goal.id)) ?? [];
      const retry = fails.length ? unblockLines(memory, b.tick, final ? blocking() : [goal], b.standings(), fails, await bodyAt()) : [];
      const verdict = b.standing(goal.id), starved = final ? undefined : await starvedLine(goal);
      const text = await identity() + (final ? [...await firstJobs(), finalText(await known()), ...retry].join('\n') : goalText(charter, goal, verdict, reports.get(goal.id), outline(), { ...(o.team && unit ? { team: await o.team.promptLines(unit) } : {}), known: await known(), hover: await hoverFor(goal, verdict), refuel: burnerGoal(goal), blocked: retry, first: await firstJobs(), duties: await openDuties(false) })
        + (hint ? `\nThe planner chose this goal now because: ${hint.reason}${hint.playbooks.length ? ` (playbooks that apply: ${hint.playbooks.join(', ')})` : ''}.` : '') + (starved ? `\n${starved}` : '')) + await deathText();
      /** Whether what this turn works on holds now: the fresh verdict, so a goal that was done before and broke is not taken for repaired. */
      const holdsNow = (): boolean => (final ? !b.failing().length : b.standing(goal!.id).status === 'done');
      const about = final ? () => b.failing() : () => [goal!], from = unit, servedBefore = o.stay?.served?.() ?? 0;
      await sideTook();
      inHand = final ? undefined : { goal, ...(unit ? { unit } : {}) };
      const r = await modelTurn(looking ? 'look' : final ? 'final' : fails.length ? 'unblock' : 'work', text, {
        goal: {
          holds: async () => { await check(true); return holdsNow(); }, watch: async () => watchSpec(memory, about(), await o.clock.tick()),
          checks: () => (final ? b.failing() : b.nodes.filter((x) => !x.later && !b.everDone(x.g.id)).map((x) => x.g)).flatMap((g) => (g.check ? [g.check] : [])),
        },
        ...(from && !final ? { lost: () => o.team!.lostTo(from) } : {}) });
      inHand = undefined;
      goalNext = false;
      if (killed) continue;
      if (r.kind === 'lost' || r.kind === 'died' || r.kind === 'model_down' || r.kind === 'ordered') { // no attempt, no verdict for the goal
        if (looking) lookTurns.set(goal.id, Math.max(0, (lookTurns.get(goal.id) ?? 1) - 1));
        await check();
        if (r.kind === 'lost') { // the unit is another agent's now
          o.tracer.startSpan('team_lost', { parent: span, attributes: { 'swarm.team_lost': r.why.slice(0, 300), 'swarm.team_lost_unit': unit!.id } }).end();
          for (const g of tasksOf(unit!.goal)) attempts.delete(g.id); // a full set if it comes back
        } else if (r.kind === 'died') { // the unit is released with the reason and the agent goes on after the respawn
          if (o.stay && unit && openIn(unit.id).length) await block(unit.id, openIn(unit.id), () => r.why, unit);
          else reports.set(goal.id, r.why.slice(0, REPORT_CHARS));
        }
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
      const cut = r.kind === 'capped' || r.kind === 'tool_timeout' ? r : undefined, claimed = r.kind === 'claim' ? r.claim : undefined, said = r.kind === 'done' ? r.text.replace(/\s+/g, ' ').trim() : '';
      if (o.planner) outcomes.push({ goal: goal.id, status: cut ? 'capped' : claimed?.status ?? 'ended', reason: (cut ? `stopped: ${cut.detail}` : claimed?.reason ?? said).replace(/\s+/g, ' ').slice(0, 300) });
      if (!cut && newMilestones().length) await replan('milestone_done');
      if (cut) { // the task used its steps, or in stay mode its time: an attempt like any other, not an error
        reports.set(goal.id, cut.reason === 'max_steps' ? `the last attempt reached its limit of ${r.steps} steps without finishing` : `the last attempt was cut off: ${cut.detail}`);
        continue;
      }
      if (claimed?.status === 'blocked') {
        // A blocked claim that says something does not exist while Memory (or a goal done before) holds it is not a verdict: it is refused with the list, as one attempt.
        // After the first refusal of a goal a repeated claim stands unless the known list changed since; at most MAX_REFUSALS per run.
        const c = refusedBlocked >= MAX_REFUSALS ? undefined : await contradiction(claimed.reason);
        const sig = knownSignature(memory, { tick: await o.clock.tick(), wall: 0 });
        if (c && refusedWith.get(goal.id) !== sig) {
          refusedWith.set(goal.id, sig);
          refusedBlocked++;
          record({ goal: goal.id, status: 'blocked', reason: claimed.reason, check: b.reached().get(goal.id)?.status ?? 'unknown', checkReason: `refused: contradicts what you built (${c.entity})` }, { 'swarm.claim_refused': c.entity });
          reports.set(goal.id, `your blocked claim was refused: you said ${c.entity} is missing, but you built or looked at it. ${c.list.join(' ')}`.slice(0, 1500));
          continue;
        }
      }
      if (claimed) {
        const v: Verdict = final ? (b.failing().length ? { status: 'not_done', reason: `still open: ${b.failing().map((g) => g.id).join(', ')}` } : { status: 'done', reason: 'all final checks hold' }) : (o.stay ? b.standing(goal.id) : b.reached().get(goal.id)!);
        const claim: Claim = { goal: goal.id, status: claimed.status, reason: claimed.reason, check: v.status, checkReason: v.reason };
        record(claim, { 'swarm.check_status': v.status, 'swarm.check_reason': v.reason });
        if (claim.status === 'blocked') {
          // The turn did what a person asked for and ended with that: the goal is as open as before.
          if (goal.id !== FINAL && (o.stay?.served?.() ?? 0) > servedBefore) { reports.set(goal.id, `the last attempt went to a player's request (${claim.reason.slice(0, 300)}). That is over: go on with this goal now`); continue; }
          // One attempt like any other: the next one is shown the reason; at the attempt limit the run ends as blocked.
          blockedBy.set(goal.id, claim.reason);
          const at = goal;
          if (o.stay && goal.id !== FINAL && v.status !== 'done') { const tick = await gameTick(); await changePlanets((p) => noteBlocked(p, at, HOME, claim.reason, tick, researched(), (x, y) => sameReason(x, y, madeItem(at)))); }
          reports.set(goal.id, `you declared this blocked: ${claim.reason.slice(0, REPORT_CHARS)}`);
          if (goal.id !== FINAL && await replan('task_blocked', goal.id)) continue;
          restUntold(goal);
          if (o.stay && unit) attempts.set(goal.id, maxAttempts); // no more attempts in this round: the unit's other goals, then other work; tried again when due
          continue;
        }
        restUntold(goal);
        reports.set(goal.id, v.status === 'done' || claim.status === 'goes_on' ? claim.reason.slice(0, REPORT_CHARS)
          : `you declared this done, but the check says ${v.status}: ${v.reason}${v.look ? ` (${v.look} would settle it)` : ''}`);
        continue;
      }
      restUntold(goal);
      reports.set(goal.id, said.slice(0, REPORT_CHARS));
    }
  } catch (e) {
    span.setAttributes({ 'swarm.tasks': turns.tasks });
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
