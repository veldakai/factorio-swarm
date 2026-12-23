// insert_into on a gun turret: count is the level to reach, not what is added.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';

const ITEM = 'firearm-magazine';

function world(lying: number[]) {
  const w = { held: 100, lying, hovers: 0, reached: 0 };
  const p: any = Object.create(Player.prototype);
  const index = (x: number) => x / 3;
  Object.assign(p, {
    name: 'a1',
    bridge: { raw: async () => ({ ok: true, result: JSON.stringify({ close: 0 }) }) },
    have: async () => w.held,
    held: async (item: string) => (item === ITEM ? w.held : 0),
    inReach: async (e: any) => { w.reached++; return { ok: true, entity: { ...e, type: 'ammo-turret' } }; },
    turretAmmo: async (e: any) => { w.hovers++; const n = w.lying[index(e.position.x)]!; return n ? { name: ITEM, count: n } : null; },
    dropItems: async (e: any, _i: string, n: number) => { w.lying[index(e.position.x)]! += n; w.held -= n; return { moved: n, why: '' }; },
    clearCursor: async () => ({ ok: true }),
  });
  const run = (count = 20) => p.insertInto({ name: 'gun-turret', position: { x: 0, y: 0 } }, ITEM, count, { level: true, also: w.lying.slice(1).map((_, k) => ({ x: 3 * (k + 1), y: 0 })) });
  return { w, run };
}

test('a turret with 15 of 20 gets 5, and the answer says what it holds and what was given', async () => {
  const f = world([15]);
  const r = await f.run();
  assert.deepEqual([r.ok, r.moved, r.requested, f.w.held, f.w.lying], [true, 5, 5, 95, [20]]);
  assert.deepEqual(r.turrets, [{ x: 0, y: 0, moved: 5, holds: 20 }]);
});

test('a full turret gets nothing; seen a moment ago it costs no walk and is not opened again', async () => {
  const f = world([20]);
  const r = await f.run();
  assert.deepEqual([r.ok, r.moved, f.w.held], [true, 0, 100]);
  assert.match(r.why, /holds 20 or more already/);
  const before = [f.w.reached, f.w.hovers];
  const again = await f.run();
  assert.deepEqual([again.ok, again.moved, again.turrets[0].holds, f.w.reached, f.w.hovers], [true, 0, 20, ...before]);
});

test('several turrets: each is brought to the level; exactly the level counts as full', async () => {
  const f = world([20, 3, 0]);
  const r = await f.run();
  assert.deepEqual([r.moved, r.requested, f.w.lying], [37, 37, [20, 20, 20]]);
  assert.deepEqual(r.turrets.map((t: any) => t.moved), [0, 17, 20]);
});
