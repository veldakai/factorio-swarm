// Unit tests: the reflex layer with a scripted provider (no network): definition loading, prompt bytes, ask outcomes,
// the Jev stub, the evaluation report and the shipped case files.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Budget } from '../../src/budget.ts';
import { ModelError } from '../../src/model.ts';
import { ask, buildSchema, buildSystem, buildUser, HaikuProvider, JevProvider, loadReflex, reflexId, type ReflexProvider, type ReflexReply, type ReflexRequest } from '../../src/reflex.ts';
import { formatReport, loadCases, runEval } from '../../src/reflex-eval.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';

const def = loadReflex('chat-line');
const input = { line: 'Ada build 10 furnaces', speaker: 'miro', me: 'Ada', recent: [] as string[] };
const usage = { input: 1000, output: 20, cacheRead: 0, cacheWrite: 0 };

const okReply = (o: Record<string, unknown>, extra: Partial<ReflexReply> = {}): ReflexReply =>
  ({ text: JSON.stringify(o), usage, model: 'claude-haiku-5-5', stopReason: 'end_turn', ...extra });

class Fake implements ReflexProvider {
  readonly id = 'claude-haiku-5-5';
  readonly seen: ReflexRequest[] = [];
  private readonly f: (r: ReflexRequest, i: number) => ReflexReply | Error;
  constructor(f: (r: ReflexRequest, i: number) => ReflexReply | Error) { this.f = f; }
  async complete(r: ReflexRequest): Promise<ReflexReply> {
    this.seen.push(r);
    const x = this.f(r, this.seen.length - 1);
    if (x instanceof Error) throw x;
    return x;
  }
}
const instr = (c = 0.9) => okReply({ kind: 'instruction', addressed_to: 'me', confidence: c });

test('the shipped definitions load and carry name, version and a content hash', () => {
  for (const n of ['chat-line', 'interpret-rule']) {
    const d = loadReflex(n);
    assert.equal(d.name, n);
    assert.match(reflexId(d), new RegExp(`^${n}@\\d+#[0-9a-f]{8}$`));
  }
});

test('a bad definition is a one-line error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reflex-'));
  try {
    const w = (name: string, j: unknown) => fs.writeFileSync(path.join(dir, name + '.json'), typeof j === 'string' ? j : JSON.stringify(j));
    const good = { name: 'x', version: 1, question: 'q', threshold: 0.5, inputs: [{ name: 'a', description: 'd' }], outputs: [{ name: 'k', description: 'd', answers: [{ value: 'y', meaning: 'm' }] }] };
    w('x', good);
    assert.equal(loadReflex('x', dir).name, 'x');
    w('x', { ...good, name: 'z' });
    assert.throws(() => loadReflex('x', dir), /does not match the file name/);
    w('x', { ...good, threshold: 1.5 });
    assert.throws(() => loadReflex('x', dir), /threshold/);
    w('x', { ...good, outputs: [{ name: 'k', description: 'd', answers: [{ value: 'y', meaning: 'm' }, { value: 'y', meaning: 'm' }] }] });
    assert.throws(() => loadReflex('x', dir), /repeated answers/);
    w('x', { ...good, examples: [{ input: { a: '1' }, output: { k: 'nope' } }] });
    assert.throws(() => loadReflex('x', dir), /example 1 has a bad "k"/);
    w('x', '{oops');
    assert.throws(() => loadReflex('x', dir), /not valid JSON/);
    assert.throws(() => loadReflex('nothere', dir), /no such file/);
    assert.throws(() => loadReflex('Bad Name', dir), /lowercase/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the system prompt is built from the definition only: same bytes every time, the input never enters it', () => {
  const a = buildSystem(def);
  assert.equal(a, buildSystem(loadReflex('chat-line')));
  assert.ok(a.includes('instruction:') && a.includes('another_agent:') && a.includes('confidence'));
  assert.ok(!a.includes('Ada build 10 furnaces'));
  const u = buildUser(def, { ...input, recent: ['kate: hi', 'Ada: hello'] });
  assert.equal(u, 'line: Ada build 10 furnaces\nspeaker: miro\nme: Ada\nrecent:\n  - kate: hi\n  - Ada: hello');
  assert.match(buildUser(def, input), /recent: \(none\)/);
  assert.throws(() => buildUser(def, { line: 'x' }), /input "speaker" is missing/);
});

test('the schema is strict-valid: every field an enum, confidence last, no extras', () => {
  const s = buildSchema(def) as any;
  assert.equal(s.additionalProperties, false);
  assert.deepEqual(s.required, ['kind', 'addressed_to', 'confidence']);
  assert.deepEqual(s.properties.kind.enum, ['question', 'instruction', 'design', 'pattern', 'chatter']);
  assert.deepEqual(s.properties.addressed_to.enum, ['me', 'another_agent', 'everyone', 'nobody']);
  assert.equal(s.properties.confidence.type, 'number');
  assert.ok(!('minimum' in s.properties.confidence));
});

test('a confident answer is returned without escalation, with cost, and as a reflex span', async () => {
  const spans: SpanRecord[] = [];
  const budget = new Budget({ capUsdPerHour: 1 });
  const r = await ask(def, input, { provider: new Fake(() => instr(0.9)), budget, tracer: createTracer({ sink: (s) => spans.push(s) }) });
  assert.deepEqual(r.answer, { kind: 'instruction', addressed_to: 'me' });
  assert.equal(r.escalate, false);
  assert.equal(r.confidence, 0.9);
  assert.ok(Math.abs(r.cost - (1000 * 0.1 + 20 * 0.5) / 1e6) < 1e-12);
  assert.ok(Math.abs(budget.spent() - r.cost) < 1e-12);
  assert.equal(spans.length, 1);
  const a = spans[0].attributes;
  assert.equal(spans[0].name, 'chat claude-haiku-5-5');
  assert.equal(a['swarm.rung'], 'reflex');
  assert.equal(a['swarm.reflex'], 'chat-line');
  assert.equal(a['swarm.reflex_version'], def.version);
  assert.equal(a['gen_ai.usage.input_tokens'], 1000);
  assert.equal(a['swarm.confidence'], 0.9);
  assert.equal(JSON.parse(a['swarm.answer'] as string).kind, 'instruction');
});

test('confidence exactly at the threshold is trusted, just below escalates', async () => {
  const at = await ask(def, input, { provider: new Fake(() => instr(def.threshold)) });
  assert.equal(at.escalate, false);
  const below = await ask(def, input, { provider: new Fake(() => instr(def.threshold - 0.01)) });
  assert.equal(below.escalate, true);
  assert.match(below.reason!, /below/);
  assert.deepEqual(below.answer, { kind: 'instruction', addressed_to: 'me' }); // the answer is kept for the caller to see
});

test('a refusal, an error, bad JSON, a value outside the enum, a long stop: all escalate with a reason and no answer', async () => {
  const cases: [string, ReflexProvider, RegExp][] = [
    ['refusal', new Fake(() => okReply({}, { stopReason: 'refusal', stopDetails: { category: 'cyber' } })), /refusal: cyber/],
    ['error', new Fake(() => new ModelError('rate_limit', 'slow down')), /rate_limit: slow down/],
    ['json', new Fake(() => okReply({}, { text: 'not json' })), /not valid JSON/],
    ['enum', new Fake(() => okReply({ kind: 'shout', addressed_to: 'me', confidence: 1 })), /"kind" is not an allowed answer/],
    ['cut', new Fake(() => okReply({}, { stopReason: 'max_tokens' })), /stopped early: max_tokens/],
  ];
  for (const [name, provider, re] of cases) {
    const r = await ask(def, input, { provider });
    assert.equal(r.escalate, true, name);
    assert.equal(r.answer, null, name);
    assert.match(r.reason!, re, name);
  }
});

test('an answer under the threshold is handed to onLowConfidence, a throwing logger changes nothing', async () => {
  const seen: any[] = [];
  const r = await ask(def, input, { provider: new Fake(() => instr(0.3)), onLowConfidence: (x) => seen.push(x) });
  assert.equal(r.escalate, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].reflex, 'chat-line');
  assert.equal(seen[0].version, def.version);
  assert.deepEqual(seen[0].input, input);
  assert.deepEqual(seen[0].answer, { kind: 'instruction', addressed_to: 'me' });
  assert.equal(seen[0].confidence, 0.3);
  await ask(def, input, { provider: new Fake(() => instr(0.95)), onLowConfidence: (x) => seen.push(x) });
  assert.equal(seen.length, 1); // a confident answer is not logged
  const again = await ask(def, input, { provider: new Fake(() => instr(0.3)), onLowConfidence: () => { throw new Error('disk full'); } });
  assert.equal(again.escalate, true);
});

test('an out-of-range confidence is clamped; a missing one counts as zero', async () => {
  assert.equal((await ask(def, input, { provider: new Fake(() => instr(7)) })).confidence, 1);
  const none = await ask(def, input, { provider: new Fake(() => okReply({ kind: 'chatter', addressed_to: 'nobody' })) });
  assert.equal(none.confidence, 0);
  assert.equal(none.escalate, true);
});

test('a spent budget stops the ask before the provider is called', async () => {
  const budget = new Budget({ capUsdPerHour: 0.00001 });
  budget.spend(1);
  const p = new Fake(() => instr());
  const r = await ask(def, input, { provider: p, budget });
  assert.equal(r.escalate, true);
  assert.match(r.reason!, /^budget: spend cap reached/);
  assert.equal(p.seen.length, 0);
});

test('an ask that outlasts its timeout escalates', async () => {
  const slow: ReflexProvider = { id: 'claude-haiku-5-5', complete: (_r, signal) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(signal.reason))) };
  const r = await ask(def, input, { provider: slow, timeoutMs: 30 });
  assert.equal(r.escalate, true);
  assert.match(r.reason!, /aborted/);
});

test('Haiku provider: structured output format, no thinking, cache breakpoint on the system block, usage mapped', async () => {
  let body: any;
  const client = { messages: { create: async (b: unknown) => { body = b; return { content: [{ type: 'text', text: '{"a":1}' }], usage: { input_tokens: 5, output_tokens: 6, cache_read_input_tokens: 7, cache_creation_input_tokens: 8 }, model: 'claude-haiku-5-5', stop_reason: 'end_turn', stop_details: null }; } } };
  const p = new HaikuProvider({ client: client as any });
  const r = await p.complete({ system: 'S', user: 'U', schema: { type: 'object' } }, new AbortController().signal);
  assert.equal(body.model, 'claude-haiku-5-5');
  assert.deepEqual(body.output_config.format, { type: 'json_schema', schema: { type: 'object' } });
  assert.deepEqual(body.thinking, { type: 'disabled' });
  assert.deepEqual(body.system, [{ type: 'text', text: 'S', cache_control: { type: 'ephemeral' } }]);
  assert.deepEqual(body.messages, [{ role: 'user', content: 'U' }]);
  assert.deepEqual(r.usage, { input: 5, output: 6, cacheRead: 7, cacheWrite: 8 });
  assert.equal(r.text, '{"a":1}');
});

test('Jev stub: not configured without its two variables, honest about the missing protocol with them', async () => {
  assert.throws(() => new JevProvider({}), /Jev is not configured: set JEV_API_URL and JEV_API_KEY/);
  assert.throws(() => new JevProvider({ JEV_API_URL: 'http://x' }), /set JEV_API_KEY$/);
  const j = new JevProvider({ JEV_API_URL: 'http://x', JEV_API_KEY: 'k' });
  await assert.rejects(() => j.complete(), /protocol is not implemented/);
  const r = await ask(def, input, { provider: j });
  assert.equal(r.escalate, true); // a stubbed provider never breaks the caller
});

test('the shipped case file: at least 120 lines, valid labels, a held-out third, no duplicates', () => {
  const cases = loadCases('chat-line');
  assert.ok(cases.length >= 120, String(cases.length));
  const held = cases.filter((c) => c.split === 'held').length;
  assert.ok(held / cases.length > 0.3 && held / cases.length < 0.36, String(held / cases.length));
  for (const f of def.outputs) for (const c of cases) assert.ok(f.answers!.some((a) => a.value === c.expect[f.name]), JSON.stringify(c));
  for (const c of cases) for (const f of def.inputs) assert.ok(f.name in c.input);
  assert.equal(new Set(cases.map((c) => JSON.stringify(c.input))).size, cases.length);
  for (const e of def.examples) assert.ok(!cases.some((c) => c.input.line === e.input.line), 'a prompt example must not be a test case');
  for (const k of def.outputs[0].answers!) assert.ok(cases.filter((c) => c.split === 'held' && c.expect.kind === k.value).length >= 3, k.value);
});

test('the evaluation counts accuracy, confusion, escalation, cost per 1000 and latency', async () => {
  const cases = [
    { input: { ...input, line: 'a' }, expect: { kind: 'instruction', addressed_to: 'me' }, split: 'held' as const },
    { input: { ...input, line: 'b' }, expect: { kind: 'question', addressed_to: 'me' }, split: 'held' as const },
    { input: { ...input, line: 'c' }, expect: { kind: 'chatter', addressed_to: 'nobody' }, split: 'held' as const },
    { input: { ...input, line: 'd' }, expect: { kind: 'design', addressed_to: 'everyone' }, split: 'held' as const },
  ];
  // a right and sure; b wrong kind, sure; c right but unsure; d refused
  const p = new Fake((r) => {
    const line = /line: (\w)/.exec(r.user)![1];
    if (line === 'a') return instr(0.9);
    if (line === 'b') return okReply({ kind: 'instruction', addressed_to: 'me', confidence: 0.9 });
    if (line === 'c') return okReply({ kind: 'chatter', addressed_to: 'nobody', confidence: 0.2 });
    return okReply({}, { stopReason: 'refusal' });
  });
  const rep = await runEval(def, cases, { provider: p }, 2);
  const kind = rep.fields.find((f) => f.field === 'kind')!;
  assert.equal(kind.accuracy, 0.5);
  assert.equal(kind.confidentAccuracy, 0.5);
  assert.deepEqual(kind.confusion.question, { instruction: 1 });
  assert.deepEqual(kind.confusion.design, { '-': 1 });
  assert.equal(rep.escalationRate, 0.5);
  assert.equal(rep.noAnswerRate, 0.25);
  assert.ok(Math.abs(rep.costPer1000 - (rep.totalCost / 4) * 1000) < 1e-9);
  assert.ok(rep.latencyMs.p95 >= rep.latencyMs.p50);
  assert.equal(rep.misses.length, 3);
  // bands by self-reported confidence: a 0.9 right, b 0.9 wrong (above 0.8); c 0.2 right, d none (below 0.6)
  assert.deepEqual(rep.bands, [{ band: 'below 0.6', n: 2, accuracy: 0.5 }, { band: '0.6 to 0.8', n: 0, accuracy: 0 }, { band: 'above 0.8', n: 2, accuracy: 0.5 }]);
  const text = formatReport(rep, true).join('\n');
  assert.match(text, /kind: accuracy 50\.0%/);
  assert.match(text, /per 1000 lines/);
  assert.match(text, /by the model's own confidence.*below 0\.6: 50\.0% of 2, 0\.6 to 0\.8: - of 0, above 0\.8: 50\.0% of 2/);
  assert.match(text, /miss: "a"|miss: "b"/);
});
