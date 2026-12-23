// Drawn ghosts that cannot be built for a lasting reason (no ore, water, a cliff): after the second failure the team leaves them
// for an hour. Kept beside the board (unbuildable.json), so every agent reads the same, also after a restart.
import fs from 'node:fs';
import path from 'node:path';
import { takeLock } from '../../rig/src/lock.ts';
import type { Memory } from '../../rig/src/memory.ts';

export const LASTING_MS = 60 * 60_000;
export const LASTING_TRIES = 2;
/** An entry stamped this far after the tick asked about is another game's (an older save); less is a call that overlapped. */
export const OTHER_GAME_TICKS = (LASTING_MS / 1000) * 60;
/** The reasons of build_plan that waiting or fetching parts does not change. */
export const LASTING = /^(no ore under it|water in the way|cliff[\w-]* (at .* )?in the way)/;

type Pos = { x: number; y: number };
export const ghostKey = (name: string, p: Pos): string => `${name}@${p.x},${p.y}`;
export type Failure = { name: string; at: Pos; reason: string };
type Entry = { fails: number; since: number; tick: number; reason: string; until?: number };

export type Unbuildable = {
  /** Why this ghost is left, while it is. */
  left(key: string, tick: number): string | undefined;
  /** Counts the lasting ones among these failures; returns those the team leaves from now on. */
  failed(list: Failure[], tick: number): Promise<Failure[]>;
  /** Forgets those in this part of the map whose ghost is gone: drawn there again, it is a new one. */
  gone(here: (p: Pos) => boolean, standing: Set<string>): Promise<void>;
};

export function unbuildable(dir: string, now: () => number = Date.now): Unbuildable {
  const file = path.join(dir, 'unbuildable.json');
  const read = (): Record<string, Entry> => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Entry>; } catch { return {}; } };
  const change = async <T>(f: (all: Record<string, Entry>) => T): Promise<T> => {
    fs.mkdirSync(dir, { recursive: true });
    const release = await takeLock(path.join(dir, 'unbuildable.lock'), { timeoutMs: 5000, what: `unbuildable ghosts ${dir}` });
    try {
      const all = read(), out = f(all);
      fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(all));
      fs.renameSync(`${file}.${process.pid}.tmp`, file);
      return out;
    } finally { release(); }
  };
  const otherGame = (e: Entry, tick: number) => e.tick - tick > OTHER_GAME_TICKS;
  return {
    async gone(here, standing) {
      const lost = (all: Record<string, Entry>) => Object.keys(all).filter((k) => {
        const [x, y] = k.slice(k.lastIndexOf('@') + 1).split(',').map(Number);
        return !standing.has(k) && here({ x: x!, y: y! });
      });
      if (lost(read()).length) await change((all) => { for (const k of lost(all)) delete all[k]; });
    },
    left(key, tick) {
      const e = read()[key];
      return e?.until !== undefined && now() < e.until && !otherGame(e, tick) ? e.reason : undefined;
    },
    async failed(list, tick) {
      const lasting = list.filter((f) => LASTING.test(f.reason));
      if (!lasting.length) return [];
      return change((all) => {
        const given: Failure[] = [];
        for (const f of lasting) {
          const key = ghostKey(f.name, f.at);
          let e = all[key];
          if (e?.until !== undefined && now() < e.until && !otherGame(e, tick)) continue; // left already
          if (!e || otherGame(e, tick) || now() - e.since >= LASTING_MS) e = { fails: 0, since: now(), tick, reason: f.reason };
          e = all[key] = { ...e, fails: e.fails + 1, tick: otherGame(e, tick) ? tick : Math.max(e.tick, tick), reason: f.reason };
          if (e.fails >= LASTING_TRIES) { e.until = now() + LASTING_MS; given.push(f); }
        }
        return given;
      });
    },
  };
}

/** The team's book for the agent that owns this memory; without a team there is none and nothing is left out. */
const books = new WeakMap<Memory, Unbuildable>();
export const useUnbuildable = (memory: Memory, book: Unbuildable): void => void books.set(memory, book);
export const bookOf = (memory: Memory): Unbuildable | undefined => books.get(memory);
