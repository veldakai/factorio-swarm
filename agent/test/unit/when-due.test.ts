import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whenDue } from '../../src/when-due.ts';

test('runs when the time is up or what it depends on changed, else says nothing', async () => {
  let t = 0, key = 'a', runs = 0;
  const due = whenDue({ everyMs: 100, minMs: 10, now: () => t, key: async () => key, run: async () => ++runs });
  assert.equal(await due(), 1);
  t = 99; assert.equal(await due(), undefined);
  t = 100; assert.equal(await due(), 2, 'at exactly the time');
  key = 'b'; t = 109; assert.equal(await due(), undefined, 'changed, but too soon');
  t = 110; assert.equal(await due(), 3, 'changed');
  t = 120; assert.equal(await due(), undefined);
});
