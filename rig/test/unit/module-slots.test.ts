// Module slots: the reads run as real Lua on a made-up world (a member it does not know is an error, as in the game); the words; and
// insert_into and put_in_slot of the real Player with modules: one click fills all slots, what is not allowed is refused before anything moves.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Player } from '../../src/player.ts';
import { MOUSE } from '../../src/keys.ts';
import { defaultTools, validateInput } from '../../../agent/src/tools.ts';
import { fullText, groupLines, moduleRefusal, readModuleFit, readModuleGroups, slotsText, type ModuleFit } from '../../src/module-slots.ts';

const skip = spawnSync('lua', ['-v']).status === 0 ? false : 'no lua on this machine';
const WORLD = `
local function strict(what, t) return setmetatable(t, {__index = function(_, k) if MAYBE[k] then return nil end error(what .. ' has no member ' .. tostring(k)) end}) end
MAYBE = {allowed_effects = 1, allowed_module_categories = 1}
local function set(...) local o = {} for _, k in ipairs{...} do o[k] = true end return o end
local function module(n, category, tier, effects) return strict(n, {name = n, type = 'module', category = category, tier = tier, module_effects = effects}) end
local items = {
  ['speed-module'] = module('speed-module', 'speed', 1, {speed = 0.2, consumption = 0.5, quality = -0.01}),
  ['speed-module-2'] = module('speed-module-2', 'speed', 2, {speed = 0.3, consumption = 0.6, quality = -0.015}),
  ['productivity-module'] = module('productivity-module', 'productivity', 1, {productivity = 0.04, consumption = 0.4, pollution = 0.05, speed = -0.05}),
  ['efficiency-module'] = module('efficiency-module', 'efficiency', 1, {consumption = -0.3}),
  coal = strict('coal', {name = 'coal', type = 'item'}),
}
prototypes = {
  item = items,
  get_item_filtered = function(f) assert(f[1].filter == 'type' and f[1].type == 'module') local o = {} for n, p in pairs(items) do if p.type == 'module' then o[n] = p end end return o end,
  recipe = {gear = strict('gear', {}), pipe = strict('pipe', {allowed_effects = {speed = true, consumption = true, pollution = true, productivity = false}}), better = strict('better', {})},
}
local ingredients = {gear = {{type = 'item', name = 'iron-plate'}}, pipe = {{type = 'item', name = 'iron-plate'}}, better = {{type = 'item', name = 'speed-module'}}}
local function slots(n, held)
  local inv = strict('inventory', {is_empty = function() return #held == 0 end, count_empty_stacks = function() return n - #held end,
    get_contents = function() local by, o = {}, {} for _, h in ipairs(held) do if not by[h] then by[h] = {name = h, count = 0} o[#o + 1] = by[h] end by[h].count = by[h].count + 1 end return o end})
  local list = {}
  for i = 1, n do list[i] = held[i] and strict('stack', {valid_for_read = true, name = held[i], prototype = items[held[i]]}) or strict('stack', {valid_for_read = false}) end
  return setmetatable({}, {__len = function() return n end, __index = function(_, k) if type(k) == 'number' then return list[k] end return inv[k] end})
end
local all = {}
for _, m in ipairs(MACHINES) do
  all[#all + 1] = strict(m.name, {name = m.name, type = m.type, position = {x = m.x, y = 0}, prototype = strict('prototype', {allowed_effects = m.takes and set(table.unpack(m.takes)) or nil}),
    get_module_inventory = function() return m.slots and slots(m.slots, m.held or {}) or nil end,
    get_recipe = function() return m.recipe and strict('recipe', {name = m.recipe, ingredients = ingredients[m.recipe]}) or nil end})
end
local force = {recipes = {['speed-module'] = {enabled = KNOWN}}}
game = {get_player = function() return {force = force, surface = {find_entities_filtered = function(q)
  assert(q.force == force)
  local out = {}
  for _, e in ipairs(all) do
    local inside = q.area and e.position.x >= q.area[1][1] and e.position.x <= q.area[2][1] or q.position and e.name == q.name and math.abs(e.position.x - q.position[1]) <= q.radius
    local kind = not q.type for _, t in ipairs(q.type or {}) do kind = kind or t == e.type end
    if inside and kind then out[#out + 1] = e end
  end
  return out
end}} end}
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
helpers = {table_to_json = json}
`;

type M = { name: string; type: string; x: number; slots?: number; held?: string[]; recipe?: string; takes?: string[] };
const lit = (v: unknown): string => Array.isArray(v) ? '{' + v.map(lit).join(',') + '}' : v && typeof v === 'object'
  ? '{' + Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `["${k}"]=${lit(x)}`).join(',') + '}' : JSON.stringify(v);
const bridge = (machines: M[], known = true): any => ({ raw: async (r: { code: string }) => {
  const args = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]!);
  const run = spawnSync('lua', ['-'], { input: [`MACHINES = ${lit(machines)}`, `KNOWN = ${known}`, WORLD, `local A = ${lit(args)}`, 'io.write((function()', r.code.slice(r.code.indexOf('\n') + 1), 'end)())'].join('\n'), encoding: 'utf8', timeout: 20_000 });
  assert.equal(run.status, 0, run.stderr);
  return { ok: true, result: run.stdout };
} });
const ALL = ['speed', 'consumption', 'pollution', 'productivity'];
const am2 = (x: number, o: Partial<M> = {}): M => ({ name: 'assembling-machine-2', type: 'assembling-machine', x, slots: 2, takes: ALL, recipe: 'gear', ...o });
const lab = (x: number, held: string[] = []): M => ({ name: 'lab', type: 'lab', x, slots: 2, held, takes: ALL });
const furnace: M = { name: 'stone-furnace', type: 'furnace', x: 5 };
const BOX = { left_top: { x: -10, y: -10 }, right_bottom: { x: 10, y: 10 } };

test('the screen: one entry for each kind with slots, machines outside the box and without slots left out', { skip }, async () => {
  const g = await readModuleGroups(bridge([lab(0), lab(1, ['speed-module']), lab(50), am2(2, { held: ['speed-module', 'speed-module'] }), furnace]), 'a1', BOX);
  assert.deepEqual(g, [{ name: 'lab', machines: 2, slots: 4, empty: 3 }, { name: 'assembling-machine-2', machines: 1, slots: 2, empty: 0 }]);
  assert.deepEqual(groupLines(g), ['lab: 3 of 4 empty in 2']);
});

test('nothing is said of empty slots as long as no module can be made', { skip }, async () => {
  assert.deepEqual(await readModuleGroups(bridge([lab(0)], false), 'a1', BOX), []);
});

const fit = (m: M, item: string) => readModuleFit(bridge([m]), 'a1', m.name, { x: m.x, y: 0 }, item) as Promise<ModuleFit>;

test('one machine: slots, what is in them, and which are a lower module of the same kind', { skip }, async () => {
  const f = await fit(am2(0, { slots: 4, held: ['speed-module', 'productivity-module'] }), 'speed-module-2');
  assert.deepEqual([f.slots, f.empty, f.lower, f.barred], [4, 2, 1, undefined]);
  assert.equal(slotsText(f), '4 slots, 2 empty; in them: 1 speed-module, 1 productivity-module');
  assert.equal((await fit(am2(0, { held: ['speed-module-2'] }), 'speed-module')).lower, 0); // a better one is not changed for a lower
  assert.equal(slotsText({ slots: 2, empty: 2 }), '2 slots, 2 empty');
});

test('what a module may not go into, and why; its drawbacks (a speed module lowers quality) bar nothing', { skip }, async () => {
  const says = async (m: M, item: string) => moduleRefusal(m.name, item, await fit(m, item));
  assert.equal(await says(am2(0), 'productivity-module'), undefined);
  assert.equal(await says(am2(0, { recipe: 'pipe' }), 'speed-module'), undefined);
  assert.equal(await says(am2(0, { recipe: 'pipe' }), 'efficiency-module'), undefined);
  assert.equal(await says(am2(0, { recipe: undefined }), 'productivity-module'), undefined);
  assert.match((await says(am2(0, { recipe: 'pipe' }), 'productivity-module'))!, /cannot be used in assembling-machine-2 while it makes pipe: productivity modules only go where intermediate products are made/);
  assert.match((await says({ name: 'beacon', type: 'beacon', x: 0, slots: 2, takes: ['speed', 'consumption', 'pollution'] }, 'productivity-module'))!, /cannot be used in beacon: it takes no productivity modules/);
  assert.equal(await says({ ...furnace, takes: [] }, 'speed-module'), 'stone-furnace has no module slots');
  assert.equal(await says({ name: 'steel-chest', type: 'logistic-container', x: 0 }, 'speed-module'), undefined); // it stores them
  assert.equal(await readModuleFit(bridge([lab(0)]), 'a1', 'lab', { x: 0, y: 0 }, 'coal'), null);
  assert.equal(await readModuleFit(bridge([lab(0)]), 'a1', 'lab', { x: 3, y: 0 }, 'speed-module'), null);
});

test('a module that is an ingredient of the recipe is marked as one', { skip }, async () => {
  assert.equal((await fit(am2(0, { recipe: 'better' }), 'speed-module')).input, true);
  assert.equal((await fit(am2(0), 'speed-module')).input, undefined);
});

// ---------- the player ----------

type F = Partial<ModuleFit> | null;
/** Machines at x 0, 4, 8, each with what readModuleFit says of it. */
function hands(fits: F[], stacks = [50], o: { deadClick?: boolean; bagFull?: boolean } = {}) {
  const w = { bag: [...stacks], hand: 0, got: fits.map(() => 0), aimed: -1, clicks: 0, presses: 0, fallback: 0 };
  const full = (i: number) => ({ type: 'assembling-machine', slots: 4, empty: 4, lower: 0, ...fits[i] }) as ModuleFit;
  const put = (k: number, room: number) => { const n = Math.min(k, Math.max(0, room - w.got[w.aimed]!)); w.got[w.aimed]! += n; w.hand -= n; };
  const held = async () => w.bag.reduce((a, b) => a + b, 0) + w.hand;
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    name: 'a1', have: held, held, ammoSlots: async () => [], returnBorrowed: async () => {}, releaseAll: async () => {}, closeGui: async () => ({ ok: true }),
    bridge: { raw: async (r: { code: string }) => { const at = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]!).at, i = at.x / 4; return { ok: true, result: JSON.stringify(fits[i] === null ? {} : full(i)) }; } },
    inReach: async (e: any) => ({ ok: true, entity: { ...e, type: 'assembling-machine' } }),
    handOut: async () => ({ ok: true }),
    putCarried: async () => { w.fallback++; return { ok: true, moved: 1, requested: null }; },
    pickItem: async () => { if (w.hand) return { ok: true, count: w.hand }; const n = w.bag.shift(); if (!n) return { ok: false, reason: 'not in inventory' }; w.hand = n; return { ok: true, count: n }; },
    clearCursor: async () => { if (w.hand) w.bag.push(w.hand); w.hand = 0; return { ok: true }; },
    select: async (e: any) => { w.aimed = e.position.x / 4; return { ok: true, screen: { x: 0, y: 0 } }; },
    aim: async () => ({ ok: true, screen: { x: 0, y: 0 } }),
    self: async () => ({ cursor: w.hand ? { name: 'speed-module', count: w.hand } : null, selected: w.aimed < 0 ? null : { name: 'assembling-machine-3', position: { x: w.aimed * 4, y: 0 } } }),
    ctrlClick: async (_at: unknown, button: number = MOUSE.left) => { w.clicks++; if (!o.deadClick) put(button === MOUSE.right ? Math.max(1, Math.floor(w.hand / 2)) : w.hand, full(w.aimed).empty + (o.bagFull ? 0 : full(w.aimed).lower)); },
    freeSlots: async () => (o.bagFull && !w.hand ? 0 : 1), // the slot the stack in the hand came from reads as free
    tap: async () => { w.presses++; put(1, full(w.aimed).empty); },
    until: async (read: () => Promise<any>, ok: (v: any) => boolean) => { const value = await read(); return { held: ok(value), value }; },
  });
  return { w, p, run: (count?: number, also: number[] = []) => p.insertInto({ name: 'assembling-machine-3', position: { x: 0, y: 0 } }, 'speed-module', count, also.length ? { also: also.map((x) => ({ x, y: 0 })) } : {}) as Promise<any> };
}

test('no count, or as many as are empty: one click fills the slots and the rest of the stack is in the bag again', async () => {
  for (const count of [undefined, 4]) {
    const f = hands([{}]), r = await f.run(count);
    assert.deepEqual([r.ok, r.moved, r.requested, r.why, f.w.clicks, f.w.presses, f.w.hand, f.w.bag], [true, 4, count ?? null, undefined, 1, 0, 0, [46]]);
  }
});

test('fewer than the empty slots: just that many, one by one', async () => {
  const f = hands([{}]), r = await f.run(1);
  assert.deepEqual([r.moved, r.why, f.w.clicks, f.w.presses, f.w.got], [1, undefined, 0, 1, [1]]);
});

test('more than there is room for: the slots are filled and the answer says so', async () => {
  const f = hands([{ empty: 2, items: [{ name: 'speed-module', count: 2 }] }]), r = await f.run(10);
  assert.deepEqual([r.moved, r.requested, r.why], [2, 10, 'all 4 module slots are full now: the rest stays in your bag']);
});

test('lower modules of the kind are changed by the click, not when only the empty slots are asked for', async () => {
  const f = hands([{ empty: 1, lower: 3 }]), r = await f.run();
  assert.deepEqual([r.moved, r.why, f.w.clicks], [4, '3 lower modules came out to your bag', 1]);
  const g = hands([{ empty: 1, lower: 3 }]);
  assert.deepEqual([(await g.run(1)).moved, g.w.clicks, g.w.presses], [1, 0, 1]);
  const h = hands([{ empty: 1, lower: 3 }]), s = await h.run(2);
  assert.deepEqual([s.moved, h.w.clicks], [1, 0]);
  assert.equal(s.why, '3 lower modules stayed in the slots: to change them call for this machine alone, without a count and with 4 speed-module in your bag (this call had 2 for it)');
});

test('only lower modules in the slots and a count too small: nothing is moved, and the reason is what changes them, not that it takes none', async () => {
  const f = hands([{ empty: 0, lower: 4 }]), r = await f.run(2);
  assert.deepEqual([r.ok, r.moved, f.w.clicks, f.w.presses, f.w.hand], [false, 0, 0, 0, 0]);
  assert.equal(r.reason, '4 lower modules stayed in the slots: to change them call for this machine alone, without a count and with 4 speed-module in your bag (this call had 2 for it)');
  const g = hands([{ empty: 0, lower: 4 }]), s = await g.run(4); // exactly as many as there are
  assert.deepEqual([s.moved, s.why, g.w.clicks], [4, '4 lower modules came out to your bag', 1]);
});

test('a full bag: the lower modules cannot come out, and that is the reason, with or without a count, also when an empty slot was filled', async () => {
  for (const count of [undefined, 4]) {
    const f = hands([{ empty: 0, lower: 4 }], [50], { bagFull: true }), r = await f.run(count);
    assert.deepEqual([r.ok, r.moved, f.w.clicks, f.w.hand], [false, 0, 1, 0]);
    assert.equal(r.reason, '4 lower modules stayed in the slots, there is no room for them: your bag is full: put something away first (insert_into a chest), then call again');
    const g = hands([{ empty: 1, lower: 3 }], [50], { bagFull: true }), s = await g.run(count);
    assert.deepEqual([s.ok, s.moved], [true, 1]);
    assert.match(s.why, /^3 lower modules stayed in the slots, there is no room for them: your bag is full/);
  }
});

test('a click that changes no lower module with room in the bag: too few carried is said, else only what was seen', async () => {
  const f = hands([{ empty: 0, lower: 4 }], [2], { deadClick: true });
  assert.equal((await f.run()).reason, '4 lower modules stayed in the slots: 4 speed-module are needed to change them all, you had 2');
  const g = hands([{ empty: 0, lower: 4 }], [50], { deadClick: true });
  assert.equal((await g.run()).reason, '4 lower modules stayed in the slots: the click did not change them');
});

test('a click that does nothing is followed by single presses', async () => {
  const f = hands([{}], [50], { deadClick: true });
  assert.deepEqual([(await f.run()).moved, f.w.clicks >= 1, f.w.got], [4, true, [4]]);
});

test('full, not allowed, no slots, none carried: refused with the reason and not one input', async () => {
  for (const [fits, stacks, why] of [
    [{ empty: 0, items: [{ name: 'speed-module-3', count: 4 }] }, [50], /all 4 module slots of the assembling-machine-3 are full \(4 speed-module-3\)\. To swap, call pick_from_slot /],
    [{ recipe: 'pipe', barred: { by: 'recipe', effect: 'productivity' } }, [50], /while it makes pipe: productivity modules only go where/],
    [{ slots: 0, empty: 0 }, [50], /assembling-machine-3 has no module slots/],
    [{}, [], /not in inventory/],
  ] as [F, number[], RegExp][]) {
    const f = hands([fits], stacks), r = await f.run();
    assert.deepEqual([r.ok, r.moved, f.w.clicks, f.w.presses, f.w.fallback], [false, 0, 0, 0, 0]);
    assert.match(r.reason, why);
  }
  assert.equal(fullText('lab', { type: 'lab', slots: 2, empty: 0, lower: 0, items: [{ name: 'speed-module', count: 2 }] }), 'all 2 module slots of the lab are full (2 speed-module)');
});

/** The calls a refusal prints, each checked against the real tool: the name is registered, the arguments pass its schema. */
function printed(reason: string): { name: string; input: Record<string, unknown> }[] {
  const registry = defaultTools();
  return [...reason.matchAll(/([a-z_]+) (\{[^}]*\})/g)].map(([, name, json]) => {
    const tool = registry.get(name!), input = JSON.parse(json!);
    assert.ok(tool, `no tool ${name}`);
    assert.equal(validateInput(tool.input_schema, input), null);
    return { name: name!, input };
  });
}
const call = (slot: number) => ({ name: 'pick_from_slot', input: { name: 'assembling-machine-3', x: 0, y: 0, role: 'modules', slot, reason: '' } });

test('slots full of other modules: one pick_from_slot per slot to free; a repeat is one line', async () => {
  const items = [{ name: 'productivity-module', count: 3 }, { name: 'efficiency-module', count: 1 }];
  const f = hands([{ empty: 0, items }, { empty: 0, items }]);
  const first = (await f.run()).reason as string;
  assert.match(first, /^all 4 module slots of the assembling-machine-3 are full \(3 productivity-module, 1 efficiency-module\)\. To swap, call pick_from_slot .*, then call insert_into again$/);
  assert.deepEqual(printed(first), [1, 2, 3, 4].map(call));
  const again = await f.run();
  assert.deepEqual([again.ok, again.reason], [false, 'module slots full as before: swap as answered for 0, 0 (pick_from_slot role modules slot 1, 2, 3, 4 at 0, 0, then insert_into)']);
  assert.deepEqual([f.w.clicks, f.w.presses], [0, 0]);
});

test('a machine whose recipe makes the slotted module: the calls still address the module slots; only as many as offered, past its own', async () => {
  const fit = { empty: 0, recipe: 'speed-module-2', items: [{ name: 'speed-module-3', count: 4 }] };
  assert.deepEqual(printed((await hands([fit]).run(2)).reason), [1, 2].map(call));
  assert.deepEqual(printed((await hands([fit], [1]).run()).reason), [1].map(call)); // one carried
  const mixed = { empty: 0, items: [{ name: 'speed-module', count: 2 }, { name: 'efficiency-module', count: 2 }] };
  assert.deepEqual(printed((await hands([mixed]).run(1)).reason), [1, 2, 3].map(call)); // which slots hold its own is not known
});

test('the same module in all slots is not a refusal, for one machine and for several', async () => {
  const has = { empty: 0, items: [{ name: 'speed-module', count: 4 }] };
  const r = await hands([has]).run(4);
  assert.deepEqual([r.ok, r.moved, r.why], [true, 0, 'the assembling-machine-3 already has them: speed-module in all 4 module slots, nothing to do']);
  const s = await hands([has, has]).run(4, [4]);
  assert.deepEqual([s.ok, s.moved], [true, 0]);
  assert.match(s.why, /at 4, 0: the assembling-machine-3 already has them/);
});

test('an ingredient of the recipe, a chest and a machine not found go the old way', async () => {
  for (const f of [hands([{ input: true }]), hands([{ type: 'container', slots: 0, empty: 0 }]), hands([null])]) {
    await f.run();
    assert.deepEqual([f.w.fallback, f.w.clicks], [1, 0]);
  }
});

test('several machines: each gets its share, a full one and one that takes none are named, the others still get theirs', async () => {
  const f = hands([{}, { empty: 0, items: [{ name: 'efficiency-module', count: 4 }] }, {}]), r = await f.run(4, [4, 8]);
  assert.deepEqual([r.ok, r.moved, f.w.got, f.w.clicks, f.w.hand], [true, 8, [4, 0, 4], 2, 0]);
  assert.match(r.why, /at 4, 0: all 4 module slots .* are full/);
  const g = hands([{}, {}, {}], [6]), s = await g.run(undefined, [4, 8]);
  assert.deepEqual([s.moved, g.w.got], [6, [2, 2, 2]]);
});

test('several machines without a count: a share too small for the lower modules is said for each machine, a full bag too', async () => {
  const low = { empty: 0, lower: 4 }, f = hands([low, {}, low], [9]), r = await f.run(undefined, [4, 8]);
  assert.deepEqual([r.ok, r.moved, f.w.got, f.w.hand], [true, 8, [0, 4, 4], 0]);
  assert.match(r.why, /at 0, 0: 4 lower modules stayed in the slots: to change them call for this machine alone, without a count and with 4 speed-module in your bag \(this call had 3 for it\)/);
  const g = hands([low, low], [50], { bagFull: true }), s = await g.run(undefined, [4]);
  assert.deepEqual([s.ok, s.moved], [false, 0]);
  assert.match(s.reason, /there is no room for them: your bag is full/);
  const h = hands([{ empty: 1, lower: 3 }, {}], [50], { bagFull: true }), p = await h.run(undefined, [4]);
  assert.deepEqual([p.moved, h.w.got], [5, [1, 4]]);
  assert.match(p.why, /at 0, 0: 3 lower modules stayed in the slots, there is no room for them/);
});

test('put_in_slot: a module the machine does not take, a machine without slots or without a recipe is refused before the click', async () => {
  const at = { name: 'assembling-machine-3', position: { x: 0, y: 0 } };
  const go = async (f: ReturnType<typeof hands>, opened: object) => {
    f.p.openEntity = async () => ({ ok: true, opened: { ...at, type: 'assembling-machine', recipe: 'pipe', inventories: { modules: { size: 4, items: [] } }, ...opened } });
    f.p.guiSlot = async () => ({ ok: true, at: { x: 1, y: 1 } });
    f.p.click = async () => { f.w.clicks++; };
    const r = await f.p.putInSlot(at, 'modules', 1, { item: 'productivity-module' });
    assert.deepEqual([r.ok, f.w.clicks], [false, 0]);
    return r.reason as string;
  };
  assert.match(await go(hands([{ recipe: 'pipe', barred: { by: 'recipe', effect: 'productivity' } }]), {}), /while it makes pipe/);
  assert.match(await go(hands([{}]), { inventories: { modules: { size: 0, items: [] } } }), /has no module slots/);
  assert.match(await go(hands([{}]), { recipe: null }), /set_recipe first/);
});
