// Building geometry and the read-only senses placing needs: directions, what an item places, the fluid
// connections of pumps, boilers and engines (from the client's own prototype data, never memorised
// offsets), what the build cursor would show (green or red), and where an inserter picks up and drops.
// Pure functions first, then the senses (every Lua chunk only reads).
import type { Bridge } from './bridge.ts';
import { query } from './senses.ts';
import type { Pos, Box } from './senses.ts';

export type Dir = 'north' | 'east' | 'south' | 'west';
export const DIRS: Dir[] = ['north', 'east', 'south', 'west']; // clockwise: R turns the build cursor this way
/** The game's own numbers: 16 directions, the four straight ones are multiples of 4. */
export const DIR_NUM: Record<Dir, number> = { north: 0, east: 4, south: 8, west: 12 };

export const isDir = (d: unknown): d is Dir => typeof d === 'string' && (DIRS as string[]).includes(d);
/** The game's direction number as a straight direction, or null for a diagonal. */
export const dirOf = (n: number): Dir | null => (n % 4 === 0 ? DIRS[(n / 4) % 4] : null);
export const opposite = (d: Dir): Dir => DIRS[(DIRS.indexOf(d) + 2) % 4];
/** The unit step one tile in this direction (north is up: y decreases). */
export const vec = (d: Dir): Pos => ({ north: { x: 0, y: -1 }, east: { x: 1, y: 0 }, south: { x: 0, y: 1 }, west: { x: -1, y: 0 } })[d];
/** How many R presses (clockwise quarter turns) take a held item from one direction to another. */
export const turnsFor = (from: Dir, to: Dir): number => (DIRS.indexOf(to) - DIRS.indexOf(from) + 4) % 4;
export const turn = (d: Dir, quarterTurns: number): Dir => DIRS[(DIRS.indexOf(d) + quarterTurns + 400) % 4];
/** The direction from a tile to a neighbouring tile (the larger difference decides), or null for the same tile. */
export function dirBetween(a: Pos, b: Pos): Dir | null {
  const dx = b.x - a.x, dy = b.y - a.y;
  if (dx === 0 && dy === 0) return null;
  return Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'east' : 'west') : (dy > 0 ? 'south' : 'north');
}
export const tileOf = (p: Pos): Pos => ({ x: Math.floor(p.x), y: Math.floor(p.y) });
export const centre = (t: Pos): Pos => ({ x: Math.floor(t.x) + 0.5, y: Math.floor(t.y) + 0.5 });

/** What the client's prototype data says about an entity (read-only). */
export type Proto = {
  name: string;
  item: string | null; // the item that places it
  supportsDirection: boolean;
  box: Box; // collision box facing north
  fluidboxes: { production: string; conns: { positions: Pos[]; dir: Dir; flow: string }[] }[];
  supplyArea?: number; // electric poles: half side of the powered square
  wireReach?: number;
  maxUnderground?: number;
  pickup?: Pos; drop?: Pos; // inserters, facing north
};

/** One fluid connection of a placed entity: the tile of the entity it sits on and the way it points. */
export type Conn = { fluidbox: number; tile: Pos; dir: Dir; flow: string };

/** Connections of an entity of this prototype at this position and direction. positions[] in the prototype are listed per
 *  rotation (north, east, south, west), the direction is for north and turns with the entity. */
export function connections(proto: Proto, at: Pos, dir: Dir): Conn[] {
  const r = DIRS.indexOf(dir);
  const out: Conn[] = [];
  proto.fluidboxes.forEach((f, i) => {
    for (const c of f.conns) {
      const p = c.positions[r] ?? c.positions[0];
      out.push({ fluidbox: i, tile: { x: at.x + p.x, y: at.y + p.y }, dir: turn(c.dir, r), flow: c.flow });
    }
  });
  return out;
}

/** The tile a connection leads to (where the other entity's matching connection must sit). */
export const target = (c: Conn): Pos => ({ x: c.tile.x + vec(c.dir).x, y: c.tile.y + vec(c.dir).y });

/** Collision box of a placed entity: the north box turned with the direction. */
export function boxAt(proto: Proto, at: Pos, dir: Dir): Box {
  const b = proto.box, r = DIRS.indexOf(dir);
  const rot = (p: Pos): Pos => [p, { x: -p.y, y: p.x }, { x: -p.x, y: -p.y }, { x: p.y, y: -p.x }][r];
  const a = rot(b.left_top), c = rot(b.right_bottom);
  return { left_top: { x: at.x + Math.min(a.x, c.x), y: at.y + Math.min(a.y, c.y) }, right_bottom: { x: at.x + Math.max(a.x, c.x), y: at.y + Math.max(a.y, c.y) } };
}
export const overlaps = (a: Box, b: Box, eps = 0.05): boolean =>
  a.left_top.x < b.right_bottom.x - eps && b.left_top.x < a.right_bottom.x - eps && a.left_top.y < b.right_bottom.y - eps && b.left_top.y < a.right_bottom.y - eps;

/** Entities of even size sit on tile corners, odd on tile centres: the position the game would snap a click to. */
export function snap(proto: Proto, dir: Dir, p: Pos): Pos {
  const b = boxAt(proto, { x: 0, y: 0 }, dir);
  const w = Math.ceil(b.right_bottom.x - b.left_top.x - 0.3), h = Math.ceil(b.right_bottom.y - b.left_top.y - 0.3); // collision boxes are a little smaller than their tiles
  return { x: w % 2 === 1 ? Math.floor(p.x) + 0.5 : Math.round(p.x), y: h % 2 === 1 ? Math.floor(p.y) + 0.5 : Math.round(p.y) };
}

/**
 * Where entity B must stand and which way it must face so that its fluid connection joins connection `from` of an entity already
 * placed. Every (direction, connection) of B that fits is returned, with its own other connections.
 */
export function joinTo(from: Conn, b: Proto, wanted?: { fluidbox?: number }): { position: Pos; direction: Dir; conns: Conn[] }[] {
  const t = target(from);
  const out: { position: Pos; direction: Dir; conns: Conn[] }[] = [];
  for (const d of DIRS) {
    const probe = connections(b, { x: 0, y: 0 }, d);
    for (const c of probe) {
      if (c.dir !== opposite(from.dir)) continue;
      if (wanted?.fluidbox !== undefined && c.fluidbox !== wanted.fluidbox) continue;
      const position = { x: t.x - c.tile.x, y: t.y - c.tile.y };
      out.push({ position, direction: d, conns: connections(b, position, d) });
    }
  }
  return out;
}

// ---------- senses (read-only Lua) ----------

const PROTO = `local out = {}
for _, n in ipairs(A.names) do
  local p = prototypes.entity[n]
  if p then
    local fbs = {}
    for i, f in ipairs(p.fluidbox_prototypes or {}) do
      local cs = {}
      for _, c in ipairs(f.pipe_connections) do
        local ps = {}
        for k = 1, 4 do ps[k] = {x = c.positions[k].x, y = c.positions[k].y} end
        cs[#cs+1] = {positions = ps, dir = c.direction, flow = c.flow_direction}
      end
      fbs[i] = {production = f.production_type, conns = cs}
    end
    local items = p.items_to_place_this
    local cb = p.collision_box
    local pick, drop = p.inserter_pickup_position, p.inserter_drop_position
    out[n] = {name = n, item = items and items[1] and (items[1].name or items[1]) or false,
      supports_direction = p.supports_direction and true or false,
      box = {left_top = {x = cb.left_top.x, y = cb.left_top.y}, right_bottom = {x = cb.right_bottom.x, y = cb.right_bottom.y}},
      fluidboxes = fbs, supply_area = p.get_supply_area_distance and p.get_supply_area_distance() or nil,
      wire = p.get_max_wire_distance and p.get_max_wire_distance() or nil,
      max_underground = p.max_underground_distance or nil,
      pickup = pick and {x = pick[1] or pick.x, y = pick[2] or pick.y} or nil,
      drop = drop and {x = drop[1] or drop.x, y = drop[2] or drop.y} or nil}
  end
end
return helpers.table_to_json(out)`;

const cache = new WeakMap<Bridge, Map<string, Proto | null>>();
/** Prototype facts for entity names, cached per bridge (prototypes never change while a client runs). Unknown names are left out. */
export async function protos(b: Bridge, names: string[]): Promise<Record<string, Proto>> {
  let c = cache.get(b);
  if (!c) cache.set(b, (c = new Map()));
  const missing = names.filter((n) => !c!.has(n));
  if (missing.length) {
    const r = await query(b, PROTO, { names: missing });
    for (const n of missing) {
      const x = r[n];
      c.set(n, x ? {
        name: n, item: x.item || null, supportsDirection: x.supports_direction, box: x.box,
        fluidboxes: ((Array.isArray(x.fluidboxes) ? x.fluidboxes : []) as { production: string; conns: { positions: Pos[]; dir: number; flow: string }[] }[])
          .map((f) => ({ production: f.production, conns: f.conns.map((k) => ({ ...k, dir: dirOf(k.dir)! })) })), supplyArea: x.supply_area, wireReach: x.wire, maxUnderground: x.max_underground,
        pickup: x.pickup, drop: x.drop,
      } : null);
    }
  }
  const out: Record<string, Proto> = {};
  for (const n of names) { const p = c.get(n); if (p) out[n] = p; }
  return out;
}

const CAN_PLACE = `local P = game.get_player(A.player)
local out = {}
for i, c in ipairs(A.list) do
  local ok = P.surface.can_place_entity{name = c.name, position = c.position, direction = c.direction, force = P.force,
    build_check_type = defines.build_check_type.manual}
  local why
  if not ok then -- what a player sees under a red ghost: the entities and trees in the way
    local p = prototypes.entity[c.name]
    local cb = p and p.collision_box
    if cb then
      local hit = {}
      local r = math.max(cb.right_bottom.x - cb.left_top.x, cb.right_bottom.y - cb.left_top.y) / 2
      for _, e in ipairs(P.surface.find_entities_filtered{position = c.position, radius = r + 0.5}) do
        if e.type ~= 'character' and e.type ~= 'resource' and e.type ~= 'item-entity' and e.type ~= 'corpse' then hit[#hit+1] = e.name end
        if #hit >= 3 then break end
      end
      if #hit > 0 then why = table.concat(hit, ', ') end
    end
  end
  out[i] = {ok, why or false}
end
return helpers.table_to_json(out)`;

/** What the build cursor would show at each place: green (ok) or red, and the names of what is in the way when red. */
export async function canPlace(b: Bridge, player: string, list: { name: string; position: Pos; direction: Dir }[]): Promise<{ ok: boolean; blockedBy?: string }[]> {
  if (!list.length) return [];
  const r: [boolean, string | false][] = await query(b, CAN_PLACE, { player, list: list.map((c) => ({ name: c.name, position: c.position, direction: DIR_NUM[c.direction] })) });
  return r.map(([ok, why]) => (ok ? { ok } : { ok, blockedBy: why || undefined }));
}

/** Where an inserter picks up and drops: the tiles its arm points at (what the game draws when it is hovered). */
const INSERTER_ENDS = `local P = game.get_player(A.player)
local e = P.surface.find_entities_filtered{position = A.position, radius = 0.4, name = A.name}[1]
if not e then return '{}' end
return helpers.table_to_json{pickup = e.pickup_position, drop = e.drop_position, direction = e.direction, position = e.position,
  pickup_target = (function() local t = e.pickup_target return t and {name = t.name, position = t.position} or nil end)(),
  drop_target = (function() local t = e.drop_target return t and {name = t.name, position = t.position} or nil end)()}`;
export type InserterEnds = { pickup: Pos; drop: Pos; direction: number; position: Pos; pickup_target?: { name: string; position: Pos }; drop_target?: { name: string; position: Pos } };
export async function inserterEnds(b: Bridge, player: string, e: { name: string; position: Pos }): Promise<InserterEnds | null> {
  const r = await query(b, INSERTER_ENDS, { player, position: e.position, name: e.name });
  return r.pickup ? r : null;
}

// Charted water and the pump spots beside it: what a player sees as green pump ghosts along a shore.
const SHORE = `local P = game.get_player(A.player)
local s, f = P.surface, P.force
local function charted(x, y) return f.is_chunk_charted(s, {math.floor(x / 32), math.floor(y / 32)}) end
local water, key = {}, {}
for _, t in ipairs(s.find_tiles_filtered{area = {A.box.left_top, A.box.right_bottom}, collision_mask = 'player'}) do
  local p = t.position
  if charted(p.x, p.y) then
    water[#water+1] = {math.floor(p.x), math.floor(p.y)}
    key[math.floor(p.x) .. ',' .. math.floor(p.y)] = true
  end
end
local near = A.near
table.sort(water, function(a, b) return (a[1] - near.x)^2 + (a[2] - near.y)^2 < (b[1] - near.x)^2 + (b[2] - near.y)^2 end)
local seen, out, checks = {}, {}, 0
for i = 1, math.min(#water, A.scan) do
  local w = water[i]
  for _, d in ipairs{{0, -1}, {1, 0}, {0, 1}, {-1, 0}} do
    local x, y = w[1] + d[1], w[2] + d[2]
    local k = x .. ',' .. y
    if not key[k] and not seen[k] and charted(x, y) then
      seen[k] = true
      local pos = {x + 0.5, y + 0.5}
      for _, dir in ipairs{0, 4, 8, 12} do
        checks = checks + 1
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

export type ShoreSpot = { position: Pos; direction: Dir };
/** Valid offshore-pump spots (green ghost) on charted shore inside `box`, nearest to `near` first. `water` counts the water tiles seen. */
export async function shoreSpots(b: Bridge, player: string, box: Box, near: Pos, limit = 12, scan = 250): Promise<{ spots: ShoreSpot[]; water: number }> {
  const r = await query(b, SHORE, { player, box, near, limit, scan });
  const spots = (Array.isArray(r.spots) ? r.spots : []).map((s: { x: number; y: number; dir: number }) => ({ position: { x: s.x, y: s.y }, direction: dirOf(s.dir)! }));
  return { spots, water: r.water };
}
