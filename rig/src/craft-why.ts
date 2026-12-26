// Why a hand craft cannot be done, in words a player would use: what is missing once the intermediates
// (circuits, gears, cables) the game crafts by itself are counted, and which of them only a machine makes.
// Pure: recipes from data/gamedata.json, the bag as the inventory shows it.
import type { Recipe } from './gamedata.ts';

export type Need = { item: string; short: number; have: number; need: number; byMachine: boolean; direct: boolean };
export type Shortfall = { short: Need[]; via: string[] };

/**
 * What a hand craft of `count` x `recipe` lacks. Bag items are used first, an intermediate the bag lacks is expanded into its own
 * ingredients when the hand can craft it (categories in `hand`), everything else is a raw need. via: the intermediates counted.
 */
export function shortfall(recipes: Record<string, Recipe>, recipe: string, count: number, bag: Map<string, number>, hand: Set<string>): Shortfall {
  const stock = new Map(bag);
  const total = new Map<string, number>(), short = new Map<string, number>(), via: string[] = [];
  const handRecipe = (item: string): Recipe | undefined => {
    const direct = recipes[item];
    const ok = (r: Recipe) => r.categories.some((c) => hand.has(c)) && !r.ingredients.some((i) => i.fluid);
    if (direct && ok(direct) && direct.results.some((p) => p.name === item)) return direct;
    return Object.values(recipes).find((r) => ok(r) && r.results.length === 1 && r.results[0]!.name === item && !r.name.includes('recycling'));
  };
  const take = (item: string, qty: number, depth: number) => {
    const have = stock.get(item) ?? 0, used = Math.min(have, qty);
    stock.set(item, have - used);
    const rest = qty - used;
    const r = depth < 6 ? handRecipe(item) : undefined;
    // every take of a raw item counts into its need, also one the bag still covers: short = need - have
    if (!r) total.set(item, (total.get(item) ?? 0) + qty);
    if (rest <= 1e-9) return;
    if (!r) { short.set(item, (short.get(item) ?? 0) + rest); return; }
    if (!via.includes(item)) via.push(item);
    const per = r.results.find((p) => p.name === item)!.amount || 1;
    const crafts = Math.ceil(rest / per - 1e-9);
    for (const ing of r.ingredients) take(ing.name, ing.amount * crafts, depth + 1);
  };
  const top = recipes[recipe];
  if (!top) return { short: [], via };
  for (const ing of top.ingredients) take(ing.name, ing.amount * count, 0);
  const made = (item: string) => !!recipes[item] && !handRecipe(item) && Object.values(recipes).some((r) => r.results.some((p) => p.name === item));
  // a raw item used at several places has its bag stock spent once: need = everything asked of it
  const out: Need[] = [...short].filter(([, s]) => s > 1e-9).map(([item, s]) => ({
    item, short: Math.ceil(s - 1e-9), have: bag.get(item) ?? 0, need: Math.ceil((total.get(item) ?? s) - 1e-9), byMachine: made(item), direct: top.ingredients.some((i) => i.name === item) && !via.some((v) => handRecipe(v)?.ingredients.some((i) => i.name === item)),
  }));
  return { short: out, via: via.filter((v) => v !== recipe) };
}

/** What a hand crafts, for the raw parts behind some of a recipe's ingredients (the character's own list comes from the game). */
export const HAND = new Set(['crafting', 'hand-crafting', 'advanced-crafting']);

/** Where a lacking item comes from, when that is worth a word. scrap: what comes out of scrap where the agent stands. */
const from = (item: string, byMachine: boolean, scrap: ReadonlySet<string>) =>
  scrap.has(item) ? '; comes out of scrap in a recycler or by hand' : byMachine ? '; made in a furnace, not by hand' : '';

/** What comes out of scrap on the planet the agent stands on: only Fulgora has it. */
export function scrapOn(recipes: Record<string, Recipe>, surface: string | undefined): Set<string> {
  return new Set(surface === 'fulgora' ? recipes['scrap-recycling']?.results.map((p) => p.name) : []);
}

/**
 * The refusal when some but not all of `count` can be made: the number that can, what is short of the recipe's own ingredients, then
 * the raw parts behind them. missing: the same by item, the recipe's ingredients first.
 */
export function partialText(recipes: Record<string, Recipe>, recipe: string, count: number, craftable: number, bag: Map<string, number>, hand: Set<string>, s: Shortfall, scrap: ReadonlySet<string> = new Set()): { why: string; fix: string; missing: Record<string, number> } {
  // a direct ingredient is short when the hand cannot cover it from the bag, ingredients tested in recipe order on shared stock
  const top = recipes[recipe], wanted = (top?.ingredients ?? []).map((i) => ({ ...i, amount: i.amount * count }));
  const lacking = (k: number) => shortfall({ ...recipes, [recipe]: { ...top!, ingredients: wanted.slice(0, k) } }, recipe, 1, bag, hand).short.reduce((a, n) => a + n.short, 0);
  let before = 0;
  const direct = wanted.flatMap((i, k) => {
    const now = lacking(k + 1), grew = now > before;
    before = now;
    const have = bag.get(i.name) ?? 0, need = Math.ceil(i.amount - 1e-9);
    return grew && need > have ? [{ item: i.name, short: need - have, have, need }] : [];
  });
  const raw = s.short.filter((n) => !direct.some((d) => d.item === n.item && d.short === n.short));
  const one = (n: { item: string; short: number; have: number; need: number }, byMachine: boolean) => `${n.short} ${n.item} (have ${n.have}, need ${n.need}${from(n.item, byMachine, scrap)})`;
  const parts = direct.map((d) => one(d, !!s.short.find((n) => n.item === d.item)?.byMachine)).join(', ');
  const listed = [parts, raw.length ? `raw parts: ${raw.map((n) => one(n, n.byMachine)).join(', ')}` : ''].filter(Boolean).join('; ');
  const get = (direct.length ? direct : raw).map((d) => `${d.short} more ${d.item}`).join(' and ');
  return {
    why: craftable > 0 ? `${craftable} of ${count} can be made now, craft count ${craftable}; short for the other ${count - craftable}: ${listed}` : `0 of ${count} can be made now; short: ${listed}`,
    fix: craftable > 0 ? `craft count ${craftable} now${get ? `, then get ${get}` : ''}` : `get ${get} first, or craft fewer`,
    missing: Object.fromEntries([...direct.map((d) => [d.item, d.short] as const), ...raw.filter((n) => !direct.some((d) => d.item === n.item)).map((n) => [n.item, n.short] as const)]),
  };
}

/** "missing for 3 inserter: 2 copper-plate (have 1, need 3 counting the electronic circuit)". */
export function missingText(recipe: string, count: number, s: Shortfall, scrap: ReadonlySet<string> = new Set()): string {
  if (!s.short.length) return `missing for ${count} ${recipe}: something in the bag is short, look at the inventory`;
  const counting = (n: Need) => (s.via.length && !n.direct ? ` counting the ${s.via.join(', ')}` : '');
  const parts = s.short.map((n) => `${n.short} ${n.item} (have ${n.have}, need ${n.need}${counting(n)}${from(n.item, n.byMachine, scrap)})`);
  return `missing for ${count} ${recipe}: ${parts.join(', ')}`;
}

/** One chest (or several) that holds some of what is short, as chest-hint.ts words it. */
export type InChests = { text: string; holds: Record<string, number> };

const RAW_SHOWN = 6;
const MAX_TEXT = 500;

/**
 * The refusal of a craft when some of what it is short of lies ready: the calls that fetch it first, then what lies ready nowhere,
 * with the raw parts behind that alone. missing: by item, as partialText gives it. store: what the robots' store holds of each, {} when
 * nothing or not known. chests: asked for what the store does not cover. note: why the store is not known. undefined: nothing to add.
 */
export function readyText(o: {
  recipes: Record<string, Recipe>; recipe: string; count: number; craftable: number; bag: Map<string, number>; missing: Record<string, number>;
  store: Record<string, number>; chests: (lacking: Record<string, number>) => InChests; note?: string; where?: string; scrap?: ReadonlySet<string>;
}): string | undefined {
  const top = (o.recipes[o.recipe]?.ingredients ?? []).flatMap((i) => {
    const need = Math.ceil(i.amount * o.count - 1e-9), have = o.bag.get(i.name) ?? 0;
    return o.missing[i.name] && need > have ? [{ item: i.name, short: Math.min(o.missing[i.name]!, need - have), have, need }] : [];
  });
  const list = top.length ? top : Object.entries(o.missing).map(([item, short]) => ({ item, short, have: o.bag.get(item) ?? 0, need: (o.bag.get(item) ?? 0) + short }));
  const inStore = list.filter((n) => (o.store[n.item] ?? 0) > 0).map((n) => ({ ...n, got: Math.min(n.short, o.store[n.item]!) }));
  const covered = (item: string) => inStore.find((n) => n.item === item)?.got ?? 0;
  const rest = Object.fromEntries(list.filter((n) => n.short > covered(n.item)).map((n) => [n.item, n.short - covered(n.item)]));
  const chests = Object.keys(rest).length ? o.chests(rest) : { text: '', holds: {} as Record<string, number> };
  // what neither covers
  const open = list.flatMap((n) => {
    const short = (rest[n.item] ?? 0) - (chests.holds[n.item] ?? 0);
    return short > 0 ? [{ ...n, short }] : [];
  });
  const note = open.length ? o.note : undefined;
  if (!inStore.length && !chests.text && !note) return undefined;
  const scrap = o.scrap ?? new Set<string>();
  // bag_request's count is what the bag shall then hold, not what is brought
  const fetch = [
    inStore.length ? `the robots' store holds ${inStore.map((n) => `${n.item} ${o.store[n.item]}`).join(', ')}: ${inStore.map((n) => `bag_request ${n.item} ${n.have + n.got}`).join(' and ')}${o.where ? ` (${o.where})` : ''}` : '',
    chests.text ? `take_from ${chests.text}` : '',
  ].filter(Boolean).join('; ');
  let raw: Need[] = [];
  if (open.length) {
    const only = { name: o.recipe, categories: [], time: 0, results: [], ingredients: open.map((n) => ({ name: n.item, amount: n.short + n.have })) };
    raw = shortfall({ ...o.recipes, [o.recipe]: only }, o.recipe, 1, o.bag, HAND).short.filter((r) => !open.some((n) => n.item === r.item));
  }
  const part = (n: { item: string; short: number; have: number; need: number }, byMachine: boolean) => `${n.short} ${n.item} (have ${n.have}, need ${n.need}${from(n.item, byMachine, scrap)})`;
  // the count to craft once the ready parts are in the bag
  const after = new Map(o.bag), add = (item: string, n: number) => after.set(item, (after.get(item) ?? 0) + n);
  for (const n of inStore) add(n.item, n.got);
  for (const [item, n] of Object.entries(chests.holds)) add(item, n);
  let can = o.count;
  while (can > o.craftable && shortfall(o.recipes, o.recipe, can, after, HAND).short.length) can--;
  const say = (shown: number) => [
    fetch ? `${fetch}${can > 0 ? `, then craft ${o.recipe} count ${can}` : ''}` : '',
    `${o.craftable} of ${o.count} can be made now`,
    note ?? '',
    open.length ? `${fetch ? 'ready nowhere' : 'short'}: ${open.map((n) => part(n, !!o.recipes[n.item]?.categories.includes('smelting'))).join(', ')}` : '',
    shown && raw.length ? `raw parts: ${raw.slice(0, shown).map((n) => part(n, n.byMachine)).join(', ')}${raw.length > shown ? ` and ${raw.length - shown} more` : ''}` : '',
  ].filter(Boolean).join('. ');
  // fewer raw parts until it is short enough; the way out stands first
  let shown = Math.min(RAW_SHOWN, raw.length);
  while (shown && say(shown).length > MAX_TEXT) shown--;
  return say(shown);
}

/** What would change the outcome of a missing-ingredients failure. */
export function missingFix(s: Shortfall): string {
  return s.short.length ? `get ${s.short.map((n) => `${n.short} more ${n.item}`).join(' and ')} first, or craft fewer` : 'look at the inventory, then craft fewer';
}

/** Where each listed recipe sits in the panel's grid (the widget's index in its table): every subgroup starts a new row, `cols` cells to a row. */
export function gridIndexes(peers: [string, string][], cols: number): number[] {
  const out: number[] = [];
  let row = 0, col = 0, last = '';
  peers.forEach(([, sub], k) => {
    if (k > 0 && sub !== last) { row++; col = 0; } else if (col >= cols) { row++; col = 0; }
    last = sub;
    out.push(row * cols + col);
    col++;
  });
  return out;
}

/** The recipe and everything the game may queue for it by itself (its ingredients, and theirs): any other queue entry after a craft click is a wrong click. */
export function queueNames(recipes: Record<string, Recipe>, recipe: string): Set<string> {
  const out = new Set<string>([recipe]);
  const walk = (name: string, depth: number) => {
    const r = recipes[name];
    if (!r || depth > 8) return;
    for (const i of r.ingredients) if (!out.has(i.name)) { out.add(i.name); walk(i.name, depth + 1); }
  };
  walk(recipe, 0);
  return out;
}

type Entry = { recipe: string; count: number };
/** How many of a recipe the queue holds. */
export const queuedOf = (q: Entry[], recipe: string): number => q.filter((e) => e.recipe === recipe).reduce((a, e) => a + e.count, 0);

/**
 * Crafts of a recipe begun so far, as far as one look shows: those in the queue plus those whose product is already in the bag
 * (`per` items a craft, 0 when unknown). A fast craft can finish before the look, so a queue that did not grow does not prove nothing
 * was crafted; finishing moves a craft from the first term to the second and leaves the sum alone. Product used up meanwhile only
 * lowers it.
 */
export const madeOf = (s: { crafting: Entry[]; inventory: { name: string; count: number }[] }, recipe: string, per: number): number =>
  queuedOf(s.crafting, recipe) + (per ? s.inventory.reduce((a, i) => a + (i.name === recipe ? i.count : 0), 0) / per : 0);

/** What a right click (craft 5) added, from the gain seen in the queue: one may be finished before the look, so 4 seen is 5. */
export const fiveGain = (seen: number): number => (seen >= 4 ? 5 : seen);

/** Recipes that gained in the queue between two looks and are not allowed: what a wrong click queued. */
export function wrongGain(before: Entry[], after: Entry[], allowed: Set<string>): { recipe: string; gained: number }[] {
  const out: { recipe: string; gained: number }[] = [];
  for (const r of new Set(after.map((e) => e.recipe))) {
    const gained = queuedOf(after, r) - queuedOf(before, r);
    if (!allowed.has(r) && gained > 0) out.push({ recipe: r, gained });
  }
  return out;
}
