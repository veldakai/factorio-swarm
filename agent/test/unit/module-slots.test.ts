// What look_at, look_around and the look after a transfer say of module slots, and the charter goal that asks for modules in the labs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultTools } from '../../src/tools.ts';
import { evaluate, loadCharter } from '../../src/goals.ts';
import { unitsOf } from '../../src/team.ts';
import { Memory } from '../../../rig/src/memory.ts';

const seen = (value: unknown) => async () => ({ ok: true, value, tick: 10, ageTicks: 0, remembered: false });
const run = (tool: string, hands: object, input: Record<string, unknown> = {}): Promise<any> => defaultTools().get(tool)!.run(hands as any, input) as Promise<any>;
const machine = (modules?: object) => ({ name: 'lab', type: 'lab', position: { x: 3, y: 3 }, status: 'working', ...(modules ? { modules } : {}) });
const self = async () => ({ tick: 10, position: { x: 1, y: 2 } });

test('look_at says how many module slots, what is in them and how many are empty; nothing for a thing without slots', async () => {
  const at = async (m?: object) => (await run('look_at', { self, looks: { memory: new Memory(), at: seen(machine(m)) } }, { x: 3, y: 3 }));
  assert.equal((await at({ slots: 2, empty: 1, items: [{ name: 'speed-module', count: 1 }] })).module_slots, '2 slots, 1 empty; in them: 1 speed-module');
  assert.equal((await at({ slots: 2, empty: 2 })).module_slots, '2 slots, 2 empty');
  assert.ok(!('module_slots' in await at()));
});

test('look_around: one line for each kind with an empty slot, no line when there is none, and a read that failed is said', async () => {
  const at = async (modules?: unknown) => (await run('look_around', { self, looks: { memory: new Memory(), around: seen({ rect: { left_top: { x: 0, y: 0 }, right_bottom: { x: 9, y: 9 } }, entities: [], resources: [], ...(modules ? { modules } : {}) }) } })).module_slots;
  const lab = { name: 'lab', machines: 6, slots: 12, empty: 10 }, silo = { name: 'rocket-silo', machines: 1, slots: 4, empty: 0 };
  assert.deepEqual(await at([silo, lab]), ['lab: 10 of 12 empty in 6']);
  assert.equal(await at([silo]), undefined);
  assert.equal(await at(), undefined);
  assert.equal(await at('not read: bridge gone'), 'not read: bridge gone');
});

test('after insert_into the answer shows the slots, and modules that went in are no unchanged count', async () => {
  const memory = new Memory(), now = machine({ slots: 2, empty: 0, items: [{ name: 'speed-module', count: 2 }] });
  memory.remember('at', 'lab@3,3', machine({ slots: 2, empty: 2 }), { tick: 1, wall: 0 });
  let looks = 0;
  const r = await run('insert_into', { self, nearby: async () => [], insertInto: async () => ({ ok: true, moved: 2, requested: null }), looks: { memory, changed: () => {}, at: async () => { looks++; return seen(now)(); } } },
    { name: 'lab', x: 3, y: 3, item: 'speed-module', exact: false, also: [] });
  assert.equal(r.now_in_it.module_slots, '2 slots, 0 empty; in them: 2 speed-module');
  assert.deepEqual([r.now_in_it.note, looks], [undefined, 1]);
});

test('put_in_slot: the open window gives the same line', async () => {
  const opened = async () => ({ name: 'lab', type: 'lab', position: { x: 3, y: 3 }, status: 'working', recipe: null, progress: null, inventories: { modules: { size: 2, items: [{ slot: 1, name: 'speed-module', count: 1 }] } } });
  const r = await run('put_in_slot', { self, nearby: async () => [], opened, putInSlot: async () => ({ ok: true, item: 'speed-module', count: 1 }), looks: { memory: new Memory(), changed: () => {} } }, { name: 'lab', x: 3, y: 3, role: 'modules', slot: 1, item: 'speed-module', reason: '' });
  assert.equal(r.now_in_it.module_slots, '2 slots, 1 empty; in them: 1 speed-module');
});

test('automated-base-1 asks for modules in the 20 labs, as a part of the lab unit; 19 are not enough', () => {
  const c = loadCharter('automated-base-1'), m = new Memory(), at = () => evaluate(c, { memory: m, events: [], tick: 100 }).get('labs-modules')!;
  assert.equal(unitsOf(c)[0]!.id, 'labs-supplied');
  assert.equal(at().status, 'unknown');
  const saw = (x: number, modules?: number) => m.remember('byhand', `lab@${x},0`, { name: 'lab', position: { x, y: 0 }, makes: [], missing: [], ...(modules ? { modules } : {}) }, { tick: 0, wall: 0 });
  for (let i = 0; i < 20; i++) saw(i, i < 19 ? 2 : undefined);
  assert.equal(at().status, 'not_done');
  saw(19, 1);
  assert.equal(at().status, 'done');
});
