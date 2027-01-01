// swarm obs load: reads the project's own files, upserts them into Postgres, emits development metrics
// and the Loki feed. Re-runnable: unchanged data writes nothing and sends nothing twice.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, RUNTIME, headHash } from '../rig/src/paths.ts';
import { matrixPath, readMatrix } from '../rig/src/matrix.ts';
import { isPhaseLine, readLog, workLogPath, type Line } from '../rig/src/work.ts';
import { findSession, makeRun, normRunId, parseTranscript, transcriptsDir, type Msg, type Run, type SelfLink } from '../rig/src/usage.ts';
import { rowMemory, stamped, tail } from './incremental.ts';
import { LOADER_ERROR, psqlScript } from '../rig/src/obs.ts';
import { GIT_LOG_ARGS, TABLES, commitRows, evalGoalRows, evalRows, logRows, matrixRows, parseGitLog, parseSpans, sessionRows, traceRows, type SpanLine } from './rows.ts';
import { boardRows, playSessionRow, shadowRows } from './rows.ts';
import { sessionAlive, type Session } from '../rig/src/play.ts';
import { lit, pruneAllSql, pruneSql, upsertSql, type Row, type TableSpec } from './sqlgen.ts';
import { SERVICE, deliver, devMetrics, feedEvents, finishedPhaseSeconds, unsent } from './events.ts';
import { sendLog, sendMetrics } from './otlp.ts';
import { collectEnv, envMetrics } from './env.ts';

const LOADER_SENT: TableSpec = { table: 'loader_sent', cols: ['kind', 'key'], key: ['kind', 'key'] };
const tracesDir = (): string => process.env.FSWARM_TRACES ?? path.join(RUNTIME, 'traces');

type Counts = Map<string, { inserted: number; updated: number; deleted: number }>;

export type LoadResult = { counts: Counts; rows: Record<string, number>; metricsOk: boolean; logsSent: number; logsFailed: number; ms: number; warnings: string[]; failed: Record<string, string> };

function git(args: string[]): string {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout: 30_000, maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr ?? '').slice(0, 200)}`);
  return r.stdout;
}

const workLog = stamped(() => { const lines = readLog().lines; return { lines, rows: logRows(lines) }; });

/** The history is read again only when HEAD moved; the rows are made again also when the work log or the item ids did. */
let logged: { head: string; commits: ReturnType<typeof parseGitLog>; from?: Line[]; ids?: string; rows?: Row[] } | undefined;
function gitCommitRows(lines: Line[], itemIds: string[]): Row[] {
  const head = headHash(ROOT) ?? git(['rev-parse', 'HEAD']).trim(); // from the files: no git process every pass
  if (logged?.head !== head) logged = { head, commits: parseGitLog(git(GIT_LOG_ARGS)) };
  const ids = itemIds.join(' ');
  if (logged.from !== lines || logged.ids !== ids) Object.assign(logged, { from: lines, ids, rows: commitRows(logged.commits, lines, itemIds) });
  return logged.rows!;
}

const evalDir = (): string => process.env.FSWARM_EVAL_RESULTS ?? path.join(RUNTIME, 'eval/results');

// The readers below throw when their source is missing or unreadable: not read is not the same as empty.
function traceFiles(): string[] {
  const dir = tracesDir();
  return fs.readdirSync(dir).flatMap((run) => {
    const d = path.join(dir, run);
    return fs.statSync(d).isDirectory() ? fs.readdirSync(d).filter((f) => f.endsWith('.jsonl') && !f.endsWith('.model.jsonl')).map((f) => path.join(d, f)) : [];
  });
}

/** A trace file not written for this long is finished: its spans are dropped from memory and only its rows are kept. */
const TRACE_DONE_MS = 10 * 60_000;
type Trace = { spans: SpanLine[] | null; rows?: ReturnType<typeof traceRows> };
const traceTail = tail<Trace>(() => ({ spans: [] }), (t, text) => { for (const s of parseSpans(text)) t.spans!.push(s); t.rows = undefined; }, (t) => t.spans !== null);

function traceFileRows(file: string): ReturnType<typeof traceRows> {
  const { state, mtimeMs } = traceTail(file);
  const rows = (state.rows ??= traceRows(state.spans ?? []));
  if (Date.now() - mtimeMs > TRACE_DONE_MS) state.spans = null;
  return rows;
}

type Calls = { msgs: Msg[]; ids: Set<string>; links: SelfLink[] };
const transcriptTail = tail<Calls>(() => ({ msgs: [], ids: new Set(), links: [] }), (c, text) => {
  const p = parseTranscript(text);
  for (const m of p.msgs) if (!c.ids.has(m.id)) { c.ids.add(m.id); c.msgs.push(m); }
  for (const l of p.links) c.links.push(l);
});
const agentTypeOf = stamped((f): string | undefined => {
  try { const t = JSON.parse(fs.readFileSync(f, 'utf8')).agentType; return typeof t === 'string' ? t : undefined; } catch { return undefined; }
});
const sessionCache = new Map<string, { signature: string; rows: ReturnType<typeof sessionRows> }>();

/** The rows of one session (the lead's transcript and its sub-agents'), made again only when one of them or the work log changed. */
function sessionFileRows(file: string, lines: Line[], logSignature: string): ReturnType<typeof sessionRows> {
  const s = findSession(file);
  const parts: { id: string; kind: Run['kind']; agentType?: string; calls: Calls; version: number }[] = [];
  const add = (f: string, id: string, kind: Run['kind'], agentType?: string): void => {
    const { state, version } = transcriptTail(f);
    parts.push({ id, kind, agentType, calls: state, version });
  };
  add(s.lead, s.id, 'lead');
  if (fs.existsSync(s.subagents)) {
    for (const f of fs.readdirSync(s.subagents).filter((f) => /^agent-.*\.jsonl$/.test(f)).sort()) {
      let agentType: string | undefined;
      try { agentType = agentTypeOf(path.join(s.subagents, f.replace(/\.jsonl$/, '.meta.json'))); } catch { /* no meta: role stays generic */ }
      add(path.join(s.subagents, f), normRunId(f.replace(/\.jsonl$/, '')), 'agent', agentType);
    }
  }
  const signature = `${logSignature}|${parts.map((p) => `${p.version}:${p.agentType}`).join(',')}`;
  const hit = sessionCache.get(file);
  if (hit?.signature === signature) return hit.rows;
  const runs = parts.map((p): Run => {
    const msgs = [...p.calls.msgs].sort((a, b) => a.at - b.at);
    const links = p.kind === 'lead' ? [] : [...p.calls.links].sort((a, b) => a.at - b.at);
    return { ...makeRun(p.id, p.kind, '', p.agentType), msgs, links, first: msgs[0]?.at ?? 0, last: msgs[msgs.length - 1]?.at ?? 0 };
  });
  const rows = sessionRows({ dir: path.dirname(s.lead), id: s.id, runs }, lines);
  sessionCache.set(file, { signature, rows });
  return rows;
}

/** The line of psql output that says what went wrong: the rest is the rows of the statements before it. */
export const errorLine = (out: string): string => (out.split('\n').find((l) => /ERROR:|FATAL:/.test(l)) ?? out.slice(-200)).trim();

function run(sql: string, what: string): string[] {
  const r = psqlScript(sql, 120_000);
  if (!r.ok) throw new Error(`${what}: ${errorLine(r.out)}`);
  return r.out.split('\n').filter((l) => l.includes('|')); // command tags such as INSERT 0 5 are not results
}

export type Stmt = [table: string, sql: string];

/**
 * Runs all statements as one transaction. When that fails, runs each table's statements as its own
 * transaction, so one failing table does not keep the others stale.
 */
export function applyStatements(stmts: Stmt[], exec: (sql: string) => { ok: boolean; out: string }): { lines: string[]; failed: Record<string, string> } {
  const lines: string[] = [];
  const failed: Record<string, string> = {};
  const sqlOf = (s: Stmt[]): string => s.map((x) => x[1]).filter(Boolean).join('\n');
  const take = (out: string): void => void lines.push(...out.split('\n').filter((l) => l.includes('|')));
  const all = exec(sqlOf(stmts));
  if (all.ok) take(all.out);
  else for (const t of new Set(stmts.map((s) => s[0]))) {
    const sql = sqlOf(stmts.filter((s) => s[0] === t));
    if (!sql) continue;
    const r = exec(sql);
    if (r.ok) take(r.out);
    else failed[t] = errorLine(r.out);
  }
  return { lines, failed };
}

/** Records when each table was last loaded; a failed table keeps its ok_at and carries the error. */
export function loadStatusSql(tables: string[], failed: Record<string, string>): string {
  return [...new Set(tables)].map((t) => (t in failed
    ? `INSERT INTO swarm.load_status (name, failed_at, error) VALUES (${lit(t)}, now(), ${lit(failed[t])}) ON CONFLICT (name) DO UPDATE SET failed_at = now(), error = EXCLUDED.error;`
    : `INSERT INTO swarm.load_status (name, ok_at) VALUES (${lit(t)}, now()) ON CONFLICT (name) DO UPDATE SET ok_at = now(), error = NULL;`)).join('\n');
}

const boardFile = stamped((f) => boardRows(path.basename(path.dirname(f)), fs.readFileSync(f, 'utf8')));

/** The team board logs of every game under runtime/games (append-only, so the rows only grow). */
function boardEvents(): Row[] {
  const dir = path.join(RUNTIME, 'games');
  return fs.readdirSync(dir).flatMap((g) => {
    const f = path.join(dir, g, 'events.jsonl');
    return fs.existsSync(f) ? boardFile(f) : [];
  });
}

const shadowFile = stamped((f) => shadowRows(path.basename(path.dirname(f)), fs.readFileSync(f, 'utf8')));
const evalFile = stamped((f) => { const text = fs.readFileSync(f, 'utf8'); return { episodes: evalRows(text), goals: evalGoalRows(text) }; });

/** The Jev shadow logs of every agent (runtime/agents/NAME/shadow.jsonl and the rotated .1): history stays, the key is agent, time and reflex. */
function shadowAsks(): Row[] {
  const dir = path.join(RUNTIME, 'agents');
  return fs.readdirSync(dir).flatMap((a) => ['shadow.jsonl.1', 'shadow.jsonl'].flatMap((f) => {
    const p = path.join(dir, a, f);
    return fs.existsSync(p) ? shadowFile(p) : [];
  }));
}

/** The play sessions under runtime/play (one session.json each); a file that does not parse is skipped. */
function playSessions(): Row[] {
  const dir = path.join(RUNTIME, 'play');
  return fs.readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n, 'session.json');
    try {
      const s = JSON.parse(fs.readFileSync(p, 'utf8')) as Session;
      const r = playSessionRow(s as never, !s.ended && sessionAlive(s), fs.statSync(p).mtimeMs);
      return r ? [r] : [];
    } catch { return []; }
  });
}

export type Sources = {
  /** Rows of every table whose source was read; a table missing here was not read. */
  rows: Partial<Record<keyof typeof TABLES, Row[]>>;
  /** Table to reason, for the tables whose source was missing or failed. */
  unread: Record<string, string>;
  lines: Line[];
};

/** Reads every file source on its own, so one that fails leaves only its own tables unread. */
export function readSources(): Sources {
  const rows: Sources['rows'] = {};
  const unread: Record<string, string> = {};
  let lines: Line[] = [];
  let itemIds: string[] = [];
  const take = (tables: (keyof typeof TABLES)[], read: () => Sources['rows']): void => {
    try { Object.assign(rows, read()); } catch (e) {
      for (const t of tables) unread[t] = (e as Error).message.split('\n')[0];
    }
  };
  const need = (t: keyof typeof TABLES): void => { if (t in unread) throw new Error(unread[t]); };

  take(['item', 'stage', 'track'], () => {
    const m = matrixRows(readMatrix());
    itemIds = m.item.map((r) => String(r.id));
    return { item: m.item, stage: m.stage, track: m.track };
  });
  take(['phase_event', 'spend_line'], () => {
    const { lines: read, rows: l } = workLog(workLogPath()); // throws on a missing file, which readLog takes for an empty one
    lines = read;
    return { phase_event: l.phase_event, spend_line: l.spend_line };
  });
  take(['commit'], () => {
    need('item');
    need('phase_event');
    return { commit: gitCommitRows(lines, itemIds) };
  });
  take(['session', 'run', 'run_usage'], () => {
    need('phase_event');
    const dir = transcriptsDir();
    const log = fs.statSync(workLogPath());
    const out: Record<'session' | 'run' | 'run_usage', Row[]> = { session: [], run: [], run_usage: [] };
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort()) {
      const r = sessionFileRows(path.join(dir, f), lines, `${log.size}:${log.mtimeMs}`);
      for (const k of ['session', 'run', 'run_usage'] as const) for (const x of r[k]) out[k].push(x);
    }
    return out;
  });
  take(['agent_run', 'agent_step', 'model_call', 'tool_call', 'goal_result', 'run_flow'], () => {
    const out = { agent_run: [] as Row[], agent_step: [] as Row[], model_call: [] as Row[], tool_call: [] as Row[], goal_result: [] as Row[], run_flow: [] as Row[] };
    for (const f of traceFiles()) {
      const r = traceFileRows(f);
      for (const k of Object.keys(out) as (keyof typeof out)[]) for (const x of r[k]) out[k].push(x);
    }
    return out;
  });
  take(['eval_episode', 'eval_goal'], () => {
    const files = fs.readdirSync(evalDir()).filter((f) => f.endsWith('.jsonl')).sort().map((f) => evalFile(path.join(evalDir(), f)));
    return { eval_episode: files.flatMap((f) => f.episodes), eval_goal: files.flatMap((f) => f.goals) };
  });
  take(['shadow_ask'], () => ({ shadow_ask: shadowAsks() }));
  take(['play_session'], () => ({ play_session: playSessions() }));
  take(['board_event'], () => ({ board_event: boardEvents() }));
  return { rows, unread, lines };
}

const ORDER: (keyof typeof TABLES)[] = ['stage', 'track', 'item', 'phase_event', 'spend_line', 'commit', 'session', 'run', 'run_usage', 'env_status',
  'agent_run', 'agent_step', 'model_call', 'tool_call', 'goal_result', 'run_flow', 'shadow_ask', 'play_session', 'eval_episode', 'eval_goal', 'board_event'];

const PRUNED = ['item', 'stage', 'track', 'commit', 'goal_result', 'run_usage'];

/**
 * The upserts and prunes for what differs from what memory says is stored. Every table read is listed, with
 * empty SQL when nothing is new, so that its load time still moves.
 */
export function statements(read: Sources['rows'], memory: ReturnType<typeof rowMemory>): Stmt[] {
  const stmts: Stmt[] = [];
  const prunes: Stmt[] = [];
  for (const t of ORDER) {
    const all = read[t];
    if (!all) continue;
    if (t === 'env_status') { stmts.push([t, upsertSql(TABLES[t], all)]); continue; } // last_seen changes every pass
    const d = memory.delta(TABLES[t], all, PRUNED.includes(t));
    stmts.push([t, upsertSql(TABLES[t], d.rows)]);
    if (!d.changed) continue;
    if (t === 'goal_result') prunes.push([t, pruneSql(TABLES[t], 'trace_id', d.scopes('trace_id'))]); // a goal a replan dropped leaves no row
    if (t === 'run_usage') prunes.push([t, pruneSql(TABLES[t], 'run_id', d.scopes('run_id'))]);
    // These tables follow their source exactly; the others keep history (phase_event, spend_line, session, run, traces).
    if (t === 'item' || t === 'stage' || t === 'track' || t === 'commit') prunes.push([t, pruneAllSql(TABLES[t], all)]);
  }
  return [...stmts, ...prunes];
}

const memory = rowMemory();

export async function loadOnce(): Promise<LoadResult> {
  const t0 = Date.now();
  const { rows: read, unread, lines } = readSources();

  // The environment is read-only and bounded in time; when it cannot be read this pass keeps the rows of the last one.
  let env: Row[] | null = null;
  try { env = await collectEnv(); read.env_status = env; } catch (e) { unread.env_status = `environment: ${(e as Error).message.split('\n')[0]}`; }
  const warnings = [...new Set(Object.values(unread))].map((m) => `not read (${Object.keys(unread).filter((t) => unread[t] === m).join(', ')}): ${m}`);

  const stmts = statements(read, memory);

  // env_status follows the source exactly, also down to nothing (pruneAllSql keeps a table whose source read as empty).
  if (env && !env.length) stmts.push(['env_status', "WITH d AS (DELETE FROM swarm.env_status RETURNING 1) SELECT 'env_status-pruned|' || count(*) FROM d;"]);
  else if (env) stmts.push(['env_status', pruneAllSql(TABLES.env_status, env)]);

  const counts: Counts = new Map();
  const { lines: results, failed: tableErrors } = applyStatements(stmts, (sql) => psqlScript(sql, 120_000));
  for (const [t] of stmts) if (!(t in tableErrors)) memory.commit(t);
  // A table whose source was not read was not loaded: its ok_at keeps ageing and the reason is recorded.
  const failures = { ...unread, ...tableErrors };
  run(loadStatusSql([...stmts.map((s) => s[0]), ...Object.keys(unread)], failures), 'load status');
  for (const line of results) {
    const [t, a, b] = line.split('|');
    const pruned = t.endsWith('-pruned');
    const name = pruned ? t.slice(0, -7) : t;
    const c = counts.get(name) ?? { inserted: 0, updated: 0, deleted: 0 };
    if (pruned) c.deleted = Number(a); else { c.inserted = Number(a); c.updated = Number(b); }
    counts.set(name, c);
  }
  // Metrics: the loader is the one emitter for development data. Totals from a partly read source would be
  // too low, so the development metrics wait for a pass that read all of theirs.
  const commits = read.commit ?? [];
  let dev: ReturnType<typeof devMetrics> = [];
  if (read.item && read.commit && read.run && read.run_usage) {
    const roleOf = new Map(read.run.map((r) => [String(r.id), String(r.role)]));
    const usage = read.run_usage.map((r) => ({ ...r, role: roleOf.get(String(r.run_id)) ?? 'agent' }));
    const last = new Map<string, string>();
    for (const p of [...lines.filter(isPhaseLine)].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) last.set(p.item, p.phase);
    dev = devMetrics({
      usage, itemStates: read.item.map((r) => String(r.state)), currentPhases: read.item.map((r) => last.get(String(r.id)) ?? null),
      phaseSeconds: finishedPhaseSeconds(lines), commits: commits.length,
    });
  }
  const metricsOk = await sendMetrics({ service: SERVICE }, dev.concat(env ? envMetrics(env) : []));

  // Feed: each phase line and commit goes to Loki once.
  const sent = new Set(run("SELECT kind || '|' || key FROM swarm.loader_sent;", 'sent').map((s) => { const i = s.indexOf('|'); return `${s.slice(0, i)}\0${s.slice(i + 1)}`; }));
  const todo = unsent(feedEvents(read.phase_event ?? [], commits), sent);
  const { sent: logsSent, failed } = await deliver(todo,
    (e) => sendLog({ service: SERVICE }, { body: e.body, atMs: e.atMs, attrs: { kind: e.kind, item: e.item } }),
    (e) => void run(upsertSql(LOADER_SENT, [{ kind: e.kind, key: e.key }]), 'mark sent'));
  const rows: Record<string, number> = {};
  for (const line of run(Object.keys(TABLES).map((t) => `SELECT '${t}|' || count(*) FROM swarm."${t}";`).join('\n'), 'count')) {
    const [t, n] = line.split('|');
    rows[t] = Number(n);
    if (rows[t] < memory.size(t)) memory.forget(t); // the database holds less than was written (wiped): write it all again
  }

  return { counts, rows, metricsOk, logsSent, logsFailed: failed, ms: Date.now() - t0, warnings, failed: failures };
}

export function formatResult(r: LoadResult): string {
  const w = Math.max(...Object.keys(r.rows).map((k) => k.length));
  const out = ['TABLE'.padEnd(w) + '  ROWS  NEW  CHANGED  DELETED'];
  for (const [t, n] of Object.entries(r.rows)) {
    const c = r.counts.get(t);
    out.push(`${t.padEnd(w)}  ${String(n).padStart(4)}  ${String(c?.inserted ?? 0).padStart(3)}  ${String(c?.updated ?? 0).padStart(7)}  ${String(c?.deleted ?? 0).padStart(7)}`);
  }
  out.push(`metrics ${r.metricsOk ? 'sent' : 'NOT sent'}; log lines sent ${r.logsSent}${r.logsFailed ? `, ${r.logsFailed} failed` : ''}; ${(r.ms / 1000).toFixed(1)} s`);
  for (const x of r.warnings) out.push(`warning: ${x}`);
  return out.join('\n');
}

const mtime = (f: string): number => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

/** The one line a watching loader logs for a pass that changed something, or null for a quiet pass. */
export function changeLine(r: LoadResult): string | null {
  // env_status gets a new last_seen every pass: that alone is not a change worth logging
  const tables = [...r.counts].filter(([t, c]) => t !== 'env_status' && (c.inserted || c.updated || c.deleted)).map(([t]) => t);
  const said = [
    tables.length ? `changed: ${tables.join(', ')}` : '',
    r.logsSent ? `log lines sent ${r.logsSent}` : '',
    r.logsFailed ? `log lines failed ${r.logsFailed}` : '',
    r.metricsOk ? '' : 'metrics NOT sent',
  ].filter(Boolean);
  return said.length ? said.join('; ') : null;
}

/**
 * One log line when an error first appears and one when it is gone, however many passes it lasts.
 * With partial, the errors are not the whole picture (the pass itself failed): the active ones stay.
 */
export function errorLog(write: (line: string) => void): (errors: string[], partial?: boolean) => void {
  let active = new Set<string>();
  return (errors, partial = false) => {
    const now = new Set(partial ? [...active, ...errors] : errors);
    for (const e of now) if (!active.has(e)) write(`[${new Date().toISOString()}] load failed: ${e}`);
    for (const e of active) if (!now.has(e)) write(`[${new Date().toISOString()}] no longer failing: ${e}`);
    active = now;
  };
}

/** The longest pause between passes; the loader's beat is every second, so status does not take a pause for a dead loader. */
export const MAX_PAUSE_MS = 50_000; // the pages take a last_seen older than 60 s for a loader that is not running
/** The pause after a pass: the base one while there is news, doubling up to MAX_PAUSE_MS while there is none. */
export const nextPause = (pauseMs: number, baseMs: number, news: boolean): number => (news ? baseMs : Math.min(pauseMs * 2, MAX_PAUSE_MS));

/**
 * Loads, then again after a pause (intervalMs, longer while nothing is new) and whenever the work log or the
 * matrix changes, until stop() says so.
 */
export async function loadWatch(intervalMs: number, stop: () => boolean, beat: () => void = () => {}): Promise<void> {
  let seen = '';
  let first = true;
  let at = 0;
  let pause = intervalMs;
  const report = errorLog((l) => console.error(l));
  const pass = async () => {
    let news = false;
    try {
      const r = await loadOnce();
      const line = first ? `\n${formatResult(r)}` : changeLine(r); // the whole table once, then one line; quiet passes are not logged
      news = line !== null;
      if (line) console.log(`[${new Date().toISOString()}] ${line}`);
      report(Object.entries(r.failed).map(([t, m]) => `${t}: ${m}`));
      fs.rmSync(LOADER_ERROR, { force: true });
    } catch (e) {
      const m = (e as Error).message.split('\n')[0];
      report([m], true);
      try { fs.writeFileSync(LOADER_ERROR, m); } catch { /* the log line above stands */ }
    }
    first = false;
    pause = nextPause(pause, intervalMs, news);
    beat();
    at = Date.now();
    seen = `${mtime(workLogPath())}|${mtime(matrixPath())}`;
  };
  await pass();
  for (let tick = 1; !stop(); tick++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (stop()) break;
    if (tick % 10 === 0) beat(); // alive also through a long pause, without a file write every second
    if (Date.now() - at >= pause || seen !== `${mtime(workLogPath())}|${mtime(matrixPath())}`) await pass();
  }
}