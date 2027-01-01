// A wait for an item in the own bag: short while a craft makes it (the hands are free meanwhile), short for a delivery, somewhat longer when asked again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { waitUntilTool } from '../../src/tools.ts';

const rig = (crafting: { recipe: string; count: number }[], held = false) => {
  const waits: number[] = [];
  const waiter = { wait: async (_c: unknown, max: number) => { waits.push(max); return { ended: held ? 'held' : 'max', held, waited: max, idle: 0, steps: 0, notes: [], lines: ['a', 'b'] }; } };
  const tool = waitUntilTool(waiter as any);
  const ask = (over = {}) => tool.run({ self: async () => ({ crafting }) } as any, { until: 'items', what: 'lab', where: 'inventory', count: 1, max_seconds: 90, ...over }) as Promise<any>;
  return { waits, ask };
};

test('a wait for an own craft is cut short once with what to do instead, and is somewhat longer when asked again', async () => {
  const r = rig([{ recipe: 'lab', count: 1 }]);
  assert.match((await r.ask()).hint, /crafts go on by themselves/);
  assert.equal((await r.ask()).hint, undefined);
  assert.deepEqual(r.waits, [10, 25]);
});

test('a wait for a queued item says how many seconds it takes and that other work can be done', async () => {
  const r = rig([{ recipe: 'lab', count: 1, ready_in: 41.2 } as any]);
  assert.equal((await r.ask()).crafting, 'lab is in your crafting queue, done in about 32 s'); // 42 s before a wait of 10; the hint says the rest
  assert.equal((await r.ask()).crafting, 'lab is in your crafting queue, done in about 17 s; crafting goes on while you walk and work, so do other work meanwhile');
  assert.equal((await rig([{ recipe: 'lab', count: 1, ready_in: 41.2 } as any], true).ask()).crafting, undefined);
});

test('a wait for research is cut short the same way: the lab works by itself', async () => {
  const r = rig([]);
  assert.match((await r.ask({ until: 'research', what: 'logistics', where: '', count: 0, max_seconds: 150 })).hint, /the lab works by itself/);
  await r.ask({ until: 'research', what: 'logistics', where: '', count: 0, max_seconds: 150 });
  assert.deepEqual(r.waits, [10, 25]);
});

test('with nothing in the crafting queue it is a wait for a delivery: short, with a hint', async () => {
  const r = rig([]);
  assert.match((await r.ask()).hint, /nothing you started brings lab/);
  assert.deepEqual(r.waits, [8]);
});

test('a wait that held, a short one, and one on a machine are left alone', async () => {
  assert.equal((await rig([{ recipe: 'lab', count: 1 }], true).ask()).hint, undefined);
  const r = rig([{ recipe: 'lab', count: 1 }]);
  assert.equal((await r.ask({ max_seconds: 6 })).hint, undefined);
  await r.ask({ where: 'stone-furnace@3,4' });
  assert.deepEqual(r.waits, [6, 90]);
});

test('a longest wait of the caller cuts what was asked for, not a wait for a platform, and nothing while there is none', async () => {
  const waits: number[] = [], waiter = { wait: async (_c: unknown, max: number) => { waits.push(max); return { ended: 'max', held: null, waited: max, idle: 0, steps: 0, notes: [], lines: ['a', 'b'] }; } };
  let most: number | undefined = 20;
  const tool = waitUntilTool(waiter as any, undefined, () => most), ask = (over = {}) => tool.run({ self: async () => ({ crafting: [] }) } as any, { until: 'seconds', what: '', where: '', count: 0, max_seconds: 135, ...over });
  await ask(); await ask({ max_seconds: 40 }); await ask({ until: 'platform', what: 'mike', where: 'vulcanus' });
  most = undefined;
  await ask({ until: 'status', what: 'working', where: 'stone-furnace@3,4' }); // plain seconds have their own cap (wait-event.test.ts)
  assert.deepEqual(waits, [20, 20, 135, 135]);
});
