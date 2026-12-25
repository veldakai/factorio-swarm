// Live: five rows of 40 belts that end dead, one lane full of stone to the end, nine red circuit machines each that wait for plastic nobody
// sees coming. Told as a jam: the row with a full chest on it, and the one whose drain chest is full, both with the chest that lets it in and
// who fills it. Silent: a chest with room, a drain with room, plastic brought by another inserter. Then a full checksum. RCON only builds and checks.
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
const X = Math.floor(me.x) - 22, Y = Math.floor(me.y) - 28;
const clean = `local s = P.surface
  for _, e in ipairs(s.find_entities_filtered{area = {{${X - 6}, ${Y - 8}}, {${X + 52}, ${Y + 66}}}}) do if e.valid and e.type ~= 'character' then e.destroy() end end`;
after(async () => { await truth(`${clean} return true`).catch(() => {}); p.close(); rcon.close(); });

type Row = { chest?: 'full' | 'room'; drain?: 'full' | 'room'; plastic?: boolean; empty?: boolean };
/** Nothing moves: the inserters are burners without fuel. */
const row = (y: number, o: Row) => `local s, f, X, Y = P.surface, P.force, ${X}, ${y}
  local function put(name, x, y, dir) return assert(s.create_entity{name = name, position = {x, y}, direction = dir, force = f}, name) end
  local function hand(x, y, dx, dy)
    for _, d in ipairs{0, 4, 8, 12} do
      local i = put('burner-inserter', x, y, d)
      if math.abs(i.pickup_position.x - (x + dx)) < 0.3 and math.abs(i.pickup_position.y - (y + dy)) < 0.3 then return i end
      i.destroy()
    end
    error('no direction fits')
  end
  local function only(i, item) i.use_filters = true i.set_filter(1, item) end
  local function box(x, y, item, n) local c = put('iron-chest', x, y) if n > 0 then c.insert{name = item, count = n} end return c end
  local function fill(b, lane, item) local l = b.get_transport_line(lane) for at = l.line_length, 0, -0.05 do if l.can_insert_at(at) then l.insert_at(at, {name = item, count = 1}) end end end
  for i = 0, 39 do local b = put('transport-belt', X + i + 0.5, Y + 0.5, 4) fill(b, 1, 'electronic-circuit') fill(b, 2, 'stone') end
  f.recipes['advanced-circuit'].enabled = true
  for k = 0, 8 do
    local x = X + 38.5 - 4 * k
    hand(x, Y - 0.5, 0, 1)
    local m = put('assembling-machine-2', x, Y - 2.5) m.set_recipe('advanced-circuit')
    m.insert{name = 'electronic-circuit', count = 4} m.insert{name = 'copper-cable', count = 8}
    local i = hand(x, Y - 4.5, 0, -1)
    ${o.plastic ? "only(i, 'plastic-bar') box(x, Y - 5.5, 'plastic-bar', 0)" : "box(x, Y - 5.5, 'copper-cable', 50)"}
  end
  hand(X + 0.5, Y + 1.5, 0, 1) box(X + 0.5, Y + 2.5, 'stone', ${o.empty ? 0 : 50}) hand(X + 0.5, Y + 3.5, 0, 1)
  for i = 0, 1 do fill(put('transport-belt', X + i + 0.5, Y + 4.5, 4), 1, 'stone') end
  ${o.chest ? `hand(X + 39.5, Y + 1.5, 0, -1) box(X + 39.5, Y + 2.5, 'stone', ${o.chest === 'full' ? 5000 : 10})` : ''}
  ${o.drain ? `only(hand(X + 40.5, Y + 0.5, -1, 0), 'stone') box(X + 41.5, Y + 0.5, 'stone', ${o.drain === 'full' ? 5000 : 10})` : ''}
  for _, x in ipairs{10, 27, 44} do put('substation', X + x, Y + 5) end
  put('electric-energy-interface', X + 14, Y + 5)
  return true`;

test('a lane packed with stone nobody takes is a jam with its source; room in a chest or plastic from elsewhere keeps it silent; no desync', async (t) => {
  await truth(`${clean}
    local tiles = {} for x = ${X - 6}, ${X + 51} do for y = ${Y - 8}, ${Y + 65} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end
    s.set_tiles(tiles) return true`);
  const rows: Row[] = [{ chest: 'full' }, { chest: 'room' }, { drain: 'full', empty: true }, { drain: 'room' }, { plastic: true }];
  const yOf = (n: number) => Y + n * 14;
  for (const [n, o] of rows.entries()) await truth(row(yOf(n), o));
  await sleep(6000);
  const ms: number[] = [], raw = p.bridge.raw.bind(p.bridge);
  p.bridge.raw = async (...a) => { const t0 = performance.now(); try { return await raw(...a); } finally { ms.push(performance.now() - t0); } };
  let ends = await beltEnds(p.bridge, p.name);
  for (let i = 0; i < 19; i++) ends = await beltEnds(p.bridge, p.name);
  p.bridge.raw = raw;
  t.diagnostic(`${ms.length} reads for 20 looks, the longest ${Math.max(...ms).toFixed(1)} ms`);
  const at = (n: number) => ends.find((e) => e.tail[0]!.x === X + 39.5 && e.tail[0]!.y === yOf(n) + 0.5);
  t.diagnostic(JSON.stringify({ ...at(0), tail: at(0)?.tail.slice(0, 2), more: [], takers: at(0)?.takers.slice(0, 3) }));
  rows.forEach((_, n) => assert.equal(at(n)?.takers.filter((x) => x.name === 'assembling-machine-2' && x.waiting && x.lacks?.join() === 'plastic-bar').length, 9, `row ${n}: ${JSON.stringify(at(n)?.takers[0])}`));
  const jams = judge(ends);
  assert.deepEqual(jams.map((j) => j.at.y).sort((a, b) => a - b), [yOf(0) + 0.5, yOf(2) + 0.5], JSON.stringify(jams.map((j) => j.at)));
  for (const j of jams) {
    assert.deepEqual([j.foreign, j.drain], [['stone'], { at: { x: X + 39.5, y: j.at.y }, tiles: 30 }]);
    const y = j.at.y - 0.5;
    assert.deepEqual(j.sources.map((s) => [s.x, s.y, s.from, s.filtered]), [[X + 0.5, y + 1.5, 'iron-chest', false]]);
    assert.deepEqual(j.sources[0]!.fed!.map((s) => [s.x, s.y, s.from, s.at, s.items, s.filtered]), [[X + 0.5, y + 3.5, 'transport-belt', { x: X + 0.5, y: y + 4.5 }, ['stone'], false]]);
  }
  assert.ok(Math.max(...ms) <= 30, `a read took ${Math.max(...ms)} ms`);

  const before = (await p.self()).tick;
  await truth('game.force_crc() return true');
  await sleep(CRC_MS);
  const lines = logs.flatMap((f, i) => fs.readFileSync(f).subarray(from[i]).toString('utf8').split('\n').filter((l) => /desync/i.test(l)));
  assert.deepEqual(lines.slice(0, 3), []);
  assert.equal(await truth('return P.connected'), true);
  assert.ok((await p.self()).tick > before + 600, 'the game did not go on');
});
