// Unit: look_by_hand never calls a machine automatic that a hand feeds. The read's own Lua runs here (in a local lua, on a made-up world),
// and every supply it accepts has a twin that hands fill. A member the world does not know is an error, as in the game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { assess, readByHand, PACK_STOCK, WALK, WALK_ALL } from '../../src/by-hand.ts';

const skip = spawnSync('lua', ['-v']).status === 0 ? false : 'no lua on this machine';
type At = [number, number];
type E = {
  type: string; x: number; y: number; /** 0 north, 4 east, 8 south, 12 west */ d?: number;
  /** What lies on a belt piece. */ on?: string[];
  /** The other end of an underground belt; exit: this is the end that comes out. */ pair?: At; exit?: boolean;
  /** Where an inserter takes, where it or a drill puts. */ from?: At; to?: At;
  /** What a drill mines; what a machine needs and makes. */ ore?: string; needs?: string[]; makes?: string[];
  /** A chest or landing pad: contents, requests, logistic mode. */ holds?: Record<string, number>; asks?: string[]; mode?: string; /** A requester chest set to request from buffer chests. */ buffers?: boolean; /** The status the game gives it. */ status?: string; /** What its first fluid box holds. */ fluid?: number; /** An inserter, by the places of what it takes from and puts into (what the game knows as its targets). */ links?: [At, At];
};
type Net = { robots: number; storage?: string[]; buffer?: string[]; passive?: string[]; active?: string[] };

const lit = (v: unknown): string => Array.isArray(v) ? '{' + v.map(lit).join(',') + '}' : v && typeof v === 'object'
  ? '{' + Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => '[' + JSON.stringify(k) + ']=' + lit(x)).join(',') + '}' : JSON.stringify(v);

const WORLD = `
local STATUS = {working = 1, no_fuel = 2, no_input_fluid = 3, fluid_ingredient_shortage = 4}
defines = {entity_status = STATUS}
local F = {name = 'player', is_chunk_charted = function() return true end, is_chunk_visible = function() return true end}
F.find_logistic_network_by_position = function()
  if not NET then return nil end
  local function has(list, n) for _, i in ipairs(list or {}) do if i == n then return 5 end end return 0 end
  -- as measured on 2.1.28: 'providers' has the buffer chests in it, the points of the provider chests do not
  local function points(list)
    local c = {} for i, n in ipairs(list or {}) do c[i] = {name = n, quality = 'normal', count = 5} end
    return {{owner = {type = 'logistic-container', get_inventory = function() return {get_contents = function() return c end} end}}}
  end
  return {all_logistic_robots = NET.robots, network_id = 1, passive_provider_points = points(NET.passive), active_provider_points = points(NET.active),
    get_item_count = function(n, member)
      local s, p = has(NET.storage, n), has(NET.buffer, n) + has(NET.passive, n) + has(NET.active, n)
      if member == 'storage' then return s elseif member == 'providers' then return p end
      return s + p
    end}
end
local walked = 0
local all, grid = {}, {}
local function k(x, y) return math.floor(x) .. ',' .. math.floor(y) end
local V = {[0] = {0, -1}, [4] = {1, 0}, [8] = {0, 1}, [12] = {-1, 0}}
local MAYBE_NIL = {burner = 1, status = 1, mining_target = 1, drop_target = 1, pickup_target = 1, previous_recipe = 1, underground_belt_neighbour = 1}
local function products(list) local o = {} for _, n in ipairs(list or {}) do o[#o + 1] = {type = 'item', name = n} end return o end
for n, p in ipairs(PARTS) do
  local e = {unit_number = n, type = p.type, name = p.type, force = F, position = {x = p.x, y = p.y}}
  local belt = p.type == 'transport-belt' or p.type == 'underground-belt' or p.type == 'splitter'
  local tiles = {{p.x, p.y}}
  if belt then
    e.direction, e.nb = p.d, {inputs = {}, outputs = {}}
    if p.type == 'splitter' then tiles = p.d % 8 == 0 and {{p.x - 0.5, p.y}, {p.x + 0.5, p.y}} or {{p.x, p.y - 0.5}, {p.x, p.y + 0.5}} end
    if p.type == 'underground-belt' then e.belt_to_ground_type = p.exit and 'output' or 'input' end
    e.get_max_transport_line_index = function() return 1 end
    e.get_transport_line = function() return {get_contents = function() return products(p.on) end} end
  end
  if p.to then e.drop_position = {x = p.to[1], y = p.to[2]} end
  if p.from then e.pickup_position = {x = p.from[1], y = p.from[2]} end
  if p.ore then e.mining_target = {prototype = {mineable_properties = {products = products({p.ore})}}} end
  if p.needs then e.get_recipe = function() return {name = 'r', ingredients = products(p.needs), products = products(p.makes)} end end
  if p.type == 'assembling-machine' or p.type == 'mining-drill' or p.type == 'lab' or p.type == 'rocket-silo' then e.get_module_inventory = function() return nil end end
  if p.holds then e.get_inventory = function() return {get_contents = function()
    local o = {} for i, c in pairs(p.holds) do o[#o + 1] = {name = i, count = c} end return o end} end end
  if p.type == 'logistic-container' then e.prototype = {logistic_mode = p.mode} end
  if p.mode == 'requester' then e.request_from_buffers = p.buffers or false end
  if p.status then e.status = defines.entity_status[p.status] end
  if p.type == 'boiler' or p.type == 'generator' then
    e.get_fluid = function() return p.fluid and {amount = p.fluid} or nil end
    e.get_fluid_filter = function() return {name = p.type == 'boiler' and 'water' or 'steam'} end
  end
  if p.asks then e.get_logistic_sections = function() return {sections = {{active = true, filters_count = #p.asks,
    get_slot = function(i) return {value = {type = 'item', name = p.asks[i]}, min = 1} end}}} end end
  e.tiles, e.pair = tiles, p.pair
  for _, t in ipairs(tiles) do grid[k(t[1], t[2])] = e end
  all[n] = e
end
for _, e in ipairs(all) do
  if e.pair then e.underground_belt_neighbour = grid[k(e.pair[1], e.pair[2])] end
  if e.nb and e.belt_to_ground_type ~= 'input' then for _, t in ipairs(e.tiles) do
    local u = grid[k(t[1] + V[e.direction][1], t[2] + V[e.direction][2])]
    if u and u.nb and math.abs(u.direction - e.direction) ~= 8 then table.insert(e.nb.outputs, u) table.insert(u.nb.inputs, e) end
  end end
end
for _, e in ipairs(all) do
  setmetatable(e, {__index = function(_, key)
    if key == 'belt_neighbours' and rawget(e, 'nb') then walked = walked + 1 return e.nb end
    if MAYBE_NIL[key] then return nil end
    error(e.type .. ' has no member ' .. key)
  end})
end
local function typed(e, types) if type(types) == 'string' then return e.type == types end for _, t in ipairs(types) do if e.type == t then return true end end end
local surface = {find_entities_filtered = function(q)
  if q.position then
    local e = grid[k(q.position.x or q.position[1], q.position.y or q.position[2])]
    return {e and typed(e, q.type) and e or nil}
  end
  local out = {}
  for _, e in ipairs(all) do
    local p = e.position
    if p.x >= q.area[1][1] and p.x <= q.area[2][1] and p.y >= q.area[1][2] and p.y <= q.area[2][2] and typed(e, q.type) then out[#out + 1] = e end
    if #out == q.limit then break end
  end
  return out
end}
F.current_research = {research_unit_ingredients = {{name = 'automation-science-pack'}}}
defines = {entity_status = STATUS, inventory = {chest = 1, cargo_landing_pad_main = 1}}
prototypes = {recipe = {}, item = setmetatable({}, {__index = function(_, n) return {fuel_value = n == 'coal' and 4 or 0, type = 'item'} end})}
game = {get_player = function() return {force = F, surface = surface} end}
for _, e in ipairs(all) do rawset(e, 'surface', surface) end
for n, p in ipairs(PARTS) do if p.links then
  local e, a, b = all[n], p.links[1], p.links[2]
  rawset(e, 'pickup_target', grid[k(a[1], a[2])]) rawset(e, 'drop_target', grid[k(b[1], b[2])])
end end
local function json(v)
  if type(v) == 'table' then
    local out = {}
    if #v > 0 then for _, x in ipairs(v) do out[#out + 1] = json(x) end return '[' .. table.concat(out, ',') .. ']' end
    for key, x in pairs(v) do out[#out + 1] = '"' .. key .. '":' .. json(x) end
    return '{' .. table.concat(out, ',') .. '}'
  end
  if type(v) == 'string' then return string.format('%q', v) end
  return tostring(v)
end
helpers = {table_to_json = function(v) v.walked = walked return json(v) end}
`;

const SMALL = { left_top: { x: 0, y: -5 }, right_bottom: { x: 20, y: 5 } };
const WIDE = { left_top: { x: -400, y: -50 }, right_bottom: { x: 50, y: 400 } };
let walkedLast = 0;
async function read(parts: E[], box = SMALL, net?: Net) {
  const bridge = { raw: async (r: { code: string }) => {
    const args = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]!);
    const chunk = r.code.slice(r.code.indexOf('\n') + 1);
    const run = spawnSync('lua', ['-'], { input: ['local PARTS = ' + lit(parts), 'local NET = ' + (net ? lit(net) : 'nil'), WORLD, 'local A = ' + lit(args), 'io.write((function()', chunk, 'end)())'].join('\n'), encoding: 'utf8', timeout: 20_000, maxBuffer: 1 << 26 });
    assert.equal(run.status, 0, run.stderr);
    walkedLast = JSON.parse(run.stdout).walked;
    return { ok: true, result: run.stdout };
  } };
  return readByHand(bridge as any, 'a1', box);
}
/** What the machine at 10.5, 2.5 lacks: [] is the verdict automatic. */
async function lacks(parts: E[], box = SMALL, net?: Net): Promise<string[]> {
  const r = await read(parts, box, net);
  assert.equal(r.unread, undefined);
  return assess(r).find((m) => m.x === 10.5 && m.y === 2.5)!.missing;
}
const UNKNOWN = /: unknown, /, HANDS = /that only hands fill/;

const belt = (x: number, y = 0.5, d = 4, on?: string[]): E => ({ type: 'transport-belt', x, y, d, on });
/** A line going east that ends in the area; its piece at the edge (0.5) shows these items. */
const line = (from: number, on?: string[]) => Array.from({ length: 10.5 - from + 1 }, (_, i) => belt(from + i, 0.5, 4, from + i === 0.5 ? on : undefined));
const inserter = (x: number, y: number, from: At, to: At): E => ({ type: 'inserter', x, y, from, to });
const maker = (...needs: string[]): E => ({ type: 'assembling-machine', x: 10.5, y: 2.5, needs, makes: ['product'] });
const user = (item: string) => [maker(item), inserter(10.5, 1.5, [10.5, 0.5], [10.5, 2.5])];
const drill = (x: number, y: number, ore: string, to: At): E => ({ type: 'mining-drill', x, y, ore, to });
/** A chest that hands filled, with the inserter that unloads it onto the belt at x, 0.5. */
const chest = (x: number, item: string): E[] => [{ type: 'container', x, y: -1.5, holds: { [item]: 50 } }, inserter(x, -0.5, [x, -1.5], [x, 0.5])];

test('a belt from outside: a drill feeds it; twin: a chest that hands filled', { skip }, async () => {
  const base = [...line(-39.5, ['iron-ore']), ...user('iron-ore')];
  assert.deepEqual(await lacks([...base, drill(-39.5, -1.5, 'iron-ore', [-39.5, 0.5])]), []);
  const twin = [...base, ...chest(-39.5, 'iron-ore')];
  assert.match((await lacks(twin))[0]!, UNKNOWN);
  assert.match((await lacks(twin, WIDE))[0]!, HANDS);
  assert.match((await lacks(base))[0]!, UNKNOWN); // nothing feeds it
  const other = await lacks([...base, drill(-39.5, -1.5, 'copper-ore', [-39.5, 0.5]), ...chest(-20.5, 'iron-ore')]);
  assert.match(other[0]!, UNKNOWN); // the drill mines something else, the ore is from the chest
});

test('a belt from outside: a machine feeds it; twin: a chest between the machine and the belt', { skip }, async () => {
  const base = [...line(-9.5, ['iron-plate']), ...user('iron-plate'), inserter(-9.5, -0.5, [-9.5, -1.5], [-9.5, 0.5])];
  assert.deepEqual(await lacks([...base, { type: 'furnace', x: -9.5, y: -1.5, needs: ['iron-ore'], makes: ['iron-plate'], }]), []);
  assert.match((await lacks([...base, { type: 'container', x: -9.5, y: -1.5, holds: { 'iron-plate': 9 } }]))[0]!, UNKNOWN);
});

test('a chest that hands filled unloads inside the area onto an empty incoming belt', { skip }, async () => {
  for (const x of [0.5, 1.5, 5.5]) {
    const parts = [...line(-39.5, x === 0.5 ? ['iron-ore'] : undefined).map((b) => b.x === x ? { ...b, on: ['iron-ore'] } : b), ...user('iron-ore'), ...chest(x, 'iron-ore')];
    assert.match((await lacks(parts))[0]!, UNKNOWN, 'unloads at ' + x);
    assert.match((await lacks(parts, WIDE))[0]!, HANDS, 'unloads at ' + x);
    // coal from a drill upstream does not make the ore from the chest a supply
    assert.match((await lacks([...parts, drill(-39.5, -1.5, 'coal', [-39.5, 0.5])]))[0]!, UNKNOWN);
  }
});

test('the walk goes through undergrounds and both sides of a splitter; twin: a chest at the far end', { skip }, async () => {
  const base: E[] = [...line(-3.5, ['iron-ore']), ...user('iron-ore'), { type: 'splitter', x: -4.5, y: 1, d: 4 },
    { type: 'underground-belt', x: -5.5, y: 1.5, d: 4, exit: true, pair: [-9.5, 1.5] }, { type: 'underground-belt', x: -9.5, y: 1.5, d: 4, pair: [-5.5, 1.5] }, belt(-10.5, 1.5)];
  assert.deepEqual(await lacks([...base, drill(-10.5, 3.5, 'iron-ore', [-10.5, 1.5])]), []);
  assert.deepEqual(await lacks([...base, drill(-4.5, 3.5, 'iron-ore', [-4.5, 1.5])]), []);
  assert.match((await lacks([...base, { type: 'container', x: -10.5, y: 3.5, holds: { 'iron-ore': 9 } }, inserter(-10.5, 2.5, [-10.5, 3.5], [-10.5, 1.5])]))[0]!, UNKNOWN);
});

test('a line that leaves the area and comes back is judged by what feeds it inside; twin: a chest', { skip }, async () => {
  // west along y 3.5 out of the area, north, and back in along y 0.5
  const back = [...[4.5, 3.5, 2.5, 1.5, 0.5, -0.5].map((x) => belt(x, 3.5, 12)), ...[3.5, 2.5, 1.5].map((y) => belt(-1.5, y, 0)), ...line(-1.5, ['iron-ore']), ...user('iron-ore')];
  assert.deepEqual(await lacks([...back, drill(4.5, 4.5, 'iron-ore', [4.5, 3.5])]), []);
  assert.match((await lacks([...back, { type: 'container', x: 4.5, y: 4.9, holds: { 'iron-ore': 9 } }, inserter(5.5, 3.5, [4.5, 4.9], [4.5, 3.5])]))[0]!, UNKNOWN);
});

test('the walk ends after WALK pieces', { skip }, async () => {
  const far = 0.5 - WALK;
  const base = [...line(far - 1, ['iron-ore']), ...user('iron-ore')];
  assert.deepEqual(await lacks([...base, drill(far, -1.5, 'iron-ore', [far, 0.5])]), []);
  assert.match((await lacks([...base, drill(far - 1, -1.5, 'iron-ore', [far - 1, 0.5])]))[0]!, UNKNOWN);
});

test('a coal belt of 750 pieces from its drill counts', { skip }, async () => {
  assert.deepEqual(await lacks([...line(-749.5, ['coal']), ...user('coal'), drill(-749.5, -1.5, 'coal', [-749.5, 0.5])]), []);
});

test('all belts together are followed for WALK_ALL pieces, and the read says when that was not enough', { skip }, async () => {
  const rows = WALK_ALL / WALK + 1;
  const parts = Array.from({ length: rows }, (_, r) => Array.from({ length: WALK + 1 }, (_, i) => belt(0.5 - i, 2 * r + 0.5, 4, i ? undefined : ['iron-ore']))).flat();
  const box = { left_top: { x: 0, y: 0 }, right_bottom: { x: 20, y: 40 } };
  const r = await read(parts, box);
  assert.match(r.unread!, /too many belts/);
  // each followed piece is asked for its neighbours once, each edge piece twice
  assert.equal(walkedLast, WALK_ALL + 2 * rows);
  assert.equal((await read(parts.slice(WALK + 1), box)).unread, undefined);
});

const served = (o: Partial<E>, ...needs: string[]): E[] => [maker(...needs), { type: 'logistic-container', x: 10.5, y: 0.5, mode: 'requester', holds: {}, ...o }, inserter(10.5, 1.5, [10.5, 0.5], [10.5, 2.5])];

test('a chest that asks robots counts when their network holds the item; twins: empty network, no robots, no network, only its own stock', { skip }, async () => {
  for (const mode of ['requester', 'buffer']) {
    const parts = served({ mode, asks: ['iron-plate'], holds: { 'iron-plate': 50 } }, 'iron-plate');
    for (const at of ['storage', 'passive', 'active']) assert.deepEqual(await lacks(parts, SMALL, { robots: 1, [at]: ['iron-plate'], buffer: ['iron-plate'] }), [], mode + ' ' + at);
    for (const net of [{ robots: 1 }, { robots: 0, storage: ['iron-plate'] }, { robots: 1, storage: ['copper-plate'] }, undefined]) {
      assert.match((await lacks(parts, SMALL, net))[0]!, /^iron-plate: unknown, a chest that asks robots/, mode + ' ' + JSON.stringify(net));
    }
    const only = (await lacks(parts, SMALL, { robots: 1, buffer: ['iron-plate'], passive: ['copper-plate'] }))[0]!;
    assert.match(only, mode === 'buffer' ? /^iron-plate: unknown, a chest that asks robots/ : /^iron-plate: unknown, a requester chest that asks for it and does not take from buffer chests, where it lies: chest_request sets the tick/);
  }
  assert.match((await lacks(served({ asks: ['coal'], holds: { 'iron-plate': 50 } }, 'iron-plate'), SMALL, { robots: 1, storage: ['iron-plate'] }))[0]!, HANDS);
});

test('a requester chest set to request from buffer chests counts their stock; twins: the flag off, a buffer chest', { skip }, async () => {
  const net = { robots: 1, buffer: ['iron-plate'] };
  const parts = (o: Partial<E>) => served({ asks: ['iron-plate'], ...o }, 'iron-plate');
  assert.deepEqual(await lacks(parts({ buffers: true }), SMALL, net), []);
  assert.match((await lacks(parts({ buffers: false }), SMALL, net))[0]!, UNKNOWN);
  assert.match((await lacks(parts({ mode: 'buffer', buffers: true, holds: { 'iron-plate': 50 } }), SMALL, net))[0]!, UNKNOWN);
  const round = [...parts({ buffers: false }), { type: 'inserter', x: 9.5, y: 0.5, from: [10.5, 0.5] as At, to: [8.5, 0.5] as At, links: [[10.5, 0.5], [8.5, 0.5]] as [At, At] }, { type: 'logistic-container', x: 8.5, y: 0.5, mode: 'buffer', holds: {}, asks: ['iron-plate'] }];
  assert.match((await lacks(round, SMALL, net))[0]!, /where it lies: leave the tick off, robots would carry its iron-plate round/);
  assert.match((await lacks(parts({ buffers: true }), SMALL, { robots: 0, buffer: ['iron-plate'] }))[0]!, UNKNOWN);
});

test('a rocket silo with one robot and an empty network is not automatic', { skip }, async () => {
  const needs = ['low-density-structure', 'rocket-fuel', 'processing-unit'];
  const parts = served({ asks: needs }, ...needs).map((p) => p.type === 'assembling-machine' ? { ...p, type: 'rocket-silo' } : p);
  const got = await lacks(parts, SMALL, { robots: 1 });
  assert.equal(got.length, 3);
  for (const m of got) assert.match(m, UNKNOWN);
  assert.deepEqual(await lacks(parts, SMALL, { robots: 1, storage: needs }), []);
});

test('a landing pad counts for what it asks for and holds; twins: put in by hand, asked for in vain', { skip }, async () => {
  const pad = (holds: Record<string, number>, asks: string[]) => served({ type: 'cargo-landing-pad', mode: undefined, holds, asks }, 'tungsten-ore');
  assert.deepEqual(await lacks(pad({ 'tungsten-ore': 5 }, ['tungsten-ore'])), []);
  assert.match((await lacks(pad({ 'tungsten-ore': 5 }, [])))[0]!, UNKNOWN);
  assert.match((await lacks(pad({}, ['tungsten-ore'])))[0]!, UNKNOWN);
  assert.match((await lacks(pad({}, [])))[0]!, /holds none of it and has no request/);
});

test('a stock of packs counts from PACK_STOCK on; twin: one less', { skip }, async () => {
  const stock = (n: number): E[] => [{ type: 'lab', x: 10.5, y: 2.5 }, { type: 'container', x: 10.5, y: 0.5, holds: { 'automation-science-pack': n } }, inserter(10.5, 1.5, [10.5, 0.5], [10.5, 2.5])];
  assert.deepEqual(await lacks(stock(PACK_STOCK)), []);
  assert.match((await lacks(stock(PACK_STOCK - 1)))[0]!, HANDS);
});

test('a boiler that works and a turbine are read as dry with less than one unit in them; one with a unit, or one that lacks fuel, is not', { skip }, async () => {
  const r = await read([1, 2, 3, 4].map((x, i): E => ({ type: 'boiler', x, y: 0.5, status: i === 3 ? 'no_fuel' : 'working', fluid: [undefined, 0.9, 1, undefined][i] }))
    .concat([6, 7].map((x, i): E => ({ type: 'generator', x, y: 0.5, status: 'no_input_fluid', fluid: i ? 1 : undefined }))));
  assert.deepEqual(r.parts.map((p) => [p.type, p.x, p.dry]), [['boiler', 1, 'water'], ['boiler', 2, 'water'], ['boiler', 3, undefined], ['boiler', 4, undefined], ['generator', 6, 'steam']], 'a turbine with steam is not listed');
});
