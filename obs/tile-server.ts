// Serves the stream team tile on 127.0.0.1: / is the page, /state.json is what it shows. Read-only: it queries Loki and
// Prometheus (the stores the agents already write to) and keeps no state, so a restart changes nothing a viewer sees.
// Run: node obs/tile-server.ts [--port 3031]. In OBS use http://127.0.0.1:3031/ as the page url (docs/streaming.md).
// Testing against a recorded run: /state.json?at=2026-12-20T14:15:00Z gives the tile as it was then.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTile, loadCharter, parseLoki, roleIndex, titlesById, type Ev, type Progress } from './tile.ts';
import { PAGE } from './tile-page.ts';

export const TILE_PORT = 3031;
const LOKI = 'http://127.0.0.1:3100';
const PROM = 'http://127.0.0.1:9090';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WINDOW_MS = 30 * 60_000; // the history replayed for pacing
const SHOWN_MS = 10 * 60_000; // an agent with no event for this long is not on the tile
const TIMEOUT_MS = 3000;

const get = async (url: string) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) throw new Error(`${url.split('?')[0]}: ${r.status}`);
  return r.json() as Promise<any>;
};

async function events(now: number): Promise<Ev[]> {
  const q = new URLSearchParams({ query: '{service_name="factorio-swarm-agent"} | swarm_kind=~"task|tool|outcome|claim|board"', start: String((now - WINDOW_MS) * 1e6), end: String(now * 1e6), limit: '5000', direction: 'forward' });
  return parseLoki((await get(`${LOKI}/loki/api/v1/query_range?${q}`)).data.result);
}

/** Goals done and total per agent, and the charter each runs, from the gauge the agents already send. */
async function progress(now: number): Promise<{ progress: Progress; charter: Record<string, string> }> {
  const q = new URLSearchParams({ query: 'sum by (agent, charter, state) (swarm_agent_goals)', time: String(now / 1000) });
  const out: Progress = {}; const charter: Record<string, string> = {};
  for (const r of (await get(`${PROM}/api/v1/query?${q}`)).data.result as { metric: Record<string, string>; value: [number, string] }[]) {
    const a = r.metric.agent; if (!a) continue;
    const p = (out[a] ??= { done: 0, total: 0 });
    const n = Number(r.value[1]);
    p.total += n; if (r.metric.state === 'done') p.done += n;
    if (r.metric.charter) charter[a] = r.metric.charter;
  }
  return { progress: out, charter };
}

let cache: { key: string; at: number; body: string } | undefined;

export async function stateJson(at?: number): Promise<string> {
  const now = at ?? Date.now();
  const key = String(at ?? 'live');
  if (cache && cache.key === key && Date.now() - cache.at < 1500) return cache.body;
  const [evs, prog] = await Promise.all([events(now), progress(now).catch(() => ({ progress: {} as Progress, charter: {} as Record<string, string> }))]);
  const live = [...new Set(evs.filter((e) => now - e.t < SHOWN_MS).map((e) => e.agent))].sort();
  const name = Object.values(prog.charter)[0];
  const charter = name ? loadCharter(path.join(ROOT, 'charters', `${name}.json`)) : undefined;
  const tile = buildTile(evs, now, { agents: live, progress: prog.progress, index: roleIndex(charter), titleOfGoalId: titlesById(charter) });
  const body = JSON.stringify(tile);
  cache = { key, at: Date.now(), body };
  return body;
}

export function serve(port = TILE_PORT): http.Server {
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    try {
      if (u.pathname === '/state.json') {
        const at = u.searchParams.get('at');
        const body = await stateJson(at ? Date.parse(at) : undefined); // before the headers: when a store does not answer, the 503 below must still be possible
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(body);
      } else if (u.pathname === '/') res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(PAGE);
      else res.writeHead(404).end('not found');
    } catch (e) {
      res.writeHead(503, { 'content-type': 'text/plain' }).end(`tile data unavailable: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
  server.requestTimeout = 10_000;
  server.listen(port, '127.0.0.1');
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--port');
  const port = i > 0 ? Number(process.argv[i + 1]) : TILE_PORT;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('usage: node obs/tile-server.ts [--port 1024-65535]');
  const server = serve(port);
  const stop = () => { server.close(); server.closeAllConnections(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  console.log(`stream team tile on http://127.0.0.1:${port}/`);
}
