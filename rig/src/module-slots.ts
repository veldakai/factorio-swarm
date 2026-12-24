// Module slots of machines: how many are empty on the screen, whether a module may go into a machine, and the words for both.
// Read-only: a machine's window shows its slots, its description and that of the recipe which modules they take.
import type { Bridge } from './bridge.ts';
import { query, type Box, type Item, type Pos } from './senses.ts';

/** The kinds of entity that can have module slots. */
const TYPES = `{'assembling-machine', 'furnace', 'lab', 'mining-drill', 'rocket-silo', 'beacon'}`;
/** Machines of these kinds that have no slot take no module at all; anything else (a chest, a car) may store one. */
const MACHINES = ['assembling-machine', 'furnace', 'lab', 'mining-drill', 'rocket-silo', 'beacon', 'boiler', 'inserter', 'ammo-turret', 'reactor', 'generator'];

export const isModule = (item: string): boolean => /-module(-\d)?$/.test(item);

// ---------- the machines on screen ----------

/** One kind of machine in the box: how many stand there, their module slots together, and how many of those are empty. */
export type ModuleGroup = { name: string; machines: number; slots: number; empty: number };

const GROUPS = `local P = game.get_player(A.player)
local known = false
for n in pairs(prototypes.get_item_filtered{{filter = 'type', type = 'module'}}) do
  local r = P.force.recipes[n]
  if r and r.enabled then known = true break end
end
if not known then return '{}' end
local by, out, b = {}, {}, A.box
for _, e in ipairs(P.surface.find_entities_filtered{area = {{b.left_top.x, b.left_top.y}, {b.right_bottom.x, b.right_bottom.y}}, force = P.force, type = ${TYPES}}) do
  local m = e.get_module_inventory()
  if m and #m > 0 then
    local g = by[e.name]
    if not g then g = {name = e.name, machines = 0, slots = 0, empty = 0} by[e.name] = g out[#out + 1] = g end
    g.machines, g.slots, g.empty = g.machines + 1, g.slots + #m, g.empty + m.count_empty_stacks()
  end
end
return helpers.table_to_json(out)`;

/** The own machines with module slots inside `box` (what the screen shows), by kind. Empty as long as no module can be made. */
export async function readModuleGroups(b: Bridge, player: string, box: Box): Promise<ModuleGroup[]> {
  const r = await query(b, GROUPS, { player, box });
  return Array.isArray(r) ? r : [];
}

/** One line for each kind of machine that has an empty slot. */
export const groupLines = (groups: ModuleGroup[]): string[] =>
  groups.filter((g) => g.empty > 0).sort((a, b) => b.empty - a.empty).map((g) => `${g.name}: ${g.empty} of ${g.slots} empty in ${g.machines}`);

// ---------- one machine ----------

/** The module slots of one machine. */
export type ModuleSlots = { slots: number; empty: number; items?: Item[] };

export const slotsText = (m: ModuleSlots): string =>
  `${m.slots} slots, ${m.empty} empty${m.items?.length ? `; in them: ${m.items.map((i) => `${i.count} ${i.name}`).join(', ')}` : ''}`;

/** Whether a module may go into a machine. */
export type ModuleFit = ModuleSlots & {
  type: string;
  /** Slots that hold a lower module of the same kind: Ctrl+click changes those for a higher one. */
  lower: number;
  /** Its recipe uses the module as an ingredient: a quick transfer puts it there. */
  input?: boolean;
  recipe?: string;
  /** What does not take it, and for which effect: productivity only goes into machines that make intermediate products. */
  barred?: { by: 'machine' | 'recipe'; effect: string };
};

const FIT = `local P = game.get_player(A.player)
local it = prototypes.item[A.item]
if not it or it.type ~= 'module' then return '{}' end
local e = P.surface.find_entities_filtered{position = {A.at.x, A.at.y}, radius = 0.1, name = A.name, force = P.force, limit = 1}[1]
if not e then return '{}' end
local o = {type = e.type, slots = 0, empty = 0, lower = 0}
local m = e.get_module_inventory()
if m and #m > 0 then
  o.slots, o.empty = #m, m.count_empty_stacks()
  if not m.is_empty() then o.items = m.get_contents() end
  for i = 1, #m do
    local p = m[i].valid_for_read and m[i].prototype
    if p and p.category == it.category and p.tier < it.tier then o.lower = o.lower + 1 end
  end
end
local r = (e.type == 'assembling-machine' or e.type == 'rocket-silo') and e.get_recipe() or nil
if r then
  o.recipe = r.name
  for _, i in ipairs(r.ingredients) do if i.type == 'item' and i.name == A.item then o.input = true end end
end
-- the effects a player wants of a module: those decide where it is allowed, its drawbacks do not
local good = {}
for n, v in pairs(it.module_effects or {}) do
  if ((n == 'speed' or n == 'productivity' or n == 'quality') and v > 0) or ((n == 'consumption' or n == 'pollution') and v < 0) then good[#good + 1] = n end
end
local function bar(p, by)
  if o.barred or not p then return end
  if p.allowed_module_categories and not p.allowed_module_categories[it.category] then o.barred = {by = by, effect = it.category} return end
  if p.allowed_effects then for _, n in ipairs(good) do if not p.allowed_effects[n] then o.barred = {by = by, effect = n} return end end end
end
bar(e.prototype, 'machine')
bar(r and prototypes.recipe[r.name], 'recipe')
return helpers.table_to_json(o)`;

/** The module slots of the machine of that name at `at` and whether `item` may go into them; null when item is no module or the machine is not there. */
export async function readModuleFit(b: Bridge, player: string, name: string, at: Pos, item: string): Promise<ModuleFit | null> {
  const r = await query(b, FIT, { player, name, at: { x: at.x, y: at.y }, item });
  return r?.type ? r : null;
}

/** Why no slot of this machine takes the module, whatever is in them; undefined when they may. */
export function moduleRefusal(name: string, item: string, f: ModuleFit): string | undefined {
  if (!f.slots) return MACHINES.includes(f.type) ? `${name} has no module slots` : undefined;
  if (f.barred?.by === 'machine') return `${item} cannot be used in ${name}: it takes no ${f.barred.effect} modules`;
  if (f.barred) return `${item} cannot be used in ${name} while it makes ${f.recipe}${f.barred.effect === 'productivity' ? ': productivity modules only go where intermediate products are made (plates, circuits, engines, packs), use speed-module here' : `: this recipe takes no ${f.barred.effect} modules`}`;
  return undefined;
}

/** The slots this module can go into: the empty ones and those of a lower module of its kind. */
export const moduleRoom = (f: ModuleFit): number => f.empty + f.lower;

export const fullText = (name: string, f: ModuleFit): string => `all ${f.slots} module slots of the ${name} are full (${(f.items ?? []).map((i) => `${i.count} ${i.name}`).join(', ')})`;
