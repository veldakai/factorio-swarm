// Lab only: what a flight of a platform to Gleba and back costs. Flies it by schedule on a server of a copy of a save.
// Usage: FSWARM_LIVE=1 node rig/lab/gleba-leg.ts SERVER [probe | fly | read]
import { lab } from '../test/live/ship-fixture.ts';

const [server, mode = 'probe'] = process.argv.slice(2);
if (!server || server === 'first') throw new Error('give a lab server of your own');
const l = await lab(server);
const SHIP = "local q for _, x in pairs(f.platforms) do if x.name == 'Nirahiel' then q = x end end if not q then error('no Nirahiel') end ";
const probe = () => l.lua(SHIP + `local s = q.surface local turrets = {} for _, e in ipairs(s.find_entities_filtered{name = 'gun-turret'}) do turrets[#turrets + 1] = e.get_item_count('firearm-magazine') end
  local hub = {} for _, c in ipairs(q.hub.get_inventory(1).get_contents()) do hub[c.name] = (hub[c.name] or 0) + c.count end
  local fl = {} for _, e in ipairs(s.find_entities_filtered{type = {'storage-tank', 'thruster'}}) do for n, a in pairs(e.get_fluid_contents()) do fl[n] = (fl[n] or 0) + math.floor(a) end end
  local silo = {} for n, x in pairs(game.surfaces) do if not x.platform then silo[n] = x.count_entities_filtered{name = 'rocket-silo', force = f} end end
  return {name = q.name, state = q.state, at = q.space_location and q.space_location.name, schedule = q.schedule, paused = q.paused, hub = hub, turrets = turrets, fluids = fl, silo = silo, tiles = s.count_tiles_filtered{name = 'space-platform-foundation'},
    hurt = #s.find_entities_filtered{force = f, type = {'gun-turret', 'thruster', 'storage-tank'}}, gleba = f.is_space_location_unlocked('gleba'), bullet = f.get_ammo_damage_modifier('bullet'), speed = f.get_gun_speed_modifier('bullet'), tick = game.tick}`);
console.log(JSON.stringify(await probe()));

// Books a snapshot at every change of the platform's location, and every hit on it. Holds the game after the trips.
const WATCH = SHIP + `local B = {marks = {}, hurt = {}, hits = 0, died = {}, last = 'start'} storage.leg = B
  local function mine(e) return e.entity.surface == q.surface end
  script.on_event(defines.events.on_entity_damaged, function(e) if mine(e) and e.entity.force == f then B.hits = B.hits + 1 B.hurt[e.entity.name] = (B.hurt[e.entity.name] or 0) + e.final_damage_amount end end)
  script.on_event(defines.events.on_entity_died, function(e) if mine(e) then local k = (e.entity.force == f and '' or 'other ') .. e.entity.name B.died[k] = (B.died[k] or 0) + 1 end end)
  local function snap()
    local s = q.surface local at = q.space_location and q.space_location.name or 'way'
    local r = {tick = game.tick, at = at, hub = q.hub.get_item_count('firearm-magazine'), turrets = 0, belt = 0, fuel = 0, oxidizer = 0, repair = q.hub.get_item_count('repair-pack'), tiles = s.count_tiles_filtered{name = 'space-platform-foundation'}, hurt_tiles = #q.damaged_tiles, unwell = 0, entities = #s.find_entities_filtered{force = f}, hits = B.hits, hurt = {}, died = {}}
    for _, e in ipairs(s.find_entities_filtered{name = 'gun-turret'}) do r.turrets = r.turrets + e.get_item_count('firearm-magazine') end
    for _, e in ipairs(s.find_entities_filtered{type = 'transport-belt'}) do for l = 1, e.get_max_transport_line_index() do r.belt = r.belt + e.get_transport_line(l).get_item_count('firearm-magazine') end end
    for _, e in ipairs(s.find_entities_filtered{type = {'storage-tank', 'thruster'}}) do for n, a in pairs(e.get_fluid_contents()) do if n == 'thruster-fuel' then r.fuel = r.fuel + a elseif n == 'thruster-oxidizer' then r.oxidizer = r.oxidizer + a end end end
    for _, e in ipairs(s.find_entities_filtered{force = f}) do if e.health and e.health < e.max_health then r.unwell = r.unwell + 1 end end
    local st, ft = f.get_item_production_statistics(s), f.get_fluid_production_statistics(s)
    r.used = st.get_output_count('firearm-magazine') r.made = st.get_input_count('firearm-magazine') r.repair_used = st.get_output_count('repair-pack')
    r.fuel_used = ft.get_output_count('thruster-fuel') r.oxidizer_used = ft.get_output_count('thruster-oxidizer')
    for n, v in pairs(B.hurt) do r.hurt[n] = math.floor(v) end for n, v in pairs(B.died) do r.died[n] = v end
    return r
  end
  script.on_nth_tick(30, function()
    local at = q.space_location and q.space_location.name or 'way'
    if at == B.last then return end
    B.last = at B.marks[#B.marks + 1] = snap()
    local home = 0 for _, m in ipairs(B.marks) do if m.at == 'nauvis' then home = home + 1 end end
    if home >= 4 then game.tick_paused = true end
  end)
  q.schedule = {current = 2, records = {{station = 'nauvis', wait_conditions = {{type = 'time', ticks = 300 * 60}}}, {station = 'gleba', wait_conditions = {{type = 'time', ticks = 300 * 60}}}}}
  q.paused = false game.speed = 8 return {platforms = table_size(f.platforms)}`;

type Mark = { tick: number; at: string; hub: number; turrets: number; belt: number; fuel: number; oxidizer: number; repair: number; repair_used: number; tiles: number; hurt_tiles: number; unwell: number; entities: number; hits: number; hurt: Record<string, number>; died: Record<string, number>; used: number; made: number; fuel_used: number; oxidizer_used: number };
if (mode === 'fly') console.log('watch', JSON.stringify(await l.lua(WATCH)));
if (mode === 'fly' || mode === 'read') {
  for (const end = Date.now() + Number(process.env.WAIT_MS ?? 500_000); ;) {
    const r = await l.lua<{ marks: Mark[]; still: boolean; tick: number; state: unknown }>(SHIP + 'return {marks = storage.leg.marks, still = game.tick_paused, tick = game.tick, state = q.space_location and q.space_location.name or q.distance}');
    const marks = Array.isArray(r.marks) ? r.marks : [];
    if (r.still || Date.now() > end) {
      for (let i = 1; i < marks.length; i++) {
        const p = marks[i - 1], m = marks[i];
        console.log(JSON.stringify({ what: p.at === 'way' ? 'to ' + m.at : 'over ' + p.at, s: Math.round((m.tick - p.tick) / 60), used: m.used - p.used, made: m.made - p.made, mags: [p.hub + p.turrets + p.belt, m.hub + m.turrets + m.belt], turrets: m.turrets, fuel: Math.round(m.fuel_used - p.fuel_used), oxidizer: Math.round(m.oxidizer_used - p.oxidizer_used), tanks: [Math.round(m.fuel), Math.round(m.oxidizer)], hits: m.hits - p.hits, hurt: m.hurt, died: m.died, unwell: m.unwell, entities: m.entities, tiles: m.tiles, hurtTiles: m.hurt_tiles, repair: m.repair, repairUsed: m.repair_used - p.repair_used }));
      }
      console.log('still', r.still, 'marks', marks.length, 'tick', r.tick, JSON.stringify(r.state));
      break;
    }
    await new Promise((x) => setTimeout(x, 3000));
  }
}
l.close();
