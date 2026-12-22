import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { science } from '../../src/science.ts';
import { Board, SCIENCE_EVERY_MS } from '../../src/board.ts';
import type { Hovered } from '../../../rig/src/senses.ts';
import type { ProductionRow } from '../../../rig/src/production.ts';

const RECIPES: Record<string, string[]> = {
  'automation-science-pack': ['iron-gear-wheel', 'copper-plate'], 'logistic-science-pack': ['inserter', 'transport-belt'],
  'transport-belt': ['iron-gear-wheel', 'iron-plate'], inserter: ['electronic-circuit', 'iron-gear-wheel', 'iron-plate'],
  'iron-gear-wheel': ['iron-plate'], 'iron-plate': ['iron-ore'], 'copper-plate': ['copper-ore'],
};
const ingredients = (i: string) => RECIPES[i] ?? [];
let n = 0;
const many = (count: number, type: string, status: string, recipe?: string): Hovered[] =>
  Array.from({ length: count }, () => ({ name: type, type, position: { x: n++, y: 0 }, status, ...(recipe ? { recipe } : {}) }));
const chest = (items: Record<string, number>): Hovered => ({ name: 'iron-chest', type: 'container', position: { x: n++, y: 1 }, contents: Object.entries(items).map(([name, count]) => ({ name, count })) });
const rows = (made: Record<string, number>, used = 10): ProductionRow[] => Object.entries(made).map(([item, produced]) => ({ item, produced, consumed: item.endsWith('pack') ? used / 2 : 0 }));
const made = { 'automation-science-pack': 17, 'logistic-science-pack': 16, 'iron-plate': 200, 'copper-plate': 100, 'iron-gear-wheel': 60 };

test('labs hold it back while packs wait in chests', () => {
  const s = science({ ingredients, rows: rows(made), machines: [...many(5, 'lab', 'working'), ...many(5, 'lab', 'missing_science_packs'),
    ...many(12, 'assembling-machine', 'working', 'logistic-science-pack'), chest({ 'logistic-science-pack': 2880, 'automation-science-pack': 5679 })] })!;
  assert.equal(s.step, 'labs');
  assert.match(s.line, /^science: labs hold it back; packs wait .*build labs or feed the 5 idle; 5 of 10 labs work, packs 33\/min made, 10\/min used, 8559 packs in chests/);
  assert.match(s.line, /do not build more of it/);
});

test('one belt machine without iron holds back twelve green science machines', () => {
  const s = science({ ingredients, rows: rows(made), machines: [...many(10, 'lab', 'missing_science_packs'),
    ...many(12, 'assembling-machine', 'item_ingredient_shortage', 'logistic-science-pack'), ...many(1, 'assembling-machine', 'item_ingredient_shortage', 'transport-belt'),
    ...many(2, 'assembling-machine', 'full_output', 'inserter'), ...many(30, 'furnace', 'full_output', 'iron-plate')] })!;
  assert.equal(s.step, 'transport-belt');
  assert.match(s.line, /1 of 1 of its machines wait for input/);
  assert.match(s.line, /enough of .*iron-plate/);
});

test('full furnaces are not a shortage: the step above them is named, not copper', () => {
  const s = science({ ingredients, rows: rows(made), machines: [...many(10, 'lab', 'missing_science_packs'),
    ...many(4, 'assembling-machine', 'item_ingredient_shortage', 'automation-science-pack'),
    ...many(38, 'furnace', 'full_output', 'copper-plate'), ...many(57, 'furnace', 'working', 'copper-plate')] })!;
  assert.equal(s.step, 'automation-science-pack');
  assert.match(s.line, /enough of copper-plate/);
});

test('an input nothing makes is named', () => {
  const s = science({ ingredients, rows: rows({ 'iron-plate': 100 }), machines: [...many(2, 'assembling-machine', 'item_ingredient_shortage', 'automation-science-pack'), ...many(3, 'furnace', 'working', 'iron-plate')] })!;
  assert.match(s.line, /nothing makes .*copper-plate.*build that/);
});

test('a healthy factory has no job, nor has one without science', () => {
  const s = science({ ingredients, rows: rows(made, 30), machines: [...many(10, 'lab', 'working'), ...many(12, 'assembling-machine', 'working', 'logistic-science-pack')] })!;
  assert.equal(s.step, undefined);
  assert.equal(science({ ingredients, rows: rows({ 'iron-plate': 10 }), machines: many(2, 'furnace', 'no_ingredients', 'iron-plate') }), undefined);
});

test('one science job at a time, and the same step at most every ten minutes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'science-'));
  let now = 1_000_000;
  const board = new Board(path.join(dir, 'board.json'), { now: () => now });
  try {
    assert.equal(await board.takeScienceJob('a1', 'labs'), true);
    assert.equal(await board.takeScienceJob('a2', 'transport-belt'), false); // a1 has a job
    await board.endScienceJob('a1');
    assert.equal(await board.takeScienceJob('a2', 'labs'), false);
    now += SCIENCE_EVERY_MS - 1;
    assert.equal(await board.takeScienceJob('a2', 'labs'), false);
    now += 1;
    assert.equal(await board.takeScienceJob('a2', 'labs'), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
