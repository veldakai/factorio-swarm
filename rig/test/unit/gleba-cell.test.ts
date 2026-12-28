// Unit: the Gleba science cell (rig/data/bases/gleba-science-cell.json) holds together on paper: nothing overlaps, it keeps its
// footprint, every inserter reaches what it shall, all of them have power and the tiles the water pipes end on are free.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { vec } from '../../src/build.ts';
import { readBase, type Base, type Row } from '../../src/routines/base-plan.ts';

const SIDES: Record<string, [number, number]> = {
  biochamber: [3, 3], substation: [2, 2], roboport: [4, 4], boiler: [3, 2], 'steam-engine': [3, 5], 'gun-turret': [2, 2],
  'fast-inserter': [1, 1], 'requester-chest': [1, 1], 'passive-provider-chest': [1, 1], 'steel-chest': [1, 1], 'fast-transport-belt': [1, 1],
};
const base = readBase('gleba-science-cell') as Base;
const rows = base.stages.flatMap((s) => s.groups.flatMap((g) => g.rows));
const of = (name: string) => rows.filter((r) => r.name === name);
const key = (x: number, y: number) => `${x},${y}`;
const tiles = (r: Row): string[] => {
  const [w, h] = SIDES[r.name]!, out: string[] = [];
  for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) out.push(key(r.x - (w - 1) / 2 + i, r.y - (h - 1) / 2 + j));
  return out;
};
const on = new Map(rows.flatMap((r) => tiles(r).map((t) => [t, r] as const)));

test('the cell loads for Gleba and holds its machines and parts', () => {
  assert.equal(base.planet, 'gleba');
  assert.equal((readBase('', undefined, 'gleba') as Base).name, 'gleba-science-cell');
  assert.deepEqual(of('biochamber').map((r) => r.recipe).sort(), ['agricultural-science-pack', 'bioflux', 'jellynut-processing', 'nutrients-from-bioflux', 'pentapod-egg', 'yumako-processing']);
  for (const [name, n] of Object.entries({ 'fast-inserter': 23, 'requester-chest': 4, 'passive-provider-chest': 2, 'steel-chest': 2, substation: 2, roboport: 1, boiler: 1, 'steam-engine': 1, 'gun-turret': 2, 'fast-transport-belt': 18 }))
    assert.equal(of(name).length, n, name);
  for (const r of of('fast-inserter')) assert.ok(r.filters?.length, `no filter at ${key(r.x, r.y)}`);
});

test('every part is known and on the grid, no two overlap, and all lie in the free ground of the anchor', () => {
  const [x0, y0, x1, y1] = base.anchors.cell!.find!.free!;
  assert.deepEqual([x1 - x0 + 1, y1 - y0 + 1], [23, 13]);
  for (const r of rows) {
    assert.ok(SIDES[r.name], r.name);
    const [w, h] = SIDES[r.name]!;
    assert.ok(Number.isInteger(r.x + (w - 1) / 2) && Number.isInteger(r.y + (h - 1) / 2), `${r.name} ${key(r.x, r.y)} is off the grid`);
    for (const t of tiles(r)) { const [x, y] = t.split(',').map(Number) as [number, number]; assert.ok(x >= x0 && x <= x1 && y >= y0 && y <= y1, `${r.name} at ${t}`); }
  }
  const all = rows.flatMap(tiles);
  assert.equal(new Set(all).size, all.length);
});

test('each inserter takes from a part and gives to a part, and lies in a substation\'s supply', () => {
  for (const r of of('fast-inserter')) {
    const d = vec(r.direction!), from = on.get(key(r.x + d.x, r.y + d.y)), to = on.get(key(r.x - d.x, r.y - d.y)), at = key(r.x, r.y);
    assert.ok(from && to, `${at}: ${from?.name} to ${to?.name}`);
    assert.ok([from.name, to.name].some((n) => n === 'biochamber' || n === 'boiler'), at);
    assert.ok(of('substation').some((s) => Math.abs(s.x - r.x) < 9 && Math.abs(s.y - r.y) < 9), `no power at ${at}`);
  }
});

test('water: the tiles below the egg biochamber and west of the boiler stay free for the pipes', () => {
  const egg = of('biochamber').find((r) => r.recipe === 'pentapod-egg')!, boiler = of('boiler')[0]!;
  for (let dx = -1; dx <= 1; dx++) assert.equal(on.get(key(egg.x + dx, egg.y + 2)), undefined);
  assert.equal(on.get(key(boiler.x - 2, boiler.y + 0.5)), undefined);
});

// The names against the game's own files, which only the main checkout has; a worktree lies below it.
const DATA = 'runtime/factorio.app/Contents/data';
const find = (dir: string): string | null => (existsSync(join(dir, DATA)) ? join(dir, DATA) : dirname(dir) === dir ? null : find(dirname(dir)));
const data = find(import.meta.dirname);
test('every entity, recipe and filter item is named in the game data', { skip: !data && 'no game files here' }, () => {
  const text = ['base', 'space-age'].flatMap((m) => ['item.lua', 'recipe.lua', 'entity/entities.lua', 'entity/transport-belts.lua', 'entity/turrets.lua', 'entity/flying-robots.lua']
    .map((f) => join(data!, m, 'prototypes', f)).filter(existsSync).map((f) => readFileSync(f, 'utf8'))).join('\n');
  for (const n of new Set(rows.flatMap((r) => [r.name, ...(r.recipe ? [r.recipe] : []), ...(r.filters ?? [])]))) assert.ok(text.includes(`name = "${n}"`), n);
});
