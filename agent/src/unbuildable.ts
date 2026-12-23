// Drawn ghosts that cannot be built for a lasting reason (no ore, water, a cliff): after the second failure the team leaves them
// for an hour. Kept beside the board (unbuildable.json), so every agent reads the same, also after a restart.
import fs from 'node:fs';
import path from 'node:path';
import { takeLock } from '../../rig/src/lock.ts';
import type { Memory } from '../../rig/src/memory.ts';

export const LASTING_MS = 60 * 60_000;
export const LASTING_TRIES = 2;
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
};

export function unbuildable(dir: string, now: () => number = Date.now): Unbuildable {
  const file = path.join(dir, 'unbuildable.json');
  const read = (): Record<string, Entry> => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Entry>; } catch { return {}; } };
  return {
    left(key, tick) {
      const e = read()[key];
      return e?.until !== undefined && now() < e.until && e.tick <= tick ? e.reason : undefined; // a later tick: another game's
    },
    async failed(list, tick) {
      const lasting = list.filter((f) => LASTING.test(f.reason));
      if (!lasting.length) return [];
      fs.mkdirSync(dir, { recursive: true });
      const release = await takeLock(path.join(dir, 'unbuildable.lock'), { timeoutMs: 5000, what: `unbuildable ghosts ${dir}` });
      try {
        const all = read(), given: Failure[] = [];
        for (const f of lasting) {
          const key = ghostKey(f.name, f.at);
          let e = all[key];
          if (e?.until !== undefined && now() < e.until && e.tick <= tick) continue; // left already
          if (!e || e.tick > tick || now() - e.since >= LASTING_MS) e = { fails: 0, since: now(), tick, reason: f.reason };
          e = all[key] = { ...e, fails: e.fails + 1, tick, reason: f.reason };
          if (e.fails >= LASTING_TRIES) { e.until = now() + LASTING_MS; given.push(f); }
        }
        fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(all));
        fs.renameSync(`${file}.${process.pid}.tmp`, file);
        return given;
      } finally { release(); }
    },
  };
}

/** The team's book for the agent that owns this memory; without a team there is none and nothing is left out. */
const books = new WeakMap<Memory, Unbuildable>();
export const useUnbuildable = (memory: Memory, book: Unbuildable): void => void books.set(memory, book);
export const bookOf = (memory: Memory): Unbuildable | undefined => books.get(memory);
