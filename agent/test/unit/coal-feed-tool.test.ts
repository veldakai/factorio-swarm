// Unit: the build_coal_feed tool around the routine: its arguments, the claim round the boiler, the deadline. The routine is tested in rig/test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools, validateInput } from '../../src/tools.ts';
import { FEED_MAX_SECONDS } from '../../../rig/src/routines/coal-feed.ts';
import { fakeHands } from './helpers.ts';

const input = (more: object = {}) => ({ x: 10.5, y: 10, patch: 'nearest', drills: 0, dry_run: false, reason: '', ...more });
const tool = () => defaultTools().get('build_coal_feed')!;

test('arguments: the patch as "nearest" or "x, y"; one drill is refused; the deadline covers the routine', async () => {
  assert.equal(validateInput(tool().input_schema, input({ patch: '-12.5, 40' })), null);
  assert.match(validateInput(tool().input_schema, input({ drills: 9 }))!, /out of range/);
  for (const [more, why] of [[{ patch: 'over there' }, /patch must be/], [{ patch: '1, 2, 3' }, /patch must be/], [{ drills: 1 }, /drills must be 0 or 2/]] as const) {
    const { hands, calls } = fakeHands();
    const r = await tool().run(hands, input(more));
    assert.ok(!r.ok && why.test(r.reason), JSON.stringify(r));
    assert.equal(calls.some((c) => c[0] === 'closeGui'), false);
  }
  const { hands, calls } = fakeHands();
  await tool().run(hands, input({ patch: '-12.5, 40', drills: 3 }));
  assert.equal(calls.some((c) => c[0] === 'closeGui'), true, 'good arguments reach the routine');
  assert.ok(tool().deadlineSeconds!(input()) > FEED_MAX_SECONDS);
});

test('a boiler inside another agent\'s claim is judged piece by piece under the guarded hands: the routine starts, nothing is placed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedtool-'));
  try {
    const board = new Board(dir);
    await board.claimArea('a2', { x1: 5, y1: 5, x2: 20, y2: 20 }, 'power plant');
    const f = fakeHands();
    const h = guardHands(f.hands, { board, agent: 'a1', own: new Ownership(dir, 'a1'), mode: 'norm' });
    const out = await guardTools(defaultTools(), board, 'a1').get('build_coal_feed')!.run(h, input()) as any;
    assert.equal(out.refused, undefined);
    assert.equal(f.calls.some((c) => c[0] === 'closeGui'), true);
    assert.equal(f.calls.some((c) => c[0] === 'place'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
