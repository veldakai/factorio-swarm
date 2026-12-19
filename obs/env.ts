// The environment for the registry: running servers and agent clients with bridge reachability, as table rows and gauges.
// Read-only: the same source as swarm status (server.json and client.json files, a pid check, a bridge ping). Starts nothing.
import { serverStatus } from '../rig/src/server.ts';
import { clientStatus } from '../rig/src/client.ts';
import type { MetricSet } from './otlp.ts';
import type { Row } from './sqlgen.ts';

type ServerState = { name: string; port: number; rconPort: number; pid?: number; running: boolean };
type ClientState = { agent: string; connect: string; pid?: number; running: boolean; bridge: boolean };

/** One row per server and client; last_seen is the time of this pass. */
export function envRows(servers: ServerState[], clients: ClientState[], at: string): Row[] {
  return [
    ...servers.map((s) => ({ kind: 'server', name: s.name, port: s.port, rcon_port: s.rconPort, pid: s.pid ?? null, connect: null, running: s.running, bridge: null, last_seen: at })),
    ...clients.map((c) => ({ kind: 'client', name: c.agent, port: null, rcon_port: null, pid: c.pid ?? null, connect: c.connect, running: c.running, bridge: c.bridge, last_seen: at })),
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
  ];
}

/** Reads the environment now; throws when it takes longer than timeoutMs (the loader then skips this pass). */
export async function collectEnv(timeoutMs = 8000): Promise<Row[]> {
  const guard = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('environment check timed out')), timeoutMs).unref());
  const clients = await Promise.race([clientStatus(), guard]);
  return envRows(serverStatus(), clients, new Date().toISOString());
}
