// The environment for the registry: running servers and agent clients with bridge reachability, as table rows and gauges.
// Read-only: the same source as swarm status (server.json and client.json files, a pid check, a bridge ping). Starts nothing.
import { serverStatus } from '../rig/src/server.ts';
import { clientStatus, clientUsage, type ClientUsage } from '../rig/src/client.ts';
import type { MetricSet } from './otlp.ts';
import type { Row } from './sqlgen.ts';

type ServerState = { name: string; port: number; rconPort: number; pid?: number; running: boolean };
type ClientState = { agent: string; connect: string; pid?: number; running: boolean; bridge: boolean; profile?: string };

/** One row per server and client; last_seen is the time of this pass. Client rows also carry profile and usage
 *  (cpu_pct, memory_mb, fps) for the gauges; the env_status table stores only its own columns. */
export function envRows(servers: ServerState[], clients: ClientState[], at: string, usage: ClientUsage[] = []): Row[] {
  const use = new Map(usage.map((u) => [u.agent, u]));
  return [
    ...servers.map((s) => ({ kind: 'server', name: s.name, port: s.port, rcon_port: s.rconPort, pid: s.pid ?? null, connect: null, running: s.running, bridge: null, last_seen: at })),
    ...clients.map((c) => ({
      kind: 'client', name: c.agent, port: null, rcon_port: null, pid: c.pid ?? null, connect: c.connect, running: c.running, bridge: c.bridge, last_seen: at,
      profile: c.profile ?? null, cpu_pct: use.get(c.agent)?.cpuPct ?? null, memory_mb: use.get(c.agent)?.memoryMb ?? null, fps: use.get(c.agent)?.fps ?? null,
    })),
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
    ...([['swarm.env.client_cpu_pct', 'cpu_pct'], ['swarm.env.client_memory_mb', 'memory_mb'], ['swarm.env.client_fps', 'fps']] as const).map(([name, col]) => ({
      name, kind: 'gauge' as const,
      points: of('client').filter((r) => r.running === true && typeof r[col] === 'number').map((r) => ({ value: r[col] as number, attrs: { agent: String(r.name) } })),
    })),
  ];
}

/** Reads the environment now; throws when it takes longer than timeoutMs (the loader then skips this pass). */
export async function collectEnv(timeoutMs = 8000): Promise<Row[]> {
  const guard = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('environment check timed out')), timeoutMs).unref());
  const clients = await Promise.race([clientStatus(), guard]);
  const usage = await Promise.race([clientUsage(clients.filter((c) => c.running)), guard]);
  return envRows(serverStatus(), clients, new Date().toISOString(), usage);
}
