import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGAIN_MS, BACK_MS, drillDuty, JOB_MS, LOOK_MS, OFFER_LOOK_MS, SAY_MS, TURNS, type Unfinished } from '../../src/drill-duty.ts';
import { MS_PER_TILE, OFFER_MS } from '../../src/belt-duty.ts';
import { Board } from '../../src/board.ts';
import { dugAt, type DrillSeen } from '../../../rig/src/dry-drills.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { executeRun, TASK_TIMEOUT_MS } from '../../src/run.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';
import { buildMineTool, defaultTools } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { fakeHands } from './helpers.ts';

/** n empty coal drills and one that works, on one row of belt. */
const row = (n: number, x = 10): DrillSeen[] => Array.from({ length: n + 1 }, (_, i) => ({ name: 'big-mining-drill', x: x + 5 * i, y: 56.5, drop: { x: Math.floor(x + 5 * i), y: 59 }, empty: i < n, ore: 'coal' }));

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drill-duty-'));
  let at = 100_000_000;
  const board = new Board(dir, { now: () => at });
  const world = { drills: row(10), trouble: false, /** The drills there are under the fog: an agent has what it knew. */ gone: false, open: [] as Unfinished[], /** Happens while the look is made. */ during: undefined as (() => void) | undefined };
  const agent = (name: string, x = 30) => drillDuty({ agent: name, board, now: () => at, trouble: () => world.trouble, tick: async () => 1,
    hands: { drills: async (known) => (world.during?.(), world.gone ? known : world.drills), unfinished: async () => world.open, self: async () => ({ position: { x, y: 56.5 } }), combat: async () => ({ tick: 0, health: 250, enemies: [], alerts: [] }) as never } });
  return { board, world, agent, now: () => at, texts: () => board.events('message').map((m) => String(m.text)), pass: (ms: number) => { at += ms; }, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('ten of eleven coal drills are empty: one job with the whole call in it, one agent, and the board knows', async () => {
  const r = rig();
  const job = await r.agent('a1').job();
  assert.match(job!.text, /10 of 11 coal drills round 3\d, 56.5 stand on ground with no ore left/);
  assert.match(job!.text, /build_mine with move_empty true, ore coal, x 3\d, y 56.5 .*first with dry_run true/);
  assert.match(r.texts()[0]!, /^Empty drills at 3\d, 56.5: 10 of 11 coal drills stand on ground with no ore left\.$/);
  r.pass(LOOK_MS);
  assert.equal(await r.agent('a2').job(), undefined, 'a1 holds the one job');
  r.world.drills = [];
  await job!.done();
  assert.match(r.texts().at(-1)!, /: moved\.$/);
  r.end();
});

test('one empty drill of many is no work, and nothing is said', async () => {
  const r = rig();
  r.world.drills = [...row(1), ...row(0, 15), ...row(0, 25)];
  assert.equal(await r.agent('a1').job(), undefined);
  assert.equal(r.texts().length, 0);
  r.end();
});

test('a field nobody can help gets two tries an hour, also across restarts and when its middle moves', async () => {
  const r = rig(), at: number[] = [];
  for (let minute = 0; minute < 120; minute++) {
    r.world.drills = row(4 + (minute % 6));
    const job = await r.agent(minute % 2 ? 'a1' : 'a2').job(); // a fresh duty each time, as after a restart
    if (job) { at.push(minute); await job.done(); }
    r.pass(60_000);
  }
  assert.deepEqual(at, [1, 2, 61, 62]); // the first look reports it, some tiles off; the job comes with the next
  assert.ok(r.texts().some((t) => /still there after try 2; left for an hour\.$/.test(t)));
  r.end();
});

test('the nearer agent may take it first; in trouble nobody does', async () => {
  const r = rig(), far = r.agent('a1', 630);
  assert.equal(await far.job(), undefined);
  r.world.trouble = true;
  assert.equal(await r.agent('a2').job(), undefined);
  r.world.trouble = false;
  r.pass(610 * MS_PER_TILE);
  assert.ok(await far.job());
  r.end();
});

test('under an order: no job, and after OFFER_MS one line that leaves the order first, once in SAY_MS; none under a fight', async () => {
  const r = rig(), a = r.agent('a1');
  await r.board.addPlan('human:pat', 'NOW: build a wall in the north');
  assert.equal(await a.job(), undefined);
  assert.equal(await a.offer(), undefined, 'just reported');
  assert.equal(r.texts().length, 1);
  r.pass(OFFER_MS + 40 * MS_PER_TILE);
  assert.match((await a.offer())!, /nobody is free\. Your order stays first; when it allows, call build_mine with move_empty true/);
  r.pass(LOOK_MS);
  assert.equal(await a.offer(), undefined);
  r.pass(SAY_MS);
  assert.ok(await a.offer());
  r.pass(AGAIN_MS);
  await r.board.addPlan('human:pat', 'NOW: attack the nest');
  assert.equal(await a.offer(), undefined);
  r.end();
});

test('with an order not reported done there is no job, waiting or not; one reported done holds nothing back', async () => {
  const r = rig(), a = r.agent('a1');
  const { plan } = await r.board.addPlan('human:lead', 'NOW a1: lay an ore belt') as { plan: { id: string } };
  await a.job(true); r.pass(LOOK_MS);
  assert.equal(await a.job(true), undefined);
  assert.equal(await a.job(false), undefined);
  assert.ok((await r.board.report(plan.id, 'a1', 'done', 'it runs')).ok);
  assert.equal(await a.job(false), undefined, 'as before: an order still posted gives no job unless it only waits');
  assert.ok(await a.job(true));
  r.end();
});

test('a stay run takes the job as a model turn, also on another planet', async () => {
  const prompts: string[] = [], ctl = new AbortController();
  const model = new ScriptedModel([calls([['finish_task', { status: 'done', reason: 'moved' }]]), say('ok')]);
  const charter = { name: 'c', version: 1, text: 'Wood.', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] } as unknown as Charter;
  let tick = 100, done = 0;
  await runCharter({
    agent: 'mira', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick += 10) }, signal: ctl.signal,
    stay: { chatWaiting: async () => false, helpEveryMs: 1e12, waitMs: 0 }, sleep: async () => {}, away: () => ({ surface: 'vulcanus', aboard: false, text: 'You are on Vulcanus.' }),
    drills: async () => ({ text: 'Move empty drills: THE JOB', done: async () => { done++; ctl.abort(); } }),
    runOne: async (goal, t) => { prompts.push(goal); if (prompts.length > 3) ctl.abort(); return runTask({ agent: 'mira', goal, system: 'S', model, tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 2, timeoutMs: 5000 }); },
  } as Parameters<typeof runCharter>[0]);
  assert.match(prompts[0]!, /^Move empty drills: THE JOB/);
  assert.equal(done, 1);
});

test('a job handed to the driver for an agent whose order waits stands before that order; a new order that cuts it off gives the job back', async () => {
  const prompts: string[] = [], ctl = new AbortController(), orders = ['p1: NOW mira: send the ship'], waits: boolean[] = [];
  const charter = { name: 'c', version: 1, text: 'Wood.', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] } as unknown as Charter;
  const model = new ScriptedModel(Array.from({ length: 9 }, () => calls([['finish_task', { status: 'blocked', reason: 'no rocket fuel', waits_for: 'rocket-fuel' }]])));
  let tick = 100, done = 0, left = 0;
  await runCharter({
    agent: 'mira', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick += 10) }, signal: ctl.signal,
    stay: { chatWaiting: async () => false, helpEveryMs: 1e12, waitMs: 0 }, sleep: async () => {}, away: () => ({ surface: 'vulcanus', aboard: false, text: 'You are on Vulcanus.' }), orders: async () => [...orders],
    drills: async (w) => { waits.push(w); return { text: 'Bring back the coal: THE JOB', done: async () => { done++; }, left: async () => { left++; ctl.abort(); } }; },
    runOne: async (goal, t, hooks) => {
      prompts.push(goal); if (prompts.length > 6) ctl.abort();
      if (/^Bring back the coal/.test(goal)) orders.push('p2: NOW mira: come home');
      return runTask({ agent: 'mira', goal, system: 'S', model, tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 2, timeoutMs: 5000, ...(hooks?.ordered ? { ordered: hooks.ordered } : {}) });
    },
  } as Parameters<typeof runCharter>[0]);
  assert.match(prompts[0]!, /Your task now is this order.*send the ship/);
  assert.match(prompts[1]!, /^Bring back the coal: THE JOB\nYour open orders stand/);
  assert.doesNotMatch(prompts[1]!, /Your FIRST job/);
  assert.deepEqual([waits[0], done, left], [true, 0, 1]);
});

test('build_mine with move_empty runs move_drills: with no character it says so and builds nothing', async () => {
  const f = fakeHands(), hands = f.hands;
  (hands as { self: unknown }).self = async () => ({ tick: 1, position: { x: 0, y: 0 }, reach: null, inventory: [], opened: 'none' });
  const r = await buildMineTool().run(hands, { ore: 'coal', x: 0, y: 0, output_side: 'north', drills: 4, move_empty: true, dry_run: false });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no character');
  assert.equal(r.picked_up, 0);
});

test('the job is held for longer than a task lasts: a second agent gets nothing at minute 29, nor at the end of the hold but one', async () => {
  const r = rig();
  assert.ok(JOB_MS > TASK_TIMEOUT_MS);
  assert.ok(await r.agent('a1').job());
  await r.board.endFuel('a1', []); // a fuel round between two steps of the task drops all claims of its agent
  r.pass(LOOK_MS);
  assert.equal(await r.agent('a2').job(), undefined);
  r.pass(28 * 60_000);
  assert.equal(await r.agent('a2').job(), undefined);
  r.pass(JOB_MS - 29 * 60_000 - 1);
  assert.equal(await r.agent('a2').job(), undefined);
  r.pass(1);
  assert.ok(await r.agent('a2').job(), 'an agent that is gone does not keep it');
  r.end();
});

test('empty drills seen on Nauvis are no work on Vulcanus: no line, no job; and a look under way at the change counts for nothing', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.trouble = false;
  await r.board.addPlan('human:pat', 'NOW: build a wall in the north');
  assert.equal(await a.offer(), undefined);
  const said = r.texts().length;
  assert.equal(said, 1);
  r.world.gone = true; r.pass(SAY_MS + OFFER_MS);
  a.moved();
  assert.equal(await a.offer(), undefined);
  assert.equal(await r.agent('a1').job(), undefined);
  assert.equal(r.texts().length, said);
  r.world.gone = false; r.pass(OFFER_LOOK_MS);
  r.world.during = a.moved;
  await assert.rejects(a.offer(), /left for another surface/);
  r.world.during = undefined;
  r.world.gone = true; r.pass(OFFER_LOOK_MS);
  assert.equal(await a.offer(), undefined);
  assert.equal(r.texts().length, said);
  r.end();
});

/** Drills round 30, 56.5; an agent at x 600 is not at them. */
const FAR = 600;

test('a drill job nobody was at is no try: a teammate who is not the fighter after 5 minutes, the first one after 10', async () => {
  const r = rig(), a = r.agent('a1', FAR);
  await a.job(); r.pass(FAR * MS_PER_TILE);
  const job = (await a.job())!;
  await r.board.setCombat('kit');
  await job.left!();
  assert.match(r.texts().at(-1)!, /: a1 left it undone; 10 still there\.$/);
  r.pass(BACK_MS - 1);
  assert.equal(await r.agent('a2').job(), undefined);
  r.pass(1);
  assert.equal(await r.agent('a1').job(), undefined, 'a teammate first');
  assert.equal(await r.agent('kit').job(), undefined, 'the fighter after the others');
  r.pass(BACK_MS - 1);
  assert.equal(await r.agent('a1').job(), undefined);
  r.pass(1);
  assert.match((await r.agent('a1').job())!.text, /Move empty drills/);
  assert.match(r.texts().at(-1)!, /a1 moves them \(try 1 of 2\)\.$/);
  r.end();
});

test('nobody went: TURNS jobs for a field in an hour', async () => {
  const r = rig(), at: number[] = [];
  for (let minute = 0; minute < 60; minute++) {
    const job = await r.agent(minute % 2 ? 'a1' : 'a2', FAR).job();
    if (job) { at.push(minute); await job.done(); }
    r.pass(60_000);
  }
  assert.equal(at.length, TURNS);
  assert.ok(at.every((t, i) => !i || (t - at[i - 1]!) * 60_000 >= BACK_MS));
  r.end();
});

test('somebody who was at the field once during the job made a try, also when the job ends far from it', async () => {
  const r = rig(), at = { x: 30, y: 56.5 };
  const a = drillDuty({ agent: 'a1', board: r.board, now: r.now, trouble: () => false, tick: async () => 1, hands: { drills: async () => r.world.drills, self: async () => ({ position: { ...at } }), combat: async () => ({ tick: 0, health: 250, enemies: [], alerts: [] }) as never } });
  const job = (await a.job()) ?? (r.pass(LOOK_MS), (await a.job())!);
  await a.offer();
  at.x = FAR;
  await job.done();
  assert.match(r.texts().at(-1)!, /: 10 still there after try 1\.$/);
  r.end();
});

test('a restart during a drill job: left undone, and given again by the same rule', async () => {
  const r = rig();
  assert.ok(await r.agent('a1').job());
  const again = r.agent('a1');
  await again.offer();
  assert.match(r.texts().at(-1)!, /: a1 left it undone\.$/);
  r.pass(BACK_MS);
  assert.equal(await again.job(), undefined);
  assert.ok(await r.agent('a2').job());
  r.end();
});

test('an offer to an agent that holds a drill job keeps its claim', async () => {
  const r = rig(), a = r.agent('a1');
  assert.ok(await a.job());
  await r.board.addPlan('human:pat', 'NOW: send the ship');
  r.world.drills = [...row(10), ...row(10, 400)];
  r.pass(SAY_MS);
  await r.agent('a2').offer();
  r.pass(OFFER_MS + 500 * MS_PER_TILE);
  await a.offer();
  assert.equal((await r.board.claimFuel('a2', ['drill-job'], 1)).length, 0);
  r.end();
});

test('a job that ends on another planet says nothing of the drills there', async () => {
  const r = rig(), a = r.agent('a1'), job = await a.job(), said = r.texts().length;
  r.world.drills = [];
  a.moved();
  await job!.done();
  assert.equal(r.texts().length, said);
  r.end();
});

test('after a restart the agent is told once of the drills in its bag, with the call that goes on', async () => {
  const r = rig(), move = { ore: 'coal', at: { x: 30, y: 56.5 }, kind: 'big-mining-drill', from: '10 big-mining-drill round 30, 56.5 without ore' };
  r.world.drills = [];
  r.world.open = [{ ...move, inBag: 0 }];
  assert.equal(await r.agent('a1').offer(), undefined, 'none in the bag');
  r.world.open = [{ ...move, inBag: 7 }];
  const a = r.agent('a1');
  assert.equal(await a.offer(), 'Your bag holds 7 big-mining-drill of a move you began before you were started again (10 big-mining-drill round 30, 56.5 without ore). Nobody else can finish it: build_mine with move_empty true, ore coal, x 30, y 56.5 (output_side and drills do not matter) with dry_run false goes on where it stopped.');
  assert.equal(await a.offer(), undefined);
  r.end();
});

test('a whole run: what the drills dig is kept in the memory of the run, and after a flight the look asks for none of the drills of the planet left', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drill-run-')), real = Date.now, ctl = new AbortController(), { hands } = fakeHands(), memory = new Memory();
  let place = { surface: 'nauvis' }, told: ((p: { surface: string }) => void) | undefined, tick = 100, late = 0;
  const looks: { on: string; known: number }[] = [];
  const calm = { tick: 1, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, alerts: [], turrets: [], enemies: [], friends: [] };
  (hands as unknown as { bridge: object }).bridge = { raw: async (q: { code: string }) => {
    if (!q.code.includes('hidden = hidden')) return { ok: true, result: JSON.stringify(calm) };
    const known = JSON.parse(/\[==\[(.*)\]==\]/.exec(q.code)![1]!).known.length;
    looks.push({ on: place.surface, known });
    if (looks.length > 1) ctl.abort();
    const seen = place.surface === 'nauvis' ? [1.5, 4.5].map((x) => ({ name: 'big-mining-drill', x, y: 2, dx: 1, dy: 0, empty: false, ore: 'coal' })) : [];
    return { ok: true, result: JSON.stringify({ seen, hidden: [], lines: [], surface: place.surface, tick: 1 }) };
  } };
  const model = { id: 'claude-sonnet-5-5', call: async (...a: Parameters<ScriptedModel['call']>) => { if (looks.length) { late = 2 * LOOK_MS; told?.(place = { surface: 'vulcanus' }); } return new ScriptedModel([say('ok')]).call(...a); } } as never;
  fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] }));
  const stop = setTimeout(() => ctl.abort(), 30_000);
  Date.now = () => real() + late;
  try {
    await executeRun({ agent: 'juno', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 2 }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board: new Board(path.join(dir, 'board')),
      connect: async () => ({ hands, close: () => {}, memory, tick: async () => (tick += 10), place: async () => place, onPlace: (f: typeof told) => { told = f; } }),
    } as unknown as Parameters<typeof executeRun>[1]);
  } finally { Date.now = real; clearTimeout(stop); fs.rmSync(dir, { recursive: true, force: true }); }
  assert.deepEqual(looks.slice(0, 2), [{ on: 'nauvis', known: 0 }, { on: 'vulcanus', known: 0 }]);
  memory.moveTo('nauvis');
  assert.equal(dugAt(memory, { x: 4.5, y: 2 }), 'coal');
});

test('before a step an agent under an order looks for empty drills once in OFFER_LOOK_MS', async () => {
  const r = rig(), a = r.agent('a1');
  r.world.trouble = false;
  await r.board.addPlan('human:pat', 'NOW: build a wall in the north');
  r.world.gone = true; // nothing to find yet
  await a.offer();
  r.world.gone = false; r.pass(OFFER_LOOK_MS - 1);
  await a.offer();
  assert.equal(r.texts().length, 0);
  r.pass(1);
  await a.offer();
  assert.equal(r.texts().length, 1);
  r.end();
});
