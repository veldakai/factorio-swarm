// Client lifecycle: launch a Factorio game client with the bridge injected, stop it, talk to its bridge socket.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { APP, BIN, DYLIB, DYLIB_EXP, RUNTIME, clientDir, configIni, ensureDataDir, readJson, writeJson, requireName, socketPathOk } from './paths.ts';
import { isRunning, openApp, stopProcess, waitFor, withTimeout } from './proc.ts';
import { giveWay } from './priority.ts';
import { Bridge, type Reply, type Step } from './bridge.ts';
import { STARTING_MARKER, checkSeeded, cleanClients, clientsRoot, dropTemplates, durableNames, logsRoot, promoteToTemplate, pruneTemplates, removeFolder, seedFromTemplate, startingFresh, templateKey, templatesRoot, type CleanResult } from './clientdisk.ts';

export type ClientInfo = { agent: string; connect: string; pid?: number; started: string; profile?: Profile; size?: string; bridge?: BridgeBuild };
/** Which bridge library a client loads: the shared one, or exp (make -C bridge exp) to try a build in one client. */
export type BridgeBuild = 'shared' | 'exp';
export function parseBridge(s: string | undefined): BridgeBuild {
  if (s === undefined || s === 'shared') return 'shared';
  if (s === 'exp') return 'exp';
  throw new Error('--bridge must be shared or exp');
}

/** What a client costs: background (unwatched: half-resolution sprites, effects off, window hidden), watch (same
 *  graphics, window parked where a person can bring it up), stream (full quality for capture). See docs/environment.md. */
export type Profile = 'background' | 'watch' | 'stream';
export const PROFILE_NAMES: Profile[] = ['background', 'watch', 'stream'];
const CHEAP = [
  'graphics-quality=medium', 'texture-compression-level=low-quality',
  'show-smoke=false', 'show-clouds=false', 'show-fog=false', 'show-space-dust=false', 'show-decoratives=false',
  'show-particles=false', 'show-animated-water=false', 'show-tree-distortion=false', 'additional-terrain-effects=false',
  'light-occlusion=false', 'high-quality-animations=false', 'high-quality-shadows=false', 'high-quality-terrain=false',
];
/** graphics: lines for config.ini [graphics] (read at launch); window: the bridge window order after joining. */
export const PROFILES: Record<Profile, { graphics: string[]; window: 'out' | 'back' }> = {
  background: { graphics: ['cache-sprite-atlas=true', ...CHEAP], window: 'out' },
  watch: { graphics: ['cache-sprite-atlas=true', ...CHEAP], window: 'back' },
  stream: { graphics: ['cache-sprite-atlas=true'], window: 'back' },
};

export function parseProfile(s: string | undefined): Profile {
  if (s === undefined) return 'background';
  if (!(PROFILE_NAMES as string[]).includes(s)) throw new Error(`--profile must be one of ${PROFILE_NAMES.join(', ')}`);
  return s as Profile;
}

/** The client's config.ini: the shared base plus the profile's graphics lines. Written at every start. */
export function profileIni(dir: string, profile: Profile): string {
  return configIni(dir) + PROFILES[profile].graphics.map((l) => l + '\n').join('');
}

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
/** Whether the process is certainly not there: ps says it has no such pid, or the pid runs something else. A ps that failed
 *  (timed out, could not start) says nothing. For the places where "not running" would let a second client start. */
export function processGone(pid: number, needle: string, ps: (pid: number) => string = (p) => execFileSync('ps', ['-p', String(p), '-o', 'command='], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] })): boolean {
  try { return !ps(pid).includes(needle); } catch (e) {
    const x = e as { status?: number | null; stderr?: string };
    return x.status === 1 && !x.stderr?.trim(); // ps's answer for a pid that does not exist
  }
}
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
export async function clientStatus(): Promise<{ agent: string; connect: string; pid?: number; running: boolean; bridge: boolean; profile?: Profile }[]> {
  return Promise.all(
    listClients().map(async (c) => {
      const running = clientRunning(c);
      return { agent: c.agent, connect: c.connect, pid: c.pid, running, bridge: running && (await bridgeReachable(c.agent)), profile: c.profile };
    }),
  );
}

export type ClientUsage = { agent: string; cpuPct: number | null; memoryMb: number | null; fps: number | null };

/** "4796M", "1829M-", "512K", "2G" (top's MEM column, the physical footprint including graphics memory) to MB. */
export function parseTopMem(s: string): number | null {
  const m = /^(\d+(?:\.\d+)?)([KMGB])[+-]?$/.exec(s.trim());
  if (!m) return null;
  return Math.round(Number(m[1]) * ({ B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024 } as Record<string, number>)[m[2]]);
}

const run = (cmd: string, args: string[], ms: number) =>
  new Promise<string>((resolve) => execFile(cmd, args, { timeout: ms, maxBuffer: 8 << 20 }, (e, out) => resolve(e ? '' : out)));

/** CPU (ps, a decaying average, percent of one core), physical footprint (top) and rendered frames per second
 *  (two bridge pings sampleMs apart) of the given running clients. Read-only; unknown values are null. */
export async function clientUsage(clients: { agent: string; pid?: number }[], sampleMs = 1000): Promise<ClientUsage[]> {
  const live = clients.filter((c) => c.pid);
  if (!live.length) return [];
  const frames = async (agent: string): Promise<number | null> => {
    try { const r = await bridgeRequest(agent, { op: 'ping' }, 2000); return r.ok ? Number(r.frames) : null; } catch { return null; }
  };
  const t0 = Date.now();
  const [f0, ps, top] = await Promise.all([
    Promise.all(live.map((c) => frames(c.agent))),
    run('ps', ['-o', 'pid=,pcpu=', '-p', live.map((c) => c.pid).join(',')], 5000),
    run('top', ['-l', '1', '-stats', 'pid,mem'], 5000),
  ]);
  await new Promise((r) => setTimeout(r, Math.max(0, sampleMs - (Date.now() - t0))));
  const f1 = await Promise.all(live.map((c) => frames(c.agent)));
  const secs = (Date.now() - t0) / 1000;
  const col = (text: string) => new Map(text.split('\n').map((l) => l.trim().split(/\s+/)).filter((p) => /^\d+$/.test(p[0])).map((p) => [Number(p[0]), p[1]]));
  const cpu = col(ps), mem = col(top);
  return live.map((c, i) => {
    const a = f0[i], b = f1[i];
    return {
      agent: c.agent,
      cpuPct: cpu.has(c.pid!) ? Number(cpu.get(c.pid!)) : null,
      memoryMb: mem.has(c.pid!) ? parseTopMem(mem.get(c.pid!)!) : null,
      fps: a !== null && b !== null && secs > 0 ? Math.round(((b - a) / secs) * 10) / 10 : null,
    };
  });
}

const templateOf = (profile: Profile): string => path.join(templatesRoot(), templateKey(PROFILES[profile].graphics, BIN));

/** The blueprint tools of the shortcut bar, locked until construction robotics. Every agent client has them unlocked
 *  (operator setup, approved by the owner); no other shortcut is touched. */
export const BLUEPRINT_SHORTCUTS = [
  'undo', 'redo', 'copy', 'cut', 'paste', 'import-string', 'give-blueprint', 'give-blueprint-book',
  'give-deconstruction-planner', 'give-upgrade-planner',
];

type Shortcut = { name: string; docked?: boolean; enabled?: boolean };

/** player-data.json with BLUEPRINT_SHORTCUTS enabled and 'import-string' first and docked, so that it takes the first place of the
 *  shortcut bar (import-string.ts clicks it there); everything else and its order as it was; a missing list or entry is added. */
export function unlockShortcuts(data: Record<string, unknown>): Record<string, unknown> {
  const bar = Array.isArray(data['shortcut-bar']) ? (data['shortcut-bar'] as Shortcut[]) : [];
  const listed = new Set(bar.map((e) => e.name));
  const all: Shortcut[] = [
    ...bar.map((e) => (BLUEPRINT_SHORTCUTS.includes(e.name) ? { ...e, enabled: true } : e)),
    ...BLUEPRINT_SHORTCUTS.filter((n) => !listed.has(n)).map((name) => ({ name, docked: false, enabled: true })),
  ];
  const first = all.find((e) => e.name === 'import-string')!;
  return { ...data, 'shortcut-bar': [{ ...first, docked: true }, ...all.filter((e) => e !== first)] };
}

/** Writes the client's player-data.json before the game reads it. A file that is not a JSON object is left alone. */
export function preparePlayerData(dir: string, agent: string): void {
  const file = path.join(dir, 'player-data.json');
  const data = fs.existsSync(file) ? readJson<Record<string, unknown>>(file) : { 'service-username': agent, 'service-token': '' };
  if (data && typeof data === 'object' && !Array.isArray(data)) writeJson(file, unlockShortcuts(data));
}

/** Why the game gave up joining, from its log; undefined while it may still get in. */
export function connectFailure(log: string): string | undefined {
  const said = /MultiplayerManager failed: "([^"\n]*)"/.exec(log)?.[1];
  // A name the server still lists (the lost player) logs no reason: "Connection refused", then Connecting to(Disconnected).
  return said ?? /Connection refused|from\(Connecting\) to\((?:Disconnected|InitializationFailed|ConnectionFailed)\)/.exec(log)?.[0];
}

/** Starts a client. The folder carries a marker from before the game is spawned until the start ends, so a cleaning run
 *  in that time sees a client that is starting, not a stale folder. */
export async function startClient(agent: string, connect: string, opts: { size: string; attached: boolean; profile?: Profile; bridge?: BridgeBuild; password?: string }): Promise<ClientInfo> {
  requireName('agent', agent);
  const marker = path.join(clientDir(agent), STARTING_MARKER);
  fs.mkdirSync(clientDir(agent), { recursive: true });
  fs.writeFileSync(marker, String(process.pid));
  try { return await startClientInner(agent, connect, opts); } finally { fs.rmSync(marker, { force: true }); }
}

async function startClientInner(agent: string, connect: string, opts: { size: string; attached: boolean; profile?: Profile; bridge?: BridgeBuild; password?: string }): Promise<ClientInfo> {
  const profile = opts.profile ?? 'background';
  const build = opts.bridge ?? 'shared';
  const dylib = build === 'exp' ? DYLIB_EXP : DYLIB;
  requireName('agent', agent);
  const dir = clientDir(agent);
  const sock = sockPath(agent);
  if (!socketPathOk(sock)) throw new Error(`socket path too long (${sock})`);
  if (!fs.existsSync(dylib)) throw new Error(build === 'exp' ? 'experimental bridge missing (run: make -C bridge exp)' : 'bridge library missing (run: swarm setup)');
  const existing = readJson<ClientInfo>(path.join(dir, 'client.json'));
  // the message starts the same either way: startOrClean then leaves that client alone
  if (existing?.pid && !processGone(existing.pid, dir)) throw new Error(`client ${agent} is already running (pid ${existing.pid}), or ps could not tell`);
  ensureDataDir(dir);
  fs.writeFileSync(path.join(dir, 'config/config.ini'), profileIni(dir, profile));
  const template = templateOf(profile);
  seedFromTemplate(dir, template); // an APFS clone of the profile's atlas cache: no disk, no cache build
  preparePlayerData(dir, agent);
  fs.rmSync(sock, { force: true });
  fs.rmSync(path.join(dir, 'factorio-current.log'), { force: true });
  const env: Record<string, string> = { DYLD_INSERT_LIBRARIES: dylib, FSWARM_SOCK: sock, FSWARM_LOG: path.join(dir, 'bridge.log') };
  if (opts.attached) env.FSWARM_ATTACHED = '1';
  // Through LaunchServices with -g: a GUI program started directly by a process of the front app (Terminal) is
  // activated by AppKit at launch and takes the keyboard focus. See docs/environment.md (Focus).
  const ini = path.join(dir, 'config/config.ini');
  const pid = await openApp(APP, BIN, [
    '-c', ini,
    '--mp-connect', connect,
    '--disable-audio',
    '--window-size', opts.size,
    ...(opts.password ? ['--password', opts.password] : []),
  ], { env, outFile: path.join(dir, 'client.out'), background: !opts.attached, needle: ini });
  giveWay(pid, { port: Number(connect.split(':').pop()) });
  const info: ClientInfo = { agent, connect, pid, started: new Date().toISOString(), profile, size: opts.size, ...(build === 'exp' ? { bridge: build } : {}) };
  writeJson(path.join(dir, 'client.json'), info);
  const log = path.join(dir, 'factorio-current.log');
  const inGame = () => {
    const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    if (text.includes('to(InGame)')) return true;
    const why = connectFailure(text);
    if (why) throw new Error(`connection refused: ${why}`); // at once: waiting out the time limit cannot help
    return false;
  };
  await waitFor('client bridge and InGame', async () => inGame() && (await bridgeReachable(agent)), 120_000, () => !processGone(pid, dir));
  // The first client of a profile makes the template the next ones clone, once its cache is whole and stable; a client
  // whose cloned cache the game rewrote marks the template suspect.
  if (!checkSeeded(dir, template)) await promoteToTemplate(dir, template);
  if (!opts.attached) await applyWindow(agent, profile);
  return info;
}

/** Hides (background) or parks (watch, stream) the window. Never brings it to the front. */
async function applyWindow(agent: string, profile: Profile): Promise<void> {
  const r = await bridgeRequest(agent, { op: 'window', order: PROFILES[profile].window });
  if (!r.ok) throw new Error(`window ${PROFILES[profile].window} failed: ${r.error}`);
}

/** Switches a client's profile. Between background and watch only the window changes; to or from stream the
 *  graphics settings change, which needs a restart (the player leaves and rejoins, about 5 s with the atlas cache). */
export async function setProfile(agent: string, profile: Profile): Promise<{ restarted: boolean; info: ClientInfo }> {
  const info = loadClient(agent);
  if (!clientRunning(info)) throw new Error(`client ${agent} is not running`);
  const before = info.profile ?? 'stream'; // clients started before profiles ran at full quality
  if (PROFILES[before].graphics.join() === PROFILES[profile].graphics.join()) {
    await applyWindow(agent, profile);
    const next = { ...info, profile };
    writeJson(path.join(clientDir(agent), 'client.json'), next);
    return { restarted: false, info: next };
  }
  await stopClient(agent, { keep: true });
  return { restarted: true, info: await startClient(agent, info.connect, { size: info.size ?? '1280x720', attached: false, profile, bridge: info.bridge ?? 'shared' }) };
}

/** Stops a client. An ephemeral one (not durable: docs/environment.md) then loses its folder, its logs kept small in
 *  runtime/client-logs; keep: true leaves the folder. */
export async function stopClient(agent: string, opts: { keep?: boolean } = {}): Promise<string> {
  const info = loadClient(agent);
  let what = 'not running';
  if (clientRunning(info)) what = (await stopProcess(info.pid!, clientDir(agent), 'SIGTERM', 15_000)) ? 'killed after 15 s' : 'stopped';
  const prof = info.profile ?? 'stream';
  try { checkSeeded(clientDir(agent), templateOf(prof)); } catch { /* best effort */ }
  if (opts.keep || durableNames().includes(agent)) return what;
  const removed = removeFolder(agent, { root: clientsRoot(), logs: logsRoot(), running: clientNameRunning });
  return removed ? `${what}, folder removed (logs in runtime/client-logs)` : what;
}

/** Whether the client folder NAME has a running client (pid and command line, as everywhere else). */
export function clientNameRunning(name: string): boolean {
  const info = readJson<ClientInfo>(path.join(clientsRoot(), name, 'client.json'));
  return (info !== undefined && isRunning(info.pid, path.join(clientsRoot(), name))) || startingFresh(path.join(clientsRoot(), name));
}

/** The one-line report of a cleaning run, and the same for the start of a play session or an evaluation run. */
export function describeClean(r: CleanResult & { templatesRemoved: string[] }): string {
  const gb = r.removed.reduce((s, x) => s + x.bytes, 0) / 2 ** 30;
  return `${r.dryRun ? 'would remove' : 'removed'} ${r.removed.length} stale client folder(s) (${gb.toFixed(1)} GB: ${r.removed.map((x) => x.name).join(' ') || 'none'}); kept ${r.kept.length}${r.templatesRemoved.length ? `; ${r.dryRun ? 'would drop' : 'dropped'} ${r.templatesRemoved.length} stale cache template(s)` : ''}`;
}

/** Cleaning at the start of a play session or an evaluation run: never throws, says what it did. */
export function cleanAtStart(say: (line: string) => void): void {
  try { const r = cleanStaleClients(); if (r.removed.length || r.templatesRemoved.length) say(`client folders: ${describeClean(r)}`); } catch (e) { say(`client folder cleaning skipped: ${(e as Error).message}`); }
}

/** swarm client clean: removes the folders of stopped, non-durable clients idle for minIdleMs, and stale cache templates. */
export function cleanStaleClients(o: { dryRun?: boolean; minIdleMs?: number; templates?: boolean } = {}): CleanResult & { templatesRemoved: string[] } {
  const r = cleanClients({ running: clientNameRunning, dryRun: o.dryRun, minIdleMs: o.minIdleMs });
  const keep = PROFILE_NAMES.map((p) => templateKey(PROFILES[p].graphics, BIN));
  return { ...r, templatesRemoved: o.templates ? dropTemplates(templatesRoot(), o.dryRun) : pruneTemplates(templatesRoot(), keep, o.dryRun) };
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
