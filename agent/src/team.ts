// Team play on the board: who takes which part of the charter, and which machines are this agent's.
// The charter is cut into units (a milestone whose children are all tasks; a group of bag goals is cut into one unit per goal).
// Each unit is one board task "ID: title". Rules (stated once, here):
//   1. Build units (only placement checks) are exclusive and open to all at once.
//   2. Shared units (fuel, working, a chest's coal) are worked by every agent at once. Each checks the charter's own counts over the machines
//      it has looked at, whoever placed them (looking at a teammate's machine is always allowed); a check that looked at none is unknown, never
//      done. The unit is done when every agent on the board said so. A unit is never reported done while one of its goals is unknown.
//   3. Exclusive units (bag goals, the lab) are taken one at a time by whoever is free once every build unit is done.
//   4. An agent with no unit to take helps: it supplies the partner's unit (coal, ore, plates into a chest) and answers board requests. The
//      base is everyone's: it may fuel, empty and fix the partner's machines (agent/src/hands-guard.ts). A request is met by delivering.
//   5. A finished unit gives back its area claims. A failed unit is marked failed, not released.
//   6. Fuel upkeep and the watch rounds work on every machine this agent has looked at, whoever placed it.
//   7. A teammate's finished unit is known by word (told): the board entry carries who, when and where its entities stand. Its goals read done
//      "told by NAME", are not open work and are not re-checked; the places are kept as told facts (memory kind 'told', never a look). Only
//      this agent's own later look at one of those entities (at the reported place, within a tile) that reads not_done wins: the unit is re-opened
//      once, with the reason. The word follows the teller's knowledge too: when the teller's own evaluation of a unit it finished reads not_done
//      it takes its report back (withdrawFailing). A sustained unit's word older than VERDICT_TTL_MS is re-asked at completion, and when the
//      teller has been silent on the board for PRESENCE_MS the unit is dropped from the word and taken for this agent's own look.
//   8. A unit held by a teammate with no board activity for ABSENT_MS is taken over when nothing else is open for this agent (one board line
//      to the old holder; it, back, finds the new holder active and takes other work). A unit a present teammate holds is helped with; when
//      every help job is spent, the agent works ahead: one free-play turn per FREE_PLAY_EVERY_MS, or per FREE_PLAY_SLOW_MS after
//      MAX_FREE_NOEFFECT in a row that changed nothing, until the board changes.
//   9. (stay mode) An agent works one exclusive or build unit at a time: another it holds goes back to open, with that unit's area claims given
//      back and the half built parts named on the task. While a turret the team looked at is low on magazines, one agent has the turret job: a
//      round of loading (with laser turrets researched: of replacing them, never loading), then turns for the feed or its own unit, then the next round (an owner's order stands above it in the prompt). When the
//      job ends, rests or is given up, areas claimed in its turns are given back.
//  10. The holder of the combat role (swarm play role) takes no unit and no turret job, gives back the units it holds, and shared units and
//      stage ends do not wait for it. Not when it is the only one playing.
import { orderBuilt, isAbsent, MAX_BUILT, PRESENCE_MS, REQUEST_TTL_MS, VERDICT_TTL_MS, LONG_HOLD_MS, type Board, type Built, type Msg, type Request, type Task, type TurretFact } from './board.ts';
import { KEEP_GUNS, LASER, LASER_PARTS } from './carry.ts';
import { REVIEW, standing, type Data, type Making } from './tech-use.ts';
import { Details } from './details.ts';
import { loadGameData } from '../../rig/src/gamedata.ts';
import type { FinishClaim } from './loop.ts';
import type { Message } from './model.ts';
import type { Wanted } from './projects.ts';
import { RequestPace } from './order-pace.ts';
import { contradictsWord } from './beliefs.ts';
import { brokenIn, entityNames, tasksOf, unknownIn, type Goal, type Charter, type Results, type Verdict } from './goals.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { OwnershipMode } from './ownership.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { HELP_ANYONE } from './prompt.ts';

export type Mode = 'build' | 'shared' | 'exclusive';
export type Unit = { id: string; title: string; goal: Goal; mode: Mode };

const PLACEMENT = new Set(['on_resource', 'seen_at_least', 'output_into']);
const SHARED_IS = new Set(['has_fuel', 'working_count', 'holds_item']);
const isLab = (t: Goal) => t.check?.kind === 'state' && t.check.is === 'seen_at_least' && [t.check.entity].flat().includes('lab');
const modeOf = (g: Goal): Mode => {
  const ts = tasksOf(g);
  if (ts.every((t) => t.check?.kind === 'state' && PLACEMENT.has(t.check.is) && !isLab(t))) return 'build';
  if (ts.every((t) => t.check?.kind === 'state' && SHARED_IS.has(t.check.is))) return 'shared';
  return 'exclusive';
};
const isBag = (t: Goal) => t.check?.kind === 'state' && t.check.is === 'inventory_at_least';

/** The units of a charter, in order (goals marked later are left out). */
export function unitsOf(charter: Charter): Unit[] {
  const out: Unit[] = [];
  const walk = (gs: Goal[]) => {
    for (const g of gs) {
      if (g.later) continue;
      if (g.children?.length && g.children.some((c) => c.children?.length)) walk(g.children);
      else if (g.children && g.children.length > 1 && g.children.every(isBag)) for (const t of g.children) out.push({ id: t.id, title: t.title, goal: t, mode: 'exclusive' });
      else out.push({ id: g.id, title: g.title, goal: g, mode: modeOf(g) });
    }
  };
  walk(charter.goals);
  return out;
}

export const unitText = (u: Unit) => `${u.id}: ${u.title}`;
const containsId = (g: Goal, id: string): boolean => g.id === id || (g.children ?? []).some((c) => containsId(c, id));
const placedFacts = (memory: Memory) => memory.keys('placed').map((k) => memory.recall<{ name: string; position: Pos }>('placed', k, { tick: 0, wall: 0 })?.value).filter((v): v is { name: string; position: Pos } => !!v);

/** How many machines of these names this agent placed. */
export const ownCount = (memory: Memory, names: string[]): number => placedFacts(memory).filter((p) => names.includes(p.name)).length;

export type Turn =
  | { kind: 'work'; unit: Unit; /** The board line, when this unit was taken over from an absent teammate. */ tookOver?: string }
  | { kind: 'help'; unit: Unit; /** The teammate whose part this is. */ partner: string }
  | { kind: 'turrets'; job: Extract<HelpTurn, { kind: 'model' }> }
  | { kind: 'wait'; reason: string }
  | { kind: 'end'; failed: string[] };

/** A gun turret with fewer magazines than this is low: empty or nearly empty. */
export const LOW_TURRET = 3;
/** A laser turret this near a gun turret stands in its place. */
const LASER_THERE = 4;
/** Magazines a loading turn puts into each low turret (at one per two minutes, an hour's worth). */
export const TURRET_LOAD = 30;
/** Magazines one loading turn asks for at most, and the least it puts into a turret when many are low. */
export const MAG_BATCH = 100;
export const MIN_LOAD = 10;
/** Feed turns with no turret low and the feed still unmet, after which the job rests for TURRET_REST_MS. */
export const FEED_CAP = 8;
/** A round of loading is at most this many turns; FEED_TURNS turns without loading follow. An empty turret ends those after FEED_MIN_TURNS. */
export const ROUND_TURNS = 4;
export const FEED_TURNS = 4;
export const FEED_MIN_TURNS = 2;
/** A look at a turret older than this no longer counts (it may be loaded, or gone). */
export const TURRET_FACT_MS = 20 * 60_000;
/** The holder gives the turret job up after this many loading turns in a row that got no low turret loaded, and leaves it for TURRET_REST_MS. */
export const TURRET_TURNS = 6;
export const TURRET_REST_MS = 10 * 60_000;
const turretGoals = (u: Unit) => tasksOf(u.goal).filter((g) => !g.later && g.check?.kind === 'state' && 'entity' in g.check && entityNames(g.check).includes('gun-turret'));

/** A teammate's finished unit as this agent knows it: who said so, when (board clock, ms; undefined on an old board entry) and what stands where. */
export type Told = { by: string; at?: number; unit: string; built: Built[] };
/** A told fact in Memory (kind 'told', key BY:NAME@X,Y). It is read only by the prompt, never by a goal check. */
export type ToldFact = { name: string; position: Pos; by: string; at?: number; unit: string };
const ZERO = { tick: 0, wall: 0 };
/** A finished unit that holds a sustained goal ("keeps working") may be looked at again once it is this old. */
export const RECHECK_DONE_AFTER_MS = 10 * 60_000;
const ASKS_CHECK = /check|look|verify|confirm|still/i;

export type TeamOptions = { /** The clock of the board (ms), for the age of a teammate's word; tests set it. */ now?: () => number; board: Board; agent: string; charter: Charter; /** This agent's Memory: what it carries, placed and looked at. */ memory?: Memory; /** Ownership mode: what the prompt says about others' machines (default norm). */ mode?: OwnershipMode; /** A line about the state of the team, added to every prompt's first lines (science.ts). */ note?: () => Promise<string | undefined> };

export class Team {
  readonly agent: string;
  readonly units: Unit[];
  private readonly board: Board;
  private readonly charter: Charter;
  private readonly memory?: Memory;
  private readonly mode: OwnershipMode;
  private readonly note?: () => Promise<string | undefined>;
  private readonly held = new Set<string>(); // unit ids this agent ever held or joined
  private readonly sharedDone = new Set<string>(); // shared units this agent said done
  private idleWork = false; // stay mode: take over an absent teammate's unit, work ahead when nothing is claimable (an evaluation run does neither)
  private posted = false;
  private adopted = false;
  private toldUnits = new Map<string, Told>(); // unit id to the teammate's finished report (refreshed by assign)
  private readonly contradicted = new Set<string>(); // units this agent's own look re-opened (once each, this process)
  private pendingReopen: { unit: string; reason: string }[] = [];
  readonly now: () => number;
  private working?: string; // the unit id assign handed out last
  /**
   * turns: loading turns that loaded nothing; was: the turrets the last one was sent to; round: loading turns in this round; off: turns left
   * before the next; feeds: feed turns since the last loading; restUntil: rest after failed loading; feedRest: rest from an unmet feed.
   * Kept in this process only: a restart counts again.
   */
  private turretRun = { turns: 0, was: [] as string[], bare: [] as Pos[], round: 0, off: 0, restUntil: 0, feeds: 0, feedRest: 0 };
  private turretOver = false; // the last turretTurn left this agent without an active turret job
  private claimFor?: string; // what the last turn worked: a unit id or the turn's kind
  private readonly claimUnits = new Map<string, string | undefined>(); // claim id to claimFor when the claim first appeared
  private gameData?: Data;
  private techFault?: string; // told once
  /** Claims of tasks that lost a race, for the report. */
  refusedClaims = 0;

  constructor(o: TeamOptions) {
    this.board = o.board; this.charter = o.charter; this.agent = o.agent; this.units = unitsOf(o.charter); this.memory = o.memory; this.mode = o.mode ?? 'norm'; this.note = o.note; this.now = o.now ?? Date.now;
  }

  /**
   * A sign of life on the board every everyMs (45 s) while the process runs, whatever one long awaited tool, wait or model call does: an
   * unref'd timer on the event loop, so only a blocked loop (a hung process) stops it. Returns the stop function (call it on exit).
   */
  startHeartbeat(everyMs = HEARTBEAT_MS): () => void {
    const id = setInterval(() => { void this.board.heartbeat(this.agent); }, everyMs);
    (id as unknown as { unref?: () => void }).unref?.();
    return () => clearInterval(id);
  }

  /**
   * After a tool: is the unit this agent works now held by another agent (taken over while this one was silent)? Then the agent forgets the unit,
   * says one line on the board and returns it; the driver ends the turn without finish_task and goes back to assign.
   */
  async lostTo(unit: Unit): Promise<string | undefined> {
    const t = (await this.board.allTasks(this.agent)).find((x) => x.goal === unitText(unit));
    if (!t || t.state !== 'claimed' || t.shared || !t.agent || t.agent === this.agent || t.also?.includes(this.agent)) return undefined;
    this.held.delete(unit.id); // its final verdict and completion are the new holder's
    const line = `${this.agent}: ${t.agent} took over ${unit.id} while I was away: I take other work`.slice(0, 300);
    await this.board.message(this.agent, 'all', line, null);
    return line;
  }

  /** The driver turns this on in stay mode (rule 8); off, a run behaves as before. */
  enableIdleWork(on: boolean): void { this.idleWork = on; }

  /** Whether a goal belongs to a unit this agent held (its final checks are this agent's to settle). */
  owns(goalId: string): boolean {
    return this.units.some((u) => this.held.has(u.id) && containsId(u.goal, goalId));
  }

  /** The entities of a unit's goals with their places, from this agent's own placements and looks (what the board report carries). */
  private builtOf(u: Unit): Built[] {
    const m = this.memory;
    if (!m) return [];
    const names = new Set(tasksOf(u.goal).flatMap((t) => (t.check?.kind === 'state' && 'entity' in t.check ? entityNames(t.check) : [])));
    const out: Built[] = [];
    const add = (name: string, p: Pos) => { if (names.has(name) && !out.some((b) => b.name === name && Math.hypot(b.x - p.x, b.y - p.y) < 1)) out.push({ name, x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 }); };
    for (const k of m.keys('at')) { const v = m.recall<{ name?: string; position?: Pos }>('at', k, ZERO)?.value; if (v?.name && v.position) add(v.name, v.position); }
    for (const p of placedFacts(m)) add(p.name, p.position);
    return orderBuilt(out, [...names]).slice(0, MAX_BUILT);
  }

  /** What the board says teammates finished (units this agent never held): the told units, their goals and their places as told facts. */
  private async refreshTold(tasks: Task[]): Promise<void> {
    const verdicts = await this.board.freshVerdicts().catch(() => []);
    const next = new Map<string, Told>();
    for (const u of this.units) {
      if (u.mode === 'shared' || this.held.has(u.id) || this.contradicted.has(u.id)) continue;
      const t = tasks.find((x) => x.goal === unitText(u));
      if (!t || t.state !== 'done' || !t.agent || t.agent === this.agent) continue;
      const by = t.report?.by ?? t.agent, at = t.report?.at;
      const w = verdicts.find((v) => v.agent === by && v.unit === u.id);
      if (w && !w.done && (at === undefined || w.at >= at)) continue; // the finisher's own later final check says it does not hold: not told
      next.set(u.id, { by, ...(at !== undefined ? { at } : {}), unit: u.id, built: t.report?.built ?? [] });
    }
    this.toldUnits = next;
    const m = this.memory;
    if (!m) return;
    const keep = new Set<string>();
    for (const t of next.values()) for (const b of t.built) {
      const key = `${t.by}:${b.name}@${b.x},${b.y}`;
      keep.add(key);
      const had = m.recall<ToldFact>('told', key, ZERO)?.value;
      if (had && had.at === t.at && had.unit === t.unit) continue;
      m.remember<ToldFact>('told', key, { name: b.name, position: { x: b.x, y: b.y }, by: t.by, ...(t.at !== undefined ? { at: t.at } : {}), unit: t.unit }, { tick: 0, wall: t.at ?? this.now() });
    }
    for (const k of m.keys('told')) if (!keep.has(k)) m.forget('told', k);
  }

  /** What is told now, as a string: it changes when a teammate's finished unit appears, changes or is withdrawn (the driver then evaluates again). */
  toldSig(): string { return JSON.stringify([...this.toldUnits.values()].map((t) => [t.unit, t.by, t.at ?? null])); }

  /** The teammate's word on this goal, when its unit is known by word: who, when, how long ago. */
  toldGoal(id: string): (Told & { ageMs?: number }) | undefined {
    for (const t of this.toldUnits.values()) {
      const u = this.units.find((x) => x.id === t.unit);
      if (u && containsId(u.goal, id)) return { ...t, ...(t.at !== undefined ? { ageMs: Math.max(0, this.now() - t.at) } : {}) };
    }
    return undefined;
  }

  /** Whether this agent's own later look at a reported place says otherwise than the teammate's word (beliefs.ts). */
  contradicts(g: Goal, own: Verdict | undefined): boolean {
    const t = this.toldGoal(g.id);
    return !!t && !!this.memory && contradictsWord(this.memory, g, own, t.built, t.at ?? 0);
  }

  private readonly withdrawnAt = new Map<string, number>(); // unit id to the time this agent last took its report back
  private readonly asked = new Map<string, number>(); // unit id to the time this agent last asked its teller for a verdict
  private readonly reasons = new Map<string, string>(); // unit id to the board reason of its next re-open
  private withdrawals = 0;

  /**
   * The word follows the teller's knowledge: a unit this agent finished whose goals read not_done now (not unknown) in these verdicts goes back
   * to open on the board with the reason, at most once per unit per WITHDRAW_EVERY_MS, and MAX_WITHDRAWALS times in a run. Returns the unit ids.
   */
  async withdrawFailing(fresh: Results): Promise<string[]> {
    if (this.withdrawals >= MAX_WITHDRAWALS) return [];
    const bad = this.units.filter((u) => u.mode !== 'shared' && this.held.has(u.id) && tasksOf(u.goal).some((g) => !g.later && fresh.get(g.id)?.status === 'not_done'));
    if (!bad.length) return [];
    const tasks = await this.board.allTasks(this.agent);
    const out: string[] = [];
    for (const u of bad) {
      const t = tasks.find((x) => x.goal === unitText(u));
      const last = this.withdrawnAt.get(u.id);
      if (!t || t.state !== 'done' || t.agent !== this.agent || (last !== undefined && this.now() - last < WITHDRAW_EVERY_MS) || this.withdrawals >= MAX_WITHDRAWALS) continue;
      this.withdrawnAt.set(u.id, this.now());
      const g = tasksOf(u.goal).find((x) => !x.later && fresh.get(x.id)?.status === 'not_done')!;
      if ((await this.board.reopen(t.id, this.agent, `my report is withdrawn: ${g.id}: ${fresh.get(g.id)!.reason}`)).ok) { out.push(u.id); this.withdrawals++; this.sharedDone.delete(u.id); }
    }
    return out;
  }

  /** A sustained or counted goal ("keeps working", fuel, contents) can stop holding after it was reported; existence goals cannot be asked again. */
  private decays(u: Unit): boolean {
    return tasksOf(u.goal).some((g) => !g.later && (g.sustainMinutes !== undefined || (g.check?.kind === 'state' && ['working_count', 'has_fuel', 'holds_item'].includes(g.check.is))));
  }

  /** Own look wins: the unit stops being told now and is re-opened on the board by reopenContradicted, once per unit and process. False when it was done before. */
  dropTold(unitId: string, reason: string): boolean {
    if (this.contradicted.has(unitId) || !this.toldUnits.has(unitId)) return false;
    this.contradicted.add(unitId);
    this.toldUnits.delete(unitId);
    const m = this.memory;
    if (m) for (const k of m.keys('told')) if (m.recall<ToldFact>('told', k, ZERO)?.value.unit === unitId) m.forget('told', k);
    this.pendingReopen.push({ unit: unitId, reason });
    this.reasons.set(unitId, reason);
    return true;
  }

  /** Puts the contradicted units back to open on the board with the reason (this agent takes them by assign). Returns the ids. */
  async reopenContradicted(): Promise<string[]> {
    const todo = this.pendingReopen; this.pendingReopen = [];
    if (!todo.length) return [];
    const tasks = await this.board.allTasks(this.agent);
    const out: string[] = [];
    for (const p of todo) {
      const u = this.units.find((x) => x.id === p.unit);
      const t = u && tasks.find((x) => x.goal === unitText(u));
      if (t && (await this.board.reopen(t.id, this.agent, p.reason)).ok) out.push(p.unit);
    }
    return out;
  }

  /**
   * What this agent does now. Marks a unit it finished as done (and gives back its claims), keeps the unit it holds, or takes the next
   * one it may; otherwise helps the partner, waits, or ends when nothing is left (failed lists the units that failed).
   * A unit is done when its goals were done and still hold in the verdicts as they stand (fresh). An evaluation run goes on over a goal that
   * broke since (its final check reports it); in stay mode the unit is kept and repaired.
   */
  async assign(results: Results, fresh: Results = results): Promise<Turn> {
    await this.markClaims();
    this.turretOver = false;
    const turn = await this.nextTurn(results, fresh);
    this.claimFor = turn.kind === 'work' ? turn.unit.id : turn.kind;
    if (this.turretOver) await this.releaseTurretClaims(turn.kind === 'work' ? turn.unit : undefined);
    return turn;
  }

  /** Between two tasks of a long order (stay mode): the turret job, when a turret is low and it is this agent's. No unit is taken or given back. */
  async turretsFirst(results: Results): Promise<Extract<HelpTurn, { kind: 'model' }> | undefined> {
    if (!this.idleWork || this.board.combatAside(this.agent)) return undefined;
    await this.markClaims();
    const { turn } = await this.turretTurn(results);
    if (turn?.kind !== 'turrets') return undefined;
    this.claimFor = turn.kind;
    return turn.job;
  }

  /**
   * Between two tasks of a long order (stay mode): the requests job, for open requests of teammates that had no such turn, or had it some order tasks ago
   * (RequestPace). The board has the requests of the surface this agent is on, so elsewhere it is told only of what was asked there. No unit is taken or
   * given back, and the cap of the help turns is not touched. tasks: the order tasks of this run; cutOff: the turn ended for an order or an outage, the requests are due again.
   */
  async requestsFirst(tasks: number): Promise<{ job: Extract<HelpTurn, { kind: 'model' }>; cutOff: () => void } | undefined> {
    if (!this.idleWork) return undefined;
    const others = async () => (await this.board.list(this.agent)).requests.filter((r) => r.from !== this.agent);
    const reqs = this.asks.due(await others(), tasks);
    if (!reqs.length) return undefined;
    await this.markClaims();
    this.claimFor = 'help';
    this.asks.began(reqs, tasks);
    const text = [await this.identityLine(), 'This turn is for your teammates: your order goes on right after it.', asksLine(reqs),
      'If it cannot be done now, tell the teammate in one line what is missing. Keep the turn short: a few steps, then call finish_task with status done and a short reason. Do not send the same board message twice.'].join('\n');
    return { cutOff: () => this.asks.clear(reqs), job: { kind: 'model', job: 'requests', text, done: async (r) => {
      const open = new Set((await others()).map((x) => x.id)), closed = new Set(okCalls(r?.messages ?? []).filter((c) => c.name === 'board_request_met').map((c) => String(c.input.id)));
      // one that is gone from the list was closed by somebody, or it lapsed: that is no success
      this.asks.clear(reqs.filter((x) => closed.has(x.id) || (!open.has(x.id) && this.now() - x.at < REQUEST_TTL_MS)));
    } } };
  }

  /** A claim made since the last call belongs to what that turn worked. */
  private async markClaims(): Promise<void> {
    for (const c of await this.board.myClaims(this.agent)) if (!this.claimUnits.has(c.id)) this.claimUnits.set(c.id, this.claimFor);
  }

  private async nextTurn(results: Results, fresh: Results): Promise<Turn> {
    // A goal marked later is nobody's work now, so it does not keep its unit open (else the unit has nothing to do and is never finished).
    const reached = (u: Unit) => { const now = tasksOf(u.goal).filter((g) => !g.later); return results.get(u.id)?.status === 'done' || (now.length < tasksOf(u.goal).length && now.every((g) => results.get(g.id)?.status === 'done')); };
    const holds = (u: Unit) => reached(u) && !unknownIn(u.goal, fresh).length && !(this.idleWork && brokenIn(u.goal, fresh).length);
    if (!this.posted) { for (const u of this.units) await this.board.ensureTask(unitText(u), 'team', u.mode === 'shared'); this.posted = true; }
    let tasks = await this.board.allTasks(this.agent);
    if (!this.adopted) { // a restarted run: units this agent finished or held before are its own again (its final checks are its to settle)
      this.adopted = true;
      for (const t of tasks) { const u = this.units.find((x) => t.goal === unitText(x)); if (u && (t.agent === this.agent || t.also?.includes(this.agent) || t.doneBy?.includes(this.agent))) this.held.add(u.id); }
    }
    // A shared unit this agent said done that the board re-opened since (a teammate's final check or withdrawal clears its done marks): this
    // agent's share counts again, so it joins the unit once more instead of leaving the holder waiting for a mark that never comes.
    for (const u of this.units) {
      const t = this.sharedDone.has(u.id) ? tasks.find((x) => x.goal === unitText(u)) : undefined;
      if (t && (t.state === 'open' || t.state === 'claimed') && !(t.doneBy ?? []).includes(this.agent)) this.sharedDone.delete(u.id);
    }
    const mine = tasks.filter((t) => t.state === 'claimed' && (t.agent === this.agent || t.also?.includes(this.agent)));
    await this.refreshTold(tasks);
    const unfinished: { task: Task; unit: Unit }[] = [];
    for (const t of mine) {
      const u = this.units.find((x) => t.goal === unitText(x));
      if (u && this.sharedDone.has(u.id)) { await this.board.complete(t.id, this.agent, 'done', 'its goals hold'); continue; } // the board counts again: a teammate absent since may not count now
      if (!u) continue;
      this.held.add(u.id);
      if (holds(u)) {
        await this.board.complete(t.id, this.agent, 'done', 'its goals hold', u.mode === 'shared' ? undefined : this.builtOf(u));
        if (u.mode === 'shared') this.sharedDone.add(u.id);
        else for (const c of await this.board.myClaims(this.agent)) await this.board.release(this.agent, c.id);
      } else unfinished.push({ task: t, unit: u });
    }
    // With the combat role and a teammate playing, the units and the turret job are the others' (rule 10).
    if (this.board.combatAside(this.agent)) {
      await this.leaveUnits();
      if ((await this.board.turretHolder(this.agent)) === this.agent) await this.board.turretJob(this.agent, false);
      this.turretOver = true;
      const now = await this.board.allTasks(this.agent);
      const state = (u: Unit) => now.find((t) => t.goal === unitText(u))?.state;
      const failed = this.units.filter((u) => state(u) === 'failed').map((u) => u.id);
      if (this.units.every((u) => state(u) === 'done' || state(u) === 'failed')) return { kind: 'end', failed };
      return { kind: 'wait', reason: 'I hold the combat role' };
    }
    // Stay mode: turrets that run low come first, for one agent. A unit this agent holds and does not work now goes back to open (rule 9).
    let turretsTaken = false; // a teammate has the turret job: units about turrets are left to it
    if (this.idleWork) {
      const job = await this.turretTurn(results);
      if (job.turn) {
        await this.giveBack(unfinished, undefined, `${this.agent} has the turret job`, true);
        return job.turn;
      }
      turretsTaken = job.taken;
      this.turretOver = !!job.over;
    }
    const skip = (u: Unit) => turretsTaken && turretGoals(u).some((g) => results.get(g.id)?.status !== 'done');
    const open = unfinished.filter((x) => !skip(x.unit));
    const keep = open.find((x) => x.unit.id === this.working) ?? open[0];
    if (this.idleWork) await this.giveBack(unfinished, keep?.unit, keep ? `${this.agent} works ${keep.unit.id}` : `${this.agent} leaves the turrets to a teammate`);
    if (keep) { this.working = keep.unit.id; return { kind: 'work', unit: keep.unit }; }
    tasks = await this.board.allTasks(this.agent);
    const state = (u: Unit) => tasks.find((t) => t.goal === unitText(u));
    const done = (u: Unit) => state(u)?.state === 'done' || (u.mode !== 'shared' && holds(u));
    const buildsDone = this.units.filter((u) => u.mode === 'build').every((u) => done(u) || state(u)?.state === 'failed');
    const order: Mode[] = ['build', 'exclusive', 'shared'];
    let lost = false; // a teammate was quicker: what is said below needs the board as it is now
    for (const mode of order) {
      for (const u of this.units) {
        const t = state(u);
        if (u.mode !== mode || !t || this.sharedDone.has(u.id)) continue;
        if ((mode !== 'build' && !buildsDone) || skip(u)) continue;
        if (!(t.state === 'open' || (t.shared && t.state === 'claimed'))) continue;
        const r = await this.board.claimTask(t.id, this.agent);
        if (!r.ok) { this.refusedClaims++; lost = true; continue; }
        this.held.add(u.id);
        this.working = u.id;
        return { kind: 'work', unit: u };
      }
    }
    if (lost) tasks = await this.board.allTasks(this.agent);
    // Nothing is open for this agent: a unit a teammate holds but has not been seen on the board for ABSENT_MS is taken over (rule 8).
    const cand = this.units.filter((u) => { const t = state(u); return t?.state === 'claimed' && !t.shared && !!t.agent && t.agent !== this.agent && t.agent !== 'team' && !this.sharedDone.has(u.id); });
    if (this.idleWork && cand.length) {
      const seen = await this.board.seenAll();
      for (const mode of order) for (const u of cand) {
        const holder = state(u)!.agent!, at = seen[holder];
        if (u.mode !== mode || !isAbsent(at, this.now()) || skip(u)) continue;
        const r = await this.board.takeOver(state(u)!.id, this.agent, u.id);
        if (!r.ok) continue;
        this.held.add(u.id);
        this.working = u.id;
        return { kind: 'work', unit: u, tookOver: r.line };
      }
    }
    const failed = this.units.filter((u) => state(u)?.state === 'failed').map((u) => u.id);
    if (this.units.every((u) => done(u) || state(u)?.state === 'failed')) return { kind: 'end', failed };
    const active = this.units.filter((u) => !done(u) && state(u)?.state === 'claimed');
    // Nobody is working and nothing may be taken: what is left waits for a unit that failed, so it can never open.
    if (!active.length) return { kind: 'end', failed: [...failed, ...this.units.filter((u) => !done(u) && state(u)?.state === 'open').map((u) => u.id)] };
    // Helping is for a part another agent still holds or works. A shared unit this agent holds and finished is not "the partner's" unless the partner works it too.
    const otherHolder = (u: Unit): string | undefined => { const t = state(u); return t ? [t.agent, ...(t.also ?? [])].find((n): n is string => !!n && n !== this.agent && n !== 'team' && !(t.doneBy ?? []).includes(n)) : undefined; };
    const theirs = active.find((u) => state(u)?.agent !== this.agent && !(state(u)?.also ?? []).includes(this.agent)) ?? active.find((u) => u.mode === 'shared' && this.sharedDone.has(u.id) && otherHolder(u));
    if (theirs) return { kind: 'help', unit: theirs, partner: otherHolder(theirs) ?? state(theirs)?.agent ?? 'your partner' };
    return { kind: 'wait', reason: `waiting for ${active.map((u) => `${u.id} (${state(u)!.agent})`).join(', ')}` };
  }

  /** The holder of the combat role lets go of the team units it holds: they are open for the others. */
  async leaveUnits(why = `${this.agent} holds the combat role`): Promise<void> {
    const mine = (await this.board.allTasks(this.agent)).flatMap((task) => {
      const unit = task.state === 'claimed' && task.agent === this.agent ? this.units.find((u) => task.goal === unitText(u)) : undefined;
      return unit ? [{ task, unit }] : [];
    });
    await this.giveBack(mine, undefined, why);
    await this.carryJob(false);
    this.working = undefined;
  }

  /**
   * Units held but not worked go back to open. Their area claims are released (with no unit kept, claims of unknown origin too), and the task
   * says what stands half built. turretJob: the job goes on with the turret units, so their claims stay.
   */
  private async giveBack(held: { task: Task; unit: Unit }[], keep: Unit | undefined, why: string, turretJob = false): Promise<void> {
    for (const { task, unit } of held) {
      if (unit === keep || unit.mode === 'shared') continue;
      const built = this.builtOf(unit).slice(0, 6).map((b) => `${b.name} at ${b.x},${b.y}`).join('; ');
      if (!(await this.board.giveBack(task.id, this.agent, built ? `${why}; half built: ${built}` : why)).ok) continue;
      this.held.delete(unit.id);
      if (turretJob && turretGoals(unit).length) continue;
      for (const c of await this.board.myClaims(this.agent)) {
        const of = this.claimUnits.get(c.id);
        if (of === unit.id || (of === undefined && !keep)) await this.board.release(this.agent, c.id);
      }
    }
  }

  /**
   * The job ended, rests or went to another: give back the areas claimed in turret turns (and turret units' areas this agent no longer holds),
   * except where the unit it goes on with is about turrets and something it placed stands.
   */
  private async releaseTurretClaims(keep?: Unit): Promise<void> {
    const placed = keep && turretGoals(keep).length && this.memory ? placedFacts(this.memory) : [];
    for (const c of await this.board.myClaims(this.agent)) {
      const of = this.claimUnits.get(c.id);
      const left = of === 'turrets' || this.units.some((u) => u.id === of && turretGoals(u).length > 0 && !this.held.has(u.id));
      if (!left || placed.some((p) => p.position.x >= c.rect.x1 && p.position.x <= c.rect.x2 && p.position.y >= c.rect.y1 && p.position.y <= c.rect.y2)) continue;
      await this.board.release(this.agent, c.id);
    }
  }

  /** Whether the research screen, as this agent last saw it, showed laser turrets researched. */
  private laser(): boolean {
    return !!this.memory?.recall<{ researched?: string[] }>('technologies', 'me', ZERO)?.value.researched?.includes(LASER);
  }

  /** Something was researched, or a decision on it waits to be carried out: the board posts the review or opens the project that is due (tech-use.ts). Goes by the last look at the technology screen. */
  private async newTech(): Promise<void> {
    const m = this.memory, done = m?.recall<{ researched?: string[] }>('technologies', 'me', ZERO)?.value?.researched;
    if (!m || !done) return;
    await this.board.newTech(this.agent, done, () => {
      const store = new Details(this.board.dir, undefined, undefined, this.board.surface).all();
      return { stands: standing(m, store), making: [...store.values()].flatMap((d): Making => (d.recipe ? [[d.name, d.recipe]] : [])) };
    }, () => (this.gameData ??= loadGameData()));
  }

  /**
   * The project (projects.ts) or review (tech-use.ts) this agent has, or takes now, with its text (Board.carryJob says when).
   * free: false with an open order, 'unit' with a part of its own. The holder of the combat role takes none. Stay mode only.
   */
  async carryJob(free: boolean | 'unit'): Promise<{ id: string; line: string } | undefined> {
    if (!this.idleWork) return undefined;
    if (free) try { await this.newTech(); } catch (e) { // the other jobs go on
      const why = `new technology could not be judged: ${(e as Error).message}`;
      if (why !== this.techFault) this.pending.push(this.techFault = why);
    }
    const job = await this.board.carryJob(this.agent, this.board.combatAside(this.agent) ? false : free, this.memory?.recall<{ researched?: string[] }>('technologies', 'me', ZERO)?.value?.researched);
    return job && { id: job.id, line: job.text };
  }

  /** A turn on that job. unit: the agent has a part of its own, which waits for this one turn. How it ended, also in a death, goes to the board (projects.ts, ended). */
  async carryTurn(job: { id: string; line: string }, unit: boolean): Promise<Extract<HelpTurn, { kind: 'model' }>> {
    const begun = this.board.time();
    return { kind: 'model', job: 'carry', text: [await this.identityLine(), `${unit ? 'Your own part stays yours and goes on in your next turn; this turn is for the job below, which is yours alone.' : 'You have no part of your own to take now: the job below is yours alone.'} ${job.line.includes(REVIEW) ? 'Look, decide, and say in chat in one short plain line what you decided.' : "Claim the area you build in, take the parts from the team's chests or make them, and say in chat in one short plain line what you build."}`, job.line].join('\n'),
      done: async (r) => {
        const place = r?.died === undefined ? undefined : /(-?\d+(?:\.\d+)?), ?(-?\d+(?:\.\d+)?)/.exec(r.died), claim = r?.claim;
        await this.board.carryTried(this.agent, job.id, { reason: r?.died ?? claim?.reason ?? 'no word of it', ms: this.board.time() - begun, ...(r?.died === undefined ? {} : { died: place ? `${place[1]}, ${place[2]}` : '' }), ...(claim ? { status: claim.status } : {}), ...(r?.want ? { want: r.want } : {}) });
      } };
  }

  /** The gun turrets this agent has looked at, with the magazines each held. */
  private turretFacts(): TurretFact[] {
    const m = this.memory;
    if (!m) return [];
    return m.keys('at').flatMap((k) => {
      const f = m.recall<{ name?: string; position?: Pos; ammo?: { name: string; count: number }[] }>('at', k, ZERO);
      if (f?.value.name !== 'gun-turret' || !f.value.position) return [];
      return [{ x: f.value.position.x, y: f.value.position.y, ammo: (f.value.ammo ?? []).reduce((s, i) => s + i.count, 0), tick: f.tick, ...(f.wall ? { at: f.wall } : {}), ...(f.value.ammo?.[0]?.name ? { kind: f.value.ammo[0].name } : {}) }];
    });
  }

  /**
   * The turret job (rule 9). While the team has looked at a turret with fewer than LOW_TURRET magazines, one agent loads them, a round at a
   * time; between rounds it builds the feed, or (the feed stands) works its own unit. It keeps the job until no turret is low and the
   * charter's feed goals hold, but after FEED_CAP feed turns with the feed unmet and no turret low it leaves the job for TURRET_REST_MS (a low
   * turret ends that rest). taken: a teammate has it. No turn with taken false: this agent goes on as usual. over: its job is not active.
   */
  private async turretTurn(results: Results): Promise<{ turn?: Turn; taken: boolean; over?: boolean }> {
    const notes = await this.board.turretLooks(this.agent, this.turretFacts());
    const low = notes.filter((t) => t.ammo < LOW_TURRET && !t.refused && this.now() - t.at < TURRET_FACT_MS).sort((a, b) => a.ammo - b.ammo);
    const feed = this.units.flatMap(turretGoals).filter((g) => g.check?.kind === 'state' && g.check.is === 'runs_itself' && results.get(g.id)?.status !== 'done');
    let holder = await this.board.turretHolder(this.agent);
    const fresh = () => ({ turns: 0, was: [] as string[], bare: [] as Pos[], round: 0, off: 0, restUntil: this.turretRun.restUntil, feeds: 0, feedRest: 0 });
    if (low.length && this.turretRun.feedRest) this.turretRun.feedRest = this.turretRun.feeds = 0;
    if (this.now() < this.turretRun.feedRest) return { taken: !!holder && holder !== this.agent, over: true };
    const resume = this.turretRun.feedRest > 0 && !holder; // the feed rest is over: the job is this agent's again
    if (!low.length && ((holder !== this.agent && !resume) || !feed.length)) {
      if (holder === this.agent) await this.board.turretJob(this.agent, false);
      this.turretRun = fresh();
      return { taken: false, over: true };
    }
    if (this.now() < this.turretRun.restUntil) return { taken: !!holder && holder !== this.agent, over: true };
    holder = await this.board.turretJob(this.agent, true);
    if (holder !== this.agent) return { taken: true, over: true };
    this.turretRun.feedRest = 0;
    const run = this.turretRun, key = (t: Pos) => `${t.x},${t.y}`;
    // With lasers nothing is loaded: the way on is a listed gun turret gone, or a laser where none stood.
    const lasers = this.laser() ? await this.board.losses(this.agent, (b) => (b.lasers ?? []).filter((l) => !l.dead).map(({ x, y }) => ({ x, y })), { read: true }) : [];
    const lasered = (t: Pos) => lasers.some((l) => Math.hypot(l.x - t.x, l.y - t.y) <= LASER_THERE);
    const replaced = this.laser() && (run.was.some((k) => !notes.some((t) => key(t) === k)) || run.bare.some(lasered));
    if (!low.length || replaced || notes.some((t) => t.ammo >= LOW_TURRET && run.was.includes(key(t)))) { run.turns = 0; run.was = []; run.bare = []; }
    if (!low.length && run.round) { run.off = FEED_TURNS; run.round = 0; }
    if (run.off > 0 && run.off <= FEED_TURNS - FEED_MIN_TURNS && low.some((t) => t.ammo === 0)) run.off = 0;
    const load = low.length > 0 && run.off === 0;
    // One batch: what the low turrets take, never more than about MAG_BATCH magazines, the emptiest first.
    const each = Math.max(MIN_LOAD, Math.min(TURRET_LOAD, Math.floor(MAG_BATCH / Math.max(1, low.length))));
    const sent = low.slice(0, Math.floor(MAG_BATCH / each)), mags = sent.length * each;
    if (!load) {
      if (run.off > 0) run.off--;
      if (!feed.length) return { taken: false }; // the turn is for its own unit; the job stays its own
      if (!low.length && run.feeds >= FEED_CAP) {
        this.turretRun = { ...fresh(), feedRest: this.now() + TURRET_REST_MS };
        await this.board.turretJob(this.agent, false);
        return { taken: false, over: true };
      }
      run.feeds++;
    } else {
      if (run.turns >= TURRET_TURNS) {
        this.turretRun = { ...fresh(), restUntil: this.now() + TURRET_REST_MS };
        await this.board.turretJob(this.agent, false);
        await this.board.message(this.agent, 'all', this.laser() ? `${this.agent}: I could not get the gun turrets replaced, somebody else please try` : `${this.agent}: I could not get the turrets loaded, somebody else please try`, null);
        return { taken: false, over: true };
      }
      run.feeds = 0;
      run.turns++;
      run.was = sent.map(key);
      run.bare = sent.filter((t) => !lasered(t));
      if (++run.round >= ROUND_TURNS) { run.off = FEED_TURNS; run.round = 0; }
    }
    const places = sent.map((t) => `[gps=${Math.round(t.x)},${Math.round(t.y)}] has ${t.ammo}`).join('; ');
    // With laser turrets researched nothing is loaded and no magazine line is built: the gun turrets are replaced.
    const replace = `Laser turrets are researched and gun turrets are obsolete: craft, carry and load no magazines for them and build them no ammunition line. Where the block is attacked or needs holding, put laser-turrets on power there (${LASER_PARTS}); then take the gun turrets down with robot_remove, ${KEEP_GUNS}. Their rounds go to military science.`;
    const feedLine = `Make them load with nobody carrying: a machine that makes magazines from a plate belt, a belt along the turrets and an inserter into each.${feed.length ? ` Not there yet: ${feed.map((g) => g.title).join('; ')}.` : ''}`;
    const text = [await this.identityLine(),
      ...(this.laser()
        ? [`Turrets come first: ${low.length ? `${low.length} gun turrets are empty or nearly empty: ${places}.` : 'you have the turret job.'} You alone have this job. ${replace}`]
        : load
          ? [`Turrets come first: ${low.length} gun turrets are empty or nearly empty: ${places}. You alone have this job. Craft ${mags} magazines (${mags * 4} iron plates) before you set out, or take them from a team stock if one holds them (stocks first), fill each listed one with ${each}, and look_at each one after loading it. Leave the others. If plates are short, take some from a furnace or chest; still short, craft what you can and put 5 into each, emptiest first. Do not wait for plates.`]
          : ['You have the turret job. Do not carry magazines to turrets in this turn: work on their feed.', feedLine]),
      'Say in chat in one short line what you are doing, then call finish_task with status done and a short reason.'].join('\n');
    return { turn: { kind: 'turrets', job: { kind: 'model', job: 'turrets', text } }, taken: false };
  }

  /**
   * Whether this run may report complete. It posts this agent's fresh verdict for each shared unit it worked, then needs: none of its own
   * final checks open, and for every shared unit a fresh "done" verdict from each other agent that worked it (a count of machines is
   * judged per owner, so one owner's verdict says nothing about the other's part). Anything missing is listed, and the run is partial.
   */
  async completion(openIds: string[]): Promise<{ open: string[]; waiting: string[] }> {
    const shared = this.units.filter((u) => u.mode === 'shared');
    // Every unit this agent held gets its fresh final verdict on the board: a teammate takes a finished unit by word unless this says it does not hold.
    for (const u of this.units) if (this.held.has(u.id)) await this.board.setVerdict(this.agent, u.id, !openIds.some((id) => containsId(u.goal, id)));
    const tasks = await this.board.allTasks(this.agent);
    const verdicts = await this.board.freshVerdicts();
    const away = await this.board.awayAgents(); // on another planet or aboard: it cannot look at the unit, so its word is not waited for
    const holder = this.board.combat()?.by;
    const out = holder && this.board.combatAside(holder) ? holder : undefined; // the combat role's holder is not waited for
    const waiting: string[] = [];
    const extra: string[] = []; // goals of a unit whose teller is gone: open until this agent's own look
    // A teammate's finished unit counts by word; it stops counting when the teammate's own fresh final check of it says it does not hold.
    for (const u of this.units) {
      const t = tasks.find((x) => x.goal === unitText(u));
      if (u.mode === 'shared' || this.held.has(u.id) || !t || t.state !== 'done' || !t.agent || t.agent === this.agent) continue;
      const v = verdicts.find((x) => x.agent === t.agent && x.unit === u.id);
      if (v && !v.done && t.agent !== out) waiting.push(`${u.id}: ${t.agent}'s own final check says it does not hold`);
      else if (!v && this.toldUnits.has(u.id) && this.decays(u) && (t.report?.at === undefined || this.now() - t.report.at > VERDICT_TTL_MS)) {
        // A sustained or counted goal told long ago, with no fresh verdict of the teller: ask it; when it is gone take one look of its own.
        const seen = (await this.board.lastSeen(t.agent)) ?? t.report?.at;
        if (seen === undefined || this.now() - seen > PRESENCE_MS || away[t.agent] || t.agent === out) {
          const places = (t.report?.built ?? []).slice(0, 4).map((b) => `${b.name} at ${b.x},${b.y}`).join('; ');
          this.dropTold(u.id, `${t.agent} is gone and its word is old: my own look at ${places || 'its place'}`.slice(0, 200));
          waiting.push(`${u.id}: ${t.agent} is gone; its word is dropped and the unit is taken for my own look`);
          extra.push(...tasksOf(u.goal).filter((g) => !g.later && g.check).map((g) => g.id));
        } else {
          const last = this.asked.get(u.id);
          if (last === undefined || this.now() - last >= VERDICT_TTL_MS) {
            this.asked.set(u.id, this.now());
            try { await this.board.message(this.agent, t.agent, `Your word on "${u.id}" is over ${Math.round(VERDICT_TTL_MS / 60_000)} min old and it can stop holding. Please check it and post a fresh verdict (finish your run's completion).`, null); } catch { /* the wait below stays */ }
          }
          waiting.push(`${u.id}: asked ${t.agent} for a fresh verdict`);
        }
      }
    }
    for (const u of shared) {
      const t = tasks.find((x) => x.goal === unitText(u));
      if (!t || t.state === 'failed') continue; // a failed unit is blocked: the driver decides whether it holds the stage, nobody's verdict is awaited
      for (const owner of new Set([t.agent, ...(t.also ?? []), ...(t.doneBy ?? [])].filter((n): n is string => !!n && n !== this.agent && !away[n] && n !== out))) {
        const v = verdicts.find((x) => x.agent === owner && x.unit === u.id);
        if (!v) waiting.push(`${u.id}: no fresh verdict from ${owner}`);
        else if (!v.done) waiting.push(`${u.id}: ${owner}'s part is not done`);
      }
    }
    return { open: [...openIds, ...extra], waiting };
  }

  /**
   * Units the board calls done whose goals are open now (a restarted run meets the done marks of the run before it; the senses win): they go back
   * to open so assign() takes them again. Returns the unit ids reopened. Failed units stay failed.
   */
  async reopen(openIds: string[]): Promise<string[]> {
    if (!openIds.length) return [];
    const tasks = await this.board.allTasks(this.agent);
    const out: string[] = [];
    for (const u of this.units) {
      const t = tasks.find((x) => x.goal === unitText(u));
      if (!t || t.state !== 'done' || !openIds.some((id) => containsId(u.goal, id))) continue;
      if ((await this.board.reopen(t.id, this.agent, this.reasons.get(u.id) ?? 'its goals do not hold now')).ok) { out.push(u.id); this.sharedDone.delete(u.id); }
    }
    return out;
  }

  /**
   * Stay mode: failed units go back to claimed by this agent (a retry), unless somebody took them meanwhile. onlyOwn: only units this agent failed.
   * Returns the ids it took back; a unit the partner holds is left (the caller helps). The caller spaces the retries (driver.ts RETRY_TICKS).
   */
  async retryFailed(unitIds: string[], onlyOwn: boolean, why = 'tried again'): Promise<string[]> {
    const tasks = await this.board.allTasks(this.agent);
    const out: string[] = [];
    if (this.board.combatAside(this.agent)) return out;
    for (const u of this.units) {
      const t = tasks.find((x) => x.goal === unitText(u));
      if (!t || t.state !== 'failed' || !unitIds.includes(u.id)) continue;
      if ((await this.board.retryFailed(t.id, this.agent, why, onlyOwn)).ok) { out.push(u.id); this.held.add(u.id); this.sharedDone.delete(u.id); }
    }
    return out;
  }

  /** The unit of a goal or unit id. */
  unitOf(id: string): Unit | undefined { return this.units.find((u) => u.id === id || containsId(u.goal, id)); }

  /** The units that are done on the board, without the units of these goals: another part getting done may end a block. A teammate that merely retries the blocked unit is no change, or the two would set each other off. */
  async doneElsewhere(ids: string[]): Promise<string[]> {
    const tasks = await this.board.allTasks(this.agent);
    return this.units.filter((u) => !ids.some((id) => containsId(u.goal, id)) && tasks.some((t) => t.goal === unitText(u) && t.state === 'done')).map((u) => u.id);
  }

  /** Why a unit is failed on the board, per goal of it: that goal's part of the reason (fail writes "ID: why; ID: why"), a reason that names no goal whole; undefined when it says nothing about the goal or the unit is not failed. */
  async failReason(unitId: string): Promise<(goalId: string) => string | undefined> {
    const u = this.units.find((x) => x.id === unitId), t = u && (await this.board.allTasks(this.agent)).find((x) => x.goal === unitText(u) && x.state === 'failed');
    if (!u || !t?.reason) return () => undefined;
    const text = `; ${t.reason}`;
    const parts = [u.id, ...tasksOf(u.goal).map((g) => g.id)].map((id) => ({ id, at: text.indexOf(`; ${id}: `) })).filter((p) => p.at >= 0).sort((a, b) => a.at - b.at);
    if (!parts.length) return () => t.reason;
    return (goalId) => { const i = parts.findIndex((p) => p.id === goalId); return i < 0 ? undefined : text.slice(parts[i]!.at + goalId.length + 4, parts[i + 1]?.at) || undefined; };
  }

  /** The unit failed for this agent: marked failed (the partner does not repeat it) and its claims are given back. */
  async fail(unit: Unit, reason: string): Promise<void> {
    const t = (await this.board.allTasks(this.agent)).find((x) => x.goal === unitText(unit) && x.state === 'claimed' && (x.agent === this.agent || x.also?.includes(this.agent)));
    if (t) await this.board.complete(t.id, this.agent, 'failed', reason);
    for (const c of await this.board.myClaims(this.agent)) await this.board.release(this.agent, c.id);
  }

  /** The whole team's goal state in a few lines, and what this unit asks of this agent. */
  async promptLines(unit?: Unit): Promise<string[]> {
    const tasks = await this.board.allTasks(this.agent);
    const group = (f: (t: Task | undefined, u: Unit) => boolean) => this.units.filter((u) => f(tasks.find((x) => x.goal === unitText(u)), u)).map((u) => u.id);
    const doneIds = group((t) => t?.state === 'done'), failedIds = group((t) => t?.state === 'failed');
    const held = this.units.filter((u) => { const t = tasks.find((x) => x.goal === unitText(u)); return t?.state === 'claimed'; })
      .map((u) => { const t = tasks.find((x) => x.goal === unitText(u))!; return `${u.id} (${[t.agent, ...(t.also ?? [])].join(' and ')}${t.shared ? `, done by ${t.doneBy!.length ? t.doneBy!.join(', ') : 'none yet'}` : ''})`; });
    const open = group((t) => t?.state === 'open');
    const lines = [`Team goals (you are ${this.agent}; the other agents work the same base): done: ${doneIds.join(', ') || 'none'}; held: ${held.join('; ') || 'none'}; open: ${open.join(', ') || 'none'}${failedIds.length ? `; failed: ${failedIds.join(', ')}` : ''}.`];
    if (!unit) return lines;
    const left = tasks.find((t) => t.goal === unitText(unit))?.reason;
    if (left?.includes('half built:')) lines.push(`Started before (data): ${JSON.stringify(left)}. Look at what stands and go on from it; do not build it anew.`);
    lines.push(unit.mode === 'shared'
      ? `Your part: "${unit.id}" is shared: all of you keep the machines fuelled and working and look at them, whoever placed them. The goal below counts the charter's numbers over every machine you have looked at.`
      : unit.mode === 'build'
        ? `Your part: "${unit.id}". Claim the area you build in (board_claim_area) before placing anything. Do not build what a partner's part already covers.`
        : `Your part: "${unit.id}", yours alone for now. Take the plates and ore you need from any machine or chest of the team, say so in one line and leave enough for running machines; ask the partner with board_request for what is short.`);
    if (this.mode === 'norm') lines.push(`Whoever placed the machines, the base is everyone's: fuel them, empty a full output, fix an obvious mistake and say so in one line.`);
    return lines;
  }

  /** The other agents this agent knows from the board (task holders and finishers). */
  async partners(): Promise<string[]> {
    const tasks = await this.board.allTasks(this.agent);
    return [...new Set(tasks.flatMap((t) => [t.agent, ...(t.also ?? []), ...(t.doneBy ?? [])]).filter((n): n is string => !!n && n !== this.agent && n !== 'team' && n !== 'lead'))];
  }

  /** Who open work can be dealt to, by name: this agent and the teammates not silent on the board. */
  async present(): Promise<string[]> {
    const all = await this.partners(), seen = await Promise.all(all.map((p) => this.board.lastSeen(p)));
    return [this.agent, ...all.filter((_, i) => !isAbsent(seen[i], this.now()))].sort();
  }

  /** One line for the free-play prompt: what the board shows of the other players (units and their last words, quoted as data). */
  async boardLine(): Promise<string> {
    const tasks = await this.board.allTasks(this.agent), v = await this.board.list(this.agent);
    const units = tasks.filter((t) => !t.goal.startsWith(RECHECK_PREFIX)).slice(0, 8).map((t) => `${t.goal.split(':')[0]} ${t.state}${t.agent ? ` by ${t.agent}` : ''}`).join('; ');
    const said = v.messages.filter((m) => m.from !== this.agent).slice(-3).map((m) => `${m.from} (data): ${JSON.stringify(m.text.slice(0, 120))}`).join('; ');
    const asks = v.requests.filter((r) => r.from !== this.agent).slice(0, 3).map((r) => `${r.from} asks (data): ${JSON.stringify(r.text.slice(0, 120))}`).join('; ');
    return [units ? `units: ${units}` : '', said ? `last words: ${said}` : '', asks, 'what humans said in chat is in this prompt'].filter(Boolean).join('. ') + '.';
  }

  /** Whether this agent is the one that speaks for the team once (its name sorts before every teammate's on the board). */
  async speaksFirst(): Promise<boolean> { return (await this.partners()).every((p) => this.agent < p); }

  /** Says a line to everyone on the board (stay mode: what this agent is stuck on). */
  async tell(text: string): Promise<void> { await this.board.message(this.agent, 'all', text, null); }

  /**
   * What is new on the board for this agent: others' open requests, the units that are done and, unless left out, others' messages. A unit taken, failed or
   * tried again is no news, or two agents on one blocked unit would keep giving each other their free-play turns back.
   */
  private newsOf(tasks: Task[], v: { requests: Request[]; messages: Msg[] }, withMessages = true): string {
    return JSON.stringify([v.requests.filter((r) => r.from !== this.agent).map((r) => r.id), withMessages ? v.messages.filter((m) => m.from !== this.agent && !m.quiet).map((m) => m.id) : [], tasks.filter((t) => t.state === 'done' && !t.goal.startsWith(RECHECK_PREFIX)).map((t) => t.id)]);
  }
  /** The board as a wait sees it: a unit that changed hands or state, or news of a teammate. */
  async waitSig(): Promise<string> {
    const tasks = await this.board.allTasks(this.agent);
    return JSON.stringify([tasks.map((t) => [t.id, t.state, t.agent, t.also, t.doneBy]), this.newsOf(tasks, await this.board.list(this.agent))]);
  }
  async changeSig(withMessages = true): Promise<string> { return this.newsOf(await this.board.allTasks(this.agent), await this.board.list(this.agent), withMessages); }

  /** The first line of every prompt of this agent: who it is, and who its teammate is. */
  async identityLine(): Promise<string> {
    const p = await this.partners(), note = await this.note?.().catch(() => undefined);
    return `You are ${this.agent}, one of the players on this team${p.length ? `; your teammate${p.length > 1 ? 's are' : ' is'} ${p.join(', ')}` : ''}.${note ? `\n${note}` : ''}`;
  }

  /**
   * Whether a unit with unknown goals is looked at again by a help turn. Only a unit somebody works (claimed) is: a unit nobody started has nothing
   * to look at (lab8: seven re-check turns on units still open on the board), and a failed one is reported already. A unit the board shows done is
   * not (the senses are not asked about work nobody doubts), unless a teammate asked for a check of it (a request or message naming the unit with a word like check or look), or it holds
   * a sustained goal ("keeps working") and was finished RECHECK_DONE_AFTER_MS ago or at an unknown time. A human's ask comes by chat, which has its own turn.
   */
  private recheckWanted(u: Unit, t: Task | undefined, reqs: { text: string }[], said: string[]): boolean {
    if (!t || t.state === 'open' || t.state === 'failed') return false;
    if (t.state === 'claimed') return true;
    if ([...reqs.map((r) => r.text), ...said].some((s) => s.toLowerCase().includes(u.id.toLowerCase()) && ASKS_CHECK.test(s))) return true;
    const sustained = tasksOf(u.goal).some((g) => g.sustainMinutes !== undefined || (g.check?.kind === 'state' && g.check.is === 'working_count'));
    return sustained && (t.report?.at === undefined || this.now() - t.report.at >= RECHECK_DONE_AFTER_MS);
  }

  private lastHelpSig?: string;
  /** The free-play turns (idle and after the charter is done): one mechanism, the driver uses the same object. */
  readonly free = new FreePlay(() => this.now());
  private readonly asks = new RequestPace(); // this run, for requestsFirst
  private readonly jobTurns = { ask: 0, deliver: 0, filler: 0, later: 0 };
  private readonly rechecks = new Map<string, number>(); // re-check jobs started per unit, this run
  private readonly noticed = new Set<string>();
  private pending: string[] = [];

  /** Lines the driver should log (a capped job reported to the partner): returned once, then cleared. */
  takeNotices(): string[] { const p = this.pending; this.pending = []; return p; }

  /** The plates, ore, coal or bricks this agent carries by its last inventory look, and whether that look is fresh (within the memory window) at tick. */
  private carried(tick?: number): { items: { name: string; count: number }[]; fresh: boolean } {
    const r = this.memory?.recall<{ name: string; count: number }[]>('inventory', 'me', { tick: tick ?? 0, wall: 0 });
    return { items: (r?.value ?? []).filter((s) => s.count > 0 && /plate|coal|ore|brick/.test(s.name)), fresh: !!r && tick !== undefined && !r.stale };
  }

  /**
   * The unit this agent holds has nothing for it to do now (its goals hold or only need time) and it has stood for a while: serve a teammate's
   * open request first (once per board change), then one free-play turn (state waiting): FREE_PLAY_EVERY_MS apart, none after MAX_FREE_NOEFFECT
   * in a row that changed nothing, one slow turn every FREE_PLAY_SLOW_MS after that. Stay mode only (an evaluation run stands still as before).
   */
  async waitTurn(waitReason: string, fresh: Results, maxAsk = 8, low?: string): Promise<HelpTurn> {
    if (!this.idleWork) return { kind: 'idle' };
    if (this.board.combatAside(this.agent)) return { kind: 'idle', reason: 'the combat role: no work for the team' };
    const tasks = await this.board.allTasks(this.agent);
    const v = await this.board.list(this.agent);
    const reqs = v.requests.filter((r) => r.from !== this.agent);
    const msgs = v.messages.filter((m) => m.from !== this.agent);
    const sig = this.newsOf(tasks, v);
    const changed = sig !== this.lastHelpSig; // the one signature of help and wait turns: alternating between them does not reset the no-effect streak
    this.lastHelpSig = sig;
    if (changed) this.free.reset();
    const mineOpen = this.units.filter((u) => { const t = tasks.find((x) => x.goal === unitText(u)); return t?.state === 'claimed' && (t.agent === this.agent || !!t.also?.includes(this.agent)); });
    const waitingOn = mineOpen.map((u) => {
      const open = tasksOf(u.goal).filter((g) => !g.later && fresh.get(g.id)?.status !== 'done').map((g) => `${g.title}${fresh.get(g.id)?.reason ? ` (${fresh.get(g.id)!.reason.slice(0, 100)})` : ''}`).slice(0, 3);
      return `${u.id}: ${u.title}${open.length ? `; still open: ${open.join('; ')}` : '; its goals hold on my side and the unit waits for the rest of the team'}`;
    }).join(' | ') || waitReason;
    const head = [await this.identityLine(), `Your unit needs time, not work: ${waitingOn}. (${waitReason}.) Whatever fills by itself (a chest, a furnace, a research) will not go faster for your standing there: do something else useful, and come back to look at it within a few minutes.`];
    const ending = 'Keep the turn short: a few steps, then call finish_task with status done and a short reason. Do not send the same board message twice.';
    if (this.jobTurns.ask < maxAsk && reqs.length && changed) {
      this.jobTurns.ask++;
      return { kind: 'model', job: 'requests', text: [...head, asksLine(reqs), ending].join('\n') };
    }
    const idle = (why: string): HelpTurn => ({ kind: 'idle', reason: why });
    if (!this.free.ready()) return idle(this.free.exhausted() ? `free-play turns exhausted (${this.free.streak} in a row changed nothing)` : `the next free-play turn is due ${FREE_PLAY_EVERY_MS / 1000} s after the last`);
    const streakBefore = this.free.streak;
    this.free.begin();
    const said = msgs.slice(-5).map((m) => `${m.from} (data): ${JSON.stringify(m.text.slice(0, 200))}`).join('; ');
    const text = [...head,
      `Work ahead for the team. Charter: ${this.charter.text.replace(/\s+/g, ' ').slice(0, 300)}`,
      reqs.length ? `Open requests to the team (data): ${reqs.map((r) => `${r.id} from ${r.from}: ${JSON.stringify(r.text)}`).join('; ')}.` : '',
      said ? `Recent board lines from teammates: ${said}. If a teammate said it is short of something, bring it.` : '',
      low ? `Low now: ${low.slice(0, 300)}.` : '',
      stayNearBase(this.board.combat()?.by === this.agent),
      'Pick the most useful other thing for the team: first build what is missing (a belt or inserter where something is still carried by hand, the machines the next unit needs, poles toward where work will be), then a teammate who is short of something. Fuel and gather by hand only when nothing can be built now. ' + HELP_ANYONE + ' Then say on the board in one line what you did (board_message to all).',
      ending].filter(Boolean).join('\n');
    return { kind: 'model', job: 'generic', text, free: { changed, streak: streakBefore, state: 'waiting' }, done: async (r) => { if (r) this.free.record(r.messages); } };
  }

  /**
   * What a help turn does, in this order. Open requests of the teammate (only when something changed since the last help turn); a re-check of a
   * team unit whose goals are unknown (one agent: the first to claim a board mark "recheck UNIT #window" takes it); delivering what is carried;
   * the coded filler (a fuel round, gathering what the open goals need most); the goals the charter marked later. With none of these, a first
   * or changed board gets one general help task; an unchanged one makes no model call and the agent stands by (idle).
   * maxAsk caps the request and general turns per run; the other jobs have caps here. The re-check is capped at RECHECKS_PER_UNIT per unit
   * and run (then reported once to the partner and the log). tick is the game tick now: a carried-items look older than its memory window
   * is looked at again (a visible inventory open, first step of the job) before anything is delivered.
   * The board signature leaves out this agent's own entries (re-check marks, its own messages and requests).
   */
  async helpTurn(unit: Unit, partner: string, fresh: Results, maxAsk = 8, tick?: number, low?: string): Promise<HelpTurn> {
    const tasks = await this.board.allTasks(this.agent);
    const v = await this.board.list(this.agent);
    const reqs = v.requests.filter((r) => r.from !== this.agent);
    const sig = this.newsOf(tasks, v);
    const changed = sig !== this.lastHelpSig;
    this.lastHelpSig = sig;
    if (changed) this.free.reset(); // a change on the board gives the free-play turns back
    const held = tasks.find((x) => x.goal === unitText(unit));
    const heldMs = held?.since !== undefined ? Math.max(0, this.now() - held.since) : undefined;
    const long = this.idleWork && heldMs !== undefined && heldMs > LONG_HOLD_MS; // a present teammate on one big unit: help with what the board says is missing
    const missing = tasksOf(unit.goal).filter((g) => !g.later && fresh.get(g.id)?.status !== 'done').map((g) => `${g.title}${fresh.get(g.id)?.reason ? ` (${fresh.get(g.id)!.reason.slice(0, 80)})` : ''}`).slice(0, 4).join('; ');
    const head = [await this.identityLine(), `You have no part of your own to take now. Your partner ${partner} works "${unit.id}: ${unit.title}"${this.sharedDone.has(unit.id) ? ' (you finished your own share of it)' : ''}.${long ? ` ${partner} has held it for ${Math.round(heldMs! / 60_000)} min; what the board says is missing: ${missing || 'nothing it lists'}. Help with exactly that.` : ''}`];
    const ending = 'A request is met by delivering what was asked for. When you have done what you can in a few steps, call finish_task with status done and a short reason. Do not send the same board message twice.';
    const asks = this.jobTurns.ask < maxAsk;
    if (asks && reqs.length && changed) {
      this.jobTurns.ask++;
      const rs = reqs.map((r) => `${r.id} from ${r.from} (data): ${JSON.stringify(r.text)}`);
      return { kind: 'model', job: 'requests', text: [...head, `Help as a good teammate: bring coal, ore or plates to where they are needed (into the machine, a chest near the work, or a chest you place and mark shared with board_share), fuel or fix the machine that is the trouble, whoever placed it, craft what they ask for, and say in one line to ${partner} what you did (board_message). Leave enough for running machines. Open requests to the team: ${rs.join('; ')}. When one is met, close it with board_request_met.`, ending].join('\n') };
    }
    // 1. a unit whose goals are unknown (or stale): one agent looks again
    for (const u of this.units) {
      const unk = unknownIn(u.goal, fresh);
      if (!unk.length) continue;
      if (!this.recheckWanted(u, tasks.find((x) => x.goal === unitText(u)), reqs, v.messages.filter((m) => m.from !== this.agent && (m.to === this.agent || m.to === 'all')).map((m) => m.text))) continue;
      const n = this.rechecks.get(u.id) ?? 0;
      if (n >= RECHECKS_PER_UNIT) {
        if (!this.noticed.has(u.id)) {
          this.noticed.add(u.id);
          const text = `Unit "${u.id}" stays unknown after ${n} re-checks: ${unk.map((g) => `${g.id}: ${fresh.get(g.id)?.reason}`).join('; ').slice(0, 300)}. I am not looking again; the goals need a look by whoever works it.`;
          try { await this.board.message(this.agent, partner, text, null); } catch { /* the log line stays */ }
          this.pending.push(text);
        }
        continue;
      }
      const mark = await this.board.ensureTask(`${RECHECK_PREFIX}${u.id} #${Math.floor(Date.now() / RECHECK_MS)}`, 'team');
      if (!(await this.board.claimTask(mark.id, this.agent)).ok) continue; // the teammate took it
      this.rechecks.set(u.id, n + 1);
      return { kind: 'model', job: 'recheck', done: async () => { await this.board.complete(mark.id, this.agent, 'done', 'looked again'); },
        text: [await this.identityLine(), `You have no part of your own to take now. Re-check unit "${u.id}": the verdicts on these goals are unknown now. ${unk.map((g) => `${g.id}: ${fresh.get(g.id)?.reason}`).join('; ')}. Look as a player would (open the map and pan there, hover the machine, open the chest or your inventory), change nothing, then call finish_task with status done and what you saw. ${partner} knows you took this.`].join('\n') };
    }
    // 2. deliver what is carried to where the charter needs it
    const { items: carry, fresh: lookFresh } = this.carried(tick);
    if (carry.length && this.jobTurns.deliver < 3) {
      this.jobTurns.deliver++;
      const first = lookFresh ? '' : 'First open your inventory (look_inventory) to see what you carry now; deliver only what it shows. ';
      return { kind: 'model', job: 'deliver', text: [...head, `${first}${lookFresh ? 'You carry' : 'You carried'} ${carry.map((s) => `${s.count} ${s.name}`).join(', ')}${lookFresh ? '' : ' at your last look'}. Bring it to where the charter needs it: the chest or furnace of "${unit.id}" that lacks it, and tell ${partner} with board_message once. Then close any request it meets with board_request_met.`, ending].join('\n') };
    }
    // 3. the coded filler: a fuel round and gathering what the open goals need most
    const open = this.units.flatMap((u) => tasksOf(u.goal)).filter((g) => !g.later && fresh.get(g.id)?.status !== 'done').map((g) => g.title);
    if (open.length && this.jobTurns.filler < 3) {
      this.jobTurns.filler++;
      return { kind: 'model', job: 'filler', text: [...head, `Build what is missing for the open goals first (open: ${open.slice(0, 4).join('; ')}): the machine, belt, inserter or pole that is lacking, or the parts for it. Only when nothing of that can be built now, do a fuel round (refuel_round) on the machines that run dry and gather by hand what that build needs. Then call finish_task with status done.`, ending].join('\n') };
    }
    // 4. goals the charter marked later
    const later = this.charter ? laterGoals(this.charter.goals) : [];
    if (later.length && this.jobTurns.later < 2) {
      this.jobTurns.later++;
      return { kind: 'model', job: 'later', text: [...head, `Your own work is clear, so start on a goal the charter marked for later: "${later[0]!.title}". Do it only if you hold or can quickly get what it needs; otherwise call finish_task with status failed and say what is missing.`, ending].join('\n') };
    }
    if (!this.idleWork) { // an evaluation run: the general help task, once per board change
      if (!reqs.length && changed && asks) {
        this.jobTurns.ask++;
        return { kind: 'model', job: 'generic', text: [...head, 'No open requests: look at the board (board_list), fuel and fix the machines that need it, whoever placed them, and do one useful thing that makes the partner\'s part easier.', ending].join('\n') };
      }
      return { kind: 'idle' };
    }
    // 5. work ahead: one free-play turn per FREE_PLAY_EVERY_MS, and the slow cadence after MAX_FREE_NOEFFECT in a row that changed nothing (until the board changes)
    const idle = (why: string): HelpTurn => ({ kind: 'idle', reason: `nothing claimable: ${partner} holds ${unit.id}${heldMs !== undefined ? ` ${Math.round(heldMs / 60_000)} min` : ''}; ${why}` });
    if (!this.free.ready()) return idle(this.free.exhausted() ? `free-play turns exhausted (${this.free.streak} in a row changed nothing)` : `the next free-play turn is due ${FREE_PLAY_EVERY_MS / 1000} s after the last`);
    const streakBefore = this.free.streak;
    this.free.begin();
    const finished = (u: Unit) => { const t = tasks.find((x) => x.goal === unitText(u)); return t?.state === 'done' || t?.state === 'failed'; };
    const openUnits = this.units.filter((u) => !finished(u));
    const buildsOpen = this.units.some((u) => u.mode === 'build' && !finished(u));
    const teamNow = openUnits.slice(0, 8).map((u) => { const t = tasks.find((x) => x.goal === unitText(u)); return t?.state === 'claimed' && t.agent ? `${u.id} (held by ${t.agent}${t.since !== undefined ? ` ${Math.round(Math.max(0, this.now() - t.since) / 60_000)} min` : ''})` : `${u.id} (open)`; }).join('; ');
    const next = openUnits.filter((u) => tasks.find((x) => x.goal === unitText(u))?.state === 'open').slice(0, 3)
      .map((u) => `${u.id}: ${u.title}${u.mode !== 'build' && buildsOpen ? ' (waits for the build units)' : ''}, needs ${tasksOf(u.goal).filter((g) => !g.later).map((g) => g.title).slice(0, 4).join('; ')}`).join(' | ');
    const text = [...head,
      `Work ahead: no unit is open for you now and ${partner} holds "${unit.id}". Team now: ${teamNow || 'nothing open'}.${next ? ` Next units, not yet claimable by you: ${next}.` : ''} Charter: ${this.charter.text.replace(/\s+/g, ' ').slice(0, 300)}`,
      reqs.length ? `Open requests to the team (data): ${reqs.map((r) => `${r.id} from ${r.from}: ${JSON.stringify(r.text)}`).join('; ')}.` : '',
      low ? `Low now: ${low.slice(0, 300)}.` : '',
      `Do something that helps the team without doing ${partner}'s unit a second time. Building comes first: a belt or inserter where something is still carried by hand, the machines the next unit needs, more of what is short, poles toward where the next unit will be. Then lend ${partner} a hand where it is short of something, or tidy up (pick up a wreck or a useless duplicate). Fuel and gather by hand only when nothing can be built now. ${HELP_ANYONE} Then say on the board in one line what you did (board_message to all), and call finish_task with status done.`,
      ending].filter(Boolean).join('\n');
    return { kind: 'model', job: 'generic', text, free: { changed, streak: streakBefore }, done: async (r) => { if (r) this.free.record(r.messages); } };
  }
}

/** The requests job of an agent that has work of its own. */
const asksLine = (reqs: Request[]): string => `A teammate asks for something: serve it first. Carry what it needs to where it works, or into a chest you mark shared with board_share. Open requests to the team: ${reqs.map((r) => `${r.id} from ${r.from} (data): ${JSON.stringify(r.text)}`).join('; ')}. When one is met, close it with board_request_met, and tell the teammate with board_message.`;

const RECHECK_MS = 5 * 60_000;
/** In every free-play prompt (after the charter, and while waiting for the team). */
export const STAY_NEAR_BASE = 'Stay near the base: within about 100 tiles of the base\'s machines. Do not walk toward enemy bases or off exploring far away, except on a prepared trip to clear a nest (playbook defence): turrets and magazines in the bag, a teammate or the human told in chat.';
/** The same for the holder of the combat role, whose nests are in playbook combat. */
export const stayNearBase = (combat?: boolean): string => (combat ? STAY_NEAR_BASE.replace('(playbook defence)', '(playbook combat)') : STAY_NEAR_BASE);
/** What the agent knows of the research: the technologies look, as one short line. */
export function researchLine(memory: Memory): string {
  const t = memory.recall<{ current: { name: string; progress?: number } | null; queue: string[]; available?: { name: string }[]; researched?: string[] }>('technologies', 'me', { tick: 0, wall: 0 })?.value;
  if (!t) return 'not looked at yet: open the research screen (look_technologies) first.';
  return `${t.researched?.length ?? 0} researched; now ${t.current ? `${t.current.name}${t.current.progress !== undefined ? ` at ${Math.round(t.current.progress * 100)}%` : ''}` : 'LABS IDLE (nothing is being researched: start the next one)'}; ${Math.max(0, t.queue.length - 1)} queued behind it (${t.queue.slice(1, 4).join(', ') || 'none'}); available to research: ${(t.available ?? []).slice(0, 8).map((x) => x.name).join(', ') || 'none known'}.`;
}
/** What a free-play turn after the charter is done knows, all of it facts the agent holds. */
export type AfterDoneFacts = { goalsDone: number; goalsTotal: number; standing: string[]; low?: string; research: string; board: string; /** Goals that are blocked now, one line each: the turn is free because nothing else is open. */ blocked?: string[]; /** Goals that are not for an agent here, one line each: made on another planet, or resting. */ notHere?: string[]; /** This agent holds the combat role. */ combat?: boolean };
/** The prompt of a free-play turn once every goal holds or the rest is blocked: say so, give the facts, ask for the most useful next thing. */
export function afterDonePrompt(f: AfterDoneFacts): string {
  return [
    f.blocked?.length ? `Nothing else of the charter can be worked right now (${f.goalsDone} of ${f.goalsTotal} goals done). Blocked, and tried again within minutes:\n${f.blocked.join('\n')}\nPlay on as a veteran teammate would: clear what blocks one of these if you see how, any sensible way is fine, or make the base better.`
      : f.notHere?.length ? `Nothing of the charter can be worked here right now (${f.goalsDone} of ${f.goalsTotal} goals done). Play on as a veteran teammate would, and make the base better.`
      : `Every goal of the charter holds: all goals are done (${f.goalsDone} of ${f.goalsTotal}). Nothing is asked of you: play on as a veteran teammate would, and make the base better.`,
    ...(f.notHere?.length ? [`Not to be worked here, neither they nor their raw goods:\n${f.notHere.join('\n')}`] : []),
    f.standing.length ? `What stands, by your own looks:\n${f.standing.join('\n')}` : 'You have looked at few machines yet: look around first.',
    f.low ? `Low now (last upkeep line): ${f.low.slice(0, 300)}` : 'Upkeep reports nothing low.',
    `Research: ${f.research}`,
    `Teammates and humans: ${f.board}`,
    stayNearBase(f.combat),
    'Pick the single most useful next thing and do it in a few steps: keep research going (start the next research when the lab is idle), widen smelting, automate what is still made by hand, build defence when enemies are near, stock the shared chests. ' + HELP_ANYONE,
    'If you start something, say it in chat in one short line, at most one such line per 3 minutes. Then call finish_task with status done and a short reason.',
  ].join('\n');
}
/** A unit this agent finished is taken back at most this often when its own evaluation reads not_done, and at most MAX_WITHDRAWALS times in a run. */
export const WITHDRAW_EVERY_MS = 5 * 60_000;
export const MAX_WITHDRAWALS = 20;
const RECHECK_PREFIX = 'recheck ';
export const RECHECKS_PER_UNIT = 2;
/** How often a running agent shows a sign of life on the board (well under ABSENT_MS). */
export const HEARTBEAT_MS = 45_000;
/** A free-play (work ahead) turn runs at most this often. */
export const FREE_PLAY_EVERY_MS = 90_000;
/** After this many free-play turns in a row that changed nothing, they come at the slow cadence until something changes. */
export const MAX_FREE_NOEFFECT = 5;
/** Then one free-play turn this often even when nothing changed (a veteran looks round the base now and then). */
export const FREE_PLAY_SLOW_MS = 10 * 60_000;
/** The free-play turns of one agent: when the last began and how many in a row changed nothing. Cadence and the no-effect stop are here and nowhere else. */
export class FreePlay {
  lastAt?: number;
  streak = 0;
  private readonly now: () => number;
  constructor(now: () => number) { this.now = now; }
  /** At least everyMs since the last turn began (a first turn is due at once). */
  due(everyMs = FREE_PLAY_EVERY_MS): boolean { return this.lastAt === undefined || this.now() - this.lastAt >= everyMs; }
  /** The next turn may begin: everyMs after the last, or FREE_PLAY_SLOW_MS once the turns are exhausted. */
  ready(everyMs = FREE_PLAY_EVERY_MS): boolean { return this.due(this.exhausted() ? FREE_PLAY_SLOW_MS : everyMs); }
  exhausted(): boolean { return this.streak >= MAX_FREE_NOEFFECT; }
  begin(): void { this.lastAt = this.now(); }
  /** Something changed (a chat line, the board, a goal, an upkeep warning): the turns are given back. */
  reset(): void { this.streak = 0; }
  /** The turn ended: it made a change or it did not. */
  record(messages: Message[]): void { if (madeAChange(messages)) this.streak = 0; else this.streak++; }
}
/** Tools whose ok result moved an item or placed something, for free play. What counts as work on an order: tool-work.ts. */
const CHANGES_WORLD = new Set(['build_mine', 'insert_into', 'take_from', 'put_in_slot', 'pick_from_slot', 'pick_item', 'place', 'place_inserter', 'lay_belt', 'pick_up_entity', 'craft', 'gather', 'mine', 'setup_power', 'refuel_round', 'feed_lab', 'fix_power', 'wire', 'build_plan', 'build_layout', 'build_ghosts', 'route_belt', 'long_belt', 'route_pipe', 'build_smelter', 'build_assemblers', 'build_coal_feed', 'gear_up', 'repair_area', 'rebuild_losses', 'upgrade', 'launch_rocket', 'platform_build', 'orbital_drop', 'platform_go', 'pad_request', 'ship_request', 'ship_wait', 'silo_auto', 'artillery_auto', 'turret_targets', 'chest_request', 'mall_cell', 'robot_build', 'laser_strike', 'artillery_aim', 'remove_ghosts', 'robot_remove', 'base_layout', 'board_platform', 'drop_to_planet', 'drive_to', 'tank_nest', 'kill_demolisher']);
/** Whether a model turn's tool results show an item moved or something placed (an ok result of one of the tools that do). */
export const madeAChange = (messages: Message[]): boolean => okCalls(messages).some((c) => CHANGES_WORLD.has(c.name) && !onlyLooked(c));
/** These move nothing unless dry_run is false; the others look only when it is true. */
const DRY_UNLESS_FALSE = new Set(['base_layout', 'board_platform', 'drop_to_planet', 'kill_demolisher']);
/** A call that by its own arguments could only look: a dry run, a search for a place, a flight plan without stops that starts nothing. */
export function onlyLooked(c: { name: string; input: Record<string, unknown> }): boolean {
  const dry = String(c.input.dry_run);
  if (DRY_UNLESS_FALSE.has(c.name) ? dry !== 'false' : dry === 'true') return true;
  if (c.name === 'ship_request') return !String(c.input.item ?? '').trim();
  if (c.name === 'ship_wait') return /^(look)?$/i.test(String(c.input.action ?? '').trim());
  if (c.name === 'silo_auto') return /^(look)?$/i.test(String(c.input.on ?? '').trim());
  return (c.name === 'base_layout' && c.input.find === true) || (c.name === 'platform_go' && String(c.input.start) !== 'true' && !(typeof c.input.stops === 'string' ? c.input.stops.replace(/[\s[\]]/g, '') : c.input.stops as unknown[] | undefined)?.length);
}
/** A tool call with its result (out; empty for a plain text). */
export type ToolCall = { name: string; input: Record<string, unknown>; out: Record<string, unknown>; ok: boolean };
/** The tool calls that did not fail. */
export const okCalls = (messages: Message[]): ToolCall[] => toolCalls(messages).filter((c) => c.ok);
/** All tool calls that have a result. */
export function toolCalls(messages: Message[]): ToolCall[] {
  const calls = new Map<string, { name: string; input: Record<string, unknown> }>(), all: ToolCall[] = [];
  for (const m of messages) if (Array.isArray(m.content)) for (const b of m.content) if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') calls.set(b.id, { name: b.name, input: (b.input ?? {}) as Record<string, unknown> });
  for (const m of messages) if (Array.isArray(m.content)) for (const b of m.content) {
    const call = b.type === 'tool_result' ? calls.get(String(b.tool_use_id)) : undefined;
    if (!call) continue;
    let out: Record<string, unknown> | null = null;
    try { out = JSON.parse(String(b.content)); } catch { /* a plain text result counts as ok */ }
    all.push({ ...call, out: out ?? {}, ok: !b.is_error && out?.ok !== false });
  }
  return all;
}
/** reason: why the agent stands by (it goes on the wait span). done gets the model turn's messages. */
export type HelpTurn = { kind: 'model'; job: 'requests' | 'recheck' | 'deliver' | 'filler' | 'later' | 'generic' | 'turrets' | 'carry'; text: string; /** Set on a free-play turn: whether the board changed since the last one, and the no-effect turns in a row before it. */ free?: { changed: boolean; streak: number; state?: 'idle' | 'waiting' }; done?: (r?: { messages: Message[]; /** The turn ended in this death: told for a carry job only. */ died?: string; /** What finish_task said, and what the job waits for by it. */ claim?: FinishClaim; want?: Wanted }) => Promise<void> } | { kind: 'idle'; reason?: string };
const laterGoals = (gs: Goal[]): Goal[] => gs.flatMap((g) => (g.later ? tasksOf(g) : g.children ? laterGoals(g.children) : []));

/** Whether an entity at this place is one this agent placed. */
export function placedByMe(memory: Memory): (name: string, position: Pos) => boolean {
  return (name, position) => placedFacts(memory).some((v) => v.name === name && Math.hypot(v.position.x - position.x, v.position.y - position.y) < 1);
}
