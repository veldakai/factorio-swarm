// Unit tests: the Jev provider and the shadow wrapper over a fake HTTP layer. No network. The fake key must never show up
// in an error, a log line or a record.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ask, loadReflex, type ReflexProvider, type ReflexReply, type ReflexRequest } from '../../src/reflex.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildJevBody, JevProvider, shadowLog, ShadowProvider, withJevShadow, type FetchFn, type ShadowRecord } from '../../src/jev.ts';
import { ModelError } from '../../src/model.ts';
import { costUsd } from '../../src/budget.ts';

const KEY = 'sk-fake-0123456789-SECRET';
const def = loadReflex('chat-line');
const input = { line: 'Ada build 10 furnaces', speaker: 'miro', me: 'Ada', recent: [] as string[] };
const env = { JEV_API_KEY_FACTORIO: KEY };

type Call = { url: string; headers: Record<string, string>; body: any };
const answer = (kind: string, pk: number, to: string, pt: number) => ({
  model: 'jev-1.16.0', usage: { input_tokens: 1000, output_tokens: 2 },
  answers: {
    kind: { type: 'choice', choice: kind, confidence: 0.9, probabilities: { [kind]: pk, other: 1 - pk } },
    addressed_to: { type: 'choice', choice: to, confidence: 0.9, probabilities: { [to]: pt, other: 1 - pt } },
  },
});
const res = (status: number, body: unknown, headers: Record<string, string> = {}) => ({ status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
function fake(steps: (Awaited<ReturnType<FetchFn>> | Error | ((c: Call) => Awaited<ReturnType<FetchFn>>))[]) {
  const calls: Call[] = [];
  const f: FetchFn = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const s = steps[Math.min(calls.length - 1, steps.length - 1)];
    if (s instanceof Error) throw s;
    return typeof s === 'function' ? s(calls[calls.length - 1]) : s;
  };
  return { f, calls };
}
const req: ReflexRequest = { system: 's', user: 'u', schema: {}, def, input };
const sig = () => new AbortController().signal;
const jev = (f: FetchFn, o = {}) => new JevProvider({ env, fetch: f, retryDelayMs: 1, ...o });

test('configuration: key variables by priority, none set names the variables and not a value', async () => {
  assert.throws(() => new JevProvider({ env: {} }), /set one of JEV_API_KEY_FACTORIO, TYPESAFE_API_KEY, JEV_API_KEY/);
  assert.throws(() => new JevProvider({ env: { JEV_API_KEY_FACTORIO: '  ' } }), /not configured/);
  for (const [e, want] of [[{ JEV_API_KEY: 'c', TYPESAFE_API_KEY: 'b', JEV_API_KEY_FACTORIO: 'a' }, 'a'], [{ JEV_API_KEY: 'c', TYPESAFE_API_KEY: 'b' }, 'b'], [{ JEV_API_KEY: 'c' }, 'c']] as const) {
    const { f, calls } = fake([res(200, answer('instruction', 0.9, 'me', 0.9))]);
    await new JevProvider({ env: e, fetch: f }).complete(req, sig());
    assert.equal(calls[0].headers.authorization, 'Bearer ' + want);
  }
});

test('the URL defaults to the documented one and JEV_API_URL overrides it', () => {
  assert.equal(new JevProvider({ env }).url, 'https://api.typesafe.ai/v1/systemone');
  const warns = [] as string[];
  assert.equal(new JevProvider({ env, warn: (l) => warns.push(l) }).url, 'https://api.typesafe.ai/v1/systemone');
  assert.equal(warns.length, 0, 'no warning for the vendor host');
  assert.equal(new JevProvider({ env: { ...env, JEV_API_URL: 'https://proxy.example/' }, warn: (l) => warns.push(l) }).url, 'https://proxy.example/v1/systemone');
  assert.equal(new JevProvider({ env: { ...env, JEV_API_URL: 'https://proxy.example/v1/systemone' }, warn: (l) => warns.push(l) }).url, 'https://proxy.example/v1/systemone');
  assert.equal(warns.length, 2); assert.match(warns[0], /proxy\.example/); assert.ok(!warns[0].includes(KEY));
  for (const bad of ['http://api.typesafe.ai', 'http://localhost:1', 'ftp://x', 'api.typesafe.ai', '//x'])
    assert.throws(() => new JevProvider({ env: { ...env, JEV_API_URL: bad } }), /must be an https URL/, bad);
});

test('request shape: one pinned model, the inputs as state, one choice question per output with option meanings as criteria', async () => {
  const { f, calls } = fake([res(200, answer('instruction', 0.9, 'me', 0.8))]);
  const r = await jev(f).complete(req, sig());
  const c = calls[0];
  assert.equal(c.url, 'https://api.typesafe.ai/v1/systemone');
  assert.equal(c.headers['content-type'], 'application/json');
  assert.equal(c.body.model, 'jev-1.16.0');
  assert.deepEqual(c.body.state, input);
  assert.deepEqual(Object.keys(c.body.questions), ['kind', 'addressed_to']);
  for (const f of def.outputs) {
    const q = c.body.questions[f.name];
    assert.equal(q.type, 'choice');
    assert.deepEqual(Object.keys(q.criteria), f.answers!.map((a) => a.value));
    assert.equal(q.criteria[f.answers![0].value], f.answers![0].meaning);
    assert.match(q.instructions, new RegExp(f.description));
  }
  assert.deepEqual(Object.keys(c.body).sort(), ['model', 'questions', 'state']);
  assert.ok(!JSON.stringify(c.body).includes(KEY));
  // the reply: our confidence is the product of the top probabilities, not the summary confidence field
  const j = JSON.parse(r.text);
  assert.equal(j.kind, 'instruction'); assert.equal(j.addressed_to, 'me');
  assert.ok(Math.abs(j.confidence - 0.72) < 1e-9, String(j.confidence));
  assert.deepEqual(r.usage, { input: 1000, output: 2, cacheRead: 0, cacheWrite: 0 });
  assert.equal(r.model, 'jev-1.16.0');
  assert.ok(Math.abs(costUsd(r.model, r.usage) - 0.000042) < 1e-12);
});

test('a free-text output cannot be sent', () => {
  const d = { ...def, outputs: [{ name: 'why', description: 'w' }] };
  assert.throws(() => buildJevBody('m', d, input), /enum fields only/);
});

test('through ask(): an answer under the threshold escalates, and cost is recorded', async () => {
  const { f } = fake([res(200, answer('instruction', 0.6, 'me', 0.9))]);
  const r = await ask(def, input, { provider: jev(f) });
  assert.equal(r.escalate, true);
  assert.equal(r.model, 'jev-1.16.0');
  assert.ok(r.cost > 0);
  const { f: f2 } = fake([res(200, answer('instruction', 0.95, 'me', 0.95))]);
  const ok = await ask(def, input, { provider: jev(f2) });
  assert.equal(ok.escalate, false);
  assert.deepEqual(ok.answer, { kind: 'instruction', addressed_to: 'me' });
});

test('errors map to kinds and never carry the key, even when the server echoes it', async () => {
  const cases: [number, string, string][] = [[401, 'auth', 'Jev HTTP 401'], [403, 'auth', ''], [402, 'billing', ''], [400, 'bad_request', ''], [422, 'bad_request', ''], [418, 'api', '']];
  for (const [status, kind, msg] of cases) {
    const { f, calls } = fake([res(status, { detail: `bad key ${KEY} in request` })]);
    const e = await jev(f).complete(req, sig()).then(() => null, (x) => x as ModelError);
    assert.ok(e instanceof ModelError); assert.equal(e.kind, kind); assert.equal(e.status, status);
    assert.match(e.message, new RegExp(msg));
    assert.ok(!e.message.includes(KEY) && !e.message.includes('Bearer'), e.message);
    assert.equal(calls.length, 1, 'no retry for ' + status);
  }
  const { f } = fake([new Error(`connect failed with ${KEY}`)]);
  const e = await jev(f).complete(req, sig()).then(() => null, (x) => x as ModelError);
  assert.equal(e!.kind, 'connection'); assert.ok(!e!.message.includes(KEY));
  const asked = await ask(def, input, { provider: jev(fake([res(401, 'nope ' + KEY)]).f) });
  assert.equal(asked.escalate, true); assert.ok(!JSON.stringify(asked).includes(KEY));
});

test('one retry for 429, 5xx and a dropped connection; not a second; retry-after is honoured up to 2 s', async () => {
  for (const first of [res(429, {}, { 'retry-after': '0' }), res(503, 'x'), new Error('reset')]) {
    const { f, calls } = fake([first, res(200, answer('chatter', 0.9, 'nobody', 0.9))]);
    const r = await jev(f).complete(req, sig());
    assert.equal(calls.length, 2); assert.equal(JSON.parse(r.text).kind, 'chatter');
  }
  const { f, calls } = fake([res(429, {}), res(429, {})]);
  const e = await jev(f).complete(req, sig()).then(() => null, (x) => x as ModelError);
  assert.equal(e!.kind, 'rate_limit'); assert.equal(calls.length, 2);
  const { f: f3, calls: c3 } = fake([res(500, 'x'), res(500, 'x'), res(200, {})]);
  await jev(f3).complete(req, sig()).catch(() => 0);
  assert.equal(c3.length, 2);
});

test('timeout and abort: its own timeout, no retry, and the caller abort', async () => {
  const hang: FetchFn = (_u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))));
  const t0 = Date.now();
  const e = await jev(hang, { timeoutMs: 30 }).complete(req, sig()).then(() => null, (x) => x as ModelError);
  assert.equal(e!.kind, 'aborted'); assert.match(e!.message, /30 ms/); assert.ok(Date.now() - t0 < 1000);
  const ac = new AbortController(); setTimeout(() => ac.abort(), 10);
  const e2 = await jev(hang).complete(req, ac.signal).then(() => null, (x) => x as ModelError);
  assert.equal(e2!.kind, 'aborted');
});

test('a malformed reply is an api error, not an answer', async () => {
  for (const body of ['not json', {}, { model: 'm', usage: {}, answers: { kind: { type: 'noul', noul: 0.9 } } }]) {
    const e = await jev(fake([res(200, body)]).f).complete(req, sig()).then(() => null, (x) => x as ModelError);
    assert.equal(e!.kind, 'api');
  }
});

test('a request without the definition is refused before any HTTP', async () => {
  const { f, calls } = fake([res(200, {})]);
  await assert.rejects(() => jev(f).complete({ system: 's', user: 'u', schema: {} }, sig()), /needs the reflex definition/);
  assert.equal(calls.length, 0);
});

// ---------- shadow ----------

class Prim implements ReflexProvider {
  readonly id = 'claude-haiku-5-5';
  private readonly f: () => Promise<ReflexReply>;
  constructor(f: () => Promise<ReflexReply>) { this.f = f; }
  complete() { return this.f(); }
}
const haiku = (kind = 'instruction', to = 'me', c = 0.9): ReflexReply => ({ text: JSON.stringify({ kind, addressed_to: to, confidence: c }), usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5', stopReason: 'end_turn' });
const settle = () => new Promise((r) => setTimeout(r, 30));

test('shadow: the primary answer is used; agreement, both latencies and both confidences are logged; the key is not', async () => {
  const logs: ShadowRecord[] = [];
  const { f } = fake([res(200, answer('instruction', 0.9, 'me', 0.9))]);
  const p = new ShadowProvider(new Prim(async () => haiku()), jev(f), { log: (r) => logs.push(r) });
  const r = await ask(def, input, { provider: p });
  assert.deepEqual(r.answer, { kind: 'instruction', addressed_to: 'me' });
  assert.equal(r.model, 'claude-haiku-5-5');
  await settle();
  assert.equal(logs.length, 1);
  const l = logs[0];
  assert.equal(l.agree, true); assert.deepEqual(l.fields, { kind: true, addressed_to: true });
  assert.equal(l.primary.confidence, 0.9); assert.ok(Math.abs(l.jev.confidence! - 0.81) < 1e-9);
  assert.equal(typeof l.primary.ms, 'number'); assert.equal(typeof l.jev.ms, 'number');
  assert.deepEqual(l.input, input);
  assert.ok(!JSON.stringify(l).includes(KEY));
});

test('shadow: disagreement per field', async () => {
  const logs: ShadowRecord[] = [];
  const { f } = fake([res(200, answer('question', 0.9, 'me', 0.9))]);
  await ask(def, input, { provider: new ShadowProvider(new Prim(async () => haiku()), jev(f), { log: (r) => logs.push(r) }) });
  await settle();
  assert.equal(logs[0].agree, false); assert.deepEqual(logs[0].fields, { kind: false, addressed_to: true });
});

test('shadow: Jev erroring never fails the ask and is logged as an error', async () => {
  const logs: ShadowRecord[] = [];
  const p = new ShadowProvider(new Prim(async () => haiku()), jev(fake([res(500, 'boom ' + KEY)]).f), { log: (r) => logs.push(r) });
  const r = await ask(def, input, { provider: p });
  assert.equal(r.escalate, false);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(logs[0].agree, null); assert.match(logs[0].jev.error!, /Jev HTTP 500/); assert.ok(!JSON.stringify(logs[0]).includes(KEY));
});

test('shadow: a slow Jev does not delay the ask and times out on its own short timeout', async () => {
  const logs: ShadowRecord[] = [];
  const hang: FetchFn = (_u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('x'))));
  const p = new ShadowProvider(new Prim(async () => haiku()), jev(hang, { timeoutMs: 5000 }), { log: (r) => logs.push(r), timeoutMs: 40 });
  const t0 = Date.now();
  const r = await ask(def, input, { provider: p });
  assert.ok(Date.now() - t0 < 30, 'the ask waited for Jev'); assert.equal(r.escalate, false);
  assert.equal(logs.length, 0);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(logs.length, 1); assert.equal(logs[0].agree, null); assert.ok(logs[0].jev.error);
});

test('shadow: a primary error is passed on unchanged and still logged', async () => {
  const logs: ShadowRecord[] = [];
  const { f } = fake([res(200, answer('instruction', 0.9, 'me', 0.9))]);
  const p = new ShadowProvider(new Prim(async () => { throw new ModelError('rate_limit', 'slow down', 429); }), jev(f), { log: (r) => logs.push(r) });
  const r = await ask(def, input, { provider: p });
  assert.equal(r.escalate, true); assert.match(r.reason!, /rate_limit/);
  await settle();
  assert.equal(logs[0].agree, null); assert.match(logs[0].primary.error!, /slow down/); assert.ok(logs[0].jev.answer);
});

test('shadow: a throwing log never breaks anything; a span carries agreement, latencies and confidences', async () => {
  const spans: Record<string, unknown>[] = [];
  const tracer = { startSpan: (name: string) => { const a: Record<string, unknown> = { name }; spans.push(a); return { traceId: 't', spanId: 's', setAttributes: (x: object) => Object.assign(a, x), setStatus() {}, end() { a.ended = true; } }; } } as any;
  const { f } = fake([res(200, answer('instruction', 0.9, 'me', 0.9))]);
  const bad = new ShadowProvider(new Prim(async () => haiku()), jev(f), { log: () => { throw new Error('disk full'); } });
  assert.equal((await ask(def, input, { provider: bad })).escalate, false);
  await settle();
  const ok = new ShadowProvider(new Prim(async () => haiku()), jev(fake([res(200, answer('instruction', 0.9, 'me', 0.9))]).f), { log: () => {}, tracer });
  await ask(def, input, { provider: ok });
  await settle();
  assert.equal(spans.length, 1);
  assert.equal(spans[0]['swarm.shadow.agree'], 'yes'); assert.equal(spans[0]['swarm.shadow.primary_confidence'], 0.9);
  assert.equal(typeof spans[0]['swarm.shadow.jev_ms'], 'number'); assert.equal(spans[0].ended, true);
});

test('shadow is off unless asked for with a key present; a key alone sends nothing', async () => {
  const prim = new Prim(async () => haiku());
  assert.equal(withJevShadow(prim, { enabled: true, env: {}, log: () => {} }), prim);
  assert.equal(withJevShadow(prim, { enabled: true, env: { JEV_API_KEY: '' }, log: () => {} }), prim);
  const { f, calls } = fake([res(200, answer('instruction', 0.9, 'me', 0.9))]);
  const noFlag = withJevShadow(prim, { enabled: false, env, fetch: f, log: () => {} });
  assert.equal(noFlag, prim);
  await ask(def, input, { provider: noFlag });
  await settle();
  assert.equal(calls.length, 0, 'a key without the flag must send no request');
  const on = withJevShadow(prim, { enabled: true, env, log: () => {} });
  assert.ok(on instanceof ShadowProvider); assert.equal(on.id, 'claude-haiku-5-5');
});

test('no name from the deny list appears in docs, reflexes, eval, charters or playbooks', () => {
  const root = new URL('../../../', import.meta.url).pathname;
  const deny = fs.readFileSync(path.join(root, 'reflexes/cases/denylist.txt'), 'utf8').split('\n').map((l) => l.trim().toLowerCase()).filter(Boolean);
  assert.ok(deny.length >= 2);
  const hits: string[] = [];
  let code = false; // the stream code and its folders are scanned too, source files included
  const walk = (p: string) => {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const f = path.join(p, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(f); continue; }
      if (f.endsWith('denylist.txt') || !/\.(md|json|jsonl|txt)$/.test(e.name) && !(code && /\.(ts|js|html)$/.test(e.name))) continue;
      const text = fs.readFileSync(f, 'utf8').toLowerCase();
      for (const w of deny) if (new RegExp(`\\b${w}`).test(text)) hits.push(`${path.relative(root, f)}: ${w}`);
    }
  };
  for (const d of ['docs', 'reflexes', 'eval', 'charters', 'playbooks']) if (fs.existsSync(path.join(root, d))) walk(path.join(root, d));
  code = true;
  for (const d of ['rig/src/stream', 'rig/test/unit', 'stream']) if (fs.existsSync(path.join(root, d))) walk(path.join(root, d));
  assert.deepEqual(hits, []);
});

test('--shadow-jev is parsed and is off by default', async () => {
  const { parseRunArgs } = await import('../../src/args.ts');
  assert.equal(parseRunArgs(['a1', '--goal', 'x']).shadowJev, undefined);
  assert.equal(parseRunArgs(['a1', '--goal', 'x', '--shadow-jev']).shadowJev, true);
});

test('the request refuses redirects, so the key cannot follow one', async () => {
  let seen: string | undefined;
  const f: FetchFn = async (_u, init) => { seen = init.redirect; return res(200, answer('instruction', 0.9, 'me', 0.9)); };
  await jev(f).complete(req, sig());
  assert.equal(seen, 'error');
});

test('thresholds are per provider and default to the definition, exactly at the boundary too', async () => {
  const at = (th?: number) => jev(fake([res(200, answer('instruction', 0.9, 'me', 0.9))]).f, th === undefined ? {} : { threshold: th });
  assert.equal((await ask(def, input, { provider: at() })).escalate, false); // 0.81 against the definition's 0.7
  assert.equal((await ask(def, input, { provider: at(0.9) })).escalate, true);
  assert.equal((await ask(def, input, { provider: at(0.81) })).escalate, false); // exactly the threshold is trusted
  assert.equal(new JevProvider({ env: { ...env, JEV_THRESHOLD: '0.4' } }).threshold, 0.4);
  assert.throws(() => new JevProvider({ env, threshold: 1.5 }), /from 0 to 1/);
  const sh = new ShadowProvider(new Prim(async () => haiku()), at(0.5), { log: () => {} });
  assert.equal(sh.threshold, undefined); // the primary's setting is what applies
});

test('shadow.jsonl is capped: at the size it moves to .1 and only one previous file is kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-'));
  try {
    const file = path.join(dir, 'shadow.jsonl');
    const log = shadowLog(file, 300);
    const rec = (n: number) => ({ at: 'x', reflex: 'r', version: 1, hash: 'h', input: { line: 'l' + n }, primary: { model: 'a', ms: 1 }, jev: { model: 'b', ms: 1 }, agree: null, fields: null }) as ShadowRecord;
    for (let i = 0; i < 12; i++) log(rec(i));
    assert.deepEqual(fs.readdirSync(dir).sort(), ['shadow.jsonl', 'shadow.jsonl.1']);
    assert.ok(fs.statSync(file).size < 600);
    assert.match(fs.readFileSync(file, 'utf8'), /l11/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
