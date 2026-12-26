// Unit: why an inserter stands (rig/src/inserter-why.ts) and why a chest's request is not filled (rig/src/request-why.ts): the Lua of both runs
// in a local lua on made-up things; a member the things do not have is an error, as in the game. The statuses are the ones measured on 2.1.28.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { isFault, keepsOut, WHY_LUA, whyText, type Why } from '../../src/inserter-why.ts';
import { LIES_LUA, liesText, UNFILLED_LUA, unfilledText, type Lies, type Unfilled } from '../../src/request-why.ts';
import { heldUpLines } from '../../src/feed-chest.ts';
import { placeLine } from '../../src/order-places.ts';
import { hasLua } from './lua-fake.ts';

const skip = hasLua ? false : 'no lua on this machine';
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
local ST = {} for n, k in ipairs{'full_output', 'item_ingredient_shortage', 'no_ammo', 'working', 'waiting_for_source_items', 'waiting_for_space_in_destination', 'no_power', 'not_plugged_in_electric_network', 'no_fuel', 'no_filter', 'disabled_by_control_behavior'} do ST[k] = n end
defines = {entity_status = ST, inventory = {chest = 1, crafter_output = 2, cargo_landing_pad_main = 3, roboport_material = 4, crafter_input = 5, lab_input = 6}, logistic_member_index = {logistic_container = 0}}
prototypes = {recipe = {}, quality = {normal = {level = 0}, uncommon = {level = 1}, rare = {level = 2}}, item = setmetatable({}, {__index = function(_, n) return {type = (n:find('magazine') or n == 'rocket') and 'ammo' or 'item', ammo_category = {name = n == 'rocket' and 'rocket' or 'bullet'}, fuel_categories = n == 'coal' and {'chemical'} or nil} end})}
local MAYBE = {pickup_target = 1, drop_target = 1, electric_network_id = 1, previous_recipe = 1}
local function strict(t) return setmetatable(t, {__index = function(_, k) if MAYBE[k] then return nil end error((t.name or '?') .. ' has no member ' .. k) end}) end
local function items(l) local o = {} for _, x in ipairs(l) do o[#o+1] = {name = x[1], count = x[2], quality = x[3] or 'normal'} end return o end
local function inv(l, free, bar, size) return setmetatable({get_contents = function() return items(l) end, count_empty_stacks = function(a, b) assert(a == false and b == false) return free or 5 end,
  supports_bar = function() return true end, get_bar = function() return bar or (size or 10) + 1 end}, {__len = function() return size or 10 end}) end
local F = {name = 'player'}
local function chest(l, free, bar) return strict{name = 'iron-chest', type = 'container', force = F, prototype = {}, get_inventory = function() return inv(l, free, bar) end} end
local function belt(l) return strict{name = 'transport-belt', type = 'transport-belt', force = F, prototype = {}, get_max_transport_line_index = function() return 1 end, get_transport_line = function() return {get_contents = function() return items(l) end} end} end
local function turret(st) return strict{name = 'gun-turret', type = 'ammo-turret', force = F, status = ST[st or 'working'], prototype = {attack_parameters = {ammo_categories = {'bullet'}}}} end
local function pad(l) return strict{name = 'cargo-landing-pad', type = 'cargo-landing-pad', force = F, prototype = {}, get_inventory = function(n) assert(n == 3) return inv(l) end} end
local function machine(wants, t, out, st) return strict{status = ST[st or 'working'], name = t == 'furnace' and 'stone-furnace' or 'assembling-machine-1', type = t or 'assembling-machine', force = F, prototype = {}, get_inventory = function() return inv(out or {}) end,
  get_recipe = function() local o = {} for _, n in ipairs(wants) do o[#o+1] = {name = n} end return {ingredients = o}, {name = 'normal'} end} end
local ground = {}
local function ins(st, from, to, o)
  o = o or {}
  local f = o.filter
  return strict{name = 'inserter', type = 'inserter', force = F, status = ST[st], pickup_target = from, drop_target = to, pickup_position = {x = 0, y = 0}, drop_position = {x = 2, y = 0}, electric_network_id = o.net,
    surface = {find_entities_filtered = function() return ground end}, held_stack = o.hand and {valid_for_read = true, name = o.hand, count = 1, quality = {name = 'normal'}} or {valid_for_read = false},
    use_filters = f ~= nil, inserter_filter_mode = f and f.mode or 'whitelist', filter_slot_count = 5, get_filter = function(i) return f and f[i] end, get_control_behavior = function() return o.control end}
end
`;
const lua = (body: string): any => JSON.parse(execFileSync('lua', ['-'], { input: `${GAME}${WHY_LUA}${UNFILLED_LUA}${LIES_LUA}\nlocal function read() ${body} end\nio.write(enc(read() or {none = true}))`, encoding: 'utf8', timeout: 10_000 }));
const why = (body: string): Why | undefined => { const r = lua(body); return r.none ? undefined : r; };
const says = (body: string) => { const w = why(body); return w && whyText(w); };
const SRC = "'waiting_for_source_items'", FULL = "'waiting_for_space_in_destination'";

test('its filter does not match what lies there: whitelist, blacklist, empty, by quality, set by the network', { skip }, () => {
  const by = (filter: string, holds = "{{'processing-unit', 43}}", to = "machine({'processing-unit'})", more = '') => says(`return W.why(ins(${SRC}, chest(${holds}), ${to}, {filter = ${filter}${more}}))`);
  assert.equal(by("{mode = 'whitelist', {name = 'plastic-bar', quality = 'normal'}}"), 'its filter takes only plastic-bar, the chest holds 43 processing-unit');
  assert.equal(by("{mode = 'blacklist', {name = 'processing-unit'}}"), 'its filter takes all but processing-unit, the chest holds 43 processing-unit');
  assert.equal(says(`return W.why(ins('no_filter', chest({{'coal', 3}}), chest({}), {filter = {mode = 'whitelist'}}))`), 'its filter is on but empty: it takes nothing, the chest holds 3 coal');
  assert.equal(by("{mode = 'whitelist', {name = 'coal', quality = 'rare', comparator = '='}}", "{{'coal', 3}}", 'chest({})'), 'its filter takes only coal (rare), the chest holds 3 coal');
  assert.equal(by("{mode = 'whitelist', {name = 'coal', quality = 'rare', comparator = '<'}}", "{{'coal', 3}}", 'chest({})'), undefined, 'normal is below rare');
  assert.equal(by("{mode = 'whitelist', {name = 'plastic-bar'}}", undefined, undefined, ', control = {circuit_set_filters = true}'), 'its filter is set by the circuit network and lets nothing through, the chest holds 43 processing-unit');
  assert.equal(by("{mode = 'whitelist', {name = 'plastic-bar'}}", "{{'wood', 90}, {'coal', 50}, {'processing-unit', 4}}"), 'its filter takes only plastic-bar, the chest holds 4 processing-unit', 'what the machine wants is named');
  assert.equal(says(`return W.why(ins(${SRC}, belt{{'iron-plate', 4}}, chest({}), {filter = {mode = 'whitelist', {name = 'coal'}}}))`), 'its filter takes only coal, the belt carries iron-plate');
});

test('the source holds only what the target cannot use', { skip }, () => {
  assert.equal(says(`return W.why(ins(${SRC}, chest{{'iron-plate', 50}}, machine{'copper-plate'}))`), 'the assembling-machine-1 does not want iron-plate');
  assert.equal(says(`return W.why(ins(${SRC}, chest{{'iron-ore', 50}}, machine({'copper-ore'}, 'furnace')))`), 'the stone-furnace does not want iron-ore now');
  assert.equal(says(`return W.why(ins(${FULL}, belt{{'iron-ore', 2}}, machine{'copper-plate'}))`), 'the assembling-machine-1 has enough', 'the game says it is full, whatever passes on the belt');
  assert.equal(says(`return W.why(ins(${FULL}, nil, machine{'copper-plate'}, {hand = 'wood'}))`), 'it holds 1 wood, which the assembling-machine-1 does not want');
});

test('a condition that is not met is named as the window shows it, and only that one', { skip }, () => {
  const on = (control: string) => says(`return W.why(ins('disabled_by_control_behavior', nil, nil, {control = ${control}}))`);
  const met = "{first_signal = {name = 'coal'}, comparator = '>', constant = 5, fulfilled = true}", not = "{first_signal = {name = 'iron-plate'}, comparator = '>', constant = 10, fulfilled = false}";
  assert.equal(on(`{circuit_enable_disable = true, circuit_condition = ${not}, connect_to_logistic_network = true, logistic_condition = ${met}}`), 'its circuit condition is not met: iron-plate > 10');
  assert.equal(on(`{circuit_enable_disable = false, circuit_condition = ${not}, connect_to_logistic_network = true, logistic_condition = {first_signal = {name = 'coal'}, second_signal = {name = 'wood'}, comparator = '=', fulfilled = false}}`), 'its logistic condition is not met: coal = wood');
  assert.equal(on('nil'), undefined);
});

test('a condition that only caps the stock is no fault: said as a limit, never offered as what keeps a machine waiting', { skip }, () => {
  const on = (w: string, more = '') => why(`return W.why(ins('disabled_by_control_behavior', nil, nil, {control = {circuit_enable_disable = true, connect_to_logistic_network = ${more ? 'true' : 'false'}, circuit_condition = ${w}, logistic_condition = ${more || 'nil'}}}))`)!;
  const belts = on("{first_signal = {name = 'transport-belt'}, comparator = '<', constant = 100, fulfilled = false}");
  assert.equal(whyText(belts), 'stock limit reached (100 transport-belt)');
  assert.deepEqual([isFault(belts), keepsOut(belts, ['iron-plate']), keepsOut(belts, [])], [false, false, false]);
  assert.equal(whyText(on("{first_signal = {name = 'coal'}, comparator = '≤', constant = 5, fulfilled = false}")), 'stock limit reached (5 coal)');
  for (const [w, text] of [["{first_signal = {type = 'virtual', name = 'signal-A'}, comparator = '<', constant = 100}", 'signal-A < 100'], ["{first_signal = {name = 'coal'}, comparator = '<', constant = 0}", 'coal < 0'], ["{first_signal = {name = 'coal'}, second_signal = {name = 'wood'}, comparator = '<'}", 'coal < wood']] as const) {
    assert.equal(whyText(on(w)), `its circuit condition is not met: ${text}`);
    assert.equal(isFault(on(w)), true);
  }
  assert.equal(on("{first_signal = {name = 'coal'}, comparator = '<', constant = 5}", "{first_signal = {name = 'wood'}, comparator = '>', constant = 5}").k, 'condition', 'another one is not met too');
});

test('a machine that starves never has enough: quality and ammunition category are compared, and its own status counts', { skip }, () => {
  assert.equal(says(`return W.why(ins(${SRC}, chest{{'rocket', 9}}, turret('no_ammo')))`), 'the gun-turret does not want rocket');
  assert.equal(says(`return W.why(ins(${SRC}, chest{{'firearm-magazine', 9}}, turret()))`), 'the gun-turret has enough firearm-magazine');
  assert.equal(says(`return W.why(ins(${SRC}, chest{{'firearm-magazine', 9}}, turret('no_ammo')))`), undefined);
  assert.equal(says(`return W.why(ins(${SRC}, chest{{'iron-plate', 9, 'uncommon'}}, machine({'iron-plate'}, nil, nil, 'item_ingredient_shortage')))`), 'the assembling-machine-1 does not want iron-plate (uncommon)');
  assert.equal(says(`return W.why(ins(${FULL}, chest{{'iron-plate', 9}}, machine({'iron-plate'}, nil, nil, 'item_ingredient_shortage')))`), undefined);
  assert.equal(says(`return W.why(ins(${FULL}, belt{{'iron-ore', 2}}, machine({'iron-plate'}, nil, nil, 'item_ingredient_shortage')))`), 'the assembling-machine-1 does not want iron-ore');
});

test('waiting for space means the target has its fill, also over an empty belt; a machine whose own output is full says so', { skip }, () => {
  assert.equal(says(`return W.why(ins(${FULL}, belt{}, turret()))`), 'the gun-turret has enough');
  assert.equal(says(`return W.why(ins(${SRC}, belt{}, turret()))`), 'the belt it takes from is empty');
  assert.equal(says(`return W.why(ins(${FULL}, belt{}, turret('no_ammo')))`), 'the belt it takes from is empty');
  assert.equal(says(`return W.why(ins(${FULL}, belt{{'iron-ore', 2}}, machine({'iron-ore'}, 'furnace', nil, 'full_output')))`), 'the stone-furnace has enough iron-ore: its own output is full');
});

test('a filter that names only a quality is no empty one; a landing pad is read', { skip }, () => {
  const by = (filter: string, src: string) => says(`return W.why(ins(${SRC}, ${src}, chest({}), {filter = ${filter}}))`);
  assert.equal(by("{mode = 'whitelist', {quality = 'uncommon', comparator = '='}}", "chest{{'iron-plate', 9}}"), 'its filter takes only items of quality uncommon, the chest holds 9 iron-plate');
  assert.equal(by("{mode = 'whitelist', {quality = 'uncommon', comparator = '='}}", "chest{{'iron-plate', 9, 'uncommon'}}"), undefined);
  assert.equal(by("{mode = 'whitelist', {quality = 'uncommon', comparator = '≥'}}", "chest{{'iron-plate', 9}}"), 'its filter takes only items of quality ≥uncommon, the chest holds 9 iron-plate');
  assert.equal(by("{mode = 'blacklist', {quality = 'normal', comparator = '='}}", "chest{{'iron-plate', 9}}"), 'its filter takes all but items of quality normal, the chest holds 9 iron-plate');
  assert.equal(by("{mode = 'whitelist', {name = 'coal'}}", "pad{{'plastic-bar', 7}}"), 'its filter takes only coal, the cargo-landing-pad holds 7 plastic-bar');
  assert.equal(by("{mode = 'whitelist', {name = 'coal'}}", 'pad{}'), 'the cargo-landing-pad it takes from is empty');
});

test('a full target: with its red bar, a belt, a machine that has its fill', { skip }, () => {
  assert.equal(says(`return W.why(ins(${FULL}, chest{{'coal', 9}}, chest({{'coal', 100}}, 0), {hand = 'coal'}))`), 'the chest it puts into is full: 100 coal');
  assert.equal(says(`return W.why(ins(${FULL}, chest{{'coal', 9}}, chest({{'coal', 100}}, 0, 3)))`), 'the chest it puts into is full up to its red bar, set at 2 slots: 100 coal');
  assert.equal(says(`return W.why(ins(${FULL}, chest{{'coal', 9}}, belt{{'coal', 4}, {'wood', 1}}, {hand = 'coal'}))`), 'the belt it puts onto is full: coal, wood');
  assert.equal(says(`return W.why(ins(${FULL}, chest{{'copper-plate', 9}}, machine{'copper-plate'}))`), 'the assembling-machine-1 has enough copper-plate');
  assert.equal(says(`return W.why(ins(${SRC}, chest{{'coal', 9}}, chest({}, 1)))`), undefined, 'room left: nothing visible says why');
});

test('no power, no fuel, nothing or a ghost where it takes from, an empty chest; a working one says nothing', { skip }, () => {
  assert.equal(says("return W.why(ins('no_power', nil, nil))"), 'no pole reaches it');
  assert.equal(says("return W.why(ins('no_power', nil, nil, {net = 3}))"), 'its network gives no power');
  assert.equal(says("return W.why(ins('no_fuel', nil, nil))"), 'it has no fuel');
  const bare = (list: string) => says(`ground = ${list} return W.why(ins(${SRC}, nil, chest({})))`);
  assert.equal(bare('{}'), 'nothing stands where it takes from');
  assert.equal(bare("{{type = 'entity-ghost', ghost_name = 'steel-chest'}}"), 'only a ghost of steel-chest stands where it takes from');
  assert.equal(bare("{{type = 'item-entity'}}"), undefined, 'it can pick that up');
  assert.equal(says(`return W.why(ins(${SRC}, chest({}), chest({})))`), 'the chest it takes from is empty');
  assert.equal(says(`return W.why(ins(${SRC}, machine({}, nil, {}), chest({})))`), undefined, 'a machine that is not done yet');
  assert.equal(says(`return W.why(ins('working', chest{{'coal', 1}}, chest({}), {filter = {mode = 'whitelist', {name = 'wood'}}}))`), undefined);
});

const UNIT = { name: 'processing-unit', count: 43 };
const LEFT: Why = { k: 'filter', mode: 'whitelist', takes: ['plastic-bar'], from: 'iron-chest', fromType: 'container', has: [UNIT] };
test('what counts as a fault, and what keeps an item out of a machine that lacks it', () => {
  assert.equal(isFault(LEFT), true);
  assert.equal(isFault({ ...LEFT, fromType: 'transport-belt' }), false, 'what it takes may still come');
  assert.equal(isFault({ ...LEFT, fromType: 'assembling-machine' }), false, 'the other product of a machine');
  for (const k of ['full', 'enough', 'empty'] as const) assert.equal(isFault({ k }) || keepsOut({ k }, []), false, k);
  assert.equal(keepsOut(LEFT, ['processing-unit']), true);
  assert.equal(keepsOut(LEFT, ['plastic-bar']), true, 'the chest holds the wrong thing');
  assert.equal(keepsOut(LEFT, ['rocket-fuel']), false);
  assert.equal(keepsOut({ k: 'bare' }, ['rocket-fuel']), true);
});

test('the case of the silo: the waiting machine and the place check name the inserter', () => {
  const m = { name: 'rocket-silo', x: -107.5, y: 154.5, lacks: ['processing-unit'], lines: [], hands: [], stands: [{ name: 'inserter', x: -112.5, y: 150.5, why: LEFT }] };
  assert.deepEqual(heldUpLines({ machines: [m], lines: [] }), ['the rocket-silo at -107.5,154.5 waits for processing-unit; the inserter -112.5,150.5 that feeds it stands: its filter takes only plastic-bar, the chest holds 43 processing-unit']);
  assert.deepEqual(heldUpLines({ machines: [{ ...m, lacks: ['rocket-fuel'] }], lines: [] }), []);
  const thing = { n: 'inserter', x: -112.5, y: 150.5, on: true, d: 'north', status: 'waiting_for_source_items', filter: { mode: 'whitelist' as const, items: ['plastic-bar'] } };
  const line = (more: object) => placeLine({ x: -112.5, y: 150.5, before: '' }, { surface: 'nauvis', seen: true, things: [{ ...thing, ...more }] }, []);
  assert.equal(line({ why: LEFT }), '-112.5,150.5: inserter north stands: its filter takes only plastic-bar, the chest holds 43 processing-unit');
  assert.equal(line({ status: 'working' }), '-112.5,150.5: inserter north takes only plastic-bar working');
});

const PACK = 'utility-science-pack';
/** An inserter that takes from the chest e, by what it puts into. */
const into = (mode: string) => `near = {{pickup_target = e, drop_target = {type = 'logistic-container', prototype = {logistic_mode = '${mode}'}, get_logistic_sections = function() return {sections = {{active = true, filters_count = 1, get_slot = function() return {value = {name = '${PACK}'}} end}}} end}}}`;
const ROUND = { none: '', buffer: into('buffer'), provider: into('passive-provider'), ghost: 'near = {{pickup_target = e}}', machine: `near = {{pickup_target = {}, drop_target = {}}, {pickup_target = e, drop_target = {type = 'assembling-machine', get_recipe = function() return {products = {{name = '${PACK}'}}} end}}}` };
/** A chest that asks for 100 packs in a network that holds them so. */
const asks = (o: { mode?: string; has?: number; all?: number; storage?: number; provider?: number; ticked?: boolean; robots?: [number, number]; coming?: number; net?: boolean; round?: 'buffer' | 'machine' | 'provider' | 'ghost' } = {}): string | undefined => {
  const p = { mode: 'requester', has: 0, all: 42, storage: 0, provider: 0, ticked: false, robots: [5, 5], coming: 0, net: true, ...o };
  const r = lua(`local net = {all_logistic_robots = ${p.robots[0]}, available_logistic_robots = ${p.robots[1]}, passive_provider_points = {{owner = chest{${p.provider ? `{'${PACK}', ${p.provider}}` : ''}}}}, active_provider_points = {},
    get_item_count = function(_, part) if part == 'storage' then return ${p.storage} end return ${p.all} end}
    net.passive_provider_points[1].owner.type = 'logistic-container'
    local near = {}
    local e = strict{name = 'c', type = 'logistic-container', prototype = {logistic_mode = '${p.mode}'}, position = {x = 0, y = 0}, surface = {find_entities_filtered = function(q) assert(q.type == 'inserter') return near end}, request_from_buffers = ${p.ticked}, force = {find_logistic_network_by_position = function() return ${p.net ? 'net' : 'nil'} end},
      get_inventory = function() return inv{${p.has ? `{'${PACK}', ${p.has}}` : ''}} end, get_logistic_point = function() return {targeted_items_deliver = items{${p.coming ? `{'${PACK}', ${p.coming}}` : ''}}} end,
      get_logistic_sections = function() return {sections = {{active = false, filters_count = 1, get_slot = function() error('off') end}, {active = true, filters_count = 2, get_slot = function(i) return i == 1 and {value = {name = '${PACK}', quality = 'normal'}, min = 100} or {} end}}} end}
    ${ROUND[p.round ?? 'none']}
    return unfilled(e)`);
  return r.none ? undefined : unfilledText(r as Unfilled[]);
};
test('a request that is not filled: only in buffer chests, nowhere, no roboport, no robot; quiet while robots bring it', { skip }, () => {
  const lead = `asks for 100 ${PACK} (has 0): `;
  assert.equal(asks(), `${lead}42 lie in buffer chests, but this chest does not take from them: chest_request sets the tick`);
  assert.equal(asks({ all: 0 }), `${lead}nothing of it in this network`);
  assert.equal(asks({ net: false }), `${lead}no roboport covers it`);
  assert.equal(asks({ ticked: true, robots: [5, 0] }), `${lead}no robot free`);
  assert.equal(asks({ provider: 42, robots: [0, 0] }), `${lead}its network has no logistic robots`);
  for (const o of [{ ticked: true }, { provider: 1 }, { storage: 1 }, { coming: 3 }, { has: 100 }, { mode: 'storage' }]) assert.equal(asks(o), undefined, JSON.stringify(o));
  assert.equal(asks({ mode: 'buffer', has: 42 }), `asks for 100 ${PACK} (has 42): nothing of it in this network`, 'its own stock is no supply');
  assert.match(asks({ mode: 'buffer', has: 2 })!, /holds 40 utility-science-pack only in other buffer chests/);
});

test('where the tick would send an item round, the reason does not advise it: into a buffer chest that asks for it, or a machine that makes it', { skip }, () => {
  for (const round of ['buffer', 'machine'] as const) {
    assert.equal(asks({ round }), `asks for 100 ${PACK} (has 0): 42 lie in buffer chests, but this chest does not take from them: leave the tick off, robots would carry its ${PACK} round (an inserter takes it from there back into a buffer chest): put what it waits for into a provider chest, or take its request for ${PACK} away first, then chest_request sets the tick`);
    assert.doesNotMatch(asks({ round, mode: 'buffer', has: 2 })!, /tick/);
  }
  for (const round of ['provider', 'ghost'] as const) assert.match(asks({ round })!, /: chest_request sets the tick$/);
});

test('an inserter that waits at a requester chest without the tick: what lies in buffer chests is named, and it is a fault', { skip }, () => {
  // The case of 25 Dec: 276 green circuits in the chest, 216 red ones in buffer chests, the processing-unit machine stands.
  const at = (o: { ticked?: boolean; all?: number; holds?: string; round?: boolean } = {}) => why(`local near = {} local net = {all_logistic_robots = 5, available_logistic_robots = 5, passive_provider_points = {}, active_provider_points = {}, get_item_count = function(_, part) return part == 'storage' and 0 or ${o.all ?? 216} end}
    local c = strict{name = 'requester-chest', type = 'logistic-container', force = {name = 'player', find_logistic_network_by_position = function() return net end}, prototype = {logistic_mode = 'requester'}, position = {x = 0, y = 0}, surface = {find_entities_filtered = function() return near end}, request_from_buffers = ${o.ticked ?? false},
      get_inventory = function() return inv{${o.holds ?? "{'electronic-circuit', 276}"}} end, get_logistic_point = function() return {targeted_items_deliver = {}} end,
      get_logistic_sections = function() return {sections = {{active = true, filters_count = 1, get_slot = function() return {value = {name = 'advanced-circuit', quality = 'normal'}, min = 40} end}}} end}
    local m = machine{'electronic-circuit', 'advanced-circuit'} m.force = c.force
    ${o.round ? "near = {{pickup_target = c, drop_target = {type = 'assembling-machine', get_recipe = function() return {products = {{name = 'advanced-circuit'}}} end}}}" : ''}
    local i = ins(${FULL}, c, m) i.force = c.force return W.why(i)`);
  const w = at()!;
  assert.equal(whyText(w), 'the assembling-machine-1 has enough electronic-circuit; that chest waits for advanced-circuit: 216 lie in buffer chests, but it does not take from them: chest_request sets the tick');
  assert.match(whyText(at({ round: true })!), /216 lie in buffer chests, but it does not take from them: leave the tick off, robots would carry its advanced-circuit round/);
  assert.deepEqual([isFault(w), keepsOut(w, ['advanced-circuit']), keepsOut(w, ['electronic-circuit'])], [true, true, false]);
  assert.match(whyText(at({ holds: '' })!), /that chest waits for advanced-circuit: 216 lie/);
  for (const o of [{ ticked: true }, { all: 0 }]) { const q = at(o)!; assert.deepEqual([q.buffers, isFault(q)], [undefined, false]); }
});

/** 25 Dec: a silo that waits, its inserter, an empty chest; o.near: Lua of what else stands round the chest (it is c). */
const EMPTY = (o: { chest?: string; mode?: string; near?: string; robots?: number | 'none'; lies?: Record<string, number>; has?: number; filter?: string; lab?: boolean; /** The filter of the storage chest. */ keeps?: string } = {}) => {
  const type = o.mode === '' ? 'container' : 'logistic-container', lies = Object.entries(o.lies ?? { 'processing-unit': 59 }).map(([n, k]) => `['${n}'] = ${k}`).join(', ');
  return why(`local near = {}
    local f = {name = 'player', current_research = {research_unit_ingredients = {{name = 'processing-unit'}}}, find_logistic_network_by_position = function() return ${o.robots === 'none' ? 'nil' : `{all_logistic_robots = ${o.robots ?? 5}, get_item_count = function(n) return ({${lies}})[n] or 0 end}`} end}
    local c = strict{name = '${o.chest ?? 'passive-provider-chest'}', type = '${type}', force = f, prototype = {logistic_mode = '${o.mode ?? 'passive-provider'}'}, position = {x = 0, y = 0}, surface = {find_entities_filtered = function() return near end}, get_inventory = function() return inv{} end, storage_filter = ${o.keeps ? `{name = '${o.keeps}', quality = 'normal'}` : 'false'}}
    local d = strict{name = 'rocket-silo', type = '${o.lab ? 'lab' : 'rocket-silo'}', force = f, status = ST.item_ingredient_shortage, prototype = {lab_inputs = {}}, get_recipe = function() return {ingredients = {{type = 'item', name = 'processing-unit', amount = 10}, {type = 'item', name = 'rocket-fuel', amount = 10}, {type = 'fluid', name = 'water', amount = 10}}}, 'normal' end,
      get_inventory = function(n) return {get_item_count = function(i) return i == 'rocket-fuel' and 10 or ${o.has ?? 0} end} end}
    ${o.near ? `near = {${o.near}}` : ''}
    return W.why(ins(${SRC}, c, d, {${o.filter ? `filter = {mode = 'whitelist', {name = '${o.filter}'}}` : ''}}))`);
};
test('an empty chest that robots never fill, before a machine that lacks what lies in the network: what to put there instead', { skip }, () => {
  const w = EMPTY()!, text = 'the chest it takes from is empty, and robots never fill a passive-provider-chest: replace it by a requester-chest that asks for processing-unit (59 lie in this network)';
  assert.equal(whyText(w), text);
  assert.deepEqual([isFault(w), keepsOut(w, ['processing-unit']), keepsOut(w, ['rocket-fuel'])], [true, true, false]);
  const silo = { name: 'rocket-silo', x: 9, y: 9, lacks: ['processing-unit'], lines: [], hands: [], stands: [{ name: 'inserter', x: 4, y: 9, why: w }] };
  assert.deepEqual(heldUpLines({ machines: [silo], lines: [] }), [`the rocket-silo at 9,9 waits for processing-unit; the inserter 4,9 that feeds it stands: ${text}`]);
  assert.match(whyText(EMPTY({ chest: 'active-provider-chest', mode: 'active-provider' })!), /robots never fill an active-provider-chest: replace/);
  assert.match(whyText(EMPTY({ chest: 'storage-chest', mode: 'storage', lies: {} })!), /robots never fill a storage-chest on demand: .* asks for processing-unit \(none lies in this network\)$/);
  assert.equal(whyText(EMPTY({ chest: 'iron-chest', mode: '' })!), 'the chest it takes from is empty: a requester-chest here that asks for processing-unit would be filled by robots (59 lie in this network)');
  assert.match(whyText(EMPTY({ lab: true })!), /asks for processing-unit \(59 lie/);
  assert.match(whyText(EMPTY({ has: 9 })!), /asks for processing-unit/);
});

test('it says only that the chest is empty when something fills it, the machine lacks nothing, the good is nowhere, or no robots could bring it', { skip }, () => {
  const plain = (o: Parameters<typeof EMPTY>[0], note: string) => { const w = EMPTY(o)!; assert.deepEqual([whyText(w), isFault(w)], ['the chest it takes from is empty', false], note); };
  plain({ near: "{type = 'inserter', drop_target = c}" }, 'an inserter fills it');
  plain({ near: "{type = 'loader-1x1', loader_container = c, loader_type = 'input'}" }, 'a belt end fills it');
  plain({ near: "{type = 'mining-drill', drop_target = c}" }, 'a drill fills it');
  plain({ near: "{type = 'furnace', drop_target = c, drop_position = {x = 0, y = 0}}" }, 'a recycler fills it');
  plain({ near: "{type = 'furnace', drop_position = {x = 0.3, y = -0.5}}" }, 'a recycler that has put out nothing yet');
  plain({ chest: 'storage-chest', mode: 'storage', keeps: 'processing-unit' }, 'its filter names the item: robots bring that there');
  assert.ok(EMPTY({ chest: 'storage-chest', mode: 'storage', keeps: 'rocket-fuel' })!.never, 'filtered for something else');
  assert.ok(EMPTY({ near: "{type = 'furnace', drop_position = {x = 0.6, y = 0}}, {type = 'furnace'}" })!.never, 'furnaces that put nothing there');
  plain({ chest: 'iron-chest', mode: '', lies: {} }, 'an iron chest, nothing of it in the network');
  plain({ has: 10 }, 'the machine has enough for the next one');
  plain({ robots: 'none' }, 'no network');
  plain({ robots: 0 }, 'no logistic robots');
  plain({ filter: 'rocket-fuel' }, 'the filter does not let it through');
  plain({ chest: 'buffer-chest', mode: 'buffer' }, 'robots do fill a buffer chest');
  for (const near of ["{type = 'inserter', drop_target = {}, pickup_target = c}", "{type = 'loader', loader_container = c, loader_type = 'output'}", "{type = 'loader', loader_container = {}, loader_type = 'input'}"]) assert.ok(EMPTY({ near })!.never, near);
});

test('a machine that puts into a requester chest nothing empties: said also while it works, and not in a direct chain', { skip }, () => {
  const out = (o: { status?: string; near?: string; mode?: string; from?: string; full?: boolean; net?: boolean; trash?: boolean } = {}) => why(`local near = {}
    local f = {name = 'player', find_logistic_network_by_position = function() return ${o.net === false ? 'nil' : '{all_logistic_robots = 5}'} end}
    local c = strict{name = 'requester-chest', type = 'logistic-container', force = f, prototype = {logistic_mode = '${o.mode ?? 'requester'}'}, position = {x = 0, y = 0}, surface = {find_entities_filtered = function() return near end}, get_inventory = function() return inv({{'copper-cable', 200}}, ${o.full ? 0 : 5}) end, get_logistic_point = function() return {trash_not_requested = ${o.trash ?? false}} end}
    near = {${o.near ?? ''}}
    return W.why(ins('${o.status ?? 'working'}', ${o.from ?? "machine({'copper-plate'}, nil, {{'copper-cable', 2}})"}, c, {hand = 'copper-cable'}))`);
  const text = 'robots do not take from the requester-chest it puts into, and nothing else does: use a passive-provider-chest there', w = out()!;
  assert.deepEqual([w.k, whyText(w), isFault(w)], ['sink', text, true]);
  assert.equal(whyText(out({ status: 'waiting_for_space_in_destination', full: true })!), `the chest it puts into is full: 200 copper-cable; ${text}`);
  assert.ok(out({ near: "{type = 'inserter', pickup_target = {}, drop_target = c}" }));
  assert.equal(out({ near: "{type = 'inserter', pickup_target = c}" }), undefined, 'a machine takes from it by inserter');
  assert.equal(out({ near: "{type = 'loader', loader_container = c, loader_type = 'output'}" }), undefined, 'a belt starts there');
  assert.equal(out({ mode: 'passive-provider' }), undefined);
  assert.equal(out({ from: "chest{{'copper-cable', 2}}" }), undefined, 'filled from a chest: no output of a machine');
  assert.equal(out({ net: false }), undefined, 'outside any network');
  assert.equal(out({ trash: true }), undefined, 'Trash unrequested is ticked: robots empty it');
  const line = placeLine({ x: 1, y: 1, before: '' }, { surface: 'nauvis', seen: true, things: [{ n: 'inserter', x: 1, y: 1, on: true, status: 'working', why: w }] }, []);
  assert.ok(line.endsWith(text) && !/stands/.test(line), line);
});

test('where an item lies in a network: the chest in sight that holds most, never what a requester chest has', { skip }, () => {
  const at = (chests: string, count: number) => liesText(lua(`local F = {is_chunk_visible = function(_, p) return p[1] < 3 end}
    local function c(name, mode, x, n) return {owner = {type = 'logistic-container', name = name, force = F, prototype = {logistic_mode = mode}, position = {x = x, y = 1.5}, get_inventory = function() return {get_item_count = function() return n end} end}} end
    local l = {${chests}}
    return lies({get_item_count = function() return ${count} end, passive_provider_points = {l[1]}, active_provider_points = {}, storage_points = {l[2]}, requester_points = {l[3]}}, 'x')`) as Lies);
  const P = "c('passive-provider-chest', 'passive-provider', 1.5, 59)";
  assert.equal(at(P, 59), '59 in the passive-provider-chest at 1.5, 1.5');
  assert.equal(at(`${P}, c('storage-chest', 'storage', 5.5, 70), c('requester-chest', 'requester', 6.5, 900)`, 129), '129 in this network, 70 of them in the storage-chest at 5.5, 1.5');
  assert.equal(at(`${P}, c('storage-chest', 'storage', 200.5, 70), c('buffer-chest', 'buffer', 6.5, 60)`, 189), '189 in this network, 60 of them in the buffer-chest at 6.5, 1.5');
  assert.equal(at("c('passive-provider-chest', 'passive-provider', 200.5, 59)", 59), '59 in this network', 'out of sight');
  assert.equal(at('', 0), 'none in this network');
  assert.equal(liesText(undefined), 'no roboport covers this place');
});

test('what runs below the ground in an underground belt is not what an inserter could take', { skip }, () => {
  const under = `local b = belt{} b.type, b.name = 'underground-belt', 'underground-belt'
    b.get_max_transport_line_index = function() return 4 end
    b.get_transport_line = function(n) return {get_contents = function() return items(n > 2 and {{'coal', 6}} or {{'solid-fuel', 2}}) end} end`;
  assert.equal(says(`${under} return W.why(ins(${SRC}, b, belt{}, {filter = {mode = 'whitelist', {name = 'coal', quality = 'normal'}}}))`), 'its filter takes only coal, the belt carries solid-fuel');
});
