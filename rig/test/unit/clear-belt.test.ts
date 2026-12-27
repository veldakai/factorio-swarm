// Unit: clearing a belt by picking its pieces up and laying them again, against a fake world (no game).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Cancelled } from '../../src/cancel.ts';
import { clearBelt, PIECE, pieces, type ClearHands } from '../../src/routines/clear-belt.ts';

const T = (x: number, y: number, d = 4, name = 'transport-belt') => ({ x, y, d, name });
const row = (n: number) => Array.from({ length: n }, (_, i) => T(i + 0.5, 0.5));
function world(path: unknown, o: { stuckAt?: number; layFails?: boolean; cancelPickUp?: number; cancelSeq?: boolean } = {}) {
  const st = { up: [] as number[], log: [] as string[], belts: new Map<string, number>() };
  const list = Array.isArray(path) ? path as ReturnType<typeof T>[] : [];
  const names = new Map<string, string>(), key = (p: { x: number; y: number }) => Math.floor(p.x) + ',' + Math.floor(p.y);
  for (const t of list) { st.belts.set(key(t), t.d); names.set(key(t), t.name); }
  let inHand = 'transport-belt';
  const hands = {
    name: 'a1',
    bridge: { raw: async (r: { code: string }) => {
      if (r.code.includes('can_place_entity')) { const l = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]!).list as unknown[]; return { ok: true, result: JSON.stringify(l.map(() => [true, false])) }; }
      return { ok: true, result: JSON.stringify(Array.isArray(path) ? { path, load: st.up.length ? {} : { coal: 20, 'iron-ore': 8 } } : path) };
    } },
    self: async () => ({ reach: { build: 10, reach: 10, resource: 2.7 }, cursor: null, inventory: [...['transport-belt', 'fast-transport-belt'].map((name) => ({ name, count: 5 + st.up.length })), ...(st.up.length ? [{ name: 'coal', count: 20 }] : [])] }),
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: 'game', density: 2 }),
    toScreen: (p: { x: number; y: number }) => ({ x: 640 + p.x * 16, y: 360 + p.y * 16 }),
    hover: async () => ({ ok: true, screen: { x: 640, y: 360 }, selected: null }),
    aim: async (at: { x: number; y: number }) => ({ ok: true, screen: { x: 640 + at.x * 16, y: 360 + at.y * 16 } }),
    onScreen: () => true,
    toWorld: (p: { x: number; y: number }) => ({ x: (p.x - 640) / 16, y: (p.y - 360) / 16 }),
    walkTo: async (p: unknown) => ({ ok: true, position: p }),
    pickItem: async (name: string) => { inHand = name; return { ok: true, count: 50 }; }, closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), tap: async () => {}, releaseAll: async () => {},
    pickUpEntity: async (e: { position: { x: number; y: number } }) => {
      if (o.cancelPickUp !== undefined && st.up.length === o.cancelPickUp - 1) throw new Cancelled('alarm');
      if (o.stuckAt !== undefined && st.up.length === o.stuckAt) return { ok: false, reason: 'off screen' };
      st.up.push(e.position.x); st.belts.delete(Math.floor(e.position.x) + ',' + Math.floor(e.position.y)); st.log.push('up');
      return { ok: true, gained: {} };
    },
    seq: async (steps: { op: string; x: number; y: number }[]) => {
      if (o.layFails) throw new Error('boom');
      st.log.push('lay');
      if (o.cancelSeq) throw new Cancelled('timeout');
      for (const m of steps.filter((s) => s.op === 'mouse_move')) { const k = Math.floor((m.x - 640) / 16) + ',' + Math.floor((m.y - 360) / 16); if (!st.belts.has(k)) { st.belts.set(k, 4); names.set(k, inHand); } }
      return {};
    },
    nearby: async (radius: number, q: { center: { x: number; y: number }; names: string[] }) => [...st.belts].map(([k, d]) => { const [x, y] = k.split(',').map(Number); return { name: names.get(k)!, position: { x: x! + 0.5, y: y! + 0.5 }, direction: d, box: null, type: 'transport-belt', minable: true, dist: 0 }; })
      .filter((e) => q.names.includes(e.name) && Math.hypot(e.position.x - q.center.x, e.position.y - q.center.y) <= radius + 0.5),
    place: async (n: string, p: { x: number; y: number }) => { st.belts.set(key(p), 4); names.set(key(p), n); return { ok: true, entity: {} }; },
    rotateEntity: async (e: unknown) => ({ ok: true, entity: e }),
    until: async (read: () => Promise<unknown>, pred: (v: unknown) => boolean) => { const v = await read(); return { held: pred(v), value: v }; },
  };
  return { hands: hands as unknown as ClearHands, st };
}

test('pieces: straight runs of plain belt, cut at corners, undergrounds and the piece length', () => {
  assert.deepEqual(pieces(row(PIECE + 2)).map((p) => p.length), [PIECE, 2]);
  assert.deepEqual(pieces([T(0.5, 0.5), T(1.5, 0.5), T(2.5, 0.5, 8), T(2.5, 1.5, 8)]).map((p) => p.length), [2, 2]);
  assert.deepEqual(pieces([T(0.5, 0.5), T(1.5, 0.5, 4, 'underground-belt'), T(5.5, 0.5, 4, 'underground-belt'), T(6.5, 0.5)]).map((p) => p.length), [1, 1]);
});

test('clearBelt: every piece comes up and is laid again before the next one', async () => {
  const w = world(row(12));
  const r = await clearBelt(w.hands, T(0.5, 0.5), T(11.5, 0.5));
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.ok && [r.before, r.after, r.gained, r.tiles], [{ coal: 20, 'iron-ore': 8 }, {}, { coal: 20 }, 12]);
  assert.equal(w.st.belts.size, 12, 'the line stands again');
  assert.equal(w.st.log.indexOf('lay'), PIECE, 'laid again after the first piece');
});

test('clearBelt: a belt that does not come up stops it with the line closed; a failed lay says where the line is open', async () => {
  const w = world(row(6), { stuckAt: 3 });
  const r = await clearBelt(w.hands, T(0.5, 0.5), T(5.5, 0.5));
  assert.match(r.ok ? '' : r.reason, /belt at 3.5, 0.5 did not come up/);
  assert.equal(w.st.belts.size, 6);
  const x = world(row(6), { layFails: true });
  const f = await clearBelt(x.hands, T(0.5, 0.5), T(5.5, 0.5));
  assert.match(f.ok ? '' : f.reason, /THE BELT IS OPEN from 0.5, 0.5 to 5.5, 0.5, running east/);
});

test('clearBelt: a wrong order or a missing belt is refused before anything comes up', async () => {
  for (const [path, why] of [[{ apart: true }, /direction it runs/], [{ missing: 'last' }, /no belt on the last/]] as const) {
    const x = world(path);
    const f = await clearBelt(x.hands, T(0, 0), T(1, 0));
    assert.match(f.ok ? '' : f.reason, why);
    assert.equal(x.st.up.length, 0);
  }
});

const fast = (n: number) => row(n).map((t) => ({ ...t, name: 'fast-transport-belt' }));

test('clearBelt: stopped on the third pick-up: the open tiles, the direction and the reason come back', async () => {
  const w = world(row(12), { cancelPickUp: 3 });
  const r = await clearBelt(w.hands, T(0.5, 0.5), T(11.5, 0.5));
  assert.ok(!r.ok && r.interrupted === 'alarm', JSON.stringify(r));
  assert.deepEqual([r.open, r.direction], [[{ x: 0.5, y: 0.5 }, { x: 1.5, y: 0.5 }], 'east']);
  assert.match(r.reason, /THE BELT IS OPEN from 0.5, 0.5 to 1.5, 0.5, running east/);
  assert.deepEqual(w.st.log, ['up', 'up'], 'nothing more is tried');
});

test('clearBelt: stopped during the relay: the whole piece is named open', async () => {
  const w = world(row(12), { cancelSeq: true });
  const r = await clearBelt(w.hands, T(0.5, 0.5), T(11.5, 0.5));
  assert.ok(!r.ok && r.interrupted === 'timeout', JSON.stringify(r));
  assert.equal(r.open?.length, PIECE);
  assert.match(r.reason, /THE BELT IS OPEN from 0.5, 0.5 to 9.5, 0.5/);
  assert.equal(w.st.log.filter((l) => l === 'up').length, PIECE);
});

test('clearBelt: a stretch of fast belt is cleared and laid again with fast belt', async () => {
  const w = world(fast(12));
  const r = await clearBelt(w.hands, T(0.5, 0.5), T(11.5, 0.5));
  assert.ok(r.ok && r.tiles === 12 && !r.skipped, JSON.stringify(r));
  assert.equal(w.st.up.length, 12);
  assert.equal((await w.hands.nearby(20, { center: { x: 6, y: 0.5 }, names: ['fast-transport-belt'] })).length, 12);
});

test('clearBelt: what cannot be lifted is listed; nothing liftable is a failure', async () => {
  const under = T(2.5, 0.5, 4, 'underground-belt');
  const w = world([T(0.5, 0.5), T(1.5, 0.5), under]);
  const r = await clearBelt(w.hands, T(0.5, 0.5), under);
  assert.ok(r.ok && r.tiles === 2, JSON.stringify(r));
  assert.deepEqual(r.skipped, [{ x: 2.5, y: 0.5, name: 'underground-belt' }]);
  const n = world([T(0.5, 0.5, 4, 'turbo-transport-belt')]);
  const f = await clearBelt(n.hands, T(0.5, 0.5), T(0.5, 0.5));
  assert.ok(!f.ok && /nothing on this stretch can be lifted/.test(f.reason) && f.skipped?.length === 1, JSON.stringify(f));
  assert.equal(n.st.up.length, 0);
});

test('clearBelt: what a pick-up lost beside the belt is in the result', async () => {
  const w = world(row(3));
  const lost = { name: 'iron-chest', x: 1.5, y: 1.5 };
  const h = w.hands as any, up = h.pickUpEntity;
  h.pickUpEntity = async (e: { position: { x: number; y: number } }) => ({ ...(await up(e)), ...(e.position.x === 1.5 ? { also_mined: [lost] } : {}) });
  const r = await clearBelt(w.hands, T(0.5, 0.5), T(2.5, 0.5));
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.also_mined, [lost]);
  assert.equal(r.maybe_mined, undefined);
});
