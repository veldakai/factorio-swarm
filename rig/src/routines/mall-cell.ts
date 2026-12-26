// mall_cell: one cell of the robot-fed mall for any item, exactly as the owner drew it (rig/src/blueprint.ts): machine, requester chest,
// buffer chest and two inserters with recipe, requests, red wire and condition. It makes the cell's blueprint string, brings it into
// the hand (import-string.ts), checks what the game read from it, clicks it down as ghosts and reads every setting back; a wrong
// placement is undone. Construction robots or build_ghosts then finish it. With `cells` it puts further cells of the item beside those
// that stand; it finds the free place itself and draws the poles first (mall-more.ts). Only mouse and keyboard; the reads are done with
// the map open or the place on screen.
import { query, type Box, type Pos } from '../senses.ts';
import { cellBlueprint, cellFaults, cellOf, CELL, encodeBlueprint, GROUND, INSERTER, MIDDLE, partNames, PARTS, REQUESTER, BUFFER, type CellFluid, type CellSpec, type CellState, type PartKey } from '../blueprint.ts';
import { cleanup, endWanted, runningSignal } from '../cancel.ts';
import { importString, NO_ROOM, readHand, type ImportHands } from './import-string.ts';
import { allSpots, choose, darkText, formNote, gridSpots, groundOf, isLit, makes, noTick, openText, openTo, planPoles, poleBox, POLES, ofOneCraft, SEARCH, small, SPEEDS, spotOf, standsStill, stateOf, wanted, waysToMore, type Dark, type Kinds, type Pole, type PoleKind, type Rate, type Ring, type Standing } from './mall-more.ts';
import { chestRequest } from './chest-request.ts';
import { robotBuild, type RobotBuildHands } from './robot-build.ts';
import { guardedPlaces } from '../build.ts';
import { knownTo, seenSoFar } from '../threats.ts';
import { pause, refuse, SLOTS_LUA, type RequestHands } from './request-window.ts';
import { MOUSE, KEYS } from '../keys.ts';
import type { Looks } from '../looks.ts';
import type { Player } from '../player.ts';

export const MALL_CELL = { name: 'mall_cell', version: 3 } as const;
/** The owner's target when the stack is not smaller. */
export const TARGET = 50;
/** Tried in this order: the first one the network or the bag holds, else the first. */
export const MACHINES = ['assembling-machine-2', 'assembling-machine-3'];
/** A place farther than this is walked to by the tool's wrapper first (it reads 'out of reach'). */
const NEAR = 30, WALK_MS = 45_000;
const REACH = 9;
/** Ghosts this near are compared before and after the click, so that a cell beside its place is found and undone. */
const STRAY = 10;
/** Tiles the map shows to each side: the search (SEARCH), a cell at its end, and poles round it. */
const SHOWN = 32;
/** The map stays where it is while the middle of the search is this near to the middle shown. */
const PANNED = 3;
/** Cells of one item a call may ask for. */
export const MAX_CELLS = 10;
/** Fluid boxes that one query reads along pipe runs, beside those asked about: the read stays short on a large base. */
export const WALK = 600;
const CLOSE_MS = 4000;
/** The same for a stopped call: what import-string.ts leaves of the time a stop gives. */
const STOPPED_MS = 500;
const closing = () => (runningSignal()?.aborted ? STOPPED_MS : CLOSE_MS);

export type MallHands = ImportHands & RobotBuildHands & RequestHands & { looks: Pick<Looks, 'map'> } & Pick<Player, 'binBlueprint' | 'self' | 'view' | 'toScreen' | 'moveMouse' | 'seq' | 'closeMap' | 'standForClick' | 'walkTo' | 'releaseAll'>;
export type MallOptions = {
  item: string; /** Left out: beside the cells of the item that stand, else near the player. */ at?: Pos; /** The stock of all cells of the item together; each gets its share. 0: what the standing ones have, at least one stack or TARGET. */ target?: number; dryRun?: boolean;
  /** How many cells of the item shall stand. Left out: one, and a second is refused with the ways to more. */ cells?: number;
  /** Why this ground is not to be built on: a teammate's claim. */ claimed?: (b: Box) => Promise<string | undefined>;
  drawing?: Parameters<typeof robotBuild>[1]['drawing']; /** For tests. */ draw?: typeof robotBuild; request?: typeof chestRequest;
};

type Thing = { name: string; x: number; y: number };
export type Site = {
  version: string; visible: boolean; item: boolean; stack: number; full: number;
  recipe?: { name: string; enabled: boolean; machines: string[]; fluid: boolean; /** The fluid ingredients. */ fluids?: { name: string; amount: number }[]; /** A product is a fluid. */ spills?: boolean; /** For one fluid ingredient and a machine with a fluid input: how it faces and the pipe's tile from its middle. */ port?: { direction: number; x: number; y: number }; products: number; surface?: string; /** Seconds for one craft, pieces of the item from it, and the force's bonus. */ rate: Rate; /** The item is placed, worn or put into a slot. */ built: boolean; /** It takes productivity modules. */ productive?: boolean; ingredients: { name: string; amount: number }[] };
  /** The item has recipes, but none for an assembling machine. */
  otherwise?: string[];
  blocks: Thing[]; ores: Thing[]; ghosts: Thing[]; near: Thing[]; water: number;
  /** A pipe that may bring the fluid is on the pipe's tile already, built or a ghost. */ piped?: boolean;
  /** Fluid boxes with another fluid that a pipe on the pipe's tile would join. */ foreign?: (Thing & { fluid: string })[];
  /** A pipe run at the pipe's tile was not fully read (the limit, or out of sight): another fluid may be on it. */ unchecked?: boolean;
  /** The network whose logistic square holds both chests. */
  network?: { id: number; free: number; all: number };
  /** Parts outside the construction squares of that network. */
  unreached: PartKey[];
  port?: { x: number; y: number; half: number };
  unpowered: PartKey[];
  /** What provider, storage and buffer chests of the network hold, and the bag. */
  supply: Record<string, number>; bag: Record<string, number>;
  cell: CellState;
  /** Machines with this recipe that already have both chests of a cell. */
  cells: Standing[];
  /** Speed and module slots of the machines a cell may have, and what each speed module adds. */
  kinds: Kinds; speeds: Record<string, number>; /** What a logistic robot carries. */ load: number;
  /** What could not be read. */
  unread: string[];
};
export type MallResult = {
  ok: boolean; reason?: string; line?: string; next?: string; placed?: string[]; stands?: string[]; waits?: string[];
  problems?: string[]; notes?: string[]; missing_parts?: Record<string, number>; not_in_network?: string[]; cell?: Record<string, unknown>;
  /** The cells of the item, each with what it makes a minute, and all of them together. */ cells?: string[]; per_minute?: number; poles?: string[]; /** Requests that were too small and are not any more, and ticks for buffer chests set. */ mended?: string[];
  /** New cells whose machine or inserters have no power yet, each with the pole they wait for. */ unfinished?: string[];
};

const CELL_LUA = SLOTS_LUA + `local WALK = ${WALK}
local P = game.get_player(A.player)
local surf, force = P.surface, P.force
local unread = {}
local function try(what, f) local ok, v = pcall(f) if ok then return v end unread[#unread+1] = what .. ': ' .. tostring(v):sub(1, 120) end
local function nameof(v) if type(v) ~= 'table' and type(v) ~= 'userdata' then return v end local n = v.name if type(n) == 'string' or n == nil then return n end return n.name end
local function inner(e) return e.name == 'entity-ghost' and e.ghost_name or e.name end
local function innertype(e) return e.name == 'entity-ghost' and e.ghost_type or e.type end
local KIND = {machine = 'assembling-machine', requester = 'logistic-container', buffer = 'logistic-container', feeder = 'inserter', taker = 'inserter'}
local function partat(k, x, y)
  local o = A.parts[k]
  for _, e in ipairs(surf.find_entities_filtered{position = {x + o.x, y + o.y}, force = force}) do
    if (e.name == 'entity-ghost' or e.unit_number) and innertype(e) == KIND[k] and math.abs(e.position.x - x - o.x) < 0.1 and math.abs(e.position.y - y - o.y) < 0.1 then return e end
  end
end
local function cellat(x, y)
  local found, o = {}, {}
  for k in pairs(A.parts) do found[k] = partat(k, x, y) end
  for k, e in pairs(found) do
    local p = {name = inner(e), ghost = e.name == 'entity-ghost', direction = e.direction}
    if k == 'machine' then p.recipe = try('recipe', function() local r = e.get_recipe() return r and r.name end)
    elseif KIND[k] == 'logistic-container' then
      p.requests = try('requests of the ' .. k .. ' chest', function()
        local l, s = {}, e.get_logistic_sections()
        for _, q in ipairs(s and s.sections or {}) do if q.active then for _, r in ipairs(slots(q)) do l[#l+1] = {name = r.name, count = r.min} end end end
        return l
      end)
      if k == 'requester' and inner(e) == 'requester-chest' then p.from_buffers = try('request from buffer chests', function() return e.request_from_buffers end) end
    end
    if k ~= 'machine' and k ~= 'requester' then
      try('control of the ' .. k, function()
        local c = e.get_control_behavior()
        if not c then return end
        if k == 'buffer' then p.reads = c.read_contents return end
        local w = c.circuit_condition
        p.condition = {on = c.circuit_enable_disable, signal = w and w.first_signal and nameof(w.first_signal) or nil, comparator = w and w.comparator or nil, constant = w and w.constant or nil}
      end)
    end
    if k == 'feeder' then
      p.red = try('red wire', function()
        local l, w = {}, e.get_wire_connector(defines.wire_connector_id.circuit_red, false)
        for _, c in pairs(w and w.connections or {}) do
          local q = c.target.owner.position
          for n, at in pairs(A.parts) do if math.abs(q.x - x - at.x) < 0.1 and math.abs(q.y - y - at.y) < 0.1 then l[#l+1] = n end end
        end
        return l
      end)
    end
    o[k] = p
  end
  return o
end
local function ghostsnear(r)
  local l = {}
  for _, e in ipairs(surf.find_entities_filtered{area = {{A.x - r, A.y - r}, {A.x + r, A.y + r}}, name = 'entity-ghost'}) do l[#l+1] = {name = e.ghost_name, x = e.position.x, y = e.position.y} end
  return l
end
-- what lies on a piece of ground that a cell or a pole could not be built on
local function ground(area, o, skip)
for _, e in ipairs(surf.find_entities_filtered{area = area}) do
  local at = {name = e.name, x = e.position.x, y = e.position.y}
  if skip and skip(e) then
  elseif e.name == 'entity-ghost' or e.name == 'tile-ghost' then at.name = e.ghost_name o.ghosts[#o.ghosts+1] = at
  elseif e.type == 'resource' then o.ores[#o.ores+1] = at
  elseif e.type ~= 'character' then
    local m = e.prototype.collision_mask
    local l = m and m.layers or {}
    -- pipe-to-ground and rail signals have only is_lower_object of these; items on the ground have it too and are no obstacle
    if l.object or l.is_object or l.player or (l.is_lower_object and e.type ~= 'item-entity') then o.blocks[#o.blocks+1] = at end
  end
end
-- shallow water and shallow oil let a player walk and nothing be built: they have water_tile only
o.water = (o.water or 0) + #surf.find_tiles_filtered{area = area, collision_mask = {'player', 'water_tile'}}
end
local function tilebox(x, y) return {{x - 0.45, y - 0.45}, {x + 0.45, y + 0.45}} end
local function chunk(x, y) return {math.floor(x / 32), math.floor(y / 32)} end
-- The box with another fluid that a fluid box belongs to: what it, and what is joined to it by pipes and tanks, holds or is set to.
-- A machine's input is no part of the pipes' segment (the segment has no filter from it), so the run is walked, where it is in sight.
-- One limit for the whole query (the box asked about is always read), and each run is walked once. The third answer: not all of the
-- run was read, the limit was reached or a part of it is out of sight.
local runs, left = {}, WALK
local function alien(entity, index, fluid)
  local first = entity.unit_number .. ':' .. index .. ':' .. fluid
  local known = runs[first]
  if known then return known.e, known.name, known.short end
  local todo, seen, mine, found, n = {{entity, index}}, {[first] = true}, {first}, {}, 0
  while todo[1] do
    if n > 0 then
      if left <= 0 then found.short = true break end
      left = left - 1
    end
    local b = table.remove(todo)
    local e, i = b[1], b[2]
    n = n + 1
    local f = e.get_fluid(i) or e.get_fluid_filter(i)
    if f and f.name ~= fluid then found = {e = e, name = f.name} break end
    if e.type == 'pipe' or e.type == 'pipe-to-ground' or e.type == 'storage-tank' then
      for _, c in ipairs(e.get_fluid_box_pipe_connections(i) or {}) do
        local t = c.target
        if t then
          if force.is_chunk_visible(surf, chunk(t.position.x, t.position.y)) then
            local k = t.unit_number .. ':' .. c.target_fluidbox_index .. ':' .. fluid
            if not seen[k] then
              seen[k] = true
              todo[#todo+1] = {t, c.target_fluidbox_index}
              -- what is joined by pipes and tanks has one answer; a machine's box has its own
              if t.type == 'pipe' or t.type == 'pipe-to-ground' or t.type == 'storage-tank' then mine[#mine+1] = k end
            end
          else found.short = true end
        end
      end
    end
  end
  for _, k in ipairs(mine) do runs[k] = found end
  return found.e, found.name, found.short
end
-- fluid boxes beside a tile whose connection leads onto it and that hold another fluid: a pipe there would join them. Only what
-- the map shows: own and neutral on charted land, another force's where seen now. True: a run was not fully read.
local function foreign(x, y, fluid, out)
  local short = false
  for _, e in ipairs(surf.find_entities_filtered{area = {{x - 1.4, y - 1.4}, {x + 1.4, y + 1.4}}}) do
    if e.type ~= 'character' and e.type ~= 'entity-ghost' and e.fluids_count > 0 and force.is_chunk_charted(surf, chunk(e.position.x, e.position.y))
      and (e.force == force or e.force.name == 'neutral' or force.is_chunk_visible(surf, chunk(e.position.x, e.position.y))) then
      for i = 1, e.fluids_count do
        for _, c in ipairs(e.get_fluid_box_pipe_connections(i) or {}) do
          local t = c.target_position
          if c.connection_type ~= 'underground' and math.floor(t.x) == math.floor(x) and math.floor(t.y) == math.floor(y) then
            local _, other, cut = alien(e, i, fluid)
            if other then out[#out+1] = {name = e.name, x = e.position.x, y = e.position.y, fluid = other} elseif cut then short = true end
          end
        end
      end
    end
  end
  return short
end
-- A pipe on the pipe's tile is no obstacle: it was laid first, or a row of cells shares it. It may be a ghost; an underground one opens
-- toward the machine; a built one and what it is joined to hold nothing or this fluid. Another fluid goes to foreign, to be named.
local function piped(port, fluid, g)
  local open = port.y < -1 and 8 or port.x > 1 and 12 or 4
  return function(e)
    local t = innertype(e)
    if (t ~= 'pipe' and t ~= 'pipe-to-ground') or (t == 'pipe-to-ground' and e.direction ~= open) then return false end
    return try('the pipe at ' .. e.position.x .. ', ' .. e.position.y, function()
      if e.name ~= 'entity-ghost' then
        local x, other, cut = alien(e, 1, fluid)
        if cut and not other then g.unchecked = true end
        if other then
          if g.foreign then g.foreign[#g.foreign+1] = {name = x.name, x = x.position.x, y = x.position.y, fluid = other} end
          g.wrong = true
          return true
        end
      end
      g.piped = true
      return true
    end) or false
  end
end
`;
/** The cell at a place as it stands or is drawn, with every setting, and the ghosts round it. */
export const CELL_READ = CELL_LUA + `return helpers.table_to_json{cell = cellat(A.x, A.y), near = ghostsnear(A.stray), unread = unread}`;

export const SITE = CELL_LUA + `local G = A.ground
local o = {version = helpers.game_version, stack = 0, full = 0, blocks = {}, ores = {}, ghosts = {}, near = ghostsnear(A.stray), water = 0, unreached = {}, unpowered = {}, supply = {}, bag = {}, cells = {}, kinds = {}, speeds = {}}
local item = prototypes.item[A.item]
o.item = item ~= nil
o.visible = true
o.unread = unread
for _, c in ipairs{{G.x1, G.y1}, {G.x2, G.y1}, {G.x1, G.y2}, {G.x2, G.y2}} do if not force.is_chunk_visible(surf, chunk(A.x + c[1], A.y + c[2])) then o.visible = false end end
if not item then return helpers.table_to_json(o) end
o.stack = item.stack_size
o.load = 1 + force.worker_robots_storage_bonus
o.full = (prototypes.entity[A.buffer].get_inventory_size(defines.inventory.chest) or 0) * item.stack_size

-- the recipe: the one named like the item, else the first by name; only what an assembling machine can make
local function makes(r) for _, p in ipairs(r.products) do if p.type == 'item' and p.name == A.item then return true end end return false end
local function machines(r)
  local l = {}
  for _, m in ipairs(A.machines) do
    local p, fits = prototypes.entity[m], false
    for _, c in ipairs(r.categories) do if p and p.crafting_categories[c] then fits = true end end
    if fits and #r.ingredients <= (p.ingredient_count or 255) then l[#l+1] = m end
  end
  return l
end
-- how a machine faces so that its fluid input is not at the south, where the inserters and chests are, and the tile the pipe then joins on
local function port(m)
  for _, f in ipairs(prototypes.entity[m].fluidbox_prototypes or {}) do
    if f.production_type == 'input' then
      for _, c in ipairs(f.pipe_connections) do
        for _, k in ipairs{1, 2, 4, 3} do
          local d = (c.direction + (k - 1) * 4) % 16
          if d ~= 8 then
            local p = c.positions[k]
            return {direction = (k - 1) * 4, x = p.x + (d == 4 and 1 or d == 12 and -1 or 0), y = p.y + (d == 0 and -1 or 0)}
          end
        end
      end
    end
  end
end
local pick, other = nil, {}
local function look(r)
  if not r or not makes(r) or r.prototype.hidden then return end
  if #machines(r) == 0 then other[#other+1] = r.name return end
  if not pick or (r.enabled and not pick.enabled) or (r.enabled == pick.enabled and pick.name ~= A.item and (r.name == A.item or r.name < pick.name)) then pick = r end
end
for _, r in pairs(force.recipes) do look(r) end
if pick then
  local q = {name = pick.name, enabled = pick.enabled, machines = machines(pick), fluid = false, fluids = {}, spills = false, products = #pick.products, ingredients = {}, built = (item.place_result or item.place_as_equipment_result or item.type == 'module' or item.type == 'armor' or item.type == 'gun') and true or false, rate = {energy = pick.energy, amount = 1, bonus = pick.productivity_bonus or 0}}
  q.productive = try('modules of ' .. pick.name, function() local effects = pick.prototype.allowed_effects return effects ~= nil and effects.productivity == true end)
  for _, i in ipairs(pick.ingredients) do if i.type == 'fluid' then q.fluid = true q.fluids[#q.fluids+1] = {name = i.name, amount = i.amount} else q.ingredients[#q.ingredients+1] = {name = i.name, amount = i.amount} end end
  for _, p in ipairs(pick.products) do if p.type == 'fluid' then q.fluid, q.spills = true, true elseif p.name == A.item then q.rate.amount = (p.amount or (p.amount_min + p.amount_max) / 2) * (p.probability or 1) end end
  if #q.fluids == 1 and not q.spills then
    local fed = {}
    for _, m in ipairs(q.machines) do
      local p = try('fluid input of ' .. m, function() return port(m) end)
      if p then fed[#fed+1] = m q.port = q.port or p end
    end
    if #fed > 0 then q.machines = fed end
  end
  for _, m in ipairs(q.machines) do local proto = prototypes.entity[m] o.kinds[m] = {speed = proto.get_crafting_speed(), slots = proto.module_inventory_size or 0} end
  for _, n in ipairs(A.speeds) do local i = prototypes.item[n] o.speeds[n] = i and i.module_effects and i.module_effects.speed or nil end
  for _, c in ipairs(pick.prototype.surface_conditions or {}) do
    local v = surf.get_property(c.property)
    if v and (v < c.min or v > c.max) then q.surface = c.property .. ' ' .. v end
  end
  o.recipe = q
elseif #other > 0 then o.otherwise = other end
if not o.visible then return helpers.table_to_json(o) end

-- the ground
ground({{A.x + G.x1 + 0.05, A.y + G.y1 + 0.05}, {A.x + G.x2 - 0.05, A.y + G.y2 - 0.05}}, o)
local pipe = o.recipe and o.recipe.port
if pipe then
  o.foreign = {}
  if force.is_chunk_visible(surf, chunk(A.x + pipe.x, A.y + pipe.y)) then
    ground(tilebox(A.x + pipe.x, A.y + pipe.y), o, piped(pipe, o.recipe.fluids[1].name, o))
    if foreign(A.x + pipe.x, A.y + pipe.y, o.recipe.fluids[1].name, o.foreign) then o.unchecked = true end
  else o.visible = false return helpers.table_to_json(o) end
end

-- robots
local function spot(k) return {x = A.x + A.parts[k].x, y = A.y + A.parts[k].y} end
local n1, n2 = surf.find_logistic_network_by_position(spot('requester'), force), surf.find_logistic_network_by_position(spot('buffer'), force)
local net = n1 and n2 and n1.network_id == n2.network_id and n1 or nil
if net then
  o.network = {id = net.network_id, free = net.available_construction_robots, all = net.all_construction_robots}
  for k in pairs(A.parts) do
    local hit = false
    for _, n in pairs(surf.find_logistic_networks_by_construction_area(spot(k), force)) do if n.network_id == net.network_id then hit = true end end
    if not hit then o.unreached[#o.unreached+1] = k end
  end
end
local best
for _, e in ipairs(surf.find_entities_filtered{type = 'roboport', force = force}) do
  local c, d = e.logistic_cell, (e.position.x - A.x) ^ 2 + (e.position.y - A.y) ^ 2
  if c and (not best or d < best) then best = d o.port = {x = e.position.x, y = e.position.y, half = c.logistic_radius} end
end

-- power: a pole on a network whose supply area touches the part
local poles = surf.find_entities_filtered{type = 'electric-pole', force = force, area = {{A.x - 24, A.y - 24}, {A.x + 24, A.y + 24}}}
for k, half in pairs{machine = 1.5, feeder = 0.4, taker = 0.4} do
  local at, hit = spot(k), false
  for _, p in ipairs(poles) do
    local d = p.prototype.get_supply_area_distance(p.quality) + half
    if p.electric_network_id and math.abs(p.position.x - at.x) < d and math.abs(p.position.y - at.y) < d then hit = true end
  end
  if not hit then o.unpowered[#o.unpowered+1] = k end
end

-- what is there of ingredients and parts
local names, inv = {}, P.get_main_inventory()
for _, n in ipairs(A.stock) do names[n] = true end
for _, i in ipairs(o.recipe and o.recipe.ingredients or {}) do names[i.name] = true end
for n in pairs(names) do
  if net then o.supply[n] = net.get_item_count(n) end -- storage, provider and buffer chests, never requester chests
  o.bag[n] = inv and inv.get_item_count(n) or 0
end

-- cells of this item, where the map shows them live
if pick then
  local function cell(e)
    if not force.is_chunk_visible(surf, chunk(e.position.x, e.position.y)) then return end
    local r = e.get_recipe()
    if not r or r.name ~= pick.name then return end
    local a, b = partat('requester', e.position.x, e.position.y), partat('buffer', e.position.x, e.position.y)
    if not (a and b and inner(a) == A.requester and inner(b) == A.buffer) then return end
    local x, y = e.position.x, e.position.y
    local f, k = partat('feeder', x, y), partat('taker', x, y)
    local q = {name = inner(e), x = x, y = y, ghost = false}
    for _, p in ipairs{e, a, b, f or e, k or e} do if p.name == 'entity-ghost' then q.ghost = true end end
    local n = surf.find_logistic_network_by_position(a.position, force)
    q.net = n and n.network_id or nil
    o.cells[#o.cells+1] = q
    -- the icon of no power on machine and inserters, and the nearest pole
    try('power of the cell at ' .. x .. ', ' .. y, function()
      q.dark = {}
      for part, z in pairs{machine = e, feeder = f, taker = k} do
        -- one that its condition holds back does not say no_power, so the line counts too
        if z.name ~= 'entity-ghost' and (z.status == defines.entity_status.no_power or z.status == defines.entity_status.not_plugged_in_electric_network or not z.electric_network_id and z.prototype.electric_energy_source_prototype) then
          local d, best, far = {part = part, x = z.position.x, y = z.position.y, plugged = z.electric_network_id ~= nil}, nil, nil
          for _, p in ipairs(surf.find_entities_filtered{type = 'electric-pole', force = force, area = {{d.x - 24, d.y - 24}, {d.x + 24, d.y + 24}}}) do
            local l = (p.position.x - d.x) ^ 2 + (p.position.y - d.y) ^ 2
            if not far or l < far then best, far = p, l end
          end
          if best then d.pole = {name = best.name, x = best.position.x, y = best.position.y} end
          q.dark[#q.dark+1] = d
        end
      end
    end)
    if q.ghost then return end
    -- what the machine's hover panel, its slots and the two chests show
    try('state of the cell at ' .. x .. ', ' .. y, function()
      for s, v in pairs(defines.entity_status) do if v == e.status then q.status = s end end
      q.speed, q.bonus = e.crafting_speed, e.productivity_bonus
      local m = e.get_module_inventory()
      if m then q.slots, q.empty = #m, m.count_empty_stacks() end
      for _, i in ipairs(r.ingredients) do
        if i.type == 'fluid' and e.status ~= defines.entity_status.working and e.get_fluid_count(i.name) < i.amount then
          q.dry = i.name
          if pipe and force.is_chunk_visible(surf, chunk(x + pipe.x, y + pipe.y)) then
            local g = {blocks = {}, ores = {}, ghosts = {}, foreign = {}}
            ground(tilebox(x + pipe.x, y + pipe.y), g, piped(pipe, i.name, g))
            q.piped = g.piped
            -- what is there instead of a pipe that can bring it
            local other, thing = g.foreign[1], g.blocks[1] or g.ghosts[1]
            if other then q.wrong = {fluid = other.fluid} elseif thing then q.wrong = {name = thing.name, ghost = g.blocks[1] == nil} end
          end
        end
      end
      q.have = b.get_inventory(defines.inventory.chest).get_item_count(A.item)
      local c = f and f.get_control_behavior()
      local w = c and c.circuit_enable_disable and c.circuit_condition
      if w and w.first_signal and nameof(w.first_signal) == A.item and w.comparator == '<' then q.target = w.constant end
      local put, box = e.get_inventory(defines.inventory.crafter_input), a.get_inventory(defines.inventory.chest)
      q.lacks, q.asks, q.buffers = {}, {}, a.request_from_buffers
      for _, l in ipairs(a.get_logistic_sections().sections) do if l.active then for _, i in ipairs(slots(l)) do q.asks[#q.asks+1] = {name = i.name, count = i.min} end end end
      for _, i in ipairs(r.ingredients) do
        if i.type ~= 'fluid' and box.get_item_count(i.name) + (put and put.get_item_count(i.name) or 0) < i.amount then q.lacks[#q.lacks+1] = i.name end
      end
    end)
  end
  for _, e in ipairs(surf.find_entities_filtered{type = 'assembling-machine', force = force}) do cell(e) end
  for _, e in ipairs(surf.find_entities_filtered{ghost_type = 'assembling-machine', force = force}) do cell(e) end
end
o.cell = cellat(A.x, A.y)
return helpers.table_to_json(o)`;

/** Which of these places on the map are free for a cell and in the logistic square of one network, and the poles and pole kinds there are. */
export const ROOM = CELL_LUA + `local G = A.ground
local o = {free = {}, piped = {}, unchecked = {}, poles = {}, kinds = {}, stock = {}}
local function clear(area, skip, g) g = g or {} g.blocks, g.ores, g.ghosts = {}, {}, {} ground(area, g, skip) return #g.blocks + #g.ores + #g.ghosts + g.water == 0 end
for i, c in ipairs(A.spots) do
  local a, b = A.parts.requester, A.parts.buffer
  local n = surf.find_logistic_network_by_position({c.x + a.x, c.y + a.y}, force)
  local m = n and surf.find_logistic_network_by_position({c.x + b.x, c.y + b.y}, force)
  o.free[i] = m ~= nil and m.network_id == n.network_id and (not A.net or n.network_id == A.net)
    and force.is_chunk_visible(surf, chunk(c.x + G.x1, c.y + G.y1)) and force.is_chunk_visible(surf, chunk(c.x + G.x2, c.y + G.y2))
    and clear{{c.x + G.x1 + 0.05, c.y + G.y1 + 0.05}, {c.x + G.x2 - 0.05, c.y + G.y2 - 0.05}}
  if A.port then
    -- both lists are full: a list with holes does not arrive as a list
    o.piped[i], o.unchecked[i] = false, false
    local x, y, other, g = c.x + A.port.x, c.y + A.port.y, {}, {}
    if o.free[i] then o.free[i] = force.is_chunk_visible(surf, chunk(x, y)) and clear(tilebox(x, y), piped(A.port, A.port.fluid, g), g) and not g.wrong end
    if o.free[i] then
      local cut = foreign(x, y, A.port.fluid, other)
      o.free[i] = #other == 0
      o.piped[i], o.unchecked[i] = g.piped == true, g.unchecked == true or cut
    end
  end
end
-- the line that feeds the nearest roboport is the network's; poles that are only drawn yet will join it
local port, best
for _, e in ipairs(surf.find_entities_filtered{type = 'roboport', force = force}) do
  local d = (e.position.x - A.x) ^ 2 + (e.position.y - A.y) ^ 2
  if e.logistic_cell and (not best or d < best) then best, port = d, e end
end
local area, line = {{A.x - A.shown, A.y - A.shown}, {A.x + A.shown, A.y + A.shown}}, port and port.electric_network_id
local function pole(name, p, q)
  local k = prototypes.entity[name]
  o.poles[#o.poles+1] = {name = name, x = p.x, y = p.y, half = k.get_supply_area_distance(q), wire = k.get_max_wire_distance(q)}
end
for _, e in ipairs(surf.find_entities_filtered{type = 'electric-pole', force = force, area = area}) do
  if e.electric_network_id and (not line or e.electric_network_id == line) then pole(e.name, e.position, e.quality) end
end
for _, e in ipairs(surf.find_entities_filtered{ghost_type = 'electric-pole', force = force, area = area}) do pole(e.ghost_name, e.position, e.quality) end
for _, n in ipairs(A.kinds) do
  local k, r = prototypes.entity[n], force.recipes[n]
  if k then o.kinds[n] = {known = r ~= nil and r.enabled, half = k.get_supply_area_distance(), wire = k.get_max_wire_distance(), width = k.tile_width} end
end
return helpers.table_to_json(o)`;
/** The turrets that can shoot and the machines round a place, as the open map shows them. */
export const RING = `local P = game.get_player(A.player)
local S, o = defines.entity_status, {turrets = {}, machines = {}}
for k, types in pairs{turrets = {'ammo-turret', 'electric-turret', 'fluid-turret'}, machines = {'assembling-machine', 'furnace', 'mining-drill', 'lab'}} do
  for _, e in ipairs(P.surface.find_entities_filtered{type = types, force = P.force, area = {{A.x - A.shown, A.y - A.shown}, {A.x + A.shown, A.y + A.shown}}}) do
    if k == 'machines' or not (e.status == S.no_power or e.status == S.not_plugged_in_electric_network or e.status == S.no_ammo) then o[k][#o[k]+1] = {x = e.position.x, y = e.position.y} end
  end
end
return helpers.table_to_json(o)`;
/** Which of these rectangles nothing stands on. */
export const BARE = CELL_LUA + `local o = {}
for i, b in ipairs(A.boxes) do
  local g = {blocks = {}, ores = {}, ghosts = {}}
  ground({{b.left_top.x + 0.05, b.left_top.y + 0.05}, {b.right_bottom.x - 0.05, b.right_bottom.y - 0.05}}, g)
  o[i] = #g.blocks + #g.ores + #g.ghosts + g.water == 0
end
return helpers.table_to_json(o)`;

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const table = <T>(v: unknown): Record<string, T> => (v && !Array.isArray(v) ? (v as Record<string, T>) : {});
/** Lua's empty table comes as {} for a list: the lists of a cell's parts are put right. */
const cellIn = (v: unknown): CellState => Object.fromEntries(Object.entries(table<Record<string, unknown>>(v)).map(([k, p]) => [k, { ...p, ...('requests' in p ? { requests: arr(p.requests) } : {}), ...('red' in p ? { red: arr(p.red) } : {}) }])) as CellState;
const DARK_ORDER: Dark['part'][] = ['machine', 'feeder', 'taker'];
type Eyes = Pick<Player, 'bridge' | 'name'>;
const args = (h: Eyes, at: Pos) => ({ player: h.name, x: at.x, y: at.y, parts: CELL, stray: STRAY });

export async function readCell(h: Eyes, at: Pos): Promise<Pick<Site, 'cell' | 'near' | 'unread'>> {
  const r = await query(h.bridge, CELL_READ, args(h, at));
  return { cell: cellIn(r.cell), near: arr(r.near), unread: arr(r.unread) };
}
export async function readMallSite(h: Eyes, item: string, at: Pos): Promise<Site> {
  const r = await query(h.bridge, SITE, { ...args(h, at), item, ground: GROUND, machines: MACHINES, requester: REQUESTER, buffer: BUFFER, stock: [...MACHINES, REQUESTER, BUFFER, INSERTER, ...POLES, ...SPEEDS], speeds: SPEEDS });
  return {
    ...r, blocks: arr(r.blocks), ores: arr(r.ores), ghosts: arr(r.ghosts), near: arr(r.near), unreached: arr(r.unreached), unpowered: arr(r.unpowered), unread: arr(r.unread),
    cells: arr<Standing>(r.cells).map((c) => ({ ...c, ...(c.lacks ? { lacks: arr<string>(c.lacks), asks: arr<{ name: string; count: number }>(c.asks) } : {}), ...(c.dark ? { dark: arr<Dark>(c.dark).sort((a, b) => DARK_ORDER.indexOf(a.part) - DARK_ORDER.indexOf(b.part)) } : {}) })), kinds: table(r.kinds), speeds: table(r.speeds),
    supply: table(r.supply), bag: table(r.bag), cell: cellIn(r.cell), ...(r.recipe ? { recipe: { ...r.recipe, machines: arr(r.recipe.machines), ingredients: arr(r.recipe.ingredients), ...(r.recipe.fluids ? { fluids: arr(r.recipe.fluids) } : {}) } } : {}), ...(r.foreign ? { foreign: arr(r.foreign) } : {}),
  };
}

export type Room = { free: boolean[]; /** By spot: a suitable pipe is on the pipe's tile. */ piped: boolean[]; /** By spot: a pipe run there was not fully read. */ unchecked: boolean[]; poles: Pole[]; kinds: Record<string, PoleKind> };
/** at: the middle of what the map shows. net: only places in this network. */
export async function readMallRoom(h: Eyes, at: Pos, list: Pos[], net?: number, /** Of a fluid cell: the pipe's tile from the middle, to be free too. */ port?: { x: number; y: number; fluid: string }): Promise<Room> {
  const r = await query(h.bridge, ROOM, { ...args(h, at), ground: GROUND, spots: list, shown: SHOWN, kinds: POLES, ...(net === undefined ? {} : { net }), ...(port ? { port } : {}) });
  return { free: arr(r.free), piped: arr(r.piped), unchecked: arr(r.unchecked), poles: arr(r.poles), kinds: table(r.kinds) };
}
export async function readRing(h: Eyes, at: Pos): Promise<Ring> {
  const r = await query(h.bridge, RING, { player: h.name, x: at.x, y: at.y, shown: SHOWN });
  return { turrets: arr(r.turrets), machines: arr(r.machines) };
}
export const readBare = async (h: Eyes, boxes: Box[]): Promise<boolean[]> => (boxes.length ? arr<boolean>(await query(h.bridge, BARE, { ...args(h, boxes[0]!.left_top), boxes })) : []);

const spots = (l: Thing[]) => `${l.slice(0, 4).map((t) => `${t.name} at ${t.x}, ${t.y}`).join('; ')}${l.length > 4 ? ` and ${l.length - 4} more` : ''}`;
const far = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
/** The tile the pipe of a fluid cell at this place joins on. */
const pipeAt = (at: Pos, f: CellFluid): Pos => ({ x: at.x + f.pipe.x, y: at.y + f.pipe.y });
/** The ground a cell asks for: its own, and of a fluid cell the pipe's tile. */
const askedOf = (p: Pos, f?: CellFluid): Box => {
  const g = groundOf(p);
  if (!f) return g;
  const t = poleBox(pipeAt(p, f), 1);
  return { left_top: { x: Math.min(g.left_top.x, t.left_top.x), y: Math.min(g.left_top.y, t.left_top.y) }, right_bottom: { x: Math.max(g.right_bottom.x, t.right_bottom.x), y: Math.max(g.right_bottom.y, t.right_bottom.y) } };
};
/** The pipe tile of one cell, and whether a pipe is there. */
type Feed = { at: Pos; piped: boolean; unchecked?: boolean };
const tilesOf = (l: Feed[], f: CellFluid) => `the tile${l.length > 1 ? 's' : ''} ${l.map((q) => spotOf(pipeAt(q.at, f))).join(' and ')}`;
const uncheckedText = (l: Pos[]) => `the pipe run at ${l.map(spotOf).join(' and ')} was not fully checked for another fluid (too long, or partly out of sight): look along it before you join it`;
/** What the answer says of the fluid: where the pipe joins, and which tool lays it where none is. */
const pipeText = (l: Feed[], f: CellFluid): string => {
  const side = f.pipe.y < 0 ? 'north' : f.pipe.x > 0 ? 'east' : 'west', bare = l.filter((q) => !q.piped), short = l.filter((q) => q.unchecked);
  const there = !bare.length ? '; a pipe is there already' : `; none is there${bare.length < l.length ? ` at ${bare.map((q) => spotOf(pipeAt(q.at, f))).join(' and ')}` : ''} yet: route_pipe`;
  return `${f.name} comes by pipe to ${tilesOf(l, f)}, ${side} of the machine: a pipe must bring it there${there}${short.length ? `; ${uncheckedText(short.map((q) => pipeAt(q.at, f)))}` : ''}`;
};
/** The pipe's part of the next step, for all these cells. */
const pipeNext = (l: Feed[], f: CellFluid): string[] => {
  const bare = l.filter((q) => !q.piped), laid = l.filter((q) => q.piped);
  return [bare.length ? `route_pipe ${f.name} to ${tilesOf(bare, f)}` : '', laid.length ? `see that the pipe at ${laid.map((q) => spotOf(pipeAt(q.at, f))).join(' and ')} brings ${f.name}` : ''];
};
const same = (a: Thing, b: Thing) => a.name === b.name && Math.abs(a.x - b.x) < 0.1 && Math.abs(a.y - b.y) < 0.1;
/** What the cell takes to build: each part once more than stands. */
function partsNeeded(machine: string, cell: CellState): Record<string, number> {
  const out: Record<string, number> = {}, names = partNames(machine);
  for (const k of PARTS) if (!cell[k] || cell[k]!.ghost) { const n = cell[k]?.name ?? names[k]; out[n] = (out[n] ?? 0) + 1; }
  return out;
}

export type MallPlan = { spec?: CellSpec; /** Why nothing can be placed. */ stop: string[]; /** Why not at this place. */ place: string[]; /** What to do about it. */ next?: string; notes: string[]; missing: Record<string, number>; absent: string[]; /** The cell is there already, whole or in part. */ here: boolean };
/** What the read of the place means for this cell: pure. cells: how many shall stand, undefined when nobody said. */
export function mallPlan(s: Site, item: string, at: Pos, asked: number, cells?: number): MallPlan {
  const stop: string[] = [], place: string[] = [], notes: string[] = [], r = s.recipe, none: MallPlan = { stop, place, notes, missing: {}, absent: [], here: false };
  if (!s.item) { stop.push(`no such item: ${item}`); return none; }
  if (!r) { stop.push(s.otherwise?.length ? `${item} is not made in an assembling machine (its recipe: ${s.otherwise.slice(0, 3).join(', ')})` : `no recipe makes ${item}`); return none; }
  if (!r.enabled) stop.push(`the recipe ${r.name} is not unlocked yet`);
  const fluid = r.fluid && r.fluids?.length === 1 && !r.spills && r.port ? { name: r.fluids[0]!.name, direction: r.port.direction, pipe: { x: r.port.x, y: r.port.y } } : undefined;
  const unreadPort = s.unread.filter((u) => u.startsWith('fluid input of'));
  if (r.fluid && !fluid && !r.spills && r.fluids?.length === 1 && unreadPort.length) stop.push(`the recipe ${r.name} has a fluid, and where the pipe joins could not be read: ${unreadPort.join('; ')}`);
  else if (r.fluid && !fluid) stop.push(`the recipe ${r.name} ${r.spills ? 'has a fluid product: this cell has no pipe out' : (r.fluids?.length ?? 0) > 1 ? `has ${r.fluids!.length} fluids: this cell takes one` : r.fluids?.length ? `has a fluid, and ${r.machines.join(', ')} has no fluid input` : 'has a fluid: this cell has no pipe'}`);
  else if (r.products > 1) stop.push(`the recipe ${r.name} makes more than one thing: the buffer chest would fill with the other`);
  if (r.surface) stop.push(`the recipe ${r.name} cannot be made here (${r.surface})`);
  if (!s.visible) { stop.push(`${at.x}, ${at.y} is not in sight: walk there first`); return none; }
  const machine = r.machines.find((m) => (s.supply[m] ?? 0) + (s.bag[m] ?? 0) > 0) ?? r.machines[0];
  const share = Math.max(cells ?? 1, s.cells.length), usual = Math.max(Math.min(s.stack, TARGET), s.cells.reduce((n, c) => n + (c.target ?? 0), 0)), together = asked || usual;
  if (!Number.isInteger(together) || together < 1 || together > s.full * share) stop.push(`target is a whole number from 1 to ${s.full * share}, or 0 for ${usual}`);
  const target = Math.ceil(together / share);
  const spec: CellSpec = { item, recipe: r.name, machine, target, requests: wanted(r, s.cells.find((c) => far(c, at) < 0.1)?.speed ?? s.kinds[machine]?.speed ?? 1, s.load), full: s.full, ...(fluid ? { fluid } : {}) };
  const here = s.cells.some((c) => Math.abs(c.x - at.x) < 0.1 && Math.abs(c.y - at.y) < 0.1);
  let next: string | undefined;
  if (s.cells.length && (cells === undefined ? !here : cells > s.cells.length)) { // more machines do not help one that starves
    const still = s.cells.flatMap((c) => { const w = standsStill(c, s); return w ? [{ c, w }] : []; })[0], has = `${item} already has ${s.cells.length > 1 ? `${s.cells.length} cells` : 'a cell'}: ${spots(s.cells)}`;
    if (still) { stop.push(`${has}; the one at ${spotOf(still.c)} ${still.w.why}: more machines do not help`); next = still.w.next; }
    else if (cells === undefined) { const ways = waysToMore(s.cells, r.rate, s.kinds, s.speeds, s); stop.push(`${has}, ${ways}`); next = `one of these; call again with cells ${s.cells.length + 1} for one more beside it`; }
  }
  if (!here) {
    if (s.blocks.length) place.push(`the place is not free: ${spots(s.blocks)}`);
    if (s.ores.length) place.push(`ore there: ${[...new Set(s.ores.map((o) => o.name))].join(', ')}`);
    if (s.ghosts.length) place.push(`somebody has ghosts there, they are never overwritten: ${spots(s.ghosts)}`);
    if (s.water) place.push(`${s.water} tiles there are water or the like`);
    if (fluid && s.foreign?.length) place.push(`a pipe at ${spotOf(pipeAt(at, fluid))} would join another fluid: ${s.foreign.slice(0, 3).map((t) => `${t.fluid} of the ${t.name} at ${t.x}, ${t.y}`).join('; ')}`);
  }
  if (!s.network) place.push(`the two chests are not inside one roboport's logistic square${s.port ? ` (the nearest roboport, at ${s.port.x}, ${s.port.y}, carries ${s.port.half} tiles to each side)` : ': you have no roboport here'}`);
  if (here && s.unpowered.length && !s.cells.some((c) => far(c, at) < 0.1 && c.dark?.length)) notes.push(`no power at the ${s.unpowered.map((k) => ({ machine: 'machine', feeder: 'inserter to the machine', taker: 'inserter to the buffer chest' } as Record<string, string>)[k]).join(', ')}: fix_power`);
  if (here && fluid && s.unchecked) notes.push(uncheckedText([pipeAt(at, fluid)]));
  const absent = s.network ? r.ingredients.map((i) => i.name).filter((n) => !s.supply[n]) : [];
  if (absent.length) notes.push(`no provider, storage or buffer chest of the network holds ${absent.join(', ')}: the cell stands still until one does`);
  const need = partsNeeded(machine, here ? s.cell : {}), missing: Record<string, number> = {};
  for (const n of Object.keys(need)) need[n] = need[n]! * (here ? 1 : Math.max(1, (cells ?? 1) - s.cells.length));
  for (const [n, c] of Object.entries(need)) { const lack = c - (s.supply[n] ?? 0) - (s.bag[n] ?? 0); if (lack > 0) missing[n] = lack; }
  if (Object.keys(missing).length) notes.push(`parts neither in the network nor in your bag: ${Object.entries(missing).map(([n, c]) => `${c} ${n}`).join(', ')}`);
  const form = formNote(s.cells, cells === undefined ? (here ? 0 : 1) : Math.max(0, cells - s.cells.length), machine, s, s.kinds), unreadModules = s.unread.filter((u) => u.startsWith('modules of'));
  if (form) notes.push(form);
  if (unreadModules.length) notes.push(`not read whether the recipe takes productivity modules: ${unreadModules.join('; ')}`);
  if (s.network && !s.network.all) notes.push('the network has no construction robots: build_ghosts finishes the cell');
  else if (s.unreached.length) notes.push(`robots do not reach all of it (outside the construction square: ${s.unreached.join(', ')}): build_ghosts finishes the cell`);
  return { spec, stop, place, ...(next ? { next } : {}), notes, missing, absent, here };
}

/** The cell as it is now, into the answer: what stands, what waits, and what comes next. */
function report(res: MallResult, cell: CellState, at: Pos, s: Site, p: MallPlan, /** Of the cells just placed. */ feed?: Feed[]): void {
  const row = (k: PartKey) => `${cell[k]!.name} ${at.x + CELL[k].x}, ${at.y + CELL[k].y}`;
  res.stands = PARTS.filter((k) => cell[k] && !cell[k]!.ghost).map(row);
  res.waits = PARTS.filter((k) => cell[k]?.ghost).map(row);
  const byHand = `build_ghosts with x ${at.x}, y ${at.y + 1}`, robots = !!s.network?.all && !s.unreached.length;
  const lack = Object.entries(p.missing).map(([n, c]) => `${c} ${n}`).join(', ');
  const f = p.spec?.fluid, self = s.cells.find((c) => far(c, at) < 0.1);
  res.next = [
    ...(f ? pipeNext(feed ?? (self && !self.ghost && !self.dry ? [] : [{ at, piped: !!(s.piped || self?.piped) }]), f) : []),
    lack && res.waits.length ? `make or fetch ${lack}` : '',
    s.unpowered.length && !res.poles?.length ? `fix_power with ${cell.machine?.name ?? p.spec!.machine} at ${at.x}, ${at.y}` : '',
    res.waits.length ? (robots && !lack ? `robots build it; what still waits after 2 minutes: ${byHand}` : byHand) : '',
    p.absent.length ? `bring ${p.absent.join(', ')} into a provider or storage chest of the network` : '',
  ].filter(Boolean).join(', then ') || 'nothing: the cell works by itself';
}

export async function mallCell(h: MallHands, o: MallOptions): Promise<MallResult> {
  const res: MallResult = { ok: false }, item = o.item.trim(), snapped = (p: Pos): Pos => ({ x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + 0.5 }); // a machine of 3 tiles has its middle on a tile's middle
  const given = o.at && snapped(o.at);
  let clicked = false, busy = false, /** The name of the blueprint that was imported: it lies in the bag afterwards. */ used: string | undefined, shown: Pos | undefined, emptied: { ok: boolean; reason?: string; note?: string } = { ok: true };
  /** Set when the first thing is about to be placed: the places, the kinds of parts, and the ghosts that lay round the first place. */
  let tried: { places: Pos[]; kinds: string[]; before: Thing[] } | undefined;
  /** After a failure: what of the cell stands or is a ghost all the same, but for the cells reported as placed. */
  const leftBehind = async (): Promise<Thing[]> => {
    const out: Thing[] = [], { places, kinds, before } = tried!;
    for (const [i, at] of places.entries()) {
      const c = await readCell(h, at), parts = PARTS.flatMap((k) => (c.cell[k] ? [{ name: c.cell[k]!.name, x: at.x + CELL[k].x, y: at.y + CELL[k].y }] : []));
      out.push(...[...parts, ...(i ? [] : c.near.filter((g) => kinds.includes(g.name) && !before.some((b) => same(b, g))))].filter((t) => !out.some((b) => same(b, t)) && !res.placed?.includes(`${t.name} ${t.x}, ${t.y}`)));
    }
    return out;
  };
  /** The map panned to a place. It stays open until the looks are done. */
  const show = async (at: Pos): Promise<void> => {
    if (shown && Math.max(Math.abs(shown.x - at.x), Math.abs(shown.y - at.y)) <= PANNED) return;
    const m = await h.looks.map({ left_top: { x: at.x - SHOWN, y: at.y - SHOWN }, right_bottom: { x: at.x + SHOWN, y: at.y + SHOWN } }, { refresh: true, keepOpen: true });
    if (!m.ok) refuse(`the map did not show the place: ${m.reason}`);
    shown = at;
  };
  /** Each cell in words, and what all of them make a minute. */
  const count = (s: Site, added: Pos[] = [], machine = ''): void => {
    const rate = s.recipe!.rate, all: Standing[] = [...s.cells.filter((c) => !added.some((p) => far(p, c) < 0.1)), ...added.map((p) => ({ name: machine, ...p, ghost: true }))];
    if (!all.length) return;
    res.cells = all.map((c) => `${c.name} at ${spotOf(c)}: up to ${makes(c, rate, s.kinds)} a minute, ${stateOf(c, s, item)}`);
    res.per_minute = Math.round(10 * all.reduce((n, c) => n + makes(c, rate, s.kinds), 0)) / 10;
  };
  const bad = async (b: Box, what: { name: string; position: Pos }[]) => (await o.claimed?.(b)) ?? (await guardedPlaces(h.bridge, h.name, what)).find(Boolean);

  /** Raises the requests of cells that ask for too little (raise), and sets the tick for buffer chests where it lacks, at their chests. */
  const mend = async (s: Site, raise: (c: Standing) => boolean, meant: (c: Standing) => boolean): Promise<void> => {
    for (const c of s.cells) {
      const todo = raise(c) ? small(c, s) : [], tick = !c.ghost && noTick(c, item) && meant(c);
      if (!todo.length && !tick) continue;
      const chest = { x: c.x + CELL.requester.x, y: c.y + CELL.requester.y }, held = await o.claimed?.(groundOf(c));
      if (held) { (res.notes ??= []).push(`the requests of the cell at ${spotOf(c)} stay too small: ${held}`); continue; }
      const me = (await h.self()).position;
      if (far(me, chest) > REACH) { const w = await h.walkTo({ x: chest.x, y: chest.y + 2 }, 3, WALK_MS); if (!w.ok) { (res.notes ??= []).push(`the requests of the cell at ${spotOf(c)} stay too small: ${w.reason}`); continue; } }
      if (!todo.length) todo.push({ ...c.asks![0]!, want: c.asks![0]!.count }); // the same request again: only the tick is set
      for (const q of todo) {
        if (endWanted()) refuse('stopped while the requests were raised: something else came first. Next: call again');
        const r = await (o.request ?? chestRequest)(h, { name: REQUESTER, at: chest, item: q.name, count: q.want });
        if (r.ticked) { (res.mended ??= []).push(`tick for buffer chests at ${spotOf(chest)}`); c.buffers = true; }
        if (r.ok && q.want === q.count) { if (!r.ticked) (res.notes ??= []).push(`the requester chest at ${spotOf(chest)} takes nothing from buffer chests: ${r.line}`); }
        else if (r.ok) { (res.mended ??= []).push(`${q.name} ${q.count} to ${q.want} at ${spotOf(chest)}`); c.asks = [...c.asks!.filter((a) => a.name !== q.name), { name: q.name, count: q.want }]; }
        else (res.notes ??= []).push(`the request for ${q.name} at ${spotOf(chest)} stays ${q.count}: ${r.reason}`);
      }
    }
  };

  type Plan = { s: Site; p: MallPlan; places: Pos[]; poles: { name: string; x: number; y: number }[]; dark?: string; instead?: string; /** The pipe tiles of the places. */ feed?: Feed[] };
  /** What stands, where the cells go and how they get power: everything that is read before something is touched. */
  const plan = async (): Promise<Plan> => {
    try {
      const me = snapped((await h.self()).position), start = given ?? me;
      await show(start);
      let s = await readMallSite(h, item, start);
      const by = [...s.cells].sort((a, b) => far(a, start) - far(b, start))[0], away = by?.net !== undefined && by.net !== s.network?.id;
      if (away) { await show(by); s = { ...s, supply: (await readMallSite(h, item, by)).supply }; } // the cells live on the stock of their own network
      let p = mallPlan(s, item, start, o.target ?? 0, o.cells);
      const need = (o.cells ?? 1) - s.cells.length, none = { s, p, places: [], poles: [] };
      // A cell built by hand on these tiles: how it differs from the standard one.
      if (given && !p.here && p.spec && s.cell.machine?.recipe === p.spec.recipe) p.notes.push(`what stands at ${spotOf(given)} differs from the standard cell: ${cellFaults(s.cell, p.spec, MACHINES).join('; ')}`);
      const differs = p.notes.filter((n) => n.startsWith('what stands at'));
      if (!p.spec || p.stop.length || (p.here ? need <= 0 || o.cells === undefined : need <= 0)) return none;

      // ----- where -----
      const places = given && !p.here && !p.place.length ? [given] : [], port = s.port, square = (v: number, m: number, half: number) => Math.min(m + half - 6, Math.max(m - half + 6, v));
      const from = snapped(places[0] ?? by ?? (port && !s.network ? { x: square(start.x, port.x, port.half), y: square(start.y, port.y, port.half) } : start));
      await show(from);
      const net = s.cells.find((c) => c.net !== undefined)?.net ?? s.network?.id, machine = p.spec.machine;
      const f = p.spec.fluid, feed = f ? { ...f.pipe, fluid: f.name } : undefined;
      let room = await readMallRoom(h, from, [], net, feed), kept: string | undefined;
      let nests: Pos[] = [], ring: Ring = { turrets: [], machines: [] }, blind = '';
      try { // only advice: a cell is placed without it, too
        nests = (await knownTo(h.bridge)?.dangers() ?? seenSoFar(h.bridge)).filter((n) => !('died' in n));
        if (nests.length) ring = await readRing(h, from);
      } catch (e) {
        if (runningSignal()?.aborted) throw e;
        nests = [];
        blind = `not read whether turrets stand between the place and the nests: ${(e as Error).message}`;
      }
      const laid = new Set<string>(places.length && s.piped ? [spotOf(places[0]!)] : []);
      const short = new Set<string>(places.length && s.unchecked ? [spotOf(places[0]!)] : []);
      const claimed = (q: Pos) => bad(askedOf(q, f), [{ name: machine, position: q }]);
      for (const spotsOf of [() => gridSpots([...s.cells, ...places], { at: from, tiles: SEARCH }), () => allSpots(from, SEARCH, [...s.cells, ...places])]) {
        if (places.length >= need) break;
        const list = spotsOf();
        if (!list.length) continue;
        room = await readMallRoom(h, from, list, net, feed);
        list.forEach((q, i) => { if (room.piped[i]) laid.add(spotOf(q)); if (room.unchecked[i]) short.add(spotOf(q)); });
        const c = await choose(list.filter((_, i) => room.free[i]), need - places.length, [...s.cells, ...places], from, (q) => isLit(q, room.poles), claimed, (q) => !!openTo(q, nests, ring));
        places.push(...c.places);
        kept ??= c.kept;
      }
      if (places.length < need) {
        p.stop.push(`${places.length ? `only ${places.length} of ${need} places are free` : 'no free place'} within ${SEARCH} tiles of ${spotOf(from)} in the network's logistic square${kept ? ` (${kept})` : ''}`, ...(places.length ? [] : p.place));
        p.next = places.length ? `call again with cells ${s.cells.length + places.length}` : 'clear ground there, or build another roboport and call again with a place beside it';
        return none;
      }
      const power = await planPoles(places, room.poles, room.kinds, s, async (boxes) => readBare(h, boxes), f ? places.map((q) => poleBox(pipeAt(q, f), 1)) : []);
      for (const q of power.poles) { const why = await bad(poleBox(q, room.kinds[q.name]!.width), [{ name: q.name, position: q }]); if (why) power.why ??= `the way of the poles is closed at ${spotOf(q)}: ${why}`; }
      const first = places[0]!, instead = given && !p.here && p.place.length ? `${spotOf(given)} was not taken: ${p.place.join('; ')}` : undefined;
      if (first !== given || away) { // the plan is for the place chosen
        s = { ...await readMallSite(h, item, first), cells: s.cells }; // judged above
        p = mallPlan(s, item, first, o.target ?? 0, o.cells);
        p.notes.push(...differs);
        short[s.unchecked ? 'add' : 'delete'](spotOf(first)); // the read of the one place had the limit for itself
      }
      const open = places.flatMap((q) => { const n = openTo(q, nests, ring); return n ? [openText(q, n)] : []; })[0];
      if (open ?? blind) p.notes.push(open ?? blind);
      return { s, p, places, feed: places.map((q) => ({ at: q, piped: laid.has(spotOf(q)), unchecked: short.has(spotOf(q)) })), poles: power.poles, ...(power.why ? { dark: power.why } : {}), ...(instead ? { instead } : {}) };
    } finally { await cleanup(() => h.closeMap(), closing()); } // also after a failed look: keepOpen leaves it open
  };

  try {
    if (given && ![given.x, given.y].every(Number.isFinite)) refuse('x and y are the middle of the machine');
    if (o.cells !== undefined && !(Number.isInteger(o.cells) && o.cells >= 1 && o.cells <= MAX_CELLS)) refuse(`cells is a whole number from 1 to ${MAX_CELLS}`);
    const { s, p, places, poles, dark, instead, feed = [] } = await plan(), spec = p.spec, at = places[0] ?? given;
    const nothing = o.dryRun ? '' : 'nothing was placed: ';
    if (instead) p.notes.push(instead);
    if (p.notes.length) res.notes = p.notes;
    if (Object.keys(p.missing).length) res.missing_parts = p.missing;
    if (p.absent.length) res.not_in_network = p.absent;
    if (spec && s.cells.length) count(s);
    if (spec && at) res.cell = { machine: spec.machine, recipe: spec.recipe, at: spotOf(at), target: spec.target, requests: Object.fromEntries(spec.requests.map((r) => [r.name, r.count])), full_chest: spec.full, ...(spec.fluid ? { fluid: spec.fluid.name, pipe_tile: spotOf(pipeAt(at, spec.fluid)) } : {}) };
    const said = p.here && !!spec && !!given && !places.length && !(p.stop.length && (o.cells ?? 1) > s.cells.length);
    if (!o.dryRun && spec && (said || !p.stop.length)) {
      const own = (c: Standing) => !!given && far(c, given) < 0.1;
      await mend(s, (c) => own(c) || (!said && ofOneCraft(c, s)), (c) => own(c) || !said); // requests of another size were set by somebody
      if (res.mended) { count(s); if (said) s.cell = (await readCell(h, given!)).cell; }
    }
    if (said && spec && given) { // nothing is placed over it: only said how it is, and its requests raised
      const has = s.cell.feeder?.condition, target = has?.on && has.constant && (!o.target || has.constant === o.target) ? has.constant : spec.target; // no target named, or it is the only one that had it: the one it has
      const faults = cellFaults(s.cell, { ...spec, target }, MACHINES), self = s.cells.find((c) => far(c, given) < 0.1), dark = self?.dark?.length || self?.dry ? standsStill(self, s) : undefined;
      if (dark) faults.push(dark.why.replace(/^is /, ''));
      report(res, s.cell, given, s, p);
      if (s.unread.length) (res.notes ??= []).push(`not read: ${s.unread.join('; ')}`);
      res.problems = [...faults, ...p.stop, ...p.place];
      res.ok = !res.problems.length;
      res.line = `the cell of ${item} is here already${faults.length ? ', but not as it should be' : ''}; ${res.mended ? 'its requests were mended, nothing else changed' : 'nothing was changed'}`;
      if (!res.ok) { res.reason = `${res.line}: ${res.problems.join('; ')}`; res.next = o.dryRun && self && (small(self, s).length || noTick(self, item)) ? `call again with dry_run false: ${small(self, s).length ? 'it raises the requests' : 'it sets the tick for buffer chests'}` : dark ? dark.next : 'set the recipe with set_recipe and the requests with chest_request; for a wrong wire or condition take the five parts up and call again'; }
      if (!res.problems.length) delete res.problems;
      return res;
    }
    if (p.stop.length || !spec) { res.problems = p.stop; if (p.next) res.next = p.next; refuse(`${nothing}${p.stop.join('; ')}`); }
    if (!places.length || !at) { // as many stand as were asked for
      const still = s.cells.flatMap((c) => standsStill(c, s) ?? [])[0];
      const dim = s.cells.filter((c) => c.dark?.length);
      res.ok = !dim.length;
      res.line = `${s.cells.length} cells of ${item} stand already, ${o.cells} were asked for; ${res.mended ? 'requests were mended, nothing else changed' : 'nothing was changed'}`;
      if (dim.length) { res.problems = dim.map((c) => `the one at ${spotOf(c)} ${standsStill(c, s)!.why}`); res.reason = `${res.line}; ${res.problems.join('; ')}`; }
      res.next = still?.next ?? 'nothing: they work by themselves';
      return res;
    }
    const total = s.cells.length + places.length, where = places.map(spotOf).join('; ');
    // The new cells share the target; the condition of one that stands is not touched.
    const stock = places.length * spec!.target + s.cells.reduce((n, c) => n + (c.target ?? spec!.target), 0), more = s.cells.filter((c) => (c.target ?? 0) > spec!.target);
    const limit = `fewer than ${spec!.target}${total > 1 ? ` in its own chest, all ${total} cells together stop at ${stock}` : ''}`;
    if (more.length) (res.notes ??= p.notes).push(`the target is shared, ${spec!.target} for each new cell; ${more.map((c) => `the one at ${spotOf(c)} keeps its ${c.target}`).join(', ')}`);
    if (poles.length) res.poles = poles.map((q) => `${q.name} ${spotOf(q)}`);
    if (dark) { res.next = 'make or bring the poles, then call again'; refuse(`${nothing}${dark}`); }
    if (poles.length && !s.network!.all) { res.next = `build_plan with these poles: ${res.poles!.join('; ')}; then call again`; refuse(`${nothing}no pole reaches the place and the network has no construction robots to set them`); }
    if (o.dryRun) {
      res.ok = true;
      count(s, places, spec!.machine);
      res.line = `free: ${places.length === 1 ? `a cell of ${item} fits` : `${places.length} cells of ${item} fit`} at ${where}${poles.length ? `, with ${poles.length} new ${poles[0]!.name}` : ''}${p.notes.length ? ', see notes' : ', with power, robots, parts and ingredients'}; each would work while there are ${limit}${spec!.fluid ? `; ${pipeText(feed, spec!.fluid)}` : ''}`;
      res.next = 'call again with dry_run false';
      return res;
    }

    if (!await h.freeSlots()) refuse(`nothing was placed: ${NO_ROOM}`);
    const me = (await h.self()).position;
    if (Math.hypot(me.x - at.x, me.y - at.y) > NEAR) {
      if (at === given) { res.reason = 'out of reach'; return res; } // the wrapper walks there and calls again
      const w = await h.walkTo({ x: at.x, y: at.y + GROUND.y2 + 3 }, 6, WALK_MS);
      if (!w.ok) refuse(`nothing was placed: on the way to ${spotOf(at)}: ${w.reason}`);
    }
    // A teammate may have claimed the ground since it was chosen: on the way, or while the string was typed.
    const taken = async (b: Box, at: Pos) => { const why = await o.claimed?.(b); if (why) refuse(`nothing was placed: ${spotOf(at)}: ${why}. Next: call again`); };
    for (const q of places) await taken(askedOf(q, spec!.fluid), q);
    for (const q of poles) await taken(poleBox(q, q.name === 'substation' ? 2 : 1), q);
    tried = { places, kinds: Object.values(partNames(spec!.machine)), before: s.near };
    if (poles.length) { // power first: a cell without it is what nobody notices
      const r = await (o.draw ?? robotBuild)(h, { entities: poles, watchSeconds: 0, ...(o.drawing ? { drawing: o.drawing } : {}) });
      if (!r.ok) { if (r.next) res.next = r.next; refuse(`no cell was placed: its poles could not be drawn: ${r.reason}`); }
      if (r.bring?.length) (res.notes ??= []).push(`for the poles bring ${r.bring.join('; ')}`);
    }
    const stands: string[] = [], waits: string[] = [], unfinished: string[] = [];
    const fed: Feed[] = [];
    for (const [k, at] of places.entries()) {
      const middle = { x: at.x + MIDDLE.x, y: at.y + MIDDLE.y };
      if (endWanted()) refuse('nothing was placed: something else came first. Next: call again');
      // Robots do not build where somebody stands.
      const now0 = (await h.self()).position;
      if (now0.x > at.x + GROUND.x1 - 0.5 && now0.x < at.x + GROUND.x2 + 0.5 && now0.y > at.y + GROUND.y1 - 0.5 && now0.y < at.y + GROUND.y2 + 0.5) await h.walkTo({ x: at.x, y: at.y + GROUND.y2 + 2 }, 1, 15_000);
      const stand = await h.standForClick(middle, REACH);
      if (!stand.ok) refuse(`nothing was placed: no spot to click the place from (${stand.reason})`);

      busy = true;
      if (!k || (await readHand(h)).name !== 'blueprint') { // it stays in the hand from one cell to the next
        const print = cellBlueprint(spec!, s.version);
        used = print.label;
        const held = cellOf((await importString(h, encodeBlueprint(print))).entities);
        const wrong = [...cellFaults(held.cell, spec!), ...(held.extra ? [`${held.extra} parts too many`] : [])];
        if (wrong.length) refuse(`nothing was placed: the blueprint in the hand is not the cell: ${wrong.join('; ')}. Next: tell a person`);
      }
      // The place once more, now on screen: somebody may have built there meanwhile.
      const now = await readMallSite(h, item, at), there = [...now.blocks, ...now.ghosts, ...(now.foreign ?? [])];
      if (there.length || now.cells.length > s.cells.length + k) refuse(`nothing was placed: meanwhile there is ${spots(there.length ? there : now.cells)}`);
      await h.moveMouse(h.toScreen(middle, await h.view()));
      await pause(200);
      await taken(askedOf(at, spec!.fluid), at);
      const v = await h.view(); // the camera follows the body, so the point is worked out again right before the click
      if (v.render_mode !== 'game') refuse('nothing was placed: the map is open. Next: close_map, then call again');
      clicked = true;
      await h.click(h.toScreen(middle, v), MOUSE.left, 40, 'blueprint');
      const kinds = Object.values(partNames(spec!.machine)); // what a teammate draws near meanwhile is not taken for ours
      const fresh = (n: Pick<Site, 'near'>) => n.near.filter((g) => kinds.includes(g.name) && !now.near.some((b) => same(b, g)));
      const got = await h.until(() => readCell(h, at), (c) => PARTS.every((q) => !!c.cell[q]) || fresh(c).length >= PARTS.length, 2500, 100);
      const last = k === places.length - 1;
      if (last) { emptied = await h.clearCursor(); busy = false; }
      const is = await readCell(h, at), faults = cellFaults(is.cell, spec!);
      if (is.unread.length) (res.notes ??= []).push(`not read, look at it yourself: ${is.unread.join('; ')}`);
      if (faults.length) {
        if (!last) { emptied = await h.clearCursor(); busy = false; }
        const mine = fresh(is), built = PARTS.filter((q) => is.cell[q]).length;
        if (!mine.length && !built) refuse('the game did not place the cell (something is in the way that was not seen). Nothing stands there. Next: another place');
        const left = await undo(h, at, now.near);
        res.problems = faults;
        report(res, left.cell, at, s, p);
        refuse(`the cell came out wrong (${got.held ? '' : 'not all of it showed; '}${faults.join('; ')}); ${left.gone ? 'it was undone' : `undone in part, still there: ${spots(left.rest)}`}. Next: tell a person`);
      }
      clicked = false;
      res.placed = [...(res.placed ?? []), ...PARTS.map((q) => `${is.cell[q]!.name} ${at.x + CELL[q].x}, ${at.y + CELL[q].y}`)];
      fed.push({ at, piped: !!now.piped, unchecked: !!now.unchecked });
      report(res, is.cell, at, s, p, fed);
      stands.push(...res.stands!); waits.push(...res.waits!);
      if (now.unpowered.length) {
        const q = [...poles].sort((a, b) => far(a, at) - far(b, at))[0];
        unfinished.push(`${spotOf(at)}: ${q ? `no power before the ${q.name} at ${spotOf(q)} stands` : 'no power before the poles drawn there stand'}`);
      }
    }
    res.ok = true;
    Object.assign(res, { stands, waits });
    count(s, places, spec!.machine);
    if (unfinished.length) { res.unfinished = unfinished; res.next = `${res.next}, then call again at ${spotOf(places[0]!)} with cells ${total} and dry_run true: it says what has no power`; }
    res.line = `${places.length === 1 ? `the cell of ${item} is placed at ${where}: works` : `${places.length} cells of ${item} are placed at ${where}: each works`} while there are ${limit}, its chest calls in up to ${spec!.full}${total > 1 ? `; ${total} cells then make ${res.per_minute} a minute together` : ''}${unfinished.length ? `. Not finished yet: ${unfinished.join('; ')}` : ''}${spec!.fluid ? `. ${pipeText(fed, spec!.fluid)}` : ''}`;
    if (emptied.note) (res.notes ??= []).push(emptied.note);
    if (!emptied.ok) { res.line = `your hand still holds the blueprint (${emptied.reason}). ${res.line}`; res.next = `walk to open ground and put something from the bag into a chest, then ${res.next}`; }
  } catch (e) {
    res.ok = false;
    res.reason = (e as Error).message;
    if (clicked && busy) res.reason += '. The cell was clicked down and not checked: call again with the same place, it looks and places nothing twice';
    if (res.placed?.length) res.reason = `placed so far: ${res.placed.length / PARTS.length} (see placed), then: ${res.reason}`;
  } finally {
    // A stopped call leaves no blueprint in the hand and no map open; the dialog was closed where it was opened.
    if (!res.ok && (busy || !emptied.ok)) {
      const c = await cleanup(async () => { await h.releaseAll(); return h.clearCursor(); }, closing()).catch((e: Error) => ({ ok: false as const, reason: e.message }));
      if (!c.ok) res.reason = `your hand may still hold the blueprint (${c.reason}). ${res.reason}`;
      else if (c.note) (res.notes ??= []).push(c.note);
    }
    if (used && !endWanted() && !runningSignal()?.aborted) { // each import is an item: without this every call leaves one more in the bag
      const b = await h.binBlueprint(used).catch((e: Error) => ({ ok: false as const, reason: e.message }));
      if (!b.ok) (res.notes ??= []).push(`the used blueprint "${used}" stays in your bag: ${b.reason}`);
    }
    if (!res.ok && tried && !/ still there: /.test(res.reason!)) { // the undo has told it
      const left = await leftBehind().catch((e: Error) => { (res.notes ??= []).push(`not read what stands at the place: ${e.message}`); return []; });
      if (left.length) res.reason += `. Of the cell there stands or is a ghost all the same: ${spots(left)}`;
    }
  }
  return res;
}

/** Takes the last placement back with the undo keys, and says what is still there. */
async function undo(h: MallHands, at: Pos, before: Thing[]): Promise<{ gone: boolean; rest: Thing[]; cell: CellState }> {
  const key = (k: string, down: boolean) => ({ op: 'key', key: k, down }), rest = (ms: number) => ({ op: 'wait', ms });
  try {
    await h.seq([key(KEYS.command, true), rest(80), key('Z', true), rest(60), key('Z', false), rest(80), key(KEYS.command, false)]);
  } catch (e) { await cleanup(() => h.releaseAll(), 1000).catch(() => {}); throw e; }
  const left = (c: Pick<Site, 'near' | 'cell'>): Thing[] => [
    ...c.near.filter((g) => !before.some((b) => same(b, g))),
    ...PARTS.flatMap((k) => (c.cell[k] && !c.cell[k]!.ghost ? [{ name: c.cell[k]!.name, x: at.x + CELL[k].x, y: at.y + CELL[k].y }] : [])),
  ];
  const r = await h.until(() => readCell(h, at), (c) => !left(c).length, 2000, 100);
  return { gone: r.held, rest: left(r.value), cell: r.value.cell };
}
