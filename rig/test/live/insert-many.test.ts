// Live: insert_into with many items takes few clicks: the count lands (exact in a chest, up to a fifth short in a machine),
// nothing stays on the cursor or falls on the ground. Server truth by RCON.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';

const { p, rcon, truth } = await connect();
after(async () => { await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); rcon.close(); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

await arena(truth);
const ents = await truth(`
  local s, x, y = P.surface, math.floor(P.position.x), math.floor(P.position.y)
  for _, e in ipairs(s.find_entities_filtered{position = P.position, radius = 12, force = P.force}) do if e.type ~= 'character' then e.destroy() end end
  P.force.recipes['iron-gear-wheel'].enabled = true
  local a = s.create_entity{name = 'assembling-machine-1', position = {x + 4, y}, force = P.force} a.set_recipe('iron-gear-wheel')
  local f = s.create_entity{name = 'stone-furnace', position = {x - 3, y - 2}, force = P.force}
  local c = s.create_entity{name = 'wooden-chest', position = {x - 2, y + 3}, force = P.force}
  local function o(e) return {name = e.name, position = e.position} end
  return {assembler = o(a), furnace = o(f), chest = o(c)}`);
await sleep(1500);

// into, item, held, asked, least, seconds allowed (measured 1.2 to 3.6)
const CASES = [['assembler', 'iron-plate', 200, 100, 100], ['assembler', 'iron-plate', 100, 60, 48], ['assembler', 'iron-plate', 100, 30, 24],
  ['furnace', 'coal', 50, 20, 16], ['chest', 'iron-plate', 100, 40, 40]] as const;

for (const [into, item, give, n, least] of CASES) {
  test(`${n} of ${give} ${item} into the ${into}`, async () => {
    const e = ents[into];
    await p.clearCursor();
    await truth(`local e = P.surface.find_entity('${e.name}', {${e.position.x}, ${e.position.y}})
      for i = 1, 5 do local v = e.get_inventory(i) if v then v.clear() end end
      P.clear_cursor() P.get_main_inventory().clear() P.insert{name = '${item}', count = ${give}} return true`);
    await sleep(700);
    const t = Date.now();
    const r: any = await p.insertInto(e, item, n);
    const seconds = (Date.now() - t) / 1000;
    assert.ok(r.ok && r.moved >= least && r.moved <= n, JSON.stringify(r));
    assert.ok(seconds < 10, `${seconds} s`);
    await sleep(500);
    assert.deepEqual(await truth(`return {left = P.get_main_inventory().get_item_count('${item}'), hand = P.cursor_stack.valid_for_read,
      ground = P.surface.count_entities_filtered{position = P.position, radius = 15, name = 'item-on-ground'}}`), { left: give - r.moved, hand: false, ground: 0 });
  });
}

test('put_in_slot with all of the hand: one click, hand empty', async () => {
  const c = ents.chest;
  await p.clearCursor();
  await truth(`P.surface.find_entity('${c.name}', {${c.position.x}, ${c.position.y}}).get_inventory(1).clear() P.get_main_inventory().clear() P.insert{name = 'iron-plate', count = 70} return true`);
  await sleep(700);
  const r: any = await p.putInSlot(c, 'contents', 1, { item: 'iron-plate', n: 70 });
  assert.deepEqual([r.ok, r.count], [true, 70], JSON.stringify(r));
  assert.equal((await p.self()).cursor, null);
});
