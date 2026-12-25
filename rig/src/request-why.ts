// Why a request of a requester or buffer chest is not filled, as a player sees it who opens the chest and looks at its logistic network: no
// roboport covers it, the network has none of the item, it lies in buffer chests only and the chest does not take from those, no robot is free.
// Used by look_at (senses.ts HOVERED) and the place check of `swarm play order`.

export type Unfilled = {
  /** uncovered: no roboport reaches it. nowhere: nothing in the network can supply it. buffers: only buffer chests hold it, and it does not ask them.
   *  no_robots: the network has no logistic robot. busy: none is free. */
  k: 'uncovered' | 'nowhere' | 'buffers' | 'no_robots' | 'busy';
  item: string; want: number; have: number;
  /** buffers: how many the buffer chests hold. */ held?: number; /** buffers: with the tick this item would go round, see CIRCLE_LUA. */ circle?: string; /** buffers: the chest that asks is a buffer chest itself: it has no box to tick. */ buffer?: true;
};

/**
 * Lua: local asked(chest): the items its requests name, as a set. local circle(chest): an item a requester chest asks for that an inserter takes
 * from it into a buffer chest which asks for it too, or into a machine that makes it. With the tick 'Request from buffer chests' robots would
 * carry it from that buffer chest back here without end. Reads only; needs nothing around it.
 */
export const CIRCLE_LUA = `local function asked(e)
  local function nm(v) if type(v) == 'string' or v == nil then return v end local n = v.name if type(n) == 'string' or n == nil then return n end return n.name end
  local l, s = {}, e.get_logistic_sections()
  for _, x in ipairs(s and s.sections or {}) do
    for i = 1, x.active and x.filters_count or 0 do local n = nm(x.get_slot(i).value) if n then l[n] = true end end
  end
  return l
end
local function circle(e)
  local asks = asked(e)
  local function back(d)
    if d.type == 'logistic-container' and d.prototype.logistic_mode == 'buffer' then
      for n in pairs(asked(d)) do if asks[n] then return n end end
    elseif d.type == 'assembling-machine' then
      local r = d.get_recipe()
      for _, x in ipairs(r and r.products or {}) do if asks[x.name] then return x.name end end
    end
  end
  for _, i in ipairs(e.surface.find_entities_filtered{type = 'inserter', force = e.force, area = {{e.position.x - 4, e.position.y - 4}, {e.position.x + 4, e.position.y + 4}}}) do
    local d = i.pickup_target == e and i.drop_target
    local n = d and back(d)
    if n then return n end
  end
end
`;
/** Where an item lies in a robot network: all of it (count), and the chest in sight that holds most (most of them, at x, y). */
export type Lies = { count: number; chest?: string; most?: number; x?: number; y?: number };
/** Lua: local lies(network, item): a Lies. Reads only; needs nothing around it. */
export const LIES_LUA = `local function lies(net, item)
  local o = {count = net.get_item_count(item)}
  if o.count == 0 then return o end
  for _, points in ipairs({net.passive_provider_points, net.active_provider_points, net.storage_points, net.requester_points}) do for _, p in ipairs(points) do
    local c = p.owner
    if c.type == 'logistic-container' and c.prototype.logistic_mode ~= 'requester' and c.force.is_chunk_visible(c.surface, {math.floor(c.position.x / 32), math.floor(c.position.y / 32)}) then
      local k = c.get_inventory(defines.inventory.chest).get_item_count(item)
      if k > (o.most or 0) then o.most, o.chest, o.x, o.y = k, c.name, c.position.x, c.position.y end
    end
  end end
  return o
end
`;
export function liesText(l?: Lies): string {
  if (!l) return 'no roboport covers this place';
  if (!l.count) return 'none in this network';
  return l.chest ? `${l.most === l.count ? l.count : `${l.count} in this network, ${l.most} of them`} in the ${l.chest} at ${l.x}, ${l.y}` : `${l.count} in this network`;
}

/** What to do about a requester chest without the tick, where what it waits for lies in buffer chests. circle: from CIRCLE_LUA; there chest_request does not set it. */
export const tickAdvice = (circle?: string): string => (circle
  ? `leave the tick off, robots would carry its ${circle} round (an inserter takes it from there back into a buffer chest): put what it waits for into a provider chest, or take its request for ${circle} away first, then chest_request sets the tick`
  : 'chest_request sets the tick');

/** Lua: local unfilled(chest): the requests nothing is on the way for, each with its reason; nil when there are none. Reads only. */
export const UNFILLED_LUA = CIRCLE_LUA + `local function unfilled(e)
  local mode = e.type == 'logistic-container' and e.prototype.logistic_mode
  if mode ~= 'requester' and mode ~= 'buffer' then return nil end
  local function str(v) if type(v) == 'string' or v == nil then return v end return v.name end
  local function key(n, q) return n .. ((q and q ~= 'normal') and ' (' .. q .. ')' or '') end
  local function count(l, into) for _, c in ipairs(l or {}) do local k = key(c.name, str(c.quality)) into[k] = (into[k] or 0) + c.count end return into end
  local have, coming, provided, out = count(e.get_inventory(defines.inventory.chest).get_contents(), {}), nil, nil, {}
  local net = e.force.find_logistic_network_by_position(e.position, e.surface)
  -- the network's own count of 'providers' has the buffer chests in it, so the real providers are looked into
  local function gives(k)
    if not provided then
      provided = {}
      for _, points in ipairs({net.passive_provider_points, net.active_provider_points}) do for _, p in ipairs(points) do
        local o = p.owner
        local inv = o.type == 'logistic-container' and o.get_inventory(defines.inventory.chest) or o.type == 'cargo-landing-pad' and o.get_inventory(defines.inventory.cargo_landing_pad_main)
          or o.type == 'roboport' and o.get_inventory(defines.inventory.roboport_material)
        if inv then count(inv.get_contents(), provided) end
      end end
    end
    return provided[k] ~= nil
  end
  local sections = e.get_logistic_sections()
  for _, x in ipairs(sections and sections.sections or {}) do
    for i = 1, x.active and x.filters_count or 0 do
      local f = x.get_slot(i)
      local v, want = f.value, f.min or 0
      local n, q = str(v), type(v) == 'table' and str(v.quality) or nil
      if n and prototypes.item[n] then
        local k = key(n, q)
        local had = have[k] or 0
        if had < want and not coming then
          local p = e.get_logistic_point(defines.logistic_member_index.logistic_container)
          coming = count(p and p.targeted_items_deliver, {})
        end
        if had < want and not coming[k] then
          local o, id = {item = k, want = want, have = had}, q and {name = n, quality = q} or n
          if not net then o.k = 'uncovered'
          else
            local all = net.get_item_count(id) - (mode == 'buffer' and had or 0) -- all but requester chests; a buffer chest's own stock is no supply
            if all <= 0 then o.k = 'nowhere'
            elseif not (mode == 'requester' and e.request_from_buffers) and net.get_item_count(id, 'storage') == 0 and not gives(k) then
              o.k, o.held, o.buffer, o.circle = 'buffers', all, mode == 'buffer' or nil, mode == 'requester' and circle(e) or nil
            elseif net.all_logistic_robots == 0 then o.k = 'no_robots'
            elseif net.available_logistic_robots == 0 then o.k = 'busy' end
          end
          if o.k then out[#out + 1] = o end
        end
      end
    end
  end
  return #out > 0 and out or nil
end
`;

const MAX = 3;
/** The reasons in words, one line per reason with the items it holds for. */
export function unfilledText(l: Unfilled[]): string {
  const groups = new Map<string, Unfilled[]>();
  for (const u of l) { const key = u.k === 'buffers' ? `buffers ${u.item}` : u.k; groups.set(key, [...(groups.get(key) ?? []), u]); }
  const lines = [...groups.values()].map((g) => {
    const u = g[0]!, items = g.slice(0, MAX).map((x) => `${x.want} ${x.item} (has ${x.have})`).join(', ') + (g.length > MAX ? ` and ${g.length - MAX} more` : '');
    const why = {
      uncovered: 'no roboport covers it', nowhere: `nothing of ${g.length === 1 ? 'it' : 'them'} in this network`, no_robots: 'its network has no logistic robots', busy: 'no robot free',
      buffers: u.buffer ? `the network holds ${u.held} ${u.item} only in other buffer chests, and a buffer chest takes nothing from those` : `${u.held} lie in buffer chests, but this chest does not take from them: ${tickAdvice(u.circle)}`,
    }[u.k];
    return `asks for ${items}: ${why}`;
  });
  return lines.slice(0, MAX).join('; ') + (lines.length > MAX ? `; and ${lines.length - MAX} more` : '');
}
