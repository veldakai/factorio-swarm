// Live: six drills on little ore, 150 tiles from the agent and out of its sight, feed two machines. While they dig the duty says nothing; when the
// ore is gone it says so from the production window alone, and gives the job. Then the drills of a second field lose their power in sight.
// The fixture runs the game at speed 4 to have the minutes; the real Player, looks, board and duty do the rest.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, env } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import type { Flows } from '../../../rig/src/production.ts';
import { Board } from '../../src/board.ts';
import { ASK_MS, fallDuty, fallHandsOf, WATCH_MS } from '../../src/fall-duty.ts';

const { p, truth, rcon } = await connect();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'falllive-'));
const logFrom = fs.statSync(env.serverLog).size;
const O = { x: 1500, y: 600 }, HOME = { x: O.x - 150, y: O.y };
after(async () => {
  await truth(`game.speed = 1 for _, e in ipairs(P.surface.find_entities_filtered{area = {{${O.x - 40}, ${O.y - 40}}, {${O.x + 40}, ${O.y + 40}}}}) do if e.valid and e.type ~= 'character' then e.destroy() end end return true`).catch(() => {});
  await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true });
});
let clock = Date.now(); // the duty's waits are not sat out
const looks = new Looks(p), board = new Board(dir, { now: () => clock });
let lookMs = 0, graph: Flows | undefined;
const duty = fallDuty({ agent: 'a1', board, now: () => clock, trouble: () => false, tick: async () => (await p.self()).tick,
  hands: fallHandsOf(Object.assign(p, { looks }) as never, async (of) => { const t = Date.now(), v = await looks.production('1h', { graph: of }); lookMs = Date.now() - t; assert.ok(v.ok, JSON.stringify(v)); return (graph = v.value.graph); }, looks.memory) });
const texts = () => board.events('message').map((m) => String(m.text));
const next = async () => { clock += WATCH_MS; return duty.job(); };

await truth(`game.speed = 1 local s, f = game.surfaces.nauvis, P.force s.peaceful_mode = true
  for _, c in ipairs{{${O.x}, ${O.y}}, {${HOME.x}, ${HOME.y}}} do s.request_to_generate_chunks(c, 2) end s.force_generate_chunk_requests()
  local box = {{${O.x - 30}, ${O.y - 30}}, {${O.x + 30}, ${O.y + 30}}}
  P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
  local tiles = {} for _, c in ipairs{{${O.x}, ${O.y}}, {${HOME.x}, ${HOME.y}}} do for x = -30, 30 do for y = -30, 30 do tiles[#tiles + 1] = {name = 'grass-1', position = {c[1] + x, c[2] + y}} end end end s.set_tiles(tiles)
  for _, e in ipairs(s.find_entities_filtered{area = box}) do if e.valid and e.type ~= 'character' then e.destroy() end end
  P.teleport({${HOME.x}, ${HOME.y}}, s)
  local function make(name, x, y, dir) return s.create_entity{name = name, position = {${O.x} + x, ${O.y} + y}, direction = dir, force = f} or error(name .. ' at ' .. x .. ', ' .. y) end
  local function hand(x, y, fx, fy) -- a fast inserter that takes from fx, fy
    local e = make('fast-inserter', x, y, 0)
    for d = 0, 12, 4 do e.direction = d if math.abs(e.pickup_position.x - ${O.x} - fx) < 0.6 and math.abs(e.pickup_position.y - ${O.y} - fy) < 0.6 then return end end
    error('no inserter takes from ' .. fx .. ', ' .. fy)
  end
  for x = -12, 12 do make('transport-belt', x + 0.5, 0.5, 4) end
  for _, e in ipairs(s.find_entities_filtered{type = 'mining-drill', force = f}) do e.destroy() end -- of earlier tests: their ore counts in the window too
  f.recipes.grenade.enabled = true
  for _, x in ipairs{4.5, 10.5} do
    make('assembling-machine-3', x, -2.5).set_recipe('grenade')
    for _, dx in ipairs{-1, 0, 1} do hand(x + dx, -0.5, x + dx, 0.5) end
    make('infinity-chest', x, -5.5).set_infinity_container_filter(1, {name = 'iron-plate', count = 2000, mode = 'at-least'})
    hand(x, -4.5, x, -5.5)
    hand(x + 2, -2.5, x + 1, -2.5) make('steel-chest', x + 3, -2.5)
  end
  for _, q in ipairs{{-14, 4}, {-8, -8}, {8, -8}} do make('substation', q[1], q[2]) end
  make('electric-energy-interface', 0, -12)
  f.chart(s, box) return true`);
/** Ore for some 18 minutes and six drills on it; new ones, for a drill that ran dry does not see ore that a script lays. */
const ore = () => truth(`local s = P.surface
  for _, e in ipairs(s.find_entities_filtered{type = 'mining-drill', force = P.force}) do e.destroy() end
  for x = -12, -3 do for y = -3, 3 do s.create_entity{name = 'coal', position = {${O.x} + x + 0.5, ${O.y} + y + 0.5}, amount = 48} end end
  for _, x in ipairs{-10.5, -7.5, -4.5} do for _, k in ipairs{-1, 1} do s.create_entity{name = 'electric-mining-drill', position = {${O.x} + x, ${O.y} + 0.5 + 2 * k}, direction = k < 0 and 8 or 0, force = P.force} end end return true`);
const tick = async (): Promise<number> => truth('return game.tick');
/** Lets the game run for so many of its minutes, at speed 4. */
async function minutes(count: number): Promise<void> {
  const end = await tick() + count * 3600;
  await truth('game.speed = 4 return true');
  for (const stop = Date.now() + count * 30_000 + 30_000; await tick() < end; await sleep(1000)) assert.ok(Date.now() < stop, 'the game stands still');
  await truth('game.speed = 1 return true');
  await sleep(1500);
}
const drills = (): Promise<Record<string, number>> => truth(`local r = {} for _, e in ipairs(P.surface.find_entities_filtered{name = 'electric-mining-drill', position = {${O.x}, ${O.y}}, radius = 30}) do for k, v in pairs(defines.entity_status) do if v == e.status then r[k] = (r[k] or 0) + 1 end end end return r`);
const inSight = () => truth(`return P.force.is_chunk_visible(P.surface, {${Math.floor(O.x / 32)}, ${Math.floor(O.y / 32)}})`);

test('the ore runs out 150 tiles away, with nothing in sight: one line and one job; while it was dug nothing was said', { timeout: 840_000 }, async (t) => {
  await ore();
  await minutes(1);
  const status = await truth(`local r = {} for _, e in ipairs(P.surface.find_entities_filtered{type = {'assembling-machine', 'inserter', 'mining-drill'}, position = {${O.x}, ${O.y}}, radius = 30}) do for k, v in pairs(defines.entity_status) do if v == e.status then r[#r + 1] = e.type .. ' ' .. k end end end return r`) as string[];
  assert.ok(status.includes('mining-drill working') && status.includes('assembling-machine working'), `fixture: ${status.join(', ')}`);
  await minutes(8);
  assert.equal(await next(), undefined);
  await minutes(7);
  assert.equal(await next(), undefined);
  t.diagnostic(`coal made ${graph!.coal!.made.slice(0, 18).join(' ')} | used ${graph!.coal!.used.slice(0, 18).join(' ')}; the look took ${lookMs} ms`);
  assert.deepEqual(texts(), []);
  for (let i = 0; (await drills()).no_minable_resources !== 6; i++) { assert.ok(i < 12, JSON.stringify(await drills())); await minutes(1); }
  await minutes(4);
  assert.equal(await inSight(), false);
  assert.equal(await next(), undefined, 'the way is long: a nearer one comes first');
  t.diagnostic(`coal made ${graph!.coal!.made.slice(0, 26).join(' ')} | used ${graph!.coal!.used.slice(0, 26).join(' ')}`);
  t.diagnostic(texts().join('\n'));
  assert.equal(texts().length, 1);
  assert.match(texts()[0]!, /^Ore fall, coal: \d+ a minute, 1\d\d before, for \d+ min\. Field at 1[\d.]+, [\d.]+: \d of 6 electric-mining-drill (out of sight|show no ore left on the map)/);
  clock += ASK_MS;
  const job = await duty.job();
  t.diagnostic(job?.text ?? 'no job');
  assert.match(job!.text, /build_mine with move_empty true, ore coal, x 1[\d.]+, y [\d.]+/);
  assert.equal(await inSight(), false);
  await job!.done();
  const s = await p.self();
  assert.deepEqual([s.opened, s.render_mode], ['none', 'game']);
});

test('ore again: it is over. Then the power goes, in sight: the job is fix_power', { timeout: 840_000 }, async (t) => {
  await ore();
  await minutes(16);
  assert.equal(await next(), undefined);
  assert.match(texts().at(-1)!, /^Ore fall, coal: over, 1\d\d a minute\.$/);
  await truth(`P.surface.find_entity('electric-energy-interface', {${O.x}, ${O.y - 12}}).destroy() P.teleport({${O.x - 40}, ${O.y}}) return true`);
  await minutes(4);
  await next();
  t.diagnostic(texts().at(-1)!);
  const dark = (await drills()).no_power ?? 0; // one may have run dry just before
  assert.ok(dark >= 4 && texts().at(-1)!.endsWith(`: ${dark} of 6 electric-mining-drill have no power.`), `${dark} without power`);
  clock += ASK_MS;
  assert.match((await duty.job())!.text, /call fix_power with name electric-mining-drill, x 1[\d.]+, y [\d.]+/);
});

test('the client is still in the game after a full check', async () => {
  await truth('game.force_crc() return true');
  await sleep(6000);
  assert.equal(await truth('return P.connected'), true);
  assert.ok(!/desync/i.test(fs.readFileSync(env.serverLog).subarray(logFrom).toString('utf8')));
});
