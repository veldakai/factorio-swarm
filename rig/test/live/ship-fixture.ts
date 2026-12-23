// Lab fixture for a ship layout (rig/data/platforms): has the hub build it from ghosts and its own stock, books what it does into the
// game's storage, and flies it by schedule. Server console only: test code, never an agent's.
import '../../src/live-guard.ts';
import fs from 'node:fs';
import { loadServer } from '../../src/server.ts';
import { Rcon } from '../../src/rcon.ts';

export type Row = { name: string; x: number; y: number; w?: number; h?: number; direction?: string; recipe?: string; filters?: string[] };
export type Ship = { name: string; tiles: number; hub: Record<string, number>; spares: Record<string, number>; groups: { name: string; rows: Row[] }[] };
export const readShip = (file: string | URL): Ship => JSON.parse(fs.readFileSync(file, 'utf8')) as Ship;

export type Lab = { lua: <T>(code: string) => Promise<T>; close: () => void };
export async function lab(server: string): Promise<Lab> {
  const info = loadServer(server);
  const rcon = await Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword);
  await rcon.lua('rcon.print(1)').catch(() => ''); // the first command of a game only warns
  return {
    close: () => rcon.close(),
    lua: async <T>(code: string): Promise<T> => {
      const text = await rcon.lua("local ok, r = pcall(function() local f = game.forces.player local q for _, x in pairs(f.platforms) do q = x end " + code + " end) rcon.print(helpers.table_to_json{ok = ok, r = r})");
      let out: { ok: boolean; r: T };
      try { out = JSON.parse(text); } catch { throw new Error('lab: ' + text.slice(0, 400)); }
      if (!out.ok) throw new Error('lab: ' + String(out.r).slice(0, 600));
      return out.r;
    },
  };
}

/** What the running game has researched when the ship is built: bullet damage 5, shooting speed 3, no more. */
export const TECHS = ['rocket-silo', 'space-science-pack', 'space-platform-thruster', 'planet-discovery-vulcanus', 'physical-projectile-damage-5', 'weapon-shooting-speed-3', 'advanced-material-processing-2', 'automation-2', 'fast-inserter', 'construction-robotics', 'repair-pack', 'gun-turret', 'solar-energy'];
export const research = (names: string[]) => `
  local function up(n) local t = f.technologies[n] if not t then error('no technology ' .. n) end if t.researched then return end for p in pairs(t.prerequisites) do up(p) end t.researched = true end
  for _, n in ipairs{${names.map((n) => "'" + n + "'").join(', ')}} do up(n) end
  return {turret = f.get_turret_attack_modifier('gun-turret'), bullet = f.get_ammo_damage_modifier('bullet'), speed = f.get_gun_speed_modifier('bullet')}`;

/** A platform over Nauvis with its starter pack and an empty hub; any other is gone. */
export const FRESH = "script.on_event(defines.events.on_space_platform_changed_state, nil) for _, x in pairs(f.platforms) do x.destroy(0) end f.unlock_space_platforms() local n = f.create_space_platform{name = 'Ship', planet = 'nauvis', starter_pack = 'space-platform-starter-pack'} n.apply_starter_pack() n.hub.get_inventory(1).clear() return {index = n.index, tiles = n.surface.count_tiles_filtered{name = 'space-platform-foundation'}}";

const lit = (v: unknown) => '[==[' + JSON.stringify(v) + ']==]';
/** Lays rows as ghosts, recipes and filters in them (the game's own placement rules are asked first); gives back what did not go. */
export const ghosts = (rows: Row[]) => `
  local dirs, bad = {north = 0, east = 4, south = 8, west = 12}, {}
  for _, r in ipairs(helpers.json_to_table(${lit(rows)})) do
    local what = r.name .. ' ' .. r.x .. ',' .. r.y
    if r.name == 'space-platform-foundation' then
      for x = r.x, r.x + (r.w or 1) - 1 do for y = r.y, r.y + (r.h or 1) - 1 do
        if not q.surface.create_entity{name = 'tile-ghost', inner_name = r.name, position = {x + 0.5, y + 0.5}, force = f} then bad[#bad + 1] = 'no ghost of ' .. r.name .. ' ' .. x .. ',' .. y end
      end end
    else
      local at = {name = r.name, position = {r.x, r.y}, direction = dirs[r.direction or 'north'], force = f, build_check_type = defines.build_check_type.manual}
      if not q.surface.can_place_entity(at) then bad[#bad + 1] = what .. ' may not stand there' end
      local e = q.surface.create_entity{name = 'entity-ghost', inner_name = r.name, position = at.position, direction = at.direction, force = f}
      if not e then bad[#bad + 1] = 'no ghost of ' .. what else
        if r.recipe then e.set_recipe(r.recipe) end
        if r.filters then e.use_filters = true e.inserter_filter_mode = 'whitelist' for i, n in ipairs(r.filters) do e.set_filter(i, n) end end
      end
    end
  end
  return {bad = bad}`;
/** Ghosts still open, by name and place; empty when the hub has built them all. */
export const OPEN = `local open = {} for _, e in ipairs(q.surface.find_entities_filtered{name = {'tile-ghost', 'entity-ghost'}}) do open[#open + 1] = e.ghost_name .. ' ' .. e.position.x .. ',' .. e.position.y end return {open = open}`;
/** What of the rows does not stand as written: missing, turned, another recipe or filter. */
export const wrong = (rows: Row[]) => `
  local dirs, bad = {north = 0, east = 4, south = 8, west = 12}, {}
  for _, r in ipairs(helpers.json_to_table(${lit(rows)})) do
    local what = r.name .. ' ' .. r.x .. ',' .. r.y
    if r.name == 'space-platform-foundation' then
      local n = q.surface.count_tiles_filtered{name = r.name, area = {{r.x, r.y}, {r.x + (r.w or 1), r.y + (r.h or 1)}}}
      if n ~= (r.w or 1) * (r.h or 1) then bad[#bad + 1] = what .. ' has ' .. n .. ' tiles' end
    else
      local e = q.surface.find_entity(r.name, {r.x, r.y})
      if not e or e.position.x ~= r.x or e.position.y ~= r.y then bad[#bad + 1] = what .. ' is missing' else
        if r.direction and e.direction ~= dirs[r.direction] then bad[#bad + 1] = what .. ' faces ' .. e.direction end
        local recipe = e.type == 'assembling-machine' and e.get_recipe() if r.recipe and (not recipe or recipe.name ~= r.recipe) then bad[#bad + 1] = what .. ' has another recipe' end
        for i, n in ipairs(r.filters or {}) do local v = e.get_filter(i) v = v and v.name if v and type(v) ~= 'string' then v = v.name end if v ~= n or not e.use_filters then bad[#bad + 1] = what .. ' has filter ' .. tostring(v) end end
      end
    end
  end
  return {bad = bad}`;
const list = (v: string[] | Record<string, never>): string[] => (Array.isArray(v) ? v : []); // an empty Lua table arrives as {}
/** Builds rows as the game does for a player: ghosts first, then the parts into the hub, then waits until the hub has built every ghost. */
export async function build(lab: Lab, rows: Row[], limitMs = 180_000): Promise<{ seconds: number; bad: string[] }> {
  const began = Date.now(), stock: Record<string, number> = {};
  for (const r of rows) stock[r.name] = (stock[r.name] ?? 0) + (r.w ?? 1) * (r.h ?? 1);
  const refused = list((await lab.lua<{ bad: string[] }>(ghosts(rows))).bad);
  if (refused.length) return { seconds: 0, bad: refused };
  await lab.lua(fill(stock)); // after the ghosts: they have their filters before any part is there
  for (;;) {
    const open = list((await lab.lua<{ open: string[] }>(OPEN)).open);
    if (!open.length) break;
    if (Date.now() - began > limitMs) return { seconds: Math.round((Date.now() - began) / 1000), bad: open.map((o) => 'ghost still open: ' + o) };
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { seconds: Math.round((Date.now() - began) / 1000), bad: list((await lab.lua<{ bad: string[] }>(wrong(rows))).bad) };
}
export const fill = (stock: Record<string, number>) => Object.entries(stock).map(([n, c]) => "q.hub.insert{name = '" + n + "', count = " + c + "} ").join('') + 'return q.hub.get_inventory(1).get_contents()';

/** Books the flight into storage.ship: a snapshot at every change of state, what died, what was damaged, top speed. */
export const WATCH = `
  local B = {marks = {}, dead = {}, lost = {}, first = {}, dry = {}, dim = 0, looks = 0, hurt = 0, top = 0, low = 999, chunks = 0}
  storage.ship = B
  function ship_snap(q)
    local s = q.surface local r = {tick = game.tick, state = q.state, at = q.space_location and q.space_location.name or nil, fuel = 0, oxidizer = 0, water = 0, magazines = 0, tiles = s.count_tiles_filtered{name = 'space-platform-foundation'}, hurt_tiles = #q.damaged_tiles}
    for _, e in ipairs(s.find_entities_filtered{type = {'storage-tank', 'pipe', 'thruster', 'assembling-machine'}}) do for n, a in pairs(e.get_fluid_contents()) do
      if n == 'thruster-fuel' then r.fuel = r.fuel + a elseif n == 'thruster-oxidizer' then r.oxidizer = r.oxidizer + a elseif n == 'water' then r.water = r.water + a end end end
    r.hub = q.hub.get_item_count('firearm-magazine') r.magazines = r.hub r.turrets = {} r.belt = 0
    for _, e in ipairs(s.find_entities_filtered{name = 'gun-turret'}) do local n = e.get_item_count('firearm-magazine') r.turrets[#r.turrets + 1] = n r.magazines = r.magazines + n end
    for _, e in ipairs(s.find_entities_filtered{type = {'transport-belt', 'underground-belt'}}) do for l = 1, e.get_max_transport_line_index() do r.belt = r.belt + e.get_transport_line(l).get_item_count('firearm-magazine') end end
    r.magazines = r.magazines + r.belt
    local st, ft = f_ship.get_item_production_statistics(s), f_ship.get_fluid_production_statistics(s)
    r.made = st.get_input_count('firearm-magazine') r.used = st.get_output_count('firearm-magazine')
    r.fuel_made = ft.get_input_count('thruster-fuel') r.fuel_used = ft.get_output_count('thruster-fuel') r.oxidizer_made = ft.get_input_count('thruster-oxidizer') r.oxidizer_used = ft.get_output_count('thruster-oxidizer')
    r.hurt = B.hurt r.top = B.top r.low = B.low r.dead = {} for n, c in pairs(B.dead) do r.dead[n] = c end r.lost = {} for n, c in pairs(B.lost) do r.lost[n] = c end
    return r
  end
  f_ship = f
  script.on_event(defines.events.on_space_platform_changed_state, function(e) if e.platform.valid and e.platform.hub then B.marks[#B.marks + 1] = ship_snap(e.platform) B.top = 0 B.low = 999 end end)
  script.on_event(defines.events.on_entity_died, function(e) if e.entity.surface.platform then local mine = e.entity.force == f if mine and #B.first < 25 then B.first[#B.first + 1] = e.entity.name .. ' ' .. e.entity.position.x .. ',' .. e.entity.position.y .. ' ' .. game.tick .. ' ' .. (e.cause and e.cause.name or '') end local t = mine and B.lost or B.dead t[e.entity.name] = (t[e.entity.name] or 0) + 1 end end)
  script.on_event(defines.events.on_entity_damaged, function(e) if e.entity.force == f and e.entity.surface.platform then B.hurt = B.hurt + e.final_damage_amount end end)
  script.on_nth_tick(30, function() for _, q in pairs(f.platforms) do if q.hub then
    if q.speed * 60 > B.top then B.top = q.speed * 60 end
    B.looks = B.looks + 1 for _, t in ipairs(q.surface.find_entities_filtered{name = 'chemical-plant', limit = 1}) do if t.energy < 0.6 * t.electric_buffer_size then B.dim = B.dim + 1 end end
    for _, t in ipairs(q.surface.find_entities_filtered{name = 'gun-turret'}) do local n = t.get_item_count('firearm-magazine') if n < B.low then B.low = n end if n < 5 then local k = t.position.x .. ',' .. t.position.y B.dry[k] = (B.dry[k] or 0) + (n == 0 and 100 or 1) end end end end end)
  return 1`;

/** What every machine does now, what lies on the belts, and the fluids of each network. */
export const STATUS = `
  local names = {} for n, v in pairs(defines.entity_status) do names[v] = n end
  local r = {snap = ship_snap(q), machines = {}, belts = {}, junk = {}, speed = q.speed * 60, weight = q.weight, caught = {}, tanks = {}, pipes = {}}
  for _, e in ipairs(q.surface.find_entities_filtered{force = f}) do
    local k = e.name .. ' ' .. e.position.x .. ',' .. e.position.y
    if e.type ~= 'transport-belt' and e.type ~= 'underground-belt' and e.type ~= 'pipe' and e.type ~= 'solar-panel' then r.machines[k] = (names[e.status] or '-') .. ((e.type == 'assembling-machine' or e.type == 'furnace') and ' ' .. e.products_finished or '') end
    if e.type == 'storage-tank' then for n, a in pairs(e.get_fluid_contents()) do r.tanks[k] = n .. ' ' .. math.floor(a) end end
    if e.type == 'pipe' then for n, a in pairs(e.get_fluid_contents()) do r.pipes[n] = (r.pipes[n] or 0) + 1 end end
    if e.type == 'transport-belt' or e.type == 'underground-belt' then
      local ammo = (e.position.x > 5 and e.position.x < 9) or e.position.y == -5.5 or e.position.x == -13.5
      for l = 1, e.get_max_transport_line_index() do for _, i in ipairs(e.get_transport_line(l).get_contents()) do
        local b = ammo and 'ammo' or 'chunks' r.belts[b] = r.belts[b] or {} r.belts[b][i.name] = (r.belts[b][i.name] or 0) + i.count end end
    end
  end
  local st = f.get_item_production_statistics(q.surface)
  for n, c in pairs(st.input_counts) do r.caught[n] = c end r.spent = {} for n, c in pairs(st.output_counts) do r.spent[n] = c end
  r.fmade = f.get_fluid_production_statistics(q.surface).input_counts r.fspent = f.get_fluid_production_statistics(q.surface).output_counts
  local g = q.surface.find_entity('gun-turret', {-4, -8})
  r.dead = storage.ship.dead r.lost = storage.ship.lost r.marks = #storage.ship.marks return r`;

/** Magazines the hub holds before the ship leaves Nauvis; the ship makes them itself. */
export const DEPART = 900;
/** Nauvis until the hub holds enough magazines, Vulcanus for a number of seconds, and round again; automatic at once. */
export const fly = (speed: number, over = 10, magazines = DEPART) => `q.schedule = {current = 1, records = {
  {station = 'nauvis', wait_conditions = {{type = 'item_count', condition = {first_signal = {type = 'item', name = 'firearm-magazine'}, comparator = '>', constant = ${magazines}}}}},
  {station = 'vulcanus', wait_conditions = {{type = 'time', ticks = ${over * 60}}}}}}
  q.paused = false game.speed = ${speed} return 1`;

export type Mark = { tick: number; state: number; at?: string; fuel: number; oxidizer: number; magazines: number; hub: number; made: number; used: number; fuel_used: number; oxidizer_used: number; hurt: number; top: number; low: number; tiles: number; dead: Record<string, number>; lost: Record<string, number> };
export type Leg = { what: string; seconds: number; top: number; fuel: number; oxidizer: number; magazines: number; made: number; hubLeft: number; asteroids: number; hurt: number; lost: number; lowestTurret: number };
const total = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);
/** The stretches between two changes of state: flights and stays. */
export function legs(marks: Mark[]): Leg[] {
  return marks.slice(1).flatMap((m, i) => {
    const p = marks[i];
    if (m.tick - p.tick < 60) return [];
    return [{
      what: p.at ? 'over ' + p.at : 'to ' + m.at, seconds: Math.round((m.tick - p.tick) / 60), top: p.at ? 0 : Math.round(m.top), fuel: Math.round(m.fuel_used - p.fuel_used), oxidizer: Math.round(m.oxidizer_used - p.oxidizer_used),
      magazines: m.used - p.used, made: m.made - p.made, hubLeft: m.hub, asteroids: total(m.dead) - total(p.dead), hurt: Math.round(m.hurt - p.hurt), lost: total(m.lost) - total(p.lost), lowestTurret: m.low,
    }];
  });
}
