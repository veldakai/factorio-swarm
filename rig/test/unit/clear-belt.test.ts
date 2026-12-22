// Unit: clearing a belt by picking its pieces up and laying them again, against a fake world (no game).
import test from 'node:test';
import assert from 'node:assert/strict';
import { clearBelt, PIECE, pieces, type ClearHands } from '../../src/routines/clear-belt.ts';

const T = (x: number, y: number, d = 4, name = 'transport-belt') => ({ x, y, d, name });
const row = (n: number) => Array.from({ length: n }, (_, i) => T(i + 0.5, 0.5));
function world(path: unknown, o: { stuckAt?: number; layFails?: boolean } = {}) {
  const st = { up: [] as number[], log: [] as string[], belts: new Map<string, number>() };
  const list = Array.isArray(path) ? path as ReturnType<typeof T>[] : [];
  for (const t of list) st.belts.set(Math.floor(t.x) + ',' + Math.floor(t.y), t.d);
  const hands = {
    name: 'a1',
    bridge: { raw: async (r: { code: string }) => {
      if (r.code.includes('can_place_entity')) { const l = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]!).list as unknown[]; return { ok: true, result: JSON.stringify(l.map(() => [true, false])) }; }
      return { ok: true, result: JSON.stringify(Array.isArray(path) ? { path, load: st.up.length ? {} : { coal: 20, 'iron-ore': 8 } } : path) };
    } },
    self: async () => ({ reach: { build: 10, reach: 10, resource: 2.7 }, cursor: null, inventory: [{ name: 'transport-belt', count: 5 + st.up.length }, ...(st.up.length ? [{ name: 'coal', count: 20 }] : [])] }),
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: 'game', density: 2 }),
    toScreen: (p: { x: number; y: number }) => ({ x: 640 + p.x * 16, y: 360 + p.y * 16 }),
    hover: async () => ({ ok: true, screen: { x: 640, y: 360 }, selected: null }),
    walkTo: async (p: unknown) => ({ ok: true, position: p }),
    pickItem: async () => ({ ok: true, count: 50 }), closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), tap: async () => {}, releaseAll: async () => {},
    pickUpEntity: async (e: { position: { x: number; y: number } }) => {
      if (o.stuckAt !== undefined && st.up.length === o.stuckAt) return { ok: false, reason: 'off screen' };
      st.up.push(e.position.x); st.belts.delete(Math.floor(e.position.x) + ',' + Math.floor(e.position.y)); st.log.push('up');
      return { ok: true, gained: {} };
    },
    seq: async (steps: { op: string; x: number; y: number }[]) => {
      if (o.layFails) throw new Error('boom');
      st.log.push('lay');
      for (const m of steps.filter((s) => s.op === 'mouse_move')) { const k = Math.floor((m.x - 640) / 16) + ',' + Math.floor((m.y - 360) / 16); if (!st.belts.has(k)) st.belts.set(k, 4); }
      return {};
    },
    nearby: async () => [...st.belts].map(([k, d]) => { const [x, y] = k.split(',').map(Number); return { name: 'transport-belt', position: { x: x! + 0.5, y: y! + 0.5 }, direction: d, box: null, type: 'transport-belt', minable: true, dist: 0 }; }),
    place: async (_n: string, p: { x: number; y: number }) => { st.belts.set(Math.floor(p.x) + ',' + Math.floor(p.y), 4); return { ok: true, entity: {} }; },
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
