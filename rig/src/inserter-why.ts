// Why an inserter stands, in a few words, when a player could see it: the filter icon on it, what the chest, belt or machine at its ends
// holds, the condition in its window, the power icon. The one place for this: look_at, look_around, the feed of a waiting machine
// (feed-chest.ts, for look_at and look_by_hand) and the place check of `swarm play order` all run WHY_LUA and say whyText.

import { tickAdvice, UNFILLED_LUA } from './request-why.ts';

export type WhyItem = { name: string; count: number };
export type Why = {
  /** filter: nothing at its source passes the filter. unwanted: the target cannot use what lies there. condition: a circuit or logistic condition is not met.
   *  limit: the only conditions not met cap the stock of an item, as in a mall: it has what was asked for (has).
   *  full: the target has no room. enough: the machine has its fill. hand: it holds what the target cannot use. bare, ghost, empty: nothing to take from. */
  k: 'filter' | 'unwanted' | 'condition' | 'full' | 'enough' | 'hand' | 'limit' | 'bare' | 'ghost' | 'empty' | 'no_power' | 'unplugged' | 'no_fuel' | 'sink';
  mode?: 'whitelist' | 'blacklist'; /** What the filter names. */ takes?: string[]; /** The circuit network sets the filter. */ wired?: boolean;
  /** What it takes from and puts into, with the kind of thing. */ from?: string; fromType?: string; into?: string; intoType?: string;
  /** What lies at its source, or in a full target: the most useful three. */ has?: WhyItem[]; /** Kinds not named in has. */ more?: number;
  /** Slots in front of the red bar. */ bar?: number; /** enough: the machine stands because its own output is full. */ clogged?: true;
  conditions?: { by: 'circuit' | 'logistic'; a?: string; op: string; b: string }[];
  /** empty: what the machine behind it lacks, with how many lie in the robot network of that chest, which robots never fill and nothing else does. */ never?: WhyItem[];
  /** It puts what a machine makes into this requester chest, which nothing empties: robots do not either. sink: nothing else is wrong with it, it may be at work. */ sink?: string;
  /** It takes from a requester chest that waits for these: so many lie in buffer chests, and the chest has not the tick to take from those. */ buffers?: WhyItem[]; /** And with the tick this item would go round (CIRCLE_LUA). */ circle?: string;
};

/**
 * Lua: local W = a table with why(inserter) (nil when it works or nothing visible says why), passes(inserter or loader, item, quality),
 * uses(machine, item, quality), recipeOf(machine) and short(machine): the items it holds less of than it takes at once. Reads only; needs nothing around it.
 */
export const WHY_LUA = `local W = (function()
${UNFILLED_LUA}  local S = defines.entity_status
  local BELT = {['transport-belt'] = true, ['underground-belt'] = true, splitter = true, loader = true, ['loader-1x1'] = true}
  local CHEST = {container = true, ['logistic-container'] = true}
  local LACKS = {} -- the machine says itself that it wants something
  for _, n in ipairs{'no_ammo', 'no_fuel', 'no_ingredients', 'item_ingredient_shortage', 'missing_science_packs'} do if S[n] then LACKS[S[n]] = true end end
  local MACHINE = {['assembling-machine'] = true, furnace = true, ['rocket-silo'] = true}
  local function str(v) if type(v) == 'string' or v == nil then return v end return v.name end
  -- whether an item of that quality is what a filter slot asks for
  local function graded(g, quality)
    local q, c = str(g.quality), g.comparator
    if not q then return true end
    if not c or c == '=' then return q == quality end
    local a, b = prototypes.quality[quality].level, prototypes.quality[q].level
    if c == '<' then return a < b elseif c == '>' then return a > b
    elseif c == '≤' or c == '<=' then return a <= b elseif c == '≥' or c == '>=' then return a >= b end
    return a ~= b
  end
  local function slot(g)
    local n, q, c = str(g.name), str(g.quality), g.comparator
    local grade = q and ((c and c ~= '=') and c or '') .. q
    if not n then return grade and 'items of quality ' .. grade end
    return n .. ((q and grade ~= 'normal') and ' (' .. grade .. ')' or '')
  end
  -- whether the filter of an inserter or loader lets the item through; without a quality a slot that names only one is not held against it
  local function passes(e, item, quality)
    local mode
    if e.type == 'inserter' then
      if not e.use_filters then return true end
      mode = e.inserter_filter_mode
    else
      mode = e.loader_filter_mode
      if not mode or mode == 'none' then return true end
    end
    local hit = false
    for i = 1, e.filter_slot_count do
      local g = e.get_filter(i)
      if g and (g.name and str(g.name) == item or not g.name and g.quality) then
        if quality and graded(g, quality) or not quality and (g.name or mode ~= 'blacklist') then hit = true end
      end
    end
    if mode == 'blacklist' then return not hit end
    return hit
  end
  local function recipeOf(d)
    local r, q = d.get_recipe()
    if not r and d.type == 'furnace' then
      local prev = d.previous_recipe
      r = prev and prototypes.recipe[str(prev.name)]
    end
    return r, r and str(q)
  end
  -- true, false, or nil when it cannot be told (a chest, a belt, a machine without a recipe): never held against the item
  local function uses(d, item, quality)
    local pr, burner, t = prototypes.item[item], d.prototype.burner_prototype, d.type
    if burner then for _, c in pairs(pr.fuel_categories or {}) do if burner.fuel_categories[c] then return true end end end
    if t == 'lab' then
      for _, n in ipairs(d.prototype.lab_inputs) do if n == item then return true end end
      return false
    elseif MACHINE[t] then
      local r, q = recipeOf(d) -- a recipe takes its ingredients in its own quality only
      if not r then return nil end
      for _, i in ipairs(r.ingredients) do if i.name == item and (not quality or not q or q == quality) then return true end end
      if t == 'rocket-silo' then return nil end -- it may be cargo
      return false
    elseif t == 'ammo-turret' or t == 'artillery-turret' then
      if pr.type ~= 'ammo' then return false end
      local shot, kind = d.prototype.attack_parameters, str(pr.ammo_category)
      if t == 'artillery-turret' then return kind == 'artillery-shell' end
      if not shot or not shot.ammo_categories then return true end
      for _, c in ipairs(shot.ammo_categories) do if c == kind then return true end end
      return false
    elseif t == 'boiler' or t == 'reactor' then return false end
    return nil
  end
  -- what stands at an end of it; the second value: a ghost stands there; the third: something lies or grows there
  local function thing(target, p, i)
    if target then return target end
    local ghost, any
    for _, t in ipairs(i.surface.find_entities_filtered{position = p}) do
      if t.type == 'entity-ghost' then ghost = t.ghost_name
      elseif t.type == 'item-entity' then any = true
      elseif t ~= i and t.force == i.force and t.type ~= 'character' then return t end
    end
    return nil, ghost, any
  end
  -- what an inserter could take out of it: a list, or nil when that is not read
  local function stock(e)
    local t, inv = e.type, nil
    if BELT[t] then
      local m, l = {}, {}
      -- lanes 3 and 4 of an underground run below the ground: no inserter reaches them, and the player does not see them
      for n = 1, t == 'underground-belt' and math.min(2, e.get_max_transport_line_index()) or e.get_max_transport_line_index() do for _, c in ipairs(e.get_transport_line(n).get_contents()) do
        local k = c.name .. '|' .. (c.quality or 'normal')
        if not m[k] then m[k] = {name = c.name, count = 0, quality = c.quality} l[#l + 1] = m[k] end
        m[k].count = m[k].count + c.count
      end end
      return l
    elseif CHEST[t] then inv = e.get_inventory(defines.inventory.chest)
    elseif t == 'cargo-landing-pad' then inv = e.get_inventory(defines.inventory.cargo_landing_pad_main)
    elseif MACHINE[t] then inv = e.get_inventory(defines.inventory.crafter_output) end
    return inv and inv.get_contents()
  end
  local function told(o, l)
    table.sort(l, function(a, b) return a.count > b.count end)
    o.has = {}
    for n = 1, math.min(#l, 3) do
      local q = l[n].quality
      o.has[n] = {name = l[n].name .. ((q and q ~= 'normal') and ' (' .. q .. ')' or ''), count = l[n].count}
    end
    if #l > 3 then o.more = #l - 3 end
    return o
  end
  local function signal(x) return x and x.name or nil end
  local function conditions(i)
    local c, l, caps = i.get_control_behavior(), {}, {}
    if not c then return nil end
    local function add(by, w)
      if not w or w.fulfilled == true then return end
      local a, op = w.first_signal, w.comparator or '<'
      if a and a.name and (not a.type or a.type == 'item') and (op == '<' or op == '≤' or op == '<=') and not w.second_signal and (w.constant or 0) > 0 then caps[#caps + 1] = {name = a.name, count = w.constant} end
      l[#l + 1] = {by = by, a = signal(w.first_signal), op = w.comparator or '<', b = signal(w.second_signal) or tostring(w.constant or 0)}
    end
    if c.circuit_enable_disable then add('circuit', c.circuit_condition) end
    if c.connect_to_logistic_network then add('logistic', c.logistic_condition) end
    if #l > 0 and #caps == #l then return {k = 'limit', has = caps} end
    return #l > 0 and {k = 'condition', conditions = l} or nil
  end
  local function why(i)
    local st = i.status
    if not st or st == S.working then return nil end
    if st == S.no_power or st == S.not_plugged_in_electric_network then return {k = i.electric_network_id and 'no_power' or 'unplugged'} end
    if st == S.no_fuel then return {k = 'no_fuel'} end
    if st == S.disabled_by_control_behavior then return conditions(i) end
    local d = thing(i.drop_target, i.drop_position, i)
    local function into(o) o.into, o.intoType = d.name, d.type return o end
    local lacks = d and not CHEST[d.type] and not BELT[d.type] and LACKS[d.status]
    local function enough(l) 
      if lacks then return nil end
      local o = into{k = 'enough', clogged = d.status == S.full_output or nil}
      return l and told(o, l) or o
    end
    local function full()
      local c = CHEST[d.type] and d.get_inventory(defines.inventory.chest)
      if not c or c.count_empty_stacks(false, false) > 0 then return nil end
      local o = told(into{k = 'full'}, c.get_contents())
      if c.supports_bar() and c.get_bar() <= #c then o.bar = c.get_bar() - 1 end
      return o
    end
    local h = st == S.waiting_for_space_in_destination and i.held_stack
    if h and h.valid_for_read then
      if not d then return nil end
      local one = {{name = h.name, count = h.count, quality = str(h.quality)}}
      if BELT[d.type] then return told(into{k = 'full'}, stock(d)) end
      if CHEST[d.type] then return full() end
      local u = uses(d, h.name, str(h.quality))
      if u == nil then return nil end
      if u then return enough(one) end
      return told(into{k = 'hand'}, one)
    end
    -- a machine that has its fill leaves the hand empty and the inserter waiting for space
    if not h and st ~= S.waiting_for_source_items and st ~= S.no_filter then return nil end
    local s, ghost, lies = thing(i.pickup_target, i.pickup_position, i)
    if not s then
      if lies then return nil end
      return {k = ghost and 'ghost' or 'bare', from = ghost}
    end
    local all = stock(s)
    if not all then return nil end
    local function from(o) o.from, o.fromType = s.name, s.type return o end
    if #all == 0 and h and d and not CHEST[d.type] and not BELT[d.type] and not lacks then return enough() end
    if #all == 0 then return not MACHINE[s.type] and from{k = 'empty'} or nil end
    local pass, good, kept, wanted = {}, {}, {}, {} -- what passes the filter, and of that what the target may use; what does not, likewise
    for _, c in ipairs(all) do
      local u = not d or uses(d, c.name, c.quality) ~= false
      if passes(i, c.name, c.quality) then pass[#pass + 1] = c if u then good[#good + 1] = c end
      else kept[#kept + 1] = c if u then wanted[#wanted + 1] = c end end
    end
    local short = lacks or not h or not BELT[s.type] -- else the game says that the target has its fill, whatever passes on the belt
    if #good == 0 and not short then return d and not CHEST[d.type] and not BELT[d.type] and enough() or nil end
    if #good == 0 then
      if #pass > 0 and #wanted == 0 then return told(into(from{k = 'unwanted'}), pass) end
      local o = from{k = 'filter', mode = i.inserter_filter_mode, takes = {}}
      for n = 1, i.filter_slot_count do local g = i.get_filter(n) if g then o.takes[#o.takes + 1] = slot(g) end end
      local c = i.get_control_behavior()
      if c and c.circuit_set_filters then o.wired = true end
      return told(o, #wanted > 0 and wanted or kept)
    end
    if not d then return nil end
    if CHEST[d.type] then return full() end
    if (h or not BELT[s.type]) and uses(d, good[1].name, good[1].quality) then return enough(good) end
    return nil
  end
  local function short(m)
    local l, t = {}, m.type
    if t == 'lab' then
      local inv, r = m.get_inventory(defines.inventory.lab_input), m.force.current_research
      for _, i in ipairs(r and r.research_unit_ingredients or {}) do if inv.get_item_count(i.name) == 0 then l[#l + 1] = i.name end end
    elseif MACHINE[t] then
      local r, inv = recipeOf(m), m.get_inventory(defines.inventory.crafter_input)
      for _, i in ipairs(r and inv and r.ingredients or {}) do if i.type == 'item' and inv.get_item_count(i.name) < i.amount then l[#l + 1] = i.name end end
    end
    return l
  end
  -- whether anything but a hand or a robot puts into this chest (drop_target) or takes out of it (pickup_target)
  local function joined(c, side)
    local p = c.position
    -- a drill or a recycler that drops into it; the target fills in only with the first piece, the place is known before
    local function drops(t)
      local ok, q = pcall(function() return t.drop_position end) q = ok and q or nil
      return t.drop_target == c or q and math.abs(q.x - p.x) <= 0.5 and math.abs(q.y - p.y) <= 0.5
    end
    for _, t in ipairs(c.surface.find_entities_filtered{type = {'inserter', 'loader', 'loader-1x1', 'mining-drill', 'furnace'}, force = c.force, area = {{p.x - 4, p.y - 4}, {p.x + 4, p.y + 4}}}) do
      if t.type == 'inserter' then if t[side] == c then return true end
      elseif t.type == 'mining-drill' or t.type == 'furnace' then if side == 'drop_target' and drops(t) then return true end
      elseif t.loader_container == c and (t.loader_type == 'input') == (side == 'drop_target') then return true end
    end
    return false
  end
  local function robots(c)
    local net = c.force.find_logistic_network_by_position(c.position, c.surface)
    return net and net.all_logistic_robots > 0 and net or nil
  end
  local function modeOf(c) return c.type == 'logistic-container' and c.prototype.logistic_mode end
  -- an empty chest that only hands fill, while the machine behind lacks something a requester chest would get
  local function never(i)
    local s, d = i.pickup_target, i.drop_target
    if not s or not d or not CHEST[s.type] then return nil end
    local mode, l = modeOf(s), {}
    if mode == 'requester' or mode == 'buffer' then return nil end
    local kept = mode == 'storage' and s.storage_filter -- robots do bring a storage chest what its filter names
    kept = kept and str(kept.name)
    for _, n in ipairs(short(d)) do if n ~= kept and passes(i, n) then l[#l + 1] = {name = n} end end
    local net = #l > 0 and not joined(s, 'drop_target') and robots(s)
    if not net then return nil end
    local o = {}
    for _, x in ipairs(l) do
      x.count = net.get_item_count(x.name)
      if mode or x.count > 0 then o[#o + 1] = x end
    end
    return #o > 0 and o or nil
  end
  local function sink(i)
    local d = i.drop_target
    if not d or modeOf(d) ~= 'requester' then return nil end
    local s = i.pickup_target
    if not s or not MACHINE[s.type] then return nil end
    local at = d.get_logistic_point(defines.logistic_member_index.logistic_container)
    if at and at.trash_not_requested then return nil end -- 'Trash unrequested' is ticked: robots empty it
    return not joined(d, 'pickup_target') and robots(d) and d.name or nil
  end
  local function whole(i)
    local o, to = why(i), sink(i)
    if to then o = o or {k = 'sink'} o.sink = to end
    if o and o.k == 'empty' then o.never = never(i) end
    if not o or not (o.k == 'empty' or o.k == 'enough' or o.k == 'filter' or o.k == 'unwanted') then return o end
    local s = i.pickup_target
    if s and s.type == 'logistic-container' and s.prototype.logistic_mode == 'requester' and not s.request_from_buffers then
      for _, u in ipairs(unfilled(s) or {}) do if u.k == 'buffers' then o.buffers = o.buffers or {} o.buffers[#o.buffers + 1] = {name = u.item, count = u.held} o.circle = u.circle end end
    end
    return o
  end
  return {why = whole, passes = passes, uses = uses, recipeOf = recipeOf, short = short}
end)()
`;

/** An empty Lua table arrives as {}. */
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const isBelt = (type?: string) => /belt|splitter|loader/.test(type ?? '');
const place = (name?: string, type?: string) => (/container/.test(type ?? '') ? 'chest' : isBelt(type) ? 'belt' : name ?? 'thing there');

/** Something is wrong with it: not that its target has enough, that a stock limit is reached, or that nothing has come yet. What lies on a belt or in a machine changes by itself, so only a chest of the wrong items is a fault. */
export const isFault = (w: Why): boolean => !!w.sink || !!list<WhyItem>(w.never).length || !!list<WhyItem>(w.buffers).length || (w.k === 'filter' || w.k === 'unwanted' ? /container/.test(w.fromType ?? '') : !['full', 'enough', 'empty', 'limit'].includes(w.k));

/** Whether this keeps one of the items a machine lacks out of it, as far as can be told. */
export function keepsOut(w: Why, lacks: string[]): boolean {
  if ([...list<WhyItem>(w.buffers), ...list<WhyItem>(w.never)].some((b) => lacks.includes(b.name))) return true;
  if (['full', 'enough', 'empty', 'limit', 'hand'].includes(w.k)) return false; // hand: said by HeldUp.machines.hands
  if (w.k !== 'filter' || !lacks.length || w.more || lacks.some((l) => l === 'fuel' || l === 'ammunition')) return true;
  return [...list<WhyItem>(w.has).map((h) => h.name), ...list<string>(w.takes)].some((n) => lacks.includes(n));
}

/** The reason in a few words. first: items to name before others. */
export function whyText(w: Why, first: string[] = []): string {
  const sink = w.sink ? `robots do not take from the ${w.sink} it puts into, and nothing else does: use a passive-provider-chest there` : '';
  if (w.k === 'sink') return sink;
  const b = list<WhyItem>(w.buffers).slice(0, 2);
  return reason(w, first) + neverText(w) + (sink && `; ${sink}`) + (b.length ? `; that chest waits for ${b.map((x) => x.name).join(' and ')}: ${b.map((x) => x.count).join(' and ')} lie in buffer chests, but it does not take from them: ${tickAdvice(w.circle)}` : '');
}
/** After "the chest it takes from is empty": why it stays so, what to put there and how much of that the network has. */
function neverText(w: Why): string {
  const l = list<WhyItem>(w.never).slice(0, 3), items = l.map((x) => x.name).join(', ');
  if (!l.length) return '';
  const lie = l.length === 1 ? (l[0]!.count ? `${l[0]!.count} lie in this network` : 'none lies in this network') : `${l.map((x) => `${x.count} ${x.name}`).join(', ')} in this network`;
  return w.fromType === 'container' ? `: a requester-chest here that asks for ${items} would be filled by robots (${lie})`
    : `, and robots never fill ${/^[aeiou]/.test(w.from ?? '') ? 'an' : 'a'} ${w.from}${/storage/.test(w.from ?? '') ? ' on demand' : ''}: replace it by a requester-chest that asks for ${items} (${lie})`;
}
function reason(w: Why, first: string[]): string {
  const has = [...list<WhyItem>(w.has)].sort((a, b) => Number(first.includes(b.name)) - Number(first.includes(a.name)));
  const named = has.slice(0, 2), rest = has.length - named.length + (w.more ?? 0);
  const items = (counts: boolean) => named.map((h) => (counts ? `${h.count} ${h.name}` : h.name)).join(', ') + (rest ? ` and ${rest} more` : '');
  const from = place(w.from, w.fromType), into = place(w.into, w.intoType);
  switch (w.k) {
    case 'filter': {
      const takes = list<string>(w.takes), lies = isBelt(w.fromType) ? `the belt carries ${items(false)}` : `the ${from} holds ${items(true)}`;
      if (w.wired) return `its filter is set by the circuit network and lets nothing through, ${lies}`;
      return `${takes.length ? `its filter takes ${w.mode === 'blacklist' ? 'all but' : 'only'} ${takes.join(', ')}` : 'its filter is on but empty: it takes nothing'}, ${lies}`;
    }
    case 'unwanted': return `the ${into} does not want ${items(false)}${w.intoType === 'furnace' ? ' now' : ''}`;
    case 'hand': return `it holds ${items(true)}, which the ${into} does not want`;
    case 'enough': return `the ${into} has enough${has.length ? ` ${items(false)}` : ''}${w.clogged ? ': its own output is full' : ''}`;
    case 'full': return `the ${into} it puts ${into === 'belt' ? 'onto' : 'into'} is full${w.bar === undefined ? '' : ` up to its red bar, set at ${w.bar} slot${w.bar === 1 ? '' : 's'}`}${has.length ? `: ${items(into !== 'belt')}` : ''}`;
    case 'condition': return list<NonNullable<Why['conditions']>[number]>(w.conditions).map((c) => `its ${c.by} condition is not met: ${c.a ?? 'nothing chosen'} ${c.op} ${c.b}`).join('; ');
    case 'limit': return `stock limit reached (${items(true)})`;
    case 'bare': return 'nothing stands where it takes from';
    case 'ghost': return `only a ghost of ${w.from} stands where it takes from`;
    case 'empty': return `the ${from} it takes from is empty`;
    case 'no_power': return 'its network gives no power';
    case 'unplugged': return 'no pole reaches it';
    case 'no_fuel': return 'it has no fuel';
    case 'sink': return '';
  }
}
