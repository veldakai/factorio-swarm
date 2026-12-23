// Unit: panning the map ends when the target is near the middle, also when the last short drags move the map only a little.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Looks } from '../../src/looks.ts';

/** A map of 2 points per tile; a drag shorter than `dead` points moves the centre by one tile only. */
function fake(dead: number, lost: (dx: number, dy: number, x: number, y: number) => boolean = () => false) {
  const c = { x: 0, y: 0 };
  let drags = 0;
  const p = {
    name: 't', window: { w: 1280, h: 720 }, ptsPerTile: () => 2,
    view: async () => ({ position: { ...c }, zoom: 1, render_mode: 'chart' }),
    seq: async (steps: { op: string; x?: number; y?: number }[]) => {
      drags++;
      const m = steps.filter((s) => s.op === 'mouse_move'), a = m[0]!, b = m.at(-1)!;
      const dx = b.x! - a.x!, dy = b.y! - a.y!;
      if (lost(dx, dy, a.x!, a.y!)) return;
      if (Math.hypot(dx, dy) < dead) { c.x += drags % 2 ? 1 : -1; return; }
      c.x -= dx / 2; c.y -= dy / 2;
    },
    call: async () => ({}),
    until: async (read: () => Promise<unknown>, cond: (v: unknown) => boolean) => { const value = await read(); return { held: cond(value), value }; },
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

test('short drags that the game takes as clicks move nothing: near the middle is good enough at once', async () => {
  const f = fake(0, (dx, dy) => Math.hypot(dx, dy) < 40);
  assert.deepEqual(await f.looks.panTo({ x: 10, y: 5 }), { ok: true });
  assert.equal(f.drags(), 1);
});

test('a drag lost to something under the middle of the map starts elsewhere the next time, inside the window', async () => {
  const at: number[][] = [];
  const f = fake(0, (_dx, _dy, x, y) => { at.push([x, y]); return Math.hypot(x - 640, y - 360) < 20; });
  assert.deepEqual(await f.looks.panTo({ x: 100, y: -90 }), { ok: true });
  assert.ok(at.every(([x, y]) => x! > 0 && x! < 1280 && y! > 0 && y! < 720), JSON.stringify(at));
});

test('a map that never moves is reported', async () => {
  const f = fake(0, () => true);
  assert.equal((await f.looks.panTo({ x: 100, y: 0 })).reason, 'map did not pan: it got 0 tiles and is 100 tiles short of 100,0');
});

test('a map that shows each drag 1.5 s late, as after a planet was made: each drag waits for its own effect, none is planned from the one before', async () => {
  const c = { x: 0, y: 0 }, drags: number[][] = [], k = 5;
  let clock = 0;
  const due: { at: number; x: number; y: number }[] = [];
  const looks = Object.create(Looks.prototype) as any, now = Date.now;
  const view = async () => { while (due.length && due[0]!.at <= clock) { const d = due.shift()!; c.x += d.x; c.y += d.y; } return { position: { ...c }, zoom: 0.157, render_mode: 'chart' }; };
  looks.p = {
    name: 't', window: { w: 1280, h: 720 }, ptsPerTile: () => k, view, call: async () => ({}),
    seq: async (steps: { op: string; x?: number; y?: number }[]) => { const m = steps.filter((s) => s.op === 'mouse_move'), a = m[0]!, b = m.at(-1)!; clock += 250; drags.push([b.x! - a.x!, b.y! - a.y!]); due.push({ at: clock + 1500, x: -(b.x! - a.x!) / k, y: -(b.y! - a.y!) / k }); },
    until: async (read: () => Promise<unknown>, cond: (v: unknown) => boolean, ms: number) => { for (const end = clock + ms; ;) { const value = await read(); if (cond(value)) return { held: true, value }; if (clock > end) return { held: false, value }; clock += 50; } },
  };
  Date.now = () => clock;
  try { assert.deepEqual(await looks.panTo({ x: 21, y: 98 }), { ok: true }); } finally { Date.now = now; }
  assert.equal(drags.length, 2, JSON.stringify(drags));
  assert.ok(Math.hypot(c.x - 21, c.y - 98) < 2, JSON.stringify(c));
});
