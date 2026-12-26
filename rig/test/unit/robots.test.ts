// The robot networks: the read's lists, what the construction robots build on their own, and the Lua's promise to write nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_CHESTS, MAX_PORTS, buildable, networksAt, readRobots, ROBOTS, type RobotView } from '../../src/robots.ts';
import type { Bridge } from '../../src/bridge.ts';

const net = (id: number, free: number, items: Record<string, number>) => ({ id, construction: { free, all: 10 }, logistic: { free: 0, all: 0 }, items: Object.entries(items).map(([name, count]) => ({ name, count })) });
const port = (x: number, y: number, network: number, on = true) => ({ name: 'roboport', position: { x, y }, construction: 55, logistic: 25, network, on });
const view = (ports: RobotView['ports'], networks: RobotView['networks']): RobotView => ({ ports, chests: [], networks, omitted: { ports: 0, chests: 0 } });
const spot = (x: number, y: number, name = 'transport-belt') => ({ name, x, y });

test('a place is built by robots inside the construction square, at its edge too, with a free robot and the item', () => {
  const v = view([port(0, 0, 1)], [net(1, 3, { 'transport-belt': 5 })]);
  assert.deepEqual(buildable(v, [spot(55, -55), spot(55.5, 0), spot(0, -55.5)]), [spot(55, -55)]);
  assert.equal(networksAt(v, { x: 10, y: 10 })[0]!.id, 1);
});

test('no free robot, no item or a roboport without power leaves it to the hands', () => {
  assert.deepEqual(buildable(view([port(0, 0, 1)], [net(1, 0, { 'transport-belt': 5 })]), [spot(1, 1)]), []);
  assert.deepEqual(buildable(view([port(0, 0, 1)], [net(1, 3, { inserter: 5 })]), [spot(1, 1)]), []);
  assert.deepEqual(buildable(view([port(0, 0, 1, false)], [net(1, 3, { 'transport-belt': 5 })]), [spot(1, 1)]), []);
});

test('each item of the stock is given out once, and a rail is built from rail', () => {
  const v = view([port(0, 0, 1)], [net(1, 9, { 'transport-belt': 2, rail: 1 })]);
  assert.deepEqual(buildable(v, [spot(1, 1), spot(2, 1), spot(3, 1), spot(4, 1, 'straight-rail')]), [spot(1, 1), spot(2, 1), spot(4, 1, 'straight-rail')]);
});

test('a read lists every roboport and 60 chests at most; look_robots asks for 60 of both', async () => {
  const asked: string[] = [], b = { raw: async ({ code }: { code: string }) => { asked.push(code); return { ok: true, result: '{}' }; } } as unknown as Bridge;
  await readRobots(b, 'a');
  await readRobots(b, 'a', 300);
  await readRobots(b, 'a', MAX_CHESTS, MAX_PORTS);
  assert.deepEqual(asked.map((c) => /"max_ports":(\d+),"max_chests":(\d+)/.exec(c)!.slice(1)), [['1000', '60'], ['1000', '300'], ['60', '60']]);
});

test('empty Lua tables come back as lists; the read writes nothing to the game', async () => {
  const b = { raw: async () => ({ ok: true, result: JSON.stringify({ ports: {}, chests: [{ name: 'storage-chest', position: { x: 1, y: 1 }, mode: 'storage', items: {} }], networks: [{ id: 1, items: {} }], omitted: { ports: 0, chests: 0 } }) }) } as unknown as Bridge;
  const r = await readRobots(b, 'a');
  assert.deepEqual([r.ports, r.chests[0]!.items, r.networks[0]!.items], [[], [], []]);
  assert.doesNotMatch(ROBOTS, /\.(insert|remove_item|destroy|create_entity|set_slot|add_section|teleport)\b|storage\[|game\.print|script\.on/);
});
