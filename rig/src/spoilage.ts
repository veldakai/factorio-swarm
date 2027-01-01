// What a player sees of spoiling items: in the open window or hover panel of a chest, machine or belt piece, each item's freshness
// and time until it spoils (the item tooltip), and the spoil priority an inserter window shows. Read only.
import type { Bridge } from './bridge.ts';
import { query, type Pos } from './senses.ts';

/** One kind of spoiling item in the thing looked at. freshness: percent left of the stalest and the freshest stack; spoils_in: seconds until the first of them spoils. */
export type Spoiling = { item: string; count: number; freshness_percent: number; freshest_percent: number; spoils_in_seconds: number };
export type Spoilage = { name: string; type: string; position: Pos; items: Spoiling[] };
export type SpoilPriority = 'none' | 'fresh-first' | 'spoiled-first';

// Only the open window's entity, else the one under the cursor: never a thing the player does not have before the eyes.
const SEEN = `local P = game.get_player(A.player)
local e
if P.opened_gui_type == defines.gui_type.entity then e = P.opened else e = P.selected end
if not e or not e.valid or (e.force ~= P.force and e.force.name ~= 'neutral') then return 'null' end
`;
export const SPOILAGE = SEEN + `local by, order = {}, {}
local function add(st)
  if not st or not st.valid_for_read or st.spoil_tick == 0 then return end
  local fresh = math.floor(100 * (1 - st.spoil_percent))
  local secs = math.max(0, math.floor((st.spoil_tick - game.tick) / 60))
  local r = by[st.name]
  if not r then
    r = {item = st.name, count = 0, freshness_percent = fresh, freshest_percent = fresh, spoils_in_seconds = secs}
    by[st.name] = r
    order[#order+1] = r
  end
  r.count = r.count + st.count
  r.freshness_percent = math.min(r.freshness_percent, fresh)
  r.freshest_percent = math.max(r.freshest_percent, fresh)
  r.spoils_in_seconds = math.min(r.spoils_in_seconds, secs)
end
for i = 1, e.get_max_inventory_index() do
  local iv = e.get_inventory(i)
  if iv then for s = 1, #iv do add(iv[s]) end end
end
if e.type == 'transport-belt' or e.type == 'underground-belt' or e.type == 'splitter' then
  for i = 1, e.get_max_transport_line_index() do
    for _, d in pairs(e.get_transport_line(i).get_detailed_contents()) do add(d.stack) end
  end
elseif e.type == 'inserter' then add(e.held_stack)
end
return helpers.table_to_json{name = e.name, type = e.type, position = e.position, items = order}`;
export const PRIORITY = SEEN + `if e.type ~= 'inserter' then return 'null' end
return helpers.table_to_json{name = e.name, priority = e.inserter_spoil_priority}`;

export async function readSpoilage(b: Bridge, player: string): Promise<Spoilage | null> {
  const r = await query(b, SPOILAGE, { player });
  if (!r) return null;
  if (!Array.isArray(r.items)) r.items = [];
  return r;
}

export async function readSpoilPriority(b: Bridge, player: string): Promise<{ name: string; priority: SpoilPriority } | null> {
  return (await query(b, PRIORITY, { player })) || null;
}
