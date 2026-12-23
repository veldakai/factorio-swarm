// Modular and power armour and their equipment grid (rig/src/routines/armour-grid.ts, gear-up.ts) against a fake body.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BATTERY, defaultGrid, freeSpot, inGrid, LEGS, PANEL, SHIELD, type Grid } from '../../src/routines/armour-grid.ts';
import { betterArmour, gearUp } from '../../src/routines/gear-up.ts';
import { loadGameData } from '../../src/gamedata.ts';
import { gearBody, stack } from './gear-body.ts';

const recipes = loadGameData().recipes;
const cost = Object.fromEntries(['modular-armor', 'power-armor', 'heavy-armor', SHIELD, PANEL, BATTERY, LEGS].map((n) => [n, Object.fromEntries(recipes[n]!.ingredients.map((i) => [i.name, i.amount]))]));
const EQUIPMENT = [stack(SHIELD, 2), stack(PANEL, 7), stack(BATTERY, 1)];

test('the default set fits whatever order it arrives in, in the 5x5 grid of modular and the 6x8 of power armour', () => {
  const orders = <T>(l: T[]): T[][] => (l.length < 2 ? [l] : l.flatMap((x, i) => orders([...l.slice(0, i), ...l.slice(i + 1)]).map((r) => [x, ...r])));
  for (const [armour, width, height] of [['modular-armor', 5, 5], ['power-armor', 6, 8]] as const) for (const order of orders(defaultGrid(armour)!)) {
    const g: Grid = { armour, width, height, shield: 0, has: [] };
    for (const [item, n] of order) for (let i = 0; i < n; i++) {
      const p = freeSpot(g, item);
      assert.ok(p, `${armour}: no room for ${item} ${i + 1} in the order ${order.map(([k]) => k)}`);
      assert.ok(p.x + p.w <= width && p.y + p.h <= height);
      g.has.push(p);
    }
    const cells = g.has.flatMap((p) => Array.from({ length: p.w * p.h }, (_, i) => `${p.x + i % p.w},${p.y + Math.floor(i / p.w)}`));
    assert.equal(new Set(cells).size, cells.length, 'no two pieces on one cell');
  }
  assert.equal(defaultGrid('heavy-armor'), undefined);
  assert.equal(defaultGrid(null), undefined);
});

test('the best armour in the bag beats the worn one; an equal or worse one does not', () => {
  assert.equal(betterArmour({ armor: null }, [stack('light-armor'), stack('heavy-armor')]), 'heavy-armor');
  assert.equal(betterArmour({ armor: 'heavy-armor' }, [stack('modular-armor')]), 'modular-armor');
  assert.equal(betterArmour({ armor: 'heavy-armor' }, [stack('heavy-armor'), stack('light-armor')]), undefined);
});

test('modular armour from the bag is put on and its grid filled, shields first; a second call changes nothing', async () => {
  const b = gearBody([stack('modular-armor'), stack(PANEL, 9), stack(BATTERY, 1), stack(SHIELD, 2)], { armor: 'heavy-armor' });
  const r = await gearUp(b.h, { recipes });
  assert.equal(r.ok, true, r.reason);
  assert.equal(b.g.armor, 'modular-armor');
  assert.equal(b.has('heavy-armor'), 1);
  assert.deepEqual(r.grid, { size: '5x5', holds: { [SHIELD]: 2, [PANEL]: 7, [BATTERY]: 1 }, shield: 100 });
  assert.match(b.calls.filter((c) => c.startsWith('grid'))[0]!, /energy-shield/);
  assert.equal(b.has(PANEL), 2, 'what the set does not want stays in the bag');
  assert.equal(b.hand(), null);
  assert.deepEqual((await gearUp(b.h, { recipes })).did, []);
});

test('asked for by name: modular armour and its equipment are made from the bag; without a name neither', async () => {
  const bag = () => [stack('advanced-circuit', 54), stack('steel-plate', 115), stack('solar-panel', 7), stack('battery', 5), stack('copper-plate', 100)];
  const plain = gearBody(bag(), { armor: 'heavy-armor' }, { cost });
  await gearUp(plain.h, { recipes });
  assert.deepEqual(plain.calls.filter((c) => c.startsWith('craft')), []);
  const b = gearBody(bag(), { armor: 'heavy-armor' }, { cost });
  const r = await gearUp(b.h, { recipes, armour: 'modular-armor' });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(b.calls.filter((c) => c.startsWith('craft')), ['craft 1 modular-armor', `craft 2 ${SHIELD}`, `craft 7 ${PANEL}`, `craft 1 ${BATTERY}`]);
  assert.deepEqual(r.grid!.holds, { [SHIELD]: 2, [PANEL]: 7, [BATTERY]: 1 });
  assert.deepEqual(r.missing, {});
});

test('missing material is named with counts, for the armour and for its grid; heavy armour is worn meanwhile', async () => {
  const b = gearBody([stack('steel-plate', 50), stack('copper-plate', 100)], {}, { cost });
  const r = await gearUp(b.h, { recipes, armour: 'modular-armor' });
  assert.equal(r.ok, true, r.reason);
  assert.equal(b.g.armor, 'heavy-armor');
  assert.deepEqual(r.missing['modular-armor'], { 'advanced-circuit': 30 });

  const worn = gearBody([stack('advanced-circuit', 6), stack('steel-plate', 12)], { armor: 'modular-armor' }, { cost });
  const s = await gearUp(worn.h, { recipes, armour: 'modular-armor' });
  assert.deepEqual(worn.calls.filter((c) => c.startsWith('craft')), [`craft 1 ${SHIELD}`], 'as many as the bag allows');
  assert.deepEqual(s.missing[SHIELD], { 'advanced-circuit': 4, 'steel-plate': 8 });
  assert.deepEqual(s.missing[`7 ${PANEL}`], { 'solar-panel': 7, 'advanced-circuit': 14, 'steel-plate': 35 });
});

test('not researched: said, not made', async () => {
  const b = gearBody([stack('advanced-circuit', 100), stack('steel-plate', 200)], { armor: 'heavy-armor', knows: {} }, { cost });
  const r = await gearUp(b.h, { recipes, armour: 'modular-armor' });
  assert.match(r.line, /modular-armor is not researched/);
  assert.deepEqual(b.calls.filter((c) => c.startsWith('craft')), []);
});

test('power armour gets one exoskeleton and 4 shields', async () => {
  const b = gearBody([stack('power-armor'), stack(LEGS, 2), stack(SHIELD, 4), stack(PANEL, 12), stack(BATTERY, 2)], { armor: 'modular-armor' });
  const r = await gearUp(b.h, { recipes });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.grid!.holds, { [SHIELD]: 4, [PANEL]: 12, [BATTERY]: 2, [LEGS]: 1 });
});

test('a piece that does not go in ends the call with a reason, the hand is empty', async () => {
  const b = gearBody([...EQUIPMENT], { armor: 'modular-armor' });
  const click = b.h.click;
  b.h.click = async (...a) => { if (b.calls.some((c) => c.startsWith('grid'))) return; return click(...a); }; // the second click is lost
  const r = await gearUp(b.h, { recipes });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /did not go into the grid/);
  assert.equal(b.hand(), null);
  assert.equal(inGrid({ armour: '', width: 5, height: 5, shield: 0, has: b.grids['modular-armor']! }, SHIELD), 1);
});

test('a stop between two pieces empties the hand', async () => {
  const b = gearBody([...EQUIPMENT], { armor: 'modular-armor' }), stop = new AbortController();
  const click = b.h.click;
  b.h.click = async (...a) => { await click(...a); if (b.calls.some((c) => c.startsWith('grid'))) stop.abort(); };
  const r = await gearUp(b.h, { recipes, signal: stop.signal });
  assert.equal(r.reason, 'stopped');
  assert.equal(b.hand(), null);
});
