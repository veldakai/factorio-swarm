// Live: place_inserter's result names what stands at each end of the arm (pickupFrom, dropInto), checked against what is on the tiles.
// A just-placed inserter has no drop target until its first swing, so the names come from the tiles the arm points at.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { placeInserter } from '../../src/build.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
const settle = (ms = 800) => new Promise((r) => setTimeout(r, ms));
const AREA = '{{-20, 0}, {40, 50}}';

/** A clean patch round the player; every case is a row: chest at bx+3, the inserter at bx+4 carrying east, the target from bx+5. */
async function ground(items: Record<string, number>, target?: { name: string; x: number; y: number }) {
  const home = await arena(truth, { x: 0, y: 24 });
  await truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, force = P.force}) do if e.type ~= 'character' then e.destroy() end end
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, type = {'tree', 'simple-entity', 'container', 'resource'}}) do e.destroy() end
    P.get_main_inventory().clear()
    ${Object.entries(items).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')}
    return true`);
  const bx = Math.floor(home.x) + 0, by = Math.floor(home.y);
  await truth(`local s = P.surface s.create_entity{name = 'wooden-chest', position = {${bx + 3.5}, ${by - 3.5}}, force = P.force}
    ${target ? `s.create_entity{name = '${target.name}', position = {${bx + target.x}, ${by + target.y}}, direction = defines.direction.north, force = P.force}` : ''} return true`);
  await settle();
  return { bx, by };
}
const case_ = async (carry: string, target: { name: string; x: number; y: number } | undefined, expectInto: string | undefined) => {
  const { bx, by } = await ground({ [carry]: 1, coal: 5 }, target);
  const r = await placeInserter(p, { at: { x: bx + 4, y: by - 4 }, carries: 'east', item: carry, ...(carry === 'burner-inserter' ? { fuel: { item: 'coal', count: 2 } } : {}) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.pickupFrom, 'wooden-chest', 'it picks up from the chest');
  assert.equal(r.dropInto, expectInto, `it drops into ${expectInto ?? 'nothing'}`);
};

test('chest > burner inserter > boiler: the drop is the boiler, not the inserter', () => case_('burner-inserter', { name: 'boiler', x: 6.5, y: -3 }, 'boiler'));
test('chest > burner inserter > stone furnace: the drop is the furnace', () => case_('burner-inserter', { name: 'stone-furnace', x: 6, y: -3 }, 'stone-furnace'));
test('chest > electric inserter, unpowered > assembling machine: the drop is the machine', () => case_('inserter', { name: 'assembling-machine-1', x: 6.5, y: -3.5 }, 'assembling-machine-1'));
test('an inserter dropping onto empty ground names nothing', () => case_('inserter', undefined, undefined));
