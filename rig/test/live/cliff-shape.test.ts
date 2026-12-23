// Live: every cliff of Nauvis and Vulcanus in every orientation, and other slanted things, as the walk's two map reads see them,
// against the game's own answer to "does a character collide here".
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from './fixture.ts';
import { hits } from '../../src/boxes.ts';
import { obstacles } from '../../src/senses.ts';
import { BLOCK, readBlock } from '../../src/wayfind.ts';

const { p, rcon, truth } = await connect();
after(async () => { await truth(`P.teleport({0, 0}, 'nauvis') if game.surfaces['cliff-shape'] then game.delete_surface('cliff-shape') end return true`).catch(() => {}); p.close(); rcon.close(); });
const WAYS = ['west-to-east', 'north-to-south', 'east-to-west', 'south-to-north', 'west-to-north', 'north-to-east', 'east-to-south', 'south-to-west', 'west-to-south', 'north-to-west',
  'east-to-north', 'south-to-east', 'west-to-none', 'none-to-east', 'east-to-none', 'none-to-west', 'north-to-none', 'none-to-south', 'south-to-none', 'none-to-north'];
const STEP = 0.25, OFF = 0.03; // OFF: no sample exactly on an edge

test('the map reads agree with the game on every orientation', { timeout: 300_000 }, async () => {
  await truth(`if not game.surfaces['cliff-shape'] then
      local S = game.create_surface('cliff-shape', {width = 320, height = 320})
      S.request_to_generate_chunks({0, 0}, 5) S.force_generate_chunk_requests()
      for _, e in ipairs(S.find_entities()) do if e.type ~= 'character' then e.destroy() end end
      local t = {} for x = -96, 95 do for y = -96, 95 do t[#t + 1] = {name = 'grass-1', position = {x, y}} end end
      S.set_tiles(t)
      for _, e in ipairs(S.find_entities()) do if e.type ~= 'character' then e.destroy() end end
    end
    P.teleport({0, 90}, 'cliff-shape') P.force.chart(P.surface, {{-128, -128}, {127, 127}}) return true`);
  const at = await p.until(() => p.self(), (s) => Math.abs(s.position.y - 90) < 1, 20000, 200);
  assert.ok(at.held, 'the client did not follow');
  const read = readBlock(p.bridge, p.name);
  const things = [...['cliff', 'cliff-vulcanus', 'crater-cliff'].flatMap((n) => WAYS.map((w) => ({ label: `${n} ${w}`, lua: `{name = '${n}', position = AT, cliff_orientation = '${w}'}` }))),
    { label: 'flamethrower-turret northeast', lua: `{name = 'flamethrower-turret', position = AT, direction = 2, force = P.force}` },
    { label: 'railgun-turret northeast', lua: `{name = 'railgun-turret', position = AT, direction = 2, force = P.force}` },
    { label: 'car', lua: `{name = 'car', position = AT, orientation = 0.1, force = P.force}`, parked: true }];
  // all of them at once on a grid 16 tiles apart
  const spots = things.map((t, i) => ({ ...t, x: -56 + 16 * (i % 8), y: -56 + 16 * Math.floor(i / 8) }));
  const made: boolean[] = await truth(`local o = {} for _, e in ipairs(P.surface.find_entities_filtered{area = {{-96, -96}, {96, 80}}}) do if e.type ~= 'character' then e.destroy() end end
    ${spots.map((s) => `o[#o + 1] = P.surface.create_entity${s.lua.replace('AT', `{${s.x}, ${s.y}}`)} ~= nil`).join(' ')} return o`);
  assert.ok(made.every(Boolean), 'not all could be placed');
  await new Promise((r) => setTimeout(r, 3000));
  const n = Math.round(14 / STEP), blocks = new Map<string, string>();
  let samples = 0, wrong = 0, tiles = 0, off = 0;
  for (const s of spots) {
    const x0 = s.x - 7, y0 = s.y - 7;
    const real: string = await truth(`local o = {} for j = 0, ${n - 1} do for i = 0, ${n - 1} do
      o[#o + 1] = P.surface.entity_prototype_collides('character', {${x0 + OFF} + i * ${STEP}, ${y0 + OFF} + j * ${STEP}}, false) and '1' or '0' end end return table.concat(o)`);
    const { boxes } = await obstacles(p.bridge, p.name, s, 7.9);
    let bad = 0;
    for (let k = 0; k < n * n; k++) {
      const q = { x: x0 + OFF + (k % n) * STEP, y: y0 + OFF + Math.floor(k / n) * STEP };
      if (boxes.some((b) => hits(b, q, 0.19921875)) !== (real[k] === '1')) bad++;
    }
    samples += n * n; wrong += bad;
    assert.ok(bad <= 3, `${s.label}: ${bad} of ${n * n} spots differ`); // the game keeps positions in 1/256 tile
    if ('parked' in s) continue; // the long way ignores cars: they drive off
    const middle: string = await truth(`local o = {} for j = 0, 13 do for i = 0, 13 do
      o[#o + 1] = P.surface.entity_prototype_collides('character', {${x0 + 0.5} + i, ${y0 + 0.5} + j}, false) and '1' or '0' end end return table.concat(o)`);
    for (let k = 0; k < 14 * 14; k++) {
      const x = x0 + (k % 14), y = y0 + Math.floor(k / 14), bx = Math.floor(x / BLOCK), by = Math.floor(y / BLOCK), id = `${bx},${by}`;
      if (!blocks.has(id)) blocks.set(id, await read(bx, by));
      tiles++;
      if (blocks.get(id)![(y - by * BLOCK) * BLOCK + x - bx * BLOCK] !== middle[k]) { off++; console.log(`${s.label}: tile ${x - s.x},${y - s.y} the game says ${middle[k]}`); }
    }
  }
  console.log(`${spots.length} things: ${wrong} of ${samples} spots and ${off} of ${tiles} tiles differ`);
  assert.ok(off <= 6, `${off} tiles differ`);
});
