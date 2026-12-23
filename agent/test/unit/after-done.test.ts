// Unit: after every goal is done, a stay-mode agent keeps playing: free-play turns by one mechanism (cadence, stop after 5 without effect, resume on a change).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { runCharter, type LatchState } from '../../src/driver.ts';
import { readResume, ResumeKeeper } from '../../src/resume.ts';
import type { Charter } from '../../src/goals.ts';
import { FREE_PLAY_EVERY_MS, FREE_PLAY_SLOW_MS, MAX_FREE_NOEFFECT, Team, afterDonePrompt } from '../../src/team.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'after-done-'));
const fuel = { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } as const;
const charter: Charter = { name: 'one', version: 1, text: 'Keep a drill fuelled.', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [{ id: 'part', title: 'Part', kind: 'milestone', children: [{ id: 'fuel', title: 'A drill with coal', kind: 'task', check: fuel }] }] }] };
const OK = { kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [] } as any;
const world = () => {
  const memory = new Memory(), state = { tick: 100 };
  const drill = (coal: number) => memory.remember('at', 'd0', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 10, y: 1 }, fuel: coal ? [{ name: 'coal', count: coal }] : [], status: 'working' }, { tick: state.tick, wall: 0 });
  drill(5);
  return { memory, state, drill };
};
const isStand = (p: string) => /Every goal of the charter holds: all goals are done/.test(p);

/** One run: sleep(n) is called between polls; hook may change the world; the run ends by abort after maxSleeps. */
async function run(o: { hook?: (n: number, w: ReturnType<typeof world>) => void; chat?: () => boolean; maxSleeps?: number; team?: (board: Board, clock: { t: number }) => Team; helpEveryMs?: number; stay?: boolean; onTurn?: (goal: string, w: ReturnType<typeof world>) => void; seed?: LatchState; latches?: LatchState[]; failStand?: boolean; orders?: () => string[] }) {
  const dir = tmp(), w = world(), board = new Board(dir), clock = { t: 1_000_000 };
  const spans: SpanRecord[] = [], said: string[] = [], prompts: string[] = [], ctl = new AbortController();
  let sleeps = 0;
  const out = await runCharter({
    agent: 'juno', charter, memory: w.memory, events: [], tracer: createTracer({ sink: (r) => spans.push(r) }), clock: { tick: async () => w.state.tick }, signal: ctl.signal,
    ...(o.team ? { team: o.team(board, clock) } : {}),
    ...(o.orders ? { orders: async () => o.orders!() } : {}),
    ...(o.seed ? { seed: o.seed } : {}), onLatch: (s: LatchState) => { o.latches?.push(s); },
    ...(o.stay === false ? {} : { stay: { chatWaiting: async () => o.chat?.() ?? false, waitMs: 0, ...(o.helpEveryMs !== undefined ? { helpEveryMs: o.helpEveryMs } : {}), say: async (l: string) => { said.push(l); } } }),
    sleep: async () => { clock.t += 5000; sleeps++; o.hook?.(sleeps, w); if (sleeps >= (o.maxSleeps ?? 40)) ctl.abort(); },
    runOne: async (goal) => { prompts.push(goal); o.onTurn?.(goal, w); return o.failStand && isStand(goal) ? ({ kind: 'stopped', reason: 'model_down', detail: 'overloaded', steps: 0, costUsd: 0, messages: [] } as any) : OK; },
  });
  fs.rmSync(dir, { recursive: true, force: true });
  return { out, spans, said, prompts, clock };
}
const frees = (r: { spans: SpanRecord[] }) => r.spans.filter((s) => s.name === 'free_play');

test('every goal done in stay mode, no team: one chat line, free-play turns by name, and 5 turns without effect stop them', async () => {
  const r = await run({ helpEveryMs: 0 });
  const turns = r.prompts.filter(isStand);
  assert.equal(turns.length, MAX_FREE_NOEFFECT, 'five turns, then none until something changes');
  assert.equal(r.said.filter((l) => /All planned work is done: I keep improving the base; tell me if you want something else/.test(l)).length, 1);
  assert.deepEqual(frees(r).map((s) => s.attributes['swarm.free_play_streak']), [0, 1, 2, 3, 4]);
  assert.ok(frees(r).every((s) => s.attributes['swarm.free_play_state'] === 'after_done'));
  assert.equal(frees(r)[0]!.attributes['swarm.free_play_changed'], true);
  assert.equal(frees(r)[1]!.attributes['swarm.free_play_changed'], false);
  assert.match(turns[0]!, /A drill with coal|burner-mining-drill/, 'what stands');
  assert.match(turns[0]!, /keep research going/);
  assert.ok(r.spans.some((s) => s.name === 'team_wait' && /exhausted/.test(String(s.attributes['swarm.team_wait_reason']))));
});

test('a new NOW order wakes an agent standing by and gets one turn at once, long before the next free-play turn', async () => {
  let orders: string[] = [];
  const r = await run({ helpEveryMs: 3_600_000, maxSleeps: 12, orders: () => orders, hook: (n) => { if (n === 3) orders = ['NOW juno: move the iron belt']; } });
  assert.equal(r.prompts.filter((p) => /Your task now is this order[^\n]*move the iron belt/.test(p)).length, 1);
});

test('without --stay (evaluation) the run ends as before: complete, no free play, no chat line', async () => {
  const r = await run({ stay: false });
  assert.equal(r.out.outcome, 'complete');
  assert.equal(r.prompts.filter(isStand).length, 0);
  assert.equal(r.said.length, 0);
  assert.equal(frees(r).length, 0);
});

test('a chat line gives the turns back: five more, the first one answers the chat', async () => {
  let chat = false;
  const r = await run({ helpEveryMs: 0, chat: () => chat, hook: (n) => { if (n === 12) chat = true; }, onTurn: (g) => { if (/A player said/.test(g)) chat = false; } });
  const turns = r.prompts.filter(isStand);
  assert.equal(turns.length, 2 * MAX_FREE_NOEFFECT);
  assert.match(turns[MAX_FREE_NOEFFECT]!, /^A player said something in chat/);
  assert.equal(frees(r)[MAX_FREE_NOEFFECT]!.attributes['swarm.free_play_streak'], 0);
  assert.equal(frees(r)[MAX_FREE_NOEFFECT]!.attributes['swarm.free_play_changed'], true);
});

test('a goal that stops holding is worked first; free play yields to it and comes back with the turns given back', async () => {
  const r = await run({ helpEveryMs: 0, hook: (n, w) => { if (n === 12) w.drill(0); }, onTurn: (g, w) => { if (!isStand(g)) w.drill(5); } });
  const order = r.prompts.map((p) => (isStand(p) ? 'free' : 'goal'));
  const first = order.indexOf('goal');
  assert.ok(first > 0, 'free play came first: ' + order.join(','));
  assert.equal(order.slice(0, first).filter((x) => x === 'free').length, MAX_FREE_NOEFFECT);
  assert.ok(order.slice(first + 1).filter((x) => x === 'free').length === MAX_FREE_NOEFFECT, 'the turns were given back: ' + order.join(','));
});

test('the cadence is one turn per FREE_PLAY_EVERY_MS on the team clock; the first turn comes one cadence after the last goal is done', async () => {
  const r = await run({ team: (board, clock) => new Team({ board, agent: 'juno', charter, now: () => clock.t }), maxSleeps: 80 });
  const turns = r.prompts.filter(isStand).length;
  assert.equal(turns, 4, 'turns at 90, 180, 270 and 360 s');
  // 80 polls of 5 s = 400 s: at most one turn per 90 s
  assert.ok(turns <= Math.floor(400_000 / FREE_PLAY_EVERY_MS) + 1, 'turns ' + turns + ' in 400 s');
  assert.equal(r.said.filter((l) => /^All planned work is done/.test(l)).length, 1, 'juno sorts first among juno and an absent pax');
});

test('only the first-named agent says the done line', async () => {
  const dir = tmp(), board = new Board(dir);
  const mk = (agent: string) => new Team({ board, agent, charter });
  const juno = mk('juno'), pax = mk('pax');
  const [t1] = [await board.ensureTask('part: Part', 'team')];
  await board.claimTask(t1.id, 'juno');
  await board.claimTask((await board.ensureTask('other: Other', 'team')).id, 'pax');
  assert.equal(await juno.speaksFirst(), true);
  assert.equal(await pax.speaksFirst(), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the after-done prompt carries the facts and the rules; chat text reaches it only as the model turn adds it', () => {
  const p = afterDonePrompt({ goalsDone: 51, goalsTotal: 51, standing: ['- burner drill at 1,2'], low: 'the iron chest is low', research: '3 researched; now nothing', board: 'units: part done by pax' });
  for (const re of [/Every goal of the charter holds: all goals are done \(51 of 51\)/, /burner drill at 1,2/, /the iron chest is low/, /3 researched/, /units: part done by pax/, /start the next research when the lab is idle/, /within about 100 tiles of the base's machines/, /Do not walk toward enemy bases/, /help where someone is building or taking down/, /at most one such line per 3 minutes/]) assert.match(p, re);
});

test('slow resume: after the stop, one free-play turn every 10 minutes even when nothing changed', async () => {
  const r = await run({ team: (board, clock) => new Team({ board, agent: 'juno', charter, now: () => clock.t }), maxSleeps: 350 });
  const turns = r.prompts.filter(isStand).length;
  assert.equal(turns, MAX_FREE_NOEFFECT + 2, 'five in the first 450 s, then one at 1050 s and one at 1650 s');
  assert.equal(FREE_PLAY_SLOW_MS, 600_000);
  assert.deepEqual(frees(r).slice(-2).map((s) => s.attributes['swarm.free_play_streak']), [5, 6], 'the streak rule is unchanged: still exhausted');
});

test('a failing model: a stopped turn is no turn without effect, and the retry backs off even with a chat line waiting', async () => {
  const r = await run({ helpEveryMs: 0, chat: () => true, failStand: true, maxSleeps: 30 });
  const calls = r.prompts.filter(isStand).length;
  assert.ok(calls >= 2 && calls <= 3, 'calls in 150 s of waiting: ' + calls + ' (back-off 30 s, 60 s, 120 s)');
  assert.ok(frees(r).every((s) => s.attributes['swarm.free_play_streak'] === 0), 'no failed turn was counted');
  assert.equal(r.said.filter((l) => /My AI is not answering/.test(l)).length, 1);
});

test('the done line is said once per game: not again after a restart in the same game, again in a new game', async () => {
  const dir = tmp(), file = path.join(dir, 'memory.json');
  const first = await run({ helpEveryMs: 0, maxSleeps: 3, latches: [] as LatchState[] });
  assert.equal(first.said.filter((l) => /^All planned work is done/.test(l)).length, 1);
  const latches: LatchState[] = [];
  await run({ helpEveryMs: 0, maxSleeps: 3, latches });
  const last = latches[latches.length - 1]!;
  assert.equal(last.doneSaid, true);
  // the keeper writes it with the game's identity; a restart reads it back only in the same game
  const memory = new Memory();
  const keeper = new ResumeKeeper({ file, identity: 'srv|seed 7', memory, tick: async () => 100, warn: () => {}, latch: last });
  await keeper.stop();
  const same = readResume(file, 'srv|seed 7', 200, new Memory(), () => {});
  const other = readResume(file, 'srv|seed 8', 200, new Memory(), () => {});
  const again = await run({ helpEveryMs: 0, maxSleeps: 3, ...(same?.saved.latch ? { seed: same.saved.latch } : {}) });
  assert.equal(again.said.filter((l) => /^All planned work is done/.test(l)).length, 0, 'same game: not said again');
  assert.equal(other, undefined);
  const fresh = await run({ helpEveryMs: 0, maxSleeps: 3, ...(other ? { seed: (other as any).saved.latch } : {}) });
  assert.equal(fresh.said.filter((l) => /^All planned work is done/.test(l)).length, 1, 'new game: said again');
  fs.rmSync(dir, { recursive: true, force: true });
});
