// Unit: who lives on a belt knows underground belts and splitters. The read's own Lua runs here (in a local lua, on a made-up
// world of belt parts), so what it brings onto a line and what it joins is judged by the code the client runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { beltStakes, stakesText, type BeltChange } from '../../src/belt-line.ts';

const NO_LUA = spawnSync('lua', ['-v']).status === 0 ? false : 'no lua on this machine';
type Dir = 'north' | 'east' | 'south' | 'west';
const DIR = { north: 0, east: 4, south: 8, west: 12 };
/** kind: b belt, i underground entrance, o underground exit, s splitter (x, y its centre), ins inserter (drops at x, y). */
type Part = { kind: 'b' | 'i' | 'o' | 's' | 'ins'; x: number; y: number; d?: Dir; item?: string; pair?: [number, number]; from?: string };
const b = (x: number, y: number, d: Dir, item?: string): Part => ({ kind: 'b', x, y, d, item });
const pair = (i: [number, number], o: [number, number], d: Dir, item?: string): Part[] =>
  [{ kind: 'i', x: i[0], y: i[1], d, item, pair: o }, { kind: 'o', x: o[0], y: o[1], d, item, pair: i }];
/** The line that is joined: an inserter takes from it into an assembler, so somebody lives on it. */
const lived = (x: number, y: number, d: Dir): Part[] => [b(x, y, d, 'advanced-circuit'), { kind: 'ins', x: 999, y: 999, from: `${x},${y}` }];

const lit = (v: unknown): string => Array.isArray(v) ? `{${v.map(lit).join(',')}}` : v && typeof v === 'object'
  ? `{${Object.entries(v).filter(([, x]) => x !== undefined && x !== null).map(([k, x]) => `[${JSON.stringify(k)}]=${lit(x)}`).join(',')}}` : JSON.stringify(v);

const WORLD = `
local P = {force = {name = 'player', is_chunk_charted = function() return true end, is_chunk_visible = function() return true end}}
local all, grid = {}, {}
local function k(x, y) return math.floor(x) .. ',' .. math.floor(y) end
local V = {[0] = {0, -1}, [4] = {1, 0}, [8] = {0, 1}, [12] = {-1, 0}}
local TYPE = {b = 'transport-belt', i = 'underground-belt', o = 'underground-belt', s = 'splitter', ins = 'inserter'}
for n, p in ipairs(PARTS) do
  local e = {unit_number = n, type = TYPE[p.kind], name = TYPE[p.kind], force = P.force, direction = p.d, position = {x = p.x, y = p.y},
    belt_to_ground_type = p.kind == 'i' and 'input' or p.kind == 'o' and 'output' or nil}
  local wide, tall = 0, 0
  if p.kind == 's' then if p.d % 8 == 0 then wide = 0.5 else tall = 0.5 end end
  e.tiles = {{p.x - wide, p.y - tall}, {p.x + wide, p.y + tall}}
  e.bounding_box = {left_top = {x = p.x - wide - 0.4, y = p.y - tall - 0.4}, right_bottom = {x = p.x + wide + 0.4, y = p.y + tall + 0.4}}
  e.get_max_transport_line_index = function() return 1 end
  e.get_transport_line = function() return {get_contents = function() return p.item and {{name = p.item}} or {} end} end
  if p.kind == 'ins' then
    e.drop_position, e.pickup_position = e.position, {x = -999, y = -999}
    if p.item then e.pickup_target = {type = 'furnace', name = 'stone-furnace', force = P.force, position = e.position,
      get_output_inventory = function() return {get_contents = function() return {{name = p.item}} end} end} end
    if p.from then
      local x, y = p.from:match('([^,]+),([^,]+)')
      e.pickup_position, e.drop_position = {x = tonumber(x), y = tonumber(y)}, {x = 999, y = 999}
      e.drop_target = {unit_number = -n, type = 'assembling-machine', name = 'assembling-machine-2', force = P.force, position = e.position}
    end
  else for _, t in ipairs(e.tiles) do grid[k(t[1], t[2])] = e end end
  e.pair = p.pair
  all[#all + 1] = e
end
for _, e in ipairs(all) do
  if e.pair then e.underground_belt_neighbour = grid[k(e.pair[1], e.pair[2])] end
  e.belt_neighbours = {inputs = {}, outputs = {}}
end
for _, e in ipairs(all) do
  if e.type ~= 'inserter' and e.belt_to_ground_type ~= 'input' then
    for _, t in ipairs(e.tiles) do
      local u = grid[k(t[1] + V[e.direction][1], t[2] + V[e.direction][2])]
      if u and math.abs(u.direction - e.direction) ~= 8 then
        table.insert(e.belt_neighbours.outputs, u)
        table.insert(u.belt_neighbours.inputs, e)
      end
    end
  end
end
P.surface = {find_entities_filtered = function(f)
  local out = {}
  if f.position then
    local e = f.type and grid[k(f.position[1], f.position[2])]
    if e then out[1] = e end
    return out
  end
  local types = type(f.type) == 'table' and f.type or {f.type}
  for _, e in ipairs(all) do for _, t in ipairs(types) do if e.type == t then out[#out + 1] = e end end end
  return out
end}
local function json(v)
  if type(v) == 'table' then
    local out = {}
    if #v > 0 then for _, x in ipairs(v) do out[#out + 1] = json(x) end return '[' .. table.concat(out, ',') .. ']' end
    for key, x in pairs(v) do out[#out + 1] = '"' .. key .. '":' .. json(x) end
    return '{' .. table.concat(out, ',') .. '}'
  end
  if type(v) == 'string' then return '"' .. v .. '"' end
  return tostring(v)
end
game = {get_player = function() return P end}
helpers = {table_to_json = json}
`;

/** The warning for these changes in a world of these parts, or undefined. */
async function warned(parts: Part[], changes: BeltChange[]): Promise<string | undefined> {
  const bridge = { raw: async (r: { code: string }) => {
    const json = r.code.match(/\[==\[(.*)\]==\]/s)![1]!;
    const chunk = r.code.slice(r.code.indexOf('\n') + 1);
    const world = parts.map((p) => ({ ...p, d: p.d && DIR[p.d] }));
    const run = spawnSync('lua', ['-'], { input: `local PARTS = ${lit(world)}\n${WORLD}\nlocal A = ${lit(JSON.parse(json))}\nio.write((function()\n${chunk}\nend)())`, encoding: 'utf8', timeout: 20_000 });
    assert.equal(run.status, 0, run.stderr);
    return { ok: true, result: run.stdout };
  } };
  return stakesText(await beltStakes(bridge as any, 'a1', changes));
}

const c = (x: number, y: number, dir: Dir, more: Partial<BeltChange> = {}): BeltChange => ({ x, y, dir, ...more });
const IN = { entrance: true }, OUT = { exit: true };

test('1: an entrance puts nothing on the tile ahead, an exit does', { skip: NO_LUA }, async () => {
  const world = [...lived(3.5, 5.5, 'west'), ...pair([6.5, 5.5], [8.5, 5.5], 'east')];
  const plan = [c(5.5, 5.5, 'west'), c(4.5, 5.5, 'west')];
  assert.equal(await warned([...world, ...pair([6.5, 5.5], [1.5, 20.5], 'west', 'rail')], plan), undefined);
  assert.match((await warned([...lived(3.5, 5.5, 'west'), ...pair([8.5, 5.5], [6.5, 5.5], 'west', 'rail')], plan))!, /puts rail onto/);
});

test('1: an entrance is fed from the side and by an inserter; an exit not from behind', { skip: NO_LUA }, async () => {
  const end = lived(3.5, 5.5, 'west');
  const side = [...end, b(6.5, 6.5, 'north', 'rail')];
  assert.match((await warned(side, [c(6.5, 5.5, 'west', IN), c(4.5, 5.5, 'west', OUT)]))!, /puts rail onto/);
  assert.match((await warned([...end, { kind: 'ins', x: 6.5, y: 5.5, item: 'rail' }], [c(6.5, 5.5, 'west', IN), c(4.5, 5.5, 'west', OUT)]))!, /puts rail onto/);
  // a belt behind a planned exit does not get into it
  assert.equal(await warned([...end, b(6.5, 5.5, 'west', 'rail')], [c(5.5, 5.5, 'west', OUT), c(4.5, 5.5, 'west')]), undefined);
  // nor does the planned line get into the back of a standing exit
  assert.equal(await warned([...lived(3.5, 5.5, 'west').slice(1), ...pair([9.5, 5.5], [3.5, 5.5], 'west', 'advanced-circuit'), b(7.5, 5.5, 'west', 'rail')], [c(4.5, 5.5, 'west'), c(5.5, 5.5, 'west')]), undefined);
});

test('1: a new exit takes over what a standing entrance behind it carries', { skip: NO_LUA }, async () => {
  const end = lived(3.5, 5.5, 'west');
  const plan = [c(5.5, 5.5, 'west', OUT), c(4.5, 5.5, 'west')];
  const lone = (x: number, d: Dir): Part => ({ kind: 'i', x, y: 5.5, d, item: 'rail' });
  for (const x of [6.5, 8.5]) assert.match((await warned([...end, lone(x, 'west')], plan))!, /puts rail onto/, `entrance at ${x}`);
  assert.match((await warned([...end, ...pair([8.5, 5.5], [0.5, 5.5], 'west', 'rail')], plan))!, /puts rail onto/); // steals the exit of a pair
  assert.equal(await warned([...end, lone(8.5, 'west')], [...plan, c(7.5, 5.5, 'west', IN)]), undefined); // the plan's own entrance is nearer
  assert.equal(await warned([...end, lone(8.5, 'north')], plan), undefined);
});

test('3: one listed end of a pair that turns brings the mix at the other end', { skip: NO_LUA }, async () => {
  const world = [...pair([3.5, 5.5], [6.5, 5.5], 'east', 'rail'), ...lived(2.5, 5.5, 'north')];
  assert.match((await warned(world, [c(6.5, 5.5, 'west', IN)]))!, /puts rail onto the belt at 2\.5, 5\.5/);
});

test('3: a turned pair swaps its ends: the old entrance is now the end that feeds', { skip: NO_LUA }, async () => {
  const world = [...pair([3.5, 5.5], [6.5, 5.5], 'east', 'rail'), ...lived(2.5, 5.5, 'north')];
  // R on the old exit: it turns west and takes; the old entrance at 3.5 comes out into the line at 2.5
  assert.match((await warned(world, [c(6.5, 5.5, 'west')]))!, /puts rail onto the belt at 2\.5, 5\.5/);
  // unturned, that end is an entrance and feeds nothing ahead
  assert.equal(await warned([...pair([3.5, 5.5], [0.5, 9.5], 'west', 'rail'), ...lived(2.5, 5.5, 'north')], [c(3.5, 5.5, 'west')]), undefined);
});

test('4: both outputs of a splitter feed; it is not fed from the side', { skip: NO_LUA }, async () => {
  const splitter: Part = { kind: 's', x: 6.5, y: 5, d: 'west', item: 'rail' };
  for (const y of [4.5, 5.5]) assert.match((await warned([...lived(3.5, y, 'west'), splitter], [c(5.5, y, 'west'), c(4.5, y, 'west')]))!, /puts rail onto/, `output at ${y}`);
  assert.equal(await warned([{ ...splitter, item: 'advanced-circuit' }, { kind: 'ins', x: 999, y: 999, from: '6.5,4.5' }, b(6.5, 8.5, 'north', 'rail')], [c(6.5, 7.5, 'north'), c(6.5, 6.5, 'north')]), undefined);
});

test('5: a true mix is still found: a plain belt, an exit and an inserter', { skip: NO_LUA }, async () => {
  const plan = [c(5.5, 5.5, 'west'), c(4.5, 5.5, 'west')];
  const end = lived(3.5, 5.5, 'west');
  assert.match((await warned([...end, b(5.5, 6.5, 'north', 'rail')], plan))!, /puts rail onto/);
  assert.match((await warned([...end, ...pair([5.5, 8.5], [5.5, 6.5], 'north', 'rail')], plan))!, /puts rail onto/);
  assert.match((await warned([...end, { kind: 'ins', x: 5.5, y: 5.5, item: 'rail' }], plan))!, /puts rail onto/);
});

// The live case: the advanced-circuit line is turned west over, under and past three other lines.
const span = (from: number, to: number) => Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => from + (to > from ? i : -i));
const UNDER: Record<string, Partial<BeltChange>> = { '-45.5,156.5': OUT, '-43.5,156.5': IN, '-21.5,156.5': OUT, '-19.5,156.5': IN, '-18.5,161.5': OUT, '-18.5,163.5': IN };
const turned: BeltChange[] = [
  ...span(-61.5, -48.5).map((x) => c(x, 152.5, 'west')),
  ...span(153.5, 156.5).map((y) => c(-48.5, y, 'north')),
  ...span(-47.5, -19.5).filter((x) => ![-44.5, -20.5].includes(x)).map((x) => c(x, 156.5, 'west')),
  c(-18.5, 156.5, 'west'),
  ...span(157.5, 164.5).filter((y) => y !== 162.5).map((y) => c(-18.5, y, 'north')),
  c(-17.5, 164.5, 'west'), c(-16.5, 164.5, 'west'),
].map((t) => ({ ...t, ...UNDER[`${t.x},${t.y}`] }));
const crossing: Part[] = [
  ...pair([-47.5, 155.5], [-49.5, 155.5], 'west', 'low-density-structure'),
  ...pair([-17.5, 161.5], [-19.5, 161.5], 'west', 'rail'),
  ...[-44.5, -20.5].flatMap((x) => span(157.5, 155.5).map((y) => b(x, y, 'north', 'copper-plate'))),
  b(-15.5, 164.5, 'west', 'advanced-circuit'),
];

test('2 and the live case: lines that cross underground bring nothing onto the turned line', { skip: NO_LUA }, async () => {
  const world = [...lived(-62.5, 152.5, 'west'), ...crossing];
  assert.equal(await warned(world, turned), undefined);
  // the same plan with a line that does run into it is told
  const t = (await warned([...world, b(-30.5, 157.5, 'north', 'iron-plate')], turned))!;
  assert.match(t, /puts iron-plate onto the belt at -62\.5, 152\.5/);
  assert.doesNotMatch(t, /rail|low-density|copper/);
});
