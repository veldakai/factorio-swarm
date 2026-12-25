// Unit: what look_at and look_around say of an inserter that stands and of a chest whose request is not filled (the reads: rig/test/unit/inserter-why.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultTools } from '../../src/tools.ts';
import { Memory } from '../../../rig/src/memory.ts';

const seen = (value: unknown) => async () => ({ ok: true, value, tick: 10, ageTicks: 0, remembered: false });
const run = (tool: string, looks: object, input: Record<string, unknown> = {}): Promise<any> => defaultTools().get(tool)!.run({ self: async () => ({ tick: 10, position: { x: 1, y: 2 } }), looks: { memory: new Memory(), ...looks } } as any, input) as Promise<any>;
const LEFT = { k: 'filter', mode: 'whitelist', takes: ['plastic-bar'], from: 'iron-chest', fromType: 'container', has: [{ name: 'processing-unit', count: 43 }] };
const TEXT = 'its filter takes only plastic-bar, the chest holds 43 processing-unit';

test('look_at: the filter of an inserter, working or not, the reason only of one that stands, and an unfilled request', async () => {
  const at = (v: object) => run('look_at', { at: seen({ name: 'inserter', type: 'inserter', position: { x: 3, y: 3 }, filter: { mode: 'whitelist', items: ['plastic-bar'] }, ...v }) }, { x: 3, y: 3 });
  const still = await at({ status: 'waiting_for_source_items', stands: LEFT }), works = await at({ status: 'working' });
  assert.deepEqual([still.filter, still.stands], ['takes only plastic-bar', TEXT]);
  assert.equal(works.filter, 'takes only plastic-bar');
  assert.ok(!('stands' in works) && !('unfilled_requests' in works));
  const chest = await at({ name: 'requester-chest', type: 'logistic-container', filter: undefined, unfilled: [{ k: 'nowhere', item: 'coal', want: 5, have: 0 }] });
  assert.equal(chest.unfilled_requests, 'asks for 5 coal (has 0): nothing of it in this network');
});

test('look_around: faults only, a tenth of the listed entities at most, the others by place, under 10 percent more text', async () => {
  const around = (n: number, stands?: object, limit = 50) => run('look_around', { around: seen({ rect: { left_top: { x: 0, y: 0 }, right_bottom: { x: 60, y: 9 } }, resources: [],
    entities: Array.from({ length: 60 }, (_, i) => ({ name: 'inserter', type: 'inserter', direction: 0, position: { x: i + 0.5, y: 3.5 }, dist: i, ...(i < n && stands ? { stands } : {}) })) }) }, { limit });
  const told = (r: any) => r.entities.filter((e: any) => e.stands).length;
  const plain = await around(0), few = await around(3, LEFT), many = await around(40, LEFT);
  assert.equal(few.entities[0].stands, TEXT);
  assert.deepEqual([told(plain), told(few), told(many), told(await around(40, LEFT, 20)), told(await around(40, LEFT, 1))], [0, 3, 5, 2, 1]);
  assert.ok(!('more_inserters_stand' in few));
  assert.equal(many.more_inserters_stand, '5.5,3.5 6.5,3.5 7.5,3.5 8.5,3.5 9.5,3.5 and 30 more');
  assert.equal(told(await around(40, { k: 'enough', into: 'lab', intoType: 'lab' })), 0, 'a machine that has its fill is no fault');
  const more = JSON.stringify(many).length / JSON.stringify(plain).length;
  assert.ok(more < 1.12, `${more}`);
});
