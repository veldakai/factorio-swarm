// Live: steam power by input only: pump on a found shore, boiler and engine joined by their connections, poles to a lab.
// Ground truth over RCON. The map needs a lake within reach of (46, 24) (the dev-n map, seed 4242: water from y = 30).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from './fixture.ts';
import { power } from '../../src/routines/power.ts';
import { shoreSpots } from '../../src/build.ts';
import * as senses from '../../src/senses.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
const settle = (ms = 800) => new Promise((r) => setTimeout(r, ms));
const AREA = '{{30, 0}, {80, 50}}';
const LAB = { x: 44.5, y: 20.5 };

/** Shore scene: everything of ours removed from the area, the player on land near the lake with the items, a lab 10 tiles inland. */
async function scene(items: Record<string, number>, o: { lab?: boolean; at?: [number, number] } = {}) {
  const at = o.at ?? [46.5, 24.5];
  await truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, force = P.force}) do if e.type ~= 'character' then e.destroy() end end
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, type = {'tree', 'simple-entity', 'container'}}) do e.destroy() end
    P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
    P.teleport({${at[0]}, ${at[1]}})
    ${o.lab === false ? '' : `s.create_entity{name = 'lab', position = {${LAB.x}, ${LAB.y}}, force = P.force}`}
    ${Object.entries(items).filter(([, c]) => c > 0).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')}
    return true`);
  await settle(1500);
}
const KIT = { 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, 'small-electric-pole': 10, coal: 20, pipe: 3 };
const labStatus = () => truth(`local l = P.surface.find_entities_filtered{name = 'lab', position = {${LAB.x}, ${LAB.y}}, radius = 1}[1] return l and {l.status, l.energy} or false`);
const count = (name: string) => truth(`return #P.surface.find_entities_filtered{name = '${name}', area = ${AREA}}`);
const lab = { name: 'lab', position: LAB };

test('an unpowered lab reads no_power on the hover panel (the baseline the routine must change)', async () => {
  await scene({});
  await p.select({ name: 'lab', position: LAB });
  const s = await senses.hovered(p.bridge, p.name);
  assert.equal(s?.name, 'lab');
  assert.equal(s?.status, 'no_power');
  assert.equal((await labStatus())[1], 0);
});

test('shoreSpots finds green pump spots only on charted shore, facing the water', async () => {
  await scene({});
  const r = await shoreSpots(p.bridge, p.name, { left_top: { x: 30, y: 10 }, right_bottom: { x: 70, y: 45 } }, { x: 46, y: 24 }, 5);
  assert.ok(r.spots.length > 0 && r.water > 0);
  for (const s of r.spots) {
    const ok = await truth(`return P.surface.can_place_entity{name = 'offshore-pump', position = {${s.position.x}, ${s.position.y}}, direction = defines.direction.${s.direction}, force = P.force, build_check_type = defines.build_check_type.manual}`);
    assert.equal(ok, true, JSON.stringify(s));
  }
  const inland = await shoreSpots(p.bridge, p.name, { left_top: { x: -20, y: 14 }, right_bottom: { x: 20, y: 34 } }, { x: 0, y: 24 }, 5);
  assert.deepEqual(inland.spots, []);
  assert.equal(inland.water, 0);
});

test('power routine: pump, boiler, engine, poles, fuel; the lab ends powered (seconds measured)', async () => {
  await scene(KIT);
  const t0 = Date.now();
  const r = await power(p, { consumer: lab, maxSeconds: 120 });
  const secs = (Date.now() - t0) / 1000;
  console.log(`  power set up in ${secs.toFixed(1)} s: ${JSON.stringify(r.placed.map((x) => x.name))} statuses ${JSON.stringify(r.statuses)}`);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await count('offshore-pump'), 1);
  assert.equal(await count('boiler'), 1);
  assert.equal(await count('steam-engine'), 1);
  assert.ok((await count('small-electric-pole')) >= 1);
  // ground truth: the lab has energy, the engine is making power, the boiler holds fuel
  const [status, energy] = await labStatus();
  assert.ok(energy > 0, `lab energy ${energy}, status ${status}`);
  assert.ok((await truth(`return P.surface.find_entities_filtered{name = 'steam-engine', area = ${AREA}}[1].get_fluid_count('steam')`)) > 0, 'steam reached the engine');
  assert.ok((await truth(`return P.surface.find_entities_filtered{name = 'boiler', area = ${AREA}}[1].get_fuel_inventory().get_item_count('coal')`)) > 0);
  const me = await p.self();
  assert.equal(me.cursor, null);
  assert.equal(me.opened, 'none');
  // run again: the lab is already powered, nothing is placed
  const again = await power(p, { consumer: lab, maxSeconds: 60 });
  assert.ok(again.ok && again.placed.length === 0, JSON.stringify(again));
  assert.equal(await count('steam-engine'), 1);
  assert.equal(await count('offshore-pump'), 1);
});

test('power routine failure paths: no water in view, item missing, consumer missing, shore blocked', async () => {
  await scene(KIT, { at: [0, 24] }); // inland: the lake is out of view
  await truth(`P.surface.create_entity{name = 'lab', position = {4.5, 20.5}, force = P.force} return true`);
  await settle();
  const dry = await power(p, { consumer: { name: 'lab', position: { x: 4.5, y: 20.5 } }, maxSeconds: 30 });
  assert.ok(!dry.ok && /no water in view/.test(dry.reason), JSON.stringify(dry));
  assert.equal(dry.placed.length, 0);

  await scene({ ...KIT, 'steam-engine': 0 });
  const noEngine = await power(p, { consumer: lab, maxSeconds: 30 });
  assert.ok(!noEngine.ok && /missing steam-engine/.test(noEngine.reason), JSON.stringify(noEngine));
  assert.equal(await count('offshore-pump'), 0, 'nothing was placed');

  await scene(KIT, { lab: false });
  const nolab = await power(p, { consumer: lab, maxSeconds: 30 });
  assert.ok(!nolab.ok && /not found/.test(nolab.reason), JSON.stringify(nolab));

  // every free shore tile in view is covered with chests: no pump fits
  await scene(KIT);
  await truth(`local s = P.surface
    local seen = {}
    for _, t in ipairs(s.find_tiles_filtered{area = {{30, 5}, {70, 45}}, collision_mask = 'player'}) do
      for _, d in ipairs{{0, -1}, {1, 0}, {0, 1}, {-1, 0}} do
        local x, y = math.floor(t.position.x) + d[1], math.floor(t.position.y) + d[2]
        local k = x .. ',' .. y
        if not seen[k] and not s.get_tile(x, y).collides_with('player') then
          seen[k] = true
          s.create_entity{name = 'wooden-chest', position = {x + 0.5, y + 0.5}, force = P.force}
        end
      end
    end
    return true`);
  await settle(1500);
  const blocked = await power(p, { consumer: lab, maxSeconds: 30 });
  assert.ok(!blocked.ok && /no free shore|no layout fits/.test(blocked.reason), JSON.stringify(blocked));
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = 'wooden-chest', area = ${AREA}}) do e.destroy() end return true`);
  const me = await p.self();
  assert.equal(me.cursor, null);
});
