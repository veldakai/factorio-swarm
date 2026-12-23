// insertInto on a gun turret that holds another kind of magazine: better ones change the old out, a turret is never left empty.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';
import { Cancelled } from '../../src/cancel.ts';

const F = 'firearm-magazine', P = 'piercing-rounds-magazine';
const spots = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 6, y: 0 }];

function fake(bag: Record<string, number>, inside: [string, number][] = [[F, 10], [F, 10], [F, 10]]) {
  const turrets = inside.map(([name, count]) => (count ? { name, count } : null));
  const log: string[] = [];
  const at = (e: any) => spots.findIndex((s) => s.x === e.position.x);
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    name: 'a1',
    bridge: { raw: async () => ({ ok: true, result: JSON.stringify({ close: 0 }) }) },
    have: async (n: string) => bag[n] ?? 0,
    held: async (n: string) => bag[n] ?? 0,
    inReach: async (e: any) => ({ ok: true, entity: { ...e, type: 'ammo-turret' } }),
    turretAmmo: async (e: any) => { const t = turrets[at(e)]; return t ? { ...t } : null; },
    emptyTurret: async (e: any) => { const i = at(e), t = turrets[i]!; log.push(`out ${i}`); bag[t.name] = (bag[t.name] ?? 0) + t.count; turrets[i] = null; return { ok: true }; },
    dropItems: async (e: any, item: string, n: number) => {
      const i = at(e), t = turrets[i];
      if (t && t.name !== item) return { moved: 0, why: 'other kind in it' };
      log.push(`in ${i} ${n} ${item}`);
      turrets[i] = { name: item, count: (t?.count ?? 0) + n };
      bag[item] -= n;
      return { moved: n, why: '' };
    },
    clearCursor: async () => ({ ok: true }),
    releaseAll: async () => {}, emptyHand: async () => {}, closeGui: async () => ({ ok: true }),
  });
  const run = (item: string, count = 20, n = 3) => p.insertInto({ name: 'gun-turret', position: spots[0] }, item, count, { also: spots.slice(1, n) });
  return { p, bag, turrets, log, run };
}

test('a row with plain magazines and 60 piercing: all hold 20 piercing, the plain ones are in the bag', async () => {
  const f = fake({ [P]: 60 });
  const r = await f.run(P);
  assert.deepEqual(f.turrets, [{ name: P, count: 20 }, { name: P, count: 20 }, { name: P, count: 20 }]);
  assert.deepEqual([r.ok, r.moved, f.bag, r.came_back], [true, 60, { [P]: 0, [F]: 30 }, { [F]: 30 }]);
  assert.match(r.why, /30 firearm-magazine came out into your bag/);
  assert.deepEqual(f.log.slice(0, 2), ['out 0', `in 0 10 ${P}`]);
});

test('a worse kind asked for leaves the turret alone and says so', async () => {
  const f = fake({ [F]: 50 }, [[P, 5]]);
  const r = await f.run(F, 10, 1);
  assert.deepEqual([r.ok, f.log, f.turrets[0]], [false, [], { name: P, count: 5 }]);
  assert.match(r.reason, /holds piercing-rounds-magazine.*left alone/);
});

test('fewer than 5 of the better kind: not started; exactly 5 is', async () => {
  const few = fake({ [P]: 4 });
  assert.match((await few.run(P, 10, 1)).reason, /only 4/);
  assert.deepEqual(few.log, []);
  const five = fake({ [P]: 5 });
  assert.equal((await five.run(P, 10, 1)).moved, 5);
  assert.deepEqual(five.turrets[0], { name: P, count: 5 });
});

test('a refill with plain ones changes to piercing when 20 are carried, not with 19', async () => {
  const many = fake({ [F]: 30, [P]: 20 });
  const r = await many.run(F, 20, 1);
  assert.deepEqual(many.turrets[0], { name: P, count: 20 });
  assert.match(r.why, /went in instead of firearm-magazine/);
  const few = fake({ [F]: 30, [P]: 19 });
  await few.run(F, 20, 1);
  assert.deepEqual(few.turrets[0], { name: F, count: 30 });
});

test('stopped between out and in: the turret in hand is filled before the call ends', async () => {
  const f = fake({ [P]: 60 });
  const drop = f.p.dropItems;
  let stopped = false;
  f.p.dropItems = async (...a: any[]) => { if (!stopped) { stopped = true; throw new Cancelled('chat'); } return drop(...a); };
  const r = await f.run(P);
  assert.deepEqual([r.ok, r.interrupted, r.moved, r.came_back], [false, 'chat', 10, { [F]: 10 }]);
  assert.deepEqual(f.turrets, [{ name: P, count: 10 }, { name: F, count: 10 }, { name: F, count: 10 }]);
});

test('the new ones do not go in: the old ones go back', async () => {
  const f = fake({ [P]: 20 });
  const drop = f.p.dropItems;
  f.p.dropItems = async (e: any, item: string, n: number) => (item === P ? { moved: 0, why: 'no' } : drop(e, item, n));
  const r = await f.run(P, 10, 1);
  assert.equal(r.ok, false);
  assert.deepEqual([f.turrets[0], f.bag[F]], [{ name: F, count: 10 }, 0]);
});

test('without a count a turret with another kind is exchanged too', async () => {
  const f = fake({ [P]: 12 }, [[F, 8]]);
  const r = await f.p.insertInto({ name: 'gun-turret', position: spots[0] }, P);
  assert.deepEqual([r.ok, r.requested, f.turrets[0]], [true, null, { name: P, count: 12 }]);
});
