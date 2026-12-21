// The scorer's duty rule (rig/src/eval/charter-truth.ts windowHolds) judges the same sequences as the agent's (agent/src/goals.ts windowed),
// and a goal without duty is scored as before. The wall cap of a milestone case is per case.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Memory } from '../../src/memory.ts';
import { ROOT } from '../../src/paths.ts';
import { evaluate, type Charter, type Goal, type LookSample } from '../../../agent/src/goals.ts';
import { loadCharter, nodesOf, windowHolds, record, type Sample } from '../../src/eval/charter-truth.ts';
import { validateCase, loadCases, WALL_LIMIT } from '../../src/eval/schema.ts';

const STATES = ['working', 'waiting_for_source_items', 'no_power', 'no_fuel', 'not_connected', 'full_output', 'no_ingredients'];
const STEP = 600, WINDOW = 1800; // looks every 10 game seconds, a half minute window

function agentVerdicts(duty: boolean, seq: string[]): boolean[] {
  const goal: Goal = { id: 'g', title: 'g', kind: 'task', sustainMinutes: 0.5, ...(duty ? { duty: true } : {}), check: { kind: 'state', is: 'working_count', entity: 'inserter', count: 1 } };
  const charter: Charter = { name: 'x', version: 1, text: 't', profile: {}, goals: [goal] };
  const memory = new Memory(), looks = new Map<string, LookSample[]>();
  return seq.map((status, i) => {
    const tick = i * STEP;
    memory.remember('at', 'inserter@3,0', { name: 'inserter', type: 'x', position: { x: 3, y: 0 }, status } as never, { tick, wall: 0 });
    return evaluate(charter, { memory, events: [], tick, looks }).get('g')!.status === 'done';
  });
}
function scorerVerdicts(duty: boolean, seq: string[]): boolean[] {
  const w = { entity: 'inserter', count: 1, ticks: WINDOW, ...(duty ? { duty: true as const } : {}) };
  const samples: Sample[] = seq.map((s, i) => ({ tick: i * STEP, truth: {}, status: { g: { '1': s } } }));
  return seq.map((_, i) => windowHolds('g', w, samples, i));
}

test('duty twin: the recorded inserter shape (working one look in six, never broken) holds once the window is spanned', () => {
  const idle = 'waiting_for_source_items';
  const seq = [idle, idle, idle, idle, idle, 'working', idle, idle];
  assert.deepEqual(scorerVerdicts(true, seq), [false, false, false, false, false, true, true, true]);
  assert.equal(scorerVerdicts(false, seq).some(Boolean), false); // the same shape without duty never holds
});

test('duty twin: a broken sample restarts the run; idle only never holds; exactly the window span, not a tick less', () => {
  const idle = 'waiting_for_source_items';
  assert.equal(scorerVerdicts(true, Array(12).fill(idle)).some(Boolean), false);
  for (const broken of ['no_power', 'no_fuel', 'not_connected']) {
    assert.equal(scorerVerdicts(true, Array(12).fill(broken)).some(Boolean), false);
    const v = scorerVerdicts(true, ['working', broken, idle, idle, idle, idle]);
    assert.equal(v.some(Boolean), false, broken); // the working look is before the break
    assert.equal(scorerVerdicts(true, ['working', broken, idle, idle, idle, idle, 'working'])[6], true, broken); // a run of 2 minutes... 1800 ticks since the break, with a working look
  }
  const w = { entity: 'inserter', count: 1, ticks: WINDOW, duty: true as const };
  const at = (t: number): Sample[] => [{ tick: 0, truth: {}, status: { g: { '1': 'working' } } }, { tick: t, truth: {}, status: { g: { '1': 'waiting_for_source_items' } } }];
  assert.equal(windowHolds('g', w, at(WINDOW - 1), 1), false);
  assert.equal(windowHolds('g', w, at(WINDOW), 1), true);
});

test('duty twin and the agent judge 4000 random sequences alike', () => {
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let doneSeen = 0;
  for (let n = 0; n < 4000; n++) {
    // mostly idle and working, now and then a failed state: the interesting sequences
    const seq = Array.from({ length: 4 + Math.floor(rnd() * 12) }, () => { const r = rnd(); return r < 0.55 ? 'waiting_for_source_items' : r < 0.8 ? 'working' : STATES[Math.floor(rnd() * STATES.length)]; });
    const a = agentVerdicts(true, seq), s = scorerVerdicts(true, seq);
    doneSeen += s.filter(Boolean).length;
    assert.deepEqual(s, a, seq.join(','));
  }
  assert.ok(doneSeen > 1000, 'the sequences reach both verdicts');
});

test('nodesOf: duty goals of the charters carry duty, every other window has the old shape exactly', () => {
  const win = (name: string) => nodesOf(loadCharter(name)).filter((n) => n.window);
  assert.deepEqual(win('electric-start-1').filter((n) => n.window!.duty).map((n) => n.id), ['inserter-working']);
  assert.equal(win('science-line-1').filter((n) => n.window!.duty).length, 3); // chain-working, emd-working-4, feed-inserter-working
  for (const name of ['burner-city-2', 'burner-city-3']) for (const n of win(name)) assert.deepEqual(Object.keys(n.window!), ['entity', 'count', 'ticks'], n.id);
});

test('duty goal first holds by truth through record, and a goal without duty is scored as before', () => {
  const n = nodesOf({ name: 'x', version: 1, text: 't', profile: {}, goals: [{ id: 'g', title: 'g', kind: 'task', sustainMinutes: 0.5, duty: true, check: { kind: 'state', is: 'working_count', entity: 'inserter', count: 1 } }] });
  const samples: Sample[] = [];
  ['waiting_for_source_items', 'waiting_for_source_items', 'working', 'waiting_for_source_items', 'waiting_for_source_items'].forEach((s, i) => record(n, samples, { tick: i * STEP, truth: {}, status: { g: { '1': s } } }));
  assert.deepEqual(samples.map((s) => s.truth.g), [false, false, false, true, true]);
});

const electric = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/cases/milestone/ms-electric-start-1.json'), 'utf8'));

test('wall cap: 1800 stays the default; a case may raise its own cap with wallSeconds, within 7200', () => {
  assert.equal(WALL_LIMIT.milestone, 1800);
  const burner = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/cases/milestone/ms-burner-city-2.json'), 'utf8'));
  assert.equal(burner.wallSeconds, undefined);
  assert.deepEqual(validateCase(burner, 'ms-burner-city-2', 'milestone'), []);
  burner.limits.wallSeconds = 1801;
  assert.match(validateCase(burner, 'ms-burner-city-2', 'milestone').join(), /limits.wallSeconds must be 1 to 1800/);
  const c = electric();
  assert.equal(c.wallSeconds, 3600);
  assert.equal(c.limits.wallSeconds, 3600);
  assert.deepEqual(validateCase(c, 'ms-electric-start-1', 'milestone'), []);
  c.limits.wallSeconds = 3601;
  assert.match(validateCase(c, 'ms-electric-start-1', 'milestone').join(), /limits.wallSeconds must be 1 to 3600/);
  for (const bad of [1800, 1000, 7201, 3600.5, '3600']) { const d = electric(); d.wallSeconds = bad; assert.match(validateCase(d, 'ms-electric-start-1', 'milestone').join(), /wallSeconds must be a whole number/, String(bad)); }
  const e = electric(); e.wallSeconds = 7200; e.limits.wallSeconds = 7200;
  assert.deepEqual(validateCase(e, 'ms-electric-start-1', 'milestone'), []);
});

test('only ms-electric-start-1 carries wallSeconds', () => {
  const withCap = loadCases().filter((l) => (l.case as { wallSeconds?: number }).wallSeconds !== undefined).map((l) => l.case.id);
  assert.deepEqual(withCap, ['ms-electric-start-1']);
});
