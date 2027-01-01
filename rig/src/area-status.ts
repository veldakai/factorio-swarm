// What the map with alt-mode shows over a production area: per kind of machine how many work and how many stand still, and
// for those that stand the status the game shows on them, with a few places. Read with the map open on that area, own force,
// and only machines the map shows live (radar or sight); the others are only counted, as are the box's uncharted chunks.
import type { Bridge } from './bridge.ts';
import { query, type Box, type Pos } from './senses.ts';

/** The longest side of an area, tiles: what one look at the map shows near enough to read the icons. */
export const MAX_SIDE = 64;
/** The most places listed for one status of one kind. */
export const MAX_AT = 5;

export const AREA = `local P = game.get_player(A.player)
local surf, force, rev, kinds, hidden = P.surface, P.force, {}, {}, 0
for k, v in pairs(defines.entity_status) do rev[v] = k end
local b = A.box
local found = surf.find_entities_filtered{area = {{b.left_top.x, b.left_top.y}, {b.right_bottom.x, b.right_bottom.y}}, force = force,
  type = {'assembling-machine', 'furnace', 'mining-drill', 'lab', 'inserter'}}
table.sort(found, function(x, y) local p, q = x.position, y.position if p.y ~= q.y then return p.y < q.y end return p.x < q.x end)
for _, e in ipairs(found) do
  local p = e.position
  if p.x >= b.left_top.x and p.x < b.right_bottom.x and p.y >= b.left_top.y and p.y < b.right_bottom.y then
    local ch = {math.floor(p.x / 32), math.floor(p.y / 32)}
    if force.is_chunk_visible(surf, ch) then
      local k = kinds[e.name] or {}
      kinds[e.name] = k
      local s = e.status and rev[e.status] or 'unknown'
      local r = k[s] or {n = 0, at = {}}
      k[s] = r
      r.n = r.n + 1
      if #r.at < A.max_at then r.at[#r.at+1] = {x = p.x, y = p.y} end
    elseif force.is_chunk_charted(surf, ch) then hidden = hidden + 1 end
  end
end
local uncharted = 0
for cx = math.floor(b.left_top.x / 32), math.ceil(b.right_bottom.x / 32) - 1 do
  for cy = math.floor(b.left_top.y / 32), math.ceil(b.right_bottom.y / 32) - 1 do
    if not force.is_chunk_charted(surf, {cx, cy}) then uncharted = uncharted + 1 end
  end
end
return helpers.table_to_json{planet = surf.name, kinds = kinds, hidden = hidden, uncharted = uncharted}`;

/** Statuses under which a machine works (low_power: slower, counted apart too). */
const WORKS = new Set(['working', 'normal', 'low_power']);
/** What the game shows on a machine, for the names of defines.entity_status; a name not here is said as it is. */
const SHOWN: Record<string, string> = {
  no_ingredients: 'no ingredients', item_ingredient_shortage: 'no ingredients', fluid_ingredient_shortage: 'no ingredients', no_input_fluid: 'no ingredients',
  missing_science_packs: 'no science packs', full_output: 'output full', not_enough_space_in_output: 'output full', full_burnt_result_output: 'output full',
  no_power: 'no power', not_plugged_in_electric_network: 'no power', no_recipe: 'no recipe', frozen: 'frozen', no_fuel: 'no fuel',
  no_minable_resources: 'missing resource', waiting_for_space_in_destination: 'waiting for space', waiting_for_source_items: 'waiting for items',
  no_research_in_progress: 'no research', disabled_by_control_behavior: 'switched off by circuit', disabled_by_script: 'switched off', disabled: 'switched off',
};
export const shownStatus = (name: string): string => SHOWN[name] ?? name.replace(/_/g, ' ');

export type Standing = { n: number; at: Pos[] };
export type KindStatus = { name: string; working: number; low_power: number; still: number; why: Record<string, Standing> };
export type AreaStatus = { planet: string; kinds: KindStatus[]; hidden: number; uncharted: number };

type Raw = Record<string, Record<string, { n: number; at: Pos[] }>>;

/** The game's status names of each kind folded into what is shown; kinds with the most machines standing first. */
export function summarize(kinds: Raw): KindStatus[] {
  return Object.entries(kinds).map(([name, byStatus]) => {
    const k: KindStatus = { name, working: 0, low_power: 0, still: 0, why: {} };
    for (const [status, r] of Object.entries(byStatus)) {
      if (WORKS.has(status)) { k.working += r.n; if (status === 'low_power') k.low_power += r.n; continue; }
      k.still += r.n;
      const w = (k.why[shownStatus(status)] ??= { n: 0, at: [] });
      w.n += r.n;
      w.at = [...w.at, ...(Array.isArray(r.at) ? r.at : [])].sort((a, b) => a.y - b.y || a.x - b.x).slice(0, MAX_AT);
    }
    return k;
  }).sort((a, b) => b.still - a.still || b.working - a.working || a.name.localeCompare(b.name));
}

/** Reads `box`, which the map must be showing. */
export async function readAreaStatus(b: Bridge, player: string, box: Box): Promise<AreaStatus> {
  const r = await query(b, AREA, { player, box, max_at: MAX_AT });
  return { planet: r.planet as string, kinds: summarize((r.kinds ?? {}) as Raw), hidden: r.hidden ?? 0, uncharted: r.uncharted ?? 0 };
}
