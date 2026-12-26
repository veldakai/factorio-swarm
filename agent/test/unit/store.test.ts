// Unit tests: an item that lies in the robots' store or a team chest is named with the way to get it (agent/src/store.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';
import type { Chest } from '../../src/chests.ts';
import { inStore, lookAtStore, namesStore, ORE_WORTH, storeLine } from '../../src/store.ts';
import { finishTask, ToolRegistry, type ToolResult } from '../../src/tools.ts';
import type { RobotView } from '../../../rig/src/robots.ts';
import { fakeHands } from './helpers.ts';

const robots = (all: number) => ({ free: all, all });
const view = (items: Record<string, number>, logistic = 20): RobotView => ({
  networks: [{ id: 1, construction: robots(5), logistic: robots(logistic), items: Object.entries(items).map(([name, count]) => ({ name, count })) }, { id: 2, construction: robots(5), logistic: robots(5), items: [{ name: 'calcite', count: 3 }] }],
  ports: [{ name: 'roboport', position: { x: 100, y: 0 }, construction: 55, logistic: 25, network: 1 }, { name: 'roboport', position: { x: 40, y: 8 }, construction: 55, logistic: 25, network: 1 }, { name: 'roboport', position: { x: 2, y: 2 }, construction: 55, logistic: 25, network: 2 }],
  chests: [], omitted: { ports: 0, chests: 0 },
});
/** Hands whose client answers a read of the networks with this view. */
function hands(v: () => RobotView | undefined) {
  const f = fakeHands();
  (f.hands.looks as any).p = { name: 'mira', bridge: { raw: async () => ({ ok: true, result: JSON.stringify(v()) }) } };
  return f;
}
const read = (v: RobotView) => (async () => v) as never;

test('the store says how many, how to get them and the nearest roboport of the network that has most', () => {
  const v = view({ calcite: 2400 });
  assert.equal(inStore(v, 'calcite'), 2403);
  assert.equal(storeLine(v, 'calcite', 200, { x: 0, y: 0 }), "the robots' store on this planet holds 2,400 calcite: bag_request calcite 200, robots bring it while you stand in that network (its roboport nearest to you is at 40, 8)");
  assert.match(storeLine(v, 'calcite', 9000, { x: 0, y: 0 }), /bag_request calcite 2400,/);
  assert.equal(storeLine(v, 'coal', 5, { x: 0, y: 0 }), '');
  assert.match(storeLine(view({ calcite: 2400 }, 0), 'calcite', 5, { x: 0, y: 0 }), /holds 3 calcite/, 'a network without logistic robots brings nothing');
});

test('the look is made with the map open and closes it again, also when the read fails; hands without a client say nothing', async () => {
  const f = fakeHands();
  assert.equal(await lookAtStore(f.hands as never), undefined);
  assert.deepEqual(f.calls, []);
  (f.hands.looks as any).p = { name: 'mira', bridge: {} };
  assert.equal(inStore((await lookAtStore(f.hands as never, read(view({ calcite: 7 }))))!, 'calcite'), 10);
  assert.equal(await lookAtStore(f.hands as never, (async () => { throw new Error('gone'); }) as never), undefined);
  assert.deepEqual(f.calls.map((c) => c[0]), ['openMap', 'closeMap', 'openMap', 'closeMap']);
});

const T = 990;
const chest = (items: Record<string, number>): Chest => ({ name: 'steel-chest', x: 9, y: 0, items, tick: T });
async function withTeam(run: (board: Board) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
  try { await run(new Board(dir)); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('board_request: not sent while the store holds all of it; in the same words again it is sent; a part is told beside it', () => withTeam(async (board) => {
  const f = hands(() => view({ calcite: 2400, 'iron-plate': 30 }));
  const ask = withBoard(new ToolRegistry(), board, 'mira', async () => T).tools.get('board_request')!;
  const open = async () => (await board.list('juno')).requests.length;
  const no = await ask.run(f.hands, { text: 'need: 500 calcite at the foundries' }) as { ok: boolean; reason: string };
  assert.equal(no.ok, false);
  assert.match(no.reason, /^not sent: the robots' store on this planet holds 2,400 calcite: bag_request calcite 500/);
  assert.equal(await open(), 0);
  const other = await ask.run(f.hands, { text: 'need: 2403 calcite at the foundries' });
  assert.equal(other.ok, false, 'exactly all there is');
  const again = await ask.run(f.hands, { text: 'need: 500 calcite at the foundries' }) as ToolResult & { in_store: string };
  assert.equal(again.ok, true);
  assert.match(again.in_store, /2,400 calcite/);
  const part = await ask.run(f.hands, { text: 'need: 80 iron plates at the smelter' }) as ToolResult & { in_store: string };
  assert.equal(part.ok, true);
  assert.match(part.in_store, /^a part of it is there meanwhile: .*30 iron-plate/);
  assert.equal(await open(), 2);
}));

const mine = (r: ToolResult = { ok: true }) => { const reg = new ToolRegistry().add(finishTask); for (const name of ['build_mine', 'walk_to']) reg.add({ name, description: '', input_schema: { type: 'object', additionalProperties: false, required: [], properties: {} }, run: async () => r }); return reg; };

test('build_mine builds and says that the ore lies in store, from ORE_WORTH on; moving drills is no such case', async () => {
  const at = async (n: number, i: object = {}) => (await namesStore(mine(), 20).get('build_mine')!.run(hands(() => view({ 'iron-ore': n })).hands, { ore: 'iron-ore', dry_run: true, ...i })) as { ok: boolean; in_store?: string };
  assert.match((await at(ORE_WORTH)).in_store!, /holds 100 iron-ore: bag_request iron-ore 100/);
  assert.equal((await at(ORE_WORTH)).ok, true);
  assert.equal((await at(ORE_WORTH - 1)).in_store, undefined);
  assert.equal((await at(5000, { move_empty: true })).in_store, undefined);
});

test('finish_task blocked for want of what lies there is refused once a task, not in its second half; done and other needs pass', () => withTeam(async (board) => {
  const f = hands(() => view({ calcite: 2400 })), blocked = { status: 'blocked', reason: 'the foundries need calcite', waits_for: 'calcite 300' };
  const team = { board, agent: 'mira' }, reg = namesStore(mine(), 20, team), end = (i: object, r = reg) => r.get('finish_task')!.run(f.hands, i as never) as Promise<{ ok: boolean; reason?: string }>;
  const no = await end(blocked);
  assert.equal(no.ok, false);
  assert.match(no.reason!, /^the task goes on: calcite is there: the robots' store on this planet holds 2,400 calcite: bag_request calcite 300/);
  assert.equal((await end(blocked)).ok, true);
  assert.equal((await end({ ...blocked, status: 'done' }, namesStore(mine(), 20))).ok, true);
  assert.equal((await end({ ...blocked, waits_for: 'technology foundry' }, namesStore(mine(), 20))).ok, true);
  assert.equal((await end({ ...blocked, waits_for: 'coal 5' }, namesStore(mine(), 20))).ok, true);
  const late = namesStore(mine(), 20, team);
  for (let n = 0; n < 9; n++) await late.get('walk_to')!.run(f.hands, {});
  assert.equal((await end(blocked, late)).ok, true, 'the tenth call of twenty steps');
  // a team chest, seen by a teammate
  await board.chests('juno', () => [{ ...chest({ 'steel-plate': 400 }), tick: 1 }]);
  assert.match((await end({ status: 'blocked', reason: 'x', waits_for: 'steel-plate 100' }, namesStore(mine(), 20, team))).reason!, /chests here hold it \(take_from\): 400 steel-plate in the steel-chest at 9, 0/);
}));
