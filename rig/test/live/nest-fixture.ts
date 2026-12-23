// Fixture for the clear_nest live tests: the character armed for the job and a nest 55 tiles east (RCON, tests only).
import '../../src/live-guard.ts';
import { arena } from './fixture.ts';

type Truth = (lua: string) => Promise<any>;

export const clean = (truth: Truth) => truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 160, force = 'enemy'}) do e.destroy() end
  for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 160, name = {'gun-turret', 'small-worm-corpse'}}) do e.destroy() end
  return true`);

/** The character armed for the job, a nest 50 tiles east with some biters. Returns the nest's centre. */
export async function setup(truth: Truth, spawners: number, worms: number, turrets = 6, ammo = 120, big: { biters?: number; medium?: number; research?: boolean; evolution?: number; distance?: number; spread?: number; base?: number } = {}): Promise<{ x: number; y: number }> {
  await arena(truth);
  await clean(truth);
  return truth(`for _, t in pairs(P.force.technologies) do t.researched = false end P.force.reset_technology_effects() P.force.character_health_bonus = 0 P.character_health_bonus = 0
    game.forces.enemy.set_evolution_factor(${big.evolution ?? 0.04}, P.surface)
    if ${big.research ? 'true' : 'false'} then for _, n in ipairs{'gun-turret', 'military', 'military-2', 'physical-projectile-damage-1', 'physical-projectile-damage-2', 'weapon-shooting-speed-1'} do P.force.technologies[n].researched = true end end
    local s, c = P.surface, P.character
    c.health = c.max_health
    for _, i in ipairs{defines.inventory.character_guns, defines.inventory.character_ammo} do c.get_inventory(i).clear() end
    c.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'submachine-gun', count = 1}
    c.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = 'firearm-magazine', count = 10}
    c.get_inventory(defines.inventory.character_armor)[1].set_stack{name = 'light-armor', count = 1} -- bare it does not go at more than one spawner
    if ${turrets} > 0 then P.insert{name = 'gun-turret', count = ${turrets}} end
    if ${ammo} > 10 then P.insert{name = 'firearm-magazine', count = ${ammo - 10}} end
    local x, y = math.floor(P.position.x) + ${big.distance ?? 55}, math.floor(P.position.y)
    local west = ${Math.max(60, (big.distance ?? 55) + 16)}
    s.request_to_generate_chunks({x, y}, 3) s.force_generate_chunk_requests()
    P.force.chart(s, {{x - 100, y - 64}, {x + 64, y + 64}})
    for _, e in ipairs(s.find_entities_filtered{area = {{x - west, y - 24}, {x + 24, y + 24}}, type = {'tree', 'simple-entity', 'cliff', 'unit', 'turret', 'unit-spawner'}}) do e.destroy() end
    local tiles = {} for dx = -west, 24 do for dy = -24, 24 do tiles[#tiles+1] = {name = 'grass-1', position = {x + dx, y + dy}} end end
    s.set_tiles(tiles)
    local function put(name, at) local q = s.find_non_colliding_position(name, at, 12, 0.5) return s.create_entity{name = name, position = q, force = 'enemy'} end
    local sp = {{4, -4}, {4, 5}, {11, -2}, {11, 7}, {-1, 10}, {12, -10}, {-2, -12}}
    local wm = {{-3, -3}, {-3, 4}, {3, 0}, {3, -10}, {9, 13}}
    for i = 1, ${spawners} do put('biter-spawner', {x + sp[i][1], y + sp[i][2]}) end
    for i = 1, ${worms} do put('small-worm-turret', {x + wm[i][1], y + wm[i][2]}) end
    local count, spread = ${big.biters ?? 6}, ${big.spread ?? 0}
    for i = 1, count do
      local a = i * 2.4 local r = 3 + (i % 8)
      local towards = spread * ((i * 0.618) % 1) -- part of the way back to the body
      put(i <= ${big.medium ?? 0} and 'medium-biter' or 'small-biter', {x + 4 - towards + math.cos(a) * r, y + math.sin(a) * r})
    end
    for i = 1, ${big.base ?? 0} do -- a loaded group just behind the body
      local t = s.create_entity{name = 'gun-turret', position = {math.floor(P.position.x) - 4 - 4 * (i % 2), math.floor(P.position.y) - 8 + 4 * math.floor((i - 1) / 2)}, force = P.force}
      t.insert{name = 'firearm-magazine', count = 50}
    end
    return {x = x, y = y}`);
}
