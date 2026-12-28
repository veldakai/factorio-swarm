// Routine base_layout (plain code, no model): builds a ready base from rig/data/bases group by group. It lists the stages and groups with
// their parts, proposes places for a group from the charted map by its anchor's rule, checks a group at a place, and builds it: rocks and
// trees in the way are mined, then build_plan's machinery places the rows with recipes, directions and filters. What stands is kept, so the
// same call again goes on. Pre: a character on the planet of the base (only the list works elsewhere). Post (ok, finished): every row stands, read back. Expected
// situations come back as a result, never a throw; keys, buttons and the hand are released on every exit.
import type { Player } from '../player.ts';
import type { Looks } from '../looks.ts';
import { CHARTED, FILTER_ICONS, powerLines, query, type Box, type Pos, type PowerLines } from '../senses.ts';
import { Cancelled, endWanted, runningSignal, STOP_WORDS, stopReason, type StopReason } from '../cancel.ts';
import { boxAt, canPlace, overlaps, protos, snap, type Proto } from '../build.ts';
import { LIVING } from '../demolishers.ts';
import { setItemFilter, type FilterHands } from '../item-filter.ts';
import { boxAround, buildParts, cellAt, lookGround, mark, MARGINS, NATURAL, ORE, showBox, TAKEN, type Built, type RouteHands } from './belt-route.ts';
import { piecesIn } from './pipe-route.ts';
import { reservedGround } from './reserved.ts';
import { mismatch, readSite, settleFront, type Item, type PlanEntry, type Site } from './build-plan.ts';
import { anchorAt, apartFrom, beltState, BIG_POLE, entryOf, findPlaces, inWorld, keyOf, KIND, lineNext, pipeState, polesBetween, realPlace, runsOf, SAME_PLACE, samePlace, standsOff, L_LAVA, L_BLOCKED, L_GUARDED, L_OUTSIDE, L_UNKNOWN, landAt, linesOf, markClaims, ownRows, pickGroup, place, rivalOf, tilesIn, words, type Base, type Found, type Group, type Land, type Line, type LineRun, type LineState, type PoleAt, type Rock, type Row, type Stage, type Thing } from './base-plan.ts';

export const BASE_LAYOUT = { name: 'base_layout', version: 5 } as const;
/** One call's time for building; a call before that ends at a safe point and the next one goes on. */
export const BASE_SECONDS = 200;
/** Half side of the land the search looks at, round the point given. */
export const FIND_RADIUS = 110;
/** Rows one build_plan call takes: enough for one spot or two, so that a stop loses little. */
const PART = 30;
const LISTED = 12;
/** Input that shows later than this makes the hands give up on parts they did place (Player.place waits 1 s). Normal is 50 to 260 ms; for up to
 *  a minute after a planet's land was made it is 1.2 to 1.5 s (measured, 2.1.28): the state of an agent that has just landed. */
export const LATE_MS = 500;
const LATE_WAIT_MS = 75_000;

export type BaseHands = RouteHands & Pick<Player, 'openMap' | 'closeMap'> & { looks: Partial<Pick<Looks, 'at'>> };
/** A part of a group in the world. */
export type Part = Pick<Item, 'name' | 'position' | 'box'>;
export type BaseOptions = {
  base: Base; stage?: string; group?: string;
  /** Any point on the anchor's tile. Absent: the place this group's anchor had before. For find: where to search. */ at?: Pos;
  find?: boolean; dryRun?: boolean; maxSeconds?: number; signal?: AbortSignal; now?: () => number;
  /** Asked with the parts still open before anything is built, and in a dry run: whose claim one of them would lie in, and why that refuses it. */
  claimed?: (parts: Part[]) => Promise<{ owner?: string; reason: string } | undefined>;
  /** The areas closed to this agent by claims of others: a search leaves them out. */ closed?: () => Promise<Box[]>;
  /** For tests. */ setFilter?: typeof setItemFilter;
};
export type BaseResult = {
  ok: boolean; reason?: string; line?: string; next?: string; /** Whose claim is in the way. */ owner?: string;
  stages?: object[]; /** What the ship brings, a line a rocket. */ cargo?: string[]; places?: Found[]; anchor?: string; at?: Pos;
  finished?: boolean; stands?: string; placed?: Record<string, number>; cleared?: Record<string, number>; to_clear?: Record<string, number>;
  /** Parts still open that the bag lacks. */ missing?: Record<string, number>;
  /** Whether the poles of the group hang on the network of the base; else the two nearest poles and the big poles between them, as build_plan takes them. */
  power?: string | { joined: false; from: string; to: string; poles?: PlanEntry[] };
  /** Of a stage: each group with what stands, its power and the machines that stand still. */ check?: GroupCheck[];
  /** What cannot go where it is meant to, and what failed. */ problems?: string[]; notes?: string[];
  lines?: Line[]; interrupted?: StopReason; seconds: number;
};

export type GroupCheck = { group: string; at?: string; stands: string; power?: string; /** It stands beside the place of its anchor. */ off?: string; /** Machines that do not work: status and what they lack. */ still?: string[]; /** Machines out of sight, of which nothing is known. */ not_in_sight?: string };

// What the map shows of a piece of land, one base-32 digit a tile (the bits L_ of base-plan.ts), "?" where it is not charted: lava, other
// liquid and tiles a cliff blocks, things, rocks and trees, the areas of living demolishers (the map draws them); ore by kind; wells with
// their yield (the hover text); of the own things those named in A.own, or all of them, with the network of those that feed one.
export const LAND = `local P = game.get_player(A.player)
${CHARTED}${LIVING}local s = P.surface
local X, Y, W, H = A.x, A.y, A.w, A.h
local c, o, ores, idOf, wells, rocks, cliffs, own, want = {}, {}, {}, {}, {}, {}, {}, {}, {}
local ways = {['transport-belt'] = true, ['underground-belt'] = true, splitter = true, inserter = true, ['pipe-to-ground'] = true}
-- The types that feed a network: their line is given with them.
local feeds = {['solar-panel'] = true, accumulator = true, ['lightning-attractor'] = true, ['fusion-generator'] = true, ['burner-generator'] = true}
if A.own ~= 'all' then for _, n in ipairs(A.own or {}) do want[n] = true end end
for i = 1, W * H do c[i] = 0 o[i] = '.' end
local function at(x, y) if x >= X and y >= Y and x < X + W and y < Y + H then return (y - Y) * W + (x - X) + 1 end end
local function set(x, y, b) local i = at(x, y) if i then c[i] = bit32.bor(c[i], b) end end
local area = {{X, Y}, {X + W, Y + H}}
for _, t in ipairs(s.find_tiles_filtered{area = area, collision_mask = 'player'}) do set(math.floor(t.position.x), math.floor(t.position.y), 2) end
-- Liquid a character wades through (the oil sea of Fulgora): every building collides with its layer, the ghost of one is red there.
for _, t in ipairs(s.find_tiles_filtered{area = area, collision_mask = 'water_tile'}) do set(math.floor(t.position.x), math.floor(t.position.y), 2) end
for _, t in ipairs(s.find_tiles_filtered{area = area, collision_mask = 'lava_tile'}) do set(math.floor(t.position.x), math.floor(t.position.y), 1) end
local skip = {['item-entity'] = true, corpse = true, ['character-corpse'] = true, ['entity-ghost'] = true, ['tile-ghost'] = true, fish = true, character = true}
for _, e in ipairs(s.find_entities_filtered{area = area}) do
  local m = e.prototype.collision_mask
  if not skip[e.type] and shown(e) then
    local b, p = e.bounding_box, e.position
    if e.force == P.force and (A.own == 'all' or want[e.name]) then own[#own + 1] = {name = e.name, x = p.x, y = p.y, dir = ways[e.type] and e.direction or nil, network = feeds[e.type] and e.electric_network_id or nil} end
    if e.type == 'resource' then
      if e.prototype.infinite_resource then
        wells[#wells + 1] = {name = e.name, x = p.x, y = p.y, yield = math.floor(e.amount / e.prototype.normal_resource_amount * 100 + 0.5)}
      else
        if not idOf[e.name] and #ores < 26 then ores[#ores + 1] = e.name idOf[e.name] = string.format('%c', 96 + #ores) end
        local i = at(math.floor(p.x), math.floor(p.y))
        if i and idOf[e.name] then o[i] = idOf[e.name] end
      end
    elseif m and next(m.layers) then
      local x0, y0, x1, y1 = math.floor(b.left_top.x + 0.1), math.floor(b.left_top.y + 0.1), math.ceil(b.right_bottom.x - 0.1) - 1, math.ceil(b.right_bottom.y - 0.1) - 1
      if e.type == 'cliff' then -- its box may be turned: the box round that
        local a, hw, hh = (b.orientation or 0) * 2 * math.pi, (b.right_bottom.x - b.left_top.x) / 2, (b.right_bottom.y - b.left_top.y) / 2
        local mx, my, ex, ey = b.left_top.x + hw, b.left_top.y + hh, math.abs(hw * math.cos(a)) + math.abs(hh * math.sin(a)), math.abs(hw * math.sin(a)) + math.abs(hh * math.cos(a))
        cliffs[#cliffs + 1] = {math.floor(mx - ex) - 1, math.floor(my - ey) - 1, math.floor(mx + ex) + 1, math.floor(my + ey) + 1, function(x, y) -- whether it takes some of a tile
          for i = 0.1, 0.9, 0.2 do for j = 0.1, 0.9, 0.2 do
            local dx, dy = x + i - mx, y + j - my
            if math.abs(dx * math.cos(a) + dy * math.sin(a)) <= hw and math.abs(dy * math.cos(a) - dx * math.sin(a)) <= hh then return true end
          end end
        end}
      else
        local natural = e.minable and (e.type == 'tree' or e.type == 'simple-entity') and e.force.name == 'neutral'
        if natural then rocks[#rocks + 1] = {name = e.name, x = p.x, y = p.y, box = {left_top = {x = b.left_top.x, y = b.left_top.y}, right_bottom = {x = b.right_bottom.x, y = b.right_bottom.y}}} end
        for x = x0, x1 do for y = y0, y1 do set(x, y, natural and 8 or 4) end end
      end
    end
  end
end
for _, k in ipairs(cliffs) do
  for x = k[1], k[3] do for y = k[2], k[4] do
    local i = at(x, y)
    -- Under a rock the game's own answer is no whatever the cliff does.
    if i and bit32.band(c[i], 6) == 0 and charted(x, y) then
      if bit32.band(c[i], 8) ~= 0 then if k[5](x, y) then set(x, y, 2) end
      elseif not s.can_place_entity{name = 'transport-belt', position = {x + 0.5, y + 0.5}, force = P.force, build_check_type = defines.build_check_type.manual} then set(x, y, 2) end
    end
  end end
end
for cx = math.floor(X / 32), math.floor((X + W - 1) / 32) do for cy = math.floor(Y / 32), math.floor((Y + H - 1) / 32) do
  if P.force.is_chunk_charted(s, {cx, cy}) then
    local t = s.get_territory_for_chunk{cx, cy}
    if t and living(t) then
      for x = cx * 32, cx * 32 + 31 do for y = cy * 32, cy * 32 + 31 do set(x, y, 16) end end
    end
  end
end end
local rows, ore = {}, {}
for y = 0, H - 1 do
  local r = {}
  for x = 0, W - 1 do local v = c[y * W + x + 1] r[x + 1] = charted(X + x, Y + y) and string.format('%c', (v < 10 and 48 or 87) + v) or '?' end
  rows[y + 1] = table.concat(r)
  ore[y + 1] = table.concat(o, '', y * W + 1, y * W + W)
end
return helpers.table_to_json{rows = rows, ore = ore, ores = ores, wells = wells, rocks = rocks, own = own}`;

// Which of these things this force can make by now: what the crafting menu shows.
export const MAKES = `local P = game.get_player(A.player)
local o = {}
for _, n in ipairs(A.names) do local r = P.force.recipes[n] if r and r.enabled then o[#o + 1] = n end end
return helpers.table_to_json(o)`;
export const readMakes = async (h: Pick<Player, 'bridge' | 'name'>, names: string[]): Promise<string[]> => listOf<string>(await query(h.bridge, MAKES, { player: h.name, names }));

// What the hover shows of each of these machines: its status, and which ingredients of its recipe it has too few of. Under the fog of the map
// nothing shows them: hidden.
export const RUNS = `local P = game.get_player(A.player)
${CHARTED}local out, names = {}, {}
for k, v in pairs(defines.entity_status) do names[v] = k end
for i, c in ipairs(A.list) do
  local e = P.surface.find_entities_filtered{name = c.name, position = {c.x, c.y}, radius = 0.3, force = P.force}[1]
  local o = {}
  local machine = e and shown(e) and (e.type == 'assembling-machine' or e.type == 'mining-drill' or e.type == 'generator')
  if machine and not P.force.is_chunk_visible(P.surface, chunk(e.position.x, e.position.y)) then o.hidden = true
  elseif machine then
    o.status = e.status and names[e.status] or nil
    local r = e.type == 'assembling-machine' and e.get_recipe()
    local lacks = {}
    for _, x in ipairs(r and r.ingredients or {}) do
      if (x.type == 'fluid' and e.get_fluid_count(x.name) or e.get_item_count(x.name)) < x.amount then lacks[#lacks + 1] = x.name end
    end
    if #lacks > 0 then o.lacks = lacks end
  end
  out[i] = o
end
return helpers.table_to_json(out)`;
export type Run = { status?: string; lacks?: string[]; /** Not in sight now: nothing is said of it. */ hidden?: true };
/** Ask only for machines on land that was just shown. */
export const readRuns = async (h: Pick<Player, 'bridge' | 'name'>, list: { name: string; position: Pos }[]): Promise<Run[]> =>
  (list.length ? listOf<Run>(await query(h.bridge, RUNS, { player: h.name, list: list.map((i) => ({ name: i.name, x: i.position.x, y: i.position.y })) })) : []);

const listOf = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []); // an empty Lua table arrives as {}
/** The land in a box of tiles. Ask only for what was just shown. own: the names of own things to list, or all. */
export async function readLand(h: Pick<Player, 'bridge' | 'name'>, box: Box, own: string[] | 'all' = []): Promise<Land> {
  const x = Math.floor(box.left_top.x), y = Math.floor(box.left_top.y), w = Math.ceil(box.right_bottom.x) - x, hh = Math.ceil(box.right_bottom.y) - y;
  const r = await query(h.bridge, LAND, { player: h.name, x, y, w, h: hh, own });
  const l: Land = { x, y, w, h: hh, cells: new Uint8Array(w * hh), ore: new Uint8Array(w * hh), ores: listOf(r.ores), wells: listOf(r.wells), rocks: listOf(r.rocks), own: listOf(r.own) };
  for (let j = 0; j < hh; j++) for (let i = 0; i < w; i++) {
    const c = r.rows[j][i], o = r.ore[j].charCodeAt(i) - 96;
    l.cells[j * w + i] = c === '?' ? 32 : parseInt(c, 32);
    l.ore[j * w + i] = c === '?' || o < 1 ? 0 : o;
  }
  return l;
}

const sum = (list: string[]): Record<string, number> => list.reduce<Record<string, number>>((o, n) => { o[n] = (o[n] ?? 0) + 1; return o; }, {});
const said = (o: Record<string, number>): string => Object.entries(o).map(([k, n]) => `${n} ${k}`).join(', ');
const cut = (l: string[]): string[] => (l.length > LISTED ? [...l.slice(0, LISTED), `and ${l.length - LISTED} more`] : l);
const lack = (parts: Record<string, number>, bag: Map<string, number>): Record<string, number> => Object.fromEntries(Object.entries(parts).map(([k, n]) => [k, n - (bag.get(k) ?? 0)] as const).filter(([, n]) => n > 0));
const partsOf = (list: { name: string }[], known: Record<string, Proto>) => sum(list.map((r) => known[r.name]?.item ?? r.name));
async function bagOf(h: BaseHands): Promise<Map<string, number>> {
  const bag = new Map<string, number>();
  for (const s of (await h.self()).inventory) bag.set(s.name, (bag.get(s.name) ?? 0) + s.count);
  return bag;
}

/** Where the anchors of this base are, as far as this agent placed groups there. */
function anchorsOf(h: BaseHands, base: Base): Record<string, Pos> {
  const out: Record<string, Pos> = {};
  for (const a of Object.keys(base.anchors)) { const p = h.looks.memory?.recall<Pos>(KIND, keyOf(base, a), { tick: 0, wall: 0 })?.value; if (p) out[a] = p; }
  return out;
}

/** Of a group and its rival the one to build, and why. */
type Choice = { take: Group; leave: Group; why: string; /** The other one could not be built either way. */ only: boolean };
async function chooseOf(h: BaseHands, base: Base, group: Group, bag: Map<string, number>): Promise<Choice | undefined> {
  const rival = rivalOf(base, group);
  if (!rival) return undefined;
  const [second, first] = group.instead_of ? [group, rival] : [rival, group]; // second replaces first
  const names = (g: Group, o: Group) => [...new Set(ownRows(g, o).map((r) => r.name))].filter((n) => !o.rows.some((r) => r.name === n));
  const a = names(first, second), b = names(second, first), makes = await readMakes(h, [...a, ...b]);
  const has = (l: string[]) => l.every((n) => (bag.get(n) ?? 0) > 0), can = (l: string[]) => l.every((n) => makes.includes(n));
  const stood = [first, second].find((g) => h.looks.memory?.recall(KIND, builtKey(base, g), { tick: 0, wall: 0 }));
  if (stood) return { take: stood, leave: stood === first ? second : first, why: 'it stands already', only: false };
  const enough = !second.from_bag || b.every((n) => (bag.get(n) ?? 0) >= second.rows.filter((r) => r.name === n).length);
  if (has(b) && enough) return { take: second, leave: first, why: `the bag has ${b.join(', ')}`, only: !can(a) && !has(a) };
  if (second.from_bag) return { take: first, leave: second, why: `the bag has not all ${b.join(', ')}`, only: !can(b) };
  if (!can(b)) return { take: first, leave: second, why: `${b.join(', ')} is not researched`, only: true };
  return has(a) ? { take: first, leave: second, why: `the bag has ${a.join(', ')} and no ${b.join(', ')}`, only: false } : { take: second, leave: first, why: `${b.join(', ')} is researched`, only: !can(a) };
}
const onWell = (a: Pos, b: Pos): boolean => Math.abs(a.x - b.x) < 2 && Math.abs(a.y - b.y) < 2;
/** The other anchor whose pumpjack stands on the geyser at a point. */
const wellTaken = (base: Base, anchor: string, at: Pos, places: Record<string, Pos>, own: Thing[] = []): string | undefined =>
  own.some((t) => t.name === 'pumpjack' && onWell(t, at)) ? Object.keys(places).find((a) => a !== anchor && !!base.anchors[a]?.find?.on && onWell(places[a]!, at)) : undefined;
const builtKey = (base: Base, g: Group): string => `${keyOf(base, g.anchor)}|${g.name}`;

/** Waits until the game answers input at once again, judged as a player does: the map key and how long the map takes to show. */
async function quick(h: BaseHands, halt: () => boolean): Promise<{ ok: true } | { ok: false; ms: number }> {
  for (const t0 = Date.now(); ;) {
    if (halt()) return { ok: false, ms: 0 };
    const t = Date.now(), open = await h.openMap(), ms = Date.now() - t;
    const shut = await h.closeMap();
    if (open.ok && shut.ok && ms <= LATE_MS) return { ok: true };
    if (Date.now() - t0 > LATE_WAIT_MS) return { ok: false, ms };
    await new Promise((r) => setTimeout(r, 1500));
  }
}

/** A part that cannot go to its place. step: what the agent does about it; none: only another place helps (lava, a cliff, a demolisher). */
type Blocked = { item: Item; why: string; step?: { pick: string } | { chart: Pos } | { do: string } };
const uniq = (l: string[]): string[] => [...new Set(l)];
/** What makes room for all of these, or undefined when only another place helps. */
function opening(blocked: Blocked[]): string | undefined {
  if (!blocked.length || blocked.some((b) => !b.step)) return undefined;
  const steps = blocked.map((b) => b.step!), picks = uniq(steps.flatMap((s) => ('pick' in s ? [s.pick] : []))), chart = steps.find((s) => 'chart' in s);
  return [...(picks.length ? [`pick up ${cut(picks).join(', ')} (mine; ask first when a teammate built it)`] : []), ...(chart ? [`walk to ${place(chart.chart)}: the land there is not charted yet`] : []), ...uniq(steps.flatMap((s) => ('do' in s ? [s.do] : [])))].join('; ');
}

/** waits: stands, or will, without its recipe, which is not unlocked yet.
 *  stands: as the row says; fix: stands, but its recipe or facing is still to be set; open: not there. clear: rocks and trees, with the rows they lie over. */
type Checked = { items: Item[]; stands: Item[]; fix: Item[]; open: Item[]; waits: Item[]; blocked: Blocked[]; clear: (Rock & { over: number[] })[]; notes: string[] };
/** Tiles from a part to an own thing that reaches a hair into its place. */
const NEAR = 8;
/** What stands of a group at a place, what is open, what is in the way. The site was shown before. */
async function check(h: BaseHands, base: Base, group: Group, at: Pos, known: Record<string, Proto>, land: Land): Promise<Checked> {
  const items = partsAt(group, at, known);
  const sites: Site[] = await readSite(h, items);
  const green = await canPlace(h.bridge, h.name, items.map((i) => ({ name: i.name, position: i.position, direction: i.direction ?? 'north' })));
  const out: Checked = { items, stands: [], fix: [], open: [], waits: [], blocked: [], clear: [], notes: [] };
  const ore = new Map<string, number>();
  items.forEach((i, k) => {
    const s = sites[k]!, tiles = tilesIn(i.box), bits = tiles.reduce((b, t) => b | landAt(land, t.x, t.y), 0);
    settleFront(i, s);
    const wrong = s.there ? mismatch(i, s.there) : null;
    const locked = !!s.recipe && !(s.recipe.known && s.recipe.enabled), waits = locked && !!group.rows[k]!.later;
    if (waits && (!s.there || wrong === 'no-recipe')) out.waits.push(i);
    if (s.there && (!wrong || (waits && wrong === 'no-recipe'))) { out.stands.push(i); return; }
    const no = (why: string, step?: Blocked['step']) => { out.blocked.push({ item: i, why, ...(step ? { step } : {}) }); }, here = `${i.name} at ${place(i.position)}`;
    if (wrong === 'end') return no('stands the other way round: pick it up first', { pick: here });
    if (wrong === 'recipe') return no(`makes ${s.there!.recipe}, not ${i.recipe}: set_recipe`, { do: `set_recipe ${i.recipe} in the ${here}` });
    if (locked && !waits) return no(`the recipe ${i.recipe} is not researched${base.unlock?.[i.recipe!] ? `; what unlocks it: ${base.unlock[i.recipe!]}` : ''}`, { do: base.unlock?.[i.recipe!] ?? `research the recipe ${i.recipe}` });
    if (s.there) { out.fix.push(i); return; }
    if (green[k]!.uncharted) return no(`${words(L_UNKNOWN)}: walk there first`, { chart: i.position });
    if (bits & L_GUARDED) return no('in the area of a living demolisher');
    const solid = s.hits.find((x) => !x.natural), natural: Rock[] = s.hits.filter((x) => x.natural).map((x) => ({ name: x.name, ...x.position }));
    // A rock that reaches a hair into the place is no hit of the site look, but the game refuses the place.
    if (!green[k]!.ok) natural.push(...land.rocks.filter((r) => r.box && overlaps(r.box, i.box, 0)));
    // Own things can be picked up; nothing else that is solid can.
    const mine = (name: string, p: Pos, r: number): Blocked['step'] => { const t = (land.own ?? []).filter((x) => x.name === name && Math.hypot(x.x - p.x, x.y - p.y) <= r).sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y))[0]; return t && { pick: `${t.name} at ${place(t)}` }; };
    if (solid) return no(`${solid.name} at ${place(solid.position)} in the way`, mine(solid.name, solid.position, 0.1));
    if (s.water) return no(`${bits & L_LAVA ? 'lava' : 'water'} in the way`);
    if (!green[k]!.ok && !natural.length && !s.person) {
      const by = green[k]!.blockedBy;
      return no(s.type === 'mining-drill' ? 'no ore under it that this drill mines' : bits & L_BLOCKED ? 'a cliff in the way' : by ? `${by} in the way` : 'the game does not allow it there', by && s.type !== 'mining-drill' && !(bits & L_BLOCKED) ? mine(by, i.position, NEAR) : undefined);
    }
    for (const n of natural) { const c = out.clear.find((r) => r.name === n.name && r.x === n.x && r.y === n.y); if (c) c.over.push(i.index); else out.clear.push({ name: n.name, x: n.x, y: n.y, over: [i.index] }); }
    if (s.type !== 'mining-drill') for (const t of tiles) { const o = landAt(land, t.x, t.y) & (L_UNKNOWN | L_OUTSIDE) ? 0 : land.ore[(t.y - land.y) * land.w + t.x - land.x]!; if (o) ore.set(land.ores[o - 1]!, (ore.get(land.ores[o - 1]!) ?? 0) + 1); }
    out.open.push(i);
  });
  if (ore.size && !group.rows.some((r) => /mining-drill$/.test(r.name))) out.notes.push(`it covers ore: ${[...ore].map(([n, k]) => `${k} tiles of ${n}`).join(', ')}`);
  return out;
}

/** A reason that means the walk did not get there (the words of walkTo and build_plan). */
const NO_WAY = /could not walk|no path|enclosed|walled in|stuck|cannot be reached|could not step out|no place found from which/;
const CLAIM = /claimed by (\S+) for|inside a claim/;
const askOwner = (owner?: string): string => `ask ${owner ?? 'the owner of that claim'} on the board (board_message) to give the area back, or take a place outside it`;

const GROUP_DONE = 'this group is done: the next one';
const isPole = (name: string): boolean => /electric-pole$|^substation$/.test(name);
const near = (a: Pos, b: Pos): boolean => Math.abs(a.x - b.x) < 0.1 && Math.abs(a.y - b.y) < 0.1;
const dist = (a: Pos, b: Pos): number => Math.hypot(a.x - b.x, a.y - b.y);
/** Tiles round the places of a base that the look for its power lines shows, and half the side of the wider second look. */
const NET_MARGIN = 24, NET_HALF = 130;
/** Tiles round the end of a line that no big pole takes. */
const END_FREE = 3;
/** Times big poles are planned anew round places the game refuses. */
const POLE_TRIES = 4;
/** Rows that make or keep power. A lightning rod is none: a consumer block has one for protection. */
const SOURCE_ROW = /^(solar-panel|accumulator|steam-engine|steam-turbine|fusion-generator|burner-generator)$/;
/** The anchor where the power of the base comes from: its groups are the network. A base of one group that makes no power has none. */
const plantOf = (base: Base): string | undefined => {
  const all = base.stages.flatMap((s) => s.groups), first = all[0]!;
  return all.length > 1 || first.rows.some((r) => SOURCE_ROW.test(r.name)) ? first.anchor : undefined;
};
/** What puts power into a network and is no engine. Without a plant of its own a base has only these to tell a powered line from a
 *  dead one (Fulgora has no engines); the land read gives the line each one is on. */
const SOURCES = ['solar-panel', 'accumulator', 'lightning-rod', 'lightning-collector', 'fusion-generator', 'burner-generator'];
/** The power lines looked at; sources only for a base without a plant of its own. */
type Net = PowerLines & { sources?: { name: string; position: Pos; network?: number }[] };
/** The power lines of a group: on the network of the base, apart from it (the poles of both lines), or not seen. */
type Link = { on: true } | { on: false; from: PoleAt[]; to: PoleAt[] } | { unseen: string; next: string };

/** Shows the land with these poles and the places of the base and reads the lines there, wider when no engine outside `own` is on it. */
async function lookNet(h: BaseHands, spots: Pos[], places: Record<string, Pos>, own: (e: { name: string; position: Pos }) => boolean, /** Of a base without a plant. */ sources: boolean): Promise<Net> {
  let net: Net = { poles: [], engines: [], boilers: [] }, shown: Box | undefined;
  for (const box of [boxAround([...spots, ...Object.values(places)], NET_MARGIN), boxAround(spots, NET_HALF)]) {
    const s = await showBox(h, box);
    if (!s.ok) throw new Error(s.reason);
    shown = s.box;
    net = await powerLines(h.bridge, h.name, s.box);
    if (net.engines.some((e) => e.network !== undefined && !own(e))) break;
  }
  if (sources) net.sources = (((await readLand(h, shown!, SOURCES)).own ?? []) as { name: string; x: number; y: number; network?: number }[]).map((t) => ({ name: t.name, position: { x: t.x, y: t.y }, network: t.network }));
  return net;
}
/** The land without what belongs to the groups of the other anchors at their places: rows that repeat fit those too. */
const withoutOthers = (h: BaseHands, base: Base, anchor: string, land: Land, known: Record<string, Proto>): Land =>
  Object.entries(anchorsOf(h, base)).filter(([a]) => a !== anchor).reduce((l, [a, p]) => apartFrom(l, groupsAt(base, a).flatMap((g) => g.rows), known, { x: Math.floor(p.x), y: Math.floor(p.y) }), land);
/** All groups at an anchor, of all stages. */
const groupsAt = (base: Base, anchor: string): Group[] => base.stages.flatMap((s) => s.groups).filter((g) => g.anchor === anchor);
/** Whether something is a row of the groups of an anchor: engines of its own do not make a group part of the base. */
const rowOf = (base: Base, anchor: string, at: Pos, known: Record<string, Proto>) => {
  const all = groupsAt(base, anchor).flatMap((g) => g.rows).filter((r) => known[r.name]).map((r) => ({ name: r.name, position: snap(known[r.name]!, r.direction ?? 'north', { x: at.x + r.x, y: at.y + r.y }) }));
  return (e: { name: string; position: Pos }): boolean => all.some((r) => r.name === e.name && near(r.position, e.position));
};
/** The network of the base is the one with the most engines outside this group's own place. */
async function linkOf(h: BaseHands, net: Net, poles: Item[], own: ReturnType<typeof rowOf>, /** Of the group. */ name: string): Promise<Link> {
  const mine = poles.map((p) => net.poles.find((q) => q.name === p.name && near(q.position, p.position)));
  if (mine.some((p) => !p)) return { unseen: 'its poles were not on the map looked at', next: `walk to ${place(poles[0]!.position)}, then the same call again: it looks at the power of ${name}` };
  let home: number | undefined, joined: (network: number) => boolean;
  if (net.sources) { // no plant: any line with a source outside the group is powered, and the nearest pole of one is joined
    const live = new Set([...net.engines, ...net.sources].filter((e) => e.network !== undefined && !own(e)).map((e) => e.network));
    joined = (n) => live.has(n);
    const gap = (p: Pos) => Math.min(...mine.map((m) => dist(m!.position, p)));
    home = net.poles.filter((p) => live.has(p.network)).sort((a, b) => gap(a.position) - gap(b.position))[0]?.network;
    if (home === undefined) return { unseen: `no powered pole within ${NET_HALF} tiles of its poles`, next: `run ${BIG_POLE} from the standing network to within ${NET_HALF} tiles of ${place(poles[0]!.position)}, or place a lightning-rod and accumulator under the poles of ${name}, then the same call again` };
  } else {
    const count = new Map<number, number>();
    for (const e of net.engines) if (e.network !== undefined && !own(e)) count.set(e.network, (count.get(e.network) ?? 0) + 1);
    home = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (home === undefined) return { unseen: 'no steam engine of the base was on the map looked at', next: `look_at a machine of ${name} near ${place(poles[0]!.position)}: when it has power that is well, else fix_power there` };
    joined = (n) => n === home;
  }
  const off = mine.find((p) => !joined(p!.network));
  if (!off) return { on: true };
  const known = await protos(h.bridge, [...new Set([BIG_POLE, ...net.poles.map((p) => p.name)])]);
  const line = (n: number): PoleAt[] => net.poles.filter((p) => p.network === n).map((p) => ({ name: p.name, ...p.position, wire: known[p.name]?.wireReach ?? 0 }));
  return { on: false, from: line(home), to: line(off.network) };
}
const pairOf = (l: { from: PoleAt[]; to: PoleAt[] }): [PoleAt, PoleAt] => {
  let best: [PoleAt, PoleAt] = [l.from[0]!, l.to[0]!];
  for (const a of l.from) for (const b of l.to) if (dist(a, b) < dist(...best)) best = [a, b];
  return best;
};
/** Big poles that join two lines: off lava, cliffs, things, demolisher areas, the ground of groups still to be built and claims of others. */
async function planPoles(h: BaseHands, l: { from: PoleAt[]; to: PoleAt[] }, closed: Box[], signal?: AbortSignal): Promise<PlanEntry[] | undefined> {
  const pair = pairOf(l), wire = (await protos(h.bridge, [BIG_POLE]))[BIG_POLE]?.wireReach ?? 0, kept = await reservedGround(h, []);
  const pause = async () => { await new Promise<void>((r) => { setImmediate(r); }); const why = stopReason(signal); if (why) throw new Cancelled(why); };
  // A big pole's own wire is the limit where the standing pole reaches farther.
  const cap = (list: PoleAt[]) => list.map((p) => ({ ...p, wire: Math.min(p.wire, wire) }));
  for (const grow of MARGINS) {
    const look = await lookGround(h, boxAround(pair, grow));
    if (!look.ok) throw new Error(look.reason);
    const g = kept ? kept.on(look.ground) : look.ground, box = { left_top: { x: g.x, y: g.y }, right_bottom: { x: g.x + g.w, y: g.y + g.h } };
    for (const { left_top: a, right_bottom: b } of closed) for (let y = Math.max(g.y, Math.floor(a.y) - 1); y < Math.min(g.y + g.h, b.y + 1); y++) for (let x = Math.max(g.x, Math.floor(a.x) - 1); x < Math.min(g.x + g.w, b.x + 1); x++) mark(g, { x, y }, TAKEN);
    for (let n = 0; n < POLE_TRIES; n++) {
      const way = await polesBetween(cap(l.from), cap(l.to), box, (t) => { const c = cellAt(g, t); return c & TAKEN ? Infinity : (c & NATURAL ? 5 : 0) + (c & ORE ? 5 : 0); }, pause);
      if (!way) break;
      const tiles = (p: Pos) => [-1, 0].flatMap((dx) => [-1, 0].map((dy) => ({ x: p.x + dx, y: p.y + dy })));
      const fits = await canPlace(h.bridge, h.name, way.map((position) => ({ name: BIG_POLE, position, direction: 'north' as const })));
      const bad = way.filter((p, i) => !fits[i]!.ok && !tiles(p).some((t) => cellAt(g, t) & NATURAL)); // trees and rocks are cleared by the hands
      if (!bad.length) return way.map((p) => ({ name: BIG_POLE, ...p }));
      for (const t of bad.flatMap(tiles)) mark(g, t, TAKEN);
    }
  }
  return undefined;
}

const BELT_NAMES = ['', 'fast-', 'express-', 'turbo-'].flatMap((k) => ['transport-belt', 'underground-belt', 'splitter'].map((n) => k + n));
/** Tiles round the ends of a line that are looked at, and more when it runs out of that. */
const LINE_MARGINS = [24, 64];
/** Looks along each line of a stage: laid or not, and whether it joins at both ends. */
async function lookLines(h: BaseHands, base: Base, stage: Stage, places: Record<string, Pos>): Promise<{ run: LineRun; state: LineState }[]> {
  const out: { run: LineRun; state: LineState }[] = [], reach = (await protos(h.bridge, ['underground-belt']))['underground-belt']?.maxUnderground ?? 5;
  for (const run of runsOf(base, stage, places).filter((r) => r.belt || r.pipe)) {
    const ends = [run.from.at, run.to.at].filter((p): p is Pos => !!p);
    let state: LineState = { ok: false, said: 'not looked at: its places are not known yet' };
    if (run.from.at) for (const grow of LINE_MARGINS) {
      const s = await showBox(h, boxAround(ends, grow));
      if (!s.ok) throw new Error(s.reason);
      const { left_top: a, right_bottom: b } = s.box;
      if (ends.some((p) => p.x < a.x || p.y < a.y || p.x >= b.x || p.y >= b.y)) { state = { ok: false, said: 'not looked at: the map did not show both ends' }; break; }
      state = run.belt ? beltState(base, run, places, (await readLand(h, s.box, BELT_NAMES)).own ?? [], reach) : pipeState(base, run, places, await piecesIn(h, s.box));
      const l = state.last;
      if (!l || !(l.x < a.x + 2 || l.y < a.y + 2 || l.x >= b.x - 2 || l.y >= b.y - 2)) break;
    }
    out.push({ run, state });
  }
  return out;
}

export async function baseLayout(h: BaseHands, o: BaseOptions): Promise<BaseResult> {
  const now = o.now ?? Date.now, t0 = now(), deadline = t0 + (o.maxSeconds ?? BASE_SECONDS) * 1000;
  const signal = o.signal ?? runningSignal(), base = o.base;
  const res: BaseResult = { ok: false, seconds: 0 };
  const done = (more: Partial<BaseResult>): void => { Object.assign(res, more); };

  /** The stages and groups with what they are for, the rule for their place, their parts and what the bag lacks of them. */
  const list = async (surface: string, stage?: Stage): Promise<void> => {
    const stages = stage ? [stage] : base.stages, bag = await bagOf(h), places = anchorsOf(h, base);
    const known = await protos(h.bridge, [...new Set(stages.flatMap((s) => s.groups).flatMap((g) => g.rows).map((r) => r.name))]);
    const rules = [...new Set(stages.flatMap((s) => s.groups).map((g) => g.anchor))].map((a) => {
      const r = base.anchors[a];
      return `${a}: ${r ? `${r.is}; ${r.choose}` : 'free ground'}${places[a] ? ` (yours: ${place(places[a])})` : ''}`;
    });
    const choice = new Map<string, string>();
    for (const g of stages.flatMap((s) => s.groups)) {
      const c = await chooseOf(h, base, g, bag);
      if (c) choice.set(g.name, c.take === g ? `build this one, not ${c.leave.name}: ${c.why}` : `leave it out, ${c.take.name} stands for it: ${c.why}`);
    }
    done({ ok: true, line: `${base.name}, for ${base.planet}: ${base.about.split('. ')[0]!.replace(/\.$/, '')}`, notes: rules,
      ...(!stage && base.cargo ? { cargo: base.cargo.trips.flatMap((t) => t.rockets.map((r, i) => `trip ${t.trip}, rocket ${i + 1} (${r.kg} kg): ${said(r.items)}${i ? '' : `. Reaches ${t.reaches}`}`)) } : {}), stages: stages.map((s) => ({
      stage: s.id, for: s.name, ...(s.makes ? { makes: s.makes } : {}), ...(s.before ? { before: s.before } : {}),
      groups: s.groups.map((g) => {
        const parts = partsOf(g.rows, known), missing = lack(parts, bag);
        return { group: g.name, anchor: g.anchor, ...(g.when ? { when: g.when } : {}), ...(choice.has(g.name) ? { choice: choice.get(g.name) } : {}), parts: said(parts), bag: !Object.keys(missing).length ? 'has all' : said(missing) === said(parts) ? 'has none' : `lacks ${said(missing)}` };
      }),
    })), next: surface !== base.planet ? `you are on ${surface}: it can be built only on ${base.planet}` : 'find true with a group and a point near which to search, then the same group at the place with dry_run true' });
  };

  const build = async (stage: Stage, group: Group, at: Pos, known: Record<string, Proto>, told: string[], /** Where the anchors are. */ places: Record<string, Pos>): Promise<void> => {
    const site = boxAround(tilesOfGroup(group, at, known), 3), shown = await showBox(h, site);
    if (!shown.ok) return done({ reason: shown.reason });
    if (shown.box.left_top.x > site.left_top.x || shown.box.left_top.y > site.left_top.y || shown.box.right_bottom.x < Math.floor(site.right_bottom.x) || shown.box.right_bottom.y < Math.floor(site.right_bottom.y)) return done({ reason: 'the map did not show the whole site: walk nearer' });
    const land = await readLand(h, shown.box, 'all');
    const well = base.anchors[group.anchor]?.find?.on, user = well && wellTaken(base, group.anchor, at, places, land.own);
    if (well && user) return refuseWell(well, user, group.anchor, at, places);
    let c = await check(h, base, group, at, known, land);
    const rival = rivalOf(base, group);
    if (rival) {
      const own = ownRows(rival, group), stands = async (g: Group, rows: Row[]) => (await readSite(h, partsAt({ ...g, rows }, at, known))).filter((s) => s.there).length;
      const theirs = await stands(rival, own), all = own.length;
      if (theirs > await stands(group, ownRows(group, rival))) return done({ reason: `${rival.name} stands there (${theirs} of ${all} parts) and ${group.name} is for the same place: only one of the two is built`, next: `go on with ${rival.name}; to change over, pick its parts up first` });
    }
    const total = group.rows.length, again = `the same call again${o.dryRun ? ' with dry_run false' : ''}`;
    // The place as it was known before this call, by an earlier group or an earlier call that was cut off.
    const m = h.looks.memory, before = [keyOf(base, group.anchor), ...(rival ? [builtKey(base, rival), builtKey(base, group)] : [])].map((key) => ({ key, was: m?.recall<Pos>(KIND, key, { tick: 0, wall: 0 }) }));
    const unremember = () => { for (const { key, was } of before) if (was) m?.remember(KIND, key, was.value, { tick: was.tick, wall: was.wall }); else m?.forget(KIND, key); };
    const remember = async () => {
      const now_ = { tick: (await h.self()).tick, wall: Date.now() };
      m?.remember(KIND, keyOf(base, group.anchor), at, now_);
      if (rival) { m?.forget(KIND, builtKey(base, rival)); m?.remember(KIND, builtKey(base, group), at, now_); }
    };
    /** walk: a part the walk did not get to. */
    const report = async (failed: string[], walk?: Pos): Promise<void> => {
      const missing = lack(partsOf(c.open, known), await bagOf(h));
      res.stands = `${c.stands.length} of ${total}`;
      res.finished = c.stands.length === total && !failed.length && !c.waits.length;
      res.line = `${group.name} at ${place(at)}: ${c.stands.length} of ${total} parts stand`;
      if (Object.keys(missing).length) res.missing = missing;
      // One line for each cause: the same cause often holds for the whole group.
      const causes = new Map<string, typeof c.blocked>();
      for (const b of c.blocked) causes.set(b.why, [...(causes.get(b.why) ?? []), b]);
      const problems = [...[...causes].map(([why, l]) => `${l[0]!.item.name} at ${place(l[0]!.item.position)}${l.length > 1 ? ` and ${l.length - 1} more parts` : ''}: ${why}`), ...failed];
      if (problems.length) res.problems = cut(problems);
      const waits = [...new Set(c.waits.map((i) => i.recipe!))].map((r) => `${base.unlock?.[r] ? `${base.unlock[r]}, which unlocks the recipe ${r}` : `the recipe ${r} has to be unlocked`}`);
      for (const i of c.waits) c.notes.push(`${i.name} at ${place(i.position)} ${c.stands.includes(i) ? 'stands' : 'is placed'} without its recipe ${i.recipe}, which is not unlocked yet`);
      if (told.length || c.notes.length) res.notes = [...told, ...c.notes];
      const lines = linesOf(base, stage, group.anchor, places);
      if (lines.length && (!c.blocked.length || c.stands.length)) res.lines = lines;
      const hand = group.first ? `${/by hand/.test(group.first) ? '' : 'by hand: '}${inWorld(group.first, at)}` : '';
      const after = [hand, lines.length ? 'then the lines' : ''].filter(Boolean).join('; ');
      const claim = failed.map((f) => CLAIM.exec(f)).find(Boolean);
      const first = [...(claim ? [askOwner(claim[1])] : []), ...(walk ? [`walk to ${place(walk)} from another side`] : []), ...(Object.keys(missing).length ? [`get ${said(missing)}`] : [])];
      // The bag holds parts that do not stand yet (a walk that failed, time): the building goes on before anything is fetched.
      const held = c.fix.length > 0 || c.open.length > Object.values(missing).reduce((n, k) => n + k, 0);
      const goesOn = held && Object.keys(missing).length > 0 && (!o.dryRun || c.stands.length > 0);
      res.next = res.finished ? after || GROUP_DONE
        : goesOn ? [...first.slice(0, -1), `${again}: it goes on with the building`, `for the rest ${first.at(-1)}`].join('; then ')
        : first.length ? `${first.join('; ')}, then ${again}${c.stands.length || claim || walk ? '' : ' (it builds at once what the bag has)'}`
        : c.waits.length && c.stands.length === total ? `${[hand, ...waits].filter(Boolean).join('; then ')}; then ${again}: it sets the recipe`
        : c.blocked.length && !c.open.length && !c.fix.length ? (opening(c.blocked) ? `${opening(c.blocked)}, then ${again}` : 'clear what problems names, or leave it out') : again;
    };

    /** Looks whether the poles of the group, which stand, hang on the network of the base; make: big poles from the bag join them. */
    const power = async (make: boolean): Promise<StopReason | undefined> => {
      const poles = c.items.filter((i) => isPole(i.name));
      if (!poles.length || group.anchor === plantOf(base) || !poles.every((p) => c.stands.includes(p))) return undefined;
      const own = rowOf(base, group.anchor, at, known), read = async () => linkOf(h, await lookNet(h, poles.map((p) => p.position), places, own, !plantOf(base)), poles, own, group.name);
      const l = await read();
      if ('unseen' in l) { Object.assign(res, { finished: false, power: `not seen: ${l.unseen}`, next: res.next === GROUP_DONE ? l.next : `${res.next}; then ${l.next}` }); return undefined; }
      if (l.on) { res.power = 'its poles are in the network of the base'; return undefined; }
      const was = !!res.finished, rest = res.next, [a, b] = pairOf(l), from = `${a.name} at ${place(a)}`, to = `${b.name} at ${place(b)}`;
      // The ends of the lines stay free: a belt or pipe has to get in and out there.
      const ends = runsOf(base, stage, places).flatMap((r) => [r.from.at, r.to.at]).filter((p): p is Pos => !!p).map((p) => boxAround([p], END_FREE - 1)); // of a closed area one tile more is kept free
      const way = await planPoles(h, l, [...await o.closed?.() ?? [], ...ends], signal), n = way?.length ?? 0, short = n - ((await bagOf(h)).get(BIG_POLE) ?? 0);
      const not = (why: string, next: string) => {
        res.finished = false;
        res.power = { joined: false, from, to, ...(way ? { poles: way } : {}) };
        res.problems = [...(res.problems ?? []), why];
        res.next = was ? next : `${rest}; ${next}`;
      };
      const why = `no power from the base: its ${to} is not in the network of the ${from}, ${Math.round(dist(a, b))} tiles away`;
      if (!way) { not(`${why}, and no places for big poles between them were found`, 'join the two with poles (build_plan), then the same call again'); return undefined; }
      if (short > 0) { res.missing = { ...res.missing, [BIG_POLE]: short }; not(why, `get ${short} ${BIG_POLE}, then ${again}: it builds the ${n} of power.poles`); return undefined; }
      if (!make) { not(why, `the same call with dry_run false: it builds the ${n} ${BIG_POLE} of power.poles`); return undefined; }
      const proto = (await protos(h.bridge, [BIG_POLE]))[BIG_POLE]!, held = await o.claimed?.(way.map((p) => ({ name: p.name, position: { x: p.x, y: p.y }, box: boxAt(proto, p, 'north') })));
      if (held) { if (held.owner) res.owner = held.owner; not(`${why}; big poles refused: ${held.reason}`, `${askOwner(held.owner)}, then ${again}`); return undefined; }
      const built = await buildParts(h, way, { deadline, now, leaveOut: true, ...(signal ? { signal } : {}) });
      res.placed = { ...res.placed };
      for (const [k, m] of Object.entries(built.placed)) res.placed[k] = (res.placed[k] ?? 0) + m;
      const then = await read();
      if ('on' in then && then.on) { res.power = `joined to the network of the base by ${n} ${BIG_POLE}`; return built.stop?.interrupted; }
      not([why, ...built.failed.map((f) => `${f.name} at ${place(f.position)}: ${f.reason}`), ...(built.stop ? [built.stop.reason] : [])].join('; '), again);
      return built.stop?.interrupted;
    };
    /** A look after the building that fails does not make the building fail: it is said, and the group is not called finished. */
    const look = async <T>(what: string, f: () => Promise<T>): Promise<T | undefined> => {
      try { return await f(); } catch (e) {
        if (e instanceof Cancelled || signal?.aborted) throw e;
        Object.assign(res, { finished: false, notes: [...(res.notes ?? []), `${what} could not be looked at: ${(e as Error).message}`], next: `${again}: it looks at ${what}` });
        return undefined;
      }
    };
    /** With the last group of an anchor: every line of the stage, laid or open. */
    const stageLines = async (): Promise<void> => {
      if (c.stands.length < total || !(stage.runs ?? []).length) return;
      const others = stage.groups.filter((g) => g.anchor === group.anchor && g !== group && !g.when && g !== rival), items = others.map((g) => partsAt(g, at, known));
      if (items.length) {
        const all = await showBox(h, boxAround(items.flat().flatMap((i) => [i.box.left_top, i.box.right_bottom]), 1));
        if (!all.ok) throw new Error(all.reason);
        for (const l of items) if ((await readSite(h, l)).some((s) => !s.there)) return;
      }
      res.lines = (await lookLines(h, base, stage, places)).map((x) => ({ ...x.run.line, state: x.state.said }));
    };

    // Asked for the whole group first: the hands would refuse part by part, with the rest already built.
    const held = c.open.length ? await o.claimed?.(c.open) : undefined;
    if (o.dryRun || held || (c.blocked.length && !c.stands.length)) {
      if (c.clear.length) res.to_clear = sum(c.clear.map((x) => x.name));
      await report(held ? [held.reason] : []);
      res.ok = !c.blocked.length && !held;
      if (held?.owner) res.owner = held.owner;
      if (c.blocked.length && !(held && c.stands.length)) {
        const opens = opening(c.blocked);
        const why = `${c.blocked.length} of ${total} parts do not fit there: ${c.blocked[0]!.item.name} at ${place(c.blocked[0]!.item.position)}, ${c.blocked[0]!.why}`;
        return done({ reason: o.dryRun ? why : `nothing was built, ${why}`, ...(c.stands.length ? {} : { next: opens ? `${opens}, then ${again}` : 'another place: find true names some' }) });
      }
      if (held) return done({ reason: o.dryRun ? held.reason : `nothing was built, ${held.reason}` });
      await look('its power', () => power(false));
      await look('the lines', stageLines);
      return;
    }

    let stopped: StopReason | undefined, late = false;
    const halt = () => { if (signal?.aborted || endWanted()) stopped = stopReason(signal) ?? 'takeover'; else late = deadline - now() < 10_000; return !!stopped || late; };
    const answer = c.open.length || c.fix.length ? await quick(h, halt) : { ok: true as const };
    if (!answer.ok && !stopped) return done({ reason: `nothing was built: the game shows input only after ${(answer.ms / 1000).toFixed(1)} s, as it does for a while after a planet's land was made, and parts would be lost track of`, next: `wait a minute, then ${again}` });
    res.placed = {}; res.cleared = {};
    const failed: string[] = [];
    let walk: Pos | undefined;
    const noWay = (reason: string, p?: Pos) => { if (NO_WAY.test(reason)) walk ??= p; };
    // Only what the bag has parts for, in the order of the file; and of the rocks only those in the way of it.
    const bag = await bagOf(h);
    const ready = [...c.fix, ...c.open.filter((i) => { const n = (bag.get(i.proto.item!) ?? 0) - 1; bag.set(i.proto.item!, n); return n >= 0; })].sort((a, b) => a.index - b.index);
    if (ready.length) {
      await remember(); // first: a process that ends while it builds goes on at this place
      for (let left = c.clear.filter((x) => ready.some((i) => x.over.includes(i.index))); left.length && !halt();) {
        const me = (await h.self()).position;
        left.sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(b.x - me.x, b.y - me.y));
        const t = left.shift()!, r = await h.mine({ name: t.name, position: { x: t.x, y: t.y } });
        if (r.ok) res.cleared![t.name] = (res.cleared![t.name] ?? 0) + 1;
        else if (!signal?.aborted && r.reason !== 'not found') { failed.push(`${t.name} at ${place(t)} was not mined: ${r.reason}`); noWay(r.reason, t); }
      }
      if (!halt()) {
        const b: Built = await buildParts(h, ready.map((i) => { const { recipe, direction, ...bare } = entryOf(group.rows[i.index]!, at); return c.waits.includes(i) ? bare : { ...bare, ...(recipe ? { recipe } : {}), ...(direction ? { direction } : {}) }; }), { deadline, now, leaveOut: true, size: PART, ...(signal ? { signal } : {}) });
        res.placed = b.placed;
        for (const [k, n] of Object.entries(b.cleared)) res.cleared![k] = (res.cleared![k] ?? 0) + n;
        failed.push(...b.failed.map((f) => `${f.name} at ${place(f.position)}: ${f.reason}`));
        for (const f of b.failed) noWay(f.reason, f.position);
        stopped = b.stop?.interrupted;
        if (b.stop?.why === 'time') late = true;
        if (b.stop?.why === 'failed') { failed.push(b.stop.reason); noWay(b.stop.reason, ready[0]!.position); }
      }
    }
    // Filters last: the hover shows whether an inserter has them already.
    for (const i of c.items) {
      const want = group.rows[i.index]!.filters;
      if (!want?.length || halt()) continue;
      const [s] = await readSite(h, [i]);
      if (!s!.there) continue;
      await h.walkTo(i.position, 6);
      const e = await h.looks.at?.({ name: i.name, position: i.position }, { refresh: true }), has = e?.ok && e.value.filter?.mode === 'whitelist' ? e.value.filter.items ?? [] : [];
      if (want.slice(0, FILTER_ICONS).every((n) => has.includes(n))) continue;
      const r = await (o.setFilter ?? setItemFilter)(h as unknown as FilterHands, { name: i.name, position: i.position }, { items: want });
      if (!r.ok) failed.push(`${i.name} at ${place(i.position)}: its filter was not set: ${r.reason}`);
    }
    c = await check(h, base, group, at, known, land);
    if (c.stands.length || c.fix.length) await remember();
    else unremember();
    await report(failed, walk);
    if (!stopped && !late) { stopped = await look('its power', () => power(true)); if (!stopped && !halt()) await look('the lines', stageLines); }
    else if (late && res.finished) Object.assign(res, { finished: false, next: `${again}: whether it has power was not looked at yet` });
    for (const k of ['placed', 'cleared'] as const) if (!Object.keys(res[k]!).length) delete res[k];
    if (stopped) return done({ ok: true, interrupted: stopped, next: `${STOP_WORDS[stopped]}: then the same call again, it goes on` });
    if (late && !res.finished) return done({ ok: true, next: `time is up: ${res.next}` });
    res.ok = !!res.finished || (!failed.length && !c.blocked.length);
    if (!res.ok) res.reason = `${res.line}; ${res.problems![0]}`;
    else if (res.missing) res.line += `, missing ${said(res.missing)}`;
  };

  /** A geyser holds one pumpjack: another place's is refused, and a free one is named. */
  const refuseWell = async (well: string, user: string, anchor: string, at: Pos, places: Record<string, Pos>): Promise<void> => {
    const reason = `the geyser at ${place(at)} is taken by ${user === 'cell-acid-1' ? 'cell 1' : user}: the pumpjack of its ${user} stands on it`;
    const s = await showBox(h, boxAround([at], FIND_RADIUS));
    if (!s.ok) return done({ reason, next: 'find true with the same group names a free one' });
    const land = await readLand(h, s.box, ['pumpjack']), from = places['cell-1'] ?? at;
    const free = land.wells.filter((w) => w.name === well && !(land.own ?? []).some((t) => onWell(t, w)) && !wellTaken(base, anchor, w, places, land.own))
      .sort((a, b) => dist(a, from) - dist(b, from))[0];
    done({ reason, next: free ? `the same call with x ${free.x}, y ${free.y}: a free geyser of ${free.yield} % yield` : 'no free geyser near it on the map: find true with x, y farther on, or lead a pipe from a pumpjack with acid to spare' });
  };

  const protosOfAll = () => protos(h.bridge, [...new Set(base.stages.flatMap((s) => s.groups).flatMap((g) => g.rows).map((r) => r.name))]);
  /** Shows the land round a place of an anchor and reads off it where its groups stand: what was typed or remembered may be a tile off. */
  const standsAt = async (anchor: string, given: Pos, had: Pos | undefined, known: Record<string, Proto>): Promise<{ at: Pos; left: Thing[]; land: Land }> => {
    const land = withoutOthers(h, base, anchor, await landRound(anchor, given, known), known);
    return { ...realPlace(land, groupsAt(base, anchor).map((g) => g.rows), known, given, had, base.anchors[anchor]?.find?.on), land };
  };
  const landRound = async (anchor: string, at: Pos, known: Record<string, Proto>): Promise<Land> => {
    const s = await showBox(h, boxAround(groupsAt(base, anchor).flatMap((g) => tilesOfGroup(g, at, known)), SAME_PLACE + 2));
    if (!s.ok) throw new Error(s.reason);
    return readLand(h, s.box, 'all');
  };
  const movedSaid = (anchor: string, had: Pos, at: Pos): string => `the ${anchor} was remembered at ${place(had)}, but its groups stand at ${place(at)}: all here is for ${place(at)}`;

  /** The whole stage as it stands: its groups, their power, its lines, and what stands still. */
  const inspect = async (stage: Stage): Promise<void> => {
    const places = anchorsOf(h, base), ends = runsOf(base, stage, places).filter((r) => r.belt || r.pipe).flatMap((r) => [r.from.anchor, r.to.anchor]), bag = await bagOf(h), leave: string[] = [], go = () => { const why = stopReason(signal); if (why) throw new Cancelled(why); };
    for (const g of stage.groups) { const c = await chooseOf(h, base, g, bag); if (c && c.take !== g) leave.push(g.name); }
    const groups = stage.groups.filter((g) => !leave.includes(g.name)), known = await protosOfAll(), moved: string[] = [], hidden: { g: Group; n: number; at: Pos }[] = [];
    const rows = new Map<Group, GroupCheck>(groups.map((g) => [g, { group: g.name, stands: places[g.anchor] ? '' : `0 of ${g.rows.length}: ${g.anchor} has no place yet` }])), full = new Set<Group>(), poles = new Map<Group, Item[]>(), next: string[] = [];
    const call = (g: Group) => `base_layout with stage ${stage.id}, group ${g.name}, x 0, y 0, dry_run false`;
    for (const anchor of new Set([...groups.map((g) => g.anchor), ...ends.filter((a) => a !== undefined && places[a])] as string[])) {
      const had = places[anchor], here = groups.filter((g) => g.anchor === anchor);
      if (!had) { next.push(...here.filter((g) => !g.when).map((g) => `base_layout with group ${g.name} and find true`)); continue; }
      go();
      const seen = await standsAt(anchor, had, had, known), at = seen.at, land = near(at, had) ? seen.land : withoutOthers(h, base, anchor, await landRound(anchor, at, known), known);
      if (!near(at, had)) { places[anchor] = at; moved.push(movedSaid(anchor, had, at)); }
      for (const g of here) {
        const c = await check(h, base, g, at, known, land), r = rows.get(g)!, off = c.stands.length < g.rows.length ? standsOff(land, g.rows, groupsAt(base, anchor).flatMap((x) => x.rows), known, at) : undefined;
        Object.assign(r, { at: place(at), stands: `${c.stands.length} of ${g.rows.length}` });
        if (off) {
          r.off = `${off.n} of its parts stand at ${place(off.at)}, beside the place of ${anchor} at ${place(at)}: its pipes and belts do not meet those of the other groups there`;
          next.push(`take up ${g.name} at ${place(off.at)} and build it again at ${place(at)}`);
        } else if (c.stands.length < g.rows.length) { if (!g.when || c.stands.length) next.push(call(g)); }
        else full.add(g);
        if (c.stands.length) poles.set(g, c.stands.filter((i) => isPole(i.name)));
        const machines = c.stands.filter((i) => !isPole(i.name)), runs = await readRuns(h, machines), idle = new Map<string, Item[]>();
        machines.forEach((m, i) => { const { status, lacks } = runs[i] ?? {}; if (!status || /^(working|normal)$/.test(status)) return; const lack = lacks?.length ? `lacks ${lacks.join(', ')}` : '', k = lack && /ingredient_shortage$/.test(status) ? lack : [status, lack].filter(Boolean).join(', '); idle.set(`${m.name}|${k}`, [...(idle.get(`${m.name}|${k}`) ?? []), m]); });
        const dark = machines.filter((_, i) => runs[i]?.hidden);
        if (dark.length) { r.not_in_sight = `${dark.length} machines: whether they work is not known`; hidden.push({ g, n: dark.length, at: dark[0]!.position }); }
        if (idle.size) r.still = [...idle].map(([k, l]) => `${l.length > 1 ? `${l.length} ` : ''}${l[0]!.name} at ${l.slice(0, 2).map((m) => place(m.position)).join(' and ')}${l.length > 2 ? ' and more' : ''}: ${k.split('|')[1]}`);
      }
    }
    go();
    const wired = [...poles].filter(([g, l]) => l.length && g.anchor !== plantOf(base));
    let dark = 0, unseen = 0;
    if (wired.length) {
      const owns = new Map(wired.map(([g]) => [g.anchor, rowOf(base, g.anchor, places[g.anchor]!, known)]));
      // Every group is judged by the engines outside its own place, so the look needs one that lies outside the place of each.
      const net = await lookNet(h, wired.flatMap(([, l]) => l.map((p) => p.position)), places, (e) => [...owns.values()].some((own) => own(e)), !plantOf(base));
      for (const [g, l] of wired) {
        const link = await linkOf(h, net, l, owns.get(g.anchor)!, g.name), r = rows.get(g)!;
        if ('unseen' in link) { r.power = `not seen: ${link.unseen}`; unseen++; next.push(link.next); } else if (link.on) r.power = 'yes';
        else { const [a, b] = pairOf(link); r.power = `no: its ${b.name} at ${place(b)} is not in the network of the ${a.name} at ${place(a)}`; dark++; next.push(`${call(g)}: it joins its poles to the network`); }
      }
    }
    go();
    const lines = await lookLines(h, base, stage, places), joined = lines.filter((x) => x.state.ok).length;
    res.lines = lines.map((x) => ({ ...x.run.line, state: x.state.said }));
    const todo = lines.filter((x) => !x.state.ok && x.run.from.at && x.run.to.at), open = todo.filter((x) => x.state.open);
    next.push(...todo.filter((x) => !x.state.open).map((x) => lineNext(x.run, x.state)), ...(open.length ? [`lay the open lines as lines says, undergrounds true for the belts: ${open.map((x) => x.run.line.why.split(';')[0]).join(', ')}`] : []));
    if (moved.length) res.notes = moved;
    const must = groups.filter((g) => !g.when), still = [...rows.values()].filter((r) => r.still).length;
    res.ok = true;
    res.check = [...rows.values()];
    res.finished = must.every((g) => full.has(g)) && !dark && !unseen && joined === lines.length;
    res.line = `stage ${stage.id}: ${full.size} of ${groups.length} groups stand, ${dark} without power${unseen ? `, ${unseen} not seen` : ''}, ${joined} of ${lines.length} lines joined, machines stand still in ${still} groups${hidden.length ? `, those of ${hidden.length} groups are not in sight` : ''}`;
    const looks = [...(still ? ['look at what check names under still'] : []), ...(hidden.length ? [`walk to ${hidden.map((x) => `${place(x.at)} (${x.g.name})`).join(', ')} and check again: whether the machines there work was not in sight`] : [])];
    res.next = next.length ? cut([...new Set(next)]).join('; then ') : looks.length ? looks.join('; ') : 'this stage is done';
  };

  const run = async (): Promise<void> => {
    const me = await h.self();
    if (!me.reach) return done({ reason: 'no character' });
    if (!/[^\s"']/.test(o.group ?? '')) { // a model writes an empty text as two quote marks too
      if (o.find) return done({ reason: 'find needs a group: its anchor says what kind of place it is' });
      const s = o.stage ? base.stages.find((x) => [x.id, x.name].some((n) => n.toLowerCase() === o.stage!.toLowerCase())) : undefined;
      if (o.stage && !s) return done({ reason: `no stage "${o.stage}"; there is: ${base.stages.map((x) => `${x.id} (${x.name})`).join(', ')}` });
      // The check stands alone: what the groups are for and their parts are in the list of all stages.
      if (s && me.surface === base.planet && s.groups.some((g) => anchorsOf(h, base)[g.anchor])) return inspect(s);
      return list(me.surface, s);
    }
    if (me.surface !== base.planet) return done({ reason: `${base.name} is a base for ${base.planet} and you are on ${me.surface}: nothing was looked for or built`, next: `travel to ${base.planet} first; from here only the list works (no group)` });
    const picked = pickGroup(base, o.stage ?? '', o.group!);
    if ('error' in picked) return done({ reason: picked.error });
    const { stage, group } = picked, rule = base.anchors[group.anchor];
    const beside = groupsAt(base, group.anchor), known = await protosOfAll(); // the search says which of them fit too
    const strange = group.rows.find((r) => !known[r.name]?.item);
    if (strange) return done({ reason: `${strange.name} cannot be built in this game` });
    res.anchor = `${group.anchor}: ${rule ? `${rule.is}; ${rule.choose}` : 'free ground'}`;
    const c = await chooseOf(h, base, group, await bagOf(h)), other = c && c.take !== group ? c : undefined;
    if (other?.only) return done({ reason: `${group.name} and ${other.take.name} are for the same place and only one is built: ${other.take.name}, because ${other.why}`, next: `the same call with group ${other.take.name}` });
    const told = other ? [`${other.take.name} is for the same place and the better choice now: ${other.why}`] : [], places = anchorsOf(h, base), had = places[group.anchor];
    /** Looks where the groups of these anchors stand, as far as they have a place; a call that builds keeps what it saw. */
    const settle = async (anchors: string[]): Promise<void> => {
      for (const a of new Set(anchors)) {
        const was = places[a];
        if (!was) continue;
        try {
          const { at } = await standsAt(a, was, was, known);
          if (near(at, was)) continue;
          places[a] = at; told.push(movedSaid(a, was, at));
          if (!o.dryRun && !o.find) h.looks.memory?.remember(KIND, keyOf(base, a), at, { tick: me.tick, wall: Date.now() });
        } catch (e) {
          if (e instanceof Cancelled || signal?.aborted) throw e;
          told.push(`where the groups of the ${a} stand could not be looked at (${(e as Error).message}): ${place(was)} is what was remembered`);
        }
      }
    };
    const facts = (): void => { const lines = linesOf(base, stage, group.anchor, places); if (places[group.anchor]) res.at = places[group.anchor]!; if (lines.length) res.lines = lines; };
    if (o.find) {
      if (had) { await settle([group.anchor]); facts(); }
      const next = rule?.find?.beside, meets = next && places[next[0]] && { x: places[next[0]]!.x + next[1], y: places[next[0]]!.y + next[2] };
      if (next && !meets) return done({ reason: `${group.name} goes on from the ${next[0]}, which has no place yet`, next: `first ${groupsAt(base, next[0])[0]!.name}: the same call with that group` });
      const from = o.at ?? meets ?? me.position;
      const s = await showBox(h, boxAround([from], FIND_RADIUS));
      if (!s.ok) return done({ reason: s.reason });
      const seen = await readLand(h, s.box, [...new Set(beside.flatMap((g) => g.rows).map((r) => r.name))]), leave: string[] = [];
      const land = withoutOthers(h, base, group.anchor, seen, known);
      land.wells = land.wells.filter((w) => !wellTaken(base, group.anchor, w, places, seen.own));
      markClaims(land, await o.closed?.() ?? []);
      const bag = await bagOf(h);
      for (const g of beside) { const x = g === group || g.name === c?.leave.name || g.name === c?.take.name ? undefined : await chooseOf(h, base, g, bag); if (x) leave.push(x.leave.name); }
      if (c) leave.push(c.take === group ? c.leave.name : c.take.name);
      const f = findPlaces(base, group, from, land, known, leave, meets || undefined);
      if (f.none) return done({ reason: f.none });
      return done({ ok: true, places: f.places, ...(f.note || told.length ? { notes: [...told, ...(f.note ? [f.note] : [])] } : {}), line: `${f.places.length} places for ${group.name}, the best first`, next: 'the same group at one of them, find false, dry_run true' });
    }
    const given = o.at && anchorAt(o.at);
    if (given) {
      const s = await standsAt(group.anchor, given, had, known), at = places[group.anchor] = s.at;
      if (!near(at, given)) told.push(`x ${o.at!.x}, y ${o.at!.y} is beside the ${group.anchor}: its groups stand at ${place(at)}. This group belongs exactly there, and at, lines and what is built are for ${place(at)}`);
      else if (had && !near(at, had)) told.push(s.left.length ? `the ${group.anchor} had its place at ${place(had)}, but only ${s.left.length} of its parts are left there: ${cut(s.left.map((t) => `${t.name} at ${place(t)}`)).join(', ')}. This is for ${place(at)}; pick them up when nothing needs them`
        : samePlace(at, had) ? `the ${group.anchor} was remembered at ${place(had)}, a few tiles off: all here is for ${place(at)}`
        : `the ${group.anchor} had its place at ${place(had)} (x 0, y 0 means that one); this is for ${place(at)}, apart from the groups there`);
    } else await settle([group.anchor]);
    const at = places[group.anchor];
    if (!at) return done({ reason: `where? x, y is the ${group.anchor} (${rule?.is ?? 'free ground'}); find true proposes places` });
    await settle(runsOf(base, stage, places).filter((r) => r.from.anchor === group.anchor || r.to.anchor === group.anchor).flatMap((r) => [r.from.anchor, r.to.anchor]).filter((a): a is string => !!a && a !== group.anchor));
    facts();
    return build(stage, group, at, known, told, places);
  };

  try { await run(); } catch (e) {
    if (e instanceof Cancelled) { const why = stopReason(signal) ?? e.why; done({ ok: true, interrupted: why, next: `${STOP_WORDS[why]}: then the same call again, it goes on` }); }
    else done({ ok: false, reason: `stopped: ${(e as Error).message}`, next: 'the same call again, it goes on from what stands' });
  } finally {
    await h.releaseAll().catch(() => {});
  }
  res.seconds = Math.round((now() - t0) / 100) / 10;
  return res;
}

const partsAt = (g: Group, at: Pos, known: Record<string, Proto>): Item[] => g.rows.map((r, index) => {
  const e = entryOf(r, at), proto = known[r.name]!, position = snap(proto, r.direction ?? 'north', e);
  return { ...e, index, proto, position, box: boxAt(proto, position, r.direction ?? 'north'), turns: proto.supportsDirection };
});
const tilesOfGroup = (g: Group, at: Pos, known: Record<string, Proto>): Pos[] => g.rows.flatMap((r) => {
  const p = known[r.name], d = r.direction ?? 'north';
  if (!p) return [];
  const b = boxAt(p, snap(p, d, { x: at.x + r.x, y: at.y + r.y }), d);
  return [b.left_top, b.right_bottom];
});
