// Live: the production statistics window. A small running line (two chests of plates, an assembling machine making gears, an
// output chest) with a known rate is built over RCON; the look's numbers must match the server's flow statistics and the gears
// that really arrived in the chest, the rate check must go unknown, not done, done as the line runs, and the window must be
// closed afterwards. RCON is for the fixture and the ground truth only.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { connect, arena, env } from './fixture.ts';
import { Looks } from '../../src/looks.ts';
import { FRAMES, type Frame } from '../../src/production.ts';
import { evaluate, type Charter } from '../../../agent/src/goals.ts';
import { defaultTools } from '../../../agent/src/tools.ts';

const ctx = await connect();
const { p, truth } = ctx;
for (let i = 0; i < 4; i++) { if ((await ctx.rcon.lua('rcon.print(1)')).trim() === '1') break; await new Promise((r) => setTimeout(r, 500)); } // the first RCON command on a fresh server can be lost
const looks = new Looks(p);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const home = await arena(truth);
const cx = Math.floor(home.x), cy = Math.floor(home.y);
const AREA = `{{${cx - 2}, ${cy - 2}}, {${cx + 14}, ${cy + 14}}}`;
const cleanAll = () => truth(`
  for _, e in ipairs(P.surface.find_entities_filtered{area = ${AREA}, name = {'fast-inserter', 'assembling-machine-2', 'iron-chest', 'wooden-chest', 'small-electric-pole', 'electric-energy-interface'}}) do e.destroy() end return true`);
after(async () => { await cleanAll(); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });

/** Server truth: the force's flow statistics for a frame, per minute. */
const serverRate = (item: string, frame: Frame): Promise<{ made: number; used: number }> => truth(`
  local st = P.force.get_item_production_statistics(P.surface)
  local i = defines.flow_precision_index.${FRAMES[frame].index}
  return {made = st.get_flow_count{name = '${item}', category = 'input', precision_index = i}, used = st.get_flow_count{name = '${item}', category = 'output', precision_index = i}}`);
const gearsInChest = (): Promise<number> => truth(`return P.surface.find_entity('iron-chest', {${cx + 8.5}, ${cy + 5.5}}).get_item_count('iron-gear-wheel')`);
const near = (got: number, want: number, rel = 0.15, abs = 2) => Math.abs(got - want) <= Math.max(abs, want * rel);

/** Clears the statistics and builds the line, without power: nothing runs. */
async function buildLine(): Promise<void> {
  await cleanAll();
  await truth(`
    local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, type = {'tree', 'simple-entity'}}) do e.destroy() end
    for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, type = 'resource'}) do e.destroy() end
    local function make(name, x, y, dir)
      local e = s.create_entity{name = name, position = {x, y}, force = P.force, direction = dir}
      if not e then error('cannot create ' .. name .. ' at ' .. x .. ',' .. y) end
      return e
    end
    local function inserter(x, y, drop_x)
      local e = make('fast-inserter', x, y, defines.direction.east)
      if math.abs(e.drop_position.x - drop_x) > 0.6 then e.direction = (e.direction + 8) % 16 end -- the inserter points at its pickup in some versions
      if math.abs(e.drop_position.x - drop_x) > 0.6 then error('inserter does not drop at ' .. drop_x) end
    end
    local am = make('assembling-machine-2', ${cx + 5.5}, ${cy + 5.5})
    am.set_recipe('iron-gear-wheel')
    for _, y in ipairs({${cy + 4.5}, ${cy + 5.5}}) do
      local c = make('iron-chest', ${cx + 2.5}, y)
      c.insert{name = 'iron-plate', count = 3000}
      inserter(${cx + 3.5}, y, ${cx + 4.5})
    end
    inserter(${cx + 7.5}, ${cy + 5.5}, ${cx + 8.5})
    make('iron-chest', ${cx + 8.5}, ${cy + 5.5})
    make('small-electric-pole', ${cx + 3.5}, ${cy + 3.5})
    make('small-electric-pole', ${cx + 7.5}, ${cy + 4.5})
    P.force.get_item_production_statistics(s).clear()
    return true`);
}
/** Gives the line power with an energy interface in reach of the first pole. */
const powerOn = () => truth(`
  local e = P.surface.create_entity{name = 'electric-energy-interface', position = {${cx + 2}, ${cy + 2}}, force = P.force}
  if not e then error('no interface') end
  e.electric_buffer_size = 1e9 e.power_production = 5e6 e.power_usage = 0 e.energy = 1e9 return true`);

const rateGoal = (perMinute: number, windowMinutes: number) => ({ kind: 'rate' as const, item: 'iron-gear-wheel', perMinute, windowMinutes });
const charterOf = (perMinute: number, windowMinutes: number): Charter =>
  ({ name: 'c', version: 1, text: 't', profile: {}, goals: [{ id: 'g', title: 'gears', kind: 'task', check: rateGoal(perMinute, windowMinutes) }] });
const verdict = async (perMinute: number, windowMinutes: number) => evaluate(charterOf(perMinute, windowMinutes), { memory: looks.memory, events: [], tick: (await p.self()).tick }).get('g')!;
const closedAfterwards = async () => {
  const s = await p.self();
  assert.equal(s.opened, 'none');
  assert.equal(s.cursor, null);
  assert.equal(s.mining.mining, false);
  assert.equal(s.walking.walking, false);
};
const landmarkClosed = async () => { // the game selects nothing under the mouse while a window covers the world: hover the output chest
  assert.equal((await p.self()).opened, 'none');
  const r = await looks.at({ name: 'iron-chest', position: { x: cx + 8.5, y: cy + 5.5 } }, { refresh: true });
  assert.ok(r.ok, 'a window still covers the game: ' + JSON.stringify(r));
};

await buildLine();
await sleep(500);
let lineStart = 0;

test('before anything was looked at the rate goal is unknown and names the look and the frame', async () => {
  const v = await verdict(45, 1);
  assert.equal(v.status, 'unknown');
  assert.equal(v.look, 'look_production 1m');
});

test('the line is built but has no power: the look shows no gears, the goal is not done, the window is closed', async () => {
  const r = await looks.production('1m', { refresh: true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.remembered, false);
  assert.deepEqual(r.value.rows, []);
  assert.deepEqual(Object.keys(r.value).sort(), ['frame', 'rows']);
  const v = await verdict(45, 1);
  assert.equal(v.status, 'not_done');
  assert.match(v.reason, /^0 of 45 iron-gear-wheel per minute over 1 minutes/);
  await closedAfterwards();
  await landmarkClosed();
});

test('power on, the line runs for a game minute: the 1m look matches the server and the gears in the chest', async () => {
  await powerOn();
  lineStart = (await p.self()).tick;
  await sleep(75_000);
  const r = await looks.production('1m', { refresh: true });
  assert.ok(r.ok, JSON.stringify(r));
  const minutes = ((await p.self()).tick - lineStart) / 3600;
  const gears = r.value.rows.find((x) => x.item === 'iron-gear-wheel')!;
  const plates = r.value.rows.find((x) => x.item === 'iron-plate')!;
  assert.ok(gears, 'no gear row: ' + JSON.stringify(r.value.rows));
  const srv = await serverRate('iron-gear-wheel', '1m');
  const srvPlate = await serverRate('iron-plate', '1m');
  assert.ok(near(gears.produced, srv.made), `gears made: look ${gears.produced}, server ${srv.made}`);
  assert.ok(near(plates.consumed, srvPlate.used), `plates used: look ${plates.consumed}, server ${srvPlate.used}`);
  assert.ok(near(plates.consumed, gears.produced * 2, 0.1, 3), 'two plates go into each gear');
  assert.equal(gears.consumed, 0);
  assert.equal(plates.produced, 0); // the chests hold the plates, nothing made them
  // a machine at 0.75 speed makes a gear in 0.5 / 0.75 s: 90 a minute at most; the inserters limit it a little
  assert.ok(gears.produced > 50 && gears.produced <= 91, `gears per minute ${gears.produced}`);
  // independent of the statistics: what really arrived in the chest, per game minute since power came on
  const inChest = await gearsInChest();
  assert.ok(near(inChest / minutes, gears.produced, 0.25, 6), `chest: ${inChest} gears in ${minutes.toFixed(2)} min = ${(inChest / minutes).toFixed(1)}/min, window ${gears.produced}`);
  console.log(`1m: window ${gears.produced} gears/min, server ${srv.made}; plates used ${plates.consumed} (server ${srvPlate.used}); chest ${(inChest / minutes).toFixed(1)}/min over ${minutes.toFixed(2)} min`);
  await closedAfterwards();
  await landmarkClosed();
});

test('the 10m and 1h frames show the same line averaged over a longer frame, each matching the server', async () => {
  for (const frame of ['10m', '1h'] as const) {
    const r = await looks.production(frame, { refresh: true });
    assert.ok(r.ok, JSON.stringify(r));
    const g = r.value.rows.find((x) => x.item === 'iron-gear-wheel')!;
    const srv = await serverRate('iron-gear-wheel', frame);
    assert.ok(near(g.produced, srv.made, 0.15, 1), `${frame}: look ${g.produced}, server ${srv.made}`);
    console.log(`${frame}: window ${g.produced} gears/min, server ${srv.made}`);
  }
  const m1 = await looks.production('1m');
  assert.ok(m1.ok && m1.remembered, 'a fresh look is remembered per frame');
  await closedAfterwards();
});

test('the rate goal is now done at 45 per minute, not done at 120 (above what the machine can make), and tools report it', async () => {
  const r = await looks.production('1m', { refresh: true });
  assert.ok(r.ok);
  assert.equal((await verdict(45, 1)).status, 'done');
  const high = await verdict(120, 1);
  assert.equal(high.status, 'not_done');
  // the tools: look_production and gap_report share the same memory
  const hands: any = new Proxy(p, { get: (t: any, k) => (k === 'looks' ? looks : t[k]) });
  const lp: any = await defaultTools().get('look_production')!.run(hands, { frame: '1m' });
  assert.equal(lp.ok, true);
  assert.ok(lp.produced_per_minute['iron-gear-wheel'] > 50);
  assert.ok(lp.consumed_per_minute['iron-plate'] > 100);
  const gap: any = await defaultTools().get('gap_report')!.run(hands, { item: 'iron-gear-wheel', per_minute: 120, window_minutes: 1 });
  assert.equal(gap.ok, true);
  assert.equal(gap.goals[0].on_target, false);
  assert.ok(Array.isArray(gap.goals[0].bottlenecks));
  const ok: any = await defaultTools().get('gap_report')!.run(hands, { item: 'iron-gear-wheel', per_minute: 45, window_minutes: 1 });
  assert.equal(ok.goals[0].on_target, true);
  await closedAfterwards();
});

test('the line stops (power off): after a fresh look the goal goes back to not done', async () => {
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{area = ${AREA}, name = 'electric-energy-interface'}) do e.destroy() end return true`);
  await sleep(70_000);
  const r = await looks.production('1m', { refresh: true });
  assert.ok(r.ok);
  const g = r.value.rows.find((x) => x.item === 'iron-gear-wheel');
  assert.ok(!g || g.produced < 5, 'gears still made: ' + JSON.stringify(g));
  assert.equal((await verdict(45, 1)).status, 'not_done');
  await closedAfterwards();
});

test('failure paths: a chat box that has the key, the map open, the window already open', async () => {
  // already open at the start: read and closed, not toggled shut by a second P
  await p.tap('production-statistics');
  await p.until(() => p.self(), (s) => s.opened === 'production', 1500);
  const a = await looks.production('1m', { refresh: true });
  assert.ok(a.ok, JSON.stringify(a));
  assert.equal((await p.self()).opened, 'none');
  // chat box open: P is typed into it; the look closes the box and opens the window
  await p.tap('confirm-gui'); // Return opens the chat box
  await sleep(300);
  const b = await looks.production('1m', { refresh: true });
  assert.ok(b.ok, JSON.stringify(b));
  assert.equal((await p.self()).opened, 'none');
  await landmarkClosed();
  // the map is open: the look leaves it first (a person closes the map to see the game)
  assert.ok((await p.openMap()).ok);
  const c = await looks.production('1m', { refresh: true });
  assert.ok(c.ok, JSON.stringify(c));
  assert.equal((await p.view()).render_mode, 'game');
  await closedAfterwards();
});

test('an item in hand and the character screen open are cleared first: nothing is built, the window is read and closed', async () => {
  await truth("local s = P.cursor_stack s.set_stack{name = 'iron-chest', count = 3} return true");
  await sleep(300);
  assert.ok((await p.openInventory()).ok);
  const before = await truth(`return #P.surface.find_entities_filtered{area = ${AREA}, name = 'iron-chest'}`);
  const r = await looks.production('1m', { refresh: true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal((await p.self()).opened, 'none');
  assert.equal((await p.self()).cursor, null);
  assert.equal(await truth(`return #P.surface.find_entities_filtered{area = ${AREA}, name = 'iron-chest'}`), before, 'a click built something');
  await truth("P.get_main_inventory().clear() return true");
});

test('the client is still in game and the server log has no desync line', async () => {
  assert.ok((await p.self()).tick > 0);
  const log = fs.readFileSync(env.serverLog, 'utf8');
  assert.ok(!/desync/i.test(log), 'desync line in the server log');
});
