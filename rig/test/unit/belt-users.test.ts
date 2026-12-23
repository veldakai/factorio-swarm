// Unit: who lives on a belt is told once before it is cut, turned or given other items; the same call again acts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../src/memory.ts';
import { beltStakes, stakesText, type Stakes } from '../../src/belt-line.ts';
import { pickUpEntity, rotate } from '../../../agent/src/tools.ts';

// The coal belt that stood full: the only coal feed of the smelting array.
const coal: Stakes = { cut: { at: { x: -33.5, y: 80.5 }, feeds: [{ name: 'stone-furnace', count: 96 }], ends: [{ x: -21.5, y: 97.5 }], items: ['coal'], other: [] } };
// Bricks and steel sent down the iron plate line.
const plates: Stakes = { join: { at: { x: 3.5, y: 4.5 }, feeds: [{ name: 'assembling-machine-1', count: 3 }], ends: [{ x: 9.5, y: 4.5 }], items: ['iron-plate'], brings: ['steel-plate', 'stone-brick'] } };

test('the coal case names who lives on the belt and the way out', () => {
  const t = stakesText(coal)!;
  for (const re of [/96 stone-furnace/, /end at -21\.5, 97\.5/, /carries coal/, /splitter/]) assert.match(t, re);
});

test('the steel case names the items and the end consumers', () => {
  const t = stakesText(plates)!;
  for (const re of [/puts steel-plate, stone-brick onto/, /carries iron-plate/, /3 assembling-machine-1/]) assert.match(t, re);
});

test('no warning for a stub, another supply of the same, or a join of the same item', () => {
  assert.equal(stakesText({ cut: { ...coal.cut!, feeds: [] } }), undefined);
  assert.equal(stakesText({ cut: { ...coal.cut!, other: ['coal'] } }), undefined);
  assert.ok(stakesText({ cut: { ...coal.cut!, other: ['iron-ore'] } }));
  assert.equal(stakesText({ join: { ...plates.join!, brings: ['iron-plate'] } }), undefined);
});

const bridge = (reply: unknown, sent: any[] = []) => ({ raw: async (r: any) => { sent.push(r); return { ok: true, result: JSON.stringify(reply) }; } }) as any;

test('one query a call; empty Lua tables become lists', async () => {
  const sent: any[] = [];
  const s = await beltStakes(bridge({ asked: true, cut: { at: { x: 1, y: 1 }, feeds: {}, ends: {}, items: {}, other: {} } }, sent), 'a1', [{ x: 1, y: 1, dir: null }, { x: 2, y: 1, dir: 'east' }]);
  assert.deepEqual(s.cut!.feeds, []);
  assert.equal(sent.length, 1);
  assert.match(sent[0].code, /ghost_type/);
});

test('rotate and pick_up_entity tell first and act on the same call again', async () => {
  let acted = 0;
  const via = { bridge: bridge({ asked: true, ...coal }), name: 'a1' };
  const h = { bridge: via.bridge, name: 'a1', looks: { p: via, changed: () => {}, memory: new Memory() },
    nearby: async () => [], rotateEntity: async () => { acted++; return { ok: true }; }, pickUpEntity: async () => { acted++; return { ok: true }; } } as any;
  const turn = { name: 'transport-belt', x: -33.5, y: 80.5, direction: 'west' };
  const first = await rotate.run(h, turn, {} as any) as any;
  assert.equal(first.ok, false);
  assert.match(first.reason, /96 stone-furnace.*again within 2 minutes/);
  assert.equal(acted, 0);
  await rotate.run(h, turn, {} as any);
  assert.equal(acted, 1);
  const take = { name: 'transport-belt', x: -33.5, y: 80.5 };
  assert.equal((await pickUpEntity.run(h, take, {} as any) as any).ok, false);
  await pickUpEntity.run(h, take, {} as any);
  assert.equal(acted, 2);
});
