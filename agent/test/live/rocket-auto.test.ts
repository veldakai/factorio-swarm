// Live: rockets that load and start by themselves. ship_request and silo_auto as an agent calls them, then nobody acts: robots load the
// silo on Vulcanus, two rockets start, coal arrives in the hub; over Nauvis a landing pad takes it down and the hub is not filled up
// there, although a silo with the same box and the same goods stands ready. RCON only sets up, speeds up and checks.
import '../../../rig/src/live-guard.ts';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { defaultTools } from '../../src/tools.ts';
import { tick } from '../../../rig/src/senses.ts';

const { p, rcon, truth } = await connect();
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any), tools = defaultTools({}), SILO = { x: 0.5, y: 0.5 };
const call = async (name: string, input: Record<string, unknown>, signals?: AbortSignal[]) => {
  const t0 = Date.now(), r = (await callTool(tools.get(name)!, hands, input, { limitMs: 200_000, ...(signals ? { signals } : {}) })).result as any;
  console.log(`${((Date.now() - t0) / 1000).toFixed(1)} s`, name, JSON.stringify(r));
  return r;
};
const request = (item: string, count: unknown, o: Record<string, unknown> = {}, signals?: AbortSignal[]) => call('ship_request', { platform: 'Ramon', item, count, from: 'vulcanus', smallest_load: 0, ...o }, signals);
const box = (on: string) => call('silo_auto', { ...SILO, on });
const plain = async () => { const s = await p.self(); assert.deepEqual([s.render_mode, s.opened, s.cursor], ['game', 'none', null]); };

const IN = `local f = P.force local q for _, x in pairs(f.platforms) do if x.name == 'Ramon' then q = x end end
  local v, n = game.surfaces.vulcanus, game.surfaces.nauvis
  local silo, port = v.find_entities_filtered{name = 'rocket-silo'}[1], v.find_entities_filtered{name = 'roboport'}[1]
  local chests, pad = v.find_entities_filtered{name = 'passive-provider-chest'}, n.find_entities_filtered{name = 'cargo-landing-pad'}[1]
  local hub = q and q.hub.get_inventory(1) `;
/** What the server holds: the hub's requests, goods in the hub and the pad, rockets started, pods under way. */
const server = () => truth(IN + `local req, pods = {}, 0
  for _, s in ipairs(q.hub.get_logistic_sections().sections) do if s.is_manual then for i = 1, s.filters_count do local x = s.get_slot(i) if x.value then
    req[#req + 1] = {x.value.name, x.min, x.import_from and (type(x.import_from) == 'string' and x.import_from or x.import_from.name) or '', x.minimum_delivery_count or 0} end end end end
  for _, z in pairs(game.surfaces) do pods = pods + z.count_entities_filtered{type = 'cargo-pod'} end
  return {req = req, box = silo.use_transitional_requests, coal = hub.get_item_count('coal'), iron = hub.get_item_count('iron-plate'), pad = pad.get_inventory(1).get_item_count('coal'), launched = f.rockets_launched, tick = game.tick}`);
/** A planet's base: a silo fed with parts, a roboport with ten robots, one chest of coal and one of iron. */
const BASE = `local function base(s, ground, auto)
  s.request_to_generate_chunks({0, 0}, 3) s.force_generate_chunk_requests() s.peaceful_mode = true
  for _, e in ipairs(s.find_entities_filtered{force = 'enemy'}) do e.destroy() end
  for _, e in ipairs(s.find_entities_filtered{area = {{-34, -34}, {34, 34}}}) do if e.valid and e.type ~= 'character' then e.destroy() end end
  local tiles = {} for x = -34, 34 do for y = -34, 34 do tiles[#tiles + 1] = {name = ground, position = {x, y}} end end s.set_tiles(tiles)
  local function put(n, x, y) return assert(s.create_entity{name = n, position = {x, y}, force = P.force}, n) end
  put('electric-energy-interface', 14, 0) put('substation', 9, 6) put('substation', -8, 6) put('substation', 5, -8)
  put('rocket-silo', 0.5, 0.5).use_transitional_requests = auto
  for i, n in ipairs{'processing-unit', 'low-density-structure', 'rocket-fuel'} do
    local x = -4.5 + 2 * i
    put('infinity-chest', x, -5.5).infinity_container_filters = {{index = 1, name = n, count = prototypes.item[n].stack_size * 3, mode = 'at-least'}}
    put('fast-inserter', x, -4.5)
  end
  put('roboport', -10, 0).insert{name = 'logistic-robot', count = 10}
  put('passive-provider-chest', -12.5, 5.5).insert{name = 'coal', count = 2400} put('passive-provider-chest', -10.5, 5.5).insert{name = 'iron-plate', count = 4800}
  P.force.chart(s, {{-60, -60}, {60, 60}})
end `;
/** After a fast stretch the client lags behind and shows a map key seconds late: at normal speed again only once it has caught up. */
const speed = async (n: number) => {
  await truth(`game.speed = ${n} return 1`);
  if (n === 1) assert.ok((await p.until(async () => Number(await truth('return game.tick')) - await tick(p.bridge), (behind) => behind < 30, 90_000, 500)).held, 'the client caught up');
};

before(async () => {
  await p.neutral(5000);
  await truth(BASE + `local f = P.force
    local function go(t) for _, q in pairs(t.prerequisites) do if not q.researched then go(q) end end t.researched = true end
    for _, n in ipairs{'rocket-silo', 'space-science-pack', 'planet-discovery-vulcanus', 'logistic-robotics', 'logistic-system', 'space-platform-thruster'} do go(f.technologies[n]) end
    f.worker_robots_storage_bonus = 0 f.worker_robots_speed_modifier = 0
    for _, q in pairs(f.platforms) do q.destroy(0) end
    local v, n = game.planets.vulcanus.create_surface(), game.surfaces.nauvis
    P.teleport({0, 14}, v)
    base(v, 'volcanic-soil-dark', false) base(n, 'grass-1', true)
    n.create_entity{name = 'cargo-landing-pad', position = {24, 24}, force = f}
    P.insert{name = 'firearm-magazine', count = 200} P.get_main_inventory().clear()
    f.create_space_platform{name = 'Ramon', planet = 'vulcanus', starter_pack = 'space-platform-starter-pack'}.apply_starter_pack()
    return 1`);
  const seen = await p.until(() => p.nearby(30, { names: ['rocket-silo'] }), (l) => l.length === 1, 20_000);
  assert.ok(seen.held, 'the fixture reached the client');
  await new Promise((d) => setTimeout(d, 4000)); // the new ground makes both sides slow for a moment
});
after(async () => { await speed(1).catch(() => {}); await p.neutral(5000).catch(() => {}); await p.releaseAll().catch(() => {}); p.close(); rcon.close(); });

test('a request names what is missing for deliveries, one after the other', { timeout: 200_000 }, async () => {
  const r = await request('coal', 1000);
  assert.equal(r.ok, true, r.reason);
  assert.match(r.next, /box for automatic requests of the silo at 0\.5, 0\.5 is off: call silo_auto/);
  assert.match(r.note, /smallest load 167 chosen/);
  assert.deepEqual((await server()).req, [['coal', 1000, 'vulcanus', 167]]);
  await plain();
  // Said of what stands in the way: the look changes nothing.
  await truth(IN + `silo.use_transitional_requests = true port.get_inventory(defines.inventory.roboport_robot).clear() return 1`);
  assert.match((await request('', 0)).next, /no logistic-robot: insert_into it/);
  await truth(IN + `port.destroy() return 1`);
  assert.match((await request('', 0)).next, /^no roboport covers the silo at 0\.5, 0\.5/);
  await truth(IN + `port = v.create_entity{name = 'roboport', position = {-10, 0}, force = f} port.insert{name = 'logistic-robot', count = 10} chests[1].get_inventory(1).clear() chests[2].get_inventory(1).clear() return 1`);
  assert.match((await request('', 0)).next, /^no chest in the area of its roboport holds coal/);
  await truth(IN + `chests[1].insert{name = 'coal', count = 100} return 1`);
  assert.match((await request('', 0)).next, /hold only 100 coal and a rocket starts with 167 or more/);
  await truth(IN + `chests[1].insert{name = 'coal', count = 2300} chests[2].insert{name = 'iron-plate', count = 4800} while hub.count_empty_stacks() > 9 do hub.insert{name = 'electronic-circuit', count = 200} end return 1`);
  assert.match((await request('', 0)).next, /^the hub has 9 free slots and a rocket of coal needs 10/);
  await truth(IN + `hub.clear() silo.use_transitional_requests = false return 1`);
  await plain();
});

test('the box is ticked, then nobody acts: two rockets start by themselves and 1000 coal arrive in the hub', { timeout: 400_000 }, async () => {
  const start = await server();
  assert.match((await box('look')).line, /its box for automatic requests is off/);
  const r = await box('true');
  assert.deepEqual([r.ok, r.automatic], [true, true], r.reason);
  assert.equal((await server()).box, true);
  await plain();
  await speed(8);
  const end = await p.until(server, (s) => s.coal >= 1000, 300_000, 1000);
  await speed(1);
  console.log('two loads', (end.value.tick - start.tick) / 60, 'game seconds', JSON.stringify(end.value));
  assert.deepEqual([end.held, end.value.coal, end.value.launched - start.launched], [true, 1000, 2]);
  const look = await request('', 0);
  assert.deepEqual([look.requests[0].in_hub, look.next], [1000, undefined]);
  await plain();
});

test('launch_rocket says that the box is on and that nothing goes in by hand; unticked it launches by hand', { timeout: 300_000 }, async () => {
  await p.until(async () => (await truth(IN + 'return silo.rocket_silo_status == defines.rocket_silo_status.rocket_ready')), (x) => x === true, 1000);
  await truth(`P.insert{name = 'iron-plate', count = 50} return 1`);
  const input = { ...SILO, target: 'Ramon', cargo: [{ item: 'iron-plate', count: 50 }], count: 0, dry_run: false, wait_seconds: 0 };
  const shut = await call('launch_rocket', input);
  assert.equal(shut.ok, false);
  assert.match(shut.reason, /box for automatic requests is on the silo takes no cargo by hand/);
  assert.match(shut.automatic, /takes automatic requests/);
  assert.equal((await box('false')).automatic, false);
  let r: any;
  for (let i = 0; i < 3 && !r?.launched; i++) r = await call('launch_rocket', { ...input, wait_seconds: 200 });
  assert.equal(r.launched, true, r.reason);
  assert.equal(r.automatic, undefined);
  const up = await p.until(server, (s) => s.iron >= 50, 60_000, 500); // the pod is up before the next test empties the hub
  assert.equal(up.held, true, 'the plates arrived');
  assert.equal((await box('true')).automatic, true);
});

test('over Nauvis the pad takes the coal down and the hub is not filled up there; back over Vulcanus it is, both requests in one rocket', { timeout: 500_000 }, async () => {
  await truth(IN + `hub.clear() hub.insert{name = 'coal', count = 1000} q.space_location = 'nauvis' P.teleport({24, 32}, n) return 1`);
  await p.until(() => p.nearby(30, { names: ['cargo-landing-pad'] }), (l) => l.length === 1, 20_000);
  const iron = await request('iron-plate', 100);
  assert.match(iron.note, /rockets start only while Ramon stands over vulcanus/);
  const down = await call('pad_request', { x: 24, y: 24, item: 'coal', count: 600 });
  assert.equal(down.ok, true, down.reason);
  await truth(IN + `port.insert{name = 'logistic-robot', count = 20} return 1`);
  await speed(6);
  const landed = await p.until(server, (s) => s.pad >= 600, 60_000, 500), before = landed.value.launched;
  await new Promise((d) => setTimeout(d, 45_000)); // 270 game seconds: the silo below has a rocket ready by then
  const s = await server();
  assert.deepEqual([landed.held, s.pad, s.coal, s.iron, s.launched - before], [true, 600, 400, 0, 0]);
  assert.equal(await truth(IN + "return n.find_entities_filtered{name = 'rocket-silo'}[1].rocket_silo_status == defines.rocket_silo_status.rocket_ready"), true);
  await truth(IN + `q.space_location = 'vulcanus' return 1`);
  const back = await p.until(server, (x) => x.coal >= 1000 && x.iron >= 100, 300_000, 1000);
  await speed(1);
  // Each rocket brings a whole ton, and the two requests share it: coal weighs 2 kg, a plate 1 kg.
  const up = back.value, kg = (up.coal - 400) * 2 + up.iron;
  assert.deepEqual([back.held, kg % 1000], [true, 0], JSON.stringify(up));
});

test('a change, another planet, one item among several, a smaller load, taking away, what is refused, a stop', { timeout: 200_000 }, async () => {
  const has = async () => (await server()).req;
  assert.equal((await request('iron-plate', 0)).ok, true);
  assert.match((await request('coal', '1000')).line, /^already set/);
  assert.equal((await request('coal', 1500, { smallest_load: 200 })).ok, true);
  assert.deepEqual(await has(), [['coal', 1500, 'vulcanus', 200]]);
  assert.equal((await request('inserter', 50, { from: 'gleba' })).ok, true);
  const moved = await request('inserter', 50);
  assert.match(moved.note, /it came from gleba before/);
  assert.deepEqual(await has(), [['coal', 1500, 'vulcanus', 200], ['inserter', 50, 'vulcanus', 17]]);
  assert.match((await request('inserter', 0, { from: '' })).line, /^request taken away/);
  assert.match((await request('inserter', 0)).line, /^there was no such request/);
  assert.match((await request('coal', 5, { from: 'mars' })).reason, /mars is no planet: nauvis, vulcanus/);
  assert.match((await request('coal', 5, { from: '' })).reason, /name the planet/);
  assert.match((await request('coal', 900, { smallest_load: 501 })).reason, /more than the 500 coal/);
  assert.match((await request('moon-cheese', 5)).reason, /no such item/);
  assert.match((await request('promethium-science-pack', 5)).reason, /not unlocked/);
  assert.match((await call('silo_auto', { x: 200, y: 200, on: 'true' })).reason, /no rocket silo stands at/);
  await plain();
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 1500);
  const cut = await request('iron-plate', 70, {}, [stop.signal]);
  assert.deepEqual([cut.ok, cut.left_open], [false, undefined]);
  await plain();
  assert.deepEqual((await has())[0], ['coal', 1500, 'vulcanus', 200]);
});

test('a tail under a full ton: nothing comes and every look says why; asked for by the tool it comes, and so do four requests from chests that hold just that', { timeout: 560_000 }, async () => {
  const GOODS: [string, number][] = [['processing-unit', 100], ['low-density-structure', 200], ['coal', 500], ['plastic-bar', 2000]];
  const stock = `for _, c in ipairs(chests) do c.get_inventory(1).clear() end local function add(n, k) for _, c in ipairs(chests) do k = k - (k > 0 and c.insert{name = n, count = k} or 0) end end `;
  const hold = () => truth(IN + `local r = {} for _, n in ipairs{'processing-unit', 'low-density-structure', 'coal', 'plastic-bar'} do r[n] = hub.get_item_count(n) end return {hub = r, launched = f.rockets_launched, ready = silo.rocket_silo_status == defines.rocket_silo_status.rocket_ready, target = silo.transitional_request_target ~= nil}`);
  // As an older call left it: no smallest load, and three rockets have come already.
  await truth(IN + stock + `for _, s in ipairs(q.hub.get_logistic_sections().sections) do if s.is_manual then for i = 1, s.filters_count do s.clear_slot(i) end
      s.set_slot(1, {value = {type = 'item', name = 'plastic-bar', quality = 'normal', comparator = '='}, min = 2000, import_from = 'vulcanus'}) end end
    hub.clear() hub.insert{name = 'plastic-bar', count = 1333} add('plastic-bar', 835) q.space_location = 'vulcanus' silo.use_transitional_requests = true
    port.insert{name = 'logistic-robot', count = 50} f.worker_robots_storage_bonus = 3 P.teleport({0, 14}, v) return 1`);
  assert.ok((await p.until(() => p.nearby(30, { names: ['rocket-silo'] }), (l) => l.length === 1, 20_000)).held, 'back at the silo');
  await speed(8);
  const ready = await p.until(hold, (x) => x.ready && !x.target, 60_000, 500);
  await new Promise((d) => setTimeout(d, 20_000)); // 160 game seconds more
  const stands = await hold();
  await speed(1);
  assert.deepEqual([ready.held, stands.ready, stands.target, stands.hub['plastic-bar'], stands.launched], [true, true, false, 1333, ready.value.launched]);
  const look = await request('', 0);
  assert.match(look.next, /^plastic-bar 1333 of 2000: the missing 667 are under a full ton and its smallest load is not set; its chests hold only 835/);
  assert.match(look.silos.find((s: any) => s.planet === 'vulcanus').rocket, /fills no request now/);
  assert.match((await box('look')).line, /though a finished rocket stands in it/);
  const set = await request('plastic-bar', 2000);
  assert.match(set.note, /smallest load 667 chosen/);
  assert.equal(set.next, undefined);
  await speed(8);
  const came = await p.until(hold, (x) => x.hub['plastic-bar'] > 1333, 90_000, 500);
  await speed(1);
  assert.deepEqual([came.value.hub['plastic-bar'], came.value.launched - stands.launched], [2168, 1]);
  // From nothing: chests with exactly what is asked.
  await truth(IN + 'silo.use_transitional_requests = false hub.clear() ' + stock + GOODS.map(([n, k]) => `add('${n}', ${k}) `).join('') + 'return 1');
  for (const [n, k] of GOODS) assert.equal((await request(n, k)).ok, true);
  assert.deepEqual((await server()).req.map((r: any) => [r[0], r[3]]).sort(), [['coal', 167], ['low-density-structure', 67], ['plastic-bar', 667], ['processing-unit', 100]]);
  const before = await hold();
  assert.equal((await box('true')).automatic, true);
  await speed(8);
  const all = await p.until(hold, (x) => GOODS.every(([n, k]) => x.hub[n] >= k), 240_000, 1000);
  await speed(1);
  console.log('all aboard', JSON.stringify([before, all.value]));
  assert.deepEqual([all.held, all.value.hub, all.value.launched - before.launched], [true, Object.fromEntries(GOODS), 4]);
  await plain();
});

test('the client is still in step with the server', { timeout: 30_000 }, async () => {
  await truth('game.force_crc() return 1');
  await new Promise((d) => setTimeout(d, 3000));
  assert.ok((await p.self()).position);
});
