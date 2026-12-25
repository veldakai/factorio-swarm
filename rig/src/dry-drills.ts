// Drills on mined-out ground: which of the own drills in sight show "no minable resources" (the icon that blinks over them), grouped by the
// field they stood on, with the ore they dug and how many drills of the same belt still work. Read only. The routine that moves them is
// routines/move-drills.ts, the job that calls it agent/src/drill-duty.ts.
import type { Bridge } from './bridge.ts';
import type { Clock, Memory } from './memory.ts';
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
/** What was found on a line of belt holds this long, then it is followed again: following one takes the client some 25 ms on a big base. */
export const LINE_MS = 10 * 60_000;
/** A line is followed for this many belts. A longer one has an unknown ore beside those seen, so it is never of one ore alone. */
export const MAX_BELTS = 3000;
const UNKNOWN = 'an unknown ore';

export type DrillSeen = { name: string; x: number; y: number; /** The tile it drops on. */ drop: Pos; empty: boolean; /** The ore it digs; for an empty one the ore of its whole line of belt. None when that is not known or the line has several. */ ore?: string; /** What is known of the line it drops on, once followed. */ line?: Line };
/** The ores of a followed line of belt, shared by all drills on it. walked: when it was followed (wall time). */
type Line = { ores: Set<string>; walked: number };
export type EmptyField = { ore: string; at: Pos; drills: DrillSeen[]; /** Drills on the same rows of belt, the empty ones included. */ of: number };

/** Lua: the ores of a whole connected line of belt, once it is known by lineAt(x, y) (a number, nil without a belt there): what lies on it and
 *  what digs() says falls on it; UNKNOWN too when it was not followed to its end. Followed up and down on charted land, its load read where the
 *  player sees it now. Needs CHARTED and s. */
export const LINES = `local lineOf, lines = {}, {}
local function beltAt(x, y) return s.find_entities_filtered{type = {'transport-belt', 'underground-belt', 'splitter'}, position = {x + 0.5, y + 0.5}, limit = 1}[1] end
local function lineAt(x, y)
  local first = beltAt(x, y)
  if not first then return nil end
  if lineOf[first.unit_number] then return lineOf[first.unit_number] end
  local ores, list, k, id = {}, {first}, 1, #lines + 1
  lines[id], lineOf[first.unit_number] = ores, id
  while list[k] and k <= ${MAX_BELTS} do
    local e, next = list[k], {}
    if P.force.is_chunk_visible(s, chunk(e.position.x, e.position.y)) then
      for i = 1, e.get_max_transport_line_index() do for _, c in ipairs(e.get_transport_line(i).get_contents()) do
        local q = prototypes.entity[c.name]
        if q and q.type == 'resource' then ores[c.name] = true end
      end end
    end
    for _, side in ipairs{'inputs', 'outputs'} do for _, n in ipairs(e.belt_neighbours[side]) do next[#next + 1] = n end end
    if e.type == 'underground-belt' and e.underground_belt_neighbour then next[#next + 1] = e.underground_belt_neighbour end
    for _, n in ipairs(next) do if n.type ~= 'entity-ghost' then
      local of = lineOf[n.unit_number]
      if of and of ~= id then ores['${UNKNOWN}'] = true -- the rest of a line that was cut off
      elseif not of and shown(n) then lineOf[n.unit_number] = id list[#list + 1] = n end
    end end
    k = k + 1
  end
  if list[k] then ores['${UNKNOWN}'] = true end
  return id
end
local function digs(x, y, ore) local b = beltAt(x, y) local id = b and lineOf[b.unit_number] if id then lines[id][ore] = true end end
local function names(set) local l = {} for n in pairs(set) do l[#l + 1] = n end table.sort(l) return l end
`;

// Own drills on ground this player sees now, and those of A.known that lie under the fog: what he saw last is what he knows. The lines at the
// tiles of A.kept are not followed for their own sake; one that is followed for another tile tells the line of every drill on it.
export const DRY_DRILLS = `local P = game.get_player(A.player)
${CHARTED}local s, out, kept = P.surface, {}, {}
local function tile(x, y) return x * 2097152 + y end
for _, t in ipairs(A.kept or {}) do kept[tile(t.x, t.y)] = true end
${LINES}for _, e in ipairs(s.find_entities_filtered{name = A.names, force = P.force}) do
  local p = e.position
  if P.force.is_chunk_visible(s, chunk(p.x, p.y)) then
    local d = e.drop_position
    local o = {name = e.name, x = p.x, y = p.y, dx = math.floor(d.x), dy = math.floor(d.y), empty = e.status == defines.entity_status.no_minable_resources}
    if not o.empty then o.ore = e.mining_target and e.mining_target.name or nil elseif not kept[tile(o.dx, o.dy)] then lineAt(o.dx, o.dy) end
    out[#out + 1] = o
  end
end
if #lines > 0 then for _, o in ipairs(out) do
  local b = beltAt(o.dx, o.dy)
  o.line = b and lineOf[b.unit_number]
  if o.line and o.ore then lines[o.line][o.ore] = true end
end end
local hidden, ores = {}, {}
for i, k in ipairs(A.known) do if not P.force.is_chunk_visible(s, chunk(k.x, k.y)) then hidden[#hidden + 1] = i end end
for i, set in ipairs(lines) do ores[i] = names(set) end
return helpers.table_to_json{seen = out, hidden = hidden, lines = ores, surface = s.name, tick = game.tick}`;

const DUG = 'dug', spot = (p: Pos) => `${p.x},${p.y}`;
/** The ore this player last saw the drill at this place dig. */
export const dugAt = (m: Pick<Memory, 'recall'>, p: Pos): string | undefined => m.recall<string>(DUG, spot(p), { tick: 0, wall: 0 })?.value;
/** Keeps what the working drills dig, for the day they stand empty. */
export function noteDug(m: Pick<Memory, 'recall' | 'remember'>, drills: { x: number; y: number; ore?: string }[], clock: Clock): void {
  for (const d of drills) if (d.ore && dugAt(m, d) !== d.ore) m.remember(DUG, spot(d), d.ore, clock);
}
/** The one ore of a line, from all that is known of it; undefined with none, with several or with UNKNOWN: then nothing may be brought onto it. */
export const oneOre = (ores: Iterable<string>): string | undefined => { const l = [...new Set(ores)]; return l.length === 1 && l[0] !== UNKNOWN ? l[0] : undefined; };

/** The drills in sight, and of those given (an earlier answer) the ones out of sight now, as they were. With a memory: what the drills dig is
 *  kept there and tells the ore of an empty line; it throws while the screen shows another surface than the memory is of. The ores of the lines
 *  come along with the drills of the earlier answer: whoever forgets those (on another planet) has the lines followed anew. */
export async function readDrills(b: Bridge, player: string, known: DrillSeen[] = [], memory?: Memory): Promise<DrillSeen[]> {
  type Row = { name: string; x: number; y: number; dx: number; dy: number; empty: boolean; ore?: string; line?: number };
  const now = Date.now(), kept = new Map<string, { at: Pos; line: Line }>();
  for (const d of known) if (d.line && now - d.line.walked < LINE_MS) kept.set(spot(d.drop), { at: d.drop, line: d.line });
  const r = await query(b, DRY_DRILLS, { player, names: Object.keys(DRILLS), known: known.map((d) => ({ x: d.x, y: d.y })), kept: [...kept.values()].map((k) => k.at) });
  if (memory && r.surface !== memory.surface) throw new Error(`the drills in sight are on ${r.surface}, what is known is of ${memory.surface}`);
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []); // an empty Lua table arrives as {}
  const seen = list<Row>(r.seen), lines = list<unknown>(r.lines).map((l): Line => ({ ores: new Set(list<string>(l)), walked: now }));
  const lineOf = (d: Row) => (d.line ? lines[d.line - 1] : kept.get(spot({ x: d.dx, y: d.dy }))?.line);
  for (const d of seen) { const ore = d.empty ? memory && dugAt(memory, d) : d.ore; if (ore) lineOf(d)?.ores.add(ore); }
  if (memory) noteDug(memory, seen, { tick: r.tick, wall: now });
  return [...seen.map((d): DrillSeen => {
    const line = lineOf(d), ore = d.empty ? line && oneOre(line.ores) : d.ore;
    return { name: d.name, x: d.x, y: d.y, drop: { x: d.dx, y: d.dy }, empty: d.empty === true, ...(ore ? { ore } : {}), ...(line ? { line } : {}) };
  }), ...list<number>(r.hidden).map((i) => known[i - 1]!)];
}

/** Lua: the ores of the lines at some tiles. */
export const LINE_ORES = `local P = game.get_player(A.player)
${CHARTED}local s = P.surface
${LINES}local all = {}
for _, t in ipairs(A.at) do local id = lineAt(t.x, t.y) if id then for n in pairs(lines[id]) do all[n] = true end end end
return helpers.table_to_json{ores = names(all)}`;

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
