// Follows a belt as a player's eye does on the map: what loads it, where it ends, and which machines take from it. Read-only, charted land only.
import type { Bridge } from './bridge.ts';
import { CHARTED, query } from './senses.ts';
import { shutSaid, SIDE_FEED, type Dir } from './build.ts';

type Pos = { x: number; y: number };
export type Count = { name: string; count: number };
/** loaded_by: drills (by what they mine) and machines whose inserters drop on it, upstream; also_loaded_downstream: the same for
 *  the rest of the line, past the tile looked at, with the lines that join it there; feeds: machines whose inserters take from it, downstream; ends: the last tiles. */
export type BeltLine = { belts: number; loaded_by: Count[]; also_loaded_downstream: Count[]; feeds: Count[]; ends: Pos[];
  /** Where this line, or one that joins it, runs into the side of an underground with items on the shut lane. */ shut?: string[];
  /** Empty pieces that nothing feeds and that turn a curve of this line into a side-load (two at most). */ stubs?: Stub[];
  /** The read of those pieces failed: its error. */ stub_error?: string };
export type Stub = Pos & { name: string; into: Pos };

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
-- A leftover piece that feeds a curve from behind makes it a side-load. Named only when it holds nothing and nothing can feed it.
local function held(e) for i = 1, e.get_max_transport_line_index() do if #e.get_transport_line(i).get_contents() > 0 then return true end end return false end
local function supplied(e) -- what the line from the side carries, on it or a few tiles before it; nil when nothing
  local queue, got, k, has = {e}, {[e.unit_number] = true}, 1, {}
  while queue[k] and k <= 8 do
    local n = queue[k]
    if shown(n) then
      for i = 1, n.get_max_transport_line_index() do for _, c in ipairs(n.get_transport_line(i).get_contents()) do has[c.name] = true end end
      local back = {}
      for _, m in ipairs(n.belt_neighbours.inputs) do back[#back + 1] = m end
      if n.type == 'underground-belt' and n.belt_to_ground_type == 'output' then back[#back + 1] = n.underground_belt_neighbour end
      for _, m in ipairs(back) do if m.type ~= 'entity-ghost' and not got[m.unit_number] then got[m.unit_number] = true queue[#queue + 1] = m end end
    end
    k = k + 1
  end
  return next(has) and has or nil
end
local DROPS = {'inserter', 'mining-drill', 'furnace', 'assembling-machine'} -- a recycler is a furnace
local function dropped(e) -- something that puts onto this tile, built or still a ghost
  local p = e.position
  local area = {{p.x - 3, p.y - 3}, {p.x + 3, p.y + 3}}
  for _, f in ipairs({{type = DROPS, area = area}, {type = 'entity-ghost', ghost_type = DROPS, area = area}}) do
    for _, m in ipairs(s.find_entities_filtered(f)) do
      local d = m.drop_position
      if d and math.floor(d.x) == math.floor(p.x) and math.floor(d.y) == math.floor(p.y) then return true end
    end
  end
  return false
end
local STEP = {[0] = {0, -1}, [4] = {1, 0}, [8] = {0, 1}, [12] = {-1, 0}}
local function burns(m)
  local p
  if m.type == 'entity-ghost' then p = m.ghost_prototype else p = m.prototype end
  return p.burner_prototype ~= nil
end
local BOXES = {container = true, ['logistic-container'] = true, ['linked-container'] = true, ['infinity-container'] = true, ['cargo-wagon'] = true, ['cargo-landing-pad'] = true, ['space-platform-hub'] = true}
local MACHINES = {['assembling-machine'] = true, furnace = true, ['rocket-silo'] = true}
-- Whether the machine an inserter feeds from the line needs nothing but what the line from the side carries. A burner
-- needs fuel; a furnace takes one thing; of the others the recipe must be read, and every solid ingredient be carried.
local function served(m, kind, has)
  if burns(m) then return false end
  if kind == 'furnace' then return true end
  local ok, r = pcall(function() return m.get_recipe() end)
  if not ok or not r then return false end
  for _, i in ipairs(r.ingredients) do if i.type ~= 'fluid' and not has[i.name] then return false end end
  return true
end
local walked = 0 -- tiles followed for all candidates of this call together
-- Whether the free lane past the fed tile is wanted: something else lies or loads there, or the line serves burners. Every output
-- of a splitter is followed. What cannot be told to the end counts as wanted: the bound, land not shown, a splitter with another
-- input, a ghost belt ahead, an entrance without its exit, an inserter that does not put
-- into a machine or a container, a machine that may need something else (see served). A side-load onto another belt ends a branch.
local function wanted(e, has)
  local path, queued, mine, ahead, k = {e}, {[e.unit_number] = true}, {}, {}, 1
  while path[k] do
    local cur = path[k]
    walked = walked + 1
    if walked > 1500 or not shown(cur) then return true end
    local under = cur.type == 'underground-belt' and cur.belt_to_ground_type == 'input'
    local v = not under and STEP[cur.direction]
    for key in pairs(tiles({cur})) do
      mine[key] = true
      local x, y = key:match('([^,]+),([^,]+)')
      if v then ahead[(x + v[1]) .. ',' .. (y + v[2])] = true end
    end
    for i = 1, cur.get_max_transport_line_index() do for _, c in ipairs(cur.get_transport_line(i).get_contents()) do if not has[c.name] then return true end end end
    local nexts = {}
    if under then
      if not cur.underground_belt_neighbour then return true end
      nexts[1] = cur.underground_belt_neighbour
    elseif cur.type == 'splitter' then nexts = cur.belt_neighbours.outputs
    else nexts[1] = cur.belt_neighbours.outputs[1] end
    for _, n in ipairs(nexts) do
      if n.type == 'entity-ghost' then return true end
      local inputs = {}
      for _, m in ipairs(n.belt_neighbours.inputs) do if m.type ~= 'entity-ghost' then inputs[#inputs + 1] = m end end
      -- a side-load onto another belt ends this branch
      if under or n.type == 'splitter' or n.direction == cur.direction or (n.type == 'transport-belt' and #inputs <= 1) then
        for _, m in ipairs(inputs) do if under or m.unit_number ~= cur.unit_number then return true end end
        if not queued[n.unit_number] then queued[n.unit_number] = true path[#path + 1] = n end
      end
    end
    k = k + 1
  end
  local area = box(path)
  local function has_tile(p) return p and on(mine, p) end
  for _, f in ipairs({{type = DROPS, area = area}, {type = 'entity-ghost', ghost_type = DROPS, area = area}}) do
    for _, m in ipairs(s.find_entities_filtered(f)) do
      if has_tile(m.drop_position) then return true end
      local kind = f.ghost_type and m.ghost_type or m.type
      if kind == 'inserter' and has_tile(m.pickup_position) then
        local d = m.drop_position
        local taken = false -- no machine or container to drop into: what the inserter is for cannot be told
        for _, t in ipairs(s.find_entities_filtered{position = {d.x, d.y}}) do
          local into = t.type == 'entity-ghost' and t.ghost_type or t.type
          if MACHINES[into] then
            if not served(t, into, has) then return true end
            taken = true
          elseif BOXES[into] then taken = true end
        end
        if not taken then return true end
      end
    end
  end
  for _, g in ipairs(s.find_entities_filtered{type = 'entity-ghost', ghost_type = kinds, area = area}) do
    local v, p = STEP[g.direction], g.position
    local half = g.ghost_type == 'splitter' and 0.5 or 0
    if v and not on(mine, p) then for _, o in ipairs({-half, half}) do
      local at = {x = p.x + o * v[2], y = p.y + o * v[1]}
      -- it loads the line, or it stands ahead of an end: the line goes on as planned
      if on(mine, {x = at.x + v[1], y = at.y + v[2]}) or on(ahead, at) then return true end
    end end
  end
  return false
end
local function halving(e)
  local v = e.type == 'transport-belt' and STEP[e.direction]
  if not v or not shown(e) then return nil end
  local behind, side, count = nil, nil, 0
  for _, n in ipairs(e.belt_neighbours.inputs) do if n.type ~= 'entity-ghost' then
    count = count + 1
    if n.direction == e.direction and math.floor(n.position.x) == math.floor(e.position.x) - v[1] and math.floor(n.position.y) == math.floor(e.position.y) - v[2] then behind = n
    elseif math.abs(n.direction - e.direction) % 8 == 4 then side = n end
  end end
  if count ~= 2 or not behind or not side or not shown(behind) then return nil end
  local lone = behind.type == 'transport-belt' or (behind.type == 'underground-belt' and behind.belt_to_ground_type == 'output' and not behind.underground_belt_neighbour)
  if not lone or #behind.belt_neighbours.inputs > 0 or held(behind) or dropped(behind) then return nil end
  local has = supplied(side)
  if not has or wanted(e, has) then return nil end
  return {name = behind.name, x = behind.position.x, y = behind.position.y, into = {x = e.position.x, y = e.position.y}}
end
local sides, seen, stubs, broke = {}, {}, {}, nil
for _, list in ipairs({all, up}) do for _, e in ipairs(list) do
  if not seen[e.unit_number] then
    seen[e.unit_number] = true
    sides[#sides + 1] = sideFeed(s, e)
    if #stubs < 2 then
      local ok, stub = pcall(halving, e) -- the hint must never cost the rest of the answer
      if ok then stubs[#stubs + 1] = stub else broke = tostring(stub) end
    end
  end
end end
return helpers.table_to_json{stubs = stubs, stub_error = broke, sides = sides, belts = #down + #up - 1, loaded_by = out(loads), also_loaded_downstream = out(later), feeds = out(feeds), ends = ends}`;

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []); // an empty Lua table comes as {}

/** A tile a call is about to change: dir is the way the new or turned belt will run, null when the belt is taken away. */
export type BeltChange = { x: number; y: number; dir: Dir | null; /** An underground entrance feeds no tile ahead of it, only its exit. */ entrance?: boolean; exit?: boolean;
  /** The same value on the two tiles of one splitter. */ split?: string };
/** feeds: machines whose inserters take from the belt; ends: its last tiles; items: what lies on it. */
export type Downstream = { feeds: Count[]; ends: Pos[]; items: string[] };
/** cut: a standing belt is turned or taken away, and this lies past it; other: what still reaches that part by another way.
 *  join: the new belt feeds a standing line; brings: what the new belt would carry there. */
export type Stakes = { cut?: Downstream & { at: Pos; other: string[] }; joins?: (Downstream & { at: Pos; brings: string[] })[] };

const STEPS: Record<Dir, [number, number]> = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] };
const OPPOSITE: Record<Dir, Dir> = { north: 'south', east: 'west', south: 'north', west: 'east' };
const UNDER_REACH = 11; // tiles from an entrance to its exit, turbo belt
/** Which planned tiles carry each other's items: a number per change, equal within one connected run of the plan. */
export function runsOf(changes: BeltChange[]): number[] {
  const up = changes.map((_, i) => i);
  const root = (i: number): number => (up[i] === i ? i : (up[i] = root(up[i]!)));
  const join = (i: number, j: number) => { up[root(i)] = root(j); };
  const key = (x: number, y: number) => `${Math.floor(x)},${Math.floor(y)}`;
  const at = new Map(changes.map((c, i) => [key(c.x, c.y), i]));
  const splitters = new Map<string, number>();
  changes.forEach((c, i) => {
    if (!c.dir) return;
    if (c.split) { const o = splitters.get(c.split); if (o === undefined) splitters.set(c.split, i); else join(i, o); }
    const [dx, dy] = STEPS[c.dir];
    for (let k = 1; k <= (c.entrance ? UNDER_REACH : 1); k++) {
      const j = at.get(key(c.x + dx * k, c.y + dy * k));
      const t = j === undefined ? undefined : changes[j]!;
      if (t?.dir && (c.entrance ? t.exit && t.dir === c.dir : t.dir !== OPPOSITE[c.dir])) { join(i, j!); break; }
    }
  });
  return changes.map((_, i) => root(i));
}

// One walk of at most WALK belts for the cut, and one for each join (16 at most). A tile whose ghost says the same belt is being put back and is left out.
const WALK = 400;
const STAKES = `local P = game.get_player(A.player)
` + CHARTED + `local s = P.surface
local kinds = {'transport-belt', 'underground-belt', 'splitter'}
local DIR = {north = 0, east = 4, south = 8, west = 12}
local STEP = {[0] = {0, -1}, [4] = {1, 0}, [8] = {0, 1}, [12] = {-1, 0}}
local function key(x, y) return math.floor(x) .. ',' .. math.floor(y) end
local function belt(x, y) local e = s.find_entities_filtered{type = kinds, position = {x, y}, limit = 1}[1] if e and shown(e) then return e end end
local planned = {}
for _, c in ipairs(A.changes) do planned[key(c.x, c.y)] = true end
-- how far this kind reaches (its own prototype says it)
local function within(e, k) local r = e.prototype and e.prototype.max_underground_distance return not r or k <= r end
-- R on one end of an underground pair turns both, and the ends swap: the other end is a changed tile too
for i = 1, #A.changes do
  local c = A.changes[i]
  local e = c.dir and belt(math.floor(c.x) + 0.5, math.floor(c.y) + 0.5)
  if e and e.type == 'underground-belt' then
    local entrance = e.belt_to_ground_type == 'input'
    local turned = math.abs(e.direction - DIR[c.dir]) == 8
    if turned then entrance = not entrance end
    if not c.entrance and not c.exit then c.entrance, c.exit = entrance, not entrance end
    local p = turned and e.underground_belt_neighbour
    if p and not planned[key(p.position.x, p.position.y)] then
      planned[key(p.position.x, p.position.y)] = true
      A.changes[#A.changes + 1] = {x = p.position.x, y = p.position.y, dir = c.dir, entrance = not entrance, exit = entrance, run = c.run}
    end
  end
end
-- an underground entrance puts nothing on the tile in front of it: what passes on comes out at its exit
local function ahead(e) return not (e.type == 'underground-belt' and e.belt_to_ground_type == 'input') end
-- whether items going way get onto a belt part facing own: never head-on, a splitter only from behind, an exit not from behind
local function takes(splitter, exit, own, way)
  if math.abs(own - way) == 8 then return false end
  if splitter then return own == way end
  return not (exit and own == way)
end
local function carried(e, into) for i = 1, e.get_max_transport_line_index() do for _, c in ipairs(e.get_transport_line(i).get_contents()) do into[c.name] = true end end end
local function names(set) local l = {} for n in pairs(set) do l[#l + 1] = n end table.sort(l) return l end
local budget = A.walk
local outran = false -- a walk left a piece unread for lack of budget
local function walk(from)
  local seen, l, k = {}, {}, 1
  for _, e in ipairs(from) do if not seen[e.unit_number] and budget > 0 then seen[e.unit_number] = true budget = budget - 1 l[#l + 1] = e end end
  while l[k] do
    local e, next = l[k], {}
    for _, n in ipairs(e.belt_neighbours.outputs) do next[#next + 1] = n end
    if e.type == 'underground-belt' and e.belt_to_ground_type == 'input' and e.underground_belt_neighbour then next[#next + 1] = e.underground_belt_neighbour end
    for _, n in ipairs(next) do if n.type ~= 'entity-ghost' and not seen[n.unit_number] and shown(n) then
      if budget > 0 then seen[n.unit_number] = true budget = budget - 1 l[#l + 1] = n else outran = true end
    end end
    k = k + 1
  end
  return l, seen
end
local function tiles(l) local t = {} local a
  for _, e in ipairs(l) do
    local b, p = e.bounding_box, e.position
    for x = math.floor(b.left_top.x + 0.1), math.ceil(b.right_bottom.x - 0.1) - 1 do for y = math.floor(b.left_top.y + 0.1), math.ceil(b.right_bottom.y - 0.1) - 1 do t[x .. ',' .. y] = true end end
    a = a or {p.x, p.y, p.x, p.y}
    a = {math.min(a[1], p.x), math.min(a[2], p.y), math.max(a[3], p.x), math.max(a[4], p.y)}
  end
  return t, a and {{a[1] - 4, a[2] - 4}, {a[3] + 4, a[4] + 4}}
end
local function down(l)
  local t, area = tiles(l)
  local feeds, done, items, ends = {}, {}, {}, {}
  if area then for _, i in ipairs(s.find_entities_filtered{type = 'inserter', area = area}) do
    local p = shown(i) and i.pickup_position
    local d = p and t[key(p.x, p.y)] and i.drop_target
    if d and shown(d) and d.unit_number and not done[d.unit_number] and not d.type:find('belt') then done[d.unit_number] = true feeds[d.name] = (feeds[d.name] or 0) + 1 end
  end end
  for _, e in ipairs(l) do
    carried(e, items)
    if #ends < 4 and #e.belt_neighbours.outputs == 0 and not (e.type == 'underground-belt' and e.belt_to_ground_type == 'input') then ends[#ends + 1] = e.position end
  end
  local f = {} for n, c in pairs(feeds) do f[#f + 1] = {name = n, count = c} end table.sort(f, function(a, b) return a.count > b.count end)
  return {feeds = f, ends = ends, items = names(items)}, t, area
end
local cutFrom, cutTiles, toJoin, brought = {}, {}, {}, {}
local ends = {} -- planned ends of underground pairs: the nearest one is the partner
for _, c in ipairs(A.changes) do if c.entrance or c.exit then ends[key(c.x, c.y)] = true end end
local intoLine = {} -- a splitter put into a line: the way out this warning recommends, so its own tiles join nothing
for _, c in ipairs(A.changes) do
  local e = c.split and c.dir and belt(math.floor(c.x) + 0.5, math.floor(c.y) + 0.5)
  if e and e.direction == DIR[c.dir] then intoLine[c.split] = true end
end
for _, c in ipairs(A.changes) do
  local x, y = math.floor(c.x) + 0.5, math.floor(c.y) + 0.5
  local e, d = belt(x, y), c.dir and DIR[c.dir]
  local ghost = s.find_entities_filtered{name = 'entity-ghost', position = {x, y}, limit = 1}[1]
  local back = d and ghost and ghost.direction == d and ghost.ghost_type:find('belt')
  if e and (not d or e.direction ~= d) then
    cutTiles[key(x, y)] = true
    if not d then cutFrom[#cutFrom + 1] = e
    else for _, n in ipairs(e.belt_neighbours.outputs) do if n.type ~= 'entity-ghost' and shown(n) then cutFrom[#cutFrom + 1] = n end end end
  end
  if d and not back and not (e and e.direction == d) and not (c.split and intoLine[c.split]) then
    local t = belt(x + STEP[d][1], y + STEP[d][2])
    if t and not c.entrance and not planned[key(t.position.x, t.position.y)] and takes(t.type == 'splitter', t.type == 'underground-belt' and t.belt_to_ground_type == 'output', t.direction, d) then toJoin[#toJoin + 1] = {t = t, at = {x = x + STEP[d][1], y = y + STEP[d][2]}, run = c.run} end
  end
  -- what the new belt would carry: what lies on it already, on a belt that runs into it, what a drill or inserter puts on it
  if d then
    local brings = brought[c.run] or {}
    brought[c.run] = brings
    if e then carried(e, brings) end
    for way, v in pairs(STEP) do
      local n = belt(x - v[1], y - v[2])
      if n and n.direction == way and ahead(n) and takes(c.split, c.exit, d, way) and not planned[key(x - v[1], y - v[2])] then carried(n, brings) end
    end
    -- a new exit pairs with the nearest standing entrance behind it, also one that had another exit
    if c.exit then for k = 1, ${UNDER_REACH} do
      local bx, by = x - STEP[d][1] * k, y - STEP[d][2] * k
      if ends[key(bx, by)] then break end
      local n = belt(bx, by)
      if n and n.type == 'underground-belt' and n.direction % 8 == d % 8 and not planned[key(bx, by)] then
        if n.direction == d and n.belt_to_ground_type == 'input' and within(n, k) then carried(n, brings) end
        break
      end
    end end
    for _, m in ipairs(s.find_entities_filtered{type = {'mining-drill', 'inserter'}, area = {{x - 4, y - 4}, {x + 4, y + 4}}}) do
      local p = shown(m) and m.drop_position
      if p and key(p.x, p.y) == key(x, y) then
        if m.type == 'mining-drill' then if m.mining_target then brings[m.mining_target.name] = true end
        else
          local from = m.pickup_target
          if from and shown(from) and from.type == 'furnace' then for _, it in ipairs(from.get_output_inventory().get_contents()) do brings[it.name] = true end
          elseif from and shown(from) and from.type == 'assembling-machine' and from.get_recipe() then for _, it in ipairs(from.get_recipe().products) do brings[it.name] = true end end
        end
      end
    end
  end
end
-- what an inserter or loader that is about to be taken up is the supply of
local BELTS = {['transport-belt'] = true, ['underground-belt'] = true, splitter = true}
local function recipeOf(e)
  if e.type ~= 'assembling-machine' and e.type ~= 'furnace' and e.type ~= 'rocket-silo' then return nil end
  local r = e.get_recipe()
  if not r and e.type == 'furnace' then local prev = e.previous_recipe r = prev and prototypes.recipe[type(prev.name) == 'string' and prev.name or prev.name.name] end
  return r
end
local function brings(i)
  local set, from = {}, nil
  if i.type == 'inserter' then from = i.pickup_target elseif i.loader_type == 'output' then from = i.loader_container else return set end
  if from and shown(from) then
    if from.type == 'container' or from.type == 'logistic-container' then for _, c in ipairs(from.get_inventory(defines.inventory.chest).get_contents()) do set[c.name] = true end
    elseif BELTS[from.type] then carried(from, set)
    else
      local r = recipeOf(from)
      if r then for _, p in ipairs(r.products) do if p.type == 'item' then set[p.name] = true end end end
      local o = from.get_output_inventory() if o then for _, c in ipairs(o.get_contents()) do set[c.name] = true end end
    end
  end
  if i.type ~= 'inserter' then return set end
  local h = i.held_stack
  if h and h.valid_for_read then set[h.name] = true end
  if not i.use_filters then return set end
  local listed, white = {}, i.inserter_filter_mode ~= 'blacklist'
  for k = 1, i.filter_slot_count do local f = i.get_filter(k) local n = f and f.name if n then listed[type(n) == 'string' and n or n.name] = true end end
  if white then return listed end
  for n in pairs(listed) do set[n] = nil end
  return set
end
local function needs(d, n)
  local b = d.prototype.burner_prototype
  if b then for _, c in pairs(prototypes.item[n].fuel_categories or {}) do if b.fuel_categories[c] then return true end end end
  local r = recipeOf(d)
  if r then for _, i in ipairs(r.ingredients) do if i.type == 'item' and i.name == n then return true end end end
  if d.type == 'lab' then return n:find('science%-pack$') ~= nil end
  return d.type:find('turret') ~= nil and prototypes.item[n].type == 'ammo'
end
local function supply(m)
  local items = brings(m)
  if not next(items) then return nil end
  local first
  if m.type == 'inserter' then local p = m.drop_position first = belt(math.floor(p.x) + 0.5, math.floor(p.y) + 0.5)
  else first = m.belt_neighbours.outputs[1] end
  local users, other, ends, into = {}, {}, {}, nil
  local function uses(d) for n in pairs(items) do if needs(d, n) then users[n] = users[n] or {} users[n][d.unit_number] = d.name end end end
  local function also(i) if i ~= m then for n in pairs(brings(i)) do other[n] = true end end end
  if first then
    local l, seen = walk({first})
    local past = down(l)
    ends = past.ends
    local all, k = {}, 1
    for _, e in ipairs(l) do all[#all + 1] = e end
    while all[k] do
      local e, back = all[k], {}
      for _, n in ipairs(e.belt_neighbours.inputs) do back[#back + 1] = n end
      if e.type == 'underground-belt' and e.belt_to_ground_type == 'output' and e.underground_belt_neighbour then back[#back + 1] = e.underground_belt_neighbour end
      for _, n in ipairs(back) do if n ~= m and n.type ~= 'entity-ghost' and not seen[n.unit_number] and shown(n) then
        if budget > 0 then
          seen[n.unit_number] = true budget = budget - 1 all[#all + 1] = n
          if BELTS[n.type] then carried(n, other) else also(n) end
        else outran = true end
      end end
      k = k + 1
    end
    local mine = tiles(l)
    local every, area = tiles(all)
    for _, i in ipairs(s.find_entities_filtered{type = 'inserter', area = area}) do
      if i ~= m and shown(i) then
        local p, q = i.pickup_position, i.drop_position
        local d = mine[key(p.x, p.y)] and i.drop_target
        if d and shown(d) and d.unit_number and not BELTS[d.type] then uses(d) end
        if every[key(q.x, q.y)] then also(i) end
      end
    end
    for _, d in ipairs(s.find_entities_filtered{type = 'mining-drill', area = area}) do
      local p = shown(d) and d.drop_position
      if p and every[key(p.x, p.y)] and d.mining_target then other[d.mining_target.name] = true end
    end
  else
    local d = m.type == 'inserter' and m.drop_target
    if not d or not shown(d) or not d.unit_number then return nil end
    uses(d)
    into = {name = d.name, x = d.position.x, y = d.position.y}
    local b = d.bounding_box
    for _, i in ipairs(s.find_entities_filtered{type = 'inserter', area = {{b.left_top.x - 3, b.left_top.y - 3}, {b.right_bottom.x + 3, b.right_bottom.y + 3}}}) do
      if shown(i) and i.drop_target == d then also(i) end
    end
  end
  -- a second supply may sit on what was not read: then nothing is called the only one
  if outran then return nil end
  local list = {}
  for n, who in pairs(users) do
    local count, feeds = {}, {}
    for _, name in pairs(who) do count[name] = (count[name] or 0) + 1 end
    for name, c in pairs(count) do feeds[#feeds + 1] = {name = name, count = c} end
    table.sort(feeds, function(a, b) return a.count > b.count end)
    list[#list + 1] = {item = n, other = other[n] == true, feeds = feeds}
  end
  table.sort(list, function(a, b) return a.item < b.item end)
  return {items = list, ends = ends, into = into}
end
local out = {asked = true}
if A.supply then
  -- found as pick_up_entity finds it: the nearest of that name whose box comes within 0.6 of the place
  local x, y, m, best = A.supply.x, A.supply.y, nil, 0.36
  for _, e in ipairs(s.find_entities_filtered{type = {'inserter', 'loader', 'loader-1x1'}, name = A.supply.name, area = {{x - 0.6, y - 0.6}, {x + 0.6, y + 0.6}}}) do
    local b = e.bounding_box
    local dx, dy = math.max(b.left_top.x - x, 0, x - b.right_bottom.x), math.max(b.left_top.y - y, 0, y - b.right_bottom.y)
    local d2 = dx * dx + dy * dy
    if shown(e) and d2 <= best then m, best = e, d2 end
  end
  if m then out.supply = supply(m) end
end
if #cutFrom > 0 then
  local l, seen = walk(cutFrom)
  local cut, t, area = down(l)
  if #cut.feeds > 0 then
    local other = {}
    for _, e in ipairs(l) do for _, n in ipairs(e.belt_neighbours.inputs) do
      if n.type ~= 'entity-ghost' and not seen[n.unit_number] and shown(n) and not cutTiles[key(n.position.x, n.position.y)] then carried(n, other) end
    end end
    for _, m in ipairs(s.find_entities_filtered{type = 'mining-drill', area = area}) do
      local p = shown(m) and m.drop_position
      if p and t[key(p.x, p.y)] and not cutTiles[key(p.x, p.y)] and m.mining_target then other[m.mining_target.name] = true end
    end
    local first
    for _, c in ipairs(A.changes) do if cutTiles[key(c.x, c.y)] then first = {x = c.x, y = c.y} break end end
    cut.other, cut.at = names(other), first
    out.cut = cut
  end
end
local joins, seenJoin, walks = {}, {}, 0
for _, j in ipairs(toJoin) do
  local k, brings = j.t.unit_number .. ':' .. j.run, brought[j.run]
  if not seenJoin[k] and brings and next(brings) and walks < 16 then
    seenJoin[k] = true
    walks, budget = walks + 1, A.walk
    local join = down((walk({j.t})))
    join.at, join.brings = j.at, names(brings)
    if #join.feeds > 0 and #join.items > 0 then joins[#joins + 1] = join end
  end
end
if #joins > 0 then out.joins = joins end
return helpers.table_to_json(out)`;

/** Who lives on the belts a call is about to change. Read-only: what a player sees by following the belt on the map. */
export async function beltStakes(b: Bridge, player: string, changes: BeltChange[]): Promise<Stakes> {
  if (!changes.length) return {};
  const runs = runsOf(changes);
  const r = await query(b, STAKES, { player, changes: changes.map((c, i) => ({ ...c, run: runs[i] })), walk: WALK });
  if (r?.asked !== true) throw new Error('the belt read gave nothing');
  const side = (d: any) => ({ ...d, feeds: list<Count>(d.feeds), ends: list<Pos>(d.ends), items: list<string>(d.items) });
  return {
    ...(r.cut ? { cut: { ...side(r.cut), other: list<string>(r.cut.other) } } : {}),
    ...(r.joins ? { joins: list<any>(r.joins).map((j) => ({ ...side(j), brings: list<string>(j.brings) })) } : {}),
  };
}

/** The warning in words, or undefined when nobody is left without: another supply of the same stuff still reaches them, or the join brings nothing new. */
export function stakesText(s: Stakes): string | undefined {
  const at = (p: Pos) => `${p.x}, ${p.y}`;
  const who = (d: Downstream) => `it feeds ${d.feeds.slice(0, 5).map((f) => `${f.count} ${f.name}`).join(', ')}${d.ends.length ? `, end at ${d.ends.map(at).join(' and ')}` : ''}`;
  const out: string[] = [];
  const c = s.cut;
  if (c?.feeds.length && !(c.items.length ? c.items.some((n) => c.other.includes(n)) : c.other.length)) {
    out.push(`machines live on the belt at ${at(c.at)} past this tile: ${who(c)}, ${c.items.length ? `carries ${c.items.join(', ')}` : 'nothing lies on it now'}. They would get nothing from it any more. The way out: keep it running and put a splitter on that tile, then take your branch off one output`);
  }
  for (const j of s.joins ?? []) {
    const news = j.brings.filter((n) => !j.items.includes(n));
    if (j.feeds.length && news.length && out.length < 3) out.push(`this puts ${news.join(', ')} onto the belt at ${at(j.at)}, which carries ${j.items.join(', ')}: ${who(j)}. The way out: give ${news.join(', ')} a belt of its own`);
  }
  return out.length ? out.join('. Also ') : undefined;
}
/** What an inserter or loader brings that machines need: per item who takes it past there, and whether it comes there another way.
 *  into: it drops straight into that machine, not onto a belt. */
export type Supply = { items: { item: string; other: boolean; feeds: Count[] }[]; ends: Pos[]; into?: Pos & { name: string } };

/** Read-only: what taking up the inserter at this place would leave without. */
export async function supplyStakes(b: Bridge, player: string, at: Pos, name?: string): Promise<Supply | undefined> {
  const r = await query(b, STAKES, { player, changes: [], walk: WALK, supply: { x: at.x, y: at.y, name } });
  if (r?.asked !== true) throw new Error('the belt read gave nothing');
  if (!r.supply) return undefined;
  return { ...r.supply, ends: list<Pos>(r.supply.ends), items: list<any>(r.supply.items).map((i) => ({ ...i, feeds: list<Count>(i.feeds) })) };
}

/** The warning in words, or undefined when everything it brings to a machine also comes another way. */
export function supplyText(name: string, s: Supply): string | undefined {
  const only = s.items.filter((i) => !i.other && i.feeds.length);
  if (!only.length) return undefined;
  const items = only.map((i) => i.item).join(', ');
  if (s.into) return `this ${name} is the only supply of ${items} into the ${s.into.name} at ${s.into.x}, ${s.into.y}: that machine would stand. The way out: leave it, or put the other supply in place first`;
  const feeds = only.map((i) => `${i.item} for ${i.feeds.slice(0, 5).map((f) => `${f.count} ${f.name}`).join(', ')}`).join('; ');
  return `this ${name} is the only supply of ${feeds} further down the belt${s.ends.length ? ` (end at ${s.ends.map((p) => `${p.x}, ${p.y}`).join(' and ')})` : ''}: they would stand. The way out: leave it, or put another supply of ${items} on the line first`;
}

/** The belt line through a tile, or undefined when no belt is there. */
export async function beltLine(b: Bridge, player: string, at: Pos): Promise<BeltLine | undefined> {
  const r = await query(b, LINE, { player, x: at.x, y: at.y });
  const shut = shutSaid(r.sides);
  const stubs = list<Stub>(r.stubs);
  return r.belts === undefined ? undefined : { ...(shut.length ? { shut } : {}), ...(stubs.length ? { stubs } : {}), ...(r.stub_error ? { stub_error: String(r.stub_error) } : {}), belts: r.belts, loaded_by: list<Count>(r.loaded_by), also_loaded_downstream: list<Count>(r.also_loaded_downstream), feeds: list<Count>(r.feeds), ends: list<Pos>(r.ends) };
}
/** In words, for a tool result. */
export function lineText(l: BeltLine): string {
  const say = (c: Count[]) => (c.length ? c.slice(0, 5).map((x) => `${x.count} ${x.name}`).join(', ') : 'nothing');
  return `a line of ${l.belts} belts, loaded by ${say(l.loaded_by)}${l.also_loaded_downstream.length ? `; further along, past this tile, ${say(l.also_loaded_downstream)} also load it` : ''}; it feeds ${say(l.feeds)}${l.ends.length ? `; ends at ${l.ends.map((p) => `${p.x}, ${p.y}`).join(' and ')}` : ''}${l.shut ? `. ${l.shut.join('. ')}` : ''}${(l.stubs ?? []).map(stubText).join('')}${l.stub_error ? `. belt hint broke: ${l.stub_error.split('\n')[0]!.replace(/^.*?:\d+: /, '').slice(0, 80)}` : ''}`;
}
const stubText = (s: Stub) => `. The ${s.name} piece at ${s.x}, ${s.y} is empty and feeds the tile ${s.into.x}, ${s.into.y} from behind: the line from the side fills one lane only; if the other lane is not wanted for something else, take the piece up`;
