// Live: a laser_strike that is stopped at 8 standing lasers, with the power gone (as on 2026-12-25, when robots then brought 65 lasers one by one
// into the fire): by an order, by a hit on the body (alarm), and by the death of its process. The next agent, with its own board object, clears the
// ghosts by the note on the team board, and the chest keeps its lasers. Every stop on ground of its own; RCON for fixture and truth. About 5 minutes.
import '../../../rig/src/live-guard.ts';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, env } from '../../../rig/test/live/fixture.ts';
import { SOUTH, strikeGround } from '../../../rig/test/live/strike-fixture.ts';
import { Cancelled } from '../../../rig/src/cancel.ts';
import { readLosses } from '../../../rig/src/losses.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { forgetNests } from '../../../rig/src/threats.ts';
import { Board } from '../../src/board.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { laserStrikeTool, sweepWith } from '../../src/laser-strike-tool.ts';
import { callTool } from '../../src/loop.ts';
import { noteLosses } from '../../src/losses.ts';
import { useNests } from '../../src/losses-nests.ts';
import { strikeSweep } from '../../src/strike-note.ts';

const { p, rcon, truth } = await connect(), looks = new Looks(p), hands = noBoardHands(Object.assign(p, { looks }) as any);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const name = `stop-${Date.now() % 1e6}`, AIM = { x: 14, y: 0 }, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strike-stop-'));
const logs = [path.join(path.dirname(env.sock), 'factorio-current.log'), env.serverLog], from = logs.map((f) => fs.statSync(f).size);
const home = await truth('return {surface = P.surface.name, x = P.position.x, y = P.position.y}');
let child: ReturnType<typeof spawn> | undefined;
after(async () => {
  child?.kill('SIGKILL');
  await p.releaseAll().catch(() => {});
  await truth(`P.teleport({${home.x}, ${home.y}}, '${home.surface}') if game.surfaces['${name}'] then game.delete_surface('${name}') end return true`).catch(() => {});
  p.close(); rcon.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
/** ghosts: of the strike's box and pole lines, east of the base; base: those of poles of the base that biters felled, which are none of ours. chests: lasers in both chests; flying: in the robots. */
type Count = { up: number; ghosts: number; base: number; /** Ghosts of stone walls, which somebody else drew. */ walls: number; chests: number; flying: number };
const count = (): Promise<Count> => truth(`local s, n, b, c, f, w = P.surface, 0, 0, 0, 0, 0
  for _, g in ipairs(s.find_entities_filtered{type = 'entity-ghost'}) do if g.ghost_name == 'stone-wall' then w = w + 1 elseif g.position.x > -45 then n = n + 1 else b = b + 1 end end
  for _, q in ipairs(s.find_entities_filtered{type = 'logistic-container'}) do c = c + q.get_item_count('laser-turret') end
  for _, r in ipairs(s.find_entities_filtered{type = 'construction-robot'}) do f = f + r.get_item_count('laser-turret') end
  return {up = s.count_entities_filtered{name = 'laser-turret'}, ghosts = n, base = b, walls = w, chests = c, flying = f}`);

type Way = { why: RegExp; start(board: string): Promise<{ stop(): Promise<void>; ended: Promise<unknown> }> };
const inProcess = (stop: (ctl: AbortController) => Promise<void>): Way['start'] => async (board) => {
  useNests(looks.memory, new Board(board), 'kit');
  const ctl = new AbortController();
  const ended = callTool(laserStrikeTool(undefined), hands, { action: 'strike', ...AIM, dry_run: false }, { limitMs: 360_000, signals: [ctl.signal] }).then((r) => r.result);
  return { stop: () => stop(ctl), ended };
};
const WAYS: Record<string, Way> = {
  'an order': { why: /takeover/, start: inProcess(async (ctl) => ctl.abort(new Cancelled('takeover'))) },
  'a hit on the body': { why: /alarm/, start: inProcess(async () => { await truth("P.character.damage(30, 'enemy') return true"); }) },
  'the death of the process': { why: /SIGKILL/, start: async (board) => {
    child = spawn(process.execPath, [path.join(import.meta.dirname, 'strike-child.ts'), board, String(AIM.x), String(AIM.y)], { env: process.env, stdio: ['ignore', 'inherit', 'inherit'] });
    const ended = new Promise((r) => child!.once('exit', (code, signal) => r({ code, signal })));
    return { stop: async () => { child!.kill('SIGKILL'); }, ended };
  } },
};

for (const [what, way] of Object.entries(WAYS)) test(`stopped by ${what} at 8 lasers, the power gone: the next agent clears the ghosts, the chest keeps its lasers`, { timeout: 240_000 }, async () => {
  forgetNests(p.bridge, () => true);
  await strikeGround(truth, name, SOUTH, { robots: 100, lasers: 60 });
  await p.until(() => p.self(), (s) => s.surface === name, 10_000);
  const board = path.join(dir, what.replaceAll(' ', '-')), call = await way.start(board);
  let c = await count(), over: unknown;
  void call.ended.then((r) => { over = r; });
  for (const end = Date.now() + 120_000; c.up < 8; c = await count()) { assert.ok(!over && Date.now() < end, `never 8 lasers: ${JSON.stringify({ c, over })}`); await sleep(100); }
  // The worms stay and shell the block; their biters would go on to the base and eat the chests, which is another matter.
  await truth("local s = P.surface s.find_entities_filtered{name = 'electric-energy-interface'}[1].destroy() for _, e in ipairs(s.find_entities_filtered{type = {'unit', 'unit-spawner'}, force = 'enemy'}) do e.destroy() end return true");
  // Somebody else has two ghosts of a wall in the block: beside its middle and in a corner.
  const [note] = await new Board(board).strikes('test', (b) => b.list.map((n) => ({ ...n }))), { left_top: a, right_bottom: b } = note!.box;
  const free: { x: number; y: number }[] = [], clear = (l: { x: number; y: number }[], x: number, y: number, by: number) => l.every((q) => Math.abs(q.x - x) >= by || Math.abs(q.y - y) >= by);
  for (let x = Math.ceil(a.x) + 0.5; x < b.x; x++) for (let y = Math.ceil(a.y) + 0.5; y < b.y; y++) if (clear(note!.lasers, x, y, 1.5) && clear([...note!.poles, ...note!.ways], x, y, 1)) free.push({ x, y });
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, off = (q: { x: number; y: number }) => Math.hypot(q.x - mid.x, q.y - mid.y);
  free.sort((p, q) => off(p) - off(q));
  for (const q of [free[0]!, free.at(-1)!]) await truth(`assert(P.surface.create_entity{name = 'entity-ghost', inner_name = 'stone-wall', position = {${q.x}, ${q.y}}, force = P.force}) return true`);
  await call.stop();
  assert.match(JSON.stringify(await call.ended), way.why);
  const stopped = Date.now(), at = await count();
  assert.ok(at.ghosts > 0, 'nothing was left to clear: the test shows nothing');
  const juno = new Board(board);
  assert.equal(juno.strikesNoted(), true);
  if (/process/.test(what)) await p.releaseAll(); // the dead process had its hand on this client's mouse; an agent that starts lets go
  const step = strikeSweep({ agent: 'juno', board: juno, tick: async () => (await p.self()).tick, sweep: sweepWith(hands), failed: (e) => console.log('# failed', e) });
  const track: string[] = [];
  let going = true;
  const sampler = (async () => { while (going) { const n = await count(); track.push(`${Math.round((Date.now() - stopped) / 1000)}s ${n.up}up ${n.ghosts}g ${n.chests}+${n.flying}`); await sleep(1000); } })();
  const line = await step(), took = Math.round((Date.now() - stopped) / 100) / 10;
  going = false;
  await sampler;
  const cleared = await count();
  console.log(`# lasers up, ghosts, in chests + in robots: ${track.join(', ')}`);
  console.log(`# ${what}: stopped with ${JSON.stringify(at)}, after ${took} s ${JSON.stringify(cleared)}: ${line}`);
  assert.equal(juno.strikesNoted(), false, 'nothing is left to clear');
  assert.deepEqual([cleared.ghosts, cleared.walls], [0, 2], 'the ghosts of the strike are gone, those of the wall stay');
  assert.equal((await p.view()).render_mode, 'game');
  const seen: Count[] = [];
  for (let i = 0; i < 6; i++) { await sleep(5000); seen.push(await count()); }
  console.log(`# the 30 s after: ${JSON.stringify(seen)}`);
  assert.ok(seen.every((s) => s.ghosts === 0 && s.chests >= cleared.chests), 'the robots take no more lasers');
  if (cleared.up) {
    looks.memory.remember('placed', 'roboport@-50,0', { name: 'roboport', position: { x: -50, y: 0 } }, { tick: 1, wall: 0 }); // the base juno knows
    // One of the lasers that stand falls later: the loss, as the game's alert shows it, has its ghost cleared as well.
    await truth("P.surface.find_entities_filtered{name = 'laser-turret'}[1].die('enemy') return true");
    const { value: lost } = await p.until(() => readLosses(p.bridge, p.name, []), (r) => r.lost.some((l) => l.name === 'laser-turret'), 5000);
    await juno.losses('juno', (book) => noteLosses(book, { ...lost, lost: lost.lost.filter((l) => l.name === 'laser-turret') }, looks.memory));
    assert.equal(juno.strikesNoted(), true);
    await step();
    await sleep(3000);
    const again = await count();
    console.log(`# after one more fell: ${JSON.stringify(again)}`);
    assert.deepEqual([again.ghosts, again.walls, juno.strikesNoted()], [0, 2, false]);
  }
  const end = seen.at(-1)!;
  assert.ok(at.up + at.chests + at.flying - end.up - end.chests - end.flying <= 6, 'what the fire took after the stop');
});

test('no desync, by a full checksum', async () => {
  await truth('game.force_crc() return true');
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(500)) assert.deepEqual(logs.flatMap((f, i) => fs.readFileSync(f).subarray(from[i]).toString('utf8').split('\n').filter((l) => /desync/i.test(l))).slice(0, 3), []);
  assert.equal((await p.self()).surface, name);
});
