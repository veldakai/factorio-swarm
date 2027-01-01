// Unit tests: the line a repeated refusal gets (refusals.ts), alone and through the agent loop.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Budget } from '../../src/budget.ts';
import { runTask, type RunTaskOptions } from '../../src/loop.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';
import { REFUSAL_KEPT_MS, Refusals } from '../../src/refusals.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const no = (reason: string) => ({ ok: false, reason });
function memory() {
  const clock = { at: 0 };
  return { clock, r: new Refusals(() => clock.at), min: (m: number) => { clock.at = m * 60_000; } };
}

test('the same refusal of the same call says so from the second time, with what would have to change', () => {
  const { r, min } = memory();
  const call = { name: 'lab', x: 3.5, y: 4.5, count: 10, reason: 'now' };
  assert.equal(r.note('place', call, no('water there')), undefined);
  min(4);
  assert.equal(r.note('place', { ...call, count: 2, reason: 'again' }, no('water there')), '2nd time in 4 min with this same reason. Choose another spot or clear that one, or leave it.');
  min(12);
  assert.match(r.note('place', call, no('water there'))!, /^3rd time in 12 min/);
});

test('route_pipe\'s mark of an unchanged answer is no other reason', () => {
  const { r, min } = memory();
  const call = { from_x: 1, from_y: 2, to_x: 3, to_y: 4 }, said = 'the last tile 3,4 is taken';
  const marked = (s: number) => `nothing changed since your last call (${s} s ago): the same answer. ${said}`;
  assert.equal(r.note('route_pipe', call, no(said)), undefined);
  min(1);
  assert.match(r.note('route_pipe', call, no(marked(60)))!, /^2nd time in 1 min with this same reason\./);
  min(3);
  assert.match(r.note('route_pipe', call, no(marked(120)))!, /^3rd time in 3 min with this same reason\./);
});

test('an answer that a call was not run (unchanged) is no new reason: the count goes on', () => {
  const { r } = memory();
  r.note('place', { x: 1 }, no('water there'));
  r.note('place', { x: 1 }, no('water there'));
  assert.equal(r.note('place', { x: 1 }, no('unchanged: water there; change the place, the item or the tool')), undefined);
  assert.match(r.note('place', { x: 1 }, no('water there'))!, /^3rd time/);
});

test('another place, another reason or another tool is a first refusal; an age in the reason is no change', () => {
  const { r } = memory();
  r.note('place', { x: 1, y: 1 }, no('a (seen 3 min ago)'));
  assert.equal(r.note('place', { x: 2, y: 1 }, no('a (seen 3 min ago)')), undefined);
  assert.equal(r.note('mine', { x: 1, y: 1 }, no('a (seen 3 min ago)')), undefined);
  assert.ok(r.note('place', { x: 1, y: 1 }, no('a (seen 9 min ago)')));
  assert.equal(r.note('place', { x: 1, y: 1 }, no('b')), undefined);
});

test('a success in between starts anew, and calls meant to be repeated never get the line', () => {
  const { r } = memory();
  r.note('craft', { recipe: 'pipe' }, no('short: iron'));
  r.note('craft', { recipe: 'pipe' }, { ok: true });
  assert.equal(r.note('craft', { recipe: 'pipe' }, no('short: iron')), undefined);
  for (const tool of ['wait_until', 'look_at', 'walk_to', 'drive_to', 'fight', 'clear_nest', 'laser_strike', 'board_done', 'chat']) {
    r.note(tool, {}, no('x'));
    assert.equal(r.note(tool, {}, no('x')), undefined, tool);
  }
});

test('kept for 30 minutes, to the millisecond, and not by a new run', () => {
  const { r, clock } = memory();
  r.note('craft', {}, no('x'));
  clock.at = REFUSAL_KEPT_MS;
  assert.match(r.note('craft', {}, no('x'))!, /^2nd time in 30 min/);
  clock.at = 2 * REFUSAL_KEPT_MS + 1;
  assert.equal(r.note('craft', {}, no('x')), undefined);
  assert.equal(new Refusals(() => clock.at).note('craft', {}, no('x')), undefined);
});

test('no advice where it would mislead: a way that is shut, bad arguments, a reason no pattern knows', () => {
  for (const reason of ['could not walk there first: walled in, no path: the ring round you is storage-chest', 'could not walk there first: no path (blocked near the target); no way there keeps 25 tiles from the nests',
    'could not walk there first: enclosed at 1,2 by pipe', 'bad arguments: missing "name"', 'not started: 1 of 1 entries cannot be built', 'already researched']) {
    const { r } = memory();
    r.note('take_from', {}, no(reason));
    assert.equal(r.note('take_from', {}, no(reason)), '2nd time in 1 min with this same reason.', reason);
  }
  const { r } = memory();
  r.note('craft', {}, no('short: N iron, missing 4'));
  assert.match(r.note('craft', {}, no('short: N iron, missing 4'))!, /Get the missing items first/);
});

test('another area, radius, size or switch is another call', () => {
  const area = { x1: 0, y1: 0, x2: 9, y2: 9, names: [], dry_run: false };
  for (const other of [{ x1: 1 }, { y1: 1 }, { x2: 20 }, { y2: 20 }, { radius: 5 }, { w: 3 }, { h: 3 }, { remove: true }]) {
    const { r } = memory();
    r.note('remove_ghosts', area, no('x'));
    assert.equal(r.note('remove_ghosts', { ...area, ...other }, no('x')), undefined, JSON.stringify(other));
  }
});

test('a dry run is another call than the real one: its success does not wipe the real refusal', () => {
  const { r } = memory();
  const call = { x: 1, y: 2 };
  r.note('build_ghosts', { ...call, dry_run: false }, no('x'));
  assert.equal(r.note('build_ghosts', { ...call, dry_run: true }, { ok: true }), undefined);
  assert.match(r.note('build_ghosts', { ...call, dry_run: false }, no('x'))!, /^2nd time/);
});

test('the loop adds the line to the answer in a later task, and still runs the call', async () => {
  const refusals = new Refusals(), spans: SpanRecord[] = [];
  const hands = fakeHands({ mine: async () => ({ ok: false, reason: 'water there' }) });
  const call = () => calls([['mine', { name: 'tree-01', x: 1, y: 1, reason: '' }]]);
  const answers: string[] = [];
  for (let i = 0; i < 2; i++) {
    const model = new ScriptedModel([call(), say('could not')]);
    const opts: RunTaskOptions = {
      agent: 'a1', goal: 'g', system: 'S', model, tools: defaultTools(), hands: hands.hands, refusals,
      budget: new Budget({ capUsdPerHour: 100 }), tracer: createTracer({ sink: (s) => spans.push(s) }), maxSteps: 5, timeoutMs: 5000,
    };
    await runTask(opts);
    answers.push((model.requests[1]!.messages[2]!.content as unknown as { content: string }[])[0]!.content);
  }
  assert.doesNotMatch(answers[0]!, /again/);
  assert.equal(JSON.parse(answers[1]!).again, '2nd time in 1 min with this same reason. Choose another spot or clear that one, or leave it.');
  assert.equal(hands.calls.filter((c) => c[0] === 'mine').length, 2);
  assert.match(String(spans.filter((s) => s.name === 'tool mine')[1]!.attributes['swarm.tool.again']), /^2nd time/);
});
