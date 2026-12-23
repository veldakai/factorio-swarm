// Unit: reads that walk an entity's fluid storages, on a flamethrower turret. Its internal buffer is a storage without a fluid box, so
// get_fluid_box_pipe_connections returns nil for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { HOVERED } from '../../src/senses.ts';
import { PIPES } from '../../src/routines/pipe-route.ts';
import { hasLua } from './lua-fake.ts';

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
helpers = {table_to_json = enc}
defines = {entity_status = {}, inventory = {}}
local oil = {name = 'light-oil', amount = 40.7}
local turret = {name = 'flamethrower-turret', type = 'fluid-turret', position = {x = -307, y = 292.5}, direction = 4, fluids_count = 2,
  bounding_box = {left_top = {x = -308, y = 292}, right_bottom = {x = -306, y = 293}}, force = {name = 'player'}, prototype = {},
  get_fluid_box_pipe_connections = function(i)
    if i == 1 then return {{flow_direction = 'input-output', connection_type = 'normal', target_position = {x = -307.5, y = 294.5}}} end
  end,
  get_fluid = function() return oil end, get_fluid_filter = function() end, get_fluid_contents = function() return {['light-oil'] = 140.9} end,
  get_fuel_inventory = function() end, to_be_deconstructed = function() return false end}
local P = {selected = turret, game_view_settings = {show_entity_info = true}, force = {is_chunk_charted = function() return true end, is_chunk_visible = function() return true end},
  surface = {find_entities_filtered = function() return {turret} end}}
turret.force = P.force
game = {get_player = function() return P end}
`;
const run = (chunk: string): any => JSON.parse(execFileSync('lua', ['-'], {
  input: `local A = {player = 't', x = -320, y = 280, w = 30, h = 30}\n${GAME}\nlocal function read()\n${chunk}\nend\nio.write(read())`, encoding: 'utf8', timeout: 10_000,
}));

test('hovering a flamethrower turret tells its fluid, the direction it points and where the pipe joins', { skip: !hasLua }, () => {
  const h = run(HOVERED);
  assert.deepEqual(h.fluid, { name: 'light-oil', amount: 140 });
  assert.equal(h.direction, 4);
  assert.equal(h.fluid_connections.length, 1);
  assert.equal(h.fluid_connections[0].fluid, 'light-oil');
});

test('the pipe route reads a flamethrower turret on the land without failing', { skip: !hasLua }, () => {
  const [p] = run(PIPES);
  assert.equal(p.name, 'flamethrower-turret');
  assert.equal(p.conns.length, 1);
});
