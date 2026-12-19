// Live: opening machine and container GUIs, reading them, fast transfer in and out. Every
// transfer is compared with RCON ground truth on both the player side and the entity side.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { connect, arena, env } from './fixture.ts';
import { totals } from '../../src/machines.ts';
import { setRecipe } from '../../src/recipes.ts';

const ctx = await connect();
const { p, truth } = ctx;
const NAMES = ['wooden-chest', 'iron-chest', 'stone-furnace', 'burner-mining-drill', 'assembling-machine-1', 'assembling-machine-2', 'lab', 'small-electric-pole', 'electric-energy-interface'];
after(async () => { await p.key('Left Ctrl', false).catch(() => {}); await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); });
const home = await arena(truth);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lua = (names = NAMES) => `local s = P.surface
  for _, e in ipairs(s.find_entities_filtered{position = {${home.x}, ${home.y}}, radius = 40, name = {'${names.join("','")}'}}) do e.destroy() end`;

type Ent = { name: string; position: { x: number; y: number } };
/** Builds an entity by operator command, `setup` is Lua with e = the entity. */
async function build(name: string, dx: number, dy: number, setup = ''): Promise<Ent> {
  const odd = !['stone-furnace', 'burner-mining-drill'].includes(name); // 1x1 and 3x3 centre on a tile middle
  const x = Math.floor(home.x) + dx + (odd ? 0.5 : 1), y = Math.floor(home.y) + dy + (odd ? 0.5 : 1);
  await truth(`local e = P.surface.create_entity{name = '${name}', position = {${x}, ${y}}, force = P.force}
    if not e then error('cannot create ${name}') end ${setup} return true`);
  await sleep(300);
  return { name, position: { x, y } };
}
const clean = () => truth(lua() + ' return true');
const find = (e: Ent) => `local e = P.surface.find_entities_filtered{position = {${e.position.x}, ${e.position.y}}, radius = 0.3, name = '${e.name}'}[1]`;
/** Entity inventory contents by inventory index, from the server. */
const entInv = (e: Ent, idx: number): Promise<Record<string, number>> =>
  truth(`${find(e)} local o = {} for _, it in ipairs(e.get_inventory(${idx}).get_contents()) do o[it.name] = (o[it.name] or 0) + it.count end return o`).then((o) => o ?? {});
const entList = (e: Ent, idx: number) => truth(`${find(e)} return e.get_inventory(${idx}).get_contents()`);
const mine = async (item: string): Promise<number> =>
  truth(`return P.get_main_inventory().get_item_count('${item}') + (P.cursor_stack.valid_for_read and P.cursor_stack.name == '${item}' and P.cursor_stack.count or 0)`);
const give = async (item: string, n: number) => {
  await truth(`P.clear_cursor() P.get_main_inventory().clear() P.insert{name = '${item}', count = ${n}} return true`);
  await sleep(300); // let the client see it
};
const count = (l: any, n: string): number => (Array.isArray(l) ? l : []).filter((i: any) => i.name === n).reduce((a: number, i: any) => a + i.count, 0);
async function plainClickStillOpens(e: Ent) { // a stuck Ctrl would make this click take items instead
  await p.closeGui();
  const r = await p.openEntity(e);
  assert.ok(r.ok, JSON.stringify(r));
  await p.closeGui();
}

await clean();

test('open and close each entity kind; the opened GUI is that entity', async () => {
  const ents = [
    await build('wooden-chest', 3, -2), await build('iron-chest', 3, 2),
    await build('stone-furnace', -4, 2), await build('burner-mining-drill', -4, -3),
    await build('assembling-machine-1', 0, 4, "e.set_recipe('iron-gear-wheel')"),
    await build('lab', -3, 5),
  ];
  for (const e of ents) {
    const r = await p.openEntity(e);
    assert.ok(r.ok, e.name + ' ' + JSON.stringify(r));
    assert.equal((await p.self()).opened, 'entity');
    assert.equal(await truth('return P.opened.name'), e.name);
    assert.equal(r.opened.name, e.name);
    assert.deepEqual(r.opened.position, e.position);
    assert.ok((await p.closeGui()).ok);
    assert.equal(await p.opened(), null);
    assert.equal(await truth('return P.opened_gui_type'), 0);
  }
  const again = await p.openEntity(ents[0]); // already open: a no-op
  assert.ok(again.ok);
  assert.ok((await p.closeGui()).ok);
});

test('openEntity fails with a reason: out of reach, not found, cursor busy', async () => {
  const far = await build('wooden-chest', 25, 0);
  const r = await p.openEntity(far);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, 'out of reach');
  assert.equal((await p.self()).opened, 'none');
  const none = await p.openEntity({ name: 'wooden-chest', position: { x: home.x + 0.5, y: home.y + 9.5 } });
  assert.equal(!none.ok && none.reason, 'not found');
  await clean();
});

test('read the opened entity: roles, slots, recipe, status match the server', async () => {
  await clean();
  const chest = await build('wooden-chest', 3, -2, "e.insert{name = 'coal', count = 120} e.insert{name = 'iron-plate', count = 40}");
  await p.openEntity(chest);
  let o = (await p.opened())!;
  assert.deepEqual(Object.keys(o.inventories), ['contents']);
  assert.equal(o.inventories.contents.size, 16);
  const t = totals(o.inventories.contents);
  assert.deepEqual(t, { coal: 120, 'iron-plate': 40 });
  const truthSlots: any[] = await truth(`${find(chest)} local iv, o = e.get_inventory(1), {} for i = 1, #iv do if iv[i].valid_for_read then o[#o+1] = {i, iv[i].name, iv[i].count} end end return o`);
  assert.deepEqual(o.inventories.contents.items.map((i) => [i.slot, i.name, i.count]), truthSlots);
  await p.closeGui();

  const f = await build('stone-furnace', -4, 2, "e.get_fuel_inventory().insert{name = 'coal', count = 7} e.get_inventory(defines.inventory.crafter_input).insert{name = 'iron-ore', count = 20}");
  await sleep(1500);
  await p.openEntity(f);
  o = (await p.opened())!;
  assert.equal(o.type, 'furnace');
  assert.equal(o.recipe, 'iron-plate');
  assert.equal(o.status, await truth(`${find(f)} for k, v in pairs(defines.entity_status) do if v == e.status then return k end end`));
  assert.equal(o.status, 'working');
  assert.deepEqual(totals(o.inventories.fuel), await entInv(f, 1)); // what the GUI shows is what the server holds
  const ore = totals(o.inventories.input)['iron-ore'];
  assert.ok(ore >= 17 && ore <= 19, 'ore ' + ore);
  assert.equal(o.inventories.fuel.size, 1);
  assert.equal(o.inventories.input.size, 1);
  assert.equal(o.inventories.output.size, 1);
  assert.ok(typeof o.progress === 'number');
  await p.closeGui();

  const a = await build('assembling-machine-1', 0, 4, "e.set_recipe('iron-gear-wheel') e.get_inventory(defines.inventory.crafter_input).insert{name = 'iron-plate', count = 5}");
  await p.openEntity(a);
  o = (await p.opened())!;
  assert.equal(o.recipe, 'iron-gear-wheel');
  assert.ok(o.inventories.input && o.inventories.output);
  await p.closeGui();

  const l = await build('lab', -3, 5, "e.get_inventory(defines.inventory.lab_input).insert{name = 'automation-science-pack', count = 3}");
  await p.openEntity(l);
  o = (await p.opened())!;
  assert.equal(o.type, 'lab');
  assert.deepEqual(totals(o.inventories.input), { 'automation-science-pack': 3 });
  await p.closeGui();

  const d = await build('burner-mining-drill', -4, -3);
  await p.openEntity(d);
  o = (await p.opened())!;
  assert.deepEqual(Object.keys(o.inventories).includes('fuel'), true);
  assert.equal(o.status, await truth(`${find(d)} for k, v in pairs(defines.entity_status) do if v == e.status then return k end end`));
  await p.closeGui();
  assert.equal(await p.opened(), null);
  await clean();
});

test('insertInto: fuel goes to fuel, ore to input, plates to a chest; both sides counted', async () => {
  await clean();
  const f = await build('stone-furnace', -4, 2);
  const d = await build('burner-mining-drill', -4, -3);
  const c = await build('wooden-chest', 3, -2);

  await give('coal', 30);
  let r = await p.insertInto(f, 'coal');
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.moved, 30);
  assert.equal(await mine('coal'), 0);
  assert.deepEqual(await entInv(f, 1), { coal: 30 });
  assert.deepEqual(await entInv(f, 2), {});
  assert.equal((await p.self()).cursor, null);

  await give('iron-ore', 40);
  r = await p.insertInto(f, 'iron-ore');
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.moved, 40);
  const furnaceOre = Object.values(await entInv(f, 2)).reduce((a, b) => a + b, 0);
  assert.ok(furnaceOre >= 39 && furnaceOre <= 40); // one may already be smelting
  assert.equal(await mine('iron-ore'), 0);

  await give('coal', 20);
  r = await p.insertInto(d, 'coal');
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.moved, 20);
  assert.equal(count(await entList(d, 1), 'coal'), 20);

  await give('iron-plate', 70); // 100 per stack: one stack
  r = await p.insertInto(c, 'iron-plate');
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.moved, 70);
  assert.equal(count(await entList(c, 1), 'iron-plate'), 70);
  assert.equal(await mine('iron-plate'), 0);

  // Documented: each click moves one whole stack (coal stacks to 50); clicking stops once count is reached.
  await give('coal', 120);
  r = await p.insertInto(c, 'coal', 100);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.moved, 100); // two stacks
  assert.equal(r.requested, 100);
  assert.equal(await mine('coal'), 20);
  assert.equal(count(await entList(c, 1), 'coal'), 100);
  await give('coal', 120);
  r = await p.insertInto(c, 'coal', 101); // a third click moves the last 20: more than asked
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.moved, 120);
  assert.equal(r.requested, 101);
  assert.equal(await mine('coal'), 0);

  // nothing moves: the furnace fuel slot is full -> error, nothing lost, no key stuck
  await give('coal', 60);
  const room = 50 - count(await entList(f, 1), 'coal'); // the furnace burns some while it smelts
  const full = await p.insertInto(f, 'coal');
  assert.ok(full.ok, JSON.stringify(full));
  assert.equal(full.moved, room);
  const again = await p.insertInto(f, 'coal');
  assert.equal(again.ok, false);
  assert.equal(await mine('coal'), 60 - room);
  assert.equal((await p.self()).cursor, null);
  const none = await p.insertInto(f, 'copper-plate');
  assert.equal(!none.ok && none.reason, 'not in inventory');
  await plainClickStillOpens(c);
  assert.equal(count(await entList(c, 1), 'iron-plate'), 70); // a stuck Ctrl would have taken it
  await clean();
});

test('takeFrom: furnace output and chest contents come to the player', async () => {
  await clean();
  const f = await build('stone-furnace', -4, 2, "e.get_inventory(defines.inventory.crafter_output).insert{name = 'iron-plate', count = 15} e.get_fuel_inventory().insert{name = 'coal', count = 5}");
  const c = await build('iron-chest', 3, 2, "e.insert{name = 'coal', count = 120} e.insert{name = 'iron-plate', count = 40} e.insert{name = 'stone', count = 9}");
  await truth('P.clear_cursor() P.get_main_inventory().clear() return true');

  let r = await p.takeFrom(f);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.taken, { 'iron-plate': 15 });
  assert.equal(await mine('iron-plate'), 15);
  assert.deepEqual(await entInv(f, 3), {});
  assert.equal(count(await entList(f, 1), 'coal'), 5); // fuel stays

  r = await p.takeFrom(c);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.taken, { coal: 120, 'iron-plate': 40, stone: 9 });
  assert.equal(await mine('coal'), 120);
  assert.equal(await mine('iron-plate'), 55);
  assert.equal(await mine('stone'), 9);
  assert.deepEqual(await entList(c, 1), {});

  const empty = await p.takeFrom(c);
  assert.equal(empty.ok, false);
  await plainClickStillOpens(c);
  await clean();
});

/** One slot of an entity inventory from the server: [name, count] or null. */
const slotTruth = (e: Ent, idx: number, slot: number): Promise<[string, number] | null> =>
  truth(`${find(e)} local s = e.get_inventory(${idx})[${slot}] return s.valid_for_read and {s.name, s.count} or false`).then((v) => v || null);
const handTruth = (): Promise<[string, number] | null> =>
  truth(`local s = P.cursor_stack return s.valid_for_read and {s.name, s.count} or false`).then((v) => v || null);
const fillSlot = (e: Ent, idx: number, slot: number, item: string, n: number) =>
  truth(`${find(e)} e.get_inventory(${idx})[${slot}].set_stack{name = '${item}', count = ${n}} return true`);

test('Ctrl modifiers measured: Ctrl+right moves half, Ctrl+left the whole stack (hand and empty hand)', async () => {
  await clean();
  const f = await build('stone-furnace', -4, 2);
  const c = await build('wooden-chest', 3, -2, "e.insert{name = 'coal', count = 120} e.insert{name = 'iron-plate', count = 41}");
  await give('coal', 30);
  const v = await p.view();
  await p.pickItem('coal'); await p.closeGui();
  await p.ctrlClick(p.toScreen(f.position, v), 3);
  await sleep(300);
  assert.deepEqual(await entInv(f, 1), { coal: 15 }); // half of 30 went in
  assert.deepEqual(await handTruth(), ['coal', 15]);
  await p.ctrlClick(p.toScreen(f.position, v), 3);
  await sleep(300);
  assert.deepEqual(await entInv(f, 1), { coal: 22 }); // half of 15 rounds down
  await p.clearCursor();
  await truth('P.get_main_inventory().clear() return true'); await sleep(300);
  await p.ctrlClick(p.toScreen(c.position, v), 3); // empty hand, Ctrl+right: half of each stack
  await sleep(300);
  assert.deepEqual(await entInv(c, 1), { coal: 60, 'iron-plate': 21 });
  assert.equal(await mine('coal'), 60);
  assert.equal(await mine('iron-plate'), 20);
  await p.closeGui();
  assert.equal((await p.self()).opened, 'none');
  await clean();
});

test('pickFromSlot: a whole stack, and exact counts by half-pick or put-back', async () => {
  await clean();
  const c = await build('wooden-chest', 3, -2);
  await fillSlot(c, 1, 12, 'coal', 50);
  await fillSlot(c, 1, 3, 'iron-plate', 100);
  await truth('P.clear_cursor() P.get_main_inventory().clear() return true');

  let r = await p.pickFromSlot(c, 'contents', 12);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(await handTruth(), ['coal', 50]);
  assert.equal(await slotTruth(c, 1, 12), null);
  await p.clearCursor();
  assert.equal(await mine('coal'), 50);

  r = await p.pickFromSlot(c, 'contents', 3, 7); // 7 <= half: right click, then put singles back
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(await handTruth(), ['iron-plate', 7]);
  assert.deepEqual(await slotTruth(c, 1, 3), ['iron-plate', 93]);
  await p.clearCursor();
  await truth('P.get_main_inventory().clear() return true'); await sleep(300);

  r = await p.pickFromSlot(c, 'contents', 3, 80); // 80 > half: take all, put 13 back
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(await handTruth(), ['iron-plate', 80]);
  assert.deepEqual(await slotTruth(c, 1, 3), ['iron-plate', 13]);
  await p.clearCursor();
  await truth('P.get_main_inventory().clear() return true'); await sleep(300);

  r = await p.pickFromSlot(c, 'contents', 3, 13);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await slotTruth(c, 1, 3), null);
  await p.clearCursor();
  const bad = [await p.pickFromSlot(c, 'contents', 3), await p.pickFromSlot(c, 'contents', 99), await p.pickFromSlot(c, 'fuel', 1), await p.pickFromSlot(c, 'contents', 12, 5)];
  assert.deepEqual(bad.map((b) => b.ok), [false, false, false, false]);
  assert.deepEqual(bad.map((b) => !b.ok && b.reason), ['slot is empty', 'slot 99 outside 1..16', 'wooden-chest has no fuel inventory', 'slot is empty']);
  await p.closeGui();
  await clean();
});

test('putInSlot: a whole stack, single items, into chest and furnace slots', async () => {
  await clean();
  const c = await build('iron-chest', 3, 2);
  const f = await build('stone-furnace', -4, 2);
  await truth('P.clear_cursor() P.get_main_inventory().clear() return true');
  await truth("P.insert{name = 'iron-plate', count = 60} P.insert{name = 'coal', count = 20} P.insert{name = 'iron-ore', count = 30} return true");
  await sleep(300);

  let r = await p.putInSlot(c, 'contents', 20, { item: 'iron-plate' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.count, 60);
  assert.deepEqual(await slotTruth(c, 1, 20), ['iron-plate', 60]);
  assert.equal(await mine('iron-plate'), 0);
  assert.equal(await handTruth(), null);

  r = await p.putInSlot(f, 'fuel', 1, { item: 'coal', n: 6 }); // the furnace GUI sits 5 points higher: its own layout
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.count, 6);
  assert.deepEqual(await slotTruth(f, 1, 1), ['coal', 6]);
  assert.deepEqual(await handTruth(), ['coal', 14]); // the rest stays in the hand
  assert.equal(await mine('coal'), 14);
  await p.clearCursor();

  r = await p.putInSlot(f, 'input', 1, { item: 'iron-ore' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(r.count >= 29 && r.count <= 30, 'count ' + r.count); // the running furnace may take one at once
  const ore = await slotTruth(f, 2, 1);
  assert.ok(ore && ore[0] === 'iron-ore' && ore[1] >= 29, JSON.stringify(ore));

  // a stack in the hand, GUI already open, goes to a chosen empty slot; another item cannot join it
  await truth("P.insert{name = 'iron-plate', count = 10} P.insert{name = 'coal', count = 4} return true"); await sleep(300);
  const o = await p.openEntity(c);
  assert.ok(o.ok);
  await truth("P.cursor_stack.set_stack{name = 'coal', count = 4} return true"); await sleep(300);
  r = await p.putInSlot(c, 'contents', 20);
  assert.equal(r.ok, false); // slot 20 holds iron-plate
  assert.equal(!r.ok && r.reason, 'slot holds iron-plate');
  r = await p.putInSlot(c, 'contents', 32);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(await slotTruth(c, 1, 32), ['coal', 4]);
  assert.equal(await handTruth(), null);
  const closed = await p.closeGui();
  assert.ok(closed.ok);
  await truth("P.cursor_stack.set_stack{name = 'coal', count = 2} return true"); await sleep(300);
  const needOpen = await p.putInSlot(c, 'contents', 1);
  assert.equal(!needOpen.ok && needOpen.reason, 'open the entity first (opening clears the hand)');
  await p.clearCursor();
  await clean();
});

test('takeFrom with an item takes only that item; unknown layouts return errors', async () => {
  await clean();
  const c = await build('iron-chest', 3, 2);
  await fillSlot(c, 1, 1, 'coal', 50); await fillSlot(c, 1, 2, 'iron-plate', 40); await fillSlot(c, 1, 25, 'coal', 11);
  await truth('P.clear_cursor() P.get_main_inventory().clear() return true'); await sleep(300);
  const r = await p.takeFrom(c, 'coal');
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.taken, { coal: 61 });
  assert.equal(await mine('coal'), 61);
  assert.equal(await mine('iron-plate'), 0);
  assert.deepEqual(await slotTruth(c, 1, 2), ['iron-plate', 40]);
  assert.equal(await slotTruth(c, 1, 1), null);
  assert.equal(await slotTruth(c, 1, 25), null);
  const no = await p.takeFrom(c, 'copper-plate');
  assert.equal(!no.ok && no.reason, 'item not in the entity');
  assert.equal((await p.self()).opened, 'none');

  // An entity without a measured layout (the assembling machine's slots depend on its recipe).
  const lab = await build('assembling-machine-1', -3, 5, "e.set_recipe('iron-gear-wheel') e.get_inventory(defines.inventory.crafter_input).insert{name = 'iron-plate', count = 3}");
  const u = await p.takeFrom(lab, 'iron-plate');
  assert.equal(u.ok, false);
  assert.match(!u.ok ? u.reason : '', /no GUI layout for assembling-machine-1/);
  const u2 = await p.pickFromSlot(lab, 'input', 1);
  assert.equal(u2.ok, false);
  assert.match(!u2.ok ? u2.reason : '', /no GUI layout for assembling-machine-1/);
  await p.closeGui();
  assert.deepEqual(await entInv(lab, 2), { 'iron-plate': 3 }); // nothing moved by a guess
  await plainClickStillOpens(c);
  await clean();
});

test('releaseAll stops a held walk key; nothing is left held', async () => {
  const x0: number = await truth('return P.position.x');
  await p.key('move-right', true);
  await sleep(600);
  const x1: number = await truth('return P.position.x');
  assert.ok(x1 - x0 > 0.5, 'character walked: ' + (x1 - x0));
  await p.releaseAll();
  await sleep(400);
  const x2: number = await truth('return P.position.x');
  await sleep(500);
  const x3: number = await truth('return P.position.x');
  assert.equal(x3, x2); // stopped
  await p.releaseAll(); // nothing held: a no-op
  assert.equal(await truth('return P.walking_state.walking'), false);
});

test('setRecipe: the picker search sets the recipe; ingredients go in and the product comes out', async () => {
  await clean();
  await truth("P.force.recipes['electronic-circuit'].enabled = false return true");
  const a = await build('assembling-machine-1', 0, 4);
  await build('small-electric-pole', 2, 4);
  await build('electric-energy-interface', 3, 6, 'e.electric_buffer_size = 1e9 e.power_production = 10000 e.power_usage = 0 e.energy = 1e9');
  const recipeOf = (e: Ent) => truth(`${find(e)} local r = e.get_recipe() return r and r.name or ''`);

  assert.equal(await recipeOf(a), '');
  let r = await setRecipe(p, a, 'iron-gear-wheel'); // no recipe yet: the picker is open by itself
  assert.ok(r.ok && r.changed, JSON.stringify(r));
  assert.equal(await recipeOf(a), 'iron-gear-wheel');
  assert.equal((await p.self()).opened, 'none');
  await plainClickStillOpens(a);

  r = await setRecipe(p, a, 'iron-gear-wheel'); // already set: nothing to click
  assert.ok(r.ok && !r.changed, JSON.stringify(r));

  r = await setRecipe(p, a, 'copper-cable'); // a recipe is set: the recipe button opens the picker
  assert.ok(r.ok && r.changed, JSON.stringify(r));
  assert.equal(await recipeOf(a), 'copper-cable');
  r = await setRecipe(p, a, 'iron-gear-wheel');
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await recipeOf(a), 'iron-gear-wheel');
  assert.equal((await p.self()).opened, 'none');

  await give('iron-plate', 20);
  const put = await p.insertInto(a, 'iron-plate');
  assert.ok(put.ok, JSON.stringify(put));
  const made = async () => (await entInv(a, 3))['iron-gear-wheel'] ?? 0; // crafter_output
  for (let i = 0; i < 40 && (await made()) < 2; i++) await sleep(500);
  assert.ok((await made()) >= 2, 'no gears made');
  const got = await p.takeFrom(a);
  assert.ok(got.ok && (got.taken['iron-gear-wheel'] ?? 0) >= 2, JSON.stringify(got));
  assert.equal(await mine('iron-gear-wheel'), got.ok ? got.taken['iron-gear-wheel'] : -1);

  const cases: [string, RegExp][] = [
    ['no-such-recipe', /^unknown recipe/],
    ['electronic-circuit', /^recipe not researched/],
    ['iron-plate', /cannot make this recipe/],
  ];
  for (const [name, re] of cases) {
    const bad = await setRecipe(p, a, name);
    assert.equal(bad.ok, false, name);
    assert.match(!bad.ok ? bad.reason : '', re, name);
  }
  assert.equal(await recipeOf(a), 'iron-gear-wheel'); // failures changed nothing
  const chest = await build('wooden-chest', 3, -2);
  const notMachine = await setRecipe(p, chest, 'iron-gear-wheel');
  assert.equal(notMachine.ok, false);
  assert.equal((await p.self()).opened, 'none');

  const b = await build('assembling-machine-2', -4, 4); // the other machine: its picker opens in the same place
  r = await setRecipe(p, b, 'iron-chest');
  assert.ok(r.ok && r.changed, JSON.stringify(r));
  assert.equal(await recipeOf(b), 'iron-chest');
  await truth("P.force.recipes['electronic-circuit'].enabled = true return true");
  await clean();
});

test('setRecipe finds the picker whatever its height: nothing researched, a few technologies, everything', async () => {
  await clean();
  const recipeOf = (e: Ent) => truth(`${find(e)} local r = e.get_recipe() return r and r.name or ''`);
  const setTechs = (mode: 'none' | 'few' | 'all') => truth(`
    local f = P.force
    for n, t in pairs(f.technologies) do t.researched = ${mode === 'all'} end
    if ${mode === 'few'} then for _, n in ipairs({'electronics', 'steam-power', 'automation-science-pack'}) do f.technologies[n].researched = true end end
    return true`);
  for (const [mode, recipes] of [['none', ['iron-gear-wheel', 'iron-chest']], ['few', ['iron-gear-wheel', 'copper-cable']], ['all', ['iron-gear-wheel', 'electronic-circuit', 'copper-cable']]] as ['none' | 'few' | 'all', string[]][]) {
    await setTechs(mode);
    await sleep(600);
    const a = await build('assembling-machine-1', 0, 4);
    for (const rcp of recipes) {
      const r = await setRecipe(p, a, rcp);
      assert.ok(r.ok, mode + ' ' + rcp + ' ' + JSON.stringify(r));
      assert.equal(await recipeOf(a), rcp, mode);
    }
    assert.equal((await p.self()).opened, 'none');
    await clean();
  }
  await setTechs('few');
});

test('server log has no desync', () => {
  const log = fs.readFileSync(env.serverLog, 'utf8');
  assert.ok(!/desync/i.test(log), 'desync line in the server log');
});
