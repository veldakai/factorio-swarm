// Live: board_platform and drop_to_planet as an agent calls them: refusals that move nothing, up to a platform and back to Nauvis with a
// full bag, down to Vulcanus, a stop while the rocket flies, and an agent that starts aboard. RCON only sets up and checks.
import '../../../rig/src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, env } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { tick } from '../../../rig/src/senses.ts';
import { readBag, type BagHands } from '../../../rig/src/routines/bag-request.ts';
import { bagDuty } from '../../src/bag-duty.ts';
import { readTrip } from '../../../rig/src/routines/passenger.ts';
import { Board } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';
import { noBoardHands, powerHands } from '../../src/hands-guard.ts';
import { connectPlayer } from '../../src/run.ts';
import { callTool } from '../../src/loop.ts';
import { defaultTools } from '../../src/tools.ts';
import { fillerHandsOf, makeWaiter } from '../../src/filler.ts';

const { p, rcon, truth } = await connect();
// The first RCON command on a fresh server may fail (achievements warning).
await truth('return 1').catch(() => truth('return 1'));
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'passenger-')), team = new Board(dir);
const waiter = makeWaiter({ memory: hands.looks.memory, hands: fillerHandsOf(hands), tick: () => tick(p.bridge) }); // one for the whole run, as run.ts makes it
const tools = withBoard(defaultTools({ waiter }), team, env.player).tools;
const order = async (text: string) => ((await team.addPlan('human:lead', `NOW ${env.player}: ${text}`)) as unknown as { plan: { id: string } }).plan.id;
const call = async (name: string, input: Record<string, unknown>, signals?: AbortSignal[], by: any = hands) => {
  const t0 = Date.now(), r = (await callTool(tools.get(name)!, by, input, { limitMs: 600_000, ...(signals ? { signals } : {}) })).result as any;
  console.log(name, `${((Date.now() - t0) / 1000).toFixed(1)} s`, JSON.stringify(r));
  return r;
};
const CHEST = { x: -4.5, y: 9.5 }, SECOND = { x: -7.5, y: 9.5 };
const board = (o: Record<string, unknown> = {}, signals?: AbortSignal[]) => call('board_platform', { platform: 'mike', chest_x: CHEST.x, chest_y: CHEST.y, dry_run: false, ...o }, signals);
const drop = (o: Record<string, unknown> = {}, signals?: AbortSignal[]) => call('drop_to_planet', { planet: 'nauvis', dry_run: false, ...o }, signals);

/** Out of any platform and back on Nauvis, by script: a passenger is in the remote view, which only ends outside the hub. */
const ground = async () => {
  await truth('if P.hub then P.leave_space_platform() end return 1');
  await new Promise((r) => setTimeout(r, 500));
  await truth('P.exit_remote_view() P.teleport({0, 24}, game.surfaces.nauvis) return 1');
};
/** Out of any platform and back on Nauvis: even ground, a silo one part short of its rocket, two platforms overhead, two chests, this bag. */
async function setup(bag: Record<string, number>, o: { tech?: boolean; rocket?: boolean } = {}): Promise<void> {
  await ground();
  await p.until(() => p.self(), (s) => s.surface === 'nauvis' && s.render_mode === 'game', 5000);
  await p.neutral(5000);
  await truth(`local f, s = P.force, game.surfaces.nauvis
    local function go(t) for _, q in pairs(t.prerequisites) do if not q.researched then go(q) end end t.researched = true end
    if not f.technologies['rocket-silo'].researched then go(f.technologies['rocket-silo']) end
    f.technologies['planet-discovery-vulcanus'].researched = ${o.tech !== false} f.unlock_travel_to_space_platforms = ${o.tech !== false}
    for _, q in pairs(f.platforms) do q.destroy(0) end
    s.request_to_generate_chunks({0, 0}, 3) s.force_generate_chunk_requests()
    s.peaceful_mode = true
    if game.surfaces.vulcanus then for _, e in ipairs(game.surfaces.vulcanus.find_entities_filtered{name = 'rocket-silo'}) do e.destroy() end end -- an earlier run built one
    for _, e in ipairs(s.find_entities_filtered{force = 'enemy'}) do e.destroy() end
    for _, e in ipairs(s.find_entities_filtered{area = {{-22, -22}, {22, 30}}}) do if e.valid and e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = -22, 22 do for y = -22, 30 do tiles[#tiles+1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    P.teleport({0, 14}, s)
    s.create_entity{name = 'electric-energy-interface', position = {12, 0}, force = f} s.create_entity{name = 'substation', position = {9, 6}, force = f}
    local e = s.create_entity{name = 'rocket-silo', position = {0.5, 0.5}, force = f}
    for _, c in ipairs{{${CHEST.x}, ${CHEST.y}}, {${SECOND.x}, ${SECOND.y}}} do s.create_entity{name = 'steel-chest', position = c, force = f} end
    e.rocket_parts = 49 if ${o.rocket !== false} then for _, n in ipairs{'processing-unit', 'low-density-structure', 'rocket-fuel'} do e.get_inventory(2).insert{name = n, count = 2} end end
    local c, d = P.character, defines.inventory
    local g = c.get_logistic_sections().sections[1] for i = 1, g and g.filters_count or 0 do g.clear_slot(i) end c.get_inventory(d.character_trash).clear()
    P.get_main_inventory().clear() for _, i in ipairs{d.character_armor, d.character_guns, d.character_ammo} do c.get_inventory(i).clear() end
    c.get_inventory(d.character_armor).insert{name = 'heavy-armor', count = 1} c.get_inventory(d.character_guns).insert{name = 'submachine-gun', count = 1}
    c.get_inventory(d.character_ammo).insert{name = 'firearm-magazine', count = 30}
    for n, k in pairs(helpers.json_to_table('${JSON.stringify(bag)}')) do P.get_main_inventory().insert{name = n, count = k} end
    for _, n in ipairs{'zulu', 'mike'} do f.create_space_platform{name = n, planet = 'nauvis', starter_pack = 'space-platform-starter-pack'}.apply_starter_pack() end
    f.chart(s, {{-40, -40}, {40, 40}})
    return 1`);
  const now = await truth('return game.tick');
  assert.ok((await p.until(() => tick(p.bridge), (t) => t > now, 5000)).held, 'the client saw the fixture'); // the bag alone may be the same as before
  const names = Object.keys(bag);
  assert.ok((await p.until(async () => (await p.self()).inventory, (inv) => names.every((n) => inv.some((i) => i.name === n)), 5000)).held, 'the fixture reached the client');
  if (o.rocket !== false) assert.ok((await p.until(() => truth("return game.surfaces.nauvis.find_entities_filtered{name = 'rocket-silo'}[1].rocket_silo_status == defines.rocket_silo_status.rocket_ready"), (x) => x === true, 60_000, 1000)).held, 'a rocket is ready');
}
/** What the server holds: where the character is, what it carries, what lies in the two chests. */
const server = () => truth(`local function t(iv) local o = {} for _, c in ipairs(iv.get_contents()) do o[c.name] = (o[c.name] or 0) + c.count end return o end
  local d, c, o = defines.inventory, P.character, {surface = P.physical_surface.name, x = P.physical_position.x, y = P.physical_position.y, hub = P.hub and P.hub.surface.platform.name or 'none', pod = P.cargo_pod ~= nil}
  o.bag = t(c.get_inventory(d.character_main)) o.ammo = t(c.get_inventory(d.character_ammo)) o.guns = t(c.get_inventory(d.character_guns)) o.armour = t(c.get_inventory(d.character_armor)) o.chests = {}
  for i, a in ipairs{{${CHEST.x}, ${CHEST.y}}, {${SECOND.x}, ${SECOND.y}}} do local e = game.surfaces.nauvis.find_entity('steel-chest', a) o.chests[i] = e and t(e.get_inventory(1)) or {} end
  return o`);
const over = (name: string, planet: string) => truth(`for _, q in pairs(P.force.platforms) do if q.name == '${name}' then q.space_location = '${planet}' end end return 1`);
const plain = async () => { const s = await p.self(); assert.deepEqual([s.render_mode, s.opened, s.cursor], ['game', 'none', null]); };
after(async () => {
  await ground().catch(() => {});
  await p.neutral(5000).catch(() => {}); await p.releaseAll().catch(() => {}); p.close(); rcon.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('without an order it only looks, whatever the call says; a word that is not false only looks too', { timeout: 200_000 }, async () => {
  await setup({ coal: 20 });
  const no = await board();
  assert.match(no.reason, /no open order of yours tells you to travel to mike or another planet.*Next: ask a person in chat/);
  assert.match((await board({ dry_run: true })).next, /ask a person in chat/);
  await order('board mike and bravo, drop to Nauvis, then fly to Vulcanus and drop there'); // stays open for the tests below
  const look = await board({ dry_run: 'True' });
  assert.equal(look.ok, true, look.reason);
  assert.match(look.next, /with dry_run false/);
  const s = await server();
  assert.deepEqual([s.hub, s.bag, s.ammo, s.chests], ['none', { coal: 20 }, { 'firearm-magazine': 30 }, [{}, {}]]);
  await plain();
});

test('refusals name the next step and put nothing away', { timeout: 200_000 }, async () => {
  await setup({ coal: 20 }, { tech: false, rocket: false });
  assert.match((await board()).reason, /not unlocked\. Next: start_research a planet discovery/);
  assert.match((await drop()).reason, /you are on the ground of nauvis.*Next: board_platform/);
  await truth("P.force.technologies['planet-discovery-vulcanus'].researched = true return 1");
  await new Promise((r) => setTimeout(r, 500));
  assert.match((await board({ platform: 'bravo' })).reason, /no platform called bravo.*Next: name one in orbit here: .*mike/);
  assert.match((await board()).reason, /no rocket ready: 49 of 50.*Next: put 1 processing-unit/);
  await over('mike', 'vulcanus');
  assert.match((await board()).reason, /mike is over vulcanus, not over nauvis.*Next: name one in orbit here: zulu/);
  const s = await server();
  assert.deepEqual([s.bag, s.ammo, s.chests], [{ coal: 20 }, { 'firearm-magazine': 30 }, [{}, {}]]);
  await plain();
});

test('up to a platform over Nauvis and down again, the bag in the chest', { timeout: 300_000 }, async () => {
  await setup({ coal: 70, 'iron-plate': 250, pistol: 1, 'firearm-magazine': 40 });
  assert.match((await board({ chest_x: 5, chest_y: 15 })).reason, /no chest stands at 5, 15.*Next: place a chest near the silo/);
  const dry = await board({ dry_run: true });
  assert.equal(dry.ok, true, dry.reason);
  assert.equal((await server()).bag.coal, 70);
  await plain();
  const r = await board();
  assert.equal(r.ok, true, r.reason);
  const s = await server();
  assert.deepEqual([s.hub, s.bag, s.ammo, s.guns, s.armour], ['mike', {}, {}, { 'submachine-gun': 1 }, { 'heavy-armor': 1 }]);
  assert.deepEqual(s.chests[0], { coal: 70, 'iron-plate': 250, pistol: 1, 'firearm-magazine': 70 });
  assert.deepEqual(r.left_in_chest.items, s.chests[0]);
  assert.equal((await board()).ok, true); // already there
  assert.match((await drop({ planet: 'vulcanus' })).reason, /mike stands over nauvis, not over vulcanus.*Next: /);
  const look = await drop({ dry_run: true });
  assert.match(look.line, /stands over nauvis.*your rocket silo there/);
  const d = await drop();
  assert.equal(d.ok, true, d.reason);
  const g = await server();
  assert.deepEqual([g.surface, g.hub, g.pod], ['nauvis', 'none', false]);
  assert.ok(Math.hypot(g.x - d.position.x, g.y - d.position.y) < 0.5);
  await plain();
});

/** A robot network round the silo, with these goods in it and requests of the character's own set: [item, least, most]. */
const network = (goods: Record<string, number>, asks: [string, number, number?][], robots = 10) => truth(`local f, s, c = P.force, P.surface, P.character
  if not f.technologies['logistic-robotics'].researched then f.technologies['logistic-robotics'].researched = true end f.character_logistic_requests = true
  local port = s.create_entity{name = 'roboport', position = {14, 12}, force = f} port.energy = 1e8 port.insert{name = 'logistic-robot', count = ${robots}}
  local box = s.create_entity{name = 'passive-provider-chest', position = {12.5, 5.5}, force = f} s.create_entity{name = 'storage-chest', position = {14.5, 5.5}, force = f}
  for n, k in pairs(helpers.json_to_table('${JSON.stringify(goods)}')) do box.insert{name = n, count = k} end
  for i, q in ipairs(helpers.json_to_table('${JSON.stringify(asks)}')) do c.get_logistic_sections().sections[1].set_slot(i, {value = {type = 'item', name = q[1], quality = 'normal'}, min = q[2], max = q[3]}) end
  c.get_requester_point().enabled = true return 1`);
const requests = () => truth(`local c, o = P.character, {asks = {_ = 0}, trash = {_ = 0}} o.on = c.get_requester_point().enabled
  for _, x in ipairs(c.get_logistic_sections().sections) do for i = 1, x.filters_count do local f = x.get_slot(i) if f.value then o.asks[f.value.name] = f.min end end end
  for _, x in ipairs(c.get_inventory(defines.inventory.character_trash).get_contents()) do o.trash[x.name] = x.count end return o`);
const duty = () => bagDuty({ hands: powerHands(hands) as unknown as BagHands & typeof p, memory: hands.looks.memory, tick: () => tick(p.bridge), trouble: () => false, failed: (e) => { throw e; } });

test('a silo inside a robot network: robots stop, the trash goes, it boards with an empty bag, and after the landing the duty switches them on', { timeout: 300_000 }, async () => {
  await setup({ coal: 70, pipe: 60 });
  await network({ inserter: 200, 'iron-plate': 800 }, [['inserter', 5], ['iron-plate', 50], ['pipe', 0, 10]]);
  assert.ok((await p.until(server, (s) => s.bag.inserter === 5 && s.bag['iron-plate'] === 50, 30_000, 500)).held, 'the bag was filled');
  const r = await board();
  assert.equal(r.ok, true, r.reason);
  const s = await server(), q = await requests();
  assert.deepEqual([s.hub, s.bag, s.ammo, q.on, q.trash], ['mike', {}, {}, false, { _: 0 }]);
  assert.deepEqual(q.asks, { _: 0, inserter: 5, 'iron-plate': 50, pipe: 0 });
  assert.equal(s.chests[0].coal, 70);
  const d = await drop();
  assert.equal(d.ok, true, d.reason);
  await truth("P.teleport({0, 14}, P.surface) return 1");
  await new Promise((done) => setTimeout(done, 1000));
  assert.equal((await requests()).on, false);
  assert.ok((await duty()())?.ok);
  assert.ok((await p.until(server, (x) => x.bag.inserter === 5, 30_000, 500)).held);
  assert.equal((await requests()).on, true);
});

test('trash outside every network goes into the chest too', { timeout: 200_000 }, async () => {
  await setup({ coal: 20 });
  await truth("local t = P.character.get_inventory(defines.inventory.character_trash) t.insert{name = 'iron-plate', count = 130} t.insert{name = 'pipe', count = 7} return 1");
  await new Promise((done) => setTimeout(done, 500));
  const r = await board();
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual((await server()).chests[0], { coal: 20, 'iron-plate': 130, pipe: 7, 'firearm-magazine': 30 });
});

test('while robots load the rocket for a ship the coded requests rest, and they come once it is over', { timeout: 200_000 }, async () => {
  await setup({});
  await network({ 'iron-plate': 2000, inserter: 200, pipe: 200 }, [], 2);
  await truth(`for _, q in pairs(P.force.platforms) do if q.name == 'mike' then q.hub.get_logistic_sections().add_section().set_slot(1, {value = {type = 'item', name = 'iron-plate', quality = 'normal'}, min = 1000, import_from = 'nauvis'}) end end
    P.surface.find_entities_filtered{name = 'rocket-silo'}[1].use_transitional_requests = true return 1`);
  const loads = await p.until(async () => (await readBag(p))?.net?.loads, (x) => x === 'mike', 30_000, 500);
  assert.ok(loads.held, JSON.stringify(await readBag(p)));
  const step = duty();
  await step(); await step();
  assert.deepEqual((await requests()).asks, { _: 0 });
  await truth("P.character.get_logistic_sections().sections[1].set_slot(1, {value = {type = 'item', name = 'pipe', quality = 'normal'}, min = 10}) return 1");
  await new Promise((done) => setTimeout(done, 300));
  assert.ok((await step())?.ok);
  assert.deepEqual((await requests()).asks, { _: 0 }, 'one that stood is cleared');
  await truth("P.surface.find_entities_filtered{name = 'rocket-silo'}[1].use_transitional_requests = false return 1");
  assert.ok((await p.until(() => readBag(p), (b) => !!b?.net && !b.net.loads && b.net.free === b.net.all, 60_000, 500)).held);
  assert.ok((await step())?.ok);
  assert.deepEqual((await requests()).asks, { _: 0, inserter: 5, pipe: 10, 'iron-plate': 50 });
});

test('down to Vulcanus, which has no way back; under way it says how long', { timeout: 300_000 }, async () => {
  await setup({});
  const r = await board();
  assert.equal(r.ok, true, r.reason);
  await truth("for _, q in pairs(P.force.platforms) do if q.name == 'mike' then q.schedule = {current = 1, records = {{station = 'vulcanus'}}} q.space_connection = 'nauvis-vulcanus' q.speed = 1 q.paused = false end end return 1");
  await new Promise((done) => setTimeout(done, 1000));
  const fly = await drop({ planet: 'vulcanus' });
  assert.match(fly.reason, /aboard mike, which flies to vulcanus, \d+ km left, about \d+ s at \d+ km\/s.*Next: call again when it has arrived/);
  await over('mike', 'vulcanus');
  await new Promise((done) => setTimeout(done, 1000));
  const look = await drop({ planet: 'vulcanus', dry_run: true });
  assert.match(look.line, /stands over vulcanus.*no way back from vulcanus/);
  const d = await drop({ planet: 'Vulcanus' });
  assert.equal(d.ok, true, d.reason);
  const g = await server();
  assert.deepEqual([g.surface, d.planet, d.surface, g.hub], ['vulcanus', 'vulcanus', 'vulcanus', 'none']);
  await plain();
  const no = await board({ dry_run: true });
  assert.match(no.reason, /you have no rocket silo on vulcanus\. Next: place one/);
  // With a silo there (by script) the same call goes up from Vulcanus: nothing in it is about Nauvis.
  await truth(`local f, s = P.force, game.surfaces.vulcanus
    for _, e in ipairs(s.find_entities_filtered{area = {{-22, -22}, {22, 30}}}) do if e.valid and e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = -22, 22 do for y = -22, 30 do tiles[#tiles+1] = {name = 'volcanic-ash-flats', position = {x, y}} end end s.set_tiles(tiles)
    P.teleport({0, 14}, s)
    s.create_entity{name = 'electric-energy-interface', position = {12, 0}, force = f} s.create_entity{name = 'substation', position = {9, 6}, force = f}
    s.create_entity{name = 'steel-chest', position = {${CHEST.x}, ${CHEST.y}}, force = f}
    local e = s.create_entity{name = 'rocket-silo', position = {0.5, 0.5}, force = f} e.rocket_parts = 49
    for _, n in ipairs{'processing-unit', 'low-density-structure', 'rocket-fuel'} do e.get_inventory(2).insert{name = n, count = 2} end
    P.insert{name = 'tungsten-ore', count = 12} return 1`);
  assert.ok((await p.until(() => truth("return game.surfaces.vulcanus.find_entities_filtered{name = 'rocket-silo'}[1].rocket_silo_status == defines.rocket_silo_status.rocket_ready"), (x) => x === true, 60_000, 1000)).held, 'a rocket is ready');
  const up = await board();
  assert.equal(up.ok, true, up.reason);
  assert.deepEqual([up.left_in_chest.planet, up.left_in_chest.items, (await server()).hub], ['vulcanus', { 'tungsten-ore': 12 }, 'mike']);
});

test('wait_until platform: from the ground, then aboard: paused says who can start it, a flight is waited for past the seconds, the arrival ends it', { timeout: 300_000 }, async () => {
  await setup({});
  await order('travel to Vulcanus with mike');
  const wait = (o: Record<string, unknown> = {}) => call('wait_until', { until: 'platform', what: 'mike', where: 'Vulcanus', count: 0, max_seconds: 5, ...o });
  assert.match((await wait({ what: 'bravo' })).blocked, /no platform called bravo.*mike/);
  assert.match((await wait({ where: 'pluto' })).blocked, /no pluto to fly to/);
  assert.match((await wait()).blocked, /mike is paused over nauvis|mike has no flight plan over nauvis/);
  assert.equal((await wait({ where: 'nauvis' })).held, true);
  await plain(); // the map is closed again
  const up = await board();
  assert.equal(up.ok, true, up.reason);
  const still = await wait(); // told already: it stands its seconds
  assert.deepEqual([still.held, still.waited_seconds >= 5], [false, true]);
  await truth("for _, q in pairs(P.force.platforms) do if q.name == 'mike' then q.schedule = {current = 1, records = {{station = 'vulcanus'}}} q.space_connection = 'nauvis-vulcanus' q.speed = 1 q.paused = false end end return 1");
  await new Promise((done) => setTimeout(done, 1000));
  const land = setTimeout(() => { void over('mike', 'vulcanus'); }, 20_000);
  const r = await wait().finally(() => clearTimeout(land));
  assert.equal(r.held, true, r.result);
  assert.ok(r.waited_seconds > 10, r.result);
  assert.equal((await truth('return P.hub.surface.platform.space_location.name')), 'vulcanus');
  const d = await drop({ planet: 'vulcanus' });
  assert.equal(d.ok, true, d.reason);
});

test('a full bag: what one chest cannot take is named, a second chest takes it, then it boards', { timeout: 400_000 }, async () => {
  await setup({ 'iron-plate': 100 });
  await truth(`local iv, i = P.get_main_inventory(), 0 iv.clear()
    for n, q in pairs(prototypes.item) do if i < #iv and q.type == 'item' and not q.hidden and not q.spoil_result and (q.stack_size or 1) > 1 then i = i + 1 iv[i].set_stack{name = n, count = q.stack_size} end end return #iv`);
  await new Promise((done) => setTimeout(done, 1000));
  const before = await server();
  const full = await board();
  assert.equal(full.ok, false);
  assert.match(full.reason, /not boarded: you still carry.*Next: call again with the x, y of another chest/);
  await plain();
  const r = await board({ chest_x: SECOND.x, chest_y: SECOND.y });
  assert.equal(r.ok, true, r.reason);
  const s = await server();
  assert.equal(s.hub, 'mike');
  const both: Record<string, number> = {};
  for (const c of s.chests) for (const [n, k] of Object.entries<number>(c)) both[n] = (both[n] ?? 0) + k;
  assert.deepEqual(both, { ...before.bag, 'firearm-magazine': (before.bag['firearm-magazine'] ?? 0) + 30 });
});

test('stopped while the rocket flies: it says so, and the next call waits until aboard', { timeout: 300_000 }, async () => {
  await setup({ coal: 20 });
  const stop = new AbortController();
  const watch = setInterval(() => { void readTrip(p).then((t) => { if (t.pod?.state === 'ascending') stop.abort(); }).catch(() => {}); }, 200);
  const cut = await board({}, [stop.signal]).finally(() => clearInterval(watch));
  assert.equal(cut.ok, false);
  assert.match(cut.reason, /in the rocket to mike, aboard in about \d+ s.*Next: call board_platform again/);
  assert.equal(cut.left_open, undefined);
  assert.match((await drop()).reason, /in the rocket to mike.*Next: /);
  const r = await board();
  assert.equal(r.ok, true, r.reason);
  assert.equal((await server()).hub, 'mike');
});

test('an agent that starts while its character is aboard is ready, and drops', { timeout: 300_000 }, async () => {
  await setup({});
  const up = await board();
  assert.equal(up.ok, true, up.reason);
  const t0 = Date.now(), conn = await connectPlayer(env.player, env.sock);
  console.log('connected aboard', `${((Date.now() - t0) / 1000).toFixed(1)} s`);
  try {
    assert.equal((await server()).hub, 'mike'); // the start did not move it
    const own = noBoardHands(conn.hands);
    const d = await call('drop_to_planet', { planet: 'nauvis', dry_run: false }, undefined, own);
    assert.equal(d.ok, true, d.reason);
    const g = await server();
    assert.deepEqual([g.surface, g.hub, g.pod], ['nauvis', 'none', false]);
    const s = await conn.hands.self();
    assert.deepEqual([s.render_mode, s.opened, s.cursor], ['game', 'none', null]);
  } finally { conn.close(); }
});
