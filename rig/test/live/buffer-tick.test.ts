// Live: two cells of the mall where one feeds the other through a buffer chest. Gears lie in the buffer chest of their cell (target 100), the
// cell of belts takes them from there and the first one refills. A requester chest without the tick gets nothing until chest_request
// sets it; tickChests sets it on all others round a place but on one that would carry in a circle. A cell that loses its pole is not finished. No desync.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connect, env } from './fixture.ts';
import { Looks } from '../../src/looks.ts';
import { chestRequest, tickChests, type TickHands } from '../../src/routines/chest-request.ts';
import { mallCell, type MallHands, type MallOptions } from '../../src/routines/mall-cell.ts';

const { p, rcon, truth } = await connect();
const hands = Object.assign(p, { looks: new Looks(p) }) as unknown as MallHands & TickHands;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const GEAR = 'iron-gear-wheel', BELT = 'transport-belt', name = `tick-${Date.now() % 1e6}`;
const logs = [path.join(path.dirname(env.sock), 'factorio-current.log'), env.serverLog], from = logs.map((f) => fs.statSync(f).size);
const desyncLines = () => logs.flatMap((f, i) => fs.readFileSync(f).subarray(from[i]).toString('utf8').split('\n').filter((l) => /desync/i.test(l)));
const home = await truth('return {surface = P.surface.name, x = P.position.x, y = P.position.y}');
after(async () => {
  await truth(`game.speed = 1 P.teleport({${home.x}, ${home.y}}, '${home.surface}') if game.surfaces['${name}'] then game.delete_surface('${name}') end return true`).catch(() => {});
  p.close(); rcon.close();
});

await truth(`P.opened = nil P.clear_cursor()
  local s, f = game.create_surface('${name}', {seed = 1, peaceful_mode = true, autoplace_controls = {}, default_enable_all_autoplace_controls = false}), P.force
  s.always_day = true s.request_to_generate_chunks({0, 0}, 3) s.force_generate_chunk_requests()
  local box = {{-70, -70}, {70, 70}}
  for _, e in ipairs(s.find_entities_filtered{area = box}) do if e.type ~= 'character' then e.destroy() end end
  local t = {} for x = -70, 69 do for y = -70, 69 do t[#t + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(t)
  for _, n in ipairs{'automation', 'automation-2', 'logistics', 'logistic-system', 'construction-robotics', 'logistic-robotics', 'electric-energy-distribution-1'} do local q = f.technologies[n] if q then q.researched = true end end
  for _, n in ipairs{'${GEAR}', '${BELT}', 'assembling-machine-2', 'medium-electric-pole', 'requester-chest', 'buffer-chest'} do if f.recipes[n] then f.recipes[n].enabled = true end end
  P.teleport({6, 4}, s) f.chart(s, box) return true`);
await truth(`local s, f = P.surface, P.force
  local function put(n, x, y, d) return assert(s.create_entity{name = n, position = {x, y}, direction = d, force = f, raise_built = true}, n) end
  local function ask(n, x, y, item, k) local e = put(n, x, y) e.get_logistic_sections().get_section(1).set_slot(1, {value = {type = 'item', name = item, quality = 'normal'}, min = k}) return e end
  local gen = put('electric-energy-interface', 0, -20) gen.electric_interface_mode = defines.electric_interface_mode.primary_output gen.electric_buffer_size = 1e8 gen.power_usage = 0 gen.power_production = 1e6
  put('substation', 0, -16)
  local port = put('roboport', 0, -10) port.energy = 1e8 port.insert{name = 'construction-robot', count = 20} port.insert{name = 'logistic-robot', count = 40}
  local c = put('passive-provider-chest', 6.5, -9.5)
  for n, k in pairs{['assembling-machine-2'] = 5, ['requester-chest'] = 5, ['buffer-chest'] = 5, inserter = 10, ['medium-electric-pole'] = 20} do c.insert{name = n, count = k} end
  put('passive-provider-chest', 7.5, -9.5).insert{name = 'iron-plate', count = 4000}
  put('storage-chest', 8.5, -9.5)
  put('medium-electric-pole', -0.5, -7.5) put('medium-electric-pole', -0.5, 0.5)
  ask('requester-chest', 16.5, 0.5, '${GEAR}', 40)
  for x = 18.5, 20.5 do ask('requester-chest', x, 0.5, '${GEAR}', 5) end
  put('requester-chest', 21.5, 0.5) -- asks for nothing
  ask('requester-chest', 16.5, 10.5, '${GEAR}', 7) ask('buffer-chest', 18.5, 10.5, '${GEAR}', 50) put('inserter', 17.5, 10.5, defines.direction.west)
  return true`);
await sleep(10_000); // new land answers input late for a while

const call = async (o: Partial<MallOptions> & { item: string }) => {
  const t0 = Date.now(), r = await mallCell(hands, o);
  console.log(JSON.stringify({ asked: o, seconds: Math.round((Date.now() - t0) / 1000), ...r }));
  assert.equal((await p.view()).render_mode, 'game', 'the map stayed open');
  return r;
};
/** The cell of an item: pieces made, in its buffer chest, status, the tick; and the same of a chest. */
const cell = (item: string): Promise<any> => truth(`for _, m in ipairs(P.surface.find_entities_filtered{name = 'assembling-machine-2'}) do local r = m.get_recipe() if r and r.name == '${item}' then
  local a = P.surface.find_entity('requester-chest', {m.position.x - 1, m.position.y + 3}) local b = P.surface.find_entity('buffer-chest', {m.position.x + 1, m.position.y + 3})
  return {x = m.position.x, y = m.position.y, made = m.products_finished, has = b and b.get_item_count('${item}') or -1, tick = a and a.request_from_buffers} end end return {made = -1, has = -1}`);
const chest = (x: number, y: number): Promise<any> => truth(`local e = P.surface.find_entity('requester-chest', {${x}, ${y}}) return {tick = e.request_from_buffers, gears = e.get_item_count('${GEAR}'), asks = e.get_logistic_sections().sections[1].filters_count}`);
/** Everything a stuck cell could wait for. */
const state = () => truth(`local o, rev = {}, {} for k, v in pairs(defines.entity_status) do rev[v] = k end
  for _, e in ipairs(P.surface.find_entities_filtered{type = {'assembling-machine', 'inserter', 'logistic-container', 'roboport', 'electric-energy-interface', 'entity-ghost'}}) do o[#o + 1] = e.name .. ' ' .. e.position.x .. ',' .. e.position.y .. ' ' .. (rev[e.status] or '-') .. (e.type == 'logistic-container' and ' ' .. serpent.line(e.get_inventory(1).get_contents()) or '') end
  local n = P.surface.find_entities_filtered{name = 'roboport'}[1].logistic_network o[#o + 1] = n.available_logistic_robots .. ' of ' .. n.all_logistic_robots .. ' free, tick ' .. game.tick .. ' speed ' .. game.speed return o`);
const opened = () => truth('return P.opened == nil');

test('cell A fills its buffer chest to the target; a requester without the tick gets none of it, and the read says so', async () => {
  let r = await call({ item: GEAR, at: { x: 5.5, y: 3.5 }, target: 100 });
  if (/could not be drawn/.test(r.reason ?? '')) r = await call({ item: GEAR, at: { x: 5.5, y: 3.5 }, target: 100 }); // land made a moment ago; the answer says to call again
  assert.equal(r.ok, true, r.reason);
  assert.match(r.unfinished!.join(), /no power before the medium-electric-pole at /);
  assert.match(r.line!, /Not finished yet: /);
  await truth('game.speed = 4 return true');
  assert.equal((await p.until(() => cell(GEAR), (c) => c.has >= 100, 240_000, 1000)).held, true, JSON.stringify([await cell(GEAR), await state()]));
  const full = await cell(GEAR);
  assert.equal(full.tick, true, 'the string sets it');
  await sleep(5000);
  assert.deepEqual([(await chest(16.5, 0.5)).tick, (await chest(16.5, 0.5)).gears], [false, 0]);
});

test('chest_request on a request that stands sets only the tick, and the chest fills from the buffer', async () => {
  await truth('game.speed = 1 P.teleport({17, 4}) return true');
  await sleep(1500);
  const r = await chestRequest(hands, { name: 'requester-chest', at: { x: 16.5, y: 0.5 }, item: GEAR, count: 40 });
  console.log(JSON.stringify(r));
  assert.deepEqual([r.ok, r.ticked, r.requests], [true, true, [{ item: GEAR, count: 40 }]], r.reason);
  assert.match(r.line!, /^already set, the tick for buffer chests set now: .*requests 40 iron-gear-wheel, also from buffer chests$/);
  assert.equal(await opened(), true);
  assert.equal((await p.until(() => chest(16.5, 0.5), (c) => c.gears >= 40, 120_000, 500)).held, true, JSON.stringify(await state()));
  const again = await chestRequest(hands, { name: 'requester-chest', at: { x: 16.5, y: 0.5 }, item: GEAR, count: 40 });
  assert.deepEqual([again.ok, again.ticked, (await chest(16.5, 0.5)).tick], [true, undefined, true]);
});

test('a new request brings the tick with it', async () => {
  const r = await chestRequest(hands, { name: 'requester-chest', at: { x: 21.5, y: 0.5 }, item: GEAR, count: 3 });
  console.log(JSON.stringify(r));
  assert.deepEqual([r.ok, r.ticked, (await chest(21.5, 0.5)).tick], [true, true, true], r.reason);
  assert.match(r.line!, /^request set, the tick/);
});

test('cell B takes gears from the buffer of cell A, and A refills to its target', async () => {
  await truth('game.speed = 1 return true');
  const before = await cell(GEAR), r = await call({ item: BELT, at: { x: 14.5, y: -8.5 }, target: 100 });
  assert.equal(r.ok, true, r.reason);
  await truth('game.speed = 4 return true');
  assert.equal((await p.until(() => cell(BELT), (c) => c.has >= 100, 180_000, 1000)).held, true, JSON.stringify([await cell(BELT), await state()]));
  assert.equal((await p.until(() => cell(GEAR), (c) => c.has >= 100, 180_000, 1000)).held, true, JSON.stringify(await cell(GEAR)));
  const a = await cell(GEAR), b = await cell(BELT);
  console.log(JSON.stringify({ before, a, b }));
  assert.equal(b.tick, true);
  assert.ok(a.made >= before.made + 50, 'A made what B took');
  // No circle: with every request filled, both stand still.
  await sleep(8000);
  const later = await cell(GEAR);
  await sleep(8000);
  assert.deepEqual([(await cell(GEAR)).made, (await cell(GEAR)).has], [later.made, later.has]);
});

test('all chests round a place get the tick, one window each; the one that would carry in a circle does not', async () => {
  const r = await tickChests(hands, { at: { x: 14, y: 2 }, radius: 20 });
  console.log(JSON.stringify(r));
  assert.deepEqual([r.ok, r.ticked?.sort(), r.kept?.length], [true, ['18.5, 0.5', '19.5, 0.5', '20.5, 0.5'], 1], r.reason ?? r.line);
  assert.match(r.kept![0]!, /^16\.5, 10\.5: its iron-gear-wheel goes back into a buffer chest from there$/);
  for (const x of [18.5, 19.5, 20.5]) assert.equal((await chest(x, 0.5)).tick, true);
  assert.equal((await chest(16.5, 10.5)).tick, false);
  assert.deepEqual([await opened(), (await p.view()).render_mode], [true, 'game']);
  const none = await tickChests(hands, { at: { x: 14, y: 2 }, radius: 20 });
  assert.deepEqual([none.ok, none.ticked, none.kept?.length], [true, undefined, 1]);
});

test('a cell that loses its pole is not finished: the parts and the pole are named', async () => {
  const b = await cell(BELT);
  await truth(`game.speed = 1 for _, e in ipairs(P.surface.find_entities_filtered{type = 'electric-pole', position = {${b.x}, ${b.y}}, radius = 9}) do if e.position.x > 5 then e.destroy() end end return true`);
  await sleep(2000);
  const r = await call({ item: BELT, at: { x: b.x, y: b.y }, dryRun: true });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /not finished: no power at the machine at .*, inserter to the machine at .*, inserter to the buffer chest at .*: no pole reaches them, the nearest is the [a-z-]+ at /);
  assert.match(r.next!, /^fix_power with assembling-machine-2 at /);
  const all = await call({ item: BELT, cells: 1 });
  assert.equal(all.ok, false);
  assert.match(all.reason!, /is not finished: no power/);
});

test('no desync', async () => {
  await truth('game.force_crc() return true');
  for (const end = Date.now() + 15_000; Date.now() < end; await sleep(500)) assert.deepEqual(desyncLines().slice(0, 3), []);
  await p.self();
});
