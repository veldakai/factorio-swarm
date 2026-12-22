// Unit: a team agent whose unit only waits (its goals hold, the rest of the team has not said done) does not stand still in stay mode:
// after 30 s a teammate's request, then free-play turns (state waiting, the one FreePlay mechanism); the goals are evaluated at every poll of the wait.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Results } from '../../src/goals.ts';
import { ABSENT_MS, Board } from '../../src/board.ts';
import { runCharter, WAIT_WORK_AFTER_MS } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { afterDonePrompt, FREE_PLAY_EVERY_MS, FREE_PLAY_SLOW_MS, MAX_FREE_NOEFFECT, STAY_NEAR_BASE, Team } from '../../src/team.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';

const fuel = { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } as const;
const charter: Charter = { name: 'one', version: 1, text: 'Keep a drill fuelled.', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [{ id: 'part', title: 'Part', kind: 'milestone', children: [{ id: 'fuelled', title: 'A drill with coal', kind: 'task', check: fuel }] }] }] };
const isWaiting = (p: string) => /Your unit needs time, not work/.test(p);

/** One run of juno; mira is on the board and has not said done, so the shared unit waits for her. */
async function run(o: { stay?: boolean; maxSleeps?: number; hook?: (n: number, w: { memory: Memory; tick: () => number }, board: Board) => Promise<void> | void; turn?: (p: string, at: number) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-work-'));
  const memory = new Memory(), board = new Board(dir), clock = { t: 1_000_000 }, ctl = new AbortController();
  const spans: SpanRecord[] = [], prompts: string[] = [];
  let ticks = 0, sleeps = 0;
  const setDrill = (coal: number) => memory.remember('at', 'd0', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 10, y: 1 }, fuel: coal ? [{ name: 'coal', count: coal }] : [], status: 'working' }, { tick: 100, wall: 0 });
  setDrill(5);
  await board.heartbeat('mira');
  const team = new Team({ board, agent: 'juno', charter, now: () => clock.t });
  const out = await runCharter({
    agent: 'juno', charter, memory, events: [], tracer: createTracer({ sink: (r) => spans.push(r) }), clock: { tick: async () => { ticks++; return 100; } }, signal: ctl.signal, team,
    ...(o.stay === false ? {} : { stay: { chatWaiting: async () => false, waitMs: 0, say: async () => {} } }),
    sleep: async () => { clock.t += 5000; sleeps++; await o.hook?.(sleeps, { memory, tick: () => ticks }, board); if (sleeps >= (o.maxSleeps ?? 60)) ctl.abort(); },
    runOne: async (goal: string) => { prompts.push(goal); o.turn?.(goal, clock.t); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [] } as any; },
  } as any);
  const events = board.events();
  fs.rmSync(dir, { recursive: true, force: true });
  return { out, spans, prompts, clock, ticks: () => ticks, setDrill, board, events };
}
const frees = (r: { spans: SpanRecord[] }) => r.spans.filter((s) => s.name === 'free_play');
const waits = (r: { spans: SpanRecord[] }) => r.spans.filter((s) => s.name === 'team_wait' && /waiting for/.test(String(s.attributes['swarm.team_wait_reason'])));

test('a unit that only waits: no turn before 30 s, then free-play turns in state waiting, 90 s apart, 5 without effect, then one slow turn', async () => {
  const at: number[] = [];
  const r = await run({ maxSleeps: 400, turn: (p, t) => { if (isWaiting(p)) at.push(t); } });
  const turns = r.prompts.filter(isWaiting);
  assert.ok(turns.length >= MAX_FREE_NOEFFECT + 1, 'five, then the slow one');
  assert.ok(at[0]! - 1_000_000 >= WAIT_WORK_AFTER_MS, 'not before 30 s of waiting: ' + (at[0]! - 1_000_000));
  for (let i = 1; i < MAX_FREE_NOEFFECT; i++) assert.ok(at[i]! - at[i - 1]! >= FREE_PLAY_EVERY_MS, 'at most one turn per 90 s');
  assert.ok(at[MAX_FREE_NOEFFECT]! - at[MAX_FREE_NOEFFECT - 1]! >= FREE_PLAY_SLOW_MS, 'after five without effect: the slow cadence, not 90 s');
  assert.ok(frees(r).length === turns.length && frees(r).every((s) => s.attributes['swarm.free_play_state'] === 'waiting'));
  assert.deepEqual(frees(r).slice(0, 5).map((s) => s.attributes['swarm.free_play_streak']), [0, 1, 2, 3, 4]);
  assert.match(turns[0]!, /coal|A drill with coal|waits for the rest of the team/);
  assert.match(turns[0]!, /come back to look at it within a few minutes/);
  assert.ok(turns[0]!.includes(STAY_NEAR_BASE) && /within about 100 tiles/.test(turns[0]!), 'the same stay-near-the-base sentence as after the charter');
  assert.ok(afterDonePrompt({ goalsDone: 1, goalsTotal: 1, standing: [], research: 'none', board: 'none' }).includes(STAY_NEAR_BASE));
});

test('the wait turn lists the open duties of earlier stages', async () => {
  const duty = { goal: { id: 'wood', title: 'Carry 2 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }, stage: 'zero', why: 'no trees here' };
  const r = await run({ maxSleeps: 20, hook: (n, w) => { if (n === 1) w.memory.remember('duty', 'wood', duty, { tick: 100, wall: 0 }); } });
  assert.match(r.prompts.filter(isWaiting)[0]!, /Open duties from earlier stages[\s\S]*- Carry 2 wood: counts as done .*Last failure: "no trees here"/);
});

test('one wait span from the start of the standing to its end: the 30 s before the first turn', async () => {
  const r = await run({ maxSleeps: 100 });
  const turns = r.prompts.filter(isWaiting).length;
  assert.ok(turns >= 1);
  assert.deepEqual([waits(r)[0]!.attributes['swarm.team_wait_ms_total'], waits(r)[0]!.attributes['swarm.wait_woke']], [WAIT_WORK_AFTER_MS, 'time'], 'the 30 s turn follows');
  assert.ok(waits(r).length <= 100 / 6 + turns, 'a span per wait of up to 30 s, not per poll: ' + waits(r).length);
});

test('a teammate\'s open request is served first, once, then free play', async () => {
  const r = await run({ maxSleeps: 40, hook: async (n, _w, board) => { if (n === 2) await board.request('mira', 'need wood for poles'); } });
  const turns = r.prompts.filter(isWaiting);
  assert.match(turns[0]!, /serve it first/);
  assert.match(turns[0]!, /need wood for poles/);
  assert.ok(!/serve it first/.test(turns[1] ?? ''), 'the same request is not offered twice');
  assert.match(turns[1]!, /Work ahead for the team/);
  assert.match(turns[1]!, /need wood for poles/, 'open requests stay in the free-play prompt');
});

test('the waited goal is evaluated at every poll (no model call)', async () => {
  const base = await run({ maxSleeps: 2 }), more = await run({ maxSleeps: 5 }); // both before the first turn
  assert.equal(more.prompts.length, 0);
  assert.ok(more.ticks() - base.ticks() >= 3, 'an evaluation per poll');
});

test('no stay (evaluation): the same wait as before, no turn, no free_play span, ends stuck at the cap', async () => {
  const r = await run({ stay: false, maxSleeps: 400 });
  assert.equal(r.prompts.length, 0);
  assert.equal(frees(r).length, 0);
  assert.equal(r.spans.filter((s) => s.name === 'team_help').length, 0);
  assert.equal(r.out.outcome, 'stuck');
  assert.deepEqual(waits(r).map((s) => s.attributes['swarm.team_wait_ms_total']), Array.from({ length: 20 }, (_, i) => (i + 1) * 30_000), 'waits of 30 s up to the 10 minute cap');
});

const dry = (m: Memory) => m.remember('at', 'd0', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 10, y: 1 }, fuel: [], status: 'working' }, { tick: 200, wall: 0 });
test('a goal that turned not done during the wait is in the next turn (the shared unit is not reopened: it is not done on the board yet)', async () => {
  const r = await run({ maxSleeps: 60, hook: async (n, w) => { if (n === 5) dry(w.memory); } });
  const turns = r.prompts.filter(isWaiting);
  assert.ok(turns.length > 1 && turns.every((p) => /still open: A drill with coal \(0 of 1/.test(p)), 'every turn names the open goal: the drill ran dry at 25 s, before the first');
  assert.ok(!r.events.some((e: any) => e.kind === 'task_reopened'), 'a claimed shared unit has nothing to reopen');
});

// Teams on one board with a clock: juno said done on a shared unit, mira is on the board.
async function pair() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-abs-'));
  const clock = { t: 5_000_000 }, board = new Board(dir, { now: () => clock.t });
  const memory = new Memory();
  memory.remember('at', 'd0', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 10, y: 1 }, fuel: [{ name: 'coal', count: 5 }], status: 'working' }, { tick: 100, wall: 0 });
  const juno = new Team({ board, agent: 'juno', charter, now: () => clock.t }), mira = new Team({ board, agent: 'mira', charter, now: () => clock.t });
  const hold: Results = new Map([['part', { status: 'done', reason: 'x' }], ['fuelled', { status: 'done', reason: 'x' }], ['root', { status: 'done', reason: 'x' }]]);
  assert.equal((await juno.assign(new Map())).kind, 'work');
  await board.heartbeat('mira');
  return { dir, clock, board, juno, mira, hold, memory };
}
const unitTask = async (b: Board) => (await b.allTasks('juno')).find((t) => t.goal.startsWith('part:'))!;

test('a teammate absent for 3 minutes does not hold a shared unit: it completes, and the one who said done stops waiting', async () => {
  const p = await pair();
  assert.equal((await p.juno.assign(p.hold)).kind, 'wait', 'mira is present and has not said done');
  p.clock.t += ABSENT_MS - 1; // 2:59 of silence
  assert.equal((await p.juno.assign(p.hold)).kind, 'wait', 'one ms short of the rule');
  assert.equal((await unitTask(p.board)).state, 'claimed');
  p.clock.t += 1; // exactly ABSENT_MS
  assert.equal((await p.juno.assign(p.hold)).kind, 'end');
  assert.equal((await unitTask(p.board)).state, 'done');
  fs.rmSync(p.dir, { recursive: true, force: true });
});

test('a teammate that shows a sign of life within 3 minutes still holds the unit', async () => {
  const p = await pair();
  p.clock.t += ABSENT_MS - 1;
  await p.board.heartbeat('mira');
  p.clock.t += ABSENT_MS - 1;
  assert.equal((await p.juno.assign(p.hold)).kind, 'wait');
  assert.equal((await unitTask(p.board)).state, 'claimed');
  fs.rmSync(p.dir, { recursive: true, force: true });
});

test('a returning teammate: goals hold, nothing happens; goals do not hold, the unit reopens', async () => {
  const p = await pair();
  p.clock.t += ABSENT_MS;
  assert.equal((await p.juno.assign(p.hold)).kind, 'end');
  await p.board.heartbeat('mira'); // mira is back
  assert.deepEqual(await p.mira.reopen([]), [], 'her own check holds: no open goal');
  assert.equal((await unitTask(p.board)).state, 'done');
  assert.deepEqual(await p.mira.reopen(['fuelled']), ['part'], 'her own check says the drill has no fuel');
  const t = await unitTask(p.board);
  assert.equal(t.state, 'open');
  assert.deepEqual(t.doneBy, []);
  fs.rmSync(p.dir, { recursive: true, force: true });
});

test('a human never counts: a plan a human posted on the board does not make them hold a shared unit, they are never asked to say done', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-human-'));
  const clock = { t: 5_000_000 }, board = new Board(dir, { now: () => clock.t });
  const juno = new Team({ board, agent: 'juno', charter, now: () => clock.t });
  assert.equal((await juno.assign(new Map())).kind, 'work');
  assert.ok((await board.addPlan('human:olga', 'my house here', { x1: 0, y1: 0, x2: 4, y2: 4 })).ok);
    const hold: Results = new Map([['part', { status: 'done', reason: 'x' }], ['fuelled', { status: 'done', reason: 'x' }], ['root', { status: 'done', reason: 'x' }]]);
  assert.equal((await juno.assign(hold)).kind, 'end');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('help turns and wait turns share one board signature: alternating them without effect still stops after 5', async () => {
  const p = await pair();
  await p.juno.assign(p.hold);
  p.juno.enableIdleWork(true);
  const wait = () => p.juno.waitTurn('waiting', p.hold, 8);
  const help = () => p.juno.helpTurn((p.juno as any).units[0], 'mira', p.hold, 8);
  let models = 0;
  for (let i = 0; i < 11; i++) { // the slow turn is due FREE_PLAY_SLOW_MS after the fifth
    p.clock.t += FREE_PLAY_EVERY_MS;
    const turn = await (i % 2 ? help() : wait());
    if (turn.kind === 'model') { models++; await turn.done?.({ messages: [] }); }
  }
  assert.equal(models, MAX_FREE_NOEFFECT, 'five turns in all, however they alternate');
  fs.rmSync(p.dir, { recursive: true, force: true });
});
