// Unit: the ground of a ready base's groups that do not stand yet is kept free by the lines (rig/src/routines/reserved.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../src/memory.ts';
import { reservedGround } from '../../src/routines/reserved.ts';
import { keyOf, readBase, type Base } from '../../src/routines/base-plan.ts';
import { cellAt, groundOf, opensPair, parts, routeBelt, TAKEN } from '../../src/routines/belt-route.ts';

import { protosOf } from './base-protos.ts';

const P = (x: number, y: number) => ({ x, y });
const base = readBase('vulcanus-first') as Base;
/** A player whose memory has these anchors. */
function hands(surface: string, places: Record<string, { x: number; y: number }>) {
  const memory = new Memory();
  for (const [a, p] of Object.entries(places)) memory.remember('base', keyOf(base, a), p, { tick: 1, wall: 1 });
  let asked = 0;
  const h: any = { name: 'a1', looks: { memory }, self: async () => ({ surface }), bridge: { raw: async (r: any) => {
    asked++;
    return { ok: true, result: JSON.stringify(protosOf(JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]).names)) };
  } } };
  return { h, asked: () => asked };
}
const chem = P(0.5, 0.5);

test('no anchor remembered, or another surface: nothing is asked and nothing is kept free', async () => {
  const none = hands('vulcanus', {}), other = hands('nauvis', { chem });
  assert.equal(await reservedGround(none.h, []), undefined);
  assert.equal(await reservedGround(other.h, []), undefined);
  assert.deepEqual([none.asked(), other.asked()], [0, 0]);
});

test('a belt across the chemistry goes round the groups that do not stand yet, and its own end stays free', async () => {
  const { h } = hands('vulcanus', { chem }), A = P(-20, 0), B = P(30, 0), g = groundOf(-40, -50, 100, 100);
  const kept = (await reservedGround(h, [A, B]))!;
  const straight = routeBelt(A, B, g, { underground: 4 }), round = routeBelt(A, B, kept.on(g), { underground: 4 });
  assert.ok(straight.ok && round.ok);
  assert.ok(kept.under(straight.entities).includes('plastic'));
  assert.deepEqual(kept.under(round.entities), []);
  assert.equal(cellAt(g, P(0, 0)), 0); // the ground looked at is left as it was
  // Where the coal belt ends: taken for others, free for itself.
  const coal = (await reservedGround(h, [A, P(1, -16)]))!;
  assert.deepEqual([cellAt(kept.on(g), P(1, -16)) & TAKEN, cellAt(coal.on(g), P(1, -16)) & TAKEN], [TAKEN, 0]);
});

test('a pipe keeps a tile off what will hold a fluid, a belt does not', async () => {
  const { h } = hands('vulcanus', { chem }), g = groundOf(-40, -50, 100, 100);
  const belt = (await reservedGround(h, []))!.on(g), pipe = (await reservedGround(h, [], { reach: 10 }))!.on(g);
  // The refinery at -1,-5 takes x -3 to 1.
  assert.deepEqual([cellAt(belt, P(-3, -5)) & TAKEN, cellAt(pipe, P(-3, -5)) & TAKEN], [TAKEN, TAKEN]);
  assert.deepEqual([cellAt(belt, P(-6, 0)) & TAKEN, cellAt(pipe, P(-6, 0)) & TAKEN], [0, 0]);
  assert.deepEqual([cellAt(belt, P(-3, 1)) & TAKEN, cellAt(pipe, P(-3, 1)) & TAKEN], [0, TAKEN]); // beside the pipe at -2,1
});

test('a list is never cut between the two ends of a pipe-to-ground pair', () => {
  const r = routeBelt(P(0, 0), P(200, 0), groundOf(-5, -5, 220, 11), { pipe: true, underground: 9 });
  assert.ok(r.ok);
  for (const size of [2, 3, 4, 5, 7, 24]) {
    const cut = parts(r.entities, size);
    assert.deepEqual(cut.flat(), r.entities);
    for (let i = 0, n = 0; i < cut.length - 1; i++) { n += cut[i]!.length; assert.ok(!opensPair(r.entities, n - 1), `size ${size}, after ${n}`); }
  }
});
