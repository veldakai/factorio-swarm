// Live: a nest that was founded on land charted long ago stands on the way of drive_to: 4 spawners, 3 worms and 20 biters under the fog,
// 300 tiles ahead, evolution 0.63. The vehicle must turn away and come out alive. Prints the lowest health and the nearest distance to a spawner of every drive.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { driveTo } from '../../src/routines/drive-to.ts';
import { NEST_CLEAR } from '../../src/drive.ts';
import { CAR, planDrive, readGround, TANK, type Drive } from '../../src/drive-path.ts';
import { forgetNests, seenSoFar } from '../../src/threats.ts';

const { p, truth, rcon } = await connect();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const AWAY = 420, NEST_AT = 300, HALF = 640;
const clean = () => truth(`if P.driving then P.driving = false end
  for _, e in ipairs(P.surface.find_entities_filtered{type = 'car'}) do e.destroy() end
  for _, e in ipairs(P.surface.find_entities_filtered{force = 'enemy'}) do e.destroy() end return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });
await truth('return true').catch(() => {});
await clean();
await truth("game.map_settings.enemy_expansion.enabled = false game.forces.enemy.set_evolution_factor(0.63, P.surface) return true");
for (let i = -HALF; i < HALF; i += 160) { // in strips: one request for all of it would stop the game for long
  await truth(`local s = P.surface for x = ${i / 32}, ${(i + 160) / 32 - 1} do for y = ${-HALF / 32}, ${HALF / 32 - 1} do s.request_to_generate_chunks({x * 32 + 16, y * 32 + 16}, 0) end end s.force_generate_chunk_requests() return true`);
}
await clean();

/** Stands at home with the vehicle in the bag, everything charted and under fog but the land round home. */
async function ready(vehicle: string): Promise<{ x: number; y: number }> {
  for (let i = 0; i < 80 && !(await truth('return P.character ~= nil')); i++) await wait(500); // killed in the drive before: it comes back by itself
  await clean();
  forgetNests(p.bridge, () => true);
  await arena(truth);
  await truth(`P.force.chart(P.surface, {{-${HALF}, -${HALF}}, {${HALF}, ${HALF}}}) P.insert{name = '${vehicle}', count = 1} P.insert{name = 'coal', count = 50} P.character.health = P.character.max_health return true`);
  return (await p.self()).position;
}
const fogged = async (at: { x: number; y: number }) => { // a chart shows its land for some seconds
  for (let i = 0; i < 120; i++) { if (!(await truth(`return P.force.is_chunk_visible(P.surface, {math.floor(${at.x} / 32), math.floor(${at.y} / 32)})`))) return true; await wait(500); }
  return false;
};

const rows: Record<string, unknown>[] = [];
async function drive(vehicle: 'car' | 'tank', angle: number, crowd = false) {
  const home = await ready(vehicle);
  await wait(2500);
  let to = home, d: Drive | undefined;
  for (let turn = 0; turn < 60 && !d?.ok; turn += 12) { // land where a car can get to, about that way
    const rad = ((angle + turn) * Math.PI) / 180;
    const at = await truth(`local a = P.surface.find_non_colliding_position('tank', {${home.x + AWAY * Math.cos(rad)}, ${home.y + AWAY * Math.sin(rad)}}, 60, 2) return a and {x = a.x, y = a.y} or {}`);
    if (at.x === undefined) continue;
    to = at;
    d = await planDrive(readGround(p.bridge, p.name), home, to, vehicle === 'car' ? CAR : TANK);
  }
  assert.ok(d?.ok, JSON.stringify(d ?? 'no land').slice(0, 200));
  let k = 0;
  while (k < d.way.length - 1 && Math.hypot(d.way[k]!.x - home.x, d.way[k]!.y - home.y) < NEST_AT) k++;
  const nest = d.way[k]!;
  assert.ok(await fogged(nest), 'the place of the nest stays in sight');
  const made = await truth(crowd ? `local n = 0 for i = 1, 25 do local q = P.surface.find_non_colliding_position('medium-biter', {${nest.x} + i % 5 * 2 - 4, ${nest.y} + math.floor(i / 5) * 2 - 5}, 20, 0.5) if q and P.surface.create_entity{name = 'medium-biter', position = q, force = 'enemy'} then n = n + 1 end end return {spawners = 0, worms = 0, biters = n}` : `local s, n = P.surface, {spawners = 0, worms = 0, biters = 0}
    local function put(name, r, a) local q = s.find_non_colliding_position(name, {${nest.x} + r * math.cos(a), ${nest.y} + r * math.sin(a)}, 25, 0.5) return q and s.create_entity{name = name, position = q, force = 'enemy'} end
    for i = 1, 4 do if put(i % 2 == 0 and 'spitter-spawner' or 'biter-spawner', 9, i * math.pi / 2) then n.spawners = n.spawners + 1 end end
    for i = 1, 3 do if put(i == 1 and 'big-worm-turret' or 'medium-worm-turret', 16, i * 2 * math.pi / 3) then n.worms = n.worms + 1 end end
    for i = 1, 20 do if put(i % 4 == 0 and 'big-biter' or 'medium-biter', 20, i * math.pi / 10) then n.biters = n.biters + 1 end end return n`);
  assert.deepEqual(made, crowd ? { spawners: 0, worms: 0, biters: 25 } : { spawners: 4, worms: 3, biters: 20 });
  await wait(1000);
  assert.deepEqual(seenSoFar(p.bridge), [], 'nobody has seen the nest');
  // The server's truth beside the drive.
  let over = false, low = Infinity, near = Infinity, dead = false, sat = false;
  const watch = (async () => {
    while (!over) {
      const s = await truth(`local v, c = P.vehicle, P.character local o = P.position local n = 9999
        for _, e in ipairs(P.surface.find_entities_filtered{type = 'unit-spawner', force = 'enemy'}) do n = math.min(n, math.sqrt((e.position.x - o.x) ^ 2 + (e.position.y - o.y) ^ 2)) end
        return {health = v and v.health or -1, near = n, alive = c ~= nil}`);
      if (s.alive) near = Math.min(near, s.near);
      if (s.health >= 0) { sat = true; low = Math.min(low, s.health); }
      if (!s.alive) dead = true;
      await wait(100);
    }
  })();
  const log: string[] = [], r = await driveTo(p as never, to, { log: (l) => log.push(l) }) as any;
  over = true; await watch;
  const cars = await truth("local v = P.surface.find_entities_filtered{type = 'car'}[1] return {health = v and v.health or 0}");
  const row = { vehicle, angle, ...(crowd ? { crowd } : {}), ok: r.ok, reason: r.reason, next: r.next, tiles: r.tiles, seconds: r.seconds, from_target: r.from_target, lowest: Math.round(low), left: Math.round(cars.health), nearest: Math.round(near), nestOff: Math.round(Math.hypot(nest.x - to.x, nest.y - to.y)), dead, log };
  rows.push(row);
  console.log('drive', JSON.stringify(row));
  assert.ok(sat);
  assert.ok(!dead, 'the player died');
  assert.ok(cars.health > 0, 'the vehicle is gone');
  assert.ok(near > NEST_CLEAR, `${near} tiles from a spawner`);
  assert.match(log[0] ?? '', crowd ? /enemies stand on the way/ : /a nest nobody had seen/);
}

const only = process.env.RDN_ONLY?.split(','); // some drives only, by number
for (const [n, [vehicle, angle]] of ([['car', 0], ['tank', 75], ['car', 145], ['tank', 215], ['car', 290]] as const).entries()) {
  if (!only || only.includes(String(n))) test(`${vehicle}, ${angle} degrees: it turns away from the nest nobody had seen`, () => drive(vehicle, angle));
}
if (!only || only.includes('5')) test('car, 180 degrees: it turns away from 25 medium biters on the way', () => drive('car', 180, true));
