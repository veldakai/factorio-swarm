// Live: a machine without power is told why (place_inserter, look_at, wait_until), and a pole at the suggested spot powers it.
// Seed-free: the lake and the plant are built by the fixture (water tiles over RCON, then the power routine by input); ground truth over RCON.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { power } from '../../src/routines/power.ts';
import { Looks } from '../../src/looks.ts';
import { Memory } from '../../src/memory.ts';
import { defaultTools } from '../../../agent/src/tools.ts';
import { powerHands } from '../../../agent/src/hands-guard.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
const settle = (ms = 800) => new Promise((r) => setTimeout(r, ms));
const looks = new Looks(p, new Memory());
const hands: any = Object.assign(p, { looks }); // the tools read the player and its looks; no board here

const home = await arena(truth, { x: 0, y: 24 });
let O: { x: number; y: number } | null = null;
for (const [dx, dy] of [[0, 45], [45, 0], [-45, 0], [0, -75], [70, 70], [-70, 70], [90, -40], [100, 100], [-100, 100], [0, 150], [150, 0], [-150, 0]]) {
  const x = Math.floor(home.x) + dx, y = Math.floor(home.y) + dy;
  const water = await truth(`return #P.surface.find_tiles_filtered{area = {{${x - 20}, ${y - 30}}, {${x + 20}, ${y + 12}}}, collision_mask = 'player'}`);
  const gen = await truth(`return P.surface.is_chunk_generated({${Math.floor(x / 32)}, ${Math.floor((y - 24) / 32)}}) and P.surface.is_chunk_generated({${Math.floor(x / 32)}, ${Math.floor((y + 8) / 32)}})`);
  if (water === 0 && gen) { O = { x, y }; break; }
}
const SKIP = O ? false : 'no water-free generated land near the arena for the fixture lake';
if (SKIP) console.log('  SKIPPED: ' + SKIP);
const AREA = O ? `{{${O.x - 20}, ${O.y - 30}}, {${O.x + 20}, ${O.y + 12}}}` : '';
const LAB = O ? { x: O.x - 4.5, y: O.y - 9.5 } : { x: 0, y: 0 };
const KIT = { 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, 'small-electric-pole': 12, coal: 40, pipe: 3, inserter: 3 };
const tool = (n: string) => defaultTools().get(n)!;
const truthInserter = (x: number, y: number) => truth(`local e = P.surface.find_entities_filtered{name = 'inserter', position = {${x}, ${y}}, radius = 0.4}[1] return e and {net = e.electric_network_id or false, status = e.status} or false`);
const nearestPole = () => truth(`local best for _, e in ipairs(P.surface.find_entities_filtered{name = 'small-electric-pole', area = ${AREA}}) do if not best or (e.position.x - ${LAB.x})^2 < (best.position.x - ${LAB.x})^2 then best = e end end return best and {x = best.position.x, y = best.position.y} or false`);
let at: { x: number; y: number };

test('fixture: a running plant that powers a lab', { skip: SKIP }, async () => {
  await truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, force = P.force}) do if e.type ~= 'character' then e.destroy() end end
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, type = {'tree', 'simple-entity', 'container', 'cliff'}}) do e.destroy() end
    local t = {}
    for x = ${O!.x - 6}, ${O!.x + 5} do for y = ${O!.y}, ${O!.y + 5} do t[#t+1] = {name = 'water', position = {x, y}} end end
    s.set_tiles(t)
    P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
    P.teleport({${O!.x + 0.5}, ${O!.y - 5.5}})
    s.create_entity{name = 'lab', position = {${LAB.x}, ${LAB.y}}, force = P.force}
    ${Object.entries(KIT).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')}
    return true`);
  await settle(2500);
  const r = await power(powerHands(hands) as any, { consumer: { name: 'lab', position: LAB }, engines: 1, maxSeconds: 120 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const pole = await nearestPole();
  assert.ok(pole, 'the plant has poles');
  at = { x: Math.floor(pole.x) + 0.5 + 6, y: Math.floor(pole.y) + 0.5 };
  await settle(1500);
});

test('an inserter 6 tiles from the nearest pole: the result names the pole and a spot; a pole there powers it', { skip: SKIP }, async () => {
  await truth(`P.teleport({${at.x - 3}, ${at.y + 2}})`);
  await truth(`P.insert{name = 'small-electric-pole', count = 2} P.insert{name = 'inserter', count = 2}`);
  await settle(1500);
  const r = await tool('place_inserter').run(hands, { x: at.x, y: at.y, carries: 'north', item: 'inserter' }) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(Object.keys(r)[1], 'power', JSON.stringify(r));
  console.log('  power: ' + r.power);
  assert.match(r.power, /^placed, but it has no power: it is outside every pole's supply area\. Nearest pole: small-electric-pole at/);
  const m = /Place a small-electric-pole at about (-?[\d.]+), (-?[\d.]+) \(within 7\.5 tiles of that pole and within 2\.5 tiles of this machine\)/.exec(r.power);
  assert.ok(m, r.power);
  const before = await truthInserter(at.x, at.y);
  assert.equal(before.net, false, 'ground truth: no electric network');
  const pr = await tool('place').run(hands, { item: 'small-electric-pole', x: Number(m![1]), y: Number(m![2]), reason: '' }) as any;
  assert.equal(pr.ok, true, JSON.stringify(pr));
  assert.equal(pr.power, undefined, 'a pole needs no power');
  await settle(1500);
  const after_ = await truthInserter(at.x, at.y);
  assert.ok(after_.net, 'ground truth: connected');
  assert.notEqual(after_.status, 60 /* no_power */);
  const look = await tool('look_at').run(hands, { name: 'inserter', x: at.x, y: at.y, refresh: true }) as any;
  assert.equal(look.power, undefined, JSON.stringify(look));
});

test('an inserter inside a supply area gives no warning', { skip: SKIP }, async () => {
  const pole = await nearestPole();
  await truth(`P.teleport({${pole.x - 1}, ${pole.y + 3}}) P.insert{name = 'inserter', count = 1}`);
  await settle(1000);
  const r = await tool('place_inserter').run(hands, { x: pole.x + 1, y: pole.y, carries: 'north', item: 'inserter' }) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.power, undefined, JSON.stringify(r));
});

test('a wait on the unpowered inserter returns within 5 s and says why', { skip: SKIP }, async () => {
  await truth(`P.teleport({${at.x + 8}, ${at.y + 2}})`);
  await truth(`P.insert{name = 'inserter', count = 1}`);
  await settle(800);
  const x = at.x + 9, y = at.y;
  const placed = await tool('place_inserter').run(hands, { x, y, carries: 'north', item: 'inserter' }) as any;
  assert.equal(placed.ok, true, JSON.stringify(placed));
  assert.ok(placed.power, 'unpowered');
  const t0 = Date.now();
  const w = await tool('wait_until').run(hands, { until: 'status', what: 'working', where: `inserter@${x},${y}`, count: 0, max_seconds: 60 }) as any;
  assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
  console.log('  wait: ' + w.blocked + ' | ' + w.result);
  assert.equal(w.ended_early, true, JSON.stringify(w));
  assert.match(w.blocked, /no power/);
  assert.equal(w.held, false);
});

test('with the boiler emptied the network has no power, and the result says so', { skip: SKIP }, async () => {
  const pole = await nearestPole();
  await truth(`P.teleport({${pole.x - 1}, ${pole.y + 3}}) P.insert{name = 'inserter', count = 1}
    for _, b in ipairs(P.surface.find_entities_filtered{name = 'boiler', area = ${AREA}}) do b.get_fuel_inventory().clear() b.burner.currently_burning = nil b.burner.remaining_burning_fuel = 0 b.energy = 0 b.clear_fluid_inside() end
    for _, e in ipairs(P.surface.find_entities_filtered{name = 'steam-engine', area = ${AREA}}) do e.clear_fluid_inside() end
    return true`);
  const t0 = Date.now();
  let seen: any;
  while (Date.now() - t0 < 90000) { // the machines stop when the energy in the engine and the buffers is used: wait until an inserter on the network reads no_power
    await settle(3000);
    seen = await looks.at({ name: 'inserter', position: { x: pole.x + 1, y: pole.y } }, { refresh: true });
    if (seen.ok && seen.value.electric?.connected && seen.value.status === 'no_power') break;
  }
  console.log('  status no_power after ' + (Date.now() - t0) + ' ms: ' + JSON.stringify(seen?.value?.electric) + ' ' + seen?.value?.status);
  assert.equal(seen?.value?.status, 'no_power', 'the dry network shows on the machine');
  const r = await tool('place_inserter').run(hands, { x: pole.x - 1, y: pole.y, carries: 'north', item: 'inserter' }) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  console.log('  dry: ' + r.power);
  assert.match(r.power ?? '', /^placed, but it has no power: it is connected, but the network has no power: check the boiler fuel at -?[\d.]+, -?[\d.]+ and the steam engine\.$/, JSON.stringify(r));
});
