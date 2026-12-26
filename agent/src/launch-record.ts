// What the team sent up by rocket lately: launch_rocket notes each load, platform_go asks for it before a departure. One line a launch
// in a file beside the team board (kept over restarts); without a team, in memory.
import fs from 'node:fs';
import path from 'node:path';
import { nestTeam } from './losses-nests.ts';
import type { Launched } from '../../rig/src/routines/platform-go.ts';
import type { Hands } from './tools.ts';

const alone = new WeakMap<object, Launched[]>();
const fileOf = (h: Hands): string | undefined => {
  const dir = h.looks.memory && nestTeam(h.looks.memory)?.board.dir;
  return dir ? path.join(dir, 'launches.jsonl') : undefined;
};

export function noteLaunch(h: Hands, l: Launched): void {
  const file = fileOf(h);
  if (file) fs.appendFileSync(file, JSON.stringify(l) + '\n');
  else alone.set(h.looks, [...(alone.get(h.looks) ?? []), l]);
}

/** All noted, the newest 200; a line that cannot be read is left out. */
export function readLaunches(h: Hands): Launched[] {
  const file = fileOf(h);
  if (!file) return alone.get(h.looks) ?? [];
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').slice(-200).flatMap((line) => { try { return line ? [JSON.parse(line) as Launched] : []; } catch { return []; } });
}
