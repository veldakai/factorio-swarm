// The gate of `npm test`: full runs of all worktrees of this repository share a few slots, first come first served, so
// parallel builders queue up instead of slowing each other (and the game) down. State lives in the common git directory:
// one file per holder and per waiter, named by pid, so whatever a killed process leaves behind is dropped by the next.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './paths.ts';
import { takeLock } from './lock.ts';

export const DEFAULT_SLOTS = 2;
const SMALL_RUN = 5;
const DIRS = ['rig/test/unit/', 'agent/test/unit/'];

/** FSWARM_TEST_SLOTS: the number of slots, 0 switches the gate off; anything but a whole number means the default. */
export const slotCount = (v = process.env.FSWARM_TEST_SLOTS): number => (/^\d+$/.test(v ?? '') ? Number(v) : DEFAULT_SLOTS);

/** Where all worktrees of the repository of cwd keep the queue; null outside a repository. */
export function gateDir(cwd: string): string | null {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8', timeout: 5000 });
  return r.status === 0 ? path.join(r.stdout.trim(), 'fswarm-test-gate') : null;
}

/** A run needs a slot unless it names at most 5 files (a directory or a pattern can stand for any number). */
export function needsSlot(args: string[]): boolean {
  const named = args.filter((a) => !a.startsWith('-'));
  const many = (a: string): boolean => /[*?{[]/.test(a) || (fs.existsSync(a) && fs.statSync(a).isDirectory());
  return named.length === 0 || named.length > SMALL_RUN || named.some(many);
}

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

type Entry = { file: string; pid: number; who: string; since: number };
/** The live entries of holders/ or queue/ in name order; those of dead processes are removed. */
function entries(dir: string): Entry[] {
  const out: Entry[] = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name);
    const pid = Number(name.split('-').pop());
    if (!alive(pid)) { fs.rmSync(file, { force: true }); continue; }
    try { out.push({ file, pid, ...(JSON.parse(fs.readFileSync(file, 'utf8')) as { who: string; since: number }) }); } catch { /* released just now */ }
  }
  return out;
}

export type SlotOpts = { dir: string; slots: number; who?: string; log?: (line: string) => void; reportMs?: number; pollMs?: number };

/** Waits, without a time limit, for one of the slots and returns its release function. Says so at once and then once a minute. */
export async function takeSlot(o: SlotOpts): Promise<() => void> {
  if (o.slots <= 0) return () => {};
  const log = o.log ?? ((l) => console.error(l));
  const who = o.who ?? path.basename(ROOT);
  const holders = path.join(o.dir, 'holders'), queue = path.join(o.dir, 'queue');
  fs.mkdirSync(holders, { recursive: true });
  fs.mkdirSync(queue, { recursive: true });
  const locked = async <T>(fn: () => T): Promise<T> => {
    const release = await takeLock(path.join(o.dir, 'mutex.lock'), { what: 'the test queue', timeoutMs: 60_000 });
    try { return fn(); } finally { release(); }
  };
  const record = (): string => JSON.stringify({ who, since: Date.now() });
  const ticket = path.join(queue, `${String(Date.now()).padStart(15, '0')}-${process.pid}`);
  await locked(() => fs.writeFileSync(ticket, record()));
  let nextReport = 0;
  for (;;) {
    const state = await locked(() => {
      const held = entries(holders);
      const place = entries(queue).findIndex((e) => e.file === ticket);
      if (place < 0 || place >= o.slots - held.length) return { held, place, slot: null };
      const slot = path.join(holders, `${process.pid}`);
      fs.writeFileSync(slot, record());
      fs.rmSync(ticket, { force: true });
      return { held, place, slot };
    });
    const got = state.slot;
    if (got !== null) {
      if (nextReport) log('test gate: got a slot, starting');
      return () => fs.rmSync(got, { force: true });
    }
    if (state.place < 0) await locked(() => fs.writeFileSync(ticket, record())); // the queue was cleared by hand
    if (Date.now() >= nextReport) {
      const by = state.held.map((h) => `${h.who} (pid ${h.pid}, ${Math.floor((Date.now() - h.since) / 60_000)} min)`).join(', ');
      log(`test gate: waiting for a test slot, not hung: place ${state.place + 1} in the queue; ${o.slots} slot(s), held by ${by || 'nobody yet'}`);
      nextReport = Date.now() + (o.reportMs ?? 60_000);
    }
    await new Promise((r) => setTimeout(r, o.pollMs ?? 500));
  }
}

/** Runs the command (holding a slot when slot is given), passing on output, signals and how it ended. */
export async function runGated(cmd: string, args: string[], slot: SlotOpts | null): Promise<void> {
  const release = slot ? await takeSlot(slot) : () => {};
  const child = spawn(cmd, args, { stdio: 'inherit' });
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  const forward = (s: NodeJS.Signals): void => { child.kill(s); };
  for (const s of signals) process.on(s, forward);
  child.on('error', (e) => { console.error(`test gate: cannot run ${cmd}: ${e.message}`); release(); process.exit(127); });
  child.on('exit', (code, signal) => {
    release();
    for (const s of signals) process.off(s, forward);
    if (signal) process.kill(process.pid, signal);
    else process.exitCode = code ?? 1;
  });
}

async function main(args: string[]): Promise<void> {
  const dir = gateDir(process.cwd());
  if (!dir) console.error('test gate: no git directory found, running without a slot');
  const flags = args.filter((a) => a.startsWith('-')), files = args.filter((a) => !a.startsWith('-'));
  const slot = dir && needsSlot(args) ? { dir, slots: slotCount() } : null;
  await runGated(process.execPath, ['--test', '--test-concurrency=8', ...flags, ...(files.length ? files : DIRS)], slot);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv.slice(2));
