// Unit: a blocked goal in team stay mode, on a simulated clock (every wait and every model turn takes game time): what is tried, what the stage does, how many model calls an hour costs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { runCharter, STAGE_HOLD_TICKS, type CharterResult } from '../../src/driver.ts';
import type { Charter, Goal } from '../../src/goals.ts';
import { Team } from '../../src/team.ts';
import { createTracer } from '../../src/trace.ts';

const OK = { kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [] } as any;
const BLOCKED = (reason: string) => ({ ...OK, claim: { status: 'blocked', reason } }) as any;
const MIN = 3600; // game ticks
type Call = { min: number; goal?: string; prompt: string };
type Agent = { calls: Call[]; out?: CharterResult; memory: Memory; spans: any[]; said: string[]; /** The minute the run ended by itself. */ endedMin?: number };
type Turn = (goal: string | undefined, a: { name: string; memory: Memory; tick: number; board: Board }) => any;

/** Plays the charter with these agents for some minutes of simulated time. A model turn takes turnS seconds; the clock moves when every agent waits. */
async function sim(t: { mock: { timers: any; method: any } }, charter: Charter, names: string[], minutes: number, turn: Turn, o: { turnS?: number; /** What each agent knows at the start. */ knows?: (memory: Memory) => void; at?: { min: number; run: (board: Board) => Promise<unknown> } } = {}): Promise<Record<string, Agent>> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'standstill-team-')), start = Date.now();
  let ms = 0, live = names.length, due = o.at;
  const clock = t.mock.method(Date, 'now', () => start + ms);
  const tick = () => 100_000 + Math.round(ms * 60 / 1000);
  const board = new Board(dir), ac = new AbortController();
  let waiting: { at: number; wake: () => void }[] = [];
  const advance = async (): Promise<void> => {
    if (!waiting.length || waiting.length < live) return;
    waiting.sort((a, b) => a.at - b.at);
    const w = waiting.shift()!;
    ms = Math.max(ms, w.at);
    if (due && ms >= due.min * 60_000) { const d = due; due = undefined; await d.run(board); }
    if (ms >= minutes * 60_000) { ac.abort(new Error('time is up')); for (const x of waiting) x.wake(); waiting = []; }
    w.wake();
  };
  const sleep = (d: number) => new Promise<void>((wake) => { waiting.push({ at: ms + Math.max(d, 1), wake }); void advance(); });
  const agents: Record<string, Agent> = {};
  await Promise.all(names.map(async (name) => {
    const memory = new Memory(), a: Agent = agents[name] = { calls: [], memory, spans: [], said: [] };
    o.knows?.(memory);
    a.out = await runCharter({ agent: name, charter, memory, events: [], tracer: createTracer({ sink: (s) => a.spans.push(s) }), clock: { tick: async () => tick() }, signal: ac.signal, sleep,
      team: new Team({ board, agent: name, charter, memory }),
      stay: { chatWaiting: async () => false, say: async (l) => { a.said.push(l); } },
      runOne: async (prompt) => {
        const goal = /Your goal now: (.*)/.exec(prompt)?.[1];
        a.calls.push({ min: ms / 60_000, prompt, ...(goal ? { goal } : {}) });
        await sleep((o.turnS ?? 30) * 1000);
        return turn(goal, { name, memory, tick: tick(), board });
      } });
    if (a.out.stopReason !== 'interrupted') a.endedMin = ms / 60_000;
    live--; void advance();
  }));
  clock.mock.restore();
  fs.rmSync(dir, { recursive: true, force: true });
  return agents;
}
const task = (id: string, title: string, check: Goal['check']): Goal => ({ id, title, kind: 'task', check });
const seen = (entity: string) => ({ kind: 'state', is: 'seen_at_least', entity, count: 1 }) as const;
const part = (id: string, children: Goal[]): Goal => ({ id, title: `${id} part`, kind: 'milestone', children });
const stage = (goals: Goal[], extra: Partial<Charter> = {}): Charter => ({ name: 'stage-one', version: 1, text: 'x', profile: {}, goals, ...extra });
const goalCalls = (a: Agent) => a.calls.filter((c) => c.goal);
const summary = (r: Record<string, Agent>) => Object.entries(r).map(([n, a]) => `${n}: ${a.calls.length} calls, ${goalCalls(a).length} goal turns, ended ${a.endedMin ?? '-'} ${a.out!.outcome}`).join('; ');

const electric = JSON.parse(fs.readFileSync(new URL('../../../charters/electric-start-1.json', import.meta.url), 'utf8')) as Charter;
const power = electric.goals.find((g) => g.id === 'power')!;
const three = part('steam', [task('pump', 'Place a pump', seen('offshore-pump')), task('engine', 'Place an engine', seen('steam-engine')), task('pole', 'Place a pole', seen('small-electric-pole'))]);

for (const names of [['a1'], ['a1', 'a2']]) {
  for (const [what, unit] of [['the power unit of electric-start-1', power], ['a unit of pump, engine and pole', three]] as const) test(`${what}, every turn blocked, ${names.length} agent(s): every goal is tried, then the stage moves on with all of them as duties`, async (t) => {
    const r = await sim(t, stage([unit], { next: 'stage-two' }), names, 60, (goal) => (goal ? BLOCKED(`cannot: ${goal}`) : OK));
    t.diagnostic(summary(r));
    const goals = unit.children!;
    assert.deepEqual(goalCalls(r.a1!).slice(0, goals.length).map((c) => c.goal), goals.map((g) => g.title), 'the other goals of the unit come before a second try');
    const tried = new Map<string, number>(); // title to the minute it was first tried, by anyone
    for (const c of Object.values(r).flatMap(goalCalls)) tried.set(c.goal!, Math.min(c.min, tried.get(c.goal!) ?? Infinity));
    for (const a of Object.values(r)) {
      assert.equal(a.out!.outcome, 'partial', a.out!.detail);
      assert.equal(a.out!.advance, 'stage-two');
      assert.ok(a.endedMin! >= STAGE_HOLD_TICKS / MIN && a.endedMin! < 25, `moved on at ${a.endedMin}`);
      for (const g of goals) assert.ok(tried.get(g.title)! < a.endedMin!, `${g.id} was tried before the stage moved on`);
      assert.ok(a.endedMin! >= Math.max(...tried.values()) + STAGE_HOLD_TICKS / MIN, 'five minutes after the last goal was tried, not after the unit was taken');
      assert.deepEqual(a.memory.keys('duty').sort(), goals.map((g) => g.id).sort());
    }
    // each duty keeps its own reason
    const why = Object.values(r).flatMap((a) => goals.map((g) => a.memory.recall<{ why: string }>('duty', g.id, { tick: 0, wall: 0 })!.value.why));
    for (const g of goals) assert.ok(why.includes(`cannot: ${g.title}`), `${g.id}: ${why.join(' | ')}`);
  });
}

test('a whole charter where every turn is blocked: no goal is tried twice before every goal was tried once, then the stage moves on', async (t) => {
  const r = await sim(t, { ...electric, next: 'stage-two' }, ['a1'], 60, (goal) => (goal ? BLOCKED(`cannot: ${goal}`) : OK));
  t.diagnostic(summary(r));
  const titles = goalCalls(r.a1!).map((c) => c.goal!), all = new Set(titles);
  assert.equal(new Set(titles.slice(0, all.size)).size, all.size, titles.slice(0, all.size).join(' | '));
  assert.equal(r.a1!.out!.outcome, 'partial');
  const leaves = (gs: Goal[]): Goal[] => gs.flatMap((g) => (g.children ? leaves(g.children) : [g]));
  assert.deepEqual(r.a1!.memory.keys('duty').sort(), leaves(electric.goals).map((g) => g.id).sort());
});

const aim = part('feed', [task('aim', 'Aim a drill into a furnace', { kind: 'state', is: 'output_into', entity: 'electric-mining-drill', into: ['stone-furnace'], count: 1 })]);
/** The agent looks at the drill in every turn; it never faces a furnace, and between turns the look ages. */
const looks: Turn = (_goal, a) => { a.memory.remember('at', 'd', { name: 'electric-mining-drill', type: 'mining-drill', position: { x: 5, y: 5 }, status: 'working' } as any, { tick: a.tick, wall: 0 }); return OK; };

test('an output_into goal that never holds gets at most 10 goal turns an hour: a look that ages is no change', async (t) => {
  const r = await sim(t, stage([aim]), ['a1'], 60, looks);
  t.diagnostic(summary(r));
  assert.ok(goalCalls(r.a1!).length <= 10, summary(r));
  assert.ok(goalCalls(r.a1!).some((c) => c.min > 50), 'never given up');
});

test('free turns: a teammate failing, retrying or taking the blocked unit is no news; a new request and a unit done are', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'standstill-news-')), board = new Board(dir), c = stage([aim, three]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const me = new Team({ board, agent: 'a1', charter: c }), mate = new Team({ board, agent: 'a2', charter: c });
  const turn = await mate.assign(new Map());
  assert.ok(turn.kind === 'work');
  const before = [await me.changeSig(), await me.changeSig(false)];
  await mate.fail(turn.unit, 'aim: no');
  assert.deepEqual([await me.changeSig(), await me.changeSig(false)], before, 'failed');
  await mate.retryFailed([turn.unit.id], true);
  assert.deepEqual([await me.changeSig(), await me.changeSig(false)], before, 'tried again');
  await board.request('a2', 'need: 20 iron plates');
  const asked = await me.changeSig(false);
  assert.notEqual(asked, before[1], 'a request');
  await board.complete((await board.allTasks('a2')).find((x) => x.agent === 'a2')!.id, 'a2', 'done', 'holds');
  assert.notEqual(await me.changeSig(false), asked, 'a unit done');
});

test('a request of a teammate gives the slowed free turns back', async (t) => {
  const r = await sim(t, stage([aim]), ['a1', 'a2'], 60, looks, { at: { min: 40, run: (board) => board.request('a3', 'need: 20 iron plates') } });
  const free = (from: number, to: number) => r.a1!.calls.filter((c) => !c.goal && c.min >= from && c.min < to).length;
  assert.ok(free(20, 40) <= 2 && free(40, 50) >= 5, `${free(20, 40)} before, ${free(40, 50)} after`);
});

test('two agents, one impossible goal: under 20 model calls an hour each, the free turns slow to one per 10 minutes', async (t) => {
  const r = await sim(t, stage([aim]), ['a1', 'a2'], 60, looks);
  t.diagnostic(summary(r));
  for (const a of Object.values(r)) {
    assert.ok(a.calls.length < 20, summary(r));
    const late = a.calls.filter((c) => !c.goal && c.min > 20).map((c) => c.min);
    assert.ok(late.length >= 2, 'free turns go on');
    late.slice(1).forEach((m, i) => assert.ok(m - late[i]! > 9.9, `free turns at ${late.map((x) => x.toFixed(1)).join(', ')}`));
  }
});

/** A free turn that crafted something: it had an effect, so the free turns never slow down. */
const CRAFTED = { ...OK, messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'craft', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: '{"ok":true}' }] }] } as any;
const bag = (memory: Memory, tick: number, ...names: string[]) => memory.remember('inventory', 'me', names.map((name) => ({ name, count: 1 })), { tick, wall: 0 });
const wood = part('timber', [task('wood', 'Carry 2 wood', { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 })]);

test('a bag that rotates does not speed up the retries: at most 12 goal turns in minutes 50 to 110', async (t) => {
  let n = 0;
  const r = await sim(t, stage([wood]), ['a1'], 110, (goal, a) => { if (goal) return OK; bag(a.memory, a.tick, ['iron-plate', 'copper-cable', 'stone-furnace', 'iron-gear-wheel'][n++ % 4]!); return CRAFTED; }, { turnS: 20 });
  t.diagnostic(summary(r));
  const late = goalCalls(r.a1!).filter((c) => c.min >= 50 && c.min <= 110);
  assert.ok(n > 40, `the free turns go on: ${n}`);
  assert.ok(late.length >= 5 && late.length <= 12, `${late.length} goal turns: ${late.map((c) => c.min.toFixed(1)).join(', ')}`);
});

test('an item seen for the first time still brings the retry forward, one seen at an earlier failure does not', async (t) => {
  const r = await sim(t, stage([wood]), ['a1'], 60, (goal, a) => {
    if (!goal) { const min = (a.tick - 100_000) / MIN; bag(a.memory, a.tick, ...(min < 22 ? ['iron-plate'] : min < 40 ? ['iron-plate', 'iron-axe'] : ['iron-axe'])); return CRAFTED; }
    return OK;
  }, { turnS: 20 });
  const early = r.a1!.spans.filter((s) => s.name === 'team_retry' && /changed/.test(s.attributes['swarm.retry_reason']));
  assert.equal(early.length, 2, 'the plate and the axe, once each: ' + goalCalls(r.a1!).map((c) => c.min.toFixed(1)).join(', '));
});

test('the reason a teammate failed a unit with reaches the stuck line, the retry prompt and the duty', async (t) => {
  const turn: Turn = (goal, a) => (goal ? BLOCKED(`${a.name} finds no trees`) : OK);
  const r = await sim(t, stage([wood]), ['a1', 'a2'], 30, turn);
  t.diagnostic(summary(r));
  const [first, second] = goalCalls(r.a1!)[0]?.min === 0 ? [r.a1!, r.a2!] : [r.a2!, r.a1!], word = `${first === r.a1! ? 'a1' : 'a2'} finds no trees`;
  assert.match(second.said.join(' | '), new RegExp(`Stuck: "Carry 2 wood" does not hold \\(${word}\\)`));
  assert.match(goalCalls(second)[0]!.prompt, new RegExp(`What the last tries reported: .*"${word}"`));
  const s = await sim(t, stage([wood], { next: 'stage-two' }), ['a1', 'a2'], 30, turn);
  const why = Object.values(s).map((a) => a.memory.recall<{ why: string }>('duty', 'wood', { tick: 0, wall: 0 })!.value.why);
  for (const w of why) assert.match(w, /^a[12] finds no trees$/);
  assert.doesNotMatch(JSON.stringify([r, s].map((x) => Object.values(x).map((a) => [a.said, a.calls]))), /it failed on the board/);
});

test('failReason: the part of the board reason that is about the goal, a reason without ids whole, else nothing', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'standstill-reason-')), board = new Board(dir), c = stage([three]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mate = new Team({ board, agent: 'a2', charter: c }), me = new Team({ board, agent: 'a1', charter: c });
  const turn = await mate.assign(new Map());
  assert.ok(turn.kind === 'work');
  assert.equal((await me.failReason('steam'))('pump'), undefined, 'claimed, not failed');
  await mate.fail(turn.unit, 'pump: no water; none in sight; engine: no pipes');
  const why = await me.failReason('steam');
  assert.deepEqual(['pump', 'engine', 'pole'].map(why), ['no water; none in sight', 'no pipes', undefined]);
  await mate.retryFailed(['steam'], true);
  await mate.fail(turn.unit, 'biters everywhere');
  assert.equal((await me.failReason('steam'))('pole'), 'biters everywhere');
  assert.equal((await me.failReason('nothing'))('pole'), undefined);
});

test('the help prompt lists the open duties of earlier stages', async (t) => {
  const r = await sim(t, stage([three]), ['a1', 'a2'], 5, () => OK, { knows: (m) => m.remember('duty', 'wood', { goal: wood.children![0], stage: 'stage-zero', why: 'no trees here' }, { tick: 0, wall: 0 }) });
  const help = Object.values(r).flatMap((a) => a.calls.filter((c) => /You have no part of your own to take now\. Your partner/.test(c.prompt)));
  assert.ok(help.length > 0, summary(r));
  for (const c of help) assert.match(c.prompt, /Open duties from earlier stages[\s\S]*- Carry 2 wood: counts as done .*Last failure: "no trees here"/);
});
