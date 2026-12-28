// Unit: the pipe side of the pure router: long pipe-to-ground pairs, single pipes at ends and corners, facings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { WHAT } from '../../src/routines/pipe-route.ts';
import { hasLua } from './lua-fake.ts';
import { groundOf, mark, routeBelt, TAKEN, type Route } from '../../src/routines/belt-route.ts';

const P = (x: number, y: number) => ({ x, y });
const good = (r: ReturnType<typeof routeBelt>): Route => { assert.ok(r.ok, JSON.stringify(r)); return r; };
const tile = (e: { x: number; y: number }) => P(Math.floor(e.x), Math.floor(e.y));

test('a long straight pipe: pairs at the full reach, plain pipes at both ends, the mouths face outwards', () => {
  const r = good(routeBelt(P(0, 0), P(100, 0), groundOf(-5, -5, 120, 20), { pipe: true, underground: 9 }));
  assert.equal(r.entities[0].name, 'pipe');
  assert.equal(r.entities.at(-1)!.name, 'pipe');
  assert.deepEqual([tile(r.entities[0]), tile(r.entities.at(-1)!)], [P(0, 0), P(100, 0)]);
  assert.ok(r.bill['pipe'] <= 12 && r.bill['pipe-to-ground'] <= 20, JSON.stringify(r.bill));
  for (let i = 0; i < r.entities.length - 1; i++) {
    const a = r.entities[i], b = r.entities[i + 1], step = tile(b).x - tile(a).x;
    if (a.name === 'pipe-to-ground' && a.direction === 'west') { // the entrance of a pair going east
      assert.deepEqual([b.name, b.direction], ['pipe-to-ground', 'east']);
      assert.ok(step >= 2 && step <= 10, `ends ${step} apart`);
    } else assert.equal(step, 1);
  }
});

test('a corner is a plain pipe, a wall is passed under, a wall wider than a pair is gone round', () => {
  const g = groundOf(-5, -20, 50, 40);
  for (let y = -10; y <= 10; y++) mark(g, P(15, y), TAKEN);
  const r = good(routeBelt(P(0, 0), P(30, 8), g, { pipe: true, underground: 9 }));
  for (const e of r.entities) assert.ok(tile(e).x !== 15 || tile(e).y < -10 || tile(e).y > 10, 'nothing on the wall');
  assert.equal(r.turns, 1);
  const thick = groundOf(-5, -20, 50, 40);
  for (let x = 10; x <= 22; x++) for (let y = -10; y <= 10; y++) mark(thick, P(x, y), TAKEN);
  assert.ok(good(routeBelt(P(0, 0), P(30, 0), thick, { pipe: true, underground: 9 })).turns >= 2);
});

test('a tile with water_tile only (wetland) is ground in the way, told as water; lava and dry land are not water', { skip: !hasLua }, () => {
  const read = (...layers: string[]) => execFileSync('lua', ['-'], { encoding: 'utf8', timeout: 10_000, input: `
helpers = {table_to_json = function(r) return tostring(r.ground) .. ' ' .. tostring(r.water) end}
local A = {player = 'a1', x = 3, y = 4}
local has = {${layers.map((l) => `${l} = true`).join(', ')}}
local tile = {name = 'the-tile', collides_with = function(l) return has[l] == true end}
local s = {find_entities_filtered = function() return {} end, get_tile = function() return tile end}
game = {get_player = function() return {surface = s, force = {is_chunk_charted = function() return true end, is_chunk_visible = function() return true end}} end}
local function read()
${WHAT}
end
io.write(read())` });
  assert.equal(read('water_tile'), 'the-tile true');
  assert.equal(read('water_tile', 'player'), 'the-tile true');
  assert.equal(read('water_tile', 'player', 'lava_tile'), 'the-tile nil');
  assert.equal(read(), 'nil nil');
});
