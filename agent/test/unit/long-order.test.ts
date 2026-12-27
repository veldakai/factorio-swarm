// Unit: one job is one order: its agent gets the whole text, lists and other agents the first line.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { orderLines, postOrders, LEAD } from '../../../rig/src/orders.ts';
import { Board, ORDER_CHARS } from '../../src/board.ts';
import { goOnText } from '../../src/order-pace.ts';
import { runCharter } from '../../src/driver.ts';
import { urgentOrder } from '../../src/order-watch.ts';
import type { Charter } from '../../src/goals.ts';
import { createTracer } from '../../src/trace.ts';

const AGENTS = ['kit', 'juno', 'mira'];
const LINES = ['Move the iron line north:', '1. pick up the belt from 10, 4 to 30, 4', '2. lay it from 10, -6 to 30, -6 going east', '3. move the drills at 12, -4 and 16, -4', '4. plates must arrive at the chest at 31, -6'];
const JOB = LINES.join('\n');
const rest = /pick up the belt|lay it from|plates must arrive/;

async function withBoard(f: (b: Board) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'long-order-'));
  try {
    const b = new Board(dir);
    for (const a of AGENTS) await b.standing(a, { x: 0, y: 0, alive: true });
    await f(b);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const texts = async (b: Board, agent: string) => (await b.orders(agent)).map((p) => `${p.id}: ${p.text}`);

test('a 5-line order: whole for its agent, first line in lists and for the others; noted and done work on it', () => withBoard(async (b) => {
  const out = await postOrders(b, 'kit', ['  ' + JOB.replace(/\n/g, '  \r\n\n') + '\n'], false);
  assert.deepEqual(out, [`p1 NOW kit: ${LINES[0]} [+4 more lines]`]);
  assert.equal((await b.orders('kit'))[0]!.text, 'NOW kit: ' + JOB);
  assert.ok((await b.planLines('kit'))[0]!.includes(JSON.stringify('NOW kit: ' + JOB)), 'whole in board_list');
  for (const who of ['juno', 'mira']) {
    for (const seen of [(await b.planLines(who)).join(), await b.summary(who)]) { assert.match(seen, /Move the iron/); assert.doesNotMatch(seen, rest); }
  }
  assert.doesNotMatch(await b.summary('kit'), rest, 'the text of a turn does not repeat it');
  assert.ok((await b.note('p1', 'kit', 'belt waits')).ok);
  const listed = orderLines(b.read(), Date.now())[0]!;
  assert.match(listed, /^p1 kit \S+ noted: Move the iron line north: \[\+4 more lines\] \| note kit: belt waits$/);
  assert.ok((await b.report('p1', 'kit', 'done', 'all moved', 'NOW kit: ' + JOB, { state: 'reached', said: 'seen' })).ok);
  assert.deepEqual(await b.orders('kit'), []);
}));

test('the lead reads 600 characters of a note and of a report, the prompts of agents 200', () => withBoard(async (b) => {
  await postOrders(b, 'kit', ['clear the belts'], false);
  const why = 'Line 2 is blocked: ' + 'n'.repeat(560) + ' no steel in any chest', long = why.slice(0, 600);
  assert.equal(long.length, 600);
  assert.ok((await b.note('p1', 'kit', why + ' and more')).ok);
  assert.ok(orderLines(b.read(), Date.now())[0]!.endsWith(`note kit: ${long}`), 'whole for the lead');
  for (const seen of [(await b.planLines('juno')).join(), (await b.planLines('kit')).join(), goOnText([long], false)]) {
    assert.ok(seen.includes(JSON.stringify(long.slice(0, 200) + '...')), seen);
    assert.ok(!seen.includes(long.slice(0, 201)));
  }
  assert.ok(goOnText(['x'.repeat(200)], false).includes(JSON.stringify('x'.repeat(200))), 'exactly 200 is not cut');
  assert.ok((await b.report('p1', 'kit', 'failed', why)).ok);
  assert.equal(b.read()[0]!.proposals!.kit!.line, long);
}));

test('an URGENT long order is urgent by its first word; a single long line is cut at 200 in lists', () => withBoard(async (b) => {
  await postOrders(b, 'mira', ['URGENT\n' + JOB, 'z'.repeat(ORDER_CHARS)], false);
  const [urgent] = await texts(b, 'mira');
  assert.ok(urgentOrder(urgent!));
  assert.match(await b.summary('kit'), /"NOW mira: URGENT\.\.\."/);
  assert.match(orderLines(b.read(), Date.now())[1]!, new RegExp(`: z{200}\\.\\.\\.$`));
}));

test('board_list of 14 long orders: the newest URGENT one is whole', () => withBoard(async (b) => {
  const body = (n: number) => `job ${n}:\n` + 'x'.repeat(600);
  await postOrders(b, 'kit', [...Array.from({ length: 13 }, (_, i) => body(i + 1)), 'URGENT\n' + body(14)], false);
  const seen = (await b.planLines('kit')).join('\n');
  assert.ok(seen.includes(JSON.stringify('NOW kit: URGENT\n' + body(14))), 'the urgent one whole');
  assert.ok(seen.includes(JSON.stringify('NOW kit: ' + body(1))), 'then the others as posted');
  assert.ok(!seen.includes(JSON.stringify('NOW kit: ' + body(13))), 'the cap cuts the last');
}));

test('the task of a one-line order says nothing of several lines', () => withBoard(async (b) => {
  await postOrders(b, 'kit', ['move the iron belt'], false);
  const prompts: string[] = [], ctl = new AbortController();
  let sleeps = 0;
  await runCharter({
    agent: 'kit', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 }, signal: ctl.signal,
    orders: () => texts(b, 'kit'), stay: { chatWaiting: async () => false, waitMs: 0, say: async () => {} },
    sleep: async () => { if (++sleeps >= 3) ctl.abort(); },
    runOne: async (goal) => { prompts.push(goal); if (prompts.length >= 3) ctl.abort(); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [] } as any; },
  });
  const task = prompts.find((p) => /Your task now is this order/.test(p))!;
  assert.ok(task.includes('move the iron belt'), task);
  assert.doesNotMatch(task, /work every line/);
}));

test('a human edit keeps the lines and refuses a longer order with its number of characters', () => withBoard(async (b) => {
  await postOrders(b, 'kit', ['old'], false);
  assert.deepEqual(await b.editPlan(LEAD, 'p1', 'NOW kit: ' + 'y'.repeat(901)), { ok: false, reason: 'the order is 901 characters; the limit is 900; nothing was changed' });
  assert.ok((await b.editPlan(LEAD, 'p1', 'NOW kit: ' + JOB)).ok);
  assert.equal((await b.orders('kit'))[0]!.text, 'NOW kit: ' + JOB);
}));

test('a board file written with short orders loads as before', () => withBoard(async (b) => {
  const file = path.join(b.dir, 'board.json'), state = JSON.parse(fs.readFileSync(file, 'utf8'));
  state.seq = 7;
  state.plans = [{ id: 'p7', by: LEAD, text: 'NOW kit: move the iron belt', at: 1 }];
  fs.writeFileSync(file, JSON.stringify(state));
  assert.deepEqual(await texts(b, 'kit'), ['p7: NOW kit: move the iron belt']);
  assert.ok((await b.summary('kit')).includes('"NOW kit: move the iron belt"'));
  assert.match(orderLines(b.read(), 2)[0]!, /^p7 kit 0s open: move the iron belt$/);
}));

const fuel = { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } as const;
const charter: Charter = { name: 'one', version: 1, text: 'Keep a drill fuelled.', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [{ id: 'fuel', title: 'A drill with coal', kind: 'task', check: fuel }] }] };

test('the driver puts the whole order in the task of its agent, and only the next one whole above a goal', () => withBoard(async (b) => {
  await postOrders(b, 'kit', [JOB, 'second job:\nsecond detail'], false);
  const prompts: string[] = [], ctl = new AbortController();
  let sleeps = 0;
  await runCharter({
    agent: 'kit', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 }, signal: ctl.signal,
    orders: () => texts(b, 'kit'), stay: { chatWaiting: async () => false, waitMs: 0, say: async () => {} },
    sleep: async () => { if (++sleeps >= 3) ctl.abort(); },
    runOne: async (goal) => { prompts.push(goal); if (prompts.length >= 3) ctl.abort(); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [] } as any; },
  });
  const task = prompts.find((p) => /Your task now is this order/.test(p) && p.includes('Move the iron'))!;
  assert.ok(task.includes(JSON.stringify('p1: NOW kit: ' + JOB)), task);
  assert.equal(task.split('plates must arrive').length, 2, 'once');
  assert.match(task, /work every line; report done only when each line is done, else call finish_task with status blocked and name the open line\./);
  const above = prompts.filter((p) => /FIRST job/.test(p) && !/Your task now/.test(p));
  for (const p of above) assert.ok(!(p.includes('plates must arrive') && p.includes('second detail')), 'one whole order at most');
}));
