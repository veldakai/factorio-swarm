// The agent loop: one task, run by calling the model and executing its tool calls one after another.
// Every model call is preceded by a budget check and every wait has a timeout. The result is a structured
// outcome, never a silent stop.
import type { Refusals } from './refusals.ts';
import { costUsd, type Budget } from './budget.ts';
import { contextMeter } from './context.ts';
import { textOf, toolUses, toModelError, type Block, type Message, type Model, type ModelErrorKind, type ModelResponse, type ToolUseBlock } from './model.ts';
import { FINISH_TOOL, validateInput, type CostedHands, type Hands, type Tool, type ToolRegistry, type ToolResult } from './tools.ts';
import { Cancelled, STOP_WORDS, endingSoon, runningSignal, stopReason, stoppable, type EndWish, type StopClock, type StopHands, type StopReason } from '../../rig/src/cancel.ts';
import { requestHash, timed, type Span, type Tracer } from './trace.ts';
import { withoutFuelLine } from './supply-duty.ts';
import { okGate } from './needs.ts';
import { retreat } from './walk-retreat.ts';
import { saysUrgent } from './order-watch.ts';
import { BoardBusy } from './board-file.ts';
import type { Defence } from './self-defence.ts';

/**
 * task_limit: the task used up its time; tool_timeout: one tool (or the upkeep before a step) did not finish; model_down: the model gave no usable
 * answer, which may pass; model_error: an error no wait cures (credentials, billing, a bad request).
 */
export type StopCause = 'budget' | 'max_steps' | 'task_limit' | 'tool_timeout' | 'refusal' | 'model_down' | 'model_error' | 'interrupted' | 'order';

/** What the operator declared with finish_task. */
export type FinishClaim = { /** goes_on: not finished, and nothing stops it. */ status: 'done' | 'blocked' | 'goes_on'; reason: string; /** What it waits for (needs.ts readWaitsFor); absent when nothing was named. */ waits_for?: string };

export type Outcome =
  /** claim is set when the operator ended the task with finish_task; text is then its reason and problem is true for blocked. */
  | { kind: 'done'; text: string; problem: boolean; claim?: FinishClaim; steps: number; costUsd: number; messages: Message[] }
  | { kind: 'stopped'; reason: StopCause; detail: string; steps: number; costUsd: number; messages: Message[]; resumeAtMs?: number };

export type RunTaskOptions = {
  agent: string;
  goal: string;
  system: string;
  /** Puts this agent's own lines (name, rules) in front of a first user message. */
  preface?: (text: string) => string;
  model: Model;
  tools: ToolRegistry;
  hands: Hands;
  budget: Budget;
  tracer: Tracer;
  maxSteps: number;
  /** Time for the whole task, counted while the process runs: a play session that is paused stops the clock (activeClock). */
  timeoutMs: number;
  /** Test seams: how long a beforeStep hook may run before its abort signal fires, how long it then has to wind down (default SETTLE_MS in rig/src/cancel.ts), and the period of the clock's own timer. */
  hookTimeoutMs?: number;
  /** Milliseconds the limit of the beforeStep hook leaves out: a flight comes to its end first (DutyBook.heldFor). */
  uncounted?: () => number;
  hookGraceMs?: number;
  clockTickMs?: number;
  /** One tool call. At this limit its signal is aborted: a tool that heeds it returns what it did so far and the task goes on; one that does not is given up (its hands send nothing any more) and the task stops. Default 120 s; a tool that declares a longer duration (Tool.deadlineSeconds) gets that instead. */
  toolTimeoutMs?: number;
  /** Decision rung recorded on model spans. Default "operator". */
  rung?: string;
  /** Continue an earlier task's conversation (the messages of a stopped outcome) instead of starting from the goal. */
  resume?: Message[];
  /** Playbooks in the system prompt, as name@version#hash; recorded on the task span. */
  playbooks?: string[];
  /** Characters of those playbooks inside the system prompt, for the context estimate (context.ts). */
  playbookChars?: number;
  /** Characters of playbooks inside the first message, for the same estimate. */
  messageBookChars?: number;
  /** Asked before every step and while a tool runs (agent/src/order-watch.ts): a line means the task ends, with that line as its detail. */
  ordered?: (inFight?: boolean, idle?: boolean) => Promise<string | undefined>;
  /** Called before every step (after the budget check). A returned text goes to the model as a user message: heard chat, for example. Never throws into the run. */
  /** span: the `hook before_step` span, the parent for the spans of its parts. */
  beforeStep?: (signal: AbortSignal, span?: Span) => Promise<string | undefined>;
  /** For tools marked nearOnly: made anew for each call, true when an enemy is close or the body was hit. Absent: such a tool is stopped like any other. */
  near?: () => () => Promise<boolean>;
  /** Called after every tool call that ran, with its name. Returning 'stop' ends the task at once as done with no claim (the goal check turned done). Never throws into the run. */
  afterTool?: (tool: string) => Promise<'stop' | void>;
  /** Called once after every model call that the beforeStep text went into: ok is true when the call completed, false when it failed or ran out of time. Never throws into the run. */
  afterModel?: (ok: boolean, tools?: string[]) => Promise<void> | void;
  /** The calls refused lately, one per agent run (refusals.ts): a repeated refusal says so in its answer. */
  refusals?: Refusals;
  /** A line is owed a chat answer (agent/src/ears.ts). owed(): the one-line instruction, or nothing. clear(): close what may block typing. settle(said): the answer was typed (or not). chatFailed(): a chat call of the work step failed. */
  followUp?: { owed: () => string | undefined; clear?: () => Promise<void>; settle: (said: boolean) => Promise<void>; chatFailed?: () => void };
  /** Self-defence (agent/src/self-defence.ts): watches during every tool and model call, and shoots back without asking the model. */
  defence?: Defence;
  /** Called (not awaited) while a fighting tool runs, at every look of its watch. */
  duringFight?: () => void;
  /** Only these tools are offered to the model (a follow-up step that may only chat). Default: all. */
  only?: string[];
};

// Last resort: tools bound their own output; a longer result has its lists cut (shortened).
const MAX_RESULT_CHARS = 12_000;
const RELEASE_TIMEOUT_MS = 3000;
const HOOK_TIMEOUT_MS = 90_000;
/** Model errors that stay until somebody fixes them; every other one may pass (model_down). */
const NO_WAIT_CURES = new Set<ModelErrorKind>(['auth', 'billing', 'bad_request', 'client', 'script']);
const TEXT_CHARS = 1500; // the model's words kept on a chat span
const CALL_CHARS = 300; // one tool call kept on a chat span

const CLOCK_TICK_MS = 1000;
/** A gap this many times the timer's period means the process was stopped (SIGSTOP while the game is paused, a sleeping machine), not merely busy. */
const PAUSE_TICKS = 10;
export type ActiveClock = { now(): number; stop(): void };
/**
 * A result (as JSON) with its largest lists cut from the end until it fits, and left_out: how many entries went. The largest list of more
 * than one entry goes first, so a list inside a single large entry is cut, not the entry. undefined when no cutting makes it fit.
 */
export function shortened(text: string, max: number): string | undefined {
  const result = JSON.parse(text) as Record<string, unknown>;
  let left = 0;
  for (;;) {
    const now = JSON.stringify(left ? { ...result, left_out: left } : result);
    if (now.length <= max) return now;
    let best: unknown[] | undefined, size = 0;
    const visit = (v: unknown) => {
      if (!v || typeof v !== 'object') return;
      if (Array.isArray(v) && v.length > 1 && JSON.stringify(v).length > size) { best = v; size = JSON.stringify(v).length; }
      Object.values(v).forEach(visit);
    };
    visit(result);
    if (!best) return undefined;
    // the excess, and room for the left_out field
    for (let excess = now.length - max + 20; excess > 0 && best.length; left++) excess -= JSON.stringify(best.pop()).length + 1;
  }
}

/** Milliseconds this process has been running: a timer reads the wall clock every tickMs, and a gap far larger than that is a pause and is left out. */
export function activeClock(tickMs = CLOCK_TICK_MS, wall: () => number = Date.now): ActiveClock {
  let last = wall(), paused = 0;
  const now = () => { const t = wall(), gap = t - last; if (gap > PAUSE_TICKS * tickMs) paused += gap - tickMs; last = t; return t - paused; };
  const timer = setInterval(now, tickMs);
  timer.unref();
  return { now, stop: () => clearInterval(timer) };
}

type Timed<T> = { timedOut: false; value: T } | { timedOut: true };

async function within<T>(clock: ActiveClock, work: Promise<T>, ms: number, onTimeout?: () => void): Promise<Timed<T>> {
  const until = clock.now() + ms;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ timedOut: true }>((r) => {
    const arm = () => { timer = setTimeout(() => { if (clock.now() < until) return arm(); onTimeout?.(); r({ timedOut: true }); }, Math.max(0, until - clock.now())); }; // a timer that ran through a pause is early
    arm();
  });
  work.catch(() => {}); // an abandoned call must not become an unhandled rejection
  try {
    return await Promise.race([work.then((value) => ({ timedOut: false as const, value })), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs one task. On every exit that is not a normal finish (stopped outcome or a thrown error) it asks the hands to
 * release all keys and buttons, because an abandoned primitive may still hold one.
 */
export async function runTask(o: RunTaskOptions): Promise<Outcome> {
  const clock = activeClock(o.clockTickMs);
  const body = { clean: false };
  let out: Outcome | undefined;
  const gate = okGate(o.tools, o.maxSteps); // no wait for an ok over what nobody else built
  o = { ...o, tools: gate.tools };
  try {
    out = await runLoop(o, clock, body);
    if (out.kind === 'done' && out.claim) out.claim = gate.named(out.claim);
    return out;
  } finally {
    if (out?.kind !== 'done' && !body.clean) await release(o, clock);
    clock.stop();
  }
}

async function release(o: RunTaskOptions, clock: ActiveClock): Promise<void> {
  if (!o.hands.releaseAll) return;
  try { await within(clock, o.hands.releaseAll(), RELEASE_TIMEOUT_MS); } catch { /* nothing more to do */ }
}

/** A hook that may use the hands, bounded like a tool call: past its limit it is stopped and can send nothing any more. */
const hooked = <T>(o: RunTaskOptions, clock: ActiveClock, fn: (signal: AbortSignal) => Promise<T>, limitMs: number, settleMs?: number) =>
  stoppable(fn, { hands: o.hands as StopHands, limitMs, clock: { now: () => clock.now() - (o.uncounted?.() ?? 0) }, ...(settleMs !== undefined ? { settleMs } : {}) });

/** body.clean: the loop ended on a stopped tool whose cleanup already released the hands. */
async function runLoop(o: RunTaskOptions, clock: ActiveClock, body: { clean: boolean; cut?: CutCall }): Promise<Outcome> {
  const deadline = clock.now() + o.timeoutMs;
  const left = () => deadline - clock.now();
  const overTime = (during = '') => stop('task_limit', `the task reached its time limit of ${Math.round(o.timeoutMs / 1000)} s${during}`);
  const toolTimeout = o.toolTimeoutMs ?? 120_000;
  const rung = o.rung ?? 'operator';
  const messages: Message[] = o.resume ? [...o.resume] : [{ role: 'user', content: o.preface?.(o.goal) ?? o.goal }];
  const specs = o.tools.specs().filter((s) => !o.only || o.only.includes(s.name));
  // Not for a chat-only follow-up (o.only): its small context is not the agent's working context.
  // It is only an estimate for the dashboard: if it throws, it is dropped and the task goes on.
  let meter: ReturnType<typeof contextMeter> | undefined;
  try {
    if (!o.only) meter = contextMeter({ system: o.system, tools: specs, ...(o.playbookChars ? { playbookChars: o.playbookChars } : {}), ...(o.messageBookChars ? { messageBookChars: o.messageBookChars } : {}) });
  } catch { /* no estimate for this task */ }
  let cost = 0;
  let steps = 0;
  let recorded = 0; // messages already in the sidecar

  const task = o.tracer.startSpan('task', { attributes: { 'swarm.agent': o.agent, 'swarm.goal': withoutFuelLine(o.goal), 'swarm.max_steps': o.maxSteps, 'swarm.playbooks': o.playbooks ?? [] } });
  const finish = (out: Outcome): Outcome => {
    // A task that used all its steps is capped, which is not an error: its status stays unset.
    const capped = out.kind === 'stopped' && out.reason === 'max_steps', ordered = out.kind === 'stopped' && out.reason === 'order';
    task.setAttributes({ 'swarm.outcome': capped ? 'capped' : out.kind, 'swarm.steps': steps, 'swarm.cost_usd': cost });
    if (out.kind === 'stopped') {
      task.setAttributes({ 'swarm.stop_reason': out.reason, 'swarm.stop_detail': out.detail });
      if (!capped && !ordered) task.setStatus('ERROR', `${out.reason}: ${out.detail}`);
    } else {
      if (out.claim) task.setAttributes({ 'swarm.claim_status': out.claim.status, 'swarm.claim_reason': out.claim.reason.slice(0, 500), ...(out.claim.waits_for ? { 'swarm.claim_waits_for': out.claim.waits_for.slice(0, 200) } : {}) });
      task.setStatus('OK');
    }
    task.end();
    return out;
  };
  const stop = (reason: StopCause, detail: string, resumeAtMs?: number): Outcome =>
    finish({ kind: 'stopped', reason, detail, steps, costUsd: cost, messages, resumeAtMs });

  for (;;) {
    const halted = stopReason((o.hands as StopHands).stopSignal) ?? stopReason(runningSignal()); // the process is stopping, or the call this task runs in
    if (halted) return stop('interrupted', STOP_WORDS[halted]);
    const order = await o.ordered?.();
    if (order) return stop('order', order);
    if (left() <= 0) return overTime();
    if (steps >= o.maxSteps) return stop('max_steps', `reached ${o.maxSteps} steps`);
    const b = o.budget.check();
    if (!b.ok) return stop('budget', b.reason, b.resumeAtMs);

    if (o.beforeStep) {
      const h = await timed(o.tracer, 'hook before_step', { parent: task, attributes: { 'swarm.agent': o.agent } },
        (span) => hooked(o, clock, (signal) => o.beforeStep!(signal, span), o.hookTimeoutMs ?? HOOK_TIMEOUT_MS, o.hookGraceMs)); // a failing hook does not stop the task
      if (h.why && h.why !== 'timeout') continue; // the run is stopping: said at the top
      if (!h.settled) return stop('tool_timeout', 'a beforeStep hook did not settle after its abort signal');
      if (h.value) messages.push({ role: 'user', content: h.value });
      if (await o.ordered?.()) continue; // the orders changed while it ran: no model call for the old ones, said at the top
    }
    const attacked = o.defence?.lines();
    if (attacked) messages.push({ role: 'user', content: attacked });

    steps++;
    const step = o.tracer.startSpan(`step ${steps}`, { parent: task, attributes: { 'swarm.step': steps } });
    const ended = (out: Outcome | null): Outcome | null => { step.end(); return out; };

    // ----- model call
    const span = o.tracer.startSpan(`chat ${o.model.id}`, {
      parent: step, kind: 'CLIENT',
      attributes: { 'gen_ai.operation.name': 'chat', 'gen_ai.system': 'anthropic', 'gen_ai.request.model': o.model.id, 'swarm.rung': rung },
    });
    if (meter) try { span.setAttributes(meter(messages)); } catch { meter = undefined; }
    const ctl = new AbortController();
    const note = (extra: { response: ModelResponse }) => {
      if (!o.tracer.record) return;
      const first = recorded === 0;
      try {
        o.tracer.record({
          traceId: span.traceId, spanId: span.spanId, step: steps, at: new Date().toISOString(),
          request: { hash: requestHash({ system: o.system, tools: specs, messages }), from: recorded, ...(first ? { system: o.system, tools: specs } : {}), messages: messages.slice(recorded) },
          ...extra,
        });
        recorded = messages.length;
      } catch { /* the sidecar never breaks the run */ }
    };
    const modelDone = async (ok: boolean, tools?: string[]) => { if (o.afterModel) await hooked(o, clock, async () => o.afterModel!(ok, tools), 10_000); }; // it never breaks the run
    let res;
    try {
      const calm = o.defence?.whileIdle(); // the hands are free while the model thinks
      let t;
      try { t = await within(clock, o.model.call({ system: o.system, tools: specs, messages }, ctl.signal), left(), () => ctl.abort()); } finally { await calm?.(); }
      if (t.timedOut) {
        span.setStatus('ERROR', 'task timeout');
        span.end();
        await modelDone(false);
        ended(null);
        return overTime(' during a model call');
      }
      res = t.value;
      note({ response: res });
      await modelDone(true, toolUses(res.content).map((c) => c.name));
    } catch (e) {
      const err = toModelError(e);
      span.setAttributes({ 'error.type': err.kind });
      span.setStatus('ERROR', err.message);
      span.end();
      await modelDone(false);
      ended(null);
      return stop(NO_WAIT_CURES.has(err.kind) ? 'model_error' : 'model_down', `${err.kind}: ${err.message}`);
    }
    const said = textOf(res.content);
    const chosen = toolUses(res.content).map((c) => `${c.name}(${JSON.stringify(c.input)})`.slice(0, CALL_CHARS));
    const usd = costUsd(res.model || o.model.id, res.usage);
    cost += usd;
    o.budget.spend(usd);
    span.setAttributes({
      'gen_ai.response.model': res.model, 'gen_ai.response.finish_reasons': [res.stopReason],
      'gen_ai.usage.input_tokens': res.usage.input, 'gen_ai.usage.output_tokens': res.usage.output,
      'gen_ai.usage.cache_read.input_tokens': res.usage.cacheRead, 'gen_ai.usage.cache_creation.input_tokens': res.usage.cacheWrite,
      'swarm.cost_usd': usd, 'swarm.stop_reason': res.stopReason,
      'swarm.text': said.slice(0, TEXT_CHARS), 'swarm.tool_calls': chosen,
    });
    span.setStatus('OK');
    span.end();

    // ----- what the stop reason means
    if (res.stopReason === 'refusal') {
      const d = res.stopDetails;
      return ended(stop('refusal', `${d?.category ?? 'no category'}${d?.explanation ? ': ' + d.explanation : ''}`))!;
    }
    if (res.stopReason === 'end_turn' || res.stopReason === 'stop_sequence') {
      messages.push({ role: 'assistant', content: res.content });
      const text = textOf(res.content);
      return ended(finish({ kind: 'done', text, problem: /^PROBLEM\b/.test(text), steps, costUsd: cost, messages }))!;
    }
    if (res.stopReason === 'pause_turn') {
      messages.push({ role: 'assistant', content: res.content });
      ended(null);
      continue;
    }
    const calls = toolUses(res.content);
    // A reply cut at max_tokens may hold a half-written tool call: never run it.
    if (res.stopReason !== 'tool_use' || calls.length === 0) {
      return ended(stop('model_down', `unexpected stop reason ${res.stopReason}${calls.length ? ' with tool calls' : ''}`))!;
    }

    // ----- an owed chat answer comes first: a person is waiting, the work step's tools (possibly minutes) run after it
    let told: string | undefined;
    if (o.followUp && !calls.some((c) => c.name === 'chat')) told = await followStep(o, clock, step, left, (usd) => { cost += usd; });
    // ----- tool calls, one after another
    const results: Block[] = [];
    let fought = false;
    let claim: FinishClaim | undefined;
    let checked = false;
    for (const call of calls) {
      const limit = toolLimitMs(o, call, toolTimeout), rest = left();
      if (rest <= 0) { // an earlier call of this turn used up the task: its result is kept, the next round of the loop ends the task
        results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify({ ok: false, reason: 'skipped: the time of this task is used up' }), is_error: true });
        continue;
      }
      if (!KEEPS_CUT.test(call.name) || call.name === body.cut?.call.name) delete body.cut; // the model went on to something else, or made it again itself
      const r = await runTool(o, clock, call, step, Math.min(limit, rest), body);
      if (typeof r === 'string') {
        body.clean = true;
        if (r === 'shutdown') return ended(stop('interrupted', STOP_WORDS.shutdown))!;
        return ended(rest < limit ? overTime(` during the tool ${call.name}`) : stop('tool_timeout', `the tool ${call.name} did not finish within ${Math.round(limit / 1000)} s`))!;
      }
      results.push(r);
      if (call.name === 'fight') fought = true;
      if (o.afterTool && call.name !== FINISH_TOOL) {
        checked = (await timed(o.tracer, 'hook after_tool', { parent: task, attributes: { 'swarm.agent': o.agent, 'swarm.tool': call.name } },
          () => hooked(o, clock, () => o.afterTool!(call.name), HOOK_TIMEOUT_MS))).value === 'stop'; // a failing hook does not stop the task
        if (checked) {
          for (const rest of calls.slice(results.length)) results.push({ type: 'tool_result', tool_use_id: rest.id, content: JSON.stringify({ ok: false, reason: 'skipped: the goal is already done' }), is_error: true });
          break;
        }
      }
      if (call.name === FINISH_TOOL && !r.is_error) { // the operator ends the task: later calls in this turn do not run
        const waits = String(call.input.waits_for ?? '').trim().replace(/^(?:[\s"'`“”‘’-]|none|nothing)+$/i, ''); // quotes and "none" are no name of a thing
        claim = { status: call.input.status as FinishClaim['status'], reason: String(call.input.reason).trim(), ...(waits ? { waits_for: waits } : {}) };
        for (const rest of calls.slice(results.length)) results.push({ type: 'tool_result', tool_use_id: rest.id, content: JSON.stringify({ ok: false, reason: 'skipped: the task ended' }), is_error: true });
        break;
      }
    }
    if (!told && o.followUp?.chatFailed && calls.some((c, i) => c.name === 'chat' && results[i]?.is_error)) { o.followUp.chatFailed(); told = await followStep(o, clock, step, left, (usd) => { cost += usd; }); }
    if (fought && body.cut) { results.push({ type: 'text', text: cutLine(body.cut) }); delete body.cut; }
    if (told) results.push({ type: 'text', text: `(You answered in chat while the tools above ran: "${told}")` });
    messages.push({ role: 'assistant', content: res.content }, { role: 'user', content: results });
    if (checked) return ended(finish({ kind: 'done', text: 'the goal check turned done', problem: false, steps, costUsd: cost, messages }))!;
    if (claim) return ended(finish({ kind: 'done', text: claim.reason, problem: claim.status === 'blocked', claim, steps, costUsd: cost, messages }))!;
    ended(null);
  }
}

const FOLLOW_MS = 30_000;
/** One extra model call that may only chat, run on its own short conversation so the work step's history stays valid (a tool_use is followed by its tool_result).
 *  A failed chat call is tried once more after the clear helper; with no chat at all the hook types its coded line. Returns what was said. */
async function followStep(o: RunTaskOptions, clock: ActiveClock, step: Span, left: () => number, spend: (usd: number) => void): Promise<string | undefined> {
  const f = o.followUp;
  const text = f?.owed();
  if (!f || !text) return undefined;
  let said: string | undefined;
  try {
    const ctl = new AbortController();
    const t = await within(clock, o.model.call({ system: o.system, tools: o.tools.specs().filter((s) => s.name === 'chat'), messages: [{ role: 'user', content: o.preface?.(text) ?? text }] }, ctl.signal), Math.min(FOLLOW_MS, left()), () => ctl.abort());
    if (!t.timedOut) {
      const usd = costUsd(t.value.model || o.model.id, t.value.usage);
      spend(usd);
      o.budget.spend(usd);
      const call = toolUses(t.value.content).find((c) => c.name === 'chat');
      for (let attempt = 0; call && attempt < 2 && said === undefined; attempt++) {
        if (attempt && f.clear) await hooked(o, clock, () => f.clear!(), 10_000);
        const r = await runTool(o, clock, call, step, Math.min(toolLimitMs(o, call, 30_000), Math.max(1, left())));
        if (typeof r !== 'string' && !r.is_error) said = String(call.input.text ?? '').slice(0, 200);
      }
    }
  } catch { /* no answer from the model: the coded line */ }
  await hooked(o, clock, () => f.settle(said !== undefined), 15_000); // it never breaks the run
  return said;
}

/** The loop's deadline for one tool call: the default, or what the tool declares for these arguments when that is longer. Never shorter than the routine's own cap. */
export function toolLimitMs(o: Pick<RunTaskOptions, 'tools'>, call: Pick<ToolUseBlock, 'name' | 'input'>, defaultMs: number): number {
  let declared = 0;
  try { declared = (o.tools.get(call.name)?.deadlineSeconds?.(call.input) ?? 0) * 1000; } catch { /* bad arguments: runTool reports them */ }
  return Math.max(defaultMs, Number.isFinite(declared) ? declared : 0);
}

/** Tools that fight: the run's meanwhile is called during them (nothing else reads the screen then). */
const FIGHTS = new Set(['fight', 'clear_nest', 'tank_nest']);
/** An attack does not end these: the fight itself, one short line, and a claim that moves nothing. */
const NOT_INTERRUPTED = new Set(['fight', 'clear_nest', 'chat', FINISH_TOOL]);
/** Only a new order marked URGENT ends these: they last minutes at most and are worth little half done. A plain order is told right after. */
const SEEN_THROUGH = new Set(['fight', 'laser_strike']);
/** Tools that end by themselves within seconds: a call to a place far away waits for that, at most FAR_WAIT_MS. */
const SHORT = new Set(['place', 'take_from', 'insert_into', 'craft', 'rotate', 'build_ghosts']);
export const FAR_WAIT_MS = 10_000;
/** Tools that place things: a change of orders does not cut them, it asks them to end at their next safe point (rig/src/cancel.ts endWanted). */
const PLACES = new Set(['place', 'place_inserter', 'lay_belt', 'clear_belt', 'build_plan', 'build_layout', 'build_ghosts', 'route_belt', 'long_belt', 'route_pipe', 'build_smelter', 'build_mine', 'build_assemblers', 'build_coal_feed', 'upgrade', 'setup_power', 'fix_power', 'rotate', 'pick_up_entity', 'base_layout', 'mall_cell',
  'drive_to', 'tank_nest', 'kill_demolisher']); // they end where it is safe

/** Tools whose same call goes on where it was cut and does nothing twice. The model is told so and makes it itself: code never repeats a call, which may ask to be confirmed. */
const GOES_ON = new Set(['walk_to', 'look_at', 'look_around', 'look_inventory', 'look_by_hand', 'look_production', 'look_map', 'find_on_map', 'look_soil', 'look_robots', 'glance', 'open_entity', 'wait_until', 'rebuild_losses', 'build_ghosts', 'build_plan', 'build_layout', 'repair_area', 'mall_cell', 'robot_build', 'area_status']);
/** Of those the ones that go to a place: it may be the one attacked. */
const TO_A_PLACE = new Set(['build_plan', 'build_layout', 'mall_cell', 'walk_to']);
const goesOn = (name: string, afterwards = ''): string => (TO_A_PLACE.has(name) ? 'Once no enemy or hit is near that place, the same call goes on with it' : `The same call goes on with it${afterwards}`);
/** A call the attack cut off is kept over these: after the fight the model is reminded of it once. */
const KEEPS_CUT = /^(fight|chat|board_message|look_|area_status$)/;
/** said: how far the tool itself said it came. */
type CutCall = { call: ToolUseBlock; said?: string };
const SAID_CHARS = 300;
const cutLine = ({ call, said }: CutCall): string =>
  `(The attack cut off ${`${call.name}(${JSON.stringify(call.input)})`.slice(0, CALL_CHARS)}${said ? `, which said: ${JSON.stringify(said.replace(/\s+/g, ' ').slice(0, SAID_CHARS))}` : ''}. ${GOES_ON.has(call.name) ? `${goesOn(call.name)}.` : 'Part of it may be done: look, then do the rest.'})`;

export type ToolCall = {
  result: ToolResult;
  /** Set when the call was stopped before it ended by itself. */
  why?: StopReason;
  /** The tool ended by itself, at its safe point or with its job done. False: it was given up. */
  heeded: boolean;
  /** Stopped, not done: the reason the tool itself gave. */
  said?: string;
  /** The result is the retreat's answer, not the cut call's: nothing is left to take up again. */
  retreated?: boolean;
};
/**
 * Runs one tool call that can be stopped: at limitMs, by a signal given here, by the hands' own stop signal (the process is stopping) or by
 * the tool's own watch (a chat line, a death). A stopped call's result says why (interrupted) and what was done; when this returns the
 * hands are free: no key held, no window open, nothing on the cursor, and the call can send nothing any more. Throws what the tool throws.
 * A call of any tool that the alarm cut is walked out of reach when the agent cannot fight (walk-retreat.ts), whoever made the call.
 */
export async function callTool(tool: Tool, hands: Hands, input: Record<string, unknown>, o: Parameters<typeof cutCall>[3]): Promise<ToolCall> {
  const c = await cutCall(tool, hands, input, o);
  if (c.why !== 'alarm' || c.result.ok || tool.name === 'drive_to') return c; // a driver stays in the car
  const result = await (tool.afterAlarm ?? retreat)(hands, c.result);
  return result === c.result ? c : { ...c, result, retreated: true };
}
async function cutCall(tool: Tool, hands: Hands, input: Record<string, unknown>, o: { limitMs: number; signals?: AbortSignal[]; settleMs?: number; clock?: StopClock; defence?: Defence; meanwhile?: () => void; near?: RunTaskOptions['near']; ordered?: RunTaskOptions['ordered']; farWaitMs?: number }): Promise<ToolCall> {
  const { defence, meanwhile, near, ordered, farWaitMs = FAR_WAIT_MS, ...rest } = o, during = FIGHTS.has(tool.name) ? meanwhile : undefined, own = tool.watch?.(hands), guard = defence && !NOT_INTERRUPTED.has(tool.name) && !tool.ownAlarm ? defence : undefined;
  const close = tool.nearOnly ? near?.() : undefined, alarm = close ?? (guard ? () => guard.alarm() : undefined);
  const through = SEEN_THROUGH.has(tool.name), order = through || NOT_INTERRUPTED.has(tool.name) ? undefined : ordered, urgent = through ? ordered : undefined;
  // A wait on nothing but time is not stood through while a newer order waits to be begun (order-watch.ts).
  const timed = tool.name === 'wait_until' && (input.until === 'seconds' || input.until === 'research') ? order : undefined;
  const waits = await timed?.(false, true);
  if (waits) return { result: { ok: false, reason: waits }, heeded: true };
  let endSoon: false | EndWish = false, farAt: number | undefined, cutFor: string | undefined, said: string | undefined;
  const watch = own || alarm || during || order || urgent ? async (): Promise<StopReason | { why: StopReason; words: string } | undefined> => {
    during?.();
    let why: StopReason | undefined = await own?.(), attacked = false;
    if (!why) {
      const rung = await alarm?.();
      attacked = rung === true;
      if (rung === 'far' && SHORT.has(tool.name)) farAt ??= Date.now();
      else if (rung) why = 'alarm';
      if (!why && farAt !== undefined && Date.now() - farAt >= farWaitMs) why = 'alarm';
      if (why === 'alarm' && !attacked && !close && (said = guard?.words?.())) return { why, words: said };
    }
    if (!why && (cutFor = await urgent?.(true))) return 'takeover';
    const news = why ? undefined : await order?.();
    if (!news && !why && (cutFor = await timed?.(false, true))) return 'takeover';
    if (!news) return why;
    if (!PLACES.has(tool.name)) return 'takeover';
    endSoon = saysUrgent(news) ? 'urgent' : 'order';
    return undefined;
  } : undefined;
  const c = await stoppable((signal) => endingSoon(() => endSoon, () => tool.run(hands, input, { signal })), { ...rest, ...(rest.settleMs === undefined && tool.settleMs !== undefined ? { settleMs: tool.settleMs } : {}), hands: hands as StopHands, ...(watch ? { watch } : {}) });
  if (!c.why) {
    if ('error' in c) throw c.error;
    return { result: c.value!, heeded: true };
  }
  if (c.settled && !c.value && c.error === undefined) return { result: { ok: false, reason: `not started: ${c.words}`, interrupted: c.why }, why: c.why, heeded: true };
  if (c.why === 'takeover' && cutFor) {
    const reason = `${cutFor} ${tool.name === 'fight' ? 'The fight' : tool.name} was ended for it${c.value ? `: ${c.value.reason}` : ''}`;
    return { result: { ...c.value, ok: false, reason, interrupted: c.why, ...(c.open ? { left_open: c.open } : {}) } as ToolResult, why: c.why, heeded: c.settled };
  }
  const left = c.open ? { left_open: c.open } : {}, stopped = `stopped: ${c.words}`;
  const v = c.value;
  if (v?.ok || v?.interrupted) return { result: { ...v, ...(v.interrupted ? { interrupted: c.why } : {}), ...left } as ToolResult, why: c.why, heeded: true };
  const done = v ? ` (${v.reason})` : c.error !== undefined && !(c.error instanceof Cancelled) ? ` (${c.error instanceof Error ? c.error.message : String(c.error)})` : '';
  return { result: { ...v, ok: false, reason: `${stopped}${done}. ${c.why === 'alarm' && GOES_ON.has(tool.name) ? goesOn(tool.name, ' afterwards') : 'Part of it may be done: look before you call it again'}`, interrupted: c.why, ...left }, why: c.why, heeded: c.settled, ...(v?.reason ? { said: v.reason } : {}) };
}

/** Tools whose span says what moving the items took (Player.transferCost). */
const TRANSFERS = new Set(['insert_into', 'take_from']);

/** The answer for the model; timeout: the tool did not heed its stop at the limit; shutdown: the run is stopping. */
async function runTool(o: RunTaskOptions, clock: ActiveClock, call: ToolUseBlock, parent: Span, limitMs: number, body?: { cut?: CutCall }): Promise<Block | 'timeout' | 'shutdown'> {
  const span = o.tracer.startSpan(`tool ${call.name}`, {
    parent,
    attributes: { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': call.name, 'gen_ai.tool.call.id': call.id, 'swarm.tool.arguments': JSON.stringify(call.input) },
  });
  const tool = o.tools.get(call.name);
  if (tool?.routine) span.setAttributes({ 'swarm.routine.name': tool.routine.name, 'swarm.routine.version': tool.routine.version });
  if (TRANSFERS.has(call.name)) (o.hands as CostedHands).transferCost?.(); // what coded work before this call took is not its cost
  let result: ToolResult, cutOff = false;
  if (!tool) result = { ok: false, reason: `unknown tool "${call.name}"` };
  else {
    const bad = validateInput(tool.input_schema, call.input);
    if (bad) result = { ok: false, reason: `bad arguments: ${bad}` };
    else {
      try {
        const c = await callTool(tool, o.hands, call.input, { limitMs, clock, ...(o.defence ? { defence: o.defence } : {}), ...(o.duringFight ? { meanwhile: o.duringFight } : {}), ...(o.near ? { near: o.near } : {}), ...(o.ordered ? { ordered: o.ordered } : {}) });
        if (c.why === 'alarm') await o.defence?.defend();
        if (c.why === 'alarm' && body && !c.result.ok && !c.retreated) body.cut = { call, ...(c.said ? { said: c.said } : {}) }; // one that ended ok needs nothing more
        if (c.why) span.setAttributes({ 'swarm.tool.interrupted': c.why });
        if (c.why === 'shutdown' || (c.why === 'timeout' && !c.heeded)) {
          span.setAttributes({ 'swarm.tool.ok': false, 'swarm.tool.reason': c.why });
          span.setStatus('ERROR', c.why);
          span.end();
          return c.why;
        }
        result = c.result;
        cutOff = !!c.why;
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        result = { ok: false, reason: m.startsWith('you are dead') || e instanceof BoardBusy ? m : `tool crashed: ${m}` }; // a death is a state of the game, not a crash; nor is a board others are using
      }
    }
  }
  span.setAttributes({ 'swarm.tool.ok': result.ok, ...(result.ok ? {} : { 'swarm.tool.reason': result.reason }) });
  // A call an alarm or the clock cut off was not refused.
  const again = !cutOff ? o.refusals?.note(call.name, call.input as Record<string, unknown>, result) : undefined;
  if (again) span.setAttributes({ 'swarm.tool.again': again });
  const cost = TRANSFERS.has(call.name) ? (o.hands as CostedHands).transferCost?.() : undefined;
  if (cost) span.setAttributes(Object.fromEntries(Object.entries(cost).map(([k, v]) => [`swarm.transfer.${k}`, v])));
  span.setStatus(result.ok ? 'OK' : 'ERROR', result.ok ? undefined : result.reason);
  span.end();
  let text = JSON.stringify(again ? { ...result, again } : result);
  let failed = !result.ok;
  if (!tool?.whole && text.length > MAX_RESULT_CHARS) {
    const cut = shortened(text, MAX_RESULT_CHARS);
    failed ||= cut === undefined;
    text = cut ?? JSON.stringify({ ok: false, reason: `result too large (${text.length} characters); narrow the query: smaller radius, lower limit or a name filter` });
  }
  return { type: 'tool_result', tool_use_id: call.id, content: text, ...(failed ? { is_error: true } : {}) };
}

