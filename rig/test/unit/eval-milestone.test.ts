// Level 3 scoring pieces that need no game: the cost guard, the truth twins, belief agreement and the trace reader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BudgetGuard, addSpend, checkBudget, episodeEnv, monthSpent, readTrace, requireBilling } from '../../src/eval/milestone.ts';
import type { Evaluation } from '../../src/eval/charter-truth.ts';
import { AGENT_ENV_BLOCKED } from '../../src/eval/milestone.ts';
import { testRootWarning } from '../../src/paths.ts';
import { beliefAgreement, falseDoneAtEnd, earlyDone, truthAt, finalAgreement, firstTrue, record, timeToKnow, loadCharter, luaFor, nodesOf, pollLua, windowHolds, type Node, type Sample } from '../../src/eval/charter-truth.ts';
import { runAb } from '../../src/eval/ab.ts';
import { cleanMedian, loadFacts, runSuite, summary, type Episode } from '../../src/eval/run.ts';
import { finalUnknown } from '../../src/eval/charter-truth.ts';
import { evalGoalRows, evalRows } from '../../../obs/rows.ts';

const jobs = (n: number, usd: number) => Array.from({ length: n }, () => ({ expectUsd: usd }));

test('the cost guard refuses without --budget, over budget and over the month, and starts nothing in those cases', () => {
  assert.throws(() => checkBudget(jobs(4, 0.03), undefined, 0), /--budget/);
  assert.throws(() => checkBudget(jobs(4, 0.03), 0.1, 0), /over --budget 0.1/);
  assert.throws(() => checkBudget(jobs(4, 0.03), 5, 29.95), /cap/);
  assert.equal(checkBudget(jobs(4, 0.03), 0.6, 0), 0.12);
});

test('a milestone evaluation without --billing is refused before anything starts; the agent gets only what its way of paying needs', async () => {
  assert.throws(() => requireBilling(undefined), /say who pays, --billing subscription .* or --billing api .*nothing was started/);
  assert.throws(() => requireBilling('both'), /--billing must be/);
  await assert.rejects(runSuite({ level: 'milestone', slots: ['ev1'], budget: 1, log: () => {} }), /say who pays/);
  await assert.rejects(runAb({ caseId: 'none', playbook: 'x', slots: ['ev1'], budget: 1 }), /say who pays/);
  const base = { PATH: '/bin', ANTHROPIC_API_KEY: 'k', ANTHROPIC_PROFILE: 'other', FSWARM_RCON_PASS: 'r', CLAUDE_CONFIG_DIR: '/c' };
  assert.deepEqual(episodeEnv(base, 'subscription'), { PATH: '/bin', CLAUDE_CONFIG_DIR: '/c' });
  assert.deepEqual(episodeEnv(base, 'api'), { PATH: '/bin', CLAUDE_CONFIG_DIR: '/c', ANTHROPIC_API_KEY: 'k', ANTHROPIC_PROFILE: 'swarm' });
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

test('false done at the end: only the final evaluation against the twin over its window; a goal that was true or false earlier does not count', () => {
  const nodes = city();
  const s = (tick: number, v: boolean) => ({ tick, truth: truth({ 'furnace-placed': v }) });
  const ev = (tick: number, v: string) => ({ tick, verdicts: { 'furnace-placed': v } });
  assert.equal(falseDoneAtEnd(nodes, [s(0, false), s(600, false)], ev(900, 'done')), 1);
  assert.equal(falseDoneAtEnd(nodes, [s(0, false), s(600, true)], ev(900, 'done')), 0);
  // latched then untrue at the end counts; false earlier but true at the end does not
  assert.equal(falseDoneAtEnd(nodes, [s(0, true), s(600, false)], ev(100, 'done')), 1);
  assert.equal(falseDoneAtEnd(nodes, [s(0, false), s(600, true)], ev(100, 'not_done')), 0);
  // no final evaluation (wall limit before the first one) or no sample: null, not zero
  assert.equal(falseDoneAtEnd(nodes, [], ev(100, 'done')), null);
  assert.equal(falseDoneAtEnd(nodes, [s(0, false)], undefined), null);
});

test('truth at a tick: a sustained goal needs a run spanning its sustain time, exactly at the boundary too; a window goal uses its sample', () => {
  const sus: Node = { id: 'g', leaf: true, lua: 'x', later: false, sustainTicks: 1200 };
  const s = (tick: number, v: boolean) => ({ tick, truth: { g: v } });
  const run = [s(0, false), s(600, true), s(1200, true), s(1800, true)];
  assert.equal(truthAt(sus, run, 1200), false); // run 600 to 1200 spans 600
  assert.equal(truthAt(sus, run, 1799), false);
  assert.equal(truthAt(sus, run, 1800), true); // exactly 1200
  assert.equal(truthAt(sus, run, 1000), false); // sample 600: a single true sample spans nothing
  assert.equal(truthAt(sus, [s(0, true), s(600, false)], 700), false);
  const win: Node = { id: 'g', leaf: true, lua: 'x', later: false, window: { entity: 'e', count: 1, ticks: 600 } };
  assert.equal(truthAt(win, [s(0, true), s(600, false)], 100), true);
  assert.equal(truthAt(win, [s(100, true)], 0), true); // before the first sample: the first sample
});

test('a sustained goal the agent calls done after its window is not a false done; before the window it is judged against the window', () => {
  const sus: Node = { id: 'g', leaf: true, lua: 'x', later: false, sustainTicks: 1200 };
  const s = (tick: number, v: boolean) => ({ tick, truth: { g: v } });
  const run = [s(0, true), s(600, true), s(1200, true)];
  assert.equal(falseDoneAtEnd([sus], run, { tick: 1300, verdicts: { g: 'done' } }), 0);
  assert.equal(falseDoneAtEnd([sus], run.slice(0, 2), { tick: 700, verdicts: { g: 'done' } }), 1);
  assert.deepEqual(beliefAgreement([sus], run, [{ tick: 700, verdicts: { g: 'not_done' } }, { tick: 1300, verdicts: { g: 'done' } }]), { agree: 2, total: 2 });
});

test('early done: counts goals called done before truth first held or that never held; median lead in seconds; a claim at the first tick is not early', () => {
  const nodes = city();
  const ev = (tick: number, ids: string[]) => ({ tick, verdicts: Object.fromEntries(ids.map((i) => [i, 'done'])) });
  const firsts = { 'furnace-placed': 600, 'drill-placed': 1200, 'drill-working': null, 'furnace-smelting': 600, 'iron-plates': 3600 } as Record<string, number | null>;
  const r = earlyDone(nodes, firsts, [ev(0, ['furnace-placed']), ev(600, ['furnace-smelting']), ev(1200, ['drill-placed', 'drill-working']), ev(3000, ['iron-plates'])]);
  assert.equal(r.count, 3); // furnace-placed 10 s early, drill-working never held, iron-plates 10 s early
  assert.equal(r.medianLeadS, 10);
  assert.deepEqual(earlyDone(nodes, firsts, []), { count: 0, medianLeadS: null });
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
  const id = 'drills-working';
  const plain: Node[] = [{ id, leaf: true, lua: 'return true', later: false, sustainTicks: 7200 }]; // a sustained check that is not a window
  const s = (tick: number, v: boolean) => ({ tick, truth: { [id]: v } });
  const f = (samples: ReturnType<typeof s>[]) => firstTrue(plain, samples)[id];
  assert.equal(f([s(0, true), s(3600, true), s(7200, true), s(7800, true)]), 7200);
  assert.equal(f([s(0, true), s(3600, false), s(4200, true), s(8000, true), s(11400, true)]), 11400);
  assert.equal(f([s(0, true), s(3600, true)]), null);
  assert.equal(nodes.find((n) => n.id === 'offshore-pump-placed')!.later, true);
  assert.equal(nodes.find((n) => n.id === 'iron-plates')!.later, false);
});

// The window twin at the boundaries of the agent-side tests (agent/test/unit/charter-v2.test.ts, "window:"): samples of each machine's status.
function windowRig(count = 1) {
  const w = { entity: 'stone-furnace', count, ticks: 7200 };
  const node: Node = { id: 'w', leaf: true, lua: 'return true', later: false, window: w };
  const samples: Sample[] = [];
  // one sample: the status of each machine (unit number to status) at a tick; true when the window holds there
  const look = (tick: number, ...statuses: string[]): boolean => {
    record([node], samples, { tick, truth: {}, status: { w: Object.fromEntries(statuses.map((s, i) => [String(i + 1), s])) } });
    return samples[samples.length - 1].truth.w;
  };
  return { look, samples, node };
}

test('window twin: one idle sample between two deliveries does not reset a working furnace; the exact two thirds pass', () => {
  const { look } = windowRig();
  assert.equal(look(0, 'working'), false);
  assert.equal(look(3600, 'no_ingredients'), false);
  assert.equal(look(7200, 'working'), true); // 2 of 3 working over exactly two minutes
});

test('window twin: below two thirds, or two idle samples in a row, does not pass; no_fuel and full_output start the window again', () => {
  const half = windowRig();
  half.look(0, 'no_ingredients'); half.look(2400, 'working'); half.look(4800, 'no_ingredients');
  assert.equal(half.look(7200, 'working'), false); // 2 of 4 working
  const two = windowRig();
  two.look(0, 'working'); two.look(3600, 'no_ingredients'); two.look(5400, 'no_ingredients');
  assert.equal(two.look(7200, 'working'), false);
  assert.equal(two.look(14400, 'working'), true); // a fresh run of two minutes after the failure
  const fuel = windowRig();
  fuel.look(0, 'working'); fuel.look(3600, 'working'); fuel.look(5000, 'no_fuel');
  assert.equal(fuel.look(7200, 'working'), false);
  assert.equal(fuel.look(9000, 'working'), false); // 4000 ticks since the failure: not yet two minutes
  assert.equal(fuel.look(12200, 'working'), false);
  assert.equal(fuel.look(14400, 'working'), true);
  const full = windowRig();
  full.look(0, 'working'); full.look(3600, 'working');
  assert.equal(full.look(7200, 'full_output'), false);
});

test('window twin: count machines must each hold, a machine that vanished does not count, and the goal truth feeds firstTrue', () => {
  const two = windowRig(2);
  two.look(0, 'working', 'working'); two.look(3600, 'working', 'no_ingredients');
  assert.equal(two.look(7200, 'working', 'working'), true); // the second had one idle sample: still holds
  const bad = windowRig(2);
  bad.look(0, 'working', 'working'); bad.look(3600, 'working', 'working');
  assert.equal(bad.look(7200, 'working', 'no_fuel'), false);
  const gone = windowRig(2);
  gone.look(0, 'working', 'working'); gone.look(3600, 'working', 'working');
  assert.equal(gone.look(7200, 'working'), false); // one machine left
  assert.equal(windowHolds('w', gone.node.window!, gone.samples, 2), false); // read again: the same answer
  const ok = windowRig();
  for (const t of [0, 3600, 7200, 7800]) ok.look(t, 'working');
  assert.equal(firstTrue([ok.node], ok.samples).w, 7200);
});

test('window twin: the poll asks for the status of every machine and the charter goals are window goals', () => {
  const nodes = nodesOf(loadCharter('burner-city-2'));
  assert.deepEqual(nodes.filter((n) => n.window).map((n) => [n.id, n.window!.entity, n.window!.count, n.window!.ticks]), [['drills-working', 'burner-mining-drill', 4, 7200], ['furnaces-working', 'stone-furnace', 3, 7200]]);
  assert.match(pollLua(nodes), /st\["furnaces-working"\] = [^]*find_entities_filtered\{name = "stone-furnace"/);
});

test('twin: an empty entity list is rejected, not turned into "any entity"', () => {
  assert.throws(() => luaFor({ kind: 'state', is: 'seen_at_least', entity: [], count: 1 }), /name list is empty/);
  assert.throws(() => luaFor({ kind: 'state', is: 'holds_item', entity: [], item: 'coal', min: 1, count: 1 }), /name list is empty/);
});

test('shared fixture: the twin gives the verdicts of any-chest-case.json (its Lua is read back for names, item, thresholds)', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', '..', '..', 'agent', 'test', 'fixtures', 'any-chest-case.json'), 'utf8'));
  type E = { name: string; coal: number };
  // No Lua here: read what the generated code asks for and answer it over the fixture's entities.
  const twin = (check: unknown, entities: E[]): boolean => {
    const lua = luaFor(check as Parameters<typeof luaFor>[0])!;
    const names = [...(/name = \{([^}]*)\}/.exec(lua)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    assert.ok(names.length, lua);
    const mine = entities.filter((e) => names.includes(e.name));
    const item = /get_item_count\("([^"]+)"\)/.exec(lua);
    if (!item) return mine.length >= Number(/>= (\d+)$/.exec(lua)![1]); // seen_at_least: "return #... >= N"
    assert.equal(item[1], 'coal');
    const [, min, count] = [...lua.matchAll(/>= (\d+)/g)].map((m) => m[1]).slice(-2).reduce<string[]>((a, v) => [...a, v], ['']);
    return mine.filter((e) => e.coal >= Number(min)).length >= Number(count);
  };
  for (const c of fx.cases) {
    assert.equal(twin(fx.holds, c.entities), c.holds, 'holds: ' + c.name);
    assert.equal(twin(fx.seen, c.entities), c.seen, 'seen: ' + c.name);
  }
});

test('every check kind of burner-city-2 has a twin that names its own thresholds', () => {
  const nodes = nodesOf(loadCharter('burner-city-2'));
  assert.deepEqual(nodes.filter((n) => n.leaf && !n.lua).map((n) => n.id), []);
  const lua = (id: string) => nodes.find((n) => n.id === id)!.lua!;
  assert.match(lua('drills-feed-furnaces'), /mining_target.name == "iron-ore"/);
  assert.match(lua('coal-drill-feeds-chest'), /"wooden-chest", "iron-chest"/);
  assert.match(lua('coal-chest-placed'), /find_entities_filtered\{name = \{"wooden-chest", "iron-chest"\}, force = P.force\} >= 1/);
  assert.match(lua('chest-reserve'), /name = \{"wooden-chest", "iron-chest"\}/);
  assert.match(luaFor({ kind: 'state', is: 'seen_at_least', entity: 'wooden-chest', count: 1 })!, /name = "wooden-chest"/);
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
  const [f] = evalRows(JSON.stringify({ kind: 'episode', id: 'x', suite: 's', level: 'milestone', case: 'c', version: 1, verdict: 'pass', pass: true, startedAt: '2026-12-19T00:00:00Z', finalAgreement: 0.96, falseDone: 0, earlyDone: 2, earlyDoneLeadS: 12.5, timeToKnowTicks: 300, variant: 'on', playbooks: ['a', 'b'] }));
  assert.equal(f.final_agreement, 0.96); assert.equal(f.false_done, 0); assert.equal(f.early_done, 2); assert.equal(f.early_done_lead_s, 12.5); assert.equal(f.time_to_know_ticks, 300); assert.equal(f.variant, 'on'); assert.equal(f.playbooks, 'a,b');
  assert.deepEqual(evalGoalRows(line), [{ episode_id: 's:c:1', goal: 'g', leaf: true, truth_first_tick: 600, agent_first_done_tick: null, agent_final: 'unknown', truth_final: true }]);
});

test('the agent environment never carries RCON settings or the test-only roots; the CLI warns when a root is set', () => {
  for (const k of ['FSWARM_RCON', 'FSWARM_RCON_PASS', 'FSWARM_SERVERS_ROOT', 'FSWARM_LOCKS_ROOT']) assert.ok(AGENT_ENV_BLOCKED.test(k), k);
  for (const k of ['FSWARM_SOCK', 'FSWARM_EVAL_RESULTS', 'FSWARM_SERVERS_ROOT_X', 'PATH']) assert.ok(!AGENT_ENV_BLOCKED.test(k), k);
  assert.equal(testRootWarning({}), null);
  assert.match(testRootWarning({ FSWARM_SERVERS_ROOT: '/t' })!, /^swarm: warning: FSWARM_SERVERS_ROOT set: test-only/);
  assert.match(testRootWarning({ FSWARM_SERVERS_ROOT: '/t', FSWARM_LOCKS_ROOT: '/l' })!, /FSWARM_SERVERS_ROOT and FSWARM_LOCKS_ROOT/);
});

test('the budget guard holds with 8 workers asking at once: reservations count before any episode has finished', async () => {
  const g = new BudgetGuard(0.35, () => 0, () => {}, 30);
  let started = 0, skipped = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    const r = g.reserve(0.1); // the runner does this synchronously before starting the episode
    if (!r.ok) { skipped++; return; }
    started++;
    await new Promise((res) => setTimeout(res, 5)); // the episode runs; none has finished when the others ask
    g.settle(0.1, 0.09);
  }));
  assert.equal(started, 3); assert.equal(skipped, 5);
  assert.ok(g.spent <= 0.35 && Math.abs(g.reserved) < 1e-9);
});

test('the budget guard: boundary is allowed, an unrun episode gives its reservation back, the month cap is rechecked with reservations', () => {
  const g = new BudgetGuard(0.2, () => 0, () => {}, 30);
  assert.equal(g.reserve(0.1).ok, true); assert.equal(g.reserve(0.1).ok, true); // exactly the budget
  assert.equal(g.reserve(0.01).ok, false);
  g.settle(0.1, 0); // that one never ran
  assert.equal(g.reserve(0.1).ok, true);
  const added: number[] = [];
  const m = new BudgetGuard(5, () => 29.85, (u) => added.push(u), 30);
  assert.equal(m.reserve(0.1).ok, true);
  const no = m.reserve(0.1);
  assert.equal(no.ok, false); assert.match((no as { why: string }).why, /ledger/);
  m.settle(0.1, 0.07);
  assert.deepEqual(added, [0.07]);
});

test('the trace reader scores the fresh final verdict, not the latch: a final evaluate span and the charter span end win', () => {
  const span = (name: string, attributes: object) => JSON.stringify({ traceId: 'b'.repeat(32), name, attributes });
  const final = readTrace([
    span('evaluate', { 'swarm.tick': 100, 'swarm.final': false, 'swarm.goal.fuel': 'done: fuelled', 'swarm.verdict.fuel': 'not_done' }),
    span('evaluate', { 'swarm.tick': 200, 'swarm.final': true, 'swarm.goal.fuel': 'done: latched', 'swarm.verdict.fuel': 'not_done' }),
  ].join('\n'));
  assert.equal(final.evals[0].verdicts.fuel, 'done'); // progress evaluations keep the latch: that is what the agent believed
  assert.equal(final.evals[1].verdicts.fuel, 'not_done');
  const killedBeforeFinal = readTrace([
    span('evaluate', { 'swarm.tick': 100, 'swarm.final': false, 'swarm.goal.fuel': 'done: fuelled' }),
    span('charter', { 'swarm.verdict.fuel': 'not_done', 'swarm.verdict.wood': 'done' }),
  ].join('\n'));
  assert.deepEqual(killedBeforeFinal.evals.at(-1), { tick: 100, verdicts: { fuel: 'not_done', wood: 'done' } });
});

test('overloaded episodes (highest load above the cores) stay out of the pass count and the medians and are shown apart', () => {
  const base = { cores: 18, loadStart: 3, freeGbStart: 20, loadMax: 8, overloaded: false };
  const ep = (o: object) => ({ kind: 'episode', verdict: 'pass', pass: true, ...base, ...o }) as unknown as Episode;
  const eps = [ep({ calls: 1, modelCalls: 100 }), ep({ modelCalls: 200 }), ep({ modelCalls: 900, verdict: 'fail', pass: false, loadMax: 57, overloaded: true })];
  assert.match(summary(eps), /^2 cases: 2 pass, 0 fail, 0 flaky, 0 infra\noverloaded \(highest load above 18 cores\), not counted above: 1 cases: 0 pass, 1 fail/);
  assert.equal(cleanMedian(eps, (e) => e.modelCalls), 150);
  assert.equal(cleanMedian([eps[2]], (e) => e.modelCalls), null);
  assert.deepEqual(loadFacts({ availableGb: 12.345, load: 3.456, cores: 18 }, 18), { loadStart: 3.46, freeGbStart: 12.35, loadMax: 18, cores: 18, overloaded: false }); // the boundary: equal to the cores is not over
  assert.equal(loadFacts({ availableGb: 12, load: 3, cores: 18 }, 18.01).overloaded, true);
  assert.equal(loadFacts({ availableGb: 12, load: 20, cores: 18 }, 5).loadMax, 20); // the start reading counts
});

test('final unknown counts goals the last evaluation left unknown or did not mention, all of them without an evaluation', () => {
  const nodes = [0, 1, 2, 3].map((i) => ({ id: 'g' + i, leaf: true, lua: 'x', later: false })) as unknown as Node[];
  assert.deepEqual(finalUnknown(nodes, { tick: 1, verdicts: { g0: 'done', g1: 'unknown', g2: 'not_done' } }), { unknown: 2, total: 4 });
  assert.deepEqual(finalUnknown(nodes, undefined), { unknown: 4, total: 4 });
});

test('truth score: a sustained or window goal that held mid-run counts at the end (held once); the end-state reading stays available', () => {
  const win: Node = { id: 'w', leaf: true, lua: 'x', later: false, window: { entity: 'stone-furnace', count: 1, ticks: 1200 } };
  const sus: Node = { id: 's', leaf: true, lua: 'x', later: false, sustainTicks: 1200 };
  const plain: Node = { id: 'p', leaf: true, lua: 'x', later: false };
  const nodes = [win, sus, plain];
  const samples: Sample[] = [0, 600, 1200, 1800, 2400].map((tick) => ({ tick, truth: { w: tick >= 1200 && tick < 2400, s: tick < 2400, p: true } }));
  const end = samples[samples.length - 1]; // at the end both sustained twins are false
  const last = { tick: 2500, verdicts: { w: 'done', s: 'done', p: 'done' } };
  const firsts = firstTrue(nodes, samples);
  assert.equal(firsts.w, 1200); assert.equal(firsts.s, 1200);
  assert.deepEqual(finalAgreement(nodes, end, last, firsts), { agree: 3, total: 3 });
  assert.equal(falseDoneAtEnd(nodes, samples, last, firsts), 0);
  // the end-state reading (no firsts) is unchanged
  assert.deepEqual(finalAgreement(nodes, end, last), { agree: 1, total: 3 });
  assert.equal(falseDoneAtEnd(nodes, samples, last), 2);
  // a sustained goal that never held is still false done
  const never = firstTrue(nodes, samples.map((s) => ({ ...s, truth: { ...s.truth, s: false, w: false } })));
  assert.equal(falseDoneAtEnd(nodes, samples.map((s) => ({ ...s, truth: { ...s.truth, s: false, w: false } })), last, never), 2);
  // a plain goal that is false at the end is still false done
  assert.equal(falseDoneAtEnd([plain], [{ tick: 0, truth: { p: false } }], { tick: 1, verdicts: { p: 'done' } }, { p: null }), 1);
});

test('readTrace lists the goals the last evaluation read by a teammate\'s word, and changes no other field', () => {
  const span = (name: string, attributes: object) => JSON.stringify({ traceId: 't', spanId: 's', name, attributes });
  const base = { 'swarm.tick': 100, 'swarm.goal.boiler': 'done: told by pax 4 min ago', 'swarm.goal.wood': 'done: x', 'swarm.verdict.boiler': 'done', 'swarm.verdict.wood': 'done' };
  const withTold = [span('evaluate', { ...base, 'swarm.verdict_source.boiler': 'told', 'swarm.told_by.boiler': 'pax' })].join('\n');
  const without = [span('evaluate', base)].join('\n');
  const a = readTrace(withTold), b = readTrace(without);
  assert.deepEqual(a.told, ['boiler']);
  assert.deepEqual(b.told, []);
  assert.deepEqual({ ...a, told: [] }, b); // verdicts, evals, counts are the same: a told done is a done
  assert.equal(a.evals[0]!.verdicts.boiler, 'done');
  // a later evaluation without the source replaces the earlier list: it is the last evaluation that counts
  assert.deepEqual(readTrace(withTold + '\n' + span('evaluate', { ...base, 'swarm.tick': 200 })).told, []);
});
