// Unit: a far target is reached by zooming the map out, dragging and zooming back, and the zoom afterwards is what it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Looks } from '../../src/looks.ts';

/** A 1280x720 map at `zoom` (32 points per tile at zoom 1), centred on 0,0. `lost` drags move nothing; the centre stays inside `edge`. */
function fake(zoom: number, lost = 0, edge = Infinity) {
  const c = { x: 0, y: 0 };
  const s = { zoom, drags: 0, wheels: 0 };
  const p = {
    name: 't', window: { w: 1280, h: 720 }, ptsPerTile: (v: { zoom: number }) => 32 * v.zoom,
    view: async () => ({ position: { ...c }, zoom: s.zoom, render_mode: 'chart' }),
    zoom: async (n: number) => { s.wheels++; s.zoom = Math.min(3, s.zoom * 2 ** (n / 3)); return { ok: true, zoom: s.zoom }; },
    seq: async (steps: { op: string; x?: number; y?: number }[]) => {
      if (s.drags++ < lost) return;
      const m = steps.filter((x) => x.op === 'mouse_move'), a = m[0]!, b = m.at(-1)!;
      const to = (n: number) => Math.max(-edge, Math.min(edge, n));
      c.x = to(c.x - (b.x! - a.x!) / (32 * s.zoom));
      c.y = to(c.y - (b.y! - a.y!) / (32 * s.zoom));
    },
    call: async () => ({}),
    until: async (read: () => Promise<unknown>, cond: (v: unknown) => boolean) => { const value = await read(); return { held: cond(value), value }; },
  };
  const looks = Object.create(Looks.prototype) as any;
  looks.p = p;
  return { looks, c, s };
}

for (const tiles of [20, 150, 300]) {
  test(`${tiles} tiles from a map zoomed far in: there in a few drags, at the same zoom`, async () => {
    const f = fake(3);
    assert.deepEqual(await f.looks.panTo({ x: tiles * 0.8, y: tiles * 0.6 }), { ok: true });
    assert.ok(Math.hypot(f.c.x - tiles * 0.8, f.c.y - tiles * 0.6) < 2);
    assert.ok(f.s.drags <= 9, String(f.s.drags));
    assert.ok(Math.abs(f.s.zoom - 3) < 0.01, String(f.s.zoom));
  });
}

test('an area without size asks for a finite number of wheel notches', async () => {
  const f = fake(0.25);
  const asked: number[] = [];
  const zoom = f.looks.p.zoom;
  f.looks.p.zoom = (n: number) => { asked.push(n); return zoom(n); };
  const at = { x: 5, y: 5 };
  assert.deepEqual(await f.looks.zoomToFit({ left_top: at, right_bottom: at }), { ok: true });
  assert.deepEqual(asked, [24]);
  assert.equal(f.s.zoom, 3);
});

test('a lost first drag on a far target is dragged again', async () => {
  const f = fake(2, 1);
  assert.deepEqual(await f.looks.panTo({ x: 150, y: 0 }), { ok: true });
  assert.ok(Math.abs(f.c.x - 150) < 2);
  assert.ok(Math.abs(f.s.zoom - 2) < 0.01);
});

test('a target beyond where the map goes: the reason says how far it got, and the zoom is put back', async () => {
  const f = fake(1, 0, 100);
  const r = await f.looks.panTo({ x: 300, y: 0 });
  assert.match(r.reason, /it got 100 tiles and is 200 tiles short of 300,0/);
  assert.ok(Math.abs(f.s.zoom - 1) < 0.01, String(f.s.zoom));
});
