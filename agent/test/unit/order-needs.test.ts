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
import { DRIVE_TILES, isMet, NAMED_ENOUGH, needIn, needLine, needRule, readWaitsFor, SAME_PLACE_TILES, sameNeed, TRY_AGAIN_MS, type Known, type Need } from '../../src/needs.ts';
import { calls } from '../../src/model.ts';
import { Team } from '../../src/team.ts';
import { executeRun } from '../../src/run.ts';
import { defaultTools, finishTask, validateInput } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const charter: Charter = { name: 'tiny', version: 1, text: 'Collect.', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] };
const CHANGED = [{ role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'insert_into', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"ok":true}' }] }];
const blocked = (reason: string, waits_for?: string): FinishClaim => ({ status: 'blocked', reason, ...(waits_for ? { waits_for } : {}) });
const goesOn = (reason: string, waits_for?: string): FinishClaim => ({ status: 'goes_on', reason, ...(waits_for ? { waits_for } : {}) });
const know = (bag: Record<string, number> = {}, chests: Chest[] = [], researched: string[] = []): Known => ({ bag: new Map(Object.entries(bag)), chests, researched, now: 0 });
const chest = (items: Record<string, number>, o: Partial<Chest> = {}): Chest => ({ name: 'steel-chest', x: 12, y: 5, items, tick: 0, ...o });
const need = (o: Partial<Need> = {}): Need => ({ kind: 'item', what: 'stone-brick', count: 400, why: 'no bricks', since: 1, at: 1, times: 1, had: 0, stock: 0, ...o });
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'order-needs-'));

type Act = { s?: number; did?: boolean; claim?: FinishClaim; /** What it leaves in the bag. */ bag?: Record<string, number>; /** What it says on the board after it. */ say?: string };
/** Agents one after another on one real board, wired as run.ts does it: each works its order for so many game minutes. */
async function play(t: { mock: { method: any } }, dir: string, agent: string, o: { minutes: number; act: (n: number, prompt: string) => Act; chests?: () => Chest[]; memory?: Memory; /** With the team, as with --team: board messages reach the driver. */ team?: boolean; /** Called whenever time passes, with the game minute. */ each?: (min: number) => void }) {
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
    ...(o.team ? { team: new Team({ board, agent, charter, memory, now: () => ms }) } : {}),
    ...(o.chests ? { chests: async () => o.chests!() } : {}), where: async () => ({ x: 0, y: 0 }),
    runOne: async (prompt: string) => {
      if (!/Your task now is this order/.test(prompt)) { await pass(5000); return { kind: 'done', steps: 1, costUsd: 0, text: '', problem: false, messages: [] }; }
      const a = o.act(tasks.length + 1, prompt), from = (ms - T0) / 60_000;
      await pass((a.s ?? 60) * 1000);
      if (a.say) await board.message(agent, 'all', a.say, null);
      if (a.bag) memory.remember('inventory', 'me', Object.entries(a.bag).map(([name, count]) => ({ name, count })), { tick: tick(), wall: 0 });
      tasks.push({ prompt, from, to: (ms - T0) / 60_000 });
      if (tasks.length > 60) ac.abort(new Error('too many'));
      return { kind: 'done', steps: 1, costUsd: 0, text: '', problem: false, messages: a.did === false ? [] : CHANGED, ...(a.claim ? { claim: a.claim } : {}) } as any;
    },
  } as DriverOptions);
  return { tasks, board, events };
}
const orderOf = async (dir: string, agent: string, text: string): Promise<void> => { const r = await new Board(dir).postHuman('human:owner', agent, [text]); assert.ok(r.ok, JSON.stringify(r)); };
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

for (const [what, count, bag] of [['the count it names', 400, 400], ['any, without a count', undefined, 1]] as const) test(`a plain item need the bag holds (${what}) is dropped and not spoken of`, async (t) => {
  const dir = tmp();
  try {
    await orderOf(dir, 'mira', 'lay the belt');
    const waits = count ? `stone-brick ${count}` : 'stone-brick';
    // The bag holds them already when the first task names them.
    const r = await play(t, dir, 'mira', { minutes: 9, act: (n) => (n === 1 ? { bag: { 'stone-brick': bag }, claim: goesOn('half of it lies', waits) } : { claim: goesOn('more of it lies') }) });
    assert.doesNotMatch(r.tasks[1]!.prompt, /FIRST get|It waits for|waited for/);
    assert.equal(new Board(dir).read()[0]!.needs, undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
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
  assert.deepEqual([450, 849, 850].map((n) => isMet(need({ had: 450 }), know({ 'stone-brick': n }))), [false, false, true], 'the 450 there when 400 were named were not enough');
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
  const early = (k: Known, c = claim) => needRule(c, 'x', k)(need({ times: 2 }), 7).need!.times;
  assert.equal(early(know({ 'stone-brick': 1 })), 1, 'one more in the bag');
  assert.equal(early(know({}, [chest({ 'stone-brick': 50 })])), 1, 'more in the chests');
  assert.equal(early(know()), 3);
  assert.equal(again(know({}, [chest({ 'stone-brick': 50 }, { feeds: true })])).times, 7, 'a chest that feeds a machine is no stock');
  assert.equal(early(know(), blocked('no bricks', 'stone-brick 399')), 1, 'fewer are lacking');
  assert.equal(again(know(), blocked('no steel', 'steel-plate 20')).times, 1, 'another need');
  assert.equal(again(know(), claim, true).times, 1, 'it was met and is used up');
  assert.equal(again(know(), blocked('Stopped.')).times, 6, 'a reason that names nothing keeps the need as it was');
  assert.deepEqual(needRule(goesOn('laid bricks'), 'x', know())(n, 7), {}, 'goes_on: nothing holds it up');
  assert.equal(needRule(goesOn('half is laid', 'stone-brick 400'), 'x', know())(n, 7).need!.times, 7, 'what it names is counted as in a block');
});

test('the line of the next task: a chest that has it, a part of it, none; a technology, a place; told', () => {
  const line = (n: Need, k = know()) => needLine(n, k, { x: 0, y: 0 }, 0);
  assert.match(line(need(), know({}, [chest({ 'stone-brick': 500 })])), /^ FIRST get what it waits for: 400 stone-brick \(why, data: "no bricks"\)\. Fetch it: 500 stone-brick in the steel-chest at 12, 5/);
  assert.match(line(need(), know({}, [chest({ 'stone-brick': 50 })])), /A part of it is there: 50 stone-brick.*For the rest make it, or build what makes it/);
  assert.match(line(need()), /No chest known holds it: ask with board_request.*make it, or build what makes it/);
  assert.match(line(need({ kind: 'technology', what: 'foundry' })), /the technology foundry.*first in the research queue/);
  assert.match(line(need({ kind: 'place', what: '1, 2' })), /the place at 1, 2 to be cleared.*take away yourself/);
  assert.doesNotMatch(needLine(need(), know(), undefined, 0, 'no bricks'), /why, data/, 'the note before it says it');
  const told = need({ times: 3, told: 9 });
  assert.match(line(told), /the lead and the team know\. Do not try for it again now: work another part of the order/);
  assert.match(line(told, know({}, [chest({ 'stone-brick': 500 })])), /FIRST get.*Fetch it/, 'somebody made it');
  assert.match(line(told, know({ 'stone-brick': 400 })), /is there now: 400 stone-brick in your bag\. Go on with the order itself/);
});

test('told is not for ever: after TRY_AGAIN_MS one task is to get it, then once in every such time, with no new message', async (t) => {
  const place = need({ kind: 'place', what: '1, 2', count: undefined, times: 3, told: 1000 }), at = (n: Need, now: number) => needLine(n, { ...know(), now }, undefined, 0).startsWith(' FIRST get');
  assert.deepEqual([at(place, 1000 + TRY_AGAIN_MS - 1), at(place, 1000 + TRY_AGAIN_MS)], [false, true], 'also a place, which nobody can see cleared');
  const line = needLine(place, { ...know(), now: 1000 + TRY_AGAIN_MS }, undefined, 0), after = needRule(blocked('nests', 'clear 1, 2'), 'x', know(), false, line, 5000 + TRY_AGAIN_MS)(place, 9_000_000);
  assert.deepEqual([after.tell, after.need!.told, after.need!.tried], [undefined, 1000, 5000 + TRY_AGAIN_MS]);
  assert.deepEqual([at(after.need!, 5000 + 2 * TRY_AGAIN_MS - 1), at(after.need!, 5000 + 2 * TRY_AGAIN_MS)], [false, true]);
  for (const claim of [blocked('no bricks', 'stone-brick 400'), undefined]) { // undefined: its tasks end without a word from then on
    const dir = tmp();
    try {
      await orderOf(dir, 'mira', 'upgrade the furnaces');
      const r = await play(t, dir, 'mira', { minutes: 150, act: (n) => ({ s: 300, ...(claim || n <= 3 ? { claim: claim ?? blocked('no bricks', 'stone-brick 400') } : {}) }) });
      const firsts = r.tasks.slice(3).filter((x) => /FIRST get/.test(x.prompt)).map((x) => x.from);
      assert.ok(firsts.length >= 3 && firsts[0]! - r.tasks[2]!.to >= 30, firsts.join());
      assert.ok(firsts.slice(1).every((x, i) => x - firsts[i]! >= 30), firsts.join());
      assert.equal((await messages(dir)).length, 1);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('told, and a full chest nobody gets to: fetched at once the first time, then once in every TRY_AGAIN_MS', async (t) => {
  const dir = tmp();
  try {
    await orderOf(dir, 'mira', 'upgrade the furnaces');
    const r = await play(t, dir, 'mira', { minutes: 150, chests: () => [chest({ 'stone-brick': 900 })], act: () => ({ s: 300, claim: blocked('no way to the bricks', 'stone-brick 400') }) });
    const firsts = r.tasks.slice(3).filter((x) => /FIRST get/.test(x.prompt)).map((x) => x.from);
    assert.ok(firsts.length >= 3 && firsts.length <= 6, firsts.join());
    assert.ok(firsts.slice(1).every((x, i) => x - firsts[i]! >= 30), firsts.join());
    assert.equal((await messages(dir)).length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('450 in the bag and 400 more needed: it is not there, and the third task tells the lead', () => {
  const k = know({ 'stone-brick': 450 }), claim = blocked('400 more bricks needed', 'stone-brick 400');
  let n: Need | undefined, tells = 0;
  for (let i = 1; i <= 3; i++) { const r = needRule(claim, 'x', k, !!n && isMet(n, k))(n, i); n = r.need; tells += r.tell ? 1 : 0; assert.match(needLine(n!, k, undefined, 0), i < 3 ? /FIRST get/ : /the lead and the team know/); }
  assert.deepEqual([tells, n!.had], [1, 450]);
  assert.equal(isMet(n!, know({ 'stone-brick': 850 })), true);
  assert.equal(needRule(claim, 'x', know({ 'stone-brick': 100 }))(n, 4).need!.had, 100, 'some were used: from there on');
  assert.equal(needRule(claim, 'x', know({ 'stone-brick': 350 }))(need(), 4).need!.had, 0, 'some came: they count');
});

test('told stays while a stock changes below the count; it ends when the need is met, or is another one', () => {
  const claim = blocked('no bricks', 'stone-brick 400');
  let n: Need | undefined = need({ times: 3, told: 9 }), tells = 0;
  for (const [i, there] of [10, 0, 60, 5, 399, 0, 200].entries()) { const r: ReturnType<ReturnType<typeof needRule>> = needRule(claim, 'x', know({}, [chest({ 'stone-brick': there })]))(n, 10 + i); n = r.need; tells += r.tell ? 1 : 0; assert.equal(n!.told, 9); }
  assert.deepEqual([tells, n!.times], [0, 10]);
  assert.equal(needRule(blocked('x', 'stone-brick 300'), 'x', know())(n, 20).need!.told, 9, 'fewer are lacking');
  assert.equal(needRule(claim, 'x', know(), true)(n, 20).need!.told, undefined, 'it was met');
  assert.equal(needRule(claim, 'x', know({ 'stone-brick': 400 }))(n, 20).need!.told, undefined, 'it was met by this task');
  assert.equal(needRule(blocked('x', 'steel-plate 3'), 'x', know())(n, 20).need!.told, undefined, 'another one');
  const aside = needLine(n!, know(), undefined, 0);
  assert.equal(needRule(goesOn('laid the belt'), 'x', know(), false, aside)(n, 20).need!.told, 9, 'a task that was to leave it alone says nothing of it');
  assert.deepEqual(needRule(goesOn('got them'), 'x', know())(n, 20), {});
});

test('the line is true and safe: no chest for power and fluids, nests for the combat role, far chests by car, chests together, another planet', () => {
  const line = (n: Need, k: Partial<Known> = {}) => needLine(n, { ...know(), ...k }, { x: 0, y: 0 }, 0), other = (what: string) => need({ kind: 'other', what, count: undefined });
  const named = (s: string) => need({ count: undefined, ...readWaitsFor(s)! });
  assert.match(line(named('power')), /No chest holds that\. Do what ends the lack of it: fuel or water for the generators/);
  for (const f of ['water', 'crude-oil', 'petroleum gas', 'sulfuric-acid 200']) assert.match(line(named(f)), /FIRST get what it waits for: [a-z-]+ \(.*It comes by pipe, not from a chest\. Do what ends the lack of it/, f);
  for (const n of [need({ kind: 'place', what: '1, 2' }), other('the nest at the stone field is dead')]) {
    assert.match(line(n), /for the agent with the combat role: ask it with board_request.*do not go near them yourself/);
    assert.match(line(n, { fights: true }), /clear them as playbook combat says/);
    for (const l of [line(n), line(n, { fights: true })]) assert.doesNotMatch(l, /Clear it|Do what ends that/);
  }
  assert.match(line(other('the owner to answer')), /Do what ends that\./);
  const far = (x: number, n = 500) => chest({ 'stone-brick': n }, { x, y: 0 });
  assert.match(line(need(), { chests: [far(DRIVE_TILES)] }), /Fetch it: 500 stone-brick in the steel-chest at 250, 0 \(seen [^;)]*; 250 tiles away, go by drive_to\)\./);
  assert.doesNotMatch(line(need(), { chests: [far(DRIVE_TILES - 1)] }), /drive_to/);
  assert.doesNotMatch(needLine(need(), know({}, [far(900)]), undefined, 0), /tiles away/, 'where it stands is not known');
  assert.match(line(need(), { chests: [far(1, 100), far(2, 150), far(3, 150), far(4, 20)] }), /Fetch it from these together: 150 [^.]* at 2, 0 [^.]*; 150 [^.]* at 3, 0 [^.]*; 100 [^.]* at 1, 0 [^;.]*\./);
  assert.match(line(need(), { chests: [1, 2, 3, 4].map((x) => far(x, 100)) }), /A part of it is there: (?:100 [^.;]*(?:; )?){3}\. For the rest make it/, 'at most three');
  assert.match(line(need({ had: 100 }), { bag: new Map([['stone-brick', 400]]), chests: [far(1, 100)] }), /Fetch it: 100/, '300 of the 400 came');
  const madeOn = (item: string) => (item === 'stone-brick' ? { surface: 'vulcanus', n: 80 } : undefined);
  assert.match(line(need(), { madeOn }), /No chest known here holds it\. Ask with board_request to have it sent from vulcanus, where 80 a minute are made\. Do not try/);
  assert.match(line(need(), { madeOn, chests: [far(1, 50)] }), /For the rest ask with board_request to have it sent from vulcanus/);
  assert.match(line(need({ what: 'steel-plate' }), { madeOn }), /else make it/);
});

test('a place to be cleared needs a clearing word at its spot, never coordinates alone', () => {
  const seen = 'body at -169,186 (gone); clear -165,100 only if someone sees a nest there';
  assert.deepEqual(readWaitsFor(seen), { kind: 'place', what: '-165, 100' });
  for (const s of ['the body at -169,186 to reappear (it is not there now)', 'chest at 10,20 is empty', 'ship over 10,20', 'at 10,20 the belt is empty', 'the area at 10,20 is clear', 'no free slot in the chest at 10,20']) assert.equal(readWaitsFor(s)!.kind, 'other', s);
  for (const s of ['clear 10,20', 'free 10,20', 'remove the belt at 10,20', '10,20 to be cleared', 'the place at 10, 20 to be cleared', 'chest at 1,2 empty, clear 10,20']) assert.deepEqual(readWaitsFor(s), { kind: 'place', what: '10, 20' }, s);
});

test('a technology is read by the names the game has', () => {
  for (const s of ['research of rocket-silo to finish', 'rocket-silo research to finish', 'Research: rocket silo', 'rocket-silo to be researched.']) assert.deepEqual(readWaitsFor(s), { kind: 'technology', what: 'rocket-silo' }, s);
  assert.deepEqual(readWaitsFor('technology automation 2'), { kind: 'technology', what: 'automation-2' }, 'the longest name');
  assert.deepEqual(readWaitsFor('technology warp-drive'), { kind: 'other', what: 'technology warp-drive' }, 'no such name: nobody can queue it');
  assert.deepEqual(readWaitsFor('research needs 50 automation-science-pack'), { kind: 'item', what: 'automation-science-pack', count: 50 });
});

test('two needs in turn, and goes_on with waits_for, are counted for the order: one message at the third', () => {
  const run = (claims: FinishClaim[]) => { let n: Need | undefined; return claims.map((c, i) => { const r = needRule(c, 'x', know())(n, i + 1); n = JSON.parse(JSON.stringify(r.need)); return r.tell; }); };
  const a = blocked('no bricks', 'stone-brick 400'), b = blocked('no steel', 'steel-plate 20'), on = goesOn('half is laid', 'stone-brick 400');
  const turns = run([a, b, a, b, a, b, a, b]);
  assert.deepEqual(turns.map(Boolean), [false, false, true, false, false, false, false, false]);
  assert.match(turns[2]!, /waits for 400 stone-brick and 20 steel-plate in turn: 3 tasks named them and nothing changed/);
  assert.deepEqual(run([on, on, on, on]).map(Boolean), [false, false, true, false]);
  assert.deepEqual(run([a, on, b, a]).map(Boolean), [false, false, true, false]);
  assert.deepEqual(run([a, a, a, b, a, b, a, b, a]).map(Boolean), [false, false, true, false, false, false, false, true, false], 'a new one after that is told of too, once');
  const n = needRule(b, 'x', know())(need({ times: 2 }), 5).need!; // the other one was met meanwhile
  assert.equal(needRule(b, 'x', know({ 'stone-brick': 400 }))(n, 6).tell, undefined);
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
    const r = await play(t, dir, 'mira', { minutes: 13, act: () => ({ claim: blocked('Cannot go on: no stone-brick left.') }) });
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

test('goes_on is no block: after a task that only looked the order waits from the first on without resting; blocked rests', async (t) => {
  const gaps = async (claim: FinishClaim, minutes = 9) => {
    const dir = tmp();
    try {
      await orderOf(dir, 'mira', 'lay the belt');
      const r = await play(t, dir, 'mira', { minutes, act: () => ({ did: false, claim }) });
      return { gaps: r.tasks.slice(1).map((x, i) => x.from - r.tasks[i]!.to), last: r.tasks.at(-1)!.prompt, need: new Board(dir).read()[0]!.needs, notes: new Board(dir).read()[0]!.notes };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  const on = await gaps(goesOn('half of it lies')), no = await gaps(blocked('no belts'), 24);
  t.diagnostic(`blocked gaps ${no.gaps}`);
  assert.deepEqual(on.gaps.map(Math.round), [1, 2, 2], on.gaps.join());
  assert.deepEqual(no.gaps.slice(0, 3).map(Math.round), [1, 2, 5], no.gaps.join());
  assert.equal(on.need, undefined);
  assert.equal(on.notes!.length, 1, 'the order stays open with the note');
  assert.match(on.last, /"half of it lies"\. Do not repeat what is done, go on with what is still open\. When all of it/);
});

const P13775 = 'NOW otto: otto, done confirmed. The ore by the foundries at 100,12 is nearly gone, so build nothing more there. One goal, yours turn after turn: casting-iron over 1,800 a minute at the cell -165,87. Set your 7 foundry there as melters and casters. Board every 15 minutes.';
/** A game hour of the order of 27 Dec that never rested: each task ends blocked for the same thing, after its note and an own message on the board. lead: he writes of it at that minute. */
async function hour(t: { mock: { method: any }; diagnostic: (s: string) => void }, lead?: number) {
  const dir = tmp();
  try {
    await orderOf(dir, 'otto', P13775);
    const id = new Board(dir).read()[0]!.id;
    let wrote: number | undefined, writing: Promise<unknown> | undefined;
    const r = await play(t, dir, 'otto', { minutes: 60, team: true, act: (n) => ({ s: 15, did: false, claim: blocked(`board_platform refuses travel: no open order says travel to vulcanus (task ${n})`, 'travel to vulcanus'), say: `Order ${id}: casting-iron is on Vulcanus and I cannot travel there.` }),
      each: (min) => { if (lead !== undefined && !writing && min >= lead) { wrote = min; writing = new Board(dir).message('lead', 'otto', `${id}: go on with the casting cell`, null); } } });
    await writing;
    const gaps = r.tasks.slice(1).map((x, i) => x.from - r.tasks[i]!.to);
    t.diagnostic(`order turns in the hour: ${r.tasks.length}; gaps ${gaps.map((g) => g.toFixed(1))}`);
    return { tasks: r.tasks, gaps, wrote };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('the order of 27 Dec, "Board every 15 minutes": the same block rests 1, 2, 5, 10 minutes, the agent\'s own note and board message end none', async (t) => {
  const { tasks, gaps } = await hour(t);
  assert.deepEqual(gaps.slice(0, 5).map(Math.round), [1, 2, 5, 10, 10], gaps.join());
  assert.ok(tasks.length <= 9, `${tasks.length} tasks`);
});

test('a lead who writes of that order at minute 20 ends its rest, and the rests begin short again', async (t) => {
  const { tasks, gaps, wrote } = await hour(t, 20);
  const next = tasks.findIndex((x) => x.from >= wrote!);
  assert.ok(tasks[next]!.from - wrote! < 1.5, `at ${tasks[next]!.from}, written at ${wrote}`);
  assert.deepEqual(gaps.slice(next, next + 3).map(Math.round), [1, 2, 5], gaps.join());
});

test('what came ends the wait once: a second task with the same need is no loop', async (t) => {
  const dir = tmp();
  try {
    await orderOf(dir, 'mira', 'upgrade the furnaces');
    const memory = new Memory(), put = (n: number) => memory.remember('inventory', 'me', [{ name: 'stone-brick', count: n }], { tick: 0, wall: 0 });
    put(50);
    const r = await play(t, dir, 'mira', { minutes: 20, memory, act: (n) => (n === 1 ? { did: false, claim: blocked('too few bricks', 'stone-brick 400') } : { did: false }), each: (min) => { if (min > 1.2) put(450); } });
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
    await b.addPlan('human:owner', 'NOW: build walls');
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
    await b.editPlan('human:owner', id, 'NOW mira: a third thing');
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
      if (sent.length > 20 || (sent.length > 2 && /FIRST get/.test(JSON.stringify(req.messages[0])))) ctl.abort(); // other turns come while the order rests
      const r = sent.length === 1 ? calls([['craft', { recipe: 'iron-gear-wheel', count: 1 }]]) : calls([['finish_task', { status: 'blocked', reason: 'Only 3 of 27 stand.', waits_for: 'stone-brick 400' }]]);
      return { ...r, content: r.content.map((b) => ({ ...b, id: `call${sent.length}` })), model: 'claude-sonnet-5-5' };
    } } as never;
    let tick = 100;
    const stop = setTimeout(() => ctl.abort(), 30_000);
    await executeRun({ agent: 'mira', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 50 }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board: new Board(boardDir),
      connect: async () => ({ hands: fakeHands().hands, close: () => {}, memory: new Memory(), tick: async () => (tick += sent.length > 1 ? 4000 : 10), place: async () => ({ surface: 'vulcanus' }), onPlace: () => {} }) } as any);
    clearTimeout(stop);
    const b = new Board(boardDir), id = b.read()[0]!.id;
    assert.deepEqual([b.need(id, 'mira')!.what, b.need(id, 'mira')!.count], ['stone-brick', 400]);
    assert.match(JSON.stringify(sent.at(-1)[0]), /Your task now is this order.*FIRST get what it waits for: 400 stone-brick\. No chest known holds it/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the tool says it in few words', () => {
  const spec = defaultTools().specs().find((s) => s.name === 'finish_task')!;
  assert.ok(JSON.stringify(spec).length < 1250, String(JSON.stringify(spec).length));
});

test('a whole run: the rest after a block ends when the robots\' store holds the item, and nothing else calls the model meanwhile', { timeout: 60_000 }, async () => {
  const dir = tmp(), boardDir = path.join(dir, 'board'), ctl = new AbortController(), sent: { text: string; tick: number }[] = [];
  try {
    await orderOf(boardDir, 'mira', 'upgrade the furnaces');
    fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ ...charter, name: 'c' }));
    let tick = 100, bricks = 0;
    const fh = fakeHands(), memory = new Memory(), all = { free: 9, all: 9 };
    memory.moveTo('vulcanus');
    memory.remember('production_10m', 'me', { frame: '10m', rows: [{ item: 'steel-plate', produced: 116, consumed: 283 }] }, { tick, wall: Date.now() });
    let map = false, quiet = 0;
    const opened: number[] = [];
    const self = fh.hands.self.bind(fh.hands);
    Object.assign(fh.hands, { self: async () => ({ ...(await self()), tick }), openMap: async () => { map = true; opened.push(tick); return { ok: true, render_mode: 'chart' }; }, closeMap: async () => { map = false; return { ok: true }; } });
    (fh.hands.looks as any).memory = memory; // as in Looks
    (fh.hands.looks as any).p = { name: 'mira', bridge: { raw: async (q: { code?: string }) => { if (q.code?.includes('get_contents') && !map) quiet++; // the bricks come in the fourth rest, the first long one (10 minutes)
      const last = orders()[3]; if (last && tick > last.tick + 6000) bricks = 400; return { ok: true, result: JSON.stringify({ ports: [{ name: 'roboport', position: { x: 0, y: 0 }, construction: 55, logistic: 25, network: 1 }], chests: [], networks: [{ id: 1, construction: all, logistic: all, items: [{ name: 'stone-brick', count: bricks }] }] }) }; } } };
    const orders = () => sent.filter((x) => /Your task now is this order/.test(x.text));
    const model = { id: 'claude-sonnet-5-5', call: async (req: any) => {
      sent.push({ text: JSON.stringify(req.messages[0]), tick });
      if (orders().length > 4 || sent.length > 200) ctl.abort();
      const r = calls([['finish_task', { status: 'blocked', reason: 'Only 3 of 27 stand.', waits_for: 'stone-brick 400' }]]);
      return { ...r, content: r.content.map((b) => ({ ...b, id: `call${sent.length}` })), model: 'claude-sonnet-5-5' };
    } } as never;
    const stop = setTimeout(() => ctl.abort(), 30_000);
    await executeRun({ agent: 'mira', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 50 }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board: new Board(boardDir),
      connect: async () => ({ hands: fh.hands, close: () => {}, memory, tick: async () => (tick += 20), place: async () => ({ surface: 'vulcanus' }), onPlace: () => {} }) } as any);
    clearTimeout(stop);
    const [, , , fourth, fifth] = orders();
    assert.ok(fifth, `${sent.length} prompts`);
    assert.ok(fifth!.tick - fourth!.tick < 30_000, `after ${fifth!.tick - fourth!.tick} ticks`);
    assert.equal(quiet, 0, 'the store is read with the map open only');
    assert.ok(opened.length >= 2 && opened.slice(1).every((x, i) => x - opened[i]! >= 18_000), `the map was opened at ${opened}`);
    assert.ok(sent.length - orders().length <= orders().length * 3, `side work at its pace: ${sent.length} calls, ${orders().length} on the order`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a whole run: a human who names the resting order in chat gets it its next task; a teammate\'s chat line does not', { timeout: 60_000 }, async () => {
  const waited = async (from: string): Promise<number> => {
    const dir = tmp(), boardDir = path.join(dir, 'board'), ctl = new AbortController(), orders: number[] = [];
    try {
      await orderOf(boardDir, 'mira', 'upgrade the furnaces');
      fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ ...charter, name: 'c' }));
      let tick = 100, n = 0;
      const model = { id: 'claude-sonnet-5-5', call: async (req: any) => {
        if (/Your task now is this order/.test(JSON.stringify(req.messages[0]))) orders.push(tick);
        if (orders.length > 4 || ++n > 300) ctl.abort(); // the chat line comes in the fourth rest, the first long one
        const r = calls([['finish_task', { status: 'blocked', reason: 'Only 3 of 27 stand.', waits_for: 'stone-brick 400' }]]);
        return { ...r, content: r.content.map((b) => ({ ...b, id: `call${n}` })), model: 'claude-sonnet-5-5' };
      } } as never;
      const stop = setTimeout(() => ctl.abort(), 20_000);
      await executeRun({ agent: 'mira', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 50 }, {
        model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board: new Board(boardDir), agentNames: ['mira', 'juno'],
        connect: async () => ({ hands: fakeHands().hands, close: () => {}, memory: new Memory(), tick: async () => (tick += 20), place: async () => ({ surface: 'vulcanus' }), onPlace: () => {},
          heard: async (since: number) => [{ tick: 35_000, kind: 'chat', from, text: 'mira, the furnaces can go on', pings: [] }].filter((l) => tick >= 35_000 && l.tick > since) }) } as any);
      clearTimeout(stop);
      return (orders[4] ?? Infinity) - orders[3]!;
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  const human = await waited('hana'), mate = await waited('juno');
  assert.ok(human > 0 && human < 20_000, `a human: after ${human} ticks`);
  assert.ok(mate >= 36_000, `a teammate: after ${mate} ticks`);
});
