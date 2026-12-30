// The science line all agents read alike: which pack of the running technology the labs lack most, and behind it the ingredient that is used
// fastest beyond what is made. Built from one record of the team (research.json, Switch.flow and Switch.run): the newest ten minutes of the
// production window anybody looked at, and what lay in store then. Pure rules; science.ts keeps the record and says the line.
import type { ProductionRow } from '../../rig/src/production.ts';

/** Made and used a minute, over ten minutes, by item. stock: the robots' store and the plain chests, only of what was asked; an item not in it is not known. */
export type TeamFlow = { tick: number; rows: Record<string, [number, number]>; stock: Record<string, number>; /** The store could not be read for this look: stock is empty until a later read. */ unread?: true };
/** The research that runs, by the newest look of anybody; no name: none. */
export type Running = { name?: string; tick: number };
export type TeamScience = { packs: Record<string, number>; tech: string; flow: TeamFlow; /** Ingredients without fluids. */ ingredients: (item: string) => string[]; /** The other planet an item is made on. */ from?: (item: string) => string | undefined };

/** A look this old does not say what is made now (the window shows ten minutes). */
export const FLOW_TICKS = 20 * 3600;
/** The labs' next minutes: what is made in them and what lies there. */
const NEXT_MIN = 10;
/** What lies there for this many minutes of the shortfall is no lack. */
const PLENTY_MIN = 30;
/** Used and made differ by less than this from one window to the next. */
const EVEN = 0.95;

const round = (n: number): string => String(n >= 10 || Number.isInteger(n) ? Math.round(n) : Math.round(n * 10) / 10);
export const flowOf = (tick: number, rows: ProductionRow[], stock: Record<string, number>): TeamFlow =>
  ({ tick, stock, rows: Object.fromEntries(rows.map((r) => [r.item, [Math.round(r.produced * 10) / 10, Math.round(r.consumed * 10) / 10]])) });

/** Every item the packs are made of, the nearest to the pack first; what another planet makes ends its branch. */
export function partsOf(packs: string[], ingredients: (item: string) => string[], from: (item: string) => string | undefined = () => undefined): string[] {
  const out = new Set<string>(packs);
  for (const i of out) if (!from(i)) for (const p of ingredients(i)) out.add(p); // a Set goes on with what is added while it is walked
  return [...out].filter((i) => !packs.includes(i));
}

const rate = (f: TeamFlow, item: string) => { const [made, used] = f.rows[item] ?? [0, 0]; return { item, made, used, stock: f.stock[item] }; };
type Rate = ReturnType<typeof rate>;
/** More is used than made, and what lies there does not last. */
const short = (r: Rate): boolean => r.made < r.used * EVEN && (r.stock ?? 0) < (r.used - r.made) * PLENTY_MIN;
const said = (r: Rate): string => `${r.item} (${round(r.made)} made, ${round(r.used)} used a minute${r.stock === undefined ? '' : `, ${round(r.stock)} in stock`})`;

/** The pack the labs lack most (step) and the ingredient behind it (part). No step: every pack lies there for the next half hour. Undefined: the technology takes no packs. */
export function teamScience(f: TeamScience): { line: string; step?: string; part?: string } | undefined {
  // used beyond made came out of a store nobody counted: so much was there at least
  const next = (r: Rate): number => (NEXT_MIN * (r.stock === undefined ? Math.max(r.made, r.used) : r.made) + (r.stock ?? 0)) / f.packs[r.item]!;
  const pack = Object.keys(f.packs).map((p) => rate(f.flow, p)).sort((a, b) => next(a) - next(b) || a.made - b.made || (a.item < b.item ? -1 : 1))[0];
  if (!pack) return undefined;
  if ((pack.stock ?? 0) >= Math.max(1, pack.used) * PLENTY_MIN) return { line: `science: for ${f.tech} every pack lies in store for the next ${PLENTY_MIN} min, least of all ${said(pack)}; when labs wait, look how the packs get to them` };
  const planet = f.from?.(pack.item), parts = planet ? [] : partsOf([pack.item], f.ingredients, f.from);
  const near = new Set(f.ingredients(pack.item)), worst = parts.map((i) => rate(f.flow, i))
    .filter((r) => short(r) || (near.has(r.item) && !r.made && !r.used && r.stock === 0)) // one nobody makes stops the pack, though nothing uses it
    .sort((a, b) => a.made / (a.used || 1) - b.made / (b.used || 1))[0];
  const away = worst && f.from?.(worst.item);
  const behind = planet ? `it comes from ${planet}, bring it by ship` : worst ? `behind it ${said(worst)}${away ? `, it comes from ${away} by ship` : ''}` : 'no part of it is used faster than made: look what its machines wait for, or add machines';
  return { step: pack.item, ...(worst ? { part: worst.item } : {}), line: `science: for ${f.tech} the labs lack most ${said(pack)}; ${behind}. All of the team read this: take a part nobody works on` };
}

/** What is used up first of what lies there: more used than made, by the minutes it lasts; without a known stock the worst gap. Packs are the science line's. */
export function runsOutNext(flow: TeamFlow): string | undefined {
  const gaps = Object.keys(flow.rows).filter((i) => !/-science-pack$/.test(i)).map((i) => rate(flow, i)).filter((r) => r.made < r.used * EVEN);
  const lasts = (r: Rate): number => (r.stock ?? Infinity) / (r.used - r.made);
  const r = gaps.sort((a, b) => (lasts(a) === lasts(b) ? 0 : lasts(a) - lasts(b)) || a.made / a.used - b.made / b.used)[0];
  return r && `${said(r)}${r.stock ? `, gone in about ${Math.max(1, Math.round(lasts(r)))} min` : ''}`;
}
