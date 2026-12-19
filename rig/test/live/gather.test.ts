// Live: the gather routine on a real client. Fixtures and ground truth through RCON; the routine itself uses input and senses only.
// Needs a server and one client: FSWARM_SOCK, FSWARM_PLAYER, FSWARM_RCON, FSWARM_RCON_PASS, FSWARM_SERVER_LOG.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { connect, env } from './fixture.ts';
import { Looks } from '../../src/looks.ts';
import { gather, type GatherResource } from '../../src/routines/gather.ts';
import type { Pos } from '../../src/senses.ts';

let c: Awaited<ReturnType<typeof connect>>;
let looks: Looks;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const speeds: string[] = [];

before(async () => {
  c = await connect();
  looks = new Looks(c.p);
  // Fixture: the routine does not fight, and the test world has biters. Remove them so a run is not a coin flip.
  await c.truth(`for _, e in ipairs(P.surface.find_entities_filtered{force = 'enemy', position = {0, 0}, radius = 700}) do e.destroy() end
    P.opened = nil P.clear_cursor() return true`);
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
const hands = () => ({ self: c.p.self.bind(c.p), walkTo: c.p.walkTo.bind(c.p), mine: c.p.mine.bind(c.p), nearby: c.p.nearby.bind(c.p), releaseAll: c.p.releaseAll.bind(c.p), looks });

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

test('wood 5 from a forest', async () => {
  const at: Pos = await c.truth(`
    local best, bp = 0
    for _, t in ipairs(P.surface.find_entities_filtered{type = 'tree', position = {0, 0}, radius = 300, limit = 400}) do
      local n = P.surface.count_entities_filtered{type = 'tree', position = t.position, radius = 8}
      if n > best then best, bp = n, t.position end
    end
    return bp`);
  const here = await standNear(at.x - 6, at.y - 6);
  // Fixture: earlier runs thin out the forest, so plant a few trees around the player.
  await c.truth(`local n = 0
    for i = 1, 40 do
      local a, d = i * 2.4, 3 + (i % 7)
      local pos = {${here.x} + d * math.cos(a), ${here.y} + d * math.sin(a)}
      if n < 10 and P.surface.can_place_entity{name = 'tree-01', position = pos} then P.surface.create_entity{name = 'tree-01', position = pos} n = n + 1 end
    end
    return n`);
  await sleep(500);
  const { r, secs } = await run('wood', 5, 60);
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(r.gathered >= 5);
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

test('the server log has no desync line', () => {
  const log = readFileSync(env.serverLog, 'utf8');
  assert.ok(!/desync/i.test(log), 'desync line in the server log');
});
