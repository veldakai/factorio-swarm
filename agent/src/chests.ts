// What lies in the team's chests, for an agent about to ask or wait for an item: every agent puts the chests it saw inside on the
// board (newest look wins, an emptied chest stays as empty), and the answer names the nearest ones that hold enough.
import type { Memory } from '../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../rig/src/senses.ts';
import type { Board } from './board.ts';
import { ago } from './seen-lying.ts';

export type Chest = { name: string; x: number; y: number; items: Record<string, number>; tick: number };
/** A look older than this many game ticks (30 minutes) says nothing about the chest now. */
export const CHEST_TICKS = 30 * 3600;
const MAX_CHESTS = 200;
/** Asked for without a number, a chest holds enough with this many. */
const SOME = 5;
const SHOWN = 3;

export function ownChests(memory: Memory): Chest[] {
  return memory.keys('at').flatMap((k) => {
    const f = memory.recall<Hovered>('at', k, { tick: 0, wall: 0 });
    const h = f?.value;
    if (!f || f.invalid || !h?.position || !/chest$/.test(h.name)) return [];
    const items: Record<string, number> = {};
    for (const c of h.contents ?? []) items[c.name] = (items[c.name] ?? 0) + c.count;
    return [{ name: h.name, x: h.position.x, y: h.position.y, items, tick: f.tick }];
  });
}

/** The newest look at each chest wins; a look ahead of the game's clock is another game's. */
export function mergeChests(list: Chest[], seen: Chest[], tick: number): Chest[] {
  const by = new Map<string, Chest>();
  for (const c of [...list, ...seen]) {
    const key = `${c.name}@${c.x},${c.y}`, old = by.get(key);
    if (c.tick <= tick && (!old || c.tick > old.tick)) by.set(key, c);
  }
  return [...by.values()].sort((a, b) => a.tick - b.tick).slice(-MAX_CHESTS);
}

/** Puts this agent's chests on the board and returns the team's. */
export const teamChests = (board: Board, agent: string, memory: Memory, tick: number): Promise<Chest[]> =>
  board.chests(agent, (list) => mergeChests(list, ownChests(memory), tick));

/** The nearest chests holding enough of an item the text names (the number before the name, else a few). "" when none is known. */
export function chestsWith(list: Chest[], text: string, from: Pos, tick: number, atLeast?: number): string {
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  const found = list.flatMap((c) => Object.entries(c.items).flatMap(([item, n]) => {
    const words = item.replace(/-/g, ' ');
    const named = t.match(new RegExp(` (?:(\\d+) (?:more )?)?${words}s? `));
    if (!named || tick - c.tick > CHEST_TICKS || n < (atLeast ?? Number(named[1] ?? SOME))) return [];
    return [{ far: Math.hypot(c.x - from.x, c.y - from.y), line: `${n} ${item} in the ${c.name} at ${c.x}, ${c.y} (seen ${ago((tick - c.tick) * 1000 / 60)})` }];
  }));
  return found.sort((a, b) => a.far - b.far).slice(0, SHOWN).map((f) => f.line).join('; ');
}
