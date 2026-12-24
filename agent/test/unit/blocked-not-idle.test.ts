// Unit: a blocked or failed unit never makes the agent sit. It is released on the board with the reason, the agent does other work at once,
// and takes the unit back when its condition may have changed (research, bag, board) or after 2, 5, then every 10 game minutes.
import { memDir } from './mem-disk.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { MAX_TEAM_WAIT_MS, RETRY_TICKS, runCharter } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { Team } from '../../src/team.ts';
import { createTracer } from '../../src/trace.ts';

const tmp = () => memDir('park-');
const seen = (n: string) => ({ kind: 'state', is: 'seen_at_least', entity: n, count: 1 }) as const;
const inv = (n: string, c: number) => ({ kind: 'state', is: 'inventory_at_least', item: n, count: c }) as const;
const oneWood = (): Charter => ({ name: 'one', version: 1, text: 'x', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) }] }] });
/** Two build units: both open to anyone at once. */
const twoBuild = (): Charter => ({ name: 'tb', version: 1, text: 'x', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
  { id: 'a', title: 'Part A', kind: 'milestone', children: [{ id: 'ga', title: 'Furnace A', kind: 'task', check: seen('stone-furnace') }] },
  { id: 'b', title: 'Part B', kind: 'milestone', children: [{ id: 'gb', title: 'Chest B', kind: 'task', check: seen('wooden-chest') }] }] }] });
const OK = { kind: 'done', steps: 1, costUsd: 0, text: 'ok', problem: false, messages: [] } as any;
const BLOCKED = (reason: string) => ({ kind: 'done', steps: 1, costUsd: 0, text: reason, problem: true, messages: [], claim: { status: 'blocked', reason } }) as any;
const REASON = 'electric-mining-drill needs the research automation first';
const goalOf = (p: string) => /Your goal now: (.*)/.exec(p)?.[1];

function rig(c: Charter, o: { agent?: string; board?: Board; step?: number } = {}) {
  const dir = tmp(), board = o.board ?? new Board(dir), memory = new Memory();
  const state = { tick: 100, sleeps: [] as number[], slept: 0 };
  const spans: any[] = [];
  const said: string[] = [];
  const ac = new AbortController();
  const agent = o.agent ?? 'a1';
  const base = { agent, charter: c, memory, events: [] as any[], tracer: createTracer({ sink: (r) => spans.push(r) }), clock: { tick: async () => state.tick }, signal: ac.signal,
    team: new Team({ board, agent, charter: c, memory }),
    sleep: async (ms: number) => { state.sleeps.push(ms); state.slept++; state.tick += o.step ?? 300; },
    stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => false, say: async (l: string) => { said.push(l); } } };
  return { dir, board, memory, state, spans, said, ac, base, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('blocked with another unit open: the next model call is for that unit, with no wait between, and the board says why', async () => {
  const r = rig(twoBuild());
  const prompts: string[] = [];
  let sleepsAtSecond = -1, modelCalls = 0;
  const out = await runCharter({ ...r.base, runOne: async (p: string) => {
    modelCalls++; prompts.push(p);
    if (prompts.length === 1) return BLOCKED(REASON);
    sleepsAtSecond = r.state.slept; r.ac.abort(new Error('over')); return OK;
  } });
  assert.equal(out.outcome, 'stopped');
  assert.equal(goalOf(prompts[0]!), 'Furnace A');
  assert.equal(goalOf(prompts[1]!), 'Chest B', 'the agent went on to the other unit');
  assert.equal(sleepsAtSecond, 0, 'no wait between the blocked unit and the next job');
  assert.equal(modelCalls, 2, 'one model call per job; choosing the next job made none');
  assert.equal(r.spans.filter((s) => s.name === 'stuck_wait').length, 0);
  const t = (await r.board.allTasks('a1')).find((x) => /^a:/.test(x.goal))!;
  assert.equal(t.state, 'failed');
  assert.match(t.reason ?? '', /research automation/, 'the reason is on the board for the teammate');
  assert.equal(r.said.filter((l) => /^Stuck: /.test(l)).length, 0, 'it goes on to other work: the board entry says why, no chat line');
  assert.equal(r.spans.filter((s) => s.name === 'team_park').length, 1);
  r.done();
});

test('a turn that served a player and ended as blocked leaves the goal open: the same goal is next, nothing is set aside', async () => {
  const r = rig(twoBuild());
  const prompts: string[] = [];
  let served = 0;
  await runCharter({ ...r.base, stay: { ...r.base.stay, served: () => served }, runOne: async (p: string) => {
    prompts.push(p);
    if (prompts.length === 1) { served++; return BLOCKED('Priority removal done: the marked chest is picked up'); }
    r.ac.abort(new Error('over')); return OK;
  } });
  assert.equal(goalOf(prompts[1]!), 'Furnace A');
  assert.match(prompts[1]!, /went to a player's request/);
  assert.equal(r.spans.filter((s) => s.name === 'team_park').length, 0);
  r.done();
});

test('blocked with nothing open and a low fuel: upkeep runs in every wait slice, the slices are at most 30 s, no model call, the wait span says what it waits for', async () => {
  const r = rig(oneWood());
  r.memory.remember('research', 'me', { name: 'automation', progress: 0.4 }, { tick: 100, wall: 0 });
  let upkeepSteps = 0, goalCalls = 0, upkeepAtRetry = -1;
  await runCharter({ ...r.base, upkeep: { step: async () => { upkeepSteps++; return { ran: true, ok: true, line: 'refuelled' }; } } as any,
    runOne: async () => { goalCalls++; if (goalCalls === 1) return BLOCKED(REASON); upkeepAtRetry = upkeepSteps; r.ac.abort(new Error('over')); return OK; } });
  assert.equal(goalCalls, 2);
  assert.ok(upkeepAtRetry >= RETRY_TICKS[0]! / 300, `upkeep ran in each slice (${upkeepAtRetry})`);
  assert.ok(r.state.sleeps.length > 0 && r.state.sleeps.every((ms) => ms <= 30_000), 'every slice is at most 30 s');
  const w = r.spans.find((s) => s.name === 'stuck_wait');
  assert.ok(w, 'the wait is a span');
  assert.match(w.attributes['swarm.wait_reason'], /waiting, nothing else to do: .*research automation/);
  assert.match(w.attributes['swarm.wait_reason'], /research automation at 40%/);
  assert.equal(r.spans.find((s) => s.name === 'team_retry').attributes['swarm.retry_reason'], '2 minutes passed');
  r.done();
});

test('blocked with nothing at all: waits in slices and retries as soon as the research is known to be finished, before the 2 minutes', async () => {
  const r = rig(oneWood());
  const at: number[] = [];
  const base = { ...r.base, sleep: async (ms: number) => { await r.base.sleep(ms); if (r.state.slept === 4) r.memory.remember('technologies', 'me', { current: null, queue: [], researched: ['automation'] }, { tick: r.state.tick, wall: 0 }); } };
  let calls = 0, researchedAt = 0;
  await runCharter({ ...base, runOne: async () => { at.push(r.state.tick); if (++calls === 1) return BLOCKED(REASON); r.ac.abort(new Error('over')); return OK; } });
  researchedAt = 100 + 4 * 300;
  assert.equal(calls, 2);
  assert.ok(at[1]! > researchedAt && at[1]! - at[0]! < RETRY_TICKS[0]!, `retried ${at[1]! - at[0]!} ticks after the block`);
  assert.ok(at[1]! - researchedAt <= RETRY_TICKS[0]! / 4, 'within 30 s of the change');
  assert.match(r.spans.find((s) => s.name === 'team_retry').attributes['swarm.retry_reason'], /changed/);
  r.done();
});

test('the same block again with nothing changed: no tight loop, one try after 2, 5, then every 10 minutes for the whole hour, the stuck line is said once', async () => {
  const r = rig(oneWood());
  const at: number[] = [];
  const base = { ...r.base, sleep: async (ms: number) => { await r.base.sleep(ms); if (r.state.tick > 100 + 60 * 3600) r.ac.abort(new Error('an hour of game time')); } };
  await runCharter({ ...base, runOne: async () => { at.push(r.state.tick); return BLOCKED(REASON); } });
  assert.deepEqual(at.map((t) => (t - at[0]!) / 3600), [0, 2, 7, 17, 27, 37, 47, 57]);
  assert.equal(r.said.filter((l) => /^Stuck: /.test(l)).length, 1);
  r.done();
});

test('the partner holds the only other unit: the blocked unit comes back by the clock, one attempt each, help turns stay coded', async () => {
  const dir = tmp(), board = new Board(dir), c = twoBuild();
  const a2 = new Team({ board, agent: 'a2', charter: c });
  const first = await a2.assign(new Map());
  assert.equal(first.kind === 'work' && first.unit.id, 'a'); // the partner holds A and never finishes
  const r = rig(c, { board });
  const goalAt: number[] = [], helps: string[] = [];
  const sl = async (ms: number) => { await r.base.sleep(ms); if (r.state.tick > 100 + 12 * 3600) r.ac.abort(new Error('12 game minutes')); }; // stay mode never ends on its own wait
  await runCharter({ ...r.base, sleep: sl, runOne: async (p: string) => {
    if (!goalOf(p)) { helps.push(p); return OK; }
    goalAt.push(r.state.tick);
    return BLOCKED(REASON);
  } });
  assert.equal(goalOf('Your goal now: x'), 'x');
  assert.deepEqual(goalAt.map((t) => Math.floor((t - goalAt[0]!) / 3600)), [0, 2, 7]);
  assert.ok(helps.length <= 12, `help turns are capped by their job counts (${helps.length})`);
  assert.equal(r.said.filter((l) => /^Stuck: /.test(l)).length, 1);
  assert.ok(r.spans.some((s) => s.name === 'team_wait' && /blocked: b \(/.test(s.attributes['swarm.team_wait_reason'])), 'the idle wait names the blocked unit');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the partner posting every slice while another unit is held does not bring the blocked unit back sooner', async () => {
  const dir = tmp(), board = new Board(dir), c = twoBuild();
  await new Team({ board, agent: 'a2', charter: c }).assign(new Map());
  const r = rig(c, { board });
  const goalAt: number[] = [];
  const base = { ...r.base, sleep: async (ms: number) => { await r.base.sleep(ms); if (r.state.slept > 2) await board.message('a2', 'all', `m ${r.state.slept}`); } };
  await runCharter({ ...base, runOne: async (p: string) => {
    if (!goalOf(p)) return OK;
    goalAt.push(r.state.tick);
    if (goalAt.length === 5) r.ac.abort(new Error('over'));
    return BLOCKED(REASON);
  } });
  assert.deepEqual(goalAt.map((t) => Math.floor((t - goalAt[0]!) / 3600)), [0, 2, 7, 17, 27]);
  fs.rmSync(dir, { recursive: true, force: true });
});

const POLL = 5000; // the driver's TEAM_POLL_MS
const slicesFor = (ms: number) => Math.ceil(ms / POLL) + 60;

test('stay mode, a parked unit and the partner holding the other unit for over 10 minutes: the run does not end, and the stuck line says it waits', async () => {
  const dir = tmp(), board = new Board(dir), c = twoBuild();
  await new Team({ board, agent: 'a2', charter: c }).assign(new Map());
  const r = rig(c, { board });
  const base = { ...r.base, sleep: async (ms: number) => { await r.base.sleep(ms); if (r.state.slept > slicesFor(MAX_TEAM_WAIT_MS)) r.ac.abort(new Error('over')); } };
  const out = await runCharter({ ...base, runOne: async (p: string) => (goalOf(p) ? BLOCKED(REASON) : OK) });
  assert.equal(out.outcome, 'stopped', `ended as ${out.outcome}`);
  assert.ok(r.state.slept > MAX_TEAM_WAIT_MS / POLL, 'it waited past the cap');
  const lines = r.said.filter((l) => /^Stuck: /.test(l));
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /I will look again in a few minutes/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stay mode, nothing open at all (the partner holds the only unit) for over 10 minutes: the run does not end; without stay it ends stuck', async () => {
  for (const stay of [true, false]) {
    const dir = tmp(), board = new Board(dir), c = oneWood();
    await new Team({ board, agent: 'a2', charter: c }).assign(new Map());
    const r = rig(c, { board });
    const base = { ...r.base, ...(stay ? {} : { stay: undefined }), sleep: async (ms: number) => { await r.base.sleep(ms); if (r.state.slept > slicesFor(MAX_TEAM_WAIT_MS)) r.ac.abort(new Error('over')); } };
    const out = await runCharter({ ...base, runOne: async () => OK });
    assert.equal(out.outcome, stay ? 'stopped' : 'stuck', `stay=${stay} ended as ${out.outcome}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
