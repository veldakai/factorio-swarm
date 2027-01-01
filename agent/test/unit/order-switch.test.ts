// Orders that change while a task runs: the task ends, the next one starts, fights and builds are not cut, and nothing storms.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { endWanted } from '../../../rig/src/cancel.ts';
import { Board } from '../../src/board.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter, type DriverOptions } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { callTool, runTask } from '../../src/loop.ts';
import { rememberGhosts } from '../../src/ghosts-tool.ts';
import { calls, type Model, type ModelResponse } from '../../src/model.ts';
import { KnownOrders, orderWatch } from '../../src/order-watch.ts';
import { ToolRegistry, finishTask, type Tool } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const charter: Charter = {
  name: 'tiny', version: 1, text: 'Collect.', profile: { speed: 'relaxed', preferences: [] },
  goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }],
};

/** A tool that runs until it is stopped or told to end. */
const long = (name: string, seen: { aborted?: boolean; soft?: boolean }, started: () => void): Tool => ({
  name, description: 'long', input_schema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  async run(_h, _i, ctx) {
    started();
    const until = Date.now() + 5000;
    while (!ctx!.signal.aborted && !endWanted() && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    seen.aborted = ctx!.signal.aborted; seen.soft = endWanted();
    return { ok: true };
  },
});

/** A model that answers from a function and keeps the first message of every task. */
function scripted(answer: (prompt: string, n: number) => ModelResponse) {
  const m = { n: 0, prompts: [] as string[] };
  const model: Model = { id: 'claude-sonnet-5-5', call: async (req) => {
    const prompt = req.messages[0]!.content as string;
    if (req.messages.length === 1) m.prompts.push(prompt);
    return { ...answer(prompt, m.n++), model: 'claude-sonnet-5-5' };
  } };
  return { model, m };
}

/** A charter run over an order board that is a plain list. */
function drive(board: { orders: string[] }, model: Model, tools: ToolRegistry, over: Partial<DriverOptions> = {}) {
  const ac = new AbortController(), reported: string[] = [], tracer = createTracer({ sink: () => {} });
  const budget = new Budget({ capUsdPerHour: 1000 }), hands = fakeHands().hands;
  let tick = 100;
  const run = runCharter({
    agent: 'a1', charter, memory: new Memory(), events: [], tracer, clock: { tick: async () => (tick += 10) }, signal: ac.signal,
    limits: { maxAttempts: 1000 }, orders: async () => [...board.orders],
    orderEnded: async (id) => { reported.push(id); board.orders = board.orders.filter((x) => !x.startsWith(id + ':')); },
    runOne: (goal, t, hooks) => runTask({ agent: 'a1', goal, system: 'S', model, tools, hands, budget, tracer: t, maxSteps: 5, timeoutMs: 60_000, ...(hooks.ordered ? { ordered: hooks.ordered } : {}) }),
    ...over,
  });
  return { run, stop: () => ac.abort(new Error('over')), reported };
}
const done = () => calls([['finish_task', { status: 'done', reason: 'all of it is done' }]]);
const orderIn = (p: string) => p.match(/Your task now is this order[^\n]*?NOW a1: ([\w ]+)/)?.[1];

test('a changed order stops its long tool within 2 s, and the next task hears it and does the new one', async () => {
  const board = { orders: ['p1: NOW a1: upgrade machines'] }, seen: { aborted?: boolean } = {};
  let changedAt = 0, stoppedAfter = 0;
  const tools = new ToolRegistry().add(long('walk_to', seen, () => { board.orders = ['p2: NOW a1: coal to the boilers']; changedAt = Date.now(); }), finishTask);
  const s = scripted((_p, n) => { if (n === 1) { stoppedAfter = Date.now() - changedAt; d.stop(); } return n === 0 ? calls([['walk_to', {}]]) : done(); });
  const d = drive(board, s.model, tools, { stay: { waitMs: 1 } });
  await d.run;
  assert.equal(seen.aborted, true);
  assert.ok(stoppedAfter < 2000, `${stoppedAfter} ms`);
  assert.equal(orderIn(s.m.prompts[1]!), 'coal to the boilers');
  assert.match(s.m.prompts[1]!, /^Order p1 \("upgrade machines"\) was removed because it is replaced/);
  assert.equal(s.m.n, 2, 'no model call for the old order after the change');
});

test('a removed order that a newer one replaces says so and does not say to stop', async () => {
  const own = 'p14518: NOW otto: otto, well built: two substations';
  const line = await orderWatch({ posted: async () => ['p14544: NOW otto: lay the belt'], known: new KnownOrders(), own })();
  assert.equal(line, 'Order p14518 ("otto, well built: two substations") was removed because it is replaced: the order below is the one to work on now.');
  assert.doesNotMatch(line!, /Stop what you did/);
});

test('a removed order with nothing standing for it says to stop: none, an older one, or a newer one already reported', async () => {
  const own = 'p5: NOW a1: one two three four five six seven eight nine\nmore';
  for (const [posted, open] of [[[], []], [['p2: NOW a1: old'], ['p2: NOW a1: old']], [['p9: NOW a1: done'], []]] as string[][][]) {
    const line = await orderWatch({ posted: async () => posted!, open: async () => open!, known: new KnownOrders(), own })();
    assert.equal(line, 'Order p5 ("one two three four five six seven eight ...") was removed and nothing replaces it. Stop what you did for it.');
  }
});

test('an edited order says what it says now', async () => {
  const watch = orderWatch({ posted: async () => ['p1: NOW a1: b'], known: new KnownOrders(), own: 'p1: NOW a1: a' });
  assert.match((await watch())!, /^Your order was changed to: "p1: NOW a1: b"/);
});

test('a new order ends a task that is no order task, asks a build to end at a safe point, and waits out a fight', async () => {
  for (const name of ['walk_to', 'build_plan', 'fight']) {
    const board = { orders: [] as string[] }, seen: { aborted?: boolean; soft?: boolean } = {};
    const tools = new ToolRegistry().add(long(name, seen, () => { board.orders = ['p1: NOW a1: fuel']; setTimeout(() => { fighting = false; }, 700); }), finishTask);
    let fighting = false;
    const s = scripted((p, n) => { if (orderIn(p)) d.stop(); return n === 0 ? calls([[name, {}]]) : done(); });
    const d = drive(board, s.model, tools, { fighting: () => fighting });
    await d.run;
    assert.deepEqual([seen.aborted, seen.soft], name === 'walk_to' ? [true, false] : name === 'build_plan' ? [false, true] : [false, false], name);
    assert.equal(orderIn(s.m.prompts.at(-1)!), 'fuel');
    assert.match(s.m.prompts.at(-1)!, /^A new order from the owner's side/);
  }
  const fought = orderWatch({ posted: async () => ['p1: NOW a1: x'], known: new KnownOrders(), fighting: () => true });
  assert.equal(await fought(), undefined);
});

test('urgentOnly: a plain order waits and is still new afterwards, an URGENT one ends the task', async () => {
  let posted = ['p1: NOW a1: a bit of power', 'p2: NOW a1: POWER is out'];
  const known = new KnownOrders(), attack = orderWatch({ posted: async () => posted, known, urgentOnly: true });
  assert.equal(await attack(), undefined);
  assert.match((await orderWatch({ posted: async () => posted.slice(0, 1), known: new KnownOrders() })())!, /^A new order/, 'without the option it ends the task');
  assert.equal(known.has(posted[0]!), false);
  posted = [...posted, 'p3: NOW a1: URGENT come home'];
  assert.match((await attack())!, /URGENT come home/);
  assert.equal(known.has(posted[0]!), false, 'the plain one is still to be taken');
});

test('an URGENT order ends a running fight with the reason, also when an enemy is close; POWER and other orders do not', async () => {
  for (const [word, cut] of [['URGENT', true], ['POWER', false], ['fuel', false]] as const) {
    const board = { orders: [] as string[] }, seen: { aborted?: boolean } = {};
    const tool = long('fight', seen, () => { board.orders = [`p1: NOW a1: ${word} at the lab`]; });
    const short: Tool = { ...tool, run: (h, i, ctx) => Promise.race([tool.run(h, i, ctx), new Promise<{ ok: true }>((r) => setTimeout(() => r({ ok: true }), 1200))]) };
    const watch = orderWatch({ posted: async () => [...board.orders], known: new KnownOrders(), fighting: () => true });
    const c = await callTool(short, fakeHands().hands, {}, { limitMs: 10_000, ordered: watch });
    assert.equal(c.why, cut ? 'takeover' : undefined, word);
    if (!cut) continue;
    assert.equal(seen.aborted, true);
    assert.match((c.result as { reason: string }).reason, /^An urgent order came in from the owner's side: .*URGENT at the lab.*The fight was ended for it/);
    assert.match((await watch())!, /^An urgent order/, 'the task ends for it at the next step');
  }
});

test('an urgent order stops the task of another order, which stays open and comes back', async () => {
  for (const word of ['URGENT', 'POWER']) {
    const board = { orders: ['p1: NOW a1: build a mall'] };
    const tools = new ToolRegistry().add(long('walk_to', {}, () => { board.orders = [...board.orders, `p2: NOW a1: ${word} restore`]; }), finishTask);
    const s = scripted((_p, n) => { if (n === 2) d.stop(); return n === 0 ? calls([['walk_to', {}]]) : done(); });
    const d = drive(board, s.model, tools, { stay: { waitMs: 1 } });
    await d.run;
    assert.deepEqual(s.m.prompts.map(orderIn).slice(0, 3), ['build a mall', `${word} restore`, 'build a mall'], word);
  }
  const plain = orderWatch({ posted: async () => ['p1: NOW a1: a', 'p2: NOW a1: a bit of power'], known: new KnownOrders(), own: 'p1: NOW a1: a' });
  assert.equal(await plain(), undefined);
});

test('one order never stops twice, and the same text posted again is no change', async () => {
  let now = ['p1: NOW a1: a'];
  const known = new KnownOrders(), watch = (own?: string) => orderWatch({ posted: async () => now, known, ...(own ? { own } : {}) });
  assert.ok(await watch()());
  assert.equal(await watch()(), undefined);
  now = ['p7: NOW a1: a'];
  assert.equal(await watch()(), undefined, 'reposted under another id');
  assert.equal(await watch('p1: NOW a1: a')(), undefined, 'the task of the old id goes on');
});

test('the board answers orders without writing, and sees a change', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-'));
  const b = new Board(dir);
  const p = (await b.addPlan('human:owner', 'NOW a1: a') as { plan: { id: string } }).plan;
  const before = fs.statSync(path.join(dir, 'board.json')).ino;
  assert.equal((await b.orders('a1')).length, 1);
  assert.equal(fs.statSync(path.join(dir, 'board.json')).ino, before);
  await b.report(p.id, 'a1', 'done', 'yes');
  assert.deepEqual([(await b.orders('a1')).length, (await b.posted('a1')).length], [0, 1]);
  await b.removePlan('human:owner', p.id);
  assert.equal((await b.posted('a1')).length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an hour with orders that change every 5 minutes costs no model call beyond the work', async () => {
  const CALL_S = 20, HOUR = 3600 / CALL_S, EVERY = 300 / CALL_S;
  const board = { orders: [] as string[] };
  let changes = 0, stops = 0, empty = 0, tasks = 0;
  const tools = new ToolRegistry().add(finishTask, { name: 'walk_to', description: 'w', input_schema: { type: 'object', additionalProperties: false, properties: {}, required: [] }, run: async () => ({ ok: true }) });
  const s = scripted((prompt, n) => {
    if (n % EVERY === 3) { changes++; board.orders = changes % 4 === 0 ? [] : [`p${changes}: NOW a1: job ${changes}`]; }
    if (n >= HOUR - 1) d.stop();
    return orderIn(prompt) && n % EVERY === 7 ? done() : calls([['walk_to', {}]]);
  });
  const d = drive(board, s.model, tools, {
    runOne: async (goal, t, hooks) => {
      tasks++;
      const r = await runTask({ agent: 'a1', goal, system: 'S', model: s.model, tools, hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 1000 }), tracer: t, maxSteps: 40, timeoutMs: 60_000, ...(hooks.ordered ? { ordered: hooks.ordered } : {}) });
      if (r.kind === 'stopped' && r.reason === 'order') stops++;
      if (!r.steps) empty++;
      return r;
    },
  });
  await d.run;
  assert.ok(s.m.n <= HOUR + 1, `${s.m.n} model calls`);
  assert.ok(stops >= 1 && stops <= changes, `${stops} stops for ${changes} changes`);
  assert.equal(empty, 0, 'no task ended before its first model call');
  assert.ok(tasks <= HOUR / 4, `${tasks} tasks`);
});

test('after a restart an order already reported is no new order', async () => {
  const watch = orderWatch({ posted: async () => ['p1: NOW a1: a'], open: async () => [], known: new KnownOrders() });
  assert.equal(await watch(), undefined);
});

test('the same order posted again after it was closed is a new one', async () => {
  let open = ['p1: NOW a1: a'];
  const known = new KnownOrders(), ask = () => orderWatch({ posted: async () => open, known })();
  assert.ok(await ask());
  open = [];
  assert.equal(await ask(), undefined);
  open = ['p2: NOW a1: a'];
  assert.ok(await ask());
});

test('the same order posted again in the middle of its task is reported under the new id', async () => {
  const board = { orders: ['p1: NOW a1: a'] };
  const s = scripted((_p, n) => { if (n) d.stop(); else board.orders = ['p2: NOW a1: a']; return done(); });
  const d = drive(board, s.model, new ToolRegistry().add(finishTask), { stay: { waitMs: 1 } });
  await d.run;
  assert.deepEqual(d.reported, ['p2']);
});

test('of several urgent orders the newest goes first, and the older one does not stop it', async () => {
  const board = { orders: ['p1: NOW a1: URGENT a'] };
  const tools = new ToolRegistry().add(long('walk_to', {}, () => { board.orders = [...board.orders, 'p2: NOW a1: URGENT b']; }), finishTask);
  const s = scripted((_p, n) => { if (n === 2) d.stop(); return n === 0 ? calls([['walk_to', {}]]) : done(); });
  const d = drive(board, s.model, tools, { stay: { waitMs: 1 } });
  await d.run;
  assert.deepEqual(s.m.prompts.map(orderIn).slice(0, 3), ['URGENT a', 'URGENT b', 'URGENT a']);
  const both = scripted(() => { e.stop(); return done(); });
  const e = drive({ orders: ['p1: NOW a1: URGENT a', 'p2: NOW a1: URGENT b'] }, both.model, new ToolRegistry().add(finishTask), { stay: { waitMs: 1 } });
  await e.run;
  assert.equal(orderIn(both.m.prompts[0]!), 'URGENT b');
});

test('a new order ends the upkeep round at once, and the old task gets no model call', async () => {
  const board = { orders: [] as string[] }, seen = { aborted: false };
  const tools = new ToolRegistry().add(finishTask);
  const s = scripted(() => { d.stop(); return done(); });
  const step = async (u: { signal: AbortSignal }) => {
    if (board.orders.length) return undefined;
    board.orders = ['p1: NOW a1: fuel'];
    for (let i = 0; i < 200 && !u.signal.aborted; i++) await new Promise((r) => setTimeout(r, 20));
    seen.aborted = u.signal.aborted;
    return undefined;
  };
  const d = drive(board, s.model, tools, {
    stay: { waitMs: 1 }, upkeep: { step, rounds: () => 0, notes: () => 0, watches: () => 0 } as any,
    runOne: (goal, t, hooks) => runTask({ agent: 'a1', goal, system: 'S', model: s.model, tools, hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 1000 }), tracer: t, maxSteps: 5, timeoutMs: 60_000, beforeStep: hooks.beforeStep!, ...(hooks.ordered ? { ordered: hooks.ordered } : {}) }),
  });
  await d.run;
  assert.equal(seen.aborted, true);
  assert.equal(orderIn(s.m.prompts[0]!), 'fuel');
});

test('done words about what was not needed or holds no longer report the order, unfinished ones do not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-'));
  const b = new Board(dir);
  const open = async (reason: string) => {
    const p = (await b.addPlan('human:owner', 'NOW a1: a') as { plan: { id: string } }).plan;
    await b.orderTaskEnded(p.id, 'a1', { status: 'done', reason });
    const left = (await b.orders('a1')).length;
    await b.removePlan('human:owner', p.id);
    return left;
  };
  for (const r of ['It stood already, I did not need to build anything.', 'The furnaces are no longer waiting for fuel.', 'The drill is not blocked any more.', 'I removed the belt that blocked the drill.', "I didn't have to craft; nothing is blocked."]) assert.equal(await open(r), 0, r);
  for (const r of ['Not done.', 'I could not build it.', 'Waiting for iron.', 'The drill is blocked by a belt.', 'The line is half built.', 'I removed one belt but the drill is still blocked.']) assert.equal(await open(r), 1, r);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a resting order stands in no prompt as the first job', async () => {
  const board = { orders: ['p1: NOW a1: a'] };
  let turns = 0;
  const s = scripted(() => done());
  let waits = 0, waited = 0;
  const clock = { tick: async () => 100 + s.m.n * 3600 + waited * 3600 }; // the waits between the five tasks end; after the fifth (and the one look round beside them) the clock stands, so the rest lasts
  const d = drive(board, s.model, new ToolRegistry().add(finishTask), { stay: { waitMs: 1 }, clock, orderEnded: async () => {}, sleep: async () => { if (s.m.prompts.filter((p) => orderIn(p)).length < 5) waited++; else if (++waits >= 50) d.stop(); } });
  await d.run;
  turns = s.m.prompts.filter((p) => orderIn(p)).length;
  assert.equal(turns, 5);
  assert.ok(s.m.n - turns <= 2, `${s.m.n} model calls: the order's tasks, a look round or two while it cools, then waits without one`);
});

test('a model outage is no try of the order', async () => {
  let asked = 0, all = 0;
  const d = drive({ orders: ['p1: NOW a1: a'] }, scripted(() => done()).model, new ToolRegistry().add(finishTask), {
    stay: { waitMs: 1 }, sleep: async () => {},
    runOne: async (goal) => {
      if (orderIn(goal)) asked++;
      if (asked >= 8 || ++all >= 30) d.stop();
      return { kind: 'stopped', reason: 'model_down', detail: 'out', steps: 1, costUsd: 0, messages: [] } as any;
    },
  });
  await d.run;
  assert.ok(asked >= 8, `${asked} order tasks`);
});

test('"not blocked, but nothing placed" or "nothing built" leaves the order open', async () => {
  for (const reason of ['not blocked, but no iron so nothing placed', 'no iron, nothing built', 'nothing was placed']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-'));
    const b = new Board(dir);
    const p = (await b.addPlan('human:owner', 'NOW a1: build a furnace') as { plan: { id: string } }).plan;
    await b.orderTaskEnded(p.id, 'a1', { status: 'done', reason });
    assert.equal((await b.orders('a1')).length, 1, reason);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the board is told which order a task is for, and that it ended', async () => {
  const board = { orders: ['p1: NOW a1: URGENT refinery'] }, told: (string | undefined)[] = [];
  const s = scripted((_p, n) => { if (n) d.stop(); return done(); });
  const d = drive(board, s.model, new ToolRegistry().add(finishTask), { stay: { waitMs: 1 }, orderRunning: async (id) => { told.push(id); } });
  await d.run.catch(() => {});
  assert.deepEqual(told.slice(0, 2), ['p1', undefined]);
});

test('ghosts seen somewhere are no job beside an open order, and one again when no order is left', async () => {
  const board = { orders: ['p1: NOW a1: join the brick belt'] }, memory = new Memory();
  rememberGhosts(memory, 10, { x: -317.5, y: 314.5 }, { tick: 100, wall: Date.now() });
  const s = scripted((_p, n) => { if (n >= 1) d.stop(); return done(); });
  const d = drive(board, s.model, new ToolRegistry().add(finishTask), { stay: { waitMs: 1 }, memory });
  await d.run;
  assert.match(s.m.prompts[0]!, /join the brick belt/);
  assert.doesNotMatch(s.m.prompts[0]!, /plan of ghosts/);
  assert.match(s.m.prompts[1]!, /plan of ghosts near -317\.5, 314\.5/);
});
