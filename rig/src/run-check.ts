// One check of a landing (the type check, the unit tests): its whole output is kept in a file, its time limit stops every process it
// started, and what failed can be named without reading thousands of lines.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { processes, type Proc } from './lab-turns.ts';
import { sleep } from './proc.ts';

/** npm test needs up to 5 s to end its test processes on SIGTERM (GRACE_MS of test-gate.ts). */
const GRACE_MS = 10_000;
const SHOWN = 20;

/** The process root and everything below it. */
export function family(procs: Proc[], root: number): Proc[] {
  const out = procs.filter((p) => p.pid === root);
  for (const p of out) out.push(...procs.filter((c) => c.ppid === p.pid && c.pid !== p.pid));
  return out;
}

/** False when there is no such process (or group, for a negative pid). Signal 0 only asks. */
const signal = (pid: number, s: NodeJS.Signals | 0): boolean => { try { return process.kill(pid, s); } catch { return false; } };

/** Ends a child that leads its own process group, and all it started, also in groups of their own: SIGTERM, then SIGKILL for what is left after graceMs. */
export async function endFamily(root: number, graceMs: number): Promise<void> {
  const list = (): Promise<Proc[]> => processes().catch(() => []);
  const mine = family(await list(), root);
  signal(-root, 'SIGTERM');
  for (const p of mine) signal(p.pid, 'SIGTERM'); // those in groups of their own
  const left = async (): Promise<Proc[]> => {
    const now = await list();
    const alive = mine.filter((m) => now.some((p) => p.pid === m.pid && p.command === m.command)); // same command: not a reused pid
    return [...new Map(alive.flatMap((m) => family(now, m.pid)).map((p) => [p.pid, p])).values()];
  };
  let rest = await left();
  // the group is asked too: a busy machine may give no process list, and the group must not be killed before npm test has ended its tests
  for (const end = Date.now() + graceMs; (rest.length || signal(-root, 0)) && Date.now() < end; rest = await left()) await sleep(200);
  if (signal(-root, 0)) signal(-root, 'SIGKILL');
  for (const p of rest) signal(p.pid, 'SIGKILL');
}

export type CheckOpts = { cwd: string; env?: Record<string, string>; timeoutMs: number; /** Gets the output; what is in it already stays. */ outFile: string; graceMs?: number };

/** Runs a check; ok is exit status 0. A signal to this process ends the check first, then this process. */
export async function runCheck(cmd: string, args: string[], o: CheckOpts): Promise<{ ok: boolean; out: string }> {
  fs.mkdirSync(path.dirname(o.outFile), { recursive: true });
  const fd = fs.openSync(o.outFile, 'a');
  const from = fs.fstatSync(fd).size;
  const child = spawn(cmd, args, { cwd: o.cwd, env: { ...process.env, ...o.env }, stdio: ['ignore', fd, fd], detached: true });
  fs.closeSync(fd);
  let ending: Promise<void> | undefined, timedOut = false;
  const end = (): Promise<void> => (ending ??= child.pid === undefined ? Promise.resolve() : endFamily(child.pid, o.graceMs ?? GRACE_MS));
  const codes = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;
  const onSignal = (s: NodeJS.Signals): void => { void end().finally(() => process.exit(codes[s as keyof typeof codes])); };
  for (const s of Object.keys(codes)) process.on(s, onSignal);
  const limit = setTimeout(() => { timedOut = true; void end(); }, o.timeoutMs);
  try {
    const failed = await new Promise<string | null>((resolve) => {
      child.on('error', (e) => resolve(`cannot run ${cmd}: ${e.message}`));
      child.on('exit', (code, s) => resolve(code === 0 ? null : s ? `ended by ${s}` : ''));
    });
    clearTimeout(limit);
    await ending;
    const out = fs.readFileSync(o.outFile).subarray(from).toString('utf8').trimEnd();
    const note = timedOut ? `(timed out after ${o.timeoutMs / 1000} s; its processes are stopped)` : failed;
    return { ok: failed === null && !timedOut, out: note ? `${out}\n${note}`.trimStart() : out };
  } finally {
    clearTimeout(limit);
    for (const s of Object.keys(codes)) process.off(s, onSignal);
  }
}

/** The failed tests in the output of node --test (spec reporter), "FILE:LINE  NAME"; without its closing list (a run that was stopped) the names marked as failed so far. */
export function failedTests(output: string): string[] {
  const text = output.replace(/\x1b\[[\d;]*m/g, '');
  const at = text.lastIndexOf('\n✖ failing tests:');
  const name = (s: string): string => s.replace(/ \([\d.]+ms\)$/, '');
  if (at >= 0) return [...text.slice(at).matchAll(/^test at (.+):(\d+):\d+\n✖ (.*)$/gm)].map((m) => `${m[1]}:${m[2]}  ${name(m[3])}`);
  return [...text.matchAll(/^\s*✖ (.* \([\d.]+ms\))$/gm)].map((m) => name(m[1]));
}

const AGAIN_FILES = 5;
/** The test files to run once more, alone: those of a run that came to its end with failures in at most five files. Beside a live
 *  session a test that waits on time fails now and then; what is really broken fails alone too. Empty: the failure stands. */
export function filesAgain(output: string): string[] {
  const text = output.replace(/\x1b\[[\d;]*m/g, '');
  const count = (what: string): number => Number([...text.matchAll(new RegExp(`^ℹ ${what} (\\d+)$`, 'gm'))].at(-1)?.[1] ?? NaN);
  const at = text.lastIndexOf('\n✖ failing tests:');
  if (at < 0 || count('cancelled') !== 0 || /^(\(timed out|ended by|test gate: the run took)/m.test(text.slice(text.lastIndexOf('\nℹ tests ')))) return [];
  const named = [...text.slice(at).matchAll(/^test at (.+):\d+:\d+\n✖ /gm)].map((m) => m[1]);
  const files = [...new Set(named)];
  return named.length >= count('fail') && files.length <= AGAIN_FILES ? files : [];
}

/** What to show of a failed check: the failed tests first, then the details of the first ones; the end of the output when no test is named. */
export function failureText(output: string): string {
  const failed = failedTests(output);
  const lines = output.split('\n');
  if (!failed.length) return lines.slice(-25).join('\n');
  const at = lines.findLastIndex((l) => l.includes('✖ failing tests:'));
  return [
    `${failed.length} failed test${failed.length > 1 ? 's' : ''}:`, ...failed.slice(0, SHOWN).map((f) => '  ' + f),
    ...(failed.length > SHOWN ? [`  and ${failed.length - SHOWN} more`] : []),
    ...(at >= 0 ? lines.slice(at + 1, at + 41) : lines.slice(-5)),
  ].join('\n');
}
