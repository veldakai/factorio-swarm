// swarm obs: brings the observability stack (podman pod: grafana/otel-lgtm + postgres) up and down.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, RUNTIME } from './paths.ts';
import { isRunning, sleep, spawnDetached, stopProcess } from './proc.ts';

export const OBS_DIR = path.join(ROOT, 'obs');
export const DATA_DIR = path.join(RUNTIME, 'obs');
export const ENV_FILE = path.join(DATA_DIR, 'obs.env');

export const POD = 'swarm-obs';
export const LGTM = { name: 'swarm-obs-lgtm', image: 'docker.io/grafana/otel-lgtm:0.44.0', volume: 'swarm-obs-lgtm-data' };
export const PG = { name: 'swarm-obs-postgres', image: 'docker.io/library/postgres:18.7-alpine3.25', volume: 'swarm-obs-pg-data' };

/** Host ports, all bound to 127.0.0.1. [host, container]. */
export const PORTS = {
  grafana: [3030, 3000],
  otlp: [4318, 4318],
  prometheus: [9090, 9090],
  loki: [3100, 3100],
  tempo: [3200, 3200],
  postgres: [5433, 5432],
} as const;
const host = (k: keyof typeof PORTS): number => PORTS[k][0];

export type ObsCommand = { cmd: 'up' | 'down' | 'status' | 'reset' | 'load' | 'check'; watch?: boolean; shots?: boolean };

export function parseObsArgs(sub: string | undefined, rest: string[]): ObsCommand {
  if (sub === 'up' || sub === 'down' || sub === 'status') {
    if (rest.length) throw new Error(`swarm obs ${sub} takes no arguments`);
    return { cmd: sub };
  }
  if (sub === 'check') {
    if (rest.length > 1 || (rest.length === 1 && rest[0] !== '--shots')) throw new Error('usage: swarm obs check [--shots]');
    return { cmd: 'check', shots: rest.length === 1 };
  }
  if (sub === 'load') {
    if (rest.length > 1 || (rest.length === 1 && rest[0] !== '--watch')) throw new Error('usage: swarm obs load [--watch]');
    return { cmd: 'load', watch: rest.length === 1 };
  }
  if (sub === 'reset') {
    if (rest.length !== 1 || rest[0] !== '--yes') throw new Error('swarm obs reset removes all stored telemetry and records: add --yes to confirm');
    return { cmd: 'reset' };
  }
  throw new Error('usage: swarm obs up|down|status|load [--watch]|check [--shots]|reset --yes');
}

// ---- pure helpers -------------------------------------------------------------------

/** Migration files are NNNN_name.sql; returns them in order, ignoring anything else. */
export function migrationFiles(names: string[]): string[] {
  return names.filter((n) => /^\d{4}_[a-z0-9_]+\.sql$/.test(n)).sort();
}

export const pendingMigrations = (files: string[], applied: string[]): string[] => files.filter((f) => !applied.includes(f));

export const checksum = (sql: string): string => createHash('sha256').update(sql).digest('hex').slice(0, 16);

/** One migration as a script that also records itself; run with psql --single-transaction. */
export function migrationScript(name: string, sql: string): string {
  return `${sql}\nINSERT INTO public.schema_migrations (name, checksum) VALUES ('${name}', '${checksum(sql)}');\n`;
}

export const MIGRATIONS_TABLE = 'CREATE TABLE IF NOT EXISTS public.schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());';

export type Secrets = { grafanaPassword: string; pgPassword: string };

export const newSecrets = (): Secrets => ({ grafanaPassword: randomBytes(12).toString('hex'), pgPassword: randomBytes(12).toString('hex') });

export function envText(s: Secrets): string {
  return [
    'GF_SECURITY_ADMIN_USER=admin',
    `GF_SECURITY_ADMIN_PASSWORD=${s.grafanaPassword}`,
    'POSTGRES_USER=swarm',
    'POSTGRES_DB=swarm',
    `POSTGRES_PASSWORD=${s.pgPassword}`,
    `SWARM_PG_PASSWORD=${s.pgPassword}`,
    '',
  ].join('\n');
}

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** Arguments for podman pod create: every port published on 127.0.0.1 only. */
export function podCreateArgs(): string[] {
  const args = ['pod', 'create', '--name', POD];
  for (const [h, c] of Object.values(PORTS)) args.push('-p', `127.0.0.1:${h}:${c}`);
  return args;
}

export function lgtmCreateArgs(dir: string, envFile: string): string[] {
  const g = path.join(dir, 'grafana');
  return [
    'create', '--name', LGTM.name, '--pod', POD, '--env-file', envFile,
    '-e', 'GF_AUTH_ANONYMOUS_ENABLED=true', '-e', 'GF_AUTH_ANONYMOUS_ORG_ROLE=Viewer', '-e', 'GF_SECURITY_ALLOW_EMBEDDING=true',
    '-e', 'GF_DASHBOARDS_DEFAULT_HOME_DASHBOARD_PATH=',
    '-v', `${LGTM.volume}:/data`,
    '-v', `${g}/provisioning/datasources/datasources.yaml:/otel-lgtm/grafana/conf/provisioning/datasources/grafana-datasources.yaml:ro`,
    '-v', `${g}/provisioning/dashboards/swarm.yaml:/otel-lgtm/grafana/conf/provisioning/dashboards/swarm.yaml:ro`,
    '-v', `${g}/dashboards:/swarm-dashboards:ro`,
    LGTM.image,
  ];
}

export function pgCreateArgs(envFile: string): string[] {
  return ['create', '--name', PG.name, '--pod', POD, '--env-file', envFile, '-v', `${PG.volume}:/var/lib/postgresql`, PG.image];
}

// ---- podman -------------------------------------------------------------------------

type Res = { ok: boolean; out: string };

function podman(args: string[], timeoutMs = 60_000, input?: string): Res {
  const r = spawnSync('podman', args, { encoding: 'utf8', timeout: timeoutMs, input });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}

function need(args: string[], timeoutMs?: number, input?: string): string {
  const r = podman(args, timeoutMs, input);
  if (!r.ok) throw new Error(`podman ${args.slice(0, 3).join(' ')} failed: ${r.out.slice(0, 400)}`);
  return r.out;
}

function requirePodman(): void {
  const r = podman(['info', '--format', '{{.Host.Arch}}'], 20_000);
  if (!r.ok) throw new Error(`podman is not reachable (${r.out.slice(0, 200)}). Start the VM with: podman machine start`);
}

const exists = (kind: 'pod' | 'container' | 'volume', name: string): boolean => podman([kind, 'exists', name], 15_000).ok;

function loadSecrets(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(ENV_FILE)) fs.writeFileSync(ENV_FILE, envText(newSecrets()), { mode: 0o600 });
}

export const env = (): Record<string, string> => parseEnv(fs.readFileSync(ENV_FILE, 'utf8'));

/** Runs a SQL script (stdin, one transaction, stops at the first error) in the Postgres container; output is unaligned rows. */
export const psqlScript = (script: string, timeoutMs = 60_000): Res => psql('', script, timeoutMs);

function psql(sql: string, input?: string, timeoutMs = 30_000): Res {
  const e = env();
  const args = ['exec', '-i', PG.name, 'psql', '-U', e.POSTGRES_USER, '-d', e.POSTGRES_DB, '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-tA'];
  return podman(input === undefined ? [...args, '-c', sql] : args, timeoutMs, input);
}

// ---- health -------------------------------------------------------------------------

async function httpOk(url: string, okStatus: (s: number) => boolean = (s) => s >= 200 && s < 300): Promise<boolean> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
    await r.arrayBuffer();
    return okStatus(r.status);
  } catch {
    return false;
  }
}

type Part = { part: string; port: number; check: () => Promise<boolean> };

function parts(): Part[] {
  return [
    { part: 'grafana', port: host('grafana'), check: () => httpOk(`http://127.0.0.1:${host('grafana')}/api/health`) },
    { part: 'collector (otlp/http)', port: host('otlp'), check: () => httpOk(`http://127.0.0.1:${host('otlp')}/v1/traces`, (s) => s === 405 || s === 200) },
    { part: 'prometheus', port: host('prometheus'), check: () => httpOk(`http://127.0.0.1:${host('prometheus')}/-/ready`) },
    { part: 'loki', port: host('loki'), check: () => httpOk(`http://127.0.0.1:${host('loki')}/ready`) },
    { part: 'tempo', port: host('tempo'), check: () => httpOk(`http://127.0.0.1:${host('tempo')}/ready`) },
    { part: 'postgres', port: host('postgres'), check: async () => podman(['exec', PG.name, 'pg_isready', '-U', 'swarm'], 10_000).ok },
  ];
}

async function waitHealthy(timeoutMs: number): Promise<void> {
  const end = Date.now() + timeoutMs;
  let bad: string[] = [];
  while (Date.now() < end) {
    bad = [];
    for (const p of parts()) if (!(await p.check())) bad.push(p.part);
    if (!bad.length) return;
    await sleep(2000);
  }
  throw new Error(`not healthy after ${Math.round(timeoutMs / 1000)} s: ${bad.join(', ')} (see: podman logs ${LGTM.name})`);
}

// ---- commands -----------------------------------------------------------------------

export const urls = (): string[] => [
  `grafana   http://127.0.0.1:${host('grafana')}/   (admin password in ${ENV_FILE}; anonymous viewers allowed)`,
  `otlp/http http://127.0.0.1:${host('otlp')}`,
  `prometheus http://127.0.0.1:${host('prometheus')}`,
  `loki      http://127.0.0.1:${host('loki')}`,
  `tempo     http://127.0.0.1:${host('tempo')}`,
  `postgres  127.0.0.1:${host('postgres')}  (user swarm, db swarm, schema swarm)`,
];

function applyMigrations(): string[] {
  need(['exec', PG.name, 'true']);
  const r0 = psql(MIGRATIONS_TABLE);
  if (!r0.ok) throw new Error(`migrations table: ${r0.out}`);
  const applied = psql('SELECT name FROM public.schema_migrations ORDER BY name');
  if (!applied.ok) throw new Error(`reading migrations: ${applied.out}`);
  const dir = path.join(OBS_DIR, 'sql');
  const files = migrationFiles(fs.existsSync(dir) ? fs.readdirSync(dir) : []);
  const todo = pendingMigrations(files, applied.out.split('\n').filter(Boolean));
  for (const f of todo) {
    const r = psql('', migrationScript(f, fs.readFileSync(path.join(dir, f), 'utf8')));
    if (!r.ok) throw new Error(`migration ${f} failed: ${r.out.slice(0, 400)}`);
  }
  return todo;
}

const LOADER_PID = path.join(DATA_DIR, 'loader.pid');
const LOADER_BEAT = path.join(DATA_DIR, 'loader.beat');
export const LOADER_LOG = path.join(DATA_DIR, 'loader.log');
/** Holds the message while whole loader passes fail; absent otherwise. */
export const LOADER_ERROR = path.join(DATA_DIR, 'loader.error');
export const STALE_AFTER_S = 600;

export type TableLoad = { name: string; ageS: number | null; error: string };

/** What swarm obs status says about the data: age of each table's last successful load, STALE and FAILING. */
export function loadReport(tables: TableLoad[], running: boolean, passError: string): string[] {
  const age = (s: number | null): string => (s === null ? 'never' : `${s} s ago`);
  const old = tables.filter((t) => t.ageS === null || t.ageS > STALE_AFTER_S);
  const failing = tables.filter((t) => t.error);
  const out = tables.map((t) => `  ${t.name.padEnd(14)} ${age(t.ageS)}${t.error ? `  ${t.error}` : ''}`);
  if (out.length) out.unshift('last successful load per table:');
  if (!running) out.push('data STALE: the loader is not running (start it with swarm obs up)');
  else if (!tables.length) out.push('data STALE: no load recorded');
  else if (old.length) out.push(`data STALE: ${old.map((t) => t.name).join(', ')} not loaded for over ${STALE_AFTER_S / 60} minutes`);
  if (failing.length || passError) out.push(`loader FAILING: ${passError || failing.map((t) => t.name).join(', ')} (log ${LOADER_LOG})`);
  if (out.length === tables.length + 1) out.push('data fresh');
  return out;
}

function tableLoads(): TableLoad[] {
  const r = psqlScript("SELECT name, floor(extract(epoch FROM now() - ok_at))::int, translate(coalesce(error, ''), E'|\\n', '  ') FROM swarm.load_status ORDER BY name;", 20_000);
  if (!r.ok) return [];
  return r.out.split('\n').filter(Boolean).map((l) => {
    const [name, a, error] = l.split('|');
    return { name, ageS: a === '' ? null : Number(a), error: error ?? '' };
  });
}
const LOADER_NEEDLE = 'obs load --watch';

const loaderPid = (): number | undefined => {
  try {
    const pid = Number(fs.readFileSync(LOADER_PID, 'utf8'));
    return isRunning(pid, LOADER_NEEDLE) ? pid : undefined;
  } catch {
    return undefined;
  }
};

/** Starts the loader in watch mode as a background process with a pid file and a log; does nothing when it already runs. */
function startLoader(): string {
  const running = loaderPid();
  if (running) return `loader already running (pid ${running}, log ${LOADER_LOG})`;
  try { if (fs.statSync(LOADER_LOG).size > 1_000_000) fs.truncateSync(LOADER_LOG); } catch { /* no log yet */ }
  const pid = spawnDetached(process.execPath, [path.join(ROOT, 'rig/src/cli.ts'), 'obs', 'load', '--watch'], { cwd: ROOT, outFile: LOADER_LOG });
  fs.writeFileSync(LOADER_PID, String(pid));
  return `loader started (pid ${pid}, log ${LOADER_LOG})`;
}

async function stopLoader(): Promise<string> {
  const pid = loaderPid();
  if (!pid) return 'loader not running';
  const killed = await stopProcess(pid, LOADER_NEEDLE, 'SIGINT', 20_000);
  fs.rmSync(LOADER_PID, { force: true });
  return killed ? 'loader killed' : 'loader stopped';
}

// The stream team tile (obs/tile-server.ts): a small page on 127.0.0.1:3031 that OBS shows; read-only over Loki and Prometheus.
const TILE_PID = path.join(DATA_DIR, 'tile.pid');
export const TILE_LOG = path.join(DATA_DIR, 'tile.log');
const TILE_NEEDLE = 'obs/tile-server.ts';
const tilePid = (): number | undefined => {
  try {
    const pid = Number(fs.readFileSync(TILE_PID, 'utf8'));
    return isRunning(pid, TILE_NEEDLE) ? pid : undefined;
  } catch {
    return undefined;
  }
};
export function startTile(): string {
  const running = tilePid();
  if (running) return `tile already running (pid ${running}, log ${TILE_LOG})`;
  const pid = spawnDetached(process.execPath, [path.join(ROOT, TILE_NEEDLE)], { cwd: ROOT, outFile: TILE_LOG });
  fs.writeFileSync(TILE_PID, String(pid));
  return `tile started on http://127.0.0.1:3031/ (pid ${pid}, log ${TILE_LOG})`;
}
async function stopTile(): Promise<string> {
  const pid = tilePid();
  if (!pid) return 'tile not running';
  await stopProcess(pid, TILE_NEEDLE, 'SIGTERM', 10_000);
  fs.rmSync(TILE_PID, { force: true });
  return 'tile stopped';
}

// The host sampler (obs/host.ts): GPU, CPU and memory of this Mac into Prometheus.
const HOST_PID = path.join(DATA_DIR, 'host.pid');
export const HOST_LOG = path.join(DATA_DIR, 'host.log');
const HOST_NEEDLE = 'obs/host.ts';
const hostPid = (): number | undefined => {
  try {
    const pid = Number(fs.readFileSync(HOST_PID, 'utf8'));
    return isRunning(pid, HOST_NEEDLE) ? pid : undefined;
  } catch {
    return undefined;
  }
};
export function startHost(): string {
  const running = hostPid();
  if (running) return `host sampler already running (pid ${running}, log ${HOST_LOG})`;
  const pid = spawnDetached(process.execPath, [path.join(ROOT, HOST_NEEDLE)], { cwd: ROOT, outFile: HOST_LOG });
  fs.writeFileSync(HOST_PID, String(pid));
  return `host sampler started (pid ${pid}, log ${HOST_LOG})`;
}
export async function stopHost(): Promise<string> {
  const pid = hostPid();
  if (!pid) return 'host sampler not running';
  await stopProcess(pid, HOST_NEEDLE, 'SIGTERM', 10_000);
  fs.rmSync(HOST_PID, { force: true });
  return 'host sampler stopped';
}

/** Called by the watching loader after each pass: a sign of life for swarm obs status. */
export const loaderBeat = (): void => fs.writeFileSync(LOADER_BEAT, String(Date.now()));
const loaderFresh = (): boolean => { try { return Date.now() - Number(fs.readFileSync(LOADER_BEAT, 'utf8')) < 60_000; } catch { return false; } };

export async function obsUp(): Promise<void> {
  requirePodman();
  loadSecrets();
  if (!exists('pod', POD)) {
    need(podCreateArgs());
    console.log(`created pod ${POD}`);
  }
  if (!exists('container', LGTM.name)) need(lgtmCreateArgs(OBS_DIR, ENV_FILE), 300_000);
  if (!exists('container', PG.name)) need(pgCreateArgs(ENV_FILE), 300_000);
  need(['pod', 'start', POD], 120_000);
  await waitHealthy(180_000);
  const done = applyMigrations();
  console.log(done.length ? `migrations applied: ${done.join(', ')}` : 'migrations: up to date');
  await (await import('../../obs/check.ts')).configureOrg();
  console.log(startLoader());
  console.log(startTile());
  console.log(startHost());
  console.log(urls().join('\n'));
}

export async function obsDown(): Promise<void> {
  requirePodman();
  if (!exists('pod', POD)) return void console.log('stack not created');
  console.log(await stopLoader());
  console.log(await stopTile());
  console.log(await stopHost());
  need(['pod', 'stop', '-t', '30', POD], 120_000);
  console.log('stack stopped, data kept');
}

export async function obsStatus(): Promise<void> {
  requirePodman();
  const rows: string[][] = [['PART', 'RUNNING', 'PORT', 'HEALTHY']];
  const state = (name: string) => (exists('container', name) ? podman(['inspect', '-f', '{{.State.Running}}', name], 15_000).out : 'false');
  for (const p of parts()) {
    const c = p.part === 'postgres' ? PG.name : LGTM.name;
    rows.push([p.part, state(c) === 'true' ? 'yes' : 'no', String(p.port), (await p.check()) ? 'yes' : 'no']);
  }
  rows.push(['stream tile', tilePid() ? 'yes' : 'no', '3031', tilePid() ? 'yes' : 'no']);
  rows.push(['host sampler', hostPid() ? 'yes' : 'no', '-', hostPid() ? 'yes' : 'no']);
  rows.push(['loader (watch)', loaderPid() ? 'yes' : 'no', '-', loaderPid() && loaderFresh() ? 'yes' : 'no']);
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  console.log(rows.map((r) => r.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd()).join('\n'));
  let passError = '';
  try { passError = fs.readFileSync(LOADER_ERROR, 'utf8'); } catch { /* no pass error */ }
  console.log(loadReport(tableLoads(), loaderPid() !== undefined, passError).join('\n'));
}

export async function obsReset(): Promise<void> {
  requirePodman();
  await stopLoader();
  await stopTile();
  await stopHost();
  if (exists('pod', POD)) need(['pod', 'rm', '-f', '-t', '10', POD], 120_000);
  for (const v of [LGTM.volume, PG.volume]) if (exists('volume', v)) need(['volume', 'rm', '-f', v]);
  console.log('stack and data volumes removed (credentials in runtime/obs/obs.env kept)');
}

export async function obsLoad(watch: boolean): Promise<void> {
  requirePodman();
  if (!fs.existsSync(ENV_FILE)) throw new Error('stack was never started: run swarm obs up first');
  const { loadOnce, loadWatch, formatResult } = await import('../../obs/loader.ts');
  applyMigrations(); // a loader newer than the last swarm obs up finds its tables
  if (!watch) {
    const r = await loadOnce();
    console.log(formatResult(r));
    for (const [t, m] of Object.entries(r.failed)) console.log(`FAILED ${t}: ${m}`);
    if (Object.keys(r.failed).length) process.exitCode = 1;
    return;
  }
  let stop = false;
  process.on('SIGINT', () => { stop = true; });
  console.log('watching (every 30 s, up to 50 s apart while nothing is new, and on change of the work log or matrix); Ctrl-C to stop');
  await loadWatch(30_000, () => stop, loaderBeat);
}

export async function obsCommand(sub: string | undefined, rest: string[]): Promise<void> {
  const { cmd, watch, shots } = parseObsArgs(sub, rest);
  if (cmd === 'up') await obsUp();
  else if (cmd === 'load') await obsLoad(watch === true);
  else if (cmd === 'down') await obsDown();
  else if (cmd === 'status') await obsStatus();
  else if (cmd === 'check') await (await import('../../obs/check.ts')).runCheck(shots === true);
  else await obsReset();
}
