// Belts that stand because their last tiles hold items nobody there takes: one read-only look at the belt ends on visible
// ground (items on belts, the machines the inserters there feed and whether they wait, what a hover shows) and the pure judge of it.
import type { Bridge } from './bridge.ts';
import { CHARTED, query } from './senses.ts';

type Pos = { x: number; y: number };
/** takes: what of the items lying here the machine behind this inserter accepts; 'any' for chests and other belts. */
/** takes is what it accepts at all, lacks what it is short of now (not told: all of takes); here: what lies on the inserter's pickup tile;
 *  only: every inserter that feeds this machine picks from this line. */
export type Taker = Pos & { name: string; takes: string[] | 'any'; waiting: boolean; lacks?: string[]; here?: string[]; only?: boolean };
/** A drill or inserter upstream that drops items on this line; to: where an inserter drops. */
export type Source = Pos & { name: string; from?: string; to?: Pos; items: string[] };
/** A belt end: tail is the run of tiles with items, the end tile first; lanes (left, right) only while the two lanes stay the same ones.
 *  takers: of the whole line. whole false: the line could not be followed to its start or not all its takers are known. dead: nothing lies ahead. */
export type End = { tail: (Pos & { items: string[]; lanes?: [string[], string[]] })[]; takers: Taker[]; sources: Source[]; whole?: boolean; dead?: boolean };
export type Jam = { at: Pos; from: Pos; foreign: string[]; waiting: Taker[]; sources: Source[] };

/** A foreign item this many tiles from the end or nearer stands at the end of the lane. */
export const FRONT = 3;

/** Short of something, and nothing it is short of lies where its inserter picks up. */
const starved = (t: Taker) => t.waiting && !(t.here ?? []).some((i) => needs(t).includes(i));
const needs = (t: Taker) => (t.lacks?.length ? t.lacks : (t.takes as string[]));

/** An item some taker wants, standing at the end of a lane where every waiting machine is short of another one that can only come on
 *  that lane: the item, and the last tile of the lane that holds it. Undefined whenever a healthy two-item belt could look the same. */
function wrongLane(e: End, waiting: Taker[], lane: 0 | 1): { item: string; last: number } | undefined {
  if (!e.dead || !waiting.length) return undefined;
  const on = (l: 0 | 1) => e.tail.map((t) => t.lanes?.[l] ?? []);
  const mine = on(lane), other = on(lane ? 0 : 1);
  const front = mine.findIndex((i) => i.length);
  if (front < 0 || front >= FRONT || mine[front]!.length !== 1) return undefined;
  const a = mine[front]![0]!;
  // somebody can still use it up: one that lacks it, or one that takes it and is not starving
  if (e.takers.some((t) => t.lacks?.includes(a) || ((t.takes as string[]).includes(a) && !waiting.includes(t)))) return undefined;
  // only what is seen lying behind on this lane: an item may also come by hand or drill on the other one
  const comesHere = (b: string) => !other.some((i) => i.includes(b)) && mine.slice(front + 1).some((i) => i.includes(b));
  if (!waiting.every((t) => t.only && t.lacks?.length && !t.lacks.includes(a) && t.lacks.some(comesHere))) return undefined;
  let last = front;
  mine.forEach((i, k) => { if (i.includes(a)) last = k; });
  return { item: a, last };
}

/** The most tiles of a standing run that are read. */
const MAX_TAIL = 30;
const tile = (p: Pos) => `${Math.floor(p.x)},${Math.floor(p.y)}`;
/** What waits in the chests that an inserter empties onto a lane that is full from the end up to where it drops: it cannot come. */
function inChests(e: End, lane: string[][], front: number): string[] {
  const gap = lane.findIndex((i, k) => k >= front && !i.length), full = gap < 0 ? lane.length : gap;
  const run = new Set(e.tail.slice(0, full).map(tile));
  return e.sources.filter((s) => /chest$/.test(s.from ?? '') && s.to && (full >= MAX_TAIL || run.has(tile(s.to)))).flatMap((s) => s.items);
}

/** An item nobody takes, at the end of a lane, with something a waiting machine needs held behind it on that same lane or in a chest
 *  that is emptied onto it: the items and the last tile of the lane that holds one. Tiles whose lanes are not told hold nothing here. */
function inTheWay(e: End, waiting: Taker[], taken: Set<string>, lane: 0 | 1): { items: string[]; last: number } | undefined {
  const mine = e.tail.map((t) => t.lanes?.[lane] ?? []);
  const foreign = mine.map((i) => i.filter((x) => !taken.has(x)));
  const front = foreign.slice(0, FRONT).findIndex((i) => i.length);
  const behind = [...mine.slice(front + 1).flat(), ...(front < 0 ? [] : inChests(e, mine, front))];
  if (front < 0 || !waiting.some((t) => needs(t).some((b) => behind.includes(b)))) return undefined;
  return { items: foreign.flat(), last: foreign.reduce((last, i, k) => (i.length ? k : last), front) };
}

/** Blocked: on one lane an item nobody on the whole line takes (or a wanted one on the wrong lane) stands at the end and keeps back
 *  what a machine fed from the line starves for. An end that feeds nothing is a stub; a line not known whole is not judged. */
export function judge(ends: End[]): Jam[] {
  const out: Jam[] = [];
  for (const e of ends) {
    if (e.whole === false || !e.tail.length || !e.takers.length || e.takers.some((t) => t.takes === 'any')) continue;
    const taken = new Set(e.takers.flatMap((t) => t.takes as string[]));
    const waiting = e.takers.filter(starved);
    if (!waiting.length) continue;
    const jams = ([0, 1] as const).flatMap((l) => {
      const way = inTheWay(e, waiting, taken, l), wrong = wrongLane(e, waiting, l);
      return [...(way ? [way] : []), ...(wrong ? [{ items: [wrong.item], last: wrong.last }] : [])];
    });
    if (!jams.length) continue;
    const foreign = [...new Set(jams.flatMap((j) => j.items))].sort();
    // only the stretch that holds foreign items is lifted
    const last = Math.max(...jams.map((j) => j.last));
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
-- whole: false when a belt on the way is not seen or the line is longer than cap
local function walk(from, side, cap)
  local got, l, k, whole = {}, {}, 1, true
  for _, e in ipairs(from) do got[e.unit_number] = true l[#l + 1] = e end
  while l[k] and #l <= cap do
    local e = l[k]
    for _, n in ipairs(e.belt_neighbours[side]) do if n.type ~= 'entity-ghost' and not seen(n) then whole = false end end
    local u = e.type == 'underground-belt' and e.underground_belt_neighbour
    if u and not seen(u) then whole = false end
    for _, n in ipairs(step(e, side)) do if not got[n.unit_number] then got[n.unit_number] = true l[#l + 1] = n end end
    k = k + 1
  end
  return l, whole and #l <= cap
end
local function lanesOf(e) local l = {{}, {}}
  for i = 1, e.get_max_transport_line_index() do for _, c in ipairs(e.get_transport_line(i).get_contents()) do l[(i - 1) % 2 + 1][c.name] = true end end
  return {names(l[1]), names(l[2])} end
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
    local r = d.get_recipe()
    if not r and d.type == 'furnace' then local prev = d.previous_recipe r = prev and prototypes.recipe[type(prev.name) == 'string' and prev.name or prev.name.name] end
    if not r then return nil end -- nobody knows what it will take
    known = true
    for _, i in ipairs(r.ingredients) do set[i.name] = true end
  elseif d.type == 'lab' then known = true for _, n in ipairs(items) do if n:find('science%-pack$') then set[n] = true end end
  elseif d.type:find('turret') then known = true for _, n in ipairs(items) do if prototypes.item[n].type == 'ammo' then set[n] = true end end end
  if not known then return 'any' end
  return names(set)
end
-- what it is short of now, as its window shows: ingredients below the recipe's amount, an empty fuel slot
local function lacks(d, items)
  local set = {}
  local fuel = d.get_fuel_inventory and d.get_fuel_inventory()
  if d.prototype.burner_prototype and fuel and fuel.get_item_count() < 5 then
    for _, n in ipairs(items) do for _, c in pairs(prototypes.item[n].fuel_categories or {}) do if d.prototype.burner_prototype.fuel_categories[c] then set[n] = true end end end end
  if d.type == 'assembling-machine' or d.type == 'furnace' or d.type == 'rocket-silo' then
    local r = d.get_recipe()
    if not r and d.type == 'furnace' then local prev = d.previous_recipe r = prev and prototypes.recipe[type(prev.name) == 'string' and prev.name or prev.name.name] end
    local input = d.get_inventory(defines.inventory.crafter_input)
    if r and input then for _, i in ipairs(r.ingredients) do if i.type == 'item' and input.get_item_count(i.name) < i.amount then set[i.name] = true end end end
  end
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
-- A.budget belts a read, a walked line counted by its length; the next read goes on at next
local belts = s.find_entities_filtered{type = kinds, force = P.force}
local at, work = A.from, 0
while belts[at] and work < A.budget do
  local last = belts[at]
  at, work = at + 1, work + 1
  if seen(last) and isEnd(last) and next(contents(last, {})) then
    local tail, run, all, e, got, straight = {}, {}, {}, last, {}, true
    while e and #tail < 30 and not got[e.unit_number] do
      got[e.unit_number] = true
      local here = contents(e, {})
      if not next(here) then break end
      for n in pairs(here) do all[n] = true end
      if e.type == 'splitter' then straight = false end
      tail[#tail + 1] = {x = e.position.x, y = e.position.y, items = names(here), lanes = straight and lanesOf(e) or nil}
      run[#run + 1] = e
      local back = step(e, 'inputs')
      -- a side-load mixes the lanes: past one, which lane is which is not told
      if #e.belt_neighbours.inputs > 1 then straight = false end
      local nxt = back[1]
      for _, n in ipairs(back) do if n.direction == e.direction then nxt = n end end
      e = nxt
    end
    -- takers: on the standing run, and, for an end into the side of a line, along that line
    local up, whole = walk({last}, 'inputs', 400)
    local after = {}
    if #last.belt_neighbours.outputs > 0 then
      local more
      after, more = walk(step(last, 'outputs'), 'outputs', 400)
      whole = whole and more
    end
    local reach = {} for _, x in ipairs(up) do reach[#reach + 1] = x end for _, x in ipairs(after) do reach[#reach + 1] = x end
    -- the other branches behind a splitter: their machines want the items too, but this end does not starve them
    local mine, splits = tileSet(reach), {}
    for _, x in ipairs(up) do if x.type == 'splitter' then splits[#splits + 1] = x end end
    if #splits > 0 then
      local branches, more = walk(splits, 'outputs', 400)
      whole = whole and more
      for _, x in ipairs(branches) do reach[#reach + 1] = x end
    end
    work = work + #reach
    for _, x in ipairs(reach) do contents(x, all) end
    -- who puts onto the line; what a chest among them holds may be just what a machine here waits for
    local upon, sources = tileSet(up), {}
    for _, i in ipairs(s.find_entities_filtered{type = 'inserter', area = box(up)}) do
      local m = seen(i) and upon[key(i.drop_position)] and i.pickup_target
      if m and shown(m) then
        sources[#sources + 1] = {name = i.name, x = i.position.x, y = i.position.y, from = m.name, to = {x = i.drop_position.x, y = i.drop_position.y}, items = names(products(m, {}))}
        if m.type == 'container' or m.type == 'logistic-container' then products(m, all) end
      end
    end
    local items = names(all)
    local on, takers = tileSet(reach), {}
    for _, i in ipairs(s.find_entities_filtered{type = 'inserter', area = box(reach)}) do
      if i.type ~= 'entity-ghost' and on[key(i.pickup_position)] then
        local d = seen(i) and i.drop_target
        if not d or not shown(d) then whole = false else
          local only = true
          local b = d.bounding_box
          for _, f in ipairs(s.find_entities_filtered{type = 'inserter', area = {{b.left_top.x - 3, b.left_top.y - 3}, {b.right_bottom.x + 3, b.right_bottom.y + 3}}}) do
            if f.drop_target == d and not on[key(f.pickup_position)] then only = false end
          end
          local here = {}
          for _, belt in ipairs(s.find_entities_filtered{type = kinds, position = i.pickup_position}) do contents(belt, here) end
          local t = takes(d, items)
          if not t then whole = false else
            takers[#takers + 1] = {name = d.name, x = d.position.x, y = d.position.y, takes = t, lacks = lacks(d, items), here = names(here), only = only, waiting = mine[key(i.pickup_position)] == true and waits(i, d)}
          end
        end
      end
    end
    if #takers > 0 then
      for _, d in ipairs(s.find_entities_filtered{type = 'mining-drill', area = box(up)}) do
        if seen(d) and d.mining_target and upon[key(d.drop_position)] then sources[#sources + 1] = {name = d.name, x = d.position.x, y = d.position.y, items = {d.mining_target.name}} end
      end
      ends[#ends + 1] = {tail = tail, takers = takers, sources = sources, whole = whole, dead = #last.belt_neighbours.outputs == 0}
    end
  end
end
return helpers.table_to_json{ends = ends, next = belts[at] and at or nil}`;

/** The most belt ends one look judges. */
const MAX_ENDS = 80;
/** Belts gone through in one read, so that no read holds the picture longer than 30 ms. */
const BUDGET = 400;
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []); // an empty Lua table comes as {}

/** The belt ends with standing items that feed something, on ground this player can see now. Read a few belt lines at a time. */
export async function beltEnds(b: Bridge, player: string): Promise<End[]> {
  const ends: any[] = [];
  for (let from: number | undefined = 1; from && ends.length < MAX_ENDS;) {
    const r: any = await query(b, JUNK, { player, from, budget: BUDGET });
    if (!r || !('ends' in r)) throw new Error('the belt end read gave nothing');
    ends.push(...list<any>(r.ends));
    from = r.next;
  }
  return ends.slice(0, MAX_ENDS).map((e) => ({
    whole: e.whole === true, dead: e.dead === true,
    tail: list<any>(e.tail).map((t) => ({ ...t, items: list<string>(t.items), ...(t.lanes ? { lanes: [list<string>(t.lanes[0]), list<string>(t.lanes[1])] as [string[], string[]] } : {}) })),
    takers: list<any>(e.takers).map((t) => ({ ...t, takes: t.takes === 'any' ? 'any' : list<string>(t.takes), lacks: list<string>(t.lacks), here: list<string>(t.here) })),
    sources: list<any>(e.sources).map((s) => ({ ...s, items: list<string>(s.items) })),
  }));
}
