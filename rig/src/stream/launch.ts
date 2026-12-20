// Starting OBS the quiet way: in the background, straight into the Factorio Swarm profile and collection, on the neutral Starting soon card,
// so the owner's own profile (camera, devices) is never loaded and nothing is switched through on the way. Waits for the websocket with a timeout.
import { execFile, execFileSync } from 'node:child_process';
import { ObsWs, obsConnection } from './obsws.ts';
import { PROFILE, prepareDisk, notOurs } from './setup.ts';

/** Flags of OBS 32.1.2 (checked with OBS --help): profile, collection, start scene, no updater prompt, no missing-files dialog. Never a start-output flag. */
export const LAUNCH_ARGS = ['--profile', PROFILE, '--collection', PROFILE, '--scene', 'Starting soon', '--disable-updater', '--disable-missing-files-check'];

export function obsRunning(): boolean {
  try { execFileSync('pgrep', ['-x', 'OBS'], { timeout: 3000, stdio: 'ignore' }); return true; } catch { return false; }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Starts OBS if it is not running (making the profile and collection on disk first when they are missing) and waits for the websocket. Returns a line saying what happened. */
export async function startObs(opts: { from?: string; timeoutMs?: number } = {}): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 45_000;
  const lines: string[] = [];
  if (!obsRunning()) {
    lines.push(...prepareDisk(opts.from));
    await new Promise<void>((res, rej) => execFile('open', ['-g', '-a', 'OBS', '--args', ...LAUNCH_ARGS], { timeout: 10_000 }, (e) => (e ? rej(e) : res())));
    lines.push('OBS started in the background in the Factorio Swarm profile and collection');
  } else lines.push('OBS is already running');
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      const c = await ObsWs.connect(obsConnection(), 2500);
      try { const why = await notOurs(c, PROFILE); lines.push(why ? why : 'OBS is on the Factorio Swarm profile and collection'); } finally { c.close(); }
      return lines.join('\n');
    } catch (e) {
      if (Date.now() > end) throw new Error(`OBS did not answer on its websocket within ${timeoutMs / 1000} s: ${(e as Error).message}. A dialog may be waiting in OBS (after a crash it can ask about Safe Mode).`);
      await sleep(1500);
    }
  }
}
