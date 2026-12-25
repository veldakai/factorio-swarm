// Where a line is cut that something works behind: a lost or missing piece of pipe, belt or pole with the same line on both sides of it, and
// the machines behind it that are short of what it carried. Read only, own force, charted land, inside the rectangle the open map shows
// (agent/src/line-cuts.ts pans there first). It looks only from the places it is given: things lost, and machines seen standing still.
import type { Bridge } from './bridge.ts';
import { CHARTED, query, type Box, type Pos } from './senses.ts';

/** Pipes and belts followed in one read, all lines together: what keeps it under 10 ms (docs/team.md, Cut lines). */
export const MAX_STEPS = 1000;
/** Lost pieces and standing machines one read starts from. */
export const MAX_SPOTS = 40, MAX_STARTS = 6;

/** A piece that is not there. direction, underground: as its ghost shows it, or as the standing ends beside it ask for. */
export type Piece = Pos & { name: string; kind: string; direction?: number; underground?: 'input' | 'output'; ghost?: boolean };
export type Still = Pos & { name: string };
export type LineCut = {
  line: 'pipe' | 'belt' | 'pole'; pieces: Piece[];
  /** What the line carries, as far as it is seen. */ what?: string;
  /** Machines behind it that are short of it (of a pole: without power). */ still: Still[];
  /** Machines before it that cannot get rid of what they make. */ full?: Still[];
  /** What the machines in still make: who needs that will be short next. */ makes?: string[];
  /** Boilers, steam engines or refineries hang on it, or it split the power net. */ first?: boolean;
};
/** short: the lines are longer than one read follows, there may be more. */
export type CutRead = { tick: number; surface: string; cuts: LineCut[]; /** The spots asked about where such a thing stands again. */ standing: Pos[]; steps: number; short: boolean };

/** The status words of a machine that waits for something a line brings. */
export const SHORT_OF = ['fluid_ingredient_shortage', 'no_input_fluid', 'low_input_fluid', 'missing_required_fluid', 'item_ingredient_shortage', 'no_ingredients', 'no_fuel', 'missing_science_packs', 'no_ammo'];

export const LINE_CUTS = `local P = game.get_player(A.player)
${CHARTED}local s, f, bx, left = P.surface, P.force, A.box, A.steps
local es = defines.entity_status
local SHORT = {}
for _, n in ipairs(A.short) do SHORT[es[n]] = true end
local STEP = {[0] = {0, -1}, [4] = {1, 0}, [8] = {0, 1}, [12] = {-1, 0}}
local FAM = {pipe = 'pipe', ['pipe-to-ground'] = 'pipe', pump = 'pipe', ['storage-tank'] = 'pipe', ['transport-belt'] = 'belt', ['underground-belt'] = 'belt', splitter = 'belt', ['electric-pole'] = 'pole'}
local OF = {pipe = {'pipe', 'pipe-to-ground', 'pump', 'storage-tank'}, belt = {'transport-belt', 'underground-belt', 'splitter'}}
local LOOSE = {['entity-ghost'] = true, ['tile-ghost'] = true, character = true, car = true, ['spider-vehicle'] = true, ['combat-robot'] = true, ['construction-robot'] = true, ['logistic-robot'] = true, ['item-entity'] = true, ['item-request-proxy'] = true}
local function key(x, y) return math.floor(x) * 2097152 + math.floor(y) end
local function seen(x, y) return x >= bx.left_top.x and x <= bx.right_bottom.x and y >= bx.left_top.y and y <= bx.right_bottom.y and charted(x, y) end
local function visible(p) return f.is_chunk_visible(s, chunk(p.x, p.y)) end
local function at(x, y)
  local e, g
  for _, n in ipairs(s.find_entities_filtered{position = {x, y}, force = f}) do
    if n.type == 'entity-ghost' then g = g or n elseif not LOOSE[n.type] then e = e or n end
  end
  return e, g
end
local function back(d) return (d + 8) % 16 end
local function reachOf(name) -- tiles between the two ends of an underground pair, the far end included
  local p = prototypes.entity[name]
  if p.type == 'underground-belt' then return p.max_underground_distance end
  for _, b in ipairs(p.fluidbox_prototypes) do for _, c in ipairs(b.pipe_connections) do if c.connection_type == 'underground' then return c.max_underground_distance end end end
  return 10
end

-- The lost pieces: lost[i], and which piece a tile belongs to.
local lost, lostAt = {}, {}
local function add(q)
  if #lost >= 120 or not seen(q.x, q.y) or lostAt[key(q.x, q.y)] then return end
  local e, g = at(q.x, q.y)
  if g and FAM[g.ghost_type] then
    q = {name = g.ghost_name, kind = g.ghost_type, x = g.position.x, y = g.position.y, direction = g.direction, ghost = true}
    if q.kind == 'underground-belt' then q.underground = g.belt_to_ground_type end
  end
  local fam = FAM[q.kind]
  if e or not fam then return end
  q.fam, q.tiles = fam, {}
  local proto = prototypes.entity[q.name]
  local w, h = proto.tile_width, proto.tile_height
  if q.direction == 4 or q.direction == 12 then w, h = h, w end
  for i = 0, w - 1 do for j = 0, h - 1 do
    local t = {q.x - w / 2 + 0.5 + i, q.y - h / 2 + 0.5 + j}
    q.tiles[#q.tiles + 1] = t
    lostAt[key(t[1], t[2])] = q
  end end
  q.w, q.h = w, h
  lost[#lost + 1] = q
end

-- ----- pipes -----
local function links(e, i) local ok, c = pcall(function() return e.get_fluid_box_pipe_connections(i) end) return ok and c or {} end
local function boxes(e) local ok, n = pcall(function() return e.fluids_count end) return ok and n or 0 end
local function fluidIn(e, i)
  local ok, r = pcall(function() return e.get_fluid_segment_fluid(i) end)
  if ok and r then return r.name end
  ok, r = pcall(function() return e.get_fluid(i) end)
  return ok and r and r.name or nil
end
local function wayOf(p, t) -- the direction from a tile to one in line with it
  if math.abs(t.x - p.x) > math.abs(t.y - p.y) then return t.x > p.x and 4 or 12 end
  return t.y > p.y and 8 or 0
end
local runOf = {}
-- All that hangs together with one fluid box: the machines at it and the open ends of its pipes.
local function run(e, i)
  local id = e.unit_number .. ':' .. i
  if runOf[id] then return runOf[id] end
  local r, list, k = {at = {}, ends = {}}, {{e, i}}, 1
  runOf[id] = r
  while list[k] and left > 0 do
    local n, b = list[k][1], list[k][2]
    left, k = left - 1, k + 1
    -- a pipe in the middle of a line needs no closer look: asking for its connections takes seven times as long as for its neighbours
    local tube, open, to = n.type == 'pipe' or n.type == 'pipe-to-ground', {}, 0
    local by = tube and n.get_fluid_box_neighbours(b) or {}
    for _, o in ipairs(by) do if not o.entity then by = {} break end end -- the ghost of a neighbour is listed without an entity
    for _, o in ipairs(#by > 1 and by or {}) do
      local e = o.entity
      local t = e.unit_number .. ':' .. o.index
      if not runOf[t] and seen(e.position.x, e.position.y) then runOf[t] = r list[#list + 1] = {e, o.index} end
    end
    local con = #by > 1 and {} or links(n, b)
    for _, c in ipairs(con) do
      if c.target then
        to = to + 1
        local t = c.target.unit_number .. ':' .. c.target_fluidbox_index
        if not runOf[t] and seen(c.target.position.x, c.target.position.y) then runOf[t] = r list[#list + 1] = {c.target, c.target_fluidbox_index} end
      else open[#open + 1] = c end
    end
    if tube then
      if not r.fluid then r.fluid = fluidIn(n, b) end
      for _, c in ipairs(open) do
        local d, straight = wayOf(c.position, c.target_position), n.type ~= 'pipe'
        if to == 1 and not straight then for _, o in ipairs(con) do if o.target and wayOf(o.position, o.target_position) == back(d) then straight = true end end end
        if straight then r.ends[#r.ends + 1] = {x = c.position.x, y = c.position.y, d = d, under = c.connection_type == 'underground', name = n.name} end
      end
    elseif not FAM[n.type] then r.at[#r.at + 1] = {n, b} end
  end
  return r
end
-- An open end of a pipe line of another run that looks at this tile.
local function facing(x, y, from, r)
  local d = STEP[from]
  local e = s.find_entities_filtered{position = {x + d[1], y + d[2]}, type = {'pipe', 'pipe-to-ground'}, force = f, limit = 1}[1]
  if not e then return nil end
  for _, o in ipairs(run(e, 1).ends) do
    if not o.under and key(o.x + STEP[o.d][1], o.y + STEP[o.d][2]) == key(x, y) and run(e, 1) ~= r then return e end
  end
end
local function unpaired(e) for _, c in ipairs(links(e, 1)) do if c.connection_type == 'underground' and not c.target then return true end end return false end
-- What is missing at an open end: a ghost there, or the one piece that joins it to an end facing it.
local function probe(o, r)
  local d = STEP[o.d]
  local x, y = o.x + d[1], o.y + d[2]
  if not o.under then
    local e, g = at(x, y)
    if g then add{x = x, y = y, name = g.ghost_name, kind = g.ghost_type} return end
    if e then return end
    if facing(x, y, o.d, r) then add{name = 'pipe', kind = 'pipe', x = x, y = y} return end
    local n = 'pipe-to-ground'
    for k = 1, reachOf(n) do
      local u = s.find_entities_filtered{position = {x + k * d[1], y + k * d[2]}, type = 'pipe-to-ground', force = f, limit = 1}[1]
      if u then
        if u.direction == o.d and unpaired(u) and run(u, 1) ~= r then add{name = u.name, kind = n, x = x, y = y, direction = back(o.d)} end
        return
      end
    end
  else
    for k = 1, reachOf(o.name) do
      local tx, ty = o.x + k * d[1], o.y + k * d[2]
      local e, g = at(tx, ty)
      if g and g.ghost_type == 'pipe-to-ground' then add{x = tx, y = ty, name = g.ghost_name, kind = g.ghost_type} return end
      if e and e.type == 'pipe-to-ground' then return end
      if not e and facing(tx, ty, o.d, r) then add{name = o.name, kind = 'pipe-to-ground', x = tx, y = ty, direction = o.d} return end
    end
  end
end

-- ----- belts -----
local function belt(x, y) return s.find_entities_filtered{position = {x, y}, type = OF.belt, force = f, limit = 1}[1] end
local function follow(first, side, stop) -- the belts up or down from these; stop: what an end of the way is told
  local on, list, k = {}, {}, 1
  for _, e in ipairs(first) do if not on[e.unit_number] then on[e.unit_number] = e list[#list + 1] = e end end
  while list[k] and left > 0 do
    local e, n = list[k], 0
    left, k = left - 1, k + 1
    local next = e.belt_neighbours[side]
    if e.type == 'underground-belt' and e.belt_to_ground_type == (side == 'inputs' and 'output' or 'input') then next = {e.underground_belt_neighbour} end
    for _, o in ipairs(next) do if o.type ~= 'entity-ghost' then
      n = n + 1
      if not on[o.unit_number] and seen(o.position.x, o.position.y) then on[o.unit_number] = o list[#list + 1] = o end
    end end
    if n == 0 and stop then stop(e) end
  end
  return on, list
end
local function ends(e, d) return e and e.direction == d and not (e.type == 'underground-belt' and e.belt_to_ground_type == 'input') and #e.belt_neighbours.outputs == 0 end
local function partner(x, y, d, want, name) -- an underground end in this way whose other end is gone
  for k = 1, reachOf(name or 'underground-belt') do
    local u = belt(x + k * STEP[d][1], y + k * STEP[d][2])
    if u and u.type == 'underground-belt' and (not name or u.name == name) then
      return u.belt_to_ground_type == want and u.direction == (want == 'output' and d or back(d)) and not u.underground_belt_neighbour and u or nil
    end
  end
end
-- The start of a belt that something waits at: is the piece before it gone?
local function before(b)
  local d, p = b.direction, b.position
  local v = STEP[d]
  if b.type == 'underground-belt' and b.belt_to_ground_type == 'output' then
    for k = 1, reachOf(b.name) do
      local x, y = p.x - k * v[1], p.y - k * v[2]
      local e, g = at(x, y)
      if g and g.ghost_type == 'underground-belt' then add{x = x, y = y, name = g.ghost_name, kind = g.ghost_type} return end
      if e and e.type == 'underground-belt' and e.name == b.name then return end
      if not e and ends(belt(x - v[1], y - v[2]), d) then add{name = b.name, kind = 'underground-belt', x = x, y = y, direction = d, underground = 'input'} return end
    end
    return
  end
  for _, w in ipairs{back(d), (d + 4) % 16, (d + 12) % 16} do
    local x, y = p.x + STEP[w][1], p.y + STEP[w][2]
    local g = s.find_entities_filtered{position = {x, y}, type = 'entity-ghost', ghost_type = OF.belt, force = f, limit = 1}[1]
    if g and g.direction == back(w) then add{x = x, y = y, name = g.ghost_name, kind = g.ghost_type} return end
  end
  local x, y = p.x - v[1], p.y - v[2]
  if at(x, y) or b.type == 'splitter' then return end
  local o = belt(x - v[1], y - v[2])
  if ends(o, d) then
    local n = b.type == 'transport-belt' and b or o
    if n.type == 'transport-belt' then add{name = n.name, kind = 'transport-belt', x = x, y = y, direction = d} end
    return
  end
  local u = partner(x, y, back(d), 'input')
  if u then add{name = u.name, kind = 'underground-belt', x = x, y = y, direction = d, underground = 'output'} end
end

-- ----- from the machines that stand still, then from the lost pieces -----
local standing = {}
for _, q in ipairs(A.spots) do
  local e = seen(q.x, q.y) and at(q.x, q.y)
  if e and FAM[e.type] == FAM[q.kind] then standing[#standing + 1] = {x = q.x, y = q.y} end
  add{name = q.name, kind = q.kind, x = q.x, y = q.y, direction = q.direction, underground = q.underground}
end
for _, q in ipairs(A.starts) do
  local m = at(q.x, q.y)
  if m and seen(q.x, q.y) and visible(m.position) then
    local full = m.status == es.full_output
    if SHORT[m.status] or full then
      for i = 1, boxes(m) do for _, c in ipairs(links(m, i)) do
        if (c.flow_direction == 'output') == full or c.flow_direction == 'input-output' then
          if c.target then
            local r = run(c.target, c.target_fluidbox_index)
            if not r.probed then r.probed = true for _, o in ipairs(r.ends) do probe(o, r) end end
          else -- the pipe at the machine itself
            local g = s.find_entities_filtered{position = c.target_position, type = 'entity-ghost', ghost_type = OF.pipe, force = f, limit = 1}[1]
            if g then add{x = g.position.x, y = g.position.y, name = g.ghost_name, kind = g.ghost_type} end
          end
        end
      end end
      if not full then
        local b, from = m.bounding_box, {}
        for _, n in ipairs(s.find_entities_filtered{area = {{b.left_top.x - 3, b.left_top.y - 3}, {b.right_bottom.x + 3, b.right_bottom.y + 3}}, type = 'inserter', force = f}) do
          local t = n.pickup_target
          if n.drop_target == m and t and FAM[t.type] == 'belt' then from[#from + 1] = t end
        end
        if #from > 0 then follow(from, 'inputs', before) end
      end
    end
  end
end
-- A hole is more than the piece that was named: the ghosts that go on from it.
local i = 1
while lost[i] do
  local q = lost[i]
  local r = q.fam == 'pole' and 9 or 1
  for _, g in ipairs(s.find_entities_filtered{area = {{q.x - q.w / 2 - r + 0.1, q.y - q.h / 2 - r + 0.1}, {q.x + q.w / 2 + r - 0.1, q.y + q.h / 2 + r - 0.1}}, type = 'entity-ghost', force = f}) do
    if FAM[g.ghost_type] == q.fam then add{x = g.position.x, y = g.position.y, name = g.ghost_name, kind = g.ghost_type} end
  end
  local d = (q.kind == 'pipe-to-ground' and q.direction and back(q.direction)) or (q.kind == 'underground-belt' and q.direction and (q.underground == 'input' and q.direction or back(q.direction)))
  if d and STEP[d] then for k = 1, reachOf(q.name) do
    local g = s.find_entities_filtered{position = {q.x + k * STEP[d][1], q.y + k * STEP[d][2]}, type = 'entity-ghost', ghost_type = q.kind, force = f, limit = 1}[1]
    if g then add{x = g.position.x, y = g.position.y, name = g.ghost_name, kind = g.ghost_type} break end
  end end
  i = i + 1
end

local function wire(name) return prototypes.entity[name].get_max_wire_distance() end
local function joined(a, b)
  if a.fam ~= b.fam then return false end
  if a.fam == 'pole' then return (a.x - b.x) ^ 2 + (a.y - b.y) ^ 2 <= math.min(wire(a.name), wire(b.name)) ^ 2 end
  if math.abs(a.x - b.x) + 0.1 < (a.w + b.w) / 2 and math.abs(a.y - b.y) - 0.1 <= (a.h + b.h) / 2 or math.abs(a.y - b.y) + 0.1 < (a.h + b.h) / 2 and math.abs(a.x - b.x) - 0.1 <= (a.w + b.w) / 2 then return true end
  return a.kind == b.kind and (a.kind == 'pipe-to-ground' or a.kind == 'underground-belt') and (a.x == b.x or a.y == b.y) and math.abs(a.x - b.x) + math.abs(a.y - b.y) <= reachOf(a.name)
end

local function still(m, into, on)
  if on[m.unit_number or 0] or not visible(m.position) then return end
  on[m.unit_number or 0] = true
  into[#into + 1] = {name = m.name, x = m.position.x, y = m.position.y}
  if m.type == 'boiler' or m.type == 'generator' or m.type == 'reactor' or m.name:find('refinery') then into.first = true end
  local ok, r = pcall(function() return m.get_recipe() end)
  if ok and r then for _, x in ipairs(r.products) do into.makes[x.name] = true end end
end
local function need(m, name) -- how much of it one craft takes
  local ok, r = pcall(function() return m.get_recipe() end)
  if ok and r then for _, x in ipairs(r.ingredients) do if x.name == name then return x.amount end end return 0 end
  return 1
end

local function pipeCut(g, o)
  local runs, n = {}, 0
  local function side(e, b) local r = run(e, b) if not runs[r] then runs[r] = true n = n + 1 end end
  for _, q in ipairs(g) do
    for _, e in ipairs(s.find_entities_filtered{area = {{q.x - q.w / 2 - 0.9, q.y - q.h / 2 - 0.9}, {q.x + q.w / 2 + 0.9, q.y + q.h / 2 + 0.9}}, force = f}) do
      if not LOOSE[e.type] then for b = 1, boxes(e) do for _, c in ipairs(links(e, b)) do
        if not c.target and c.connection_type == 'normal' and lostAt[key(c.target_position.x, c.target_position.y)] == q then
          local d = wayOf(c.target_position, c.position)
          if q.kind ~= 'pipe-to-ground' or not q.direction or q.direction == d then
            side(e, b)
            if q.kind == 'pipe-to-ground' then q.direction = d end
          end
        end
      end end end
    end
    if q.kind == 'pipe-to-ground' then for d, v in pairs(STEP) do if not q.direction or q.direction == back(d) then
      for k = 1, reachOf(q.name) do
        local l = lostAt[key(q.x + k * v[1], q.y + k * v[2])]
        if l and l.kind == 'pipe-to-ground' then break end
        local u = s.find_entities_filtered{position = {q.x + k * v[1], q.y + k * v[2]}, type = 'pipe-to-ground', force = f, limit = 1}[1]
        if u and (u.direction == d or u.direction == back(d)) then
          if u.direction == d and unpaired(u) then side(u, 1) q.direction = back(d) end
          break
        end
      end
    end end end
  end
  if n < 2 then return false end
  local on, full, fon = {}, {makes = {}}, {}
  for r in pairs(runs) do
    if r.fluid then if o.what and o.what ~= r.fluid then return false end o.what = r.fluid end -- two fluids are two lines
  end
  for r in pairs(runs) do for _, a in ipairs(r.at) do
    local m, b = a[1], a[2]
    local out = true -- a machine full of what it makes stands still for this line only where it gives into it
    for _, c in ipairs(links(m, b)) do if c.flow_direction == 'input' then out = false end end
    if not out and (m.type == 'boiler' or m.type == 'generator' or m.type == 'reactor' or m.name:find('refinery')) then o.still.first = true end -- also before it has run dry
    if m.status == es.full_output then if out then still(m, full, fon) end
    elseif SHORT[m.status] then
      local ok, w = pcall(function() return m.get_fluid_filter(b) end)
      w = ok and w and w.name or o.what
      if w and (not o.what or o.what == w) and m.get_fluid_count(w) < math.max(1, need(m, w)) then o.what = w still(m, o.still, on) end
    end
  end end
  if #full > 0 then full.makes = nil o.full = full end
  return true
end

local function beltCut(g, o)
  local ups, downs = {}, {}
  for _, q in ipairs(g) do
    for _, t in ipairs(q.tiles) do for d, v in pairs(STEP) do
      local e = not lostAt[key(t[1] + v[1], t[2] + v[2])] and belt(t[1] + v[1], t[2] + v[2])
      if e then
        local under = e.type == 'underground-belt' and e.belt_to_ground_type
        if e.direction == back(d) then if under ~= 'input' and q.underground ~= 'output' then ups[#ups + 1] = e end
        elseif under ~= 'output' and q.underground ~= 'input' and (q.direction == d or not q.direction and e.direction == d) then downs[#downs + 1] = e end
      end
    end end
    if q.kind == 'underground-belt' and q.direction then
      if q.underground == 'input' then downs[#downs + 1] = partner(q.x, q.y, q.direction, 'output', q.name)
      elseif q.underground == 'output' then ups[#ups + 1] = partner(q.x, q.y, back(q.direction), 'input', q.name) end
    end
  end
  if #ups == 0 or #downs == 0 then return false end
  local items = {}
  for _, u in ipairs(ups) do if visible(u.position) then for i = 1, u.get_max_transport_line_index() do for _, c in ipairs(u.get_transport_line(i).get_contents()) do items[c.name] = true o.what = o.what or c.name end end end end
  local on, list = follow(downs, 'outputs')
  local x1, y1, x2, y2 = math.huge, math.huge, -math.huge, -math.huge
  for _, e in ipairs(list) do local p = e.position x1, y1, x2, y2 = math.min(x1, p.x), math.min(y1, p.y), math.max(x2, p.x), math.max(y2, p.y) end
  local had = {}
  for _, n in ipairs(s.find_entities_filtered{area = {{x1 - 3, y1 - 3}, {x2 + 3, y2 + 3}}, type = 'inserter', force = f, limit = 600}) do
    local t = n.pickup_target
    local m = t and FAM[t.type] == 'belt' and on[t.unit_number] and n.drop_target
    if m and SHORT[m.status] then
      local lacks = next(items) == nil
      for name in pairs(items) do if m.get_item_count(name) < math.max(1, need(m, name)) then lacks = true if m.status ~= es.no_fuel then o.what = name end end end
      if lacks then still(m, o.still, had) end
    end
  end
  return true
end

local function poleCut(g, o)
  local nets, n, mid = {}, 0, g[1]
  for _, q in ipairs(g) do
    local w = wire(q.name)
    for _, e in ipairs(s.find_entities_filtered{position = {q.x, q.y}, radius = w, type = 'electric-pole', force = f}) do
      local p = e.position
      if (p.x - q.x) ^ 2 + (p.y - q.y) ^ 2 <= math.min(w, wire(e.name)) ^ 2 and not nets[e.electric_network_id] then nets[e.electric_network_id] = {} n = n + 1 end
    end
  end
  if n < 2 then return false end
  local all = s.find_entities_filtered{position = {mid.x, mid.y}, radius = 100, type = 'electric-pole', force = f}
  table.sort(all, function(a, b) return (a.position.x - mid.x) ^ 2 + (a.position.y - mid.y) ^ 2 < (b.position.x - mid.x) ^ 2 + (b.position.y - mid.y) ^ 2 end)
  local on = {}
  for _, e in ipairs(all) do
    local net, p = nets[e.electric_network_id], e.position
    if net and #net < 20 and left > 0 and visible(p) then
      net[#net + 1], left = true, left - 4
      local r = e.prototype.get_supply_area_distance(e.quality)
      if r > 0 then for _, m in ipairs(s.find_entities_filtered{area = {{p.x - r, p.y - r}, {p.x + r, p.y + r}}, force = f}) do
        if not LOOSE[m.type] and m.status == es.no_power and m.electric_network_id == e.electric_network_id then still(m, o.still, on) end
      end end
    end
  end
  o.still.first = true
  return #o.still > 0
end

local cuts, done = {}, {}
for _, q in ipairs(lost) do if not done[q] then
  local g, k = {q}, 1
  done[q] = true
  while g[k] do for _, o in ipairs(lost) do if not done[o] and joined(g[k], o) then done[o] = true g[#g + 1] = o end end k = k + 1 end
  local o = {line = q.fam, still = {makes = {}}}
  if (q.fam == 'pipe' and pipeCut or q.fam == 'belt' and beltCut or poleCut)(g, o) then
    local st = o.still
    o.first, o.makes = st.first, {}
    for n in pairs(st.makes) do o.makes[#o.makes + 1] = n end
    table.sort(o.makes)
    st.first, st.makes = nil, nil
    if o.full then o.full.first = nil end
    o.pieces = {}
    for n, x in ipairs(g) do o.pieces[n] = {name = x.name, kind = x.kind, x = x.x, y = x.y, direction = x.direction, underground = x.underground, ghost = x.ghost} end
    cuts[#cuts + 1] = o
  end
end end
return helpers.table_to_json{tick = game.tick, surface = s.name, cuts = cuts, standing = standing, steps = A.steps - left, short = left <= 0}`;

/** box: the rectangle the open map shows. spots: pieces of a line that are lost or shown as ghosts. starts: machines seen standing still. */
export async function readCuts(b: Bridge, player: string, o: { box: Box; spots: (Pos & { name: string; kind: string; direction?: number; underground?: string })[]; starts: Pos[]; steps?: number }): Promise<CutRead> {
  const r = await query(b, LINE_CUTS, { player, box: o.box, short: SHORT_OF, steps: o.steps ?? MAX_STEPS, starts: o.starts.slice(0, MAX_STARTS).map(({ x, y }) => ({ x, y })),
    spots: o.spots.slice(0, MAX_SPOTS).map(({ name, kind, x, y, direction, underground }) => ({ name, kind, x, y, ...(direction === undefined ? {} : { direction }), ...(underground ? { underground } : {}) })) });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : []); // an empty Lua table arrives as {}
  return { tick: r.tick, surface: r.surface, steps: r.steps, short: r.short === true, standing: list<Pos>(r.standing), cuts: list<LineCut>(r.cuts).map(({ full, makes, still, pieces, ...c }) => ({ ...c, pieces: list<Piece>(pieces), still: list<Still>(still),
    ...(list(full).length ? { full: full! } : {}), ...(list(makes).length ? { makes: makes! } : {}) })) };
}
