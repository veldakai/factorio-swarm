// The ghosts of poles, belts and pipes on the map (what an attack destroyed leaves one), with what hangs on each: the
// machines beside a pole ghost that show no power, and the belts before and after a belt ghost. Read only, own force, charted
// land, inside the rectangle the open map showed (agent/src/ghost-sweep.ts pans there first).
import type { Bridge } from './bridge.ts';
import { query, CHARTED, type Box } from './senses.ts';

export type GapGhost = {
  name: string; type: string; x: number; y: number; direction: number;
  /** Pole ghosts: the places of machines in its supply square with no power or not connected (their warning icon). */
  dark?: string[];
  /** Belt ghosts: items on the standing belt that feeds this tile and on the one it feeds; -1: no standing belt there. */
  behind?: number; ahead?: number;
};
/** More ghosts than this are not read: that is a drawing, not a gap. */
export const MAX_GHOSTS = 1500;

export const GHOST_GAPS = `local P = game.get_player(A.player)
${CHARTED}
local S, f, bx = P.surface, P.force, A.box
local want = {['electric-pole'] = true, ['transport-belt'] = true, ['underground-belt'] = true, splitter = true, pipe = true, ['pipe-to-ground'] = true}
local belts = {'transport-belt', 'underground-belt', 'splitter'}
local function items(x, y)
  local n = S.find_entities_filtered{position = {x, y}, type = belts, force = f, limit = 1}[1]
  if not n then return -1 end
  local c = 0
  for i = 1, 2 do c = c + n.get_transport_line(i).get_item_count() end
  return c
end
local out = {}
for _, g in ipairs(S.find_entities_filtered{area = {{bx.left_top.x, bx.left_top.y}, {bx.right_bottom.x, bx.right_bottom.y}}, type = 'entity-ghost', force = f}) do
  local t, p = g.ghost_type, g.position
  if want[t] and charted(p.x, p.y) then
    local o = {name = g.ghost_name, type = t, x = p.x, y = p.y, direction = g.direction}
    if t == 'electric-pole' then
      local r = g.ghost_prototype.get_supply_area_distance()
      local dark = {}
      for _, m in ipairs(S.find_entities_filtered{area = {{p.x - r, p.y - r}, {p.x + r, p.y + r}}, force = f}) do
        if m.type ~= 'entity-ghost' and m.prototype.electric_energy_source_prototype and (not m.electric_network_id or m.status == defines.entity_status.no_power) then
          dark[#dark + 1] = m.position.x .. ',' .. m.position.y
        end
      end
      if #dark > 0 then o.dark = dark end
    elseif t == 'transport-belt' or t == 'underground-belt' then
      local d = g.direction
      local dx, dy = d == 4 and 1 or d == 12 and -1 or 0, d == 8 and 1 or d == 0 and -1 or 0
      o.behind, o.ahead = items(p.x - dx, p.y - dy), items(p.x + dx, p.y + dy)
    end
    out[#out + 1] = o
    if #out >= A.limit then break end
  end
end
return #out > 0 and helpers.table_to_json(out) or '[]'`;

export async function ghostGaps(b: Bridge, player: string, box: Box): Promise<GapGhost[]> {
  const r = await query(b, GHOST_GAPS, { player, box, limit: MAX_GHOSTS });
  return Array.isArray(r) ? r : [];
}
