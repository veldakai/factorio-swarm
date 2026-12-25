// What platform_build reads: the own side's platforms, the platform shown in remote view (foundation, entities, ghosts, hub
// inventory), prototype facts a tooltip shows, the order of the picker's search results, and whether the character is in a fight.
// All read-only. The platform is read from P.surface only while the remote view is on it (docs/routines.md, platform_build).
import * as senses from '../senses.ts';
import { shownName, SHOWN_NAMES, WORDS_LUA } from '../shown-names.ts';
import type { Player } from '../player.ts';
import type { Pos } from '../senses.ts';
import type { Opened } from '../machines.ts';

type Hands = Pick<Player, 'bridge' | 'name'>;

/** An entity or a ghost on the platform. dir: the game's direction (0 north, 4 east, 8 south, 12 west). filter: the icons on an inserter
 *  in alt mode (senses.FILTER_ICONS at most). */
export type Thing = { name: string; ghost: boolean; x: number; y: number; dir: number; w: number; h: number; recipe?: string; filter?: senses.ShownFilter; /** Its health bar, when it is damaged: the share that is left. */ health?: number } & Orders;
/** What the icons on a thing say: the better machine it is to become, marked for removal, and by slot ('' is none) the modules in it and those ordered. */
export type Orders = { upgrade?: string; marked?: boolean; modules?: string[]; orders?: string[] };
export type Surface = { surface: string; hub: Pos | null; tiles: [number, number][]; tileGhosts: [number, number][]; things: Thing[] };
export type Screen = { surface: string; mode: number; zoom: number; opened: number; ghost: string | null; selected: string | null; at?: Pos; tick: number };
export type Proto = { name: string; w: number; h: number; item: string; tile: boolean; weight: number; refused: string | null; rotates: boolean; collector: boolean; reach?: Reach; slots?: number; better?: string[]; module?: boolean };
/** Proto: slots: how many modules it takes; better: what the game upgrades it to, step by step; module: an item for a machine's module slot, no thing to place.
 *  Reach: an inserter that faces north: where it takes from and where it drops, in tiles from its middle. */
export type Reach = { pick: [number, number]; drop: [number, number] };

const SURFACE_OF = `local P = game.get_player(A.player)
for _, q in pairs(P.force.platforms) do if q.index == A.index and q.surface then return helpers.table_to_json{name = q.surface.name} end end
return '{}'`;
export async function readSurfaceName(h: Hands, index: number): Promise<string | null> {
  return (await senses.query(h.bridge, SURFACE_OF, { player: h.name, index })).name ?? null;
}

const SCREEN = `local P = game.get_player(A.player)
local g = P.cursor_ghost
return helpers.table_to_json{surface = P.surface.name, mode = P.render_mode, zoom = P.zoom, opened = P.opened_gui_type, ghost = g and g.name.name or nil, selected = P.selected and P.selected.name or nil, at = P.selected and P.selected.position or nil, tick = game.tick}`;
export async function readScreen(h: Hands): Promise<Screen> {
  const r = await senses.query(h.bridge, SCREEN, { player: h.name });
  return { ...r, ghost: r.ghost ?? null, selected: r.selected ?? null };
}

/** The modules in a machine and those ordered for it (its own or its ghost's), by slot. */
const MODULE_LUA = `local function moduleslots(e, p, ghost)
  local n = p.module_inventory_size or 0
  if n == 0 then return end
  local has, order = {}, {}
  local inv = not ghost and e.get_module_inventory() or nil
  for i = 1, n do has[i] = inv and i <= #inv and inv[i].valid_for_read and inv[i].name or '' order[i] = '' end
  local proxy = not ghost and e.item_request_proxy or nil
  for _, r in pairs(ghost and e.insert_plan or proxy and proxy.insert_plan or {}) do
    local id = type(r.id.name) == 'string' and r.id.name or r.id.name.name
    if prototypes.item[id] and prototypes.item[id].type == 'module' then
      for _, q in pairs(r.items.in_inventory or {}) do if q.stack < n then order[q.stack + 1] = id end end
    end
  end
  return has, order
end
`;

const SURFACE = senses.FILTER_LUA + MODULE_LUA + `local P = game.get_player(A.player)
local alt = P.game_view_settings.show_entity_info
local s = P.surface
if not s.platform or s.platform.force ~= P.force then return helpers.table_to_json{surface = s.name} end
local o = {surface = s.name, tiles = {}, tileGhosts = {}, things = {}}
local hub = s.platform.hub
if hub then o.hub = hub.position end
for _, t in ipairs(s.find_tiles_filtered{name = 'space-platform-foundation'}) do o.tiles[#o.tiles+1] = {t.position.x, t.position.y} end
for _, e in ipairs(s.find_entities_filtered{force = P.force}) do
  if e.name == 'tile-ghost' then o.tileGhosts[#o.tileGhosts+1] = {math.floor(e.position.x), math.floor(e.position.y)}
  elseif e.name == 'entity-ghost' or (e.prototype.items_to_place_this and e.type ~= 'character') or e.type == 'space-platform-hub' then
    local ghost = e.name == 'entity-ghost'
    local p = ghost and e.ghost_prototype or e.prototype
    local turned = e.direction == 4 or e.direction == 12
    local recipe
    if (ghost and e.ghost_type or e.type) == 'assembling-machine' then local r = e.get_recipe() recipe = r and r.name or nil end
    local filter
    if alt and (ghost and e.ghost_type or e.type) == 'inserter' and e.use_filters then
      local l = {}
      for i = 1, e.filter_slot_count do local n = fname(e.get_filter(i)) if n and #l < ${senses.FILTER_ICONS} then l[#l+1] = n end end
      if #l > 0 then filter = {mode = e.inserter_filter_mode, items = l} end
    end
    local modules, orders
    if alt then modules, orders = moduleslots(e, p, ghost) end
    local up = not ghost and e.to_be_upgraded() and e.get_upgrade_target() or nil
    o.things[#o.things+1] = {name = ghost and e.ghost_name or e.name, ghost = ghost, x = e.position.x, y = e.position.y, dir = e.direction,
      w = turned and p.tile_height or p.tile_width, h = turned and p.tile_width or p.tile_height, recipe = recipe, filter = filter,
      upgrade = up and up.name or nil, marked = e.to_be_deconstructed() or nil, modules = modules, orders = orders,
      health = not ghost and e.health and e.health < e.max_health and e.health / e.max_health or nil}
  end
end
return helpers.table_to_json(o)`;
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
export async function readSurface(h: Hands): Promise<Surface> {
  const r = await senses.query(h.bridge, SURFACE, { player: h.name });
  return { surface: r.surface, hub: r.hub ?? null, tiles: list(r.tiles), tileGhosts: list(r.tileGhosts), things: list(r.things) };
}

/** The filter part of the open window of an inserter or of its ghost on the own platform; null when no entity window is open. */
const FILTER_WINDOW = senses.FILTER_LUA + `local P = game.get_player(A.player)
if P.opened_gui_type ~= defines.gui_type.entity then return 'null' end
local e = P.opened
if not e or not e.valid or e.force ~= P.force then return 'null' end
local ghost = e.name == 'entity-ghost'
local t, filter = ghost and e.ghost_type or e.type, nil
if t == 'inserter' and e.filter_slot_count > 0 then
  local l = {}
  for i = 1, e.filter_slot_count do l[i] = fname(e.get_filter(i)) or '' end
  filter = {on = e.use_filters, mode = e.inserter_filter_mode, slots = l}
end
return helpers.table_to_json{name = ghost and e.ghost_name or e.name, type = t, position = e.position, filter = filter}`;
export async function readFilterWindow(h: Hands): Promise<Opened | null> {
  const r = await senses.query(h.bridge, FILTER_WINDOW, { player: h.name });
  return r?.name ? { status: 'normal', recipe: null, progress: null, inventories: {}, ...r } : null;
}

/** The module slots of the open window of a machine or of its ghost on the own platform; null when no such window is open. */
const MODULE_WINDOW = MODULE_LUA + `local P = game.get_player(A.player)
if P.opened_gui_type ~= defines.gui_type.entity then return 'null' end
local e = P.opened
if not e or not e.valid or e.force ~= P.force then return 'null' end
local ghost = e.name == 'entity-ghost'
local modules, orders = moduleslots(e, ghost and e.ghost_prototype or e.prototype, ghost)
return helpers.table_to_json{name = ghost and e.ghost_name or e.name, x = e.position.x, y = e.position.y, modules = modules, orders = orders}`;
export type ModuleWindow = { name: string; x: number; y: number; modules?: string[]; orders?: string[] };
export async function readModuleWindow(h: Hands): Promise<ModuleWindow | null> {
  const r = await senses.query(h.bridge, MODULE_WINDOW, { player: h.name });
  return r?.name ? r : null;
}

/** The hub's inventory, answered only while the cursor is on the hub: what its tooltip shows. */
const STOCK = `local P = game.get_player(A.player)
local h = P.selected
if not h or h.type ~= 'space-platform-hub' or h.force ~= P.force then return '{}' end
local stock = {}
for _, c in ipairs(h.get_inventory(defines.inventory.hub_main).get_contents()) do stock[c.name] = (stock[c.name] or 0) + c.count end
local inv = h.get_inventory(defines.inventory.hub_main)
return helpers.table_to_json{stock = stock, free = inv.count_empty_stacks(), size = #inv}`;
export type Slots = { free: number; size: number };
export type Hub = { stock: Record<string, number>; slots?: Slots };
export async function readStock(h: Hands): Promise<Hub | null> {
  const r = await senses.query(h.bridge, STOCK, { player: h.name });
  return !r.stock ? null : { stock: Array.isArray(r.stock) ? {} : r.stock, ...(typeof r.free === 'number' ? { slots: { free: r.free, size: r.size } } : {}) };
}

/** A hub with this many free slots or fewer is called out. */
const FEW_SLOTS = 5;
const FREE_SLOTS = 'free slots with orbital_drop (it sends items down to the planet, one item per call: a mixed hub needs one call per kind)';
const biggest = (stock: Record<string, number>): string => {
  const all = Object.entries(stock).sort((a, b) => b[1] - a[1]);
  return all.slice(0, 3).map(([n, k]) => `${k} ${n}`).join(', ') + (all.length > 3 ? ', ...' : '');
};
export const hubLine = ({ free, size }: Slots, stock: Record<string, number>): string =>
  `hub: ${free} of ${size} slots free${free <= FEW_SLOTS ? `, biggest: ${biggest(stock)}; ${FREE_SLOTS}` : ''}`;
/** The game refuses a launch to a platform whose hub has no free slot. */
export const hubFull = (name: string, { size }: Slots, stock: Record<string, number>): string =>
  `the hub of ${name} is full (${size} of ${size} slots: ${biggest(stock)}): the game lets no rocket go there. Next: ${FREE_SLOTS}, then call again`;

/** With fewer free slots than this the hub soon takes no magazine any more. */
export const LEAST_FREE = 5;
const MAGAZINE = 'firearm-magazine', REPAIR = 'repair-pack', HUB = 'space-platform-hub';
/** What a flight needs in the hub: never named as what to send down. */
const FLIGHT_STOCK = new Set([MAGAZINE, 'piercing-rounds-magazine', 'uranium-rounds-magazine', 'iron-plate', REPAIR, 'thruster', 'space-platform-foundation', 'pipe', 'storage-tank', 'gun-turret']);
/** The largest stock no flight needs, by the slots it takes (used), and the way out. */
function sendDown(stock: Record<string, number>, used: Record<string, number>): string {
  const [n] = Object.keys(stock).filter((k) => !FLIGHT_STOCK.has(k)).sort((a, b) => (used[b] ?? 0) - (used[a] ?? 0) || stock[b] - stock[a]);
  return n ? `the largest stock no flight needs is ${stock[n]} ${n}${used[n] ? ` (${used[n]} slots)` : ''}: over a planet orbital_drop sends it down` : 'over a planet orbital_drop sends down what is too much';
}
/** Said of a hub without a free slot that no magazine fits into, or ''. stack: how many magazines make one; not known: none fits. */
export function jammed({ free, size }: Slots, stock: Record<string, number>, used: Record<string, number>, stack?: number): string {
  if (free > 0 || (stack && (stock[MAGAZINE] ?? 0) % stack)) return '';
  return `hub full (${size} of ${size} slots), no ${MAGAZINE} fits in: a machine that makes them stops and the guns run dry; ${sendDown(stock, used)}`;
}
/** Said of a rocket that would leave fewer than LEAST_FREE free slots, or ''. stock, used: with its cargo in the hub. */
export const crowded = (left: number, stock: Record<string, number>, used: Record<string, number>): string => (left >= LEAST_FREE ? ''
  : `with this cargo the hub has ${left} free slot${left === 1 ? '' : 's'}: when none is left no ${MAGAZINE} fits in and the guns run dry; ${sendDown(stock, used)}`);

/** Under this share of its health a part the ship cannot do without is called out. */
const HURT = 0.5;
/** Thruster, hub, magazine machine and chemical plants under half of their health, each kind with what is left in percent. */
export function hurtVitals(things: Thing[]): string[] {
  const by = new Map<string, number[]>();
  for (const t of things) {
    const what = t.name === 'thruster' || t.name === 'chemical-plant' ? t.name : t.name === HUB ? 'hub' : t.recipe?.endsWith('-magazine') ? 'magazine machine' : '';
    if (!what || t.ghost || t.health === undefined || t.health >= HURT) continue;
    by.set(what, [...(by.get(what) ?? []), Math.max(1, Math.floor(t.health * 100 + 1e-6))]);
  }
  return [...by].map(([what, left]) => `${what} at ${left.sort((a, b) => a - b).join(' and ')} percent`);
}
/** The same as a warning with the way out, or ''. packs: repair-pack in the hub or on their way to it. */
export const hurtText = (hurt: string[], packs: number): string => (!hurt.length ? ''
  : `damage: ${hurt.join(', ')}${hurt.some((x) => x.startsWith('thruster')) ? ', without a thruster the ship cannot fly' : ''}. The hub repairs by itself with ${REPAIR} in it${packs ? ', about 12 health a second, one part after the other' : ': it holds none, send 20 to 50 with the next rocket (launch_rocket)'}`);

const PROTOS = `local P = game.get_player(A.player)
local s
for _, q in pairs(P.force.platforms) do if q.surface and q.surface.name == A.surface then s = q.surface end end
local o = {}
for _, n in ipairs(A.names) do
  local tile = prototypes.tile[n]
  local proto = not tile and prototypes.entity[n] or nil
  local p = tile or proto
  local it = p and p.items_to_place_this and p.items_to_place_this[1]
  if it then
    local refused
    for _, c in ipairs((proto and proto.surface_conditions) or {}) do
      local v = s and s.get_property(c.property)
      if v and (v < c.min or v > c.max) then refused = c.property .. ' ' .. v .. ' on a platform, it needs ' .. (c.min == c.max and c.min or c.min .. ' or more') end
    end
    local reach
    if proto and proto.type == 'inserter' then reach = {pick = proto.inserter_pickup_position, drop = proto.inserter_drop_position} end
    local better, q = {}, proto and proto.next_upgrade
    while q do better[#better+1] = q.name q = q.next_upgrade end
    o[#o+1] = {name = n, slots = proto and proto.module_inventory_size or 0, better = better, w = tile and 1 or proto.tile_width, h = tile and 1 or proto.tile_height, item = it.name, tile = tile ~= nil, weight = prototypes.item[it.name].weight,
      refused = refused, rotates = proto ~= nil and proto.supports_direction, collector = proto ~= nil and proto.type == 'asteroid-collector', reach = reach}
  elseif not p and prototypes.item[n] and prototypes.item[n].type == 'module' then
    o[#o+1] = {name = n, w = 0, h = 0, item = n, tile = false, weight = prototypes.item[n].weight, rotates = false, collector = false, module = true}
  end
end
return #o > 0 and helpers.table_to_json(o) or '[]'`;
/** Facts of the named entities and tiles; a name the game cannot place is missing from the answer. */
export async function readProtos(h: Hands, names: string[], surface: string): Promise<Map<string, Proto>> {
  const r = list<Proto & { refused?: string }>(await senses.query(h.bridge, PROTOS, { player: h.name, names, surface }));
  return new Map(r.map((p) => [p.name, { ...p, better: list(p.better), refused: p.refused ?? null }]));
}

/** The results a search of the ghost picker (kind item) or a machine's recipe picker (kind recipe) shows, in their order, with the tab. */
export const CELLS = WORDS_LUA + `local P = game.get_player(A.player)
local match, groups = {}, {}
local function add(n, p, label)
  groups[p.group.name] = p.group.order
  if string.find(words(label), A.label, 1, true) then match[#match+1] = {n = n, g = p.group.name, go = p.group.order, sn = p.subgroup.name, so = p.subgroup.order, o = p.order} end
end
if A.kind == 'item' then
  for n, p in pairs(prototypes.item) do if not p.hidden and (p.place_result or p.place_as_tile_result or p.type == 'module') then add(n, p, n) end end
else
  local m = prototypes.entity[A.machine]
  for n, r in pairs(P.force.recipes) do
    local p = prototypes.recipe[n]
    if r.enabled and not r.hidden and m and m.crafting_categories then
      for _, c in ipairs(p.categories) do if m.crafting_categories[c] then add(n, p, n) break end end
    end
  end
end
table.sort(match, function(x, y)
  if x.go ~= y.go then return x.go < y.go end
  if x.g ~= y.g then return x.g < y.g end
  if x.so ~= y.so then return x.so < y.so end
  if x.sn ~= y.sn then return x.sn < y.sn end
  if x.o ~= y.o then return x.o < y.o end
  return x.n < y.n
end)
local tab, names = nil, {}
for _, m in ipairs(match) do if m.n == A.want then tab = m.g end end
if not tab then return '{"names":[]}' end
for _, m in ipairs(match) do if m.g == tab then names[#names+1] = m.n end end
local rank = 0
for g, go in pairs(groups) do if go < groups[tab] or (go == groups[tab] and g < tab) then rank = rank + 1 end end
return helpers.table_to_json{names = names, tab = rank, first = match[1].g == tab}`;
export type Cells = { names: string[]; tab: number; first: boolean };
export async function readCells(h: Hands, want: string, kind: 'item' | 'recipe', machine = ''): Promise<Cells> {
  const r = await senses.query(h.bridge, CELLS, { player: h.name, want, kind, machine, label: shownName(want), shown: SHOWN_NAMES });
  return { names: list(r.names), tab: r.tab ?? 0, first: r.first !== false };
}

/** How many of an item lie on the belts of the own platform the remote view shows. */
const ON_BELTS = `local P = game.get_player(A.player)
local s, n = P.surface, 0
if not s.platform or s.platform.force ~= P.force then return '{}' end
for _, b in ipairs(s.find_entities_filtered{type = {'transport-belt', 'underground-belt', 'splitter'}, force = P.force}) do
  for i = 1, b.get_max_transport_line_index() do n = n + b.get_transport_line(i).get_item_count(A.item) end
end
return helpers.table_to_json{n = n}`;
export async function readOnBelts(h: Hands, item: string): Promise<number> {
  return (await senses.query(h.bridge, ON_BELTS, { player: h.name, item })).n ?? 0;
}

/** Which of these recipes (an item's has its name) are not unlocked: the ghost picker and the recipe pickers leave them out. */
const LOCKED = `local P = game.get_player(A.player)
local o = {}
for _, n in ipairs(A.names) do local r = P.force.recipes[n] if r and not r.enabled then o[#o+1] = n end end
return #o > 0 and helpers.table_to_json(o) or '[]'`;
export async function readLocked(h: Hands, names: string[]): Promise<string[]> {
  return list(await senses.query(h.bridge, LOCKED, { player: h.name, names }));
}

/** The character on the ground while the view is elsewhere, read only from what the remote view shows of it: its health, its shield when the
 *  worn armour has one, and the game's attack alerts near it. No look at the enemies round it: they are not on the screen. */
export const DANGER = `local P = game.get_player(A.player)
local c = P.character
local s, o = P.physical_surface, P.physical_position
local alerts = {}
local mine = P.get_alerts{}[s.index] or {}
for _, k in ipairs{'entity_under_attack', 'entity_destroyed'} do
  for _, a in pairs(mine[defines.alert_type[k]] or {}) do
    local ok, p = pcall(function() return a.position or a.target.position end)
    if ok and p then
      local x, y = p.x or p[1], p.y or p[2]
      if (x - o.x) ^ 2 + (y - o.y) ^ 2 <= A.tiles ^ 2 then alerts[#alerts+1] = {key = k .. ' ' .. x .. ' ' .. y, d = math.sqrt((x - o.x) ^ 2 + (y - o.y) ^ 2), fresh = game.tick - a.tick < A.ticks, tick = a.tick} end
    end
  end
end
local g = c and c.grid
return helpers.table_to_json{health = c and c.health or nil, shield = g and g.max_shield > 0 and g.shield or nil, alerts = alerts, now = game.tick}`;
/** key: which alert it is (kind and place); d: tiles from the character; fresh: raised or renewed in the last ten seconds. */
export type Danger = { health: number | null; shield: number | null; now: number; alerts: { key: string; d: number; fresh: boolean; tick: number }[] };
/** How near the character an attack alert must be to count. */
export const ALERT_TILES = 60;
export async function readDanger(h: Hands, tiles = ALERT_TILES): Promise<Danger> {
  const r = await senses.query(h.bridge, DANGER, { player: h.name, tiles, ticks: 600 });
  return { health: r.health ?? null, shield: r.shield ?? null, now: r.now ?? 0, alerts: list(r.alerts) };
}
