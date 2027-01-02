// plan_rate: how many machines, and how much of what, "N a minute of item X" takes. Reads the game data
// file only, like look_recipe: no game read and no gesture. What it cannot know is listed in `assumed`.
import { loadGameData, type GameData, type Machine, type Recipe } from '../../rig/src/gamedata.ts';
import { givesBack, zeroWhenMissing, type Tool } from './tools.ts';

/** With no machine given, the first of these that can run a recipe. */
const DEFAULT_MACHINES = ['assembling-machine-3', 'electric-furnace', 'chemical-plant', 'oil-refinery', 'foundry', 'electromagnetic-plant', 'biochamber', 'cryogenic-plant', 'centrifuge', 'crusher'];
/** Drawn from the ground by a pump: no recipe to walk down, whatever else can make them. */
const PUMPED = new Set(['water', 'lava']);
/** The usual route where no recipe has the item's name. Steam has several sources, so it is not walked. */
const ROUTE: Record<string, string> = { 'solid-fuel': 'solid-fuel-from-light-oil', 'uranium-235': 'uranium-processing', 'uranium-238': 'uranium-processing', ice: 'oxide-asteroid-crushing' };
const MAX_DEPTH = 6;
const MAX_STEPS = 16;

/** The recipe to walk down, or none for what is mined, pumped or gathered. */
function recipeFor(data: GameData, item: string): { recipe?: Recipe; of: number } {
  if (PUMPED.has(item) || item === 'steam') return { of: 0 };
  const makes = Object.values(data.recipes).filter((r) => !givesBack(r.name) && r.name !== 'scrap-recycling' && r.results.some((p) => p.name === item));
  const own = makes.find((r) => r.name === (ROUTE[item] ?? item));
  if (!own && Object.values(data.resources).some((r) => r.results.some((p) => p.name === item))) return { of: 0 };
  return { recipe: own ?? makes[0], of: makes.length };
}

const n1 = (n: number) => Math.round(n * 10) / 10;
const n2 = (n: number) => Math.round(n * 100) / 100;
const up = (n: number) => Math.ceil(n - 1e-6);

interface Opts { machine?: string; modules?: string; depth?: number }
/** The most characters of an answer; a wider tree loses its belt lanes first, then its second level. */
const MAX_CHARS = 1500;

export function planRate(data: GameData, item: string, perMinute: number, opts: Opts = {}): Record<string, unknown> {
  const fits = (r: Record<string, unknown>) => JSON.stringify(r).length < MAX_CHARS;
  let r = plan(data, item, perMinute, opts, true);
  if (!fits(r)) r = plan(data, item, perMinute, opts, false);
  // Only the default depth is cut: one the caller asked for is given whole.
  if (!fits(r) && !opts.depth) r = { ...plan(data, item, perMinute, { ...opts, depth: 1 }, false), cut: 'too long: 1 level only; ask for an ingredient alone, or give depth' };
  return r;
}

function plan(data: GameData, item: string, perMinute: number, opts: Opts, lanes: boolean): Record<string, unknown> {
  const known = item in data.tiers || Object.values(data.resources).some((r) => r.results.some((p) => p.name === item)) ||
    Object.values(data.recipes).some((r) => [...r.results, ...r.ingredients].some((p) => p.name === item));
  if (!known) return { ok: false, reason: 'no item or fluid of that name', fix: 'give the exact name with hyphens, for example "production-science-pack"' };
  if (!(perMinute > 0)) return { ok: false, reason: 'per_minute must be above 0' };
  const wanted = opts.machine ? data.machines[opts.machine] : undefined;
  if (opts.machine && !wanted) return { ok: false, reason: `no crafting machine "${opts.machine}"`, fix: 'an exact name like "assembling-machine-3", or "" for the default' };
  const module = opts.modules ? data.modules[opts.modules] : undefined;
  if (opts.modules && !module) return { ok: false, reason: `no module "${opts.modules}"`, fix: 'an exact name like "productivity-module-3", or "" for none' };
  const depth = Math.min(MAX_DEPTH, Math.max(1, Math.round(opts.depth || 2)));

  // The steps: everything within `depth` recipe levels of the item.
  const steps = new Map<string, Recipe>(), choices: string[] = [];
  let level = [item], omitted = 0;
  const seen = new Set(level);
  for (let d = 0; d < depth; d++) {
    const next: string[] = [];
    for (const name of level) {
      const { recipe, of } = recipeFor(data, name);
      if (!recipe) continue;
      if (steps.size >= MAX_STEPS) { omitted++; continue; }
      steps.set(name, recipe);
      if (of > 1) choices.push(`${name}: recipe ${recipe.name}, 1 of ${of}`);
      for (const p of recipe.ingredients) if (!seen.has(p.name)) { seen.add(p.name); next.push(p.name); }
    }
    level = next;
  }

  // A step is sized after every step that uses it; a ring of recipes is cut where it was met.
  const order: string[] = [], waiting = [...steps.keys()];
  while (waiting.length) {
    const i = waiting.findIndex((n) => !waiting.some((o) => o !== n && steps.get(o)!.ingredients.some((p) => p.name === n)));
    order.push(...waiting.splice(Math.max(0, i), 1));
  }

  const perLane = (belt: string) => data.belts[belt]! * 60;
  const lane = perLane('fast-transport-belt');
  const rates = `yellow ${perLane('transport-belt')}, fast ${lane}, turbo ${perLane('turbo-transport-belt')} a minute a lane`;
  const fluids = new Set(Object.values(data.recipes).flatMap((r) => [...r.results, ...r.ingredients]).filter((p) => p.fluid).map((p) => p.name));
  const flow = (name: string, rate: number) => `${name} ${n1(rate)}${fluids.has(name) ? ' fluid' : lanes ? ` (${n2(rate / lane)})` : ''}`;
  const demand = new Map<string, number>([[item, perMinute]]), lines: string[] = [], leftOut: string[] = [], defaulted = new Set<string>(), noMachine: string[] = [];
  for (const name of order) {
    const r = steps.get(name)!, rate = demand.get(name) ?? 0;
    demand.delete(name);
    const fits = (m: Machine) => m.categories.some((c) => r.categories.includes(c));
    const machine = (wanted && fits(wanted) ? wanted : undefined) ?? DEFAULT_MACHINES.map((n) => data.machines[n]).find((m) => m && fits(m)) ?? Object.values(data.machines).find(fits);
    if (machine && machine !== wanted) defaulted.add(machine.name);
    if (!machine) noMachine.push(name);
    const effect = module?.productivity ? 'productivity' : 'speed';
    const slotted = !!module && !!machine?.moduleSlots && !!machine.effects?.includes(effect) && (effect !== 'productivity' || !!r.productive);
    if (module && !slotted) leftOut.push(name);
    const bonus = Math.min(3, (r.productive || machine?.baseProductivity ? machine?.baseProductivity ?? 0 : 0) + (slotted ? machine!.moduleSlots * (module!.productivity ?? 0) : 0));
    const speed = (machine?.speed ?? 1) * Math.max(0.2, 1 + (slotted ? machine!.moduleSlots * (module!.speed ?? 0) : 0));
    // What one craft adds: a catalyst that goes in and comes out again earns no productivity.
    const into = (n: string) => r.ingredients.filter((p) => p.name === n).reduce((s, p) => s + p.amount, 0);
    const adds = (n: string) => { const out = r.results.filter((p) => p.name === n).reduce((s, p) => s + p.amount, 0); return out - into(n) + bonus * Math.max(0, out - into(n)); };
    if (!(adds(name) > 0)) { lines.push(`${name} ${n1(rate)}/min: recipe ${r.name} gains none of it, not sized`); continue; }
    const crafts = rate / adds(name), count = (crafts * r.time) / 60 / speed;
    const inputs = r.ingredients.filter((p) => p.name !== name).map((p) => {
      demand.set(p.name, (demand.get(p.name) ?? 0) + crafts * p.amount);
      return flow(p.name, crafts * p.amount);
    });
    const also = r.results.filter((p) => p.name !== name && adds(p.name) > 0).map((p) => flow(p.name, crafts * adds(p.name)));
    lines.push(`${machine ? `${up(count)}x ${machine.name} (${n2(count)})` : 'no machine'} ${flow(name, rate)}${bonus ? ` +${Math.round(bonus * 100)}% prod` : ''} <- ${inputs.join(', ')}${also.length ? `; also ${also.join(', ')}` : ''}`);
  }

  const raw: string[] = [], further: string[] = [];
  let drilled = false;
  for (const [name, rate] of demand) {
    if (recipeFor(data, name).recipe) { further.push(flow(name, rate)); continue; }
    const res = Object.values(data.resources).find((x) => x.results.some((p) => p.name === name));
    const drill = res && ['electric-mining-drill', 'big-mining-drill'].map((n) => data.drills[n]).find((d) => d?.categories.includes(res.category));
    if (!drill) { raw.push(`${flow(name, rate)}: source not sized`); continue; }
    const each = (60 * drill.speed * res.results.find((p) => p.name === name)!.amount) / res.time;
    drilled = true;
    raw.push(`${flow(name, rate)}: ${up(rate / each)}x ${drill.name} (${n2(rate / each)})${res.fluid ? `, needs ${res.fluid.name}` : ''}`);
  }

  const a3 = data.machines['assembling-machine-3']!, a2 = data.machines['assembling-machine-2']!;
  const assumed = [
    ...(defaulted.has(a3.name) ? [`ASSUMED ${a3.name}: give machine if yours differ (${a2.name} needs ${n2(a3.speed / a2.speed)}x as many)`] : []),
    'research productivity (recipe, mining) not read: counted 0',
    lanes ? `(x) after an item = lanes of fast belt; ${rates}` : `belt lanes left out for length: ${rates}`,
    'unlocked belts and machines not read',
    'normal quality, no beacons',
    ...(defaulted.size ? [`machine picked by me: ${[...defaulted].join(', ')}`] : []),
    ...(module ? [`${opts.modules} in every slot${leftOut.length ? `, not in: ${leftOut.join(', ')}` : ''}`] : []),
    ...(choices.length ? [choices.join('; ')] : []),
    ...(drilled ? ['drills without modules'] : []),
    ...(noMachine.length ? [`no machine known for: ${noMachine.join(', ')}`] : []),
    ...(omitted ? [`${omitted} more step(s) not walked: ask for one of them alone`] : []),
  ];
  return { ok: true, per_minute: perMinute, item, steps: lines, ...(raw.length ? { raw } : {}), ...(further.length ? { not_expanded: further.join(', ') } : {}), assumed };
}

export function planRateTool(): Tool {
  return {
    name: 'plan_rate',
    description:
      'Work out what making N a minute of an item takes, before you build or scale: per step the machines (rounded up, exact in brackets), inputs and belt lanes, drills for ores, and what it assumed or could not read. ' +
      'machine: the one to use where it fits ("" = default). modules: one module name for every slot ("" = none). depth: recipe levels to walk down (0 = 2). From game data: no gesture, no walking.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['item', 'per_minute', 'machine', 'modules', 'depth'],
      properties: {
        item: { type: 'string', description: 'Exact item or fluid name, for example "production-science-pack".' },
        per_minute: { type: 'number', description: 'How many a minute.' },
        machine: zeroWhenMissing({ type: 'string', description: 'For example "assembling-machine-2"; "" for the default.' }),
        modules: zeroWhenMissing({ type: 'string', description: 'For example "productivity-module-3"; "" for none.' }),
        depth: zeroWhenMissing({ type: 'integer', description: 'Recipe levels, 1 to 6; 0 for 2.' }),
      },
    },
    effect: 'read',
    async run(_h, i) {
      return planRate(loadGameData(), String(i.item), Number(i.per_minute), { machine: i.machine as string | undefined, modules: i.modules as string | undefined, depth: i.depth as number | undefined }) as Awaited<ReturnType<Tool['run']>>;
    },
  };
}
