// Live: route_pipe lays about 125 tiles of pipe from a pumpjack to a refinery, round a lake and under a standing belt; crude arrives and
// petroleum comes out (compared with the server's truth). The same call again builds nothing.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { layPipe } from '../../src/routines/pipe-route.ts';
import { Looks } from '../../src/looks.ts';
import { Cancelled } from '../../src/cancel.ts';

const ctx = await connect();
const { p, truth } = ctx;
const hands = Object.assign(p, { looks: new Looks(p) });
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
await truth('return 1').catch(() => {}); // the first command on a fresh server only warns
const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));

test('a pumpjack is joined to a refinery over 125 tiles', async (t) => {
  const home = await arena(truth, { x: 0, y: 24 });
  const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
  await truth(`local s = P.surface
    s.request_to_generate_chunks({${o.x + 65}, ${o.y}}, 5) s.force_generate_chunk_requests()
    P.force.research_all_technologies()
    P.force.chart(s, {{${o.x - 80}, ${o.y - 100}}, {${o.x + 220}, ${o.y + 100}}})
    local tiles = {}
    for x = ${o.x - 10}, ${o.x + 140} do for y = ${o.y - 30}, ${o.y + 40} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    for _, e in ipairs(s.find_entities_filtered{area = {{${o.x - 10}, ${o.y - 30}}, {${o.x + 140}, ${o.y + 40}}}}) do if e.type ~= 'character' then e.destroy() end end
    tiles = {}
    for x = ${o.x + 50}, ${o.x + 68} do for y = ${o.y - 8}, ${o.y + 18} do tiles[#tiles + 1] = {name = 'water', position = {x, y}} end end s.set_tiles(tiles)
    for y = ${o.y - 29}, ${o.y + 39} do s.create_entity{name = 'transport-belt', position = {${o.x + 90.5}, y + 0.5}, direction = defines.direction.south, force = P.force} end
    s.create_entity{name = 'crude-oil', position = {${o.x + 3.5}, ${o.y + 0.5}}, amount = 3000000}
    s.create_entity{name = 'pumpjack', position = {${o.x + 3.5}, ${o.y + 0.5}}, direction = defines.direction.east, force = P.force}
    local r = s.create_entity{name = 'oil-refinery', position = {${o.x + 125.5}, ${o.y + 10.5}}, direction = defines.direction.east, force = P.force}
    r.set_recipe('basic-oil-processing')
    for _, x in ipairs{${o.x - 1}, ${o.x + 130}} do
      local y = x < ${o.x + 50} and ${o.y} or ${o.y + 10}
      s.create_entity{name = 'substation', position = {x, y}, force = P.force}
      s.create_entity{name = 'electric-energy-interface', position = {x, y - 4}, force = P.force}
    end
    P.insert{name = 'pipe', count = 100} P.insert{name = 'pipe-to-ground', count = 50}
    return true`);
  await settle(1500);
  const from = { x: o.x + 5.5, y: o.y + 1.5 }, to = { x: o.x + 122.5, y: o.y + 11.5 };
  const dry = await layPipe(hands, { from, to, dryRun: true });
  t.diagnostic('dry ' + JSON.stringify(dry));
  assert.ok(dry.ok && !dry.missing, JSON.stringify(dry));
  let r = await layPipe(hands, { from, to });
  for (let i = 0; i < 2 && !r.ok && r.next; i++) r = await layPipe(hands, { from, to });
  t.diagnostic(JSON.stringify(r));
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  assert.equal(r.from_end?.joined[0]?.name, 'pumpjack');
  assert.equal(r.to_end?.joined[0]?.name, 'oil-refinery');
  let out = 0;
  for (let i = 0; i < 60 && !out; i++) { await settle(1000); out = await truth(`local e = P.surface.find_entities_filtered{name = 'oil-refinery', area = {{${o.x + 123}, ${o.y + 8}}, {${o.x + 128}, ${o.y + 13}}}}[1] return e.products_finished`); }
  assert.ok(out > 0, 'the refinery made petroleum');
  const made = await truth(`local e = P.surface.find_entities_filtered{name = 'oil-refinery', area = {{${o.x + 123}, ${o.y + 8}}, {${o.x + 128}, ${o.y + 13}}}}[1] local f = e.get_fluid(2) return f and f.name or ''`);
  assert.equal(made, 'petroleum-gas');
  const again = await layPipe(hands, { from, to });
  assert.ok(again.ok && Object.keys(again.placed).length === 0, JSON.stringify(again));
  assert.equal(again.from_end?.fluid, 'crude-oil');
});

test('a line stopped half way goes on round a water pipe laid across it meanwhile', async (t) => {
  const home = await arena(truth, { x: 0, y: 24 });
  const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
  await truth(`local s = P.surface
    s.request_to_generate_chunks({${o.x + 65}, ${o.y}}, 5) s.force_generate_chunk_requests()
    P.force.research_all_technologies()
    P.force.chart(s, {{${o.x - 80}, ${o.y - 100}}, {${o.x + 220}, ${o.y + 100}}})
    local tiles = {}
    for x = ${o.x - 10}, ${o.x + 140} do for y = ${o.y - 30}, ${o.y + 40} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    for _, e in ipairs(s.find_entities_filtered{area = {{${o.x - 10}, ${o.y - 30}}, {${o.x + 140}, ${o.y + 40}}}}) do if e.type ~= 'character' then e.destroy() end end
    s.create_entity{name = 'crude-oil', position = {${o.x + 3.5}, ${o.y + 0.5}}, amount = 3000000}
    s.create_entity{name = 'pumpjack', position = {${o.x + 3.5}, ${o.y + 0.5}}, direction = defines.direction.east, force = P.force}
    s.create_entity{name = 'substation', position = {${o.x - 1}, ${o.y}}, force = P.force}
    s.create_entity{name = 'electric-energy-interface', position = {${o.x - 1}, ${o.y - 4}}, force = P.force}
    s.create_entity{name = 'storage-tank', position = {${o.x + 126.5}, ${o.y + 1.5}}, force = P.force}
    P.insert{name = 'pipe', count = 100} P.insert{name = 'pipe-to-ground', count = 50}
    return true`);
  await settle(1500);
  const from = { x: o.x + 5.5, y: o.y + 1.5 }, to = { x: o.x + 124.5, y: o.y };
  const count = () => truth(`return #P.surface.find_entities_filtered{name = {'pipe', 'pipe-to-ground'}, area = {{${o.x}, ${o.y - 30}}, {${o.x + 130}, ${o.y + 40}}}}`);
  const stop = new AbortController();
  const watch = setInterval(() => { void count().then((n: number) => { if (n >= 11) stop.abort(new Cancelled('chat')); }).catch(() => {}); }, 300);
  const first = await layPipe(hands, { from, to, signal: stop.signal }).finally(() => clearInterval(watch));
  t.diagnostic('first ' + JSON.stringify(first));
  assert.ok(first.ok && first.interrupted, JSON.stringify(first));
  // a teammate's water pipe across the remaining way, fed by an infinity pipe
  await truth(`local s = P.surface
    for y = ${o.y - 6}, ${o.y + 8} do s.create_entity{name = 'pipe', position = {${o.x + 90.5}, y + 0.5}, force = P.force} end
    local i = s.create_entity{name = 'infinity-pipe', position = {${o.x + 90.5}, ${o.y + 9.5}}, force = P.force}
    i.set_infinity_pipe_filter{name = 'water', percentage = 1}
    return true`);
  await settle(1500);
  let r = await layPipe(hands, { from, to });
  for (let i = 0; i < 3 && !r.ok && r.next; i++) r = await layPipe(hands, { from, to });
  t.diagnostic(JSON.stringify(r));
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  await settle(3000);
  const read = await truth(`local function f(x, y) local e = P.surface.find_entities_filtered{area = {{x + 0.1, y + 0.1}, {x + 0.9, y + 0.9}}, type = {'pipe', 'storage-tank', 'infinity-pipe'}}[1] local q = e and e.get_fluid(1) return q and q.name or '' end
    return f(${o.x + 126}, ${o.y + 1}) .. ',' .. f(${o.x + 90}, ${o.y - 6}) .. ',' .. f(${o.x + 5}, ${o.y + 1})`);
  t.diagnostic('fluids tank,water line,start: ' + read);
  assert.equal(read, 'crude-oil,water,crude-oil');
});

test('from an offshore pump with a boiler against the body, the pipe is laid from where the body stands', async (t) => {
  const home = await arena(truth, { x: 0, y: 24 });
  const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
  await truth(`local s = P.surface
    s.request_to_generate_chunks({${o.x - 30}, ${o.y + 70}}, 6) s.force_generate_chunk_requests()
    P.force.research_all_technologies()
    P.force.chart(s, {{${o.x - 150}, ${o.y - 60}}, {${o.x + 80}, ${o.y + 200}}})
    local tiles = {}
    for x = ${o.x - 90}, ${o.x + 20} do for y = ${o.y - 12}, ${o.y + 150} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    for _, e in ipairs(s.find_entities_filtered{area = {{${o.x - 90}, ${o.y - 12}}, {${o.x + 20}, ${o.y + 150}}}}) do if e.type ~= 'character' then e.destroy() end end
    tiles = {}
    for x = ${o.x - 9}, ${o.x - 1} do for y = ${o.y - 7}, ${o.y + 4} do tiles[#tiles + 1] = {name = 'water', position = {x, y}} end end s.set_tiles(tiles)
    s.create_entity{name = 'offshore-pump', position = {${o.x + 0.5}, ${o.y - 1.5}}, direction = defines.direction.north, force = P.force}
    s.create_entity{name = 'boiler', position = {${o.x + 3.5}, ${o.y - 2}}, force = P.force}
    s.create_entity{name = 'boiler', position = {${o.x + 6.5}, ${o.y - 2}}, force = P.force}
    P.teleport({${o.x + 3.3}, ${o.y - 0.8}})
    P.insert{name = 'pipe', count = 200} P.insert{name = 'pipe-to-ground', count = 60}
    return true`);
  await settle(1500);
  const from = { x: o.x + 0.5, y: o.y + 0.5 }, to = { x: o.x - 74.5, y: o.y + 138.5 };
  const count = () => truth(`return #P.surface.find_entities_filtered{name = {'pipe', 'pipe-to-ground'}, area = {{${o.x - 90}, ${o.y - 12}}, {${o.x + 20}, ${o.y + 150}}}}`);
  let r = await layPipe(hands, { from, to });
  t.diagnostic('first ' + JSON.stringify(r));
  assert.ok((await count()) > 0, 'the first call built something: ' + JSON.stringify(r));
  for (let i = 0; i < 2 && !r.ok && r.next; i++) { r = await layPipe(hands, { from, to }); t.diagnostic(JSON.stringify(r)); }
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  assert.equal(await count(), Object.values(r.needs!).reduce((a, b) => a + b, 0));
});

test('with the body walled in, what is in reach is built from there and the call says soon what is missing', async (t) => {
  const home = await arena(truth, { x: 0, y: 24 });
  const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
  await truth(`local s = P.surface
    s.request_to_generate_chunks({${o.x + 30}, ${o.y}}, 4) s.force_generate_chunk_requests()
    P.force.chart(s, {{${o.x - 60}, ${o.y - 60}}, {${o.x + 100}, ${o.y + 60}}})
    local tiles = {}
    for x = ${o.x - 10}, ${o.x + 70} do for y = ${o.y - 12}, ${o.y + 12} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    for _, e in ipairs(s.find_entities_filtered{area = {{${o.x - 10}, ${o.y - 12}}, {${o.x + 70}, ${o.y + 12}}}}) do if e.type ~= 'character' then e.destroy() end end
    P.teleport({${o.x + 3.5}, ${o.y - 0.5}})
    for x = ${o.x + 1}, ${o.x + 5} do for _, y in ipairs{${o.y - 2}, ${o.y + 1}} do s.create_entity{name = 'stone-wall', position = {x + 0.5, y + 0.5}, force = P.force} end end
    for y = ${o.y - 1}, ${o.y} do for _, x in ipairs{${o.x + 1}, ${o.x + 5}} do s.create_entity{name = 'stone-wall', position = {x + 0.5, y + 0.5}, force = P.force} end end
    P.insert{name = 'pipe', count = 100} P.insert{name = 'pipe-to-ground', count = 40}
    return true`);
  await settle(1500);
  const r = await layPipe(hands, { from: { x: o.x + 0.5, y: o.y + 4.5 }, to: { x: o.x + 60.5, y: o.y + 4.5 } });
  t.diagnostic(JSON.stringify(r));
  assert.ok(!r.ok && /parts stand, \d+ missing/.test(r.reason), JSON.stringify(r));
  assert.ok(Object.keys(r.placed).length > 0, 'what was in reach is built');
  assert.ok(r.seconds < 45, `ended after ${r.seconds} s`);
});
