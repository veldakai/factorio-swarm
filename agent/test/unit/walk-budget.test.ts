// Unit: walk_to has one time budget over its retries, and a tool that walks first declares a deadline that covers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { walkTo, walkingFirst, WALK_SECONDS, type Tool } from '../../src/tools.ts';

test('a slow walk_to with no path stays within one budget over all its retries', async () => {
  const real = Date.now;
  let now = real();
  Date.now = () => now;
  const given: number[] = [];
  const h = {
    walkTo: async (_to: unknown, _tolerance?: number, ms = 60000) => {
      given.push(ms);
      now += Math.min(ms, 45000);
      return { ok: false, reason: 'no path', position: { x: 0, y: 0 } };
    },
  };
  try {
    const began = Date.now();
    await walkTo.run(h as never, { x: 10, y: 10 });
    assert.ok(Date.now() - began <= WALK_SECONDS * 1000, String(Date.now() - began));
  } finally { Date.now = real; }
  assert.deepEqual(given, [60000, 50000, 20000]);
});

test('a tool that walks first declares the walk and its own time', () => {
  const tool = (own?: number): Tool => ({ name: 't', description: '', input_schema: {} as never, run: async () => ({ ok: true }), ...(own ? { deadlineSeconds: () => own } : {}) }) as Tool;
  assert.ok(walkingFirst(tool(), 'far').deadlineSeconds!({}) > WALK_SECONDS);
  assert.ok(walkingFirst(tool(90), 'far').deadlineSeconds!({}) >= WALK_SECONDS + 90);
});
