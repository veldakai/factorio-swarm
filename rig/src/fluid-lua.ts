// The one Lua reading of a thing's fluid storages, shared by the look at a machine (senses.ts) and the refused pipe (build.ts):
// what alt mode draws on it. Read only. With a recipe set, each box is input or output and holds the recipe's fluid, also while empty.

/** boxes(e): one entry per fluid storage with connections, {flow = 'input' | 'output' | nil, fluid = name or nil, conns}. */
export const FLUID_LUA = `local function boxes(e)
  local of = {input = {}, output = {}} -- the recipe's fluids, in the order of the machine's boxes
  local r = e.type == 'assembling-machine' and e.get_recipe()
  if r then
    for _, i in ipairs(r.ingredients) do if i.type == 'fluid' then table.insert(of.input, i.name) end end
    for _, p in ipairs(r.products) do if p.type == 'fluid' then table.insert(of.output, p.name) end end
  end
  if e.type == 'mining-drill' and e.mining_target then
    for _, p in ipairs(e.mining_target.prototype.mineable_properties.products or {}) do if p.type == 'fluid' then of.output[1] = p.name end end
  end
  local out, nth = {}, {input = 0, output = 0}
  for i = 1, e.fluids_count do
    local conns = e.get_fluid_box_pipe_connections(i) -- nil for a storage without a fluid box: a fluid turret's internal buffer
    if conns then
      local kind
      if r then -- the box's own side: a connection of a plant may read input-output
        local p = e.get_fluid_box_prototype(i)
        if p and not p.object_name then p = p[1] end -- boxes merged for this recipe
        kind = p and (p.production_type == 'input' or p.production_type == 'output') and p.production_type or nil
      end
      local way = kind
      for _, c in ipairs(conns) do if not way and (c.flow_direction == 'input' or c.flow_direction == 'output') then way = c.flow_direction end end
      local ordered
      if way and #conns > 0 then nth[way] = nth[way] + 1 ordered = of[way][nth[way]] end
      local held, set = e.get_fluid(i), nil
      if r or not held then local f = e.get_fluid_filter(i) set = f and (f.name or f) end
      local name
      if r then name = set or ordered or (held and held.name) else name = (held and held.name) or ordered or set end
      out[#out + 1] = {index = i, flow = kind, fluid = name, conns = conns}
    end
  end
  return out
end
`;
