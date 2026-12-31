// pickSignal: the search of the signal selection window also lists recipe signals that carry the item's words; the item is chosen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickSignal } from '../../src/routines/wire.ts';

test('a recipe signal where the item was guessed: the item signal is chosen', async () => {
  const items = ['jellynut-seed', 'jellynut', 'jelly']; // in the window's order, without the recipes
  const cells = ['jellynut-seed', 'jellynut', 'recipe:jellynut-processing', 'jelly', 'recipe:rocket-fuel-from-jelly'];
  let got = 'recipe:rocket-fuel-from-jelly';
  const rect = (x: number) => ({ x, y: 0, w: 1, h: 1 });
  const window = { search: rect(-1), field: rect(-1), tabs: [], cells: cells.map((_, i) => rect(i * 10)), confirm: null };
  const h = {
    name: 'a1',
    bridge: { raw: async () => ({ ok: true, result: JSON.stringify({ list: items.map((n, i) => ({ n, g: 'g', go: 'a', so: 'a', o: String(i), shown: true })), groups: { g: 'a' } }) }) },
    click: async (at: { x: number }) => { got = cells[Math.floor(at.x / 10)] ?? got; },
    type: async () => {},
  } as unknown as Parameters<typeof pickSignal>[0];
  await pickSignal(h, 'jelly', {
    press: async () => {}, chosen: async () => got, tree: async () => null,
    open: (async (_: unknown, what: string) => (what === 'the search box' ? true : window)) as Parameters<typeof pickSignal>[2]['open'],
    refuse: (why) => { throw new Error(why); },
  });
  assert.equal(got, 'jelly');
});
