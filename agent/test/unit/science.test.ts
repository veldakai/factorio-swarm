import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LINE_MAX, science, scienceDuty } from '../../src/science.ts';
import { Memory } from '../../../rig/src/memory.ts';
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
  assert.match(s.line, /^science: labs hold it back; packs wait .*build labs or feed the 5 idle; .*5\/10 labs work/);
});

test('one belt machine without iron holds back twelve green science machines', () => {
  const s = science({ ingredients, rows: rows(made), machines: [...many(10, 'lab', 'missing_science_packs'),
    ...many(12, 'assembling-machine', 'item_ingredient_shortage', 'logistic-science-pack'), ...many(1, 'assembling-machine', 'item_ingredient_shortage', 'transport-belt'),
    ...many(2, 'assembling-machine', 'full_output', 'inserter'), ...many(30, 'furnace', 'full_output', 'iron-plate')] })!;
  assert.equal(s.step, 'transport-belt');
  assert.match(s.line, /1 of 1 of its machines wait for input/);
  assert.match(s.line, /enough .*iron-plate/);
});

test('full furnaces are not a shortage: the step above them is named, not copper', () => {
  const s = science({ ingredients, rows: rows(made), machines: [...many(10, 'lab', 'missing_science_packs'),
    ...many(4, 'assembling-machine', 'item_ingredient_shortage', 'automation-science-pack'),
    ...many(38, 'furnace', 'full_output', 'copper-plate'), ...many(57, 'furnace', 'working', 'copper-plate')] })!;
  assert.equal(s.step, 'automation-science-pack');
  assert.match(s.line, /enough copper-plate/);
});

test('an input nothing makes is named', () => {
  const s = science({ ingredients, rows: rows({ 'iron-plate': 100 }), machines: [...many(2, 'assembling-machine', 'item_ingredient_shortage', 'automation-science-pack'), ...many(3, 'furnace', 'working', 'iron-plate')] })!;
  assert.match(s.line, /nothing makes .*copper-plate.*build that/);
});

test('an item made on another planet is the end of the chain: it is brought by ship, its raw goods are not asked for', () => {
  const recipes: Record<string, string[]> = { 'production-science-pack': ['low-density-structure'], 'low-density-structure': ['plastic-bar', 'copper-plate'], 'plastic-bar': ['coal', 'petroleum-gas'] };
  const base = [...many(4, 'lab', 'missing_science_packs'), ...many(2, 'assembling-machine', 'item_ingredient_shortage', 'low-density-structure'), ...many(2, 'furnace', 'working', 'copper-plate')];
  const of = (machines: Hovered[], from?: (i: string) => string | undefined) => science({ ingredients: (i) => recipes[i] ?? [], rows: rows({ 'copper-plate': 50 }), machines, research: ['production-science-pack'], ...(from ? { from } : {}) })!;
  const pack = many(3, 'assembling-machine', 'item_ingredient_shortage', 'production-science-pack'), plants = many(2, 'assembling-machine', 'item_ingredient_shortage', 'plastic-bar');
  const from = (i: string) => (i === 'plastic-bar' ? 'vulcanus' : undefined);
  assert.match(of([...base, ...pack, ...plants]).line, /plastic-bar holds it back.*nothing makes coal/);
  for (const machines of [[...base, ...pack, ...plants], [...base, ...pack]]) {
    const s = of(machines, from);
    assert.equal(s.step, 'low-density-structure');
    assert.match(s.line, /plastic-bar comes from vulcanus, bring it by ship/);
    assert.doesNotMatch(s.line, /nothing makes|coal/);
  }
  assert.doesNotMatch(of([...base, ...pack, chest({ 'plastic-bar': 500 })], from).line, /comes from/, 'enough of it lies here');
});

test('the science line asks the board where an item is made', async () => {
  const memory = new Memory(), at = { tick: 100, wall: 0 };
  for (const h of [...many(4, 'lab', 'missing_science_packs'), ...many(3, 'assembling-machine', 'item_ingredient_shortage', 'production-science-pack')]) memory.remember('at', `${h.position!.x},${h.position!.y}`, h, at);
  memory.remember('production_10m', 'me', { frame: '10m', rows: rows({ 'copper-plate': 50 }) }, at);
  const planets = { made: { vulcanus: { rates: { 'plastic-bar': { '10m': { n: 80, tick: 50 } } }, machines: {} } } };
  const duty = scienceDuty({ agent: 'a1', memory, tick: async () => 100, ingredients: (i) => (i === 'production-science-pack' ? ['plastic-bar'] : ['coal']),
    board: { takeScienceJob: async () => true, endScienceJob: async () => {}, planets: async () => planets } as never });
  assert.match((await duty.line())!, /plastic-bar comes from vulcanus, bring it by ship/);
});

test('the science line says first what holds the makers of the pack it names', async () => {
  const memory = new Memory(), at = { tick: 100, wall: 0 };
  for (const h of [...many(4, 'lab', 'missing_science_packs'), ...many(3, 'assembling-machine', 'item_ingredient_shortage', 'production-science-pack')]) memory.remember('at', `${h.position!.x},${h.position!.y}`, h, at);
  const asked: string[] = [];
  const duty = scienceDuty({ agent: 'a1', memory, tick: async () => 100, ingredients: () => [], board: { takeScienceJob: async () => true, endScienceJob: async () => {} } as never,
    held: (pack) => (asked.push(pack), '1 of 3 makers stand FULL: belt at 1,2 is full') });
  assert.equal(await duty.short(), 'production-science-pack');
  assert.match((await duty.line())!, /^science: production-science-pack: 1 of 3 makers stand FULL: belt at 1,2 is full\. production-science-pack holds it back/);
  assert.deepEqual(asked, ['production-science-pack']);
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

test('labs without power are a power problem, whatever is in stock', () => {
  for (const status of ['low_power', 'no_power']) {
    const s = science({ ingredients, rows: rows(made), machines: [...many(22, 'lab', status), chest({ 'automation-science-pack': 5000 })] })!;
    assert.equal(s.step, 'power');
    assert.match(s.line, /power holds it back; 22 of 22 labs have low or no power: check boilers for coal, add engines/);
    assert.ok(s.line.length <= LINE_MAX);
  }
  // exactly the share counts
  assert.equal(science({ ingredients, rows: rows(made), machines: [...many(1, 'lab', 'low_power'), ...many(4, 'lab', 'working')] })!.step, 'power');
});

test('waiting labs alone give no claim that nothing makes a pack; the look comes first', () => {
  const s = science({ ingredients, machines: many(6, 'lab', 'missing_science_packs') })!;
  assert.doesNotMatch(s.line, /nothing makes/);
  assert.match(s.line, /production not looked at, look at production \(P\) first/);
  assert.equal(s.look, 'look at production (P)');
  const none = science({ ingredients, rows: rows({ 'iron-plate': 5 }), machines: [...many(6, 'lab', 'missing_science_packs'), chest({ 'automation-science-pack': 5 })] })!;
  assert.match(none.line, /nothing makes automation-science-pack \(none in 10 min\)/);
});

const RG = ['automation-science-pack', 'logistic-science-pack'];
const lab = (holds: string[]) => many(1, 'lab', 'missing_science_packs').map((h) => ({ ...h, contents: holds.map((name) => ({ name, count: 1 })) }));

test('no use alone names no pack: the line says to look into a lab', () => {
  // green is missing and red lies in stock; a stock of blue that nobody needs
  for (const research of [RG, undefined]) {
    const s = science({ ingredients, research, rows: [{ item: 'logistic-science-pack', produced: 16, consumed: 0 }],
      machines: [...many(22, 'lab', 'missing_science_packs'), chest({ 'automation-science-pack': 5900, 'chemical-science-pack': 900 })] })!;
    assert.equal(s.step, 'labs');
    assert.match(s.line, /look into a lab first to see which pack is missing/);
    assert.doesNotMatch(s.line, /feed labs from chests|science-pack, none used|labs lack/);
    assert.ok(s.line.length <= LINE_MAX);
  }
});

test('a pack is named when an opened lab showed it missing, or the only one used up', () => {
  const stock = chest({ 'automation-science-pack': 5900, 'chemical-science-pack': 900 });
  const opened = science({ ingredients, research: RG, rows: rows(made), machines: [...many(9, 'lab', 'missing_science_packs'), ...lab(['automation-science-pack'])] })!;
  assert.match(opened.line, /labs lack logistic-science-pack/);
  const gone = science({ ingredients, research: RG, rows: [{ item: 'logistic-science-pack', produced: 0, consumed: 0 }, { item: 'iron-plate', produced: 9, consumed: 0 }],
    machines: [...many(10, 'lab', 'missing_science_packs'), stock] })!;
  assert.match(gone.line, /labs lack logistic-science-pack/);
  assert.doesNotMatch(gone.line, /look into a lab|chemical/);
  const fed = science({ ingredients, research: RG, rows: rows(made, 0), machines: [...lab(['logistic-science-pack']), stock] })!;
  assert.match(fed.line, /more inserters, or by hand first\): 5900 automation-science-pack, none used/);
  assert.ok(fed.line.length <= LINE_MAX);
});

test('the duty takes the packs of the running research from the research screen look', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'science-'));
  const memory = new Memory(), at = { tick: 100, wall: 0 };
  lab(['automation-science-pack']).forEach((m) => memory.remember('at', 'l', m, at));
  memory.remember('technologies', 'me', { current: { name: 't' }, available: [{ name: 't', packs: { 'automation-science-pack': 1, 'logistic-science-pack': 1 } }] }, at);
  const duty = scienceDuty({ agent: 'a1', board: new Board(path.join(dir, 'board.json')), memory, tick: async () => 100, ingredients });
  try {
    assert.match((await duty.job())!.text, /labs lack logistic-science-pack/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('agents with different views share one job in ten minutes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'science-'));
  let now = 1_000_000;
  const board = new Board(path.join(dir, 'board.json'), { now: () => now });
  const duty = (agent: string, machines: Hovered[]) => {
    const memory = new Memory();
    machines.forEach((m, i) => memory.remember('at', String(i), m, { tick: 100, wall: 0 }));
    return scienceDuty({ agent, board, memory, tick: async () => 100, ingredients });
  };
  try {
    const a = duty('a1', many(4, 'lab', 'missing_science_packs')), b = duty('a2', many(4, 'lab', 'no_power'));
    const first = await a.job();
    assert.match(first!.text, /First look at production/);
    await first!.done();
    assert.equal(await b.job(), undefined);
    now += SCIENCE_EVERY_MS;
    assert.ok(await b.job());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
