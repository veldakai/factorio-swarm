// A plain chest behind a machine inside a logistic square is told once, outside it not, whether the chest or the inserter comes last;
// place puts a plain chest over a logistic chest only when asked a second time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { robotBuildTool } from '../../src/robot-build-tool.ts';
import { buildPlanTool, place, placeInserterTool } from '../../src/tools.ts';
import { DIR_NUM, type Dir } from '../../../rig/src/build.ts';

type Thing = { name: string; position: { x: number; y: number }; direction?: number; type?: string };
const at = (name: string, x: number, y: number, more: object = {}): Thing => ({ name, position: { x, y }, ...more });
// the machine at 10.5, 10.5; the inserter below it takes from north (0) and drops into the chest at 10.5, 13.5
const CHEST = { x: 10.5, y: 13.5 };
const CELL = [at('assembling-machine-2', 10.5, 10.5), at('inserter', 10.5, 12.5, { direction: 0 })];
const PORT = at('roboport', 20, 20);

function hands(things: Thing[], locked = '[]') {
  const placed: string[] = [];
  const h = {
    nearby: async (radius: number, o: { center: { x: number; y: number }; names?: string[]; types?: string[] }) => things.filter((t) => Math.hypot(t.position.x - o.center.x, t.position.y - o.center.y) <= radius
      && (!o.names || o.names.includes(t.name)) && (!o.types || o.types.includes(t.type ?? ''))),
    place: async (item: string, position: { x: number; y: number }, o: { direction?: string } = {}) => {
      placed.push(item);
      if (/inserter$/.test(item)) things.push(at(item, position.x, position.y, { direction: ['north', 'east', 'south', 'west'].indexOf(o.direction ?? 'north') * 4 }));
      return { ok: true, entity: { name: item, position } };
    },
    self: async () => ({ tick: 100, position: { x: 8, y: 13 }, crafting: [], inventory: [] }),
    looks: { memory: new Memory(), changed: () => {}, p: { name: 't', bridge: { raw: async () => ({ ok: true, result: locked }) } } },
  };
  return { h: h as never, placed };
}
const put = (h: never, item: string, reason = '') => place.run(h, { item, ...CHEST, direction: '', reason }) as Promise<any>;

test('a steel chest behind a machine in a logistic square gets the line, once for the place', async () => {
  const { h } = hands([...CELL, PORT]);
  const r = await put(h, 'steel-chest');
  assert.equal(r.ok, true, String(r.reason));
  assert.match(r.blind_chest, /^robots do not see the steel-chest at 10.5, 13.5; .*passive-provider-chest.*fast replace$/);
  assert.equal((await put(h, 'steel-chest')).blind_chest, undefined);
});

test('no line outside a network, for a chest filled by hand, one that feeds a turret, or before logistic chests are researched', async () => {
  for (const [things, locked] of [
    [[...CELL], '[]'],
    [[...CELL, at('roboport', 40, 20)], '[]'],
    [[PORT], '[]'],
    [[...CELL, PORT, at('inserter', 10.5, 14.5, { direction: 0 }), at('gun-turret', 11, 16)], '[]'],
    [[...CELL, PORT], '["passive-provider-chest"]'],
  ] as const) {
    const r = await put(hands([...things], locked).h, 'steel-chest');
    assert.equal(r.ok, true, String(r.reason));
    assert.equal(r.blind_chest, undefined, JSON.stringify([things, locked]));
  }
});

test('a plain chest over a logistic chest is refused also with a reason; the same call again within 5 minutes goes through', async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const s = hands([at('passive-provider-chest', CHEST.x, CHEST.y, { type: 'logistic-container' })]);
  const no = await put(s.h, 'steel-chest', 'the owner asked for it');
  assert.equal(no.ok, false);
  assert.match(no.reason, /passive-provider-chest at 10.5, 13.5 is a logistic chest and robots do not see a steel-chest.*take passive-provider-chest.*same call again within 5 minutes/);
  assert.deepEqual(s.placed, []);
  assert.equal((await put(s.h, 'iron-chest')).ok, false, 'another item is another question');
  now += 5 * 60_000;
  assert.equal((await put(s.h, 'steel-chest')).ok, true);
  assert.deepEqual(s.placed, ['steel-chest']);
  now += 1;
  assert.equal((await put(s.h, 'steel-chest')).ok, false, 'after 5 minutes it is asked again');
  assert.equal((await put(hands([at('passive-provider-chest', CHEST.x, CHEST.y, { type: 'logistic-container' })]).h, 'steel-chest')).ok, false, 'another agent is asked itself');
});

// The chest stands first; the machine is north of the inserter's tile, the inserter carries south into the chest.
const STANDING = () => [at('assembling-machine-2', 10.5, 10.5), at('steel-chest', CHEST.x, CHEST.y), PORT];
const LINE = /^robots do not see the steel-chest at 10.5, 13.5; .*passive-provider-chest/;

test('place of an inserter that fills a standing chest from a machine gives the line, once for the chest', async () => {
  const s = hands(STANDING());
  const run = () => place.run(s.h, { item: 'inserter', x: 10.5, y: 12.5, direction: '', carries: 'south', reason: '' }) as Promise<any>;
  const r = await run();
  assert.equal(r.ok, true, String(r.reason));
  assert.match(r.blind_chest, LINE);
  assert.equal((await run()).blind_chest, undefined);
  const hand = hands([at('steel-chest', CHEST.x, CHEST.y), PORT]);
  assert.equal(((await place.run(hand.h, { item: 'inserter', x: 10.5, y: 12.5, direction: '', carries: 'south', reason: '' })) as any).blind_chest, undefined, 'no machine');
});

test('place_inserter that fills a standing chest from a machine gives the line, once for the chest', async () => {
  const s = hands(STANDING());
  const ends = { pickup: { x: 10.5, y: 11.5 }, drop: { x: 10.5, y: 13.5 }, pickup_target: { name: 'assembling-machine-2' }, drop_target: { name: 'steel-chest' } };
  Object.assign(s.h as object, {
    name: 't', bridge: { raw: async () => ({ ok: true, result: JSON.stringify(ends) }) },
    closeGui: async () => ({ ok: true }), select: async () => ({ ok: true }), releaseAll: async () => {}, clearCursor: async () => ({ ok: true }),
  });
  const run = () => placeInserterTool.run(s.h, { x: 10.5, y: 12.5, carries: 'south', item: 'inserter' }) as Promise<any>;
  const r = await run();
  assert.equal(r.ok, true, String(r.reason));
  assert.match(r.blind_chest, LINE);
  assert.equal((await run()).blind_chest, undefined);
});

/** A world build_plan builds in: the routine's read-only queries, and place adds what stands. */
function world(standing: Thing[]) {
  const things = [...standing];
  const size = (n: string) => (n.startsWith('assembling') ? 3 : n === 'roboport' ? 4 : 1);
  const boxOf = (name: string, p: { x: number; y: number }) => ({ left_top: { x: p.x - size(name) * 0.4, y: p.y - size(name) * 0.4 }, right_bottom: { x: p.x + size(name) * 0.4, y: p.y + size(name) * 0.4 } });
  const answer = (code: string): unknown => {
    const A = JSON.parse(code.match(/\[==\[(.*)\]==\]/s)![1]!);
    if (code.includes('fluidbox_prototypes')) return Object.fromEntries(A.names.map((n: string) => [n, { name: n, item: n, supports_direction: /inserter|assembling/.test(n), tile_width: size(n), tile_height: size(n), box: boxOf(n, { x: 0, y: 0 }), fluidboxes: {} }]));
    if (code.includes('can_place_entity')) return A.list.map(() => [true, false]);
    if (code.includes('belt_to_ground_type')) return A.list.map((c: any) => {
      const t = things.find((e) => e.name === c.name && e.position.x === c.position.x && e.position.y === c.position.y);
      return { type: c.name, water: false, hits: {}, ...(t ? { there: { name: t.name, direction: t.direction ?? 0 } } : {}) };
    });
    return {};
  };
  const s = hands(things);
  const pos = { x: 8, y: 13 };
  Object.assign(s.h as object, {
    name: 'a1', window: { w: 1280, h: 720, pxPerPt: 2 }, bridge: { raw: async (r: { code: string }) => ({ ok: true, result: JSON.stringify(answer(r.code)) }) },
    self: async () => ({ tick: 100, position: pos, reach: { build: 10, reach: 10, resource: 2.7 }, render_mode: 'game', scale: 1.25, opened: 'none', cursor: null, inventory: [{ name: 'inserter', count: 5 }, { name: 'steel-chest', count: 5 }] }),
    view: async () => ({ position: pos, zoom: 1.5, render_mode: 'game', density: 2 }), ptsPerTile: () => 48, guiRects: async () => [],
    closeGui: async () => ({ ok: true }), closeMap: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => {},
    walkTo: async (p: object) => ({ ok: true, position: p }),
    place: async (item: string, p: { x: number; y: number }, o: { direction?: Dir } = {}) => { things.push(at(item, p.x, p.y, { direction: DIR_NUM[o.direction ?? 'north'] })); return { ok: true, entity: {} }; },
  });
  Object.assign((s.h as { looks: object }).looks, { at: async () => ({ ok: false }), map: async (a: { left_top: object; right_bottom: object }) => ({ ok: true, value: { rect: a } }) });
  return { h: s.h, things };
}
const plan = (h: never, entities: object[], dry_run = false) => buildPlanTool().run(h, { entities, anchor_x: 0, anchor_y: 0, dry_run, partial: false, join: false, reason: '' }) as Promise<any>;
const INSERTER = { name: 'inserter', x: 10.5, y: 12.5, carries: 'south' };

test('build_plan with chest and inserter gives exactly one line, and none on a dry run', async () => {
  const stands = [at('assembling-machine-2', 10.5, 10.5), PORT];
  const rows = [{ name: 'steel-chest', ...CHEST }, INSERTER];
  const dry = await plan(world(stands).h, rows, true);
  assert.equal(dry.ok, true, String(dry.reason));
  assert.equal(dry.blind_chest, undefined);
  const w = world(stands);
  const r = await plan(w.h, rows);
  assert.equal(r.ok, true, String(r.reason));
  assert.match(r.blind_chest, LINE);
  assert.doesNotMatch(r.blind_chest, /more of this plan/);
  assert.equal(JSON.stringify(r).match(/robots do not see/g)!.length, 1);
  assert.equal((await plan(w.h, rows)).blind_chest, undefined);
});

test('build_plan of an inserter alone that fills a standing chest from a machine gives the line', async () => {
  const r = await plan(world(STANDING()).h, [INSERTER]);
  assert.equal(r.ok, true, String(r.reason));
  assert.match(r.blind_chest, LINE);
});

test('robot_build: drawn chests are told in one line, a dry run is not', async () => {
  const rows = [{ name: 'iron-chest', ...CHEST }, { name: 'steel-chest', x: 30.5, y: 13.5 }, { name: 'inserter', x: 30.5, y: 12.5, carries: 'south' }, { name: 'assembling-machine-1', x: 30.5, y: 10.5 }];
  const tool = robotBuildTool(undefined, (async () => ({ ok: true })) as never);
  const run = async (dry_run: boolean) => (await tool.run(hands([...CELL, PORT]).h, { entities: rows, dry_run })) as any;
  assert.match((await run(false)).blind_chest, /iron-chest at 10.5, 13.5 \(nor 1 more of this plan\)/);
  assert.equal((await run(true)).blind_chest, undefined);
});
