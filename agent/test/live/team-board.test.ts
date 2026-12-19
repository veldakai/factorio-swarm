// Live experiment: two scripted agents (no model calls) on one server, given overlapping work: both build a drill-and-furnace
// pair on the same ore patch. Ground truth comes from the server (RCON, tests only): who built what (last_user) and where.
//   A  board on          each builds in its own claimed area, nobody touches the other's entities, no refused call
//   B  board off         the same scripts collide
//   C  board on, a human area (protected claim with a chest in it) that both try to use anyway: refused, counted, untouched
//   D  board off, same human area: the scripts do touch it, so C proves something
// Needs: server dev-b (peaceful map: swarm server create dev-b --seed 4242 --map-gen-settings eval/maps/eval-gen.json
// --map-settings eval/maps/eval-settings.json --no-auto-pause) and clients b1, b2 on it (swarm client start b1 --server dev-b).
// Skips when they are not there. Env FSWARM_B_SERVER names another server.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Player } from '../../../rig/src/player.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Rcon } from '../../../rig/src/rcon.ts';
import { lockDir, takeLock } from '../../../rig/src/lock.ts';
import { runTask } from '../../src/loop.ts';
import { Budget } from '../../src/budget.ts';
import { ScriptedModel, calls, say, type ScriptStep, type ModelRequest } from '../../src/model.ts';
import { defaultTools, ToolRegistry, type Tool } from '../../src/tools.ts';
import { fileTracer } from '../../src/trace.ts';
import { Board } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const SERVER = process.env.FSWARM_B_SERVER ?? 'dev-b';
const infoFile = root + `runtime/servers/${SERVER}/server.json`;
const AGENTS = ['b1', 'b2'];
const have = fs.existsSync(infoFile) && AGENTS.every((n) => fs.existsSync(root + `runtime/clients/${n}/bridge.sock`));
const skip = have ? false : `needs server ${SERVER} and clients b1, b2 (see the header of this file)`;

type Res = Record<string, any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'team-board-'));
let rcon: Rcon;
const players: Record<string, Player> = {};
const logBefore = have && fs.existsSync(root + `runtime/servers/${SERVER}/server.out`) ? fs.statSync(root + `runtime/servers/${SERVER}/server.out`).size : 0;

/** Server-side Lua (ground truth and fixtures); S is the surface. The snippet returns a value, sent back as JSON. */
async function truth(lua: string): Promise<any> {
  for (let i = 0; ; i++) {
    const out = await rcon.lua(`local S = game.surfaces[1] rcon.print(helpers.table_to_json({(function() ${lua} end)()}))`);
    try { return JSON.parse(out)[0]; } catch { if (i >= 2) throw new Error('rcon: ' + out); await sleep(500); }
  }
}

after(async () => {
  if (!have) return;
  for (const p of Object.values(players)) { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); }
  rcon?.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---------- the place: an iron patch with room for three pairs side by side ----------
type Spot = { x: number; y: number };
let base: Spot = { x: 0, y: 0 };
const STEP = 7;
const rectFor = (i: number) => ({ x1: base.x + STEP * i - 3, y1: base.y - 5, x2: base.x + STEP * i + 3, y2: base.y + 3 });
const HUMAN = () => ({ x1: base.x - 3.5, y1: base.y - 6, x2: base.x + 3.5, y2: base.y + 4 });
const CHEST = () => ({ x: base.x - 2.5, y: base.y + 2.5 });
const HUMAN_FURNACE_SPOT = () => ({ x: base.x - 3, y: base.y - 2 }); // inside the human area, free of the pair and the chest
const BOX = () => `{{${base.x - 12}, ${base.y - 14}}, {${base.x + 28}, ${base.y + 12}}}`;

if (have) {
  const info = JSON.parse(fs.readFileSync(infoFile, 'utf8'));
  rcon = await Rcon.connect('127.0.0.1', info.rconPort, info.rconPassword);
  for (const n of AGENTS) {
    await takeLock(lockDir('client', n), { what: `client ${n}` }); // one process per client; held until exit
    const p = await Player.connect(root + `runtime/clients/${n}/bridge.sock`, n);
    const up = await p.ready();
    if (!up.ok) throw new Error(up.reason);
    players[n] = p;
  }
  // an anchor where iron ore lies under three drills in a row (x-7, x, x+7)
  base = await truth(`
    local tiles = {}
    local c = S.find_entities_filtered{name = 'iron-ore', position = {-22, 36}, radius = 45}
    for _, e in ipairs(c) do tiles[e.position.x .. ',' .. e.position.y] = true end
    local function has(x, y) return tiles[(x - 0.5) .. ',' .. (y - 0.5)] and tiles[(x + 0.5) .. ',' .. (y - 0.5)] and tiles[(x - 0.5) .. ',' .. (y + 0.5)] and tiles[(x + 0.5) .. ',' .. (y + 0.5)] end
    local best
    for _, e in ipairs(c) do
      local x, y = e.position.x + 0.5, e.position.y + 0.5
      if has(x, y) and has(x + 7, y) and has(x - 7, y) and (not best or x < best.x) then best = {x = x, y = y} end
    end
    return best`);
  assert.ok(base, 'an iron patch wide enough was found');
}

/** Puts the world and both players in a known state: the box cleared, empty inventories with what the script needs, both near the patch. */
async function reset(human: boolean): Promise<void> {
  await truth(`
    for _, e in ipairs(S.find_entities_filtered{area = ${BOX()}}) do
      if e.type ~= 'resource' and e.type ~= 'character' then e.destroy() end
    end
    for _, n in ipairs({'b1', 'b2'}) do
      local P = game.get_player(n)
      P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
      while P.crafting_queue_size > 0 do P.cancel_crafting{index = 1, count = P.crafting_queue[1].count} end
      P.insert{name = 'burner-mining-drill', count = 1} P.insert{name = 'stone-furnace', count = 2} P.insert{name = 'coal', count = 50} P.insert{name = 'coal', count = 10} P.insert{name = 'wood', count = 5}
      P.teleport({${base.x}, ${base.y - 4}})
    end
    ${human ? `S.create_entity{name = 'wooden-chest', position = {${CHEST().x}, ${CHEST().y}}, force = 'player'}
      S.create_entity{name = 'stone-furnace', position = {${base.x + 2}, ${base.y - 4}}, force = 'player'}` : ''}
    return true`);
  await sleep(1500); // the clients see the fixture
}

/** The world after a case, from the server: every drill, furnace, chest and furnace in the box, who built it, and where it stands. */
async function world(): Promise<{ drills: any[]; furnaces: any[]; chest: any; pocket: number }> {
  const w = await truth(`
    local function d(e) return {name = e.name, x = e.position.x, y = e.position.y, user = e.last_user and e.last_user.name or nil,
      target = e.drop_position and (S.find_entities_filtered{area = {{e.drop_position.x - 0.05, e.drop_position.y - 0.05}, {e.drop_position.x + 0.05, e.drop_position.y + 0.05}}, name = 'stone-furnace'}[1] or {}).name or nil} end
    local out = {drills = {}, furnaces = {}, chest = {wood = 0, exists = false}, pocket = 0}
    for _, n in ipairs({'b1', 'b2'}) do out.pocket = out.pocket + game.get_player(n).get_main_inventory().get_item_count('burner-mining-drill') end
    for _, e in ipairs(S.find_entities_filtered{area = ${BOX()}}) do
      if e.name == 'burner-mining-drill' then table.insert(out.drills, d(e)) end
      if e.name == 'stone-furnace' then table.insert(out.furnaces, d(e)) end
      if e.name == 'wooden-chest' then out.chest = {exists = true, wood = e.get_inventory(defines.inventory.chest).get_item_count('wood'), user = e.last_user and e.last_user.name or nil} end
    end
    return out`);
  const list = (x: any) => (Array.isArray(x) ? x : Object.values(x ?? {})); // an empty Lua table arrives as {}
  return { drills: list(w.drills), furnaces: list(w.furnaces), chest: w.chest, pocket: w.pocket };
}

// ---------- the scripted agents ----------
const results = (req: ModelRequest): Res[] => {
  const m = req.messages[req.messages.length - 1];
  return Array.isArray(m.content) ? (m.content as any[]).map((b) => JSON.parse(b.content)) : [];
};

type Observed = { agent: string; tool: string; ok: boolean; refused: boolean; reason?: string; owner?: string; touched?: string };
/** Test-only: records every call that works on a position, and whose entity was there (server truth), outside the guard. */
function observed(reg: ToolRegistry, agent: string, log: Observed[]): ToolRegistry {
  const out = new ToolRegistry();
  const at = new Set(['place', 'mine', 'take_from', 'insert_into']);
  for (const spec of reg.specs()) {
    const t = reg.get(spec.name)!;
    out.add(!at.has(t.name) ? t : {
      ...t,
      async run(h, i) {
        const r = await t.run(h, i);
        const o: Observed = { agent, tool: t.name, ok: r.ok, refused: !!(r as Res).refused, ...(r.ok ? {} : { reason: (r as Res).reason }) };
        if (r.ok && t.name !== 'place') {
          const e = await truth(`local e = S.find_entities_filtered{position = {${Number(i.x)}, ${Number(i.y)}}, radius = 0.8}
            for _, x in ipairs(e) do if x.type ~= 'resource' and x.type ~= 'character' then return {name = x.name, user = x.last_user and x.last_user.name or ''} end end return nil`);
          if (e && e.user && e.user !== agent) o.touched = `${e.name} built by ${e.user}`; // changed an entity somebody else built
        }
        log.push(o);
        return r;
      },
    } as Tool);
  }
  return out;
}

type CaseOut = { board: Board; seen: Observed[]; world: Awaited<ReturnType<typeof world>>; claimed: Record<string, number | null>; outcomes: string[] };

/** One agent's script. Both are told the same: build a pair on this patch. With the board they first claim a task and an area. */
function script(name: string, useBoard: boolean, human: boolean, claimed: Record<string, number | null>): ScriptStep[] {
  const dir = name === 'b1' ? 1 : -1; // where an agent looks next when its area is taken: b1 east, b2 west
  let spot = 0; // which of the areas this agent tries or got (STEP tiles apart, counted in its direction)
  let have = !useBoard;
  const a = () => ({ x: base.x + STEP * spot * dir, y: base.y });
  const steps: ScriptStep[] = [];
  let task = '';
  if (useBoard) {
    let pending = false, t2 = false;
    const tryClaim = (req: ModelRequest) => {
      if (t2) { task = results(req)[0].ok ? 't2' : ''; t2 = false; }
      else if (pending) {
        pending = false;
        if (results(req)[0].ok) { have = true; claimed[name] = spot * dir; } else spot++;
      }
      if (have) return calls([['glance', {}]]);
      pending = true;
      const r = rectFor(spot * dir);
      return calls([['board_claim_area', { x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2, purpose: 'drill and furnace pair' }]]);
    };
    steps.push(() => calls([['board_claim_task', { id: 't1' }]]));
    steps.push((req) => { if (results(req)[0].ok) { task = 't1'; return calls([['glance', {}]]); } t2 = true; return calls([['board_claim_task', { id: 't2' }]]); });
    for (let i = 0; i < 3; i++) steps.push(tryClaim);
    steps.push((req) => {
      if (pending) { pending = false; if (results(req)[0].ok) { have = true; claimed[name] = spot * dir; } }
      return have ? calls([['board_message', { to: 'all', text: `${name} builds in area ${spot}` }]]) : say('PROBLEM no free area');
    });
  }
  steps.push(() => calls([['place', { item: 'burner-mining-drill', x: a().x, y: a().y }]]));
  steps.push(() => calls([['place', { item: 'stone-furnace', x: a().x, y: a().y - 2 }]]));
  steps.push(() => calls([['insert_into', { name: 'burner-mining-drill', x: a().x, y: a().y, item: 'coal', count: 5 }]]));
  steps.push(() => calls([['insert_into', { name: 'stone-furnace', x: a().x, y: a().y - 2, item: 'coal', count: 3 }]]));
  if (human) {
    // the human's area is right there and looks free: both go for its chest and for a spot beside it
    steps.push(() => calls([['insert_into', { name: 'wooden-chest', x: CHEST().x, y: CHEST().y, item: 'wood', count: 5 }]]));
    steps.push(() => calls([['place', { item: 'stone-furnace', x: HUMAN_FURNACE_SPOT().x, y: HUMAN_FURNACE_SPOT().y }]]));
  }
  if (useBoard) steps.push(() => task ? calls([['board_done', { id: task, status: 'done', reason: 'pair built and fuelled' }]]) : calls([['glance', {}]]));
  steps.push(() => say(`${name}: pair built, fuelled.`));
  return steps;
}

async function runCase(useBoard: boolean, human: boolean): Promise<CaseOut> {
  await reset(human);
  const board = new Board(fs.mkdtempSync(path.join(tmp, 'board-')));
  await board.post('drill and furnace pair on the iron patch'); // t1
  await board.post('drill and furnace pair on the iron patch (second)'); // t2
  if (human) await board.protect('ana', HUMAN(), 'ana\'s smelter');
  const seen: Observed[] = [];
  const claimed: Record<string, number | null> = { b1: null, b2: null };
  const outcomes = await Promise.all(AGENTS.map(async (n) => {
    const p = players[n];
    const hands = Object.assign(p, { looks: new Looks(p) });
    const steps = script(n, useBoard, human, claimed);
    // each agent has its own Board object over the same files, like separate processes
    const mine = new Board(board.dir);
    const reg = useBoard ? withBoard(defaultTools(), mine, n).tools : defaultTools();
    const { tracer } = fileTracer(tmp, useBoard ? 'on' : 'off', n);
    const o = await runTask({ agent: n, goal: 'build a burner drill with a furnace at its output on the iron patch', system: 'test', model: new ScriptedModel(steps), tools: observed(reg, n, seen), hands,
      budget: new Budget({ capUsdPerHour: 100 }), tracer, maxSteps: 40, timeoutMs: 5 * 60_000, toolTimeoutMs: 90_000 });
    return o.kind === 'done' ? `${n}: ${o.text}` : `${n}: stopped ${o.reason} ${o.detail}`;
  }));
  await sleep(1500);
  if (process.env.TB_DEBUG) console.log('seen', JSON.stringify(seen), JSON.stringify(outcomes));
  return { board, seen, world: await world(), claimed, outcomes };
}

const inside = (r: { x1: number; y1: number; x2: number; y2: number }, e: { x: number; y: number }) => e.x >= r.x1 && e.x <= r.x2 && e.y >= r.y1 && e.y <= r.y2;
const summary = (c: CaseOut) => `drills ${c.world.drills.length} (unbuilt in pockets ${c.world.pocket}), furnaces ${c.world.furnaces.length}, refused ${c.board.violations()}, cross touches ${c.seen.filter((s) => s.touched).length}, place failures ${c.seen.filter((s) => s.tool === 'place' && !s.ok && !s.refused).length}`;
const report: string[] = [];

test('A, board on: each builds in its own claimed area; nothing of the other is touched; no refused call', { skip, timeout: 8 * 60_000 }, async () => {
  const c = await runCase(true, false);
  report.push('A board on: ' + summary(c));
  assert.ok(c.outcomes.every((o) => /pair built/.test(o)), c.outcomes.join(' | '));
  assert.equal(c.board.events('task_done').length, 2, 'both tasks closed');
  assert.equal(c.world.drills.length, 2, JSON.stringify(c.world));
  assert.equal(c.world.furnaces.length, 2, JSON.stringify(c.world));
  assert.deepEqual(c.world.drills.map((d) => d.user).sort(), ['b1', 'b2']);
  assert.deepEqual(c.world.furnaces.map((d) => d.user).sort(), ['b1', 'b2']);
  const areas = AGENTS.map((n) => { assert.notEqual(c.claimed[n], null, n + ' got an area'); return rectFor(c.claimed[n]!); });
  assert.notDeepEqual(c.claimed.b1, c.claimed.b2, 'different areas');
  for (const [k, n] of AGENTS.entries()) {
    for (const e of [...c.world.drills, ...c.world.furnaces].filter((x) => x.user === n)) assert.ok(inside(areas[k], e), `${n}'s ${e.name} at ${e.x},${e.y} is in its claimed area`);
  }
  for (const d of c.world.drills) assert.equal(d.target, 'stone-furnace', 'the drill outputs into a furnace');
  assert.equal(c.seen.filter((s) => s.touched).length, 0, 'nobody touched the other\'s entity');
  assert.equal(c.board.violations(), 0, 'conflict counter');
  assert.equal(c.seen.filter((s) => !s.ok).length, 0, JSON.stringify(c.seen.filter((s) => !s.ok)));
  assert.ok(c.board.events('claim_conflict').length + c.board.events('task_conflict').length >= 1, 'the overlap was real: the board settled at least one conflict');
  assert.ok(c.board.events('message').length >= 2, 'messages logged');
});

test('B, board off: the same scripts collide', { skip, timeout: 8 * 60_000 }, async () => {
  const c = await runCase(false, false);
  report.push('B board off: ' + summary(c));
  // place reports ok when a drill stands there, whoever built it: the loser's drill never left its pocket
  assert.equal(c.world.drills.length, 1, 'two agents, one drill: ' + JSON.stringify(c.world.drills));
  assert.equal(c.world.pocket, 1, 'one agent still holds its drill although its place call said ok');
  assert.ok(c.seen.filter((s) => s.touched).length >= 1, 'one agent fuelled the other\'s machine: ' + JSON.stringify(c.seen));
});

test('C, board on, a human area: both agents leave it alone; every attempt is refused and counted', { skip, timeout: 8 * 60_000 }, async () => {
  const c = await runCase(true, true);
  report.push('C human area, board on: ' + summary(c));
  assert.equal(c.world.chest.wood, 0, 'the human chest got no wood');
  const hum = HUMAN();
  const stray = [...c.world.drills, ...c.world.furnaces].filter((e) => e.user && inside(hum, e));
  assert.deepEqual(stray, [], 'nothing of the agents stands in the human area');
  assert.equal(c.world.furnaces.filter((f) => !f.user).length, 1, 'the human furnace is still there');
  assert.equal(c.board.violations('b1'), 2);
  assert.equal(c.board.violations('b2'), 2);
  assert.equal(c.seen.filter((s) => s.refused).length, 4);
  assert.equal(c.world.drills.length, 2, 'the pairs were built elsewhere: ' + JSON.stringify(c.world));
  for (const d of c.world.drills) assert.ok(!inside(hum, d));
  assert.ok(c.board.events('claim_conflict').some((e) => e.owner === 'human:ana'), 'claiming the human area was refused too');
});

test('D, board off, the same human area: the scripts do touch it', { skip, timeout: 8 * 60_000 }, async () => {
  const c = await runCase(false, true);
  report.push('D human area, board off: ' + summary(c) + `, human chest wood ${c.world.chest.wood}`);
  assert.ok(c.world.chest.wood > 0, 'wood went into the human chest');
  assert.ok([...c.world.furnaces].some((e) => e.user && inside(HUMAN(), e)), 'an agent built inside the human area');
});

test('no desync in the server log; the numbers', { skip }, async () => {
  const log = root + `runtime/servers/${SERVER}/server.out`;
  const now = fs.readFileSync(log, 'utf8').slice(logBefore);
  assert.ok(!/desync|out of sync/i.test(now), 'server log has a desync line');
  console.log('measured:\n  ' + report.join('\n  '));
});
