// A cross-process lock: a directory holding the owner's pid. A dead owner's lock is taken over.
// Used for live test files, one client (so two processes never drive it) and evaluation slots.
import fs from 'node:fs';
import path from 'node:path';
import { RUNTIME } from './paths.ts';

/** Where the lock of a named thing lives: runtime/locks/KIND-NAME.lock. */
export const lockDir = (kind: string, name: string): string => path.join(RUNTIME, 'locks', `${kind}-${name}.lock`);

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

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
      let owner = 0; // no pid file yet: the owner is between mkdir and write
      try { owner = Number(fs.readFileSync(dir + '/pid', 'utf8')); } catch {}
      if (owner === process.pid) return () => {}; // this process already holds it
      if (owner && !alive(owner)) { fs.rmSync(dir, { recursive: true, force: true }); continue; }
      if (Date.now() > end) throw new Error(`${opts.what ?? dir} is locked by pid ${owner || '?'} (waited ${Math.round((opts.timeoutMs ?? 1_200_000) / 1000)} s)`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}
