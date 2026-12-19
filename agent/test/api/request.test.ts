// Real-API check of the whole request the runtime sends: its system prompt, tool list and options, a one-line user
// message, then a tool round trip. Costs real money (well under 50 cents in all) and is not part of npm test:
//   ANTHROPIC_PROFILE=swarm node --test agent/test/api/
// Skipped when no credentials are named in the environment. Never exports or writes credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AnthropicModel, textOf, toolUses, type Message, type ModelResponse } from '../../src/model.ts';
import { defaultTools, validateInput } from '../../src/tools.ts';
import { composeSystem, listPlaybooks } from '../../src/playbooks.ts';
import { OPERATOR_PROMPT } from '../../src/prompt.ts';
import { costUsd } from '../../src/budget.ts';
import { DEFAULT_MODEL } from '../../src/defaults.ts';
import { fakeHands } from '../unit/helpers.ts';

const HAVE_CREDENTIALS = Boolean(process.env.ANTHROPIC_PROFILE || process.env.ANTHROPIC_API_KEY);
const BUDGET_USD = 0.5;
const SKIP = HAVE_CREDENTIALS ? false : 'set ANTHROPIC_PROFILE (or ANTHROPIC_API_KEY) to run the real API check';

// What `swarm agent run` sends: the operator prompt plus the playbook catalogue, the default tool set, default options.
const system = composeSystem(OPERATOR_PROMPT, [], listPlaybooks());
const tools = defaultTools();
const model = new AnthropicModel({ model: DEFAULT_MODEL, maxTokens: 1024 });
const signal = () => AbortSignal.timeout(90_000);

let spent = 0;
function report(label: string, r: ModelResponse): void {
  const usd = costUsd(r.model, r.usage);
  spent += usd;
  console.log(`${label}: ${r.model} stop=${r.stopReason} ${JSON.stringify(r.usage)} blocks=[${r.content.map((b) => b.type)}] cost $${usd.toFixed(4)} (total $${spent.toFixed(4)})`);
  assert.ok(spent < BUDGET_USD, 'real-call budget exceeded');
}

test('the runtime request is accepted and the prompt cache is written', { skip: SKIP }, async () => {
  const r = await model.call({ system, tools: tools.specs(), messages: [{ role: 'user', content: 'Reply with the single word ok.' }] }, signal());
  report('hello', r);
  assert.ok(['end_turn', 'tool_use'].includes(r.stopReason), r.stopReason);
  assert.ok(r.usage.input + r.usage.cacheRead + r.usage.cacheWrite > 1000, 'the prefix (tools and system) is counted');
  assert.ok(r.usage.output > 0);
  // Written now, or already read because an earlier run within five minutes wrote the same prefix.
  assert.ok(r.usage.cacheWrite + r.usage.cacheRead > 0, 'the prefix was cached');
});

test('a tool round trip is accepted, thinking blocks go back unchanged, and the cache is read', { skip: SKIP }, async () => {
  const messages: Message[] = [{ role: 'user', content: 'Call the glance tool once to see where you stand, then say ok.' }];
  const first = await model.call({ system, tools: tools.specs(), messages }, signal());
  report('tool call', first);
  assert.ok(first.usage.cacheRead > 1000, `the prefix is read from the cache (read ${first.usage.cacheRead})`);
  assert.equal(first.stopReason, 'tool_use');
  const calls = toolUses(first.content);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'glance');
  assert.equal(validateInput(tools.get('glance')!.input_schema, calls[0].input), null);

  const result = await tools.get('glance')!.run(fakeHands().hands, calls[0].input);
  assert.equal(result.ok, true);
  messages.push(
    { role: 'assistant', content: first.content }, // all blocks, thinking included, exactly as received
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: calls[0].id, content: JSON.stringify(result) }] },
  );
  const second = await model.call({ system, tools: tools.specs(), messages }, signal());
  report('tool result', second);
  assert.ok(['end_turn', 'tool_use'].includes(second.stopReason), second.stopReason);
  assert.ok(second.usage.cacheRead > 1000, 'the prefix is read from the cache again');
  assert.ok(textOf(second.content).length > 0 || toolUses(second.content).length > 0);
});
