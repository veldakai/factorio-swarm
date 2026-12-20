// Live: the shore look, facing at placement and one setup_power call from far away, on a lake the fixture makes (seed-free).
// Ground truth over RCON. When no clear land is found near the arena the whole file skips with a message.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { power } from '../../src/routines/power.ts';
import { Looks } from '../../src/looks.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
const settle = (ms = 800) => new Promise((r) => setTimeout(r, ms));
const looks = new Looks(p);

const home = await arena(truth, { x: 0, y: 24 });
let O: { x: number; y: number } | null = null;
for (const [dx, dy] of [[0, 75], [75, 0], [-75, 0], [0, -105], [100, 100], [-100, 100]]) {
  const x = Math.floor(home.x) + dx, y = Math.floor(home.y) + dy;
  const water = await truth(`return #P.surface.find_tiles_filtered{area = {{${x - 30}, ${y - 60}}, {${x + 30}, ${y + 12}}}, collision_mask = 'player'}`);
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
const KIT = { 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, 'small-electric-pole': 10, coal: 20 };

/** The lake (12 x 6 water tiles) at O; our entities and trees cleared; the player at `where`, the bag filled, a lab at `lab`. */
async function scene(where: [number, number], items: Record<string, number>, lab?: [number, number]) {
  await truth(`local s = P.surface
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
    lookShore: async (near) => { const s = await looks.shore(near, { radius: 40 }); return s.ok ? { ok: true, spots: s.value.spots } : s; },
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

test('setup_power with parts missing: one line, every item with a count, call again', { skip: SKIP }, async () => {
  const me: [number, number] = [O!.x + 0.5, O!.y - 6.5], lab: [number, number] = [O!.x + 3.5, O!.y - 10.5];
  await scene(me, { 'offshore-pump': 1, coal: 3 }, lab);
  const r = await power(p, { consumer: { name: 'lab', position: { x: lab[0], y: lab[1] } }, maxSeconds: 30 });
  assert.ok(!r.ok && /boiler x1, steam-engine x1, coal x7, small-electric-pole x4\. Then call setup_power again\./.test(r.reason), JSON.stringify(r));
  assert.equal(r.placed.length, 0);
});
