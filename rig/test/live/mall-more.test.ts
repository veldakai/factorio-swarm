// Live: three cells of one item beside a cliff, asked for as "three shall stand": the tool finds the places on the grid of the first one,
// draws a pole where the light ends, robots build all of it and all three work with power. A cell that starves is not doubled, one beside
// its target neither, and without cells the refusal says the ways to more. No desync. RCON is for the fixture and the truth.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connect, env } from './fixture.ts';
import { Looks } from '../../src/looks.ts';
import { mallCell, type MallHands, type MallOptions } from '../../src/routines/mall-cell.ts';

const { p, rcon, truth } = await connect();
const hands = Object.assign(p, { looks: new Looks(p) }) as unknown as MallHands;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ITEM = 'advanced-circuit', INPUTS = ['electronic-circuit', 'plastic-bar', 'copper-cable'], name = `mall-${Date.now() % 1e6}`;
const logs = [path.join(path.dirname(env.sock), 'factorio-current.log'), env.serverLog], from = logs.map((f) => fs.statSync(f).size);
const desyncLines = () => logs.flatMap((f, i) => fs.readFileSync(f).subarray(from[i]).toString('utf8').split('\n').filter((l) => /desync/i.test(l)));
const home = await truth('return {surface = P.surface.name, x = P.position.x, y = P.position.y}');
after(async () => {
  await truth(`P.teleport({${home.x}, ${home.y}}, '${home.surface}') if game.surfaces['${name}'] then game.delete_surface('${name}') end return true`).catch(() => {});
  p.close(); rcon.close();
});

// Flat ground; a roboport with its line from the north; a cliff wall west of the first cell, water south of it.
await truth(`P.opened = nil P.clear_cursor()
  local s, f = game.create_surface('${name}', {seed = 1, peaceful_mode = true, autoplace_controls = {}, default_enable_all_autoplace_controls = false}), P.force
  s.always_day = true s.request_to_generate_chunks({0, 0}, 3) s.force_generate_chunk_requests()
  local box = {{-70, -70}, {70, 70}}
  for _, e in ipairs(s.find_entities_filtered{area = box}) do if e.type ~= 'character' then e.destroy() end end
  local t = {} for x = -70, 69 do for y = -70, 69 do t[#t + 1] = {name = (y > 21 and x < 20) and 'water' or 'grass-1', position = {x, y}} end end s.set_tiles(t)
  for _, n in ipairs{'automation', 'automation-2', 'automation-3', 'logistic-system', 'construction-robotics', 'logistic-robotics', 'electric-energy-distribution-1', 'speed-module'} do local q = f.technologies[n] if q then q.researched = true end end
  for _, n in ipairs{'${ITEM}', 'assembling-machine-2', 'medium-electric-pole', 'requester-chest', 'buffer-chest'} do if f.recipes[n] then f.recipes[n].enabled = true end end
  P.teleport({6, 0}, s) f.chart(s, box) return true`);
await truth(`local s, f = P.surface, P.force
  local function put(n, x, y, d) return assert(s.create_entity{name = n, position = {x, y}, direction = d, force = f, raise_built = true}, n) end
  local gen = put('electric-energy-interface', 0, -20) gen.electric_interface_mode = defines.electric_interface_mode.primary_output gen.electric_buffer_size = 1e8 gen.power_usage = 0 gen.power_production = 1e6
  put('substation', 0, -16)
  local port = put('roboport', 0, -10) port.energy = 1e8 port.insert{name = 'construction-robot', count = 20} port.insert{name = 'logistic-robot', count = 30}
  local c = put('passive-provider-chest', 6.5, -9.5)
  for n, k in pairs{['assembling-machine-2'] = 5, ['requester-chest'] = 5, ['buffer-chest'] = 5, inserter = 10, ['medium-electric-pole'] = 20} do c.insert{name = n, count = k} end
  put('passive-provider-chest', 7.5, -9.5)
  put('storage-chest', 8.5, -9.5)
  put('medium-electric-pole', -0.5, -7.5) put('medium-electric-pole', -0.5, 0.5)
  local n = 0 for y = -10, 30, 4 do if s.create_entity{name = 'cliff', position = {-6, y}, cliff_orientation = 'north-to-south', force = 'neutral'} then n = n + 1 end end
  assert(n > 5, 'no cliffs')
  P.teleport({6, 4}) return true`);
await sleep(10_000); // new land answers input late for a while

const call = async (o: Partial<MallOptions> = {}) => {
  const t0 = Date.now(), r = await mallCell(hands, { item: ITEM, target: 200, ...o });
  console.log(JSON.stringify({ asked: o, seconds: Math.round((Date.now() - t0) / 1000), ...r }));
  assert.equal((await p.view()).render_mode, 'game', 'the map stayed open');
  assert.equal(await truth('return P.cursor_ghost == nil and not P.cursor_stack.valid_for_read'), true, 'something is left in the hand');
  return r;
};
type Truth = { x: number; y: number; status: string; made: number; net: boolean }[];
const machines = async (): Promise<Truth> => Object.values(await truth(`local o, rev = {}, {} for k, v in pairs(defines.entity_status) do rev[v] = k end
  local line = P.surface.find_entities_filtered{name = 'roboport'}[1].electric_network_id
  for _, m in ipairs(P.surface.find_entities_filtered{name = 'assembling-machine-2'}) do o[#o + 1] = {x = m.position.x, y = m.position.y, status = rev[m.status], made = m.products_finished, net = m.electric_network_id == line} end return o`));
/** The ingredients: gone everywhere, then n of each in one provider chest. */
const inputs = (n: number) => truth(`local list = {${INPUTS.map((i) => `'${i}'`).join(', ')}}
  for _, r in ipairs(P.surface.find_entities_filtered{type = 'logistic-robot'}) do r.destroy() end
  P.surface.find_entities_filtered{name = 'roboport'}[1].insert{name = 'logistic-robot', count = 30}
  for _, c in ipairs(P.surface.find_entities_filtered{type = 'logistic-container'}) do for _, i in ipairs(list) do c.remove_item{name = i, count = 100000} end end
  for _, m in ipairs(P.surface.find_entities_filtered{type = 'assembling-machine'}) do m.get_inventory(defines.inventory.crafter_input).clear() end
  if ${n} > 0 then local c = P.surface.find_entities_filtered{name = 'passive-provider-chest', position = {7.5, -9.5}, radius = 0.4}[1] for _, i in ipairs(list) do c.insert{name = i, count = ${n}} end end return true`);
/** How many of the item lie in every buffer chest. */
const stockOf = (n: number) => truth(`for _, c in ipairs(P.surface.find_entities_filtered{name = 'buffer-chest'}) do c.remove_item{name = '${ITEM}', count = 100000} if ${n} > 0 then c.insert{name = '${ITEM}', count = ${n}} end end return true`);
await inputs(1000);
await p.until(() => p.self(), (s) => s.surface === name, 10_000);
/** n machines stand and each has made this many: at work for a while, not at one look. */
const built = (n: number, made = 1) => p.until(machines, (l) => l.length >= n && l.every((m) => m.made >= made), 120_000, 1000);

test('the first cell: its place is taken by the cliff, the next free one is found and lit', async () => {
  const dry = await call({ at: { x: -4.5, y: 3.5 }, dryRun: true });
  assert.equal(dry.ok, true, dry.reason);
  const r = await call({ at: { x: -4.5, y: 3.5 } });
  assert.equal(r.ok, true, r.reason);
  assert.match(r.notes!.join(), /-4\.5, 3\.5 was not taken: the place is not free: cliff/);
  const m = await built(1);
  assert.equal(m.held, true, JSON.stringify(m.value));
});

test('without cells: refused with the rate and the ways to more', async () => {
  await truth("local c = P.surface.find_entities_filtered{name = 'passive-provider-chest', position = {7.5, -9.5}, radius = 0.4}[1] c.insert{name = 'assembling-machine-3', count = 1} c.insert{name = 'speed-module', count = 4} return true");
  await sleep(1000);
  const r = await call();
  assert.equal(r.ok, false);
  assert.match(r.reason!, /already has a cell: assembling-machine-2 at .*, 7\.5 a minute now\. For more, a minute then: call again with cells 2: 15; belt-fed rows \(build_assemblers\) for large numbers; upgrade it to assembling-machine-3: 12\.5; this recipe takes productivity: productivity-module inside, speed-module only in a beacon$/);
});

test('three shall stand: two more beside it, all three work with power of the network', async () => {
  const dry = await call({ cells: 3, dryRun: true });
  assert.equal(dry.ok, true, dry.reason);
  const r = await call({ cells: 3 });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.per_minute, 22.5);
  assert.match(r.line!, /all 3 cells together stop at 334/); // 200 of the first, a third of 200 for each new one
  assert.ok(r.poles?.length, 'a pole of its own');
  const m = await built(3, 4);
  assert.equal(m.held, true, JSON.stringify(m.value));
  assert.equal(m.value.length, 3);
  assert.ok(m.value.every((x) => x.net), 'on the line of the roboport');
  const xs = m.value.map((x) => x.x).sort((a, b) => a - b), ys = m.value.map((x) => x.y);
  assert.ok(xs.every((x) => (x - xs[0]!) % 5 === 0) && ys.every((y) => (y - ys[0]!) % 6 === 0), 'on one grid');
  const again = await call({ cells: 3 });
  assert.deepEqual([again.ok, (await machines()).length], [true, 3], again.reason);
});

test('cells at their target, and cells that starve, are not doubled', async () => {
  await stockOf(200);
  await sleep(1000);
  const full = await call({ cells: 4 });
  assert.match(full.reason!, /has reached its target \(20\d in its chest, target (200|67)\)/);
  await stockOf(0);
  await inputs(0);
  await sleep(2000);
  const r = await call({ cells: 4 });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /has no material: the network holds no .*plastic-bar.*: more machines do not help/);
  assert.equal((await machines()).length, 3);
});

test('requests for one craft: a dry run says so, the next call raises them in the chest', async () => {
  await inputs(1000);
  const first = (await machines())[0]!, chest = `P.surface.find_entities_filtered{name = 'requester-chest', position = {${first.x - 1}, ${first.y + 3}}}[1]`;
  const asks = () => truth(`local o = {} for i = 1, 3 do local f = ${chest}.get_logistic_sections().sections[1].get_slot(i) o[f.value.name] = f.min end return o`) as Promise<Record<string, number>>;
  const good = await asks();
  assert.deepEqual(good, { 'electronic-circuit': 16, 'plastic-bar': 16, 'copper-cable': 32 });
  await truth(`local q = ${chest}.get_logistic_sections().sections[1] for i = 1, 3 do local f = q.get_slot(i) f.min = 3 q.set_slot(i, f) end return true`);
  await sleep(1000);
  const dry = await call({ cells: 3, dryRun: true });
  assert.match(dry.cells!.join(), /asks for only 3 /);
  const at = { x: first.x, y: first.y }, r = await call({ at });
  assert.deepEqual([r.ok, r.mended?.length], [true, 3], r.reason);
  assert.deepEqual(await asks(), good);

  // With cells and no place: what somebody set stays, what mall_cell once wrote (one craft) is raised.
  const write = async (n: Record<string, number>) => {
    await truth(`local n, q = {${Object.entries(n).map(([k, v]) => `['${k}'] = ${v}`).join(', ')}}, ${chest}.get_logistic_sections().sections[1] for i = 1, 3 do local f = q.get_slot(i) f.min = n[f.value.name] q.set_slot(i, f) end return true`);
    await sleep(1000);
  };
  const own = { 'electronic-circuit': 5, 'plastic-bar': 5, 'copper-cable': 5 };
  await write(own);
  const left = await call({ cells: 3 });
  assert.deepEqual([left.ok, left.mended], [true, undefined], left.reason);
  assert.deepEqual(await asks(), own);
  await write({ 'electronic-circuit': 3, 'plastic-bar': 3, 'copper-cable': 5 });
  const raised = await call({ cells: 3 });
  assert.deepEqual([raised.ok, raised.mended?.length], [true, 3], raised.reason);
  assert.deepEqual(await asks(), good);
});

test('from 45 tiles away, with substations only: it walks there, sets them and all five work', async () => {
  await inputs(1000);
  await truth(`local c = P.surface.find_entities_filtered{name = 'passive-provider-chest', position = {6.5, -9.5}, radius = 0.4}[1]
    c.remove_item{name = 'medium-electric-pole', count = 100} c.insert{name = 'substation', count = 5} P.force.recipes.substation.enabled = true P.teleport({50, 4}) return true`);
  assert.equal((await p.until(machines, (l) => l.every((m) => m.status === 'working'), 60_000, 1000)).held, true);
  const r = await call({ cells: 5 });
  assert.equal(r.ok, true, r.reason);
  assert.match(r.poles!.join(), /^substation /);
  const before = new Map((await machines()).map((m) => [`${m.x},${m.y}`, m.made]));
  const m = await p.until(machines, (l) => l.length === 5 && l.every((x) => x.made >= (before.get(`${x.x},${x.y}`) ?? 0) + 3), 120_000, 1000);
  assert.equal(m.held, true, JSON.stringify(m.value));
  assert.ok(m.value.every((x) => x.net));
});

test('shallows are passed over; a cell of dear parts asks for two quick crafts', async () => {
  const item = 'assembling-machine-3', shallows = ['oil-ocean-shallow', 'wetland-yumako'];
  await inputs(1000);
  await truth(`P.teleport({14, 6}) local t = {} for x = 12, 18 do for y = -6, 2 do t[#t + 1] = {name = x < 15 and '${shallows[0]}' or '${shallows[1]}', position = {x, y}} end end P.surface.set_tiles(t) return true`);
  await sleep(1500);
  for (const at of [{ x: 13.5, y: -4.5 }, { x: 16.5, y: -4.5 }]) {
    const dry = await call({ item, at, target: 0, dryRun: true });
    assert.match(dry.notes!.join(), /was not taken: 18 tiles there are water or the like/);
  }
  const r = await call({ item, at: { x: 13.5, y: -4.5 }, target: 0 });
  assert.equal(r.ok, true, r.reason);
  const [x, y] = String(r.cell!.at).split(', ').map(Number);
  const got = await truth(`local g = P.surface.find_entities_filtered{ghost_name = 'requester-chest', position = {${x! - 1}, ${y! + 3}}}[1] or P.surface.find_entities_filtered{name = 'requester-chest', position = {${x! - 1}, ${y! + 3}}}[1]
    local o = {} for i = 1, 2 do local f = g.get_logistic_sections().sections[1].get_slot(i) o[f.value.name] = f.min end
    return {asks = o, wet = P.surface.count_tiles_filtered{area = {{${x! - 1.45}, ${y! - 1.45}}, {${x! + 1.45}, ${y! + 4.45}}}, name = {'${shallows.join("', '")}'}}}`);
  assert.deepEqual(got, { asks: { 'speed-module': 8, 'assembling-machine-2': 4 }, wet: 0 });
});

test('no desync', async () => {
  await truth('game.force_crc() return true');
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(500)) assert.deepEqual(desyncLines().slice(0, 3), []);
  await p.self();
});
