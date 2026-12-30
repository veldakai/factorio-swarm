// What this player sees of rails: the rail pieces, ramps and supports of its own side in a box, and for a rail line to build the oil
// under it and what the bag holds. Read-only; only charted ground.
import { CHARTED, query } from './senses.ts';
import type { Bridge } from './bridge.ts';
import type { Box, RailPiece } from './rail-line.ts';
import type { Pos } from './senses.ts';

const LUA = `local P = game.get_player(A.player)
${CHARTED}local b = A.box
local out, unseen = {}, false
for x = math.floor(b.x1 / 32), math.floor((b.x2 - 0.5) / 32) do for y = math.floor(b.y1 / 32), math.floor((b.y2 - 0.5) / 32) do
  if not P.force.is_chunk_charted(P.surface, {x, y}) then unseen = true end
end end
for _, e in ipairs(P.surface.find_entities_filtered{area = {{b.x1, b.y1}, {b.x2, b.y2}}, force = P.force,
    type = {'straight-rail', 'half-diagonal-rail', 'curved-rail-a', 'curved-rail-b', 'rail-ramp', 'elevated-straight-rail', 'elevated-half-diagonal-rail', 'elevated-curved-rail-a', 'elevated-curved-rail-b', 'rail-support'}}) do
  local p = e.position
  if charted(p.x, p.y) then
    local layer = e.type == 'rail-ramp' and 'ramp' or e.type == 'rail-support' and 'support' or e.type:sub(1, 9) == 'elevated-' and 'elevated' or 'ground'
    out[#out + 1] = {name = e.name, x = p.x, y = p.y, direction = e.direction, layer = layer}
  end
end
return helpers.table_to_json{rails = out, uncharted = unseen}`;

const SITE = `local P = game.get_player(A.player)
${CHARTED}local oil, deep = {}, {}
local function tile(x, y) if charted(x, y) then return P.surface.get_tile(x, y).name end end
for x = A.box.x1, A.box.x2 - 1 do
  for y = A.box.y1, A.box.y2 - 1 do
    local n = tile(x, y)
    if n and n:sub(1, 3) == 'oil' then
      oil[#oil + 1] = {x = x, y = y}
      if n:find('deep', 1, true) then deep[#deep + 1] = {x = x, y = y} end
    end
  end
end
local have = {}
for _, n in ipairs({'rail', 'rail-ramp', 'rail-support'}) do have[n] = P.get_item_count(n) end
return helpers.table_to_json{oil = oil, deep = deep, have = have}`;

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []);

export async function readRails(b: Bridge, player: string, box: Box): Promise<{ rails: RailPiece[]; uncharted: boolean }> {
  const r = await query(b, LUA, { player, box });
  return { rails: list<RailPiece>(r.rails), uncharted: r.uncharted === true };
}

export type RailSite = { oil: Pos[]; deep: Pos[]; have: { rail: number; 'rail-ramp': number; 'rail-support': number } };
export async function readRailSite(b: Bridge, player: string, box: Box): Promise<RailSite> {
  const r = await query(b, SITE, { player, box });
  return { oil: list<Pos>(r.oil), deep: list<Pos>(r.deep), have: r.have };
}
