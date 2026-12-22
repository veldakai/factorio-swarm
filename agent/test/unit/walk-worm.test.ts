// Unit: walk_to warns when the place lies in the reach of a worm this player has seen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { noteWorms } from '../../../rig/src/refuge.ts';
import { walkTo, type Hands } from '../../src/tools.ts';

test('walk_to into a known reach warns, outside it does not', async () => {
  const bridge = {};
  noteWorms(bridge, [{ x: 100, y: 0, name: 'small-worm-turret' }]);
  const h = { looks: { p: { bridge } }, walkTo: async () => ({ ok: true }) } as unknown as Hands;
  assert.match(String((await walkTo.run(h, { x: 80, y: 0 }) as { warning?: string }).warning), /small-worm at 100, 0 reaches 25/);
  assert.equal((await walkTo.run(h, { x: 70, y: 0 }) as { warning?: string }).warning, undefined);
});
