// Unit: the route_belt tool around the routine: its arguments, the claims at its ends, the deadline. The routine is tested in rig/test.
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
import { ROUTE_MAX_SECONDS } from '../../../rig/src/routines/belt-route.ts';
import { fakeHands } from './helpers.ts';

const input = (more: object = {}) => ({ from_x: 1, from_y: 1, to_x: 30, to_y: 1, end_direction: 'any', undergrounds: true, dry_run: false, reason: '', ...more });

test('arguments: the four directions or any; the deadline covers the routine', () => {
  const t = defaultTools().get('route_belt')!;
  assert.equal(validateInput(t.input_schema, input()), null);
  assert.equal(validateInput(t.input_schema, input({ end_direction: 'south' })), null);
  assert.match(validateInput(t.input_schema, input({ end_direction: 'up' }))!, /one of/);
  assert.ok(t.deadlineSeconds!(input()) > ROUTE_MAX_SECONDS);
});

test('an end inside another agent\'s claim is judged piece by piece under the guarded hands: the routine starts, nothing is placed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routetool-'));
  try {
    const board = new Board(dir);
    await board.claimArea('a2', { x1: 28, y1: -5, x2: 40, y2: 5 }, 'copper line');
    const f = fakeHands();
    const h = guardHands(f.hands, { board, agent: 'a1', own: new Ownership(dir, 'a1'), mode: 'norm' });
    const run = (i: object) => guardTools(defaultTools(), board, 'a1').get('route_belt')!.run(h, i as any) as Promise<any>;
    const claimed = await run(input());
    assert.equal(claimed.refused, undefined);
    assert.equal(f.calls.some((c) => c[0] === 'closeGui'), true);
    assert.equal(f.calls.some((c) => c[0] === 'place'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
