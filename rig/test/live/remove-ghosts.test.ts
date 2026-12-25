// Live: remove_ghosts on a surface of its own, as at the owner's southern wall: ten ghosts among standing walls, turrets, poles, trees, rocks, an item
// on the ground and a floor, inside the square of a roboport with robots and in reach of a big worm, seen from 80 tiles away. All ghosts go,
// nothing real is marked or lost, the player does not move, and the robots build nothing there any more. RCON is for the fixture and the truth.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connect, env } from './fixture.ts';
import { strikeGround } from './strike-fixture.ts';
import { Looks } from '../../src/looks.ts';
import { readGhostsIn, removeGhosts, type RemoveOptions } from '../../src/routines/remove-ghosts.ts';
import { smoke } from '../../src/sense-smoke.ts';

const { p, rcon, truth } = await connect();
const hands = Object.assign(p, { looks: new Looks(p) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const name = `ghosts-${Date.now() % 1e6}`, AREA = { x1: -40, y1: -14, x2: -10, y2: 14 };
const logs = [path.join(path.dirname(env.sock), 'factorio-current.log'), env.serverLog], from = logs.map((f) => fs.statSync(f).size);
const home = await truth('return {surface = P.surface.name, x = P.position.x, y = P.position.y}');
after(async () => {
  await truth(`P.teleport({${home.x}, ${home.y}}, '${home.surface}') if game.surfaces['${name}'] then game.delete_surface('${name}') end return true`).catch(() => {});
  p.close(); rcon.close();
});
/** The ten ghosts of the owner's place: turrets among what stands, poles, two in the open. */
const GHOSTS = [['laser-turret', -30, -8], ['laser-turret', -27, -8], ['laser-turret', -24, -8], ['laser-turret', -30, 0], ['gun-turret', -20, 0], ['laser-turret', -20, 6], ['medium-electric-pole', -28.5, 2.5], ['medium-electric-pole', -22.5, 3.5], ['gun-turret', -14, -8], ['laser-turret', -14, 8]] as const;
const place = () => truth(`local s, f = P.surface, P.force
  local function put(n, x, y, force) return assert(s.create_entity{name = n, position = {x, y}, force = force or f}, n) end
  local floor = {} for x = -32, -26 do for y = -4, 3 do floor[#floor + 1] = {name = 'concrete', position = {x, y}} end end s.set_tiles(floor)
  for y = -11, 11 do put('stone-wall', -10.5, y + 0.5) end
  put('gun-turret', -30, 3) put('laser-turret', -17, 0) put('gun-turret', -20, 3) put('medium-electric-pole', -25.5, 2.5)
  for i = 0, 3 do put('stone-wall', -22.5 + i, 8.5) end
  put('tree-01', -31.5, 1.4, 'neutral') put('tree-01', -18.4, 6.2, 'neutral') put('tree-01', -14, -5.8, 'neutral') put('tree-02', -22.5, 5, 'neutral') put('big-rock', -17, 9, 'neutral')
  s.create_entity{name = 'item-on-ground', position = {-24, 2}, stack = {name = 'iron-plate', count = 1}}
  for _, g in ipairs{${GHOSTS.map(([n, x, y]) => `{'${n}', ${x}, ${y}}`).join(', ')}} do s.create_entity{name = 'entity-ghost', inner_name = g[1], position = {g[2], g[3]}, force = f} end
  return true`);
/** What stands in the area (name, place) and how many of it are marked, floor included. */
const standing = () => truth(`local box, o = {{-44, -18}, {-6, 18}}, {ghosts = 0, marked = 0, list = {}}
  for _, e in ipairs(P.surface.find_entities_filtered{area = box}) do
    if e.type == 'entity-ghost' then o.ghosts = o.ghosts + 1
    elseif e.type == 'deconstructible-tile-proxy' then o.marked = o.marked + 1
    elseif e.force == P.force or e.force.name == 'neutral' then
      if e.type ~= 'construction-robot' and e.type ~= 'corpse' then o.list[#o.list + 1] = e.name .. '@' .. e.position.x .. ',' .. e.position.y end
      if e.to_be_deconstructed() then o.marked = o.marked + 1 end
    end
  end
  table.sort(o.list) return o`) as Promise<{ ghosts: number; marked: number; list: string[] }>;
const call = async (o: Partial<RemoveOptions> = {}) => {
  const r = await removeGhosts(hands, { ...AREA, ...o });
  console.log(JSON.stringify({ ...r, gone: undefined }));
  assert.equal((await p.view()).render_mode, 'game', 'the map stayed open');
  assert.equal(await truth('return P.cursor_ghost == nil and not P.cursor_stack.valid_for_read'), true, 'something is left in the hand');
  return r;
};

test('ten ghosts among standing things, in reach of a worm, from 80 tiles away: they go, nothing real is marked, nobody moves', async () => {
  // lasers and poles are not in the chest: the robots have no part to bring until the ghosts are gone; the worm is a big one
  await strikeGround(truth, name, { spawners: 0, worms: { 'big-worm-turret': 1 } }, { lasers: 0, poles: 0, packs: 0 });
  await truth('P.teleport({-105, 0}, P.surface) return true');
  await p.until(() => p.self(), (s) => s.surface === name && Math.abs(s.position.x + 105) < 1, 10_000);
  await place();
  await p.until(() => readGhostsIn(p, { left_top: { x: -44, y: -18 }, right_bottom: { x: -6, y: 18 } }), (g) => g.ghosts.length === 10, 5000);
  const before = await standing(), at = (await p.self()).position;
  assert.deepEqual([before.ghosts, before.marked], [10, 0]);

  const dry = await call({ dryRun: true });
  assert.deepEqual([dry.ok, dry.would_remove], [true, { 'laser-turret': 6, 'gun-turret': 2, 'medium-electric-pole': 2 }], JSON.stringify(dry));
  assert.equal((await standing()).ghosts, 10);

  const poles = await call({ names: ['medium-electric-pole'] });
  assert.deepEqual([poles.ok, poles.removed], [true, { 'medium-electric-pole': 2 }], JSON.stringify(poles));

  const r = await call();
  assert.deepEqual([r.ok, r.removed], [true, { 'laser-turret': 6, 'gun-turret': 2 }], JSON.stringify(r));
  assert.match(r.check!, /^looked again: none of the \d+ other things there has a new cross$/);
  await sleep(700);
  const now = await standing();
  assert.deepEqual([now.ghosts, now.marked], [0, 0]);
  assert.deepEqual(now.list, before.list, 'everything that stood stands');
  assert.deepEqual((await p.self()).position, at, 'the player did not move');

  // with the parts in the chest the robots have nothing to do there
  await truth("local c = P.surface.find_entities_filtered{name = 'passive-provider-chest'}[1] c.insert{name = 'laser-turret', count = 20} c.insert{name = 'medium-electric-pole', count = 20} return true");
  await sleep(8000);
  assert.deepEqual((await standing()).list, before.list, 'nothing is built there any more');
  assert.match((await call()).reason!, /^no ghosts in that area/);
});

test('ghosts in the open go with the planner in one drag, also over a floor, which keeps its tiles', async () => {
  await truth(`local s = P.surface s.set_tiles((function() local t = {} for x = -40, -20 do for y = 30, 40 do t[#t + 1] = {name = 'concrete', position = {x, y}} end end return t end)())
    local c = s.find_entities_filtered{name = 'passive-provider-chest'}[1] c.remove_item{name = 'laser-turret', count = 100}
    for i = 0, 4 do for j = 0, 2 do s.create_entity{name = 'entity-ghost', inner_name = 'laser-turret', position = {-38 + 3 * i, 32 + 3 * j}, force = P.force} end end return true`);
  const box = { left_top: { x: -42, y: 28 }, right_bottom: { x: -18, y: 42 } };
  await p.until(() => readGhostsIn(p, box), (g) => g.ghosts.length === 15, 5000);
  const r = await call({ x1: -42, y1: 28, x2: -18, y2: 42 });
  assert.deepEqual([r.ok, r.removed], [true, { 'laser-turret': 15 }], JSON.stringify(r));
  assert.ok(r.seconds! < 15, `took ${r.seconds} s`);
  await sleep(500);
  assert.equal(await truth("return P.surface.count_entities_filtered{type = 'deconstructible-tile-proxy'}"), 0);
});

test('every read passes on this client, and there is no desync', async () => {
  const bad = (await smoke(p.bridge, env.player)).filter((o) => !o.ok);
  assert.deepEqual(bad.map((o) => `${o.name}: ${o.error}`), []);
  await truth('game.force_crc() return true');
  await sleep(5000);
  assert.equal((await p.self()).surface, name);
  logs.forEach((f, i) => assert.doesNotMatch(fs.readFileSync(f, 'utf8').slice(from[i]), /desync/i, f));
});
