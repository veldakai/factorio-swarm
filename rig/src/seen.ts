// What a Memory holds of the things that stand somewhere, as one entry for each thing however often it was seen. A long game remembers
// 360,000 sightings of 20,000 things, and something is seen or marked stale after every step: so the index follows the memory look by
// look. Only a fact that came, changed or went is gone through, never all of them again.
import type { Memory } from './memory.ts';
import type { Box, Pos } from './senses.ts';

export type Sighting = {
  name: string; type?: string; position: Pos; direction?: number; box?: Box; recipe?: string; underground?: 'input' | 'output'; status?: string;
  contents?: { name: string }[]; mining_target?: { name: string };
};
/** All sightings of a thing agree in what the index's `id` is made of; the rest is as the first one had it. */
export type Thing = Omit<Sighting, 'status' | 'contents' | 'mining_target'> & {
  /** The order things were first seen in. */
  n: number;
  /** The newest look that showed it, and the newest that showed it working. */
  tick: number; worked?: number;
  /** A look that is still remembered did not show it working. */
  idle: boolean;
  /** The names of what was seen in it or under it, in any look that is still remembered. */
  holds: Set<string>;
};
export type Screen = { tick: number; value: { rect?: Box; entities?: Sighting[] } };
type Entry = Thing & { id: string; looks: Look[] };
type Look = { value: unknown; tick: number; things: Entry[]; holds?: Map<Entry, string[]>; working?: Set<Entry> };

const ZERO = { tick: 0, wall: 0 };
const CELL = 4;
const cellOf = (x: number, y: number) => Math.floor(x / CELL) * 1_000_000 + Math.floor(y / CELL);
const none: never[] = [];
/** How many sightings warm() goes through before others get their turn (some 20 ms). */
const SLICE = 10_000;

export class SeenIndex {
  private readonly kinds: string[];
  private readonly id: (e: Sighting) => string;
  private readonly wanted: (e: Sighting) => boolean;
  private readonly looks = new Map<string, Map<string, Look>>();
  private readonly byId = new Map<string, Entry>();
  private readonly cells = new Map<number, Entry[]>();
  private version = '';
  private made = 0;
  private newest: Screen[] | undefined;
  /** Counts the times something in the index changed. */
  revision = 0;
  /** Sightings gone through since the start: what this index cost. */
  read = 0;

  /** kinds: the facts that are gone through: 'around' holds many entities, every other kind one. */
  constructor(kinds: string[], id: (e: Sighting) => string, wanted: (e: Sighting) => boolean = () => true) { this.kinds = kinds; this.id = id; this.wanted = wanted; }

  /** Brings the index up to the memory. most: stop after about this many sightings; false: there is more to do. */
  follow(memory: Memory, most = Infinity): boolean {
    const version = this.kinds.map((k) => memory.versionOf(k)).join();
    if (version === this.version) return true;
    const end = this.read + most;
    for (const kind of this.kinds) {
      const old = this.looks.get(kind) ?? new Map<string, Look>(), keys = memory.keys(kind);
      this.looks.set(kind, old);
      let kept = 0;
      for (const key of keys) {
        const f = memory.recall<unknown>(kind, key, ZERO)!, was = old.get(key);
        if (was) kept++;
        if (was && was.value === f.value && was.tick === f.tick) continue; // a value is never changed, only replaced; a mark as stale is none of ours
        if (this.read >= end) return false;
        const next = this.add(f.value, f.tick, kind === 'around');
        if (was) this.drop(was);
        old.set(key, next);
        if (kind === 'around') this.newest = undefined;
      }
      if (kept < old.size - (keys.length - kept)) {
        const there = new Set(keys);
        for (const [key, look] of old) if (!there.has(key)) { old.delete(key); this.drop(look); if (kind === 'around') this.newest = undefined; }
      }
    }
    this.version = version;
    return true;
  }

  private add(value: unknown, tick: number, many: boolean): Look {
    const look: Look = { value, tick, things: [] };
    for (const e of (many ? (value as { entities?: Sighting[] } | null)?.entities ?? [] : [value]) as (Sighting | undefined)[]) {
      this.read++;
      if (!e?.name || !e.position || !this.wanted(e)) continue;
      const id = this.id(e);
      let t = this.byId.get(id);
      if (!t) {
        this.byId.set(id, (t = { id, n: this.made++, name: e.name, type: e.type, position: e.position, direction: e.direction, box: e.box, recipe: e.recipe, underground: e.underground, tick, idle: false, holds: new Set(), looks: [] }));
        const at = cellOf(e.position.x, e.position.y), cell = this.cells.get(at);
        if (cell) cell.push(t); else this.cells.set(at, [t]);
        this.revision++;
      }
      if (t.looks.at(-1) !== look) { t.looks.push(look); look.things.push(t); }
      if (tick > t.tick) { t.tick = tick; this.revision++; }
      if (e.status === 'working') {
        (look.working ??= new Set()).add(t);
        if (t.worked === undefined || tick > t.worked) { t.worked = tick; this.revision++; }
      } else if (!t.idle) { t.idle = true; this.revision++; }
      const holds = [...(e.contents ?? none).map((c) => c.name), ...(e.mining_target ? [e.mining_target.name] : none)];
      if (!holds.length) continue;
      (look.holds ??= new Map()).set(t, [...(look.holds.get(t) ?? none), ...holds]);
      for (const h of holds) t.holds.add(h);
    }
    return look;
  }

  /** A look that was replaced or forgotten: what only it showed is not known any more. */
  private drop(look: Look): void {
    this.revision++;
    for (const t of look.things) {
      t.looks.splice(t.looks.indexOf(look), 1);
      if (!t.looks.length) {
        this.byId.delete(t.id);
        const at = cellOf(t.position.x, t.position.y), cell = this.cells.get(at)!;
        if (cell.length > 1) cell.splice(cell.indexOf(t), 1); else this.cells.delete(at);
        continue;
      }
      if (t.tick === look.tick) t.tick = t.looks.reduce((m, l) => Math.max(m, l.tick), -Infinity);
      t.idle = t.looks.some((l) => !l.working?.has(t));
      if (look.working?.has(t)) { delete t.worked; for (const l of t.looks) if (l.working?.has(t)) t.worked = Math.max(t.worked ?? l.tick, l.tick); }
      if (look.holds?.has(t)) t.holds = new Set(t.looks.flatMap((l) => l.holds?.get(t) ?? none));
    }
  }

  /** The looks around, the newest first. */
  screens(): readonly Screen[] {
    return (this.newest ??= [...this.looks.get('around')?.values() ?? []].map((l): Screen => ({ tick: l.tick, value: (l.value ?? {}) as Screen['value'] })).sort((a, b) => a.tick - b.tick).reverse());
  }

  /** Every thing, once. */
  things(): Iterable<Thing> { return this.byId.values(); }

  /** The things within r tiles (and a few more) whose name is `wanted`, in the order they were first seen. */
  near(p: Pos, r: number, wanted?: RegExp): Thing[] {
    const out: Thing[] = [];
    for (let x = Math.floor((p.x - r) / CELL); x <= Math.floor((p.x + r) / CELL); x++) for (let y = Math.floor((p.y - r) / CELL); y <= Math.floor((p.y + r) / CELL); y++) for (const t of this.cells.get(x * 1_000_000 + y) ?? none) if (!wanted || wanted.test(t.name)) out.push(t);
    return out.sort((a, b) => a.n - b.n);
  }
}

/** One index for each memory and surface of a sort made here; it is brought up to date when it is asked for. */
export class SeenIndexes {
  private readonly of = new WeakMap<Memory, Map<string, SeenIndex>>();
  private readonly make: () => SeenIndex;
  constructor(make: () => SeenIndex) { this.make = make; all.add(this); }
  /** As it stood when it was last asked for. */
  raw(memory: Memory): SeenIndex {
    let on = this.of.get(memory);
    if (!on) this.of.set(memory, (on = new Map()));
    let index = on.get(memory.surface);
    if (!index) on.set(memory.surface, (index = this.make()));
    return index;
  }
  get(memory: Memory): SeenIndex { const index = this.raw(memory); index.follow(memory); return index; }
}
const all = new Set<SeenIndexes>();

/** Goes through a memory that was just loaded, in slices, so that the first question about it does not hold everything up. */
export async function warmSeen(memory: Memory): Promise<void> {
  for (const sort of all) while (!sort.raw(memory).follow(memory, SLICE)) await new Promise((r) => setImmediate(r));
}

/** What stands where, by all looks (screens, hovers, own builds): the same name, place, direction and size is the same thing. */
const standing = new SeenIndexes(() => new SeenIndex(['around', 'at', 'placed'], (e) => {
  const b = e.box;
  return `${e.name}|${e.position.x}|${e.position.y}|${e.direction}|${b ? `${b.left_top.x},${b.left_top.y},${b.right_bottom.x},${b.right_bottom.y}` : ''}`;
}));
export const standingThings = (memory: Memory): SeenIndex => standing.get(memory);
/** The looks around, the newest first: who asks what came after some tick stops at the first older one. */
export const screensOf = (memory: Memory): readonly Screen[] => standing.get(memory).screens();
