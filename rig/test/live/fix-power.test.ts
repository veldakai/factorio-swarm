// Live: fix_power on the case of a real game: a working plant, a line of small poles with one gap of 7.62 tiles, a drill without power 108
// tiles away. One call names the gap, puts one pole in it and the drill works. Then the boiler is empty and the coal is in the bag.
// The scene is built over RCON on ground the fixture levels (grass, one ore field), so no seed matters. Ground truth over RCON.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect } from './fixture.ts';
import { fixPower, type FixHands } from '../../src/routines/fix-power.ts';
import { Looks } from '../../src/looks.ts';
import { tick as readTick } from '../../src/senses.ts';
import { Board } from '../../../agent/src/board.ts';
import { guardTools } from '../../../agent/src/board-tools.ts';
import { guardHands } from '../../../agent/src/hands-guard.ts';
import { callTool } from '../../../agent/src/loop.ts';
import { Ownership } from '../../../agent/src/ownership.ts';
import { defaultTools } from '../../../agent/src/tools.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); });
const looks = new Looks(p);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixpower-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
/** The tool as an agent calls it: through the board's guard and the guarded hands. */
const byTool = async () => {
  const board = new Board(dir), own = new Ownership(dir, p.name);
  const hands = guardHands(Object.assign(p, { looks }) as never, { board, agent: p.name, own, mode: 'norm', tick: () => readTick(p.bridge) });
  const c = await callTool(guardTools(defaultTools({ interrupted: async () => false }), board, p.name).get('fix_power')!, hands, { name: DRILL.name, ...DRILL.position }, { limitMs: 180_000 });
  return { r: c.result as any, own };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const [OX, OY] = [-32, 36]; // the real coordinates, moved so that the scene lies around the origin
const X = (x: number) => x + OX, Y = (y: number) => y + OY;
const LINE = [[-13.5, -57.5], [-13.5, -54.5], [-7.5, -51.5], [-1.5, -48.5], [4.5, -45.5], /* the gap */ [11.5, -42.5], [17.5, -39.5], [23.5, -36.5], [29.5, -33.5], [35.5, -30.5], [41.5, -27.5], [47.5, -24.5], [53.5, -21.5], [59.5, -18.5], [65.5, -15.5], [71.5, -12.5], [77.5, -14.5], [81.5, -14.5]];
const DRILL = { name: 'electric-mining-drill', position: { x: X(79.5), y: Y(-12.5) } };
const BOILER = { x: X(-16.5), y: Y(-58) };

await truth('return 1').catch(() => truth('return 1')); // the first command on a fresh server answers with the achievements warning
await truth(`local s = P.surface s.request_to_generate_chunks({0, 0}, 4) s.force_generate_chunk_requests() return true`);
await truth(`
  local s, f = P.surface, P.force
  local area = {{${X(-26)}, ${Y(-70)}}, {${X(92)}, ${Y(0)}}}
  P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
  for _, e in ipairs(s.find_entities_filtered{area = area}) do if e.valid and e.type ~= 'character' then e.destroy() end end
  local t = {}
  for x = ${X(-26)}, ${X(92)} do for y = ${Y(-70)}, ${Y(0)} do t[#t+1] = {name = 'grass-1', position = {x, y}} end end
  s.set_tiles(t)
  for x = 0, 4 do for y = 0, 4 do s.create_entity{name = 'iron-ore', position = {${DRILL.position.x - 2} + x, ${DRILL.position.y - 2} + y}, amount = 5000} end end
  local function mk(name, x, y, dir) local e = s.create_entity{name = name, position = {x, y}, direction = dir or defines.direction.north, force = f} if not e then error('cannot create ' .. name .. ' at ' .. x .. ',' .. y) end return e end
  local b = mk('boiler', ${BOILER.x}, ${BOILER.y}) b.insert{name = 'coal', count = 20}
  mk('infinity-pipe', ${BOILER.x - 2}, ${BOILER.y + 0.5}).set_infinity_pipe_filter{name = 'water', percentage = 1, mode = 'at-least'}
  mk('steam-engine', ${X(-16.5)}, ${Y(-61.5)})
  for _, q in ipairs(helpers.json_to_table('${JSON.stringify(LINE)}')) do mk('small-electric-pole', q[1] + ${OX}, q[2] + ${OY}) end
  mk('electric-mining-drill', ${DRILL.position.x}, ${DRILL.position.y}, defines.direction.south)
  mk('iron-chest', ${DRILL.position.x}, ${DRILL.position.y + 2}) -- room for the ore: a drill that is full does not read working
  f.chart(s, area)
  P.teleport({${DRILL.position.x - 6}, ${DRILL.position.y + 4}})
  P.insert{name = 'small-electric-pole', count = 3}
  return true`);
await sleep(4000);

const now = () => truth(`local s = P.surface
  local d = s.find_entities_filtered{name = 'electric-mining-drill', position = {${DRILL.position.x}, ${DRILL.position.y}}, radius = 1}[1]
  local b = s.find_entities_filtered{name = 'boiler', position = {${BOILER.x}, ${BOILER.y}}, radius = 1}[1]
  local e = s.find_entities_filtered{name = 'steam-engine', radius = 200, position = {0, 0}}[1]
  local name = function(v) for k, x in pairs(defines.entity_status) do if x == v then return k end end end
  return {drill = name(d.status), engine = name(e.status), coal = b.get_fuel_inventory().get_item_count('coal'), poles = s.count_entities_filtered{name = 'small-electric-pole'}, bag = P.get_main_inventory().get_item_count('coal'), joined = d.electric_network_id == e.electric_network_id}`);
const fix = () => fixPower(Object.assign(p, {}) as unknown as FixHands, { machine: DRILL, map: (area) => looks.map(area, { refresh: true }) });

test('a gap of 7.62 tiles: one call puts one pole in it and the drill works (seconds measured)', async () => {
  const before = await now();
  assert.deepEqual([before.drill, before.joined, before.poles], ['no_power', false, LINE.length], JSON.stringify(before));
  const r = await fix();
  const truthNow = await now();
  console.log(`  ${JSON.stringify(r)}\n  truth ${JSON.stringify(truthNow)} before ${JSON.stringify(before)}`);
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.cause, /^the pole line is broken: .* 7\.62 tiles apart/);
  assert.equal(r.placed.length, 1);
  assert.ok(Math.hypot(r.placed[0].position.x - X(8), r.placed[0].position.y - Y(-44)) < 1, JSON.stringify(r.placed));
  assert.deepEqual([truthNow.drill, truthNow.joined, truthNow.poles], ['working', true, LINE.length + 1]);
});

test('an empty boiler with coal in the bag: one call of the tool fuels it and the drill works (seconds measured)', async () => {
  await truth(`local s = P.surface
    local b = s.find_entities_filtered{name = 'boiler', position = {${BOILER.x}, ${BOILER.y}}, radius = 1}[1]
    b.get_fuel_inventory().clear() b.burner.remaining_burning_fuel = 0
    b.clear_fluid_inside() s.find_entities_filtered{name = 'steam-engine', radius = 200, position = {0, 0}}[1].clear_fluid_inside() -- the steam left over; the water comes back
    P.insert{name = 'coal', count = 30} return true`);
  let t = await now();
  for (let i = 0; i < 60 && t.drill !== 'no_power'; i++) { await sleep(500); t = await now(); }
  assert.equal(t.drill, 'no_power', JSON.stringify(t));
  const { r } = await byTool();
  const truthNow = await now();
  console.log(`  ${JSON.stringify(r)}\n  truth ${JSON.stringify(truthNow)} before ${JSON.stringify(t)}`);
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.cause, /^the boiler at .* has no fuel$/);
  assert.equal(r.placed, undefined);
  assert.deepEqual([truthNow.drill, truthNow.bag, truthNow.poles], ['working', 10, LINE.length + 1]);
});

test('the tool mends the gap too: the pole is recorded as the agent\'s own and remembered', async () => {
  await truth(`local s = P.surface local e = s.find_entities_filtered{name = 'small-electric-pole', position = {${X(8)}, ${Y(-44)}}, radius = 2}[1] e.destroy() return true`);
  let t = await now();
  for (let i = 0; i < 60 && t.drill !== 'no_power'; i++) { await sleep(500); t = await now(); }
  const { r, own } = await byTool();
  const truthNow = await now();
  console.log(`  ${JSON.stringify(r)}\n  truth ${JSON.stringify(truthNow)}`);
  assert.ok(r.ok && r.placed.length === 1, JSON.stringify(r));
  assert.deepEqual([truthNow.drill, truthNow.poles], ['working', LINE.length + 1]);
  const pole = await truth(`return P.surface.find_entities_filtered{name = 'small-electric-pole', position = {${X(8)}, ${Y(-44)}}, radius = 2}[1].position`);
  assert.ok(own.owns('small-electric-pole', pole) && looks.memory.keys('placed').length === 1, JSON.stringify(pole));
});
