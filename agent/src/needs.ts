// What an open order waits for. A task of an order that ends as blocked names it (finish_task waits_for, else it is read from the reason);
// it is kept on the board with the order, and the next task of the order is told to get exactly that first (driver.ts, orderTurn).
// Named NAMED_ENOUGH times with nothing changed it goes to the lead and the team in one message, and the agent works another part.
// Pure rules: the board (board.ts, orderTaskEnded) keeps the need and sends the message.
import { chestsWith, namedItems, type Chest } from './chests.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { FinishClaim } from './loop.ts';
import { causesOf, LACKS, missingIn, RAW, sameReason, sameThing } from './order-pace.ts';

/** So many blocked tasks with the same need and no change: the lead and the team are told, once. */
export const NAMED_ENOUGH = 3;
/** Two places to be cleared this near each other, in tiles, are one. */
export const SAME_PLACE_TILES = 40;
const TEXT_CHARS = 160, WHY_CHARS = 200;

/** item: also a machine. other: a text nothing could be read from. */
type Wanted = { kind: 'item' | 'technology' | 'place' | 'other'; /** Its name in the game, "X, Y", or the text. */ what: string; count?: number };
export type Need = Wanted & {
  /** The reason of the task that named it last. */
  why: string;
  /** When it was named first and last (ms, board clock), and in how many blocked tasks in a row with no change. */
  since: number; at: number; times: number;
  /** Of the item, when it was named last: how many the bag held, and how many the bag and the team's chests. */
  had?: number; stock?: number;
  /** When the lead and the team were told. */
  told?: number;
};
/** What a task that ended makes of the need its order had: the one it has now, and what the team is told. */
export type NeedRule = (old: Need | undefined, now: number) => { need?: Need; tell?: string };

const cut = (text: string, n: number): string => (text.length > n ? text.slice(0, n) + '...' : text);
const plain = (text: string): string => ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
const kebab = (text: string): string => plain(text).trim().replace(/ /g, '-');
const spaced = (item: string): string => item.replace(/-/g, ' ');
const PLACE = /(-?\d+(?:\.\d+)?)\s*,\s*(?:y\s*)?(-?\d+(?:\.\d+)?)/;

/** What waits_for names: a technology, a place, or the first item with the number beside it. Undefined when it is empty. */
export function readWaitsFor(text: string): Wanted | undefined {
  const said = text.replace(/\s+/g, ' ').trim();
  if (!said || /^(?:none|nothing|no|-|n\/a)\.?$/i.test(said)) return undefined;
  const tech = /^(?:the )?(?:technology|research)(?: of)?\b[ :]*(.+)$/i.exec(said) ?? /^(.+?) (?:technology|research(?:ed)?)$/i.exec(said);
  if (tech) return { kind: 'technology', what: kebab(tech[1]!) };
  const place = PLACE.exec(said);
  if (place && /^(?:the )?(?:clear|place|area|nests?)\b/i.test(said)) return { kind: 'place', what: `${place[1]}, ${place[2]}` };
  for (const part of said.replace(PLACE, ' ').split(/[,;]| and /)) {
    const t = plain(part), item = [...namedItems(part, RAW).keys()].sort((a, b) => t.indexOf(` ${spaced(a)}`) - t.indexOf(` ${spaced(b)}`))[0];
    if (!item) continue;
    const n = new RegExp(` (?:(\\d+) (?:more )?)?${spaced(item)}s?(?: x?(\\d+))? `).exec(t), count = Number(n?.[1] ?? n?.[2] ?? 0);
    return { kind: 'item', what: item, ...(count ? { count } : {}) };
  }
  return place ? { kind: 'place', what: `${place[1]}, ${place[2]}` } : { kind: 'other', what: cut(said, TEXT_CHARS) };
}

/** What a blocked task waits for: its waits_for, else what its reason says is lacking; of several items the one named before. */
export function needIn(claim: FinishClaim, before?: Wanted): Wanted | undefined {
  const named = readWaitsFor(claim.waits_for ?? '');
  if (named) return named;
  if (!LACKS.test(missingIn(claim.reason))) return undefined; // "line 1 partly done", "the gate is shut": nothing is named as lacking
  const lacks = causesOf(claim.reason, new Set()), item = lacks.items.find((i) => i === before?.what) ?? lacks.items[0];
  if (item) { const count = namedItems(missingIn(claim.reason), RAW).get(item); return { kind: 'item', what: item, ...(count ? { count } : {}) }; }
  return lacks.words.length ? { kind: 'other', what: cut(missingIn(claim.reason).replace(/\s+/g, ' ').trim(), TEXT_CHARS) } : undefined;
}

export function sameNeed(a: Wanted, b: Wanted): boolean {
  if (a.kind === 'other' || b.kind === 'other') return a.kind === b.kind ? sameReason(a.what, b.what) : a.kind !== 'place' && b.kind !== 'place' && sameThing(spaced(a.what), spaced(b.what));
  if (a.kind !== b.kind) return false;
  if (a.kind !== 'place') return a.what === b.what;
  const [ax, ay] = a.what.split(',').map(Number), [bx, by] = b.what.split(',').map(Number);
  return Math.hypot(ax! - bx!, ay! - by!) <= SAME_PLACE_TILES;
}

/** The need in words: "400 stone-brick", "the technology foundry". */
export const needWords = (n: Wanted): string => (n.kind === 'item' ? `${n.count ? `${n.count} ` : ''}${n.what}` : n.kind === 'technology' ? `the technology ${n.what}` : n.kind === 'place' ? `the place at ${n.what} to be cleared` : JSON.stringify(n.what));

/** What the agent knows: items in its bag, what the team's chests hold, the technologies it saw researched. */
export type Known = { bag: ReadonlyMap<string, number>; chests: Chest[]; researched: string[] };

/** The bag holds what was lacking, or the technology is researched. With no number: more than when it was named. Of a place or a text nobody can tell. */
export function isMet(n: Need, k: Pick<Known, 'bag' | 'researched'>): boolean {
  if (n.kind === 'technology') return k.researched.includes(n.what);
  return n.kind === 'item' && (k.bag.get(n.what) ?? 0) >= (n.count ?? (n.had ?? 0) + 1);
}
/** The same, and it was not so when it was named: news that ends a wait. */
export const cameSince = (n: Need, k: Pick<Known, 'bag' | 'researched'>): boolean => isMet(n, k) && (n.kind !== 'item' || (k.bag.get(n.what) ?? 0) > (n.had ?? 0));

/**
 * The rule for a task that ended with this claim. blocked: the need it names, counted up when it is the one the order had and nothing
 * changed: neither met at the start of the task (met), nor more of it in the bag and the chests, nor fewer lacking. goes_on and done: nothing
 * holds the order up but what waits_for names, and that is no block. order: its text, for the message.
 */
export function needRule(claim: FinishClaim, order: string, k: Known, met = false): NeedRule {
  return (old, now) => {
    const blocked = claim.status === 'blocked', wants = blocked ? needIn(claim, old) : readWaitsFor(claim.waits_for ?? '');
    if (!wants) return blocked && old && !met ? { need: old } : {}; // a reason that names nothing changes nothing
    const why = claim.reason.replace(/\s+/g, ' ').trim().slice(0, WHY_CHARS), had = k.bag.get(wants.what) ?? 0;
    const stock = had + k.chests.reduce((s, c) => s + (c.feeds ? 0 : c.items[wants.what] ?? 0), 0);
    const now_: Need = { ...wants, why, since: now, at: now, times: blocked ? 1 : 0, ...(wants.kind === 'item' ? { had, stock } : {}) };
    if (!blocked || !old || met || !sameNeed(old, wants) || stock > (old.stock ?? Infinity) || (wants.count ?? Infinity) < (old.count ?? 0)) return { need: now_ };
    const need: Need = { ...now_, since: old.since, times: old.times + 1, ...(old.told === undefined ? {} : { told: old.told }) };
    if (need.times < NAMED_ENOUGH || need.told !== undefined) return { need };
    need.told = now;
    return { need, tell: `Order ${JSON.stringify(cut(order.replace(/^NOW(?: +[\w-]+)? *: */, '').split('\n')[0]!, 100))} waits for ${needWords(need)}: ${need.times} tasks named it and nothing changed. Last report: ${JSON.stringify(cut(why, 120))}. Lead: shall somebody make it, or does the order change? Whoever has it or can make it, say so. I go on with another part of the order.` };
  };
}

/** A line that begins so gives the task its first goal. */
export const FIRST = ' FIRST get';
/** What the next task of the order is told of it; after the notes. */
export function needLine(n: Need, k: Known, from: Pos | undefined, tick: number, lastNote?: string): string {
  if (isMet(n, k)) return ` What it waited for is there now: ${n.kind === 'item' ? `${k.bag.get(n.what)} ${n.what} in your bag` : needWords(n)}. Go on with the order itself.`;
  const at = from ?? { x: 0, y: 0 }, chests = n.kind === 'item' ? chestsWith(k.chests, spaced(n.what), at, tick, n.count ?? 1) : '';
  if (n.told !== undefined && !chests) return ` It waits for ${needWords(n)}: ${n.times} tasks named that and nothing changed, and the lead and the team know. Do not try for it again now: work another part of the order that does not need it. If nothing else of it can be done, call finish_task with status blocked and the same waits_for.`;
  const part = n.kind === 'item' && !chests ? chestsWith(k.chests, spaced(n.what), at, tick, 1) : '';
  const how = n.kind === 'technology' ? 'Put it first in the research queue and see that the labs get its packs.'
    : n.kind === 'place' ? 'Clear it, or do what makes clearing it possible.'
    : n.kind === 'other' ? 'Do what ends that.'
    : chests ? `Fetch it: ${chests}.`
    : `${part ? `A part of it is there: ${part}. For the rest make it` : 'No chest known holds it: ask with board_request whether a teammate has it, else make it'}, or build what makes it when it will be needed again.`;
  const why = n.why && lastNote?.slice(0, WHY_CHARS) !== n.why ? ` (why, data: ${JSON.stringify(n.why)})` : '';
  return `${FIRST} what it waits for: ${needWords(n)}${why}. ${how} Do not try before that what needs it. When you have it, or it is not lacking any more, go on with the order.`;
}
