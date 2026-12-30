// Senses: structured, read-only views of game state, evaluated inside this player's own client
// through the bridge `lua` op. Every query only reads (never writes, creates, prints or registers
// events) so the client cannot desync. Fairness: a sense returns only what this player could learn
// from their own screen, map or GUIs (own surface, charted chunks, own inventory and force).
import type { Bridge } from './bridge.ts';
import { parseGps } from './chat-text.ts';
import { FLUID_LUA } from './fluid-lua.ts';
import { WHY_LUA, type Why } from './inserter-why.ts';
import { LIES_LUA, UNFILLED_LUA, type Lies, type Unfilled } from './request-why.ts';

export type Pos = { x: number; y: number };
export type Box = { left_top: Pos; right_bottom: Pos };
export type Item = { name: string; count: number; quality?: string };

export type SelfState = {
  name: string;
  tick: number;
  surface: string; // the viewed one (a remote view shows another than the body's)
  /** Where the body is, and the platform's name when that is a space platform. */
  body_surface?: string;
  body_platform?: string;
  position: Pos;
  zoom: number;
  render_mode: 'game' | 'chart' | 'chart_zoomed_in';
  /** Aboard a space platform and looking at it: the remote view is the only view there, so no map is open. */
  aboard?: boolean;
  resolution: { width: number; height: number }; // pixels
  scale: number; // GUI scale (options)
  density: number; // pixels per point (2 on Retina)
  walking: { walking: boolean; direction: number };
  mining: { mining: boolean; position?: Pos; progress: number };
  selected: { name: string; type: string; position: Pos; amount?: number } | null;
  cursor: Item | null;
  cursor_ghost: string | null;
  opened: string; // defines.gui_type name: 'none', 'controller' (character screen, E), 'entity', ...
  health: number | null; // null while there is no character (dead, remote view)
  reach: { build: number; reach: number; resource: number } | null; // tiles
  inventory: Item[];
  guns: Item[]; // the weapon slots at the bottom left of the HUD (first row)
  ammo: Item[]; // the ammunition slots beside them (second row): crafted ammunition lands here while a gun is carried
  crafting: { recipe: string; count: number; ready_in?: number; prerequisite?: boolean }[]; // prerequisite: an intermediate of a later entry. ready_in: seconds of hand crafting until this entry is done
  research: { name: string; progress: number } | null;
};

export type Entity = {
  name: string;
  type: string;
  position: Pos;
  box: Box;
  direction: number;
  amount?: number; // resources only
  minable: boolean;
  reachable?: boolean; // only with opts.reach: the character can reach it now (the cursor would not turn red)
  marked?: true; // marked for deconstruction: the red cross a player sees on it
  ghost?: string; // entity-ghost: what it is a ghost of, as its picture shows
  underground?: 'input' | 'output'; // underground belts and their ghosts: which end the picture shows
  stands?: Why; // entitiesIn with opts.why only: why an own inserter stands (inserter-why.ts)
  grown?: number; // plants only: how grown, 0 to 100 percent
  dist: number; // from the query centre to the nearest point of the bounding box (0 when inside)
};

export type Patch = {
  resource: string;
  amount: number;
  tiles: number;
  centroid: Pos;
  box: Box;
};

/** Runs a read-only query. `args` arrives in Lua as table A. The chunk must return a string. */
export async function query(b: Bridge, code: string, args: unknown = {}): Promise<any> {
  const json = JSON.stringify(args);
  if (json.includes(']==]')) throw new Error('senses: bad argument');
  const r = await b.raw({ op: 'lua', code: `local A = helpers.json_to_table([==[${json}]==])\n${code}` });
  if (!r.ok) throw new Error(`senses: ${r.error}`);
  return JSON.parse(r.result);
}

/** Lua helpers for what this player may learn about a place (P is the player). charted: on the map at all. shown(e): the map shows
 *  the thing itself: own and neutral (trees, rocks, cliffs) on charted land, anything of another force only where it is seen right
 *  now (under fog the player does not know it is there). */
export const CHARTED = `local function chunk(x, y) return {math.floor(x / 32), math.floor(y / 32)} end
local function charted(x, y) return P.force.is_chunk_charted(P.surface, chunk(x, y)) end
local function shown(e)
  local p = e.position
  if not charted(p.x, p.y) then return false end
  return e.force == P.force or e.force.name == 'neutral' or P.force.is_chunk_visible(P.surface, chunk(p.x, p.y))
end
`;

// Shared Lua prelude: P = this player, J = json encoder, inverse-lookup helper.
const PRE = `local P = game.get_player(A.player)
local J = helpers.table_to_json
local N = '\\0' -- table_to_json drops nil fields; this marks a JSON null
local function rev(t, v) for k, x in pairs(t) do if x == v then return k end end return tostring(v) end
`;

const SELF = PRE + `
local c, s = P.character, P.cursor_stack
local sel = P.selected
local inv = P.get_main_inventory()
local q = {}
if c then -- without a character (just joined, dead, remote view) reading the queue throws "No manual crafter"
  -- seconds until each entry is done: the craft time the panel shows at this hand's speed, less the progress drawn on the first slot
  local speed = 1 + P.force.manual_crafting_speed_modifier + P.character_crafting_speed_modifier
  local t = 0
  for i, it in ipairs(P.crafting_queue or {}) do
    local each = prototypes.recipe[it.recipe].energy / speed
    t = t + it.count * each - (i == 1 and P.crafting_queue_progress * each or 0)
    q[#q+1] = {recipe = it.recipe, count = it.count, ready_in = t, prerequisite = it.prerequisite or nil}
  end
end
local r = P.force.current_research
local m = P.mining_state
return J{
  name = P.name, tick = game.tick, surface = P.surface.name, position = P.position,
  body_surface = P.physical_surface.name, body_platform = P.physical_surface.platform and P.physical_surface.platform.name or nil,
  zoom = P.zoom, render_mode = rev(defines.render_mode, P.render_mode),
  aboard = (P.physical_surface.platform and P.surface == P.physical_surface) or nil,
  resolution = P.display_resolution, scale = P.display_scale, density = P.display_density_scale,
  walking = P.walking_state,
  mining = {mining = m.mining, position = m.mining and m.position or nil, progress = c and P.character_mining_progress or 0},
  selected = sel and {name = sel.name, type = sel.type, position = sel.position,
    amount = sel.type == 'resource' and sel.amount or nil} or N,
  cursor = s and s.valid_for_read and {name = s.name, count = s.count, quality = s.quality.name} or N,
  cursor_ghost = P.cursor_ghost and P.cursor_ghost.name.name or N,
  opened = rev(defines.gui_type, P.opened_gui_type),
  health = c and c.health or N,
  reach = c and {build = c.build_distance, reach = c.reach_distance, resource = c.resource_reach_distance} or N,
  inventory = inv and inv.get_contents() or {},
  guns = c and c.get_inventory(defines.inventory.character_guns).get_contents() or {}, -- the HUD's weapon row
  ammo = c and c.get_inventory(defines.inventory.character_ammo).get_contents() or {}, -- the HUD's ammunition row
  crafting = q,
  research = r and {name = r.name, progress = P.force.research_progress} or N,
}`;

/** Everything about this player that their HUD and GUIs show. Without a character health and reach are null. */
export async function self(b: Bridge, player: string): Promise<SelfState> {
  const s = await query(b, SELF, { player });
  for (const k of Object.keys(s)) if (s[k] === '\0') s[k] = null;
  if (Array.isArray(s.inventory) === false) s.inventory = [];
  if (Array.isArray(s.guns) === false) s.guns = [];
  if (Array.isArray(s.ammo) === false) s.ammo = [];
  if (Array.isArray(s.crafting) === false) s.crafting = [];
  return s;
}

const LIFE = PRE + `
local c = P.character
local alive = c ~= nil and c.valid
local out = {alive = alive, tick = game.tick, position = P.position, respawn = (not alive and P.ticks_to_respawn) or N, body = alive and c.unit_number or N, corpses = {}}
local hand = P.cursor_stack
out.hand = hand and hand.valid_for_read and hand.name or N
if A.detail then -- what the map shows about a death: the corpses of this player (the marker the game shows its owner)
  for _, e in ipairs(P.surface.find_entities_filtered{name = 'character-corpse'}) do
    if e.character_corpse_player_index == P.index then out.corpses[#out.corpses + 1] = {position = e.position, tick = e.character_corpse_tick_of_death} end
  end
  table.sort(out.corpses, function(x, y) return (x.tick or 0) > (y.tick or 0) end)
end
return J(out)`;

/**
 * Whether this player has a character (and which body: a respawn is a new one), the respawn countdown while dead. With detail:
 * the corpses of this player, newest first (what caused the death is not read: the death message is not exposed to a read). Reads only.
 */
export type Life = { alive: boolean; tick: number; position: Pos; respawnTicks: number | null; body: number | null; corpses: { position: Pos; tick: number }[]; /** The name of what the hand holds. */ hand?: string | null };
export async function life(b: Bridge, player: string, detail = false): Promise<Life> {
  const s = await query(b, LIFE, { player, detail });
  return { alive: s.alive !== false, tick: Number(s.tick) || 0, position: s.position, respawnTicks: typeof s.respawn === 'number' ? s.respawn : null,
    body: typeof s.body === 'number' ? s.body : null, hand: typeof s.hand === 'string' && s.hand !== '\0' ? s.hand : null, corpses: Array.isArray(s.corpses) ? s.corpses : [] };
}

/** Whether alt mode (the detailed entity info overlay) is on in this player's own view. Reads only. */
export async function altMode(b: Bridge, player: string): Promise<boolean> {
  const r = await query(b, `local P = game.get_player(A.player)\nreturn helpers.table_to_json({on = P.game_view_settings.show_entity_info == true})`, { player });
  return r.on === true;
}

export type Ready = { ok: true; waitedMs: number } | { ok: false; reason: string; waitedMs: number };

/** What a player would first have to close or put away before acting in the world (read only). */
export function openThings(s: Pick<SelfState, 'render_mode' | 'opened' | 'cursor' | 'aboard'>): string[] {
  const o: string[] = [];
  if (s.render_mode !== 'game' && !s.aboard) o.push(`the map (${s.render_mode})`);
  if (s.opened && s.opened !== 'none') o.push(`a window (${s.opened})`);
  if (s.cursor) o.push(`${s.cursor.name} on the cursor`);
  return o;
}

/** How many times ready() asks its `settle` to close what is open before it gives up and names it. */
export const SETTLE_TRIES = 3;

/**
 * Waits until this player can act: a character exists, the game view shows. A client that has just joined
 * has no character for about 30 s. Never throws for "not ready yet"; a bridge that is gone still throws.
 * With `settle` (real input that closes the map, windows and the cursor), something open is closed up to SETTLE_TRIES
 * times, and if it is still open the failure names it; without it only the view is checked and waited for.
 */
export async function ready(b: Bridge, player: string, timeoutMs = 90_000, settle?: () => Promise<unknown>): Promise<Ready> {
  const t0 = Date.now();
  let why = 'no reply yet';
  let tries = 0;
  const fail = (reason: string): Ready => ({ ok: false, reason: `player ${player} not ready after ${Math.round((Date.now() - t0) / 1000)} s: ${reason}`, waitedMs: Date.now() - t0 });
  for (;;) {
    try {
      const s = await self(b, player);
      const open = s.reach && s.health !== null ? openThings(s) : [];
      if (s.reach && s.health !== null && (settle ? open.length === 0 : s.render_mode === 'game' || s.aboard)) return { ok: true, waitedMs: Date.now() - t0 };
      why = s.reach ? `view is ${s.render_mode}, not the game` : 'the character has not appeared yet';
      if (settle && open.length) {
        why = `still open: ${open.join(', ')}`;
        if (tries >= SETTLE_TRIES) return fail(`${why} after ${tries} tries to close it`);
        tries++;
        await settle();
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
    } catch (e) {
      const m = (e as Error).message;
      if (!/^senses: lua:/.test(m)) throw e; // plumbing, not readiness
      why = m;
    }
    if (Date.now() - t0 >= timeoutMs) return fail(why);
    await new Promise((r) => setTimeout(r, 500));
  }
}

/** How grown a plant is in percent, as hovering it shows; nil for anything else. Reads only. */
export const GROWN = `
local function grown(e)
  if e.type ~= 'plant' then return nil end
  local all, ready = e.prototype.growth_ticks, e.tick_grown
  if not all or all <= 0 or not ready then return nil end
  return math.max(0, math.min(100, math.floor(100 * (1 - (ready - game.tick) / all))))
end
`;

const NEARBY = PRE + CHARTED + GROWN + `
local p, r, surf = A.center or P.position, A.radius, P.surface
local es = surf.find_entities_filtered{area = {{p.x - r, p.y - r}, {p.x + r, p.y + r}}, type = A.types, name = A.names}
local out = {}
for _, e in ipairs(es) do
  if shown(e)
     and (A.resources or e.type ~= 'resource') then
    local b = e.bounding_box
    local dx = math.max(b.left_top.x - p.x, 0, p.x - b.right_bottom.x)
    local dy = math.max(b.left_top.y - p.y, 0, p.y - b.right_bottom.y)
    local d2 = dx*dx + dy*dy
    if d2 <= r*r then out[#out+1] = {e, d2} end
  end
end
table.sort(out, function(a, b) return a[2] < b[2] end)
local res = {}
for i = 1, math.min(#out, A.limit) do
  local e = out[i][1]
  local proto = e.prototype
  res[i] = {name = e.name, type = e.type, position = e.position, box = e.bounding_box,
    direction = e.direction, amount = e.type == 'resource' and e.amount or nil,
    minable = e.minable, dist = math.sqrt(out[i][2]), marked = e.to_be_deconstructed() or nil,
    ghost = e.type == 'entity-ghost' and e.ghost_name or nil,
    grown = grown(e),
    underground = (e.type == 'underground-belt' or e.type == 'entity-ghost' and e.ghost_type == 'underground-belt') and e.belt_to_ground_type or nil,
    reachable = A.reach and P.character and P.character.can_reach_entity(e) or nil}
end
return #res > 0 and J(res) or '[]'`;

/** Entities whose bounding box comes within `radius` tiles of the player (or `center`), nearest first, from charted chunks of this player's
 *  surface; those of other forces only where the chunk is visible now. */
export function nearby(
  b: Bridge,
  player: string,
  radius = 32,
  opts: { limit?: number; types?: string[]; names?: string[]; resources?: boolean; center?: Pos; reach?: boolean } = {},
): Promise<Entity[]> {
  return query(b, NEARBY, {
    player, radius, limit: opts.limit ?? 200, types: opts.types, names: opts.names,
    resources: opts.resources ?? true, center: opts.center, reach: opts.reach,
  });
}

// One row per (charted chunk, resource): amount, tile count, coordinate sums, extent. With A.box only
// chunks and tiles inside that box are read.
const RESOURCES = PRE + `
local f, surf, rows, box = P.force, P.surface, {}, A.box
for ch in surf.get_chunks() do
  local ca = ch.area
  if f.is_chunk_charted(surf, ch) and (not box or (ca.right_bottom.x > box.left_top.x and ca.left_top.x < box.right_bottom.x
      and ca.right_bottom.y > box.left_top.y and ca.left_top.y < box.right_bottom.y)) then
    local agg = {}
    local area = ca
    if box then area = {left_top = {x = math.max(ca.left_top.x, box.left_top.x), y = math.max(ca.left_top.y, box.left_top.y)},
      right_bottom = {x = math.min(ca.right_bottom.x, box.right_bottom.x), y = math.min(ca.right_bottom.y, box.right_bottom.y)}} end
    for _, e in ipairs(surf.find_entities_filtered{area = area, type = 'resource'}) do
      local a = agg[e.name]
      local x, y = e.position.x, e.position.y
      if not a then a = {r = e.name, cx = ch.x, cy = ch.y, n = 0, amt = 0, sx = 0, sy = 0,
        x0 = x, y0 = y, x1 = x, y1 = y}; agg[e.name] = a end
      a.n, a.amt, a.sx, a.sy = a.n + 1, a.amt + e.amount, a.sx + x, a.sy + y
      a.x0, a.y0, a.x1, a.y1 = math.min(a.x0, x), math.min(a.y0, y), math.max(a.x1, x), math.max(a.y1, y)
    end
    for _, a in pairs(agg) do rows[#rows+1] = a end
  end
end
return #rows > 0 and J(rows) or '[]'`;

type ChunkRow = { r: string; cx: number; cy: number; n: number; amt: number; sx: number; sy: number;
  x0: number; y0: number; x1: number; y1: number };

/** Ore patches on this player's map: per resource, chunks that touch (8-neighbour) form one patch. With `box`
 *  (what the player is looking at) only charted tiles inside it count and patches are clipped to it. */
export async function resources(b: Bridge, player: string, box?: Box): Promise<Patch[]> {
  const rows: ChunkRow[] = await query(b, RESOURCES, { player, box });
  const byKey = new Map(rows.map((c) => [`${c.r}|${c.cx}|${c.cy}`, c]));
  const seen = new Set<string>();
  const patches: Patch[] = [];
  for (const [key, start] of byKey) {
    if (seen.has(key)) continue;
    seen.add(key);
    const group: ChunkRow[] = [];
    const stack = [start];
    while (stack.length) {
      const c = stack.pop()!;
      group.push(c);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const k = `${c.r}|${c.cx + dx}|${c.cy + dy}`;
        const n = byKey.get(k);
        if (n && !seen.has(k)) { seen.add(k); stack.push(n); }
      }
    }
    const sum = (f: (c: ChunkRow) => number) => group.reduce((a, c) => a + f(c), 0);
    const tiles = sum((c) => c.n);
    patches.push({
      resource: start.r,
      amount: sum((c) => c.amt),
      tiles,
      centroid: { x: sum((c) => c.sx) / tiles, y: sum((c) => c.sy) / tiles },
      box: {
        left_top: { x: Math.min(...group.map((c) => c.x0)) - 0.5, y: Math.min(...group.map((c) => c.y0)) - 0.5 },
        right_bottom: { x: Math.max(...group.map((c) => c.x1)) + 0.5, y: Math.max(...group.map((c) => c.y1)) + 0.5 },
      },
    });
  }
  return patches.sort((a, b) => a.resource.localeCompare(b.resource) || b.amount - a.amount);
}

const ENTITIES = PRE + WHY_LUA + GROWN + `
local p, f, surf, bx = P.position, P.force, P.surface, A.box
local es = surf.find_entities_filtered{area = {{bx.left_top.x, bx.left_top.y}, {bx.right_bottom.x, bx.right_bottom.y}}, type = A.types, name = A.names}
local out = {}
for _, e in ipairs(es) do
  local ep = e.position
  if (A.resources or e.type ~= 'resource') and f.is_chunk_charted(surf, {math.floor(ep.x / 32), math.floor(ep.y / 32)}) then
    local b = e.bounding_box
    local dx = math.max(b.left_top.x - p.x, 0, p.x - b.right_bottom.x)
    local dy = math.max(b.left_top.y - p.y, 0, p.y - b.right_bottom.y)
    out[#out+1] = {e, dx*dx + dy*dy}
  end
end
table.sort(out, function(a, b) return a[2] < b[2] end)
local res = {}
for i = 1, math.min(#out, A.limit) do
  local e = out[i][1]
  res[i] = {name = e.name, type = e.type, position = e.position, box = e.bounding_box, direction = e.direction,
    amount = e.type == 'resource' and e.amount or nil, minable = e.minable, dist = math.sqrt(out[i][2]), marked = e.to_be_deconstructed() or nil,
    ghost = e.type == 'entity-ghost' and e.ghost_name or nil,
    grown = grown(e),
    stands = A.why and i <= A.why and e.type == 'inserter' and e.force == f and W.why(e) or nil}
end
return #res > 0 and J(res) or '[]'`;

/** Entities inside `box` (what is on screen) from charted chunks, nearest to the player first; resource tiles only with opts.resources. why: the nearest so many are asked why they stand, when they are inserters. */
export function entitiesIn(b: Bridge, player: string, box: Box,
  opts: { limit?: number; types?: string[]; names?: string[]; resources?: boolean; why?: number } = {}): Promise<Entity[]> {
  return query(b, ENTITIES, { player, box, why: opts.why, limit: opts.limit ?? 500, types: opts.types, names: opts.names, resources: opts.resources });
}

/** Exactly what the hover panel (right side of the screen) shows, measured on 2.1.25 with a chest, stone furnace,
 *  assembling machine, gun turret and burner mining drill. Fields the panel omits are never filled in. */
export type Hovered = {
  name: string; type: string; position: Pos;
  status?: string; // defines.entity_status name (the coloured line under the name)
  marked?: true; // marked for deconstruction: the red cross on it
  underground?: 'input' | 'output'; // underground belts: which end
  direction?: number; // belts, undergrounds, splitters, inserters and fluid turrets only: the arrows or the way it points, a player sees (an inserter's is the side it picks up from)
  health?: { now: number; max: number };
  amount?: number; // ore tiles
  slots?: number; // a dead player's body only: how many slots its things take (the panel draws them all, sorted)
  contents?: Item[]; // chests and bodies: their items; crafting machines: "Contents" = ingredients and products together, a silo's cargo with them
  recipe?: string; // assembling machines and furnaces: the recipe the panel and the icon on the machine show
  fuel?: Item[]; // burner machines
  ammo?: Item[]; // ammo turrets
  drop_target?: { name: string; position: Pos }; // mining drills: what the output arrow points at (a furnace, a chest), nothing when it drops on the ground
  mining_target?: { name: string; position: Pos }; // mining drills: the ore tile under the drill's mining area that it works
  /**
   * Machines that draw electricity (the prototype has an input electric energy source): read-only fields of the entity under the cursor.
   * connected: electric_network_id is set (a pole's supply square covers it); false is the tooltip's "not connected to electric network".
   * charge: energy / electric_buffer_size (the satisfaction bar), 0 to 1. Only for connected machines.
   * Nothing of the network is read: a player sees the machine's status icon and whether it is connected, not the network's production.
   */
  electric?: { connected: boolean; charge?: number };
  /** Poles and whatever draws, makes or stores electricity: the id of the network it hangs on (equal numbers are one line), 0 when no pole reaches it. */
  network?: number;
  fluid?: { name: string; amount: number }; // pipes, pipe-to-ground, tanks, fluid turrets: what is in them
  /** Machines with fluid boxes: the arrows alt mode draws. pipe_tile is the middle of the tile a pipe must stand on to join, side the
   *  side of the machine it lies on. With a recipe set, flow and fluid are the recipe's, also for an empty box. */
  fluid_connections?: { flow: string; fluid?: string; side?: string; pipe_tile: Pos; joined?: string }[];
  /** Inserters: what stands where the arrows point (the tile it takes from and the one it puts into); no name means empty ground. */
  ends?: { pickup: InserterEnd; drop: InserterEnd };
  /** Inserters that stand: why, when a player can see it (inserter-why.ts). */
  stands?: Why;
  /** Requester and buffer chests: requests nothing is on the way for, with the reason (request-why.ts). */
  unfilled?: Unfilled[];
  /** Machines with module slots: how many, how many of them are empty, and the modules in the others. */
  modules?: { slots: number; empty: number; items?: Item[] };
  /** Rocket silos only: what the silo does with its rocket (a finished one stands in it for all to see) and the cargo in it, which contents has too. */
  rocket?: { stage: string; cargo?: Item[]; /** While it waits for parts: what the next rocket part lacks, and where the robot network over the silo has it. */ needs?: (Item & { lies?: Lies })[] };
  /** Chests with the red X set only: how many slots stay open. */
  limit?: number;
  /** Inserters and splitters, in alt mode only: the filter icons on them (an inserter draws the first 4 at most) and a splitter's priority arrows. */
  filter?: ShownFilter;
};

/** What an inserter's or splitter's filter shows. items as named by FILTER_LUA; output and input: a splitter's priority sides, seen along the belt. */
export type ShownFilter = { mode?: 'whitelist' | 'blacklist'; items?: string[]; output?: 'left' | 'right'; input?: 'left' | 'right' };
/** Alt mode draws no more filter icons than this on an inserter (measured with 5 set, 2.1.25). */
export const FILTER_ICONS = 4;
/** fname(f): the item of a filter slot as its icon shows it, with the quality badge when it is not the plain one; nil for an empty slot. */
export const FILTER_LUA = `local function fname(f)
  if not f or not f.name then return nil end
  local function str(v) return type(v) == 'string' and v or v and v.name end
  local n, q, c = str(f.name), str(f.quality), f.comparator
  if q and (q ~= 'normal' or (c and c ~= '=')) then n = n .. ' (' .. ((c and c ~= '=') and c or '') .. q .. ')' end
  return n
end
local function side(s) return s ~= 'none' and s or nil end
-- the filter icons of an inserter as alt mode draws them, a splitter's filter and priority arrows; nil when there are none
local function shownFilter(e)
  local function icon(f) return fname(f) or f and not f.name and f.quality and 'items of quality ' .. ((f.comparator and f.comparator ~= '=') and f.comparator or '') .. (type(f.quality) == 'string' and f.quality or f.quality.name) or nil end
  if e.type == 'inserter' and e.use_filters then
    local l = {}
    for i = 1, e.filter_slot_count do local n = icon(e.get_filter(i)) if n and #l < ${FILTER_ICONS} then l[#l+1] = n end end
    if #l > 0 then return {mode = e.inserter_filter_mode, items = l} end
  elseif e.type == 'splitter' then
    local n, o, i = fname(e.splitter_filter), side(e.splitter_output_priority), side(e.splitter_input_priority)
    if n or o or i then return {items = n and {n} or nil, output = o, input = i} end
  end
end
`;

export type InserterEnd = { position: Pos; name?: string; type?: string; ghost?: true };

export const HOVERED = PRE + FILTER_LUA + WHY_LUA + UNFILLED_LUA + LIES_LUA + FLUID_LUA + `
local e = P.selected
if not e then return '{}' end
local t = e.type
local function items(inv) if inv and #inv > 0 and not inv.is_empty() then return inv.get_contents() end end
local contents, ammo, drop, mining, limit, slots
if t == 'mining-drill' then
  -- drop_target only fills in once the drill has put out its first piece; the arrow points at the entity on the drop position either way
  local d, m, dp = e.drop_target, e.mining_target, e.drop_position
  if not d and dp then
    for _, o in ipairs(e.surface.find_entities_filtered{area = {{dp.x - 0.05, dp.y - 0.05}, {dp.x + 0.05, dp.y + 0.05}}}) do
      if o ~= e and o.type ~= 'resource' and o.type ~= 'character' and o.type ~= 'item-entity' and o.type ~= 'corpse' then d = o break end
    end
  end
  if d then drop = {name = d.name, position = d.position} end
  if m then mining = {name = m.name, position = m.position} end
end
if t == 'container' or t == 'logistic-container' or t == 'linked-container' or t == 'temporary-container' then -- the last: a landed cargo pod
  local c = e.get_inventory(defines.inventory.chest)
  contents = items(c)
  if t ~= 'linked-container' and c and c.supports_bar() and c.get_bar() <= #c then limit = c.get_bar() - 1 end
elseif t == 'character-corpse' then
  local c = e.get_inventory(defines.inventory.character_corpse)
  contents = items(c)
  slots = c and #c - c.count_empty_stacks()
elseif t == 'assembling-machine' or t == 'furnace' or t == 'rocket-silo' then
  local m, order = {}, {}
  for _, inv in ipairs{e.get_inventory(defines.inventory.crafter_input) or false, e.get_inventory(defines.inventory.crafter_output) or false,
    t == 'rocket-silo' and e.get_inventory(defines.inventory.rocket_silo_rocket) or false} do -- a silo's panel lists the cargo with the parts
    for _, it in ipairs(inv and inv.get_contents() or {}) do
      local k = it.name .. '|' .. (it.quality or 'normal')
      if not m[k] then m[k] = {name = it.name, count = 0, quality = it.quality}; order[#order+1] = k end
      m[k].count = m[k].count + it.count
    end
  end
  if #order > 0 then contents = {}; for _, k in ipairs(order) do contents[#contents+1] = m[k] end end
elseif t == 'transport-belt' or t == 'underground-belt' or t == 'splitter' then
  -- what lies on it and on the belts just before and after it, as a player sees it go by
  local m, order, seen, list = {}, {}, {}, {e}
  for k = 1, 7 do
    local b = list[k]
    if not b then break end
    if not seen[b.unit_number] then
      seen[b.unit_number] = true
      for l = 1, b.get_max_transport_line_index() do
        for _, it in ipairs(b.get_transport_line(l).get_contents()) do
          if not m[it.name] then m[it.name] = {name = it.name, count = 0}; order[#order+1] = it.name end
          m[it.name].count = m[it.name].count + it.count
        end
      end
      for _, side in pairs(b.belt_neighbours) do for _, n in ipairs(side) do list[#list+1] = n end end
    end
  end
  if #order > 0 then contents = {}; for _, k in ipairs(order) do contents[#contents+1] = m[k] end end
elseif t == 'ammo-turret' then
  ammo = items(e.get_inventory(defines.inventory.turret_ammo))
end
local filter
if P.game_view_settings.show_entity_info then filter = shownFilter(e) end
local ends
if t == 'inserter' then
  local function at(p)
    for _, o in ipairs(e.surface.find_entities_filtered{area = {{p.x - 0.05, p.y - 0.05}, {p.x + 0.05, p.y + 0.05}}}) do
      if o ~= e and o.type ~= 'resource' and o.type ~= 'character' and o.type ~= 'item-entity' and o.type ~= 'corpse' then
        local g = o.type == 'entity-ghost'
        return {name = g and o.ghost_name or o.name, type = g and o.ghost_type or o.type, position = o.position, ghost = g or nil}
      end
    end
    return {position = {x = math.floor(p.x) + 0.5, y = math.floor(p.y) + 0.5}}
  end
  ends = {pickup = at(e.pickup_position), drop = at(e.drop_position)}
end
local el
local es = e.prototype.electric_energy_source_prototype
if es and (es.usage_priority == 'primary-input' or es.usage_priority == 'secondary-input') then
  local id = e.electric_network_id
  el = {connected = id ~= nil}
  if id then
    local buf = e.electric_buffer_size
    if buf and buf > 0 then el.charge = math.floor(e.energy / buf * 100 + 0.5) / 100 end
  end
end
local netid
if es or t == 'electric-pole' then netid = e.electric_network_id or 0 end
local recipe
if t == 'assembling-machine' or t == 'furnace' then
  local r = e.get_recipe() or (t == 'furnace' and e.previous_recipe and e.previous_recipe.name)
  if r then recipe = type(r) == 'string' and r or r.name end
end
local modules
if t == 'assembling-machine' or t == 'furnace' or t == 'lab' or t == 'mining-drill' or t == 'rocket-silo' or t == 'beacon' then
  local m = e.get_module_inventory()
  if m and #m > 0 then modules = {slots = #m, empty = m.count_empty_stacks(), items = items(m)} end
end
local rocket
if t == 'rocket-silo' then rocket = {stage = rev(defines.rocket_silo_status, e.rocket_silo_status), cargo = items(e.get_inventory(defines.inventory.rocket_silo_rocket))}
  -- the ingredients its window shows in red, and where the robot network over it has them
  if e.force == P.force and (e.status == defines.entity_status.item_ingredient_shortage or e.status == defines.entity_status.no_ingredients) then
    local net, r, has = e.force.find_logistic_network_by_position(e.position, e.surface), e.get_recipe(), e.get_inventory(defines.inventory.crafter_input)
    for _, n in ipairs(W.short(e)) do
      rocket.needs = rocket.needs or {}
      for _, i in ipairs(r.ingredients) do if i.name == n then rocket.needs[#rocket.needs + 1] = {name = n, count = i.amount - has.get_item_count(n), lies = net and lies(net, n) or nil} end end
    end
  end
end
-- what alt mode and the hover panel show of fluids
local fluid, ports
if t == 'pipe' or t == 'pipe-to-ground' or t == 'storage-tank' then
  local f = e.get_fluid(1)
  if f then fluid = {name = f.name, amount = math.floor(f.amount)} end
elseif e.fluids_count > 0 then
  for _, box in ipairs(boxes(e)) do
    for _, c in ipairs(box.conns) do
      if c.connection_type == 'normal' and c.target_position then
        local side
        if c.position then
          local dx, dy = c.target_position.x - c.position.x, c.target_position.y - c.position.y
          side = math.abs(dx) > math.abs(dy) and (dx > 0 and 'east' or 'west') or (dy > 0 and 'south' or 'north')
        end
        ports = ports or {}
        ports[#ports + 1] = {flow = box.flow or c.flow_direction, fluid = box.fluid, side = side, pipe_tile = c.target_position, joined = c.target and c.target.name or nil}
      end
    end
  end
end
-- the turret's panel shows its fluid; it lies in the pipe box and in the buffer, so the sum of both
if t == 'fluid-turret' then
  for n, a in pairs(e.get_fluid_contents()) do fluid = {name = n, amount = math.floor(a)} break end
end
local faces = t == 'fluid-turret' or t == 'transport-belt' or t == 'underground-belt' or t == 'splitter' or t == 'inserter'
return J{fluid = fluid, fluid_connections = ports, name = e.name, type = t, position = e.position, recipe = recipe, electric = el, network = netid, direction = faces and e.direction or nil,
  status = e.status and rev(defines.entity_status, e.status) or nil,
  marked = e.to_be_deconstructed() or nil,
  underground = t == 'underground-belt' and e.belt_to_ground_type or nil,
  health = e.health and {now = e.health, max = e.max_health} or nil,
  amount = t == 'resource' and e.amount or nil,
  ends = ends, stands = t == 'inserter' and e.force == P.force and W.why(e) or nil, unfilled = t == 'logistic-container' and e.force == P.force and unfilled(e) or nil, limit = limit, slots = slots, filter = filter, modules = modules, rocket = rocket, contents = contents, fuel = items(e.get_fuel_inventory()), ammo = ammo, drop_target = drop, mining_target = mining}`;

/** The entity under this player's cursor with what the hover panel shows, or null. */
export async function hovered(b: Bridge, player: string): Promise<Hovered | null> {
  const h = await query(b, HOVERED, { player });
  return h.name ? h : null;
}

export const FIND_MAX = 100; // so many of the nearest are listed at most; the total counts all
/** The map's factory search: own things of one name on the surface the character stands on, charted chunks only. A status is
 *  what is seen right now, so only in visible chunks and only for the things listed. The chart is asked once per chunk. */
export const FIND = PRE + `
if not prototypes.entity[A.name] then return J{unknown = true} end
local surf, f, o = P.physical_surface, P.force, P.physical_position
local out, chunks = {}, {} -- per chunk: false not charted, else whether it is visible now
for _, e in ipairs(surf.find_entities_filtered{name = A.name, force = f}) do
  local p = e.position
  local cx, cy = math.floor(p.x / 32), math.floor(p.y / 32)
  local k = cx .. ',' .. cy
  local seen = chunks[k]
  if seen == nil then
    seen = f.is_chunk_charted(surf, {cx, cy}) and {visible = f.is_chunk_visible(surf, {cx, cy})} or false
    chunks[k] = seen
  end
  if seen then out[#out+1] = {e = e, x = p.x, y = p.y, d = (p.x - o.x)^2 + (p.y - o.y)^2, visible = seen.visible} end
end
table.sort(out, function(a, b) return a.d < b.d end)
local things = {}
for i = 1, math.min(#out, A.limit) do
  local t = out[i]
  local status = t.visible and t.e.status
  things[i] = {position = {x = t.x, y = t.y}, status = status and rev(defines.entity_status, status) or nil}
end
return J{from = o, total = #out, things = things}`;

export type Found = { total: number; things: { position: Pos; status?: string }[] };

/** Where this player's own things called `name` stand, nearest first; null when the game has no entity of that name. */
export async function find(b: Bridge, player: string, name: string): Promise<Found | null> {
  const r = await query(b, FIND, { player, name, limit: FIND_MAX });
  if (r.unknown) return null;
  const d = (p: Pos) => Math.hypot(p.x - r.from.x, p.y - r.from.y);
  // an empty Lua table arrives as {}
  const things: Found['things'] = Array.isArray(r.things) ? r.things : [];
  return { total: r.total, things: [...things].sort((a, c) => d(a.position) - d(c.position)) };
}

const TILE = PRE + `
local surf, f, c = P.surface, P.force, A.near
local best, bd
for _, e in ipairs(surf.find_entities_filtered{position = c, radius = A.radius, name = A.resource}) do
  local ep = e.position
  if f.is_chunk_charted(surf, {math.floor(ep.x / 32), math.floor(ep.y / 32)}) then
    local d = (ep.x - c.x)^2 + (ep.y - c.y)^2
    if not bd or d < bd then best, bd = ep, d end
  end
end
return best and J(best) or '{}'`;

/** The charted tile of `resource` nearest to `near` within `radius` (ore is visible on the map; its amount is not). */
export async function resourceTile(b: Bridge, player: string, resource: string, near: Pos, radius = 40): Promise<Pos | null> {
  const r = await query(b, TILE, { player, resource, near, radius });
  return typeof r.x === 'number' ? r : null;
}

/** The client's game tick. */
export async function tick(b: Bridge): Promise<number> {
  return Number(await query(b, 'return tostring(game.tick)'));
}

/** The clock of the chat lines: it runs on while the game is paused, unlike the game tick, so only this one can be compared with a line's tick. */
export async function chatTick(b: Bridge): Promise<number> {
  return Number(await query(b, 'return tostring(game.ticks_played)'));
}

/** Names of the players connected to the game (the player list, as Tab shows it), this player included. Read only. */
export async function onlinePlayers(b: Bridge): Promise<string[]> {
  const r = await query(b, 'local o = {} for _, p in pairs(game.connected_players) do o[#o + 1] = p.name end return helpers.table_to_json(o)');
  return Array.isArray(r) ? r.map(String) : [];
}

export type Ping = { x: number; y: number; surface?: string };
/** One line of the on-screen console. Chat lines carry the speaker and map pings; game notices have no speaker
 *  and keep their locale key as `text` with its `params`. */
export type ConsoleLine = { tick: number; kind: 'chat' | 'notice'; from: string; text: string; pings: Ping[]; params?: unknown[] };


/** What this player's console shows (chat and notices), oldest first, only lines after `sinceTick`. */
export async function chat(b: Bridge, sinceTick = -1, limit = 100): Promise<ConsoleLine[]> {
  const r = await b.raw({ op: 'console', limit });
  if (!r.ok) throw new Error(`senses: ${r.error}`);
  const lines: ConsoleLine[] = [];
  for (const it of r.items as { tick: number; from?: string; message: { s: string; params?: unknown[] } }[]) {
    if (it.tick <= sinceTick) continue;
    const from = it.from ?? '';
    const isChat = from !== '' && it.message.s.startsWith(':');
    const text = isChat ? it.message.s.replace(/^: ?/, '') : it.message.s;
    const pings = parseGps(text);
    lines.push({ tick: it.tick, kind: isChat ? 'chat' : 'notice', from, text, pings, ...(isChat ? {} : { params: it.message.params ?? [] }) });
  }
  return lines.reverse();
}

const OBSTACLES = PRE + CHARTED + `
local surf, c, r = P.surface, A.center, A.radius
local area = {{c.x - r, c.y - r}, {c.x + r, c.y + r}}
local boxes, water, names = {}, {}, {}
for _, e in ipairs(surf.find_entities_filtered{area = area}) do
  local cm = e.prototype.collision_mask
  if e.type ~= 'character' and cm and cm.layers.player and shown(e) then
    -- a slanted thing's box is given upright, with its turn (orientation) apart
    for _, b in ipairs({e.bounding_box, e.secondary_bounding_box}) do
      boxes[#boxes+1] = {b.left_top.x, b.left_top.y, b.right_bottom.x, b.right_bottom.y, b.orientation}
      names[#boxes] = e.name
    end
  end
end
for _, t in ipairs(surf.find_tiles_filtered{area = area, collision_mask = 'player'}) do
  if charted(t.position.x, t.position.y) then water[#water+1] = {t.position.x, t.position.y} end
end
return J{boxes = #boxes > 0 and boxes or nil, water = #water > 0 and water or nil, names = #names > 0 and names or nil}`;

/** Things a character cannot walk through within a square around centre: entity collision boxes
 *  [x0, y0, x1, y1, turn when slanted] (boxes.ts; other characters excluded) and blocking tiles [x, y] (top-left corner; water). */
export async function obstacles(b: Bridge, player: string, center: Pos, radius: number):
  Promise<{ boxes: number[][]; water: number[][]; names: string[] }> {
  const r = await query(b, OBSTACLES, { player, center, radius });
  return { boxes: r.boxes ?? [], water: r.water ?? [], names: r.names ?? [] };
}

/** The electric lines on a piece of the map: poles, engines and boilers of this player's force. network: which line a thing hangs on (equal numbers are one line, as the wires show); absent when no pole reaches it. */
export type PowerLines = {
  poles: { name: string; position: Pos; network: number }[];
  engines: { name: string; position: Pos; box: Box; network?: number; status?: string }[];
  boilers: { name: string; position: Pos }[];
  machine?: { box: Box; network?: number };
};
const POWER_LINES = PRE + CHARTED + `
local bx, S = A.box, P.surface
local poles, engines, boilers, machine = {}, {}, {}, nil
local function inside(p) return p.x >= bx.left_top.x and p.x <= bx.right_bottom.x and p.y >= bx.left_top.y and p.y <= bx.right_bottom.y end
for _, e in ipairs(S.find_entities_filtered{area = {{bx.left_top.x, bx.left_top.y}, {bx.right_bottom.x, bx.right_bottom.y}}, type = {'electric-pole', 'generator', 'boiler'}, force = P.force}) do
  if inside(e.position) and shown(e) then
    if e.type == 'electric-pole' then poles[#poles+1] = {name = e.name, position = e.position, network = e.electric_network_id}
    elseif e.type == 'boiler' then boilers[#boilers+1] = {name = e.name, position = e.position}
    else engines[#engines+1] = {name = e.name, position = e.position, box = e.bounding_box, network = e.electric_network_id, status = e.status and rev(defines.entity_status, e.status) or nil} end
  end
end
local m = A.machine and S.find_entities_filtered{name = A.machine.name, position = A.machine.position, radius = 0.5, force = P.force, limit = 1}[1]
if m and inside(m.position) and shown(m) then machine = {box = m.bounding_box, network = m.electric_network_id} end
return J{poles = poles, engines = engines, boilers = boilers, machine = machine}`;

/** What the open window of an electric pole shows for its whole network: satisfaction (0 to 1), production and the most it can produce, and the demand, in watts. */
export type PowerWindow = { satisfaction: number; output: number; max: number; demand: number; planet?: string; /** The power plants of the planet, when they were looked at too. */ plant?: PlantFacts; /** Why that look failed. */ plantFailed?: string };
const POWER_WINDOW = `local P = game.get_player(A.player)
if P.opened_gui_type ~= defines.gui_type.entity then return 'null' end
local e = P.opened
if not e or not e.valid or e.type ~= 'electric-pole' then return 'null' end
local sub = e.electric_network
if not sub then return 'null' end
local f = sub.parent_network.flow_last_tick
return helpers.table_to_json{satisfaction = f.consumption_satisfaction, output = f.total_transfer * 60, max = f.maximum_production * 60, demand = f.maximum_consumption * 60, planet = e.surface.name}`;

/** One kind of machine of a power plant on this planet. units, on and mine count a machine of better quality for more than one (its output against a normal one).
 * ok, on: those that run or could; mine: those of them on the network looked at; off: those that stand, and what they lack (water, fuel or steam). */
export type PlantPart = { n: number; ok: number; units: number; on: number; mine: number; off: { x: number; y: number; units: number; lacks: 'water' | 'fuel' | 'steam' }[] };
/** The power plants of a planet, and the network of one pole (watts and joules). wish: what the machines ask for, also when they do not get it; made: what they got. solar: what the panels
 * offer now. here: a turbine or engine of the planet is on this network. other: the most that fusion and burner generators can make. hot: nuclear reactors at 990 degrees or more, heat in reactors without neighbours (each neighbour adds one).
 * day: only where the sun sets; now and the marks in parts of a day, sun: its strength against Nauvis. */
export type PlantFacts = { planet: string; satisfaction: number; wish: number; made: number; solar: number; charge: number; capacity: number; other: number; here: boolean;
  parts: Partial<Record<'steam-turbine' | 'steam-engine' | 'heat-exchanger' | 'boiler', PlantPart>>; hot?: { n: number; heat: number; x: number; y: number };
  day?: { now: number; dusk: number; evening: number; morning: number; dawn: number; ticks_per_day: number; sun: number }; /** The look with its way to the game and back, in ms. */ ms: number };
const POWER_PLANT = PRE + `local S = P.surface
local pole = S.find_entities_filtered{type = 'electric-pole', position = A.pole, radius = 0.5, force = P.force, limit = 1}[1]
local sub = pole and pole.electric_network
if not sub then return 'null' end
local net = sub.parent_network
local f, ES = net.flow_last_tick, defines.entity_status
local DRY = {[ES.no_input_fluid] = true, [ES.fluid_ingredient_shortage] = true, [ES.missing_required_fluid] = true}
local function all(types)
  local l = S.find_entities_filtered{force = P.force, type = types, limit = 3000}
  if #l >= 3000 then error('too many machines to look at') end
  return l
end
local function on(e) local n = e.electric_network return n ~= nil and n.parent_network == net end
local parts, other, here = {}, 0, false
local function add(e, lacks, runs, mine)
  local p, w = parts[e.name], e.quality.default_multiplier
  if not p then p = {n = 0, ok = 0, units = 0, on = 0, mine = 0, off = {}} parts[e.name] = p end
  p.n, p.units = p.n + 1, p.units + w
  if lacks then p.off[#p.off + 1] = {x = e.position.x, y = e.position.y, units = w, lacks = lacks}
  elseif runs then p.ok, p.on = p.ok + 1, p.on + w if mine then p.mine = p.mine + w end end
end
for _, e in ipairs(all({'generator', 'fusion-generator', 'burner-generator'})) do
  local st = e.status
  if e.name == 'steam-turbine' or e.name == 'steam-engine' then local mine = on(e) here = here or mine add(e, DRY[st] and 'steam' or nil, true, mine)
  elseif not DRY[st] and st ~= ES.no_fuel and on(e) then other = other + e.prototype.get_max_energy_production(e.quality) * 60 end
end
for _, e in ipairs(all('boiler')) do
  -- by the water in it, not the status: a heat exchanger without water still says it is working
  local st, water = e.status, e.get_fluid(1)
  add(e, (not water or water.amount < 1) and 'water' or st == ES.no_fuel and 'fuel' or nil, st ~= ES.low_temperature)
end
local hot
for _, e in ipairs(S.find_entities_filtered{force = P.force, name = 'nuclear-reactor'}) do
  if e.temperature >= 990 and e.status ~= ES.no_fuel then
    hot = hot or {n = 0, heat = 0, x = e.position.x, y = e.position.y}
    hot.n, hot.heat = hot.n + 1, hot.heat + (1 + e.neighbour_bonus) * e.quality.default_multiplier
  end
end
local sun, day = S.get_property('solar-power') / 100, nil
if not (S.always_day or S.freeze_daytime or S.platform or S.name == 'fulgora') and sun > 0 and S.ticks_per_day > 0 then
  day = {now = S.daytime, dusk = S.dusk, evening = S.evening, morning = S.morning, dawn = S.dawn, ticks_per_day = S.ticks_per_day, sun = sun}
end
return J{planet = S.name, satisfaction = f.consumption_satisfaction, wish = (f.primary_demand + f.secondary_demand) * 60, made = f.total_transfer * 60, solar = f.solar_output * 60,
  charge = f.accumulator_energy, capacity = f.accumulator_capacity, other = other, here = here, parts = parts, hot = hot, day = day}`;

const POWER_ICON = PRE + CHARTED + `
local bx = A.box
for _, e in ipairs(P.surface.find_entities_filtered{area = {{bx.left_top.x, bx.left_top.y}, {bx.right_bottom.x, bx.right_bottom.y}}, force = P.force}) do
  local s, id = e.status, e.electric_network_id
  if id and shown(e) and (s == defines.entity_status.low_power or s == defines.entity_status.no_power) then
    return J{network = id, dead = s == defines.entity_status.no_power}
  end
end
return 'null'`;

/** The power icon over a connected machine inside `box` (low or no power), with the network it hangs on; null when none shows. */
export async function powerIcon(b: Bridge, player: string, box: Box): Promise<{ network: number; dead: boolean } | null> {
  return (await query(b, POWER_ICON, { player, box })) ?? null;
}

/** The open pole window, or null when no pole window is open. */
export async function powerWindow(b: Bridge, player: string): Promise<PowerWindow | null> {
  return (await query(b, POWER_WINDOW, { player })) ?? null;
}

/** The power plants of the planet and the network of this pole; null when no pole of the team stands there. Heavier than the window: not on every look. */
export async function powerPlant(b: Bridge, player: string, pole: Pos): Promise<PlantFacts | null> {
  const from = Date.now(), r = await query(b, POWER_PLANT, { player, pole });
  if (!r) return null;
  const parts: PlantFacts['parts'] = Array.isArray(r.parts) ? {} : r.parts;
  for (const p of Object.values(parts)) if (!Array.isArray(p.off)) p.off = []; // an empty Lua table arrives as {}
  return { ...r, parts, ms: Date.now() - from };
}

/** Poles, steam engines and boilers inside `box` (what the open map showed, charted land only), and the line one machine hangs on. */
export async function powerLines(b: Bridge, player: string, box: Box, machine?: { name: string; position: Pos }): Promise<PowerLines> {
  const r = await query(b, POWER_LINES, { player, box, machine });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []); // an empty Lua table arrives as {}
  return { poles: list(r.poles), engines: list(r.engines), boilers: list(r.boilers), ...(r.machine ? { machine: r.machine } : {}) };
}
