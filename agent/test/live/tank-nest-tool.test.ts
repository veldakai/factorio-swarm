// Live: the tank_nest tool as an agent calls it, on a nest put down on open ground: dry run, clear it, everything back in the bag.
import '../../../rig/src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { tankNestTool } from '../../src/tank-nest-tool.ts';

const { p, rcon, truth } = await connect();
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = () => truth(`P.driving = false for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 260}) do
  if e.valid and (e.force.name == 'enemy' or e.name == 'tank' or e.name == 'gun-turret') then e.destroy() end end return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });

const KIT = { small: { 'gun-turret': 20, 'cannon-shell': 20, 'piercing-rounds-magazine': 500, 'repair-pack': 15, coal: 100 }, full: { 'gun-turret': 20, 'cannon-shell': 50, 'piercing-rounds-magazine': 800, 'repair-pack': 30, coal: 100 } };
/** Open ground, a tank beside the player with that kit in the bag, and a nest of these 120 tiles east. */
const lay = (nest: string[], kit: Record<string, number>, evolution = 0): Promise<{ x: number; y: number }> => truth(`local s, c = P.surface, P.position
    game.forces.enemy.set_evolution_factor(${evolution}, s)
    s.request_to_generate_chunks({c.x + 60, c.y}, 6) s.force_generate_chunk_requests()
    for _, e in ipairs(s.find_entities_filtered{area = {{c.x - 40, c.y - 70}, {c.x + 170, c.y + 70}}}) do if e ~= P.character then e.destroy() end end
    local t = {} for x = -40, 170 do for y = -70, 70 do t[#t + 1] = {name = 'grass-1', position = {c.x + x, c.y + y}} end end s.set_tiles(t)
    for _, n in ipairs{'tank', 'gun-turret', 'military-2', 'heavy-armor', 'repair-pack'} do if P.force.technologies[n] then P.force.technologies[n].researched = true end end
    for i = 1, 4 do P.force.technologies['physical-projectile-damage-' .. i].researched = true P.force.technologies['weapon-shooting-speed-' .. i].researched = true end
    local v = s.create_entity{name = 'tank', position = {c.x + 4, c.y}, force = P.force}
    P.get_main_inventory().clear() P.character.get_inventory(defines.inventory.character_armor)[1].set_stack{name = 'heavy-armor', count = 1}
    for n, k in pairs{${Object.entries(kit).map(([n, k]) => `['${n}'] = ${k}`).join(', ')}} do P.insert{name = n, count = k} end
    local x, y = c.x + 120, c.y
    for i, n in ipairs{${nest.map((n) => `'${n}'`).join(', ')}} do s.create_entity{name = n, position = {x + (i % 2) * 8, y + math.floor(i / 2) * 7}, force = 'enemy'} end
    P.force.chart(s, {{c.x - 100, c.y - 120}, {c.x + 230, c.y + 120}}) return {x = x, y = y}`);

test('tank_nest: dry run, then 2 spawners and 2 worms cleared, the tank whole, the turrets back in the bag, no key held', { timeout: 560_000 }, async () => {
  await clean();
  const at = await lay(['biter-spawner', 'spitter-spawner', 'small-worm-turret', 'medium-worm-turret'], KIT.small);
  await wait(2500);
  const dry = await tankNestTool().run(hands, { ...at, dry_run: true });
  console.log('dry', JSON.stringify(dry));
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.deepEqual([dry.spawners_left, dry.worms_left, dry.lacking], [2, 2, []]);
  const r = await tankNestTool(undefined, (l) => console.log(l)).run(hands, { ...at, dry_run: false });
  console.log('run', JSON.stringify(r));
  assert.equal(r.cleared, true, JSON.stringify(r));
  const end = await truth(`return {seated = P.vehicle ~= nil, health = P.vehicle and P.vehicle.health, up = P.surface.count_entities_filtered{name = 'gun-turret', force = P.force, position = P.position, radius = 200},
    nests = P.surface.count_entities_filtered{type = {'unit-spawner', 'turret'}, force = 'enemy', position = {${at.x}, ${at.y}}, radius = 60}, gas = P.riding_state.acceleration, wheel = P.riding_state.direction, fires = P.shooting_state.state}`);
  assert.deepEqual([end.seated, end.up, end.nests, end.gas, end.wheel, end.fires], [true, 0, 0, 0, 1, 0], JSON.stringify(end));
  assert.ok(end.health > 800, String(end.health));
});

test('tank_nest: 5 spawners and 3 small worms at evolution 0.4, from the first call to the end, called again as long as it says so', { timeout: 1_900_000 }, async () => {
  await clean();
  const at = await lay(['biter-spawner', 'spitter-spawner', 'biter-spawner', 'small-worm-turret', 'biter-spawner', 'small-worm-turret', 'spitter-spawner', 'small-worm-turret'], KIT.full, 0.4);
  await wait(2500);
  const t0 = Date.now(), all: any[] = [];
  for (let call = 1; call <= 4; call++) {
    const r = await tankNestTool(undefined, (l) => console.log(l)).run(hands, { ...at, dry_run: false }) as any;
    all.push(r);
    console.log(`call ${call}, ${Math.round((Date.now() - t0) / 1000)} s`, JSON.stringify(r));
    if (r.cleared || !/the same call goes on/.test(r.next ?? '')) break;
  }
  const end = await truth(`return {seated = P.vehicle ~= nil, health = P.vehicle and P.vehicle.health, up = P.surface.count_entities_filtered{name = 'gun-turret', force = P.force, position = P.position, radius = 200}, bag = P.get_main_inventory().get_item_count('gun-turret'),
    nests = P.surface.count_entities_filtered{type = {'unit-spawner', 'turret'}, force = 'enemy', position = {${at.x}, ${at.y}}, radius = 60}}`);
  console.log(`RUN ${all.length} calls, ${Math.round((Date.now() - t0) / 1000)} s, turrets lost ${20 - end.bag - end.up}, tank ${Math.round(end.health ?? 0)}, lowest ${all.map((r) => r.lowest_health).join(' ')}, shells ${all.map((r) => r.shells_used).join(' ')}`, JSON.stringify(end));
  assert.deepEqual([all.at(-1).cleared, end.nests, end.seated, end.up], [true, 0, true, 0]);
});
