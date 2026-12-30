// A machine read with no_fuel says which fuel it takes, in every answer that carries its status.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookAt, readOpened } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const at = async (name: string, type: string, status: string): Promise<any> => {
  const position = { x: 1, y: 2 };
  const f = fakeHands({}, { at: async () => ({ ok: true, value: { name, type, position, status }, tick: 1, ageTicks: 0, remembered: false }) });
  return lookAt.run(f.hands, { name, x: 1, y: 2 });
};

test('a biochamber without fuel names nutrients and the recipe', async () => {
  const hint = (await at('biochamber', 'assembling-machine', 'no_fuel')).fuel_hint;
  assert.match(hint, /nutrients only.*craft nutrients-from-spoilage, then insert_into/);
  assert.ok(hint.length < 140);
});

test('a boiler without fuel names spoilage, and nutrients only as what it does not burn', async () => {
  const hint = (await at('boiler', 'boiler', 'no_fuel')).fuel_hint;
  assert.match(hint, /coal.*spoilage; not nutrients$/);
  assert.equal(hint.match(/nutrients/g).length, 1);
  assert.ok(hint.length < 140);
});

test('another status, or a machine that burns nothing, gets no sentence', async () => {
  assert.equal((await at('biochamber', 'assembling-machine', 'working')).fuel_hint, undefined);
  assert.equal((await at('lab', 'lab', 'no_fuel')).fuel_hint, undefined);
});

test('the open window says it too', async () => {
  const f = fakeHands({});
  (f.hands as any).opened = async () => ({ name: 'biochamber', type: 'assembling-machine', position: { x: 1, y: 2 }, status: 'no_fuel', inventories: {} });
  assert.match((await readOpened.run(f.hands, {}) as any).opened.fuel_hint, /nutrients/);
});
