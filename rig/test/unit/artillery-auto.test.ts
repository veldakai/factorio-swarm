import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artilleryAuto, type GunAutoHands } from '../../src/routines/artillery-auto.ts';

function gun(o: { on?: boolean; none?: boolean; deaf?: boolean } = {}) {
  const s = { on: o.on ?? true, open: false, clicks: 0 };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 1 }, closeMap: async () => ({ ok: true }),
    nearby: async () => (o.none ? [] : [{ name: 'artillery-turret', position: { x: 1, y: 2 }, reachable: true }]),
    openEntity: async () => { s.open = true; return { ok: true, opened: {} }; }, closeGui: async () => { s.open = false; return { ok: true }; },
    click: async () => { s.clicks++; if (!o.deaf) s.on = !s.on; },
    until: async (read: () => Promise<unknown>, ok: (v: any) => boolean) => { for (let i = 0; ; i++) { const value = await read(); if (ok(value) || i > 3) return { held: ok(value), value }; } },
    bridge: { raw: async (q: { op: string }) => {
      if (q.op === 'gui') return { ok: true, widgets: [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1], ['12ContainerGui', 364, 124, 552, 413, 1, 0, 0], ['N4agui12VerticalFlowE', 651, 153, 250, 367, 2, 0, 1], ['12StatusWidget', 651, 153, 48, 12, 3, 0, 2], ['N4agui8CheckBoxE', 651, 271, 65, 12, 3, 1, 2]] };
      return { ok: true, result: JSON.stringify(s.open ? { x: 1, y: 2, on: s.on } : {}) };
    } },
  };
  return { h: h as unknown as GunAutoHands, s };
}
const at = { x: 1, y: 2 };

test('the box is switched and read back; the window closes', async () => {
  const f = gun();
  const off = await artilleryAuto(f.h, { at, on: false });
  assert.deepEqual([off.ok, off.was, off.now, f.s.clicks, f.s.open], [true, true, false, 1, false]);
  const on = await artilleryAuto(f.h, { at, on: true });
  assert.deepEqual([on.ok, on.was, on.now], [true, false, true]);
});

test('a box already as wanted, or only looked at, is not clicked', async () => {
  const f = gun({ on: false });
  assert.match((await artilleryAuto(f.h, { at, on: false })).line!, /^nothing to change/);
  assert.equal((await artilleryAuto(f.h, { at })).now, false);
  assert.equal(f.s.clicks, 0);
});

test('no artillery turret there, and a box that does not change, are refused with a sentence', async () => {
  const none = gun({ none: true }), deaf = gun({ deaf: true });
  assert.match((await artilleryAuto(none.h, { at, on: false })).reason!, /no artillery turret stands at 1, 2/);
  const r = await artilleryAuto(deaf.h, { at, on: false });
  assert.deepEqual([r.ok, r.was, r.now, deaf.s.open], [false, true, true, false]);
  assert.match(r.reason!, /the box did not change/);
});
