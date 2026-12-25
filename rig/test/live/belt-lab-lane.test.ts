// Live: a dead-end lab belt with space science packs at its last tile and military packs held behind them, two labs
// (the second fed from the first) that hold two space packs and no military, under a research that needs no space.
// Silent without a research and with satisfied labs; a jam at the labs otherwise; the drain it names clears it.
// A full checksum after each read. RCON only builds and checks.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { arena, connect, env } from './fixture.ts';
import { beltEnds, judge, packJam } from '../../src/belt-junk.ts';

const SPACE = 'space-science-pack', MIL = 'military-science-pack', RESEARCH = 'stronger-explosives-2';
const { p, rcon, truth } = await connect();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const logs = [path.join(path.dirname(env.sock), 'factorio-current.log'), env.serverLog];
const from = logs.map((f) => fs.statSync(f).size);

const me = await arena(truth);
const X = Math.floor(me.x) - 4, Y = Math.floor(me.y) - 10;
const clean = `local s = P.surface
  for _, e in ipairs(s.find_entities_filtered{area = {{${X - 8}, ${Y - 6}}, {${X + 18}, ${Y + 8}}}}) do if e.valid and e.type ~= 'character' then e.destroy() end end`;
after(async () => { await truth(`${clean} P.force.cancel_current_research() return true`).catch(() => {}); p.close(); rcon.close(); });

const research = () => truth(`local f = P.force f.cancel_current_research()
  local t = f.technologies['${RESEARCH}'] for _, x in pairs(t.prerequisites) do x.researched = true end
  return f.add_research(t)`);
const labs = `local l = P.surface.find_entities_filtered{type = 'lab', area = {{${X - 2}, ${Y}}, {${X + 10}, ${Y + 8}}}}`;
const military = (n: number) => truth(`${labs} for _, x in ipairs(l) do local inv = x.get_inventory(defines.inventory.lab_input)
  inv.remove{name = '${MIL}', count = 100} if ${n} > 0 then inv.insert{name = '${MIL}', count = ${n}} end end return true`);

const rebuild = () => truth(`${labs} for _, x in ipairs(l) do local at = x.position x.destroy()
  local n = P.surface.create_entity{name = 'lab', position = at, force = P.force}
  for name, c in pairs{['automation-science-pack'] = 3, ['logistic-science-pack'] = 3, ['${SPACE}'] = 2} do n.insert{name = name, count = c} end end return true`);

async function read() {
  await sleep(2000);
  const jams = judge(await beltEnds(p.bridge, p.name));
  await truth('game.force_crc() return true');
  await sleep(3000);
  return jams;
}

test('space packs before military ones at waiting labs: a jam only when labs wait for it, and the drain cures it; no desync', async (t) => {
  await truth(`${clean}
    local s, f, X, Y = P.surface, P.force, ${X}, ${Y}
    f.cancel_current_research()
    local tiles = {} for x = X - 8, X + 18 do for y = Y - 6, Y + 8 do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end
    s.set_tiles(tiles)
    local function put(name, x, y, dir) return assert(s.create_entity{name = name, position = {x, y}, direction = dir, force = f}, name) end
    for k = 0, 10 do
      local b = put('transport-belt', X + k + 0.5, Y + 0.5, defines.direction.west)
      local l = b.get_transport_line(1)
      for at = 0, l.line_length, 0.25 do if l.can_insert_at(at) then l.insert_at(at, {name = k == 0 and '${SPACE}' or '${MIL}', count = 1}) end end
    end
    for _, x in ipairs{X + 0.5, X + 6.5} do
      local lab = put('lab', x, Y + 3.5)
      for n, c in pairs{['automation-science-pack'] = 3, ['logistic-science-pack'] = 3, ['${SPACE}'] = 2} do lab.insert{name = n, count = c} end
    end
    local function hand(name, x, y, px, py)
      for _, d in ipairs{0, 4, 8, 12} do
        local i = put(name, x, y, d)
        if math.abs(i.pickup_position.x - px) < 0.3 and math.abs(i.pickup_position.y - py) < 0.3 then return i end
        i.destroy()
      end
      error('no direction fits ' .. name)
    end
    hand('fast-inserter', X + 0.5, Y + 1.5, X + 0.5, Y + 0.5)
    hand('long-handed-inserter', X + 3.5, Y + 3.5, X + 1.5, Y + 3.5)
    put('electric-energy-interface', X + 13, Y + 3)
    for _, x in ipairs{-4, 3, 10} do put('substation', X + x, Y + 6) end
    return true`);
  await sleep(1500);
  assert.deepEqual(await read(), [], 'no research: nothing is judged at labs');
  await research();
  const jams = await read();
  t.diagnostic(JSON.stringify(jams));
  assert.equal(jams.length, 1, JSON.stringify(jams));
  const j = jams[0]!;
  assert.deepEqual([j.foreign, j.at], [[SPACE], { x: X + 0.5, y: Y + 0.5 }]);
  assert.deepEqual(j.waiting.map((w) => [w.name, w.x, w.lacks, w.takes, w.spare]), [['lab', X + 0.5, [MIL], [MIL], []]]);
  assert.ok(packJam(j));
  await military(3);
  assert.deepEqual(await read(), [], 'research running, every lab satisfied: the packs wait on the belt');
  await rebuild(); // a lab keeps working on the pack it opened: new ones stand for the military pack again
  const again = await read();
  assert.equal(again.length, 1);

  // the drain as told: a filtered inserter into a chest at the end of the belt
  await truth(`local s, f = P.surface, P.force
    for _, d in ipairs{0, 4, 8, 12} do
      local i = s.create_entity{name = 'fast-inserter', position = {${X - 0.5}, ${Y + 0.5}}, direction = d, force = f}
      if math.abs(i.pickup_position.x - ${X + 0.5}) < 0.3 then i.use_filters = true i.set_filter(1, '${SPACE}') break end
      i.destroy()
    end
    s.create_entity{name = 'iron-chest', position = {${X - 1.5}, ${Y + 0.5}}, force = f}
    return true`);
  await sleep(6000);
  assert.deepEqual(await read(), []);
  const got = await truth(`${labs} local n = 0 for _, x in ipairs(l) do n = n + x.get_inventory(defines.inventory.lab_input).get_item_count('${MIL}') end return n`);
  assert.ok(got > 0, 'military packs reach the labs again');

  const lines = logs.flatMap((f, i) => fs.readFileSync(f).subarray(from[i]).toString('utf8').split('\n').filter((l) => /desync/i.test(l)));
  assert.deepEqual(lines.slice(0, 3), []);
  assert.equal(await truth('return P.connected'), true);
});
