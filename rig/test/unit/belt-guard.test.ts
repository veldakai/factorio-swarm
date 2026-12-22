// Unit: the check on standing belts around a belt tool, against a fake world (no game).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Cancelled, stoppable } from '../../src/cancel.ts';
import { brokenSaid, damage, guardBelts, type MendHands, type Stood } from '../../src/routines/belt-guard.ts';
import { clearBelt, type ClearHands } from '../../src/routines/clear-belt.ts';

const DIR = { north: 0, east: 4, south: 8, west: 12 } as const;
const key = (p: { x: number; y: number }) => `${Math.floor(p.x)},${Math.floor(p.y)}`;
type B = { x: number; y: number; d: number; name?: string; pair?: { x: number; y: number } };

/** Plain belts by tile. place() as the game does it: a belt clicked onto a standing one turns it and takes no item. */
function world(list: B[], o: { missBy?: { x: number; y: number }; noRotate?: boolean; others?: { x: number; y: number }[] } = {}) {
  const clicks: string[] = [];
  const belts = new Map(list.map((b) => [key(b), { ...b }]));
  const stood = () => [...belts.values()].map((b) => ({ x: b.x, y: b.y, name: b.name ?? 'transport-belt', d: b.d, to: [], ...(b.pair ? { pair: b.pair } : {}) }));
  let miss = o.missBy;
  const hands = {
    name: 'a1',
    bridge: { raw: async (r: { code: string }) => {
      if (r.code.includes('stood = true')) return { ok: true, result: JSON.stringify({ stood: true, belts: stood(), others: o.others ?? [], reach: 10 }) };
      const path = [...belts.values()].filter((b) => b.y === 0.5 + 88).map((b) => ({ ...b, name: 'transport-belt' }));
      return { ok: true, result: JSON.stringify({ path, load: {} }) };
    } },
    place: async (_n: string, p: { x: number; y: number }, opts: { direction: keyof typeof DIR }) => {
      clicks.push('place');
      const t = miss ? { x: p.x + miss.x, y: p.y + miss.y } : p;
      miss = undefined; // one click goes astray
      const there = belts.get(key(t));
      if (there) there.d = DIR[opts.direction]; else belts.set(key(t), { x: t.x, y: t.y, d: DIR[opts.direction] });
      return there || t !== p ? { ok: false, reason: 'not placed (blocked or out of reach)' } : { ok: true, entity: {} };
    },
    rotateEntity: async (e: { position: { x: number; y: number } }, d: keyof typeof DIR) => {
      clicks.push('rotate');
      if (o.noRotate) return { ok: false, reason: 'out of reach' };
      belts.get(key(e.position))!.d = DIR[d];
      return { ok: true, entity: e };
    },
    pickUpEntity: async (e: { position: { x: number; y: number } }) => { belts.delete(key(e.position)); return { ok: true, gained: {} }; },
    self: async () => ({ inventory: [{ name: 'transport-belt', count: 9 }], cursor: null }),
    walkTo: async () => ({ ok: true }), closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => {},
    nearby: async (_r: number) => stood().map((b) => ({ name: b.name, position: { x: b.x, y: b.y }, direction: b.d })),
  };
  return { hands: hands as unknown as ClearHands & MendHands, belts, clicks };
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

test('the other end of an underground belt turned with it is the work, not damage', async () => {
  const w = world([{ x: 1.5, y: 0.5, d: DIR.east, name: 'underground-belt', pair: { x: 3.5, y: 0.5 } }, { x: 3.5, y: 0.5, d: DIR.east, name: 'underground-belt', pair: { x: 1.5, y: 0.5 } }]);
  const r = await guardBelts(w.hands, [{ x: 1.5, y: 0.5 }], async () => { for (const b of w.belts.values()) b.d = DIR.west; return { ok: true }; });
  assert.deepEqual([r.ok, r.belts_repaired, r.belts_broken, w.clicks], [true, undefined, undefined, []]);
});

test('a tile that holds another belt part now is reported and never placed on', async () => {
  const there: [string, B][] = [
    ['fast-transport-belt', { x: 22.5, y: 89.5, d: DIR.east, name: 'fast-transport-belt' }],
    ['underground-belt', { x: 22.5, y: 89.5, d: DIR.east, name: 'underground-belt' }],
    ['splitter', { x: 22.5, y: 90, d: DIR.east, name: 'splitter' }], // covers 22,89 and 22,90
  ];
  for (const [name, b] of there) {
    const w = world(scene);
    const r = await guardBelts(w.hands, [tileA], async () => { w.belts.delete('22,89'); w.belts.set(key(b), b); return { ok: true }; });
    assert.deepEqual(w.clicks, [], name);
    assert.equal(r.ok, false);
    assert.match((r as unknown as { reason: string }).reason, new RegExp(`left as they are.*at 22.5, 89.5 .*a ${name} stands there now`));
    assert.doesNotMatch((r as unknown as { reason: string }).reason, /Repair it now/);
  }
});

test('a belt another player can build on is left as it is; one just out of reach is mended', async () => {
  for (const [away, mended] of [[10, false], [10.1, true]] as const) {
    const w = world(scene, { others: [{ x: 22.5 + away, y: 89.5 }] });
    const r = await guardBelts(w.hands, [tileA], async () => { w.belts.get('22,89')!.d = DIR.south; return { ok: true }; });
    assert.equal(w.belts.get('22,89')!.d, mended ? DIR.east : DIR.south, String(away));
    assert.equal(r.ok, mended);
    if (!mended) assert.match(brokenSaid(r.belts_broken!), /with another player in reach/);
  }
  const gone = world(scene, { others: [{ x: 22.5, y: 92.5 }] });
  await guardBelts(gone.hands, [tileA], async () => { gone.belts.delete('22,89'); return { ok: true }; });
  assert.deepEqual(gone.clicks, []);
});

test('no mending click after the call was stopped or taken over; the break is still reported', async () => {
  const turn = (w: ReturnType<typeof world>) => { w.belts.get('22,89')!.d = DIR.south; };
  const told = world(scene);
  const a = await guardBelts(told.hands, [tileA], async () => { turn(told); return { ok: true, interrupted: 'takeover' }; });
  assert.deepEqual([told.clicks, a.ok, a.belts_broken?.length], [[], false, 1]);
  const signalled = world(scene), stop = new AbortController();
  let b: unknown;
  await stoppable(async () => { b = await guardBelts(signalled.hands, [tileA], async () => { turn(signalled); stop.abort(new Cancelled('takeover')); return { ok: true }; }); }, { hands: {}, limitMs: 5000, signals: [stop.signal] });
  assert.deepEqual([signalled.clicks, (b as { ok: boolean }).ok], [[], false]);
  const lifting = world(scene);
  lifting.hands.pickUpEntity = async () => { turn(lifting); return { ok: false, reason: 'stopped', interrupted: 'takeover' } as never; };
  await clearBelt(lifting.hands, tileA, tileA);
  assert.deepEqual(lifting.clicks, []);
});

const UNLESS = 'Repair it now with the call named, unless a teammate meant the change (the board and the chat tell)';

test('brokenSaid: with another player in reach, the text names the call that repairs a turned and a removed belt', async () => {
  const w = world(scene, { others: [{ x: 23.5, y: 91.5 }] });
  const r = await guardBelts(w.hands, [tileA], async () => { w.belts.get('22,89')!.d = DIR.south; w.belts.delete('21,89'); return { ok: true }; });
  assert.equal(brokenSaid(r.belts_broken!), 'Standing belts changed during this call and were not put back: '
    + 'the transport-belt at 21.5, 89.5 is gone, with another player in reach and must face east: place {item: "transport-belt", x: 21.5, y: 89.5, direction: "east"}; '
    + 'the transport-belt at 22.5, 89.5 was turned to face south, with another player in reach and must face east: rotate {name: "transport-belt", x: 22.5, y: 89.5, direction: "east"}. ' + UNLESS);
  assert.deepEqual(w.clicks, []);
});

test('brokenSaid: a stopped call names the repair call too', async () => {
  const w = world(scene);
  const r = await guardBelts(w.hands, [tileA], async () => { w.belts.get('22,89')!.d = DIR.south; return { ok: true, interrupted: 'takeover' }; });
  assert.equal(brokenSaid(r.belts_broken!), 'A STANDING BELT IS BROKEN by this call: the transport-belt at 22.5, 89.5 was turned to face south and must face east: '
    + 'rotate {name: "transport-belt", x: 22.5, y: 89.5, direction: "east"}. ' + UNLESS);
});

test('belts that cannot be read: the result says so and why, once; the call is not failed by it', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const w = world(scene);
  (w.hands as unknown as MendHands).bridge.raw = async () => ({ ok: false, error: `[string "${'local x '.repeat(80)}"]:35: LuaEntity doesn't contain key neighbours.` }) as never;
  const act = async () => ({ ok: true as const });
  const first = await guardBelts(w.hands, [tileA], act), second = await guardBelts(w.hands, [tileA], act);
  assert.ok(first.ok);
  assert.match(first.belts_unchecked!, /could not be checked.*doesn't contain key neighbours/);
  assert.deepEqual(second, { ok: true });
});
