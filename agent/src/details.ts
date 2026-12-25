// What the team knows of the things it built or looked at: the way each faced, its recipe, which end of an underground belt.
// Read only from agents' Memory (their own builds and looks), kept beside the board in layout.json (another surface than Nauvis: layout@SURFACE.json), when full, recipes and newer facts stay longest.
// A thing destroyed later is rebuilt from here (losses.ts, rebuild.ts).
import fs from 'node:fs';
import path from 'node:path';
import type { Memory } from '../../rig/src/memory.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { SeenIndex, SeenIndexes } from '../../rig/src/seen.ts';
import { QUICK_RETRY_MS, takeLock } from '../../rig/src/lock.ts';
import { surfaceFile } from '../../rig/src/place.ts';

export type Detail = { name: string; direction?: number; recipe?: string; /** When the recipe was seen: a later look around shows none. */ recipeTick?: number; underground?: 'input' | 'output'; tick: number };
/** About 35 bytes each in the file (see pack): it stays under 100 KB. */
export const MAX_DETAILS = 2500;
/** One process writes the file at most this often; what it learned meanwhile waits in memory. */
export const WRITE_EVERY_MS = 10_000;

// layout.json: {n: names and recipes, e: {"x,y": [name, direction or -1, tick, recipe?, ticks since it was seen (if any), underground 'i'|'o'?]}}, names by index.
type Row = [number, number, number, ...(number | string)[]];
type Packed = { n: string[]; e: Record<string, Row> };

export function pack(entries: Iterable<[string, Detail]>): Packed {
  const n: string[] = [], e: Record<string, Row> = {};
  const id = (s: string) => { const i = n.indexOf(s); return i < 0 ? n.push(s) - 1 : i; };
  for (const [k, d] of entries) {
    const row: Row = [id(d.name), d.direction ?? -1, d.tick];
    if (d.recipe) {
      row.push(id(d.recipe));
      const age = d.tick - (d.recipeTick ?? d.tick);
      if (age) row.push(age);
    }
    if (d.underground) row.push(d.underground[0]!);
    e[k] = row;
  }
  return { n, e };
}

export function unpack(p: Packed): Map<string, Detail> {
  // a wreck kept by an older version is dropped here
  return new Map(Object.entries(p.e).filter(([, [name]]) => !WRECK.test(p.n[name]!)).map(([k, [name, direction, tick, ...more]]) => {
    const d: Detail = { name: p.n[name]!, tick };
    if (direction >= 0) d.direction = direction;
    if (typeof more[0] === 'number') { d.recipe = p.n[more[0]]!; d.recipeTick = tick - (typeof more[1] === 'number' ? more[1] : 0); }
    const end = more.find((m) => m === 'i' || m === 'o');
    if (end) d.underground = end === 'i' ? 'input' : 'output';
    return [k, d];
  }));
}

/** What is left of a destroyed thing: never a building, and it says nothing of the thing that stood there. */
export const WRECK = /remnants$|corpse$/;
export const wreck = (e: { name?: string; type?: string }): boolean => e.type === 'corpse' || e.type === 'character-corpse' || WRECK.test(e.name ?? '');

const BUILT = /belt|pipe-to-ground|splitter|inserter|assembling-machine|furnace|drill|boiler|engine|pump|refinery|chemical-plant|chest|lab$/;
/** Which goes first when the store is full: what says nothing a rebuild needs, then plain belts, then the rest; a recipe goes last. */
function worth(d: Detail): number {
  if (d.recipe) return 3;
  if (!d.underground && (d.direction === undefined || /assembling-machine|furnace|chest|lab$/.test(d.name))) return 0;
  return /transport-belt$/.test(d.name) ? 1 : 2;
}
const key = (p: Pos) => `${p.x},${p.y}`;
const built = new SeenIndexes(() => new SeenIndex(['around', 'at', 'built', 'recipe'],
  (e) => `${e.name}|${e.position.x}|${e.position.y}|${e.direction}|${e.recipe}|${e.underground}`, (e) => BUILT.test(e.name) && !wreck(e)));
const facts = new WeakMap<SeenIndex, { revision: number; list: (Detail & Pos)[] }>();

/** What this agent's memory says of the things in it, oldest first. What many looks say alike is there once, with the newest tick. */
export function factsOf(memory: Memory): (Detail & Pos)[] {
  const index = built.get(memory), old = facts.get(index);
  if (old?.revision === index.revision) return old.list;
  const list = Array.from(index.things(), (t): Detail & Pos => ({ name: t.name, x: t.position.x, y: t.position.y, tick: t.tick,
    ...(typeof t.direction === 'number' ? { direction: t.direction } : {}), ...(t.recipe ? { recipe: t.recipe } : {}), ...(t.underground ? { underground: t.underground } : {}) })).sort((a, b) => a.tick - b.tick);
  facts.set(index, { revision: index.revision, list });
  return list;
}

const alike = (a: Detail, b: Detail | undefined): boolean => !!b && a.tick === b.tick && a.name === b.name && a.direction === b.direction && a.recipe === b.recipe && a.recipeTick === b.recipeTick && a.underground === b.underground;

/** A newer fact of the same thing keeps what it does not say itself (a look around shows no recipe); another thing there replaces it. */
export function merge(store: Map<string, Detail>, facts: (Detail & Pos)[]): boolean {
  let changed = false;
  for (const { x, y, ...seen } of facts) {
    const f: Detail = seen.recipe ? { recipeTick: seen.tick, ...seen } : seen;
    const k = key({ x, y }), old = store.get(k);
    const next: Detail = !old ? f : old.name === f.name ? (f.tick >= old.tick ? { ...old, ...f } : { ...f, ...old }) : f.tick >= old.tick ? f : old;
    if (old && old.name === f.name && old.recipe && f.recipe) { // the recipe goes by its own age, not the thing's
      const newer = (f.recipeTick ?? 0) >= (old.recipeTick ?? 0) ? f : old;
      next.recipe = newer.recipe!; next.recipeTick = newer.recipeTick!;
    }
    if (alike(next, old)) continue;
    store.set(k, next);
    changed = true;
  }
  return changed;
}

export class Details {
  private readonly dir: string;
  private readonly name: string;
  private readonly max: number;
  private readonly now: () => number;
  private pending: (Detail & Pos)[] = [];
  private written = { at: -Infinity, tick: 0 };
  constructor(dir: string, max: number = MAX_DETAILS, now: () => number = Date.now, surface?: string) { this.dir = dir; this.max = max; this.now = now; this.name = surfaceFile('layout.json', surface); }

  private read(): Map<string, Detail> {
    try { return unpack(JSON.parse(fs.readFileSync(path.join(this.dir, this.name), 'utf8')) as Packed); } catch { return new Map(); }
  }

  /**
   * Writes an agent's facts into the team's store, at most every WRITE_EVERY_MS; call it again (with none) to write what waits.
   * A fact of a later tick than `tick` is another game's and goes, which is not waited for.
   */
  async add(facts: (Detail & Pos)[], tick: number): Promise<void> {
    this.pending = this.pending.concat(facts);
    if (tick >= this.written.tick && (!this.pending.length || this.now() - this.written.at < WRITE_EVERY_MS)) return;
    const release = await takeLock(path.join(this.dir, 'layout.lock'), { timeoutMs: 5000, what: `layout ${this.dir}`, retryMs: QUICK_RETRY_MS });
    try {
      const store = this.read();
      let changed = merge(store, this.pending);
      for (const [k, d] of store) if (d.tick > tick) { store.delete(k); changed = true; }
      this.written.tick = tick;
      this.pending = [];
      if (!changed) return;
      this.written.at = this.now();
      const kept = [...store].sort((a, b) => worth(a[1]) - worth(b[1]) || a[1].tick - b[1].tick).slice(-this.max);
      const file = path.join(this.dir, this.name), tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(pack(kept)));
      fs.renameSync(tmp, file);
    } finally { release(); }
  }

  /** Every thing the store knows, by its place "x,y". */
  all(): Map<string, Detail> { return this.read(); }

  /** The machines the team saw with this recipe set. */
  making(recipe: string): (Pos & { name: string })[] {
    const store = this.read();
    merge(store, this.pending);
    return [...store].flatMap(([k, d]) => { const [x, y] = k.split(',').map(Number); return d.recipe === recipe ? [{ name: d.name, x: x!, y: y! }] : []; });
  }

  /** What is known of the thing of this name at this place. */
  lookup(): (name: string, p: Pos) => Detail | undefined {
    let store: Map<string, Detail> | undefined; // read when the first loss asks: mostly there is none
    return (name, p) => {
      if (!store) merge((store = this.read()), this.pending);
      const d = store.get(key(p));
      return d?.name === name ? d : undefined;
    };
  }
}
