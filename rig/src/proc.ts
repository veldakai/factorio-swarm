// Process helpers: detached spawn, pid checks, waiting with timeouts, and command-line argument parsing.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** True only if the pid exists and its command line contains `needle` (guards against recycled pids). */
export function isRunning(pid: number | undefined, needle: string): boolean {
  if (!pid) return false;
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
