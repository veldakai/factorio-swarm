// Unit: the tools and the areas of living demolishers: gather, the build tools that choose their ground, ghosts, and the looks (fake hands, no game).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { areaDangers, areasOf } from '../../../rig/src/demolishers.ts';
import { notePlace } from '../../../rig/src/place.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { offAreas, roundAreas } from '../../src/gather-nests.ts';
import { defaultTools, gatherTool, lookAround, lookMap, type Hands } from '../../src/tools.ts';

type P = { x: number; y: number };
/** A bridge on Vulcanus with the area x 64 to 96, y 0 to 32. */
function vulcanus(surface = 'vulcanus') {
  const bridge = { raw: async (r: { code: string }) => ({ ok: true, result: JSON.stringify(r.code.includes('get_territories') ? { areas: [[[2, 0]]], dark: {} }
    : r.code.includes('fluidbox_prototypes') ? {} : {}) }) };
  notePlace(bridge, { surface });
  return bridge;
}
const seen = <T>(value: T) => ({ ok: true, value, tick: 1, ageTicks: 0, remembered: false });

test('a source in the area or within 10 tiles of it is left out, one behind it is reached round it', () => {
  const off = offAreas(areasOf([[[2, 0]]])), from = { x: 40, y: 10 };
  assert.match(off({ x: 70, y: 10 }, from)!, /lies in the area of a living demolisher/);
  assert.match(off({ x: 55, y: 10 }, from)!, /within 10 tiles of the area/);
  assert.equal(off({ x: 54, y: 10 }, from), undefined);
  assert.equal(off({ x: 120, y: 10 }, from), undefined);
  const ring = [[1, 1], [2, 1], [3, 1], [1, 2], [3, 2], [1, 3], [2, 3], [3, 3]] as [number, number][];
  assert.match(offAreas(areasOf([ring]))({ x: 80, y: 80 }, { x: -50, y: 80 })!, /within 10 tiles|every way there/);
});

test('the walk to it is led round, and a stop on the way ends it', async () => {
  const circles = areaDangers(areasOf([[[2, 0]]]), 10), legs: P[] = [];
  let at: P = { x: 30, y: 16 };
  const walk = (async (to: P) => { legs.push(to); at = to; return { ok: true, position: to }; }) as any;
  assert.ok((await roundAreas(walk, async () => at, circles)({ x: 130, y: 16 })).ok);
  assert.ok(legs.length > 1);
  assert.ok(legs.every((q) => q.x < 54 || q.x > 106 || q.y <= -3 || q.y >= 35), JSON.stringify(legs));
  at = { x: 30, y: 16 };
  let n = 0;
  const stop = (async () => { n++; return { ok: false, reason: 'stopped', interrupted: 'chat', position: at }; }) as any;
  assert.equal(((await roundAreas(stop, async () => at, circles)({ x: 130, y: 16 })) as any).interrupted, 'chat');
  assert.equal(n, 1);
});

/** Rocks at these places, a body at 40, 10. */
function rocks(at: P[], surface?: string) {
  const st = { pos: { x: 40, y: 10 }, mined: [] as P[], inv: 0 };
  const methods = {
    self: async () => ({ name: 'mira', position: st.pos, tick: 1, opened: 'none' }),
    call: async (req: { code: string }) => ({ ok: true, result: JSON.stringify(req.code.includes('is_chunk_charted') ? at.map((t) => ({ n: 3, ...t })) : req.code.includes('mineable_properties') ? { surface: 'vulcanus', kinds: [{ name: 'big-volcanic-rock', time: 2, gives: ['stone'], here: true }] } : { ok: true }) }),
    walkTo: async (p: P) => { st.pos = p; return { ok: true, position: p }; },
    releaseAll: async () => {},
    nearby: async () => at.filter((t) => !st.mined.includes(t)).map((t) => ({ name: 'big-volcanic-rock', type: 'simple-entity', position: t, minable: true, dist: Math.hypot(t.x - st.pos.x, t.y - st.pos.y) })).sort((a, b) => a.dist - b.dist),
    mine: async (t: { position: P }) => { st.mined.push(t.position); st.inv += 4; return { ok: true, gained: { stone: 4 } }; },
  };
  const looks = { memory: new Memory(), p: { bridge: vulcanus(surface), name: 'mira' }, around: async () => seen({ rect: { left_top: { x: st.pos.x - 40, y: st.pos.y - 22 }, right_bottom: { x: st.pos.x + 40, y: st.pos.y + 22 } }, entities: [], resources: [] }),
    map: async () => seen({ patches: [] }), inventory: async () => seen([{ name: 'stone', count: st.inv }]), changed: () => {} };
  return { hands: Object.assign(Object.create(methods), { looks }) as unknown as Hands, st };
}
test('gather: the free rock is taken though one in the area is nearer; only such rocks: refused with the next step', async () => {
  const w = rocks([{ x: 57, y: 10 }, { x: 66, y: 10 }, { x: 20, y: 10 }]);
  const r = await gatherTool().run(w.hands, { resource: 'rock', count: 1 }) as any;
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(w.st.mined, [{ x: 20, y: 10 }]);
  const only = rocks([{ x: 66, y: 10 }]), no = await gatherTool().run(only.hands, { resource: 'rock', count: 1 }) as any;
  assert.equal(no.ok, false);
  assert.match(no.reason, /no rock to gather safely near here: rock at 66, 10 is left out: it lies in the area of a living demolisher .*walk_to rock farther from the demolisher areas and call gather again/);
  assert.deepEqual(only.st.mined, []);
  const home = rocks([{ x: 66, y: 10 }], 'nauvis');
  assert.ok((await gatherTool().run(home.hands, { resource: 'rock', count: 1 }) as any).ok, 'nothing changes on Nauvis');
});

test('build_mine, build_smelter, build_assemblers and build_coal_feed with their point in the area are refused before the look', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demolisher-tools-'));
  try {
    const tools = guardTools(defaultTools(), new Board(dir), 'a1');
    const hands = { looks: { memory: new Memory(), p: { bridge: vulcanus(), name: 'a1' } } } as unknown as Hands;
    for (const [name, i] of Object.entries({ build_mine: { x: 70, y: 10 }, build_coal_feed: { x: 70, y: 10 }, build_smelter: { ore_x: 70, ore_y: 10, coal_x: 20, coal_y: 10 }, build_assemblers: { start_x: 70, start_y: 10 } })) {
      const r = await tools.get(name)!.run(hands, i) as any;
      assert.equal(r.ok, false);
      assert.match(r.reason, /not started: 70, 10 lies in the area of a living demolisher .*tiles west/, name);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('look_map and look_around name the areas in the picture; on Nauvis the answer is as before', async () => {
  const rect = { left_top: { x: 0, y: -10 }, right_bottom: { x: 80, y: 40 } };
  const hands = (surface: string) => ({ self: async () => ({ tick: 1 }), looks: { memory: new Memory(), p: { bridge: vulcanus(surface), name: 'a1' }, map: async () => seen({ rect, zoom: 1, patches: [] }), around: async () => seen({ rect, entities: [], resources: [] }) } }) as unknown as Hands;
  for (const [tool, input] of [[lookMap, { x1: 0, y1: 0, x2: 1, y2: 1 }], [lookAround, {}]] as const) {
    assert.deepEqual((await tool.run(hands('vulcanus'), input) as any).demolisher_areas, ['x 64 to 96, y 0 to 32']);
    assert.equal('demolisher_areas' in (await tool.run(hands('nauvis'), input)), false);
  }
});
