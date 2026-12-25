// Live: biters destroy two underground pipes of a crude line. The agent looks at the map, the line is named with the refinery that stands still
// for it, it is called, mends the line, and the text goes. Then a pipe is missing with no ghost, found from the refinery alone. Last, the read
// on a base of 4000 pipes and belts, timed. Env as rig/test/live/fixture.ts.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { LINE_CUTS, MAX_STEPS, readCuts, SHORT_OF } from '../../../rig/src/line-cuts.ts';
import { GHOST_GAPS, MAX_GHOSTS } from '../../../rig/src/ghost-gaps.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { readLosses } from '../../../rig/src/losses.ts';
import { query, tick } from '../../../rig/src/senses.ts';
import { Board } from '../../src/board.ts';
import { cutLines } from '../../src/cut-line.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { AGAIN_MS, cutHandsOf, cutLook, LOOK_MS, namesCuts } from '../../src/line-cuts.ts';
import { lossTracker } from '../../src/losses.ts';
import { CALL_QUIET_MS, lineMender } from '../../src/losses-line.ts';
import { HIT_MS } from '../../src/rebuild.ts';
import { lookAt, ToolRegistry } from '../../src/tools.ts';

const ctx = await connect();
const { p, truth } = ctx;
const looks = new Looks(p);
const hands = noBoardHands(Object.assign(p, { looks }) as never);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuts-live-'));
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const settle = (ms = 1000) => new Promise((r) => setTimeout(r, ms));
let o = { x: 0, y: 0 };

/** Bare grass, everything researched, nothing of an earlier run. */
async function ground(half: number): Promise<void> {
  const home = await arena(truth, { x: 0, y: 24 });
  o = { x: Math.floor(home.x), y: Math.floor(home.y) };
  const area = `{{${o.x - half}, ${o.y - half}}, {${o.x + half}, ${o.y + half}}}`;
  await truth(`local s = P.surface P.force.research_all_technologies() P.force.chart(s, {{${o.x - 224}, ${o.y - 224}}, {${o.x + 224}, ${o.y + 224}}})
    for _, e in ipairs(s.find_entities_filtered{area = ${area}}) do if e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = ${o.x - half}, ${o.x + half} do for y = ${o.y - half}, ${o.y + half} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    P.get_main_inventory().clear() P.insert{name = 'pipe', count = 5} P.insert{name = 'pipe-to-ground', count = 5} return true`);
  await settle(1500);
}

test('two underground pipes of the crude line are destroyed: named with the refinery behind, mended, and the text goes', { timeout: 240_000 }, async (t) => {
  await ground(90);
  const put = (name: string, x: number, y: number, more = '') => `{name = '${name}', position = {${o.x + x}, ${o.y + y}}${more}}`;
  const row = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => put('pipe', from + i + 0.5, 0.5));
  await truth(`local s = P.surface for _, e in ipairs({${[put('infinity-pipe', 20.5, 0.5), ...row(21, 37), put('pipe-to-ground', 38.5, 0.5, ', direction = 12'), put('pipe-to-ground', 47.5, 0.5, ', direction = 4'), put('pipe-to-ground', 48.5, 0.5, ', direction = 12'), put('pipe-to-ground', 57.5, 0.5, ', direction = 4'), ...row(58, 66),
    put('oil-refinery', 65.5, -2.5), put('electric-energy-interface', 72, -8), put('substation', 71, 0), put('radar', 75.5, 5.5)].join(', ')}}) do e.force = P.force
      local n = s.create_entity(e) if e.name == 'infinity-pipe' then n.set_infinity_pipe_filter{name = 'crude-oil', percentage = 1} elseif e.name == 'oil-refinery' then n.set_recipe('basic-oil-processing') end end return true`);
  const plant = { x: o.x + 65.5, y: o.y - 2.5 }, one = (name: string) => `P.surface.find_entities_filtered{name = '${name}', position = {${o.x + 38}, ${o.y}}, radius = 60, limit = 1}[1]`;
  const crude = () => truth(`return ${one('oil-refinery')}.get_fluid_count('crude-oil')`) as Promise<number>;
  /** What was still in the pipes behind the cut is used up, and the refinery's own tanks are empty. */
  const dry = async () => {
    await truth(`P.surface.find_entities_filtered{name = 'pipe', position = {${o.x + 66.5}, ${o.y + 0.5}}}[1].clear_fluid_segment_fluid(1) return true`);
    for (let i = 0; i < 40; i++) {
      await truth(`local r = ${one('oil-refinery')} for i = 1, r.fluids_count do r.clear_fluid(i) end return true`);
      if (await truth(`return ${one('oil-refinery')}.status == defines.entity_status.fluid_ingredient_shortage`)) return;
      await settle(500);
    }
    assert.fail('the refinery did not run dry');
  };
  await settle(4000);
  assert.ok(await crude() > 0 || await truth(`return ${one('oil-refinery')}.status == defines.entity_status.working`), 'the crude reaches the refinery');

  let ahead = 0;
  const now = () => Date.now() + ahead, board = new Board(dir, { now }), errors: string[] = [], done: { ok: boolean }[] = [];
  const mender = lineMender({ board, agent: p.name, hands, say: async () => {}, fresh: () => tracker.fresh(), done: (r) => done.push(r) });
  const tracker = lossTracker({ board, agent: p.name, memory: looks.memory, read: (l) => readLosses(p.bridge, p.name, l), now, judge: (b) => mender.judge(b) });
  const cuts = cutLook({ agent: p.name, board, memory: looks.memory, hands: cutHandsOf(p as never), now, trouble: () => false, failed: (e) => errors.push(e) });
  const stand = async () => board.standing(p.name, { ...(await p.self()).position, alive: true });
  const text = () => board.losses(p.name, (b) => cutLines(b.list, b.now));
  const told = () => board.events('message').map((m) => String(m.text));
  await tracker.fresh(); // alerts of an earlier run, up to 30 s old
  await board.losses(p.name, (b) => { for (const l of b.list) l.done = true; });
  ahead += 60_000;

  await truth(`for _, x in ipairs({47.5, 48.5}) do for _, e in ipairs(P.surface.find_entities_filtered{position = {${o.x} + x, ${o.y + 0.5}}, force = P.force}) do if e.type ~= 'entity-ghost' then e.die('enemy') end end end return true`);
  await dry();
  await stand(); await tracker.fresh();
  let from = Date.now();
  await cuts.step();
  // the same when the agent still stands there from an earlier run
  for (let i = 0; i < 12 && !told().length; i++) { await settle(3000); ahead += 10_000; from = Date.now(); await cuts.step(); }
  t.diagnostic(`the look with its map: ${Date.now() - from} ms; ${JSON.stringify(told())}`);
  assert.deepEqual(errors, []);
  const named = new RegExp(`^Pipe line cut at ${Math.round(o.x + 47.5)}, ${Math.round(o.y + 0.5)} \\(2 pipe-to-ground gone\\): 1 oil-refinery at ${Math.round(plant.x)}, ${Math.round(plant.y)} stands still without crude-oil`);
  assert.match((await text())[0]!, named);
  assert.match(told()[0]!, named);
  assert.equal((await p.self()).opened, 'none', 'the map is closed again');
  ahead += CALL_QUIET_MS + 1000;
  await settle(HIT_MS + 1000); // the alerts are on the game's clock, which ahead does not move
  await stand(); await tracker.fresh();
  assert.equal(mender.called(), true);
  const line = await mender.step();
  t.diagnostic(line ?? 'nothing');
  assert.match(line!, named);
  assert.match(line!, /have just mended it/);
  assert.deepEqual(await text(), []);
  await settle(3000);
  assert.ok(await crude() > 0 || await truth(`return ${one('oil-refinery')}.status == defines.entity_status.working`), 'the crude runs again');

  // one pipe is gone, no alert and no ghost: the agent only sees the refinery stand still
  await truth(`P.surface.find_entities_filtered{name = 'pipe', position = {${o.x + 60.5}, ${o.y + 0.5}}}[1].destroy() return true`);
  await dry();
  ahead += AGAIN_MS;
  assert.ok((await p.walkTo({ x: o.x + 63, y: o.y + 3 }, 1)).ok);
  const tool = namesCuts(new ToolRegistry().add(lookAt), { board, agent: p.name }).get('look_at')!;
  const seen = () => tool.run(hands, { name: 'oil-refinery', ...plant, refresh: true });
  const before = await seen();
  assert.equal(before.status, 'fluid_ingredient_shortage', JSON.stringify(before));
  assert.equal(before.cut_line, undefined);
  // the client lists the alerts of the first cut for 30 s, and with them close by the agent does not open the map: it asks again, as in play
  for (let i = 0; i < 12 && !(await text()).length; i++) { ahead += 10_000; await cuts.step(); await settle(3000); }
  assert.deepEqual(errors, []);
  const known = await seen();
  t.diagnostic(String(known.cut_line));
  assert.match(String(known.cut_line), new RegExp(`^Pipe line cut at ${Math.round(o.x + 60.5)}, ${Math.round(o.y + 0.5)} \\(1 pipe gone\\): 1 oil-refinery`));
  ahead += CALL_QUIET_MS + 1000;
  await stand(); await tracker.fresh();
  assert.match((await mender.step())!, /have just mended it/);
  ahead += LOOK_MS;
  await cuts.step();
  assert.deepEqual(await text(), []);
  await settle(3000);
  assert.ok(await crude() > 0 || await truth(`return ${one('oil-refinery')}.status == defines.entity_status.working`), 'and again');
  assert.deepEqual(done.map((d) => d.ok), [true, true]);

  // destroyed again, and no alert was read: a new board, as after a restart. The agent knows some buildings there, all is working as far as it saw
  await truth(`for _, x in ipairs({47.5, 48.5}) do for _, e in ipairs(P.surface.find_entities_filtered{position = {${o.x} + x, ${o.y + 0.5}}, force = P.force}) do if e.type ~= 'entity-ghost' then e.die('enemy') end end end return true`);
  await settle(HIT_MS + 3000);
  const dir2 = path.join(dir, 'restarted'), board2 = new Board(dir2, { now }), memory = new Looks(p).memory, t0 = await tick(p.bridge);
  for (const x of [58.5, 60.5, 62.5]) memory.remember('at', String(x), { name: 'pipe', type: 'pipe', position: { x: o.x + x, y: o.y + 0.5 } }, { tick: t0, wall: Date.now() });
  const failed: string[] = [], over = cutLook({ agent: p.name, board: board2, memory, hands: cutHandsOf(p as never), now, trouble: () => false, failed: (e) => failed.push(e) });
  for (let i = 0; i < 12 && !board2.events('message').length; i++) { ahead += 10_000; from = Date.now(); await over.step(); await settle(3000); }
  assert.deepEqual(failed, []);
  const unseen = await board2.losses(p.name, (b) => ({ lines: cutLines(b.list, b.now), list: b.list.map((l) => [l.name, l.x - o.x, l.direction]) }));
  t.diagnostic(JSON.stringify(unseen));
  assert.match(String(unseen.lines[0]), /^Pipe line cut at .* \(2 pipe-to-ground gone\)/);
  assert.doesNotMatch(String(unseen.lines[0]), /cannot get rid of crude-oil/, 'a refinery full of its own product does not wait for the crude line');
  assert.deepEqual(unseen.list.sort((a, b) => Number(a[1]) - Number(b[1])), [['pipe-to-ground', 47.5, 4], ['pipe-to-ground', 48.5, 12]]);
  await crc();
});

/** The server compares its state with the client's: a read that wrote something would part them. */
async function crc(): Promise<void> {
  const log = process.env.FSWARM_SERVER_LOG!, was = fs.statSync(log).size;
  await truth('game.force_crc() return true');
  await settle(4000);
  const a = await tick(p.bridge);
  await settle(1000);
  assert.ok(await tick(p.bridge) > a, 'the client plays on');
  assert.equal(await truth('return P.connected'), true);
  assert.doesNotMatch(fs.readFileSync(log, 'utf8').slice(was), /desync|left the game/i);
}

test('on a base of 4000 pipes and belts one read takes under 10 ms', { timeout: 120_000 }, async (t) => {
  await ground(70);
  // two lines that wind along their own rows, one tile apart
  assert.deepEqual(await truth(`local s, F = P.surface, P.force local ox, oy = ${o.x - 60}, ${o.y}
    for r = 0, 21 do local e = r % 2 == 0 for x = 0, 89 do
      s.create_entity{name = 'pipe', force = F, position = {ox + x + 0.5, oy - 60 + r * 2 + 0.5}}
      s.create_entity{name = 'transport-belt', force = F, position = {ox + x + 0.5, oy + r * 2 + 0.5}, direction = (e and x == 89 or not e and x == 0) and 8 or e and 4 or 12}
    end if r < 21 then
      s.create_entity{name = 'pipe', force = F, position = {ox + (e and 89 or 0) + 0.5, oy - 60 + r * 2 + 1.5}}
      s.create_entity{name = 'transport-belt', force = F, position = {ox + (e and 89 or 0) + 0.5, oy + r * 2 + 1.5}, direction = 8}
    end end
    for _, y in ipairs({-39.5, 20.5}) do for _, e in ipairs(s.find_entities_filtered{position = {${o.x - 29.5}, ${o.y} + y}, force = F}) do e.die('enemy') end end
    return {s.count_entities_filtered{type = 'pipe', force = F, position = P.position, radius = 200}, s.count_entities_filtered{type = 'transport-belt', force = F, position = P.position, radius = 200}}`), [2000, 2000]);
  await settle(1500);
  const box = { left_top: { x: o.x - 192, y: o.y - 192 }, right_bottom: { x: o.x + 192, y: o.y + 192 } };
  const spots = [{ name: 'pipe', kind: 'pipe', x: o.x - 29.5, y: o.y - 39.5 }, { name: 'transport-belt', kind: 'transport-belt', x: o.x - 29.5, y: o.y + 20.5 }];
  const r = await readCuts(p.bridge, p.name, { box, spots, starts: [] });
  assert.deepEqual(r.cuts.map((c) => c.line).sort(), ['belt', 'pipe']);
  const timed = async (args: object) => {
    const n = 20, from = Date.now(); // twenty in one call: the bridge itself waits for a tick
    await query(p.bridge, `local function f() ${LINE_CUTS}\nend local r for i = 1, ${n} do r = f() end return r`, { player: p.name, box, short: SHORT_OF, steps: MAX_STEPS, spots, starts: [], ...args });
    return (Date.now() - from) / n;
  };
  const all = [await timed({}), await timed({}), await timed({})], none = await timed({ spots: [] });
  const from = Date.now();
  await query(p.bridge, `local function f() ${GHOST_GAPS}\nend local r for i = 1, 20 do r = f() end return r`, { player: p.name, box, limit: MAX_GHOSTS });
  const ghosts = (Date.now() - from) / 20;
  t.diagnostic(`one read: ${all.join(', ')} ms for ${r.steps} pieces followed; with no reason ${none} ms; the ghosts of the box ${ghosts} ms; load ${os.loadavg()[0]!.toFixed(1)}`);
  assert.ok(Math.min(...all) + ghosts < 10, `${all.join(', ')} + ${ghosts}`);
  await crc();
});
