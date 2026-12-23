// What the crafting queue on the HUD says about time, in words: how long the queue is, what stands in front of a craft, when a queued
// item is ready. Pure: entries as self() reads them (ready_in: seconds until that entry is done).
import { loadGameData } from './gamedata.ts';

export type QueueEntry = { recipe: string; count: number; ready_in?: number; prerequisite?: boolean };

/** The entries somebody asked for: an intermediate is used up by the craft after it and never reaches the bag. */
export const wanted = (q: QueueEntry[]): QueueEntry[] => q.filter((e) => !e.prerequisite);

/** Other work in front of a craft above this, or own work above that, is said in plain words (seconds). */
export const AHEAD_NOTE_S = 60;
export const OWN_NOTE_S = 120;

const pretty = (s: string) => s.replace(/-/g, ' ');
/** Items one craft of a recipe puts in the bag (copper cable: 2): the queue counts crafts, people count items. 1 when unknown. */
function perCraft(recipe: string): number {
  try { return loadGameData().recipes[recipe]?.results.find((p) => p.name === recipe)?.amount ?? 1; } catch { return 1; }
}
/** Seconds until the whole queue is done. */
export const queueSeconds = (q: QueueEntry[]): number => q.at(-1)?.ready_in ?? 0;

/** Seconds until the last queued craft of a recipe is done; undefined when the queue does not hold it. */
export function readyIn(q: QueueEntry[], recipe: string): number | undefined {
  const e = wanted(q).findLast((x) => x.recipe === recipe);
  return e ? Math.ceil(e.ready_in ?? 0) : undefined;
}

/** "rocket silo stands in the crafting queue (1), ready in about 40 s ..."; undefined when the queue does not hold it. */
export function queuedNote(q: QueueEntry[], recipe: string): string | undefined {
  const n = wanted(q).filter((e) => e.recipe === recipe).reduce((a, e) => a + e.count, 0) * perCraft(recipe);
  return n ? `${n} ${pretty(recipe)} already in the crafting queue, ready in about ${readyIn(q, recipe)} s: wait for it, its ingredients are there, not lost` : undefined;
}

/** The entries still in front after `elapsed` seconds, by name, the longest work first. */
function inFront(q: QueueEntry[], elapsed: number): string {
  const by = new Map<string, { count: number; s: number }>();
  let prev = 0;
  for (const e of q) {
    if (e.prerequisite) continue; // its time counts for the craft it is made for
    const done = e.ready_in ?? 0, s = done - Math.max(prev, elapsed);
    prev = done;
    if (s <= 0) continue;
    const x = by.get(e.recipe) ?? { count: 0, s: 0 };
    by.set(e.recipe, { count: x.count + e.count, s: x.s + s });
  }
  const all = [...by].sort((a, b) => b[1].s - a[1].s);
  return all.slice(0, 4).map(([r, x]) => `${x.count * perCraft(r)} ${pretty(r)}`).join(', ') + (all.length > 4 ? ' and more' : '');
}

/**
 * After a craft was queued: `before` is the queue at the first click, `after` the queue with the craft in it, `elapsed` the seconds
 * between the two looks. The work added is this craft with its intermediates.
 */
export function queuedReport(recipe: string, before: QueueEntry[], after: QueueEntry[], elapsed: number): { ready_in_seconds: number; note?: string } {
  const ahead = Math.max(0, queueSeconds(before) - elapsed), total = queueSeconds(after), own = total - ahead;
  const notes: string[] = [];
  if (ahead > AHEAD_NOTE_S) notes.push(`about ${Math.ceil(ahead)} s of other work stands in front in the crafting queue (${inFront(before, elapsed)}): ${pretty(recipe)} is ready in about ${Math.ceil(total)} s. Ingredients in the queue are not lost; do not craft it again (cancel_craft takes an entry out)`);
  if (own > OWN_NOTE_S) notes.push(`this craft keeps your hands crafting for about ${Math.ceil(own)} s and anything queued after it waits; an assembling machine does it beside other work`);
  return { ready_in_seconds: Math.ceil(total), ...(notes.length ? { note: notes.join('. ') } : {}) };
}
