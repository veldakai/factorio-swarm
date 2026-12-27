// What is left of the coded ammunition duty for gun turrets, which is gone (laser turrets hold the base): the name of the better
// magazine, and the list of chests the owner keeps, which run.ts reads and hands to arming (rearm.ts).
import fs from 'node:fs';
import path from 'node:path';
import type { Pos } from '../../rig/src/senses.ts';

export const PIERCING = 'piercing-rounds-magazine';

export const KEPT_FILE = 'kept-chests.json';
/** The chests the owner keeps for something else, such as a kit an order collects: a list of "x,y" in the game's board directory. No file: none. */
export function keptChests(dir: string): Pos[] {
  let text: string;
  try { text = fs.readFileSync(path.join(dir, KEPT_FILE), 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  const list = JSON.parse(text) as unknown;
  if (!Array.isArray(list)) throw new Error('not a list');
  return list.map((s) => {
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(String(s));
    if (!m) throw new Error(`"${String(s).slice(0, 40)}" is not "x,y"`);
    return { x: Number(m[1]), y: Number(m[2]) };
  });
}
