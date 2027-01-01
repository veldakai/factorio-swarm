// The number an order names as its goal: read from its words (goal-rate.ts), compared with the production window when the order is reported done
// (goal-check.ts), and what the board makes of it (board.ts report, board_done, a whole run).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Combat } from '../../../rig/src/combat.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, type BoardEvent } from '../../src/board.ts';
import { boardTools } from '../../src/board-tools.ts';
import { checkGoal, checkOrder, productionOf, type ShowProduction } from '../../src/goal-check.ts';
import { goalRates } from '../../src/goal-rate.ts';
import { calls, say } from '../../src/model.ts';
import { executeRun, numberBusy } from '../../src/run.ts';
import { fakeHands } from './helpers.ts';

const temp = (t: { after: (f: () => void) => void }): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const PURPLE = 'the third machine stands. Goal unchanged: 20 production-science-pack a minute USED by the labs on Nauvis, held 10 minutes; for that 200 rails a minute, 125 now.';

test('the goal of an order: item, number, made or used or arriving, planet and how long, however it is said', () => {
  const said = (text: string) => goalRates(text)?.map((r) => [r.perMinute, r.item, r.flow, r.planet, r.minutes].join(' '));
  for (const [text, want] of [
    [PURPLE, ['20 production-science-pack used nauvis 10']],
    ['14 are used, that was closed too early. But the goal was closed too early: 14 production-science-pack a minute are used, the goal is 20. Goal, open until the number stands: 20 production-science-pack a minute USED by the labs on Nauvis, held 10 minutes (look_production, used).', ['20 production-science-pack used nauvis 10']],
    ['Your next goal, before it hurts: Goal: 25 chemical-science-pack a minute on Nauvis, made without a hand, held 10 minutes. Now it is 0.', ['25 chemical-science-pack made nauvis 10']],
    ['Goal: 20 tungsten-plate and 5 calcite a minute arriving on Nauvis from Vulcanus without a hand, held for one hour.', ['20 tungsten-plate arriving nauvis 60', '5 calcite arriving nauvis 60']],
    ['your own next goal: 2,000 iron-plate a minute made on Nauvis (look_production), held 30 minutes. Now 1340 are made.', ['2000 iron-plate made nauvis 30']],
    ['Done = coal over 600 a minute, plastic over 100 a minute over 10 minutes.', ['600 coal made  10', '100 plastic-bar made  10']],
    ['place the concrete maker here [gps=-129.5,141.2]', []],
    ['well done, 90 plastic a minute, superb.', []],
    ['Goal: 12 lasers north of the gun, under power.', []],
    ['Goal: 20 coal a minute. Goal: 30 coal a minute.', undefined],
    ['Goal: 5 red things a minute', undefined],
  ] as const) assert.deepEqual(said(text), want, text);
});

const shows = (rows: Record<string, [number, number]>, planet = 'nauvis', frames: string[] = []): ShowProduction => async (frame) => { frames.push(frame); return { planet, rows: Object.entries(rows).map(([item, [produced, consumed]]) => ({ item, produced, consumed })) }; };

test('the number against the window: used for used, made for made, reached exactly at the number, over the time it is to hold', async () => {
  const state = async (text: string, rows: Record<string, [number, number]>, planet?: string) => (await checkGoal(text, 'nauvis', shows(rows, planet)))?.state;
  assert.equal(await state(PURPLE, { 'production-science-pack': [25, 14.1] }), 'short'); // enough are made, not used
  assert.equal(await state(PURPLE, { 'production-science-pack': [0, 20] }), 'reached');
  assert.equal(await state(PURPLE, { 'production-science-pack': [25, 19.9] }), 'short');
  assert.equal(await state('Goal: 25 iron-plate a minute.', { 'iron-plate': [25, 0] }), 'reached');
  assert.equal(await state('Goal: 25 iron-plate a minute.', {}), 'short', 'the window lists nothing for it: none was made');
  assert.equal(await state('Goal: 25 iron-plate and 5 coal a minute.', { 'iron-plate': [25, 0], coal: [4, 0] }), 'short', 'every number counts');
  assert.equal((await checkGoal(PURPLE, 'nauvis', shows({ 'production-science-pack': [15, 14.06] })))!.said, '14.1 of 20 production-science-pack a minute used on nauvis (10m window)');
  const frames: string[] = [];
  for (const held of ['held 5 minutes', 'held 10 minutes', 'held 11 minutes', 'held for one hour', 'held 3 hours']) await checkGoal(`Goal: 5 coal a minute, ${held}.`, 'nauvis', shows({}, 'nauvis', frames));
  assert.deepEqual(frames, ['10m', '10m', '1h', '1h', '1h']);
});

test('what nobody can read is "unread", and without a number there is no look at all', async () => {
  const frames: string[] = [], why = async (text: string, show: ShowProduction = shows({}, 'nauvis', frames)) => { const c = await checkGoal(text, 'nauvis', show); return c && [c.state, c.said].join(': '); };
  assert.equal(await why('clear the belt'), undefined);
  assert.match((await why('Goal: 20 tungsten-plate a minute arriving on Nauvis.'))!, /^unread: no window shows what arrives/);
  assert.match((await why('Goal: 2000 petroleum-gas a minute.'))!, /^unread: .*no item petroleum-gas/);
  assert.match((await why('Goal: 5 red things a minute'))!, /^unread: .*for certain/);
  assert.deepEqual(frames, []);
  assert.match((await why('Goal: 5 coal a minute on Vulcanus.', shows({ coal: [9, 0] })))!, /^unread: its number is of vulcanus, the agent is on nauvis/);
  assert.match((await why('Goal: 5 coal a minute.', async () => ({ why: 'map view is open' })))!, /^unread: .*map view is open/);
  assert.match((await why('Goal: 5 coal a minute.', async () => { throw new Error('no answer'); }))!, /^unread: .*no answer/);
});

test("another goal is not the order's own: recorded orders of the first game", () => {
  for (const [plan, text] of [
    ["p7874", "NOW juno: juno, your goal for the next hour, you decide the steps: 1) finish the yellow tiles of the coal trunk as listed in p7865, until the mine's coal reaches the boilers at more than 1200 a minute. 2) then a stone belt: otto opens the stone field at -240,-453 on Nauvis; lay one long_belt with the yellow belts in your bag and in the steel-chest 44.5,130.5 from there to the rail machine and the furnaces for stone-brick in the main base. Goal: production science makes 20 packs a minute with nobody carrying. I will not interrupt you."],
    ["p8361", "NOW mira: mira, you were right, no production line stands on Vulcanus; wellczech wants those packs made on Nauvis, where two pack machines wait at -94.5,148.5 and 6.5,111.5. Your goal: THE FINISHED PACKS HOME, THEN YOU TOO. I counted in the chests on Vulcanus: 988 production-science-pack, 763 military-science-pack. All 29 labs on Nauvis stand still without them. Production packs fly first, then the military ones. Limits: the ship leaves with at least 250 magazines (over 1000 now) and waits for its cargo, not for a time. Then ride home yourself with the ship: on Nauvis your next goal is 10 production packs a minute without a hand. Before you leave, see that everything on Vulcanus runs on without you. How you do it is yours."],
    ["p8478", "NOW kit: NOW kit: labs and ship done, excellent. One more goal in the base on Nauvis: ALL 29 LABS WORKING, held 10 minutes; now 19 to 25. Fact: the two rear lab rows (y 122.5 and 126.5, x 22 to 55) get their packs only from lab to lab, up to nine in a row, through slow yellow inserters, so the labs at the end lack red packs. Fast inserters in place of those between the labs (area 20,117 to 57,128) should do it: upgrade takes an area and robots help. It is worth up to a quarter more research. Then back to your goal: 1500 coal a minute on Nauvis."],
  // p7874: its own jobs hold a rate with no item ("1200 a minute"), so it is "cannot be read", not the team's 20 packs.
  ] as const) assert.deepEqual(goalRates(text), plan === 'p7874' ? undefined : [], plan);
  const items = (text: string) => goalRates(text)?.map((r) => r.item);
  assert.deepEqual(items('1) lay the belt. 2) set the drills. Your goal: 20 coal a minute.'), ['coal'], 'its own, though after the jobs');
  for (const own of ['Goal: 20 coal a minute.', 'Done = 20 coal a minute.']) assert.deepEqual(goalRates(`1) lay the belt. 2) set the drills. ${own}`)?.map((r) => [r.perMinute, r.item]), [[20, 'coal']], own);
  assert.deepEqual(items('Your goal: 20 coal a minute. Then your next goal is 5 stone a minute.'), ['coal']);
});

test('the escape is about the goal or its number, on both paths', async (t) => {
  const b = new Board(temp(t)), seen = { state: 'short' as const, said: '14 of 20 packs' };
  const post = async () => { const r = await b.postHuman('human:owner', 'ada', [PURPLE], true); assert.ok(r.ok); return r.posted[0]!.id; };
  const paths = {
    board_done: (id: string, reason: string) => b.report(id, 'ada', 'done', reason, undefined, seen),
    finish_task: (id: string, reason: string) => b.orderTaskEnded(id, 'ada', { status: 'done', reason }, undefined, undefined, async () => seen),
  };
  const open = async (id: string) => (await b.orders('ada')).some((p) => p.id === id);
  for (const [path, say] of Object.entries(paths)) {
    for (const other of ['Rate is up, I removed the wrong inserter', 'flying out was not possible', 'the order of the drills is wrong', 'the drills stand in the wrong order']) {
      const id = await post();
      await say(id, 'it is built'); await say(id, other); await say(id, other);
      assert.ok(await open(id), `${path}: ${other}`);
    }
    for (const why of ['The goal cannot be reached', 'the number of the goal is far too high', 'we cannot reach that rate: no stone', 'it cannot be reached', '20 a minute cannot be reached', 'Goal not reachable: no stone']) {
      const id = await post();
      await say(id, why);
      assert.ok(await open(id), `${path}, the first word: ${why}`);
      assert.match((await b.orders('ada')).find((p) => p.id === id)!.notes!.at(-1)!.line, /^If the goal is wrong or cannot be reached, report done again and say "the goal cannot be reached", and why\./);
      await say(id, why);
      assert.ok(!await open(id), `${path}, the second: ${why}`);
    }
    // The sentence the note quotes is taken, word for word.
    const id = await post();
    await say(id, 'it is built');
    await say(id, /say "([^"]+)"/.exec((await b.orders('ada')).find((p) => p.id === id)!.notes!.at(-1)!.line)![1]!);
    assert.ok(!await open(id), `${path}: the quoted sentence`);
  }
});

test('while an attack is on no window opens at the end of a task: the order stays open with the word as a note', async (t) => {
  const b = new Board(temp(t)); let looks = 0, attack = true;
  const show: ShowProduction = async () => { looks++; return { planet: 'nauvis', rows: [{ item: 'production-science-pack', produced: 20, consumed: 20 }] as never }; };
  const post = async (text: string) => { const r = await b.postHuman('human:owner', 'ada', [text], true); assert.ok(r.ok); return r.posted[0]!.id; };
  const end = (id: string) => b.orderTaskEnded(id, 'ada', { status: 'done', reason: 'it runs' }, undefined, undefined, () => checkOrder(b, id, show, async () => attack));
  const id = await post(PURPLE), plain = await post('Clean up the west.');
  await end(id);
  assert.equal(looks, 0);
  assert.match((await b.orders('ada')).find((p) => p.id === id)!.notes!.at(-1)!.line, /it runs/);
  await end(plain);
  assert.ok(!(await b.orders('ada')).some((p) => p.id === plain), 'an order without a number closes as before');
  attack = false;
  await end(id);
  assert.equal(looks, 1);
  assert.deepEqual(await b.orders('ada'), []);
});

test('the look is the gesture of look_production, made anew unless one is under a minute old', async () => {
  const f = fakeHands(), looks = () => f.calls.filter(([n]) => n === 'looks.production').length, show = productionOf(f.hands);
  f.memory.remember('production_10m', 'me', { frame: '10m', rows: [] }, { tick: -3600, wall: 0 }); // the fake player stands at tick 1
  assert.deepEqual((await show('10m') as { rows: { item: string }[] }).rows[0]!.item, 'iron-plate');
  assert.deepEqual(f.calls.find(([n]) => n === 'looks.production'), ['looks.production', '10m', { refresh: true }]);
  f.memory.remember('production_10m', 'me', { frame: '10m', rows: [] }, { tick: 1, wall: Date.now() });
  assert.deepEqual(await show('10m'), { planet: 'nauvis', rows: [] });
  assert.equal(looks(), 1);
});

test('board_done below the number: the order stays open with the words as a note, and the answer names the number; reached: closed with it', async (t) => {
  const events: BoardEvent[] = [], b = new Board(temp(t), { onEvent: (e) => events.push(e) });
  let used = 14.1;
  const { hands, calls: made } = fakeHands({}, { production: async () => ({ ok: true, value: { frame: '10m', rows: [{ item: 'production-science-pack', produced: 17, consumed: used }] }, tick: 1, ageTicks: 0 }) as never });
  const done = boardTools(b, 'ada').find((x) => x.name === 'board_done')!, report = (id: string, reason: string, status = 'done') => done.run(hands, { id, status, reason }) as Promise<{ ok: boolean; reason?: string }>;
  const post = async (text: string) => { const r = await b.postHuman('human:owner', 'ada', [text], true); assert.ok(r.ok); return r.posted[0]!.id; };
  const id = await post(PURPLE), first = await report(id, 'rails 137 a minute, 200 not yet reached');
  assert.equal(first.ok, false);
  assert.match(first.reason!, /stays open: 14\.1 of 20 production-science-pack a minute used on nauvis.*What holds it back now is your next work/);
  assert.doesNotMatch(first.reason!, /\n/);
  assert.equal((await b.orders('ada'))[0]!.notes!.at(-1)!.line, 'If the goal is wrong or cannot be reached, report done again and say "the goal cannot be reached", and why. [still open: 14.1 of 20 production-science-pack a minute used on nauvis (10m window)] rails 137 a minute, 200 not yet reached');
  assert.equal((await report(id, 'all machines stand, it is done now')).ok, false, 'the same word again is no reason');
  assert.equal((await report(id, 'the wrong inserter is gone, done')).ok, false, 'wrong, but not the goal');
  used = 20;
  assert.equal((await report(id, 'it runs')).ok, true);
  assert.deepEqual(await b.orders('ada'), []);
  const last = events.findLast((e) => e.kind === 'order_reported')! as unknown as Record<string, unknown>;
  assert.deepEqual([last.text, last.checked, last.numbers], ['it runs [20 of 20 production-science-pack a minute used on nauvis (10m window)]', true, [{ item: 'production-science-pack', flow: 'used', now: 20, wanted: 20 }]]);

  // no dogma
  used = 14;
  const hard = await post(PURPLE);
  assert.equal((await report(hard, 'the goal cannot be reached: no stone is left')).ok, false, 'the first word is looked at');
  assert.equal((await new Board(b.dir).orders('ada'))[0]!.short![0], 'ada', 'kept over a restart');
  assert.equal((await report(hard, 'the goal cannot be reached: no stone is left')).ok, true);
  assert.match(String(events.findLast((e) => e.kind === 'order_reported')!.text), /no stone is left \[not checked: 14 of 20/);
  const failed = await post(PURPLE), looks = made.length;
  assert.equal((await report(failed, 'no stone', 'failed')).ok, true);
  assert.equal((await report(await post('build the armour cell'), 'built')).ok, true);
  assert.equal(made.length, looks, 'a failed report and an order without a number cost no look');
  assert.equal(events.findLast((e) => e.kind === 'order_reported')!.text, 'built');
  assert.equal((await report(await post('Goal: 5 calcite a minute arriving on Nauvis.'), 'it flies')).ok, true);
  assert.equal(events.findLast((e) => e.kind === 'order_reported')!.text, 'it flies [not checked: no window shows what arrives]');
});

test('a long reason leaves room for the number, and an order with a new text begins anew', async (t) => {
  const b = new Board(temp(t)), r = await b.postHuman('human:owner', 'ada', [PURPLE]);
  assert.ok(r.ok);
  const id = r.posted[0]!.id, seen = { state: 'short' as const, said: '14 of 20 packs' };
  await b.report(id, 'ada', 'done', 'x'.repeat(900), undefined, seen);
  const line = (await b.orders('ada'))[0]!.notes![0]!.line;
  assert.ok(line.length <= 600 && line.startsWith('If the goal is wrong or cannot be reached, report done again and say "the goal cannot be reached", and why. [still open: 14 of 20 packs] xxx'), line);
  await b.editPlan('human:owner', id, 'NOW ada: Goal: 5 coal a minute.');
  assert.equal((await b.report(id, 'ada', 'done', 'the goal is wrong', undefined, seen)).ok, false);
});

test('a whole run: finish_task done on an order below its number leaves it open, and the next task has the number', { timeout: 60_000 }, async (t) => {
  const dir = temp(t), boardDir = path.join(dir, 'board'), ctl = new AbortController(), asked: string[] = [];
  fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'Collect.', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] }));
  await new Board(boardDir).postHuman('human:owner', 'ada', ['Goal: 20 iron-plate a minute used on Nauvis.']); // the fake window: 30 made, 12 used
  let tick = 1;
  const model = { id: 'claude-sonnet-5-5', call: async (r: unknown) => {
    const text = JSON.stringify(r);
    if (/still open: 12 of 20 iron-plate a minute used/.test(text)) { asked.push(text); ctl.abort(); return { ...say('ok'), model: 'claude-sonnet-5-5' }; }
    return { ...calls([['finish_task', { status: 'done', reason: 'the plates flow' }]]), model: 'claude-sonnet-5-5' };
  } } as never;
  const stop = setTimeout(() => ctl.abort(), 40_000);
  try { await executeRun({ agent: 'ada', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 100, maxSteps: 5 }, {
    model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board: new Board(boardDir),
    connect: async () => ({ hands: fakeHands().hands, close: () => {}, memory: new Memory(), tick: async () => (tick += 600), place: async () => ({ surface: 'nauvis' }), onPlace: () => {} }) } as any); } finally { clearTimeout(stop); }
  assert.equal(asked.length, 1);
  assert.equal((await new Board(boardDir).orders('ada')).length, 1);
});

test('the number of an order waits for an attack alert near the body, not for one far off', async () => {
  const p = { id: 'o', text: PURPLE, surface: 'nauvis' }, board = { read: () => [p] } as unknown as Board;
  const at = (x: number) => numberBusy(() => false, async () => ({ tick: 100, position: { x: 0, y: 0 }, enemies: [], alerts: [{ type: 'entity_destroyed', name: 'stone-wall', x, y: 0, tick: 100 }] }) as unknown as Combat);
  const frames: string[] = [], show = shows({ 'production-science-pack': [25, 25] }, 'nauvis', frames);
  await checkOrder(board, 'o', show, at(900));
  assert.ok(frames.length, 'a far alert: the window is looked at');
  frames.length = 0;
  await assert.rejects(checkOrder(board, 'o', show, at(30)), /an attack is on/);
  assert.equal(frames.length, 0);
});
