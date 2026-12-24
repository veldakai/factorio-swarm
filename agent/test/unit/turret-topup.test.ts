// insert_into on a gun turret with a few magazines of a better kind (turret-topup.ts), through the real Player class with a pretended game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insertInto, type ToolResult } from '../../src/tools.ts';
import { Player } from '../../../rig/src/player.ts';

const F = 'firearm-magazine', P = 'piercing-rounds-magazine';
type Lies = { name: string; count: number } | null;

/** inside: what the turrets at 0, 3 and 6 hold. stuck: this kind does not go in. */
function game(bag: Record<string, number>, inside: Lies[], stuck?: string) {
  const turrets = inside.map((t) => (t ? { ...t } : null)), log: string[] = [];
  const at = (e: { position: { x: number } }) => e.position.x / 3;
  let aimed = 0;
  const out = (i: number) => { const t = turrets[i]!; log.push(`out ${i}`); bag[t.name] = (bag[t.name] ?? 0) + t.count; turrets[i] = null; };
  const p = Object.assign(Object.create(Player.prototype), {
    name: 'a1', bridge: { raw: async () => ({ ok: true, result: JSON.stringify({ close: 0 }) }) }, looks: { changed() {} },
    have: async (n: string) => bag[n] ?? 0, held: async (n: string) => bag[n] ?? 0, loadGun: async () => ({ ok: true, loaded: 0 }),
    self: async () => ({ position: { x: 0, y: 3 }, inventory: Object.entries(bag).map(([name, count]) => ({ name, count })), ammo: [] }),
    carried: async () => Object.entries(bag).map(([name, count]) => ({ name, count })), ammoSlots: async () => [],
    inReach: async (e: object) => ({ ok: true, entity: { ...e, type: 'ammo-turret' } }),
    turretAmmo: async (e: { position: { x: number } }) => { const t = turrets[at(e)]; return t ? { ...t } : null; },
    emptyTurret: async (e: { position: { x: number } }) => { out(at(e)); return { ok: true }; },
    select: async (e: { position: { x: number } }) => { aimed = at(e); return { ok: true, at: e.position, screen: e.position }; }, aim: async () => ({ ok: true, screen: { x: 0, y: 0 } }),
    ctrlClick: async () => out(aimed),
    dropItems: async (e: { position: { x: number } }, item: string, n: number) => {
      const i = at(e), t = turrets[i];
      if ((t && t.name !== item) || item === stuck) return { moved: 0, why: 'it did not go in' };
      turrets[i] = { name: item, count: (t?.count ?? 0) + n };
      bag[item]! -= n;
      return { moved: n, why: '' };
    },
    clearCursor: async () => ({ ok: true }), releaseAll: async () => {}, emptyHand: async () => {}, closeGui: async () => ({ ok: true }),
  });
  const run = (item = F, also: string[] = []) => insertInto.run(p, { name: 'gun-turret', x: 0, y: 0, item, count: 10, also }) as Promise<ToolResult & { note?: string; missing?: unknown }>;
  return { bag, turrets, log, run };
}

test('three piercing magazines left and plain ones carried: they come out and ten plain ones go in', async () => {
  const g = game({ [F]: 50 }, [{ name: P, count: 3 }]);
  const r = await g.run();
  assert.deepEqual([r.ok, r.moved, g.turrets[0], g.bag], [true, 10, { name: F, count: 10 }, { [F]: 40, [P]: 3 }]);
  assert.match(r.note!, /held only 3 piercing-rounds-magazine: they came out to you and 10 firearm-magazine went in/);
});

test('piercing ones carried, few or many: they are added to the piercing ones', async () => {
  for (const [lie, carried, holds] of [[4, 3, 7], [1, 6, 7], [1, 12, 10]] as const) {
    const g = game({ [F]: 50, [P]: carried }, [{ name: P, count: lie }]);
    const r = await g.run();
    assert.deepEqual([r.ok, r.moved, g.turrets[0], g.bag[F], g.log], [true, holds - lie, { name: P, count: holds }, 50, []]);
  }
});

test('with exactly 5 it is left alone as before, with 4 it is filled', async () => {
  const five = game({ [F]: 50 }, [{ name: P, count: 5 }]);
  assert.match(String((await five.run()).reason), /left alone/);
  assert.deepEqual([five.turrets[0], five.log], [{ name: P, count: 5 }, []]);
  const four = game({ [F]: 50 }, [{ name: P, count: 4 }]);
  await four.run();
  assert.deepEqual(four.turrets[0], { name: F, count: 10 });
});

test('no more plain ones carried than lie in it: it keeps them, and the answer says how many are left and what is missing', async () => {
  const g = game({ [F]: 3 }, [{ name: P, count: 3 }]);
  const r = await g.run();
  assert.deepEqual([r.ok, g.turrets[0], g.log], [false, { name: P, count: 3 }, []]);
  assert.match(String(r.reason), /has only 3 piercing-rounds-magazine left .* bring piercing-rounds-magazine/);
  assert.deepEqual(r.missing, { 'the gun turret at 0, 0': { [P]: 7 } });
});

test('of three turrets only the nearly empty piercing one is changed', async () => {
  const g = game({ [F]: 50 }, [{ name: F, count: 2 }, { name: P, count: 3 }, { name: P, count: 9 }]);
  const r = await g.run(F, ['3,0', '6,0']);
  assert.deepEqual([r.ok, g.turrets], [true, [{ name: F, count: 10 }, { name: F, count: 10 }, { name: P, count: 9 }]]);
  assert.deepEqual((r.turrets as { moved: number }[]).map((t) => t.moved), [8, 10, 0]);
});

test('plain ones that do not go in: the old ones are put back', async () => {
  const g = game({ [F]: 50 }, [{ name: P, count: 3 }], F);
  await g.run();
  assert.deepEqual(g.turrets[0], { name: P, count: 3 });
});
