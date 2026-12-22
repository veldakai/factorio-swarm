// Unit: a wait that only passes time ends and names the open job (filler.ts), and a goal that only waits for research is left (driver.ts).
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { makeWaiter, MAX_WAIT_SECONDS, REFUSED_WAIT_SECONDS, REOFFER_MS, type FillerHands, type Job } from '../../src/filler.ts';
import { runCharter, STARVED_TICKS } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { Board } from '../../src/board.ts';
import { Team } from '../../src/team.ts';
import { waitUntilTool } from '../../src/tools.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';

/** A body with nothing to do, on a fake clock. */
function idle(jobs?: () => Job[]) {
  const st = { t: 1_000_000 };
  const hands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => ({ x: 0, y: 0 }), inventory: async () => [], tech: async () => 'current', changed: () => {},
  } as unknown as FillerHands;
  const waiter = makeWaiter({ memory: new Memory(), hands, tick: async () => 100, now: () => st.t, sleep: async (ms) => { st.t += ms; }, ...(jobs ? { jobs } : {}) });
  return { st, waiter };
}
const turrets: Job = { key: 'unit:first-turrets', job: 'The first turrets', step: 'call finish_task' };

test('a research or seconds wait ends at once and names the job; the same wait again goes through, until the job is offered again', async () => {
  for (const cond of [{ kind: 'research', tech: 'fluid-handling' }, { kind: 'seconds' }] as const) {
    const r = idle(() => [turrets]);
    const first = await r.waiter.wait(cond, 150);
    assert.equal(first.ended, 'open_work');
    assert.equal(first.waited, 0);
    assert.match(first.lines[0], /open work you can do\. Job: The first turrets\. First step: call finish_task/);
    assert.equal((await r.waiter.wait(cond, 150)).waited, REFUSED_WAIT_SECONDS);
    r.st.t += REOFFER_MS;
    assert.equal((await r.waiter.wait(cond, 150)).ended, 'open_work');
  }
});

test('one short wait a minute passes; a second one does not; an items wait is never questioned', async () => {
  const r = idle(() => [turrets]);
  assert.equal((await r.waiter.wait({ kind: 'seconds' }, 15)).waited, 15);
  assert.equal((await r.waiter.wait({ kind: 'seconds' }, 15)).ended, 'open_work');
  assert.equal((await idle(() => [turrets]).waiter.wait({ kind: 'seconds' }, 16)).ended, 'open_work');
  assert.equal((await idle(() => [turrets]).waiter.wait({ kind: 'items', item: 'coal', count: 1, at: 'inventory' }, 20)).ended, 'max');
});

test('a wait under way is cut short when work appears', async () => {
  let t0 = 0;
  const r = idle(() => (r.st.t - t0 >= 20_000 ? [turrets] : []));
  t0 = r.st.t;
  const out = await r.waiter.wait({ kind: 'research', tech: 'fluid-handling' }, 150);
  assert.deepEqual([out.ended, out.waited], ['open_work', 20]);
});

/** One simulated hour of a model that asks for the same research wait again and again. */
async function hour(jobs?: () => Job[]): Promise<number> {
  const r = idle(jobs), now = mock.method(Date, 'now', () => r.st.t);
  try {
    const tool = waitUntilTool(r.waiter), end = r.st.t + 3_600_000;
    let calls = 0;
    for (; r.st.t < end; calls++) await tool.run({} as never, { until: 'research', what: 'fluid-handling', where: '', count: 0, max_seconds: MAX_WAIT_SECONDS });
    return calls;
  } finally { now.mock.restore(); }
}

test('a simulated hour of the same research wait: far fewer model calls, also with a job nobody can do', async () => {
  const before = await hour(), none = await hour(() => []), stuck = await hour(() => [turrets]);
  console.log(`calls in an hour: before ${before}, no job ${none}, a job that cannot be done ${stuck}`);
  assert.ok(before > 150);
  assert.equal(none, 24);
  assert.equal(stuck, 361); // one refusal, then 10 s waits while the job is open: the model gets back to it
});

test('three agents waiting an hour for research: one open job is dealt to one of them', async () => {
  const calls = [await hour(() => [turrets]), await hour(() => []), await hour(() => [])];
  console.log(`three agents, one open job nobody takes: ${calls.join(' + ')}; nothing open: 24 each`);
});

const charter: Charter = { name: 'two', version: 1, text: 'Research, then fuel.', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
  { id: 'oil', title: 'Oil', kind: 'milestone', children: [{ id: 'researched', title: 'Oil processing is researched', kind: 'task', check: { kind: 'state', is: 'research', tech: 'oil-processing', state: 'done' } }] },
  { id: 'turrets', title: 'Turrets', kind: 'milestone', children: [{ id: 'fuelled', title: 'A drill with coal', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } }] },
] }] };

/** A stay run whose research is queued; returns the goal texts of the model turns and the open jobs seen during each. */
async function run(withTeam: boolean) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-open-'));
  const memory = new Memory(), board = new Board(dir), ctl = new AbortController();
  memory.remember('technologies', 'me', { current: { name: 'fluid-handling' }, queue: ['fluid-handling', 'oil-processing'], researched: [] }, { tick: 100, wall: 0 });
  const prompts: string[] = [], seen: Job[][] = [], spans: SpanRecord[] = [];
  let jobs: (() => Promise<Job[]>) | undefined;
  await runCharter({
    agent: 'juno', charter, memory, events: [], tracer: createTracer({ sink: (s) => spans.push(s) }), clock: { tick: async () => 100 }, signal: ctl.signal,
    ...(withTeam ? { team: new Team({ board, agent: 'juno', charter }) } : {}),
    stay: { chatWaiting: async () => false, waitMs: 0, say: async () => {} }, filler: { setFocus: () => {}, setJobs: (f: typeof jobs) => { jobs = f; } },
    sleep: async () => { ctl.abort(); },
    runOne: async (goal: string) => { prompts.push(goal); seen.push(await jobs!()); if (prompts.length >= 2) ctl.abort(); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [] } as any; },
  } as any);
  fs.rmSync(dir, { recursive: true, force: true });
  return { prompts, seen, spans };
}

for (const withTeam of [false, true]) {
  test(`a goal that only waits for research gets no model turn; the next one is worked (${withTeam ? 'team' : 'alone'})`, async () => {
    const r = await run(withTeam);
    assert.match(r.prompts[0]!, /Your goal[^\n]*A drill with coal/);
    assert.ok(!/Your goal[^\n]*Oil processing/.test(r.prompts.join('\n')));
    assert.match(r.seen[0]![0]!.job, /A drill with coal/);
    assert.ok(r.spans.some((s) => s.name === 'team_park' && /research of oil-processing/.test(String(s.attributes['swarm.park_reason']))));
  });
}

const research: Charter['goals'][number] = { id: 'oil', title: 'Oil', kind: 'milestone', children: [{ id: 'researched', title: 'Oil processing is researched', kind: 'task', check: { kind: 'state', is: 'research', tech: 'oil-processing', state: 'done' } }] };
const only: Charter = { name: 'one', version: 1, text: 'Research.', profile: {}, next: 'later', goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [research] }] };

/** A stay run on a clock the waits advance; the research screen is looked at again at every wait, with the progress the test gives. */
async function long(o: { agent?: string; charter?: Charter; board?: Board; polls: number; step: (poll: number) => { tick: number; progress: number }; memory?: Memory; onTurn?: (jobs: Job[]) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-long-'));
  const memory = o.memory ?? new Memory(), board = o.board ?? new Board(dir), ctl = new AbortController(), charter = o.charter ?? only, agent = o.agent ?? 'juno';
  let tick = 0, polls = 0, jobs: (() => Promise<Job[]>) | undefined;
  const look = (p: { tick: number; progress: number }) => {
    tick = p.tick;
    memory.remember('technologies', 'me', { current: { name: 'fluid-handling', progress: p.progress }, queue: ['fluid-handling', 'oil-processing'], researched: [],
      available: [{ name: 'fluid-handling', packs: { 'automation-science-pack': 1, 'logistic-science-pack': 1 } }] }, { tick, wall: 0 });
  };
  look(o.step(0));
  memory.remember('at', 'lab', { name: 'lab', position: { x: 0, y: 0 }, contents: [{ name: 'automation-science-pack', count: 3 }] }, { tick: 0, wall: 0 });
  const prompts: string[] = [], said: string[] = [], spans: SpanRecord[] = [];
  const r = await runCharter({
    agent, charter, memory, events: [], tracer: createTracer({ sink: (s) => spans.push(s) }), clock: { tick: async () => tick }, signal: ctl.signal,
    team: new Team({ board, agent, charter }),
    stay: { chatWaiting: async () => false, waitMs: 0, helpEveryMs: 1e12, say: async (l: string) => { said.push(l); } }, filler: { setFocus: () => {}, setJobs: (f: typeof jobs) => { jobs = f; } },
    sleep: async () => { if (++polls >= o.polls) ctl.abort(); else look(o.step(polls)); await new Promise((r) => setImmediate(r)); },
    runOne: async (goal: string) => { prompts.push(goal); o.onTurn?.(await jobs!()); if (prompts.length > 3) ctl.abort(); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [] } as any; },
  } as any);
  fs.rmSync(dir, { recursive: true, force: true });
  return { r, prompts, said, spans };
}

test('a goal set aside for running research does not let the stage advance', async () => {
  const r = await long({ polls: 150, step: (n) => ({ tick: n * 300, progress: n / 1000 }) }); // 12 game minutes
  assert.equal(r.r.advance, undefined);
  assert.ok(r.spans.some((s) => s.name === 'team_park'));
  assert.ok(!r.spans.some((s) => s.name === 'stage_left_to_upkeep'));
});

test('research whose progress stands for STARVED_TICKS is worked: the packs are the job, and the line names the missing one', async () => {
  const starve = (to: number) => long({ polls: 4, step: (n) => ({ tick: n ? to : 0, progress: 0.91 }) });
  assert.equal((await starve(STARVED_TICKS - 1)).prompts.filter((p) => /stands at/.test(p)).length, 0);
  const r = await starve(STARVED_TICKS);
  assert.match(r.prompts[0] ?? '', /Research fluid-handling stands at 91%: the labs lack logistic science pack\. Supply that/);
});

test('a teammate that meets a unit failed for research says nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-team-')), board = new Board(dir);
  const step = (n: number) => ({ tick: 100 + n, progress: n / 1000 });
  await long({ board, polls: 3, step });
  const other = await long({ agent: 'rex', board, polls: 8, step, memory: new Memory() });
  assert.ok(other.spans.some((s) => s.name === 'team_park'), 'rex met the failed unit');
  assert.deepEqual(other.said, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a duty that waits for research is no job; the others still are', async () => {
  const memory = new Memory();
  for (const g of [research.children![0]!, { id: 'coal', title: 'Carry coal', kind: 'task' as const, check: { kind: 'state' as const, is: 'inventory_at_least' as const, item: 'coal', count: 5 } }])
    memory.remember('duty', g.id, { goal: g, stage: 'earlier', why: 'no' }, { tick: 0, wall: 0 });
  const seen: Job[] = [];
  const charter: Charter = { ...only, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [{ id: 'w', title: 'Wood', kind: 'milestone', children: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 1 } }] }] }] };
  await long({ charter, memory, polls: 3, step: (n) => ({ tick: 100 + n, progress: n / 1000 }), onTurn: (j) => seen.push(...j) });
  const duties = seen.filter((j) => j.key.startsWith('duty:')).map((j) => j.step);
  assert.ok(duties.some((s) => /Carry coal/.test(s)), String(duties));
  assert.ok(!duties.some((s) => /Oil processing/.test(s)));
});

test('three agents are not all sent to the same request', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-spread-')), board = new Board(dir), names = ['ada', 'juno', 'rex'];
  const carry = (n: string) => ({ id: `${n}-unit`, title: n, kind: 'milestone' as const, children: [{ id: n, title: `Carry ${n}`, kind: 'task' as const, check: { kind: 'state' as const, is: 'inventory_at_least' as const, item: n, count: 1 } }] });
  const charter: Charter = { name: 'three', version: 1, text: 'Three.', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: ['wood', 'stone', 'coal'].map(carry) }] };
  for (const [i, n] of ['wood', 'stone', 'coal'].entries()) await board.claimTask((await board.ensureTask(`${n}-unit: ${n}`, 'team')).id, names[i]!);
  for (const t of ['iron', 'copper', 'gears']) assert.ok((await board.request('lead', `need ${t}`)).ok);
  const named: string[] = [];
  for (const agent of names) {
    const mine = new Set<string>();
    await long({ agent, board, charter, polls: 3, step: (n) => ({ tick: 100 + n, progress: n / 1000 }), onTurn: (j) => j.filter((x) => x.key.startsWith('request:')).forEach((x) => mine.add(x.key)) });
    assert.equal(mine.size, 1, agent);
    named.push(...mine);
  }
  assert.equal(new Set(named).size, 3);
  fs.rmSync(dir, { recursive: true, force: true });
});
