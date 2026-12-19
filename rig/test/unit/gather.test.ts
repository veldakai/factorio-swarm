// Unit: the gather routine against a fake player and fake looks (no game).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gather, GATHER, type GatherHands } from '../../src/routines/gather.ts';

type P = { x: number; y: number };
const RECT = { left_top: { x: -13, y: -8 }, right_bottom: { x: 13, y: 8 } };

/** A world of ore tiles (or trees). mine() gives each tile `yield_` items per call and removes tiles that run out. */
function world(o: { tiles?: P[]; item?: string; name?: string; type?: string; perTile?: number; mine?: (n: number, t: any) => any; patches?: any[]; mapPatches?: any[]; stepMs?: number } = {}) {
  const item = o.item ?? 'iron-ore', name = o.name ?? item;
  const tiles = (o.tiles ?? [{ x: 3, y: 0 }, { x: 4, y: 0 }, { x: 5, y: 1 }]).map((p) => ({ ...p, left: o.perTile ?? 1000 }));
  const st = { pos: { x: 0, y: 0 }, inv: 0, ms: 0, minesCalled: 0, held: false, released: 0, mapCalls: 0, walks: [] as P[], wantSeen: [] as number[] };
  const hands = {
    self: async () => ({ position: st.pos }),
    walkTo: async (p: P) => { st.walks.push(p); st.pos = p; return { ok: true, position: p }; },
    releaseAll: async () => { st.held = false; st.released++; },
    nearby: async () => tiles.filter((t) => t.left > 0).map((t) => ({ name, type: o.type ?? 'resource', position: { x: t.x, y: t.y }, box: RECT, direction: 0, minable: true, dist: Math.hypot(t.x - st.pos.x, t.y - st.pos.y) })),
    mine: async (target: any, _timeout: number, want: number) => {
      st.minesCalled++;
      st.wantSeen.push(want);
      st.ms += o.stepMs ?? 1000;
      if (o.mine) { const r = o.mine(st.minesCalled, target); if (r) return r; }
      const t = tiles.find((q) => q.x === target.position.x && q.y === target.position.y)!;
      const n = Math.min(want, t.left);
      t.left -= n; st.inv += n;
      return { ok: true, gained: { [item]: n } };
    },
    looks: {
      around: async () => ({ ok: true, value: { rect: RECT, entities: [], resources: o.patches ?? [] }, tick: 1, ageTicks: 0, remembered: false }),
      map: async () => { st.mapCalls++; return { ok: true, value: { rect: RECT, position: st.pos, zoom: 0.3, render_mode: 'chart', patches: o.mapPatches ?? [] }, tick: 1, ageTicks: 0, remembered: false }; },
      inventory: async () => ({ ok: true, value: [{ name: item, count: st.inv }], tick: 1, ageTicks: 0, remembered: false }),
      changed: () => {},
    },
  };
  return { hands: hands as unknown as GatherHands, st };
}

test('gathers exactly what was asked, asking mine only for what is still missing', async () => {
  const w = world({ perTile: 7 });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 15, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.gathered, 15);
  assert.equal(r.routine, GATHER.name);
  assert.equal(r.version, GATHER.version);
  assert.equal(r.tiles, 3); // 7 + 7 + 1
  assert.deepEqual(w.st.wantSeen, [15, 8, 1]);
  assert.equal(w.st.released, 1);
});

test('count boundary: one short keeps going, exactly enough stops', async () => {
  const w = world({ perTile: 1 });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 3, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok);
  assert.equal(w.st.minesCalled, 3);
  const two = world({ perTile: 1 });
  const s = await gather(two.hands, { resource: 'iron-ore', count: 4, maxSeconds: 60, now: () => two.st.ms });
  assert.ok(!s.ok); // only 3 tiles of 1 exist and nothing is charted elsewhere
  assert.equal(s.gathered, 3);
});

test('a tile that cannot be selected is skipped and the next one is mined', async () => {
  const w = world({ mine: (n) => (n === 1 ? { ok: false, reason: 'not selectable', selected: null } : undefined) });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.tiles, 1);
  assert.equal(w.st.minesCalled, 2);
});

test('partial gains of a timed-out hold count and the tile is tried again', async () => {
  const w = world({ mine: (n) => { return n === 1 ? (w.st.inv += 2, { ok: false, reason: 'timeout', gained: { 'iron-ore': 2 } }) : undefined; } });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.gathered, 5);
});

test('timeout: stops with what it has, nothing held', async () => {
  const w = world({ stepMs: 4000, perTile: 2 });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 100, maxSeconds: 10, now: () => w.st.ms });
  assert.ok(!r.ok);
  assert.equal(r.reason, 'timeout');
  assert.equal(r.gathered, 6); // three calls of 4 s: the third starts at 8 s, the fourth at 12 s is refused
  assert.equal(w.st.released, 1);
});

test('releases everything when a primitive throws', async () => {
  const w = world({ mine: () => { throw new Error('bridge gone'); } });
  await assert.rejects(gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms }), /bridge gone/);
  assert.equal(w.st.released, 1);
});

test('mining that keeps failing ends with the last reason', async () => {
  const tiles = Array.from({ length: 30 }, (_, i) => ({ x: i, y: 0 }));
  const w = world({ tiles, mine: () => ({ ok: false, reason: 'out of reach' }) });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 600, now: () => w.st.ms });
  assert.ok(!r.ok);
  assert.match(r.reason, /keeps failing: out of reach/);
  assert.equal(w.st.minesCalled, 12);
});

test('no character stops at once', async () => {
  const w = world({ mine: () => ({ ok: false, reason: 'no character' }) });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(!r.ok);
  assert.equal(r.reason, 'no character');
  assert.equal(w.st.minesCalled, 1);
});

test('nothing on screen and nothing charted: fails with a reason after looking at the map', async () => {
  const w = world({ tiles: [] });
  const r = await gather(w.hands, { resource: 'coal', count: 5, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(!r.ok);
  assert.equal(r.reason, 'no coal charted near here');
  assert.equal(r.gathered, 0);
  assert.ok(w.st.mapCalls >= 1);
});

test('nothing on screen but a charted patch: walks toward the nearest edge of the nearest patch', async () => {
  const far = { resource: 'iron-ore', tiles: 50, centroid: { x: 300, y: 0 }, box: { left_top: { x: 290, y: -5 }, right_bottom: { x: 310, y: 5 } } };
  const near = { resource: 'iron-ore', tiles: 50, centroid: { x: 0, y: 100 }, box: { left_top: { x: -5, y: 90 }, right_bottom: { x: 5, y: 110 } } };
  const other = { resource: 'copper-ore', tiles: 50, centroid: { x: 0, y: 30 }, box: { left_top: { x: -5, y: 25 }, right_bottom: { x: 5, y: 35 } } };
  const w = world({ tiles: [], mapPatches: [far, near, other] });
  await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms });
  const [leg] = w.st.walks; // first leg of at most 60 tiles toward (0, 90), the near edge of the near patch
  assert.ok(Math.abs(leg.x) < 1e-6 && Math.abs(leg.y - 60) < 1e-6, JSON.stringify(leg));
});

test('trees: filters by tree type and counts wood', async () => {
  const w = world({ item: 'wood', name: 'tree-01', type: 'tree', perTile: 4 });
  const r = await gather(w.hands, { resource: 'wood', count: 8, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok);
  assert.equal(r.gathered, 8);
});

test('bad arguments come back as a failure, not a crash, and touch nothing', async () => {
  const w = world();
  for (const o of [{ resource: 'gold', count: 5, maxSeconds: 5 }, { resource: 'coal', count: 0, maxSeconds: 5 }, { resource: 'coal', count: 2.5, maxSeconds: 5 }, { resource: 'coal', count: 5, maxSeconds: 0 }]) {
    const r = await gather(w.hands, o as any);
    assert.ok(!r.ok);
  }
  assert.equal(w.st.minesCalled, 0);
  assert.equal(w.st.released, 0);
});
