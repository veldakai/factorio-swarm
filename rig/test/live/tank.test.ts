// Live: fighting from the seat of a tank. Loaded and read back, the gun changed, a spawner shot by cannon, biters by machine gun under
// way, a circle with own turrets in the way, repair, and a stop in the middle that leaves no key held. On ground it makes itself.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { enter, readVehicle } from '../../src/drive.ts';
import { stoppable } from '../../src/cancel.ts';
import { chooseGun, circle, loadTank, readSight, readTank, repairTank, shootFrom, shuttle } from '../../src/tank.ts';

const { p, truth, rcon } = await connect();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const HALF = 110;
const wipe = () => truth(`P.driving = false for _, e in ipairs(P.surface.find_entities_filtered{area = {{-${HALF}, -${HALF}}, {${HALF}, ${HALF}}}}) do if not (e.type == 'character' and e.player) then e.destroy() end end return true`);
after(async () => { try { await p.releaseAll(); await wipe(); } finally { rcon.close?.(); setTimeout(() => process.exit(), 200); } });
await truth(`local s = P.surface s.always_day = true s.request_to_generate_chunks({0, 0}, 5) s.force_generate_chunk_requests()
  P.force.chart(s, {{-150, -150}, {150, 150}}) game.map_settings.enemy_expansion.enabled = false
  for _, e in ipairs(s.find_entities_filtered{position = {0, 0}, radius = 400, force = 'enemy'}) do e.destroy() end return true`);
await truth(`local t = {} for x = -${HALF}, ${HALF} do for y = -${HALF}, ${HALF} do t[#t + 1] = {name = 'grass-1', position = {x, y}} end end P.surface.set_tiles(t) return true`);

/** Empty ground, the player at x, y beside a tank (in it: seat). */
async function start(x: number, y: number, o: { seat?: boolean; bag?: string; tank?: string } = {}) {
  await wipe();
  await arena(truth, { x, y });
  await truth(`P.character.health = P.character.max_health ${o.bag ?? ''}
    local t = P.surface.create_entity{name = 'tank', position = {P.position.x + 3, P.position.y}, force = P.force, raise_built = false} t.last_user = P ${o.tank ?? ''} return true`);
  await wait(700);
  if (o.seat !== false) assert.ok(await enter(p, 'tank'), 'not in the tank');
}
const FULL = "t.insert{name = 'coal', count = 40} local a = t.get_inventory(defines.inventory.car_ammo) a[1].set_stack{name = 'cannon-shell', count = 60} a[2].set_stack{name = 'piercing-rounds-magazine', count = 200}";
const put = (name: string, x: number, y: number, force = "'enemy'", more = '') => truth(`local e = P.surface.create_entity{name = '${name}', position = {${x}, ${y}}, force = ${force}} ${more} return {x = e.position.x, y = e.position.y}`);
const count = (name: string) => truth(`return P.surface.count_entities_filtered{name = '${name}', area = {{-${HALF}, -${HALF}}, {${HALF}, ${HALF}}}}`);
const keys = () => truth('return {shoot = P.shooting_state.state, gas = P.riding_state.acceleration, wheel = P.riding_state.direction}');

test('loaded from beside it: what lies in the slots and in the trunk is what the server says', async () => {
  await start(0, 0, { seat: false, bag: "P.insert{name = 'cannon-shell', count = 150} P.insert{name = 'piercing-rounds-magazine', count = 400} P.insert{name = 'coal', count = 60} P.insert{name = 'repair-pack', count = 30} P.insert{name = 'gun-turret', count = 20}" });
  const t0 = Date.now(), r = await loadTank(p, { shells: 100, magazines: 100, fuel: 20, spare: { 'cannon-shell': 50, 'piercing-rounds-magazine': 200, 'repair-pack': 10, 'gun-turret': 12 } });
  console.log('load', Date.now() - t0, 'ms', JSON.stringify(r));
  assert.ok(r.ok, JSON.stringify(r));
  const t = await truth("local t = P.surface.find_entities_filtered{name = 'tank', position = P.position, radius = 10}[1] local a, k = t.get_inventory(defines.inventory.car_ammo), t.get_inventory(defines.inventory.car_trunk) return {s = a[1].count, m = a[2].count, f = t.get_fuel_inventory().get_item_count(), ts = k.get_item_count('cannon-shell'), tm = k.get_item_count('piercing-rounds-magazine'), tp = k.get_item_count('repair-pack'), tt = k.get_item_count('gun-turret')}");
  assert.deepEqual([r.tank.guns[0]!.count, r.tank.guns[1]!.count, r.tank.fuel.reduce((n, i) => n + i.count, 0)], [t.s, t.m, t.f]);
  assert.ok(t.s >= 100 && t.m >= 100 && t.f >= 20, JSON.stringify(t));
  assert.deepEqual([t.ts, t.tm, t.tp, t.tt], [50, 200, 10, 12]);
  assert.equal((await p.self()).cursor, null);
});

test('the gun changed twice, each time as the server says', async () => {
  assert.ok(await enter(p, 'tank'));
  const slot = () => truth('return P.vehicle.selected_gun_index');
  for (const [gun, n] of [['machine gun', 2], ['cannon', 1]] as const) {
    const r = await chooseGun(p, gun);
    assert.ok(r.ok, JSON.stringify(r));
    await wait(200);
    assert.equal(await slot(), n);
  }
});

test('a spawner shot by cannon from the seat; none is shot at through an own turret', async () => {
  await start(0, 0, { tank: FULL });
  const me = (await readVehicle(p.bridge, p.name))!.position;
  const zoom = (await p.view()).zoom;
  await put('gun-turret', me.x + 14, me.y, 'P.force');
  const shut = await put('biter-spawner', me.x + 28, me.y, "'enemy'", 'e.disabled_by_script = true');
  await wait(500);
  const no = await shootFrom(p, { gun: 'cannon', at: shut });
  console.log('through a turret', JSON.stringify(no));
  assert.ok(!no.ok && /your gun-turret .* stands on the line/.test(no.reason!), JSON.stringify(no));
  assert.equal(no.rounds.cannon, 0);
  const free = await put('biter-spawner', me.x + 10, me.y - 27, "'enemy'", 'e.disabled_by_script = true');
  await wait(500);
  const r = await shootFrom(p, { gun: 'cannon', at: free });
  console.log('spawner', JSON.stringify(r));
  assert.ok(r.ok && r.killed, JSON.stringify(r));
  assert.equal(await count('biter-spawner'), 1);
  assert.equal(await truth("return P.surface.find_entities_filtered{name = 'gun-turret'}[1].health"), 400);
  await wait(300);
  assert.equal((await keys()).shoot, 0);
  assert.equal((await p.view()).zoom, zoom, 'the zoom is as before');
});

/** How far a drive strays from the straight line y = the start's, once it is on it. */
const strays = async (run: () => Promise<unknown>) => {
  const y: number[] = [];
  let on = true;
  const watch = (async () => { while (on) { const v = await readVehicle(p.bridge, p.name); if (v && v.position.x > -30 && v.position.x < 45) y.push(v.position.y); await wait(50); } })();
  await run(); on = false; await watch;
  return Math.max(...y) - Math.min(...y);
};

test('ten medium biters shot by machine gun while it drives round', async () => {
  await start(0, 27, { tank: FULL });
  await truth("for i = 1, 10 do local a = i * 0.628 P.surface.create_entity{name = 'medium-biter', position = {8 * math.cos(a), 8 * math.sin(a)}, force = 'enemy'}.commandable.set_command{type = defines.command.attack, target = P.vehicle} end return true");
  const t0 = Date.now(), dead: number[] = [];
  let on = true;
  const watch = (async () => { while (on) { while (dead.length < 10 - await count('medium-biter')) dead.push(Date.now() - t0); await wait(100); } })();
  let r = await circle(p, { x: 0, y: 0 }, { shoot: {}, maxMs: 60_000, log: (l) => console.log('new start:', l) });
  console.log('first turn', JSON.stringify(r));
  if (r.ok && await count('medium-biter')) r = await circle(p, { x: 0, y: 0 }, { shoot: {}, maxMs: 60_000 });
  on = false; await watch;
  console.log('biters', JSON.stringify(r), 'dead after ms', dead.join(' '));
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await count('medium-biter'), 0);
  assert.equal(r.rounds.cannon, 0);
});

test('the steering is no worse while it shoots', async () => {
  const run = async (shoot: boolean) => {
    await start(-80, 0, { tank: FULL });
    // Spawners on both sides in reach: it shoots all the way and nothing pushes the tank.
    if (shoot) for (let x = -60; x <= 60; x += 15) await put('biter-spawner', x, x % 2 ? 14 : -14, "'enemy'", 'e.disabled_by_script = true');
    await wait(400);
    let r: Awaited<ReturnType<typeof shuttle>> | undefined;
    const off = await strays(async () => { r = await shuttle(p, { x: 70, y: 0 }, { shoot: shoot ? { gun: 'machine gun' } : false, maxMs: 40_000 }); });
    console.log(shoot ? 'with shooting' : 'without', JSON.stringify(r), 'sideways', off.toFixed(2));
    assert.ok(r!.ok && r!.crashes === 0 && r!.from_target < 4, JSON.stringify(r));
    return { off, r: r! };
  };
  const without = await run(false), shot = await run(true);
  assert.ok(shot.r.rounds['machine gun'] > 50, JSON.stringify(shot.r.rounds));
  assert.ok(shot.off < without.off + 1 && shot.r.seconds < without.r.seconds + 3, JSON.stringify([without, shot]));
});

test('a full circle at 27 tiles round a spawner, 12 own turrets in the straight way: none touched', async () => {
  await start(-70, 0, { tank: FULL });
  for (let i = 0; i < 12; i++) await put('gun-turret', -45 + 3 * (i % 2), -9 + 3 * Math.floor(i / 2), 'P.force');
  const nest = await put('biter-spawner', 0, 0, "'enemy'", 'e.disabled_by_script = true');
  await wait(500);
  const track: number[] = [];
  let on = true;
  const watch = (async () => { while (on) { const v = await readVehicle(p.bridge, p.name); if (v) track.push(Math.hypot(v.position.x - nest.x, v.position.y - nest.y)); await wait(100); } })();
  const r = await circle(p, nest, { shoot: { gun: 'machine gun' }, maxMs: 60_000, log: (l) => console.log('new start:', l) });
  on = false; await watch;
  const first = track.findIndex((d) => d < 28.5), ring = track.slice(first);
  console.log('circle', 'way', ring.length, JSON.stringify(r), 'nearest', Math.min(...ring).toFixed(1), 'farthest', Math.max(...ring).toFixed(1));
  assert.ok(r.ok && r.crashes === 0, JSON.stringify(r));
  assert.ok(r.turned > 2 * Math.PI - 0.4, String(r.turned));
  assert.ok(Math.min(...ring) > 24 && Math.max(...ring) < 32);
  const own = await truth("local n, h = 0, 0 for _, e in ipairs(P.surface.find_entities_filtered{name = 'gun-turret'}) do n = n + 1 h = h + e.health end return {n = n, h = h}");
  assert.deepEqual(own, { n: 12, h: 4800 });
});

test('a spawner shot by cannon on the circle, under way', async () => {
  await start(-40, 0, { tank: FULL });
  const nest = await put('biter-spawner', 0, 0, "'enemy'", 'e.disabled_by_script = true');
  await wait(500);
  const r = await circle(p, nest, { shoot: { at: nest }, sweep: Math.PI, maxMs: 40_000 });
  console.log('cannon on the circle', JSON.stringify(r), 'spawners left', await count('biter-spawner'));
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await count('biter-spawner'), 0);
});

test('repair: not with an enemy near; else out, whole again, and back in', async () => {
  await start(0, 0, { bag: "P.insert{name = 'repair-pack', count = 20}", tank: FULL + ' t.health = 1400' });
  await put('small-worm-turret', 24, 0);
  await wait(400);
  const no = await repairTank(p);
  assert.ok(!no.ok && no.seated && /within 25 tiles/.test(no.reason!), JSON.stringify(no));
  await truth("for _, e in ipairs(P.surface.find_entities_filtered{name = 'small-worm-turret'}) do e.destroy() end return true");
  await wait(400);
  const r = await repairTank(p);
  console.log('repair', JSON.stringify(r));
  assert.ok(r.ok && r.seated && r.health === r.maxHealth, JSON.stringify(r));
  assert.equal(await truth('return P.vehicle.health'), 2000);
});

test('stopped while it shoots and drives: every key is up', async () => {
  await start(-40, 0, { tank: FULL });
  const nest = await put('biter-spawner', 0, 0, "'enemy'", 'e.disabled_by_script = true e.destructible = false');
  await wait(500);
  const s = await stoppable(() => circle(p, nest, { shoot: { at: nest } }), { limitMs: 60_000, hands: p, signals: [AbortSignal.timeout(6000)] });
  await wait(700);
  const k = await keys(), a = (await readTank(p.bridge, p.name))!, b = (await wait(1500), (await readTank(p.bridge, p.name))!);
  console.log('stopped', JSON.stringify([s.value, k]));
  assert.deepEqual([k.shoot, k.gas], [0, 0]);
  assert.equal(a.guns[0]!.count, b.guns[0]!.count, 'it still fires');
  console.log('rolls on with', a.speed.toFixed(1), 'tiles/s');
  assert.ok(Math.abs(b.speed) < Math.abs(a.speed) + 0.1 && Math.abs(a.speed) < 6, 'it was not braked');
  assert.ok((await readSight(p.bridge, p.name))!.foes.length > 0);
});