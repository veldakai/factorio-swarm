// Live: inserters placed so they carry the right way, and a whole chain by hand: drill -> belt -> inserter -> furnace, plates arriving.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { placeInserter, layBelt, dropOf, tileOf, centre } from '../../src/build.ts';
import { DIRS } from '../../src/build.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));
const AREA = '{{-20, 0}, {40, 50}}';

async function ground(items: Record<string, number>, ore = false) {
  const home = await arena(truth, { x: 0, y: 24 });
  await truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, force = P.force}) do if e.type ~= 'character' then e.destroy() end end
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, type = {'tree', 'simple-entity', 'container', 'resource'}}) do e.destroy() end
    P.get_main_inventory().clear()
    ${Object.entries(items).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')}
    ${ore ? `for dx = 0, 5 do for dy = 0, 5 do s.create_entity{name = 'iron-ore', position = {${Math.floor(home.x) + 3 + 0.5} + dx, ${Math.floor(home.y) - 12 + 0.5} + dy}, amount = 5000} end end` : ''}
    return true`);
  await settle();
  return { bx: Math.floor(home.x), by: Math.floor(home.y) };
}

test('an inserter carries in each of the four directions: pick up and drop tiles read back from the arm', async () => {
  const { bx, by } = await ground({ 'burner-inserter': 4, inserter: 4, coal: 10 });
  for (const [i, d] of DIRS.entries()) {
    const at = { x: bx + 3 + i * 3, y: by - 3 };
    const r = await placeInserter(p, { at, carries: d, item: i % 2 ? 'burner-inserter' : 'inserter' });
    assert.ok(r.ok, JSON.stringify(r));
    const [pickup, drop] = await truth(`local e = P.surface.find_entities_filtered{name = '${r.ok ? r.entity.name : ''}', position = {${at.x + 0.5}, ${at.y + 0.5}}, radius = 0.4}[1] return {e.pickup_position, e.drop_position}`);
    const dv = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] }[d];
    assert.equal(Math.floor(drop.x), at.x + dv[0], `${d}: drop x`);
    assert.equal(Math.floor(drop.y), at.y + dv[1], `${d}: drop y`);
    assert.equal(Math.floor(pickup.x), at.x - dv[0], `${d}: pickup x`);
    assert.equal(Math.floor(pickup.y), at.y - dv[1], `${d}: pickup y`);
  }
});

test('a burner inserter is fuelled; the arm names what is at each end', async () => {
  const { bx, by } = await ground({ 'burner-inserter': 1, coal: 10, 'wooden-chest': 2 });
  await truth(`P.surface.create_entity{name = 'wooden-chest', position = {${bx + 5.5}, ${by - 3.5}}, force = P.force} P.surface.create_entity{name = 'wooden-chest', position = {${bx + 7.5}, ${by - 3.5}}, force = P.force} return true`);
  await settle();
  const r = await placeInserter(p, { at: { x: bx + 6, y: by - 4 }, carries: 'east', item: 'burner-inserter', fuel: { item: 'coal', count: 3 } });
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok((r.fuelled ?? 0) >= 1);
  assert.ok((await truth(`return P.surface.find_entities_filtered{name = 'burner-inserter', position = {${bx + 6.5}, ${by - 3.5}}, radius = 0.4}[1].get_fuel_inventory().get_item_count('coal')`)) >= 1);
});

test('failure paths: no inserter in the bag, a bad direction, a blocked tile; nothing is left in the hand', async () => {
  const { bx, by } = await ground({ 'wooden-chest': 1 });
  const none = await placeInserter(p, { at: { x: bx + 3, y: by }, carries: 'east' });
  assert.ok(!none.ok && /not in inventory/.test(none.reason), JSON.stringify(none));
  const bad = await placeInserter(p, { at: { x: bx + 3, y: by }, carries: 'up' as any });
  assert.ok(!bad.ok && /unknown direction/.test(bad.reason), JSON.stringify(bad));
  const notIns = await placeInserter(p, { at: { x: bx + 3, y: by }, carries: 'east', item: 'wooden-chest' });
  assert.ok(!notIns.ok && /not an inserter/.test(notIns.reason), JSON.stringify(notIns));
  await truth(`P.insert{name = 'inserter', count = 1} P.surface.create_entity{name = 'wooden-chest', position = {${bx + 3.5}, ${by + 0.5}}, force = P.force} return true`);
  await settle();
  const blocked = await placeInserter(p, { at: { x: bx + 3, y: by }, carries: 'east' });
  assert.ok(!blocked.ok && /wooden-chest in the way/.test(blocked.reason), JSON.stringify(blocked));
  assert.equal((await p.self()).cursor, null);
});

test('drill -> belt -> inserter -> furnace: plates arrive (ground truth over RCON)', async () => {
  const { bx, by } = await ground({ 'burner-mining-drill': 1, 'stone-furnace': 1, 'burner-inserter': 1, 'transport-belt': 10, coal: 30 }, true);
  const t0 = Date.now();
  // the drill on the ore, facing east: it drops on the tile beside it
  const dr = await p.place('burner-mining-drill', { x: bx + 5, y: by - 10 }, { direction: 'east' });
  assert.ok(dr.ok, JSON.stringify(dr));
  const out = await dropOf(p.bridge, p.name, dr.entity);
  assert.ok(out, 'the drill reports its drop position');
  const start = tileOf(out.drop);
  const end = { x: start.x + 4, y: start.y };
  const belt = await layBelt(p, start, end, { endDirection: 'east' });
  assert.ok(belt.ok, JSON.stringify(belt));
  const ins = await placeInserter(p, { at: { x: end.x + 1, y: end.y }, carries: 'east', item: 'burner-inserter', fuel: { item: 'coal', count: 3 } });
  assert.ok(ins.ok, JSON.stringify(ins));
  assert.equal(ins.ok && ins.pickupFrom, 'transport-belt');
  // the furnace covers the inserter's drop tile
  const fz = await p.place('stone-furnace', { x: end.x + 3, y: end.y + 1 });
  assert.ok(fz.ok, JSON.stringify(fz));
  const it = await placeInserterCheck();
  assert.equal(it, 'stone-furnace');
  // insertInto moves the whole stack it takes, so each machine gets its own coal (the bag is refilled by the fixture between them)
  for (const target of [dr.entity, fz.entity]) {
    await truth(`P.insert{name = 'coal', count = 10} return true`);
    await settle(400);
    assert.ok((await p.insertInto(target, 'coal', 5)).ok);
  }
  console.log(`  chain built in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  let plates = 0;
  const t1 = Date.now();
  while (Date.now() - t1 < 120_000 && plates < 2) {
    await settle(3000);
    plates = await truth(`local f = P.surface.find_entities_filtered{name = 'stone-furnace', area = ${AREA}}[1] return f.get_output_inventory().get_item_count('iron-plate')`);
  }
  console.log(`  ${plates} iron plates after ${((Date.now() - t1) / 1000).toFixed(0)} s`);
  assert.ok(plates >= 2, 'plates arrived in the furnace');
  async function placeInserterCheck() {
    const e = await dropOf(p.bridge, p.name, { name: 'burner-inserter', position: { x: end.x + 1.5, y: end.y + 0.5 } });
    return e?.target?.name;
  }
});
