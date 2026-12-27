// The look at the makers of a short item (held-makers.ts): fake hands, a fake bridge that answers the makers read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookAtHeld } from '../../src/held-makers.ts';
import { productionLook } from '../../src/run.ts';

type Box = { left_top: { x: number; y: number }; right_bottom: { x: number; y: number } };
const ITEM = 'rocket-fuel';
/** Three groups far apart, the largest first: at x 0, 200 and 400. */
const MAKERS = [0, 4, 8, 200, 204, 400].map((x) => ({ name: 'assembling-machine-2', x, y: 0, status: 'full_output' }));

function fake() {
  const looked: number[] = [], filters: (string | undefined)[] = [];
  let closed = 0;
  const hands = {
    name: 'a1',
    bridge: { raw: async ({ code }: { code: string }) => {
      const a = JSON.parse(/\[==\[(.*?)\]==\]/s.exec(code)![1]!) as { box?: Box };
      return { ok: true, result: JSON.stringify({ makers: MAKERS.filter((m) => !a.box || (m.x >= a.box.left_top.x && m.x <= a.box.right_bottom.x)) }) };
    } },
    looks: { map: async (box: Box) => { looked.push(box.left_top.x); return { ok: true, value: { rect: box } }; } },
    closeMap: async () => { closed++; },
  } as unknown as Parameters<typeof lookAtHeld>[0];
  const stops = async (_b: unknown, _p: string, _box: Box, item?: string) => {
    filters.push(item);
    return { stops: [{ full: true, item: ITEM, at: { k: 'off' as const, name: 'transport-belt', x: 1, y: 2 }, machines: [] }], steps: 1 };
  };
  return { hands, stops, looked, filters, closed: () => closed };
}

test('every group is looked at, the causes of this item are asked for, and the map is closed', async () => {
  const f = fake(), got = await lookAtHeld(f.hands, ITEM, { stops: f.stops });
  assert.equal(got!.makers.length, 6);
  assert.equal(got!.stops.length, 3);
  assert.deepEqual(f.filters, [ITEM, ITEM, ITEM]);
  assert.deepEqual([f.looked.length, f.closed()], [3, 1]);
});

test('an attack that starts after group 1: groups 2 and 3 are not looked at, and the map is closed', async () => {
  const f = fake();
  let got: Awaited<ReturnType<typeof lookAtHeld>>;
  const calm = { tick: 100, alerts: [], enemies: [], health: 1 };
  await productionLook({
    self: async () => ({ opened: 'none', cursor: null, cursor_ghost: null }) as never, routine: () => false, trouble: () => false,
    combat: async () => (f.looked.length ? { ...calm, alerts: [{ type: 'entity_under_attack', tick: 100 }] } : calm) as never,
    look: async (_frame, busy) => { got = await lookAtHeld(f.hands, ITEM, { stops: f.stops, stop: busy }); },
  })(['10m']);
  assert.deepEqual([f.looked.length, f.closed()], [1, 1]);
  assert.equal(got!.makers.length, 3);
});
