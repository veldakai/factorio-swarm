// What a look says of a belt: a sum over a line, worded as such, with how full a tile is on average.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beltFill } from '../../src/belt-fill.ts';
import { lookAt } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const ore = (count: number) => [{ name: 'iron-ore', count }];

test('a packed line reads packed, only at the full 40', () => {
  assert.equal(beltFill('transport-belt', ore(40)), '40 iron-ore on this belt line of about 5 tiles (fewer at an end), both lanes together: about 8 a tile of at most 8, packed');
  assert.match(beltFill('transport-belt', ore(39)), /about 7\.8 a tile of at most 8, part full$/);
});

test('2 items a tile read part full', () => {
  assert.match(beltFill('transport-belt', ore(10)), /about 2 a tile of at most 8, part full$/);
});

test('nothing on it reads empty', () => {
  assert.match(beltFill('transport-belt', []), /^empty: nothing on this belt line of about 5 tiles/);
});

test('a count no 5 tiles can hold, and an underground or splitter, give no per-tile figure', () => {
  for (const [type, n] of [['transport-belt', 41], ['underground-belt', 29], ['splitter', 29]] as const) {
    const said = beltFill(type, ore(n));
    assert.match(said, /cannot be told here/);
    assert.doesNotMatch(said, /a tile of|packed|part full/);
  }
});

test('look_at on a belt gives the worded line and no bare counts', async () => {
  const value = { name: 'fast-transport-belt', type: 'transport-belt', position: { x: 0.5, y: 2.5 }, contents: ore(23) };
  const f = fakeHands({}, { at: async () => ({ ok: true, value, tick: 1, ageTicks: 0, remembered: false }) });
  const r = await lookAt.run(f.hands, { x: 0.5, y: 2.5 }) as any;
  assert.equal(r.contents, undefined);
  assert.match(r.on_belt, /^23 iron-ore on this belt line of about 5 tiles.*about 4\.6 a tile of at most 8, part full$/);
});
