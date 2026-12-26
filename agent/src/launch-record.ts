// What the team sent up by rocket lately: launch_rocket notes each load, platform_go asks for it before a departure. One line a launch
// in a file beside the team board (kept over restarts); without a team, in memory. platform_go marks a ship it started or saw elsewhere:
// what was launched for it before that is done with.
import fs from 'node:fs';
import path from 'node:path';
import { nestTeam } from './losses-nests.ts';
import type { Launched } from '../../rig/src/routines/platform-go.ts';
import type { Hands } from './tools.ts';

/** Drops the earlier launches for this platform, but for those over keep. */
type Mark = { mark: string; keep?: string };
const alone = new WeakMap<object, (Launched | Mark)[]>();
const fileOf = (h: Hands): string | undefined => {
  const dir = h.looks.memory && nestTeam(h.looks.memory)?.board.dir;
  return dir ? path.join(dir, 'launches.jsonl') : undefined;
};

function note(h: Hands, l: Launched | Mark): void {
  const file = fileOf(h);
  if (file) fs.appendFileSync(file, JSON.stringify(l) + '\n');
  else alone.set(h.looks, [...(alone.get(h.looks) ?? []), l]);
}

export const noteLaunch = (h: Hands, l: Launched): void => note(h, l);

const done = (l: Launched, m: Mark): boolean => l.platform === m.mark && l.over !== m.keep;

/** platform_go started this ship (no keep), or saw it away from every planet but keep. */
export function markShip(h: Hands, platform: string, keep?: string): void {
  const m: Mark = { mark: platform, ...(keep ? { keep } : {}) };
  if (readLaunches(h).some((l) => done(l, m))) note(h, m);
}

function noted(h: Hands): (Launched | Mark)[] {
  const file = fileOf(h);
  if (!file) return alone.get(h.looks) ?? [];
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').slice(-200).flatMap((line) => { try { return line ? [JSON.parse(line) as Launched | Mark] : []; } catch { return []; } });
}

/** Those still looked for, of the newest 200 lines; a line that cannot be read is left out. */
export function readLaunches(h: Hands): Launched[] {
  return noted(h).reduce<Launched[]>((out, l) => ('mark' in l ? out.filter((x) => !done(x, l)) : [...out, l]), []);
}
