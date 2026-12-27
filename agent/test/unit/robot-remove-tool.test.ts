// The robot_remove tool: its rows and the question it asks the team before a thing is marked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeRows, robotRemoveTool } from '../../src/robot-remove-tool.ts';
import type { robotRemove } from '../../../rig/src/routines/robot-remove.ts';

test('rows: an inserter is turned by carries, a plain removal needs none', () => {
  assert.deepEqual(removeRows([{ name: 'inserter', x: 1, y: 2 }]), { rows: [{ name: 'inserter', x: 1, y: 2 }] });
  const turned = removeRows([{ name: 'inserter', x: 1, y: 2, carries: 'east' }]);
  assert.ok('rows' in turned && turned.rows[0]!.direction === 'west', JSON.stringify(turned));
  assert.ok('reason' in removeRows([]));
  assert.ok('reason' in removeRows([{ name: 'inserter', x: 1 }]));
});

test('the team refuses through the hands: the routine gets the words; the reason is required', async () => {
  let said: string | undefined;
  const remove = (async (_h: unknown, o: Parameters<typeof robotRemove>[1]) => { said = (await o.may!({ name: 'assembling-machine-2', position: { x: 0, y: 0 } })).reason; return { ok: true }; }) as typeof robotRemove;
  const tool = robotRemoveTool(undefined, remove);
  assert.ok(tool.input_schema.required.includes('reason'));
  const h = { removal: async () => ({ reason: 'claimed by kit' }), looks: { changed() {}, memory: { invalidate() {}, keys: () => [] } } };
  await tool.run(h as never, { entities: [{ name: 'assembling-machine-2', x: 0, y: 0 }], dry_run: false, reason: 'wrong way' });
  assert.equal(said, 'claimed by kit');
});
