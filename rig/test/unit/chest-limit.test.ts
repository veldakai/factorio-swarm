// limitChest against a fake chest window whose red X behaves as measured on 2.1.25.
import test from 'node:test';
import assert from 'node:assert/strict';
import { limitChest, type LimitHands } from '../../src/chest-limit.ts';

const SIZE = 16;
/** The window: a table of slot cells with the X as its last cell (window pixels, pxPerPt 1). */
const widgets = [['19InventoryWithBarGui', 0, 0, 300, 100, 1, 0, -1], ['N4agui5TableE', 0, 0, 300, 100, 2, 0, 0],
  ...Array.from({ length: SIZE }, (_, i) => ['16InventoryGuiSlot', i * 10, 0, 10, 10, 3, i, 1]), ['10IconButton', SIZE * 10, 0, 10, 10, 3, SIZE, 1]];

function fake(o: { limit?: number; deaf?: boolean; throwOnClick?: number } = {}) {
  let limit = o.limit, armed = false, cursor: unknown = null, open = false, clicks: number[] = [];
  const window = () => ({ name: 'wooden-chest', type: 'container', position: { x: 1.5, y: 2.5 }, limit, inventories: { contents: { size: SIZE, items: [{ slot: 1, name: 'iron-plate', count: 100 }, { slot: 2, name: 'iron-plate', count: 50 }] } } });
  const h = {
    window: { pxPerPt: 1 },
    bridge: { raw: async () => ({ ok: true, widgets }) },
    closeGui: async () => { open = false; armed = false; return { ok: true }; },
    openEntity: async () => { open = true; return { ok: true, opened: window() }; },
    opened: async () => (open ? window() : null),
    self: async () => ({ cursor }),
    until: async (read: () => Promise<unknown>, pred: (v: any) => boolean) => { const value = await read(); return { held: pred(value), value }; },
    click: async (p: { x: number }) => {
      const cell = Math.floor(p.x / 10);
      clicks.push(cell);
      if (clicks.length === o.throwOnClick) throw new Error('the character died');
      if (cell === SIZE) { if (limit !== undefined) limit = undefined; else armed = !o.deaf; }
      else if (armed) { limit = cell; armed = false; }
      else cursor = cursor ? null : { name: 'iron-plate' };
    },
  };
  return { h: h as unknown as LimitHands, clicks, state: () => ({ limit, open, cursor }) };
}
const chest = { name: 'wooden-chest', position: { x: 1.5, y: 2.5 } };

test('sets a limit, reads it back and closes the window', async () => {
  const f = fake();
  const r = await limitChest(f.h, chest, 4);
  assert.deepEqual(r, { ok: true, ...chest, open_slots: 4, size: SIZE, limited: true, contents: [{ name: 'iron-plate', count: 150 }] });
  assert.deepEqual(f.clicks, [SIZE, 4]);
  assert.equal(f.state().open, false);
});

test('a change takes the old limit away first; the same number clicks nothing', async () => {
  const f = fake({ limit: 4 });
  assert.equal((await limitChest(f.h, chest, 4)).ok, true);
  assert.deepEqual(f.clicks, []);
  assert.equal((await limitChest(f.h, chest, 0)).ok, true);
  assert.deepEqual(f.clicks, [SIZE, SIZE, 0]);
  assert.equal(f.state().limit, 0);
});

test('"none" and the full size take the limit away; one past the size is refused', async () => {
  for (const want of ['none', SIZE] as const) {
    const f = fake({ limit: 3 });
    const r = await limitChest(f.h, chest, want);
    assert.ok(r.ok && !r.limited && r.open_slots === SIZE);
    assert.deepEqual(f.clicks, [SIZE]);
  }
  for (const bad of [SIZE + 1, -1, 1.5]) {
    const f = fake();
    assert.equal((await limitChest(f.h, chest, bad)).ok, false);
    assert.deepEqual(f.clicks, []);
    assert.equal(f.state().open, false);
  }
});

test('an X that does not arm: the picked stack goes back into its slot and the answer says so', async () => {
  const f = fake({ deaf: true });
  const r = await limitChest(f.h, chest, 1);
  assert.deepEqual(r, { ok: false, reason: 'the limit did not come out as asked', open_slots: SIZE });
  assert.deepEqual(f.clicks, [SIZE, 1, 1]);
  assert.equal(f.state().cursor, null);
});

test('an error in the middle gives a reason and leaves no window open', async () => {
  const f = fake({ limit: 4, throwOnClick: 2 });
  const r = await limitChest(f.h, chest, 2);
  assert.deepEqual(r, { ok: false, reason: 'the character died', open_slots: SIZE });
  assert.equal(f.state().open, false);
});
