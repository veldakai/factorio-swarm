// Unit: the look at a belt line names an empty leftover piece that turns a curve into a side-load. The read's own Lua runs here
// (in a local lua, on a made-up world of belts), so every condition is judged by the code the client runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { beltLine, lineText } from '../../src/belt-line.ts';

const NO_LUA = spawnSync('lua', ['-v']).status === 0 ? false : 'no lua on this machine';
type Dir = 'north' | 'east' | 'south' | 'west';
const DIR = { north: 0, east: 4, south: 8, west: 12 };
const STEP = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] } as const;
/** kind: b belt, i underground entrance, o underground exit, ins inserter, drill, rec recycler, asm assembler (all drop at x, y;
 *  asm with `nodrop` has no drop position). ghost: it only stands as a ghost. */
type Part = { kind: 'b' | 'i' | 'o' | 'ins' | 'drill' | 'rec' | 'asm'; ghost?: boolean; nodrop?: boolean; x: number; y: number; d?: Dir; item?: string; pair?: [number, number] };
const b = (x: number, y: number, d: Dir, item?: string): Part => ({ kind: 'b', x, y, d, item });

const lit = (v: unknown): string => Array.isArray(v) ? `{${v.map(lit).join(',')}}` : v && typeof v === 'object'
  ? `{${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `[${JSON.stringify(k)}]=${lit(x)}`).join(',')}}` : JSON.stringify(v);

const WORLD = `
local P = {force = {name = 'player', is_chunk_charted = function() return true end, is_chunk_visible = function() return true end}}
local all, grid = {}, {}
local function k(x, y) return math.floor(x) .. ',' .. math.floor(y) end
local V = {[0] = {0, -1}, [4] = {1, 0}, [8] = {0, 1}, [12] = {-1, 0}}
local TYPE = {b = 'transport-belt', i = 'underground-belt', o = 'underground-belt', ins = 'inserter', drill = 'mining-drill', rec = 'furnace', asm = 'assembling-machine'}
for n, p in ipairs(PARTS) do
  local e = {unit_number = n, type = p.ghost and 'entity-ghost' or TYPE[p.kind], ghost_type = p.ghost and TYPE[p.kind] or nil, name = TYPE[p.kind], force = P.force, direction = p.d or 0, position = {x = p.x, y = p.y},
    belt_to_ground_type = p.kind == 'i' and 'input' or p.kind == 'o' and 'output' or nil, pair = p.pair}
  e.bounding_box = {left_top = {x = p.x - 0.4, y = p.y - 0.4}, right_bottom = {x = p.x + 0.4, y = p.y + 0.4}}
  e.belt_neighbours = {inputs = {}, outputs = {}}
  e.get_max_transport_line_index = function() return 2 end
  e.get_transport_line = function(i) return {get_contents = function() return p.item and p.item ~= '' and i == 2 and {{name = p.item}} or {} end} end
  if p.kind ~= 'b' and p.kind ~= 'i' and p.kind ~= 'o' then e.drop_position, e.pickup_position = not p.nodrop and e.position or nil, {x = -999, y = -999}
  else grid[k(p.x, p.y)] = e end
  all[#all + 1] = e
end
for _, e in ipairs(all) do
  if e.pair then e.underground_belt_neighbour = grid[k(e.pair[1], e.pair[2])] end
  if grid[k(e.position.x, e.position.y)] == e and e.belt_to_ground_type ~= 'input' then
    local u = grid[k(e.position.x + V[e.direction][1], e.position.y + V[e.direction][2])]
    if u and math.abs(u.direction - e.direction) ~= 8 then
      table.insert(e.belt_neighbours.outputs, u)
      table.insert(u.belt_neighbours.inputs, e)
    end
  end
end
P.surface = {find_entities_filtered = function(f)
  if f.position then local e = f.type and grid[k(f.position[1] or f.position.x, f.position[2] or f.position.y)] return {e} end
  if BROKEN and type(f.type) == 'table' then error('the neighbour read failed') end
  local function is(v, want) for _, t in ipairs(type(want) == 'table' and want or {want}) do if v == t then return true end end return false end
  local out = {}
  for _, e in ipairs(all) do if is(e.type, f.type) and (not f.ghost_type or is(e.ghost_type, f.ghost_type)) then out[#out + 1] = e end end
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
local game = {get_player = function() return P end}
local helpers = {table_to_json = json}
`;

/** A bridge that runs the read's own Lua on the made-up world. */
const world = (parts: Part[], broken = false) => ({
  raw: async (op: { code: string }) => {
    const json = op.code.match(/\[==\[(.*)\]==\]/s)![1]!;
    const chunk = op.code.slice(op.code.indexOf('\n') + 1);
    const code = `local BROKEN = ${broken}\nlocal PARTS = ${lit(parts.map((p) => ({ ...p, d: p.d ? DIR[p.d] : undefined })))}\n${WORLD}local A = ${lit(JSON.parse(json))}\nio.write((function()\n${chunk}\nend)())`;
    const r = spawnSync('lua', ['-'], { input: code, encoding: 'utf8', timeout: 10_000 });
    assert.equal(r.status, 0, r.stderr);
    return { ok: true, result: r.stdout };
  },
}) as any;

/** A curve at 10.5,10.5 running `out`, fed from the side by a line running `from`; `extra` is what stands behind it and around. */
function curve(from: Dir, out: Dir, extra: Part[], item: string | undefined = 'iron-ore'): Part[] {
  const [fx, fy] = STEP[from], [ox, oy] = STEP[out];
  return [b(10.5, 10.5, out, item), b(10.5 + ox, 10.5 + oy, out, item), b(10.5 - fx, 10.5 - fy, from, item), b(10.5 - 2 * fx, 10.5 - 2 * fy, from, item), ...extra];
}
// behind the curve, for a line that leaves eastwards
const stub = b(9.5, 10.5, 'east');
const read = async (parts: Part[], at = { x: 11.5, y: 10.5 }) => (await beltLine(world(parts), 'a1', at))!;

test('an empty piece behind a curve is named, for both turn directions, from anywhere on the line', { skip: NO_LUA }, async () => {
  for (const from of ['north', 'south'] as const) {
    const parts = curve(from, 'east', [stub]);
    for (const at of [{ x: 11.5, y: 10.5 }, { x: 10.5, y: from === 'north' ? 12.5 : 8.5 }, { x: 9.5, y: 10.5 }]) {
      const line = await read(parts, at);
      assert.deepEqual(line.stubs, [{ name: 'transport-belt', x: 9.5, y: 10.5, into: { x: 10.5, y: 10.5 } }], `${from} at ${at.x},${at.y}`);
      assert.match(lineText(line), /belt piece at 9\.5, 10\.5 is empty and feeds the tile 10\.5, 10\.5 from behind.*carries half\. Next: take the piece up \(pick_up_entity transport-belt at 9\.5, 10\.5\)$/);
    }
  }
});

test('a lone underground exit without its entrance counts as such a piece', { skip: NO_LUA }, async () => {
  const line = await read(curve('north', 'east', [{ kind: 'o', x: 9.5, y: 10.5, d: 'east' }]));
  assert.equal(line.stubs?.[0]?.name, 'underground-belt');
});

test('what can be fed, holds something or feeds no carrying line is not named', { skip: NO_LUA }, async () => {
  const cases: [string, Part[]][] = [
    ['a real merge', curve('north', 'east', [stub, b(8.5, 10.5, 'east', 'iron-ore')])],
    ['an empty belt behind it', curve('north', 'east', [stub, b(8.5, 10.5, 'east')])],
    ['fed from its own side', curve('north', 'east', [stub, b(9.5, 9.5, 'south')])],
    ['an inserter drops on it', curve('north', 'east', [stub, { kind: 'ins', x: 9.5, y: 10.5 }])],
    ['a drill drops on it', curve('north', 'east', [stub, { kind: 'drill', x: 9.6, y: 10.3 }])],
    ['an underground exit with its entrance', curve('north', 'east', [{ kind: 'o', x: 9.5, y: 10.5, d: 'east', pair: [6.5, 10.5] }, { kind: 'i', x: 6.5, y: 10.5, d: 'east', pair: [9.5, 10.5] }])],
    ['it holds items', curve('north', 'east', [b(9.5, 10.5, 'east', 'copper-ore')])],
    ['the line is empty', curve('north', 'east', [stub], '')],
    ['no piece behind', curve('north', 'east', [])],
  ];
  for (const [what, parts] of cases) {
    const line = await read(parts);
    assert.equal(line.stubs, undefined, what);
    assert.ok(!lineText(line).includes('side-load'), what);
  }
});

test('a piece that a recycler or an assembler ejects onto is not named', { skip: NO_LUA }, async () => {
  for (const kind of ['rec', 'asm'] as const) assert.equal((await read(curve('north', 'east', [stub, { kind, x: 9.5, y: 10.5 }]))).stubs, undefined, kind);
  // a machine with no drop position of its own feeds nothing
  assert.equal((await read(curve('north', 'east', [stub, { kind: 'asm', x: 9.5, y: 10.5, nodrop: true }]))).stubs?.length, 1);
});

test('a piece that a ghost will drop on is not named: the feed is half built', { skip: NO_LUA }, async () => {
  for (const kind of ['ins', 'drill', 'rec', 'asm'] as const) {
    assert.equal((await read(curve('north', 'east', [stub, { kind, x: 9.5, y: 10.5, ghost: true }]))).stubs, undefined, kind);
  }
});

test('a neighbour read that throws still returns the line', { skip: NO_LUA }, async () => {
  const line = (await beltLine(world(curve('north', 'east', [stub]), true), 'a1', { x: 11.5, y: 10.5 }))!;
  assert.equal(line.stubs, undefined);
  assert.ok(line.belts > 1);
});
