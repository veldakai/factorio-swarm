// Unit: aquilo-ship as platform_build would take it: it fits, hangs together, every inserter has two ends, the turrets and
// wires are what the file says, the recipes exist and its loads fit rockets. Not flown: that it survives is not tested here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FOUNDATION, misfits, normalize, throwers, covered, overhang, type Placed } from '../../src/routines/platform-build.ts';
import { counts, holes, inTheWay, mustBeEmpty, PACK_TILES, readLayout, rockets, type Layout } from '../../src/routines/platform-layout.ts';
import type { Proto, Surface } from '../../src/routines/platform-look.ts';

type Wire = { name: string; x: number; y: number; to: string; to_x: number; to_y: number; item: string; comparator: string; count: number };
type Ship = Layout & { tiles: number; parts: Record<string, { count: number; kg: number; rockets: number }>; wires: Wire[]; turret_targets: Record<string, { targets: string[] }> };
const ship = readLayout('aquilo-ship') as Ship;

/** Width, height, kilograms (weights: item.lua of 2.1.28 where it states one, else as the other ship tests have them; pump is assumed). */
const SIZES: Record<string, [number, number, number]> = {
  'assembling-machine-3': [3, 3, 40], 'asteroid-collector': [3, 3, 100], 'bulk-inserter': [1, 1, 20], 'chemical-plant': [3, 3, 100], crusher: [2, 3, 100], 'electric-furnace': [3, 3, 20],
  'fast-inserter': [1, 1, 20], 'gun-turret': [2, 2, 20], inserter: [1, 1, 20], 'long-handed-inserter': [1, 1, 20], pipe: [1, 1, 5], pump: [1, 2, 20], 'rocket-turret': [3, 3, 100],
  'solar-panel': [3, 3, 20], 'storage-tank': [3, 3, 20], thruster: [4, 5, 200], 'transport-belt': [1, 1, 10], 'underground-belt': [1, 1, 20], [FOUNDATION]: [1, 1, 20],
};
const protos = new Map(Object.entries(SIZES).map(([name, [w, h, kg]]): [string, Proto] => [name, {
  name, w, h, item: name, tile: name === FOUNDATION, weight: kg * 1000, refused: null, rotates: !['pipe', 'solar-panel', 'gun-turret', 'electric-furnace'].includes(name),
  collector: name === 'asteroid-collector',
  ...(name.endsWith('inserter') ? { reach: (name === 'long-handed-inserter' ? { pick: [0, -2], drop: [0, 2.2] } : { pick: [0, -1], drop: [0, 1.2] }) as Proto['reach'] } : {}),
}]));
const HUB = { name: 'space-platform-hub', ghost: false, x: 0, y: 0, dir: 0, w: 8, h: 8 };
const fresh: Surface = { surface: 'platform-1', hub: { x: 0, y: 0 }, tiles: PACK_TILES, tileGhosts: [], things: [HUB] };
const rows = ship.groups.flatMap((g) => g.rows);
const { plan, faults } = normalize(rows, protos);
const key = (x: number, y: number) => x + ',' + y;
const boxes = [...plan.things, HUB as unknown as Placed];
const on = (x: number, y: number) => boxes.find((b) => Math.abs(x - b.x) < b.w / 2 && Math.abs(y - b.y) < b.h / 2);

test('platform_build takes every row; no two entities overlap', () => {
  assert.deepEqual(faults, []);
  assert.deepEqual(misfits(plan, fresh), []);
  assert.deepEqual(throwers(plan, fresh), []);
  const taken = boxes.flatMap((b) => covered(b).map(([x, y]) => key(x, y)));
  assert.equal(new Set(taken).size, taken.length);
});

test('the floor: connected in the order of the rows, no hole, under every entity, none where it must stay empty', () => {
  const have = new Set(PACK_TILES.map(([x, y]) => key(x, y)));
  for (const r of ship.groups.find((g) => g.name === 'foundation')!.rows) {
    const mine = normalize([r], protos).plan.tiles;
    assert.ok(mine.some(([x, y]) => [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]].some(([a, b]) => have.has(key(a, b)))), JSON.stringify(r) + ' touches nothing');
    for (const [x, y] of mine) { assert.ok(!have.has(key(x, y))); have.add(key(x, y)); }
    assert.deepEqual(holes([...have].map((k) => k.split(',').map(Number) as [number, number])), [], JSON.stringify(r));
  }
  assert.equal(have.size, ship.tiles);
  for (const p of plan.things) for (const [x, y] of covered(p)) assert.ok(overhang(p)(x, y) || have.has(key(x, y)), p.name + ' ' + p.x + ',' + p.y + ' stands on nothing');
  for (const p of plan.things) for (const [x, y] of mustBeEmpty(p)) assert.ok(!have.has(key(x, y)), 'floor in front of ' + p.name);
  assert.deepEqual(inTheWay(plan, fresh), []);
});

test('every inserter takes from something, and only those that throw overboard give to nothing', () => {
  const turn = ([x, y]: [number, number], dir: number) => (dir === 4 ? [-y, x] : dir === 8 ? [-x, -y] : dir === 12 ? [y, -x] : [x, y]);
  const overboard: string[] = [];
  for (const t of plan.things.filter((x) => x.reach)) {
    const [from, to] = [t.reach!.pick, t.reach!.drop].map((v) => { const [dx, dy] = turn(v, t.dir); return on(Math.floor(t.x + dx) + 0.5, Math.floor(t.y + dy) + 0.5); });
    assert.ok(from, t.name + ' ' + t.x + ',' + t.y + ' takes from nothing');
    if (!to) overboard.push(key(t.x, t.y));
  }
  assert.deepEqual(overboard.sort(), ['-3.5,-7.5', '3.5,-7.5']);
});

test('6 rocket turrets for big asteroids only, 14 gun turrets for small and medium; each has an inserter', () => {
  for (const [name, count, sizes] of [['rocket-turret', 6, ['big']], ['gun-turret', 14, ['medium', 'small']]] as const) {
    const turrets = plan.things.filter((t) => t.name === name);
    assert.equal(turrets.length, count);
    assert.deepEqual([...new Set(ship.turret_targets[name].targets.map((t) => t.split('-')[0]))].sort(), sizes);
    for (const t of turrets) {
      const fed = plan.things.some((i) => i.reach && (() => { const [x, y] = i.reach!.drop, [dx, dy] = i.dir === 4 ? [-y, x] : i.dir === 8 ? [-x, -y] : i.dir === 12 ? [y, -x] : [x, y]; return on(Math.floor(i.x + dx) + 0.5, Math.floor(i.y + dy) + 0.5) === t; })());
      assert.ok(fed, name + ' ' + t.x + ',' + t.y + ' is not loaded');
    }
  }
});

test('each wire joins things of the plan within 9 tiles, and reaches the hub', () => {
  const wired = new Set([key(0, 0)]);
  for (const w of ship.wires) {
    assert.equal(on(w.x, w.y)?.name, w.name);
    assert.equal(on(w.to_x, w.to_y)?.name, w.to);
    assert.ok(wired.has(key(w.to_x, w.to_y)), 'wired to ' + w.to + ' before it is wired itself');
    assert.ok(Math.hypot(w.x - w.to_x, w.y - w.to_y) <= 9);
    wired.add(key(w.x, w.y));
  }
});

/** Recipes of 2.1.28 (data/space-age/prototypes/recipe.lua, data/base/prototypes/recipe.lua): what goes in. */
const RECIPES: Record<string, string[]> = {
  'carbonic-asteroid-crushing': ['carbonic-asteroid-chunk'], 'oxide-asteroid-crushing': ['oxide-asteroid-chunk'], 'metallic-asteroid-crushing': ['metallic-asteroid-chunk'],
  'thruster-fuel': ['carbon', 'water'], 'thruster-oxidizer': ['iron-ore', 'water'], 'ice-melting': ['ice'],
  'firearm-magazine': ['iron-plate'], rocket: ['iron-plate', 'explosives'],
};
test('every recipe is one of those checked in the game data', () => {
  assert.deepEqual([...new Set(plan.things.flatMap((t) => t.recipe ?? []))].sort(), Object.keys(RECIPES).sort());
});

test('only assemblers, chemical plants and crushers have a recipe, and each of them has one', () => {
  for (const t of plan.things) assert.equal(!!t.recipe, /^(assembling-machine-\d|chemical-plant|crusher)$/.test(t.name), t.name + ' ' + t.x + ',' + t.y);
});

/** Rockets to leave with: a call argument of platform_go (min_rockets), so it is stated in the doc, not in the file. */
const MIN_ROCKETS = 1500;
/** stack_size of 2.1.28 (data/base and data/space-age item.lua). */
const STACKS: Record<string, number> = {
  rocket: 100, 'firearm-magazine': 100, explosives: 50, 'iron-plate': 100, 'iron-ore': 50, carbon: 50, ice: 50, 'metallic-asteroid-chunk': 1, 'carbonic-asteroid-chunk': 1, 'oxide-asteroid-chunk': 1,
  'space-platform-foundation': 100, 'rocket-turret': 10, 'gun-turret': 50, thruster: 10, 'asteroid-collector': 10, 'storage-tank': 50, pipe: 100, 'transport-belt': 100, inserter: 50, 'fast-inserter': 50, 'solar-panel': 50, 'repair-pack': 100,
};
const HUB_SLOTS = 59;

test('the rockets and magazines to leave with, the spares and what the wires let pile up fit the hub', () => {
  // Of each item the most the hub holds: what it is loaded with, or where a wire stops the inserter that fills it.
  const most: Record<string, number> = { ...ship.hub, rocket: MIN_ROCKETS, 'firearm-magazine': ship.depart! };
  for (const w of ship.wires) if (w.comparator === '<') most[w.item] = Math.max(most[w.item] ?? 0, w.count);
  const slots = [...Object.entries(most), ...Object.entries(ship.spares)].reduce((sum, [item, n]) => sum + Math.ceil(n / STACKS[item]), 0);
  assert.ok(slots <= HUB_SLOTS, slots + ' slots');
  assert.equal(ship.wires.find((w) => w.item === 'rocket')!.count, MIN_ROCKETS);
  assert.equal(ship.depart, 1500);
});

test('the parts list adds up and the loads fit rockets; it is not proven anywhere', () => {
  const count: Record<string, number> = { [FOUNDATION]: plan.tiles.length - 10 };
  for (const t of plan.things) count[t.name] = (count[t.name] ?? 0) + 1;
  assert.deepEqual(ship.parts, Object.fromEntries(Object.entries(count).map(([n, c]) => [n, { count: c, kg: c * SIZES[n][2], rockets: Math.ceil((c * SIZES[n][2]) / 1000) }])));
  const grams: Record<string, number> = { ...Object.fromEntries(Object.entries(SIZES).map(([n, s]) => [n, s[2] * 1000])), 'firearm-magazine': 10_000, explosives: 2000, 'iron-plate': 1000, ice: 1000, 'repair-pack': 10_000 };
  const items = [...Object.entries(count), ...Object.entries(ship.hub), ...Object.entries(ship.spares)].map(([item, n]) => ({ item, count: n }));
  const list = rockets(items, grams);
  for (const r of list) assert.ok(r.kg <= 1000, JSON.stringify(r));
  assert.deepEqual(counts(list.flatMap((r) => r.cargo.map((c) => ({ item: c.item, count: c.count * r.rockets })))), counts(items));
  assert.deepEqual(ship.proven, []);
  assert.equal(count['solar-panel'], 20);
});
