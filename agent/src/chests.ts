// What lies in the team's chests, for an agent about to ask or wait for an item: every agent puts the chests it saw inside on the
// board (newest look wins, an emptied chest stays as empty), and the answer names the nearest ones that hold enough.
import { loadGameData } from '../../rig/src/gamedata.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { SEEN_TICKS } from '../../rig/src/looks.ts';
import type { Hovered, Pos } from '../../rig/src/senses.ts';
import type { Board } from './board.ts';
import { ago } from './seen-lying.ts';
import { MAGAZINES } from './stocks.ts';

/** feeds: it supplies a machine, turret or belt (or holds a turret's magazines), so it is no free stock. */
export type Chest = { name: string; x: number; y: number; items: Record<string, number>; tick: number; feeds?: true; /** What agents were told to take of an item (request-chests.ts), since tick, of the number that lay there then. */ gave?: Record<string, { n: number; of: number; tick: number }> };
/** A look older than this many game ticks (30 minutes) says nothing about the chest now. */
export const CHEST_TICKS = SEEN_TICKS; // one age with what was seen inside labs
const MAX_CHESTS = 200;
/** Asked for without a number, a chest holds enough with this many. */
const SOME = 5;
const SHOWN = 3;

/** A magazine chest this near a gun turret is that turret's supply. */
const TURRET_TILES = 8;
const CHEST_TYPES = /^(container|logistic-container)$/;

/**
 * The chests this agent knows to be a supply: an inserter it looked at takes from them into something that is no chest, or they hold
 * magazines beside a gun turret.
 */
export function supplyChests(memory: Memory, old = false): (name: string, p: Pos, items?: Record<string, number>) => boolean {
  const facts = memory.keys('at').flatMap((k) => {
    const f = memory.recall<Hovered>('at', k, { tick: 0, wall: 0 });
    return f && (old || !f.invalid) && f.value?.position ? [f.value] : [];
  });
  const from = facts.flatMap((h) => (h.ends?.drop.name && !CHEST_TYPES.test(h.ends.drop.type ?? '') ? [h.ends.pickup] : []));
  const turrets = facts.filter((h) => h.name === 'gun-turret');
  return (name, p, items = {}) => from.some((f) => f.name === name && Math.abs(f.position.x - p.x) < 0.5 && Math.abs(f.position.y - p.y) < 0.5)
    || (MAGAZINES.some((m) => items[m]) && turrets.some((t) => Math.hypot(t.position.x - p.x, t.position.y - p.y) <= TURRET_TILES));
}

/** The chests this agent looked into. old: also the looks a tool has marked stale since (it changed something somewhere): what the chest held then. */
export function ownChests(memory: Memory, old = false): Chest[] {
  const feeds = supplyChests(memory, old), out: Chest[] = [];
  const inserters: Hovered[] = [];
  for (const k of memory.keys('at')) {
    const f = memory.recall<Hovered>('at', k, { tick: 0, wall: 0 });
    const h = f?.value;
    if (!f || (f.invalid && !old) || !h?.position) continue;
    if (h.ends) inserters.push(h);
    if (!/chest$/.test(h.name)) continue;
    const items: Record<string, number> = {};
    for (const c of h.contents ?? []) items[c.name] = (items[c.name] ?? 0) + c.count;
    out.push({ name: h.name, x: h.position.x, y: h.position.y, items, tick: f.tick, ...(feeds(h.name, h.position, items) ? { feeds: true as const } : {}) });
  }
  // A supply chest this agent never saw inside is marked all the same (tick 0): a teammate's look at its contents must not offer it.
  for (const { ends } of inserters) {
    const { name, position: p } = ends!.pickup;
    if (name && /chest$/.test(name) && feeds(name, p) && !out.some((c) => c.name === name && c.x === p.x && c.y === p.y)) out.push({ name, x: p.x, y: p.y, items: {}, tick: 0, feeds: true });
  }
  return out;
}

/** The newest look at each chest wins (of two as old the one in seen: a transfer changed its count since) and a supply mark and what it gave stay; a look ahead of the game's clock is another game's. max: the newest so many are kept. */
export function mergeChests(list: Chest[], seen: Chest[], tick: number, max = MAX_CHESTS): Chest[] {
  const by = new Map<string, Chest>();
  for (const c of [...list, ...seen]) {
    const key = `${c.name}@${c.x},${c.y}`, old = by.get(key);
    if (c.tick > tick) continue;
    const newest = !old || c.tick >= old.tick ? c : old;
    const gave = c.gave ?? old?.gave;
    by.set(key, { ...newest, ...(c.feeds || old?.feeds ? { feeds: true as const } : {}), ...(gave ? { gave } : {}) });
  }
  return [...by.values()].sort((a, b) => a.tick - b.tick).slice(-max);
}

/** Puts this agent's chests on the board and returns the team's. */
export const teamChests = (board: Board, agent: string, memory: Memory, tick: number): Promise<Chest[]> =>
  board.chests(agent, (list) => mergeChests(list, ownChests(memory), tick));

/** The same, but the answer is not cut to what the board keeps: who looks for one item filters first. */
export async function allTeamChests(board: Board, agent: string, memory: Memory, tick: number): Promise<Chest[]> {
  let all: Chest[] = [];
  await board.chests(agent, (list) => { all = mergeChests(list, ownChests(memory), tick, Infinity); return all.slice(-MAX_CHESTS); });
  return all;
}

const recipeNames = (): string[] => { try { return Object.keys(loadGameData().recipes); } catch { return []; } };

/**
 * The items a text names, with the number before each. The longest name wins: "stone furnace" names no stone. Known names are the
 * game's recipes and the ones given.
 */
export function namedItems(text: string, names: Iterable<string>): Map<string, number | undefined> {
  let t = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  const out = new Map<string, number | undefined>();
  for (const item of [...new Set([...names, ...recipeNames()])].sort((a, b) => b.length - a.length)) {
    t = t.replace(new RegExp(` (?:(\\d+) (?:more )?)?${item.replace(/-/g, ' ')}s? `, 'g'), (_, n: string | undefined) => {
      out.set(item, out.get(item) ?? (n ? Number(n) : undefined));
      return ' | ';
    });
  }
  return out;
}

/** The nearest chests holding enough of an item the text names (the number before the name, else a few), supply chests left out. "" when none is known. */
export function chestsWith(list: Chest[], text: string, from: Pos, tick: number, atLeast?: number): string {
  const named = namedItems(text, list.flatMap((c) => Object.keys(c.items)));
  const found = list.flatMap((c) => Object.entries(c.items).flatMap(([item, n]) => {
    if (c.feeds || !named.has(item) || tick - c.tick > CHEST_TICKS || n < (atLeast ?? named.get(item) ?? SOME)) return [];
    return [{ far: Math.hypot(c.x - from.x, c.y - from.y), line: `${n} ${item} in the ${c.name} at ${c.x}, ${c.y} (seen ${ago((tick - c.tick) * 1000 / 60)})` }];
  }));
  return found.sort((a, b) => a.far - b.far).slice(0, SHOWN).map((f) => f.line).join('; ');
}
