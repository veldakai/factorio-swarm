// Live: upgrade swaps machines, belts, furnaces and an inserter where they stand; direction, recipe, contents and items on belts stay
// and the old ones are back in the bag (server's truth). place and build_plan refuse such a spot and name upgrade.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { upgrade } from '../../src/routines/upgrade.ts';
import { buildPlan } from '../../src/routines/build-plan.ts';
import { Looks } from '../../src/looks.ts';
import { defaultTools } from '../../../agent/src/tools.ts';
import { noBoardHands } from '../../../agent/src/hands-guard.ts';

const ctx = await connect();
const { p, truth } = ctx;
const hands = Object.assign(p, { looks: new Looks(p) });
after(async () => { await p.releaseAll().catch(() => {}); await p.clearCursor().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });

test('upgrade: 3 assemblers (one short in the bag), 10 belts with an underground pair, 2 furnaces, an inserter', async (t) => {
  const home = await arena(truth, { x: 0, y: 24 });
  const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
  await truth(`local s = P.surface
    P.force.chart(s, {{${o.x - 40}, ${o.y - 40}}, {${o.x + 40}, ${o.y + 40}}})
    for _, e in ipairs(s.find_entities_filtered{area = {{${o.x - 20}, ${o.y - 20}}, {${o.x + 30}, ${o.y + 20}}}}) do if e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = ${o.x - 20}, ${o.x + 30} do for y = ${o.y - 20}, ${o.y + 20} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    local function make(n, x, y, extra) local a = {name = n, position = {${o.x} + x, ${o.y} + y}, force = P.force} for k, v in pairs(extra or {}) do a[k] = v end return assert(s.create_entity(a), n) end
    for _, x in ipairs{2.5, 6.5, 10.5} do local m = make('assembling-machine-1', x, -4.5) m.set_recipe('iron-gear-wheel') m.insert{name = 'iron-plate', count = 7} end
    for k = 0, 7 do local b = make('transport-belt', 1.5 + k, 3.5, {direction = defines.direction.east}) b.get_transport_line(1).insert_at_back{name = 'iron-ore'} end
    make('underground-belt', 9.5, 3.5, {direction = defines.direction.east, type = 'input'})
    make('underground-belt', 12.5, 3.5, {direction = defines.direction.east, type = 'output'})
    for _, x in ipairs{3, 6} do make('stone-furnace', x, 8).insert{name = 'iron-ore', count = 5} end
    make('inserter', 10.5, 7.5, {direction = defines.direction.west})
    for n, c in pairs{['assembling-machine-2'] = 2, ['fast-transport-belt'] = 8, ['fast-underground-belt'] = 2, ['steel-furnace'] = 2, ['fast-inserter'] = 1} do P.insert{name = n, count = c} end
    return true`);
  await new Promise((r) => setTimeout(r, 1200));
  const world = () => truth(`local r = {machines = {}, items = 0, bag = {}}
    for _, e in ipairs(P.surface.find_entities_filtered{area = {{${o.x}, ${o.y - 10}}, {${o.x + 20}, ${o.y + 12}}}, force = P.force}) do
      if e.type ~= 'character' then
        local rc = e.type == 'assembling-machine' and e.get_recipe()
        local held = e.type == 'assembling-machine' and e.get_item_count('iron-plate') or e.type == 'furnace' and e.get_item_count('iron-ore') or 0
        r.machines[#r.machines + 1] = e.name .. '@' .. (e.position.x - ${o.x}) .. ',' .. (e.position.y - ${o.y}) .. ',' .. e.direction .. (e.type == 'underground-belt' and ',' .. e.belt_to_ground_type or '') .. (rc and ',' .. rc.name or '') .. (held > 0 and ',' .. held or '')
        if e.type == 'transport-belt' or e.type == 'underground-belt' then for i = 1, e.get_max_transport_line_index() do r.items = r.items + e.get_transport_line(i).get_item_count() end end
      end
    end
    for _, i in ipairs(P.get_main_inventory().get_contents()) do r.bag[i.name] = i.count end
    if P.cursor_stack.valid_for_read then r.bag.cursor = P.cursor_stack.name end
    table.sort(r.machines) return r`) as Promise<{ machines: string[]; items: number; bag: Record<string, number | string> }>;
  const before = await world();

  // place and build_plan do not swap: they name upgrade
  const placed = await p.place('steel-furnace', { x: o.x + 3, y: o.y + 8 });
  assert.match((placed as { reason?: string }).reason ?? '', /stone-furnace stands there: use upgrade/);
  const plan = await buildPlan(hands, { entities: [{ name: 'fast-inserter', x: o.x + 10.5, y: o.y + 7.5, direction: 'west' }] });
  assert.match(JSON.stringify(plan), /inserter stands there: use upgrade/);
  assert.deepEqual((await world()).machines, before.machines);

  const area = { x1: o.x, y1: o.y - 8, x2: o.x + 16, y2: o.y + 10 };
  const dry = await upgrade(p, { item: 'assembling-machine-2', area, name: 'assembling-machine-1', dryRun: true });
  assert.deepEqual(dry.missing, { item: 'assembling-machine-2', need: 3, have: 2 }, JSON.stringify(dry));
  const run = async (item: string, n: number) => {
    const t0 = Date.now();
    const r = await upgrade(p, { item, area });
    t.diagnostic(`${item}: ${r.swapped.length} in ${(Date.now() - t0) / 1000} s ${JSON.stringify(r.not)}`);
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.swapped.length + r.already, n, JSON.stringify(r));
    return r;
  };
  const am = await run('assembling-machine-2', 2);
  assert.equal(am.not.length, 1);
  assert.match(am.not[0]!.reason, /no more assembling-machine-2/);
  const belts = await run('fast-transport-belt', 8);
  assert.deepEqual(belts.not, []);
  await run('fast-underground-belt', 2);
  await run('steel-furnace', 2);
  await run('fast-inserter', 1);

  // the third through the tool, as an agent calls it (guarded hands, its memory told)
  await truth(`P.insert{name = 'assembling-machine-2'} return true`);
  await new Promise((r) => setTimeout(r, 500));
  const third = am.not[0]!;
  const tool = await defaultTools().get('upgrade')!.run(noBoardHands(hands as never), { with: 'assembling-machine-2', at: [`${third.x},${third.y}`], area: '', name: '', count: 0, dry_run: false }) as { ok: boolean; swapped: number };
  assert.deepEqual([tool.ok, tool.swapped], [true, 1], JSON.stringify(tool));
  assert.ok(hands.looks.memory.keys('built').includes(`${third.x},${third.y}`));

  const now = await world();
  const swapped = now.machines.map((m) => m.replace('assembling-machine-2', 'assembling-machine-1').replace('fast-', '').replace('steel-furnace', 'stone-furnace')).sort();
  assert.deepEqual(swapped, before.machines, 'same spots, directions, recipes and contents');
  assert.equal(now.machines.filter((m) => m.startsWith('assembling-machine-2')).length, 3);
  assert.equal(now.machines.filter((m) => m.startsWith('fast-transport-belt')).length, 8);
  assert.equal(before.items, 8);
  assert.equal(now.items, before.items, 'the items are still on the belts');
  assert.deepEqual(now.bag, { 'assembling-machine-1': 3, 'transport-belt': 8, 'underground-belt': 2, 'stone-furnace': 2, inserter: 1 });
});

test('upgrade never downgrades, keeps an underground pair whole and stops on a full bag', async () => {
  const home = await arena(truth, { x: 0, y: 24 });
  const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
  await truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{area = {{${o.x - 20}, ${o.y - 20}}, {${o.x + 30}, ${o.y + 20}}}}) do if e.type ~= 'character' then e.destroy() end end
    local function make(n, x, y, extra) local a = {name = n, position = {${o.x} + x, ${o.y} + y}, force = P.force} for k, v in pairs(extra or {}) do a[k] = v end return assert(s.create_entity(a), n) end
    make('bulk-inserter', 2.5, -2.5) make('assembling-machine-2', 6.5, -4.5) make('fast-transport-belt', 10.5, -2.5) make('inserter', 12.5, -2.5)
    make('underground-belt', 1.5, 3.5, {direction = defines.direction.east, type = 'input'})
    make('underground-belt', 4.5, 3.5, {direction = defines.direction.east, type = 'output'})
    make('assembling-machine-1', 8.5, 4.5) make('assembling-machine-1', 12.5, 4.5)
    for _, n in ipairs{'fast-inserter', 'assembling-machine-1', 'transport-belt', 'burner-inserter', 'fast-underground-belt'} do P.insert{name = n} end
    return true`);
  await new Promise((r) => setTimeout(r, 1200));
  const look = () => truth(`local r = {e = {}, bag = {}, ground = 0}
    for _, e in ipairs(P.surface.find_entities_filtered{area = {{${o.x}, ${o.y - 10}}, {${o.x + 20}, ${o.y + 12}}}}) do
      if e.type == 'item-entity' then r.ground = r.ground + 1
      elseif e.type ~= 'character' then r.e[#r.e + 1] = e.name .. (e.type == 'underground-belt' and e.underground_belt_neighbour and ':paired' or '') end
    end
    for _, i in ipairs(P.get_main_inventory().get_contents()) do r.bag[i.name] = i.count end
    table.sort(r.e) return r`) as Promise<{ e: string[]; bag: Record<string, number>; ground: number }>;
  const before = await look();
  const refused = async (item: string, x: number, y: number, why: RegExp) => {
    const r = await upgrade(p, { item, points: [{ x: o.x + x, y: o.y + y }] });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.match(r.reason ?? '', why);
  };
  await refused('fast-inserter', 2.5, -2.5, /lower tier than the bulk-inserter/);
  await refused('assembling-machine-1', 6.5, -4.5, /lower tier than the assembling-machine-2/);
  await refused('transport-belt', 10.5, -2.5, /lower tier than the fast-transport-belt/);
  await refused('burner-inserter', 12.5, -2.5, /electric and burner-inserter burns fuel/);
  // one fast underground belt: neither end, also when only one end is named
  await refused('fast-underground-belt', 1.5, 3.5, /pair takes 2 and you carry 1 fast-underground-belt: neither end/);
  assert.deepEqual(await look(), before);

  // two machines to swap, two in the bag, every other slot full: the first old one has nowhere to go
  await truth(`P.get_main_inventory().clear() P.insert{name = 'assembling-machine-2', count = 2}
    local inv = P.get_main_inventory() while inv.count_empty_stacks() > 0 do if inv.insert{name = 'iron-chest', count = 50} == 0 then break end end return true`);
  await new Promise((r) => setTimeout(r, 800));
  const machines = [{ x: o.x + 8.5, y: o.y + 4.5 }, { x: o.x + 12.5, y: o.y + 4.5 }];
  const full = await upgrade(p, { item: 'assembling-machine-2', points: machines });
  assert.equal(full.ok, false, JSON.stringify(full));
  assert.match(full.reason ?? '', /no room for the old assembling-machine-1/);
  const after = await look();
  assert.deepEqual([after.e, after.ground, after.bag['assembling-machine-2']], [before.e, 0, 2]);

  // with a second fast underground belt the pair goes over whole, from one named end
  await truth(`P.get_main_inventory().clear() P.insert{name = 'fast-underground-belt', count = 2} return true`);
  await new Promise((r) => setTimeout(r, 800));
  const both = await upgrade(p, { item: 'fast-underground-belt', points: [{ x: o.x + 1.5, y: o.y + 3.5 }] });
  assert.deepEqual([both.ok, both.swapped.length, both.not], [true, 2, []], JSON.stringify(both));
  const end = await look();
  assert.equal(end.e.filter((e) => e === 'fast-underground-belt:paired').length, 2);
  assert.deepEqual([end.bag, end.ground], [{ 'underground-belt': 2 }, 0]);
});
