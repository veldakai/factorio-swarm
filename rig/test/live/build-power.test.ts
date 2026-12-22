// Live: steam power by input only: pump on a found shore, boiler and engine joined by their connections, poles to a lab.
// Seed-free: the lake is made by the fixture (water tiles set over RCON on land found near the arena), so any map works.
// Ground truth over RCON. When no clear land is found near the arena the whole file skips with a message.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { power } from '../../src/routines/power.ts';
import { shoreSpots } from '../../src/build.ts';
import * as senses from '../../src/senses.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
const settle = (ms = 800) => new Promise((r) => setTimeout(r, ms));

// A clear spot O for the lake: no natural water in the 40 x 42 tiles around it and its land generated.
const home = await arena(truth, { x: 0, y: 24 });
const candidates = [[0, 45], [45, 0], [-45, 0], [0, -75], [70, 70], [-70, 70], [90, -40]];
let O: { x: number; y: number } | null = null;
for (const [dx, dy] of candidates) {
  const x = Math.floor(home.x) + dx, y = Math.floor(home.y) + dy;
  const water = await truth(`return #P.surface.find_tiles_filtered{area = {{${x - 20}, ${y - 30}}, {${x + 20}, ${y + 12}}}, collision_mask = 'player'}`);
  const generated = await truth(`return P.surface.is_chunk_generated({${Math.floor(x / 32)}, ${Math.floor((y - 24) / 32)}}) and P.surface.is_chunk_generated({${Math.floor(x / 32)}, ${Math.floor((y + 8) / 32)}})`);
  if (water === 0 && generated) { O = { x, y }; break; }
}
const SKIP = O ? false : 'no water-free generated land within 100 tiles of the arena for the fixture lake';
if (SKIP) console.log('  SKIPPED: ' + SKIP);
const AREA = O ? `{{${O.x - 20}, ${O.y - 30}}, {${O.x + 20}, ${O.y + 12}}}` : '';
const LAB = O ? { x: O.x - 4.5, y: O.y - 9.5 } : { x: 0, y: 0 };
const at = O ? [O.x + 0.5, O.y - 5.5] : [0, 0];

/** The lake (12 x 6 tiles of water) on the south edge of the clear land; entities of ours cleared; player, items, optionally the lab. */
async function scene(items: Record<string, number>, o: { lab?: boolean; where?: [number, number] } = {}) {
  const where = o.where ?? at;
  await truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, force = P.force}) do if e.type ~= 'character' then e.destroy() end end
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, type = {'tree', 'simple-entity', 'container', 'cliff'}}) do e.destroy() end
    local t = {}
    for x = ${O!.x - 6}, ${O!.x + 5} do for y = ${O!.y}, ${O!.y + 5} do t[#t+1] = {name = 'water', position = {x, y}} end end
    s.set_tiles(t)
    P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
    P.teleport({${where[0]}, ${where[1]}})
    ${o.lab === false ? '' : `s.create_entity{name = 'lab', position = {${LAB.x}, ${LAB.y}}, force = P.force}`}
    ${Object.entries(items).filter(([, c]) => c > 0).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')}
    return true`);
  await settle(2500);
}
const KIT = { 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, 'small-electric-pole': 10, coal: 20, pipe: 3 };
const labStatus = () => truth(`local l = P.surface.find_entities_filtered{name = 'lab', position = {${LAB.x}, ${LAB.y}}, radius = 1}[1] return l and {l.status, l.energy} or false`);
const count = (name: string) => truth(`return #P.surface.find_entities_filtered{name = '${name}', area = ${AREA}}`);
const lab = { name: 'lab', position: LAB };

test('an unpowered lab reads no_power on the hover panel (the baseline the routine must change)', { skip: SKIP }, async () => {
  await scene({});
  await p.select({ name: 'lab', position: LAB });
  const s = await senses.hovered(p.bridge, p.name);
  assert.equal(s?.name, 'lab');
  assert.equal(s?.status, 'no_power');
  assert.equal((await labStatus())[1], 0);
});

test('shoreSpots finds green pump spots only on charted shore, facing the water', { skip: SKIP }, async () => {
  await scene({});
  const box = { left_top: { x: O!.x - 18, y: O!.y - 12 }, right_bottom: { x: O!.x + 18, y: O!.y + 8 } };
  const r = await shoreSpots(p.bridge, p.name, box, { x: O!.x, y: O!.y - 6 }, 5);
  assert.ok(r.spots.length > 0 && r.water > 0, JSON.stringify(r));
  for (const s of r.spots) {
    const ok = await truth(`return P.surface.can_place_entity{name = 'offshore-pump', position = {${s.position.x}, ${s.position.y}}, direction = defines.direction.${s.direction}, force = P.force, build_check_type = defines.build_check_type.manual}`);
    assert.equal(ok, true, JSON.stringify(s));
  }
  assert.ok(r.spots.every((s) => s.direction === 'south'), 'the lake lies south of the land: every pump faces south');
});

test('power routine: pump, boiler, engine, poles, fuel; the lab ends powered (seconds measured)', { skip: SKIP }, async () => {
  await scene(KIT);
  const t0 = Date.now();
  const r = await power(p, { consumer: lab, fuel: { item: 'coal', count: 10 }, maxSeconds: 120 });
  const secs = (Date.now() - t0) / 1000;
  console.log(`  power set up in ${secs.toFixed(1)} s: ${JSON.stringify(r.placed.map((x) => x.name))} statuses ${JSON.stringify(r.statuses)}`);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await count('offshore-pump'), 1);
  assert.equal(await count('boiler'), 1);
  assert.equal(await count('steam-engine'), 1);
  assert.ok((await count('small-electric-pole')) >= 1);
  assert.equal(r.placed.length, (await count('offshore-pump')) + (await count('boiler')) + (await count('steam-engine')) + (await count('small-electric-pole')), 'placed lists everything that stands');
  const [status, energy] = await labStatus();
  assert.ok(energy > 0, `lab energy ${energy}, status ${status}`);
  assert.ok((await truth(`return P.surface.find_entities_filtered{name = 'steam-engine', area = ${AREA}}[1].get_fluid_count('steam')`)) > 0, 'steam reached the engine');
  // the fuel count is real: 10 of the 20 coal went in, not the stack
  const inBoiler = await truth(`return P.surface.find_entities_filtered{name = 'boiler', area = ${AREA}}[1].get_fuel_inventory().get_item_count('coal')`);
  assert.ok(inBoiler > 0 && inBoiler <= 10, `boiler holds ${inBoiler} coal`);
  const bag = await truth(`return P.get_main_inventory().get_item_count('coal')`);
  assert.ok(bag === 10 || bag === 9 || bag === 11, `bag holds \${bag} coal`); // 10 went in; a piece may be in the burner already
  const me = await p.self();
  assert.equal(me.cursor, null);
  assert.equal(me.opened, 'none');
  const again = await power(p, { consumer: lab, maxSeconds: 60 });
  assert.ok(again.ok && again.placed.length === 0, JSON.stringify(again));
  assert.equal(await count('steam-engine'), 1);
  assert.equal(await count('offshore-pump'), 1);
});

test('power routine failure paths: no water in view, item missing, consumer missing, shore blocked', { skip: SKIP }, async () => {
  let dry: [number, number] | null = null; // somewhere with no water within 45 tiles
  for (const [dx, dy] of [[0, -45], [0, 0], [-45, 0], [45, 0], [0, -90]]) {
    const x = Math.floor(home.x) + dx, y = Math.floor(home.y) + dy;
    if ((await truth(`return #P.surface.find_tiles_filtered{position = {${x}, ${y}}, radius = 45, collision_mask = 'player', limit = 1}`)) === 0) { dry = [x + 0.5, y + 0.5]; break; }
  }
  if (dry) {
    await scene(KIT, { where: dry });
    await truth(`P.surface.create_entity{name = 'lab', position = {${dry[0] + 4}, ${dry[1] - 4}}, force = P.force} return true`);
    await settle();
    const noWater = await power(p, { consumer: { name: 'lab', position: { x: dry[0] + 4, y: dry[1] - 4 } }, maxSeconds: 30 });
    assert.ok(!noWater.ok && /no water in view/.test(noWater.reason), JSON.stringify(noWater));
    assert.equal(noWater.placed.length, 0);
    await truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = 'lab', position = {${dry[0] + 4}, ${dry[1] - 4}}, radius = 1}) do e.destroy() end return true`);
  } else console.log('  no dry spot found: the no-water case was not run');

  await scene({ ...KIT, 'steam-engine': 0 });
  const noEngine = await power(p, { consumer: lab, maxSeconds: 30 });
  assert.ok(!noEngine.ok && /missing steam-engine/.test(noEngine.reason), JSON.stringify(noEngine));
  assert.equal(await count('offshore-pump'), 0, 'nothing was placed');

  await scene(KIT, { lab: false });
  const nolab = await power(p, { consumer: lab, maxSeconds: 30 });
  assert.ok(!nolab.ok && /not found/.test(nolab.reason), JSON.stringify(nolab));

  // every land tile beside the lake is covered with chests: no pump fits
  await scene(KIT);
  await truth(`local s = P.surface
    local seen = {}
    for _, t in ipairs(s.find_tiles_filtered{area = {{${O!.x - 20}, ${O!.y - 12}}, {${O!.x + 20}, ${O!.y + 12}}}, collision_mask = 'player'}) do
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
  assert.equal((await p.self()).cursor, null);
});
