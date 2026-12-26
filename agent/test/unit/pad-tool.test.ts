// pad_request as a model calls it: loose arguments reach the routine, a missing count never clears a request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { padTool, requestCount } from '../../src/pad-tool.ts';
import { validateInput } from '../../src/tools.ts';

test('a count: number or text; missing, parts and words are none', () => {
  assert.deepEqual([0, 50, '100', ' 7 '].map(requestCount), [0, 50, 100, 7]);
  assert.deepEqual([undefined, null, '', 'all', -1, 2.5, {}].map(requestCount), [null, null, null, null, null, null, null]);
});

test('the arguments reach the routine, the remembered looks go stale; a wrong count calls nothing, a look needs none', async () => {
  const got: unknown[] = [], stale: string[] = [];
  const t = padTool((async (_h: unknown, o: unknown) => { got.push(o); return { ok: true }; }) as never);
  const hands = { closeMap: async () => ({ ok: true }), looks: { changed: (k: string) => stale.push(k) } } as never;
  const input = { x: 30, y: 31, item: ' space-science-pack ', count: '50' };
  assert.equal(validateInput(t.input_schema, input), null);
  await t.run(hands, input);
  await t.run(hands, { x: 30, y: 31, item: '', count: '' });
  assert.deepEqual(got, [{ at: { x: 30, y: 31 }, item: 'space-science-pack', count: 50 }, { at: { x: 30, y: 31 }, item: '', count: 0 }]);
  assert.deepEqual(stale, ['inventory', 'at', 'inventory', 'at']);
  assert.match(String((await t.run(hands, { ...input, count: '' })).reason), /whole number/);
  assert.equal(got.length, 2);
});
