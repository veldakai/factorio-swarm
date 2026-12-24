// Where living demolishers are at home (Vulcanus), as the map draws it: their areas, red with stripes, on charted land, and their bodies where
// the player sees right now. A building in an area brings the demolisher within minutes and it destroys the whole group; a body in its
// way dies. Reads only. Nothing is asked on Nauvis or aboard a platform, and on a planet without demolishers only once.
import type { Bridge } from './bridge.ts';
import { placeNow, readPlace, HOME } from './place.ts';
import type { Danger } from './safe-route.ts';
import { query, type Box, type Pos } from './senses.ts';

/** How long a look at the areas holds. */
export const AREAS_MS = 60_000;
/** The same before something is built: land charted a moment ago may show an area. */
export const AREAS_BUILD_MS = 5_000;
/** A walk stops and plans anew this near to a body, and is planned to keep a little more. */
export const BODY_TILES = 25;
export const BODY_PLAN_TILES = 32;
const CHUNK = 32;
/** Free ground is named this far beyond the edge, so that a machine fits. */
const BEYOND = 3;
/** Chunks looked at each way for the nearest free ground. */
const FREE_CHUNKS = 8;

/** Lua: whether a demolisher lives in this territory and the map draws it. */
export const LIVING = `local function living(t) return t.visibility_condition ~= 'never' and #t.get_segmented_units() > 0 end
`;

// The charted chunks of each area, and the uncharted ones beside them: what lies there nobody knows.
const AREAS = `local P = game.get_player(A.player)
${LIVING}local s, f = P.physical_surface, P.force
local all, set = s.get_territories(), s.map_gen_settings.territory_settings
if #all == 0 and not (set and #set.units > 0) then return helpers.table_to_json{surface = s.name, none = true} end
local areas, dark, seen = {}, {}, {}
for _, t in ipairs(all) do
  if living(t) then
    local list = {}
    for _, c in ipairs(t.get_chunks()) do
      if f.is_chunk_charted(s, {c.x, c.y}) then
        list[#list + 1] = {c.x, c.y}
        for x = c.x - 1, c.x + 1 do for y = c.y - 1, c.y + 1 do
          local k = x .. ',' .. y
          if not seen[k] then
            seen[k] = true
            if not f.is_chunk_charted(s, {x, y}) then dark[#dark + 1] = {x, y} end
          end
        end end
      end
    end
    if #list > 0 then areas[#areas + 1] = list end
  end
end
return helpers.table_to_json{surface = s.name, areas = areas, dark = dark}`;

// The parts of each demolisher that stand on ground the force sees now, one every 4 tiles.
const BODIES = `local P = game.get_player(A.player)
local s, f = P.physical_surface, P.force
local out = {}
for _, u in ipairs(s.get_segmented_units()) do
  local last
  for _, g in ipairs(u.segments) do
    local p = g.position
    if p and f.is_chunk_visible(s, {math.floor(p.x / 32), math.floor(p.y / 32)}) and (not last or math.max(math.abs(p.x - last.x), math.abs(p.y - last.y)) >= 4) then
      out[#out + 1] = {p.x, p.y}
      last = p
    end
  end
end
return helpers.table_to_json(out)`;

type Chunk = [number, number];
export type Areas = { /** The charted chunks of each area. */ list: Chunk[][]; chunks: Set<string>; /** Uncharted chunks beside them. */ dark: Set<string> };
const key = (x: number, y: number): string => `${x},${y}`;
const listOf = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []); // an empty Lua table arrives as {}
export const areasOf = (list: Chunk[][], dark: Chunk[] = []): Areas => ({ list, chunks: new Set(list.flat().map(([x, y]) => key(x, y))), dark: new Set(dark.map(([x, y]) => key(x, y))) });
const NONE = areasOf([]);

type Kept = { at: number; areas: Areas; /** No demolisher ever lives here. */ none?: boolean };
const kept = new WeakMap<object, Map<string, Kept>>(); // per bridge, by the surface that was read: the body may be on another than the place last known

/** The areas of living demolishers on the charted land of the planet the player is on. surface: where the caller just saw the body, when it knows. */
export async function demolisherAreas(b: Bridge, player: string, o: { surface?: string; maxAgeMs?: number } = {}): Promise<Areas> {
  if (o.surface && o.surface !== placeNow(b).surface) await readPlace(b, player);
  const place = placeNow(b);
  if (place.surface === HOME || place.platform !== undefined) return NONE;
  const mine = kept.get(b) ?? new Map<string, Kept>(), old = mine.get(place.surface);
  kept.set(b, mine);
  if (old && (old.none || Date.now() - old.at < (o.maxAgeMs ?? AREAS_MS))) return old.areas;
  const r = await query(b, AREAS, { player });
  const areas = r.none ? NONE : areasOf(listOf<unknown>(r.areas).map((l) => listOf<Chunk>(l)), listOf<Chunk>(r.dark));
  mine.set(String(r.surface), { at: Date.now(), areas, ...(r.none ? { none: true } : {}) });
  return areas;
}

/** The bodies of demolishers that the player sees now. Ask only where there are areas. */
export async function readDemolishers(b: Bridge, player: string): Promise<Pos[]> {
  return listOf<[number, number]>(await query(b, BODIES, { player })).map(([x, y]) => ({ x, y }));
}

const boxOf = (p: Pos, half: number): Box => ({ left_top: { x: p.x - half, y: p.y - half }, right_bottom: { x: p.x + half, y: p.y + half } });
/** Whether some of a box lies in an area. */
export function boxInAreas(a: Areas, b: Box): boolean {
  if (!a.chunks.size) return false;
  const last = (from: number, to: number) => Math.max(Math.floor(from / CHUNK), Math.ceil(to / CHUNK) - 1);
  for (let x = Math.floor(b.left_top.x / CHUNK); x <= last(b.left_top.x, b.right_bottom.x); x++) {
    for (let y = Math.floor(b.left_top.y / CHUNK); y <= last(b.left_top.y, b.right_bottom.y); y++) if (a.chunks.has(key(x, y))) return true;
  }
  return false;
}
/** Whether a place lies in an area, or less than `margin` tiles from its edge. */
export const inAreas = (a: Areas, p: Pos, margin = 0): boolean => boxInAreas(a, boxOf(p, margin));

/** Whether a chunk touches an area, corners too. */
function beside(a: Areas, x: number, y: number): boolean {
  for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) if (a.chunks.has(key(i, j))) return true;
  return false;
}
/** The nearest ground outside every area, seen from a place in one. Only chunks beside an area count: of those the read says whether they are charted. */
export function freeSide(a: Areas, p: Pos): (Pos & { tiles: number; side: string }) | undefined {
  const cx = Math.floor(p.x / CHUNK), cy = Math.floor(p.y / CHUNK);
  let best: (Pos & { tiles: number }) | undefined;
  for (let x = cx - FREE_CHUNKS; x <= cx + FREE_CHUNKS; x++) for (let y = cy - FREE_CHUNKS; y <= cy + FREE_CHUNKS; y++) {
    if (a.chunks.has(key(x, y)) || a.dark.has(key(x, y)) || !beside(a, x, y)) continue;
    const into = (v: number, c: number) => Math.max(c * CHUNK + BEYOND, Math.min((c + 1) * CHUNK - BEYOND, v));
    const q = { x: into(p.x, x), y: into(p.y, y) }, tiles = Math.hypot(q.x - p.x, q.y - p.y);
    if (!best || tiles < best.tiles) best = { ...q, tiles };
  }
  if (!best) return undefined;
  const side = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][(Math.round(Math.atan2(best.x - p.x, p.y - best.y) / (Math.PI / 4)) + 8) % 8]!;
  return { x: Math.round(best.x), y: Math.round(best.y), tiles: Math.round(best.tiles), side };
}
/** What a refusal says of a place in an area. */
export function areaWords(a: Areas, p: Pos): string {
  const free = freeSide(a, p);
  return `the area of a living demolisher (red on the map; a building there brings it within minutes and it destroys the whole group), ${free ? `nearest free ground ${free.tiles} tiles ${free.side} at ${free.x}, ${free.y}` : 'no charted free ground beside it'}`;
}

/** The areas as circles a way keeps clear of: `margin` tiles from the sides, a little less at the corners. */
export const areaDangers = (a: Areas, margin: number): Danger[] => a.list.flat().map(([x, y]) => ({ x: (x + 0.5) * CHUNK, y: (y + 0.5) * CHUNK, tiles: CHUNK / 2 + margin }));

/** The areas that lie in a picture as rectangles, the largest first; undefined when none does. */
export function areasIn(a: Areas, rect: Box, most = 8): string[] | undefined {
  const { left_top: l, right_bottom: r } = rect;
  const left = new Set(a.list.flat().filter(([x, y]) => x * CHUNK < r.x && (x + 1) * CHUNK > l.x && y * CHUNK < r.y && (y + 1) * CHUNK > l.y).map(([x, y]) => key(x, y)));
  const lines: string[] = [];
  while (left.size) {
    // the largest rectangle of chunks that is all area, grown from each chunk row by row
    let best: [number, number, number, number, number] = [0, 0, 0, 0, 0];
    for (const c of left) {
      const [x, y] = c.split(',').map(Number) as Chunk;
      for (let w = Infinity, h = 0; left.has(key(x, y + h)); h++) {
        let n = 0;
        while (n < w && left.has(key(x + n, y + h))) n++;
        w = n;
        if (w * (h + 1) > best[4]) best = [x, y, w, h + 1, w * (h + 1)];
      }
    }
    const [x, y, w, h] = best;
    for (let i = x; i < x + w; i++) for (let j = y; j < y + h; j++) left.delete(key(i, j));
    if (lines.length === most) { lines.push('and smaller parts beside these'); break; }
    lines.push(`x ${x * CHUNK} to ${(x + w) * CHUNK}, y ${y * CHUNK} to ${(y + h) * CHUNK}`);
  }
  return lines.length ? lines : undefined;
}
