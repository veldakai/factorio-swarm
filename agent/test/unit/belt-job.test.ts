import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beltJob, AGAIN_MS, LOOK_MS, MS_PER_TILE } from '../../src/belt-duty.ts';
import { Board } from '../../src/board.ts';
import type { End } from '../../../rig/src/belt-junk.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { fakeHands } from './helpers.ts';

const end = (y: number, source = true): End => ({
  tail: [{ x: 9.5, y, items: ['automation-science-pack'], lanes: [['automation-science-pack'], []] }, { x: 8.5, y, items: ['iron-gear-wheel'], lanes: [['iron-gear-wheel'], []] }],
  takers: [{ name: 'assembling-machine-1', x: 9.5, y: y + 2, takes: ['iron-gear-wheel'], waiting: true }],
  sources: source ? [{ name: 'inserter', x: 3.5, y, from: 'assembling-machine-1', items: ['automation-science-pack'] }] : [],
});

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'belt-job-'));
  let at = 1_000_000;
  const board = new Board(dir, { now: () => at });
  const world = { ends: [end(180.5)], attack: false };
  const agent = (name: string, x = 9.5) => beltJob({
    agent: name, board, now: () => at, trouble: () => world.attack, tick: async () => 1,
    hands: {
      ends: async () => world.ends,
      self: async () => ({ position: { x, y: 180.5 }, opened: 'none', cursor: null }),
      combat: async () => ({ tick: 0, health: 250, enemies: [], alerts: [] }) as never,
    },
  });
  const texts = () => board.events('message').map((m) => String(m.text));
  return { board, world, agent, texts, pass: (ms: number) => { at += ms; }, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('a reported jam is one job with all it needs; the source comes first, without one clear_belt does', async () => {
  const r = rig();
  const job = await r.agent('a1')();
  assert.match(job!.text, /automation-science-pack stands on the belt from 9.5, 180.5 to 9.5, 180.5, and assembling-machine-1 at 9.5, 182.5 waits/);
  assert.match(job!.text, /Fix the source first: the inserter at 3.5, 180.5 \(from assembling-machine-1\).*Then call clear_belt with from_x 9.5, from_y 180.5, to_x 9.5, to_y 180.5/s);
  assert.match(job!.text, /chest that already holds the same item.*else keep it in your bag/);
  assert.match(r.texts()[0]!, /^Belt blocked at 9.5, 180.5:/);
  r.world.ends = [end(180.5, false)];
  r.pass(LOOK_MS);
  assert.equal(await r.agent('a2')(), undefined, 'a1 holds the one job');
  r.end();
});

test('two jams: one job in the team at a time, the nearer first', async () => {
  const r = rig();
  r.world.ends = [end(150.5, false), end(180.5)];
  const a1 = r.agent('a1'), a2 = r.agent('a2');
  const first = await a1();
  assert.match(first!.text, /to 9.5, 180.5/);
  assert.equal(await a2(), undefined);
  r.world.ends = [end(150.5, false)];
  await first!.done();
  r.pass(3 * LOOK_MS); // the report claim has lapsed
  assert.equal(await a2(), undefined, 'reports the second one');
  r.pass(LOOK_MS);
  assert.match((await a2())!.text, /source was not seen\. First call clear_belt .*to_y 150.5/);
  r.end();
});

test('the nearer agent may take it first', async () => {
  const r = rig();
  const far = r.agent('a1', 9.5 + 600), near = r.agent('a2');
  assert.equal(await far(), undefined);
  assert.ok(await near());
  r.end();
  const s = rig(), alone = s.agent('a1', 9.5 + 600);
  assert.equal(await alone(), undefined);
  s.pass(600 * MS_PER_TILE);
  assert.ok(await alone());
  s.end();
});

test('a jam that comes back says the source first, and is left after two tries in 20 minutes', async () => {
  const r = rig();
  const job = r.agent('a1');
  const jam = r.world.ends;
  const first = await job();
  r.world.ends = [];
  await first!.done();
  r.world.ends = jam;
  r.pass(LOOK_MS);
  const second = await job();
  assert.match(second!.text, /It jammed here before\.\nFix the source first/);
  r.world.ends = [];
  await second!.done();
  r.world.ends = jam;
  r.pass(LOOK_MS);
  assert.equal(await job(), undefined);
  r.end();
});

test('a teammate or anyone cleared it: no job', async () => {
  const r = rig();
  const far = r.agent('a1', 9.5 + 600);
  await far();
  r.world.ends = [];
  r.pass(600 * MS_PER_TILE);
  assert.equal(await far(), undefined);
  assert.equal(r.texts().length, 1);
  r.end();
});

test('not above an attack or an order of the owner', async () => {
  const r = rig();
  r.world.attack = true;
  assert.equal(await r.agent('a1')(), undefined);
  r.world.attack = false;
  await r.board.addPlan('human:pat', 'NOW: defend the north');
  assert.equal(await r.agent('a1')(), undefined);
  assert.equal(r.texts().length, 0);
  r.end();
});

test('a jam nobody can clear: two job turns in a simulated hour, also across restarts', async () => {
  const r = rig();
  const at: number[] = [];
  for (let minute = 0; minute < 60; minute++) {
    for (const name of ['a1', 'a2']) {
      const job = await r.agent(name)(); // a fresh closure each time, as after a restart
      if (job) { at.push(minute); await job.done(); }
    }
    r.pass(60_000);
  }
  assert.deepEqual(at, [0, 20]);
  assert.match(r.texts().filter((t) => t.startsWith('Belt jam')).at(-1)!, /still blocked after 2 tries; it is left\./);
  r.end();
});

test('a stay run takes the jam job as a model turn and looks again after it', async () => {
  const prompts: string[] = [], ctl = new AbortController();
  const model = new ScriptedModel([calls([['finish_task', { status: 'done', reason: 'cleared' }]]), say('ok')]);
  const charter = { name: 'c', version: 1, text: 'Wood.', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] } as unknown as Charter;
  let tick = 100, done = 0;
  await runCharter({
    agent: 'mira', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick += 10) }, signal: ctl.signal,
    stay: { chatWaiting: async () => false, helpEveryMs: 1e12, waitMs: 0 }, sleep: async () => {},
    jam: async () => ({ text: 'Clear a belt jam: THE JOB', done: async () => { done++; ctl.abort(); } }),
    runOne: async (goal, t) => { prompts.push(goal); if (prompts.length > 3) ctl.abort(); return runTask({ agent: 'mira', goal, system: 'S', model, tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 2, timeoutMs: 5000 }); },
  });
  assert.match(prompts[0]!, /^Clear a belt jam: THE JOB/);
  assert.equal(done, 1);
});
