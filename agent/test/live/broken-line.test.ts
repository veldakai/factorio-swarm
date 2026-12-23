// Live: biters break belts and a pipe far from the agent (RCON, so the alerts are raised); it is called, crafts what its bag lacks, walks
// there and mends the line, with no model. The turret beside stays for the rebuild job. Env as rig/test/live/fixture.ts.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { readLosses } from '../../../rig/src/losses.ts';
import { tick } from '../../../rig/src/senses.ts';
import { Board } from '../../src/board.ts';
import { lossTracker } from '../../src/losses.ts';
import { HIT_MS } from '../../src/rebuild.ts';
import { CALL_QUIET_MS, CALL_RESTS_MS, lineMender, STANDS_MS } from '../../src/losses-line.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { calls, say, ScriptedModel } from '../../src/model.ts';
import { connectPlayer, executeRun } from '../../src/run.ts';

const ctx = await connect();
const { p, truth } = ctx;
const looks = new Looks(p);
const hands = noBoardHands(Object.assign(p, { looks }) as never);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'line-live-'));
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const settle = (ms = 1000) => new Promise((r) => setTimeout(r, ms));
const FAR = 70;

test('broken belts and pipes 70 tiles away: called, crafted, walked, mended; then a line that cannot be made is named and said in chat once', async (t) => {
  const home = await arena(truth, { x: 0, y: 24 });
  const o = { x: Math.floor(home.x), y: Math.floor(home.y) }, f = { x: o.x + FAR, y: o.y };
  const area = `{{${o.x - 20}, ${o.y - 20}}, {${f.x + 20}, ${o.y + 20}}}`;
  const things = [...[0, 1, 2, 3, 4, 5].map((i) => `{name = 'transport-belt', position = {${f.x + i + 0.5}, ${f.y + 0.5}}, direction = defines.direction.east}`),
    ...[0, 1, 2].map((i) => `{name = 'pipe', position = {${f.x + i + 0.5}, ${f.y + 3.5}}}`), `{name = 'gun-turret', position = {${f.x + 3}, ${f.y - 3}}}`, `{name = 'stone-furnace', position = {${f.x + 9}, ${f.y}}}`];
  await truth(`local s = P.surface
    P.force.chart(s, ${area}) P.force.technologies['automation'].researched = true P.force.technologies['steam-power'].researched = true
    for _, e in ipairs(s.find_entities_filtered{area = ${area}}) do if e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = ${o.x - 20}, ${f.x + 20} do for y = ${o.y - 20}, ${o.y + 20} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    for _, e in ipairs({${things.join(', ')}}) do e.force = P.force s.create_entity(e) end
    P.insert{name = 'iron-plate', count = 8}
    return true`);
  await settle(1500);
  looks.memory.remember('at', 'furnace', { name: 'stone-furnace', type: 'furnace', position: { x: f.x + 9, y: f.y } }, { tick: await tick(p.bridge), wall: Date.now() });

  let ahead = 0;
  const now = () => Date.now() + ahead, board = new Board(dir, { now });
  const said: string[] = [], done: unknown[] = [];
  const mender = lineMender({ board, agent: p.name, hands, say: async (l) => { said.push(l); await hands.chat(l); }, fresh: () => tracker.fresh(), done: (r) => done.push(r) });
  const tracker = lossTracker({ board, agent: p.name, memory: looks.memory, read: (l) => readLosses(p.bridge, p.name, l), now, judge: (b) => mender.judge(b) });
  const stand = async () => board.standing(p.name, { ...(await p.self()).position, alive: true });
  /** Two belts, two pipes (or one) and the turret fall. */
  const fall = (list: string) => truth(`local s = P.surface for _, q in ipairs({${list}}) do for _, e in ipairs(s.find_entities_filtered{position = q, force = P.force}) do if e.type ~= 'entity-ghost' then e.die('enemy') end end end return true`);
  await tracker.fresh(); // alerts of an earlier run of this test, up to 30 s old
  await board.losses(p.name, (b) => { for (const l of b.list) l.done = true; });
  ahead += 60_000;
  await fall(`{${f.x + 2.5}, ${f.y + 0.5}}, {${f.x + 3.5}, ${f.y + 0.5}}, {${f.x + 1.5}, ${f.y + 3.5}}, {${f.x + 3}, ${f.y - 3}}`);
  await settle(1500);
  await stand(); await tracker.fresh();
  assert.equal(mender.called(), false, 'not while it is hot');
  ahead += CALL_QUIET_MS + 1000;
  await stand(); await tracker.fresh();
  assert.equal(mender.called(), true);
  const early = await mender.step(); // the alerts are on the game's clock, which `ahead` does not move
  t.diagnostic(early ?? 'nothing');
  assert.match(early!, /still under attack: .* was hit \d+ s ago\. Nothing was built/);
  await settle(HIT_MS + 1000);
  ahead += CALL_RESTS_MS[0]!;
  await stand(); await tracker.fresh();
  assert.equal(mender.called(), true);
  const from = Date.now(), line = await mender.step();
  t.diagnostic(`${Math.round((Date.now() - from) / 1000)} s: ${line} ${JSON.stringify(done)}`);
  assert.match(line!, /have just mended it/);
  await settle();
  const count = () => truth(`local s = P.surface local r = {} for _, n in ipairs({'transport-belt', 'pipe', 'gun-turret'}) do r[#r + 1] = s.count_entities_filtered{name = n, area = ${area}, force = P.force} end
    r[#r + 1] = s.count_entities_filtered{name = 'transport-belt', direction = defines.direction.east, area = ${area}} return r`);
  assert.deepEqual(await count(), [6, 3, 0, 6]);
  assert.deepEqual((await board.losses(p.name, (b) => b.list.filter((l) => !l.done))).map((l) => l.name), ['gun-turret']);

  // nothing in the bag to make it from: nobody walks, the chat hears it once
  await truth('P.get_main_inventory().clear() return true');
  await p.walkTo({ x: o.x + 2, y: o.y + 6 }, 2);
  await fall(`{${f.x + 2.5}, ${f.y + 0.5}}`);
  await settle(1500);
  await stand(); await tracker.fresh();
  await settle(HIT_MS + 1000);
  ahead += STANDS_MS;
  await stand(); await tracker.fresh();
  const at = (await p.self()).position, second = await mender.step();
  t.diagnostic(second ?? 'nothing');
  assert.match(second!, /still open: 1 transport-belt .*the parts are missing; missing 1 transport-belt/);
  const then = (await p.self()).position;
  assert.ok(Math.hypot(at.x - then.x, at.y - then.y) < 1, 'nobody walked');
  assert.deepEqual(said, [`Broken by biters and still not mended after 3 minutes: 1 transport belt at [gps=${Math.round(f.x + 2.5)},${Math.round(f.y + 0.5)}].`]);
  await stand(); await tracker.fresh(); await mender.step();
  assert.equal(said.length, 1);

  // a chest on the way that it once looked into holds them: fetched there
  const chest = { name: 'iron-chest', position: { x: o.x + 12.5, y: o.y + 6.5 } };
  await truth(`P.surface.create_entity{name = 'iron-chest', position = {${chest.position.x}, ${chest.position.y}}, force = P.force}.insert{name = 'transport-belt', count = 30} return true`);
  await settle(1500);
  assert.ok((await looks.at(chest, { refresh: true })).ok);
  ahead += CALL_RESTS_MS[1]!;
  await stand(); await tracker.fresh();
  const third = await mender.step();
  t.diagnostic(third ?? 'nothing');
  assert.match(third!, /have just mended it/);
  await settle();
  assert.deepEqual(await count(), [6, 3, 0, 6]);
  assert.equal(await truth(`return P.surface.find_entity('iron-chest', {${chest.position.x}, ${chest.position.y}}).get_item_count('transport-belt')`), 29);
});

test('a run with a scripted model, waiting under its goal: the wait ends, the belts are mended, the model hears it and looks', async (t) => {
  const home = await arena(truth, { x: 0, y: 24 });
  const o = { x: Math.floor(home.x), y: Math.floor(home.y) }, area = `{{${o.x - 20}, ${o.y - 20}}, {${o.x + 20}, ${o.y + 20}}}`;
  await truth(`local s = P.surface for _, e in ipairs(s.find_entities_filtered{area = ${area}}) do if e.type ~= 'character' then e.destroy() end end
    for i = 0, 5 do s.create_entity{name = 'transport-belt', position = {${o.x + 6.5} + i, ${o.y + 4.5}}, direction = defines.direction.east, force = P.force} end
    P.insert{name = 'iron-plate', count = 20} return true`);
  const seen: string[] = [];
  const fall = async () => { await settle(3000); await truth(`for _, x in ipairs({${o.x + 8.5}, ${o.x + 9.5}}) do P.surface.find_entities_filtered{name = 'transport-belt', position = {x, ${o.y + 4.5}}}[1].die('enemy') end return true`); };
  let fell = 0;
  // the attack notice ends the first wait; the model waits on until it hears of the belts, then looks
  const heard = (q: { messages: unknown[] }) => JSON.stringify(q.messages).includes('Biters had broken');
  let waits = 0, looked = false;
  const turn = (q: { messages: unknown[] }) => {
    if (!waits) { fell = Date.now(); void fall(); }
    if (!heard(q) && waits++ < 6) return calls([['wait_until', { until: 'seconds', what: '', where: '', count: 0, max_seconds: 100 }]]);
    seen.push(JSON.stringify(looked ? q.messages.slice(-3) : q.messages));
    if (looked) return say('done');
    looked = true;
    return calls([['look_around', { limit: 10, refresh: true }]]);
  };
  const model = new ScriptedModel(Array.from({ length: 9 }, () => turn as never));
  const lines = await executeRun({ agent: p.name, goal: 'Wait.', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 9, stay: true } as never, {
    model, run: 'line', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 's.json'), lockFile: path.join(dir, 'l.lock'), board: new Board(path.join(dir, 'run')),
    connect: () => connectPlayer(p.name, process.env.FSWARM_SOCK) });
  t.diagnostic(`${Math.round((Date.now() - fell) / 1000)} s in all; ${lines.join(' | ').slice(0, 300)}`);
  t.diagnostic(seen[0]!.slice(-1200));
  assert.match(seen[0]!, /Biters had broken 2 transport-belt .*have just mended it/);
  assert.equal(await truth(`return P.surface.count_entities_filtered{name = 'transport-belt', direction = defines.direction.east, area = ${area}}`), 6);
  assert.match(seen[1]!, /transport-belt/, 'the look works on');
});
