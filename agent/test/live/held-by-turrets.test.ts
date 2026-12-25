// Live: 16 laser turrets with power. The screen and the map show them as working, and as not working once the power is gone; reading
// that never changes the client's game (full checksum). The fight tool, through the real player, does not walk to a place they hold, and
// where nobody says so it stands behind them, out of reach of a worm only the team knows; without armour it walks to a place with no turret
// near. Lasers that are gone with no alert are found by the map look. RCON is for the fixture and the truth.
// Needs a server and a client of its own (rig/test/live/fixture.ts).
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, env } from '../../../rig/test/live/fixture.ts';
import { lookAtAttack } from '../../../rig/src/attack-look.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Board } from '../../src/board.ts';
import { attackWatch, fightTool, noteTurrets, standingOf } from '../../src/fight-tool.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { TeamNests, useNests } from '../../src/losses-nests.ts';
import { turretsShown } from '../../src/walk-nests.ts';

const CRC_MS = 20_000, PLACE = { x: 15, y: 6 }, START = { x: 15, y: -8 };
const LASERS = Array.from({ length: 16 }, (_, i) => ({ x: 4 + 3 * (i % 8), y: i < 8 ? -2 : -5 }));
const { p, rcon, truth } = await connect();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const logs = [path.join(path.dirname(env.sock), 'factorio-current.log'), env.serverLog];
const from = logs.map((f) => fs.statSync(f).size);
const desyncLines = () => logs.flatMap((f, i) => fs.readFileSync(f).subarray(from[i]).toString('utf8').split('\n').filter((l) => /desync/i.test(l)));
async function noDesync(what: string): Promise<void> {
  await truth('game.force_crc() return true');
  for (const end = Date.now() + CRC_MS; Date.now() < end; await sleep(500)) assert.deepEqual(desyncLines().slice(0, 3), [], `the client desynced after ${what}`);
  await p.self(); // still in the game
}
const name = `lasers-${Date.now() % 1e6}`, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'held-live-'));
const home = await truth('return {surface = P.surface.name, x = P.position.x, y = P.position.y}');
after(async () => {
  await p.releaseAll().catch(() => {});
  await truth(`P.teleport({${home.x}, ${home.y}}, '${home.surface}') if game.surfaces['${name}'] then game.delete_surface('${name}') end return true`).catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true });
  p.close(); rcon.close();
});
await truth(`P.opened = nil
  local s = game.create_surface('${name}', {seed = 1, peaceful_mode = true}) s.always_day = true
  s.request_to_generate_chunks({0, 0}, 3) s.force_generate_chunk_requests()
  local box = {{-40, -40}, {50, 50}}
  for _, e in ipairs(s.find_entities_filtered{area = box}) do e.destroy() end
  local t = {} for x = -40, 49 do for y = -40, 49 do t[#t + 1] = {name = 'landfill', position = {x, y}} end end s.set_tiles(t)
  local f = P.force
  P.teleport({${START.x}, ${START.y}}, s) f.chart(s, box)
  s.create_entity{name = 'electric-energy-interface', position = {15, -20}, force = f}
  for _, x in ipairs{10, 22} do for _, y in ipairs{-9, -18} do s.create_entity{name = 'substation', position = {x, y}, force = f} end end
  s.create_entity{name = 'radar', position = {15, -26}, force = f}
  for _, q in ipairs({${LASERS.map((l) => `{${l.x}, ${l.y}}`).join(', ')}}) do assert(s.create_entity{name = 'laser-turret', position = q, force = f}) end
  local c = P.character
  P.get_inventory(defines.inventory.character_guns).clear() P.get_inventory(defines.inventory.character_ammo).clear() P.get_inventory(defines.inventory.character_armor).clear()
  P.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'submachine-gun', count = 1}
  P.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = 'firearm-magazine', count = 10}
  P.insert{name = 'firearm-magazine', count = 50} c.health = c.max_health return true`);
await p.until(() => p.self(), (s) => s.surface === name, 10_000);
await sleep(4000); // the client has it, the lasers are charged

const looks = new Looks(p), hands = noBoardHands(Object.assign(p, { looks }) as any), memory = looks.memory;
const run = (at: { x: number; y: number }) => fightTool().run(hands as never, { ...at, max_seconds: 20 }, { signal: AbortSignal.timeout(60_000) } as never) as unknown as Promise<{ ok: boolean; reason: string; advice?: string }>;
const where = () => truth('return {x = P.position.x, y = P.position.y}') as Promise<{ x: number; y: number }>;

test('the screen shows the lasers as working; that read never changes the game', { timeout: 60_000 }, async () => {
  const c = await looks.combat();
  console.log('on the screen', c.turrets.length, 'half', JSON.stringify(c.half));
  assert.ok(c.turrets.length >= 8 && c.turrets.every((t) => t.laser && t.loaded && t.empty === undefined), JSON.stringify(c.turrets));
  await noDesync('the read of laser turrets');
});

test('no armour, a place with no turret near: the fight tool walks there', { timeout: 90_000 }, async () => {
  const far = { x: 46, y: 40 }; // 46 tiles from the nearest laser, under 60 from the start: beyond that the map is looked at first, and shows no enemy
  const board = new Board(path.join(dir, 'far'));
  useNests(memory, board, p.name);
  noteTurrets(memory, await looks.combat());
  assert.equal((await looks.combat()).armour, null);
  const r = await run(far), at = await where();
  console.log('walked to', JSON.stringify(at), JSON.stringify(r));
  await truth(`P.teleport({${START.x}, ${START.y}}) return true`);
  await p.until(() => p.self(), (s) => Math.hypot(s.position.x - START.x, s.position.y - START.y) < 1, 10_000);
  assert.ok(Math.hypot(at.x - far.x, at.y - far.y) <= 15, JSON.stringify(at));
});

test('lasers gone with no alert: the map shows which still stand, the board drops the others and one is called', { timeout: 120_000 }, async () => {
  const board = new Board(path.join(dir, 'gone'));
  board.surface = name;
  const hit = async () => (await board.attackLook(p.name, [{ type: 'entity_under_attack', name: 'laser-turret', ...PLACE, tick: (await p.self()).tick }], standingOf(await looks.combat()))).verdicts[0]!;
  await board.laserLooks(p.name, (await lookAtAttack(p as never, PLACE))!.lasers!.map((l) => ({ ...l, tick: 1 })));
  assert.equal((await hit()).nobody, 'held');
  await truth(`local n = 0 for _, e in ipairs(P.surface.find_entities_filtered{name = 'laser-turret'}) do if n < 13 then e.destroy() n = n + 1 end end return n`);
  await sleep(1000);
  const seen = (await lookAtAttack(p as never, PLACE))!;
  console.log('map look', JSON.stringify({ listed: seen.listed!.length, full: seen.full, sight: seen.sight, tick: seen.tick }));
  assert.deepEqual([seen.listed!.length, seen.full, seen.sight], [3, false, true]);
  await board.placeSeen(p.name, PLACE, seen);
  const v = await hit();
  await truth(`local s = P.surface for _, q in ipairs({${LASERS.map((l) => `{${l.x}, ${l.y}}`).join(', ')}}) do if s.count_entities_filtered{name = 'laser-turret', position = q, radius = 0.5} == 0 then assert(s.create_entity{name = 'laser-turret', position = q, force = P.force}) end end return true`);
  await sleep(4000);
  assert.equal(v.call, true, JSON.stringify(v));
});

test('nobody says that the place is held: it stands behind the lasers, out of reach of the worm the team knows', { timeout: 90_000 }, async () => {
  useNests(memory, new Board(path.join(dir, 'plain')), p.name);
  fs.mkdirSync(path.join(dir, 'plain'), { recursive: true });
  new TeamNests(path.join(dir, 'plain')).saw([{ x: 15, y: 43, worm: true, name: 'big-worm-turret' }], 1);
  noteTurrets(memory, await looks.combat());
  const r = await run(PLACE), at = await where();
  console.log('stood at', JSON.stringify(at), JSON.stringify(r));
  assert.ok(at.y < -2, JSON.stringify(at));
  assert.ok(r.ok, r.reason);
});

test('held: no walk; then the power goes, the map shows it, and one is called', { timeout: 120_000 }, async () => {
  const board = new Board(path.join(dir, 'team'));
  board.surface = name;
  useNests(memory, board, p.name);
  attackWatch(() => looks.combat(), memory, Date.now, { board, agent: p.name });
  const hit = async () => (await board.attackLook(p.name, [{ type: 'entity_under_attack', name: 'laser-turret', ...PLACE, tick: (await p.self()).tick }], standingOf(await looks.combat()))).verdicts[0]!;
  await turretsShown(memory, await looks.combat());
  const v = await hit(), before = await where(), r = await run(PLACE), at = await where();
  console.log('held', JSON.stringify(v), JSON.stringify(r));
  assert.deepEqual([v.call, v.nobody], [false, 'held']);
  assert.ok(r.ok && /^held by \d+ turrets/.test(r.reason), r.reason);
  assert.ok(Math.hypot(at.x - before.x, at.y - before.y) < 0.5);

  const lit = await lookAtAttack(p as never, PLACE);
  console.log('map with power', lit?.loaded.length, lit?.lasers?.filter((l) => l.power).length);
  assert.equal(lit?.lasers?.filter((l) => l.power).length, 16);
  await truth("for _, e in ipairs(P.surface.find_entities_filtered{name = {'electric-energy-interface', 'substation'}}) do e.destroy() end return true");
  await sleep(2000);
  // no radar without power: the map shows the place only as far as somebody sees it
  const c = await looks.combat();
  assert.ok(c.turrets.length >= 8 && c.turrets.every((t) => t.laser && !t.loaded && t.empty === undefined), JSON.stringify(c.turrets));
  await board.laserLooks(p.name, c.turrets.map((t) => ({ x: t.x, y: t.y, tick: c.tick, power: !!t.loaded })));
  const dark = await hit();
  console.log('dark', JSON.stringify(dark));
  assert.equal(dark.call, true);
  await noDesync('the reads of laser turrets without power, and the map look');
});
