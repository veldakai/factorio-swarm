// Unit: the stronger model for hard tasks, its own limit, and the everyday model as the fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Budget } from '../../src/budget.ts';
import { goalText } from '../../src/driver.ts';
import { ModelError, type Model, type ModelRequest } from '../../src/model.ts';
import { parseRunArgs } from '../../src/args.ts';
import { telemetryModel } from '../../src/telemetry.ts';
import { REST_MS, TwoModels } from '../../src/two-models.ts';

const req: ModelRequest = { system: 'S', tools: [], messages: [{ role: 'user', content: 'x' }] };
const signal = new AbortController().signal;
const fake = (id: string, st: { calls: string[]; fail?: Error }): Model => ({ id, call: async () => {
  st.calls.push(id);
  if (st.fail && id.includes('sonnet')) throw st.fail;
  return { content: [], stopReason: 'end_turn', usage: { input: 0, output: 10_000, cacheRead: 0, cacheWrite: 0 }, model: id }; // 0.10 USD on Sonnet
} });
function rig(cap = 1, fail?: Error) {
  const st: { calls: string[]; fail?: Error; at: number } = { calls: [], at: 0, ...(fail ? { fail } : {}) };
  const m = new TwoModels({ every: fake('claude-haiku-5-5', st), strong: fake('claude-sonnet-5-6', st), budget: new Budget({ capUsdPerHour: cap, now: () => st.at }), now: () => st.at });
  return { m, st };
}
const charter = { name: 'c', version: 1, text: 't', profile: {}, goals: [] } as never;
const goal = { id: 'g', title: 'plates', kind: 'task' } as never;

test('the owner first job and a failed goal get the stronger model, any other task the everyday one', async () => {
  const { m, st } = rig();
  for (const g of [goalText(charter, goal, undefined), goalText(charter, goal, undefined, undefined, undefined, { first: ['Your FIRST job, before your goal, from the owner: "x"'] }), goalText(charter, goal, undefined, undefined, undefined, { blocked: ['This was tried and did not work, so do not repeat it'] })]) {
    m.begin(g);
    await m.call(req, signal);
  }
  assert.deepEqual(st.calls, ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-sonnet-5-6']);
});

test('when its limit is used up the everyday model goes on in the same task, and it is back an hour later', async () => {
  const { m, st } = rig(0.15);
  m.begin('Your FIRST job, before your goal: x');
  for (let i = 0; i < 3; i++) await m.call(req, signal);
  assert.deepEqual(st.calls, ['claude-sonnet-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5']);
  st.at = 3_700_000;
  assert.equal(m.id, 'claude-sonnet-5-6');
});

test('a failed call is answered by the everyday model and the stronger one rests; a stopped call is not repeated', async () => {
  const { m, st } = rig(1, new ModelError('bad_request', 'no'));
  m.begin('Your FIRST job, before your goal: x');
  assert.equal((await m.call(req, signal)).model, 'claude-haiku-5-5');
  await m.call(req, signal);
  assert.deepEqual(st.calls, ['claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-haiku-5-5']);
  st.at = REST_MS;
  assert.equal(m.id, 'claude-sonnet-5-6');
  st.fail = new ModelError('aborted', 'stop');
  await assert.rejects(() => m.call(req, signal));
  assert.equal(st.calls.length, 4);
});

test('through the telemetry wrapper of a run the id and the calls follow the choice', async () => {
  const { m, st } = rig();
  const wrapped = telemetryModel(m, { noteModelText: () => {}, noteModelEffort: () => {}, noteTaskStart: () => {} } as never);
  m.begin('Your FIRST job, before your goal: x');
  assert.equal(wrapped.id, 'claude-sonnet-5-6');
  await wrapped.call(req, signal);
  assert.deepEqual(st.calls, ['claude-sonnet-5-6']);
});

test('a limit of 0 (--strong-cap 0) never asks the stronger model', async () => {
  const { m, st } = rig(0);
  m.begin('Your FIRST job, before your goal: x');
  await m.call(req, signal);
  assert.deepEqual(st.calls, ['claude-haiku-5-5']);
  assert.equal(parseRunArgs(['a1', '--goal', 'g', '--strong-cap', '0']).strongCapUsdPerHour, 0);
  assert.equal(parseRunArgs(['a1', '--goal', 'g']).strongCapUsdPerHour, undefined);
  assert.throws(() => parseRunArgs(['a1', '--goal', 'g', '--strong-cap', '-1']), /strong-cap/);
});
