// Live: a belt line longer than one look follows, with furnaces, a chest and a chest of pipes on it, 3 pipes at its dead end and one further up:
// it is reported, with who waits and where the other pipe lies. The same line without pipes, whose machine waits for cable, is not. After the
// reads the server asks all peers for a full checksum (game.force_crc). RCON builds the scene and asks for the checksum only.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { arena, connect, env } from './fixture.ts';
import { beltEnds, judge } from '../../src/belt-junk.ts';

const CRC_MS = 20_000;
const { p, rcon, truth } = await connect();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const logs = [path.join(path.dirname(env.sock), 'factorio-current.log'), env.serverLog];
const from = logs.map((f) => fs.statSync(f).size);

const me = await arena(truth);
const X = Math.floor(me.x) - 30, Y = Math.floor(me.y);
const clean = `local s = P.surface
  for _, e in ipairs(s.find_entities_filtered{area = {{${X - 10}, ${Y - 45}}, {${X + 64}, ${Y + 45}}}}) do if e.valid and e.type ~= 'character' then e.destroy() end end`;
after(async () => { await truth(`${clean} return true`).catch(() => {}); p.close(); rcon.close(); });

/** Eight rows of 60 belts to and fro from (X, y), one lane full of plates, that end in a turn beside a machine with this recipe. Returns the count. */
const line = (y: number, recipe: string, pipes: boolean) => `local s, f = P.surface, P.force
  local function put(name, x, y, dir) return assert(s.create_entity{name = name, position = {x, y}, direction = dir, force = f}, name) end
  local X, Y, path = ${X}, ${y}, {}
  for r = 0, 7 do
    for i = 0, 59 do path[#path + 1] = {X + (r % 2 == 0 and i or 59 - i) + 0.5, Y + r * 4 + 0.5, r % 2 == 0 and 4 or 12} end
    path[#path][3] = 8
    if r < 7 then for d = 1, 3 do path[#path + 1] = {path[#path][1], path[#path][2] + 1, 8} end end
  end
  local belts = {}
  for i, t in ipairs(path) do belts[i] = put('transport-belt', t[1], t[2], t[3]) end
  local n = #belts
  -- the lane on the inside of the last turn
  local lane = belts[n].get_transport_line(1).line_length < belts[n].get_transport_line(2).line_length and 1 or 2
  local left = ${pipes ? 3 : 0}
  for i = n, 1, -1 do
    local l = belts[i].get_transport_line(lane)
    for at = l.line_length, 0, -0.05 do
      local item = (left > 0 or (${pipes} and i == n - 100)) and 'pipe' or 'iron-plate'
      if l.can_insert_at(at) and l.insert_at(at, {name = item, count = 1}) and left > 0 then left = left - 1 end
    end
  end
  -- an inserter that takes from that side
  local function hand(x, y, dx, dy, fuel)
    for _, d in ipairs{0, 4, 8, 12} do
      local i = put('burner-inserter', x, y, d)
      if math.abs(i.pickup_position.x - (x + dx)) < 0.3 and math.abs(i.pickup_position.y - (y + dy)) < 0.3 then if fuel then i.insert{name = 'coal', count = 5} end return i end
      i.destroy()
    end
    error('no direction fits')
  end
  for k = 1, 5 do hand(X + k * 6 + 0.5, Y + 1.5, 0, -1, true) put('stone-furnace', X + k * 6 + 1, Y + 3) end
  hand(X + 40.5, Y + 1.5, 0, -1, true) put('iron-chest', X + 40.5, Y + 2.5).insert{name = 'iron-plate', count = 10}
  hand(X + 45.5, Y + 9.5, 0, 1, false) put('iron-chest', X + 45.5, Y + 10.5).insert{name = 'pipe', count = 10}
  f.recipes['${recipe}'].enabled = true
  hand(X - 0.5, Y + 28.5, 1, 0, true)
  put('assembling-machine-1', X - 2.5, Y + 28.5).set_recipe('${recipe}')
  put('substation', X - 3, Y + 32) put('electric-energy-interface', X - 6, Y + 32)
  return n`;

test('3 pipes at the end of a line of over 450 belts are reported, the healthy line is not; no desync', async (t) => {
  await truth(`${clean}
    local tiles = {} for x = ${X - 10}, ${X + 63} do for y = ${Y - 45}, ${Y + 44} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end
    s.set_tiles(tiles) return true`);
  const n = await truth(line(Y + 4, 'iron-gear-wheel', true));
  assert.ok(n > 450, String(n));
  await truth(line(Y - 40, 'electronic-circuit', false));
  await sleep(6000);
  const ms: number[] = [], raw = p.bridge.raw.bind(p.bridge);
  p.bridge.raw = async (...a) => { const t0 = performance.now(); try { return await raw(...a); } finally { ms.push(performance.now() - t0); } };
  let ends = await beltEnds(p.bridge, p.name);
  for (let i = 0; i < 9; i++) ends = await beltEnds(p.bridge, p.name);
  p.bridge.raw = raw;
  t.diagnostic(`${ms.length} reads for 10 looks, the longest ${Math.max(...ms).toFixed(1)} ms`);
  const here = (at: { x: number; y: number }, y: number) => at.x === X + 0.5 && at.y === y + 28.5;
  const bad = ends.find((e) => here(e.tail[0]!, Y + 4)), good = ends.find((e) => here(e.tail[0]!, Y - 40));
  t.diagnostic(JSON.stringify({ ...bad, tail: bad?.tail.slice(0, 3) }));
  assert.deepEqual([bad?.whole, bad?.dead, good?.whole, good?.dead], [false, true, false, true], 'both ends are read, the lines not to their start');
  assert.equal(good!.takers.find((x) => x.name === 'assembling-machine-1')!.waiting, true, 'its machine waits for cable');
  const jams = judge([bad!, good!]);
  assert.equal(jams.length, 1, JSON.stringify(jams));
  assert.deepEqual([jams[0]!.foreign, jams[0]!.waiting.map((x) => x.name), jams[0]!.at], [['pipe'], ['assembling-machine-1'], { x: X + 0.5, y: Y + 32.5 }]);
  assert.equal(jams[0]!.more?.length, 1, JSON.stringify(jams[0]!.more));
  assert.ok(jams[0]!.sources.some((x) => x.from === 'iron-chest'), JSON.stringify(jams[0]!.sources));

  const before = (await p.self()).tick;
  await truth('game.force_crc() return true');
  await sleep(CRC_MS);
  const lines = logs.flatMap((f, i) => fs.readFileSync(f).subarray(from[i]).toString('utf8').split('\n').filter((l) => /desync/i.test(l)));
  assert.deepEqual(lines.slice(0, 3), []);
  assert.equal(await truth('return P.connected'), true);
  assert.ok((await p.self()).tick > before + 600, 'the game did not go on');
});
