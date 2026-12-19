// Memory: a small pure store of looked-at facts. Each fact has a kind, a key, a value and when it was
// seen (game tick and wall time). Each kind has a freshness window in game ticks; recall tells the age
// and whether the fact is stale. No game access here: callers pass the clock.

export type Clock = { tick: number; wall: number };
export type Recalled<T> = { value: T; tick: number; wall: number; ageTicks: number; ageMs: number; stale: boolean };

/** Freshness windows in game ticks (60 per second). */
export const WINDOWS: Record<string, number> = {
  // Chosen by how fast the fact changes; a tool that changes a fact makes it stale at once (Memory.invalidate).
  inventory: 1800, // own inventory: changes only when the agent changes it
  around: 600, // the screen: placed things stay put; walkers and enemies are not what a goal asks about
  at: 1800, // a hovered entity: position, drop target and ore are fixed; fuel and status drift over a minute (a coal lasts 27 s in a drill); a final check looks at ten machines within this
  map: 3600, // ore patches inside a map view
  richness: 7200, // hovered ore amount
  crafting: 60, // the queue drains quickly
  research: 600, // the HUD glance: progress moves with the labs
  technologies: 1800, // the research screen: changes when research starts or finishes
  // The production window, one kind per time frame: a rate averaged over a frame moves by about its own length, so half of it is fresh.
  production_1m: 1800,
  production_10m: 18000,
  production_1h: 108000,
};
const DEFAULT_WINDOW = 600;

type Fact = { value: unknown; tick: number; wall: number; invalid: boolean };

export class Memory {
  private facts = new Map<string, Map<string, Fact>>();
  private windows: Record<string, number>;

  constructor(windows: Record<string, number> = WINDOWS) {
    this.windows = windows;
  }

  windowOf(kind: string): number {
    return this.windows[kind] ?? DEFAULT_WINDOW;
  }

  remember<T>(kind: string, key: string, value: T, now: Clock): void {
    let m = this.facts.get(kind);
    if (!m) this.facts.set(kind, (m = new Map()));
    m.set(key, { value, tick: now.tick, wall: now.wall, invalid: false });
  }

  /** The remembered value with its age, or undefined when never seen. Stale = older than the window, or invalidated. */
  recall<T>(kind: string, key: string, now: Clock): Recalled<T> | undefined {
    const f = this.facts.get(kind)?.get(key);
    if (!f) return undefined;
    const ageTicks = Math.max(0, now.tick - f.tick);
    return {
      value: f.value as T, tick: f.tick, wall: f.wall, ageTicks, ageMs: Math.max(0, now.wall - f.wall),
      stale: f.invalid || ageTicks > this.windowOf(kind),
    };
  }

  /** Marks facts stale (the agent changed something): one key, or every fact of the kind. The old value stays recallable. */
  invalidate(kind: string, key?: string): void {
    const m = this.facts.get(kind);
    if (!m) return;
    if (key !== undefined) { const f = m.get(key); if (f) f.invalid = true; return; }
    for (const f of m.values()) f.invalid = true;
  }

  /** Drops facts for good: one key, one kind, or everything. */
  forget(kind?: string, key?: string): void {
    if (kind === undefined) this.facts.clear();
    else if (key === undefined) this.facts.delete(kind);
    else this.facts.get(kind)?.delete(key);
  }

  keys(kind: string): string[] {
    return [...(this.facts.get(kind)?.keys() ?? [])];
  }
}
