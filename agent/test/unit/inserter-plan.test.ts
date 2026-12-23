// Unit: inserters at the model's surface are given by the way they carry; code keeps the raw direction; the answer says what moves where.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inserterReport, rawEntries, shownEntry } from '../../src/inserter-plan.ts';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const plan = (entities: unknown) => ({ entities, anchor_x: 0, anchor_y: 0, dry_run: false, partial: false, join: false, reason: '' });

test('an inserter given by direction is refused before anything happens, with both readings', async () => {
  const { hands, calls } = fakeHands();
  const r = await defaultTools().get('build_plan')!.run(hands, plan([{ name: 'inserter', x: 1.5, y: 182.5, direction: 'south' }])) as any;
  assert.equal(r.ok, false);
  assert.match(r.reason, /entry 1 \(inserter at 1\.5, 182\.5\).*"carries": "north" if it picks up from the south and carries north, or "carries": "south"/);
  assert.deepEqual(calls.filter((c) => c[0] !== 'looks.changed'), []);
  const p = await defaultTools().get('place')!.run(hands, { item: 'inserter', x: 1.5, y: 2.5, direction: 'south' }) as any;
  assert.match(p.reason, /"carries"/);
  assert.equal(calls.some((c) => c[0] === 'place'), false);
});

test('carries becomes the raw direction, and a code entry is shown by the way it carries', () => {
  const r = rawEntries([{ name: 'long-handed-inserter', x: 0, y: 0, carries: 'south' }, { name: 'transport-belt', x: 1, y: 0, direction: 'east' }]);
  assert.deepEqual(r, { entries: [{ name: 'long-handed-inserter', x: 0, y: 0, direction: 'north' }, { name: 'transport-belt', x: 1, y: 0, direction: 'east' }] });
  assert.deepEqual(shownEntry({ name: 'inserter', x: 0, direction: 'north' as const }), { name: 'inserter', x: 0, carries: 'south' });
});

const end = (name: string | undefined, type: string | undefined, x: number, y: number) => ({ position: { x, y }, name, type });
const machine = (x: number) => end('assembling-machine-3', 'assembling-machine', x, 184.5);
const xs = [0, 1, 2, 3, 4].map((k) => 1.5 + 3 * k);
/** The blue row: belt y 181.5, inserters y 182.5, machines y 184.5, outputs y 186.5 into chests y 187.5. */
const row = (reversed: boolean, lies: string[] = []) => ({ looks: { at: async (q: { name: string; position: { x: number; y: number } }) => {
  const { x, y } = q.position;
  const belt = end('transport-belt', 'transport-belt', x, 181.5);
  if (y === 182.5) return { ok: true, value: { ends: reversed ? { pickup: machine(x), drop: belt } : { pickup: belt, drop: machine(x) } } };
  if (y === 186.5) return { ok: true, value: { ends: { pickup: machine(x), drop: end('iron-chest', 'container', x, 187.5) } } };
  return { ok: true, value: y === 181.5 ? { contents: lies.map((name) => ({ name, count: 1 })) } : y === 184.5 ? { recipe: 'chemical-science-pack' } : { contents: [] } };
} } }) as any;
const inserters = [182.5, 186.5].flatMap((y) => xs.map((x) => ({ name: 'inserter', x, y })));

test('the blue row built the right way is told grouped and nothing is wrong', async () => {
  const r = await inserterReport(row(false, ['sulfur']), inserters, true);
  assert.deepEqual(r.inserters, ['5 x inserter: transport-belt -> assembling-machine-3 (at 1.5,182.5; 4.5,182.5; 7.5,182.5 and 2 more)',
    '5 x inserter: assembling-machine-3 -> iron-chest (at 1.5,186.5; 4.5,186.5; 7.5,186.5 and 2 more)']);
  assert.equal(r.inserters_probably_wrong, undefined);
});

test('the blue row built the wrong way round is named: machines only emptied, and ingredients on the belt put into', async () => {
  const bare = await inserterReport(row(true), inserters, true);
  assert.match(bare.inserters_probably_wrong![0]!, /^5 assembling-machine-3 .*only take out of it/);
  const fed = await inserterReport(row(true, ['sulfur']), inserters, true);
  assert.match(fed.inserters_probably_wrong![0]!, /^5 inserters .*into the transport-belt that holds sulfur.*chemical-science-pack/);
});

test('a steel feed: the line says which way; an empty end is wrong only once the plan is complete', async () => {
  const h = { looks: { at: async () => ({ ok: true, value: { ends: { pickup: end('steel-furnace', 'furnace', 9, 9), drop: end(undefined, undefined, 9.5, 11.5) } } }) } } as any;
  const one = [{ name: 'inserter', x: 9.5, y: 10.5 }];
  const done = await inserterReport(h, one, true);
  assert.deepEqual(done.inserters, ['1 x inserter: steel-furnace -> empty ground (at 9.5,10.5)']);
  assert.match(done.inserters_probably_wrong![0]!, /empty ground where it puts into/);
  assert.equal((await inserterReport(h, one, false)).inserters_probably_wrong, undefined);
});
