// Why a whole group of machines stands: the one thing at the far end of their belt. A machine full of what it makes is followed down its belt
// to where that ends (a full chest, an inserter that stands, nothing); one that lacks fuel or an ingredient is followed up its supply belt to
// what should put that on it (an inserter or drill that stands, nothing). What stands at the machine itself is said by feed-chest.ts.
// Read-only, for look_by_hand: the machines are those the map shows, the belts are followed on past its edge as a player pans along them,
// only over own things in chunks the player sees now.
import type { Bridge } from './bridge.ts';
import { query, type Box, type Pos } from './senses.ts';
import { LINE } from './feed-chest.ts';
import { whyText, type Why, type WhyItem } from './inserter-why.ts';

/** One look follows a belt for at most so many pieces, all belts together for so many, and judges so many standing machines. */
export const STOP_WALK = 800, STOP_WALK_ALL = 2000, STOP_MACHINES = 300;
/** So many causes are said, those that stop most machines. */
export const MAX_STOPS = 3;

const STOPS = LINE + `
local STATUS = {} for k, v in pairs(defines.entity_status) do STATUS[v] = k end
local WAITS = {no_fuel = true, no_ingredients = true, item_ingredient_shortage = true, missing_science_packs = true}
local CHEST = {container = true, ['logistic-container'] = true}
local HARMLESS = {enough = true, full = true, limit = true, empty = true, sink = true}
local steps, cut = 0, false -- belt pieces asked
local function num(x, y) return math.floor(x) * 1000000 + math.floor(y) end
local sight = {}
-- whether the player sees that place now
local function open(p)
  local k = num(p.x / 32, p.y / 32)
  if sight[k] == nil then sight[k] = charted(p.x, p.y) and f.is_chunk_visible(s, chunk(p.x, p.y)) end
  return sight[k]
end
local function clear(e) return e.force == f and open(e.position) end
-- inserters and drills by the tile they take from and put on, read one chunk at a time as a walk gets there
local picks, drops, chunks, known = {}, {}, {}, {}
local function add(t, p, e) local k = num(p.x, p.y) t[k] = t[k] or {} t[k][#t[k] + 1] = e end
local function index(p)
  local cx, cy = math.floor(p.x / 32), math.floor(p.y / 32)
  local c = num(cx, cy)
  if chunks[c] then return end
  chunks[c] = true
  for _, e in ipairs(s.find_entities_filtered{type = {'inserter', 'mining-drill'}, force = f, area = {{cx * 32 - 4, cy * 32 - 4}, {cx * 32 + 36, cy * 32 + 36}}}) do
    if not known[e.unit_number] then
      known[e.unit_number] = true
      add(drops, e.drop_position, e)
      if e.type == 'inserter' then add(picks, e.pickup_position, e) end
    end
  end
end
local function arms(t, e)
  local l = {}
  local p, b = e.position, nil
  index(p)
  if e.type == 'transport-belt' or e.type == 'underground-belt' then return t[num(p.x, p.y)] or l end
  b = e.bounding_box
  for x = math.floor(b.left_top.x + 0.1), math.ceil(b.right_bottom.x - 0.1) - 1 do for y = math.floor(b.left_top.y + 0.1), math.ceil(b.right_bottom.y - 0.1) - 1 do
    for _, i in ipairs(t[num(x, y)] or {}) do l[#l + 1] = i end
  end end
  return l
end
-- a belt piece is asked once for what lies round it
local nodes = {}
local function node(e)
  local n = nodes[e.unit_number]
  if not n then n = {open = open(e.position)} nodes[e.unit_number] = n steps = steps + 1 end
  return n
end
local function after(e, side) local n = node(e) if not n[side] then n[side] = step(e, side) end return n[side] end
local function lies(e) local n = node(e) if not n.items then n.items = contents(e, {}) end return n.items end
local function armsAt(e, t, name) local n = node(e) if not n[name] then n[name] = arms(t, e) end return n[name] end
local whys = {}
local function whyOf(i) local w = whys[i.unit_number] if w == nil then w = W.why(i) or false whys[i.unit_number] = w end return w end
local function arm(i, w, item) return {k = 'inserter', name = i.name, x = i.position.x, y = i.position.y, why = w, item = item} end
local function chestEnd(c)
  local inv = c.get_inventory(defines.inventory.chest)
  if inv.count_empty_stacks(false, false) > 0 then return nil end
  local o, l = named(c), inv.get_contents()
  o.k, o.has = 'chest', {}
  table.sort(l, function(a, b) return a.count > b.count end)
  for n = 1, math.min(#l, 2) do o.has[n] = {name = l[n].name, count = l[n].count} end
  if inv.supports_bar() and inv.get_bar() <= #inv then o.bar = inv.get_bar() - 1 end
  o.mode = c.type == 'logistic-container' and c.prototype.logistic_mode or nil
  local net = o.mode and f.find_logistic_network_by_position(c.position, s)
  o.robots = net and net.all_logistic_robots > 0 or nil
  o.feeds = {} -- what has enough of it already
  for _, i in ipairs(arms(picks, c)) do
    local w = clear(i) and whyOf(i)
    local d = w and w.k == 'enough' and dropOf(i)
    if d and clear(d) and #o.feeds < 2 and o.feeds[1] ~= d.name then o.feeds[#o.feeds + 1] = d.name end
  end
  return o
end
-- down a belt: {fault, taken = something there takes the item, off = it ends in nothing, cut}; judged once for each belt piece
local down
local function into(v, w) v.fault = w.fault or v.fault v.off = v.off or w.off v.taken = v.taken or w.taken v.cut = v.cut or w.cut end
local function taker(v, i, item, memo, depth)
  if not W.passes(i, item) then return end
  local d = clear(i) and dropOf(i)
  if not d or not clear(d) then v.cut = true return end
  if W.uses(d, item) == false then return end
  local st, store = STATUS[i.status], CHEST[d.type] or BELT[d.type]
  if st == 'working' or st == 'waiting_for_source_items' or st == 'waiting_for_space_in_destination' and not store then v.taken = true return end
  local w = whyOf(i)
  if w and not HARMLESS[w.k] then v.fault = v.fault or arm(i, w)
  elseif w and w.k == 'full' and CHEST[d.type] then v.fault = chestEnd(d) or v.fault
  elseif BELT[d.type] and w then into(v, down(d, item, memo, depth + 1))
  else v.taken = true end
end
function down(e, item, memo, depth)
  local v = memo[e.unit_number]
  if v then return v end
  v = {}
  memo[e.unit_number] = v -- also ends a belt that runs in a ring
  if depth > A.walk or steps >= A.walk_all and not nodes[e.unit_number] then v.cut, cut = true, true return v end
  if not node(e).open then v.cut = true return v end
  for _, i in ipairs(armsAt(e, picks, 'picks')) do taker(v, i, item, memo, depth) end
  local on = after(e, 'outputs')
  for _, n in ipairs(on) do into(v, down(n, item, memo, depth + 1)) end
  if #on == 0 then
    if e.type:find('loader', 1, true) then
      local c = e.loader_container
      if c and CHEST[c.type] and clear(c) then v.fault = chestEnd(c) or v.fault end
      v.taken = true
    else v.off = v.off or named(e) end
  end
  return v
end
-- up a belt: {has = the item is on its way, fault, feeds = something puts it there that does not stand, dry = where the belt starts, cut}
local function stockHas(e, wanted)
  if BELT[e.type] then for n in pairs(contents(e, {})) do if wanted(n) then return n end end return nil end
  if not CHEST[e.type] then return nil end
  for _, c in ipairs(e.get_inventory(defines.inventory.chest).get_contents()) do if wanted(c.name) then return c.name end end
end
local function names(i, wanted)
  if not i.use_filters or i.inserter_filter_mode ~= 'whitelist' then return false end
  for n = 1, i.filter_slot_count do
    local g = i.get_filter(n)
    local item = g and g.name and (type(g.name) == 'string' and g.name or g.name.name)
    if item and wanted(item) then return true end
  end
  return false
end
local up
local function over(v, w) v.has = v.has or w.has v.fault = w.fault or v.fault v.feeds = v.feeds or w.feeds v.dry = v.dry or w.dry v.any = v.any or w.any v.cut = v.cut or w.cut v.weak = w.weak or v.weak end
local function putter(v, i, wanted, memo, depth)
  if not clear(i) then v.cut = true return end
  if i.type == 'mining-drill' then
    local ore, st = i.mining_target, STATUS[i.status]
    if ore and wanted(ore.name) then
      if st == 'no_power' or st == 'no_fuel' then v.fault = v.fault or {k = 'drill', name = i.name, x = i.position.x, y = i.position.y, status = st} else v.feeds = true end
    end
    return
  end
  local from = pickOf(i)
  local machine = from and not CHEST[from.type] and not BELT[from.type]
  if machine then -- it only counts when it makes the item; why it stands is said for itself
    local r = (from.type == 'furnace' or from.type == 'assembling-machine') and W.recipeOf(from)
    local makes = not r and from.type ~= 'lab'
    for _, x in ipairs(r and r.products or {}) do if wanted(x.name) then makes = true end end
    if not makes then return end
  end
  local w, names_ = whyOf(i), names(i, wanted)
  local item = from and clear(from) and stockHas(from, wanted)
  if w and not HARMLESS[w.k] then
    if names_ or item or machine then v.fault = v.fault or arm(i, w, item or nil) end
    return
  end
  if item and not names_ and not W.passes(i, item) then return end -- it waits for something else
  if from and BELT[from.type] and (names_ or not i.use_filters) then
    local b = up(from, wanted, memo, depth + 1)
    over(v, {has = b.has, fault = b.fault, feeds = b.feeds, any = b.any, cut = b.cut, weak = b.weak})
    if b.has or b.fault or b.feeds or b.cut then return end
  end
  if w and w.k == 'empty' then
    if names_ then v.fault = v.fault or arm(i, w) else v.weak = v.weak or arm(i, w) end
  elseif item or machine then v.feeds = true end
end
function up(e, wanted, memo, depth)
  local v = memo[e.unit_number]
  if v then return v end
  v = {}
  memo[e.unit_number] = v
  if depth > A.walk or steps >= A.walk_all and not nodes[e.unit_number] then v.cut, cut = true, true return v end
  if not node(e).open then v.cut = true return v end
  for n in pairs(lies(e)) do v.any = true if wanted(n) then v.has = true end end
  if v.has then return v end
  for _, i in ipairs(armsAt(e, drops, 'drops')) do putter(v, i, wanted, memo, depth) end
  local back = after(e, 'inputs')
  for _, n in ipairs(back) do over(v, up(n, wanted, memo, depth + 1)) end
  if #back == 0 then if e.type:find('loader', 1, true) then v.feeds = true else v.dry = v.dry or named(e) end end
  return v
end
local memos = {}
local function memo(k) memos[k] = memos[k] or {} return memos[k] end
local function full(m)
  local r = W.recipeOf(m)
  for _, p in ipairs(r and r.products or {}) do if p.type == 'item' then
    local v = {}
    for _, i in ipairs(arms(picks, m)) do taker(v, i, p.name, memo('down ' .. p.name), 0) end
    if v.fault and not v.taken then return v.fault, p.name end
    if v.off and not v.taken and not v.cut then v.off.k = 'off' return v.off, p.name end
  end end
end
local function hungry(m)
  local l, burner, burns = W.short(m), m.prototype.burner_prototype, {}
  for c in pairs(burner and burner.fuel_categories or {}) do burns[#burns + 1] = c end
  table.sort(burns)
  if STATUS[m.status] == 'no_fuel' then l[#l + 1] = 'fuel' end
  for _, lack in ipairs(l) do
    local isFuel = lack == 'fuel'
    local function wanted(n)
      if not isFuel then return n == lack end
      local pr = prototypes.item[n]
      for _, c in pairs(pr and pr.fuel_categories or {}) do if burner.fuel_categories[c] then return true end end
      return false
    end
    local v, ways, meant, own, bare = {}, 0, not isFuel, false, false -- bare: a chest beside the machine should bring it and shows none
    for _, i in ipairs(arms(drops, m)) do if i.type == 'inserter' and clear(i) then
      local from, w = pickOf(i), whyOf(i)
      if w and not HARMLESS[w.k] then own = true end
      if from and BELT[from.type] and (names(i, wanted) or not i.use_filters) then
        ways = ways + 1
        if names(i, wanted) then meant = true end
        over(v, up(from, wanted, memo('up ' .. (isFuel and 'fuel ' .. table.concat(burns, ' ') or lack)), 1))
      elseif from and clear(from) and not BELT[from.type] and (not CHEST[from.type] or stockHas(from, wanted)) then v.feeds = true
      elseif from and CHEST[from.type] and (names(i, wanted) or not i.use_filters) then bare = true end
    end end
    if not own and not v.has then
      if v.fault then return v.fault, lack end
      if not v.feeds and not v.cut and not bare and ways == 1 and meant then
        if v.weak and not v.any then return v.weak, lack end
        if v.dry and not v.weak then v.dry.k = 'dry' return v.dry, lack end
      end
    end
  end
end
-- the kinds of which most stand go first: the smaller ones are left when the belts asked are enough
local kinds, order = {}, {}
for _, m in ipairs(s.find_entities_filtered{type = {'assembling-machine', 'furnace', 'lab', 'rocket-silo', 'boiler'}, force = f, area = {{L, T}, {R, D}}}) do
  local st = STATUS[m.status]
  local isFull = st == 'full_output' and m.type ~= 'lab' and m.type ~= 'boiler'
  if (isFull or WAITS[st]) and seen(m) then
    local k = m.name .. ' ' .. st
    if not kinds[k] then kinds[k] = {full = isFull} order[#order + 1] = kinds[k] end
    table.insert(kinds[k], m)
  end
end
table.sort(order, function(a, b) return #a > #b end)
local out, by, judged = {}, {}, 0
for _, kind in ipairs(order) do
  local isFull = kind.full
  for _, m in ipairs(kind) do
    if judged >= A.max then cut = true break end
    judged = judged + 1
    local fault, item
    if isFull then fault, item = full(m) else fault, item = hungry(m) end
    if fault and (not A.item or item == A.item) then
      local k = (isFull and 'full ' or 'lack ') .. item .. ' ' .. fault.x .. ',' .. fault.y
      local g = by[k]
      if not g then g = {full = isFull or nil, item = item, at = fault, machines = {}} by[k] = g out[#out + 1] = g end
      g.machines[#g.machines + 1] = named(m)
    end
  end
end
table.sort(out, function(a, b) return #a.machines > #b.machines end)
for n = #out, A.stops + 1, -1 do out[n] = nil end
return helpers.table_to_json{stops = out, cut = cut or nil, steps = steps}`;

type Named = Pos & { name: string };
/** The thing that stops them. chest: full. off, dry: the piece where the belt ends in nothing, or starts with nothing that puts the item on it. */
export type StopAt = Named & (
  { k: 'chest'; has: WhyItem[]; /** Slots in front of its red bar. */ bar?: number; mode?: string; /** Its network has robots. */ robots?: boolean; /** The machines it fills that have enough. */ feeds: string[] }
  | { k: 'inserter'; why: Why; /** What it could bring if it were let. */ item?: string }
  | { k: 'drill'; status: string } | { k: 'off' } | { k: 'dry' });
export type Stop = { /** They are full of the item; else they lack it. */ full?: boolean; item: string; at: StopAt; machines: Named[] };
export type Stops = { stops: Stop[]; /** Not every standing machine or belt was followed. */ cut?: boolean; steps: number };

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []); // an empty Lua table arrives as {}

/** What stops the standing machines inside `box`, the largest groups first. Call it with the map open on that box. item: only the causes of this
 *  item, picked before the cut to MAX_STOPS. */
export async function readStops(b: Bridge, player: string, box: Box, item?: string): Promise<Stops> {
  const r = await query(b, STOPS, { player, box, item, walk: STOP_WALK, walk_all: STOP_WALK_ALL, max: STOP_MACHINES, stops: MAX_STOPS });
  if (!r || !('stops' in r)) throw new Error('the look at what stops the machines gave nothing');
  return { stops: list<any>(r.stops).map((x) => ({ ...x, machines: list(x.machines), at: x.at.k === 'chest' ? { ...x.at, has: list(x.at.has), feeds: list(x.at.feeds) } : x.at })), ...(r.cut ? { cut: true } : {}), steps: Number(r.steps) || 0 };
}

const at = (p: Pos) => `${p.x},${p.y}`;

function chestText(c: Extract<StopAt, { k: 'chest' }>, item: string): string {
  const holds = c.has.map((h) => `${h.count} ${h.name}`).join(', ');
  const limit = c.bar === undefined ? '' : `its limit of ${c.bar} slot${c.bar === 1 ? '' : 's'}`;
  const full = `the ${c.name} at ${at(c)}, which ${c.bar === 0 ? `${limit} shuts` : `is full${limit && ` up to ${limit}`}`}${holds ? ` (${holds})` : ''}`;
  const own = c.bar === 0 ? 'open slots with limit_chest, or ' : '';
  const fills = c.feeds.length ? `. It fills ${c.feeds.join(' and ')}, which takes no more now: only if ${item} is needed elsewhere, ` : ': ';
  if (!c.mode || c.mode === 'requester') return `${full}, and robots cannot take from it${fills}${own}put a passive-provider-chest in its place`;
  if (!c.robots) return `${full}, and no robots reach it${fills}cover it with a roboport`;
  return `${full}; robots can take from it and nobody asks for more${fills}${limit ? 'raise the limit with limit_chest' : 'add storage'}`;
}

/** One line per cause: how many machines, where, and the one thing to mend. */
export function stopLines(r: Stops): string[] {
  return r.stops.map((g) => {
    const kinds = [...new Set(g.machines.map((m) => m.name))].map((n) => `${g.machines.filter((m) => m.name === n).length} ${n}`).join(' and ');
    const who = `Stopped: ${kinds} (${g.machines.slice(0, 3).map(at).join(' ')}${g.machines.length > 3 ? ' and more' : ''}) ${g.full ? 'full of' : 'without'} ${g.item}. `;
    const t = g.at;
    if (t.k === 'chest') return `${who}Cause: what they make ends in ${chestText(t, g.item)}`;
    if (t.k === 'off') return `${who}Cause: their belt ends at ${at(t)} in nothing: no inserter takes ${g.item} from it`;
    if (t.k === 'dry') return `${who}Cause: nothing puts ${g.item} on their belt, which starts at ${at(t)}`;
    if (t.k === 'drill') return `${who}Cause: the ${t.name} at ${at(t)} that digs it for their belt stands: it has ${t.status === 'no_fuel' ? 'no fuel' : 'no power'}`;
    const mend = t.item && t.why.k === 'filter' && !t.why.wired ? `: set_filter ${t.item} on it` : '';
    return `${who}Cause: the ${t.name} at ${at(t)} that ${g.full ? 'takes it from' : 'feeds'} their belt stands: ${whyText(t.why, t.item ? [t.item] : [])}${mend}`;
  });
}
