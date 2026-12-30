// The science line by the planet the agent stands on: no call to act on a shortage of another planet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { scienceDuty } from '../../src/science.ts';

/** The line of an agent on this planet when research stands for want of this pack. */
const lineOn = async (surface: string | undefined, pack: string) => {
  const lab = { value: { name: 'lab', type: 'lab', status: 'working' }, ageTicks: 0 };
  const window = { value: { rows: [{ item: pack, produced: 0, consumed: 0 }] }, tick: 1000, stale: false };
  const memory = { surface, keys: (kind: string) => (kind === 'at' ? ['lab'] : []), recall: (kind: string) => (kind === 'at' ? lab : kind === 'production_10m' ? window : undefined) } as unknown as Memory;
  return scienceDuty({
    agent: 'kit', memory, tick: async () => 1000, ingredients: () => [], held: () => 'on nauvis 2 of 9 makers wait for electric-furnace',
    board: { takeScienceJob: async () => true, endScienceJob: async () => {}, packHold: async () => ({ pack, line: 'no research can start' }) },
  }).line();
};
const PRODUCTION = 'production-science-pack';
const FULL_LINE = `science: ${PRODUCTION}: on nauvis 2 of 9 makers wait for electric-furnace. ${PRODUCTION} holds it back; no research can start`;
// The production window names the pack, so there is a line to give on any planet.

test('an agent on the planet of the shortage gets the whole line', async () => {
  assert.equal(await lineOn('nauvis', PRODUCTION), FULL_LINE);
});

test('an agent on another planet gets no science line', async () => {
  assert.equal(await lineOn('gleba', PRODUCTION), undefined);
});

test('an agent on the planet the short pack comes from keeps the line', async () => {
  assert.match((await lineOn('gleba', 'agricultural-science-pack'))!, /^science: agricultural-science-pack: /);
});

test('an unknown position behaves as at home', async () => {
  assert.equal(await lineOn(undefined, PRODUCTION), FULL_LINE);
});
