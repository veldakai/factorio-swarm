// Which chunks the force sees now (radar, roboport, turret, player). A file of its own: looks.ts and the laser tool both need it, and the laser tool leads back to looks.ts.
import { query, type Pos } from './senses.ts';

export const STRIKE_DIM = `local P = game.get_player(A.player)
local o = {}
for i, c in ipairs(A.chunks) do if not P.force.is_chunk_visible(P.surface, {c.x, c.y}) then o[#o+1] = i end end
return helpers.table_to_json(o)`;
/** Those of the chunks that are not in sight now. */
export const readStrikeDim = async (h: { bridge: Parameters<typeof query>[0]; name: string }, chunks: Pos[]): Promise<Pos[]> => {
  const r = await query(h.bridge, STRIKE_DIM, { player: h.name, chunks });
  return (Array.isArray(r) ? r as number[] : []).map((i) => chunks[i - 1]!);
};
