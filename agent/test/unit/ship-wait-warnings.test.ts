// The warnings of ship_wait and ship_request: a count that cannot be met, and a long stand at a stop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cannotMeet, shipWaitTool, standing, STANDS_TICKS, type Checks, type ShipSeen } from '../../src/ship-wait-tool.ts';
import { shipRequestTool } from '../../src/ship-request-tool.ts';
import type { Ship } from '../../../rig/src/routines/ship-request.ts';

const ship = (o: { free?: number; items?: Record<string, number>; asked?: string[]; has?: Record<string, number> } = {}): Ship => ({
  platform: 'Rex', over: 'nauvis', size: 59, free: o.free ?? 8, way: {}, construction: {}, loads: {},
  items: Object.entries(o.items ?? {}).map(([name, count]) => ({ name, count })),
  sections: [{ on: true, manual: true, slots: (o.asked ?? ['artillery-shell']).map((name) => ({ name, min: 40, from: 'nauvis' })) }] as never,
  silos: { nauvis: [{ x: 0, y: 0, box: true, covered: true, robots: 10, has: o.has ?? {}, stage: '', parts: 0, needed: 50 }] },
});

test('a wait larger than the hub has room for says the largest count that fits', () => {
  assert.deepEqual(cannotMeet(ship({ items: { 'artillery-shell': 20 } }), 'nauvis', 'artillery-shell', 40, 1),
    ['cannot be met: the hub has room for 28 artillery-shell (8 free slots, stack 1)']);
});

test('a wait that fits, or is met already, gives no warning', () => {
  const s = ship({ items: { 'artillery-shell': 20 }, has: { 'artillery-shell': 8 } });
  assert.deepEqual(cannotMeet(s, 'nauvis', 'artillery-shell', 28, 1), []);
  assert.deepEqual(cannotMeet(s, 'nauvis', 'artillery-shell', 20, 1), []);
});

test('a wait above hub and planet stock says what the planet holds', () => {
  assert.deepEqual(cannotMeet(ship({ has: { 'artillery-shell': 0 } }), 'nauvis', 'artillery-shell', 5, 1), ['cannot be met now: nauvis holds 0']);
});

test('a wait for an item without a request from that planet says nothing brings it', () => {
  assert.deepEqual(cannotMeet(ship({ asked: [] }), 'nauvis', 'substation', 5, 50),
    ['no request brings substation from nauvis: nothing will bring it, unless the ship makes it or it is loaded by hand']);
});

const seen = (s: Ship, waited: number): ShipSeen => ({ ship: s, current: 1, waited, stops: [{ planet: 'nauvis', conditions: [
  { type: 'item_count', item: 'calcite', sign: '≥', count: 50 }, { type: 'item_count', mode: 'and', item: 'artillery-shell', sign: '≥', count: 40 }] }] });

test('after more than 10 game minutes only the unmet conditions are named, with have and want', () => {
  const s = ship({ items: { calcite: 60, 'artillery-shell': 20 } });
  assert.equal(standing(seen(s, STANDS_TICKS)), '');
  assert.equal(standing(seen(s, STANDS_TICKS + 3600)), 'the ship has stood over nauvis for 11 game minutes; not yet met: artillery-shell have 20, want ≥ 40');
});

const hands = { looks: { changed: () => {}, memory: undefined }, self: async () => ({}) } as never;
const checks: Checks = { look: async () => seen(ship({ items: { 'artillery-shell': 20 } }), 0), kind: async () => ({ stack: 1 }) };
const WARNING = ['cannot be met: the hub has room for 28 artillery-shell (8 free slots, stack 1)'];

test('ship_wait and ship_request carry the warning and stay ok', async () => {
  const done = (async () => ({ ok: true, platform: 'Rex' })) as never;
  const wait = await shipWaitTool(done, checks).run(hands, { platform: 'Rex', action: 'set', stop: 1, group: 1, item: 'artillery-shell', comparator: '', value: 40, dry_run: false });
  const asked = await shipRequestTool(done, checks).run(hands, { platform: 'Rex', item: 'artillery-shell', count: 40, from: 'nauvis', smallest_load: 0 });
  for (const r of [wait, asked] as { ok: boolean; warnings?: string[] }[]) assert.deepEqual([r.ok, r.warnings], [true, WARNING]);
});
