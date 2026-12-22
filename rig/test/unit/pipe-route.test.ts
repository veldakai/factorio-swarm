// Unit: the pipe side of the pure router: long pipe-to-ground pairs, single pipes at ends and corners, facings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
