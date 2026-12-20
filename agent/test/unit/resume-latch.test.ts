// Unit: the driver's latched goal state survives a restart in the same game (onLatch hook, seed, resume file, team unit).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { Budget } from '../../src/budget.ts';
import { charterSig, runCharter, type CharterResult, type LatchState } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { carriedDone, readResume, resumeLine, ResumeKeeper, RESUME_FILE } from '../../src/resume.ts';
import { Team } from '../../src/team.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';
import { executeRun } from '../../src/run.ts';

const ID = 'localhost:34197|seed 42';
const inv = (n: string, c: number) => ({ kind: 'state', is: 'inventory_at_least', item: n, count: c }) as const;
const fuel = { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } as const;
const mk = (version: number): Charter => ({
  name: 'tiny', version, text: 'Collect a little.', profile: {},
  goals: [{ id: 'root', title: 'Collect', kind: 'milestone', children: [
    { id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) },
    { id: 'stone', title: 'Carry 3 stone', kind: 'task', check: inv('stone', 3) },
    { id: 'fuel', title: 'A fuelled drill', kind: 'task', check: fuel },
  ] }],
});
const sigOf = (c: Charter) => charterSig(c);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'latch-'));

/** One run of the charter. looks: what the first task writes to Memory. Returns the goal texts, spans, the last latch state and the result. */
async function play(c: Charter, o: { memory?: Memory; seed?: LatchState; inv?: Record<string, number>; maxAttempts?: number; team?: Team; replies?: number } = {}) {
  const memory = o.memory ?? new Memory();
  const spans: SpanRecord[] = [];
  const tracer = createTracer({ sink: (r) => spans.push(r) });
  const model = new ScriptedModel(Array.from({ length: o.replies ?? 6 }, () => say('looked')));
  const goals: string[] = [];
  let latch: LatchState | undefined, tick = 100;
  const hands = fakeHands().hands;
  const out: CharterResult = await runCharter({
    agent: 'a1', charter: c, memory, events: [], tracer, clock: { tick: async () => (tick += 10) }, limits: { maxAttempts: o.maxAttempts ?? 1 },
    ...(o.seed ? { seed: o.seed } : {}), ...(o.team ? { team: o.team } : {}), onLatch: (s) => { latch = s; }, sleep: async () => {},
    runOne: async (goal, t) => {
      if (!goals.length && o.inv) memory.remember('inventory', 'me', Object.entries(o.inv).map(([name, count]) => ({ name, count })), { tick, wall: 0 });
      goals.push(goal);
      return runTask({ agent: 'a1', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 });
    },
  });
  const firstEval = spans.find((s) => s.name === 'evaluate');
  return { out, goals, spans, latch: latch!, firstEval, attr: (k: string) => String(firstEval?.attributes?.[k] ?? '') };
}
const saveAndLoad = async (latch: LatchState, c: Charter, tickWas = 500) => {
  const dir = tmp(), file = path.join(dir, RESUME_FILE);
  const k = new ResumeKeeper({ file, identity: ID, memory: new Memory(), tick: async () => tickWas, warn: () => {} });
  k.setLatch(latch);
  await k.stop();
  const got = readResume(file, ID, tickWas + 60, new Memory(), () => {})!;
  fs.rmSync(dir, { recursive: true, force: true });
  return { got, line: resumeLine(got, c) };
};

test('a run latches wood; a new run seeded from the saved file shows it done at its first evaluation and does not redo it', async () => {
  const c = mk(3);
  const first = await play(c, { inv: { wood: 2 }, maxAttempts: 2 });
  assert.match(first.goals[0], /Carry 2 wood|stone/); // the run was handed goals in order
  assert.equal(first.latch.goals.wood.done, true);
  assert.equal(first.latch.goals.wood.tick > 100, true);
  const { got, line } = await saveAndLoad(first.latch, c);
  assert.match(line, /1 goals carried as done/);
  // a fresh Memory: the inventory look is gone, only the seed says wood was done
  const second = await play(c, { seed: got.saved.latch, maxAttempts: 3 });
  assert.match(second.attr('swarm.goal.wood'), /^done/);
  assert.doesNotMatch(second.goals.join('\n'), /Your goal now: Carry 2 wood/);
  assert.match(second.goals[0], /Carry 3 stone/);
  const noSeed = await play(c);
  assert.doesNotMatch(noSeed.attr('swarm.goal.wood'), /^done/);
  assert.match(noSeed.goals[0], /Carry 2 wood/);
});

test('a final goal (fuel) that was latched done is still read fresh: the run does not complete on the seed', async () => {
  const c = mk(3);
  const seed: LatchState = { charter: 'tiny', version: 3, sig: sigOf(mk(3)), goals: {
    wood: { done: true, reason: 'x', tick: 50, attempts: 0, lookTurns: 0 }, stone: { done: true, reason: 'x', tick: 60, attempts: 0, lookTurns: 0 },
    fuel: { done: true, reason: 'old fuel', tick: 70, attempts: 0, lookTurns: 0 },
  } };
  const r = await play(c, { seed });
  assert.notEqual(r.out.outcome, 'complete'); // nothing in Memory shows fuel now
  assert.notEqual(r.out.goals.find((g) => g.id === 'fuel')!.status, 'done');
  assert.equal(r.out.goals.find((g) => g.id === 'wood')!.status, 'done'); // the achievements stay
  assert.equal(r.goals.length > 0, true); // the final check was worked, not skipped
});

test('a seed of another charter version or name seeds nothing; carriedDone says 0', async () => {
  const seed: LatchState = { charter: 'tiny', version: 2, sig: sigOf(mk(2)), goals: { wood: { done: true, reason: 'x', tick: 50, attempts: 0, lookTurns: 0 } } };
  const r = await play(mk(3), { seed });
  assert.doesNotMatch(r.attr('swarm.goal.wood'), /^done/);
  assert.match(r.goals[0], /Carry 2 wood/);
  assert.equal(carriedDone(seed, mk(3)), 0);
  assert.equal(carriedDone({ ...seed, charter: 'other', version: 3 }, mk(3)), 0);
  assert.equal(carriedDone(seed, mk(2)), 1);
});

test('attempts used carry over, but a restart leaves at least 2 attempts: a goal at its cap is stuck after two more attempts, not three', async () => {
  const c = mk(3);
  const seed: LatchState = { charter: 'tiny', version: 3, sig: sigOf(mk(3)), goals: { wood: { done: false, reason: '', tick: 0, attempts: 2, lookTurns: 0 } } };
  const r = await play(c, { seed, maxAttempts: 3 });
  assert.equal(r.out.outcome, 'stuck');
  assert.equal(r.out.tasks, 2);
});

test('a damaged latch in the file is dropped, the facts stay', async () => {
  const dir = tmp(), file = path.join(dir, RESUME_FILE);
  try {
    fs.writeFileSync(file, JSON.stringify({ version: 1, identity: ID, tick: 1, savedAt: Date.now(), facts: {}, latch: { charter: 7 } }));
    const got = readResume(file, ID, 5, new Memory(), () => {})!;
    assert.equal(got.saved.latch, undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('team: the resumed agent goes back to the unit it held, not a new one, and its finished unit stays done', async () => {
  const c: Charter = { name: 'two', version: 1, text: 'Two parts.', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
    { id: 'wood-part', title: 'Wood part', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) }] },
    { id: 'stone-part', title: 'Stone part', kind: 'milestone', children: [{ id: 'stone', title: 'Carry 3 stone', kind: 'task', check: inv('stone', 3) }] },
    { id: 'iron-part', title: 'Iron part', kind: 'milestone', children: [{ id: 'iron', title: 'Carry 4 iron', kind: 'task', check: inv('iron', 4) }] },
  ] }] };
  const dir = tmp();
  try {
    const board = new Board(dir);
    for (const t of ['wood-part: Wood part', 'stone-part: Stone part', 'iron-part: Iron part']) await board.ensureTask(t, 'team');
    const tasks = await board.allTasks('a1');
    await board.claimTask(tasks[0].id, 'a1'); await board.complete(tasks[0].id, 'a1', 'done', 'x'); // finished before the restart
    await board.claimTask(tasks[1].id, 'a1'); // working on this one when the process died
    const seed: LatchState = { charter: 'two', version: 1, sig: sigOf(c), goals: { wood: { done: true, reason: 'x', tick: 50, attempts: 0, lookTurns: 0 }, 'wood-part': { done: true, reason: 'all 1 done', tick: 50, attempts: 0, lookTurns: 0 } } };
    const r = await play(c, { seed, team: new Team({ board, agent: 'a1', charter: c }), replies: 1 });
    assert.match(r.goals[0], /Your goal now: Carry 3 stone/);
    assert.equal(r.goals.some((g) => /Carry 4 iron/.test(g.split('\n').find((l) => /Your goal now/.test(l)) ?? '')), r.out.tasks > 1); // iron only after stone's turn ended, never first
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('executeRun with resume: the latch is written to the file at the end and the next process says how many goals it carries', async () => {
  const dir = tmp();
  try {
    fs.mkdirSync(path.join(dir, 'charters'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'charters', 'tiny.json'), JSON.stringify(mk(3)));
    const go = async (tickNow: number, wood: boolean) => {
      const h = fakeHands();
      if (wood) h.memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick: tickNow, wall: 0 });
      const model = new ScriptedModel(Array.from({ length: 8 }, () => say('looked')));
      const d = { model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: path.join(dir, 'charters'), agentDir: path.join(dir, 'agent'),
        connect: async () => ({ hands: h.hands, close() {}, memory: h.memory, tick: async () => tickNow, identity: async () => ID }) };
      await executeRun({ agent: 'a1', charter: 'tiny', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 3, resume: true }, d);
      return model;
    };
    await go(1000, true);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'agent', RESUME_FILE), 'utf8'));
    assert.equal(saved.latch.goals.wood.done, true);
    const second = await go(1600, false);
    assert.match(JSON.stringify(second.requests[0].messages[0]), /1 goals carried as done/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const edited = (): Charter => { const c = mk(3); c.goals[0].children![0].check = inv('wood', 5); return c; };
const woodSeed = (c: Charter, sig: string | undefined): LatchState => ({ charter: 'tiny', version: 3, ...(sig ? { sig } : {}), goals: { wood: { done: true, reason: 'x', tick: 50, attempts: 0, lookTurns: 0 } } });

test('same name and version with an edited goal seeds nothing and carries zero; the resume line says so', async () => {
  const seed = woodSeed(mk(3), sigOf(mk(3)));
  const c = edited();
  assert.notEqual(sigOf(c), sigOf(mk(3)));
  const r = await play(c, { seed });
  assert.doesNotMatch(r.attr('swarm.goal.wood'), /^done/);
  assert.match(r.goals[0], /Carry 2 wood/);
  assert.equal(carriedDone(seed, c), 0);
  const { line } = await saveAndLoad(seed, c);
  assert.match(line, /charter changed since the save: goal progress not carried, looks kept/);
  assert.doesNotMatch(line, /carried as done/);
});

test('an unchanged charter still seeds (a retitled goal keeps the sig)', async () => {
  const c = mk(3);
  const retitled = mk(3); retitled.goals[0].children![0].title = 'Get two wood';
  assert.equal(sigOf(retitled), sigOf(c));
  const seed = woodSeed(c, sigOf(c));
  const r = await play(retitled, { seed });
  assert.match(r.attr('swarm.goal.wood'), /^done/);
  assert.equal(carriedDone(seed, retitled), 1);
});

test('an old file without sig seeds nothing', async () => {
  const c = mk(3);
  const seed = woodSeed(c, undefined);
  const r = await play(c, { seed });
  assert.doesNotMatch(r.attr('swarm.goal.wood'), /^done/);
  assert.equal(carriedDone(seed, c), 0);
});
