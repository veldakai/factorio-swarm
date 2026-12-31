// Memory: a small pure store of looked-at facts. Each fact has a kind, a key, a value and when it was
// seen (game tick and wall time). Each kind has a freshness window in game ticks; recall tells the age
// and whether the fact is stale. No game access here: callers pass the clock.
// Facts belong to the surface the player is on (moveTo): on Vulcanus nothing seen on Nauvis is recalled, and it is there again on the
// way back. What has no place (the bag, the research) goes along.
import { HOME } from './place.ts';

export type Clock = { tick: number; wall: number };
/** invalid: a tool marked it stale (the fact may be untrue); stale is that or older than the window. */
export type Recalled<T> = { value: T; tick: number; wall: number; ageTicks: number; ageMs: number; stale: boolean; invalid: boolean };

/** Ages a goal check may trust beyond the window of a look kind (game ticks). See agent/src/goals.ts. */
export const TRUST = {
  /** An entity seen only in a look around (never hovered, not placed by the agent): it is still there for 10 game minutes. */
  aroundSeen: 36000,
  /** Fuel reckoned from a hover (the burn rate is known) holds at most this long: 15 game minutes. */
  fuelReckoned: 54000,
} as const;

/** Freshness windows in game ticks (60 per second). */
export const WINDOWS: Record<string, number> = {
  // Chosen by how fast the fact changes; a tool that changes a fact makes it stale at once (Memory.invalidate).
  inventory: 1800, // own inventory: changes only when the agent changes it
  around: 600, // the screen: placed things stay put; walkers and enemies are not what a goal asks about
  at: 7200, // a hovered entity: position, drop target and ore are fixed; fuel and status drift over a minute (a coal lasts 27 s in a drill); a final check looks at ten machines within this
  map: 3600, // ore patches inside a map view
  find: 1800, // where the own things of one name stand (the map's search): their status moves
  soil: 1800, // soil and what stands on it: building there makes it stale at once
  richness: 7200, // hovered ore amount
  crafting: 60, // the queue drains quickly
  research: 600, // the HUD glance: progress moves with the labs
  technologies: 1800, // the research screen: changes when research starts or finishes
  fed: Infinity, // a machine a belt feeds (rig/src/fed.ts): a mark, not a sight; it ends when the machine is removed or placed anew
  // The production window, one kind per time frame: a rate averaged over a frame moves by about its own length, so half of it is fresh.
  production_1m: 1800,
  production_10m: 18000,
  production_1h: 108000,
};
const DEFAULT_WINDOW = 600;
/** Kinds without a place, or that name their surface themselves (a death): the same facts everywhere. */
const EVERYWHERE = new Set(['inventory', 'weapons', 'crafting', 'research', 'technologies', 'packs', 'death', 'bodies', 'bag']);

type Fact = { value: unknown; tick: number; wall: number; invalid: boolean };
/** The facts as plain data, for a file: kind, then key. Ticks and wall times are the original ones. */
export type MemorySnapshot = Record<string, Record<string, { value: unknown; tick: number; wall: number; invalid: boolean }>>;

type Facts = Map<string, Map<string, Fact>>;

export class Memory {
  private facts: Facts = new Map();
  /** The surface the facts are of, and the facts of the others. */
  surface = HOME;
  private elsewhere = new Map<string, Facts>();
  private windows: Record<string, number>;
  /** Counts every change (remember, invalidate, forget): a saver writes only when it moved. */
  version = 0;
  private kinds = new Map<string, number>();
  /** Counts the changes of one kind of facts (dropping everything counts for each). */
  versionOf(kind: string): number { return (this.kinds.get(kind) ?? 0) + (this.kinds.get('') ?? 0); }
  private changed(kind = ''): void { this.version++; this.kinds.set(kind, (this.kinds.get(kind) ?? 0) + 1); }

  constructor(windows: Record<string, number> = WINDOWS) {
    this.windows = windows;
  }

  windowOf(kind: string): number {
    return this.windows[kind] ?? DEFAULT_WINDOW;
  }

  /** The player is on this surface now: its facts are the ones recalled and added to. */
  moveTo(surface: string): void {
    if (surface === this.surface) return;
    const next: Facts = this.elsewhere.get(surface) ?? new Map();
    this.elsewhere.delete(surface);
    for (const kind of EVERYWHERE) { const m = this.facts.get(kind); if (m) { next.set(kind, m); this.facts.delete(kind); } }
    this.elsewhere.set(this.surface, this.facts);
    this.facts = next;
    this.surface = surface;
    this.changed();
  }

  remember<T>(kind: string, key: string, value: T, now: Clock): void {
    let m = this.facts.get(kind);
    if (!m) this.facts.set(kind, (m = new Map()));
    m.set(key, { value, tick: now.tick, wall: now.wall, invalid: false });
    this.changed(kind);
  }

  /** The remembered value with its age, or undefined when never seen. Stale = older than the window, or invalidated. */
  recall<T>(kind: string, key: string, now: Clock): Recalled<T> | undefined {
    const f = this.facts.get(kind)?.get(key);
    if (!f) return undefined;
    const ageTicks = Math.max(0, now.tick - f.tick);
    return {
      value: f.value as T, tick: f.tick, wall: f.wall, ageTicks, ageMs: Math.max(0, now.wall - f.wall),
      stale: f.invalid || ageTicks > this.windowOf(kind), invalid: f.invalid,
    };
  }

  /** Marks facts stale (the agent changed something): one key, or every fact of the kind. The old value stays recallable. */
  invalidate(kind: string, key?: string): void {
    const m = this.facts.get(kind);
    if (!m) return;
    this.changed(kind);
    if (key !== undefined) { const f = m.get(key); if (f) f.invalid = true; return; }
    for (const f of m.values()) f.invalid = true;
  }

  /** Drops facts for good: one key, one kind, or everything. */
  forget(kind?: string, key?: string): void {
    this.changed(kind);
    if (kind === undefined) { this.facts.clear(); this.elsewhere.clear(); }
    else if (key === undefined) this.facts.delete(kind);
    else this.facts.get(kind)?.delete(key);
  }

  /** Every fact as plain data; the kind of one from another surface than Nauvis is "@SURFACE KIND". `skip` leaves out bulky ones (kind, key). */
  snapshot(skip?: (kind: string, key: string) => boolean): MemorySnapshot {
    const out: MemorySnapshot = {};
    for (const [surface, facts] of [[this.surface, this.facts] as const, ...this.elsewhere]) for (const [kind, m] of facts) {
      const name = surface === HOME || EVERYWHERE.has(kind) ? kind : `@${surface} ${kind}`;
      for (const [key, f] of m) {
        if (skip?.(kind, key)) continue;
        (out[name] ??= {})[key] = { value: f.value, tick: f.tick, wall: f.wall, invalid: f.invalid };
      }
    }
    return out;
  }

  /** Loads facts from a snapshot with their original ticks (freshness rules apply unchanged). Malformed entries are skipped; returns how many were loaded. */
  restore(snap: unknown): number {
    if (!snap || typeof snap !== 'object' || Array.isArray(snap)) return 0;
    let n = 0;
    for (const [name, keys] of Object.entries(snap as Record<string, unknown>)) {
      if (!keys || typeof keys !== 'object' || Array.isArray(keys)) continue;
      const [, on = HOME, kind = name] = /^@(.+) (\S+)$/.exec(name) ?? [];
      const here = on === this.surface || EVERYWHERE.has(kind);
      const facts: Facts = here ? this.facts : this.elsewhere.get(on) ?? new Map();
      if (!here) this.elsewhere.set(on, facts);
      for (const [key, f] of Object.entries(keys as Record<string, unknown>)) {
        const x = f as { value?: unknown; tick?: unknown; wall?: unknown; invalid?: unknown } | null;
        if (!x || typeof x !== 'object' || !('value' in x) || !Number.isFinite(x.tick) || !Number.isFinite(x.wall)) continue;
        let m = facts.get(kind);
        if (!m) facts.set(kind, (m = new Map()));
        m.set(key, { value: x.value, tick: x.tick as number, wall: x.wall as number, invalid: x.invalid === true });
        n++;
      }
    }
    this.changed();
    return n;
  }

  keys(kind: string): string[] {
    return [...(this.facts.get(kind)?.keys() ?? [])];
  }
}
