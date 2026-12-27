// A NOW order is worked once: the report, what leaves the prompt, what the human still sees, the repeat hint and the event.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, planText, MAX_PLANS, REPORT_KEEP_MS, SECOND_MS, type BoardEvent } from '../../src/board.ts';
import { boardTools, withBoard, ORDER_REPEAT_MS } from '../../src/board-tools.ts';
import { ToolRegistry, finishTask, type Tool } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

function make() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'order-')), clock = { t: 1_000_000 }, events: BoardEvent[] = [];
  const b = new Board(dir, { now: () => clock.t, onEvent: (e) => events.push(e) });
  return { b, clock, events, rm: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const order = async (b: Board, text: string) => ((await b.addPlan('human:owner', text)) as { plan: { id: string } }).plan.id;

test('board_done with a plan id reports the order: it leaves the prompt, the human reads it for 30 minutes, then it goes', async () => {
  const { b, clock, events, rm } = make();
  const id = await order(b, 'NOW juno: clear the belt');
  const done = boardTools(b, 'juno').find((t) => t.name === 'board_done')!;
  assert.deepEqual(await done.run(fakeHands().hands, { id, status: 'failed', reason: 'no belt there' }), { ok: true, reported: id });
  assert.deepEqual(await b.orders('juno'), []);
  assert.doesNotMatch(await b.summary('juno'), /clear the belt/);
  assert.doesNotMatch(await b.summary('mira'), /clear the belt/);
  assert.match(planText((await b.plans())[0]!), /NOW juno: clear the belt \| reported by juno \d\d:\d\d: cannot be done: no belt there/);
  assert.deepEqual(events.filter((e) => e.kind === 'order_reported').map((e) => [e.agent, e.plan, e.status]), [['juno', id, 'failed']]);
  assert.equal((await b.report(id, 'juno', 'done', 'again')).ok, false);
  clock.t += REPORT_KEEP_MS - 1;
  assert.equal((await b.plans()).length, 1);
  clock.t += 1;
  assert.equal((await b.plans()).length, 0);
  rm();
});

test('an order for all leaves only those who reported, and closes when every active agent did', async () => {
  const { b, rm } = make();
  await b.heartbeat('juno'); await b.heartbeat('mira');
  await b.list('operator');
  const id = await order(b, 'NOW: to the boilers');
  assert.ok((await b.report(id, 'juno', 'done', 'fuelled')).ok);
  assert.equal((await b.orders('juno')).length, 0);
  assert.equal((await b.orders('mira')).length, 1);
  assert.equal((await b.plans())[0]!.closedAt, undefined);
  assert.ok((await b.report(id, 'mira', 'done', 'fuelled too')).ok);
  assert.notEqual((await b.plans())[0]!.closedAt, undefined);
  rm();
});

test('only an order of this agent can be reported; a reported one takes no place; an edited one is new', async () => {
  const { b, rm } = make();
  const other = await order(b, 'NOW mira: belts'), plain = await order(b, 'ore to module 1');
  assert.equal((await b.report(other, 'juno', 'done', 'x')).ok, false);
  assert.equal((await b.report(plain, 'juno', 'done', 'x')).ok, false);
  const id = await order(b, 'NOW juno: a');
  await b.report(id, 'juno', 'done', 'x');
  for (let i = 0; i < MAX_PLANS - 1; i++) assert.ok((await b.addPlan(`human:h${i}`, 'p')).ok);
  assert.equal((await b.addPlan('human:z', 'over')).ok, false);
  assert.ok((await b.plans()).some((p) => p.id === id));
  await b.editPlan('human:owner', id, 'NOW juno: b');
  assert.equal((await b.orders('juno')).length, 1);
  rm();
});

const belt: Tool = { name: 'clear_belt', description: 'x', effect: 'global', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, run: async () => ({ ok: true }) };
function wired(b: Board) {
  const reg = new ToolRegistry();
  reg.add(belt, finishTask);
  const { tools } = withBoard(reg, b, 'juno');
  return (name: string, input: Record<string, unknown>) => tools.get(name)!.run(fakeHands().hands, input) as Promise<{ ok: boolean; hint?: string }>;
}

test('no "looks done" hint after a dry run, a result with more to do or one that built nothing', async () => {
  const { b, rm } = make();
  let out: Record<string, unknown> = {};
  const reg = new ToolRegistry();
  reg.add({ ...belt, run: async () => ({ ok: true, ...out }) });
  const tool = withBoard(reg, b, 'juno').tools.get('clear_belt')!;
  await order(b, 'NOW juno: lay the pipe');
  const twice = async (input: Record<string, unknown>) => { await tool.run(fakeHands().hands, input); return ((await tool.run(fakeHands().hands, input)) as { hint?: string }).hint; };
  assert.equal(await twice({ dry_run: true }), undefined);
  out = { next: '214 tiles left' };
  assert.equal(await twice({ x: 1 }), undefined);
  out = { placed: {} };
  assert.equal(await twice({ x: 2 }), undefined);
  out = { placed: { pipe: 3 } };
  assert.match((await twice({ x: 3 }))!, /looks done/);
  out = { placed: {}, already_there: 0 };
  assert.equal(await twice({ x: 4 }), undefined);
  out = { placed: {}, already_there: 3 };
  assert.match((await twice({ x: 5 }))!, /looks done/, 'a repeated call of a completed build');
  rm();
});

test('the same successful call twice within 10 minutes with an order open carries the hint', async () => {
  const { b, clock, rm } = make(), call = wired(b);
  await call('clear_belt', { x: 1 });
  assert.equal((await call('clear_belt', { x: 1 })).hint, undefined, 'no order, no hint');
  const id = await order(b, 'NOW juno: clear the belt');
  assert.equal((await call('clear_belt', { x: 1 })).hint, undefined);
  assert.equal((await call('clear_belt', { x: 2 })).hint, undefined);
  clock.t += ORDER_REPEAT_MS;
  assert.equal((await call('clear_belt', { x: 1 })).hint, `this order looks done, report it with board_done (${id})`);
  clock.t += ORDER_REPEAT_MS + 1;
  assert.equal((await call('clear_belt', { x: 1 })).hint, undefined);
  rm();
});

test('finish_task that only mentions an order leaves it open, with the line as a note', async () => {
  const { b, events, rm } = make(), call = wired(b);
  const id = await order(b, 'NOW juno: craft 13 assembling-machine-2, swap the engine machines');
  const reason = `Rebuilt gun turrets. ${id} (13 assembling-machine-2) is not started: it needs about 26 steel and 13 machines, which I do not carry.`;
  await call('finish_task', { status: 'done', reason });
  assert.equal((await b.orders('juno')).length, 1);
  assert.equal(events.some((e) => e.kind === 'order_reported'), false);
  assert.match(planText((await b.plans())[0]!), /note by juno: Rebuilt gun turrets.*not started/);
  assert.match(await b.summary('juno'), /note by juno/);
  rm();
});

test('the end of the order\'s own task: done reports it; blocked or a part not done keeps it open with a note', async () => {
  const { b, rm } = make();
  const id = await order(b, 'NOW juno: craft the machines and swap them');
  for (const claim of [
    { status: 'done', reason: 'Crafted 13 machines; the swap is not done yet.' },
    { status: 'done', reason: 'Crafted them, the swap waits for power.' },
    { status: 'blocked', reason: 'no steel' },
  ] as const) {
    await b.orderTaskEnded(id, 'juno', claim);
    assert.equal((await b.orders('juno')).length, 1, claim.reason);
  }
  assert.equal((await b.plans())[0]!.notes!.length, 3);
  await b.orderTaskEnded(id, 'juno', { status: 'done', reason: 'Crafted 13 machines and swapped them all.' });
  assert.equal((await b.orders('juno')).length, 0);
  rm();
});

test('a reason that says some remain or were not swapped closes nothing', async () => {
  const { b, rm } = make();
  const id = await order(b, 'NOW juno: swap the machines');
  for (const reason of ['Swapped 10, 3 remain.', 'Crafted them but did not swap them.', 'Swapped only 10 of 13.']) {
    await b.orderTaskEnded(id, 'juno', { status: 'done', reason });
    assert.equal((await b.orders('juno')).length, 1, reason);
  }
  await b.orderTaskEnded(id, 'juno', { status: 'done', reason: 'All 13 swapped, none remaining.' });
  assert.equal((await b.orders('juno')).length, 0);
  rm();
});

test('the done of a task made for an older text of the order closes nothing', async () => {
  const { b, rm } = make();
  const id = await order(b, 'NOW juno: a');
  await b.editPlan('human:owner', id, 'NOW juno: b');
  await b.orderTaskEnded(id, 'juno', { status: 'done', reason: 'did a' }, 'NOW juno: a');
  const [open] = await b.orders('juno');
  assert.equal(open?.notes, undefined);
  assert.equal(open?.text, 'NOW juno: b');
  await b.orderTaskEnded(id, 'juno', { status: 'done', reason: 'did b' }, 'NOW juno: b');
  assert.equal((await b.orders('juno')).length, 0);
  rm();
});

test('the board says orders to others are theirs, only where there is one', async () => {
  const { b, rm } = make();
  await order(b, 'NOW juno: clear the belt');
  assert.doesNotMatch(await b.summary('juno'), /theirs/);
  assert.match(await b.summary('kit'), /A NOW order to another is theirs: help only when they ask\./);
  rm();
});

test('calls that rightly repeat never carry the hint', async () => {
  const { b, rm } = make();
  const names = ['insert_into', 'take_from', 'feed_lab', 'put_in_slot', 'refuel_round', 'fight', 'gather', 'mine', 'wait_until', 'chat', 'craft', 'look_at', 'look_around', 'walk_to'];
  const reg = new ToolRegistry();
  reg.add(...names.map((name): Tool => ({ ...belt, name })));
  const { tools } = withBoard(reg, b, 'juno');
  await order(b, 'NOW juno: clear the belt');
  for (const name of names) {
    for (let n = 0; n < 2; n++) assert.equal((await tools.get(name)!.run(fakeHands().hands, {}) as { hint?: string }).hint, undefined, name);
  }
  rm();
});

test('a reworded reason is still the same call', async () => {
  const { b, rm } = make(), call = wired(b);
  const id = await order(b, 'NOW juno: clear the belt');
  await call('clear_belt', { x: 1, reason: 'first try' });
  assert.equal((await call('clear_belt', { x: 1, reason: 'once more' })).hint, `this order looks done, report it with board_done (${id})`);
  rm();
});

test('only an order not yet reported keeps the agent busy at its forward turrets', async () => {
  for (const [state, called] of [[undefined, false], ['done', true], ['failed', true]] as const) {
    const { b, clock, rm } = make(), at = (x: number) => ({ x, y: 0, alive: true, armed: true });
    const hit = { x: 0, y: 0, name: 'gun-turret', tick: 1 }, type = 'entity_under_attack' as const;
    const id = await order(b, 'NOW kit: hold the forward turrets');
    await b.turretLooks('kit', [{ x: 62, y: 0, ammo: 10, tick: 1 }]);
    // forward is judged against the base's known machines
    await b.endFuel('mira', [{ key: 'd', name: 'burner-mining-drill', x: 1000, y: 0, fuel: 1, status: 'working', tick: 1 }]);
    await b.standing('kit', at(60));
    await b.answerAttack('mira', hit, type, at(100));
    if (state) assert.ok((await b.report(id, 'kit', state, 'x')).ok);
    // mira gets there and the damage goes on: the second is wanted
    let v = await b.answerAttack('kit', hit, type, at(60));
    for (let i = 0; i <= SECOND_MS / 5000 + 1; i++) {
      await b.standing('mira', { ...at(20), fighting: true, foes: true });
      await b.standing('kit', at(60));
      v = await b.answerAttack('kit', { ...hit, tick: 2 + i }, type, at(60));
      clock.t += 5000;
    }
    assert.equal(v.call, called, state);
    rm();
  }
});
