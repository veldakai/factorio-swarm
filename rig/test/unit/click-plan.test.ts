// The clicks insertInto takes to put many items into a slot (clickPlan), and what it asks of putInSlot for a count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player, clickPlan } from '../../src/player.ts';

const plan = (have: number, n: number, min: number) => clickPlan(have, n, min);

test('the whole hand: one left click after the pick up; half of a stack: one right click and one left', () => {
  assert.deepEqual(plan(100, 100, 100), { cost: 2, half: false, back: 0, singles: 0 });
  assert.deepEqual(plan(100, 60, 48), { cost: 2, half: true, back: 0, singles: 0 });
  assert.deepEqual(plan(25, 13, 13), { cost: 2, half: true, back: 0, singles: 0 }); // half rounds up
});

test('an exact count: surplus goes back one by one, or singles go in, whichever is fewer', () => {
  assert.deepEqual(plan(100, 40, 40), { cost: 12, half: true, back: 10, singles: 0 });
  assert.deepEqual(plan(100, 3, 3), { cost: 4, half: false, back: 0, singles: 3 });
});

test('a quarter: half the stack, then one by one back to the count', () => {
  assert.deepEqual(plan(100, 30, 24), { cost: 22, half: true, back: 20, singles: 0 });
});

/** insertInto with a count against a fake putInSlot that moves what `take` says of each ask. */
async function ask(role: 'contents' | 'input', count: number, take: (n: number, min: number) => number) {
  const asked: [number, number][] = [];
  let held = 200;
  const p: any = Object.create(Player.prototype);
  const inventories = role === 'contents' ? { contents: { size: 4, items: [] } } : { input: { size: 1, items: [] } };
  Object.assign(p, {
    bridge: { raw: async () => ({ ok: true, result: '{"fuel":false,"stack":100}' }) },
    inReach: async () => ({ ok: true, entity: {} }),
    loadGun: async () => ({ ok: true, loaded: 0 }), // hand-out.test.ts
    held: async () => held,
    openEntity: async () => ({ ok: true, opened: { type: 'furnace', inventories } }),
    closeGui: async () => ({ ok: true }),
    clearCursor: async () => ({ ok: true }),
    putInSlot: async (_e: unknown, _r: string, _s: number, o: { n: number; min: number }) => {
      asked.push([o.n, o.min]);
      const k = take(o.n, o.min);
      held -= k;
      return { ok: true, item: 'x', count: k };
    },
  });
  const r = await p.insertInto({ name: role === 'contents' ? 'cargo-wagon' : 'stone-furnace', position: { x: 0, y: 0 } }, 'x', count);
  return { r, asked };
}

test('a machine slot may end a fifth short from 20 on; below 20 and in a container the count is exact', async () => {
  assert.deepEqual((await ask('input', 20, (_n, min) => min)).asked, [[20, 16]]);
  assert.deepEqual((await ask('input', 19, (_n, min) => min)).asked, [[19, 19]]);
  assert.deepEqual((await ask('contents', 40, (n) => n)).asked, [[40, 40]]);
});

test('a short first part is followed by the rest, until the least allowed is in', async () => {
  const { r, asked } = await ask('input', 60, (n) => Math.min(n, 30));
  assert.deepEqual(asked, [[60, 48], [30, 18]]);
  assert.deepEqual(r, { ok: true, moved: 60, requested: 60 });
});
