// Where what an agent's kit lacks can be had: the chests the team looked into, the belts this agent looked at, the machines the team saw
// making it. What a hand can craft is told by its ingredients too, as far as the bag lacks them. Remembered looks only, no new one.
import type { Memory } from '../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../rig/src/senses.ts';
import { chestsHolding } from './chest-hint.ts';
import type { Chest } from './chests.ts';
import { ago } from './seen-lying.ts';

type Recipe = { categories?: string[]; ingredients: { name: string; amount: number; fluid?: boolean }[]; results: { name: string; amount: number }[] };
export type KitPlaces = {
  lacking: Record<string, number>; bag: { name: string; count: number }[]; recipes: Record<string, Recipe>;
  chests: Chest[]; /** The bodies of dead players with some of it (chest-hint.ts bodyPlaces). */ bodies?: string; memory: Memory; from: Pos; tick: number;
  /** The machines the team saw with this recipe. */ making?: (recipe: string) => (Pos & { name: string })[];
};
const SHOWN = 2;
const BELT = /(^|-)(transport-belt|underground-belt|splitter)$/;

/** What crafting the lacking things by hand still takes, one step down, less what the bag has. */
export function ingredientsFor(lacking: Record<string, number>, bag: { name: string; count: number }[], recipes: Record<string, Recipe>): Record<string, number> {
  const need: Record<string, number> = {};
  for (const [item, n] of Object.entries(lacking)) {
    const r = recipes[item];
    if (!r?.categories?.includes('crafting') || r.ingredients.some((i) => i.fluid)) continue;
    const times = Math.ceil(n / (r.results.find((x) => x.name === item)?.amount ?? 1));
    for (const i of r.ingredients) need[i.name] = (need[i.name] ?? 0) + times * i.amount;
  }
  return Object.fromEntries(Object.entries(need).map(([i, n]) => [i, n - bag.reduce((s, b) => s + (b.name === i ? b.count : 0), 0)] as [string, number]).filter(([, n]) => n > 0));
}

/** The belts this agent saw the item on, the nearest first. */
export function beltsWith(memory: Memory, item: string, from: Pos, tick: number): string[] {
  return memory.keys('at').flatMap((k) => {
    const f = memory.recall<Hovered>('at', k, { tick, wall: 0 }), h = f?.value, n = h?.contents?.find((c) => c.name === item)?.count;
    return f && h?.position && n && BELT.test(h.name) ? [{ far: Math.hypot(h.position.x - from.x, h.position.y - from.y), line: `the belt at ${h.position.x}, ${h.position.y} (${item} on it ${ago((f.ageTicks * 1000) / 60)}: clear_belt over a few tiles there takes it off)` }] : [];
  }).sort((a, b) => a.far - b.far).slice(0, SHOWN).map((b) => b.line);
}

/** One text for a prompt; "" when nothing is known and nothing can be crafted. */
export function kitPlaces(o: KitPlaces): string {
  const out: string[] = [], held = chestsHolding(o.chests, o.lacking, o.from, o.tick);
  if (held) out.push(`Chests that held some: ${held}.`);
  if (o.bodies) out.push(`Bodies of dead players that hold some (take_from character-corpse): ${o.bodies}.`);
  const parts = ingredientsFor(o.lacking, o.bag, o.recipes), none: string[] = [];
  const made = Object.keys(o.lacking).filter((i) => o.recipes[i]?.categories?.includes('crafting'));
  if (made.length && !Object.keys(parts).length) out.push(`Your bag holds all that crafting ${made.join(' and ')} takes.`);
  if (Object.keys(parts).length) out.push(`To craft ${made.join(' and ')} by hand the bag still lacks ${Object.entries(parts).map(([i, n]) => `${n} ${i}`).join(', ')}.`);
  for (const [item, n] of Object.entries(parts)) {
    const near = (o.making?.(item) ?? []).sort((a, b) => Math.hypot(a.x - o.from.x, a.y - o.from.y) - Math.hypot(b.x - o.from.x, b.y - o.from.y)).slice(0, SHOWN).map((m) => `the ${m.name} at ${m.x}, ${m.y} that makes it (take_from)`);
    const at = [chestsHolding(o.chests, { [item]: n }, o.from, o.tick), ...near, ...beltsWith(o.memory, item, o.from, o.tick)].filter(Boolean);
    if (at.length) out.push(`${item}: ${at.join('; ')}.`); else none.push(item);
  }
  if (none.length) out.push(`No place is known for ${none.join(', ')}.`);
  return out.join(' ');
}
