// Combat senses, read only: the alerts this player sees (the icons at the bottom of the screen), the enemies on screen right now
// and the own state (health, gun, ammunition, armour). In the remote view or the map: the alerts, the own state, and only what
// is on the screen there.
import type { Bridge } from './bridge.ts';
import { CROWD_TILES, isWorm, noteKinds, noteSeen, noteWorms } from './refuge.ts';
import { notePlace, PLACE, type Place } from './place.ts';
import { query, type Pos } from './senses.ts';

export const MAX_ALERTS = 30;
/** Widest half screen looked at, in tiles: with the map open the zoom says nothing about the screen. */
export const MAX_HALF = { x: 64, y: 40 };

export type AlertType = 'entity_under_attack' | 'entity_destroyed' | 'turret_fire';
export type Alert = { type: AlertType; name: string; x: number; y: number; tick: number };
export type Enemy = { name: string; kind: string; count: number; nearest: Pos; /** the mean of their positions: where the lot of them is */ mean?: Pos; /** the same in places apart, so that two sides do not cancel out */ groups?: (Pos & { count: number })[]; distance: number; /** how many of them are within CROWD_TILES */ near?: number; /** health of all of them together (the bars over them) */ hp?: number };
/** An own turret on screen. loaded: it has ammunition (the screen shows an icon on an empty one). */
export type Turret = Pos & { loaded?: boolean };
export type Friend = Pos & { name: string };
export type Combat = {
  tick: number; position: Pos;
  /** The surface position is on, and the platform when aboard one. */
  place?: Place;
  /** The surface the body is on. */
  surface?: string;
  /** Half the screen at the actual zoom, in tiles (capped at MAX_HALF): how far was looked. */
  half?: { x: number; y: number };
  health: number | null; maxHealth: number; // health null: no character (dead)
  /** The selected weapon slot: its gun and the magazines in the slot beside it. */
  gun: string | null; ammo: string | null; magazines: number;
  /** A slot (1..3) that holds both a gun and ammunition; null when none does. */
  loadedSlot: number | null; selectedSlot: number;
  /** Magazines in the main inventory (not in the gun). */
  spare: number;
  armour: string | null;
  enemies: Enemy[]; turrets: Turret[];
  /** Other players of the own force on screen. */
  friends?: Friend[];
  alerts: Alert[]; // newest first
};

export const COMBAT = `local P = game.get_player(A.player)
local c = P.character
${PLACE}
-- The body, not the view: in a remote view the player's own surface and position are those of what is looked at.
local surf, o = P.physical_surface, P.physical_position
-- While the player looks elsewhere (remote view, map) the screen shows the viewed place: round the body nothing is seen, only
-- what is on that screen. Zoomed out to the chart the zoom says nothing about the screen, so nothing is taken from it.
local away = P.render_mode ~= defines.render_mode.game
local mid = away and P.position or o
local shows = not away or (P.render_mode == defines.render_mode.chart_zoomed_in and P.surface == surf)
local out = {tick = game.tick, surface = surf.name, position = o, place = place, enemies = {}, turrets = {}, alerts = {}, friends = {}}
local types = {entity_under_attack = defines.alert_type.entity_under_attack, entity_destroyed = defines.alert_type.entity_destroyed, turret_fire = defines.alert_type.turret_fire}
local mine = P.get_alerts{}[surf.index] or {}
local all = {}
for kind, t in pairs(types) do
  for _, a in pairs(mine[t] or {}) do
    local okp, p = pcall(function() return a.position or a.target.position end)
    local okn, n = pcall(function() return a.prototype and a.prototype.name or a.target.name end)
    if okp and p then all[#all+1] = {type = kind, tick = a.tick, x = p.x or p[1], y = p.y or p[2], name = okn and n or 'something'} end
  end
end
table.sort(all, function(x, y) return x.tick > y.tick end)
for i = 1, math.min(#all, A.maxAlerts) do out.alerts[i] = all[i] end
local ppt = 32 * P.zoom * P.display_density_scale
local hw = math.min(P.display_resolution.width / ppt / 2, A.half.x)
local hh = math.min(P.display_resolution.height / ppt / 2, A.half.y)
if not away then out.half = {x = hw, y = hh} end -- how far round the body was looked
local area = {{mid.x - hw, mid.y - hh}, {mid.x + hw, mid.y + hh}}
local function seen(p) return shows and p.x >= mid.x - hw and p.x <= mid.x + hw and p.y >= mid.y - hh and p.y <= mid.y + hh
  and P.force.is_chunk_visible(surf, {math.floor(p.x / 32), math.floor(p.y / 32)}) end
local by = {}
for _, e in ipairs(surf.find_entities_filtered{area = area, force = 'enemy', type = {'unit', 'turret', 'unit-spawner', 'spider-unit', 'segmented-unit'}}) do
  local p = e.position
  if seen(p) then
    local d = math.sqrt((p.x - o.x) ^ 2 + (p.y - o.y) ^ 2)
    local g = by[e.name]
    if not g then g = {name = e.name, kind = e.type, count = 0, near = 0, distance = d, nearest = p}; by[e.name] = g; out.enemies[#out.enemies+1] = g end
    g.count = g.count + 1
    g.mean = g.mean or {x = 0, y = 0}
    g.mean = {x = g.mean.x + (p.x - g.mean.x) / g.count, y = g.mean.y + (p.y - g.mean.y) / g.count}
    g.groups = g.groups or {}
    local lot
    for _, l in ipairs(g.groups) do if not lot and (l.x - p.x) ^ 2 + (l.y - p.y) ^ 2 <= 64 then lot = l end end
    if not lot then lot = {x = p.x, y = p.y, count = 0}; g.groups[#g.groups+1] = lot end
    lot.count = lot.count + 1
    lot.x, lot.y = lot.x + (p.x - lot.x) / lot.count, lot.y + (p.y - lot.y) / lot.count
    g.hp = (g.hp or 0) + (e.health or 0)
    if d <= A.close then g.near = g.near + 1 end
    if d < g.distance then g.distance, g.nearest = d, p end
  end
end
table.sort(out.enemies, function(x, y) return x.distance < y.distance end)
local guns = surf.find_entities_filtered{area = area, force = P.force, type = {'ammo-turret', 'electric-turret', 'fluid-turret'}}
local function far(e) return (e.position.x - o.x) ^ 2 + (e.position.y - o.y) ^ 2 end
table.sort(guns, function(x, y) return far(x) < far(y) end) -- the nearest are the ones kept
for _, e in ipairs(guns) do
  if #out.turrets < 24 and seen(e.position) then
    local loaded = e.type == 'ammo-turret' and not e.get_inventory(defines.inventory.turret_ammo).is_empty()
    out.turrets[#out.turrets+1] = {x = e.position.x, y = e.position.y, loaded = loaded}
  end
end
for _, q in pairs(game.connected_players) do
  if q.index ~= P.index and q.force == P.force and q.physical_surface == surf and q.character and seen(q.physical_position) then
    out.friends[#out.friends+1] = {name = q.name, x = q.physical_position.x, y = q.physical_position.y}
  end
end
out.magazines, out.spare, out.selectedSlot = 0, 0, 1
if c then
  out.health = c.health
  local ok, m = pcall(function() return c.max_health end)
  out.maxHealth = ok and m or 250
  local guns, ammo = c.get_inventory(defines.inventory.character_guns), c.get_inventory(defines.inventory.character_ammo)
  local i = c.selected_gun_index or 1
  out.selectedSlot = i
  if guns[i].valid_for_read then out.gun = guns[i].name end
  if ammo[i].valid_for_read then out.ammo, out.magazines = ammo[i].name, ammo[i].count end
  for k = 1, #guns do
    if not out.loadedSlot and guns[k].valid_for_read and ammo[k].valid_for_read then out.loadedSlot = k end
  end
  for _, it in ipairs(c.get_main_inventory().get_contents()) do
    if string.sub(it.name, -8) == 'magazine' then out.spare = out.spare + it.count end
  end
  local armour = c.get_inventory(defines.inventory.character_armor)
  if armour and armour[1].valid_for_read then out.armour = armour[1].name end
end
return helpers.table_to_json(out)`;

/** What is on this player's screen that matters in a fight. Reads only. */
export async function readCombat(b: Bridge, player: string): Promise<Combat> {
  const r = await query(b, COMBAT, { player, maxAlerts: MAX_ALERTS, half: MAX_HALF, close: CROWD_TILES });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []); // an empty Lua table arrives as {}
  const out: Combat = {
    ...r, health: typeof r.health === 'number' ? r.health : null, maxHealth: r.maxHealth ?? 250,
    gun: r.gun ?? null, ammo: r.ammo ?? null, loadedSlot: r.loadedSlot ?? null, armour: r.armour ?? null,
    enemies: list<Enemy>(r.enemies), turrets: list<Turret>(r.turrets), friends: list<Friend>(r.friends), alerts: list<Alert>(r.alerts),
  };
  notePlace(b, out.place); // first: what is noted next belongs to this surface
  noteSeen(b, out);
  noteKinds(b, out);
  noteWorms(b, out.enemies.filter(isWorm).map((e) => ({ ...e.nearest, name: e.name })));
  return out;
}
