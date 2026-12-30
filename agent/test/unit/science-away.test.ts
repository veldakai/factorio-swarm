// The science line by the planet the agent stands on: no call to act on a shortage of another planet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { scienceDuty } from '../../src/science.ts';
import type { Switch } from '../../src/research-duty.ts';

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

/** The line of an agent on this planet from the team's record: production science is lacked for electric-furnace, made on Vulcanus; agricultural science runs out first. */
const teamLineOn = async (surface: string, ending: boolean) => {
  const rows: Record<string, [number, number]> = { 'production-science-pack': [23, 26], 'electric-furnace': [4, 9], ...(ending ? { 'agricultural-science-pack': [0, 26] as [number, number] } : {}) };
  const record: Switch = { run: { name: 'tech', tick: 1000 }, flow: { tick: 1000, rows, stock: { 'production-science-pack': 12, 'electric-furnace': 3, 'agricultural-science-pack': 500 } } };
  const planets = { made: { vulcanus: { rates: { 'electric-furnace': { '10m': { n: 80, tick: 1000 } } }, machines: {} } } };
  const memory = new Memory();
  memory.moveTo(surface);
  return scienceDuty({
    agent: 'kit', memory, tick: async () => 1000, ingredients: (i) => (i === 'production-science-pack' ? ['electric-furnace'] : []),
    team: { record: async (f) => f(record), packs: () => ({ 'production-science-pack': 1, ...(ending ? { 'agricultural-science-pack': 1 } : {}) }), stock: async () => undefined },
    board: { planets: async () => planets } as never,
  }).line();
};

test('an agent on the planet that makes the short part keeps the line', async () => {
  assert.match((await teamLineOn('vulcanus', false))!, /lack most production-science-pack.*behind it electric-furnace.*comes from vulcanus by ship/);
});

test('an agent on the planet of the pack that runs out first keeps the line', async () => {
  assert.match((await teamLineOn('gleba', true))!, /lack most production-science-pack.*First to run out: agricultural-science-pack, in 19 min/);
});

test('an agent on a planet that is neither gets no line from the team record', async () => {
  assert.equal(await teamLineOn('fulgora', true), undefined);
});

test('an unknown position behaves as at home', async () => {
  assert.equal(await lineOn(undefined, PRODUCTION), FULL_LINE);
});
