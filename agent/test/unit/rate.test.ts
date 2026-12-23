// Unit tests: the rate check (from the production look in Memory), its sustained form, and the production tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, latchOf, rateFrames, type Charter, type Goal } from '../../src/goals.ts';
import { defaultTools, gapReportTool, validateInput } from '../../src/tools.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { fakeHands } from './helpers.ts';

const clock = (tick: number) => ({ tick, wall: 0 });
const rate = (perMinute: number, windowMinutes = 10, extra: Partial<Goal> = {}): Goal =>
  ({ id: 'r', title: 'r', kind: 'task', check: { kind: 'rate', item: 'iron-plate', perMinute, windowMinutes }, ...extra });
const charter = (g: Goal): Charter => ({ name: 'c', version: 1, text: 't', profile: {}, goals: [g] });
const seeP = (m: Memory, frame: string, rows: Record<string, number>, tick: number) =>
  m.remember(`production_${frame}`, 'me', { frame, rows: Object.entries(rows).map(([item, produced]) => ({ item, produced, consumed: 0 })) }, clock(tick));
const verdict = (g: Goal, m: Memory, tick: number, since?: Map<string, number>) => evaluate(charter(g), { memory: m, events: [], tick, since }).get('r')!;

test('rate: unknown while never looked at, naming the look and the frame', () => {
  const v = verdict(rate(30), new Memory(), 100);
  assert.equal(v.status, 'unknown');
  assert.equal(v.look, 'look_production 10m');
  assert.match(v.reason, /never looked at \(frame 10m\)/);
});

test('rate: a look of another frame does not count', () => {
  const m = new Memory();
  seeP(m, '1m', { 'iron-plate': 99 }, 100);
  assert.equal(verdict(rate(30), m, 100).status, 'unknown');
  assert.equal(verdict(rate(30, 1), m, 100).status, 'done');
});

test('rate: unknown when stale (naming age and frame), not done below, done at exactly the rate and above', () => {
  const m = new Memory();
  seeP(m, '10m', { 'iron-plate': 29.99 }, 0);
  const below = verdict(rate(30), m, 100);
  assert.equal(below.status, 'not_done');
  assert.match(below.reason, /29\.99 of 30 iron-plate per minute over 10 minutes/);
  seeP(m, '10m', { 'iron-plate': 30 }, 0);
  assert.equal(verdict(rate(30), m, 100).status, 'done'); // the boundary
  seeP(m, '10m', { 'iron-plate': 55 }, 0);
  assert.equal(verdict(rate(30), m, 100).status, 'done');
  const old = verdict(rate(30), m, 18000);
  assert.equal(old.status, 'done'); // exactly the window: still fresh
  const stale = verdict(rate(30), m, 18001);
  assert.equal(stale.status, 'unknown');
  assert.match(stale.reason, /18001 ticks old/);
  assert.equal(stale.look, 'look_production 10m');
});

test('rate: an item the window does not list was not made: not done, with zero', () => {
  const m = new Memory();
  seeP(m, '10m', { 'copper-plate': 40 }, 0);
  const v = verdict(rate(30), m, 10);
  assert.equal(v.status, 'not_done');
  assert.match(v.reason, /^0 of 30/);
});

test('rate: unknown unmeasurable window over an hour; windows round up to a frame', () => {
  const m = new Memory();
  assert.match(verdict(rate(30, 61), m, 0).reason, /at most 60 minutes/);
  seeP(m, '1h', { 'iron-plate': 31 }, 0);
  assert.equal(verdict(rate(30, 30), m, 0).status, 'done'); // 30 minutes is covered by the hour frame
  assert.deepEqual(rateFrames(charter(rate(30, 30))), ['1h']);
  assert.deepEqual(rateFrames(charter(rate(30, 61))), []);
});

test('rate: final, not latched: it must be looked at again before a run is called complete', () => {
  assert.equal(latchOf({ kind: 'rate', item: 'x', perMinute: 1, windowMinutes: 1 }), 'final');
});

const seeHist = (m: Memory, frame: string, looks: [number, number][]) => { // [tick, produced]
  const h = looks.map(([tick, produced]) => ({ tick, rows: [{ item: 'iron-plate', produced, consumed: 0 }] }));
  m.remember(`production_${frame}`, 'history', h, clock(looks.at(-1)![0]));
  const [tick, produced] = looks.at(-1)!;
  seeP(m, frame, { 'iron-plate': produced }, tick);
};

test('rate sustained: two fresh looks a frame apart, both on target, cover two frames', () => {
  const g = rate(30, 1, { sustainMinutes: 2 });
  const m = new Memory();
  seeHist(m, '1m', [[0, 40]]);
  const one = verdict(g, m, 0);
  assert.equal(one.status, 'not_done'); // one look covers one minute
  assert.match(one.reason, /for 1\.0 of 2 game minutes/);
  assert.equal(one.look, 'look_production 1m');
  seeHist(m, '1m', [[0, 40], [3600, 40]]);
  assert.equal(verdict(g, m, 3600).status, 'done'); // exactly a frame apart: the boundary
  seeHist(m, '1m', [[0, 40], [3500, 40]]);
  assert.equal(verdict(g, m, 3500).status, 'not_done'); // closer than a frame cover less
  seeHist(m, '1m', [[0, 40], [3961, 40]]);
  assert.equal(verdict(g, m, 3961).status, 'not_done'); // more than a frame (and its slack) apart leaves a gap nobody saw
  seeHist(m, '1m', [[0, 40], [3960, 40]]);
  assert.equal(verdict(g, m, 3960).status, 'done'); // exactly the slack
});

test('rate sustained: a look below target restarts it, a stale newest look is unknown, an old on-target look does not count', () => {
  const g = rate(30, 1, { sustainMinutes: 3 });
  const m = new Memory();
  seeHist(m, '1m', [[0, 40], [3600, 10], [7200, 40]]);
  assert.equal(verdict(g, m, 7200).status, 'not_done'); // the dip in the middle cut the run
  seeHist(m, '1m', [[0, 40], [3600, 40], [7200, 40]]);
  assert.equal(verdict(g, m, 7200).status, 'done');
  assert.equal(verdict(g, m, 7200 + 7201).status, 'unknown');
  seeHist(m, '1m', [[0, 40], [3600, 40], [7200, 10]]);
  assert.equal(verdict(g, m, 7200).status, 'not_done');
});

test('rate: a low number in a long frame says it may be diluted when the line is younger than the frame', () => {
  const m = new Memory();
  seeHist(m, '10m', [[0, 0]]);
  const none = verdict(rate(30), m, 0);
  assert.equal(none.status, 'not_done');
  assert.match(none.reason, /possibly diluted/); // never seen flowing
  seeHist(m, '10m', [[0, 0], [600, 12]]);
  assert.match(verdict(rate(30), m, 600).reason, /first seen 0 s ago/);
  seeHist(m, '10m', [[0, 12], [36000, 12]]);
  assert.doesNotMatch(verdict(rate(30), m, 36000).reason, /diluted/); // seen for the whole frame: the number is real
  seeHist(m, '1m', [[0, 12]]);
  assert.doesNotMatch(verdict(rate(30, 1), m, 0).reason, /diluted/); // the shortest frame is not diluted
});

test('look_production tool: schema, frame enum, rates as two maps, nothing else', async () => {
  const t = defaultTools().get('look_production')!;
  assert.equal(validateInput(t.input_schema, { frame: '10m' }), null);
  assert.match(validateInput(t.input_schema, { frame: '5s' })!, /one of 1m, 10m, 1h/);
  assert.match(validateInput(t.input_schema, {})!, /missing "frame"/);
  const { hands, calls } = fakeHands();
  const r: any = await t.run(hands, { frame: '10m' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.produced_per_minute, { 'iron-plate': 30, 'iron-ore': 32 });
  assert.deepEqual(r.consumed_per_minute, { 'iron-plate': 12, 'iron-ore': 30 });
  assert.deepEqual(Object.keys(r).sort(), ['age_ticks', 'consumed_per_minute', 'frame', 'ok', 'produced_per_minute', 'remembered', 'seen_at_tick']);
  assert.deepEqual(calls[0], ['looks.production', '10m', { refresh: undefined }]);
  const looks: any = { production: async () => ({ ok: true, value: { frame: '1m', rows: [] }, remembered: false, age_ticks: 0, seen_at_tick: 1 }) };
  const none: any = await t.run({ ...fakeHands().hands, looks }, { frame: '1m' });
  assert.equal(none.nothing, 'nothing was made or used here in the last 1m');
});

test('gap_report: names the first short item whose inputs are fine, and the inputs that were never measured', async () => {
  const { hands, memory } = fakeHands({ self: async () => ({ tick: 100 }) });
  // gears short while plates are fine: the gear machines are the bottleneck
  seeP(memory, '10m', { 'iron-gear-wheel': 10, 'iron-plate': 200, 'iron-ore': 200 }, 90);
  const run = (input: Record<string, unknown>) => gapReportTool().run(hands, input) as Promise<any>;
  const a = await run({ item: 'iron-gear-wheel', per_minute: 30 });
  assert.equal(a.ok, true);
  assert.equal(a.goals[0].on_target, false);
  assert.equal(a.goals[0].bottlenecks[0].item, 'iron-gear-wheel');
  assert.equal(a.goals[0].measured_per_minute, 10);
  assert.deepEqual(a.goals[0].unmeasured, []);
  // gears and plates short, ore never measured: look at the ore
  seeP(memory, '10m', { 'iron-gear-wheel': 10, 'iron-plate': 20 }, 90);
  const b = await run({ item: 'iron-gear-wheel', per_minute: 30 });
  assert.deepEqual(b.goals[0].bottlenecks, []);
  assert.deepEqual(b.goals[0].unmeasured, ['iron-ore']);
  // 29 of 30 is not on target (the charter's rule is at least the target)
  seeP(memory, '10m', { 'iron-gear-wheel': 29, 'iron-plate': 60 }, 90);
  assert.equal((await run({ item: 'iron-gear-wheel', per_minute: 30 })).goals[0].on_target, false);
  // on target
  seeP(memory, '10m', { 'iron-gear-wheel': 30, 'iron-plate': 60 }, 90);
  assert.equal((await run({ item: 'iron-gear-wheel', per_minute: 30 })).goals[0].on_target, true);
});

test('gap_report: with no fresh look it says which look to make; without goals or per_minute it refuses', async () => {
  const { hands, memory } = fakeHands({ self: async () => ({ tick: 100000 }) });
  const run = (input: Record<string, unknown>, goals?: () => any[]) => gapReportTool(goals).run(hands, input) as Promise<any>;
  const never = await run({ item: 'iron-gear-wheel', per_minute: 30 });
  assert.equal(never.goals[0].look, 'look_production 10m');
  seeP(memory, '10m', { 'iron-gear-wheel': 10 }, 0);
  const old = await run({ item: 'iron-gear-wheel', per_minute: 30 });
  assert.match(old.goals[0].reason, /ticks old/);
  assert.equal((await run({})).ok, false);
  assert.equal((await run({ item: 'iron-gear-wheel' })).ok, false);
  const fromCharter = await run({}, () => [{ kind: 'rate', item: 'iron-gear-wheel', perMinute: 30, windowMinutes: 1 }]);
  assert.equal(fromCharter.goals[0].frame, '1m');
  seeP(memory, '10m', { 'iron-plate': 1 }, 99990);
  const bad = await run({ item: 'no-such-item', per_minute: 3 });
  assert.equal(bad.ok, true);
  assert.match(bad.goals[0].reason, /cannot plan/);
});
