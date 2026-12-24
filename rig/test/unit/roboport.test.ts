// insert_into and take_from on a roboport and a logistic chest: which slot table is which, a count goes in item by item, and
// nothing is taken without an item. The window trees are made up after the other entity windows: a client has to confirm them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entitySlot, entitySlots, parseTree } from '../../src/layout.ts';
import { Player } from '../../src/player.ts';

const MAIN = 80;
/** A window with the bag beside the entity's own slot tables, given by their sizes, each a row further down. */
function windowTree(cls: string, tables: number[]) {
  const w: unknown[][] = [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1]];
  const add = (c: string, x: number, y: number, ww: number, h: number, depth: number, parent: number) => w.push([c, x, y, ww, h, depth, 0, parent]) - 1;
  const win = add(cls, 200, 100, 800, 500, 1, 0);
  const slots = (n: number, x: number, y: number, parent: number) => {
    const table = add('N4agui5TableE', x, y, 250, 25 * Math.ceil(n / 10), 3, parent);
    for (let i = 0; i < n; i++) add('16InventoryGuiSlot', x + 25 * (i % 10), y + 25 * Math.floor(i / 10), 25, 25, 4, table);
  };
  slots(MAIN, 220, 150, add('12InventoryGui', 220, 150, 250, 200, 2, win));
  const right = add('N4agui12VerticalFlowE', 620, 150, 300, 400, 2, win);
  tables.forEach((n, k) => slots(n, 640, 200 + 100 * k, right));
  return parseTree({ widgets: w }, 1);
}

test('roboport window: the first table is the robots, the second the repair packs', () => {
  const t = windowTree('11RoboportGui', [7, 7]), sizes = { robots: 7, repair: 7, character: MAIN };
  assert.deepEqual(entitySlot(t, sizes, 'robots', 1)?.at, { x: 652.5, y: 212.5 });
  assert.deepEqual(entitySlot(t, sizes, 'repair', 2)?.at, { x: 677.5, y: 312.5 });
  assert.ok(entitySlot(t, sizes, 'character', 80));
  assert.equal(entitySlots(t, { robots: 7, repair: 8, character: MAIN }), null); // another size: never a guess
});

test('requester chest window: the contents are claimed, a further table is left alone', () => {
  const t = windowTree('18LogisticContainerGui', [48, 10]);
  assert.equal(entitySlots(t, { contents: 48, inventory2: 10, character: MAIN })!.contents.length, 48);
});

function player() {
  const dropped: unknown[] = [];
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    name: 'a',
    bridge: { raw: async (op: { code: string }) => ({ ok: true, result: op.code.includes('character_ammo') ? '[]' : op.code.includes('prototypes.item') ? '{"stack":50,"fuel":false}' : '[[1,"construction-robot",20]]' }) },
    inReach: async () => ({ ok: true, entity: { name: 'roboport', position: { x: 0, y: 0 } } }),
    openEntity: async () => ({ ok: true, opened: { name: 'roboport', type: 'roboport', position: { x: 0, y: 0 }, inventories: { robots: { size: 7, items: [] }, repair: { size: 7, items: [] } } } }),
    closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => {},
    handOut: async () => ({ ok: true }), held: async () => 20,
    dropItems: async (_e: unknown, item: string, n: number) => { dropped.push([item, n]); return { moved: n, why: '' }; },
  });
  return { p, dropped };
}

test('a count of robots goes into the roboport one press each, never the whole stack', async () => {
  const f = player();
  const r = await f.p.insertInto({ name: 'roboport', position: { x: 0, y: 0 } }, 'construction-robot', 4);
  assert.deepEqual([r.ok, r.moved, f.dropped], [true, 4, [['construction-robot', 4]]]);
});

test('take_from a roboport without an item takes nothing', async () => {
  const f = player();
  const r = await f.p.takeFrom({ name: 'roboport', position: { x: 0, y: 0 } });
  assert.equal(r.ok, false);
  assert.match(r.reason, /say which item/);
});
