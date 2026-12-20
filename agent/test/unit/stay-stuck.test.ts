// Unit: a restart gives open goals their look turns back; stay mode does not end on stuck; a look turn covers every stale machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { charterSig, MAX_STUCK_ROUNDS, MAX_LOOK_TURNS, STUCK_RETRY_TICKS, runCharter, type LatchState } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { Team } from '../../src/team.ts';
import { createTracer } from '../../src/trace.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'stay-'));
const inv = (n: string, c: number) => ({ kind: 'state', is: 'inventory_at_least', item: n, count: c }) as const;
const fuelOf = (n: number) => ({ kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: n }) as const;
const charterOf = (n: number): Charter => ({ name: 'reserve', version: 1, text: 'Keep a reserve.', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
  { id: 'run', title: 'Reserve', kind: 'milestone', children: [
    { id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) },
    { id: 'fuel', title: 'Drills with 5 coal', kind: 'task', check: fuelOf(n) },
  ] }] }] });
const OK = { kind: 'done', steps: 1, costUsd: 0, text: 'ok' } as any;
/** A game where wood is carried (a done goal of the seed) and n drills were looked at long ago. */
function world(n: number) {
  const memory = new Memory();
  const state = { tick: 100 };
  const hover = (i: number, coal = 5) => memory.remember('at', 'd' + i, { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 10 + i * 3, y: 1 }, fuel: [{ name: 'coal', count: coal }], status: 'working' }, { tick: state.tick, wall: 0 });
  for (let i = 0; i < n; i++) hover(i);
  state.tick = 20100; // every look is stale now, as after a restart
  return { memory, state, hover };
}
const seedOf = (c: Charter, fuel: { attempts: number; lookTurns: number }): LatchState => ({ charter: c.name, version: c.version, sig: charterSig(c), goals: { wood: { done: true, reason: 'x', tick: 5, attempts: 0, lookTurns: 0 }, fuel: { done: true, reason: 'x', tick: 6, ...fuel } } });
const base = (c: Charter, w: ReturnType<typeof world>, board: Board) => ({ agent: 'a1', charter: c, memory: w.memory, events: [] as any[], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => w.state.tick }, team: new Team({ board, agent: 'a1', charter: c, memory: w.memory }), sleep: async () => {} });

test('resume: a seed with look turns at the limit and stale looks takes a look turn instead of ending', async () => {
  const dir = tmp(), c = charterOf(2), w = world(2);
  const prompts: string[] = [];
  const out = await runCharter({ ...base(c, w, new Board(dir)), seed: seedOf(c, { attempts: 3, lookTurns: MAX_LOOK_TURNS }),
    runOne: async (goal) => { prompts.push(goal); w.hover(0); w.hover(1); return OK; } });
  assert.equal(out.outcome, 'complete', out.detail);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /Look at these with look_at/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('resume: without the fix-up the same seed would have ended at once; a goal done before the restart stays done', async () => {
  const dir = tmp(), c = charterOf(1), w = world(1);
  let turns = 0;
  await runCharter({ ...base(c, w, new Board(dir)), seed: seedOf(c, { attempts: 0, lookTurns: MAX_LOOK_TURNS }), runOne: async () => { turns++; w.hover(0); return OK; } });
  assert.equal(turns, 1); // wood (done in the seed) was not worked again: only the look turn of fuel
  fs.rmSync(dir, { recursive: true, force: true });
});

test('resume: attempts left after a restart are at least 2 (boundaries: saved 3 and 2 of 3, 1 of 3 stays 1)', async () => {
  for (const [saved, ran] of [[3, 2], [2, 2], [1, 2], [0, 3]] as const) {
    const c = charterOf(1), w = world(1);
    let turns = 0;
    const out = await runCharter({ agent: 'a1', charter: { ...c, goals: [{ id: 'root', title: 'R', kind: 'task', check: inv('wood', 99) }] }, memory: w.memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => w.state.tick }, sleep: async () => {}, limits: { maxAttempts: 3 },
      seed: { charter: c.name, version: 1, sig: charterSig({ goals: [{ id: 'root', title: 'R', kind: 'task', check: inv('wood', 99) }] }), goals: { root: { done: false, reason: '', tick: 0, attempts: saved, lookTurns: 4 } } },
      runOne: async () => { turns++; return OK; } });
    assert.equal(out.outcome, 'stuck');
    assert.equal(turns, ran === 3 ? 3 : 2, `saved ${saved}`);
  }
});

test('stay: a stuck unit says one chat line and one board line, keeps running, retries after 5 game minutes and on a chat line, and stops retrying after 3 rounds', async () => {
  const dir = tmp(), c = charterOf(2), w = world(2), board = new Board(dir);
  const said: string[] = [];
  const turnTicks: number[] = [];
  const prompts: string[] = [];
  let chat = false, upkeepSteps = 0;
  const ac = new AbortController();
  const out = await runCharter({ ...base(c, w, board), signal: ac.signal, seed: seedOf(c, { attempts: 0, lookTurns: 0 }),
    sleep: async () => { w.state.tick += 3600; },
    upkeep: { step: async () => { upkeepSteps++; return undefined; } } as any,
    stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => chat, say: async (l) => { said.push(l); if (/stopped retrying/.test(l)) chat = true; } },
    runOne: async (goal) => {
      prompts.push(goal); turnTicks.push(w.state.tick);
      if (/You are stuck on part of the charter/.test(goal)) { chat = false; turnTicks.pop(); return OK; }
      if (turnTicks.length > 4 * MAX_STUCK_ROUNDS) ac.abort(new Error('test over')); // the first look turn of the round the chat line asked for
      return OK; // the agent never looks: the drills stay stale
    } });
  assert.equal(out.outcome, 'stopped'); // ended by the signal, never by itself
  assert.equal(said.length, 2, said.join(' | '));
  assert.match(said[0]!, /^a1: I am stuck on Drills with 5 coal \(.*\), looking again in a few minutes\.$/);
  assert.match(said[1]!, /^a1: I stopped retrying Drills with 5 coal on my own after 3 rounds/);
  assert.ok(said[0]!.length < 250);
  const msgs = (await board.list('kit')).messages.filter((m) => m.from === 'a1');
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0]!.text, said[0]);
  assert.ok(upkeepSteps > 3, 'upkeep ran while waiting');
  // rounds of MAX_LOOK_TURNS turns; between two rounds at least 5 game minutes and no model call
  for (let r = 1; r < MAX_STUCK_ROUNDS; r++) assert.ok(turnTicks[r * MAX_LOOK_TURNS]! - turnTicks[r * MAX_LOOK_TURNS - 1]! >= STUCK_RETRY_TICKS, `round ${r + 1} started too early`);
  assert.equal(prompts.filter((p) => /Your goal now/.test(p)).length, 4 * MAX_STUCK_ROUNDS + 1, 'no look turn between the last round and the chat line');
  assert.equal(prompts.filter((p) => /You are stuck on part/.test(p)).length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stay: an addressed chat line retries at once, before the 5 minutes are over', async () => {
  const dir = tmp(), c = charterOf(2), w = world(2);
  let chat = false, turns = 0;
  const ac = new AbortController();
  const out = await runCharter({ ...base(c, w, new Board(dir)), signal: ac.signal, seed: seedOf(c, { attempts: 0, lookTurns: 0 }),
    stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => chat, say: async () => { chat = true; } },
    runOne: async (goal) => { if (/You are stuck on part/.test(goal)) { chat = false; return OK; } if (++turns > MAX_LOOK_TURNS) ac.abort(new Error('over')); return OK; } });
  assert.equal(out.outcome, 'stopped');
  assert.equal(turns, MAX_LOOK_TURNS + 1); // the second round began without the clock moving
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stay: attempts that run out on an open goal do not fail the unit or end the run', async () => {
  const dir = tmp(), board = new Board(dir);
  const c: Charter = { name: 'one', version: 1, text: 'x', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) }] }] };
  const said: string[] = [];
  const ac = new AbortController();
  let turns = 0;
  const out = await runCharter({ agent: 'a1', charter: c, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 }, signal: ac.signal, limits: { maxAttempts: 2 },
    team: new Team({ board, agent: 'a1', charter: c }), sleep: async () => {}, stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => turns >= 2, say: async (l) => { said.push(l); } },
    runOne: async (goal) => { if (/stuck on part/.test(goal)) { ac.abort(new Error('over')); } else turns++; return OK; } });
  assert.equal(out.outcome, 'stopped');
  assert.equal(said.length, 1);
  assert.match(said[0]!, /I am stuck on Carry 2 wood/);
  assert.equal((await board.allTasks('a1')).some((t) => t.state === 'failed'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a look turn for a goal naming several stale machines is not used up by looking at some: all six get looked at', async () => {
  const dir = tmp(), c = charterOf(6), w = world(6);
  const prompts: string[] = [];
  let next = 0;
  const out = await runCharter({ ...base(c, w, new Board(dir)), seed: seedOf(c, { attempts: 0, lookTurns: 0 }),
    runOne: async (goal) => { prompts.push(goal); w.hover(next++); return OK; } }); // one look per turn
  assert.equal(out.outcome, 'complete', out.detail);
  assert.equal(prompts.length, 6); // more turns than MAX_LOOK_TURNS: the ones that made progress were not counted
  const lookLine = (p: string) => p.split('\n').find((l) => l.startsWith('Look at these'))!;
  for (let i = 0; i < 6; i++) assert.match(lookLine(prompts[0]!), new RegExp(`burner-mining-drill at ${10 + i * 3}, `)); // the first turn names all six
  assert.doesNotMatch(lookLine(prompts[5]!), /at 10, /); // the last names only what is left
  fs.rmSync(dir, { recursive: true, force: true });
});
