// Live: belt runs laid by dragging with the mouse held; every tile read back from the server.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { layBelt, DIR_NUM } from '../../src/build.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));
const AREA = '{{-20, 0}, {40, 50}}';

async function ground(belts: number) {
  const home = await arena(truth, { x: 0, y: 24 });
  await truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, force = P.force}) do if e.type ~= 'character' then e.destroy() end end
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, type = {'tree', 'simple-entity', 'container'}}) do e.destroy() end
    P.get_main_inventory().clear()
    ${belts > 0 ? `P.insert{name = 'transport-belt', count = ${belts}}` : ''}
    return true`);
  await settle();
  return { bx: Math.floor(home.x) + 2, by: Math.floor(home.y) - 6 };
}
const beltsOnServer = async (): Promise<Map<string, number>> => {
  const rows: string[] = await truth(`local o = {} for _, e in ipairs(P.surface.find_entities_filtered{name = 'transport-belt', area = ${AREA}}) do o[#o+1] = math.floor(e.position.x) .. ',' .. math.floor(e.position.y) .. ':' .. e.direction end return o`);
  return new Map(rows.map((r) => { const [k, d] = r.split(':'); return [k, Number(d)]; }));
};

test('a run with a corner: every tile exists on the server and faces the next (seconds and tiles per second measured)', async () => {
  const { bx, by } = await ground(60);
  const r = await layBelt(p, { x: bx, y: by }, { x: bx + 15, y: by + 8 }, { endDirection: 'east' });
  assert.ok(r.ok, JSON.stringify(r));
  console.log(`  ${r.tiles} tiles in ${r.seconds} s (${r.tilesPerSecond} tiles/s incl. walking), ${r.corrected} corrected by hand`);
  const on = await beltsOnServer();
  assert.equal(on.size, r.tiles);
  for (const t of r.path) assert.equal(on.get(t.tile.x + ',' + t.tile.y), DIR_NUM[t.direction], `tile ${t.tile.x},${t.tile.y}`);
  assert.equal(r.path[r.path.length - 1].direction, 'east');
  assert.equal(r.path.filter((t, i) => i > 0 && t.direction !== r.path[i - 1].direction).length, 2); // east -> south at the corner, south -> east at the end
  const me = await p.self();
  assert.equal(me.cursor, null);
  assert.equal(me.walking.walking, false);
  assert.equal(await truth('return P.get_main_inventory().get_item_count("transport-belt")'), 60 - r.tiles);
});

test('a run going west and north, and a second run joining the first', async () => {
  const { bx, by } = await ground(60);
  const a = await layBelt(p, { x: bx + 10, y: by + 10 }, { x: bx + 4, y: by + 6 });
  assert.ok(a.ok, JSON.stringify(a));
  const b = await layBelt(p, { x: bx + 4, y: by + 5 }, { x: bx + 4, y: by - 2 });
  assert.ok(b.ok, JSON.stringify(b));
  const on = await beltsOnServer();
  for (const t of [...a.path, ...b.path]) assert.equal(on.get(t.tile.x + ',' + t.tile.y), DIR_NUM[t.direction], `tile ${t.tile.x},${t.tile.y}`);
});

test('failure paths: a chest on one route is routed around; both blocked and too few belts say why; nothing held after', async () => {
  const { bx, by } = await ground(40);
  // x-first route from (bx,by) to (bx+6,by+4) passes (bx+3,by): a chest there pushes the run onto the y-first route
  await truth(`P.surface.create_entity{name = 'wooden-chest', position = {${bx + 3.5}, ${by + 0.5}}, force = P.force} return true`);
  await settle();
  const around = await layBelt(p, { x: bx, y: by }, { x: bx + 6, y: by + 4 });
  assert.ok(around.ok, JSON.stringify(around));
  assert.ok(around.path.every((t) => !(t.tile.x === bx + 3 && t.tile.y === by)));
  // a straight run through a chest: both routes cross it
  await truth(`P.surface.create_entity{name = 'wooden-chest', position = {${bx + 3.5}, ${by + 8.5}}, force = P.force} return true`);
  await settle();
  const blocked = await layBelt(p, { x: bx, y: by + 8 }, { x: bx + 6, y: by + 8 });
  assert.ok(!blocked.ok && blocked.reason.includes(`blocked at ${bx + 3},${by + 8} by wooden-chest`), JSON.stringify(blocked));
  const few = await layBelt(p, { x: bx, y: by + 12 }, { x: bx + 30, y: by + 12 });
  assert.ok(!few.ok && /missing transport-belt/.test(few.reason), JSON.stringify(few));
  const me = await p.self();
  assert.equal(me.cursor, null);
});
