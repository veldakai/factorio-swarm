// wire: bad input is refused before anything is touched, and hands that may only read refuse to wire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wireTool } from '../../src/wire-tool.ts';
import { readOnlyHands } from '../../src/hands-guard.ts';

const hands = () => readOnlyHands({ looks: { changed: () => {} } } as never);
const input = (over: Record<string, unknown> = {}) => ({ name: 'inserter', x: 2.5, y: 0.5, to: 'buffer-chest', to_x: 3.5, to_y: 0.5, reason: 'mall cell', ...over });

test('wire refuses a half condition, and a condition with remove', async () => {
  for (const bad of [{ item: 'iron-plate' }, { count: 50 }, { item: 'iron-plate', count: 2.5 }, { item: 'iron-plate', count: 50, remove: true }]) {
    const r = await wireTool.run(hands(), input(bad));
    assert.equal(r.ok, false);
  }
});

test('hands that may only read refuse to wire', async () => {
  const r = await wireTool.run(hands(), input({ item: 'iron-plate', count: 50 })) as { ok: boolean; refused?: boolean };
  assert.deepEqual([r.ok, r.refused], [false, true]);
});
