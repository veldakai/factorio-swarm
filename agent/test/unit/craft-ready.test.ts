// Unit: a craft short of parts names what lies ready in the robots' store or a chest before raw parts (chest-hint.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { HAND, partialText, readyText, shortfall } from '../../../rig/src/craft-why.ts';
import type { Memory } from '../../../rig/src/memory.ts';
import type { RobotView } from '../../../rig/src/robots.ts';
import { namesChests, STORE_OLD_TICKS } from '../../src/chest-hint.ts';
import { noteStore } from '../../src/store.ts';
import { defaultTools, ToolRegistry } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const NOW = 100 * 3600;
const BAG = [{ name: 'speed-module', count: 5 }, { name: 'assembling-machine-2', count: 2 }];
const { recipes } = loadGameData();

/** The refusal as Player.craft words it, then the craft tool with the hint round it. */
async function craft(look?: { items?: Record<string, number>; ago?: number; robots?: boolean }, chests: Record<string, number> | Record<string, number>[] = {}, hint = ''): Promise<string> {
  const bag = new Map(BAG.map((i) => [i.name, i.count]));
  const t = partialText(recipes, 'assembling-machine-3', 9, 1, bag, HAND, shortfall(recipes, 'assembling-machine-3', 9, bag, HAND));
  const f = fakeHands({
    self: async () => ({ position: { x: 0, y: 0 }, tick: NOW, inventory: BAG, crafting: [] }),
    craft: async () => ({ ok: false, reason: 'missing ingredients', craftable: 1, ...t }),
  });
  [chests].flat().filter((c) => Object.keys(c).length).forEach((c, k) => (f.memory as Memory).remember('at', `iron-chest@${3.5 + k},4.5`, { name: 'iron-chest', type: 'container', position: { x: 3.5 + k, y: 4.5 }, contents: Object.entries(c).map(([name, count]) => ({ name, count })) }, { tick: NOW - 3600, wall: 0 }));
  if (look) {
    const robots = look.robots !== false;
    noteStore(f.memory, {
      networks: robots ? [{ id: 1, logistic: { all: 50, free: 50 }, construction: { all: 0, free: 0 }, items: Object.entries(look.items ?? {}).map(([name, count]) => ({ name, count })) }] : [],
      ports: robots ? [{ name: 'roboport', network: 1, position: { x: 0, y: 0 }, logistic: 25, construction: 55, on: true }] : [],
      chests: [], omitted: { ports: 0, chests: 0 },
    } as unknown as RobotView, NOW - (look.ago ?? 0));
  }
  // robotsBring (bag-duty.ts) adds its hint to the craft tool's reason, before the chests are named
  const inner = new ToolRegistry(), tool = defaultTools().get('craft')!;
  inner.add({ ...tool, async run(h, i, ctx) { const r = await tool.run(h, i, ctx); return { ...r, reason: `${(r as { reason: string }).reason}${hint}` }; } });
  return ((await namesChests(inner).get('craft')!.run(f.hands, { recipe: 'assembling-machine-3', count: 9 })) as { reason: string }).reason;
}

test('all of it lies in the robots\' store: the calls first, no raw parts', async () => {
  const say = await craft({ items: { 'speed-module': 50, 'assembling-machine-2': 20 } });
  assert.equal(say, "the robots' store holds assembling-machine-2 20, speed-module 50: bag_request assembling-machine-2 18 and bag_request speed-module 36, then craft assembling-machine-3 count 9. 1 of 9 can be made now");
});

test('one part ready and one not: raw parts for the other only', async () => {
  const say = await craft({ items: { 'speed-module': 50 } });
  assert.match(say, /^the robots' store holds speed-module 50: bag_request speed-module 36, then craft assembling-machine-3 count 1\. 1 of 9 can be made now\. ready nowhere: 16 assembling-machine-2 \(have 2, need 18\)\. raw parts: /);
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

test('six small chests: only what the three named hold is ready, the rest is said', async () => {
  const say = await craft({ robots: false }, Array.from({ length: 6 }, () => ({ 'speed-module': 6 })));
  assert.equal(say.match(/iron-chest at/g)!.length, 3);
  assert.match(say, /ready nowhere: .*13 speed-module \(have 5, need 36\)/);
});

test('the store is unknown: the robots\' own bag_request hint stays', async () => {
  const hint = '. Robots bring 36 speed-module: bag_request speed-module 41';
  const say = await craft(undefined, {}, hint);
  assert.ok(say.endsWith(hint), say);
  assert.match(say, /^1 of 9 can be made now, craft count 1; /);
  assert.doesNotMatch(say, /not read here yet/);
});

test('four short ingredients, some ready: under 500 characters with the way out first', () => {
  const part = (name: string) => ({ name, amount: 1 });
  const four = ['electronic-circuit', 'engine-unit', 'electric-furnace', 'assembling-machine-2'];
  const all = { ...recipes, x: { name: 'x', categories: ['crafting'], time: 1, results: [], ingredients: four.map(part) } };
  const say = readyText({
    recipes: all, recipe: 'x', count: 100, craftable: 0, bag: new Map(), missing: Object.fromEntries(four.map((n) => [n, 100])),
    store: { 'electronic-circuit': 500 }, where: 'stand in that network, roboport at -1234, -5678',
    chests: () => ({ text: 'steel-chest at -1234.5, -5678.5: 40 engine-unit (seen 12 min ago)', holds: { 'engine-unit': 40 } }),
  })!;
  assert.ok(say.length < 500, `${say.length}: ${say}`);
  assert.match(say, /^the robots' store holds electronic-circuit 500: bag_request electronic-circuit 100 /);
  assert.match(say, /ready nowhere: /);
});
