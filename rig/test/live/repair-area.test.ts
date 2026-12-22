// Live: repair_area mends damaged turrets and belts by hand, and stops at an attack with the button up and the hand empty.
import '../../src/live-guard.ts';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { repairArea, repairHandsOf } from '../../src/routines/repair-area.ts';
import { repairDuty } from '../../../agent/src/repair.ts';

let c: Awaited<ReturnType<typeof connect>>, at: { x: number; y: number };
const RATIOS = [0.05, 0.15, 0.25, 0.35, 0.5, 0.6];
const clearAll = () => c.truth(`local s = P.surface
  for _, e in ipairs(s.find_entities_filtered{position = P.position, radius = 60, force = 'enemy'}) do e.destroy() end
  for _, e in ipairs(s.find_entities_filtered{position = P.position, radius = 60, name = {'gun-turret', 'transport-belt'}}) do e.destroy() end
  return true`);
const setup = (ratios: number[], belts: number) => c.truth(`
  local s, o = P.surface, P.position
  for _, e in ipairs(s.find_entities_filtered{position = o, radius = 30, type = {'tree', 'simple-entity', 'cliff'}}) do e.destroy() end
  for i, r in ipairs{${ratios.join(',')}} do
    local e = s.create_entity{name = 'gun-turret', position = {math.floor(o.x) - 12 + 4 * i, math.floor(o.y) - 6}, force = P.force}
    e.health = e.max_health * r
  end
  for i = 1, ${belts} do
    local e = s.create_entity{name = 'transport-belt', position = {math.floor(o.x) - 5 + i + 0.5, math.floor(o.y) + 4.5}, force = P.force}
    e.health = e.max_health * 0.3
  end
  return true`);
const truthDamaged = () => c.truth(`local n = 0
  for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 60, name = {'gun-turret', 'transport-belt'}}) do if e.health < e.max_health then n = n + 1 end end
  return n`) as Promise<number>;
const hand = () => c.truth(`return {cursor = P.cursor_stack.valid_for_read and P.cursor_stack.name or '', repairing = P.repair_state.repairing}`) as Promise<{ cursor: string; repairing: boolean }>;

before(async () => {
  c = await connect();
  at = await arena(c.truth);
  await c.truth(`P.force.technologies['electronics'].researched = true P.force.technologies['repair-pack'].researched = true return true`);
  await clearAll();
});
after(async () => { if (c) { await clearAll(); await c.p.releaseAll(); c.p.close(); c.rcon.close(); } });

test('6 turrets and 10 belts are repaired with packs it crafted', { timeout: 200_000 }, async () => {
  await c.truth(`P.get_main_inventory().insert{name = 'iron-plate', count = 100} P.get_main_inventory().insert{name = 'copper-plate', count = 100} return true`);
  await setup(RATIOS, 10);
  await new Promise((r) => setTimeout(r, 500));
  const r = await repairArea(repairHandsOf(c.p), { x: at.x, y: at.y, radius: 20, maxSeconds: 150 });
  console.log(JSON.stringify(r));
  assert.equal(r.ok, true, r.reason);
  assert.equal(await truthDamaged(), 0);
  assert.deepEqual(await hand(), { cursor: '', repairing: false });
});

test('the duty takes on a turret under 60 percent', { timeout: 60_000 }, async () => {
  await clearAll();
  await setup([0.3], 0);
  await new Promise((r) => setTimeout(r, 500));
  const duty = repairDuty({ hands: repairHandsOf(c.p), tick: async () => (await c.truth('return game.tick')) as number, trouble: () => false });
  const r = await duty();
  console.log(JSON.stringify(r));
  assert.equal(await truthDamaged(), 0);
});

test('an attack in the middle: stops, button up, hand empty', { timeout: 90_000 }, async () => {
  await clearAll();
  await c.truth(`P.get_main_inventory().insert{name = 'repair-pack', count = 10} return true`);
  await setup(RATIOS, 0);
  await new Promise((r) => setTimeout(r, 500));
  let spawned = 0;
  const bite = setTimeout(() => { spawned = Date.now(); void c.truth(`local o = P.position local b = P.surface.create_entity{name = 'small-biter', position = {o.x + 14, o.y}, force = 'enemy'} return true`); }, 5000);
  const r = await repairArea(repairHandsOf(c.p), { x: at.x, y: at.y, radius: 20, maxSeconds: 60 });
  clearTimeout(bite);
  console.log(JSON.stringify(r), 'ms after the biter:', Date.now() - spawned);
  assert.match(r.reason ?? '', /^attack/);
  assert.ok(await truthDamaged() > 0);
  assert.deepEqual(await hand(), { cursor: '', repairing: false });
});
