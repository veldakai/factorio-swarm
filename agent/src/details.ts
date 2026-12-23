// What the team knows of the things it built or looked at: the way each faced, its recipe, which end of an underground belt.
// Read only from agents' Memory (their own builds and looks), kept beside the board in layout.json, newest first when full.
// A thing destroyed later is rebuilt from here (losses.ts, rebuild.ts).
import fs from 'node:fs';
import path from 'node:path';
import type { Memory } from '../../rig/src/memory.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { takeLock } from '../../rig/src/lock.ts';

export type Detail = { name: string; direction?: number; recipe?: string; underground?: 'input' | 'output'; tick: number };
/** About 80 bytes each: the file stays under 300 KB. */
export const MAX_DETAILS = 3000;

const BUILT = /belt|splitter|inserter|assembling-machine|furnace|drill|boiler|engine|pump|refinery|chemical-plant|chest|lab$/;
const key = (p: Pos) => `${p.x},${p.y}`;
type Seen = { name?: string; position?: Pos; direction?: number; recipe?: string; underground?: 'input' | 'output' };

/** Every entity fact in this agent's memory, oldest first. */
export function factsOf(memory: Memory): (Detail & Pos)[] {
  const out: (Detail & Pos)[] = [];
  const zero = { tick: 0, wall: 0 };
  for (const kind of ['around', 'at', 'built']) for (const k of memory.keys(kind)) {
    const f = memory.recall<Seen & { entities?: Seen[] }>(kind, k, zero)!;
    for (const e of kind === 'around' ? f.value?.entities ?? [] : [f.value]) {
      if (!e?.name || !e.position || !BUILT.test(e.name)) continue;
      out.push({ name: e.name, x: e.position.x, y: e.position.y, tick: f.tick,
        ...(typeof e.direction === 'number' ? { direction: e.direction } : {}), ...(e.recipe ? { recipe: e.recipe } : {}), ...(e.underground ? { underground: e.underground } : {}) });
    }
  }
  return out.sort((a, b) => a.tick - b.tick);
}

/** A newer fact of the same thing keeps what it does not say itself (a look around shows no recipe); another thing there replaces it. */
export function merge(store: Map<string, Detail>, facts: (Detail & Pos)[]): boolean {
  let changed = false;
  for (const { x, y, ...f } of facts) {
    const k = key({ x, y }), old = store.get(k);
    const next: Detail = !old ? f : old.name === f.name ? (f.tick >= old.tick ? { ...old, ...f } : { ...f, ...old }) : f.tick >= old.tick ? f : old;
    if (JSON.stringify(next) === JSON.stringify(old)) continue;
    store.set(k, next);
    changed = true;
  }
  return changed;
}

export class Details {
  private readonly dir: string;
  private readonly max: number;
  constructor(dir: string, max: number = MAX_DETAILS) { this.dir = dir; this.max = max; }

  private read(): Map<string, Detail> {
    try { return new Map(Object.entries(JSON.parse(fs.readFileSync(path.join(this.dir, 'layout.json'), 'utf8')) as Record<string, Detail>)); } catch { return new Map(); }
  }

  /** Writes an agent's facts into the team's store. A fact of a later tick than `tick` is another game's and goes. */
  async add(facts: (Detail & Pos)[], tick: number): Promise<void> {
    const release = await takeLock(path.join(this.dir, 'layout.lock'), { timeoutMs: 5000, what: `layout ${this.dir}` });
    try {
      const store = this.read();
      let changed = merge(store, facts);
      for (const [k, d] of store) if (d.tick > tick) { store.delete(k); changed = true; }
      if (!changed) return;
      const kept = [...store].sort((a, b) => a[1].tick - b[1].tick).slice(-this.max);
      const file = path.join(this.dir, 'layout.json'), tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(kept)));
      fs.renameSync(tmp, file);
    } finally { release(); }
  }

  /** What is known of the thing of this name at this place. */
  lookup(): (name: string, p: Pos) => Detail | undefined {
    const store = this.read();
    return (name, p) => { const d = store.get(key(p)); return d?.name === name ? d : undefined; };
  }
}
