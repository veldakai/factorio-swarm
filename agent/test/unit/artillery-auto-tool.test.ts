// artillery_auto as a model calls it: arguments reach the routine, a dry run changes nothing and is no work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artilleryAutoTool } from '../../src/artillery-auto-tool.ts';
import { madeAChange } from '../../src/team.ts';
import { validateInput } from '../../src/tools.ts';
import type { Message } from '../../src/model.ts';

const hands = { looks: { changed: () => {} } } as any;

test('on reaches the routine, a dry run only looks, a wrong value changes nothing', async () => {
  const got: unknown[] = [];
  const t = artilleryAutoTool((async (_h: unknown, o: unknown) => { got.push(o); return { ok: true }; }) as never);
  assert.equal(validateInput(t.input_schema, { x: 1, y: 2, on: false }), null);
  await t.run(hands, { x: 1, y: 2, on: false }, {} as never);
  await t.run(hands, { x: 1, y: 2, on: true, dry_run: true }, {} as never);
  assert.deepEqual((got as { at: unknown; on: unknown; nests: unknown }[]).map((o) => [o.at, o.on, typeof o.nests]), [[{ x: 1, y: 2 }, false, 'function'], [{ x: 1, y: 2 }, undefined, 'function']]);
  assert.match((await t.run(hands, { x: 1, y: 2, on: 'maybe' }, {} as never) as any).reason, /nothing was changed/);
  assert.equal(got.length, 2);
});

test('artillery_auto is a changing tool; its dry run is not', () => {
  const turn = (input: Record<string, unknown>): Message[] => [
    { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'artillery_auto', input }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: '{"ok":true}' }] },
  ] as Message[];
  assert.equal(madeAChange(turn({ x: 1, y: 2, on: false })), true);
  assert.equal(madeAChange(turn({ x: 1, y: 2, on: false, dry_run: true })), false);
});
