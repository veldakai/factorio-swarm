// Game data for the calculator: the game's own data.raw dump (--dump-data), reduced to what
// production maths needs, stored sorted and versioned in data/gamedata.json.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { BIN, ROOT, RUNTIME, ensureDataDir } from './paths.ts';

export interface Product { name: string; amount: number; fluid?: boolean }
export interface Recipe { name: string; categories: string[]; time: number; ingredients: Product[]; results: Product[]; mainProduct?: string; /** Productivity modules may be used (allow_productivity). */ productive?: true }
export interface Machine { name: string; speed: number; categories: string[]; watts: number; source: string; fuelCategories: string[]; moduleSlots: number; /** Productivity the machine has by itself (foundry and the like). */ baseProductivity?: number; /** Module effects it takes. */ effects?: string[] }
export interface Drill { name: string; speed: number; categories: string[]; watts: number; source: string; fuelCategories: string[]; fluidInput: boolean }
export interface Resource { name: string; category: string; time: number; results: Product[]; fluid?: Product; infinite: boolean }
export interface Tech { name: string; count: number | null; time: number; packs: [string, number][]; prerequisites: string[]; trigger: boolean; /** The items its recipes make, when a player can use them as they are (GameData.tiers). */ gives?: string[] }
/** An item that is placed, worn, put into a slot, thrown or fired, with what tells a better one of its kind: what the tooltip shows. */
export interface Tier {
  name: string; use: 'build' | 'module' | 'gear' | 'capsule' | 'ammo' | 'gun';
  /** Kind of thing: only one of the same kind is a better one. */ type: string;
  /** What the kind is compared by: speed, items a second, tiles; and its name. */ rate?: number; by?: string;
  /** The game swaps one for another of the same group and size where it stands. */ group?: string; size?: string;
  /** What the game itself names as the next one (next_upgrade). */ next?: string;
  /** What it works on (recipe or ore categories): a better one does all of it. */ does?: string[];
  /** Reach of its wires. */ wire?: number;
  /** A turret that has to be loaded. */ ammo?: true;
  /** It burns fuel. */ burns?: true;
}
export interface Power {
  engine: { name: string; steamPerSecond: number; watts: number };
  boiler: { name: string; watts: number; steamPerSecond: number; fuelCategories: string[]; effectivity: number };
  pump: { name: string; perSecond: number };
}
export interface GameData {
  version: string;
  recipes: Record<string, Recipe>;
  machines: Record<string, Machine>;
  drills: Record<string, Drill>;
  resources: Record<string, Resource>;
  fuels: Record<string, { joules: number; category: string }>;
  burnt: Record<string, string>; // burnt result item -> the fuel item that leaves it (reactor cycle)
  belts: Record<string, number>; // items per second per lane
  labs: Record<string, { speed: number; watts: number; inputs: string[] }>;
  techs: Record<string, Tech>;
  /** By item name. */
  tiers: Record<string, Tier>;
  power: Power;
  /** Module effects as fractions, at normal quality. */
  modules: Record<string, { speed?: number; productivity?: number }>;
}

type Raw = Record<string, any>;
const arr = (x: unknown): any[] => (Array.isArray(x) ? x : []);
const UNITS: Record<string, number> = { '': 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12 };

/** "1.8MW" or "4MJ" to watts or joules. */
export function energy(s: unknown): number {
  if (typeof s === 'number') return s;
  const m = /^\s*([0-9.]+)\s*([kKMGT]?)[WJ]?\s*$/.exec(String(s ?? ''));
  return m ? Number(m[1]) * UNITS[m[2]!]! : 0;
}

const sortKeys = <T>(o: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]!]));

function products(list: unknown, defaultType = 'item'): Product[] {
  return arr(list).map((p: Raw) => {
    // Expected amount per craft: plain, independent or shared (a slice min..max of one roll) probability.
    const sp = p.shared_probability;
    const chance = p.probability ?? p.independent_probability ?? (sp ? sp.max - sp.min : 1);
    const amount = (p.amount ?? ((p.amount_min ?? 0) + (p.amount_max ?? 0)) / 2) * chance;
    const out: Product = { name: p.name, amount };
    if ((p.type ?? defaultType) === 'fluid') out.fluid = true;
    return out;
  });
}

function source(es: Raw | undefined): { source: string; fuelCategories: string[] } {
  const type = es?.type ?? 'electric';
  const fuelCategories = type === 'burner' ? (es?.fuel_categories ?? (es?.fuel_category ? [es.fuel_category] : ['chemical'])) : [];
  return { source: type, fuelCategories };
}

/** What the things of a prototype type are compared by, as the tooltip shows it. */
const RATES: [RegExp, string, (p: Raw) => number | undefined][] = [
  [/^(assembling-machine|furnace|rocket-silo)$/, 'speed', (p) => p.crafting_speed],
  [/^mining-drill$/, 'speed', (p) => p.mining_speed],
  [/^(transport-belt|underground-belt|splitter)$/, 'items a second', (p) => p.speed * 480],
  [/^inserter$/, 'degrees a second', (p) => p.rotation_speed * 360 * 60],
  [/^lab$/, 'speed', (p) => p.researching_speed ?? 1],
  [/^electric-pole$/, 'tiles of supply to each side', (p) => p.supply_area_distance],
  [/^container$/, 'slots', (p) => p.inventory_size],
  [/^turret$/, 'tiles of range', (p) => p.attack_parameters?.range],
];

/** The items a player uses as they are. Hidden ones and plain ingredients are left out. */
function tiersOf(raw: Raw): Record<string, Tier> {
  const entities = new Map<string, Raw>(), gear = new Map<string, Raw>(), out: Record<string, Tier> = {};
  for (const [type, group] of Object.entries<Raw>(raw)) {
    if (!group || typeof group !== 'object') continue;
    for (const p of Object.values<Raw>(group)) if (p?.collision_box && p.minable) entities.set(p.name, p); else if (type.endsWith('-equipment')) gear.set(p.name, p);
  }
  for (const group of Object.values<Raw>(raw)) for (const i of Object.values<Raw>(group ?? {})) {
    if (!i?.stack_size || i.hidden || i.parameter) continue;
    const e = entities.get(i.place_result), worn = i.type === 'armor' || i.place_as_equipment_result;
    if (e) {
      const type = /^(ammo|electric)-turret$/.test(e.type) ? 'turret' : e.type, r = RATES.find(([t]) => t.test(type)), rate = r?.[2](e), does = e.crafting_categories ?? e.resource_categories, [[x1, y1], [x2, y2]] = e.collision_box;
      out[i.name] = { name: i.name, use: 'build', type, ...(rate === undefined ? {} : { rate: Math.round(rate * 100) / 100, by: r![1] }), ...(e.fast_replaceable_group ? { group: e.fast_replaceable_group } : {}),
        size: `${Math.ceil(x2 - x1)}x${Math.ceil(y2 - y1)}`, ...(e.next_upgrade ? { next: e.next_upgrade } : {}), ...(does ? { does: [...does] } : {}), ...(e.maximum_wire_distance ? { wire: e.maximum_wire_distance } : {}), ...(e.type === 'ammo-turret' ? { ammo: true as const } : {}), ...(e.energy_source?.type === 'burner' ? { burns: true as const } : {}) };
    } else if (i.type === 'module') out[i.name] = { name: i.name, use: 'module', type: i.category, rate: i.tier, by: 'tier' };
    else if (worn) out[i.name] = { name: i.name, use: 'gear', type: i.type === 'armor' ? 'armor' : gear.get(i.place_as_equipment_result)?.type ?? 'equipment' };
    else if (i.type === 'capsule' || i.type === 'ammo' || i.type === 'gun') out[i.name] = { name: i.name, use: i.type, type: i.ammo_category ?? i.type };
  }
  return out;
}

/** Reduces a parsed data.raw dump. */
export function reduce(raw: Raw, version: string): GameData {
  const recipes: Record<string, Recipe> = {};
  for (const r of Object.values<Raw>(raw.recipe ?? {})) {
    if (r.parameter) continue;
    const categories = [...new Set<string>([...(r.category ? [r.category] : arr(r.categories).length ? [] : ['crafting']), ...arr(r.categories)])];
    const rec: Recipe = { name: r.name, categories, time: r.energy_required ?? 0.5, ingredients: products(r.ingredients), results: products(r.results) };
    if (r.main_product) rec.mainProduct = r.main_product;
    if (r.allow_productivity) rec.productive = true;
    recipes[r.name] = rec;
  }
  const machines: Record<string, Machine> = {};
  for (const type of ['assembling-machine', 'furnace', 'rocket-silo']) {
    for (const m of Object.values<Raw>(raw[type] ?? {})) {
      if (!arr(m.crafting_categories).length) continue;
      machines[m.name] = { name: m.name, speed: m.crafting_speed ?? 1, categories: [...m.crafting_categories], watts: energy(m.energy_usage), moduleSlots: m.module_slots ?? 0, ...source(m.energy_source) };
      const base = m.effect_receiver?.base_effect?.productivity;
      if (base) machines[m.name]!.baseProductivity = base;
      if (arr(m.allowed_effects).length) machines[m.name]!.effects = [...m.allowed_effects];
    }
  }
  const drills: Record<string, Drill> = {};
  for (const d of Object.values<Raw>(raw['mining-drill'] ?? {})) {
    drills[d.name] = { name: d.name, speed: d.mining_speed, categories: [...d.resource_categories], watts: energy(d.energy_usage), fluidInput: !!d.input_fluid_box, ...source(d.energy_source) };
  }
  const resources: Record<string, Resource> = {};
  for (const r of Object.values<Raw>(raw.resource ?? {})) {
    const mt = r.minable;
    if (!mt) continue;
    const results = mt.results ? products(mt.results) : [{ name: mt.result, amount: mt.count ?? 1 }];
    const res: Resource = { name: r.name, category: r.category ?? 'basic-solid', time: mt.mining_time ?? 1, results, infinite: !!r.infinite };
    if (mt.required_fluid) res.fluid = { name: mt.required_fluid, amount: mt.fluid_amount ?? 0, fluid: true };
    resources[r.name] = res;
  }
  const fuels: GameData['fuels'] = {};
  for (const [kind, group] of Object.entries<Raw>(raw)) {
    if (!group || typeof group !== 'object') continue;
    for (const p of Object.values<Raw>(group)) {
      if (p && typeof p === 'object' && p.fuel_value) fuels[p.name] = { joules: energy(p.fuel_value), category: kind === 'fluid' ? 'fluid' : arr(p.fuel_categories)[0] ?? p.fuel_category ?? 'chemical' };
    }
  }
  const burnt: Record<string, string> = {};
  for (const group of Object.values<Raw>(raw)) {
    if (!group || typeof group !== 'object') continue;
    for (const p of Object.values<Raw>(group)) if (p && typeof p === 'object' && typeof p.burnt_result === 'string') burnt[p.burnt_result] = p.name;
  }
  const belts: Record<string, number> = {};
  // A belt carries 8 items per tile, 4 per lane; speed is tiles per tick.
  for (const b of Object.values<Raw>(raw['transport-belt'] ?? {})) belts[b.name] = b.speed * 60 * 4;
  const labs: GameData['labs'] = {};
  for (const l of Object.values<Raw>(raw.lab ?? {})) labs[l.name] = { speed: l.researching_speed ?? 1, watts: energy(l.energy_usage), inputs: [...l.inputs] };
  const techs: Record<string, Tech> = {};
  for (const t of Object.values<Raw>(raw.technology ?? {})) {
    const u = t.unit;
    techs[t.name] = {
      name: t.name, count: u && typeof u.count === 'number' ? u.count : null, time: u?.time ?? 0,
      packs: arr(u?.ingredients).map((i: any) => (Array.isArray(i) ? [i[0], i[1]] : [i.name, i.amount])),
      prerequisites: arr(t.prerequisites).sort(), trigger: !u,
    };
  }
  const tiers = tiersOf(raw);
  for (const t of Object.values<Raw>(raw.technology ?? {})) {
    const gives = arr(t.effects).flatMap((e: Raw) => (e.type === 'unlock-recipe' && tiers[e.recipe] ? [e.recipe as string] : [])); // a recipe of the item's own name: recycling and casting are other ways to what was there
    if (gives.length) techs[t.name]!.gives = gives;
  }
  const fluid = raw.fluid?.steam;
  const steamHeat = energy(fluid?.heat_capacity) * 1; // joules per unit per degree
  const eng = raw.generator?.['steam-engine'];
  const boiler = raw.boiler?.boiler;
  const pump = raw['offshore-pump']?.['offshore-pump'];
  if (!fluid || !eng || !boiler || !pump) throw new Error('data dump has no steam, steam-engine, boiler or offshore-pump');
  const engineSteam = eng.fluid_usage_per_tick * 60;
  const boilerW = energy(boiler.energy_consumption);
  const joulesPerSteam = steamHeat * (boiler.target_temperature - 15);
  const power: Power = {
    engine: { name: 'steam-engine', steamPerSecond: engineSteam, watts: engineSteam * steamHeat * ((eng.maximum_temperature ?? 165) - 15) * (eng.effectivity ?? 1) },
    boiler: { name: 'boiler', watts: boilerW, steamPerSecond: boilerW / joulesPerSteam, ...source(boiler.energy_source), effectivity: boiler.energy_source?.effectivity ?? 1 },
    pump: { name: 'offshore-pump', perSecond: pump.pumping_speed * 60 },
  };
  const modules: GameData['modules'] = {};
  for (const m of Object.values<Raw>(raw.module ?? {})) {
    const { speed, productivity } = m.effect ?? {};
    modules[m.name] = { ...(speed ? { speed } : {}), ...(productivity ? { productivity } : {}) };
  }
  return { version, modules: sortKeys(modules), recipes: sortKeys(recipes), machines: sortKeys(machines), drills: sortKeys(drills), resources: sortKeys(resources), fuels: sortKeys(fuels), burnt: sortKeys(burnt), belts: sortKeys(belts), labs: sortKeys(labs), techs: sortKeys(techs), tiers: sortKeys(tiers), power };
}

export const DATA_FILE = path.join(ROOT, 'data/gamedata.json');

/** Runs the game's --dump-data with its own write directory, returns the reduced data. */
export function dumpGameData(timeoutMs = 120000): GameData {
  const dir = path.join(RUNTIME, 'dumpdata');
  ensureDataDir(dir);
  const version = /Version: (\S+)/.exec(execFileSync(BIN, ['--version'], { encoding: 'utf8', timeout: timeoutMs }))?.[1] ?? 'unknown';
  execFileSync(BIN, ['-c', path.join(dir, 'config/config.ini'), '--dump-data', '--disable-audio'], { timeout: timeoutMs, stdio: 'ignore' });
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'script-output/data-raw-dump.json'), 'utf8'));
  return reduce(raw, version);
}

export function writeGameData(data: GameData, file = DATA_FILE): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data) + '\n');
}

/** Reads data/gamedata.json; when it is missing, dumps it from the game. */
export function loadGameData(file = DATA_FILE): GameData {
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')) as GameData;
  const data = dumpGameData();
  writeGameData(data, file);
  return data;
}
