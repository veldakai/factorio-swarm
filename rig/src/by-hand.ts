// By hand: which standing machines still depend on a player's hands. The sense reads, in one rectangle (what the map shows at that
// moment, charted chunks, own force), the machines, inserters, belts and chests and where each inserter and drill points: what a player
// learns by hovering or opening them. assess() (pure) says for every input of every machine whether it arrives by itself.
import type { Bridge } from './bridge.ts';
import { CHARTED, query, type Box } from './senses.ts';
import { CIRCLE_LUA, tickAdvice } from './request-why.ts';
import { SIDE_FEED, shutSaid, type SideFeed } from './build.ts';

export type Part = {
  id: number; name: string; type: string; x: number; y: number; status?: string;
  burner?: boolean;
  /** Items it puts out (recipe products, the ore a drill works). */
  makes?: string[];
  /** Ingredients, or for a lab the science packs of the current research. Fluids are left out. */
  needs?: string[];
  /** A drill that puts out a fluid (a pumpjack): nothing drops on the ground. */
  fluid?: boolean;
  /** Where an inserter takes from, and where an inserter or drill puts: a part id, BEYOND (outside the area), nothing for an empty tile. */
  pick?: number; drop?: number;
  /** Belt pieces that run into this one, also by a way round outside the area; more: one of them is outside the area. */
  inputs?: number[]; more?: boolean;
  /**
   * Items that come here by themselves from where the read does not list the parts: seen on a belt that runs in from outside the area and put on
   * it there by a drill or out of a machine, asked for by a requester or buffer chest whose robot network holds them (in buffer chests only for a
   * requester chest set to request from those), asked for by a cargo landing
   * pad that holds them, or a stock of science packs that lasts for hours (PACK_STOCK).
   */
  brings?: string[];
  /** Items a chest or landing pad may get by itself, but it cannot be told: asked for and not to be had now, or in the pad without a request. */
  maybe?: string[];
  /** Of maybe: what lies in buffer chests of the network only, while the requester chest has not the tick to take from those. */ untick?: string[]; /** Then: the item robots would carry round with that tick. */ circle?: string;
  /** Modules in its slots. */
  modules?: number;
  /** The fluid it needs and has none of: a boiler or heat exchanger the game calls working, a turbine or engine, a machine whose recipe waits for a fluid. */
  dry?: string;
};
export const BEYOND = -1;
export type HandRead = { parts: Part[]; fuels: string[]; ammo: string[]; packs: string[]; cut?: boolean; /** Belts that meet an underground from the side, with what their lanes carry. */ sides?: SideFeed[]; /** Why Part.brings or modules could not be read somewhere. */ unread?: string };

/** One look reads at most so many machines, inserters, belts and chests. */
export const MAX_PARTS = 6000;
/** A chest with this many of one science pack supplies the labs for hours, however the packs came. */
export const PACK_STOCK = 1000;
/** Outside the area the read follows a belt for at most so many pieces, all belts together for so many, and looks at so many drills and inserters. */
export const WALK = 1000, WALK_ALL = 3000, WALK_FEEDERS = 4000;
const TYPES = "{'assembling-machine','rocket-silo','lab','furnace','boiler','mining-drill','inserter','ammo-turret','container','logistic-container','cargo-landing-pad','transport-belt','underground-belt','splitter','generator'}";

const HAND = `local P = game.get_player(A.player)
` + CHARTED + SIDE_FEED + `
local surf, f, box = P.surface, P.force, A.box
-- charted, asked once for each chunk
local onMap = {}
local function mapped(p)
  local k = math.floor(p.x / 32) * 100000 + math.floor(p.y / 32)
  if onMap[k] == nil then onMap[k] = charted(p.x, p.y) end
  return onMap[k]
end
local TYPES = ${TYPES}
local parts, ids, ents, fuels, ammo, packs, cut = {}, {}, {}, {}, {}, {}, false
local BELT = {['transport-belt'] = true, ['underground-belt'] = true, splitter = true}
local ES = defines.entity_status
-- the game calls a heat exchanger without water working, so what is in it is looked at (its first fluid box is what goes in)
local function dryOf(e, t, st)
  if t == 'generator' or t == 'boiler' and st and st == ES.working then
    local g = e.get_fluid(1)
    if g and g.amount >= 1 then return nil end -- a pipe that runs dry leaves a last drop
    local w = e.get_fluid_filter(1)
    return w and (type(w.name) == 'string' and w.name or w.name.name) or t == 'generator' and 'steam' or 'water'
  elseif st and st == ES.fluid_ingredient_shortage and t == 'assembling-machine' then
    local r = e.get_recipe()
    for _, i in ipairs(r and r.ingredients or {}) do if i.type == 'fluid' and e.get_fluid_count(i.name) < i.amount then return i.name end end
  end
end
for _, e in ipairs(surf.find_entities_filtered{area = {{box.left_top.x, box.left_top.y}, {box.right_bottom.x, box.right_bottom.y}}, force = f, type = TYPES}) do
  local p, t = e.position, e.type
  if mapped(p) and (t ~= 'generator' or dryOf(e, t, e.status)) then
    if #parts >= A.max then cut = true break end
    local n = #parts + 1
    ids[e.unit_number] = n
    ents[n] = e
    parts[n] = {type = t, x = p.x, y = p.y} -- short: thousands of belts; readByHand adds the id, and a belt's name says no more than its type
    if not BELT[t] then parts[n].name = e.name end
  end
end
local function item(n)
  local pr = prototypes.item[n]
  if pr and pr.fuel_value > 0 then fuels[n] = true end
  if pr and pr.type == 'ammo' then ammo[n] = true end
  return n
end
local function keys(set) local o = {} for k in pairs(set) do o[#o + 1] = k end return #o > 0 and o or nil end
local function idOf(e) return e and (ids[e.unit_number] or -1) end
local function at(pos, self)
  for _, t in ipairs(surf.find_entities_filtered{position = pos, force = f, type = TYPES}) do if t ~= self then return t end end
end
-- only a belt whose next tile holds an underground, or lies outside the area, can run into the side of one
local sides, under = {}, {}
for _, o in ipairs(parts) do if o.type == 'underground-belt' then under[math.floor(o.x) .. ',' .. math.floor(o.y)] = true end end
local AHEAD = {[0] = {0, -1}, [4] = {1, 0}, [8] = {0, 1}, [12] = {-1, 0}}
for n, e in ipairs(ents) do
  local o = parts[n]
  if o.type == 'transport-belt' or o.type == 'underground-belt' then
    local d = AHEAD[e.direction]
    local x, y = o.x + (d and d[1] or 0), o.y + (d and d[2] or 0)
    if under[math.floor(x) .. ',' .. math.floor(y)] or cut or x < box.left_top.x or x > box.right_bottom.x or y < box.left_top.y or y > box.right_bottom.y then sides[#sides + 1] = sideFeed(surf, e) end
  end
end
local function iname(v) if type(v) == 'string' or v == nil then return v end local n = v.name if type(n) == 'string' or n == nil then return n end return n.name end
local unread
local function recipeOf(e)
  local ok, r = pcall(function() return e.get_recipe() end)
  if not ok then unread, r = tostring(r), nil end
  if not r and e.type == 'furnace' then
    local pr = e.previous_recipe
    if pr then r = type(pr.name) == 'string' and prototypes.recipe[pr.name] or pr.name end
  end
  return r
end
local function minedBy(e) local m = e.mining_target return m and m.prototype.mineable_properties.products or {} end
-- the belt pieces that run into this one
local function before(e, each)
  for _, b in ipairs(e.belt_neighbours.inputs) do each(b) end
  if e.type == 'underground-belt' and e.belt_to_ground_type == 'output' and e.underground_belt_neighbour then each(e.underground_belt_neighbour) end
end
-- drills and inserters by the tile they put on, read one chunk at a time as a walk gets there
local feeders, chunks, looked, walked = {}, {}, 0, 0
local function tile(x, y) return math.floor(x) * 1000000 + math.floor(y) end
local function feedersOf(b, p, t)
  local cx, cy = math.floor(p.x / 32), math.floor(p.y / 32)
  local c = tile(cx, cy)
  if not chunks[c] then
    if looked >= A.walk_feeders then return {} end
    chunks[c] = true
    local found = surf.find_entities_filtered{area = {{cx * 32 - 4, cy * 32 - 4}, {cx * 32 + 36, cy * 32 + 36}}, force = f, type = {'inserter', 'mining-drill'}, limit = A.walk_feeders - looked}
    looked = looked + #found
    if looked >= A.walk_feeders then unread = 'too many drills and inserters stand along the belts outside the area to look at them all' end
    for _, e in ipairs(found) do
      local d = e.drop_position
      local x, y = d.x - cx * 32, d.y - cy * 32
      if x >= -1 and x < 33 and y >= -1 and y < 33 then -- what drops farther off is found from its own chunk; a splitter reaches one tile over
        local k = tile(d.x, d.y)
        feeders[k] = feeders[k] or {}
        table.insert(feeders[k], e)
      end
    end
  end
  if t ~= 'splitter' then return {feeders[tile(p.x, p.y)]} end
  local dx, dy = 0.5, 0
  if b.direction % 8 ~= 0 then dx, dy = 0, 0.5 end
  local out = {}
  for _, s in ipairs({-1, 1}) do out[#out + 1] = feeders[tile(p.x + s * dx, p.y + s * dy)] end
  return out
end
-- a belt piece outside the area, asked once: several lines may run over it. from: what runs into it, by: what puts on it
local nodes = {}
local function node(b, id)
  local n = nodes[id]
  if n then return n end
  n = {from = {}}
  nodes[id] = n
  local p, t = b.position, b.type
  if not mapped(p) or b.force ~= f then return n end
  n.by = feedersOf(b, p, t)
  for _, x in ipairs(b.belt_neighbours.inputs) do n.from[#n.from + 1] = {x, x.unit_number} end
  if t == 'underground-belt' and b.belt_to_ground_type == 'output' then local x = b.underground_belt_neighbour if x then n.from[#n.from + 1] = {x, x.unit_number} end end
  return n
end
-- which of the items seen on the edge piece e a drill, or an inserter out of a machine, puts on its line outside the area
local function upstream(e, o, seen)
  local out, open, todo, met = {}, 0, {}, {[e.unit_number] = true}
  for _ in pairs(seen) do open = open + 1 end
  local function add(b, unit)
    if met[unit] then return end
    met[unit] = true
    local id = ids[unit]
    if id then -- the line comes from inside the area: judged there
      o.inputs = o.inputs or {}
      o.inputs[#o.inputs + 1] = id
    else todo[#todo + 1] = {b, unit} end
  end
  local function made(products)
    for _, i in ipairs(products) do if i.type == 'item' and seen[i.name] and not out[i.name] then out[i.name], open = true, open - 1 end end
  end
  before(e, function(b) local unit = b.unit_number if not ids[unit] then add(b, unit) end end)
  for i = 1, A.walk do
    local b = todo[i]
    if open == 0 or not b then break end
    if walked >= A.walk_all then unread = 'too many belts run in from outside the area to follow them all' break end
    walked = walked + 1
    local at_ = node(b[1], b[2])
    if at_.by then
      for _, set in pairs(at_.by) do for _, x in pairs(set) do
        if x.type == 'mining-drill' then made(minedBy(x))
        else
          local m = x.pickup_target or at(x.pickup_position, x)
          local r = m and (m.type == 'assembling-machine' or m.type == 'furnace') and recipeOf(m)
          if r then made(r.products) end
        end
      end end
      for _, x in ipairs(at_.from) do add(x[1], x[2]) end
    end
  end
  return out
end
-- what the providers of a network hold (chests, landing pads, repair packs in roboports): its own count of 'providers' has the buffer chests in it too
local HOLD = {['logistic-container'] = 'chest', ['cargo-landing-pad'] = 'cargo_landing_pad_main', roboport = 'roboport_material'}
local stocks = {}
local function provided(net)
  local set = stocks[net.network_id]
  if set then return set end
  set = {}
  stocks[net.network_id] = set
  for _, points in ipairs({net.passive_provider_points, net.active_provider_points}) do for _, p in ipairs(points) do
    local e = p.owner
    local hold = HOLD[e.type]
    local inv = hold and e.get_inventory(defines.inventory[hold])
    for _, c in ipairs(inv and inv.get_contents() or {}) do if c.quality == 'normal' then set[c.name] = true end end
  end end
  return set
end
${CIRCLE_LUA}-- what comes to a part from where this read does not list the parts (Part.brings), and what may (Part.maybe)
local function brings(e, o)
  local t, out, maybe, untick = e.type, {}, {}, {}
  if t == 'transport-belt' or t == 'underground-belt' or t == 'splitter' then
    local seen = {}
    for l = 1, e.get_max_transport_line_index() do for _, c in ipairs(e.get_transport_line(l).get_contents()) do seen[item(c.name)] = true end end
    out = upstream(e, o, seen)
  elseif t == 'cargo-landing-pad' then
    for _, c in ipairs(e.get_inventory(defines.inventory.cargo_landing_pad_main).get_contents()) do maybe[item(c.name)] = true end
  elseif t == 'container' or t == 'logistic-container' then
    for _, c in ipairs(e.get_inventory(defines.inventory.chest).get_contents()) do
      if c.count >= A.pack_stock and c.name:find('-science-pack', 1, true) then out[c.name] = true end
    end
  end
  local mode = t == 'logistic-container' and e.prototype.logistic_mode
  if t == 'cargo-landing-pad' or mode == 'requester' or mode == 'buffer' then
    local net = mode and f.find_logistic_network_by_position(e.position, surf)
    if net and net.all_logistic_robots == 0 then net = nil end
    local buffers = mode == 'requester' and e.request_from_buffers -- never for a buffer chest: the stock may be its own, filled by hand
    local function comes(n)
      if not mode then return maybe[n] end -- a landing pad: asked for and in it
      if not net then return false end
      if buffers then return net.get_item_count(n) > 0 end -- all but requester chests
      return net.get_item_count(n, 'storage') > 0 or net.get_item_count(n, 'providers') > 0 and provided(net)[n] == true
    end
    local s = e.get_logistic_sections()
    for _, x in ipairs(s and s.sections or {}) do
      for i = 1, x.active and x.filters_count or 0 do
        local n = iname(x.get_slot(i).value)
        if n and prototypes.item[n] then
          if comes(n) then out[item(n)] = true else maybe[item(n)] = true if mode == 'requester' and net and not buffers and net.get_item_count(n) > 0 then untick[item(n)] = true end end
        end
      end
    end
  end
  for n in pairs(out) do maybe[n] = nil end
  o.brings, o.maybe, o.untick = keys(out), keys(maybe), keys(untick)
  if o.untick then o.circle = circle(e) end
end
local status = {}
for k, v in pairs(defines.entity_status) do status[v] = k end
local research = f.current_research
if research then for _, i in ipairs(research.research_unit_ingredients) do packs[#packs + 1] = i.name end end
for n, e in ipairs(ents) do
  local o = parts[n]
  local t = o.type
  if not BELT[t] then
    local st = e.status
    o.status = st and status[st] or nil
    if e.burner then o.burner = true end
    o.dry = dryOf(e, t, st)
  end
  local makes, needs = {}, {}
  if t == 'assembling-machine' or t == 'furnace' or t == 'rocket-silo' then
    local r = recipeOf(e)
    if r then
      o.recipe = r.name
      for _, i in ipairs(r.ingredients) do if i.type == 'item' then needs[item(i.name)] = true end end
      for _, i in ipairs(r.products) do if i.type == 'item' then makes[item(i.name)] = true end end
    end
  elseif t == 'mining-drill' then
    for _, i in ipairs(minedBy(e)) do
      if i.type == 'item' then makes[item(i.name)] = true elseif i.type == 'fluid' then o.fluid = true end
    end
    local d = e.drop_target or (e.drop_position and at(e.drop_position, e))
    o.drop = idOf(d)
  elseif t == 'inserter' then
    o.pick = idOf(e.pickup_target or at(e.pickup_position, e))
    o.drop = idOf(e.drop_target or at(e.drop_position, e))
  elseif t == 'transport-belt' or t == 'underground-belt' or t == 'splitter' then
    local inputs = {}
    before(e, function(b) local id = idOf(b); if id == -1 then o.more = true else inputs[#inputs + 1] = id end end)
    if #inputs > 0 then o.inputs = inputs end
  end
  o.makes, o.needs = keys(makes), keys(needs)
  local ok, why = pcall(function()
    if o.more or t == 'container' or t == 'logistic-container' or t == 'cargo-landing-pad' then brings(e, o) end
    if t == 'assembling-machine' or t == 'furnace' or t == 'lab' or t == 'mining-drill' or t == 'rocket-silo' then
      local m = e.get_module_inventory()
      local n = m and m.get_item_count() or 0
      if n > 0 then o.modules = n end
    end
  end)
  if not ok then unread = tostring(why) end
end
return helpers.table_to_json({parts = parts, fuels = keys(fuels) or {}, ammo = keys(ammo) or {}, packs = packs, cut = cut, sides = sides, unread = unread})`;

/** The machines, inserters, belts and chests inside `box`. Call it with the map open on that box. */
export async function readByHand(b: Bridge, player: string, box: Box): Promise<HandRead> {
  const r = await query(b, HAND, { player, box, max: MAX_PARTS, pack_stock: PACK_STOCK, walk: WALK, walk_all: WALK_ALL, walk_feeders: WALK_FEEDERS });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []); // an empty Lua table arrives as {}
  return { parts: list<Part>(r.parts).map((p, i) => ({ ...p, id: i + 1, name: p.name ?? p.type })), fuels: list(r.fuels), ammo: list(r.ammo), packs: list(r.packs), sides: list(r.sides), ...(r.cut ? { cut: true } : {}), ...(typeof r.unread === 'string' ? { unread: r.unread } : {}) };
}

// ---------- what arrives by itself ----------
// Nothing counts for lying on a belt or in a chest: an item arrives by itself only when a drill or a working machine puts it out and
// belts and inserters carry it there. The exception is Part.brings: what comes from where the read does not list the parts. A drill or machine works by itself only when each of its own inputs arrives that way. So all
// are first taken to work, and those that lack an input are struck out until nothing changes (two coal drills that fuel each other
// stay). Items only start at a drill or machine, so a ring of chests or belts carries nothing.

export type MachineState = {
  name: string; x: number; y: number; status?: string; makes: string[];
  /** How many inputs it needs (fuel, each ingredient or pack, ammunition). */
  inputs: number;
  /** One line per input that does not arrive by itself, without places. Empty: it runs by itself (as far as inputs go). */
  missing: string[];
  /** Where the missing links are. */
  breaks?: string[];
  /** Where what supplies it leaves the area looked at: nothing is broken there. */
  edges?: string[];
  /** The fluid it needs and has none of; status then says so too. */
  dry?: string;
  /** Set when none of the missing inputs can be told from what was read: it is not known to be fed by hand. */
  unknown?: boolean;
  /** Modules in its slots. */
  modules?: number;
  /** Set when it puts something out that nothing takes away, or mines nothing. */
  output?: string;
};

const BELTS = ['transport-belt', 'underground-belt', 'splitter'];
const CHESTS = ['container', 'logistic-container', 'cargo-landing-pad'];
/** These pass items on: what arrives in them is what an inserter can take out. */
const PASS = [...CHESTS, 'lab', 'ammo-turret'];
const LISTED = ['assembling-machine', 'rocket-silo', 'furnace', 'lab', 'boiler', 'mining-drill', 'inserter', 'ammo-turret', 'generator'];
const a = (name: string) => `${/^[aeiou]/.test(name) ? 'an' : 'a'} ${name}`;
const HAND_ONLY = 'no inserter puts it in, only hands bring it';
const NOTHING = 'nothing that arrives by itself carries it';

type Need = { label: string; wanted: (item: string) => boolean };
/** Why an input does not arrive. unknown: it may, from where the read does not reach. */
type End = { why: string; at?: Part; unknown?: boolean; /** at is only the edge of the area. */ edge?: boolean };
const at = (p: { x: number; y: number }) => `${p.x},${p.y}`;

export function assess(r: HandRead): MachineState[] {
  const byId = new Map(r.parts.map((p) => [p.id, p]));
  const into = new Map<number, Part[]>(); // part id to the inserters and drills that put into it
  const takers = new Map<number, { to: number; by?: number }[]>(); // where the items at a part go, and through which inserter
  const link = (from: number, to: number, by?: number) => takers.set(from, [...(takers.get(from) ?? []), { to, by }]);
  for (const p of r.parts) {
    for (const i of p.inputs ?? []) link(i, p.id);
    if ((p.type !== 'inserter' && p.type !== 'mining-drill') || p.drop === undefined || p.drop === BEYOND) continue;
    into.set(p.drop, [...(into.get(p.drop) ?? []), p]);
    if (p.type === 'mining-drill') link(p.id, p.drop);
    else if (p.pick !== undefined && p.pick !== BEYOND) link(p.pick, p.drop, p.id);
  }

  const needsOf = (m: Part): Need[] => {
    const item = (n: string): Need => ({ label: n, wanted: (i) => i === n });
    const out: Need[] = m.burner ? [{ label: 'fuel', wanted: (i) => r.fuels.includes(i) }] : [];
    if (['assembling-machine', 'furnace', 'rocket-silo'].includes(m.type)) {
      out.push(...(m.needs ?? []).map(item));
      if (m.type === 'furnace' && !m.needs) out.push({ label: 'ore', wanted: (i) => !r.fuels.includes(i) });
    }
    if (m.type === 'lab') out.push(...(r.packs.length ? r.packs.map(item) : [{ label: 'science packs', wanted: (i: string) => i.endsWith('-science-pack') }]));
    if (m.type === 'ammo-turret') out.push({ label: 'ammunition', wanted: (i) => r.ammo.includes(i) });
    return out;
  };

  const works = new Set(r.parts.map((p) => p.id)); // taken to work until an input is found wanting
  let arrived = new Map<number, Set<string>>();
  const offers = (p: Part): string[] => (BELTS.includes(p.type) || PASS.includes(p.type) ? [...(arrived.get(p.id) ?? [])] : works.has(p.id) ? (p.makes ?? []) : []);
  function flow(): void {
    arrived = new Map();
    const todo: [number, string][] = [];
    const send = (from: Part, item: string) => {
      for (const t of takers.get(from.id) ?? []) if (t.by === undefined || works.has(t.by)) todo.push([t.to, item]);
    };
    for (const p of r.parts) {
      if (BELTS.includes(p.type) || PASS.includes(p.type)) for (const i of p.brings ?? []) todo.push([p.id, i]);
      else for (const i of offers(p)) send(p, i);
    }
    while (todo.length) {
      const [id, item] = todo.pop()!;
      const p = byId.get(id);
      if (!p) continue;
      const have = arrived.get(id) ?? new Set<string>();
      if (have.has(item)) continue;
      arrived.set(id, have.add(item));
      if (BELTS.includes(p.type) || PASS.includes(p.type)) send(p, item);
    }
  }
  /** A burner inserter that carries fuel takes its own from what it moves. */
  const reaches = (m: Part): string[] => {
    const source = m.type === 'inserter' && m.pick !== undefined ? byId.get(m.pick) : undefined;
    return [...(arrived.get(m.id) ?? []), ...(source ? offers(source) : [])];
  };
  const lacks = (m: Part): Need[] => {
    const have = reaches(m);
    return needsOf(m).filter((n) => !have.some(n.wanted));
  };
  for (let changed = true; changed;) {
    flow();
    changed = false;
    for (const p of r.parts) if (works.has(p.id) && lacks(p).length) { works.delete(p.id); changed = true; }
  }

  /** Walks back from what feeds a machine to the nearest broken link for this input. An unread source wins: it may supply it. */
  function broken(m: Part, need: Need): End {
    const feeds = [...(into.get(m.id) ?? []), ...(m.type === 'inserter' ? [m] : [])];
    if (!feeds.length) return { why: HAND_ONLY };
    const ends: End[] = [];
    const seen = new Set<number>([m.id]);
    const queue: { p: Part; feeder: boolean }[] = feeds.map((p) => ({ p, feeder: true }));
    const could = (p: Part) => !p.makes || p.makes.some(need.wanted);
    for (let n = 0; n < queue.length; n++) { // each part is queued once as a source and once as a feeder
      const { p, feeder } = queue[n];
      if (feeder && p.type === 'inserter') {
        if (p !== m && !works.has(p.id)) ends.push({ why: `${a(p.name)} that does not get fuel by itself`, at: p });
        if (p.pick === BEYOND) ends.push({ why: 'an inserter takes from outside the area looked at (look with a larger radius)', at: p, unknown: true, edge: true });
        const s = p.pick === undefined || p.pick === BEYOND ? undefined : byId.get(p.pick);
        if (!s) { if (p.pick !== BEYOND) ends.push({ why: 'an inserter that takes from an empty tile', at: p }); continue; }
        if (!seen.has(s.id)) { seen.add(s.id); queue.push({ p: s, feeder: false }); }
      } else if (BELTS.includes(p.type) || PASS.includes(p.type)) {
        const line = [p];
        for (let k = 0; k < line.length; k++) {
          for (const i of line[k].inputs ?? []) { const up = byId.get(i); if (up && !seen.has(i)) { seen.add(i); line.push(up); } }
        }
        const out = line.find((b) => b.more);
        if (out) ends.push({ why: 'a belt runs in from outside the area looked at (look with a larger radius)', at: out, unknown: true, edge: true });
        const from = line.flatMap((b) => into.get(b.id) ?? []);
        const maybe = p.maybe?.some(need.wanted);
        if (maybe) ends.push({ why: p.type === 'cargo-landing-pad' ? 'a landing pad that asks for it and holds none, or holds it without a request' : p.untick?.some(need.wanted) ? `a requester chest that asks for it and does not take from buffer chests, where it lies: ${tickAdvice(p.circle)}` : 'a chest that asks robots for it, but their network has no robots or holds none', at: p, unknown: true });
        if (!from.length && !out && !maybe) {
          ends.push({ why: BELTS.includes(p.type) ? 'a belt that nothing feeds' : p.type === 'cargo-landing-pad' ? 'a landing pad that holds none of it and has no request for it' : `${a(CHESTS.includes(p.type) ? 'chest' : p.name)} that only hands fill`, at: line[line.length - 1] });
        }
        queue.push(...from.map((f) => ({ p: f, feeder: true })));
      } else if (p.type === 'mining-drill') {
        if (!p.makes) ends.push({ why: 'a drill that mines nothing', at: p });
        else if (could(p) && !works.has(p.id)) ends.push({ why: `${a(p.name)} that does not get fuel by itself`, at: p });
      } else if (!p.makes) {
        if (p.type === 'furnace') ends.push({ why: `what ${a(p.name)} makes cannot be told before it has smelted`, at: p, unknown: true });
        else ends.push({ why: `${a(p.name)} that makes no item`, at: p });
      } else if (could(p) && !works.has(p.id)) {
        ends.push({ why: `${a(p.name)} that does not get ${lacks(p)[0].label} by itself`, at: p });
      }
    }
    return ends.find((e) => e.unknown) ?? ends[0] ?? { why: NOTHING };
  }

  const out: MachineState[] = [];
  for (const m of r.parts) {
    if (!LISTED.includes(m.type) || (m.type === 'inserter' && !m.burner) || (m.type === 'generator' && !m.dry)) continue;
    if ((m.type === 'assembling-machine' && !m.needs && !m.makes) || (m.type === 'rocket-silo' && !m.needs)) continue; // no recipe set
    const missing: string[] = [], breaks: string[] = [], edges: string[] = [];
    let hands = 0;
    for (const need of lacks(m)) {
      const e = broken(m, need);
      const lead = e.unknown ? 'unknown, ' : e.why === HAND_ONLY || e.why === NOTHING ? '' : 'comes from ';
      missing.push(`${need.label}: ${lead}${e.why}`);
      const to = e.edge ? edges : breaks;
      if (e.at && !to.includes(at(e.at))) to.push(at(e.at));
      if (!e.unknown) hands++;
    }
    let output: string | undefined;
    if ((m.type === 'assembling-machine' || m.type === 'furnace') && m.makes && !r.parts.some((p) => p.type === 'inserter' && p.pick === m.id)) {
      output = `output (${m.makes.join(', ')}): nothing takes it away`;
    }
    if (m.type === 'mining-drill' && m.status === 'no_minable_resources') output = 'mines nothing: no ore left under it';
    else if (m.type === 'mining-drill' && m.drop === undefined && m.makes && !m.fluid) output = 'output: drops on the ground, nothing takes it away';
    out.push({ name: m.name, x: m.x, y: m.y, ...(m.dry ? { status: 'fluid_ingredient_shortage', dry: m.dry } : m.status ? { status: m.status } : {}), makes: m.makes ?? [], inputs: needsOf(m).length, missing,
      ...(breaks.length ? { breaks } : {}), ...(edges.length ? { edges } : {}), ...(missing.length && !hands ? { unknown: true } : {}), ...(m.modules ? { modules: m.modules } : {}), ...(output ? { output } : {}) });
  }
  return out;
}

/** Statuses that mean the machine stands still now for want of something or for a full output. */
const STANDING = new Set(['no_fuel', 'no_ingredients', 'item_ingredient_shortage', 'no_ammo', 'missing_science_packs', 'full_output', 'full_burnt_result_output', 'waiting_for_space_in_destination', 'no_minable_resources', 'fluid_ingredient_shortage']);
const MAX_ROWS = 12;
const MAX_PLACES = 3;

/** The answer: one total and grouped rows, worst first by how many stand still now, then by how many there are. */
export function report(machines: MachineState[], cut = false, /** HandRead.sides: said first, they starve whole lines. */ sides?: SideFeed[], /** Machines ("x,y") whose cause is said already: a group of them alone that is only not known to be supplied gets no row. */ said?: Set<string>, /** HandRead.parts: with no machine counted, the total says what else the read saw. */ parts: Part[] = []): { total: string; rows: string[] } {
  const counted = machines.filter((m) => m.inputs > 0);
  const byItself = counted.filter((m) => !m.missing.length).length;
  const unknown = counted.filter((m) => m.unknown).length, byHand = counted.length - byItself - unknown;
  const groups = new Map<string, { name: string; why: string; all: MachineState[]; standing: MachineState[] }>();
  for (const m of machines) {
    const why = [...(m.dry ? [`no ${m.dry} in it: follow its pipe back`] : []), ...m.missing, ...(m.output ? [m.output] : [])].join('; ');
    if (!why) continue;
    const key = `${m.name}|${why}`;
    const g = groups.get(key) ?? { name: m.name, why, all: [], standing: [] };
    groups.set(key, g);
    g.all.push(m);
    if (m.status && STANDING.has(m.status)) g.standing.push(m);
  }
  const some = (all: string[]) => all.slice(0, MAX_PLACES).join(' ') + (all.length > MAX_PLACES ? ' and more' : '');
  const told = (g: { name: string; all: MachineState[] }) => !!said && !/lab$/.test(g.name) && g.all.every((m) => m.unknown && !m.output && !m.dry && said.has(at(m))); // rows of labs are read by science-gap.ts
  const sorted = [...groups.values()].filter((g) => !told(g)).sort((a, b) => b.standing.length - a.standing.length || b.all.length - a.all.length);
  const rows = sorted.slice(0, MAX_ROWS).map((g) => {
    const places = some([...g.standing, ...g.all.filter((m) => !g.standing.includes(m))].map(at));
    const stand = g.standing.length ? `, ${g.standing.length} standing now (${[...new Set(g.standing.map((m) => (m.dry ? `without ${m.dry}` : m.status)))].join(', ')})` : '';
    const links = [...new Set(g.all.flatMap((m) => m.breaks ?? []))];
    const edges = [...new Set(g.all.flatMap((m) => m.edges ?? []))];
    return `${g.all.length} ${g.name} at ${places}${stand}. ${g.why}${links.length ? `. Broken at ${some(links)}` : ''}${edges.length ? `. Leaves the looked-at area at ${some(edges)}: no break` : ''}`;
  });
  if (sorted.length > MAX_ROWS) rows.push(`${sorted.length - MAX_ROWS} more groups: look with a smaller radius`);
  const others = parts.filter((p) => !machines.some((m) => m.x === p.x && m.y === p.y)).length;
  // "0 of 0 machines" was read as "nothing stands there": say what the count leaves out, electric drills and the like by name.
  const idle = new Map<string, number>();
  for (const m of machines) if (!m.inputs) idle.set(m.name, (idle.get(m.name) ?? 0) + 1);
  const none = '0 machines that craft, smelt, burn fuel or take ammunition here (only charted land was read); chests, belts, poles, roboports and laser and artillery turrets are not counted, so this says nothing of whether they stand' +
    (idle.size ? `; not counted either, as they need no item: ${[...idle].map(([name, n]) => `${n} ${name}`).join(', ')}` : '') +
    (others ? ` (${others} other things of ours were read: inserters, chests, belts and the like, not poles, roboports or those turrets)` : '') + '. For a single thing use look_at';
  const total = (counted.length ? `${byItself} of ${counted.length} machines run by themselves${unknown ? `, ${byHand} depend on hands, ${unknown} cannot be told (that is not by hand: the rows say what could not be followed)` : ''}` : none) +
    (cut ? `; only ${MAX_PARTS} machines and belts were read, the rest of the area was not: look with a smaller radius` : '');
  return { total, rows: [...shutSaid(sides).slice(0, MAX_PLACES), ...rows] };
}
