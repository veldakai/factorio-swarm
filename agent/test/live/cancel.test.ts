// Live: a tool call stopped in the middle (agent/src/loop.ts callTool): a long walk, a gather, a setup_power, a chat line, and a routine that
// ignores its signal. Truth over RCON: the character stands still soon after the stop and nothing changes in the 5 s after the call returned.
// Seed-free: ore is looked for on the map, the lake is made by the fixture and taken away again. Run against your own server and client:
//   FSWARM_SOCK=runtime/clients/NAME/bridge.sock FSWARM_PLAYER=NAME FSWARM_RCON=127.0.0.1:PORT FSWARM_RCON_PASS=... FSWARM_LIVE=1 node --test agent/test/live/cancel.test.ts
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Cancelled, type StopReason } from '../../../rig/src/cancel.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { callTool, type ToolCall } from '../../src/loop.ts';
import { defaultTools, type Tool } from '../../src/tools.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ctx = await connect();
const { p, rcon, truth } = ctx;
let undo = async () => {};
after(async () => { await p.releaseAll().catch(() => {}); await undo().catch(() => {}); p.close(); rcon.close(); });
for (let i = 0; i < 3; i++) { try { await truth('return true'); break; } catch { await sleep(500); } } // the first RCON command on a fresh server can fail once
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any);
const tools = defaultTools();

type Body = { x: number; y: number; walking: boolean; mining: boolean; open: boolean; cursor: boolean; bag: number; queue: number; built: number };
const BODY = `local n = 0 for _, i in pairs(P.get_main_inventory().get_contents()) do n = n + i.count end
  return {x = P.position.x, y = P.position.y, walking = P.walking_state.walking, mining = P.mining_state.mining, open = P.opened_gui_type ~= defines.gui_type.none,
    cursor = P.cursor_stack.valid_for_read, bag = n, queue = P.crafting_queue_size, built = #P.surface.find_entities_filtered{force = P.force, position = P.position, radius = 100} }`;
const body = (): Promise<Body> => truth(BODY);

/** Runs the tool, stops it once `when` holds, and samples the body from the stop on. */
async function stopped(tool: Tool, input: Record<string, unknown>, when: () => Promise<boolean>, why: StopReason = 'takeover') {
  const ctl = new AbortController();
  const end: { call?: ToolCall } = {};
  const ended = () => end.call; // a function: the compiler cannot see that the callback fills it in
  const t0 = Date.now();
  const call = callTool(tool, hands, input, { limitMs: 120_000, signals: [ctl.signal] }).then((r) => { end.call = r; return Date.now(); });
  while (!ended() && !(await when())) { assert.ok(Date.now() - t0 < 60_000, 'the moment to stop never came'); await sleep(30); }
  const a = await body(); await sleep(50); let last = await body(); // the same sampling as after the stop: what it sees while the tool still runs
  const speed = Math.hypot(last.x - a.x, last.y - a.y), from = last;
  assert.ok(!ended(), 'it ended before the stop: ' + JSON.stringify(ended()));
  const at = Date.now();
  ctl.abort(new Cancelled(why));
  let moved = 0, samples = 0;
  while (!ended()) { samples++; const b = await body(); if (Math.hypot(b.x - last.x, b.y - last.y) > 0.01) moved = Date.now() - at; last = b; await sleep(15); }
  const returned = (await call) - at;
  const first = await body();
  const slid = Math.hypot(first.x - from.x, first.y - from.y);
  for (const until = Date.now() + 5000; Date.now() < until; await sleep(100)) assert.deepEqual(await body(), first, 'nothing changes after the call returned');
  console.log(`# ${tool.name}: ${speed.toFixed(2)} tiles in the sample before the stop; after it ${samples} samples, last move seen at ${moved} ms, ${slid.toFixed(2)} tiles in all, returned after ${returned} ms: ${JSON.stringify(ended()!.result).slice(0, 420)}`);
  assert.deepEqual([first.walking, first.mining, first.open, first.cursor], [false, false, false, false]);
  assert.equal((await p.self()).render_mode, 'game');
  return { speed, slid, moved, returned, result: ended()!.result, heeded: ended()!.heeded, body: first };
}
/** The hands still work: a short walk moves the character. */
async function usable() {
  const a = await body();
  for (const [dx, dy] of [[3, 0], [-3, 0], [0, 3], [0, -3]]) if ((await p.walkTo({ x: a.x + dx, y: a.y + dy }, 0.5, 6000)).ok) { const b = await body(); assert.ok(Math.hypot(b.x - a.x, b.y - a.y) > 1.5); return; }
  assert.fail('no walk works after the stop');
}

test('walk_to: stopped in a long walk, the character stands within 0.5 s and the result says where', async () => {
  const from = await arena(truth);
  const r = await stopped(tools.get('walk_to')!, { x: from.x + 120, y: from.y }, async () => { const b = await body(); return Math.hypot(b.x - from.x, b.y - from.y) > 8; });
  assert.ok(r.speed > 0.1, 'it was walking when it was stopped');
  assert.ok(r.moved <= 500, `moved until ${r.moved} ms`);
  assert.equal(r.result.interrupted, 'takeover');
  const at = r.result.position as { x: number; y: number };
  assert.ok(Math.hypot(at.x - r.body.x, at.y - r.body.y) < 1.5, 'the position in the result is where it stands');
  await usable();
});

test('gather: stopped while mining, it returns what it holds within 2 s', async () => {
  const ore = await truth(`local e = P.surface.find_entities_filtered{name = 'iron-ore', position = {0, 0}, radius = 400, limit = 1}[1] return e and e.position`);
  assert.ok(ore, 'iron ore on the map');
  await arena(truth, ore);
  await sleep(1500);
  const r = await stopped(tools.get('gather')!, { resource: 'iron-ore', count: 60 }, async () => (await body()).bag >= 3, 'chat');
  assert.ok(r.returned < 4000, String(r.returned));
  assert.deepEqual([r.result.ok, r.result.interrupted], [true, 'chat']);
  assert.ok(Math.abs((r.result.gathered as number) - r.body.bag) <= 1, `says ${r.result.gathered}, holds ${r.body.bag}`);
  await usable();
});

test('setup_power: stopped after the first piece, it says what stands; called again it finishes the plant', async (c) => {
  const home = await arena(truth);
  let O: { x: number; y: number } | undefined;
  for (const [dx, dy] of [[0, 45], [45, 0], [-45, 0], [0, -75], [70, 70], [-70, 70], [90, -40]]) {
    const x = Math.floor(home.x) + dx, y = Math.floor(home.y) + dy;
    if (await truth(`return #P.surface.find_tiles_filtered{area = {{${x - 20}, ${y - 30}}, {${x + 20}, ${y + 12}}}, collision_mask = 'player'} == 0 and P.surface.is_chunk_generated({${Math.floor(x / 32)}, ${Math.floor((y - 24) / 32)}}) and P.surface.is_chunk_generated({${Math.floor(x / 32)}, ${Math.floor((y + 8) / 32)}})`)) { O = { x, y }; break; }
  }
  if (!O) return c.skip('no water-free land for the fixture lake');
  const area = `{{${O.x - 20}, ${O.y - 30}}, {${O.x + 20}, ${O.y + 12}}}`, lake = `for x = ${O.x - 6}, ${O.x + 5} do for y = ${O.y}, ${O.y + 5} do`;
  const before = await truth(`local t = {} ${lake} t[#t+1] = {name = P.surface.get_tile(x, y).name, position = {x, y}} end end return t`);
  undo = async () => { await truth(`for _, e in ipairs(P.surface.find_entities_filtered{area = ${area}, force = P.force}) do if e.type ~= 'character' then e.destroy() end end P.surface.set_tiles(helpers.json_to_table([==[${JSON.stringify(before)}]==])) return true`); };
  const lab = { x: O.x - 4.5, y: O.y - 9.5 };
  await truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{area = ${area}, type = {'tree', 'simple-entity', 'container', 'cliff'}}) do e.destroy() end
    local t = {} ${lake} t[#t+1] = {name = 'water', position = {x, y}} end end s.set_tiles(t)
    P.teleport({${O.x + 0.5}, ${O.y - 5.5}}) s.create_entity{name = 'lab', position = {${lab.x}, ${lab.y}}, force = P.force}
    for n, k in pairs({['offshore-pump'] = 1, boiler = 1, ['steam-engine'] = 1, ['small-electric-pole'] = 10, coal = 20}) do P.insert{name = n, count = k} end return true`);
  await sleep(2500);
  const plant = () => truth(`return #P.surface.find_entities_filtered{area = ${area}, name = {'offshore-pump', 'boiler', 'steam-engine', 'small-electric-pole'}}`);
  const r = await stopped(tools.get('setup_power')!, { name: 'lab', ...lab }, async () => (await plant()) >= 1);
  assert.ok(r.returned < 4000, String(r.returned));
  assert.equal(r.result.interrupted, 'takeover');
  const n = await plant();
  assert.ok(n >= 1 && n < 4, `${n} pieces stand`);
  assert.equal((r.result.placed as unknown[]).length, n, 'every piece that stands is reported');
  const again = await callTool(tools.get('setup_power')!, hands, { name: 'lab', ...lab }, { limitMs: 200_000 });
  assert.equal(again.result.ok, true, JSON.stringify(again.result));
  assert.equal((again.result.standing as unknown[]).length, n);
});

test('chat: stopped with the line open, the line is closed and the walk keys work', async () => {
  await arena(truth);
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(new Cancelled('takeover')), 120);
  const before = (await p.heard()).length;
  const r = await callTool(tools.get('chat')!, hands, { text: 'never sent', places: [] }, { limitMs: 5000, signals: [ctl.signal] });
  assert.equal(r.result.interrupted, 'takeover', JSON.stringify(r));
  await sleep(500);
  assert.equal((await p.heard()).length, before, 'nothing was said');
  assert.deepEqual(await p.coveringWindows(), [], 'no menu open');
  await usable();
});

test('a routine that ignores its signal walks no further and presses nothing in the 5 s after it was given up', async () => {
  const from = await arena(truth);
  let on = true, tries = 0;
  const stubborn: Tool = { name: 'stubborn', description: 'test', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    async run(h) { while (on) { tries++; await h.walkTo({ x: from.x + 100, y: from.y }).catch(() => {}); await h.openMap().catch(() => {}); await h.craft('iron-gear-wheel', 1).catch(() => {}); await sleep(20); } return { ok: true }; } };
  try {
    const r = await stopped(stubborn, {}, async () => { const b = await body(); return Math.hypot(b.x - from.x, b.y - from.y) > 5; });
    assert.ok(r.speed > 0.1, 'it was walking when it was stopped');
    assert.equal(r.heeded, false);
    assert.ok(r.moved <= 500, `moved until ${r.moved} ms`);
    const k = tries; await sleep(300);
    assert.ok(tries > k, 'it was still trying');
  } finally { on = false; }
  await sleep(500);
  await usable();
});
