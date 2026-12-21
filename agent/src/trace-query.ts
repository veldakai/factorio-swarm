// Trace query: read-only answers from recorded runs (runtime/traces/RUN/NAME.jsonl): tool failures, team board events, the goal
// timeline, the runs of a play session and a window of spans. Reuses the flow reader (loadSpans). Never touches a game or the model
// sidecars (NAME.model.jsonl holds prompts, not results).
import fs from 'node:fs';
import path from 'node:path';
import { loadSpans } from './flow.ts';
import type { SpanRecord } from './trace.ts';

export const SUBCOMMANDS = ['failures', 'board', 'goals', 'runs', 'timeline'] as const;
export type Sub = (typeof SUBCOMMANDS)[number];

export type TraceRun = { run: string; agent: string; file: string; session?: string; log?: string; segment?: string[] };
type Loaded = TraceRun & { spans: SpanRecord[]; t0: number };

const ms = (n: string): number => Number(BigInt(n) / 1_000_000n);
const f0 = (x: number): string => String(Math.round(x));
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '~' : s);
const isoTime = (t: number): string => new Date(t).toISOString().slice(11, 19);

// ---------- finding the runs ----------

/** Agent trace files of one run directory, optionally one agent. */
function runFiles(dir: string, run: string, name?: string): TraceRun[] {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl') && !f.endsWith('.model.jsonl')).sort()
    .map((f) => ({ run, agent: f.replace(/\.jsonl$/, ''), file: path.join(dir, f) })).filter((r) => !name || r.agent === name);
}

/** The "trace PATH" lines of an agent log split the log into one segment per run. */
function sessionRuns(sessionDir: string, session: string, tracesDir: string, name?: string): TraceRun[] {
  const out: TraceRun[] = [];
  for (const f of fs.readdirSync(sessionDir).filter((x) => /^agent-.+\.log$/.test(x)).sort()) {
    const agent = f.slice(6, -4);
    if (name && agent !== name) continue;
    const lines = fs.readFileSync(path.join(sessionDir, f), 'utf8').split('\n');
    // The log prints a run's report and summary, then its "trace PATH" line, then maybe "stopped (...)": before-lines and after-lines.
    let cur: TraceRun | undefined, before: string[] = [];
    for (const l of lines) {
      const m = /^trace (\/\S+\.jsonl)\s*$/.exec(l);
      if (m) { cur = { run: path.basename(path.dirname(m[1])), agent, file: fs.existsSync(m[1]) ? m[1] : path.join(tracesDir, path.basename(path.dirname(m[1])), path.basename(m[1])), session, log: path.join(sessionDir, f), segment: before }; out.push(cur); before = []; } else { before.push(l); if (cur && /^stopped \(/.test(l)) cur.segment?.push(l); }
    }
  }
  return out;
}

/** TARGET is a run id under tracesDir, a run directory, a trace file, or a play session name under playDir. */
export function resolveRuns(target: string, name: string | undefined, opts: { tracesDir: string; playDir: string }): TraceRun[] {
  const asRun = (d: string): TraceRun[] => runFiles(d, path.basename(d), name);
  let runs: TraceRun[];
  if (fs.existsSync(target) && fs.statSync(target).isFile()) runs = [{ run: path.basename(path.dirname(target)), agent: path.basename(target).replace(/\.jsonl$/, ''), file: target }];
  else if (fs.existsSync(path.join(opts.tracesDir, target))) runs = asRun(path.join(opts.tracesDir, target));
  else if (fs.existsSync(target) && fs.statSync(target).isDirectory() && !fs.existsSync(path.join(target, 'session.json'))) runs = asRun(target);
  else {
    const sd = fs.existsSync(path.join(opts.playDir, target)) ? path.join(opts.playDir, target) : target;
    if (!fs.existsSync(sd) || !fs.statSync(sd).isDirectory()) throw new Error('trace: no run, trace file or play session called ' + target);
    runs = sessionRuns(sd, path.basename(sd), opts.tracesDir, name);
  }
  runs = runs.filter((r) => fs.existsSync(r.file));
  if (!runs.length) throw new Error('trace: no trace files for ' + target + (name ? ' agent ' + name : ''));
  return runs;
}

function load(runs: TraceRun[]): Loaded[] {
  const spans = new Map<string, SpanRecord[]>();
  const get = (f: string) => spans.get(f) ?? (spans.set(f, loadSpans(f)), spans.get(f)!);
  const start = new Map<string, number>(); // a run starts at its earliest span over all its agent files
  const dirs = new Set(runs.map((r) => path.dirname(r.file)));
  for (const d of dirs) for (const f of runFiles(d, path.basename(d))) for (const s of get(f.file)) start.set(f.run, Math.min(start.get(f.run) ?? Infinity, ms(s.startTimeUnixNano)));
  return runs.map((r) => ({ ...r, spans: get(r.file), t0: start.get(r.run) ?? 0 })).sort((a, b) => a.t0 - b.t0 || a.agent.localeCompare(b.agent));
}

// ---------- failures ----------

/** A failure reason with numbers and coordinates replaced, so that the same cause groups together. */
export const normaliseReason = (r: string): string => r.replace(/-?\d+(?:\.\d+)?/g, 'N').replace(/\s+/g, ' ').trim();

export type FailureGroup = { tool: string; reason: string; count: number; first: number; last: number; examples: { run: string; agent: string; at: number; arguments: string }[] };

export function failures(runs: Loaded[]): { total: number; failed: number; groups: FailureGroup[] } {
  const groups = new Map<string, FailureGroup>();
  let total = 0, failed = 0;
  for (const r of runs) for (const s of r.spans) {
    if (!s.name.startsWith('tool ')) continue;
    total++;
    if (s.attributes['swarm.tool.ok'] !== false) continue;
    failed++;
    const tool = String(s.attributes['gen_ai.tool.name'] ?? s.name.slice(5));
    const reason = normaliseReason(String(s.attributes['swarm.tool.reason'] ?? s.status.message ?? '(no reason)'));
    const at = (ms(s.startTimeUnixNano) - r.t0) / 1000;
    const g = groups.get(tool + '\n' + reason) ?? { tool, reason, count: 0, first: at, last: at, examples: [] };
    g.count++; g.first = Math.min(g.first, at); g.last = Math.max(g.last, at);
    if (g.examples.length < 2) g.examples.push({ run: r.run, agent: r.agent, at, arguments: String(s.attributes['swarm.tool.arguments'] ?? '') });
    groups.set(tool + '\n' + reason, g);
  }
  return { total, failed, groups: [...groups.values()].sort((a, b) => b.count - a.count || a.tool.localeCompare(b.tool)) };
}

function formatFailures(f: ReturnType<typeof failures>): string[] {
  const out = [f.failed + ' of ' + f.total + ' tool calls failed'];
  for (const g of f.groups) {
    out.push(String(g.count).padStart(5) + '  ' + g.tool + ': ' + clip(g.reason, 70) + '  [' + f0(g.first) + 's..' + f0(g.last) + 's]');
    for (const e of g.examples) out.push('         e.g. ' + clip(e.run + ' ' + e.agent + ' ' + f0(e.at) + 's ' + e.arguments, 105));
  }
  return out;
}

// ---------- board ----------

const BOARD_LABEL: Record<string, string> = {
  claim_area: 'claim', claim_released: 'release', request_open: 'request', request_met: 'request met', message: 'message',
  task_claimed: 'task taken', task_joined: 'task taken', task_done: 'done', task_reopened: 'reopened', task_failed: 'failed',
  violation_refused: 'violation refused', claim_help: 'claim help', task_posted: 'task posted',
};
/** Board spans with the same kind and detail as one the other agent already wrote (every agent writes its own view) count once. */
export type BoardEvent = { at: number; agent: string; run: string; kind: string; label: string; text: string };

function boardText(kind: string, d: any): string {
  const rect = (r: any) => (r ? '(' + r.x1 + ',' + r.y1 + ')-(' + r.x2 + ',' + r.y2 + ')' : '');
  switch (kind) {
    case 'claim_area': return (d.claim ?? '') + ' ' + rect(d.rect) + ' ' + (d.purpose ?? '') + (d.human ? ' (human)' : '');
    case 'claim_released': return String(d.claim ?? '');
    case 'request_open': return (d.request ?? '') + ' ' + (d.text ?? '');
    case 'request_met': return (d.request ?? '') + ' from ' + (d.from ?? '?');
    case 'message': return 'to ' + (d.to ?? 'all') + ': ' + (d.text ?? '');
    case 'task_claimed': case 'task_joined': return String(d.task ?? '');
    case 'task_done': case 'task_reopened': case 'task_failed': return (d.task ?? '') + (d.reason ? ' (' + d.reason + ')' : '');
    case 'violation_refused': return (d.action ?? '') + ' ' + rect(d.rect) + ' owner ' + (d.owner ?? '?');
    default: return Object.entries(d).map(([k, v]) => k + '=' + (typeof v === 'object' ? JSON.stringify(v) : v)).join(' ');
  }
}

export function boardEvents(runs: Loaded[]): { events: BoardEvent[]; counts: Record<string, number> } {
  const events: BoardEvent[] = [];
  const seen = new Set<string>();
  for (const r of runs) for (const s of r.spans) {
    if (!s.name.startsWith('board ')) continue;
    const kind = String(s.attributes['swarm.board.kind'] ?? s.name.slice(6));
    if (kind === 'touch') continue; // every action in someone's area: noise, not an event
    let d: any = {};
    try { d = JSON.parse(String(s.attributes['swarm.board.detail'] ?? '{}')); } catch { /* keep empty */ }
    const key = r.run + '|' + s.attributes['swarm.board.at'] + '|' + kind + '|' + s.attributes['swarm.board.detail'];
    if (seen.has(key)) continue;
    seen.add(key);
    const at = (Number(s.attributes['swarm.board.at'] ?? ms(s.startTimeUnixNano)) - r.t0) / 1000;
    events.push({ at, agent: String(d.agent ?? s.attributes['swarm.agent'] ?? r.agent), run: r.run, kind, label: BOARD_LABEL[kind] ?? kind, text: boardText(kind, d) });
  }
  events.sort((a, b) => a.run.localeCompare(b.run) || a.at - b.at);
  const counts: Record<string, number> = {};
  for (const e of events) counts[e.label] = (counts[e.label] ?? 0) + 1;
  return { events, counts };
}

function formatBoard(b: ReturnType<typeof boardEvents>, multi: boolean): string[] {
  const out = b.events.map((e) => (multi ? e.run.slice(-6) + ' ' : '') + String(f0(e.at)).padStart(5) + 's ' + e.agent.padEnd(8) + e.label.padEnd(18) + clip(e.text, multi ? 80 : 86));
  out.push('counts: ' + (Object.entries(b.counts).sort((a, c) => c[1] - a[1]).map(([k, v]) => k + ' ' + v).join(', ') || 'no board events'));
  return out;
}

// ---------- goals ----------

export type GoalChange = { at: number; state: string };
export type GoalLine = { goal: string; firstDone: number | null; changes: GoalChange[]; end: string; /** Who told the verdict at the end (a teammate's word), when it was not this agent's own look. */ toldBy?: string };
export type GoalRun = { run: string; agent: string; goals: GoalLine[]; allDone: number | null; total: number };

/** Each evaluate span carries every goal's verdict; the charter span carries the verdicts at the end. */
export function goalTimeline(r: Loaded): GoalRun {
  const marks = r.spans.filter((s) => s.name === 'evaluate' || s.name === 'charter' || s.name === 'stage_change').sort((a, b) => ms(a.endTimeUnixNano) - ms(b.endTimeUnixNano));
  const by = new Map<string, GoalLine>();
  const last = new Map<string, string>();
  let allDone: number | null = null, total = 0;
  for (const s of marks) {
    const at = (ms(s.endTimeUnixNano) - r.t0) / 1000;
    if (s.name === 'stage_change') { allDone = null; continue; } // the goals of the next stage follow: 'all done' means the last stage
    for (const [k, v] of Object.entries(s.attributes)) {
      if (!k.startsWith('swarm.verdict.') || k.startsWith('swarm.verdict_age')) continue;
      const goal = k.slice('swarm.verdict.'.length), state = String(v);
      const g = by.get(goal) ?? { goal, firstDone: null, changes: [], end: state };
      by.set(goal, g);
      const before = last.get(goal);
      if (before !== state) {
        if (g.firstDone === null && state === 'done') g.firstDone = at;
        else if (g.firstDone !== null) g.changes.push({ at, state });
        last.set(goal, state);
      }
      g.end = state;
      if (s.attributes['swarm.verdict_source.' + goal] === 'told') g.toldBy = String(s.attributes['swarm.told_by.' + goal] ?? '?'); else delete g.toldBy;
    }
    const done = Number(s.attributes['swarm.goals_done']), tot = Number(s.attributes['swarm.goals_total']);
    if (Number.isFinite(tot) && tot > 0) { total = tot; if (allDone === null && done >= tot) allDone = at; }
  }
  return { run: r.run, agent: r.agent, goals: [...by.values()], allDone, total };
}

function formatGoals(gs: GoalRun[]): string[] {
  const out: string[] = [];
  for (const g of gs) {
    out.push(g.run + ' ' + g.agent + ': ' + g.goals.filter((x) => x.end === 'done').length + ' of ' + g.goals.length + ' goals done at the end; all done ' + (g.allDone === null ? 'never' : 'at ' + f0(g.allDone) + 's'));
    for (const x of g.goals) {
      const ch = x.changes.slice(0, 4).map((c) => f0(c.at) + 's ' + c.state).join(', ') + (x.changes.length > 4 ? ', +' + (x.changes.length - 4) + ' more' : '');
      out.push('  ' + clip(x.goal, 30).padEnd(31) + (x.firstDone === null ? 'never done' : 'done ' + f0(x.firstDone) + 's').padEnd(16) + 'end ' + (x.end + (x.toldBy ? ' (told by ' + x.toldBy + ')' : '')).padEnd(9) + clip(ch, 50));
    }
  }
  return out;
}

// ---------- runs ----------

export type RunLine = { run: string; agent: string; start: string; end: string; seconds: number; how: string; reason: string; steps: number | null; costUsd: number | null };

export function runLines(runs: Loaded[]): RunLine[] {
  return runs.map((r, i) => {
    const t1 = Math.max(...r.spans.map((s) => ms(s.endTimeUnixNano)));
    const charter = [...r.spans].reverse().find((s) => s.name === 'charter');
    const seg = r.segment ?? [];
    const sum = seg.map((l) => /^summary outcome=(\S+) goals=\S+ steps=(\d+) cost=([\d.]+)/.exec(l)).find(Boolean);
    const stop = seg.find((l) => /^(stuck|partial|failed|complete|done):/.test(l)) ?? seg.find((l) => /^stopped \(/.test(l));
    let how = String(charter?.attributes['swarm.outcome'] ?? sum?.[1] ?? 'no end recorded');
    const reason = stop ? clip(stop, 70) : '';
    const next = runs.slice(i + 1).find((x) => x.agent === r.agent && x.session === r.session);
    if (how === 'stopped' && next) how = 'stopped, restarted';
    const steps = charter ? Number(charter.attributes['swarm.steps']) : sum ? Number(sum[2]) : null;
    const costUsd = charter ? Number(charter.attributes['swarm.cost_usd']) : sum ? Number(sum[3]) : null;
    return { run: r.run, agent: r.agent, start: isoTime(r.t0), end: isoTime(t1), seconds: (t1 - r.t0) / 1000, how, reason, steps, costUsd };
  });
}

function formatRuns(ls: RunLine[]): string[] {
  const out = [];
  for (const l of ls) out.push(l.agent.padEnd(7) + l.run + ' ' + l.start + '-' + l.end + ' ' + (f0(l.seconds) + 's').padStart(6) + '  ' + l.how.padEnd(17) + (l.steps === null ? '    -' : String(l.steps).padStart(5)) + ' steps ' + (l.costUsd === null ? '-' : '$' + l.costUsd.toFixed(3)) + (l.reason ? '  ' + l.reason : ''));
  return out;
}

// ---------- timeline ----------

export type Line = { run: string; agent: string; at: number; kind: string; name: string; ok: string; text: string };

export function timeline(runs: Loaded[], from: number, to: number): Line[] {
  const out: Line[] = [];
  for (const r of runs) for (const s of r.spans) {
    const at = (ms(s.startTimeUnixNano) - r.t0) / 1000;
    if (at < from || at > to) continue;
    const a = s.attributes;
    const kind = s.name.split(' ')[0];
    const okAttr = a['swarm.tool.ok'] ?? a['swarm.filler_ok'] ?? a['swarm.upkeep_ok'];
    const ok = okAttr === true ? 'ok' : okAttr === false ? 'FAIL' : s.status.code === 'ERROR' ? 'FAIL' : '';
    const name = s.name.startsWith('tool ') ? s.name.slice(5) : s.name.startsWith('step ') ? s.name.slice(5) : s.name.startsWith('chat ') ? 'model' : s.name.startsWith('board ') ? s.name.slice(6) : s.name;
    const text = String(a['swarm.tool.reason'] ?? a['swarm.tool.arguments'] ?? a['swarm.board.detail'] ?? a['swarm.filler_line'] ?? a['swarm.upkeep_line'] ?? s.status.message ?? '');
    out.push({ run: r.run, agent: r.agent, at, kind, name, ok, text: text.replace(/\s+/g, ' ') });
  }
  return out.sort((a, b) => a.at - b.at || a.run.localeCompare(b.run));
}

function formatTimeline(ls: Line[], multi: boolean): string[] {
  return ls.map((l) => clip((multi ? l.run.slice(-6) + ' ' + l.agent + ' ' : '') + (l.at.toFixed(1) + 's').padStart(8) + ' ' + l.kind.padEnd(7) + clip(l.name, 18).padEnd(19) + l.ok.padEnd(5) + ' ' + l.text, 120));
}

// ---------- command ----------

export type TraceQueryOpts = { name?: string; json?: boolean; from?: number; to?: number; tracesDir: string; playDir: string };

/** swarm trace TARGET [NAME] SUBCOMMAND: lines to print. */
export function traceQuery(target: string, sub: string, opts: TraceQueryOpts): string[] {
  if (!(SUBCOMMANDS as readonly string[]).includes(sub)) throw new Error('trace: unknown subcommand ' + sub + ' (one of ' + SUBCOMMANDS.join(', ') + ')');
  if (sub === 'timeline' && (opts.from === undefined || opts.to === undefined || !(opts.to >= opts.from))) throw new Error('usage: swarm trace RUN [NAME] timeline --from SECONDS --to SECONDS');
  const runs = load(resolveRuns(target, opts.name, opts));
  const multi = new Set(runs.map((r) => r.run + r.agent)).size > 1;
  const emit = (data: unknown, text: string[]): string[] => (opts.json ? [JSON.stringify(data, null, 1)] : text);
  switch (sub as Sub) {
    case 'failures': { const f = failures(runs); return emit(f, formatFailures(f)); }
    case 'board': { const b = boardEvents(runs); return emit(b, formatBoard(b, new Set(runs.map((r) => r.run)).size > 1)); }
    case 'goals': { const g = runs.map(goalTimeline); return emit(g, formatGoals(g)); }
    case 'runs': { const l = runLines(runs); return emit(l, formatRuns(l)); }
    case 'timeline': { const l = timeline(runs, opts.from!, opts.to!); return emit(l, formatTimeline(l, multi)); }
  }
}
