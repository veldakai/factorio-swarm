// Drawn ghosts that cannot be built for a lasting reason (no ore, water, a cliff): after the second failure the team leaves them
// for an hour. Kept beside the board (unbuildable.json), so every agent reads the same, also after a restart. A resting ghost gets
// one try more, for the whole team at most every AGAIN_MS, when an order names its place or it was drawn again.
import fs from 'node:fs';
import path from 'node:path';
import { takeLock } from '../../rig/src/lock.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { surfaceFile } from '../../rig/src/place.ts';

export const LASTING_MS = 60 * 60_000;
export const LASTING_TRIES = 2;
export const AGAIN_MS = 10 * 60_000;
/** An order names a ghost when its text gives a place this near, in tiles. */
export const NAMED_TILES = 5;
/** An entry stamped this far after the tick asked about is another game's (an older save); less is a call that overlapped. */
export const OTHER_GAME_TICKS = (LASTING_MS / 1000) * 60;
/** The reasons of build_plan that waiting or fetching parts does not change. */
export const LASTING = /^(no ore under it|water in the way|cliff[\w-]* (at .* )?in the way)/;

type Pos = { x: number; y: number };
export const ghostKey = (name: string, p: Pos): string => `${name}@${p.x},${p.y}`;
export type Failure = { name: string; at: Pos; reason: string };
type Entry = { fails: number; since: number; tick: number; reason: string; until?: number; /** Seen gone while it rested. */ gone?: boolean; /** The last try more. */ again?: number; /** Taken off the map on purpose (remove_ghosts) at this tick: a note about it, no reason to leave one drawn anew. */ removed?: true };

export type Unbuildable = {
  /** Why this ghost is left, while it is. */
  left(key: string, tick: number): string | undefined;
  /** Counts the lasting ones among these failures; returns those the team leaves from now on. */
  failed(list: Failure[], tick: number): Promise<Failure[]>;
  /** True for a resting ghost that may be tried once more: named by an order or drawn again, and no try more for AGAIN_MS. */
  due(key: string, tick: number, named: boolean): boolean;
  /** Takes that try for each of these that is still due; returns the keys this caller may try. */
  retry(list: { key: string; named: boolean }[], tick: number): Promise<Set<string>>;
  /** For the ghosts in this part of the map that are gone: forgets them, or, while they rest, notes that they went. */
  gone(here: (p: Pos) => boolean, standing: Set<string>): Promise<void>;
  /** Notes that these were taken off the map on purpose. */
  remove(keys: string[], tick: number): Promise<void>;
  /** This ghost was taken off the map after the tick somebody saw it. */
  removedSince(key: string, tick: number): boolean;
};

export function unbuildable(dir: string, now: () => number = Date.now, surface?: string): Unbuildable {
  const file = path.join(dir, surfaceFile('unbuildable.json', surface));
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
  const resting = (e: Entry | undefined, tick: number): e is Entry => e?.until !== undefined && !e.removed && now() < e.until && !otherGame(e, tick);
  const isDue = (e: Entry | undefined, tick: number, named: boolean) => resting(e, tick) && (named || !!e.gone) && now() - (e.again ?? -Infinity) >= AGAIN_MS;
  return {
    remove: (keys, tick) => change((all) => {
      for (const [k, e] of Object.entries(all)) if (e.removed && now() >= e.until!) delete all[k];
      for (const k of keys) all[k] = { fails: 0, since: now(), tick, reason: 'taken off the map', until: now() + LASTING_MS, gone: true, removed: true };
    }),
    removedSince(key, tick) { const e = read()[key]; return !!e?.removed && now() < e.until! && e.tick >= tick && !otherGame(e, tick); },
    due: (key, tick, named) => isDue(read()[key], tick, named),
    async retry(list, tick) {
      return change((all) => new Set(list.filter(({ key, named }) => {
        const e = all[key];
        if (!isDue(e, tick, named)) return false;
        all[key] = { ...e!, again: now(), gone: false };
        return true;
      }).map((g) => g.key)));
    },
    async gone(here, standing) {
      const lost = (all: Record<string, Entry>) => Object.keys(all).filter((k) => {
        const [x, y] = k.slice(k.lastIndexOf('@') + 1).split(',').map(Number);
        return !all[k]!.gone && !standing.has(k) && here({ x: x!, y: y! });
      });
      if (lost(read()).length) await change((all) => { for (const k of lost(all)) { const e = all[k]!; if (e.until !== undefined && now() < e.until) e.gone = true; else delete all[k]; } });
    },
    left(key, tick) {
      const e = read()[key];
      return resting(e, tick) ? e.reason : undefined;
    },
    async failed(list, tick) {
      const lasting = list.filter((f) => LASTING.test(f.reason));
      if (!lasting.length) return [];
      return change((all) => {
        const given: Failure[] = [];
        for (const f of lasting) {
          const key = ghostKey(f.name, f.at);
          let e = all[key]?.removed ? undefined : all[key];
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

/** A place a text names: a point, or with x2 and y2 an area. */
export type Place = Pos & { x2?: number; y2?: number };
const N = String.raw`(-?\d+(?:\.\d+)?)`, TO = String.raw`(?:\s*(?:\.\.|to)\s*` + N + ')?';
/** "x=1 y=2", "x 1..5, y 2..6". */
const LABELLED = new RegExp(String.raw`\bx\s*[=:]?\s*` + N + TO + String.raw`\s*[,;]?\s*(?:and\s+)?y\s*[=:]?\s*` + N + TO, 'gi');
/** "x, y"; not when a thing to be counted follows, as in "5, 10 belts". */
const PAIR = new RegExp(N + String.raw`\s*,\s*` + N + String.raw`(?!\d|\.\d)(?!\s+(?:(?:transport|underground|electric|burner|stone|steel|iron|copper|more)[\s-]+)*(?:belts|inserters|splitters|poles|pipes|furnaces|drills|chests|assemblers|machines|turrets|walls|labs|boilers|engines|pumps|rails|plates|gears|circuits|packs)\b)`, 'g');
export const namedIn = (text: string): Place[] => [
  ...[...text.matchAll(LABELLED)].map((m): Place => (m[2] || m[4] ? { x: Number(m[1]), y: Number(m[3]), x2: Number(m[2] ?? m[1]), y2: Number(m[4] ?? m[3]) } : { x: Number(m[1]), y: Number(m[3]) })),
  ...[...text.matchAll(PAIR)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) })),
];
/** How far a spot is from a named place, in tiles; 0 inside a named area. */
export const tilesTo = (p: Place, at: Pos): number => {
  const off = (v: number, a: number, b = a) => Math.max(Math.min(a, b) - v, 0, v - Math.max(a, b));
  return Math.hypot(off(at.x, p.x, p.x2), off(at.y, p.y, p.y2));
};

/** Of the open orders only the one the agent's running task is for: told by the driver through Board.orderRunning. */
export function currentOrder<T extends { id: string; text: string }>(open: () => Promise<T[]>) {
  let id: string | undefined;
  return { running: (now?: string): void => { id = now; }, orders: async (): Promise<T[]> => (await open()).filter((o) => o.id === id) };
}

/** The team's book for the agent that owns this memory; without a team there is none and nothing is left out. */
const books = new WeakMap<Memory, Unbuildable>();
const orderTexts = new WeakMap<Memory, () => Promise<{ text: string }[]>>();
/** orders: the order of the lead or a player the agent's current task is for. */
export const useUnbuildable = (memory: Memory, book: Unbuildable, orders?: () => Promise<{ text: string }[]>): void => {
  books.set(memory, book);
  if (orders) orderTexts.set(memory, orders);
};
export const orderPlaces = async (memory: Memory): Promise<Place[]> => (await orderTexts.get(memory)?.().catch(() => []) ?? []).flatMap((o) => namedIn(o.text));
export const bookOf = (memory: Memory): Unbuildable | undefined => books.get(memory);
