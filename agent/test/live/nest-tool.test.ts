// Live: the clear_nest tool as an agent calls it: dry run, then a small nest, through the agent's hands.
import '../../../rig/src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../../../rig/test/live/fixture.ts';
import { clean, setup } from '../../../rig/test/live/nest-fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { nestTool } from '../../src/nest-tool.ts';

const { p, rcon, truth } = await connect();
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any);
after(async () => { await p.releaseAll().catch(() => {}); await clean(truth).catch(() => {}); p.close(); rcon.close(); });

test('clear_nest tool: dry run reads the map, then the nest is cleared', { timeout: 300_000 }, async () => {
  const at = await setup(truth, 2, 3);
  await new Promise((r) => setTimeout(r, 1500));
  const dry = await nestTool().run(hands, { ...at, max_seconds: 240, dry_run: true });
  console.log('dry', JSON.stringify(dry));
  assert.equal(dry.ok, true);
  assert.equal(dry.spawners, 2);
  assert.equal(dry.worms, 3);
  assert.deepEqual(dry.lacking, []);
  const r = await nestTool().run(hands, { ...at, max_seconds: 240, dry_run: false });
  console.log('run', JSON.stringify(r));
  assert.equal(r.cleared, true, String(r.reason));
});

test('clear_nest tool: a base linked over more than 40 tiles, aimed at its edge, is refused at the start', { timeout: 120_000 }, async () => {
  const at = await setup(truth, 0, 0);
  const made = await truth(`local s = P.surface local out = {}
    for _, dx in ipairs{0, 35, 70, 105, 140, 175} do
      local x, y = ${at.x} + dx, ${at.y}
      s.request_to_generate_chunks({x, y}, 2) s.force_generate_chunk_requests()
      for _, e in ipairs(s.find_entities_filtered{area = {{x - 8, y - 8}, {x + 8, y + 8}}, type = {'tree', 'simple-entity', 'cliff', 'turret', 'unit-spawner'}}) do e.destroy() end
      local tiles = {} for i = -5, 5 do for j = -5, 5 do tiles[#tiles+1] = {name = 'grass-1', position = {x + i, y + j}} end end
      s.set_tiles(tiles)
      local e = s.create_entity{name = 'biter-spawner', position = {x, y}, force = 'enemy'}
      out[#out+1] = e.position
      P.force.chart(s, {{x - 40, y - 40}, {x + 40, y + 40}})
    end
    return out`);
  await new Promise((r) => setTimeout(r, 1500));
  const where = () => truth(`return {x = P.position.x, y = P.position.y, hp = P.character.health, turrets = P.surface.count_entities_filtered{name = 'gun-turret', position = P.position, radius = 200}}`);
  const before = await where();
  const edge = { x: made[0].x, y: made[0].y };
  const dry = await nestTool().run(hands, { ...edge, max_seconds: 240, dry_run: true });
  const r = await nestTool().run(hands, { ...edge, max_seconds: 240, dry_run: false });
  const end = await where();
  console.log('run chain', JSON.stringify({ dry: dry.advice, reason: r.reason, moved: Math.hypot(end.x - before.x, end.y - before.y), health: end.hp, turrets: end.turrets }));
  assert.match(String(dry.advice), /too big: 6 spawners/);
  assert.match(String(r.reason), /too big: 6 spawners/);
  assert.ok(Math.hypot(end.x - before.x, end.y - before.y) < 0.5);
  assert.deepEqual([end.hp, end.turrets], [before.hp, 0]);
});
