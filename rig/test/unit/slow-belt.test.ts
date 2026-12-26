// Unit: the slowest belt between full drills and furnaces without ore. The read's own Lua runs in a local lua on a made-up field.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { LOOKS, lookAtBrake, readSlowBelt, type SlowBelt } from '../../src/slow-belt.ts';

const skip = spawnSync('lua', ['-v']).status === 0 ? false : 'no lua on this machine';
/** One line of belt to the east at y 0, by its pieces from x 0 on; drills above it that put onto its first tiles, furnaces below its end. */
type Line = { belts: string[]; drills: string[]; furnaces: string[]; known?: string[]; unseen?: number; belts_max?: number };
const lua = (v: unknown): string => (Array.isArray(v) ? `{${v.map(lua).join(',')}}` : JSON.stringify(v));
const WORLD = `
local ids, all = 0, {}
local TIERS = {['transport-belt'] = {name = 'transport-belt', belt_speed = 1}, ['fast-transport-belt'] = {name = 'fast-transport-belt', belt_speed = 2}, ['express-transport-belt'] = {name = 'express-transport-belt', belt_speed = 3}}
TIERS['transport-belt'].next_upgrade, TIERS['fast-transport-belt'].next_upgrade = TIERS['fast-transport-belt'], TIERS['express-transport-belt']
defines = {entity_status = {working = 1, waiting_for_space_in_destination = 2, no_ingredients = 3}}
local F = {recipes = {}, is_chunk_charted = function() return true end, is_chunk_visible = function(_, c) return c[1] < UNSEEN end}
for _, n in ipairs(KNOWN) do F.recipes[n] = {enabled = true} end
local function add(e, x, y) ids = ids + 1 e.unit_number, e.force, e.position = ids, F, {x = x, y = y} e.bounding_box = {left_top = {x = x - 1, y = y - 1}, right_bottom = {x = x + 1, y = y + 1}} all[#all + 1] = e return e end
local line = {}
for i, n in ipairs(BELTS) do line[i] = add({name = n, type = 'transport-belt', prototype = TIERS[n], belt_neighbours = {inputs = {}, outputs = {}}}, i - 0.5, 0.5) end
for i, b in ipairs(line) do if line[i + 1] then b.belt_neighbours.outputs[1] = line[i + 1] end end
for i, st in ipairs(DRILLS) do add({name = 'big-mining-drill', type = 'mining-drill', status = defines.entity_status[st], mining_target = {name = 'iron-ore'}, drop_position = {x = i - 0.5, y = 0.5}}, i - 0.5, -2) end
for i, st in ipairs(FURNACES) do
  local x = #BELTS - i + 0.5
  local f = add({name = 'stone-furnace', type = 'furnace', status = defines.entity_status[st]}, x, 3)
  add({name = 'inserter', type = 'inserter', drop_target = f, pickup_target = line[#BELTS - i + 1]}, x, 1.5)
end
local s = {find_entities_filtered = function(q)
  local out = {}
  for _, e in ipairs(all) do
    local p, kind = e.position, type(q.type) == 'string' and e.type == q.type
    if type(q.type) == 'table' then for _, t in ipairs(q.type) do kind = kind or e.type == t end end
    local there
    if q.position then there = p.x == q.position.x and p.y == q.position.y else there = p.x >= q.area[1][1] and p.x <= q.area[2][1] and p.y >= q.area[1][2] and p.y <= q.area[2][2] end
    if kind and there then out[#out + 1] = e end
  end
  return out
end}
game = {get_player = function() return {force = F, surface = s} end}
local function json(v)
  if type(v) ~= 'table' then return type(v) == 'string' and string.format('%q', v) or tostring(v) end
  local o = {}
  if #v > 0 then for _, x in ipairs(v) do o[#o + 1] = json(x) end return '[' .. table.concat(o, ',') .. ']' end
  for k, x in pairs(v) do o[#o + 1] = '"' .. k .. '":' .. json(x) end
  return '{' .. table.concat(o, ',') .. '}'
end
helpers = {table_to_json = json}
`;
const bridge = (l: Line) => ({ raw: async (r: { code: string }) => {
  const args = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]!), chunk = r.code.slice(r.code.indexOf('\n') + 1);
  if (l.belts_max) args.belts = l.belts_max;
  const a = `local A = {${Object.entries(args).map(([k, v]) => `${k} = ${lua(v)}`).join(', ')}}`;
  const run = spawnSync('lua', ['-'], { encoding: 'utf8', timeout: 20_000, input: [`local BELTS, DRILLS, FURNACES, KNOWN, UNSEEN = ${lua(l.belts)}, ${lua(l.drills)}, ${lua(l.furnaces)}, ${lua(l.known ?? ['fast-transport-belt'])}, ${l.unseen ?? 1000}`, WORLD, a, 'io.write((function()', chunk, 'end)())'].join('\n') });
  assert.equal(run.status, 0, run.stderr);
  return { ok: true, result: run.stdout };
} });
const read = (l: Line) => readSlowBelt({ bridge: bridge(l), name: 'a1' } as never, 'iron-ore', { x: 0, y: 0 }) as Promise<SlowBelt & { beyond?: { x: number; y: number } }>;
const n = (count: number, v: string) => Array.from({ length: count }, () => v);
const FULL = 'waiting_for_space_in_destination', RED = 'fast-transport-belt', YELLOW = 'transport-belt';
const LINE: Line = { belts: [...n(20, RED), ...n(30, YELLOW)], drills: [FULL, 'working', FULL], furnaces: ['no_ingredients', 'no_ingredients', 'working'] };

test('30 yellow belts at the end of a red line: where the yellow begins, how many, the drills and furnaces', { skip }, async () => {
  assert.deepEqual(await read(LINE), { drills: 3, full: 2, furnaces: 2, name: YELLOW, x: 20.5, y: 0.5, count: 30, better: [RED] });
});

test('red again behind the yellow is as slow; of two slow stretches the last counts; a line of one kind begins at the last full drill; a faster kind nobody can make is not named', { skip }, async () => {
  const mid = (await read({ ...LINE, belts: [...n(20, RED), ...n(5, YELLOW), ...n(25, RED)] }))!;
  assert.deepEqual([mid.x, mid.count], [20.5, 5]);
  const two = (await read({ ...LINE, belts: [...n(5, YELLOW), ...n(20, RED), ...n(25, YELLOW)] }))!;
  assert.deepEqual([two.x, two.count], [25.5, 25], 'the yellow at the drills is not the brake');
  const one = (await read({ ...LINE, belts: n(50, RED) }))!;
  assert.deepEqual([one.name, one.x, one.count, one.better], [RED, 2.5, 48, []]);
  assert.deepEqual((await read({ ...LINE, known: [RED, 'express-transport-belt'] }))!.better, [RED, 'express-transport-belt']);
});

test('nothing: no drill is full, no furnace lacks ore, the furnaces are out of sight, or the belts asked end before them', { skip }, async () => {
  assert.deepEqual(await read({ ...LINE, drills: n(3, 'working') }), {});
  assert.deepEqual(await read({ ...LINE, furnaces: n(3, 'working') }), {});
  assert.deepEqual(await read({ ...LINE, unseen: 1 }), {});
  assert.deepEqual(await read({ ...LINE, belts_max: 40 }), { cut: true }, 'cut at its cap, and said');
});

const LONG: Line = { ...LINE, belts: [...n(100, RED), ...n(100, YELLOW)] };
/** A map that notes what it showed, over the made-up field; it fails from the showing numbered fails on. */
const shown = (l: Line, fails = 99) => {
  const boxes: number[] = [];
  const h = { name: 'a1', bridge: bridge(l), closeMap: async () => {}, looks: { map: async (a: { left_top: { x: number }; right_bottom: { x: number } }) => { boxes.push((a.left_top.x + a.right_bottom.x) / 2); return boxes.length >= fails ? { ok: false, reason: 'x' } : { ok: true, value: {} }; } } } as never;
  return { boxes, brake: () => lookAtBrake(h, 'iron-ore', { x: 0, y: 0 }, async () => 7) };
};

test('no belt is read outside the shown box; the map moves on along the line until it ends', { skip }, async () => {
  assert.deepEqual(await read(LONG), { cut: true, beyond: { x: 60.5, y: 0.5 } });
  const all = shown(LONG), got = (await all.brake())!;
  assert.deepEqual(all.boxes, [0, 60.5, 121.5, 182.5]);
  assert.deepEqual([got.name, got.x, got.count, got.cut], [YELLOW, 100.5, 100, undefined]);
  assert.equal('beyond' in got, false);
});

test('a line longer than LOOKS boxes, or a map that fails on the way, is told as cut', { skip }, async () => {
  const belts = [...n(5, RED), ...n(495, YELLOW)], far = shown({ ...LINE, belts, furnaces: [] });
  assert.equal(await far.brake(), undefined, 'the furnaces were never shown');
  assert.equal(far.boxes.length, LOOKS);
  const near = shown({ ...LONG, belts: [...n(20, RED), ...n(300, YELLOW)], furnaces: ['no_ingredients'] }, 3);
  assert.equal(await near.brake(), undefined);
  assert.equal(near.boxes.length, 3);
});

test('the brake is told with the fastest kind in store, the map closed again; without one there is none', async () => {
  const slow: SlowBelt = { drills: 53, full: 22, furnaces: 29, name: YELLOW, x: -12.5, y: 130.5, count: 230, better: [RED, 'express-transport-belt'] }, log: string[] = [];
  const h = (map = true) => ({ name: 'a1', bridge: { raw: async () => ({ ok: true, result: JSON.stringify(slow) }) }, closeMap: async () => { log.push('close'); }, looks: { map: async () => { log.push('map'); return map ? { ok: true, value: {} } : { ok: false, reason: 'x' }; } } }) as never;
  const store: Record<string, number> = { [RED]: 5911 };
  assert.deepEqual(await lookAtBrake(h(), 'iron-ore', { x: 0, y: 0 }, async (i) => store[i]), { ...slow, item: RED, stored: 5911 });
  assert.deepEqual(log, ['map', 'close']);
  assert.equal((await lookAtBrake(h(), 'iron-ore', { x: 0, y: 0 }, async () => 7))!.item, 'express-transport-belt');
  for (const n of [0, undefined]) assert.equal(await lookAtBrake(h(), 'iron-ore', { x: 0, y: 0 }, async () => n), undefined);
  assert.equal(await lookAtBrake(h(false), 'iron-ore', { x: 0, y: 0 }, async () => 7), undefined);
});

test('trouble after the first pan: no further pan, the map is closed, the brake is told as cut; without trouble the read goes on', async () => {
  const slow = { drills: 53, full: 22, furnaces: 29, name: YELLOW, x: -12.5, y: 130.5, count: 230, better: [RED] };
  for (const [troubled, maps, cut] of [[true, 1, true], [false, 2, undefined]] as const) {
    const log: string[] = [];
    let reads = 0;
    const h = { name: 'a1', bridge: { raw: async () => ({ ok: true, result: JSON.stringify(reads++ ? slow : { ...slow, beyond: [60.5, 0.5] }) }) }, closeMap: async () => { log.push('close'); }, looks: { map: async () => { log.push('map'); return { ok: true, value: {} }; } } } as never;
    const got = (await lookAtBrake(h, 'iron-ore', { x: 0, y: 0 }, async () => 7, undefined, () => troubled && log.includes('map')))!;
    assert.deepEqual(log, [...n(maps, 'map'), 'close']);
    assert.equal(got.cut, cut);
  }
});
