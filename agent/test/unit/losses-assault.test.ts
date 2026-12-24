// Turrets of an assault and lone defence pieces are not rebuilt; entries can be taken off the list (losses.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LossRead, Lost } from '../../../rig/src/losses.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { ALERT_MS, Board } from '../../src/board.ts';
import { BLOCK_KEPT_MS, boardTools, withBoard } from '../../src/board-tools.ts';
import { lossTracker, LONE_TILES, QUIET_MS } from '../../src/losses.ts';
import { ToolRegistry, validateInput } from '../../src/tools.ts';
import { noBoardHands, powerHands } from '../../src/hands-guard.ts';

const turret = (x: number, y: number): Lost => ({ name: 'gun-turret', kind: 'ammo-turret', x, y, tick: 100 });

/** onScreen: the places asked about are on the judging agent's screen, with nothing standing there. */
function setup(lost: Lost[], seen: { name: string; x: number; y: number }[] = [], onScreen = true, anchor?: { name: string; x: number; y: number }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assault-')), clock = { t: 1_000_000 };
  const board = new Board(dir, { now: () => clock.t });
  const memory = new Memory();
  for (const p of seen) memory.remember('placed', `${p.name}@${p.x},${p.y}`, { name: p.name, position: { x: p.x, y: p.y } }, { tick: 1, wall: 0 });
  const read = async (asked: { name: string; x: number; y: number }[]): Promise<LossRead> =>
    ({ tick: 200, position: { x: 0, y: 0 }, lost, hot: [], places: onScreen ? asked.map(({ name, x, y }) => ({ name, x, y, stands: false, ends: [], ...(anchor ? { anchor } : {}) })) : [] });
  const tracker = lossTracker({ board, agent: 'kit', memory, read, now: () => clock.t });
  const listed = async () => ((await boardTools(board, 'kit').find((t) => t.name === 'board_list')!.run({} as never, { drop: [] })) as unknown as { to_rebuild: string[] }).to_rebuild;
  /** The second read asks about what the first one noted. */
  const scan = async () => { await tracker.scan(); clock.t += 5000; await tracker.scan(); };
  return { board, clock, tracker, scan, listed, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const furnace = { name: 'stone-furnace', x: 0, y: 0 };

test('a turret far from every building is named once and not rebuilt; at exactly the distance it stays', async () => {
  const s = setup([turret(LONE_TILES, 0), turret(0, LONE_TILES + 1), turret(0, LONE_TILES + 3)], [furnace, { name: 'small-electric-pole', x: 1, y: 45 }]);
  await s.scan();
  assert.deepEqual(await s.listed(), [`1 gun-turret round ${LONE_TILES}, 0`]);
  assert.match(s.tracker.told()!, /2 gun-turret round 0, 4[23]/);
  assert.equal(s.tracker.told(), undefined);
  s.clock.t += QUIET_MS;
  await s.tracker.scan();
  assert.equal(s.tracker.told(), undefined);
  s.end();
});

test('an outpost whose drills were destroyed too keeps its turrets on the list', async () => {
  const s = setup([{ name: 'burner-mining-drill', kind: 'mining-drill', x: 100, y: 100, tick: 100 }, turret(110, 100)], [furnace]);
  await s.scan();
  assert.match((await s.listed()).join(), /gun-turret/);
  assert.equal(s.tracker.told(), undefined);
  s.end();
});

test('an old entry leaves the list on the next read, and entries are taken off by place', async () => {
  const s = setup([], [furnace]);
  await s.board.losses('mira', (b) => { b.list.push({ ...turret(129, 128), at: s.clock.t }, { ...turret(5, 5), at: s.clock.t }); });
  await s.scan();
  assert.deepEqual(await s.listed(), ['1 gun-turret round 5, 5']);
  const tool = boardTools(s.board, 'kit').find((t) => t.name === 'board_list')!;
  const r = await tool.run({} as never, { drop: [{ x: 4, y: 4, radius: 3, reason: 'owner: not there' }] }) as unknown as { dropped: number; to_rebuild: string[] };
  assert.equal(r.dropped, 1);
  assert.deepEqual(r.to_rebuild, []);
  s.end();
});

test('belts, inserters and pumpjacks anchor a place, standing or lost, and it stays anchored', async () => {
  for (const name of ['transport-belt', 'fast-underground-belt', 'inserter', 'pumpjack']) {
    const standing = setup([turret(50, 0)], [furnace, { name, x: 52, y: 0 }]);
    await standing.scan();
    assert.match((await standing.listed()).join(), /gun-turret/, name);
    standing.end();
  }
  const lost = setup([turret(50, 0), { name: 'transport-belt', kind: 'transport-belt', x: 52, y: 0, tick: 100 }], [furnace]);
  await lost.scan();
  assert.match((await lost.listed()).join(), /gun-turret/);
  await lost.board.losses('kit', (b) => { b.list = b.list.filter((l) => l.kind === 'ammo-turret'); });
  lost.clock.t += 5000;
  await lost.tracker.scan();
  assert.match((await lost.listed()).join(), /gun-turret/);
  lost.end();
});

test('a place off the judging screen is not called lone (drills not remembered there)', async () => {
  const s = setup([turret(110, 100)], [furnace], false);
  await s.scan();
  assert.match((await s.listed()).join(), /gun-turret/);
  assert.equal(s.tracker.told(), undefined);
  s.end();
});

test('drop through the registry: objects pass validation; bad radius, reason or too many are refused and drop nothing', async () => {
  const s = setup([], [furnace]);
  await s.board.losses('mira', (b) => { b.list.push({ ...turret(5, 5), at: s.clock.t }); });
  const reg = new ToolRegistry().add(...boardTools(s.board, 'kit'));
  const tool = reg.get('board_list')!;
  const call = async (drop: unknown[]) => {
    assert.equal(validateInput(tool.input_schema, { drop }), null);
    return await tool.run({} as never, { drop }) as unknown as { ok: boolean; dropped?: number };
  };
  const good = { x: 5, y: 5, radius: 1, reason: 'owner said so' };
  for (const bad of [{ ...good, radius: 1e9 }, { ...good, radius: 0.5 }, { ...good, radius: 30.5 }, { ...good, reason: ' ' }, { ...good, x: '5' }])
    assert.equal((await call([good, bad])).ok, false, JSON.stringify(bad));
  assert.equal((await call(Array(31).fill(good))).ok, false);
  assert.equal((await s.listed()).length, 1);
  assert.equal((await call(Array(30).fill({ ...good, radius: 30 }))).dropped, 1);
  s.end();
});

test('an assault spot is forgotten once its loss was judged: a base turret there later is rebuilt', async () => {
  const lost = [turret(10, 0)];
  const s = setup(lost, [furnace]);
  await s.board.assaultTurret('kit', { x: 10, y: 0 });
  await s.scan();
  assert.deepEqual(await s.listed(), []);
  lost[0] = { ...turret(10, 0), tick: 150 };
  s.clock.t += 5000;
  await s.tracker.scan();
  assert.deepEqual(await s.listed(), ['1 gun-turret round 10, 0']);
  s.end();
});

test('a building the read shows on screen anchors a turret, unremembered drills or not', async () => {
  const s = setup([turret(110, 100)], [furnace], true, { name: 'electric-mining-drill', x: 112, y: 100 });
  await s.scan();
  assert.match((await s.listed()).join(), /gun-turret/);
  assert.equal(s.tracker.told(), undefined);
  s.end();
});

test('clear_nest forgets the spot of a turret it picks up, and the others once their alerts are over', async () => {
  const s = setup([], [furnace]);
  const ok = async () => ({ ok: true });
  const hands = { place: async (_item: string, at: { x: number; y: number }) => ({ ok: true, entity: { position: at } }), pickUpEntity: ok };
  const reg = new ToolRegistry();
  reg.add({ name: 'clear_nest', description: '', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, effect: 'global',
    async run(h) {
      const p = powerHands(h) as unknown as typeof hands & { pickUpEntity(e: unknown): Promise<unknown> };
      await p.place('gun-turret', { x: 10, y: 0 });
      await p.place('gun-turret', { x: 20, y: 0 });
      await (p.pickUpEntity as (e: unknown) => Promise<unknown>)({ name: 'gun-turret', position: { x: 10, y: 0 } });
      throw new Error('broke off');
    } });
  const spots = () => s.board.losses('kit', (b) => b.assault.map((t) => t.x));
  await assert.rejects(async () => withBoard(reg, s.board, 'kit').tools.get('clear_nest')!.run(noBoardHands(hands as never), {}), /broke off/);
  assert.deepEqual(await spots(), [20]);
  s.clock.t += ALERT_MS;
  assert.deepEqual(await spots(), [20]);
  s.clock.t += 1;
  assert.deepEqual(await spots(), []);
  s.end();
});

test('tank_nest: the block left for the next call is protected until it is picked up or an hour is over, a turret that fell for its alert only', async () => {
  const s = setup([], [furnace]);
  const hands = { place: async (_item: string, at: { x: number; y: number }) => ({ ok: true, entity: { position: at } }), pickUpEntity: async () => ({ ok: true }) };
  const spots = () => s.board.losses('kit', (b) => b.assault.map((t) => t.x));
  const call = (run: (p: { place(i: string, at: unknown): Promise<unknown>; pickUpEntity(e: unknown): Promise<unknown> }) => Promise<unknown>) => {
    const reg = new ToolRegistry();
    reg.add({ name: 'tank_nest', description: '', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, effect: 'global', async run(h) { return await run(powerHands(h) as never) as never; } });
    return withBoard(reg, s.board, 'kit').tools.get('tank_nest')!.run(noBoardHands(hands as never), {});
  };
  await call(async (p) => { for (const x of [10, 20, 30]) await p.place('gun-turret', { x, y: 0 }); return { ok: false, left_standing: [{ x: 10, y: 0 }, { x: 20, y: 0 }] }; });
  assert.deepEqual(await spots(), [10, 20, 30]);
  s.clock.t += ALERT_MS + 1;
  assert.deepEqual(await spots(), [10, 20]);
  s.clock.t += BLOCK_KEPT_MS / 2;
  await call(async (p) => { await p.pickUpEntity({ name: 'gun-turret', position: { x: 10, y: 0 } }); return { ok: false, left_standing: [{ x: 20, y: 0 }] }; });
  assert.deepEqual(await spots(), [20]);
  s.clock.t += BLOCK_KEPT_MS;
  assert.deepEqual(await spots(), [20], 'the next call set the hour anew');
  s.clock.t += 1;
  assert.deepEqual(await spots(), []);
  await assert.rejects(async () => call(async (p) => { await p.place('gun-turret', { x: 40, y: 0 }); await p.place('gun-turret', { x: 50, y: 0 }); await p.pickUpEntity({ name: 'gun-turret', position: { x: 50, y: 0 } }); throw new Error('broke off'); }), /broke off/);
  s.clock.t += ALERT_MS + 1;
  assert.deepEqual(await spots(), [40]);
  s.end();
});

test('a turret clear_nest put down is no loss, a building beside it or not', async () => {
  const s = setup([turret(10, 0)], [furnace]);
  const hands = { place: async (_item: string, at: { x: number; y: number }) => ({ ok: true, entity: { position: at } }) };
  const reg = new ToolRegistry();
  reg.add({ name: 'clear_nest', description: '', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, effect: 'global',
    async run(h) { await powerHands(h).place('gun-turret', { x: 10, y: 0 }); return { ok: true }; } });
  await withBoard(reg, s.board, 'kit').tools.get('clear_nest')!.run(noBoardHands(hands as never), {}); // behind the same wrapper a run has
  await s.tracker.scan();
  assert.deepEqual(await s.listed(), []);
  s.end();
});
