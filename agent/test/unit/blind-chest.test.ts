// A plain chest behind a machine inside a logistic square is told once, outside it not; place does not downgrade a logistic chest.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { robotBuildTool } from '../../src/robot-build-tool.ts';
import { place } from '../../src/tools.ts';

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
    place: async (item: string, position: { x: number; y: number }) => { placed.push(item); return { ok: true, entity: { name: item, position } }; },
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

test('a plain chest over a logistic chest is refused; with a reason it goes through', async () => {
  const s = hands([at('passive-provider-chest', CHEST.x, CHEST.y, { type: 'logistic-container' })]);
  const no = await put(s.h, 'steel-chest');
  assert.equal(no.ok, false);
  assert.match(no.reason, /passive-provider-chest at 10.5, 13.5 is a logistic chest and robots do not see a steel-chest/);
  assert.deepEqual(s.placed, []);
  assert.equal((await put(s.h, 'steel-chest', 'the owner asked for it')).ok, true);
  assert.deepEqual(s.placed, ['steel-chest']);
});

test('robot_build: drawn chests are told in one line, a dry run is not', async () => {
  const rows = [{ name: 'iron-chest', ...CHEST }, { name: 'steel-chest', x: 30.5, y: 13.5 }, { name: 'inserter', x: 30.5, y: 12.5, carries: 'south' }, { name: 'assembling-machine-1', x: 30.5, y: 10.5 }];
  const tool = robotBuildTool(undefined, (async () => ({ ok: true })) as never);
  const run = async (dry_run: boolean) => (await tool.run(hands([...CELL, PORT]).h, { entities: rows, dry_run })) as any;
  assert.match((await run(false)).blind_chest, /iron-chest at 10.5, 13.5 \(nor 1 more of this plan\)/);
  assert.equal((await run(true)).blind_chest, undefined);
});
