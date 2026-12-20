// Shore look: where an offshore pump can be built near a point, as a player sees it along a shore (the green pump
// ghost), and a tile to stand on while building. Read-only: the Lua only asks the game "would this place"; nothing is
// written. The gesture (Looks.shore in looks.ts) is a glance at the screen when the area is in view, else opening the
// map and panning to it. Only charted land counts. Spots are nearest first, never two touching.
import type { Player } from './player.ts';
import { shoreSpots, vec, type Dir, type ShoreSpot } from './build.ts';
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
 * The spots to offer: nearest to `near` first, each with the first free standing tile, none within SPOT_GAP of one already chosen.
 * `free` says for each candidate tile whether a character could stand there. A spot with no free tile is left out.
 */
export function chooseSpots(spots: ShoreSpot[], free: (p: Pos) => boolean, near: Pos, limit = SHORE_SPOTS): ShoreSpotView[] {
  const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
  const out: ShoreSpotView[] = [];
  for (const s of [...spots].sort((a, b) => dist(a.position, near) - dist(b.position, near))) {
    if (out.length >= limit) break;
    if (out.some((o) => dist(o.position, s.position) < SPOT_GAP)) continue;
    const stand = standCandidates(s).find(free);
    if (!stand) continue;
    out.push({ position: s.position, direction: s.direction, stand, distance: Math.round(dist(s.position, near) * 10) / 10 });
  }
  return out;
}

/** Reads the shore inside `area` (what is charted of it): up to SHORE_SPOTS pump spots near `near`. */
export async function readShore(h: ShoreHands, area: Box, near: Pos): Promise<ShoreView> {
  const found = await shoreSpots(h.bridge, h.name, area, near, 40);
  const cands = found.spots.flatMap(standCandidates);
  const ok: boolean[] = cands.length ? await query(h.bridge, FREE, { player: h.name, list: cands }) : [];
  const freeAt = new Map(cands.map((c, i) => [`${c.x},${c.y}`, !!ok[i]]));
  return { area, water: found.water, spots: chooseSpots(found.spots, (p) => freeAt.get(`${p.x},${p.y}`) === true, near) };
}
