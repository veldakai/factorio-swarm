// Unit: the end of a stage. A draining goal that held earlier is left to upkeep when moving on; structural ones and the last stage stay strict;
// a shared unit re-opened by one agent is joined again by the other (the lab13 stall); the 6 minute bound is said once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { charterSig, runCharter, STAGE_BOUND_MS, type CharterResult, type LatchState } from '../../src/driver.ts';
import { drains, type Charter, type Goal } from '../../src/goals.ts';
import { Team } from '../../src/team.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'stage-end-'));
const fuel = { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } as const;
const seen = { kind: 'state', is: 'seen_at_least', entity: 'burner-mining-drill', count: 1 } as const;
const mk = (name: string, goals: Goal[], extra: Partial<Charter> = {}): Charter => ({ name, version: 1, text: 'Stage ' + name, profile: {}, goals, ...extra });
/** One build unit (a drill seen) and one shared unit (the drill fuelled). */
const goalsOf = (s: string): Goal[] => [{ id: 'root-' + s, title: 'Root', kind: 'milestone', children: [
  { id: 'build-' + s, title: 'Build ' + s, kind: 'milestone', children: [{ id: 'drill-' + s, title: 'A drill ' + s, kind: 'task', check: seen }] },
  { id: 'fuel-part-' + s, title: 'Fuel ' + s, kind: 'milestone', children: [{ id: 'fuel-' + s, title: 'The drill holds coal ' + s, kind: 'task', check: fuel }] },
] }];
const world = (coal = 5) => {
  const m = new Memory();
  m.remember('at', 'd0', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 10, y: 1 }, fuel: [{ name: 'coal', count: coal }], status: 'working' }, { tick: 100, wall: 0 });
  return m;
};
/** Ticks: the first read sees the fuel fresh; later reads are long after, when 5 coal has burnt (the reserve drained by itself). */
const drainingClock = () => { let n = 0; return { tick: async () => (n++ === 0 ? 100 : 2_000_000) }; };

/** Fresh for the first n reads (the units get worked and reported done on the board), drained after. */
const drainAfter = (n: number, m: Memory) => { let k = 0; return { tick: async () => {
  if (k++ < n) return 100;
  m.remember('at', 'd0', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 10, y: 1 }, fuel: [], status: 'no-fuel' }, { tick: 2_000_000, wall: 0 }); // a fresh look: the drill is out of coal
  return 2_000_000;
} }; };

type Run = { r: CharterResult; spans: SpanRecord[]; prompts: string[]; said: string[] };
async function one(c: Charter, o: { clock: { tick: () => Promise<number> }; stay?: boolean; team?: Team; memory?: Memory; maxSleeps?: number; now?: { t: number }; seed?: LatchState; onSleep?: (n: number) => void; onRun?: () => void }): Promise<Run> {
  const spans: SpanRecord[] = [], prompts: string[] = [], said: string[] = [];
  const ctl = new AbortController();
  let sleeps = 0;
  const r = await runCharter({
    agent: o.team?.agent ?? 'juno', charter: c, memory: o.memory ?? world(), events: [], tracer: createTracer({ sink: (s) => spans.push(s) }), clock: o.clock, signal: ctl.signal,
    ...(o.team ? { team: o.team } : {}), ...(o.seed ? { seed: o.seed } : {}), limits: { maxAttempts: 2, maxFinalAttempts: 1 },
    ...(o.stay === false ? {} : { stay: { chatWaiting: async () => false, waitMs: 0, helpEveryMs: 1e12, say: async (l: string) => { said.push(l); } } }),
    sleep: async () => { if (o.now) o.now.t += 5000; sleeps++; o.onSleep?.(sleeps); await new Promise((res) => setImmediate(res)); if (sleeps >= (o.maxSleeps ?? 40)) ctl.abort(); },
    runOne: async (goal) => { prompts.push(goal); o.onRun?.(); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [] } as any; },
  });
  return { r, spans, prompts, said };
}

test('drains: fuel, contents, working, status and rates drain; where a machine drops and latched goals do not', () => {
  const g = (check: Goal['check'], extra: Partial<Goal> = {}): Goal => ({ id: 'x', title: 'x', kind: 'task', check, ...extra });
  assert.equal(drains(g(fuel)), true);
  assert.equal(drains(g({ kind: 'state', is: 'holds_item', entity: 'wooden-chest', item: 'coal', min: 10, count: 1 } as any)), true);
  assert.equal(drains(g({ kind: 'state', is: 'working_count', entity: 'stone-furnace', count: 2 } as any)), true);
  assert.equal(drains(g({ kind: 'rate', item: 'iron-plate', perMinute: 10, windowMinutes: 1 } as any)), true);
  assert.equal(drains(g({ kind: 'state', is: 'output_into', entity: 'burner-mining-drill', into: ['stone-furnace'], count: 1 } as any)), false, 'structural');
  assert.equal(drains(g(seen)), false, 'latched');
  assert.equal(drains(g({ kind: 'state', is: 'working_count', entity: 'stone-furnace', count: 2 } as any, { sustainMinutes: 2 })), false, 'a sustained goal that held its window is kept like a latched one');
});

test('moving on: every goal was done, the reserve drained since: the stage closes and names the reserve as left to upkeep', async () => {
  const run = await one(mk('a', goalsOf('a'), { next: 'b' }), { clock: drainingClock() });
  assert.equal(run.r.outcome, 'complete');
  assert.equal(run.r.advance, 'b');
  assert.match(run.r.detail, /left to upkeep: The drill holds coal a \(/);
  const left = run.spans.filter((s) => s.name === 'stage_left_to_upkeep');
  assert.equal(left.length, 1);
  assert.match(String(left[0]!.attributes['swarm.left_to_upkeep']), /^fuel-a: /);
  assert.ok(run.spans.some((s) => s.name === 'stage_final_pass' && s.attributes['swarm.stage_left_to_upkeep'] === 'fuel-a'));
  assert.ok(!run.prompts.some((p) => /Final check/.test(p)), 'no model call for a clean pass');
});

test('moving on: a draining goal that never held blocks; the final check is asked', async () => {
  const run = await one(mk('a', goalsOf('a'), { next: 'b' }), { clock: { tick: async () => 2_000_000 }, maxSleeps: 6 });
  assert.notEqual(run.r.outcome, 'complete');
  assert.equal(run.spans.filter((s) => s.name === 'stage_left_to_upkeep').length, 0);
});

test('the last stage and a single charter stay strict: a drained reserve is not left to upkeep (stay mode and an evaluation run)', async () => {
  const stay = await one(mk('solo', goalsOf('s')), { clock: drainingClock(), maxSleeps: 6 });
  assert.notEqual(stay.r.outcome, 'complete');
  assert.ok(stay.prompts.some((p) => /Final check/.test(p)), 'the final check names the drained goal');
  const evalRun = await one(mk('solo', goalsOf('s')), { clock: drainingClock(), stay: false });
  assert.notEqual(evalRun.r.outcome, 'complete', 'false done at the end is still not done');
  for (const x of [stay, evalRun]) {
    assert.equal(x.spans.filter((s) => s.name === 'stage_left_to_upkeep' || s.name === 'stage_final_pass').length, 0, 'no stage spans without a next');
    assert.doesNotMatch(x.r.detail, /left to upkeep/);
  }
});

test('lab13 stall: a shared unit re-opened by one agent is joined again by the other (not helped, not waited on), also after a restart', async () => {
  const dir = tmp();
  try {
    const board = new Board(dir), c = mk('a', goalsOf('a'), { next: 'b' });
    const all = new Map([['drill-a', { status: 'done' as const, reason: 'x' }], ['build-a', { status: 'done' as const, reason: 'x' }], ['fuel-a', { status: 'done' as const, reason: 'x' }], ['fuel-part-a', { status: 'done' as const, reason: 'x' }], ['root-a', { status: 'done' as const, reason: 'x' }]]);
    const mira = new Team({ board, agent: 'mira', charter: c }), kit = new Team({ board, agent: 'kit', charter: c });
    // both work and finish the shared unit (the build unit first)
    assert.equal((await mira.assign(all)).kind === 'work', true);
    let tk = await kit.assign(all), tm = await mira.assign(all);
    for (let i = 0; i < 6 && !(tk.kind === 'end' && tm.kind === 'end'); i++) { tk = await kit.assign(all); tm = await mira.assign(all); }
    const fuelTask = async () => (await board.allTasks('mira')).find((t) => t.goal.startsWith('fuel-part-a'))!;
    assert.equal((await fuelTask()).state, 'done', 'both said done');
    // mira's final check re-opens it (the reserve read low), mira takes it again and says done on her side
    assert.deepEqual(await mira.reopen(['fuel-a']), ['fuel-part-a']);
    const back = await mira.assign(all);
    assert.equal(back.kind === 'work' && back.unit.id, 'fuel-part-a');
    await mira.assign(all); // holds: her done mark
    assert.deepEqual((await fuelTask()).doneBy, ['mira']);
    // kit is not offered it as mira's part to help with: it joins and its done mark closes the unit
    const k = await kit.assign(all);
    assert.equal(k.kind === 'work' && k.unit.id, 'fuel-part-a', JSON.stringify(k));
    await kit.assign(all);
    assert.equal((await fuelTask()).state, 'done');
    // a restart with the same board shape (fresh processes): the stalled unit is joined too
    await mira.reopen(['fuel-a']); await mira.assign(all); await mira.assign(all);
    const kit2 = new Team({ board, agent: 'kit', charter: c });
    const k2 = await kit2.assign(all);
    assert.equal(k2.kind === 'work' && k2.unit.id, 'fuel-part-a', 'after a restart: ' + JSON.stringify(k2));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the 6 minute bound: a stage end still waiting is said once on the board and in a span, with what is open', async () => {
  const dir = tmp();
  try {
    const board = new Board(dir), c = mk('a', goalsOf('a'), { next: 'b' }), now = { t: 1_000_000 };
    const all = new Map(['drill-a', 'build-a', 'fuel-a', 'fuel-part-a', 'root-a'].map((i) => [i, { status: 'done' as const, reason: 'x' }]));
    const kit = new Team({ board, agent: 'kit', charter: c, now: () => now.t });
    const juno = new Team({ board, agent: 'juno', charter: c, now: () => now.t });
    // kit takes a share of the shared unit and says done, but never runs its final check: juno waits for its verdict
    for (let i = 0; i < 4; i++) { await juno.assign(all); await kit.assign(all); }
    const run = await one(c, { clock: { tick: async () => 100 }, team: juno, now, maxSleeps: Math.ceil(STAGE_BOUND_MS / 5000) + 6 });
    const bound = run.spans.filter((s) => s.name === 'stage_final_pass' && s.attributes['swarm.stage_bound']);
    assert.equal(bound.length, 1, 'once');
    assert.match(String(bound[0]!.attributes['swarm.stage_bound']), /^Stage end not closed 6 min after every goal read done\. Still open: Fuel a: no fresh verdict from kit\.$/);
    const msgs = (await board.list('kit')).messages.filter((m) => /Stage end not closed/.test(m.text));
    assert.equal(msgs.length, 1);
    const passes = run.spans.filter((s) => s.name === 'stage_final_pass' && !s.attributes['swarm.stage_bound']);
    const atBound = passes.find((s) => Number(s.attributes['swarm.stage_seconds']) * 1000 >= STAGE_BOUND_MS)!;
    assert.ok(atBound, 'a pass at or past the bound');
    assert.ok(passes.filter((s) => Number(s.attributes['swarm.stage_seconds']) * 1000 < STAGE_BOUND_MS).length > 0, 'passes before the bound say nothing');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('lab13 replay, two agents: every goal done once, the reserve drains after, the shared unit re-opened by one: both move on within the bound', async () => {
  const dir = tmp();
  try {
    const board = new Board(dir), c = mk('a', goalsOf('a'), { next: 'b' }), now = { t: 1_000_000 };
    const runs = await Promise.all(['mira', 'kit'].map((name) => one(c, { clock: drainingClock(), team: new Team({ board, agent: name, charter: c, now: () => now.t }), now, maxSleeps: 60 })));
    for (const r of runs) {
      assert.equal(r.r.outcome, 'complete', r.r.detail);
      assert.equal(r.r.advance, 'b');
      assert.equal(r.spans.filter((s) => s.name === 'stage_final_pass' && s.attributes['swarm.stage_bound']).length, 0, 'closed before the bound');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('restart in the all-done-but-not-closed state (saved latch, the stalled board): the new processes close the stage', async () => {
  const dir = tmp();
  try {
    const board = new Board(dir), c = mk('a', goalsOf('a'), { next: 'b' }), now = { t: 1_000_000 };
    const all = new Map(['drill-a', 'build-a', 'fuel-a', 'fuel-part-a', 'root-a'].map((i) => [i, { status: 'done' as const, reason: 'x' }]));
    // the stall as lab13 left it: both finished, mira re-opened the shared unit and holds it with only her own done mark
    const m0 = new Team({ board, agent: 'mira', charter: c }), k0 = new Team({ board, agent: 'kit', charter: c });
    for (let i = 0; i < 6; i++) { await m0.assign(all); await k0.assign(all); }
    await m0.reopen(['fuel-a']); await m0.assign(all); await m0.assign(all);
    const t = (await board.allTasks('mira')).find((x) => x.goal.startsWith('fuel-part-a'))!;
    assert.deepEqual([t.state, t.doneBy], ['claimed', ['mira']]);
    const seed: LatchState = { charter: 'a', version: 1, sig: charterSig(c), goals: Object.fromEntries(['drill-a', 'fuel-a'].map((id) => [id, { done: true, reason: 'held', tick: 100, attempts: 0, lookTurns: 0 }])) };
    const runs = await Promise.all(['mira', 'kit'].map((name) => runSeeded(c, name, board, now, seed)));
    for (const r of runs) assert.equal(r.outcome === 'complete' && r.advance, 'b', r.detail);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/** One build unit and one exclusive unit holding a drill seen and the drill fuelled (an exclusive fuel unit: boiler-fuelled and the like). */
const exclusiveOf = (s: string): Goal[] => [{ id: 'root-' + s, title: 'Root', kind: 'milestone', children: [
  { id: 'build-' + s, title: 'Build ' + s, kind: 'milestone', children: [{ id: 'drill-' + s, title: 'A drill ' + s, kind: 'task', check: seen }] },
  { id: 'mix-' + s, title: 'Mix ' + s, kind: 'milestone', children: [{ id: 'seen2-' + s, title: 'Another drill ' + s, kind: 'task', check: seen }, { id: 'fuel-' + s, title: 'The drill holds coal ' + s, kind: 'task', check: fuel }] },
] }];
const withdrawn = (spans: SpanRecord[]) => spans.filter((s) => s.name === 'team_reopen' && s.attributes['swarm.team_withdrawn']);

test('an exclusive fuel unit that drained after it was held is not withdrawn when moving on: the stage closes; the strict path still withdraws', async () => {
  const dir = tmp();
  try {
    // the unit was worked and reported done on the board before (a restart of the same agent), the seeded latch says the fuel held; the drill is out of coal now
    const heldBefore = async (board: Board, c: Charter, mem: Memory) => {
      const all = new Map(['drill-a', 'build-a', 'seen2-a', 'fuel-a', 'mix-a', 'root-a'].map((i) => [i, { status: 'done' as const, reason: 'x' }]));
      const t0 = new Team({ board, agent: 'juno', charter: c, memory: mem });
      for (let i = 0; i < 6; i++) await t0.assign(all);
      assert.deepEqual((await board.allTasks('juno')).map((t) => t.state), ['done', 'done'], 'both units reported done');
    };
    const seed = (c: Charter): LatchState => ({ charter: 'a', version: 1, sig: charterSig(c), goals: Object.fromEntries(['drill-a', 'seen2-a', 'fuel-a'].map((id) => [id, { done: true, reason: 'held', tick: 100, attempts: 0, lookTurns: 0 }])) });
    const board = new Board(dir), c = mk('a', exclusiveOf('a'), { next: 'b' }), mem1 = world(), mem2 = world();
    await heldBefore(board, c, mem1);
    const run = await one(c, { clock: drainAfter(0, mem1), memory: mem1, seed: seed(c), team: new Team({ board, agent: 'juno', charter: c, memory: mem1 }), maxSleeps: 60 });
    assert.equal(run.r.outcome, 'complete', run.r.detail);
    assert.equal(run.r.advance, 'b');
    assert.equal(withdrawn(run.spans).length, 0, 'held earlier: left to upkeep, not withdrawn');
    assert.equal(run.spans.filter((s) => s.name === 'team_reopen').length, 0, 'and the unit never flips');
    const board2 = new Board(tmp()), solo = mk('a', exclusiveOf('a'));
    await heldBefore(board2, solo, mem2);
    const strict = await one(solo, { clock: drainAfter(0, mem2), memory: mem2, seed: seed(solo), team: new Team({ board: board2, agent: 'juno', charter: solo, memory: mem2 }), maxSleeps: 12 });
    assert.ok(withdrawn(strict.spans).length > 0, 'the last stage is strict: the drained unit that was reported done is withdrawn');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a team run without a next stage writes no stage spans', async () => {
  const dir = tmp();
  try {
    const board = new Board(dir), c = mk('a', goalsOf('a'));
    const run = await one(c, { clock: { tick: async () => 100 }, team: new Team({ board, agent: 'juno', charter: c }), maxSleeps: 8 });
    assert.equal(run.spans.filter((s) => s.name === 'stage_final_pass').length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the 6 minute clock counts from the next all-done: a goal that re-opens and gets worked resets it', async () => {
  const dir = tmp();
  try {
    const furnace = { kind: 'state', is: 'seen_at_least', entity: 'stone-furnace', count: 1 } as const;
    const goals: Goal[] = [{ id: 'root-a', title: 'Root', kind: 'milestone', children: [
      { id: 'build-a', title: 'Build a', kind: 'milestone', children: [{ id: 'furnace-a', title: 'A furnace a', kind: 'task', check: furnace }] },
      { id: 'fuel-part-a', title: 'Fuel a', kind: 'milestone', children: [{ id: 'fuel-a', title: 'The drill holds coal a', kind: 'task', check: fuel }] },
    ] }];
    const board = new Board(dir), c = mk('a', goals, { next: 'b' }), now = { t: 1_000_000 };
    const all = new Map(['furnace-a', 'build-a', 'fuel-a', 'fuel-part-a', 'root-a'].map((i) => [i, { status: 'done' as const, reason: 'x' }]));
    const kitMem = new Memory();
    kitMem.remember('at', 'f1', { name: 'stone-furnace', type: 'furnace', position: { x: 50, y: 50 } }, { tick: 100, wall: 0 });
    const kit = new Team({ board, agent: 'kit', charter: c, now: () => now.t, memory: kitMem });
    const mem = world();
    const juno = new Team({ board, agent: 'juno', charter: c, now: () => now.t, memory: mem });
    // kit reported the furnace (by word) and holds a share of the shared unit it never closes: juno waits
    for (let i = 0; i < 4; i++) { await kit.assign(all); await juno.assign(all); }
    const run = await one(c, { clock: { tick: async () => 100 }, team: juno, memory: mem, now, maxSleeps: 12,
      // juno looks around the place the furnace was reported at and it is not there: the word is contradicted, the goal is open again
      onSleep: (n) => { if (n === 3) mem.remember('around', 'r1', { rect: { left_top: { x: 40, y: 40 }, right_bottom: { x: 60, y: 60 } }, entities: [] }, { tick: 100, wall: 9e12 }); },
      // juno builds one and sees it
      onRun: () => mem.remember('at', 'f1', { name: 'stone-furnace', type: 'furnace', position: { x: 50, y: 50 } }, { tick: 100, wall: 9e12 }) });
    const secs = run.spans.filter((s) => s.name === 'stage_final_pass' && s.attributes['swarm.stage_seconds'] !== undefined && !s.attributes['swarm.stage_bound']).map((s) => Number(s.attributes['swarm.stage_seconds']));
    assert.ok(secs.some((x, i) => i > 0 && x < secs[i - 1]), 'the clock restarted after the work: ' + secs.join(','));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

async function runSeeded(c: Charter, name: string, board: Board, now: { t: number }, seed: LatchState): Promise<CharterResult> {
  const ctl = new AbortController();
  let sleeps = 0;
  return runCharter({ agent: name, charter: c, memory: world(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 2_000_000 }, signal: ctl.signal, seed,
    team: new Team({ board, agent: name, charter: c, now: () => now.t }), stay: { chatWaiting: async () => false, waitMs: 0, helpEveryMs: 1e12, say: async () => {} },
    sleep: async () => { now.t += 5000; sleeps++; await new Promise((res) => setImmediate(res)); if (sleeps >= 60) ctl.abort(); },
    runOne: async () => ({ kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [] }) as any });
}
