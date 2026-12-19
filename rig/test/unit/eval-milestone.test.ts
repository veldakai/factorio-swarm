// Level 3 scoring pieces that need no game: the cost guard, the truth twins, belief agreement and the trace reader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addSpend, checkBudget, monthSpent, readTrace } from '../../src/eval/milestone.ts';
import { beliefAgreement, firstTrue, loadCharter, luaFor, nodesOf, pollLua } from '../../src/eval/charter-truth.ts';
import { evalGoalRows, evalRows } from '../../../obs/rows.ts';

const jobs = (n: number, usd: number) => Array.from({ length: n }, () => ({ expectUsd: usd }));

test('the cost guard refuses without --budget, over budget and over the month, and starts nothing in those cases', () => {
  assert.throws(() => checkBudget(jobs(4, 0.03), undefined, 0), /--budget/);
  assert.throws(() => checkBudget(jobs(4, 0.03), 0.1, 0), /over --budget 0.1/);
  assert.throws(() => checkBudget(jobs(4, 0.03), 5, 29.95), /cap/);
  assert.equal(checkBudget(jobs(4, 0.03), 0.6, 0), 0.12);
});

test('the monthly ledger adds up per month', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-sp-')), 's.json');
  const now = new Date('2026-12-19T10:00:00Z');
  addSpend(0.1, f, now); addSpend(0.05, f, now);
  assert.equal(monthSpent(f, now), 0.15);
  assert.equal(monthSpent(f, new Date('2027-01-02T00:00:00Z')), 0);
});

test('every check kind of burner-city has a truth twin', () => {
  const nodes = nodesOf(loadCharter('burner-city'));
  assert.equal(nodes.filter((n) => n.leaf && !n.lua).length, 0);
  assert.match(pollLua(nodes), /furnace-placed/);
  assert.match(luaFor({ kind: 'state', is: 'inventory_at_least', item: 'iron-plate', count: 20 })!, /get_item_count\("iron-plate"\)/);
  assert.equal(luaFor({ kind: 'event', name: 'x' }), null);
});

test('first tick by truth, parents settle when the last child held', () => {
  const nodes = nodesOf(loadCharter('burner-city'));
  const leaves = nodes.filter((n) => n.leaf).map((n) => n.id);
  const samples = [
    { tick: 0, truth: Object.fromEntries(leaves.map((l) => [l, false])) },
    { tick: 600, truth: Object.fromEntries(leaves.map((l, i) => [l, i < 2])) },
    { tick: 1200, truth: Object.fromEntries(leaves.map((l) => [l, true])) },
  ];
  const f = firstTrue(nodes, samples);
  assert.equal(f[leaves[0]], 600);
  assert.equal(f[leaves[4]], 1200);
  assert.equal(f['burner-city'], 1200);
  assert.equal(firstTrue(nodes, samples.slice(0, 2))['burner-city'], null);
});

test('belief agreement: unknown is a disagreement, a done claim against false truth too', () => {
  const nodes = nodesOf(loadCharter('burner-city'));
  const samples = [{ tick: 0, truth: { 'furnace-placed': true, 'drill-placed': false } }];
  const b = beliefAgreement(nodes, samples, [
    { tick: 100, verdicts: { 'furnace-placed': 'done', 'drill-placed': 'unknown' } },
    { tick: 200, verdicts: { 'furnace-placed': 'not_done', 'drill-placed': 'not_done' } },
  ]);
  assert.deepEqual(b, { agree: 2, total: 4 });
});

test('the trace reader counts model calls, cost, tool failures and goal evaluations', () => {
  const span = (name: string, attributes: object) => JSON.stringify({ traceId: 'a'.repeat(32), name, attributes });
  const r = readTrace([
    span('chat claude-haiku-5-5', { 'swarm.cost_usd': 0.01 }), span('chat claude-haiku-5-5', { 'swarm.cost_usd': 0.005 }),
    span('tool look', { 'swarm.tool.ok': true }), span('tool craft', { 'swarm.tool.ok': false }),
    span('evaluate', { 'swarm.tick': 300, 'swarm.goal.furnace-placed': 'done: seen' }), 'not json',
  ].join('\n'));
  assert.equal(r.modelCalls, 2); assert.equal(r.costUsd, 0.015); assert.equal(r.toolCalls, 2); assert.equal(r.toolFailures, 1);
  assert.deepEqual(r.evals, [{ tick: 300, verdicts: { 'furnace-placed': 'done' } }]);
  assert.equal(r.traceId, 'a'.repeat(32));
});

test('rows: an episode line gives its episode row with gate use and one row per goal', () => {
  const line = JSON.stringify({ kind: 'episode', id: 's:c:1', suite: 's', level: 'milestone', case: 'c', version: 1, verdict: 'pass', pass: true, startedAt: '2026-12-19T00:00:00Z', viaGate: true, toolCalls: 4, toolFailures: 1, beliefAgreement: 0.5, goals: [{ goal: 'g', leaf: true, truthFirstTick: 600, agentFirstDoneTick: null, agentFinal: 'unknown', truthFinal: true }] });
  const [e] = evalRows(line);
  assert.equal(e.via_gate, true); assert.equal(e.tool_failures, 1); assert.equal(e.belief_agreement, 0.5);
  assert.deepEqual(evalGoalRows(line), [{ episode_id: 's:c:1', goal: 'g', leaf: true, truth_first_tick: 600, agent_first_done_tick: null, agent_final: 'unknown', truth_final: true }]);
});
