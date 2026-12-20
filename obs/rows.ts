// Turns the project's own files into table rows: pure functions, no database and no network.
import { createHash } from 'node:crypto';
import type { Matrix } from '../rig/src/matrix.ts';
import { allItems } from '../rig/src/matrix.ts';
import { costOf, isPhaseLine, isSpendLine, type Line, type PhaseLine } from '../rig/src/work.ts';
import { attribute, type Run, type Session } from '../rig/src/usage.ts';
import type { Row, TableSpec } from './sqlgen.ts';

const spec = (table: string, cols: string, key: string): TableSpec => ({ table, cols: cols.split(' '), key: key.split(' ') });
export const TABLES = {
  stage: spec('stage', 'id title goal ord', 'id'),
  track: spec('track', 'id title ord', 'id'),
  item: spec('item', 'id title track stage state note changed', 'id'),
  phase_event: spec('phase_event', 'line_id item phase occurred_at agent model note commit_hash run_id', 'line_id'),
  spend_line: spec('spend_line', 'line_id item occurred_at role agent model tokens ms est_cost_usd', 'line_id'),
  commit: spec('commit', 'hash committed_at author subject files_changed insertions deletions item', 'hash'),
  session: spec('session', 'id started_at ended_at', 'id'),
  run: spec('run', 'id session_id kind role agent_type model calls first_at last_at', 'id'),
  run_usage: spec('run_usage', 'run_id item model input output cache_read cache_write calls cost_usd', 'run_id item model'),
  agent_run: spec('agent_run', 'trace_id run agent charter charter_version goal playbooks outcome status tasks steps cost_usd started_at ended_at', 'trace_id'),
  agent_step: spec('agent_step', 'span_id trace_id step started_at duration_ms', 'span_id'),
  model_call: spec('model_call', 'span_id trace_id step_span model rung stop_reason input output cache_read cache_write cost_usd started_at duration_ms', 'span_id'),
  tool_call: spec('tool_call', 'span_id trace_id step_span tool ok reason started_at duration_ms', 'span_id'),
  loader_sent: spec('loader_sent', 'kind key', 'kind key'),
  env_status: spec('env_status', 'kind name port rcon_port pid connect running bridge last_seen profile cpu_pct memory_mb fps', 'kind name'),
  goal_result: spec('goal_result', 'trace_id goal_id status reason', 'trace_id goal_id'),
  board_event: spec('board_event', 'game n at kind agent detail', 'game n'),
  eval_episode: spec('eval_episode', 'id suite level case_id case_version case_hash seed slot verdict pass reason ticks wall_ms model_calls cost_usd attempts passes git_commit dirty started_at seed_set trace_id via_gate tool_calls tool_failures belief_agreement final_agreement false_done early_done early_done_lead_s time_to_know_ticks variant playbooks map_profile seed_set_version', 'id'),
  run_flow: spec('run_flow', 'trace_id run agent at idle_share idle_seconds run_seconds longest_stall_seconds wait_seconds model_wait_seconds filler_seconds', 'trace_id'),
  shadow_ask: spec('shadow_ask', 'agent at reflex version agree primary_model jev_model primary_ms jev_ms primary_confidence jev_confidence jev_error', 'agent at reflex'),
  play_session: spec('play_session', 'name server started_at agents agent_cap session_cap humans paused cap_reached team jev alive ended updated_at', 'name'),
  eval_goal: spec('eval_goal', 'episode_id goal leaf truth_first_tick agent_first_done_tick agent_final truth_final', 'episode_id goal'),
} as const;

// Until the runner writes the map profile and the seed-set version into each episode, they follow from when it ran:
// default game settings became the standard at commit abb8e6b (2026-12-20 07:28:01 UTC) and seed set version 2 at d97d750 (07:39:44 UTC).
export const DEFAULT_MAPS_FROM = Date.parse('2026-12-20T07:28:01Z');
export const SEED_SET_V2_FROM = Date.parse('2026-12-20T07:39:44Z');
const mapProfileOf = (e: Record<string, any>): string | null => (typeof (e.map ?? e.mapProfile) === 'string' ? (e.map ?? e.mapProfile) : Number.isFinite(Date.parse(e.startedAt)) ? (Date.parse(e.startedAt) < DEFAULT_MAPS_FROM ? 'peaceful' : 'default') : null);
const seedSetVersionOf = (e: Record<string, any>): number | null => (Number.isFinite(e.seedSetVersion) ? e.seedSetVersion : Number.isFinite(Date.parse(e.startedAt)) ? (Date.parse(e.startedAt) < SEED_SET_V2_FROM ? 1 : 2) : null);

/** Episode lines of an evaluation results file (runtime/eval/results/SUITE.jsonl) as eval_episode rows; other and malformed lines are skipped. */
export function evalRows(text: string): Row[] {
  const out: Row[] = [];
  for (const line of text.split('\n')) {
    let e: Record<string, any>;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || e.kind !== 'episode' || typeof e.id !== 'string' || typeof e.case !== 'string') continue;
    out.push({
      id: e.id, suite: e.suite, level: e.level, case_id: e.case, case_version: e.version, case_hash: e.hash ?? null, seed: e.seed ?? null, slot: e.slot ?? null,
      verdict: e.verdict, pass: e.pass === true, reason: e.reason || null, ticks: e.ticks ?? null, wall_ms: e.wallMs ?? null, model_calls: e.modelCalls ?? null,
      cost_usd: e.costUsd ?? null, attempts: e.attempts ?? null, passes: e.passes ?? null, git_commit: e.commit ?? null, dirty: e.dirty ?? null, started_at: e.startedAt, seed_set: e.seedSet ?? null, trace_id: e.traceId ?? null,
      via_gate: typeof e.viaGate === 'boolean' ? e.viaGate : null, tool_calls: e.toolCalls ?? null, tool_failures: e.toolFailures ?? null, belief_agreement: e.beliefAgreement ?? null, final_agreement: e.finalAgreement ?? null, false_done: e.earlyDone === undefined ? null : (e.falseDone ?? null), /* rows before the split counted every moment */ early_done: e.earlyDone ?? null, early_done_lead_s: e.earlyDoneLeadS ?? null, time_to_know_ticks: e.timeToKnowTicks ?? null, variant: e.variant ?? null, playbooks: Array.isArray(e.playbooks) ? e.playbooks.join(',') : null,
      map_profile: mapProfileOf(e), seed_set_version: seedSetVersionOf(e),
    });
  }
  return out;
}

/** Level 3 episodes carry one line per charter goal: when the game says it first held, when the agent first believed it. */
export function evalGoalRows(text: string): Row[] {
  const out: Row[] = [];
  for (const line of text.split('\n')) {
    let e: Record<string, any>;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || e.kind !== 'episode' || typeof e.id !== 'string' || !Array.isArray(e.goals)) continue;
    for (const g of e.goals) out.push({ episode_id: e.id, goal: g.goal, leaf: g.leaf === true, truth_first_tick: g.truthFirstTick ?? null, agent_first_done_tick: g.agentFirstDoneTick ?? null, agent_final: g.agentFinal ?? null, truth_final: typeof g.truthFinal === 'boolean' ? g.truthFinal : null });
  }
  return out;
}

const iso = (ms: number): string | null => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);

export function matrixRows(m: Matrix): { stage: Row[]; track: Row[]; item: Row[] } {
  return {
    stage: m.stages.map((s, i) => ({ id: s.id, title: s.title, goal: s.goal, ord: i })),
    track: m.tracks.map((t, i) => ({ id: t.id, title: t.title, ord: i })),
    item: allItems(m).map((l) => ({ id: l.item.id, title: l.item.title, track: l.track, stage: l.stage, state: l.item.state, note: l.item.note ?? null, changed: l.item.changed ?? null })),
  };
}

/** Identity of a work log line: a hash of its content, plus a counter for byte-identical lines, so lines that share item, phase and millisecond stay separate. */
export function lineIds(lines: Line[]): string[] {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    const h = createHash('sha256').update(JSON.stringify(l)).digest('hex').slice(0, 16);
    const n = seen.get(h) ?? 0;
    seen.set(h, n + 1);
    return n ? `${h}-${n}` : h;
  });
}

export function logRows(lines: Line[]): { phase_event: Row[]; spend_line: Row[] } {
  const ids = lineIds(lines);
  const withId = <T extends Line>(pick: (l: Line) => l is T, row: (l: T) => Row): Row[] => lines.flatMap((l, i) => (pick(l) ? [{ line_id: ids[i], ...row(l) }] : []));
  return {
    phase_event: withId(isPhaseLine, (l) => ({ item: l.item, phase: l.phase, occurred_at: l.at, agent: l.agent ?? null, model: l.model ?? null, note: l.note ?? null, commit_hash: l.commit ?? null, run_id: l.run ?? null })),
    spend_line: withId(isSpendLine, (l) => ({ item: l.item, occurred_at: l.at, role: l.role, agent: l.agent ?? null, model: l.model ?? null, tokens: l.tokens, ms: l.ms ?? null, est_cost_usd: costOf(l.tokens, l.model) })),
  };
}

// ---- git ----------------------------------------------------------------------------

export type GitCommit = { hash: string; at: string; author: string; subject: string; trailer?: string; files: number; insertions: number; deletions: number };

/** The git log format the parser expects. */
export const GIT_LOG_ARGS = ['log', '--numstat', '--format=%x1e%H%x1f%aI%x1f%an%x1f%s%x1f%(trailers:key=Item,valueonly,separator=%x2C)'];

export function parseGitLog(text: string): GitCommit[] {
  const out: GitCommit[] = [];
  for (const block of text.split('\x1e')) {
    if (!block.trim()) continue;
    const [head, ...stat] = block.split('\n');
    const [hash, at, author, subject, trailer] = head.split('\x1f');
    if (!/^[0-9a-f]{40}$/.test(hash ?? '') || !Number.isFinite(Date.parse(at))) continue;
    let files = 0, ins = 0, del = 0;
    for (const l of stat) {
      const m = /^(\d+|-)\t(\d+|-)\t/.exec(l);
      if (!m) continue;
      files++;
      ins += m[1] === '-' ? 0 : Number(m[1]);
      del += m[2] === '-' ? 0 : Number(m[2]);
    }
    out.push({ hash, at, author, subject: subject ?? '', ...(trailer?.trim() ? { trailer: trailer.trim().toLowerCase() } : {}), files, insertions: ins, deletions: del });
  }
  return out;
}

/**
 * The item a commit belongs to, from the strongest evidence down: a phase line of the work log that names the commit
 * hash (full or short, 7+ characters); an "Item: id" trailer; a subject that starts with the item id and a colon.
 * A word of the subject that merely equals an item id proves nothing ("Fix design doc typo"), so otherwise null.
 */
export function commitItem(c: { hash: string; subject: string; trailer?: string }, lines: PhaseLine[], itemIds: string[]): string | null {
  for (const l of lines) if (l.commit && l.commit.length >= 7 && c.hash.startsWith(l.commit)) return l.item;
  if (c.trailer && itemIds.includes(c.trailer)) return c.trailer;
  const subject = c.subject.toLowerCase();
  const hits = itemIds.filter((id) => subject.startsWith(id + ':') || new RegExp(`^${id.replace(/[^a-z0-9-]/g, '')}\\s+:`).test(subject));
  return hits.sort((a, b) => b.length - a.length)[0] ?? null;
}

export function commitRows(commits: GitCommit[], lines: Line[], itemIds: string[]): Row[] {
  const phases = lines.filter(isPhaseLine);
  return commits.map((c) => ({ hash: c.hash, committed_at: c.at, author: c.author, subject: c.subject, files_changed: c.files, insertions: c.insertions, deletions: c.deletions, item: commitItem(c, phases, itemIds) }));
}

// ---- transcripts --------------------------------------------------------------------

/** Rows for one session: the session, each run, and each run's usage by item and model. Numbers and ids only. */
export function sessionRows(s: Session, lines: Line[]): { session: Row[]; run: Row[]; run_usage: Row[] } {
  const links = lines.filter((l) => isPhaseLine(l) || 'link' in l) as { at: string; item: string; run?: string }[];
  const all = s.runs.flatMap((r) => r.msgs.map((m) => m.at));
  const run: Row[] = [];
  const usage: Row[] = [];
  for (const r of s.runs) {
    const counts = new Map<string, number>();
    for (const m of r.msgs) counts.set(m.model, (counts.get(m.model) ?? 0) + 1);
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    run.push({ id: r.id, session_id: s.id, kind: r.kind, role: r.role, agent_type: r.agentType ?? null, model: top, calls: r.msgs.length, first_at: iso(r.first), last_at: iso(r.last) });
    const a = attribute({ ...s, runs: [r as Run] }, links);
    for (const x of a.rows) usage.push({ run_id: r.id, item: x.item ?? '', model: x.model, input: x.tokens.input, output: x.tokens.output, cache_read: x.tokens.cacheRead, cache_write: x.tokens.cacheWrite, calls: x.calls, cost_usd: x.costUsd });
  }
  return { session: [{ id: s.id, started_at: iso(Math.min(...all)), ended_at: iso(Math.max(...all, 0)) }], run, run_usage: usage };
}

// ---- traces -------------------------------------------------------------------------

export type SpanLine = { traceId: string; spanId: string; parentSpanId: string | null; name: string; startTimeUnixNano: string; endTimeUnixNano: string; status?: { code?: string }; attributes?: Record<string, unknown>; resource?: Record<string, unknown> };

export function parseSpans(text: string): SpanLine[] {
  const out: SpanLine[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    try {
      const o = JSON.parse(raw);
      if (o && typeof o.traceId === 'string' && typeof o.spanId === 'string' && typeof o.name === 'string') out.push(o as SpanLine);
    } catch { /* a half-written last line */ }
  }
  return out;
}

const ms = (nano: string | undefined): number => Number(BigInt(nano ?? '0') / 1_000_000n);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const int = (v: unknown): number | null => { const n = num(v); return n === null ? null : Math.round(n); };

export function traceRows(spans: SpanLine[]): Record<'agent_run' | 'agent_step' | 'model_call' | 'tool_call' | 'goal_result' | 'run_flow', Row[]> {
  const out = { run_flow: [] as Row[], agent_run: [] as Row[], agent_step: [] as Row[], model_call: [] as Row[], tool_call: [] as Row[], goal_result: [] as Row[] };
  const byTrace = new Map<string, SpanLine[]>();
  for (const s of spans) byTrace.set(s.traceId, [...(byTrace.get(s.traceId) ?? []), s]);
  for (const [traceId, ss] of byTrace) {
    const flow = ss.find((s) => s.name === 'flow'); // written once at the end of a run (agent/src/flow.ts emitFlow)
    if (flow) {
      const f = flow.attributes ?? {};
      out.run_flow.push({
        trace_id: traceId, run: str(flow.resource?.['swarm.run']), agent: str(flow.resource?.['swarm.agent']), at: iso(ms(flow.endTimeUnixNano)),
        idle_share: num(f['swarm.idle_share']), idle_seconds: num(f['swarm.idle_seconds']), run_seconds: num(f['swarm.run_seconds']), longest_stall_seconds: num(f['swarm.longest_stall_seconds']),
        wait_seconds: num(f['swarm.wait_seconds']), model_wait_seconds: num(f['swarm.model_wait_seconds']), filler_seconds: num(f['swarm.filler_seconds']),
      });
    }
    const parentOf = new Map(ss.map((s) => [s.spanId, s]));
    const stepOf = (s: SpanLine): string | null => { const p = s.parentSpanId ? parentOf.get(s.parentSpanId) : undefined; return p && /^step \d+$/.test(p.name) ? p.spanId : null; };
    // The root span is written last (children first). Until it exists the run is still going: load what is known as 'running'.
    const root = ss.find((s) => !s.parentSpanId);
    const task = ss.find((s) => s.name === 'task');
    const a = root?.attributes ?? {};
    const ta = task?.attributes ?? {};
    const res = (root ?? task ?? ss[0]).resource ?? {};
    const steps = ss.filter((s) => /^step \d+$/.test(s.name));
    const playbooks = (Array.isArray(ta['swarm.playbooks']) ? ta['swarm.playbooks'] : Array.isArray(a['swarm.playbooks']) ? a['swarm.playbooks'] : []) as string[];
    const callCost = ss.filter((s) => s.name.startsWith('chat ')).reduce((t, s) => t + (num(s.attributes?.['swarm.cost_usd']) ?? 0), 0);
    out.agent_run.push({
      trace_id: traceId, run: str(res['swarm.run']), agent: str(a['swarm.agent'] ?? ta['swarm.agent'] ?? res['swarm.agent']), charter: str(a['swarm.charter']),
      charter_version: a['swarm.charter_version'] === undefined ? null : String(a['swarm.charter_version']), goal: str(ta['swarm.goal'] ?? a['swarm.goal']),
      playbooks, outcome: str(a['swarm.outcome']), status: root ? root.status?.code ?? null : 'running', tasks: int(a['swarm.tasks']) ?? ss.filter((s) => s.name === 'task').length,
      steps: int(a['swarm.steps']) ?? steps.length, cost_usd: root ? num(a['swarm.cost_usd']) : callCost,
      started_at: iso(root ? ms(root.startTimeUnixNano) : Math.min(...ss.map((s) => ms(s.startTimeUnixNano)))), ended_at: root ? iso(ms(root.endTimeUnixNano)) : null,
    });
    // Goal states: the finished run's own, or while it runs the latest evaluation only (one state per goal, never one row per evaluation).
    const evals = ss.filter((s) => s.name === 'evaluate').sort((x, y) => ms(x.endTimeUnixNano) - ms(y.endTimeUnixNano));
    const goalAttrs = Object.keys(a).some((k) => k.startsWith('swarm.goal.')) ? a : evals.at(-1)?.attributes ?? {};
    for (const [k, v] of Object.entries(goalAttrs)) {
      const g = /^swarm\.goal\.(.+)$/.exec(k);
      if (!g || typeof v !== 'string') continue;
      const i = v.indexOf(': ');
      out.goal_result.push({ trace_id: traceId, goal_id: g[1], status: i < 0 ? v : v.slice(0, i), reason: i < 0 ? null : v.slice(i + 2) });
    }
    for (const s of ss) {
      const x = s.attributes ?? {};
      const dur = ms(s.endTimeUnixNano) - ms(s.startTimeUnixNano);
      if (/^step \d+$/.test(s.name)) out.agent_step.push({ span_id: s.spanId, trace_id: traceId, step: int(x['swarm.step']) ?? Number(s.name.slice(5)), started_at: iso(ms(s.startTimeUnixNano)), duration_ms: dur });
      else if (s.name.startsWith('chat ')) out.model_call.push({
        span_id: s.spanId, trace_id: traceId, step_span: stepOf(s), model: str(x['gen_ai.request.model']) ?? s.name.slice(5), rung: x['swarm.rung'] === undefined ? null : String(x['swarm.rung']),
        stop_reason: str(x['swarm.stop_reason']), input: int(x['gen_ai.usage.input_tokens']), output: int(x['gen_ai.usage.output_tokens']),
        cache_read: int(x['gen_ai.usage.cache_read.input_tokens']), cache_write: int(x['gen_ai.usage.cache_creation.input_tokens']), cost_usd: num(x['swarm.cost_usd']),
        started_at: iso(ms(s.startTimeUnixNano)), duration_ms: dur,
      });
      else if (s.name.startsWith('tool ')) out.tool_call.push({
        span_id: s.spanId, trace_id: traceId, step_span: stepOf(s), tool: str(x['gen_ai.tool.name']) ?? s.name.slice(5),
        ok: typeof x['swarm.tool.ok'] === 'boolean' ? x['swarm.tool.ok'] : null, reason: str(x['swarm.tool.reason']), started_at: iso(ms(s.startTimeUnixNano)), duration_ms: dur,
      });
    }
  }
  return out;
}

/** Lines of an agent's shadow.jsonl (agent/src/jev.ts ShadowRecord) as shadow_ask rows; no input text is kept. A bad line is skipped. */
export function shadowRows(agent: string, text: string): Row[] {
  const out: Row[] = [];
  for (const line of text.split('\n')) {
    let e: Record<string, any>;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || typeof e.at !== 'string' || typeof e.reflex !== 'string' || !Number.isFinite(Date.parse(e.at))) continue;
    const side = (s: any) => (s && typeof s === 'object' ? s : {});
    const p = side(e.primary), j = side(e.jev);
    out.push({
      agent, at: new Date(e.at).toISOString(), reflex: e.reflex, version: num(e.version), agree: typeof e.agree === 'boolean' ? e.agree : null,
      primary_model: str(p.model), jev_model: str(j.model), primary_ms: num(p.ms), jev_ms: num(j.ms), primary_confidence: num(p.confidence), jev_confidence: num(j.confidence), jev_error: str(j.error),
    });
  }
  return out;
}

/** A play session file (runtime/play/NAME/session.json) as one play_session row. alive: the supervisor process is still there (decided by the caller). */
export function playSessionRow(s: Record<string, any>, alive: boolean, updatedAtMs: number): Row | null {
  if (!s || typeof s.name !== 'string') return null;
  const humans: string[] = Array.isArray(s.humans) ? s.humans.filter((h: unknown) => typeof h === 'string') : [];
  const agents: string[] = Array.isArray(s.agents) ? s.agents.map((a: any) => a?.name).filter((n: unknown) => typeof n === 'string') : [];
  return {
    name: s.name, server: str(s.server?.name), started_at: typeof s.startedAt === 'string' ? s.startedAt : null, agents: agents.join(','), agent_cap: num(s.agentCap), session_cap: num(s.sessionCap),
    humans: humans.join(','), paused: s.paused === true, cap_reached: s.capReached === true, team: s.team === true, jev: s.jev === true, alive, ended: typeof s.ended === 'string' ? s.ended : null, updated_at: iso(updatedAtMs),
  };
}

/** The lines of a game's team board log (runtime/games/GAME/events.jsonl) as board_event rows; a line that is not an event is skipped. */
export function boardRows(game: string, text: string): Row[] {
  const out: Row[] = [];
  text.split('\n').filter(Boolean).forEach((line, i) => {
    let e: Record<string, any>;
    try { e = JSON.parse(line); } catch { return; }
    if (!e || typeof e.kind !== 'string' || !Number.isFinite(e.at)) return;
    const { kind, at, agent, ...rest } = e;
    out.push({ game, n: i + 1, at: new Date(at).toISOString(), kind, agent: typeof agent === 'string' ? agent : null, detail: JSON.stringify(rest) });
  });
  return out;
}
