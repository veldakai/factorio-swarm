// Real-API check of the planner request: the system prompt, the JSON-schema output, adaptive thinking and the prompt cache,
// with a one-goal charter. Costs real money (well under 50 cents) and is not part of npm test:
//   ANTHROPIC_PROFILE=swarm node --test agent/test/api/planner-request.test.ts
// Skipped when no credentials are named in the environment, like request.test.ts. Never exports or writes credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { Budget } from '../../src/budget.ts';
import { AnthropicPlanModel, Planner } from '../../src/planner.ts';
import { loadIntent } from '../../src/planner.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';

const HAVE_CREDENTIALS = Boolean(process.env.ANTHROPIC_PROFILE || process.env.ANTHROPIC_API_KEY);
const SKIP = HAVE_CREDENTIALS ? false : 'set ANTHROPIC_PROFILE (or ANTHROPIC_API_KEY) to run the real API check';

test('the planner request is accepted, answers inside the schema, and the plan is valid', { skip: SKIP }, async () => {
  const spans: SpanRecord[] = [];
  const budget = new Budget({ capUsdPerHour: 1 });
  const agentBudget = new Budget({ capUsdPerHour: 1 });
  const charter = loadIntent('starter-intent');
  const planner = new Planner({ model: new AnthropicPlanModel(), budget, agentBudget, memory: new Memory(), charter, tracer: createTracer({ sink: (r) => spans.push(r) }), rateReadable: true,
    playbooks: [{ name: 'burner-city', description: 'burner age basics' }] });
  const r = await planner.plan('start', { goals: [], results: new Map(), outcomes: [], tick: 0 });
  console.log(`plan: ${r.kind} cost $${r.costUsd.toFixed(4)} ${r.kind === 'plan' ? r.goals.length + ' top goals, ' + r.tasks.length + ' tasks' : r.reason}`);
  assert.equal(r.kind, 'plan', r.kind === 'plan' ? '' : r.reason);
  assert.ok(r.costUsd > 0 && r.costUsd < 0.5, 'cost is counted and under 50 cents');
  assert.ok(Math.abs(agentBudget.spent() - r.costUsd) < 1e-9);
  const a = spans.find((s) => s.name.startsWith('chat '))!.attributes;
  assert.equal(a['swarm.rung'], 'planner');
  assert.equal(a['swarm.plan_outcome'], 'accepted');
  assert.ok(Number(a['gen_ai.usage.input_tokens']) + Number(a['gen_ai.usage.cache_creation.input_tokens']) + Number(a['gen_ai.usage.cache_read.input_tokens']) > 1000, 'the system prompt is counted');
  assert.ok(Number(a['gen_ai.usage.output_tokens']) > 0);
});
