// Routine base_layout (plain code, no model): builds a ready base from rig/data/bases group by group. It lists the stages and groups with
// their parts, proposes places for a group from the charted map by its anchor's rule, checks a group at a place, and builds it: rocks and
// trees in the way are mined, then build_plan's machinery places the rows with recipes, directions and filters. What stands is kept, so the
// same call again goes on. Pre: a character on the planet of the base (only the list works elsewhere). Post (ok, finished): every row stands, read back. Expected
// situations come back as a result, never a throw; keys, buttons and the hand are released on every exit.
import type { Player } from '../player.ts';
import type { Looks } from '../looks.ts';
import { CHARTED, FILTER_ICONS, query, type Box, type Pos } from '../senses.ts';
import { Cancelled, endWanted, runningSignal, STOP_WORDS, stopReason, type StopReason } from '../cancel.ts';
import { boxAt, canPlace, overlaps, protos, snap, type Proto } from '../build.ts';
import { setItemFilter, type FilterHands } from '../item-filter.ts';
import { boxAround, buildParts, showBox, type Built, type RouteHands } from './belt-route.ts';
import { mismatch, readSite, settleFront, type Item, type Site } from './build-plan.ts';
import { anchorAt, entryOf, findPlaces, inWorld, L_LAVA, L_BLOCKED, L_GUARDED, L_OUTSIDE, L_UNKNOWN, landAt, linesOf, markClaims, ownRows, pickGroup, place, rivalOf, tilesIn, words, type Base, type Found, type Group, type Land, type Line, type Rock, type Row, type Stage } from './base-plan.ts';

export const BASE_LAYOUT = { name: 'base_layout', version: 2 } as const;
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
  /** What cannot go where it is meant to, and what failed. */ problems?: string[]; notes?: string[];
  lines?: Line[]; interrupted?: StopReason; seconds: number;
};

// What the map shows of a piece of land, one base-32 digit a tile (the bits L_ of base-plan.ts), "?" where it is not charted: lava, other
// liquid and tiles a cliff blocks, things, rocks and trees, the areas of living demolishers (the map draws them); ore by kind; wells with
// their yield (the hover text); of the own things those named in A.own, or all of them.
export const LAND = `local P = game.get_player(A.player)
${CHARTED}local s = P.surface
local X, Y, W, H = A.x, A.y, A.w, A.h
local c, o, ores, idOf, wells, rocks, cliffs, own, want = {}, {}, {}, {}, {}, {}, {}, {}, {}
local ways = {['transport-belt'] = true, ['underground-belt'] = true, splitter = true, inserter = true, ['pipe-to-ground'] = true}
if A.own ~= 'all' then for _, n in ipairs(A.own or {}) do want[n] = true end end
for i = 1, W * H do c[i] = 0 o[i] = '.' end
local function at(x, y) if x >= X and y >= Y and x < X + W and y < Y + H then return (y - Y) * W + (x - X) + 1 end end
local function set(x, y, b) local i = at(x, y) if i then c[i] = bit32.bor(c[i], b) end end
local area = {{X, Y}, {X + W, Y + H}}
for _, t in ipairs(s.find_tiles_filtered{area = area, collision_mask = 'player'}) do set(math.floor(t.position.x), math.floor(t.position.y), 2) end
for _, t in ipairs(s.find_tiles_filtered{area = area, collision_mask = 'lava_tile'}) do set(math.floor(t.position.x), math.floor(t.position.y), 1) end
local skip = {['item-entity'] = true, corpse = true, ['character-corpse'] = true, ['entity-ghost'] = true, ['tile-ghost'] = true, fish = true, character = true}
for _, e in ipairs(s.find_entities_filtered{area = area}) do
  local m = e.prototype.collision_mask
  if not skip[e.type] and shown(e) then
    local b, p = e.bounding_box, e.position
    if e.force == P.force and (A.own == 'all' or want[e.name]) then own[#own + 1] = {name = e.name, x = p.x, y = p.y, dir = ways[e.type] and e.direction or nil} end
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
    if t and (t.visibility_condition == 'always' or (t.visibility_condition ~= 'never' and #t.get_segmented_units() > 0)) then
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

/** Where the anchors of this base are, as far as this agent placed groups there. The key has the planet: nothing is placed or remembered on another surface. */
const KIND = 'base';
const keyOf = (base: Base, anchor: string): string => `${base.planet}|${base.name}|${anchor}`;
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
  if (has(b)) return { take: second, leave: first, why: `the bag has ${b.join(', ')}`, only: !can(a) && !has(a) };
  if (!can(b)) return { take: first, leave: second, why: `${b.join(', ')} is not researched`, only: true };
  return has(a) ? { take: first, leave: second, why: `the bag has ${a.join(', ')} and no ${b.join(', ')}`, only: false } : { take: second, leave: first, why: `${b.join(', ')} is researched`, only: !can(a) };
}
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

  const build = async (stage: Stage, group: Group, at: Pos, known: Record<string, Proto>, note?: string): Promise<void> => {
    const site = boxAround(tilesOfGroup(group, at, known), 3), shown = await showBox(h, site);
    if (!shown.ok) return done({ reason: shown.reason });
    if (shown.box.left_top.x > site.left_top.x || shown.box.left_top.y > site.left_top.y || shown.box.right_bottom.x < Math.floor(site.right_bottom.x) || shown.box.right_bottom.y < Math.floor(site.right_bottom.y)) return done({ reason: 'the map did not show the whole site: walk nearer' });
    const land = await readLand(h, shown.box, 'all');
    let c = await check(h, base, group, at, known, land);
    const rival = rivalOf(base, group);
    if (rival) {
      const own = ownRows(rival, group), stands = async (g: Group, rows: Row[]) => (await readSite(h, partsAt({ ...g, rows }, at, known))).filter((s) => s.there).length;
      const theirs = await stands(rival, own), all = own.length;
      if (theirs > await stands(group, ownRows(group, rival))) return done({ reason: `${rival.name} stands there (${theirs} of ${all} parts) and ${group.name} is for the same place: only one of the two is built`, next: `go on with ${rival.name}; to change over, pick its parts up first` });
    }
    const total = group.rows.length, again = `the same call again${o.dryRun ? ' with dry_run false' : ''}`;
    const places = { ...anchorsOf(h, base), [group.anchor]: at };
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
      if (note || c.notes.length) res.notes = [...(note ? [note] : []), ...c.notes];
      const lines = linesOf(base, stage, group.anchor, places);
      if (lines.length && (!c.blocked.length || c.stands.length)) res.lines = lines;
      const hand = group.first ? `${/by hand/.test(group.first) ? '' : 'by hand: '}${inWorld(group.first, at)}` : '';
      const after = [hand, lines.length ? 'then the lines' : ''].filter(Boolean).join('; ');
      const claim = failed.map((f) => CLAIM.exec(f)).find(Boolean);
      const first = [...(claim ? [askOwner(claim[1])] : []), ...(walk ? [`walk to ${place(walk)} from another side`] : []), ...(Object.keys(missing).length ? [`get ${said(missing)}`] : [])];
      res.next = res.finished ? after || 'this group is done: the next one'
        : first.length ? `${first.join('; ')}, then ${again}${c.stands.length || claim || walk ? '' : ' (it builds at once what the bag has)'}`
        : c.waits.length && c.stands.length === total ? `${[hand, ...waits].filter(Boolean).join('; then ')}; then ${again}: it sets the recipe`
        : c.blocked.length && !c.open.length && !c.fix.length ? (opening(c.blocked) ? `${opening(c.blocked)}, then ${again}` : 'clear what problems names, or leave it out') : again;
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
    for (const k of ['placed', 'cleared'] as const) if (!Object.keys(res[k]!).length) delete res[k];
    if (stopped) return done({ ok: true, interrupted: stopped, next: `${STOP_WORDS[stopped]}: then the same call again, it goes on` });
    if (late && !res.finished) return done({ ok: true, next: `time is up: ${res.next}` });
    res.ok = !!res.finished || (!failed.length && !c.blocked.length);
    if (!res.ok) res.reason = `${res.line}; ${res.problems![0]}`;
    else if (res.missing) res.line += `, missing ${said(res.missing)}`;
  };

  const run = async (): Promise<void> => {
    const me = await h.self();
    if (!me.reach) return done({ reason: 'no character' });
    if (!o.group) {
      if (o.find) return done({ reason: 'find needs a group: its anchor says what kind of place it is' });
      const s = o.stage ? base.stages.find((x) => [x.id, x.name].some((n) => n.toLowerCase() === o.stage!.toLowerCase())) : undefined;
      if (o.stage && !s) return done({ reason: `no stage "${o.stage}"; there is: ${base.stages.map((x) => `${x.id} (${x.name})`).join(', ')}` });
      return list(me.surface, s);
    }
    if (me.surface !== base.planet) return done({ reason: `${base.name} is a base for ${base.planet} and you are on ${me.surface}: nothing was looked for or built`, next: `travel to ${base.planet} first; from here only the list works (no group)` });
    const picked = pickGroup(base, o.stage ?? '', o.group);
    if ('error' in picked) return done({ reason: picked.error });
    const { stage, group } = picked, rule = base.anchors[group.anchor];
    const beside = base.stages.flatMap((s) => s.groups).filter((g) => g.anchor === group.anchor); // the search says which of them fit too
    const known = await protos(h.bridge, [...new Set([group, ...beside].flatMap((g) => g.rows).map((r) => r.name))]);
    const strange = group.rows.find((r) => !known[r.name]?.item);
    if (strange) return done({ reason: `${strange.name} cannot be built in this game` });
    res.anchor = `${group.anchor}: ${rule ? `${rule.is}; ${rule.choose}` : 'free ground'}`;
    const c = await chooseOf(h, base, group, await bagOf(h)), other = c && c.take !== group ? c : undefined;
    if (other?.only) return done({ reason: `${group.name} and ${other.take.name} are for the same place and only one is built: ${other.take.name}, because ${other.why}`, next: `the same call with group ${other.take.name}` });
    const note = other ? `${other.take.name} is for the same place and the better choice now: ${other.why}` : undefined;
    if (o.find) {
      const from = o.at ?? me.position;
      const s = await showBox(h, boxAround([from], FIND_RADIUS));
      if (!s.ok) return done({ reason: s.reason });
      const land = await readLand(h, s.box, [...new Set([group, ...beside].flatMap((g) => g.rows).map((r) => r.name))]), leave: string[] = [];
      markClaims(land, await o.closed?.() ?? []);
      const bag = await bagOf(h);
      for (const g of beside) { const x = g === group || g.name === c?.leave.name || g.name === c?.take.name ? undefined : await chooseOf(h, base, g, bag); if (x) leave.push(x.leave.name); }
      if (c) leave.push(c.take === group ? c.leave.name : c.take.name);
      const f = findPlaces(base, group, from, land, known, leave);
      if (f.none) return done({ reason: f.none });
      return done({ ok: true, places: f.places, ...(f.note || note ? { notes: [note, f.note].filter((n): n is string => !!n) } : {}), line: `${f.places.length} places for ${group.name}, the best first`, next: 'the same group at one of them, find false, dry_run true' });
    }
    const at = o.at ? anchorAt(o.at) : anchorsOf(h, base)[group.anchor];
    if (!at) return done({ reason: `where? x, y is the ${group.anchor} (${rule?.is ?? 'free ground'}); find true proposes places` });
    res.at = at;
    return build(stage, group, at, known, note);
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
  const p = known[r.name]!, d = r.direction ?? 'north', b = boxAt(p, snap(p, d, { x: at.x + r.x, y: at.y + r.y }), d);
  return [b.left_top, b.right_bottom];
});
