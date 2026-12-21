// Unit: a team agent whose unit only waits (its goals hold, the rest of the team has not said done) does not stand still in stay mode:
// after 30 s a teammate's request, then free-play turns (state waiting, the one FreePlay mechanism); the waited goal is looked at again every 2 min.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { runCharter, WAIT_RECHECK_MS, WAIT_WORK_AFTER_MS } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { FREE_PLAY_EVERY_MS, FREE_PLAY_SLOW_MS, MAX_FREE_NOEFFECT, Team } from '../../src/team.ts';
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
  fs.rmSync(dir, { recursive: true, force: true });
  return { out, spans, prompts, clock, ticks: () => ticks, setDrill, board };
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
});

test('the wait span is written only while standing: no more waits than polls without a turn', async () => {
  const r = await run({ maxSleeps: 100 });
  const turns = r.prompts.filter(isWaiting).length;
  assert.ok(turns >= 1);
  assert.deepEqual(waits(r).slice(0, 6).map((s) => s.attributes['swarm.team_wait_ms_total']), [5000, 10000, 15000, 20000, 25000, 30000], 'standing time counted from the start of the wait; the 30 s turn follows');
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

test('the waited goal is looked at again every 2 minutes (no model call)', async () => {
  const base = await run({ maxSleeps: 24 }); // 120 s
  const more = await run({ maxSleeps: 48 }); // 240 s
  assert.ok(more.ticks() > base.ticks(), 're-checks keep coming while it waits');
  assert.equal(WAIT_RECHECK_MS, 120_000);
});

test('no stay (evaluation): the same wait as before, no turn, no free_play span, ends stuck at the cap', async () => {
  const r = await run({ stay: false, maxSleeps: 400 });
  assert.equal(r.prompts.length, 0);
  assert.equal(frees(r).length, 0);
  assert.equal(r.spans.filter((s) => s.name === 'team_help').length, 0);
  assert.equal(r.out.outcome, 'stuck');
  assert.equal(waits(r).length, 121, 'one wait span per 5 s up to the 10 minute cap');
});
