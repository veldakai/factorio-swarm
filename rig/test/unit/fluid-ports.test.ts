// Unit: what the look at a plant tells of its fluid connections, and the words for a pipe that would join two fluids, on a made-up
// electromagnetic plant run by a real Lua (skipped where no lua program is there).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { HOVERED } from '../../src/senses.ts';
import { canPlace, notPlaced } from '../../src/build.ts';
import type { Bridge } from '../../src/bridge.ts';
import { hasLua } from './lua-fake.ts';

// A 4x4 plant at 0,0 with two input boxes (west and north, connections reading input-output) and one output box (east).
const GAME = `
local function enc(v)
  if type(v) == 'table' then
    local o = {}
    if #v > 0 then for _, x in ipairs(v) do o[#o+1] = enc(x) end return '[' .. table.concat(o, ',') .. ']' end
    for k, x in pairs(v) do o[#o+1] = string.format('%q', k) .. ':' .. enc(x) end
    return '{' .. table.concat(o, ',') .. '}'
  elseif type(v) == 'string' then return string.format('%q', v) end
  return tostring(v)
end
local force = {is_chunk_charted = function() return true end, is_chunk_visible = function() return true end}
local function conn(flow, x, y, tx, ty, target) return {flow_direction = flow, connection_type = 'normal', position = {x = x, y = y}, target_position = {x = tx, y = ty}, target = target} end
local pipe = {name = 'pipe', type = 'pipe', position = {x = -3.5, y = 0.5}, force = force, fluids_count = 1,
  get_fluid_box_pipe_connections = function() return {conn('input-output', -3.5, 0.5, -2.5, 0.5)} end,
  get_fluid = function() return {name = 'holmium-solution', amount = 20} end}
local boxes = {
  {kind = 'input', conns = {conn('input-output', -1.5, 0.5, -2.5, 0.5)}},
  {kind = 'input', conns = {conn('input-output', 0.5, -1.5, 0.5, -2.5)}},
  {kind = 'output', conns = {conn('output', 1.5, 0.5, 2.5, 0.5, {name = 'storage-tank'})}},
}
local plant = {name = 'electromagnetic-plant', type = 'assembling-machine', position = {x = 0, y = 0}, direction = 0, force = force, prototype = {}, fluids_count = 3,
  bounding_box = {left_top = {x = -2, y = -2}, right_bottom = {x = 2, y = 2}},
  get_recipe = function() return {name = 'electrolyte', ingredients = {{type = 'item', name = 'stone'}, {type = 'fluid', name = 'heavy-oil'}, {type = 'fluid', name = 'holmium-solution'}},
    products = {{type = 'fluid', name = 'electrolyte'}}} end,
  get_fluid_box_pipe_connections = function(i) return boxes[i].conns end,
  get_fluid_box_prototype = function(i) return {object_name = 'LuaFluidBoxPrototype', production_type = boxes[i].kind} end,
  get_fluid = function() end, get_fluid_filter = function() end, get_module_inventory = function() end,
  get_fuel_inventory = function() end, get_inventory = function() end, to_be_deconstructed = function() return false end}
helpers = {table_to_json = enc}
defines = {entity_status = {}, inventory = {}, build_check_type = {manual = 1}, direction = {}}
prototypes = {entity = {pipe = {type = 'pipe'}, ['pipe-to-ground'] = {type = 'pipe-to-ground'}}}
local P = {selected = plant, game_view_settings = {show_entity_info = false}, force = force,
  surface = {can_place_entity = function() return false end, get_tile = function() return {prototype = {fluid = WATER}} end,
    find_entities_filtered = function(q) if q.force then return {plant, pipe} end return {} end}}
game = {get_player = function() return P end}
`;
const lua = (args: string, chunk: string, water = 'nil'): any => JSON.parse(execFileSync('lua', ['-'], {
  input: `local WATER = ${water}\nlocal A = ${args}\n${GAME}\nlocal function read()\n${chunk}\nend\nio.write(read())`, encoding: 'utf8', timeout: 10_000,
}));

test('a plant with two fluid inputs and one output names every connection, also while its boxes are empty', { skip: !hasLua }, () => {
  assert.deepEqual(lua("{player = 't'}", HOVERED).fluid_connections, [
    { flow: 'input', fluid: 'heavy-oil', side: 'west', pipe_tile: { x: -2.5, y: 0.5 } },
    { flow: 'input', fluid: 'holmium-solution', side: 'north', pipe_tile: { x: 0.5, y: -2.5 } },
    { flow: 'output', fluid: 'electrolyte', side: 'east', pipe_tile: { x: 2.5, y: 0.5 }, joined: 'storage-tank' },
  ]);
});

/** canPlace with its Lua run on the made-up map; the demolisher read after it finds none. */
async function asked(name: string, x: number, y: number, direction: 'north' | 'east' | 'west', water?: string) {
  const b = { raw: async (m: { code: string; args?: unknown }) => {
    if (!m.code.includes('can_place_entity')) return { ok: true, result: '{}' };
    const d = { north: 0, east: 4, west: 12 }[direction];
    return { ok: true, result: JSON.stringify(lua(`{player = 't', list = {{name = '${name}', position = {x = ${x}, y = ${y}}, direction = ${d}}}}`, m.code.slice(m.code.indexOf('local P')), water)) };
  } } as unknown as Bridge;
  return (await canPlace(b, 't', [{ name, position: { x, y }, direction }]))[0]!;
}

test('a refused pipe that would join two fluids says which two, and where', { skip: !hasLua }, async () => {
  // a holmium-solution pipe stands west of this tile, and the plant's heavy-oil input takes it from the east
  const r = await asked('pipe', -2.5, 0.5, 'north');
  assert.equal(r.ok, false);
  assert.equal(notPlaced(r), 'would join heavy-oil (input of electromagnetic-plant at 0,0) and holmium-solution (pipe at -3.5,0.5)');
});

test('one fluid, water under the pipe, or a pipe-to-ground facing away keep the old words', { skip: !hasLua }, async () => {
  const old = 'not placed (blocked or out of reach)';
  assert.equal(notPlaced(await asked('pipe', 2.5, 0.5, 'north')), old);
  assert.equal(notPlaced(await asked('pipe', -2.5, 0.5, 'north', "'water'")), old);
  assert.equal(notPlaced(await asked('pipe-to-ground', -2.5, 0.5, 'north')), old);
  assert.equal(notPlaced({ blockedBy: 'stone-furnace' }), `${old}: stone-furnace in the way`);
});
