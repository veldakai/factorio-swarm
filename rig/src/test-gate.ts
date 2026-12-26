// The gate of `npm test`: full runs of all worktrees of this repository share a few slots, first come first served, so
// parallel builders queue up instead of slowing each other (and the game) down. State lives in the common git directory:
// one file per holder and per waiter, named by pid, so whatever a killed process leaves behind is dropped by the next.
// Nothing here waits for ever: a wait, a run and a slot each have a limit. The default export is the reporter that counts tests.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './paths.ts';
import { takeLock } from './lock.ts';

export const DEFAULT_SLOTS = 2;
const SMALL_RUN = 5;
const MINUTE = 60_000;
export const WAIT_MS = 40 * MINUTE;
/** Less than CHECK_MS of land.ts, which stops a check from outside, and less than HOLD_MS. */
export const RUN_MS = 24 * MINUTE;
export const HOLD_MS = 30 * MINUTE;
const GRACE_MS = 5000;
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

/** An entry older than its limit is stale although its pid is alive: a hung process, or the pid was reused. */
export const expired = (since: number, maxMs: number, now = Date.now()): boolean => now - since > maxMs;

type Entry = { file: string; pid: number; who: string; since: number };
/** The live entries of holders/ or queue/ in name order; those of dead processes and expired ones are removed. */
function entries(dir: string, maxMs: number): Entry[] {
  const out: Entry[] = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name);
    const pid = Number(name.split('-').pop());
    if (!alive(pid)) { fs.rmSync(file, { force: true }); continue; }
    try {
      const e = JSON.parse(fs.readFileSync(file, 'utf8')) as { who: string; since: number };
      if (expired(e.since, maxMs)) fs.rmSync(file, { force: true });
      else out.push({ file, pid, ...e });
    } catch { /* released just now */ }
  }
  return out;
}

export type SlotOpts = { dir: string; slots: number; who?: string; log?: (line: string) => void; reportMs?: number; pollMs?: number; maxWaitMs?: number };

/** Waits up to maxWaitMs for one of the slots and returns its release function; throws, naming the holders, when none
 *  came free. Says that it waits at once and then once a minute. */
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
  const maxWaitMs = o.maxWaitMs ?? WAIT_MS;
  const end = Date.now() + maxWaitMs;
  let nextReport = 0;
  for (;;) {
    const state = await locked(() => {
      const held = entries(holders, HOLD_MS);
      const place = entries(queue, WAIT_MS + MINUTE).findIndex((e) => e.file === ticket);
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
    const by = state.held.map((h) => `${h.who} (pid ${h.pid}, ${Math.floor((Date.now() - h.since) / MINUTE)} min)`).join(', ');
    if (Date.now() >= end) {
      await locked(() => fs.rmSync(ticket, { force: true }));
      throw new Error(`test gate: no test slot after ${Math.round(maxWaitMs / MINUTE)} min; ${o.slots} slot(s), held by ${by || 'nobody'}; a holder loses its slot after ${HOLD_MS / MINUTE} min`);
    }
    if (Date.now() >= nextReport) {
      log(`test gate: waiting for a test slot, not hung: place ${state.place + 1} in the queue; ${o.slots} slot(s), held by ${by || 'nobody yet'}`);
      nextReport = Date.now() + (o.reportMs ?? 60_000);
    }
    await new Promise((r) => setTimeout(r, o.pollMs ?? 500));
  }
}

export type RunOpts = { runMs?: number; graceMs?: number; verdict?: () => string | null };

/** Runs the command (holding a slot when slot is given) in its own process group, passing on output, signals and how it
 *  ended. A signal or the run limit ends the whole group, by SIGKILL after graceMs. verdict can fail a run that exited 0. */
export async function runGated(cmd: string, args: string[], slot: SlotOpts | null, o: RunOpts = {}): Promise<void> {
  const release = slot ? await takeSlot(slot) : () => {};
  // A group of its own gets no signal from the terminal, so it must not read from it either.
  const child = spawn(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], detached: true });
  const group = (s: NodeJS.Signals): void => {
    if (child.pid === undefined) return;
    try { process.kill(-child.pid, s); } catch { /* the group is gone */ }
  };
  let grace: NodeJS.Timeout | undefined;
  let stopped = false, timedOut = false;
  const stop = (s: NodeJS.Signals): void => {
    stopped = true;
    group(s);
    grace ??= setTimeout(() => group('SIGKILL'), o.graceMs ?? GRACE_MS);
  };
  const runMs = o.runMs ?? RUN_MS;
  const limit = setTimeout(() => {
    timedOut = true;
    console.error(`test gate: the run took more than ${runMs / MINUTE} min, ending it`);
    stop('SIGTERM');
  }, runMs);
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const s of signals) process.on(s, stop);
  child.on('error', (e) => { console.error(`test gate: cannot run ${cmd}: ${e.message}`); release(); process.exit(127); });
  child.on('exit', (code, signal) => {
    clearTimeout(limit);
    clearTimeout(grace);
    if (stopped) group('SIGKILL'); // whatever outlived the leader
    release();
    for (const s of signals) process.off(s, stop);
    const failed = !stopped && code === 0 ? o.verdict?.() : null;
    if (failed) console.error(`test gate: ${failed}`);
    if (timedOut || failed) process.exitCode = 1;
    else if (signal) process.kill(process.pid, signal);
    else process.exitCode = code ?? 1;
  });
}

/** The second reporter of every run: writes the number of tests the run had. */
export default async function* countTests(events: AsyncIterable<{ type: string; data: { file?: string; counts?: { tests: number } } }>): AsyncGenerator<string> {
  for await (const e of events) if (e.type === 'test:summary' && e.data.file === undefined) yield String(e.data.counts?.tests ?? 0);
}

/** The reporter flags that add the counter beside what the caller asked for (spec on stdout when nothing). */
function reporters(flags: string[], countFile: string): string[] {
  const own = flags.some((f) => f.startsWith('--test-reporter='));
  const placed = flags.some((f) => f.startsWith('--test-reporter-destination='));
  return [...(own ? [] : ['--test-reporter=spec']), ...(placed ? [] : ['--test-reporter-destination=stdout']),
    `--test-reporter=${import.meta.url}`, `--test-reporter-destination=${countFile}`];
}

async function main(args: string[]): Promise<void> {
  const dir = gateDir(process.cwd());
  if (!dir) console.error('test gate: no git directory found, running without a slot');
  const flags = args.filter((a) => a.startsWith('-')), files = args.filter((a) => !a.startsWith('-'));
  const slot = dir && needsSlot(args) ? { dir, slots: slotCount() } : null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-count-'));
  process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
  const count = path.join(tmp, 'tests');
  const verdict = (): string | null => (fs.existsSync(count) && Number(fs.readFileSync(count, 'utf8')) > 0 ? null : 'the run found no tests: check the files and patterns named');
  await runGated(process.execPath, ['--test', '--test-concurrency=8', ...flags, ...reporters(flags, count), ...(files.length ? files : DIRS)], slot, { verdict });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main(process.argv.slice(2)).catch((e: Error) => { console.error(e.message); process.exitCode = 1; });
}
