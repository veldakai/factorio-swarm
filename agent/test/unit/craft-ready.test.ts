// Unit: a craft short of parts names what lies ready in the robots' store or a chest before raw parts (chest-hint.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { HAND, partialText, shortfall } from '../../../rig/src/craft-why.ts';
import type { Memory } from '../../../rig/src/memory.ts';
import type { RobotView } from '../../../rig/src/robots.ts';
import { namesChests, STORE_OLD_TICKS } from '../../src/chest-hint.ts';
import { noteStore } from '../../src/store.ts';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const NOW = 100 * 3600;
const BAG = [{ name: 'speed-module', count: 5 }, { name: 'assembling-machine-2', count: 2 }];
const { recipes } = loadGameData();

/** The refusal as Player.craft words it, then the craft tool with the hint round it. */
async function craft(look?: { items?: Record<string, number>; ago?: number; robots?: boolean }, chests: Record<string, number> = {}): Promise<string> {
  const bag = new Map(BAG.map((i) => [i.name, i.count]));
  const t = partialText(recipes, 'assembling-machine-3', 9, 1, bag, HAND, shortfall(recipes, 'assembling-machine-3', 9, bag, HAND));
  const f = fakeHands({
    self: async () => ({ position: { x: 0, y: 0 }, tick: NOW, inventory: BAG, crafting: [] }),
    craft: async () => ({ ok: false, reason: 'missing ingredients', craftable: 1, ...t }),
  });
  if (Object.keys(chests).length) (f.memory as Memory).remember('at', 'iron-chest@3.5,4.5', { name: 'iron-chest', type: 'container', position: { x: 3.5, y: 4.5 }, contents: Object.entries(chests).map(([name, count]) => ({ name, count })) }, { tick: NOW - 3600, wall: 0 });
  if (look) {
    const robots = look.robots !== false;
    noteStore(f.memory, {
      networks: robots ? [{ id: 1, logistic: { all: 50, free: 50 }, construction: { all: 0, free: 0 }, items: Object.entries(look.items ?? {}).map(([name, count]) => ({ name, count })) }] : [],
      ports: robots ? [{ name: 'roboport', network: 1, position: { x: 0, y: 0 }, logistic: 25, construction: 55, on: true }] : [],
      chests: [], omitted: { ports: 0, chests: 0 },
    } as unknown as RobotView, NOW - (look.ago ?? 0));
  }
  return ((await namesChests(defaultTools()).get('craft')!.run(f.hands, { recipe: 'assembling-machine-3', count: 9 })) as { reason: string }).reason;
}

test('all of it lies in the robots\' store: the calls first, no raw parts', async () => {
  const say = await craft({ items: { 'speed-module': 50, 'assembling-machine-2': 20 } });
  assert.equal(say, "the robots' store holds assembling-machine-2 20, speed-module 50: bag_request assembling-machine-2 18 and bag_request speed-module 36, then craft assembling-machine-3 count 9. 1 of 9 can be made now");
});

test('one part ready and one not: raw parts for the other only', async () => {
  const say = await craft({ items: { 'speed-module': 50 } });
  assert.match(say, /^the robots' store holds speed-module 50: bag_request speed-module 36, then craft assembling-machine-3 count 9\. 1 of 9 can be made now\. ready nowhere: 16 assembling-machine-2 \(have 2, need 18\)\. raw parts: /);
  assert.match(say, /steel-plate/);
  assert.doesNotMatch(say, /plastic-bar/, 'the speed modules need none now');
  assert.ok(say.length < 600, String(say.length));
});

test('the store was never read, or longer ago than 10 minutes: the look is named before raw parts', async () => {
  assert.match(await craft(), /^1 of 9 can be made now\. the robots' store was not read here yet: look_robots shows it\. short: .*raw parts: /);
  const old = await craft({ items: { 'speed-module': 50 }, ago: STORE_OLD_TICKS + 1 });
  assert.match(old, /last read 10 min ago: look_robots shows it now\. short: /);
  assert.doesNotMatch(old, /bag_request/);
  assert.match(await craft({ items: { 'speed-module': 50 }, ago: STORE_OLD_TICKS }), /^the robots' store holds speed-module 50/);
});

test('a planet without robots: no word of the store', async () => {
  const say = await craft({ robots: false });
  assert.doesNotMatch(say, /robots' store|look_robots/);
  assert.match(say, /^1 of 9 can be made now, craft count 1; short for the other 8: 16 assembling-machine-2/);
});

test('a chest holds them: take_from with its place, no raw parts', async () => {
  const say = await craft({ robots: false }, { 'speed-module': 40, 'assembling-machine-2': 20 });
  assert.match(say, /^take_from iron-chest at 3\.5, 4\.5: .*then craft assembling-machine-3 count 9\. 1 of 9 can be made now$/);
});
