// Unit: the gather tool keeps away from known nests and walks to nothing far off (fake hands, no game).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gatherTool, type Hands } from '../../src/tools.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Cancelled } from '../../../rig/src/cancel.ts';
import { fillerHandsOf } from '../../src/filler.ts';
import { refuelRoundWith } from '../../src/tools.ts';

type P = { x: number; y: number };
const stamp = { tick: 0, wall: Date.now() };

/** Trees at `trees`, on the map as one group each; a body at the origin that walks where it is told and sees 13 by 8 tiles round it. */
function world(o: { trees: P[]; nests?: (P & { worm: boolean })[]; poles?: boolean; onMine?: () => void }) {
  const memory = new Memory();
  if (o.nests) memory.remember('threats', 'me', { nests: o.nests }, stamp);
  if (o.poles) memory.remember('at', 'chest', { name: 'iron-chest', type: 'container', position: { x: 2.5, y: 2.5 }, contents: [{ name: 'small-electric-pole', count: 30 }] }, stamp);
  const st = { pos: { x: 0, y: 0 }, inv: 0, walks: [] as P[], mined: [] as P[] };
  const seen = <T>(value: T) => ({ ok: true, value, tick: 1, ageTicks: 0, remembered: false });
  const rect = () => ({ left_top: { x: st.pos.x - 13, y: st.pos.y - 8 }, right_bottom: { x: st.pos.x + 13, y: st.pos.y + 8 } });
  const hands = {
    self: async () => ({ name: 'mira', position: st.pos, opened: 'none' }),
    call: async (req: { code: string }) => ({ ok: true, result: JSON.stringify(req.code.includes('is_chunk_charted') ? o.trees.map((t) => ({ n: 20, ...t })) : req.code.includes('mineable_properties') ? { surface: 'nauvis', kinds: [{ name: 'tree-01', time: 0.55, gives: ['wood'], here: true }] } : { ok: true }) }),
    walkTo: async (p: P) => { st.walks.push(p); st.pos = p; return { ok: true, position: p }; },
    releaseAll: async () => {},
    nearby: async () => o.trees.map((t) => ({ name: 'tree-01', type: 'tree', position: t, minable: true, dist: Math.hypot(t.x - st.pos.x, t.y - st.pos.y) })).sort((a, b) => a.dist - b.dist),
    mine: async (t: { position: P }) => { st.mined.push(t.position); st.inv += 4; o.onMine?.(); return { ok: true, gained: { wood: 4 } }; },
    looks: {
      memory,
      around: async () => seen({ rect: rect(), entities: [], resources: [] }),
      map: async () => seen({ patches: [] }),
      inventory: async () => seen([{ name: 'wood', count: st.inv }]),
      changed: () => {},
    },
  };
  // the methods lie on the prototype, as those of the real Player do: a copy with { ...hands } has none of them
  const { looks, ...methods } = hands;
  return { hands: Object.assign(Object.create(methods), { looks }) as unknown as Hands, st };
}
const run = async (w: ReturnType<typeof world>, count: number, signal?: AbortSignal) =>
  (await gatherTool().run(w.hands, { resource: 'wood', count, max_seconds: 180 }, signal ? { signal } : undefined)) as any;

test('22:39: the only trees are beside a known nest: refused with the reason, no step taken', async () => {
  const w = world({ trees: [{ x: -90, y: 40 }], nests: [{ x: -110, y: 50, worm: false }] });
  const r = await run(w, 4);
  assert.equal(r.ok, false);
  assert.match(r.reason, /no wood to gather safely near here: wood at -90, 40 is left out: a spawner at -110, 50 is 22 tiles from it/);
  assert.deepEqual([w.st.walks, w.st.mined], [[], []]);
});

test('22:53: trees 280 tiles off are not walked to: distance, place, time and the poles in a chest', async () => {
  const w = world({ trees: [{ x: 280, y: -11 }], poles: true });
  const r = await run(w, 40);
  assert.equal(r.ok, false);
  assert.match(r.reason, /not started: the nearest wood is 280 tiles away at 280, -11, about 36 s of walking.*walk_to there.*30 small-electric-pole in the iron-chest at 2\.5, 2\.5/);
  assert.deepEqual(r.far, { position: { x: 280, y: -11 }, distance: 280, seconds: 36 });
  assert.deepEqual(w.st.walks, []);
});

test('exactly 100 tiles is still walked to, one more is not', async () => {
  assert.ok((await run(world({ trees: [{ x: 100, y: 0 }] }), 4)).ok);
  assert.equal((await run(world({ trees: [{ x: 101, y: 0 }] }), 4)).far.distance, 101);
});

test('no known nest, a tree near: mined where it stands, as before', async () => {
  const w = world({ trees: [{ x: 5, y: 0 }] });
  const r = await run(w, 4);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([w.st.walks, w.st.mined], [[], [{ x: 5, y: 0 }]]);
});

test('a nearer tree beside a worm is passed over for a safe one', async () => {
  const w = world({ trees: [{ x: 6, y: 0 }, { x: -60, y: 0 }], nests: [{ x: 30, y: 0, worm: true }] });
  const r = await run(w, 4);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(w.st.mined, [{ x: -60, y: 0 }]);
});

test('a threat ends it: stopped, with what is missing', async () => {
  const c = new AbortController();
  const w = world({ trees: [{ x: 5, y: 0 }], onMine: () => c.abort(new Cancelled('alarm')) });
  const r = await run(w, 40, c.signal);
  assert.equal(r.interrupted, 'alarm');
  assert.match(r.next, /stopped after 4 of 40 wood \(something needs you at once\)/);
  assert.equal(w.st.mined.length, 1);
});

/** A coal tile two tiles away, with or without a spawner beside it. */
function coal(nest: boolean) {
  const w = world({ trees: [], ...(nest ? { nests: [{ x: 30, y: 0, worm: false }] } : {}) });
  const h = w.hands as any;
  h.nearby = async () => [{ name: 'coal', type: 'resource', position: { x: 2, y: 0 }, minable: true, dist: 2 }];
  h.mine = async (t: { position: P }) => { w.st.mined.push(t.position); w.st.inv += 4; return { ok: true, gained: { coal: 4 } }; };
  h.looks.inventory = async () => ({ ok: true, value: [{ name: 'coal', count: w.st.inv }], tick: 1, ageTicks: 0, remembered: false });
  return w;
}

test('the filler gather job takes nothing beside a known nest', async () => {
  const far = coal(false);
  assert.equal((await fillerHandsOf(far.hands as any).gather('coal', 4, 60)).gathered, 4);
  const w = coal(true);
  const r = await fillerHandsOf(w.hands as any).gather('coal', 4, 60);
  assert.equal(r.gathered, 0);
  assert.match(r.reason!, /no coal to gather safely near here/);
  assert.deepEqual([w.st.walks, w.st.mined], [[], []]);
});

test('refuel_round does not hand-mine coal beside a known nest', async () => {
  for (const nest of [false, true]) {
    const w = coal(nest);
    const memory = w.hands.looks.memory as Memory;
    memory.remember('placed', 'boiler@3,4', { name: 'boiler', position: { x: 3, y: 4 } }, stamp);
    memory.remember('map', 'k', { patches: [{ resource: 'coal', centroid: { x: 2, y: 0 } }] }, stamp);
    await refuelRoundWith().run(w.hands, { target: 20, reserve: 0, machines: [] });
    assert.equal(w.st.mined.length > 0, !nest, `nest ${nest}`);
    if (nest) assert.deepEqual(w.st.walks, []);
  }
});
