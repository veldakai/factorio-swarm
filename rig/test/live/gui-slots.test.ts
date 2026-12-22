// Live: slot clicks follow the window where the game put it (widget tree at the moment of the click). Take from a
// chest, fuel and feed a furnace, fuel a drill, packs into a lab, an item from the bag: each checked against the server.
// Then the character window and a furnace window are dragged by their title bars and the same clicks still land.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { readTree, windows, characterSlot, entitySlots } from '../../src/layout.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

await arena(truth);
const ents = await truth(`
  local s, x, y = P.surface, math.floor(P.position.x), math.floor(P.position.y)
  for _, e in ipairs(s.find_entities_filtered{position = P.position, radius = 10, force = P.force}) do if e.type ~= 'character' then e.destroy() end end
  local function mk(n, dx, dy) return s.create_entity{name = n, position = {x + dx, y + dy}, force = P.force} end
  local ch = mk('wooden-chest', 0, 4) ch.insert{name = 'iron-plate', count = 30}
  local d = mk('burner-mining-drill', 3, -3)
  local fu = mk('stone-furnace', -3, -3)
  local l = mk('lab', 4, 3)
  P.insert{name = 'coal', count = 60} P.insert{name = 'iron-ore', count = 40} P.insert{name = 'automation-science-pack', count = 10}
  P.insert{name = 'wood', count = 9} P.insert{name = 'copper-plate', count = 12}
  local function o(e) return {name = e.name, position = e.position} end
  return {chest = o(ch), drill = o(d), furnace = o(fu), lab = o(l)}`);
await sleep(800);
const count = (lua: string) => truth(lua);
const at = (e: { position: { x: number; y: number } }, name: string) => `P.surface.find_entity('${name}', {${e.position.x}, ${e.position.y}})`;

test('take from a chest', async () => {
  const r = await p.takeFrom(ents.chest, 'iron-plate');
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await count(`return P.get_main_inventory().get_item_count('iron-plate')`), 30);
});

test('fuel and ore into a furnace', async () => {
  const f = await p.putInSlot(ents.furnace, 'fuel', 1, { item: 'coal', n: 5 });
  assert.ok(f.ok, JSON.stringify(f));
  await p.closeGui();
  const o = await p.putInSlot(ents.furnace, 'input', 1, { item: 'iron-ore', n: 10 });
  assert.ok(o.ok, JSON.stringify(o));
  assert.ok(await count(`local f = ${at(ents.furnace, 'stone-furnace')} return f.get_fuel_inventory().get_item_count('coal') + f.burner.remaining_burning_fuel > 0`));
  assert.ok(await count(`local f = ${at(ents.furnace, 'stone-furnace')} return f.get_inventory(defines.inventory.crafter_input).get_item_count('iron-ore') + f.get_output_inventory().get_item_count('iron-plate') > 0`));
  await p.closeGui(); await p.clearCursor();
});

test('fuel a burner drill', async () => {
  const f = await p.putInSlot(ents.drill, 'fuel', 1, { item: 'coal', n: 4 });
  assert.ok(f.ok, JSON.stringify(f));
  assert.ok(await count(`return ${at(ents.drill, 'burner-mining-drill')}.get_fuel_inventory().get_item_count('coal') >= 3`));
  await p.closeGui(); await p.clearCursor();
});

test('science packs into a lab', async () => {
  const f = await p.putInSlot(ents.lab, 'input', 1, { item: 'automation-science-pack' });
  assert.ok(f.ok, JSON.stringify(f));
  assert.equal(await count(`return ${at(ents.lab, 'lab')}.get_inventory(defines.inventory.lab_input).get_item_count('automation-science-pack')`), 10);
  await p.closeGui(); await p.clearCursor();
});

test('pick a specific item from the bag', async () => {
  const r = await p.pickItem('wood');
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await count(`return P.cursor_stack.valid_for_read and P.cursor_stack.name .. P.cursor_stack.count`), 'wood9');
  await p.clearCursor(); await p.closeGui();
});

test('research state changes the character window (a second panel, 100 points higher): the click follows', async () => {
  await truth('P.force.research_all_technologies() return 1');
  try {
    await sleep(500);
    assert.ok((await p.closeGui()).ok);
    const r = await p.pickItem('wood');
    assert.ok(r.ok, JSON.stringify(r));
    const slot = characterSlot((await readTree(p.bridge, p.window.pxPerPt))!, await count('return #P.get_main_inventory()'), 1)!;
    assert.ok(slot.at.y < 261 - 50, 'the window sits higher than the measured table says: ' + JSON.stringify(slot.at));
    await p.clearCursor(); await p.closeGui();
  } finally { await truth('P.force.reset() P.character_inventory_slots_bonus = 0 return 1'); }
});

/** Drags the open window by its title bar through real mouse input; returns how far it moved on screen (points). */
async function drag(cls: string, dx: number, dy: number): Promise<{ from: { x: number; y: number }; to: { x: number; y: number } }> {
  const win = (t: any) => windows(t).find((w) => w.cls === cls)!;
  const before = win((await readTree(p.bridge, p.window.pxPerPt))!).rect;
  const grab = { x: before.x + before.w * 0.3, y: before.y + 16 }; // the middle of the character window's title bar does not drag
  await p.seq([{ op: 'mouse_move', x: grab.x, y: grab.y }, { op: 'wait', ms: 120 }, { op: 'mouse_button', button: 1, down: true }, { op: 'wait', ms: 120 },
    { op: 'mouse_move', x: grab.x + dx / 2, y: grab.y + dy / 2 }, { op: 'wait', ms: 80 }, { op: 'mouse_move', x: grab.x + dx, y: grab.y + dy }, { op: 'wait', ms: 120 },
    { op: 'mouse_button', button: 1, down: false }, { op: 'wait', ms: 300 }]);
  const after = win((await readTree(p.bridge, p.window.pxPerPt))!).rect;
  return { from: { x: before.x, y: before.y }, to: { x: after.x, y: after.y } };
}

test('the character window dragged elsewhere: the bag click follows it', async () => {
  assert.ok((await p.closeGui()).ok);
  assert.ok((await p.openInventory()).ok);
  const d = await drag('ControllerGui', -120, 60);
  assert.ok(Math.abs(d.to.x - d.from.x - -120) < 3 && Math.abs(d.to.y - d.from.y - 60) < 3, `window moved from ${JSON.stringify(d.from)} to ${JSON.stringify(d.to)}`);
  const r = await p.pickItem('copper-plate');
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await count(`return P.cursor_stack.valid_for_read and P.cursor_stack.name .. P.cursor_stack.count`), 'copper-plate12');
  await p.clearCursor();
  const slot = characterSlot((await readTree(p.bridge, p.window.pxPerPt))!, await count('return #P.get_main_inventory()'), 1)!;
  assert.ok(slot.at.x < 391 - 100, 'slot 1 followed the window: ' + JSON.stringify(slot.at));
  await p.closeGui();
});

test('a furnace window dragged elsewhere: fuel goes into the slot where the window is', async () => {
  const o = await p.openEntity(ents.furnace);
  assert.ok(o.ok);
  const d = await drag('FurnaceGui', 100, -70);
  assert.ok(Math.abs(d.to.x - d.from.x - 100) < 3 && Math.abs(d.to.y - d.from.y - -70) < 3, `window moved from ${JSON.stringify(d.from)} to ${JSON.stringify(d.to)}`);
  const n0 = await count(`return ${at(ents.furnace, 'stone-furnace')}.get_fuel_inventory().get_item_count('coal')`);
  const f = await p.putInSlot(ents.furnace, 'fuel', 1, { item: 'coal', n: 3 });
  assert.ok(f.ok, JSON.stringify(f));
  assert.ok(await count(`return ${at(ents.furnace, 'stone-furnace')}.get_fuel_inventory().get_item_count('coal') >= ${n0 + 2}`));
  await p.closeGui(); await p.clearCursor();
});

test('a 90 slot bag after research: the furnace and chest windows resolve every slot and the clicks land', async () => {
  await truth('P.force.research_all_technologies() P.character_inventory_slots_bonus = P.character_inventory_slots_bonus + (90 - #P.get_main_inventory()) return 1');
  try {
    assert.equal(await count('return #P.get_main_inventory()'), 90);
    await sleep(600);
    assert.ok((await p.closeGui()).ok);
    const show = (t: NonNullable<Awaited<ReturnType<typeof readTree>>>, what: string, slots: Record<string, { rect: unknown }[]> | null) => {
      const r = (x: any) => `${Math.round(x.x)},${Math.round(x.y)} ${Math.round(x.w)}x${Math.round(x.h)}`;
      console.log(what, 'windows', windows(t).map((w) => `${w.cls} ${r(w.rect)}`).join(' | '));
      for (const [role, ws] of Object.entries(slots ?? {})) console.log(what, role, ws.length, 'first', r(ws[0].rect), 'last', r(ws[ws.length - 1].rect));
    };
    // furnace: fuel, source, result and a bag slot are found on screen
    const o = await p.openEntity(ents.furnace);
    assert.ok(o.ok, JSON.stringify(o));
    if (!o.ok) return;
    const sizes: Record<string, number> = Object.fromEntries(Object.entries(o.opened.inventories).map(([r, sl]) => [r, sl.size]));
    sizes.character = 90;
    await sleep(300);
    const t = (await readTree(p.bridge, p.window.pxPerPt))!;
    const slots = entitySlots(t, sizes);
    show(t, 'stone-furnace', slots);
    assert.ok(slots, 'no entity slots in the furnace window');
    for (const role of ['fuel', 'input', 'output', 'character']) assert.ok(slots![role]?.length, `${role} slot found`);
    assert.equal(slots!.character.length, 90, 'the bag shows 90 slots');
    assert.ok(characterSlot(t, 90, 90), 'bag slot 90 resolves');
    const n0 = await count(`return ${at(ents.furnace, 'stone-furnace')}.get_fuel_inventory().get_item_count('coal')`);
    await p.closeGui(); await p.clearCursor();
    const f = await p.putInSlot(ents.furnace, 'fuel', 1, { item: 'coal', n: 3 });
    assert.ok(f.ok, JSON.stringify(f));
    assert.ok(await count(`return ${at(ents.furnace, 'stone-furnace')}.get_fuel_inventory().get_item_count('coal') >= ${n0 + 2}`), 'fuel arrived');
    await p.closeGui(); await p.clearCursor();
    // wooden chest: contents and bag, then a take
    await truth(`${at(ents.chest, 'wooden-chest')}.insert{name = 'copper-cable', count = 20} return 1`);
    await sleep(300);
    const c = await p.openEntity(ents.chest);
    assert.ok(c.ok, JSON.stringify(c));
    if (!c.ok) return;
    const csizes: Record<string, number> = Object.fromEntries(Object.entries(c.opened.inventories).map(([r, sl]) => [r, sl.size]));
    csizes.character = 90;
    await sleep(300);
    const t2 = (await readTree(p.bridge, p.window.pxPerPt))!;
    const cs = entitySlots(t2, csizes);
    show(t2, 'wooden-chest', cs);
    assert.ok(cs?.contents?.length, 'chest contents found');
    assert.equal(cs!.character.length, 90);
    await p.closeGui(); await p.clearCursor();
    const have = await count("return P.get_main_inventory().get_item_count('copper-cable')");
    const r = await p.takeFrom(ents.chest, 'copper-cable');
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(await count("return P.get_main_inventory().get_item_count('copper-cable')"), have + 20);
    await p.closeGui(); await p.clearCursor();
  } finally { await truth('P.force.reset() P.character_inventory_slots_bonus = 0 return 1'); }
});
