// The pure parts of further mall cells: rates, the grid, the choice of a place, the poles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allSpots, choose, gridSpots, isLit, perMinute, planPoles, SEARCH, type Pole, type PoleKind } from '../../src/routines/mall-more.ts';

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
