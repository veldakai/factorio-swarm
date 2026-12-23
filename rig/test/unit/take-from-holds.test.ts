// take_from of an item a thing does not hold says what it does hold (the window was open).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';

test('a refused take_from lists what the thing holds, at most six kinds', async () => {
  const stack = (name: string, count: number) => ({ name, count, slot: 1 });
  const names = ['coal', 'iron-plate', 'copper-plate', 'stone', 'wood', 'iron-ore', 'copper-ore'];
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    clearCursor: async () => ({ ok: true }), emptyHand: async () => {}, closeGui: async () => ({ ok: true }),
    openEntity: async () => ({ ok: true, opened: { inventories: { contents: { items: [stack('coal', 5), ...names.map((n, i) => stack(n, 100 - i))] } } } }),
  });
  const r = await p.takeCount({ name: 'wooden-chest', position: { x: 0, y: 0 } }, 'gear', 5, false);
  assert.equal(r.reason, 'item not in the entity: it holds 105 coal, 99 iron-plate, 98 copper-plate, 97 stone, 96 wood, 95 iron-ore and 1 more kinds');
});
