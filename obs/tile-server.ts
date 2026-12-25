// Serves the stream team tile on 127.0.0.1: / is the page, /state.json is what it shows. Read-only: it queries Loki and
// Prometheus (the stores the agents already write to) and the events file of the session's team board (which order an agent has),
// and keeps no state, so a restart changes nothing a viewer sees.
// Run: node obs/tile-server.ts [--port 3031]. In OBS use http://127.0.0.1:3031/ as the page url (docs/streaming.md).
// Testing against a recorded run: /state.json?at=2026-12-20T14:15:00Z gives the tile as it was then.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUNTIME } from '../rig/src/paths.ts';
import { boardPage } from '../rig/src/stream/board-page.ts';
import { boardView } from './board.ts';
import { buildTile, loadCharter, parseLoki, parseOrders, roleIndex, titlesById, type Ev, type OrderEv, type Progress } from './tile.ts';
import { PAGE } from './tile-page.ts';
import { claudeAsk, Narrator } from './why-model.ts';
import { WHY_PAGE } from './why-page.ts';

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
  const q = new URLSearchParams({ query: '{service_name="factorio-swarm-agent"} | swarm_kind=~"task|tool|outcome|claim|board|turret_ammo"', start: String((now - WINDOW_MS) * 1e6), end: String(now * 1e6), limit: '5000', direction: 'forward' });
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

/** The team board of the session these agents played at that time: of the play sessions begun by then with one of them, the last begun; one that still runs comes first. */
export function boardOf(agents: string[], now: number, runtime = RUNTIME): string | undefined {
  const dir = path.join(runtime, 'play');
  const all = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).flatMap((name) => {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, name, 'session.json'), 'utf8')) as { startedAt: string; ended?: string; server: { name: string }; agents: { name: string }[]; pastAgents?: string[] };
      const at = Date.parse(s.startedAt), names = [...s.agents.map((a) => a.name), ...(s.pastAgents ?? [])];
      return at <= now && names.some((n) => agents.includes(n)) ? [{ at, runs: !s.ended, file: path.join(runtime, 'games', path.basename(s.server.name), 'events.jsonl') }] : [];
    } catch { return []; } // no session file, or one just being written
  });
  return all.sort((a, b) => Number(b.runs) - Number(a.runs) || b.at - a.at)[0]?.file;
}

/** The orders of those agents up to now. A board that cannot be read gives none: the tile then says what the log lines tell. */
export function ordersOf(agents: string[], now: number, runtime = RUNTIME): OrderEv[] {
  try {
    const file = boardOf(agents, now, runtime); if (!file) return [];
    const board = JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'board.json'), 'utf8')) as { plans?: { id: string }[] };
    return parseOrders(fs.readFileSync(file, 'utf8').split('\n'), now, new Set((board.plans ?? []).map((p) => p.id)));
  } catch { return []; }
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
  const tile = buildTile(evs, now, { agents: live, orders: ordersOf(live, now), progress: prog.progress, index: roleIndex(charter), titleOfGoalId: titlesById(charter) });
  const body = JSON.stringify(tile);
  cache = { key, at: Date.now(), body };
  return body;
}

const BOARD_MS = 4000;
let board: { at: number; body: string } | undefined;
/** What the Board scene shows, worked out at most every 4 s. Starts no narrator: the board uses the lines /why has written. */
function boardJson(): string {
  if (!board || Date.now() - board.at >= BOARD_MS) board = { at: Date.now(), body: JSON.stringify(boardView()) };
  return board.body;
}
/** The control server's page (another port) asks here: pages of this machine may read the answer, no others. */
const localOrigin = (o: string | undefined): Record<string, string> => (o && /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(o) ? { 'access-control-allow-origin': o, vary: 'origin' } : {});

const WHY_TICK_MS = 5000;
let narrator: Narrator | undefined;
/** The narrator of /why starts with the first request for it, so a server only used for the tile never asks a model. */
function why(): Narrator {
  if (narrator) return narrator;
  const n = (narrator = new Narrator({ ask: claudeAsk(), nowFile: path.join(RUNTIME, 'stream', 'now.json'), log: (l) => console.log(`${new Date().toISOString()} why ${l}`) }));
  const run = () => void n.tick().catch((e) => console.log(`why: ${(e as Error).message}`));
  setInterval(run, WHY_TICK_MS);
  run();
  return n;
}

export function serve(port = TILE_PORT): http.Server {
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    try {
      if (u.pathname === '/state.json') {
        const at = u.searchParams.get('at');
        const body = await stateJson(at ? Date.parse(at) : undefined); // before the headers: when a store does not answer, the 503 below must still be possible
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(body);
      } else if (u.pathname === '/why') { why(); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(WHY_PAGE); }
      else if (u.pathname === '/why.json') res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ...why().state(), stats: why().stats }));
      else if (u.pathname === '/board') res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(boardPage());
      else if (u.pathname === '/board.json') { const body = boardJson(); res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', ...localOrigin(req.headers.origin) }).end(body); }
      else if (u.pathname === '/') res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(PAGE);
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
