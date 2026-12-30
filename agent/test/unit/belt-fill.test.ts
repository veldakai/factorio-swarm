// What a look says of a belt: a sum over a line, worded as such, as far as the sum can tell how full it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beltFill } from '../../src/belt-fill.ts';
import { lookAt } from '../../src/tools.ts';
import { knownLines } from '../../src/known.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { fakeHands } from './helpers.ts';

const ore = (count: number) => [{ name: 'iron-ore', count }];

const line = 'this belt line of 5 tiles mid-run (4 at an end, 1 if alone), both lanes together: ';
const low = 'part full if this is the middle of a run, but may be packed if the belt is short or ends here (a packed end reads about 32, a packed lone tile 8)';

test('below 40 the count may still be a packed lone tile or end', () => {
  for (const n of [8, 32, 39]) assert.equal(beltFill('transport-belt', ore(n)), `${n} iron-ore on ${line}${low}`);
});

test('40 reads packed only for a plain run', () => {
  assert.equal(beltFill('transport-belt', ore(40)), `40 iron-ore on ${line}packed if this is a plain run, but an underground belt or splitter beside it, or stacked items, can raise the sum`);
});

test('41 claims neither a length nor how full', () => {
  assert.equal(beltFill('transport-belt', ore(41)), `41 iron-ore on ${line}more than a plain run of unstacked items holds (40), so how full it is cannot be told (an underground belt or splitter beside it, or stacked items, can raise the sum)`);
});

test('nothing on it reads empty', () => {
  assert.match(beltFill('transport-belt', []), /^empty: nothing on this belt line of 5 tiles mid-run/);
});

test('an underground or splitter gives no per-tile figure', () => {
  for (const [type, n] of [['underground-belt', 29], ['splitter', 29]] as const) {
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
  assert.match(r.on_belt, /^23 iron-ore on this belt line of 5 tiles mid-run.*: part full if this is the middle of a run/);
});

test('the known list gives no bare belt count', () => {
  const m = new Memory();
  for (const [i, type] of ['transport-belt', 'underground-belt', 'splitter'].entries()) {
    m.remember('at', `${type}@${i},0`, { name: type, type, position: { x: i, y: 0 }, contents: ore(23) }, { tick: 0, wall: 0 });
  }
  const lines = knownLines(m, { tick: 10, wall: 0 }).slice(1);
  assert.equal(lines.length, 3);
  for (const l of lines) {
    assert.match(l, /23 iron-ore on this (belt line|underground-belt|splitter)/);
    assert.doesNotMatch(l, /holds 23/);
  }
});
