// Follows a belt as a player's eye does on the map: what loads it, where it ends, and which machines take from it. Read-only, charted land only.
import type { Bridge } from './bridge.ts';
import { query } from './senses.ts';

type Pos = { x: number; y: number };
export type Count = { name: string; count: number };
/** loaded_by: drills (by what they mine) and machines whose inserters drop on it, upstream; feeds: machines whose inserters take from it, downstream; ends: the last tiles. */
export type BeltLine = { belts: number; loaded_by: Count[]; feeds: Count[]; ends: Pos[] };

const LINE = `local P = game.get_player(A.player)
local s, f = P.surface, P.force
local kinds = {'transport-belt', 'underground-belt', 'splitter'}
local first = s.find_entities_filtered{type = kinds, position = {A.x, A.y}, limit = 1}[1]
if not first then return '{}' end
local function charted(p) return f.is_chunk_charted(s, {math.floor(p.x / 32), math.floor(p.y / 32)}) end
local function follow(side)
  local seen, list, k = {[first.unit_number] = true}, {first}, 1
  while list[k] and k < 1500 do
    local e, next = list[k], {}
    for _, n in ipairs(e.belt_neighbours[side]) do next[#next + 1] = n end
    if e.type == 'underground-belt' and e.underground_belt_neighbour and (e.belt_to_ground_type == 'input') == (side == 'outputs') then next[#next + 1] = e.underground_belt_neighbour end
    for _, n in ipairs(next) do if n.type ~= 'entity-ghost' and not seen[n.unit_number] and charted(n.position) then seen[n.unit_number] = true list[#list + 1] = n end end
    e, k = nil, k + 1
  end
  return list, seen
end
local down, isDown = follow('outputs')
local up, isUp = follow('inputs')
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
local feeds, loads, done = {}, {}, {}
local td, tu = tiles(down), tiles(up)
for _, i in ipairs(s.find_entities_filtered{type = 'inserter', area = box(down)}) do
  local d = on(td, i.pickup_position) and i.drop_target
  if d and d.unit_number and not done[d.unit_number] and not d.type:find('belt') then done[d.unit_number] = true add(feeds, d.name) end
end
for _, i in ipairs(s.find_entities_filtered{type = 'inserter', area = box(up)}) do
  local d = on(tu, i.drop_position) and i.pickup_target
  if d and not d.type:find('belt') then add(loads, d.name) end
end
for _, d in ipairs(s.find_entities_filtered{type = 'mining-drill', area = box(up)}) do
  if on(tu, d.drop_position) then add(loads, d.name .. ' on ' .. (d.mining_target and d.mining_target.name or 'nothing')) end
end
local ends = {}
for _, e in ipairs(down) do if #ends < 4 and #e.belt_neighbours.outputs == 0 and not (e.type == 'underground-belt' and e.belt_to_ground_type == 'input') then ends[#ends + 1] = e.position end end
return helpers.table_to_json{belts = #down + #up - 1, loaded_by = out(loads), feeds = out(feeds), ends = ends}`;

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []); // an empty Lua table comes as {}
/** The belt line through a tile, or undefined when no belt is there. */
export async function beltLine(b: Bridge, player: string, at: Pos): Promise<BeltLine | undefined> {
  const r = await query(b, LINE, { player, x: at.x, y: at.y });
  return r.belts === undefined ? undefined : { belts: r.belts, loaded_by: list<Count>(r.loaded_by), feeds: list<Count>(r.feeds), ends: list<Pos>(r.ends) };
}
/** In words, for a tool result. */
export function lineText(l: BeltLine): string {
  const say = (c: Count[]) => (c.length ? c.slice(0, 5).map((x) => `${x.count} ${x.name}`).join(', ') : 'nothing');
  return `a line of ${l.belts} belts, loaded by ${say(l.loaded_by)}; it feeds ${say(l.feeds)}${l.ends.length ? `; ends at ${l.ends.map((p) => `${p.x}, ${p.y}`).join(' and ')}` : ''}`;
}
