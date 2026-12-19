// Unit: mine closes a window first, so what a window showed (the hover panel, the inventory, the hand) is no longer trusted, also when mine fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

for (const reason of ['a GUI is open (entity) and would not close', 'not found']) {
  test(`mine marks inventory and hover facts stale when it fails: ${reason}`, async () => {
    const { hands, calls } = fakeHands({ mine: async () => ({ ok: false, reason }) });
    await defaultTools().get('mine')!.run(hands, { name: 'iron-ore', x: 1, y: 1 });
    const kinds = calls.filter((c) => c[0] === 'looks.changed').map((c) => c[1]);
    assert.ok(kinds.includes('inventory') && kinds.includes('at'), JSON.stringify(kinds));
  });
}
