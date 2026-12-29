// Routine build_plan (plain code, no model): builds a list of entities the way a skilled player would. It looks at the site, checks
// every entry before touching anything, clears a few trees, stands where many entries are in reach, builds them item by item with
// the stack kept in the hand, sets recipes, and reads back what stands. An entry that already stands is skipped and one that faces
// the wrong way is turned, so the same call again finishes a partial plan. Expected situations come back as a result, never a throw;
// keys, buttons and the hand are released on every exit.
import { clickBox, clickable, facingAccepted, flipOnly, addLosses, DEAD_PREFIX, type ClickBox, type Losses, type Player } from '../player.ts';
import { viewRect, type Looks } from '../looks.ts';
import { hits } from '../boxes.ts';
import { CHARTED, nearby, obstacles, query, type Box, type Pos } from '../senses.ts';
import { Cancelled, endWanted, STOP_WORDS, runningSignal, stopReason, type StopReason } from '../cancel.ts';
import { BELTS, beltAhead, feedsSaid, groundOf, mark } from './belt-route.ts';
import { beltsStood, brokenSaid, mendBelts, type Mend, type Stood } from './belt-guard.ts';
import { boxAt, canPlace, centre, dirOf, DIR_NUM, facingName, isDir, isFacing, NOT_CHARTED, laneIn, opposite, SWAPS, upgradeHint, overlaps, protos, sideNotes, snap, tileOf, vec, type BeltAt, type Dir, type Facing, type Proto } from '../build.ts';
import { inSlots, LEAST, loadable, loadTurret, magazines, mayStand, noLoad, ranOut, spare, TURRET, type Loaded } from './turret-load.ts';

export const BUILD_PLAN = { name: 'build_plan', version: 4 } as const;
export const MAX_ENTRIES = 60;
/** Trees and rocks one call clears at most; with more in the way the entries under them are reported instead. */
export const MAX_CLEAR = 10;
/** How far (tiles, each axis) a free place for the whole plan is looked for. */
export const MAX_SHIFT = 6;
/** Entries moved to the grid that the result names at most. */
export const MAX_MOVED = 12;
/** Entries failing one after another before the call gives up: something is wrong that the next entry will not fix. */
export const MAX_FAILS_IN_A_ROW = 5;
/** Longest a call goes on with no part placed and no step (a tile) made. */
export const IDLE_MS = 10_000;
/** Tries before a part is left out. */
const TRIES = 2;

export type PlanEntry = {
  name: string; x: number; y: number;
  /** One of the four; a ghost of a 45 degree thing (build_ghosts) may also carry one of the names between, which only placing and turning read. */
  direction?: Dir;
  /** Assembling machines: set after building. */
  recipe?: string;
  /** Underground belts: the end that takes items in, or the end that puts them out. direction is the way items travel for both. */
  underground?: 'input' | 'output';
};
export type PlanOptions = {
  entities: PlanEntry[];
  /** Added to every position. */
  anchor?: Pos;
  /** Only check and report. */
  dryRun?: boolean;
  /** false: refuse a plan with a belt that would feed a standing belt by accident (see planFeeds); true: allow it. Both name the
   *  standing belts that run into the plan. Absent (the routines that lay their own joins): not looked at. */
  join?: boolean;
  /** What stands already under its name is not turned: somebody placed it that way (rebuild_losses). */
  noTurn?: boolean;
  /** Build what can be built although some entries cannot. */
  partial?: boolean;
  /** Times one entry is tried before it counts as failed (route_belt, route_pipe). Default 1. */
  tries?: number;
  /** Default planSeconds(entities). */
  maxSeconds?: number;
  /** Aborted (rig/src/cancel.ts): the call ends within a moment as ok with what stands so far and interrupted: the reason. Default: the signal of the call it runs in. */
  signal?: AbortSignal;
  now?: () => number;
};
export type PlanHands = Pick<Player, 'self' | 'view' | 'walkTo' | 'mine' | 'place' | 'rotateEntity' | 'closeGui' | 'closeMap' | 'clearCursor' | 'releaseAll' | 'bridge' | 'name'
  | 'window' | 'ptsPerTile' | 'guiRects' | 'insertInto'> & { looks: Pick<Looks, 'map' | 'setRecipe'> };
/** An entry that cannot be built or was not: index in the list given, the world position it stands for, and why. */
export type Problem = { index: number; name: string; position: Pos; reason: string };
export type Standing = { index: number; name: string; position: Pos; direction: Facing | null };
export type PlanSummary = Mend & Losses & {
  /** Built by this call. */ placed: Standing[];
  /** Stood already, right name and direction. */ already: Standing[];
  /** Stood already and was turned by this call. */ rotated: Standing[];
  failed: Problem[];
  /** Neither built nor failed: not reached (stopped early, or the plan was not started). */ left: number;
  /** Items the bag is short of. */ missing: Record<string, number>;
  /** Trees and rocks cleared, or to be cleared when nothing was started. */ clear: Record<string, number>;
  /** Moving the whole plan by this fits (only when places are blocked and nothing of the plan stands yet). */ shift?: Pos;
  /** Entries whose position was moved to the tile grid. */ moved?: { name: string; asked: Pos; at: Pos }[];
  /** Poles of the plan that will not join: farther apart than their wire reaches. */ warnings?: string[];
  /** A tile missing between the end of a standing belt and the plan's first belt in the same line (looked at with join). */ belt_gaps?: string[];
  /** Standing belts that run into a tile of the plan: what they carry comes onto it. */ fed_by?: string[];
  /** Belts of the plan (or against its undergrounds) that run into the side of an underground, so one lane is shut. Built as asked. */ side_feeds?: string[];
  /** Gun turrets this call put down and loaded. */ loaded?: Loaded[];
  /** The magazines did not reach for every gun turret, or one could not be loaded: how many did, and why. */ turrets?: string;
  started: boolean; seconds: number;
};
export type PlanResult = ({ ok: true; interrupted?: StopReason; next?: string } & PlanSummary) | ({ ok: false; reason: string } & PlanSummary);

/** The time one call gives itself: measured 0.4 to 0.8 s an entry and 1 s a recipe, with room for walks and trees. */
export function planSeconds(entities: { recipe?: string }[]): number {
  return Math.min(210, 30 + 2 * entities.length + 4 * entities.filter((e) => e.recipe).length);
}

type PolePoint = { position: Pos; wire: number; standing?: boolean };
/**
 * Where a plan's poles leave the line broken: two of its poles, or the plan and the nearest standing pole, with more between them than the
 * wire of the shorter one reaches (straight line). Poles in two rows that both join a standing line are fine, whatever their order.
 */
export function poleGaps(poles: PolePoint[]): string[] {
  const groups: PolePoint[][] = [];
  const joins = (a: PolePoint, b: PolePoint) => dist(a.position, b.position) <= Math.min(a.wire, b.wire) + 1e-6;
  for (const p of poles) {
    const hit = groups.filter((g) => g.some((q) => joins(p, q)));
    for (const g of hit) groups.splice(groups.indexOf(g), 1);
    groups.push([p, ...hit.flat()]);
  }
  const out: string[] = [];
  const pairs = new Set<string>();
  for (const g of groups) {
    const own = g.filter((p) => !p.standing);
    if (!own.length) continue; // a standing line that is not the plan's business
    let best: { a: PolePoint; b: PolePoint; gap: number } | undefined;
    // the plan's own other poles first; a standing line only when the whole plan hangs on none
    const others = groups.filter((x) => x !== g && x.some((p) => !p.standing)).flat();
    for (const list of [others, g.some((p) => p.standing) || others.length ? [] : groups.filter((x) => x !== g).flat()]) {
      for (const a of own) for (const b of list) { const gap = dist(a.position, b.position); if (!best || gap < best.gap) best = { a, b, gap }; }
      if (best) break;
    }
    if (!best) continue;
    const key = [at(best.a.position), at(best.b.position)].sort().join(' and ');
    if (pairs.has(key)) continue;
    pairs.add(key);
    out.push(`the poles at ${key} are ${Math.round(best.gap * 100) / 100} tiles apart${best.b.standing ? ' (one stands already)' : ''}, the wire reaches ${Math.min(best.a.wire, best.b.wire)}: they will not join, put one between`);
  }
  return out;
}

/** The body glides on after a walk has ended (measured: up to 0.42 tiles), so an entry at the very edge of reach may be out of it when its turn comes. */
const DRIFT = 0.5;

export type Item = PlanEntry & { index: number; proto: Proto; position: Pos; box: Box; turns: boolean; /** It turns only once its fluid recipe is set. */ late?: boolean };
export type Hit = { name: string; type: string; position: Pos; natural: boolean; up?: boolean; /** The way it faces, for a thing of ours of the entry's name that turns in 45 degree steps. */ faces?: number };
export type There = { name: string; direction: number; end?: 'input' | 'output'; recipe?: string };
export type Site = { type: string; /** A machine with fluid boxes has a front: always (chemical plant), or late, once it has a recipe with a fluid (assembling machine 2, foundry). */ front?: 'always' | 'late'; there?: There; hits: Hit[]; water: boolean; person?: string; recipe?: { known: boolean; enabled: boolean; can: boolean } };

// What a player sees at each place of the plan: the entity of that name standing there (its facing, an underground belt's end, the
// recipe icon), what else covers the spot, water, a person standing on it; and whether the recipe can be chosen in that machine.
const SITE = `local P = game.get_player(A.player)
${CHARTED}${SWAPS}local skip = {resource = true, ['item-entity'] = true, corpse = true, ['character-corpse'] = true, ['entity-ghost'] = true, ['tile-ghost'] = true, fish = true}
local out = {}
for i, c in ipairs(A.list) do
  local o = {hits = {}, water = false, type = prototypes.entity[c.name].type}
  local b = c.box
  local area = {{b.left_top.x + 0.05, b.left_top.y + 0.05}, {b.right_bottom.x - 0.05, b.right_bottom.y - 0.05}}
  for _, e in ipairs(P.surface.find_entities_filtered{area = area}) do
    if shown(e) and not skip[e.type] then
      local p = e.position
      if e.type == 'character' then
        o.person = e == P.character and 'you' or (e.player and e.player.name or 'someone')
      elseif e.name == c.name and math.abs(p.x - c.position.x) < 0.1 and math.abs(p.y - c.position.y) < 0.1 then
        local r = e.type == 'assembling-machine' and e.get_recipe()
        o.there = {name = e.name, direction = e.direction, ['end'] = e.type == 'underground-belt' and e.belt_to_ground_type or nil, recipe = r and r.name or nil}
      elseif e.prototype.collision_mask and next(e.prototype.collision_mask.layers) then
        o.hits[#o.hits+1] = {name = e.name, type = e.type, position = {x = p.x, y = p.y}, up = e.force == P.force and math.abs(p.x - c.position.x) < 0.1 and math.abs(p.y - c.position.y) < 0.1 and swaps(e.prototype, prototypes.entity[c.name]), faces = e.force == P.force and e.name == c.name and e.prototype.has_flag('building-direction-8-way') and e.direction or nil, natural = e.minable and (e.type == 'tree' or e.type == 'simple-entity') and e.force.name == 'neutral'}
      end
    end
  end
  -- The own body blocks a spot it only touches with its edge, which the area above leaves out.
  local q = P.character and P.character.bounding_box
  if q and not o.person and q.left_top.x < b.right_bottom.x and q.right_bottom.x > b.left_top.x and q.left_top.y < b.right_bottom.y and q.right_bottom.y > b.left_top.y then o.person = 'you' end
  for _, t in ipairs(P.surface.find_tiles_filtered{area = area, collision_mask = 'player', limit = 1}) do
    if charted(t.position.x, t.position.y) then o.water = true end
  end
  if c.recipe then
    local r, cats = P.force.recipes[c.recipe], prototypes.entity[c.name].crafting_categories or {}
    local can = false
    if r then for _, k in ipairs(r.prototype.categories) do if cats[k] then can = true end end end
    o.recipe = {known = r ~= nil, enabled = r ~= nil and r.enabled, can = can}
  end
  local m = prototypes.entity[c.name]
  if c.fluids and m.type == 'assembling-machine' then
    if not m.fluid_boxes_off_when_no_fluid_recipe then o.front = 'always'
    elseif c.recipe and P.force.recipes[c.recipe] then
      local q = P.force.recipes[c.recipe].prototype
      for _, l in ipairs{q.ingredients, q.products} do for _, x in ipairs(l) do if x.type == 'fluid' then o.front = 'late' end end end
    end
  end
  out[i] = o
end
return helpers.table_to_json(out)`;

export async function readSite(h: PlanHands, items: Item[]): Promise<Site[]> {
  if (!items.length) return [];
  const r = await query(h.bridge, SITE, { player: h.name, list: items.map((i) => ({ name: i.name, position: i.position, box: i.box, recipe: i.recipe, ...(i.proto?.fluidboxes?.length ? { fluids: true } : {}) })) });
  return (r as (Site & { hits: unknown })[]).map((s) => ({ ...s, hits: Array.isArray(s.hits) ? s.hits as Hit[] : [] })); // an empty Lua table arrives as {}
}

const tilesUnder = (b: Box): Pos[] => {
  const out: Pos[] = [];
  for (let x = Math.floor(b.left_top.x); x < b.right_bottom.x; x++) for (let y = Math.floor(b.left_top.y); y < b.right_bottom.y; y++) out.push({ x: x + 0.5, y: y + 0.5 });
  return out;
};
const at = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const union = (boxes: Box[], grow = 0): Box => ({
  left_top: { x: Math.min(...boxes.map((b) => b.left_top.x)) - grow, y: Math.min(...boxes.map((b) => b.left_top.y)) - grow },
  right_bottom: { x: Math.max(...boxes.map((b) => b.right_bottom.x)) + grow, y: Math.max(...boxes.map((b) => b.right_bottom.y)) + grow },
});
const inside = (a: Box, b: Box) => a.left_top.x >= b.left_top.x && a.left_top.y >= b.left_top.y && a.right_bottom.x <= b.right_bottom.x && a.right_bottom.y <= b.right_bottom.y;
const moved = (b: Box, s: Pos): Box => ({ left_top: { x: b.left_top.x + s.x, y: b.left_top.y + s.y }, right_bottom: { x: b.right_bottom.x + s.x, y: b.right_bottom.y + s.y } });

/** Pairs that share ground: for each entry that overlaps an earlier one, the index of that earlier one. */
export function planOverlaps(boxes: Box[]): Map<number, number> {
  const out = new Map<number, number>();
  for (let j = 1; j < boxes.length; j++) for (let i = 0; i < j; i++) if (!out.has(i) && overlaps(boxes[i], boxes[j])) { out.set(j, i); break; }
  return out;
}

const isInserter = (name: string) => /inserter$/.test(name);

/** Machines without a front: R does not turn them (measured on assembling-machine-1), so a direction asked for them is ignored. One with fluid boxes has a front (Site.front), and so has one that is not square: a recycler is a furnace of 2 x 4 tiles. */
const NO_FRONT = new Set(['assembling-machine', 'furnace', 'lab', 'container', 'logistic-container', 'electric-pole', 'beacon', 'radar', 'lamp']);

/** Settles whether an entry turns, from what its place shows. */
export function settleFront(i: Item, s: Site): void {
  if (!NO_FRONT.has(s.type) || i.proto.tileWidth !== i.proto.tileHeight) return;
  if (!s.front) i.turns = false;
  i.late = s.front === 'late' && !!i.direction;
}

/** What is wrong with what stands at an entry, or null when it is what the plan asks for. */
export function mismatch(i: Item, t: There): 'turn' | 'end' | 'recipe' | 'no-recipe' | null {
  if (i.late && t.recipe !== i.recipe) return t.recipe ? 'recipe' : 'no-recipe'; // its front comes with the recipe
  if (i.underground) {
    const facing = dirOf(t.direction);
    if (facing === i.direction && t.end === i.underground) return null;
    return facing === opposite(i.direction!) && t.end !== i.underground ? 'turn' : 'end'; // R turns an underground belt round and swaps its end
  }
  if (i.turns && i.direction) {
    const d = facingName(t.direction);
    if (!d || !facingAccepted(i.name, d, i.direction)) return 'turn';
  }
  if (i.recipe && t.recipe !== i.recipe) return t.recipe ? 'recipe' : 'no-recipe';
  return null;
}

/**
 * The place to stand for the next stretch: the entry nearest to the character must be clickable from it, then as many others as
 * possible, then the shortest walk (ten tiles of walking weigh as much as one entry). Null when no candidate can click that entry.
 */
export function bestStand(from: Pos, targets: Pos[], box: ClickBox, reach: number, standable: (p: Pos) => boolean): Pos | null {
  if (!targets.length) return null;
  const next = targets.reduce((a, b) => (dist(b, from) < dist(a, from) ? b : a));
  const R = Math.ceil(reach);
  const cands: Pos[] = [from];
  for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++) cands.push({ x: Math.floor(next.x) + dx + 0.5, y: Math.floor(next.y) + dy + 0.5 });
  let best: Pos | null = null, score = -Infinity;
  for (const c of cands) {
    const can = (t: Pos) => clickable({ x: t.x - c.x, y: t.y - c.y }, box, reach);
    if (!can(next)) continue;
    const s = targets.filter(can).length - dist(c, from) / 10;
    if (s > score && standable(c)) { best = c; score = s; }
  }
  return best;
}

/** Whether the body standing at p is on the ground of a box. */
const onSpot = (b: Box, p: Pos) => p.x > b.left_top.x - 0.2 && p.x < b.right_bottom.x + 0.2 && p.y > b.left_top.y - 0.2 && p.y < b.right_bottom.y + 0.2;

/** The order of work at one spot: item by item (the hand keeps the stack), one direction after the other, then along the row. Underground belts last, inputs before outputs. */
export function workOrder<T extends { name: string; position: Pos; direction?: Dir; underground?: string }>(list: T[]): T[] {
  const n = new Map<string, number>();
  for (const i of list) n.set(i.name, (n.get(i.name) ?? 0) + 1);
  const key = (i: T) => (i.underground ? (i.underground === 'input' ? 1 : 2) : 0);
  return [...list].sort((a, b) => key(a) - key(b) || n.get(b.name)! - n.get(a.name)! || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    || (a.direction ?? '').localeCompare(b.direction ?? '') || a.position.y - b.position.y || a.position.x - b.position.x);
}

/** What stands of the plan, noted in the agent's memory as its builder knows it (a thing destroyed later is rebuilt from this). */
async function noteBuilt(h: PlanHands, o: PlanOptions, r: PlanResult): Promise<void> {
  const memory = (h.looks as Partial<Pick<Looks, 'memory'>>).memory;
  const stood = [...r.placed, ...r.already, ...r.rotated];
  if (!memory || o.dryRun || !stood.length) return;
  try {
    const clock = { tick: (await h.self()).tick, wall: Date.now() };
    for (const s of stood) {
      const e = o.entities[s.index]!;
      memory.remember('built', `${s.position.x},${s.position.y}`, { name: s.name, position: s.position,
        ...(s.direction ? { direction: DIR_NUM[s.direction] } : {}), ...(e.recipe ? { recipe: e.recipe } : {}), ...(e.underground ? { underground: e.underground } : {}) }, clock);
    }
  } catch { /* they stand; the note is only a memory */ }
}

// The belts, underground belts and splitters standing on some tiles: facing, what lies on the lanes, and the tiles that feed them
// (belt neighbours; for an underground exit its entrance too).
export const FEEDS = `local P = game.get_player(A.player)
${CHARTED}local out, seen = {}, {}
for _, t in ipairs(A.tiles) do
  for _, e in ipairs(P.surface.find_entities_filtered{type = {'transport-belt', 'underground-belt', 'splitter'}, position = {t.x, t.y}}) do
    local key = e.position.x .. ',' .. e.position.y
    if shown(e) and not seen[key] then
      seen[key] = true
      local b, tiles, items, from = e.bounding_box, {}, {}, {}
      for x = math.floor(b.left_top.x + 0.1), math.ceil(b.right_bottom.x - 0.1) - 1 do for y = math.floor(b.left_top.y + 0.1), math.ceil(b.right_bottom.y - 0.1) - 1 do tiles[#tiles + 1] = {x = x, y = y} end end
      for i = 1, e.get_max_transport_line_index() do for _, c in ipairs(e.get_transport_line(i).get_contents()) do items[#items + 1] = c.name end end
      for _, n in ipairs(e.belt_neighbours.inputs) do if n.type ~= 'entity-ghost' then from[#from + 1] = {x = math.floor(n.position.x), y = math.floor(n.position.y)} end end
      local end_ = e.type == 'underground-belt' and e.belt_to_ground_type or nil
      local pair = end_ == 'output' and e.underground_belt_neighbour
      if pair then from[#from + 1] = {x = math.floor(pair.position.x), y = math.floor(pair.position.y)} end
      out[#out + 1] = {type = e.type, direction = e.direction, ['end'] = end_, tiles = tiles, items = items, from = from}
    end
  end
end
return helpers.table_to_json(out)`;

type Standing_ = { type: string; direction: number; end?: 'input' | 'output'; tiles: Pos[]; items: string[]; from: Pos[] };
type Part = { name: string; tiles: Pos[]; d: Dir; end?: 'input' | 'output' };
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : []); // an empty Lua table arrives as {}
const tileKey = (t: Pos) => `${t.x},${t.y}`;
const SIDES: Dir[] = ['north', 'east', 'south', 'west'];
const stepped = (t: Pos, d: Dir, k = 1): Pos => ({ x: t.x + k * vec(d).x, y: t.y + k * vec(d).y });
/** Whether a part that faces d takes what a belt facing `feed` brings to it. */
const takes = (type: string, end: 'input' | 'output' | undefined, d: Dir, feed: Dir): boolean =>
  type === 'splitter' ? feed === d : type === 'underground-belt' ? (end === 'input' && feed === d) || laneIn(end!, d, feed) !== null : feed !== opposite(d);

const MAX_GAPS = 5;
/** Plan belts that begin one empty tile behind the end of a standing belt of the same line and way: the tile that is missing. */
export async function beltGaps(h: Pick<Player, 'bridge' | 'name'>, plan: Part[], stands: Set<Part>): Promise<string[]> {
  const own = new Set(plan.flatMap((p) => p.tiles.map(tileKey)));
  const spots = plan.filter((p) => !stands.has(p) && p.end !== 'output').flatMap((p) => p.tiles.map((t) => ({ first: t, gap: stepped(t, p.d, -1), end: stepped(t, p.d, -2), d: p.d })))
    .filter((s) => !own.has(tileKey(s.gap)) && !own.has(tileKey(s.end)));
  if (!spots.length) return [];
  const read = list<Standing_>(await query(h.bridge, FEEDS, { player: h.name, tiles: spots.flatMap((s) => [centre(s.gap), centre(s.end)]) }));
  const at = new Map(read.flatMap((s) => list<Pos>(s.tiles).map((t) => [tileKey(t), s] as const)));
  const where = (t: Pos) => `${centre(t).x},${centre(t).y}`;
  return spots.filter((s) => {
    const e = at.get(tileKey(s.end));
    return !at.has(tileKey(s.gap)) && e !== undefined && e.end !== 'input' && dirOf(e.direction) === s.d;
  }).slice(0, MAX_GAPS).map((s) => `standing belt ends at ${where(s.end)}, your first belt is at ${where(s.first)}: ${where(s.gap)} is missing`);
}

/**
 * The standing belts a plan's belts would feed (into: their tiles, those allowed left out) and those that run into the plan (fedBy).
 * Allowed: the standing belt goes on the plan's line (fed from behind, or nothing else feeds it) and carries only what the standing
 * belts that feed the run carry; or nothing else feeds it and either it is empty, or the run is and goes the same way.
 */
export async function planFeeds(h: Pick<Player, 'bridge' | 'name'>, plan: Part[], stands: Set<Part>): Promise<{ into: Pos[]; fedBy: Pos[] }> {
  if (!plan.length) return { into: [], fedBy: [] };
  const own = new Set(plan.flatMap((p) => p.tiles.map(tileKey)));
  const near = new Map(plan.flatMap((p) => p.tiles.flatMap((t) => SIDES.map((d) => stepped(t, d)))).filter((t) => !own.has(tileKey(t))).map((t) => [tileKey(t), t]));
  const read = list<Standing_>(await query(h.bridge, FEEDS, { player: h.name, tiles: [...near.values()].map(centre) }))
    .map((s) => ({ ...s, tiles: list<Pos>(s.tiles), items: list<string>(s.items), from: list<Pos>(s.from) }))
    .filter((s) => !s.tiles.some((t) => own.has(tileKey(t))));
  const at = new Map(read.flatMap((s) => s.tiles.map((t) => [tileKey(t), s] as const)));
  const ground = (() => {
    const all = [...near.values()], x = Math.min(...all.map((t) => t.x)), y = Math.min(...all.map((t) => t.y));
    const g = groundOf(x, y, Math.max(...all.map((t) => t.x)) - x + 1, Math.max(...all.map((t) => t.y)) - y + 1);
    for (const s of read) for (const t of s.tiles) mark(g, t, BELTS);
    return g;
  })();
  const fedBy = read.filter((s) => s.end !== 'input' && s.tiles.some((t) => own.has(tileKey(stepped(t, dirOf(s.direction)!)))));
  const owner = new Map(plan.flatMap((p) => p.tiles.map((t) => [tileKey(t), p] as const)));
  /** What lies on the standing belts that feed the run of the plan which ends in this part. */
  const upstream = (last: Part): string[] => {
    const run = new Set([last]), items: string[] = [];
    for (const p of run) {
      for (const t of p.tiles) for (const d of SIDES) { // whatever stands or is planned on a side and faces this tile
        const q = stepped(t, opposite(d)), mine = owner.get(tileKey(q)), there = at.get(tileKey(q));
        if (mine && mine !== p && mine.end !== 'input' && mine.d === d && takes('transport-belt', p.end, p.d, d)) run.add(mine);
        if (there && there.end !== 'input' && dirOf(there.direction) === d) items.push(...there.items);
      }
      if (p.end === 'output') for (let k = 1; k <= 11; k++) { // its entrance, the nearest behind
        const q = owner.get(tileKey(stepped(p.tiles[0]!, p.d, -k)));
        if (q?.name === p.name && q.end === 'input' && q.d === p.d) { run.add(q); break; }
      }
    }
    return [...new Set(items)];
  };
  const into = new Map<string, Pos>();
  for (const p of plan) {
    if (stands.has(p)) continue; // it stands: it feeds already
    for (const t of p.tiles) {
      const hit = p.end !== 'input' && beltAhead(ground, t, p.d);
      if (!hit || own.has(tileKey(hit))) continue;
      const s = at.get(tileKey(hit))!, d = dirOf(s.direction)!;
      if (!takes(s.type, s.end, d, p.d)) continue;
      const alone = s.from.every((f) => own.has(tileKey(f)));
      const goesOn = p.d === d || (alone && s.type === 'transport-belt');
      const carried = upstream(p), lies = new Set(s.items);
      const same = lies.size > 0 && [...lies].every((i) => carried.includes(i));
      if (!(goesOn && (same || (alone && (carried.length ? !lies.size : p.d === d))))) into.set(tileKey(hit), hit);
    }
  }
  return { into: [...into.values()], fedBy: fedBy.map((s) => s.tiles[0]!) };
}

export async function buildPlan(h: PlanHands, o: PlanOptions): Promise<PlanResult> {
  const r = await runPlan(h, o);
  await noteBuilt(h, o, r);
  const belts = o.entities.flatMap((e): BeltAt[] => {
    const under = String(e.name).endsWith('underground-belt');
    const x = e.x + (o.anchor?.x ?? 0), y = e.y + (o.anchor?.y ?? 0), direction = e.direction ?? 'north';
    if (!(under || String(e.name).endsWith('transport-belt')) || !isDir(direction) || !Number.isFinite(x + y)) return [];
    return [{ x, y, direction, ...(under && e.underground ? { end: e.underground } : {}) }];
  });
  const side = await sideNotes(h.bridge, h.name, belts);
  return side.length ? { ...r, side_feeds: side } : r;
}

async function runPlan(h: PlanHands, o: PlanOptions): Promise<PlanResult> {
  const now = o.now ?? Date.now, t0 = now();
  const deadline = t0 + (o.maxSeconds ?? planSeconds(o.entities)) * 1000;
  const placed: Standing[] = [], already: Standing[] = [], rotated: Standing[] = [], failed: Problem[] = [];
  const shifted: NonNullable<PlanSummary['moved']> = [];
  let missing: Record<string, number> = {}, clear: Record<string, number> = {}, shift: Pos | undefined, started = false;
  const losses: Losses = {}; // what hand mining took beside its target, or may have
  const loaded: Loaded[] = [];
  let guns = 0, inBag = 0, unloaded = ''; // gun turrets to put down, the magazines there were, the first load that failed
  let toLoad = 0, canLoad = 0; // turrets the bag can still load, and could at the start
  let slotted = false, noneWhy = ''; // magazines in the ammunition slots at the start, and why a turret gets none
  let spares: ReturnType<typeof spare> = []; // what could go into turrets at the start
  const unarmed = new Set<number>(); // turrets refused because the magazines reach only the ones before them
  const doubt = new Map<number, Pos>(); // turrets whose placing did not report success, not seen loaded since
  const turretNote = (): string | undefined => {
    const said = unloaded ? `placed and loaded ${loaded.length} of ${guns}: ${unloaded}`
      : !guns || canLoad >= guns ? ''
      : `${o.dryRun ? `would place and load ${canLoad}` : `placed and loaded ${loaded.length}`} of ${guns}: ${slotted ? `your bag and ammo slots held ${inBag} magazines to spare` : `the bag held ${inBag} magazines`} at the start, ${LEAST} a turret needed; get ${(guns - canLoad) * LEAST} more and call again`;
    return [said, ...[...doubt.values()].map(mayStand)].filter(Boolean).join('; ') || undefined;
  };
  const summary = (): PlanSummary => ({
    ...(loaded.length ? { loaded } : {}), ...(turretNote() ? { turrets: turretNote()! } : {}),
    ...losses, placed, already, rotated, failed: failed.map((f) => (unarmed.has(f.index) ? { ...f, reason: `not placed, no magazines for it: ${ranOut(spares, loaded, guns)}` } : f)).sort((a, b) => a.index - b.index), left: o.entities.length - placed.length - already.length - rotated.length - failed.length,
    missing, clear, ...(shift ? { shift } : {}), ...(shifted.length ? { moved: shifted } : {}), ...(warnings.length ? { warnings } : {}), ...(fedBy.length ? { fed_by: fedBy } : {}), ...(gaps.length ? { belt_gaps: gaps } : {}), started, seconds: Math.round((now() - t0) / 100) / 10, ...mend,
  });
  const fail = (reason: string): PlanResult => ({ ok: false, reason, ...summary() });
  const signal = o.signal ?? runningSignal();
  let warnings: string[] = [], fedBy: string[] = [], gaps: string[] = [];
  let stood: Stood[] | null = null, mine: Pos[] = [], mend: Mend = {};
  let lastWhy = '', lastFor: Item | undefined; // the last thing that kept an entry from being built, and which entry
  const problem = (i: { index: number; name: string; position: Pos }, reason: string) => { if (!failed.some((f) => f.index === i.index)) failed.push({ index: i.index, name: i.name, position: i.position, reason }); };
  const standing = (i: Item, t: There): Standing => ({ index: i.index, name: i.name, position: i.position, direction: facingName(t.direction) });

  const load = async (i: Item) => {
    const l = await loadTurret(h, i.position, Math.max(1, toLoad));
    doubt.delete(i.index);
    if (l.ok) { const { ok: _, ...done } = l; loaded.push(done); toLoad--; }
    else unloaded = `the turret at ${at(i.position)} stands empty (${l.reason})`;
  };

  const run = async (): Promise<string | 'interrupted' | 'time' | null> => {
    if (!o.entities.length) return 'the plan is empty';
    if (o.entities.length > MAX_ENTRIES) return `the plan has ${o.entities.length} entries: at most ${MAX_ENTRIES} in one call`;
    let me = await h.self();
    if (!me.reach) return 'no character';
    if (me.render_mode !== 'game') { const m = await h.closeMap(); if (!m.ok) return m.reason; }
    for (const step of [await h.closeGui(), await h.clearCursor()]) if (!step.ok) return step.reason;

    // ----- 1. check everything before touching anything -----
    const known = await protos(h.bridge, [...new Set(o.entities.map((e) => String(e.name)))]);
    const items: Item[] = [];
    o.entities.forEach((e, index) => {
      const p = { x: e.x + (o.anchor?.x ?? 0), y: e.y + (o.anchor?.y ?? 0) };
      const bad = (why: string) => problem({ index, name: String(e.name), position: p }, why);
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return bad('needs a finite x and y');
      const proto = known[e.name];
      if (!proto) return bad('no entity of that name exists');
      if (!proto.item) return bad('cannot be built by hand');
      if (e.direction !== undefined && !isFacing(e.direction)) return bad(`unknown direction "${e.direction}"`);
      const belt = proto.maxUnderground !== undefined && /underground-belt$/.test(e.name);
      if (belt && e.underground !== 'input' && e.underground !== 'output') return bad('say underground: input or output');
      if (belt && !e.direction) return bad('an underground belt needs a direction (the way items travel)');
      const dir = e.direction ?? 'north';
      const position = snap(proto, dir, p);
      if (dist(p, position) > 0.01 && shifted.length < MAX_MOVED) shifted.push({ name: e.name, asked: p, at: position });
      items.push({ ...e, underground: belt ? e.underground : undefined, index, proto, position, box: boxAt(proto, position, dir), turns: proto.supportsDirection });
    });
    for (const [j, i] of planOverlaps(items.map((x) => x.box))) problem(items[j], `overlaps the ${items[i].name} at ${at(items[i].position)} of this plan`);
    const good = () => items.filter((i) => !failed.some((f) => f.index === i.index));
    if (!items.length) return `not started: ${failed.length} of ${o.entities.length} entries cannot be built`;

    // The site must be in view: on the screen, else on the map (opened and panned there, as a player would).
    const site = union(items.map((i) => i.box));
    let view: Box = viewRect(h as unknown as Player, await h.view());
    if (!inside(site, view)) {
      const m = await h.looks.map(union([site], MAX_SHIFT), { refresh: true });
      if (!m.ok) return `could not look at the site on the map: ${m.reason}`;
      view = m.value.rect;
      if (!inside(site, view)) return 'the site does not fit on the map view: split the plan';
    }
    const planPoles = good().filter((i) => i.proto.wireReach);
    if (planPoles.length) { // a warning only: a failed look costs the warning, not the plan
      const mid = { x: (view.left_top.x + view.right_bottom.x) / 2, y: (view.left_top.y + view.right_bottom.y) / 2 };
      const there = (await nearby(h.bridge, h.name, dist(mid, view.left_top), { center: mid, types: ['electric-pole'], limit: 2000, resources: false }).catch(() => []))
        .filter((e) => inside(e.box, view) && !planPoles.some((i) => dist(i.position, e.position) < 0.5));
      const wires = await protos(h.bridge, [...new Set(there.map((e) => e.name))]).catch(() => ({}) as Record<string, Proto>);
      warnings = poleGaps([...planPoles.map((i) => ({ position: i.position, wire: i.proto.wireReach! })),
        ...there.filter((e) => wires[e.name]?.wireReach).map((e) => ({ position: e.position, wire: wires[e.name].wireReach!, standing: true }))]);
    }
    const sites = new Map<number, Site>();
    const looked = good();
    (await readSite(h, looked)).forEach((s, k) => sites.set(looked[k].index, s));
    const todo: Item[] = [];
    for (const i of looked) {
      const s = sites.get(i.index)!;
      settleFront(i, s);
      if (s.recipe) {
        const why = s.type !== 'assembling-machine' ? 'has no recipe to set' : !s.recipe.known ? `unknown recipe ${i.recipe}` : !s.recipe.enabled ? `recipe ${i.recipe} is not researched` : !s.recipe.can ? `cannot make ${i.recipe}` : null;
        if (why) { problem(i, why); continue; }
      }
      if (o.noTurn && s.there) i.turns = i.late = false;
      const wrong = s.there ? mismatch(i, s.there) : null;
      if (s.there && (!wrong || (o.noTurn && wrong === 'turn'))) already.push(standing(i, s.there));
      else if (wrong === 'end') problem(i, `an underground belt stands there as the ${s.there!.end} facing ${dirOf(s.there!.direction)}: pick it up first`);
      else if (wrong === 'recipe') problem(i, `stands there but makes ${s.there!.recipe}, not ${i.recipe}: change it with set_recipe if it is yours to change`);
      else todo.push(i);
    }
    const build = todo.filter((i) => !sites.get(i.index)!.there);
    if (o.join !== undefined) {
      const stands = new Set<Part>();
      const parts = items.flatMap((i): Part[] => {
        if (!['transport-belt', 'underground-belt', 'splitter'].includes(sites.get(i.index)?.type ?? '')) return [];
        const p: Part = { name: i.name, tiles: tilesUnder(i.box).map(tileOf), d: i.direction ?? 'north', ...(i.underground ? { end: i.underground } : {}) };
        if (already.some((a) => a.index === i.index)) stands.add(p);
        return [p];
      });
      const f = await planFeeds(h, parts, stands);
      gaps = await beltGaps(h, parts, stands);
      fedBy = f.fedBy.map((t) => `the standing belt at ${t.x},${t.y} runs into this plan`);
      if (f.into.length && !o.join) return `not started: ${feedsSaid(f.into)}`;
    }
    const green = await canPlace(h.bridge, h.name, build.map((i) => ({ name: i.name, position: i.position, direction: i.direction ?? 'north' })));
    const blocked: Item[] = [];
    const trees = new Map<string, Hit>();
    const under = new Map<number, Hit[]>();
    build.forEach((i, k) => {
      if (green[k].ok) return;
      const s = sites.get(i.index)!;
      if (s.person === 'you' && !s.hits.length && !s.water && !green[k].guarded) return; // it steps aside before it builds there
      const solid = s.hits.filter((x) => !x.natural), natural = s.hits.filter((x) => x.natural);
      // The same turret asked for a side way: its footprint turns with it, so it lies half a tile off the entry. R cannot turn it there.
      const turret = i.direction && !o.noTurn ? solid.find((x) => x.faces !== undefined && (DIR_NUM[i.direction!] - x.faces) % 8 !== 0
        && Math.abs(x.position.x - i.position.x) < 0.6 && Math.abs(x.position.y - i.position.y) < 0.6) : undefined;
      const why = green[k].uncharted ? NOT_CHARTED : green[k].guarded ? `it lies in ${green[k].guarded}` : turret ? flipOnly(turret.name, turret.faces!, i.direction!) : solid.length ? (solid[0].up ? upgradeHint(solid[0].name, i.name) : `${solid[0].name} at ${at(solid[0].position)} in the way`) : s.water ? 'water in the way'
        : green[k].mixes ? green[k].mixes! : natural.length ? null : s.type === 'mining-drill' ? 'no ore under it that this drill mines' : green[k].blockedBy ? `${green[k].blockedBy} in the way` : 'the game does not allow it there';
      if (why) { problem(i, why); blocked.push(i); return; }
      under.set(i.index, natural);
      for (const t of natural) trees.set(`${t.name}@${t.position.x},${t.position.y}`, t);
    });
    if (trees.size > MAX_CLEAR) {
      for (const [index, list] of under) { const i = items.find((x) => x.index === index)!; problem(i, `${list[0].name} in the way, and ${trees.size} trees and rocks on the site are more than ${MAX_CLEAR} to clear`); blocked.push(i); }
      trees.clear();
    }
    clear = count([...trees.values()]);
    // The bag, counted for what is left to build, in the order given: the entries it does not reach are named.
    me = await h.self();
    const bag = new Map<string, number>();
    for (const s of me.inventory) bag.set(s.name, (bag.get(s.name) ?? 0) + s.count);
    const short: Item[] = [];
    for (const i of good().filter((x) => build.includes(x))) {
      const n = (bag.get(i.proto.item!) ?? 0) - 1;
      bag.set(i.proto.item!, n);
      if (n < 0) short.push(i);
    }
    missing = count(short.map((i) => ({ name: i.proto.item! })));
    const armed = good().filter((i) => i.name === TURRET && build.includes(i) && !short.includes(i));
    guns = armed.length;
    spares = spare(me);
    inBag = magazines(spares);
    slotted = inSlots(me) > 0;
    noneWhy = noLoad(me);
    toLoad = canLoad = loadable(spares);
    if (blocked.length && blocked.length === failed.length && !already.length && todo.length === build.length) shift = await freeShift(h, items, blocked, view);
    if (o.dryRun || ((failed.length || short.length) && !o.partial)) {
      const why = [failed.length ? `${failed.length} of ${o.entities.length} entries cannot be built` : '', short.length ? `the bag is short of ${Object.entries(missing).map(([k, n]) => `${n} ${k}`).join(', ')}` : ''].filter(Boolean).join('; ');
      return why ? `not started: ${why}` : null;
    }
    for (const i of short) problem(i, `no ${i.proto.item} left in the bag`);
    for (const i of armed.slice(toLoad)) {
      if (canLoad) unarmed.add(i.index);
      problem(i, `not placed, nothing to load it with: ${noneWhy}`);
    }
    toLoad = Math.min(toLoad, guns);

    // ----- 2. clear, then build from as few spots as possible -----
    let work = good().filter((i) => todo.includes(i));
    if (!work.length) return null;
    started = true;
    clear = {};
    mine = items.flatMap((i) => tilesUnder(i.box));
    stood = await beltsStood(h, mine);
    const stop = () => (signal?.aborted || endWanted() ? 'interrupted' : now() > deadline ? 'time' : null);
    const gone = (r: { reason: string }) => r.reason.startsWith(DEAD_PREFIX) || r.reason === 'no character';
    for (let left = [...trees.values()]; left.length;) {
      const s = stop();
      if (s) return s;
      const from = (await h.self()).position;
      left.sort((a, b) => dist(a.position, from) - dist(b.position, from));
      const t = left.shift()!;
      const r = await h.mine({ name: t.name, position: t.position });
      addLosses(losses, r);
      if (r.ok) clear[t.name] = (clear[t.name] ?? 0) + 1;
      else if (gone(r)) return r.reason; // another failure shows when the entry above it is built: it names the tree
    }
    const around = { x: (site.left_top.x + site.right_bottom.x) / 2, y: (site.left_top.y + site.right_bottom.y) / 2 };
    const radius = Math.max(site.right_bottom.x - site.left_top.x, site.right_bottom.y - site.left_top.y) / 2 + 11;
    const obs = await obstacles(h.bridge, h.name, around, radius);
    // Belts can be walked on but not stood on: a running one carries the body off while it aims.
    const belts = await nearby(h.bridge, h.name, radius, { center: around, types: ['transport-belt', 'underground-belt', 'splitter'], limit: 2000, resources: false }).catch(() => []);
    const no = [...[...items, ...belts].map((i) => [i.box.left_top.x, i.box.left_top.y, i.box.right_bottom.x, i.box.right_bottom.y]), ...obs.boxes, ...obs.water.map(([x, y]) => [x, y, x + 1, y + 1])];
    const badSpots = new Set<string>();
    const MARGIN = 0.35; // half the character's body and a little
    const standable = (p: Pos) => !badSpots.has(at(p)) && !no.some((b) => hits(b, p, MARGIN));
    let row = 0; // failures one after another
    const lost = new Map<number, number>(); // times no place was found from which an entry could be clicked
    let progressAt = now(), mark = (await h.self()).position;
    lastWhy = '';
    const late = new Set<number>(); // entries whose walk timed out: tried again after the others
    const idle = () => now() - progressAt;
    const halted = () => `no part placed and no step made for ${IDLE_MS / 1000} s, the last: ${lastWhy}`;
    while (work.length) {
      const s0 = stop();
      if (s0) return s0;
      const [v, body] = await Promise.all([h.view(), h.self()]);
      if (!body.reach) return 'no character';
      const box = clickBox(h.window, h.ptsPerTile(v), await h.guiRects(body.scale)), reach = Math.min(body.reach.build, body.reach.reach) - DRIFT;
      let here = body.position;
      if (dist(here, mark) >= 1) { mark = here; progressAt = now(); }
      // What can be built from where the body is, it being in the way of none of it: then no step is taken.
      const inHand = () => work.filter((i) => clickable({ x: i.position.x - here.x, y: i.position.y - here.y }, box, reach) && !onSpot(i.box, here));
      let group = inHand();
      if (!group.length) {
        const fresh = work.filter((i) => !late.has(i.index)), turn = fresh.length ? fresh : work;
        const next = turn.reduce((a, b) => (dist(b.position, here) < dist(a.position, here) ? b : a));
        if (idle() >= IDLE_MS) { problem(next, lastWhy || 'not reached'); return halted(); }
        const spot = badSpots.size < 6 ? bestStand(here, turn.map((i) => i.position), box, reach, standable) : null;
        // Any place from which the entry is in reach will do: never the entry's own tile.
        const goal = spot ?? next.position, far = dist(goal, here);
        let why = 'no place found from which it can be clicked';
        if (far > 0.3) {
          const w = await h.walkTo(goal, spot ? 0.3 : reach - 2, far > 30 ? 20000 : Math.min(8000, Math.max(2000, IDLE_MS - idle())));
          here = await still(h);
          if (dist(here, mark) >= 1) { mark = here; progressAt = now(); } // a long walk that got there is no idling
          if (!w.ok) {
            if (gone(w)) return w.reason;
            why = w.reason;
            if (w.reason.startsWith('timeout')) {
              why = `could not walk there: the walk did not arrive, stopped ${Math.round(dist(here, goal))} tiles short at ${at(here)}`;
              late.add(next.index);
            }
          }
        }
        group = inHand();
        if (!group.length) {
          if (signal?.aborted) continue;
          if (spot) badSpots.add(at(spot));
          lastWhy = why; lastFor = next;
          lost.set(next.index, (lost.get(next.index) ?? 0) + 1);
          if (lost.get(next.index)! >= TRIES) {
            problem(next, why);
            work = work.filter((i) => i !== next);
            if (++row >= MAX_FAILS_IN_A_ROW && work.length) return `${row} entries in a row failed, the last: ${why}`;
          }
          continue;
        }
      }
      const why = new Map<number, string>();
      const tried: Item[] = [];
      let halt: string | null = null;
      let broke: unknown, bare = false; // a sense that threw; a machine whose recipe was not reached
      const turned = group.filter((i) => sites.get(i.index)!.there);
      try {
        for (const i of [...turned, ...workOrder(group.filter((x) => !turned.includes(x)))]) {
          halt = stop();
          if (halt) break;
          const gun = i.name === TURRET && !sites.get(i.index)!.there;
          if (gun && unloaded) { problem(i, 'not placed: a turret before it could not be loaded'); work = work.filter((x) => x !== i); continue; }
          tried.push(i);
          if (gun) doubt.set(i.index, i.position);
          let r = await one(h, i, sites.get(i.index)!.there);
          for (let n = 1; n < (o.tries ?? 1) && !r.ok && !signal?.aborted && !gone(r) && r.reason !== `occupied by an existing ${i.name}` && idle() < IDLE_MS; n++) {
            // The map came up over the work: closed before the same entry again.
            if (r.reason === 'not in game view' && !(await h.closeMap()).ok) break;
            r = await one(h, i, sites.get(i.index)!.there);
          }
          // The map came up over the work (a glance at it, an alert): closed, and the same entry again.
          if (!r.ok && r.reason === 'not in game view' && (await h.closeMap()).ok) r = await one(h, i, sites.get(i.index)!.there);
          if (r.ok) {
            row = 0; progressAt = now();
            // Loaded before the next piece: an empty turret does not shoot.
            if (gun) { await load(i); progressAt = now(); }
            continue;
          }
          if (signal?.aborted) { halt = 'interrupted'; break; } // it failed because of the stop: the entry is left, not failed
          if (r.reason === `occupied by an existing ${i.name}`) { row = 0; continue; } // a teammate built it meanwhile: the look below judges what stands
          why.set(i.index, r.reason);
          if (gone(r)) { halt = r.reason; break; }
          lastWhy = r.reason; lastFor = i;
          if (++row >= MAX_FAILS_IN_A_ROW) { halt = `${row} entries in a row failed, the last: ${r.reason}`; break; }
          if (idle() >= IDLE_MS) { halt = halted(); break; }
        }
        const c = await h.clearCursor(); // the windows of the recipes need an empty hand
        // Asked to end at a safe point (endWanted): the entry placed still gets its recipe.
        const finishing = endWanted() && !signal?.aborted && (halt ?? 'interrupted') === 'interrupted';
        for (const i of tried) if (i.recipe && !why.has(i.index)) {
          if (!c.ok || (!finishing && (halt ??= stop()))) { bare = true; break; }
          const r = await h.looks.setRecipe({ name: i.name, position: i.position }, i.recipe);
          if (!r.ok) { why.set(i.index, `stands, but its recipe was not set: ${r.reason}`); continue; }
          const t = i.late ? await h.rotateEntity({ name: i.name, position: i.position }, i.direction!) : r;
          if (!t.ok) why.set(i.index, `stands, but was not turned ${i.direction}: ${t.reason}`);
        }
      } catch (e) { broke = e ?? new Error('unknown error'); }
      // What counts is what stands there now.
      const after = await readSite(h, tried);
      tried.forEach((i, k) => {
        const s = after[k], wrong = s.there ? mismatch(i, s.there) : null;
        if (s.there && !wrong) (sites.get(i.index)!.there ? rotated : placed).push(standing(i, s.there));
        else if (s.there || why.has(i.index) || !signal?.aborted) problem(i, s.there ? why.get(i.index) ?? `stands, but ${wrong === 'turn' || wrong === 'end' ? `${isInserter(i.name) ? 'carries' : 'faces'} ${isInserter(i.name) ? opposite(dirOf(s.there.direction)!) : dirOf(s.there.direction)}${s.there.end ? ` as the ${s.there.end}` : ''}` : 'its recipe is not set'}`
          : s.person ? `${s.person === 'you' ? 'your own character' : s.person} stands on the spot` : why.get(i.index) ?? 'it is not there after building');
      });
      // A turret that stands although its placing did not report success is loaded too.
      for (const [k, i] of tried.entries()) if (doubt.has(i.index) && after[k].there && !unloaded) await load(i);
      work = work.filter((i) => !tried.includes(i));
      if (broke) throw broke;
      if (halt && (work.length || bare)) return halt;
    }
    return null;
  };

  let end: string | null, cut: StopReason | undefined; // cut: an input was refused because the call is stopped
  try { end = await run(); } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (e instanceof Cancelled) cut = e.why;
    end = e instanceof Cancelled ? 'interrupted' : /no character|character is nil|nil value/i.test(m) ? 'no character' : `error: ${m}`;
  }
  // A stop wins over whatever ran into it, unless the job got done all the same.
  if (signal?.aborted && (end !== null || (!o.dryRun && summary().left > 0))) end = 'interrupted';
  try { await h.releaseAll(); } catch (e) { end = `could not release the keys: ${(e as Error).message}`; }
  await h.clearCursor().catch(() => {});
  mend = await mendBelts(h, stood, mine, mine, end === 'interrupted' || signal?.aborted === true);
  if (mend.belts_broken) return fail([brokenSaid(mend.belts_broken), end === 'interrupted' || end === 'time' ? '' : end].filter(Boolean).join('. '));
  if (end === 'interrupted' || end === 'time') {
    const s = summary(), why = end === 'time' ? undefined : stopReason(signal) ?? cut ?? 'takeover';
    const lead = why === undefined ? 'time ran out:' : why === 'chat' ? 'stopped for a chat line: answer it, then' : `stopped (${STOP_WORDS[why]}):`;
    const next = `${lead} call build_plan again with the same list for the ${s.left + s.failed.length} not built`;
    const cause = lastFor ? `${lastFor.name} at ${at(lastFor.position)}: ${lastWhy}` : lastWhy;
    return why || s.placed.length ? { ok: true, ...(why ? { interrupted: why } : {}), next, ...s } : fail(`timeout: nothing was built${cause ? ` (${cause})` : ''}`);
  }
  if (end !== null) return fail(end);
  return started && failed.length ? fail(`${failed.length} of ${o.entities.length} entries were not built`) : failed.length ? fail(`${failed.length} of ${o.entities.length} entries cannot be built`) : { ok: true, ...summary() };
}

const count = (list: { name: string }[]): Record<string, number> => { const o: Record<string, number> = {}; for (const i of list) o[i.name] = (o[i.name] ?? 0) + 1; return o; };

/**
 * Waits until the body stands (at most a second) and returns where. walkTo returns when the keys are released, but the body walks on for
 * 6 to 10 ticks (measured 2.1.25, loaded machine: 0.3 to 1.1 tiles), and a click aimed meanwhile lands beside its spot.
 */
async function still(h: PlanHands): Promise<Pos> {
  let a = await h.self();
  for (let k = 0; k < 20; k++) {
    await new Promise((r) => setTimeout(r, 50));
    const b = await h.self();
    if (b.tick - a.tick < 2) continue; // too soon to tell
    if (dist(a.position, b.position) < 0.01) return b.position;
    a = b;
  }
  return a.position;
}

/** Builds or turns one entry. The hand keeps the stack for the next one. */
async function one(h: PlanHands, i: Item, there: There | undefined): Promise<{ ok: true } | { ok: false; reason: string }> {
  const e = { name: i.name, position: i.position };
  if (there) return mismatch(i, there) === 'turn' ? h.rotateEntity(e, i.direction!) : { ok: true }; // only its recipe is missing
  if (i.underground) {
    // Measured (2.1.25): a freshly picked underground belt is always built as an input, a kept hand flips between the ends. An output is
    // an input facing the other way, turned once with R (which also swaps the end).
    const c = await h.clearCursor();
    if (!c.ok) return c;
    const r = await h.place(i.proto.item!, i.position, { direction: i.underground === 'input' ? i.direction! : opposite(i.direction!), keepCursor: false });
    return r.ok && i.underground === 'output' ? h.rotateEntity(e, i.direction!) : r;
  }
  const r = await h.place(i.proto.item!, i.position, { keepCursor: true, ...(i.turns && !i.late ? { direction: i.direction ?? 'north' } : {}) });
  if (r.ok || !/not turned because the hand is kept/.test(r.reason)) return r;
  const c = await h.clearCursor(); // R would turn the item in the hand
  return c.ok ? h.rotateEntity(e, i.direction ?? 'north') : c;
}

/** The nearest whole-tile move (up to MAX_SHIFT each way) that makes every entry fit, looking only at what is in view. The blocked entries decide first. */
async function freeShift(h: PlanHands, items: Item[], blocked: Item[], view: Box): Promise<Pos | undefined> {
  const all = union(items.map((i) => i.box));
  const shifts: Pos[] = [];
  for (let x = -MAX_SHIFT; x <= MAX_SHIFT; x++) for (let y = -MAX_SHIFT; y <= MAX_SHIFT; y++) if ((x || y) && inside(moved(all, { x, y }), view)) shifts.push({ x, y });
  shifts.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
  const ask = (list: Item[], s: Pos) => list.map((i) => ({ name: i.name, position: { x: i.position.x + s.x, y: i.position.y + s.y }, direction: i.direction ?? 'north' as Dir }));
  const probe = blocked.slice(0, 6);
  const r = await canPlace(h.bridge, h.name, shifts.flatMap((s) => ask(probe, s)));
  const fits = shifts.filter((_, k) => probe.every((_p, j) => r[k * probe.length + j].ok)).slice(0, 12);
  for (const s of fits) if ((await canPlace(h.bridge, h.name, ask(items, s))).every((x) => x.ok)) return s;
  return undefined;
}
