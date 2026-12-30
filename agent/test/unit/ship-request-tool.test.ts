// ship_request and silo_auto as a model calls them: loose arguments reach the routine, a wrong one changes nothing, looks are no work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onOff, shipRequestTool, siloAutoTool } from '../../src/ship-request-tool.ts';
import { onlyLooked } from '../../src/team.ts';
import { validateInput } from '../../src/tools.ts';

const hands = { looks: { changed: () => {} } } as any;
const got: any[] = [];
const run = (async (_h: unknown, o: unknown) => { got.push(o); return { ok: true }; }) as never;

test('a request: numbers as text pass, a missing count is never read as 0', async () => {
  const t = shipRequestTool(run), i = { platform: '', item: ' coal ', count: '1000', from: 'vulcanus', smallest_load: '0' };
  assert.equal((await t.run(hands, i, {} as never) as any).ok, true);
  assert.deepEqual(got.pop(), { platform: undefined, item: 'coal', count: 1000, from: 'vulcanus', least: 0 });
  for (const wrong of [{ count: '' }, { count: 'all' }, { count: -1 }, { smallest_load: 'few' }]) assert.match((await t.run(hands, { ...i, ...wrong }, {} as never) as any).reason, /must be a whole number.*nothing was changed/);
  assert.equal(got.length, 0);
});

test('the box: true, false and look in any spelling, nothing else', async () => {
  assert.deepEqual([true, 'ON', 'false', 'look', '', undefined, 'maybe'].map(onOff), [true, true, false, undefined, undefined, undefined, null]);
  const t = siloAutoTool(run);
  assert.match((await t.run(hands, { x: 1, y: 2, on: 'maybe' }, {} as never) as any).reason, /nothing was changed/);
  assert.equal((await t.run(hands, { x: '1', y: 2, on: 'true' }, {} as never) as any).ok, true);
  assert.deepEqual(got.pop(), { at: { x: 1, y: 2 }, on: true });
});

test('looking is no work', () => {
  const look = (name: string, input: Record<string, unknown>) => onlyLooked({ name, input });
  assert.deepEqual([look('ship_request', { item: ' ' }), look('ship_request', { item: 'coal' }), look('silo_auto', { on: 'look' }), look('silo_auto', { on: 'true' })], [true, false, true, false]);
});

test('move reaches the routine only when true; a call without it is valid as before', async () => {
  const t = shipRequestTool(run), i = { platform: '', item: 'coal', count: 5, from: 'vulcanus', smallest_load: 0 };
  assert.equal(validateInput(t.input_schema, i), null);
  for (const [move, want] of [[true, true], ['true', true], [false, undefined], [undefined, undefined]] as const) {
    await t.run(hands, { ...i, move }, {} as never);
    assert.equal(got.pop().move, want);
  }
});
