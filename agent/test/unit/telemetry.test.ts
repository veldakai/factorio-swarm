// Unit tests: the OTLP sink, metrics and log lines of a run. No network: fetch is a fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Budget } from '../../src/budget.ts';
import { runTask } from '../../src/loop.ts';
import { calls, ScriptedModel, say, reply } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer, fileTracer, type SpanRecord } from '../../src/trace.ts';
import { Telemetry, telemetryModel, type Fetch } from '../../src/telemetry.ts';
import { executeRun } from '../../src/run.ts';
import { fakeHands } from './helpers.ts';

type Sent = { path: string; body: any };
function fakeFetch(opts: { ok?: boolean; hang?: boolean; reject?: boolean } = {}) {
  const sent: Sent[] = [];
  const fetch: Fetch = (url, init) => {
    if (opts.reject) return Promise.reject(new Error('ECONNREFUSED'));
    if (opts.hang) return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))));
    sent.push({ path: new URL(url).pathname, body: JSON.parse(init.body) });
    return Promise.resolve({ ok: opts.ok ?? true });
  };
  return { fetch, sent };
}
const span = (name: string, i = 0, attributes: SpanRecord['attributes'] = {}): SpanRecord => ({
  traceId: 'a'.repeat(32), spanId: i.toString(16).padStart(16, '0'), parentSpanId: null, name, kind: 'INTERNAL',
  startTimeUnixNano: '1000000000', endTimeUnixNano: '1005000000', status: { code: 'OK' }, attributes, resource: {},
});
const attr = (list: any[], key: string) => { const a = list.find((x) => x.key === key); return a && (a.value.stringValue ?? a.value.intValue ?? a.value.doubleValue ?? a.value.boolValue); };
const metricsOf = (sent: Sent[]) => sent.filter((s) => s.path === '/v1/metrics').flatMap((s) => s.body.resourceMetrics[0].scopeMetrics[0].metrics);
const logsOf = (sent: Sent[]) => sent.filter((s) => s.path === '/v1/logs').flatMap((s) => s.body.resourceLogs[0].scopeLogs[0].logRecords);

async function play(tele: Telemetry, model: ScriptedModel, dir: string) {
  const { tracer, file } = fileTracer(dir, 'r1', 'a1', tele.onSpan);
  const out = await runTask({
    agent: 'a1', goal: 'get iron', system: 'SYS', model: telemetryModel(model, tele), tools: defaultTools(), hands: fakeHands().hands,
    budget: new Budget({ capUsdPerHour: 100 }), tracer, maxSteps: 10, timeoutMs: 5000,
  });
  return { out, file };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-tele-'));

test('spans leave in one batch with the same trace and span ids as the file, under the agent resource', async () => {
  const dir = tmp();
  try {
    const f = fakeFetch();
    const tele = new Telemetry({ agent: 'a1', run: 'r1', fetch: f.fetch, flushMs: 0 });
    const { file } = await play(tele, new ScriptedModel([calls([['glance', {}]]), say('done here')]), dir);
    assert.equal(f.sent.length, 0, 'nothing is sent before a flush');
    await tele.flush();
    const traces = f.sent.filter((s) => s.path === '/v1/traces');
    assert.equal(traces.length, 1);
    const rs = traces[0].body.resourceSpans[0];
    assert.equal(attr(rs.resource.attributes, 'service.name'), 'factorio-swarm-agent');
    assert.equal(attr(rs.resource.attributes, 'swarm.agent'), 'a1');
    assert.equal(attr(rs.resource.attributes, 'swarm.run'), 'r1');
    const sent = rs.scopeSpans[0].spans;
    const fromFile: SpanRecord[] = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(sent.map((s: any) => [s.traceId, s.spanId, s.parentSpanId ?? null, s.name]), fromFile.map((s) => [s.traceId, s.spanId, s.parentSpanId, s.name]));
    assert.equal(sent.find((s: any) => s.name.startsWith('chat')).kind, 3);
    assert.deepEqual(tele.stats, { sent: sent.length + logsOf(f.sent).length, dropped: 0 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a call's effort reaches its emitted span and the model-call metric, and no reflex span in between", async () => {
  const dir = tmp();
  try {
    const f = fakeFetch();
    const tele = new Telemetry({ agent: 'a1', run: 'r1', fetch: f.fetch, flushMs: 0 });
    await play(tele, new ScriptedModel([say('done here', { effort: 'low' })]), dir);
    tele.noteModelEffort('high');
    tele.onSpan(span('chat h', 1, { 'swarm.rung': 'reflex' }));
    await tele.flush();
    const spans = f.sent.find((s) => s.path === '/v1/traces')!.body.resourceSpans[0].scopeSpans[0].spans;
    const chats = spans.filter((s: any) => s.name.startsWith('chat'));
    assert.deepEqual(chats.map((s: any) => attr(s.attributes, 'swarm.effort')), ['low', undefined]);
    const points = metricsOf(f.sent).find((m: any) => m.name === 'swarm.agent.model_calls').sum.dataPoints;
    assert.deepEqual(points.map((p: any) => attr(p.attributes, 'effort')), ['low', undefined]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the queue is bounded: the oldest are dropped and counted', () => {
  const tele = new Telemetry({ agent: 'a1', run: 'r1', fetch: fakeFetch().fetch, flushMs: 0, maxQueue: 3 });
  for (let i = 0; i < 10; i++) tele.onSpan(span('step 1', i));
  const spans = tele.take().find((r) => r.path === '/v1/traces')!.body as any;
  assert.deepEqual(spans.resourceSpans[0].scopeSpans[0].spans.map((s: any) => s.spanId.slice(-1)), ['7', '8', '9']);
  assert.ok(tele.stats.dropped >= 7);
});

test('a failed or hanging collector drops what it was given, counts it, and the run does not wait', async () => {
  for (const mode of [{ reject: true }, { ok: false }, { hang: true }]) {
    const dir = tmp();
    try {
      const f = fakeFetch(mode);
      const tele = new Telemetry({ agent: 'a1', run: 'r1', fetch: f.fetch, flushMs: 5, timeoutMs: 300 });
      const t0 = Date.now();
      const { out } = await play(tele, new ScriptedModel([calls([['glance', {}]]), calls([['glance', {}]]), say('ok')]), dir);
      assert.equal(out.kind, 'done');
      assert.ok(Date.now() - t0 < 250, 'the loop never waits for telemetry (' + JSON.stringify(mode) + ')');
      const t1 = Date.now();
      const s = await tele.close();
      assert.ok(Date.now() - t1 < 1000, 'close is bounded by the timeout');
      assert.equal(s.sent, 0);
      assert.ok(s.dropped > 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('metrics: model calls, tokens by kind, dollars, tool calls by ok, steps, with low-cardinality labels only', async () => {
  const dir = tmp();
  try {
    const f = fakeFetch();
    const tele = new Telemetry({ agent: 'a1', run: 'r1', fetch: f.fetch, flushMs: 0 });
    await play(tele, new ScriptedModel([calls([['glance', {}], ['nope', {}]]), say('fin')]), dir);
    await tele.close();
    const ms = metricsOf(f.sent);
    const byName = (n: string) => ms.filter((m) => m.name === n).flatMap((m) => m.sum.dataPoints);
    const total = (n: string) => byName(n).reduce((s: number, p: any) => s + p.asDouble, 0);
    assert.equal(total('swarm.agent.model_calls'), 2);
    assert.equal(total('swarm.agent.steps'), 2);
    assert.ok(total('swarm.agent.cost_usd') > 0);
    assert.deepEqual(byName('swarm.agent.tokens').map((p: any) => attr(p.attributes, 'kind')).sort().filter((k: string, i: number, a: string[]) => a.indexOf(k) === i), ['input', 'output']);
    const tools = byName('swarm.agent.tool_calls');
    assert.deepEqual(tools.map((p: any) => [attr(p.attributes, 'tool'), attr(p.attributes, 'ok')]).sort(), [['glance', true], ['nope', false]]);
    const labels = new Set(ms.flatMap((m) => (m.sum ?? m.gauge ?? m.histogram).dataPoints.flatMap((p: any) => p.attributes.map((a: any) => a.key))));
    assert.deepEqual([...labels].sort(), ['agent', 'kind', 'model', 'ok', 'outcome', 'part', 'rung', 'tool']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the run tells the context estimate how much of the system prompt is playbooks', async () => {
  const dir = tmp();
  try {
    const f = fakeFetch();
    await executeRun({ agent: 'a1', goal: 'g', model: 'claude-sonnet-5-6', capUsdPerHour: 1, maxSteps: 5, playbooks: ['combat'] }, {
      model: new ScriptedModel([say('all done')]) as any, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 's.json'), lockFile: path.join(dir, 'l.lock'),
      connect: async () => ({ hands: fakeHands().hands, close: () => {} }), telemetry: new Telemetry({ agent: 'a1', run: 'r1', fetch: f.fetch, flushMs: 0 }),
    });
    const parts = metricsOf(f.sent).filter((m) => m.name === 'swarm.agent.context_part_tokens').flatMap((m) => m.gauge.dataPoints);
    assert.ok(parts.find((p: any) => attr(p.attributes, 'part') === 'Playbooks').asDouble > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('logs: one line per tool call and model call, the model text, and the outcome, all with the trace id', async () => {
  const dir = tmp();
  try {
    const f = fakeFetch();
    const tele = new Telemetry({ agent: 'a1', run: 'r1', fetch: f.fetch, flushMs: 0 });
    const { file } = await play(tele, new ScriptedModel([reply([{ type: 'text', text: 'Looking for ore first.' }, { type: 'tool_use', id: 't1', name: 'nope', input: {} }], { stopReason: 'tool_use' }), say('finished')]), dir);
    await tele.close();
    const traceId = JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[0]).traceId;
    const logs = logsOf(f.sent);
    assert.ok(logs.filter((l) => attr(l.attributes, 'swarm.kind') !== 'task').every((l) => l.traceId === traceId && l.spanId)); // a task start line is written before any span ends
    const bodies = logs.map((l) => l.body.stringValue as string);
    assert.equal(bodies.filter((b) => b.startsWith('model ')).length, 2);
    assert.ok(bodies.some((b) => b.startsWith('tool nope failed reason=unknown tool')));
    assert.ok(bodies.includes('says: Looking for ore first.'));
    assert.ok(bodies.some((b) => b.startsWith('task done')));
    const kind = (b: string) => attr(logs.find((l) => l.body.stringValue === b)!.attributes, 'swarm.kind');
    assert.equal(kind('says: Looking for ore first.'), 'says');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a round of the ammunition duty is one log line: turrets changed, rounds used, seconds', async () => {
  const f = fakeFetch(), tele = new Telemetry({ agent: 'a1', run: 'r1', fetch: f.fetch, flushMs: 0 });
  createTracer({ sink: tele.onSpan }).startSpan('turret_ammo', { attributes: { 'swarm.agent': 'a1', 'swarm.ammo_changed': 12, 'swarm.ammo_refilled': 1, 'swarm.ammo_rounds': 120, 'swarm.ammo_plain': 10, 'swarm.ammo_left_alone': 2, 'swarm.ammo_seconds': 24 } }).end();
  await tele.close();
  assert.deepEqual(logsOf(f.sent).map((l) => l.body.stringValue), ['turret_ammo changed=12 refilled=1 rounds=120 plain=10 left_alone=2 seconds=24']);
});

test('the turns of the coded duties are one log line, a warning when one had none; so is the error of a duty', async () => {
  const f = fakeFetch(), tele = new Telemetry({ agent: 'a1', run: 'r1', fetch: f.fetch, flushMs: 0 }), t = createTracer({ sink: tele.onSpan });
  t.startSpan('duty_turns', { attributes: { 'swarm.agent': 'a1', 'swarm.duty_minutes': 10, 'swarm.duty_line': 'fuel 1 of 40, 6 s; no turn: belts', 'swarm.duty_missed': 'belts' } }).end();
  t.startSpan('duty_error', { attributes: { 'swarm.agent': 'a1', 'swarm.duty': 'gear', 'swarm.duty_error': 'there is no character' } }).end();
  await tele.close();
  assert.deepEqual(logsOf(f.sent).map((l) => [l.severityText, l.body.stringValue]), [['WARN', 'duties in 10 min: fuel 1 of 40, 6 s; no turn: belts'], ['WARN', 'duty gear failed: there is no character']]);
});

test('goal results become a gauge by charter and state and one log line per change; a budget stop counts a pause', () => {
  const tele = new Telemetry({ agent: 'a1', run: 'r1', charter: 'burner-city', fetch: fakeFetch().fetch, flushMs: 0 });
  tele.onSpan(span('evaluate', 1, { 'swarm.goal.g1': 'done: ok', 'swarm.goal.g2': 'not_done: no furnace' }));
  tele.onSpan(span('evaluate', 2, { 'swarm.goal.g1': 'done: ok', 'swarm.goal.g2': 'done: furnace' }));
  tele.onSpan(span('task', 3, { 'swarm.outcome': 'stopped', 'swarm.stop_reason': 'budget', 'swarm.stop_detail': 'cap', 'swarm.steps': 2, 'swarm.cost_usd': 1 }));
  const reqs = tele.take();
  const goals = (reqs.find((r) => r.path === '/v1/metrics')!.body as any).resourceMetrics[0].scopeMetrics[0].metrics.find((m: any) => m.name === 'swarm.agent.goals').gauge.dataPoints;
  const at = (state: string) => goals.find((p: any) => attr(p.attributes, 'state') === state);
  assert.equal(attr(at('done').attributes, 'charter'), 'burner-city');
  assert.equal(at('done').asDouble, 2);
  assert.equal(at('not_done').asDouble, 0);
  const lines = (reqs.find((r) => r.path === '/v1/logs')!.body as any).resourceLogs[0].scopeLogs[0].logRecords.map((l: any) => l.body.stringValue);
  assert.deepEqual(lines.filter((l: string) => l.startsWith('goal ')), ['goal g1 done: ok', 'goal g2 not_done: no furnace', 'goal g2 done: furnace']);
  const pauses = (reqs.find((r) => r.path === '/v1/metrics')!.body as any).resourceMetrics[0].scopeMetrics[0].metrics.find((m: any) => m.name === 'swarm.agent.budget_pauses');
  assert.equal(pauses.sum.dataPoints[0].asDouble, 1);
});

test('executeRun reports what reached the collector and what was dropped; an unreachable collector does not fail the run', async () => {
  const dir = tmp();
  try {
    const mk = (f: Fetch) => ({
      model: new ScriptedModel([say('all done')]) as any, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 's.json'), lockFile: path.join(dir, 'l.lock'),
      connect: async () => ({ hands: fakeHands().hands, close: () => {} }),
      telemetry: new Telemetry({ agent: 'a1', run: 'r1', fetch: f, flushMs: 0, timeoutMs: 100 }),
    });
    const args = { agent: 'a1', goal: 'g', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 5 };
    const up = await executeRun(args, mk(fakeFetch().fetch));
    assert.match(up[up.length - 1], /^telemetry http:\/\/\S+: \d+ sent, 0 dropped$/);
    const down = await executeRun(args, mk(fakeFetch({ reject: true }).fetch));
    assert.match(down[0], /^done: all done/);
    assert.match(down[down.length - 1], /: 0 sent, [1-9]\d* dropped$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task start line names the job; an order is a phrase, never its text; lines after the prompt do not hide it, a second call or a chat answer is no new task', async () => {
  const f = fakeFetch();
  const tele = new Telemetry({ agent: 'kit', run: 'r1', fetch: f.fetch, flushMs: 0 });
  const m = telemetryModel(new ScriptedModel([say('a'), say('b'), say('c'), say('d'), say('e')]), tele);
  const prompt = 'You are kit, one of the players on this team; your teammate is mira.\nYour task now is this order, from the owner\'s side: ' + JSON.stringify('p7: NOW kit: rotate the belt at 3,4 for Petra') + '. When all of it is done';
  const first = { role: 'user' as const, content: prompt };
  const tools = defaultTools().specs(), sig = new AbortController().signal;
  await m.call({ system: '', tools, messages: [first, { role: 'user', content: 'Fuel upkeep: 3 machines wait' }] }, sig);
  await m.call({ system: '', tools, messages: [first, { role: 'user', content: 'Fuel upkeep: 3 machines wait' }] }, sig);
  await m.call({ system: '', tools: tools.filter((t) => t.name === 'chat').concat(tools.some((t) => t.name === 'chat') ? [] : [{ ...tools[0], name: 'chat' }]), messages: [{ role: 'user', content: 'answer Petra' }] }, sig);
  await m.call({ system: '', tools, messages: [{ role: 'user', content: 'You are kit, one of the players on this team.\nYour FIRST job, before your goal, from the owner\'s side: "tell Petra"' }] }, sig);
  await tele.flush();
  const lines = logsOf(f.sent).filter((l) => attr(l.attributes, 'swarm.kind') === 'task');
  assert.deepEqual(lines.map((l) => [attr(l.attributes, 'swarm.job'), attr(l.attributes, 'swarm.order'), attr(l.attributes, 'swarm.goal')]), [['order', 'p7', 'Rotate the belt'], ['base', undefined, 'Working on the base']]);
  assert.ok(!/Petra/.test(JSON.stringify(lines)));
  await m.call({ system: '', tools, messages: [{ role: 'user', content: 'You are kit, one of the players on this team.\n\nRules from the owners. Follow them.\n- [r1] Keep off the lake. (quoted: "from the owner\'s side: x")\n\nMine some coal' }] }, sig);
  await tele.flush();
  assert.equal(attr(logsOf(f.sent).filter((l) => attr(l.attributes, 'swarm.kind') === 'task').at(-1)!.attributes, 'swarm.goal'), 'Mine some coal'); // the run's own head is not the goal
});
