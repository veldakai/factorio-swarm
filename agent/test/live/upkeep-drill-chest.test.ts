// Live: the upkeep round with an empty bag, two burner drills at 0 fuel and a coal chest 15 tiles away fetches the coal itself
// (takeCoalFromChests), fuels both drills and puts the surplus back: RCON ground truth shows the drills fuelled, the bag at most one stack, the chest holding the rest.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { refuelRound, burnOf, type RefuelHands } from '../../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { tick as readTick } from '../../../rig/src/senses.ts';
import { makeUpkeep, type UpkeepHands } from '../../src/upkeep.ts';
const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); });
const home = await arena(truth);
const looks = new Looks(p);
const hands = Object.assign(p, { looks });
const burn = burnOf(loadGameData());
const bx = Math.floor(home.x) + 0.5, by = Math.floor(home.y) + 0.5;
const D1 = { x: Math.floor(bx) + 3, y: Math.floor(by) - 6 }, D2 = { x: Math.floor(bx) + 6, y: Math.floor(by) - 6 }, CHEST = { x: bx + 15, y: by };

const state = (): Promise<{ fuel: number[]; chest: number; bag: number }> => truth(`
  local s = P.surface
  local f = {}
  for _, d in ipairs(s.find_entities_filtered{name = 'burner-mining-drill', area = {{${bx} - 1, ${by} - 8}, {${bx} + 9, ${by} - 4}}}) do f[#f + 1] = d.get_fuel_inventory().get_item_count('coal') end
  local c = s.find_entities_filtered{name = 'iron-chest', position = {${CHEST.x}, ${CHEST.y}}, radius = 1}[1]
  return {fuel = f, chest = c.get_inventory(defines.inventory.chest).get_item_count('coal'), bag = P.get_main_inventory().get_item_count('coal') + (P.cursor_stack.valid_for_read and P.cursor_stack.count or 0)}`);

await truth(`
  local s = P.surface
  for _, e in ipairs(s.find_entities_filtered{area = {{${bx} - 6, ${by} - 12}, {${bx} + 24, ${by} + 8}}, type = {'tree', 'simple-entity', 'cliff', 'fish'}}) do e.destroy() end
  for _, e in ipairs(s.find_entities_filtered{area = {{${bx} - 6, ${by} - 12}, {${bx} + 24, ${by} + 8}}, name = {'burner-mining-drill', 'iron-chest'}}) do e.destroy() end
  for _, d in ipairs({{${D1.x}, ${D1.y}}, {${D2.x}, ${D2.y}}}) do assert(s.create_entity{name = 'burner-mining-drill', position = d, direction = defines.direction.north, force = P.force}, 'drill') end
  local c = assert(s.create_entity{name = 'iron-chest', position = {${CHEST.x}, ${CHEST.y}}, force = P.force}, 'chest')
  c.insert{name = 'coal', count = 100}
  P.clear_cursor() P.get_main_inventory().clear()
  return true`);

test('empty bag, two dry drills, 100 coal in a chest 15 tiles away: upkeep fetches, fuels, and the chest keeps the rest', async () => {
  looks.memory.forget();
  const w = await p.walkTo({ x: bx + 5, y: by - 3 }, 2);
  for (const d of [D1, D2]) assert.ok((await looks.at({ name: 'burner-mining-drill', position: d }, { refresh: true })).ok, 'hover drill ' + JSON.stringify(w));
  await p.walkTo({ x: CHEST.x - 2, y: CHEST.y + 2 }, 2);
  const w2 = await p.walkTo({ x: CHEST.x - 2, y: CHEST.y + 2 }, 2);
  const lc = await looks.at({ name: 'iron-chest', position: CHEST }, { refresh: true });
  assert.ok(lc.ok, 'hover chest ' + JSON.stringify([w2, lc, (await p.self()).position, CHEST]));
  const before = await state();
  assert.deepEqual(before, { fuel: [0, 0], chest: 100, bag: 0 });
  const uh: UpkeepHands = {
    guiOpen: async () => (await p.self()).opened !== 'none',
    position: async () => (await p.self()).position,
    carried: async () => { const inv = await looks.inventory({ refresh: true }); return inv.ok ? inv.value.filter((i) => i.name === 'coal').reduce((s, i) => s + i.count, 0) : null; },
    cursor: async () => (await p.self()).cursor?.name ?? null,
    walkTo: (pos, reach, ms) => p.walkTo(pos, reach, ms),
    takeFrom: (e, item) => p.takeFrom(e, item) as never,
    putBack: async (e, item, n) => { const r = await p.putInSlot(e, 'contents', 1, n >= 50 ? { item } : { item, n }); await p.clearCursor().catch(() => {}); return r as never; },
    putStacks: (e, item, n) => p.stashInto(e, item, n) as never,
    clearCursor: () => p.clearCursor(),
    round: (r) => refuelRound(hands as unknown as RefuelHands, { reserve: 0, burn, ...r }),
    look: async (e) => { await looks.at({ name: e.name, position: e.position }, { refresh: true }); },
    changed: (k) => looks.changed(k),
  };
  const up = makeUpkeep({ memory: looks.memory, tick: () => readTick(p.bridge), hands: uh, burn });
  const t0 = Date.now();
  const rep = await up.step({ boundary: true });
  const secs = (Date.now() - t0) / 1000;
  const after = await state();
  console.log(`upkeep ${secs.toFixed(0)} s: ${rep?.line}\nbefore ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
  assert.ok(rep?.ran && rep.ok, JSON.stringify(rep));
  assert.ok(after.fuel.every((n) => n > 0), 'both drills fuelled ' + JSON.stringify(after));
  assert.ok(after.bag <= 50, 'the bag holds at most one stack ' + JSON.stringify(after));
  assert.equal(after.chest + after.bag + after.fuel.reduce((a, b) => a + b, 0), 100, 'no coal lost');
  assert.ok(after.chest >= 10, 'the chest keeps its share ' + JSON.stringify(after));
});
