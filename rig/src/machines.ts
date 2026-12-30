// Machines and containers: what an opened entity GUI shows, as a read-only Lua query, plus the
// pure helpers on its result. Only the entity whose GUI this player has open can be read, which is
// what a human sees in that window (inventory slots by role, recipe, status).
import type { Bridge } from './bridge.ts';
import { FILTER_LUA, query, type Pos, type Item } from './senses.ts';
import { readTree, entitySlot, choose, noteFallback, lastTreeError, type Found } from './layout.ts';

/** One inventory of the opened entity: its slot count and the occupied slots (1-based index). */
export type Slots = { size: number; items: { slot: number; name: string; count: number }[] };

export type Opened = {
  name: string;
  type: string;
  position: Pos;
  status: string; // defines.entity_status name, e.g. 'working', 'no_fuel', 'normal'
  recipe: string | null; // assembling machines and furnaces: the recipe set or running now
  progress: number | null; // crafting progress 0..1 of the current craft
  /** Rocket silos only: the two bars under 'Rocket progress' and what the silo is doing with its rocket (defines.rocket_silo_status name). */
  rocket?: { parts: number; parts_needed: number; stage: string };
  /** Chests with the red X set only: how many slots stay open (the first ones). */
  limit?: number;
  /** Inserters and splitters: the filter part of their window. */
  filter?: OpenedFilter;
  /** By role: contents (chests), fuel, input, output, modules, burnt, trash, dump, cargo (the rocket's, in a silo). Only roles the entity has. */
  inventories: Record<string, Slots>;
};

/** on: the filter box is ticked (a splitter: its output priority). slots: the filter slots left to right, '' for an empty one. A splitter's sides are seen along the belt. */
export type OpenedFilter = { on: boolean; mode?: 'whitelist' | 'blacklist'; slots: string[]; output?: 'left' | 'right'; input?: 'left' | 'right' };

// Which inventory index means what, per entity type (Factorio 2.1 defines.inventory; the numbers
// repeat across kinds of entities, so the entity type decides).
const ROLES = `local ROLES = {
  container = {[1] = 'contents'}, ['logistic-container'] = {[1] = 'contents'},
  ['temporary-container'] = {[1] = 'contents'}, ['cargo-landing-pad'] = {[1] = 'contents', [2] = 'trash'},
  furnace = {[1] = 'fuel', [2] = 'input', [3] = 'output', [4] = 'modules', [6] = 'burnt', [8] = 'trash'},
  ['assembling-machine'] = {[1] = 'fuel', [2] = 'input', [3] = 'output', [4] = 'modules', [6] = 'burnt', [7] = 'dump', [8] = 'trash'},
  lab = {[1] = 'fuel', [2] = 'input', [3] = 'modules', [6] = 'burnt', [8] = 'trash'},
  ['mining-drill'] = {[1] = 'fuel', [2] = 'modules', [6] = 'burnt'},
  ['rocket-silo'] = {[2] = 'input', [3] = 'output', [4] = 'modules', [5] = 'pod', [8] = 'dump', [9] = 'cargo', [11] = 'trash'},
  roboport = {[defines.inventory.roboport_robot] = 'robots', [defines.inventory.roboport_material] = 'repair'}, -- the robot slots, then the repair pack slots
  beacon = {[defines.inventory.beacon_modules] = 'modules'},
  boiler = {[1] = 'fuel', [6] = 'burnt'}, inserter = {[1] = 'fuel', [6] = 'burnt'},
  ['agricultural-tower'] = {[defines.inventory.agricultural_tower_input] = 'input', [defines.inventory.agricultural_tower_output] = 'output',
    [defines.inventory.agricultural_tower_modules] = 'modules'}, -- input: the seeds; output: the harvest
  ['character-corpse'] = {[1] = 'contents'}, -- a dead player's body: as many slots as its things took
  car = {[1] = 'fuel', [2] = 'contents', [3] = 'ammo', [4] = 'trash', [6] = 'burnt'}, -- the tank too; contents is the trunk
}`;

const OPENED = `local P = game.get_player(A.player)
if P.opened_gui_type ~= defines.gui_type.entity then return 'null' end
local e = P.opened
if not e or not e.valid then return 'null' end
${ROLES}
${FILTER_LUA}
local roles = ROLES[e.type] or {}
local inv = {}
for i = 1, e.get_max_inventory_index() do
  local iv = e.get_inventory(i)
  if iv then
    local items = {}
    for s = 1, #iv do
      local st = iv[s]
      if st.valid_for_read then items[#items+1] = {slot = s, name = st.name, count = st.count} end
    end
    inv[roles[i] or ('inventory' .. i)] = {size = #iv, items = items}
  end
end
local recipe, progress
if e.type == 'furnace' or e.type == 'assembling-machine' or e.type == 'rocket-silo' then
  local r = e.get_recipe()
  recipe = r and r.name
  if not recipe and e.type == 'furnace' and e.previous_recipe then
    local n = e.previous_recipe.name
    recipe = type(n) == 'string' and n or n.name
  end
  progress = e.crafting_progress
end
local limit
if e.type == 'container' or e.type == 'logistic-container' then
  local c = e.get_inventory(defines.inventory.chest)
  if c and c.supports_bar() and c.get_bar() <= #c then limit = c.get_bar() - 1 end
end
local filter
if e.type == 'inserter' and e.filter_slot_count > 0 then
  local l = {}
  for i = 1, e.filter_slot_count do l[i] = fname(e.get_filter(i)) or '' end
  filter = {on = e.use_filters, mode = e.inserter_filter_mode, slots = l}
elseif e.type == 'splitter' then
  local o = side(e.splitter_output_priority)
  filter = {on = o ~= nil, slots = {fname(e.splitter_filter) or ''}, output = o, input = side(e.splitter_input_priority)}
end
local rocket
if e.type == 'rocket-silo' then
  local stage
  for k, v in pairs(defines.rocket_silo_status) do if v == e.rocket_silo_status then stage = k end end
  rocket = {parts = e.rocket_parts, parts_needed = e.prototype.rocket_parts_required, stage = stage}
end
local st
for k, v in pairs(defines.entity_status) do if v == e.status then st = k end end
return helpers.table_to_json{name = e.name, type = e.type, position = e.position, status = st or 'normal',
  recipe = recipe or '\\0', progress = progress or '\\0', rocket = rocket, limit = limit, filter = filter, inventories = inv}`;

/** What the open entity GUI shows, or null when no entity GUI is open. */
export async function readOpened(b: Bridge, player: string): Promise<Opened | null> {
  const r = await query(b, OPENED, { player });
  if (!r) return null;
  if (r.recipe === '\0') r.recipe = null;
  if (r.progress === '\0') r.progress = null;
  for (const s of Object.values(r.inventories) as Slots[]) if (!Array.isArray(s.items)) s.items = [];
  return r;
}

export const TOWER = 'agricultural-tower';

/** The items an agricultural tower plants, as its seed slots' tooltip says: every item that grows into a plant. */
export async function readSeeds(b: Bridge): Promise<string[]> {
  const r: { names: string[] } = await query(b, `local n = {} for name, p in pairs(prototypes.item) do if p.plant_result then n[#n+1] = name end end table.sort(n) return helpers.table_to_json{names = n}`, {});
  return Array.isArray(r.names) ? r.names : [];
}

/**
 * Where the inventories of an opened entity GUI sit on screen, in window points, measured by
 * clicking slots and checking the cursor (Factorio 2.1.25). The fallback for a bridge without the
 * `gui` op, and the check findSlot reports against: the dialog moves when it grows (research). Keyed by window size and GUI scale,
 * then entity name, then role. `origin` is the top-left corner of slot 1, slots are 25 points
 * wide, filled left to right in rows of `cols`.
 */
export type SlotGrid = { origin: Pos; cols: number };
export const SLOT_SIZE = 25;
const CHEST: Record<string, SlotGrid> = {
  contents: { origin: { x: 651, y: 346 }, cols: 10 },
  character: { origin: { x: 378.5, y: 246.5 }, cols: 10 }, // the player's own inventory shown beside it
};
export const ENTITY_GUI_LAYOUTS: Record<string, Record<string, Record<string, SlotGrid>>> = {
  '1280x720@1.25': {
    'wooden-chest': CHEST,
    'iron-chest': CHEST,
    // Burner machines: the fuel slot (measured with coal in it). The dialog is centred, so every machine has its own
    // height and the player's inventory panel beside it sits at its own y.
    'burner-mining-drill': {
      character: { origin: { x: 378.5, y: 246.5 }, cols: 10 },
      fuel: { origin: { x: 651, y: 379 }, cols: 1 },
    },
    boiler: {
      character: { origin: { x: 378.5, y: 246.5 }, cols: 10 },
      fuel: { origin: { x: 651, y: 346 }, cols: 1 },
    },
    'burner-inserter': {
      character: { origin: { x: 378.5, y: 214.5 }, cols: 10 },
      fuel: { origin: { x: 651, y: 351.5 }, cols: 1 },
    },
    // Science packs in the order the lab shows them (12 with Space Age), rows of 10.
    lab: {
      character: { origin: { x: 378.5, y: 234.5 }, cols: 10 },
      input: { origin: { x: 651, y: 374.5 }, cols: 10 },
    },
    'stone-furnace': {
      character: { origin: { x: 378.5, y: 241.5 }, cols: 10 }, // the player's own inventory shown beside it
      input: { origin: { x: 651, y: 371 }, cols: 1 },
      output: { origin: { x: 876, y: 371 }, cols: 1 },
      fuel: { origin: { x: 651, y: 409 }, cols: 1 },
    },
  },
};

/** Screen centre of a slot (1-based) of an opened entity's inventory role, or null for an unknown layout. */
export function slotPoint(key: string, entity: string, role: string, slot: number): Pos | null {
  const g = ENTITY_GUI_LAYOUTS[key]?.[entity]?.[role];
  if (!g || slot < 1) return null;
  const i = slot - 1;
  return { x: g.origin.x + SLOT_SIZE * ((i % g.cols) + 0.5), y: g.origin.y + SLOT_SIZE * (Math.floor(i / g.cols) + 0.5) };
}

const MAIN_SIZE = `return tostring(#game.get_player(A.player).get_main_inventory())`;

/**
 * Where slot n (1-based) of an inventory role of the open entity window is now ('character' is the
 * player's inventory shown beside it): found among the widgets on screen, with the measured table
 * as the check (Found.off) and as the fallback for a bridge without the `gui` op or a window
 * layout.ts does not know. Null when neither knows.
 */
export async function findSlot(p: { bridge: Bridge; name: string; window: { pxPerPt: number } }, key: string, opened: Opened, role: string, slot: number): Promise<Found | null> {
  const table = slotPoint(key, opened.name, role, slot);
  const t = await readTree(p.bridge, p.window.pxPerPt);
  let w: ReturnType<typeof entitySlot> = null;
  if (t) {
    const sizes: Record<string, number> = Object.fromEntries(Object.entries(opened.inventories).map(([r, s]) => [r, s.size]));
    sizes.character = Number(await query(p.bridge, MAIN_SIZE, { player: p.name }));
    w = entitySlot(t, sizes, role, slot);
  }
  const f = choose(w, table);
  if (f && f.method === 'table') { f.fallback = t ? `${opened.name} ${role} not found on screen` : lastTreeError() || 'no gui op'; noteFallback('slot', f.fallback); }
  return f;
}

/** The entity (and type) name of a dead player's body. */
export const BODY = 'character-corpse';
/** What a body holds, short: used slots, the five largest amounts, and how many kinds are not named. */
export type BodyHolds = { slots: number; holds: Record<string, number>; more_kinds?: number };
export function bodyHolds(items: { name: string; count: number }[], slots: number): BodyHolds {
  const by = new Map<string, number>();
  for (const i of items) by.set(i.name, (by.get(i.name) ?? 0) + i.count);
  const all = [...by].sort((a, b) => b[1] - a[1]);
  return { slots, holds: Object.fromEntries(all.slice(0, 5)), ...(all.length > 5 ? { more_kinds: all.length - 5 } : {}) };
}

/** Item totals of one inventory of the opened entity. */
export function totals(s: Slots | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of s?.items ?? []) out[i.name] = (out[i.name] ?? 0) + i.count;
  return out;
}

/** Item totals of the whole opened entity (every inventory but trash) by item name. */
export function allItems(o: Opened): Item[] {
  const m: Record<string, number> = {};
  for (const [role, s] of Object.entries(o.inventories)) {
    if (role === 'trash') continue;
    for (const [n, c] of Object.entries(totals(s))) m[n] = (m[n] ?? 0) + c;
  }
  return Object.entries(m).map(([name, count]) => ({ name, count }));
}
