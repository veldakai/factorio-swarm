// A cross-process lock: a directory holding the owner's pid. A dead owner's lock (or one that never got a pid and is
// older than 5 s) is taken over, one process at a time: whoever removes a stale lock first holds the takeover guard.
// Used for live test files, one client (so two processes never drive it) and evaluation slots.
import fs from 'node:fs';
import path from 'node:path';
import { RUNTIME } from './paths.ts';

/** Where the lock of a named thing lives: runtime/locks/KIND-NAME.lock. */
/** FSWARM_LOCKS_ROOT moves the lock directory (unit tests use a temp directory). */
export const lockDir = (kind: string, name: string): string => path.join(process.env.FSWARM_LOCKS_ROOT ?? path.join(RUNTIME, 'locks'), `${kind}-${name}.lock`);

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

const readPid = (dir: string): number => { try { return Number(fs.readFileSync(dir + '/pid', 'utf8')); } catch { return 0; } };
const ageMs = (p: string): number => { try { return Date.now() - fs.statSync(p).mtimeMs; } catch { return -1; } };

/** Removes a stale lock under a guard directory that only one process can hold (mkdir is atomic), re-reading the owner
 *  inside the guard, so two processes never both remove it and the second never deletes a lock the first just took.
 *  Returns true when the lock is gone (the caller tries to take it), false when it is live or another process is at it. */
function takeOver(dir: string): boolean {
  const guard = dir + '.takeover';
  try { fs.mkdirSync(guard); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    if (ageMs(guard) > 10_000) fs.rmSync(guard, { recursive: true, force: true }); // a guard holder died
    return false;
  }
  try {
    const age = ageMs(dir);
    if (age < 0) return true; // already gone
    const owner = readPid(dir);
    if (owner ? alive(owner) : age < 5000) return false; // live, or its owner is between mkdir and writing the pid
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } finally {
    fs.rmSync(guard, { recursive: true, force: true });
  }
}

/** Takes the lock, waiting up to timeoutMs (default 20 min); throws when it cannot. Returns the release function,
 *  which is also run when this process exits. */
export async function takeLock(dir: string, opts: { timeoutMs?: number; what?: string } = {}): Promise<() => void> {
  const end = Date.now() + (opts.timeoutMs ?? 20 * 60_000);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  for (;;) {
    try {
      fs.mkdirSync(dir);
      fs.writeFileSync(dir + '/pid', String(process.pid));
      let released = false;
      const release = () => { if (!released) { released = true; fs.rmSync(dir, { recursive: true, force: true }); process.off('exit', release); } };
      process.on('exit', release);
      return release;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const owner = readPid(dir);
      if (owner === process.pid) return () => {}; // this process already holds it
      if (takeOver(dir)) continue;
      if (Date.now() > end) throw new Error(`${opts.what ?? dir} is locked by pid ${owner || '?'} (waited ${Math.round((opts.timeoutMs ?? 1_200_000) / 1000)} s)`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}
