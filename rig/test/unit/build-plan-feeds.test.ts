// Unit: build_plan refuses a belt that runs into a standing belt by accident. A fake that answers the reads with what stands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, type PlanEntry, type PlanHands } from '../../src/routines/build-plan.ts';
import { DIR_NUM, vec, type Dir } from '../../src/build.ts';

type Belt = { x: number; y: number; d: Dir; items?: string[] };
/** x, y: tile. A standing belt is fed by the standing belts that face it. */
function hands(standing: Belt[]): PlanHands {
  const answer = (code: string): unknown => {
    const A = JSON.parse(code.match(/\[==\[(.*)\]==\]/s)![1]!);
    if (code.includes('fluidbox_prototypes')) return Object.fromEntries(A.names.map((n: string) => [n, { name: n, item: n, supports_direction: true, tile_width: 1, tile_height: 1, box: { left_top: { x: -0.4, y: -0.4 }, right_bottom: { x: 0.4, y: 0.4 } }, fluidboxes: {} }]));
    if (code.includes('get_max_transport_line_index')) return standing.filter((b) => A.tiles.some((t: Belt) => Math.floor(t.x) === b.x && Math.floor(t.y) === b.y)).map((b) => ({
      type: 'transport-belt', direction: DIR_NUM[b.d], tiles: [{ x: b.x, y: b.y }], items: b.items ?? {},
      from: standing.filter((f) => f.x + vec(f.d).x === b.x && f.y + vec(f.d).y === b.y).map((f) => ({ x: f.x, y: f.y })),
    }));
    if (code.includes('can_place_entity')) return A.list.map(() => [true, false]);
    if (code.includes('belt_to_ground_type')) return A.list.map(() => ({ type: 'transport-belt', water: false, hits: {} }));
    return {};
  };
  return {
    name: 'a1', bridge: { raw: async (r: { code: string }) => ({ ok: true, result: JSON.stringify(answer(r.code)) }) },
    self: async () => ({ position: { x: 0, y: 0 }, reach: { build: 10, reach: 10 }, render_mode: 'game', scale: 1, inventory: [{ name: 'transport-belt', count: 100 }] }),
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: 'game', density: 1 }), window: { w: 4000, h: 4000, pxPerPt: 1 }, ptsPerTile: () => 32,
    closeGui: async () => ({ ok: true }), closeMap: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => {},
    looks: { map: async () => ({ ok: true, value: { rect: { left_top: { x: -500, y: -500 }, right_bottom: { x: 500, y: 500 } } } }) },
  } as unknown as PlanHands;
}
const belt = (x: number, y: number, direction: Dir = 'east'): PlanEntry => ({ name: 'transport-belt', x: x + 0.5, y: y + 0.5, direction });
const run = (standing: Belt[], entities: PlanEntry[], join = false) => buildPlan(hands(standing), { entities, dryRun: true, join });
const coal: Belt[] = [{ x: -96, y: 119, d: 'north', items: ['coal'] }, { x: -96, y: 120, d: 'north', items: ['coal'] }];
const plastic = [-103, -102, -101, -100, -99, -98, -97].map((x) => belt(x, 119));

test('a belt that runs into the side of a standing coal belt is refused, with join it is allowed', async () => {
  const r = await run(coal, plastic);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, 'not started: the last belt would feed the standing belt at -96,119: pass join true to join it, or end elsewhere');
  assert.equal((await run(coal, plastic, true)).ok, true);
});

test('a gap of 3 tiles in a line is rebuilt without join', async () => {
  const line = (items: string[]): Belt[] => [0, 1, 5, 6].map((x) => ({ x, y: 0, d: 'east', items }));
  const gap = [belt(2, 0), belt(3, 0), belt(4, 0)];
  assert.equal((await run(line(['coal']), gap)).ok, true);
  assert.equal((await run(line([]), gap)).ok, true);
  const mixed = line(['coal']).map((b) => (b.x === 5 ? { ...b, items: ['iron-plate'] } : b));
  assert.equal((await run(mixed, gap)).ok, false);
});

test('a plan with its own corner is built; a standing belt that runs into the plan is only named', async () => {
  const r = await run([{ x: -1, y: 0, d: 'east', items: ['coal'] }], [belt(0, 0), belt(1, 0, 'south'), belt(1, 1, 'south')]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.fed_by, ['the standing belt at -1,0 runs into this plan']);
});

test('a belt facing head on into a standing belt takes nothing from it: allowed', async () => {
  assert.equal((await run([{ x: 1, y: 0, d: 'west', items: ['coal'] }], [belt(0, 0)])).ok, true);
});

test('an empty belt that feeds a dead end of a coal line from the side is refused without join', async () => {
  assert.equal((await run([{ x: 0, y: 0, d: 'north', items: ['coal'] }], [belt(-2, 0), belt(-1, 0)])).ok, false);
});

test('a gap in a line with an item on each lane is rebuilt without join', async () => {
  const items = ['coal', 'iron-plate'];
  const line: Belt[] = [0, 1, 5, 6].map((x) => ({ x, y: 0, d: 'east', items }));
  assert.equal((await run(line, [belt(2, 0), belt(3, 0), belt(4, 0)])).ok, true);
});
