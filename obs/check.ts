// swarm obs check: the store proof (emit, read back) and every dashboard panel query through the Grafana HTTP API.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../rig/src/paths.ts';
import { sleep } from '../rig/src/proc.ts';
import { DATA_DIR, PORTS, env, psqlScript } from '../rig/src/obs.ts';
import { STREAM_UIDS, navProblems } from './nav.ts';
import { newSpanId, newTraceId, sendLog, sendMetric, sendSpan } from './otlp.ts';

export const DASHBOARD_DIR = path.join(ROOT, 'obs/grafana/dashboards');
export const SHOT_DIR = path.join(DATA_DIR, 'shots');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
/** Added to a stream URL: hides the time picker and refresh controls, the variable bar and the links of kiosk mode. */
export const STREAM_PARAMS = '&_dash.hideTimePicker=true&_dash.hideVariables=true&_dash.hideLinks=true';
const GRAFANA = `http://127.0.0.1:${PORTS.grafana[0]}`;

type Ds = { type?: string; uid?: string };
export type Panel = { id: number; type: string; title: string; datasource?: Ds; targets?: (Record<string, unknown> & { datasource?: Ds; refId?: string })[] };
export type Dash = { uid: string; title: string; tags?: string[]; refresh?: string; panels: Panel[]; annotations?: { list: { builtIn?: number; datasource?: Ds; target?: Record<string, unknown> }[] }; links?: unknown[] };
export type Query = { where: string; ds: Ds; target: Record<string, unknown> };

/** Replaces $name and ${name} with the value; used for dashboard variables when a panel is checked outside Grafana. */
export function substitute(text: string, vars: Record<string, string>): string {
  let out = text;
  for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`${'$'}{${k}}`, v).replace(new RegExp(`\\$${k}\\b`, 'g'), v);
  return out;
}

/** Every query of a dashboard (panels and annotations) with the data source it runs on. */
export function dashboardQueries(d: Dash, vars: Record<string, string> = {}): Query[] {
  const out: Query[] = [];
  const fix = (t: Record<string, unknown>) => JSON.parse(substitute(JSON.stringify(t), vars)) as Record<string, unknown>;
  for (const p of d.panels) {
    for (const t of p.targets ?? []) {
      const ds = t.datasource ?? p.datasource;
      if (ds?.uid) out.push({ where: `${d.uid}: ${p.title} [${t.refId}]`, ds, target: fix(t) });
    }
  }
  for (const a of d.annotations?.list ?? []) {
    if (!a.builtIn && a.target && a.datasource?.uid) out.push({ where: `${d.uid}: annotation`, ds: a.datasource, target: fix(a.target) });
  }
  return out;
}

export function readDashboards(dir = DASHBOARD_DIR): Dash[] {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Dash);
}

const auth = (): string => 'Basic ' + Buffer.from(`admin:${env().GF_SECURITY_ADMIN_PASSWORD}`).toString('base64');

async function api(method: string, p: string, body?: unknown): Promise<{ status: number; json: any }> {
  const r = await fetch(GRAFANA + p, { method, headers: { authorization: auth(), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  const text = await r.text();
  let json: unknown = text;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, json };
}

/** Admin-side setup that is not a file: the anonymous home dashboard and the dark theme. Idempotent. */
export async function configureOrg(): Promise<void> {
  await api('POST', '/api/admin/provisioning/dashboards/reload');
  const r = await api('PUT', '/api/org/preferences', { homeDashboardUID: 'swarm-home', theme: 'dark' });
  if (r.status !== 200) throw new Error(`org preferences: ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
}

export async function checkPanels(vars: Record<string, string> = { item: 'registry', agent: 'e21', mapprofile: 'default', setver: '2' }): Promise<{ total: number; failures: string[] }> {
  const failures: string[] = [];
  let total = 0;
  for (const d of readDashboards()) {
    for (const q of dashboardQueries(d, vars)) {
      total++;
      const target = { ...q.target, datasource: q.ds, intervalMs: 15000, maxDataPoints: 500 };
      const r = await api('POST', '/api/ds/query', { queries: [target], from: 'now-6h', to: 'now' });
      const results = r.json?.results ?? {};
      const err = Object.values(results as Record<string, { error?: string }>).find((x) => x.error)?.error;
      if (r.status !== 200 || err) failures.push(`${q.where}: ${err ?? r.status}`);
    }
  }
  return { total, failures };
}

async function until<T>(what: string, f: () => Promise<T | undefined>, timeoutMs = 40_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { const v = await f(); if (v !== undefined) return v; } catch { /* not there yet */ }
    await sleep(1500);
  }
  throw new Error(`not readable after ${timeoutMs / 1000} s: ${what}`);
}

const get = async (url: string): Promise<string> => (await fetch(url, { signal: AbortSignal.timeout(10_000) })).text();

/** Emits one span, metric and log line and reads each back; also Postgres and the Grafana health and data sources. */
export async function storeProof(): Promise<string[]> {
  const out: string[] = [];
  const traceId = newTraceId();
  const spanId = newSpanId();
  const service = 'obs-check';
  const now = Date.now();
  const value = Math.floor(now / 1000) % 100000;
  const sent = await Promise.all([
    sendSpan({ service }, { name: 'check-span', traceId, spanId, startMs: now - 20, endMs: now }),
    sendMetric({ service }, { name: 'swarm_obs_check', value }),
    sendLog({ service }, { body: `obs-check ${value}`, traceId, spanId }),
  ]);
  if (sent.includes(false)) throw new Error('the collector refused a test span, metric or log line');
  await until('trace in Tempo', async () => ((await get(`http://127.0.0.1:${PORTS.tempo[0]}/api/traces/${traceId}`)).includes('check-span') ? true : undefined));
  out.push(`tempo: trace ${traceId} found`);
  await until('metric in Prometheus', async () => ((await get(`http://127.0.0.1:${PORTS.prometheus[0]}/api/v1/query?query=swarm_obs_check`)).includes(`"${value}"`) ? true : undefined));
  out.push(`prometheus: swarm_obs_check = ${value}`);
  await until('log line in Loki', async () => ((await get(`http://127.0.0.1:${PORTS.loki[0]}/loki/api/v1/query_range?since=10m&query=${encodeURIComponent(`{service_name="${service}"}`)}`)).includes(`obs-check ${value}`) ? true : undefined));
  out.push('loki: log line found');
  const pg = psqlScript('SELECT count(*) FROM public.schema_migrations;');
  if (!pg.ok) throw new Error(`postgres: ${pg.out}`);
  out.push(`postgres: ${pg.out} migrations recorded`);
  const health = JSON.parse(await get(`${GRAFANA}/api/health`));
  if (health.database !== 'ok') throw new Error('grafana health is not ok');
  const ds = (await api('GET', '/api/datasources')).json as { name: string }[];
  for (const need of ['Prometheus', 'Loki', 'Tempo', 'Postgres']) if (!ds.some((x) => x.name === need)) throw new Error(`data source ${need} is not provisioned`);
  out.push(`grafana: health ok, data sources ${ds.map((x) => x.name).sort().join(', ')}`);
  return out;
}

/** Headless Chrome screenshots of every dashboard in kiosk mode at 1920x1080. No window opens. */
export function shots(size = '1920,1080', only?: string[]): string[] {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-chrome-'));
  const files: string[] = [];
  try {
    for (const d of readDashboards().filter((x) => !only || only.includes(x.uid))) {
      const file = path.join(SHOT_DIR, size === '1920,1080' ? `${d.uid}.png` : `${d.uid}-${size.replace(',', 'x')}.png`);
      const r = spawnSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--user-data-dir=${profile}`, `--window-size=${size}`, '--virtual-time-budget=12000', `--screenshot=${file}`, `${GRAFANA}/d/${d.uid}/x?orgId=1&kiosk&from=now-6h&to=now&var-item=registry${STREAM_UIDS.includes(d.uid) ? STREAM_PARAMS : ''}`], { timeout: 90_000, encoding: 'utf8' });
      if (r.status !== 0 || !fs.existsSync(file)) throw new Error(`screenshot of ${d.uid} failed: ${(r.stderr ?? '').slice(-200)}`);
      files.push(file);
    }
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
  return files;
}

export async function runCheck(withShots: boolean): Promise<void> {
  await api('POST', '/api/admin/provisioning/dashboards/reload'); // pick up edited dashboard files now, not at the next poll
  await sleep(3000);
  const nav = navProblems(readDashboards() as never);
  console.log(`navigation: ${nav.length ? nav.length + ' problems' : 'same on all ' + readDashboards().length + ' dashboards'}`);
  for (const n of nav) console.log(`  FAIL ${n}`);
  if (nav.length) throw new Error('navigation differs between dashboards');
  for (const l of await storeProof()) console.log(l);
  const { total, failures } = await checkPanels();
  console.log(`dashboards: ${total} panel queries, ${failures.length} failing`);
  for (const f of failures) console.log(`  FAIL ${f}`);
  if (withShots) for (const f of [...shots(), ...shots('1280,720', ['swarm-home', 'swarm-cost']), ...shots('640,1080', ['swarm-stream-agent']), ...shots('1920,300', ['swarm-stream-team'])]) console.log(`screenshot: ${f}`);
  if (failures.length) throw new Error('some panel queries fail');
  console.log('check passed');
}
