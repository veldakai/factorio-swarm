// swarm obs load: reads the project's own files, upserts them into Postgres, emits development metrics
// and the Loki feed. Re-runnable: unchanged data writes nothing and sends nothing twice.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, RUNTIME } from '../rig/src/paths.ts';
import { matrixPath, readMatrix } from '../rig/src/matrix.ts';
import { isPhaseLine, readLog, workLogPath } from '../rig/src/work.ts';
import { loadSession, transcriptsDir } from '../rig/src/usage.ts';
import { LOADER_ERROR, psqlScript } from '../rig/src/obs.ts';
import { GIT_LOG_ARGS, TABLES, commitRows, evalGoalRows, evalRows, logRows, matrixRows, parseGitLog, parseSpans, sessionRows, traceRows } from './rows.ts';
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

function gitLog(): string {
  const r = spawnSync('git', GIT_LOG_ARGS, { cwd: ROOT, encoding: 'utf8', timeout: 30_000, maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`git log failed: ${(r.stderr ?? '').slice(0, 200)}`);
  return r.stdout;
}

const evalDir = (): string => process.env.FSWARM_EVAL_RESULTS ?? path.join(RUNTIME, 'eval/results');

function traceFiles(): string[] {
  const dir = tracesDir();
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((run) => {
    const d = path.join(dir, run);
    return fs.statSync(d).isDirectory() ? fs.readdirSync(d).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(d, f)) : [];
  });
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

/** The team board logs of every game under runtime/games (append-only, so the rows only grow). */
function boardEvents(): Row[] {
  const dir = path.join(RUNTIME, 'games');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((g) => {
    const f = path.join(dir, g, 'events.jsonl');
    return fs.existsSync(f) ? boardRows(g, fs.readFileSync(f, 'utf8')) : [];
  });
}

/** The Jev shadow logs of every agent (runtime/agents/NAME/shadow.jsonl and the rotated .1): history stays, the key is agent, time and reflex. */
function shadowAsks(): Row[] {
  const dir = path.join(RUNTIME, 'agents');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((a) => ['shadow.jsonl.1', 'shadow.jsonl'].flatMap((f) => {
    const p = path.join(dir, a, f);
    return fs.existsSync(p) ? shadowRows(a, fs.readFileSync(p, 'utf8')) : [];
  }));
}

/** The play sessions under runtime/play (one session.json each); a file that does not parse is skipped. */
function playSessions(): Row[] {
  const dir = path.join(RUNTIME, 'play');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n, 'session.json');
    try {
      const s = JSON.parse(fs.readFileSync(p, 'utf8')) as Session;
      const r = playSessionRow(s as never, sessionAlive(s), fs.statSync(p).mtimeMs);
      return r ? [r] : [];
    } catch { return []; }
  });
}

export async function loadOnce(): Promise<LoadResult> {
  const t0 = Date.now();
  const warnings: string[] = [];
  const matrix = readMatrix();
  const { lines } = readLog();
  const m = matrixRows(matrix);
  const l = logRows(lines);
  const itemIds = m.item.map((r) => String(r.id));
  const commits = commitRows(parseGitLog(gitLog()), lines, itemIds);

  const sessions: Record<string, Row[]> = { session: [], run: [], run_usage: [] };
  const dir = transcriptsDir();
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort()) {
      const r = sessionRows(loadSession(path.join(dir, f)), lines);
      for (const k of Object.keys(sessions)) sessions[k].push(...(r as Record<string, Row[]>)[k]);
    }
  } else warnings.push(`no transcripts at ${dir}`);

  const traces: Record<string, Row[]> = { agent_run: [], agent_step: [], model_call: [], tool_call: [], goal_result: [], run_flow: [] };
  for (const f of traceFiles()) {
    const r = traceRows(parseSpans(fs.readFileSync(f, 'utf8')));
    for (const k of Object.keys(traces)) traces[k].push(...(r as Record<string, Row[]>)[k]);
  }

  const evalTexts: string[] = fs.existsSync(evalDir()) ? fs.readdirSync(evalDir()).filter((f) => f.endsWith('.jsonl')).sort().map((f) => fs.readFileSync(path.join(evalDir(), f), 'utf8')) : [];
  const evals: Row[] = evalTexts.flatMap(evalRows);
  const evalGoals: Row[] = evalTexts.flatMap(evalGoalRows);

  // The environment is read-only and bounded in time; when it cannot be read this pass keeps the rows of the last one.
  let env: Row[] | null = null;
  try { env = await collectEnv(); } catch (e) { warnings.push(`environment: ${(e as Error).message}`); }

  const all: [keyof typeof TABLES, Row[]][] = [
    ['stage', m.stage], ['track', m.track], ['item', m.item], ['phase_event', l.phase_event], ['spend_line', l.spend_line], ['commit', commits],
    ['session', sessions.session], ['run', sessions.run], ['run_usage', sessions.run_usage],
    ['env_status', env ?? []], ['agent_run', traces.agent_run], ['agent_step', traces.agent_step], ['model_call', traces.model_call], ['tool_call', traces.tool_call], ['goal_result', traces.goal_result], ['run_flow', traces.run_flow], ['shadow_ask', shadowAsks()], ['play_session', playSessions()],
    ['eval_episode', evals], ['eval_goal', evalGoals],
  ];
  const stmts: Stmt[] = all.map(([t, rows]) => [t, upsertSql(TABLES[t], rows)]);
  stmts.push(['board_event', upsertSql(TABLES.board_event, boardEvents())]);
  stmts.push(['goal_result', pruneSql(TABLES.goal_result, 'trace_id', traces.goal_result)]); // a goal a replan dropped leaves no row
  stmts.push(['run_usage', pruneSql(TABLES.run_usage, 'run_id', sessions.run_usage)]);
  // These tables follow their source exactly; the others keep history (phase_event, spend_line, session, run, traces).
  for (const [t, rows] of [['item', m.item], ['stage', m.stage], ['track', m.track], ['commit', commits]] as const) stmts.push([t, pruneAllSql(TABLES[t], rows)]);

  // env_status follows the source exactly, also down to nothing (pruneAllSql keeps a table whose source read as empty).
  if (env && !env.length) stmts.push(['env_status', "WITH d AS (DELETE FROM swarm.env_status RETURNING 1) SELECT 'env_status-pruned|' || count(*) FROM d;"]);
  else if (env) stmts.push(['env_status', pruneAllSql(TABLES.env_status, env)]);

  const counts: Counts = new Map();
  const { lines: results, failed: tableErrors } = applyStatements(stmts, (sql) => psqlScript(sql, 120_000));
  // An environment that could not be read was not loaded: its ok_at keeps ageing.
  run(loadStatusSql(stmts.map((s) => s[0]).filter((t) => env || t !== 'env_status'), tableErrors), 'load status');
  for (const line of results) {
    const [t, a, b] = line.split('|');
    const pruned = t.endsWith('-pruned');
    const name = pruned ? t.slice(0, -7) : t;
    const c = counts.get(name) ?? { inserted: 0, updated: 0, deleted: 0 };
    if (pruned) c.deleted = Number(a); else { c.inserted = Number(a); c.updated = Number(b); }
    counts.set(name, c);
  }
  // Metrics: the loader is the one emitter for development data.
  const roleOf = new Map(sessions.run.map((r) => [String(r.id), String(r.role)]));
  const usage = sessions.run_usage.map((r) => ({ ...r, role: roleOf.get(String(r.run_id)) ?? 'agent' }));
  const phases = lines.filter(isPhaseLine);
  const last = new Map<string, string>();
  for (const p of [...phases].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) last.set(p.item, p.phase);
  const metricsOk = await sendMetrics({ service: SERVICE }, devMetrics({
    usage, itemStates: m.item.map((r) => String(r.state)), currentPhases: itemIds.map((id) => last.get(id) ?? null),
    phaseSeconds: finishedPhaseSeconds(lines), commits: commits.length,
  }).concat(env ? envMetrics(env) : []));

  // Feed: each phase line and commit goes to Loki once.
  const sent = new Set(run("SELECT kind || '|' || key FROM swarm.loader_sent;", 'sent').map((s) => { const i = s.indexOf('|'); return `${s.slice(0, i)}\0${s.slice(i + 1)}`; }));
  const todo = unsent(feedEvents(l.phase_event, commits), sent);
  const { sent: logsSent, failed } = await deliver(todo,
    (e) => sendLog({ service: SERVICE }, { body: e.body, atMs: e.atMs, attrs: { kind: e.kind, item: e.item } }),
    (e) => void run(upsertSql(LOADER_SENT, [{ kind: e.kind, key: e.key }]), 'mark sent'));
  const rows: Record<string, number> = {};
  for (const line of run(Object.keys(TABLES).map((t) => `SELECT '${t}|' || count(*) FROM swarm."${t}";`).join('\n'), 'count')) {
    const [t, n] = line.split('|');
    rows[t] = Number(n);
  }

  return { counts, rows, metricsOk, logsSent, logsFailed: failed, ms: Date.now() - t0, warnings, failed: tableErrors };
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

/** One log line when an error first appears and one when it is gone, however many passes it lasts. */
export function errorLog(write: (line: string) => void): (errors: string[]) => void {
  let active = new Set<string>();
  return (errors) => {
    const now = new Set(errors);
    for (const e of now) if (!active.has(e)) write(`[${new Date().toISOString()}] load failed: ${e}`);
    for (const e of active) if (!now.has(e)) write(`[${new Date().toISOString()}] no longer failing: ${e}`);
    active = now;
  };
}

/** Loads, then again every intervalMs and whenever the work log or the matrix changes, until stop() says so. */
export async function loadWatch(intervalMs: number, stop: () => boolean, beat: () => void = () => {}): Promise<void> {
  let seen = '';
  let first = true;
  let at = 0;
  const report = errorLog((l) => console.error(l));
  const pass = async () => {
    try {
      const r = await loadOnce();
      // env_status gets a new last_seen every pass: that alone is not a change worth logging
      const changed = [...r.counts].some(([t, c]) => t !== 'env_status' && (c.inserted || c.updated || c.deleted)) || r.logsSent > 0 || !r.metricsOk || r.logsFailed > 0;
      if (changed || first) console.log(`[${new Date().toISOString()}]\n${formatResult(r)}`); // quiet passes are not logged
      report(Object.entries(r.failed).map(([t, m]) => `${t}: ${m}`));
      fs.rmSync(LOADER_ERROR, { force: true });
    } catch (e) {
      const m = (e as Error).message.split('\n')[0];
      report([m]);
      try { fs.writeFileSync(LOADER_ERROR, m); } catch { /* the log line above stands */ }
    }
    first = false;
    beat();
    at = Date.now();
    seen = `${mtime(workLogPath())}|${mtime(matrixPath())}`;
  };
  await pass();
  while (!stop()) {
    await new Promise((r) => setTimeout(r, 1000));
    if (stop()) break;
    if (Date.now() - at >= intervalMs || seen !== `${mtime(workLogPath())}|${mtime(matrixPath())}`) await pass();
  }
}