// insertInto on turrets: 10 each first, the rest only with no enemy within 40 tiles on screen; never more than asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';

const spots = [{ x: 0, y: 0 }, { x: 3, y: 0 }];

function fake(enemy: number | 'unreadable', held = 100) {
  const w = { held, at: 0, got: [0, 0] };
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    name: 'a1',
    bridge: { raw: async () => { if (enemy === 'unreadable') throw new Error('dead'); return { ok: true, result: JSON.stringify({ close: enemy }) }; } },
    have: async () => w.held,
    held: async () => w.held,
    inReach: async (e: any) => ({ ok: true, entity: { ...e, type: 'ammo-turret' } }),
    dropItems: async (e: any, _item: string, n: number) => { w.got[spots.findIndex((s) => s.x === e.position.x)] += n; w.held -= n; return { moved: n, why: '' }; },
    clearCursor: async () => ({ ok: true }),
  });
  return { w, run: () => p.insertInto({ name: 'gun-turret', position: spots[0] }, 'firearm-magazine', 25, { also: [spots[1]] }) };
}

test('every turret gets the count when no enemy is near', async () => {
  const f = fake(0);
  const r = await f.run();
  assert.deepEqual([r.ok, r.moved, r.requested, f.w.got], [true, 50, 50, [25, 25]]);
});

test('an enemy within 40 tiles, or a screen that cannot be read: 10 each and it says so', async () => {
  for (const enemy of [1, 'unreadable'] as const) {
    const f = fake(enemy);
    const r = await f.run();
    assert.deepEqual([r.moved, f.w.got], [20, [10, 10]]);
    assert.match(r.why, /only the first 10/);
  }
});

test('too few magazines: the first turret is not given more before the second has any', async () => {
  const f = fake(0, 14);
  assert.equal((await f.run()).moved, 14);
  assert.deepEqual(f.w.got, [10, 4]);
});
