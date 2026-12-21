// Unit: a restart gives open goals their look turns back; stay mode does not end on stuck; a look turn covers every stale machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { charterSig, MAX_STUCK_ROUNDS, MAX_LOOK_TURNS, MODEL_DOWN_MAX_MS, STUCK_RETRY_TICKS, runCharter, type LatchState } from '../../src/driver.ts';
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
/** A chat turn that did something besides answering (steps beyond finish_task). */
const ACT = { kind: 'done', steps: 3, costUsd: 0, text: 'ok' } as any;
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
      if (/You are stuck on part of the charter/.test(goal)) { chat = false; turnTicks.pop(); return ACT; }
      if (turnTicks.length > 4 * MAX_STUCK_ROUNDS) ac.abort(new Error('test over')); // the first look turn of the round the chat line asked for
      return OK; // the agent never looks: the drills stay stale
    } });
  assert.equal(out.outcome, 'stopped'); // ended by the signal, never by itself
  assert.equal(said.length, 2, said.join(' | '));
  assert.match(said[0]!, /^Stuck: "Drills with 5 coal" does not hold( \(.*\))?\. I will look again in a few minutes; tell me if you see why\.$/);
  assert.match(said[1]!, /^I stopped retrying Drills with 5 coal on my own after 3 tries; tell me in chat what to do and I look again\.$/);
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
    runOne: async (goal) => { if (/You are stuck on part/.test(goal)) { chat = false; return ACT; } if (++turns > MAX_LOOK_TURNS) ac.abort(new Error('over')); return OK; } });
  assert.equal(out.outcome, 'stopped');
  assert.equal(turns, MAX_LOOK_TURNS + 1); // the second round began without the clock moving
  fs.rmSync(dir, { recursive: true, force: true });
});

const oneWood = (): Charter => ({ name: 'one', version: 1, text: 'x', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) }] }] });
const seen = (n: string) => ({ kind: 'state', is: 'seen_at_least', entity: n, count: 1 }) as const;
/** A build unit (furnace) and an exclusive one (wood in the bag, which waits for the build units). */
const buildAndBag = (): Charter => ({ name: 'bb', version: 1, text: 'x', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
  { id: 'furn', title: 'Furnace part', kind: 'milestone', children: [{ id: 'furnace', title: 'A furnace', kind: 'task', check: seen('stone-furnace') }] },
  { id: 'bag', title: 'Bag part', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) }] }] }] });

test('stay: attempts that run out fail the unit on the board (claims given back), the stuck line is said once, the retry takes the unit back', async () => {
  const dir = tmp(), board = new Board(dir), c = oneWood();
  const said: string[] = [];
  const ac = new AbortController();
  const states: string[] = [];
  let turns = 0, tick = 100, modelAskedForStuckLine = false;
  const out = await runCharter({ agent: 'a1', charter: c, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => tick }, signal: ac.signal, limits: { maxAttempts: 2 },
    team: new Team({ board, agent: 'a1', charter: c }), sleep: async () => { states.push((await board.allTasks('a1'))[0]!.state); tick += 3600; }, stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => false, say: async (l) => { said.push(l); } },
    runOne: async (goal) => { if (/Say exactly/.test(goal)) modelAskedForStuckLine = true; turns++; states.push((await board.allTasks('a1'))[0]!.state); if (turns >= 4) ac.abort(new Error('over')); return OK; } });
  assert.equal(out.outcome, 'stopped');
  assert.equal(said.length, 1);
  assert.match(said[0]!, /Stuck: "Carry 2 wood" does not hold/);
  assert.equal(modelAskedForStuckLine, false);
  // turns 1 and 2 are attempts (claimed); then failed while waiting 5 game minutes (the first sleep); the retry claims it again for turns 3 and 4
  assert.deepEqual(states.slice(0, 2), ['claimed', 'claimed']);
  assert.equal(states[2], 'failed');
  assert.equal(states.at(-1), 'claimed');
  assert.equal(turns, 4);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('two agents: a1 stuck on a build unit fails it, which unblocks a2; a1 retry takes it back only when a2 did not', async () => {
  for (const partnerTakes of [false, true]) {
    const dir = tmp(), board = new Board(dir), c = buildAndBag();
    const a = new Team({ board, agent: 'a1', charter: c }), b = new Team({ board, agent: 'a2', charter: c });
    const ta = await a.assign(new Map());
    assert.equal(ta.kind === 'work' && ta.unit.id, 'furn');
    assert.notEqual((await b.assign(new Map())).kind, 'work', 'bag waits while the build unit is held');
    await a.fail((ta as any).unit, 'furnace: attempts ran out');
    const tb = await b.assign(new Map());
    assert.equal(tb.kind === 'work' && tb.unit.id, 'bag', 'a1 failing its build unit unblocks a2');
    if (partnerTakes) assert.deepEqual(await b.retryFailed(['furn'], false), ['furn']); // a2 has nothing else and takes it over
    assert.deepEqual(await a.retryFailed(['furn'], true), partnerTakes ? [] : ['furn']);
    const t = (await board.allTasks('a1')).find((x) => /furn/.test(x.goal))!;
    assert.equal(t.state, 'claimed');
    assert.equal(t.agent, partnerTakes ? 'a2' : 'a1');
    const next = await a.assign(new Map());
    assert.equal(next.kind, partnerTakes ? 'help' : 'work');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stay: the stuck line is said directly, never through a model turn; a human line that arrived before is still offered to the next real model turn', async () => {
  const dir = tmp(), c = charterOf(2), w = world(2);
  const said: string[] = [];
  const prompts: string[] = [];
  let chat = true, chatAtFirstModelTurnAfterSay: boolean | undefined;
  const ac = new AbortController();
  await runCharter({ ...base(c, w, new Board(dir)), signal: ac.signal, seed: seedOf(c, { attempts: 0, lookTurns: 0 }),
    stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => chat, say: async (l) => { said.push(l); } },
    runOne: async (goal) => {
      prompts.push(goal);
      if (/stuck on part/.test(goal)) { chatAtFirstModelTurnAfterSay = chat; chat = false; ac.abort(new Error('over')); }
      return OK;
    } });
  assert.equal(said.length, 1);
  assert.equal(prompts.filter((p) => /Say exactly|chat tool/.test(p)).length, 0);
  assert.equal(chatAtFirstModelTurnAfterSay, true, 'the human line was still waiting for the model turn that answers chat');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stay: a partner posting every 10 s does not keep this agent retrying: 3 rounds, then nothing', async () => {
  const dir = tmp(), c = charterOf(2), w = world(2), board = new Board(dir);
  const said: string[] = [];
  let goalTurns = 0, sleeps = 0;
  const ac = new AbortController();
  const out = await runCharter({ ...base(c, w, board), signal: ac.signal, seed: seedOf(c, { attempts: 0, lookTurns: 0 }),
    sleep: async () => { w.state.tick += 600; await board.message('a2', 'all', `still here ${++sleeps}`); if (sleeps > 300) ac.abort(new Error('50 game minutes over')); },
    stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => false, say: async (l) => { said.push(l); } },
    runOne: async () => { goalTurns++; return OK; } });
  assert.equal(out.outcome, 'stopped');
  assert.equal(goalTurns, MAX_STUCK_ROUNDS * MAX_LOOK_TURNS);
  assert.equal(said.length, 2); // stuck, stopped retrying
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stay: a partner message is an early retry at most once per 2 game minutes', async () => {
  const dir = tmp(), c = charterOf(2), w = world(2), board = new Board(dir);
  const starts: number[] = [];
  let sleeps = 0, goalTurns = 0;
  const ac = new AbortController();
  await runCharter({ ...base(c, w, board), signal: ac.signal, seed: seedOf(c, { attempts: 0, lookTurns: 0 }),
    sleep: async () => { w.state.tick += 600; await board.message('a2', 'all', `m ${++sleeps}`); },
    stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => false, say: async () => {} },
    runOne: async () => { if (goalTurns++ % MAX_LOOK_TURNS === 0) starts.push(w.state.tick); if (goalTurns > 2 * MAX_LOOK_TURNS) ac.abort(new Error('over')); return OK; } });
  assert.ok(starts.length >= 3);
  assert.ok(starts[2]! - starts[1]! >= 7200, `rounds 2 and 3 began ${starts[2]! - starts[1]!} ticks apart`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stay: after a human asks again and 3 more rounds fail, the stopped-retrying line is said again (once per stop)', async () => {
  const dir = tmp(), c = charterOf(2), w = world(2);
  const said: string[] = [];
  let chat = false, asked = 0;
  const ac = new AbortController();
  await runCharter({ ...base(c, w, new Board(dir)), signal: ac.signal, seed: seedOf(c, { attempts: 0, lookTurns: 0 }),
    sleep: async () => { w.state.tick += 3600; if (said.filter((l) => /stopped retrying/.test(l)).length >= 2) ac.abort(new Error('over')); },
    stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => chat, say: async (l) => { said.push(l); if (/stopped retrying/.test(l) && !asked++) chat = true; } },
    runOne: async (goal) => { if (/stuck on part/.test(goal)) { chat = false; return ACT; } return OK; } });
  assert.equal(said.filter((l) => /stopped retrying/.test(l)).length, 2);
  assert.equal(said.filter((l) => /^Stuck: /.test(l)).length, 1, 'the first line is not repeated');
  fs.rmSync(dir, { recursive: true, force: true });
});

const modelErr = (detail = 'overloaded: try later', reason = 'model_error'): any => ({ kind: 'stopped', reason, detail, steps: 1, costUsd: 0, messages: [] });
test('stay: a model that fails 3 times and then answers does not end the run; two chat lines, upkeep ran, the attempt was not used', async () => {
  const dir = tmp(), c = charterOf(1), w = world(1);
  const said: string[] = [];
  let calls = 0, upkeepSteps = 0;
  const ac = new AbortController();
  const out = await runCharter({ ...base(c, w, new Board(dir)), signal: ac.signal, seed: seedOf(c, { attempts: 0, lookTurns: 0 }),
    upkeep: { step: async () => { upkeepSteps++; return undefined; } } as any,
    stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => false, say: async (l) => { said.push(l); } },
    runOne: async () => { if (++calls <= 3) return modelErr(calls === 2 ? 'task exceeded 600 s during a model call' : 'overloaded: x', calls === 2 ? 'timeout' : 'model_error'); w.hover(0); ac.abort(new Error('over')); return OK; } });
  assert.equal(out.outcome, 'stopped');
  assert.equal(out.stopReason, 'interrupted', 'ended by the signal, not by the model errors');
  assert.equal(calls, 4);
  assert.equal(said.length, 2, said.join(' | '));
  assert.equal(said[0], 'My AI is not answering, I keep the base fuelled and try again.');
  assert.match(said[1]!, /^My AI answers again, back to work\.$/);
  assert.ok(upkeepSteps >= (30 + 60 + 120) / 5, `upkeep ran during the waits (${upkeepSteps})`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stay: a model that fails for 15 minutes ends the run as today (boundary: not before the 15 minutes are used up)', async () => {
  const dir = tmp(), c = charterOf(1), w = world(1);
  const said: string[] = [];
  let calls = 0, slept = 0;
  const out = await runCharter({ ...base(c, w, new Board(dir)), seed: seedOf(c, { attempts: 0, lookTurns: 0 }),
    sleep: async () => { slept += 5000; },
    stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => false, say: async (l) => { said.push(l); } },
    runOne: async () => { calls++; return modelErr(); } });
  assert.equal(out.outcome, 'stopped');
  assert.equal(out.stopReason, 'model_error');
  assert.equal(said.length, 1);
  assert.ok(slept >= MODEL_DOWN_MAX_MS && slept < MODEL_DOWN_MAX_MS + 120_000, `waited ${slept} ms`);
  assert.equal(calls, 10);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stay: errors that no wait cures, a budget stop and a whole-task timeout still end the run at once', async () => {
  for (const [reason, detail] of [['model_error', 'auth: bad key'], ['model_error', 'billing: no credit'], ['model_error', 'bad_request: x'], ['budget', 'cap reached'], ['timeout', 'task exceeded 600 s'], ['timeout', 'tool look_at did not finish in time'], ['refusal', 'x']] as const) {
    const dir = tmp(), c = charterOf(1), w = world(1);
    let calls = 0;
    const out = await runCharter({ ...base(c, w, new Board(dir)), seed: seedOf(c, { attempts: 0, lookTurns: 0 }), stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => false, say: async () => {} },
      runOne: async () => { calls++; return modelErr(detail, reason); } });
    assert.equal(out.outcome, 'stopped', `${reason} ${detail}`);
    assert.equal(calls, 1, `${reason} ${detail}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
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


test('stay: a chat line 10 s after an early retry is answered on the next poll, not after the 2-minute limit', async () => {
  const dir = tmp(), c = charterOf(2), w = world(2), board = new Board(dir);
  let chat = false, sleeps = 0, goalTurns = 0, earlyAt = -1, setAt = -1, answeredAt = -1;
  const ac = new AbortController();
  await runCharter({ ...base(c, w, board), signal: ac.signal, seed: seedOf(c, { attempts: 0, lookTurns: 0 }),
    sleep: async () => {
      w.state.tick += 600; sleeps++;
      if (sleeps === 1) await board.message('a2', 'all', 'hello'); // the early retry
      if (goalTurns >= 2 * MAX_LOOK_TURNS && setAt < 0) { setAt = w.state.tick; chat = true; } // 10 s into the wait that follows it
    },
    stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => chat, say: async () => {} },
    runOne: async (goal) => {
      if (/stuck on part/.test(goal)) { answeredAt = w.state.tick; chat = false; ac.abort(new Error('over')); return OK; }
      if (++goalTurns === MAX_LOOK_TURNS + 1) earlyAt = w.state.tick;
      return OK;
    } });
  assert.ok(earlyAt > 0 && setAt > earlyAt && setAt - earlyAt < 7200, `the line came ${setAt - earlyAt} ticks after the early retry`);
  assert.ok(answeredAt >= setAt && answeredAt - setAt <= 600, `answered ${answeredAt - setAt} ticks after the line`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stay: five chat lines 20 s apart are each answered; chat turns are not rounds and spend no look turns', async () => {
  const dir = tmp(), c = charterOf(2), w = world(2);
  let chat = false, chats = 0, goalTurns = 0, setN = 0;
  const said: string[] = [];
  const ac = new AbortController();
  await runCharter({ ...base(c, w, new Board(dir)), signal: ac.signal, seed: seedOf(c, { attempts: 0, lookTurns: 0 }),
    sleep: async () => { w.state.tick += 1200; if (!chat && setN < 5) { setN++; chat = true; } if (chats === 5) ac.abort(new Error('over')); },
    stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => chat, say: async (l) => { said.push(l); } },
    runOne: async (goal) => { if (/stuck on part/.test(goal)) { chats++; chat = false; return OK; } goalTurns++; return OK; } });
  assert.equal(chats, 5);
  assert.equal(goalTurns, MAX_LOOK_TURNS, 'only the first round: no chat line started another one, and none spent a look turn');
  assert.equal(said.length, 1, 'the stuck line once');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stay: board events after the agent retired are rounds that do not give the rounds back: the stop is said once', async () => {
  const dir = tmp(), c = charterOf(2), w = world(2), board = new Board(dir);
  let sleeps = 0;
  const said: string[] = [];
  const ac = new AbortController();
  await runCharter({ ...base(c, w, board), signal: ac.signal, seed: seedOf(c, { attempts: 0, lookTurns: 0 }),
    sleep: async () => {
      w.state.tick += 3600; sleeps++;
      if (said.some((l) => /stopped retrying/.test(l)) && sleeps % 5 === 0) await board.request('a2', `help ${sleeps}`);
      if (sleeps > 100) ac.abort(new Error('over'));
    },
    stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => false, say: async (l) => { said.push(l); } },
    runOne: async () => OK });
  assert.equal(said.filter((l) => /stopped retrying/.test(l)).length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

const oneHopeless = (): Charter => ({ name: 'one-hopeless', version: 1, text: 'x', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
  { id: 'furn', title: 'Furnace part', kind: 'milestone', children: [{ id: 'furnace', title: 'A furnace', kind: 'task', check: seen('stone-furnace') }] }] }] });
test('stay: two agents on one board, a unit that can never be done: model calls are bounded over one hour (and none in the second half)', async () => {
  const dir = tmp(), board = new Board(dir), c = oneHopeless();
  const state = { tick: 100 };
  const calls: Record<string, number[]> = { a1: [], a2: [] };
  const ac = new AbortController();
  const hour = 3600 * 60;
  const run = (agent: string) => runCharter({ agent, charter: c, memory: new Memory(), events: [] as any[], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => state.tick }, signal: ac.signal,
    team: new Team({ board, agent, charter: c, memory: new Memory() }),
    sleep: async () => { await new Promise((r) => setImmediate(r)); if (agent === 'a1') state.tick += 300; if (state.tick > 100 + hour) ac.abort(new Error('one hour')); },
    stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => false, say: async () => {} },
    runOne: async () => { calls[agent]!.push(state.tick); return OK; } });
  await Promise.all([run('a1'), run('a2')]);
  const all = [...calls.a1!, ...calls.a2!];  assert.ok(state.tick > 100 + hour, 'an hour of fake time passed');
  assert.ok(all.length <= 20, `${all.length} model calls in an hour (a1 ${calls.a1!.length}, a2 ${calls.a2!.length})`);
  assert.equal(all.filter((t) => t > 100 + hour / 2).length, 0, 'the second half hour has no model call');
  fs.rmSync(dir, { recursive: true, force: true });
});
