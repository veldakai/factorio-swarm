// Live: a target in reach but off the safe screen (8 tiles straight up or down, under the hotbar) is placed on and
// reached at the first try: the character takes the few steps first. Fixtures and ground truth over RCON.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await clear(); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
const settle = (ms = 800) => new Promise((r) => setTimeout(r, ms));
const home = await arena(truth, { x: 0, y: 24 });
const stand = { x: Math.floor(home.x) + 0.5, y: Math.floor(home.y) + 0.5 };
const AREA = `{{${stand.x - 20}, ${stand.y - 20}}, {${stand.x + 20}, ${stand.y + 20}}}`;
const NAMES = "{'small-electric-pole', 'wooden-chest', 'tree-01', 'big-rock'}";

async function clear() {
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{area = ${AREA}, name = ${NAMES}}) do e.destroy() end return true`);
}
async function scene(items: Record<string, number>) {
  await clear();
  await truth(`P.opened = nil P.clear_cursor() P.get_main_inventory().clear() P.teleport({${stand.x}, ${stand.y}})
    ${Object.entries(items).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')} return true`);
  await settle(1500);
}

test('the view sense gives the visible half-height and half-width the stand-off rule uses', async () => {
  const v = await p.view();
  const k = p.ptsPerTile(v);
  console.log(`  window ${p.window.w}x${p.window.h} zoom ${v.zoom}: half height ${p.window.h / 2 / k} tiles, half width ${p.window.w / 2 / k}`);
  assert.ok(p.window.h / 2 / k > 4);
});

for (const [dx, dy] of [[0, 8], [0, -8], [8, 0], [6, 6], [0, 7.4]] as [number, number][]) {
  test(`place at offset (${dx}, ${dy}) works at the first try`, async () => {
    await scene({ 'small-electric-pole': 3 });
    const me = (await p.self()).position;
    const at = { x: me.x + dx, y: me.y + dy };
    const r = await p.place('small-electric-pole', at);
    assert.ok(r.ok, JSON.stringify(r));
    const n = await truth(`return #P.surface.find_entities_filtered{name = 'small-electric-pole', area = ${AREA}}`);
    assert.equal(n, 1);
  });
}

test('insert_into a chest 8 tiles straight below (in reach, off the safe screen) works', async () => {
  await scene({ coal: 10 });
  const me = (await p.self()).position;
  const c = { x: Math.floor(me.x) + 0.5, y: Math.floor(me.y) + 8.5 };
  await truth(`P.surface.create_entity{name = 'wooden-chest', position = {${c.x}, ${c.y}}, force = P.force} return true`);
  await settle(800);
  const r = await p.insertInto({ name: 'wooden-chest', position: c }, 'coal', 5);
  assert.ok(r.ok, JSON.stringify(r));
  const coal = await truth(`return P.surface.find_entities_filtered{name = 'wooden-chest', position = {${c.x}, ${c.y}}, radius = 1}[1].get_inventory(defines.inventory.chest).get_item_count('coal')`);
  assert.ok(coal >= 5, 'coal in the chest: ' + coal);
});

test('a target far out of reach still reports out of reach from open, not an off-screen click', async () => {
  await scene({});
  const me = (await p.self()).position;
  const c = { x: Math.floor(me.x) + 0.5, y: Math.floor(me.y) + 14.5 };
  await truth(`P.surface.create_entity{name = 'wooden-chest', position = {${c.x}, ${c.y}}, force = P.force} return true`);
  await settle(800);
  const r = await p.openEntity({ name: 'wooden-chest', position: c });
  assert.equal(r.ok, false);
  assert.ok(!r.ok && /out of reach|not found/.test(r.reason), JSON.stringify(r));
});
