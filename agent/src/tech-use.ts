// A technology that was researched is put to use (docs/team.md, New technology is used). What it gives to build, wear, slot or throw is
// reviewed by one agent of the team, unlocks of one kind together: where does it help the factory that stands? The decision stays on the
// board. USE becomes the team's one upgrade job, worked in batches until none of the old are left; NOT NOW comes back when its condition holds.
// What is a better one of what is told by the game's own prototypes (GameData.tiers), never by a list of names.
// Here are the rules and the words; board.ts keeps the book under its lock, one for each planet, and gives the jobs out as it does those of carry.ts.
import type { GameData, Tier } from '../../rig/src/gamedata.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Pos } from '../../rig/src/senses.ts';

export type Data = Pick<GameData, 'techs' | 'tiers' | 'recipes' | 'machines' | 'drills'>;
export type Amount = { item: string; count: number };
/** A decision to use something. left: old ones still standing at the last word; failed: batches in a row that moved nothing; rest: not before, unless the chests hold wake. */
export type TechUse = { tech: string; text: string; /** The item it uses. */ item?: string; /** What was reviewed with it. */ with?: string[]; left?: number; failed?: number; why?: string; rest?: number; wake?: Amount };
/** A decision, in the words of the agent that made it, and when it is asked again: from again on, or when until holds. */
export type Said = { text: string; again: number; until?: Amount | { tool: string } };
export type TechBook = {
  /** Researched when the team first looked: what is researched later comes before these. */ first: string[];
  said: Record<string, Said>;
  /** When the last review was posted. */ at: number;
  /** The open review, and the open upgrade job: board tasks. */ review?: { task: string; techs: string[] }; job?: { task: string; tech: string };
  /** Decided and not finished, the oldest first. */ uses: TechUse[];
  /** When an agent was last given an upgrade batch. */ turn?: number;
};
/** What the team remembers of one planet. */
export type Facts = {
  /** How many of each thing stand. */ stands: Map<string, number>;
  /** What lies in chests that feed nothing. */ stock: Map<string, number>;
  /** Machines that make what research waits for, or its parts. */ limits?: Set<string>;
  /** Machines loaded by hand in the last hour. */ carried?: Set<string>;
  /** Whether an agent has a tool for this item. */ tool?: (item: string) => boolean;
  /** Not Nauvis: only what replaces something there, or helps any factory. */ away?: boolean;
};

/** The team gets at most one new review in this long; one for what was researched since it first looked does not wait for it. */
export const REVIEW_EVERY_MS = 4 * 60_000;
/** While nothing is to review an agent counts what stands again at most this often. */
export const COUNT_EVERY_MS = 60_000;
/** Any decision is asked again after this long at the latest. */
export const AGAIN_MS = 24 * 3600_000;
/** One upgrade batch in this long goes before the jobs for what is carried by hand. */
export const UPGRADE_TURN_MS = 3600_000;
/** Machines swapped in one batch. */
export const BATCH = 20;
/** Of a thing that replaces nothing the stock is held against this many. */
const NEW_ONES = 4;
/** An older kind counts as standing in numbers from this many on. */
export const MANY = 5;
/** Batches in a row that moved nothing, though nothing was short: after these the use is given up for AGAIN_MS. Each rests the job for USE_REST_MS. */
export const USE_TRIES = 3;
export const USE_REST_MS = 2 * 3600_000;
const TEXT = 400, LINES = 8;

export const REVIEW = 'Review the new technology ', USE = 'Upgrade job for the factory, ';
export const isTechGoal = (goal: string): boolean => goal.startsWith(REVIEW) || goal.startsWith(USE);
/** The key of its note in the book of build jobs (carry.ts). */
export const techKey = (tech: string): string => `tech>${tech}@`;

/** Whether b is a better one of a, and whether the game swaps them where they stand. */
export function betterThan(b: Tier, a: Tier, tiers: Record<string, Tier>): 'in place' | 'rebuild' | undefined {
  if (a.name === b.name || a.use !== b.use || a.type !== b.type) return undefined;
  if (b.ammo && !a.ammo) return undefined; // it would have to be loaded
  if (a.type === 'inserter' && a.burns && !b.burns) return undefined; // burner inserters start the boilers again after a blackout
  const swaps = !!a.group && a.group === b.group && a.size === b.size;
  for (let n = a.next, i = 0; n && i < 10; n = tiers[n]?.next, i++) if (n === b.name) return swaps ? 'in place' : 'rebuild';
  if (a.rate === undefined || b.rate === undefined || b.rate <= a.rate) return undefined;
  if (!swaps && a.use === 'build' && a.size === b.size && a.type !== 'turret') return undefined; // the same body in a group of its own is made for something else (long-handed-inserter)
  if ((b.wire ?? 0) < (a.wire ?? 0) || !(a.does ?? []).every((d) => b.does?.includes(d))) return undefined;
  return swaps ? 'in place' : 'rebuild';
}
/** What this item is a better one of. */
const olderThan = (item: string, d: Data): string[] => (d.tiers[item] ? Object.values(d.tiers).filter((o) => betterThan(d.tiers[item]!, o, d.tiers)).map((o) => o.name) : []);

/** How many of each thing the team remembers standing: its layout store and what this agent saw itself. The newest sight of a place counts. */
export function standing(memory: Memory, store: Map<string, { name: string; tick: number }>): Map<string, number> {
  const at = new Map<string, { name: string; tick: number }>(), out = new Map<string, number>();
  const add = (k: string, name: string, tick: number) => { const old = at.get(k); if (!old || tick > old.tick) at.set(k, { name, tick }); };
  for (const [k, d] of store) add(k, d.name, d.tick);
  type Seen = { name?: string; position?: Pos };
  for (const kind of ['around', 'at', 'built']) for (const key of memory.keys(kind)) {
    const f = memory.recall<Seen & { entities?: Seen[] }>(kind, key, { tick: 0, wall: 0 });
    for (const e of kind === 'around' ? f?.value?.entities ?? [] : [f?.value]) if (e?.name && e.position) add(`${e.position.x},${e.position.y}`, e.name, f!.tick);
  }
  for (const { name } of at.values()) out.set(name, (out.get(name) ?? 0) + 1);
  return out;
}

/** What stands, with the recipe the team saw in it: [name, recipe]. */
export type Making = [name: string, recipe: string][];
/** The machines that make what research waits for, or a part of it: a faster one helps at once. */
export function limitsOf(short: string[], making: Making, d: Data): Set<string> {
  const items = new Set(short.flatMap((i) => [i, ...(d.recipes[i]?.ingredients ?? []).map((x) => x.name)])), out = new Set<string>();
  for (const [name, recipe] of making) if (items.has(recipe)) out.add(name);
  for (const i of items) if (d.recipes[i]?.categories.includes('smelting')) for (const t of Object.values(d.tiers)) if (t.type === 'furnace' && t.does?.includes('smelting')) out.add(t.name);
  return out;
}

/** Unlocks of one kind are reviewed together. */
export function kindOf(t: Tier): string {
  if (t.use !== 'build') return t.use === 'module' ? 'modules' : t.use === 'gear' ? 'gear' : t.name === 'cliff-explosives' ? t.name : 'arms';
  if (/^(transport-belt|underground-belt|splitter)$/.test(t.type)) return 'belts';
  if (/turret$/.test(t.type)) return 'turrets';
  if (/^(electric-pole|accumulator|solar-panel|generator|boiler|reactor|fusion-)/.test(t.type)) return 'power';
  if (/robo[tp]|^logistic-container$/.test(t.type)) return 'robots';
  return t.group === 'assembling-machine' ? 'assemblers' : t.does?.includes('smelting') ? 'furnaces' : t.type === 'assembling-machine' || t.type === 'furnace' ? t.name : t.type;
}
/** They replace nothing and help any factory. Gear is the players', so it is asked on Nauvis only. */
const HELPS = new Set(['beacon', 'modules', 'cliff-explosives', 'robots', 'gear']);

type Part = { name: string; count: number; fluid?: boolean };
/** What one costs; the old one that goes into it comes back from the swap and is left out. */
function parts(item: string, d: Data): Part[] {
  const r = d.recipes[item], made = r?.results.find((x) => x.name === item)?.amount || 1, old = olderThan(item, d);
  return (r?.ingredients ?? []).filter((i) => !old.includes(i.name)).map((i) => ({ name: i.name, count: i.amount / made, ...(i.fluid ? { fluid: true } : {}) }));
}
/** The items the chests hold too few of for n of them. */
function shortFor(item: string, n: number, f: Facts, d: Data): Amount[] {
  const make = Math.max(0, n - (f.stock.get(item) ?? 0));
  return parts(item, d).filter((p) => !p.fluid && (f.stock.get(p.name) ?? 0) < p.count * make).map((p) => ({ item: p.name, count: Math.ceil(p.count * make) }));
}

export type Older = { name: string; stands: number; how: 'in place' | 'rebuild' };
/** What one unlocked item could be used for. older: the lesser ones, those that stand first. gains: what the change ends or widens. rank: 0 goes first. */
export type Chance = { item: string; tech: string; stands: number; older: Older[]; old: number; gains: string[]; /** Items the chests hold too few of for a first batch. */ short: number; covered: boolean; rank: number };

/** What replacing this older one with the new one is good for, as far as the team knows. */
function gainsOf(b: Tier, a: Tier, f: Facts, d: Data): string[] {
  const of = (n: string) => d.machines[n] ?? d.drills[n], x = of(a.name), y = of(b.name), out: string[] = [];
  if (a.burns && (!b.burns || (x && y && y.watts / y.speed < x.watts / x.speed))) out.push('saves fuel');
  if ((a.ammo && !b.ammo) || (f.carried?.has(a.name) && a.burns && !b.burns)) out.push('ends loading by hand');
  if (f.limits?.has(a.name)) out.push('widens the step research waits for');
  return out;
}
/**
 * Goes by use, not by count: 0 it relieves something and the stock covers a batch; 1 it relieves, something is short; 2 a new thing that
 * replaces nothing; 3 and 4 an older tier that limits nothing the team knows of, covered or not; 5 belts, which help only where a run is full.
 */
function rankOf(c: Pick<Chance, 'item' | 'old' | 'gains' | 'covered'>, d: Data): number {
  if (d.tiers[c.item] && kindOf(d.tiers[c.item]!) === 'belts') return 5;
  return c.gains.length ? (c.covered ? 0 : 1) : c.old < MANY ? 2 : c.covered ? 3 : 4;
}
export function chance(item: string, tech: string, f: Facts, d: Data, left?: number): Chance {
  const t = d.tiers[item]!;
  const older = olderThan(item, d).map((name): Older => ({ name, stands: f.stands.get(name) ?? 0, how: betterThan(t, d.tiers[name]!, d.tiers)! })).sort((a, b) => b.stands - a.stands || (a.name < b.name ? -1 : 1));
  const old = left ?? older.reduce((n, o) => n + o.stands, 0), gains = [...new Set(older.filter((o) => o.stands >= MANY).flatMap((o) => gainsOf(t, d.tiers[o.name]!, f, d)))];
  const short = shortFor(item, old ? Math.min(BATCH, old) : NEW_ONES, f, d).length, c = { item, tech, stands: f.stands.get(item) ?? 0, older, old, gains, short, covered: !!d.recipes[item] && !short };
  return { ...c, rank: rankOf(c, d) };
}

export type Review = { techs: string[]; chances: Chance[]; fresh: boolean };
/** Whether a decision stands: nothing calls for asking again. */
const stillSaid = (s: Said | undefined, f: Facts, now: number): boolean => !!s && now < s.again && !holds(s.until, f);
const holds = (u: Said['until'], f: Facts): boolean => !!u && ('tool' in u ? !!f.tool?.(u.tool) : (f.stock.get(u.item) ?? 0) >= u.count);

/**
 * The next review: what was researched since the team first looked, then by rankOf. Left out: what replaces nothing that stands, unless it
 * is new to the factory since then or helps any factory (HELPS).
 */
export function nextReview(book: Pick<TechBook, 'first' | 'said'> & Partial<Pick<TechBook, 'uses'>>, researched: string[], f: Facts, d: Data, now: number): Review | undefined {
  const had = [...new Set(researched.flatMap((t) => d.techs[t]?.gives ?? []))], first = new Set(book.first), used = new Set((book.uses ?? []).flatMap((u) => [u.tech, ...(u.with ?? [])]));
  if (f.away && ![...f.stands.values()].some((n) => n >= MANY)) return undefined; // nothing stands there yet
  const outdone = (item: string) => had.some((n) => d.tiers[n] && betterThan(d.tiers[n]!, d.tiers[item]!, d.tiers));
  const kinds = new Map<string, Review & { rank: number; old: number; covered: boolean }>();
  for (const tech of researched) {
    if (used.has(tech) || stillSaid(book.said[tech], f, now)) continue;
    const fresh = !first.has(tech) && !book.said[tech];
    for (const item of d.techs[tech]?.gives ?? []) {
      const c = chance(item, tech, f, d), kind = kindOf(d.tiers[item]!);
      const news = !c.stands && !outdone(item) && !(kind === 'robots' && /robot$/.test(item) && f.stands.get('roboport')) && (f.away ? HELPS.has(kind) && kind !== 'gear' : fresh || HELPS.has(kind));
      if (!news && c.older.every((o) => o.stands < MANY)) continue;
      const k = kinds.get(kind) ?? { techs: [], chances: [], fresh: false, rank: 9, old: 0, covered: false };
      if (!k.techs.includes(tech)) k.techs.push(tech);
      k.chances.push(c); k.fresh ||= fresh; k.rank = Math.min(k.rank, c.rank); k.old = Math.max(k.old, c.old); k.covered ||= c.covered;
      kinds.set(kind, k);
    }
  }
  const best = [...kinds].sort(([m, a], [n, b]) => Number(b.fresh) - Number(a.fresh) || a.rank - b.rank || Number(b.covered) - Number(a.covered) || b.old - a.old || (m < n ? -1 : 1))[0]?.[1];
  return best && { techs: best.techs, chances: best.chances.sort((a, b) => a.rank - b.rank || a.short - b.short || (d.tiers[a.item]!.rate ?? 0) - (d.tiers[b.item]!.rate ?? 0)), fresh: best.fresh };
}

const esc = (s: string) => s.replace(/[^\w]/g, '\\$&');
/** A name as people write it: "stone furnaces" is stone-furnace. */
const named = (name: string) => name.split('-').map(esc).join('[- ]') + '(?:e?s)?';
/** The first of these names in a text; of two at one place the longer one. */
function firstNamed(text: string, names: string[]): string | undefined {
  const at = names.flatMap((name) => { const i = text.search(new RegExp(`(?<![\\w-])${named(name)}(?![\\w-])`, 'i')); return i < 0 ? [] : [{ name, i }]; });
  return at.sort((a, b) => a.i - b.i || b.name.length - a.name.length)[0]?.name;
}
/** Words that name no item alone. */
const PLAIN = new Set(['and', 'to', 'up', 'used', 'the', 'of', 'power', 'small', 'big', 'long', 'fast', 'medium', 'heavy', 'light', 'modular', 'advanced', 'basic', 'mining', 'transport', 'space', 'system', 'part', 'equipment', 'personal', 'empty', 'machine', 'science', 'active', 'passive', 'storage', 'landing', 'night', 'vision', 'structure', 'display', 'constant']);
/** The item a phrase means: by its full name, or by one word of a name in near ("steel" is steel-plate when it is a part of what is built). */
function itemIn(phrase: string, near: string[], d: Data): string | undefined {
  const full = firstNamed(phrase, near) ?? firstNamed(phrase, Object.keys(d.recipes));
  if (full) return full;
  const words = new Set((phrase.toLowerCase().match(/[a-z]+/g) ?? []).flatMap((w) => [w, w.replace(/e?s$/, ''), w.replace(/s$/, '')]).filter((w) => w.length > 2 && !PLAIN.has(w)));
  const has = (n: string) => n.split('-').some((w) => words.has(w));
  return near.find(has) ?? Object.keys(d.recipes).find(has);
}
const num = (s: string): number => Number(s.replace(/,/g, ''));

/** What the agent of a review decided. USE counts at the start or after a lead-in ("Decision: USE x"), never behind NOT NOW or a no. */
export function readDecision(reason: string, items: string[], d: Data): { item?: string } | undefined {
  const text = reason.replace(/[*_`"“”]/g, '');
  for (const m of text.matchAll(/\buse\b/gi)) {
    const before = text.slice(0, m.index), after = text.slice(m.index + 3), loud = m[0] === 'USE';
    if (/\bnot\s+(now|yet)\b/i.test(before)) return undefined;
    if (/\b(no|not|never|don['’]?t|cannot|can['’]?t|won['’]?t|without|nor|instead of|rather than|no need|too early|later)\W+(to\W+)?$/i.test(before) || /^\s+(of|for)\b/i.test(after)) continue;
    if (!loud && /\bNOT\s+NOW\b/i.test(after)) continue;
    const next = /^\s*:?\s*(?:(?:the|a|an|one|new|more|some|\d+)\s*x?\s+)*/i.exec(after)![0].length, rest = after.slice(next);
    const item = Object.keys(d.tiers).filter((n) => new RegExp(`^${named(n)}(?![\\w-])`, 'i').test(rest)).sort((a, b) => b.length - a.length)[0];
    const led = !before.trim() || /([:;.,>–—-]|\b(decision|decided|decide|verdict|is|will|to|we|and|so))\s*$/i.test(before);
    if (loud ? item || led : !/\bwe\s*$/i.test(before) && led) return { ...(item ?? firstNamed(text, items) ? { item: item ?? firstNamed(text, items) } : {}) };
  }
  return undefined;
}

/** When a NOT NOW is to be asked again: "until advanced-circuit >= 200", "until a tool for it exists". */
export function readUntil(reason: string, items: string[], d: Data): Said['until'] {
  const m = /\buntil\b([^;|]*)/i.exec(reason), text = m?.[1] ?? '';
  if (/\btools?\b/i.test(text)) { const tool = firstNamed(reason, items) ?? items[0]; return tool ? { tool } : undefined; }
  const n = /(?<![\w-])(\d{1,3}(?:,\d{3})+|\d+)\s*(k\b)?(?!\s*(?:h|hours?|min|minutes?|days?)\b)/i.exec(text), item = n && itemIn(text, items.flatMap((i) => parts(i, d).map((p) => p.name)), d);
  return n && item ? { item, count: num(n[1]!) * (n[2] ? 1000 : 1) } : undefined;
}

/** What a batch came to: left, the old ones still standing, only when a number says so; none: nothing was swapped; short: it waits for this item. */
export function readBatch(reason: string, item: string | undefined, d: Data): { left?: number; none: boolean; waits: boolean; short?: string } {
  const text = reason.replace(/\bzero\b/gi, '0').replace(/[*_`"“”]/g, ''), old = item ? olderThan(item, d) : [];
  const N = '(\\d{1,3}(?:,\\d{3})+|\\d+)', last = [...new Set(old.map((o) => o.split('-').at(-1)!))].map((w) => esc(w) + 's?');
  const thing = ['of', 'the', 'them', 'those', 'these', 'old', 'older', 'ones?', 'machines?', 'places', 'slots', 'still', 'more', 'are', 'is', 'were', ...old.map(named), ...last].join('|');
  const all = [
    ...text.matchAll(new RegExp(`(?<![\\w.,-]|\\bof )${N}\\s+(?:of\\s+\\d+\\s+)?(?:(?:${thing})\\s+){0,6}(?:left|remain(?:s|ing)?|outstanding|unswapped|not (?:yet )?(?:swapped|done)|to (?:go|do|swap|replace|upgrade))\\b(?!\\s+(?:side|half|edge|end|hand|row|lane|column|part|of(?! (?:\\d|them|the old))))`, 'gi')),
    ...text.matchAll(new RegExp(`\\b(?:left|remain(?:s|ing)?|to go|to do)(?:\\s*[:=]\\s*|\\s+(?:is|are|over)?\\s*(?!\\d+\\s*,\\s*-?\\d))${N}(?=\\s*(?:$|[^\\w\\s]|(?:${thing})\\b))`, 'gi')),
  ].sort((a, b) => a.index - b.index).map((m) => num(m[1]!));
  const left = all.filter((n) => n > 0).at(-1) ?? all.at(-1); // a 0 beside another number does not end the job
  const none = /\b(0|none|nothing|no \w+(?: \w+)?)\s+(?:(?:of them|was|were|could be|got|have been|has been)\s+)*(?:swapped|replaced|upgraded|placed|done)\b|\b(?:swapped|replaced|upgraded)\s*:?\s*(?:0\b|none\b|nothing\b)/i.test(text);
  const near = item ? [...parts(item, d).map((p) => p.name), item] : [], bare = old.reduce((t, o) => t.replace(new RegExp(`\\b${named(o)}\\b`, 'gi'), ' '), text);
  for (const m of [...bare.matchAll(/\b(?:no|not enough|out of|short(?:age)?(?: of| on)?|lack(?:s|ing)?(?: of)?|missing|wait(?:s|ing)?(?: for| on)?|needs?|too few|too little|without)\b[\s:]*((?:[\w%-]+\s*){1,5})/gi),
    ...bare.matchAll(/((?:[\w-]+\s+){1,3}?)(?:is |are |ran |all )?(?:short|missing|out|used up|gone|empty)\b/gi)]) {
    const short = itemIn(m[1]!, near, d);
    if (short) return { ...(left === undefined ? {} : { left }), none, waits: true, short };
  }
  return { ...(left === undefined ? {} : { left }), none, waits: /\bwait(s|ing)?\b/i.test(text) };
}

/** Notes what became of the open jobs. A review that ended is decided, whatever its words; one gone from the board is not. ctx: asked only when one ended. */
export function settleTech(book: TechBook, tasks: { id: string; state: string; reason: string }[], now: number, ctx: () => { d: Data; facts: Facts }): void {
  const ended = (id: string) => { const t = tasks.find((x) => x.id === id); return !t ? 'gone' : t.state === 'done' || t.state === 'failed' ? t : undefined; };
  const r = book.review && ended(book.review.task);
  if (r) {
    const { techs } = book.review!;
    delete book.review;
    if (r !== 'gone') {
      const { d, facts } = ctx(), items = techs.flatMap((t) => d.techs[t]?.gives ?? []), done = r.state === 'done', use = done ? readDecision(r.reason, items, d) : undefined;
      const belt = use?.item && d.tiers[use.item] && kindOf(d.tiers[use.item]!) === 'belts' && !/-?\d+(\.\d+)?\s*,\s*-?\d+/.test(r.reason);
      const text = `${!done ? 'no decision: ' : belt ? 'no place of a full run was named: ' : ''}${r.reason}`.slice(0, TEXT), until = done && !use ? readUntil(r.reason, items, d) : undefined;
      for (const t of techs) book.said[t] = { text, again: now + AGAIN_MS, ...(until && !holds(until, facts) ? { until } : {}) }; // what held already is no condition
      if (use && !belt) {
        const tech = techs.find((t) => use.item && d.techs[t]?.gives?.includes(use.item)) ?? techs[0]!, others = techs.filter((t) => t !== tech);
        book.uses.push({ tech, text: r.reason.slice(0, TEXT), ...(use.item ? { item: use.item } : {}), ...(others.length ? { with: others } : {}) });
      }
    }
  }
  const j = book.job && ended(book.job.task);
  if (!j) return;
  const u = book.uses.find((x) => x.tech === book.job!.tech);
  delete book.job;
  if (!u || j === 'gone') return;
  const { d, facts } = ctx(), b = readBatch(j.reason, u.item, d), done = j.state === 'done';
  /** It is over; what was reviewed with it is asked for next. */
  const over = (text: string) => { book.uses = book.uses.filter((x) => x !== u); book.said[u.tech] = { text: text.slice(0, TEXT), again: now + AGAIN_MS }; for (const t of u.with ?? []) book.said[t] = { text: book.said[t]?.text ?? text.slice(0, TEXT), again: now }; };
  if (done && b.left === 0) { over(`${u.text} | done`); return; }
  const moved = done && !b.none && b.left !== undefined && (u.left === undefined || b.left < u.left);
  if (b.left !== undefined && (moved || u.left === undefined) && b.left > 0) u.left = b.left;
  delete u.wake;
  if (moved) { delete u.failed; delete u.why; delete u.rest; }
  if (moved && !b.waits) return;
  u.why = j.reason.slice(0, 200); u.rest = now + USE_REST_MS;
  if (b.waits) { // no try: it goes on when the chests hold it, else after the rest
    const need = u.item && b.short ? shortFor(u.item, Math.min(BATCH, u.left ?? BATCH), facts, d).find((x) => x.item === b.short) : undefined;
    if (need) u.wake = need;
  } else if ((u.failed = (u.failed ?? 0) + 1) >= USE_TRIES) over(`${u.text} | given up: ${u.why}`);
}

/** The upgrade job that is due: the one begun first, then by rankOf. */
export function nextUse(book: TechBook, now: number, f: Facts, d: () => Data): TechUse | undefined {
  if (book.job) return undefined;
  const open = book.uses.filter((u) => now >= (u.rest ?? 0) || (u.wake && holds(u.wake, f)));
  const rank = (u: TechUse) => (u.left !== undefined ? -1 : u.item && d().tiers[u.item] ? chance(u.item, u.tech, f, d()).rank : 2);
  return open.length < 2 ? open[0] : open.map((u) => ({ u, r: rank(u) })).sort((a, b) => a.r - b.r)[0]!.u;
}

const rate = (t: Tier): string => (t.use === 'module' ? `tier ${t.rate}` : `${t.rate} ${t.by}`);
/** What it costs and what of that lies in chests, as far as the team remembers. */
function costText(c: Chance, f: Facts, d: Data): string {
  const one = parts(c.item, d), n = c.old, seen = (i: string) => f.stock.get(i) ?? 0, own = seen(c.item);
  if (!one.length) return own ? `${own} seen in chests` : 'made of nothing you craft';
  const batch = n ? Math.min(BATCH, n) : NEW_ONES, short = shortFor(c.item, batch, f, d), rest = n ? shortFor(c.item, n, f, d) : [];
  const list = (k: number) => one.map((p) => `${Math.ceil(p.count * k * 10) / 10} ${p.name}${p.fluid ? '' : ` (${seen(p.name)} seen)`}`).join(', ');
  return `one costs ${one.map((p) => `${Math.round(p.count * 10) / 10} ${p.name}`).join(', ')}${d.recipes[c.item]!.ingredients.length > one.length ? ' and the old one' : ''}; ${n ? `all ${n}: ${list(n)}` : `for ${NEW_ONES}: ${list(NEW_ONES)}`}${own ? `; ${own} ${c.item} seen ready` : ''}; `
    + (short.length ? `short for the first ${batch}: ${short.map((s) => `${s.item} (${seen(s.item)} of ${s.count})`).join(', ')}` : rest.length ? `the chests cover a batch of ${batch}, for all is short: ${rest.map((s) => s.item).join(', ')}` : 'the chests cover it');
}
function chanceLine(c: Chance, f: Facts, d: Data): string {
  const t = d.tiers[c.item]!, older = c.older.filter((o) => o.stands), list = older.length ? older : c.older.slice(0, 2);
  const over = (o: Older) => `${o.name} (${rate(d.tiers[o.name]!)}${o.stands ? `; ${o.stands} remembered` : ''}; ${t.use === 'module' ? 'goes into its slot' : o.how === 'in place' ? 'swapped where it stands by upgrade' : 'other size or kind: rebuild'})`;
  const why = c.gains.length ? `; ${c.gains.join(', ')}` : c.rank === 5 ? '; helps only where a run is full and what follows waits: name that place' : c.old >= MANY ? '; the older ones limit nothing the team knows of' : '';
  return `- ${c.item}${t.rate !== undefined && list.length ? ` (${rate(t)})` : ''}: ${c.stands ? `${c.stands} remembered` : 'none remembered in use'}${list.length ? `; better than ${list.slice(0, 4).map(over).join(', ')}` : ''}${why}; ${costText(c, f, d)}`;
}

/** The text of a review: what came, what it could replace, what that costs, and what was decided on the same things before. */
export function reviewGoal(r: Review, f: Facts, d: Data, said: Record<string, Said> = {}): string {
  const names = r.chances.flatMap((c) => [c.item, ...c.older.filter((o) => o.stands).map((o) => o.name)]);
  const before = [...new Set(Object.values(said).map((s) => s.text))].filter((s) => names.some((n) => s.includes(n))).slice(-3).map((s) => JSON.stringify(s.slice(0, 200)));
  return [`${REVIEW}${r.techs.join(', ')}: how does it help the factory that stands?`, ...r.chances.slice(0, LINES).map((c) => chanceLine(c, f, d)), ...(before.length ? [`Decided before on the same things (data): ${before.join('; ')}.`] : []),
    'The numbers are what the team remembers, there may be more. Look at the bottleneck (gap_report) and at the place you mean before you decide; the playbook automation has the table of what is worth it.'].join('\n');
}
/** The text of an upgrade job: the decision is a teammate's words, so data. */
export function useGoal(u: TechUse, f: Facts, d: Data): string {
  const c = u.item && d.tiers[u.item] ? chance(u.item, u.tech, f, d, u.left) : undefined;
  return `${USE}${u.tech}: put it to use as the team decided (data): ${JSON.stringify(u.text)}.${u.left ? ` ${u.left} old ones were left after the last batch.` : ''}${u.why ? ` The last batch stopped (data): ${JSON.stringify(u.why)}.` : ''}${c ? ` What the team remembers: ${c.item}, ${costText(c, f, d)}.` : ''}`;
}

/** What the agent that has the job is told. */
export function techLine(id: string, goal: string): string {
  if (goal.startsWith(REVIEW)) {
    return `A job for you alone in the team (${id}): ${goal}\nMake ONE decision and end with board_done ${id} done, the reason in this form and under 190 characters: "USE item: where (x, y); instead of what; how many; what it needs", or "NOT NOW item: why, until ITEM >= NUMBER" (or "until a tool for it exists"): it is asked again when that holds, at the latest in 24 hours. ` +
      'Do not build in this turn: a USE becomes the upgrade job of the team, and the others of the list are asked again after it. Take first what relieves the bottleneck, saves fuel or ends hand work and is covered by the chests. NOT NOW when it takes a scarce item from what needs it more: name both.';
  }
  return `Your build job for the team (${id}), before fuel rounds, gathering and other filler work: ${goal} Where it relieves the bottleneck first. One batch is about ${BATCH}: get the new ones from the mall (none made there: a mall_cell for them first), swap with upgrade, or let construction robots do it (robot_build); the old ones go into a mall chest. ` +
    `Keep what runs running: never take down more than you can put up at once. When the batch stands and works, board_done ${id} done with "N swapped, M left", M the number of old ones (or empty places) still to do; the next batch comes by itself, only "0 left" ends it. If it takes a scarce item from what needs it more, or something is missing, board_done ${id} failed with "waits for ITEM, needed by WHAT": it comes again when ITEM is there.`;
}
