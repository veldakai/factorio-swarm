// Live: a power plant loses four of its six boilers and rebuild_losses brings steam back to every engine: with the ghosts the game leaves,
// without them from the team's note, and with neither from the boilers that stand in the row. A mirrored chemical plant, an underground pair
// and a filter inserter come back with recipe, ends and filter. Then fix_power on a boiler that stands the wrong way round, a gap in the
// water pipe and a pump that is gone. Water from an offshore pump in the east, coal on a belt. Env as rig/test/live/fixture.ts.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { readLosses } from '../../../rig/src/losses.ts';
import { tick as readTick } from '../../../rig/src/senses.ts';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { lossTracker, QUIET_MS } from '../../src/losses.ts';
import { Ownership } from '../../src/ownership.ts';
import { HIT_MS, rebuildTool } from '../../src/rebuild.ts';
import { defaultTools } from '../../src/tools.ts';

const ctx = await connect();
const { p, truth } = ctx;
const looks = new Looks(p);
const hands = Object.assign(p, { looks });
const ghostsBefore: boolean = await truth('return P.force.create_ghost_on_entity_death');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rebuild-direction-'));
after(async () => {
  await truth(`P.force.create_ghost_on_entity_death = ${ghostsBefore} return true`).catch(() => {});
  await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); fs.rmSync(root, { recursive: true, force: true });
});
const settle = (ms = 1000) => new Promise((r) => setTimeout(r, ms));

const home = await arena(truth, { x: 0, y: 60 });
const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
const X = (x: number) => o.x + x, Y = (y: number) => o.y + y;
const area = `{{${X(-22)}, ${Y(-16)}}, {${X(26)}, ${Y(20)}}}`;
/** Six boilers side by side, facing south, water passing through them from the east; the engines south of them. */
const BOILERS = [-13.5, -10.5, -7.5, -4.5, -1.5, 1.5], BY = 0, EY = 3.5, WATER = BY - 0.5;
const GONE = BOILERS.slice(0, 4);
const EXTRA = [['chemical-plant', -1.5, -7.5], ['underground-belt', -12.5, -8.5], ['underground-belt', -8.5, -8.5], ['fast-inserter', 1.5, -7.5]] as const;

/** ghosts: whether the game leaves ghosts of what is destroyed. */
async function scene(ghosts: boolean): Promise<void> {
  await truth(`local s, f, d = P.surface, P.force, defines.direction
    f.research_all_technologies() f.create_ghost_on_entity_death = ${ghosts}
    P.opened = nil P.clear_cursor() P.get_main_inventory().clear() P.remove_alert{} -- those of an earlier test file
    for _, e in ipairs(s.find_entities_filtered{area = ${area}}) do if e.type ~= 'character' then e.destroy() end end
    local t = {} for x = ${X(-22)}, ${X(25)} do for y = ${Y(-16)}, ${Y(19)} do t[#t+1] = {name = x >= ${X(12)} and y < ${Y(4)} and 'water' or 'grass-1', position = {x, y}} end end s.set_tiles(t)
    P.teleport({${X(-6)}, ${Y(-6)}})
    local function mk(name, x, y, dir, more) local q = {name = name, position = {${o.x} + x, ${o.y} + y}, direction = dir or d.north, force = f} for k, v in pairs(more or {}) do q[k] = v end
      local e = s.create_entity(q) if not e then error('cannot create ' .. name .. ' at ' .. x .. ',' .. y) end return e end
    local pump = mk('offshore-pump', 11.5, ${WATER}, d.east)
    for _, x in ipairs{${BOILERS.join(', ')}} do
      mk('boiler', x, ${BY}, d.south).insert{name = 'coal', count = 5}
      mk('steam-engine', x, ${EY}, d.north)
      mk('burner-inserter', x, ${BY - 1.5}, d.north).insert{name = 'coal', count = 2}
    end
    for x = 3.5, 10.5 do mk('pipe', x, ${WATER}) end
    for x = -14.5, 4.5 do local b = mk('transport-belt', x, ${BY - 2.5}, d.west) for l = 1, 2 do for k = 0, 3 do b.get_transport_line(l).insert_at(k * 0.25 + 0.1, {name = 'coal'}) end end end
    local c = mk('chemical-plant', -1.5, -7.5, d.west, {mirror = true}) c.set_recipe('sulfur') c.mirroring = true
    mk('underground-belt', -12.5, -8.5, d.east, {type = 'input'}) mk('underground-belt', -8.5, -8.5, d.east, {type = 'output'})
    local i = mk('fast-inserter', 1.5, -7.5, d.east) i.use_filters = true i.set_filter(1, 'iron-plate')
    f.chart(s, ${area})
    P.insert{name = 'boiler', count = 4} P.insert{name = 'chemical-plant', count = 1} P.insert{name = 'underground-belt', count = 2} P.insert{name = 'fast-inserter', count = 1}
    return true`);
  await settle(6000);
  const s = await state();
  assert.ok(s.engines.every((e: number) => e > 0), `the plant of the scene does not run: ${JSON.stringify(s)}`);
}
const state = () => truth(`local s, out = P.surface, {boilers = {}, engines = {}, extra = {}}
  local function at(name, x, y) return s.find_entity(name, {${o.x} + x, ${o.y} + y}) end
  for i, x in ipairs{${BOILERS.join(', ')}} do
    local b, e = at('boiler', x, ${BY}), at('steam-engine', x, ${EY})
    out.boilers[i] = b and b.direction or -1
    out.engines[i] = e and e.get_fluid(1) and e.get_fluid(1).amount or 0
  end
  local c, u, v, i = at('chemical-plant', -1.5, -7.5), at('underground-belt', -12.5, -8.5), at('underground-belt', -8.5, -8.5), at('fast-inserter', 1.5, -7.5)
  local f = i and i.use_filters and i.get_filter(1)
  out.extra = {c and c.get_recipe() and c.get_recipe().name or 'none', c and c.direction or -1, c and c.mirroring or false, u and u.belt_to_ground_type .. u.direction or 'none', v and v.belt_to_ground_type .. v.direction or 'none', i and i.direction or -1, f and f.name or 'none'}
  return out`);
const SOUTH = [8, 8, 8, 8, 8, 8];

/** Everything of the case is destroyed with a hit of the enemy force, the engines it fed run dry. */
const destroy = async (extra: boolean) => {
  const list = [...GONE.map((x) => ['boiler', x, BY]), ...(extra ? EXTRA : [])];
  await truth(`local s = P.surface for _, w in ipairs(helpers.json_to_table('${JSON.stringify(list)}')) do s.find_entity(w[1], {${o.x} + w[2], ${o.y} + w[3]}).damage(100000, 'enemy') end
    for _, x in ipairs{${BOILERS.join(', ')}} do s.find_entity('steam-engine', {${o.x} + x, ${o.y + EY}}).clear_fluid_inside() end return true`);
};
let clock = 0, games = 0;
/** The team: its board and what it remembers of the place. knows: it has looked around before the attack. */
async function team(knows: boolean) {
  const dir = path.join(root, String(games++)); fs.mkdirSync(dir);
  const board = new Board(dir, { now: () => Date.now() + clock }), memory = knows ? looks.memory : new Memory();
  const tracker = lossTracker({ board, agent: p.name, memory, read: (l) => readLosses(p.bridge, p.name, l), now: () => Date.now() + clock });
  if (knows) { const a = await looks.around({ refresh: true }); assert.ok(a.ok, JSON.stringify(a)); const c = await looks.at({ name: 'chemical-plant', position: { x: X(-1.5), y: Y(-7.5) } }, { refresh: true }); assert.ok(c.ok, JSON.stringify(c)); }
  await tracker.scan();
  return { board, tracker };
}
async function rebuild(t: { diagnostic(m: string): void }, w: Awaited<ReturnType<typeof team>>, losses: number) {
  await settle(1500);
  clock += 6000;
  await w.tracker.scan();
  const open = await w.board.losses(p.name, (b) => b.list.filter((l) => !l.done));
  t.diagnostic('noted ' + JSON.stringify(open.map((l) => [l.name, l.x - o.x, l.y - o.y, l.direction, l.recipe, l.underground])));
  assert.equal(open.length, losses);
  clock += QUIET_MS;
  await settle(HIT_MS + 1000);
  const t0 = Date.now(), r = await rebuildTool(w.board, p.name).run(hands, { x: X(-2), y: Y(4), radius: 25 }) as Record<string, any>;
  t.diagnostic(`${Math.round((Date.now() - t0) / 1000)} s ${JSON.stringify(r)}`);
  t.diagnostic(JSON.stringify(await state()));
  assert.ok(r.ok, JSON.stringify(r));
  return r;
}
const runs = (s: any) => { assert.deepEqual(s.boilers, SOUTH); assert.ok(s.engines.every((e: number) => e > 0), JSON.stringify(s)); };

test('with ghosts: boilers face as before and every engine has steam; recipe, mirroring, underground ends and filter are back', async (t) => {
  await scene(true);
  const w = await team(true);
  await destroy(true);
  const r = await rebuild(t, w, 8), s = await state();
  runs(s);
  assert.deepEqual(s.extra, ['sulfur', 12, true, 'input4', 'output4', 4, 'iron-plate']);
  assert.deepEqual([r.rebuilt, r.not_running, r.not_as_before, r.guessed, r.not_checked], [8, undefined, undefined, undefined, undefined]);
});

test('without ghosts, from the note of the team: steam in every engine, recipe and ends back; what only a ghost knows is said', async (t) => {
  await scene(false);
  const w = await team(true);
  await destroy(true);
  const r = await rebuild(t, w, 8), s = await state();
  runs(s);
  assert.deepEqual([s.extra[0], s.extra[1], ...s.extra.slice(3, 6)], ['sulfur', 12, 'input4', 'output4', 4]);
  assert.match(r.settings_not_known, /chemical-plant/);
  assert.deepEqual([r.rebuilt, r.not_running, r.guessed, r.not_checked], [8, undefined, undefined, undefined]);
});

test('no ghost and nobody knows the way: taken from the boilers that stand in the row, and said', async (t) => {
  await scene(false);
  const w = await team(false);
  await destroy(false);
  const r = await rebuild(t, w, 4);
  runs(await state());
  assert.equal(r.guessed?.length, 4, JSON.stringify(r));
  assert.match(r.guessed[0], /^boiler at .* faces south like the one at /);
});

/** fix_power as an agent calls it: through the board's guard and the guarded hands. */
async function fix(t: { diagnostic(m: string): void }, name: string, x: number, y: number) {
  const dir = path.join(root, String(games++)); fs.mkdirSync(dir);
  const board = new Board(dir), own = new Ownership(dir, p.name);
  const h = guardHands(hands as never, { board, agent: p.name, own, mode: 'norm', tick: () => readTick(p.bridge) });
  const c = await callTool(guardTools(defaultTools({ interrupted: async () => false }), board, p.name).get('fix_power')!, h, { name, x: X(x), y: Y(y) }, { limitMs: 180_000 });
  t.diagnostic(`${name} ${JSON.stringify(c.result)}`);
  return c.result as Record<string, any>;
}

test('fix_power on a boiler, an engine and a pump: wrongly turned boilers are turned, a gap and a missing pump are named', async (t) => {
  await scene(false);
  // the case of the game: four boilers facing north among boilers facing south
  await truth(`local s = P.surface for _, x in ipairs{${GONE.join(', ')}} do s.find_entity('boiler', {${o.x} + x, ${o.y + BY}}).destroy()
      s.create_entity{name = 'boiler', position = {${o.x} + x, ${o.y + BY}}, direction = defines.direction.north, force = P.force}.insert{name = 'coal', count = 5} end
    for _, x in ipairs{${BOILERS.join(', ')}} do s.find_entity('steam-engine', {${o.x} + x, ${o.y + EY}}).clear_fluid_inside() end return true`);
  await settle(3000);
  assert.deepEqual((await state()).engines.slice(0, 4), [0, 0, 0, 0]);
  // a ghost of a pipe near the one that water waits at: named, not turned
  await truth(`P.surface.create_entity{name = 'entity-ghost', inner_name = 'pipe', position = {${X(GONE[3]!)}, ${Y(BY - 5.5)}}, force = P.force} return true`);
  await settle();
  const unsure = await fix(t, 'boiler', GONE[3]!, BY);
  assert.ok(!unsure.ok && unsure.did.length === 0 && /may stand the wrong way round, but a ghost of a pipe lies at/.test(unsure.cause), JSON.stringify(unsure));
  await truth(`for _, g in ipairs(P.surface.find_entities_filtered{area = ${area}, type = 'entity-ghost'}) do g.destroy() end return true`);
  await settle();
  const r = await fix(t, 'boiler', GONE[1]!, BY);
  assert.ok(r.ok && r.did.length === 4, JSON.stringify(r));
  assert.match(r.cause, /faces north, its steam-engine stands to the south of it/);
  await settle(4000);
  runs(await state());
  // a pipe is gone
  await truth(`P.surface.find_entity('pipe', {${X(6.5)}, ${Y(WATER)}}).destroy()
    for _, x in ipairs{${BOILERS.join(', ')}} do P.surface.find_entity('boiler', {${o.x} + x, ${o.y + BY}}).clear_fluid_inside() P.surface.find_entity('steam-engine', {${o.x} + x, ${o.y + EY}}).clear_fluid_inside() end
    for x = 3.5, 5.5 do P.surface.find_entity('pipe', {${o.x} + x, ${o.y + WATER}}).clear_fluid_inside() end return true`);
  await settle(2000);
  const gap = await fix(t, 'steam-engine', BOILERS[0]!, EY);
  assert.ok(!gap.ok && gap.cause.includes(`a pipe is missing at ${X(6.5)}, ${Y(WATER)}`), JSON.stringify(gap));
  const byPump = await fix(t, 'offshore-pump', 11.5, WATER);
  assert.ok(!byPump.ok && byPump.cause.includes('a pipe is missing at'), JSON.stringify(byPump));
  // no pump at all, then no fuel
  await truth(`P.surface.find_entities_filtered{name = 'offshore-pump', area = ${area}}[1].destroy() return true`);
  await settle(1000);
  const none = await fix(t, 'boiler', BOILERS[5]!, BY);
  assert.ok(!none.ok && /no offshore pump/.test(none.cause), JSON.stringify(none));
  // an empty boiler that an inserter feeds from a belt with nothing on it: said, not fed by hand
  await scene(false);
  await truth(`local s = P.surface for _, e in ipairs(s.find_entities_filtered{area = ${area}, name = 'transport-belt'}) do for l = 1, 2 do e.get_transport_line(l).clear() end end
    for _, e in ipairs(s.find_entities_filtered{area = ${area}, name = 'burner-inserter'}) do e.held_stack.clear() end
    local b = s.find_entity('boiler', {${X(BOILERS[5]!)}, ${Y(BY)}}) b.get_fuel_inventory().clear() b.burner.remaining_burning_fuel = 0 P.insert{name = 'solid-fuel', count = 30} return true`);
  await settle(1500);
  const belt = await fix(t, 'boiler', BOILERS[5]!, BY);
  assert.ok(!belt.ok && /has no fuel; an inserter \(.*\) feeds it from the belt at/.test(belt.cause) && belt.did.length === 0, JSON.stringify(belt));
  // the same with an electric inserter that has no power: by hand
  await truth(`local s = P.surface for _, e in ipairs(s.find_entities_filtered{area = ${area}, name = 'burner-inserter'}) do if math.abs(e.position.x - ${X(BOILERS[5]!)}) < 0.5 then
      local p, d = e.position, e.direction e.destroy() s.create_entity{name = 'inserter', position = p, direction = d, force = P.force} end end return true`);
  await settle(1500);
  const dark = await fix(t, 'boiler', BOILERS[5]!, BY);
  assert.ok(dark.ok && /the inserter that feeds it from the belt at .* has no power/.test(dark.cause) && dark.did.length === 1 && /solid-fuel in the boiler/.test(dark.did[0]), JSON.stringify(dark));
  // no belt: any fuel of the bag
  await scene(false);
  await truth(`local s = P.surface for _, e in ipairs(s.find_entities_filtered{area = ${area}, name = {'transport-belt', 'burner-inserter'}}) do e.destroy() end
    local b = s.find_entity('boiler', {${X(BOILERS[5]!)}, ${Y(BY)}}) b.get_fuel_inventory().clear() b.burner.remaining_burning_fuel = 0 P.insert{name = 'solid-fuel', count = 30} return true`);
  await settle(1500);
  const cold = await fix(t, 'boiler', BOILERS[5]!, BY);
  assert.ok(cold.ok && /has no fuel/.test(cold.cause) && cold.did.length === 1 && /solid-fuel in the boiler/.test(cold.did[0]), JSON.stringify(cold));
});

test('every kind with a direction or a setting comes back from its ghost as it stood', async (t) => {
  await truth(`local s, f, d = P.surface, P.force, defines.direction
    f.create_ghost_on_entity_death = true P.clear_cursor() P.get_main_inventory().clear() P.remove_alert{}
    for _, e in ipairs(s.find_entities_filtered{area = ${area}}) do if e.type ~= 'character' then e.destroy() end end
    P.teleport({${X(-4)}, ${Y(0)}})
    local function mk(name, x, y, dir, more) local q = {name = name, position = {${o.x} + x, ${o.y} + y}, direction = dir or d.north, force = f} for k, v in pairs(more or {}) do q[k] = v end
      local e = s.create_entity(q) if not e then error('cannot create ' .. name) end P.insert{name = name, count = 1} return e end
    mk('oil-refinery', -12.5, -5.5, d.east, {mirror = true}).set_recipe('advanced-oil-processing')
    local a = mk('assembling-machine-2', -7.5, -5.5) a.set_recipe('electric-engine-unit') a.direction = d.east
    mk('assembling-machine-1', -3.5, -5.5).set_recipe('iron-gear-wheel')
    mk('long-handed-inserter', -0.5, -5.5, d.south) mk('inserter', 0.5, -5.5, d.west)
    mk('iron-chest', 2.5, -5.5).get_inventory(1).set_bar(5)
    mk('requester-chest', 4.5, -5.5).get_logistic_point()[1].get_section(1).set_slot(1, {value = {type = 'item', name = 'iron-plate', quality = 'normal'}, min = 77})
    local p = mk('splitter', -12, 4.5, d.south) p.splitter_filter = {name = 'iron-ore'} p.splitter_output_priority = 'left'
    mk('pump', -9.5, 5, d.south) mk('gun-turret', -7, 5, d.south) mk('flamethrower-turret', -3, 5, d.east) mk('pipe-to-ground', 0.5, 4.5, d.west) mk('transport-belt', 2.5, 4.5, d.west) mk('storage-tank', 5.5, 5.5, d.east)
    return true`);
  const all = () => truth(`local out = {} for _, e in ipairs(P.surface.find_entities_filtered{area = ${area}, force = P.force}) do if e.type ~= 'character' then
      local l = {e.type == 'entity-ghost' and 'GHOST ' .. e.ghost_name or e.name, e.position.x - ${o.x}, e.position.y - ${o.y}, e.direction}
      if e.type == 'assembling-machine' then l[#l + 1] = e.get_recipe() and e.get_recipe().name or 'no recipe' l[#l + 1] = e.mirroring and 'mirrored' or nil end
      if e.name == 'iron-chest' then l[#l + 1] = 'bar ' .. e.get_inventory(1).get_bar() end
      if e.name == 'requester-chest' then local q = e.get_logistic_sections().sections[1].filters[1] l[#l + 1] = q and q.value.name .. q.min or 'no request' end
      if e.type == 'splitter' then l[#l + 1] = (e.splitter_filter and e.splitter_filter.name or 'no filter') l[#l + 1] = e.splitter_output_priority end
      out[#out + 1] = table.concat(l, ' ') end end return out`).then((l: string[]) => l.sort());
  await settle(1500);
  const before = await all(), w = await team(false);
  // a storage tank is in no loss list: it stays
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{area = ${area}, force = P.force}) do if e.type ~= 'character' and e.type ~= 'storage-tank' then e.damage(100000, 'enemy') end end return true`);
  const r = await rebuild(t, w, before.length - 1);
  assert.deepEqual(await all(), before);
  assert.deepEqual([r.rebuilt, r.not_as_before, r.not_checked], [before.length - 1, undefined, undefined]);
});
