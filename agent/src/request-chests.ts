// Before an agent asks its team for an item: the chests known on its own surface that hold it, with place and count. Beyond chestsWith
// (chests.ts) it counts several chests together, a chest that feeds a machine with the quarter that may be taken from it (measured
// 2026-12-24: 500 coal asked for beside an own chest of 2400 that fed a plant), and, when nothing newer will do, looks up to three hours old.
// The quarter is one for the whole team in ten minutes: what an answer told is noted on the chest's board entry (noteOffers), so a restart keeps it.
import { spare } from '../../rig/src/routines/arm.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { CHEST_TICKS, namedItems, type Chest } from './chests.ts';
import { ago } from './seen-lying.ts';
import { GAVE_TICKS, MAGAZINES } from './stocks.ts';

/** An older look is told only when no newer one is enough, up to this age in game ticks (3 hours). */
export const OLD_TICKS = 3 * 3600 * 60;
/** Asked for without a number, this many are enough. */
const SOME = 5;
/** Chests named for one item. */
const SHOWN = 3;

/** What a request asks for: the items with a number before them, when there is none those named. */
export function askedFor(text: string, names: string[]): Record<string, number> {
  const named = [...namedItems(text, names)], counted = named.filter(([, n]) => n);
  return Object.fromEntries((counted.length ? counted : named).map(([i, n]) => [i, n ?? SOME]));
}

/** What an answer told an agent to take from a feeding chest. */
export type Offer = { chest: Chest; item: string; n: number; /** It stands in the text of enough, else in that of some. */ enough: boolean };
const gaveOf = (c: Chest, item: string, tick: number) => { const g = c.gave?.[item]; return g && tick - g.tick < GAVE_TICKS ? g : undefined; };

/** What of the item may be taken: a feeding chest gives a quarter in GAVE_TICKS, magazines beside a turret stay. */
function free(c: Chest, item: string, tick: number): number {
  if (c.feeds && MAGAZINES.includes(item)) return 0;
  const all = spare(c.items[item] ?? 0, c.feeds), g = c.feeds ? gaveOf(c, item, tick) : undefined;
  return g ? Math.max(0, Math.min(all, spare(g.of, true) - g.n)) : all; // told and not taken yet, or taken: the same quarter
}

/** The board's list with what was told noted on the chests. */
export function noteOffers(list: Chest[], offers: Offer[], tick: number): Chest[] {
  const same = (a: Chest, b: Chest) => a.name === b.name && a.x === b.x && a.y === b.y, out = [...list];
  for (const { chest, item, n } of offers) {
    let i = out.findIndex((c) => same(c, chest));
    if (i < 0) i = out.push(chest) - 1; // an old look the board had not
    const g = gaveOf(out[i]!, item, tick);
    out[i] = { ...out[i]!, gave: { ...out[i]!.gave, [item]: g ? { ...g, n: g.n + n } : { n, of: chest.items[item] ?? 0, tick } } };
  }
  return out;
}

/** enough: chests that together hold all that is asked of an item, for each such item. some: those that hold a part of it. "" when none. offers: what the lines let an agent take from feeding chests. */
export function requestAnswer(list: Chest[], text: string, from: Pos, tick: number): { enough: string; some: string; offers: Offer[] } {
  const named = [...namedItems(text, list.flatMap((c) => Object.keys(c.items)))], counted = named.filter(([, n]) => n);
  const enough: string[] = [], some: string[] = [], offers: Offer[] = [];
  for (const [item, n] of counted.length ? counted : named) {
    const need = n ?? SOME, far = (c: Chest) => Math.hypot(c.x - from.x, c.y - from.y);
    const pick = (ticks: number): { chests: Chest[]; sum: number } => {
      const all = list.filter((c) => c.tick > 0 && tick - c.tick <= ticks && free(c, item, tick) > 0).sort((a, b) => far(a) - far(b));
      const alone = all.filter((c) => free(c, item, tick) >= need).sort((a, b) => Number(!!a.feeds) - Number(!!b.feeds) || far(a) - far(b));
      const chests = alone.length ? alone.slice(0, SHOWN) : [...all].sort((a, b) => free(b, item, tick) - free(a, item, tick)).slice(0, SHOWN);
      return { chests, sum: chests.reduce((s, c) => s + free(c, item, tick), 0) };
    };
    const now = pick(CHEST_TICKS), found = now.sum >= need ? now : pick(OLD_TICKS);
    if (!found.chests.length) continue;
    let left = n ?? Infinity; // of what is asked for, not covered by the chests named before
    const line = found.chests.flatMap((c) => {
      const has = free(c, item, tick), k = Math.min(has, has >= need ? n ?? Infinity : left);
      left = Math.max(0, left - k);
      if (c.feeds && !k) return []; // the others are enough
      if (c.feeds) offers.push({ chest: c, item, n: k, enough: found.sum >= need });
      return `${c.items[item]} ${item} in the ${c.name} at ${c.x}, ${c.y} (seen ${ago((tick - c.tick) * 1000 / 60)}${c.feeds ? `; it feeds a machine: take at most ${k}` : ''})`;
    }).join('; ');
    (found.sum >= need ? enough : some).push(line);
  }
  return { enough: enough.join('; '), some: some.join('; '), offers };
}
