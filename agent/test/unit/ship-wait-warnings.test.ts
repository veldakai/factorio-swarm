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
  assert.deepEqual(cannotMeet(ship({ has: { 'artillery-shell': 0 } }), 'nauvis', 'artillery-shell', 5, 1), ['cannot be met now: provider and storage chests at the nauvis silo hold 0']);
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
const checks: Checks = { look: async () => ({ seen: seen(ship({ items: { 'artillery-shell': 20 } }), 0) }), kind: async () => ({ stack: 1 }) };
const WARNING = ['cannot be met: the hub has room for 28 artillery-shell (8 free slots, stack 1)'];

test('ship_wait and ship_request carry the warning and stay ok', async () => {
  const done = (async () => ({ ok: true, platform: 'Rex' })) as never;
  const wait = await shipWaitTool(done, checks).run(hands, { platform: 'Rex', action: 'set', stop: 1, group: 1, item: 'artillery-shell', comparator: '', value: 40, dry_run: false });
  const asked = await shipRequestTool(done, checks).run(hands, { platform: 'Rex', item: 'artillery-shell', count: 40, from: 'nauvis', smallest_load: 0 });
  for (const r of [wait, asked] as { ok: boolean; warnings?: string[] }[]) assert.deepEqual([r.ok, r.warnings], [true, WARNING]);
});

const done = (async () => ({ ok: true, platform: 'Rex' })) as never;
const set = { platform: 'Rex', action: 'set', stop: 1, group: 1, item: 'artillery-shell', comparator: '', value: 40, dry_run: false };

test('what ends the extra look or is left open reaches the answer, ok as the call had it', async () => {
  const cut: Checks = { ...checks, look: async () => ({ interrupted: 'alarm', reason: 'biters are here', next: 'call close_map' }) };
  const res = await shipWaitTool(done, cut).run(hands, set) as { ok: boolean; interrupted?: string; reason?: string; next?: string };
  assert.deepEqual([res.ok, res.interrupted, res.reason, res.next], [true, 'alarm', 'biters are here', 'call close_map']);
});

test('setting a ≤ condition without a comparator gives no room or stock warning', async () => {
  const at: Checks = { ...checks, look: async () => ({ seen: { ...seen(ship(), 0), stops: [{ planet: 'nauvis', conditions: [{ type: 'item_count', item: 'artillery-shell', sign: '≤', count: 40 }] }] } }) };
  const res = await shipWaitTool(done, at).run(hands, set) as { warnings?: string[] };
  assert.equal(res.warnings, undefined);
});

test('a condition that cannot be read is listed as cannot tell, not as unmet', () => {
  const s: ShipSeen = { ship: ship(), current: 1, waited: STANDS_TICKS + 3600, stops: [{ planet: 'nauvis', conditions: [
    { type: 'item_count', item: 'calcite', sign: '≥', count: 50 }, { type: 'fluid_count', mode: 'and', item: 'thruster-fuel', sign: '≥', count: 1000 }] }] };
  assert.equal(standing(s), 'the ship has stood over nauvis for 11 game minutes; not yet met: calcite have 0, want ≥ 50; cannot tell: thruster-fuel ≥ 1000');
});

test('no extra look for a read, a removal, a dry run or a time or fluid wait; a removed request looks once, for the waits to take out', async () => {
  let looks = 0;
  const counting: Checks = { look: async () => { looks++; return {}; }, kind: async (_h, item) => (item === 'thruster-fuel' ? { unknown: true } : { stack: 1 }) as never };
  const wait = shipWaitTool(done, counting);
  for (const o of [{ action: 'look' }, { action: 'remove' }, { dry_run: true }, { item: 'time' }, { item: 'thruster-fuel' }]) await wait.run(hands, { ...set, ...o });
  await shipRequestTool(done, counting).run(hands, { platform: 'Rex', item: 'artillery-shell', count: 0, from: 'nauvis', smallest_load: 0 });
  assert.equal(looks, 1); // before the change; the fake look sees nothing, so the plan is not looked at again
});
