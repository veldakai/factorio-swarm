// The look back of an agent (agent/src/reflect.ts, reflect-run.ts, reflect-facts.ts): its rules, its store over a restart, a model that fails, is slow or
// talks rubbish, an attack in the middle, and six hours of play with made-up models.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emptyRecords, facts, figure, gauge, takeEvent, takeResult, takeSpan, type Gauge } from '../../src/look-back.ts';
import { DEFAULTS, due, EARLY_EVERY, factsOf, HELP_EVERY, judge, linesFor, MAX_SHORT_LINES, MAX_TRIES, nothingKept, question, readAnswer, SCHEMA, settingsOf, skips, standing, systemText, take, taskFor, testDue, triedTwice, type Answer, type Decision, type Fact, type Stored } from '../../src/reflect.ts';
import { factsProcess, fileDecisions, fileSettings, reflectDir, Reflection, type ReflectDeps } from '../../src/reflect-run.ts';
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
  { text: 'Your order p1: "coal"' }, { id: 'goal', text: '[goal] Its number: 60', gauge: { k: 'goal', what: 'coal made per minute' }, what: 'coal made per minute', value: 60 },
  { id: 'r1', text: '[r1] came back', gauge: PLACE, what: "the team's minutes an hour keeping alive at 104,-55", value: 10 },
];
const said = (o: Record<string, unknown> = {}): string => JSON.stringify({ came_back: 'fuel by hand', runs_out: '', why: 'it comes back', decision: 'REMOVE CAUSE', first_step: 'Lay a coal belt to 104,-55', message: '', measured_by: 'r1', look_after_minutes: 20, can_go_on: true, cannot: '', ...o });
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

test('settings: what the file says, else the defaults, also when it is broken', () => {
  assert.deepEqual(settingsOf('{"on":false,"minutes":30,"full_every":2,"off_for":["kit"]}'), { on: false, minutes: 30, full_every: 2, off_for: ['kit'] });
  for (const bad of [undefined, '{', 'null', '7', '{"on":"no","minutes":1,"full_every":0,"off_for":3}']) assert.deepEqual(settingsOf(bad), DEFAULTS);
});

test('judge: less work is better, more of the goal is better, a nest is better with less; small changes are none, a missing value is unknown', () => {
  const d = (then: number | undefined, g: Gauge): Decision => ({ ...take(nothingKept(), answer(), LIST, at(0)).decision, gauge: g, ...(then === undefined ? {} : { then }), ...(then === undefined ? { then: undefined } : {}) });
  assert.deepEqual([judge(d(10, PLACE), 5), judge(d(10, PLACE), 15), judge(d(10, PLACE), 9.5), judge(d(10, PLACE), undefined), judge(d(undefined, PLACE), 3)], ['better', 'worse', 'same', 'unknown', 'unknown']);
  assert.equal(judge(d(10, PLACE), 9), 'better'); // exactly a tenth counts
  assert.equal(judge(d(60, { k: 'goal', what: 'coal made per minute' }), 80), 'better');
  assert.equal(judge(d(20, { k: 'goal', what: 'nest near 1,2 on nauvis' }), 8), 'better');
});

test('an answer is read and checked: rubbish, an unknown decision, a decision without its step or message are none; the minutes are at least 20', () => {
  assert.deepEqual(readAnswer('I would rather not', LIST), { bad: 'no JSON' });
  assert.deepEqual(readAnswer(said({ decision: 'DANCE' }), LIST), { bad: 'no such decision: DANCE' });
  assert.deepEqual(readAnswer(said({ first_step: ' none ' }), LIST), { bad: 'REMOVE CAUSE without a first step' });
  assert.deepEqual(readAnswer(said({ decision: 'ASK FOR HELP' }), LIST), { bad: 'ASK FOR HELP without a message' });
  assert.deepEqual([answer({ look_after_minutes: 3 }).minutes, answer({ look_after_minutes: 45 }).minutes, answer({ look_after_minutes: 999 }).minutes, answer({ look_after_minutes: 'soon' }).minutes], [20, 45, 120, 20]);
  assert.deepEqual([answer({ measured_by: '[r1]' }).by, answer({ measured_by: 'r9' }).by, answer({ measured_by: 'none' }).by], ['r1', undefined, undefined]);
  assert.equal(answer({ cannot: 'Nothing blocks me yet.' }).cannot, ''); // it can go on
  assert.equal(answer({ decision: 'continue', first_step: '' }).word, 'CONTINUE');
});

test('a decision stands until its test time is over: another one is not taken before, one that cannot go on is', () => {
  const s = nothingKept(), one = take(s, answer(), LIST, at(0)).decision;
  assert.deepEqual([one.then, one.what, one.minutes], [10, "the team's minutes an hour keeping alive at 104,-55", 20]);
  assert.deepEqual([testDue(one, 20 * MIN - 1), testDue(one, 20 * MIN)], [false, true]);
  const held = take(s, answer({ decision: 'CHANGE APPROACH', first_step: 'something else' }), LIST, at(15));
  assert.deepEqual([held.held, held.decision.word, standing(s)?.id], ['CHANGE APPROACH', 'CONTINUE', one.id]);
  assert.equal(take(s, answer({ decision: 'GIVE UP' }), LIST, at(16)).held, 'GIVE UP');
  assert.equal(take(s, answer({ first_step: 'another' }), LIST, at(26)).held, 'REMOVE CAUSE'); // its time ran out while the model thought: it is judged first, at the next look
  const left = take(s, answer({ decision: 'CHANGE APPROACH', first_step: 'something else', can_go_on: false, cannot: 'biters at the place' }), LIST, at(27));
  assert.deepEqual([left.early?.id, one.ended, standing(s)?.id], [one.id, 'biters at the place', left.decision.id]);
  const stop = answer({ can_go_on: false, cannot: 'no pipe' });
  assert.equal(take(s, stop, LIST, { at: WALL, tick: 27 * MIN + EARLY_EVERY - 1 }).held, 'REMOVE CAUSE'); // at most once an hour
  assert.equal(take(s, stop, LIST, { at: WALL, tick: 27 * MIN + EARLY_EVERY }).early?.id, left.decision.id);
});

test('GIVE UP ends what the agent set itself, never an order, and sets nothing new', () => {
  const s = nothingKept(), one = take(s, answer(), LIST, at(0)).decision;
  take(s, answer({ decision: 'GIVE UP', why: 'not worth it', can_go_on: false, cannot: 'the ore is gone' }), LIST, at(25));
  assert.deepEqual([one.ended, standing(s), taskFor(s, false), linesFor(s, false)], ['the ore is gone', undefined, undefined, []]);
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
  for (const [min, x] of [[0, 104], [30, 110]] as const) { // the middle of the place moved a little
    const d = take(s, answer(), LIST, at(min)).decision;
    d.gauge = { ...PLACE, x }; d.result = min ? 'same' : 'worse';
  }
  assert.ok(triedTwice(s, { word: 'REMOVE CAUSE', gauge: PLACE }));
  assert.equal(triedTwice(s, { word: 'REMOVE CAUSE', gauge: { ...PLACE, x: 300 } }), false);
  const third = take(s, answer(), LIST, at(60)).decision;
  assert.deepEqual([third.again, standing(s), linesFor(s, false), taskFor(s, false)], [true, undefined, [], undefined]);
  delete s.decisions[1]!.result; s.decisions[1]!.ended = 'no pipe'; // given up early is no effect either
  assert.ok(triedTwice(s, { word: 'REMOVE CAUSE', gauge: PLACE }));
  s.decisions[1]!.result = 'better'; delete s.decisions[1]!.ended;
  assert.equal(triedTwice(s, { word: 'REMOVE CAUSE', gauge: PLACE }), false);
});

test('two lines at most for the prompt; nests are for the combat role; CONTINUE says only what runs out', () => {
  const s = nothingKept();
  take(s, answer({ first_step: 'End the nest at 164,-33', why: 'attacks' }), LIST, at(0));
  assert.equal(linesFor(s, false).length, 2);
  assert.ok(linesFor(s, false).every((l) => !l.includes('\n')));
  assert.match(linesFor(s, false)[1]!, /comes first.*judged by the team's minutes.*10 then\..*do not go near them yourself/);
  assert.doesNotMatch(linesFor(s, true).join(), /do not go near/);
  assert.match(taskFor(s, false)!.text, /REMOVE CAUSE.*End the nest[\s\S]*do not go near them yourself[\s\S]*finish_task/);
  const c = nothingKept();
  take(c, answer({ decision: 'CONTINUE', first_step: '' }), LIST, at(0));
  assert.deepEqual(linesFor(c, false), []);
  take(c, answer({ decision: 'CONTINUE', first_step: '', runs_out: 'coal at 5, 5' }), LIST, at(15));
  assert.match(linesFor(c, false).join('\n'), /^Your own look back at 12:15 UTC said what runs out next in your area: "coal at 5, 5"[^\n]*$/);
});

test('the question: the last decision and its number stand first, 20 lines of facts at most, and CONTINUE is not talked down', () => {
  const s = nothingKept(), one = take(s, answer(), LIST, at(0)).decision, list = Array.from({ length: 30 }, (_, i) => ({ text: `fact ${i}` }));
  one.later = 4;
  const ask = (tick: number, kind: 'short' | 'full' = 'short') => question(list, s, { agent: 'ada', fights: false, ended: ['done: a', 'blocked: b', 'done: c', 'done: d'], low: 'coal is low', tick }, kind);
  const text = ask(15 * MIN), sheet = text.split('\n\n')[0]!.split('\n').slice(1);
  assert.equal(sheet.length, MAX_SHORT_LINES);
  assert.match(sheet[0]!, /^Your decision REMOVE CAUSE, 15 min ago: "Lay a coal belt to 104,-55"\. Measured by .*: then 10, since then 4\.$/);
  assert.match(sheet.at(-1)!, /coal is low/);
  assert.doesNotMatch(text, /"done: a"/); // the last three tasks
  assert.match(text, /stands for 5 more minutes: answer CONTINUE/);
  one.result = 'better';
  assert.match(ask(30 * MIN), /: it helped\./);
  assert.doesNotMatch(ask(30 * MIN), /more minutes/);
  assert.match(ask(60 * MIN, 'full'), /what will last/);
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
  assert.equal(sheet.find((f) => f.id === 'r1')!.value, of(PLACE, 60));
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
  assert.match(factsOf(r, 'ada', WALL, 'short')[0]!.text, /none is open now; the last one, p1, withdrawn or closed/);
});

// ----- the runner -----

const temp = (t: { after: (f: () => void) => void }): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'reflect-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
const calm = async () => true;
function rig(o: Partial<ReflectDeps> & { dir: string; game?: string }) {
  const notes: Record<string, unknown>[] = [], told: string[] = [], spans: { name: string; a: Attrs }[] = [], users: string[] = [];
  let min = 0;
  const tracer: Tracer = { startSpan: (name, opts) => { const s = { name, a: { ...opts?.attributes } as Attrs }; spans.push(s); return { traceId: '', spanId: '', setAttributes: (a) => { Object.assign(s.a, a); }, setStatus() {}, end() {} }; } };
  const answerText = o.ask;
  const reflection = new Reflection({ agent: 'ada', store: fileDecisions(o.dir, 'ada', o.game ?? 'g'), settings: fileSettings(o.dir), fights: () => false, tracer, now: () => WALL + min * 60_000,
    facts: async (q): Promise<FactsGot> => ({ facts: LIST, values: q.judge.map(() => 10) }), note: async (kind, f) => { notes.push({ kind, ...f }); }, tell: async (t) => { told.push(t); }, ...o,
    ask: async (s, u, sig) => { users.push(u); return answerText ? answerText(s, u, sig) : { text: said(), usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5' }; } });
  const go = async (m: number, c: () => Promise<boolean> = calm) => { min = m; await reflection.between({ tick: m * MIN, calm: c }); await settle(); };
  return { reflection, notes, told, spans, users, go, kinds: () => notes.map((n) => n.kind) };
}

test('it begins between two tasks, the next task goes on meanwhile, and the answer is taken at a later boundary', async (t) => {
  const x = rig({ dir: temp(t) });
  await x.go(0); await x.go(14);
  assert.deepEqual(x.kinds(), []);
  x.reflection.taskEnded('done: a belt');
  await x.go(15);
  assert.deepEqual(x.kinds(), ['reflect_begun', 'reflect_answer']);
  assert.equal(x.reflection.task(), undefined); // not taken yet
  await x.go(16);
  assert.deepEqual(x.kinds().slice(2), ['reflect_decision']);
  assert.match(x.users[0]!, /"done: a belt"/);
  assert.match(x.reflection.task()!.text, /Lay a coal belt/);
  assert.equal(x.reflection.lines().length, 2);
  const a = x.notes.find((n) => n.kind === 'reflect_answer')!;
  assert.deepEqual([a.tokens_in, a.tokens_out, a.word], [1000, 100, 'REMOVE CAUSE']);
  assert.ok(Number(x.spans[0]!.a['swarm.cost_usd']) > 0);
});

test('its own task: counted, ended by done or by what it lacks, and never more than twice', async (t) => {
  const dir = temp(t), x = rig({ dir });
  await x.go(0); x.reflection.taskEnded('done: x'); await x.go(15); await x.go(16);
  for (let i = 0; i < MAX_TRIES; i++) { const own = x.reflection.task()!; own.begun(); own.ended(); }
  assert.equal(x.reflection.task(), undefined);
  const s = fileDecisions(dir, 'ada', 'g').load(), d = standing(s)!;
  assert.equal(d.tries, MAX_TRIES);
  for (const [status, open] of [['done', true], ['blocked', false]] as const) {
    d.tries = 0; delete d.stepDone; fileDecisions(dir, 'ada', 'g').save(s);
    const y = rig({ dir }), own = y.reflection.task()!;
    own.begun(); own.ended({ status, reason: 'no pipe' });
    assert.deepEqual([y.reflection.task(), y.reflection.lines()], [undefined, []]);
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
  assert.deepEqual([x.kinds().includes('reflect_decision'), x.reflection.lines(), x.reflection.task()], [false, [], undefined]);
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
  await two.go(36);
  assert.deepEqual(two.notes.filter((n) => n.kind === 'reflect_result').map((n) => [n.word, n.result, n.then, n.later]), [['REMOVE CAUSE', 'same', 10, 10]]);
  assert.match(two.users[0]!, /since then 10: it did not move/);
  const other = rig({ dir, game: 'other' });
  assert.deepEqual(other.reflection.lines(), []);
  const older = rig({ dir });
  older.reflection.taskEnded('done: z');
  await older.go(5); await older.go(19);
  assert.deepEqual(older.kinds(), []);
  await older.go(20);
  assert.equal(older.kinds()[0], 'reflect_begun');
});

test('a hole in the records (the game stood still) makes the number unknown, not better', async (t) => {
  const dir = temp(t), x = rig({ dir, facts: async (q) => ({ facts: LIST, values: q.judge.map(() => 0) }) });
  await x.go(0); x.reflection.taskEnded('done: x'); await x.go(15); await x.go(16);
  const s = fileDecisions(dir, 'ada', 'g').load();
  s.decisions[0]!.at -= 60 * 60_000; // an hour of wall time without play
  fileDecisions(dir, 'ada', 'g').save(s);
  const y = rig({ dir, facts: async (q) => ({ facts: LIST, values: q.judge.map(() => 0) }) });
  await y.go(36);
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
    assert.deepEqual([x.reflection.lines(), x.reflection.task()], [[], undefined]);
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
  assert.deepEqual([x.reflection.lines(), x.reflection.task(), x.notes.length], [[], undefined, 3]);
  set({ minutes: 60 });
  x.reflection.taskEnded('done: y');
  await x.go(74); assert.equal(x.notes.length, 3);
  await x.go(75); assert.ok(x.notes.length > 3);
});

test('the facts come from a process of its own; one that fails says so', async (t) => {
  const dir = temp(t), gameDir = path.join(dir, 'g'), tracesDir = path.join(dir, 'traces');
  fs.mkdirSync(gameDir); fs.mkdirSync(tracesDir);
  fs.writeFileSync(path.join(gameDir, 'events.jsonl'), JSON.stringify({ kind: 'message', agent: 'ada', to: 'all', text: 'hi', tick: 1, at: Date.now() - 1000 }) + '\n');
  const got = await factsProcess({ gameDir, tracesDir, agent: 'ada', kind: 'short', judge: [{ gauge: PLACE, from: Date.now() - 1_200_000 }] }, new AbortController().signal, 60_000); // a busy machine is no failure here
  assert.equal(got.facts[0]!.text, 'Your order: none.');
  assert.deepEqual(got.values, [null]);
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
    let asked = 0, begun = 0, messages = 0, own = 0, tasks = 0, events = 0, held = 0, withLines = 0;
    for (let agent = 0; agent < 4; agent++) {
      let n = agent;
      const x = rig({ dir: temp(t), ask: async () => { asked++; return { text: model(n++), usage, model: 'claude-haiku-5-5' }; } });
      for (let min = agent; min < 360; min += 4 + agent) { // tasks of 4 to 7 minutes, no order ever: the worst for its own tasks
        const from = performance.now();
        await x.reflection.between({ tick: min * MIN, calm });
        held += performance.now() - from;
        await x.go(min);
        const job = x.reflection.task();
        if (job) { own++; job.begun(); job.ended(own % 2 ? { status: 'done', reason: 'built' } : undefined); } else if (x.reflection.lines().length) withLines++;
        assert.ok(x.reflection.lines().length <= 2);
        tasks++;
        x.reflection.taskEnded('done: something');
      }
      begun += x.notes.filter((e) => e.kind === 'reflect_begun').length; events += x.notes.length; messages += x.told.length;
    }
    t.diagnostic(`${name}: ${begun} look backs, ${asked} calls, ${messages} messages, ${own} own tasks of ${tasks}, ${withLines} prompts with its lines, ${events} board events, ${Math.round(held)} ms held`);
    assert.ok(begun >= 60 && begun <= 4 * 24, `${begun}`);
    assert.ok(asked <= begun && messages <= 4 * 6 && own <= 4 * 6 * 4 && events <= begun * 5);
    assert.ok(held < 0.02 * 4 * 6 * 3_600_000);
  }
});
