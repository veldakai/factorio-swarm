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
/** kind: b belt, i underground entrance, o underground exit, sp splitter (one tile here; `also` is its second), ins inserter, drill, rec recycler, asm
 *  assembler (all drop at x, y unless `put` says where; asm with `nodrop` has no drop position), furnace and efurnace (a burner and
 *  an electric one). pick: where an inserter takes from. ghost: it only stands as a ghost. */
type Part = { also?: [number, number]; pick?: [number, number]; put?: [number, number]; kind: 'b' | 'i' | 'o' | 'sp' | 'ins' | 'drill' | 'rec' | 'asm' | 'furnace' | 'efurnace' | 'chest' | 'lab' | 'tree' | 'tile'; recipe?: string[]; ghost?: boolean; nodrop?: boolean; x: number; y: number; d?: Dir; item?: string; pair?: [number, number] };
const b = (x: number, y: number, d: Dir, item?: string): Part => ({ kind: 'b', x, y, d, item });

const lit = (v: unknown): string => Array.isArray(v) ? `{${v.map(lit).join(',')}}` : v && typeof v === 'object'
  ? `{${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `[${JSON.stringify(k)}]=${lit(x)}`).join(',')}}` : JSON.stringify(v);

const WORLD = `
local P = {force = {name = 'player', is_chunk_charted = function() return true end, is_chunk_visible = function() return true end}}
local all, grid = {}, {}
local function k(x, y) return math.floor(x) .. ',' .. math.floor(y) end
local V = {[0] = {0, -1}, [4] = {1, 0}, [8] = {0, 1}, [12] = {-1, 0}}
local TYPE = {b = 'transport-belt', i = 'underground-belt', o = 'underground-belt', sp = 'splitter', ins = 'inserter', drill = 'mining-drill', rec = 'furnace', asm = 'assembling-machine', furnace = 'furnace', efurnace = 'furnace', chest = 'container', lab = 'lab', tree = 'tree', tile = 'tile-ghost'}
for n, p in ipairs(PARTS) do
  local e = {unit_number = n, type = p.ghost and 'entity-ghost' or TYPE[p.kind], ghost_type = p.ghost and TYPE[p.kind] or nil, name = TYPE[p.kind], force = P.force, direction = p.d or 0, position = {x = p.x, y = p.y},
    belt_to_ground_type = p.kind == 'i' and 'input' or p.kind == 'o' and 'output' or nil, pair = p.pair}
  local proto = {burner_prototype = p.kind == 'furnace' and {} or nil}
  if p.ghost then e.ghost_prototype, e.prototype = proto, {} else e.prototype = proto end
  local q = p.also or {p.x, p.y}
  e.also = p.also
  if p.recipe then e.get_recipe = function() local l = {} for _, x in ipairs(p.recipe) do l[#l + 1] = {type = x == 'water' and 'fluid' or 'item', name = x} end return {ingredients = l} end
  else e.get_recipe = function() return nil end end
  e.bounding_box = {left_top = {x = p.x - 0.4, y = p.y - 0.4}, right_bottom = {x = q[1] + 0.4, y = q[2] + 0.4}}
  e.belt_neighbours = {inputs = {}, outputs = {}}
  e.get_max_transport_line_index = function() return 2 end
  e.get_transport_line = function(i) return {get_contents = function() return p.item and p.item ~= '' and i == 2 and {{name = p.item}} or {} end} end
  if p.kind ~= 'b' and p.kind ~= 'i' and p.kind ~= 'o' and p.kind ~= 'sp' then
    e.drop_position = not p.nodrop and (p.put and {x = p.put[1], y = p.put[2]} or e.position) or nil
    e.pickup_position = p.pick and {x = p.pick[1], y = p.pick[2]} or {x = -999, y = -999}
  elseif not p.ghost then grid[k(p.x, p.y)] = e grid[k(q[1], q[2])] = e end
  all[#all + 1] = e
end
for _, e in ipairs(all) do
  if e.pair then e.underground_belt_neighbour = grid[k(e.pair[1], e.pair[2])] end
  if grid[k(e.position.x, e.position.y)] == e and e.belt_to_ground_type ~= 'input' then
    for _, t in ipairs({{e.position.x, e.position.y}, e.also}) do
      local u = grid[k(t[1] + V[e.direction][1], t[2] + V[e.direction][2])]
      if u and math.abs(u.direction - e.direction) ~= 8 then
        table.insert(e.belt_neighbours.outputs, u)
        table.insert(u.belt_neighbours.inputs, e)
      end
    end
  end
end
P.surface = {find_entities_filtered = function(f)
  if f.position and not f.type then
    local at = {}
    for _, e in ipairs(all) do if k(e.position.x, e.position.y) == k(f.position[1], f.position[2]) then at[#at + 1] = e end end
    return at
  end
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
      assert.match(lineText(line), /transport-belt piece at 9\.5, 10\.5 is empty and feeds the tile 10\.5, 10\.5 from behind: the line from the side fills one lane only; if the other lane is not wanted for something else, take the piece up$/);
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
    assert.ok(!lineText(line).includes('one lane only'), what);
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
  assert.match(line.stub_error!, /the neighbour read failed$/);
  assert.match(lineText(line), /\. belt hint broke: the neighbour read failed$/);
});

// The smelting row: all east, ore from the south into 10.5,10.5, an empty piece behind it on purpose, the row going on to x = 10 + n.
const row = (n: number, extra: Part[] = [], at: Record<number, string> = {}): Part[] => [
  stub, b(10.5, 11.5, 'north', 'iron-ore'), b(10.5, 12.5, 'north', 'iron-ore'),
  ...Array.from({ length: n }, (_, i) => b(10.5 + i, 10.5, 'east', at[i] ?? 'iron-ore')), ...extra,
];
/** A machine north of the row at x, and the inserter that takes from the row into it. */
const tap = (x: number, kind: 'furnace' | 'efurnace', ghost = false): Part[] => [
  { kind, x, y: 8.5, ghost }, { kind: 'ins', x, y: 9.5, pick: [x, 10.5], put: [x, 8.5], ghost },
];
const named = async (parts: Part[]) => (await read(parts)).stubs?.length ?? 0;

test('a row whose free lane gets another item further on is not named', { skip: NO_LUA }, async () => {
  assert.equal(await named(row(60, [], { 45: 'solid-fuel' })), 0);
  assert.equal(await named(row(60)), 1); // the same row without the fuel
});

test('a row that feeds burner furnaces is not named, though the fuel lane is empty', { skip: NO_LUA }, async () => {
  assert.equal(await named(row(30, tap(20.5, 'furnace'))), 0);
  assert.equal(await named(row(30, tap(20.5, 'furnace', true))), 0);
  assert.equal(await named(row(30, tap(20.5, 'efurnace'))), 1);
});

test('a row that something else loads further on is not named', { skip: NO_LUA }, async () => {
  const cases: [string, Part][] = [
    ['a belt from the side', b(30.5, 9.5, 'south')],
    ['a ghost belt from the side', { ...b(30.5, 9.5, 'south'), ghost: true }],
    ['an inserter', { kind: 'ins', x: 30.5, y: 10.5 }],
    ['a ghost inserter', { kind: 'ins', x: 30.5, y: 10.5, ghost: true }],
    ['a machine', { kind: 'rec', x: 30.5, y: 10.5 }],
  ];
  for (const [what, part] of cases) assert.equal(await named(row(40, [part])), 0, what);
});

test('a row longer than the walk follows is not named: the rest is unknown', { skip: NO_LUA }, async () => {
  assert.equal(await named(row(1500)), 1);
  assert.equal(await named(row(1501)), 0);
});

test('a trunk of one item that ends, joins another belt or enters a splitter is named', { skip: NO_LUA }, async () => {
  assert.equal(await named(row(20)), 1);
  // it side-loads a belt that carries something else and serves furnaces: that is past the trunk
  const joined: Part[] = [
    b(30.5, 9.5, 'south', 'coal'), b(30.5, 10.5, 'south', 'coal'), b(30.5, 11.5, 'south', 'coal'),
    { kind: 'ins', x: 31.5, y: 11.5, pick: [30.5, 11.5], put: [32.5, 11.5] }, { kind: 'furnace', x: 32.5, y: 11.5 },
  ];
  assert.equal(await named(row(20, joined)), 1);
  // an ore row, a splitter, then coal and a furnace: what the free lane is for lies past the splitter
  assert.equal(await named(row(20, [{ kind: 'sp', x: 30.5, y: 10.5, d: 'east', item: 'coal' }, b(31.5, 10.5, 'east', 'coal'), ...tap(31.5, 'furnace')])), 0);
});

// The row of 20 (it ends at x = 29.5), a splitter on two tiles, and two belts past it.
const split = (extra: Part[] = [], second: string = 'iron-ore'): Part[] => row(20, [
  { kind: 'sp', x: 30.5, y: 10.5, also: [30.5, 11.5], d: 'east', item: 'iron-ore' },
  b(31.5, 10.5, 'east', 'iron-ore'), b(31.5, 11.5, 'east', second), b(32.5, 11.5, 'east', second), ...extra,
]);

test('every output of a splitter is followed, and another input of it makes the lane wanted', { skip: NO_LUA }, async () => {
  assert.equal(await named(split()), 1); // one item to belts that end without machines
  assert.equal(await named(split([], 'coal')), 0, 'coal on the second output');
  const taps: Part[] = [{ kind: 'furnace', x: 32.5, y: 13.5 }, { kind: 'ins', x: 32.5, y: 12.5, pick: [32.5, 11.5], put: [32.5, 13.5] }];
  assert.equal(await named(split(taps)), 0, 'a furnace on the second output');
  assert.equal(await named(split([b(29.5, 11.5, 'east')])), 0, 'another input');
});

test('a ghost belt ahead or an entrance without its exit leaves the rest unknown', { skip: NO_LUA }, async () => {
  assert.equal(await named(row(20, [{ ...b(30.5, 10.5, 'east'), ghost: true }])), 0, 'ghost ahead');
  assert.equal(await named(row(20, [{ kind: 'i', x: 30.5, y: 10.5, d: 'east', item: 'iron-ore' }])), 0, 'no exit');
});

test('an inserter that takes from the line into nothing leaves the use unknown', { skip: NO_LUA }, async () => {
  for (const ghost of [false, true]) assert.equal(await named(row(30, [{ kind: 'ins', x: 20.5, y: 9.5, pick: [20.5, 10.5], put: [20.5, 8.5], ghost }])), 0, `ghost ${ghost}`);
});

test('the walk bound is shared: once used up, no later candidate is named', { skip: NO_LUA }, async () => {
  // a second empty piece upstream, behind a curve in the line that joins from the south
  const second: Part[] = [b(10.5, 13.5, 'north', 'iron-ore'), b(10.5, 14.5, 'north'), b(9.5, 13.5, 'east', 'iron-ore')];
  assert.equal(await named(row(20, second)), 2);
  assert.equal(await named(row(1501, second)), 0);
});

/** The row of 30, and an inserter at 20.5 that takes from it and puts onto `into`. */
const feeding = (into: Part[], ghost = false) => row(30, [{ kind: 'ins', x: 20.5, y: 9.5, pick: [20.5, 10.5], put: [20.5, 8.5], ghost }, ...into]);
const at = (kind: Part['kind'], extra: Partial<Part> = {}): Part => ({ kind, x: 20.5, y: 8.5, ...extra });

// Each case by name, so that a failure lists all the cases that went wrong.
const stubsOf = async (cases: Record<string, Part[]>) => Object.fromEntries(await Promise.all(Object.entries(cases).map(async ([k, parts]) => [k, await named(parts)] as const)));

test('only a machine or a container at the drop position says what an inserter is for', { skip: NO_LUA }, async () => {
  assert.deepEqual(await stubsOf({
    tree: feeding([at('tree')]), tileGhost: feeding([at('tile')]), belt: feeding([b(20.5, 8.5, 'east')]), ghostBelt: feeding([{ ...b(20.5, 8.5, 'east'), ghost: true }]),
    chest: feeding([at('chest')]), ghostChest: feeding([at('chest', { ghost: true })], true), electricFurnace: feeding([at('efurnace')]),
  }), { tree: 0, tileGhost: 0, belt: 0, ghostBelt: 0, chest: 1, ghostChest: 1, electricFurnace: 1 });
});

test('a machine that may need something the side line does not carry keeps the free lane wanted', { skip: NO_LUA }, async () => {
  const asm = (recipe: string[] | undefined, ghost = false) => feeding([at('asm', { ghost, recipe })], ghost);
  assert.deepEqual(await stubsOf({
    twoSolids: asm(['iron-ore', 'copper-plate']), twoSolidsGhost: asm(['iron-ore', 'copper-plate'], true),
    oneSolid: asm(['iron-ore', 'water']), oneSolidGhost: asm(['iron-ore', 'water'], true),
    noRecipe: asm(undefined), lab: feeding([at('lab')]),
  }), { twoSolids: 0, twoSolidsGhost: 0, oneSolid: 1, oneSolidGhost: 1, noRecipe: 0, lab: 0 });
});
