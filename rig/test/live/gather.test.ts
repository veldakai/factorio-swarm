// Live: the gather routine on a real client. Fixtures and ground truth through RCON; the routine itself uses input and senses only.
// Needs a server and one client: FSWARM_SOCK, FSWARM_PLAYER, FSWARM_RCON, FSWARM_RCON_PASS, FSWARM_SERVER_LOG.
import '../../src/live-guard.ts';
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { connect, env } from './fixture.ts';
import { Looks } from '../../src/looks.ts';
import { gather, type GatherResource } from '../../src/routines/gather.ts';
import type { Pos } from '../../src/senses.ts';

// Needs a peaceful map: create the server with eval/maps/eval-gen.json and eval-settings.json (swarm server create --map-gen-settings ...).
let c: Awaited<ReturnType<typeof connect>>;
let looks: Looks;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const speeds: string[] = [];

before(async () => {
  c = await connect();
  looks = new Looks(c.p);
  // The first RCON command on a fresh server can fail once (achievements warning): absorb it.
  const first = c.truth;
  c.truth = async (lua: string) => {
    for (let i = 0; ; i++) {
      try { return await first(lua); } catch (e) { if (i >= 2) throw e; await sleep(500); }
    }
  };
  await c.truth('return true');
});
beforeEach(async () => {
  // The character must be alive and on the ground before every test (a respawn takes a few seconds).
  const alive = await c.p.until(async () => c.truth('return P.character ~= nil and P.character.valid'), (a) => a === true, 20000, 500);
  assert.ok(alive.held, 'the test character is alive');
});
after(() => {
  console.log('measured:', speeds.join('; '));
  c.p.close();
  c.rcon.close?.();
});

/** Ground truth: the resource entity of this name nearest to the origin (a fixture, never given to the routine). */
const nearestOf = (name: string): Promise<Pos> =>
  c.truth(`local e = P.surface.find_entities_filtered{name = '${name}', position = {0, 0}, radius = 400, limit = 1}[1] return e and e.position`);

/** Puts the player on free ground near (x, y) with an empty inventory and no GUI, and waits until the client sees it. */
async function standNear(x: number, y: number): Promise<Pos> {
  const pos: Pos = await c.truth(`
    P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
    local at = P.surface.find_non_colliding_position('character', {${x}, ${y}}, 60, 1) or {${x}, ${y}}
    P.teleport(at) return P.position`);
  const seen = await c.p.until(() => c.p.self(), (s) => Math.hypot(s.position.x - pos.x, s.position.y - pos.y) < 1, 3000);
  assert.ok(seen.held, 'the client sees the new position');
  await sleep(500);
  return pos;
}
const have = (item: string) => c.truth(`return P.get_main_inventory().get_item_count('${item}')`) as Promise<number>;
const hands = () => ({ self: c.p.self.bind(c.p), walkTo: c.p.walkTo.bind(c.p), mine: c.p.mine.bind(c.p), nearby: c.p.nearby.bind(c.p), releaseAll: c.p.releaseAll.bind(c.p), call: c.p.call.bind(c.p), looks });

async function run(resource: GatherResource, count: number, maxSeconds: number, item: string = resource) {
  const t = Date.now();
  const r = await gather(hands(), { resource, count, maxSeconds });
  const secs = (Date.now() - t) / 1000;
  assert.equal(await have(item), r.gathered, `the inventory on the server matches what was reported: ${JSON.stringify(r)}`);
  const idle = await c.p.until(() => c.p.self(), (s) => !s.mining.mining && !s.walking.walking, 1000);
  assert.ok(idle.held, 'nothing is left held: not mining, not walking');
  return { r, secs };
}

test('iron ore 20, starting beside the patch', async () => {
  const at = await nearestOf('iron-ore');
  await standNear(at.x + 4, at.y + 4);
  const { r, secs } = await run('iron-ore', 20, 120);
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(r.gathered >= 20);
  speeds.push(`iron-ore ${((r.gathered / secs) * 60).toFixed(1)}/min`);
});

test('coal 10', async () => {
  const at = await nearestOf('coal');
  await standNear(at.x + 3, at.y + 3);
  const { r, secs } = await run('coal', 10, 90);
  assert.ok(r.ok, JSON.stringify(r));
  speeds.push(`coal ${((r.gathered / secs) * 60).toFixed(1)}/min`);
});

test('wood 20 from a natural forest', async () => {
  const at: Pos = await c.truth(`
    local best, bp = 0
    for _, t in ipairs(P.surface.find_entities_filtered{type = 'tree', position = {0, 0}, radius = 300, limit = 400}) do
      local n = P.surface.count_entities_filtered{type = 'tree', position = t.position, radius = 8}
      if n > best then best, bp = n, t.position end
    end
    return bp`);
  await standNear(at.x - 6, at.y - 6); // natural trees only: nothing is planted
  const { r, secs } = await run('wood', 20, 90);
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(r.gathered >= 20);
  speeds.push(`wood ${((r.gathered / secs) * 60).toFixed(1)}/min`);
});

test('a count the time limit cannot allow ends cleanly at the limit with what was mined', async () => {
  const at = await nearestOf('iron-ore');
  await standNear(at.x + 4, at.y + 4);
  const { r, secs } = await run('iron-ore', 200, 6);
  assert.ok(!r.ok);
  assert.equal(r.reason, 'timeout');
  assert.ok(r.gathered >= 1 && r.gathered < 200, JSON.stringify(r));
  assert.ok(secs < 6 + 12, `stopped ${secs.toFixed(1)} s after start`);
});

test('starting away from the patch: finds it on the map and walks there', async () => {
  const at = await nearestOf('copper-ore');
  const start: Pos = await c.truth(`
    -- a spot about 90 tiles from the copper patch where no copper is within 60 tiles
    for _, d in ipairs{{90, 0}, {-90, 0}, {0, 90}, {0, -90}, {70, 70}, {-70, -70}} do
      local x, y = ${at.x} + d[1], ${at.y} + d[2]
      local p = P.surface.find_non_colliding_position('character', {x, y}, 20, 1)
      if p and P.surface.count_entities_filtered{name = 'copper-ore', position = p, radius = 45, limit = 1} == 0 then return p end
    end`);
  assert.ok(start, 'a start position away from the patch exists');
  await standNear(start.x, start.y);
  const { r, secs } = await run('copper-ore', 10, 120);
  assert.ok(r.ok, JSON.stringify(r));
  speeds.push(`copper-ore from afar ${r.gathered} in ${secs.toFixed(0)} s`);
});

test('wood 8 where trees are sparse (3 or fewer within 40 tiles, 8 or more within 90): slow, ends cleanly', async () => {
  const spot: Pos = await c.truth(`
    for i = 1, 60 do
      local x, y = (i * 53) % 400 - 200, (i * 97) % 400 - 200
      local p = P.surface.find_non_colliding_position('character', {x, y}, 20, 1)
      if p and P.surface.is_chunk_generated({math.floor(p.x / 32), math.floor(p.y / 32)}) and P.surface.count_entities_filtered{type = 'tree', position = p, radius = 40} <= 3
        and P.surface.count_entities_filtered{type = 'tree', position = p, radius = 90} >= 8
        and P.force.is_chunk_charted(P.surface, {math.floor(p.x / 32), math.floor(p.y / 32)}) then return p end
    end`);
  assert.ok(spot, 'a sparse spot exists');
  await standNear(spot.x, spot.y);
  const { r, secs } = await run('wood', 8, 120);
  speeds.push(`wood sparse: ${r.gathered} in ${secs.toFixed(0)} s (${r.ok ? 'ok' : r.reason})`);
  // Searching on foot is slow: the test asks for a clean end (found some, or a timeout near the limit), not for speed.
  assert.ok(r.ok || r.reason === 'timeout', JSON.stringify(r));
  assert.ok(secs < 120 + 15, `stopped ${secs.toFixed(0)} s after start`);
});

test('a full inventory is named, nothing is mined', async () => {
  const at = await nearestOf('iron-ore');
  await standNear(at.x + 4, at.y + 4);
  await c.truth(`local inv = P.get_main_inventory()
    while inv.can_insert{name = 'copper-plate', count = 100} do inv.insert{name = 'copper-plate', count = 100} end return true`);
  const { r } = await run('iron-ore', 5, 30);
  assert.ok(!r.ok);
  assert.equal(r.reason, 'inventory full');
  assert.equal(r.gathered, 0);
});

test('a chest standing on every ore tile in view: reason names the chest, nothing is mined', async () => {
  const iron = await nearestOf('iron-ore');
  // Fixture: a private 3x2 ore patch, well away from other iron, each tile under a chest.
  const spot: Pos = await c.truth(`
    for _, d in ipairs{{150, 0}, {-150, 0}, {0, 150}, {0, -150}, {110, 110}, {-110, -110}} do
      local p = P.surface.find_non_colliding_position('character', {${iron.x} + d[1], ${iron.y} + d[2]}, 30, 1)
      if p and P.surface.count_entities_filtered{name = 'iron-ore', position = p, radius = 60, limit = 1} == 0 then return p end
    end`);
  assert.ok(spot, 'a free spot away from iron exists');
  await standNear(spot.x, spot.y);
  const tiles: Pos[] = await c.truth(`
    local out = {}
    for i = 0, 2 do for j = 0, 1 do
      local pos = {math.floor(P.position.x) + 3.5 + i, math.floor(P.position.y) + 3.5 + j}
      P.surface.create_entity{name = 'iron-ore', position = pos, amount = 200}
      local ch = P.surface.create_entity{name = 'wooden-chest', position = pos, force = 'player'}
      if ch then out[#out + 1] = pos end
    end end
    return out`);
  assert.equal(tiles.length, 6, 'the chests stand on the ore');
  await sleep(1000);
  try {
    const { r } = await run('iron-ore', 5, 60);
    assert.ok(!r.ok);
    assert.equal(r.reason, 'tile blocked by wooden-chest');
    assert.equal(r.gathered, 0);
  } finally {
    await c.truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 12, name = {'wooden-chest', 'iron-ore'}}) do e.destroy() end return true`);
  }
});

test('the server log has no desync line', () => {
  const log = readFileSync(env.serverLog, 'utf8');
  assert.ok(!/desync/i.test(log), 'desync line in the server log');
});
