import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artilleryAuto, type GunAutoHands } from '../../src/routines/artillery-auto.ts';

const box = (x: number, y: number) => ({ name: 'artillery-turret', position: { x, y }, box: { left_top: { x: x - 1.5, y: y - 1.5 }, right_bottom: { x: x + 1.5, y: y + 1.5 } } });
function gun(o: { on?: boolean; none?: boolean; deaf?: boolean; far?: boolean; guns?: [number, number][] } = {}) {
  const s = { on: o.on ?? true, open: false, clicks: 0, walks: 0 };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 1 }, closeMap: async () => ({ ok: true }),
    view: async () => ({ surface: 'gleba' }), walkTo: async () => { s.walks++; return { ok: true }; },
    nearby: async () => (o.none ? [] : (o.guns ?? [[1, 2]]).map(([x, y]) => ({ ...box(x, y), reachable: !o.far }))),
    openEntity: async () => { if (o.far) return { ok: false, reason: 'out of reach' }; s.open = true; return { ok: true, opened: {} }; }, closeGui: async () => { s.open = false; return { ok: true }; },
    click: async () => { s.clicks++; if (!o.deaf) s.on = !s.on; },
    until: async (read: () => Promise<unknown>, ok: (v: any) => boolean) => { for (let i = 0; ; i++) { const value = await read(); if (ok(value) || i > 3) return { held: ok(value), value }; } },
    bridge: { raw: async (q: { op: string }) => {
      if (q.op === 'gui') return { ok: true, widgets: [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1], ['12ContainerGui', 364, 124, 552, 413, 1, 0, 0], ['N4agui12VerticalFlowE', 651, 153, 250, 367, 2, 0, 1], ['12StatusWidget', 651, 153, 48, 12, 3, 0, 2], ['N4agui8CheckBoxE', 651, 271, 65, 12, 3, 1, 2]] };
      return { ok: true, result: JSON.stringify(s.open ? { x: 1, y: 2, on: s.on, shells: 4, range: 224 } : {}) };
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

test('a gun out of reach that the map does not open is refused in a sentence and nobody walks', async () => {
  const f = gun({ far: true });
  const r = await artilleryAuto(f.h, { at, on: false });
  assert.match(r.reason!, /the artillery turret at 1, 2 on gleba is out of reach and the map does not open it: .+Nobody walked/);
  assert.deepEqual([r.ok, f.s.walks, f.s.clicks, r.gun], [false, 0, 0, { x: 1, y: 2, planet: 'gleba' }]);
});

test('the answer names the gun by x, y and planet', async () => {
  const r = await artilleryAuto(gun({ guns: [[1, 2], [4, 2]] }).h, { at, on: false });
  assert.deepEqual(r.gun, { x: 1, y: 2, planet: 'gleba' });
  assert.match(r.line!, /artillery turret at 1, 2 on gleba/i);
});

test('a point in no box with two guns near is refused, naming both', async () => {
  const f = gun({ guns: [[0, 0], [5, 0]] });
  const r = await artilleryAuto(f.h, { at: { x: 2.5, y: 0 }, on: false });
  assert.match(r.reason!, /2 artillery turrets are near 2\.5, 0, at 0, 0 and 5, 0/);
  assert.equal(f.s.clicks, 0);
});

test('a dry run states shells, automatic range and the nests known inside it, each once', async () => {
  // exactly at the range counts, beyond it does not
  let asked = 0;
  const nests = async (_g: unknown, _p: string, range: number) => (asked = range, [{ x: 225, y: 2 }, { x: 225, y: 2 }, { x: 11, y: 2 }, { x: 226, y: 2 }]);
  const r = await artilleryAuto(gun().h, { at, nests });
  assert.deepEqual([r.shells, r.range, r.nests_known, asked], [4, 224, 2, 224]);
  assert.match(r.line!, /4 shells in it, shoots by itself to 224 tiles, 2 enemy nests and worms inside that range in sight now or remembered \(fogged ones you have never seen are missing/);
  const lost = await artilleryAuto(gun().h, { at, nests: async () => { throw new Error('no map'); } });
  assert.deepEqual([lost.ok, lost.nests_known], [true, undefined]);
  assert.match(lost.line!, /could not be counted \(no map\)/);
});
