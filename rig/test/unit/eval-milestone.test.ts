// Level 3 scoring pieces that need no game: the cost guard, the truth twins, belief agreement and the trace reader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addSpend, checkBudget, monthSpent, readTrace } from '../../src/eval/milestone.ts';
import type { Evaluation } from '../../src/eval/charter-truth.ts';
import { beliefAgreement, falseDone, finalAgreement, firstTrue, timeToKnow, loadCharter, luaFor, nodesOf, pollLua } from '../../src/eval/charter-truth.ts';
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

const city = () => nodesOf(loadCharter('burner-city'));
const truth = (o: Record<string, boolean>) => ({ 'furnace-placed': false, 'drill-placed': false, 'drill-working': false, 'furnace-smelting': false, 'iron-plates': false, ...o });

test('final agreement: unknown, a missing goal and a wrong verdict all disagree; exactly 95% is not reached by 4 of 5', () => {
  const nodes = city();
  const t = { tick: 900, truth: truth({ 'furnace-placed': true, 'drill-placed': true, 'drill-working': true, 'furnace-smelting': true, 'iron-plates': true }) };
  const all = { tick: 900, verdicts: { 'furnace-placed': 'done', 'drill-placed': 'done', 'drill-working': 'done', 'furnace-smelting': 'done', 'iron-plates': 'done' } };
  assert.deepEqual(finalAgreement(nodes, t, all), { agree: 5, total: 5 });
  assert.deepEqual(finalAgreement(nodes, t, { tick: 900, verdicts: { ...all.verdicts, 'iron-plates': 'unknown' } }), { agree: 4, total: 5 });
  const { 'iron-plates': _x, ...missing } = all.verdicts;
  assert.deepEqual(finalAgreement(nodes, t, { tick: 900, verdicts: missing }), { agree: 4, total: 5 });
  assert.deepEqual(finalAgreement(nodes, { tick: 900, truth: truth({}) }, { tick: 900, verdicts: { ...all.verdicts, 'furnace-placed': 'not_done' } }), { agree: 1, total: 5 });
  assert.deepEqual(finalAgreement(nodes, undefined, undefined), { agree: 0, total: 5 });
});

test('false done counts a claim against a false truth once per stretch, also a latched goal that went untrue; a claim between two samples that turn true is not one', () => {
  const nodes = city();
  const s = (tick: number, v: boolean) => ({ tick, truth: truth({ 'furnace-placed': v }) });
  const ev = (tick: number, v: string) => ({ tick, verdicts: { 'furnace-placed': v } });
  // claim at 300 while the samples at 0 and 600 are both false: one false done, the next claim in a row is the same stretch
  assert.equal(falseDone(nodes, [s(0, false), s(600, false)], [ev(300, 'done'), ev(400, 'done')]), 1);
  // true at the sample after: not false
  assert.equal(falseDone(nodes, [s(0, false), s(600, true)], [ev(300, 'done')]), 0);
  // latched done, truth later false (fuel ran out, furnace picked up): counts, and again after a not-done evaluation in between
  assert.equal(falseDone(nodes, [s(0, true), s(600, false), s(1200, false), s(1800, true), s(2400, false), s(3000, false)], [ev(100, 'done'), ev(900, 'done'), ev(1900, 'done'), ev(2700, 'done')]), 2);
  assert.equal(falseDone(nodes, [s(0, true)], [ev(100, 'done')]), 0);
});

test('time to know: median of ticks from true to believed, never below 0, only goals that both held and were believed', () => {
  const nodes = city();
  const firsts = { 'furnace-placed': 600, 'drill-placed': 1200, 'drill-working': 1800, 'furnace-smelting': null, 'iron-plates': 2400 } as Record<string, number | null>;
  const evs: Evaluation[] = [{ tick: 900, verdicts: { 'furnace-placed': 'done', 'drill-placed': 'unknown' } }, { tick: 1500, verdicts: { 'drill-placed': 'done', 'drill-working': 'done' } }, { tick: 2000, verdicts: { 'furnace-smelting': 'done' } }];
  const r = timeToKnow(nodes, firsts, evs);
  assert.deepEqual(r.perGoal, { 'furnace-placed': 300, 'drill-placed': 300, 'drill-working': 0 });
  assert.equal(r.median, 300);
  assert.equal(timeToKnow(nodes, {}, []).median, null);
});

test('run-wide belief agreement stays as an informational number', () => {
  const nodes = city();
  const b = beliefAgreement(nodes, [{ tick: 0, truth: { 'furnace-placed': true, 'drill-placed': false } }], [
    { tick: 100, verdicts: { 'furnace-placed': 'done', 'drill-placed': 'unknown' } },
    { tick: 200, verdicts: { 'furnace-placed': 'not_done', 'drill-placed': 'not_done' } },
  ]);
  assert.deepEqual(b, { agree: 2, total: 4 });
});

test('a sustained twin first holds after its whole sustain time of true samples; a break restarts it; later goals are not scored', () => {
  const nodes = nodesOf(loadCharter('burner-city-2'));
  const w = nodes.find((n) => n.id === 'drills-working')!;
  assert.equal(w.sustainTicks, 7200);
  const s = (tick: number, v: boolean) => ({ tick, truth: { 'drills-working': v } });
  const f = (samples: ReturnType<typeof s>[]) => firstTrue(nodes, samples)['drills-working'];
  assert.equal(f([s(0, true), s(3600, true), s(7200, true), s(7800, true)]), 7200);
  assert.equal(f([s(0, true), s(3600, false), s(4200, true), s(8000, true), s(11400, true)]), 11400);
  assert.equal(f([s(0, true), s(3600, true)]), null);
  assert.equal(nodes.find((n) => n.id === 'offshore-pump-placed')!.later, true);
  assert.equal(nodes.find((n) => n.id === 'iron-plates')!.later, false);
});

test('every check kind of burner-city-2 has a twin that names its own thresholds', () => {
  const nodes = nodesOf(loadCharter('burner-city-2'));
  assert.deepEqual(nodes.filter((n) => n.leaf && !n.lua).map((n) => n.id), []);
  const lua = (id: string) => nodes.find((n) => n.id === id)!.lua!;
  assert.match(lua('drills-feed-furnaces'), /mining_target.name == "iron-ore"/);
  assert.match(lua('coal-drill-feeds-chest'), /"wooden-chest", "iron-chest"/);
  assert.match(lua('drills-reserve'), /get_item_count\(\) >= \d+/);
  assert.match(lua('chest-reserve'), /get_item_count\("coal"\)[^]*>= \d+/);
  assert.match(lua('drills-working'), /entity_status.working/);
  assert.match(lua('automation-started'), /research_queue/);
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
  const [f] = evalRows(JSON.stringify({ kind: 'episode', id: 'x', suite: 's', level: 'milestone', case: 'c', version: 1, verdict: 'pass', pass: true, startedAt: '2026-12-19T00:00:00Z', finalAgreement: 0.96, falseDone: 0, timeToKnowTicks: 300, variant: 'on', playbooks: ['a', 'b'] }));
  assert.equal(f.final_agreement, 0.96); assert.equal(f.false_done, 0); assert.equal(f.time_to_know_ticks, 300); assert.equal(f.variant, 'on'); assert.equal(f.playbooks, 'a,b');
  assert.deepEqual(evalGoalRows(line), [{ episode_id: 's:c:1', goal: 'g', leaf: true, truth_first_tick: 600, agent_first_done_tick: null, agent_final: 'unknown', truth_final: true }]);
});
