// Unit: the area_status tool over a fake map: size limit, what is read, memory and the map closed on every way out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { areaStatusTool, REMEMBER_TICKS } from '../../src/area-status-tool.ts';
import type { readAreaStatus } from '../../../rig/src/area-status.ts';
import { Memory } from '../../../rig/src/memory.ts';

const input = { x1: 40, y1: 10, x2: 0, y2: 50 };
function fake(shownRight = 100) {
  const s = { tick: 1000, maps: 0, closed: 0, boxes: [] as unknown[] };
  const looks = {
    memory: new Memory(),
    p: { name: 'p', bridge: { raw: async () => ({ ok: true, result: String(s.tick) }) } },
    map: async () => { s.maps++; return { ok: true, value: { rect: { left_top: { x: -100, y: -100 }, right_bottom: { x: shownRight, y: 100 } } } }; },
  };
  const read: typeof readAreaStatus = async (_b, _p, box) => {
    s.boxes.push(box);
    return { planet: 'fulgora', hidden: 2, uncharted: 0, kinds: [{ name: 'recycler', working: 1, low_power: 0, still: 2, why: { 'output full': { n: 2, at: [{ x: 3, y: 4 }] } } }] };
  };
  const hands = { looks, closeMap: async () => { s.closed++; return { ok: true }; } } as never;
  return { s, hands, tool: areaStatusTool(read) };
}

test('reads the ordered box with the map open, answers per kind, and closes the map', async () => {
  const { s, hands, tool } = fake();
  const r = await tool.run(hands, input) as Record<string, any>;
  assert.deepEqual(s.boxes, [{ left_top: { x: 0, y: 10 }, right_bottom: { x: 40, y: 50 } }]);
  assert.deepEqual(r.machines, { recycler: { working: 1, stand_still: 2, why: { 'output full': { count: 2, at: ['3, 4'] } } } });
  assert.equal(r.planet, 'fulgora');
  assert.match(r.not_in_sight, /^2 machines/);
  assert.equal(r.warning, undefined);
  assert.equal(s.closed, 1);
});

test('remembers up to the limit, then looks again; refresh looks at once', async () => {
  const { s, hands, tool } = fake();
  await tool.run(hands, input);
  s.tick += REMEMBER_TICKS;
  assert.equal((await tool.run(hands, input) as any).remembered, true);
  assert.equal(s.maps, 1);
  await tool.run(hands, { ...input, refresh: true });
  s.tick += REMEMBER_TICKS + 1;
  assert.equal((await tool.run(hands, input) as any).remembered, false);
  assert.equal(s.maps, 3);
});

test('a side of 64 is taken, more is refused without a look; a map that shows part is said', async () => {
  const big = fake();
  assert.equal((await big.tool.run(big.hands, { x1: 0, y1: 0, x2: 64, y2: 64 })).ok, true);
  assert.equal((await big.tool.run(big.hands, { x1: 0, y1: 0, x2: 65, y2: 10 })).ok, false);
  assert.equal(big.s.maps, 1);
  const part = fake(20);
  const r = await part.tool.run(part.hands, input) as Record<string, any>;
  assert.equal(r.seen_area.x2, 20);
  assert.match(r.warning, /only seen_area/);
});

test('a read that fails is said, and the map is closed', async () => {
  const { s, hands } = fake();
  const r = await areaStatusTool(async () => { throw new Error('boom'); }).run(hands, input) as Record<string, any>;
  assert.match(r.reason, /boom/);
  assert.equal(s.closed, 1);
});

test('uncharted chunks are said, with machines and with none', async () => {
  const { hands } = fake();
  const lab = { name: 'lab', working: 1, low_power: 0, still: 0, why: {} };
  const some = await areaStatusTool(async () => ({ planet: 'nauvis', hidden: 0, uncharted: 2, kinds: [lab] })).run(hands, input) as Record<string, any>;
  assert.match(some.not_charted, /not charted \(chunks: 2\)/);
  const none = fake();
  const r = await areaStatusTool(async () => ({ planet: 'nauvis', hidden: 0, uncharted: 1, kinds: [] })).run(none.hands, input) as Record<string, any>;
  assert.match(r.not_charted, /not charted/);
  assert.equal(r.note, 'no machine of yours in the charted part of this area');
});
