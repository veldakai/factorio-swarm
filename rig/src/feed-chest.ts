// Foreign items on a feed. Two read-only looks: whether an item put by hand into a chest would run into something that cannot use it
// (a chest an inserter or loader empties onto a line of labs, say), and what holds up a machine that stands still, followed back over
// its inserters and the belt they take from. Bounded to the screen, or to the box a map shows, on ground the player sees now.
import type { Bridge } from './bridge.ts';
import { CHARTED, query, type Box, type Pos } from './senses.ts';
import { keepsOut, WHY_LUA, whyText, type Why } from './inserter-why.ts';

/** The game window in points and its pixels per point: the look is bounded to what it shows. */
export type Screen = { w: number; h: number; pxPerPt: number };
type Named = Pos & { name: string };

/** One look follows a line for at most so many things; the diagnosis looks at so many machines and, all lines together, so many belts. */
export const MAX_LINE = 200, MAX_MACHINES = 120, MAX_BELTS = 1500;

/** Lua: the player, the box, and helpers to follow belts and inserters; stops.ts uses it too. */
export const LINE = `local P = game.get_player(A.player)
${CHARTED}local s, f = P.surface, P.force
local BELT = {['transport-belt'] = true, ['underground-belt'] = true, splitter = true, loader = true, ['loader-1x1'] = true}
local L, T, R, D
if A.box then L, T, R, D = A.box.left_top.x, A.box.left_top.y, A.box.right_bottom.x, A.box.right_bottom.y
else
  local k = 32 * P.zoom * P.display_density_scale / A.screen.pxPerPt
  local c, hw, hh = P.position, A.screen.w / 2 / k, A.screen.h / 2 / k
  L, T, R, D = c.x - hw, c.y - hh, c.x + hw, c.y + hh
end
local function seen(e)
  local p = e.position
  return e.force == f and p.x >= L and p.x <= R and p.y >= T and p.y <= D and charted(p.x, p.y) and f.is_chunk_visible(s, chunk(p.x, p.y))
end
local function key(p) return math.floor(p.x) .. ',' .. math.floor(p.y) end
local function tilesOf(e, into)
  local b = e.bounding_box
  for x = math.floor(b.left_top.x + 0.1), math.ceil(b.right_bottom.x - 0.1) - 1 do
    for y = math.floor(b.left_top.y + 0.1), math.ceil(b.right_bottom.y - 0.1) - 1 do into[x .. ',' .. y] = true end
  end
  return into
end
-- the inserters round these things, as far as a long-handed one reaches
local function inserters(l)
  local a
  for _, e in ipairs(l) do
    local b = e.bounding_box
    a = a or {b.left_top.x, b.left_top.y, b.right_bottom.x, b.right_bottom.y}
    a = {math.min(a[1], b.left_top.x), math.min(a[2], b.left_top.y), math.max(a[3], b.right_bottom.x), math.max(a[4], b.right_bottom.y)}
  end
  return s.find_entities_filtered{type = 'inserter', force = f, area = {{a[1] - 3, a[2] - 3}, {a[3] + 3, a[4] + 3}}}
end
local function thingAt(p, self)
  for _, t in ipairs(s.find_entities_filtered{position = p, force = f}) do
    if t ~= self and t.unit_number and t.type ~= 'entity-ghost' and t.type ~= 'character' then return t end
  end
end
local function dropOf(i) return i.drop_target or thingAt(i.drop_position, i) end
local function pickOf(i) return i.pickup_target or thingAt(i.pickup_position, i) end
-- the belts before or behind one, also through the ground
local function step(e, side)
  local l = {}
  for _, n in ipairs(e.belt_neighbours[side]) do if n.type ~= 'entity-ghost' then l[#l + 1] = n end end
  if e.type == 'underground-belt' and e.underground_belt_neighbour and (e.belt_to_ground_type == 'input') == (side == 'outputs') then l[#l + 1] = e.underground_belt_neighbour end
  return l
end
${WHY_LUA}local passes, uses, recipeOf = W.passes, W.uses, W.recipeOf
local function contents(e, into)
  for i = 1, e.get_max_transport_line_index() do for _, c in ipairs(e.get_transport_line(i).get_contents()) do into[c.name] = (into[c.name] or 0) + c.count end end
  return into
end
local function named(e) return {name = e.name, x = e.position.x, y = e.position.y} end
`;

/** What an item put into the chest at x, y would run into; {} when nothing speaks against it. */
export const CHEST_FEEDS = LINE + `
local c = s.find_entities_filtered{type = 'container', force = f, position = {A.x, A.y}, limit = 1}[1]
if not c or not prototypes.item[A.item] or not P.can_reach_entity(c) then return '{}' end
-- holding the item already says nothing: it may be a stray one
local inside, own = c.get_inventory(defines.inventory.chest).get_contents(), true
if #inside == 0 then return '{}' end
for _, i in ipairs(inside) do if i.name ~= A.item then own = false end end
-- what takes the item out of a chest or lab: {the inserter or loader, where it goes}
local function out(e, any)
  local on, l = tilesOf(e, {}), {}
  for _, i in ipairs(inserters({e})) do if on[key(i.pickup_position)] and (any or passes(i, A.item)) then l[#l + 1] = {i, dropOf(i)} end end
  local b = e.bounding_box
  for _, i in ipairs(s.find_entities_filtered{type = {'loader', 'loader-1x1'}, force = f, area = {{b.left_top.x - 2, b.left_top.y - 2}, {b.right_bottom.x + 2, b.right_bottom.y + 2}}}) do
    if i.loader_type == 'output' and i.loader_container == e and passes(i, A.item) then l[#l + 1] = {i, i} end
  end
  return l
end
local met, todo, used, open, via, fed, order = {[c.unit_number] = true}, {}, false, false, nil, {}, {}
local function into(t)
  if not t or met[t.unit_number] then return end
  met[t.unit_number] = true
  if seen(t) then todo[#todo + 1] = t else open = true end
end
for _, o in ipairs(out(c)) do via = via or (o[2] and named(o[1])) into(o[2]) end
if not via then return '{}' end
local k = 1
while todo[k] and not used do
  if k > A.max then open = true break end
  local t = todo[k]
  k = k + 1
  if BELT[t.type] then
    for _, n in ipairs(step(t, 'outputs')) do into(n) end
    if t.type:find('loader', 1, true) and t.loader_type == 'input' then into(t.loader_container) end
    local on = tilesOf(t, {})
    for _, i in ipairs(inserters({t})) do if on[key(i.pickup_position)] and passes(i, A.item) then into(dropOf(i)) end end
  elseif t.type == 'container' or t.type == 'logistic-container' then
    local l = out(t)
    if #l == 0 then used = true end -- a store
    for _, o in ipairs(l) do into(o[2]) end
  elseif uses(t, A.item) ~= false then used = true
  else
    if not fed[t.name] then order[#order + 1] = t.name end
    fed[t.name] = (fed[t.name] or 0) + 1
    if t.type == 'lab' then for _, o in ipairs(out(t, true)) do into(o[2]) end end -- labs that hand packs on
  end
end
if used then return '{}' end
-- the nearest chest on screen with room that nothing takes from, one that holds the item before others
local near = {}
for _, e in ipairs(s.find_entities_filtered{type = 'container', force = f, area = {{math.max(L, P.position.x - 20), math.max(T, P.position.y - 20)}, {math.min(R, P.position.x + 20), math.min(D, P.position.y + 20)}}}) do
  if e ~= c and seen(e) then near[#near + 1] = {e, (e.position.x - c.position.x) ^ 2 + (e.position.y - c.position.y) ^ 2} end
end
table.sort(near, function(a, b) return a[2] < b[2] end)
local free
for n = 1, math.min(#near, 15) do
  local e = near[n][1]
  local inv = e.get_inventory(defines.inventory.chest)
  if inv.count_empty_stacks() > 0 and #out(e, true) == 0 then -- asking the inventory about the item itself desyncs the client
    local holds = false
    for _, i in ipairs(inv.get_contents()) do if i.name == A.item then holds = true end end
    if holds or not free then free = named(e) end
    if holds then break end
  end
end
local names = {}
for _, n in ipairs(order) do names[#names + 1] = {name = n, count = fed[n]} end
return helpers.table_to_json{chest = named(c), via = via, feeds = names, open = open or nil, own = own or nil, free = free}`;

export type ChestFeeds = { chest: Named; via: Named; /** The machines behind it on screen, none of which uses the item; empty: none is on screen. */ feeds: { name: string; count: number }[]; /** The line goes on where the screen does not show it. */ open?: boolean; /** The chest holds this item and nothing else. */ own?: boolean; /** A chest nothing takes from. */ free?: Named };
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []); // an empty Lua table comes as {}
const at = (p: Pos) => `${p.x},${p.y}`;

/**
 * Whether the item is foreign to what a chest in reach feeds: an inserter or loader takes from it and lets the item through, the chest
 * is not empty, and nothing behind it, as far as the screen shows, uses the item. Undefined: put it in. Else mayGoIn decides.
 */
export async function chestFeeds(b: Bridge, player: string, chest: Pos, item: string, screen: Screen): Promise<ChestFeeds | undefined> {
  const r = await query(b, CHEST_FEEDS, { player, x: chest.x, y: chest.y, item, screen, max: MAX_LINE });
  return r?.chest && r.via ? { ...r, feeds: list(r.feeds) } : undefined;
}

/** Put it in all the same and say so (chestNote): no machine of the line is on screen, or the line goes on off screen and the chest holds nothing but this item, so its user is most likely there. */
export const mayGoIn = (c: ChestFeeds): boolean => !c.feeds.length || (!!c.open && !!c.own);

const fed = (c: ChestFeeds): string => c.feeds.map((x) => many(x.count, x.name)).join(', ');

export function chestRefusal(c: ChestFeeds, item: string): string {
  return `the ${c.chest.name} at ${at(c.chest)} feeds ${fed(c)} (the ${c.via.name} at ${at(c.via)} takes from it), and nothing there${c.open ? ' on screen' : ''} uses ${item}: it would block the feed. ` +
    `Put it into ${c.free ? `the ${c.free.name} at ${at(c.free)}, which nothing takes from` : 'a chest nothing takes from, or place a new one'} (insert_into with mixed true only for a mixed feed on purpose)`;
}

export const chestNote = (c: ChestFeeds, item: string): string =>
  `the ${c.via.name} at ${at(c.via)} takes from the ${c.chest.name} at ${at(c.chest)}, and ${c.feeds.length ? `the ${fed(c)} on screen ${c.feeds.length === 1 && c.feeds[0]!.count === 1 ? 'does' : 'do'} not use ${item}, but the line goes on off screen and the chest held only ${item}` : 'no machine it feeds is on screen'}: if the line has no use for ${item}, take it out again`;

// ---------- what holds up a machine that stands still ----------

const FEED_BACK = LINE + `
local STATUS = {} for k, v in pairs(defines.entity_status) do STATUS[v] = k end
local WAITS = {no_fuel = true, no_ingredients = true, item_ingredient_shortage = true, missing_science_packs = true, no_ammo = true}
local TYPES = {'assembling-machine', 'furnace', 'lab', 'rocket-silo', 'boiler', 'ammo-turret'}
local function lacks(m)
  local l = W.short(m)
  if m.type == 'ammo-turret' then l[1] = 'ammunition' end
  if STATUS[m.status] == 'no_fuel' then l[#l + 1] = 'fuel' end
  return l
end
local belts, cut, lineAt, lines = 0, false, {}, {}
local function held(i) local h = i.held_stack if h.valid_for_read then return h.name, h.count end end
-- the line a belt belongs to: what nobody on it takes, standing where it ends, and in the hands that put onto it
local function lineOf(b)
  if lineAt[b.unit_number] then return lineAt[b.unit_number] end
  local n = #lines + 1
  local got, all, heads = {[b.unit_number] = true}, {b}, {}
  local function walk(side, from, each)
    local k = from
    while all[k] do
      local e, next_ = all[k], step(all[k], side)
      if each then each(e, next_) end
      if #all >= A.max_line or belts + #all >= A.max_belts then cut = true return end
      for _, x in ipairs(next_) do if seen(x) and not got[x.unit_number] then got[x.unit_number] = true all[#all + 1] = x end end
      k = k + 1
    end
  end
  walk('outputs', 1, function(e, l) if #l == 0 and not (e.type:find('loader', 1, true)) then heads[#heads + 1] = e end end)
  walk('inputs', 1)
  belts = belts + #all
  local on, takers, blind, known = {}, {}, false, {}
  for _, e in ipairs(all) do lineAt[e.unit_number] = n tilesOf(e, on) end
  local round = inserters(all)
  for _, i in ipairs(round) do if on[key(i.pickup_position)] then
    local d = seen(i) and dropOf(i)
    if d and seen(d) then takers[#takers + 1] = {i, d} elseif d ~= nil then blind = true end
  end end
  local function used(item)
    if known[item] == nil then
      known[item] = blind
      for _, t in ipairs(takers) do if not known[item] and passes(t[1], item) and uses(t[2], item) ~= false then known[item] = true end end
    end
    return known[item]
  end
  local foreign, near, been = {}, heads, {}
  for _ = 1, 3 do
    local before = {}
    for _, e in ipairs(near) do if not been[e.unit_number] then
      been[e.unit_number] = true
      for item in pairs(contents(e, {})) do if not used(item) then foreign[item] = foreign[item] or {item = item, count = 0, tiles = {}} end end
      for _, x in ipairs(step(e, 'inputs')) do if seen(x) then before[#before + 1] = x end end
    end end
    near = before
  end
  if next(foreign) then for _, e in ipairs(all) do for item, c in pairs(contents(e, {})) do local g = foreign[item] if g then
    g.count = g.count + c
    g.tiles[#g.tiles + 1] = {x = e.position.x, y = e.position.y}
  end end end end
  local hands = {}
  for _, i in ipairs(round) do if on[key(i.drop_position)] and seen(i) then
    local item, count = held(i)
    if item and not used(item) and (next(foreign) or STATUS[i.status] == 'waiting_for_space_in_destination') then
      local h, from = named(i), pickOf(i)
      h.item, h.count, h.has = item, count, {}
      if from and seen(from) and (from.type == 'container' or from.type == 'logistic-container') then
        h.from = named(from)
        for _, c in ipairs(from.get_inventory(defines.inventory.chest).get_contents()) do if #h.has < 20 then h.has[#h.has + 1] = c.name end end
      end
      hands[#hands + 1] = h
    end
  end end
  local l = {foreign = {}, hands = hands}
  for _, g in pairs(foreign) do l.foreign[#l.foreign + 1] = g end
  lines[n] = l
  return n
end
-- the inserters that put into a machine, read once each
local putInto = {}
local function feeders(m)
  if not putInto[m.unit_number] then
    local on, l = tilesOf(m, {}), {}
    for _, i in ipairs(inserters({m})) do if on[key(i.drop_position)] and seen(i) then l[#l + 1] = i end end
    putInto[m.unit_number] = l
  end
  return putInto[m.unit_number]
end
local machines, out = {}, {}
for _, m in ipairs(s.find_entities_filtered(A.x and {type = TYPES, force = f, position = {A.x, A.y}, limit = 1} or {type = TYPES, force = f, area = {{L, T}, {R, D}}})) do
  if WAITS[STATUS[m.status]] and seen(m) then
    if #machines >= A.max then cut = true break end
    machines[#machines + 1] = m
  end
end
for _, m in ipairs(machines) do
  local r, open, met, on = named(m), {m}, {[m.unit_number] = true}, {}
  r.lines, r.hands, r.stands = {}, {}, {}
  local k = 1
  while open[k] and k <= 40 do -- a lab may get its packs through other labs
    local cur = open[k]
    k = k + 1
    for _, i in ipairs(feeders(cur)) do
      local item, count = held(i)
      if item and uses(cur, item) == false then local h = named(i) h.item, h.count = item, count r.hands[#r.hands + 1] = h end
      local why = W.why(i)
      if why then local h = named(i) h.why = why r.stands[#r.stands + 1] = h end
      local from = pickOf(i)
      if from and seen(from) and not met[from.unit_number] then
        met[from.unit_number] = true
        if from.type == 'lab' then open[#open + 1] = from
        elseif BELT[from.type] then on[lineOf(from)] = true end
      end
    end
  end
  for n in pairs(on) do if #lines[n].foreign > 0 or #lines[n].hands > 0 then r.lines[#r.lines + 1] = n end end
  if #r.lines > 0 or #r.hands > 0 or #r.stands > 0 then r.lacks = lacks(m) out[#out + 1] = r end
end
return helpers.table_to_json{machines = out, lines = lines, cut = cut or nil}`;

type Hand = Named & { item: string; count: number };
export type HeldUp = {
  machines: (Named & { lacks: string[]; /** Numbers of the lines it is fed from, from 1. */ lines: number[]; /** Inserters at it that hold what it cannot use. */ hands: Hand[]; /** The inserters that feed it and stand, each with the reason a player can see. */ stands?: (Named & { why: Why })[] })[];
  lines: { foreign: { item: string; count: number; tiles: Pos[] }[]; hands: (Hand & { /** The chest it takes from and what lies there. */ from?: Named; has: string[] })[] }[];
  cut?: boolean;
};

/** The waiting machines with a foreign item on their feed or an inserter to them that stands for a reason to see: the one at a place, or all in the box a map shows. */
export async function feedBack(b: Bridge, player: string, where: { at: Pos; screen: Screen } | { box: Box }): Promise<HeldUp> {
  const r = await query(b, FEED_BACK, { player, max: MAX_MACHINES, max_line: MAX_LINE, max_belts: MAX_BELTS, ...('box' in where ? { box: where.box } : { x: where.at.x, y: where.at.y, screen: where.screen }) });
  if (!r || !('machines' in r)) throw new Error('the look at what feeds the machines gave nothing');
  return {
    machines: list<any>(r.machines).map((m) => ({ ...m, lacks: list(m.lacks), lines: list(m.lines), hands: list(m.hands), stands: list(m.stands) })),
    lines: list<any>(r.lines).map((l) => ({ foreign: list<any>(l.foreign).map((g) => ({ ...g, tiles: list(g.tiles) })), hands: list<any>(l.hands).map((h) => ({ ...h, has: list(h.has) })) })),
    ...(r.cut ? { cut: true } : {}),
  };
}

// ---------- what keeps the fuel away ----------

/** So many of the machines without fuel are followed back, and so many belts upstream, all of them together. */
export const FUEL_MACHINES = 4, FUEL_BELTS = 600;

// From a machine back: its inserters, the chest or belt they take from, up that belt to what puts onto it and to its start. The first thing
// that stands on the way of the fuel, inside the box only. Fuel already at an inserter: only that inserter can be at fault.
export const FUEL_WAY = LINE + `
local STATUS = {} for k, v in pairs(defines.entity_status) do STATUS[v] = k end
local STANDS = {no_fuel = true, no_power = true}
local HARMLESS = {enough = true, full = true, limit = true, empty = true, sink = true}
local burner
local function fuel(item)
  local p = prototypes.item[item]
  for _, c in pairs(p and p.fuel_categories or {}) do if burner.fuel_categories[c] then return true end end
  return false
end
local function holds(e)
  if not e then return false end
  local l = {}
  if BELT[e.type] then for item in pairs(contents(e, {})) do l[#l + 1] = {name = item} end
  else
    local which = (e.type == 'container' or e.type == 'logistic-container') and defines.inventory.chest or (e.type == 'assembling-machine' or e.type == 'furnace') and defines.inventory.crafter_output
    local inv = which and e.get_inventory(which)
    l = inv and inv.get_contents() or l
  end
  for _, c in ipairs(l) do if fuel(c.name) then return true end end
  return false
end
local function filtered(i)
  if not i.use_filters or i.inserter_filter_mode ~= 'whitelist' then return false end
  for n = 1, i.filter_slot_count do
    local g = i.get_filter(n)
    local item = g and g.name and (type(g.name) == 'string' and g.name or g.name.name)
    if item and fuel(item) then return true end
  end
  return false
end
local function stands(i, why) return {k = 'inserter', name = i.name, x = i.position.x, y = i.position.y, why = why} end
-- what puts something down, by the tile it drops on
local drops = {}
for _, e in ipairs(s.find_entities_filtered{type = {'inserter', 'mining-drill'}, force = f, area = {{L, T}, {R, D}}}) do
  if seen(e) then local k = key(e.drop_position) drops[k] = drops[k] or {} table.insert(drops[k], e) end
end
local belts = 0
-- up the belt that an inserter takes from
local function upstream(first)
  local way, got, k = {first}, {[first.unit_number] = true}, 1
  local l = {near = false, any = false, lanes = {}, putters = {}, cut = false}
  while way[k] do
    local e = way[k]
    if belts >= A.max_belts then l.cut = true break end
    belts = belts + 1
    for n = 1, e.get_max_transport_line_index() do
      for _, c in ipairs(e.get_transport_line(n).get_contents()) do
        l.lanes[(n - 1) % 2 + 1] = true
        if fuel(c.name) then l.any = true if k <= 3 then l.near = true end end
      end
    end
    for tile in pairs(tilesOf(e, {})) do for _, p in ipairs(drops[tile] or {}) do l.putters[#l.putters + 1] = p end end
    local before = step(e, 'inputs')
    if #before == 0 then l.start = e end
    for _, n in ipairs(before) do
      if not seen(n) then l.cut = true elseif not got[n.unit_number] then got[n.unit_number] = true way[#way + 1] = n end
    end
    k = k + 1
  end
  return l
end
-- Only what is shown to carry fuel is named: a source that holds some, a filter that names one, a drill on one. An empty belt or a source
-- of ore says nothing: the machines may be fuelled by hand.
local function judge(l)
  if l.any then return nil end -- fuel is on the way, however far up
  for _, p in ipairs(l.putters) do
    if p.type == 'inserter' then
      local why = W.why(p)
      if why and not HARMLESS[why.k] and (holds(pickOf(p)) or filtered(p)) then return stands(p, why) end
    else
      local st, ore = STATUS[p.status], p.mining_target
      if STANDS[st] and ore and fuel(ore.name) then return {k = 'drill', name = p.name, x = p.position.x, y = p.position.y, status = st} end
    end
  end
  if l.cut then return nil end
  -- a lane that nothing is on, and an inserter at it that waits for the fuel its filter names
  if not (l.lanes[1] and l.lanes[2]) then
    for _, p in ipairs(l.putters) do
      if p.type == 'inserter' then
        local why = W.why(p)
        if why and why.k == 'empty' and filtered(p) then return stands(p, why) end
      end
    end
  end
  -- a loader is fed by what it stands at, which this walk does not follow
  if l.wanted and #l.putters == 0 and l.start and not l.start.type:find('loader', 1, true) then return {k = 'belt', x = l.start.position.x, y = l.start.position.y} end
end
local function back(m)
  burner = m.prototype.burner_prototype
  if not burner then return nil end
  local on, ways, seenLine, arrives = tilesOf(m, {}), {}, {}, false
  for _, i in ipairs(inserters({m})) do if seen(i) and on[key(i.drop_position)] then
    local from = pickOf(i)
    if from and seen(from) then
      local why = W.why(i)
      if holds(from) then
        arrives = true
        if why and not HARMLESS[why.k] then return stands(i, why) end
      elseif BELT[from.type] then
        local l = seenLine[from.unit_number]
        if not l then
          l = upstream(from)
          seenLine[from.unit_number] = l
          if l.near then arrives = true if why and not HARMLESS[why.k] then return stands(i, why) end end
          ways[#ways + 1] = l
        end
        if filtered(i) then l.wanted = true end -- the belt is meant to bring fuel
      elseif why and filtered(i) then return stands(i, why) end
    end
  end end
  if arrives then return nil end
  -- with two belts into it and no fuel on either, only what stands names the one for the fuel
  for _, l in ipairs(ways) do
    local found = judge(l)
    if found and (found.k ~= 'belt' or #ways == 1) then return found end
  end
end
local todo = {}
for _, m in ipairs(s.find_entities_filtered{name = A.name, force = f, area = {{L, T}, {R, D}}}) do
  if STATUS[m.status] == 'no_fuel' and seen(m) then todo[#todo + 1] = {m, (m.position.x - A.x) ^ 2 + (m.position.y - A.y) ^ 2} end
end
table.sort(todo, function(a, b) return a[2] < b[2] end)
for n = 1, math.min(#todo, A.max) do
  local found = back(todo[n][1])
  if found then return helpers.table_to_json(found) end
end
return '{}'`;

const STOOD: Record<string, string> = { no_fuel: 'it has no fuel', no_power: 'it has no power' };

/** One sentence on what keeps fuel from the machines of that name that have none, nearest to at, inside a box a map shows; undefined: nothing to name. */
export async function fuelWay(b: Bridge, player: string, name: string, at: Pos, box: Box): Promise<string | undefined> {
  const r = await query(b, FUEL_WAY, { player, name, x: at.x, y: at.y, box, max: FUEL_MACHINES, max_belts: FUEL_BELTS });
  const place = () => `${r.x}, ${r.y}`;
  if (r?.k === 'inserter') return `Fuel: ${r.name} ${place()}: ${whyText(r.why)}.`;
  if (r?.k === 'drill') return `Fuel: ${r.name} ${place()} stands: ${STOOD[r.status] ?? r.status}.`;
  return r?.k === 'belt' ? `Fuel: none on the belt, which starts at ${place()} with nothing putting on it.` : undefined;
}

/** 25.5..27.5,114.5 for a straight run, else its two ends. */
function stretch(tiles: Pos[]): string {
  const xs = tiles.map((t) => t.x), ys = tiles.map((t) => t.y);
  const span = (v: number[]) => { const a = Math.min(...v), z = Math.max(...v); return a === z ? `${a}` : `${a}..${z}`; };
  return `${span(xs)},${span(ys)}`;
}
const a = (n: string) => `${/^[aeiou]/.test(n) ? 'an' : 'a'} ${n}`;
const many = (n: number, name: string) => `${n} ${name}${n > 1 && /[a-z]$/.test(name) ? 's' : ''}`;
const some = (n: number, item: string) => (n === 1 ? a(item) : `${n} ${item}`);

function who(ms: HeldUp['machines']): string {
  const names = [...new Set(ms.map((m) => m.name))], lacks = [...new Set(ms.flatMap((m) => m.lacks))];
  const what = ms.length === 1 ? `the ${names[0]} at ${at(ms[0]!)}` : `${names.map((n) => many(ms.filter((m) => m.name === n).length, n)).join(' and ')} (${ms.slice(0, 2).map(at).join(' ')}${ms.length > 2 ? ' and more' : ''})`;
  return `${what} ${ms.length === 1 ? 'waits' : 'wait'}${lacks.length ? ` for ${lacks.slice(0, 3).join(', ')}` : ''}`;
}

/** One line per blocked feed, the one that stops most machines first: who waits for what, and the foreign item or the standing inserter with its place. */
export function heldUpLines(h: HeldUp, max = 5): string[] {
  const out: { n: number; text: string }[] = [];
  h.lines.forEach((l, i) => {
    const ms = h.machines.filter((m) => m.lines.includes(i + 1));
    if (!ms.length) return;
    const wants = new Set(ms.flatMap((m) => m.lacks)), told = new Set<string>();
    const lies = (item: string, more: boolean) => {
      const g = l.foreign.find((x) => x.item === item);
      if (!g?.count || told.has(item)) return '';
      told.add(item);
      return more ? `, ${g.count} more ${g.count === 1 ? 'lies' : 'lie'} on ${stretch(g.tiles)}` : `${some(g.count, item)} ${g.count === 1 ? 'lies' : 'lie'} on ${stretch(g.tiles)}, where the belt ends, and nothing there takes ${g.count === 1 ? 'it' : 'them'}`;
    };
    const parts = l.hands.slice(0, 3).map((x) => `the ${x.name} ${at(x)} that ${x.has.some((n) => wants.has(n)) ? 'brings it' : 'puts onto the belt'} holds ${some(x.count, x.item)}${lies(x.item, true)}`);
    for (const g of l.foreign.slice(0, 4)) { const t = lies(g.item, false); if (t) parts.push(t); }
    if (parts.length) out.push({ n: ms.length, text: `${who(ms)}; ${parts.join('; ')}. ${l.hands.length ? `Take it out of ${l.hands[0]!.from ? `the ${l.hands[0]!.from.name} at ${at(l.hands[0]!.from)}` : 'what that inserter takes from'}, set_filter on that inserter, then clear_belt there` : 'Stop what puts it there, then clear_belt'}` });
  });
  const hands = new Map<string, { hand: Hand; ms: HeldUp['machines'] }>();
  for (const m of h.machines) for (const x of m.hands) { const g = hands.get(at(x)) ?? { hand: x, ms: [] }; g.ms.push(m); hands.set(at(x), g); }
  for (const { hand: x, ms } of hands.values()) out.push({ n: ms.length, text: `${who(ms)}; the ${x.name} ${at(x)} that feeds ${ms.length === 1 ? 'it' : 'them'} holds ${some(x.count, x.item)}, which cannot go in: pick the inserter up and place it again with a filter` });
  const still = new Map<string, { i: Named & { why: Why }; ms: HeldUp['machines'] }>();
  for (const m of h.machines) for (const x of m.stands ?? []) if (keepsOut(x.why, m.lacks)) { const g = still.get(at(x)) ?? { i: x, ms: [] }; g.ms.push(m); still.set(at(x), g); }
  for (const { i, ms } of still.values()) out.push({ n: ms.length, text: `${who(ms)}; the ${i.name} ${at(i)} that feeds ${ms.length === 1 ? 'it' : 'them'} stands: ${whyText(i.why, ms.flatMap((m) => m.lacks))}` });
  return out.sort((p, q) => q.n - p.n).slice(0, max).map((x) => x.text);
}
