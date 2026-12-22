// Unit: a wait that only passes time ends and names the open job (filler.ts), and a goal that only waits for research is left (driver.ts).
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { makeWaiter, MAX_WAIT_SECONDS, REOFFER_MS, type FillerHands, type Job } from '../../src/filler.ts';
import { runCharter } from '../../src/driver.ts';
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
    assert.equal((await r.waiter.wait(cond, 150)).waited, 150);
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
  assert.ok(stuck <= 30, String(stuck));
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
