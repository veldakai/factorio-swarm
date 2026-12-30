// The rail_bridge tool: what it refuses before anything is done, what it hands to the routine, and where it is listed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { railTool } from '../../src/rail-tool.ts';
import { defaultTools, validateInput } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const input = (over: Record<string, unknown> = {}) => ({ x: -100, y: 61, to_x: -166, to_y: 61, dry_run: false, ...over });

test('a line that is not built is refused with a plain sentence and no input', async () => {
  const tool = railTool(undefined, async () => { throw new Error('must not run'); });
  for (const [over, why] of [[{ to_x: -100, to_y: 161 }, /north-south/], [{ to_y: 71 }, /curves/], [{ x: -101 }, /even x/], [{ y: 60, to_y: 60 }, /odd y/]] as const) {
    const r = await tool.run(fakeHands().hands, input(over));
    assert.equal(r.ok, false);
    assert.match(String(r.reason), why);
  }
});

test('a good call hands the line to the routine and claims the strip it builds in', async () => {
  const got: unknown[] = [];
  const tool = railTool(undefined, (async (_h: unknown, line: unknown, o: unknown) => { got.push(line, o); return { ok: true }; }) as never);
  assert.equal((await tool.run(fakeHands().hands, input({ dry_run: true }))).ok, true);
  assert.deepEqual(got, [{ y: 61, west: -166, east: -100 }, { dryRun: true }]);
  const eff = tool.effect as { cells: (i: Record<string, unknown>) => unknown };
  assert.deepEqual(eff.cells(input()), [{ x1: -174, y1: 59, x2: -92, y2: 63 }]);
  const listed = defaultTools().get('rail_bridge')!;
  assert.equal(validateInput(listed.input_schema, input()), null);
});
