// Repository layout, name validation and the Factorio write-data dir config shared by servers and clients.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** This checkout: source files, charters, playbooks, eval cases and tests come from here (a worktree runs its own code). */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Git's common dir (the shared .git) of the repository that dir lies in, read from the files, without starting git:
 *  every swarm command, agent and test file asks this at start. A worktree's .git is a file that names its own git dir,
 *  whose commondir file names the shared one. Undefined outside a repository. */
export function gitCommonDir(dir: string): string | undefined {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const dot = path.join(d, '.git');
    let st: fs.Stats | undefined;
    try { st = fs.statSync(dot); } catch { /* not here: look one up */ }
    if (st?.isDirectory()) return dot;
    if (st?.isFile()) {
      try {
        const m = /^gitdir: (.+)$/m.exec(fs.readFileSync(dot, 'utf8'));
        if (!m) return undefined;
        const own = path.resolve(d, m[1].trim());
        const common = path.join(own, 'commondir');
        return fs.existsSync(common) ? path.resolve(own, fs.readFileSync(common, 'utf8').trim()) : own;
      } catch { return undefined; }
    }
    if (path.dirname(d) === d) return undefined;
  }
}

/** The commit HEAD of the checkout at dir points at, read from git's files without starting git (the loader asks every pass);
 *  undefined when the files do not say (git can then be asked). */
export function headHash(dir: string): string | undefined {
  try {
    const common = gitCommonDir(dir);
    if (!common) return undefined;
    const dot = path.join(path.resolve(dir), '.git');
    const own = fs.statSync(dot).isFile() ? path.resolve(dir, /^gitdir: (.+)$/m.exec(fs.readFileSync(dot, 'utf8'))![1].trim()) : dot;
    const head = fs.readFileSync(path.join(own, 'HEAD'), 'utf8').trim();
    const hex = /^[0-9a-f]{40,64}$/;
    if (hex.test(head)) return head;
    const ref = /^ref: (.+)$/.exec(head)?.[1];
    if (!ref) return undefined;
    const loose = path.join(common, ref);
    if (fs.existsSync(loose)) { const h = fs.readFileSync(loose, 'utf8').trim(); return hex.test(h) ? h : undefined; }
    const packed = path.join(common, 'packed-refs');
    if (!fs.existsSync(packed)) return undefined;
    for (const l of fs.readFileSync(packed, 'utf8').split('\n')) { const [h, r] = l.split(' '); if (r === ref && hex.test(h)) return h; }
    return undefined;
  } catch { return undefined; }
}

/** The main checkout of the repository that dir belongs to: the parent of git's common dir. In the main checkout itself,
 *  and outside a repository, it is dir. */
export function mainCheckout(dir: string): string {
  const common = gitCommonDir(dir);
  return common && path.basename(common) === '.git' ? path.dirname(common) : dir;
}

/** The main checkout: the game runtime, live status files and node_modules are shared and live only here. */
export const MAIN_ROOT = mainCheckout(ROOT);
export const RUNTIME = path.join(MAIN_ROOT, 'runtime');
/** status/build-matrix.json and status/work-log.jsonl: one live copy, always in the main checkout. */
export const STATUS_DIR = path.join(MAIN_ROOT, 'status');
export const APP = path.join(RUNTIME, 'factorio.app');
export const BIN = path.join(APP, 'Contents/MacOS/factorio');
export const DYLIB = path.join(RUNTIME, 'bridge/libfswarm-bridge.dylib');
/** The experimental build (make -C bridge exp), loaded only by a client started with --bridge exp. */
export const DYLIB_EXP = path.join(RUNTIME, 'bridge-exp/libfswarm-bridge.dylib');

/** Where the servers live; FSWARM_SERVERS_ROOT moves it (unit tests use a temp directory and never read the machine's servers). */
export const serversRoot = (): string => process.env.FSWARM_SERVERS_ROOT ?? path.join(RUNTIME, 'servers');
/** A one-line warning when a test-only root is set in the environment of a CLI command; null when none is. */
export function testRootWarning(env: NodeJS.ProcessEnv = process.env): string | null {
  const set = ['FSWARM_SERVERS_ROOT', 'FSWARM_LOCKS_ROOT'].filter((k) => env[k]);
  return set.length ? `swarm: warning: ${set.join(' and ')} set: test-only, servers and locks are not the real ones` : null;
}
export const serverDir = (name: string) => path.join(serversRoot(), name);
export const clientDir = (agent: string) => path.join(RUNTIME, 'clients', agent);

/** Server names and agent names share one rule: they end up in paths and socket names. */
export function validName(name: string): boolean {
  return /^[a-z0-9-]{1,20}$/.test(name);
}

export function requireName(kind: string, name: string | undefined): string {
  if (!name || !validName(name)) throw new Error(`${kind} name must match [a-z0-9-]{1,20}`);
  return name;
}

/** The unix socket path must fit in sockaddr_un (104 bytes on macOS). */
export function socketPathOk(p: string): boolean {
  return Buffer.byteLength(p) < 100;
}

export function configIni(dir: string): string {
  return `[path]
read-data=__PATH__system-read-data__
write-data=${dir}

[other]
check-updates=false
enable-crash-log-uploading=false

[graphics]
full-screen=false
`;
}

/** Creates the write-data dir with its config.ini (an existing config is left alone). */
export function ensureDataDir(dir: string): void {
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  const ini = path.join(dir, 'config/config.ini');
  if (!fs.existsSync(ini)) fs.writeFileSync(ini, configIni(dir));
}

export function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

export function writeJson(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`; // a kill during the write leaves the old file whole
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}
