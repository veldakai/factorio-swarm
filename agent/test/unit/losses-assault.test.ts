// Turrets of an assault and lone defence pieces are not rebuilt; entries can be taken off the list (losses.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LossRead, Lost } from '../../../rig/src/losses.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { boardTools, withBoard } from '../../src/board-tools.ts';
import { lossTracker, LONE_TILES, QUIET_MS } from '../../src/losses.ts';
import { ToolRegistry } from '../../src/tools.ts';
import { noBoardHands, powerHands } from '../../src/hands-guard.ts';

const turret = (x: number, y: number): Lost => ({ name: 'gun-turret', kind: 'ammo-turret', x, y, tick: 100 });

function setup(lost: Lost[], seen: { name: string; x: number; y: number }[] = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assault-')), clock = { t: 1_000_000 };
  const board = new Board(dir, { now: () => clock.t });
  const memory = new Memory();
  for (const p of seen) memory.remember('placed', `${p.name}@${p.x},${p.y}`, { name: p.name, position: { x: p.x, y: p.y } }, { tick: 1, wall: 0 });
  const read = async (): Promise<LossRead> => ({ tick: 200, position: { x: 0, y: 0 }, lost, hot: [], places: [] });
  const tracker = lossTracker({ board, agent: 'kit', memory, read, now: () => clock.t });
  const listed = async () => ((await boardTools(board, 'kit').find((t) => t.name === 'board_list')!.run({} as never, { drop: [] })) as unknown as { to_rebuild: string[] }).to_rebuild;
  return { board, clock, tracker, listed, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const furnace = { name: 'stone-furnace', x: 0, y: 0 };

test('a turret far from every building is named once and not rebuilt; at exactly the distance it stays', async () => {
  const s = setup([turret(LONE_TILES, 0), turret(0, LONE_TILES + 1), turret(0, LONE_TILES + 3)], [furnace, { name: 'transport-belt', x: 0, y: 45 }, { name: 'small-electric-pole', x: 1, y: 45 }]);
  await s.tracker.scan();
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
  await s.tracker.scan();
  assert.match((await s.listed()).join(), /gun-turret/);
  assert.equal(s.tracker.told(), undefined);
  s.end();
});

test('an old entry leaves the list on the next read, and entries are taken off by place', async () => {
  const s = setup([], [furnace]);
  await s.board.losses('mira', (b) => { b.list.push({ ...turret(129, 128), at: s.clock.t }, { ...turret(5, 5), at: s.clock.t }); });
  await s.tracker.scan();
  assert.deepEqual(await s.listed(), ['1 gun-turret round 5, 5']);
  const tool = boardTools(s.board, 'kit').find((t) => t.name === 'board_list')!;
  const r = await tool.run({} as never, { drop: [{ x: 4, y: 4, radius: 3, reason: 'owner: not there' }] }) as unknown as { dropped: number; to_rebuild: string[] };
  assert.equal(r.dropped, 1);
  assert.deepEqual(r.to_rebuild, []);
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
