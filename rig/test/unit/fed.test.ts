// Unit: the "fed" mark on machines a belt keeps in fuel, and who leaves them alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brokenFeeds, FED_DRY_TICKS, FED_SAY_TICKS, fedState, fedToCheck, markFed, unfed } from '../../src/fed.ts';
import { Memory } from '../../src/memory.ts';
import { estimateFuel, rememberedBurners } from '../../src/routines/refuel.ts';

const F = { name: 'stone-furnace', position: { x: 10, y: 10 } };
const at = (tick: number) => ({ tick, wall: 0 });
const burn = { watts: () => 100000, joules: () => 4e6 };
const look = (m: Memory, tick: number, status: string) => m.remember('at', 'stone-furnace@10,10', { ...F, type: 'furnace', status, fuel: status === 'no_fuel' ? [] : [{ name: 'coal', count: 1 }] }, at(tick));

test('a fed furnace is nobody\'s to fuel while looks show it fuelled; the mark goes when it is removed', () => {
  const m = new Memory();
  m.remember('placed', 'stone-furnace@10,10', F, at(100));
  markFed(m, F, at(100));
  look(m, 50_000, 'working');
  assert.equal(fedState(m, F, at(60_000)), 'fed');
  assert.deepEqual([rememberedBurners(m, at(60_000)), estimateFuel(m, at(60_000), burn), brokenFeeds(m, at(60_000))], [[], [], []]);
  unfed(m, F);
  assert.equal(fedState(m, F, at(60_000)), 'no');
  assert.equal(rememberedBurners(m, at(60_000)).length, 1);
});

test('dry for more than 2 game minutes by two looks: broken, said at most every 10 minutes, fuelled by hand; fuel seen again ends it', () => {
  const m = new Memory();
  markFed(m, F, at(100));
  look(m, 1000, 'no_fuel');
  assert.equal(fedState(m, F, at(1000 + FED_DRY_TICKS)), 'fed'); // exactly two minutes: not yet
  assert.equal(fedState(m, F, at(1001 + FED_DRY_TICKS)), 'check');
  look(m, 1000 + FED_DRY_TICKS, 'no_fuel');
  assert.deepEqual(brokenFeeds(m, at(1000 + FED_DRY_TICKS)), []);
  look(m, 1001 + FED_DRY_TICKS, 'no_fuel');
  const said = brokenFeeds(m, at(9000));
  assert.equal(said.length, 1);
  assert.match(said[0], /^no coal reaches 1 furnace near 10,10: run a coal belt to it \(route_belt, build_smelter\) and check the inserter$/);
  assert.deepEqual(brokenFeeds(m, at(9000 + FED_SAY_TICKS - 1)), []);
  assert.equal(brokenFeeds(m, at(9000 + FED_SAY_TICKS)).length, 1);
  assert.equal(rememberedBurners(m, at(9000)).length, 1);
  assert.equal(estimateFuel(m, at(9000), burn)[0].seconds, 0);
  look(m, 50_000, 'working');
  assert.equal(fedState(m, F, at(50_000)), 'fed');
  assert.deepEqual(brokenFeeds(m, at(100_000)), []);
});

test('a look from before the mark says nothing; a suspect is offered for one look at a time; the mark survives a snapshot', () => {
  const m = new Memory();
  look(m, 50, 'no_fuel');
  markFed(m, F, at(100));
  assert.equal(fedState(m, F, at(50_000)), 'fed');
  look(m, 200, 'no_fuel');
  assert.equal(fedToCheck(m, at(20_000)).length, 1);
  assert.equal(fedToCheck(m, at(20_001)).length, 0);
  const n = new Memory();
  n.restore(JSON.parse(JSON.stringify(m.snapshot())));
  assert.equal(fedState(n, F, at(20_001)), 'fed');
  assert.equal(n.keys('fed').length, 1);
});
