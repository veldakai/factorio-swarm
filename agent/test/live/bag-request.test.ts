// Live: robots keep the bag. The set comes by itself in a network of 10 robots and rests where the stock is small, it takes nothing away, a request
// is changed and ended by the tool, a call that lacks something gets it brought, a load taken on purpose stays, robots follow a walking player, and after a death the
// switch goes on again. The full checksum at the end shows that no read changed the client's game. RCON is for the fixture and the truth.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, env } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { ASK_ABOVE, BAG_SET, bagDuty, REST_BELOW, robotsBring } from '../../src/bag-duty.ts';
import { Board } from '../../src/board.ts';
import { guardHands, powerHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools, type ToolResult } from '../../src/tools.ts';

const { p, rcon, truth } = await connect();
// guarded hands and callTool, as in a run (agent/src/run.ts)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bag-')), looks = new Looks(p), tools = robotsBring(defaultTools());
const hands = guardHands(Object.assign(p, { looks }), { board: new Board(dir), agent: p.name, own: new Ownership(dir, p.name), mode: 'norm' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const logs = [path.join(path.dirname(env.sock), 'factorio-current.log'), env.serverLog], from = logs.map((f) => fs.statSync(f).size);
const desyncs = () => logs.flatMap((f, i) => fs.readFileSync(f).subarray(from[i]).toString('utf8').split('\n').filter((l) => /desync/i.test(l)));

const name = `bag-${Date.now() % 1e6}`, home = await truth('return {surface = P.surface.name, x = P.position.x, y = P.position.y}');
after(async () => {
  await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {});
  await truth(`local s = P.character and P.character.get_logistic_sections().sections[1] for i = 1, s and s.filters_count or 0 do s.clear_slot(i) end
    P.teleport({${home.x}, ${home.y}}, '${home.surface}') if game.surfaces['${name}'] then game.delete_surface('${name}') end return true`).catch(() => {});
  p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true });
});
/** What the network has; the rest of the set it never had. */
const STOCK: Record<string, number> = { 'medium-electric-pole': 200, inserter: 200, 'transport-belt': 800, pipe: 200, 'iron-plate': 800, 'repair-pack': 100, 'stone-brick': 100, concrete: 200 };
await truth(`P.opened = nil P.clear_cursor() P.force.research_all_technologies()
  local s = game.create_surface('${name}', {seed = 1, peaceful_mode = true})
  s.request_to_generate_chunks({0, 0}, 2) s.force_generate_chunk_requests()
  local box = {{-40, -40}, {40, 40}}
  for _, e in ipairs(s.find_entities_filtered{area = box}) do e.destroy() end
  local t = {} for x = -40, 39 do for y = -40, 39 do t[#t + 1] = {name = 'landfill', position = {x, y}} end end s.set_tiles(t)
  P.teleport({0, 6}, s) P.force.chart(s, box)
  P.get_main_inventory().clear() P.get_inventory(defines.inventory.character_trash).clear()
  local g = P.character.get_logistic_sections().sections[1] for i = 1, g.filters_count do g.clear_slot(i) end
  P.character.get_requester_point().enabled = false
  local f = P.force
  s.create_entity{name = 'electric-energy-interface', position = {-8, -10}, force = f} s.create_entity{name = 'substation', position = {-4, -8}, force = f}
  local port = s.create_entity{name = 'roboport', position = {0, -6}, force = f} port.energy = 1e8 port.insert{name = 'logistic-robot', count = 10}
  local c = s.create_entity{name = 'passive-provider-chest', position = {6.5, 0.5}, force = f}
  for n, k in pairs(helpers.json_to_table('${JSON.stringify(STOCK)}')) do c.insert{name = n, count = k} end
  s.create_entity{name = 'storage-chest', position = {8.5, 0.5}, force = f}
  s.create_entity{name = 'steel-chest', position = {3.5, 8.5}, force = f}.insert{name = 'transport-belt', count = 500} return true`);
await p.until(() => p.self(), (s) => s.surface === name, 10_000);
await sleep(1500); // the roboport has power

type State = { on: boolean; reqs: Record<string, [number, number | null]>; bag: Record<string, number>; trash: Record<string, number>; opened: boolean };
const state = async (): Promise<State> => {
  const r = await truth(`local c = P.character local o = {on = c.get_requester_point().enabled, reqs = {}, bag = {_ = 0}, trash = {_ = 0}, opened = P.opened_gui_type ~= defines.gui_type.none}
    for _, x in ipairs(c.get_logistic_sections().sections) do for i = 1, x.filters_count do local f = x.get_slot(i) if f.value then o.reqs[#o.reqs + 1] = {f.value.name, f.min, f.max or -1} end end end
    for _, x in ipairs(P.get_main_inventory().get_contents()) do o.bag[x.name] = x.count end
    for _, x in ipairs(P.get_inventory(defines.inventory.character_trash).get_contents()) do o.trash[x.name] = x.count end return o`);
  return { ...r, reqs: Object.fromEntries((Array.isArray(r.reqs) ? r.reqs : []).map(([n, a, b]: [string, number, number]) => [n, [a, b < 0 ? null : b]])) };
};
const until = (ok: (s: State) => boolean, ms: number) => p.until(state, ok, ms, 500);
const run = async (tool: string, input: Record<string, unknown>): Promise<ToolResult> => (await callTool(tools.get(tool)!, hands, input, { limitMs: 90_000 })).result as ToolResult;
/** Half of the robots are free again. */
const idle = async () => assert.ok((await p.until(() => truth('local n = P.surface.find_logistic_network_by_position(P.position, P.force) return n.available_logistic_robots * 2 >= n.all_logistic_robots'), (x) => x === true, 60_000, 500)).held);
const lacks: string[][] = [];
const step = bagDuty({ hands: powerHands(hands) as never, memory: looks.memory, tick: async () => (await p.self()).tick, lacks: async (l) => { lacks.push(l); }, trouble: () => false, failed: (e) => { throw e; } });

test('the set comes by itself, the bag fills with what the network has, and then the duty rests', async () => {
  assert.equal(await step(), undefined, 'the first look at a network changes nothing');
  const t0 = Date.now(), said: string[] = [];
  for (let i = 0; i < 8; i++) { await idle(); const r = await step(); if (!r) break; assert.ok(r.ok, r.line); if (!r.quiet) said.push(r.line); }
  console.log(`the set stood after ${Math.round((Date.now() - t0) / 1000)} s`);
  const s = await state();
  assert.deepEqual(s.reqs, Object.fromEntries(BAG_SET.filter((w) => STOCK[w.item]).map((w) => [w.item, [w.min, null]])));
  assert.deepEqual([s.on, s.opened, said.length], [true, false, 1]);
  const had = BAG_SET.filter((w) => STOCK[w.item]);
  const full = await until((x) => had.every((w) => (x.bag[w.item] ?? 0) >= w.min), 60_000);
  assert.ok(full.held, JSON.stringify(full.value.bag));
  assert.equal(await step(), undefined);
});

test('robots take nothing of a load away, whether the network has the item or not', async () => {
  await truth("P.insert{name = 'inserter', count = 150} P.insert{name = 'steel-plate', count = 1000} return true");
  await sleep(4000);
  const s = await state();
  assert.deepEqual([s.bag.inserter, s.bag['steel-plate'], s.trash], [155, 1000, { _: 0 }]);
});

test('below five times the least the item rests, and it is asked for again above eight times', async () => {
  const least = BAG_SET.find((w) => w.item === 'inserter')!.min;
  /** The step's outcome and the request with n inserters in the network. */
  const at = async (n: number) => {
    await truth(`for _, c in ipairs(P.surface.find_entities_filtered{name = {'passive-provider-chest', 'storage-chest'}}) do
      c.get_inventory(defines.inventory.chest).remove{name = 'inserter', count = 1000} if c.name == 'passive-provider-chest' then c.insert{name = 'inserter', count = ${n}} end end return true`);
    await sleep(500); await idle();
    const r = await step();
    return [!!r, (await state()).reqs.inserter];
  };
  assert.deepEqual(await at(REST_BELOW * least), [false, [5, null]]);
  assert.deepEqual(await at(REST_BELOW * least - 1), [true, undefined]);
  assert.deepEqual(await at(ASK_ABOVE * least), [false, undefined]);
  assert.deepEqual(await at(ASK_ABOVE * least + 1), [true, [5, null]]);
});

test('the tool changes a request and ends one; the duty does not bring back what was ended', async () => {
  const a = await run('bag_request', { item: 'pipe', count: 40, most: 60 });
  assert.ok(a.ok, JSON.stringify(a));
  assert.deepEqual((await state()).reqs.pipe, [40, 60]);
  assert.ok((await until((x) => (x.bag.pipe ?? 0) >= 40, 30_000)).held);
  await truth("P.insert{name = 'pipe', count = 100} return true");
  assert.ok((await until((x) => x.bag.pipe === 60 && !x.trash.pipe, 40_000)).held, 'its own most sends the surplus away');
  assert.ok((await run('bag_request', { item: 'pipe', count: 0, most: 0 })).ok);
  assert.equal((await state()).reqs.pipe, undefined);
  assert.equal(await step(), undefined);
  const look = await run('bag_request', { item: '', count: 0, most: 0 });
  assert.match(String(look.line), /5 inserter \(has 155, network \d+\)/);
});

test('a craft that lacks what the network has: robots bring it within the call, no request stays, the same call then works', async () => {
  await idle(); // with no robot free it only says how to ask
  const t0 = Date.now(), a = await run('craft', { recipe: 'stone-wall', count: 2 });
  console.log(`brought after ${Math.round((Date.now() - t0) / 1000)} s: ${a.reason}`);
  assert.match(String(a.reason), /^robots brought 10 stone-brick/);
  const s = await state();
  assert.deepEqual([s.bag['stone-brick'], s.reqs['stone-brick'], s.opened], [10, undefined, false]);
  assert.ok((await run('craft', { recipe: 'stone-wall', count: 2 })).ok);
});

test('asked for once: brought within the call, and no request stays', async () => {
  await idle();
  const r = await run('bag_request', { item: 'stone-brick', count: 10, most: 0 });
  assert.match(String(r.line), /^robots brought it/, JSON.stringify(r));
  const s = await state();
  assert.deepEqual([s.bag['stone-brick'], s.reqs['stone-brick'], s.opened], [10, undefined, false]);
});

test('a load taken on purpose stays in the bag', async () => {
  const r = await run('take_from', { name: 'steel-chest', x: 3.5, y: 8.5, item: 'transport-belt', count: 400, reason: '' });
  assert.ok(r.ok, JSON.stringify(r));
  await sleep(2000);
  const s = await state();
  assert.ok(s.bag['transport-belt']! >= 400, JSON.stringify(s.bag));
  assert.equal(s.trash['transport-belt'], undefined);
  assert.deepEqual(s.reqs['transport-belt'], [50, null]);
});

test('robots follow a player who walks inside the network', async () => {
  assert.ok((await run('bag_request', { item: 'concrete', count: 40, most: 80 })).ok);
  const walked = p.walkTo({ x: -20, y: 18 }, 1, 20_000);
  const r = await until((x) => (x.bag.concrete ?? 0) >= 40, 40_000);
  assert.ok((await walked).ok);
  assert.ok(r.held, JSON.stringify(r.value.bag));
});

test('after a death the requests stand and the switch is off: the duty puts it on and the bag fills again', async () => {
  const before = (await state()).reqs;
  await truth('P.character.die() return true');
  assert.ok((await p.until(() => truth('return P.character ~= nil'), (x) => x === true, 60_000, 500)).held);
  await truth(`P.teleport({0, 6}, '${name}') return true`);
  await sleep(1500);
  const s = await state();
  assert.deepEqual([s.on, s.reqs], [false, before]);
  assert.ok((await step())?.ok);
  assert.ok((await until((x) => x.on && (x.bag['medium-electric-pole'] ?? 0) >= 10, 40_000)).held);
});

test('no read changed the game of the client', async () => {
  await truth('game.force_crc() return true');
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(500)) assert.deepEqual(desyncs().slice(0, 3), []);
  await p.self();
});
