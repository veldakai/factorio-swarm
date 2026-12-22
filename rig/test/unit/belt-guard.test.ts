// Unit: the check on standing belts around a belt tool, against a fake world (no game).
import test from 'node:test';
import assert from 'node:assert/strict';
import { damage, guardBelts, type MendHands, type Stood } from '../../src/routines/belt-guard.ts';
import { clearBelt, type ClearHands } from '../../src/routines/clear-belt.ts';

const DIR = { north: 0, east: 4, south: 8, west: 12 } as const;
const key = (p: { x: number; y: number }) => `${Math.floor(p.x)},${Math.floor(p.y)}`;
type B = { x: number; y: number; d: number };

/** Plain belts by tile. place() as the game does it: a belt clicked onto a standing one turns it and takes no item. */
function world(list: B[], o: { missBy?: { x: number; y: number }; noRotate?: boolean } = {}) {
  const belts = new Map(list.map((b) => [key(b), { ...b }]));
  const stood = () => [...belts.values()].map((b) => ({ x: b.x, y: b.y, name: 'transport-belt', d: b.d, to: [] }));
  let miss = o.missBy;
  const hands = {
    name: 'a1',
    bridge: { raw: async (r: { code: string }) => {
      if (r.code.includes('stood = true')) return { ok: true, result: JSON.stringify({ stood: true, belts: stood() }) };
      const path = [...belts.values()].filter((b) => b.y === 0.5 + 88).map((b) => ({ ...b, name: 'transport-belt' }));
      return { ok: true, result: JSON.stringify({ path, load: {} }) };
    } },
    place: async (_n: string, p: { x: number; y: number }, opts: { direction: keyof typeof DIR }) => {
      const t = miss ? { x: p.x + miss.x, y: p.y + miss.y } : p;
      miss = undefined; // one click goes astray
      const there = belts.get(key(t));
      if (there) there.d = DIR[opts.direction]; else belts.set(key(t), { x: t.x, y: t.y, d: DIR[opts.direction] });
      return there || t !== p ? { ok: false, reason: 'not placed (blocked or out of reach)' } : { ok: true, entity: {} };
    },
    rotateEntity: async (e: { position: { x: number; y: number } }, d: keyof typeof DIR) => {
      if (o.noRotate) return { ok: false, reason: 'out of reach' };
      belts.get(key(e.position))!.d = DIR[d];
      return { ok: true, entity: e };
    },
    pickUpEntity: async (e: { position: { x: number; y: number } }) => { belts.delete(key(e.position)); return { ok: true, gained: {} }; },
    self: async () => ({ inventory: [{ name: 'transport-belt', count: 9 }], cursor: null }),
    walkTo: async () => ({ ok: true }), closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => {},
    nearby: async (_r: number) => stood().map((b) => ({ name: b.name, position: { x: b.x, y: b.y }, direction: b.d })),
  };
  return { hands: hands as unknown as ClearHands & MendHands, belts };
}
// the recorded case: the new belt's first tile 21.5,88.5 (north) and the plate belt one row below, running east
const scene = [{ x: 21.5, y: 88.5, d: DIR.north }, { x: 21.5, y: 89.5, d: DIR.east }, { x: 22.5, y: 89.5, d: DIR.east }, { x: 23.5, y: 89.5, d: DIR.east }];
const tileA = { x: 21.5, y: 88.5 };

test('clearBelt: a relay click that lands on a standing belt turns it; it is turned back and the result says so', async () => {
  const w = world(scene, { missBy: { x: 1, y: 1 } });
  const r = await clearBelt(w.hands, tileA, tileA);
  assert.equal(w.belts.get('22,89')!.d, DIR.east);
  assert.deepEqual(r.belts_repaired?.map((b) => [b.x, b.y, b.must_face]).sort(([a], [b]) => Number(b) - Number(a)), [[22.5, 89.5, 'east'], [21.5, 88.5, 'north']]);
  assert.equal(r.ok, false, 'the pick-up and relay did fail');
  assert.equal(w.belts.get('21,88')!.d, DIR.north, 'the open tile was laid again');
});

test('clearBelt: what cannot be turned back: ok false with the tile and the direction it must have', async () => {
  const w = world(scene, { missBy: { x: 1, y: 1 }, noRotate: true });
  const r = await clearBelt(w.hands, tileA, tileA);
  assert.ok(!r.ok);
  assert.match(r.reason, /A STANDING BELT IS BROKEN.*at 22.5, 89.5 was turned to face north and must face east/);
  assert.deepEqual(r.belts_broken?.map((b) => [b.x, b.y, b.must_face]), [[22.5, 89.5, 'east']]);
});

test('guardBelts: an ok call that turned a belt it did not mean to is repaired; its own tile is left alone', async () => {
  const w = world(scene);
  const r = await guardBelts(w.hands, [tileA], async () => { w.belts.get('21,88')!.d = DIR.west; w.belts.get('23,89')!.d = DIR.south; return { ok: true }; });
  assert.ok(r.ok);
  assert.equal(w.belts.get('23,89')!.d, DIR.east);
  assert.equal(w.belts.get('21,88')!.d, DIR.west);
});

test('damage: gone, and no longer leading into the next; unchanged is nothing', () => {
  const a: Stood = { x: 1.5, y: 0.5, name: 'transport-belt', d: 4, to: [{ x: 2.5, y: 0.5 }] }, b: Stood = { x: 2.5, y: 0.5, name: 'transport-belt', d: 4, to: [] };
  assert.deepEqual(damage([a, b], [a, b], []), []);
  assert.deepEqual(damage([a, b], [{ ...a, to: [] }, b], []).map((x) => x.problem), ['no longer leads into 2.5, 0.5']);
  assert.deepEqual(damage([a, b], [{ ...a, to: [] }], []).map((x) => x.problem), ['no longer leads into 2.5, 0.5', 'is gone']);
  assert.deepEqual(damage([a, b], [{ ...a, to: [] }], [{ x: 2.5, y: 0.5 }]), [], 'the call meant to change that tile');
});
