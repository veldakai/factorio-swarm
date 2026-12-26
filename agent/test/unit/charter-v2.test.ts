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
import { evaluate, latchOf, loadCharter, next, rateChecks, type Charter, type Check, type Goal, type LookSample, type Verdict } from '../../src/goals.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { describeOutcome, failedRun, summaryLine } from '../../src/run.ts';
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
  assert.equal(run1(c, m, 160 + 7201).status, 'done'); // position and drop target do not age: the looks hold until a look shows otherwise
});

test('an entity may be a list of names: holds_item and seen_at_least accept any of them', () => {
  const m = new Memory();
  const chest = (name: string, coal: number) => ({ name, type: 'container', position: { x: 4, y: 4 }, contents: [{ name: 'coal', count: coal }] });
  const hold: Check = { kind: 'state', is: 'holds_item', entity: ['wooden-chest', 'iron-chest'], item: 'coal', min: 10, count: 1 };
  let v = run1(hold, m, 100);
  assert.deepEqual([v.status, v.look], ['unknown', 'look_at']);
  assert.match(v.reason, /no wooden-chest or iron-chest looked at/);
  hover(m, 'c', chest('iron-chest', 9), 100);
  assert.equal(run1(hold, m, 110).status, 'not_done'); // 9 is under 10
  hover(m, 'c', chest('iron-chest', 10), 120);
  v = run1(hold, m, 130);
  assert.equal(v.status, 'done'); // exactly the minimum
  assert.match(v.reason, /1 of 1 wooden-chest or iron-chest holding 10 or more coal/);
  assert.equal(run1({ ...hold, entity: 'wooden-chest' }, m, 130).status, 'unknown'); // the single name still means that name only
  const seen: Check = { kind: 'state', is: 'seen_at_least', entity: ['wooden-chest', 'iron-chest'], count: 2 };
  m.remember('around', 'k', { entities: [{ name: 'iron-chest' }, { name: 'wooden-chest' }, { name: 'stone-furnace' }] }, clock(100));
  assert.equal(run1(seen, m, 110).status, 'done');
  assert.equal(run1({ ...seen, count: 3 }, m, 110).status, 'not_done');
});

test('shared fixture: the agent check gives the verdicts of any-chest-case.json', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'any-chest-case.json'), 'utf8'));
  for (const c of fx.cases) {
    const m = new Memory();
    c.entities.forEach((e: { name: string; coal: number }, i: number) => {
      hover(m, 'e' + i, { name: e.name, type: 'container', position: { x: i, y: 0 }, contents: e.coal ? [{ name: 'coal', count: e.coal }] : [] }, 100);
    });
    assert.equal(run1(fx.holds, m, 110).status === 'done', c.holds, 'holds: ' + c.name);
    m.remember('around', 'k', { entities: c.entities.map((e: { name: string }) => ({ name: e.name })) }, clock(100));
    assert.equal(run1(fx.seen, m, 110).status === 'done', c.seen, 'seen: ' + c.name);
  }
});

test('a charter file accepts a list of entity names for those two kinds and rejects an empty or mixed one', () => {
  const doc = (entity: unknown) => JSON.stringify({ name: 'x', version: 1, text: 't', profile: {}, goals: [{ id: 'a', title: 'a', kind: 'task', check: { kind: 'state', is: 'seen_at_least', entity, count: 1 } }] });
  const load = (entity: unknown) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ent-')); fs.writeFileSync(path.join(d, 'x.json'), doc(entity)); try { return loadCharter('x', d); } finally { fs.rmSync(d, { recursive: true }); } };
  assert.equal(load(['wooden-chest', 'iron-chest']).goals.length, 1);
  assert.throws(() => load([]), /entity must be a name or a list of names/);
  assert.throws(() => load(['a', 3]), /entity must be a name or a list of names/);
  const c = loadCharter('burner-city-2');
  assert.equal(c.version, 2);
  const flat = JSON.stringify(c);
  assert.doesNotMatch(flat, /Place a wooden chest/);
  assert.match(flat, /"entity":\["wooden-chest","iron-chest"\]/);
});

test('output_into: a stale look that could make the count gives unknown, a fresh failure does not', () => {
  const c: Extract<Check, { is: 'output_into' }> = { kind: 'state', is: 'output_into', entity: 'burner-mining-drill', into: ['stone-furnace'], count: 1 };
  const m = new Memory();
  hover(m, 'old', drill({}), 100); // stale by tick 7301, dropped on the ground then (a teammate may have aimed it since)
  hover(m, 'new', drill({ position: { x: 3, y: 3 } }), 7250); // fresh, drops on the ground
  const v = run1(c, m, 7301);
  assert.deepEqual([v.status, v.look], ['unknown', 'look_at']);
  assert.match(v.reason, /1 look at a burner-mining-drill is stale/);
  hover(m, 'new', drill({ drop_target: furnace }), 7280);
  assert.equal(run1(c, m, 7301).status, 'done');
  assert.equal(run1({ ...c, count: 2 }, m, 7301).status, 'unknown'); // 1 fresh + 1 stale could make 2: look again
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
  assert.equal(run1(c, m, 7300).status, 'done'); // the ore under a drill does not age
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
  assert.equal(run1(c, m, 20 + 7201).status, 'done'); // 'a' is past the window but reckoned (4 coal, 44 s each); 'b' is fresh
  v = run1(c, m, 30 + 7201); // 'b' has one item: nothing to reckon with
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
  assert.equal(run1(c, m, 30 + 7201).status, 'unknown');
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
  assert.equal(run1(started, m, 30 + 601).status, 'done'); // started once seen stays started: the stale glance still counts
  m.remember('technologies', 'me', { current: null, queue: ['logistics', 'automation'], available: [], by_action: [], researched: ['steam-power'] }, clock(100));
  assert.equal(run1(started, m, 110).status, 'done'); // queued counts
  assert.equal(run1(done, m, 110).status, 'not_done');
  assert.match(run1(done, m, 110).reason, /automation is not researched yet/);
  m.remember('technologies', 'me', { current: { name: 'logistics', progress: 0 }, queue: ['logistics'], available: [], by_action: [], researched: ['automation'] }, clock(200));
  assert.equal(run1(done, m, 210).status, 'done');
  assert.equal(run1(started, m, 210).status, 'done'); // finished counts as started
  assert.equal(run1(done, m, 200 + 7201).status, 'done'); // finished stays finished, however old the look
  m.remember('technologies', 'me', { current: null, queue: [], available: [] , by_action: [] }, clock(900)); // a view without the researched list
  const v = run1(done, m, 910); // the list is gone with the overwritten look (the driver's latch keeps a goal that was done)
  assert.deepEqual([v.status, v.look], ['unknown', 'look_technologies']);
});

test('rate stays unknown until the production window was looked at, and says which look', () => {
  const v = run1({ kind: 'rate', item: 'iron-plate', perMinute: 30, windowMinutes: 5 }, new Memory(), 100);
  assert.equal(v.status, 'unknown');
  assert.match(v.reason, /production never looked at/);
  assert.equal(v.look, 'look_production 10m');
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

test('a goes_on claim is no block and no false done: the next attempt hears it as it was said', async () => {
  const r = driverRig([{ model: finish('goes_on', 'one of two carried') }, { model: finish('done', 'w'), look: { wood: 2 } }, { model: finish('done', 's'), look: { wood: 2, stone: 3 } }]);
  const out = await r.go();
  assert.deepEqual([out.outcome, out.claims[0].status], ['complete', 'goes_on']);
  assert.match(r.goals[1], /last attempt reported: one of two carried/);
  assert.doesNotMatch(r.goals[1], /you declared this/);
});

test('a blocked claim is one attempt: retried with the reason, and the run ends blocked at the attempt limit', async () => {
  const r = driverRig([{ model: finish('blocked', 'no trees anywhere') }, { model: finish('blocked', 'still none') }, { model: finish('blocked', 'none at all') }]);
  const out = await r.go();
  assert.equal(out.outcome, 'blocked');
  assert.equal(out.tasks, 3);
  assert.match(out.detail, /wood: none at all \(declared blocked in 3 attempts\)/);
  assert.match(r.goals[1], /last attempt reported: you declared this blocked: no trees anywhere/);
  const lines = describeCharter(out, tiny, 'T');
  assert.match(lines[0], /^blocked: the operator declared wood: none at all/);
  assert.equal(lines.filter((l) => /^claim wood: blocked/.test(l)).length, 3);
  // one blocked claim followed by success completes the run
  const ok = await driverRig([{ model: finish('blocked', 'x') }, { model: finish('done', 'w'), look: { wood: 2 } }, { model: finish('done', 's'), look: { wood: 2, stone: 3 } }]).go();
  assert.equal(ok.outcome, 'complete');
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

// ---------- later additions: reserve, sustained, final check, in-task latching, exit codes, looks ----------

test('has_fuel with min counts the items, holds_item counts contents and fuel, output_into on a resource ties the drill to its ore', () => {
  const m = new Memory();
  hover(m, 'a', { ...furnace, fuel: [{ name: 'coal', count: 3 }, { name: 'wood', count: 2 }] }, 10);
  const fuel = (min: number): Check => ({ kind: 'state', is: 'has_fuel', entity: 'stone-furnace', count: 1, min });
  assert.equal(run1(fuel(5), m, 20).status, 'done'); // 3 + 2 = exactly 5
  assert.equal(run1(fuel(6), m, 20).status, 'not_done');
  assert.match(run1(fuel(6), m, 20).reason, /with 6 or more fuel/);
  hover(m, 'chest', { name: 'wooden-chest', position: { x: 0, y: 5 }, contents: [{ name: 'coal', count: 10 }, { name: 'wood', count: 99 }] }, 10);
  const held = (min: number): Check => ({ kind: 'state', is: 'holds_item', entity: 'wooden-chest', item: 'coal', min, count: 1 });
  assert.equal(run1(held(10), m, 20).status, 'done');
  assert.equal(run1(held(11), m, 20).status, 'not_done');
  assert.equal(run1(held(1), new Memory(), 20).status, 'unknown');
  const into: Check = { kind: 'state', is: 'output_into', entity: 'burner-mining-drill', on: 'iron-ore', into: ['stone-furnace'], count: 1 };
  hover(m, 'd1', drill({ drop_target: furnace, mining_target: { name: 'coal', position: { x: 0, y: 0 } } }), 10); // feeds a furnace, but from coal
  assert.equal(run1(into, m, 20).status, 'not_done');
  hover(m, 'd2', drill({ position: { x: 8, y: 8 }, mining_target: { name: 'iron-ore', position: { x: 8, y: 8 } } }), 10); // on iron, drops on the ground
  assert.equal(run1(into, m, 20).status, 'not_done');
  hover(m, 'd2', drill({ position: { x: 8, y: 8 }, drop_target: furnace, mining_target: { name: 'iron-ore', position: { x: 8, y: 8 } } }), 10);
  assert.equal(run1(into, m, 20).status, 'done');
});

// A sustained working check judges the looks over the window: two thirds working, never failed (no fuel, output full, two idle looks in a row).
function windowRig(count = 1) {
  const g: Goal = task('w', { kind: 'state', is: 'working_count', entity: 'stone-furnace', count }, { sustainMinutes: 2 });
  const c = charterOf([g]);
  const looks = new Map<string, LookSample[]>();
  const m = new Memory();
  const look = (key: string, tick: number, status: string, evalAt = tick) => {
    hover(m, key, { name: 'stone-furnace', position: { x: 0, y: 0 }, status }, tick);
    return evaluate(c, { memory: m, events: [], tick: evalAt, looks }).get('w')!;
  };
  return { look };
}

test('window: one idle look between two deliveries does not reset a working furnace; the exact two thirds pass', () => {
  const { look } = windowRig();
  assert.equal(look('f', 0, 'working').status, 'not_done');
  assert.equal(look('f', 3600, 'no_ingredients').status, 'not_done');
  const v = look('f', 7200, 'working'); // 2 of 3 working over exactly two minutes
  assert.equal(v.status, 'done');
  assert.match(v.reason, /1 of 1 stone-furnace working/);
});

test('window: below two thirds, or two idle looks in a row, does not pass; any no_fuel starts the window again', () => {
  const half = windowRig();
  half.look('f', 0, 'no_ingredients'); half.look('f', 2400, 'working'); half.look('f', 4800, 'no_ingredients');
  assert.equal(half.look('f', 7200, 'working').status, 'not_done'); // 2 of 4 working
  const two = windowRig();
  two.look('f', 0, 'working'); two.look('f', 3600, 'no_ingredients');
  assert.match(two.look('f', 5400, 'no_ingredients').reason, /1 stopped/);
  assert.equal(two.look('f', 7200, 'working').status, 'not_done');
  assert.equal(two.look('f', 14400, 'working').status, 'done'); // a fresh run of two minutes after the failure
  const fuel = windowRig();
  fuel.look('f', 0, 'working'); fuel.look('f', 3600, 'working'); fuel.look('f', 5000, 'no_fuel');
  assert.equal(fuel.look('f', 7200, 'working').status, 'not_done');
  assert.equal(fuel.look('f', 9000, 'working').status, 'not_done'); // 4000 ticks since the failure: not yet two minutes
  assert.equal(fuel.look('f', 12200, 'working').status, 'not_done');
  assert.equal(fuel.look('f', 14400, 'working').status, 'done'); // two minutes of looks since the failure
  const full = windowRig();
  full.look('f', 0, 'working'); full.look('f', 3600, 'working');
  assert.equal(full.look('f', 7200, 'full_output').status, 'not_done');
});

test('window: the newest look must be fresh, and count machines must each hold', () => {
  const s = windowRig();
  s.look('f', 0, 'working'); s.look('f', 3600, 'working');
  assert.equal(s.look('f', 7200, 'working', 7200 + 7201).status, 'unknown'); // looked at long ago
  const two = windowRig(2);
  for (const t of [0, 3600, 7200]) { two.look('a', t, 'working'); two.look('b', t, t === 3600 ? 'no_ingredients' : 'working'); }
  assert.equal(two.look('b', 7200, 'working').status, 'done'); // b had one idle look: still holds
  const bad = windowRig(2);
  for (const t of [0, 3600, 7200]) { bad.look('a', t, 'working'); bad.look('b', t, t === 7200 ? 'no_fuel' : 'working'); }
  assert.equal(bad.look('b', 7200, 'no_fuel').status, 'not_done');
});

test('a sustained goal needs the check to hold at every evaluation for the window; a failure restarts the count, stale looks do not count', () => {
  const g: Goal = task('s', { kind: 'state', is: 'has_fuel', entity: 'stone-furnace', count: 1 }, { sustainMinutes: 2 });
  const c = charterOf([g]);
  const since = new Map<string, number>();
  const m = new Memory();
  const at2 = (tick: number, fuelled = true) => hover(m, 'f', { name: 'stone-furnace', position: { x: 0, y: 0 }, fuel: fuelled ? [{ name: 'coal', count: 5 }] : [] }, tick);
  const ev1 = (tick: number) => evaluate(c, { memory: m, events: [], tick, since }).get('s')!;
  at2(0); assert.equal(ev1(10).status, 'not_done');
  assert.match(ev1(10).reason, /held 0\.0 of 2 game minutes/);
  at2(3600); assert.equal(ev1(3610).status, 'not_done'); // a minute
  at2(7210); assert.equal(ev1(7210).status, 'done'); // 7200 ticks since the first done sample: exactly the window
  assert.match(ev1(7210).reason, /held 2 game minutes/);
  at2(7300, false); assert.match(ev1(7300).reason, /count restarts/);
  at2(7400); assert.equal(ev1(7400).status, 'not_done'); // started again
  assert.equal(ev1(7400 + 7201 + 7200).status, 'unknown'); // the look is stale: neither counted nor reset
  assert.equal(since.get('s'), 7400);
  assert.match(howChecked(g), /game minutes of looking again/);
  assert.throws(() => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sus-')); fs.writeFileSync(path.join(d, 'x.json'), JSON.stringify({ name: 'x', version: 1, text: 't', profile: {}, goals: [{ id: 'a', title: 'a', kind: 'task', sustainMinutes: 0, check: { kind: 'event', name: 'e' } }] })); try { loadCharter('x', d); } finally { fs.rmSync(d, { recursive: true }); } }, /sustainMinutes must be/);
});

test('each check kind is latched or final', () => {
  const st = (is: string, extra: object = {}) => ({ kind: 'state', is, ...extra }) as Check;
  for (const is of ['inventory_at_least', 'seen_at_least', 'on_resource']) assert.equal(latchOf(st(is)), 'latched', is);
  for (const is of ['has_fuel', 'holds_item', 'working_count', 'output_into', 'machine_status']) assert.equal(latchOf(st(is)), 'final', is);
  assert.equal(latchOf(st('research', { state: 'started' })), 'latched');
  assert.equal(latchOf(st('research', { state: 'done' })), 'latched');
  assert.equal(latchOf({ kind: 'event', name: 'e' }), 'latched');
});

const fakeOutcome = (): Outcome => ({ kind: 'done', text: 'ok', problem: false, steps: 1, costUsd: 0, messages: [] });

test('a look inside a task latches a goal and stops the task the moment its check turns done', async () => {
  const model = new ScriptedModel([calls([['look_inventory', {}]]), say('never asked')]);
  const memory = new Memory();
  const one: Charter = charterOf([task('wood', { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 })]);
  let tick = 0;
  const events: any[] = [];
  const out = await runCharter({
    agent: 'a1', charter: one, memory, events, tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick += 5) },
    runOne: (goal, t, hooks) => {
      memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick: 1, wall: 0 });
      return runTask({ agent: 'a1', goal, system: SYS, model, tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 5, timeoutMs: 5000, afterTool: hooks.afterTool });
    },
  });
  assert.equal(out.outcome, 'complete');
  assert.equal(out.steps, 1);
  assert.equal(model.requests.length, 1);
  assert.deepEqual(events.filter((e) => e.name === 'goal_done').map((e) => e.data.id), ['wood']);
});

test('the final check: a final goal that was true once but is not now is handed out again, and the run completes only when it holds', async () => {
  const c: Charter = charterOf([
    task('wood', { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 }),
    task('burn', { kind: 'state', is: 'working_count', entity: 'burner-mining-drill', count: 1 }, { title: 'Keep a drill working' }),
  ]);
  const memory = new Memory();
  let tick = 0, n = 0;
  const goals: string[] = [];
  const spans: SpanRecord[] = [];
  const put = (status: string) => memory.remember('at', 'd', { name: 'burner-mining-drill', position: { x: 0, y: 0 }, status }, { tick, wall: 0 });
  const out = await runCharter({
    agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: (r) => spans.push(r) }), clock: { tick: async () => (tick += 5) },
    runOne: async (goal, _t, hooks) => {
      goals.push(goal);
      n++;
      if (n === 1) memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick, wall: 0 });
      if (n === 2) { put('working'); await hooks.afterTool('look_at'); put('no_fuel'); } // true in a look, gone by the end of the task
      if (n === 3) { put('working'); assert.equal(await hooks.afterTool('look_at'), 'stop'); }
      return fakeOutcome();
    },
  });
  assert.equal(out.outcome, 'complete');
  assert.equal(n, 3);
  assert.match(goals[2], /^Charter c v1/);
  assert.match(goals[2], /Final check/);
  assert.match(goals[2], /Keep a drill working/);
  assert.match(goals[2], /no_fuel|not working|0 of 1/);
  assert.ok(spans.some((s) => s.name === 'evaluate' && s.attributes['swarm.finals_open'] === 1));
  // and a final check that never holds ends the run stuck, not complete
  const stuck = await runCharter({
    agent: 'a1', charter: c, memory: (() => { const m = new Memory(); m.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick: 0, wall: 0 }); return m; })(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 1 },
    runOne: async (_g, _t, hooks) => { const m = new Memory(); void m; await hooks.afterTool('glance'); return fakeOutcome(); }, limits: { maxAttempts: 2 },
  });
  assert.equal(stuck.outcome, 'stuck');
  assert.match(stuck.detail, /^burn not done after 2 attempts/);
});

test('the goal text lists the charter in order with what is done', () => {
  const text = goalText(tiny, tiny.goals[0].children![1], undefined, undefined, ['[x] Carry 2 wood', '[ ] Carry 3 stone']);
  assert.match(text, /in this order \(x = done\):\n\[x\] Carry 2 wood\n\[ \] Carry 3 stone\nYour goal now/);
});

test('exit codes and the summary line: capped is not an error, blocked and stuck are', () => {
  assert.equal(failedRun('capped (max_steps): reached 3 steps'), undefined);
  assert.equal(failedRun('done: ok'), undefined);
  assert.equal(failedRun('complete: charter x v1, all done'), undefined);
  assert.match(failedRun('blocked: the operator declared wood: none')!, /blocked/);
  assert.match(failedRun('stuck: wood not done')!, /stuck/);
  assert.match(failedRun('stopped (budget): spend cap')!, /task stopped: budget/);
  const base = { steps: 3, costUsd: 0.1, messages: [] as any[] };
  assert.match(describeOutcome({ kind: 'stopped', reason: 'max_steps', detail: 'reached 3 steps', ...base }, 'T')[0], /^capped \(max_steps\)/);
  assert.match(describeOutcome({ kind: 'done', text: 'none', problem: true, claim: { status: 'blocked', reason: 'none' }, ...base }, 'T')[0], /^blocked: none/);
  assert.match(describeOutcome({ kind: 'done', text: 'x', problem: true, ...base }, 'T')[0], /^problem reported/);
  const line = summaryLine('complete', 21, 28, 228, 0.069, Date.now() - 1500);
  assert.match(line, /^summary outcome=complete goals=21\/28 steps=228 cost=0\.0690 seconds=[12]$/);
});

test('one entity hovered at two offsets is one fact, found again from either place', async () => {
  let tick = 100, current: any = null;
  const drillE = { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 3, y: 3 }, status: 'working' };
  const p: any = {
    name: 'a1',
    bridge: { raw: async (req: any) => ({ ok: true, result: req.code.includes('game.tick') ? String(tick) : JSON.stringify(current ?? {}) }) },
    view: async () => ({ render_mode: 'game', position: { x: 0, y: 0 }, zoom: 1 }),
    closeGui: async () => ({ ok: true }),
    until: async (read: () => Promise<any>, pred: (v: any) => boolean) => { const v = await read(); return { held: pred(v), value: v }; },
    hover: async (pos: { x: number; y: number }) => { current = Math.abs(pos.x - 3) <= 1 && Math.abs(pos.y - 3) <= 1 ? drillE : null; return { ok: true }; },
  };
  const looks = new Looks(p);
  const a = await looks.at({ position: { x: 2.5, y: 2.5 } });
  const b = await looks.at({ position: { x: 3.5, y: 3.5 } });
  assert.ok(a.ok && b.ok && !a.remembered && !b.remembered);
  assert.deepEqual(looks.memory.keys('at'), ['burner-mining-drill@3,3']);
  const c: Check = { kind: 'state', is: 'working_count', entity: 'burner-mining-drill', count: 2 };
  assert.equal(run1(c, looks.memory, 100).status, 'not_done'); // one drill, not two
  const again = await looks.at({ position: { x: 2.5, y: 2.5 } });
  assert.ok(again.ok && again.remembered);
  tick += 10;
  const other = await looks.at({ position: { x: 3.5, y: 3.5 } });
  assert.ok(other.ok && other.remembered); // no second hover for the other offset either
  looks.changed('at');
  const fresh = await looks.at({ position: { x: 2.5, y: 2.5 } });
  assert.ok(fresh.ok && !fresh.remembered);
});

test('wait_until seconds lets time pass and reports it in two lines', async () => {
  const t0 = Date.now();
  const r = await defaultTools().get('wait_until')!.run(fakeHands().hands, { until: 'seconds', what: '', where: '', count: 0, max_seconds: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.held, null);
  assert.match(String(r.result), /^Waited 1(\.0)? s \(plain time\)\.$/);
  assert.match(String(r.meanwhile), /^Meanwhile: no work; idle 1(\.0)? s \(nothing useful left to do \(no goal in hand\)\)\.$/);
  assert.ok(Date.now() - t0 >= 950);
});

test('the final phase makes the production look for the rate frames before calling the run complete', async () => {
  const c = charterOf([task('rate', { kind: 'rate', item: 'iron-plate', perMinute: 10, windowMinutes: 10 } as Check)]);
  const memory = new Memory();
  const looked: string[][] = [];
  memory.remember('production_10m', 'me', { frame: '10m', rows: [{ item: 'iron-plate', produced: 12, consumed: 0 }] }, clock(50)); // the goal holds at the start
  const out = await runCharter({
    agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 },
    lookProduction: async (frames) => { looked.push(frames); memory.remember('production_10m', 'me', { frame: '10m', rows: [{ item: 'iron-plate', produced: 12, consumed: 0 }] }, clock(100)); },
    runOne: async () => { throw new Error('no task should be handed out'); },
  });
  assert.deepEqual(looked, [['10m']]);
  assert.equal(out.outcome, 'complete');
});

test('rateChecks lists the rate goals of a charter, nested ones too', () => {
  const rate = { kind: 'rate', item: 'iron-plate', perMinute: 10, windowMinutes: 10 } as Check;
  const c = charterOf([{ id: 'm', title: 'm', kind: 'milestone', children: [task('rate', rate)] }]);
  assert.deepEqual(rateChecks(c), [rate]);
});

test('howChecked: a goal that names packs names them, not all inputs', () => {
  const lab = (packs?: string[]) => howChecked({ id: 'l', title: 'l', kind: 'task', check: { kind: 'state', is: 'runs_itself', entity: 'lab', count: 5, ...(packs ? { packs } : {}) } });
  assert.match(lab(['automation-science-pack']), /whose automation-science-pack arrive by themselves/);
  assert.doesNotMatch(lab(['automation-science-pack']), /all arrive/);
  assert.match(lab(), /whose inputs all arrive by themselves/);
});
