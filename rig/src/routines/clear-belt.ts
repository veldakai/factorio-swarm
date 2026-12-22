// Clears a stretch of belt as a player does: picks the pieces up (what lies on them comes along) and lays them again, a few tiles at a time.
// Measured in a game: walking along with the pick-up key (F) held took 23 of 383 coal in 30 s, so that is not how it is done.
import type { Bridge } from '../bridge.ts';
import type { Player } from '../player.ts';
import { CHARTED, query } from '../senses.ts';
import { dirOf, layBelt, type BeltHands, type Dir } from '../build.ts';

type Pos = { x: number; y: number };
export type ClearHands = BeltHands & Pick<Player, 'pickUpEntity' | 'place'>;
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
  table.insert(back, 1, {x = e.position.x, y = e.position.y, name = e.name, d = e.direction})
  for i = 1, math.min(2, e.get_max_transport_line_index()) do for _, c in pairs(e.get_transport_line(i).get_contents()) do load[c.name] = (load[c.name] or 0) + c.count end end
  e = from[e.unit_number]
end
return J{path = back, load = load}`;

type Tile = Pos & { name: string; d: number };
type Path = { missing?: string; apart?: boolean; path?: Tile[]; load?: Load | unknown[] };
const loadOf = (l: Path['load']): Load => (l && !Array.isArray(l) ? l : {});
const readPath = (b: Bridge, player: string, a: Pos, z: Pos): Promise<Path> => query(b, PATH, { player, x1: a.x, y1: a.y, x2: z.x, y2: z.y });

/** Pieces picked up before they are laid again: what stands open when a call is stopped in the middle. */
export const PIECE = 10;
/** Straight runs of plain belt, at most PIECE long, all facing one way. Undergrounds and splitters are left standing. */
export function pieces(path: Tile[]): Tile[][] {
  const out: Tile[][] = [];
  let cur: Tile[] = [];
  const flush = () => { if (cur.length) out.push(cur); cur = []; };
  for (const t of path) {
    const p = cur[cur.length - 1];
    if (t.name !== 'transport-belt') { flush(); continue; }
    if (p && (p.d !== t.d || Math.abs(p.x - t.x) + Math.abs(p.y - t.y) !== 1 || cur.length >= PIECE)) flush();
    cur.push(t);
  }
  flush();
  return out;
}
const bag = (inv: { name: string; count: number }[]): Load => { const m: Load = {}; for (const i of inv) m[i.name] = (m[i.name] ?? 0) + i.count; return m; };
const at = (p: Pos) => `${p.x}, ${p.y}`;

export async function clearBelt(h: ClearHands, a: Pos, z: Pos, opts: { maxSeconds?: number; now?: () => number } = {}): Promise<ClearResult> {
  const now = opts.now ?? Date.now, t0 = now(), left = () => (opts.maxSeconds ?? 60) * 1000 - (now() - t0);
  const first = await readPath(h.bridge, h.name, a, z);
  if (first.missing) return { ok: false, reason: `no belt on the ${first.missing} tile` };
  if (first.apart || !first.path?.length) return { ok: false, reason: 'the belt does not run from the first tile to the last: give them in the direction it runs' };
  if (first.path.length > MAX_TILES) return { ok: false, reason: `${first.path.length} tiles is too long for one call: at most ${MAX_TILES}` };
  await h.closeGui();
  await h.clearCursor();
  const had = bag((await h.self()).inventory);
  const gained = async (): Promise<Load> => { const g: Load = {}; for (const [n, c] of Object.entries(bag((await h.self()).inventory))) if (n !== 'transport-belt' && c > (had[n] ?? 0)) g[n] = c - (had[n] ?? 0); return g; };
  let done: Tile | undefined;
  const stopped = async (why: string): Promise<ClearResult> => ({ ok: false, reason: `${why}; ${done ? `cleared up to ${at(done)}` : 'nothing cleared yet'}`, gained: await gained() });
  for (const run of pieces(first.path)) { // from the first tile on: what follows from behind is the fresh load
    if (left() < 8000) return stopped('out of time, call it again from there');
    const mid = run[Math.floor(run.length / 2)], end = run[run.length - 1], dir = dirOf(run[0].d) as Dir;
    const w = await h.walkTo(mid, 3, Math.max(1000, left()));
    if (!w.ok) return stopped(`could not walk along the belt: ${w.reason}`);
    const up: Tile[] = [];
    let why: string | undefined;
    for (const t of run) {
      const r = await h.pickUpEntity({ name: t.name, position: t });
      if (!r.ok) { why = `the belt at ${at(t)} did not come up: ${r.reason}`; break; }
      up.push(t);
    }
    if (up.length) {
      const last = up[up.length - 1];
      const back = up.length === 1 ? await h.place('transport-belt', last, { direction: dir }) : await layBelt(h, up[0], last, { endDirection: dir, maxSeconds: 30 });
      if (!back.ok) return stopped(`THE BELT IS OPEN from ${at(up[0])} to ${at(last)}, running ${dir} (${back.reason}): lay it again with lay_belt`);
    }
    if (why) return stopped(why);
    done = end;
  }
  const end = await readPath(h.bridge, h.name, a, z);
  return { ok: true, before: loadOf(first.load), after: loadOf(end.load), gained: await gained(), tiles: first.path.length, seconds: Math.round((now() - t0) / 100) / 10 };
}
