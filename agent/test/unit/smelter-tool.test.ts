// Unit: the build_smelter tool around the routine: its arguments, the claims at the belt ends, the deadline, and what it leaves in the
// agent's memory. The routine is tested in rig/test.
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
import { SMELTER_SECONDS } from '../../../rig/src/routines/smelter.ts';
import { fakeHands } from './helpers.ts';
import { evaluate } from '../../src/goals.ts';
import { brokenFeeds, fedState, markFed } from '../../../rig/src/fed.ts';
import { refuelRound, rememberedBurners } from '../../../rig/src/routines/refuel.ts';

const input = (more: object = {}) => ({
  ore_x: 1, ore_y: 1, ore_direction: 'south', coal_x: 30, coal_y: 1, coal_direction: 'south', furnaces: 8, inserters: 'auto', plates_to: 'chest', to_x: 0, to_y: 0, dry_run: false, reason: '', ...more,
});

test('arguments: 4 and 24 furnaces pass, 3 and 25 do not; the deadline covers the routine', () => {
  const t = defaultTools().get('build_smelter')!;
  for (const furnaces of [4, 24]) assert.equal(validateInput(t.input_schema, input({ furnaces })), null);
  for (const furnaces of [3, 25]) assert.match(validateInput(t.input_schema, input({ furnaces }))!, /out of range \(4 to 24\)/);
  assert.match(validateInput(t.input_schema, input({ inserters: 'fast' }))!, /one of/);
  assert.ok(t.deadlineSeconds!(input()) > SMELTER_SECONDS);
});

test('a belt end or a target point inside another agent\'s claim is refused before anything is done; free ends reach the routine', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smeltertool-'));
  try {
    const board = new Board(dir);
    await board.claimArea('a2', { x1: 28, y1: -5, x2: 40, y2: 5 }, 'copper line');
    const f = fakeHands();
    const h = guardHands(f.hands, { board, agent: 'a1', own: new Ownership(dir, 'a1'), mode: 'norm' });
    const run = (i: object) => guardTools(defaultTools(), board, 'a1').get('build_smelter')!.run(h, i as any) as Promise<any>;
    for (const i of [input(), input({ coal_x: 10, plates_to: 'point', to_x: 30, to_y: 0 })]) {
      const no = await run(i);
      assert.deepEqual([no.ok, no.refused], [false, true]);
      assert.match(no.reason, /a2/);
    }
    assert.equal(f.calls.some((c) => c[0] === 'closeGui'), false);
    const free = await run(input({ coal_x: 10, to_x: 30 })); // the point does not count for chests
    assert.equal(free.refused, undefined);
    assert.equal(f.calls.some((c) => c[0] === 'closeGui'), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('after a build every part is remembered; the fed furnace is hovered, skipped by refuel_round, counted by goals, and reported when dry', async () => {
  const f = fakeHands();
  const m = f.memory;
  const furnace = { name: 'stone-furnace', position: { x: 10, y: 10 } };
  m.remember('placed', 'stone-furnace@10,10', furnace, { tick: 1, wall: 0 });
  markFed(m, furnace, { tick: 1, wall: 0 });
  const hover = (tick: number, status: string) => m.remember('at', 'stone-furnace@10,10', { ...furnace, type: 'furnace', status, fuel: status === 'no_fuel' ? [] : [{ name: 'coal', count: 1 }] }, { tick, wall: 0 });
  hover(500, 'working');
  const run = () => refuelRound({ ...f.hands, self: async () => ({ tick: 20_000, position: { x: 10, y: 10 } }) } as any, { target: 5, reserve: 0 });
  const skipped = await run();
  assert.ok(!skipped.ok && /no burner machine remembered/.test(skipped.reason), JSON.stringify(skipped));
  const v = evaluate({ name: 'c', goals: [{ id: 'g', title: 'g', check: { kind: 'state', is: 'seen_at_least', entity: 'stone-furnace', count: 1 } }] } as any, { memory: m, events: [], tick: 600 }).get('g')!;
  assert.equal(v.status, 'done', JSON.stringify(v));
  hover(1000, 'no_fuel');
  hover(20_000, 'no_fuel');
  assert.equal(fedState(m, furnace, { tick: 20_000, wall: 0 }), 'fed'); // first seen dry just now
  hover(30_000, 'no_fuel');
  assert.equal(brokenFeeds(m, { tick: 30_000, wall: 0 }).length, 1);
  assert.equal(rememberedBurners(m, { tick: 30_000, wall: 0 }).length, 1);
});
