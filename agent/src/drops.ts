// The open step "your drop lies in pods": what an orbital_drop without a landing pad brought down and nobody took yet, one record per
// planet. It is kept in Memory (so the resume file carries it over a restart) as kind 'drops' of that planet's surface, and stands at
// the start of every task until take_from on a cargo-pod-container took the items, or the agent closes it.
import type { Memory } from '../../rig/src/memory.ts';
import type { Pos } from '../../rig/src/senses.ts';

const KIND = 'drops', POD = 'cargo-pod-container';
export type Drop = { at: Pos | null; items: Record<string, number> };
type Fact = { value: Drop; wall: number };

/** The open records of every planet. Memory recalls only the surface the player is on, so they are read from a snapshot. */
function all(memory: Memory): Map<string, Fact> {
  const out = new Map<string, Fact>();
  for (const [name, keys] of Object.entries(memory.snapshot((kind) => kind !== KIND))) {
    const planet = /^@(\S+) drops$/.exec(name)?.[1] ?? (name === KIND ? 'nauvis' : undefined);
    const f = planet ? keys[planet] as unknown as Fact | undefined : undefined;
    if (planet && f && Object.keys(f.value.items).length) out.set(planet, f);
  }
  return out;
}

const put = (memory: Memory, planet: string, value: Drop, wall: number): void => {
  memory.restore({ [`@${planet} ${KIND}`]: { [planet]: { value, tick: 0, wall, invalid: false } } });
};

/** A drop went down to pods near at: added to what still lies on that planet. */
export function recordDrop(memory: Memory, planet: string, at: Pos | null, sent: Record<string, number>, wall: number = Date.now()): void {
  const items = { ...all(memory).get(planet)?.value.items };
  for (const [item, n] of Object.entries(sent)) if (n > 0) items[item] = (items[item] ?? 0) + n;
  put(memory, planet, { at, items }, wall);
}

/** take_from took this out of an entity on the planet the player is on: what came out of a pod is off the list. */
export function podTaken(memory: Memory | undefined, entity: string, taken: unknown, wall: number = Date.now()): void {
  if (!memory || entity !== POD || !taken || typeof taken !== 'object') return;
  const planet = memory.surface, f = all(memory).get(planet);
  if (!f) return;
  const items = { ...f.value.items };
  for (const [item, n] of Object.entries(taken as Record<string, number>)) {
    if (items[item] === undefined) continue;
    items[item] -= n;
    if (items[item] <= 0) delete items[item];
  }
  put(memory, planet, { ...f.value, items }, f.wall);
}

/** Closed by hand. False when nothing was open there. */
export function closeDrop(memory: Memory, planet: string): boolean {
  if (!all(memory).has(planet)) return false;
  put(memory, planet, { at: null, items: {} }, Date.now());
  return true;
}

const SHOWN = 6;
const listed = (items: Record<string, number>): string => {
  const all = Object.entries(items);
  return all.slice(0, SHOWN).map(([i, n]) => `${n} ${i}`).join(', ') + (all.length > SHOWN ? ` and ${all.length - SHOWN} more kinds` : '');
};

/** One line per planet for the start of a task. */
export function dropLines(memory: Memory, now: number = Date.now()): string[] {
  return [...all(memory)].map(([planet, { value: v, wall }]) =>
    `Open step of yours: your drop landed in pods near ${v.at ? `${Math.round(v.at.x)}, ${Math.round(v.at.y)}` : 'the spawn point'} on ${planet} (${Math.max(0, Math.round((now - wall) / 60_000))} min ago): ` +
    `${listed(v.items)}. Walk there and take_from ${POD}; do not ask for these again. If they are gone: orbital_drop with close "${planet}: why".`);
}
