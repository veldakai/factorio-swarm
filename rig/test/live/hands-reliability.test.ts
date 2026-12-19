// Live: regressions for the hand and sense defects the seed study found (docs/environment.md, hands).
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
