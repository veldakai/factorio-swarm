// One model turn, the same for every kind: the span of its kind, the filler's focus, the fuel upkeep before each step, the stop on a kill, a
// death or a takeover, and the count of cost, tasks and steps. modelTurn is the only caller of the task runner, and says in one word how the
// turn ended. The death wait and the back-off of a model that does not answer are part of the turn: when it returns, the agent can act again.
import { whenDue } from './when-due.ts';
import type { FinishClaim, Outcome, StopCause } from './loop.ts';
import type { Message } from './model.ts';
import type { Attrs, Span, Tracer } from './trace.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { Check, Goal } from './goals.ts';
import type { Focus } from './filler.ts';
import { ORDER_STOP, type Upkeep, type WatchSpec } from './upkeep.ts';
import type { Waiter } from './wait.ts';
import { DEATH_SLICE_MS, type DeathFact, type DeathWatch } from './death.ts';
import { MODEL_BACK_LINE, MODEL_DOWN_LINE, MODEL_SPENT_LINE, planSpentLine, WAITING_RESPAWN_LINE } from './chat-words.ts';
import { PLAN_STOP } from '../../rig/src/plan-limit.ts';

/** Stay mode, the model does not answer: waits before the next try (the last one repeats), and how long without a successful call before the run ends. */
export const MODEL_BACKOFF_MS = [30_000, 60_000, 120_000];
export const MODEL_DOWN_MAX_MS = 15 * 60_000;
/** Stay mode: the wait after a refused call, and the one before a spent hourly budget is looked at again. */
export const REFUSAL_WAIT_MS = 30_000;
export const BUDGET_WAIT_MS = 120_000;
/** Lines the play supervisor reads from the agent's output (rig/src/play.ts modelLine). */
export const MODEL_DOWN_MARK = 'swarm-model down ';
export const MODEL_UP_MARK = 'swarm-model up';
/** The task runners that have made a step in this process. The runner outlives a change of stage, a Turns does not. */
const stepped = new WeakSet<RunOne>();
/** The takeover check after a tool runs at most this often. */
const LOST_CHECK_MS = 10_000;

/** Runs one task for this goal text. It must open its task span through the tracer it is given. */
export type RunOne = (goal: string, tracer: Tracer, hooks: TaskHooks) => Promise<Outcome>;
/** Passed to runTask as afterTool: after each look the driver evaluates the charter, latches what is done, and stops the task when its goal is. */
export type TaskHooks = {
  afterTool(tool: string): Promise<'stop' | void>;
  /** Called before each model step: the fuel upkeep rung. A line it returns is shown to the model. */
  beforeStep?(signal?: AbortSignal): Promise<string | undefined>;
  /** A line means the orders changed and the task ends (agent/src/order-watch.ts). */
  ordered?(): Promise<string | undefined>;
  /** Called before finish_task ends the task: a line it returns refuses the call, and the task goes on. */
  finish?(claim: FinishClaim, maxSteps: number): string | undefined;
};

/** work, look, final and unblock are about a goal; the others fill a time without one. */
export type TurnKind = 'work' | 'look' | 'final' | 'unblock' | 'help' | 'wait_work' | 'wake' | 'stand_by' | 'stuck_chat';
/** The span a turn is wrapped in; a goal turn has only the task span the runner opens. */
/** How often a fuel round looks whether somebody wrote in chat or an urgent order came. */
const UPKEEP_CHAT_MS = 1000;
/** Within a task the upkeep runs before the first step, then this long after the last time, unless a watch round is wanted. */
export const UPKEEP_STEP_MS = 30_000;
/** An upkeep step slower than this is written to the trace, report or none. */
const TRIP_MS = 2000;
const SPAN: Partial<Record<TurnKind, string>> = { help: 'team_help', wait_work: 'team_help', wake: 'team_wake', stand_by: 'stand_by', stuck_chat: 'stuck_chat' };

/** The goal a turn is about. */
export type TurnGoal = {
  /** Evaluates now and says whether what the turn works on holds. */
  holds(): Promise<boolean>;
  /** The machines of a sustained working goal, for the watch round. */
  watch(): Promise<WatchSpec | undefined>;
  /** The checks of the open goals, for what a wait_until may be filled with. */
  checks(): Check[];
};
/** The machines a sustained working goal names, from Memory (hover and placement facts), for the watch round. */
export function watchSpec(memory: Memory, goals: Goal[], tick: number): WatchSpec | undefined {
  const g = goals.find((x) => x.sustainMinutes && x.check?.kind === 'state' && x.check.is === 'working_count');
  const c = g?.check;
  if (!g || c?.kind !== 'state' || c.is !== 'working_count') return undefined;
  const machines: { name: string; position: Pos }[] = [];
  for (const kind of ['at', 'placed']) for (const key of memory.keys(kind)) {
    const v = memory.recall<{ name?: string; position?: Pos }>(kind, key, { tick, wall: 0 })?.value;
    if (v?.name === c.entity && v.position && !machines.some((m) => Math.hypot(m.position.x - v.position!.x, m.position.y - v.position!.y) < 0.5)) machines.push({ name: v.name, position: v.position });
  }
  return { goal: g.id, entity: c.entity, sustainMinutes: g.sustainMinutes!, machines };
}
export type TurnOptions = {
  goal?: TurnGoal;
  /** Attributes of the turn's own span. */
  attributes?: Attrs;
  /** A free-play turn: a free_play span with these. */
  free?: { state: string; changed: boolean; streak: number };
  /** Whether a teammate took over the unit this turn works: the line that says so. */
  lost?: () => Promise<string | undefined>;
  ordered?: () => Promise<string | undefined>;
  /** Whether finish_task is refused (TaskHooks.finish), with the step it is called in. */
  finish?: (claim: FinishClaim, step: number, maxSteps: number) => string | undefined;
};

export type TurnResult = { steps: number; messages: Message[] } & (
  /** The task ended by itself or because its goal holds; text is the model's last word. */
  | { kind: 'done'; text: string }
  /** The model called finish_task. */
  | { kind: 'claim'; claim: FinishClaim }
  /** The turn used up its steps, or in stay mode its time, or its call was refused: an attempt that failed. */
  | { kind: 'capped'; reason: StopCause; detail: string }
  /** Stay mode: one tool did not finish: an attempt that failed. */
  | { kind: 'tool_timeout'; reason: StopCause; detail: string }
  /** The character died and stands again: no attempt. */
  | { kind: 'died'; why: string }
  /** A teammate has the unit now: no attempt, no claim. */
  | { kind: 'lost'; why: string }
  /** Stay mode: the model did not answer or the hourly budget was spent, and the wait for it is over: no attempt, ask again. */
  | { kind: 'model_down' }
  /** The owner's orders changed: no attempt, no claim; why is the line for the next task. */
  | { kind: 'ordered'; why: string }
  /** The run cannot go on. In stay mode: no answer for MODEL_DOWN_MAX_MS, a model error at the first step of the process (credentials), no respawn, an interruption. Without stay also the spend cap, a refusal, any model error and a time limit. */
  | { kind: 'budget' | 'stopped'; reason: StopCause; detail: string }
  /** The run is over meanwhile. */
  | { kind: 'killed' });
/** The turn ran its course, whatever came of it: a free turn of this kind counts as one with or without effect. */
export const ranItsCourse = (r: TurnResult): boolean => r.kind === 'done' || r.kind === 'claim' || r.kind === 'capped' || r.kind === 'tool_timeout';

type UpkeepAsk = { boundary: boolean; signal?: AbortSignal; /** Offers a watch round for it. */ goal?: TurnGoal; /** The caller hands the line to the model. */ read?: boolean; /** A line from it ends the round like a chat line does. */ ordered?: () => Promise<string | undefined> };
export type TurnDeps = {
  agent: string;
  runOne: RunOne;
  tracer: Tracer;
  /** The span of the run: every span without a parent hangs under it. */
  parent: Span;
  stay: boolean;
  killed: () => boolean;
  signal?: AbortSignal;
  waiter: Waiter;
  upkeep?: Upkeep;
  /** An urgent order waits for this agent: no upkeep starts, and one under way stops. Not while the model is waited for. */
  urgent?(): Promise<boolean>;
  filler?: { setFocus(f: (() => Promise<Focus | undefined>) | undefined): void };
  death?: DeathWatch;
  /** One line to the players. */
  say: (line: string) => Promise<void>;
  chat?: () => Promise<boolean>;
  /** A line for the supervisor, on standard output. */
  report?: (line: string) => void;
};

export class Turns {
  tasks = 0;
  steps = 0;
  /** Tasks that ended at their step cap. */
  capped = 0;
  upkeepRounds = 0;
  watchRounds = 0;
  /** When the last model turn ended. */
  lastAt = Date.now();
  /** The last line of the upkeep rung (what runs low), for the free-play prompt. */
  low?: string;
  /** A reminder that came in a wait, where nothing reads it: the next model step tells it. */
  private reminder?: string;
  /** Given to the runner: its spans hang under the run, and the cost of the calls in flight is read off them (a task that is killed never returns its total). */
  readonly tracer: Tracer;
  private readonly d: TurnDeps;
  private cost = 0;
  private inflight = 0;
  private death?: DeathFact;
  /** The model does not answer: how long it was waited for, the step of the back-off, and whether a waiting chat line has cut one wait short already. */
  private down?: { ms: number; step: number; chatTried: boolean; /** The supervisor was told that calls work again. */ up?: boolean };
  /** The hourly budget is spent, and the players were told. */
  private spent = false;
  /** Waiting for a model that gives no answer or has no budget: no order can be taken meanwhile, so none holds the upkeep back. */
  private away = false;

  constructor(d: TurnDeps) {
    this.d = d;
    this.tracer = { startSpan: (name, opts) => {
      const s = d.tracer.startSpan(name, { ...opts, parent: opts?.parent ?? d.parent });
      if (!name.startsWith('chat ')) return s;
      return { traceId: s.traceId, spanId: s.spanId, setStatus: (c, m) => s.setStatus(c, m), end: () => s.end(),
        setAttributes: (a) => { if (typeof a['swarm.cost_usd'] === 'number') { this.inflight += a['swarm.cost_usd']; this.answered(); } s.setAttributes(a); } };
    }, ...(d.tracer.record ? { record: d.tracer.record } : {}) };
  }

  /** What the run cost so far, the task in flight included. */
  get costUsd(): number { return this.cost + this.inflight; }
  /** A cost that is no turn (the planner). */
  addCost(usd: number): void { this.cost += usd; }

  async modelTurn(kind: TurnKind, text: string, o: TurnOptions = {}): Promise<TurnResult> {
    const { d } = this, name = SPAN[kind];
    const span = name ? d.tracer.startSpan(name, { parent: d.parent, attributes: o.attributes }) : undefined;
    const free = o.free && d.tracer.startSpan('free_play', { parent: span ?? d.parent, attributes: { 'swarm.free_play_state': o.free.state, 'swarm.free_play_changed': o.free.changed, 'swarm.free_play_streak': o.free.streak } });
    const { goal } = o;
    d.filler?.setFocus(goal && (async () => {
      const watch = await goal.watch();
      return { checks: goal.checks(), ...(watch ? { watch: { machines: watch.machines } } : {}), upkeep: (s) => this.upkeep({ boundary: true, signal: s.signal, goal: s.watch ? goal : undefined, read: true }), tracer: this.tracer };
    }));
    let stepSignal: AbortSignal | undefined;
    let step = 0, lost: string | undefined, lostAt = 0;
    const askLost = async (): Promise<void> => { lostAt = Date.now(); try { lost ??= await o.lost?.(); } catch { /* no verdict either way: the next tool asks again */ } };
    this.inflight = 0;
    // With machines to watch every step asks: the upkeep spaces the watch rounds itself, by game ticks.
    const stepUpkeep = whenDue({ everyMs: (watching) => (watching ? 0 : UPKEEP_STEP_MS), key: async () => !!(await goal?.watch())?.machines.length, run: async () => (await this.upkeep({ boundary: step === 1, signal: stepSignal, goal, read: true, ...(o.ordered ? { ordered: o.ordered } : {}) }))?.line });
    const out = await d.runOne(text, this.tracer, {
      ...(o.ordered ? { ordered: o.ordered } : {}),
      ...(o.finish ? { finish: (claim, maxSteps) => o.finish!(claim, step, maxSteps) } : {}),
      beforeStep: async (signal) => {
        const held = this.reminder;
        this.reminder = undefined;
        step++;
        stepSignal = signal;
        const line = await stepUpkeep();
        return [held, line].filter(Boolean).join(' ') || undefined;
      },
      afterTool: async (tool) => {
        if (d.killed() || await this.deadNow()) return 'stop';
        if (Date.now() - lostAt >= LOST_CHECK_MS) await askLost();
        if (lost) return 'stop'; // no finish_task for a unit that is another agent's
        if (goal && tool.startsWith('look_') && await goal.holds()) return 'stop'; // only a look adds a fact
      },
    });
    free?.end();
    span?.end();
    this.cost += out.costUsd; // also when killed meanwhile: the task did return its total
    this.inflight = 0;
    this.tasks++;
    this.steps += out.steps;
    const first = out.steps <= 1 && !stepped.has(d.runOne); // the first step of the process
    if (out.steps) stepped.add(d.runOne);
    this.lastAt = Date.now();
    d.waiter.stood = 0;
    if (!d.killed()) await askLost();
    return { steps: out.steps, messages: out.messages ?? [], ...await this.ending(out, lost, first) };
  }

  /** How the turn ended. A death and, in stay mode, a refusal, a spent budget and a model that is down are waited out here. first: this was the first step of the process. */
  private async ending(out: Outcome, lost: string | undefined, first: boolean): Promise<Ending> {
    const { d } = this;
    const limit = out.kind === 'stopped' && (out.reason === 'max_steps' || (d.stay && (out.reason === 'task_limit' || out.reason === 'tool_timeout')));
    if ((this.down || this.spent) && (out.kind === 'done' || limit)) { this.answered(); this.down = undefined; this.spent = false; await d.say(MODEL_BACK_LINE); }
    if (out.kind === 'stopped' && out.reason === 'max_steps') this.capped++;
    const dead = await this.recover();
    if (d.killed()) return { kind: 'killed' };
    if (dead && !dead.ok) return { kind: 'stopped', reason: 'interrupted', detail: dead.why };
    if (lost) return { kind: 'lost', why: lost };
    if (dead) return { kind: 'died', why: dead.why };
    if (out.kind === 'done') return out.claim ? { kind: 'claim', claim: out.claim } : { kind: 'done', text: out.text };
    const { reason, detail } = out;
    if (reason === 'order') return { kind: 'ordered', why: detail };
    if (limit) return { kind: reason === 'tool_timeout' ? 'tool_timeout' : 'capped', reason, detail };
    if (d.stay) {
      if (reason === 'refusal') {
        const w = await d.waiter.waitFor({ reason: `the model refused (${detail})`, maxMs: REFUSAL_WAIT_MS, wakeOn: ['chat'] });
        return w.woke === 'killed' ? { kind: 'killed' } : { kind: 'capped', reason, detail };
      }
      if (reason === 'budget') return this.broke(detail, out.resumeAtMs);
      if (reason === 'model_down' || (reason === 'model_error' && !first)) return this.outage(detail); // bad credentials still fail loudly at the start
    }
    return { kind: reason === 'budget' ? 'budget' : 'stopped', reason, detail };
  }

  /** A model call came back: status stops saying "model failing" now, not when the turn ends. */
  private answered(): void { if (this.down && !this.down.up) { this.down.up = true; this.report(MODEL_UP_MARK); } }

  private report(line: string): void { (this.d.report ?? console.log)(line); }

  /**
   * Stay mode, the model gave no answer: says so once in chat and waits 30 s, 60 s, then 120 s each time, with the upkeep running. The next turn is the
   * try itself (there is no probe call). A chat line that comes in ends the wait at once; one that was waiting already does so once per outage, or the
   * same unanswered line would end every wait. After MODEL_DOWN_MAX_MS of waiting (a paused session does not count) the run ends.
   */
  private async outage(detail: string): Promise<Ending> {
    const { d } = this;
    this.report(MODEL_DOWN_MARK + JSON.stringify({ error: detail.slice(0, 200) })); // each failure: the supervisor keeps when it began
    if (!this.down) { this.down = { ms: 0, step: 0, chatTried: false }; await d.say(MODEL_DOWN_LINE); }
    const { down } = this;
    down.up = false;
    if (down.ms >= MODEL_DOWN_MAX_MS) return { kind: 'stopped', reason: 'model_down', detail };
    const deaf = down.chatTried && await d.chat?.().catch(() => false);
    const w = await this.waitModel({ reason: `the model does not answer (${detail})`, maxMs: MODEL_BACKOFF_MS[Math.min(down.step++, MODEL_BACKOFF_MS.length - 1)]!, wakeOn: deaf ? [] : ['chat'] });
    down.ms += w.ms;
    if (w.woke === 'chat') down.chatTried = true;
    return { kind: w.woke === 'killed' ? 'killed' : 'model_down' };
  }

  /**
   * Stay mode, the hourly budget is spent or the plan has no room: says so once in chat and waits, with the upkeep running, for as long as it takes. Chat does not end the wait:
   * nothing could answer it. The line stays unread (the budget is checked before the chat is polled), so the first turn after the outage has it.
   */
  private async broke(detail: string, untilMs: number | undefined): Promise<Ending> {
    const { d } = this, plan = detail.startsWith(PLAN_STOP);
    if (!this.spent) { this.spent = true; await d.say(plan && untilMs !== undefined ? planSpentLine(untilMs) : MODEL_SPENT_LINE); }
    const w = await this.waitModel({ reason: `${plan ? 'the plan has no room' : 'the hourly budget is spent'} (${detail})`, maxMs: BUDGET_WAIT_MS, wakeOn: [] });
    return { kind: w.woke === 'killed' ? 'killed' : 'model_down' };
  }

  /** A wait for the model itself. */
  private async waitModel(o: Parameters<Waiter['waitFor']>[0]): ReturnType<Waiter['waitFor']> {
    this.away = true;
    try { return await this.d.waiter.waitFor(o); } finally { this.away = false; }
  }

  /** The coded work: before a model step, in a wait, as a filler of wait_until. The line is what the model is told; never throws. */
  async upkeep(s: UpkeepAsk): Promise<{ line: string; ran: boolean; ok: boolean } | undefined> {
    const first = this.d.killed() ? undefined : await this.d.upkeep?.first?.().catch(() => undefined); // also under an urgent order, which holds back the rest
    const r = await this.round(s);
    if (!first) return r;
    if (!s.read) { this.reminder = [first, this.reminder].filter(Boolean).join(' '); return r; }
    return r ? { ...r, line: `${first} ${r.line}` } : { line: first, ran: true, ok: true };
  }

  private async round(s: UpkeepAsk): Promise<{ line: string; ran: boolean; ok: boolean } | undefined> {
    const { d } = this;
    const urgent = async (): Promise<boolean> => !this.away && !!(await d.urgent?.().catch(() => false));
    if (!d.upkeep || d.killed() || await urgent() || await s.ordered?.()) return undefined;
    // A chat line that comes in during the round ends it: the person is answered first, the rest is fuelled at the next round. One that waited before the round is not counted (nothing may starve the machines).
    const heard = new AbortController(), before = d.chat ? await d.chat().catch(() => true) : true;
    const chat = before ? undefined : d.chat;
    // The round ends at its next safe point (between two chests or machines): input still passes, so hand and windows are left clean.
    const listen = async (): Promise<void> => {
      if (d.upkeep?.fleeing?.()) return; // asked again in a second: the body does not stop in the open
      if (await urgent()) heard.abort(ORDER_STOP);
      else if (await chat?.() || await s.ordered?.()) heard.abort('chat');
    };
    const ear = chat || s.ordered || d.urgent ? setInterval(() => { void listen().catch(() => {}); }, UPKEEP_CHAT_MS) : undefined;
    const signal = s.signal ? AbortSignal.any([s.signal, heard.signal]) : heard.signal;
    const span = d.tracer.startSpan('upkeep', { parent: d.parent }); // written only when there was something to say
    const written = (ran: boolean, ok: boolean, line: string, watch = false): void => {
      span.setAttributes({ 'swarm.upkeep_ran': ran, 'swarm.upkeep_ok': ok, 'swarm.upkeep_line': line.slice(0, 600), 'swarm.upkeep_round': this.upkeepRounds, 'swarm.watch': watch, 'swarm.watch_round': this.watchRounds });
      span.end();
    };
    try {
      const watch = await s.goal?.watch();
      const from = Date.now();
      const r = await d.upkeep.step({ boundary: s.boundary, signal, ...(watch ? { watch } : {}) });
      if (!r) { // work that has no line for the model still shows, with what was looked at or walked to
        const took = Date.now() - from;
        if (took > TRIP_MS) written(true, true, `coded upkeep work, ${Math.round(took / 1000)} s: ${d.upkeep.did?.() || 'looks only'}`);
        return undefined;
      }
      if (r.quiet) { written(r.ran, r.ok, r.line); return undefined; }
      if ('reminder' in r) { if (!s.read) this.reminder = r.line; } // advice, not a shortage: low stays, nothing wakes
      else if (r.watch) this.watchRounds++; else { this.low = r.line; if (r.ran) this.upkeepRounds++; }
      written(r.ran, r.ok, r.line, !!r.watch);
      // A watch round made fresh facts: the goal is evaluated now, so its window counts them even when the model does not look.
      const now = r.watch && await s.goal?.holds();
      return { line: now ? `${r.line} The check for this goal now reads done: finish_task.` : r.line, ran: r.ran, ok: r.ok };
    } catch (e) {
      if (heard.signal.reason === ORDER_STOP) return undefined; // stopped for an urgent order: not a failure
      const line = `Fuel upkeep failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300);
      written(true, false, line);
      return { line, ran: true, ok: false };
    } finally { clearInterval(ear); }
  }

  /** One cheap read: whether the character is dead. Also called once at the start of a run: a run that starts dead recovers first. */
  async deadNow(): Promise<boolean> {
    if (!this.d.death || this.d.killed()) return false;
    try { this.death = await this.d.death.probe(); } catch { this.death = undefined; }
    return !!this.death;
  }

  /** Waits for the respawn, with no model call: in stay mode as long as it takes, else for the bound of the death watch. */
  private async recover(): Promise<{ ok: boolean; why: string } | undefined> {
    const { d } = this, over = () => d.killed() || !!d.signal?.aborted;
    if (!d.death || d.killed()) return undefined;
    if (!this.death) await this.deadNow(); // a death that came after the last tool (while the model thought)
    const f = this.death;
    if (!f) return undefined;
    this.death = undefined;
    let r = await d.death.recover(f, d.signal);
    for (let slices = 0; !r.ok && d.stay && !over(); slices++) {
      d.tracer.startSpan('death_wait', { attributes: { 'swarm.agent': d.agent, 'swarm.death_wait_reason': r.reason, 'swarm.death_wait_slice': slices } }).end();
      if (slices === 0) await d.say(WAITING_RESPAWN_LINE);
      r = await d.death.recover(f, d.signal, DEATH_SLICE_MS);
    }
    d.tracer.startSpan('death', { attributes: {
      'swarm.agent': d.agent, 'swarm.death_x': f.at.x, 'swarm.death_y': f.at.y, 'swarm.death_tick': f.tick, 'swarm.death_cause': f.cause,
      'swarm.death_respawn_s': r.respawnS, 'swarm.death_recovered': r.ok, ...(f.corpse ? { 'swarm.death_corpse_x': f.corpse.x, 'swarm.death_corpse_y': f.corpse.y } : {}),
    } }).end();
    return { ok: r.ok, why: r.reason };
  }
}
type Ending = TurnResult extends infer R ? R extends unknown ? Omit<R, 'steps' | 'messages'> : never : never;
