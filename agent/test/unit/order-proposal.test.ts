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
async function play(t: { mock: { method: any } }, minutes: number, act: (n: number) => { propose?: boolean; claim?: FinishClaim }, each?: (min: number, board: Board) => Promise<void>) {
  const dir = tmp(), T0 = Date.now(), ac = new AbortController();
  let ms = T0;
  t.mock.method(Date, 'now', () => ms);
  const board = new Board(dir, { now: () => ms }), tick = () => Math.floor((ms - T0) * 0.06);
  assert.ok((await board.postHuman('human:lead', 'juno', ['clear the belt'])).ok);
  const tasks: number[] = [], prompts: string[] = [];
  await runCharter({
    agent: 'juno', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => tick() }, signal: ac.signal, stay: {},
    sleep: async (n: number) => { ms += n; await each?.((ms - T0) / 60_000, board); if (ms - T0 >= minutes * 60_000) ac.abort(new Error('over')); },
    team: new Team({ board, agent: 'juno', charter, now: () => ms }),
    orders: async () => (await board.orders('juno')).map((p) => `${p.id}: ${p.text}`),
    orderEnded: (id, claim, text, needs) => board.orderTaskEnded(id, 'juno', claim, text, needs),
    runOne: async (prompt: string) => {
      const mine = /Your task now is this order/.test(prompt);
      if (mine) { tasks.push((ms - T0) / 60_000); prompts.push(prompt); }
      ms += mine ? 60_000 : 5000;
      await each?.((ms - T0) / 60_000, board);
      if (ms - T0 >= minutes * 60_000 || tasks.length > 40) ac.abort(new Error('over'));
      if (!mine) return { kind: 'done', steps: 1, costUsd: 0, text: '', problem: false, messages: [] };
      const a = act(tasks.length), id = board.read()[0]!.id;
      if (a.propose) await board.report(id, 'juno', 'failed', 'no belt there');
      return { kind: 'done', steps: 1, costUsd: 0, text: '', problem: false, messages: CHANGED, ...(a.claim ? { claim: a.claim } : {}) } as any;
    },
  } as DriverOptions);
  return { tasks, prompts, board };
}

test('after a proposal by board_done the order rests 10 minutes, though the task did work; the next task is told', async (t) => {
  const { tasks, prompts } = await play(t, 35, () => ({ propose: true, claim: { status: 'goes_on', reason: 'more to do' } }));
  assert.ok(tasks.length >= 3 && tasks.length <= 4, `tasks at ${tasks}`);
  for (let i = 1; i < tasks.length; i++) assert.ok(tasks[i]! - tasks[i - 1]! >= 10, `tasks at ${tasks}`);
  assert.match(prompts[1]!, /is with the lead and the order stays yours/);
});

test('a finish_task done on a lead order rests the same way', async (t) => {
  const { tasks, board } = await play(t, 25, () => ({ claim: { status: 'done', reason: 'belt cleared' } }));
  assert.ok(tasks.length >= 2 && tasks.length <= 3, `tasks at ${tasks}`);
  assert.equal(board.read()[0]!.closedAt, undefined);
});

test('a message of the lead ends the rest, whatever it says', async (t) => {
  let sent = false;
  const { tasks } = await play(t, 9, (n) => (n === 1 ? { propose: true } : { claim: { status: 'blocked', reason: 'the gate is shut and no key' } }), async (min, board) => {
    if (min >= 4 && !sent) { sent = true; await board.message('lead', 'juno', 'no, go on'); }
  });
  assert.ok(tasks.length === 2 && tasks[1]! >= 4 && tasks[1]! < 6, `tasks at ${tasks}`);
});
