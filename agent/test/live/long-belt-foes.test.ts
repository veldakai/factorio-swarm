// Live: long_belt on 220 tiles of bare ground. Biters that come up make it stop and go back along the belt; when they are gone the same call
// goes on. A nest that comes in sight beside the rest of the way is told, and the way goes round it.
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

const { p, truth, rcon } = await connect();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'longfoes-'));
const clear = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{force = 'enemy', position = {110, 0}, radius = 260}) do e.destroy() end return 1`);
after(async () => { await clear().catch(() => {}); await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const hands = guardHands(Object.assign(p, { looks: new Looks(p) }), { board: new Board(dir), agent: env.player, own: new Ownership(dir, env.player), mode: 'norm' });
const tool = guardTools(defaultTools(), new Board(dir), env.player).get('long_belt')!;
const input = { from_x: 0, from_y: 0, to_x: 220, to_y: 0, end_direction: 'any', dry_run: false, join: false, reason: '' };
const call = async (what: string) => {
  const t = Date.now(), r = (await callTool(tool, hands, input, { limitMs: tool.deadlineSeconds!(input) * 1000 })).result as any;
  console.log(`  ${what}: ${Math.round((Date.now() - t) / 1000)} s, ${JSON.stringify(r)}`);
  return r;
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Runs a fixture once this many belts stand. */
const once = async (belts: number, lua: string) => { while (await truth("return P.surface.count_entities_filtered{name = 'transport-belt'}") < belts) await wait(500); await truth(lua); };

await truth(`local s = P.surface
  s.request_to_generate_chunks({110, 0}, 7) s.force_generate_chunk_requests() P.force.chart(s, {{-100, -220}, {320, 220}})
  local tiles = {} for x = -40, 260 do for y = -130, 130 do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
  for _, e in ipairs(s.find_entities_filtered{area = {{-40, -130}, {261, 131}}}) do if e.type ~= 'character' then e.destroy() end end return 1`);
await clear();
await truth("for _, e in ipairs(P.surface.find_entities_filtered{type = {'transport-belt', 'underground-belt'}}) do e.destroy() end return 1");
await arena(truth, { x: 0, y: 3 });
await truth("P.character.get_inventory(defines.inventory.character_guns).insert{name = 'submachine-gun'} P.insert{name = 'firearm-magazine', count = 100} P.insert{name = 'transport-belt', count = 600} P.insert{name = 'underground-belt', count = 10} return 1");
await wait(2000);

test('biters: stopped, gone back along the belt, told; then finished round a new nest', async () => {
  void once(60, `for i = 0, 2 do P.surface.create_entity{name = 'small-biter', position = {P.position.x + 34, i * 4}, force = 'enemy'}.commandable.set_command{type = defines.command.stop, distraction = defines.distraction.none} end return 1`);
  const r = await call('biters 34 tiles ahead');
  assert.ok(!r.ok && /^stopped: 3 enemies within/.test(r.reason) && /went back \d+ tiles along the belt/.test(r.reason), JSON.stringify(r));
  assert.ok((await truth('return P.position')).x < 40);
  await clear();
  void once(90, `P.surface.create_entity{name = 'biter-spawner', position = {180, 20}, force = 'enemy'} return 1`);
  let s = await call('a nest beside the way');
  for (let n = 0; n < 4 && !s.finished && /^(stopped|not gone there): \d+ enem/.test(s.reason); n++) { // the nest sends its biters: somebody shoots them
    await truth("for _, e in ipairs(P.surface.find_entities_filtered{force = 'enemy', type = 'unit', position = {110, 0}, radius = 260}) do e.destroy() end return 1");
    s = await call('its biters are gone');
  }
  assert.ok(s.ok && s.finished, JSON.stringify(s));
  const near = await truth("local n = 1e9 for _, e in ipairs(P.surface.find_entities_filtered{name = 'transport-belt'}) do n = math.min(n, math.sqrt((e.position.x - 180) ^ 2 + (e.position.y - 20) ^ 2)) end return n");
  console.log(`  nearest belt to the nest: ${near.toFixed(1)} tiles, ${s.keeps_off_nests} said`);
  assert.ok(near >= 40);
});
