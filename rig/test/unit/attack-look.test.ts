// Unit: one look at an attacked place on the map: what counts as an enemy there, a weak turret, and ground out of sight; the map is closed again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LISTED_TURRETS, lookAtAttack, NEAR_TILES, WEAK_BELOW, weakTurrets, type AttackLookHands } from '../../src/attack-look.ts';
import type { Combat } from '../../src/combat.ts';

const PLACE = { x: 100, y: 50 };
const biters = (count: number, x = PLACE.x, name = 'small-biter', kind = 'unit') => ({ name, kind, count, nearest: { x, y: PLACE.y }, distance: 0 });
function hands(seen: Partial<Combat>, o: { ok?: boolean; fail?: boolean } = {}) {
  const did: string[] = [];
  const h = {
    looks: {
      map: async (a: { left_top: { x: number }; right_bottom: { x: number } }) => { did.push(`map ${(a.left_top.x + a.right_bottom.x) / 2}`); return { ok: o.ok ?? true }; },
      combat: async () => { did.push('read'); if (o.fail) throw new Error('gone'); return { tick: 7, enemies: [], turrets: [], alerts: [], sight: true, ...seen }; },
    },
    closeMap: async () => { did.push('close'); },
  } as unknown as AttackLookHands;
  return { h, did };
}

test('the map is opened at the place, read and closed; no enemy in sight is said as such', async () => {
  const { h, did } = hands({});
  assert.deepEqual(await lookAtAttack(h, PLACE), { enemies: 0, worth: 0, loaded: [], weak: [], listed: [], full: false, sight: true, tick: 7 });
  assert.deepEqual(did, ['map 100', 'read', 'close']);
});

test('ground out of sight says nothing, unless an enemy is seen there; a map that does not open says nothing', async () => {
  assert.equal(await lookAtAttack(hands({ sight: false }).h, PLACE), undefined);
  assert.equal(await lookAtAttack(hands({ sight: undefined }).h, PLACE), undefined);
  const part = (await lookAtAttack(hands({ sight: false, enemies: [biters(2)] }).h, PLACE))!;
  assert.deepEqual([part.enemies, part.sight, part.tick], [2, false, 7]);
  const { h, did } = hands({}, { ok: false });
  assert.equal(await lookAtAttack(h, PLACE), undefined);
  assert.equal(did.at(-1), 'close');
});

test('the map is closed also when the read fails', async () => {
  const { h, did } = hands({}, { fail: true });
  await assert.rejects(lookAtAttack(h, PLACE), /gone/);
  assert.equal(did.at(-1), 'close');
});

test('enemies that move within NEAR_TILES count, nests do not; larger ones are worth more', async () => {
  const seen = (await lookAtAttack(hands({ enemies: [biters(3, PLACE.x + NEAR_TILES), biters(5, PLACE.x + NEAR_TILES + 1), biters(1, PLACE.x, 'biter-spawner', 'unit-spawner')] }).h, PLACE))!;
  assert.equal(seen.enemies, 3);
  const big = (await lookAtAttack(hands({ enemies: [biters(3, PLACE.x, 'big-biter')] }).h, PLACE))!;
  assert.ok(big.worth > big.enemies);
});

test('the look tells every turret the map listed, also one far from the place, and whether the list was full', async () => {
  const many = Array.from({ length: LISTED_TURRETS }, (_, i) => ({ x: PLACE.x + NEAR_TILES + 1 + i, y: PLACE.y, loaded: true, health: 1 }));
  const all = (await lookAtAttack(hands({ turrets: many }).h, PLACE))!, less = (await lookAtAttack(hands({ turrets: many.slice(1) }).h, PLACE))!;
  assert.deepEqual([all.loaded.length, all.listed!.length, all.full, less.listed!.length, less.full], [0, LISTED_TURRETS, true, LISTED_TURRETS - 1, false]);
});

test('a turret is weak below WEAK_BELOW of its health or with the icon of an empty one, and is no loaded one then', async () => {
  const turrets = [{ x: 100, y: 50, loaded: true, health: WEAK_BELOW }, { x: 104, y: 50, loaded: true, health: WEAK_BELOW - 0.01 }, { x: 108, y: 50, loaded: false, empty: true, health: 1 }, { x: 100 + NEAR_TILES + 1, y: 50, loaded: true, health: 0.1 }];
  assert.deepEqual(weakTurrets({ turrets }).map((t) => t.x), [104, 108, 141]);
  const seen = (await lookAtAttack(hands({ turrets }).h, PLACE))!;
  assert.deepEqual([seen.loaded.map((t) => t.x), seen.weak.map((t) => t.x)], [[100], [104, 108]]);
});
