// Live: walks of 60 to 150 tiles through cliffs, on lab surfaces with the map settings of Nauvis and Vulcanus (no enemies).
// The fixture picks pairs that a character can walk between by the game's own collision check, with cliffs on the straight line.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from './fixture.ts';

const { p, rcon, truth } = await connect();
after(async () => { await p.releaseAll().catch(() => {}); p.close(); rcon.close(); });

type Pair = { from: { x: number; y: number }; to: { x: number; y: number }; cliffs: number };
const HALF = 128; // tiles: half the side of the square the walks lie in

/** The lab surface of a seed (made once), charted, and `count` pairs on it. */
const pairs = (planet: string, seed: number, count: number): Promise<Pair[]> => truth(`
  local name, H = 'cliffy-${planet}-${seed}', ${HALF}
  local S = game.surfaces[name]
  if not S then
    local set = game.planets['${planet}'].prototype.map_gen_settings
    set.seed = ${seed} set.territory_settings = nil set.starting_points = {{x = 2000, y = 2000}} set.no_enemies_mode = true
    if '${planet}' == 'nauvis' then -- more cliffs and less water than the default map, or a square this size has hardly a cliff
      set.autoplace_controls['nauvis_cliff'] = {frequency = 3, size = 3, richness = 1} set.autoplace_controls.water = {frequency = 1, size = 0.2, richness = 1}
    end
    S = game.create_surface(name, set)
    S.request_to_generate_chunks({0, 0}, H / 32 + 2) S.force_generate_chunk_requests()
  end
  S.always_day = true
  for _, e in ipairs(S.find_entities_filtered{force = 'enemy'}) do e.destroy() end
  P.force.chart(S, {{-H - 64, -H - 64}, {H + 63, H + 63}})
  -- open ground on a grid of half tiles, and which spots hang together
  local n, part, parts = 4 * H, {}, 0
  local function open(i, j) return i >= 0 and j >= 0 and i < n and j < n and not S.entity_prototype_collides('character', {-H + i / 2 + 0.25, -H + j / 2 + 0.25}, false) end
  for j = 0, n - 1 do for i = 0, n - 1 do part[j * n + i] = open(i, j) and 0 or -1 end end
  for k = 0, n * n - 1 do if part[k] == 0 then
    parts = parts + 1 part[k] = parts
    local queue, q = {k}, 1
    while queue[q] do
      local a = queue[q] q = q + 1
      local i = a % n
      for _, b in ipairs{i > 0 and a - 1 or -1, i < n - 1 and a + 1 or -1, a - n, a + n} do if part[b] == 0 then part[b] = parts queue[#queue + 1] = b end end
    end
  end end
  local r, out = game.create_random_generator(${seed}), {}
  for _ = 1, 4000 do
    if #out == ${count} then break end
    local a, b = r(0, n * n - 1), r(0, n * n - 1)
    local ax, ay, bx, by = -H + (a % n) / 2 + 0.25, -H + math.floor(a / n) / 2 + 0.25, -H + (b % n) / 2 + 0.25, -H + math.floor(b / n) / 2 + 0.25
    local d = math.sqrt((ax - bx) ^ 2 + (ay - by) ^ 2)
    if part[a] > 0 and part[a] == part[b] and d >= 60 and d <= 150 then
      local near = {}
      for t = 0, 1, 1 / d do for _, c in ipairs(S.find_entities_filtered{type = 'cliff', position = {ax + (bx - ax) * t, ay + (by - ay) * t}, radius = 3}) do near[c.position.x .. ',' .. c.position.y] = true end end
      local cliffs = table_size(near)
      if cliffs >= 3 then out[#out + 1] = {from = {x = ax, y = ay}, to = {x = bx, y = by}, cliffs = cliffs} end
    end
  end
  return #out > 0 and out or nil`);

for (const planet of ['nauvis', 'vulcanus']) {
  test(`15 walks through the cliffs of ${planet}: all arrive, none is called enclosed`, { timeout: 1_500_000 }, async () => {
    const failed: string[] = [];
    let walks = 0, enclosed = 0, seconds = 0;
    for (const seed of [11, 22, 33]) {
      const list = await pairs(planet, seed, 5);
      assert.ok(list?.length === 5, `seed ${seed}: ${list?.length ?? 0} pairs`);
      for (const { from, to, cliffs } of list) {
        await p.until(() => p.self(), (s) => !s.walking?.walking, 5000, 300); // a teleport in the last ticks of a walk lands beside the start
        await new Promise((r) => setTimeout(r, 500));
        await truth(`P.teleport({${from.x}, ${from.y}}, 'cliffy-${planet}-${seed}') return true`);
        const there = await p.until(() => p.self(), (s) => Math.hypot(s.position.x - from.x, s.position.y - from.y) < 1.5, 30000, 200);
        assert.ok(there.held, `the client did not follow to the start ${from.x},${from.y}: it is at ${there.value.position.x},${there.value.position.y}`);
        await new Promise((r) => setTimeout(r, 1000)); // the map of a new surface is charted
        const t0 = Date.now(), r = await p.walkTo(to, 2, 60000), s = (Date.now() - t0) / 1000;
        walks++; seconds += s;
        const why = r.ok ? '' : r.reason;
        if (/enclosed/.test(why)) enclosed++;
        const line = `${planet} ${seed} ${from.x},${from.y} to ${to.x},${to.y} (${Math.hypot(to.x - from.x, to.y - from.y).toFixed(0)} tiles, ${cliffs} cliffs): ${r.ok ? 'arrived' : why} ${s.toFixed(1)} s`;
        console.log(line);
        if (!r.ok) failed.push(line);
      }
    }
    console.log(`${planet}: ${walks - failed.length} of ${walks} arrived, ${enclosed} enclosed, ${seconds.toFixed(0)} s`);
    assert.equal(enclosed, 0);
    assert.deepEqual(failed, []);
  });
}
