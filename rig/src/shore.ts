// Shore look: where an offshore pump can be built near a point, as a player sees it along a shore (the green pump
// ghost), and a tile to stand on while building. Read-only: the Lua only asks the game "would this place"; nothing is
// written. The gesture (Looks.shore in looks.ts) is a glance at the screen when the area is in view, else opening the
// map and panning to it. Only charted land counts. Spots are nearest first, never two touching.
import type { Player, Result } from './player.ts';
import { dirOf, shoreSpots, vec, type Dir, type ShoreSpot } from './build.ts';
import { query } from './senses.ts';
import type { Box, Pos } from './senses.ts';

export type ShoreHands = Pick<Player, 'bridge' | 'name'>;
/** A pump spot: its position and the facing it takes from the shore, the tile to stand on, how far from the point asked. */
export type ShoreSpotView = { position: Pos; direction: Dir; stand: Pos; distance: number };
export type ShoreView = { area: Box; water: number; spots: ShoreSpotView[] };

export const SHORE_RADIUS = 24; // tiles each side of the point the look covers
export const SHORE_SPOTS = 5; // most spots returned
export const SPOT_GAP = 3; // tiles between two returned spots at least: neighbours are the same choice
const STAND_FROM = [2, 3, 4]; // tiles inland of the pump to try for the standing tile

/** The part of `box` inside `shown` (what the gesture showed), or null when nothing of it is inside. The read never reaches beyond what was shown. */
export function clipBox(box: Box, shown: Box): Box | null {
  const l = Math.max(box.left_top.x, shown.left_top.x), t = Math.max(box.left_top.y, shown.left_top.y);
  const r = Math.min(box.right_bottom.x, shown.right_bottom.x), b = Math.min(box.right_bottom.y, shown.right_bottom.y);
  return r > l && b > t ? { left_top: { x: l, y: t }, right_bottom: { x: r, y: b } } : null;
}

/** Tile centres inland of a spot (away from the water), nearest first: where the builder may stand. */
export const standCandidates = (s: ShoreSpot): Pos[] => {
  const v = vec(s.direction);
  return STAND_FROM.map((k) => ({ x: s.position.x - v.x * k, y: s.position.y - v.y * k }));
};

/** Which candidate positions a character could stand on (read-only: the game's own placement test). */
const FREE = `local P = game.get_player(A.player)
local s, out = P.surface, {}
for i, p in ipairs(A.list) do
  out[i] = P.force.is_chunk_charted(s, {math.floor(p.x / 32), math.floor(p.y / 32)}) and s.can_place_entity{name = 'character', position = p} and true or false
end
return helpers.table_to_json(out)`;

/**
 * The spots to offer (none closer than `gap` to another): nearest to `near` first, each with the first free standing tile, none within SPOT_GAP of one already chosen.
 * `free` says for each candidate tile whether a character could stand there. A spot with no free tile is left out.
 */
export function chooseSpots(spots: ShoreSpot[], free: (p: Pos) => boolean, near: Pos, limit = SHORE_SPOTS, gap = SPOT_GAP): ShoreSpotView[] {
  const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
  const out: ShoreSpotView[] = [];
  for (const s of [...spots].sort((a, b) => dist(a.position, near) - dist(b.position, near))) {
    if (out.length >= limit) break;
    if (out.some((o) => dist(o.position, s.position) < gap)) continue;
    const stand = standCandidates(s).find(free);
    if (!stand) continue;
    out.push({ position: s.position, direction: s.direction, stand, distance: Math.round(dist(s.position, near) * 10) / 10 });
  }
  return out;
}

/** Reads the shore inside `area` (what is charted of it): up to SHORE_SPOTS pump spots near `near`. */
export async function readShore(h: ShoreHands, area: Box, near: Pos): Promise<ShoreView> {
  return withStands(h, area, near, await shoreSpots(h.bridge, h.name, area, near, 40), SHORE_SPOTS, SPOT_GAP);
}

async function withStands(h: ShoreHands, area: Box, near: Pos, found: { spots: ShoreSpot[]; water: number }, limit: number, gap: number): Promise<ShoreView> {
  const cands = found.spots.flatMap(standCandidates);
  const ok: boolean[] = cands.length ? await query(h.bridge, FREE, { player: h.name, list: cands }) : [];
  const freeAt = new Map(cands.map((c, i) => [`${c.x},${c.y}`, !!ok[i]]));
  return { area, water: found.water, spots: chooseSpots(found.spots, (p) => freeAt.get(`${p.x},${p.y}`) === true, near, limit, gap) };
}

// ---------- the search: the nearest shore a player can build on and walk to ----------

export const SEARCH_RADII = [48, 100, 150]; // half side of the map square looked at in each step: zoom out a step at a time
export const SEARCH_MS = 45000; // time for the whole search; a step is not started after it
export const SEARCH_GAP = 8; // tiles between spots offered by the search
export const REACH_CHECKS = 6; // most spots tested for a way on foot, in all
export const REACH_LIMIT = 160; // beyond this many tiles (either axis) from the agent the path planner's area does not reach: not tested
export const SPOTS_OFFERED = 3; // reachable spots returned
export const UNREACHABLE_LISTED = 2; // spots listed after them as "not reachable on foot"
const AVOID_RADIUS = 30; // water this close to a spot with no way on foot is not read again

/** Like the shore read above, but skipping water within AVOID_RADIUS of the `avoid` points and returning many candidate spots. */
const SHORE_FAR = `local P = game.get_player(A.player)
local s, f = P.surface, P.force
local function charted(x, y) return f.is_chunk_charted(s, {math.floor(x / 32), math.floor(y / 32)}) end
local r2 = A.avoid_r * A.avoid_r
local water, key = {}, {}
for _, t in ipairs(s.find_tiles_filtered{area = {A.box.left_top, A.box.right_bottom}, collision_mask = 'player'}) do
  local p = t.position
  if charted(p.x, p.y) then
    local skip = false
    for _, a in ipairs(A.avoid) do if (p.x - a.x)^2 + (p.y - a.y)^2 < r2 then skip = true break end end
    if not skip then
      water[#water+1] = {math.floor(p.x), math.floor(p.y)}
      key[math.floor(p.x) .. ',' .. math.floor(p.y)] = true
    end
  end
end
local near = A.near
table.sort(water, function(a, b) return (a[1] - near.x)^2 + (a[2] - near.y)^2 < (b[1] - near.x)^2 + (b[2] - near.y)^2 end)
local seen, out = {}, {}
for i = 1, math.min(#water, A.scan) do
  local w = water[i]
  for _, d in ipairs{{0, -1}, {1, 0}, {0, 1}, {-1, 0}} do
    local x, y = w[1] + d[1], w[2] + d[2]
    local k = x .. ',' .. y
    if not key[k] and not seen[k] and charted(x, y) then
      seen[k] = true
      local pos = {x + 0.5, y + 0.5}
      for _, dir in ipairs{0, 4, 8, 12} do
        if s.can_place_entity{name = 'offshore-pump', position = pos, direction = dir, force = P.force, build_check_type = defines.build_check_type.manual} then
          out[#out+1] = {x = pos[1], y = pos[2], dir = dir, d = (pos[1] - near.x)^2 + (pos[2] - near.y)^2}
        end
      end
    end
  end
end
table.sort(out, function(a, b) return a.d < b.d end)
local res = {}
for i = 1, math.min(#out, A.limit) do res[i] = out[i] end
return helpers.table_to_json{spots = res, water = #water}`;

/** Pump spots inside `area` (what the map showed), nearest to `near` first, leaving out the shores around `avoid`. */
export async function readShoreAvoiding(h: ShoreHands, area: Box, near: Pos, avoid: Pos[]): Promise<ShoreView> {
  const r = await query(h.bridge, SHORE_FAR, { player: h.name, box: area, near, avoid, avoid_r: AVOID_RADIUS, limit: 60, scan: 400 });
  const spots: ShoreSpot[] = (Array.isArray(r.spots) ? r.spots : []).map((s: { x: number; y: number; dir: number }) => ({ position: { x: s.x, y: s.y }, direction: dirOf(s.dir)! }));
  return withStands(h, area, near, { spots, water: r.water }, 6, SEARCH_GAP);
}

/** The nearest uncharted land in eight directions from `centre`, by sampling chunks outward: where the map edge is closest. Read-only. */
const EDGE = `local P = game.get_player(A.player)
local s, f = P.surface, P.force
local out = {}
for i, d in ipairs(A.dirs) do
  out[i] = -1
  for k = 1, A.max do
    if not f.is_chunk_charted(s, {math.floor((A.x + d[1] * k * 16) / 32), math.floor((A.y + d[2] * k * 16) / 32)}) then out[i] = k * 16 break end
  end
end
return helpers.table_to_json(out)`;
const COMPASS: [string, number, number][] = [['north', 0, -1], ['north-east', 1, -1], ['east', 1, 0], ['south-east', 1, 1], ['south', 0, 1], ['south-west', -1, 1], ['west', -1, 0], ['north-west', -1, -1]];

/** The direction and distance (tiles) of the nearest uncharted land from `centre`, within `max` tiles; null when charted all round. */
export async function nearestUncharted(h: ShoreHands, centre: Pos, max: number): Promise<{ direction: string; tiles: number } | null> {
  const r: number[] = await query(h.bridge, EDGE, { player: h.name, x: centre.x, y: centre.y, max: Math.ceil(max / 16), dirs: COMPASS.map(([, dx, dy]) => [dx, dy]) });
  let best: { direction: string; tiles: number } | null = null;
  r.forEach((d, i) => { if (d > 0 && (!best || d < best.tiles)) best = { direction: COMPASS[i][0], tiles: d }; });
  return best;
}

/** A spot with the tiles to walk to its stand tile; null when the planner finds no way on foot. */
export type ReachSpot = ShoreSpotView & { walk: number | null };
export type ShoreSearch = {
  from: Pos; centre: Pos; steps: number; radius: number; seconds: number; water: number;
  spots: ReachSpot[]; // reachable ones first (nearest first), then at most UNREACHABLE_LISTED that are not
  advice?: string; // when no spot at all: one line saying what to do
};
export type SearchDeps = {
  from: Pos; centre: Pos;
  /** One map step: opens the view to a square of half side `radius` round the centre and reads the shore in it, skipping the shores round `avoid`. */
  look: (radius: number, avoid: Pos[]) => Promise<Result<{ view: ShoreView }>>;
  /** Tiles to walk from the agent to a tile, or null when there is no way (the path planner's cheap form). */
  reach: (stand: Pos) => Promise<number | null>;
  /** Where the nearest uncharted land is, for the advice when no water is charted. */
  edge: (max: number) => Promise<{ direction: string; tiles: number } | null>;
  now?: () => number;
  maxMs?: number;
};

/** Nearest first, outward in a few map steps; stops at the first step that has a spot a player can walk to. */
export async function searchShore(d: SearchDeps): Promise<Result<{ search: ShoreSearch }>> {
  const now = d.now ?? Date.now, t0 = now(), maxMs = d.maxMs ?? SEARCH_MS;
  const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
  const checked: ReachSpot[] = [], avoid: Pos[] = [];
  let steps = 0, radius = 0, water = 0, checks = 0;
  for (const r of SEARCH_RADII) {
    if (steps && now() - t0 > maxMs) break;
    const v = await d.look(r, avoid);
    steps++;
    if (!v.ok) { if (steps > 1) break; return { ...v, steps }; } // a wider square that does not fit the map ends the search, with what was found
    radius = r;
    water = Math.max(water, v.view.water);
    for (const s of v.view.spots) {
      if (checks >= REACH_CHECKS || now() - t0 > maxMs) break;
      if (checked.some((c) => dist(c.position, s.position) < SEARCH_GAP)) continue;
      if (Math.max(Math.abs(s.stand.x - d.from.x), Math.abs(s.stand.y - d.from.y)) > REACH_LIMIT) continue;
      const walk = await d.reach(s.stand);
      checks++;
      checked.push({ ...s, walk });
      if (walk === null) avoid.push(s.position);
    }
    if (checked.some((c) => c.walk !== null)) break;
  }
  const seconds = Math.round((now() - t0) / 100) / 10;
  const byNear = (a: ReachSpot, b: ReachSpot) => a.distance - b.distance;
  const good = checked.filter((c) => c.walk !== null).sort(byNear).slice(0, SPOTS_OFFERED);
  const bad = checked.filter((c) => c.walk === null).sort(byNear).slice(0, UNREACHABLE_LISTED);
  const out: ShoreSearch = { from: d.from, centre: d.centre, steps, radius, seconds, water, spots: [...good, ...bad] };
  if (!good.length) {
    const at = `${Math.round(d.centre.x)},${Math.round(d.centre.y)}`;
    if (bad.length) out.advice = `water is charted within ${radius} tiles of ${at}, but no shore there can be walked to (listed: not reachable on foot): look for another lake, or ask a teammate`;
    else if (water > 0) out.advice = `water is charted within ${radius} tiles of ${at}, but no free shore for a pump within ${REACH_LIMIT} tiles of you: ask a teammate or walk toward other water`;
    else {
      const e = await d.edge(radius).catch(() => null);
      out.advice = `no water charted within ${radius} tiles of ${at}: ${e ? `walk ${e.direction} (uncharted land begins about ${e.tiles} tiles away), then look_shore again` : 'walk toward uncharted land, then look_shore again'}, or ask a teammate where the water is`;
    }
  }
  return { ok: true, search: out };
}
