// Live smoke: a scripted model (no network) drives the real tool registry, real Looks and the real Player in a
// running client. Checks the outcome, the tool results, RCON ground truth, the trace and a clean ending.
// Some steps are functions: they read the previous tool result and pick the next target from it.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena, env } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { runTask } from '../../src/loop.ts';
import { Budget } from '../../src/budget.ts';
import { ScriptedModel, calls, say, type ScriptStep, type ModelRequest } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { fileTracer } from '../../src/trace.ts';

const ctx = await connect();
const { p, truth } = ctx;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-live-'));
const logBefore = fs.existsSync(env.serverLog) ? fs.statSync(env.serverLog).size : 0;
const cleanup = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = {'wooden-chest', 'stone-furnace', 'tree-01'}, position = P.position, radius = 60}) do e.destroy() end return true`);
after(async () => {
  await p.releaseAll().catch(() => {});
  await p.closeGui().catch(() => {});
  await cleanup().catch(() => {});
  p.close();
  ctx.rcon.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const home = await arena(truth);
await cleanup();

// ---------- fixtures (operator side, RCON) ----------
// A tree a few tiles from the player, so the look finds something to mine whatever the seed.
const treeAt = await truth(`
  local s = P.surface
  for _, d in ipairs({{7,0},{-7,0},{0,7},{0,-7},{9,3},{-9,3},{3,9},{3,-9}}) do
    local pos = {P.position.x + d[1], P.position.y + d[2]}
    if s.can_place_entity{name = 'tree-01', position = pos} then
      local t = s.create_entity{name = 'tree-01', position = pos}
      if t then return t.position end
    end
  end
  error('no room for a tree')`);
await truth(`P.insert{name = 'iron-plate', count = 20} P.insert{name = 'coal', count = 10} P.insert{name = 'wooden-chest', count = 1} P.insert{name = 'stone-furnace', count = 1} return true`);
await new Promise((r) => setTimeout(r, 400));

// ---------- helpers ----------
type Pos = { x: number; y: number };
type Res = Record<string, any>;
const count = (xs: any): Record<string, number> => Object.fromEntries((Array.isArray(xs) ? xs : []).map((i: any) => [i.name, i.count]));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The results of the previous turn, in order. */
function lastResults(req: ModelRequest): Res[] {
  const m = req.messages[req.messages.length - 1];
  assert.ok(Array.isArray(m.content), 'last message holds tool results');
  return (m.content as any[]).map((b) => JSON.parse(b.content));
}

/** Ground truth recorded just before a turn is answered, so it shows the state after the previous turn's tools. */
const snaps: Record<string, any> = {};
let chest: Pos | null = null;
async function snap(label: string): Promise<void> {
  snaps[label] = await truth(`
    local inv = {}
    for _, it in ipairs(P.get_main_inventory().get_contents()) do inv[it.name] = (inv[it.name] or 0) + it.count end
    local out = {pos = P.position, inv = inv, opened = P.opened_gui_type, walking = P.walking_state.walking, mining = P.mining_state.mining,
      cursor = P.cursor_stack.valid_for_read and {name = P.cursor_stack.name, count = P.cursor_stack.count} or nil, queue = P.crafting_queue_size}
    ${chest ? `local c = P.surface.find_entities_filtered{name = 'wooden-chest', position = {${chest.x}, ${chest.y}}, radius = 0.5}[1]
      out.chest = c and {} or nil
      if c then for _, it in ipairs(c.get_inventory(defines.inventory.chest).get_contents()) do out.chest[it.name] = (out.chest[it.name] or 0) + it.count end end` : ''}
    return out`);
}
const step = (label: string, f: (req: ModelRequest) => Promise<ReturnType<typeof calls>> | ReturnType<typeof calls>): ScriptStep =>
  async (req) => { await snap(label); return f(req); };

let treePos: Pos = { x: 0, y: 0 };

const steps: ScriptStep[] = [
  step('start', () => calls([['glance', {}]])),
  step('after-glance', () => calls([['look_around', { limit: 50 }]])),
  step('after-around', (req) => {
    const r = lastResults(req)[0];
    const trees = (r.entities as any[]).filter((e) => e.type === 'tree');
    assert.ok(trees.length > 0, 'look_around lists a tree: ' + JSON.stringify(r).slice(0, 300));
    treePos = trees[0].position; // nearest first
    return calls([['look_inventory', {}]]);
  }),
  // two calls in one turn: walk, then glance shows the new place (they run in order)
  step('after-inventory-1', () => calls([['walk_to', { x: treePos.x, y: treePos.y, tolerance: 3 }], ['glance', {}]])),
  step('after-walk', () => calls([['mine', { name: 'tree-01', x: treePos.x, y: treePos.y }]])),
  // no refresh: must not be the memory from before the mining
  step('after-mine', () => calls([['look_inventory', {}]])),
  step('after-inventory-2', () => calls([['craft', { recipe: 'iron-gear-wheel', count: 2 }]])),
  step('after-craft', async () => {
    for (let i = 0; i < 40 && (await truth('return P.crafting_queue_size')) > 0; i++) await sleep(250);
    return calls([['look_crafting', { refresh: true }], ['look_inventory', {}]]);
  }),
  // the operator fixture picks a free spot for the chest
  step('after-crafted', async () => {
    const c = await truth(`return P.surface.find_non_colliding_position('wooden-chest', {P.position.x + 3, P.position.y + 2}, 8, 0.5)`);
    chest = { x: Math.floor(c.x) + 0.5, y: Math.floor(c.y) + 0.5 }; // a 1x1 entity sits on a tile centre
    return calls([['place', { item: 'wooden-chest', x: chest!.x, y: chest!.y }]]);
  }),
  // deliberate failure: walk 20 tiles off, then open the chest out of reach
  step('after-place', async () => {
    const q = await truth(`return P.surface.find_non_colliding_position('character', {${chest!.x + 20}, ${chest!.y}}, 10, 0.5)`);
    const far = q ?? { x: chest!.x + 20, y: chest!.y };
    return calls([['walk_to', { x: far.x, y: far.y, tolerance: 2 }], ['open_entity', { name: 'wooden-chest', x: chest!.x, y: chest!.y }]]);
  }),
  // the loop went on: walk back and open it
  step('after-failure', () => calls([['walk_to', { x: chest!.x, y: chest!.y + 2, tolerance: 2 }], ['open_entity', { name: 'wooden-chest', x: chest!.x, y: chest!.y }]])),
  step('after-open', () => calls([['read_opened', {}], ['insert_into', { name: 'wooden-chest', x: chest!.x, y: chest!.y, item: 'coal' }]])),
  // insert_into closes the window (it must click in the world), so open it again to see the coal inside
  step('after-insert', () => calls([['open_entity', { name: 'wooden-chest', x: chest!.x, y: chest!.y }], ['read_opened', {}]])),
  step('after-reopen', () => calls([['take_from', { name: 'wooden-chest', x: chest!.x, y: chest!.y, item: 'coal' }]])),
  step('after-take', () => calls([['close_gui', {}], ['look_map', { x1: chest!.x - 40, y1: chest!.y - 25, x2: chest!.x + 40, y2: chest!.y + 25 }]])),
  step('after-map', () => say('Mined a tree, crafted gears, built a chest and moved coal in and out.')),
];

// ---------- the run ----------
const model = new ScriptedModel(steps);
const hands = Object.assign(p, { looks: new Looks(p) });
const { tracer, file } = fileTracer(tmp, 'live', 'a1');
const outcome = await runTask({
  agent: 'a1', goal: 'live smoke', system: 'You are a test.', model, tools: defaultTools(), hands,
  budget: new Budget({ capUsdPerHour: 100 }), tracer, maxSteps: 30, timeoutMs: 8 * 60_000, toolTimeoutMs: 90_000,
});
await snap('end');

/** Every tool call in order with its result. */
const turns: { name: string; input: any; res: Res; isError: boolean }[] = [];
for (let i = 0; i < outcome.messages.length; i++) {
  const m = outcome.messages[i];
  if (m.role !== 'assistant' || !Array.isArray(m.content)) continue;
  const uses = (m.content as any[]).filter((b) => b.type === 'tool_use');
  if (!uses.length) continue;
  const results = outcome.messages[i + 1].content as any[];
  for (const u of uses) {
    const r = results.find((b) => b.tool_use_id === u.id);
    turns.push({ name: u.name, input: u.input, res: JSON.parse(r.content), isError: !!r.is_error });
  }
}
const at = (n: number) => turns[n];

const EXPECTED = ['glance', 'look_around', 'look_inventory', 'walk_to', 'glance', 'mine', 'look_inventory', 'craft', 'look_crafting', 'look_inventory',
  'place', 'walk_to', 'open_entity', 'walk_to', 'open_entity', 'read_opened', 'insert_into', 'open_entity', 'read_opened', 'take_from', 'close_gui', 'look_map'];
const FAIL = 12;

test('outcome is done and every tool ran in order with the expected ok flags', () => {
  assert.equal(outcome.kind, 'done', JSON.stringify(outcome.kind === 'stopped' ? { reason: outcome.reason, detail: outcome.detail } : ''));
  if (outcome.kind !== 'done') return;
  assert.equal(outcome.problem, false);
  assert.equal(outcome.steps, steps.length);
  assert.deepEqual(turns.map((t) => t.name), EXPECTED);
  const failed = turns.map((t, i) => (t.res.ok ? '' : i + ':' + t.name + ':' + t.res.reason)).filter(Boolean);
  assert.deepEqual(failed, [FAIL + ':open_entity:out of reach'], 'only the deliberate failure fails');
  assert.equal(at(FAIL).isError, true, 'a failed result is flagged as an error to the model');
});

test('glance, look_around, walk_to, mine: results agree with the server', () => {
  const g = at(0).res;
  assert.ok(Math.hypot(g.position.x - home.x, g.position.y - home.y) < 1.5, 'glance position is the arena spot');
  assert.equal(g.opened, 'none');
  assert.ok(at(1).res.entities.some((e: any) => e.type === 'tree' && Math.abs(e.position.x - treeAt.x) < 0.3 && Math.abs(e.position.y - treeAt.y) < 0.3), 'the fixture tree is in the look');
  // two calls in one turn ran in order: the glance after walk_to already shows the new place
  const g2 = at(4).res;
  const afterWalk = snaps['after-walk'].pos;
  assert.ok(Math.hypot(g2.position.x - afterWalk.x, g2.position.y - afterWalk.y) < 1, 'glance after walk_to saw the walked-to place: ' + JSON.stringify([g2.position, afterWalk]));
  assert.ok(Math.hypot(afterWalk.x - treePos.x, afterWalk.y - treePos.y) <= 4, 'walked to within tolerance of the tree');
  assert.ok(Math.hypot(afterWalk.x - home.x, afterWalk.y - home.y) > 1.5, 'the player really moved');
  const m = at(5).res;
  assert.ok(m.gained?.wood > 0, 'mine reports wood: ' + JSON.stringify(m));
  assert.equal(snaps['after-mine'].inv.wood, m.gained.wood, 'server inventory has the wood');
});

test('look_inventory shows the gain after mining and is not a stale memory', () => {
  const before = at(2).res, later = at(6).res;
  assert.equal(before.items.wood, undefined);
  assert.equal(before.items['iron-plate'], 20);
  assert.equal(later.remembered, false, 'read again after the change');
  assert.equal(later.items.wood, snaps['after-mine'].inv.wood);
  assert.ok(later.items.wood > 0);
});

test('craft: the queue finishes and the inventory matches the server', () => {
  assert.equal(at(7).res.ok, true);
  const s = snaps['after-crafted'];
  assert.equal(s.queue, 0);
  assert.equal(s.inv['iron-gear-wheel'], 2);
  assert.equal(s.inv['iron-plate'], 16);
  assert.equal(at(9).res.items['iron-gear-wheel'], 2);
  assert.equal(at(9).res.items['iron-plate'], 16);
});

test('place: the chest stands where the fixture said, the item left the inventory', () => {
  assert.equal(at(10).res.ok, true, JSON.stringify(at(10).res));
  const s = snaps['after-place'];
  assert.equal(s.inv['wooden-chest'], undefined);
  assert.ok(s.chest, 'a chest entity stands at ' + JSON.stringify(chest));
});

test('deliberate failure: out of reach, the loop went on, nothing opened', () => {
  assert.equal(at(11).res.ok, true, 'the walk away worked: ' + JSON.stringify(at(11).res));
  assert.equal(at(FAIL).res.reason, 'out of reach');
  const s = snaps['after-failure'];
  assert.equal(s.opened, 0, 'no GUI open after the failed open');
  assert.ok(Math.hypot(s.pos.x - chest!.x, s.pos.y - chest!.y) > 12, 'the player really stood far from the chest');
});

test('open_entity, read_opened, insert_into, take_from move the coal and the server agrees', () => {
  assert.equal(at(13).res.ok, true);
  const o = at(14).res;
  assert.equal(o.ok, true, JSON.stringify(o));
  assert.equal(o.opened.name, 'wooden-chest');
  assert.deepEqual(snaps['after-open'].chest, {}, 'chest empty when opened');
  assert.equal(count(at(15).res.opened.inventories.contents.items).coal, undefined, 'read_opened shows an empty chest');
  const ins = at(16).res;
  assert.equal(ins.ok, true, JSON.stringify(ins));
  assert.equal(ins.moved, 10);
  assert.equal(snaps['after-insert'].chest.coal, 10, 'server chest holds the coal');
  assert.equal(snaps['after-insert'].inv.coal, undefined, 'and the player does not');
  assert.equal(snaps['after-insert'].opened, 0, 'insert_into left no window open');
  assert.equal(at(17).res.ok, true, JSON.stringify(at(17).res));
  const ro = at(18).res;
  assert.equal(ro.ok, true, JSON.stringify(ro));
  assert.equal(count(ro.opened.inventories.contents.items).coal, 10, 'read_opened shows the coal');
  const tk = at(19).res;
  assert.equal(tk.ok, true, JSON.stringify(tk));
  assert.equal(tk.taken?.coal, 10);
  assert.equal(snaps['after-take'].inv.coal, 10);
  assert.deepEqual(snaps['after-take'].chest, {}, 'chest empty again');
});

test('look_map on the area around the player returns a view of that area', () => {
  assert.equal(at(20).res.ok, true, JSON.stringify(at(20).res));
  const m = at(21).res;
  assert.equal(m.ok, true, JSON.stringify(m));
  assert.ok(Array.isArray(m.patches));
  assert.ok(m.seen_area.left_top.x < chest!.x && m.seen_area.right_bottom.x > chest!.x, 'the map covers the chest');
});

test('trace: task, step, model and tool spans, tools in order', () => {
  const spans = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const tasks = spans.filter((s) => s.name === 'task');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].attributes['swarm.outcome'], 'done');
  assert.equal(spans.filter((s) => /^step \d+$/.test(s.name)).length, steps.length);
  assert.equal(spans.filter((s) => s.name.startsWith('chat ')).length, steps.length);
  const tools = spans.filter((s) => s.name.startsWith('tool ')).sort((a, b) => Number(BigInt(a.startTimeUnixNano) - BigInt(b.startTimeUnixNano)));
  assert.deepEqual(tools.map((s) => s.attributes['gen_ai.tool.name']), EXPECTED);
  assert.deepEqual(tools.map((s) => s.attributes['swarm.tool.ok']), EXPECTED.map((_, i) => i !== FAIL));
  assert.equal(tools[FAIL].attributes['swarm.tool.reason'], 'out of reach');
});

test('ending: no key held, no GUI open, no desync in the server log', async () => {
  const e = snaps['end'];
  assert.equal(e.opened, 0, 'no GUI open on the server');
  assert.equal(e.walking, false);
  assert.equal(e.mining, false);
  const s = await p.self();
  assert.equal(s.opened, 'none');
  assert.equal(s.walking.walking, false);
  assert.equal(s.mining.mining, false);
  assert.equal(s.render_mode, 'game', 'map closed');
  assert.equal((p as any).heldKeys.size, 0, 'the Player holds no key');
  assert.equal((p as any).heldButtons.size, 0, 'the Player holds no mouse button');
  const log = fs.readFileSync(env.serverLog).subarray(logBefore).toString();
  assert.ok(!/desync/i.test(log), 'server log has a desync line');
});
