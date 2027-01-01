// Which technology goes first, decided without a model: what the owner ordered, among what the labs can work on now, and
// when one that waits for packs has enough of them again. Pure functions; research-duty.ts looks and acts.
import type { Looks } from '../../rig/src/looks.ts';
import type { ResearchView, Tech } from '../../rig/src/research.ts';
import type { Tool, ToolRegistry, ToolResult } from './tools.ts';

/** The duty changes the first technology at most this often. */
export const CHANGE_MS = 3 * 60_000;
/** Packs count as enough when they feed the labs this many minutes. */
export const WORK_MIN = 5;
/** A pack made at this share of what the labs would use is enough without any lying about. */
export const FAIR = 0.75;
/** A technology at least this far done goes before the others that can run. */
export const ADVANCED = 0.5;
/** A technology that stood still is not tried again as a stand-in for this long, unless its packs suffice. */
export const STOOD_MS = 20 * 60_000;

/** A pack the store holds none of is at 0 while fewer than this many a minute are made (also under half of what the labs would use). */
export const NONE_MADE = 10;
/** A technology put back comes forward again this long after the switch at the earliest, and only with its packs clearly there: */
export const BACK_MS = 10 * 60_000;
/** more than this many in store, */
export const SOME_STOCK = 20;
/** or made at this many times the rate under which an empty store counts as 0. */
export const WELL_MADE = 2;
/** A slow current technology still counts as keeping this share of the labs busy, when another is judged against it. */
export const LEAST_SHARE = 0.25;

export type Packs = Record<string, number>;
/** Packs a minute made (production window) and packs seen lying in labs, on belts and in chests. */
export type Supply = { made: Packs; stock: Packs };
/** A technology the labs stood still on: when, and for each pack it lacked what lay about then (that did not reach the labs, so only what comes later counts). */
export type Stood = { tech: Tech; at: number; had: Packs };
/** What the holder of an order put first for it. order: the id of that order on the board. */
export type Wish = { names: string[]; by: string; at: number; order: string };
/** An open order or plan of a human. */
export type Order = { id: string; at: number; text: string };
/** What humans want first. at: when it was ordered. ordered: whatever any open order names, also an older one. */
export type Wished = { names: string[]; at: number; ordered: string[] };
/** The first technology of the queue: since when, and who put it there (absent: by hand or by the queue itself). */
export type First = { name: string; at: number; by?: 'duty' | 'order' | 'own'; /** Packs start_research found on a fresh look while the team's store reading held none: the duty counts them too. */ found?: Packs; /** Nobody noted who put it there: the one that was first before. It may be done, or still queue behind. */ after?: string };

export const short = (p: string): string => p.replace(/-science-pack$/, '');
const packsOf = (t: Tech) => Object.entries(t.packs);
/** Units a minute that all labs together would do. */
export const fullPace = (t: Tech, labs = 1): number => (labs * 60) / Math.max(1, t.seconds);
/** Units a minute the packs allow: made, and what lies about spread over WORK_MIN; of one that stood still only what came since. */
export function feeds(t: Tech, s: Supply, now: number, stood?: Stood): number {
  return Math.min(...packsOf(t).map(([p, n]) => {
    const made = s.made[p] ?? 0, lies = s.stock[p] ?? 0;
    const had = stood?.had[p];
    const have = had === undefined ? lies : Math.max(lies - had, (made * (now - stood!.at)) / 60_000);
    return (made + have / WORK_MIN) / n;
  }));
}
/** The packs of a technology that are at 0: none in store and hardly any made. A pack whose store is not known is not at 0. */
export const dry = (packs: string[], made: Packs, store: Packs, limit = NONE_MADE): string[] => packs.filter((p) => store[p] === 0 && (made[p] ?? 0) < limit);
export const noneLimit = (t: Tech, labs?: number): number => (labs ? Math.min(NONE_MADE, fullPace(t, labs) / 2) : NONE_MADE);
export const isDry = (t: Tech, made: Packs, store: Packs, labs?: number): boolean => dry(Object.keys(t.packs), made, store, noneLimit(t, labs)).length > 0;
/** Each pack is made nearly as fast as asked, or with what lies about lasts WORK_MIN. need: units a minute asked for (default: all labs at work). */
export function enough(t: Tech, s: Supply, now: number, o: { labs?: number; need?: number; stood?: Stood }): boolean {
  const need = Math.min(fullPace(t, o.labs), o.need ?? Infinity);
  return packsOf(t).every(([p, n]) => (s.made[p] ?? 0) / n >= FAIR * need || feeds({ ...t, packs: { [p]: n } }, s, now, o.stood) >= need);
}
/** The pack that feeds a technology least. held: the share of the labs seen inside that hold each pack; it says more than what lies about. */
export const scarcest = (t: Tech, s: Supply, held?: Packs): string =>
  packsOf(t).map(([p, n]) => ({ p, in: held?.[p] ?? 0, per: ((s.made[p] ?? 0) + (s.stock[p] ?? 0) / WORK_MIN) / n })).sort((a, b) => a.in - b.in || a.per - b.per)[0]?.p ?? '';
/** There is a sign of the pack: some lie in a lab, on a belt or in a chest seen, or it is made at more than a trickle. */
export const there = (p: string, s: Supply, pace = 1): boolean => (s.stock[p] ?? 0) > 0 || (s.made[p] ?? 0) >= Math.min(1, pace / 2);

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** What is denied up to the end of the clause, and what only for the names right behind it. */
const NEVER = /^(not|never|no|don|dont|without|avoid)$/, SKIP = /^(pause|instead|rather|stop|skip|cancel|drop|remove|postpone|delay|hold|except|forget|dequeue|unlike)$/;
const VERB = /^(research|start|queue|put|do|take|finish)$/;
/** A sentence that says why something cannot run is no wish. */
const LACKS = /\b(lacks?|lacking|needs?|short of|missing)\b(?! only| no )(?: \w+){0,6}? (packs?|science)\b|\b(cannot|can t|could not) (run|be researched)\b|\bnone reach(es)?\b/;
/** A list under a line that asks for research ("Research in this order:", then one "- name" a line): each item reads as asked for. */
function listed(text: string): string {
  let open = false;
  return text.split('\n').map((line) => {
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (item) return open ? `research ${item[1]}` : line;
    if (line.trim()) open = /:\s*$/.test(line) && /\b(research|queue)\b/i.test(line) && !/\b(not|never|no|don't|dont|stop|pause|cancel|remove)\b/i.test(line);
    return line;
  }).join('\n');
}
/** The sentence asks for this one: research, start or queue before it, or first, next or front close behind it. */
const asksFor = (sentence: string, name: string): boolean => {
  // the name is set aside first: utility-science-pack must not lose its "science pack"
  const s = sentence.replace(new RegExp(`\\b${plain(name)}\\b`, 'g'), 'qtech').replace(/\b(research|science) (queue|labs?|runs?|is|stands?|packs?)\b/g, ' ');
  return /\b(research|start|queue|put|finish|prioriti[sz]e)\b.* qtech\b|\bqtech\b(?: \w+){0,8}? (first|next|front)\b/.test(s);
};
/**
 * The technologies a text wants researched, in its order: written as the game's name (laser-weapons-damage-3) or, of the known ones and
 * in a text about research, with spaces; only in a sentence that asks for it (asksFor, LACKS). One word alone ("logistics") counts only after "research". What the text denies or puts off
 * ("not X", "pause X", "instead of X", "X can wait") does not count.
 */
export function namedIn(text: string, known: string[] = []): string[] {
  const out: string[] = [], spaced = /\b(research|technolog)/i.test(text);
  const dashed = new Set(known.filter((n) => n.includes('-')).map(plain)), single = new Set(known.filter((n) => !n.includes('-')));
  for (const sentence of listed(text).split(/[.;!?\n]+/)) for (const clause of sentence.split(/[,:]+/)) {
    const said = plain(sentence);
    if (LACKS.test(plain(clause))) continue; // only the clause that says why: the next one may ask for something
    const words = clause.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [], here: string[] = [];
    let no = false, skip = false, skipped = false;
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!, before = words[i - 1] ?? '';
      if (w === 'but') { no = skip = false; continue; }
      if (NEVER.test(w)) { no = true; continue; }
      if (SKIP.test(w) && !(w === 'hold' && before === 'on')) { skip = true; skipped = false; continue; }
      if (VERB.test(w) && skip && (skipped || /^(and|then)$/.test(before))) skip = false;
      if (w === 'paused' || w === 'later' || (w === 'hold' && before === 'on') || (w === 'wait' && /^(can|must|should|may|to)$/.test(before))) { here.length = 0; continue; }
      let name: string | undefined;
      for (let k = Math.min(7, words.length - i); spaced && k > 1 && !name; k--) { const x = plain(words.slice(i, i + k).join(' ')); if (dashed.has(x)) { name = x.replace(/ /g, '-'); i += k - 1; } }
      if (!name && w.includes('-')) name = w;
      if (!name && single.has(w) && before === 'research') name = w;
      if (!name) continue;
      if (skip) skipped = true;
      if (!no && !skip) here.push(name);
    }
    for (const n of here) if (!out.includes(n) && asksFor(said, n)) out.push(n);
  }
  return out;
}
/** A text that asks for research in words ("research the laser damage first"), not one that only speaks of it ("bring packs so that research runs"). */
export const asksResearch = (text: string): boolean => text.replace(/^NOW(?: +[\w-]+)? *:/, '').split(/[.;,:\n]+|\b(?:and|then)\b/i).some((c) => {
  const x = plain(c);
  return !/\b(not|never|don|stop|pause)\b/.test(x) && (/^(?:(?:please|now|also|next|first) )*(?:start |queue |do |put )?(?:the )?research (?!(?:runs?|is|stands?|goes|continues|needs?|works?|waits?|packs?|stops?|must|should|can|will|queue|labs?)\b)\w/.test(x)
    || /^(?!.*\b(?:packs?|labs?|so|because|when|until|while)\b).*\b(?:research|technolog(?:y|ies))\b.*\b(?:first|next)$/.test(x));
});
/** The text speaks of this technology in words: one of them (four letters or more) is in its name. */
const speaksOf = (text: string, name: string): boolean => { const said = plain(text).split(' ').filter((w) => w.length > 3); return plain(name).split(' ').some((w) => w.length > 3 && w !== 'bonus' && w !== 'equipment' && said.some((x) => x.startsWith(w) || w.startsWith(x))); };
/** Which of the technologies an agent called for are what this order wants: those it names, or, when it asks for research in words only, those the words fit. */
export function meant(text: string, called: string[], known: string[] = []): string[] {
  const named = namedIn(text, known).filter((n) => known.includes(n) || called.includes(n));
  return named.length ? called.filter((n) => named.includes(n)) : asksResearch(text) ? called.filter((n) => speaksOf(text, n)) : [];
}
/** What humans want first now: the newest open order that names technologies, or what its holder put first for it. A wish ends with its order, when a later one names another, and when it is researched. */
export function wished(orders: Order[], wish: Wish | undefined, known: string[] = [], researched: string[] = []): Wished {
  const left = (names: string[]) => [...new Set(names)].filter((n) => !researched.includes(n));
  const naming = orders.map((o) => ({ o, names: left(namedIn(o.text, known)).filter((n) => known.includes(n)) })).filter((x) => x.names.length).sort((x, y) => y.o.at - x.o.at);
  const newest = naming[0], from = wish && orders.find((o) => o.id === wish.order && o.at <= wish.at);
  const held = from && wish ? left(wish.names) : [], ordered = left([...naming.flatMap((x) => x.names), ...held]);
  if (from && held.length && (!newest || newest.o.at <= from.at)) return { names: left([...(newest?.o.id === from.id ? newest.names : []), ...held]), at: from.at, ordered };
  return { names: newest?.names ?? [], at: newest?.o.at ?? 0, ordered };
}

export type Choice = {
  view: Pick<ResearchView, 'available' | 'queue'>; current: string; supply: Supply; now: number;
  /** Units a minute the labs did of the current technology lately. */ pace?: number;
  labs?: number; wishes?: string[]; stood?: Record<string, Stood>;
  /** Packs that can be had, when nobody has seen inside a lab: tried when nothing better is known; each pack has to be there at all. */ known?: string[];
  queueMax: number;
  /** Science packs in store: one that needs a pack at 0 (dry) is never chosen. */ store?: Packs;
  /** Never taken out of a full queue: what humans ordered, and the one that waits. */ keep?: string[];
  /** Queued by the duty only to fill in: it counts as not queued. */ fill?: string[];
  /** A technology with endless levels: never done, so it only fills in. */ endless?: (name: string) => boolean;
};
/** The technology that goes first while the labs stand still on the current one; undefined: nothing can run. */
export function standIn(o: Choice): Tech | undefined {
  const cur = o.view.available.find((t) => t.name === o.current), queued = (t: Tech) => o.view.queue.includes(t.name);
  const stoodOf = (t: Tech) => { const s = o.stood?.[t.name]; return s && o.now - s.at < STOOD_MS ? s : undefined; };
  const open = o.view.available.filter((t) => t !== cur && packsOf(t).length && !isDry(t, o.supply.made, o.store ?? {}, o.labs) && !(stoodOf(t) && !enough(t, o.supply, o.now, { labs: o.labs, stood: stoodOf(t) })));
  /** Share of the labs a technology keeps at work. */
  const share = (t: Tech) => Math.min(1, feeds(t, o.supply, o.now, stoodOf(t)) / fullPace(t, o.labs));
  const now = cur && o.pace ? o.pace / fullPace(cur, o.labs) : 0;
  // a trickle is no work; few packs in sight may be: not every lab is looked into
  let list = open.filter((t) => feeds(t, o.supply, o.now, stoodOf(t)) >= Math.min(1, fullPace(t, o.labs) / 2) && share(t) >= 2 * now);
  if (!list.length && o.known && cur) {
    list = open.filter((t) => Object.keys(cur.packs).some((p) => !t.packs[p]) && Object.keys(t.packs).every((p) => o.known!.includes(p) && there(p, o.supply, fullPace(t, o.labs))));
  }
  // a full queue loses an entry only when none of it can run, and never one that is kept
  if (o.view.queue.length >= o.queueMax && (list.some(queued) || o.view.queue.every((n) => n === o.current || o.keep?.includes(n)))) list = list.filter(queued);
  const best = Math.max(0, ...list.map(share));
  const wish = (t: Tech) => { const i = o.wishes?.indexOf(t.name) ?? -1; return i >= 0 && share(t) >= FAIR * best ? i : Infinity; };
  const place = (t: Tech) => (queued(t) ? o.view.queue.indexOf(t.name) : Infinity);
  const advanced = (t: Tech) => (share(t) >= best / 4 && t.progress >= ADVANCED ? t.progress : 0);
  // What feeds under a quarter of the labs the best one feeds cannot run. Of the others one far done first, then queued ones, and endless ones after the rest of their kind.
  const rank = (t: Tech) => (share(t) < best / 4 ? 4 : (queued(t) && !o.fill?.includes(t.name) ? 0 : 2) + (o.endless?.(t.name) ? 1 : 0));
  const by = (a: number, b: number) => (a === b ? 0 : a - b); // Infinity - Infinity is no number
  const found = list.sort((a, b) => by(wish(a), wish(b)) || advanced(b) - advanced(a) || rank(a) - rank(b) || share(b) - share(a) || by(place(a), place(b)) || a.units - b.units)[0];
  if (found || (cur && !isDry(cur, o.supply.made, o.store ?? {}, o.labs) && feeds(cur, o.supply, o.now) >= Math.min(1, fullPace(cur, o.labs) / 2))) return found;
  // Nothing can run at all: rather than dead labs, the dry one whose pack is made best against what it needs.
  const rate = (t: Tech) => Math.min(...dry(Object.keys(t.packs), o.supply.made, o.store ?? {}, noneLimit(t, o.labs)).map((p) => (o.supply.made[p] ?? 0) / t.packs[p]!)) / fullPace(t, o.labs);
  const least = cur && isDry(cur, o.supply.made, o.store ?? {}, o.labs) ? 2 * rate(cur) : 0;
  const full = o.view.queue.length >= o.queueMax;
  return o.view.available
    .filter((t) => t !== cur && packsOf(t).length && isDry(t, o.supply.made, o.store ?? {}, o.labs) && !stoodOf(t) && (!full || queued(t)) && feeds(t, o.supply, o.now) > 0 && rate(t) > least)
    .sort((a, b) => rate(b) - rate(a) || by(place(a), place(b)) || a.units - b.units)[0];
}

/** Every pack is more than barely there, so that a rate hovering round the threshold brings nothing back. An unknown store says nothing. */
const clearly = (t: Tech, made: Packs, store: Packs, labs?: number): boolean =>
  Object.keys(t.packs).every((p) => store[p] === undefined || store[p]! > SOME_STOCK || (made[p] ?? 0) >= WELL_MADE * noneLimit(t, labs));

/**
 * Of the technologies wanted before the current one, the first whose packs suffice now. need: the share of the labs the current one keeps at work.
 * One the labs stood still on waits BACK_MS and needs its packs clearly; fresh: a human ordered it since, so neither applies.
 */
export function comesBack(targets: { tech: Tech; stood?: Stood; fresh?: boolean }[], o: { supply: Supply; now: number; labs?: number; current?: Tech; store?: Packs }): Tech | undefined {
  const c = o.current, fed = c ? Math.min(1, feeds(c, o.supply, o.now) / fullPace(c, o.labs)) : 1;
  const share = fed > 0 ? Math.max(LEAST_SHARE, fed) : 0;
  return targets.find(({ tech, stood, fresh }) => !isDry(tech, o.supply.made, o.store ?? {}, o.labs)
    && (!stood || fresh || (o.now - stood.at >= BACK_MS && clearly(tech, o.supply.made, o.store ?? {}, o.labs))) && enough(tech, o.supply, o.now, { labs: o.labs, stood, ...(share > 0 ? { need: share * fullPace(tech, o.labs) } : {}) }))?.tech;
}

/** Packs of a technology that are short now: under a quarter of what the labs would use, or under one a minute. */
export const shortOf = (packs: string[], s: Supply, labs = 4): string[] => packs.filter((p) => (s.made[p] ?? 0) + (s.stock[p] ?? 0) / WORK_MIN < Math.max(1, labs / 4));

/**
 * The head of the queue lacks a pack the labs' robot network holds none of, while a later entry has all of its packs there:
 * the fact as a job. undefined: the head lacks none, or nothing later can run. net: packs counted in the network.
 */
export function headBlocked(head: string, queue: string[], topics: Tech[], net: Packs): { key: string; text: string } | undefined {
  const packs = (n: string) => Object.keys(topics.find((t) => t.name === n)?.packs ?? {});
  const lacks = packs(head).filter((p) => net[p] === 0);
  const can = queue.filter((n) => n !== head && packs(n).length && packs(n).every((p) => (net[p] ?? 0) > 0));
  if (!lacks.length || !can.length) return undefined;
  const list = can.length > 1 ? `${can.slice(0, -1).join(', ')} and ${can.at(-1)}` : can[0]!;
  return {
    key: `${head}|${lacks.join()}|${can.join()}`,
    text: `JOB (research), when your hands are free: queue head ${head} lacks ${lacks.join(' and ')} (0 in store); ${list} can run: put ${can.length > 1 ? 'them' : 'it'} first, in ONE start_research call with first: true.`,
  };
}

/** Notes that the labs stood still on it. misled: it was put first because its packs seemed to suffice, so none of those seen counts any more. */
export function standsOn(tech: Tech, s: Supply, now: number, labs?: number, misled?: boolean): Stood {
  const all = Object.keys(tech.packs), some = shortOf(all, s, labs);
  const lack = misled ? all : some.length ? some : [scarcest(tech, s)];
  return { tech, at: now, had: Object.fromEntries(lack.map((p) => [p, s.stock[p] ?? 0])) };
}

/** The one line of start_research: which packs the technology lacks now and what runs meanwhile. undefined: it lacks none. */
export function lackLine(name: string, packs: string[], s: Supply, o: { labs?: number; current?: string; next?: string }): string | undefined {
  const lack = shortOf(packs, s, o.labs);
  if (!lack.length) return undefined;
  const what = lack.map((p) => `${short(p)} (${Math.round(s.stock[p] ?? 0)} seen in the last 30 minutes, ${Math.round((s.made[p] ?? 0) * 10) / 10} a minute made)`).join(' and ');
  const run = o.current && o.current !== name ? `${o.current} runs meanwhile` : o.next ? `when the labs stand still, ${o.next} is put first by itself and runs meanwhile` : 'nothing else is known to have its packs: the labs wait if no lab holds them';
  return `${name} lacks science packs now: ${what}; ${run}. It comes back to first place by itself when its packs suffice.`;
}

export type WishOptions = {
  agent: string; now?: () => number;
  /** This agent's open orders. */ orders: () => Promise<Order[]>;
  /** What humans want first (wished). */ wishes: (known: string[]) => Promise<Wished>;
  /** Notes what this call put first, and the wish when it was for an order. */ note: (f: First | undefined, w: Wish | undefined) => Promise<unknown>;
  endless?: (name: string) => boolean;
  /** What this agent remembers of the technology screen. */ view: () => ResearchView | undefined;
  supply: () => Promise<Supply>; labs: () => Promise<number | undefined>;
  /** Science packs in store (supply-duty.ts). Absent, or a pack left out: what was seen of it counts. */
  store?: () => Promise<Packs>;
  queueMax: number;
};
/** start_research that keeps the owner's order in front, notes it, and says which packs are lacking. What cannot be read changes nothing. */
export function withResearchWish(reg: ToolRegistry, o: WishOptions): ToolRegistry {
  const t = reg.get('start_research');
  if (!t) return reg;
  const run: Tool['run'] = async (h, input, ...rest) => {
    const names = input.names as string[], view = o.view(); // before the call: it makes the look stale, not untrue
    const known = [...new Set([...names, ...(view ? [...view.queue, ...view.available.map((x) => x.name)] : [])])];
    const orders = (await o.orders().catch(() => [])).sort((x, y) => y.at - x.at);
    // the board cannot be read: nothing known in the queue may be lost
    const want: Wished = await o.wishes(known).catch(() => ({ names: [], at: 0, ordered: view?.queue ?? [] }));
    const order = orders.find((x) => x.at >= want.at && meant(x.text, names, known).length), mine = order ? meant(order.text, names, known) : []; // a later order that names another ends it
    const supply = await o.supply().catch(() => undefined), labs = await o.labs().catch(() => undefined);
    // The duty's rule: none in store and hardly any made is at 0. Of a pack whose store is not known, what was seen counts. No production known: nothing does.
    const store = (await o.store?.().catch(() => undefined)) ?? {};
    // A pack a lab holds is not at 0, whatever the robots' store says of it (labSupply for no packs reads only the record of labs, no screen).
    const labsOf = async (packs: string[]) => (h.looks as Pick<Looks, 'labSupply'> | undefined)?.labSupply?.(packs).catch(() => undefined);
    const inLabs = Object.values(store).includes(0) ? (await labsOf([]))?.inLabs ?? [] : [];
    const found: Packs = {};
    const zeros = (t: Tech): Packs => Object.fromEntries(Object.keys(t.packs).map((p) => [p, inLabs.includes(p) ? Math.max(1, supply?.stock[p] ?? 0) : found[p] ?? store[p] ?? supply?.stock[p] ?? 0]));
    const atZero = (n: string): string[] => {
      const x = view?.available.find((a) => a.name === n);
      return x && supply && Object.keys(supply.made).length ? dry(Object.keys(x.packs), supply.made, zeros(x), noneLimit(x, labs)) : [];
    };
    const wishes = want.names, asked = names.filter((n) => mine.includes(n) || wishes.includes(n)), others = names.filter((n) => !asked.includes(n));
    // The store's reading may be minutes old, from before packs landed: before a wish is put back for an empty store, the
    // robots' store (the landing pad is in it) is looked at again, with the map open, and the chests seen.
    const lacking = input.first ? [...new Set([...asked, ...wishes].flatMap(atZero))] : [];
    if (lacking.length) {
      const now = await labsOf(lacking);
      for (const p of lacking) if ((now?.stock?.[p] ?? 0) > 0) found[p] = now!.stock[p]!;
    }
    // Packs in store are at hand also for the lines below, not only those seen in labs, on belts and in chests.
    const have: Supply | undefined = supply && { made: supply.made, stock: { ...supply.stock } };
    for (const [p, n] of [...Object.entries(store), ...Object.entries(found)]) if (have) have.stock[p] = Math.max(have.stock[p] ?? 0, n);
    // a wish whose pack is at 0 is kept, but goes behind what was chosen
    const wanted = asked.filter((n) => !atZero(n).length), held = asked.filter((n) => atZero(n).length);
    // what a human ordered comes before this agent's own choice, also within the call
    const after = input.first && others.length ? wishes.filter((n) => !names.includes(n) && !atZero(n).length) : [], keep = input.first ? want.ordered : [];
    const r = await t.run(h, { ...input, names: input.first ? [...wanted, ...others, ...held] : names, ...(held.length && !wanted.length && !others.length ? { first: false } : {}), ...(after.length ? { after } : {}), ...(keep.length ? { keep } : {}) }, ...rest) as ToolResult & { queue?: string[]; already?: string[]; current?: { name: string } | null; packs?: Record<string, string[]> };
    const { packs = {}, ...out } = r, queue = r.queue ?? [], at = (o.now ?? Date.now)();
    const head = queue[0], put = head && (names.includes(head) || head in packs) && (input.first || !r.already?.includes(head)) ? head : undefined;
    const got = order && input.first ? queue.filter((n) => mine.includes(n) || (!others.length && n in packs)) : [];
    if (put || got.length) await o.note(put ? { name: put, at, by: mine.length && !others.includes(put) ? 'order' : 'own', ...(Object.keys(found).length ? { found } : {}) } : undefined, order && got.length ? { names: got, by: o.agent, at, order: order.id } : undefined).catch(() => {});
    const said: string[] = [];
    const ahead = after.filter((n) => queue.includes(n) && names.some((x) => queue.indexOf(x) > queue.indexOf(n)));
    if (ahead.length) said.push(`${ahead.join(', ')} stays ahead: a human ordered it.`);
    const kept = [...new Set([...held, ...(input.first ? wishes.filter((n) => !names.includes(n) && atZero(n).length) : [])])];
    for (const n of kept) said.push(`${n} is a wish that is kept, not put first while there are no ${atZero(n).map(short).join(' or ')} science packs; it comes back to first place when they are there.`);
    // refused: name one that can run
    if ((r.ok === false || ahead.length) && view && have) {
      const open = view.available.filter((x) => r.ok !== false || !names.includes(x.name));
      const can = standIn({ view: { available: open, queue }, current: '', supply: have, store: Object.assign({}, ...open.map(zeros)), now: 0, ...(labs ? { labs } : {}), queueMax: Infinity, ...(o.endless ? { endless: o.endless } : {}) });
      if (can) said.push(`${can.name} can run now.`);
    }
    const first = names.find((n) => queue.includes(n) && packs[n] && have && shortOf(packs[n]!, have, labs).length);
    if (first && have) {
      const cur = r.current?.name, runs = view?.available.find((x) => x.name === cur);
      const stands = !cur || cur === first || (!!runs && shortOf(Object.keys(runs.packs), have, labs).length > 0); // the current one waits for packs too
      const next = view && cur && stands ? standIn({ view: { available: view.available, queue }, current: cur, supply: have, now: 0, ...(labs ? { labs } : {}), wishes, queueMax: o.queueMax, keep: want.ordered, ...(o.endless ? { endless: o.endless } : {}) }) : undefined;
      said.push(lackLine(first, packs[first]!, have, { ...(labs ? { labs } : {}), ...(stands ? {} : { current: cur }), ...(next && next.name !== first ? { next: next.name } : {}) })!);
    }
    return { ...out, ...(said.length ? { note: said.join(' ') } : {}) } as ToolResult;
  };
  return reg.replace({ ...t, run });
}
