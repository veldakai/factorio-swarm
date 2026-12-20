// Evaluation case files: every shipped case is valid, and the validator rejects the mistakes it exists for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCases, validateCase, FIXTURES, TRUTHS, CALLS } from '../../src/eval/schema.ts';
import { fixtureImpls } from '../../src/eval/fixtures.ts';
import { truthImpls } from '../../src/eval/truth.ts';

const good = () => ({
  id: 'act-x', level: 'action', version: 1, proves: 'p', tags: ['motor'], world: { save: 'lab', anchor: 'spawn' },
  setup: [{ fx: 'arena' }, { fx: 'place', entity: 'stone-furnace', at: [3, 0], as: 'f' }],
  act: { call: 'insertInto', args: { entity: '@f', item: 'coal', count: 5 } },
  expect: [{ truth: 'result_ok' }, { truth: 'entity_inventory', entity: '@f', role: 'fuel', item: 'coal', atLeast: 5, within: 60 }],
  limits: { wallSeconds: 20 }, repeats: { change: 1, nightly: 1, gate: 3 },
});
const problems = (mutate: (c: any) => void, id = 'act-x') => { const c: any = good(); mutate(c); return validateCase(c, id, 'action'); };

test('all shipped case files load and there are at least five action cases', () => {
  const all = loadCases();
  assert.ok(all.filter((c) => c.case.level === 'action').length >= 5);
  assert.equal(new Set(all.map((c) => c.case.id)).size, all.length);
});

test('a good case has no problems', () => assert.deepEqual(problems(() => {}), []));

test('mistakes are named', () => {
  assert.match(problems((c) => (c.id = 'x-act'))[0], /must (equal|start)/);
  assert.match(problems(() => {}, 'act-y').join(), /file name/);
  assert.match(problems((c) => (c.setup[0].fx = 'nuke')).join(), /fx must be one of/);
  assert.match(problems((c) => (c.act.args.entity = '@ghost')).join(), /@ghost|defined/);
  assert.match(problems((c) => delete c.act.args.item).join(), /missing "item"/);
  assert.match(problems((c) => (c.act.call = 'chat')).join(), /act.call/);
  assert.match(problems((c) => (c.expect[1].truth = 'telepathy')).join(), /truth must be/);
  assert.match(problems((c) => delete c.expect[1].atLeast).join(), /atLeast, atMost or equals/);
  assert.match(problems((c) => (c.limits.wallSeconds = 31)).join(), /over the level limit/);
  assert.match(problems((c) => (c.limits.usd = 1)).join(), /not allowed at level action/);
  assert.match(problems((c) => (c.setup[1].as = 'anchor')).join(), /defined twice/);
  assert.match(problems((c) => (c.setup[1].at = [1])).join(), /\[dx, dy\]/);
  assert.match(problems((c) => (c.expect[1].within = 0)).join(), /within/);
  assert.match(problems((c) => (c.setup[0].bogus = 1)).join(), /unknown field/);
  assert.match(problems((c) => (c.level = 'epic')).join(), /level must be/);
});

test('handles must be defined before use, and the boundary wall limit is allowed', () => {
  assert.match(problems((c) => c.setup.pop()).join(), /@f.*defined|defined/);
  assert.deepEqual(problems((c) => (c.limits.wallSeconds = 30)), []);
});

test('every fixture, truth and call in the tables has an implementation and the other way round', () => {
  assert.deepEqual(Object.keys(fixtureImpls).sort(), Object.keys(FIXTURES).sort());
  assert.deepEqual(Object.keys(truthImpls).sort(), Object.keys(TRUTHS).sort());
  for (const [name, c] of Object.entries(CALLS)) assert.deepEqual([...c.order].sort(), [...Object.keys({ ...c.required, ...c.optional })].sort(), name);
});

test('world.map: default or peaceful; peaceful only at the hand levels and only with a reason', () => {
  assert.deepEqual(problems((c) => (c.world.map = 'default')), []);
  assert.deepEqual(problems((c) => { c.world.map = 'peaceful'; c.world.mapReason = 'the fixture leaves the character standing still for a minute'; }), []);
  assert.match(problems((c) => (c.world.map = 'peaceful')).join(), /needs world.mapReason/);
  assert.match(problems((c) => { c.world.map = 'peaceful'; c.world.mapReason = 'short'; }).join(), /needs world.mapReason/);
  assert.match(problems((c) => (c.world.map = 'hard')).join(), /must be "default" or "peaceful"/);
  assert.match(problems((c) => (c.world.mapReason = 'a reason with no peaceful map')).join(), /only goes with/);
  const ms = (mutate: (c: any) => void) => { const c: any = JSON.parse(JSON.stringify(loadCases().find((l) => l.case.level === 'milestone')!.case)); mutate(c); return validateCase(c, c.id, 'milestone'); };
  assert.deepEqual(ms(() => {}), []);
  assert.match(ms((c) => { c.world.map = 'peaceful'; c.world.mapReason = 'a long enough reason here'; }).join(), /not allowed at level milestone/);
});
