// Live telemetry for one game-agent run: every finished span, a few metrics and log lines go to the OTLP collector
// (FSWARM_OTLP, default http://127.0.0.1:4318). The trace file stays the source of truth; this is a copy for Grafana.
// Nothing here is awaited on the action path: records are queued in memory, flushed on a timer and at the end of the run,
// and a failed or slow send is counted and dropped.
import { attrList, type Attrs as OtlpAttrs } from '../../obs/otlp.ts';
import { PART_NAMES, PARTS, partAttr, splitTokens, windowOf, type Chars } from './context.ts';
import { JOB_WORDS, jobOf, orderIn, orderPhrase } from '../../obs/tile-jobs.ts';
import type { Model, ModelRequest, ModelResponse } from './model.ts';
import { textOf } from './model.ts';
import type { AttrValue, SpanRecord } from './trace.ts';

export const DEFAULT_OTLP = 'http://127.0.0.1:4318';
export const SERVICE = 'factorio-swarm-agent';

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean }>;

export type TelemetryOptions = {
  agent: string;
  run: string;
  /** Charter name when the run is a charter run; a metric label. */
  charter?: string;
  endpoint?: string;
  fetch?: Fetch;
  /** Flush period. 0 turns the timer off (tests flush by hand). */
  flushMs?: number;
  /** Per-request limit. */
  timeoutMs?: number;
  /** Most spans and most log lines kept waiting; the oldest are dropped first. */
  maxQueue?: number;
};

/** Board events that become a log line (the stream tile's footer); the rest stay spans. */
const BOARD_NOTABLE = new Set(['request_met', 'touch', 'violation_refused']);

/** Upper bounds of the context size histogram, in tokens. */
export const CONTEXT_BUCKETS = [20_000, 40_000, 60_000, 80_000, 100_000, 120_000, 140_000, 160_000, 200_000, 250_000, 300_000, 400_000, 600_000, 800_000, 1_000_000];
type Hist = { attrs: OtlpAttrs; counts: number[]; count: number; sum: number };

export type TelemetryStats = { sent: number; dropped: number };

type LogLine = { atMs: number; severity: string; body: string; traceId: string; spanId: string; attrs: OtlpAttrs };
type Point = { value: number; attrs: OtlpAttrs };

const nanoOf = (ms: number) => String(BigInt(Math.round(ms)) * 1_000_000n);
const asAttr = (v: AttrValue): string | number | boolean => (Array.isArray(v) ? JSON.stringify(v) : v);
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const num = (v: AttrValue | undefined) => (typeof v === 'number' ? v : 0);
const str = (v: AttrValue | undefined) => (typeof v === 'string' ? v : '');
const ms = (r: SpanRecord) => Number((BigInt(r.endTimeUnixNano) - BigInt(r.startTimeUnixNano)) / 1_000_000n);

export class Telemetry {
  readonly stats: TelemetryStats = { sent: 0, dropped: 0 };
  /** Trace ids seen, in order; the first one is the run's trace. */
  readonly traceIds: string[] = [];
  private spans: SpanRecord[] = [];
  private logs: LogLine[] = [];
  private counters = new Map<string, Point & { name: string }>();
  private gauges = new Map<string, Point & { name: string }>();
  private contexts = new Map<string, Hist>();
  private goalStates = new Map<string, string>();
  private pendingText = '';
  private pendingEffort = '';
  private timer?: ReturnType<typeof setInterval>;
  private flushing?: Promise<void>;
  private closed = false;
  private closing?: Promise<TelemetryStats>;
  private readonly o: Required<Pick<TelemetryOptions, 'endpoint' | 'timeoutMs' | 'maxQueue'>> & TelemetryOptions;

  constructor(o: TelemetryOptions) {
    this.o = { ...o, endpoint: o.endpoint ?? process.env.FSWARM_OTLP ?? DEFAULT_OTLP, timeoutMs: o.timeoutMs ?? 1500, maxQueue: o.maxQueue ?? 2000 };
    if (o.flushMs !== 0) {
      this.timer = setInterval(() => { void this.flush(); }, o.flushMs ?? 2000);
      this.timer.unref();
    }
  }

  get endpoint(): string { return this.o.endpoint; }

  /** The sink to hand to the tracer. Never throws, never waits. */
  onSpan = (r: SpanRecord): void => {
    if (this.closed) return;
    try {
      if (!this.traceIds.includes(r.traceId)) this.traceIds.push(r.traceId);
      const span = this.withEffort(r);
      this.queue(this.spans, span);
      this.derive(span);
    } catch { /* telemetry must not break the run */ }
  };

  /** The model's own words from the call that just returned; attached to the chat span that ends next. */
  noteModelText(text: string): void { this.pendingText = text; }
  /** The effort of the call that just returned; put on the next model span that is neither a reflex nor a plan (those are not wrapped). */
  noteModelEffort(effort: string): void { this.pendingEffort = effort; }
  /** The hands used a measured GUI table instead of finding the control on screen (rig/src/layout.ts): counted, so it shows. */
  noteLayoutFallback(what: string): void { this.count('swarm.agent.gui_layout_fallbacks', { agent: this.o.agent, what }); }

  /**
   * The first request of a task: its kind (swarm.job), the goal it works on and what counts as done, for the live view (a task span only ends
   * with the task). Viewers see this line: an order is said as a short phrase (obs/tile-jobs.ts), never as the owner's side wrote it.
   */
  noteTaskStart(first: string): void {
    try {
      // The run's own head (run.ts: the name of an agent without a team, the owners' rules) is no part of the job.
      const prompt = first.replace(/^(?:You are [\w-]+, one of the players on this team\.\n\n)?(?:Rules from the owners\..*\n(?:- .*\n)*\n)?/, '');
      const j = jobOf(prompt);
      const goal = j.job === 'order' ? orderPhrase(orderIn(prompt) ?? '') : j.job === 'goal' ? j.title! : j.job === 'base' && !/^(?:You are |Your FIRST job)/m.test(prompt) ? cut(prompt.slice(j.at).replace(/\s+/g, ' '), 200) : JOB_WORDS[j.job].now;
      const check = (/^It counts as done when (.+)$/m.exec(prompt)?.[1] ?? '').replace(/\s*Only what you have looked at counts.*$/, '');
      this.queue(this.logs, { atMs: Date.now(), severity: 'INFO', body: `task goal: ${cut(goal, 300)}${check ? ` | done when ${cut(check, 300)}` : ''}`, traceId: this.traceIds[0] ?? '', spanId: '',
        attrs: { 'swarm.agent': this.o.agent, 'swarm.run': this.o.run, 'swarm.kind': 'task', 'swarm.job': j.job, ...(j.order ? { 'swarm.order': j.order } : {}), 'swarm.goal': cut(goal, 300), 'swarm.check': cut(check, 300) } });
    } catch { /* telemetry must not break the run */ }
  }

  /** A copy: the record is shared with the trace file's writer. */
  private withEffort(r: SpanRecord): SpanRecord {
    const rung = r.attributes['swarm.rung'];
    if (!this.pendingEffort || !r.name.startsWith('chat ') || rung === 'reflex' || rung === 'planner') return r;
    const effort = this.pendingEffort;
    this.pendingEffort = '';
    return { ...r, attributes: { ...r.attributes, 'swarm.effort': effort } };
  }

  private queue<T>(q: T[], item: T): void {
    q.push(item);
    if (q.length > this.o.maxQueue) { q.shift(); this.stats.dropped++; }
  }

  private count(name: string, attrs: OtlpAttrs, by = 1): void {
    const key = name + JSON.stringify(attrs);
    const c = this.counters.get(key);
    if (c) c.value += by; else this.counters.set(key, { name, value: by, attrs });
  }

  private gauge(name: string, attrs: OtlpAttrs, value: number): void {
    this.gauges.set(name + JSON.stringify(attrs), { name, value, attrs });
  }

  /**
   * The context size of one operator call: the latest as gauges and every call into a histogram. The gauges carry no model label,
   * so an agent has one current value across model changes. A model without a known window gives window 0: no share.
   * Only a call that carries its parts counts, so the planner, reflexes and chat follow-ups never overwrite the operator's value.
   */
  private context(a: SpanRecord['attributes'], model: string, rung: string, total: number): void {
    if (rung !== 'operator' || !total || a[partAttr('system')] === undefined) return;
    const agent = this.o.agent, labels = { agent, model, rung };
    this.gauge('swarm.agent.context_tokens', { agent }, total);
    this.gauge('swarm.agent.context_window_tokens', { agent }, windowOf(model) ?? 0);
    const chars = Object.fromEntries(PARTS.map((p) => [p, num(a[partAttr(p)])])) as Chars;
    for (const [p, n] of Object.entries(splitTokens(chars, total))) this.gauge('swarm.agent.context_part_tokens', { agent, part: PART_NAMES[p as keyof Chars] }, n);
    const key = JSON.stringify(labels);
    const h = this.contexts.get(key) ?? { attrs: labels, counts: new Array<number>(CONTEXT_BUCKETS.length + 1).fill(0), count: 0, sum: 0 };
    const at = CONTEXT_BUCKETS.findIndex((b) => total <= b);
    h.counts[at < 0 ? CONTEXT_BUCKETS.length : at]++;
    h.count++;
    h.sum += total;
    this.contexts.set(key, h);
  }

  private log(r: SpanRecord, severity: string, body: string, attrs: OtlpAttrs = {}): void {
    this.queue(this.logs, { atMs: Number(BigInt(r.endTimeUnixNano) / 1_000_000n), severity, body, traceId: r.traceId, spanId: r.spanId, attrs: { 'swarm.agent': this.o.agent, 'swarm.run': this.o.run, ...attrs } });
  }

  /** Metrics and log lines from one finished span. Labels: agent, model, effort, rung, tool, ok, charter, state, kind. */
  private derive(r: SpanRecord): void {
    const a = r.attributes;
    const agent = this.o.agent;
    if (r.name.startsWith('step ')) this.count('swarm.agent.steps', { agent });
    else if (r.name.startsWith('chat ')) {
      const model = str(a['gen_ai.response.model']) || str(a['gen_ai.request.model']);
      const rung = str(a['swarm.rung']);
      const failed = r.status.code === 'ERROR';
      const effort = str(a['swarm.effort']);
      this.count('swarm.agent.model_calls', { agent, model, rung, ok: !failed, ...(effort ? { effort } : {}) });
      const tokens: [string, number][] = [['input', num(a['gen_ai.usage.input_tokens'])], ['output', num(a['gen_ai.usage.output_tokens'])],
        ['cache_read', num(a['gen_ai.usage.cache_read.input_tokens'])], ['cache_write', num(a['gen_ai.usage.cache_creation.input_tokens'])]];
      for (const [kind, n] of tokens) if (n) this.count('swarm.agent.tokens', { agent, model, rung, kind }, n);
      this.context(a, model, rung, tokens[0][1] + tokens[2][1] + tokens[3][1]);
      const usd = num(a['swarm.cost_usd']);
      if (usd) this.count('swarm.agent.cost_usd', { agent, model, rung }, usd);
      const stop = str(a['swarm.stop_reason']);
      this.log(r, failed ? 'ERROR' : 'INFO',
        failed ? `model call failed: ${cut(r.status.message ?? '', 300)}`
          : `model ${model}${effort ? ` effort=${effort}` : ''} stop=${stop} in=${tokens[0][1]} out=${tokens[1][1]} cache_read=${tokens[2][1]} cost=$${usd.toFixed(4)} ${ms(r)}ms`,
        { 'swarm.kind': 'model', 'gen_ai.request.model': model, 'swarm.stop_reason': stop, 'swarm.cost_usd': usd });
      const text = this.pendingText;
      this.pendingText = '';
      if (text) this.log(r, 'INFO', `says: ${cut(text, 2000)}`, { 'swarm.kind': 'says' });
      const reflex = str(a['swarm.reflex']);
      if (reflex === 'chat-line') this.log(r, 'INFO', `heard: ${cut(str(a['swarm.answer']), 300)}`, { 'swarm.kind': 'heard' });
      else if (reflex === 'interpret-rule') this.log(r, 'INFO', `rule: ${cut(str(a['swarm.answer']), 300)}`, { 'swarm.kind': 'rule' });
    } else if (r.name.startsWith('tool ')) {
      const tool = str(a['gen_ai.tool.name']);
      const ok = a['swarm.tool.ok'] === true;
      this.count('swarm.agent.tool_calls', { agent, tool, ok });
      const reason = str(a['swarm.tool.reason']);
      this.log(r, ok ? 'INFO' : 'WARN', `tool ${tool} ${ok ? 'ok' : 'failed'}${reason ? ` reason=${cut(reason, 300)}` : ''} ${ms(r)}ms`,
        { 'swarm.kind': 'tool', 'gen_ai.tool.name': tool, 'swarm.tool.ok': ok, ...(reason ? { 'swarm.tool.reason': cut(reason, 300) } : {}), 'swarm.tool.arguments': cut(str(a['swarm.tool.arguments']), 500), 'swarm.duration_ms': ms(r) });
    } else if (r.name === 'filler') { // wait_until's coded work (visible) and its idle chunks
      const kind = str(a['swarm.filler']);
      if (kind === 'probe') return; // nothing was due
      const secs = (Number(BigInt(r.endTimeUnixNano) - BigInt(r.startTimeUnixNano)) / 1e9) || 0;
      this.count('swarm.agent.filler_steps', { agent, kind, ok: a['swarm.filler_ok'] !== false });
      this.count('swarm.agent.filler_seconds', { agent, kind, visible: a['swarm.visible'] === true }, secs);
    } else if (r.name === 'turret_ammo') { // one round of the ammunition duty (turret-ammo.ts)
      const n = (k: string) => num(a[`swarm.ammo_${k}`]);
      this.log(r, 'INFO', `turret_ammo changed=${n('changed')} refilled=${n('refilled')} rounds=${n('rounds')} plain=${n('plain')} left_alone=${n('left_alone')} seconds=${n('seconds')}`, { 'swarm.kind': 'turret_ammo' });
    } else if (r.name === 'duty_turns') { // the coded duties of ten minutes (duties.ts)
      this.log(r, a['swarm.duty_missed'] ? 'WARN' : 'INFO', `duties in ${num(a['swarm.duty_minutes'])} min: ${str(a['swarm.duty_line'])}`, { 'swarm.kind': 'duty_turns' });
    } else if (r.name === 'duty_error') {
      this.log(r, 'WARN', `duty ${str(a['swarm.duty'])} failed: ${cut(str(a['swarm.duty_error']), 300)}`, { 'swarm.kind': 'duty_error' });
    } else if (r.name === 'flow') { // the run's idle share and longest stall, the same numbers swarm flow prints
      const charter = this.o.charter ?? '';
      this.gauge('swarm.agent.idle_share', { agent, charter }, num(a['swarm.idle_share']));
      this.gauge('swarm.agent.longest_stall_seconds', { agent, charter }, num(a['swarm.longest_stall_seconds']));
      this.log(r, 'INFO', `flow idle_share=${num(a['swarm.idle_share'])} longest_stall=${num(a['swarm.longest_stall_seconds'])}s wait=${num(a['swarm.wait_seconds'])}s model=${num(a['swarm.model_wait_seconds'])}s filler=${num(a['swarm.filler_seconds'])}s`, { 'swarm.kind': 'flow' });
    } else if (r.name === 'claim') {
      const status = str(a['swarm.claim_status']);
      this.log(r, status === 'blocked' ? 'WARN' : 'INFO', `claim ${str(a['swarm.goal_id'])} ${status}: ${cut(str(a['swarm.claim_reason']), 300)} (check ${str(a['swarm.check_status'])})`,
        { 'swarm.kind': 'claim', 'swarm.claim_status': status });
    } else if (r.name === 'task') {
      const outcome = str(a['swarm.outcome']);
      const stopReason = str(a['swarm.stop_reason']);
      this.count('swarm.agent.tasks', { agent, outcome: outcome === 'stopped' ? `stopped_${stopReason}` : outcome });
      if (stopReason === 'budget') this.count('swarm.agent.budget_pauses', { agent });
      this.log(r, outcome === 'stopped' ? 'WARN' : 'INFO', `task ${outcome}${stopReason ? ` (${stopReason}): ${cut(str(a['swarm.stop_detail']), 300)}` : ''} steps=${num(a['swarm.steps'])} cost=$${num(a['swarm.cost_usd']).toFixed(4)}`,
        { 'swarm.kind': 'outcome', 'swarm.outcome': outcome });
    } else if (r.name.startsWith('board ') && BOARD_NOTABLE.has(str(a['swarm.board.kind']))) { // the stream tile's footer: who and what, never message text
      const kind = str(a['swarm.board.kind']);
      let d: Record<string, unknown> = {};
      try { d = JSON.parse(str(a['swarm.board.detail'])) as Record<string, unknown>; } catch { /* a detail cut at 500 characters */ }
      const word = (v: unknown) => (typeof v === 'string' && !v.startsWith('human:') ? cut(v, 60) : '');
      this.log(r, 'INFO', `board ${kind}`, { 'swarm.kind': 'board', 'swarm.board.kind': kind, ...(word(d.from) || word(d.owner) ? { 'swarm.board.with': word(d.from) || word(d.owner) } : {}),
        ...(word(d.act) ? { 'swarm.board.act': word(d.act) } : {}), ...(word(d.entity) ? { 'swarm.board.entity': word(d.entity) } : {}) });
    } else if (r.name === 'evaluate') {
      const charter = this.o.charter ?? '';
      const by = new Map<string, number>();
      for (const [k, v] of Object.entries(a)) {
        if (!k.startsWith('swarm.goal.')) continue;
        const id = k.slice('swarm.goal.'.length);
        const status = String(v).split(':')[0];
        by.set(status, (by.get(status) ?? 0) + 1);
        if (this.goalStates.get(id) !== String(v)) {
          this.goalStates.set(id, String(v));
          this.log(r, 'INFO', `goal ${id} ${cut(String(v), 300)}`, { 'swarm.kind': 'goal', 'swarm.goal_id': id, 'swarm.goal_status': status });
        }
      }
      for (const state of ['done', 'not_done', 'unknown', ...by.keys()]) this.gauge('swarm.agent.goals', { agent, charter, state }, by.get(state) ?? 0);
    } else if (r.name === 'charter') {
      const outcome = str(a['swarm.outcome']);
      this.log(r, outcome === 'complete' ? 'INFO' : 'WARN', `charter ${str(a['swarm.charter'])} ${outcome} tasks=${num(a['swarm.tasks'])} steps=${num(a['swarm.steps'])} goals_done=${num(a['swarm.goals_done'])}/${num(a['swarm.goals_total'])} cost=$${num(a['swarm.cost_usd']).toFixed(4)}`,
        { 'swarm.kind': 'outcome', 'swarm.outcome': outcome });
    }
  }

  private resource() {
    return { attributes: attrList({ 'service.name': SERVICE, 'swarm.agent': this.o.agent, 'swarm.run': this.o.run }) };
  }

  private async post(path: string, body: unknown): Promise<boolean> {
    const doFetch = this.o.fetch ?? (fetch as unknown as Fetch);
    try {
      const res = await doFetch(this.o.endpoint + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(this.o.timeoutMs) });
      return res.ok;
    } catch {
      return false;
    }
  }

  /** The requests for what is waiting now, and the sizes they carry. Spans and logs leave the queue; metrics are cumulative. */
  take(): { path: string; body: unknown; items: number }[] {
    const out: { path: string; body: unknown; items: number }[] = [];
    const spans = this.spans.splice(0);
    const logs = this.logs.splice(0);
    const resource = this.resource();
    const scope = { name: 'swarm-agent' };
    if (spans.length) {
      out.push({ path: '/v1/traces', items: spans.length, body: { resourceSpans: [{ resource, scopeSpans: [{ scope, spans: spans.map((s) => ({
        traceId: s.traceId, spanId: s.spanId, ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}), name: s.name, kind: s.kind === 'CLIENT' ? 3 : 1,
        startTimeUnixNano: s.startTimeUnixNano, endTimeUnixNano: s.endTimeUnixNano,
        attributes: attrList(Object.fromEntries(Object.entries(s.attributes).map(([k, v]) => [k, asAttr(v)]))),
        status: { code: s.status.code === 'OK' ? 1 : s.status.code === 'ERROR' ? 2 : 0, ...(s.status.message ? { message: s.status.message } : {}) },
      })) }] }] } });
    }
    if (logs.length) {
      out.push({ path: '/v1/logs', items: logs.length, body: { resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords: logs.map((l) => ({
        timeUnixNano: nanoOf(l.atMs), severityText: l.severity, body: { stringValue: l.body }, attributes: attrList(l.attrs), ...(l.traceId ? { traceId: l.traceId } : {}), ...(l.spanId ? { spanId: l.spanId } : {}),
      })) }] }] } });
    }
    if (this.counters.size || this.gauges.size) {
      const t = nanoOf(Date.now());
      const group = (m: Map<string, Point & { name: string }>) => {
        const by = new Map<string, Point[]>();
        for (const p of m.values()) by.set(p.name, [...(by.get(p.name) ?? []), p]);
        return [...by.entries()].map(([name, ps]) => ({ name, ps }));
      };
      const dp = (ps: Point[]) => ps.map((p) => ({ timeUnixNano: t, asDouble: p.value, attributes: attrList(p.attrs) }));
      const metrics = [
        ...group(this.counters).map(({ name, ps }) => ({ name, unit: '', sum: { dataPoints: dp(ps), aggregationTemporality: 2, isMonotonic: true } })),
        ...group(this.gauges).map(({ name, ps }) => ({ name, unit: '', gauge: { dataPoints: dp(ps) } })),
        ...(this.contexts.size ? [{ name: 'swarm.agent.context_size_tokens', unit: '', histogram: { aggregationTemporality: 2, dataPoints: [...this.contexts.values()].map((h) => (
          { timeUnixNano: t, count: h.count, sum: h.sum, bucketCounts: h.counts, explicitBounds: CONTEXT_BUCKETS, attributes: attrList(h.attrs) })) } }] : []),
        { name: 'swarm.agent.telemetry_dropped', unit: '', sum: { dataPoints: [{ timeUnixNano: t, asDouble: this.stats.dropped, attributes: attrList({ agent: this.o.agent }) }], aggregationTemporality: 2, isMonotonic: true } },
      ];
      out.push({ path: '/v1/metrics', items: 0, body: { resourceMetrics: [{ resource, scopeMetrics: [{ scope, metrics }] }] } });
    }
    return out;
  }

  /** Sends what is waiting. Never throws; a failed request drops its items and counts them. One flush at a time. */
  flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    const reqs = this.take();
    if (!reqs.length) return Promise.resolve();
    const p = Promise.all(reqs.map(async (r) => {
      const ok = await this.post(r.path, r.body);
      if (ok) this.stats.sent += r.items; else this.stats.dropped += r.items;
    })).then(() => undefined).finally(() => { this.flushing = undefined; });
    this.flushing = p;
    return p;
  }

  /** The last flush of the run, bounded by the request timeout. discard drops everything instead (a run that left no trace file). */
  close(discard = false): Promise<TelemetryStats> {
    this.closing ??= this.doClose(discard);
    return this.closing;
  }

  private async doClose(discard: boolean): Promise<TelemetryStats> {
    if (this.timer) clearInterval(this.timer);
    if (this.flushing) await this.flushing;
    if (discard) { this.spans = []; this.logs = []; } else await this.flush();
    this.closed = true;
    return { ...this.stats };
  }
}

/** A model that tells the telemetry what the model said, so the text can sit next to its model-call log line. */
export function telemetryModel(m: Model, t: Telemetry): Model {
  let noted: unknown; // the first message of the task that was told of: a call made again is the same task
  return {
    get id() { return m.id; },
    async call(req: ModelRequest, signal: AbortSignal): Promise<ModelResponse> {
      // A task begins: nothing answered yet. Its prompt may be followed by lines of the coded rungs. An answer to a chat line (only the chat tool) is no task.
      const first = req.messages[0], chatOnly = req.tools.length > 0 && req.tools.every((x) => x.name === 'chat');
      if (first !== noted && !chatOnly && typeof first?.content === 'string' && req.messages.every((x) => x.role === 'user')) { noted = first; t.noteTaskStart(first.content); }
      t.noteModelEffort(''); // a call that failed or was left behind leaves nothing for the next one
      const res = await m.call(req, signal);
      t.noteModelEffort(res.effort ?? '');
      t.noteModelText(textOf(res.content));
      return res;
    },
  };
}
