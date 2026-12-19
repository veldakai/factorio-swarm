// Unit: pure logic of machines.ts (slot geometry, totals).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slotPoint, totals, allItems, type Opened } from '../../src/machines.ts';

const K = '1280x720@1.25';
test('slotPoint: chest rows and furnace roles', () => {
  assert.deepEqual(slotPoint(K, 'wooden-chest', 'contents', 1), { x: 663.5, y: 358.5 });
  assert.deepEqual(slotPoint(K, 'wooden-chest', 'contents', 11), { x: 663.5, y: 383.5 });
  assert.deepEqual(slotPoint(K, 'iron-chest', 'contents', 32), { x: 688.5, y: 433.5 });
  assert.deepEqual(slotPoint(K, 'stone-furnace', 'output', 1), { x: 888.5, y: 383.5 });
  assert.deepEqual(slotPoint(K, 'stone-furnace', 'fuel', 1), { x: 663.5, y: 421.5 });
});
test('slotPoint: unknown layout is null, never a guess', () => {
  assert.equal(slotPoint('800x600@1', 'iron-chest', 'contents', 1), null);
  assert.equal(slotPoint(K, 'assembling-machine-1', 'input', 1), null);
  assert.deepEqual(slotPoint(K, 'burner-mining-drill', 'fuel', 1), { x: 663.5, y: 391.5 });
  assert.deepEqual(slotPoint(K, 'lab', 'input', 11), { x: 663.5, y: 411.5 });
  assert.equal(slotPoint(K, 'iron-chest', 'fuel', 1), null);
  assert.equal(slotPoint(K, 'iron-chest', 'contents', 0), null);
});
test('totals and allItems', () => {
  const o = { inventories: {
    contents: { size: 16, items: [{ slot: 1, name: 'coal', count: 5 }, { slot: 4, name: 'coal', count: 2 }] },
    trash: { size: 1, items: [{ slot: 1, name: 'stone', count: 9 }] },
  } } as unknown as Opened;
  assert.deepEqual(totals(o.inventories.contents), { coal: 7 });
  assert.deepEqual(totals(undefined), {});
  assert.deepEqual(allItems(o), [{ name: 'coal', count: 7 }]);
});
