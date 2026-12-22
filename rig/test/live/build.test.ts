// Live: placing with a direction, rotating and picking up entities, by input only; ground truth over RCON.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { DIR_NUM } from '../../src/build.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));

/** Clean ground east of the arena: no entities, and the items the test needs in the bag. */
async function ground(items: Record<string, number>) {
  const home = await arena(truth, { x: 0, y: 24 });
  const bx = Math.floor(home.x) + 4, by = Math.floor(home.y);
  await truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{area = {{${bx - 12}, ${by - 10}}, {${bx + 12}, ${by + 10}}}, force = P.force}) do if e.type ~= 'character' then e.destroy() end end
    for _, e in ipairs(s.find_entities_filtered{area = {{${bx - 12}, ${by - 10}}, {${bx + 12}, ${by + 10}}}, type = {'tree', 'simple-entity'}}) do e.destroy() end
    ${Object.entries(items).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')}
    return true`);
  await settle();
  return { bx: bx + 0.5, by: by + 0.5 };
}
const dirAt = (name: string, x: number, y: number) =>
  truth(`local e = P.surface.find_entities_filtered{name = '${name}', position = {${x}, ${y}}, radius = 0.6}[1] return e and e.direction or -1`);
const count = (item: string) => truth(`return P.get_main_inventory().get_item_count('${item}') + (P.cursor_stack.valid_for_read and P.cursor_stack.name == '${item}' and P.cursor_stack.count or 0)`);

test('place a belt in each of the four directions, one stack kept in the hand', async () => {
  const { bx, by } = await ground({ 'transport-belt': 20 });
  const t0 = Date.now();
  for (const [i, d] of (['east', 'south', 'west', 'north', 'south'] as const).entries()) {
    const r = await p.place('transport-belt', { x: bx + i, y: by }, { direction: d, keepCursor: true });
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.direction, d);
    assert.equal(await dirAt('transport-belt', bx + i, by), DIR_NUM[d], `server direction of belt ${i}`);
  }
  console.log(`  5 belts with direction: ${Date.now() - t0} ms`);
  await p.clearCursor();
});

test('place an inserter: the arm picks up and drops where the direction says', async () => {
  const { bx, by } = await ground({ inserter: 4 });
  const r = await p.place('inserter', { x: bx, y: by }, { direction: 'east' });
  assert.ok(r.ok, JSON.stringify(r));
  const ends = await truth(`local e = P.surface.find_entities_filtered{name = 'inserter', position = {${bx}, ${by}}, radius = 0.5}[1] return {e.pickup_position, e.drop_position}`);
  // Entity direction east: it takes from the tile on its east side and drops on the west side (measured: pickup lies in the entity's direction).
  assert.ok(ends[0].x > bx + 0.5 && ends[1].x < bx - 0.5, JSON.stringify(ends));
});

test('rotate an existing entity with R and verify; a neighbour may block a long entity', async () => {
  const { bx, by } = await ground({ 'transport-belt': 4, boiler: 1, 'wooden-chest': 1 });
  const b = await p.place('transport-belt', { x: bx, y: by });
  assert.ok(b.ok && b.entity.direction === 0, JSON.stringify(b));
  const r = await p.rotateEntity(b.entity, 'west');
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await dirAt('transport-belt', bx, by), DIR_NUM.west);
  assert.equal((await p.self()).cursor, null);
  // Already there: nothing is pressed.
  const again = await p.rotateEntity(r.entity, 'west');
  assert.ok(again.ok);
  // A chest cannot be rotated.
  const c = await p.place('wooden-chest', { x: bx + 2, y: by });
  assert.ok(c.ok);
  const bad = await p.rotateEntity(c.entity, 'east');
  assert.ok(!bad.ok && /cannot be rotated/.test(bad.reason), JSON.stringify(bad));
  // A boiler turned east needs 2 x 3 tiles: a chest beside it (south of it) blocks the turn.
  await truth(`P.surface.create_entity{name = 'boiler', position = {${bx}, ${by - 5}}, direction = 0, force = P.force}
    P.surface.create_entity{name = 'wooden-chest', position = {${bx - 1.5}, ${by - 3.5}}, force = P.force} return true`);
  await settle();
  const [boiler] = await p.nearby(3, { names: ['boiler'], center: { x: bx, y: by - 5 } });
  const blocked = await p.rotateEntity(boiler, 'east');
  assert.ok(!blocked.ok, JSON.stringify(blocked));
});

test('pick up a misplaced entity: gone on the server, item back in the bag', async () => {
  const { bx, by } = await ground({ 'transport-belt': 5 });
  const placed = await p.place('transport-belt', { x: bx, y: by }, { direction: 'south' });
  assert.ok(placed.ok);
  const before = await count('transport-belt');
  const r = await p.pickUpEntity(placed.entity);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await count('transport-belt'), before + 1);
  assert.equal(await dirAt('transport-belt', bx, by), -1);
  const gone = await p.pickUpEntity(placed.entity);
  assert.ok(!gone.ok && gone.reason === 'not found', JSON.stringify(gone));
});

test('failure paths: blocked tile names the neighbour, item not in inventory, bad direction, nothing held after', async () => {
  const { bx, by } = await ground({ 'transport-belt': 5, 'wooden-chest': 1 });
  const chest = await p.place('wooden-chest', { x: bx, y: by });
  assert.ok(chest.ok);
  const blocked = await p.place('transport-belt', { x: bx, y: by }, { direction: 'east' });
  assert.ok(!blocked.ok && /in the way/.test(blocked.reason) && /wooden-chest/.test(blocked.reason), JSON.stringify(blocked));
  const none = await p.place('inserter', { x: bx + 2, y: by }, { direction: 'east' });
  assert.ok(!none.ok && /not in inventory/.test(none.reason), JSON.stringify(none));
  const odd = await p.place('transport-belt', { x: bx + 2, y: by }, { direction: 'up' as any });
  assert.ok(!odd.ok && /unknown direction/.test(odd.reason), JSON.stringify(odd));
  const s = await p.self();
  assert.equal(s.cursor, null, 'hand is empty after failures');
  assert.equal(s.opened, 'none');
});

test('a kept hand is not touched when the placed entity faces wrong; the cursor still holds the stack', async () => {
  const { bx, by } = await ground({ 'transport-belt': 10 });
  assert.ok((await p.pickItem('transport-belt')).ok); // a stack in hand whose direction this Player did not set
  await p.closeGui();
  const r = await p.place('transport-belt', { x: bx, y: by }, { direction: 'east', keepCursor: true });
  assert.ok(!r.ok && /hand is kept/.test(r.reason), JSON.stringify(r));
  assert.equal((await p.self()).cursor?.name, 'transport-belt');
  await p.clearCursor();
});

test('insertInto puts exactly the fuel count asked for, not the stack', async () => {
  const { bx, by } = await ground({ 'burner-inserter': 1, coal: 20 });
  const ins = await p.place('burner-inserter', { x: bx, y: by }, { direction: 'east' });
  assert.ok(ins.ok);
  const r = await p.insertInto(ins.entity, 'coal', 3);
  assert.ok(r.ok && r.moved === 3, JSON.stringify(r));
  assert.equal(await truth(`return P.surface.find_entities_filtered{name = 'burner-inserter', position = {${bx + 0.5}, ${by + 0.5}}, radius = 1}[1].get_fuel_inventory().get_item_count('coal')`), 3);
  assert.equal(await count('coal'), 17);
  assert.equal((await p.self()).cursor, null);
});

test('insertInto with a count goes where the target says, exactly that many: chest, furnace fuel, drill fuel, boiler fuel, furnace ore', async () => {
  const { bx, by } = await ground({});
  const spots: Record<string, [string, number, number]> = {
    chest: ['wooden-chest', 4.5, -4.5], furnace: ['stone-furnace', 8, -4], drill: ['burner-mining-drill', 12, -4], boiler: ['boiler', 5, -8],
  };
  await truth(`local s = P.surface
    ${Object.values(spots).map(([n, dx, dy]) => `s.create_entity{name = '${n}', position = {${bx} + ${dx}, ${by} + ${dy}}, force = P.force}`).join(' ')}
    return true`);
  await settle();
  const get = async (name: string, inv: string) => truth(`local e = P.surface.find_entities_filtered{name = '${name}', position = {${bx}, ${by - 6}}, radius = 20}[1]
    local i = e.${inv} return i and i.get_item_count('coal') or -1`);
  const ent = async (name: string) => { const e = (await p.nearby(25, { names: [name], center: { x: bx, y: by - 6 } }))[0]; await p.walkTo({ x: e.position.x, y: e.position.y + 3 }, 1); return e; };
  const bag = async (item: string) => truth(`return P.get_main_inventory().get_item_count('${item}')`);
  const fill = async (item: string, n: number) => { await truth(`P.clear_cursor() P.get_main_inventory().clear() P.insert{name = '${item}', count = ${n}} return true`); await settle(400); };

  await fill('coal', 20);
  let r = await p.insertInto(await ent('wooden-chest'), 'coal', 7);
  assert.ok(r.ok && r.moved === 7, 'chest: ' + JSON.stringify(r));
  assert.equal(await get('wooden-chest', 'get_inventory(defines.inventory.chest)'), 7);
  assert.equal(await bag('coal'), 13);
  // a second call tops up the slot that already holds coal
  r = await p.insertInto(await ent('wooden-chest'), 'coal', 2);
  assert.ok(r.ok && r.moved === 2, 'chest again: ' + JSON.stringify(r));
  assert.equal(await get('wooden-chest', 'get_inventory(defines.inventory.chest)'), 9);

  for (const [name, count] of [['stone-furnace', 3], ['burner-mining-drill', 4], ['boiler', 5]] as const) {
    await fill('coal', 20);
    r = await p.insertInto(await ent(name), 'coal', count);
    assert.ok(r.ok && r.moved === count, name + ': ' + JSON.stringify(r));
    assert.equal(await get(name, 'get_fuel_inventory()'), count, name);
    assert.equal(await bag('coal'), 20 - count, name);
  }

  await fill('iron-ore', 20);
  r = await p.insertInto(await ent('stone-furnace'), 'iron-ore', 6);
  assert.ok(r.ok && r.moved === 6, 'furnace ore: ' + JSON.stringify(r));
  const ore = await truth(`local e = P.surface.find_entities_filtered{name = 'stone-furnace', position = {${bx}, ${by - 6}}, radius = 20}[1] return e.get_inventory(defines.inventory.crafter_input).get_item_count('iron-ore')`);
  assert.ok(ore >= 5 && ore <= 6, 'ore in the furnace (one may be smelting): ' + ore);
  await settle(600);
  const srcNow = await truth(`local e = P.surface.find_entities_filtered{name = 'stone-furnace', position = {${bx}, ${by - 6}}, radius = 20}[1] return {e.get_inventory(defines.inventory.crafter_input).get_item_count('iron-ore'), e.get_inventory(defines.inventory.crafter_output).get_item_count('iron-plate'), P.cursor_stack.valid_for_read}`);
  assert.equal(await bag('iron-ore'), 14, JSON.stringify(srcNow));
  assert.equal((await p.self()).cursor, null);
  assert.equal((await p.self()).opened, 'none');
});

test('insertInto without a count still moves the whole stack into a chest', async () => {
  const { bx, by } = await ground({ coal: 12 });
  await truth(`P.surface.create_entity{name = 'wooden-chest', position = {${bx + 3.5}, ${by + 0.5}}, force = P.force} return true`);
  await settle();
  const chest = (await p.nearby(10, { names: ['wooden-chest'], center: { x: bx + 3.5, y: by + 0.5 } }))[0];
  await p.walkTo({ x: bx + 3.5, y: by + 3.5 }, 1);
  const r = await p.insertInto(chest, 'coal');
  assert.ok(r.ok && r.moved === 12, JSON.stringify(r));
});
