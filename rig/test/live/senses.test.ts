// Live: senses agree with the server's ground truth (RCON).
import '../../src/live-guard.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, connectOther, arena, close } from './fixture.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(() => { p.close(); ctx.rcon.close(); });
await arena(truth);

test('self matches the server', async () => {
  const s = await p.self();
  const t = await truth(`return {pos = P.position, hp = P.character and P.character.health, tick = game.tick,
    inv = P.get_main_inventory().get_contents(), surface = P.surface.name}`);
  assert.equal(s.name, p.name);
  assert.equal(s.surface, t.surface);
  assert.ok(close(s.position, t.pos, 0.05), `position ${JSON.stringify(s.position)} vs ${JSON.stringify(t.pos)}`);
  assert.equal(s.health, t.hp);
  assert.ok(Math.abs(s.tick - t.tick) < 120, 'client tick within 2 s of server');
  const count = (xs: any) => Object.fromEntries((Array.isArray(xs) ? xs : []).map((i: any) => [i.name, i.count]));
  assert.deepEqual(count(s.inventory), count(t.inv));
  assert.equal(s.render_mode, 'game');
  assert.equal(s.density, 2);
  assert.ok(s.zoom > 0);
  assert.ok(s.reach && s.reach.resource > 2 && s.reach.reach >= 10);
});

test('nearby returns the same entities as the server, nearest first, capped', async () => {
  const mine = (await p.nearby(20, { resources: false, limit: 500 })).filter((e) => e.type !== 'character');
  const t: string[] = await truth(`
    local p, out = P.position, {}
    -- other characters (a2) move between the two queries, so only static entities are compared
    for _, e in ipairs(P.surface.find_entities_filtered{area = {{p.x - 20, p.y - 20}, {p.x + 20, p.y + 20}}}) do
      local b = e.bounding_box
      local dx = math.max(b.left_top.x - p.x, 0, p.x - b.right_bottom.x)
      local dy = math.max(b.left_top.y - p.y, 0, p.y - b.right_bottom.y)
      if e.type ~= 'resource' and e.type ~= 'character' and dx*dx + dy*dy <= 400 and P.force.is_chunk_charted(P.surface, {math.floor(e.position.x / 32), math.floor(e.position.y / 32)}) then
        out[#out+1] = e.name .. '@' .. e.position.x .. ',' .. e.position.y end
    end
    return out`) ?? [];
  assert.deepEqual(mine.map((e) => `${e.name}@${e.position.x},${e.position.y}`).sort(), [...t].sort());
  for (let i = 1; i < mine.length; i++) assert.ok(mine[i].dist >= mine[i - 1].dist);
  const capped = await p.nearby(64, { limit: 3 });
  assert.ok(capped.length <= 3);
});

test('chat: a line another player says arrives with its map ping parsed', async () => {
  const other = await connectOther('a2');
  try {
    await other.closeGui();
    const t0 = (await p.self()).tick;
    const text = `look at [gps=12,-30] and [gps=-3.5,4,nauvis] ${Date.now()}`;
    assert.ok((await other.chat(text)).ok);
    const seen = await p.until(() => p.heard(t0), (l) => l.some((x) => x.text === text), 3000);
    assert.ok(seen.held, 'a1 never heard the line');
    const line = seen.value.find((x) => x.text === text)!;
    assert.equal(line.kind, 'chat');
    assert.equal(line.from, 'a2');
    assert.deepEqual(line.pings, [{ x: 12, y: -30 }, { x: -3.5, y: 4, surface: 'nauvis' }]);
    assert.ok(line.tick > t0);
    const all = await p.heard();
    assert.ok(all.every((x, i) => i === 0 || x.tick >= all[i - 1].tick), 'oldest first');
  } finally {
    other.close();
  }
});

test('resources: totals per resource equal the server sum over charted chunks', async () => {
  const patches = await p.resources();
  assert.ok(patches.length > 0, 'a fresh map has charted ore around spawn');
  const t: Record<string, number> = await truth(`
    local s, f, sum = P.surface, P.force, {}
    for ch in s.get_chunks() do if f.is_chunk_charted(s, ch) then
      for _, e in ipairs(s.find_entities_filtered{area = ch.area, type = 'resource'}) do sum[e.name] = (sum[e.name] or 0) + e.amount end
    end end
    return sum`);
  const mine: Record<string, number> = {};
  for (const x of patches) mine[x.resource] = (mine[x.resource] ?? 0) + x.amount;
  assert.deepEqual(mine, t);
  for (const x of patches) {
    assert.ok(x.centroid.x >= x.box.left_top.x && x.centroid.x <= x.box.right_bottom.x);
    assert.ok(x.centroid.y >= x.box.left_top.y && x.centroid.y <= x.box.right_bottom.y);
  }
});
