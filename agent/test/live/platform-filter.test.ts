// Live: the overflow inserter of a platform as an agent sets it: refused without filters, its ghost filtered from the ground, built by the
// hub, and only the chunks go overboard. RCON only sets up and checks.
import '../../../rig/src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { readTree, filterPicker } from '../../../rig/src/layout.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, rcon, truth } = await connect();
// The first RCON command on a fresh server may fail (achievements warning).
await truth('return 1').catch(() => truth('return 1'));
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any);
const tools = defaultTools({});
const build = async (entities: unknown[], dry_run = false, signals?: AbortSignal[]) => {
  const t0 = Date.now(), r = (await callTool(tools.get('platform_build')!, hands, { platform: '', layout: '', entities, dry_run }, { limitMs: 600_000, ...(signals ? { signals } : {}) })).result as any;
  console.log(`${((Date.now() - t0) / 1000).toFixed(1)} s`, JSON.stringify({ ok: r.ok, reason: r.reason, problems: r.problems, filters: r.filters, stands: r.stands, ghosts: r.ghosts, line: r.line, next: r.next }));
  return r;
};
const plain = async () => { const s = await p.self(); assert.deepEqual([s.render_mode, s.opened, s.cursor], ['game', 'none', null]); };
const CHUNKS = ['metallic-asteroid-chunk', 'carbonic-asteroid-chunk', 'oxide-asteroid-chunk'];
const HUB: [string, number, number][] = [['iron-plate', 100, 2], ['space-science-pack', 200, 1], [CHUNKS[0], 1, 12], [CHUNKS[1], 1, 8], [CHUNKS[2], 1, 5]];
const PLATFORM = 'local q for _, x in pairs(P.force.platforms) do q = x end ';

/** One powered platform over Nauvis whose hub holds these stacks. */
async function setup(stacks: [string, number, number][]): Promise<void> {
  await p.neutral(5000);
  await truth(`local f, s = P.force, game.surfaces.nauvis
    f.research_all_technologies() f.unlock_space_platforms()
    for _, q in pairs(f.platforms) do q.destroy(0) end
    s.peaceful_mode = true
    for _, e in ipairs(s.find_entities_filtered{force = 'enemy'}) do e.destroy() end
    P.get_main_inventory().clear()
    P.teleport(s.find_non_colliding_position('character', {0, 10}, 40, 1))
    local q = f.create_space_platform{name = 'Ramon', planet = 'nauvis', starter_pack = 'space-platform-starter-pack'} q.apply_starter_pack()
    local t = {} for x = 5, 9 do for y = -5, -1 do t[#t+1] = {name = 'space-platform-foundation', position = {x, y}} end end q.surface.set_tiles(t)
    q.surface.create_entity{name = 'electric-energy-interface', position = {8, -3}, force = f}
    q.surface.create_entity{name = 'medium-electric-pole', position = {4.5, 4.5}, force = f}
    q.hub.get_inventory(1).clear() return 1`);
  for (const s of stacks) await give(...s);
  await new Promise((r) => setTimeout(r, 1000));
}
const give = (name: string, count: number, stacks = 1) => truth(`${PLATFORM} for i = 1, ${stacks} do q.hub.get_inventory(1).insert{name = '${name}', count = ${count}} end return 1`);
/** What the server holds: the hub, and every inserter and crusher with its filters or recipe. */
const server = async () => truth(`${PLATFORM} local list, hub = {}, {}
  for _, e in ipairs(q.surface.find_entities_filtered{force = P.force}) do
    local g = e.name == 'entity-ghost' local t, n = g and e.ghost_type or e.type, g and e.ghost_name or e.name
    if t == 'inserter' then local f = {} for i = 1, 5 do local v = e.get_filter(i) if v then f[#f+1] = type(v.name) == 'string' and v.name or v.name.name end end
      list[#list+1] = {name = n, ghost = g, x = e.position.x, y = e.position.y, dir = e.direction, on = e.use_filters, mode = e.inserter_filter_mode, filters = table.concat(f, ' ')}
    elseif n == 'crusher' then local r = e.get_recipe() list[#list+1] = {name = n, ghost = g, recipe = r and r.name} end
  end
  for _, c in ipairs(q.hub.get_inventory(1).get_contents()) do hub[c.name] = c.count end
  return {n = #list, list = list, hub = hub, chunks = q.hub.get_inventory(1).get_item_count('${CHUNKS[0]}') + q.hub.get_inventory(1).get_item_count('${CHUNKS[1]}') + q.hub.get_inventory(1).get_item_count('${CHUNKS[2]}')}`);
const edge = { name: 'inserter', x: 3.5, y: 4.5, direction: 'north' };
after(async () => { await p.neutral(5000).catch(() => {}); await p.releaseAll().catch(() => {}); p.close(); rcon.close(); });

test('the overflow inserter: refused without filters, filtered as a ghost, built, and only chunks go; then its filters are changed', { timeout: 300_000 }, async () => {
  await setup(HUB);
  const no = await build([{ ...edge, filters: null, recipe: null, w: null, h: null }]);
  assert.equal(no.ok, false);
  assert.match(no.reason, /without filters it would throw the whole hub into space/);
  assert.match(no.next, /launch no inserter yet/);
  assert.equal((await server()).n, 0);
  await plain();
  const dry = await build([{ ...edge, filters: CHUNKS }], true);
  assert.equal(dry.ok, true, dry.reason);
  assert.match(dry.next, /launch no inserter yet: first call platform_build again.*its filters. Launch inserters after that/);
  const yes = await build([{ ...edge, filters: CHUNKS }]);
  assert.equal(yes.ok, true, yes.reason);
  let s = await server();
  assert.deepEqual([s.n, s.list[0].ghost, s.list[0].on, s.list[0].mode, s.list[0].filters, s.list[0].dir], [1, true, true, 'whitelist', CHUNKS.join(' '), 0]);
  assert.match(yes.ghosts[0], /takes only metallic-asteroid-chunk, carbonic-asteroid-chunk, oxide-asteroid-chunk/);
  assert.match(yes.next, /still to be launched: 1 inserter/);
  await plain();
  await give('inserter', 1);
  const gone = await p.until(server, (x) => x.chunks === 0, 90_000, 1000);
  s = gone.value;
  console.log('server', JSON.stringify(s));
  assert.ok(gone.held);
  await new Promise((r) => setTimeout(r, 5000));
  s = await server();
  assert.deepEqual(s.hub, { 'iron-plate': 200, 'space-science-pack': 200 });
  assert.deepEqual([s.list[0].ghost, s.list[0].filters], [false, CHUNKS.join(' ')]);
  // The same row again without filters is harmless now; a dry run names them.
  const look = await build([edge], true);
  assert.equal(look.ok, true, look.reason);
  assert.match(look.stands.join(), /inserter 3.5,4.5 \(takes only metallic/);
  // Another filter on the one that stands.
  const change = await build([{ ...edge, filters: [CHUNKS[1], 'stone'] }]);
  assert.equal(change.ok, true, change.reason);
  s = await server();
  assert.deepEqual(s.list[0].filters.split(' ').sort(), [CHUNKS[1], 'stone']);
  assert.deepEqual(s.hub, { 'iron-plate': 200, 'space-science-pack': 200 });
  await plain();
});

test('a hub that holds an inserter: the row is refused, nothing is placed', { timeout: 120_000 }, async () => {
  await setup([...HUB, ['inserter', 2, 1]]);
  const r = await build([{ ...edge, filters: CHUNKS }]);
  assert.equal(r.ok, false);
  assert.match(r.reason, /the hub holds 2 inserter and would build it before its filters are set/);
  const s = await server();
  assert.deepEqual([s.n, s.chunks, s.hub['iron-plate']], [0, 25, 200]);
});

test('a stop while the filters are chosen: the ghost is taken back', { timeout: 120_000 }, async () => {
  await setup(HUB);
  const stop = new AbortController();
  const watch = setInterval(() => { void readTree(p.bridge, p.window.pxPerPt).then((t) => { if (t && filterPicker(t)?.cells.length) stop.abort(); }); }, 50);
  try {
    const r = await build([{ ...edge, filters: CHUNKS }], false, [stop.signal]);
    assert.equal(r.ok, false);
    assert.match(String(r.problems), /the ghost was removed/);
  } finally { clearInterval(watch); }
  assert.equal((await server()).n, 0);
  await plain();
});

test('a rocket with inserters arrives while the ghost is placed: the hub keeps its plates', { timeout: 120_000 }, async () => {
  await setup(HUB);
  const watch = setInterval(() => { void server().then((s) => { if (s.n && s.list[0].ghost) { clearInterval(watch); void give('inserter', 1); } }).catch(() => {}); }, 100);
  try { await build([{ ...edge, filters: CHUNKS }]); } finally { clearInterval(watch); }
  await new Promise((r) => setTimeout(r, 3000));
  const s = await server();
  console.log('server', JSON.stringify(s));
  assert.ok(s.hub['iron-plate'] >= 190 && s.hub['space-science-pack'] >= 190, JSON.stringify(s.hub));
  assert.ok(s.list[0].filters === CHUNKS.join(' ') || s.list[0].dir === 8);
});

test('built before its filters are set and the call is stopped: the inserter is turned round and takes nothing from the hub', { timeout: 120_000 }, async () => {
  await setup(HUB);
  const stop = new AbortController();
  let given = false;
  const watch = setInterval(() => { void server().then((s) => {
    if (s.n && s.list[0].ghost && !given) { given = true; void give('inserter', 1); }
    if (s.n && !s.list[0].ghost) { clearInterval(watch); stop.abort(); }
  }).catch(() => {}); }, 100);
  try {
    const r = await build([{ ...edge, filters: CHUNKS }], false, [stop.signal]);
    assert.match(String(r.problems), /turned round and takes nothing from the hub/);
  } finally { clearInterval(watch); }
  const s = await server();
  console.log('server', JSON.stringify(s));
  assert.deepEqual([s.list[0].ghost, s.list[0].dir], [false, 8]);
  await new Promise((r) => setTimeout(r, 3000));
  assert.deepEqual((await server()).hub, s.hub);
  await plain();
});

test('as before: a crusher with its recipe beside an inserter with filters', { timeout: 200_000 }, async () => {
  await setup([['iron-plate', 100, 1], ['crusher', 1, 1], ['inserter', 1, 1]]);
  const r = await build([{ name: 'space-platform-foundation', x: -7, y: -4, w: 2, h: 3 }, { name: 'crusher', x: -6, y: -2.5, direction: null, recipe: 'metallic-asteroid-crushing' }, { name: 'inserter', x: -4.5, y: -3.5, direction: 'east', filters: [CHUNKS[0]] }]);
  assert.ok(r.problems === undefined, r.reason);
  const s = await server();
  assert.equal(s.list.find((e: any) => e.name === 'crusher').recipe, 'metallic-asteroid-crushing');
  assert.equal(s.list.find((e: any) => e.name === 'inserter').filters, CHUNKS[0]);
  await plain();
});
