// Live: a burner drill on coal drops into a chest; the agent empties the chest and looks at it; two furnaces 20 tiles away stand at 0 fuel
// and the bag is empty. After 4 game minutes the upkeep round must reckon the chest refilled (estimate), walk to it, take coal and fuel the
// furnaces with no hand-mining. RCON gives the ground truth (chest, furnace fuel, bag) and the seconds the step took.
//   FSWARM_SOCK=runtime/clients/NAME/bridge.sock FSWARM_PLAYER=NAME FSWARM_RCON=127.0.0.1:PORT FSWARM_RCON_PASS=... FSWARM_LIVE=1 node --test agent/test/live/upkeep-coal-refill.test.ts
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
const bx = Math.floor(home.x), by = Math.floor(home.y);
const DRILL = { x: bx + 3, y: by - 6 }, F1 = { x: bx + 22, y: by }, F2 = { x: bx + 25, y: by };
const AREA = `{{${bx} - 8, ${by} - 14}, {${bx} + 30, ${by} + 8}}`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const fx = await truth(`
  local s = P.surface
  for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, type = {'tree', 'simple-entity', 'cliff', 'fish', 'resource'}}) do e.destroy() end
  for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, name = {'burner-mining-drill', 'wooden-chest', 'iron-chest', 'stone-furnace'}}) do e.destroy() end
  for i = -3, 2 do for j = -3, 2 do s.create_entity{name = 'coal', position = {${DRILL.x} + i + 0.5, ${DRILL.y} + j + 0.5}, amount = 5000} end end
  local d = assert(s.create_entity{name = 'burner-mining-drill', position = {${DRILL.x}, ${DRILL.y}}, direction = defines.direction.north, force = P.force}, 'drill')
  d.insert{name = 'coal', count = 20}
  local dp = d.drop_position
  local c = assert(s.create_entity{name = 'wooden-chest', position = {math.floor(dp.x) + 0.5, math.floor(dp.y) + 0.5}, force = P.force}, 'chest')
  for _, f in ipairs({{${F1.x}, ${F1.y}}, {${F2.x}, ${F2.y}}}) do assert(s.create_entity{name = 'stone-furnace', position = f, force = P.force}, 'furnace') end
  P.clear_cursor() P.get_main_inventory().clear()
  return {x = c.position.x, y = c.position.y}`);
const CHEST = { x: fx.x as number, y: fx.y as number };

const state = (): Promise<{ chest: number; drill: number; furnaces: number[]; bag: number }> => truth(`
  local s = P.surface
  local c = s.find_entities_filtered{name = 'wooden-chest', position = {${CHEST.x}, ${CHEST.y}}, radius = 0.6}[1]
  local d = s.find_entities_filtered{name = 'burner-mining-drill', position = {${DRILL.x}, ${DRILL.y}}, radius = 1}[1]
  local f = {}
  for _, e in ipairs(s.find_entities_filtered{name = 'stone-furnace', area = ${AREA}}) do f[#f + 1] = e.get_fuel_inventory().get_item_count('coal') end
  return {chest = c.get_inventory(defines.inventory.chest).get_item_count('coal'), drill = d.get_fuel_inventory().get_item_count('coal'), furnaces = f, bag = P.get_main_inventory().get_item_count('coal') + (P.cursor_stack.valid_for_read and P.cursor_stack.count or 0)}`);

test('drill-fed chest emptied and looked at, 4 game minutes pass, furnaces dry and an empty bag: upkeep takes from the chest and fuels, no hand-mining', async () => {
  looks.memory.forget();
  await p.walkTo({ x: DRILL.x + 1, y: DRILL.y + 4 }, 2);
  const deadline = Date.now() + 90_000;
  while ((await state()).chest < 5 && Date.now() < deadline) await wait(2000); // the drill fills the chest
  assert.ok((await state()).chest >= 5, 'the drill fills the chest');
  const tk = await p.takeFrom({ name: 'wooden-chest', position: CHEST }, 'coal');
  assert.ok(tk.ok, 'the agent empties the chest ' + JSON.stringify(tk));
  await truth('P.clear_cursor() P.get_main_inventory().clear() return true'); // the bag is empty again
  for (const e of [{ name: 'wooden-chest', position: CHEST }, { name: 'burner-mining-drill', position: DRILL }]) assert.ok((await looks.at(e, { refresh: true })).ok, 'look ' + e.name);
  const chestLook = await looks.at({ name: 'wooden-chest', position: CHEST }, { refresh: true });
  assert.ok(chestLook.ok && !(chestLook.value.contents ?? []).some((i) => i.name === 'coal'), 'remembered as holding no coal: ' + JSON.stringify(chestLook));
  const t0 = await readTick(p.bridge);
  await p.walkTo({ x: F1.x - 2, y: F1.y + 3 }, 2);
  for (const f of [F1, F2]) assert.ok((await looks.at({ name: 'stone-furnace', position: f }, { refresh: true })).ok, 'look furnace');
  const mid = await state();
  assert.deepEqual(mid.furnaces, [0, 0]);
  assert.equal(mid.bag, 0);
  // 4 game minutes after the look at the chest
  const until = Date.now() + 300_000;
  while ((await readTick(p.bridge)) - t0 < 240 * 60 && Date.now() < until) await wait(3000);
  const waited = ((await readTick(p.bridge)) - t0) / 60;
  assert.ok(waited >= 240, 'waited ' + waited);
  const before = await state();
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
  const s0 = Date.now();
  const rep = await up.step({ boundary: true });
  const secs = (Date.now() - s0) / 1000;
  const after = await state();
  console.log(`upkeep ${secs.toFixed(0)} s: ${rep?.line}\nbefore ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
  assert.ok(rep?.ran && rep.ok, JSON.stringify(rep));
  assert.doesNotMatch(rep.line, /Get coal now|gather/, 'no hand-mining was asked for');
  assert.ok(after.furnaces.every((n) => n > 0), 'both furnaces fuelled ' + JSON.stringify(after));
  assert.ok(after.chest < before.chest, 'coal left the chest ' + JSON.stringify([before, after]));
  assert.ok(secs < 150, 'seconds ' + secs);
});
