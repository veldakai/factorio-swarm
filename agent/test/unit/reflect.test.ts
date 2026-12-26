// The look back of an agent (agent/src/reflect.ts, reflect-run.ts, reflect-facts.ts): its rules, its store over a restart, a model that fails, is slow or
// talks rubbish, an attack in the middle, and six hours of play with made-up models.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { begunSince, emptyRecords, facts, figure, gauge, takeEvent, takeResult, takeSpan, type Gauge } from '../../src/look-back.ts';
import { BEFORE, DEFAULTS, due, EARLY_EVERY, factsOf, HELP_EVERY, judge, linesFor, MAX_GOALS, MAX_QUESTION_CHARS, MAX_SHORT_LINES, MAX_TRIES, nothingKept, ordersBeside, OWN_AN_HOUR, question, readAnswer, SCHEMA, schemaFor, settingsOf, skips, standing, systemText, take, taskFor, testDue, triedTwice, type Answer, type Decision, type Fact, type Stored } from '../../src/reflect.ts';
import { ASK_MS, FACTS_MS, factsProcess, fileDecisions, fileSettings, reflectDir, Reflection, STALE_MS, type ReflectDeps } from '../../src/reflect-run.ts';
import type { FactsGot } from '../../src/reflect-facts.ts';
import { createTracer, type Attrs, type Tracer } from '../../src/trace.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { runCharter, type DriverOptions } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { say } from '../../src/model.ts';
import { executeRun } from '../../src/run.ts';
import { fakeHands } from './helpers.ts';

const MIN = 3600, WALL = Date.UTC(2099, 0, 2, 12); // a minute in ticks
const PLACE: Gauge = { k: 'place', kind: 'keep', surface: 'nauvis', x: 104, y: -55 };
const LIST: Fact[] = [
  { text: 'Your order p1: "coal"' }, { id: 'goal', text: '[goal] Its number: 60', gauge: { k: 'goal', what: 'coal made per minute' }, what: 'coal made per minute', before: [60, 60, 60, 60, 60] },
  { id: 'r1', text: '[r1] came back', gauge: PLACE, what: "the team's minutes an hour keeping alive at 104,-55", before: [10, 8, 12, 9, 11] },
];
const said = (o: Record<string, unknown> = {}): string => JSON.stringify({ came_back: 'fuel by hand', runs_out: '', why: 'it comes back', decision: 'REMOVE CAUSE', first_step: 'Lay a coal belt to 104,-55', message: '', measured_by: 'r1', look_after_minutes: 60, can_go_on: true, cannot: '', left_behind: '', ...o });
const answer = (o: Record<string, unknown> = {}): Answer => { const a = readAnswer(said(o), LIST); assert.ok(!('bad' in a), JSON.stringify(a)); return a; };
const at = (min: number) => ({ at: WALL + min * 60_000, tick: min * MIN });

test('due: after 15 minutes of play and not a tick before; three short ones, the fourth is full; switched off or never begun: none', () => {
  const s: Stored = { ...nothingKept(), lastTick: 1000 };
  assert.equal(due(s, DEFAULTS, 1000 + 15 * MIN - 1), undefined);
  assert.equal(due(s, DEFAULTS, 1000 + 15 * MIN), 'short');
  assert.deepEqual([1, 2, 3, 4, 7].map((count) => due({ ...s, count }, DEFAULTS, 1e6)), ['short', 'short', 'full', 'short', 'full']);
  assert.equal(due(s, { ...DEFAULTS, on: false }, 1e6), undefined);
  assert.equal(due(nothingKept(), DEFAULTS, 1e6), undefined);
  assert.equal(due(s, { ...DEFAULTS, minutes: 30 }, 1000 + 30 * MIN - 1), undefined);
});

test('a short one asks nothing when no task ended, no number got worse and nothing is to be judged; a full one always asks', () => {
  assert.equal(skips('short', 0, false, false), true);
  assert.deepEqual([skips('short', 1, false, false), skips('short', 0, true, false), skips('short', 0, false, true), skips('full', 0, false, false)], [false, false, false, false]);
});

test('settings: what the file says, else the defaults; a slip in it switches off, never on', () => {
  assert.deepEqual(settingsOf('{"on":false,"minutes":30,"full_every":2,"off_for":["kit"]}'), { ...DEFAULTS, on: false, minutes: 30, full_every: 2, off_for: ['kit'] });
  assert.equal(DEFAULTS.full_model, 'claude-haiku-5-5');
  assert.deepEqual(['claude-sonnet-5-6', 'jev-1.16.0', 'claude-nonsense', 7].map((full_model) => settingsOf(JSON.stringify({ full_model })).full_model), ['claude-sonnet-5-6', DEFAULTS.full_model, DEFAULTS.full_model, DEFAULTS.full_model]);
  for (const bad of [undefined, 'null', '7', '{"minutes":1,"full_every":0,"off_for":3}']) assert.deepEqual(settingsOf(bad), DEFAULTS);
  for (const slip of ['{', '{on:false}', '{"on":"no"}', '{"on":0}']) assert.deepEqual(settingsOf(slip), { ...DEFAULTS, on: false });
});

test('judge: only half of the lowest or twice the highest of the five hours before, and 3 away from it, is a change; what was never begun is not tried', () => {
  const d = (before: (number | null)[], g: Gauge = PLACE, o: Partial<Decision> = { tries: 1 }): Decision => ({ ...take(nothingKept(), answer(), LIST, at(0)).decision, gauge: g, before, ...o });
  const usual = [10, 8, 12, 9, 11];
  assert.deepEqual([4, 4.1, 24, 23.9, 9, 0].map((later) => judge(d(usual), later)), ['better', 'unclear', 'worse', 'unclear', 'unclear', 'better']);
  assert.deepEqual([judge(d([6, 6, 6, 6, 6]), 3), judge(d([5.8, 6, 6, 6, 6]), 2.9)], ['better', 'unclear']); // 3 away, and a little less than 3
  assert.equal(judge(d([20, 1, 0, 0, 3]), 2), 'unclear'); // a large repeat that comes and goes: chance, not help
  assert.equal(judge(d([10, 8, null, 9, 11]), 0), 'unclear'); // what it does by itself is not known
  assert.deepEqual([judge(d(usual), undefined), judge(d([null, 8, 8, 8, 8]), 1)], ['unknown', 'unknown']);
  assert.equal(judge(d(usual, { k: 'goal', what: 'coal made per minute' }), 24), 'better');
  assert.equal(judge(d([20, 20, 20, 20, 20], { k: 'goal', what: 'nest near 1,2 on nauvis' }), 8), 'better');
  assert.deepEqual([judge(d(usual, PLACE, {}), 0), judge(d(usual, PLACE, { worked: true }), 0)], ['untried', 'better']);
});

test('an answer is read and checked: rubbish, an unknown decision, a decision without its step or message are none; the minutes are at least 60', () => {
  assert.deepEqual(readAnswer('I would rather not', LIST), { bad: 'no JSON' });
  assert.deepEqual(readAnswer(said({ decision: 'DANCE' }), LIST), { bad: 'no such decision: DANCE' });
  assert.deepEqual(readAnswer(said({ first_step: ' none ' }), LIST), { bad: 'REMOVE CAUSE without a first step' });
  assert.deepEqual(readAnswer(said({ decision: 'ASK FOR HELP' }), LIST), { bad: 'ASK FOR HELP without a message' });
  assert.deepEqual([answer({ look_after_minutes: 3 }).minutes, answer({ look_after_minutes: 75 }).minutes, answer({ look_after_minutes: 999 }).minutes, answer({ look_after_minutes: 'soon' }).minutes], [60, 75, 120, 60]);
  assert.deepEqual([answer({ measured_by: '[r1]' }).by, answer({ measured_by: 'r9' }).by, answer({ measured_by: 'none' }).by], ['r1', undefined, undefined]);
  assert.equal(answer({ cannot: 'Nothing blocks me yet.' }).cannot, ''); // it can go on
  assert.equal(answer({ decision: 'continue', first_step: '' }).word, 'CONTINUE');
  assert.equal(answer({ runs_out: undefined, 'runs_out>What will run out next.': 'coal at 5, 5' }).runsOut, 'coal at 5, 5'); // seen in a live answer
  assert.deepEqual([answer({ left_behind: 'unknown. The facts do not list it.' }).leftBehind, answer({ left_behind: '4 poles at 5, 5' }).leftBehind], ['', '4 poles at 5, 5']);
});

test('a decision stands until its test time is over: another one is not taken before, one that cannot go on is', () => {
  const s = nothingKept(), one = take(s, answer(), LIST, at(0)).decision;
  assert.deepEqual([one.before?.[0], one.what, one.minutes], [10, "the team's minutes an hour keeping alive at 104,-55", 60]);
  assert.deepEqual([testDue(one, 60 * MIN - 1), testDue(one, 60 * MIN)], [false, true]);
  const held = take(s, answer({ decision: 'CHANGE APPROACH', first_step: 'something else' }), LIST, at(15));
  assert.deepEqual([held.held, held.decision.word, standing(s)?.id], ['CHANGE APPROACH', 'CONTINUE', one.id]);
  assert.equal(take(s, answer({ decision: 'GIVE UP' }), LIST, at(16)).held, 'GIVE UP');
  assert.equal(take(s, answer({ first_step: 'another' }), LIST, at(66)).held, 'REMOVE CAUSE'); // its time ran out while the model thought: it is judged first, at the next look
  const left = take(s, answer({ decision: 'CHANGE APPROACH', first_step: 'something else', can_go_on: false, cannot: 'biters at the place' }), LIST, at(67));
  assert.deepEqual([left.early?.id, one.ended, standing(s)?.id], [one.id, 'biters at the place', left.decision.id]);
  const stop = answer({ can_go_on: false, cannot: 'no pipe' });
  assert.equal(take(s, stop, LIST, { at: WALL, tick: 67 * MIN + EARLY_EVERY - 1 }).held, 'REMOVE CAUSE'); // at most once an hour
  assert.equal(take(s, stop, LIST, { at: WALL, tick: 67 * MIN + EARLY_EVERY }).early?.id, left.decision.id);
});

test('GIVE UP ends what the agent set itself, never an order, and sets nothing new', () => {
  const s = nothingKept(), one = take(s, answer(), LIST, at(0)).decision;
  take(s, answer({ decision: 'GIVE UP', why: 'not worth it', can_go_on: false, cannot: 'the ore is gone' }), LIST, at(25));
  assert.deepEqual([one.ended, standing(s), taskFor(s, false, 25 * MIN), linesFor(s, false)], ['the ore is gone', undefined, undefined, []]);
  assert.match(systemText('ada', false), /An order is never given up here/);
});

test('ASK FOR HELP is one message, at most one an hour', () => {
  const s = nothingKept(), help = answer({ decision: 'ASK FOR HELP', message: 'I need 200 pipe at 5, 5' });
  assert.equal(take(s, help, LIST, at(0)).message, 'I need 200 pipe at 5, 5');
  assert.equal(take(s, help, LIST, { at: WALL, tick: HELP_EVERY - 1 }).message, undefined);
  assert.equal(take(s, help, LIST, { at: WALL, tick: HELP_EVERY }).message, 'I need 200 pipe at 5, 5');
});

test('the same decision about the same number twice without effect: the third is kept for the team review and nothing follows from it', () => {
  const s = nothingKept();
  for (const [min, x] of [[0, 104], [90, 110]] as const) { // the middle of the place moved a little
    const d = take(s, answer(), LIST, at(min)).decision;
    d.gauge = { ...PLACE, x }; d.result = min ? 'unclear' : 'worse'; d.tries = 1;
  }
  assert.ok(triedTwice(s, { word: 'REMOVE CAUSE', gauge: PLACE }));
  assert.equal(triedTwice(s, { word: 'REMOVE CAUSE', gauge: { ...PLACE, x: 300 } }), false);
  const third = take(s, answer(), LIST, at(180)).decision;
  assert.deepEqual([third.again, standing(s), linesFor(s, false), taskFor(s, false, 180 * MIN)], [true, undefined, [], undefined]);
  delete s.decisions[1]!.result; s.decisions[1]!.ended = 'no pipe'; // given up early is no effect either
  assert.ok(triedTwice(s, { word: 'REMOVE CAUSE', gauge: PLACE }));
  s.decisions[1]!.tries = 0; // never begun: not tried
  assert.equal(triedTwice(s, { word: 'REMOVE CAUSE', gauge: PLACE }), false);
  s.decisions[1]!.worked = true; // begun beside an order
  assert.ok(triedTwice(s, { word: 'REMOVE CAUSE', gauge: PLACE }));
  s.decisions[1]!.result = 'better'; delete s.decisions[1]!.ended;
  assert.equal(triedTwice(s, { word: 'REMOVE CAUSE', gauge: PLACE }), false);
});

test('two lines at most for the prompt; nests are for the combat role; CONTINUE says only what runs out', () => {
  const s = nothingKept();
  take(s, answer({ first_step: 'End the nest at 164,-33', why: 'attacks' }), LIST, at(0));
  assert.equal(linesFor(s, false).length, 2);
  assert.ok(linesFor(s, false).every((l) => !l.includes('\n')));
  assert.match(linesFor(s, false)[1]!, /comes first.*judged by the team's minutes.*10 in the hour before\..*do not go near them yourself/);
  assert.doesNotMatch(linesFor(s, true).join(), /do not go near/);
  assert.match(taskFor(s, false, 0)!.text, /REMOVE CAUSE.*End the nest[\s\S]*do not go near them yourself[\s\S]*finish_task/);
  const c = nothingKept();
  take(c, answer({ decision: 'CONTINUE', first_step: '' }), LIST, at(0));
  assert.deepEqual(linesFor(c, false), []);
  take(c, answer({ decision: 'CONTINUE', first_step: '', runs_out: 'coal at 5, 5' }), LIST, at(15));
  assert.match(linesFor(c, false).join('\n'), /^Your own look back at 12:15 UTC said what runs out next in your area: "coal at 5, 5"[^\n]*$/);
  take(c, answer({ decision: 'CONTINUE', first_step: '', runs_out: 'coal at 5, 5', left_behind: '4 gun turrets at 90, 90' }), LIST, at(30));
  assert.equal(linesFor(c, false).length, 2);
  assert.match(linesFor(c, false)[1]!, /lies about and nobody needs: "4 gun turrets at 90, 90"\. Look whether that is so.*unless an order says to leave it/);
});

test('a place near a known nest carries the nest line in every form of the answer, also when no nest is named', () => {
  const nests = [{ x: 104, y: -150 }], warned = /do not go near them yourself/;
  const said = (o: Record<string, unknown>, known = nests) => { const s = nothingKept(); return { s, t: take(s, answer({ measured_by: 'none', why: 'losses', came_back: 'losses', ...o }), LIST, at(0), known) }; };
  assert.match(linesFor(said({ first_step: 'Place turrets at 104,-55' }).s, false).join(), warned); // 95 tiles
  assert.match(linesFor(said({ first_step: 'Place turrets there', came_back: 'losses at 104, -55' }).s, false).join(), warned);
  assert.match(linesFor(said({ first_step: 'Place turrets there', measured_by: 'r1' }).s, false).join(), warned); // "there" is the place of its number
  assert.match(linesFor(said({ first_step: 'Place turrets at 104,-55' }).s, true).join(), /playbook combat/);
  for (const [y, is] of [[-50, true], [-49, false]] as const) assert.equal(warned.test(linesFor(said({ first_step: `Place turrets at 104,${y}` }).s, false).join()), is); // 100 tiles exactly
  assert.doesNotMatch(linesFor(said({ first_step: 'Place turrets at 104,-55' }, []).s, false).join(), warned);
  for (const o of [{ runs_out: 'magazines at 104,-55' }, { left_behind: '3 poles at 104,-55' }]) assert.match(linesFor(said({ decision: 'CONTINUE', first_step: '', ...o }).s, false).join(), warned);
  assert.match(said({ decision: 'ASK FOR HELP', message: 'Place turrets at 104,-55' }).t.message!, /Nests are near there: that part is for the agent with the combat role/);
  assert.equal(said({ decision: 'ASK FOR HELP', message: 'Combat role: clear the nest at 104,-150' }).t.message, 'Combat role: clear the nest at 104,-150');
});

test('at most two tasks of its own in an hour of play, whatever it decides, and a decision that changes its number does not get more', () => {
  const s = nothingKept(), min = (m: number) => m * MIN;
  s.ownTicks = [min(10), min(30)];
  take(s, answer({ measured_by: 'goal' }), LIST, at(40));
  assert.equal(taskFor(s, false, min(70) - 1), undefined);
  assert.ok(taskFor(s, false, min(70))); // an hour after the first of them
});

test('the question: the last decision and its number stand first, 20 lines of facts at most, and CONTINUE is not talked down', () => {
  const s = nothingKept(), one = take(s, answer(), LIST, at(0)).decision, list = Array.from({ length: 30 }, (_, i) => ({ text: `fact ${i}` }));
  const ask = (tick: number, kind: 'short' | 'full' = 'short') => question(list, s, { agent: 'ada', fights: false, ended: ['done: a', 'blocked: b', 'done: c', 'done: d'], low: 'coal is low', tick }, kind);
  const text = ask(15 * MIN), sheet = text.split('\n\n')[0]!.split('\n').slice(1);
  assert.equal(sheet.length, MAX_SHORT_LINES);
  assert.match(sheet[0]!, /^Your decision REMOVE CAUSE, 15 min ago: "Lay a coal belt to 104,-55"\. The team's minutes.*: 10 in the hour before it \(8 to 12 in the 4 hours before that\); now it is too early to tell, 45 more minutes\. Nothing in the records shows that you began it yet\.$/); // on live records an agent wrote that it had done such a step
  one.tries = 1;
  assert.doesNotMatch(ask(15 * MIN), /began it/);
  assert.match(sheet.at(-1)!, /coal is low/);
  assert.doesNotMatch(text, /"done: a"/); // the last three tasks
  assert.match(text, /stands for 45 more minutes: answer CONTINUE/);
  one.later = 7; one.result = 'unclear'; // the numbers with their hours, and no verdict
  assert.match(ask(75 * MIN), /10 in the hour before it \(8 to 12 in the 4 hours before that\); 7 in the last hour\. It moves about as much by itself, so that proves nothing\./);
  assert.doesNotMatch(ask(75 * MIN), /helped|more minutes/);
  one.later = 1; one.result = 'better';
  assert.match(ask(75 * MIN), /1 in the last hour\. It never was so good in the five hours before/);
  one.result = 'untried';
  assert.match(ask(75 * MIN), /Nothing in the records shows that you began it/);
  assert.doesNotMatch(ask(75 * MIN), /in the last hour/);
  assert.match(ask(75 * MIN), /4\. What did you leave behind after a fight or a build.*turrets, poles, chests, roboports, ghosts/);
  for (const kind of ['short', 'full'] as const) assert.match(ask(75 * MIN, kind), /3\. What will run out next.*Is it built wrong for its rate: many single cells, speed modules where productivity fits\?/);
  assert.match(ask(75 * MIN, 'full'), /what will last/);
  const long = Array.from({ length: 60 }, () => ({ text: 'x'.repeat(300) })); // the longest it can get, and the first facts stay
  for (const kind of ['short', 'full'] as const) {
    const q = question(long, s, { agent: 'ada', fights: false, ended: Array(9).fill('y'.repeat(900)), low: 'z'.repeat(900), tick: 75 * MIN }, kind);
    assert.ok(q.length <= MAX_QUESTION_CHARS && q.length > MAX_QUESTION_CHARS - 400, String(q.length));
    assert.match(q, /xxx[\s\S]*QUESTIONS\n1/);
  }
  const goals = Array.from({ length: 6 }, (_, i) => ({ text: `Goal of bob (p${i}): ${'g'.repeat(150)}` })), repeats = Array.from({ length: 7 }, (_, i) => ({ text: `[r${i + 1}] came back: ${'r'.repeat(180)}` }));
  const cut = question([...goals, ...repeats], s, { agent: 'ada', fights: false, ended: Array(3).fill('y'.repeat(300)), tick: 75 * MIN }, 'full'); // goals of others beyond two go before any repeat
  assert.ok(cut.match(/^Goal of bob/gm)!.length < 6 && cut.length <= MAX_QUESTION_CHARS);
  assert.equal(cut.match(/^\[r\d\]/gm)!.length, 7);
  assert.match(systemText('ada', false), /CONTINUE: a full answer.*Being asked is no reason to change/);
  assert.deepEqual((SCHEMA.required as string[]).sort(), Object.keys(SCHEMA.properties as object).sort());
});

// ----- the numbers, from records -----

const nano = (ms: number) => `${Math.round(ms)}000000`;
const tool = (name: string, end: number, args: object, more: Attrs = {}, seconds = 60) => ({ name: `tool ${name}`, startTimeUnixNano: nano(end - seconds * 1000), endTimeUnixNano: nano(end), attributes: { 'swarm.tool.arguments': JSON.stringify(args), 'swarm.tool.ok': true, ...more } });
const ago = (min: number) => WALL - min * 60_000;

test('gauge: minutes an hour at a place, own minutes, a failure, deaths and the goal, only from the time asked; no record is unknown, not zero', () => {
  const r = emptyRecords();
  for (const m of [50, 40, 10]) takeSpan(r, 'ada', tool('rebuild_losses', ago(m), { x: 104, y: -55 }));
  takeSpan(r, 'bo', tool('rebuild_losses', ago(5), { x: 120, y: -50 }));
  takeSpan(r, 'bo', tool('rebuild_losses', ago(4), { x: 400, y: 400 })); // elsewhere
  takeSpan(r, 'ada', tool('craft', ago(3), { item: 'pipe' }, { 'swarm.tool.ok': false, 'swarm.tool.reason': 'no iron-plate at 3, 4' }));
  takeSpan(r, 'ada', { name: 'death', startTimeUnixNano: nano(ago(2)), endTimeUnixNano: nano(ago(2)), attributes: {} });
  const of = (g: Gauge, from: number) => gauge(r, 'ada', g, ago(from), WALL);
  assert.ok(Math.abs(of(PLACE, 60)! - (1 + 5 + 5 + 1)) < 0.01); // thinking up to 5 minutes belongs to a call
  assert.ok(Math.abs(of(PLACE, 20)! - (5 + 1) * 3) < 0.01); // 20 minutes, an hour of them
  assert.equal(of({ ...PLACE, surface: 'vulcanus' }, 20), 0);
  assert.equal(of({ k: 'deaths' }, 30), 2);
  assert.equal(of({ k: 'fail', tool: 'craft', reason: 'no iron-plate at 9, 9' }, 30), 2);
  assert.ok(of({ k: 'own', kind: 'keep' }, 60)! > 10);
  assert.equal(of(PLACE, 4), undefined); // too short to tell
  assert.equal(gauge(emptyRecords(), 'ada', PLACE, ago(20), WALL), undefined);
  takeEvent(r, { kind: 'plan_posted', agent: 'human:lead', plan: 'p1', text: 'ada: raise coal to 100 a minute', at: ago(300) });
  takeResult(r, 'ada', ago(30), JSON.stringify({ ok: true, frame: '10m', produced_per_minute: { coal: 80 } }));
  const what = facts(r, ['ada'], WALL).hour[0]!.number!.what;
  assert.equal(of({ k: 'goal', what }, 40), 80);
  assert.equal(of({ k: 'goal', what }, 20), undefined); // nobody looked since
  assert.equal(of({ k: 'goal', what: 'another goal' }, 40), undefined);
  assert.deepEqual(['5 spawners, 2 worms (12:10)', '3 of its 8 buildings gone (12:10)', 'gone (12:10)', '82.5 (12:10)', '?'].map(figure), [7, 5, 0, 82.5, undefined]);
  const sheet = factsOf(r, 'ada', WALL, 'short');
  assert.match(sheet[0]!.text, /^Your order p1: /);
  assert.deepEqual(sheet.filter((f) => f.id).map((f) => f.id), ['goal', 'keep', 'carry', 'deaths', 'r1']);
  assert.equal(sheet.find((f) => f.id === 'r1')!.before![0], of(PLACE, 60));
  assert.equal(sheet.find((f) => f.id === 'r1')!.before!.length, BEFORE);
});

test('the sheet shows the open order the agent is at now, not one that was withdrawn', () => {
  const r = emptyRecords(), task = (id: string, end: number, min: number) => takeSpan(r, 'ada', { name: 'task', startTimeUnixNano: nano(ago(end + min)), endTimeUnixNano: nano(ago(end)), attributes: { 'swarm.goal': `Your task now is this order, from the owner's side: "${id}: x"` } });
  for (const [id, m] of [['p1', 200], ['p2', 100], ['p3', 10], ['p4', 90]] as const) takeEvent(r, { kind: 'plan_posted', agent: 'human:lead', plan: id, text: `ada: ${id}`, at: ago(m) });
  task('p1', 20, 30); task('p2', 5, 5); task('p4', 12, 2);
  takeEvent(r, { kind: 'plan_removed', agent: 'human:lead', plan: 'p1', at: ago(20) });
  const h = facts(r, ['ada'], WALL).hour[0]!;
  assert.deepEqual(h.orders.map((o) => o.id), ['p2', 'p4', 'p3', 'p1']); // worked last, before that, not begun; the withdrawn one with the most work is last
  assert.match(factsOf(r, 'ada', WALL, 'short')[0]!.text, /p2/);
  for (const id of ['p2', 'p3', 'p4']) takeEvent(r, { kind: 'plan_removed', agent: 'human:lead', plan: id, at: ago(1) });
  assert.match(factsOf(r, 'ada', WALL, 'short')[0]!.text, /none is open now; the last one, p3, withdrawn by the lead 11:59 UTC/);
});

test('the last order is the one that ended last, also when another took more of the hour, and its number stands beside the number wanted', () => {
  const r = emptyRecords(), sheet = () => factsOf(r, 'ada', WALL, 'short', 'Science: 29 labs').map((f) => f.text), post = (id: string, min: number, text: string) => takeEvent(r, { kind: 'plan_posted', agent: 'human:lead', plan: id, text: `NOW ada: ${text}`, at: ago(min) });
  for (const m of [90, 1]) takeEvent(r, { kind: 'touch', agent: 'ada', surface: 'nauvis', at: ago(m) });
  post('p1', 80, 'Goal: 25 chemical-science-pack a minute on Nauvis.');
  takeSpan(r, 'ada', { name: 'task', startTimeUnixNano: nano(ago(50)), endTimeUnixNano: nano(ago(20)), attributes: { 'swarm.goal': `Your task now is this order, from the owner's side: "p1: x"` } });
  takeEvent(r, { kind: 'plan_removed', agent: 'human:lead', plan: 'p1', at: ago(20) });
  post('p2', 19, 'well done. Goal unchanged: 20 production-science-pack a minute USED by the labs on Nauvis, held 10 minutes; for that 200 rails a minute.');
  takeResult(r, 'ada', ago(12), JSON.stringify({ ok: true, frame: '10m', produced_per_minute: { 'production-science-pack': 22 }, consumed_per_minute: { 'production-science-pack': 9 } }));
  assert.match(sheet()[1]!, /used per minute on nauvis \(window 10m\) \(order p2\): .*9 .*Wanted: 20 production-science-pack a minute used on nauvis\. That is not reached\./, 'still open');
  takeEvent(r, { kind: 'order_noted', agent: 'ada', plan: 'p2', text: 'x', short: true, planet: 'nauvis', frame: '10m', numbers: [{ item: 'production-science-pack', flow: 'used', now: 14.1, wanted: 20 }], at: ago(9) }); // the look that judged a report
  takeEvent(r, { kind: 'order_reported', agent: 'ada', plan: 'p2', status: 'done', at: ago(5) });
  assert.match(sheet()[0]!, /none is open now; the last one, p2, reported done by you 11:55 UTC: "20 production-science-pack a minute USED/);
  assert.match(sheet()[1]!, /then 9 \(11:48\), now 14\.1 \(11:51\)\. Wanted: 20 .*That is not reached\./);
  assert.equal(sheet()[2], 'Science: 29 labs');
  takeResult(r, 'ada', ago(1), JSON.stringify({ ok: true, frame: '1m', produced_per_minute: {}, consumed_per_minute: { 'production-science-pack': 20 } }));
  takeResult(r, 'ada', ago(3), JSON.stringify({ ok: true, frame: '10m', produced_per_minute: {}, consumed_per_minute: { 'production-science-pack': 20 } }));
  assert.match(sheet()[1]!, /That is reached\./);
  takeEvent(r, { kind: 'plan_removed', agent: 'human:lead', plan: 'p2', at: ago(1) });
  assert.match(sheet()[0]!, /p2, reported done by you/, 'its report stands before the removal');
});

test('with no order open and no decision standing it chooses its next work: CONTINUE is neither offered nor taken; else NEXT WORK is not', () => {
  const words = (free: boolean) => ((schemaFor(free).properties as Record<string, { enum: string[] }>).decision!).enum;
  assert.deepEqual(words(true), ['NEXT WORK', 'CHANGE APPROACH', 'REMOVE CAUSE', 'ASK FOR HELP']);
  assert.deepEqual(words(false), ['CONTINUE', 'CHANGE APPROACH', 'REMOVE CAUSE', 'GIVE UP', 'ASK FOR HELP']);
  assert.match(systemText('ada', false, true), /NEXT WORK: you have no order/);
  assert.doesNotMatch(systemText('ada', false, true), /CONTINUE|GIVE UP/);
  assert.doesNotMatch(systemText('ada', false), /NEXT WORK/);
  assert.deepEqual(readAnswer(said({ decision: 'CONTINUE' }), LIST, true), { bad: 'CONTINUE was not to choose from' });
  assert.deepEqual(readAnswer(said({ decision: 'NEXT WORK' }), LIST), { bad: 'NEXT WORK was not to choose from' });
  assert.ok('bad' in readAnswer(said({ decision: 'NEXT WORK', first_step: '' }), LIST, true));
  const long = Array.from({ length: 60 }, () => ({ text: 'x'.repeat(300) })), q = question(long, nothingKept(), { agent: 'ada', fights: false, ended: Array(9).fill('y'.repeat(900)), low: 'z'.repeat(900), tick: 1, free: true, projects: Array(20).fill('j1 a wall') }, 'full');
  assert.ok(q.length <= MAX_QUESTION_CHARS, String(q.length));
  assert.match(q, /Open projects of the team: j1 a wall[\s\S]*6\. No order is open.*Which piece of work do you do next/);
  assert.doesNotMatch(q, /Do you go on|CONTINUE/);
});

test('its next work becomes a task of its own, twice an hour at most, stands beside no other task, and another piece of work is no repeat', () => {
  const next = (o = {}): Answer => { const a = readAnswer(said({ decision: 'NEXT WORK', first_step: 'Build a rail machine at 5,5', measured_by: 'none', ...o }), LIST, true); assert.ok(!('bad' in a)); return a; };
  const s = nothingKept();
  take(s, next(), LIST, at(0));
  assert.match(taskFor(s, false, 1)!.text, /NEXT WORK\. First step: "Build a rail machine at 5,5"[\s\S]*Do the first step, then what the work needs after it/);
  assert.deepEqual(linesFor(s, false), []);
  s.ownTicks = [1, 2];
  assert.equal(taskFor(s, false, 3), undefined);
  for (let i = 1; i < 4; i++) { const d = s.decisions.at(-1)!; d.tries = 1; d.result = 'unclear'; take(s, next(), LIST, at(60 * i)); assert.equal(s.decisions.at(-1)!.again, undefined); }
});

// ----- the runner -----

test('the runner offers next work only when it knows that no order is open and nothing of its own stands', async (t) => {
  const seen: { sys: string; words: string[]; user: string }[] = [];
  const ask: ReflectDeps['ask'] = async (sys, user, _s, _m, schema) => { seen.push({ sys, user, words: (schema!.properties as Record<string, { enum: string[] }>).decision!.enum }); return { text: said({ decision: seen.at(-1)!.words.includes('NEXT WORK') ? 'NEXT WORK' : 'CONTINUE' }), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5' }; };
  const run = async (o: Partial<ReflectDeps>) => { const x = rig({ dir: temp(t), ask, ...o }); await x.go(0); for (const m of [15, 30]) { x.reflection.taskEnded('done: x'); await x.go(m); await x.go(m + 1); } return x; };
  const x = await run({ hasOrder: async () => false, projects: () => ['j1 a wall'] });
  assert.deepEqual(seen.map((w) => w.words.includes('CONTINUE')), [false, true]); // the second time its own decision stands
  assert.match(seen[0]!.user, /j1 a wall/);
  assert.doesNotMatch(seen[1]!.user, /j1 a wall/);
  assert.match(x.reflection.task(16 * MIN)!.text, /NEXT WORK/);
  for (const o of [{ hasOrder: async () => true }, { hasOrder: async () => { throw new Error('busy'); } }, {}]) { seen.length = 0; await run(o); assert.ok(seen.length && seen.every((w) => w.words.includes('CONTINUE'))); }
});

test('the open projects are cut by whole entries: who has one is never lost', () => {
  const projects = [...Array.from({ length: 4 }, (_, i) => `j${i} ${'a long title '.repeat(6)}(juno has it)`), `j9 ${'w'.repeat(400)} (otto has it)`, 'j10 a wall'];
  const q = question([], nothingKept(), { agent: 'ada', fights: false, ended: [], tick: 1, free: true, projects }, 'full');
  const line = q.split('\n').find((l) => l.startsWith('Open projects'))!, entries = line.replace('Open projects of the team: ', '').split('; '), more = entries.pop()!;
  assert.ok(entries.length > 1 && entries.join('; ').length <= 300, line);
  for (const e of entries) assert.match(e, /^j\d+ .*\(juno has it\)$/);
  assert.equal(more, `and ${projects.length - entries.length} more`);
  assert.match(question([], nothingKept(), { agent: 'ada', fights: false, ended: [], tick: 1, free: true, projects: [projects[4]!] }, 'full'), /team: j9 w+\.\.\. \(otto has it\)$/m);
});

const temp = (t: { after: (f: () => void) => void }): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'reflect-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
const calm = async () => true;
function rig(o: Partial<ReflectDeps> & { dir: string; game?: string }) {
  const notes: Record<string, unknown>[] = [], told: string[] = [], spans: { name: string; a: Attrs }[] = [], users: string[] = [];
  let min = 0;
  const tracer: Tracer = { startSpan: (name, opts) => { const s = { name, a: { ...opts?.attributes } as Attrs }; spans.push(s); return { traceId: '', spanId: '', setAttributes: (a) => { Object.assign(s.a, a); }, setStatus() {}, end() {} }; } };
  const answerText = o.ask;
  const reflection = new Reflection({ agent: 'ada', store: fileDecisions(o.dir, 'ada', o.game ?? 'g'), settings: fileSettings(o.dir), fights: () => false, tracer, now: () => WALL + min * 60_000,
    facts: async (q): Promise<FactsGot> => ({ facts: LIST, judged: q.judge.map(() => ({ later: 10, worked: false })), nests: [] }), note: async (kind, f) => { notes.push({ kind, ...f }); }, tell: async (t) => { told.push(t); }, ...o,
    ask: async (s, u, sig, model, schema) => { users.push(u); return answerText ? answerText(s, u, sig, model, schema) : { text: said(), usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5' }; } });
  const go = async (m: number, c: () => Promise<boolean> = calm) => { min = m; await reflection.between({ tick: m * MIN, calm: c }); await settle(); };
  return { dir: o.dir, reflection, notes, told, spans, users, go, kinds: () => notes.map((n) => n.kind) };
}

test('it begins between two tasks, the next task goes on meanwhile, and the answer is taken at a later boundary', async (t) => {
  const x = rig({ dir: temp(t) });
  await x.go(0); await x.go(14);
  assert.deepEqual(x.kinds(), []);
  x.reflection.taskEnded('done: a belt');
  await x.go(15);
  assert.deepEqual(x.kinds(), ['reflect_begun', 'reflect_answer']);
  assert.equal(x.reflection.task(15 * MIN), undefined); // not taken yet
  await x.go(16);
  assert.deepEqual(x.kinds().slice(2), ['reflect_decision']);
  assert.match(x.users[0]!, /"done: a belt"/);
  assert.match(x.reflection.task(16 * MIN)!.text, /Lay a coal belt/);
  assert.equal(x.reflection.lines().length, 2);
  const a = x.notes.find((n) => n.kind === 'reflect_answer')!;
  assert.deepEqual([a.tokens_in, a.tokens_out, a.word], [1000, 100, 'REMOVE CAUSE']);
  assert.ok(Number(x.spans[0]!.a['swarm.cost_usd']) > 0);
});

test('its own task: counted, ended by done or by what it lacks, and never more than twice', async (t) => {
  const dir = temp(t), x = rig({ dir });
  await x.go(0); x.reflection.taskEnded('done: x'); await x.go(15); await x.go(16);
  for (let i = 0; i < MAX_TRIES; i++) { const own = x.reflection.task(i * 100 * MIN)!; own.begun(); own.ended(); }
  assert.equal(x.reflection.task(500 * MIN), undefined);
  const s = fileDecisions(dir, 'ada', 'g').load(), d = standing(s)!;
  assert.equal(d.tries, MAX_TRIES);
  for (const [status, open] of [['done', true], ['blocked', false]] as const) {
    d.tries = 0; delete d.stepDone; fileDecisions(dir, 'ada', 'g').save(s);
    const y = rig({ dir }), own = y.reflection.task(500 * MIN)!;
    own.begun(); own.ended({ status, reason: 'no pipe' });
    assert.deepEqual([y.reflection.task(900 * MIN), y.reflection.lines()], [undefined, []]);
    assert.equal(!!standing(fileDecisions(dir, 'ada', 'g').load()), open); // done: still to be judged; blocked: over
    assert.deepEqual(y.kinds(), open ? [] : ['reflect_ended']);
  }
});

test('an attack: none begins under it, and one that comes while the model thinks is not kept waiting: the answer waits', async (t) => {
  const x = rig({ dir: temp(t) }), attacked = async () => false;
  await x.go(0); x.reflection.taskEnded('done: x');
  await x.go(20, attacked);
  assert.deepEqual(x.kinds(), []);
  await x.go(21); // calm again: it is made up for
  await x.go(22, attacked); await x.go(23, attacked);
  assert.deepEqual([x.kinds().includes('reflect_decision'), x.reflection.lines(), x.reflection.task(23 * MIN)], [false, [], undefined]);
  await x.go(24);
  assert.ok(x.kinds().includes('reflect_decision'));
});

test('a restart keeps the decisions, the rhythm and the test time; another game begins anew; an older save begins the time anew', async (t) => {
  const dir = temp(t), one = rig({ dir });
  await one.go(0); one.reflection.taskEnded('done: x'); await one.go(15); await one.go(16);
  const two = rig({ dir });
  assert.equal(two.reflection.lines().length, 2);
  await two.go(29);
  assert.deepEqual(two.kinds(), []); // 14 minutes after the last
  two.reflection.taskEnded('done: y');
  await two.go(76);
  assert.deepEqual(two.notes.filter((n) => n.kind === 'reflect_result').map((n) => [n.word, n.result, n.later]), [['REMOVE CAUSE', 'untried', 10]]);
  assert.match(two.users[0]!, /Nothing in the records shows that you began it/);
  const other = rig({ dir, game: 'other' });
  assert.deepEqual(other.reflection.lines(), []);
  const older = rig({ dir });
  older.reflection.taskEnded('done: z');
  await older.go(5); await older.go(19);
  assert.deepEqual(older.notes, [{ kind: 'reflect_older_save', dropped: 1, last_tick: 16 * MIN }]);
  await older.go(20);
  assert.equal(older.kinds()[1], 'reflect_begun');
});

test('an older save: what was decided after it is gone, what was decided before it stays, and an answer under way is not taken', async (t) => {
  const dir = temp(t), s: Stored = { ...nothingKept('g'), lastTick: 100 * MIN, helpTick: 90 * MIN, earlyTick: 20 * MIN, ownTicks: [30 * MIN, 95 * MIN] };
  const early = take(s, answer({ decision: 'CONTINUE', first_step: '' }), LIST, at(50)).decision, same = take(s, answer({ decision: 'CONTINUE', first_step: '' }), LIST, at(60)).decision;
  take(s, answer({ first_step: 'Later step' }), LIST, at(60)).decision.tick = 60 * MIN + 1;
  fileDecisions(dir, 'ada', 'g').save(s);
  const x = rig({ dir });
  await x.go(60);
  const kept = fileDecisions(dir, 'ada', 'g').load();
  assert.deepEqual(kept.decisions.map((d) => d.id), [early.id, same.id]); // one of the very tick of the save stays
  assert.deepEqual([kept.lastTick, kept.helpTick, kept.earlyTick, kept.ownTicks], [60 * MIN, undefined, 20 * MIN, [30 * MIN]]);
  assert.deepEqual([x.reflection.lines(), x.reflection.task(60 * MIN)], [[], undefined]);
  x.reflection.taskEnded('done: x'); await x.go(75); // its answer is there
  await x.go(70); await x.go(71);
  assert.equal(x.kinds().includes('reflect_decision'), false);
});

test('an answer older than 10 minutes is dropped, not posted; one of exactly 10 minutes is taken', async (t) => {
  const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ask = async () => ({ text: said({ decision: 'ASK FOR HELP', message: 'I need 200 pipe' }), usage, model: 'claude-haiku-5-5' });
  for (const [min, told] of [[25, ['I need help: I need 200 pipe']], [26, []]] as const) {
    const x = rig({ dir: temp(t), ask });
    await x.go(0); x.reflection.taskEnded('done: x'); await x.go(15); await x.go(min);
    assert.deepEqual(x.told, told);
    assert.equal(x.kinds().includes('reflect_dropped'), !told.length);
    if (!told.length) assert.deepEqual([x.reflection.lines(), fileDecisions(path.join(x.dir), 'ada', 'g').load().decisions], [[], []]);
  }
  assert.equal(STALE_MS, 600_000);
});

test('the full look back asks the model of the setting, a short one the everyday model; both have a minute and more', async (t) => {
  const dir = temp(t), models: (string | undefined)[] = [];
  fs.mkdirSync(reflectDir(dir)); fs.writeFileSync(path.join(reflectDir(dir), 'settings.json'), '{"full_every":2,"full_model":"claude-sonnet-5-6"}');
  const x = rig({ dir, ask: async (_s, _u, _g, model) => { models.push(model); return { text: said({ decision: 'CONTINUE', first_step: '' }), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5' }; } });
  await x.go(0);
  for (const m of [15, 30]) { x.reflection.taskEnded('done: x'); await x.go(m); await x.go(m + 1); }
  assert.deepEqual(models, [undefined, 'claude-sonnet-5-6']);
  assert.deepEqual([FACTS_MS, ASK_MS], [60_000, 90_000]); // with the machine at load 33 the facts took up to 17 s
});

test('from the records: a step was begun when the agent built at its place or called its tool since, not when it only looked or failed there', () => {
  const r = emptyRecords(), step = 'Lay a coal belt to 104,-55, then board_request a drill';
  const is = () => begunSince(r, 'ada', step, ago(30), WALL);
  takeSpan(r, 'ada', tool('place', ago(40), { x: 104, y: -55 })); // before the decision
  takeSpan(r, 'ada', tool('look_at', ago(20), { x: 104, y: -55 }));
  takeSpan(r, 'ada', tool('place', ago(19), { x: 104, y: -55 }, { 'swarm.tool.ok': false, 'swarm.tool.reason': 'no item' }));
  takeSpan(r, 'ada', tool('place', ago(18), { x: 145, y: -55 })); // 41 tiles off
  takeSpan(r, 'bo', tool('place', ago(17), { x: 104, y: -55 }));
  assert.equal(is(), false);
  const one = structuredClone(r);
  takeSpan(r, 'ada', tool('place', ago(16), { x: 144, y: -55 }));
  assert.equal(is(), true);
  takeSpan(one, 'ada', tool('board_request', ago(15), { text: 'a drill' }));
  assert.equal(begunSince(one, 'ada', step, ago(30), WALL), true);
});

test('the sheet has the goals of the others, six at most, and what its own order needs next', () => {
  const r = emptyRecords(), give = (id: string, text: string, m: number, by = 'human:lead') => takeEvent(r, { kind: 'plan_posted', agent: by, plan: id, text, at: ago(m) });
  for (const a of ['ada', 'bo', 'cy']) takeSpan(r, a, tool('wait', ago(5), {}));
  give('p1', 'ada: Well done so far. Goal: 60 coal a minute. Facts: none.', 100); give('p2', 'bo: NOW thanks! Goal: 400 stone a minute on Nauvis. Then more.', 90, 'human:owner'); give('p3', 'bo: an old one', 95); give('p4', 'cy: gone', 80); give('p5', 'cy: reported', 70);
  takeEvent(r, { kind: 'plan_removed', agent: 'human:lead', plan: 'p4', at: ago(10) });
  takeEvent(r, { kind: 'order_reported', agent: 'cy', plan: 'p5', status: 'done', at: ago(9) });
  const text = () => factsOf(r, 'ada', WALL, 'short').map((f) => f.text).filter(Boolean);
  assert.deepEqual(text().filter((l) => /^(Goal of|You have as well)/.test(l)), ['Goal of bo (p2): 400 stone a minute on Nauvis', 'Goal of bo (p3): an old one']);
  assert.equal(text().some((l) => /needs next|last word/.test(l)), false);
  takeEvent(r, { kind: 'order_noted', agent: 'ada', plan: 'p1', text: 'half of the belt lies', at: ago(8) });
  assert.match(text()[2]!, /^Your last word on it, 11:52 UTC: "half of the belt lies"$/);
  takeEvent(r, { kind: 'order_waits', agent: 'ada', plan: 'p1', waits_for: 'foundry', times: 2, at: ago(4) });
  takeEvent(r, { kind: 'order_noted', agent: 'ada', plan: 'p1', text: 'no foundry', at: ago(4) });
  assert.match(text()[2]!, /^Your order needs next: foundry \(11:56 UTC\)\.$/);
  for (let i = 0; i < 9; i++) give(`q${i}`, `${i % 2 ? 'cy' : 'ada'}: more ${i}`, 60 - i);
  const goals = text().filter((l) => /^(Goal of|You have as well)/.test(l));
  assert.equal(goals.length, MAX_GOALS);
  assert.deepEqual(goals.slice(0, 3).map((l) => /\((.*?)\)/.exec(l)![1]), ['q7', 'q6', 'p2']); // q8 is its own that stands on top; each agent's newest first
});

test('a hole in the records (the game stood still) makes the number unknown, not better', async (t) => {
  const dir = temp(t), x = rig({ dir, facts: async (q) => ({ facts: LIST, judged: q.judge.map(() => ({ later: 0, worked: true })), nests: [] }) });
  await x.go(0); x.reflection.taskEnded('done: x'); await x.go(15); await x.go(16);
  const s = fileDecisions(dir, 'ada', 'g').load();
  s.decisions[0]!.at -= 60 * 60_000; // an hour of wall time without play
  fileDecisions(dir, 'ada', 'g').save(s);
  const y = rig({ dir, facts: async (q) => ({ facts: LIST, judged: q.judge.map(() => ({ later: 0, worked: true })), nests: [] }) });
  await y.go(76);
  assert.equal(y.notes.find((n) => n.kind === 'reflect_result')?.result, 'unknown');
});

test('a model that fails, is too slow or talks rubbish, and facts that fail: no look back this time, the next one comes 15 minutes later', async (t) => {
  const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
  const bad: [Partial<ReflectDeps>, RegExp][] = [
    [{ ask: async () => { throw new Error('no answer'); } }, /no answer/],
    [{ ask: () => new Promise(() => {}), askMs: 5 }, /the model took over/], // it does not even heed its signal
    [{ ask: async () => ({ text: 'la la', usage, model: 'm' }) }, /no JSON/],
    [{ facts: async () => { throw new Error('the facts took over 10 s'); } }, /the facts took over 10 s/],
  ];
  for (const [o, why] of bad) {
    const x = rig({ dir: temp(t), ...o });
    await x.go(0); x.reflection.taskEnded('done: x'); await x.go(15); await new Promise((r) => setTimeout(r, 20));
    await x.go(16);
    assert.deepEqual(x.kinds(), ['reflect_begun', 'reflect_failed']);
    assert.match(String(x.notes[1]!.reason), why);
    assert.deepEqual([x.reflection.lines(), x.reflection.task(16 * MIN)], [[], undefined]);
    await x.go(29);
    assert.equal(x.notes.length, 2);
    x.reflection.taskEnded('done: y');
    await x.go(30);
    assert.equal(x.notes[2]!.kind, 'reflect_begun');
  }
});

test('the end of the run stops what is under way, and a store that cannot be written stops nothing', async (t) => {
  let seen: AbortSignal | undefined;
  const x = rig({ dir: temp(t), ask: (_s, _u, signal) => new Promise((_, bad) => { seen = signal; signal.addEventListener('abort', () => bad(new Error('aborted'))); }) });
  await x.go(0); x.reflection.taskEnded('done: x'); await x.go(15);
  x.reflection.close(); await settle();
  assert.equal(seen?.aborted, true);
  assert.deepEqual(x.kinds(), ['reflect_begun']);
  const y = rig({ dir: temp(t), store: { load: () => nothingKept(), save: () => { throw new Error('disk full'); } } });
  const err = console.error; console.error = () => {}; t.after(() => { console.error = err; });
  await y.go(0); y.reflection.taskEnded('done: x'); await y.go(15); await y.go(16);
  assert.equal(y.reflection.lines().length, 2);
});

test('the setting is read each time: off ends it at once, also the lines, and a slower rhythm needs no restart', async (t) => {
  const dir = temp(t), x = rig({ dir });
  const set = (o: object) => { fs.mkdirSync(reflectDir(dir), { recursive: true }); fs.writeFileSync(path.join(reflectDir(dir), 'settings.json'), JSON.stringify(o)); };
  await x.go(0); x.reflection.taskEnded('done: x'); await x.go(15); await x.go(16);
  set({ off_for: ['ada'] });
  await x.go(40);
  assert.deepEqual([x.reflection.lines(), x.reflection.task(40 * MIN), x.notes.length], [[], undefined, 3]);
  set({ minutes: 60 });
  x.reflection.taskEnded('done: y');
  await x.go(74); assert.equal(x.notes.length, 3);
  await x.go(75); assert.ok(x.notes.length > 3);
});

test('the facts come from a process of its own; one that fails says so', async (t) => {
  const dir = temp(t), gameDir = path.join(dir, 'g'), tracesDir = path.join(dir, 'traces');
  fs.mkdirSync(gameDir); fs.mkdirSync(tracesDir);
  fs.writeFileSync(path.join(gameDir, 'events.jsonl'), JSON.stringify({ kind: 'message', agent: 'ada', to: 'all', text: 'hi', tick: 1, at: Date.now() - 1000 }) + '\n');
  const got = await factsProcess({ gameDir, tracesDir, agent: 'ada', kind: 'short', judge: [{ gauge: PLACE, step: 'look at 104,-55', from: Date.now() - 1_200_000 }] }, new AbortController().signal, 60_000); // a busy machine is no failure here
  assert.equal(got.facts[0]!.text, 'Your order: none.');
  assert.deepEqual([got.judged, got.nests], [[{ later: null, worked: false }], []]);
  await assert.rejects(factsProcess({ gameDir: path.join(dir, 'none'), tracesDir, agent: 'ada', kind: 'short', judge: [] }, new AbortController().signal, 60_000), /could not be read/);
  await assert.rejects(factsProcess({ gameDir, tracesDir, agent: 'ada', kind: 'short', judge: [] }, new AbortController().signal, 1), /took over 0.001 s/);
  await assert.rejects(factsProcess({ gameDir, tracesDir, agent: 'ada', kind: 'short', judge: [] }, AbortSignal.abort()));
});

// ----- in the driver -----

const charter: Charter = { name: 'tiny', version: 1, text: 'Collect.', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] };
/** Runs tasks of the real driver with a look back made by hand; calm holds what each boundary answered. */
async function drive(o: Partial<DriverOptions> & { tasks: number; own?: boolean; claim?: { status: 'done' | 'blocked'; reason: string }; kind?: string }) {
  const prompts: string[] = [], calmSeen: boolean[] = [], ended: string[] = [], ownDone: unknown[] = [], ac = new AbortController();
  let begun = 0;
  await runCharter({ agent: 'ada', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 + prompts.length * MIN }, signal: ac.signal, stay: {},
    reflect: { between: async (q) => { calmSeen.push(await q.calm()); }, taskEnded: (t) => { ended.push(t); }, lines: () => ['MY DECISION', 'ITS STEP'], task: () => (o.own && !begun ? { text: 'OWN TASK', begun: () => { begun++; }, ended: (c) => { ownDone.push(c); } } : undefined) },
    runOne: async (goal) => { if (prompts.push(goal) >= o.tasks) ac.abort(new Error('over')); return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [], ...(o.claim ? { claim: o.claim } : {}) } as any; }, ...o });
  return { prompts, calmSeen, ended, ownDone, begun };
}

test('in the driver: an order goes first and the two lines stand after it; with no order the decision becomes the task', async () => {
  const claim = { status: 'done' as const, reason: 'built' };
  const order = await drive({ tasks: 1, own: true, claim, orders: async () => ['p1: NOW ada: first'] });
  assert.match(order.prompts[0]!, /this order[^\n]*first[\s\S]*MY DECISION\nITS STEP$/);
  assert.equal(order.begun, 0);
  const free = await drive({ tasks: 2, own: true, claim });
  assert.match(free.prompts[0]!, /OWN TASK/);
  assert.doesNotMatch(free.prompts[0]!, /MY DECISION/); // not said twice
  assert.deepEqual([free.begun, free.ownDone[0], free.ended[0]], [1, claim, 'done: built']);
  assert.match(free.prompts[1]!, /Carry wood[\s\S]*MY DECISION/);
});

test('in the driver: its own task names the open orders with what they forbid; none while the owner stopped the agent or aboard a platform', async () => {
  const order = 'p7: ada: the owner says which network is meant; until then remove nothing. While you wait, a project of your own.', claim = { status: 'blocked' as const, reason: 'which network?' };
  // the order has its task and waits, then its own decision has one
  const x = await drive({ tasks: 2, own: true, claim, orders: async () => [order] }), own = x.prompts[1]!;
  assert.match(own, /OWN TASK[\s\S]*what they forbid holds in this task too[\s\S]*- p7: "the owner says.*Its limits: ".*until then remove nothing\."[\s\S]*read the whole order with board_list/);
  assert.deepEqual(ordersBeside([]), []);
  assert.doesNotMatch(ordersBeside(['p1: ada: make coal']).join(), /Its limits/);
  assert.equal(ordersBeside(Array.from({ length: 9 }, (_, i) => `p${i}: ada: x`)).length, 6);
  for (const o of [{ stay: { stopped: () => true } }, { away: () => ({ surface: 'nauvis', aboard: true, text: 'the space platform "One"' }) }]) {
    const seen = await drive({ tasks: 1, own: true, ...o, signal: AbortSignal.timeout(1500) } as never);
    assert.equal(seen.begun, 0);
    if ('stay' in o) assert.ok(seen.prompts.every((p) => !p.includes('MY DECISION'))); // nor is it told to do the step beside
  }
});

test('in the driver: a tick that cannot be read begins no look back: it would look like an older save', async () => {
  let n = 0;
  const seen = await drive({ tasks: 3, clock: { tick: async () => { if (n++ % 2) throw new Error('busy'); return 500; } } });
  assert.ok(seen.calmSeen.length < 3);
});

test('in the driver: no look back under attack, in a fight or without power, nor when nobody can tell', async () => {
  const seen = async (o: Partial<DriverOptions>) => (await drive({ tasks: 1, ...o })).calmSeen[0];
  assert.equal(await seen({}), true);
  assert.equal(await seen({ powerOut: async () => true }), false);
  assert.equal(await seen({ fighting: () => true }), false);
  assert.equal(await seen({ attack: { pending: async () => true, wake: async () => false, line: async () => undefined } }), false);
  assert.equal(await seen({ attack: { pending: async () => { throw new Error('busy'); }, wake: async () => false, line: async () => undefined } }), false);
});

test('a whole run asks when 15 minutes of play are over since the run before, and writes it to the board log and its store', { timeout: 90_000 }, async (t) => {
  const dir = temp(t), boardDir = path.join(dir, 'board'), ctl = new AbortController(), users: string[] = [];
  const has = () => { try { return fs.readFileSync(path.join(boardDir, 'events.jsonl'), 'utf8').includes('reflect_decision'); } catch { return false; } };
  fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ ...charter, name: 'c' }));
  await new Board(boardDir).postHuman('human:lead', 'ada', ['raise coal to 100 a minute']);
  fileDecisions(boardDir, 'ada').save({ ...nothingKept(), lastTick: 1, count: 3 }); // kept from the run before: the full one is due
  let tick = 16 * MIN;
  const model = { id: 'claude-sonnet-5-5', call: async () => { while (!users.length && !ctl.signal.aborted) await new Promise((r) => setTimeout(r, 50)); return { ...say('ok'), model: 'claude-sonnet-5-5' }; } } as never;
  const stop = setTimeout(() => ctl.abort(), 80_000), seen = setInterval(() => { if (has()) ctl.abort(); }, 100);
  await executeRun({ agent: 'ada', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 100, maxSteps: 2 }, {
    model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board: new Board(boardDir),
    reflect: async (_s: string, user: string) => { setTimeout(() => users.push(user), 50); return { text: said({ measured_by: 'none' }), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5' }; },
    connect: async () => ({ hands: fakeHands().hands, close: () => {}, memory: new Memory(), tick: async () => (tick += 10), place: async () => ({ surface: 'nauvis' }), onPlace: () => {} }) } as any);
  clearTimeout(stop); clearInterval(seen);
  assert.match(users[0]!, /raise coal to 100 a minute/); // from the real records
  assert.ok(has());
  assert.equal(JSON.parse(fs.readFileSync(path.join(reflectDir(boardDir), 'ada.json'), 'utf8')).decisions[0].word, 'REMOVE CAUSE');
});

// ----- six hours -----

test('six hours of four agents: no model floods, loops or takes 2 percent of an agent\'s time', async (t) => {
  const usage = { input: 2600, output: 1400, cacheRead: 0, cacheWrite: 0 }, words = ['CHANGE APPROACH', 'ASK FOR HELP', 'GIVE UP', 'REMOVE CAUSE'];
  const models: Record<string, (n: number) => string> = {
    'always CONTINUE': () => said({ decision: 'CONTINUE', first_step: '' }), 'always REMOVE CAUSE': () => said(), 'always REMOVE CAUSE, cannot go on': () => said({ can_go_on: false, cannot: 'no pipe' }),
    'always something else, cannot go on': (n) => said({ decision: words[n % 2 ? 0 : 3], first_step: `step ${n}`, measured_by: ['goal', 'r1', 'none'][n % 3], can_go_on: false, cannot: 'no pipe' }),
    'always something else': (n) => said({ decision: words[n % 4], message: `help ${n}`, first_step: `step ${n}`, measured_by: ['goal', 'r1'][n % 2] }), rubbish: () => 'la la',
  };
  for (const [name, model] of Object.entries(models)) {
    let asked = 0, begun = 0, messages = 0, own = 0, tasks = 0, events = 0, held = 0, withLines = 0, most = 0;
    for (let agent = 0; agent < 4; agent++) {
      let n = agent, mine = 0;
      const x = rig({ dir: temp(t), ask: async () => { asked++; return { text: model(n++), usage, model: 'claude-haiku-5-5' }; } });
      for (let min = agent; min < 360; min += 4 + agent) { // tasks of 4 to 7 minutes, no order ever: the worst for its own tasks
        const from = performance.now();
        await x.reflection.between({ tick: min * MIN, calm });
        held += performance.now() - from;
        await x.go(min);
        const job = x.reflection.task(min * MIN);
        if (job) { own++; mine++; job.begun(); job.ended(own % 2 ? { status: 'done', reason: 'built' } : undefined); } else if (x.reflection.lines().length) withLines++;
        assert.ok(x.reflection.lines().length <= 2);
        tasks++;
        x.reflection.taskEnded('done: something');
      }
      assert.ok(mine <= 6 * OWN_AN_HOUR, `${name}: ${mine}`); most = Math.max(most, mine);
      begun += x.notes.filter((e) => e.kind === 'reflect_begun').length; events += x.notes.length; messages += x.told.length;
    }
    t.diagnostic(`${name}: ${begun} look backs, ${asked} calls, ${messages} messages, ${own} own tasks of ${tasks} (${most} at most for one agent), ${withLines} prompts with its lines, ${events} board events, ${Math.round(held)} ms held`);
    assert.ok(begun >= 60 && begun <= 4 * 24, `${begun}`);
    assert.ok(asked <= begun && messages <= 4 * 6 && own <= 4 * 6 * OWN_AN_HOUR && events <= begun * 5);
    assert.ok(held < 0.02 * 4 * 6 * 3_600_000);
  }
});

test('six hours in the driver with an order that stays open: it is never pushed aside, whatever the look back answers', { timeout: 120_000 }, async (t) => {
  const usage = { input: 2600, output: 1400, cacheRead: 0, cacheWrite: 0 }, words = ['CHANGE APPROACH', 'REMOVE CAUSE'];
  const models: Record<string, ((n: number) => string) | undefined> = {
    'no look back': undefined, 'senseless REMOVE CAUSE': () => said(), 'always help': (n) => said({ decision: 'ASK FOR HELP', message: `help ${n}` }),
    'always changes': (n) => said({ decision: words[n % 2], first_step: `step ${n}`, measured_by: ['goal', 'r1', 'none'][n % 3] }),
    'changes and cannot go on': (n) => said({ decision: words[n % 2], first_step: `step ${n}`, measured_by: ['goal', 'r1', 'none'][n % 3], can_go_on: false, cannot: 'no pipe' }),
  };
  const played: Record<string, { orders: number; gap: number }> = {};
  for (const [name, model] of Object.entries(models)) {
    let own = 0, most = 0, orders = 0, gap = 0, messages = 0, calls = 0;
    for (let agent = 0; agent < 4; agent++) {
      const ac = new AbortController(), told: string[] = [], end = 360 * MIN;
      let tick = 0, n = agent, mine = 0, last = 0, tasks = 0;
      const reflection = model && new Reflection({ agent: 'ada', store: fileDecisions(temp(t), 'ada'), settings: () => DEFAULTS, fights: () => false, tracer: createTracer({ sink: () => {} }), now: () => WALL + tick / 60 * 1000, note: async () => {}, tell: async (x) => { told.push(x); },
        facts: async (q): Promise<FactsGot> => ({ facts: LIST, judged: q.judge.map(() => ({ later: 10, worked: false })), nests: [] }), ask: async () => { calls++; return { text: model(n++), usage, model: 'claude-haiku-5-5' }; } });
      await runCharter({ agent: 'ada', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => tick }, signal: ac.signal, stay: {}, ...(reflection ? { reflect: reflection } : {}),
        sleep: async () => { tick += 300; if (tick >= end) ac.abort(new Error('over')); }, orders: async () => ['p1: ada: raise coal to 60 a minute'],
        runOne: async (goal) => {
          tick += (4 + agent) * MIN; tasks++;
          await settle();
          if (/^[^\n]*what you decided yourself/m.test(goal)) { mine++; assert.match(goal, /p1: "raise coal/); }
          else if (/Your task now is this order/.test(goal)) { orders++; gap = Math.max(gap, tick - last); last = tick; }
          if (tick >= end) ac.abort(new Error('over'));
          return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', messages: [], claim: { status: tasks % 3 ? 'blocked' : 'goes_on', reason: 'needs 20 pipe' } } as any;
        } });
      gap = Math.max(gap, end - last); own += mine; most = Math.max(most, mine); messages += told.length;
    }
    played[name] = { orders, gap: gap / MIN };
    t.diagnostic(`${name}: ${calls} calls, ${own} own tasks (${most} at most for one agent), ${messages} messages, ${orders} tasks of the order, ${Math.round(gap / MIN)} min at most without one`);
    assert.ok(most <= 6 * OWN_AN_HOUR && messages <= 4 * 6);
  }
  const usual = played['no look back']!;
  for (const [name, p] of Object.entries(played)) assert.ok(p.orders >= usual.orders * 0.7 && p.gap <= usual.gap + 15, `${name}: ${JSON.stringify([p, usual])}`);
});
