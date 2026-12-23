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
    loadGun: async () => ({ ok: true, loaded: 0 }), // hand-out.test.ts
    held: async (item: string) => (item === ITEM ? w.held : 0),
    inReach: async (e: any) => { w.reached++; return { ok: true, entity: { ...e, type: 'ammo-turret' } }; },
    turretAmmo: async (e: any) => { w.hovers++; const n = w.lying[index(e.position.x)]!; return n ? { name: ITEM, count: n } : null; },
    dropItems: async (e: any, _i: string, n: number) => { w.lying[index(e.position.x)]! += n; w.held -= n; return { moved: n, why: '' }; },
    clearCursor: async () => ({ ok: true }),
  });
  const run = (count = 20) => p.insertInto({ name: 'gun-turret', position: { x: 0, y: 0 } }, ITEM, count, { level: true, also: w.lying.slice(1).map((_, k) => ({ x: 3 * (k + 1), y: 0 })) });
  return { w, p, run };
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

const fullThen = async (between: (f: ReturnType<typeof world>) => unknown) => {
  const f = world([20]);
  await f.run();
  await between(f);
  f.w.lying[0] = 0; // emptied, or lost and built again
  return f;
};

test('emptied or rebuilt: after a few seconds, or a turret picked up or placed, it is opened and gets magazines', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const later = await fullThen(() => t.mock.timers.tick(4000));
  assert.equal((await later.run()).moved, 20);
  for (const act of [(p: any) => p.mine({ name: 'gun-turret', position: { x: 0, y: 0 } }), (p: any) => p.place('gun-turret', { x: 0, y: 0 })]) {
    const f = await fullThen((f) => act(f.p).catch(() => {}));
    assert.equal((await f.run()).moved, 20);
  }
});

test('a turret seen full is opened when an enemy is near', async () => {
  const f = await fullThen((f) => { f.p.bridge = { raw: async () => ({ ok: true, result: JSON.stringify({ close: 2 }) }) }; });
  assert.equal((await f.run()).turrets[0].moved, 10);
});

test('a turret with 15 piercing magazines is reported as holding 15, not 0', async () => {
  const f = world([0, 0]);
  const { turretAmmo, dropItems } = f.p;
  f.p.turretAmmo = async (e: any) => (e.position.x ? turretAmmo(e) : { name: 'piercing-rounds-magazine', count: 15 });
  f.p.dropItems = async (e: any, i: string, n: number) => (e.position.x ? dropItems(e, i, n) : { moved: 0, why: '' });
  const r = await f.run();
  assert.equal(r.turrets[0].holds, 15);
});
