// Unit tests: the entity, fuel, working-count and research checks (done, not done, unknown, stale), the v2 charter,
// done detection (finish_task and its claim), a capped task, and the text and replay sidecar of a model call.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Budget } from '../../src/budget.ts';
import { describeCharter, runCharter, goalText, howChecked, type CharterResult } from '../../src/driver.ts';
import { evaluate, loadCharter, next, type Charter, type Check, type Goal, type Verdict } from '../../src/goals.ts';
import { runTask, type Outcome } from '../../src/loop.ts';
import { ScriptedModel, calls, say, type Model } from '../../src/model.ts';
import { loadModelRecords, replayModel } from '../../src/replay.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer, fileTracer, type ModelRecord, type SpanRecord } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const clock = (tick: number) => ({ tick, wall: 0 });
const charterOf = (goals: Goal[]): Charter => ({ name: 'c', version: 1, text: 't', profile: {}, goals });
const task = (id: string, check: Goal['check'], extra: Partial<Goal> = {}): Goal => ({ id, title: id, kind: 'task', check, ...extra });
const run1 = (check: Goal['check'], m: Memory, tick: number) => evaluate(charterOf([task('a', check)]), { memory: m, events: [], tick }).get('a')!;
const hover = (m: Memory, key: string, h: Record<string, unknown>, tick: number) => m.remember('at', key, h, clock(tick));
const drill = (extra: Record<string, unknown> = {}) => ({ name: 'burner-mining-drill', type: 'mining-drill', position: { x: 0, y: 0 }, status: 'working', ...extra });
const furnace = { name: 'stone-furnace', position: { x: 1, y: 0 } };

// ---------- check kinds ----------

test('output_into: a drill whose output arrow points into a furnace or chest', () => {
  const c: Extract<Check, { is: 'output_into' }> = { kind: 'state', is: 'output_into', entity: 'burner-mining-drill', into: ['stone-furnace', 'wooden-chest'], count: 2 };
  const m = new Memory();
  let v = run1(c, m, 100);
  assert.deepEqual([v.status, v.look], ['unknown', 'look_at']);
  assert.match(v.reason, /no burner-mining-drill looked at/);
  hover(m, 'a', drill({ drop_target: furnace }), 100);
  hover(m, 'b', drill({ position: { x: 5, y: 5 } }), 100); // drops on the ground
  v = run1(c, m, 150);
  assert.equal(v.status, 'not_done');
  assert.match(v.reason, /1 of 2 burner-mining-drill output into a stone-furnace or wooden-chest/);
  hover(m, 'b', drill({ position: { x: 5, y: 5 }, drop_target: { name: 'wooden-chest', position: { x: 6, y: 5 } } }), 150);
  assert.equal(run1(c, m, 160).status, 'done');
  assert.equal(run1({ ...c, count: 3 }, m, 160).status, 'not_done'); // one more than looked at
  hover(m, 'c', drill({ drop_target: { name: 'iron-chest', position: { x: 0, y: 1 } } }), 160); // a chest of another kind
  assert.equal(run1({ ...c, count: 3 }, m, 170).status, 'not_done');
  assert.equal(run1(c, m, 160 + 301).status, 'unknown'); // every look is stale now
});

test('output_into: a stale look that could make the count gives unknown, a fresh failure does not', () => {
  const c: Extract<Check, { is: 'output_into' }> = { kind: 'state', is: 'output_into', entity: 'burner-mining-drill', into: ['stone-furnace'], count: 1 };
  const m = new Memory();
  hover(m, 'old', drill({ drop_target: furnace }), 100); // stale by tick 500
  hover(m, 'new', drill({ position: { x: 3, y: 3 } }), 450); // fresh, drops on the ground
  const v = run1(c, m, 500);
  assert.deepEqual([v.status, v.look], ['unknown', 'look_at']);
  assert.match(v.reason, /1 look at a burner-mining-drill is stale/);
  hover(m, 'new', drill({ drop_target: furnace }), 480);
  assert.equal(run1(c, m, 500).status, 'done');
  assert.equal(run1({ ...c, count: 2 }, m, 500).status, 'unknown'); // 1 fresh + 1 stale could make 2: look again
});

test('on_resource: the ore under the drill is read from the hover', () => {
  const c = { kind: 'state', is: 'on_resource', entity: 'burner-mining-drill', resource: 'iron-ore', count: 1 } as const;
  const m = new Memory();
  assert.equal(run1(c, m, 10).status, 'unknown');
  hover(m, 'a', drill({ mining_target: { name: 'copper-ore', position: { x: 0, y: 0 } } }), 10);
  assert.match(run1(c, m, 20).reason, /0 of 1 burner-mining-drill standing on iron-ore/);
  assert.equal(run1(c, m, 20).status, 'not_done');
  hover(m, 'b', drill({ mining_target: { name: 'iron-ore', position: { x: 4, y: 4 } } }), 20);
  assert.equal(run1(c, m, 30).status, 'done');
  assert.equal(run1(c, m, 400).status, 'unknown');
});

test('has_fuel: fuel in the fuel slot counts, an empty or missing one does not', () => {
  const c = { kind: 'state', is: 'has_fuel', entity: 'stone-furnace', count: 2 } as const;
  const m = new Memory();
  hover(m, 'a', { ...furnace, fuel: [{ name: 'coal', count: 4 }] }, 10);
  hover(m, 'b', { name: 'stone-furnace', position: { x: 9, y: 9 } }, 10); // no fuel field at all
  let v = run1(c, m, 20);
  assert.equal(v.status, 'not_done');
  assert.match(v.reason, /1 of 2 stone-furnace with fuel/);
  hover(m, 'b', { name: 'stone-furnace', position: { x: 9, y: 9 }, fuel: [{ name: 'wood', count: 0 }] }, 20);
  assert.equal(run1(c, m, 30).status, 'not_done'); // a zero count is empty
  hover(m, 'b', { name: 'stone-furnace', position: { x: 9, y: 9 }, fuel: [{ name: 'wood', count: 1 }] }, 30);
  assert.equal(run1(c, m, 40).status, 'done'); // exactly the count
  v = run1(c, m, 340); // 'a' is 330 ticks old, 'b' 310: both stale
  assert.deepEqual([v.status, v.look], ['unknown', 'look_at']);
});

test('working_count: counts machines with status working', () => {
  const c = { kind: 'state', is: 'working_count', entity: 'burner-mining-drill', count: 2 } as const;
  const m = new Memory();
  hover(m, 'a', drill({ status: 'working' }), 10);
  hover(m, 'b', drill({ status: 'no_fuel' }), 10);
  assert.equal(run1(c, m, 20).status, 'not_done');
  assert.match(run1(c, m, 20).reason, /1 of 2 burner-mining-drill working/);
  hover(m, 'b', drill({ status: 'working' }), 20);
  assert.equal(run1(c, m, 30).status, 'done');
  assert.equal(run1(c, new Memory(), 30).status, 'unknown');
  assert.equal(run1(c, m, 30 + 301).status, 'unknown');
});

test('research started and done: the screen look, the HUD glance, stale and never looked at', () => {
  const started: Extract<Check, { is: 'research' }> = { kind: 'state', is: 'research', tech: 'automation', state: 'started' };
  const done: Extract<Check, { is: 'research' }> = { ...started, state: 'done' };
  const m = new Memory();
  assert.deepEqual([run1(started, m, 10).status, run1(started, m, 10).look], ['unknown', 'look_research']);
  assert.deepEqual([run1(done, m, 10).status, run1(done, m, 10).look], ['unknown', 'look_technologies']);
  m.remember('research', 'me', null, clock(10)); // the HUD shows nothing researched now
  assert.equal(run1(started, m, 20).status, 'not_done');
  m.remember('research', 'me', { name: 'automation', progress: 0.1 }, clock(20));
  assert.equal(run1(started, m, 30).status, 'done');
  assert.equal(run1(started, m, 30 + 601).status, 'unknown'); // the glance is stale
  m.remember('technologies', 'me', { current: null, queue: ['logistics', 'automation'], available: [], by_action: [], researched: ['steam-power'] }, clock(100));
  assert.equal(run1(started, m, 110).status, 'done'); // queued counts
  assert.equal(run1(done, m, 110).status, 'not_done');
  assert.match(run1(done, m, 110).reason, /automation is not researched yet/);
  m.remember('technologies', 'me', { current: { name: 'logistics', progress: 0 }, queue: ['logistics'], available: [], by_action: [], researched: ['automation'] }, clock(200));
  assert.equal(run1(done, m, 210).status, 'done');
  assert.equal(run1(started, m, 210).status, 'done'); // finished counts as started
  const v = run1(done, m, 200 + 601);
  assert.deepEqual([v.status, v.look], ['unknown', 'look_technologies']);
  assert.match(v.reason, /ticks old/);
  m.remember('technologies', 'me', { current: null, queue: [], available: [] , by_action: [] }, clock(900)); // a view without the researched list
  assert.equal(run1(done, m, 910).status, 'unknown');
});

test('rate stays unknown and says why: no production statistics look exists', () => {
  const v = run1({ kind: 'rate', item: 'iron-plate', perMinute: 30, windowMinutes: 5 }, new Memory(), 100);
  assert.equal(v.status, 'unknown');
  assert.match(v.reason, /production statistics look/);
});

test('the loader checks the new fields and the later reason', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-v2-'));
  const doc = (g: unknown) => JSON.stringify({ name: 'x', version: 1, text: 't', profile: {}, goals: [g] });
  const bad = (g: unknown, re: RegExp) => { fs.writeFileSync(path.join(dir, 'x.json'), doc(g)); assert.throws(() => loadCharter('x', dir), (e: Error) => re.test(e.message) && !e.message.includes('\n')); };
  const leaf = (check: unknown, extra = {}) => ({ id: 'a', title: 'a', kind: 'task', check, ...extra });
  try {
    bad(leaf({ kind: 'state', is: 'output_into', entity: 'd', into: [], count: 1 }), /into must be a list/);
    bad(leaf({ kind: 'state', is: 'output_into', entity: 'd', into: ['f'], count: 0 }), /count must be a number above 0/);
    bad(leaf({ kind: 'state', is: 'on_resource', entity: 'd', count: 1 }), /resource is missing/);
    bad(leaf({ kind: 'state', is: 'has_fuel', entity: 'd' }), /count must be/);
    bad(leaf({ kind: 'state', is: 'working_count', count: 1 }), /entity is missing/);
    bad(leaf({ kind: 'state', is: 'research', tech: 'x', state: 'maybe' }), /started or done/);
    bad(leaf({ kind: 'event', name: 'e' }, { later: '' }), /later must be the reason/);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

// ---------- the v2 charter ----------

test('burner-city-2 loads, starts at the iron drills, keeps power as a later goal; v1 is unchanged', () => {
  const c = loadCharter('burner-city-2');
  assert.equal(next(c, new Map())!.id, 'iron-drills-placed');
  const later = c.goals.find((g) => g.later)!;
  assert.equal(later.id, 'power-later');
  assert.match(later.later!, /rotation/);
  const results = evaluate(c, { memory: new Memory(), events: [], tick: 0 });
  assert.ok(results.has('automation-done')); // checked and shown
  const yes: Verdict = { status: 'done', reason: 'x' };
  const done = new Map<string, Verdict>([...results].map(([k, v]) => [k, k === 'power-later' || k === 'burner-city-2' ? v : yes]));
  const all = new Map<string, Verdict>([...results.keys()].map((k) => [k, yes]));
  assert.equal(next(c, all), undefined);
  assert.equal(next(c, new Map([...done, ['automation-started', results.get('automation-started')!]]))!.id, 'automation-started');
  assert.equal(next(c, new Map<string, Verdict>([...all, ['power-later', { status: 'not_done', reason: 'x' }]])), undefined); // a later goal is never handed out
  const v1 = loadCharter('burner-city');
  assert.equal(v1.version, 1);
  assert.deepEqual(v1.goals[0].children!.map((g) => g.id), ['furnace-placed', 'drill-placed', 'drill-working', 'furnace-smelting', 'iron-plates']);
  for (const g of c.goals[0].children!.flatMap((m) => m.children!)) assert.ok(howChecked(g).startsWith('when '), g.id);
});

// ---------- done detection ----------

const SYS = 'S';
function loopRig(model: Model, o: { maxSteps?: number; tracer?: ReturnType<typeof createTracer> } = {}) {
  const spans: SpanRecord[] = [];
  const records: ModelRecord[] = [];
  const tracer = o.tracer ?? createTracer({ sink: (r) => spans.push(r), record: (r) => records.push(r) });
  const hands = fakeHands().hands;
  const go = (goal = 'do it'): Promise<Outcome> => runTask({ agent: 'a1', goal, system: SYS, model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer, maxSteps: o.maxSteps ?? 5, timeoutMs: 5000 });
  return { go, spans, records };
}

test('finish_task ends the task at once with the claim; calls after it in the same turn are skipped', async () => {
  const model = new ScriptedModel([calls([['glance', {}], ['finish_task', { status: 'done', reason: ' placed both drills ' }], ['glance', {}]]), say('never asked')]);
  const r = loopRig(model);
  const out = await r.go();
  assert.equal(out.kind, 'done');
  if (out.kind !== 'done') return;
  assert.deepEqual(out.claim, { status: 'done', reason: 'placed both drills' });
  assert.equal(out.problem, false);
  assert.equal(out.text, 'placed both drills');
  assert.equal(model.requests.length, 1);
  const results = (out.messages[out.messages.length - 1].content as any[]);
  assert.equal(results.length, 3); // every tool_use has a result
  assert.equal(results[2].is_error, true);
  assert.match(results[2].content, /skipped: the task ended/);
  const task = r.spans.find((s) => s.name === 'task')!;
  assert.deepEqual([task.attributes['swarm.outcome'], task.attributes['swarm.claim_status'], task.attributes['swarm.claim_reason']], ['done', 'done', 'placed both drills']);
});

test('finish_task blocked is a problem; a bad call does not end the task', async () => {
  const blocked = await loopRig(new ScriptedModel([calls([['finish_task', { status: 'blocked', reason: 'no iron on screen' }]])])).go();
  assert.ok(blocked.kind === 'done' && blocked.problem && blocked.claim?.status === 'blocked');
  const model = new ScriptedModel([
    calls([['finish_task', { status: 'finished', reason: 'x' }]]), // not in the enum
    calls([['finish_task', { status: 'done', reason: '   ' }]]), // no reason
    say('plain end'),
  ]);
  const out = await loopRig(model).go();
  assert.ok(out.kind === 'done' && out.claim === undefined && out.text === 'plain end' && out.steps === 3);
});

test('a task that reaches its step cap is recorded as capped, not as an error', async () => {
  const model = new ScriptedModel(Array.from({ length: 4 }, () => calls([['glance', {}]])));
  const r = loopRig(model, { maxSteps: 2 });
  const out = await r.go();
  assert.ok(out.kind === 'stopped' && out.reason === 'max_steps');
  const task = r.spans.find((s) => s.name === 'task')!;
  assert.equal(task.attributes['swarm.outcome'], 'capped');
  assert.equal(task.attributes['swarm.stop_reason'], 'max_steps');
  assert.notEqual(task.status.code, 'ERROR');
  // other stops stay errors
  const r2 = loopRig(new ScriptedModel([]));
  await r2.go();
  const t2 = r2.spans.find((s) => s.name === 'task')!;
  assert.deepEqual([t2.attributes['swarm.outcome'], t2.status.code], ['stopped', 'ERROR']);
});

// ---------- the driver with claims ----------

const tiny: Charter = charterOf([{ id: 'root', title: 'Root', kind: 'milestone', children: [
  task('wood', { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 }),
  task('stone', { kind: 'state', is: 'inventory_at_least', item: 'stone', count: 3 }),
] }]);

function driverRig(tasks: { model: ScriptedModel; look?: Record<string, number> }[], opts: { maxAttempts?: number } = {}) {
  const memory = new Memory();
  const spans: SpanRecord[] = [];
  const goals: string[] = [];
  const records: ModelRecord[] = [];
  const tracer = createTracer({ sink: (r) => spans.push(r), record: (r) => records.push(r) });
  let tick = 100, i = 0;
  const hands = fakeHands().hands;
  const go = (): Promise<CharterResult> => runCharter({
    agent: 'a1', charter: tiny, memory, events: [], tracer, clock: { tick: async () => (tick += 10) }, limits: opts,
    runOne: async (goal, t) => {
      goals.push(goal);
      const k = tasks[i++];
      if (k.look) memory.remember('inventory', 'me', Object.entries(k.look).map(([name, count]) => ({ name, count })), { tick, wall: 0 });
      return runTask({ agent: 'a1', goal, system: SYS, model: k.model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 });
    },
  });
  return { go, spans, goals, records };
}
const finish = (status: string, reason: string) => new ScriptedModel([calls([['finish_task', { status, reason }]])]);

test('a done claim that the checks confirm is recorded next to them; a false one is told so and retried', async () => {
  const r = driverRig([
    { model: finish('done', 'two wood'), look: { wood: 2 } },
    { model: finish('done', 'I have stone'), look: { wood: 2 } }, // claims done, the check says 0 of 3
    { model: finish('done', 'three stone'), look: { wood: 2, stone: 3 } },
  ]);
  const out = await r.go();
  assert.equal(out.outcome, 'complete');
  assert.deepEqual(out.claims.map((c) => [c.goal, c.status, c.check]), [['wood', 'done', 'done'], ['stone', 'done', 'not_done'], ['stone', 'done', 'done']]);
  assert.match(out.claims[1].checkReason, /0 of 3 stone/);
  assert.match(r.goals[2], /last attempt reported: you declared this done, but the check says not_done: 0 of 3 stone/);
  const claim = r.spans.filter((s) => s.name === 'claim')[1];
  assert.deepEqual([claim.attributes['swarm.goal_id'], claim.attributes['swarm.claim_status'], claim.attributes['swarm.check_status']], ['stone', 'done', 'not_done']);
  const charter = r.spans.find((s) => s.name === 'charter')!;
  assert.match(String(charter.attributes['swarm.claim.stone']), /done: three stone \| check done/);
  assert.match(goalText(tiny, tiny.goals[0].children![0], undefined), /call finish_task/);
});

test('a blocked claim stops the charter run with the reason', async () => {
  const r = driverRig([{ model: finish('blocked', 'no trees anywhere') }, { model: finish('done', 'never') }]);
  const out = await r.go();
  assert.equal(out.outcome, 'blocked');
  assert.equal(out.tasks, 1);
  assert.match(out.detail, /wood: no trees anywhere/);
  const lines = describeCharter(out, tiny, 'T');
  assert.match(lines[0], /^blocked: the operator declared wood: no trees anywhere/);
  assert.ok(lines.some((l) => /^claim wood: blocked/.test(l)));
});

test('a capped task is an attempt, not an error: the run goes on and ends stuck after three', async () => {
  const spin = () => new ScriptedModel(Array.from({ length: 3 }, () => calls([['glance', {}]])));
  const r = driverRig([{ model: spin() }, { model: spin() }, { model: spin() }]);
  const out = await r.go();
  assert.deepEqual([out.outcome, out.tasks, out.capped], ['stuck', 3, 3]);
  assert.match(r.goals[1], /last attempt reported: the last attempt reached its limit of 3 steps/);
  assert.equal(r.spans.filter((s) => s.name === 'task' && s.attributes['swarm.outcome'] === 'capped').length, 3);
  assert.equal(r.spans.find((s) => s.name === 'charter')!.attributes['swarm.capped_tasks'], 3);
});

test('the complete line counts exactly the goals the tree lists', async () => {
  const r = driverRig([{ model: finish('done', 'w'), look: { wood: 2 } }, { model: finish('done', 's'), look: { wood: 2, stone: 3 } }]);
  const out = await r.go();
  const lines = describeCharter(out, tiny, 'T');
  assert.match(lines[0], /all 3 goals done \(2 tasks, 1 milestones\)/);
  assert.equal(out.goals.length, 3);
  assert.equal(lines.filter((l) => /^\s*\[done\]/.test(l)).length, 3);
});

test('a later goal does not stop a run from completing, and the line says how many stay open', async () => {
  const c: Charter = charterOf([
    { id: 'now', title: 'Now', kind: 'milestone', children: [task('wood', { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 })] },
    { id: 'power', title: 'Power', kind: 'milestone', later: 'no hands for it', children: [task('pump', { kind: 'state', is: 'seen_at_least', entity: 'offshore-pump', count: 1 })] },
  ]);
  const memory = new Memory();
  memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick: 1, wall: 0 });
  const out = await runCharter({ agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 5 }, runOne: async () => { throw new Error('nothing to hand out'); } });
  assert.equal(out.outcome, 'complete');
  assert.match(out.detail, /all 2 goals not marked later done \(1 tasks, 1 milestones\); 2 later goals open/);
  assert.equal(out.goals.find((g) => g.id === 'pump')!.status, 'unknown');
});

// ---------- trace text and the replay sidecar ----------

test('a chat span carries the model text and the tool calls it chose, cut to a sane size', async () => {
  const long = 'x'.repeat(5000);
  const model = new ScriptedModel([
    { ...calls([['glance', {}], ['chat', { text: long }]]), content: [{ type: 'text', text: 'Looking around first. ' + long }, { type: 'tool_use', id: 't1', name: 'glance', input: {} }, { type: 'tool_use', id: 't2', name: 'chat', input: { text: long } }] },
    say('done'),
  ]);
  const r = loopRig(model);
  await r.go();
  const chats = r.spans.filter((s) => s.name.startsWith('chat '));
  assert.equal(chats.length, 2);
  const a = chats[0].attributes;
  assert.match(String(a['swarm.text']), /^Looking around first\. x+$/);
  assert.equal(String(a['swarm.text']).length, 1500);
  const tc = a['swarm.tool_calls'] as string[];
  assert.equal(tc.length, 2);
  assert.equal(tc[0], 'glance({})');
  assert.ok(tc[1].startsWith('chat({"text":"xxx') && tc[1].length === 300);
  assert.equal(chats[1].attributes['swarm.text'], 'done');
  assert.deepEqual(chats[1].attributes['swarm.tool_calls'], []);
});

test('the sidecar holds each request once and each response in full, and replays to the same outcome', async () => {
  const script = () => new ScriptedModel([calls([['glance', {}]]), calls([['look_inventory', {}]]), say('all done')]);
  const live = loopRig(script());
  const out = await live.go('find out');
  assert.equal(live.records.length, 3);
  const [r1, r2, r3] = live.records;
  assert.deepEqual([r1.step, r2.step, r3.step], [1, 2, 3]);
  assert.equal(r1.request.from, 0);
  assert.equal(r1.request.system, SYS);
  assert.ok(r1.request.tools!.length > 20);
  assert.equal(r1.request.messages.length, 1);
  assert.equal(r2.request.system, undefined); // only the first call carries the prompt and tools
  assert.equal(r2.request.from, 1);
  assert.deepEqual(r2.request.messages.map((m) => m.role), ['assistant', 'user']); // what was added since
  assert.deepEqual(r3.request.messages.map((m) => m.role), ['assistant', 'user']);
  assert.deepEqual(r1.response!.content, [{ type: 'tool_use', id: 't1', name: 'glance', input: {} }]);
  assert.equal(r1.spanId, live.spans.filter((s) => s.name.startsWith('chat '))[0].spanId);
  assert.notEqual(r1.request.hash, r2.request.hash);
  // replay: the same task through the same fake player with the recorded answers
  const again = loopRig(replayModel(live.records));
  const out2 = await again.go('find out');
  assert.ok(out.kind === 'done' && out2.kind === 'done');
  assert.equal(out2.text, 'all done');
  assert.equal(out2.steps, out.steps);
  assert.equal(out2.costUsd, out.costUsd);
  // a changed request is refused
  const other = loopRig(replayModel(live.records));
  const bad = await other.go('a different goal');
  assert.ok(bad.kind === 'stopped' && bad.reason === 'model_error' && /differs from the recording/.test(bad.detail));
});

test('a failed model call leaves nothing in the sidecar', async () => {
  const { ModelError } = await import('../../src/model.ts');
  const r = loopRig(new ScriptedModel([new ModelError('api', 'boom')]));
  await r.go();
  assert.equal(r.records.length, 0);
});

test('fileTracer writes AGENT.model.jsonl beside the trace and never hands model calls to the second sink', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-sidecar-'));
  try {
    const seen: string[] = [];
    const { tracer, file, modelFile } = fileTracer(dir, 'r1', 'a1', (s) => seen.push(s.name));
    assert.equal(modelFile, path.join(dir, 'r1', 'a1.model.jsonl'));
    const r = loopRig(new ScriptedModel([calls([['glance', {}]]), say('ok')]), { tracer });
    await r.go();
    const recs = loadModelRecords(modelFile);
    assert.equal(recs.length, 2);
    assert.ok(recs[0].request.tools && recs[0].response);
    assert.ok(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).every((l) => !l.includes('"request"'))); // not in the trace file
    assert.ok(seen.length > 0 && seen.every((n) => !n.includes('model'))); // spans only
    const replayed = await loopRig(replayModel(recs)).go();
    assert.equal(replayed.kind, 'done');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
