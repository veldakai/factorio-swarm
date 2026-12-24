-- Lab fight for nest-large.ts: a nest, a block of gun turrets and one to three tanks driven by script.
-- Runs on a headless server with nobody connected (RCON, lab only). Never loaded by agent code.
LAB = {}
local ENEMY_BUILT = {'unit-spawner', 'turret'}
local function dist(a, b) local dx, dy = a.x - b.x, a.y - b.y return math.sqrt(dx * dx + dy * dy) end

function LAB.research()
  local f = game.forces.player
  for _, t in pairs(f.technologies) do t.researched = false end
  f.reset_technology_effects()
  for name, levels in pairs{['physical-projectile-damage'] = 5, ['weapon-shooting-speed'] = 4, ['refined-flammables'] = 2,
      ['stronger-explosives'] = 1, military = 3} do
    for i = 1, levels do
      local t = f.technologies[i == 1 and f.technologies[name] and name or name .. '-' .. i]
      if t then t.researched = true end
    end
  end
  for _, n in ipairs{'tank', 'gun-turret'} do if f.technologies[n] then f.technologies[n].researched = true end end
  return {gun = f.get_ammo_damage_modifier('bullet'), shell = f.get_ammo_damage_modifier('cannon-shell'),
    speed = f.get_gun_speed_modifier('bullet')}
end

local function ground()
  local s = game.surfaces[1]
  if not LAB.ready then
    s.request_to_generate_chunks({0, 0}, 8) s.force_generate_chunk_requests()
    local tiles = {}
    for x = -160, 100 do for y = -90, 90 do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end
    s.set_tiles(tiles)
    game.map_settings.enemy_expansion.enabled = false
    game.map_settings.enemy_evolution.enabled = false
    LAB.ready = true
  end
  for _, e in pairs(s.find_entities_filtered{}) do if e.valid then e.destroy() end end
  s.destroy_decoratives{}
  return s
end

local function place_turret(st, x, y)
  local t = st.s.create_entity{name = 'gun-turret', position = {x, y}, force = 'player'}
  t.insert{name = 'piercing-rounds-magazine', count = 20}
  st.turrets[#st.turrets + 1] = t
  st.mags_loaded = st.mags_loaded + 20
end

local function place_block(st, front)
  if st.cfg.spots then -- tank_nest's places, round a middle 'columns' tiles behind the front
    for _, p in ipairs(st.cfg.spots) do place_turret(st, front - st.cfg.columns + p.x, p.y) end
    st.placed = st.placed + #st.cfg.spots
    st.front = front
    return
  end
  local rows = st.cfg.turrets / st.cfg.columns
  for c = 0, st.cfg.columns - 1 do
    for r = 0, rows - 1 do
      local y = 2 * r - rows + 1
      y = y + (y < 0 and -3 or 3) -- a lane 6 wide through the middle, where the tank waits
      place_turret(st, front - 1 - 2 * c, y)
    end
  end
  st.placed = st.placed + st.cfg.turrets
  st.front = front
end

local function lift_block(st)
  for _, t in ipairs(st.turrets) do
    if t.valid then
      st.mags_back = st.mags_back + t.get_item_count('piercing-rounds-magazine')
      t.destroy()
    else
      st.lost = st.lost + 1
    end
  end
  st.turrets = {}
end

-- Tanks wait in the lane, one behind the other. The way back goes to the mouth of the lane first.
local function waiting_point(st, i)
  return {x = st.front + 1 - (st.cfg.back or 0) - (i - 1) * 6, y = 0}
end

local function way_back(st, i, p)
  local w = waiting_point(st, i)
  if p.x > st.front + 14 or (math.abs(p.y) > 2 and p.x > st.front - 2 * st.cfg.columns) then return {x = st.front + 11, y = 0}, 4 end
  if p.x > st.front - 2 * st.cfg.columns - 2 and st.cfg.back then return {x = st.front - 2 * st.cfg.columns - 6, y = 0}, 2 end
  return w, 1.5
end

function LAB.start(cfg)
  script.on_nth_tick(12, nil)
  local s = ground()
  game.forces.enemy.set_evolution_factor(cfg.evolution, s)
  local st = {cfg = cfg, s = s, turrets = {}, tanks = {}, mags_loaded = 0, mags_back = 0, placed = 0, lost = 0,
    shells = 0, mags_tank = 0, healed = 0, wait_ticks = 0, extra = 0, moves = 0, deaths = 0, tanks_lost = 0, low = 1,
    robots = 0, log = {}, stuck = {}}
  LAB.st = st
  local nearest = 1e9
  for _, e in ipairs(cfg.nest) do
    local x = s.create_entity{name = e.name, position = {e.x, e.y}, force = 'enemy'}
    nearest = math.min(nearest, x.position.x)
  end
  for _, u in ipairs(cfg.units) do
    local p = s.find_non_colliding_position(u.name, {u.x, u.y}, 20, 0.5)
    if p then s.create_entity{name = u.name, position = p, force = 'enemy'} end
  end
  st.units_start = s.count_entities_filtered{type = 'unit', force = 'enemy'}
  local front = math.floor(nearest - cfg.distance)
  place_block(st, front)
  st.extra = cfg.turrets * cfg.place_s * 60 / cfg.tanks
  for i = 1, cfg.tanks do
    local at = waiting_point(st, i)
    st.tanks[i] = {}
    st.front = front
    local tank = s.create_entity{name = 'tank', position = {at.x, at.y}, force = 'player', direction = defines.direction.east}
    tank.orientation = 0.25
    tank.get_fuel_inventory().insert{name = 'solid-fuel', count = 50}
    local ammo = tank.get_inventory(defines.inventory.car_ammo)
    ammo[1].set_stack{name = cfg.shell, count = 100}
    ammo[2].set_stack{name = 'piercing-rounds-magazine', count = 100}
    local c = s.create_entity{name = 'character', position = {at.x, at.y + 3}, force = 'player'}
    c.get_inventory(defines.inventory.character_armor).insert{name = 'heavy-armor'}
    tank.set_driver(c)
    local t = st.tanks[i]
    t.tank, t.char, t.turn, t.mode, t.shells, t.mags, t.health = tank, c, i % 2 == 1 and 1 or -1, 'attack', 100, 100, 1
  end
  st.t0 = game.tick
  game.speed = cfg.speed or 20 -- the owner's Mac: no more of it than needed
  script.on_nth_tick(12, function()
    local ok, err = pcall(LAB.step) -- an error in an event handler would end the server
    if not ok then script.on_nth_tick(12, nil) game.speed = 1 st.done = {end_ = 'lua error: ' .. tostring(err)} end
  end)
  return {front = front, units = st.units_start}
end

local function finish(why)
  local st = LAB.st
  script.on_nth_tick(12, nil)
  game.speed = 1
  local turret_mags, hurt = 0, 0
  for _, t in ipairs(st.turrets) do
    if t.valid then
      turret_mags = turret_mags + t.get_item_count('piercing-rounds-magazine')
      hurt = hurt + (t.max_health - t.health)
    else
      st.lost = st.lost + 1
    end
  end
  local lowest_left = 1
  for _, t in ipairs(st.tanks) do
    st.shells = st.shells + (t.used_shells or 0)
    st.mags_tank = st.mags_tank + (t.used_mags or 0)
  end
  st.done = {end_ = why, cleared = why == 'cleared', seconds = math.floor((game.tick - st.t0 + st.extra) / 60),
    fight_s = math.floor((game.tick - st.t0) / 60), shells = st.shells, mags_tank = st.mags_tank,
    mags_turret = st.mags_loaded - st.mags_back - turret_mags, lost = st.lost, tanks_lost = st.tanks_lost,
    low = math.floor(st.low * 100 + 0.5), deaths = st.deaths, moves = st.moves,
    repair_packs = math.ceil((st.healed + hurt) / 300), robots = st.robots, log = st.cfg.trace and st.log or nil,
    left = st.s.count_entities_filtered{type = ENEMY_BUILT, force = 'enemy'}}
end

local function nearest(list, from)
  local best, bd = nil, 1e9
  for _, e in ipairs(list) do
    local d = dist(e.position, from)
    if d < bd then best, bd = e, d end
  end
  return best, bd
end

local function drive(tank, char, to, stop)
  local p = tank.position
  local d = dist(p, to)
  local acc, dir = defines.riding.acceleration.accelerating, defines.riding.direction.straight
  if d < stop + math.abs(tank.speed) * 30 then -- brake in time, a tank rams the turrets otherwise
    acc = tank.speed ~= 0 and defines.riding.acceleration.braking or defines.riding.acceleration.nothing
  else
    local want = (math.atan2(to.x - p.x, p.y - to.y) / (2 * math.pi)) % 1
    local diff = (want - tank.orientation + 0.5) % 1 - 0.5
    if diff > 0.02 then dir = defines.riding.direction.right elseif diff < -0.02 then dir = defines.riding.direction.left end
    local lane = p.x < LAB.st.front + 3 and math.abs(p.y) < 4
    if math.abs(diff) > (lane and 0.04 or 0.2) and (lane or d < 12) then -- near the place or in the lane: turn on the spot
      acc = math.abs(tank.speed) > 0.02 and defines.riding.acceleration.braking or defines.riding.acceleration.nothing
    end
  end
  -- Held by a turret, a corpse or the nest: back out for a second.
  local slot = tank.unit_number
  LAB.st.stuck[slot] = (acc ~= defines.riding.acceleration.braking and acc ~= defines.riding.acceleration.nothing and d > 3 and math.abs(tank.speed) < 0.02) and (LAB.st.stuck[slot] or 0) + 1 or math.min(0, (LAB.st.stuck[slot] or 0) + 1)
  if LAB.st.stuck[slot] > 4 then LAB.st.stuck[slot] = -5 end
  if LAB.st.stuck[slot] < 0 then acc = defines.riding.acceleration.reversing end
  char.riding_state = {acceleration = acc, direction = dir}
end

local function shoot(t, gun, target)
  if target then
    t.tank.selected_gun_index = gun
    -- The cannon fires at the place under the mouse; the machine gun needs an enemy, the one nearest the mouse.
    local state = gun == 1 and defines.shooting.shooting_selected or defines.shooting.shooting_enemies
    t.char.shooting_state = {state = state, position = target.position}
  else
    t.char.shooting_state = {state = defines.shooting.not_shooting, position = t.tank.position}
  end
end

function LAB.step()
  local st = LAB.st
  if not st or st.done then return end
  local cfg, s = st.cfg, st.s
  local built = s.find_entities_filtered{type = ENEMY_BUILT, force = 'enemy'}
  if #built == 0 then return finish('cleared') end
  if game.tick - st.t0 > cfg.limit_s * 60 then return finish('timeout') end

  local alive = 0
  for _, t in ipairs(st.tanks) do
    if not t.lost then
      if not t.char.valid then st.deaths = st.deaths + 1 st.tanks_lost = st.tanks_lost + (t.tank.valid and 0 or 1) t.lost = true
      elseif not t.tank.valid then st.tanks_lost = st.tanks_lost + 1 t.lost = true st.low = 0
      else alive = alive + 1 end
    end
  end
  -- A crew without a tank is out of the fight; the run goes on while one tank stands.
  if alive == 0 then return finish('tanks lost') end

  local block = {x = st.front - cfg.columns, y = 0}
  local target, td = nearest(built, block)

  -- Move the block forward when the next target is far from it (peel), once nothing is near the block.
  if target.position.x - st.front > cfg.reach + 8 then
    local calm = s.count_entities_filtered{type = 'unit', force = 'enemy', position = block, radius = 40} == 0
    if calm and not st.move_at then
      st.move_at = game.tick + 2 * cfg.turrets * cfg.place_s * 60 / cfg.tanks
    end
    if st.move_at and game.tick >= st.move_at then
      local front = math.floor(target.position.x - cfg.reach)
      lift_block(st)
      place_block(st, front)
      st.moves = st.moves + 1
      st.move_at = nil
    end
  else
    st.move_at = nil
  end

  for i, t in ipairs(st.tanks) do
    if not t.lost then
      t.was, t.health = t.health, t.tank.health / t.tank.max_health
      local tank, char = t.tank, t.char
      local p = tank.position
      local hp = tank.health / tank.max_health
      st.low = math.min(st.low, hp)
      t.used_shells = t.shells - tank.get_item_count(cfg.shell)
      t.used_mags = t.mags - tank.get_item_count('piercing-rounds-magazine')
      if cfg.trace and game.tick % (cfg.trace_every or 120) == 0 then
        st.log[#st.log + 1] = table.concat({math.floor((game.tick - st.t0) / 60), t.mode, 'x', math.floor(p.x), 'y', math.floor(p.y),
          'hp', math.floor(hp * 100), 'tx', math.floor(target.position.x), math.floor(target.position.y), target.name, 'shells', t.used_shells,
          'units', s.count_entities_filtered{type = 'unit', force = 'enemy', position = p, radius = 30}, 'speed', math.floor(tank.speed * 100), 'near', s.count_entities_filtered{type = 'unit', force = 'enemy', position = p, radius = 6},
          'stuck', st.stuck[tank.unit_number] or 0, 'ori', math.floor(tank.orientation * 100)}, ' ')
      end
      -- shells and magazines taken from the trunk when the slot runs out
      local ammo = tank.get_inventory(defines.inventory.car_ammo)
      if not ammo[1].valid_for_read then ammo[1].set_stack{name = cfg.shell, count = 100} t.shells = t.shells + 100 end
      if not ammo[2].valid_for_read then ammo[2].set_stack{name = 'piercing-rounds-magazine', count = 100} t.mags = t.mags + 100 end
      local units = s.find_entities_filtered{type = 'unit', force = 'enemy', position = p, radius = 30}
      local close = 0
      for _, u in ipairs(units) do if dist(u.position, p) < cfg.flee_radius then close = close + 1 end end
      local unit, ud = nearest(units, p)
      local spit = 0
      if cfg.spitters then
        for _, u in ipairs(units) do if u.name:find('spitter$') and dist(u.position, p) <= cfg.spitter_tiles then spit = spit + 1 end end
      end
      local crowded = close >= cfg.flee or (cfg.spitters and spit >= cfg.spitters)
      if t.mode == 'attack' and (crowded or hp < cfg.back_health or (st.move_at ~= nil)) then t.mode = 'back' end
      if t.mode == 'back' then
        local w, near = way_back(st, i, p)
        drive(tank, char, w, near)
        if ud <= 30 then shoot(t, 2, unit) else shoot(t) end
        -- Repair with nothing within cfg.repair; go again when healed and no crowd is near.
        if ud > cfg.repair and math.abs(tank.speed) < 0.05 and not st.move_at then
          if tank.health < tank.max_health then
            local h = math.min(tank.max_health - tank.health, 24) -- 120 a second, standing still
            tank.health = tank.health + h
            st.healed = st.healed + h
          elseif not crowded then
            t.mode = 'attack'
          end
        end
      else
        local d = dist(p, target.position)
        local at = math.atan2(p.y - target.position.y, p.x - target.position.x)
        local home = math.atan2(block.y - target.position.y, block.x - target.position.x)
        local off = (at - home + math.pi) % (2 * math.pi) - math.pi
        if off > cfg.sector then t.turn = -1 elseif off < -cfg.sector then t.turn = 1 end
        local go = d > cfg.stand + 8 and home + off * 0.5 or home + math.max(-cfg.sector, math.min(cfg.sector, off + t.turn * 0.45))
        local to = {x = target.position.x + math.cos(go) * cfg.stand, y = target.position.y + math.sin(go) * cfg.stand}
        if p.x < st.front + 6 then to = {x = st.front + 12, y = 0} end -- out of the lane first
        drive(tank, char, to, 1)
        if close < 3 and d <= 31 then shoot(t, 1, target)
        elseif ud <= 30 then shoot(t, 2, unit)
        elseif d <= 31 then shoot(t, 1, target)
        else shoot(t) end
      end
    end
  end
end

function LAB.result()
  local st = LAB.st
  if st.done then return st.done end
  return {running = true, t = math.floor((game.tick - st.t0) / 60), left = st.s.count_entities_filtered{type = ENEMY_BUILT, force = 'enemy'}}
end
