// Planner tests without network: validation, triggers, the cap, replans, with scripted model answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { Budget } from '../../src/budget.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import type { Goal, Results, Charter } from '../../src/goals.ts';
import { defaultTools } from '../../src/tools.ts';
import { parseRunArgs } from '../../src/args.ts';
import { Planner, planDue, validatePlan, worldSummary, loadIntent, buildPrompt, calcSummary, PLANNER_SYSTEM, PLAN_SCHEMA, plannerSystem, handsSection, planGoals, NOT_POSSIBLE, type PlanModel, type PlanReply, type RawPlan } from '../../src/planner.ts';

const charter: Charter = { name: 'c', version: 1, text: 'reach red science', profile: { targets: { 'automation-science-pack': 30 } }, goals: [] };
const usage = { input: 3000, output: 2000, cacheRead: 0, cacheWrite: 0 };

const goal = (id: string, o: Partial<Goal> = {}): Goal => ({ id, title: id, kind: 'task', check: { kind: 'state', is: 'seen_at_least', entity: 'stone-furnace', count: 2 }, ...o });
const raw = (goals: RawPlan['goals'], o: Partial<RawPlan> = {}): RawPlan => ({ goals, drops: [], tasks: [], looks: [], note: 'n', ...o });
const rg = (id: string, parent: string | null = null, o: Record<string, unknown> = {}): RawPlan['goals'][number] =>
  ({ id, title: id, kind: 'task', parent, check: { kind: 'state', is: 'seen_at_least', entity: 'stone-furnace', count: 2 }, ...o });
const done = (...ids: string[]): Results => new Map(ids.map((i) => [i, { status: 'done' as const, reason: 'ok' }]));
const ctx = (old: Goal[], results: Results = new Map()) => ({ old, results, playbooks: new Set(['burner-city']) });
const errs = (v: ReturnType<typeof validatePlan>) => (v.ok ? [] : v.errors).join(' | ');

test('validation: a good plan becomes a tree, in order, with parents', () => {
  const v = validatePlan(raw([{ id: 'm', title: 'm', kind: 'milestone', parent: null }, rg('a', 'm'), rg('b', 'm')], { tasks: [{ goal: 'a', reason: 'first', playbooks: ['burner-city'] }] }), ctx([]));
  assert.ok(v.ok);
  if (v.ok) { assert.deepEqual(v.goals[0].children?.map((g) => g.id), ['a', 'b']); assert.equal(v.changed, true); assert.equal(v.tasks[0].goal, 'a'); }
});

test('duty passes through the planner: the schema offers it, a revised tree keeps it, dropping it is a change, a bad duty is refused', () => {
  const duty = { sustainMinutes: 0.5, duty: true, check: { kind: 'state', is: 'working_count', entity: 'inserter', count: 1 } };
  assert.ok((PLAN_SCHEMA as any).properties.goals.items.properties.duty);
  const old = [goal('m', { kind: 'milestone', check: undefined, children: [goal('ins', { ...duty, check: duty.check as Goal['check'] } as Partial<Goal>)] })];
  const same = validatePlan(raw([{ id: 'm', title: 'm', kind: 'milestone', parent: null }, rg('ins', 'm', duty)]), ctx(old));
  assert.ok(same.ok);
  if (same.ok) { assert.equal(same.goals[0].children![0].duty, true); assert.equal(same.changed, false); }
  const dropped = validatePlan(raw([{ id: 'm', title: 'm', kind: 'milestone', parent: null }, rg('ins', 'm', { ...duty, duty: undefined })]), ctx(old));
  assert.ok(dropped.ok);
  if (dropped.ok) { assert.equal(dropped.goals[0].children![0].duty, undefined); assert.equal(dropped.changed, true); }
  const kept = validatePlan(raw([{ id: 'm', title: 'm', kind: 'milestone', parent: null }]), ctx(old, done('ins'))); // a done goal comes from the old tree
  assert.ok(kept.ok);
  if (kept.ok) assert.equal(kept.goals[0].children![0].duty, true);
  assert.match(errs(validatePlan(raw([rg('a', null, { duty: true })]), ctx([]))), /duty is true only with sustainMinutes on a working_count/);
  const plain = validatePlan(raw([rg('a')]), ctx([]));
  assert.ok(plain.ok);
  if (plain.ok) assert.equal('duty' in plain.goals[0], false);
});

test('validation rejects an uncheckable goal: unknown state word, leaf without check, event kind, bad numbers', () => {
  assert.match(errs(validatePlan(raw([rg('a', null, { check: { kind: 'state', is: 'feels_good', entity: 'x', count: 1 } })]), ctx([]))), /unknown state word/);
  assert.match(errs(validatePlan(raw([rg('a', null, { check: undefined })]), ctx([]))), /neither a check nor children/);
  assert.match(errs(validatePlan(raw([rg('a', null, { check: { kind: 'event', name: 'x' } })]), ctx([]))), /event checks/);
  assert.match(errs(validatePlan(raw([rg('a', null, { check: { kind: 'state', is: 'seen_at_least', entity: 'x', count: -1 } })]), ctx([]))), /above 0/);
});

test('validation cuts fields a check does not read (the model fills unused numbers with zeros) but reads a zero count as one', () => {
  const noisy = { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 3, min: 0, perMinute: 0, windowMinutes: 0, item: '', on: '' };
  const v = validatePlan(raw([rg('a', null, { check: noisy })]), ctx([]));
  assert.ok(v.ok);
  if (v.ok) assert.deepEqual(v.goals[0].check, { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 3 });
  const z = validatePlan(raw([rg('a', null, { check: { ...noisy, count: 0 } })]), ctx([]));
  assert.ok(z.ok);
  if (z.ok) assert.equal((z.goals[0].check as { count: number }).count, 1);
  assert.match(errs(validatePlan(raw([rg('a', null, { check: { ...noisy, count: -2 } })]), ctx([]))), /above 0/);
});

test('validation rejects a cycle and a missing parent', () => {
  const m = (id: string, parent: string): RawPlan['goals'][number] => ({ id, title: id, kind: 'milestone', parent });
  assert.match(errs(validatePlan(raw([m('a', 'b'), m('b', 'a')]), ctx([]))), /cycle/);
  assert.match(errs(validatePlan(raw([rg('a', 'ghost')]), ctx([]))), /not in the tree/);
  assert.match(errs(validatePlan(raw([rg('a', 'a')]), ctx([]))), /cycle/);
});

test('validation: a rate check needs later; with later it is accepted but never handed out', () => {
  const rate = { kind: 'rate', item: 'automation-science-pack', perMinute: 30, windowMinutes: 10 };
  assert.match(errs(validatePlan(raw([rg('r', null, { check: rate })]), ctx([]))), /needs?|give it later/);
  const v = validatePlan(raw([rg('r', null, { check: rate, later: 'no statistics look' }), rg('a')], { tasks: [{ goal: 'r', reason: 'x', playbooks: [] }] }), ctx([]));
  assert.match(errs(v), /marked later/);
});

test('validation: size and depth limits', () => {
  const many = Array.from({ length: 61 }, (_, i) => rg('g' + i));
  assert.match(errs(validatePlan(raw(many), ctx([]))), /61 goals/);
  const deep: RawPlan['goals'] = [1, 2, 3, 4, 5].map((n) => ({ id: 'd' + n, title: 'd', kind: 'milestone', parent: n === 1 ? null : 'd' + (n - 1) }));
  deep.push(rg('leaf', 'd5'));
  assert.match(errs(validatePlan(raw(deep), ctx([]))), /levels deep/);
});

test('validation: finished goals stay, with their check; a dropped goal needs a reason', () => {
  const old = [goal('a'), goal('b'), goal('c')];
  const res = done('a');
  const kept = validatePlan(raw([rg('b'), rg('c')]), ctx(old, res)); // a finished goal left out of the answer is kept
  assert.ok(kept.ok);
  if (kept.ok) assert.deepEqual(kept.goals.map((g) => g.id), ['a', 'b', 'c']);
  const loosened = validatePlan(raw([rg('a', null, { check: { kind: 'state', is: 'seen_at_least', entity: 'stone-furnace', count: 9 } }), rg('b'), rg('c')]), ctx(old, res));
  assert.ok(loosened.ok); // a finished goal gets its own check back
  if (loosened.ok) assert.deepEqual(loosened.goals[0].check, old[0].check);
  assert.match(errs(validatePlan(raw([rg('a'), rg('b')]), ctx(old, res))), /"c" is gone from the tree without a reason/);
  const ok = validatePlan(raw([rg('a'), rg('b')], { drops: [{ id: 'c', reason: 'not needed' }] }), ctx(old, res));
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.drops, [{ id: 'c', reason: 'not needed' }]);
  assert.match(errs(validatePlan(raw([rg('a'), rg('b'), rg('c')], { drops: [{ id: 'c', reason: 'x' }] }), ctx(old, res))), /both kept and dropped/);
  assert.match(errs(validatePlan(raw([rg('a'), rg('b'), rg('c')], { drops: [{ id: 'zz', reason: 'x' }] }), ctx(old, res))), /not a goal of the old tree/);
});

test('validation: tasks name open leaves, known playbooks, at most three; unknown looks are rejected', () => {
  const old = [goal('a'), goal('b')];
  const base = [rg('a'), rg('b')];
  assert.match(errs(validatePlan(raw(base, { tasks: [{ goal: 'a', reason: 'x', playbooks: ['nope'] }] }), ctx(old))), /playbook "nope"/);
  assert.match(errs(validatePlan(raw(base, { tasks: [{ goal: 'a', reason: 'x', playbooks: [] }] }), ctx(old, done('a')))), /already done/);
  assert.match(errs(validatePlan(raw(base, { tasks: [{ goal: 'zz', reason: 'x', playbooks: [] }] }), ctx(old))), /not in the tree/);
  assert.match(errs(validatePlan(raw(base, { tasks: [{ goal: 'a', reason: '', playbooks: [] }] }), ctx(old))), /no reason/);
  const four = ['a', 'b', 'a', 'b'].map((g) => ({ goal: g, reason: 'x', playbooks: [] }));
  assert.match(errs(validatePlan(raw(base, { tasks: four }), ctx(old))), /most allowed is 3/);
  assert.match(errs(validatePlan(raw(base, { looks: [{ look: 'look_everything', why: 'x' }] }), ctx(old))), /not a look/);
});

test('validation: a plan that changes nothing says so', () => {
  const old = [goal('a'), goal('b')];
  const v = validatePlan(raw([rg('a', null, { title: 'a' }), rg('b')], { tasks: [{ goal: 'a', reason: 'x', playbooks: [] }] }), ctx(old));
  assert.ok(v.ok);
  if (v.ok) assert.equal(v.changed, false);
});

test('triggers: start once; events always; tick only after the interval, boundary included', () => {
  assert.equal(planDue('start', undefined, 0), true);
  assert.equal(planDue('start', 0, 100), false);
  for (const e of ['milestone_done', 'task_blocked', 'attempts_exhausted', 'owner_instruction'] as const) {
    assert.equal(planDue(e, 1000, 1001), true, e);
    assert.equal(planDue(e, undefined, 0), true, e);
  }
  assert.equal(planDue('tick', undefined, 0), true);
  assert.equal(planDue('tick', 0, 10 * 3600 - 1), false);
  assert.equal(planDue('tick', 0, 10 * 3600), true);
  assert.equal(planDue('tick', 600, 600 + 5 * 3600, 5), true);
});

// ---------- the planner with a scripted model ----------

const reply = (plan: unknown, o: Partial<PlanReply> = {}): PlanReply => ({ text: typeof plan === 'string' ? plan : JSON.stringify(plan), stopReason: 'end_turn', usage, model: 'claude-opus-5-5', ...o });
class Script implements PlanModel {
  readonly id = 'claude-opus-5-5';
  calls: { system: string; user: string }[] = [];
  private steps: (PlanReply | Error)[];
  constructor(steps: (PlanReply | Error)[]) { this.steps = steps; }
  async call(system: string, user: string): Promise<PlanReply> {
    this.calls.push({ system, user });
    const s = this.steps.shift();
    if (!s) throw new Error('script out of answers');
    if (s instanceof Error) throw s;
    return s;
  }
}
function setup(steps: (PlanReply | Error)[], o: { cap?: number; spent?: number } = {}) {
  let t = 1_000_000;
  const budget = new Budget({ capUsdPerHour: o.cap ?? 0.5, now: () => t });
  if (o.spent) budget.spend(o.spent);
  const spans: SpanRecord[] = [];
  const model = new Script(steps);
  const planner = new Planner({ model, budget, memory: new Memory(), charter, tracer: createTracer({ sink: (r) => spans.push(r) }), playbooks: [{ name: 'burner-city', description: 'd' }], calc: () => 'calc line', planFn: () => { throw new Error('no plan'); } });
  return { planner, model, budget, spans, advance: (ms: number) => { t += ms; } };
}
const first = raw([{ id: 'm', title: 'm', kind: 'milestone', parent: null }, rg('a', 'm'), rg('b', 'm')], { tasks: [{ goal: 'a', reason: 'start here', playbooks: ['burner-city'] }], looks: [{ look: 'look_around', why: 'see' }], note: 'built' });

test('a plan is a span at rung planner with cost, spent through the budget', async () => {
  const s = setup([reply(first)]);
  const r = await s.planner.plan('start', { goals: [], results: new Map(), outcomes: [], tick: 0 });
  assert.equal(r.kind, 'plan');
  if (r.kind !== 'plan') return;
  assert.equal(r.goals.length, 1);
  assert.equal(r.tasks[0].goal, 'a');
  const cost = (3000 * 4 + 2000 * 20) / 1e6;
  assert.ok(Math.abs(r.costUsd - cost) < 1e-9);
  assert.ok(Math.abs(s.budget.spent() - cost) < 1e-9);
  const span = s.spans.find((x) => x.name.startsWith('chat ') && x.attributes['swarm.rung'] === 'planner')!;
  assert.equal(span.attributes['swarm.rung'], 'planner');
  assert.equal(span.attributes['swarm.cost_usd'], cost);
  assert.equal(span.attributes['swarm.trigger'], 'start');
  assert.equal(s.planner.hint('a')?.reason, 'start here');
  assert.equal(s.planner.wantedLooks[0].look, 'look_around');
});

test('the cap holds: no call when the cap is spent, nor when one plan could end above it', async () => {
  const over = setup([reply(first)], { spent: 0.5 });
  const r1 = await over.planner.plan('tick', { goals: [], results: new Map(), outcomes: [], tick: 0 });
  assert.equal(r1.kind, 'skipped');
  assert.equal(over.model.calls.length, 0);
  const near = setup([reply(first)], { spent: 0.4 }); // under the cap, but a worst-case plan costs about $0.25
  const r2 = await near.planner.plan('tick', { goals: [], results: new Map(), outcomes: [], tick: 0 });
  assert.equal(r2.kind, 'skipped');
  assert.match((r2 as { reason: string }).reason, /planner cap/);
  assert.equal(near.model.calls.length, 0);
  const span = near.spans.find((x) => x.name.startsWith('chat ') && x.attributes['swarm.rung'] === 'planner')!;
  assert.equal(span.attributes['swarm.outcome'], 'skipped');
});

test('the cap frees up as spend leaves the one hour window', async () => {
  const s = setup([reply(first)], { spent: 0.45 });
  assert.equal((await s.planner.plan('tick', { goals: [], results: new Map(), outcomes: [], tick: 0 })).kind, 'skipped');
  s.advance(3_600_001);
  assert.equal((await s.planner.plan('tick', { goals: [], results: new Map(), outcomes: [], tick: 0 })).kind, 'plan');
});

test('a replan after a blocked task keeps finished goals (read-only); a plan that loses an open goal is sent back once', async () => {
  const old = [{ id: 'm', title: 'm', kind: 'milestone' as const, children: [goal('a'), goal('b'), goal('c')] }];
  const results = done('a');
  const bad = raw([{ id: 'm', title: 'm', kind: 'milestone', parent: null }, rg('c', 'm')], { drops: [] }); // b is gone without a reason
  const good = raw([{ id: 'm', title: 'm', kind: 'milestone', parent: null }, rg('a', 'm'), rg('b1', 'm'), rg('b2', 'm'), rg('c', 'm')], { drops: [{ id: 'b', reason: 'blocked: split in two' }], tasks: [{ goal: 'b1', reason: 'smaller', playbooks: [] }] });
  const s = setup([reply(bad), reply(good)]);
  const r = await s.planner.plan('task_blocked', { goals: old, results, outcomes: [{ goal: 'b', status: 'blocked', reason: 'no coal near' }], tick: 7200 });
  assert.equal(r.kind, 'plan');
  assert.equal(s.model.calls.length, 2);
  assert.match(s.model.calls[1].user, /REJECTED/);
  assert.match(s.model.calls[1].user, /"b" is gone from the tree without a reason/);
  assert.match(s.model.calls[0].user, /FINISHED GOALS[^\n]*\n- a \(in m\)/); // done goals are context only
  assert.ok(!/"id":"a"/.test(s.model.calls[0].user));
  assert.match(s.model.calls[0].user, /b: blocked: no coal near/);
  if (r.kind === 'plan') {
    const ids = r.goals[0].children!.map((g) => g.id);
    assert.deepEqual(ids, ['a', 'b1', 'b2', 'c']);
    assert.equal(r.changed, true);
  }
  assert.equal(s.model.calls[0].system, s.model.calls[1].system); // byte-stable
});

test('rejected twice: the old tree stays and the plan says why; both calls are paid', async () => {
  const bad = raw([rg('x', null, { check: { kind: 'state', is: 'nonsense', entity: 'x', count: 1 } })]);
  const s = setup([reply(bad), reply('not json')]);
  const r = await s.planner.plan('tick', { goals: [], results: new Map(), outcomes: [], tick: 0 });
  assert.equal(r.kind, 'rejected');
  assert.ok(r.costUsd > 0);
  assert.equal(s.spans.find((x) => x.name.startsWith('chat ') && x.attributes['swarm.rung'] === 'planner')!.status.code, 'ERROR');
});

test('an unchanged plan is reported as unchanged and returns the old tree', async () => {
  const old = [goal('a'), goal('b')];
  const s = setup([reply(raw([rg('a'), rg('b')], { tasks: [{ goal: 'a', reason: 'go', playbooks: [] }], note: '' }))]);
  const r = await s.planner.plan('tick', { goals: old, results: new Map(), outcomes: [], tick: 0 });
  assert.equal(r.kind, 'plan');
  if (r.kind === 'plan') { assert.equal(r.changed, false); assert.equal(r.goals, old); }
});

test('refusal, max_tokens and a model error leave the tree alone and are named', async () => {
  const s = setup([reply('', { stopReason: 'refusal', stopDetails: { category: 'cyber' } }), reply('{"goals":', { stopReason: 'max_tokens' }), new Error('boom')]);
  const c = { goals: [], results: new Map(), outcomes: [], tick: 0 };
  const a = await s.planner.plan('tick', c), b = await s.planner.plan('tick', c), d = await s.planner.plan('tick', c);
  assert.equal(a.kind, 'refused'); assert.match((a as { reason: string }).reason, /cyber/);
  assert.equal(b.kind, 'truncated');
  assert.equal(d.kind, 'error');
  assert.ok(a.costUsd > 0 && b.costUsd > 0);
});

test('owner rules reach the prompt; a change in them is noticed once', async () => {
  let rules = ['always keep 10 coal in the bag'];
  const spans: SpanRecord[] = [];
  const model = new Script([reply(first)]);
  const p = new Planner({ model, budget: new Budget({ capUsdPerHour: 5 }), memory: new Memory(), charter, tracer: createTracer({ sink: (r) => spans.push(r) }), rules: () => rules, calc: () => 'c', planFn: () => { throw new Error('no plan'); } });
  assert.equal(p.ownerChanged(), false);
  rules = [...rules, 'no steam yet'];
  assert.equal(p.ownerChanged(), true);
  await p.plan('owner_instruction', { goals: [], results: new Map(), outcomes: [], tick: 0 });
  assert.equal(p.ownerChanged(), false);
  assert.match(model.calls[0].user, /always keep 10 coal in the bag/);
  assert.match(model.calls[0].user, /no steam yet/);
});

test('the world summary comes from Memory only: ages, stale, never looked', () => {
  const m = new Memory();
  assert.match(worldSummary(m, 0), /inventory: never looked at/);
  assert.match(worldSummary(m, 0), /research screen: never looked at/);
  m.remember('inventory', 'me', [{ name: 'coal', count: 5 }], { tick: 0, wall: 0 });
  m.remember('at', '1', { name: 'burner-mining-drill', status: 'working' }, { tick: 3000, wall: 0 });
  const w = worldSummary(m, 4000);
  assert.match(w, /5 coal/);
  assert.match(w, /stale/); // inventory 4000 ticks old, window 1800
  assert.match(w, /1 burner-mining-drill \(1 fresh; working/);
});

test('calculator figures reach the prompt from targets and rate goals; a refusal is passed on as text', () => {
  const rate = goal('r', { check: { kind: 'rate', item: 'x', perMinute: 5, windowMinutes: 10 }, later: 'l' });
  assert.match(calcSummary([rate], { y: 2 }, { calc: (i, n) => `${i} at ${n}` }), /y at 2[\s\S]*x at 5/);
  assert.match(calcSummary([], { y: 2 }, { calc: () => { throw new Error('several recipes'); } }), /calculator refused: several recipes/);
  assert.match(calcSummary([], {}), /no rate goals/);
  assert.match(calcSummary([], { 'automation-science-pack': 30 }), /assembling-machine-1/); // the real calculator
});

test('the system prompt has no varying parts and the schema forbids extra fields', () => {
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(PLANNER_SYSTEM));
  assert.equal((PLAN_SCHEMA as any).additionalProperties, false);
  const p = buildPrompt({ charter, goals: [], results: new Map(), tick: 0, event: 'start', world: 'w', calc: 'c', outcomes: [], rules: [], playbooks: [], budget: { spent: 0, cap: 0.5 } });
  assert.match(p, /TRIGGER: start/);
});

test('charters/starter-intent.json loads as intent only', () => {
  const c = loadIntent('starter-intent');
  assert.equal(c.goals.length, 0);
  assert.match(c.text, /red science at 30 per minute/);
  assert.equal((c.profile.targets as Record<string, number>)['automation-science-pack'], 30);
  assert.throws(() => loadIntent('no-such-charter'), /cannot read/);
});

// ---------- the driver with a planner ----------

import { runCharter, MAX_REPLANS } from '../../src/driver.ts';
import type { Outcome } from '../../src/loop.ts';

const okOut = (o: Partial<Extract<Outcome, { kind: 'done' }>> = {}): Outcome => ({ kind: 'done', text: 'ok', problem: false, steps: 1, costUsd: 0.01, messages: [], ...o });
const evGoal = (id: string): Goal => ({ id, title: id, kind: 'task', check: { kind: 'event', name: 'ev-' + id } });
type Fake = { calls: string[]; due: (ev: string) => boolean; plan: (ev: string) => any };
function fakePlanner(f: Partial<Fake> & { plan: Fake['plan'] }) {
  const calls: string[] = [];
  return { calls, due: (ev: string) => (f.due ? f.due(ev) : ev !== 'tick'), ownerChanged: () => false, hint: () => undefined,
    plan: async (ev: string) => { calls.push(ev); return f.plan(ev); } };
}
const base = (goals: Goal[]) => ({ agent: 'a1', charter: { ...charter, goals }, memory: new Memory(), events: [] as { tick: number; name: string }[], clock: { tick: async () => 100 }, tracer: createTracer({ sink: () => {} }) });

test('driver with --planner: the planner builds the tree at the start and the run works it', async () => {
  const p = fakePlanner({ plan: () => ({ kind: 'plan', goals: [evGoal('a')], changed: true, tasks: [], looks: [], drops: [], note: '', costUsd: 0.05 }) });
  const o = base([]);
  const r = await runCharter({ ...o, planner: p as never, runOne: async () => { o.events.push({ tick: 100, name: 'ev-a' }); return okOut(); } });
  assert.equal(r.outcome, 'complete');
  assert.deepEqual(p.calls, ['start']);
  assert.ok(Math.abs(r.costUsd - 0.06) < 1e-9); // the plan and one task
  assert.deepEqual(r.goals.map((g) => g.id), ['a']);
});

test('driver with --planner: a blocked task asks for a replan and the new tree goes on; finished goals stay', async () => {
  const p = fakePlanner({ plan: (ev) => ev === 'task_blocked'
    ? { kind: 'plan', goals: [evGoal('a'), evGoal('b2')], changed: true, tasks: [], looks: [], drops: [{ id: 'b', reason: 'split' }], note: '', costUsd: 0.04 }
    : { kind: 'plan', goals: [evGoal('a'), evGoal('b')], changed: true, tasks: [], looks: [], drops: [], note: '', costUsd: 0.05 } });
  const o = base([]);
  let n = 0;
  const r = await runCharter({ ...o, planner: p as never, runOne: async (text) => {
    n++;
    if (/Your goal now: a\b/.test(text)) { o.events.push({ tick: 100, name: 'ev-a' }); return okOut(); }
    if (/Your goal now: b\b/.test(text)) return okOut({ claim: { status: 'blocked', reason: 'no coal' } as never, problem: true });
    o.events.push({ tick: 100, name: 'ev-b2' }); return okOut();
  } });
  assert.equal(r.outcome, 'complete');
  assert.deepEqual(p.calls, ['start', 'task_blocked']);
  assert.deepEqual(r.goals.map((g) => g.id), ['a', 'b2']);
  assert.equal(n, 3);
});

test('driver without a planner: nothing changes, a blocked goal ends the run as before', async () => {
  const o = base([evGoal('b')]);
  const r = await runCharter({ ...o, runOne: async () => okOut({ claim: { status: 'blocked', reason: 'no coal' } as never, problem: true }) });
  assert.equal(r.outcome, 'blocked');
});

test('driver: a planner that keeps changing the tree is stopped after MAX_REPLANS plans', async () => {
  let k = 0;
  const p = fakePlanner({ due: () => true, plan: () => ({ kind: 'plan', goals: [evGoal('g' + k++)], changed: true, tasks: [], looks: [], drops: [], note: '', costUsd: 0 }) });
  const o = base([]);
  const r = await runCharter({ ...o, planner: p as never, runOne: async () => okOut() });
  assert.ok(p.calls.length <= MAX_REPLANS);
  assert.notEqual(r.outcome, 'complete');
});

test('args: --planner is a flag that needs --charter; absent means off', () => {
  assert.equal(parseRunArgs(['a1', '--charter', 'starter-intent', '--planner']).planner, true);
  assert.equal(parseRunArgs(['a1', '--charter', 'starter-intent']).planner, undefined);
  assert.throws(() => parseRunArgs(['a1', '--goal', 'x', '--planner']), /--planner needs --charter/);
});

import { calcRequirements, requiredFor } from '../../src/planner.ts';
import { plan as calcPlan } from '../../../rig/src/calc.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';

test('calculator counts: from the real plan for red science; goals that count machines must match or say why', () => {
  const req = calcRequirements([], { 'automation-science-pack': 30 });
  assert.equal(req.get('burner-mining-drill@iron-ore'), 4);
  assert.equal(req.get('assembling-machine-1'), 6);
  assert.equal(req.get('stone-furnace'), 6);
  const ctx2 = { ...ctx([]), required: req };
  const iron = (count: number, extra: Record<string, unknown> = {}) => rg('i', null, { check: { kind: 'state', is: 'on_resource', entity: 'burner-mining-drill', resource: 'iron-ore', count }, ...extra });
  assert.ok(validatePlan(raw([iron(4)]), ctx2).ok);
  assert.ok(validatePlan(raw([iron(5)]), ctx2).ok); // within 20 percent, at least 1
  assert.match(errs(validatePlan(raw([iron(2)]), ctx2)), /asks for 2 but the calculator needs 4/);
  const staged = validatePlan(raw([iron(2, { countNote: 'first two now, the rest after power' })]), ctx2);
  assert.ok(staged.ok);
  if (staged.ok) assert.equal(staged.flags[0].goal, 'i');
  assert.equal(requiredFor({ kind: 'state', is: 'inventory_at_least', item: 'x', count: 3 }, req), undefined);
  const finishedOld = [goal('i', { check: { kind: 'state', is: 'on_resource', entity: 'burner-mining-drill', resource: 'iron-ore', count: 2 } })];
  assert.ok(validatePlan(raw([]), { ...ctx(finishedOld, done('i')), required: req }).ok); // a finished goal's count is history
  assert.ok(validatePlan(raw([rg('s', null, { check: { kind: 'state', is: 'seen_at_least', entity: 'stone-furnace', count: 2 } })]), ctx([])).ok); // no calculator, no rule
});

test('calculator counts reach the prompt', async () => {
  const s = setup([reply(first)]);
  const real = (item: string, n: number) => calcPlan(loadGameData(), { [item]: n }, { machines: 'burner' });
  const p = new Planner({ model: s.model, budget: s.budget, memory: new Memory(), charter, tracer: createTracer({ sink: () => {} }), planFn: real, calc: () => 'x' });
  await p.plan('start', { goals: [], results: new Map(), outcomes: [], tick: 0 });
  assert.match(s.model.calls[0].user, /burner-mining-drill@iron-ore 4/);
});

test('a plan call is a model span the Cost page counts: model, tokens by kind, cost, size, outcome; both calls of a rejected plan add up and reach the agent spend record', async () => {
  const bad = raw([rg('x', null, { check: { kind: 'state', is: 'nonsense', entity: 'x', count: 1 } })]);
  const s = setup([reply(bad, { usage: { input: 1000, output: 500, cacheRead: 200, cacheWrite: 100 } }), reply(first, { usage: { input: 3000, output: 2000, cacheRead: 400, cacheWrite: 0 } })]);
  const agentBudget = new Budget({ capUsdPerHour: 5 });
  const p = new Planner({ model: s.model, budget: s.budget, agentBudget, memory: new Memory(), charter, tracer: createTracer({ sink: (r) => s.spans.push(r) }), playbooks: [{ name: 'burner-city', description: 'd' }], calc: () => 'c', planFn: () => { throw new Error('no plan'); } });
  const r = await p.plan('start', { goals: [], results: new Map(), outcomes: [], tick: 0 });
  assert.equal(r.kind, 'plan');
  const sp = s.spans.filter((x) => x.name.startsWith('chat '));
  assert.equal(sp.length, 1);
  const a = sp[0].attributes;
  assert.equal(sp[0].name, 'chat claude-opus-5-5');
  assert.equal(a['gen_ai.request.model'], 'claude-opus-5-5');
  assert.equal(a['gen_ai.usage.input_tokens'], 4000);
  assert.equal(a['gen_ai.usage.output_tokens'], 2500);
  assert.equal(a['gen_ai.usage.cache_read.input_tokens'], 600);
  assert.equal(a['gen_ai.usage.cache_creation.input_tokens'], 100);
  assert.equal(a['swarm.calls'], 2);
  assert.equal(a['swarm.plan_outcome'], 'accepted');
  assert.equal(a['swarm.goals_after'], 3);
  assert.equal(a['swarm.cost_usd'], r.costUsd);
  assert.ok(r.costUsd > 0);
  assert.ok(Math.abs(agentBudget.spent() - r.costUsd) < 1e-9); // the agent's record holds the plan too
  assert.ok(Math.abs(s.budget.spent() - r.costUsd) < 1e-9);
});

test('a rejected plan span says rejected and why', async () => {
  const bad = raw([rg('x', null, { check: { kind: 'state', is: 'nonsense', entity: 'x', count: 1 } })]);
  const s = setup([reply(bad), reply(bad)]);
  const r = await s.planner.plan('start', { goals: [], results: new Map(), outcomes: [], tick: 0 });
  assert.equal(r.kind, 'rejected');
  const a = s.spans.find((x) => x.name.startsWith('chat '))!.attributes;
  assert.equal(a['swarm.plan_outcome'], 'rejected');
  assert.match(String(a['swarm.reason']), /unknown state word/);
});

test('a model error message is cut to one line (whitespace squeezed, not the letter s removed)', async () => {
  const s = setup([new Error('boom\n  has   spaces and s')]);
  const r = await s.planner.plan('start', { goals: [], results: new Map(), outcomes: [], tick: 0 });
  assert.equal(r.kind, 'error');
  assert.match((r as { reason: string }).reason, /boom has spaces and s$/);
});

test('the hands section lists every registered tool, sorted, plus what is not possible; it sits in the system prompt', () => {
  const specs = defaultTools().specs();
  for (const t of specs) assert.ok(PLANNER_SYSTEM.includes(`- ${t.name}: `), `${t.name} is missing from the planner's hands section`);
  for (const n of ['setup_power', 'lay_belt', 'place_inserter', 'rotate', 'pick_up_entity', 'set_recipe', 'feed_lab', 'start_research', 'refuel_round']) assert.ok(PLANNER_SYSTEM.includes(`- ${n}: `), n);
  for (const n of NOT_POSSIBLE) assert.ok(PLANNER_SYSTEM.includes(n), n);
  assert.ok(!/cannot place a steam engine/.test(PLANNER_SYSTEM + buildPrompt({ charter, goals: [], results: new Map(), tick: 0, event: 'start', world: 'w', calc: 'c', outcomes: [], rules: [], playbooks: [], budget: { spent: 0, cap: 1 } })));
  const names = handsSection(specs).split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2, l.indexOf(':')));
  assert.deepEqual(names, [...names].sort());
  assert.equal(handsSection(specs), handsSection([...specs].reverse()), 'registration order does not matter');
  assert.ok(handsSection([{ name: 'x', description: 'Does x. Then more detail.' }]).includes('- x: Does x.\n'));
  assert.ok(!/^- .{200,}/m.test(handsSection(specs)), 'one short line per tool');
});

test('a new tool reaches the system prompt, and the system bytes are the same on every call of a run', async () => {
  const tools = [...defaultTools().specs(), { name: 'zz_new_tool', description: 'Brand new.' }];
  const s = setup([reply(first), reply(first)]);
  const p = new Planner({ model: s.model, budget: s.budget, memory: new Memory(), charter, tracer: createTracer({ sink: () => {} }), tools, calc: () => 'c', planFn: () => { throw new Error('no plan'); } });
  await p.plan('start', { goals: [], results: new Map(), outcomes: [], tick: 0 });
  await p.plan('tick', { goals: [], results: new Map(), outcomes: [], tick: 1 });
  assert.ok(s.model.calls[0].system.includes('- zz_new_tool: Brand new.'));
  assert.equal(s.model.calls[0].system, s.model.calls[1].system);
  assert.equal(s.model.calls[0].system, plannerSystem(tools));
});

test('the plan span carries the accepted goal list compactly, and the validation errors of a rejected plan, both capped', async () => {
  const s = setup([reply(raw([{ id: 'm', title: 'm', kind: 'milestone', parent: null }, rg('a', 'm'), rg('r', 'm', { check: { kind: 'rate', item: 'x', perMinute: 1, windowMinutes: 5 }, later: 'no look' })]))]);
  await s.planner.plan('start', { goals: [], results: new Map(), outcomes: [], tick: 0 });
  assert.equal(s.spans.find((x) => x.name.startsWith('chat '))!.attributes['swarm.plan_goals'], 'm:milestone<- a:seen_at_least<m r:rate<m!');
  const big = Array.from({ length: 400 }, (_, i) => goal(`goal-number-${i}`));
  assert.ok(planGoals(big).length <= 1500);
  const bad = raw([rg('x', null, { check: { kind: 'state', is: 'nonsense', entity: 'x', count: 1 } })]);
  const b = setup([reply(bad), reply(bad)]);
  await b.planner.plan('start', { goals: [], results: new Map(), outcomes: [], tick: 0 });
  const a = b.spans.find((x) => x.name.startsWith('chat '))!.attributes;
  assert.match(String(a['swarm.rejected_0']), /unknown state word/);
  assert.match(String(a['swarm.rejected_1']), /unknown state word/);
  assert.equal(a['swarm.plan_goals'], undefined);
});

test('runs_itself is a check the planner may use: in the schema, the prompt and the fields kept', () => {
  assert.ok((PLAN_SCHEMA.properties.goals.items.properties.check.properties.is.enum as string[]).includes('runs_itself'));
  assert.ok(PLANNER_SYSTEM.includes('- state runs_itself {entity, count, item?}'));
  const v = validatePlan(raw([rg('a', null, { check: { kind: 'state', is: 'runs_itself', entity: 'lab', count: 2, item: '', on: '', min: 0 } })]), ctx([]));
  assert.ok(v.ok);
  if (v.ok) assert.deepEqual(v.goals[0].check, { kind: 'state', is: 'runs_itself', entity: 'lab', count: 2 });
});
