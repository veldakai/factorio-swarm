import { Cancelled, type StopReason } from './cancel.ts';
import type { Player, Result } from './player.ts';
// Building geometry and the read-only senses placing needs: directions, what an item places, the fluid
// connections of pumps, boilers and engines (from the client's own prototype data, never memorised
// offsets), what the build cursor would show (green or red), and where an inserter picks up and drops.
// Pure functions first, then the senses (every Lua chunk only reads).
import type { Bridge } from './bridge.ts';
import { beltsStood, mendBelts, withMend, type Stood } from './routines/belt-guard.ts';
import { areaWords, AREAS_BUILD_MS, boxInAreas, demolisherAreas } from './demolishers.ts';
import { query, CHARTED } from './senses.ts';
import { FLUID_LUA } from './fluid-lua.ts';
import type { Pos, Box } from './senses.ts';

export type Dir = 'north' | 'east' | 'south' | 'west';
export const DIRS: Dir[] = ['north', 'east', 'south', 'west']; // clockwise: R turns the build cursor this way
/** The game's own numbers: 16 directions, the four straight ones are multiples of 4. */
export const DIR_NUM: Record<Facing, number> = { north: 0, 'north-east': 2, east: 4, 'south-east': 6, south: 8, 'south-west': 10, west: 12, 'north-west': 14 };
/** Every way a thing can face that has a name: the four straight ones and, for things that turn in steps of 45 degrees, those between. */
export type Facing = Dir | 'north-east' | 'south-east' | 'south-west' | 'north-west';
export const FACINGS = Object.keys(DIR_NUM) as Facing[];
export const isFacing = (d: unknown): d is Facing => (FACINGS as unknown[]).includes(d);
/** The name of the game's direction number; null for one of the odd sixteenths. */
export const facingName = (n: number): Facing | null => (n % 2 === 0 ? FACINGS[(n % 16) / 2] ?? null : null);
/** R presses on the thing in the hand, from one direction number to another, when a press adds `step` (4, or 2 for 45 degree things). */
export const pressesFor = (from: number, to: number, step = 4): number => Math.ceil(((to - from + 16) % 16) / step);
/** Presses R until the thing faces `want`, reading it after each press (press resolves to the direction now, null when it did not
 *  change). At most 8 presses; gives up as soon as the thing is back where it was before, since more presses only repeat that. */
export async function turnTo(want: number, from: number, press: () => Promise<number | null>): Promise<{ ok: boolean; at: number; presses: number; why?: 'stuck' | 'never' }> {
  let at = from, presses = 0;
  const seen = new Set([from]);
  while (at !== want) {
    if (presses >= 8) return { ok: false, at, presses, why: 'never' };
    const next = await press();
    presses++;
    if (next === null) return { ok: false, at, presses, why: 'stuck' };
    at = next;
    if (at !== want && seen.has(at)) return { ok: false, at, presses, why: 'never' };
    seen.add(at);
  }
  return { ok: true, at, presses };
}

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

// ---------- a belt into the side of an underground ----------
// An underground end takes a belt from the side on one lane only: the half under its hood is shut. An entrance has its hood in front
// (the way it faces), so it takes the half behind; an exit has its hood behind, so it takes the half in front.
export type Lane = 'left' | 'right';
export type UnderEnd = 'input' | 'output';
/** Which lane (left or right as the items travel) of a belt running `feed` gets into an underground end facing `facing`. null: not from the side. */
export function laneIn(end: UnderEnd, facing: Dir, feed: Dir): Lane | null {
  const open = end === 'input' ? opposite(facing) : facing;
  return turn(feed, -1) === open ? 'left' : turn(feed, 1) === open ? 'right' : null;
}

/** A belt whose front tile is an underground end it meets from the side. x, y: the underground; left, right: the items seen on the belt's lanes. */
export type SideFeed = { x: number; y: number; end: UnderEnd; facing: number; feed: number; left?: string[]; right?: string[] };
const sideOfFeed = (s: SideFeed): { in: Lane; shut: Lane } | null => {
  const facing = dirOf(s.facing), feed = dirOf(s.feed), lane = facing && feed ? laneIn(s.end, facing, feed) : null;
  return lane ? { in: lane, shut: lane === 'left' ? 'right' : 'left' } : null;
};
const REMEDY = 'put a plain belt that turns in front of it';
const some = (l: unknown): string[] => (Array.isArray(l) ? [...new Set(l as string[])] : []);
/** For a look: one line for each underground where items lie on the lane that cannot get in. */
export function shutSaid(sides: unknown): string[] {
  const out = new Set<string>();
  for (const s of Array.isArray(sides) ? (sides as SideFeed[]) : []) {
    const l = sideOfFeed(s), items = l ? some(s[l.shut]) : [];
    if (items.length) out.add(`only one lane enters the underground at ${s.x}, ${s.y} from the side; these items lie on the other lane and stop there: ${items.join(', ')}; ${REMEDY}`);
  }
  return [...out];
}

/** Lua, for a sense that has `shown`: sideFeed(surface, belt) is the SideFeed record of a belt or underground exit that meets an underground end from the side, with what its two lanes carry; else nil. */
export const SIDE_FEED = `local function sideFeed(surf, e)
  local d = ({[0] = {0, -1}, [4] = {1, 0}, [8] = {0, 1}, [12] = {-1, 0}})[e.direction]
  if not d or not (e.type == 'transport-belt' or (e.type == 'underground-belt' and e.belt_to_ground_type == 'output')) then return nil end
  local u = surf.find_entities_filtered{type = 'underground-belt', position = {e.position.x + d[1], e.position.y + d[2]}, limit = 1}[1]
  if not u or not shown(u) or u.direction % 8 == e.direction % 8 then return nil end
  local function lane(i) local t = {} for _, c in ipairs(e.get_transport_line(i).get_contents()) do t[#t + 1] = c.name end return t end
  return {x = u.position.x, y = u.position.y, ['end'] = u.belt_to_ground_type, facing = u.direction, feed = e.direction, left = lane(1), right = lane(2)}
end
`;

// What stands on a few tiles that carries a belt line, as far as the player is shown it.
const BELTS_AT = `local P = game.get_player(A.player)
${CHARTED}local out = {}
for _, t in ipairs(A.tiles) do
  local e = P.surface.find_entities_filtered{type = {'transport-belt', 'underground-belt'}, position = {t.x, t.y}, limit = 1}[1]
  if e and shown(e) then out[#out + 1] = {x = e.position.x, y = e.position.y, direction = e.direction, ['end'] = e.type == 'underground-belt' and e.belt_to_ground_type or nil} end
end
return helpers.table_to_json(out)`;

/** A belt tile as planned: `end` is set for an underground. */
export type BeltAt = Pos & { direction: Dir; end?: UnderEnd };
const keyOf = (p: Pos) => `${Math.floor(p.x)},${Math.floor(p.y)}`;
/** The belts and underground ends standing on these tiles. Look at the land first. */
export async function beltsAt(b: Bridge, player: string, tiles: Pos[]): Promise<BeltAt[]> {
  const read: unknown = await query(b, BELTS_AT, { player, tiles: tiles.map(centre) });
  return (Array.isArray(read) ? (read as { x: number; y: number; direction: number; end?: UnderEnd }[]) : []).flatMap((r) => {
    const direction = dirOf(r.direction);
    return direction ? [{ x: r.x, y: r.y, direction, ...(r.end ? { end: r.end } : {}) }] : [];
  });
}
/** For a builder: where a belt of `mine`, or a standing one against an underground of `mine`, runs into the side of an underground end.
 *  Reads the belts beside them; [] when that read fails (a note is never worth a failed build). */
export async function sideNotes(b: Bridge, player: string, mine: BeltAt[]): Promise<string[]> {
  if (!mine.length) return [];
  try {
    const want = new Map<string, Pos>();
    const add = (p: Pos) => want.set(keyOf(p), p);
    for (const m of mine) {
      if (m.end !== 'input') add({ x: m.x + vec(m.direction).x, y: m.y + vec(m.direction).y });
      if (m.end) for (const q of [-1, 1]) add({ x: m.x + vec(turn(m.direction, q)).x, y: m.y + vec(turn(m.direction, q)).y });
    }
    const all = new Map<string, BeltAt>((await beltsAt(b, player, [...want.values()])).map((r) => [keyOf(r), r]));
    const own = new Set(mine.map(keyOf));
    for (const m of mine) all.set(keyOf(m), m);
    const out: string[] = [];
    for (const [key, f] of all) {
      if (f.end === 'input') continue;
      const u = all.get(keyOf({ x: f.x + vec(f.direction).x, y: f.y + vec(f.direction).y }));
      if (!u?.end || !(own.has(key) || own.has(keyOf(u))) || !laneIn(u.end, u.direction, f.direction)) continue;
      out.push(`the belt at ${centre(f).x}, ${centre(f).y} runs into the side of the underground at ${centre(u).x}, ${centre(u).y}: only one lane enters from the side; ${REMEDY}`);
    }
    return out;
  } catch { return []; }
}

/** What the client's prototype data says about an entity (read-only). */
export type Proto = {
  name: string;
  item: string | null; // the item that places it
  supportsDirection: boolean;
  box: Box; // collision box facing north
  tileWidth?: number; tileHeight?: number; // the tiles it takes facing north (always set by protos)
  fluidboxes: { production: string; conns: { positions: Pos[]; dir: Dir; flow: string }[] }[];
  supplyArea?: number; // electric poles: half side of the powered square
  wireReach?: number;
  maxUnderground?: number;
  /** Pipe-to-ground: the farthest its other end may be, in tiles. */
  pipeUnderground?: number;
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
export function boxAt(proto: Proto, at: Pos, dir: Facing): Box {
  const b = proto.box, r = Math.floor(DIR_NUM[dir] / 4); // a diagonal one is told by the straight way before it
  const rot = (p: Pos): Pos => [p, { x: -p.y, y: p.x }, { x: -p.x, y: -p.y }, { x: p.y, y: -p.x }][r];
  const a = rot(b.left_top), c = rot(b.right_bottom);
  return { left_top: { x: at.x + Math.min(a.x, c.x), y: at.y + Math.min(a.y, c.y) }, right_bottom: { x: at.x + Math.max(a.x, c.x), y: at.y + Math.max(a.y, c.y) } };
}
export const overlaps = (a: Box, b: Box, eps = 0.05): boolean =>
  a.left_top.x < b.right_bottom.x - eps && b.left_top.x < a.right_bottom.x - eps && a.left_top.y < b.right_bottom.y - eps && b.left_top.y < a.right_bottom.y - eps;

/** An even side sits on a tile corner, an odd one on a tile centre: the position the game would snap a click to. */
export function snap(proto: Proto, dir: Facing, p: Pos): Pos {
  if (DIR_NUM[dir] % 4) return centre(p); // between two straight ways a thing sits on a tile centre (measured, flamethrower turret)
  const side = proto.supportsDirection && (dir === 'east' || dir === 'west');
  const [w, h] = side ? [proto.tileHeight ?? 1, proto.tileWidth ?? 1] : [proto.tileWidth ?? 1, proto.tileHeight ?? 1];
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
      tile_width = p.tile_width, tile_height = p.tile_height,
      fluidboxes = fbs, supply_area = p.get_supply_area_distance and p.get_supply_area_distance() or nil,
      wire = p.get_max_wire_distance and p.get_max_wire_distance() or nil,
      max_underground = p.max_underground_distance or nil,
      pipe_underground = (function() -- a pipe-to-ground keeps it on its underground connection
        for _, f in ipairs(p.fluidbox_prototypes or {}) do
          for _, c in ipairs(f.pipe_connections) do if c.connection_type == 'underground' then return c.max_underground_distance end end
        end
      end)(),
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
        name: n, item: x.item || null, supportsDirection: x.supports_direction, box: x.box, tileWidth: x.tile_width, tileHeight: x.tile_height,
        fluidboxes: ((Array.isArray(x.fluidboxes) ? x.fluidboxes : []) as { production: string; conns: { positions: Pos[]; dir: number; flow: string }[] }[])
          .map((f) => ({ production: f.production, conns: f.conns.map((k) => ({ ...k, dir: dirOf(k.dir)! })) })), supplyArea: x.supply_area, wireReach: x.wire, maxUnderground: x.max_underground, pipeUnderground: x.pipe_underground,
        pickup: x.pickup, drop: x.drop,
      } : null);
    }
  }
  const out: Record<string, Proto> = {};
  for (const n of names) { const p = c.get(n); if (p) out[n] = p; }
  return out;
}

const CAN_PLACE = `local P = game.get_player(A.player)
${CHARTED}local out = {}
${FLUID_LUA}-- a pipe the game refuses on a free tile: the two fluids it would join there, as alt mode shows them on the neighbours
local function mixes(c)
  local t = prototypes.entity[c.name] and prototypes.entity[c.name].type
  if t ~= 'pipe' and t ~= 'pipe-to-ground' then return end
  local x, y = c.position.x, c.position.y
  local tile = P.surface.get_tile(math.floor(x), math.floor(y))
  if tile.prototype.fluid then return end -- water: the plain refusal
  local first
  for _, e in ipairs(P.surface.find_entities_filtered{force = P.force, area = {{x - 5, y - 5}, {x + 5, y + 5}}}) do
    if e.type ~= 'entity-ghost' and e.fluids_count > 0 and shown(e) then
      for _, box in ipairs(boxes(e)) do
        for _, k in ipairs(box.conns) do
          local at = k.target_position
          if box.fluid and k.connection_type == 'normal' and at and math.abs(at.x - x) < 0.1 and math.abs(at.y - y) < 0.1 then
            -- a pipe-to-ground opens to one side only, the way it faces
            local dx, dy = k.position.x - x, k.position.y - y
            local from = math.abs(dx) > math.abs(dy) and (dx > 0 and 4 or 12) or (dy > 0 and 8 or 0)
            if t == 'pipe' or from == c.direction then
              local pipe = e.type == 'pipe' or e.type == 'pipe-to-ground'
              local who = pipe and 'pipe' or ((box.flow or k.flow_direction) == 'output' and 'output' or 'input') .. ' of ' .. e.name
              local said = box.fluid .. ' (' .. who .. ' at ' .. e.position.x .. ',' .. e.position.y .. ')'
              if first and first.fluid ~= box.fluid then return 'would join ' .. first.said .. ' and ' .. said end
              first = first or {fluid = box.fluid, said = said}
            end
          end
        end
      end
    end
  end
end
local function known(c) -- the whole footprint is on the map
  local p = prototypes.entity[c.name]
  local cb = p and p.collision_box
  local r = cb and math.max(cb.right_bottom.x, cb.right_bottom.y, -cb.left_top.x, -cb.left_top.y) or 0
  local x, y = c.position.x, c.position.y
  return charted(x - r, y - r) and charted(x + r, y - r) and charted(x - r, y + r) and charted(x + r, y + r)
end
for i, c in ipairs(A.list) do
  if not known(c) then
    out[i] = {false, false, true}
  else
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
        if e.type ~= 'character' and e.type ~= 'resource' and e.type ~= 'item-entity' and e.type ~= 'corpse' and shown(e) then hit[#hit+1] = e.name end
        if #hit >= 3 then break end
      end
      if #hit > 0 then why = table.concat(hit, ', ') end
    end
  end
  local mix
  if not ok and not why then mix = mixes(c) end
  out[i] = {ok, why or false, false, mix}
  end
end
return helpers.table_to_json(out)`;

/** What a caller says for a place that is not on the player's map. */
export const NOT_CHARTED = 'not charted yet: walk there or open the map first';

/** Lua, from the prototypes only: whether the game swaps a standing entity of prototype `old` for one of `new` by hand (fast replace):
 *  same type, same fast_replaceable_group, same collision box. The same prototype is no swap. */
export const SWAPS = `local function swaps(old, new)
  if not (old and new) or old.name == new.name or old.type ~= new.type then return false end
  if not old.fast_replaceable_group or old.fast_replaceable_group ~= new.fast_replaceable_group then return false end
  local a, b = old.collision_box, new.collision_box
  return a.left_top.x == b.left_top.x and a.left_top.y == b.left_top.y and a.right_bottom.x == b.right_bottom.x and a.right_bottom.y == b.right_bottom.y
end
`;

/** Lua, after SWAPS: why a swap the game allows is still refused (a lower tier, or electric turned burner), or nil. */
export const WORSE = `local function worse(old, new)
  local p = new
  for _ = 1, 10 do -- next_upgrade leading from the new one to the old one: the new one is the lower tier
    p = p.next_upgrade
    if not p then break end
    if p.name == old.name then return new.name .. ' is a lower tier than the ' .. old.name .. ' that stands: upgrade never downgrades' end
  end
  if old.electric_energy_source_prototype and new.burner_prototype then return old.name .. ' is electric and ' .. new.name .. ' burns fuel: upgrade does not swap that' end
end
`;

/** The standing own thing centred on a spot that the item's entity would replace (its name), or false. */
export const REPLACEABLE = `local P = game.get_player(A.player)
${SWAPS}local new = prototypes.item[A.item] and prototypes.item[A.item].place_result
for _, e in ipairs(P.surface.find_entities_filtered{position = A.position, force = P.force}) do
  if swaps(e.prototype, new) and math.abs(e.position.x - A.position.x) < 0.1 and math.abs(e.position.y - A.position.y) < 0.1 then
    return helpers.table_to_json{name = e.name, new = new.name}
  end
end
return 'false'`;

export const upgradeHint = (old: string, item: string): string => `${old} stands there: use upgrade with "${item}" to swap it where it stands`;

/** The words for a click that put nothing down, from what canPlace says about the spot. A pipe that would join two fluids says so,
 *  and not "not placed": nothing is retried and no water or reach is guessed for it. */
export function notPlaced(why: { blockedBy?: string; uncharted?: boolean; mixes?: string } | undefined): string {
  if (why?.mixes) return why.mixes;
  return `not placed (blocked or out of reach)${why?.uncharted ? `: ${NOT_CHARTED}` : why?.blockedBy ? `: ${why.blockedBy} in the way` : ''}`;
}

/** What the build cursor would show at each place: green (ok) or red, and the names of what the player would see in the way when red.
 *  A place on uncharted land is not asked about at all: uncharted. One in the area of a living demolisher is red too, though the game
 *  would allow it: guarded, in words (a character may stand there). */
export async function canPlace(b: Bridge, player: string, list: { name: string; position: Pos; direction: Facing }[]): Promise<{ ok: boolean; blockedBy?: string; uncharted?: boolean; guarded?: string; mixes?: string }[]> {
  if (!list.length) return [];
  const r: [boolean, string | false, boolean?, string?][] = await query(b, CAN_PLACE, { player, list: list.map((c) => ({ name: c.name, position: c.position, direction: DIR_NUM[c.direction] })) });
  const guarded = await guardedPlaces(b, player, list.map((c) => (c.name === 'character' ? undefined : c)));
  return r.map(([ok, why, uncharted, mixes], i) => (guarded[i] ? { ok: false, blockedBy: guarded[i], guarded: guarded[i] } : ok ? { ok } : uncharted ? { ok, uncharted } : mixes ? { ok, mixes } : { ok, blockedBy: why || undefined }));
}

/** For each thing that would lie in the area of a living demolisher, some of it or all: the area in words (demolishers.ts). surface: where the body was just seen. */
export async function guardedPlaces(b: Bridge, player: string, list: ({ name: string; position: Pos } | undefined)[], surface?: string): Promise<(string | undefined)[]> {
  const areas = await demolisherAreas(b, player, { surface, maxAgeMs: AREAS_BUILD_MS });
  if (!areas.chunks.size) return list.map(() => undefined);
  const known = await protos(b, [...new Set(list.flatMap((c) => (c ? [c.name] : [])))]);
  return list.map((c) => {
    if (!c) return undefined;
    const { x, y } = c.position, k = known[c.name]?.box; // whichever way it faces
    const r = k ? Math.max(k.right_bottom.x, k.right_bottom.y, -k.left_top.x, -k.left_top.y) : 0.5;
    return boxInAreas(areas, { left_top: { x: x - r, y: y - r }, right_bottom: { x: x + r, y: y + r } }) ? areaWords(areas, c.position) : undefined;
  });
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

/** Lua for both shore reads (needs P, s = P.surface, A.box, A.near, A.scan; A.avoid and A.avoid_r optional): `water` the charted water
 *  tiles in the box, `wet` their keys, `charted`, and `shore` the A.scan water tiles with land beside them nearest A.near. Water is
 *  any tile with a fluid: shallow water (gleba's wetlands) can be walked through. Read-only. */
export const SHORE_TILES = `local names = {}
for name, p in pairs(prototypes.tile) do if p.fluid then names[#names+1] = name end end
local chunks = {}
local function charted(x, y)
  local cx, cy = math.floor(x / 32), math.floor(y / 32)
  local k = cx * 4194304 + cy
  if chunks[k] == nil then chunks[k] = P.force.is_chunk_charted(s, {cx, cy}) end
  return chunks[k]
end
local water, wet = {}, {}
for _, t in ipairs(s.find_tiles_filtered{area = {A.box.left_top, A.box.right_bottom}, name = names}) do
  local p = t.position
  local x, y = math.floor(p.x), math.floor(p.y)
  if charted(x, y) then
    water[#water+1] = {x, y}
    wet[x * 4194304 + y] = true
  end
end
local x0, y0 = math.floor(A.box.left_top.x), math.floor(A.box.left_top.y)
local x1, y1 = math.ceil(A.box.right_bottom.x) - 1, math.ceil(A.box.right_bottom.y) - 1
local function land(x, y) return x >= x0 and y >= y0 and x <= x1 and y <= y1 and not wet[x * 4194304 + y] and charted(x, y) end
local near, avoid, r2 = A.near, A.avoid or {}, (A.avoid_r or 0)^2
-- by whole tiles of distance, so that nothing has to sort tens of thousands of tiles
local rings, last = {}, 0
for _, w in ipairs(water) do
  local x, y = w[1], w[2]
  if land(x, y - 1) or land(x + 1, y) or land(x, y + 1) or land(x - 1, y) then
    local skip = false
    for _, a in ipairs(avoid) do if (x + 0.5 - a.x)^2 + (y + 0.5 - a.y)^2 < r2 then skip = true break end end
    if not skip then
      local b = math.floor(math.sqrt((x - near.x)^2 + (y - near.y)^2))
      rings[b] = rings[b] or {}
      rings[b][#rings[b]+1] = w
      if b > last then last = b end
    end
  end
end
local shore = {}
for b = 0, last do
  for _, w in ipairs(rings[b] or {}) do
    if #shore >= A.scan then break end
    shore[#shore+1] = w
  end
end
`;

// Charted water and the pump spots beside it: what a player sees as green pump ghosts along a shore.
const SHORE = `local P = game.get_player(A.player)
local s = P.surface
${SHORE_TILES}local seen, out = {}, {}
for _, w in ipairs(shore) do
  for _, d in ipairs{{0, -1}, {1, 0}, {0, 1}, {-1, 0}} do
    local x, y = w[1] + d[1], w[2] + d[2]
    local k = x * 4194304 + y
    if not wet[k] and not seen[k] and charted(x, y) then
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

export type ShoreSpot = { position: Pos; direction: Dir };
/** Valid offshore-pump spots (green ghost) on charted shore inside `box`, nearest to `near` first. `water` counts the water tiles seen. */
export async function shoreSpots(b: Bridge, player: string, box: Box, near: Pos, limit = 12, scan = 250): Promise<{ spots: ShoreSpot[]; water: number }> {
  const r = await query(b, SHORE, { player, box, near, limit, scan });
  const spots = (Array.isArray(r.spots) ? r.spots : []).map((s: { x: number; y: number; dir: number }) => ({ position: { x: s.x, y: s.y }, direction: dirOf(s.dir)! }));
  return { spots, water: r.water };
}

// ---------- belts ----------

export type BeltHands = Pick<Player, 'self' | 'view' | 'toScreen' | 'hover' | 'walkTo' | 'pickItem' | 'closeGui' | 'clearCursor' | 'tap' | 'seq' | 'nearby'
  | 'place' | 'rotateEntity' | 'releaseAll' | 'bridge' | 'name' | 'until' | 'aim' | 'toWorld' | 'onScreen'>;
export type BeltOptions = {
  /** Direction of the last belt (default: the way the run was going), for a belt that feeds something. */
  endDirection?: Dir;
  maxSeconds?: number;
  now?: () => number;
  /** The belt item to lay (default transport-belt). */
  item?: string;
  /** Asked once with the chosen run, before anything is built: a text holds the run back and is the reason. Only the lay_belt tool sets it. */
  holds?: (route: BeltTile[]) => Promise<string | undefined>;
};
export type BeltTile = { tile: Pos; direction: Dir };
export type BeltResult = Result<{ tiles: number; placed: number; corrected: number; seconds: number; tilesPerSecond: number; path: BeltTile[]; side_feeds?: string[] }>
  | { ok: false; reason: string; placed: number; corrected: number; seconds: number; tilesPerSecond: number; built?: BeltTile[]; blockedAt?: Pos; interrupted?: StopReason };

/** The tiles of an L-shaped run from a to b (inclusive), x first or y first, each with the direction toward the next tile. */
export function lRoute(a: Pos, b: Pos, xFirst: boolean, endDirection?: Dir): BeltTile[] {
  const A = tileOf(a), B = tileOf(b);
  const tiles: Pos[] = [A];
  let c = A;
  const walkX = () => { while (c.x !== B.x) { c = { x: c.x + Math.sign(B.x - c.x), y: c.y }; tiles.push(c); } };
  const walkY = () => { while (c.y !== B.y) { c = { x: c.x, y: c.y + Math.sign(B.y - c.y) }; tiles.push(c); } };
  if (xFirst) { walkX(); walkY(); } else { walkY(); walkX(); }
  return tiles.map((t, i) => {
    const next = tiles[i + 1];
    const d = next ? dirBetween(t, next)! : (endDirection ?? (i > 0 ? dirBetween(tiles[i - 1], t)! : 'east'));
    return { tile: t, direction: d };
  });
}

/** Splits a run into pieces that one standing place can reach: every tile within `reach` of the piece's middle. */
export function chunks(route: BeltTile[], reach: number): BeltTile[][] {
  const out: BeltTile[][] = [];
  let cur: BeltTile[] = [];
  const mid = (c: BeltTile[]) => ({ x: (c[0].tile.x + c[c.length - 1].tile.x) / 2 + 0.5, y: (c[0].tile.y + c[c.length - 1].tile.y) / 2 + 0.5 });
  for (const t of route) {
    const next = [...cur, t];
    const m = mid(next);
    if (cur.length && next.some((x) => Math.hypot(x.tile.x + 0.5 - m.x, x.tile.y + 0.5 - m.y) > reach)) { out.push(cur); cur = [t]; } else cur = next;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** The first tile where a run would turn a standing belt out of a line that goes on beside the run (the line behind it would be cut off). A line's last belt may be turned, and so may a belt that runs along the route. */
function cutLine(route: BeltTile[], standing: Map<string, BeltEntity>): { tile: Pos; runs: Dir } | null {
  const on = new Set(route.map((t) => t.tile.x + ',' + t.tile.y));
  for (const t of route) {
    const e = standing.get(t.tile.x + ',' + t.tile.y), runs = e && dirOf(e.direction);
    if (!runs || runs === t.direction) continue;
    const step = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] }[runs], next = (t.tile.x + step[0]) + ',' + (t.tile.y + step[1]);
    const n = standing.get(next);
    if (!n || on.has(next)) continue;
    // a splitter takes a belt only from behind, and nothing goes on into a belt that comes head-on
    const way = dirOf(n.direction), headOn = !!way && Math.abs(DIR_NUM[way] - DIR_NUM[runs]) === 8;
    if (n.name.endsWith('splitter') ? way === runs : !headOn) return { tile: t.tile, runs };
  }
  return null;
}

/** How far (tiles) the cursor may have slid off the point it was put on, with the button held, before the drag is ended. */
const SLID = 0.6;
/** How often one stretch's drag is started again; what is still missing after that is placed tile by tile. */
const RESTARTS = 3;

/**
 * Drags one stretch. The camera follows the body, so the screen points are worked out only just before the button goes down
 * (h.aim: the walk has stopped, the cursor is on the first tile and not on another standing belt). A body that still moves
 * then (a belt under the feet) gets one view read per mouse move, and a cursor that slid off ends the drag, which starts again
 * at the next tile. Where no drag can be made nothing is clicked. True when the drag reached the last tile.
 */
async function drag(h: BeltHands, piece: BeltTile[]): Promise<boolean> {
  const points = (from: number) => piece.slice(from).flatMap((t, i) => {
    const c = centre(t.tile);
    if (i === 0) return [{ at: c, tile: from }];
    const back = vec(piece[from + i - 1].direction);
    return [{ at: { x: c.x - back.x * 0.5, y: c.y - back.y * 0.5 }, tile: from + i }, { at: c, tile: from + i }];
  });
  let next = 0;
  for (let go = 0; go <= RESTARTS && next < piece.length; go++) {
    const pts = points(next);
    const first = pts[0].at;
    const aimed = await h.aim(first, h.toScreen(first, await h.view()), { tile: first, belt: true });
    if (!aimed.ok) return false;
    const v = await h.view();
    const moving = (await h.until(() => h.view(), (x) => Math.hypot(x.position.x - v.position.x, x.position.y - v.position.y) > 0.02, 80, 20)).held;
    const now = moving ? await h.view() : v;
    let screen = h.toScreen(first, now);
    const press = [{ op: 'mouse_move', ...screen }, { op: 'wait', ms: 60 }, { op: 'mouse_button', button: 1, down: true }, { op: 'wait', ms: 60 }];
    const release = [{ op: 'wait', ms: 80 }, { op: 'mouse_button', button: 1, down: false }];
    try {
      if (!moving) {
        await h.seq([...press, ...pts.slice(1).flatMap((p) => [{ op: 'mouse_move', ...h.toScreen(p.at, v) }, { op: 'wait', ms: 45 }]), ...release]);
        return true;
      }
      await h.seq(press);
      let last = pts[0];
      for (const p of pts.slice(1)) {
        const fresh = await h.view();
        const under = h.toWorld(screen, fresh);
        const to = h.toScreen(p.at, fresh);
        if (Math.hypot(under.x - last.at.x, under.y - last.at.y) > SLID || !h.onScreen(to)) break;
        await h.seq([{ op: 'mouse_move', ...to }, { op: 'wait', ms: 30 }]);
        screen = to;
        last = p;
      }
      await h.seq(release);
      next = last.tile + 1;
    } catch (err) {
      await h.releaseAll().catch(() => {});
      throw err;
    }
  }
  return next >= piece.length;
}

/**
 * Lays a belt run from tile a to tile b by dragging with the left button held, as a player does: the belt follows the drag
 * and turns the corners. Takes the L-shaped route (x first, or y first) whose tiles show green; walks to a spot beside each
 * stretch that is within reach (halved while its ends do not fit the screen). The drag is drag() above. Then reads every tile back: a missing one is placed, a wrong-facing one turned with R.
 * Pre: transport-belt in the bag (one per tile), a character. Post: every tile of the run holds a belt facing the way the
 * run goes (the last faces `endDirection`). Never throws on game situations; the button is released on every exit.
 */
type BeltEntity = Awaited<ReturnType<BeltHands['nearby']>>[number];
/** Everything that carries a line on: a belt line may continue in any of these. */
const LINE_PARTS = ['', 'fast-', 'express-', 'turbo-'].flatMap((t) => [t + 'transport-belt', t + 'underground-belt', t + 'splitter']);
/** The named belts standing around a route (by tile key "x,y"): the whole box the route spans plus one tile, so the corner of an L is covered. A splitter is under both its tiles. */
async function readBelts(h: BeltHands, r: BeltTile[], names: string[]): Promise<Map<string, BeltEntity>> {
  const m = new Map<string, BeltEntity>();
  const xs = r.map((t) => t.tile.x), ys = r.map((t) => t.tile.y);
  const x1 = Math.min(...xs) - 1, x2 = Math.max(...xs) + 2, y1 = Math.min(...ys) - 1, y2 = Math.max(...ys) + 2;
  const rad = Math.hypot(x2 - x1, y2 - y1) / 2; // nearby reads a circle: the one around the box
  for (const e of await h.nearby(rad, { center: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 }, names, limit: 2000 })) {
    const { x, y } = e.position, runs = dirOf(e.direction);
    const half = e.name.endsWith('splitter') ? (runs === 'north' || runs === 'south' ? { x: 0.5, y: 0 } : { x: 0, y: 0.5 }) : { x: 0, y: 0 };
    for (const s of [-1, 1]) m.set(Math.floor(x + s * half.x) + ',' + Math.floor(y + s * half.y), e);
  }
  return m;
}

export async function layBelt(h: BeltHands, a: Pos, b: Pos, opts: BeltOptions = {}): Promise<BeltResult> {
  const now = opts.now ?? Date.now;
  const t0 = now();
  let placed = 0, corrected = 0;
  const stats = () => { const seconds = Math.round((now() - t0) / 100) / 10; return { placed, corrected, seconds, tilesPerSecond: seconds > 0 ? Math.round((placed / seconds) * 10) / 10 : 0 }; };
  let planned: BeltTile[] | null = null;
  let stood: Stood[] | null = null;
  const mended = async (r: BeltResult): Promise<BeltResult> => {
    const own = planned?.map((t) => centre(t.tile)) ?? [];
    return withMend(r, await mendBelts(h, stood, own, own, 'interrupted' in r && r.interrupted !== undefined));
  };
  const item = opts.item ?? 'transport-belt';
  // On any failure: what really stands on the planned route (read back, with the direction each belt has), not the plan.
  const fail = async (reason: string, extra: Record<string, unknown> = {}): Promise<BeltResult> => {
    await h.releaseAll().catch(() => {});
    await h.clearCursor().catch(() => {});
    let built: BeltTile[] | undefined;
    if (planned) {
      try {
        const m = await readBelts(h, planned, [item]);
        built = planned.flatMap((t) => { const e = m.get(t.tile.x + ',' + t.tile.y); const d = e && dirOf(e.direction); return d ? [{ tile: t.tile, direction: d }] : []; });
        placed = built.length;
      } catch { /* the read failed too: report without it */ }
    }
    return mended({ ok: false, reason, ...stats(), ...(built ? { built } : {}), ...extra } as BeltResult);
  };
  try {
    const A = tileOf(a), B = tileOf(b);
    if (A.x === B.x && A.y === B.y) return fail('from and to are the same tile');
    if (Math.abs(A.x - B.x) + Math.abs(A.y - B.y) > 120) return fail('run is longer than 120 tiles');
    if (opts.endDirection && !isDir(opts.endDirection)) return fail(`unknown direction "${opts.endDirection}"`);
    const me = await h.self();
    if (!me.reach) return fail('no character');
    const deadline = t0 + (opts.maxSeconds ?? 90) * 1000;
    // the route whose tiles are all green (a belt already standing there counts as green)
    let route: BeltTile[] | null = null;
    let firstBlocked: { tile: Pos; by?: string; uncharted?: boolean } | null = null;
    let cut: { tile: Pos; runs: Dir } | null = null;
    let sided: { route: BeltTile[]; notes: string[] } | null = null; // a clear route that runs into the side of an underground
    for (const xFirst of [true, false]) {
      const r = lRoute(A, B, xFirst, opts.endDirection);
      const g = await canPlace(h.bridge, h.name, r.map((t) => ({ name: item, position: centre(t.tile), direction: t.direction })));
      const bad = g.findIndex((x) => !x.ok && x.blockedBy !== item);
      if (bad < 0) {
        const c = cutLine(r, await readBelts(h, r, LINE_PARTS));
        if (!c) {
          const notes = await sideNotes(h.bridge, h.name, r.map((t) => ({ ...centre(t.tile), direction: t.direction })));
          if (!notes.length) { route = r; break; }
          sided ??= { route: r, notes };
          continue;
        }
        cut ??= c;
        continue;
      }
      firstBlocked ??= { tile: r[bad].tile, by: g[bad].blockedBy, uncharted: g[bad].uncharted };
    }
    // The other way round the corner was tried first; when only this one goes, the ends asked for it, so it is laid and said.
    const side = !route && sided ? sided.notes : undefined;
    route ??= sided?.route ?? null;
    if (!route && cut) return fail(`not laid: at ${cut.tile.x + 0.5},${cut.tile.y + 0.5} a belt runs ${cut.runs} and goes on beside this run; laying over it would cut that line. Cross it with route_belt (undergrounds true), or stop the run beside it to join it`, { blockedAt: cut.tile });
    if (!route && firstBlocked!.uncharted) return fail(`${firstBlocked!.tile.x},${firstBlocked!.tile.y} is ${NOT_CHARTED}`, { blockedAt: firstBlocked!.tile });
    if (!route) return fail(`both routes are blocked at ${firstBlocked!.tile.x},${firstBlocked!.tile.y}${firstBlocked!.by ? ' by ' + firstBlocked!.by : ''}`, { blockedAt: firstBlocked!.tile });
    const have = me.inventory.filter((i) => i.name === item).reduce((s, i) => s + i.count, 0) + (me.cursor?.name === item ? me.cursor.count : 0);
    if (have < route.length) return fail(`missing ${item}: have ${have}, need ${route.length}`);

    const held = await opts.holds?.(route);
    if (held) return fail(held);

    const read = (r: BeltTile[]) => readBelts(h, r, [item]);
    planned = route;
    stood = await beltsStood(h, route.map((t) => centre(t.tile)));
    const wrong = (m: Map<string, BeltEntity>, r: BeltTile[]) => r.filter((t) => m.get(t.tile.x + ',' + t.tile.y)?.direction !== DIR_NUM[t.direction]);

    const pieces = chunks(route, Math.max(3, me.reach.build - 3));
    const again = new Set<BeltTile[]>(); // stretches whose drag did not finish: walked to and dragged once more, from the other side
    for (const [i, piece] of pieces.entries()) { // a piece that does not fit the screen is replaced by its halves, further on in the list
      if (now() > deadline) return fail('timeout');
      const have0 = await read(piece);
      if (wrong(have0, piece).length === 0) continue; // already built
      // stand two tiles beside the middle of the piece, on the side that can be walked to
      const mid = { x: (piece[0].tile.x + piece[piece.length - 1].tile.x) / 2 + 0.5, y: (piece[0].tile.y + piece[piece.length - 1].tile.y) / 2 + 0.5 };
      const sideways = piece[0].direction === 'east' || piece[0].direction === 'west' ? { x: 0, y: 1 } : { x: 1, y: 0 };
      let at = false;
      for (const s of again.has(piece) ? [-2.5, 2.5] : [2.5, -2.5]) {
        const w = await h.walkTo({ x: mid.x + sideways.x * s, y: mid.y + sideways.y * s }, 1.2, 20000);
        if (w.ok) { at = true; break; }
        if ('interrupted' in w && w.interrupted) return fail(w.reason, { interrupted: w.interrupted });
      }
      if (!at) return fail(`could not walk to the stretch near ${Math.floor(mid.x)},${Math.floor(mid.y)}`);
      await h.clearCursor();
      const pick = await h.pickItem(item);
      if (!pick.ok) return fail(pick.reason);
      const c = await h.closeGui();
      if (!c.ok) return fail(c.reason);
      for (let i = turnsFor('north', piece[0].direction); i > 0; i--) await h.tap('rotate');
      // both ends must be on screen (a run up or down reaches the hotbar); the first is hovered last, which lets the view settle
      const ends = piece[0].tile.y === piece[piece.length - 1].tile.y ? [piece[0]] : [piece[piece.length - 1], piece[0]];
      let hidden: string | null = null;
      for (const t of ends) {
        const r = await h.hover(centre(t.tile));
        if (!r.ok) { hidden = r.reason; break; }
      }
      if (hidden) {
        if (!hidden.startsWith('off screen')) return fail(`end of the stretch: ${hidden}`);
        if (piece.length < 3) {
          const from = centre(route[Math.min(route.indexOf(piece[0]), route.length - 2)].tile), to = centre(B);
          return fail(`end of the stretch: ${hidden}. Next: call lay_belt again from where it stopped, from ${from.x},${from.y} to ${to.x},${to.y}; what stands is kept`);
        }
        const half = Math.ceil(piece.length / 2);
        pieces.splice(i + 1, 0, piece.slice(0, half), piece.slice(half));
        continue;
      }
      const dragged = await drag(h, piece);
      await h.clearCursor();
      // read back; fix what is missing or faces wrong
      let m = (await h.until(() => read(piece), (x) => wrong(x, piece).length === 0 || x.size >= piece.length, 1200, 100)).value;
      const before = piece.filter((t) => have0.get(t.tile.x + ',' + t.tile.y)?.direction !== DIR_NUM[t.direction]).length;
      if (!dragged && !again.has(piece) && wrong(m, piece).length) { // carried off, or no clean view of the first tile
        again.add(piece);
        pieces.splice(i + 1, 0, piece);
        placed += before - wrong(m, piece).length;
        continue;
      }
      placed += before;
      for (const t of wrong(m, piece)) {
        const e = m.get(t.tile.x + ',' + t.tile.y);
        const r = e ? await h.rotateEntity(e, t.direction) : await h.place(item, centre(t.tile), { direction: t.direction, keepCursor: false });
        if (!r.ok) return fail(`belt at ${t.tile.x},${t.tile.y}: ${r.reason}`);
        corrected++;
      }
      m = await read(piece);
      const still = wrong(m, piece);
      if (still.length) return fail(`belt at ${still[0].tile.x},${still[0].tile.y} does not face ${still[0].direction}`);
    }
    return await mended({ ok: true, tiles: route.length, path: route, ...(side ? { side_feeds: side } : {}), ...stats() });
  } catch (err) {
    return fail(`error: ${(err as Error).message}`, err instanceof Cancelled ? { interrupted: err.why } : {});
  }
}

// ---------- inserters ----------

/** Where a drill or inserter drops: the point its arm or arrow points at, and what stands there (read when the entity is hovered). */
const DROP = `local P = game.get_player(A.player)
local e = P.surface.find_entities_filtered{position = A.position, radius = 0.6, name = A.name}[1]
if not e then return '{}' end
local d = e.drop_position
local t = e.drop_target
if not t and d then
  for _, o in ipairs(e.surface.find_entities_filtered{area = {{d.x - 0.05, d.y - 0.05}, {d.x + 0.05, d.y + 0.05}}}) do
    if o ~= e and o.type ~= 'resource' and o.type ~= 'character' and o.type ~= 'item-entity' and o.type ~= 'corpse' then t = o break end
  end
end
return helpers.table_to_json{drop = d, target = t and {name = t.name, position = t.position} or nil}`;
export async function dropOf(b: Bridge, player: string, e: { name: string; position: Pos }): Promise<{ drop: Pos; target?: { name: string; position: Pos } } | null> {
  const r = await query(b, DROP, { player, position: e.position, name: e.name });
  return r.drop ? r : null;
}

/** Every inserter the game has, as items. A long-handed one takes and puts two tiles away, the others one. */
export const INSERTERS = ['inserter', 'burner-inserter', 'long-handed-inserter', 'fast-inserter', 'bulk-inserter', 'stack-inserter'] as const;
export const armReach = (item: string): number => (item === 'long-handed-inserter' ? 2 : 1);

export type InserterHands = Pick<Player, 'place' | 'select' | 'bridge' | 'name' | 'insertInto' | 'closeGui' | 'clearCursor' | 'releaseAll' | 'pickUpEntity'>;
export type InserterResult = Result<{ entity: InserterEnds & { name: string }; pickupTile: Pos; dropTile: Pos; pickupFrom?: string; dropInto?: string; fuelled?: number }>;

/**
 * Places an inserter on tile `at` that carries items toward `carries` (it picks up on the opposite side and drops on this side), by
 * hand: picks the item, turns the cursor, builds, then hovers it and reads where its arm points; a burner inserter is fuelled.
 * Pre: the item in the bag (and the fuel, for a burner inserter). Post: pickup tile and drop tile are one tile (long-handed: two) from `at` on the
 * wanted axis (read back), else the inserter is picked up again and the result says why. Names what stands on each end.
 */
export async function placeInserter(h: InserterHands, o: { at: Pos; carries: Dir; item?: string; fuel?: { item: string; count: number } }): Promise<InserterResult> {
  try {
    const item = o.item ?? 'inserter';
    if (!isDir(o.carries)) return { ok: false, reason: `unknown direction "${o.carries}"` };
    if (item !== 'inserter' && item !== 'burner-inserter' && !/inserter$/.test(item)) return { ok: false, reason: `${item} is not an inserter` };
    const at = centre(o.at);
    const v = vec(o.carries), n = armReach(item);
    const want = { pick: { x: Math.floor(at.x - n * v.x), y: Math.floor(at.y - n * v.y) }, drop: { x: Math.floor(at.x + n * v.x), y: Math.floor(at.y + n * v.y) } };
    const placed = await h.place(item, at, { direction: opposite(o.carries) }); // the entity faces the side it picks up from (measured)
    if (!placed.ok) return placed;
    const e = placed.entity;
    const g = await h.closeGui();
    if (g.ok) await h.select(e); // the gesture: hover it, then read where the arm points
    const ends = await inserterEnds(h.bridge, h.name, e);
    if (!ends) return { ok: false, reason: 'the inserter is gone after placing' };
    const pickTile = tileOf(ends.pickup), dropTile = tileOf(ends.drop);
    if (pickTile.x !== want.pick.x || pickTile.y !== want.pick.y || dropTile.x !== want.drop.x || dropTile.y !== want.drop.y) {
      await h.pickUpEntity(e);
      return { ok: false, reason: `the arm picks up at ${pickTile.x},${pickTile.y} and drops at ${dropTile.x},${dropTile.y}, not ${want.pick.x},${want.pick.y} and ${want.drop.x},${want.drop.y}; picked it up again` };
    }
    let fuelled: number | undefined;
    if (item === 'burner-inserter' && o.fuel) {
      const f = await h.insertInto(e, o.fuel.item, o.fuel.count);
      if (!f.ok) return { ok: false, reason: `fuel: ${f.reason}`, entity: { ...ends, name: e.name } };
      fuelled = f.moved;
    }
    return { ok: true, entity: { ...ends, name: e.name }, pickupTile: pickTile, dropTile, pickupFrom: ends.pickup_target?.name, dropInto: ends.drop_target?.name, fuelled };
  } catch (err) {
    await h.releaseAll().catch(() => {});
    await h.clearCursor().catch(() => {});
    return { ok: false, reason: `error: ${(err as Error).message}` };
  }
}
