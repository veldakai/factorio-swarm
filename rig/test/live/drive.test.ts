// Live: drive_to puts a car down, drives it 150 tiles, comes back in the same car, and carries cargo in the trunk. A stopped call leaves the player on foot beside it.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { driveTo } from '../../src/routines/drive-to.ts';
import { peopleNear, readVehicle } from '../../src/drive.ts';
import { planDrive, readGround, CAR } from '../../src/drive-path.ts';
import { endingSoon, stoppable } from '../../src/cancel.ts';
import { BLOCK } from '../../src/wayfind.ts';

const { p, truth, rcon } = await connect();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = () => truth("P.driving = false for _, e in ipairs(P.surface.find_entities_filtered{type = 'car', position = P.position, radius = 400}) do e.destroy() end for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 600, force = 'enemy', type = 'unit'}) do e.destroy() end for _, e in ipairs(P.surface.find_entities_filtered{type = 'character', position = P.position, radius = 600}) do if not e.player then e.destroy() end end return true");
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });
await truth('return true').catch(() => {}); // a fresh server answers the first command with its achievements warning
await clean();
for (let i = 0; i < 60 && !(await truth('return P.character ~= nil')); i++) await wait(500); // killed in an earlier run: it comes back by itself
await arena(truth);
await truth(`local s, c = P.surface, P.position
  for x = math.floor((c.x - 60) / 32), math.floor((c.x + 260) / 32) do for y = math.floor((c.y - 90) / 32), math.floor((c.y + 90) / 32) do s.request_to_generate_chunks({x * 32 + 16, y * 32 + 16}, 0) end end
  s.force_generate_chunk_requests() P.force.chart(s, {{c.x - 60, c.y - 90}, {c.x + 260, c.y + 90}})
  P.get_main_inventory().clear() P.insert{name = 'car', count = 1} P.insert{name = 'coal', count = 50} P.insert{name = 'iron-plate', count = 300} return true`);
await wait(2500);
const home = (await p.self()).position;
const far = await truth(`local a = P.surface.find_non_colliding_position('car', {${home.x} + 150, ${home.y}}, 60, 1) return {x = a.x, y = a.y}`);
const cars = () => truth("local n, o = 0, {} for _, e in ipairs(P.surface.find_entities_filtered{type = 'car', position = P.position, radius = 400}) do n = n + 1 o = {x = e.position.x, y = e.position.y, health = e.health, plates = e.get_inventory(defines.inventory.car_trunk).get_item_count('iron-plate')} end o.n = n return o");
let car: { name: string; x: number; y: number };

test('from the bag to a place 150 tiles away, undamaged, out of the car', async () => {
  const r = await driveTo(p as never, far);
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(r.from_target < 15, String(r.from_target));
  assert.equal(await readVehicle(p.bridge, p.name), null);
  const c = await cars();
  assert.equal(c.n, 1);
  assert.ok(c.health > 400, String(c.health));
  car = r.car;
  assert.ok(Math.hypot(c.x - car.x, c.y - car.y) < 0.2);
});

test('cargo into the trunk, home in the same car, the cargo is there', async () => {
  const put = await p.insertInto({ name: car.name, position: { x: car.x, y: car.y } }, 'iron-plate', 250);
  assert.ok(put.ok, JSON.stringify(put));
  const r = await driveTo(p as never, home);
  assert.ok(r.ok, JSON.stringify(r));
  const c = await cars();
  assert.equal(c.n, 1);
  assert.equal(c.plates, 250);
  assert.match(r.note!, /the trunk holds 250 iron-plate/);
});

test('stopped under way: brakes, gets out, holds no key', async () => {
  const stop = AbortSignal.timeout(6000);
  const c = await stoppable(() => driveTo(p as never, far), { limitMs: 60_000, hands: p, signals: [stop] });
  assert.ok(!(c.value as { ok?: boolean } | undefined)?.ok, JSON.stringify(c));
  await wait(500);
  assert.equal(await readVehicle(p.bridge, p.name), null);
  const a = await cars(), b = (await wait(700), await cars());
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 0.1, 'the car still rolls');
});

/** Characters without a player, as teammates; the ground truth of their health. */
const folk = {
  put: (x: number, y: number) => truth(`local e = P.surface.create_entity{name = 'character', position = {${x}, ${y}}, force = P.force} return {x = e.position.x, y = e.position.y}`),
  health: () => truth("local o = {} for _, e in ipairs(P.surface.find_entities_filtered{type = 'character', position = P.position, radius = 600}) do if not e.player then o[#o + 1] = e.health end end return o"),
  clear: () => truth("for _, e in ipairs(P.surface.find_entities_filtered{type = 'character', position = P.position, radius = 600}) do if not e.player then e.destroy() end end return true"),
};
const place = async () => (await p.self()).position;
/** The other end of the course from where the player is. */
const other = async () => { const a = await place(); return Math.hypot(a.x - far.x, a.y - far.y) < 60 ? home : far; };

test('a teammate standing on the planned way keeps all health, and one who turns up 35 tiles before the car', async () => {
  const to = await other(), from = await place();
  const d = await planDrive(readGround(p.bridge, p.name, from), from, to, CAR);
  assert.ok(d.ok && d.way.length > 80, JSON.stringify(d).slice(0, 200));
  const mid = d.way[Math.floor(d.way.length / 2)]!;
  await folk.put(mid.x, mid.y);
  await wait(500);
  assert.equal((await peopleNear(p.bridge, p.name, 200)).length, 1, 'the sense sees the teammate');
  const logs: string[] = [];
  const r = await driveTo(p as never, to, { log: (l) => logs.push(l) });
  assert.ok(r.ok, JSON.stringify([r, logs]));
  assert.deepEqual(await folk.health(), [250]);
  await folk.clear();
  const back = await other();
  let put = false, stop = false;
  const watch = (async () => {
    while (!put && !stop) {
      const v = await readVehicle(p.bridge, p.name);
      if (v && v.speed > 15) { put = true; await folk.put(v.position.x + Math.sin(v.heading) * 35, v.position.y - Math.cos(v.heading) * 35); }
      await wait(60);
    }
  })();
  const r2 = await driveTo(p as never, back, { log: (l) => logs.push(l) });
  stop = true; await watch;
  console.log('drive notes', JSON.stringify(logs));
  assert.ok(put, 'the car never got fast');
  assert.ok(r2.ok, JSON.stringify([r2, logs]));
  assert.deepEqual(await folk.health(), [250]);
  await folk.clear();
});

test('a new order to a tank among 20 medium biters: the player is not put out among them; walk_to later gets out and knows where it stands', async () => {
  await clean();
  await truth("P.insert{name = 'tank', count = 1} P.insert{name = 'coal', count = 40} return true");
  await wait(500);
  const to = await other();
  let wanted = false, bitten = false;
  const watch = (async () => {
    for (let i = 0; i < 300 && !bitten; i++) {
      const v = await readVehicle(p.bridge, p.name);
      if (v && v.speed > 10) {
        bitten = true;
        await truth(`for i = 1, 20 do local a = i * math.pi / 10 local q = P.surface.find_non_colliding_position('medium-biter', {P.position.x + 14 * math.cos(a), P.position.y + 14 * math.sin(a)}, 8, 0.5) if q then local e = P.surface.create_entity{name = 'medium-biter', position = q, force = 'enemy'} e.commandable.set_command{type = defines.command.attack, target = P.character} end end return true`);
        wanted = true;
      }
      await wait(60);
    }
  })();
  const outs: number[] = []; // enemies within 25 tiles when the player is first on foot again
  const r = await endingSoon(() => wanted, () => driveTo(p as never, to)) as any;
  await watch;
  const seated = await readVehicle(p.bridge, p.name);
  outs.push(await truth("return P.surface.count_entities_filtered{position = P.position, radius = 25, force = 'enemy', type = 'unit'}"));
  console.log('order among biters', JSON.stringify({ r, seated: !!seated, near: outs[0] }));
  assert.ok(bitten);
  assert.ok(seated || outs[0] === 0, 'on foot among enemies');
  assert.ok((await p.self()).health! > 200);
  await truth("for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 600, force = 'enemy', type = 'unit'}) do e.destroy() end return true");
  if (!seated) await truth("local c = P.surface.find_entities_filtered{type = 'car', position = P.position, radius = 30}[1] c.set_driver(P) return true");
  await wait(500);
  p.leftCar = undefined;
  const at = await place(), w = await p.walkTo({ x: at.x + 6, y: at.y }, 1.5, 15_000);
  assert.ok(w.ok, JSON.stringify(w));
  const c = await cars(), left = (p as { leftCar?: { position: { x: number; y: number }; loose: boolean } }).leftCar;
  assert.ok(left && !left.loose && Math.hypot(left.position.x - c.x, left.position.y - c.y) < 0.2, JSON.stringify([left, c]));
});

test('slanted cliffs: a tile is closed for the car exactly where the cliff really is', async (t) => {
  const near = await truth(`P.force.chart(P.surface, {{P.position.x - 300, P.position.y - 300}, {P.position.x + 300, P.position.y + 300}})
    local c = P.surface.find_entities_filtered{type = 'cliff', position = P.position, radius = 300, limit = 1}[1] return c and {x = c.position.x, y = c.position.y} or {}`);
  if (near.x === undefined) return t.skip('no cliff within 300 tiles');
  await wait(2500);
  const bx = Math.floor(near.x / BLOCK), by = Math.floor(near.y / BLOCK), cells = await readGround(p.bridge, p.name)(bx, by);
  const list = (v: unknown) => (Array.isArray(v) ? v as number[] : []); // an empty table is {}
  // The game's own answer: a probe of 0.8 x 0.8 tiles in the middle of each tile.
  const real = list(await truth(`local o, S = {}, P.surface for j = 0, ${BLOCK - 1} do for i = 0, ${BLOCK - 1} do local x, y = ${bx * BLOCK} + i + 0.5, ${by * BLOCK} + j + 0.5
    if S.count_entities_filtered{area = {{x - 0.4, y - 0.4}, {x + 0.4, y + 0.4}}, type = 'cliff'} > 0 then o[#o + 1] = j * ${BLOCK} + i end end end return o`));
  const water = new Set(list(await truth(`local o, S = {}, P.surface for _, t in ipairs(S.find_tiles_filtered{area = {{${bx * BLOCK}, ${by * BLOCK}}, {${(bx + 1) * BLOCK}, ${(by + 1) * BLOCK}}}, collision_mask = 'player'}) do o[#o + 1] = (t.position.y - ${by * BLOCK}) * ${BLOCK} + t.position.x - ${bx * BLOCK} end return o`)));
  const mine = [...cells].flatMap((c, k) => (c === 'w' && !water.has(k) ? [k] : [])), truthSet = new Set(real.filter((k) => !water.has(k)));
  const missed = [...truthSet].filter((k) => !mine.includes(k)).length, extra = mine.filter((k) => !truthSet.has(k)).length;
  console.log('cliffs', JSON.stringify({ tiles: truthSet.size, missed, extra }));
  assert.ok(truthSet.size > 0);
  assert.ok(missed <= truthSet.size * 0.02 && extra <= truthSet.size * 0.02, `${missed} missed, ${extra} too many of ${truthSet.size}`);
});
