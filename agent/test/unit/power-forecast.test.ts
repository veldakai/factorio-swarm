// Unit: the warning that the batteries will not last the night (upkeep.ts nightForecast, board.ts powerForecast).
import { memDir } from './mem-disk.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import type { NightFacts } from '../../../rig/src/senses.ts';
import { burnOf } from '../../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { makeUpkeep, boardBoilerTeam, nightForecast, type UpkeepHands } from '../../src/upkeep.ts';
import { Board } from '../../src/board.ts';

// Nauvis at night: 225 MW wanted, 214 MW from engines and turbines, 304 accumulators of 5 MJ; two neighbouring reactors, 13 exchangers.
const night: NightFacts = { planet: 'nauvis', demand: 225e6, steady: 214e6, capacity: 304 * 5e6, hot: 160e6, exchangers: 13, full: true, dry: 0,
  day: { dusk: 0.25, evening: 0.45, morning: 0.55, dawn: 0.75, ticks_per_day: 25000 } };
const short = { ...night, demand: 240e6 };

test('the forecast says when, how much and the wasted heat: 3 exchangers and 5 turbines', () => {
  const t = nightForecast({ ...night, capacity: 1e9 })!;
  assert.match(t, /^Power on nauvis will run out 1 minute before dawn: 225 MW wanted, 214 MW at night, 11 MW missing\./);
  assert.match(t, /could feed 3 more heat exchangers and 5 turbines; about 264 more solar panels and 220 accumulators; another reactor\.$/);
  assert.ok(t.length <= 500);
});

test('heat is named only when the exchangers are at full work; boilers without fuel are', () => {
  const t = nightForecast({ ...short, full: false, dry: 2 })!;
  assert.doesNotMatch(t, /reactors/);
  assert.match(t, /cheapest first: fuel for 2 boilers without any; /);
});

test('silent: enough batteries, nothing missing, unknown demand', () => {
  assert.equal(nightForecast(night), undefined, '1520 MJ carry 11 MW for longer than the night');
  assert.equal(nightForecast({ ...night, demand: 200e6 }), undefined);
  assert.equal(nightForecast({ ...night, demand: NaN }), undefined);
});

test('told once a game day, to the others; without night facts (no solar, unreadable) nothing is said', async () => {
  const board = new Board(memDir('forecast-'));
  const tick = { v: 3600 };
  let facts: NightFacts | undefined;
  const hands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => ({ x: 0, y: 0 }), carried: async () => 0, changed: () => {},
    pole: async () => ({ name: 'substation', position: { x: 0, y: 0 }, network: 1 }),
    powerLook: async () => ({ satisfaction: 1, output: 2e8, max: 3e8, demand: 2e8, ...(facts ? { night: facts } : {}) }),
    walkTo: async () => ({ ok: true }), takeFrom: async () => ({ ok: false, reason: 'none' }), round: async () => { throw new Error('no round'); },
  } as unknown as UpkeepHands;
  const up = makeUpkeep({ memory: new Memory(), tick: async () => tick.v, hands, burn: burnOf(loadGameData()), boilerTeam: boardBoilerTeam(board, 'kit', async () => tick.v) });
  const told = async () => (await board.list('pax')).messages.filter((m) => m.text.startsWith('Power on')).length;
  const at = async (t: number) => { tick.v = t; await up.step(); return told(); };
  assert.equal(await at(3600), 0, 'no night facts');
  facts = short;
  assert.equal(await at(20000), 1);
  assert.equal(await at(20000 + 24999), 1, 'one tick short of a day');
  assert.equal(await at(20000 + 24999 + 3600), 2);
});
