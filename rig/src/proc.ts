// Process helpers: detached spawn, pid checks, waiting with timeouts, and command-line argument parsing.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** True only if the pid exists and its command line contains `needle` (guards against recycled pids). */
export function isRunning(pid: number | undefined, needle: string): boolean {
  if (!pid) return false;
  // A process that is gone needs no ps: status reads hundreds of old server and session files, one ps each was seconds of CPU.
  try { process.kill(pid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false; }
  try {
    const cmd = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8', timeout: 5000 });
    return cmd.includes(needle);
  } catch {
    return false;
  }
}

/** Starts a program directly (no shell in between), detached, with stdout and stderr appended to outFile. */
export function spawnDetached(bin: string, args: string[], opts: { cwd: string; env?: Record<string, string>; outFile: string }): number {
  const fd = fs.openSync(opts.outFile, 'a');
  const child = spawn(bin, args, {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    detached: true,
    stdio: ['ignore', fd, fd],
  });
  child.unref();
  fs.closeSync(fd);
  if (!child.pid) throw new Error(`could not start ${bin}`);
  return child.pid;
}

/** Arguments for `open` that start a new instance of an app bundle through LaunchServices. With `background` (-g)
 *  macOS does not activate it at launch. Only `env` reaches the app: LaunchServices does not pass our environment. */
export function openArgs(app: string, args: string[], opts: { env: Record<string, string>; outFile: string; background: boolean }): string[] {
  return [
    '-n', ...(opts.background ? ['-g'] : []), '-a', app,
    '--stdout', opts.outFile, '--stderr', opts.outFile,
    ...Object.entries(opts.env).flatMap(([k, v]) => ['--env', `${k}=${v}`]),
    '--args', ...args,
  ];
}

/** Pid of the process whose command line is `bin` followed by arguments that contain `needle` (not `open` itself). */
export function findPid(bin: string, needle: string): number | undefined {
  const out = execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', timeout: 5000, maxBuffer: 16 << 20 });
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+) (.*)$/.exec(line);
    if (m && m[2].startsWith(bin + ' ') && m[2].includes(needle)) return Number(m[1]);
  }
  return undefined;
}

/** Starts an app bundle with `open` (see openArgs) and returns the pid of its executable `bin`, found by `needle`. */
export async function openApp(app: string, bin: string, args: string[], opts: { env: Record<string, string>; outFile: string; background: boolean; needle: string }): Promise<number> {
  execFileSync('open', openArgs(app, args, opts), { timeout: 30_000, stdio: 'ignore' });
  const end = Date.now() + 15_000;
  while (Date.now() < end) {
    const pid = findPid(bin, opts.needle);
    if (pid) return pid;
    await sleep(200);
  }
  throw new Error(`started ${app} but found no process running ${bin} with ${opts.needle}`);
}

/** Polls `check` until it returns true. Fails on timeout or as soon as `alive` says the process died. */
export async function waitFor(what: string, check: () => boolean | Promise<boolean>, timeoutMs: number, alive: () => boolean = () => true): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    if (!alive()) throw new Error(`process exited while waiting for ${what}`);
    await sleep(500);
  }
  throw new Error(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${what}`);
}

/** Sends `first`, waits up to graceMs for the process to go away, then SIGKILLs it. Returns true if it had to be killed. */
export async function stopProcess(pid: number, needle: string, first: NodeJS.Signals, graceMs: number): Promise<boolean> {
  process.kill(pid, first);
  const end = Date.now() + graceMs;
  while (Date.now() < end) {
    if (!isRunning(pid, needle)) return false;
    await sleep(300);
  }
  process.kill(pid, 'SIGKILL');
  await sleep(500);
  return true;
}

/** Rejects if `p` takes longer than ms. */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  const timer = new Promise<never>((_, rej) => {
    t = setTimeout(() => rej(new Error(`${what} timed out`)), ms);
  });
  return Promise.race([p, timer]).finally(() => clearTimeout(t));
}

export type Args = { pos: string[]; flags: Record<string, string | true> };

/** Splits argv into positional words and --flags. Names in `bools` take no value; other flags take the next word. */
export function parseArgs(argv: string[], bools: string[] = []): Args {
  const pos: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--') && a.length > 2) {
      const name = a.slice(2);
      if (bools.includes(name)) flags[name] = true;
      else if (i + 1 < argv.length) flags[name] = argv[++i];
      else throw new Error(`--${name} needs a value`);
    } else pos.push(a);
  }
  return { pos, flags };
}

/** Returns a flag's string value, or undefined when absent. */
export function flag(a: Args, name: string): string | undefined {
  const v = a.flags[name];
  return typeof v === 'string' ? v : undefined;
}
