// Live: the place tool while the character stands on the target tile (the drop tile of a burner drill), and with an item
// lying there. Ground truth over RCON. Run: FSWARM_SOCK=.../po1/bridge.sock FSWARM_PLAYER=po1 FSWARM_RCON=127.0.0.1:PORT FSWARM_RCON_PASS=... FSWARM_LIVE=1 node --test rig/test/live/place-own.test.ts
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { Looks } from '../../src/looks.ts';
import { place, type Hands } from '../../../agent/src/tools.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); });
const home = await arena(truth);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hands = Object.assign(p, { looks: new Looks(p) }) as unknown as Hands;

/** A burner drill facing north 3 tiles east of home (made by RCON, a fixture); returns its drop tile centre. */
async function drill() {
  const x = Math.floor(home.x) + 4, y = Math.floor(home.y) + 2;
  return truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{position = {${x}, ${y}}, radius = 6, name = {'burner-mining-drill', 'wooden-chest'}}) do e.destroy() end
    for _, e in ipairs(s.find_entities_filtered{position = {${x}, ${y}}, radius = 6, type = {'tree', 'simple-entity', 'item-entity'}}) do e.destroy() end
    local d = s.create_entity{name = 'burner-mining-drill', position = {${x}, ${y}}, direction = defines.direction.north, force = P.force}
    P.get_main_inventory().clear() P.clear_cursor() P.insert{name = 'wooden-chest', count = 3}
    local t = d.drop_position return {x = math.floor(t.x) + 0.5, y = math.floor(t.y) + 0.5}`);
}
const chestAt = (t: { x: number; y: number }) => truth(`return #P.surface.find_entities_filtered{name = 'wooden-chest', position = {${t.x}, ${t.y}}, radius = 0.4}`);

test('place puts a chest on the tile the character stands on (the drop tile of a drill)', async () => {
  const t = await drill();
  await truth(`P.teleport({${t.x}, ${t.y}}) return true`);
  await sleep(500);
  const r = await place.run(hands, { item: 'wooden-chest', x: t.x, y: t.y });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await chestAt(t), 1);
  const me = await truth('return P.position');
  assert.ok(Math.hypot(me.x - t.x, me.y - t.y) >= 0.5, 'the character left the tile ' + JSON.stringify(me));
});

test('a placed drill says where it drops, equal to the game\'s drop position', async () => {
  const t = await drill();
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = 'burner-mining-drill', position = {${t.x}, ${t.y + 2}}, radius = 3}) do e.destroy() end P.insert{name = 'burner-mining-drill', count = 1} return true`);
  await sleep(600);
  const spot = await truth(`local p = P.surface.find_non_colliding_position('burner-mining-drill', {${t.x + 5}, ${t.y + 5}}, 20, 1) return {x = math.floor(p.x + 0.5), y = math.floor(p.y + 0.5)}`);
  const { x, y } = spot;
  await truth(`for dx = -2, 1 do for dy = -2, 1 do P.surface.create_entity{name = 'coal', position = {${x} + dx + 0.5, ${y} + dy + 0.5}, amount = 500} end end return true`); // a drill needs ore under it
  await sleep(500);
  const r = await place.run(hands, { item: 'burner-mining-drill', x, y, direction: 'east' }) as any;
  assert.ok(r.ok, JSON.stringify(r));
  const real = await truth(`local d = P.surface.find_entities_filtered{name = 'burner-mining-drill', position = {${x}, ${y}}, radius = 1}[1] local p = d.drop_position return {x = math.floor(p.x) + 0.5, y = math.floor(p.y) + 0.5}`);
  assert.deepEqual(r.drops_at, real);
});

test('place puts a chest over an item lying on the tile', async () => {
  const t = await drill();
  await truth(`P.surface.spill_item_stack{position = {${t.x}, ${t.y}}, stack = {name = 'coal', count = 1}, enable_looted = false, allow_belts = false} return true`);
  const r = await place.run(hands, { item: 'wooden-chest', x: t.x, y: t.y });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await chestAt(t), 1);
});
