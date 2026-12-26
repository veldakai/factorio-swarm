// Runs the look back of one agent beside its play. At the boundary between two tasks it is begun, and the next tasks go on while a process of its
// own reads the facts and the model answers; at a later boundary the answer is taken. So nothing waits for it: not a task, not an attack.
// The rules are in reflect.ts. A failure, or facts that take over a minute, or a model that takes over 90 s, means no look back this time.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { costUsd, type Usage } from './budget.ts';
import type { FactsAsk, FactsGot } from './reflect-facts.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { backTo, due, judge, linesFor, nothingKept, OWN_AN_HOUR, question, readAnswer, sameGauge, schemaFor, settingsOf, skips, standing, systemText, take, taskFor, testDue, type Answer, type Decision, type Fact, type Settings, type Stored } from './reflect.ts';
import type { FinishClaim } from './loop.ts';
import type { Tracer } from './trace.ts';

/** Nothing waits for them, so they are long: with the machine at load 33 the facts took 13 to 17 s, for 1.6 s of work. */
export const FACTS_MS = 60_000, ASK_MS = 90_000;
/** An answer older than this is dropped: a long task lay between, and the facts are of another moment (ms). */
export const STALE_MS = 10 * 60_000;
/** Wall time and play time may differ by this before a number over that time counts as unknown (ms): the records have a hole then. */
const HOLE_MS = 10 * 60_000;

/** Where the decisions are kept. Projects may take this over: only these two calls are used. */
export interface Decisions { load(): Stored; save(s: Stored): void }
export const reflectDir = (gameDir: string): string => path.join(gameDir, 'reflect');
/** One file for an agent and a game: GAME/reflect/AGENT.json. One of another game (a new map under the same name) is not used. */
export function fileDecisions(gameDir: string, agent: string, game?: string): Decisions {
  const file = path.join(reflectDir(gameDir), `${agent}.json`);
  return {
    load: () => {
      try {
        const s = JSON.parse(fs.readFileSync(file, 'utf8')) as Stored;
        if (s.game === game && Array.isArray(s.decisions) && typeof s.count === 'number') return s;
      } catch { /* none yet, or unreadable: begun anew */ }
      return nothingKept(game);
    },
    save: (s) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`; // a kill during the write leaves the old file whole
      fs.writeFileSync(tmp, JSON.stringify(s));
      fs.renameSync(tmp, file);
    },
  };
}
export const fileSettings = (gameDir: string) => (): Settings => { let text: string | undefined; try { text = fs.readFileSync(path.join(reflectDir(gameDir), 'settings.json'), 'utf8'); } catch { /* none: the defaults */ } return settingsOf(text); };

/** The facts from a process of its own. */
export function factsProcess(q: FactsAsk, signal: AbortSignal, ms = FACTS_MS): Promise<FactsGot> {
  const script = fileURLToPath(new URL('./reflect-facts.ts', import.meta.url));
  return new Promise((ok, bad) => {
    execFile(process.execPath, [script, JSON.stringify(q)], { timeout: ms, killSignal: 'SIGKILL', signal, maxBuffer: 4 << 20 }, (e, out) => {
      if (e) return bad(new Error(e.killed ? `the facts took over ${ms / 1000} s` : `the facts could not be read: ${e.message.split('\n').at(-1)!.slice(0, 160)}`));
      try { ok(JSON.parse(out) as FactsGot); } catch { bad(new Error('the facts were not whole')); }
    });
  });
}

/** model: another one than the agent's everyday model. */
export type AskReflect = (system: string, user: string, signal: AbortSignal, model?: string, /** The form of the answer (reflect.ts schemaFor). */ schema?: Record<string, unknown>) => Promise<{ text: string; usage: Usage; model: string }>;
export type ReflectDeps = {
  agent: string; store: Decisions; settings: () => Settings; ask: AskReflect;
  facts: (q: Pick<FactsAsk, 'agent' | 'kind' | 'judge'>, signal: AbortSignal) => Promise<FactsGot>;
  /** Whether it holds the combat role. */ fights: () => boolean; /** Whether an order is open for it now; absent, or when nobody can tell: as if one were. */ hasOrder?: () => Promise<boolean>; /** The team's open projects, one line each. */ projects?: () => string[];
  /** One line of the board log; one message to the team. */ note: (kind: string, fields: Record<string, unknown>) => Promise<unknown>; tell: (text: string) => Promise<unknown>;
  spend?: (usd: number) => void; tracer: Tracer; now?: () => number;
  /** Test seam. */ askMs?: number;
};
type Ready = { answer: Answer; facts: Fact[]; nests: Pos[]; at: number };

/** A promise that ends at the limit, also when the work does not heed its signal. */
async function limited<T>(run: (signal: AbortSignal) => Promise<T>, ms: number, outer: AbortSignal, what: string): Promise<T> {
  const ctl = new AbortController(), stop = () => ctl.abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  outer.addEventListener('abort', stop, { once: true });
  try {
    const work = run(ctl.signal);
    work.catch(() => {}); // given up below: no unhandled rejection
    return await Promise.race([work, new Promise<never>((_, bad) => { timer = setTimeout(() => { bad(new Error(`${what} took over ${ms / 1000} s`)); ctl.abort(); }, ms); })]);
  } finally { clearTimeout(timer); outer.removeEventListener('abort', stop); }
}

export class Reflection {
  private readonly d: ReflectDeps;
  private readonly now: () => number;
  private kept?: Stored;
  private on = true;
  private ended: string[] = [];
  private flight?: { done: boolean; ready?: Ready };
  private readonly stop = new AbortController();

  constructor(d: ReflectDeps) { this.d = d; this.now = d.now ?? Date.now; }

  private get s(): Stored { return this.kept ??= this.d.store.load(); }
  private save(): void { try { this.d.store.save(this.s); } catch (e) { console.error(`the look back could not be kept: ${(e as Error).message.slice(0, 120)}`); } }
  private note(kind: string, fields: Record<string, unknown>): void { void this.d.note(kind, fields).catch(() => {}); } // a busy board: the span has it too

  /** A task came to its end by itself. */
  taskEnded(what: string): void { this.ended = [...this.ended, what].slice(-50); }

  /** Between two tasks. calm: no attack, no danger, no urgent order, power is there; asked only when there is something to do. Never throws and waits for nothing but calm and the files. */
  async between(o: { tick: number; calm: () => Promise<boolean>; low?: string }): Promise<void> {
    try {
      const set = this.d.settings();
      this.on = set.on && !set.off_for.includes(this.d.agent);
      if (this.stop.signal.aborted || !this.on) return;
      const { s } = this;
      if (s.lastTick === undefined) { s.lastTick = o.tick; this.save(); }
      if (o.tick < Math.max(s.lastTick, s.decisions.at(-1)?.tick ?? 0)) { // an older save was loaded
        const from = s.decisions.at(-1)?.tick, gone = backTo(s, o.tick);
        this.flight = undefined; // its answer is of the game that is gone
        this.save();
        this.note('reflect_older_save', { dropped: gone, ...(from === undefined ? {} : { last_tick: from }) });
      }
      if (this.flight && !this.flight.done) return;
      if (this.flight?.ready && this.now() - this.flight.ready.at > STALE_MS) {
        this.note('reflect_dropped', { word: this.flight.ready.answer.word, age_min: Math.round((this.now() - this.flight.ready.at) / 60_000) });
        this.flight = undefined;
      }
      const ready = this.flight?.ready, kind = ready ? undefined : due(s, set, o.tick);
      if (!ready) this.flight = undefined;
      if ((!ready && !kind) || !await o.calm()) return;
      if (ready) { this.flight = undefined; return await this.taken(ready, o.tick); }
      s.lastTick = o.tick;
      s.count++;
      this.save();
      const flight: NonNullable<Reflection['flight']> = { done: false }, ended = this.ended;
      this.flight = flight;
      this.ended = [];
      void this.run(kind!, o.tick, ended, o.low, kind === 'full' ? set.full_model : undefined).then((r) => { if (r) flight.ready = r; }, () => {}).finally(() => { flight.done = true; });
    } catch (e) { console.error(`look back: ${(e as Error).message.slice(0, 160)}`); }
  }

  private async run(kind: 'short' | 'full', tick: number, ended: string[], low: string | undefined, model: string | undefined): Promise<Ready | undefined> {
    const { d, s } = this, from = this.now(), span = d.tracer.startSpan('reflect', { attributes: { 'swarm.agent': d.agent, 'swarm.reflect_kind': kind, 'swarm.reflect_tasks_ended': ended.length } });
    const close = (outcome: string, more: Record<string, string | number | boolean> = {}): void => { span.setAttributes({ 'swarm.reflect_outcome': outcome, 'swarm.reflect_ms': this.now() - from, ...more }); span.end(); };
    this.note('reflect_begun', { look: kind, tasks_ended: ended.length });
    try {
      const open = s.decisions.filter((x) => !x.result && !x.ended && (x.gauge || standing(s) === x));
      const got = await limited((signal) => d.facts({ agent: d.agent, kind, judge: open.map((x) => ({ ...(x.gauge ? { gauge: x.gauge } : {}), step: x.step, from: x.at })) }, signal), FACTS_MS, this.stop.signal, 'the facts');
      const factsMs = this.now() - from;
      const whole = (x: Decision): boolean => from - x.at - (tick - x.tick) * 1000 / 60 <= HOLE_MS;
      open.forEach((x, i) => { const { later, worked } = got.judged[i]!; if (worked) x.worked = true; if (later === null || !whole(x)) delete x.later; else x.later = later; });
      /** The same number over the last hour, as the sheet has it: also before the test time is over. */
      const hourNow = (x: Decision): number | undefined => got.facts.find((f) => x.gauge && f.gauge && sameGauge(f.gauge, x.gauge))?.before?.[0] ?? undefined;
      const set = standing(s), judged = !!set && testDue(set, tick), worse = open.some((x) => judge(x, hourNow(x)) === 'worse');
      for (const x of s.decisions) if (!x.result && !x.ended && testDue(x, tick)) {
        x.result = judge(x, x.later);
        this.note('reflect_result', { decision: x.id, word: x.word, result: x.result, before: x.before ?? null, later: x.later ?? null, ...(x.what ? { measured_by: x.what } : {}), after_min: Math.round((tick - x.tick) / 3600) });
      }
      this.save();
      if (skips(kind, ended.length, worse, judged)) { this.note('reflect_skipped', { look: kind }); close('skipped', { 'swarm.reflect_facts_ms': factsMs }); return undefined; }
      const free = !standing(s) && await (d.hasOrder?.() ?? Promise.resolve(true)).catch(() => true) === false, projects = free ? d.projects?.() ?? [] : [];
      const fights = d.fights(), system = systemText(d.agent, fights, free), user = question(got.facts, s, { agent: d.agent, fights, ended, tick, free, projects, ...(low ? { low } : {}) }, kind);
      const r = await limited((signal) => d.ask(system, user, signal, model, schemaFor(free)), d.askMs ?? ASK_MS, this.stop.signal, 'the model');
      const usd = costUsd(r.model, r.usage), a = readAnswer(r.text, got.facts, free), tokens = { tokens_in: r.usage.input + r.usage.cacheRead + r.usage.cacheWrite, tokens_out: r.usage.output };
      d.spend?.(usd);
      const cost = { 'swarm.reflect_facts_ms': factsMs, 'gen_ai.response.model': r.model, 'gen_ai.usage.input_tokens': r.usage.input, 'gen_ai.usage.output_tokens': r.usage.output, 'gen_ai.usage.cache_read.input_tokens': r.usage.cacheRead, 'gen_ai.usage.cache_creation.input_tokens': r.usage.cacheWrite, 'swarm.cost_usd': usd, 'swarm.reflect_question': user.slice(0, 6000), 'swarm.reflect_answer': r.text.slice(0, 2000) };
      if ('bad' in a) { this.note('reflect_failed', { look: kind, reason: a.bad, ms: this.now() - from, ...tokens }); close('no answer', { ...cost, 'swarm.reflect_reason': a.bad }); return undefined; }
      this.note('reflect_answer', { look: kind, word: a.word, ms: this.now() - from, facts_ms: factsMs, ...tokens, came_back: a.cameBack, runs_out: a.runsOut, left_behind: a.leftBehind, why: a.why, first_step: a.step, ...(a.message ? { message: a.message } : {}) });
      close('answered', { ...cost, 'swarm.reflect_word': a.word });
      return { answer: a, facts: got.facts, nests: got.nests, at: this.now() };
    } catch (e) {
      const reason = (e as Error).message.replace(/\s+/g, ' ').slice(0, 200);
      if (!this.stop.signal.aborted) this.note('reflect_failed', { look: kind, reason, ms: this.now() - from });
      close('failed', { 'swarm.reflect_reason': reason });
      return undefined;
    }
  }

  private async taken(r: Ready, tick: number): Promise<void> {
    const t = take(this.s, r.answer, r.facts, { at: this.now(), tick }, r.nests), x = t.decision;
    this.save();
    this.note('reflect_decision', { decision: x.id, word: x.word, step: x.step, why: x.why, measured_by: x.what ?? null, before: x.before ?? null, test_min: x.minutes, ...(t.held ? { wanted: t.held } : {}), ...(t.early ? { ended_early: t.early.id, because: t.early.ended } : {}), ...(x.again ? { for_team_review: true } : {}) });
    if (t.message) await this.d.tell(`I need help: ${t.message}`).catch(() => undefined);
  }

  /** At most two lines for the next prompt. */
  lines(): string[] { return this.on ? linesFor(this.s, this.d.fights()) : []; }

  /** The decision's own task, when no order goes before it; begun() counts it, ended() says how it went. */
  task(tick: number): { text: string; begun(): void; ended(claim?: FinishClaim): void } | undefined {
    const t = this.on && !this.flight?.ready ? taskFor(this.s, this.d.fights(), tick) : undefined; // an answer that waits may end the decision
    if (!t) return undefined;
    const x = t.decision;
    return { text: t.text, begun: () => { x.tries++; this.s.ownTicks = [...this.s.ownTicks ?? [], tick].slice(-OWN_AN_HOUR); this.save(); }, ended: (claim) => {
      if (claim?.status === 'done') x.stepDone = true;
      else if (claim?.status === 'blocked') { x.ended = claim.reason.slice(0, 200); this.note('reflect_ended', { decision: x.id, word: x.word, because: x.ended }); }
      this.save();
    } };
  }

  /** The end of the run: what is under way is given up. */
  close(): void { this.stop.abort(); }
}
