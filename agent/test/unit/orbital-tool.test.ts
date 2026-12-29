// orbital_drop as a model calls it: loose arguments reach the routine, a wrong count moves nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dropCount, orbitalTool } from '../../src/orbital-tool.ts';
import { validateInput } from '../../src/tools.ts';

test('a count: number, text, all or nothing', () => {
  assert.deepEqual([undefined, null, '', 'all', 0, '50', 12.9].map(dropCount), [0, 0, 0, 0, 0, 50, 12]);
  assert.deepEqual(['many', -1, {}].map(dropCount), [null, null, null]);
});

test('the arguments reach the routine; the remembered looks of the map go stale; a wrong count calls nothing', async () => {
  const got: unknown[] = [], stale: string[] = [];
  const t = orbitalTool(undefined, (async (_h: unknown, o: unknown) => { got.push(o); return { ok: true }; }) as never);
  const hands = { looks: { changed: (k: string) => stale.push(k) } } as never;
  for (const input of [{ platform: '', item: 'coal', count: 0, dry_run: false, close: '' }, { platform: ' Ramon ', item: 'coal', count: '50', dry_run: 'true', close: '' }]) {
    assert.equal(validateInput(t.input_schema, input), null);
    await t.run(hands, input);
  }
  assert.deepEqual(got, [{ platform: undefined, item: 'coal', count: 0, dryRun: false }, { platform: 'Ramon', item: 'coal', count: 50, dryRun: true }]);
  assert.deepEqual(stale, ['at', 'map', 'at', 'map']);
  assert.match(String((await t.run(hands, { item: 'coal', count: 'many' })).reason), /whole number/);
  assert.equal(got.length, 2);
});
