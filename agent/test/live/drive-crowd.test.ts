// Live: a drive with a crowd on its heels to a place 600 tiles off where a nest of 9 spawners and 8 worms lies that nobody has seen: it comes home.
// And a trip of 400 tiles past a few biters that ends with them after it. Each is watched for 40 s after the call. Real tool and self-defence, no model.
// Prints health, followers and seconds of every run. RUNS: a list of vehicle:followers (with :known over land that is on the map, only the nest is not) and trip:vehicle:kind:number at each of three places.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { readCombat } from '../../../rig/src/combat.ts';
import { readVehicle } from '../../../rig/src/drive.ts';
import { CAR, planDrive, readGround, TANK, type Drive } from '../../../rig/src/drive-path.ts';
import { Looks } from '../../../rig/src/looks.ts';
import type { Pos } from '../../../rig/src/senses.ts';
import { enemiesInSight, forgetNests, useKnown } from '../../../rig/src/threats.ts';
import { driveOff, ownCarBeside } from '../../src/drive-tool.ts';
import { driveTo } from '../../../rig/src/routines/drive-to.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { selfDefence } from '../../src/self-defence.ts';

const { p, truth, rcon } = await connect();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BOX = { x0: -256, y0: -352, x1: 928, y1: 352 }, KNOWN = 224, FAR = 600;
const clean = () => truth(`if P.driving then P.driving = false end
  for _, e in ipairs(P.surface.find_entities_filtered{type = {'car', 'ammo-turret'}}) do e.destroy() end
  for _, e in ipairs(P.surface.find_entities_filtered{force = 'enemy'}) do e.destroy() end return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });
await clean();
await truth('game.map_settings.enemy_expansion.enabled = false game.map_settings.enemy_evolution.enabled = false game.forces.enemy.set_evolution_factor(0.6, P.surface) return true');
for (let x = BOX.x0 / 32; x < BOX.x1 / 32; x += 4) await truth(`local s = P.surface for x = ${x}, ${x + 3} do for y = ${BOX.y0 / 32}, ${BOX.y1 / 32 - 1} do s.request_to_generate_chunks({x * 32 + 16, y * 32 + 16}, 0) end end s.force_generate_chunk_requests() return true`);

const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as never);
/** health: of the vehicle, also when nobody sits in it; -1: there is none any more. */
type Truth = { tick: number; seated: boolean; health: number; body: number; x: number; y: number; speed: number; near: number; follow: number };
const state = (): Promise<Truth> => truth(`local v, c, o, n, f = P.vehicle, P.character, P.position, 9999, 0
  for _, e in ipairs(P.surface.find_entities_filtered{type = 'unit', force = 'enemy', position = o, radius = 150}) do local d = math.sqrt((e.position.x - o.x) ^ 2 + (e.position.y - o.y) ^ 2) n = math.min(n, d) if d <= 80 then f = f + 1 end end
  local car = v or P.surface.find_entities_filtered{type = 'car', force = P.force}[1]
  return {tick = game.tick, seated = v ~= nil, health = car and car.health or -1, body = c and c.health or 0, x = o.x, y = o.y, speed = v and v.speed * 60 or 0, near = n, follow = f}`);

async function start(vehicle: string): Promise<Pos> {
  for (let i = 0; i < 80 && !(await truth('return P.character ~= nil')); i++) await wait(500);
  await clean();
  forgetNests(p.bridge, () => true);
  const home = await arena(truth);
  await truth(`local s, f = P.surface, P.force
    for c in s.get_chunks() do if c.x * 32 >= ${KNOWN} or c.x * 32 < -256 then f.unchart_chunk(c, s) end end
    f.chart(s, {{${BOX.x0}, ${BOX.y0}}, {${KNOWN - 1}, ${BOX.y1 - 1}}})
    for i = 0, 7 do local q = s.find_non_colliding_position('gun-turret', {${home.x} + (i % 4) * 4 - 6, ${home.y} - 10 + math.floor(i / 4) * 20}, 20, 1) local t = s.create_entity{name = 'gun-turret', position = q, force = f} t.insert{name = 'piercing-rounds-magazine', count = 100} end
    local t = s.create_entity{name = '${vehicle}', position = s.find_non_colliding_position('tank', {${home.x} + 4, ${home.y} + 3}, 20, 1), force = f} t.last_user = P t.get_fuel_inventory().insert{name = 'solid-fuel', count = 50}
    ${vehicle === 'tank' ? "t.get_inventory(defines.inventory.car_ammo).insert{name = 'piercing-rounds-magazine', count = 100}" : ''}
    P.character.health = P.character.max_health return true`);
  useKnown(p.bridge, { dangers: async () => [], turrets: async () => [{ x: home.x, y: home.y - 10 }, { x: home.x, y: home.y + 10 }], allows: async () => undefined, noClearing: async () => false });
  await wait(4000);
  return home;
}
const chartAll = () => truth(`P.force.chart(P.surface, {{${BOX.x0}, ${BOX.y0}}, {${BOX.x1 - 1}, ${BOX.y1 - 1}}}) return true`);
/** Medium and big biters and spitters, as at evolution 0.6, that go for the player. */
const crowd = (n: number, x: number, y: number): Promise<number> => truth(`local n, kinds = 0, {'medium-biter', 'medium-spitter', 'medium-biter', 'big-biter', 'medium-biter', 'medium-spitter', 'medium-biter', 'big-spitter'}
  for i = 1, ${n} do local k = kinds[i % #kinds + 1] local q = P.surface.find_non_colliding_position(k, {${x} + i % 10 * 2, ${y} + math.floor(i / 10) * 2}, 40, 0.5)
  local e = q and P.surface.create_entity{name = k, position = q, force = 'enemy'}
  if e then n = n + 1 e.commandable.set_command{type = defines.command.attack, target = P.vehicle or P.character, distraction = defines.distraction.none} end end return n`);

const RUNS = (process.env.RUNS ?? 'tank:120,tank:120,tank:100,car:12,trip:car:medium-biter:3').split(',');
/** The call, then 40 s in which the model would think and only self-defence acts; prints it all and asks that the vehicle and the player live. eyes: told of every look. */
async function watched(run: string, home: Pos, to: Pos, eyes: (s: Truth) => Promise<void>): Promise<void> {
  const all: Truth[] = [], logs: string[] = [];
  let over = false, t0 = 0;
  const watch = (async () => { while (!over) { const s = await state(); t0 ||= s.tick; all.push(s); await eyes(s); await wait(150); } })();
  const say = (what: string) => logs.push(`  ${(((all.at(-1)?.tick ?? 0) - t0) / 60).toFixed(1)} s: ${what}`);
  const defence = selfDefence({
    read: () => readCombat(p.bridge, p.name), hands: p, seated: async () => await readVehicle(p.bridge, p.name) ?? false,
    fight: async () => ({ ok: false, reason: 'no fight in this test', enemies_seen: {}, enemies_left: 0, health: 0, max_health: 250, magazines_left: 0, destroyed: [] }),
    stepAway: async () => ({ ok: false }), driveAway: () => { say('self-defence drives off'); return driveOff(hands); }, carBeside: () => ownCarBeside(hands), sight: () => enemiesInSight(p.bridge, p.name), turrets: async () => [{ x: home.x, y: home.y - 10 }],
    onFight: (a) => say(`self-defence ${JSON.stringify(a)}`),
  });
  const r: any = await driveTo(p as never, to, { log: say });
  const end = await state();
  say(`the call ended: ${JSON.stringify(r).slice(0, 1200)}`);
  for (const until = Date.now() + 40_000; Date.now() < until; await wait(300)) await defence.defend(); // while the model thinks
  const last = await state();
  over = true; await watch;
  for (let i = 0, next = 0; i < all.length; i++) if (all[i]!.tick >= next) { const s = all[i]!; next = s.tick + 120; console.log(`${((s.tick - t0) / 60).toFixed(0)} s ${Math.round(s.x)},${Math.round(s.y)} ${s.speed.toFixed(0)} tiles/s, health ${Math.round(s.health)}, body ${Math.round(s.body)}${s.seated ? '' : ' on foot'}, ${s.follow} within 80, nearest ${Math.round(s.near)}`); }
  console.log(logs.join('\n'));
  console.log(`RUN ${run} | seconds ${((last.tick - t0) / 60).toFixed(0)} | nearest to the place ${Math.round(Math.min(...all.map((s) => Math.hypot(s.x - to.x, s.y - to.y))))} | most within 80: ${Math.max(...all.map((s) => s.follow))} | health at the end of the call ${Math.round(end.health)}, 40 s later ${Math.round(last.health)}, body ${Math.round(last.body)}${last.seated ? '' : ' on foot'} | the call ended at ${Math.round(end.x)},${Math.round(end.y)} with ${end.follow} within 80`);
  assert.ok(last.health > 0 && last.body > 0, 'the vehicle and the player live');
  if (!last.seated) assert.ok(Math.hypot(last.x - home.x, last.y - home.y) <= 40, 'on foot only at home');
}

for (const [k, run] of RUNS.entries()) if (!run.startsWith('trip')) test(`${run}: 600 tiles out with followers to a hidden nest, and home`, { timeout: 500_000 }, async () => {
  const [vehicle, n] = [run.split(':')[0]!, Number(run.split(':')[1])], home = await start(vehicle);
  if (run.endsWith(':known')) { await chartAll(); await wait(6000); }
  let to: Pos | undefined, d: Drive | undefined;
  for (const deg of k % 2 ? [8, 0, -8, 14, -14] : [-4, 4, -10, 10, 0]) {
    const rad = (deg * Math.PI) / 180, at = await truth(`local a = P.surface.find_non_colliding_position('tank', {${home.x + FAR * Math.cos(rad)}, ${home.y + FAR * Math.sin(rad)}}, 60, 2) return a and {x = a.x, y = a.y} or {}`);
    if (at.x === undefined) continue;
    d = await planDrive(readGround(p.bridge, p.name), home, at, vehicle === 'tank' ? TANK : CAR);
    if (d.ok) { to = at; break; }
  }
  assert.ok(to && d?.ok, JSON.stringify(d ?? 'no land').slice(0, 200));
  const nests = await truth(`local s, n = P.surface, 0 local function put(name, r, a) local q = s.find_non_colliding_position(name, {${to.x} - 15 + r * math.cos(a), ${to.y} + r * math.sin(a)}, 40, 0.5) if q and s.create_entity{name = name, position = q, force = 'enemy'} then n = n + 1 end end
    for i = 1, 9 do put('biter-spawner', 6 + i, i * 0.7) end for i = 1, 8 do put(i % 2 == 0 and 'medium-worm-turret' or 'big-worm-turret', 18, i * 0.785) end return n`);
  assert.equal(nests, 17);
  let sent = 0;
  await watched(run, home, to, async (s) => { if (!sent && s.x > 330) { sent = 1; sent = await crowd(n, s.x - 25, s.y + 60); console.log(`sent ${sent}`); } });
});

for (const run of RUNS.filter((r) => r.startsWith('trip'))) test(`${run}: 400 tiles over known land past a few biters`, { timeout: 500_000 }, async () => {
  const [, vehicle, kind, per] = run.split(':') as [string, string, string, string], home = await start(vehicle);
  await chartAll();
  await wait(6000);
  let to: Pos | undefined, d: Drive | undefined;
  for (const deg of [0, 6, -6, 12, -12]) {
    const rad = (deg * Math.PI) / 180, at = await truth(`local a = P.surface.find_non_colliding_position('tank', {${home.x + 400 * Math.cos(rad)}, ${home.y + 400 * Math.sin(rad)}}, 60, 2) return a and {x = a.x, y = a.y} or {}`);
    if (at.x === undefined) continue;
    d = await planDrive(readGround(p.bridge, p.name), home, at, vehicle === 'tank' ? TANK : CAR);
    if (d.ok) { to = at; break; }
  }
  assert.ok(to && d?.ok, JSON.stringify(d ?? 'no land').slice(0, 200));
  const way = d.way;
  let sent = 0;
  for (const q of [0.35, 0.6, 0.9].map((f) => way[Math.floor(way.length * f)]!)) sent += await truth(`local n = 0 for i = 1, ${per} do local q = P.surface.find_non_colliding_position('${kind}', {${q.x} + i, ${q.y} + (i % 2 == 1 and 22 or -22)}, 40, 0.5) if q and P.surface.create_entity{name = '${kind}', position = q, force = 'enemy'} then n = n + 1 end end return n`);
  console.log(`sent ${sent}`);
  await watched(run, home, to, async () => {});
});
