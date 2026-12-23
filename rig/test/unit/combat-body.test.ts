// The combat sense reads round the body: in a remote view the player's own position and surface are those of the view.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readCombat } from '../../src/combat.ts';
import type { Bridge } from '../../src/bridge.ts';

test('the combat sense asks for the body\'s place and surface, never the view\'s', async () => {
  let lua = '';
  const b = { raw: async (r: { code?: string }) => { lua = r.code ?? ''; return { ok: true, result: JSON.stringify({ tick: 1, position: { x: 3, y: 4 }, maxHealth: 250 }) }; } };
  const c = await readCombat(b as unknown as Bridge, 'a');
  assert.deepEqual(c.position, { x: 3, y: 4 });
  assert.match(lua, /P\.physical_surface, P\.physical_position/);
  assert.doesNotMatch(lua, /\b[Pq]\.(position|surface)\b/);
});
