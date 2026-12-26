// Unit: the supply read's Lua, run by the machine's lua against a small fake world (skipped without lua).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { supplyStakes } from '../../src/belt-line.ts';

const lua = (() => { try { execFileSync('lua', ['-v'], { stdio: 'ignore', timeout: 5000 }); return true; } catch { return false; } })();

/** A coal chest, the inserter at 13.5, 154.5 that unloads it onto a belt, one belt further an inserter into a boiler, and `up` belts behind the first. */
const world = (up: number, a: { x: number; y: number; name?: string }) => `
local ARGS = {player = 'a1', changes = {}, walk = 400, supply = {x = ${a.x}, y = ${a.y}, name = ${a.name ? `'${a.name}'` : 'nil'}}}
local function J(v)
  if type(v) == 'string' then return '"' .. v .. '"' end
  if type(v) ~= 'table' then return tostring(v) end
  local out = {}
  if v[1] ~= nil then for _, x in ipairs(v) do out[#out + 1] = J(x) end return '[' .. table.concat(out, ',') .. ']' end
  for k, x in pairs(v) do out[#out + 1] = J(tostring(k)) .. ':' .. J(x) end
  return '{' .. table.concat(out, ',') .. '}'
end
helpers = {json_to_table = function() return ARGS end, table_to_json = J}
defines = {inventory = {chest = 1}}
prototypes = {item = {coal = {type = 'item', fuel_categories = {'chemical'}}}, recipe = {}}
local force, all, units = {is_chunk_charted = function() return true end, is_chunk_visible = function() return true end}, {}, 0
local function add(type, name, x, y, half, more)
  units = units + 1
  local e = {type = type, name = name, position = {x = x, y = y}, force = force, unit_number = units, prototype = {},
    bounding_box = {left_top = {x = x - half, y = y - half}, right_bottom = {x = x + half, y = y + half}}}
  for k, v in pairs(more or {}) do e[k] = v end
  all[#all + 1] = e
  return e
end
local function belt(x)
  return add('transport-belt', 'transport-belt', x, 153.5, 0.4, {belt_neighbours = {inputs = {}, outputs = {}}, get_max_transport_line_index = function() return 0 end})
end
local function join(a, b) table.insert(a.belt_neighbours.outputs, b) table.insert(b.belt_neighbours.inputs, a) end
local first, after = belt(13.5), belt(14.5)
join(first, after)
local back = first
for k = 1, ${up} do local b = belt(13.5 - k) join(b, back) back = b end
local chest = add('container', 'wooden-chest', 13.5, 155.5, 0.35, {get_inventory = function() return {get_contents = function() return {{name = 'coal'}} end} end})
add('inserter', 'inserter', 13.5, 154.5, 0.15, {pickup_target = chest, pickup_position = {x = 13.5, y = 155.5}, drop_position = {x = 13.5, y = 153.5}, use_filters = false})
local boiler = add('boiler', 'boiler', 15, 156, 1, {prototype = {burner_prototype = {fuel_categories = {chemical = true}}}})
add('inserter', 'inserter', 14.5, 154.5, 0.15, {pickup_position = {x = 14.5, y = 153.5}, drop_position = {x = 14.5, y = 155.5}, drop_target = boiler, use_filters = false, pickup_target = after})
local surface = {find_entities_filtered = function(f)
  local out = {}
  local x1, y1, x2, y2
  if f.area then x1, y1, x2, y2 = f.area[1][1], f.area[1][2], f.area[2][1], f.area[2][2]
  else x1, y1 = f.position[1], f.position[2] x2, y2 = x1, y1 end
  for _, e in ipairs(all) do
    local b, ok = e.bounding_box, not f.type
    if type(f.type) == 'table' then for _, t in ipairs(f.type) do ok = ok or t == e.type end elseif f.type then ok = f.type == e.type end
    if ok and (not f.name or f.name == e.name) and b.left_top.x <= x2 and b.right_bottom.x >= x1 and b.left_top.y <= y2 and b.right_bottom.y >= y1 then out[#out + 1] = e end
  end
  return out
end}
game = {get_player = function() return {force = force, surface = surface} end}
`;

const read = (up: number, at = { x: 13.5, y: 154.5 }, name?: string) => supplyStakes({ raw: async (r: { code: string }) => (
  { ok: true, result: execFileSync('lua', ['-'], { input: world(up, { ...at, name }) + r.code.replace(/return helpers\.table_to_json\(out\)$/, 'io.write(helpers.table_to_json(out))'), encoding: 'utf8', timeout: 10_000 }) }
) } as any, 'a1', at, name);

const coal = [{ item: 'coal', other: false, feeds: [{ name: 'boiler', count: 1 }] }];

test('the fuel of a boiler is something it needs', { skip: !lua }, async () => {
  assert.deepEqual((await read(3))?.items, coal);
});

test('a corner of the tile finds the inserter, as picking it up does', { skip: !lua }, async () => {
  assert.deepEqual((await read(3, { x: 13.1, y: 154.1 }, 'inserter'))?.items, coal);
  assert.equal(await read(3, { x: 13.5, y: 154.5 }, 'fast-inserter'), undefined);
});

test('a line read to its end at the 400th piece warns, a cut walk does not', { skip: !lua }, async () => {
  assert.deepEqual((await read(398))?.items, coal);
  assert.equal(await read(399), undefined);
});
