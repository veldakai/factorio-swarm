// What an attack took, read only: the "destroyed" alerts this player has, where it is being attacked now, and what stands at
// places it was asked about that are on its screen. A ghost the game left at a destroyed place gives the way it faced.
import type { Bridge } from './bridge.ts';
import { MAX_HALF } from './combat.ts';
import { query, type Pos } from './senses.ts';

/** How many destroyed alerts are read, newest first, and how many places are looked at per read. */
export const MAX_LOST = 200;
export const MAX_PLACES = 200;
/** A building this near a place (tiles) is one a turret or wall there can stand for. */
export const ANCHOR_TILES = 40;

/** A thing as the screen (or its alert and ghost) shows it. direction: the game's 0, 4, 8, 12. */
export type Shown = Pos & { name: string; direction?: number; recipe?: string; underground?: 'input' | 'output' };
export type Lost = Shown & { kind: string; tick: number };
/** A place asked about that is on screen: whether that thing stands there, and the belts (of a pipe: the pipes) beside it. */
export type Place = Pos & { name: string; stands: boolean; /** Another building stands there now. */ taken?: boolean; /** An own building on screen within ANCHOR_TILES, not defence and not a pole. */ anchor?: Shown; ends: Shown[] };
export type LossRead = { tick: number; /** The surface the body is on: what the read tells is all of it. */ surface?: string; position: Pos; lost: Lost[]; /** Under attack or enemies on screen. */ hot: Pos[]; places: Place[] };

const LOSSES = `local P = game.get_player(A.player)
-- The alerts are of the surface the body is on; with a platform or another planet in view nothing on the screen is of it.
local surf, here = P.physical_surface, P.surface == P.physical_surface
local o = here and P.position or P.physical_position
local out = {tick = game.tick, surface = surf.name, position = o, lost = {}, hot = {}, places = {}}
local mine = P.get_alerts{}[surf.index] or {}
local function visible(x, y) return P.force.is_chunk_visible(surf, {math.floor(x / 32), math.floor(y / 32)}) end
local function facts(e, into)
  into.direction = e.direction
  local t = e.type == 'entity-ghost' and e.ghost_type or e.type
  if t == 'underground-belt' then into.underground = e.belt_to_ground_type end
  if t == 'assembling-machine' then local r = e.get_recipe(); if r then into.recipe = r.name end end
  return into
end
local all = {}
for _, a in pairs(mine[defines.alert_type.entity_destroyed] or {}) do
  local okp, p = pcall(function() return a.position or a.target.position end)
  local okn, proto = pcall(function() return a.prototype or a.target.prototype end)
  if okp and p and okn and proto then all[#all+1] = {name = proto.name, kind = proto.type, x = p.x or p[1], y = p.y or p[2], tick = a.tick} end
end
table.sort(all, function(a, b) return a.tick > b.tick end)
for i = 1, math.min(#all, A.maxLost) do
  local l = all[i]
  if visible(l.x, l.y) then
    for _, g in ipairs(surf.find_entities_filtered{position = {l.x, l.y}, type = 'entity-ghost', force = P.force}) do
      if g.ghost_name == l.name then facts(g, l) end
    end
  end
  out.lost[i] = l
end
for _, a in pairs(mine[defines.alert_type.entity_under_attack] or {}) do
  local okp, p = pcall(function() return a.position or a.target.position end)
  if okp and p and #out.hot < 40 then out.hot[#out.hot+1] = {x = p.x or p[1], y = p.y or p[2]} end
end
local ppt = 32 * P.zoom * P.display_density_scale
local hw = math.min(P.display_resolution.width / ppt / 2, A.half.x)
local hh = math.min(P.display_resolution.height / ppt / 2, A.half.y)
local function seen(x, y) return here and x >= o.x - hw and x <= o.x + hw and y >= o.y - hh and y <= o.y + hh and visible(x, y) end
for _, e in ipairs(surf.find_entities_filtered{area = {{o.x - hw, o.y - hh}, {o.x + hw, o.y + hh}}, force = 'enemy', type = {'unit', 'spider-unit'}}) do
  local p = e.position
  if #out.hot < 80 and seen(p.x, p.y) then out.hot[#out.hot+1] = {x = p.x, y = p.y} end
end
local loose = {['entity-ghost'] = true, ['tile-ghost'] = true, character = true, car = true, ['spider-vehicle'] = true, ['combat-robot'] = true, ['construction-robot'] = true, ['logistic-robot'] = true, ['item-entity'] = true, corpse = true, ['character-corpse'] = true, unit = true, ['spider-unit'] = true, ['segmented-unit'] = true, segment = true}
local anchors = {}
for _, e in ipairs(surf.find_entities_filtered{area = {{o.x - hw, o.y - hh}, {o.x + hw, o.y + hh}}, force = P.force, type = {'mining-drill', 'furnace', 'assembling-machine', 'boiler', 'generator', 'offshore-pump', 'pump', 'lab', 'container', 'logistic-container', 'radar', 'solar-panel', 'accumulator', 'rocket-silo', 'transport-belt', 'underground-belt', 'splitter', 'inserter'}}) do
  local p = e.position
  if seen(p.x, p.y) then anchors[#anchors+1] = {name = e.name, x = p.x, y = p.y} end
end
for _, w in ipairs(A.places) do
  if seen(w.x, w.y) then
    local r = {name = w.name, x = w.x, y = w.y, stands = surf.count_entities_filtered{position = {w.x, w.y}, name = w.name, force = P.force} > 0, ends = {}}
    if not r.stands then
      for _, e in ipairs(surf.find_entities_filtered{position = {w.x, w.y}, force = P.force}) do
        if not loose[e.type] then r.taken = true end
      end
    end
    local beside = string.sub(w.name, 1, 4) == 'pipe' and {'pipe', 'pipe-to-ground'} or {'transport-belt', 'underground-belt', 'splitter'}
    for _, d in ipairs({{0, -1}, {1, 0}, {0, 1}, {-1, 0}}) do
      for _, e in ipairs(surf.find_entities_filtered{position = {w.x + d[1], w.y + d[2]}, type = beside, force = P.force}) do
        local f = facts(e, {name = e.name, x = e.position.x, y = e.position.y})
        if e.type == 'pipe' then f.direction = nil end
        r.ends[#r.ends+1] = f
      end
    end
    for _, a in ipairs(anchors) do
      if (a.x - w.x) ^ 2 + (a.y - w.y) ^ 2 <= A.near * A.near then r.anchor = a break end
    end
    out.places[#out.places+1] = r
  end
end
return helpers.table_to_json(out)`;

/** places: what to look at if it is on screen. */
export async function readLosses(b: Bridge, player: string, places: (Pos & { name: string })[]): Promise<LossRead> {
  const r = await query(b, LOSSES, { player, places: places.slice(0, MAX_PLACES).map(({ name, x, y }) => ({ name, x, y })), maxLost: MAX_LOST, half: MAX_HALF, near: ANCHOR_TILES });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []); // an empty Lua table arrives as {}
  return { tick: r.tick, surface: r.surface, position: r.position, lost: list<Lost>(r.lost), hot: list<Pos>(r.hot), places: list<Place>(r.places).map((p) => ({ ...p, ends: list<Shown>(p.ends) })) };
}
