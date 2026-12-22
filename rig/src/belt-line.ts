// Follows a belt as a player's eye does on the map: what loads it, where it ends, and which machines take from it. Read-only, charted land only.
import type { Bridge } from './bridge.ts';
import { CHARTED, query } from './senses.ts';
import { shutSaid, SIDE_FEED } from './build.ts';

type Pos = { x: number; y: number };
export type Count = { name: string; count: number };
/** loaded_by: drills (by what they mine) and machines whose inserters drop on it, upstream; also_loaded_downstream: the same for
 *  the rest of the line, past the tile looked at, with the lines that join it there; feeds: machines whose inserters take from it, downstream; ends: the last tiles. */
export type BeltLine = { belts: number; loaded_by: Count[]; also_loaded_downstream: Count[]; feeds: Count[]; ends: Pos[];
  /** Where this line, or one that joins it, runs into the side of an underground with items on the shut lane. */ shut?: string[] };

const LINE = `local P = game.get_player(A.player)
` + CHARTED + SIDE_FEED + `local s = P.surface
local kinds = {'transport-belt', 'underground-belt', 'splitter'}
local first = s.find_entities_filtered{type = kinds, position = {A.x, A.y}, limit = 1}[1]
if not first or not shown(first) then return '{}' end
local function follow(side, from, cap)
  local seen, list, k = {}, {}, 1
  for _, e in ipairs(from) do seen[e.unit_number] = true list[#list + 1] = e end
  while list[k] and k < cap do
    local e, next = list[k], {}
    for _, n in ipairs(e.belt_neighbours[side]) do next[#next + 1] = n end
    if e.type == 'underground-belt' and e.underground_belt_neighbour and (e.belt_to_ground_type == 'input') == (side == 'outputs') then next[#next + 1] = e.underground_belt_neighbour end
    for _, n in ipairs(next) do if n.type ~= 'entity-ghost' and not seen[n.unit_number] and shown(n) then seen[n.unit_number] = true list[#list + 1] = n end end
    e, k = nil, k + 1
  end
  return list
end
local down = follow('outputs', {first}, 1500)
local up = follow('inputs', {first}, 1500)
local all = follow('inputs', down, 3000) -- the downstream part and whatever joins it from the side
local function box(list)
  local a = {first.position.x, first.position.y, first.position.x, first.position.y}
  for _, e in ipairs(list) do local p = e.position a = {math.min(a[1], p.x), math.min(a[2], p.y), math.max(a[3], p.x), math.max(a[4], p.y)} end
  return {{a[1] - 4, a[2] - 4}, {a[3] + 4, a[4] + 4}}
end
local function tiles(list) local t = {} for _, e in ipairs(list) do local b = e.bounding_box
  for x = math.floor(b.left_top.x + 0.1), math.ceil(b.right_bottom.x - 0.1) - 1 do for y = math.floor(b.left_top.y + 0.1), math.ceil(b.right_bottom.y - 0.1) - 1 do t[x .. ',' .. y] = true end end end return t end
local function on(t, p) return t[math.floor(p.x) .. ',' .. math.floor(p.y)] end
local function add(m, name) m[name] = (m[name] or 0) + 1 end
local function out(m) local l = {} for n, c in pairs(m) do l[#l + 1] = {name = n, count = c} end table.sort(l, function(a, b) return a.count > b.count end) return l end
local feeds, loads, later, done = {}, {}, {}, {}
local td, tu, ta = tiles(down), tiles(up), tiles(all)
local function loader(p, name) if on(tu, p) then add(loads, name) elseif on(ta, p) then add(later, name) end end
for _, i in ipairs(s.find_entities_filtered{type = 'inserter', area = box(down)}) do
  local d = shown(i) and on(td, i.pickup_position) and i.drop_target
  if d and shown(d) and d.unit_number and not done[d.unit_number] and not d.type:find('belt') then done[d.unit_number] = true add(feeds, d.name) end
end
for _, i in ipairs(s.find_entities_filtered{type = 'inserter', area = box(all)}) do
  local d = shown(i) and on(ta, i.drop_position) and i.pickup_target
  if d and shown(d) and not d.type:find('belt') then loader(i.drop_position, d.name) end
end
for _, d in ipairs(s.find_entities_filtered{type = 'mining-drill', area = box(all)}) do
  if shown(d) and on(ta, d.drop_position) then loader(d.drop_position, d.name .. ' on ' .. (d.mining_target and d.mining_target.name or 'nothing')) end
end
local ends = {}
for _, e in ipairs(down) do if #ends < 4 and #e.belt_neighbours.outputs == 0 and not (e.type == 'underground-belt' and e.belt_to_ground_type == 'input') then ends[#ends + 1] = e.position end end
local sides, seen = {}, {}
for _, list in ipairs({all, up}) do for _, e in ipairs(list) do
  if not seen[e.unit_number] then seen[e.unit_number] = true sides[#sides + 1] = sideFeed(s, e) end
end end
return helpers.table_to_json{sides = sides, belts = #down + #up - 1, loaded_by = out(loads), also_loaded_downstream = out(later), feeds = out(feeds), ends = ends}`;

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []); // an empty Lua table comes as {}
/** The belt line through a tile, or undefined when no belt is there. */
export async function beltLine(b: Bridge, player: string, at: Pos): Promise<BeltLine | undefined> {
  const r = await query(b, LINE, { player, x: at.x, y: at.y });
  const shut = shutSaid(r.sides);
  return r.belts === undefined ? undefined : { ...(shut.length ? { shut } : {}), belts: r.belts, loaded_by: list<Count>(r.loaded_by), also_loaded_downstream: list<Count>(r.also_loaded_downstream), feeds: list<Count>(r.feeds), ends: list<Pos>(r.ends) };
}
/** In words, for a tool result. */
export function lineText(l: BeltLine): string {
  const say = (c: Count[]) => (c.length ? c.slice(0, 5).map((x) => `${x.count} ${x.name}`).join(', ') : 'nothing');
  return `a line of ${l.belts} belts, loaded by ${say(l.loaded_by)}${l.also_loaded_downstream.length ? `; further along, past this tile, ${say(l.also_loaded_downstream)} also load it` : ''}; it feeds ${say(l.feeds)}${l.ends.length ? `; ends at ${l.ends.map((p) => `${p.x}, ${p.y}`).join(' and ')}` : ''}${l.shut ? `. ${l.shut.join('. ')}` : ''}`;
}
