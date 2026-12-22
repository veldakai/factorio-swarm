// Live: the shore look, facing at placement and one setup_power call from far away, on a lake the fixture makes (seed-free).
// Ground truth over RCON. When no clear land is found near the arena the whole file skips with a message.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { power } from '../../src/routines/power.ts';
import { Looks } from '../../src/looks.ts';
import { layouts } from '../../src/routines/power.ts';
import { protos, vec } from '../../src/build.ts';

const ctx = await connect();
const { p, truth } = ctx;
const settle = (ms = 800) => new Promise((r) => setTimeout(r, ms));
const looks = new Looks(p);

const home = await arena(truth, { x: 0, y: 24 });
let O: { x: number; y: number } | null = null;
for (const [dx, dy] of [[0, 75], [75, 0], [-75, 0], [0, -105], [100, 100], [-100, 100]]) {
  const x = Math.floor(home.x) + dx, y = Math.floor(home.y) + dy;
  // no natural water within 100 tiles of the site: a nearer natural shore would be the one setup_power builds at, and the checks look only at the fixture lake
  const water = await truth(`return #P.surface.find_tiles_filtered{area = {{${x - 100}, ${y - 100}}, {${x + 100}, ${y + 20}}}, collision_mask = 'player'}`);
  const generated = await truth(`return P.surface.is_chunk_generated({${Math.floor(x / 32)}, ${Math.floor((y - 50) / 32)}}) and P.surface.is_chunk_generated({${Math.floor(x / 32)}, ${Math.floor((y + 8) / 32)}})`);
  if (water === 0 && generated) { O = { x, y }; break; }
}
const SKIP = O ? false : 'no water-free generated land within 150 tiles of the arena for the fixture lake';
if (SKIP) console.log('  SKIPPED: ' + SKIP);
const AREA = O ? `{{${O.x - 30}, ${O.y - 60}}, {${O.x + 30}, ${O.y + 12}}}` : '';
// The land under the lake, put back when the file ends (water left behind would be taken for a natural lake by the next run).
const LAKE = O ? `for x = ${O.x - 6}, ${O.x + 5} do for y = ${O.y}, ${O.y + 5} do` : '';
const landBefore: { name: string; position: number[] }[] = O ? await truth(`local s, t = P.surface, {} ${LAKE} t[#t+1] = {name = s.get_tile(x, y).name, position = {x, y}} end end return t`) : [];
after(async () => { if (O) await truth(`local t = helpers.json_to_table([==[${JSON.stringify(landBefore)}]==]) P.surface.set_tiles(t) return true`).catch(() => {}); });
/** The shore search and the way-on-foot test, wired as the setup_power tool wires them. */
const wiring = () => ({
  lookShore: async (near: { x: number; y: number }) => {
    const s = await looks.shoreNearest({ near, refresh: true });
    return s.ok ? { ok: true as const, spots: s.value.spots.filter((x) => x.walk !== null), advice: s.value.advice } : s;
  },
  reach: (stand: { x: number; y: number }) => looks.reach(stand),
});
const KIT = { 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, 'small-electric-pole': 10, coal: 20 };

/** The lake (12 x 6 water tiles) at O; our entities and trees cleared; the player at `where`, the bag filled, a lab at `lab`. */
async function scene(where: [number, number], items: Record<string, number>, lab?: [number, number]) {
  await truth(`local s = P.surface
    -- plants left by an earlier test or run anywhere on the map would be taken for the one to continue
    for _, e in ipairs(s.find_entities_filtered{name = {'offshore-pump', 'boiler', 'steam-engine', 'small-electric-pole', 'lab'}, force = P.force}) do e.destroy() end
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, force = P.force}) do if e.type ~= 'character' then e.destroy() end end
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, type = {'tree', 'simple-entity', 'container', 'cliff'}}) do e.destroy() end
    local t = {}
    for x = ${O!.x - 6}, ${O!.x + 5} do for y = ${O!.y}, ${O!.y + 5} do t[#t+1] = {name = 'water', position = {x, y}} end end
    s.set_tiles(t)
    P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
    P.teleport({${where[0]}, ${where[1]}})
    ${lab ? `s.create_entity{name = 'lab', position = {${lab[0]}, ${lab[1]}}, force = P.force}` : ''}
    ${Object.entries(items).filter(([, c]) => c > 0).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')}
    return true`);
  await settle(2500);
}
const direction = (name: string, x: number, y: number) => truth(`local e = P.surface.find_entities_filtered{name = '${name}', position = {${x}, ${y}}, radius = 2}[1] return e and e.direction or -1`);

test('look_shore: spots nearest first, each a green pump spot with its facing and a free standing tile; a pump then builds first try', { skip: SKIP }, async () => {
  await scene([O!.x + 0.5, O!.y - 6.5], { 'offshore-pump': 4 });
  const seen = await looks.shore({ x: O!.x + 0.5, y: O!.y - 6.5 }, { refresh: true });
  assert.ok(seen.ok, JSON.stringify(seen));
  const v = seen.value;
  assert.ok(v.spots.length >= 2 && v.water > 0, JSON.stringify(v));
  for (let i = 1; i < v.spots.length; i++) assert.ok(v.spots[i].distance >= v.spots[i - 1].distance, 'nearest first');
  for (const s of v.spots) {
    const green = await truth(`return P.surface.can_place_entity{name = 'offshore-pump', position = {${s.position.x}, ${s.position.y}}, direction = defines.direction.${s.direction}, force = P.force, build_check_type = defines.build_check_type.manual}`);
    assert.equal(green, true, JSON.stringify(s));
    assert.equal(await truth(`return P.surface.can_place_entity{name = 'character', position = {${s.stand.x}, ${s.stand.y}}}`), true, 'stand tile free ' + JSON.stringify(s));
  }
  // build at each offered spot, standing on its tile, asking for a wrong facing: it builds at the first try with the shore's facing
  for (const s of v.spots.slice(0, 3)) {
    const w = await p.walkTo(s.stand, 1.5);
    assert.ok(w.ok, JSON.stringify(w));
    const r = await p.place('offshore-pump', s.position, { direction: s.direction === 'north' ? 'west' : 'north' });
    assert.ok(r.ok, `${JSON.stringify(s)} ${JSON.stringify(r)}`);
    assert.equal(r.direction, s.direction);
    assert.equal(await direction('offshore-pump', s.position.x, s.position.y), { north: 0, east: 4, south: 8, west: 12 }[s.direction]);
    await truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = 'offshore-pump', area = ${AREA}}) do e.destroy() end return true`);
  }
  // again at once: remembered, no gesture
  const again = await looks.shore({ x: O!.x + 0.5, y: O!.y - 6.5 });
  assert.ok(again.ok && again.remembered);
});

test('an engine placed with a direction has it (south is north, west is east: two ways only)', { skip: SKIP }, async () => {
  await scene([O!.x + 0.5, O!.y - 12.5], { 'steam-engine': 6 });
  const at = { x: O!.x + 4.5, y: O!.y - 14.5 };
  for (const [want, num, got] of [['east', 4, 'east'], ['south', 0, 'north'], ['west', 4, 'east'], ['north', 0, 'north']] as const) {
    const r = await p.place('steam-engine', at, { direction: want });
    assert.ok(r.ok, `${want}: ${JSON.stringify(r)}`);
    assert.equal(r.direction, got);
    assert.equal(await direction('steam-engine', at.x, at.y), num, want);
    await truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = 'steam-engine', area = ${AREA}}) do e.destroy() end return true`);
  }
});

test('one setup_power call from 30 tiles away, bag with the parts: a working engine (seconds measured)', { skip: SKIP }, async () => {
  const me: [number, number] = [O!.x + 0.5, O!.y - 32.5], lab: [number, number] = [O!.x + 3.5, O!.y - 36.5];
  await scene(me, KIT, lab);
  const t0 = Date.now();
  const r = await power(p, {
    consumer: { name: 'lab', position: { x: lab[0], y: lab[1] } }, engines: 1, maxSeconds: 100,
    ...wiring(),
  });
  const secs = (Date.now() - t0) / 1000;
  console.log(`  setup_power from 30 tiles away took ${secs.toFixed(1)} s: ${JSON.stringify(r.placed.map((x) => [x.name, x.position.x, x.position.y, x.direction]))} statuses ${JSON.stringify(r.statuses)}`);
  assert.ok(r.ok, JSON.stringify(r));
  const count = (n: string) => truth(`return #P.surface.find_entities_filtered{name = '${n}', area = ${AREA}}`);
  assert.equal(await count('offshore-pump'), 1);
  assert.equal(await count('steam-engine'), 1);
  assert.ok((await truth(`return P.surface.find_entities_filtered{name = 'steam-engine', area = ${AREA}}[1].get_fluid_count('steam')`)) > 0, 'steam reached the engine');
  assert.ok((await truth(`return P.surface.find_entities_filtered{name = 'lab', area = ${AREA}}[1].energy`)) > 0, 'the lab has energy');
  assert.equal((await p.self()).cursor, null);
});

test('pump and boiler placed by hand, then one setup_power call from 30 tiles away: a working engine, exactly one boiler; a second call changes nothing (seconds measured)', { skip: SKIP }, async () => {
  const lab: [number, number] = [O!.x + 3.5, O!.y - 14.5];
  await scene([O!.x + 0.5, O!.y - 6.5], { ...KIT, 'offshore-pump': 1 }, lab);
  const seen = await looks.shore({ x: lab[0], y: lab[1] }, { refresh: true });
  assert.ok(seen.ok && seen.value.spots.length > 0, JSON.stringify(seen));
  const spot = seen.value.spots[0];
  const P3 = await protos(p.bridge, ['offshore-pump', 'boiler', 'steam-engine']);
  const boiler = layouts({ pump: P3['offshore-pump'], boiler: P3.boiler, engine: P3['steam-engine'] }, spot, { x: lab[0], y: lab[1] }, 1, 0)[0].find((x) => x.name === 'boiler')!;
  assert.ok((await p.walkTo(spot.stand, 1.5)).ok);
  assert.ok((await p.place('offshore-pump', spot.position, { direction: spot.direction })).ok);
  // a person steps off the boiler's tile before building it: the character's own body blocks the build
  const back = vec(spot.direction);
  assert.ok((await p.walkTo({ x: spot.position.x - back.x * 7, y: spot.position.y - back.y * 7 }, 1)).ok);
  assert.ok((await p.place('boiler', boiler.position, { direction: boiler.direction })).ok);
  await truth(`P.teleport({${O!.x + 0.5}, ${O!.y - 36.5}}) return true`);
  await settle(2500);
  const count = (n: string) => truth(`return #P.surface.find_entities_filtered{name = '${n}', area = ${AREA}}`);
  // what the agent knows of it: it placed the pump and the boiler itself (the place tool remembers each)
  const remembered = [{ name: 'offshore-pump', position: spot.position }, { name: 'boiler', position: boiler.position }];
  const t0 = Date.now();
  const r = await power(p, { consumer: { name: 'lab', position: { x: lab[0], y: lab[1] } }, engines: 1, maxSeconds: 100, remembered, ...wiring() });
  const secs = (Date.now() - t0) / 1000;
  console.log(`  setup_power on a hand-placed pump and boiler took ${secs.toFixed(1)} s: placed ${JSON.stringify(r.placed.map((x) => x.name))}, standing ${JSON.stringify((r.standing ?? []).map((x) => x.name))}`);
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(!r.placed.some((x) => x.name === 'boiler' || x.name === 'offshore-pump'), 'pump and boiler were kept');
  assert.equal(await count('boiler'), 1);
  assert.equal(await count('offshore-pump'), 1);
  assert.equal(await count('steam-engine'), 1);
  assert.ok((await truth(`return P.surface.find_entities_filtered{name = 'steam-engine', area = ${AREA}}[1].get_fluid_count('steam')`)) > 0, 'steam reached the engine');
  assert.ok((await truth(`return P.surface.find_entities_filtered{name = 'lab', area = ${AREA}}[1].energy`)) > 0, 'the lab has energy');
  const before = await truth(`return #P.surface.find_entities_filtered{area = ${AREA}, force = P.force}`);
  const t1 = Date.now();
  const again = await power(p, { consumer: { name: 'lab', position: { x: lab[0], y: lab[1] } }, engines: 1, maxSeconds: 60, remembered, ...wiring() });
  console.log(`  second call: ${((Date.now() - t1) / 1000).toFixed(1)} s ${JSON.stringify(again.notes)}`);
  assert.ok(again.ok && again.placed.length === 0 && /nothing changed/.test((again.notes ?? []).join()), JSON.stringify(again));
  assert.equal(await truth(`return #P.surface.find_entities_filtered{area = ${AREA}, force = P.force}`), before);
});

test('setup_power with parts missing: one line, every item with a count, call again', { skip: SKIP }, async () => {
  const me: [number, number] = [O!.x + 0.5, O!.y - 6.5], lab: [number, number] = [O!.x + 3.5, O!.y - 10.5];
  await scene(me, { 'offshore-pump': 1, coal: 3 }, lab);
  const r = await power(p, { consumer: { name: 'lab', position: { x: lab[0], y: lab[1] } }, maxSeconds: 30 });
  assert.ok(!r.ok && /boiler x1, steam-engine x1, small-electric-pole x4\. (Could not craft: .*)?Then call setup_power again\./.test(r.reason), JSON.stringify(r)); // the routine tried to hand-craft first: the bag holds no parts
  assert.equal(r.placed.length, 0);
});

// ---------- the nearest shore from far away, with a fenced-off pond nearer than the real shore ----------
// Natural water of the map: a spot 60 or more tiles from any water, the shore the search finds there, and a pond (walled in) put near the lab.

const far = await (async () => {
  await truth("local s = P.surface s.request_to_generate_chunks({0, 0}, 9) s.force_generate_chunk_requests() P.force.chart(s, {{-300, -300}, {300, 300}}) return true");
  await settle(2500);
  return truth(`local s = P.surface
    for r = 70, 200, 10 do for _, d in ipairs{{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {1, 1}, {-1, -1}, {1, -1}, {-1, 1}} do
      local x, y = d[1] * r, d[2] * r
      local near = #s.find_tiles_filtered{area = {{x - 62, y - 62}, {x + 62, y + 62}}, collision_mask = 'player', limit = 1}
      local wide = #s.find_tiles_filtered{area = {{x - 150, y - 150}, {x + 150, y + 150}}, collision_mask = 'player', limit = 1}
      local spot = s.find_non_colliding_position('character', {x, y}, 5, 1)
      if near == 0 and wide > 0 and spot then return {x = spot.x, y = spot.y} end
    end end
    return nil`);
})() as { x: number; y: number } | null;
const SKIP_FAR = far ? false : 'no spot 60+ tiles from any water with water within 150 tiles on this map';
if (SKIP_FAR) console.log('  SKIPPED: ' + SKIP_FAR);
let found: { spots: { position: { x: number; y: number }; stand: { x: number; y: number }; walk: number | null }[] } | null = null;
const pond: { box: [number, number, number, number]; tiles: { name: string; position: number[] }[] } = { box: [0, 0, 0, 0], tiles: [] };
after(async () => {
  if (!far || !pond.tiles.length) return;
  await truth(`local s = P.surface for _, e in ipairs(s.find_entities_filtered{area = {{${pond.box[0] - 2}, ${pond.box[1] - 2}}, {${pond.box[2] + 2}, ${pond.box[3] + 2}}}, force = P.force}) do if e.type ~= 'character' then e.destroy() end end
    s.set_tiles(helpers.json_to_table([==[${JSON.stringify(pond.tiles)}]==])) return true`).catch(() => {});
});

test('look_shore with no arguments, 60+ tiles from any water: a spot reachable on foot (walked to), in at most 3 map steps', { skip: SKIP_FAR }, async () => {
  await truth(`P.opened = nil P.clear_cursor() P.get_main_inventory().clear() P.teleport({${far!.x}, ${far!.y}}) return true`);
  await settle(2500);
  const nearest = await truth(`local best = 1e9 for _, t in ipairs(P.surface.find_tiles_filtered{area = {{${far!.x - 150}, ${far!.y - 150}}, {${far!.x + 150}, ${far!.y + 150}}}, collision_mask = 'player'}) do best = math.min(best, math.sqrt((t.position.x - P.position.x)^2 + (t.position.y - P.position.y)^2)) end return best`);
  assert.ok(nearest >= 60, `fixture: nearest water ${nearest}`);
  const t0 = Date.now();
  const r = await looks.shoreNearest({ refresh: true });
  const secs = (Date.now() - t0) / 1000;
  assert.ok(r.ok, JSON.stringify(r));
  const v = r.value;
  console.log(`  look_shore from ${Math.round(nearest)} tiles off the nearest water: ${secs.toFixed(1)} s, ${v.steps} map steps, ${v.spots.length} spots: ${JSON.stringify(v.spots.map((s) => [s.position.x, s.position.y, s.walk]))}`);
  assert.ok(v.steps >= 1 && v.steps <= 3 && v.spots.length >= 1 && v.spots[0].walk !== null, JSON.stringify(v));
  assert.ok(v.spots.filter((s) => s.walk !== null).length <= 3);
  assert.equal((await p.view()).render_mode, 'game', 'the map is closed again');
  const w = await p.walkTo(v.spots[0].stand, 1.5, 150000);
  assert.ok(w.ok, 'the stand tile can be walked to: ' + JSON.stringify(w));
  const green = await truth(`return P.surface.can_place_entity{name = 'offshore-pump', position = {${v.spots[0].position.x}, ${v.spots[0].position.y}}, direction = defines.direction.${v.spots[0].direction}, force = P.force, build_check_type = defines.build_check_type.manual}`);
  assert.equal(green, true);
  found = v;
});

test('a nearer pond walled in is not chosen; setup_power from the far spot builds at the real shore: a working engine (seconds measured)', { skip: SKIP_FAR }, async () => {
  assert.ok(found, 'needs the first live test');
  const s0 = found!.spots[0];
  // the lab 16 tiles from the real stand tile toward the far spot, on free land; the walled pond 12 tiles to one side of the lab
  const dx = far!.x - s0.stand.x, dy = far!.y - s0.stand.y, len = Math.hypot(dx, dy);
  const want = { x: s0.stand.x + (dx / len) * 16, y: s0.stand.y + (dy / len) * 16 };
  const lab = await truth(`local p = P.surface.find_non_colliding_position('lab', {${want.x}, ${want.y}}, 10, 1) return p`) as { x: number; y: number };
  const pc = { x: Math.round(lab.x + (-dy / len) * 14), y: Math.round(lab.y + (dx / len) * 14) }; // pond centre, perpendicular to the way
  pond.box = [pc.x - 8, pc.y - 7, pc.x + 8, pc.y + 7];
  const [x0, y0, x1, y1] = pond.box;
  const dry = await truth(`return #P.surface.find_tiles_filtered{area = {{${x0 - 1}, ${y0 - 1}}, {${x1 + 2}, ${y1 + 2}}}, collision_mask = 'player'}`);
  assert.equal(dry, 0, 'fixture: the pond site is dry land');
  pond.tiles = await truth(`local s, t = P.surface, {} for x = ${pc.x - 3}, ${pc.x + 2} do for y = ${pc.y - 2}, ${pc.y + 1} do t[#t+1] = {name = s.get_tile(x, y).name, position = {x, y}} end end return t`);
  await truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{name = {'offshore-pump', 'boiler', 'steam-engine', 'small-electric-pole', 'lab'}, force = P.force}) do e.destroy() end
    for _, e in ipairs(s.find_entities_filtered{area = {{${x0 - 2}, ${y0 - 2}}, {${x1 + 3}, ${y1 + 3}}}, type = {'tree', 'simple-entity', 'cliff'}}) do e.destroy() end
    local t = {} for x = ${pc.x - 3}, ${pc.x + 2} do for y = ${pc.y - 2}, ${pc.y + 1} do t[#t+1] = {name = 'water', position = {x, y}} end end
    s.set_tiles(t)
    for x = ${x0}, ${x1} do for y = ${y0}, ${y1} do if x == ${x0} or x == ${x1} or y == ${y0} or y == ${y1} then s.create_entity{name = 'stone-wall', position = {x + 0.5, y + 0.5}, force = P.force} end end end
    s.create_entity{name = 'lab', position = {${lab.x}, ${lab.y}}, force = P.force}
    P.force.chart(s, {{${x0 - 8}, ${y0 - 8}}, {${x1 + 8}, ${y1 + 8}}})
    P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
    P.teleport({${far!.x}, ${far!.y}})
    for n, c in pairs{['offshore-pump'] = 1, boiler = 1, ['steam-engine'] = 1, ['small-electric-pole'] = 10, coal = 20} do P.insert{name = n, count = c} end
    return true`);
  await settle(3000);
  const inRing = (q: { x: number; y: number }) => q.x > x0 && q.x < x1 && q.y > y0 && q.y < y1;

  const seen = await looks.shoreNearest({ near: lab, refresh: true });
  assert.ok(seen.ok, JSON.stringify(seen));
  const good = seen.value.spots.filter((s) => s.walk !== null), bad = seen.value.spots.filter((s) => s.walk === null);
  console.log(`  near the lab: ${seen.value.steps} steps, ${seen.value.seconds} s; reachable ${JSON.stringify(good.map((s) => [s.position.x, s.position.y, s.walk]))}; not reachable ${JSON.stringify(bad.map((s) => [s.position.x, s.position.y]))}`);
  assert.ok(good.length >= 1 && good.every((s) => !inRing(s.stand) && !inRing(s.position)), 'the walled pond is not chosen: ' + JSON.stringify(seen.value.spots));
  assert.ok(bad.length >= 1 && bad.every((s) => inRing(s.position)), 'the walled pond is listed as not reachable: ' + JSON.stringify(seen.value.spots));
  assert.ok(seen.value.spots.indexOf(bad[0]) > seen.value.spots.indexOf(good[good.length - 1]), 'unreachable ones come last');

  const t0 = Date.now();
  const r = await power(p, { consumer: { name: 'lab', position: lab }, engines: 1, maxSeconds: 130, ...wiring() });
  const secs = (Date.now() - t0) / 1000;
  console.log(`  setup_power from ${Math.round(Math.hypot(far!.x - lab.x, far!.y - lab.y))} tiles off, a walled pond nearer than the shore: ${secs.toFixed(1)} s: ${JSON.stringify(r.placed.map((x) => [x.name, x.position.x, x.position.y]))} statuses ${JSON.stringify(r.statuses)}`);
  assert.ok(r.ok, JSON.stringify(r));
  const pump = r.placed.find((x) => x.name === 'offshore-pump')!;
  assert.ok(!inRing(pump.position), 'the pump is not inside the wall: ' + JSON.stringify(pump));
  const area = `{{${lab.x - 80}, ${lab.y - 80}}, {${lab.x + 80}, ${lab.y + 80}}}`;
  assert.ok((await truth(`return P.surface.find_entities_filtered{name = 'steam-engine', area = ${area}}[1].get_fluid_count('steam')`)) > 0, 'steam reached the engine');
  assert.ok((await truth(`return P.surface.find_entities_filtered{name = 'lab', position = {${lab.x}, ${lab.y}}, radius = 1}[1].energy`)) > 0, 'the lab has energy');
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{area = ${area}, name = {'offshore-pump', 'boiler', 'steam-engine', 'small-electric-pole', 'lab'}}) do e.destroy() end return true`);
});

// Registered last: node runs `after` hooks in the order they were registered, so the tile restores above still have their RCON.
after(async () => { await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
