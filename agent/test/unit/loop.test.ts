// Unit tests: the agent loop with a scripted model and a fake player, and the trace it writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Budget } from '../../src/budget.ts';
import { runTask, type RunTaskOptions } from '../../src/loop.ts';
import { ModelError, ScriptedModel, calls, reply, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer, fileTracer, type SpanRecord } from '../../src/trace.ts';
import { fakeClock, fakeHands, sleep } from './helpers.ts';

function setup(model: ScriptedModel, over: Partial<RunTaskOptions> = {}, hands = fakeHands()) {
  const spans: SpanRecord[] = [];
  const opts: RunTaskOptions = {
    agent: 'a1', goal: 'get iron', system: 'SYS', model, tools: defaultTools(), hands: hands.hands,
    budget: new Budget({ capUsdPerHour: 100 }), tracer: createTracer({ sink: (r) => spans.push(r) }),
    maxSteps: 10, timeoutMs: 5000, ...over,
  };
  return { opts, spans, calls: hands.calls, run: () => runTask(opts) };
}
const results = (m: any): any[] => m.content;

test('a scripted multi-step task reaches done', async () => {
  const model = new ScriptedModel([
    calls([['glance', {}]]),
    calls([['walk_to', { x: 5, y: 6 }]]),
    say('Reached the ore; self_state shows me at 5,6.'),
  ]);
  const t = setup(model);
  const out = await t.run();
  assert.equal(out.kind, 'done');
  if (out.kind === 'done') {
    assert.equal(out.text, 'Reached the ore; self_state shows me at 5,6.');
    assert.equal(out.problem, false);
    assert.equal(out.steps, 3);
    assert.ok(out.costUsd > 0);
  }
  assert.deepEqual(t.calls.map((c) => c[0]), ['self', 'self', 'walkTo']); // glance, then where walk_to starts
  // The goal opens the conversation, and each request carries the history so far.
  assert.deepEqual(model.requests[0].messages, [{ role: 'user', content: 'get iron' }]);
  assert.equal(model.requests[0].system, 'SYS');
  assert.equal(model.requests[0].tools.length, defaultTools().specs().length);
  const last = model.requests[2].messages;
  assert.deepEqual(last.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  assert.equal(results(last[4])[0].tool_use_id, 't1');
  assert.match(results(last[4])[0].content, /"ok":true/);
});

test('a failing tool is reported back as an error result with the reason, not thrown', async () => {
  const model = new ScriptedModel([calls([['mine', { name: 'tree-01', x: 1, y: 1, reason: '' }]]), say('could not')]);
  const t = setup(model, {}, fakeHands({ mine: async () => ({ ok: false, reason: 'out of reach' }) }));
  const out = await t.run();
  assert.equal(out.kind, 'done');
  const r = results(model.requests[1].messages[2])[0];
  assert.equal(r.is_error, true);
  assert.match(r.content, /out of reach/);
  const tool = t.spans.find((s) => s.name === 'tool mine')!;
  assert.equal(tool.status.code, 'ERROR');
  assert.equal(tool.attributes['swarm.tool.ok'], false);
  assert.equal(tool.attributes['swarm.tool.reason'], 'out of reach');
});

test('a routine tool records the routine name and version on its span', async () => {
  const model = new ScriptedModel([calls([['gather', { resource: 'coal', count: 3 }], ['mine', { name: 'tree-01', x: 1, y: 1, reason: '' }]]), say('done')]);
  const t = setup(model, {}, fakeHands());
  await t.run();
  const g = t.spans.find((s) => s.name === 'tool gather')!;
  assert.equal(g.attributes['swarm.routine.name'], 'gather');
  assert.equal(g.attributes['swarm.routine.version'], 9);
  assert.equal(t.spans.find((s) => s.name === 'tool mine')!.attributes['swarm.routine.name'], undefined);
});

test('unknown tools, bad arguments and crashing tools become error results', async () => {
  const model = new ScriptedModel([
    calls([['teleport', {}], ['walk_to', { x: 'a', y: 1 }], ['chat', { text: 'hi', places: [] }]]),
    say('ok'),
  ]);
  const t = setup(model, {}, fakeHands({ chat: async () => { throw new Error('bridge gone'); } }));
  assert.equal((await t.run()).kind, 'done');
  const rs = results(model.requests[1].messages[2]);
  assert.match(rs[0].content, /unknown tool/);
  assert.match(rs[1].content, /bad arguments/);
  assert.match(rs[2].content, /tool crashed: bridge gone/);
  assert.ok(rs.every((r: any) => r.is_error));
  assert.deepEqual(t.calls.map((c) => c[0]), ['chat']); // invalid calls never reached the player
});

test('several tool calls in one turn run in order, never together, and come back in one user message', async () => {
  let active = 0, maxActive = 0;
  const order: string[] = [];
  const slow = (name: string) => async () => {
    active++; maxActive = Math.max(maxActive, active); order.push(name + ':start');
    await sleep(15);
    order.push(name + ':end'); active--;
    return { ok: true };
  };
  const model = new ScriptedModel([calls([['walk_to', { x: 1, y: 1 }], ['mine', { name: 'tree-01', x: 1, y: 1, reason: '' }], ['chat', { text: 'x', places: [] }]]), say('done')]);
  const t = setup(model, {}, fakeHands({ walkTo: slow('walk'), mine: slow('mine'), chat: slow('chat') }));
  await t.run();
  assert.equal(maxActive, 1);
  assert.deepEqual(order, ['walk:start', 'walk:end', 'mine:start', 'mine:end', 'chat:start', 'chat:end']);
  const msgs = model.requests[1].messages;
  assert.equal(msgs.length, 3); // goal, assistant turn, ONE user message
  assert.deepEqual(results(msgs[2]).map((r: any) => r.tool_use_id), ['t1', 't2', 't3']);
  assert.ok(results(msgs[2]).every((r: any) => r.type === 'tool_result'));
});

test('budget: the task pauses with a reason before the next call, and can resume later', async () => {
  const clock = fakeClock();
  const budget = new Budget({ capUsdPerHour: 0.01, now: clock.now });
  // 1M output tokens on Sonnet 5.5 costs $10, far over the cap.
  const dear = { usage: { input: 0, output: 1_000_000, cacheRead: 0, cacheWrite: 0 } };
  const model = new ScriptedModel([calls([['glance', {}]], dear), say('finished')]);
  const out = await setup(model, { budget }).run();
  assert.equal(out.kind, 'stopped');
  if (out.kind !== 'stopped') return;
  assert.equal(out.reason, 'budget');
  assert.match(out.detail, /spend cap reached/);
  assert.equal(model.requests.length, 1); // never silently continued
  assert.equal(out.resumeAtMs, clock.now() + 3_600_000);
  clock.advance(3_600_001);
  const again = await setup(model, { budget, resume: out.messages }).run();
  assert.equal(again.kind, 'done');
  assert.equal(model.requests[1].messages.length, 3); // goal, assistant turn, tool results: nothing lost
});

test('max steps ends the task with a reason', async () => {
  const model = new ScriptedModel(Array.from({ length: 5 }, () => calls([['glance', {}]])));
  const out = await setup(model, { maxSteps: 3 }).run();
  assert.equal(out.kind, 'stopped');
  if (out.kind === 'stopped') { assert.equal(out.reason, 'max_steps'); assert.equal(out.steps, 3); }
  assert.equal(model.requests.length, 3);
});

test('timeout: a model call that outlives the task is abandoned and aborted', async () => {
  let aborted = false;
  const hang = (_: unknown, signal: AbortSignal) => new Promise<never>(() => signal.addEventListener('abort', () => { aborted = true; }));
  const model = new ScriptedModel([hang as any]);
  const out = await setup(model, { timeoutMs: 40 }).run();
  assert.equal(out.kind, 'stopped');
  if (out.kind === 'stopped') { assert.equal(out.reason, 'task_limit'); assert.match(out.detail, /time limit of .* during a model call/); }
  assert.equal(aborted, true);
});

test('timeout: a tool that hangs stops the task and the unanswered turn is not kept', async () => {
  const model = new ScriptedModel([calls([['walk_to', { x: 1, y: 1 }]]), say('never')]);
  const t = setup(model, { toolTimeoutMs: 30, hookGraceMs: 30 }, fakeHands({ walkTo: () => new Promise(() => {}) }));
  const out = await t.run();
  assert.equal(out.kind, 'stopped');
  if (out.kind === 'stopped') {
    assert.equal(out.reason, 'tool_timeout');
    assert.match(out.detail, /walk_to/);
    assert.equal(out.messages.length, 1); // resumable: no assistant turn without its results
  }
  assert.equal(model.requests.length, 1);
});

test('refusal stops the task and carries the category', async () => {
  const model = new ScriptedModel([reply([], { stopReason: 'refusal', stopDetails: { category: 'cyber', explanation: 'x' } })]);
  const out = await setup(model).run();
  assert.equal(out.kind, 'stopped');
  if (out.kind === 'stopped') { assert.equal(out.reason, 'refusal'); assert.match(out.detail, /cyber/); }
});

test('model errors stop the task; max_tokens never runs a half-written tool call', async () => {
  const e = await setup(new ScriptedModel([new ModelError('rate_limit', 'slow down')])).run();
  assert.equal(e.kind === 'stopped' && e.reason, 'model_down');
  if (e.kind === 'stopped') assert.match(e.detail, /rate_limit/);

  const t = setup(new ScriptedModel([calls([['chat', { text: 'cut', places: [] }]], { stopReason: 'max_tokens' })]));
  const m = await t.run();
  assert.equal(m.kind === 'stopped' && m.reason, 'model_down');
  if (m.kind === 'stopped') assert.match(m.detail, /max_tokens/);
  assert.deepEqual(t.calls.map((c) => c[0]), ['releaseAll']); // the tool never ran; only the exit release did
});

test('pause_turn is continued; a PROBLEM report is flagged', async () => {
  const model = new ScriptedModel([reply([{ type: 'text', text: 'hm' }], { stopReason: 'pause_turn' }), say('PROBLEM\ntried: a\nsaw: b\nneed: c')]);
  const out = await setup(model).run();
  assert.equal(out.kind === 'done' && out.problem, true);
  assert.equal(model.requests[1].messages.length, 2);
});

test('the trace is a tree: task, steps, then the model call and each tool call under their step', async () => {
  const model = new ScriptedModel([
    calls([['glance', {}], ['chat', { text: 'x', places: [] }]], { usage: { input: 100, output: 20, cacheRead: 5000, cacheWrite: 700 } }),
    say('done'),
  ]);
  const t = setup(model);
  await t.run();
  const by = (n: string) => t.spans.filter((s) => s.name === n);
  const task = by('task')[0];
  assert.equal(task.parentSpanId, null);
  assert.equal(task.attributes['swarm.agent'], 'a1');
  assert.equal(task.attributes['swarm.outcome'], 'done');
  assert.equal(task.attributes['swarm.steps'], 2);
  const steps = t.spans.filter((s) => s.name.startsWith('step '));
  assert.equal(steps.length, 2);
  assert.ok(steps.every((s) => s.parentSpanId === task.spanId));
  const chats = t.spans.filter((s) => s.name.startsWith('chat '));
  assert.equal(chats.length, 2);
  assert.equal(chats[0].parentSpanId, steps[0].spanId);
  assert.equal(chats[1].parentSpanId, steps[1].spanId);
  const a = chats[0].attributes;
  assert.equal(a['gen_ai.operation.name'], 'chat');
  assert.equal(a['gen_ai.request.model'], 'claude-sonnet-5-5');
  assert.equal(a['swarm.rung'], 'operator');
  assert.equal(a['gen_ai.usage.input_tokens'], 100);
  assert.equal(a['gen_ai.usage.output_tokens'], 20);
  assert.equal(a['gen_ai.usage.cache_read.input_tokens'], 5000);
  assert.equal(a['gen_ai.usage.cache_creation.input_tokens'], 700);
  assert.equal(a['swarm.stop_reason'], 'tool_use');
  assert.ok(Math.abs((a['swarm.cost_usd'] as number) - (200 + 200 + 500 + 1750) / 1e6) < 1e-12);
  const tools = t.spans.filter((s) => s.name.startsWith('tool '));
  assert.deepEqual(tools.map((s) => s.name), ['tool glance', 'tool chat']);
  assert.ok(tools.every((s) => s.parentSpanId === steps[0].spanId));
  assert.equal(tools[1].attributes['swarm.tool.arguments'], '{"text":"x","places":[]}');
  assert.equal(tools[0].attributes['swarm.tool.ok'], true);
  assert.equal(new Set(t.spans.map((s) => s.traceId)).size, 1);
  assert.equal(new Set(t.spans.map((s) => s.spanId)).size, t.spans.length);
  for (const s of t.spans) assert.ok(BigInt(s.endTimeUnixNano) >= BigInt(s.startTimeUnixNano));
});

test('the file tracer writes runtime/traces/RUN/AGENT.jsonl, one span per line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-trace-'));
  try {
    const { tracer, file } = fileTracer(dir, 'run1', 'a1');
    assert.equal(file, path.join(dir, 'run1', 'a1.jsonl'));
    const model = new ScriptedModel([calls([['glance', {}]]), say('ok')]);
    const t = setup(model, { tracer });
    await t.run();
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as SpanRecord);
    assert.equal(lines.length, 6); // task, 2 steps, 2 model calls, 1 tool call
    assert.deepEqual(lines.map((l) => l.name).sort(), ['chat claude-sonnet-5-5', 'chat claude-sonnet-5-5', 'step 1', 'step 2', 'task', 'tool glance']);
    assert.equal(lines[0].resource['swarm.run'], 'run1');
    assert.equal(lines[0].resource['swarm.agent'], 'a1');
    assert.match(lines[0].traceId, /^[0-9a-f]{32}$/);
    assert.match(lines[0].spanId, /^[0-9a-f]{16}$/);
    assert.match(lines[0].startTimeUnixNano, /^\d{16,}$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hands are released on a tool timeout and on every other early exit, not on a normal finish', async () => {
  const withRelease = (over = {}) => {
    const h = fakeHands(over);
    let n = 0;
    (h.hands as any).releaseAll = async () => { n++; };
    return { h, count: () => n };
  };
  // tool timeout
  let r = withRelease({ walkTo: () => new Promise(() => {}) });
  await setup(new ScriptedModel([calls([['walk_to', { x: 1, y: 1 }]])]), { toolTimeoutMs: 20, hookGraceMs: 30 }, r.h).run();
  assert.equal(r.count(), 1);
  // max steps, budget, refusal, model error, model timeout
  r = withRelease();
  await setup(new ScriptedModel([calls([['glance', {}]])]), { maxSteps: 1 }, r.h).run();
  assert.equal(r.count(), 1);
  r = withRelease();
  await setup(new ScriptedModel([say('x')]), { budget: new Budget({ capUsdPerHour: 0 }) }, r.h).run();
  assert.equal(r.count(), 1);
  r = withRelease();
  await setup(new ScriptedModel([reply([], { stopReason: 'refusal' })]), {}, r.h).run();
  assert.equal(r.count(), 1);
  r = withRelease();
  await setup(new ScriptedModel([new ModelError('overloaded', 'x')]), {}, r.h).run();
  assert.equal(r.count(), 1);
  r = withRelease();
  await setup(new ScriptedModel([() => new Promise<never>(() => {})]), { timeoutMs: 20 }, r.h).run();
  assert.equal(r.count(), 1);
  // a release that hangs or throws does not hang or break the run
  const hung = fakeHands();
  (hung.hands as any).releaseAll = () => new Promise(() => {});
  const t0 = Date.now();
  const out = await setup(new ScriptedModel([calls([['glance', {}]])]), { maxSteps: 1 }, hung).run();
  assert.equal(out.kind, 'stopped');
  assert.ok(Date.now() - t0 < 5000);
  // normal finish
  r = withRelease();
  assert.equal((await setup(new ScriptedModel([say('ok')]), {}, r.h).run()).kind, 'done');
  assert.equal(r.count(), 0);
});

test('a result that is still too long comes back as a valid JSON error, never cut mid-JSON', async () => {
  const model = new ScriptedModel([calls([['chat', { text: 'x', places: [] }]]), say('ok')]);
  const t = setup(model, {}, fakeHands({ chat: async () => ({ ok: true, blob: 'z'.repeat(20_000) }) }));
  await t.run();
  const r = results(model.requests[1].messages[2])[0];
  assert.equal(r.is_error, true);
  const parsed = JSON.parse(r.content);
  assert.equal(parsed.ok, false);
  assert.match(parsed.reason, /narrow the query/);
});

test('a tool that fails with the dead error reads plainly, without the word crashed', async () => {
  const model = new ScriptedModel([calls([['chat', { text: 'hi', places: [] }]]), say('ok')]);
  const t = setup(model, {}, fakeHands({ chat: async () => { throw new Error('you are dead: respawning in 7 s'); } }));
  await t.run();
  const rs = results(model.requests[1].messages[2]);
  assert.equal(JSON.parse(rs[0].content).reason, 'you are dead: respawning in 7 s');
});

test('insert_into and take_from say on their span what the clicks took, other tools do not', async () => {
  const costs = [{ actions: 900, single_actions: 0, click_ms: 1, read_ms: 1, walk_ms: 0 }, { actions: 3, single_actions: 1, click_ms: 500, read_ms: 200, walk_ms: 0, failed_ways: 'halves' }];
  const model = new ScriptedModel([calls([['take_from', { name: 'iron-chest', x: 1, y: 1, item: 'iron-plate', count: 50, exact: false, reason: '' }], ['mine', { name: 'tree-01', x: 1, y: 1, reason: '' }]]), say('done')]);
  const f = fakeHands();
  (f.hands as { transferCost?: () => unknown }).transferCost = () => costs.shift(); // the first is what coded work took before the call
  const t = setup(model, {}, f);
  await t.run();
  const a = t.spans.find((s) => s.name === 'tool take_from')!.attributes;
  assert.deepEqual(Object.fromEntries(Object.entries(a).filter(([k]) => k.startsWith('swarm.transfer.'))),
    { 'swarm.transfer.actions': 3, 'swarm.transfer.single_actions': 1, 'swarm.transfer.click_ms': 500, 'swarm.transfer.read_ms': 200, 'swarm.transfer.walk_ms': 0, 'swarm.transfer.failed_ways': 'halves' });
  assert.ok(!Object.keys(t.spans.find((s) => s.name === 'tool mine')!.attributes).some((k) => k.startsWith('swarm.transfer.')));
});

test('a waits_for of only quotes, spaces or "none" is empty', async () => {
  for (const [waits, kept] of [['""', undefined], ["''", undefined], [' ', undefined], ['none', undefined], ['"nothing"', undefined], ['-', undefined], ['inserter 2', 'inserter 2'], ['"inserter"', '"inserter"']] as const) {
    const t = setup(new ScriptedModel([calls([['finish_task', { status: 'goes_on', reason: 'more to do', waits_for: waits }]])]));
    const out = await t.run();
    assert.equal(out.kind === 'done' && out.claim?.waits_for, kept, JSON.stringify(waits));
  }
});

test('the time between a tool and the next model call is on spans: after_tool and before_step, under the task', async () => {
  const model = new ScriptedModel([calls([['glance', {}]]), say('done')]);
  let parent: string | undefined;
  const t = setup(model, { beforeStep: async (_signal, span) => { parent = span?.spanId; return undefined; }, afterTool: async () => {} });
  await t.run();
  const task = t.spans.find((s) => s.name === 'task')!;
  const after = t.spans.filter((s) => s.name === 'hook after_tool'), before = t.spans.filter((s) => s.name === 'hook before_step');
  assert.deepEqual(after.map((s) => [s.parentSpanId, s.attributes['swarm.tool']]), [[task.spanId, 'glance']]);
  assert.deepEqual(before.map((s) => s.parentSpanId), [task.spanId, task.spanId]);
  assert.equal(parent, before.at(-1)!.spanId); // what run.ts hangs the spans of the parts on
});

test('a call cut by the alarm: its afterAlarm (the retreat) runs before the defence, and its answer is the result', async () => {
  const order: string[] = [];
  let rung = false;
  const model = new ScriptedModel([calls([['stroll', {}]]), say('done')]);
  const t = setup(model, {
    tools: defaultTools().add({
      name: 'stroll', description: '', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      run: async (_h, _i, ctx) => { rung = true; while (!ctx!.signal!.aborted) await sleep(5); return { ok: false, reason: 'stopped' }; },
      afterAlarm: async () => { order.push('retreat'); return { ok: false, reason: 'walked back' }; },
    }),
    defence: { alarm: async () => rung && !order.length, defend: async () => { order.push('defend'); }, lines: () => [], whileIdle: () => undefined, words: () => undefined } as never,
  });
  await t.run();
  assert.deepEqual(order.slice(0, 2), ['retreat', 'defend']);
  assert.match(JSON.stringify(model.requests[1]!.messages), /walked back/);
});
