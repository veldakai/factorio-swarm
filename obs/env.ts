// The environment for the registry: running servers and agent clients with bridge reachability, as table rows and gauges.
// Read-only: the same source as swarm status (server.json and client.json files, a pid check, a bridge ping). Starts nothing.
import { execFile } from 'node:child_process';
import { serverStatus } from '../rig/src/server.ts';
import { clientStatus, clientUsage, type ClientUsage } from '../rig/src/client.ts';
import type { MetricSet } from './otlp.ts';
import type { Row } from './sqlgen.ts';

type ServerState = { name: string; port: number; rconPort: number; pid?: number; running: boolean };
/** Memory of the servers (resident, MB, by name) and the memory the machine could give a new process (MB). */
export type MachineUse = { serverMb: Record<string, number>; freeMb: number | null };

type ClientState = { agent: string; connect: string; pid?: number; running: boolean; bridge: boolean; profile?: string };

/** One row per server and client; last_seen is the time of this pass. Client rows also carry profile and usage
 *  (cpu_pct, memory_mb, fps) for the gauges; the env_status table stores only its own columns. */
export function envRows(servers: ServerState[], clients: ClientState[], at: string, usage: ClientUsage[] = [], machine: MachineUse = { serverMb: {}, freeMb: null }): Row[] {
  const use = new Map(usage.map((u) => [u.agent, u]));
  const none = { profile: null, cpu_pct: null, fps: null };
  return [
    ...servers.map((s) => ({ kind: 'server', name: s.name, port: s.port, rcon_port: s.rconPort, pid: s.pid ?? null, connect: null, running: s.running, bridge: null, last_seen: at, ...none, memory_mb: s.running ? machine.serverMb[s.name] ?? null : null })),
    ...clients.map((c) => ({
      kind: 'client', name: c.agent, port: null, rcon_port: null, pid: c.pid ?? null, connect: c.connect, running: c.running, bridge: c.bridge, last_seen: at,
      profile: c.profile ?? null, cpu_pct: use.get(c.agent)?.cpuPct ?? null, memory_mb: use.get(c.agent)?.memoryMb ?? null, fps: use.get(c.agent)?.fps ?? null,
    })),
    // The machine itself: memory_mb is what a new process could get (free, inactive and speculative pages).
    ...(machine.freeMb === null ? [] : [{ kind: 'machine', name: 'host', port: null, rcon_port: null, pid: null, connect: null, running: true, bridge: null, last_seen: at, ...none, memory_mb: machine.freeMb }]),
  ];
}

/** Gauges; labels are kind and agent only. Counts are always sent, also when they are zero. */
export function envMetrics(rows: Row[]): MetricSet[] {
  const of = (kind: string) => rows.filter((r) => r.kind === kind);
  const counts = (pick: (r: Row) => boolean) => ['server', 'client'].map((kind) => ({ value: of(kind).filter(pick).length, attrs: { kind } }));
  return [
    { name: 'swarm.env.known', kind: 'gauge', points: counts(() => true) },
    { name: 'swarm.env.running', kind: 'gauge', points: counts((r) => r.running === true) },
    { name: 'swarm.env.bridge_up', kind: 'gauge', points: of('client').map((r) => ({ value: r.bridge === true ? 1 : 0, attrs: { agent: String(r.name) } })) },
    // Resource use per running client (docs/environment.md, "Profiles"); a client with no reading sends no point.
    { name: 'swarm.env.server_memory_mb', kind: 'gauge', points: of('server').filter((r) => r.running === true && typeof r.memory_mb === 'number').map((r) => ({ value: r.memory_mb as number, attrs: { server: String(r.name) } })) },
    { name: 'swarm.env.machine_free_mb', kind: 'gauge', points: of('machine').filter((r) => typeof r.memory_mb === 'number').map((r) => ({ value: r.memory_mb as number })) },
    ...([['swarm.env.client_cpu_pct', 'cpu_pct'], ['swarm.env.client_memory_mb', 'memory_mb'], ['swarm.env.client_fps', 'fps']] as const).map(([name, col]) => ({
      name, kind: 'gauge' as const,
      points: of('client').filter((r) => r.running === true && typeof r[col] === 'number').map((r) => ({ value: r[col] as number, attrs: { agent: String(r.name) } })),
    })),
  ];
}

const run = (cmd: string, args: string[], ms: number): Promise<string> =>
  new Promise((resolve) => execFile(cmd, args, { timeout: ms, encoding: 'utf8' }, (_e, out) => resolve(out ?? '')));

/** Free memory in MB from vm_stat text: free, inactive and speculative pages; null when the text is not vm_stat's. */
export function parseFreeMb(text: string): number | null {
  const size = /page size of (\d+) bytes/.exec(text);
  const pages = (name: string): number => Number(new RegExp('Pages ' + name + ':\\s+(\\d+)').exec(text)?.[1] ?? NaN);
  const n = pages('free') + pages('inactive') + pages('speculative');
  return size && Number.isFinite(n) ? Math.round((n * Number(size[1])) / 1048576) : null;
}

/** Resident MB of each pid from "ps -o pid=,rss=" text (rss is in KB). */
export function parseRssMb(text: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const l of text.split('\n')) { const p = l.trim().split(/\s+/); if (/^\d+$/.test(p[0]) && /^\d+$/.test(p[1] ?? '')) out.set(Number(p[0]), Math.round(Number(p[1]) / 1024)); }
  return out;
}

/** top reads the whole process table (over a second of CPU on a busy machine), so client usage is sampled this often at most. */
export const USAGE_EVERY_MS = 120_000;
let sampled: { at: number; pids: string; usage: ClientUsage[] } | undefined;

/** The last sample while it is young and of the same processes, else a new one. */
export async function usageNow(clients: { agent: string; pid?: number }[], sample: (c: { agent: string; pid?: number }[]) => Promise<ClientUsage[]> = clientUsage, now = Date.now()): Promise<ClientUsage[]> {
  const pids = clients.map((c) => `${c.agent}:${c.pid}`).join(' ');
  if (sampled?.pids !== pids || now - sampled.at >= USAGE_EVERY_MS) sampled = { at: now, pids, usage: await sample(clients) };
  return sampled.usage;
}

/** Reads the environment now; throws when it takes longer than timeoutMs (the loader then skips this pass). */
export async function collectEnv(timeoutMs = 8000): Promise<Row[]> {
  const guard = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('environment check timed out')), timeoutMs).unref());
  const clients = await Promise.race([clientStatus(), guard]);
  const usage = await Promise.race([usageNow(clients.filter((c) => c.running)), guard]);
  const servers = serverStatus();
  const pids = servers.filter((s) => s.running && s.pid).map((s) => s.pid);
  const [ps, vm] = await Promise.race([Promise.all([pids.length ? run('ps', ['-o', 'pid=,rss=', '-p', pids.join(',')], 3000) : '', run('vm_stat', [], 3000)]), guard]);
  const rss = parseRssMb(ps);
  const serverMb = Object.fromEntries(servers.filter((s) => s.pid && rss.has(s.pid)).map((s) => [s.name, rss.get(s.pid!)!]));
  return envRows(servers, clients, new Date().toISOString(), usage, { serverMb, freeMb: parseFreeMb(vm) });
}
