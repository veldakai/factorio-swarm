// Which technology goes first, decided without a model: what the owner ordered, among what the labs can work on now, and
// when one that waits for packs has enough of them again. Pure functions; research-duty.ts looks and acts.
import type { ResearchView, Tech } from '../../rig/src/research.ts';
import type { Tool, ToolRegistry, ToolResult } from './tools.ts';

/** The duty changes the first technology at most this often. */
export const CHANGE_MS = 3 * 60_000;
/** Packs count as enough when they feed the labs this many minutes. */
export const WORK_MIN = 5;
/** A pack made at this share of what the labs would use is enough without any lying about. */
export const FAIR = 0.75;
/** A technology that stood still is not tried again as a stand-in for this long, unless its packs suffice. */
export const STOOD_MS = 20 * 60_000;

export type Packs = Record<string, number>;
/** Packs a minute made (production window) and packs seen lying in labs, on belts and in chests. */
export type Supply = { made: Packs; stock: Packs };
/** A technology the labs stood still on: when, and for each pack it lacked what lay about then (that did not reach the labs, so only what comes later counts). */
export type Stood = { tech: Tech; at: number; had: Packs };
/** What the owner or the lead wants first, as the agent holding the order named it. */
export type Wish = { names: string[]; by: string; at: number };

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
/** Each pack is made nearly as fast as asked, or with what lies about lasts WORK_MIN. need: units a minute asked for (default: all labs at work). */
export function enough(t: Tech, s: Supply, now: number, o: { labs?: number; need?: number; stood?: Stood }): boolean {
  const need = Math.min(fullPace(t, o.labs), o.need ?? Infinity);
  return packsOf(t).every(([p, n]) => (s.made[p] ?? 0) / n >= FAIR * need || feeds({ ...t, packs: { [p]: n } }, s, now, o.stood) >= need);
}
/** The pack that feeds a technology least. */
export const scarcest = (t: Tech, s: Supply): string =>
  packsOf(t).map(([p, n]) => ({ p, per: ((s.made[p] ?? 0) + (s.stock[p] ?? 0) / WORK_MIN) / n })).sort((a, b) => a.per - b.per)[0]?.p ?? '';

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/**
 * The technologies a text names, in its order: written as the game's name (laser-weapons-damage-3) or, of the known ones, with
 * spaces. One word alone ("logistics") counts only after "research". A name after "not", "never" or "no" in the same clause does not count.
 */
export function namedIn(text: string, known: string[] = []): string[] {
  const out: string[] = [];
  const dashed = new Set(known.filter((n) => n.includes('-')).map(plain)), single = new Set(known.filter((n) => !n.includes('-')));
  for (const clause of text.split(/[.;,:\n]+/)) {
    const words = clause.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [];
    let no = false;
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!;
      if (/^(not|never|no|don|without|stop)$/.test(w)) { no = true; continue; }
      let name: string | undefined;
      for (let k = Math.min(7, words.length - i); k > 1 && !name; k--) { const s = plain(words.slice(i, i + k).join(' ')); if (dashed.has(s)) { name = s.replace(/ /g, '-'); i += k - 1; } }
      if (!name && w.includes('-')) name = w;
      if (!name && single.has(w) && words[i - 1] === 'research') name = w;
      if (name && !no && !out.includes(name)) out.push(name);
    }
  }
  return out;
}
/** An order that is about research, whether or not it names a technology. */
export const aboutResearch = (text: string, known: string[] = []): boolean => /\b(research|technolog(y|ies)|labs?)\b/i.test(text) || namedIn(text, known).some((n) => known.includes(n));

export type Choice = {
  view: Pick<ResearchView, 'available' | 'queue'>; current: string; supply: Supply; now: number;
  /** Units a minute the labs did of the current technology lately. */ pace?: number;
  labs?: number; wishes?: string[]; stood?: Record<string, Stood>;
  /** Packs that can be had, when nobody has seen inside a lab: tried when nothing better is known. */ known?: string[];
  queueMax: number;
};
/** The technology that goes first while the labs stand still on the current one; undefined: nothing can run. */
export function standIn(o: Choice): Tech | undefined {
  const cur = o.view.available.find((t) => t.name === o.current), queued = (t: Tech) => o.view.queue.includes(t.name);
  const stoodOf = (t: Tech) => { const s = o.stood?.[t.name]; return s && o.now - s.at < STOOD_MS ? s : undefined; };
  const open = o.view.available.filter((t) => t !== cur && packsOf(t).length && !(stoodOf(t) && !enough(t, o.supply, o.now, { labs: o.labs, stood: stoodOf(t) })));
  /** Share of the labs a technology keeps at work. */
  const share = (t: Tech) => Math.min(1, feeds(t, o.supply, o.now, stoodOf(t)) / fullPace(t, o.labs));
  const now = cur && o.pace ? o.pace / fullPace(cur, o.labs) : 0;
  // a trickle is no work; few packs in sight may be: not every lab is looked into
  let list = open.filter((t) => feeds(t, o.supply, o.now, stoodOf(t)) >= Math.min(1, fullPace(t, o.labs) / 2) && share(t) >= 2 * now);
  if (!list.length && o.known && cur) {
    list = open.filter((t) => Object.keys(cur.packs).some((p) => !t.packs[p]) && Object.keys(t.packs).every((p) => o.known!.includes(p)));
  }
  if (o.view.queue.length >= o.queueMax && list.some(queued)) list = list.filter(queued); // nothing is taken out of the queue for it
  const best = Math.max(0, ...list.map(share));
  const wish = (t: Tech) => { const i = o.wishes?.indexOf(t.name) ?? -1; return i >= 0 && share(t) >= FAIR * best ? i : Infinity; };
  const place = (t: Tech) => (queued(t) ? o.view.queue.indexOf(t.name) : Infinity), step = (t: Tech) => Math.round(share(t) * 4);
  const by = (a: number, b: number) => (a === b ? 0 : a - b); // Infinity - Infinity is no number
  return list.sort((a, b) => by(wish(a), wish(b)) || step(b) - step(a) || by(place(a), place(b)) || a.units - b.units)[0];
}

/** Of the technologies wanted before the current one, the first whose packs suffice now. need: the share of the labs the current one keeps at work. */
export function comesBack(targets: { tech: Tech; stood?: Stood }[], o: { supply: Supply; now: number; labs?: number; current?: Tech }): Tech | undefined {
  const c = o.current, share = c ? Math.min(1, feeds(c, o.supply, o.now) / fullPace(c, o.labs)) : 1;
  return targets.find(({ tech, stood }) => enough(tech, o.supply, o.now, { labs: o.labs, stood, ...(share > 0 ? { need: share * fullPace(tech, o.labs) } : {}) }))?.tech;
}

/** Packs of a technology that are short now: under a quarter of what the labs would use, or under one a minute. */
export const shortOf = (packs: string[], s: Supply, labs = 4): string[] => packs.filter((p) => (s.made[p] ?? 0) + (s.stock[p] ?? 0) / WORK_MIN < Math.max(1, labs / 4));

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
  const what = lack.map((p) => `${short(p)} (${Math.round(s.stock[p] ?? 0)} seen, ${Math.round((s.made[p] ?? 0) * 10) / 10} a minute made)`).join(' and ');
  const run = o.current && o.current !== name ? `${o.current} runs meanwhile` : o.next ? `when the labs stand still, ${o.next} is put first by itself and runs meanwhile` : 'nothing else is known to have its packs: the labs wait';
  return `${name} lacks science packs now: ${what}; ${run}. It comes back to first place by itself when its packs suffice.`;
}

export type WishOptions = {
  agent: string; now?: () => number;
  /** This agent's open orders. */ orders: () => Promise<string[]>;
  /** What the board wants first: names in orders and plans of humans, then the wish on record. */ wishes: (known: string[]) => Promise<string[]>;
  /** Notes what the holder of an order put first. */ note: (w: Wish) => Promise<unknown>;
  /** What this agent remembers of the technology screen. */ view: () => ResearchView | undefined;
  supply: () => Promise<Supply>; labs: () => Promise<number | undefined>;
  queueMax: number;
};
/** start_research that keeps the owner's order in front, notes it, and says which packs are lacking. What cannot be read changes nothing. */
export function withResearchWish(reg: ToolRegistry, o: WishOptions): ToolRegistry {
  const t = reg.get('start_research');
  if (!t) return reg;
  const run: Tool['run'] = async (h, input, ...rest) => {
    const names = input.names as string[], view = o.view(); // before the call: it makes the look stale, not untrue
    const known = [...new Set([...names, ...(view ? [...view.queue, ...view.available.map((x) => x.name)] : [])])];
    const wishes: string[] = await o.wishes(known).catch(() => []);
    const holds = (await o.orders().catch(() => [])).some((x) => aboutResearch(x, known)) || names.some((n) => wishes.includes(n));
    const after = input.first && !holds ? wishes : [];
    const r = await t.run(h, { ...input, ...(after.length ? { after } : {}) }, ...rest) as ToolResult & { queue?: string[]; current?: { name: string } | null; packs?: Record<string, string[]> };
    const { packs = {}, ...out } = r, queue = r.queue ?? [];
    if (input.first && holds) {
      const got = queue.filter((n) => names.includes(n) || n in packs);
      if (got.length) await o.note({ names: got, by: o.agent, at: (o.now ?? Date.now)() }).catch(() => {});
    }
    const said: string[] = [];
    const ahead = after.filter((n) => queue.includes(n) && names.some((x) => queue.indexOf(x) > queue.indexOf(n)));
    if (ahead.length) said.push(`${ahead.join(', ')} stays ahead: a human ordered it.`);
    const supply = await o.supply().catch(() => undefined), labs = await o.labs().catch(() => undefined);
    const first = names.find((n) => queue.includes(n) && packs[n] && supply && shortOf(packs[n]!, supply, labs).length);
    if (first && supply) {
      const cur = r.current?.name, runs = view?.available.find((x) => x.name === cur);
      const stands = !cur || cur === first || (!!runs && shortOf(Object.keys(runs.packs), supply, labs).length > 0); // the current one waits for packs too
      const next = view && cur && stands ? standIn({ view: { available: view.available, queue }, current: cur, supply, now: 0, ...(labs ? { labs } : {}), wishes, queueMax: o.queueMax }) : undefined;
      said.push(lackLine(first, packs[first]!, supply, { ...(labs ? { labs } : {}), ...(stands ? {} : { current: cur }), ...(next && next.name !== first ? { next: next.name } : {}) })!);
    }
    return { ...out, ...(said.length ? { note: said.join(' ') } : {}) } as ToolResult;
  };
  return reg.replace({ ...t, run });
}
