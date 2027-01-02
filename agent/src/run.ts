// `swarm agent run`: connects to the agent's running client and runs one task with the real model.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Player, neutralState } from '../../rig/src/player.ts';
import { onlinePlayers, query, chatTick, tick, type Hovered, type SelfState } from '../../rig/src/senses.ts';
import { Looks, sawInside } from '../../rig/src/looks.ts';
import type { Flows, Frame, GraphOf, ProductionView } from '../../rig/src/production.ts';
import { RUNTIME, requireName } from '../../rig/src/paths.ts';
import { loadClient, sockPath } from '../../rig/src/client.ts';
import { parseRunArgs, type RunArgs } from './args.ts';
import { Budget, costUsd, type BudgetHold } from './budget.ts';
import { callTool, runTask, type Outcome, type RunTaskOptions } from './loop.ts';
import { Refusals } from './refusals.ts';
import type { Model } from './model.ts';
import { claudeFor, type Claude } from './billing.ts';
import { TwoModels } from './two-models.ts';
import { OPERATOR_PROMPT } from './prompt.ts';
import { booksText, byPlanetOn, composeByPlanet, composeSystem, planetBooks, sharedBooks, listPlaybooks, loadPlaybook, playbookId, roleText, PLAYBOOKS_DIR, ROLE_PLAYBOOKS, type Playbook } from './playbooks.ts';
import { DEATH_KIND, makeDeathWatch, type DeathFact, type DeathHands } from './death.ts';
import { noteAttackSide } from './safe-side.ts';
import { openPlaybookTool, planetBookLine } from './playbook-tool.ts';
import { defaultTools, type FullHands, type Hands, type ToolRegistry } from './tools.ts';
import type { PlacedHands } from './tools.ts';
import { attackWatch, NEW_ALERT_TICKS, noteFoes, standingOf } from './fight-tool.ts';
import { lookAtAttack, type AttackLookHands } from '../../rig/src/attack-look.ts';
import { knownStanding, lossTracker } from './losses.ts';
import { baseMiddle } from './long-ways.ts';
import { dropGunGhosts, planLasers } from './losses-lasers.ts';
import { lineAlarm, lineMender, type LineMender } from './losses-line.ts';
import { cutHandsOf, cutLook, namesCuts } from './line-cuts.ts';
import { machineFacts, scienceDuty, type ScienceDuty } from './science.ts';
import { allTeamChests, CHEST_TICKS, mergeChests, ownChests, teamChests } from './chests.ts';
import { bodyPlaces, namesChests } from './chest-hint.ts';
import { bagDuty, robotsBring } from './bag-duty.ts';
import { inStore, lookAtStore, namesStore, PLAIN_CHEST, storeAt, storeEyes, type StoreHands } from './store.ts';
import { ALL_CHESTS, readRobots } from '../../rig/src/robots.ts';
import { HOME } from '../../rig/src/place.ts';
import { BagLog, teamBodies } from './bodies.ts';
import { readLosses, type LossRead } from '../../rig/src/losses.ts';
import { warmSeen } from '../../rig/src/seen.ts';
import { alertsNear, readCombat, type Combat } from '../../rig/src/combat.ts';
import { assess } from '../../rig/src/threats.ts';
import { CombatLoop, endsAssault, LONGEST_WAIT_S } from './combat.ts';
import { kitPlaces } from './kit-places.ts';
import { kitNow } from './own-tank.ts';
import { Details } from './details.ts';
import { hasArtillery, hasLasers, lookTargets } from './threats-tool.ts';
import { readVehicle } from '../../rig/src/drive.ts';
import { fileTracer, type Tracer, timed } from './trace.ts';
import { Telemetry, telemetryModel } from './telemetry.ts';
import { takeLock } from './lock.ts';
import { charterChain, loadCharter, rateChecks, stageOfBase, type Charter } from './goals.ts';
import { describeCharter, runCharter, type CharterResult, type LatchState, type TaskHooks } from './driver.ts';
import { AnthropicPlanModel, loadIntent, Planner, PLANNER_CAP_USD_PER_HOUR, type PlanModel } from './planner.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { ConsoleLine } from '../../rig/src/senses.ts';
import { lowConfidenceLog, type ReflexProvider } from './reflex.ts';
import { JEV_KEY_VARS, jevConfigured, shadowLog, withJevShadow } from './jev.ts';
import { Rulebook, withRules } from './rulebook.ts';
import { DEFAULT_BILLING } from '../../rig/src/claude-login.ts';
import { DEFAULT_MAX_SHARE } from '../../rig/src/plan-limit.ts';
import { withoutSelfPrefix } from './self-prefix.ts';
import { Ears, teamOf, agentList } from './ears.ts';
import { OwnerWords } from './owner-words.ts';
import { Board, HUMAN_PREFIX } from './board.ts';
import { sweepWith } from './laser-strike-tool.ts';
import { strikeSweep } from './strike-note.ts';
import { boardPrompt, traceBoard, withBoard } from './board-tools.ts';
import { lastNotes } from './after-act.ts';
import { onFallback as onLayoutFallback } from '../../rig/src/layout.ts';
import { burnOf, refuelRound, type RefuelHands } from '../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../rig/src/gamedata.ts';
import { glebaWatch } from './gleba-watch.ts';
import { DutyBook, dutyChain, tellMove, type Duty } from './duties.ts';
import { gearDuty } from './gear.ts';
import { armourDuty, type ArmourDuty } from './armour.ts';
import { rearmDuty, withRearm, type RearmDuty } from './rearm.ts';
import { armer, armTalk, DANGER_TILES, Stocks } from './stocks.ts';
import { armHandsOf } from '../../rig/src/routines/arm.ts';
import { repairDuty, repairKey, CLAIM_MS } from './repair.ts';
import { keptChests } from './turret-ammo.ts';
import { lasersKnown } from './losses-lasers.ts';
import { repairHandsOf } from '../../rig/src/routines/repair-area.ts';
import { whenDue } from './when-due.ts';
import { researchDuty, closeAlarm, SAY_AGAIN_MS, withResearchHold, type Stuck, type Switch } from './research-duty.ts';
import { wished, withResearchWish, type Order } from './research-order.ts';
import { beltDuty, beltHandsOf, beltJob, beltOffer } from './belt-duty.ts';
import { drillDuty, drillHandsOf } from './drill-duty.ts';
import { fallDuty, fallHandsOf, fallWorker } from './fall-duty.ts';
import { stopsOf, storedPacks, supplyDuty } from './supply-duty.ts';
import { lookAtHeld, type Held } from './held-makers.ts';
import type { FieldHands } from '../../rig/src/ore-falls.ts';
import { ghostSweep, sweepHandsOf, type SweepPlayer } from './ghost-sweep.ts';
import { TeamNests, useNests } from './losses-nests.ts';
import { checkNests, freshTurrets, nestsFor, outlineTurrets, turrets as teamTurrets, turretsSeen, turretsShown, useWalkNests } from './walk-nests.ts';
import { PAST_MS, Trips } from './trips.ts';
import { unclaimedDuty, unclaimedHandsOf } from './unclaimed-duty.ts';
import { unbuildable, useUnbuildable, currentOrder } from './unbuildable.ts';
import { QUEUE_MAX, researchGlance, type LabSupply, type ResearchView } from '../../rig/src/research.ts';
import type { BagHands } from '../../rig/src/routines/bag-request.ts';
import { gearHandsOf } from '../../rig/src/routines/gear-up.ts';
import { NO_POWER, boardBoilerTeam, boardRoundTeam, makeUpkeep, upkeepHandsOf, type Upkeep, type UpkeepReport } from './upkeep.ts';
import { enemiesInSight } from '../../rig/src/threats.ts';
import { driveOff, ownCarBeside, sitsOutside } from './drive-tool.ts';
import { tankShoots } from './tank-nest-tool.ts';
import { urgentOrder } from './order-watch.ts';
import { askedBeforeFinish } from './order-pace.ts';
import { storeCheck } from './store-check.ts';
import { chatNotice, guardHands, noBoardHands, offLimits, powerHands, type GuardedHands } from './hands-guard.ts';
import { attacker, flightStep, LEASH_TILES, recentTrouble, selfDefence, TANK_SHOOT_MS } from './self-defence.ts';
import { stoppable, type StopHands } from '../../rig/src/cancel.ts';
import { farLook, fight, type FightHands } from '../../rig/src/routines/fight.ts';
import { isMedium, mediumSeen, readScreen } from '../../rig/src/routines/clear-nest.ts';
import { DEFAULT_OWNERSHIP, Ownership, type OwnershipMode } from './ownership.ts';
import { orderFrom, Whereabouts } from './whereabouts.ts';
import { placeOf } from './stand-on.ts';
import { onPlace, readPlace, type Place } from '../../rig/src/place.ts';
import { ownPlaces } from './own-places.ts';
import { placedByMe, Team, unitsOf, unitText } from './team.ts';
import { fillerHandsOf, makeWaiter, type Focus, type Job } from './filler.ts';
import { emitFlow } from './flow.ts';
import { checkOrder, productionOf } from './goal-check.ts';
import { factsProcess, fileDecisions, fileSettings, Reflection, type AskReflect } from './reflect-run.ts';
import { readResume, resumeLine, stageFrom, teamStage, writeStage, ResumeKeeper, RESUME_FILE, EARS_FILE, readEarsState, writeEarsState } from './resume.ts';

/** How often a combat read writes this agent's position to the board. */
const NOTE_POSITION_MS = 3000;
/** The longest a running tool's alarm waits for the attack notice. */
const ALARM_WAIT_MS = 200;
export const TASK_TIMEOUT_MS = 30 * 60_000;
/** After SIGTERM or SIGINT the client is put back to the neutral state for at most this long (the supervisor waits 30 s, the process exits after 20 s). */
const NEUTRAL_BOUND_MS = 6000;

/** The planner may count on rate goals only when the operator has the production look. */
export const rateReadable = (tools: ToolRegistry): boolean => tools.get('look_production') !== undefined;

/** One line a script can parse: key=value pairs separated by spaces. */
export function summaryLine(outcome: string, done: number, total: number, steps: number, costUsd: number, startedMs: number): string {
  return `summary outcome=${outcome} goals=${done}/${total} steps=${steps} cost=${costUsd.toFixed(4)} seconds=${Math.round((Date.now() - startedMs) / 1000)}`;
}

/** One line for the run summary: how often this agent touched others' builds, by group (empty without a board). */
export function touchLine(h: GuardedHands): string[] {
  const t = h.touches?.();
  if (!t) return [];
  return [`touches mode=${t.mode} others_additive=${t.additive} others_changing=${t.changing} refusals=${t.refusals}`];
}

/** Whether the command should exit with an error for this first output line. A capped task is not one; a blocked or stuck run is. */
export function failedRun(firstLine: string): string | undefined {
  if (firstLine.startsWith('stopped')) return `task stopped: ${firstLine.slice(9, firstLine.indexOf(')'))}`;
  if (firstLine.startsWith('stuck')) return 'charter run stuck: see the report above';
  if (firstLine.startsWith('blocked')) return `the operator declared the work blocked: ${firstLine.slice(9, 200)}`;
  return undefined;
}

/** The lines printed after a task. */
export function describeOutcome(o: Outcome, traceFile: string): string[] {
  const head = o.kind === 'done'
    ? (o.claim?.status === 'blocked' ? `blocked: ${o.text}` : o.claim?.status === 'goes_on' ? `goes on: ${o.text}` : `${o.problem ? 'problem reported' : 'done'}: ${o.text}`)
    : o.reason === 'max_steps' ? `capped (max_steps): ${o.detail}` : `stopped (${o.reason}): ${o.detail}`;
  return [head, `steps ${o.steps}, cost $${o.costUsd.toFixed(4)}`, `trace ${traceFile}`];
}

/** memory and tick are what a charter run needs: the Memory the looks write to, and the game tick. */
export type Connection = { hands: FullHands; close(): void;
  /** Without it the agent does not watch for its own death (a fake connection). */
  lifeHands?: DeathHands;
  /** What is on screen that matters in a fight: attack alerts are noticed from it. */
  combat?: () => Promise<Combat>;
  /** On which surface the body is, and a call at each change a combat read shows. Without them the agent is at home. */
  place?: () => Promise<Place>; onPlace?: (f: (now: Place) => void) => void;
  /** What attacks destroyed, and what stands at the given places (rig/src/losses.ts): a team writes it down and builds it again. */
  losses?: (places: { name: string; x: number; y: number }[]) => Promise<LossRead>;
  /** Back to the neutral state (keys released, map and windows closed, cursor cleared), bounded; what a stopped run does last. */
  neutral?: () => Promise<{ ok: boolean; open: string[] }>;
  /** Latch: from now on the hands send no input (an abandoned tool in flight fails at its next call), except neutral's own. Never cleared. */
  halt?: () => void; memory?: Memory; tick?: () => Promise<number>; /** The clock chat lines are stamped with (it runs on in a pause); tick when absent. */ chatTick?: () => Promise<number>;
  /** Console lines after a tick (Player.heard). Without it the agent does not listen to chat. */
  heard?: (sinceTick: number) => Promise<ConsoleLine[]>;
  /** The names of the players connected (the player list). Without it no chat notice is posted: nobody is known to read it. */
  online?: () => Promise<string[]>;
  /** What names this game apart from another with the same server name: a hash of the map seed. Without it nothing is resumed. */
  identity?: () => Promise<string> };
export type RunDeps = { model: Model; connect: () => Promise<Connection>; tracesDir: string; run: string; spendFile: string; lockFile: string; playbooksDir?: string; chartersDir?: string; telemetry?: Telemetry;
  /** Where the owner rulebook and the low-confidence log are kept; with the reflex provider and a connection that can hear, the agent listens to chat. */
  agentDir?: string; reflexProvider?: ReflexProvider; /** Asked once about an owner's line the reflex provider gave no answer for. */ strongReflexes?: ReflexProvider;
  /** The environment to look for a Jev key in, used only with --shadow-jev (Jev is then asked beside the reflex provider and only logged to shadow.jsonl). */
  shadowEnv?: Record<string, string | undefined>;
  /** Names of the other agents (their chat is never a rule or a request). */
  agentNames?: string[]; warn?: (line: string) => void;
  /** The shared board of this game: its tools, the guard and the prompt hook are added for this agent. */
  board?: Board;
  /** The planner's model (--planner); the real one when absent. */
  planModel?: PlanModel;
  /** The agent's own look back every 15 minutes (reflect-run.ts): who answers its question. Team play with --stay only; absent: none. */
  reflect?: AskReflect;
  /** No calls for now although money is left: the subscription's window is used up. */
  hold?: BudgetHold;
  /** What to do when the first call finds no usable login. */
  signInHint?: string;
  /** SIGINT or SIGTERM of the process: a charter run writes its last evaluate span and ends as stopped (interrupted). */
  signal?: AbortSignal;
  /** How often a changed memory is written to disk while resume is on (default 30 s). */
  saveEveryMs?: number;
  /** How often the destroyed-alerts are read on their own timer (default 10 s, agent/src/losses.ts). */
  lossEveryMs?: number };

/**
 * Connects, runs the task, always closes the connection. Returns the lines to print; throws one-line errors.
 * A credentials failure or a rejected request (bad_request) on the very first model call removes the trace (nothing useful in it) and reports one line;
 * later ones keep the trace and report the normal stopped outcome. One run per agent: a second one is refused.
 */
export async function executeRun(a: RunArgs, d: RunDeps): Promise<string[]> {
  const release = takeLock(d.lockFile, `agent ${a.agent}`);
  try {
    return await runLocked(a, d);
  } finally {
    release();
  }
}

async function runLocked(a: RunArgs, d: RunDeps): Promise<string[]> {
  const startedMs = Date.now();
  const dir = d.playbooksDir ?? PLAYBOOKS_DIR;
  const booksOf = (c?: Charter) => [...new Set(c?.playbooks ?? a.playbooks ?? [])].map((n) => loadPlaybook(n, dir)); // the stage's own playbooks; the session's only for a stage without a list
  if (a.shadowJev && !jevConfigured(d.shadowEnv ?? process.env)) throw new Error(`--shadow-jev needs a Jev key: set one of ${JEV_KEY_VARS.join(', ')}`); // before anything is touched
  if (d.agentDir) hideStoredSeeds(d.agentDir); // before the rulebook reads its file
  const book = d.agentDir && d.reflexProvider ? new Rulebook(path.join(d.agentDir, 'rulebook.json')) : undefined; // before anything is touched
  // The combat role (combat.ts): its playbook is in the prompt of the holder only.
  let fighter: CombatLoop | undefined;
  // Playbook combat is in the catalogue of the combat role's holder only.
  const warned = new Set<string>(); // a broken file is said once, not at every task
  const available = () => listPlaybooks(dir, (m) => { if (!warned.has(m)) { warned.add(m); (d.warn ?? ((l) => console.error(l)))(`warning: ${m} (skipped in the catalogue)`); } }).filter((p) => p.name !== 'combat' || !!fighter?.held());
  const mode: OwnershipMode = a.ownership ?? DEFAULT_OWNERSHIP;
  const combatBook = () => (fighter?.held() && !loaded.some((p) => p.name === 'combat') ? loadPlaybook('combat', dir) : undefined);
  // Load by planet (playbooks.ts): what the current task carries; decided at the start of each task from where the body stands.
  let byPlanet = byPlanetOn(d.board?.dir), hereBooks: Playbook[] = [];
  const inSystem = () => (byPlanet ? sharedBooks(loaded, dir) : loaded.filter((p) => !ROLE_PLAYBOOKS.includes(p.name)));
  const inPrompt = () => [...inSystem(), ...hereBooks, ...loaded.filter((p) => ROLE_PLAYBOOKS.includes(p.name)), ...[combatBook()].flatMap((p) => p ?? [])];
  const bookSource = { books: available, loaded: () => inPrompt().map((p) => p.name) }; // for open_playbook
  // The system prompt is cached as one block, so it holds nothing of this agent: agents with the same playbooks share it. The name and the rules
  // (learned from chat, read anew for each task) stand at the head of the first user message instead.
  const systemNow = () => { const s = byPlanet ? composeByPlanet(OPERATOR_PROMPT, loaded, available(), dir) : base; return d.board ? `${s}\n\n${boardPrompt(mode)}` : s; };
  const named = new RegExp(`^You are ${a.agent}, one of the players on this team`, 'm'); // a team's texts say it already (Team.identityLine)
  const prefaceNow = () => { const rules = book ? withRules('', book).trim() : '', role = roleText([...loaded, ...[combatBook()].flatMap((p) => p ?? [])]); return (text: string) => [role, booksText(hereBooks), named.test(text) ? '' : `You are ${a.agent}, one of the players on this team.`, rules, text].filter(Boolean).join('\n\n'); };
  // A charter may name a next one (a chain, followed in --stay only): the whole chain and its playbooks load now, so a bad name fails before anything is touched.
  const first = a.charter ? (a.planner ? loadIntent(a.charter, d.chartersDir) : loadCharter(a.charter, d.chartersDir)) : undefined;
  const chain: Charter[] = first && !a.planner ? charterChain(first as Charter, d.chartersDir) : first ? [first as Charter] : [];
  for (const c of chain) booksOf(c);
  let stage = 0; // the index in the chain of the charter being played; a restart in the same game resumes the stage it was in
  let charter: Charter | undefined = first as Charter | undefined;
  let loaded = booksOf(a.planner ? undefined : charter); // the first stage's own playbooks too
  let base = composeSystem(OPERATOR_PROMPT, loaded, available());
  if (a.team && !d.board) throw new Error('--team needs the board: set FSWARM_BOARD=SERVER'); // before anything is touched
  const planModel = a.planner ? (d.planModel ?? new AnthropicPlanModel()) : undefined;
  const budget = new Budget({ capUsdPerHour: a.capUsdPerHour, file: d.spendFile, ...(d.hold ? { hold: d.hold } : {}) });
  const tele = d.telemetry;
  const { tracer, file } = fileTracer(d.tracesDir, d.run, a.agent, tele?.onSpan);
  const model = tele ? telemetryModel(d.model, tele) : d.model;
  const conn = await d.connect();
  // The one choke point: from here on nothing uses conn.hands. With a board every hand is wrapped by the board's areas and the ownership
  // record (agent/src/hands-guard.ts); the model's tools, the filler, upkeep, the watch and refuel rounds, help tasks and the final
  // sequence all get these. Only an agent without a board (no shared game) gets hands that are not wrapped.
  const own = d.board ? new Ownership(d.board.dir, a.agent) : undefined;
  if (own && conn.tick) { try { own.validate(await conn.tick()); } catch { /* the tick could not be read: the records stay */ } } // a new map under the same server name inherits nothing
  // Memory, board and records are those of the surface this agent is on; away from Nauvis the duties of the base at home rest.
  const moves: (() => void)[] = []; // what is made anew for another surface, because it keeps positions
  let hasTool = (_name: string): boolean => false; // set once the tools are made
  const where = new Whereabouts({ agent: a.agent, ...(conn.memory ? { memory: conn.memory } : {}), ...(d.board ? { board: d.board } : {}), ...(own ? { own } : {}), has: (t) => hasTool(t), onMove: (from, to) => {
    for (const f of moves) f();
    tracer.startSpan('moved', { attributes: { 'swarm.agent': a.agent, 'swarm.moved_from': from.surface, 'swarm.moved_to': to.surface, ...(to.platform === undefined ? {} : { 'swarm.platform': to.platform }) } }).end();
  } });
  if (conn.place) {
    try { await where.start(await conn.place()); } catch (e) { (d.warn ?? console.error)(`place unknown (${(e as Error).message.slice(0, 80)}): taken as Nauvis until a look says otherwise`); }
    conn.onPlace?.((p) => where.now(p));
  }
  /** The new character may be on another surface than the old one: that is read before anything is said of the death. */
  const bodyHands = (h: DeathHands): DeathHands => ({ ...h, life: (detail) => h.life(detail), ready: async (ms) => { const r = await h.ready(ms); if (conn.place) await conn.place().then((p) => where.now(p), () => undefined); return r; } });
  // Every read of the screen also says on the board where this agent is and whether it lives: who answers an attack is picked from that.
  // The write is never awaited: a held board lock must not delay self-defence.
  let notedAt = -Infinity, noting = false, fightReadAt = -Infinity;
  const seen = conn.combat;
  // Aboard a platform the alerts are of asteroids: the hub repairs, nobody walks or fights there.
  const read = seen && (async () => { const c = await seen(); return c.place?.platform === undefined ? c : { ...c, alerts: [] }; }), team = d.board ? { board: d.board, agent: a.agent } : undefined;
  const note = (c: Combat, fighting: boolean) => {
    if (!team || noting || (Date.now() - notedAt < NOTE_POSITION_MS && c.health !== null)) return;
    notedAt = Date.now(); noting = true;
    void team.board.standing(a.agent, { ...standingOf(c, fighting), ...(mender?.busy() ? { busy: true } : {}) }).catch(() => undefined).finally(() => { noting = false; });
  };
  // Coded routines of this agent that are running now: the production window is not opened meanwhile (productionLook).
  let routines = 0;
  const coded = async <T>(work: () => Promise<T>): Promise<T> => { routines++; try { return await work(); } finally { routines--; } };
  // A coded walk outside upkeep (arming, parts for a rebuild) shows in the trace: what for, what came of it.
  const trip = async <T>(what: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T | undefined> => (await trips.run(what, () => coded(work), signal, true)).value;
  const duty = new DutyBook({ agent: a.agent, tracer }); // whose turn it is among the coded duties, their time and errors (duties.ts)
  // Every coded walk is recorded, keeps away from attacks and ends for a new order (trips.ts). The hands and orders are made below.
  const trips = new Trips({ agent: a.agent, tracer, held: () => duty.held(), orders: async () => (await orders?.()) ?? [], nests: () => nestsFor(powerHands(hands) as unknown as Parameters<typeof nestsFor>[0]),
    recheck: (me, targets) => { const h = powerHands(hands) as unknown as Parameters<typeof nestsFor>[0]; return checkNests(h.looks, me, targets, nestsFor(h)); }, ...(read ? { read } : {}),
    ...(d.board ? { onRole: () => d.board!.combat()?.by === a.agent, mates: () => d.board!.mates(a.agent), waiting: (to: { x: number; y: number }, me: { x: number; y: number }) => d.board!.tripWait(a.agent, to, me), served: (to: { x: number; y: number }) => d.board!.tripServed(to) } : {}),
    hands: { get stopSignal() { return (hands as StopHands).stopSignal; }, releaseAll: () => (hands as StopHands).releaseAll?.() ?? Promise.resolve(), neutral: (ms) => (hands as StopHands).neutral?.(ms) ?? Promise.resolve({ ok: true, open: [] }) },
    ...(d.board ? { attacks: () => d.board!.stocks(a.agent, (b) => b.hot.map((h) => ({ ...h }))) } : {}), ...(conn.memory ? { turrets: () => outlineTurrets(conn.memory!), fresh: () => freshTurrets(conn.memory!) } : {}),
    ...(d.board ? { past: async () => [...(await d.board!.turretWork(a.agent, PAST_MS)).hot.flatMap((p) => p.times.map((at) => ({ x: p.x, y: p.y, at, what: 'an attack' }))), ...new TeamNests(d.board!.dir, d.board!.surface).deaths().map((p) => ({ x: p.x, y: p.y, at: p.at, what: 'a death' }))] } : {}) });
  trips.guardRun(conn);
  moves.push(() => trips.moved());
  // Arming from the team's stocks (stocks.ts); built below, once the hands are.
  let clearStrikes: (() => Promise<string | undefined>) | undefined; // what a stopped laser_strike left (strike-note.ts)
  let armed: ReturnType<typeof armer> | undefined, stocks: Stocks | undefined, armoured: ArmourDuty | undefined, rearm: RearmDuty | undefined;
  // Each such read also notes what was destroyed: the alerts do not stay for ever.
  // A job outside the loaded turrets that this agent is not armed for (arms-first.ts).
  const jobArms = async () => { const c = await read?.(); return !c || c.health === null ? undefined : { gun: c.gun, magazines: c.magazines + c.spare }; };
  const jobWaits = (why: string) => { tracer.startSpan('job_waits', { attributes: { 'swarm.agent': a.agent, 'swarm.waits_why': why } }).end(); };
  let mender: LineMender | undefined; // a broken belt, pipe or pole is mended at once (losses-line.ts); built below, once the hands are
  const makeLosses = () => (!where.aboard && team && conn.losses && conn.memory ? lossTracker({ ...team, memory: conn.memory, read: conn.losses, judge: (book) => mender?.judge(book), survey: () => mender?.survey(), supply: (need) => trip('parts for a rebuild', async () => armed?.supply(need)),
    unghost: (spots) => trip('ghosts of written-off turrets', () => dropGunGhosts(hands, spots)), lasers: (guns) => trip('laser turrets for a rebuild', () => planLasers(team.board, team.agent, hands, guns)),
    ...(read ? { arms: jobArms } : {}), waits: jobWaits,
    failed: (kind, error) => { tracer.startSpan('losses_failed', { attributes: { 'swarm.agent': a.agent, 'swarm.losses_kind': kind, 'swarm.losses_error': error } }).end(); } }) : undefined);
  let losses = makeLosses();
  const combat = read ? async () => { if (team) void losses?.scan(); const c = await read(); if (team) note(c, false); noteAttackSide(conn.memory, c); trips.note(c); if (team && conn.memory) void turretsShown(conn.memory, c).catch(() => undefined); return c; } : read;
  // During a fight (the tool or self-defence) nothing else reads the screen: say where this agent is and that it fights.
  const duringFight = read && team ? () => {
    if (Date.now() - fightReadAt < NOTE_POSITION_MS) return;
    fightReadAt = Date.now(); notedAt = -Infinity;
    void read().then((c) => note(c, true)).catch(() => undefined);
  } : undefined;
  const onLook = (c: Combat, acid: { x: number; y: number }[]) => noteFoes(conn.memory, c, acid); // for what is told of a death
  const defence = combat && conn.memory ? selfDefence({
    onLook, read: combat, hands: { get stopSignal() { return (hands as StopHands).stopSignal; }, releaseAll: () => (hands as StopHands).releaseAll?.() ?? Promise.resolve(), neutral: (ms) => (hands as StopHands).neutral?.(ms) ?? Promise.resolve({ ok: true, open: [] }) },
    fight: async (target, maxSeconds, signal) => {
      duringFight?.();
      const beat = duringFight && setInterval(duringFight, NOTE_POSITION_MS);
      try { return await coded(() => fight(powerHands(hands) as unknown as FightHands, { target, maxSeconds, signal, leash: LEASH_TILES, onLook })); }
      finally { clearInterval(beat); }
    },
    stepAway: (to) => coded(() => flightStep(hands)(to)),
    turrets: () => freshTurrets(conn.memory!), turretsSeen: (c) => turretsSeen(conn.memory!, c),
    seated: async () => (await readVehicle(powerHands(hands).bridge, powerHands(hands).name)) ?? false,
    driveAway: () => coded(() => driveOff(hands)), tankShoot: (_signal, over) => coded(() => tankShoots(hands, TANK_SHOOT_MS, over)), carBeside: () => ownCarBeside(hands), sight: () => enemiesInSight(powerHands(hands).bridge, powerHands(hands).name),
    loadGun: (item) => coded(async () => { const h = powerHands(hands) as unknown as FightHands; await h.closeMap(); await h.closeGui(); return h.loadGun?.(item); }),
    farLook: () => coded(() => farLook(powerHands(hands) as unknown as FightHands, combat)),
    screen: () => readScreen(powerHands(hands).bridge, powerHands(hands).name), owner: () => powerHands(hands).bridge, lasers: () => lasersKnown(conn.memory),
    rearm: (signal) => trip('magazines before a fight', async () => armed?.urgent(signal)),
    onFight: (at) => { tracer.startSpan('self_defence', { attributes: { 'swarm.agent': a.agent, ...Object.fromEntries(Object.entries(at).map(([k, v]) => [`swarm.fight_${k}`, v])) } }).end(); },
  }) : undefined;
  // An attack on the base (an alert, wherever it is): one line before the next step, and a long tool is ended once for it. In a team one
  // agent is called and the others only told (fight-tool.ts).
  const attack = combat && conn.memory ? attackWatch(combat, conn.memory, Date.now, team && { ...team, see: async (place) => (where.aboard ? undefined : coded(() => lookAtAttack(hands as unknown as AttackLookHands, place))) }) : undefined;
  // What the owner's side put first for this agent on the board: in every task's prompt, and one line in the middle of a task when it is new.
  const board = d.board, orders = board ? async () => (await board.orders(a.agent)).map((p) => `${p.id}: ${p.text}`) : undefined;
  let ordersTold: Set<string> | undefined;
  const newOrders = async (): Promise<string | undefined> => {
    const now = await orders?.().catch(() => undefined);
    if (!now) return undefined;
    const fresh = ordersTold ? now.filter((t) => !ordersTold!.has(t)) : []; // the first look: they stand in the goal text already
    ordersTold = new Set(now);
    return fresh.length ? `New first job from the owner's side, before your goal: ${fresh.map((t) => JSON.stringify(t)).join('; ')}. Finish the piece in your hands, then do it, and report it with board_done (its plan id).` : undefined;
  };
  // The attack notice asks the board, so the alarm does not wait for it: a slow answer is taken at a later poll.
  let waking: Promise<void> | undefined, wokenAt = -Infinity, wokenFar = false;
  const guard = defence && { ...defence, ...lineAlarm(async () => {
    if (await defence.alarm()) return true;
    waking ??= attack?.wake().then((w) => { if (w) { wokenAt = Date.now(); wokenFar = !!attack.far?.(); } }).catch(() => {}).finally(() => { waking = undefined; });
    if (waking) await Promise.race([waking, new Promise((r) => setTimeout(r, ALARM_WAIT_MS))]);
    const woke = Date.now() - wokenAt < NOTE_POSITION_MS;
    wokenAt = -Infinity;
    if (woke) return wokenFar ? 'far' as const : true;
    return false;
  }, () => mender) };
  const notice = chatNotice({ say: (t) => hands.chat(t), online: conn.online, isAgent: (n) => n === a.agent || (d.agentNames ?? []).includes(n) });
  const hands: GuardedHands = d.board && own ? guardHands(conn.hands, { board: d.board, agent: a.agent, own, mode, say: notice, agentNames: d.agentNames ?? [], ...(conn.tick ? { tick: conn.tick } : {}) }) : noBoardHands(conn.hands);
  if (conn.memory) (hands as PlacedHands).places = ownPlaces({ agent: a.agent, memory: conn.memory, ...(conn.tick ? { tick: conn.tick } : {}), ...(d.board && a.team ? { board: d.board } : {}), ...(own ? { own } : {}) });
  // a line of the owner or a new order waits: no coded walk starts, and one under way ends (ears and ordersTold are set before anything here can run)
  const newsWaits = async () => !!(await ears?.waiting()) || !!(ordersTold && (await orders?.())?.some((t) => !ordersTold!.has(t)));
  if (combat && conn.memory && conn.tick) {
    const memory = conn.memory, tick = conn.tick, look = combat;
    const arms = () => {
    stocks = new Stocks({ agent: a.agent, memory, tick, opened: () => hands.opened(), ...(d.board && a.team ? { board: d.board } : {}) });
    armed = armer({ stocks, hands: armHandsOf(powerHands(hands) as unknown as Player), combat: look, tick, agent: a.agent, memory, ...(d.board && a.team ? { board: d.board } : {}),
      look: (chest) => hands.looks.at(chest, { refresh: true }), stop: hands as StopHands,
      interrupt: newsWaits, failed: duty.failed('arms') });
    };
    arms(); moves.push(arms);
  }
  if (conn.memory && conn.tick) {
    const { memory, tick } = conn, player = powerHands(hands) as unknown as Player;
    armoured = armourDuty({ hands: gearHandsOf(player), take: armHandsOf(player), tick, trip, failed: duty.failed('armour'),
      chests: async () => (d.board && a.team ? teamChests(d.board, a.agent, memory, await tick()) : ownChests(memory)),
      look: (chest) => hands.looks.at(chest, { refresh: true }), safe: (from, to) => stocks?.safe(from, to) ?? true,
      ...(combat ? { enemies: async () => { const c = await combat(); stocks?.note(c); return c.enemies.some((e) => e.kind !== 'unit-spawner' && e.kind !== 'turret'); } } : {}) });
    // a gun, magazines and armour before anything else, after a death above all (rearm.ts)
    const team_ = d.board && a.team ? d.board : undefined;
    rearm = rearmDuty({ hands: gearHandsOf(player), take: armHandsOf(player), tick,
      chests: async () => (team_ ? allTeamChests(team_, a.agent, memory, await tick()) : ownChests(memory)),
      look: (chest) => hands.looks.at(chest, { refresh: true }), safe: (from, to) => stocks?.safe(from, to) ?? true, trouble: () => recentTrouble(),
      stash: (chest, item, n) => player.stashInto(chest, item, n) as Promise<{ ok: boolean; reason?: string; moved?: number }>,
      died: () => memory.recall<DeathFact>(DEATH_KIND, 'me', { tick: 0, wall: 0 })?.value.tick,
      quiet: async (at) => { if ((await orders?.())?.length) return false; const c = await combat?.(); return !c || !alertsNear(c, at ? [at] : []).length; },
      record: async (what, work, signal) => { let r: UpkeepReport | undefined; await trips.run(what, (s) => coded(async () => (r = await work(s))?.line), signal, true); return r; },
      ...(team_ ? { claim: (keys: string[], ms: number) => team_.claimFuel(a.agent, keys, ms), turrets: () => teamTurrets(memory), kept: () => keptChests(team_.dir) } : {}),
      ...(combat ? { danger: async () => { const c = await combat(); stocks?.note(c); return c.enemies.some((e) => e.kind !== 'unit-spawner' && e.kind !== 'turret' && e.distance <= DANGER_TILES); } } : {}) });
    armoured = withRearm(armoured, rearm);
    moves.push(() => rearm?.moved());
  }
  // Said before each model step: own magazines and where the stocks are; on a call to an attack, what was fetched for it first.
  const talk = armTalk({
    urgent: (signal, at) => trip('magazines for an attack', async () => armed?.urgent(signal, at)), place: () => attack?.place?.(),
    line: async () => { const c = stocks && await combat?.(); return c && c.health !== null ? stocks!.line(c.magazines + c.spare) : undefined; },
  });
  const armLines = async (called: string | undefined, news: (string | undefined)[], signal?: AbortSignal): Promise<string | undefined> =>
    (armed && !where.aboard ? talk(called, news, signal).catch(() => undefined) : undefined);
  // what is this agent's to work on: what it placed, minus what was refused before (skipped without trying)
  const mine = own ? (name: string, position: { x: number; y: number }) => own.owns(name, position) && !offLimits(hands, position) : undefined;
  const quietLook = (look: (f: Frame, busy: () => Promise<boolean>) => Promise<void>) => productionLook({ self: () => hands.self(), routine: () => routines > 0, trouble: () => recentTrouble(), ...(read ? { combat: read } : {}), look });
  const coldLook = quietLook(async (f) => { await hands.looks.production(f, { refresh: true }); });
  // The robots' store for an order that rests: the last look at it, else one with the map open, when hands and screen are free.
  const storeSeen = conn.memory && conn.tick ? storeEyes({ hands: hands as unknown as StoreHands, memory: conn.memory, tick: conn.tick, quiet: (look) => quietLook(look)(['10m']) }) : undefined;
  /** What of these lies in the robots' store and the plain chests of this planet; undefined: not to be read now. */
  const planetStock = async (items: string[]): Promise<Record<string, number> | undefined> => {
    const v = await storeSeen?.(), fluids = new Set(Object.values(loadGameData().recipes).flatMap((r) => r.ingredients.filter((i) => i.fluid).map((i) => i.name)));
    if (!v?.networks.length) return undefined;
    const tick = await conn.tick!(), plain = (await allTeamChests(d.board!, a.agent, conn.memory!, tick).catch(() => [])).filter((c) => PLAIN_CHEST.test(c.name) && tick - c.tick <= CHEST_TICKS);
    return Object.fromEntries(items.filter((i) => !fluids.has(i)).map((i) => [i, inStore(v, i) + plain.reduce((s, c) => s + (c.items[i] ?? 0), 0)]));
  };
  let science: ScienceDuty | undefined;
  let heldMakers: ((pack: string) => string | undefined) | undefined; // supply-duty.ts, made with the charter's duties below
  if (a.team && d.board && conn.memory && conn.tick) {
    const recipes = loadGameData().recipes;
    science = scienceDuty({ agent: a.agent, board: d.board, memory: conn.memory, tick: conn.tick, look: () => coldLook(['10m']),
      ingredients: (item) => (recipes[item]?.ingredients ?? []).map((i) => i.name), held: (pack) => heldMakers?.(pack),
      team: { record: (f) => d.board!.researchRecord(f), current: async () => (await researchGlance(powerHands(hands) as unknown as Player)).current, packs: (tech) => { const l = loadGameData().techs[tech]?.packs; return l?.length ? Object.fromEntries(l) : undefined; },
        stock: planetStock } });
  }
  const makeTeam = (c: Charter) => (a.team && d.board ? new Team({ board: d.board, agent: a.agent, mode, charter: c, ...(conn.memory ? { memory: conn.memory } : {}), ...(science ? { note: () => science!.line() } : {}) }) : undefined);
  let discard = false;
  // Resume (--resume, on for --stay): what this agent knew in this same game comes back from runtime/agents/NAME/memory.json, with its original ticks.
  let keeper: ResumeKeeper | undefined;
  let resumeNote: string | undefined;
  let seed: LatchState | undefined; // the goal progress of the run before, for runCharter
  const warnLine = d.warn ?? ((l: string) => console.error(l));
  // The game this run plays in: server|seed always, the board name as an extra part. Memory, latch, rulebook and ears state are kept per game.
  let gameId: string | undefined, reflection: Reflection | undefined;
  if (d.agentDir && conn.identity) { try { gameId = `${hideSeed(await conn.identity())}${d.board ? `|${path.basename(d.board.dir)}` : ''}`; } catch (e) { warnLine(`game identity unknown (${(e as Error).message.slice(0, 80)}): rulebook and ears state are not tied to a game`); } }
  if (a.resume && d.agentDir && conn.memory && conn.tick && conn.identity) {
    try {
      const id = gameId; if (!id) throw new Error('no game identity');
      const file = path.join(d.agentDir, RESUME_FILE);
      const got = readResume(file, id, await conn.tick(), conn.memory, warnLine);
      if (got) await warmSeen(conn.memory);
      if (got?.saved.latch) { seed = got.saved.latch; if (a.stay) stage = stageFrom(got.saved.latch, chain); } // a new game has no file: stage 1
      if (a.stay && a.team) stage = Math.max(stage, teamStage(d.agentDir, (d.agentNames ?? []).filter((n) => n !== a.agent), id, chain)); // the team is further: join it there
      if (a.stay) stage = Math.max(stage, stageOfBase(chain, conn.memory, await conn.tick())); // the base has grown past the stage that was saved
      charter = chain[stage] ?? charter;
      if (got) resumeNote = resumeLine(got, charter);
      keeper = new ResumeKeeper({ file, identity: id, memory: conn.memory, tick: conn.tick, warn: warnLine, ...(d.saveEveryMs ? { everyMs: d.saveEveryMs } : {}), ...(got?.saved.doing ? { doing: got.saved.doing } : {}), ...(got?.saved.latch ? { latch: got.saved.latch } : {}) });
      keeper.start();
      // At once on a signal too: the wind-down may be cut by the exit timer before it reaches stop().
      d.signal?.addEventListener('abort', () => { void keeper?.flush(true); }, { once: true });
    } catch (e) { warnLine(`resume: off (${(e as Error).message.slice(0, 80)})`); }
  } else if (a.resume) warnLine('resume: off (the connection cannot tell the game, or no agent directory)');
  // A human's client (an owner's stand-in has a directory under runtime/clients too) is never another agent: its lines must be heard.
  if (stage > 0) { loaded = booksOf(charter); base = composeSystem(OPERATOR_PROMPT, loaded, available()); } // resumed in a later stage: its playbooks
  const ownerNames = [...new Set([...(a.owners ?? []), ...(charter?.owners ?? [])])];
  const teamNames = teamOf(d.agentNames ?? [], ownerNames);
  // Another game: a clean rulebook (the standing rule stays), the old file moved aside; rules by non-owners are dropped with a span.
  if (book && gameId) {
    const r = book.adopt(gameId, { owners: ownerNames, span: (n, at) => { tracer.startSpan(n, { attributes: { 'swarm.agent': a.agent, ...at } }).end(); } });
    if (r.fresh) warnLine(`rulebook: from another game, starting clean${r.movedTo ? ` (old file kept as ${path.basename(r.movedTo)})` : ''}`);
    if (r.fresh && conn.tick) await book.rewindFresh(conn.chatTick ?? conn.tick); // the game may have run: old lines are not new
  }
  const ears = book && conn.heard
    ? new Ears({ ...(d.agentDir ? { handledTicks: readEarsState(path.join(d.agentDir, EARS_FILE), gameId), onHandled: (t: number[]) => { try { writeEarsState(path.join(d.agentDir!, EARS_FILE), t, gameId); } catch { /* best effort */ } } } : {}), heard: conn.heard, say: (t) => hands.chat(t), book, me: a.agent, agentNames: teamNames, ...(d.board && a.team ? { words: new OwnerWords({ board: d.board, me: a.agent, team: teamNames }) } : {}), ...(d.strongReflexes ? { strong: d.strongReflexes } : {}), ...(conn.tick ? { now: conn.chatTick ?? conn.tick } : {}), owners: ownerNames, isAgent: (n) => teamNames.includes(n), ...(d.board ? { asked: async () => d.board!.lastRequest(a.agent) } : {}), ask: { provider: a.shadowJev ? withJevShadow(d.reflexProvider!, { enabled: true, env: d.shadowEnv ?? process.env, log: shadowLog(path.join(d.agentDir!, 'shadow.jsonl')), tracer, price: (m, n) => costUsd(m, { input: n, output: 0, cacheRead: 0, cacheWrite: 0 }) }) : d.reflexProvider!, budget, tracer, onLowConfidence: lowConfidenceLog(path.join(d.agentDir!, 'low-confidence.jsonl')) } })
    : undefined;
  // What biters broke of a line that others depend on: the agent called for it goes at once, also in the middle of an order (losses-line.ts).
  if (conn.losses && conn.memory && board && a.stay) mender = lineMender({ board, agent: a.agent, hands, fresh: async () => { await losses?.fresh(); }, say: (t) => hands.chat(t), barred: (to, seen) => trips.barred(to, false, seen),
    stop: async () => ((await defence?.alarm()) ? 'alarm' : (await orders?.().catch(() => undefined))?.some((t) => urgentOrder(t) && !!ordersTold && !ordersTold.has(t)) ? 'takeover' : undefined),
    defend: async () => { await defence?.defend(); },
    done: (r) => { tracer.startSpan('line_mended', { attributes: { 'swarm.agent': a.agent, 'swarm.line_what': r.what, 'swarm.line_ok': r.ok, 'swarm.line_seconds': r.seconds, 'swarm.line_result': r.result.slice(0, 600) } }).end(); } });
  // Where a line is cut and what stands still for it (line-cuts.ts): looked at before the call goes out, never by whom it already calls.
  const cuts = mender && board && conn.memory ? cutLook({ agent: a.agent, board, memory: conn.memory, hands: cutHandsOf(powerHands(hands) as unknown as Parameters<typeof cutHandsOf>[0]),
    failed: (error) => { tracer.startSpan('line_cuts_failed', { attributes: { 'swarm.agent': a.agent, 'swarm.cuts_error': error } }).end(); } }) : undefined;
  if (cuts) moves.push(cuts.moved);
  const mendLine = async (signal?: AbortSignal): Promise<string | undefined> => mender && (await trips.run('line mender', (s) => coded(async () => {
    if (!where.aboard && !mender!.called() && !mender!.busy()) await cuts?.step();
    return mender!.step(s);
  }), signal)).value;
  const halt = () => conn.halt?.();
  d.signal?.addEventListener('abort', halt, { once: true }); // at once on the signal, so the abandoned tool stops as early as possible
  // The alerts last 30 s: read them beside whatever the agent does (tools, waits, walks, fights). Reads only, ends with the run.
  let unwatch = losses?.watch(d.lossEveryMs);
  // the call for a broken line there is given back with all else it held (leavePage)
  moves.push(() => { unwatch?.(); void mender?.drop(); losses = makeLosses(); unwatch = losses?.watch(d.lossEveryMs); });
  try {
    if (d.board) d.board.onEvent = traceBoard(tracer, a.agent);
    // Research never stands still (research-duty.ts): one line of state for every task, and the job of filling the queue.
    let labsSeen = false;
    // A pack lying in a lab or stocked in chests counts for start_research and the research job, whoever of the team looked, on any surface.
    const { memory, tick: gameTick } = conn;
    if (hands.looks && memory && gameTick) (hands.looks as Pick<Looks, 'labPacks'>).labPacks = async () => heldPacks({ agent: a.agent, memory, tick: await gameTick(), ...(d.board && a.team ? { team: d.board } : {}) });
    if (hands.looks && memory && gameTick) (hands.looks as Pick<Looks, 'labSupply'>).labSupply = async (packs) => labSupply({ packs, hands, agent: a.agent, memory, tick: await gameTick(), away: where.place.surface !== HOME, ...(d.board && a.team ? { team: d.board } : {}) });
    // No screen is opened while the agent is called to an attack or an urgent order (a line, a new first job) waits.
    let refused: string | undefined; // why the last of these said no, for the trace
    const free = (mapShut = false) => screenFree({ mapShut, why: (w) => { refused = w; }, self: () => hands.self(), trouble: () => recentTrouble(), ...(read ? { combat: read } : {}),
      urgent: async () => !!(await ears?.urgent()) || !!(ordersTold && (await orders?.())?.some((t) => !ordersTold!.has(t))) });
    const near = read ? closeAlarm(read) : undefined;
    const labCount = async () => (conn.memory && conn.tick ? machineFacts(conn.memory, await conn.tick()).filter((h) => h.type === 'lab').length : 0)
      || (d.board && a.team ? await d.board.researchRecord((r) => Object.keys(r.labs ?? {}).length) : 0) || undefined;
    /** What humans want first: read from their open orders and plans each time, so that a closed one ends its wish. */
    const wishes = async (known: string[], researched?: string[]) => {
      const open: Order[] = (d.board?.read() ?? []).filter((p) => p.by.startsWith(HUMAN_PREFIX) && p.closedAt === undefined);
      return wished(open, d.board && a.team ? await d.board.researchRecord((r) => r.wish) : undefined, known, researched);
    };
    let techs: ReturnType<typeof loadGameData>['techs'] | undefined;
    const endless = (name: string) => { const t = (techs ??= loadGameData().techs)[name]; return !!t && t.count === null && !t.trigger; }; // units by a formula: levels without end
    const research = conn.tick ? researchDuty({
      glance: async () => (await researchGlance(powerHands(hands) as unknown as Player)).current, // the queue is not on screen: not used
      ...(d.board ? { goal: () => d.board!.researchGoal(), unknownGoal: async (name: string) => { if (await d.board!.tellUnknownGoal(name)) await hands.chat(`I do not know a technology called ${name}.`); } } : {}),
      view: async (goal?: string) => {
        if (!(await free())) return undefined;
        const v = await coded(() => hands.looks.technologies({ refresh: true, ...(goal ? { goal } : {}) }));
        return v.ok ? v.value : undefined;
      },
      packs: async () => {
        if (!(await free())) return undefined;
        const v = await coded(() => hands.looks.availablePacks()); // the rule start_research goes by
        return v.ok ? [...v.packs] : undefined;
      },
      ...(d.board && a.team ? { known: async () => (await d.board!.packHold(Infinity))?.packs } : {}),
      labs: labCount,
      wishes,
      endless,
      start: async (name, behind, keep) => { // between two steps, by the way start_research goes; an enemy close by ends it
        if (!hands.looks || !(await free())) return undefined;
        const close = near?.();
        try {
          const c = await stoppable(() => coded(() => hands.looks.startResearch([name], { first: true, judged: true, keep, ...(behind ? { behind } : {}) })), { hands: hands as StopHands, limitMs: 90_000,
            ...(d.signal ? { signals: [d.signal] } : {}), ...(close ? { watch: async () => ((await close()) ? 'alarm' as const : undefined) } : {}) });
          if (c.why) return undefined;
          if (!c.value) throw c.error;
          return { queue: [], ...c.value };
        } finally { for (const k of ['research', 'technologies']) hands.looks.changed(k); }
      },
      put: (e) => { tracer.startSpan('research_put_first', { attributes: { 'swarm.agent': a.agent, 'swarm.research': e.name, 'swarm.research_instead': e.instead, 'swarm.research_ok': e.ok, 'swarm.research_why': e.reason.slice(0, 300) } }).end(); },
      dark: async () => {
        if (!conn.memory) return false;
        const tick = await conn.tick!(), labs = conn.memory.keys('at').flatMap((k) => { const f = conn.memory!.recall<Hovered>('at', k, { tick, wall: 0 }); return f?.value.type === 'lab' && f.ageTicks <= DARK_TICKS ? [f.value.status] : []; });
        return labs.length > 0 && labs.filter((s) => s === 'no_power' || s === 'low_power').length * 2 > labs.length;
      },
      maker: async (pack) => {
        const seen = conn.memory ? machineFacts(conn.memory, await conn.tick!()).filter((h) => h.recipe === pack) : [];
        const m = seen[0], known = !m && d.board ? new Details(d.board.dir, undefined, undefined, where.place.surface).making(pack)[0] : undefined;
        const at = (x: number, y: number) => `${Math.round(x)}, ${Math.round(y)}`;
        return m ? `${m.name} at ${at(m.position.x, m.position.y)} makes it${m.status ? ` (${m.status.replace(/_/g, ' ')})` : ''}` : known && `${known.name} at ${at(known.x, known.y)} makes it`;
      },
      rates: async () => {
        if (!(await free())) return undefined;
        const v = await coded(() => hands.looks.production('10m', { refresh: true }));
        return v.ok ? Object.fromEntries(v.value.rows.filter((r) => r.item.endsWith('-science-pack')).map((r) => [r.item, r.produced])) : undefined;
      },
      stock: async () => {
        if (!conn.memory) return {};
        const seen = await teamPacks({ agent: a.agent, memory: conn.memory, tick: await conn.tick!(), ...(d.board && a.team ? { team: d.board } : {}) });
        labsSeen = seen.labsSeen;
        return seen.packs;
      },
      labsSeen: async () => labsSeen,
      missed: (why) => { tracer.startSpan('research_arrived_missed', { attributes: { 'swarm.agent': a.agent, 'swarm.research_why': why, ...(refused ? { 'swarm.research_refused': refused } : {}) } }).end(); },
      arrived: async (packs: string[]) => {
        refused = undefined;
        if (where.place.surface !== HOME || !(await free(true))) return undefined; // the agent's own map view stays open
        const v = await coded(() => lookAtStore(hands));
        return v ? Object.fromEntries(packs.map((p) => [p, v.networks.reduce((n, net) => n + net.items.reduce((m, i) => m + (i.name === p ? i.count : 0), 0), 0)])) : null; // null: the map was opened, nothing read
      },
      ...(d.board && a.team ? { store: async () => storedPacks(d.board!.dir, gameId ?? '', HOME) } : {}),
      ...(d.board && a.team ? { board: d.board, record: <T>(f: (r: Switch) => T) => d.board!.researchRecord(f) } : {}),
      ...(d.board && a.team ? { stuck: async (s: Stuck | undefined) => {
        const due = await d.board!.holdPack(a.agent, s, SAY_AGAIN_MS);
        if (due) await d.board!.message(a.agent, 'all', s!.line);
        return due;
      } } : {}),
      ...(d.board && a.team ? { claim: async (ms: number) => d.board!.claimResearch(a.agent, ms) } : {}),
      goals: async () => [...(charter ? [charter.text] : []), ...((await orders?.().catch(() => undefined)) ?? [])],
      trouble: () => recentTrouble(),
    }) : undefined;
    // wait_until's filler (agent/src/filler.ts): the driver tells it what the open goals are. It works on every machine this agent has looked at, whoever built it.
    // The research job opens screens and the map: before a step it runs when the research changed, else every RESEARCH_MS (a minute while no research is current).
    const researchDue = research && whenDue({ everyMs: (now) => (now ? RESEARCH_MS : IDLE_RESEARCH_MS), key: () => research.current(), run: () => research.job() });
    const focus: { f?: () => Promise<Focus | undefined>; jobs?: (forFlight?: boolean) => Promise<Job[]> } = {};
    const waiter = charter && conn.memory && conn.tick ? makeWaiter({ memory: conn.memory, hands: fillerHandsOf(hands), tick: conn.tick, tracer, focus: () => focus.f?.(), jobs: (forFlight) => focus.jobs?.(forFlight) ?? [], blocked: (p: { x: number; y: number }) => offLimits(hands, p, 10), ...(d.signal ? { signal: d.signal } : {}) }) : undefined;
    const toolset = () => defaultTools({ clearingBook: () => (fighter?.held() ? 'combat' : 'defence'), rateGoals: () => charter ? rateChecks(charter) : [], longestWait: () => (fighter?.preparing() ? LONGEST_WAIT_S : undefined), ...(waiter ? { waiter } : {}), ...(ears ? { interrupted: () => ears.waiting(), answered: () => ears.answered(), assaultInterrupted: endsAssault(ears, () => !!fighter?.held()) } : {}) });
    let toolNames: Set<string> | undefined;
    hasTool = (t) => (toolNames ??= new Set(toolset().specs().map((s) => s.name))).has(t);
    let toolText: string | undefined; // for "until a tool for it exists" (tech-use.ts)
    if (d.board) d.board.toolFor = (item) => new RegExp(`\\b${item.split('-').join('[- ]')}(?![\\w-])`, 'i').test(toolText ??= toolset().specs().map((s) => `${s.name.replaceAll('_', '-')} ${s.description}`).join('\n'));
    const doing = currentOrder(async () => (await d.board?.orders(a.agent)) ?? []);
    const ghostBook = () => { if (d.board && a.team && conn.memory) useUnbuildable(conn.memory, unbuildable(d.board.dir, undefined, where.place.surface), doing.orders); }; // drawn ghosts the team gave up
    ghostBook(); moves.push(ghostBook);
    if (d.board && a.team && conn.memory) useNests(conn.memory, d.board, a.agent); // ghosts at a nest are left alone (losses-nests.ts)
    const body = conn.memory && (powerHands(hands).bridge as object | undefined);
    if (body) useWalkNests(body, conn.memory!); // and every walk keeps clear of the nests (walk-nests.ts)
    // start_research keeps the owner's order in front and says which packs are lacking.
    const orderedResearch = (reg: ReturnType<typeof toolset>) => (d.board && a.team && conn.memory && conn.tick ? withResearchWish(reg, {
      agent: a.agent, queueMax: QUEUE_MAX, wishes, labs: labCount, endless, orders: () => d.board!.orders(a.agent),
      note: (first, w) => d.board!.researchRecord((r) => { if (w) r.wish = w; if (first) r.first = first; }),
      view: () => conn.memory!.recall<ResearchView>('technologies', 'me', { tick: 0, wall: 0 })?.value,
      store: async () => storedPacks(d.board!.dir, gameId ?? '', HOME),
      supply: async () => {
        const tick = await conn.tick!(), rows = conn.memory!.recall<ProductionView>('production_10m', 'me', { tick, wall: 0 })?.value.rows ?? [];
        return { made: Object.fromEntries(rows.map((r) => [r.item, r.produced])), stock: (await teamPacks({ agent: a.agent, memory: conn.memory!, tick, team: d.board! })).packs };
      },
    }) : reg);
    // a block or a failed order for want of what the robots' store holds is not taken the first time
    const inStoreCheck = storeCheck({ ...(d.board ? { dir: d.board.dir } : {}), game: () => gameId ?? '', recipes: () => loadGameData().recipes });
    const wired = d.board ? withBoard(withResearchHold(orderedResearch(toolset()), d.board), d.board, a.agent, conn.tick, own, inStoreCheck.check) : undefined;
    if (d.board && a.team && a.stay && conn.memory && conn.tick) {
      const team_ = d.board, memory = conn.memory, tickNow = conn.tick;
      let baseAt: { x: number; y: number } | undefined;
      fighter = new CombatLoop({
        agent: a.agent, role: () => team_.combat(), note: (patch) => team_.noteCombat(a.agent, patch), now: () => team_.time(),
        alone: async () => !team_.combatAside(a.agent), // only a playing teammate on the same planet takes the duties
        bag: () => kitNow(hands, memory),
        lasers: () => hasLasers(memory),
        artillery: () => hasArtillery(memory),
        look: async (border) => {
          // For the border the middle of the base as the board and the memory know it, also after a restart far out; where the agent stands only when neither knows any of it.
          const base = async () => team_.losses(a.agent, (book) => baseMiddle(book, [...knownStanding(memory)]), { read: true }).catch(() => undefined);
          const read = await coded(async () => lookTargets(hands, (border ? border.at ?? await base() : undefined) ?? baseAt ?? (await hands.self()).position, !!border));
          if (read && !border) baseAt = assess(read, read.from).base;
          return read;
        },
        tank: async (input, ordered) => {
          const tool = (wired ? wired.tools : toolset()).get('tank_nest')!;
          const span = tracer.startSpan('tool tank_nest', { attributes: { 'swarm.agent': a.agent, 'swarm.combat_dry_run': input.dry_run } });
          try {
            const call = await callTool(tool, hands, input, { limitMs: (tool.deadlineSeconds?.(input) ?? 60) * 1000, ...(d.signal ? { signals: [d.signal] } : {}), ...(ordered ? { ordered } : {}) });
            span.setAttributes({ 'swarm.tool_ok': call.result.ok, 'swarm.tool_reason': String(call.result.reason ?? call.result.advice ?? '').slice(0, 300) });
            return call.result;
          } finally { span.end(); }
        },
        walk: async (to, ordered) => {
          const span = tracer.startSpan('tool walk_to', { attributes: { 'swarm.agent': a.agent, 'swarm.combat_walk': 'own tank' } }), tool = (wired ? wired.tools : toolset()).get('walk_to')!;
          try {
            const input = { x: to.x, y: to.y, tolerance: 4 }, { result } = await callTool(tool, hands, input, { limitMs: (tool.deadlineSeconds?.(input) ?? 120) * 1000, ...(d.signal ? { signals: [d.signal] } : {}), ...(ordered ? { ordered } : {}), ...(guard ? { defence: guard } : {}) });
            span.setAttributes({ 'swarm.tool_ok': result.ok, 'swarm.tool_reason': String(result.reason ?? '').slice(0, 300) });
            return result;
          } finally { span.end(); }
        },
        chests: async (items) => {
          const tick = await tickNow(), shared = await allTeamChests(team_, a.agent, memory, tick).catch(() => []), me = await hands.self(), machines = new Details(team_.dir, undefined, undefined, where.place.surface);
          const bodies = await bodyPlaces(hands, memory, me, items, { board: team_, agent: a.agent }).catch(() => '');
          return kitPlaces({ lacking: items, bag: me.inventory, recipes: loadGameData().recipes, chests: mergeChests(shared, ownChests(memory, true), tick, Infinity), ...(bodies ? { bodies } : {}), memory, from: me.position, tick, making: (r) => machines.making(r) });
        },
        ...(ears ? { halted: () => ears.halted() } : {}),
        say: (t) => hands.chat(t), event: (kind, fields) => team_.noted(a.agent, kind, fields),
      });
      await fighter.start(); // before any turn
    }
    const refusals = new Refusals(); // across the tasks of this run
    const one = async (goal: string, t: Tracer, hooks?: TaskHooks): Promise<Outcome> => {
      const first = resumeNote; resumeNote = undefined; // the first prompt after a resume says so, once
      keeper?.setDoing({ goal: goal.split('\n')[0], finished: false });
      const out = await task(first ? `${first}\n\n${goal}` : goal, t, hooks);
      if (out.kind === 'done') keeper?.setDoing({ goal: goal.split('\n')[0], finished: true, note: out.text });
      return out;
    };
    // What the agent works on, in plain words, for the chat answer: the title line of the goal text (never a charter or unit id).
    let title: string | undefined;
    let paceLevel = 0; // of the last task, so a change is noted once
    let jamLine: (() => Promise<string | undefined>) | undefined; // beltOffer, made with a charter's duties below
    let drillLine: (() => Promise<string | undefined>) | undefined; // the same for drills on mined-out ground, on every planet
    let supplyLook: (() => Promise<void>) | undefined; // the team's look at its stores
    let glebaLook: (() => Promise<string | undefined>) | undefined; // Gleba: jammed feed chests and a lost seed egg (gleba-watch.ts)
    let supplyTools: ((reg: ToolRegistry) => ToolRegistry) | undefined; // look_production with the planet's stores (supply-duty.ts)
    let supplyFuel: (() => string | undefined) | undefined; // reactor fuel short on this planet: the top of every turn
    const taskOpts = (goal: string, t: Tracer, hooks?: TaskHooks): RunTaskOptions => ({
      agent: a.agent, goal, preface: prefaceNow(), system: systemNow(), playbooks: inPrompt().map(playbookId).sort(), playbookChars: inSystem().reduce((n, p) => n + p.body.length, 0), messageBookChars: hereBooks.reduce((n, p) => n + p.body.length, 0), model,
      tools: (supplyTools ?? ((t) => t))(askedBeforeFinish(((cut) => inStoreCheck.finish(namesStore(cut, a.maxSteps, d.board && a.team ? { board: d.board, agent: a.agent } : undefined), cut, a.maxSteps, goal.split('\n')[0]!))(namesCuts(namesChests(((t) => (where.aboard ? t : robotsBring(armoured?.tools(t) ?? t)))(((t) => mender?.tools(t) ?? t)(wired ? wired.tools : toolset())), d.board && a.team ? { board: d.board, agent: a.agent } : undefined), d.board && a.team ? { board: d.board, agent: a.agent } : undefined)), hooks?.finish && ((claim) => hooks.finish!(claim, a.maxSteps))).replace(openPlaybookTool(bookSource))), hands, budget, tracer: t, maxSteps: a.maxSteps, timeoutMs: TASK_TIMEOUT_MS, uncounted: () => duty.heldFor(), ...(guard ? { defence: guard } : {}), ...(near ? { near } : {}), ...(duringFight ? { duringFight } : {}),
      refusals,
      ...(hooks ? { afterTool: hooks.afterTool } : {}), ...(hooks?.ordered ? { ordered: hooks.ordered } : {}),
      ...(ears ? { followUp: { owed: () => ears.owedText(title), clear: async () => { await hands.clearCursor().catch(() => {}); await hands.closeGui().catch(() => {}); }, settle: (said: boolean) => ears.settle(said, title), chatFailed: () => ears.chatFailed() } } : {}),
      ...(ears ? { afterModel: async (ok: boolean, tools?: string[]) => { if (ok) ears.handled(!!tools?.includes('chat')); else await ears.failed(); } } : {}),
      ...(ears || wired || attack || armed || research || hooks?.beforeStep ? { beforeStep: async (signal, span) => {
        // one span for each part that takes time, so that the gap between a tool and the next model call is attributed
        const part = <T>(name: string, fn: () => T | Promise<T>) => timed(t, `hook before_step ${name}`, { parent: span, attributes: { 'swarm.agent': a.agent }, minMs: 1 }, fn);
        const cleared = await part('clear_strikes', () => clearStrikes?.()); // before the walks of the line mender and of arming, and before the order is told
        const call = await part('attack', () => attack?.line()), fresh = await part('orders', newOrders), order = hooks?.ordered ? undefined : fresh;
        const board = await part('board', () => wired?.beforeStep()), heard = await part('ears', () => ears?.poll());
        if (call) await mender?.drop(); // an attack goes first (as does an urgent order, which the board knows): the next nearest mends the line
        const mended = await part('line_mender', () => mendLine(signal));
        return [where.news(), cleared, call, await part('science_notice', () => science?.notice()), mended, losses?.told(), await part('arm_lines', () => armLines(call, [order, heard], signal)), order, board, heard, call || fresh || heard || !where.home || await fighter?.drops() ? undefined : await part('research_job', () => researchDue?.()), call || !where.home || await fighter?.drops() ? undefined : await part('jam', () => jamLine?.().catch(() => undefined)), call || where.aboard ? undefined : await part('supply_watch', () => supplyLook?.()), call || where.aboard ? undefined : await part('gleba_watch', () => glebaLook?.()), call || where.aboard || await fighter?.drops() ? undefined : await part('drill', () => drillLine?.().catch(() => undefined)), await part('upkeep', () => hooks?.beforeStep?.(signal))].filter(Boolean).join('\n') || undefined; // orders and chat before a walk
      } } : {}),
    });
    // A question that names this agent (or asks all of us directly) is owed a chat answer: when the model's call had it and used no chat tool, one
    // follow-up step follows the task, with only the chat tool; when that yields nothing too, the agent types a coded line (Ears.settle, span chat_fallback).
    const task = async (goal: string, t: Tracer, hooks?: TaskHooks): Promise<Outcome> => {
      wired?.newTask();
      if (d.model instanceof TwoModels) { // d.model: the run's own model is wrapped for telemetry
        const theirs = await d.board?.orderPosters(a.agent).catch(() => undefined);
        d.model.begin(goal, new Set(theirs?.filter((p) => ownerNames.includes(p.by)).map((p) => p.id)));
        const { level, reason } = d.model.pace;
        if (level !== paceLevel) { paceLevel = level; t.startSpan('pace', { attributes: { 'swarm.agent': a.agent, 'swarm.pace_level': level, 'swarm.pace_reason': reason } }).end(); }
      }
      title = goal.match(/^Your goal (?:now|after that): (.+)$/m)?.[1]?.trim().slice(0, 80) ?? title;
      // Safety net: owed lines the in-task follow-up (loop.ts) did not settle (the task ended on a text reply, a timeout, an error) are settled here, also when runTask throws.
      // Where the body is, with the planet, in every task (stand-on.ts). Aboard a platform there is no ground position to give.
      // From the self read alone: a failed read names no planet (where.place starts at Nauvis).
      const me = where.aboard ? undefined : await hands.self().catch(() => undefined);
      const stand = me?.body_surface ? `You stand ${placeOf(me.body_surface, me.position, me.body_platform)}.` : undefined;
      byPlanet = byPlanetOn(d.board?.dir);
      const surface = where.aboard ? where.place.surface : me?.body_surface ?? where.place.surface;
      hereBooks = byPlanet ? planetBooks(surface, loaded, available(), dir) : [];
      const state = [stand, where.home ? await research?.line() : where.away()!.text, goal.startsWith('Combat role') ? undefined : fighter?.besides(), where.aboard ? undefined : planetBookLine(where.place.surface, bookSource)].filter(Boolean).join('\n');
      try { return await runTask(taskOpts([supplyFuel?.(), goal, state].filter(Boolean).join('\n'), t, hooks)); }
      finally {
        const owed = ears?.owedText(title);
        if (ears && owed) {
          let spoke = false;
          try {
            await runTask({ ...taskOpts(owed, t), followUp: undefined, only: ['chat'], maxSteps: 2, beforeStep: async () => undefined, afterTool: undefined, afterModel: (ok, tools) => { if (ok && tools?.includes('chat')) spoke = true; } });
          } catch { /* no follow-up: the coded line below */ }
          await ears.settle(spoke, title).catch(() => {});
        }
      }
    };
    const firstCallFailed = (detail: string, steps: number) => {
      const auth = /^(auth|client):/.test(detail);
      if ((!auth && !/^bad_request:/.test(detail)) || steps > 1) return;
      discard = true;
      fs.rmSync(file, { force: true });
      try { fs.rmdirSync(path.dirname(file)); } catch { /* not empty or gone */ }
      const one = detail.replace(/\s+/g, ' ').slice(0, 300);
      throw new Error(auth
        ? `no usable credentials (${one.slice(0, 160)}): ${d.signInHint ?? 'set ANTHROPIC_API_KEY or run `ant auth login`'}`
        : `the API rejected the first request, so nothing was run (${one}): this is a bug in the request, not in the task`);
    };
    if (charter) {
      if (!conn.memory || !conn.tick) throw new Error('this connection cannot run a charter: it has no memory or tick');
      // The planner has its own hourly cap and spend file: the operator's cap does not pay for plans.
      const planner = planModel ? new Planner({ model: planModel, budget: new Budget({ capUsdPerHour: PLANNER_CAP_USD_PER_HOUR, file: path.join(path.dirname(d.spendFile), 'planner-spend.json') }), memory: conn.memory, charter, tracer, agentBudget: budget, rateReadable: rateReadable(toolset()),
        rules: book ? () => book.active().map((r) => r.rule) : undefined, playbooks: listPlaybooks(dir, () => {}).map((p) => ({ name: p.name, description: p.description })) }) : undefined;
      const memory = conn.memory, tick = conn.tick, team_ = d.board && a.team ? d.board : undefined;
      const duties = (): Upkeep => {
      const fuel = makeUpkeep({ memory, tick, hands: upkeepHandsOf(hands), burn: burnOf(loadGameData()), failed: duty.failed('power look'), trips, ...(d.board && a.team ? { boilerTeam: boardBoilerTeam(d.board, a.agent, tick), roundTeam: boardRoundTeam(d.board, a.agent) } : {}) });
      const turns: Duty[] = [
        { name: 'gear', run: gearDuty({ hands: gearHandsOf(powerHands(hands) as unknown as Player), tick, failed: duty.failed('gear') }) },
        { name: 'repair', run: repairDuty({ hands: repairHandsOf(powerHands(hands) as unknown as Player), tick, failed: duty.failed('repair'),
          ...(team_ ? { claim: async (x) => (await team_.claimFuel(a.agent, [repairKey(x)], CLAIM_MS)).length > 0 } : {}) }) },
      ];
      const nests = team_ && new TeamNests(team_.dir, team_.surface);
      /** A duty the holder of the combat role leaves to the others. */
      const others = <A extends unknown[], R>(run: (...x: A) => Promise<R>) => async (...x: A): Promise<R | undefined> => ((await fighter?.drops()) ? undefined : run(...x));
      if (where.home) turns.push({ name: 'belts', run: others(beltDuty({ agent: a.agent, failed: duty.failed('belts'), hands: beltHandsOf(powerHands(hands) as unknown as Parameters<typeof beltHandsOf>[0]), tick, ...(team_ ? { board: team_ } : {}) })) });
      turns.push({ name: 'unclaimed items', run: others(unclaimedDuty({ agent: a.agent, failed: duty.failed('unclaimed items'), hands: unclaimedHandsOf(powerHands(hands) as unknown as Parameters<typeof unclaimedHandsOf>[0]), waits: (to) => trips.waits(to), interrupt: newsWaits,
        chests: async () => (team_ ? allTeamChests(team_, a.agent, memory, await tick()) : ownChests(memory, true)), ...(team_ ? { board: team_ } : {}), ...(nests ? { nests: () => nests.list() } : {}) })) });
      // robots keep the bag: everywhere, as Vulcanus has a network of its own; what they never have is told on the home board only
      turns.push({ name: 'bag requests', run: bagDuty({ hands: powerHands(hands) as unknown as BagHands & Player, memory, tick, failed: duty.failed('bag requests'), changed: () => hands.looks.changed('inventory'),
        ...(team_ && where.home ? { lacks: (items) => team_.mallLacks(a.agent, items) } : {}) }) });
      return dutyChain({ book: duty, trip: (kind, work, signal) => trips.run(kind, work, signal), first: { name: 'armour', run: (signal) => armoured!.step(signal), pressing: () => armoured!.going?.() ?? false }, fuel, ...(armed ? { arms: { name: 'arms', run: (signal) => armed!.duty(signal) } } : {}), turns, stop: hands as StopHands,
        ordered: async () => !!(await d.board?.orders(a.agent))?.length,
        noFuel: async () => !!(await fighter?.drops()),
        ...(combat ? { seated: async () => (await readVehicle(powerHands(hands).bridge, powerHands(hands).name)) !== null } : {}) });
      };
      let unjammed = duties();
      moves.push(() => { unjammed = duties(); });
      // a reported jam is a job for the model (belt-duty.ts); the hands only look
      const jamLook = team_ ? { agent: a.agent, board: team_, tick: conn.tick, hands: beltHandsOf(powerHands(hands) as unknown as Parameters<typeof beltHandsOf>[0]) } : undefined;
      const jam = jamLook ? beltJob(jamLook) : undefined;
      const dry = team_ ? drillDuty({ agent: a.agent, board: team_, tick: conn.tick, hands: drillHandsOf(powerHands(hands) as unknown as Parameters<typeof drillHandsOf>[0], conn.memory), taken: (at) => fallWorker(team_, at, Date.now()) }) : undefined;
      // a raw good that falls in the production window, for the fields nobody sees; the window is opened as coldLook does
      const fallError = duty.failed('ore falls'), fallTold = (e: unknown) => { fallError(e); return undefined; };
      const flows = async (graph: GraphOf): Promise<Flows | undefined> => {
        let got: Flows | undefined;
        await quietLook(async () => { const v = await hands.looks.production('1h', { graph }); if (v.ok) got = v.value.graph; else fallError(new Error(v.reason)); })(['1h']);
        return got;
      };
      const researchPacks = () => { const now = conn.memory?.recall<{ name: string } | null>('research', 'me', { tick: 0, wall: 0 })?.value?.name; return (now && loadGameData().techs[now]?.packs.map(([pack]) => pack)) || []; };
      const falls = team_ ? fallDuty({ agent: a.agent, board: team_, tick: conn.tick, hands: fallHandsOf(powerHands(hands) as unknown as Parameters<typeof fallHandsOf>[0], flows, conn.memory, researchPacks,
        storeSeen && (async (item, at) => { const v = await storeSeen(); return v && storeAt(v, item, [(await hands.self()).position, at]); })), failed: fallError }) : undefined;
      // a material whose store runs out is told to the team early (supply-duty.ts); look_production shows the same table
      const supplyError = duty.failed('material stores'), supplyTold = (e: unknown) => { supplyError(e); };
      const supply = team_ && conn.memory ? supplyDuty({ agent: a.agent, board: team_, dir: team_.dir, game: gameId ?? '', surface: () => conn.memory!.surface, tick: conn.tick!, store: planetStock,
        stops: (item, made) => stopsOf(loadGameData().recipes, item, made),
        short: async () => science?.short().catch(() => undefined),
        // the look at the makers of a short item opens the map, so only when hands and screen are free, as the window is
        held: async (item, late) => {
          let got: Held | undefined;
          await quietLook(async (_f, busy) => { got = await lookAtHeld(powerHands(hands) as unknown as FieldHands, item, { stop: async () => late() || busy() }); })(['10m']).catch(supplyError);
          return got;
        },
        rows: async () => {
          let got: { item: string; made: number; used: number }[] | undefined;
          await quietLook(async () => { const v = await hands.looks.production('10m'); if (v.ok) got = v.value.rows.map((r) => ({ item: r.item, made: r.produced, used: r.consumed })); else supplyError(new Error(v.reason)); })(['10m']);
          return got;
        } }) : undefined;
      const glebaError = duty.failed('gleba watch');
      const gleba = team_ && conn.memory ? glebaWatch({ agent: a.agent, board: team_, dir: team_.dir, game: gameId ?? '', surface: () => conn.memory!.surface, tick: conn.tick!, free: () => free(),
        chests: async () => allTeamChests(team_, a.agent, memory, await conn.tick!()),
        known: () => memory.keys('at').flatMap((k) => memory.recall<Hovered>('at', k, { tick: 0, wall: 0 })?.value ?? []),
        look: async (at, name) => { const v = await hands.looks.atOnMap({ position: at, ...(name ? { name } : {}) }); return v.ok ? v.value : v.reason === 'nothing there' ? null : undefined; },
        bag: async () => (await hands.self()).inventory, stored: async () => (await planetStock(['pentapod-egg']))?.['pentapod-egg'] }) : undefined;
      if (gleba) { moves.push(gleba.moved); glebaLook = async () => { await gleba.watch().catch(glebaError); return gleba.take(); }; }
      supplyTools = supply?.tools;
      heldMakers = supply?.held;
      supplyFuel = supply?.fuel;
      if (dry && falls) { moves.push(dry.moved, falls.moved); drillLine = async () => { return (await dry.offer().catch(() => undefined)) ?? falls.offer().catch(fallTold); }; }
      // the look is nobody's job: the holder of the combat role takes it too, so that a planet where it is alone is watched
      if (supply) { moves.push(supply.moved); supplyLook = () => supply.watch().catch(supplyTold); }
      // under an order it is no job: one line before a step
      const sweep = team_ ? ghostSweep({ agent: a.agent, board: team_, memory: conn.memory, hands: sweepHandsOf(powerHands(hands) as unknown as SweepPlayer), arms: jobArms, waits: jobWaits }) : undefined;
      // a gap close by comes first, then the jam
      const jamOffer = jamLook ? beltOffer(jamLook) : undefined;
      jamLine = jamOffer ? async () => (await sweep?.offer().catch(() => undefined)) ?? jamOffer() : undefined;
      // what a stopped laser_strike left is cleared before anything else (strike-note.ts)
      const sweepStrikes = team_ && strikeSweep({ agent: a.agent, board: team_, tick, sweep: sweepWith(hands), failed: duty.failed('strike ghosts') });
      clearStrikes = sweepStrikes && (async () => (where.aboard || !team_.strikesNoted() ? undefined : coded(async () => { await defence?.defend(); return sweepStrikes(); })));
      // the upkeep step runs between model steps and while standing by: a held chat notice goes out there too
      // A fuel round and a stand-by wait are watched for biters like a tool is.
      const upkeep: Upkeep = { fleeing: () => duty.held(), did: () => unjammed.did?.() ?? '', rounds: () => unjammed.rounds(), notes: () => unjammed.notes(), watches: () => unjammed.watches(),
        first: async () => clearStrikes?.(),
        supply: (s) => (where.aboard ? Promise.resolve({ ran: false, ok: false, line: 'Aboard a platform no machine is fuelled.' }) : trips.run('fuel', (signal) => coded(() => unjammed.supply({ ...s, signal })), s?.signal).then((t) => t.value ?? { ran: true, ok: false, line: 'Final supply was ended: something else comes first.' })), step: (s) => coded(() => tellMove(async () => {
        await notice.flush();
        if (where.aboard) return undefined;
        if (!defence) return unjammed.step(s);
        await defence.defend();
        if (await sitsOutside(hands).catch(() => false)) return undefined; // a round of fuel or repair would get out of the car in the wild
        const c = await stoppable((signal) => unjammed.step({ ...s, signal }), { hands: hands as StopHands, limitMs: 600_000, ...(s?.signal ? { signals: [s.signal] } : {}), watch: async () => {
          if (duty.held()) return (await defence.alarm()) ? 'alarm' : undefined; // a call to a far attack does not end a flight
          const call = await guard!.alarm(); // nor arming, unless loaded turrets reach that attack
          return call && (call !== 'far' || (await rearm?.yields(async () => (await read?.())?.alerts ?? []) ?? true)) ? 'alarm' : undefined;
        } });
        if (c.why === 'alarm') { await defence.defend(); return c.value ?? { ran: true, ok: false, line: mender?.called() ? 'Fuel upkeep was stopped: a broken line comes first.' : 'Fuel upkeep was stopped by an attack.' }; }
        if (c.error !== undefined) throw c.error;
        return c.value;
      }, () => hands.self())) };
      const looksBack = team_ && a.stay && d.reflect ? new Reflection({
        agent: a.agent, ask: d.reflect, tracer, fights: () => !!fighter?.held(), store: fileDecisions(team_.dir, a.agent, gameId), settings: fileSettings(team_.dir), spend: (usd) => budget.spend(usd),
        facts: (q, signal) => factsProcess({ ...q, gameDir: team_.dir, tracesDir: d.tracesDir, ...(d.agentDir ? { agentsDir: path.dirname(d.agentDir) } : {}) }, signal),
        hasOrder: async () => (await team_.orders(a.agent)).length > 0, projects: () => team_.projects().filter((p) => p.state !== 'done' && p.state !== 'given_up').map((p) => `${p.id} ${p.title}${p.owner ? ` (${p.owner} has it)` : ''}`), note: (kind, fields) => team_.noted(a.agent, kind, fields), tell: async (text) => team_.message(a.agent, 'all', text, await tick()),
      }) : undefined;
      reflection = looksBack;
      const stageLines: string[] = []; // one line per finished stage
      let r: CharterResult, cur = charter, stageSeed = seed, stageStarted = Date.now();
      for (;;) {
      const team = makeTeam(cur);
      // Entered now or resumed in it: what the earlier stages left open is nobody's work any more.
      if (stage > 0 && team) await d.board!.closePast(a.agent, chain.slice(stage).flatMap(unitsOf).map(unitText), 'the team plays a later stage').catch((e) => warnLine(`the tasks of earlier stages stay open (${(e as Error).message.slice(0, 80)})`));
      writeStage(d.agentDir, { stage: stage + 1, of: chain.length, charter: cur.name, ...(gameId ? { game: gameId } : {}) });
      r = await runCharter({ agent: a.agent, charter: cur, memory: conn.memory, events: [], runOne: one, ...(a.resume ? { ...(stageSeed ? { seed: stageSeed } : {}), onLatch: (s: LatchState) => keeper?.setLatch(s) } : {}), clock: { tick: conn.tick }, tracer, upkeep, filler: { setFocus: (f) => { focus.f = f; }, setJobs: (f) => { focus.jobs = f; } },
        lookProduction: coldLook,
        where: async () => (await hands.self()).position,
        outgrown: async () => Math.max(stageOfBase(chain, memory, await tick()), d.agentDir && gameId && a.team ? teamStage(d.agentDir, (d.agentNames ?? []).filter((n) => n !== a.agent), gameId, chain) : 0) > stage,
        ...(team_ ? { chests: async () => allTeamChests(team_, a.agent, memory, await tick()) } : {}),
        ...(storeSeen ? { inStore: async (item, places) => { const v = await storeSeen(); return v && storeAt(v, item, [(await hands.self()).position, ...places]); } } : {}),
        ...(conn.heard ? { humansSaid: async (since) => (await conn.heard!(since)).filter((l) => l.kind === 'chat' && l.from !== a.agent && !teamNames.includes(l.from)) } : {}), ...(science ? { runsOut: () => science!.runsOut() } : {}),
        ...(conn.lifeHands && conn.memory && conn.tick ? { death: makeDeathWatch({ agent: a.agent, hands: bodyHands(conn.lifeHands), memory: conn.memory, clock: { tick: conn.tick }, say: async (t: string) => { await hands.chat(t); }, ...(team_ ? { share: async () => teamBodies(team_, a.agent, conn.memory!, await conn.tick!()) } : {}) }) } : {}),
        refuelRound: () => coded(() => refuelRound(hands as unknown as RefuelHands, { reserve: 0 })), // the final check asks for working machines, not for coal in the bag
        ...(d.signal ? { signal: d.signal } : {}),
        ...(attack ? { attack } : {}), ...(orders ? { orders, orderPlace: (id) => { const from = board!.placesElsewhere(id); return from && orderFrom(from, where.place, board!.read().find((p) => p.id === id)?.text); }, posted: async () => (await board!.posted(a.agent)).map((p) => `${p.id}: ${p.text}`), fighting: () => recentTrouble(), orderEnded: (id, claim, text, needs) => board!.orderTaskEnded(id, a.agent, claim, text, needs, () => checkOrder(board!, id, productionOf(hands), numberBusy(() => recentTrouble(), read))), orderNeed: (id) => board!.need(id, a.agent), orderWorked: (id) => board!.workedNote(id, a.agent), orderRunning: (id) => { doing.running(id); return board!.orderRunning(a.agent, id); }, orderNotes: (id) => (board!.read().find((p) => p.id === id)?.notes ?? []).map((n) => (n.by === a.agent ? n.line : `${n.by}: ${n.line}`)) } : {}), ...(team && conn.losses && conn.memory ? { mendLines: async () => { await losses?.fresh(); await mendLine(d.signal); }, mend: async () => losses?.job() } : {}), ...(mender ? { lineCalled: () => mender!.called() } : {}), ...(science ? { science: async () => (where.home ? science!.job() : undefined) } : {}), ...(research ? { research: async () => (where.home ? research.job() : undefined) } : {}), ...(jam ? { jam: async () => (where.home ? jam() : undefined) } : {}), ...(dry ? { drills: async (waits: boolean) => (where.aboard ? undefined : gleba?.job() ?? await dry.job(waits).catch(() => undefined) ?? falls?.job(waits).catch(fallTold)) } : {}), ...(supply ? { watch: async () => { if (where.aboard) return; await supplyLook?.(); await gleba?.watch().catch(glebaError); } } : {}), ...(sweep ? { gaps: async () => (where.home && !mender?.called() ? sweep.job() : undefined) } : {}),
        away: () => where.away(),
        ...(fighter ? { combat: fighter } : {}),
        ...(looksBack && team_ ? { reflect: looksBack, powerOut: async () => ((await team_.powerAlarm())?.satisfaction ?? 1) <= NO_POWER } : {}),
        ...(team ? { team, mine: mine ?? placedByMe(conn.memory) } : {}),
        ...(a.stay ? { stay: { say: async (t: string) => { await hands.chat(t); }, ...(ears ? { chatWaiting: () => ears.waiting() } : book && conn.heard ? { chatWaiting: async () => (await conn.heard!(book.heardUntil)).some((l) => l.kind === 'chat' && l.from !== a.agent && !teamNames.includes(l.from)) } : {}), ...(ears ? { chatUrgent: () => ears.urgent(), served: () => ears.ownerServed, stopped: () => ears.stopped() } : {}), settle: async () => { await hands.clearCursor().catch(() => {}); await hands.closeGui().catch(() => {}); } } } : {}),
        ...(planner ? { planner } : {}) });
      // Stay mode, the stage is over (complete, or partial with blocked goals left as duties) and names a next one: the same process plays the next stage with its own playbooks (a stay run never ends otherwise).
      const to = r.advance ? chain[stage + 1] : undefined;
      if (!to || d.signal?.aborted) break;
      const secs = Math.round((Date.now() - stageStarted) / 1000);
      tracer.startSpan('stage_change', { attributes: { 'swarm.stage_from': cur.name, 'swarm.stage_to': to.name, 'swarm.stage_seconds': secs, 'swarm.stage': stage + 2, 'swarm.stages': chain.length } }).end();
      stageLines.push(`stage ${stage + 1} of ${chain.length}: ${cur.name} ${r.outcome} after ${secs} s`);
      stage++; cur = to; charter = to; stageSeed = undefined; stageStarted = Date.now();
      loaded = booksOf(to); base = composeSystem(OPERATOR_PROMPT, loaded, available());
      }
      emitFlow(tracer, file); // idle share and longest stall of this run, by the definition of swarm flow
      if (r.stopReason === 'model_error') firstCallFailed(r.detail.slice(r.detail.indexOf(': ') + 2), r.steps);
      return [...describeCharter(r, cur, file), ...touchLine(hands), summaryLine(r.outcome, r.goals.filter((g) => g.status === 'done').length, r.goals.length, r.steps, r.costUsd, startedMs), ...stageLines, ...await telemetryLine(tele)];
    }
    const out = await one(a.goal!, tracer);
    if (out.kind === 'stopped' && out.reason === 'model_error') firstCallFailed(out.detail, out.steps);
    const ok = out.kind === 'done' && !out.problem && out.claim?.status !== 'goes_on';
    return [...describeOutcome(out, file), ...touchLine(hands), summaryLine(out.kind === 'done' ? (out.claim?.status === 'blocked' || out.claim?.status === 'goes_on' ? out.claim.status : out.problem ? 'problem' : 'done') : out.reason === 'max_steps' ? 'capped' : 'stopped', ok ? 1 : 0, 1, out.steps, out.costUsd, startedMs), ...await telemetryLine(tele)];
  } finally {
    reflection?.close();
    unwatch?.();
    // A killed run may have a primitive in flight that holds a key or has the map open: put the client back to the plain game
    // view before the connection closes. Bounded well inside the supervisor's wait (30 s) and this process's own exit timer (20 s).
    if (d.signal?.aborted) {
      halt(); // before neutral: nothing the abandoned tool sends can undo it
      let bound: any; // a timer handle
      const n = await Promise.race([(conn.neutral ? conn.neutral() : hands.releaseAll().then(() => undefined)).catch(() => undefined), new Promise<undefined>((r) => { bound = setTimeout(() => r(undefined), NEUTRAL_BOUND_MS); })]);
      clearTimeout(bound);
      if (n && !n.ok) warnLine(`stop: still open: ${n.open.join(', ')}`);
    } else await notice.drain().catch(() => {}); // the last held chat notice
    if (d.board) await lastNotes(d.board); // what the hands did and the busy board does not know yet
    await keeper?.stop(); // the last state, also after a signal (before the connection closes: the tick is read once more)
    conn.close();
    if (tele) await tele.close(discard); // already closed on the normal paths
  }
}

/**
 * The coded look at the production window, left out when it would disturb the agent: a coded routine of its own is running, there is a fight
 * or an attack alert, or a window is open or something is in the cursor (the look would close and clear them). Then what is made stays unknown.
 */
export function productionLook(o: { self: () => Promise<Pick<SelfState, 'opened' | 'cursor' | 'cursor_ghost'>>; routine: () => boolean; trouble: () => boolean; combat?: () => Promise<Combat>; look: (frame: Frame, busy: () => Promise<boolean>) => Promise<void> }) {
  const busy = async (): Promise<boolean> => {
    if (o.routine() || o.trouble()) return true;
    const c = await o.combat?.();
    if (c && attackNear(c)) return true;
    const s = await o.self(); // last: nearest to the look itself
    return s.opened !== 'none' || !!s.cursor || !!s.cursor_ghost || o.routine();
  };
  return async (frames: Frame[]): Promise<void> => {
    for (const f of frames) {
      if (await busy().catch(() => true)) return; // hands or screen not readable: leave it
      await o.look(f, () => busy().catch(() => true)); // a long look asks again between its steps
    }
  };
}

/**
 * The science packs seen lying in labs and chests: the team's when there is a record and a board, else this agent's. What this
 * agent saw inside labs goes on the record. labsSeen false: nobody has seen inside one, so an absent pack is unknown.
 */
export async function teamPacks(o: { agent: string; memory: Memory; tick: number; team?: Board; labsOnly?: true }): Promise<{ packs: Record<string, number>; labsSeen: boolean }> {
  type Seen = NonNullable<Switch['labs']>;
  const own: Seen = {};
  // 'lab': what a window showed before a later hover of that lab (looks.at); a window seen since comes after it and wins.
  for (const kind of ['lab', 'at']) for (const k of o.memory.keys(kind)) {
    const f = o.memory.recall<Hovered>(kind, k, { tick: o.tick, wall: 0 });
    const h = f?.value;
    if (f && (kind === 'lab' || !f.invalid) && h && sawInside(h)) own[`${h.position.x},${h.position.y}`] = { tick: f.tick, items: Object.fromEntries((h.contents ?? []).map((c) => [c.name, c.count])) };
  }
  const merge = (all: Seen = {}): Seen => {
    for (const [k, v] of Object.entries(own)) if (!all[k] || v.tick > all[k]!.tick) all[k] = v;
    return Object.fromEntries(Object.entries(all).filter(([, v]) => v.tick <= o.tick && o.tick - v.tick <= CHEST_TICKS));
  };
  const labs = o.team ? await o.team.researchRecord((r) => (r.labs = merge(r.labs))) : merge();
  const chests = o.labsOnly ? [] : o.team ? await teamChests(o.team, o.agent, o.memory, o.tick) : ownChests(o.memory);
  const packs: Record<string, number> = {};
  // Packs this agent saw on a belt: with the labs at a standstill they lie there.
  const belts = o.labsOnly ? [] : o.memory.keys('at').flatMap((k) => { const f = o.memory.recall<Hovered>('at', k, { tick: o.tick, wall: 0 }); return f && /belt$|splitter$/.test(f.value.type ?? '') && f.ageTicks <= CHEST_TICKS ? [{ items: Object.fromEntries((f.value.contents ?? []).map((c) => [c.name, c.count])) }] : []; });
  const held = [...belts, ...Object.values(labs), ...chests.filter((c) => c.tick <= o.tick && o.tick - c.tick <= CHEST_TICKS)];
  for (const { items } of held) for (const [item, n] of Object.entries(items)) if (item.endsWith('-science-pack')) packs[item] = (packs[item] ?? 0) + n;
  return { packs, labsSeen: Object.keys(labs).length > 0 };
}

/** So many of a pack seen in chests and labs are enough to say that somebody has it. */
const HELD_PACKS = 50;

/**
 * The science packs somebody has, wherever the asking agent stands: any seen in a lab (teamPacks), and those with HELD_PACKS or more
 * in the labs and the chests together. Every chest look counts, however old: a later look at the same chest replaces it.
 */
export async function heldPacks(o: { agent: string; memory: Memory; tick: number; team?: Board }): Promise<string[]> {
  const { packs: inLabs } = await teamPacks({ ...o, labsOnly: true });
  const chests = o.team ? await allTeamChests(o.team, o.agent, o.memory, o.tick) : ownChests(o.memory);
  const stock = { ...inLabs };
  for (const c of chests) if (c.tick <= o.tick) for (const [item, n] of Object.entries(c.items)) if (item.endsWith('-science-pack')) stock[item] = (stock[item] ?? 0) + n;
  return Object.keys(stock).filter((p) => p in inLabs || stock[p]! >= HELD_PACKS);
}

/** A requester chest this near a lab that was looked at counts as one that feeds the labs, as does one an inserter takes from. */
const LAB_CHEST_TILES = 32;

/**
 * What the planet with the labs (Nauvis) holds of these packs: chests the team saw, and on that planet the robot
 * networks as the map lists them. The map is opened only when a pack is in no lab seen.
 */
export async function labSupply(o: { packs: string[]; hands: StoreHands; agent: string; memory: Memory; tick: number; away: boolean; team?: Board }, read: typeof readRobots = readRobots): Promise<LabSupply> {
  const { packs: inLabs, labsSeen } = await teamPacks({ ...o, labsOnly: true });
  const chests = !o.team ? (o.away ? [] : ownChests(o.memory)) : o.away ? o.team.homeChests() : await allTeamChests(o.team, o.agent, o.memory, o.tick);
  const stock: Record<string, number> = {}, net: Record<string, number> = {};
  for (const c of chests) if (c.tick <= o.tick) for (const [item, n] of Object.entries(c.items)) if (o.packs.includes(item)) stock[item] = (stock[item] ?? 0) + n;
  const view = !o.away && o.packs.some((p) => !(p in inLabs)) ? await lookAtStore(o.hands, (b, p) => read(b, p, ALL_CHESTS)) : undefined; // every chest: the one that asks may be any
  for (const n of view?.networks ?? []) for (const i of n.items) if (o.packs.includes(i.name)) net[i.name] = (net[i.name] ?? 0) + i.count;
  for (const [item, n] of Object.entries(net)) stock[item] = Math.max(stock[item] ?? 0, n); // a chest the team saw is in its network too
  const labsAt = o.team ? await o.team.researchRecord((r) => Object.keys(r.labs ?? {}).map((k) => k.split(',').map(Number))) : [];
  // A chest an inserter was seen taking from (feeds) counts however far the labs looked at are: labs hand packs on along a chain.
  const fed = new Set(chests.filter((c) => c.feeds).map((c) => `${c.x},${c.y}`));
  const sciences = (names: string[]) => names.filter((n) => n.endsWith('-science-pack'));
  // Away no requests can be read: what a chest that feeds holds is what it gets.
  const asking = o.away
    ? chests.filter((c) => c.feeds).map((c) => ({ name: c.name, x: c.x, y: c.y, asks: sciences(Object.keys(c.items)) }))
    : (view?.chests ?? []).map((c) => ({ name: c.name, x: c.position.x, y: c.position.y, asks: sciences((c.requests ?? []).map((r) => r.name)) }));
  const science = asking.filter((c) => c.asks.length);
  const byLabs = science.filter((c) => fed.has(`${c.x},${c.y}`) || labsAt.some(([x, y]) => Math.hypot(c.x - x!, c.y - y!) <= LAB_CHEST_TILES));
  // None known to be by the labs: any chest that asks for science packs is one of theirs.
  const askers = (byLabs.length ? byLabs : science).sort((a, b) => Number(fed.has(`${b.x},${b.y}`)) - Number(fed.has(`${a.x},${a.y}`)) || b.asks.length - a.asks.length);
  return { away: o.away, stock, inLabs: Object.keys(inLabs), labsSeen, askers };
}

/** How long a lab seen without power counts. */
const DARK_TICKS = 5 * 3600;

/** An attack on the screen: something bites this agent, or a fresh alert is on. */
const attackOn = (c: Combat): boolean => !!attacker(c, false) || c.alerts.some((a) => a.type !== 'turret_fire' && c.tick - a.tick <= NEW_ALERT_TICKS);

/** Before a step the research job runs this often while research runs and did not change, and this often while none does. */
export const RESEARCH_MS = 3 * 60_000, IDLE_RESEARCH_MS = 60_000;

/** attackOn, with alerts counted only near the body. */
const attackNear = (c: Combat): boolean => attackOn({ ...c, alerts: alertsNear(c) });

/** Whether the number of an order with a rate waits: own trouble, or a fight or an attack alert near the body. A raid far off does not hold it. */
export const numberBusy = (trouble: () => boolean, combat?: () => Promise<Combat>) => async (): Promise<boolean> => trouble() || !!(combat && attackNear(await combat()));

/** Whether the research duty may open a screen now: no fight, no attack alert near the body, no urgent order, no window open or item in the cursor; with mapShut also no map view, for a look that closes the map after. */
export async function screenFree(o: { self: () => Promise<Pick<SelfState, 'opened' | 'cursor' | 'cursor_ghost' | 'render_mode'>>; trouble: () => boolean; combat?: () => Promise<Combat>; urgent?: () => Promise<boolean>; mapShut?: boolean; why?: (refused: string) => void }): Promise<boolean> {
  const no = (why: string) => { o.why?.(why); return false; };
  if (o.trouble()) return no('own trouble');
  if (await o.urgent?.()) return no('urgent order');
  const c = await o.combat?.();
  if (c && attackNear(c)) return no('attack');
  const s = await o.self(); // last: nearest to the look itself
  if (s.opened !== 'none' || s.cursor || s.cursor_ghost) return no('window open or item in hand');
  return o.mapShut && s.render_mode !== 'game' ? no('map view open') : true;
}

/** Closes the telemetry (one bounded flush) and says how much of the run reached the collector. */
async function telemetryLine(tele?: Telemetry): Promise<string[]> {
  if (!tele) return [];
  const s = await tele.close();
  return [`telemetry ${tele.endpoint}: ${s.sent} sent, ${s.dropped} dropped`];
}

/** Grafana Explore on the run's trace in Tempo, when Grafana answers; undefined otherwise. */
export async function traceUrl(traceId: string, grafana = 'http://127.0.0.1:3030'): Promise<string | undefined> {
  try {
    const res = await fetch(`${grafana}/api/health`, { signal: AbortSignal.timeout(1000) });
    if (!res.ok) return undefined;
  } catch {
    return undefined;
  }
  const left = { datasource: 'tempo', queries: [{ refId: 'A', datasource: { type: 'tempo', uid: 'tempo' }, queryType: 'traceql', query: traceId }], range: { from: 'now-1h', to: 'now' } };
  return `${grafana}/explore?left=${encodeURIComponent(JSON.stringify(left))}`;
}

/** A game identity without the map seed: "|seed N" becomes "|map HASH" (a seed tells what a player cannot know: the whole map). */
export function hideSeed(identity: string): string {
  return identity.replace(/\|seed (-?\d+)/, (_, seed: string) => `|map ${createHash('sha256').update(`factorio-swarm map ${seed}`).digest('hex').slice(0, 16)}`);
}

/** State files written before the seed was hashed carry it in plain: rewritten once, so they still belong to their game. */
export function hideStoredSeeds(agentDir: string): void {
  for (const name of [RESUME_FILE, 'rulebook.json', EARS_FILE]) {
    try {
      const file = path.join(agentDir, name);
      const text = fs.readFileSync(file, 'utf8');
      const next = text.replace(/("(?:identity|game)"\s*:\s*)("(?:[^"\\]|\\.)*")/g, (_, key: string, value: string) => key + hideSeed(value));
      if (next === text) continue;
      const tmp = `${file}.tmp`; // a kill during the write leaves the old file whole
      fs.writeFileSync(tmp, next);
      fs.renameSync(tmp, file);
    } catch { /* no such file, or unreadable: its reader says so */ }
  }
}

/** The connection of a run: this agent's own client, ready to act (a map, window or item left open by a human or an earlier process is closed first). */
export async function connectPlayer(agent: string, sock = sockPath(agent)): Promise<Connection> {
  const p = await Player.connect(sock, agent);
  await p.closeGui().catch(() => undefined); // a run that was killed or crashed can leave a GUI open, which covers the view and fails the hover probe of ready()
  const up = await p.ready(); // a client that has just joined has no character for about 30 s; a map or window left open is closed first
  if (!up.ok) { p.close(); throw new Error(up.reason); }
  const looks = new Looks(p);
  const bags = new BagLog(), self = p.self.bind(p); // every read of the own bag counts, those of the routines too
  p.self = async () => { const s = await self(); bags.note(s); return s; };
  return { hands: withoutSelfPrefix(Object.assign(p, { looks }), agent), // the game prints the speaker's name: no line may start with it again
     close: () => p.close(), lifeHands: { life: (d) => p.life(d), ready: (ms) => p.ready(ms), bag: () => p.self(), held: (after, until) => bags.held(after, until) }, combat: () => readCombat(p.bridge, p.name), place: () => readPlace(p.bridge, p.name), onPlace: (f) => onPlace(p.bridge, f), losses: (places) => readLosses(p.bridge, p.name, places), memory: looks.memory, tick: () => tick(p.bridge), chatTick: () => chatTick(p.bridge), heard: (s) => p.heard(s), online: () => onlinePlayers(p.bridge),
    neutral: () => neutralState(p, { timeoutMs: NEUTRAL_BOUND_MS - 1000 }), halt: () => p.halt(),
    identity: async () => { const s = await query(p.bridge, 'return tostring(game.surfaces[1].map_gen_settings.seed)'); if (!s) throw new Error('no map seed'); return hideSeed(`${loadClient(agent).connect}|seed ${s}`); } }; // the address and port this client was started with: always present
}

/** After the signal an unhandled rejection (the abandoned tool failing with 'halted') is ignored; before it, the default stands (the error is rethrown). Returns the remover. */
export function guardRejections(signal: AbortSignal): () => void {
  const on = (e: unknown) => { if (!signal.aborted) throw e; };
  process.on('unhandledRejection', on);
  return () => { process.off('unhandledRejection', on); };
}

export async function runAgentCommand(argv: string[]): Promise<void> {
  const a = parseRunArgs(argv);
  requireName('agent', a.agent);
  // The model comes first: a construction error must not touch the game or leave a trace file.
  const billing = a.billing ?? DEFAULT_BILLING;
  const signInHint = billing === 'api' ? 'set ANTHROPIC_API_KEY or run `ant auth login`' : 'sign in with your Claude subscription (`claude auth login`); API credits are used only with --billing api';
  let claude: Claude;
  try {
    claude = claudeFor({ agent: a.agent, billing, maxShare: a.maxShare ?? DEFAULT_MAX_SHARE, model: a.model, runtime: RUNTIME, ...(process.env.FSWARM_BOARD ? { gameDir: path.join(RUNTIME, 'games', process.env.FSWARM_BOARD) } : {}), ...(a.stay ? { stay: true } : {}), ...(a.strongCapUsdPerHour !== undefined ? { strongCapUsdPerHour: a.strongCapUsdPerHour } : {}), ...(a.planner ? { planner: true } : {}) });
    await claude.ready();
  } catch (e) {
    throw new Error(`cannot set up the model (${(e as Error).message.replace(/\s+/g, ' ').slice(0, 220)}): ${signInHint}`);
  }
  loadClient(a.agent); // throws a clear message when the client was never started
  if (!fs.existsSync(sockPath(a.agent))) throw new Error(`client ${a.agent} has no bridge socket: is it running? (swarm status)`);
  const run = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const telemetry = new Telemetry({ agent: a.agent, run, ...(a.charter ? { charter: a.charter } : {}) });
  onLayoutFallback((what) => telemetry.noteLayoutFallback(what));
  const stop = new AbortController();
  // Only a charter run takes the signals (it must write its last evaluate span); anything else keeps the default and dies at once.
  const onSignal = (name: string, code: number) => () => {
    if (stop.signal.aborted) return;
    process.exitCode = code;
    stop.abort(new Error(name));
    setTimeout(() => process.exit(code), 20_000).unref(); // the wind-down is bounded too
  };
  // The tool abandoned by the signal fails at its next input ('halted'); a promise of it nobody awaits must not crash the wind-down.
  const offRejections = guardRejections(stop.signal);
  const onTerm = onSignal('SIGTERM', 143), onInt = onSignal('SIGINT', 130);
  if (a.charter) { process.on('SIGTERM', onTerm); process.on('SIGINT', onInt); }
  const lines = await executeRun(a, {
    signal: stop.signal, model: claude.model, run, telemetry, signInHint, ...(claude.hold ? { hold: claude.hold } : {}), ...(claude.planModel ? { planModel: claude.planModel } : {}), ...(process.env.FSWARM_BOARD ? { board: new Board(path.join(RUNTIME, 'games', process.env.FSWARM_BOARD)) } : {}), agentDir: path.join(RUNTIME, 'agents', a.agent), reflexProvider: claude.reflexes, ...(claude.reflect ? { reflect: claude.reflect } : {}), ...(claude.strongReflexes ? { strongReflexes: claude.strongReflexes } : {}), shadowEnv: process.env, agentNames: agentList(process.env, () => (fs.existsSync(path.join(RUNTIME, 'clients')) ? fs.readdirSync(path.join(RUNTIME, 'clients')) : [])), tracesDir: path.join(RUNTIME, 'traces'), spendFile: path.join(RUNTIME, 'agents', a.agent, 'spend.json'), lockFile: path.join(RUNTIME, 'agents', a.agent, 'run.lock'),
    connect: () => connectPlayer(a.agent),
  }).finally(() => claude.close());
  process.off('SIGTERM', onTerm); process.off('SIGINT', onInt); offRejections();
  for (const line of [...lines, ...claude.lines()]) console.log(line);
  if (stop.signal.aborted) process.exit(process.exitCode ?? 1); // a task in flight was abandoned: nothing else may keep the process alive
  const id = telemetry.traceIds[0];
  const url = id && telemetry.stats.sent > 0 ? await traceUrl(id) : undefined;
  if (url) console.log(`trace ${id}: ${url}`);
  const failed = failedRun(lines[0]);
  if (failed) throw new Error(failed);
}
