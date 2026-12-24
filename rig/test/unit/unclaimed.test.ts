// Unit: what the read of unclaimed items gives (its Lua runs in a real interpreter against a made-up game), and that a pod's hover shows its contents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hasLua } from './lua-fake.ts';
import { HOVERED } from '../../src/senses.ts';
import { readUnclaimed, UNCLAIMED } from '../../src/unclaimed.ts';
import type { Bridge } from '../../src/bridge.ts';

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
defines = {alert_type = {unclaimed_cargo = 7, entity_destroyed = 2}}
local force, neutral = {name = 'player'}, {name = 'neutral'}
function force.is_chunk_charted(_, c) return c[1] < 10 end
function force.is_chunk_visible(_, c) return c[1] < 2 end
local function pod(x, y, f) return {name = 'cargo-pod-container', type = 'temporary-container', position = {x = x, y = y}, force = f or force, valid = true} end
local function lying(x, y, item, n) return {name = 'item-on-ground', type = 'item-entity', position = {x = x, y = y}, force = neutral, valid = true, stack = {valid_for_read = true, name = item, count = n}} end
local far, gone = pod(200, 3), {valid = false}
local all = {pod(-9.5, 8.5), pod(6.5, 13.5), pod(400, 0), pod(5, 5, {name = 'enemy2'}), lying(1.5, 1.5, 'iron-plate', 1), lying(2.5, 1.5, 'iron-plate', 4), lying(2.5, 2.5, 'coal', 1), lying(70, 1, 'stone', 1), far}
all[4].position.x = 90
local surf = {index = 3, name = 'vulcanus'}
function surf.find_entities_filtered(q)
  local out, a = {}, q.area
  for _, e in ipairs(all) do
    local p = e.position
    if e.type == q.type and p.x >= a[1][1] and p.x <= a[2][1] and p.y >= a[1][2] and p.y <= a[2][2] then out[#out+1] = e end
  end
  return out
end
local P = {force = force, surface = surf, physical_surface = surf, get_alerts = function() return {[3] = {[7] = {{target = far}, {target = all[1]}, {target = gone}, {}}, [2] = {{target = pod(1, 1)}}}} end}
game = {get_player = function() return P end}
`;
const bridge = (tail = '') => ({ raw: async (q: { code: string }) => {
  const json = /\[==\[(.*)\]==\]/.exec(q.code)![1]!, a = JSON.parse(json), box = a.box;
  const args = `A = {player = 'a1', pod = '${a.pod}', square = ${a.square}${box ? `, box = {left_top = {x = ${box.left_top.x}, y = ${box.left_top.y}}, right_bottom = {x = ${box.right_bottom.x}, y = ${box.right_bottom.y}}}` : ''}}`;
  const body = q.code.slice(q.code.indexOf('\n') + 1);
  return { ok: true, result: execFileSync('lua', ['-'], { input: `${GAME}${tail}\n${args}\nlocal function read()\n${body}\nend\nio.write(read())`, encoding: 'utf8', timeout: 10_000 }) };
} }) as unknown as Bridge;
const box = { left_top: { x: -40, y: -40 }, right_bottom: { x: 120, y: 40 } };

test('pods on the screen, those with the game\'s alert, and items on ground in sight', { skip: !hasLua }, async () => {
  const r = await readUnclaimed(bridge(), 'a1', box);
  assert.equal(r.surface, 'vulcanus');
  assert.deepEqual(r.pods, [
    { name: 'cargo-pod-container', x: -9.5, y: 8.5, onScreen: true }, { name: 'cargo-pod-container', x: 6.5, y: 13.5, onScreen: true },
    { name: 'cargo-pod-container', x: 200, y: 3, onScreen: false }]); // not the one of another force, nor one off the screen without an alert; what a pod holds is no part of it
  assert.deepEqual(r.ground, [{ item: 'iron-plate', count: 5, x: 1.5, y: 1.5 }, { item: 'coal', count: 1, x: 2.5, y: 2.5 }]); // the stone lies under fog
});

test('with the map open only the alerts count', { skip: !hasLua }, async () => {
  const r = await readUnclaimed(bridge(), 'a1');
  assert.deepEqual(r.pods.map((p) => [p.x, p.onScreen]), [[200, false], [-9.5, false]]);
  assert.deepEqual(r.ground, []);
});

test('the read changes nothing, and the hover panel gives the contents of a pod', () => {
  assert.doesNotMatch(UNCLAIMED, /\b(insert|remove|destroy|teleport|clear|set_stack|create_entity|print)\b\s*[({]/);
  assert.match(HOVERED, /t == 'temporary-container' then/);
});
