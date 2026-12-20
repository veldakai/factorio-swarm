// Unit: the craft tool says the precise reason, and after two identical failures with the same bag tells the model not to repeat it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const fail = (bag: string, reason = 'missing ingredients') => async () => ({ ok: false, reason, why: 'missing for 3 inserter: 4 copper plate (have 1, need 5)', fix: 'get 4 more copper plate first', bag });
const craft = (h: any, recipe = 'inserter', count = 3) => defaultTools().get('craft')!.run(h, { recipe, count }) as Promise<any>;

test('the tool answers with the precise sentence, not the code', async () => {
  const { hands } = fakeHands({ craft: fail('a:1') }, {});
  (hands as any).name = 'rep1';
  const r = await craft(hands);
  assert.equal(r.reason, 'missing for 3 inserter: 4 copper plate (have 1, need 5)');
  assert.equal(r.why, undefined);
  assert.equal(r.repeat, undefined);
});

test('the second identical failure with an unchanged bag adds the do-not-repeat line, the first does not', async () => {
  const { hands } = fakeHands({ craft: fail('a:1') }, {});
  (hands as any).name = 'rep2';
  const first = await craft(hands), second = await craft(hands), third = await craft(hands);
  assert.doesNotMatch(first.reason, /Do not repeat/);
  assert.match(second.reason, /Do not repeat craft inserter: it failed the same way with the same inventory 2 times\. What would change it: get 4 more copper plate first\./);
  assert.equal(second.repeat, true);
  assert.match(third.reason, /3 times/);
});

test('a changed bag, a different recipe or a success starts the count again', async () => {
  let bag = 'a:1', ok = false;
  const { hands } = fakeHands({ craft: async () => (ok ? { ok: true, queued: 1 } : { ok: false, reason: 'missing ingredients', why: 'w', bag }) }, {});
  (hands as any).name = 'rep3';
  await craft(hands);
  bag = 'a:2';
  assert.doesNotMatch((await craft(hands)).reason, /Do not repeat/); // the bag changed: the first failure of the new state
  assert.doesNotMatch((await craft(hands, 'lab')).reason, /Do not repeat/); // another recipe
  await craft(hands, 'lab');
  ok = true; await craft(hands, 'lab'); ok = false;
  assert.doesNotMatch((await craft(hands, 'lab')).reason, /Do not repeat/); // a success in between
});

test('two agents (two hands) do not share the count', async () => {
  const a = fakeHands({ craft: fail('a:1') }, {}), b = fakeHands({ craft: fail('a:1') }, {});
  (a.hands as any).name = 'repA'; (b.hands as any).name = 'repB';
  await craft(a.hands);
  assert.doesNotMatch((await craft(b.hands)).reason, /Do not repeat/);
});
