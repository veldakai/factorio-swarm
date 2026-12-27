// Unit: a foreign item in a chest that feeds a line is refused, and one that blocks a feed is named (rig/src/feed-chest.ts). The reads' own
// Lua runs here, in a local lua on a made-up world; a member the world does not know is an error, as in the game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chestFeeds, chestNote, chestRefusal, mayGoIn, feedBack, fuelWay, heldUpLines, type HeldUp } from '../../src/feed-chest.ts';
import { readStops, stopLines, STOP_WALK } from '../../src/stops.ts';
import { Player } from '../../src/player.ts';

const skip = spawnSync('lua', ['-v'], { timeout: 5000 }).status === 0 ? false : 'no lua on this machine';
type At = [number, number];
type Filter = { mode: 'whitelist' | 'blacklist'; items: string[] };
type E = {
  type: string; name?: string; x: number; y: number; /** Side in tiles. */ size?: number; /** Belts: 0 north, 4 east, 8 south, 12 west. */ d?: number;
  on?: Record<string, number>; from?: At; to?: At; hand?: [string, number]; filter?: Filter; status?: string;
  holds?: Record<string, number>; needs?: string[]; burner?: boolean; unseen?: boolean; full?: boolean; /** Loader that empties the chest there. */ of?: At; /** Drills: what they dig. */ ore?: string;
  /** What its recipe gives. */ makes?: string[]; /** A chest: open slots in front of the red bar; its logistic mode. */ bar?: number; mode?: string; /** The player does not see its chunk now. */ dark?: boolean;
};
const lit = (v: unknown): string => Array.isArray(v) ? '{' + v.map(lit).join(',') + '}' : v && typeof v === 'object'
  ? '{' + Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => '[' + JSON.stringify(k) + ']=' + lit(x)).join(',') + '}' : JSON.stringify(v);

const WORLD = `
local DARK = {}
local F = {is_chunk_charted = function() return true end, is_chunk_visible = function(_, c) return not DARK[c[1] .. ',' .. c[2]] end,
  find_logistic_network_by_position = function() return {all_logistic_robots = 3} end,
  current_research = {research_unit_ingredients = {{name = 'automation-science-pack'}, {name = 'chemical-science-pack'}}}}
local HID = {} -- another force's: the player is shown nothing of it
local all, grid = {}, {}
local function k(x, y) return math.floor(x) .. ',' .. math.floor(y) end
local V = {[0] = {0, -1}, [4] = {1, 0}, [8] = {0, 1}, [12] = {-1, 0}}
local MAYBE_NIL = {drop_target = 1, pickup_target = 1, previous_recipe = 1, underground_belt_neighbour = 1, loader_filter_mode = 1, inserter_filter_mode = 1, loader_container = 1, mining_target = 1}
local STATUS = {'working', 'missing_science_packs', 'item_ingredient_shortage', 'waiting_for_space_in_destination', 'no_fuel', 'waiting_for_source_items', 'no_minable_resources', 'no_power', 'full_output', 'no_ingredients'}
defines = {entity_status = {}, inventory = {chest = 1, lab_input = 2, crafter_input = 3, crafter_output = 4}}
for i, n in ipairs(STATUS) do defines.entity_status[n] = i end
local function stock(holds, full, bar)
  return setmetatable({supports_bar = function() return bar ~= nil end, get_bar = function() return bar + 1 end,
    get_contents = function() local o = {} for n, c in pairs(holds or {}) do o[#o + 1] = {name = n, count = c} end return o end,
    get_item_count = function(n) return holds and holds[n] or 0 end, count_empty_stacks = function() return full and 0 or 5 end}, {__len = function() return 32 end})
end
for n, p in ipairs(PARTS) do
  local h = (p.size or 1) / 2
  local e = {unit_number = n, type = p.type, name = p.name or p.type, force = p.unseen and HID or F, position = {x = p.x, y = p.y},
    status = defines.entity_status[p.status or 'working'], bounding_box = {left_top = {x = p.x - h + 0.1, y = p.y - h + 0.1}, right_bottom = {x = p.x + h - 0.1, y = p.y + h - 0.1}},
    prototype = {burner_prototype = p.burner and {fuel_categories = {chemical = true}} or nil, lab_inputs = p.type == 'lab' and {'automation-science-pack', 'chemical-science-pack'} or nil}}
  if p.d then
    e.direction, e.belt_neighbours = p.d, {inputs = {}, outputs = {}}
    e.get_max_transport_line_index = function() return 1 end
    e.get_transport_line = function() return stock(p.on) end
  end
  if p.from and p.type ~= 'mining-drill' then
    e.pickup_position, e.drop_position = {x = p.from[1], y = p.from[2]}, {x = p.to[1], y = p.to[2]}
    e.held_stack = p.hand and {valid_for_read = true, name = p.hand[1], count = p.hand[2]} or {valid_for_read = false}
    e.use_filters = p.filter ~= nil
    e.filter_slot_count = 5
    e.get_control_behavior = function() return nil end
    if p.filter then e.inserter_filter_mode = p.filter.mode e.get_filter = function(i) return p.filter.items[i] and {name = p.filter.items[i]} or nil end end
  end
  if p.type == 'mining-drill' then e.drop_position = {x = p.to[1], y = p.to[2]} if p.ore then e.mining_target = {name = p.ore} end end
  if p.of then e.loader_type = 'output' e.loader_filter_mode = 'none' end
  e.of = p.of
  if p.type == 'container' or p.type == 'logistic-container' or p.type == 'lab' or p.needs then e.get_inventory = function() return stock(p.holds, p.full, p.bar) end end
  if p.mode then e.prototype.logistic_mode = p.mode end
  if p.dark then DARK[math.floor(p.x / 32) .. ',' .. math.floor(p.y / 32)] = true end
  if p.type == 'assembling-machine' or p.type == 'furnace' then e.get_recipe = function()
    if not p.needs then return nil end
    local o = {} for _, i in ipairs(p.needs) do o[#o + 1] = {type = 'item', name = i, amount = 1} end
    local m = {} for _, i in ipairs(p.makes or {}) do m[#m + 1] = {type = 'item', name = i, amount = 1} end return {ingredients = o, products = m} end end
  for x = math.floor(p.x - h + 0.1), math.ceil(p.x + h - 0.1) - 1 do for y = math.floor(p.y - h + 0.1), math.ceil(p.y + h - 0.1) - 1 do grid[k(x, y)] = e end end
  all[n] = e
end
for _, e in ipairs(all) do
  if e.direction then
    local u = grid[k(e.position.x + V[e.direction][1], e.position.y + V[e.direction][2])]
    if u and u.direction and math.abs(u.direction - e.direction) ~= 8 then table.insert(e.belt_neighbours.outputs, u) table.insert(u.belt_neighbours.inputs, e) end
  end
  if e.of then e.loader_container = grid[k(e.of[1], e.of[2])] end
end
for _, e in ipairs(all) do setmetatable(e, {__index = function(_, key)
  if MAYBE_NIL[key] then return nil end
  error(e.type .. ' has no member ' .. key)
end}) end
local finds = 0
local function typed(e, t) if not t then return true end if type(t) == 'string' then return e.type == t end for _, x in ipairs(t) do if e.type == x then return true end end end
local surface = {find_entities_filtered = function(q)
  finds = finds + 1
  local out = {}
  if q.position then local e = grid[k(q.position.x or q.position[1], q.position.y or q.position[2])] return {e and typed(e, q.type) and e or nil} end
  for _, e in ipairs(all) do
    local b = e.bounding_box
    if b.right_bottom.x >= q.area[1][1] and b.left_top.x <= q.area[2][1] and b.right_bottom.y >= q.area[1][2] and b.left_top.y <= q.area[2][2] and typed(e, q.type) and (not q.name or e.name == q.name) then out[#out + 1] = e end
  end
  return out
end}
for _, e in ipairs(all) do rawset(e, 'surface', surface) end
prototypes = {recipe = {}, item = setmetatable({}, {__index = function(_, n) return {type = n:find('magazine') and 'ammo' or 'item', fuel_categories = n == 'coal' and {'chemical'} or nil} end})}
game = {get_player = function() return {force = F, surface = surface, position = {x = ME[1], y = ME[2]}, zoom = 1, display_density_scale = 1,
  can_reach_entity = function(e) return math.abs(e.position.x - ME[1]) + math.abs(e.position.y - ME[2]) <= 10 end} end}
local function json(v)
  if type(v) == 'table' then
    local out = {}
    if #v > 0 then for _, x in ipairs(v) do out[#out + 1] = json(x) end return '[' .. table.concat(out, ',') .. ']' end
    for key, x in pairs(v) do out[#out + 1] = '"' .. key .. '":' .. json(x) end
    return '{' .. table.concat(out, ',') .. '}'
  end
  if type(v) == 'string' then return string.format('%q', v) end
  if type(v) == 'number' and v == math.floor(v) then return string.format('%d', v) end
  return tostring(v)
end
helpers = {table_to_json = json}
`;

const SCREEN = { w: 1280, h: 720, pxPerPt: 1 };
let ms = 0;
const bridgeOf = (parts: E[], me: At = [27, 117]) => ({ raw: async (r: { code: string }) => {
  const args = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]!), chunk = r.code.slice(r.code.indexOf('\n') + 1);
  const run = spawnSync('lua', ['-'], { input: ['local PARTS = ' + lit(parts), 'local ME = ' + lit(me), WORLD, 'local A = ' + lit(args), 'local t0 = os.clock()', 'local out = (function()', chunk, 'end)()', 'io.stderr:write((os.clock() - t0) * 1000)', 'io.write(out)'].join('\n'), encoding: 'utf8', timeout: 20_000 });
  assert.equal(run.status, 0, run.stderr);
  ms = Number(run.stderr);
  return { ok: true, result: run.stdout };
} }) as any;
const ask = (parts: E[], item = 'firearm-magazine', me?: At) => chestFeeds(bridgeOf(parts, me), 'a1', { x: 29.5, y: 114.5 }, item, SCREEN);

const MAG = 'firearm-magazine', BLUE = 'chemical-science-pack';
const chest = (holds: Record<string, number>, over: Partial<E> = {}): E => ({ type: 'container', name: 'steel-chest', x: 29.5, y: 114.5, holds, ...over });
const feeder = (over: Partial<E> = {}): E => ({ type: 'inserter', x: 28.5, y: 114.5, from: [29.5, 114.5], to: [27.3, 114.5], ...over });
const belt = (x: number, on?: Record<string, number>, y = 114.5, d = 12): E => ({ type: 'transport-belt', x, y, d, on });
const lab = (x: number, y: number, over: Partial<E> = {}): E => ({ type: 'lab', x, y, size: 3, status: 'missing_science_packs', holds: { 'automation-science-pack': 3 }, ...over });
/** The case of 2026-12-24: a chest of packs, its inserter, a belt of three tiles going west, a lab above it and one behind that lab. */
const line = (on: Record<string, number>[] = [], hand?: [string, number]): E[] => [
  feeder(hand ? { hand, status: 'waiting_for_space_in_destination' } : {}), belt(27.5, on[2]), belt(26.5, on[1]), belt(25.5, on[0]),
  { type: 'inserter', x: 25.5, y: 113.5, from: [25.5, 114.5], to: [25.5, 112.3] }, lab(25.5, 111.5),
  { type: 'inserter', x: 23.5, y: 111.5, from: [24.5, 111.5], to: [22.3, 111.5] }, lab(21.5, 111.5)];
const packs = chest({ [BLUE]: 3000 });

test('magazines into the chest that feeds the lab belt: refused, with what it feeds and where to put them', { skip }, async () => {
  const r = await ask([packs, ...line()]);
  assert.deepEqual(r!.feeds, [{ name: 'lab', count: 2 }]);
  assert.equal(chestRefusal(r!, MAG), 'the steel-chest at 29.5,114.5 feeds 2 labs (the inserter at 28.5,114.5 takes from it), and nothing there uses firearm-magazine: it would block the feed. ' +
    'Put it into a chest nothing takes from, or place a new one (insert_into with mixed true only for a mixed feed on purpose)');
  const beside: E[] = [{ type: 'container', name: 'iron-chest', x: 33.5, y: 118.5, holds: { wood: 1 } }, { type: 'container', name: 'wooden-chest', x: 35.5, y: 118.5, holds: { [MAG]: 9 } }];
  assert.deepEqual((await ask([packs, ...line(), ...beside]))!.free, { name: 'wooden-chest', x: 35.5, y: 118.5 }, 'one that holds the item goes before a nearer one');
  assert.deepEqual((await ask([packs, ...line(), beside[0]!, { ...beside[1]!, full: true }]))!.free, { name: 'iron-chest', x: 33.5, y: 118.5 }, 'a full one is no place');
  const taken: E = { type: 'inserter', x: 34.5, y: 118.5, from: [33.5, 118.5], to: [36.3, 118.5] };
  assert.equal((await ask([packs, ...line(), beside[0]!, taken]))!.free, undefined, 'one an inserter empties is no place');
});

test('what goes in: an item the line uses, also one the chest holds already, an empty chest, a chest out of reach', { skip }, async () => {
  assert.equal(await ask([packs, ...line()], 'automation-science-pack'), undefined);
  assert.equal(await ask([packs, ...line()], BLUE), undefined);
  assert.equal(await ask([chest({}), ...line()]), undefined);
  assert.equal(await ask([packs]), undefined, 'nothing takes from it');
  assert.equal(await ask([packs, ...line()], MAG, [60, 114.5]), undefined);
});

test('a stray one is no permission: a pack chest with 1 magazine takes no more of them, a mixed chest takes what its line uses', { skip }, async () => {
  assert.deepEqual((await ask([chest({ [BLUE]: 3000, [MAG]: 1 }), ...line()]))!.feeds, [{ name: 'lab', count: 2 }]);
  assert.ok(await ask([chest({ [MAG]: 1 }), ...line()]), 'also when nothing else is left in it');
  assert.equal(await ask([chest({ [BLUE]: 3000, [MAG]: 1 }), ...line(), { type: 'inserter', x: 26.5, y: 115.5, from: [26.5, 114.5], to: [26.5, 116.7] }, { type: 'ammo-turret', x: 26.5, y: 117.5, size: 2 }]), undefined);
});

test('filters: one that leaves the item alone lets it in, one that takes it does not', { skip }, async () => {
  const by = (filter: Filter) => ask([packs, feeder({ filter }), ...line().slice(1)]);
  assert.equal(await by({ mode: 'whitelist', items: [BLUE] }), undefined);
  assert.equal(await by({ mode: 'blacklist', items: [MAG] }), undefined);
  assert.ok(await by({ mode: 'blacklist', items: ['wood'] }));
  assert.ok(await by({ mode: 'whitelist', items: [BLUE, MAG] }));
});

test('a logistic chest is left alone; a loader empties a chest too', { skip }, async () => {
  assert.equal(await ask([{ ...packs, type: 'logistic-container', name: 'requester-chest' }, ...line()]), undefined);
  assert.ok(await ask([packs, { type: 'loader-1x1', x: 28.5, y: 114.5, d: 12, of: [29.5, 114.5] }, ...line().slice(1)]));
});

test('what is behind it: a machine takes its ingredients and fuel only, a turret on the belt takes magazines, a store takes all', { skip }, async () => {
  const into = (m: E) => [chest({ 'iron-plate': 50 }), feeder({ to: [27.3, 114.5] }), { size: 3, ...m, x: 26.5, y: 114.5 } as E];
  const gears: E = { type: 'assembling-machine', x: 0, y: 0, needs: ['iron-plate'] };
  const at = into;
  assert.ok(await ask(at(gears), 'copper-plate'));
  assert.ok(await ask(at(gears), 'coal'));
  assert.equal(await ask(at({ ...gears, burner: true }), 'coal'), undefined, 'fuel');
  assert.equal(await ask(at({ ...gears, needs: undefined }), 'copper-plate'), undefined, 'no recipe: it cannot be told');
  assert.equal(await ask(at({ type: 'container', x: 0, y: 0, holds: {} }), 'copper-plate'), undefined);
  assert.equal(await ask([packs, ...line(), { type: 'inserter', x: 26.5, y: 115.5, from: [26.5, 114.5], to: [26.5, 116.7] }, { type: 'ammo-turret', x: 26.5, y: 117.5, size: 2 }]), undefined);
});

test('a line that leaves the screen: refused and said so when a machine on it is seen, else nobody is named', { skip }, async () => {
  const away = Array.from({ length: 40 }, (_, i) => belt(27.5 - i)), r = await ask([packs, feeder(), ...away]);
  assert.deepEqual([r!.open, r!.feeds], [true, []]);
  assert.equal(chestNote(r!, MAG), 'the inserter at 28.5,114.5 takes from the steel-chest at 29.5,114.5, and no machine it feeds is on screen: if the line has no use for firearm-magazine, take it out again');
  const one = await ask([packs, feeder(), ...away, ...line().slice(4, 6)]);
  assert.deepEqual([one!.open, one!.feeds], [true, [{ name: 'lab', count: 1 }]]);
  assert.match(chestRefusal(one!, MAG), /feeds 1 lab \(.*nothing there on screen uses/);
});

test('the own item of a chest: in with a note when the line goes on off screen past a machine that does not use it, else refused', { skip }, async () => {
  const away = Array.from({ length: 40 }, (_, i) => belt(27.5 - i));
  const gears: E[] = [{ type: 'inserter', x: 25.5, y: 113.5, from: [25.5, 114.5], to: [25.5, 112.3] }, { type: 'assembling-machine', x: 25.5, y: 111.5, size: 3, needs: ['iron-plate'] }];
  const coal = await ask([chest({ coal: 50 }), feeder(), ...away, ...gears], 'coal');
  assert.deepEqual([coal!.own, coal!.open, coal!.feeds, mayGoIn(coal!)], [true, true, [{ name: 'assembling-machine', count: 1 }], true]);
  assert.equal(chestNote(coal!, 'coal'), 'the inserter at 28.5,114.5 takes from the steel-chest at 29.5,114.5, and the 1 assembling-machine on screen does not use coal, but the line goes on off screen and the chest held only coal: if the line has no use for coal, take it out again');
  const seen = await ask([chest({ coal: 50 }), feeder(), ...away.slice(0, 5), ...gears], 'coal');
  assert.deepEqual([seen!.own, seen!.open, mayGoIn(seen!)], [true, undefined, false], 'the whole line is on screen: nothing uses it');
  const labs = [feeder(), ...away, ...line().slice(4, 6)];
  const stray = await ask([chest({ [BLUE]: 3000, [MAG]: 1 }), ...labs]);
  assert.deepEqual([stray!.own, stray!.open, mayGoIn(stray!)], [undefined, true, false], 'a stray magazine among packs');
  const other = await ask([chest({ coal: 50 }), feeder(), ...away, ...gears], 'wood');
  assert.deepEqual([other!.own, mayGoIn(other!)], [undefined, false], 'another item than the one it holds');
});

const back = (parts: E[], at: Parameters<typeof feedBack>[2] = { at: { x: 25.5, y: 111.5 }, screen: SCREEN }) => feedBack(bridgeOf(parts), 'a1', at);
const BOX = { box: { left_top: { x: -100, y: 0 }, right_bottom: { x: 200, y: 200 } } };
const JAM = [{ [MAG]: 4 }, { [MAG]: 4 }, { [MAG]: 2 }];

test('the case: the inserter that brings the packs holds a magazine and ten more lie on the belt', { skip }, async () => {
  const want = '; the inserter 28.5,114.5 that brings it holds a firearm-magazine, 10 more lie on 25.5..27.5,114.5. Take it out of the steel-chest at 29.5,114.5, set_filter on that inserter, then clear_belt there';
  assert.deepEqual(heldUpLines(await back([chest({ [BLUE]: 3000, [MAG]: 90 }), ...line(JAM, [MAG, 1])])), ['the lab at 25.5,111.5 waits for chemical-science-pack' + want]);
  assert.deepEqual(heldUpLines(await back([chest({ [BLUE]: 3000 }), ...line(JAM, [MAG, 1])], { at: { x: 21.5, y: 111.5 }, screen: SCREEN })), ['the lab at 21.5,111.5 waits for chemical-science-pack' + want], 'also behind another lab');
  assert.deepEqual(heldUpLines(await back([chest({ [BLUE]: 3000 }), ...line(JAM, [MAG, 1])], BOX)), ['2 labs (25.5,111.5 21.5,111.5) wait for chemical-science-pack' + want], 'one row for the feed');
});

test('nothing to say: packs lie on the belt, a passing foreign item, a machine that works, an item a turret there takes', { skip }, async () => {
  const quiet = async (parts: E[]) => assert.deepEqual(heldUpLines(await back(parts, BOX)), []);
  await quiet([packs, ...line([{ [BLUE]: 4 }, {}, {}], [BLUE, 1])]);
  await quiet([packs, ...line([{ [BLUE]: 4 }], [MAG, 1]).map((p) => (p.hand ? { ...p, status: 'working' } : p))]);
  await quiet([packs, ...line(JAM, [MAG, 1]).map((p) => (p.type === 'lab' ? { ...p, status: 'working' } : p))]);
  await quiet([packs, ...line(JAM, [MAG, 1]), { type: 'inserter', x: 26.5, y: 115.5, from: [26.5, 114.5], to: [26.5, 116.7] }, { type: 'ammo-turret', x: 26.5, y: 117.5, size: 2 }]);
  await quiet([packs, ...line([], [MAG, 1]).map((p) => (p.hand ? { ...p, status: 'working' } : p)), belt(24.5), belt(23.5)]);
});

test('no hand on it: the belt is named; a hand at the machine itself is named with its remedy', { skip }, async () => {
  assert.match(heldUpLines(await back([packs, ...line([{ wood: 1 }, {}, {}])]))[0]!, /waits for chemical-science-pack; a wood lies on 25\.5,114\.5, where the belt ends, and nothing there takes it\. Stop what puts it there, then clear_belt$/);
  const direct: E[] = [chest({ [BLUE]: 9 }), feeder({ hand: ['wood', 1] }), lab(26.5, 114.5)];
  assert.match(heldUpLines(await back(direct, { at: { x: 26.5, y: 114.5 }, screen: SCREEN }))[0]!, /^the lab at 26\.5,114\.5 waits for chemical-science-pack; the inserter 28\.5,114\.5 that feeds it holds a wood, which cannot go in: /);
});

test('a machine that is not known or not seen says nothing, and 27 labs behind one long belt stay cheap', { skip }, async (t) => {
  assert.deepEqual((await back(line(JAM, [MAG, 1]).map((p) => (p.type === 'lab' ? { ...p, unseen: true } : p)), BOX)).machines, []);
  const many: E[] = [chest({ [BLUE]: 3000 }), feeder({ hand: [MAG, 1], status: 'waiting_for_space_in_destination' }), ...Array.from({ length: 90 }, (_, i) => belt(27.5 - i, i > 60 ? { [MAG]: 8 } : {})),
    ...Array.from({ length: 27 }, (_, i) => [{ type: 'inserter', x: 26.5 - i * 3, y: 113.5, from: [26.5 - i * 3, 114.5], to: [26.5 - i * 3, 112.3] } as E, lab(26.5 - i * 3, 111.5)]).flat()];
  const h = await back(many, BOX);
  assert.equal(h.machines.length, 27);
  t.diagnostic('27 labs, 90 belts: ' + ms.toFixed(1) + ' ms in the test Lua');
  assert.ok(ms < 250, 'took ' + ms + ' ms');
  assert.match(heldUpLines(h)[0]!, /^27 labs \(/);
  await ask(many);
  t.diagnostic('the check of a put on that line: ' + ms.toFixed(1) + ' ms');
});

test('a bare answer is an error, not a clean feed', async () => {
  await assert.rejects(feedBack({ raw: async () => ({ ok: true, result: '[]' }) } as any, 'a1', BOX), /gave nothing/);
});

// ---------- what keeps the fuel away ----------
const WEST = { left_top: { x: -110, y: 40 }, right_bottom: { x: 10, y: 160 } };
const way = (parts: E[]) => fuelWay(bridgeOf(parts), 'a1', 'steel-furnace', { x: -48, y: 100 }, WEST);
const run = (on?: Record<string, number>): E[] => Array.from({ length: 27 }, (_, i) => belt(-72.5 + i, on, 97.5, 4));
const furnaces: E[] = [-48, -46].flatMap((x): E[] => [{ type: 'furnace', name: 'steel-furnace', x, y: 100, size: 2, burner: true, status: 'no_fuel' },
  { type: 'inserter', x: x - 0.5, y: 98.5, from: [x - 0.5, 97.5], to: [x - 0.5, 99.5], status: 'waiting_for_source_items' }]);
const column = (on: Record<string, number>): E => belt(-72.5, on, 99.5, 12);
const burner = (over: Partial<E> = {}): E => ({ type: 'inserter', name: 'burner-inserter', x: -72.5, y: 98.5, from: [-72.5, 99.5], to: [-72.5, 97.5], status: 'waiting_for_source_items', ...over });
const SOLID: Filter = { mode: 'whitelist', items: ['solid-fuel'] };

test('the case of 2026-12-26: the burner inserter at the start of the coal belt takes only solid fuel', { skip }, async (t) => {
  assert.equal(await way([...furnaces, ...run(), column({ coal: 8 }), burner({ filter: SOLID })]),
    'Fuel: burner-inserter -72.5, 98.5: its filter takes only solid-fuel, the belt carries coal.');
  t.diagnostic('2 furnaces, 27 belts: ' + ms.toFixed(1) + ' ms in the test Lua');
});

const COAL: Filter = { mode: 'whitelist', items: ['coal'] };
const takesCoal = furnaces.map((p) => (p.type === 'inserter' ? { ...p, filter: COAL } : p));

test('a belt meant for coal with no source, an inserter for coal that waits, a coal drill on it that stands', { skip }, async () => {
  assert.equal(await way([...takesCoal, ...run()]), 'Fuel: none on the belt, which starts at -72.5, 97.5 with nothing putting on it.');
  assert.match((await way([...furnaces, ...run(), column({}), burner({ filter: COAL })]))!, /^Fuel: burner-inserter -72\.5, 98\.5: /);
  const drill: E = { type: 'mining-drill', name: 'electric-mining-drill', x: -73.5, y: 97.5, size: 2, to: [-72.5, 97.5], status: 'no_power', ore: 'coal' };
  assert.equal(await way([...furnaces, ...run(), drill]), 'Fuel: electric-mining-drill -73.5, 97.5 stands: it has no power.');
  const loader: E = { type: 'loader-1x1', x: -72.5, y: 97.5, d: 4 };
  assert.equal(await way([...takesCoal, ...run().slice(1), loader]), undefined, 'a loader at the start');
});

test('furnaces fuelled by hand with only an ore belt: an empty ore chest, an empty ore belt, a spent ore drill say nothing', { skip }, async () => {
  const oreChest: E = { type: 'container', x: -72.5, y: 99.5, holds: {} };
  assert.equal(await way([...furnaces, ...run(), oreChest, burner()]), undefined, 'empty ore chest');
  assert.equal(await way([...furnaces, ...run()]), undefined, 'empty ore belt');
  const spent: E = { type: 'mining-drill', x: -73.5, y: 97.5, size: 2, to: [-72.5, 97.5], status: 'no_minable_resources' };
  assert.equal(await way([...furnaces, ...run(), spent]), undefined, 'spent drill');
  assert.equal(await way([...furnaces, ...run(), { ...spent, status: 'no_power', ore: 'iron-ore' }]), undefined, 'ore drill without power');
});

test('the coal is missing and an ore drill on the other side is spent: the drill is not blamed', { skip }, async () => {
  const spent: E = { type: 'mining-drill', x: -73.5, y: 97.5, size: 2, to: [-72.5, 97.5], status: 'no_minable_resources' };
  assert.equal(await way([...takesCoal, ...run({ 'iron-ore': 4 }), spent]), undefined);
});

test('coal on the belt more than 3 belts up: no stopped inserter is named', { skip }, async () => {
  const far = run().map((b, i) => (i === 5 ? { ...b, on: { coal: 4 } } : b));
  assert.equal(await way([...furnaces, ...far, column({ coal: 8 }), burner({ filter: SOLID })]), undefined);
});

test('nothing to name: fuelled by hand, coal on its way, a belt that leaves the box', { skip }, async () => {
  const bare = furnaces.filter((e) => e.type === 'furnace');
  assert.equal(await way([...bare, ...run(), column({ coal: 8 })]), undefined, 'no inserter: by hand');
  const ore: E = { type: 'mining-drill', x: -73.5, y: 97.5, size: 2, to: [-72.5, 97.5] };
  assert.equal(await way([...furnaces, ...run({ 'iron-ore': 4 }), ore]), undefined, 'the belt of the ore, the coal by hand');
  assert.equal(await way([...furnaces, ...run({ coal: 4 }), column({ coal: 8 }), burner({ filter: SOLID })]), undefined, 'coal lies at the furnaces');
  assert.equal(await way([...takesCoal, ...Array.from({ length: 80 }, (_, i) => belt(-125.5 + i, undefined, 97.5, 4))]), undefined);
});

// ---------- the real Player ----------
/** A Player whose reads answer the chest check with the case and whose hands only note what they were asked. */
function hands(read: () => any) {
  const did: string[] = [], p: any = Object.create(Player.prototype);
  Object.assign(p, { name: 'a1', window: SCREEN, bridge: { raw: async () => read() }, startCost() {}, endCost() {}, returnBorrowed: async () => {}, have: async () => 5,
    self: async () => ({ cursor: { name: MAG, count: 5 } }), opened: async () => null,
    insertItems: async () => { did.push('insert'); return { ok: true, moved: 5, requested: null }; }, clearCursor: async () => { did.push('stash'); return { ok: false, reason: 'stop' }; },
    slotOf: async () => { did.push('slot'); return { ok: false, reason: 'stop' }; } });
  return { p: p as Player, did };
}
const CHEST = { name: 'steel-chest', position: { x: 29.5, y: 114.5 } };
const FEEDS = { chest: { name: 'steel-chest', x: 29.5, y: 114.5 }, via: { name: 'inserter', x: 28.5, y: 114.5 }, feeds: [{ name: 'lab', count: 27 }] };
const says = (v: unknown) => () => ({ ok: true, result: JSON.stringify(v) });

test('the Player refuses it in insertInto, stashInto and putInSlot before it touches anything; mixed gets through', async () => {
  const { p, did } = hands(says(FEEDS));
  for (const r of [await p.insertInto(CHEST, MAG), await p.stashInto(CHEST, MAG, 5), await p.putInSlot(CHEST, 'contents', 1, { item: MAG })]) {
    assert.equal(r.ok, false);
    assert.match((r as any).reason, /feeds 27 labs .* nothing there uses firearm-magazine/);
  }
  assert.deepEqual(did, []);
  assert.equal((await p.insertInto(CHEST, MAG, undefined, { mixed: true })).ok, true);
  await p.putInSlot({ ...CHEST, name: 'lab' }, 'input', 1, { item: MAG });
  await p.insertInto({ name: 'lab', position: CHEST.position }, MAG);
  assert.deepEqual(did, ['insert', 'slot', 'insert']);
});

test('what came out of the chest goes back unasked: mixed in stashInto and putInSlot; a refused stash is marked foreign', async () => {
  const { p, did } = hands(says(FEEDS));
  await p.stashInto(CHEST, MAG, 5, { mixed: true });
  await p.putInSlot(CHEST, 'contents', 1, { item: MAG, n: 1, mixed: true });
  assert.deepEqual(did, ['stash', 'slot']);
  assert.equal((await p.stashInto(CHEST, MAG, 5) as any).foreign, true);
});

test('no machine on screen behind the chest: it goes in, and the answer says so', async () => {
  const { p } = hands(says({ ...FEEDS, feeds: {}, open: true }));
  const r = await p.insertInto(CHEST, MAG) as any;
  assert.equal(r.ok, true);
  assert.match(r.note, /^the inserter at 28\.5,114\.5 takes from the steel-chest at 29\.5,114\.5, and no machine it feeds is on screen/);
  (p as any).insertItems = async () => ({ ok: false, reason: 'not in inventory', moved: 0 });
  assert.equal((await p.insertInto(CHEST, MAG) as any).note, undefined, 'nothing went in: nothing to say');
});

test('the Player puts the own item of a chest in when its line goes on off screen, with the note; without open or own it refuses', async () => {
  const { p, did } = hands(says({ ...FEEDS, open: true, own: true }));
  const r = await p.insertInto(CHEST, 'coal') as any;
  assert.equal(r.ok, true);
  assert.match(r.note, /the 27 labs on screen do not use coal, but the line goes on off screen/);
  assert.deepEqual(did, ['insert']);
  for (const half of [{ open: true }, { own: true }]) assert.equal((await hands(says({ ...FEEDS, ...half })).p.insertInto(CHEST, 'coal')).ok, false);
});

test('nothing against it, or a check that fails: the item goes in, and the failure is said', async (t) => {
  const said: string[] = [];
  t.mock.method(console, 'warn', (m: string) => { said.push(m); });
  const a = hands(says({}));
  assert.equal((await a.p.insertInto(CHEST, MAG)).ok, true);
  assert.deepEqual(said, []);
  const b = hands(() => ({ ok: false, error: 'no such field' }));
  assert.equal((await b.p.insertInto(CHEST, MAG)).ok, true);
  assert.match(said[0]!, /steel-chest at 29\.5,114\.5 feeds could not be read: .*no such field/);
});

// ---------- what stops a whole group (rig/src/stops.ts) ----------
const stops = async (parts: E[], box = WEST) => stopLines(await readStops(bridgeOf(parts), 'a1', box));
/** Furnaces full of steel over a belt going east from -72.5 to -46.5 at y 97.5, each with an inserter that puts onto it. */
const fullOnes = (n = 5): E[] => Array.from({ length: n }, (_, i) => -70 + 2 * i).flatMap((x): E[] => [
  { type: 'furnace', name: 'stone-furnace', x, y: 95, size: 2, status: 'full_output', needs: ['iron-plate'], makes: ['steel-plate'], holds: {} },
  { type: 'inserter', x: x - 0.5, y: 96.5, from: [x - 0.5, 95.5], to: [x - 0.5, 97.5], hand: ['steel-plate', 1], status: 'waiting_for_space_in_destination' }]);
const STEEL = { 'steel-plate': 8 };
const last = (over: Partial<E> = {}): E => ({ type: 'inserter', x: -46.5, y: 98.5, from: [-46.5, 97.5], to: [-46.5, 99.5], hand: ['steel-plate', 1], status: 'waiting_for_space_in_destination', ...over });
const end = (over: Partial<E> = {}): E => ({ type: 'container', name: 'iron-chest', x: -46.5, y: 99.5, holds: { 'steel-plate': 300 }, full: true, bar: 3, ...over });
const WHO = 'Stopped: 5 stone-furnace (-70,95 -68,95 -66,95 and more) full of steel-plate. Cause: ';

test('a full group: the limited chest at the end of its belt, with its limit and that robots cannot take from it', { skip }, async () => {
  const at = 'what they make ends in the iron-chest at -46.5,99.5, which ';
  assert.deepEqual(await stops([...fullOnes(), ...run(STEEL), last(), end()]),
    [WHO + at + 'is full up to its limit of 3 slots (300 steel-plate), and robots cannot take from it: put a passive-provider-chest in its place']);
  assert.deepEqual(await stops([...fullOnes(), ...run(STEEL), last(), end({ bar: 0, holds: {} })]),
    [WHO + at + 'its limit of 0 slots shuts, and robots cannot take from it: open slots with limit_chest, or put a passive-provider-chest in its place']);
  const store = end({ type: 'logistic-container', name: 'storage-chest', mode: 'storage' });
  assert.match((await stops([...fullOnes(), ...run(STEEL), last(), store]))[0]!, /robots can take from it and nobody asks for more: raise the limit with limit_chest$/);
  const user: E[] = [{ type: 'inserter', x: -45.5, y: 99.5, from: [-46.5, 99.5], to: [-44.3, 99.5], hand: ['steel-plate', 1], status: 'waiting_for_space_in_destination' },
    { type: 'assembling-machine', x: -43.5, y: 99.5, size: 3, needs: ['steel-plate'], makes: ['x'], holds: { 'steel-plate': 9 } }];
  assert.match((await stops([...fullOnes(), ...run(STEEL), last(), end(), ...user]))[0]!, /\. It fills assembling-machine, which takes no more now: only if steel-plate is needed elsewhere, put a/);
});

test('a full group: a belt that ends in nothing, an inserter at its end without power; twins with nothing to mend', { skip }, async () => {
  assert.deepEqual(await stops([...fullOnes(), ...run(STEEL)]), [WHO + 'their belt ends at -46.5,97.5 in nothing: no inserter takes steel-plate from it']);
  assert.deepEqual(await stops([...fullOnes(), ...run(STEEL), last({ status: 'no_fuel', hand: undefined }), end({ full: false })]),
    [WHO + 'the inserter at -46.5,98.5 that takes it from their belt stands: it has no fuel']);
  assert.deepEqual(await stops([...fullOnes(), ...run(STEEL), last({ status: 'working' }), end({ full: false })]), [], 'something takes it');
  const sated: E = { type: 'assembling-machine', x: -46.5, y: 100.5, size: 3, needs: ['steel-plate'], makes: ['x'], holds: { 'steel-plate': 9 } };
  assert.deepEqual(await stops([...fullOnes(), ...run(STEEL), last(), sated]), [], 'the user has enough');
  const beyond = Array.from({ length: 40 }, (_, i) => belt(-45.5 + i, STEEL, 97.5, 4)), box = { ...WEST, right_bottom: { x: -50, y: 160 } };
  assert.match((await stops([...fullOnes(), ...run(STEEL), ...beyond], box))[0]!, /ends at -6\.5,97\.5 in nothing/, 'followed past the edge of the area');
  assert.deepEqual(await stops([...fullOnes(), ...run(STEEL), ...beyond.map((b, i) => (i > 30 ? { ...b, dark: true } : b))]), [], 'where the player does not see, nothing is claimed');
});

test('a full group: a full chest or a stopped inserter on the way is not blamed while something else takes from the belt', { skip }, async () => {
  const works = last({ status: 'working', hand: undefined }), user = end({ full: false, bar: undefined });
  const side = (over: Partial<E> = {}): E => ({ type: 'inserter', x: -55.5, y: 98.5, from: [-55.5, 97.5], to: [-55.5, 99.5], hand: ['steel-plate', 1], status: 'waiting_for_space_in_destination', ...over });
  assert.match((await stops([...fullOnes(), ...run(STEEL), side(), end({ x: -55.5 })]))[0]!, /the iron-chest at -55\.5,99\.5/, 'alone it is the cause');
  assert.deepEqual(await stops([...fullOnes(), ...run(STEEL), side(), end({ x: -55.5 }), works, user]), []);
  assert.deepEqual(await stops([...fullOnes(), ...run(STEEL), side({ status: 'no_fuel', hand: undefined }), end({ x: -55.5, full: false }), works, user]), []);
});

test('asked for one item: three larger causes of other items do not crowd it out', { skip }, async () => {
  const group = (item: string, y: number, n: number): E[] => [
    ...Array.from({ length: 27 }, (_, i) => belt(-72.5 + i, { [item]: 8 }, y, 4)),
    ...Array.from({ length: n }, (_, i) => -70 + 2 * i).flatMap((x): E[] => [
      { type: 'furnace', name: 'stone-furnace', x, y: y - 2.5, size: 2, status: 'full_output', needs: ['iron-ore'], makes: [item], holds: {} },
      { type: 'inserter', x: x - 0.5, y: y - 1, from: [x - 0.5, y - 2], to: [x - 0.5, y], hand: [item, 1], status: 'waiting_for_space_in_destination' }])];
  const parts = [...group('steel-plate', 97.5, 2), ...group('iron-plate', 107.5, 5), ...group('copper-plate', 117.5, 4), ...group('stone-brick', 127.5, 3)];
  const read = async (item?: string) => (await readStops(bridgeOf(parts), 'a1', WEST, item)).stops.map((s) => s.item);
  assert.deepEqual(await read(), ['iron-plate', 'copper-plate', 'stone-brick']);
  assert.deepEqual(await read('steel-plate'), ['steel-plate']);
});

test('a belt is followed for STOP_WALK pieces, and the read says when that was not enough', { skip }, async () => {
  const long = (n: number) => Array.from({ length: n }, (_, i) => belt(-72.5 + i, STEEL, 97.5, 4));
  const read = (n: number) => readStops(bridgeOf([...fullOnes(1), ...long(n)]), 'a1', WEST); // its inserter puts onto the third piece
  const whole = await read(STOP_WALK + 2), short = await read(STOP_WALK + 3);
  assert.deepEqual([whole.stops.length, whole.cut], [1, undefined]);
  assert.deepEqual([short.stops.length, short.cut], [0, true]);
});

test('a group without fuel: the inserter that feeds the lane has the wrong filter, and what to set; other faults of it; coal on its way says nothing', { skip }, async () => {
  const hungry = furnaces.map((p) => (p.type === 'furnace' ? { ...p, needs: ['iron-ore'], holds: { 'iron-ore': 4 } } : p));
  const ore = run({ 'iron-ore': 4 }), who = 'Stopped: 2 steel-furnace (-48,100 -46,100) without fuel. Cause: the burner-inserter at -72.5,98.5 that feeds their belt stands: ';
  assert.deepEqual(await stops([...hungry, ...ore, column({ 'solid-fuel': 8 }), burner({ filter: COAL })]), [who + 'its filter takes only coal, the belt carries solid-fuel'], 'solid-fuel burns in no furnace of this world');
  assert.deepEqual(await stops([...hungry, ...ore, column({ coal: 8 }), burner({ filter: SOLID })]), [who + 'its filter takes only solid-fuel, the belt carries coal: set_filter coal on it']);
  assert.deepEqual(await stops([...hungry, ...ore, column({ coal: 8 }), burner({ status: 'no_fuel' })]), [who + 'it has no fuel']);
  assert.deepEqual(await stops([...hungry, ...ore, column({}), burner({ filter: COAL })]), [who + 'the belt it takes from is empty']);
  assert.deepEqual(await stops([...hungry, ...ore, column({ coal: 8 }), burner({ status: 'working' })]), []);
  assert.deepEqual(await stops([...hungry, ...run({ coal: 4 }), column({ coal: 8 }), burner({ filter: SOLID })]), [], 'coal lies on their belt');
  assert.deepEqual(await stops([...hungry, ...ore]), [], 'an ore belt says nothing about fuel brought by hand');
});

test('a group without an ingredient: nothing puts it on their belt, a chest that ran empty', { skip }, async () => {
  const gears: E[] = furnaces.map((p) => (p.type === 'furnace' ? { type: 'assembling-machine', x: p.x, y: p.y, size: 2, status: 'item_ingredient_shortage', needs: ['iron-plate'], makes: ['iron-gear-wheel'], holds: {} } : p));
  const who = 'Stopped: 2 assembling-machine (-48,100 -46,100) without iron-plate. Cause: ';
  assert.deepEqual(await stops([...gears, ...run()]), [who + 'nothing puts iron-plate on their belt, which starts at -72.5,97.5']);
  assert.deepEqual(await stops([...gears, ...run(), { type: 'container', name: 'iron-chest', x: -72.5, y: 99.5, holds: {} }, burner()]), [who + 'the burner-inserter at -72.5,98.5 that feeds their belt stands: the chest it takes from is empty']);
});

test('a group without an ingredient that comes from a chest beside it, now empty: the belt with the other one is not blamed', { skip }, async () => {
  const need: E[] = furnaces.map((p) => (p.type === 'furnace' ? { type: 'assembling-machine', x: p.x, y: p.y, size: 2, status: 'item_ingredient_shortage', needs: ['iron-plate', 'copper-plate'], makes: ['x'], holds: { 'iron-plate': 4 } } : p));
  const chests = need.filter((p) => p.type === 'assembling-machine').flatMap((m): E[] => [
    { type: 'inserter', x: m.x + 0.5, y: m.y + 1.5, from: [m.x + 0.5, m.y + 2.5], to: [m.x + 0.5, m.y + 0.5], status: 'waiting_for_source_items' },
    { type: 'container', name: 'iron-chest', x: m.x + 0.5, y: m.y + 2.5, holds: {} }]);
  assert.match((await stops([...need, ...run({ 'iron-plate': 4 })]))[0]!, /nothing puts copper-plate on their belt/, 'without the chests');
  assert.deepEqual(await stops([...need, ...run({ 'iron-plate': 4 }), ...chests]), []);
});

test('at most three causes, the largest groups first', { skip }, async () => {
  const at = (dy: number, n: number) => [...fullOnes(n), ...run(STEEL)].map((p) => ({ ...p, y: p.y + dy, ...(p.from ? { from: [p.from[0], p.from[1] + dy] as At, to: [p.to![0], p.to![1] + dy] as At } : {}) }));
  const l = await stops([...at(0, 2), ...at(10, 5), ...at(20, 3), ...at(30, 4)]);
  assert.deepEqual(l.map((x) => Number(/\d+/.exec(x)![0])), [5, 4, 3]);
});
