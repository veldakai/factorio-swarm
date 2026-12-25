// Live: platform_build with layout vulcanus-ship, only through the tool. RCON sets up the platform, brings the loads the tool names
// into the hub and checks what stands. A lab server of its own: it takes every platform away.
import '../../../rig/src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { readLayout, type Item, type Layout } from '../../../rig/src/routines/platform-layout.ts';
import { FOUNDATION } from '../../../rig/src/routines/platform-build.ts';
import { research, TECHS } from '../../../rig/test/live/ship-fixture.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, rcon, truth } = await connect();
await truth('return 1').catch(() => truth('return 1')); // the first command of a game only warns
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any);
const tools = defaultTools({});
const ship = readLayout('vulcanus-ship') as Layout;
const PLATFORM = 'local f, q = P.force for _, x in pairs(f.platforms) do q = x end ';
const calls: { dry: boolean; seconds: number }[] = [];
const build = async (dry_run = false) => {
  const t0 = Date.now(), r = (await callTool(tools.get('platform_build')!, hands, { platform: '', layout: ship.name, entities: [], dry_run }, { limitMs: 600_000 })).result as any;
  const seconds = (Date.now() - t0) / 1000;
  calls.push({ dry: dry_run, seconds });
  console.log(`${seconds.toFixed(1)} s`, JSON.stringify({ dry_run, ok: r.ok, reason: r.reason, problems: r.problems, wrong: r.wrong?.length, line: r.line, next: r.next?.slice(0, 160) }));
  assert.ok(seconds < 60, `the call took ${seconds} s`);
  return r;
};
const bring = async (cargo: Item[]) => assert.deepEqual(await truth(`${PLATFORM} local o = {} for _, c in ipairs(helpers.json_to_table('${JSON.stringify(cargo)}')) do if q.hub.insert{name = c.item, count = c.count} < c.count then o[#o + 1] = c.item end end return #o`), 0);
/** A platform over Nauvis as its starter pack leaves it. */
async function fresh(): Promise<void> {
  await p.neutral(5000);
  await truth(`local f, s = P.force, game.surfaces.nauvis; (function() ${research([...TECHS, 'gun-turret', 'solar-energy'])} end)()
    for _, q in pairs(f.platforms) do q.destroy(0) end f.unlock_space_platforms() s.peaceful_mode = true
    for _, e in ipairs(s.find_entities_filtered{force = 'enemy'}) do e.destroy() end
    local n = f.create_space_platform{name = 'Ship', planet = 'nauvis', starter_pack = 'space-platform-starter-pack'} n.apply_starter_pack() n.hub.get_inventory(1).clear() n.hub.insert{name = '${FOUNDATION}', count = 10} return 1`);
  await new Promise((r) => setTimeout(r, 1500));
}
/** Every row of the file against what the server holds. */
async function check(): Promise<{ hub: Record<string, number> }> {
  const { list, hub, ghosts } = await truth(`${PLATFORM} local list, hub = {}, {} for _, e in ipairs(q.surface.find_entities_filtered{force = f}) do
      local r = e.type == 'assembling-machine' and e.get_recipe() local w = {}
      if e.type == 'inserter' and e.use_filters then for i = 1, 5 do local v = e.get_filter(i) if v then w[#w + 1] = type(v.name) == 'string' and v.name or v.name.name end end end
      list[#list + 1] = {name = e.name, x = e.position.x, y = e.position.y, dir = e.direction, recipe = r and r.name or nil, filters = table.concat(w, ' ')} end
    for _, c in ipairs(q.hub.get_inventory(1).get_contents()) do hub[c.name] = c.count end
    return {list = list, hub = hub, ghosts = #q.surface.find_entities_filtered{name = {'tile-ghost', 'entity-ghost'}}}`);
  assert.equal(ghosts, 0);
  const rows = ship.groups.flatMap((g) => g.rows).filter((r) => r.name !== FOUNDATION);
  assert.equal(list.length, rows.length + 1);
  for (const r of rows) {
    const t = list.find((x: any) => x.name === r.name && x.x === r.x && x.y === r.y);
    assert.ok(t, `${r.name} ${r.x},${r.y} is missing`);
    assert.deepEqual([t.recipe, t.filters], [r.recipe, (r.filters ?? []).join(' ')], `${r.name} ${r.x},${r.y}`);
    if (r.direction) assert.equal(t.dir, { north: 0, east: 4, south: 8, west: 12 }[r.direction], `${r.name} ${r.x},${r.y}`);
  }
  return { hub };
}
/** Does what the answers say, as an agent would, until all of it stands and nothing is left to send. */
async function follow(): Promise<number> {
  let rockets = 0, dry = true;
  for (let i = 0; i < 40; i++) {
    const r = await build(dry), next = String(r.next);
    assert.equal(r.ok, true, r.reason);
    if (next.startsWith('call platform_build')) { dry = false; continue; }
    const load = next.match(/^send up: launch_rocket, target Ship, cargo (\[.*?\])(?: \((\d+) such rockets\))?;/);
    if (load) for (let k = Number(load[2] ?? 1); k > 0; k--) { await bring(JSON.parse(load[1])); rockets++; await new Promise((x) => setTimeout(x, 8000)); }
    else if (r.finished) return rockets;
    else { assert.match(next, /^the hub is building/); await new Promise((x) => setTimeout(x, 20_000)); }
    dry = !next.includes(', then platform_build');
  }
  throw new Error('not finished after 40 calls');
}
after(async () => { await p.neutral(5000).catch(() => {}); await p.releaseAll().catch(() => {}); p.close(); rcon.close(); });

test('the whole ship by following the answers, the loads as they are named', { timeout: 900_000 }, async () => {
  await fresh();
  calls.length = 0;
  const rockets = await follow();
  await check();
  assert.equal(rockets, 13);
  console.log(`${calls.length} calls, ${calls.filter((c) => !c.dry).length} of them build, ${Math.round(calls.reduce((n, c) => n + c.seconds, 0))} s in the tool, ${rockets} rockets`);
});

test('every part in the hub before the first call: the inserters at the hub carry nothing off but magazines', { timeout: 900_000 }, async () => {
  await fresh();
  const { loads } = await build(true);
  for (const l of loads) for (let k = 0; k < l.rockets; k++) await bring(l.cargo);
  await bring([{ item: 'iron-plate', count: 200 }]);
  await follow();
  const { hub } = await check();
  console.log('hub', JSON.stringify(hub));
  assert.equal(hub['iron-plate'], 200);
  for (const [item, n] of Object.entries(ship.spares)) assert.equal(hub[item], n, item);
});

test('a platform with a machine in the way: refused by name, nothing changed', { timeout: 120_000 }, async () => {
  await fresh();
  await truth(`${PLATFORM} local t = {} for x = 5, 8 do for y = -5, 0 do t[#t + 1] = {name = '${FOUNDATION}', position = {x, y}} end end q.surface.set_tiles(t) q.surface.create_entity{name = 'crusher', position = {6, -2.5}, force = f} return 1`);
  await new Promise((r) => setTimeout(r, 1500));
  const state = () => truth(`${PLATFORM} return {n = #q.surface.find_entities_filtered{force = f}, tiles = q.surface.count_tiles_filtered{name = '${FOUNDATION}'}, stock = q.hub.get_item_count('${FOUNDATION}')}`);
  const before = await state();
  for (const dry of [true, false]) {
    const r = await build(dry);
    assert.equal(r.ok, false);
    assert.match(r.reason, /does not fit on Ship, nothing was changed: in the way: crusher 6,-2.5 where transport-belt goes/);
  }
  assert.deepEqual(await state(), before);
  const s = await p.self();
  assert.deepEqual([s.render_mode, s.opened, s.cursor], ['game', 'none', null]);
});

const cargo = readLayout('cargo-ship') as Layout, FEED = { x: 4.5, y: 1.5 };
/** The cargo ship as it stood before it had the inserter for plates, or with that inserter facing dir. */
async function standing(dir?: number): Promise<void> {
  await fresh();
  const rows = cargo.groups.flatMap((g) => g.rows).filter((r) => dir !== undefined || r.x !== FEED.x || r.y !== FEED.y);
  assert.deepEqual(await truth(`${PLATFORM} local bad, D = {}, {north = 0, east = 4, south = 8, west = 12}
    local rows = helpers.json_to_table('${JSON.stringify(rows)}') local t = {}
    for _, r in ipairs(rows) do if r.name == '${FOUNDATION}' then for x = r.x, r.x + (r.w or 1) - 1 do for y = r.y, r.y + (r.h or 1) - 1 do t[#t + 1] = {name = r.name, position = {x, y}} end end end end
    q.surface.set_tiles(t)
    for _, r in ipairs(rows) do if r.name ~= '${FOUNDATION}' then
      local e = q.surface.create_entity{name = r.name, position = {r.x, r.y}, force = f, direction = r.x == ${FEED.x} and r.y == ${FEED.y} and ${dir ?? 0} or D[r.direction or 'north'], recipe = r.recipe}
      if not e then bad[#bad + 1] = r.name .. r.x .. ',' .. r.y elseif r.filters then e.use_filters = true for i, n in ipairs(r.filters) do e.set_filter(i, n) end end end end
    return bad`), {});
  await new Promise((r) => setTimeout(r, 1500));
}
const plates = () => truth(`${PLATFORM} local a = q.surface.find_entities_filtered{name = 'assembling-machine-2', position = {6.5, 2.5}}[1] local i = q.surface.find_entity('inserter', {4.5, 1.5})
  local u = q.surface.find_entities_filtered{type = 'furnace'}[1]
  return {tick = game.tick, hub = q.hub.get_item_count('iron-plate'), mags = q.hub.get_item_count('firearm-magazine'), made = a.products_finished, input = a.get_inventory(2).get_item_count('iron-plate'), dir = i and i.direction, furnace = u.products_finished, out = u.get_output_inventory().get_item_count('iron-plate')}`);
const row = (more: object) => ({ name: 'inserter', ...FEED, ...more });
const rows = async (entities: unknown[], dry_run = false) => { const r = (await callTool(tools.get('platform_build')!, hands, { platform: '', layout: '', entities, dry_run }, { limitMs: 600_000 })).result as any; console.log(JSON.stringify({ ok: r.ok, reason: r.reason, changes: r.changes, inserters: r.inserters, line: r.line, next: r.next, advice: r.advice })); return r; };

test('cargo-ship that stands: the layout adds the inserter for plates, and the plates of the hub become magazines', { timeout: 600_000 }, async () => {
  await standing();
  const ask = async (dry_run: boolean) => { const r = (await callTool(tools.get('platform_build')!, hands, { platform: '', layout: 'cargo-ship', entities: [], dry_run }, { limitMs: 600_000 })).result as any; console.log(JSON.stringify({ ok: r.ok, reason: r.reason, wrong: r.wrong, line: r.line, next: r.next, advice: r.advice })); return r; };
  await ask(true);
  await bring([{ item: 'inserter', count: 1 }, { item: 'iron-plate', count: 1000 }]);
  assert.equal((await ask(false)).ok, true);
  const start = await plates();
  assert.equal(start.dir, 12);
  await new Promise((r) => setTimeout(r, 60_000));
  const end = await plates(), minutes = (end.tick - start.tick) / 3600;
  console.log('plates', JSON.stringify({ start, end, plates_a_minute: (start.hub - end.hub) / minutes, magazines_a_minute: (end.made - start.made) / minutes }));
  assert.ok(end.hub < start.hub && end.made > start.made);
  // Nothing stays, and the furnace feeds it as before.
  await truth(`${PLATFORM} q.hub.remove_item{name = 'iron-plate', count = q.hub.get_item_count('iron-plate') - 20} q.surface.find_entities_filtered{type = 'furnace'}[1].insert{name = 'iron-ore', count = 50} return 1`);
  await new Promise((r) => setTimeout(r, 90_000));
  const last = await plates();
  console.log('the last plates', JSON.stringify(last));
  assert.equal(last.hub, 0);
  assert.ok(last.furnace > end.furnace && last.made > end.made + 5);
});

test('an inserter that carries out of the assembler into the hub is turned by the row with carries, the dry run says so first', { timeout: 300_000 }, async () => {
  await standing(4);
  await bring([{ item: 'iron-plate', count: 200 }]);
  const dry = await rows([row({ carries: 'east' })], true);
  assert.deepEqual(dry.changes, ['inserter 4.5,1.5: faces east, would be turned to west']);
  assert.deepEqual(dry.inserters, ['inserter 4.5,1.5: takes from space-platform-hub, puts into assembling-machine-2 (firearm-magazine)']);
  assert.equal((await plates()).dir, 4);
  const r = await rows([row({ carries: 'east' })]);
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.changes, ['inserter 4.5,1.5: turned, it faced east, now west']);
  await new Promise((x) => setTimeout(x, 20_000));
  const s = await plates();
  assert.equal(s.dir, 12);
  assert.ok(s.hub < 200 && s.input + s.made > 0, JSON.stringify(s));
});
