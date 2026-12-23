// Belts that stand because their last tiles hold items nobody there takes: one read-only look at the belt ends on visible
// ground (items on belts, the machines the inserters there feed and whether they wait, what a hover shows) and the pure judge of it.
import type { Bridge } from './bridge.ts';
import { CHARTED, query } from './senses.ts';

type Pos = { x: number; y: number };
/** takes: what of the items lying here the machine behind this inserter accepts; 'any' for chests and other belts. */
export type Taker = Pos & { name: string; takes: string[] | 'any'; waiting: boolean };
/** A drill or inserter upstream that drops items on this line. */
export type Source = Pos & { name: string; from?: string; items: string[] };
/** A belt end: tail is the run of tiles with items, the end tile first. */
export type End = { tail: (Pos & { items: string[] })[]; takers: Taker[]; sources: Source[] };
export type Jam = { at: Pos; from: Pos; foreign: string[]; waiting: Taker[]; sources: Source[] };

/** A foreign item this many tiles from the end or nearer stands at the end of the lane. */
export const FRONT = 3;

/** Blocked: an item nobody downstream takes stands at the end, and a machine fed from there waits. An end that feeds nothing is a stub. */
export function judge(ends: End[]): Jam[] {
  const out: Jam[] = [];
  for (const e of ends) {
    if (!e.tail.length || !e.takers.length || e.takers.some((t) => t.takes === 'any')) continue;
    const taken = new Set(e.takers.flatMap((t) => t.takes as string[]));
    const foreignOn = (t: End['tail'][number]) => t.items.filter((i) => !taken.has(i));
    const waiting = e.takers.filter((t) => t.waiting);
    if (!waiting.length || !e.tail.slice(0, FRONT).some((t) => foreignOn(t).length)) continue;
    const foreign = [...new Set(e.tail.flatMap(foreignOn))].sort();
    // only the stretch that holds foreign items is lifted
    let last = 0;
    e.tail.forEach((t, k) => { if (foreignOn(t).length) last = k; });
    const at = e.tail[0]!, from = e.tail[last]!;
    out.push({ at: { x: at.x, y: at.y }, from: { x: from.x, y: from.y }, foreign, waiting, sources: e.sources.filter((s) => s.items.some((i) => foreign.includes(i))) });
  }
  return out;
}

const place = (p: Pos) => `${p.x}, ${p.y}`;
export const sourceText = (s: Source[]) =>
  s.length ? s.slice(0, 3).map((x) => `the ${x.name} at ${place(x)}${x.from ? ` (from ${x.from})` : ''}`).join(' and ') : 'somewhere not seen';

export const JUNK = `local P = game.get_player(A.player)
` + CHARTED + `local s = P.surface
local kinds = {'transport-belt', 'underground-belt', 'splitter'}
local STATUS = {} for k, v in pairs(defines.entity_status) do STATUS[v] = k end
local WAITS = {no_fuel = true, no_ingredients = true, item_ingredient_shortage = true, missing_science_packs = true}
local function seen(e) local p = e.position return e.type ~= 'entity-ghost' and shown(e) and P.force.is_chunk_visible(s, {math.floor(p.x / 32), math.floor(p.y / 32)}) end
local function tilesOf(e) local b, l = e.bounding_box, {}
  for x = math.floor(b.left_top.x + 0.1), math.ceil(b.right_bottom.x - 0.1) - 1 do for y = math.floor(b.left_top.y + 0.1), math.ceil(b.right_bottom.y - 0.1) - 1 do l[#l + 1] = x .. ',' .. y end end
  return l end
local function key(p) return math.floor(p.x) .. ',' .. math.floor(p.y) end
local function contents(e, into) for i = 1, e.get_max_transport_line_index() do for _, c in ipairs(e.get_transport_line(i).get_contents()) do into[c.name] = true end end return into end
local function names(set) local l = {} for n in pairs(set) do l[#l + 1] = n end table.sort(l) return l end
local function step(e, side)
  local l = {}
  for _, n in ipairs(e.belt_neighbours[side]) do if seen(n) then l[#l + 1] = n end end
  if e.type == 'underground-belt' and e.underground_belt_neighbour and (e.belt_to_ground_type == 'input') == (side == 'outputs') and seen(e.underground_belt_neighbour) then l[#l + 1] = e.underground_belt_neighbour end
  return l
end
local function walk(from, side, cap)
  local got, l, k = {}, {}, 1
  for _, e in ipairs(from) do got[e.unit_number] = true l[#l + 1] = e end
  while l[k] and k < cap do
    for _, n in ipairs(step(l[k], side)) do if not got[n.unit_number] then got[n.unit_number] = true l[#l + 1] = n end end
    k = k + 1
  end
  return l
end
local function isEnd(e)
  if e.type == 'underground-belt' and e.belt_to_ground_type == 'input' then return false end
  local out = e.belt_neighbours.outputs
  if #out == 0 then return true end
  local t = out[1]
  if #out > 1 or (e.direction - t.direction) % 8 ~= 4 then return false end
  return t.type ~= 'transport-belt' or t.belt_shape == 'straight' -- into the side of a line, not round a corner
end
local function takes(d, items)
  if d.type == 'container' or d.type == 'logistic-container' or d.type:find('belt') or d.type == 'splitter' then return 'any' end
  local set, known = {}, false
  local burner = d.prototype.burner_prototype
  if burner then known = true for _, n in ipairs(items) do for _, c in pairs(prototypes.item[n].fuel_categories or {}) do if burner.fuel_categories[c] then set[n] = true end end end end
  if d.type == 'assembling-machine' or d.type == 'rocket-silo' or d.type == 'furnace' then
    known = true
    local r = d.get_recipe()
    if not r and d.type == 'furnace' then local prev = d.previous_recipe r = prev and prototypes.recipe[type(prev.name) == 'string' and prev.name or prev.name.name] end
    if r then for _, i in ipairs(r.ingredients) do set[i.name] = true end
    elseif d.type == 'furnace' then for _, n in ipairs(items) do if n:find('-ore$') or n:find('-plate$') or n == 'stone' then set[n] = true end end end
  elseif d.type == 'lab' then known = true for _, n in ipairs(items) do if n:find('science%-pack$') then set[n] = true end end
  elseif d.type:find('turret') then known = true for _, n in ipairs(items) do if prototypes.item[n].type == 'ammo' then set[n] = true end end end
  if not known then return 'any' end
  return names(set)
end
local function waits(i, d)
  if WAITS[STATUS[d.status]] then return true end
  -- a hand-fed burner: its inserter finds nothing to bring and the slot runs low
  local fuel = d.get_fuel_inventory and d.get_fuel_inventory()
  return fuel ~= nil and STATUS[i.status] == 'waiting_for_source_items' and fuel.get_item_count() < 5
end
local function box(l) local a
  for _, e in ipairs(l) do local p = e.position a = a or {p.x, p.y, p.x, p.y} a = {math.min(a[1], p.x), math.min(a[2], p.y), math.max(a[3], p.x), math.max(a[4], p.y)} end
  return {{a[1] - 4, a[2] - 4}, {a[3] + 4, a[4] + 4}} end
local function tileSet(l) local t = {} for _, e in ipairs(l) do for _, k in ipairs(tilesOf(e)) do t[k] = true end end return t end
local function products(m, into)
  if m.type == 'container' or m.type == 'logistic-container' then for _, c in ipairs(m.get_inventory(defines.inventory.chest).get_contents()) do into[c.name] = true end
  elseif m.type == 'furnace' or m.type == 'assembling-machine' then
    local r = m.get_recipe()
    if not r and m.type == 'furnace' then local prev = m.previous_recipe r = prev and prototypes.recipe[type(prev.name) == 'string' and prev.name or prev.name.name] end
    if r then for _, p in ipairs(r.products) do into[p.name] = true end end
    local out = m.get_output_inventory() if out then for _, c in ipairs(out.get_contents()) do into[c.name] = true end end
  elseif m.type:find('belt') or m.type == 'splitter' then contents(m, into) end
  return into
end
local ends = {}
for _, last in ipairs(s.find_entities_filtered{type = kinds, force = P.force}) do
  if #ends < A.max and seen(last) and isEnd(last) and next(contents(last, {})) then
    local tail, run, all, e, got = {}, {}, {}, last, {}
    while e and #tail < 30 and not got[e.unit_number] do
      got[e.unit_number] = true
      local here = contents(e, {})
      if not next(here) then break end
      for n in pairs(here) do all[n] = true end
      tail[#tail + 1] = {x = e.position.x, y = e.position.y, items = names(here)}
      run[#run + 1] = e
      local back = step(e, 'inputs')
      local nxt = back[1]
      for _, n in ipairs(back) do if n.direction == e.direction then nxt = n end end
      e = nxt
    end
    local items = names(all)
    -- takers: on the standing run, and, for an end into the side of a line, along that line
    local after = #last.belt_neighbours.outputs > 0 and walk(step(last, 'outputs'), 'outputs', 200) or {}
    local reach = {} for _, x in ipairs(run) do reach[#reach + 1] = x end for _, x in ipairs(after) do reach[#reach + 1] = x end
    local on, takers = tileSet(reach), {}
    for _, i in ipairs(s.find_entities_filtered{type = 'inserter', area = box(reach)}) do
      local d = seen(i) and on[key(i.pickup_position)] and i.drop_target
      if d and shown(d) then takers[#takers + 1] = {name = d.name, x = d.position.x, y = d.position.y, takes = takes(d, items), waiting = waits(i, d)} end
    end
    if #takers > 0 then
      local up = walk({last}, 'inputs', 600)
      local upon, sources = tileSet(up), {}
      for _, i in ipairs(s.find_entities_filtered{type = 'inserter', area = box(up)}) do
        local m = seen(i) and upon[key(i.drop_position)] and i.pickup_target
        if m and shown(m) then sources[#sources + 1] = {name = i.name, x = i.position.x, y = i.position.y, from = m.name, items = names(products(m, {}))} end
      end
      for _, d in ipairs(s.find_entities_filtered{type = 'mining-drill', area = box(up)}) do
        if seen(d) and d.mining_target and upon[key(d.drop_position)] then sources[#sources + 1] = {name = d.name, x = d.position.x, y = d.position.y, items = {d.mining_target.name}} end
      end
      ends[#ends + 1] = {tail = tail, takers = takers, sources = sources}
    end
  end
end
return helpers.table_to_json{ends = ends}`;

/** The most belt ends one read judges. */
const MAX_ENDS = 80;
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []); // an empty Lua table comes as {}

/** The belt ends with standing items that feed something, on ground this player can see now. */
export async function beltEnds(b: Bridge, player: string): Promise<End[]> {
  const r = await query(b, JUNK, { player, max: MAX_ENDS });
  if (!r || !('ends' in r)) throw new Error('the belt end read gave nothing');
  return list<any>(r.ends).map((e) => ({
    tail: list<any>(e.tail).map((t) => ({ ...t, items: list<string>(t.items) })),
    takers: list<any>(e.takers).map((t) => ({ ...t, takes: t.takes === 'any' ? 'any' : list<string>(t.takes) })),
    sources: list<any>(e.sources).map((s) => ({ ...s, items: list<string>(s.items) })),
  }));
}
