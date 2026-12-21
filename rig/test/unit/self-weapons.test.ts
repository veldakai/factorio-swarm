// Unit: the self sense reads the weapon row (guns) and the ammunition row (ammo) apart from the bag, and defaults both for an old client reply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { self } from '../../src/senses.ts';

/** A bridge whose lua query answers the given self reply as JSON. */
const bridge = (reply: Record<string, unknown>) => ({ raw: async () => ({ ok: true, result: JSON.stringify(reply) }), close() {} }) as any;
const base = { name: 't', position: { x: 0, y: 0 }, tick: 1, health: 250, crafting: [] };

test('guns and ammo come through as read, apart from the bag: no double count', async () => {
  const s = await self(bridge({ ...base, inventory: [{ name: 'iron-plate', count: 3 }], guns: [{ name: 'pistol', count: 1 }], ammo: [{ name: 'firearm-magazine', count: 12 }] }), 't');
  assert.deepEqual(s.guns, [{ name: 'pistol', count: 1 }]);
  assert.deepEqual(s.ammo, [{ name: 'firearm-magazine', count: 12 }]);
  assert.deepEqual(s.inventory, [{ name: 'iron-plate', count: 3 }]);
  const all = [...s.inventory, ...s.guns, ...s.ammo].filter((i) => i.name === 'firearm-magazine');
  assert.equal(all.reduce((n, i) => n + i.count, 0), 12, 'the magazines are counted once');
});

test('an old client reply without guns and ammo gives empty lists', async () => {
  const s = await self(bridge({ ...base, inventory: [{ name: 'iron-plate', count: 3 }] }), 't');
  assert.deepEqual([s.guns, s.ammo], [[], []]);
  assert.deepEqual(s.inventory, [{ name: 'iron-plate', count: 3 }]);
});

test('an empty Lua table (an object, not a list) also gives empty lists', async () => {
  const s = await self(bridge({ ...base, inventory: {}, guns: {}, ammo: {} }), 't');
  assert.deepEqual([s.inventory, s.guns, s.ammo], [[], [], []]);
});
