// Robots short: tonight's readings become one project on the board, and a later reading closes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { noteRobots, readingsOf, type NetReading, type PartChest } from '../../src/robot-duty.ts';
import { robotsTool } from '../../src/robots-tool.ts';
import { useNests } from '../../src/losses-nests.ts';
import { Memory } from '../../../rig/src/memory.ts';
import type { RobotView } from '../../../rig/src/robots.ts';

const MIN = 3600;
const dry: NetReading = { id: 1, free: 0, all: 135, at: { x: 0, y: 0 } };
const queue: NetReading = { id: 1, free: 20, all: 414, waiting: 87, charging: 37, queue: [{ x: 10, y: 20, waiting: 30 }, { x: 60, y: 20, waiting: 12 }] };

const stocked: PartChest[] = [{ name: 'storage-chest', x: 100, y: 100, items: { 'logistic-robot': 500, roboport: 5 } }];
const chest = (items: Record<string, number>): PartChest[] => [{ name: 'storage-chest', x: 100, y: 100, items }];

function rig(t: { after(f: () => void): void }, parts = stocked) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'robot-duty-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let at = 100_000_000;
  const board = new Board(dir, { now: () => at });
  return {
    board,
    dir,
    read: (r: NetReading, minute: number, seen = parts) => { at = 100_000_000 + minute * 60_000; return board.robotsRead('a1', [r], minute * MIN, seen); },
    jobs: async () => board.projects().map((p) => ({ ...p, reason: p.last })),
  };
}

test('135 robots, none free, three readings in 4 minutes: one job with the number and the known chests, taken by one agent', async (t) => {
  const r = rig(t);
  assert.deepEqual(await r.read(dry, 0), []);
  assert.deepEqual(await r.read(dry, 2), []);
  const lines = await r.board.robotsRead('a1', [dry], 4 * MIN, [{ name: 'storage-chest', x: 5, y: 6, items: { 'logistic-robot': 51 } }, { name: 'steel-chest', x: 7, y: 8, items: { 'flying-robot-frame': 516, 'advanced-circuit': 1000 } }]);
  assert.match(lines[0]!, /^robots short in network 1: none free for 4 min; project j\d+ on the board$/);
  await r.read(dry, 5, []);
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
  assert.match(job!.goal, /87 wait and 37 charge\. Add at most 2 roboport\(s\) beside.*10, 20 \(30 wait\); 60, 20 \(12 wait\)/);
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

test('never cured: a job given up rests the network for a day, not 20 minutes; without a taker just one', async (t) => {
  const given = rig(t), left = rig(t);
  const step = async (m: number) => {
    await given.read(dry, m);
    const job = await given.board.carryJob('a1', true);
    if (job) await given.board.carryTried('a1', job.id, { status: 'blocked', reason: 'no frames', died: '1, 1' }); // two of these give it up
    return (await given.jobs()).map((j) => j.state).join();
  };
  for (let m = 0; m <= 60; m++) { await step(m); await left.read(dry, m); }
  assert.equal((await left.jobs()).length, 1);
  for (let m = 61; m <= 1443; m++) assert.equal(await step(m), 'given_up', `resting at minute ${m}`); // given up at minute 4
  assert.equal(await step(1444), 'held');
});

test('a queue, then 30 minutes of readings without the number waiting, never asks for robots', async (t) => {
  const r = rig(t), bag: NetReading = { id: 1, free: 0, all: 414 };
  for (const m of [0, 2, 4]) await r.read(queue, m);
  for (let m = 4.5; m <= 34; m += 0.5) await r.read(bag, m);
  for (const j of await r.jobs()) assert.doesNotMatch(j.goal, /logistic robots/);
});

test('stock only the network shows counts for 30 minutes, readings without items keep it, and chests are not added to it', async (t) => {
  const view = (items: { name: string; count: number }[]): RobotView => ({ ports: [], chests: [], networks: [{ id: 1, construction: { free: 0, all: 0 }, logistic: { free: 600, all: 600 }, items }], omitted: { ports: 0, chests: 0 } });
  const [full] = readingsOf(view([{ name: 'flying-robot-frame', count: 100 }, { name: 'advanced-circuit', count: 500 }, { name: 'iron-plate', count: 9 }]));
  assert.deepEqual(full!.stock, { 'flying-robot-frame': 100, 'advanced-circuit': 500 });
  const bag: NetReading = { id: 1, free: 0, all: 600 };
  const goal = async (minutes: number[], seen: PartChest[] = []) => {
    const r = rig(t, seen);
    await r.read(full!, 0);
    for (const m of minutes) await r.read(bag, m);
    return (await r.jobs())[0]?.goal;
  };
  assert.match((await goal([1, 2, 4]))!, /Add 100 logistic robots/);
  assert.match((await goal([1, 2, 4], chest({ 'flying-robot-frame': 60 })))!, /Add 100 logistic robots/);
  assert.match((await goal([1, 2, 4], chest({ 'flying-robot-frame': 150 })))!, /Add 150 logistic robots/);
  assert.match((await goal([26, 28, 30]))!, /Add 100 logistic robots/, 'exactly 30 minutes old');
  assert.equal(await goal([26.5, 28.5, 30.5]), undefined);
});

test('a queue last read over 30 minutes ago: bag readings ask for no robots until the roboports are read again', async (t) => {
  const r = rig(t), bag: NetReading = { id: 1, free: 0, all: 414 };
  for (const m of [0, 2, 4]) await r.read(queue, m, []);
  for (const m of [35, 37, 39]) await r.read(bag, m);
  assert.equal((await r.jobs()).length, 0);
  await r.read({ ...bag, waiting: 0, charging: 0 }, 40);
  assert.match((await r.jobs())[0]!.goal, /logistic robots/);
});

test('a stock that changes at every look does not push the older queue readings out', async (t) => {
  const r = rig(t);
  for (let i = 0; i <= 40; i++) await r.read({ ...queue, free: 60, stock: { 'advanced-circuit': 1000 + i } }, i * 0.1);
  assert.match((await r.jobs())[0]!.goal, /roboport/);
});

test('a queue counts from 10 waiting', async (t) => {
  const nine = rig(t), ten = rig(t);
  for (const m of [0, 2, 4]) {
    await nine.read({ ...queue, waiting: 9, charging: 0 }, m);
    await ten.read({ ...queue, waiting: 10, charging: 0 }, m);
  }
  assert.equal((await nine.jobs()).length, 0);
  assert.equal((await ten.jobs()).length, 1);
});

test('under 20 robots it must be dry for 10 minutes; 20 robots for 3', async (t) => {
  const small = rig(t), big = rig(t);
  for (let m = 0; m <= 9.5; m += 0.5) await small.read({ ...dry, all: 19 }, m);
  assert.equal((await small.jobs()).length, 0);
  await small.read({ ...dry, all: 19 }, 10);
  assert.equal((await small.jobs()).length, 1);
  for (const m of [0, 2, 3]) await big.read({ ...dry, all: 20 }, m);
  assert.equal((await big.jobs()).length, 1);
});

test('a job only with known parts, asking for no more than they give', async (t) => {
  const post = async (r: NetReading, items: Record<string, number>) => {
    const x = rig(t, chest(items));
    for (const m of [0, 2, 4]) await x.read(r, m);
    return (await x.jobs())[0]?.goal;
  };
  assert.equal(await post(dry, {}), undefined);
  assert.equal(await post(dry, { 'flying-robot-frame': 50 }), undefined);
  assert.equal(await post(dry, { 'advanced-circuit': 50 }), undefined);
  assert.match((await post(dry, { 'logistic-robot': 7 }))!, /Add 7 logistic robots/);
  assert.match((await post(dry, { 'flying-robot-frame': 50, 'advanced-circuit': 21 }))!, /Add 10 logistic robots/);
  assert.equal(await post(queue, { 'advanced-circuit': 44, 'logistic-robot': 99 }), undefined);
  assert.match((await post(queue, { 'advanced-circuit': 45 }))!, /Add at most 1 roboport/);
  assert.match((await post(queue, { roboport: 1 }))!, /Add at most 1 roboport/);
});

test('a reading that says what the last one said within 30 seconds writes nothing', async (t) => {
  const r = rig(t), all = () => fs.readdirSync(r.dir).sort().map((f) => `${f} ${fs.readFileSync(path.join(r.dir, f), 'utf8')}`).join('\n');
  for (const reading of [dry, { ...dry, id: 2, free: 100 }, { ...queue, id: 3 }]) {
    await r.read(reading, 0);
    const before = all();
    await r.board.robotsRead('a1', [reading], 0.4 * MIN);
    assert.equal(all(), before);
    await r.board.robotsRead('a1', [reading], 0.5 * MIN);
    assert.notEqual(all(), before);
  }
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
