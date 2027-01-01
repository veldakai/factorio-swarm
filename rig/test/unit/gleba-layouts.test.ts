// The Gleba carbon-fiber cell (docs/layouts/gleba-carbon-fiber.json): it loads, nothing overlaps, every inserter joins two things,
// everything that can rot has a way out, and its playbook agrees with the file and the game data. Nobody has built it yet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadLayout } from '../../src/routines/build-layout.ts';
import { playbookPath } from '../../src/playbook-files.ts';

const ROOT = new URL('../../../', import.meta.url);
interface Row { name: string; x: number; y: number; direction?: 'north' | 'east' | 'south' | 'west'; recipe?: string; filter?: string; requests?: Record<string, number>; slots?: number }
const file = JSON.parse(fs.readFileSync(new URL('docs/layouts/gleba-carbon-fiber.json', ROOT), 'utf8')) as { parts: Record<string, number>; area: { left_top: number[]; right_bottom: number[] }; groups: { entities: Row[] }[] };
const rows = file.groups.flatMap((g) => g.entities);
const playbook = fs.readFileSync(playbookPath('gleba-carbon-fiber'), 'utf8');
const game = JSON.parse(fs.readFileSync(new URL('data/gamedata.json', ROOT), 'utf8')) as { recipes: Record<string, { ingredients: { name: string; amount: number }[] }> };

const SIZE: Record<string, number> = { biochamber: 3, substation: 2 };
const size = (e: Row) => SIZE[e.name] ?? 1;
const STEP = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] } as const;
const on = (x: number, y: number) => rows.find((e) => Math.abs(e.x - x) < size(e) / 2 && Math.abs(e.y - y) < size(e) / 2);
const inserters = rows.filter((e) => e.name === 'fast-inserter');
/** An inserter's source (the side it names) and target. */
const ends = (e: Row) => { const [dx, dy] = STEP[e.direction!]; return { from: on(e.x + dx, e.y + dy), to: on(e.x - dx, e.y - dy) }; };
const chamber = (recipe: string) => rows.find((e) => e.recipe === recipe)!;
const out = (from: Row) => inserters.filter((i) => ends(i).from === from);

test('it loads on Gleba, parts is the count of the entries, and nothing stands on another thing or outside the area', () => {
  assert.equal(loadLayout('gleba-carbon-fiber')?.surface, 'gleba');
  const count: Record<string, number> = {};
  for (const e of rows) count[e.name] = (count[e.name] ?? 0) + 1;
  assert.deepEqual(count, file.parts);
  const taken = new Set<string>(), [[x1, y1], [x2, y2]] = [file.area.left_top, file.area.right_bottom] as [[number, number], [number, number]];
  for (const e of rows) for (let x = e.x - size(e) / 2 + 0.5; x < e.x + size(e) / 2; x++) for (let y = e.y - size(e) / 2 + 0.5; y < e.y + size(e) / 2; y++) {
    assert.ok(!taken.has(`${x},${y}`), `${e.name} at ${e.x}, ${e.y}`);
    taken.add(`${x},${y}`);
    assert.ok(x > x1 && x < x2 && y > y1 && y < y2, `${e.name} at ${e.x}, ${e.y}`);
  }
});

test('one substation powers every inserter, and no small or medium pole stands', () => {
  const poles = rows.filter((e) => /pole|substation/.test(e.name));
  assert.deepEqual(poles.map((e) => e.name), ['substation']);
  for (const e of inserters) assert.ok(Math.abs(e.x - poles[0]!.x) < 9.5 && Math.abs(e.y - poles[0]!.y) < 9.5, `${e.x}, ${e.y}`);
});

test('every inserter takes from a chamber or chest and gives to one', () => {
  for (const i of inserters) {
    const { from, to } = ends(i);
    assert.ok(from && to && from.name !== 'fast-inserter' && to.name !== 'fast-inserter' && from.name !== 'substation' && to.name !== 'substation', `${i.x}, ${i.y}`);
  }
});

test('each chamber is fed what its recipe takes: carbon and mash by inserter, the rest and the fuel by a requester chest', () => {
  assert.deepEqual(rows.flatMap((e) => e.recipe ?? []).sort(), ['burnt-spoilage', 'carbon-fiber', 'nutrients-from-bioflux', 'yumako-processing']);
  for (const c of rows.filter((e) => e.recipe)) {
    const into = inserters.filter((i) => ends(i).to === c);
    const got = into.flatMap((i) => { const from = ends(i).from!; return from.requests ? Object.keys(from.requests) : [i.filter!]; });
    for (const need of [...game.recipes[c.recipe!]!.ingredients.map((p) => p.name), 'nutrients']) assert.ok(got.includes(need), `${c.recipe}: ${need}`);
  }
});

test('whatever can rot has a way out: every chamber and requester to a provider for spoilage, the nutrients chest too', () => {
  const drains = (from: Row) => out(from).some((i) => i.filter === 'spoilage' && ends(i).to!.name === 'passive-provider-chest');
  for (const c of rows.filter((e) => e.recipe)) assert.ok(drains(c), c.recipe);
  // the burnt-spoilage requester needs none: what rots in it is its own ingredient
  for (const r of rows.filter((e) => e.requests && !e.requests.spoilage)) assert.ok(drains(r), `${r.x}, ${r.y}`);
  const nutrients = ends(out(chamber('nutrients-from-bioflux')).find((i) => i.filter === 'nutrients')!).to!;
  assert.equal(nutrients.slots, 1);
  assert.ok(drains(nutrients));
});

test('the fiber goes to a provider chest capped at one rocket; seeds leave unlimited', () => {
  const chest = ends(out(chamber('carbon-fiber')).find((i) => i.filter === 'carbon-fiber')!).to!;
  assert.deepEqual([chest.name, chest.slots], ['passive-provider-chest', 5]); // 5 slots of 100, 2 kg each
  assert.equal(ends(out(chamber('yumako-processing')).find((i) => i.filter === 'yumako-seed')!).to!.slots, undefined);
});

test('the playbook names the place, cap and amounts of the file and the game', () => {
  const [[x1, y1], [x2, y2]] = [file.area.left_top, file.area.right_bottom] as [[number, number], [number, number]];
  assert.ok(playbook.includes(`x ${x1}..${x2}, y ${y1}..${y2}`));
  assert.ok(playbook.includes('cap of 500'));
  // the look and the roboport the playbook names: the square of the look covers cell and roboport; the roboport (4 x 4) stands free and in the substation's supply
  const [lx, ly, radius] = playbook.match(/`look_soil` at x (-?\d+) \+ offset_x, y (-?\d+) \+ offset_y with radius (\d+)/)!.slice(1).map(Number) as [number, number, number];
  const [rx, ry] = playbook.match(/roboport at x (-?\d+) \+ offset_x, y (-?\d+) \+ offset_y/)!.slice(1).map(Number) as [number, number];
  assert.ok(x1 >= lx - radius && x2 <= lx + radius + 1 && ry - 2 >= ly - radius && y2 <= ly + radius + 1);
  for (const e of rows) assert.ok(Math.abs(e.x - rx) >= 2 + size(e) / 2 || Math.abs(e.y - ry) >= 2 + size(e) / 2, `${e.name} at ${e.x}, ${e.y}`);
  const pole = rows.find((e) => e.name === 'substation')!;
  assert.ok(Math.abs(rx - pole.x) < 11 && Math.abs(ry - pole.y) < 11);
  for (const item of ['rocket-turret', 'railgun-turret', 'quantum-processor']) {
    const n = game.recipes[item]!.ingredients.find((p) => p.name === 'carbon-fiber')!.amount;
    assert.match(playbook, new RegExp(`\\| ${item}[^|]*\\| ${n} \\|`));
  }
});
