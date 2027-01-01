import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFreshnessTool, setSpoilPriorityTool } from '../../src/spoil-tool.ts';
import { effectOf } from '../../src/board-tools.ts';
import type { Hands } from '../../src/tools.ts';

test('check_freshness is a read, set_spoil_priority is not', () => {
  assert.equal(effectOf(checkFreshnessTool), 'read');
  assert.notEqual(effectOf(setSpoilPriorityTool), 'read');
});

for (const name of ['transport-belt', 'underground-belt', 'splitter']) {
  test(`a ${name} off screen: the map is closed, not opened, and "off screen" is said so that walkingFirst walks`, async () => {
    const done: string[] = [];
    const h = {
      closeMap: async () => { done.push('closeMap'); return { ok: true }; },
      closeGui: async () => ({ ok: true }),
      hover: async () => { done.push('hover'); return { ok: false, reason: 'off screen' }; },
      until: async (read: () => Promise<unknown>) => ({ held: true, value: await read() }),
      looks: { changed: () => {}, map: async () => { throw new Error('the map must not be opened'); } },
    };
    const r = await checkFreshnessTool.run(h as unknown as Hands, { name, x: 100, y: 5 }, undefined as never);
    assert.deepEqual(r, { ok: false, reason: 'off screen' });
    assert.deepEqual(done, ['closeMap', 'hover']);
  });
}
