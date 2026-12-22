// Live smoke of charter burner-city-2, its first goals (the iron line): a scripted model (no network, no spend) places two
// burner drills on iron ore and two stone furnaces where the drills drop, through the real tools, looks and Player; the
// driver checks the goals from what the looks remembered; RCON is the ground truth. Needs a running server and client:
//   FSWARM_SOCK=runtime/clients/c1/bridge.sock FSWARM_PLAYER=c1 FSWARM_RCON=127.0.0.1:27131 FSWARM_SERVER_LOG=runtime/servers/dev-c/factorio-current.log
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena, env } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { tick } from '../../../rig/src/senses.ts';
import { runTask } from '../../src/loop.ts';
import { runCharter } from '../../src/driver.ts';
import { loadCharter, type Charter } from '../../src/goals.ts';
import { Budget } from '../../src/budget.ts';
import { ScriptedModel, calls, type ScriptStep, type ModelRequest } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { fileTracer } from '../../src/trace.ts';
import { loadModelRecords } from '../../src/replay.ts';

const ctx = await connect();
const { p, truth } = ctx;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-live-'));
const logBefore = fs.existsSync(env.serverLog) ? fs.statSync(env.serverLog).size : 0;
const cleanup = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = {'burner-mining-drill', 'stone-furnace'}, position = P.position, radius = 60}) do e.destroy() end return true`);
after(async () => {
  await p.releaseAll().catch(() => {});
  await p.closeGui().catch(() => {});
  await cleanup().catch(() => {});
  p.close();
  ctx.rcon.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

await arena(truth);

// ---------- fixtures (operator side) ----------
// Two spots where a north-facing burner drill sits on iron ore with room for a furnace on its drop side.
const spots: { x: number; y: number }[] = await truth(`
  local s = P.surface
  local found = {}
  for _, ore in ipairs(s.find_entities_filtered{name = 'iron-ore', position = {0, 0}, radius = 250, limit = 4000}) do
    local c = {x = math.floor(ore.position.x) + 1, y = math.floor(ore.position.y) + 1}
    local ok = true
    for _, f in ipairs(found) do if math.abs(f.x - c.x) < 6 and math.abs(f.y - c.y) < 8 then ok = false end end
    if ok and (#found == 0 or math.abs(found[1].x - c.x) < 14 and math.abs(found[1].y - c.y) < 14)
      and s.can_place_entity{name = 'burner-mining-drill', position = c, direction = defines.direction.north}
      and s.can_place_entity{name = 'stone-furnace', position = {c.x, c.y - 2}}
      and #s.find_entities_filtered{name = 'iron-ore', area = {{c.x - 0.9, c.y - 0.9}, {c.x + 0.9, c.y + 0.9}}} == 4 then
      found[#found + 1] = c
      if #found == 2 then break end
    end
  end
  assert(#found == 2, 'no two drill spots on iron ore within 250 tiles')
  P.teleport(s.find_non_colliding_position('character', {found[1].x + 3, found[1].y + 4}, 20, 0.5) or found[1])
  P.get_main_inventory().clear()
  P.insert{name = 'burner-mining-drill', count = 2}
  P.insert{name = 'stone-furnace', count = 2}
  P.insert{name = 'coal', count = 20}
  return found`);
await new Promise((r) => setTimeout(r, 1500));

type Pos = { x: number; y: number };
const furnaceFor = async (d: Pos): Promise<Pos> => {
  const q = await truth(`local e = P.surface.find_entities_filtered{name = 'burner-mining-drill', position = {${d.x}, ${d.y}}, radius = 0.5}[1] return e.drop_position`);
  return { x: Math.round(q.x), y: Math.floor(q.y) };
};
const lastResults = (req: ModelRequest) => (req.messages[req.messages.length - 1].content as any[]).map((b) => JSON.parse(b.content));
const finish = (reason: string) => calls([['finish_task', { status: 'done', reason }]]);
const [A, B] = spots;
let fA: Pos, fB: Pos;

// Task 1: iron-drills-placed. Task 2: iron-furnaces-placed. Task 3: drills-feed-furnaces.
const script: ScriptStep[] = [
  () => calls([['place', { item: 'burner-mining-drill', x: A.x, y: A.y }], ['place', { item: 'burner-mining-drill', x: B.x, y: B.y }],
    ['put_in_slot', { name: 'burner-mining-drill', x: A.x, y: A.y, role: 'fuel', slot: 1, item: 'coal', n: 4 }], ['put_in_slot', { name: 'burner-mining-drill', x: B.x, y: B.y, role: 'fuel', slot: 1, item: 'coal', n: 4 }],
    ['look_at', { name: 'burner-mining-drill', x: A.x, y: A.y, refresh: true }], ['look_at', { name: 'burner-mining-drill', x: B.x, y: B.y, refresh: true }]]),
  () => finish('two burner drills placed on iron ore, fuelled and looked at'),
  async () => {
    fA = await furnaceFor(A); fB = await furnaceFor(B);
    return calls([['place', { item: 'stone-furnace', x: fA.x, y: fA.y }], ['place', { item: 'stone-furnace', x: fB.x, y: fB.y }], ['look_around', { limit: 50, refresh: true }]]);
  },
  () => finish('two stone furnaces placed'),
  () => calls([['look_at', { name: 'burner-mining-drill', x: A.x, y: A.y, refresh: true }], ['look_at', { name: 'burner-mining-drill', x: B.x, y: B.y, refresh: true }]]),
  (req) => { lastResults(req).forEach((r, i) => assert.ok(r.ok, `look_at drill ${i}: ${JSON.stringify(r)}`)); return finish('both drills drop into a furnace'); },
];

const full = loadCharter('burner-city-2');
const ironLine = full.goals[0].children![0];
const charter: Charter = { ...full, goals: [{ ...full.goals[0], children: [ironLine] }] }; // the first three goals of the real tree

const model = new ScriptedModel(script);
const hands = Object.assign(p, { looks: new Looks(p) });
const { tracer, file, modelFile } = fileTracer(tmp, 'live', 'c1');
const result = await runCharter({
  agent: 'c1', charter, memory: hands.looks.memory, events: [], tracer, clock: { tick: () => tick(p.bridge) },
  runOne: (goal, t) => runTask({ agent: 'c1', goal, system: 'You are a test.', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 12, timeoutMs: 4 * 60_000, toolTimeoutMs: 90_000 }),
});

if (result.outcome !== 'complete') { // show what the tools said
  for (const l of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
    const s = JSON.parse(l);
    if (s.name.startsWith('tool ')) console.error(s.name, s.attributes['swarm.tool.arguments'], s.attributes['swarm.tool.ok'], s.attributes['swarm.tool.reason'] ?? '');
  }
}

test('the charter completes in three tasks, each claim confirmed by its check', () => {
  assert.equal(result.outcome, 'complete', JSON.stringify({ detail: result.detail, goals: result.goals.map((g) => [g.id, g.status, g.reason]) }));
  assert.equal(result.tasks, 3);
  assert.deepEqual(result.claims.map((c) => [c.goal, c.status, c.check]), [['iron-drills-placed', 'done', 'done'], ['iron-furnaces-placed', 'done', 'done'], ['drills-feed-furnaces', 'done', 'done']]);
  assert.match(result.goals.find((g) => g.id === 'drills-feed-furnaces')!.reason, /2 of 2 burner-mining-drill on iron-ore with its output into a stone-furnace/);
});

test('ground truth agrees with the hover: both drills mine iron and drop into a furnace', async () => {
  const t = await truth(`
    local out = {}
    for _, d in ipairs(P.surface.find_entities_filtered{name = 'burner-mining-drill', position = P.position, radius = 60}) do
      local dp, drop = d.drop_position
      for _, o in ipairs(P.surface.find_entities_filtered{area = {{dp.x - 0.05, dp.y - 0.05}, {dp.x + 0.05, dp.y + 0.05}}}) do if o ~= d and o.type ~= 'resource' then drop = o.name end end
      out[#out + 1] = {mining = d.mining_target and d.mining_target.name, drop = drop, fuel = d.get_fuel_inventory().get_item_count('coal')}
    end
    return out`);
  assert.equal(t.length, 2);
  for (const d of t) assert.deepEqual([d.mining, d.drop], ['iron-ore', 'stone-furnace']);
});

test('the hover of a drill shows its drop target and mined ore, and nothing else new', async () => {
  const seen = await hands.looks.at({ name: 'burner-mining-drill', position: A }, { refresh: true });
  assert.ok(seen.ok);
  if (!seen.ok) return;
  assert.equal(seen.value.drop_target?.name, 'stone-furnace');
  assert.equal(seen.value.mining_target?.name, 'iron-ore');
  assert.deepEqual(Object.keys(seen.value).filter((k) => !['name', 'type', 'position', 'status', 'health', 'fuel', 'drop_target', 'mining_target'].includes(k)), []);
});

test('the trace holds the text and tool calls of each chat span, and the sidecar the model calls', () => {
  const spans = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const chats = spans.filter((s) => s.name.startsWith('chat '));
  assert.equal(chats.length, script.length);
  assert.ok(chats.every((s) => Array.isArray(s.attributes['swarm.tool_calls']) && s.attributes['swarm.tool_calls'].length > 0));
  assert.equal(spans.filter((s) => s.name === 'claim').length, 3);
  assert.equal(loadModelRecords(modelFile).length, script.length);
});

test('ending: no key held, no GUI open, no desync in the server log', async () => {
  const s = await p.self();
  assert.equal(s.opened, 'none');
  assert.equal(s.walking.walking, false);
  assert.equal(s.mining.mining, false);
  const log = fs.existsSync(env.serverLog) ? fs.readFileSync(env.serverLog, 'utf8').slice(logBefore) : '';
  assert.ok(!/desync/i.test(log), 'server log has a desync line');
});
