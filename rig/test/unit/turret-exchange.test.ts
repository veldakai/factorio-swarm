// insertInto on a gun turret that holds another kind of magazine: better ones change the old out, a turret is never left empty.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';
import { Cancelled } from '../../src/cancel.ts';
import { MOUSE } from '../../src/keys.ts';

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
    loadGun: async () => ({ ok: true, loaded: 0 }), // hand-out.test.ts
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
  assert.match(r.why, /30 firearm-magazine came out to you/);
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

test('asked: a refill with plain ones stays plain, whatever is carried', async () => {
  const f = fake({ [F]: 30, [P]: 200 });
  const r = await f.p.insertInto({ name: 'gun-turret', position: spots[0] }, F, 20, { asked: true });
  assert.deepEqual([r.ok, f.turrets[0], f.bag[P]], [true, { name: F, count: 30 }, 200]);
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

test('an unreadable hover after the Ctrl+click: the emptied turret is still filled', async () => {
  const f = fake({ [P]: 20 }, [[F, 10]]);
  const read = f.p.turretAmmo;
  let clicked = false;
  Object.assign(f.p, {
    emptyTurret: (Player.prototype as any).emptyTurret,
    closeGui: async () => ({ ok: true }), select: async () => ({ ok: true, at: spots[0], screen: spots[0] }),
    aim: async () => ({ ok: true, screen: spots[0] }),
    ctrlClick: async () => { clicked = true; f.turrets[0] = null; f.bag[F] = 10; },
    turretAmmo: async (e: any) => (clicked ? undefined : read(e)),
  });
  const r = await f.run(P, 10, 1);
  assert.deepEqual([r.ok, f.turrets[0]], [true, { name: P, count: 10 }]);
});

test('the hover still shows the old kind: the turret keeps it', async () => {
  const f = fake({ [P]: 20 }, [[F, 10]]);
  Object.assign(f.p, {
    emptyTurret: (Player.prototype as any).emptyTurret, select: async () => ({ ok: true, at: spots[0], screen: spots[0] }),
    aim: async () => ({ ok: true, screen: spots[0] }), ctrlClick: async () => {},
  });
  const r = await f.run(P, 10, 1);
  assert.match(r.reason, /did not come out/);
  assert.deepEqual([f.turrets[0], f.log], [{ name: F, count: 10 }, []]);
});

test('fewer than 3 piercing and only plain carried: changed to plain; exactly 3 is kept', async () => {
  const low = fake({ [F]: 20 }, [[P, 2]]);
  const r = await low.run(F, 10, 1);
  assert.deepEqual([r.ok, low.turrets[0], low.bag[P]], [true, { name: F, count: 10 }, 2]);
  const row = fake({ [F]: 40 }, [[P, 2], [P, 2], [P, 2]]);
  await row.run(F, 10);
  assert.deepEqual([row.turrets.map((t) => t?.name), row.bag[P]], [[F, F, F], 6]);
  const three = fake({ [F]: 20 }, [[P, 3]]);
  assert.match((await three.run(F, 10, 1)).reason, /left alone/);
});

test('a plain row with only plain carried is not hovered', async () => {
  const f = fake({ [F]: 60 });
  let hovers = 0;
  const read = f.p.turretAmmo;
  f.p.turretAmmo = async (e: any) => { hovers++; return read(e); };
  const r = await f.run(F, 20);
  assert.deepEqual([r.moved, hovers], [60, 0]);
});

test('take_from a turret: all by Ctrl+click, half by Ctrl+right click, less than half is refused', async () => {
  for (const [count, button, got] of [[undefined, 0, 9], [4, 1, 4], [3, -1, 0]] as const) {
    const f = fake({}, [[P, 9]]);
    let used = -1;
    Object.assign(f.p, {
      self: async () => ({ inventory: [] }), have: async (n: string) => f.bag[n] ?? 0,
      select: async () => ({ ok: true, at: spots[0], screen: spots[0] }), aim: async () => ({ ok: true, screen: spots[0] }),
      ctrlClick: async (_: any, b: number) => { used = b === MOUSE.right ? 1 : 0; f.bag[P] = used ? 4 : 9; },
    });
    const r = await f.p.takeFrom({ name: 'gun-turret', position: spots[0] }, P, count ? { count } : {});
    assert.equal(used, button);
    if (got) assert.deepEqual(r.taken, { [P]: got });
    else assert.match(r.reason, /all 9 or half \(4\)/);
  }
});

test('without a count a turret with another kind is exchanged too', async () => {
  const f = fake({ [P]: 12 }, [[F, 8]]);
  const r = await f.p.insertInto({ name: 'gun-turret', position: spots[0] }, P);
  assert.deepEqual([r.ok, r.requested, f.turrets[0]], [true, null, { name: P, count: 12 }]);
});
