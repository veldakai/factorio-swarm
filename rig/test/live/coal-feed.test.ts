// Live: build_coal_feed from a bag of parts to two boilers in a row that nobody touches again. The coal lies 52 tiles from the boilers, behind a
// lake and a standing belt. First what is missing, then the build, then 30 game minutes untouched (game.speed raised by the operator)
// while the engines carry 1.5 MW: the boilers never run out and the engines run (RCON). Then a hole in the belt: the answer names it.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { buildCoalFeed } from '../../src/routines/coal-feed.ts';
import { Looks } from '../../src/looks.ts';

const SPEED = Number(process.env.FSWARM_FEED_SPEED ?? 5), MINUTES = 30;
const ctx = await connect();
const { p, truth } = ctx;
const looks = new Looks(p);
const hands = Object.assign(p, { looks });
after(async () => {
  await truth('game.speed = 1 return true').catch(() => {});
  await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close();
});
const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));

await truth('return 1').catch(() => {}); // the first command on a fresh server only warns
const home = await arena(truth, { x: 0, y: 24 });
const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
const B = [{ x: o.x + 8.5, y: o.y - 6 }, { x: o.x + 11.5, y: o.y - 6 }];
await truth(`local s = P.surface P.force.friendly_fire = false s.peaceful_mode = true
  s.request_to_generate_chunks({${o.x + 40}, ${o.y}}, 4) s.force_generate_chunk_requests()
  P.force.chart(s, {{${o.x - 40}, ${o.y - 70}}, {${o.x + 130}, ${o.y + 70}}})
  for _, e in ipairs(s.find_entities_filtered{area = {{${o.x - 25}, ${o.y - 45}}, {${o.x + 100}, ${o.y + 45}}}}) do if e.type ~= 'character' then e.destroy() end end
  local tiles = {}
  for x = ${o.x - 25}, ${o.x + 100} do for y = ${o.y - 45}, ${o.y + 45} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
  tiles = {} for x = ${o.x + 26}, ${o.x + 33} do for y = ${o.y - 20}, ${o.y + 12} do tiles[#tiles + 1] = {name = 'water', position = {x, y}} end end s.set_tiles(tiles)
  for y = ${o.y - 44}, ${o.y + 44} do s.create_entity{name = 'transport-belt', position = {${o.x + 45.5}, y + 0.5}, direction = defines.direction.north, force = P.force} end
  for x = -9, 9 do for y = -9, 9 do if x * x + y * y <= 81 then s.create_entity{name = 'coal', position = {${o.x + 72.5} + x, ${o.y - 5.5} + y}, amount = 1000} end end end
  local function mk(n, x, y, d) return s.create_entity{name = n, position = {x, y}, direction = d, force = P.force} end
  for _, b in ipairs{{${B[0].x}, ${B[0].y}}, {${B[1].x}, ${B[1].y}}} do mk('boiler', b[1], b[2], 0) mk('steam-engine', b[1], b[2] - 3.5, 0) end
  mk('infinity-pipe', ${B[0].x} - 2, ${B[0].y} + 0.5).set_infinity_pipe_filter{name = 'water', percentage = 1}
  mk('substation', ${B[1].x} + 3.5, ${B[1].y} - 4)
  local load = mk('electric-energy-interface', ${B[1].x} + 6.5, ${B[1].y} - 4)
  load.power_production = 0 load.power_usage = 1500000 / 60 load.electric_buffer_size = 100000
  return true`);
await settle(1500);
type Plant = { boilers: number[]; engines: string[]; tick: number; drills: number[]; made: number };
const plant = (): Promise<Plant> => truth(`local s, A = P.surface, {{${o.x - 25}, ${o.y - 45}}, {${o.x + 100}, ${o.y + 45}}} local r = {boilers = {}, engines = {}, drills = {}, tick = game.tick, made = P.force.get_item_production_statistics(s).get_input_count('coal')}
  local names = {} for k, v in pairs(defines.entity_status) do names[v] = k end
  for _, e in ipairs(s.find_entities_filtered{name = 'boiler', force = P.force, area = A}) do r.boilers[#r.boilers + 1] = e.get_fuel_inventory().get_item_count('coal') end
  for _, e in ipairs(s.find_entities_filtered{name = 'steam-engine', force = P.force, area = A}) do r.engines[#r.engines + 1] = names[e.status] end
  for _, e in ipairs(s.find_entities_filtered{name = 'burner-mining-drill', force = P.force, area = A}) do r.drills[#r.drills + 1] = e.get_fuel_inventory().get_item_count('coal') end
  return r`);

test('an empty bag gets the bill; the parts make a feed that runs 30 game minutes untouched', { timeout: 1_500_000 }, async (t) => {
  const bill = await buildCoalFeed(hands, { boiler: B[0], drills: 5 });
  assert.ok(!bill.ok && /^not started: the bag is short of/.test(bill.reason), JSON.stringify(bill));
  assert.deepEqual([bill.missing, bill.placed], [bill.needs, {}]);
  assert.deepEqual([bill.needs!['burner-mining-drill'], bill.needs!['burner-inserter'], bill.boilers!.length], [5, 7, 2]);
  t.diagnostic('bill: ' + JSON.stringify(bill.needs));
  await truth(`${Object.entries(bill.needs!).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')} return true`);
  await settle();

  let r = await buildCoalFeed(hands, { boiler: B[0], drills: 5 });
  for (let i = 0; i < 2 && r.ok && r.next; i++) { t.diagnostic(`${r.next} (${r.seconds} s)`); r = await buildCoalFeed(hands, { boiler: B[0], drills: 5 }); }
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  t.diagnostic(`built in ${r.seconds} s: ${r.beltTiles} belt tiles, ${r.undergrounds} underground pairs, coal at ${JSON.stringify(r.coalAt)}, by hand ${JSON.stringify(r.fuelled)}`);
  assert.ok(Math.hypot(r.coalAt!.x - B[0].x, r.coalAt!.y - B[0].y) >= 40);

  const start = await plant();
  await truth(`game.speed = ${SPEED} return true`);
  const rows: string[] = [];
  for (let min = 1; min <= MINUTES; min++) {
    let s: Plant;
    do { await settle(1000); s = await plant(); } while (s.tick < start.tick + min * 3600);
    rows.push(`${min}: boilers ${s.boilers} drills ${s.drills}`);
    assert.ok(s.boilers.length === 2 && s.boilers.every((n) => n > 0), `minute ${min}: a boiler is empty: ${JSON.stringify(s)}`);
    assert.ok(s.engines.length === 2 && s.engines.every((e) => e === 'working'), `minute ${min}: ${JSON.stringify(s)}`);
    assert.ok(s.drills.every((n) => n > 0) , `minute ${min}: a drill is out of fuel: ${JSON.stringify(s)}`);
  }
  await truth('game.speed = 1 return true');
  const end = await plant();
  t.diagnostic(`${MINUTES} min untouched, coal dug ${end.made - start.made}; ${rows.filter((_, i) => i % 5 === 4).join(' | ')}`);
  await settle(3000);
});

test('again: nothing is built; a belt taken out and no belt in the bag: the bill says one belt', { timeout: 400_000 }, async (t) => {
  await truth('P.get_main_inventory().clear() return true');
  await settle();
  const again = await buildCoalFeed(hands, { boiler: B[0], drills: 5 });
  assert.ok(again.ok && !again.next && Object.keys(again.placed).length === 0, JSON.stringify(again));
  t.diagnostic(`second call ${again.seconds} s`);
  await truth(`local n = 0 for _, e in ipairs(P.surface.find_entities_filtered{name = 'transport-belt', force = P.force, area = {{${o.x + 14}, ${o.y - 45}}, {${o.x + 24}, ${o.y + 45}}}}) do if n == 0 then e.destroy() n = 1 end end return n`);
  await settle();
  const hole = await buildCoalFeed(hands, { boiler: B[0], drills: 5 });
  assert.ok(!hole.ok, JSON.stringify(hole));
  assert.deepEqual(hole.missing, { 'transport-belt': 1 });
  await truth("P.insert{name = 'transport-belt'} return true");
  await settle();
  const mended = await buildCoalFeed(hands, { boiler: B[0], drills: 5 });
  assert.ok(mended.ok && !mended.next, JSON.stringify(mended));
  assert.deepEqual(mended.placed, { 'transport-belt': 1 });
});

test('all coal gone from drills, belts and boilers: the answer names the drills without fuel, the next call starts them again', { timeout: 700_000 }, async (t) => {
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{force = P.force}) do
      if e.type == 'transport-belt' or e.type == 'underground-belt' then for l = 1, e.get_max_transport_line_index() do e.get_transport_line(l).clear() end end
      if e.name == 'boiler' or e.name == 'burner-mining-drill' or e.name == 'burner-inserter' then e.get_fuel_inventory().clear() e.burner.remaining_burning_fuel = 0 if e.type == 'inserter' then e.held_stack.clear() end end
    end P.get_main_inventory().clear() P.insert{name = 'coal', count = 25} return true`);
  await settle();
  const dead = await buildCoalFeed(hands, { boiler: B[0], drills: 5 });
  assert.ok(!dead.ok, JSON.stringify(dead));
  t.diagnostic(`${dead.seconds} s: ${dead.broken}`);
  assert.match(dead.broken!, /^no drill works: no_fuel/);
  const back = await buildCoalFeed(hands, { boiler: B[0], drills: 5 });
  assert.ok(back.ok && !back.next, JSON.stringify(back));
  t.diagnostic(`started again in ${back.seconds} s, by hand ${JSON.stringify(back.fuelled)}`);
  assert.deepEqual(back.fuelled, { 'burner-mining-drill': 15, 'burner-inserter': 7 });
});
