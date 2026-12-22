// Live: regressions for the hand and sense defects the seed study found (docs/environment.md, hands).
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import * as senses from '../../src/senses.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.closeGui().catch(() => {}); await p.closeMap().catch(() => {}); p.close(); ctx.rcon.close(); });
await arena(truth);

test('senses do not throw while the character is missing; ready() says why, then succeeds', async () => {
  // A client that has just joined has no character. The server can take it away the same way (spectator).
  await truth('storage.test_char = P.character P.set_controller{type = defines.controllers.spectator} return true');
  try {
    await p.until(() => senses.self(p.bridge, p.name).then((s) => s.reach, () => 'threw'), (r) => r !== 'threw' && r === null, 3000);
    const s = await p.self(); // used to throw "senses: lua: No manual crafter."
    assert.equal(s.reach, null);
    assert.equal(s.health, null);
    assert.deepEqual(s.crafting, []);
    const r = await p.ready(1200);
    assert.ok(!r.ok);
    assert.match((r as { reason: string }).reason, /not ready after .*character has not appeared/);
  } finally {
    await truth('P.set_controller{type = defines.controllers.character, character = storage.test_char} return true');
  }
  const r = await p.ready(10_000);
  assert.ok(r.ok, JSON.stringify(r));
});

// Two machines touching, a drill on ore beside a furnace (the s404 pair at (2,-67) and (2,-69)).
const pair = async () => {
  const home = await arena(truth);
  const bx = Math.floor(home.x) + 8, by = Math.floor(home.y) - 8;
  await truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{area = {{${bx - 8}, ${by - 8}}, {${bx + 8}, ${by + 8}}}, name = {'stone-furnace', 'burner-mining-drill', 'stone'}}) do e.destroy() end
    for dx = -3, 3 do for dy = -2, 3 do s.create_entity{name = 'stone', position = {${bx} + dx + 0.5, ${by} + dy - 0.5}, amount = 500} end end
    s.create_entity{name = 'burner-mining-drill', position = {${bx}, ${by}}, force = P.force}
    s.create_entity{name = 'stone-furnace', position = {${bx}, ${by - 2}}, force = P.force}
    return true`);
  await new Promise((r) => setTimeout(r, 400));
  await p.walkTo({ x: bx + 3, y: by + 3 }, 0.7);
  const es = await p.nearby(8, { names: ['stone-furnace', 'burner-mining-drill'] });
  return { drill: es.find((e) => e.name === 'burner-mining-drill')!, furnace: es.find((e) => e.name === 'stone-furnace')!, bx, by };
};

test('open_entity: a position rounded to 0.1 (as the look tools print it) still opens that entity', async () => {
  const { drill, furnace } = await pair();
  for (const e of [drill, furnace]) {
    const off = { name: e.name, position: { x: e.position.x + 0.04, y: e.position.y - 0.3 } }; // within the entity, not its exact position
    const r = await p.openEntity(off);
    assert.ok(r.ok, `${e.name}: ${JSON.stringify(r)}`);
    assert.equal(r.ok && r.opened.name, e.name);
    await p.closeGui();
  }
});

test('open_entity: touching machines, alternating, with the mouse resting on the neighbour first', async () => {
  const { drill, furnace } = await pair();
  for (let i = 0; i < 6; i++) {
    for (const [e, other] of [[drill, furnace], [furnace, drill]] as const) {
      await p.hover(other.position); // the mouse starts over the neighbour
      const r = await p.openEntity(e);
      assert.ok(r.ok, `round ${i} ${e.name}: ${JSON.stringify(r)}`);
      assert.equal(r.ok && r.opened.name, e.name);
      await p.closeGui();
    }
  }
});

test('mine with a GUI open closes it first; mining out of reach or a missing tile fails fast with a reason', async () => {
  const home = await arena(truth);
  const at = { x: Math.floor(home.x) + 3.5, y: Math.floor(home.y) + 2.5 };
  await truth(`P.surface.create_entity{name = 'big-rock', position = {${at.x}, ${at.y}}} return true`);
  await truth(`P.get_main_inventory().insert{name = 'iron-chest', count = 1} P.surface.create_entity{name = 'iron-chest', position = {${at.x - 6}, ${at.y}}, force = P.force} return true`);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok((await p.openInventory()).ok);
  const [rock] = await p.nearby(2, { center: at, names: ['big-rock'] });
  const r = await p.mine(rock); // used to fail with "not selectable" while the character screen covered the cursor
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal((await p.self()).opened, 'none');
  const t0 = Date.now();
  const gone = await p.mine({ name: 'big-rock', position: at });
  assert.ok(!gone.ok && gone.reason === 'not found', JSON.stringify(gone));
  assert.ok(Date.now() - t0 < 3000);
  // select() refuses with a reason while a GUI is open
  await p.openInventory();
  const [chest] = await p.nearby(10, { names: ['iron-chest'] });
  const s = await p.select(chest);
  assert.ok(!s.ok && /a GUI is open/.test(s.reason), JSON.stringify(s));
  await p.closeGui();
});

test('burner machines: fuel can be put in and taken back by slot (drill, boiler, burner inserter); lab science slot', async () => {
  // The dialogs are centred and grow with what is unlocked (blueprint buttons, bonus rows): the layouts were measured on a new game.
  await truth('P.force.reset() return true');
  const home = await arena(truth);
  const bx = Math.floor(home.x) + 6, by = Math.floor(home.y) - 8;
  await truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{position = P.position, radius = 70, name = {'burner-mining-drill', 'boiler', 'burner-inserter', 'lab'}}) do e.destroy() end
    for dx = -3, 3 do for dy = -2, 3 do s.create_entity{name = 'stone', position = {${bx} + dx + 0.5, ${by} + dy - 0.5}, amount = 500} end end
    s.create_entity{name = 'burner-mining-drill', position = {${bx}, ${by}}, force = P.force}
    s.create_entity{name = 'boiler', position = {${bx + 8}, ${by}}, force = P.force}
    s.create_entity{name = 'burner-inserter', position = {${bx + 8.5}, ${by + 5.5}}, force = P.force}
    s.create_entity{name = 'lab', position = {${bx - 8.5}, ${by + 0.5}}, force = P.force}
    P.get_main_inventory().insert{name = 'coal', count = 40} P.get_main_inventory().insert{name = 'automation-science-pack', count = 10}
    return true`);
  await new Promise((r) => setTimeout(r, 500));
  const count = (name: string, inv: string) => truth(`local e = P.surface.find_entities_filtered{name = '${name}', position = P.position, radius = 60}[1]
    return e.get_inventory(defines.inventory.${inv}) and e.get_inventory(defines.inventory.${inv}).get_item_count() or e.get_fuel_inventory().get_item_count()`);
  for (const name of ['burner-mining-drill', 'boiler', 'burner-inserter']) {
    await truth(`P.get_main_inventory().insert{name = 'coal', count = 20} return true`); // insertInto moved a whole stack last round
    await new Promise((r) => setTimeout(r, 200));
    const [e] = await p.nearby(80, { names: [name] });
    await p.walkTo({ x: e.position.x + 3, y: e.position.y + 3.5 }, 1.5);
    const [at] = await p.nearby(80, { names: [name] });
    const put = await p.putInSlot(at, 'fuel', 1, { item: 'coal', n: 5 });
    assert.ok(put.ok, `${name} put: ${JSON.stringify(put)}`); // used to fail: no GUI layout for ${name} fuel
    assert.equal(await truth(`return P.surface.find_entities_filtered{name = '${name}', position = P.position, radius = 60}[1].get_fuel_inventory().get_item_count('coal')`) >= 4, true); // a running machine burns some
    await p.clearCursor();
    const got = await p.pickFromSlot(at, 'fuel', 1, 3);
    assert.ok(got.ok && got.count === 3, `${name} pick: ${JSON.stringify(got)}`);
    assert.ok((await truth(`return P.surface.find_entities_filtered{name = '${name}', position = P.position, radius = 60}[1].get_fuel_inventory().get_item_count('coal')`)) <= 2);
    await p.clearCursor();
    await p.closeGui();
    const ins = await p.insertInto(at, 'coal', 4);
    assert.ok(ins.ok, `${name} insert: ${JSON.stringify(ins)}`);
  }
  const [lab] = await p.nearby(80, { names: ['lab'] });
  await p.walkTo({ x: lab.position.x + 3, y: lab.position.y + 3.5 }, 1.5);
  const [lab2] = await p.nearby(80, { names: ['lab'] });
  const put = await p.putInSlot(lab2, 'input', 1, { item: 'automation-science-pack', n: 2 });
  assert.ok(put.ok, JSON.stringify(put));
  assert.equal(await truth(`return P.surface.find_entities_filtered{name = 'lab', position = P.position, radius = 60}[1].get_inventory(defines.inventory.lab_input).get_item_count('automation-science-pack')`), 2);
  await p.clearCursor();
  await p.closeGui();
});

test('walkTo goes through a narrow gap in a long wall, and names the obstacle when there is no way', async () => {
  const home = await arena(truth);
  const cx = Math.floor(home.x), cy = Math.floor(home.y) - 6;
  const area = `{{${cx - 40}, ${cy - 3}}, {${cx + 40}, ${cy + 3}}}`;
  // A row of chests (1 x 1 tiles, collision 0.7, so neighbours leave 0.3: sealed) 60 tiles long with a gap of 1.3 tiles.
  await truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{area = ${area}, name = {'iron-chest', 'stone', 'big-rock', 'huge-rock'}}) do e.destroy() end
    for _, e in ipairs(s.find_entities_filtered{area = ${area}, type = 'tree'}) do e.destroy() end
    for k = 0, 29 do
      s.create_entity{name = 'iron-chest', position = {${cx} - 0.5 - k, ${cy} + 0.5}, force = P.force}
      s.create_entity{name = 'iron-chest', position = {${cx} + 1.5 + k, ${cy} + 0.5}, force = P.force}
    end
    return true`);
  await new Promise((r) => setTimeout(r, 400));
  const r = await p.walkTo({ x: cx + 0.5, y: cy - 6 }, 0.6, 40_000);
  assert.ok(r.ok, JSON.stringify(r));
  const back = await p.walkTo(home, 1, 40_000);
  assert.ok(back.ok, JSON.stringify(['back', back]));
  await truth(`P.surface.create_entity{name = 'iron-chest', position = {${cx} + 0.5, ${cy} + 0.5}, force = P.force} return true`); // seal it
  await new Promise((r2) => setTimeout(r2, 300));
  const blocked = await p.walkTo({ x: cx + 0.5, y: cy - 3 }, 0.5, 30_000);
  assert.ok(!blocked.ok, JSON.stringify(blocked));
  assert.match((blocked as { reason: string }).reason, /^(no path|stuck) \(.*iron-chest/);
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{area = ${area}, name = 'iron-chest'}) do e.destroy() end return true`);
});

test('place: a machine of that name already standing at the spot is "occupied", not a success', async () => {
  const home = await arena(truth);
  const at = { x: Math.floor(home.x) + 4, y: Math.floor(home.y) - 4 };
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{area = {{${at.x - 4}, ${at.y - 4}}, {${at.x + 4}, ${at.y + 4}}}, name = {'stone-furnace'}}) do e.destroy() end
    P.surface.create_entity{name = 'stone-furnace', position = {${at.x}, ${at.y}}, force = 'enemy'} -- not ours, like another player's
    P.get_main_inventory().insert{name = 'stone-furnace', count = 2} return true`);
  await new Promise((r) => setTimeout(r, 400));
  const r = await p.place('stone-furnace', at);
  assert.ok(!r.ok && /^occupied by an existing stone-furnace/.test(r.reason), JSON.stringify(r)); // used to say ok with the old furnace
  assert.equal(await truth("return P.get_main_inventory().get_item_count('stone-furnace') + (P.cursor_stack.valid_for_read and P.cursor_stack.count or 0)"), 2);
  const free = { x: at.x + 4, y: at.y };
  const ok = await p.place('stone-furnace', free);
  assert.ok(ok.ok, JSON.stringify(ok));
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{area = {{${at.x - 6}, ${at.y - 6}}, {${at.x + 8}, ${at.y + 6}}}, name = 'stone-furnace'}) do e.destroy() end return true`);
});
