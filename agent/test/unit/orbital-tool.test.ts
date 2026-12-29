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

test('a missing or empty close is an ordinary drop', async () => {
  let drops = 0;
  const t = orbitalTool(undefined, (async () => { drops++; return { ok: true }; }) as never);
  const hands = { looks: { changed: () => {} } } as never;
  for (const close of [{}, { close: '' }]) {
    const input = { platform: '', item: 'coal', count: 0, dry_run: false, ...close };
    assert.equal(validateInput(t.input_schema, input), null);
    await t.run(hands, input);
  }
  assert.equal(drops, 2);
});

test('a close without a reason says how to drop and how to close', async () => {
  const t = orbitalTool(undefined, (async () => assert.fail('no drop')) as never);
  const r = await t.run({} as never, { close: 'gleba' });
  assert.equal(r.ok, false);
  assert.match(String(r.reason), /leave close empty to drop; to close an open step write PLANET: why/);
});
