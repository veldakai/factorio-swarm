// Unit tests: AnthropicModel against a fake SDK client (no network), error mapping, and ScriptedModel.
import test from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { AnthropicModel, ModelError, ScriptedModel, say, toModelError, toolUses, calls } from '../../src/model.ts';

const REQ = { system: 'SYS', tools: [{ name: 't', description: 'd', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false } }], messages: [{ role: 'user' as const, content: 'go' }] };
const sig = new AbortController().signal;

function fakeClient(response: any, seen: any[] = []) {
  return { beta: { messages: { create: async (p: any, o: any) => { seen.push({ p, o }); if (response instanceof Error) throw response; return response; } } } } as any;
}
const API_REPLY = {
  model: 'claude-sonnet-5-5', stop_reason: 'tool_use', stop_details: null,
  content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'tool_use', id: 'x1', name: 't', input: {} }],
  usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 700, cache_creation_input_tokens: 300 },
};

test('the request caches tools and system, uses adaptive thinking and the refusal fallback', async () => {
  const seen: any[] = [];
  const m = new AnthropicModel({ client: fakeClient(API_REPLY, seen) });
  const r = await m.call(REQ, sig);
  const p = seen[0].p;
  assert.equal(p.model, 'claude-sonnet-5-5');
  assert.deepEqual(p.thinking, { type: 'adaptive' });
  assert.deepEqual(p.system, [{ type: 'text', text: 'SYS', cache_control: { type: 'ephemeral' } }]);
  assert.deepEqual(p.cache_control, { type: 'ephemeral' });
  assert.equal('strict' in p.tools[0], false); // 23 tools: the API allows 20 strict ones; inputs are validated in validateInput
  assert.equal(p.fallbacks, 'default');
  assert.deepEqual(p.betas, ['server-side-fallback-2026-07-01']);
  assert.equal('tool_choice' in p, false); // forced tool choice is a 400 on this model
  assert.equal(seen[0].o.signal, sig);
  assert.equal(r.stopReason, 'tool_use');
  assert.deepEqual(r.usage, { input: 10, output: 5, cacheRead: 700, cacheWrite: 300 });
  assert.equal(toolUses(r.content)[0].id, 'x1');
  assert.equal(r.content[0].type, 'thinking'); // kept for the next turn
});

test('a model without refusal fallback is sent without it', async () => {
  const seen: any[] = [];
  await new AnthropicModel({ model: 'claude-haiku-5-5', client: fakeClient(API_REPLY, seen) }).call(REQ, sig);
  assert.equal('fallbacks' in seen[0].p, false);
  assert.equal('betas' in seen[0].p, false);
});

test('refusal details and missing cache counts come through', async () => {
  const m = new AnthropicModel({ client: fakeClient({ model: 'claude-sonnet-5-5', content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: 'no' }, usage: { input_tokens: 1, output_tokens: 0 } }) });
  const r = await m.call(REQ, sig);
  assert.equal(r.stopReason, 'refusal');
  assert.deepEqual(r.stopDetails, { category: 'cyber', explanation: 'no' });
  assert.deepEqual(r.usage, { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 });
});

test('SDK errors map by class', async () => {
  const gen = (status: number) => Anthropic.APIError.generate(status, { error: { type: 'x', message: 'm' } }, 'm', new Headers());
  const kind = (e: unknown) => toModelError(e).kind;
  assert.equal(kind(gen(401)), 'auth');
  assert.equal(kind(gen(403)), 'auth');
  assert.equal(kind(gen(402)), 'billing');
  assert.equal(kind(gen(429)), 'rate_limit');
  assert.equal(kind(gen(529)), 'overloaded');
  assert.equal(kind(gen(503)), 'overloaded');
  assert.equal(kind(gen(400)), 'bad_request');
  assert.equal(kind(gen(500)), 'api');
  assert.equal(kind(new Anthropic.APIConnectionError({ message: 'down' })), 'connection');
  assert.equal(kind(new Anthropic.APIUserAbortError()), 'aborted');
  assert.equal(kind(new Anthropic.CredentialsError('none')), 'auth');
  assert.equal(kind(new Anthropic.AnthropicError('before send')), 'client');
  assert.equal(kind(new Error('other')), 'unknown');
  await assert.rejects(new AnthropicModel({ client: fakeClient(gen(429)) }).call(REQ, sig), (e: any) => e instanceof ModelError && e.kind === 'rate_limit' && e.status === 429);
});

test('ScriptedModel plays its answers in order, records requests and runs out loudly', async () => {
  const m = new ScriptedModel([say('a'), calls([['t', {}]]), new ModelError('overloaded', 'busy'), async () => say('late')]);
  assert.equal((await m.call(REQ, sig)).stopReason, 'end_turn');
  assert.equal((await m.call(REQ, sig)).stopReason, 'tool_use');
  await assert.rejects(m.call(REQ, sig), /busy/);
  assert.equal((await m.call(REQ, sig)).content[0].text, 'late');
  await assert.rejects(m.call(REQ, sig), /no more answers/);
  assert.equal(m.requests.length, 5);
});
