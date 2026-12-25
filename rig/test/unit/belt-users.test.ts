// Unit: who lives on a belt is told once before it is cut, turned or given other items; the same call again acts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../src/memory.ts';
import { buildGhostsTool } from '../../../agent/src/ghosts-tool.ts';
import { fakeHands } from '../../../agent/test/unit/helpers.ts';
import { beltStakes, runsOf, stakesText, type BeltChange, type Stakes } from '../../src/belt-line.ts';
import { buildPlanTool, defaultTools, pickUpEntity, place, rotate } from '../../../agent/src/tools.ts';

// The coal belt that stood full: the only coal feed of the smelting array.
const coal: Stakes = { cut: { at: { x: -33.5, y: 80.5 }, feeds: [{ name: 'stone-furnace', count: 96 }], ends: [{ x: -21.5, y: 97.5 }], items: ['coal'], other: [] } };
// Bricks and steel sent down the iron plate line.
const plates: Stakes = { joins: [{ at: { x: 3.5, y: 4.5 }, feeds: [{ name: 'assembling-machine-1', count: 3 }], ends: [{ x: 9.5, y: 4.5 }], items: ['iron-plate'], brings: ['steel-plate', 'stone-brick'] }] };

test('the coal case names who lives on the belt and the way out', () => {
  const t = stakesText(coal)!;
  for (const re of [/96 stone-furnace/, /end at -21\.5, 97\.5/, /carries coal/, /splitter/]) assert.match(t, re);
});

test('the steel case names the items and the end consumers', () => {
  const t = stakesText(plates)!;
  for (const re of [/puts steel-plate, stone-brick onto/, /carries iron-plate/, /3 assembling-machine-1/]) assert.match(t, re);
});

test('no warning for a stub, another supply of the same, or a join of the same item', () => {
  assert.equal(stakesText({ cut: { ...coal.cut!, feeds: [] } }), undefined);
  assert.equal(stakesText({ cut: { ...coal.cut!, other: ['coal'] } }), undefined);
  assert.ok(stakesText({ cut: { ...coal.cut!, other: ['iron-ore'] } }));
  assert.equal(stakesText({ joins: [{ ...plates.joins![0]!, brings: ['iron-plate'] }] }), undefined);
});

const bridge = (reply: unknown, sent: any[] = []) => ({ raw: async (r: any) => { sent.push(r); return { ok: true, result: JSON.stringify(reply) }; } }) as any;

test('one query a call; empty Lua tables become lists', async () => {
  const sent: any[] = [];
  const s = await beltStakes(bridge({ asked: true, cut: { at: { x: 1, y: 1 }, feeds: {}, ends: {}, items: {}, other: {} } }, sent), 'a1', [{ x: 1, y: 1, dir: null }, { x: 2, y: 1, dir: 'east' }]);
  assert.deepEqual(s.cut!.feeds, []);
  assert.equal(sent.length, 1);
  assert.match(sent[0].code, /ghost_type/);
});

test('rotate and pick_up_entity tell first and act on the same call again', async () => {
  let acted = 0;
  const via = { bridge: bridge({ asked: true, ...coal }), name: 'a1' };
  const h = { bridge: via.bridge, name: 'a1', looks: { p: via, changed: () => {}, memory: new Memory() },
    nearby: async () => [], rotateEntity: async () => { acted++; return { ok: true }; }, pickUpEntity: async () => { acted++; return { ok: true }; } } as any;
  const turn = { name: 'transport-belt', x: -33.5, y: 80.5, direction: 'west' };
  const first = await rotate.run(h, turn, {} as any) as any;
  assert.equal(first.ok, false);
  assert.match(first.reason, /96 stone-furnace.*again within 2 minutes/);
  assert.equal(acted, 0);
  await rotate.run(h, turn, {} as any);
  assert.equal(acted, 1);
  const take = { name: 'transport-belt', x: -33.5, y: 80.5 };
  assert.equal((await pickUpEntity.run(h, take, {} as any) as any).ok, false);
  await pickUpEntity.run(h, take, {} as any);
  assert.equal(acted, 2);
});

const east = (x: number, y: number, more: Partial<BeltChange> = {}): BeltChange => ({ x, y, dir: 'east', ...more });

test('a plan is judged by connected runs: a coal extension and an iron stub apart, a turn, an underground and a splitter together', () => {
  const r = runsOf([east(1.5, 1.5), east(2.5, 1.5), east(1.5, 8.5), { x: 3.5, y: 1.5, dir: 'south' }, { x: 3.5, y: 2.5, dir: 'south' }]);
  assert.equal(new Set([r[0], r[1], r[3], r[4]]).size, 1);
  assert.notEqual(r[2], r[0]);
  const u = runsOf([east(1.5, 1.5, { entrance: true }), east(6.5, 1.5, { exit: true }), east(2.5, 1.5 + 2)]);
  assert.equal(u[0], u[1]);
  assert.notEqual(u[2], u[0]);
  const s = runsOf([east(5.5, 1.5, { split: 'a' }), east(5.5, 2.5, { split: 'a' }), east(6.5, 2.5)]);
  assert.equal(new Set(s).size, 1);
  const head = runsOf([east(1.5, 1.5), { x: 2.5, y: 1.5, dir: 'west' }]);
  assert.notEqual(head[0], head[1]);
});

test('every join of a run is judged, and only the ones that bring something new are said', () => {
  const j = plates.joins![0]!;
  const t = stakesText({ joins: [{ ...j, brings: ['iron-plate'] }, { ...j, at: { x: 7.5, y: 8.5 } }] })!;
  assert.match(t, /at 7\.5, 8\.5/);
  assert.doesNotMatch(t, /at 3\.5, 4\.5/);
});

/** A bridge on which the coal belt runs under whatever is asked about; the changes of each query are kept. */
function coalHands() {
  const queries: BeltChange[][] = [];
  const bridge = { raw: async (r: any) => {
    const a = r.code.includes('cutFrom') ? JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]) : undefined;
    if (a) queries.push(a.changes);
    return { ok: true, result: JSON.stringify(a ? { asked: true, ...coal } : {}) };
  } };
  const f = fakeHands();
  const hands = Object.assign(f.hands as any, { bridge, name: 'a1', nearby: async () => [], looks: { p: { bridge, name: 'a1' }, changed: () => {}, memory: new Memory() } });
  return { hands, queries };
}
const refused = (r: any) => /not done yet/.test(r.reason ?? '');

test('another wording of the reason, or another tool, does not ask again', async () => {
  const belt = { name: 'transport-belt', x: 1.5, y: 1.5, direction: 'east' };
  const plan = buildPlanTool();
  const planned = (reason: string) => ({ entities: [belt], anchor_x: 10, anchor_y: 10, dry_run: false, partial: false, reason });
  for (const [name, call] of [
    ['rotate', (h: any, reason: string) => rotate.run(h, { name: belt.name, x: 11.5, y: 11.5, direction: 'east', reason } as any, {} as any)],
    ['place', (h: any, reason: string) => place.run(h, { item: belt.name, x: 11.5, y: 11.5, direction: 'east', reason } as any, {} as any)],
    ['build_plan', (h: any, reason: string) => plan.run(h, planned(reason), {} as any)],
  ] as const) {
    const { hands } = coalHands();
    assert.ok(refused(await call(hands, 'to feed the furnaces')), name);
    assert.ok(!refused(await call(hands, 'the furnaces need feeding')), name);
  }
  const { hands } = coalHands();
  assert.ok(refused(await plan.run(hands, planned('one'), {} as any)));
  assert.ok(!refused(await rotate.run(hands, { name: belt.name, x: 11.5, y: 11.5, direction: 'east' } as any, {} as any)), 'the same change through rotate');
  assert.ok(refused(await rotate.run(hands, { name: belt.name, x: 11.5, y: 11.5, direction: 'north' } as any, {} as any)), 'another change asks');
});

test('build_ghosts: the second call with another reason builds', async () => {
  const { hands } = coalHands();
  Object.assign(hands, { nearby: async (_r: number, o: any) => (o?.types ? [{ name: 'entity-ghost', type: 'entity-ghost', ghost: 'transport-belt', position: { x: 0.5, y: 7.5 }, direction: 8 }] : []),
    self: async () => ({ position: { x: 0, y: 0 }, tick: 100, inventory: [] }) });
  hands.looks.inventory = async () => ({ value: [{ name: 'transport-belt', count: 5 }] });
  hands.looks.combat = async () => ({ tick: 100, position: { x: 0, y: 0 }, enemies: [], turrets: [], alerts: [] });
  const t = buildGhostsTool(buildPlanTool());
  const call = async (reason: string) => t.run(hands, { x: 0, y: 8, dry_run: false, area: '', reason } as any, {} as any);
  assert.ok(refused(await call('the ghosts wait')));
  assert.ok(!refused(await call('finishing the drawing')));
});

test('route_belt: the second call with another reason goes on', async () => {
  const { hands, queries } = coalHands();
  const stakes = hands.bridge.raw;
  Object.assign(hands, {
    self: async () => ({ tick: 5, position: { x: 0, y: 0 }, render_mode: 'game', cursor: null, reach: { build: 10, reach: 10 }, scale: 1, inventory: [{ name: 'transport-belt', count: 50 }] }),
    view: async () => ({ position: { x: 0, y: 0 } }), window: { w: 1280, h: 720 }, ptsPerTile: () => 48,
    looks: { p: hands.looks.p, memory: new Memory(), map: async (a: any) => ({ ok: true, value: { rect: a } }), changed: () => {}, at: async () => ({ ok: false }) },
  });
  hands.bridge.raw = async (r: any) => {
    if (!r.code.includes('string.format')) return stakes(r);
    const A = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]);
    return { ok: true, result: JSON.stringify(Array.from({ length: A.h }, () => '0'.repeat(A.w))) };
  };
  const t = defaultTools().get('route_belt')!;
  const call = (reason: string) => t.run(hands, { from_x: 1, from_y: 1, to_x: 8, to_y: 1, end_direction: 'any', undergrounds: false, dry_run: false, join: true, reason } as any, {} as any);
  assert.ok(refused(await call('coal to the boilers')));
  assert.ok(!refused(await call('the boilers want coal')));
  assert.equal(queries.length, 1);
});

test('a splitter asks about the two tiles it stands on, across the way it runs: a belt beside it is not its business', async () => {
  for (const [direction, x, y, tiles] of [['north', 4, 2.5, [[3.5, 2.5], [4.5, 2.5]]], ['east', 2.5, 4, [[2.5, 3.5], [2.5, 4.5]]]] as const) {
    const { hands, queries } = coalHands();
    await place.run(hands, { item: 'splitter', x, y, direction } as any, {} as any);
    assert.deepEqual(queries[0]!.map((c) => [c.x, c.y]), tiles);
    assert.equal(queries[0]![0]!.split, queries[0]![1]!.split);
  }
});
