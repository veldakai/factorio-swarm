// Unit: the build_plan tool around the routine: the shape of the list, its footprint for the team guard, the hooks and the deadline.
// The building itself is tested in rig/test/unit/build-plan.test.ts and live through the guarded hands in agent/test/live.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands, planHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { buildPlanTool, defaultTools, validateInput } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const input = (entities: unknown, more: object = {}) => ({ entities, anchor_x: 10, anchor_y: 10, dry_run: false, partial: false, join: false, reason: '', ...more });
const belt = { name: 'transport-belt', x: 1.5, y: 1.5, direction: 'east' };

test('the list takes objects; a malformed one is refused by name before the hands do anything', async () => {
  const t = defaultTools().get('build_plan')!;
  assert.equal(validateInput(t.input_schema, input([belt])), null);
  for (const [bad, why] of [['x', /must be a list/], [[belt, { name: 'inserter', x: 1 }], /entry 2 needs/], [[{ ...belt, recipe: 3 }], /recipe must be a name/], [[null], /entry 1 needs/]] as const) {
    const { hands, calls } = fakeHands();
    const r = await t.run(hands, input(bad));
    assert.ok(!r.ok && why.test(r.reason), JSON.stringify(r));
    assert.deepEqual(calls.filter((c) => c[0] !== 'looks.changed'), []);
  }
});

test('the deadline of the call covers the time the routine gives itself, plus the margin', () => {
  assert.equal(buildPlanTool().deadlineSeconds!(input(Array(60).fill(belt))), 150 + 30);
});

test('a plan reaching into another agent\'s claim is not refused as a whole: the hands the routine places with judge each entry', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plantool-'));
  try {
    const board = new Board(dir);
    await board.claimArea('a2', { x1: 20, y1: 0, x2: 40, y2: 40 }, 'copper line');
    const f = fakeHands();
    const h = guardHands(f.hands, { board, agent: 'a1', own: new Ownership(dir, 'a1'), mode: 'norm' });
    const run = (e: unknown[]) => guardTools(defaultTools(), board, 'a1').get('build_plan')!.run(h, input(e)) as Promise<any>;
    const inClaim = await run([belt, { ...belt, x: 12.5 }]); // 22.5 with the anchor
    assert.equal(inClaim.refused, undefined);
    assert.equal(f.calls.some((c) => c[0] === 'self'), true, 'the routine runs');
    const refused: any = await planHands(h).place('transport-belt', { x: 22.5, y: 11.5 });
    assert.equal(refused.refused, true);
    assert.match(refused.reason, /a2/);
    assert.equal(f.calls.some((c) => c[0] === 'place'), false);
    assert.equal((await planHands(h).place('transport-belt', { x: 11.5, y: 11.5 })).ok, true, 'the entry outside the claim is placed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
