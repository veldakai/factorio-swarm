// Unit tests: the size of a call's context, its parts and the window share, from the loop to the metrics. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Budget } from '../../src/budget.ts';
import { contextMeter, messageChars, partAttr, splitTokens, windowOf } from '../../src/context.ts';
import { runTask } from '../../src/loop.ts';
import { calls, ScriptedModel, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { fileTracer, type SpanRecord } from '../../src/trace.ts';
import { Telemetry } from '../../src/telemetry.ts';
import { fakeHands } from './helpers.ts';

const attr = (list: any[], key: string) => list.find((x) => x.key === key)?.value.stringValue;
const metricsOf = (t: Telemetry) => (t.take().find((r) => r.path === '/v1/metrics')!.body as any).resourceMetrics[0].scopeMetrics[0].metrics;
const named = (ms: any[], name: string) => ms.find((m) => m.name === name);
const tele = () => new Telemetry({ agent: 'a1', run: 'r1', fetch: async () => ({ ok: true }), flushMs: 0 });
const chat = (model: string, rung: string, usage: [number, number, number], parts = true): SpanRecord => ({
  traceId: 'a'.repeat(32), spanId: '1'.repeat(16), parentSpanId: null, name: `chat ${model}`, kind: 'CLIENT', startTimeUnixNano: '1000000000', endTimeUnixNano: '2000000000', status: { code: 'OK' }, resource: {},
  attributes: { 'gen_ai.response.model': model, 'swarm.rung': rung, 'gen_ai.usage.input_tokens': usage[0], 'gen_ai.usage.cache_read.input_tokens': usage[1], 'gen_ai.usage.cache_creation.input_tokens': usage[2], 'gen_ai.usage.output_tokens': 9999,
    ...(parts ? { [partAttr('system')]: 100, [partAttr('playbooks')]: 200, [partAttr('tools')]: 300, [partAttr('task')]: 100, [partAttr('history')]: 300 } : {}) },
});

test('the window is known per model; a model that is not listed has none', () => {
  assert.equal(windowOf('claude-haiku-5-5'), 1_000_000);
  assert.equal(windowOf('claude-sonnet-5-6-20260101'), 1_000_000);
  assert.equal(windowOf('claude-new-9'), undefined);
});

test('the parts are the measured total split by characters', () => {
  assert.deepEqual(splitTokens({ system: 1, playbooks: 1, tools: 2, task: 0, history: 0 }, 100_000), { system: 25_000, playbooks: 25_000, tools: 50_000, task: 0, history: 0 });
  assert.deepEqual(splitTokens({ system: 0, playbooks: 0, tools: 0, task: 0, history: 0 }, 5), {});
});

test('the meter counts each message once, leaves thinking signatures out and separates the playbooks', () => {
  assert.equal(messageChars({ role: 'assistant', content: [{ type: 'thinking', thinking: 'abc', signature: 'x'.repeat(5000) }, { type: 'text', text: 'de' }] }), 5);
  const meter = contextMeter({ system: 's'.repeat(100), playbookChars: 60, tools: [] });
  const first = meter([{ role: 'user', content: 'goal' }]);
  assert.deepEqual([first[partAttr('system')], first[partAttr('playbooks')], first[partAttr('tools')], first[partAttr('task')], first[partAttr('history')]], [40, 60, 2, 4, 0]);
  const messages = [{ role: 'user' as const, content: 'goal' }, { role: 'assistant' as const, content: 'abc' }];
  meter(messages);
  messages.push({ role: 'user' as const, content: 'de' } as never);
  assert.equal(meter(messages)[partAttr('history')], 5);
});

test('metrics: the latest operator call as gauges with its parts, every call in a histogram', () => {
  const t = tele();
  t.onSpan(chat('claude-haiku-5-5', 'operator', [1000, 89_000, 10_000]));
  t.onSpan(chat('claude-sonnet-5-6', 'operator', [0, 150_000, 0]));
  t.onSpan(chat('claude-sonnet-5-6', 'planner', [500, 0, 0], false)); // the planner and a reflex leave the operator's value alone
  t.onSpan(chat('claude-haiku-5-5', 'reflex', [200, 0, 0], false));
  const ms = metricsOf(t);
  const now = named(ms, 'swarm.agent.context_tokens').gauge.dataPoints;
  assert.deepEqual(now.map((p: any) => [p.attributes.map((x: any) => x.key), p.asDouble]), [[['agent'], 150_000]]);
  assert.equal(named(ms, 'swarm.agent.context_window_tokens').gauge.dataPoints[0].asDouble, 1_000_000);
  const parts = named(ms, 'swarm.agent.context_part_tokens').gauge.dataPoints;
  assert.deepEqual(parts.map((p: any) => [attr(p.attributes, 'part'), p.asDouble]), [['System text', 15_000], ['Playbooks', 30_000], ['Tool descriptions', 45_000], ['Task message', 15_000], ['History of this task', 45_000]]);
  const hist = named(ms, 'swarm.agent.context_size_tokens').histogram;
  assert.equal(hist.aggregationTemporality, 2);
  assert.deepEqual(hist.dataPoints.map((p: any) => [p.count, p.sum, p.bucketCounts.length - p.explicitBounds.length, p.bucketCounts[p.explicitBounds.indexOf(100_000)], p.bucketCounts[p.explicitBounds.indexOf(160_000)]]), [[1, 100_000, 1, 1, 0], [1, 150_000, 1, 0, 1]]);
});

test('after a model change the agent has one current value', () => {
  const t = tele();
  t.onSpan(chat('claude-haiku-5-5', 'operator', [150_000, 0, 0]));
  t.onSpan(chat('claude-sonnet-5-6', 'operator', [90_000, 0, 0]));
  const points = named(metricsOf(t), 'swarm.agent.context_tokens').gauge.dataPoints;
  assert.deepEqual(points.map((p: any) => [attr(p.attributes, 'agent'), p.attributes.length, p.asDouble]), [['a1', 1, 90_000]]);
});

test('an unknown model gives a size and window 0, so the old share does not stay', () => {
  const t = tele();
  t.onSpan(chat('claude-haiku-5-5', 'operator', [100_000, 0, 0]));
  t.onSpan(chat('claude-new-9', 'operator', [120_000, 0, 0]));
  const ms = metricsOf(t);
  assert.equal(named(ms, 'swarm.agent.context_tokens').gauge.dataPoints[0].asDouble, 120_000);
  assert.deepEqual(named(ms, 'swarm.agent.context_window_tokens').gauge.dataPoints.map((p: any) => p.asDouble), [0]);
});

test('a meter that throws, at the start or on a call, does not stop the task', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-ctx-'));
  const throwsIn = (fn: string, value: string) => () => { if (new Error().stack!.includes(fn)) throw new Error('meter broke'); return value; };
  try {
    for (const where of ['contextMeter', 'messageChars']) {
      const tools = defaultTools(), specs = tools.specs.bind(tools);
      if (where === 'contextMeter') tools.specs = () => specs().map((s) => Object.defineProperty({ ...s }, 'description', { enumerable: true, get: throwsIn(where, s.description) }));
      const block = Object.defineProperty({ type: 'text' }, 'text', { enumerable: true, get: where === 'messageChars' ? throwsIn(where, 'goal') : () => 'goal' });
      const spans: SpanRecord[] = [];
      const { tracer } = fileTracer(dir, where, 'a1', (s) => spans.push(s));
      const out = await runTask({ agent: 'a1', goal: 'goal', system: 'SYSTEM', resume: [{ role: 'user', content: [block as never] }], model: new ScriptedModel([calls([['glance', {}]]), say('done')]), tools,
        hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer, maxSteps: 5, timeoutMs: 5000 });
      assert.deepEqual([out.kind, out.steps], ['done', 2], where);
      assert.deepEqual(spans.filter((s) => s.name.startsWith('chat ')).map((s) => s.attributes[partAttr('system')]), [undefined, undefined], where);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the loop puts the parts on each operator call span; a chat-only step has none', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-ctx-'));
  try {
    const run = async (only?: string[]) => {
      const spans: SpanRecord[] = [];
      const { tracer } = fileTracer(dir, only ? 'r2' : 'r1', 'a1', (s) => spans.push(s));
      await runTask({ agent: 'a1', goal: 'get iron', system: 'SYSTEM and book', playbookChars: 4, model: new ScriptedModel([calls([['glance', {}]]), say('done')]), tools: defaultTools(), hands: fakeHands().hands,
        budget: new Budget({ capUsdPerHour: 100 }), tracer, maxSteps: 5, timeoutMs: 5000, ...(only ? { only } : {}) });
      return spans.filter((s) => s.name.startsWith('chat '));
    };
    const [a, b] = await run();
    assert.deepEqual([a.attributes[partAttr('system')], a.attributes[partAttr('playbooks')], a.attributes[partAttr('task')], a.attributes[partAttr('history')]], [11, 4, 8, 0]);
    assert.ok(Number(a.attributes[partAttr('tools')]) > 100);
    assert.ok(Number(b.attributes[partAttr('history')]) > 0);
    assert.equal((await run(['glance']))[0].attributes[partAttr('system')], undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
