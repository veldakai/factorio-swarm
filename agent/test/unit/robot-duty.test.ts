// Robots short: tonight's readings become one job on the board, and a later reading closes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { noteRobots, readingsOf, type NetReading } from '../../src/robot-duty.ts';
import { robotsTool } from '../../src/robots-tool.ts';
import { useNests } from '../../src/losses-nests.ts';
import { Memory } from '../../../rig/src/memory.ts';
import type { RobotView } from '../../../rig/src/robots.ts';

const MIN = 3600;
const dry: NetReading = { id: 1, free: 0, all: 135, at: { x: 0, y: 0 } };
const queue: NetReading = { id: 1, free: 20, all: 414, waiting: 87, charging: 37, queue: [{ x: 10, y: 20, waiting: 30 }, { x: 60, y: 20, waiting: 12 }] };

function rig(t: { after(f: () => void): void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'robot-duty-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let at = 100_000_000;
  const board = new Board(dir, { now: () => at });
  return {
    board,
    read: (r: NetReading, minute: number) => { at = 100_000_000 + minute * 60_000; return board.robotsRead('a1', [r], minute * MIN); },
    jobs: async () => board.allTasks('a1'),
  };
}

test('135 robots, none free, three readings in 4 minutes: one job with the number and the known chests, taken by one agent', async (t) => {
  const r = rig(t);
  assert.deepEqual(await r.read(dry, 0), []);
  assert.deepEqual(await r.read(dry, 2), []);
  const lines = await r.board.robotsRead('a1', [dry], 4 * MIN, [{ name: 'storage-chest', x: 5, y: 6, items: { 'logistic-robot': 51 } }, { name: 'steel-chest', x: 7, y: 8, items: { 'flying-robot-frame': 516 } }]);
  assert.match(lines[0]!, /^robots short in network 1: none free for 4 min; job t\d+ on the board$/);
  await r.read(dry, 5);
  const jobs = await r.jobs();
  assert.equal(jobs.length, 1);
  assert.match(jobs[0]!.goal, /Add 135 logistic robots.*insert_into a roboport.*51 logistic-robot in the storage-chest at 5, 6, 516 flying-robot-frame in the steel-chest at 7, 8/);
  assert.equal((await r.board.carryJob('a2', true))!.id, jobs[0]!.id);
});

test('one reading, readings too close together, and robots free in between give no job; 5 percent free is not free', async (t) => {
  const r = rig(t);
  await r.read(dry, 0);
  await r.read(dry, 1);
  await r.read(dry, 2.9);
  assert.equal((await r.jobs()).length, 0, 'under 3 minutes');
  await r.read({ ...dry, free: 7 }, 3.5); // over 5 percent of 135
  await r.read(dry, 4);
  await r.read(dry, 6);
  assert.equal((await r.jobs()).length, 0);
  await r.read({ ...dry, free: 6 }, 6.5); // under 5 percent: breaks nothing
  await r.read(dry, 7);
  assert.equal((await r.jobs()).length, 1, 'exactly 3 minutes from minute 4');
});

test('414 robots, 87 waiting and 37 charging: a job for roboports that names the ports, closed when the queue is gone', async (t) => {
  const r = rig(t);
  for (const m of [0, 2, 4]) await r.read(queue, m);
  const [job] = await r.jobs();
  assert.match(job!.goal, /87 wait and 37 charge\. Add roboports beside.*10, 20 \(30 wait\); 60, 20 \(12 wait\)/);
  await r.read(queue, 5);
  assert.equal((await r.jobs())[0]!.state, 'open', 'free robots alone do not end a queue');
  await r.read({ ...queue, waiting: 3 }, 6);
  assert.equal((await r.jobs())[0]!.state, 'done');
});

test('the robots job closes when more than 5 percent are free', async (t) => {
  const r = rig(t);
  for (const m of [0, 2, 4]) await r.read(dry, m);
  await r.read({ ...dry, free: 30 }, 5);
  assert.deepEqual((await r.jobs()).map((j) => [j.state, j.reason]), [['done', '30 of 135 logistic robots are free']]);
});

test('an hour never cured: at most 3 jobs, also when each is given up; without a taker just one', async (t) => {
  const given = rig(t), left = rig(t);
  for (let m = 0; m <= 60; m++) {
    await given.read(dry, m);
    await left.read(dry, m);
    const job = await given.board.carryJob('a1', true);
    if (job) await given.board.complete(job.id, 'a1', 'failed', 'no frames');
  }
  assert.equal((await given.jobs()).length, 3);
  assert.equal((await left.jobs()).length, 1);
});

test('look_robots notes what it read for the team and says the shortage in one line', async (t) => {
  const r = rig(t), memory = new Memory();
  useNests(memory, r.board, 'a1');
  const view: RobotView = { ports: [{ name: 'roboport', position: { x: 1, y: 2 }, construction: 55, logistic: 25, network: 1, on: true, robots: { construction: 0, logistic: 0 }, charging: 0, waiting: 0 }], chests: [], networks: [{ id: 1, construction: { free: 20, all: 20 }, logistic: { free: 0, all: 135 }, items: [] }], omitted: { ports: 0, chests: 0 } };
  let tick = 0;
  const h = { looks: { memory, p: { bridge: {}, name: 'a1' } }, self: async () => ({ tick }), openMap: async () => ({ ok: true }), closeMap: async () => ({ ok: true }) };
  const look = () => robotsTool(async () => view, async () => ({ makers: [], ghosts: 0 })).run(h as never, {}) as Promise<{ robot_shortage?: string }>;
  for (tick of [0, 2 * MIN]) assert.equal((await look()).robot_shortage, undefined);
  tick = 4 * MIN;
  assert.match((await look()).robot_shortage!, /network 1: none free for 4 min/);
  assert.equal(readingsOf(view)[0]!.waiting, 0);
  assert.deepEqual(await noteRobots(new Memory(), [dry], async () => 0), [], 'no team, nothing kept');
});
