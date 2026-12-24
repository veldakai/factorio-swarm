// Live: where a drive ends for an order, and who drives an idle agent away. An order in the middle of a drive past a nest with 20 medium
// biters behind the car; an agent idle in its car, and one on foot without a magazine beside it, with 15 biters coming. Prints the health of car and player.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { driveTo, SAFE_NEST_TILES } from '../../../rig/src/routines/drive-to.ts';
import { carBeside, driveAway } from '../../../rig/src/routines/drive-away.ts';
import { readVehicle } from '../../../rig/src/drive.ts';
import { CAR, planDrive, readGround, type Drive } from '../../../rig/src/drive-path.ts';
import { readCombat } from '../../../rig/src/combat.ts';
import { endingSoon } from '../../../rig/src/cancel.ts';
import { enemiesInSight, forgetNests, useKnown } from '../../../rig/src/threats.ts';
import type { Danger } from '../../../rig/src/safe-route.ts';
import type { Pos } from '../../../rig/src/senses.ts';
import { selfDefence } from '../../src/self-defence.ts';

const { p, truth, rcon } = await connect();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const HALF = 640;
const clean = () => truth(`if P.driving then P.driving = false end
  for _, e in ipairs(P.surface.find_entities_filtered{type = {'car', 'ammo-turret'}}) do e.destroy() end
  for _, e in ipairs(P.surface.find_entities_filtered{force = 'enemy'}) do e.destroy() end return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });
await clean();
await truth('game.map_settings.enemy_expansion.enabled = false game.forces.enemy.set_evolution_factor(0.4, P.surface) return true');
for (let i = -HALF; i < HALF; i += 160) {
  await truth(`local s = P.surface for x = ${i / 32}, ${(i + 160) / 32 - 1} do for y = ${-HALF / 32}, ${HALF / 32 - 1} do s.request_to_generate_chunks({x * 32 + 16, y * 32 + 16}, 0) end end s.force_generate_chunk_requests() return true`);
}
await clean();

const known = (dangers: Danger[], turrets: Pos[] = []) => useKnown(p.bridge, { dangers: async () => dangers, turrets: async () => turrets, allows: async () => undefined, noClearing: async () => false });
/** Stands at home, alive, with a car in the bag and everything charted. */
async function ready(): Promise<Pos> {
  for (let i = 0; i < 80 && !(await truth('return P.character ~= nil')); i++) await wait(500);
  await clean();
  forgetNests(p.bridge, () => true);
  known([]);
  await arena(truth);
  await truth(`P.force.chart(P.surface, {{-${HALF}, -${HALF}}, {${HALF}, ${HALF}}}) P.insert{name = 'car', count = 1} P.insert{name = 'coal', count = 50} P.character.health = P.character.max_health return true`);
  await wait(2500);
  return (await p.self()).position;
}
/** Medium biters round a place that go for the player, whatever stands between. */
const biters = (n: number, x: number, y: number): Promise<number> => truth(`local n = 0 for i = 1, ${n} do local q = P.surface.find_non_colliding_position('medium-biter', {${x} + i % 5 * 2, ${y} + math.floor(i / 5) * 2}, 30, 0.5)
  local e = q and P.surface.create_entity{name = 'medium-biter', position = q, force = 'enemy'}
  if e then n = n + 1 e.commandable.set_command{type = defines.command.attack, target = P.vehicle or P.character, distraction = defines.distraction.none} end end return n`);
type Truth = { car: number; body: number; x: number; y: number; speed: number; near: number };
const state = (): Promise<Truth> => truth(`local v, c, o, n = P.vehicle, P.character, P.position, 9999
  for _, e in ipairs(P.surface.find_entities_filtered{type = 'unit', force = 'enemy'}) do n = math.min(n, math.sqrt((e.position.x - o.x) ^ 2 + (e.position.y - o.y) ^ 2)) end
  return {car = v and v.health or -1, body = c and c.health or 0, x = o.x, y = o.y, speed = v and v.speed * 60 or 0, near = n}`);
/** The server's truth ten times a second. */
function watch(each?: (s: Truth) => void) {
  const all: Truth[] = [];
  let over = false;
  const run = (async () => { while (!over) { const s = await state(); all.push(s); each?.(s); await wait(100); } })();
  return { all, end: async () => { over = true; await run; const cars = all.filter((s) => s.car >= 0).map((s) => s.car); return { lowestCar: Math.round(Math.min(...cars)), lowestBody: Math.round(Math.min(...all.map((s) => s.body))), nearest: Math.round(Math.min(...all.map((s) => s.near))) }; } };
}
/** Self-defence over the real hands, as run.ts builds it. */
const defence = (fights: string[]) => selfDefence({
  read: () => readCombat(p.bridge, p.name), hands: p, seated: async () => (await readVehicle(p.bridge, p.name))?.health ?? false,
  fight: async () => { fights.push('fight'); return { ok: false, reason: 'no fight in this test', enemies_seen: {}, enemies_left: 0, health: 0, max_health: 250, magazines_left: 0, destroyed: [] }; },
  stepAway: async () => ({ ok: false }), driveAway: () => driveAway(p as never, { log: (l) => console.log('  ', Date.now() % 100_000, l) }), carBeside: async () => (await carBeside(p)) !== undefined, sight: () => enemiesInSight(p.bridge, p.name),
  onFight: (a) => console.log('self-defence', JSON.stringify(a)),
});
/** No tree, rock, cliff or water within 12 tiles: what a car in a thicket can do is not asked here. */
const openAt = (at: Pos): Promise<boolean> => truth(`local b = {{${at.x} - 12, ${at.y} - 12}, {${at.x} + 12, ${at.y} + 12}} return P.surface.count_entities_filtered{area = b, type = {'tree', 'simple-entity', 'cliff'}} == 0 and P.surface.count_tiles_filtered{area = b, collision_mask = 'player'} == 0`);
async function placeFor(home: Pos, tiles: number, angle: number, open = false): Promise<{ to: Pos; way: Pos[] }> {
  let d: Drive | undefined;
  for (let turn = 0; turn < 360; turn += 15) {
    const rad = ((angle + turn) * Math.PI) / 180, at = await truth(`local a = P.surface.find_non_colliding_position('tank', {${home.x + tiles * Math.cos(rad)}, ${home.y + tiles * Math.sin(rad)}}, 60, 2) return a and {x = a.x, y = a.y} or {}`);
    if (at.x === undefined || (open && !(await openAt(at)))) continue;
    d = await planDrive(readGround(p.bridge, p.name), home, at, CAR);
    if (d.ok && d.way.length > tiles && d.way.length < tiles * 1.5) return { to: at, way: d.way };
  }
  throw new Error(JSON.stringify(d ?? 'no land').slice(0, 200));
}

test('an order in the middle of 450 tiles, a nest beside the way and 20 medium biters behind: it ends far from both, and the same call arrives', async () => {
  const home = await ready(), { to, way } = await placeFor(home, 450, 0), mid = Math.floor(way.length / 2), a = way[mid - 5]!, b = way[mid + 5]!, m = way[mid]!;
  const len = Math.hypot(b.x - a.x, b.y - a.y), spot = { x: m.x - ((b.y - a.y) / len) * 70, y: m.y + ((b.x - a.x) / len) * 70 };
  const nest = await truth(`local q = P.surface.find_non_colliding_position('biter-spawner', {${spot.x}, ${spot.y}}, 40, 1) local e = P.surface.create_entity{name = 'biter-spawner', position = q, force = 'enemy'} return {x = q.x, y = q.y}`);
  known([{ ...nest, worm: false }]);
  let ordered = 0, came = 0, at: Truth | undefined;
  const w = watch((s) => {
    if (ordered || s.car < 0 || Math.hypot(s.x - m.x, s.y - m.y) > 40) return;
    ordered = Date.now(); at = s;
    const back = Math.hypot(s.x - home.x, s.y - home.y);
    void biters(20, s.x + ((home.x - s.x) / back) * 45, s.y + ((home.y - s.y) / back) * 45).then((n) => { came = n; });
  });
  const log: string[] = [], r = await endingSoon(() => ordered > 0, () => driveTo(p as never, to, { log: (l) => log.push(l) })) as any;
  const after_ = (Date.now() - ordered) / 1000, end = await state();
  const lines: string[] = [], fights: string[] = [], d = defence(fights), calm = d.whileIdle(); // the agent thinks
  await wait(20_000);
  await calm();
  const thought = await state();
  lines.push(d.lines() ?? '');
  const on = r.ok ? undefined : await driveTo(p as never, to, { log: (l) => log.push(l) }) as any;
  const sum = await w.end();
  console.log('order', JSON.stringify({ at, came, reason: r.reason, note: r.note, next: r.next, secondsAfter: Math.round(after_ * 10) / 10, end, nestOff: Math.round(Math.hypot(end.x - nest.x, end.y - nest.y)), thought, lines, fights, on: on && { ok: on.ok, reason: on.reason, tiles: on.tiles, from: on.from_target }, sum, log }));
  assert.ok(ordered && came === 20, String(came));
  assert.ok(r.ended || r.ok, JSON.stringify(r));
  assert.ok(sum.lowestBody > 200 && sum.lowestCar > 200, JSON.stringify(sum));
  if (r.ended) assert.ok(Math.hypot(end.x - nest.x, end.y - nest.y) > SAFE_NEST_TILES - 3);
  assert.ok((on ?? r).ok, JSON.stringify(on ?? r));
});

test('into land nobody has seen with 6 biters after it: the car turns back and lives', async () => {
  const home = await ready(), { to, way } = await placeFor(home, 450, 0), at = way[230]!;
  await truth(`P.force.clear_chart(P.surface) P.force.chart(P.surface, {{${home.x} - 200, ${home.y} - 200}, {${home.x} + 200, ${home.y} + 200}}) return true`);
  await wait(3000);
  const dry = await driveTo(p as never, to, { dryRun: true }) as any, log: string[] = [];
  let sent = 0;
  const w = watch((s) => { if (!sent && s.car >= 0 && Math.hypot(s.x - home.x, s.y - home.y) > 170) { sent = 1; void biters(6, at.x + 10, at.y - 30); } });
  const r = await driveTo(p as never, to, { log: (l) => log.push(l) }) as any, end = await state(), sum = await w.end();
  console.log('dark', JSON.stringify({ dry: dry.note, reason: r.reason, note: r.note, next: r.next, tiles: r.tiles, seconds: r.seconds, end, sum, log }));
  assert.match(dry.note, /tiles lead through land nobody has seen/);
  assert.match(r.reason, /^turned back from/);
  assert.ok(sum.lowestCar > 200 && sum.lowestBody === 250, JSON.stringify(sum));
});

for (const [what, onFoot] of [['idle in the car', false], ['on foot beside the car without a magazine', true]] as const) test(`${what}, 15 biters coming: self-defence takes it away in the car`, async () => {
  const home = await ready(), { to } = await placeFor(home, 150, onFoot ? 180 : 90, true);
  const there = await driveTo(p as never, to) as any;
  assert.ok(there.ok, JSON.stringify(there));
  await truth("P.character.get_inventory(defines.inventory.character_ammo).clear() return true");
  if (!onFoot) { await p.walkTo({ x: there.car.x, y: there.car.y }, 2.6, 8000); await p.tap('toggle-driving'); await wait(1000); assert.ok(await readVehicle(p.bridge, p.name)); }
  if (!onFoot) { // the team's loaded turrets at home
    await truth(`for i = 0, 3 do local q = P.surface.find_non_colliding_position('gun-turret', {${home.x} + i * 3, ${home.y}}, 20, 1) local t = P.surface.create_entity{name = 'gun-turret', position = q, force = P.force} t.insert{name = 'firearm-magazine', count = 50} end return true`);
    known([], [home]);
  }
  const from = await state(), rad = Math.atan2(from.y - home.y, from.x - home.x);
  const w = watch(), fights: string[] = [], d = defence(fights), calm = d.whileIdle();
  assert.equal(await biters(15, from.x + 60 * Math.cos(rad), from.y + 60 * Math.sin(rad)), 15);
  await wait(25_000);
  await calm();
  const end = await state(), sum = await w.end(), first = w.all.findIndex((s) => Math.abs(s.speed) > 3), near = w.all[first]?.near;
  const go = w.all.findIndex((s) => Math.abs(s.speed) > 0.5);
  console.log(what, w.all.slice(Math.max(0, go - 1), go + 40).map((s) => `${Math.round(s.x)},${Math.round(s.y)} v${Math.round(s.speed)} n${Math.round(s.near)}`).join(' | '));
  console.log(what, JSON.stringify({ sum, startedWithNearestAt: near && Math.round(near), away: Math.round(Math.hypot(end.x - from.x, end.y - from.y)), end, lines: d.lines(), fights }));
  assert.ok(sum.lowestBody > 150, JSON.stringify(sum));
  assert.ok(sum.lowestCar > 200, JSON.stringify(sum));
  assert.ok(Math.hypot(end.x - from.x, end.y - from.y) > 60);
  assert.deepEqual(fights, []);
});
