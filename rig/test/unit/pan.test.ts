// Unit: panning the map ends when the target is near the middle, also when the last short drags move the map only a little.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Looks } from '../../src/looks.ts';

/** A map of 2 points per tile; a drag shorter than `dead` points moves the centre by one tile only. */
function fake(dead: number) {
  const c = { x: 0, y: 0 };
  let drags = 0;
  const p = {
    name: 't', window: { w: 1280, h: 720 }, ptsPerTile: () => 2,
    view: async () => ({ position: { ...c }, zoom: 1, render_mode: 'chart' }),
    seq: async (steps: { op: string; x?: number; y?: number }[]) => {
      drags++;
      const m = steps.filter((s) => s.op === 'mouse_move'), a = m[0]!, b = m.at(-1)!;
      const dx = b.x! - a.x!, dy = b.y! - a.y!;
      if (Math.hypot(dx, dy) < dead) { c.x += drags % 2 ? 1 : -1; return; }
      c.x -= dx / 2; c.y -= dy / 2;
    },
    call: async () => ({}),
    until: async (read: () => Promise<unknown>) => ({ held: true, value: await read() }),
  };
  const looks = Object.create(Looks.prototype) as any;
  looks.p = p;
  return { looks, c, drags: () => drags };
}

test('a far target is reached exactly when every drag works', async () => {
  const f = fake(0);
  assert.deepEqual(await f.looks.panTo({ x: 400, y: -90 }), { ok: true });
  assert.ok(Math.hypot(f.c.x - 400, f.c.y + 90) < 2);
});

test('short drags that do not close the last tiles: near the middle is good enough', async () => {
  const f = fake(30);
  assert.deepEqual(await f.looks.panTo({ x: 10, y: 5 }), { ok: true });
  assert.ok(f.drags() <= 5, String(f.drags()));
});
