// Unit tests: soil tiles grouped into areas, buildings and wetland counted, and the cells of an agricultural tower.
import test from 'node:test';
import assert from 'node:assert/strict';
import { soilView, SOIL_AREAS, type SoilArea, type SoilRaw, type SoilThing } from '../../src/soil.ts';

const SIZE = 80;
/** A read of an 80 x 80 map from 0, 0, painted with [letter, x, y, width, height] and the things on it. */
function raw(paint: [string, number, number, number, number][], things: SoilThing[] = []): SoilRaw {
  const tiles = new Array(SIZE * SIZE).fill('.');
  for (const [c, x, y, w, h] of paint) for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) tiles[j * SIZE + i] = c;
  return { left: 0, top: 0, w: SIZE, h: SIZE, tiles: tiles.join(''), things, cells: 3, grid: 3 };
}
const thing = (name: string, x: number, y: number, size: number, kind: SoilThing['kind'] = 'b'): SoilThing =>
  ({ name, kind, x, y, l: x - size / 2 + 0.1, t: y - size / 2 + 0.1, r: x + size / 2 - 0.1, b: y + size / 2 - 0.1 });
const near = { x: 40, y: 40 };
/** An area that has a place for a tower. */
const spot = (a: SoilArea) => { assert.ok('x' in a, 'no tower spot'); return a; };
/** Whether the 3 by 3 round a place holds only tiles with these letters. */
const under = (r: SoilRaw, p: { x: number; y: number }, letters: string) =>
  [-1, 0, 1].every((j) => [-1, 0, 1].every((i) => letters.includes(r.tiles[(Math.floor(p.y) + j) * SIZE + Math.floor(p.x) + i]!)));

test('soil tiles become separate areas per fruit, fullest first, wetland counted and not as soil', () => {
  const v = soilView(raw([['y', 9, 9, 9, 9], ['y', 50, 50, 6, 6], ['Y', 18, 9, 3, 9], ['j', 50, 9, 3, 3]]), near, 40);
  assert.deepEqual(v.yumako.map((a) => [a.soil_tiles, a.wetland_tiles]), [[81, 27], [36, 0]]);
  assert.deepEqual(v.jellynut.map((a) => [a.soil_tiles, spot(a).free_cells]), [[9, 1]]);
  assert.deepEqual(v.total, { yumako: { soil_tiles: 117, covered_tiles: 0 }, jellynut: { soil_tiles: 9, covered_tiles: 0 } });
  const a = spot(v.yumako[0]!);
  assert.ok(Math.abs(a.x - 13.5) <= 10 && Math.abs(a.y - 13.5) <= 10, `${a.x},${a.y} reaches the patch`);
  assert.ok(a.free_cells >= 8, `${a.free_cells}`);
});

test('own buildings on soil are counted once each with the tiles they cover; another force\'s thing is not an own building', () => {
  const v = soilView(raw([['y', 30, 30, 12, 12]], [thing('assembling-machine-1', 31.5, 31.5, 3), thing('rock', 39.5, 39.5, 1, 'o'), thing('chest', 2.5, 2.5, 1)]), near, 40);
  assert.equal(v.yumako[0]!.own_buildings, 1);
  assert.equal(v.yumako[0]!.covered_tiles, 9);
  assert.deepEqual(v.total.yumako, { soil_tiles: 144, covered_tiles: 9 });
});

test('a tower\'s cells: one building blocks its cell, one wetland tile makes a cell not soil, a plant takes its cell', () => {
  // the tower at 40.5, 40.5 reaches tiles 30..50: all yumako but the listed exceptions
  const towerAt = thing('agricultural-tower', 40.5, 40.5, 3);
  const whole: [string, number, number, number, number][] = [['y', 30, 30, 21, 21]];
  const free = soilView(raw(whole, [towerAt]), near, 20).towers[0]!;
  assert.deepEqual([free.free_cells.yumako, free.not_soil_cells, free.planted_cells], [48, 0, 0], 'the tower\'s own cell is left out');
  const v = soilView(raw([...whole, ['Y', 30, 30, 1, 1]], [towerAt, thing('small-electric-pole', 34.5, 31.5, 1), thing('yumako-tree', 37.5, 31.5, 1, 'p')]), near, 20);
  assert.deepEqual(v.towers[0], { x: 40.5, y: 40.5, free_cells: { yumako: 45, jellynut: 0 }, planted_cells: 1, blocked_cells: { 'small-electric-pole': 1 }, not_soil_cells: 1 });
});

test('a tower of which part of the reach was not read is not reported; nine soil tiles are an area, eight are not; areas are bounded', () => {
  assert.equal(soilView(raw([], [thing('agricultural-tower', 5.5, 40.5, 3)]), near, 40).towers.length, 0);
  assert.equal(soilView(raw([['y', 40, 40, 3, 3]]), near, 40).yumako.length, 1);
  assert.equal(soilView(raw([['y', 40, 40, 4, 2]]), near, 40).yumako.length, 0);
  const many: [string, number, number, number, number][] = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) many.push(['y', 2 + i * 26, 2 + j * 22, 4, 4]);
  assert.equal(soilView(raw(many), near, 40).yumako.length, SOIL_AREAS);
});

for (const [what, letter] of [['water', 'x'], ['wetland', 'Y']] as const) {
  test(`a patch centred on ${what} gets a tower spot off it`, () => {
    // a ring of soil round a pool in the middle of the patch
    const r = raw([['y', 30, 30, 21, 21], [letter, 35, 35, 11, 11]]);
    const a = spot(soilView(r, near, 30).yumako[0]!);
    assert.ok(under(r, a, '.y'), `${a.x},${a.y} is on ${what}`);
    assert.ok(a.free_cells > 0 && !a.in_the_way);
  });
}

test('only own buildings in the way are named; what cannot be moved takes the spot; with no spot there are no free cells', () => {
  const soil: [string, number, number, number, number][] = [['y', 30, 30, 9, 9]];
  // chests on every third tile: every 3 by 3 round the patch holds one
  const chests: SoilThing[] = [], cliffs: SoilThing[] = [];
  for (let x = 18; x < 51; x += 3) for (let y = 18; y < 51; y += 3) {
    chests.push(thing('chest', x + 0.5, y + 0.5, 1));
    cliffs.push(thing('cliff', x + 0.5, y + 0.5, 1, 'o'));
  }
  const built = spot(soilView(raw(soil, chests), near, 40).yumako[0]!);
  assert.deepEqual(built.in_the_way, { chest: 1 });
  const none = soilView(raw(soil, cliffs), near, 40).yumako[0]!;
  assert.ok('no_tower_spot' in none && none.soil_tiles > 0);
  assert.ok(!('x' in none) && !('free_cells' in none));
  // all round the patch is water, and the patch itself is too thin for a tower
  const thin = soilView(raw([['x', 0, 0, SIZE, SIZE], ['y', 40, 40, 5, 2]]), near, 40).yumako;
  assert.equal(thin.length, 1);
  assert.ok('no_tower_spot' in thin[0]!);
});
