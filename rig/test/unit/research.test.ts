// Unit tests: the pure parts of the research screen and recipe picker hands (layout maths, search text, cell order).
import test from 'node:test';
import assert from 'node:assert/strict';
import { RESEARCH_LAYOUTS, resultPoint, searchText, queueCross, QUEUE_MAX } from '../../src/research.ts';
import { PICKER_LAYOUTS, cellPoint, cellOrder, pickerShift, shiftOrder, searchPoint, gridExtra } from '../../src/recipes.ts';

test('search text is the name as the screen writes it', () => {
  assert.equal(searchText('automation'), 'automation');
  assert.equal(searchText('electric-mining-drill'), 'electric mining drill');
});

test('research result cells: first cell, end of the first row, start of the second row', () => {
  const l = RESEARCH_LAYOUTS['1280x720@1.25'];
  assert.deepEqual(resultPoint(l, 0), l.firstResult);
  assert.deepEqual(resultPoint(l, 6), { x: l.firstResult.x + 6 * l.cell.w, y: l.firstResult.y });
  assert.deepEqual(resultPoint(l, 7), { x: l.firstResult.x, y: l.firstResult.y + l.cell.h });
});

test('recipe picker cells step 25 points, ten to a row', () => {
  const l = PICKER_LAYOUTS['1280x720@1.25'];
  assert.deepEqual(cellPoint(l, 0), l.firstCell);
  assert.deepEqual(cellPoint(l, 9), { x: l.firstCell.x + 225, y: l.firstCell.y });
  assert.deepEqual(cellPoint(l, 10), { x: l.firstCell.x, y: l.firstCell.y + 25 });
});

test('cell order tries the predicted cell first, then the rest, at most max, never outside the matches', () => {
  assert.deepEqual(cellOrder(0, 1), [0]);
  assert.deepEqual(cellOrder(2, 5), [2, 0, 1, 3]);
  assert.deepEqual(cellOrder(2, 5, 2), [2, 0]);
  assert.deepEqual(cellOrder(4, 5), [4, 0, 1, 2]); // exactly the last match
  assert.deepEqual(cellOrder(5, 5), [4, 0, 1, 2]); // one past the last is clamped
  assert.deepEqual(cellOrder(-1, 3), [0, 1, 2]);
  assert.deepEqual(cellOrder(0, 0), [0]); // no match known: one blind try
});

test('queue crosses: the current research is drawn apart, the others step 45 points to the seventh at x = 321', () => {
  const l = RESEARCH_LAYOUTS['1280x720@1.25'];
  assert.equal(QUEUE_MAX, 7);
  assert.deepEqual(queueCross(l, 0), { x: 44, y: 86 });
  assert.deepEqual(queueCross(l, 1), { x: 96, y: 86 });
  assert.deepEqual(queueCross(l, 6), { x: 321, y: 86 });
});

test('recipe picker height: the dialog moves half a cell per grid row fewer and half a tab row per extra tab row', () => {
  const l = PICKER_LAYOUTS['1280x720@1.25'];
  assert.equal(pickerShift(l, 4, 4), 0); // the measured one
  assert.equal(pickerShift(l, 3, 4), 12.5); // measured: search box at 258 instead of 246
  assert.equal(pickerShift(l, 7, 5), -37.5); // measured: search box at 208 with 7 grid rows and five tabs (one row)
  assert.equal(pickerShift(l, 9, 5, true), -85.5); // measured: search box at 160 with 9 rows, five tabs and the quality bar
  assert.equal(pickerShift(l, 4, 6), -23); // a sixth tab would wrap (a guess, no machine has that many groups)
  assert.deepEqual([gridExtra(l, 4), gridExtra(l, 5), gridExtra(l, 6), gridExtra(l, 11)], [0, 0, 46, 92]);
  assert.deepEqual(searchPoint(l, 12.5), { x: 705, y: 258.5 });
  assert.deepEqual(cellPoint(l, 0, 12.5), { x: 527, y: 334.5 });
  assert.deepEqual(shiftOrder(10, 12.5, 5), [10, 22.5, -2.5, 35, -15]);
});
