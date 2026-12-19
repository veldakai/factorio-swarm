// Client lifecycle: launch a Factorio game client with the bridge injected, stop it, talk to its bridge socket.
import fs from 'node:fs';
import path from 'node:path';
import { BIN, DYLIB, RUNTIME, clientDir, ensureDataDir, readJson, writeJson, requireName, socketPathOk } from './paths.ts';
import { isRunning, spawnDetached, stopProcess, waitFor, withTimeout } from './proc.ts';
import { Bridge, type Reply, type Step } from './bridge.ts';

export type ClientInfo = { agent: string; connect: string; pid?: number; started: string };

export function parseSize(s: string): string {
  if (!/^\d{3,5}x\d{3,5}$/.test(s)) throw new Error('--size must look like 1280x720');
  return s;
}

export function listClients(): ClientInfo[] {
  const root = path.join(RUNTIME, 'clients');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).flatMap((n) => readJson<ClientInfo>(path.join(root, n, 'client.json')) ?? []);
}

export function loadClient(agent: string): ClientInfo {
  const info = readJson<ClientInfo>(path.join(clientDir(agent), 'client.json'));
  if (!info) throw new Error(`no client named ${agent} (run: swarm client start ${agent} ...)`);
  return info;
}

export const clientRunning = (info: ClientInfo) => isRunning(info.pid, clientDir(info.agent));
export const sockPath = (agent: string) => path.join(clientDir(agent), 'bridge.sock');

/** One request to the bridge socket with a timeout; the connection is always closed afterwards. */
export async function bridgeRequest(agent: string, req: Step, ms = 10_000): Promise<Reply> {
  const b = await withTimeout(Bridge.connect(sockPath(agent)), ms, 'bridge connect');
  try {
    return await withTimeout(b.raw(req), ms, `bridge ${req.op}`);
  } finally {
    b.close();
  }
}

export async function bridgeReachable(agent: string): Promise<boolean> {
  try {
    return (await bridgeRequest(agent, { op: 'ping' }, 2000)).ok;
  } catch {
    return false;
  }
}

/** Clients with their running state and whether the bridge answers a ping. */
export async function clientStatus(): Promise<{ agent: string; connect: string; pid?: number; running: boolean; bridge: boolean }[]> {
  return Promise.all(
    listClients().map(async (c) => {
      const running = clientRunning(c);
      return { agent: c.agent, connect: c.connect, pid: c.pid, running, bridge: running && (await bridgeReachable(c.agent)) };
    }),
  );
}

export async function startClient(agent: string, connect: string, opts: { size: string; attached: boolean }): Promise<ClientInfo> {
  requireName('agent', agent);
  const dir = clientDir(agent);
  const sock = sockPath(agent);
  if (!socketPathOk(sock)) throw new Error(`socket path too long (${sock})`);
  if (!fs.existsSync(DYLIB)) throw new Error('bridge library missing (run: swarm setup)');
  const existing = readJson<ClientInfo>(path.join(dir, 'client.json'));
  if (existing && clientRunning(existing)) throw new Error(`client ${agent} is already running (pid ${existing.pid})`);
  ensureDataDir(dir);
  const player = path.join(dir, 'player-data.json');
  if (!fs.existsSync(player)) writeJson(player, { 'service-username': agent, 'service-token': '' });
  fs.rmSync(sock, { force: true });
  fs.rmSync(path.join(dir, 'factorio-current.log'), { force: true });
  const env: Record<string, string> = { DYLD_INSERT_LIBRARIES: DYLIB, FSWARM_SOCK: sock, FSWARM_LOG: path.join(dir, 'bridge.log') };
  if (opts.attached) env.FSWARM_ATTACHED = '1';
  const pid = spawnDetached(BIN, [
    '-c', path.join(dir, 'config/config.ini'),
    '--mp-connect', connect,
    '--disable-audio',
    '--window-size', opts.size,
  ], { cwd: dir, env, outFile: path.join(dir, 'client.out') });
  const info: ClientInfo = { agent, connect, pid, started: new Date().toISOString() };
  writeJson(path.join(dir, 'client.json'), info);
  const log = path.join(dir, 'factorio-current.log');
  const inGame = () => fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes('to(InGame)');
  await waitFor('client bridge and InGame', async () => inGame() && (await bridgeReachable(agent)), 120_000, () => isRunning(pid, dir));
  return info;
}

export async function stopClient(agent: string): Promise<string> {
  const info = loadClient(agent);
  if (!clientRunning(info)) return 'not running';
  const killed = await stopProcess(info.pid!, clientDir(agent), 'SIGTERM', 15_000);
  return killed ? 'killed after 15 s' : 'stopped';
}

/** Maps the `swarm client window` flags to a bridge `window` request. */
export function windowRequest(a: { flags: Record<string, string | true> }): Step {
  const modes: Record<string, Record<string, unknown>> = {
    front: { order: 'front' },
    back: { order: 'back' },
    attach: { detached: false, order: 'front' },
    detach: { detached: true, order: 'back' },
  };
  const picked = Object.keys(modes).filter((m) => a.flags[m] === true);
  if (picked.length > 1) throw new Error('give only one of --front --back --attach --detach');
  const frame = a.flags.frame;
  if (!picked.length && frame === undefined) throw new Error('usage: swarm client window <agent> (--front | --back | --attach | --detach) [--frame x,y,w,h]');
  const req: Step = { op: 'window', ...(picked.length ? modes[picked[0]] : {}) };
  if (frame !== undefined) {
    const f = typeof frame === 'string' ? frame.split(',').map(Number) : [];
    if (f.length !== 4 || f.some((n) => !Number.isFinite(n)) || f[2] <= 0 || f[3] <= 0) throw new Error('--frame must look like x,y,w,h');
    req.frame = f;
  }
  return req;
}

export async function screenshot(agent: string, out: string | undefined, scale: number): Promise<string> {
  const file = path.resolve(out ?? path.join(clientDir(agent), 'shots', `${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const r = await bridgeRequest(agent, { op: 'screenshot', path: file, scale });
  if (!r.ok) throw new Error(`screenshot failed: ${r.error}`);
  return file;
}
