// Where the kit's lacking goods and their ingredients were seen: chests, belts, machines. Remembered looks only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Details } from '../../src/details.ts';
import { ingredientsFor, kitPlaces } from '../../src/kit-places.ts';

const recipes = loadGameData().recipes, from = { x: 0, y: 0 }, tick = 36_000;

test('8 shells lacking: 16 plastic, less what the bag has; what no hand crafts has no ingredients', () => {
  assert.deepEqual(ingredientsFor({ 'cannon-shell': 8 }, [{ name: 'steel-plate', count: 100 }, { name: 'explosives', count: 8 }], recipes), { 'plastic-bar': 16 });
  assert.deepEqual(ingredientsFor({ 'cannon-shell': 8 }, [{ name: 'steel-plate', count: 16 }, { name: 'explosives', count: 7 }, { name: 'plastic-bar', count: 6 }], recipes), { 'plastic-bar': 10, explosives: 1 });
  assert.deepEqual(ingredientsFor({ explosives: 5, 'solid-fuel': 5 }, [], recipes), {});
});

test('the text names the chest, the machine that makes it and the belt it was seen on, and what has no known place', (c) => {
  const memory = new Memory(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-places-'));
  c.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  memory.remember('at', 'transport-belt@20,5', { name: 'transport-belt', type: 'transport-belt', position: { x: 20.5, y: 5.5 }, contents: [{ name: 'plastic-bar', count: 12 }] }, { tick: tick - 7200, wall: 0 });
  memory.remember('at', 'transport-belt@9,9', { name: 'transport-belt', type: 'transport-belt', position: { x: 9.5, y: 9.5 }, contents: [{ name: 'coal', count: 12 }] }, { tick, wall: 0 });
  fs.writeFileSync(path.join(dir, 'layout.json'), JSON.stringify({ n: ['chemical-plant', 'plastic-bar'], e: { '40.5,8.5': [0, -1, 100, 1] } }));
  const o = { lacking: { 'cannon-shell': 8 }, bag: [{ name: 'steel-plate', count: 16 }], recipes, memory, from, tick, making: (r: string) => new Details(dir).making(r) };
  const chest = (items: Record<string, number>) => ({ name: 'iron-chest', x: 3, y: 4, items, tick });
  const text = kitPlaces({ ...o, chests: [chest({ 'plastic-bar': 30 })] });
  assert.match(text, /by hand the bag still lacks 16 plastic-bar, 8 explosives\./);
  assert.match(text, /plastic-bar: iron-chest at 3, 4: 30 plastic-bar .*; the chemical-plant at 40\.5, 8\.5 that makes it \(take_from\); the belt at 20\.5, 5\.5 \(plastic-bar on it 2 min ago: clear_belt/);
  assert.match(text, /No place is known for explosives\.$/);
  assert.doesNotMatch(text, /9\.5/);
  assert.match(kitPlaces({ ...o, chests: [chest({ 'cannon-shell': 9 })] }), /^Chests that held some: iron-chest at 3, 4: 9 cannon-shell/);
  assert.match(kitPlaces({ ...o, chests: [], bag: [{ name: 'steel-plate', count: 16 }, { name: 'plastic-bar', count: 16 }, { name: 'explosives', count: 8 }] }), /^Your bag holds all that crafting cannon-shell takes\.$/);
});
