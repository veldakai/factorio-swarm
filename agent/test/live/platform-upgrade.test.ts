// Live: a platform's assembling machine is upgraded, gets modules, and a ghost and a machine are taken away, all as an agent does it from the
// ground. RCON only sets up and checks.
import '../../../rig/src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, rcon, truth } = await connect();
// The first RCON command on a fresh server may fail (achievements warning).
await truth('return 1').catch(() => truth('return 1'));
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any);
const tools = defaultTools({});
const build = async (entities: unknown[], dry_run = false) => {
  const t0 = Date.now(), r = (await callTool(tools.get('platform_build')!, hands, { platform: '', layout: '', entities, dry_run }, { limitMs: 600_000 })).result as any;
  console.log(`${((Date.now() - t0) / 1000).toFixed(1)} s`, JSON.stringify({ ok: r.ok, reason: r.reason, problems: r.problems, changes: r.changes, stands: r.stands, ghosts: r.ghosts, send: r.send, line: r.line, next: r.next }));
  return r;
};
const plain = async () => { const s = await p.self(); assert.deepEqual([s.render_mode, s.opened, s.cursor], ['game', 'none', null]); };
const PLATFORM = 'local q for _, x in pairs(P.force.platforms) do q = x end ';
const give = (name: string, count: number) => truth(`${PLATFORM} q.hub.get_inventory(1).insert{name = '${name}', count = ${count}} return 1`);

/** One powered platform over Nauvis: an assembling machine that makes space science, its two inserters, a collector that is a ghost. */
async function setup(): Promise<void> {
  await p.neutral(5000);
  await truth(`local f, s = P.force, game.surfaces.nauvis
    f.research_all_technologies() f.unlock_space_platforms()
    for _, q in pairs(f.platforms) do q.destroy(0) end
    s.peaceful_mode = true
    for _, e in ipairs(s.find_entities_filtered{force = 'enemy'}) do e.destroy() end
    P.get_main_inventory().clear()
    P.teleport(s.find_non_colliding_position('character', {0, 10}, 40, 1))
    local q = f.create_space_platform{name = 'Ramon', planet = 'nauvis', starter_pack = 'space-platform-starter-pack'} q.apply_starter_pack()
    local t = {} for x = 5, 9 do for y = -5, -1 do t[#t+1] = {name = 'space-platform-foundation', position = {x, y}} end end
    for x = -4, 2 do for y = 5, 7 do t[#t+1] = {name = 'space-platform-foundation', position = {x, y}} end end
    for x = -4, -2 do for y = -7, -6 do t[#t+1] = {name = 'space-platform-foundation', position = {x, y}} end end q.surface.set_tiles(t)
    q.surface.create_entity{name = 'electric-energy-interface', position = {8, -3}, force = f}
    q.surface.create_entity{name = 'medium-electric-pole', position = {4.5, 4.5}, force = f}
    q.surface.create_entity{name = 'assembling-machine-2', position = {1.5, 6.5}, force = f, recipe = 'space-science-pack'}
    q.surface.create_entity{name = 'inserter', position = {0.5, 4.5}, force = f, direction = 0}
    q.surface.create_entity{name = 'inserter', position = {1.5, 4.5}, force = f, direction = 8}
    q.surface.create_entity{name = 'entity-ghost', inner_name = 'asteroid-collector', position = {-2.5, -6.5}, force = f, direction = 0}
    q.hub.get_inventory(1).clear() return 1`);
  for (const [n, c] of [['iron-plate', 200], ['carbon', 100], ['ice', 100]] as const) await give(n, c);
  await new Promise((r) => setTimeout(r, 1000));
}
/** What the server holds: the machine at its place, everything else by name and place, the hub. */
const server = async () => truth(`${PLATFORM} local list, hub, m = {}, {}, nil
  for _, e in ipairs(q.surface.find_entities_filtered{force = P.force}) do
    if e.type ~= 'item-request-proxy' then list[#list+1] = (e.name == 'entity-ghost' and 'ghost ' .. e.ghost_name or e.name) .. ' ' .. e.position.x .. ',' .. e.position.y .. ' ' .. e.direction end
    if e.type == 'assembling-machine' then
      local proxy, up = e.item_request_proxy, e.to_be_upgraded() and e.get_upgrade_target()
      m = {name = e.name, recipe = e.get_recipe() and e.get_recipe().name, up = up and up.name or nil, speed = e.crafting_speed, modules = e.get_module_inventory().get_item_count('speed-module'), wanted = proxy and proxy.item_requests[1] and proxy.item_requests[1].count or 0}
    end
  end
  for _, c in ipairs(q.hub.get_inventory(1).get_contents()) do hub[c.name] = c.count end
  return {list = list, hub = hub, m = m}`);
const speed = Array(4).fill('speed-module');
const ROW = { name: 'assembling-machine-3', x: 1.5, y: 6.5, recipe: 'space-science-pack', modules: speed };
const GHOST = { name: 'asteroid-collector', x: -2.5, y: -6.5, remove: true };
after(async () => { await p.neutral(5000).catch(() => {}); await p.releaseAll().catch(() => {}); p.close(); rcon.close(); });

test('nothing in the hub: the upgrade and two modules are ordered, the ghost goes, the rest is to be launched; then it is built and gets four', { timeout: 300_000 }, async () => {
  await setup();
  const dry = await build([ROW, GHOST], true);
  assert.equal(dry.ok, true, dry.reason);
  assert.match(dry.changes.join('\n'), /asteroid-collector -2.5,-6.5: would be removed \(a ghost\)\n.*upgrade of assembling-machine-2 would be ordered, recipe space-science-pack stays\n.*would be ordered: 4 speed-module/);
  assert.equal((await server()).m.up, undefined);
  const r = await build([ROW, GHOST]);
  assert.equal(r.ok, true, r.reason);
  let s = await server();
  assert.deepEqual([s.m.name, s.m.up, s.m.recipe, s.m.modules, s.m.wanted], ['assembling-machine-2', 'assembling-machine-3', 'space-science-pack', 0, 2]);
  assert.ok(!s.list.some((x: string) => x.startsWith('ghost')), String(s.list));
  assert.deepEqual(r.send.map((x: any) => [x.item, x.count]), [['assembling-machine-3', 1], ['speed-module', 4]]);
  assert.match(r.next, /still to be launched: 1 assembling-machine-3 \(1 rocket\), 4 speed-module \(1 rocket\).*platform_build again/);
  await plain();
  await give('assembling-machine-3', 1);
  await give('speed-module', 4);
  const built = await p.until(server, (x) => x.m.name === 'assembling-machine-3', 10_000, 300);
  assert.ok(built.held);
  const again = await build([ROW, GHOST]);
  assert.equal(again.ok, true, again.reason);
  const full = await p.until(server, (x) => x.m.modules === 4, 10_000, 300);
  s = full.value;
  console.log('server', JSON.stringify(s));
  assert.ok(full.held);
  assert.deepEqual([s.m.recipe, s.m.speed], ['space-science-pack', 2.25]);
  // Once more: nothing to do. The old plan with the lesser machine leaves the better one.
  assert.equal((await build([ROW, GHOST])).next, 'nothing is open');
  const old = await build([{ name: 'assembling-machine-2', x: 1.5, y: 6.5, recipe: 'space-science-pack' }]);
  assert.equal(old.ok, true, old.reason);
  assert.match(old.changes.join(), /assembling-machine-3 1.5,6.5: kept, it is better than assembling-machine-2/);
  assert.deepEqual((await server()).m, s.m);
  await plain();
});

test('all in the hub: one call upgrades and orders four modules; an inserter keeps its direction when upgraded', { timeout: 200_000 }, async () => {
  await setup();
  for (const [n, c] of [['assembling-machine-3', 1], ['speed-module', 4], ['fast-inserter', 1]] as const) await give(n, c);
  const r = await build([ROW, { name: 'fast-inserter', x: 1.5, y: 4.5, direction: 'south' }]);
  assert.equal(r.ok, true, r.reason);
  assert.match(r.changes.join(), /assembling-machine-3 1.5,6.5: upgraded from assembling-machine-2, recipe space-science-pack stays/);
  const s = (await p.until(server, (x) => x.m.modules === 4 && x.list.includes('fast-inserter 1.5,4.5 8'), 10_000, 300)).value;
  console.log('server', JSON.stringify(s));
  assert.deepEqual([s.m.name, s.m.modules], ['assembling-machine-3', 4]);
  assert.ok(s.list.includes('fast-inserter 1.5,4.5 8'), String(s.list));
  await plain();
});

test('removal: the wrong name takes nothing away; a machine with modules on order goes, and another is put in its place', { timeout: 200_000 }, async () => {
  await setup();
  const wrong = await build([{ ...GHOST, name: 'crusher' }]);
  assert.equal(wrong.ok, false);
  assert.match(wrong.reason, /crusher at -2.5, -6.5: not removed, asteroid-collector is there/);
  assert.equal((await server()).list.filter((x: string) => x.startsWith('ghost')).length, 1);
  assert.equal((await build([{ name: 'assembling-machine-2', x: 1.5, y: 6.5, modules: ['speed-module'] }])).ok, true);
  const r = await build([{ name: 'assembling-machine-2', x: 1.5, y: 6.5, remove: true }, { name: 'electric-furnace', x: 1.5, y: 6.5 }]);
  assert.equal(r.ok, true, r.reason);
  assert.match(r.changes[0], /assembling-machine-2 1.5,6.5: removed$/);
  const s = await server();
  console.log('server', JSON.stringify(s));
  assert.ok(s.list.includes('ghost electric-furnace 1.5,6.5 0') && s.m === undefined, String(s.list));
  await plain();
});
