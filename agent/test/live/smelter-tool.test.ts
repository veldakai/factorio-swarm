// Live: the build_smelter tool through the tool guard and the guarded hands over the real Player: a column whose coal belt is empty is
// built and the coal link is named; with coal on the belt the same call builds nothing and sees it run. The furnaces it built are not
// remembered as burners to fuel by hand.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { rememberedBurners } from '../../../rig/src/routines/refuel.ts';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, truth, rcon } = await connect();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smelterlive-'));
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const own = new Ownership(dir, 'a1'), looks = new Looks(p);
const hands = guardHands(Object.assign(p, { looks }), { board: new Board(dir), agent: 'a1', own, mode: 'norm' });
const tool = guardTools(defaultTools(), new Board(dir), 'a1').get('build_smelter')!;
const at = (s: string) => { const [x, y] = s.split(', ').map(Number); return { x, y }; };
const O = { x: 400, y: 200 };
await truth(`local s = P.surface s.peaceful_mode = true s.request_to_generate_chunks({${O.x}, ${O.y}}, 3) s.force_generate_chunk_requests()
  local box = {{${O.x - 45}, ${O.y - 45}}, {${O.x + 45}, ${O.y + 45}}}
  P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
  local tiles = {} for x = ${O.x - 45}, ${O.x + 45} do for y = ${O.y - 45}, ${O.y + 45} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
  for _, e in ipairs(s.find_entities_filtered{area = box}) do if e.valid and e.type ~= 'character' then e.destroy() end end
  P.teleport({${O.x}, ${O.y}}) P.force.chart(s, box)
  for name, n in pairs{['stone-furnace'] = 4, ['burner-inserter'] = 12, ['transport-belt'] = 60, ['wooden-chest'] = 2} do P.insert{name = name, count = n} end
  for _, b in ipairs{{'iron-ore', 0.5}, {'coal', 12.5}} do
    for k = 0, 3 do s.create_entity{name = 'transport-belt', position = {${O.x} + b[2], ${O.y} - 8.5 - k}, direction = 8, force = P.force} end
    s.create_entity{name = 'loader', position = {${O.x} + b[2], ${O.y} - 13}, direction = 8, type = 'output', force = P.force}
    local c = s.create_entity{name = 'infinity-chest', position = {${O.x} + b[2], ${O.y} - 14.5}, force = P.force}
    if b[1] ~= 'coal' then c.set_infinity_container_filter(1, {name = b[1], count = 200, mode = 'at-least'}) end
  end return true`);
await new Promise((r) => setTimeout(r, 1500));

test('through both guards: built, the missing coal named; with coal the same call only looks and sees it run', async (t) => {
  const input = { ore_x: O.x + 0.5, ore_y: O.y - 8.5, ore_direction: 'south', coal_x: O.x + 12.5, coal_y: O.y - 8.5, coal_direction: 'south', furnaces: 4, inserters: 'auto', plates_to: 'chest', to_x: 0, to_y: 0, dry_run: false, reason: '' };
  const dry = await tool.run(hands, { ...input, dry_run: true }) as any;
  assert.ok(dry.ok && !dry.missing && dry.needs['stone-furnace'] === 4, JSON.stringify(dry));
  const r = await tool.run(hands, input) as any;
  t.diagnostic(JSON.stringify(r));
  assert.ok(r.ok && r.placed['stone-furnace'] === 4 && r.running, JSON.stringify(r));
  assert.deepEqual(r.feed_belt, dry.feed_belt);
  assert.deepEqual(r.running, { ore: true, coal: false, plates: false });
  assert.match(r.broken, /^first furnace: no coal at the coal belt/);
  assert.equal(await truth("return P.surface.count_entities_filtered{name = 'stone-furnace', position = P.position, radius = 40}"), 4);
  assert.ok(own.owns('stone-furnace', at(r.first_furnace)), 'recorded as its own');
  assert.deepEqual(rememberedBurners(looks.memory), []);
  await truth("for _, c in ipairs(P.surface.find_entities_filtered{name = 'infinity-chest', position = P.position, radius = 60}) do if not c.get_infinity_container_filter(1) then c.set_infinity_container_filter(1, {name = 'coal', count = 200, mode = 'at-least'}) end end return true");
  const again = await tool.run(hands, input) as any;
  t.diagnostic(JSON.stringify(again));
  assert.ok(again.ok && !again.broken && !again.next, JSON.stringify(again));
  assert.deepEqual([again.running, again.placed], [{ ore: true, coal: true, plates: true }, {}]);
  assert.deepEqual(rememberedBurners(looks.memory), []);
});
