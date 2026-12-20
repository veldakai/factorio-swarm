// Client folder disk use: one sprite atlas cache per graphics profile, cloned into each client folder (APFS
// clone: no disk until changed), and cleaning of folders nobody needs. Pure selection logic plus small file helpers.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { RUNTIME, readJson } from './paths.ts';

/** The files a client builds on its first start that every client of the same graphics settings would build alike. */
export const CACHE_FILES = ['atlas-cache.dat', 'crop-cache.dat'];
/** Clients that keep their folder when stopped: the play session's handles. More names: runtime/durable-clients.json. */
export const DURABLE_DEFAULT = ['mira', 'kit', 'juno', 'otto'];
/** A folder this idle (no start, no log write) can be cleaned. */
export const MIN_IDLE_MS = 2 * 3600_000;
export const LOG_FILES = ['factorio-current.log', 'bridge.log', 'client.out'];
export const LOG_TAIL_BYTES = 200_000;
export const LOG_MAX_AGE_MS = 7 * 24 * 3600_000;
export const LOG_MAX_BYTES = 40 << 20;

export const clientsRoot = (): string => path.join(RUNTIME, 'clients');
export const logsRoot = (): string => path.join(RUNTIME, 'client-logs');
export const templatesRoot = (): string => path.join(RUNTIME, 'cache-templates');

/** Names of clients that keep their folder: the defaults plus runtime/durable-clients.json {"names": [...]}. */
export function durableNames(file = path.join(RUNTIME, 'durable-clients.json')): string[] {
  const extra = readJson<{ names?: unknown }>(file)?.names;
  return [...DURABLE_DEFAULT, ...(Array.isArray(extra) ? extra.filter((n): n is string => typeof n === 'string') : [])];
}

/** The template folder name for a profile: a hash of its graphics lines and of the game binary (a game update makes new ones). */
export function templateKey(graphics: string[], bin: string): string {
  let ver = 'nobin';
  try { const s = fs.statSync(bin); ver = s.size + ':' + Math.floor(s.mtimeMs); } catch { /* no game: key still works */ }
  return createHash('sha1').update(graphics.join('\n') + '|' + ver).digest('hex').slice(0, 12);
}

/** Clones a file with APFS clone-on-write (cp -c): no space until one side changes. False when it cannot (then nothing is copied). */
export function cloneFile(src: string, dst: string): boolean {
  const tmp = dst + '.tmp-' + process.pid;
  try {
    execFileSync('cp', ['-c', src, tmp], { timeout: 60_000, stdio: 'ignore' });
    fs.renameSync(tmp, dst);
    return true;
  } catch { fs.rmSync(tmp, { force: true }); return false; }
}

/** Puts the template's cache files into a client folder that has none. Returns the files cloned. */
export function seedFromTemplate(dir: string, template: string): string[] {
  const done: string[] = [];
  if (fs.existsSync(path.join(dir, CACHE_FILES[0]))) return done;
  for (const f of CACHE_FILES) {
    const src = path.join(template, f);
    if (fs.existsSync(src) && cloneFile(src, path.join(dir, f))) done.push(f);
  }
  return done;
}

/** Makes the template from a client's own cache files when there is no template yet (a clone: it shares disk with the client). */
export function promoteToTemplate(dir: string, template: string): boolean {
  if (fs.existsSync(path.join(template, CACHE_FILES[0])) || !fs.existsSync(path.join(dir, CACHE_FILES[0]))) return false;
  fs.mkdirSync(template, { recursive: true });
  let ok = true;
  for (const f of CACHE_FILES) if (fs.existsSync(path.join(dir, f))) ok = cloneFile(path.join(dir, f), path.join(template, f)) && ok;
  if (!ok) fs.rmSync(template, { recursive: true, force: true });
  return ok;
}

/** Removes template folders other than the ones in use now (stale after a game update or a graphics change). */
export function pruneTemplates(root: string, keep: string[], dryRun = false): string[] {
  if (!fs.existsSync(root)) return [];
  const gone = fs.readdirSync(root).filter((n) => !keep.includes(n));
  if (!dryRun) for (const n of gone) fs.rmSync(path.join(root, n), { recursive: true, force: true });
  return gone;
}

export type Folder = { name: string; running: boolean; idleMs: number };

/** Client folders under root: real directories only (a symlink is never listed, so never followed or removed). idleMs counts
 *  from the newest of client.json, the logs and client.out. */
export function listFolders(root: string, running: (name: string) => boolean, now = Date.now()): Folder[] {
  if (!fs.existsSync(root)) return [];
  const out: Folder[] = [];
  for (const name of fs.readdirSync(root)) {
    const p = path.join(root, name);
    let st: fs.Stats;
    try { st = fs.lstatSync(p); } catch { continue; }
    if (!st.isDirectory() || st.isSymbolicLink()) continue;
    let newest = st.mtimeMs;
    for (const f of ['client.json', ...LOG_FILES]) { try { newest = Math.max(newest, fs.statSync(path.join(p, f)).mtimeMs); } catch { /* absent */ } }
    out.push({ name, running: running(name), idleMs: Math.max(0, now - newest) });
  }
  return out;
}

/** The folders to remove: not running, not durable, idle for at least minIdleMs (exactly at the threshold counts). */
export function pickStale(folders: Folder[], durable: string[], minIdleMs: number): string[] {
  return folders.filter((f) => !f.running && !durable.includes(f.name) && f.idleMs >= minIdleMs).map((f) => f.name);
}

/** Copies the tail of each log into logsRoot/NAME-STAMP/ (small), then returns that folder, or undefined when there was none. */
export function archiveLogs(dir: string, logs: string, name: string, now = Date.now()): string | undefined {
  const target = path.join(logs, `${name}-${new Date(now).toISOString().replace(/[:.]/g, '-')}`);
  let any = false;
  for (const f of LOG_FILES) {
    const src = path.join(dir, f);
    try {
      const size = fs.statSync(src).size;
      const fd = fs.openSync(src, 'r');
      try {
        const len = Math.min(size, LOG_TAIL_BYTES), buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, size - len);
        fs.mkdirSync(target, { recursive: true });
        fs.writeFileSync(path.join(target, f), buf);
        any = true;
      } finally { fs.closeSync(fd); }
    } catch { /* no such log */ }
  }
  return any ? target : undefined;
}

/** Deletes archived log folders older than maxAgeMs, then the oldest ones until the rest fit in maxBytes. */
export function pruneLogs(logs: string, now = Date.now(), maxAgeMs = LOG_MAX_AGE_MS, maxBytes = LOG_MAX_BYTES): string[] {
  if (!fs.existsSync(logs)) return [];
  const size = (d: string): number => fs.readdirSync(d).reduce((s, f) => { try { return s + fs.statSync(path.join(d, f)).size; } catch { return s; } }, 0);
  const rows = fs.readdirSync(logs).map((n) => ({ n, p: path.join(logs, n) })).filter((r) => { try { return fs.lstatSync(r.p).isDirectory(); } catch { return false; } })
    .map((r) => ({ ...r, t: fs.statSync(r.p).mtimeMs, bytes: size(r.p) })).sort((a, b) => b.t - a.t);
  const gone: string[] = [];
  let total = 0;
  for (const r of rows) {
    total += r.bytes;
    if (now - r.t >= maxAgeMs || total > maxBytes) { fs.rmSync(r.p, { recursive: true, force: true }); gone.push(r.n); total -= r.bytes; }
  }
  return gone;
}

export type CleanResult = { removed: { name: string; bytes: number }[]; kept: string[]; dryRun: boolean };
export type CleanOpts = { root?: string; logs?: string; durable?: string[]; minIdleMs?: number; dryRun?: boolean; now?: number; running: (name: string) => boolean };

/** Disk the folder's files add up to (a clone counts in full: this is what the folder would free if nothing shared it). */
export function folderBytes(dir: string): number {
  let total = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    try { total += e.isDirectory() ? folderBytes(p) : e.isSymbolicLink() ? 0 : fs.lstatSync(p).blocks * 512; } catch { /* vanished */ }
  }
  return total;
}

/** Removes the folder of one client after archiving its logs. Refuses a running client and any name that is not a plain
 *  folder name directly under root. Returns false when it did not remove. */
export function removeFolder(name: string, o: { root: string; logs: string; running: (name: string) => boolean; now?: number }): boolean {
  if (!/^[a-z0-9-]{1,20}$/.test(name)) return false;
  const dir = path.join(o.root, name);
  let st: fs.Stats;
  try { st = fs.lstatSync(dir); } catch { return false; }
  if (!st.isDirectory() || st.isSymbolicLink() || path.dirname(fs.realpathSync(dir)) !== fs.realpathSync(o.root)) return false;
  if (o.running(name)) return false;
  archiveLogs(dir, o.logs, name, o.now);
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

/** Removes every stale client folder (see pickStale), keeping logs. With dryRun only reports. */
export function cleanClients(o: CleanOpts): CleanResult {
  const root = o.root ?? clientsRoot(), logs = o.logs ?? logsRoot(), now = o.now ?? Date.now();
  const folders = listFolders(root, o.running, now);
  const stale = pickStale(folders, o.durable ?? durableNames(), o.minIdleMs ?? MIN_IDLE_MS);
  const removed: { name: string; bytes: number }[] = [];
  for (const name of stale) {
    const bytes = folderBytes(path.join(root, name));
    if (o.dryRun || removeFolder(name, { root, logs, running: o.running, now })) removed.push({ name, bytes });
  }
  if (!o.dryRun) pruneLogs(logs, now);
  return { removed, kept: folders.map((f) => f.name).filter((n) => !removed.some((r) => r.name === n)), dryRun: o.dryRun === true };
}
