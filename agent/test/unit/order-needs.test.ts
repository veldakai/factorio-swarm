// A blocked task of an order says what it waits for; the next task of the order is told to get exactly that (needs.ts, driver.ts, board.ts).
import '../../../rig/test/unit/skip-waits.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, planText, type BoardEvent } from '../../src/board.ts';
import type { Chest } from '../../src/chests.ts';
import { runCharter, type DriverOptions } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import type { FinishClaim } from '../../src/loop.ts';
import { cameSince, isMet, NAMED_ENOUGH, needIn, needLine, needRule, readWaitsFor, SAME_PLACE_TILES, sameNeed, type Known, type Need } from '../../src/needs.ts';
import { calls } from '../../src/model.ts';
import { executeRun } from '../../src/run.ts';
import { defaultTools, finishTask, validateInput } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const charter: Charter = { name: 'tiny', version: 1, text: 'Collect.', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] };
const CHANGED = [{ role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'insert_into', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"ok":true}' }] }];
const blocked = (reason: string, waits_for?: string): FinishClaim => ({ status: 'blocked', reason, ...(waits_for ? { waits_for } : {}) });
const goesOn = (reason: string, waits_for?: string): FinishClaim => ({ status: 'goes_on', reason, ...(waits_for ? { waits_for } : {}) });
const know = (bag: Record<string, number> = {}, chests: Chest[] = [], researched: string[] = []): Known => ({ bag: new Map(Object.entries(bag)), chests, researched });
const chest = (items: Record<string, number>, o: Partial<Chest> = {}): Chest => ({ name: 'steel-chest', x: 12, y: 5, items, tick: 0, ...o });
const need = (o: Partial<Need> = {}): Need => ({ kind: 'item', what: 'stone-brick', count: 400, why: 'no bricks', since: 1, at: 1, times: 1, had: 0, stock: 0, ...o });
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'order-needs-'));

type Act = { s?: number; did?: boolean; claim?: FinishClaim; /** What it leaves in the bag. */ bag?: Record<string, number> };
/** Agents one after another on one real board, wired as run.ts does it: each works its order for so many game minutes. */
async function play(t: { mock: { method: any } }, dir: string, agent: string, o: { minutes: number; act: (n: number, prompt: string) => Act; chests?: () => Chest[]; memory?: Memory; /** Called whenever time passes, with the game minute. */ each?: (min: number) => void }) {
  const T0 = Date.now(), ac = new AbortController(), memory = o.memory ?? new Memory(), events: BoardEvent[] = [];
  let ms = T0;
  t.mock.method(Date, 'now', () => ms);
  const board = new Board(dir, { now: () => ms, onEvent: (e: BoardEvent) => { events.push(e); } } as any), tick = () => Math.floor((ms - T0) * 0.06);
  const pass = async (n: number) => { ms += n; o.each?.((ms - T0) / 60_000); if (ms - T0 >= o.minutes * 60_000) ac.abort(new Error('over')); };
  const tasks: { prompt: string; from: number; to: number }[] = [];
  await runCharter({
    agent, charter, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => tick() }, signal: ac.signal, stay: {}, sleep: pass, away: () => ({ surface: 'vulcanus', aboard: false, text: 'You are on Vulcanus.' }) as any,
    orders: async () => (await board.orders(agent)).map((p) => `${p.id}: ${p.text}`), orderNotes: (id) => (board.read().find((p) => p.id === id)?.notes ?? []).map((x) => x.line),
    orderEnded: (id, claim, text, needs) => board.orderTaskEnded(id, agent, claim, text, needs), orderNeed: (id) => board.need(id, agent),
    ...(o.chests ? { chests: async () => o.chests!() } : {}), where: async () => ({ x: 0, y: 0 }),
    runOne: async (prompt: string) => {
      if (!/Your task now is this order/.test(prompt)) { await pass(5000); return { kind: 'done', steps: 1, costUsd: 0, text: '', problem: false, messages: [] }; }
      const a = o.act(tasks.length + 1, prompt), from = (ms - T0) / 60_000;
      await pass((a.s ?? 60) * 1000);
      if (a.bag) memory.remember('inventory', 'me', Object.entries(a.bag).map(([name, count]) => ({ name, count })), { tick: tick(), wall: 0 });
      tasks.push({ prompt, from, to: (ms - T0) / 60_000 });
      if (tasks.length > 60) ac.abort(new Error('too many'));
      return { kind: 'done', steps: 1, costUsd: 0, text: '', problem: false, messages: a.did === false ? [] : CHANGED, ...(a.claim ? { claim: a.claim } : {}) } as any;
    },
  } as DriverOptions);
  return { tasks, board, events };
}
const orderOf = async (dir: string, agent: string, text: string): Promise<void> => { const r = await new Board(dir).postHuman('human:lead', agent, [text]); assert.ok(r.ok, JSON.stringify(r)); };
const messages = async (dir: string) => (await new Board(dir).list('watcher')).messages.map((m) => m.text);

test('waits_for: an item with a count, a machine, a technology, a place, a text', () => {
  const r = (s: string) => readWaitsFor(s);
  assert.deepEqual(r('stone-brick 400'), { kind: 'item', what: 'stone-brick', count: 400 });
  assert.deepEqual(r('400 stone bricks'), { kind: 'item', what: 'stone-brick', count: 400 });
  assert.deepEqual(r('stone-brick 400, steel-plate 20'), { kind: 'item', what: 'stone-brick', count: 400 }, 'the first one, with its own number');
  assert.deepEqual(r('20 steel-plate and 400 stone-brick'), { kind: 'item', what: 'steel-plate', count: 20 });
  assert.deepEqual(r('machine foundry'), { kind: 'item', what: 'foundry' });
  assert.deepEqual(r('technology rocket-silo'), { kind: 'technology', what: 'rocket-silo' });
  assert.deepEqual(r('Rocket silo technology'), { kind: 'technology', what: 'rocket-silo' });
  assert.deepEqual(r('clear 120,-340'), { kind: 'place', what: '120, -340' });
  assert.deepEqual(r('10 pipe at 12, 5'), { kind: 'item', what: 'pipe', count: 10 });
  assert.deepEqual(r('the owner to answer'), { kind: 'other', what: 'the owner to answer' });
  for (const none of ['', '  ', 'none', 'nothing', '-']) assert.equal(r(none), undefined, none);
});

test('a missing or empty waits_for falls back to the reason', () => {
  const reason = 'The furnaces at 5, 5 stand; I need 400 stone-brick for the rest.';
  assert.deepEqual(needIn(blocked(reason)), { kind: 'item', what: 'stone-brick', count: 400 });
  assert.deepEqual(needIn(blocked(reason, 'steel-plate 3')), { kind: 'item', what: 'steel-plate', count: 3 }, 'the field goes first');
  assert.equal(needIn(blocked('No steel-plate and no stone-brick.'), need())!.what, 'stone-brick', 'of several the one named before');
  assert.deepEqual(needIn(blocked('The door is still shut.')), { kind: 'other', what: 'The door is still shut' });
  assert.equal(needIn(blocked('Line 1 partly done, the gate is shut.')), undefined, 'nothing is named as lacking');
  const s = finishTask.input_schema;
  assert.equal(validateInput(s, { status: 'blocked', reason: 'x' }), null, 'a call without the field passes');
  assert.equal(validateInput(s, { status: 'goes_on', reason: 'x', waits_for: '' }), null);
  assert.match(validateInput(s, { status: 'blocked', reason: 'x', waits_for: 4 })!, /waits_for/);
});

test('the same need: items by name, places at most SAME_PLACE_TILES apart, texts by what they lack', () => {
  const place = (what: string) => ({ kind: 'place' as const, what });
  assert.ok(sameNeed(need(), need({ count: 200 })));
  assert.ok(!sameNeed(need({ what: 'iron-plate' }), need({ what: 'copper-plate' })));
  assert.ok(sameNeed(place('0, 0'), place(`${SAME_PLACE_TILES}, 0`)));
  assert.ok(!sameNeed(place('0, 0'), place(`${SAME_PLACE_TILES + 1}, 0`)));
  assert.ok(sameNeed(need(), { kind: 'other', what: 'no bricks' }), 'named in short');
  assert.ok(!sameNeed(place('0, 0'), need()));
});

test('met: the bag holds the number at exactly that number; without one, more than before; a technology once researched', () => {
  assert.deepEqual([399, 400].map((n) => isMet(need(), know({ 'stone-brick': n }))), [false, true]);
  assert.deepEqual([5, 6].map((n) => isMet(need({ count: undefined, had: 5 }), know({ 'stone-brick': n }))), [false, true]);
  assert.equal(cameSince(need({ had: 400 }), know({ 'stone-brick': 400 })), false, 'it was there when it was named: no news');
  const tech = need({ kind: 'technology', what: 'foundry' });
  assert.deepEqual([isMet(tech, know()), isMet(tech, know({}, [], ['foundry']))], [false, true]);
  assert.equal(isMet(need({ kind: 'place', what: '1, 2' }), know()), false);
});

test('the count: up with nothing changed, told once at the third; anything that changed starts it again', () => {
  const claim = blocked('no bricks', 'stone-brick 400');
  let n: Need | undefined, tells = 0;
  for (let i = 1; i <= 6; i++) { const r = needRule(claim, 'NOW mira: upgrade the furnaces', know())(n, i); n = r.need; tells += r.tell ? 1 : 0; assert.equal(n!.times, i); assert.equal(!!r.tell, i === NAMED_ENOUGH); }
  assert.deepEqual([tells, n!.since, n!.at, n!.told], [1, 1, 6, 3]);
  const again = (k: Known, c = claim, met = false) => needRule(c, 'x', k, met)(n, 7).need!;
  assert.deepEqual([again(know({ 'stone-brick': 1 })).times, again(know({ 'stone-brick': 1 })).told], [1, undefined], 'one more in the bag');
  assert.equal(again(know({}, [chest({ 'stone-brick': 50 })])).times, 1, 'more in the chests');
  assert.equal(again(know({}, [chest({ 'stone-brick': 50 }, { feeds: true })])).times, 7, 'a chest that feeds a machine is no stock');
  assert.equal(again(know(), blocked('no bricks', 'stone-brick 399')).times, 1, 'fewer are lacking');
  assert.equal(again(know(), blocked('no steel', 'steel-plate 20')).times, 1, 'another need');
  assert.equal(again(know(), claim, true).times, 1, 'it was met and is used up');
  assert.equal(again(know(), blocked('Stopped.')).times, 6, 'a reason that names nothing keeps the need as it was');
  assert.deepEqual(needRule(goesOn('laid bricks'), 'x', know())(n, 7), {}, 'goes_on: nothing holds it up');
  assert.equal(needRule(goesOn('half is laid', 'stone-brick 400'), 'x', know())(n, 7).need!.times, 0, 'what it names is told on, and is no block');
});

test('the line of the next task: a chest that has it, a part of it, none; a technology, a place; told', () => {
  const line = (n: Need, k = know()) => needLine(n, k, { x: 0, y: 0 }, 0);
  assert.match(line(need(), know({}, [chest({ 'stone-brick': 500 })])), /^ FIRST get what it waits for: 400 stone-brick \(why, data: "no bricks"\)\. Fetch it: 500 stone-brick in the steel-chest at 12, 5/);
  assert.match(line(need(), know({}, [chest({ 'stone-brick': 50 })])), /A part of it is there: 50 stone-brick.*For the rest make it, or build what makes it/);
  assert.match(line(need()), /No chest known holds it: ask with board_request.*make it, or build what makes it/);
  assert.match(line(need({ kind: 'technology', what: 'foundry' })), /the technology foundry.*first in the research queue/);
  assert.match(line(need({ kind: 'place', what: '1, 2' })), /the place at 1, 2 to be cleared.*Clear it/);
  assert.doesNotMatch(needLine(need(), know(), undefined, 0, 'no bricks'), /why, data/, 'the note before it says it');
  const told = need({ times: 3, told: 9 });
  assert.match(line(told), /the lead and the team know\. Do not try for it again now: work another part of the order/);
  assert.match(line(told, know({}, [chest({ 'stone-brick': 500 })])), /FIRST get.*Fetch it/, 'somebody made it');
  assert.match(line(told, know({ 'stone-brick': 400 })), /is there now: 400 stone-brick in your bag\. Go on with the order itself/);
});

test('blocked with waits_for: the next task is to get it; once it is there the order itself goes on', async (t) => {
  const dir = tmp();
  try {
    await orderOf(dir, 'mira', 'upgrade the 27 furnaces at 5,5');
    const r = await play(t, dir, 'mira', { minutes: 30, chests: () => [chest({ 'stone-brick': 900 })], act: (n) => (
      n === 1 ? { claim: blocked('Only 3 of 27 stand.', 'stone-brick 400') } : n === 2 ? { bag: { 'stone-brick': 400 } } : { claim: { status: 'done', reason: 'all 27 run' } }) });
    assert.equal(r.tasks.length, 3);
    assert.doesNotMatch(r.tasks[0]!.prompt, /FIRST get|waited for/);
    assert.match(r.tasks[1]!.prompt, /then \(data, the newest last\): "Only 3 of 27 stand\."\. Do not repeat what is done\. FIRST get what it waits for: 400 stone-brick\. Fetch it: 900 stone-brick in the steel-chest at 12, 5/);
    assert.match(r.tasks[2]!.prompt, /go on with what is still open\. What it waited for is there now: 400 stone-brick in your bag\. Go on with the order itself\./);
    assert.deepEqual(await messages(dir), []);
    assert.equal(new Board(dir).read()[0]!.needs, undefined, 'a reported order waits for nothing');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('without the field the need comes from the reason', async (t) => {
  const dir = tmp();
  try {
    await orderOf(dir, 'mira', 'upgrade the furnaces');
    const r = await play(t, dir, 'mira', { minutes: 3, act: () => ({ claim: blocked('Cannot go on: no stone-brick left.') }) });
    assert.match(r.tasks[1]!.prompt, /FIRST get what it waits for: stone-brick\. No chest known holds it/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the third time gives one message, also over a restart, and the agent works another part', async (t) => {
  const dir = tmp();
  try {
    await orderOf(dir, 'mira', 'upgrade the furnaces\nthen lay the belt');
    const act = () => ({ claim: blocked('Still no bricks, the belt waits for them.', 'stone-brick 400') });
    const a = await play(t, dir, 'mira', { minutes: 5, act }), b = await play(t, dir, 'mira', { minutes: 8, act });
    assert.ok(a.tasks.length > NAMED_ENOUGH && b.tasks.length > NAMED_ENOUGH, `${a.tasks.length} ${b.tasks.length}`);
    const said = await messages(dir);
    assert.equal(said.length, 1, said.join(' | '));
    assert.equal(said[0], 'Order "upgrade the furnaces" waits for 400 stone-brick: 3 tasks named it and nothing changed. Last report: "Still no bricks, the belt waits for them.". Lead: shall somebody make it, or does the order change? Whoever has it or can make it, say so. I go on with another part of the order.');
    assert.match(a.tasks[2]!.prompt, /FIRST get/);
    for (const x of [a.tasks[3]!, b.tasks[0]!]) assert.match(x.prompt, /begin with the lines not begun.*It waits for 400 stone-brick: \d+ tasks named that.*work another part of the order/);
    assert.doesNotMatch(b.tasks[0]!.prompt, /FIRST get/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('goes_on is no block: the order goes on at once however often, also after a task that only looked; blocked waits', async (t) => {
  const gaps = async (claim: FinishClaim) => {
    const dir = tmp();
    try {
      await orderOf(dir, 'mira', 'lay the belt');
      const r = await play(t, dir, 'mira', { minutes: 9, act: () => ({ did: false, claim }) });
      return { gaps: r.tasks.slice(1).map((x, i) => x.from - r.tasks[i]!.to), last: r.tasks.at(-1)!.prompt, need: new Board(dir).read()[0]!.needs, notes: new Board(dir).read()[0]!.notes };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  const on = await gaps(goesOn('half of it lies')), no = await gaps(blocked('no belts'));
  assert.ok(on.gaps.length > 5 && on.gaps.every((g) => g === 0), on.gaps.join());
  assert.ok(no.gaps[0]! >= 1 && no.gaps[1]! >= 2, no.gaps.join());
  assert.equal(on.need, undefined);
  assert.equal(on.notes!.length, 1, 'the order stays open with the note');
  assert.match(on.last, /"half of it lies"\. Do not repeat what is done, go on with what is still open\. When all of it/);
});

test('what came ends the wait once: a second task with the same need is no loop', async (t) => {
  const dir = tmp();
  try {
    await orderOf(dir, 'mira', 'upgrade the furnaces');
    const memory = new Memory(), put = (n: number) => memory.remember('inventory', 'me', [{ name: 'stone-brick', count: n }], { tick: 0, wall: 0 });
    put(50);
    const r = await play(t, dir, 'mira', { minutes: 20, memory, act: (n) => (n === 1 ? { did: false, claim: blocked('too few bricks', 'stone-brick 400') } : { did: false }), each: (min) => { if (min > 1.2) put(400); } });
    const g = r.tasks.slice(1).map((x, i) => x.from - r.tasks[i]!.to);
    assert.ok(g[0]! < 1, `the bricks are there: ${g[0]}`);
    assert.ok(g[1]! >= 2 && g[2]! >= 5, g.join());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('two agents with different orders, and one order for both: each has its own need', async () => {
  const dir = tmp();
  try {
    const b = new Board(dir);
    await orderOf(dir, 'mira', 'upgrade the furnaces');
    await orderOf(dir, 'juno', 'build the foundry');
    await b.addPlan('human:lead', 'NOW: build walls');
    const id = (word: string) => b.read().find((p) => p.text.includes(word))!.id;
    const end = (word: string, who: string, waits: string) => b.orderTaskEnded(id(word), who, blocked(`waits for ${waits}`, waits), undefined, needRule(blocked('x', waits), word, know()));
    await end('furnaces', 'mira', 'stone-brick 400'); await end('foundry', 'juno', 'tungsten-plate 50');
    await end('walls', 'mira', 'stone-wall 9'); await end('walls', 'juno', 'gate 2');
    assert.deepEqual([b.need(id('furnaces'), 'mira')!.what, b.need(id('foundry'), 'juno')!.what, b.need(id('furnaces'), 'juno')], ['stone-brick', 'tungsten-plate', undefined]);
    assert.deepEqual([b.need(id('walls'), 'mira')!.what, b.need(id('walls'), 'juno')!.what], ['stone-wall', 'gate']);
    assert.match(planText(b.read().find((p) => p.text.includes('furnaces'))!), /mira waits for: 400 stone-brick \(named 1 times\)/);
    await b.report(id('walls'), 'mira', 'done', 'my walls stand');
    assert.deepEqual([b.need(id('walls'), 'mira'), b.need(id('walls'), 'juno')!.what], [undefined, 'gate']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a board file of before is read as it is; one of now has only the needs more, and a changed order starts without', async () => {
  const dir = tmp();
  try {
    await orderOf(dir, 'mira', 'upgrade the furnaces');
    const b = new Board(dir), id = b.read()[0]!.id, file = path.join(dir, 'board.json'), read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    await b.orderTaskEnded(id, 'mira', blocked('no bricks'));
    const old = read();
    assert.equal(b.need(id, 'mira'), undefined, 'a note of before, no need');
    await b.orderTaskEnded(id, 'mira', blocked('no bricks'), undefined, needRule(blocked('no bricks', 'stone-brick 4'), 'x', know()));
    const now = read();
    assert.equal(b.need(id, 'mira')!.times, 1, 'also with a note that stands already');
    assert.deepEqual(Object.keys(now), Object.keys(old));
    delete now.plans[0].needs;
    assert.deepEqual(now.plans, old.plans);
    // code of before changes the text: it drops the notes and knows no needs
    const edited = read(); delete edited.plans[0].notes; edited.plans[0].text = 'NOW mira: something else';
    fs.writeFileSync(file + '.new', JSON.stringify(edited)); fs.renameSync(file + '.new', file);
    assert.equal(new Board(dir).need(id, 'mira'), undefined);
    await b.orderTaskEnded(id, 'mira', blocked('no bricks'), undefined, needRule(blocked('no bricks', 'stone-brick 4'), 'x', know()));
    assert.equal(b.need(id, 'mira')!.times, 1, 'counted from the start');
    await b.editPlan('human:lead', id, 'NOW mira: a third thing');
    assert.equal(b.read()[0]!.needs, undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a whole run: waits_for of the model reaches the board, and the next task of the order is told to get it', { timeout: 60_000 }, async () => {
  const dir = tmp(), boardDir = path.join(dir, 'board'), ctl = new AbortController(), sent: any[] = [];
  try {
    await orderOf(boardDir, 'mira', 'upgrade the furnaces');
    fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ ...charter, name: 'c' }));
    const model = { id: 'claude-sonnet-5-5', call: async (req: any) => {
      sent.push(JSON.parse(JSON.stringify(req.messages)));
      if (sent.length > 2) ctl.abort();
      const r = sent.length === 1 ? calls([['craft', { recipe: 'iron-gear-wheel', count: 1 }]]) : calls([['finish_task', { status: 'blocked', reason: 'Only 3 of 27 stand.', waits_for: 'stone-brick 400' }]]);
      return { ...r, content: r.content.map((b) => ({ ...b, id: `call${sent.length}` })), model: 'claude-sonnet-5-5' };
    } } as never;
    let tick = 100;
    const stop = setTimeout(() => ctl.abort(), 30_000);
    await executeRun({ agent: 'mira', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 50 }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board: new Board(boardDir),
      connect: async () => ({ hands: fakeHands().hands, close: () => {}, memory: new Memory(), tick: async () => (tick += 10), place: async () => ({ surface: 'vulcanus' }), onPlace: () => {} }) } as any);
    clearTimeout(stop);
    const b = new Board(boardDir), id = b.read()[0]!.id;
    assert.deepEqual([b.need(id, 'mira')!.what, b.need(id, 'mira')!.count], ['stone-brick', 400]);
    assert.match(JSON.stringify(sent[2][0]), /Your task now is this order.*FIRST get what it waits for: 400 stone-brick\. No chest known holds it/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the tool says it in few words', () => {
  const spec = defaultTools().specs().find((s) => s.name === 'finish_task')!;
  assert.ok(JSON.stringify(spec).length < 1250, String(JSON.stringify(spec).length));
});
