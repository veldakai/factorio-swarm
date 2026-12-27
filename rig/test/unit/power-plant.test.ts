// Unit: the look at the power plants (senses.ts powerPlant), its Lua run in a real interpreter against a made-up game, and that a failure of it
// leaves the pole window whole (looks.ts power). That the game has these fields and statuses is shown by a real client only (rig/lab/power-plant.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { Bridge } from '../../src/bridge.ts';
import { Cancelled } from '../../src/cancel.ts';
import { Looks } from '../../src/looks.ts';
import type { Player } from '../../src/player.ts';
import { powerPlant } from '../../src/senses.ts';
import { hasLua } from './lua-fake.ts';

const GAME = `
local function enc(v)
  if type(v) ~= 'table' then return type(v) == 'string' and string.format('%q', v) or tostring(v) end
  local o = {}
  if #v > 0 then for _, x in ipairs(v) do o[#o+1] = enc(x) end return '[' .. table.concat(o, ',') .. ']' end
  for k, x in pairs(v) do o[#o+1] = string.format('%q', k) .. ':' .. enc(x) end
  return '{' .. table.concat(o, ',') .. '}'
end
helpers = {table_to_json = enc, json_to_table = function() return {player = 'kit', pole = {x = 0, y = 0}} end}
defines = {entity_status = {no_input_fluid = 1, fluid_ingredient_shortage = 2, missing_required_fluid = 3, no_fuel = 4, low_temperature = 5, working = 6, full_output = 7}}
local ES = defines.entity_status
local net = {flow_last_tick = {consumption_satisfaction = 0.5, primary_demand = 1e6, secondary_demand = 3e6, total_transfer = 2e6, solar_output = 5e5, accumulator_energy = 7e6, accumulator_capacity = 5e8}}
local here, there = {parent_network = net}, {parent_network = {}}
local list = {}
local function put(n, type_, name, status, more)
  for i = 1, n do
    local e = {type = type_, name = name, status = ES[status], position = {x = 10, y = 20}, quality = {default_multiplier = 1}, water = 200, electric_network = here, prototype = {get_max_energy_production = function() return 1e6 end}}
    for k, v in pairs(more or {}) do e[k] = v end
    e.get_fluid = function(n) return n == 1 and e.water > 0 and {name = 'water', amount = e.water} or nil end
    list[#list + 1] = e
  end
end
put(1, 'electric-pole', 'substation')
put(13, 'generator', 'steam-turbine', 'working') put(12, 'generator', 'steam-turbine', 'no_input_fluid')
put(2, 'generator', 'steam-engine', 'working', {electric_network = there}) put(1, 'generator', 'steam-engine', 'working', {quality = {default_multiplier = 1.3}})
put(2, 'fusion-generator', 'fusion-generator', 'working') put(1, 'fusion-generator', 'fusion-generator', 'no_input_fluid')
put(7, 'boiler', 'heat-exchanger', 'working') put(1, 'boiler', 'heat-exchanger', 'full_output') put(7, 'boiler', 'heat-exchanger', 'working', {water = 0}) put(1, 'boiler', 'heat-exchanger', 'no_input_fluid', {water = 0.5}) put(1, 'boiler', 'heat-exchanger', 'low_temperature')
put(3, 'boiler', 'boiler', 'no_fuel')
put(1, 'reactor', 'nuclear-reactor', 'working', {temperature = 990, neighbour_bonus = 1}) put(1, 'reactor', 'nuclear-reactor', 'working', {temperature = 999, neighbour_bonus = 1})
put(1, 'reactor', 'nuclear-reactor', 'working', {temperature = 989.9, neighbour_bonus = 0}) put(1, 'reactor', 'nuclear-reactor', 'no_fuel', {temperature = 995, neighbour_bonus = 0})
local S = {name = 'nauvis', always_day = false, freeze_daytime = false, daytime = 0.3, dusk = 0.25, evening = 0.45, morning = 0.55, dawn = 0.75, ticks_per_day = 25000, get_property = function() return 100 end}
S.find_entities_filtered = function(q)
  local types, out = {}, {}
  for _, t in ipairs(type(q.type) == 'table' and q.type or {q.type}) do types[t] = true end
  for _, e in ipairs(list) do if (not q.type or types[e.type]) and (not q.name or q.name == e.name) then out[#out+1] = e end end
  return out
end
game = {get_player = function() return {surface = S, force = 'player'} end}
`;
const inLua = (code: string, more = '') => execFileSync('lua', ['-'], { input: `${GAME}${more}\nprint((function()\n${code}\nend)())`, encoding: 'utf8', timeout: 10_000 });
const bridge = (more = '') => ({ raw: async (r: { code: string }) => { try { return { ok: true, result: inLua(r.code, more) }; } catch (e) { return { ok: false, error: String((e as { stderr?: string }).stderr) }; } } }) as unknown as Bridge;

test('the look counts what runs, what stands and for want of what, the hot reactors, the wish and the charge', { skip: hasLua ? false : 'no lua here' }, async () => {
  const f = (await powerPlant(bridge(), 'kit', { x: 0, y: 0 }))!, p = f.parts;
  assert.deepEqual([f.planet, f.satisfaction, f.wish, f.made, f.solar, f.charge, f.capacity, f.other], ['nauvis', 0.5, 240e6, 120e6, 30e6, 7e6, 5e8, 120e6]);
  assert.deepEqual([p['steam-turbine']!.n, p['steam-turbine']!.ok, p['steam-turbine']!.off.length, p['steam-turbine']!.off[0]], [25, 13, 12, { x: 10, y: 20, units: 1, lacks: 'steam' }]);
  assert.deepEqual([p['steam-engine']!.on, p['steam-engine']!.mine, p['steam-engine']!.off], [3.3, 1.3, []], 'two on another network, one of better quality');
  assert.deepEqual([p['heat-exchanger']!.n, p['heat-exchanger']!.ok, p['heat-exchanger']!.off.map((o) => o.lacks)], [17, 8, Array(8).fill('water')], 'by the water, whatever the status says; a cold one neither runs nor lacks water');
  assert.deepEqual([p.boiler!.ok, p.boiler!.off.map((o) => o.lacks)], [0, ['fuel', 'fuel', 'fuel']]);
  assert.deepEqual(f.hot, { n: 2, heat: 4, x: 10, y: 20 }, 'at 990 exactly too; not one below, not one without fuel');
  assert.deepEqual(f.day, { now: 0.3, dusk: 0.25, evening: 0.45, morning: 0.55, dawn: 0.75, ticks_per_day: 25000, sun: 1 });
  assert.equal(f.here, true);
  assert.ok(f.ms >= 0);
});

test('no night where the sun does not set, no parts where nothing stands, null with no pole', { skip: hasLua ? false : 'no lua here' }, async () => {
  for (const l of ['S.always_day = true', 'S.freeze_daytime = true', "S.name = 'fulgora'", 'S.platform = {}', 'S.get_property = function() return 0 end']) assert.equal((await powerPlant(bridge(l), 'kit', { x: 0, y: 0 }))!.day, undefined, l);
  assert.deepEqual((await powerPlant(bridge("list = {list[1]}"), 'kit', { x: 0, y: 0 }))!.parts, {});
  assert.equal(await powerPlant(bridge('list = {}'), 'kit', { x: 0, y: 0 }), null);
  const outpost = bridge("for _, e in ipairs(list) do if e.type == 'generator' then e.electric_network = there end end");
  assert.equal((await powerPlant(outpost, 'kit', { x: 0, y: 0 }))!.here, false, 'none of the turbines or engines on this network');
});

test('the window comes back whole when the look at the plants fails, and is closed', async () => {
  const w = { satisfaction: 0.5, output: 1, max: 2, demand: 3, planet: 'nauvis' };
  let closed = 0;
  const looks = (reply: object) => new Looks({ name: 'kit', bridge: { raw: async (r: { code: string }) => (r.code.includes('opened_gui_type') ? { ok: true, result: JSON.stringify(w) } : reply) },
    closeGui: async () => { closed++; return { ok: true }; }, select: async () => ({ ok: true, screen: { x: 0, y: 0 } }), click: async () => {}, until: async (f: () => Promise<unknown>) => ({ value: await f() }) } as unknown as Player);
  const pole = { name: 'substation', position: { x: 0, y: 0 } }, broken = looks({ ok: false, error: 'unknown key' });
  assert.deepEqual(await broken.power(pole), w, 'not asked');
  assert.deepEqual(await broken.power(pole, async () => false), w);
  assert.deepEqual(await broken.power(pole, async () => true), { ...w, plantFailed: 'senses: unknown key' });
  assert.deepEqual(await broken.power(pole, async () => { throw new Error('the board is busy'); }), { ...w, plantFailed: 'the board is busy' });
  assert.equal((await looks({ ok: true, result: '{"planet":"nauvis","parts":{}}' }).power(pole, async () => true))!.plant!.planet, 'nauvis');
  closed = 0;
  await assert.rejects(broken.power(pole, async () => { throw new Cancelled('takeover'); }), Cancelled, 'a stop is a stop');
  assert.equal(closed, 2, 'closed before and after');
});
