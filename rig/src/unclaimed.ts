// Unclaimed items, read only: landed cargo pods that still hold something, and items lying on the ground. A pod counts when it stands
// on the screen, or when the game itself shows its alert "Unclaimed items waiting in drop pods" (a minute after it landed; the icon at
// the bottom of the screen and on the map). What a pod holds is not read here: a player sees that only by pointing at it (Looks.at).
import type { Bridge } from './bridge.ts';
import { CHARTED, query, type Box, type Pos } from './senses.ts';

/** The entity type of a container that is gone once it is emptied. */
export const POD_TYPE = 'temporary-container';
/** Items on the ground are told in squares of this size. */
const SQUARE = 8;

/** onScreen: it can be pointed at now; else only its alert is known. */
export type Pod = Pos & { name: string; onScreen: boolean };
/** Items of one kind near one place, and where one of them lies. */
export type Ground = Pos & { item: string; count: number };
export type Unclaimed = { surface: string; pods: Pod[]; ground: Ground[] };

export const UNCLAIMED = `local P = game.get_player(A.player)
${CHARTED}
local surf = P.physical_surface
local pods, seen, ground, by = {}, {}, {}, {}
local function pod(e, on)
  local k = e.name .. ' ' .. e.position.x .. ' ' .. e.position.y
  if seen[k] then return end
  seen[k] = true
  pods[#pods + 1] = {name = e.name, x = e.position.x, y = e.position.y, onScreen = on}
end
if A.box and P.surface == surf then
  local l, r = A.box.left_top, A.box.right_bottom
  local area = {{l.x, l.y}, {r.x, r.y}}
  for _, e in ipairs(surf.find_entities_filtered{area = area, type = A.pod}) do
    if shown(e) and (e.force == P.force or e.force.name == 'neutral') then pod(e, true) end
  end
  for _, e in ipairs(surf.find_entities_filtered{area = area, type = 'item-entity'}) do
    local s, x, y = e.stack, e.position.x, e.position.y
    if s and s.valid_for_read and P.force.is_chunk_visible(surf, chunk(x, y)) then
      local k = s.name .. ' ' .. math.floor(x / A.square) .. ' ' .. math.floor(y / A.square)
      local g = by[k]
      if g then g.count = g.count + s.count
      else g = {item = s.name, count = s.count, x = x, y = y} by[k] = g ground[#ground + 1] = g end
    end
  end
end
local mine = P.get_alerts{}[surf.index] or {}
for _, a in pairs(mine[defines.alert_type.unclaimed_cargo] or {}) do
  local e = a.target
  if e and e.valid and e.type == A.pod then pod(e, false) end
end
return helpers.table_to_json{surface = surf.name, pods = pods, ground = ground}`;

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []); // an empty Lua table arrives as {}

/** box: what the game view shows now; without it (the map is open) only the alerts count. */
export async function readUnclaimed(b: Bridge, player: string, box?: Box): Promise<Unclaimed> {
  const r = await query(b, UNCLAIMED, { player, box, pod: POD_TYPE, square: SQUARE });
  return { surface: String(r.surface), pods: list<Pod>(r.pods), ground: list<Ground>(r.ground) };
}
