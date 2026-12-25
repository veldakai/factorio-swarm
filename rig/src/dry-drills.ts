// Drills on mined-out ground: which of the own drills in sight show "no minable resources" (the icon that blinks over them), grouped by the
// field they stood on, with the ore they dug and how many drills of the same belt still work. Read only. The routine that moves them is
// routines/move-drills.ts, the job that calls it agent/src/drill-duty.ts.
import type { Bridge } from './bridge.ts';
import { CHARTED, query, type Pos } from './senses.ts';

/** The drills that can be moved. size: tiles a side. reach: tiles it digs each way from its centre. perMinute: ore it takes out of the ground a
 *  minute from an ore that takes 1 s (the big one uses up half of what it puts out). Game data 2.1.28, no modules. */
export const DRILLS: Record<string, { size: number; reach: number; perMinute: number }> = {
  'electric-mining-drill': { size: 3, reach: 2, perMinute: 30 },
  'big-mining-drill': { size: 5, reach: 6, perMinute: 75 },
};
export const EMPTY = 'no_minable_resources';
/** Drills of one field stand no farther apart than this, from one to the next. */
export const FIELD_GAP = 14;
/** Drills of a belt row stand no farther apart than this along it. */
const ROW_GAP = 16;
/** This many empty drills of a field are work, or HALF of the drills on one row of belt. */
export const MANY = 2, HALF = 0.5;
/** Farther than this from an empty drill no ore says what it dug. */
const ORE_NEAR = 40;

export type DrillSeen = { name: string; x: number; y: number; /** The tile it drops on. */ drop: Pos; empty: boolean; /** The ore it digs, or for an empty one the ore it dug: what its belt carries, else the nearest ore. */ ore?: string };
export type EmptyField = { ore: string; at: Pos; drills: DrillSeen[]; /** Drills on the same rows of belt, the empty ones included. */ of: number };

// Own drills on ground this player sees now, and those of A.known that lie under the fog: what he saw last is what he knows.
export const DRY_DRILLS = `local P = game.get_player(A.player)
${CHARTED}local s, out = P.surface, {}
for _, e in ipairs(s.find_entities_filtered{name = A.names, force = P.force}) do
  local p = e.position
  if P.force.is_chunk_visible(s, chunk(p.x, p.y)) then
    local d = e.drop_position
    local o = {name = e.name, x = p.x, y = p.y, dx = math.floor(d.x), dy = math.floor(d.y), empty = e.status == defines.entity_status.no_minable_resources}
    if not o.empty then o.ore = e.mining_target and e.mining_target.name or nil else
      local digs = e.prototype.resource_categories
      local function dug(n) local q = prototypes.entity[n] return q and q.type == 'resource' and digs[q.resource_category] end
      local b = s.find_entities_filtered{type = {'transport-belt', 'underground-belt', 'splitter'}, position = {o.dx + 0.5, o.dy + 0.5}}[1]
      if b then for i = 1, b.get_max_transport_line_index() do for _, c in ipairs(b.get_transport_line(i).get_contents()) do if not o.ore and dug(c.name) then o.ore = c.name end end end end
      for _, r in ipairs{10, 20, A.near} do
        if o.ore then break end
        local best
        for _, t in ipairs(s.find_entities_filtered{type = 'resource', position = p, radius = r}) do
          local far = (t.position.x - p.x) ^ 2 + (t.position.y - p.y) ^ 2
          if (not best or far < best) and dug(t.name) and shown(t) then best = far o.ore = t.name end
        end
      end
    end
    out[#out + 1] = o
  end
end
local hidden = {}
for i, k in ipairs(A.known) do if not P.force.is_chunk_visible(s, chunk(k.x, k.y)) then hidden[#hidden + 1] = i end end
return helpers.table_to_json{seen = out, hidden = hidden}`;

/** The drills in sight, and of those given (an earlier answer) the ones out of sight now, as they were. */
export async function readDrills(b: Bridge, player: string, known: DrillSeen[] = []): Promise<DrillSeen[]> {
  const r = await query(b, DRY_DRILLS, { player, names: Object.keys(DRILLS), near: ORE_NEAR, known: known.map((d) => ({ x: d.x, y: d.y })) });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []); // an empty Lua table arrives as {}
  return [...list<{ name: string; x: number; y: number; dx: number; dy: number; empty: boolean; ore?: string }>(r.seen).map((d): DrillSeen => ({ name: d.name, x: d.x, y: d.y, drop: { x: d.dx, y: d.dy }, empty: d.empty === true, ...(d.ore ? { ore: d.ore } : {}) })), ...list<number>(r.hidden).map((i) => known[i - 1]!)];
}

/** Splits a list into groups whose members are joined, each to some other of its group. */
export function clusters<T>(list: T[], joined: (a: T, b: T) => boolean): T[][] {
  const left = [...list], out: T[][] = [];
  while (left.length) {
    const group = [left.shift() as T];
    for (const a of group) for (let i = left.length - 1; i >= 0; i--) if (joined(a, left[i] as T)) group.push(...left.splice(i, 1));
    out.push(group);
  }
  return out;
}
const near = (a: Pos, b: Pos, r: number) => Math.hypot(a.x - b.x, a.y - b.y) <= r;
/** Two drills that drop on one straight row of belt. */
const sameRow = (a: DrillSeen, b: DrillSeen) => (a.drop.y === b.drop.y && Math.abs(a.drop.x - b.drop.x) <= ROW_GAP) || (a.drop.x === b.drop.x && Math.abs(a.drop.y - b.drop.y) <= ROW_GAP);

/** The fields with drills that wait to be moved, most empty drills first. */
export function emptyFields(all: DrillSeen[]): EmptyField[] {
  const rows = clusters(all, (a, b) => near(a, b, ROW_GAP) && sameRow(a, b));
  return clusters(all.filter((d) => d.empty && d.ore), (a, b) => a.ore === b.ore && near(a, b, FIELD_GAP)).flatMap((drills) => {
    const mine = rows.filter((r) => r.some((d) => drills.includes(d)));
    const half = mine.some((r) => r.filter((d) => d.empty).length >= HALF * r.length);
    if (drills.length < MANY && !half) return [];
    const mid = { x: drills.reduce((n, d) => n + d.x, 0) / drills.length, y: drills.reduce((n, d) => n + d.y, 0) / drills.length };
    const d = [...drills].sort((a, b) => Math.hypot(a.x - mid.x, a.y - mid.y) - Math.hypot(b.x - mid.x, b.y - mid.y))[0]!;
    return [{ ore: d.ore!, at: { x: d.x, y: d.y }, drills, of: new Set([...mine.flat(), ...drills]).size }];
  }).sort((a, b) => b.drills.length - a.drills.length);
}
