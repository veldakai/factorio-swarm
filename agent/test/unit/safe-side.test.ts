// Work at a turret block is done from the side away from the attacks, and magazines for the own gun are kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { fromSafeSide, noteAttackSide, OWN_MAGAZINES } from '../../src/safe-side.ts';
import type { Hands, Tool } from '../../src/tools.ts';

type P = { x: number; y: number };
const BLOCK = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 4, y: 0 }];

/** A body at `at`, a row of turrets along y = 0, attacks seen from the north unless `foes` says otherwise. */
function world(o: { at?: P; turrets?: P[]; foes?: P[]; alarms?: P[]; nests?: P[]; base?: P[]; bag?: number; gun?: number; walk?: (to: P) => boolean } = {}) {
  const memory = new Memory();
  let me = o.at ?? { x: 0, y: -4 };
  const walks: P[] = [], ran: Record<string, unknown>[] = [];
  noteAttackSide(memory, { tick: 100, enemies: (o.foes ?? [{ x: 0, y: -30 }]).map((p) => ({ name: 'small-biter', kind: 'unit', count: 1, nearest: p, distance: 30 })), alerts: (o.alarms ?? []).map((p) => ({ ...p, type: 'entity_destroyed' as const, name: 'wall', tick: 100 })) });
  if (o.nests) memory.remember('threats', 'me', { nests: o.nests }, { tick: 100, wall: 0 });
  const hands = {
    self: async () => ({ position: me }),
    nearby: async (_r: number, q: { names?: string[]; types?: string[] }) => (q.names ? (o.turrets ?? BLOCK).map((position) => ({ name: 'gun-turret', position }))
      : q.types?.[0] === 'entity-ghost' ? [] : (o.base ?? []).map((position) => ({ name: 'assembling-machine-1', position }))),
    walkTo: async (to: P) => { walks.push(to); if (o.walk && !o.walk(to)) return { ok: false, reason: 'no path' }; me = to; return { ok: true, position: to }; },
    looks: {
      memory,
      inventory: async () => ({ ok: true, value: [{ name: 'firearm-magazine', count: o.bag ?? 100 }] }),
      weapons: async () => ({ guns: [], ammo: o.gun ? [{ name: 'firearm-magazine', count: o.gun }] : [] }),
    },
  } as unknown as Hands;
  const tool = (name: string) => fromSafeSide({ name, async run(_h: Hands, i: Record<string, unknown>) { ran.push(i); return { ok: true }; } } as unknown as Tool);
  const insert = (i: Record<string, unknown> = {}) => tool('insert_into').run(hands, { name: 'gun-turret', x: 0, y: 0, item: 'firearm-magazine', count: 10, also: ['2,0'], ...i }, undefined as never);
  return { walks, ran, tool, hands, insert };
}

test('standing before the first row, it walks behind it, within reach, away from where the enemies were', async () => {
  const w = world();
  const r = await w.insert() as Record<string, unknown>;
  assert.equal(w.walks.length, 1);
  assert.ok(w.walks[0]!.y >= 3 && Math.hypot(w.walks[0]!.x, w.walks[0]!.y) <= 8.5, JSON.stringify(w.walks));
  assert.match(String(r.stood), /behind/);
  await w.insert();
  assert.equal(w.walks.length, 1, 'behind already: the next call takes no step');
});

test('the side comes from the alarms, else the nest on the map, else the base', async () => {
  for (const { 0: name, 1: o } of [['alarm', { foes: [], alarms: [{ x: -40, y: 0 }] }], ['nest', { foes: [], nests: [{ x: -90, y: 0 }] }], ['base', { foes: [], base: [{ x: 30, y: 0 }] }]] as { 0: string; 1: Parameters<typeof world>[0] }[]) {
    const w = world({ ...o, at: { x: -5, y: 0 } });
    await w.insert();
    assert.ok(w.walks[0]!.x > 2, `${name}: ${JSON.stringify(w.walks)}`);
  }
});

test('two turrets are no block; no way behind leaves the tool as before', async () => {
  const two = world({ turrets: BLOCK.slice(0, 2), bag: 1 });
  await two.insert();
  assert.equal(two.walks.length, 0);
  assert.equal(two.ran.length, 1);
  const shut = world({ walk: () => false });
  const r = await shut.insert() as Record<string, unknown>;
  assert.equal(r.ok, true);
  assert.equal(shut.ran.length, 1);
});

test('placing the third turret, ghosts and repair at a block are done from behind too; a dry run is not', async () => {
  for (const [name, input] of [['place', { item: 'gun-turret', x: 4, y: 0 }], ['build_ghosts', { x: 0, y: 0 }], ['repair_area', { x: 0, y: 0 }]] as const) {
    const w = world(name === 'place' ? { turrets: BLOCK.slice(0, 2) } : {});
    await w.tool(name).run(w.hands, input, undefined as never);
    assert.equal(w.walks.length, 1, name);
    assert.ok(w.walks[0]!.y > 0, name);
  }
  const dry = world();
  await dry.tool('build_ghosts').run(dry.hands, { x: 0, y: 0, dry_run: true }, undefined as never);
  assert.equal(dry.walks.length, 0);
});

test(`with ${OWN_MAGAZINES} magazines or fewer in gun and bag none goes into a block, and it says so without walking`, async () => {
  const w = world({ bag: 15, gun: 5 });
  const r = await w.insert() as { ok: boolean; reason: string };
  assert.equal(r.ok, false);
  assert.match(r.reason, /you have 20 magazines .* keep 20/);
  assert.equal(w.ran.length + w.walks.length, 0);
});

test('only what is over 20 goes in, shared over the turrets of the call', async () => {
  const w = world({ bag: 25, gun: 5 });
  const r = await w.insert({ also: ['2,0', '4,0'] }) as unknown as { note: string };
  assert.deepEqual([w.ran[0]!.count, w.ran[0]!.also], [3, ['2,0', '4,0']]);
  assert.match(r.note, /at most 10 given/);
  const one = world({ bag: 21 });
  await one.insert();
  assert.deepEqual([one.ran[0]!.count, one.ran[0]!.also], [1, []]);
  const rich = world({ bag: 40 });
  await rich.insert();
  assert.equal(rich.ran[0]!.count, 10);
});
