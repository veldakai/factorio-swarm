// Live: long_belt through both guards over the real Player: about 1000 tiles of natural ground with a lake on the straight way, nests left as
// the map has them. An order stops it once, a death once; it goes on by looking. Then coal put on the first tile arrives on the last one,
// and holes made in the belt are mended. Prints a line for each call. Takes about 20 minutes.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena, env } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools } from '../../src/tools.ts';

const FAR = Number(process.env.LBT_TILES ?? 1000), HIGH = 288;
const { p, truth, rcon } = await connect();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'longlive-'));
after(async () => { await truth('game.speed = 1 return 1').catch(() => {}); await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const own = new Ownership(dir, env.player);
let chat = false;
/** A fresh pair of hands and tool: nothing is remembered from the call before. */
const fresh = () => ({ hands: guardHands(Object.assign(p, { looks: new Looks(p) }), { board: new Board(dir), agent: env.player, own, mode: 'norm' }),
  tool: guardTools(defaultTools({ interrupted: async () => chat }), new Board(dir), env.player).get('long_belt')! });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** LBT_ON=-90: goes on with the belt an earlier run left standing on that row, without the dry run, the order and the death. */
const ON = process.env.LBT_ON !== undefined;
await arena(truth, { x: 0, y: 0 });
if (!ON) await truth(`for _, e in ipairs(P.surface.find_entities_filtered{type = {'transport-belt', 'underground-belt'}}) do e.destroy() end return 1`); // of an earlier run
for (let x = -96; x <= FAR + 128; x += 128) await truth(`local s = P.surface
  for cx = ${x / 32}, ${x / 32 + 3} do for cy = ${-HIGH / 32}, ${HIGH / 32 - 1} do s.request_to_generate_chunks({cx * 32 + 16, cy * 32 + 16}, 0) end end s.force_generate_chunk_requests()
  P.force.chart(s, {{${x}, ${-HIGH}}, {${x + 127}, ${HIGH - 1}}}) return 1`);
/** Two free ends FAR tiles apart with the most water on the straight line between them, 80 tiles from every nest. */
const land = await truth(`local s, best = P.surface, nil
  local function free(x, y) return s.can_place_entity{name = 'stone-furnace', position = {x, y}} and s.count_entities_filtered{position = {x, y}, radius = 80, type = {'unit-spawner', 'turret'}, force = 'enemy'} == 0 end
  for y = -120, 120, 6 do
    if free(20, y) and free(20 + ${FAR}, y) then
      local wet = 0
      for x = 21, 19 + ${FAR} do if s.get_tile(x, y).collides_with('player') then wet = wet + 1 end end
      if not best or wet > best.wet then best = {y = y, wet = wet} end
    end
  end
  return {best = best, nests = s.count_entities_filtered{area = {{-96, ${-HIGH}}, {${FAR + 128}, ${HIGH}}}, type = 'unit-spawner'}}`);
assert.ok(ON || land.best?.wet > 5, `no lake on the way on this map: ${JSON.stringify(land)}`);
const row = ON ? Number(process.env.LBT_ON) : land.best.y, A = { x: 20, y: row }, B = { x: 20 + FAR, y: row };
const kit = () => truth(`P.character.get_inventory(defines.inventory.character_guns).insert{name = 'submachine-gun'} P.insert{name = 'firearm-magazine', count = 100} P.insert{name = 'transport-belt', count = 1800} P.insert{name = 'underground-belt', count = 60} return 1`);
await kit();
await truth(`P.teleport(P.surface.find_non_colliding_position('character', {${A.x}, ${A.y + 4}}, 20, 0.5)) return 1`);
await wait(3000);
const input = (dry_run: boolean) => ({ from_x: A.x, from_y: A.y, to_x: B.x, to_y: B.y, end_direction: 'any', dry_run, join: false, reason: '' });
const call = async (what: string, dry = false) => {
  const { hands, tool } = fresh(), t = Date.now(), r = (await callTool(tool, hands, input(dry), { limitMs: tool.deadlineSeconds!(input(dry)) * 1000 })).result as any;
  console.log(`  ${what}: ${Math.round((Date.now() - t) / 1000)} s, ${JSON.stringify(r)}`);
  return r;
};
const standing = () => truth(`return P.surface.count_entities_filtered{type = {'transport-belt', 'underground-belt'}}`);

test(`${FAR} tiles with a lake on the way: dry run, an order, a death, finished; coal runs through; holes are mended`, async () => {
  console.log(`  from ${A.x},${A.y} to ${B.x},${B.y}, ${ON ? '?' : land.best.wet} tiles of water on the straight line, ${land.nests} spawners on the strip`);
  if (!ON) {
  const dry = await call('dry run', true);
  assert.ok(dry.ok && dry.tiles >= FAR && !dry.missing && await standing() === 0, JSON.stringify(dry));
  setTimeout(() => { chat = true; }, 60_000);
  const first = await call('stopped by an order after 60 s');
  chat = false;
  assert.ok(first.ok && first.interrupted === 'chat' && first.parts_standing > 20);
  setTimeout(() => void truth('P.character.die() return 1'), 60_000);
  const second = await call('killed after 60 s');
  assert.ok(second.ok && second.interrupted === 'died' && await standing() > first.parts_standing);
  await truth('P.ticks_to_respawn = 60 return 1').catch(() => {});
  await wait(5000);
  assert.ok((await p.ready()).ok);
  }
  await kit();
  let r: any;
  for (let n = 1; n <= 8; n++) { r = await call(`goes on, call ${n}`); if (r.finished || !r.ok) break; }
  assert.ok(r.ok && r.finished, JSON.stringify(r));
  assert.equal(await standing(), r.parts_standing, 'no belt stands beside the run');

  const coal = async () => {
    await truth(`for _, e in ipairs(P.surface.find_entities_filtered{type = {'transport-belt', 'underground-belt'}}) do for i = 1, e.get_max_transport_line_index() do e.get_transport_line(i).clear() end end
      P.surface.find_entity('transport-belt', {${A.x + 0.5}, ${A.y + 0.5}}).get_transport_line(1).insert_at_back{name = 'coal'} game.speed = 5 return 1`);
    let there = 0;
    const tick = await truth('return game.tick');
    for (let i = 0; i < 300 && !there; i++) { await wait(1000); there = await truth(`return P.surface.find_entity('transport-belt', {${B.x + 0.5}, ${B.y + 0.5}}).get_item_count('coal')`); }
    console.log(`  coal on the last tile: ${there}, after ${Math.round(((await truth('return game.tick')) - tick) / 60)} s of the game`);
    await truth('game.speed = 1 return 1');
    return there;
  };
  assert.equal(await coal(), 1, 'the coal arrives on the last tile');
  const gone = await truth(`local n, all = 0, P.surface.find_entities_filtered{type = {'transport-belt', 'underground-belt'}} for i = math.floor(#all / 3), #all, math.floor(#all / 3) do all[i].destroy() n = n + 1 end return n`);
  await wait(1000);
  const mended = await call(`${gone} holes`);
  assert.ok(mended.ok && mended.finished, JSON.stringify(mended));
  assert.equal(await standing(), mended.parts_standing);
});
