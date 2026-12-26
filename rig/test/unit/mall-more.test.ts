// The pure parts of further mall cells: rates, the grid, the choice of a place, the poles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allSpots, choose, formNote, gridSpots, isLit, MANY_CARRIED, MANY_CELLS, perMinute, planPoles, SEARCH, waysToMore, type Pole, type PoleKind, type Standing, type Work } from '../../src/routines/mall-more.ts';

const KINDS: Record<string, PoleKind> = { 'medium-electric-pole': { half: 3.5, wire: 9, width: 1, known: true }, substation: { half: 9, wire: 18, width: 2, known: true }, 'small-electric-pole': { half: 2.5, wire: 7.5, width: 1, known: true } };
const all = async (b: unknown[]) => b.map(() => true);
const none = async () => undefined;

test('the rate: seconds, speed, pieces a craft and bonus', () => {
  assert.equal(perMinute(0.75, 0, { energy: 6, amount: 1, bonus: 0 }), 7.5);
  assert.equal(perMinute(1.25, 0.1, { energy: 0.5, amount: 2, bonus: 0 }), 330);
});

test('the grid: 5 by 6 round the cell, never on it, nearest first, within the search', () => {
  const l = gridSpots([{ x: 0.5, y: 0.5 }], { at: { x: 0.5, y: 0.5 }, tiles: SEARCH });
  assert.deepEqual(l.slice(0, 2).map((p) => Math.abs(p.x - 0.5)), [5, 5]);
  assert.ok(l.every((p) => (p.x - 0.5) % 5 === 0 && (p.y - 0.5) % 6 === 0 && Math.hypot(p.x - 0.5, p.y - 0.5) <= SEARCH));
  assert.ok(!l.some((p) => p.x === 0.5 && p.y === 0.5));
});

test('places do not touch each other, one with power is worth a few tiles, a claimed one is passed over', async () => {
  const at = { x: 0.5, y: 0.5 }, free = allSpots(at, 10, []);
  const two = (await choose(free, 2, [], at, () => true, none)).places;
  assert.ok(Math.abs(two[0]!.x - two[1]!.x) >= 5 || Math.abs(two[0]!.y - two[1]!.y) >= 6);
  assert.deepEqual((await choose(free, 1, [], at, (p) => p.x === 4.5 && p.y === 0.5, none)).places, [{ x: 4.5, y: 0.5 }]);
  const c = await choose(free, 1, [], at, () => true, async (p) => (p.x === 0.5 && p.y === 0.5 ? 'kit' : undefined));
  assert.equal(c.kept, 'kit');
  assert.notDeepEqual(c.places, [at]);
});

test('poles: none where one reaches; else a way of one kind that joins and lights every part, clear of the cells', async () => {
  const at = { x: 100.5, y: 94.5 }, far: Pole = { name: 'medium-electric-pole', x: 90.5, y: 115.5, half: 3.5, wire: 9 }; // the cell built by hand on 2026-12-25
  assert.deepEqual(await planPoles([at], [{ ...far, x: 103, y: 96 }], KINDS, { supply: {}, bag: {} }, all), { poles: [] });
  for (const have of [{ 'medium-electric-pole': 9 }, { substation: 3 }, { 'small-electric-pole': 20 }] as Record<string, number>[]) {
    const p = await planPoles([at, { x: 105.5, y: 94.5 }], [far], KINDS, { supply: have, bag: {} }, all), name = Object.keys(have)[0]!;
    assert.equal(p.why, undefined);
    assert.deepEqual([...new Set(p.poles.map((q) => q.name))], [name]);
    const line: Pole[] = [far, ...p.poles.map((q) => ({ ...q, half: KINDS[name]!.half, wire: KINDS[name]!.wire }))];
    for (const [i, q] of line.entries()) if (i) assert.ok(line.slice(0, i).some((b) => Math.hypot(b.x - q.x, b.y - q.y) <= Math.min(b.wire, q.wire)), `${q.x}, ${q.y} joins nothing`);
    assert.ok(isLit(at, line) && isLit({ x: 105.5, y: 94.5 }, line));
    for (const q of p.poles) for (const x of [100.5, 105.5]) assert.ok(Math.abs(q.x - x) >= 1.5 + KINDS[name]!.width / 2 || q.y <= 93 - KINDS[name]!.width / 2 || q.y >= 99 + KINDS[name]!.width / 2);
  }
  // Measured live: cells close to a small standing pole; the substation stands beside it, not nearer to the cell, and lights both.
  const stand: Pole[] = [{ name: 'medium-electric-pole', x: -0.5, y: 0.5, half: 3.5, wire: 9 }], cells = [{ x: 2.5, y: -4.5 }, { x: 7.5, y: 1.5 }];
  const wide = await planPoles(cells, stand, KINDS, { supply: { substation: 5 }, bag: {} }, all);
  assert.deepEqual([wide.why, wide.poles.map((q) => q.name)], [undefined, ['substation']]);
  assert.ok(cells.every((c) => isLit(c, [...stand, { ...wide.poles[0]!, half: 9, wire: 18 }])));
  const locked = { ...KINDS, substation: { ...KINDS.substation!, known: false } };
  assert.match((await planPoles([at], [far], locked, { supply: {}, bag: {} }, all)).why!, /medium-electric-pole/, 'a kind nobody can make is not asked for');
  assert.equal((await planPoles([at], [far], locked, { supply: { substation: 3, 'medium-electric-pole': 9 }, bag: {} }, all)).poles[0]!.name, 'medium-electric-pole', 'nor drawn when it lies there');
  const short = await planPoles([at], [far], KINDS, { supply: { 'medium-electric-pole': 1 }, bag: { 'medium-electric-pole': 1 } }, all);
  assert.match(short.why!, /1 of 2 substation|\d of \d medium-electric-pole/);
  assert.match((await planPoles([at], [far], KINDS, { supply: {}, bag: {} }, async (b) => b.map(() => false))).why!, /no way for poles/);
});

/** Red circuits as the game has them; two green, two plastic and four cable go into one. */
const RED: Work = { supply: { 'speed-module': 4, 'assembling-machine-3': 1 }, bag: {}, load: 4, recipe: { ingredients: [{ name: 'electronic-circuit', amount: 2 }, { name: 'plastic-bar', amount: 2 }, { name: 'copper-cable', amount: 4 }], rate: { energy: 6, amount: 1, bonus: 0 }, built: false, productive: true } };
const AMS = { 'assembling-machine-2': { speed: 0.75, slots: 2 }, 'assembling-machine-3': { speed: 1.25, slots: 4 } }, AM2 = 'assembling-machine-2';
const cells = (n: number): Standing[] => Array.from({ length: n }, (_, i) => ({ name: AM2, x: 5 * i, y: 0, speed: 0.75, bonus: 0, slots: 2, empty: 2 }));

test('single cells are the wrong form from the 5th machine on, standing and new together', () => {
  assert.equal(MANY_CELLS, 5);
  for (const [stand, fresh] of [[4, 0], [0, 4], [3, 1]] as const) assert.equal(formNote(cells(stand), fresh, AM2, RED, AMS), undefined);
  for (const [stand, fresh] of [[5, 0], [0, 5], [4, 1]] as const) assert.match(formNote(cells(stand), fresh, AM2, RED, AMS)!, /^5 cells make up to 37\.5 a minute, for which robots carry about 338 items a minute: /);
  assert.equal(formNote([], 10, AM2, RED, AMS), '10 cells make up to 75 a minute, for which robots carry about 675 items a minute: the right form for that is belt-fed rows (build_assemblers, or build_layout when docs/layouts has one for the item) with productivity modules. A cell is fine as a bridge or for small numbers.');
  assert.doesNotMatch(formNote([], 10, AM2, { ...RED, recipe: { ...RED.recipe!, productive: false } }, AMS)!, /productivity/);
});

test('or when robots would carry over 450 items a minute, ingredients and product, whatever the number of cells', () => {
  assert.equal(MANY_CARRIED, 450);
  /** One craft a minute at speed 1. */
  const of = (carried: number): Work => ({ ...RED, recipe: { ...RED.recipe!, ingredients: [{ name: 'x', amount: carried - 1 }], rate: { energy: 60, amount: 1, bonus: 0 } } }), one = { m: { speed: 1, slots: 0 } };
  assert.equal(formNote([], 1, 'm', of(449), one), undefined);
  assert.equal(formNote([], 1, 'm', of(450), one), undefined, 'exactly the limit is not over it');
  assert.match(formNote([], 1, 'm', of(451), one)!, /^1 cell makes up to 1 a minute, for which robots carry about 451 items a minute/);
  // speed modules in a standing machine count: it eats more
  assert.match(formNote([{ name: 'm', x: 0, y: 0, speed: 2, bonus: 0 }], 0, 'm', of(300), one)!, /about 600 items/);
});

/** A site of one recipe of these ingredient counts. */
const site = (n: number[], rate: number, built: boolean, fluid = false): Work => ({ ...RED, recipe: { ingredients: n.map((amount, i) => ({ name: `i${i}`, amount })), rate: { energy: rate, amount: 1, bonus: 0 }, built, fluid } });

test('a built good mostly stands full: what robots carry is not counted for it, the 5th cell still is', () => {
  const wall = site([5], 0.5, true);
  assert.equal(formNote([], 1, AM2, wall, AMS), undefined);
  assert.match(formNote([], 1, AM2, { ...wall, recipe: { ...wall.recipe!, built: false } }, AMS)!, /about 540 items/);
  assert.match(formNote([], 5, AM2, wall, AMS)!, /^5 cells /);
  // advanced-circuit is not built: the note comes by number and by what is carried
  assert.match(formNote([], 5, AM2, RED, AMS)!, /^5 cells /);
  assert.equal(formNote([], 4, AM2, RED, AMS), undefined);
  assert.match(formNote([], 7, AM2, { ...RED, recipe: { ...RED.recipe!, rate: { energy: 3, amount: 1, bonus: 0 } } }, AMS)!, /about 945 items/);
  assert.match(formNote([], 4, AM2, { ...RED, recipe: { ...RED.recipe!, rate: { energy: 3, amount: 1, bonus: 0 } } }, AMS)!, /^4 cells .* about 540 items/);
});

test('build_assemblers is named only where it takes the recipe: 1 to 3 solid ingredients and no fluid', () => {
  const pu = site([20, 2], 10, false, true), am2 = site([2, 3, 5, 1], 0.5, true);
  for (const s of [pu, am2]) {
    const note = formNote([], 5, AM2, s, AMS)!;
    assert.match(note, /the right form for that is belt-fed rows\. A cell is fine/);
    assert.doesNotMatch(note, /build_assemblers|build_layout/);
    const ways = waysToMore(cells(1), s.recipe!.rate, AMS, {}, { ...s, recipe: { ...s.recipe!, productive: true } });
    assert.match(ways, /belt-fed rows for large numbers/);
    assert.doesNotMatch(ways, /build_assemblers/);
  }
  assert.match(formNote([], 5, AM2, site([1, 1, 1], 6, false), AMS)!, /build_assemblers/);
});

test('ways to more: a recipe that takes productivity gets no speed module in the machine; any other keeps the offer', () => {
  const head = '7.5 a minute now. For more, a minute then: ', rate = RED.recipe!.rate;
  assert.equal(waysToMore(cells(1), rate, AMS, { 'speed-module': 0.2 }, RED), `${head}call again with cells 2: 15; belt-fed rows (build_assemblers) for large numbers; upgrade it to assembling-machine-3: 12.5; this recipe takes productivity: productivity-module inside, speed-module only in a beacon`);
  for (const productive of [false, undefined]) assert.equal(waysToMore(cells(1), rate, AMS, { 'speed-module': 0.2 }, { ...RED, recipe: { ...RED.recipe!, productive } }), `${head}upgrade it to assembling-machine-3: 12.5; insert_into 2 speed-module: 10.5; call again with cells 2: 15`);
});
