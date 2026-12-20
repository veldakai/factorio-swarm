// Why a hand craft cannot be done, in words a player would use: what is missing once the intermediates
// (circuits, gears, cables) the game crafts by itself are counted, and which of them only a machine makes.
// Pure: recipes from data/gamedata.json, the bag as the inventory shows it.
import type { Recipe } from './gamedata.ts';

export type Need = { item: string; short: number; have: number; need: number; byMachine: boolean; direct: boolean };
export type Shortfall = { short: Need[]; via: string[] };

const pretty = (s: string) => s.replace(/-/g, ' ');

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
    if (rest <= 1e-9) return;
    const r = depth < 6 ? handRecipe(item) : undefined;
    if (!r) { total.set(item, (total.get(item) ?? 0) + qty); short.set(item, (short.get(item) ?? 0) + rest); return; }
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

/** "missing for 3 inserter: 2 copper-plate (have 1, need 3 counting the electronic circuit)". */
export function missingText(recipe: string, count: number, s: Shortfall): string {
  if (!s.short.length) return `missing for ${count} ${pretty(recipe)}: something in the bag is short, look at the inventory`;
  const counting = (n: Need) => (s.via.length && !n.direct ? ` counting the ${s.via.map(pretty).join(', ')}` : '');
  const parts = s.short.map((n) => `${n.short} ${pretty(n.item)} (have ${n.have}, need ${n.need}${counting(n)}${n.byMachine ? '; made in a furnace, not by hand' : ''})`);
  return `missing for ${count} ${pretty(recipe)}: ${parts.join(', ')}`;
}

/** What would change the outcome of a missing-ingredients failure. */
export function missingFix(s: Shortfall): string {
  return s.short.length ? `get ${s.short.map((n) => `${n.short} more ${pretty(n.item)}`).join(' and ')} first, or craft fewer` : 'look at the inventory, then craft fewer';
}

/** The recipe's direct ingredients the bag cannot cover that the hand can craft, in the order to craft them: [item, how many crafts]. */
export function intermediatesToCraft(recipes: Record<string, Recipe>, recipe: string, count: number, bag: Map<string, number>, hand: Set<string>): [string, number][] {
  const top = recipes[recipe];
  if (!top) return [];
  const out: [string, number][] = [];
  for (const ing of top.ingredients) {
    const lack = ing.amount * count - (bag.get(ing.name) ?? 0);
    const r = recipes[ing.name];
    if (lack > 0 && r && !ing.fluid && r.categories.some((c) => hand.has(c)) && !r.ingredients.some((i) => i.fluid)) {
      out.push([ing.name, Math.ceil(lack / (r.results.find((p) => p.name === ing.name)?.amount || 1))]);
    }
  }
  return out;
}
