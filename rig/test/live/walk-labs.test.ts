// Live: a walk out of rows of labs with inserters in the one-tile gaps, then a building put down beside belts and
// machines from out of reach.
import '../../src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena, close } from './fixture.ts';
import { findWay, readBlock } from '../../src/wayfind.ts';

const { p, rcon, truth } = await connect();
const AREA = '{{-140, 60}, {200, 160}}';
const clean = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{area = ${AREA}}) do if e.type ~= 'character' then e.destroy() end end return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });

test('rows of labs with inserters in the gaps: the way goes between them and is walked', { timeout: 240_000 }, async () => {
  await arena(truth);
  await truth(`local s = P.surface
    s.request_to_generate_chunks({30, 110}, 7); s.force_generate_chunk_requests()
    P.force.chart(s, {{-192, 32}, {256, 192}})
    local tiles = {}
    for x = -140, 199 do for y = 60, 159 do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end
    s.set_tiles(tiles)
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}}) do if e.type ~= 'character' then e.destroy() end end
    local put = function(name, x, y) s.create_entity{name = name, position = {x, y}, force = P.force} end
    for x = -126.5, 186, 4 do for y = 104.5, 121, 4 do
      put('lab', x, y); put('inserter', x + 2, y); put('inserter', x, y + 2)
    end end
    P.teleport({31.5, 124.5})
    return true`);
  await new Promise((r) => setTimeout(r, 3000)); // the client catches up and the map is charted
  const way = await findWay(readBlock(p.bridge, p.name), { x: 31.5, y: 124.5 }, { x: 31, y: 100 }, 5);
  assert.ok(way.ok, JSON.stringify(way).slice(0, 300));
  assert.ok(way.points.every((q) => Math.abs(q.x - 31) < 10), `between the labs, not round them: ${JSON.stringify(way.points)}`);
  const t0 = Date.now();
  const r = await p.walkTo({ x: 31, y: 100 }, 5);
  console.log('walk', JSON.stringify(r), Date.now() - t0, 'ms');
  assert.equal(r.ok, true);
  assert.ok(close((await p.self()).position, { x: 31, y: 100 }, 6));
});

test('a furnace placed beside belts and machines from out of reach', { timeout: 120_000 }, async () => {
  await truth(`local s = P.surface
    for x = 20.5, 40.5 do s.create_entity{name = 'transport-belt', position = {x, 90.5}, direction = defines.direction.east, force = P.force} end
    for x = 22, 40, 4 do s.create_entity{name = 'assembling-machine-1', position = {x + 0.5, 87.5}, force = P.force} end
    P.get_main_inventory().insert{name = 'stone-furnace', count = 1}
    return true`);
  await new Promise((r) => setTimeout(r, 1000));
  const r = await p.place('stone-furnace', { x: 27, y: 92 });
  console.log('place', JSON.stringify(r));
  assert.equal(r.ok, true);
});
