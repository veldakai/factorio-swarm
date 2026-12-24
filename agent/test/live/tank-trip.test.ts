// Live: the trip of an agent with a tank: 1000 tiles to a coal field past two nests nobody has seen, 300 coal by hand into the trunk while 15 medium biters
// come, and home on the coal just loaded. Then idle in the tank with 15 biters coming. Real tools and self-defence, no model. Prints health, fuel and seconds of every leg.
// Hand mining is sped up eight times by the fixture, and the biters are taken away once the body is off and safe. FIRST, TRIPS: the first and the last trip (1, 2).
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { connect, arena, env } from '../../../rig/test/live/fixture.ts';
import { readCombat } from '../../../rig/src/combat.ts';
import { readVehicle } from '../../../rig/src/drive.ts';
import { planDrive, readGround, TANK, type Drive } from '../../../rig/src/drive-path.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { fight, type FightHands } from '../../../rig/src/routines/fight.ts';
import type { Pos } from '../../../rig/src/senses.ts';
import { enemiesInSight, forgetNests, useKnown } from '../../../rig/src/threats.ts';
import { driveOff, ownCarBeside } from '../../src/drive-tool.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { flightStep, LEASH_TILES, selfDefence } from '../../src/self-defence.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, truth, rcon } = await connect();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FAR = 1000, BOX = { x0: -190, y0: -440, x1: 1330, y1: 440 }, WANT = 300;
const clean = () => truth(`if P.driving then P.driving = false end
  for _, e in ipairs(P.surface.find_entities_filtered{type = {'car', 'ammo-turret'}}) do e.destroy() end
  for _, e in ipairs(P.surface.find_entities_filtered{force = 'enemy'}) do e.destroy() end P.force.manual_mining_speed_modifier = 0 return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });
await clean();
await truth('game.map_settings.enemy_expansion.enabled = false game.map_settings.enemy_evolution.enabled = false game.forces.enemy.set_evolution_factor(0.4, P.surface) return true');
for (let x = Math.floor(BOX.x0 / 32); x <= BOX.x1 / 32; x += 4) await truth(`local s = P.surface for x = ${x}, ${x + 3} do for y = ${Math.floor(BOX.y0 / 32)}, ${Math.floor(BOX.y1 / 32)} do s.request_to_generate_chunks({x * 32 + 16, y * 32 + 16}, 0) end end s.force_generate_chunk_requests() return true`);
await clean();

// What the reads cost while it drives: the look at the map for enemies, and the one for the way.
const cost: Record<string, number[]> = { sight: [], threats: [], vehicle: [] }, raw = p.bridge.raw.bind(p.bridge);
(p.bridge as { raw: unknown }).raw = async (r: { code?: string }, ms?: number) => {
  const kind = r.code?.includes('units = units') ? 'sight' : r.code?.includes('polluted = polluted') ? 'threats' : r.code?.includes('riding_state') ? 'vehicle' : undefined, t = performance.now();
  try { return await raw(r as never, ms); } finally { if (kind) cost[kind]!.push(performance.now() - t); }
};
const spent = () => Object.fromEntries(Object.entries(cost).map(([k, v]) => { const s = v.splice(0).sort((a, b) => a - b); return [k, s.length ? `${s.length} looks, median ${s[s.length >> 1]!.toFixed(1)} ms, 95 % ${s[Math.floor(s.length * 0.95)]!.toFixed(1)} ms, most ${s.at(-1)!.toFixed(0)} ms` : 'none']; }));

const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as never), tools = defaultTools();
const fights: string[] = [];
const defence = selfDefence({
  read: () => readCombat(p.bridge, p.name), hands: p, seated: async () => await readVehicle(p.bridge, p.name) ?? false,
  fight: async (target, maxSeconds, signal) => { const r = await fight(p as unknown as FightHands, { target, maxSeconds, signal, leash: LEASH_TILES }); fights.push(r.reason); return r; },
  stepAway: (to) => flightStep(p)(to), driveAway: () => driveOff(hands), carBeside: () => ownCarBeside(hands), sight: () => enemiesInSight(p.bridge, p.name), turrets: async () => [],
  onFight: (a) => console.log('  self-defence', JSON.stringify(a)),
});
type Truth = { tank: number; body: number; x: number; y: number; near: number; fuel: number; trunk: number; seated: boolean };
const state = (): Promise<Truth> => truth(`local v = P.vehicle or P.surface.find_entities_filtered{name = 'tank'}[1] local c, o, n = P.character, P.position, 9999
  for _, e in ipairs(P.surface.find_entities_filtered{type = 'unit', force = 'enemy', position = o, radius = 150}) do n = math.min(n, math.sqrt((e.position.x - o.x) ^ 2 + (e.position.y - o.y) ^ 2)) end
  return {tank = v and v.health or 0, body = c and c.health or 0, x = o.x, y = o.y, near = n, seated = P.vehicle ~= nil, fuel = v and v.get_fuel_inventory().get_item_count() or 0, trunk = v and v.get_inventory(defines.inventory.car_trunk).get_item_count('coal') or 0}`);
let lowTank = Infinity, lowBody = Infinity, watching = true;
const watcher = (async () => { while (watching) { try { const s = await state(); lowTank = Math.min(lowTank, s.tank); lowBody = Math.min(lowBody, s.body); } catch { /* the connection ends with the test */ } await wait(200); } })();
after(async () => { watching = false; await watcher; });
/** One leg or piece of work, with what the server says before and after. */
async function leg(what: string, run: () => Promise<any>): Promise<any> {
  const a = await state(), t = Date.now();
  lowTank = a.tank; lowBody = a.body; spent();
  const r = await run(), b = await state();
  console.log(`${what}: ${((Date.now() - t) / 1000).toFixed(0)} s, ${Math.round(a.x)},${Math.round(a.y)} to ${Math.round(b.x)},${Math.round(b.y)}; tank ${Math.round(a.tank)} to ${Math.round(b.tank)} (least ${Math.round(lowTank)}), body least ${Math.round(lowBody)}; fuel ${a.fuel} to ${b.fuel}, trunk ${a.trunk} to ${b.trunk}; seated ${b.seated}\n  ${JSON.stringify(r).slice(0, 900)}\n  ${JSON.stringify(spent())}`);
  return r;
}
const use = async (name: string, input: Record<string, unknown>, limitMs = 400_000) => { const c = await callTool(tools.get(name)!, hands, input, { limitMs, defence }); if (c.why === 'alarm') { console.log(`  ${name} was cut by the alarm`); await defence.defend(); } return { ...c.result, ...(c.why ? { why: c.why } : {}) } as any; };
/** drive_to until it is there: a call that ended early goes on, as the model would do it. */
async function drive(what: string, to: Pos) {
  let r: any;
  for (let i = 0; i < 6; i++) { r = await leg(`${what}${i ? ` (call ${i + 1})` : ''}`, () => use('drive_to', { x: to.x, y: to.y, dry_run: false })); if (r.ok || !r.ended) break; }
  return r;
}
const biters = (n: number, at: Pos): Promise<number> => truth(`local n = 0 for i = 1, ${n} do local q = P.surface.find_non_colliding_position('medium-biter', {${at.x} + i % 5 * 2, ${at.y} + math.floor(i / 5) * 2}, 30, 0.5)
  local e = q and P.surface.create_entity{name = 'medium-biter', position = q, force = 'enemy'}
  if e then n = n + 1 e.commandable.set_command{type = defines.command.attack, target = P.vehicle or P.character, distraction = defines.distraction.by_enemy} end end return n`);
async function start(): Promise<Pos> {
  for (let i = 0; i < 80 && !(await truth('return P.character ~= nil')); i++) await wait(500);
  await clean();
  forgetNests(p.bridge, () => true);
  const home = await arena(truth);
  await truth(`P.force.chart(P.surface, {{${BOX.x0}, ${BOX.y0}}, {${BOX.x1}, ${BOX.y1}}})
    for i = 0, 3 do local q = P.surface.find_non_colliding_position('gun-turret', {${home.x} + i * 3 - 4, ${home.y} - 8}, 20, 1) local t = P.surface.create_entity{name = 'gun-turret', position = q, force = P.force} t.insert{name = 'firearm-magazine', count = 50} end
    local t = P.surface.create_entity{name = 'tank', position = P.surface.find_non_colliding_position('tank', {${home.x} + 4, ${home.y} + 3}, 20, 1), force = P.force} t.last_user = P t.get_fuel_inventory().insert{name = 'coal', count = 3}
    local g, m, a = P.get_inventory(defines.inventory.character_guns), P.get_inventory(defines.inventory.character_ammo), P.get_inventory(defines.inventory.character_armor)
    g.clear() m.clear() a.clear() g.insert('submachine-gun') m.insert{name = 'piercing-rounds-magazine', count = 20} a.insert('heavy-armor') P.insert{name = 'piercing-rounds-magazine', count = 100} P.insert{name = 'coal', count = 50}
    P.character.health = P.character.max_health P.force.manual_mining_speed_modifier = 7 return true`);
  useKnown(p.bridge, { dangers: async () => [], turrets: async () => [{ x: home.x, y: home.y - 8 }], allows: async () => undefined, noClearing: async () => false });
  await wait(6000); // a chart shows its land for some seconds
  return home;
}

/** Dry ground with a coal patch 8 to 16 tiles south of the place. */
async function field(to: Pos): Promise<void> {
  await truth(`local s = P.surface for _, e in ipairs(s.find_entities_filtered{position = {${to.x}, ${to.y}}, radius = 30, type = {'tree', 'simple-entity', 'cliff'}}) do e.destroy() end
    local g = {} for x = -20, 20 do for y = 5, 24 do g[#g + 1] = {name = 'grass-1', position = {math.floor(${to.x}) + x, math.floor(${to.y}) + y}} end end s.set_tiles(g)
    for x = -5, 5 do for y = 8, 16 do local q = {math.floor(${to.x}) + x + 0.5, math.floor(${to.y}) + y + 0.5} if s.can_place_entity{name = 'coal', position = q, amount = 200} then s.create_entity{name = 'coal', position = q, amount = 200} end end end return true`);
}

for (let trip = Number(process.env.FIRST ?? 1); trip <= Number(process.env.TRIPS ?? 2); trip++) test(`trip ${trip}: 1000 tiles out past two nests, 300 coal by hand, 15 biters, and home`, { timeout: 1_500_000 }, async () => {
  const home = await start();
  let to: Pos | undefined, d: Drive | undefined;
  for (const deg of trip % 2 ? [6, 0, 12, -6, 18, -12] : [-8, -14, -2, -20, 4, 10]) { // land where a tank can get to, about that way
    const rad = (deg * Math.PI) / 180, at = await truth(`local a = P.surface.find_non_colliding_position('tank', {${home.x + FAR * Math.cos(rad)}, ${home.y + FAR * Math.sin(rad)}}, 60, 2) return a and {x = a.x, y = a.y} or {}`);
    if (at.x === undefined) continue;
    d = await planDrive(readGround(p.bridge, p.name), home, at, TANK);
    if (d.ok) { to = at; break; }
  }
  assert.ok(to && d?.ok, JSON.stringify(d ?? 'no land').slice(0, 200));
  const way = d.way, at = (tiles: number) => way[way.findIndex((q) => Math.hypot(q.x - home.x, q.y - home.y) >= tiles)]!;
  for (const [n, off] of [[330, 0], [650, 35]] as const) { // one on the way, one beside it
    const m = at(n);
    for (let i = 0; i < 120 && await truth(`return P.force.is_chunk_visible(P.surface, {math.floor(${m.x} / 32), math.floor(${m.y + off} / 32)})`); i++) await wait(500); // under fog: nobody sees it come
    await truth(`local s = P.surface local function put(name, r, a) local q = s.find_non_colliding_position(name, {${m.x} + r * math.cos(a), ${m.y + off} + r * math.sin(a)}, 25, 0.5) return q and s.create_entity{name = name, position = q, force = 'enemy'} end
      for i = 1, 3 do put('biter-spawner', 8, i * 2.1) end for i = 1, 2 do put('medium-worm-turret', 14, i * 3) end for i = 1, 10 do put('medium-biter', 18, i * 0.63) end return true`);
  }
  await field(to);
  await wait(500);
  console.log(`trip ${trip}: from ${home.x},${home.y} to ${Math.round(to.x)},${Math.round(to.y)}, ${Math.round(d.tiles)} tiles planned`);
  const out = await drive('out', to);
  assert.ok(out.ok, JSON.stringify(out));
  // From here on only what it digs itself.
  await truth("P.get_main_inventory().remove{name = 'coal', count = 1000} local f = P.surface.find_entities_filtered{name = 'tank'}[1].get_fuel_inventory() f.clear() f.insert{name = 'coal', count = 1} return true");
  await wait(500);
  let loaded = 0, sent = false, fled = false;
  const began = Date.now(), before = await state();
  lowTank = before.tank; lowBody = before.body;
  for (let i = 0; i < 25 && loaded < WANT; i++) {
    if ((await state()).seated) { const b = await use('drive_to', { x: to.x, y: to.y, dry_run: false }); console.log('  back to the field', JSON.stringify(b).slice(0, 400)); if (!b.ok) { await wait(2000); continue; } }
    let pack: Promise<void> | undefined;
    if (!sent && loaded >= 90) { sent = true; pack = wait(8000).then(async () => { console.log(`  ${await biters(15, { x: to!.x + 62, y: to!.y + 30 })} medium biters come`); }); }
    const g = await use('gather', { resource: 'coal', count: 60, max_seconds: 180 });
    await pack;
    console.log('  gather', JSON.stringify(g).slice(0, 260), JSON.stringify(await state()));
    if ((await state()).seated) {
      fled = true;
      console.log('  told', defence.lines());
      await truth("for _, e in ipairs(P.surface.find_entities_filtered{name = 'medium-biter', position = {" + to.x + ',' + to.y + "}, radius = 330}) do e.destroy() end return true");
      continue;
    }
    const bag = await truth("return P.get_main_inventory().get_item_count('coal')"), tank = await truth("local t = P.surface.find_entities_filtered{name = 'tank'}[1] return {x = t.position.x, y = t.position.y}");
    if (!bag) continue;
    if (!(await use('insert_into', { name: 'tank', x: tank.x, y: tank.y, item: 'coal', count: bag })).ok) { await use('walk_to', { x: tank.x, y: tank.y + 4 }); console.log('  insert', JSON.stringify(await use('insert_into', { name: 'tank', x: tank.x, y: tank.y, item: 'coal', count: bag })).slice(0, 300)); }
    loaded = (await state()).trunk;
  }
  const full = await state();
  console.log(`field: ${((Date.now() - began) / 1000).toFixed(0)} s, ${loaded} coal in the trunk, fuel ${full.fuel}, tank least ${Math.round(lowTank)}, body least ${Math.round(lowBody)}, fled ${fled}, fights ${JSON.stringify(fights)}`);
  assert.ok(loaded >= WANT, String(loaded));
  assert.ok(fled, 'the biters made it leave');
  const back = await drive('home', home), end = await state();
  assert.ok(back.ok, JSON.stringify(back));
  assert.ok(Math.hypot(end.x - home.x, end.y - home.y) < 30);
  assert.ok(end.tank > 1000 && end.body > 150, JSON.stringify(end));
});

test('at work 15 tiles from the tank, 15 medium biters come: it gets in and off, unhurt', { timeout: 180_000 }, async () => {
  const home = await start(), at = await truth(`local q = P.surface.find_non_colliding_position('tank', {${home.x + 220}, ${home.y}}, 60, 2) return {x = q.x, y = q.y}`) as Pos;
  await field({ x: at.x, y: at.y + 7 }); // the coal begins 15 tiles from the tank
  assert.ok((await use('drive_to', { x: at.x, y: at.y, dry_run: false })).ok);
  await leg('at work', async () => {
    const work = use('gather', { resource: 'coal', count: 80, max_seconds: 180 });
    await wait(9000);
    const s = await truth("local t = P.surface.find_entities_filtered{name = 'tank'}[1] return {off = math.sqrt((t.position.x - P.position.x) ^ 2 + (t.position.y - P.position.y) ^ 2)}");
    const n = await biters(15, { x: at.x + 62, y: at.y + 30 });
    const r = await work;
    return { n, off: s.off, why: r.why, gathered: r.gathered, lines: defence.lines(), end: await state() };
  });
  const end = await state();
  assert.ok(end.seated && end.body > 200 && end.tank > 1000, JSON.stringify(end));
});

for (const [side, dy] of [['the other side', 62], ["the tank's side", -62]] as const) test(`mining within 6 tiles of the tank, 3 medium biters come from ${side}, 5 s later 15 more: it drives off`, { timeout: 180_000 }, async () => {
  const home = await start(), at = await truth(`local q = P.surface.find_non_colliding_position('tank', {${home.x + 220}, ${home.y}}, 60, 2) return {x = q.x, y = q.y}`) as Pos;
  await field({ x: at.x, y: at.y - 3 }); // the coal begins some 5 tiles south of the tank
  assert.ok((await use('drive_to', { x: at.x, y: at.y, dry_run: false })).ok);
  const tank = await truth("local t = P.surface.find_entities_filtered{name = 'tank'}[1] return {x = t.position.x, y = t.position.y}") as Pos;
  let from = Infinity, seated: number | undefined, off: number | undefined, begun = false, over = false, most = 0, bodyThen = 0;
  await leg(`from ${side}`, async () => {
    const work = use('gather', { resource: 'coal', count: 80, max_seconds: 180 });
    await wait(6000);
    const eyes = (async () => { while (!over) {
      const s = await state(), t = Date.now();
      if (!s.seated) most = Math.max(most, Math.hypot(s.x - tank.x, s.y - tank.y));
      if (begun && s.seated) seated ??= t;
      if (begun && s.seated && Math.hypot(s.x - tank.x, s.y - tank.y) > 3) off ??= t;
      await wait(50);
    } })();
    const few = await biters(3, { x: at.x, y: at.y + dy });
    await wait(5000);
    bodyThen = (await state()).body;
    const more = await biters(15, { x: at.x, y: at.y + dy });
    from = Date.now(); begun = true;
    const r = await work;
    over = true; await eyes;
    return { few, more, bodyThen, farthestOnFoot: most, seatedAfter: seated && (seated - from) / 1000, drivesAfter: off && (off - from) / 1000, why: r.why, lines: defence.lines(), end: await state() };
  });
  const end = await state();
  assert.ok(off !== undefined && end.seated && end.body > 100 && end.tank > 1000, JSON.stringify(end));
});

test('idle in the tank with 15 medium biters coming: it stays until it is bitten, then leaves', { timeout: 180_000 }, async () => {
  const home = await start();
  assert.ok((await use('drive_to', { x: home.x + 160, y: home.y, dry_run: false })).ok);
  if (!(await state()).seated) { const t = await truth("local t = P.surface.find_entities_filtered{name = 'tank'}[1] return {x = t.position.x, y = t.position.y}"); await p.walkTo(t, 2.6, 8000); await p.tap('toggle-driving'); await wait(1000); }
  await leg('idle', async () => {
    const calm = defence.whileIdle(), s = await state();
    const n = await biters(15, { x: s.x + 60, y: s.y });
    await wait(35_000);
    await calm();
    return { n, lines: defence.lines(), end: await state() };
  });
  const end = await state();
  assert.ok(end.tank > 1000 && end.body > 200, JSON.stringify(end));
});

test('the client is still in the game', async () => {
  assert.ok((await p.self()).position);
  if (fs.existsSync(env.serverLog)) assert.doesNotMatch(fs.readFileSync(env.serverLog, 'utf8'), /desync/i);
});
