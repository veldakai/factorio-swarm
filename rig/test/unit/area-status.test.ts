// Unit: the folding of machine statuses into what the map shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_AT, readAreaStatus, shownStatus, summarize } from '../../src/area-status.ts';

const at = (n: number) => Array.from({ length: n }, (_, i) => ({ x: i, y: 0 }));

test('working counts apart from standing, statuses of one meaning merge, places are capped', () => {
  const [a, b] = summarize({
    lab: { working: { n: 9, at: at(5) } },
    foundry: { working: { n: 2, at: [] }, low_power: { n: 1, at: [] }, no_ingredients: { n: 4, at: at(4) }, fluid_ingredient_shortage: { n: 3, at: at(3) }, full_output: { n: 1, at: at(1) } },
  });
  assert.equal(a!.name, 'foundry'); // the kind with most standing first
  assert.deepEqual([a!.working, a!.low_power, a!.still], [3, 1, 8]);
  assert.deepEqual(Object.keys(a!.why), ['no ingredients', 'output full']);
  assert.deepEqual([a!.why['no ingredients']!.n, a!.why['no ingredients']!.at.length], [7, MAX_AT]);
  assert.deepEqual([b!.working, b!.still], [9, 0]);
});

test('a status without words of its own is said as it is', () => {
  assert.equal(shownStatus('no_minable_resources'), 'missing resource');
  assert.equal(shownStatus('turned_off_during_daytime'), 'turned off during daytime');
});

test('the read takes the empty table Lua sends for no machine', async () => {
  const bridge = { raw: async () => ({ ok: true, result: JSON.stringify({ planet: 'nauvis', kinds: [], hidden: 0 }) }) };
  const r = await readAreaStatus(bridge as never, 'p', { left_top: { x: 0, y: 0 }, right_bottom: { x: 8, y: 8 } });
  assert.deepEqual(r, { planet: 'nauvis', kinds: [], hidden: 0, uncharted: 0 });
});

test('the read passes on how many chunks of the box are not charted', async () => {
  const bridge = { raw: async () => ({ ok: true, result: JSON.stringify({ planet: 'nauvis', kinds: [], hidden: 0, uncharted: 3 }) }) };
  assert.equal((await readAreaStatus(bridge as never, 'p', { left_top: { x: 0, y: 0 }, right_bottom: { x: 64, y: 64 } })).uncharted, 3);
});
