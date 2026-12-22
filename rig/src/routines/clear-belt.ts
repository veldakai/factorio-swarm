// Clears a stretch of belt as a player does: hold the pick-up key (F) and walk along it; everything lying on it goes into the bag.
import type { Bridge } from '../bridge.ts';
import type { Player } from '../player.ts';
import { CHARTED, query } from '../senses.ts';

type Pos = { x: number; y: number };
export type ClearHands = Pick<Player, 'bridge' | 'name' | 'self' | 'walkTo' | 'key' | 'closeGui' | 'clearCursor'>;
type Load = Record<string, number>;
export type ClearResult = { ok: true; before: Load; after: Load; gained: Load; tiles: number; seconds: number } | { ok: false; reason: string; gained?: Load };
/** The longest stretch one call clears. */
export const MAX_TILES = 150;

const PATH = `local P = game.get_player(A.player)
local J = helpers.table_to_json
${CHARTED}
local s = P.surface
local kinds = {'transport-belt', 'underground-belt', 'splitter'}
local function belt(x, y) return charted(x, y) and s.find_entities_filtered{type = kinds, position = {x, y}, force = P.force, limit = 1}[1] or nil end
local a, z = belt(A.x1, A.y1), belt(A.x2, A.y2)
if not a or not z then return J{missing = not a and 'first' or 'last'} end
local from, list, k = {[a.unit_number] = 0}, {a}, 1
while list[k] and not from[z.unit_number] and k <= 600 do
  local e, next = list[k], {}
  for _, n in ipairs(e.belt_neighbours.outputs) do next[#next + 1] = n end
  if e.type == 'underground-belt' and e.belt_to_ground_type == 'input' and e.underground_belt_neighbour then next[#next + 1] = e.underground_belt_neighbour end
  for _, n in ipairs(next) do if n.type ~= 'entity-ghost' and not from[n.unit_number] and charted(n.position.x, n.position.y) then from[n.unit_number] = e list[#list + 1] = n end end
  k = k + 1
end
if not from[z.unit_number] then return J{apart = true} end
local back, load, e = {}, {}, z
while e ~= 0 do
  table.insert(back, 1, {x = e.position.x, y = e.position.y})
  for i = 1, math.min(2, e.get_max_transport_line_index()) do for _, c in pairs(e.get_transport_line(i).get_contents()) do load[c.name] = (load[c.name] or 0) + c.count end end
  e = from[e.unit_number]
end
return J{path = back, load = load}`;

type Path = { missing?: string; apart?: boolean; path?: Pos[]; load?: Load | unknown[] };
const loadOf = (l: Path['load']): Load => (l && !Array.isArray(l) ? l : {});
const readPath = (b: Bridge, player: string, a: Pos, z: Pos): Promise<Path> => query(b, PATH, { player, x1: a.x, y1: a.y, x2: z.x, y2: z.y });

/** The places where a path turns, with its end. */
export function corners(path: Pos[]): Pos[] {
  return path.filter((p, i) => {
    const a = path[i - 1], z = path[i + 1];
    return !!a && (!z || Math.sign(p.x - a.x) !== Math.sign(z.x - p.x) || Math.sign(p.y - a.y) !== Math.sign(z.y - p.y));
  });
}
const bag = (inv: { name: string; count: number }[]): Load => { const m: Load = {}; for (const i of inv) m[i.name] = (m[i.name] ?? 0) + i.count; return m; };

export async function clearBelt(h: ClearHands, a: Pos, z: Pos, opts: { maxSeconds?: number; now?: () => number } = {}): Promise<ClearResult> {
  const now = opts.now ?? Date.now, t0 = now(), left = () => (opts.maxSeconds ?? 60) * 1000 - (now() - t0);
  const first = await readPath(h.bridge, h.name, a, z);
  if (first.missing) return { ok: false, reason: `no belt on the ${first.missing} tile` };
  if (first.apart || !first.path?.length) return { ok: false, reason: 'the belt does not run from the first tile to the last: give them in the direction it runs' };
  if (first.path.length > MAX_TILES) return { ok: false, reason: `${first.path.length} tiles is too long for one call: at most ${MAX_TILES}` };
  await h.closeGui();
  await h.clearCursor();
  const start = first.path[0], had = bag((await h.self()).inventory);
  const gained = async (): Promise<Load> => { const g: Load = {}; for (const [n, c] of Object.entries(bag((await h.self()).inventory))) if (c > (had[n] ?? 0)) g[n] = c - (had[n] ?? 0); return g; };
  const there = await h.walkTo(start, 0.6, Math.max(1000, left()));
  if (!there.ok) return { ok: false, reason: `could not walk to the belt: ${there.reason}` };
  let failed: string | undefined;
  await h.key('pick-items', true);
  try {
    for (const p of corners(first.path)) {
      if (left() <= 0) { failed = 'out of time'; break; }
      const r = await h.walkTo(p, 0.5, Math.max(1000, left()));
      if (!r.ok) { failed = r.reason; break; }
    }
  } finally { await h.key('pick-items', false); }
  const got = await gained();
  if (failed) return { ok: false, reason: `stopped on the way: ${failed}`, gained: got };
  const end = await readPath(h.bridge, h.name, a, z);
  return { ok: true, before: loadOf(first.load), after: loadOf(end.load), gained: got, tiles: first.path.length, seconds: Math.round((now() - t0) / 100) / 10 };
}
