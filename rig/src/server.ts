// Server lifecycle: create a save, start/stop a headless Factorio server, run console commands over RCON.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import dgram from 'node:dgram';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { BIN, serverDir, serversRoot, ensureDataDir, readJson, writeJson, requireName } from './paths.ts';
import { isRunning, spawnDetached, stopProcess, waitFor, withTimeout } from './proc.ts';
import { labTurn } from './lab-turns.ts';
import { giveWay } from './priority.ts';
import { Rcon } from './rcon.ts';
import { lockDir, takeLock } from './lock.ts';

export type ServerInfo = { name: string; port: number; rconPort: number; rconPassword: string; seed?: number; pid?: number; /** The run that started a lab server (lab-turns.ts). */ holder?: number };

export const BASE_GAME_PORT = 34297;
export const BASE_RCON_PORT = 27115;

/** Lowest pair (game+i, rcon+i) where neither port is in `taken`. */
export function pickPorts(taken: { game: Set<number>; rcon: Set<number> }): { port: number; rconPort: number } {
  for (let i = 0; ; i++) {
    if (!taken.game.has(BASE_GAME_PORT + i) && !taken.rcon.has(BASE_RCON_PORT + i)) {
      return { port: BASE_GAME_PORT + i, rconPort: BASE_RCON_PORT + i };
    }
  }
}

function udpFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.once('error', () => resolve(false));
    s.bind(port, '0.0.0.0', () => s.close(() => resolve(true)));
  });
}

function tcpFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

export function listServers(): ServerInfo[] {
  const root = serversRoot();
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).flatMap((n) => readJson<ServerInfo>(path.join(root, n, 'server.json')) ?? []);
}

export function loadServer(name: string): ServerInfo {
  const info = readJson<ServerInfo>(path.join(serverDir(name), 'server.json'));
  if (!info) throw new Error(`no server named ${name} (run: swarm server create ${name})`);
  return info;
}

export const serverRunning = (info: ServerInfo) => isRunning(info.pid, serverDir(info.name));

/** Servers with their running state; leaves out the RCON password. */
export function serverStatus(): { name: string; port: number; rconPort: number; pid?: number; running: boolean }[] {
  return listServers().map((s) => ({ name: s.name, port: s.port, rconPort: s.rconPort, pid: s.pid, running: serverRunning(s) }));
}

/** Ports free both in other servers' server.json files and on this machine right now. */
export async function freePorts(): Promise<{ port: number; rconPort: number }> {
  const known = listServers();
  const taken = { game: new Set(known.map((s) => s.port)), rcon: new Set(known.map((s) => s.rconPort)) };
  for (let i = 0; i < 200; i++) {
    const p = pickPorts(taken);
    if ((await udpFree(p.port)) && (await tcpFree(p.rconPort))) return p;
    taken.game.add(p.port);
    taken.rcon.add(p.rconPort);
  }
  throw new Error('no free port pair found');
}

export type CreateOpts = { seed?: number; port?: number; mapGenSettings?: string; mapSettings?: string; autoPause?: boolean; gamePassword?: string; /** A save file: the server gets a copy of it instead of a new map. */ save?: string };

/** Creates the save. Map files are Factorio's own: map-gen settings (peaceful mode lives there) and map settings (enemy expansion). autoPause false keeps the game running with nobody online (evaluation servers). */
export async function createServer(name: string, opts: CreateOpts): Promise<ServerInfo> {
  const info = await reserveServer(name, opts);
  const dir = serverDir(name);
  try {
    return makeMap(info, opts, dir);
  } catch (e) {
    fs.rmSync(path.join(dir, 'server.json'), { force: true }); // gives the ports back
    throw e;
  }
}

let reserving: Promise<unknown> = Promise.resolve();

/** Picks a port pair and writes server.json in one step under a lock, so processes creating servers at the same
 *  time (and tasks in one process) never get the same pair. The file is the reservation; createServer removes it if the map fails. */
export async function reserveServer(name: string, opts: { port?: number }): Promise<ServerInfo> {
  requireName('server', name);
  const turn = reserving.then(async () => {
    const release = await takeLock(lockDir('server', 'ports'), { what: 'port allocation', timeoutMs: 60_000 });
    try {
      const dir = serverDir(name);
      if (fs.existsSync(path.join(dir, 'server.json'))) throw new Error(`server ${name} already exists`);
      const ports = await freePorts();
      const info: ServerInfo = { name, port: opts.port ?? ports.port, rconPort: ports.rconPort, rconPassword: randomBytes(12).toString('hex') };
      ensureDataDir(dir);
      writeJson(path.join(dir, 'server.json'), info);
      return info;
    } finally {
      release();
    }
  });
  reserving = turn.catch(() => {});
  return turn;
}

function makeMap(info: ServerInfo, opts: CreateOpts, dir: string): ServerInfo {
  const name = info.name;
  info.seed = opts.seed;
  writeJson(path.join(dir, 'server-settings.json'), {
    name: `factorio-swarm ${name}`,
    description: '',
    tags: [],
    visibility: { public: false, lan: false },
    require_user_verification: false,
    allow_commands: 'admins-only',
    autosave_interval: 10,
    autosave_slots: 3,
    afk_autokick_interval: 0,
    auto_pause: opts.autoPause ?? true,
    non_blocking_saving: false,
    max_players: 0,
    game_password: opts.gamePassword ?? '',
  });
  fs.mkdirSync(path.join(dir, 'saves'), { recursive: true });
  if (opts.save !== undefined) {
    fs.copyFileSync(opts.save, path.join(dir, `saves/${name}.zip`));
    writeJson(path.join(dir, 'server.json'), info);
    return info;
  }
  const args = ['-c', path.join(dir, 'config/config.ini'), '--create', path.join(dir, `saves/${name}.zip`)];
  if (opts.seed !== undefined) args.push('--map-gen-seed', String(opts.seed));
  for (const [flag, file] of [['--map-gen-settings', opts.mapGenSettings], ['--map-settings', opts.mapSettings]] as const) {
    if (!file) continue;
    if (!fs.existsSync(file)) throw new Error(`${flag} file not found: ${file}`);
    args.push(flag, path.resolve(file));
  }
  const r = spawnSync(BIN, args, { cwd: dir, encoding: 'utf8', timeout: 180_000 });
  if (r.status !== 0) throw new Error(`map creation failed: ${(r.stderr || r.stdout || r.error?.message || '').trim().split('\n').slice(-3).join(' | ')}`);
  writeJson(path.join(dir, 'server.json'), info);
  return info;
}

/** lan: false binds 127.0.0.1, true binds 0.0.0.0, a string binds that address (an IPv4 literal). A lab server waits for its turn (lab-turns.ts). */
export async function startServer(name: string, lan: boolean | string): Promise<ServerInfo> {
  stoppedServer(name); // a wrong name or a running server fails now, not after the wait
  const { info, dir, out, offset } = await labTurn(name, (holder) => spawnServer(name, lan, holder));
  giveWay(info.pid!, { server: name });
  await waitFor('server to reach InGame', () => fs.readFileSync(out, 'utf8').slice(offset).includes('to(InGame)'), 60_000, () => isRunning(info.pid, dir));
  return info;
}

function stoppedServer(name: string): ServerInfo {
  const info = loadServer(name);
  if (serverRunning(info)) throw new Error(`server ${name} is already running (pid ${info.pid})`);
  return info;
}

/** Starts the process. The server is read again here: while it waited it can have been removed, or started by somebody else. */
function spawnServer(name: string, lan: boolean | string, holder?: number): { info: ServerInfo; dir: string; out: string; offset: number } {
  const info = { ...stoppedServer(name), holder };
  const dir = serverDir(name);
  const out = path.join(dir, 'server.out');
  const offset = fs.existsSync(out) ? fs.statSync(out).size : 0;
  info.pid = spawnDetached(BIN, [
    '-c', path.join(dir, 'config/config.ini'),
    '--start-server-load-latest',
    '--server-settings', path.join(dir, 'server-settings.json'),
    '--port', String(info.port),
    '--bind', typeof lan === 'string' ? lan : lan ? '0.0.0.0' : '127.0.0.1',
    '--rcon-bind', `127.0.0.1:${info.rconPort}`,
    '--rcon-password', info.rconPassword,
  ], { cwd: dir, outFile: out });
  writeJson(path.join(dir, 'server.json'), info);
  return { info, dir, out, offset };
}

/** Sets the game password in a stopped server's settings file ('' for none). The file lives under runtime/, outside git. */
export function setGamePassword(name: string, password: string): void {
  const file = path.join(serverDir(name), 'server-settings.json');
  const s = readJson<Record<string, unknown>>(file);
  if (!s) throw new Error(`server ${name} has no settings file`);
  if (s.game_password !== password) writeJson(file, { ...s, game_password: password });
}

/** Sets auto_pause in a stopped server's settings file (a running server reads it at start only). */
export function setAutoPause(name: string, on: boolean): void {
  const file = path.join(serverDir(name), 'server-settings.json');
  const s = readJson<Record<string, unknown>>(file);
  if (!s) throw new Error(`server ${name} has no settings file`);
  if (s.auto_pause !== on) writeJson(file, { ...s, auto_pause: on });
}

export async function stopServer(name: string): Promise<string> {
  const info = loadServer(name);
  if (!serverRunning(info)) return 'not running';
  const killed = await stopProcess(info.pid!, serverDir(name), 'SIGINT', 30_000);
  return killed ? 'killed after 30 s' : 'stopped';
}

export async function rconCommand(name: string, command: string): Promise<string> {
  const info = loadServer(name);
  if (!serverRunning(info)) throw new Error(`server ${name} is not running`);
  const rcon = await withTimeout(Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword), 10_000, 'rcon connect');
  try {
    return await withTimeout(rcon.command(command), 15_000, 'rcon command');
  } finally {
    rcon.close();
  }
}
