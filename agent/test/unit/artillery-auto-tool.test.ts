// artillery_auto as a model calls it: arguments reach the routine, a dry run changes nothing and is no work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artilleryAutoTool, nestsInRange } from '../../src/artillery-auto-tool.ts';
import { madeAChange } from '../../src/team.ts';
import { validateInput } from '../../src/tools.ts';
import type { Message } from '../../src/model.ts';

const hands = { looks: { changed: () => {} } } as any;

test('on reaches the routine, a dry run only looks, a wrong value changes nothing', async () => {
  const got: unknown[] = [];
  const t = artilleryAutoTool((async (_h: unknown, o: unknown) => { got.push(o); return { ok: true }; }) as never);
  assert.equal(validateInput(t.input_schema, { x: 1, y: 2, on: false }), null);
  await t.run(hands, { x: 1, y: 2, on: false }, {} as never);
  await t.run(hands, { x: 1, y: 2, on: true, dry_run: true }, {} as never);
  assert.deepEqual((got as { at: unknown; on: unknown; nests: unknown }[]).map((o) => [o.at, o.on, typeof o.nests]), [[{ x: 1, y: 2 }, false, 'function'], [{ x: 1, y: 2 }, undefined, 'function']]);
  assert.match((await t.run(hands, { x: 1, y: 2, on: 'maybe' }, {} as never) as any).reason, /nothing was changed/);
  assert.equal(got.length, 2);
});

test('artillery_auto is a changing tool; its dry run is not', () => {
  const turn = (input: Record<string, unknown>): Message[] => [
    { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'artillery_auto', input }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: '{"ok":true}' }] },
  ] as Message[];
  assert.equal(madeAChange(turn({ x: 1, y: 2, on: false })), true);
  assert.equal(madeAChange(turn({ x: 1, y: 2, on: false, dry_run: true })), false);
});

// A map window that shows at most `widest` tiles a side, over a ground with one visible nest.
function map(nest: { x: number; y: number }, widest = 1000, fail?: string) {
  const looked: number[] = [];
  let box = { left_top: { x: 0, y: 0 }, right_bottom: { x: 0, y: 0 } };
  const bridge = { raw: async () => {
    const inside = nest.x >= box.left_top.x && nest.x < box.right_bottom.x && nest.y >= box.left_top.y && nest.y < box.right_bottom.y;
    return { ok: true, result: JSON.stringify({ tick: 1, nests: inside ? [{ ...nest, worm: false }] : {}, own: {}, polluted: {}, turrets: {} }) };
  } };
  const looks = { p: { bridge, name: 'a' }, map: async (area: typeof box) => {
    looked.push(area.right_bottom.x - area.left_top.x);
    if (fail) return { ok: false, reason: fail };
    if (area.right_bottom.x - area.left_top.x > widest) return { ok: false, reason: 'area does not fit the map window' };
    box = area;
    return { ok: true, value: { rect: area } };
  } };
  return { h: { looks } as any, looked };
}

test('the nest look covers the whole range: a visible nest 180 tiles off is found', async () => {
  const f = map({ x: 180, y: 0 });
  assert.deepEqual(await nestsInRange(f.h, { x: 0, y: 0 }, 224), [{ x: 180, y: 0 }]);
  assert.equal(f.looked.length, 1);
});

test('a range the map window cannot hold is looked at in parts, and a part not read is named', async () => {
  const parts = map({ x: -180, y: 180 }, 300);
  assert.deepEqual(await nestsInRange(parts.h, { x: 0, y: 0 }, 224), [{ x: -180, y: 180 }]);
  assert.equal(parts.looked.length, 5);
  await assert.rejects(nestsInRange(map({ x: 0, y: 0 }, 1000, 'the map did not open').h, { x: 0, y: 0 }, 224), /the part from -224, -224 to 225, 225 was not read: the map did not open/);
});
