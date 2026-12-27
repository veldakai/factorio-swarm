// Flow: how much of an agent's time the character stands still, and why, from a recorded trace (runtime/traces/RUN/AGENT.jsonl
// and its model sidecar). Also sorts every operator model call into a decision kind, to show which decisions are small enough for
// a cheaper rung. Read-only analysis: it never touches a game. Wall time equals game time at 60 ticks per second (checked by
// the evaluate spans, which carry the tick).
import fs from 'node:fs';
import path from 'node:path';
import type { SpanRecord } from './trace.ts';

// ---------- reading ----------

export function loadSpans(file: string): SpanRecord[] {
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as SpanRecord);
}

/** The model sidecar of a trace file (AGENT.jsonl gives AGENT.model.jsonl), by span id; empty when there is none. */
export function loadModelByspan(file: string): Map<string, any> {
  const side = file.replace(/\.jsonl$/, '.model.jsonl');
  const m = new Map<string, any>();
  if (!fs.existsSync(side)) return m;
  for (const l of fs.readFileSync(side, 'utf8').split('\n')) if (l.trim()) { const r = JSON.parse(l); m.set(r.spanId, r); }
  return m;
}

/** A run directory gives every agent file in it, a .jsonl file gives itself. */
export function traceFiles(target: string): string[] {
  if (fs.statSync(target).isDirectory()) return fs.readdirSync(target).filter((f) => f.endsWith('.jsonl') && !f.endsWith('.model.jsonl')).sort().map((f) => path.join(target, f));
  return [target];
}

// ---------- time ----------

const ms = (n: string): number => Number(BigInt(n) / 1_000_000n);
export type Cause = 'model' | 'wait' | 'team_wait' | 'stuck_wait' | 'gap';
export type Kind = Cause | 'motor' | 'look' | 'routine' | 'upkeep' | 'final_sequence' | 'craft_queue' | 'filler';
const IDLE: ReadonlySet<Kind> = new Set(['model', 'wait', 'team_wait', 'stuck_wait', 'gap']);
const WAITS: ReadonlySet<Kind> = new Set(['wait', 'team_wait', 'stuck_wait']);
/** The driver's wait spans and the attribute that says why. */
const WAIT_SPANS: ['team_wait' | 'stuck_wait', string][] = [['stuck_wait', 'swarm.wait_reason'], ['team_wait', 'swarm.team_wait_reason']];
const ROUTINES = new Set(['gather', 'refuel_round', 'power']);
const NOT_VISIBLE = new Set(['glance', 'open_playbook']); // answered from memory: no gesture
/** The explicit wait tools: wait (older traces) and wait_until, whose filler steps are cut out of it below. */
const isWait = (t: string): boolean => t === 'wait' || t === 'wait_until';
const isLook = (t: string): boolean => t.startsWith('look_') || t === 'glance' || t === 'open_playbook' || t === 'open_entity' || t === 'close_gui';

type Seg = { t0: number; t1: number; kind: Kind; step?: number; task?: number; tool?: string; why?: string };

export type Stall = { start: number; seconds: number; task: number; stepFrom: number; stepTo: number; causes: Partial<Record<Cause, number>>; why?: string[] };
export type Percentiles = { n: number; median: number; p95: number; max: number };

export type RunFlow = {
  file: string;
  seconds: number;
  /** Ticks per wall second between the first and last evaluate span; 60 means wall time is game time. */
  tickRate: number | null;
  /** Seconds per kind, summed. */
  by: Partial<Record<Kind, number>>;
  /** Strict idle: the character does nothing visible (model, explicit or harness wait, gap; a routine's own time is visible work: gather mines at hand speed, refuel_round walks), crafting queue counted as visible. */
  idleSeconds: number;
  idleShare: number;
  /** Seconds of the longest stall (idle in a row); 0 when there was none. */
  longestStall: number;
  modelCalls: Percentiles;
  /** Game seconds per operator model call. */
  secondsPerCall: number;
  /** Time from a failed tool call to the start of the next tool call. */
  afterFailure: Percentiles;
  stalls: Stall[];
  /** Explicit wait calls: how many, seconds in total and the median length. */
  waits: { n: number; seconds: number; median: number };
  /** At a random moment, seconds until the operator model is next asked anything: the time a chat line or an alarm waits for a decision. */
  nextDecision: Percentiles;
  actionsPerMinute: number;
  looksPerMinute: number;
  costUsd: number;
  decisions: Decision[];
};

const pct = (xs: number[]): Percentiles => {
  const s = [...xs].sort((a, b) => a - b);
  const at = (q: number) => (s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 0);
  return { n: s.length, median: at(0.5), p95: at(0.95), max: s.length ? s[s.length - 1] : 0 };
};

/** Hand-crafting seconds of a recipe from the game data (top-level recipe only, so a lower bound); needs a map name to time. */
export type RecipeTimes = Record<string, number>;

/** Merges the busy intervals of the crafting queue, each craft call adding its time after the queue empties. */
function craftBusy(spans: SpanRecord[], times: RecipeTimes): [number, number][] {
  const out: [number, number][] = [];
  let busyUntil = 0;
  const crafts = spans.filter((x) => (x.name === 'tool craft' && x.attributes['swarm.tool.ok'] === true) || (x.name === 'filler' && x.attributes['swarm.filler'] === 'craft' && x.attributes['swarm.filler_ok'] === true));
  for (const s of crafts.sort((a, b) => ms(a.endTimeUnixNano) - ms(b.endTimeUnixNano))) {
    let args: any = {};
    if (s.name === 'filler') args = { recipe: s.attributes['swarm.craft_recipe'], count: s.attributes['swarm.craft_count'] };
    else try { args = JSON.parse(String(s.attributes['swarm.tool.arguments'])); } catch { /* none */ }
    const secs = (times[args.recipe] ?? 0) * Math.max(1, Number(args.count) || 1) * 1000;
    if (!secs) continue;
    const start = Math.max(ms(s.endTimeUnixNano), busyUntil);
    busyUntil = start + secs;
    out.push([start, busyUntil]);
  }
  return out;
}

/** Cuts [t0,t1) of an idle segment by the crafting busy intervals: the covered part becomes craft_queue. */
function overlay(seg: Seg, busy: [number, number][], kind: Kind = 'craft_queue'): Seg[] {
  const out: Seg[] = [];
  let at = seg.t0;
  for (const [b0, b1] of busy) {
    if (b1 <= at || b0 >= seg.t1) continue;
    const s = Math.max(b0, at), e = Math.min(b1, seg.t1);
    if (s > at) out.push({ ...seg, t0: at, t1: s });
    out.push({ ...seg, t0: s, t1: e, kind });
    at = e;
  }
  if (at < seg.t1) out.push({ ...seg, t0: at, t1: seg.t1 });
  return out;
}

/** Task ordinal by span id, from the steps' parents: a task still running when the run was killed never wrote its own span. */
function taskIndex(spans: SpanRecord[]): Map<string, number> {
  const first = new Map<string, number>();
  for (const s of spans) if (s.name.startsWith('step ') && s.parentSpanId) first.set(s.parentSpanId, Math.min(first.get(s.parentSpanId) ?? Infinity, ms(s.startTimeUnixNano)));
  return new Map([...first.entries()].sort((a, b) => a[1] - b[1]).map(([id], i) => [id, i + 1]));
}

/** Traces from before December 22, 2026: the longest time one upkeep span, then written without a length, is taken to cover. */
const UPKEEP_BACK_MS = 90_000;

export function analyse(file: string, spans: SpanRecord[], model: Map<string, any>, times: RecipeTimes = {}): RunFlow {
  const byId = new Map(spans.map((s) => [s.spanId, s]));
  const taskIdx = taskIndex(spans);
  const stepOf = (s: SpanRecord): SpanRecord | undefined => byId.get(s.parentSpanId ?? '');
  const stepNo = (s: SpanRecord): number => Number(stepOf(s)?.attributes['swarm.step'] ?? 0);
  const taskNo = (s: SpanRecord): number => taskIdx.get(stepOf(s)?.parentSpanId ?? '') ?? 0;

  const leaves = spans.filter((s) => s.name.startsWith('chat ') || s.name.startsWith('tool ')).sort((a, b) => ms(a.startTimeUnixNano) - ms(b.startTimeUnixNano));
  const t0 = Math.min(...spans.map((s) => ms(s.startTimeUnixNano)));
  const t1 = Math.max(...spans.map((s) => ms(s.endTimeUnixNano)));
  // An upkeep span covers its own length. In old traces it was written when its round ended and has none (up to a millisecond or so): it then
  // covers the time back to the nearest earlier span border, at most UPKEEP_BACK_MS, so a long sleep that ends in a round stays idle.
  const borders = spans.flatMap((s) => [ms(s.startTimeUnixNano), ms(s.endTimeUnixNano)]).sort((a, b) => a - b);
  const upkeeps = spans.filter((s) => s.name === 'upkeep' && s.attributes['swarm.upkeep_ran'] === true).map((s): [number, number] => {
    const a = ms(s.startTimeUnixNano), b = ms(s.endTimeUnixNano);
    return [b - a > 2 ? a : Math.max(b - UPKEEP_BACK_MS, borders.findLast((x) => x < b - 50) ?? b), b];
  });
  const covers = (name: string): [number, number][] => spans.filter((s) => s.name === name).map((s): [number, number] => [ms(s.startTimeUnixNano), ms(s.endTimeUnixNano)]).sort((a, b) => a[0] - b[0]);
  // What covers a part of a gap, strongest first; only that part counts as it, the rest stays a gap.
  const layers: { kind: Kind; spans: [number, number][]; why?: string }[] = [
    { kind: 'final_sequence', spans: covers('final_sequence') },
    { kind: 'upkeep', spans: upkeeps.sort((a, b) => a[0] - b[0]) },
    ...WAIT_SPANS.flatMap(([kind, attr]) => spans.filter((s) => s.name === kind).map((s) => ({ kind, spans: [[ms(s.startTimeUnixNano), ms(s.endTimeUnixNano)] as [number, number]], why: String(s.attributes[attr] ?? '') }))),
  ];
  const busy = craftBusy(spans, times);

  const raw: Seg[] = [];
  let cursor = t0;
  const gap = (from: number, to: number) => {
    if (to <= from) return;
    let parts: Seg[] = [{ t0: from, t1: to, kind: 'gap' }];
    for (const l of layers) parts = parts.flatMap((p) => (p.kind === 'gap' ? overlay(p, l.spans, l.kind).map((q) => (q.kind === l.kind && l.why ? { ...q, why: l.why } : q)) : [p]));
    raw.push(...parts);
  };
  for (const s of leaves) {
    const a = Math.max(ms(s.startTimeUnixNano), cursor), b = Math.max(ms(s.endTimeUnixNano), a);
    gap(cursor, a);
    const tool = String(s.attributes['gen_ai.tool.name'] ?? '');
    let kind: Kind;
    if (s.name.startsWith('chat ')) kind = 'model';
    else if (isWait(tool)) kind = 'wait';
    else if (NOT_VISIBLE.has(tool)) kind = 'gap';
    else if (ROUTINES.has(tool) || s.attributes['swarm.routine.name']) kind = 'routine';
    else kind = isLook(tool) ? 'look' : 'motor';
    raw.push({ t0: a, t1: b, kind, step: stepNo(s), task: taskNo(s), tool: tool || undefined });
    cursor = b;
  }
  gap(cursor, t1);
  // The filler steps and the condition looks inside a wait_until call are visible work: they are cut out of the wait, which keeps only the idle rest.
  const fillers = spans.filter((s) => s.name === 'filler' && s.attributes['swarm.visible'] === true).map((s) => [ms(s.startTimeUnixNano), ms(s.endTimeUnixNano)] as [number, number]).sort((a, b) => a[0] - b[0]);
  const segs = raw.flatMap((g) => (WAITS.has(g.kind) && fillers.length ? overlay(g, fillers, 'filler') : [g])).flatMap((g) => (IDLE.has(g.kind) ? overlay(g, busy) : [g]));

  const by: Partial<Record<Kind, number>> = {};
  for (const g of segs) by[g.kind] = (by[g.kind] ?? 0) + (g.t1 - g.t0) / 1000;
  const seconds = (t1 - t0) / 1000;
  const idleSeconds = segs.filter((g) => IDLE.has(g.kind)).reduce((a, g) => a + (g.t1 - g.t0) / 1000, 0);

  // Stalls: runs of back-to-back idle segments.
  const stalls: Stall[] = [];
  let cur: Stall | null = null;
  let curEnd = 0;
  for (const g of segs) {
    if (!IDLE.has(g.kind)) { cur = null; continue; }
    const len = (g.t1 - g.t0) / 1000;
    if (!cur || g.t0 - curEnd > 1) {
      cur = { start: (g.t0 - t0) / 1000, seconds: 0, task: g.task ?? 0, stepFrom: g.step ?? 0, stepTo: g.step ?? 0, causes: {} };
      stalls.push(cur);
    }
    cur.seconds += len;
    cur.causes[g.kind as Cause] = (cur.causes[g.kind as Cause] ?? 0) + len;
    if (g.why) { const why = g.why.replace(/^waiting, nothing else to do: /, '').slice(0, 120); if (!cur.why?.includes(why)) (cur.why ??= []).push(why); }
    if (g.step) { if (!cur.stepFrom) cur.stepFrom = g.step; cur.stepTo = g.step; }
    if (g.task && !cur.task) cur.task = g.task;
    curEnd = g.t1;
  }
  stalls.sort((a, b) => b.seconds - a.seconds);

  const chats = leaves.filter((s) => s.name.startsWith('chat '));
  const durs = chats.map((s) => (ms(s.endTimeUnixNano) - ms(s.startTimeUnixNano)) / 1000);
  const tools = leaves.filter((s) => s.name.startsWith('tool '));
  const failReact: number[] = [];
  tools.forEach((s, i) => {
    if (s.attributes['swarm.tool.ok'] !== false) return;
    const next = tools.slice(i + 1).find((x) => stepNo(x) !== stepNo(s) || taskNo(x) !== taskNo(s));
    if (next) failReact.push((ms(next.startTimeUnixNano) - ms(s.endTimeUnixNano)) / 1000);
  });
  const waitSecs = tools.filter((s) => isWait(String(s.attributes['gen_ai.tool.name']))).map((s) => (ms(s.endTimeUnixNano) - ms(s.startTimeUnixNano)) / 1000);
  const starts = chats.map((s) => ms(s.startTimeUnixNano));
  const toNext: number[] = [];
  for (let t = t0, k = 0; t < t1; t += 1000) {
    while (k < starts.length && starts[k] <= t) k++;
    if (k < starts.length) toNext.push((starts[k] - t) / 1000);
  }
  const minutes = Math.max(seconds / 60, 1e-9);
  const act = tools.filter((s) => !isLook(String(s.attributes['gen_ai.tool.name'])) && !isWait(String(s.attributes['gen_ai.tool.name'])));
  const looks = tools.filter((s) => isLook(String(s.attributes['gen_ai.tool.name'])) && s.attributes['gen_ai.tool.name'] !== 'glance');

  const ev = spans.filter((s) => s.name === 'evaluate' && typeof s.attributes['swarm.tick'] === 'number').sort((a, b) => ms(a.startTimeUnixNano) - ms(b.startTimeUnixNano));
  const tickRate = ev.length > 1 && ms(ev[ev.length - 1].startTimeUnixNano) > ms(ev[0].startTimeUnixNano)
    ? (Number(ev[ev.length - 1].attributes['swarm.tick']) - Number(ev[0].attributes['swarm.tick'])) / ((ms(ev[ev.length - 1].startTimeUnixNano) - ms(ev[0].startTimeUnixNano)) / 1000) : null;

  return {
    file, seconds, tickRate, by, idleSeconds, idleShare: seconds ? idleSeconds / seconds : 0,
    longestStall: stalls[0]?.seconds ?? 0, modelCalls: pct(durs), secondsPerCall: chats.length ? seconds / chats.length : 0, afterFailure: pct(failReact), stalls: stalls.slice(0, 5),
    waits: { n: waitSecs.length, seconds: waitSecs.reduce((a, b) => a + b, 0), median: pct(waitSecs).median }, nextDecision: pct(toNext),
    actionsPerMinute: act.length / minutes, looksPerMinute: looks.length / minutes,
    costUsd: chats.reduce((a, s) => a + Number(s.attributes['swarm.cost_usd'] ?? 0), 0),
    decisions: classifyDecisions(spans, model),
  };
}

// ---------- decisions ----------

/** What the operator model decided at one call, by the shape of the situation (rules below, not a model). */
export type DecisionKind =
  | 'done_check'      // calls finish_task, or answers without a tool
  | 'wait'            // a wait call: keep waiting for something
  | 'after_failure'   // the step before had a failed tool: retry it or take another way
  | 'look'            // only observation tools: what to look at next
  | 'plan'            // first action of a task, or a step that chains three kinds of tool, or explains a change of approach in words
  | 'next_obvious'    // an action whose every position was in what it had just seen or done
  | 'pick';           // an action whose target or choice was not copied from what it saw
export const KINDS: DecisionKind[] = ['next_obvious', 'pick', 'look', 'after_failure', 'wait', 'done_check', 'plan'];
export type Decision = {
  task: number; step: number; spanId: string; kind: DecisionKind; sub?: 'retry' | 'reroute';
  calls: string[]; text: string; modelSeconds: number; outputTokens: number; failedTools?: string[];
};

const POS_TOL: Record<string, number> = { walk_to: 3 };
const REPLAN_WORDS = /\b(instead|rather than|new plan|different (way|approach|spot|patch)|give up|abandon|rework|switch(ing)? to|change (of )?(plan|approach))\b/i;

function pairs(text: string, into: [number, number][]): void {
  for (const m of text.matchAll(/(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/g)) into.push([Number(m[1]), Number(m[2])]);
  const walk = (v: any) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      if (typeof v.x === 'number' && typeof v.y === 'number') into.push([v.x, v.y]);
      Object.values(v).forEach(walk);
    }
  };
  try { walk(JSON.parse(text)); } catch { /* plain text */ }
}

function callPos(input: any): [number, number] | null {
  return typeof input?.x === 'number' && typeof input?.y === 'number' ? [input.x, input.y] : null;
}

export function classifyDecisions(spans: SpanRecord[], model: Map<string, any>): Decision[] {
  const byId = new Map(spans.map((s) => [s.spanId, s]));
  const taskIdx = taskIndex(spans);
  const toolsByStep = new Map<string, SpanRecord[]>();
  for (const s of spans) if (s.name.startsWith('tool ') && s.parentSpanId) (toolsByStep.get(s.parentSpanId) ?? toolsByStep.set(s.parentSpanId, []).get(s.parentSpanId)!).push(s);
  const chats = spans.filter((s) => s.name.startsWith('chat ') && s.attributes['swarm.rung'] === 'operator').sort((a, b) => ms(a.startTimeUnixNano) - ms(b.startTimeUnixNano));

  const out: Decision[] = [];
  let task = -1;
  let seen: [number, number][] = [];
  let prevFailed: string[] = [];
  for (const c of chats) {
    const step = byId.get(c.parentSpanId ?? '');
    const taskId = step?.parentSpanId ?? '';
    const stepNo = Number(step?.attributes['swarm.step'] ?? 0);
    const rec = model.get(c.spanId);
    if (taskIdx.get(taskId) !== task) { task = taskIdx.get(taskId) ?? 0; seen = []; prevFailed = []; }
    if (rec) for (const m of rec.request.messages as any[]) {
      if (typeof m.content === 'string') pairs(m.content, seen);
      else for (const b of m.content ?? []) {
        if (b.type === 'tool_result') pairs(typeof b.content === 'string' ? b.content : JSON.stringify(b.content), seen);
        if (b.type === 'tool_use') { const p = callPos(b.input); if (p) seen.push(p); }
      }
    }
    const uses: { name: string; input: any }[] = (rec?.response.content ?? []).filter((b: any) => b.type === 'tool_use').map((b: any) => ({ name: b.name, input: b.input }));
    const calls = (c.attributes['swarm.tool_calls'] as string[] | undefined) ?? uses.map((u) => u.name);
    const names = uses.length ? uses.map((u) => u.name) : calls.map((x) => x.replace(/\(.*$/s, ''));
    const text = String(c.attributes['swarm.text'] ?? '');
    const outTok = Number(c.attributes['gen_ai.usage.output_tokens'] ?? 0);
    let kind: DecisionKind;
    let sub: Decision['sub'];
    const motor = uses.filter((u) => !isLook(u.name) && !isWait(u.name));
    if (!names.length || names.includes('finish_task')) kind = 'done_check';
    else if (names.some(isWait)) kind = 'wait';
    else if (prevFailed.length) { kind = 'after_failure'; sub = names.some((n) => prevFailed.includes(n)) ? 'retry' : 'reroute'; }
    else if (names.every(isLook)) kind = 'look';
    else if (stepNo === 1 || new Set(names).size >= 3 || (text.length >= 150 && REPLAN_WORDS.test(text))) kind = 'plan';
    else {
      const withPos = motor.filter((u) => callPos(u.input));
      const derivable = withPos.length > 0 && withPos.length === motor.length && withPos.every((u) => {
        const p = callPos(u.input)!;
        const tol = POS_TOL[u.name] ?? 0.75;
        return seen.some(([x, y]) => Math.abs(x - p[0]) <= tol && Math.abs(y - p[1]) <= tol);
      });
      kind = derivable ? 'next_obvious' : 'pick';
    }
    out.push({ task, step: stepNo, spanId: c.spanId, kind, ...(sub ? { sub } : {}), calls, text, modelSeconds: (ms(c.endTimeUnixNano) - ms(c.startTimeUnixNano)) / 1000, outputTokens: outTok, ...(prevFailed.length ? { failedTools: prevFailed } : {}) });
    prevFailed = (toolsByStep.get(step?.spanId ?? '') ?? []).filter((t) => t.attributes['swarm.tool.ok'] === false).map((t) => String(t.attributes['gen_ai.tool.name']));
  }
  return out;
}

// ---------- report ----------

const f1 = (x: number) => x.toFixed(1);
const share = (x: number, of: number) => (of ? ((100 * x) / of).toFixed(0) + '%' : '-');

export function formatFlow(runs: RunFlow[]): string[] {
  const out: string[] = [];
  for (const r of runs) {
    out.push(r.file + ': ' + f1(r.seconds) + ' s' + (r.tickRate ? ' (game runs ' + f1(r.tickRate / 60) + 'x real time)' : ''));
    out.push('  idle (character does nothing visible) ' + f1(r.idleSeconds) + ' s = ' + share(r.idleSeconds, r.seconds));
    for (const k of ['model', 'wait', 'team_wait', 'stuck_wait', 'gap'] as Cause[]) out.push('    ' + k.padEnd(10) + f1(r.by[k] ?? 0).padStart(7) + ' s ' + share(r.by[k] ?? 0, r.seconds).padStart(4));
    out.push('  visible ' + (['motor', 'look', 'routine', 'upkeep', 'final_sequence', 'craft_queue', 'filler'] as Kind[]).map((k) => k + ' ' + share(r.by[k] ?? 0, r.seconds)).join(', '));
    out.push('  model calls ' + r.modelCalls.n + ': median ' + f1(r.modelCalls.median) + ' s, p95 ' + f1(r.modelCalls.p95) + ' s, max ' + f1(r.modelCalls.max) + ' s; one call per ' + f1(r.secondsPerCall) + ' game s; cost $' + r.costUsd.toFixed(3));
    out.push('  after a failed tool, next tool starts after: median ' + f1(r.afterFailure.median) + ' s, p95 ' + f1(r.afterFailure.p95) + ' s (' + r.afterFailure.n + ' failures)');
    out.push('  explicit waits ' + r.waits.n + ' (' + f1(r.waits.seconds) + ' s, median ' + f1(r.waits.median) + ' s); a moment picked at random is ' + f1(r.nextDecision.median) + ' s (p95 ' + f1(r.nextDecision.p95) + ' s) before the operator is next asked anything');
    out.push('  actions per minute ' + f1(r.actionsPerMinute) + ' (looks ' + f1(r.looksPerMinute) + ')');
    out.push('  longest stalls: ' + r.stalls.slice(0, 3).map((s) => f1(s.seconds) + ' s at ' + f1(s.start) + ' s, task ' + s.task + ' step ' + s.stepFrom + (s.stepTo !== s.stepFrom ? '-' + s.stepTo : '') + ' (' + Object.entries(s.causes).map(([k, v]) => k + ' ' + f1(v)).join(', ') + (s.why ? '; waiting: ' + s.why[0] + (s.why.length > 1 ? ' (+' + (s.why.length - 1) + ' more)' : '') : '') + ')').join('; '));
    const n = r.decisions.length;
    out.push('  decisions ' + n + ': ' + KINDS.map((k) => k + ' ' + r.decisions.filter((d) => d.kind === k).length).join(', '));
  }
  if (runs.length > 1) {
    const sum = (f: (r: RunFlow) => number) => runs.reduce((a, r) => a + f(r), 0);
    const all = sum((r) => r.seconds);
    out.push('all ' + runs.length + ' runs: ' + f1(all) + ' s, idle ' + share(sum((r) => r.idleSeconds), all) + ' (model ' + share(sum((r) => r.by.model ?? 0), all) + ', wait ' + share(sum((r) => (r.by.wait ?? 0) + (r.by.team_wait ?? 0) + (r.by.stuck_wait ?? 0)), all) + ', gap ' + share(sum((r) => r.by.gap ?? 0), all) + ')');
  }
  return out;
}

/** swarm flow TRACE [--json]: TRACE is a run directory, an agent trace file, or a run id under runtime/traces. */
export function flowCommand(target: string, opts: { json?: boolean; times?: RecipeTimes; tracesDir?: string } = {}): string[] {
  const resolved = fs.existsSync(target) ? target : opts.tracesDir ? path.join(opts.tracesDir, target) : target;
  if (!fs.existsSync(resolved)) throw new Error('flow: no such trace ' + target);
  const runs = traceFiles(resolved).map((f) => analyse(f, loadSpans(f), loadModelByspan(f), opts.times));
  if (opts.json) return [JSON.stringify(runs.map((r) => ({ ...r, decisions: r.decisions.map(({ text, ...d }) => d) })), null, 1)];
  return formatFlow(runs);
}

/** Writes one "flow" span with the run's idle share and longest stall, by the same code as swarm flow (agent/src/flow.ts analyse), so the dashboard shows the number the study measured. Never throws. */
export function emitFlow(tracer: import('./trace.ts').Tracer, file: string): void {
  try {
    const spans = loadSpans(file);
    if (!spans.length) return;
    const r = analyse(file, spans, new Map());
    tracer.startSpan('flow', { attributes: {
      'swarm.idle_share': Math.round(r.idleShare * 1000) / 1000, 'swarm.idle_seconds': Math.round(r.idleSeconds * 10) / 10, 'swarm.run_seconds': Math.round(r.seconds * 10) / 10,
      'swarm.longest_stall_seconds': Math.round(r.longestStall * 10) / 10, 'swarm.wait_seconds': Math.round((r.by.wait ?? 0) * 10) / 10, 'swarm.model_wait_seconds': Math.round((r.by.model ?? 0) * 10) / 10,
      'swarm.filler_seconds': Math.round((r.by.filler ?? 0) * 10) / 10,
    } }).end();
  } catch { /* a metric never breaks a run */ }
}
