// Live: the tools and the areas of living demolishers on Vulcanus, through the guarded hands, as an agent plays. The fixture adds two chunks of
// level ground near the start (x 64 to 96, y 0 to 64) to the area of the nearest demolisher; later a demolisher is set down in them.
import '../../../rig/src/live-guard.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, env } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { readPlace } from '../../../rig/src/place.ts';
import { demolisherAreas } from '../../../rig/src/demolishers.ts';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools } from '../../src/tools.ts';
import { callTool } from '../../src/loop.ts';

const ctx = await connect();
const { p, truth } = ctx;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demolisher-areas-'));
const board = new Board(dir);
const hands = guardHands(Object.assign(p, { looks: new Looks(p, new Memory()) }), { board, agent: p.name, own: new Ownership(dir, p.name), mode: 'norm' });
const tools = guardTools(defaultTools({ interrupted: async () => false }), board, p.name);
const call = async (name: string, input: Record<string, unknown>, limitMs = 215_000) => {
  const t = Date.now(), r = (await callTool(tools.get(name)!, hands, input, { limitMs })).result as any;
  console.log(`${name} ${JSON.stringify(input).slice(0, 120)}: ${((Date.now() - t) / 1000).toFixed(1)} s ${JSON.stringify(r).slice(0, 700)}`);
  return r;
};
const AREA = '{{64, 0}, {96, 64}}';

async function stand(x: number, y: number) {
  await truth(`P.teleport({${x}, ${y}}, game.planets.vulcanus.surface) return true`);
  assert.ok((await p.until(() => p.self(), (s) => s.surface === 'vulcanus' && Math.hypot(s.position.x - x, s.position.y - y) < 1, 10_000)).held, 'the client shows the new place');
  await readPlace(p.bridge, p.name); // an agent's combat look does this every few seconds
}

/** After the ground is made on a new server a key takes about a second to act for some seconds, and a walk overshoots by many tiles:
 *  waits until five presses in a row, over some 9 s, act quickly again. */
async function keysAnswer() {
  const end = Date.now() + 60_000;
  for (let quick = 0, n = 0; quick < 5; n++) {
    assert.ok(Date.now() < end, 'the keys still act late after 60 s');
    const t = Date.now();
    await p.key(n % 2 ? 'move-left' : 'move-right', true);
    const walks = await p.until(() => p.self(), (s) => s.walking.walking, 5000, 20);
    const ms = Date.now() - t;
    await p.releaseAll();
    await p.until(() => p.self(), (s) => !s.walking.walking, 5000, 20);
    quick = walks.held && ms < 600 ? quick + 1 : 0;
    await new Promise((r) => setTimeout(r, 1500));
  }
}

before(async () => {
  await truth(`local s = game.planets.vulcanus.surface or game.planets.vulcanus.create_surface()
    s.request_to_generate_chunks({0, 0}, 9) s.force_generate_chunk_requests()
    P.get_main_inventory().clear()
    local best, near for _, t in ipairs(s.get_territories()) do if #t.get_segmented_units() > 0 then for _, c in ipairs(t.get_chunks()) do local d = c.x ^ 2 + c.y ^ 2 if not near or d < near then best, near = t, d end end end end
    s.set_territory_for_chunks({{x = 2, y = 0}, {x = 2, y = 1}}, best)
    local own = best.get_segmented_units() -- one set down by an earlier run
    for i = 2, #own do own[i].destroy() end
    for _, e in ipairs(s.find_entities_filtered{area = {{10, -70}, {150, 100}}}) do if e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = 10, 150 do for y = -70, 100 do tiles[#tiles + 1] = {name = 'volcanic-ash-flats', position = {x, y}} end end s.set_tiles(tiles)
    P.force.chart(s, {{-230, -230}, {230, 230}})
    P.insert{name = 'transport-belt', count = 200} P.insert{name = 'pipe', count = 100} P.insert{name = 'iron-chest', count = 5} P.insert{name = 'assembling-machine-1', count = 2} P.insert{name = 'inserter', count = 2}
    return true`);
  await stand(55, 10);
  await new Promise((r) => setTimeout(r, 4000));
  await keysAnswer();
  await stand(55, 10);
});
after(async () => { await p.releaseAll().catch(() => {}); p.close(); ctx.rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const built = (area: string) => truth(`local n = 0 for _, e in ipairs(P.surface.find_entities_filtered{area = ${area}, force = P.force}) do if e.type ~= 'character' then n = n + 1 end end return n`) as Promise<number>;

test('the read shows the area, and look_map and look_around name it', async () => {
  const a = await demolisherAreas(p.bridge, p.name, { maxAgeMs: 0 });
  assert.ok(a.chunks.has('2,0') && a.chunks.has('2,1') && !a.chunks.has('1,0'), JSON.stringify([...a.chunks].slice(0, 20)));
  const m = await call('look_map', { x1: 20, y1: -40, x2: 130, y2: 90 });
  assert.ok(m.ok && m.demolisher_areas.includes('x 64 to 96, y 0 to 64'), JSON.stringify(m));
  const l = await call('look_around', { limit: 3 });
  assert.ok(l.ok && l.demolisher_areas?.length, JSON.stringify(l));
});

test('nothing is placed in the area: place, a machine that reaches in, an inserter, a belt, a plan, a smelter', async () => {
  const at = await call('place', { item: 'iron-chest', x: 66.5, y: 10.5 });
  assert.equal(at.ok, false);
  assert.match(at.reason, /not built: 66\.5, 10\.5 lies in the area of a living demolisher .*nearest free ground \d+ tiles west at 61, 11/);
  assert.match((await call('place', { item: 'assembling-machine-1', x: 63.5, y: 10.5 })).reason, /lies in the area/);
  assert.match((await call('place_inserter', { item: 'inserter', x: 65.5, y: 12.5, carries: 'east' })).reason, /area of a living demolisher/);
  assert.match((await call('lay_belt', { from_x: 58.5, from_y: 14.5, to_x: 68.5, to_y: 14.5 })).reason, /area of a living demolisher/);
  const plan = await call('build_plan', { entities: [{ name: 'transport-belt', x: 62.5, y: 16.5, direction: 'east' }, { name: 'transport-belt', x: 64.5, y: 16.5, direction: 'east' }], anchor_x: 0, anchor_y: 0, dry_run: false, partial: false, join: true });
  assert.equal(plan.ok, false);
  assert.match(JSON.stringify(plan), /area of a living demolisher/);
  assert.match((await call('build_mine', { x: 70, y: 20, ore: 'calcite', drills: 4, side: 'west', dry_run: true })).reason, /not started: 70, 20 lies in the area of a living demolisher/);
  await truth(`P.surface.create_entity{name = 'entity-ghost', inner_name = 'iron-chest', position = {70.5, 12.5}, force = P.force} return true`);
  await new Promise((r) => setTimeout(r, 500));
  assert.match((await call('build_ghosts', { x: 70, y: 12, dry_run: false, area: '' })).reason, /1 not built, first the iron-chest at 70.5, 12.5: it lies in the area/);
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{type = 'entity-ghost'}) do e.destroy() end return true`);
  assert.equal(await built('{{40, -20}, {100, 70}}'), 0, 'nothing at all went down');
  assert.ok((await call('place', { item: 'iron-chest', x: 60.5, y: 10.5 })).ok, 'beside the area it goes');
});

test('gather leaves the rocks in the area and within 10 tiles of it', async () => {
  await truth(`local s = P.surface for _, at in ipairs{{67, 8}, {58, 12}, {44, 10}} do s.create_entity{name = 'big-volcanic-rock', position = at, force = 'neutral'} end return true`);
  await stand(55, 8);
  await new Promise((r) => setTimeout(r, 1000));
  const r = await call('gather', { resource: 'rock', count: 1 });
  assert.ok(r.ok && r.gathered === 1, JSON.stringify(r));
  const left = await truth(`local o = {} for _, e in ipairs(P.surface.find_entities_filtered{area = {{40, 0}, {100, 20}}, name = 'big-volcanic-rock'}) do o[#o + 1] = math.floor(e.position.x) end return o`);
  assert.deepEqual((left as number[]).sort(), [58, 67].sort());
});

test('route_belt and route_pipe go round it', async () => {
  await stand(52, 12);
  const pipe = await call('route_pipe', { from_x: 48.5, from_y: 20.5, to_x: 112.5, to_y: 20.5, dry_run: true });
  assert.ok(pipe.ok && pipe.tiles > 64 + 30, JSON.stringify(pipe));
  const r = await call('route_belt', { from_x: 50.5, from_y: 16.5, to_x: 110.5, to_y: 16.5, dry_run: false, undergrounds: false, end_direction: 'east', join: false });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(await built(AREA), 0);
  assert.ok(await truth(`return #P.surface.find_entities_filtered{name = 'transport-belt'}`) > 61 + 30);
  assert.match((await call('route_belt', { from_x: 50.5, from_y: 30.5, to_x: 80.5, to_y: 30.5, dry_run: true, undergrounds: false, end_direction: 'east', join: false })).reason, /the last tile 80,30 lies in the area of a living demolisher/);
});

test('walk_to crosses the area and says so; it keeps 25 tiles off a demolisher', async () => {
  await stand(50, 40);
  const over = await call('walk_to', { x: 110, y: 40 });
  assert.ok(over.ok, JSON.stringify(over));
  assert.match(over.note, /through the area of a living demolisher/);
  await truth(`local s = P.surface local u = s.create_segmented_unit{name = 'small-demolisher', position = {80, 20}, direction = defines.direction.north, territory = s.get_territory_for_chunk{2, 0}} return u ~= nil`);
  await stand(30, 20);
  await new Promise((r) => setTimeout(r, 2000));
  let least = Infinity, health = Infinity, running = true;
  const watch = (async () => { while (running) {
    const s = await truth(`local d = 1e9 for _, u in ipairs(P.surface.get_segmented_units()) do for _, g in ipairs(u.segments) do local q = g.position if q then d = math.min(d, math.sqrt((q.x - P.position.x) ^ 2 + (q.y - P.position.y) ^ 2)) end end end return {d = d, h = P.character and P.character.health or 0}`).catch(() => undefined);
    if (s) { least = Math.min(least, s.d); health = Math.min(health, s.h); }
    await new Promise((r) => setTimeout(r, 250));
  } })();
  const r = await call('walk_to', { x: 130, y: 20 });
  running = false; await watch;
  console.log('nearest', least, 'health', health);
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(least >= 23, `came within ${least} tiles`);
  assert.equal(health, 250);
  const onto = await call('walk_to', { x: 80, y: 20 });
  assert.equal(onto.ok, false);
  assert.match(onto.reason, /a demolisher is \d+ tiles from there/);
});

test('with its demolishers dead the area is free ground', async () => {
  await stand(55, 10);
  await truth('for _, u in ipairs(P.surface.get_territory_for_chunk{2, 0}.get_segmented_units()) do u.die() end return true');
  await new Promise((r) => setTimeout(r, 6000)); // a look before building holds 5 s
  assert.ok((await call('place', { item: 'iron-chest', x: 64.5, y: 10.5 })).ok);
});

test('the server log has no desync line', () => assert.ok(!/desync/i.test(fs.readFileSync(env.serverLog, 'utf8'))));
