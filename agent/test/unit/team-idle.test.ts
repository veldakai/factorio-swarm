// Idle agents take work: an absent teammate's unit is taken over, a present teammate's long unit is helped with, and with nothing else
// to do the agent works ahead (free-play turns, bounded). Stay mode only: an evaluation run does none of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { ABSENT_MS, Board, LONG_HOLD_MS } from '../../src/board.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter } from '../../src/driver.ts';
import type { Charter, Results } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { ScriptedModel, calls, say, type Message } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { FREE_PLAY_EVERY_MS, FREE_PLAY_SLOW_MS, MAX_FREE_NOEFFECT, Team, madeAChange } from '../../src/team.ts';
import { fakeHands } from './helpers.ts';

const inv = (n: string, c: number) => ({ kind: 'state', is: 'inventory_at_least', item: n, count: c }) as const;
const charter: Charter = {
  name: 'two', version: 1, text: 'Two parts: wood, then stone.', profile: {},
  goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
    { id: 'wood-part', title: 'Wood part', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) }] },
    { id: 'stone-part', title: 'Stone part', kind: 'milestone', children: [{ id: 'stone', title: 'Carry 3 stone', kind: 'task', check: inv('stone', 3) }] },
  ] }],
};
const oneUnit: Charter = { ...charter, goals: [{ ...charter.goals[0]!, children: [charter.goals[0]!.children![0]!] }] };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'idle-'));
const notDone: Results = new Map([['wood-part', { status: 'not_done', reason: 'x' }], ['wood', { status: 'not_done', reason: 'no wood in the bag' }]]);
const allDone: Results = new Map([['wood-part', { status: 'done', reason: 'x' }], ['wood', { status: 'done', reason: 'x' }]]);

const setup = (c: Charter = oneUnit) => {
  const dir = tmp(), clock = { t: 1_000_000 };
  const board = new Board(dir, { now: () => clock.t });
  const mk = (agent: string, on = true) => { const t = new Team({ board, agent, charter: c, now: () => clock.t }); t.enableIdleWork(on); return t; };
  return { dir, clock, board, mk };
};

test('an absent holder (no board activity for 3 min, exactly) is taken over with one board line; the returning holder takes other work', async () => {
  const { dir, clock, board, mk } = setup();
  const juno = mk('juno'), pax = mk('pax');
  assert.equal((await juno.assign(new Map())).kind, 'work'); // juno holds wood-part
  clock.t += ABSENT_MS - 1;
  const early = await pax.assign(new Map());
  assert.equal(early.kind, 'help'); // one ms short of the boundary: juno is still taken as present
  clock.t += 1;
  const t = await pax.assign(new Map());
  assert.equal(t.kind, 'work');
  const line = 'pax takes over wood-part from juno: no sign of juno for 3 min';
  assert.equal(t.kind === 'work' && t.tookOver, line);
  const task = (await board.allTasks('pax')).find((x) => x.goal.startsWith('wood-part'))!;
  assert.equal(task.agent, 'pax'); assert.equal(task.state, 'claimed'); assert.equal(task.since, clock.t);
  assert.ok((await board.list('juno')).messages.some((m) => m.from === 'pax' && m.text === line), 'the old holder finds the line');
  assert.equal(board.events('task_takeover').length, 1);
  // juno is back (a fresh process): the unit is held by an active pax, so it helps and does not grab it back
  clock.t += 60_000;
  const back = mk('juno');
  const b1 = await back.assign(new Map());
  assert.equal(b1.kind, 'help'); assert.equal(b1.kind === 'help' && b1.partner, 'pax');
  clock.t += 100_000; // pax stays active by its own board calls
  await board.allTasks('pax');
  assert.equal((await back.assign(new Map())).kind, 'help');
  assert.equal((await board.allTasks('juno')).find((x) => x.goal.startsWith('wood-part'))!.agent, 'pax');
  assert.equal(board.events('task_takeover').length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('without stay mode a silent holder is not taken over (the evaluation path is unchanged)', async () => {
  const { dir, clock, mk } = setup();
  const juno = mk('juno', false), pax = mk('pax', false);
  await juno.assign(new Map());
  clock.t += 10 * ABSENT_MS;
  assert.equal((await pax.assign(new Map())).kind, 'help');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the board refuses a takeover from a holder that was just active, and from oneself', async () => {
  const { dir, clock, board, mk } = setup();
  const pax = mk('pax');
  await pax.assign(new Map()); // posts the unit; pax holds it
  const mine = (await board.allTasks('pax'))[0]!;
  const r = await board.takeOver(mine.id, 'juno', 'wood-part'); // juno takes from pax: pax was just seen
  assert.equal(r.ok, false);
  clock.t += ABSENT_MS;
  assert.equal((await board.takeOver(mine.id, 'pax', 'wood-part')).ok, false); // not from oneself
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a present teammate past 5 minutes: the help names what the board says is missing; at exactly 5 minutes it does not yet', async () => {
  const { dir, clock, board, mk } = setup();
  const juno = mk('juno'), pax = mk('pax');
  await juno.assign(new Map());
  const unit = pax.units[0]!;
  clock.t += LONG_HOLD_MS;
  await board.allTasks('juno'); // juno is active
  const at5 = await pax.helpTurn(unit, 'juno', notDone);
  assert.equal(at5.kind, 'model');
  assert.doesNotMatch(at5.kind === 'model' ? at5.text : '', /has held it/);
  clock.t += 1;
  await board.allTasks('juno');
  const past = await pax.helpTurn(unit, 'juno', notDone);
  assert.match(past.kind === 'model' ? past.text : '', /juno has held it for 5 min; what the board says is missing: Carry 2 wood \(no wood in the bag\)/);
  assert.equal((await pax.assign(new Map())).kind, 'help'); // juno is active: helped, not taken over
  fs.rmSync(dir, { recursive: true, force: true });
});

test('nothing claimable: one free-play turn per 90 s, none after 5 in a row that changed nothing, the board change gives them back', async () => {
  const { dir, clock, board, mk } = setup();
  const juno = mk('juno'), pax = mk('pax');
  await juno.assign(new Map());
  const unit = pax.units[0]!;
  const turn = async (low?: string) => pax.helpTurn(unit, 'juno', allDone, 8, undefined, low);
  const first = await turn('the coal chest is empty');
  assert.equal(first.kind === 'model' && first.job, 'generic');
  const text = first.kind === 'model' ? first.text : '';
  assert.match(text, /Work ahead/); assert.match(text, /wood-part \(held by juno/); assert.match(text, /Two parts: wood, then stone\./);
  assert.match(text, /Low now: the coal chest is empty/); assert.match(text, /without doing juno's unit a second time/); assert.match(text, /board_message/);
  if (first.kind === 'model') await first.done?.({ messages: [] }); // 1 in a row without effect
  clock.t += FREE_PLAY_EVERY_MS - 1;
  const wait = await turn();
  assert.equal(wait.kind, 'idle');
  assert.match(wait.kind === 'idle' ? wait.reason ?? '' : '', /^nothing claimable: juno holds wood-part \d+ min; the next free-play turn is due 90 s after the last/);
  for (let n = 2; n <= MAX_FREE_NOEFFECT; n++) {
    clock.t += n === 2 ? 1 : FREE_PLAY_EVERY_MS;
    const h = await turn();
    assert.equal(h.kind, 'model', 'turn ' + n);
    if (h.kind === 'model') await h.done?.({ messages: [] });
  }
  clock.t += FREE_PLAY_EVERY_MS;
  const spent = await turn();
  assert.equal(spent.kind, 'idle');
  assert.match(spent.kind === 'idle' ? spent.reason ?? '' : '', /nothing claimable: juno holds wood-part \d+ min; free-play turns exhausted/);
  clock.t += FREE_PLAY_SLOW_MS - FREE_PLAY_EVERY_MS - 1;
  assert.equal((await turn()).kind, 'idle');
  clock.t += 1; // exhausted turns come once per FREE_PLAY_SLOW_MS, never not at all
  const slow = await turn();
  assert.equal(slow.kind, 'model');
  if (slow.kind === 'model') await slow.done?.({ messages: [] });
  clock.t += FREE_PLAY_EVERY_MS;
  assert.equal((await turn()).kind, 'idle', 'still exhausted');
  await board.message('juno', 'pax', 'I need the furnace fuelled', null); // the board changed
  assert.equal((await turn()).kind, 'model');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a free-play turn that moved an item or placed something resets the no-effect count; the tool results decide', () => {
  const call = (id: string, name: string): Message => ({ role: 'assistant', content: [{ type: 'tool_use', id, name, input: {} }] });
  const res = (id: string, content: unknown, is_error = false): Message => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify(content), ...(is_error ? { is_error } : {}) }] });
  assert.equal(madeAChange([call('1', 'insert_into'), res('1', { ok: true })]), true);
  assert.equal(madeAChange([call('1', 'place'), res('1', { ok: true })]), true);
  assert.equal(madeAChange([call('1', 'build_plan'), res('1', { ok: true })]), true);
  assert.equal(madeAChange([call('1', 'pad_request'), res('1', { ok: true })]), true);
  assert.equal(madeAChange([call('1', 'insert_into'), res('1', { ok: false, reason: 'no room' })]), false);
  assert.equal(madeAChange([call('1', 'place'), res('1', { ok: true }, true)]), false);
  assert.equal(madeAChange([call('1', 'look_inventory'), res('1', { ok: true }), call('2', 'board_message'), res('2', { ok: true })]), false);
  assert.equal(madeAChange([]), false);
});

test('a free-play turn with an effect keeps the turns coming (no exhaustion)', async () => {
  const { dir, clock, mk } = setup();
  const juno = mk('juno'), pax = mk('pax');
  await juno.assign(new Map());
  const unit = pax.units[0]!;
  const acted: Message[] = [{ role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'craft', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: '{"ok":true}' }] }];
  for (let n = 0; n < 2 * MAX_FREE_NOEFFECT; n++) {
    const h = await pax.helpTurn(unit, 'juno', allDone);
    assert.equal(h.kind, 'model', 'turn ' + n);
    if (h.kind === 'model') await h.done?.({ messages: acted });
    clock.t += FREE_PLAY_EVERY_MS;
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

const driverRun = async (stay: boolean, hook: (n: number, ctl: AbortController) => void) => {
  const { dir, clock, board, mk } = setup(charter);
  const juno = mk('juno'); // juno holds stone-part and is then silent
  await board.ensureTask('wood-part: Wood part', 'team');
  const stone = await board.ensureTask('stone-part: Stone part', 'team');
  await board.claimTask(stone.id, 'juno');
  clock.t += 4 * 60_000;
  void juno;
  const memory = new Memory(), spans: SpanRecord[] = [], prompts: string[] = [], ctl = new AbortController();
  const tracer = createTracer({ sink: (r) => spans.push(r) });
  const team = new Team({ board, agent: 'pax', charter, now: () => clock.t });
  const model = new ScriptedModel(Array.from({ length: 12 }, () => say('ok')));
  const hands = fakeHands().hands;
  let tick = 100, sleeps = 0;
  const out = await runCharter({
    agent: 'pax', charter, memory, events: [], tracer, clock: { tick: async () => (tick += 10) }, team, signal: ctl.signal,
    ...(stay ? { stay: { chatWaiting: async () => false, helpEveryMs: 1e12, waitMs: 0 } } : {}),
    sleep: async () => { hook(++sleeps, ctl); },
    runOne: async (goal, t) => {
      prompts.push(goal);
      memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }, { name: 'stone', count: 3 }], { tick, wall: 0 });
      return runTask({ agent: 'pax', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 });
    },
  });
  const owner = (await board.allTasks('pax')).find((x) => x.goal.startsWith('stone-part'))!.agent;
  fs.rmSync(dir, { recursive: true, force: true });
  return { out, spans, prompts, owner, events: board.events('task_takeover') };
};

test('driver, stay mode: after its own unit pax takes over the silent juno\'s unit and says so on a span', async () => {
  const r = await driverRun(true, (n, ctl) => { if (n >= 4) ctl.abort(); });
  assert.equal(r.owner, 'pax');
  assert.ok(r.prompts.some((p) => /Carry 3 stone/.test(p)), 'it worked the taken unit');
  const sp = r.spans.find((s) => s.name === 'team_takeover');
  assert.match(String(sp?.attributes['swarm.team_takeover']), /^pax takes over stone-part from juno: no sign of juno for 4 min$/);
});

test('driver, no stay (evaluation): the silent holder stays the holder, no takeover span, no free-play prompt', async () => {
  const r = await driverRun(false, () => {});
  assert.equal(r.owner, 'juno');
  assert.equal(r.events.length, 0);
  assert.ok(!r.spans.some((s) => s.name === 'team_takeover'));
  assert.ok(!r.prompts.some((p) => /Work ahead/.test(p)));
});

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

test('heartbeat: a healthy agent inside a 4 minute turn of long tools is not taken over; one that stopped touching for 3 minutes is', async () => {
  const { dir, clock, board, mk } = setup();
  const juno = mk('juno'), pax = mk('pax');
  await juno.assign(new Map()); // juno holds wood-part and goes into one long work turn: it calls no board function from here on
  const before = JSON.stringify([await board.allTasks('pax'), (await board.list('pax')).messages]);
  const stop = juno.startHeartbeat(10);
  for (let i = 0; i < 8; i++) { // eight long tools of 30 s of board time each: 4 minutes, one awaited call at a time
    clock.t += 30_000;
    await sleepMs(30);
    assert.equal((await pax.assign(new Map())).kind, 'help', 'tool ' + i); // present: helped, not taken over
  }
  assert.ok(clock.t - (await board.seenAll())['juno']! < ABSENT_MS, 'juno shows a recent sign of life');
  assert.equal((await board.allTasks('pax')).find((x) => x.goal.startsWith('wood-part'))!.agent, 'juno');
  assert.equal(board.events('task_takeover').length, 0);
  assert.equal(JSON.stringify([await board.allTasks('pax'), (await board.list('pax')).messages]), before, 'a beat changes no task and writes no message');
  stop();
  await sleepMs(40); // the process stopped touching (hung or gone)
  clock.t += ABSENT_MS;
  const t = await pax.assign(new Map());
  assert.equal(t.kind, 'work'); assert.equal(t.kind === 'work' && !!t.tookOver, true);
  assert.equal(board.events('task_takeover').length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the old holder: lostTo says one board line and forgets the unit; finish_task by it is refused with a reason', async () => {
  const { dir, clock, board, mk } = setup();
  const juno = mk('juno'), pax = mk('pax');
  await juno.assign(new Map());
  const unit = juno.units[0]!;
  assert.equal(await juno.lostTo(unit), undefined); // still its own
  clock.t += ABSENT_MS;
  assert.equal((await pax.assign(new Map())).kind, 'work');
  const line = await juno.lostTo(unit);
  assert.equal(line, 'juno: pax took over wood-part while I was away: I take other work');
  assert.ok((await board.list('pax')).messages.some((m) => m.from === 'juno' && m.text === line));
  assert.equal(juno.owns('wood'), false, 'its final checks are no longer its own');
  const task = (await board.allTasks('juno')).find((x) => x.goal.startsWith('wood-part'))!;
  const r = await board.complete(task.id, 'juno', 'done', 'I did it');
  assert.equal(r.ok, false);
  assert.match(r.ok ? '' : r.reason, /held by pax now.*only the holder can finish it/);
  assert.equal((await board.allTasks('pax')).find((x) => x.goal.startsWith('wood-part'))!.state, 'claimed');
  assert.equal((await board.complete(task.id, 'pax', 'done', 'mine')).ok, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('driver: a takeover mid-turn ends the turn after the next tool, with no finish_task, no claim and one board line', async () => {
  const { dir, clock, board, mk } = setup();
  const pax = mk('pax');
  const memory = new Memory(), spans: SpanRecord[] = [], ctl = new AbortController();
  const tracer = createTracer({ sink: (r) => spans.push(r) });
  const model = new ScriptedModel([calls([['glance', {}]]), calls([['finish_task', { status: 'done', reason: 'all done' }]]), ...Array.from({ length: 6 }, () => say('ok'))]);
  const hands = fakeHands().hands;
  let tick = 100, runs = 0, sleeps = 0;
  await runCharter({
    agent: 'pax', charter: oneUnit, memory, events: [], tracer, clock: { tick: async () => (tick += 10) }, team: pax, signal: ctl.signal,
    stay: { chatWaiting: async () => false, helpEveryMs: 1e12, waitMs: 0 },
    sleep: async () => { if (++sleeps >= 3) ctl.abort(); },
    runOne: async (goal, t) => {
      if (runs++ === 0) { clock.t += ABSENT_MS; assert.equal((await board.takeOver((await board.allTasks('juno')).find((x) => x.goal.startsWith('wood-part'))!.id, 'juno', 'wood-part')).ok, true); } // pax was silent: juno takes the unit
      return runTask({ agent: 'pax', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 4, timeoutMs: 5000 });
    },
  });
  const task = (await board.allTasks('juno')).find((x) => x.goal.startsWith('wood-part'))!;
  assert.equal(task.agent, 'juno'); assert.equal(task.state, 'claimed', 'pax did not finish it');
  assert.ok((await board.list('juno')).messages.some((m) => m.from === 'pax' && m.text === 'pax: juno took over wood-part while I was away: I take other work'));
  assert.ok(spans.some((s) => s.name === 'team_lost'));
  assert.ok(!spans.some((s) => s.name === 'claim'), 'no claim was recorded');
  assert.ok(!model.requests.some((q) => JSON.stringify(q.messages).includes('"all done"')), 'finish_task never ran');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the free-play prompt asks for help to anyone, human or agent, and forbids nothing for whose it is', async () => {
  const { dir, mk } = setup();
  const juno = mk('juno'), pax = mk('pax');
  await juno.assign(new Map());
  const h = await pax.helpTurn(pax.units[0]!, 'juno', allDone);
  const text = h.kind === 'model' ? h.text : '';
  assert.match(text, /It does not matter who built a thing, human or agent: help where someone is building or taking down/);
  assert.doesNotMatch(text, /never take|taking things out|is theirs/i);
  fs.rmSync(dir, { recursive: true, force: true });
});
