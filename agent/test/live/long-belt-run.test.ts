// Live: one whole long belt from the first tile to the last through both guards, over natural ground, as an agent without help does it: every
// answer of the tool is followed (wait, call again) and nothing is set right from outside. On the way an order comes in, and ten medium
// biters attack when half of it stands. Then coal put on the first tile arrives on the last. Prints a line for each call. About 20 minutes.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena, env } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { useNests } from '../../src/losses-nests.ts';
import { callTool } from '../../src/loop.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools } from '../../src/tools.ts';

const FAR = Number(process.env.LBT_TILES ?? 600), HIGH = 288, BITERS = Number(process.env.LBT_BITERS ?? 10);
const { p, truth, rcon } = await connect();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'longrun-'));
after(async () => { await truth('game.speed = 1 return 1').catch(() => {}); await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const looks = new Looks(p), board = new Board(dir);
useNests(looks.memory as Memory, board, env.player);
const hands = guardHands(Object.assign(p, { looks }), { board, agent: env.player, own: new Ownership(dir, env.player), mode: 'norm' });
const tool = guardTools(defaultTools(), board, env.player).get('long_belt')!;

await arena(truth, { x: 0, y: 0 });
await truth(`for _, e in ipairs(P.surface.find_entities_filtered{type = {'transport-belt', 'underground-belt'}}) do e.destroy() end
  for _, e in ipairs(P.surface.find_entities_filtered{name = {'medium-biter', 'character-corpse'}}) do e.destroy() end return 1`); // of an earlier run
for (let x = -96; x <= FAR + 128; x += 128) await truth(`local s = P.surface
  for cx = ${x / 32}, ${x / 32 + 3} do for cy = ${-HIGH / 32}, ${HIGH / 32 - 1} do s.request_to_generate_chunks({cx * 32 + 16, cy * 32 + 16}, 0) end end s.force_generate_chunk_requests()
  P.force.chart(s, {{${x}, ${-HIGH}}, {${x + 127}, ${HIGH - 1}}}) return 1`);
/** Two free ends FAR tiles apart, 80 tiles from every nest, with the most water between them. */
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
assert.ok(land.best, 'no two free ends on this map');
const A = { x: 20, y: land.best.y as number }, B = { x: 20 + FAR, y: land.best.y as number };
/** What an agent sent out there carries. */
const kit = () => truth(`local c = P.character c.clear_items_inside()
  c.get_inventory(defines.inventory.character_guns).insert{name = 'submachine-gun'} c.get_inventory(defines.inventory.character_ammo).insert{name = 'piercing-rounds-magazine', count = 10}
  c.get_inventory(defines.inventory.character_armor).insert{name = 'heavy-armor'}
  P.insert{name = 'piercing-rounds-magazine', count = 90} P.insert{name = 'transport-belt', count = 1400} P.insert{name = 'underground-belt', count = 60} return 1`);
await kit();
await truth(`P.teleport(P.surface.find_non_colliding_position('character', {${A.x}, ${A.y + 4}}, 20, 0.5)) return 1`);
await wait(3000);
const input = (dry_run: boolean) => ({ from_x: A.x, from_y: A.y, to_x: B.x, to_y: B.y, end_direction: 'any', dry_run, join: false, reason: '' });
const began = Date.now(), clock = () => Math.round((Date.now() - began) / 1000);
let ordered = false;
const call = async (what: string, dry = false) => {
  const t = Date.now(), r = (await callTool(tool, hands, input(dry), { limitMs: tool.deadlineSeconds!(input(dry)) * 1000, ordered: async () => (ordered ? 'an order' : undefined) })).result as any;
  const me = await truth('return {x = P.position.x, y = P.position.y, health = P.character and P.character.health}');
  console.log(`  [${clock()} s] ${what}: ${Math.round((Date.now() - t) / 1000)} s, body ${JSON.stringify(me)}, ${JSON.stringify(r)}`);
  return r;
};
const standing = () => truth(`return P.surface.count_entities_filtered{type = {'transport-belt', 'underground-belt'}}`);
/** What the wave does, half a minute long: body, health, how many are left and how near. */
const follow = async () => {
  const seen: string[] = [];
  for (const t0 = Date.now(); Date.now() - t0 < 40_000; await wait(700)) seen.push(`${((Date.now() - t0) / 1000).toFixed(0)}s ${await truth(`local n, near = 0, 999
    for _, e in ipairs(P.surface.find_entities_filtered{name = 'medium-biter'}) do n = n + 1 near = math.min(near, math.sqrt((e.position.x - P.position.x) ^ 2 + (e.position.y - P.position.y) ^ 2)) end
    return math.floor(P.position.x) .. ',' .. math.floor(P.position.y) .. ' hp ' .. (P.character and math.floor(P.character.health) or 'dead') .. ' ' .. n .. ' at ' .. math.floor(near)`)}`);
  console.log(`  the wave: ${seen.join(' | ')}`);
};
/** Runs once so many parts stand. */
const once = async (parts: number, f: () => Promise<unknown>) => { while (await standing() < parts) await wait(1000); console.log(`  [${clock()} s] ${parts} parts stand: ${JSON.stringify(await f())}`); };

test(`${FAR} tiles from start to finish: an order, ${BITERS} medium biters, coal to the end`, async () => {
  console.log(`  from ${A.x},${A.y} to ${B.x},${B.y}, ${land.best.wet} tiles of water on the straight line, ${land.nests} spawners on the strip`);
  const dry = await call('dry run', true);
  assert.ok(dry.ok && !dry.missing && await standing() === 0, JSON.stringify(dry));
  void once(Number(process.env.LBT_ORDER_AT ?? 150), async () => { ordered = true; return 'an order'; }).catch(() => {});
  // as a wave comes: from 110 tiles off to the place where the body is then, at whatever is there
  void once(Number(process.env.LBT_BITERS_AT ?? 300), () => truth(`local s, out = P.surface, 0
    for i = 1, ${BITERS} do
      local at = s.find_non_colliding_position('medium-biter', {P.position.x + 110, P.position.y - 20 + 4 * i}, 40, 0.5)
      if at then s.create_entity{name = 'medium-biter', position = at, force = 'enemy'}.commandable.set_command{type = defines.command.attack_area, destination = P.position, radius = 20, distraction = defines.distraction.by_enemy} out = out + 1 end
    end
    return {medium_biters = out, health = P.character.health}`)).then(follow).catch(() => {});
  let r: any, deaths = 0;
  for (let n = 1; n <= 20; n++) {
    r = await call(`call ${n}`);
    if (r.finished) break;
    ordered = false;
    if (!(await truth('return P.character ~= nil'))) {
      deaths++;
      await truth('P.ticks_to_respawn = 60 return 1').catch(() => {});
      await wait(5000);
      assert.ok((await p.ready()).ok);
      await kit(); // a new body fetches its things: not a part of the belt is touched
    } else if (!r.ok) await wait(/wait/.test(r.next ?? '') || /health/.test(r.reason) ? 30_000 : 2000);
  }
  assert.ok(r.ok && r.finished, JSON.stringify(r));
  console.log(`  ${clock()} s in all, ${deaths} deaths, biters left: ${await truth(`return P.surface.count_entities_filtered{name = 'medium-biter', position = P.position, radius = 200}`)}`);
  assert.equal(await standing(), r.parts_standing, 'no belt stands beside the run');
  await truth(`P.surface.find_entity('transport-belt', {${A.x + 0.5}, ${A.y + 0.5}}).get_transport_line(1).insert_at_back{name = 'coal'} game.speed = 5 return 1`);
  let there = 0;
  const tick = await truth('return game.tick');
  for (let i = 0; i < 300 && !there; i++) { await wait(1000); there = await truth(`return P.surface.find_entity('transport-belt', {${B.x + 0.5}, ${B.y + 0.5}}).get_item_count('coal')`); }
  console.log(`  coal on the last tile: ${there}, after ${Math.round(((await truth('return game.tick')) - tick) / 60)} s of the game`);
  assert.equal(there, 1);
});
