// Unit: a plan's belt that begins one empty tile behind a standing belt of the same line is told as a gap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { beltGaps } from '../../src/routines/build-plan.ts';

const standing = (direction: number) => ({ name: 'a1', bridge: { raw: async () => ({ ok: true, result: JSON.stringify([{ type: 'transport-belt', direction, tiles: [{ x: 9, y: 180 }], items: [], from: [] }]) }) } }) as any;
const part = { name: 'transport-belt', tiles: [{ x: 11, y: 180 }], d: 'east' as const };

test('the missing tile between the standing end and the first belt is named', async () => {
  assert.deepEqual(await beltGaps(standing(4), [part], new Set()), ['standing belt ends at 9.5,180.5, your first belt is at 11.5,180.5: 10.5,180.5 is missing']);
  assert.deepEqual(await beltGaps(standing(0), [part], new Set()), []); // it runs another way
  assert.deepEqual(await beltGaps(standing(4), [part, { ...part, tiles: [{ x: 10, y: 180 }] }], new Set()), []);
});
