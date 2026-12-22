// Live: character screen (E) clicks by computed slot layout, building, hand-crafting.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); });
const home = await arena(truth);
await truth(`P.clear_cursor() P.insert{name = 'iron-chest', count = 5} P.insert{name = 'transport-belt', count = 10}
  P.insert{name = 'iron-plate', count = 20} P.insert{name = 'wood', count = 10} return true`);

test('every occupied inventory slot is clickable: click -> cursor holds that item', async () => {
  const slots: [number, string, number][] = await truth(`
    local inv, o = P.get_main_inventory(), {}
    for i = 1, #inv do if inv[i].valid_for_read then o[#o+1] = {i, inv[i].name, inv[i].count} end end return o`);
  for (const [, name, count] of slots.slice(0, 12)) {
    const r = await p.pickItem(name);
    assert.ok(r.ok, `${name}: ${JSON.stringify(r)}`);
    assert.equal(r.count, count);
    assert.equal(await truth('return P.cursor_stack.valid_for_read and P.cursor_stack.name'), name);
    assert.ok((await p.clearCursor()).ok);
  }
  assert.ok((await p.closeGui()).ok);
});

test('place an iron chest in the world', async () => {
  const at = { x: Math.floor(home.x) - 2.5, y: Math.floor(home.y) + 3.5 };
  const n0 = await truth(`return P.get_main_inventory().get_item_count('iron-chest')`);
  const r = await p.place('iron-chest', at);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await truth(`return #P.surface.find_entities_filtered{position = {${at.x}, ${at.y}}, radius = 0.3, name = 'iron-chest'}`), 1);
  assert.equal(await truth(`return P.get_main_inventory().get_item_count('iron-chest')`), n0 - 1);
  assert.equal((await p.self()).cursor, null);
});

test('hand-craft through the crafting panel search', async () => {
  const r = await p.craft('wooden-chest', 2);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.queued, 2);
  const q = await truth(`local n = 0 for _, it in ipairs(P.crafting_queue or {}) do if it.recipe == 'wooden-chest' then n = n + it.count end end
    return n + P.get_main_inventory().get_item_count('wooden-chest')`);
  assert.ok(q >= 2);
  assert.equal((await p.self()).opened, 'none');
});
