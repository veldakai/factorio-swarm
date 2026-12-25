// How a lost thing stood and how the one built in its place stands, read only: the ghost the game leaves at a destroyed place knows the
// direction, the recipe, the mirroring, the underground end, filters and requests; the thing built there shows the same. Used by
// rebuild_losses before and after it builds. The game itself puts a ghost's settings on what is built over it facing the same way.
import type { Bridge } from './bridge.ts';
import { CHARTED, query, type Box, type Pos } from './senses.ts';

/** How many places one read looks at. */
export const MAX_STOOD = 60;
/** Tiles to each side in which things of the same kind in one row are looked for. */
export const ROW_TILES = 12;

/** set: filters, priorities and requests in words, sorted. */
export type Stood = { direction: number; recipe?: string; underground?: 'input' | 'output'; mirrored?: boolean; set?: string[] };
export type StoodPlace = { /** The ghost of this very thing. */ ghost?: Stood; stands?: Stood & { status?: string }; /** Things of its name in line with it, the nearest first. */ row: { x: number; y: number; direction: number; status?: string }[]; /** Tiles it is wide. */ wide?: number; /** A machine with fluid sides (of its kind, or for its recipe): which way it faces counts. */ front?: boolean };

export const STOOD = `local P = game.get_player(A.player)
${CHARTED}local S, out = P.surface, {}
local bx = A.box
local function inside(p) return p.x >= bx.left_top.x and p.x <= bx.right_bottom.x and p.y >= bx.left_top.y and p.y <= bx.right_bottom.y end
local function front(m, recipe)
  if not m or m.type ~= 'assembling-machine' or #m.fluidbox_prototypes == 0 then return nil end
  if not m.fluid_boxes_off_when_no_fluid_recipe then return true end
  local q = recipe and P.force.recipes[recipe]
  if q then for _, l in ipairs{q.prototype.ingredients, q.prototype.products} do for _, x in ipairs(l) do if x.type == 'fluid' then return true end end end end
  return nil
end
local function named(v) if type(v) == 'table' or type(v) == 'userdata' then v = v.name end if type(v) == 'table' or type(v) == 'userdata' then v = v.name end return v end
local function status(e) for k, v in pairs(defines.entity_status) do if v == e.status then return k end end end
local function facts(e)
  local t = e.type == 'entity-ghost' and e.ghost_type or e.type
  local o, set = {direction = e.direction}, {}
  if t == 'underground-belt' then o.underground = e.belt_to_ground_type end
  if t == 'assembling-machine' then
    local r = e.get_recipe()
    o.recipe = r and r.name or nil
    o.mirrored = e.mirroring or nil
  end
  if t == 'inserter' and e.use_filters then
    for i = 1, e.filter_slot_count do local n = named(e.get_filter(i)) if n then set[#set + 1] = 'filter ' .. n end end
  elseif t == 'splitter' then
    local n = named(e.splitter_filter)
    if n then set[#set + 1] = 'filter ' .. n end
    if e.splitter_input_priority ~= 'none' then set[#set + 1] = 'input priority ' .. e.splitter_input_priority end
    if e.splitter_output_priority ~= 'none' then set[#set + 1] = 'output priority ' .. e.splitter_output_priority end
  elseif t == 'logistic-container' then
    local l = e.get_logistic_sections()
    for _, s in ipairs(l and l.sections or {}) do
      if s.is_manual then for _, f in pairs(s.filters) do local n = f.value and named(f.value) if n then set[#set + 1] = 'request ' .. (f.min or 0) .. ' ' .. n end end end
    end
  end
  table.sort(set)
  if #set > 0 then o.set = set end
  return o
end
for i, c in ipairs(A.places) do
  local m = prototypes.entity[c.name]
  local o = {row = {}, wide = m and m.tile_width, front = front(m, c.recipe)}
  if charted(c.x, c.y) and inside(c) then
    for _, e in ipairs(S.find_entities_filtered{area = {{c.x - 0.4, c.y - 0.4}, {c.x + 0.4, c.y + 0.4}}, force = P.force}) do
      local p = e.position
      if math.abs(p.x - c.x) < 0.1 and math.abs(p.y - c.y) < 0.1 then
        if e.type == 'entity-ghost' and e.ghost_name == c.name then o.ghost = facts(e)
        elseif e.name == c.name then o.stands = facts(e) o.stands.status = status(e) end
      end
    end
    if c.row then
      for _, e in ipairs(S.find_entities_filtered{area = {{c.x - A.reach, c.y - A.reach}, {c.x + A.reach, c.y + A.reach}}, name = c.name, force = P.force}) do
        local p = e.position
        if (math.abs(p.x - c.x) < 0.1 or math.abs(p.y - c.y) < 0.1) and shown(e) and inside(p) then o.row[#o.row + 1] = {x = p.x, y = p.y, direction = e.direction, status = status(e)} end
      end
      table.sort(o.row, function(a, b) return math.abs(a.x - c.x) + math.abs(a.y - c.y) < math.abs(b.x - c.x) + math.abs(b.y - c.y) end)
    end
  end
  out[i] = o
end
return helpers.table_to_json(out)`;

/** box: what the screen or the open map shows; nothing outside it is read. row: also look for things of the same name in line with it. */
export async function readStood(b: Bridge, player: string, box: Box, places: (Pos & { name: string; recipe?: string; row?: boolean })[]): Promise<StoodPlace[]> {
  const out: StoodPlace[] = [];
  for (let i = 0; i < places.length; i += MAX_STOOD) {
    const part = places.slice(i, i + MAX_STOOD).map(({ name, x, y, recipe, row }) => ({ name, x, y, ...(recipe ? { recipe } : {}), ...(row ? { row } : {}) }));
    const r = await query(b, STOOD, { player, box, places: part, reach: ROW_TILES }) as StoodPlace[];
    out.push(...r.map((p) => ({ ...p, row: Array.isArray(p.row) ? p.row : [] }))); // an empty Lua table arrives as {}
  }
  return out;
}

/** Statuses of a thing that gets what it needs. */
const RUNS = /^(working|normal|full_output|low_power|waiting_for_.*)$/;
/**
 * The way a lost thing faced, taken from its own row: things of its name side by side with it, next to it or past others of the row that are
 * lost too (lost), with at most one tile between two. A row runs across the way its things face, so what stands opposite, over a belt or a
 * pipe, does not count. The next ones on both sides have to agree and one has to run. undefined: nobody can be sure.
 */
export function rowFacing(at: Pos, row: StoodPlace['row'], lost: Pos[] = [], wide = 3): { direction: number; like: Pos } | undefined {
  const next = (axis: 'x' | 'y', side: 1 | -1) => {
    const over = axis === 'x' ? 'y' : 'x', line = <T extends Pos>(l: T[]) => l.filter((o) => Math.abs(o[over] - at[over]) < 0.1);
    const standing = line(row), gone = line(lost);
    for (let here = at[axis]; ;) {
      const ahead = [...standing, ...gone].filter((o) => (o[axis] - here) * side > 0.1).sort((a, b) => (a[axis] - b[axis]) * side)[0];
      if (!ahead || (ahead[axis] - here) * side > wide + 1.1) return undefined;
      const s = standing.find((o) => o === ahead);
      if (s) return s;
      here = ahead[axis];
    }
  };
  const found = (['x', 'y'] as const).flatMap((axis) => {
    const beside = [next(axis, -1), next(axis, 1)].filter((o) => !!o), sure = beside.find((o) => RUNS.test(o.status ?? ''));
    return sure && beside.every((o) => o.direction === sure.direction) && sure.direction % 8 === (axis === 'x' ? 0 : 4) ? [sure] : [];
  });
  return found.length === 1 ? { direction: found[0]!.direction, like: { x: found[0]!.x, y: found[0]!.y } } : undefined;
}

/** What of the ghost the thing built there does not show; empty when all is as it was. */
export function notAsBefore(ghost: Stood, now: Stood): string[] {
  const out: string[] = [], has = new Set(now.set ?? []);
  if (ghost.recipe && now.recipe !== ghost.recipe) out.push(`recipe ${ghost.recipe}`);
  if (ghost.underground && now.underground !== ghost.underground) out.push(`the ${ghost.underground} end`);
  if (!!ghost.mirrored !== !!now.mirrored) out.push(ghost.mirrored ? 'mirrored' : 'not mirrored');
  return [...out, ...(ghost.set ?? []).filter((s) => !has.has(s))];
}
