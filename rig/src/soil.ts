// Soil look: where yumako and jellynut soil lies near a place, how much of it is built over, and what the cells of an
// agricultural tower hold, as a player sees it on the map. Read-only: one tile search and one entity search over one area
// with a limit, charted chunks only. The gesture (Looks.soil in looks.ts) is opening the map and panning to the place.
import type { Player } from './player.ts';
import { CHARTED, query } from './senses.ts';
import type { Box, Pos } from './senses.ts';

export type SoilHands = Pick<Player, 'bridge' | 'name'>;
export const FRUITS = ['yumako', 'jellynut'] as const;
export type Fruit = (typeof FRUITS)[number];

export const SOIL_RADIUS = 40; // tiles each side of the place when none is asked
export const SOIL_RADIUS_MAX = 64;
export const SOIL_AREAS = 8; // most areas per fruit
export const SOIL_TOWERS = 4; // most towers reported
export const SOIL_MARGIN = 11; // read beyond the radius: a tower's cells reach 10.5 tiles
const TILE_LIMIT = 25000; // more than the largest area read has tiles
const THING_LIMIT = 3000;

/** b: a building of the own force, p: a plant, n: a tree, rock or stump that can be mined, o: what cannot be moved (cliff, another force's). */
export type SoilThing = { name: string; kind: 'b' | 'p' | 'n' | 'o'; x: number; y: number; l: number; t: number; r: number; b: number };
/** tiles: one letter per tile row by row, y or j plantable soil, Y or J wetland of that fruit, x another tile no tower stands on (water), ? uncharted, . other land. */
export type SoilRaw = { left: number; top: number; w: number; h: number; tiles: string; things: SoilThing[]; cells: number; grid: number; uncharted?: boolean; truncated?: boolean };
/**
 * x, y: a place for an agricultural tower that reaches this area, its 3 by 3 free of water and wetland and of what cannot
 * be moved; in_the_way names what stands there and must be removed first; free_cells counts for a tower at exactly x, y.
 * no_tower_spot: there is no such place, patch is only the middle of the soil. The other numbers count the square reached.
 */
export type SoilArea = ({ x: number; y: number; free_cells: number; in_the_way?: Record<string, number> } | { no_tower_spot: true; patch: Pos })
  & { soil_tiles: number; own_buildings: number; covered_tiles: number; wetland_tiles: number };
export type TowerCells = { x: number; y: number; free_cells: Record<Fruit, number>; planted_cells: number; blocked_cells: Record<string, number>; not_soil_cells: number };
export type SoilView = {
  area: Box;
  total: Record<Fruit, { soil_tiles: number; covered_tiles: number }>;
  yumako: SoilArea[]; jellynut: SoilArea[];
  towers: TowerCells[];
  uncharted?: boolean; truncated?: boolean;
};

const SOIL = `local P = game.get_player(A.player)
local s, f = P.surface, P.force
${CHARTED}local names = {}
for _, fruit in ipairs{'yumako', 'jellynut'} do
  local c = fruit:sub(1, 1)
  for _, p in ipairs{'natural-', 'artificial-', 'overgrowth-'} do names[p .. fruit .. '-soil'] = c end
  names['wetland-' .. fruit] = c:upper()
end
local ask = {}
for n in pairs(names) do if prototypes.tile[n] then ask[#ask+1] = n end end
local left, top, right, bottom = math.floor(A.box.left_top.x), math.floor(A.box.left_top.y), math.ceil(A.box.right_bottom.x), math.ceil(A.box.right_bottom.y)
local w, h = right - left, bottom - top
local seen, uncharted = {}, false
local function known(x, y)
  local cx, cy = math.floor(x / 32), math.floor(y / 32)
  local k = cx * 100000 + cy
  if seen[k] == nil then seen[k] = f.is_chunk_charted(s, {cx, cy}) end
  if not seen[k] then uncharted = true end
  return seen[k]
end
for x = left, right + 31, 32 do for y = top, bottom + 31, 32 do known(math.min(x, right - 1), math.min(y, bottom - 1)) end end
local grid = {}
for i = 1, w * h do grid[i] = known(left + (i - 1) % w, top + math.floor((i - 1) / w)) and '.' or '?' end
local area = {{left, top}, {right, bottom}}
local found = #ask > 0 and s.find_tiles_filtered{area = area, name = ask, limit = A.tiles} or {}
for _, t in ipairs(found) do
  local p = t.position
  if p.x >= left and p.x < right and p.y >= top and p.y < bottom and known(p.x, p.y) then grid[(p.y - top) * w + (p.x - left) + 1] = names[t.name] end
end
local tower = prototypes.entity['agricultural-tower']
local layers = {}
for l in pairs(tower and tower.collision_mask.layers or {}) do layers[#layers+1] = l end
local solid = #layers > 0 and s.find_tiles_filtered{area = area, collision_mask = layers, limit = A.tiles} or {}
for _, t in ipairs(solid) do
  local p = t.position
  if p.x >= left and p.x < right and p.y >= top and p.y < bottom then
    local i = (p.y - top) * w + (p.x - left) + 1
    if grid[i] == '.' then grid[i] = 'x' end
  end
end
local skip = {'character', 'unit', 'spider-unit', 'segmented-unit', 'segment', 'spider-leg', 'car', 'spider-vehicle', 'logistic-robot', 'construction-robot', 'combat-robot',
  'item-entity', 'item-request-proxy', 'corpse', 'character-corpse', 'resource', 'fish', 'entity-ghost', 'tile-ghost', 'deconstructible-tile-proxy', 'highlight-box',
  'explosion', 'smoke-with-trigger', 'projectile', 'fire', 'sticker', 'stream', 'beam', 'particle-source', 'cargo-pod'}
local list = s.find_entities_filtered{area = area, type = skip, invert = true, limit = A.things}
local things = {}
for _, e in ipairs(list) do
  local p, b = e.position, e.bounding_box
  if shown(e) then
    local nature = e.type == 'tree' or e.type == 'simple-entity'
    local kind = e.type == 'plant' and 'p' or (nature and e.prototype.mineable_properties.minable) and 'n' or (e.force == f and not nature) and 'b' or 'o'
    things[#things+1] = {name = e.name, kind = kind, x = p.x, y = p.y, l = b.left_top.x, t = b.left_top.y, r = b.right_bottom.x, b = b.right_bottom.y}
  end
end
return helpers.table_to_json{left = left, top = top, w = w, h = h, tiles = table.concat(grid), things = things,
  cells = tower and tower.agricultural_tower_radius or 3, grid = tower and tower.growth_grid_tile_size or 3,
  uncharted = uncharted, truncated = #found >= A.tiles or #solid >= A.tiles or #list >= A.things}`;

/** Reads the soil and what stands on it inside `box` (what the map showed). */
export async function readSoil(h: SoilHands, box: Box): Promise<SoilRaw> {
  const r = await query(h.bridge, SOIL, { player: h.name, box, tiles: TILE_LIMIT, things: THING_LIMIT });
  return { ...r, things: Array.isArray(r.things) ? r.things : [] };
}

const LETTER: Record<Fruit, string> = { yumako: 'y', jellynut: 'j' };

/** The areas, totals and tower cells of what was read, around `near`. */
export function soilView(raw: SoilRaw, near: Pos, radius: number): SoilView {
  const { left, top, w, h, tiles, grid } = raw;
  const half = Math.floor(((2 * raw.cells + 1) * grid) / 2), side = Math.floor(grid / 2);
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h;
  const on: (SoilThing | undefined)[] = new Array(w * h);
  const rank = { o: 4, b: 3, n: 2, p: 1 };
  const foot: (SoilThing[] | undefined)[] = new Array(w * h); // everything whose box touches the tile
  for (const t of raw.things) {
    for (let y = Math.floor(t.t + 0.01) - top; y <= Math.ceil(t.b - 0.01) - 1 - top; y++) {
      for (let x = Math.floor(t.l + 0.01) - left; x <= Math.ceil(t.r - 0.01) - 1 - left; x++) if (inside(x, y)) (foot[y * w + x] ??= []).push(t);
    }
  }
  for (const t of raw.things) {
    // a plant takes the cell it stands in; anything else every tile it covers
    const [x0, y0, x1, y1] = t.kind === 'p' ? [t.x, t.y, t.x, t.y].map(Math.floor)
      : [Math.floor(t.l + 0.01), Math.floor(t.t + 0.01), Math.ceil(t.r - 0.01) - 1, Math.ceil(t.b - 0.01) - 1];
    for (let y = y0! - top; y <= y1! - top; y++) for (let x = x0! - left; x <= x1! - left; x++) {
      if (inside(x, y) && (!on[y * w + x] || rank[on[y * w + x]!.kind] < rank[t.kind])) on[y * w + x] = t;
    }
  }
  const used = new Uint8Array(w * h);
  /** The cell round tile (cx, cy): its fruit when every tile is that soil and no area has it, and what stands on it. */
  const cell = (cx: number, cy: number): { fruit?: Fruit; on?: SoilThing } => {
    let letter = '', stands: SoilThing | undefined;
    for (let y = cy - side; y <= cy + side; y++) for (let x = cx - side; x <= cx + side; x++) {
      const i = y * w + x;
      if (!inside(x, y) || used[i] || (letter && tiles[i] !== letter)) return {};
      letter = tiles[i]!;
      if (on[i] && (!stands || rank[stands.kind] < rank[on[i]!.kind])) stands = on[i];
    }
    return { fruit: FRUITS.find((f) => LETTER[f] === letter), on: stands };
  };
  /** Every cell of a tower standing on tile (cx, cy), its own left out. */
  const cellsOf = (cx: number, cy: number): { fruit?: Fruit; on?: SoilThing }[] => {
    const out = [];
    for (let j = -raw.cells; j <= raw.cells; j++) for (let i = -raw.cells; i <= raw.cells; i++) if (i || j) out.push(cell(cx + i * grid, cy + j * grid));
    return out;
  };

  /** What a tower on tile (cx, cy) would need removed, or undefined when it cannot stand there. */
  const site = (cx: number, cy: number): Set<SoilThing> | undefined => {
    const stands = new Set<SoilThing>();
    for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) {
      if (!inside(x, y) || /[YJx?]/.test(tiles[y * w + x]!)) return undefined;
      for (const t of foot[y * w + x] ?? []) {
        if (t.kind === 'o') return undefined;
        stands.add(t);
      }
    }
    return stands;
  };

  const total = {} as SoilView['total'];
  const areas = {} as Record<Fruit, SoilArea[]>;
  const nx = Math.floor(near.x) - left, ny = Math.floor(near.y) - top;
  for (const fruit of FRUITS) {
    const soil = LETTER[fruit], wet = soil.toUpperCase();
    total[fruit] = { soil_tiles: 0, covered_tiles: 0 };
    for (let y = ny - radius; y <= ny + radius; y++) for (let x = nx - radius; x <= nx + radius; x++) {
      if (!inside(x, y) || tiles[y * w + x] !== soil) continue;
      total[fruit].soil_tiles++;
      if (on[y * w + x]?.kind === 'b') total[fruit].covered_tiles++;
    }
    used.fill(0);
    areas[fruit] = [];
    while (areas[fruit].length < SOIL_AREAS) {
      const sum = new Int32Array((w + 1) * (h + 1));
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x;
        sum[(y + 1) * (w + 1) + x + 1] = (tiles[i] === soil && !used[i] ? 1 : 0) + sum[y * (w + 1) + x + 1]! + sum[(y + 1) * (w + 1) + x]! - sum[y * (w + 1) + x]!;
      }
      const count = (cx: number, cy: number): number => {
        const x0 = Math.max(0, cx - half), y0 = Math.max(0, cy - half), x1 = Math.min(w, cx + half + 1), y1 = Math.min(h, cy + half + 1);
        return x1 > x0 && y1 > y0 ? sum[y1 * (w + 1) + x1]! - sum[y0 * (w + 1) + x1]! - sum[y1 * (w + 1) + x0]! + sum[y0 * (w + 1) + x0]! : 0;
      };
      let best = { n: 0, d: Infinity, x: 0, y: 0 };
      for (let y = ny - radius; y <= ny + radius; y++) for (let x = nx - radius; x <= nx + radius; x++) {
        const n = count(x, y), d = (x - nx) ** 2 + (y - ny) ** 2;
        if (n > best.n || (n === best.n && d < best.d)) best = { n, d, x, y };
      }
      if (best.n < grid * grid) break;
      // A place for the tower, anywhere it still reaches the middle of the patch: first among those reaching half as much
      // soil as the best, then any; nothing in the way first, then the most free whole cells.
      let pick: { x: number; y: number; score: number; free: number; stands: Set<SoilThing> } | undefined;
      for (const least of [best.n / 2, grid * grid]) {
        for (let y = best.y - half; y <= best.y + half; y++) for (let x = best.x - half; x <= best.x + half; x++) {
          const n = count(x, y);
          if (n < least || Math.abs(x - nx) > radius || Math.abs(y - ny) > radius) continue;
          const stands = site(x, y);
          if (!stands) continue;
          const free = cellsOf(x, y).filter((c) => c.fruit === fruit && !c.on).length;
          const score = (stands.size ? 0 : 1e8) + free * 1e5 + n * 100 - Math.min(99, Math.abs(x - best.x) + Math.abs(y - best.y));
          if (!pick || score > pick.score) pick = { x, y, score, free, stands };
        }
        if (pick) break;
      }
      const at = pick ?? best;
      const built = new Set<SoilThing>();
      let soilTiles = 0, covered = 0, wetland = 0;
      for (let y = at.y - half; y <= at.y + half; y++) for (let x = at.x - half; x <= at.x + half; x++) {
        const i = y * w + x;
        if (!inside(x, y)) continue;
        if (tiles[i] === wet) wetland++;
        if (tiles[i] !== soil || used[i]) continue;
        used[i] = 1;
        soilTiles++;
        if (on[i]?.kind === 'b') { covered++; built.add(on[i]!); }
      }
      const place = { x: at.x + left + 0.5, y: at.y + top + 0.5 };
      const way: Record<string, number> = {};
      for (const t of pick?.stands ?? []) way[t.name] = (way[t.name] ?? 0) + 1;
      areas[fruit].push({
        ...(pick ? { ...place, free_cells: pick.free, ...(pick.stands.size ? { in_the_way: way } : {}) } : { no_tower_spot: true as const, patch: place }),
        soil_tiles: soilTiles, own_buildings: built.size, covered_tiles: covered, wetland_tiles: wetland,
      });
    }
  }

  used.fill(0);
  const away = (t: Pos) => Math.hypot(t.x - near.x, t.y - near.y);
  const towers = raw.things
    .filter((t) => t.kind === 'b' && t.name === 'agricultural-tower' && Math.abs(t.x - near.x) <= radius && Math.abs(t.y - near.y) <= radius)
    .filter((t) => { const x = Math.floor(t.x) - left, y = Math.floor(t.y) - top; return inside(x - half, y - half) && inside(x + half, y + half); })
    .sort((a, b) => away(a) - away(b)).slice(0, SOIL_TOWERS)
    .map((t): TowerCells => {
      const out: TowerCells = { x: t.x, y: t.y, free_cells: { yumako: 0, jellynut: 0 }, planted_cells: 0, blocked_cells: {}, not_soil_cells: 0 };
      for (const c of cellsOf(Math.floor(t.x) - left, Math.floor(t.y) - top)) {
        if (!c.fruit) out.not_soil_cells++;
        else if (!c.on) out.free_cells[c.fruit]++;
        else if (c.on.kind === 'p') out.planted_cells++;
        else out.blocked_cells[c.on.name] = (out.blocked_cells[c.on.name] ?? 0) + 1;
      }
      return out;
    });

  return {
    area: { left_top: { x: left, y: top }, right_bottom: { x: left + w, y: top + h } },
    total, yumako: areas.yumako, jellynut: areas.jellynut, towers,
    ...(raw.uncharted ? { uncharted: true } : {}), ...(raw.truncated ? { truncated: true } : {}),
  };
}
