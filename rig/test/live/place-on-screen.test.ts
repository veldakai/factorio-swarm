// Live: a target in reach but off the safe screen (8 tiles straight up or down, under the hotbar) is placed on and
// reached at the first try: the character takes the few steps first. Fixtures and ground truth over RCON.
import '../../src/live-guard.ts';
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

for (const [dx, dy] of [[0, 8], [0, -8], [8, 0], [6, 6], [0, 7.4], [5, 6.5], [-5, 6.5], [0, 6.5]] as [number, number][]) {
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

test('measured: a click 6.5 tiles below lands on the hotbar straight below, on the world beside it', async () => {
  const rects = await p.guiRects((await p.self()).scale);
  console.log('  GUI rectangles:', JSON.stringify(rects.map((r) => [r.x, r.y, r.w, r.h])));
  const landed: Record<string, boolean> = {};
  for (const dx of [0, 5]) {
    await scene({ 'small-electric-pole': 2 });
    const me = (await p.self()).position;
    const at = { x: me.x + dx, y: me.y + 6.5 };
    assert.equal((await p.pickItem('small-electric-pole')).ok, true);
    const v = await p.view();
    await p.moveMouse(p.toScreen(at, v)); // the band check of hover and place is bypassed on purpose
    await settle(300);
    await p.click(p.toScreen(at, v));
    await settle(800);
    landed[dx] = (await truth(`return #P.surface.find_entities_filtered{name = 'small-electric-pole', area = ${AREA}}`)) === 1;
    await p.clearCursor();
  }
  console.log('  pole placed by a raw click 6.5 below at dx 0:', landed[0], ' at dx 5:', landed[5]);
  assert.equal(landed[0], false, 'straight below: the hotbar takes the click');
  assert.equal(landed[5], true, 'beside the hotbar: the world takes it');
});

test('a target whose nearest standing side is water: the other side is used and the pole is placed', async () => {
  await scene({ 'small-electric-pole': 3 });
  const me = (await p.self()).position;
  const x0 = Math.floor(me.x), y0 = Math.floor(me.y);
  const at = { x: x0 + 0.5, y: y0 + 8.5 };
  // A pond across the nearest standing spots (2 to 4 tiles below the character), under the character's way down.
  const rect = `{{${x0 - 4}, ${y0 + 1}}, {${x0 + 5}, ${y0 + 5}}}`;
  const saved = await truth(`local t = {} for x = ${x0 - 4}, ${x0 + 4} do for y = ${y0 + 1}, ${y0 + 4} do t[#t + 1] = {x, y, P.surface.get_tile(x, y).name} end end storage.ps_tiles = t return #t`);
  try {
    await truth(`local t = {} for x = ${x0 - 4}, ${x0 + 4} do for y = ${y0 + 1}, ${y0 + 4} do t[#t + 1] = {name = 'water', position = {x, y}} end end P.surface.set_tiles(t) return #t`);
    await settle(1500);
    const r = await p.place('small-electric-pole', at);
    console.log('  place result:', JSON.stringify(r), 'tiles changed:', saved, 'rect', rect);
    assert.ok(r.ok, JSON.stringify(r));
    const n = await truth(`return #P.surface.find_entities_filtered{name = 'small-electric-pole', area = ${AREA}}`);
    assert.equal(n, 1);
  } finally {
    await truth(`local t = {} for _, s in ipairs(storage.ps_tiles or {}) do t[#t + 1] = {name = s[3], position = {s[1], s[2]}} end P.surface.set_tiles(t) storage.ps_tiles = nil return #t`);
    await settle(800);
  }
  const wrong = await truth(`local n = 0 for x = ${x0 - 4}, ${x0 + 4} do for y = ${y0 + 1}, ${y0 + 4} do if P.surface.get_tile(x, y).name == 'water' then n = n + 1 end end end return n`);
  assert.equal(wrong, 0, 'pond tiles restored');
});

test('a target in a pond with water all round: the named failure, not the walk reason', async () => {
  await scene({ 'small-electric-pole': 1 });
  const me = (await p.self()).position;
  const x0 = Math.floor(me.x), y0 = Math.floor(me.y);
  const saved = await truth(`local t = {} for x = ${x0 - 14}, ${x0 + 14} do for y = ${y0 + 1}, ${y0 + 20} do t[#t + 1] = {x, y, P.surface.get_tile(x, y).name} end end storage.ps_tiles = t return #t`);
  try {
    await truth(`local t = {} for x = ${x0 - 14}, ${x0 + 14} do for y = ${y0 + 1}, ${y0 + 20} do t[#t + 1] = {name = 'water', position = {x, y}} end end P.surface.set_tiles(t) return #t`);
    await settle(1500);
    const r = await p.standForClick({ x: x0 + 0.5, y: y0 + 8.5 }, 10);
    console.log('  standForClick in a lake:', JSON.stringify(r), saved);
    assert.equal(r.ok, false);
    assert.ok(!r.ok && /cannot stand anywhere to click/.test(r.reason), JSON.stringify(r));
  } finally {
    await truth(`local t = {} for _, s in ipairs(storage.ps_tiles or {}) do t[#t + 1] = {name = s[3], position = {s[1], s[2]}} end P.surface.set_tiles(t) storage.ps_tiles = nil return #t`);
    await settle(800);
  }
  const wrong = await truth(`local n = 0 for x = ${x0 - 14}, ${x0 + 14} do for y = ${y0 + 1}, ${y0 + 20} do if P.surface.get_tile(x, y).name == 'water' then n = n + 1 end end end return n`);
  assert.equal(wrong, 0, 'lake tiles restored');
});
