// No agent closes an order of the lead by its word: its report waits on the order as a proposal, and the order rests (board.ts, board-tools.ts, driver.ts).
import '../../../rig/test/unit/skip-waits.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, type BoardEvent } from '../../src/board.ts';
import { boardTools } from '../../src/board-tools.ts';
import { runCharter, type DriverOptions } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import type { FinishClaim } from '../../src/loop.ts';
import { Team } from '../../src/team.ts';
import { createTracer } from '../../src/trace.ts';
import { emptyRecords, lastOrder, takeEvent } from '../../src/look-back.ts';
import { orderLines } from '../../../rig/src/orders.ts';
import { fakeHands } from './helpers.ts';

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'proposal-'));
function make() {
  const clock = { t: 1_000_000 }, events: BoardEvent[] = [], dir = tmp();
  const b = new Board(dir, { now: () => clock.t, onEvent: (e) => events.push(e) });
  return { b, clock, events, dir };
}
const order = async (b: Board, text: string, by = 'human:lead') => ((await b.addPlan(by, text)) as { plan: { id: string } }).plan.id;
const done = (b: Board, id: string, status: string, reason: string) => boardTools(b, 'juno').find((t) => t.name === 'board_done')!.run(fakeHands().hands, { id, status, reason }) as Promise<Record<string, unknown>>;
const toLead = async (b: Board) => (await b.list('lead')).messages.filter((m) => m.to === 'lead').map((m) => m.text);

test('failed and done without a check stay open as a proposal on the plan, and the lead is told once in 10 minutes', async () => {
  const { b, clock, events } = make();
  const id = await order(b, 'NOW juno: plates to the mall');
  const r = await done(b, id, 'failed', 'no plates anywhere');
  assert.equal(r.proposed, id);
  assert.match(String(r.note), /with the lead; the order stays yours/);
  assert.equal((await b.orders('juno')).length, 1);
  let p = b.read()[0]!;
  assert.deepEqual([p.reports, p.closedAt, p.proposals!.juno!.state, p.proposals!.juno!.line], [undefined, undefined, 'proposed-failed', 'no plates anywhere']);
  const at = p.proposals!.juno!.at;

  clock.t += 10 * 60_000 - 1;
  await done(b, id, 'failed', 'no plates anywhere');
  p = b.read()[0]!;
  assert.deepEqual([p.proposals!.juno!.at, p.proposals!.juno!.times], [at, 2], 'the same words again are not stored again');
  assert.equal(events.filter((e) => e.kind === 'order_proposed').length, 1);
  assert.equal((await toLead(b)).length, 1);

  await done(b, id, 'done', 'machines stand');
  assert.equal(b.read()[0]!.proposals!.juno!.state, 'proposed-done');
  assert.equal((await toLead(b)).length, 1, 'within 10 minutes of the last word to the lead');
  clock.t += 1;
  await done(b, id, 'done', 'machines stand and run');
  assert.equal((await toLead(b)).length, 2);
  assert.equal((await b.orders('juno')).length, 1);
  await b.editPlan('human:lead', id, 'NOW juno: plates to the mall, today');
  assert.equal(b.read()[0]!.proposals, undefined);
});

test('a done that the game confirms closes an order of the lead; an owner order closes by the word as before', async () => {
  const { b } = make();
  const measured = await order(b, 'NOW juno: 10 iron-plate per minute'), owner = await order(b, 'NOW juno: clear the belt', 'human:kit');
  const ok = await b.report(measured, 'juno', 'done', 'it runs', undefined, { state: 'reached', said: '12 of 10 iron-plate a minute' });
  assert.ok(ok.ok && !ok.proposed);
  assert.notEqual(b.read().find((p) => p.id === measured)!.closedAt, undefined);
  assert.deepEqual(await done(b, owner, 'failed', 'no belt there'), { ok: true, reported: owner });
  assert.notEqual(b.read().find((p) => p.id === owner)!.closedAt, undefined);
});

test('the end of a task with done proposes too', async () => {
  const { b } = make();
  const id = await order(b, 'NOW juno: clear the belt');
  await b.orderTaskEnded(id, 'juno', { status: 'done', reason: 'cleared' });
  assert.equal((await b.orders('juno')).length, 1);
  assert.equal(b.read()[0]!.proposals!.juno!.state, 'proposed-done');
});

const charter: Charter = { name: 'tiny', version: 1, text: 'Collect.', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] };
const CHANGED = [{ role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'insert_into', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"ok":true}' }] }];

/** One agent on a real board for so many game minutes. Each task of the order lasts a minute and gets work done; act says what it reports. Returns when the tasks began, in minutes. */
async function play(t: { mock: { method: any } }, minutes: number, act: (n: number) => { propose?: 'done' | 'failed' | boolean; claim?: FinishClaim; /** false: the task of the order only looked. */ work?: boolean }, each?: (min: number, board: Board) => Promise<void>, order = 'clear the belt', cap = 40, during?: (mine: boolean, opts: { ordered?: () => Promise<string | undefined> }, pass: (ms: number) => void, board: Board) => Promise<void | FinishClaim>, extra: Partial<DriverOptions> = {}) {
  const dir = tmp(), T0 = Date.now(), ac = new AbortController();
  let ms = T0;
  t.mock.method(Date, 'now', () => ms);
  const board = new Board(dir, { now: () => ms }), tick = () => Math.floor((ms - T0) * 0.06);
  assert.ok((await board.postHuman('human:lead', 'juno', [order])).ok);
  const tasks: number[] = [], prompts: string[] = [], others: number[] = [], sides: string[] = [], turns: [number, number][] = [], orderTurns: [number, number][] = [];
  await runCharter({
    agent: 'juno', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => tick() }, signal: ac.signal, stay: {},
    sleep: async (n: number) => { ms += n; await each?.((ms - T0) / 60_000, board); if (ms - T0 >= minutes * 60_000) ac.abort(new Error('over')); },
    team: new Team({ board, agent: 'juno', charter, now: () => ms }),
    orders: async () => (await board.orders('juno')).map((p) => `${p.id}: ${p.text}`),
    orderEnded: (id, claim, text, needs) => board.orderTaskEnded(id, 'juno', claim, text, needs),
    ...extra,
    runOne: async (prompt: string, _tracer: unknown, opts: any) => {
      const mine = /Your task now is this order/.test(prompt);
      const said = await during?.(mine, opts ?? {}, (n) => { ms += n; }, board);
      if (mine) { tasks.push((ms - T0) / 60_000); prompts.push(prompt); } else { others.push((ms - T0) / 60_000); sides.push(prompt); }
      const from = (ms - T0) / 60_000;
      ms += mine ? 60_000 : 5000;
      turns.push([from, (ms - T0) / 60_000]);
      if (mine) orderTurns.push(turns.at(-1)!);
      if (!mine && process.env.DBG) console.log(from.toFixed(2), prompt.slice(0, 200).replace(/\n/g, ' | '));
      await each?.((ms - T0) / 60_000, board);
      if (ms - T0 >= minutes * 60_000 || tasks.length > cap) ac.abort(new Error('over'));
      if (!mine) return { kind: said ? 'claim' : 'done', ...(said ? { claim: said } : {}), steps: 1, costUsd: 0, text: '', problem: false, messages: CHANGED } as any;
      const a = act(tasks.length), id = board.read()[0]!.id;
      if (a.propose) await board.report(id, 'juno', a.propose === 'done' ? 'done' : 'failed', 'no belt there');
      return { kind: 'done', steps: 1, costUsd: 0, text: '', problem: false, messages: a.work === false ? [] : CHANGED, ...(a.claim ? { claim: a.claim } : {}) } as any;
    },
  } as DriverOptions);
  return { tasks, prompts, board, others, sides, turns, orderTurns };
}

/** The longest time in minutes without a model turn, to the end of the hour. */
/** The most order turns in the hour of an order that is never met: the rest grows 1, 2, 5, 10 minutes. */
const MOST_NEVER = 9;
const longestIdle = (turns: [number, number][], end: number): number => Math.max(...turns.map(([from], i) => from - (turns[i - 1]?.[1] ?? 0)), end - turns.at(-1)![1]);

test('one hour, the lead silent: a failed proposal followed by goes_on turns leaves the order at work', async (t) => {
  const { tasks } = await play(t, 60, (n) => ({ ...(n === 1 ? { propose: true } : {}), claim: { status: 'goes_on', reason: 'more to do' } }), undefined, undefined, 200);
  t.diagnostic(`order turns ${tasks.length}`);
  assert.ok(tasks.length >= 55, `order turns ${tasks.length}`);
});

test('one hour, the lead silent: after a done proposal on a prose order other work goes on at its pace', async (t) => {
  const { tasks, others, turns } = await play(t, 60, () => ({ claim: { status: 'done', reason: 'belt cleared' } }), undefined, 'keep the mall tidy', 200);
  const idle = longestIdle(turns, 60);
  t.diagnostic(turns.map(([a, b]) => `${a.toFixed(1)}-${b.toFixed(1)}${tasks.includes(a) ? 'O' : ''}`).join(' '));
  t.diagnostic(`order turns ${tasks.length}, other turns ${others.length}, longest idle ${idle.toFixed(2)} min`);
  assert.ok(others.length >= 40 && idle <= 2, `other turns ${others.length}, longest idle ${idle}`);
});

test('blocked, then a proposal two minutes later: both reach the lead', async () => {
  const { b, clock } = make();
  const id = await order(b, 'NOW juno: plates to the mall');
  await b.orderTaskEnded(id, 'juno', { status: 'blocked', reason: 'no plates' });
  clock.t += 2 * 60_000;
  await done(b, id, 'failed', 'no plates anywhere');
  const got = await toLead(b);
  assert.equal(got.length, 2, got.join(' / '));
});

test('removing an order with a proposal confirms it: the claims end, look-back reads it as reported; the listing shows it before', async () => {
  const { b, events } = make();
  const id = await order(b, 'NOW juno: a belt from 0, 0 to 9, 0');
  await b.claimArea('juno', { x1: 0, y1: 0, x2: 10, y2: 2 }, 'belt');
  await done(b, id, 'done', 'belt laid');
  assert.equal(b.read()[0]!.proposals!.juno!.state, 'proposed-done');
  assert.equal((await b.list('juno')).claims.length, 1, 'the proposal releases nothing');
  assert.match(orderLines(b.read(), 1_000_000)[0]!, new RegExp(`^${id} juno 0s proposed-done: a belt .*\\| juno proposed-done: belt laid`));
  assert.ok((await b.removePlan('human:lead', id)).ok);
  assert.deepEqual((await b.list('juno')).claims, []);
  assert.deepEqual(events.filter((e) => e.kind === 'order_reported').map((e) => [e.agent, e.plan, e.status, e.text]), [['juno', id, 'done', 'belt laid']]);
  const r = emptyRecords();
  for (const e of events) takeEvent(r, e);
  assert.equal(lastOrder(r, 'juno', 2_000_000)?.end?.how, 'reported done by you');
});

test('after a proposal by board_done the order rests 10 minutes, though the task did work (not one that ends goes_on); the next task is told', async (t) => {
  const { tasks, prompts } = await play(t, 35, () => ({ propose: true }));
  assert.ok(tasks.length >= 3 && tasks.length <= 4, `tasks at ${tasks}`);
  for (let i = 1; i < tasks.length; i++) assert.ok(tasks[i]! - tasks[i - 1]! >= 10, `tasks at ${tasks}`);
  assert.match(prompts[1]!, /is with the lead and the order stays yours/);
});

test('one hour, the lead silent: an order proposed done is never served again, and the waiting goal is given', async (t) => {
  const { tasks, others, board } = await play(t, 60, () => ({ claim: { status: 'done', reason: 'belt cleared' } }), undefined, undefined, 500);
  assert.equal(tasks.length, 1, `tasks at ${tasks}`);
  assert.ok(others.length >= 40, `other turns ${others.length}`);
  assert.equal(board.read()[0]!.closedAt, undefined);
});

test('a newer order that is proposed done replaces nothing: the older blocked one is served again', async (t) => {
  let posted = false;
  const { prompts } = await play(t, 60, (n) => ({ claim: n === 2 ? { status: 'done', reason: 'belt laid' } : BLOCKED, work: false }), async (min, board) => {
    if (min >= 1.5 && !posted) { posted = true; assert.ok((await board.addPlan('human:lead', 'NOW juno: lay the belt')).ok); }
  });
  const what = prompts.map((p) => (/Your task now is this order[^\n]*?lay the belt/.test(p) ? 'new' : 'old'));
  assert.deepEqual(what.slice(0, 2), ['old', 'new']);
  assert.ok(what.slice(2).includes('old'), what.join());
  assert.equal(what.slice(2).includes('new'), false, what.join());
});

test('a message of the lead ends the rest, whatever it says', async (t) => {
  let sent = false;
  const { tasks } = await play(t, 9, (n) => (n === 1 ? { propose: true } : { claim: { status: 'blocked', reason: 'the gate is shut and no key' }, work: false }), async (min, board) => {
    if (min >= 4 && !sent) { sent = true; await board.message('lead', 'juno', 'no, go on'); }
  });
  assert.ok(tasks[1]! >= 4 && tasks[1]! < 6, `tasks at ${tasks}`);
  assert.ok(tasks[2]! - tasks[1]! < 3, `after a word of the lead the next block rests the shortest time: ${tasks}`);
});

const BLOCKED: FinishClaim = { status: 'blocked', reason: 'the pipe tile at -156, 101 cannot be placed' };

/** Reasons that name different things, one after the other. */
const other = (n: number): FinishClaim => ({ status: 'blocked', reason: `no ${['steel plate', 'rocket fuel', 'copper cable'][n % 3]}` });

test('one hour, the lead silent: work and blocks with different reasons keep the order going', async (t) => {
  for (const [name, least, act] of [
    ['goes_on with work, then blocked without', 40, (n: number) => (n % 2 ? { claim: { status: 'goes_on' as const, reason: 'more to do' } } : { claim: other(n / 2), work: false })],
    ['every turn blocked after work, another reason each time', 30, (n: number) => ({ claim: other(n) })], // a turn of a minute and a rest of a minute: 30
  ] as const) {
    const { tasks, turns, prompts } = await play(t, 60, act, undefined, undefined, 500);
    const idle = longestIdle(turns, 60);
    t.diagnostic(`${name}: order turns ${tasks.length}, longest idle ${idle.toFixed(2)} min`);
    assert.ok(tasks.length >= least && idle <= 2, `${name}: ${tasks.length} turns, longest idle ${idle}`);
    if (least === 30) assert.match(prompts[1]!, /last task on it ended as blocked(: "no rocket fuel"| \(the newest report above\))\. Try another way or another step of the order, not the same call again\./);
  }
});

test('one hour, the lead silent: the same block after a little work each time backs off all the same', async (t) => {
  const { tasks, others } = await play(t, 60, () => ({ claim: BLOCKED }), undefined, undefined, 500);
  t.diagnostic(`order turns ${tasks.length}, other turns ${others.length}`);
  assert.ok(tasks.length <= 10 && others.length <= 30, `${tasks.length} turns, ${others.length} other`);
});

test('one hour, the lead silent: an order that is never met gets at most 9 turns, and the only other model calls are the side turns', async (t) => {
  const { tasks, others, orderTurns } = await play(t, 60, () => ({ claim: BLOCKED, work: false }), undefined, undefined, 500);
  t.diagnostic(`order turns ${tasks.length} at ${tasks.map((x) => x.toFixed(0))} (${orderTurns.length}), other turns ${others.length}`);
  assert.ok(tasks.length <= MOST_NEVER, `order turns ${tasks.length}`);
  assert.ok(others.length > 0 && others.length <= 25, `side turns ${others.length}`); // one at each rest, else one in 3 minutes
});

test('an order reported done that the board keeps as a note is not given again before a word of the lead', async (t) => {
  let sent: number | undefined;
  const { tasks } = await play(t, 40, () => ({ claim: { status: 'done', reason: 'no, Fulgora cannot: nothing built' } }), async (min, board) => {
    if (min >= 30 && sent === undefined) { sent = min; await board.message('lead', 'juno', 'no, read it again'); }
  });
  assert.equal(tasks.filter((x) => x < 30).length, 1, `tasks at ${tasks}`);
  assert.ok(tasks[1]! >= 30, `tasks at ${tasks}`);
});

test('a side turn beside a waiting order is told to end once the order may go on', async (t) => {
  const told: (string | undefined)[] = [];
  await play(t, 12, () => ({ claim: BLOCKED, work: false }), undefined, undefined, 40, async (mine, opts, pass) => {
    if (mine || told.length) return;
    told.push(await opts.ordered?.());
    pass(3 * 60_000);
    told.push(await opts.ordered?.());
  });
  assert.equal(told[0], undefined);
  assert.match(told[1] ?? '', /may go on now/);
});

test('a side turn beside a waiting order is told to end when the lead answers its report', async (t) => {
  const told: (string | undefined)[] = [];
  await play(t, 12, () => ({ propose: 'failed', work: false }), undefined, undefined, 40, async (mine, opts, _pass, board) => {
    if (mine || told.length) return;
    told.push(await opts.ordered?.());
    await board.message('lead', 'juno', 'the pipe is there now');
    told.push(await opts.ordered?.());
  });
  assert.equal(told[0], undefined);
  assert.match(told[1] ?? '', /may go on now/);
});

test('a science side turn beside a goes_on order is not asked for it and has the leash', async (t) => {
  const { sides } = await play(t, 20, () => ({ claim: { status: 'goes_on', reason: 'a part stands' }, work: false }), undefined, undefined, 40, undefined,
    { science: async () => ({ text: 'Science is held back.', done: async () => {} }) });
  const science = sides.filter((p) => p.includes('Science is held back.'));
  assert.ok(science.length > 0, 'no science turn');
  assert.deepEqual(sides.filter((p) => p.includes('Your FIRST job')), []);
  assert.match(science[0]!, /other useful work while your order p1 rests/);
});

test('the rest after blocked grows 1, 2, 5, 10 minutes; work sets it back only with another reason', async (t) => {
  // task 1 and 6 do work with the same reason, from task 7 on the reason is another one, and task 7 does work
  const { orderTurns } = await play(t, 70, (n) => ({ claim: n < 7 ? BLOCKED : other(0), work: n === 1 || n === 6 || n === 7 }), undefined, undefined, 500);
  const gaps = orderTurns.slice(1).map(([from], i) => from - orderTurns[i]![1]);
  t.diagnostic(gaps.map((x) => x.toFixed(2)).join(' '));
  for (const [i, min] of [1, 2, 5, 10, 10, 10, 1, 2, 5].entries()) assert.ok(gaps[i]! >= min - 0.001 && gaps[i]! < min + 0.6, `rest ${i + 1}: ${gaps[i]}`);
});

test('a lead order that arrives during a rest starts within a minute', async (t) => {
  let sent: number | undefined;
  const { tasks, prompts } = await play(t, 15, () => ({ claim: BLOCKED, work: false }), async (min, board) => {
    if (min >= 4 && sent === undefined) { sent = min; assert.ok((await board.postHuman('human:lead', 'juno', ['lay the belt'])).ok); }
  });
  const at = tasks[prompts.findIndex((p) => p.includes('lay the belt'))]!;
  assert.ok(at - sent! <= 1, `sent ${sent}, begun ${at}`);
});

// Read live by three agents as "the order cannot be reached": the words of a side turn, for their three situations.
const LIMIT_ON_ORDER = /go no farther|order comes back to you:|cannot (move|reach|go)|beyond the \d+|do a step of it/i;
for (const [who, order] of [
  ['otto, a field 230 tiles west', 'mine the field at -1023,-176'],
  ['otto, packs with no machine near', 'make military-science-pack at the machines at -1100,-197'],
  ['juno, a place on another planet', 'build the farm on Gleba at -193,112'],
] as const) {
  test(`a side turn puts no limit on the order (${who}), and the order's turn has no distance`, async (t) => {
    const { sides, prompts, board } = await play(t, 12, () => ({ claim: BLOCKED, work: false }), undefined, order, 40, undefined,
      { science: async () => ({ text: 'Science is held back.', done: async () => {} }) });
    const side = sides.filter((p) => p.includes('Science is held back.'));
    assert.ok(side.length > 0, 'no side turn');
    for (const p of sides) assert.doesNotMatch(p, LIMIT_ON_ORDER);
    assert.match(side[0]!, /other useful work while your order p1 rests\. Nothing of that order is to be done or reported now/);
    assert.match(side[0]!, /keep this other work within 150 tiles of .*\. That distance is for this turn, not for the order: going to a place an order names, on this planet or another, is part of that order's own turn\./);
    for (const p of prompts) assert.doesNotMatch(p, /\d+ tiles of|other useful work|to be done or reported/i);
    assert.equal(board.read()[0]!.closedAt, undefined);
  });
}

test('finish_task blocked in a side turn is not recorded on the waiting order', async (t) => {
  const ended: string[] = [];
  let sides = 0;
  const { board } = await play(t, 12, () => ({ claim: { status: 'goes_on', reason: 'a part stands' }, work: false }), undefined, undefined, 40, async (mine) => { if (mine) return; sides++; return { status: 'blocked', reason: 'order p1 cannot move from here' }; },
    { science: async () => ({ text: 'Science is held back.', done: async () => {} }), orderEnded: async (_id, claim) => { ended.push(claim.status); } });
  assert.ok(sides > 0);
  assert.ok(ended.every((s) => s === 'goes_on'), ended.join());
  assert.equal(board.read()[0]!.notes, undefined);
});
