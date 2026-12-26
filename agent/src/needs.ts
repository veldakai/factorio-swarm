// What an open order waits for. A task of an order that ends as blocked names it (finish_task waits_for, else it is read from the reason);
// it is kept on the board with the order, and the next task of the order is told to get exactly that first (driver.ts, orderTurn).
// NAMED_ENOUGH tasks that named it, or others in turn with it, with nothing got on: the lead and the team get one message, the agent works
// another part, and every TRY_AGAIN_MS one task is told to get it again.
// Pure rules: the board (board.ts, orderTaskEnded) keeps the need and sends the message.
import { loadGameData } from '../../rig/src/gamedata.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { CHEST_TICKS, namedItems, type Chest } from './chests.ts';
import type { FinishClaim } from './loop.ts';
import { causesOf, LACKS, missingIn, RAW, sameReason, sameThing } from './order-pace.ts';
import { ago } from './seen-lying.ts';

/** So many tasks of an order that named a need nobody was told of, and nothing got on: the lead and the team are told, once. */
export const NAMED_ENOUGH = 3;
/** So long after they were told one task is to get it again, and then once in every such time (ms). Kept on the board, so over a restart too. */
export const TRY_AGAIN_MS = 30 * 60_000;
/** From here on a chest is reached by car (tiles), as walk_to says. */
export const DRIVE_TILES = 250;
/** So many chests at most are named to make a count together, and so many other needs of an order are kept. */
const TOGETHER = 3, MAX_OTHERS = 4;
/** Two places to be cleared this near each other, in tiles, are one. */
export const SAME_PLACE_TILES = 40;
const TEXT_CHARS = 160, WHY_CHARS = 200;

/** item: also a machine. other: a text nothing could be read from. */
type Wanted = { kind: 'item' | 'technology' | 'place' | 'other'; /** Its name in the game, "X, Y", or the text. */ what: string; count?: number };
export type Need = Wanted & {
  /** The reason of the task that named it last. */
  why: string;
  /** When it was named first and last (ms, board clock), and in how many tasks since something got on (once told: in how many at all). */
  since: number; at: number; times: number;
  /** Of the item: how many the bag held when this count of it was named (less when some were used since), and the most the bag and the team's chests held. */
  had?: number; stock?: number;
  /** When the lead and the team were told. */
  told?: number;
  /** When the last task began that was to get it all the same after that. */
  tried?: number;
  /** What the order's tasks named in turn with it, the latest first. */
  others?: Need[];
};
/** What a task that ended makes of the need its order had: the one it has now, and what the team is told. */
export type NeedRule = (old: Need | undefined, now: number) => { need?: Need; tell?: string };

const cut = (text: string, n: number): string => (text.length > n ? text.slice(0, n) + '...' : text);
const plain = (text: string): string => ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
const spaced = (item: string): string => item.replace(/-/g, ' ');
/** The technologies' names in the game; none when there is no game data. */
const techNames = (): string[] => { try { return Object.keys(loadGameData().techs); } catch { return []; } };
let piped: Set<string> | undefined;
/** What comes by pipe: no bag and no chest holds it. */
function isFluid(what: string): boolean {
  if (!piped) try { piped = new Set(['water', 'steam', 'crude-oil', ...Object.values(loadGameData().recipes).flatMap((r) => [...r.ingredients, ...r.results].filter((p) => p.fluid).map((p) => p.name))]); } catch { return /^(?:water|steam|.*-(?:oil|gas))$/.test(what); }
  return piped.has(what);
}
const inNoChest = (n: Wanted): boolean => n.kind === 'item' && (n.what === 'power' || isFluid(n.what));
const PLACE = /(-?\d+(?:\.\d+)?)\s*,\s*(?:y\s*)?(-?\d+(?:\.\d+)?)/;

/** What waits_for names: a technology, a place, or the first item with the number beside it. Undefined when it is empty. */
export function readWaitsFor(text: string): Wanted | undefined {
  const said = text.replace(/\s+/g, ' ').trim();
  if (!said || /^(?:none|nothing|no|-|n\/a)\.?$/i.test(said)) return undefined;
  const tech = /^(?:the )?(?:technology|research)(?: of)?\b[ :]*(.+)$/i.exec(said) ?? /^(.+?)(?<! for) (?:technology|research(?:ed)?)(?: to \w+)?\.?$/i.exec(said);
  if (tech) {
    const t = plain(tech[1]!), name = techNames().filter((x) => t.includes(` ${spaced(x)} `)).sort((a, b) => b.length - a.length)[0];
    if (name && !new RegExp(` \\d+ (?:more )?${spaced(name)} `).test(t)) return { kind: 'technology', what: name };
    if (!/ \d+ [a-z]/.test(t)) return { kind: 'other', what: cut(said, TEXT_CHARS) }; // "research 50 automation-science-pack" waits for packs
  }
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
export const needWords = (n: Wanted): string => (n.kind === 'item' ? `${n.count && !inNoChest(n) ? `${n.count} ` : ''}${n.what}` : n.kind === 'technology' ? `the technology ${n.what}` : n.kind === 'place' ? `the place at ${n.what} to be cleared` : JSON.stringify(n.what));

/** What the agent knows: items in its bag, what the team's chests hold, the technologies it saw researched, and the time (ms, board clock). */
export type Known = { bag: ReadonlyMap<string, number>; chests: Chest[]; researched: string[]; now: number; /** It holds the combat role, whose playbook is on nests. */ fights?: boolean; /** The other planet whose line makes an item, and how many a minute (planets.ts madeOn). */ madeOn?: (item: string) => { surface: string; n: number } | undefined };

/** How many of the item are still to come into the bag. */
const short = (n: Need, bag: Known['bag']): number => (n.had ?? 0) + (n.count ?? 1) - (bag.get(n.what) ?? 0);
/** As many as were asked for came into the bag since it was named: what it held then was not enough. Or the technology is researched. Of a place or a text nobody can tell. */
export const isMet = (n: Need, k: Pick<Known, 'bag' | 'researched'>): boolean => (n.kind === 'technology' ? k.researched.includes(n.what) : n.kind === 'item' && short(n, k.bag) <= 0);

/**
 * The rule for a task that ended with this claim, blocked or goes_on: the need it names. It is counted up while the order gets on with none it
 * named: none met (met: the last one was, at the start of the task), no more of this one in the bag and the chests, no fewer lacking. NAMED_ENOUGH
 * tasks, whichever need each of them named, bring one message. told stays until the need is met or gone. A claim that names nothing ends the
 * need, unless it is blocked or the task was told to leave the need alone. order: its text, for the message. line: what the task was told of
 * the need (needLine), and begun: when it began.
 */
export function needRule(claim: FinishClaim, order: string, k: Known, met = false, line = '', begun = k.now): NeedRule {
  return (last, now) => {
    const old = last && last.told !== undefined && line.startsWith(FIRST) ? { ...last, tried: begun } : last;
    const blocked = claim.status === 'blocked', wants = blocked ? needIn(claim, old) : readWaitsFor(claim.waits_for ?? '');
    if (!wants && old && !met && (blocked || line.startsWith(ASIDE))) return { need: old };
    const all = old ? [old, ...old.others ?? []].map(({ others: _, ...n }): Need => n) : [], open = all.filter((n, i) => !(i === 0 && (met || !wants)) && !isMet(n, k));
    if (!wants) { const [next, ...rest] = open.filter((n) => n.told !== undefined); return next ? { need: { ...next, ...(rest.length ? { others: rest } : {}) } } : {}; } // what the team knows of is still lacking
    const why = claim.reason.replace(/\s+/g, ' ').trim().slice(0, WHY_CHARS), had = k.bag.get(wants.what) ?? 0;
    const stock = had + k.chests.reduce((s, c) => s + (c.feeds ? 0 : c.items[wants.what] ?? 0), 0);
    const same = open.find((n) => sameNeed(n, wants)), more = !!same && (stock > (same.stock ?? Infinity) || (wants.count ?? Infinity) < (same.count ?? 0));
    const gotOn = more || open.length < all.length, others = open.filter((n) => n !== same && (n.told !== undefined || !gotOn)).slice(0, MAX_OTHERS);
    const need: Need = {
      ...wants, why, since: same?.since ?? now, at: now, times: same && (!more || same.told !== undefined) ? same.times + 1 : 1,
      ...(wants.kind === 'item' ? { had: same?.count === wants.count ? Math.min(same?.had ?? had, had) : had, stock: Math.max(same?.stock ?? 0, stock) } : {}),
      ...(same?.told === undefined ? {} : { told: same.told }), ...(same?.tried === undefined ? {} : { tried: same.tried }), ...(others.length ? { others } : {}),
    };
    const untold = [need, ...others].filter((n) => n.told === undefined), times = untold.reduce((sum, n) => sum + n.times, 0);
    if (need.told !== undefined || times < NAMED_ENOUGH) return { need };
    for (const n of untold) n.told = now;
    const what = untold.length > 1 ? `${untold.map((n) => cut(needWords(n), 50)).join(' and ')} in turn: ${times} tasks named them` : `${needWords(need)}: ${times} tasks named it`;
    return { need, tell: `Order ${JSON.stringify(cut(order.replace(/^NOW(?: +[\w-]+)? *: */, '').split('\n')[0]!, 100))} waits for ${what} and nothing changed. Last report: ${JSON.stringify(cut(why, 120))}. Lead: shall somebody make it, or does the order change? Whoever has it or can make it, say so. I go on with another part of the order.` };
  };
}

/** The chests with it, supply chests left out: each of the nearest that holds all that is lacking (alone), else the fullest few that make it together, else a part. */
function whereItIs(n: Need, k: Known, from: Pos | undefined, tick: number): { kind: 'alone' | 'together' | 'part'; text: string } | undefined {
  if (n.kind !== 'item') return undefined;
  const lacks = Math.max(1, Math.min(n.count ?? 1, short(n, k.bag))), at = from ?? { x: 0, y: 0 };
  const all = k.chests.filter((c) => !c.feeds && tick - c.tick <= CHEST_TICKS && (c.items[n.what] ?? 0) > 0).map((c) => ({ c, holds: c.items[n.what]!, far: Math.hypot(c.x - at.x, c.y - at.y) })).sort((a, b) => a.far - b.far);
  if (!all.length) return undefined;
  const text = (list: typeof all): string => list.map(({ c, holds, far }) => `${holds} ${n.what} in the ${c.name} at ${c.x}, ${c.y} (seen ${ago((tick - c.tick) * 1000 / 60)}${from && far >= DRIVE_TILES ? `; ${Math.round(far)} tiles away, go by drive_to` : ''})`).join('; ');
  const alone = all.filter((x) => x.holds >= lacks).slice(0, TOGETHER);
  if (alone.length) return { kind: 'alone', text: text(alone) };
  const few: typeof all = [];
  let sum = 0;
  for (const x of [...all].sort((a, b) => b.holds - a.holds).slice(0, TOGETHER)) if (sum < lacks) { few.push(x); sum += x.holds; }
  return { kind: sum >= lacks ? 'together' : 'part', text: text(few) };
}

const NESTS = /\b(?:nests?|biters?|spitters?|spawners?|worms?|demolishers?|enem(?:y|ies))\b/i;
/** Nests are for the combat role (docs/team.md): only its holder has the playbook. */
const nestText = (fights?: boolean): string => (fights ? 'Nests there: clear them as playbook combat says, the dry run first.'
  : 'Nests and biters there are for the agent with the combat role: ask it with board_request (the lead gives the role when nobody has it), and do not go near them yourself.');

/** A line that begins so gives the task its first goal; one that begins with ASIDE tells it to leave the need alone. */
export const FIRST = ' FIRST get', ASIDE = ' It waits for';
/** What the next task of the order is told of it; after the notes. */
export function needLine(n: Need, k: Known, from: Pos | undefined, tick: number, lastNote?: string): string {
  if (isMet(n, k)) return ` What it waited for is there now: ${n.kind === 'item' ? `${k.bag.get(n.what)} ${n.what} in your bag` : needWords(n)}. Go on with the order itself.`;
  const chests = whereItIs(n, k, from, tick), all = chests && chests.kind !== 'part';
  if (n.told !== undefined && k.now - (n.tried ?? (all ? -Infinity : n.told)) < TRY_AGAIN_MS) return `${ASIDE} ${needWords(n)}: ${n.times} task${n.times === 1 ? '' : 's'} named that, and the lead and the team know. Do not try for it again now: work another part of the order that does not need it. If nothing else of it can be done, call finish_task with status blocked and the same waits_for.`;
  const made = n.kind === 'item' ? k.madeOn?.(n.what) : undefined, part = chests && !all ? `A part of it is there: ${chests.text}. For the rest ` : '';
  const how = n.kind === 'technology' ? 'Put it first in the research queue and see that the labs get its packs.'
    : n.kind === 'place' ? `${nestText(k.fights)} Trees, rocks and what else stands there take away yourself, once no enemy is near.`
    : n.kind === 'other' ? (NESTS.test(n.what) ? nestText(k.fights) : 'Do what ends that.')
    : n.what === 'power' ? 'No chest holds that. Do what ends the lack of it: fuel or water for the generators, a pole missing in the line, or more generators.'
    : isFluid(n.what) ? 'It comes by pipe, not from a chest. Do what ends the lack of it: the pump or machine it comes from, the power of that, or a pipe missing between.'
    : all ? `Fetch it${chests.kind === 'together' ? ' from these together' : ''}: ${chests.text}.`
    : made ? `${part || 'No chest known here holds it. '}${part ? 'ask' : 'Ask'} with board_request to have it sent from ${made.surface}, where ${made.n} a minute are made.`
    : `${part ? `${part}make it` : 'No chest known holds it: ask with board_request whether a teammate has it, else make it'}, or build what makes it when it will be needed again.`;
  const why = n.why && lastNote?.slice(0, WHY_CHARS) !== n.why ? ` (why, data: ${JSON.stringify(n.why)})` : '';
  return `${FIRST} what it waits for: ${needWords(n)}${why}. ${how} Do not try before that what needs it. When you have it, or it is not lacking any more, go on with the order.`;
}
