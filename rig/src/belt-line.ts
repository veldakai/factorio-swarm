// Follows a belt as a player's eye does on the map: what loads it, where it ends, and which machines take from it. Read-only, charted land only.
import type { Bridge } from './bridge.ts';
import { CHARTED, query } from './senses.ts';
import { shutSaid, SIDE_FEED, type Dir } from './build.ts';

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
local function walk(from)
  local seen, l, k = {}, {}, 1
  for _, e in ipairs(from) do if not seen[e.unit_number] and budget > 0 then seen[e.unit_number] = true budget = budget - 1 l[#l + 1] = e end end
  while l[k] do
    local e, next = l[k], {}
    for _, n in ipairs(e.belt_neighbours.outputs) do next[#next + 1] = n end
    if e.type == 'underground-belt' and e.belt_to_ground_type == 'input' and e.underground_belt_neighbour then next[#next + 1] = e.underground_belt_neighbour end
    for _, n in ipairs(next) do if budget > 0 and n.type ~= 'entity-ghost' and not seen[n.unit_number] and shown(n) then seen[n.unit_number] = true budget = budget - 1 l[#l + 1] = n end end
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
local out = {asked = true}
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
