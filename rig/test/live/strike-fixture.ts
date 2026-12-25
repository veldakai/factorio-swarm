// Fixture for the laser_strike live test (RCON, tests only): a surface of its own with a nest, a base 48 tiles west of its nearest worm
// (roboport, robots, chest, power), and nobody near. Everything of the base can be left out or made short, for the refusals.
import '../../src/live-guard.ts';

type Truth = (lua: string) => Promise<any>;
export type Nest = { spawners: number; worms: Record<string, number>; units?: Record<string, number> };
/** As in the owner's game on 2026-12-25: the southern nest that fell, the northern one that did not. */
export const SOUTH: Nest = { spawners: 5, worms: { 'big-worm-turret': 2, 'medium-worm-turret': 4 }, units: { 'big-biter': 5, 'big-spitter': 5 } };
export const NORTH: Nest = { spawners: 13, worms: { 'big-worm-turret': 4, 'medium-worm-turret': 8 }, units: { 'big-biter': 11, 'big-spitter': 15 } };
export type Base = { robots?: number; lasers?: number; poles?: number; substations?: number; packs?: number; /** Megawatts the network can make. */ power?: number; port?: boolean; /** Laser research: levels of damage and of shooting speed; [4, 3] is 3.36 times. */ research?: [number, number]; /** Water between base and nest, wider than a wire. */ moat?: boolean };

/** Lua that gives the network one source of so many megawatts that runs day and night, as steam does (s: the surface). */
export const powerIs = (mw: number): string => `for _, e in ipairs(s.find_entities_filtered{name = 'electric-energy-interface'}) do e.destroy() end
    local gen = s.create_entity{name = 'electric-energy-interface', position = {-72, -10}, force = P.force}
    gen.electric_interface_mode = defines.electric_interface_mode.primary_output gen.power_usage = 0 gen.electric_buffer_size = ${mw} * 1e6 / 60 gen.power_production = ${mw} * 1e6 / 60`;
/** The nearest worm of every nest stands at 0, 0: the others lie east of it. */
export async function strikeGround(truth: Truth, name: string, nest: Nest, base: Base = {}): Promise<void> {
  const b = { robots: 60, lasers: 60, poles: 100, substations: 0, packs: 100, power: 200, port: true, research: [0, 0], moat: false, ...base };
  await truth(`local old = game.surfaces['${name}'] if old then P.teleport({0, 0}, 'nauvis') game.delete_surface(old) end return true`);
  await new Promise((r) => setTimeout(r, 1000));
  await truth(`P.opened = nil P.clear_cursor()
    local s, f = game.create_surface('${name}', {seed = 1, autoplace_controls = {}, default_enable_all_autoplace_controls = false}), P.force
    s.always_day = true
    s.request_to_generate_chunks({0, 0}, 6) s.force_generate_chunk_requests()
    local box = {{-180, -120}, {120, 120}}
    for _, e in ipairs(s.find_entities_filtered{area = box}) do if e.type ~= 'character' then e.destroy() end end
    local t = {} for x = -180, 119 do for y = -120, 119 do t[#t + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(t)
    for _, n in ipairs{'laser-turret', 'medium-electric-pole', 'electric-energy-distribution-2', 'construction-robotics', 'logistic-robotics', 'military', 'laser', 'repair-pack'} do local q = f.technologies[n] if q then q.researched = true end end
    f.technologies['electric-energy-distribution-1'].researched = true
    for _, n in ipairs{'laser-turret', 'medium-electric-pole', 'substation', 'roboport', 'repair-pack', 'radar'} do if f.recipes[n] then f.recipes[n].enabled = true end end
    for i = 1, 6 do f.technologies['laser-weapons-damage-' .. i].researched = i <= ${b.research[0]} f.technologies['laser-shooting-speed-' .. i].researched = i <= ${b.research[1]} end
    if ${b.moat} then local w = {} for x = -42, -31 do for y = -120, 119 do w[#w + 1] = {name = 'water', position = {x, y}} end end s.set_tiles(w) end
    game.forces.enemy.set_evolution_factor(0.8, s)
    game.map_settings.enemy_expansion.enabled = false
    for i = 1, 2 do f.technologies['worker-robots-speed-' .. i].researched = true end -- the owner's robots flew 50 tiles in under 12 s
    P.teleport({-150, 0}, s)
    P.character.get_inventory(defines.inventory.character_armor)[1].set_stack{name = 'heavy-armor', count = 1}
    return true`);
  await truth(`local s, f = P.surface, P.force
    local function put(n, x, y, force) return assert(s.create_entity{name = n, position = {x, y}, force = force or f, raise_built = true}, n) end
    ${powerIs(b.power)}
    put('medium-electric-pole', -69.5, -8.5)
    put('medium-electric-pole', -61.5, -6.5) put('medium-electric-pole', -61.5, 0.5) put('medium-electric-pole', -61.5, 6.5) put('medium-electric-pole', -53.5, -3.5) put('medium-electric-pole', -53.5, 3.5) put('medium-electric-pole', -46.5, -5.5) put('medium-electric-pole', -46.5, 5.5)
    if ${b.port} then
      local port = put('roboport', -50, 0) port.energy = 1e8
      port.insert{name = 'construction-robot', count = math.max(1, ${b.robots})}
      local c = put('passive-provider-chest', -56.5, 0.5)
      for n, k in pairs{['laser-turret'] = ${b.lasers}, ['medium-electric-pole'] = ${b.poles}, substation = ${b.substations}, ['repair-pack'] = ${b.packs}} do if k > 0 then c.insert{name = n, count = k} end end
      put('storage-chest', -56.5, 3.5)
    end
    local spots, n = {}, 0
    local worms = {${Object.entries(nest.worms).flatMap(([k, c]) => Array(c).fill(`'${k}'`)).join(', ')}}
    for i, w in ipairs(worms) do
      local x, y = 0, 0 if i > 1 then x = 3 + (i * 7) % 24 y = ((i % 2 == 0) and 1 or -1) * (4 + (i * 5) % 22) end
      put(w, x, y, 'enemy')
    end
    for i = 1, ${nest.spawners} do
      local at = s.find_non_colliding_position('biter-spawner', {8 + (i * 9) % 26, ((i * 11) % 44) - 22}, 20, 1)
      put(i % 3 == 0 and 'spitter-spawner' or 'biter-spawner', at.x, at.y, 'enemy')
    end
    for u, k in pairs{${Object.entries(nest.units ?? {}).map(([k, c]) => `['${k}'] = ${c}`).join(', ')}} do for i = 1, k do
      local at = s.find_non_colliding_position(u, {10 + (i * 5) % 20, ((i * 13) % 30) - 15}, 20, 0.5)
      if at then put(u, at.x, at.y, 'enemy') end
    end end
    f.chart(s, {{-180, -120}, {120, 120}})
    return true`);
  await new Promise((r) => setTimeout(r, 10_000)); // new land answers input late for a while; chunks charted, robots in the port, the network has power
}
