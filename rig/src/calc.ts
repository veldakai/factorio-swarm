// Production calculator: from a target rate to recipes, machines, raw inputs, miners, belts,
// power and a build order, using only the game's own data (see gamedata.ts). Pure code.
import type { Drill, GameData, Machine, Recipe } from './gamedata.ts';

export class CalcError extends Error {}

export interface Options {
  /** Preset ('burner' | 'basic' | 'electric') or machine overrides by recipe category or resource category. */
  machines?: string | Record<string, string>;
  fuel?: string; // default coal
  prefer?: Record<string, string>; // item -> recipe that makes it, when several do
  raw?: string[]; // items treated as leaves although a recipe makes them
  belt?: string; // default transport-belt
}

export interface Step {
  recipe: string;
  machine: string;
  runsPerMin: number;
  machinesExact: number;
  machines: number;
  watts: number; // at the exact load
  inputs: { item: string; perMin: number; lanes?: number; pipeFlowPerSecond?: number }[]; // lanes for items, pipe flow for fluids
  outputs: { item: string; perMin: number; surplus: number }[];
}
export interface Miner { resource: string; item: string; machine: string; perMin: number; exact: number; count: number; fluid?: boolean }
export interface PowerPlant { electricWatts: number; electricRatedWatts: number; engines: number; boilers: number; pumps: number }
export interface Plan {
  targets: Record<string, number>;
  items: Record<string, { perMin: number; recipe: string | null }>;
  steps: Step[]; // consumers first
  raw: Record<string, number>;
  fluids: string[]; // raw inputs that travel by pipe, not belt
  miners: Miner[];
  waterPumps: number;
  belt: { name: string; lanePerSecond: number };
  power: PowerPlant;
  fuel: { item: string; perMin: number; watts: number };
  build: { kind: 'power' | 'extract' | 'recipe'; name: string; machine: string; count: number }[]; // dependency order
}

const PRESETS: Record<string, string[]> = {
  burner: ['stone-furnace', 'burner-mining-drill', 'assembling-machine-1'],
  basic: ['steel-furnace', 'electric-mining-drill', 'assembling-machine-2'],
  electric: ['electric-furnace', 'electric-mining-drill', 'assembling-machine-3', 'assembling-machine-2'],
};

function preferred<T extends { name: string; speed: number }>(pool: Record<string, T>, ok: (t: T) => boolean, key: string, opts: Options): T {
  const m = opts.machines;
  const forced = typeof m === 'object' ? m[key] : undefined;
  if (forced) {
    const t = pool[forced];
    if (!t || !ok(t)) throw new CalcError(`${forced} cannot do ${key}`);
    return t;
  }
  const list = typeof m === 'string' ? PRESETS[m] : undefined;
  if (typeof m === 'string' && !list) throw new CalcError(`unknown machine preset ${m} (burner, basic, electric)`);
  for (const name of list ?? []) { const t = pool[name]; if (t && ok(t)) return t; }
  const all = Object.values(pool).filter(ok).sort((a, b) => a.speed - b.speed || a.name.localeCompare(b.name));
  if (!all[0]) throw new CalcError(`no machine can do ${key}`);
  return all[0];
}

function recipeMachine(data: GameData, r: Recipe, opts: Options): Machine {
  let err: unknown;
  for (const c of r.categories) {
    try { return preferred(data.machines, (m) => m.categories.includes(c), c, opts); } catch (e) { err = e; }
  }
  throw err ?? new CalcError(`recipe ${r.name} has no category`);
}

/** A drill for the resource category; a resource that needs a fluid (acid) needs a drill with a fluid input. */
function drillFor(data: GameData, category: string, needsFluid: boolean, opts: Options): Drill {
  return preferred(data.drills, (d) => d.categories.includes(category) && (!needsFluid || d.fluidInput), category, opts);
}

/** Recipes that are not production routes: recycling and barrelling fluids. */
const sideRoute = (r: Recipe) => r.categories.some((c) => c === 'recycling' || c === 'recycling-or-hand-crafting') || [...r.ingredients, ...r.results].some((p) => p.name === 'barrel');

const makesOf = (r: Recipe, item: string) =>
  r.results.filter((p) => p.name === item).reduce((x, p) => x + p.amount, 0) - r.ingredients.filter((p) => p.name === item).reduce((x, p) => x + p.amount, 0);

/** Can anything supply the item: a resource, water, a listed raw item or some recipe? */
function obtainable(data: GameData, item: string, opts: Options): boolean {
  return item === 'water' || !!opts.raw?.includes(item) || Object.values(data.resources).some((x) => x.results.some((p) => p.name === item)) ||
    Object.values(data.recipes).some((r) => !sideRoute(r) && makesOf(r, item) > 0);
}

function chooseRecipe(data: GameData, item: string, opts: Options): Recipe {
  const forced = opts.prefer?.[item];
  if (forced) {
    const r = data.recipes[forced];
    if (!r || !r.results.some((p) => p.name === item)) throw new CalcError(`recipe ${forced} does not make ${item}`);
    return r;
  }
  let all = Object.values(data.recipes).filter((r) => makesOf(r, item) > 0 && !sideRoute(r));
  if (all.length > 1) {
    // Recipes with an ingredient nothing can supply are dead ends (fuel cell reprocessing needs reactor output).
    const live = all.filter((r) => r.ingredients.every((i) => obtainable(data, i.name, opts)));
    if (live.length) all = live;
  }
  if (all.length === 1) return all[0]!;
  const same = all.find((r) => r.name === item);
  if (same) return same;
  const main = all.filter((r) => (r.mainProduct ?? r.results[0]?.name) === item);
  if (main.length === 1) return main[0]!;
  if (all.length === 0) {
    const from = data.burnt[item];
    if (from) throw new CalcError(`recipe loop not solved: ${item} only comes from burning ${from} in a reactor: a loop through the game, not solved`);
    throw new CalcError(`nothing makes ${item}; list it under raw`);
  }
  throw new CalcError(`several recipes make ${item}: ${all.map((r) => r.name).sort().join(', ')}; choose with prefer`);
}

const EPS = 1e-9;
const net = (list: { name: string; amount: number }[], other: { name: string; amount: number }[]) =>
  list.map((p) => ({ name: p.name, amount: p.amount - (other.find((o) => o.name === p.name)?.amount ?? 0) }));

interface Core {
  need: Record<string, number>;
  steps: Step[];
  recipeOf: Record<string, string | null>;
  raw: Record<string, number>;
  miners: Miner[];
  extraFluids: Record<string, number>;
  electricLoad: number; electricRated: number; fuelLoad: number; // watts
}

function solve(data: GameData, demand: Record<string, number>, opts: Options, rawSet: Set<string>, laneCap: number): Core {
  const isRaw = (i: string) => rawSet.has(i) && !opts.prefer?.[i];
  const recipeOf: Record<string, string | null> = {};
  const order: string[] = []; // recipe names, postorder
  const state: Record<string, 1 | 2> = {};
  const path: string[] = [];
  const visit = (item: string) => {
    if (item in recipeOf) { /* resolved */ } else recipeOf[item] = isRaw(item) ? null : chooseRecipe(data, item, opts).name;
    const rn = recipeOf[item];
    if (!rn) return;
    if (state[rn] === 2) return;
    if (state[rn] === 1) throw new CalcError(`recipe loop not solved: ${[...path.slice(path.indexOf(rn)), rn].join(' -> ')}; make an item raw or prefer another recipe`);
    state[rn] = 1; path.push(rn);
    const r = data.recipes[rn]!;
    for (const i of net(r.ingredients, r.results)) if (i.amount > EPS) visit(i.name);
    path.pop(); state[rn] = 2; order.push(rn);
  };
  for (const item of Object.keys(demand)) visit(item);
  const topo = order.reverse(); // consumers first

  const need: Record<string, number> = { ...demand };
  const steps: Step[] = [];
  let electricLoad = 0, electricRated = 0, fuelLoad = 0;
  for (const rn of topo) {
    const r = data.recipes[rn]!;
    const outs = net(r.results, r.ingredients);
    let runs = 0;
    for (const o of outs) {
      if ((need[o.name] ?? 0) > EPS && recipeOf[o.name] === rn) {
        if (o.amount <= EPS) throw new CalcError(`recipe loop not solved: ${rn} consumes as much ${o.name} as it makes`);
        runs = Math.max(runs, need[o.name]! / o.amount);
      }
    }
    if (runs <= 0) continue;
    const mach = recipeMachine(data, r, opts);
    const exact = (runs / 60) * r.time / mach.speed;
    const inputs = net(r.ingredients, r.results).filter((i) => i.amount > EPS).map((i) => {
      const perMin = i.amount * runs;
      need[i.name] = (need[i.name] ?? 0) + perMin;
      const fluid = r.ingredients.find((p) => p.name === i.name)?.fluid;
      return fluid ? { item: i.name, perMin, pipeFlowPerSecond: perMin / 60 } : { item: i.name, perMin, lanes: perMin / 60 / laneCap };
    });
    const watts = exact * mach.watts;
    const rated = Math.ceil(exact - EPS) * mach.watts;
    if (mach.source === 'burner') fuelLoad += watts; else if (mach.source === 'electric') { electricLoad += watts; electricRated += rated; }
    steps.push({
      recipe: rn, machine: mach.name, runsPerMin: runs, machinesExact: exact, machines: Math.ceil(exact - EPS), watts, inputs,
      outputs: r.results.map((p) => ({ item: p.name, perMin: p.amount * runs, surplus: Math.max(0, p.amount * runs - (need[p.name] ?? 0)) })),
    });
  }
  // Raw leaves and what extracts them.
  const raw: Record<string, number> = {};
  const miners: Miner[] = [];
  const extraFluids: Record<string, number> = {};
  for (const item of Object.keys(need).sort()) {
    if (!isRaw(item) || need[item]! <= EPS) continue;
    raw[item] = need[item]!;
    const res = Object.values(data.resources).find((x) => x.results.some((p) => p.name === item));
    if (!res) continue; // water is handled by pumps; anything else comes from outside the plan
    const out = res.results.find((p) => p.name === item)!;
    const d = drillFor(data, res.category, !!res.fluid, opts);
    const per = (60 * d.speed / res.time) * out.amount;
    const exact = need[item]! / per;
    miners.push({ resource: res.name, item, machine: d.name, perMin: need[item]!, exact, count: Math.ceil(exact - EPS), fluid: out.fluid });
    const w = exact * d.watts;
    if (d.source === 'burner') fuelLoad += w; else if (d.source === 'electric') { electricLoad += w; electricRated += Math.ceil(exact - EPS) * d.watts; }
    if (res.fluid) extraFluids[res.fluid.name] = (need[item]! / out.amount) * res.fluid.amount;
  }
  return { need, steps, recipeOf, raw, miners, extraFluids, electricLoad, electricRated, fuelLoad };
}

/** Derives everything needed to make the targets (items per minute). */
export function plan(data: GameData, targets: Record<string, number>, opts: Options = {}): Plan {
  if (!Object.keys(targets).length) throw new CalcError('no target');
  for (const [i, r] of Object.entries(targets)) if (!(r > 0)) throw new CalcError(`rate of ${i} must be positive`);
  const belt = opts.belt ?? 'transport-belt';
  const lane = data.belts[belt];
  if (!lane) throw new CalcError(`unknown belt ${belt}`);
  const fuelItem = opts.fuel ?? 'coal';
  const fuel = data.fuels[fuelItem];
  if (!fuel) throw new CalcError(`${fuelItem} is not a fuel`);
  const rawSet = new Set<string>(opts.raw ?? []);
  // Resource outputs are raw, except a fluid some recipe makes (sulfuric acid is made, not pumped from a geyser).
  for (const r of Object.values(data.resources)) {
    for (const p of r.results) if (!p.fluid || !Object.values(data.recipes).some((x) => !sideRoute(x) && makesOf(x, p.name) > 0)) rawSet.add(p.name);
  }
  rawSet.add('water');
  const pw = data.power;
  let extras: Record<string, number> = {};
  let core!: Core;
  let boilerW = 0;
  for (let i = 0; i < 50; i++) {
    core = solve(data, sum(targets, extras), opts, rawSet, lane);
    boilerW = core.electricLoad / pw.boiler.effectivity;
    const fuelW = core.fuelLoad + boilerW;
    const next: Record<string, number> = { ...core.extraFluids };
    if (fuelW > 0) next[fuelItem] = (fuelW * 60) / fuel.joules;
    const keys = new Set([...Object.keys(next), ...Object.keys(extras)]);
    const done = [...keys].every((k) => Math.abs((next[k] ?? 0) - (extras[k] ?? 0)) <= 1e-9 * Math.max(1, next[k] ?? 0));
    extras = next;
    if (done) break;
    if (i === 49) throw new CalcError('fuel and fluid demand of the plan does not converge');
  }
  const engines = Math.ceil(core.electricRated / pw.engine.watts - EPS);
  const boilers = Math.ceil((engines * pw.engine.steamPerSecond) / pw.boiler.steamPerSecond - EPS);
  const steamPumps = Math.ceil((boilers * pw.boiler.steamPerSecond) / pw.pump.perSecond - EPS);
  const waterPumps = core.raw.water ? Math.ceil(core.raw.water / 60 / pw.pump.perSecond - EPS) : 0;
  const power: PowerPlant = { electricWatts: core.electricLoad, electricRatedWatts: core.electricRated, engines, boilers, pumps: steamPumps };
  const fuelWatts = core.fuelLoad + boilerW;
  const build: Plan['build'] = [];
  if (engines > 0) {
    build.push({ kind: 'power', name: 'offshore pump', machine: pw.pump.name, count: steamPumps });
    build.push({ kind: 'power', name: 'boiler', machine: pw.boiler.name, count: boilers });
    build.push({ kind: 'power', name: 'steam engine', machine: pw.engine.name, count: engines });
  }
  if (waterPumps) build.push({ kind: 'extract', name: 'water', machine: pw.pump.name, count: waterPumps });
  for (const m of core.miners) build.push({ kind: 'extract', name: m.item, machine: m.machine, count: m.count });
  for (const s of [...core.steps].reverse()) build.push({ kind: 'recipe', name: s.recipe, machine: s.machine, count: s.machines });
  const items: Plan['items'] = {};
  for (const [item, perMin] of Object.entries(core.need)) items[item] = { perMin, recipe: core.recipeOf[item] ?? null };
  return {
    targets, items, steps: core.steps, raw: core.raw, fluids: [...fluidNames(data)].filter((n) => n in core.raw).sort(), miners: core.miners, waterPumps, belt: { name: belt, lanePerSecond: lane },
    power, fuel: { item: fuelItem, perMin: (fuelWatts * 60) / fuel.joules, watts: fuelWatts }, build,
  };
}

function fluidNames(data: GameData): Set<string> {
  const s = new Set<string>(['water']);
  for (const r of Object.values(data.recipes)) for (const p of [...r.ingredients, ...r.results]) if (p.fluid) s.add(p.name);
  for (const r of Object.values(data.resources)) for (const p of r.results) if (p.fluid) s.add(p.name);
  return s;
}

function sum(a: Record<string, number>, b: Record<string, number>): Record<string, number> {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v;
  return out;
}

export interface GapRow { item: string; required: number; measured: number | null; short: boolean }
export interface Bottleneck { item: string; shortfall: number; fraction: number } // per minute; share of the requirement missing
export interface Gap {
  rows: GapRow[];
  /** Short items whose own inputs are all measured and fine, worst (largest share missing) first. */
  bottlenecks: Bottleneck[];
  /** Inputs of short items that were never measured: measure these before blaming the item. */
  unmeasured: string[];
}

/** Required versus measured per item (items per minute) and the short items whose own inputs are fine. */
export function gap(p: Plan, measured: Record<string, number>, tolerance = 0.05): Gap {
  const stepOf = new Map<string, Step>();
  for (const s of p.steps) for (const o of s.outputs) if (p.items[o.item]?.recipe === s.recipe) stepOf.set(o.item, s);
  const short = (item: string) => {
    const m = measured[item];
    return m !== undefined && m < p.items[item]!.perMin * (1 - tolerance);
  };
  const rows: GapRow[] = Object.entries(p.items).map(([item, v]) => ({ item, required: v.perMin, measured: measured[item] ?? null, short: short(item) }));
  const t = traceShort(Object.keys(p.targets), (item) => (stepOf.get(item)?.inputs ?? []).map((i) => i.item), (item) => (measured[item] === undefined ? undefined : short(item)));
  const found = t.roots.map((item): Bottleneck => { const required = p.items[item]!.perMin; return { item, shortfall: required - measured[item]!, fraction: 1 - measured[item]! / required }; });
  found.sort((x, y) => y.fraction - x.fraction || x.item.localeCompare(y.item));
  return { rows, bottlenecks: found, unmeasured: t.unmeasured.sort() };
}

/** From items that are short up the recipes: roots are short while nothing they are made from is; unmeasured are inputs of a short item for which
 *  short() has no answer (undefined): look at those before blaming the item. */
export function traceShort(from: string[], inputsOf: (item: string) => string[], short: (item: string) => boolean | undefined): { roots: string[]; unmeasured: string[] } {
  const seen = new Set<string>(), roots: string[] = [], unmeasured = new Set<string>();
  const walk = (item: string) => {
    if (seen.has(item) || !short(item)) return;
    seen.add(item);
    const inputs = inputsOf(item), shortIn = inputs.filter(short), blind = inputs.filter((i) => short(i) === undefined);
    for (const i of shortIn) walk(i);
    for (const i of blind) unmeasured.add(i);
    if (!shortIn.length && !blind.length) roots.push(item);
  };
  for (const i of from) walk(i);
  return { roots, unmeasured: [...unmeasured] };
}

export interface TechCost { techs: string[]; packs: Record<string, number>; labSeconds: number }

/** Packs and lab time for one technology, or for it and every prerequisite (upTo). */
export function techCost(data: GameData, name: string, upTo = false): TechCost {
  if (!data.techs[name]) throw new CalcError(`unknown technology ${name}`);
  const seen = new Set<string>();
  const order: string[] = [];
  const visit = (n: string) => {
    if (seen.has(n)) return;
    seen.add(n);
    const t = data.techs[n];
    if (!t) throw new CalcError(`unknown technology ${n}`);
    if (upTo) for (const p of t.prerequisites) visit(p);
    order.push(n);
  };
  visit(name);
  const packs: Record<string, number> = {};
  let labSeconds = 0;
  for (const n of order) {
    const t = data.techs[n]!;
    if (t.trigger) continue;
    if (t.count === null) throw new CalcError(`${n} costs by formula (infinite research); not supported`);
    for (const [pack, k] of t.packs) packs[pack] = (packs[pack] ?? 0) + k * t.count;
    labSeconds += t.count * t.time;
  }
  return { techs: order, packs, labSeconds };
}

const f = (x: number) => (Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(2).replace(/\.?0+$/, ''));
const kw = (w: number) => (w >= 1e6 ? f(w / 1e6) + ' MW' : f(w / 1e3) + ' kW');

/** A readable table. */
export function formatPlan(p: Plan): string {
  const L: string[] = [];
  L.push('Goal: ' + Object.entries(p.targets).map(([i, r]) => `${f(r)} ${i}/min`).join(', '));
  L.push('', 'Recipes (consumers first)', 'recipe | machine | machines (exact) | runs/min | power');
  for (const s of p.steps) L.push(`${s.recipe} | ${s.machine} | ${s.machines} (${f(s.machinesExact)}) | ${f(s.runsPerMin)} | ${kw(s.watts)}`);
  L.push('', 'Raw inputs per minute');
  for (const [i, r] of Object.entries(p.raw)) L.push(p.fluids.includes(i) ? `${i}: ${f(r)} (pipe, ${f(r / 60)}/s)` : `${i}: ${f(r)} (${f(r / 60 / p.belt.lanePerSecond)} lanes of ${p.belt.name})`);
  L.push('', 'Extraction');
  for (const m of p.miners) L.push(`${m.machine} on ${m.resource}: ${m.count} (exact ${f(m.exact)})`);
  if (p.waterPumps) L.push(`offshore-pump on water: ${p.waterPumps}`);
  L.push('', 'Belts: lanes per ingredient link');
  for (const s of p.steps) for (const i of s.inputs) L.push(i.lanes !== undefined ? `${i.item} -> ${s.recipe}: ${f(i.perMin)}/min, ${f(i.lanes)} lanes` : `${i.item} -> ${s.recipe}: pipe, ${f(i.pipeFlowPerSecond!)}/s`);
  L.push('', `Power: electric ${kw(p.power.electricWatts)} load (${kw(p.power.electricRatedWatts)} rated), burner machines and boilers ${kw(p.fuel.watts)} = ${f(p.fuel.perMin)} ${p.fuel.item}/min`);
  if (p.power.engines) L.push(`Plant: ${p.power.pumps} offshore pump, ${p.power.boilers} boilers, ${p.power.engines} steam engines`);
  L.push('', 'Build order');
  p.build.forEach((b, i) => L.push(`${i + 1}. ${b.count} x ${b.machine} (${b.name})`));
  return L.join('\n');
}
