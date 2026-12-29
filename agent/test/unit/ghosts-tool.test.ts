// build_ghosts reads what a player planned and hands it to build_plan as drawn: direction, order along the belt, only what the bag holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { buildGhostsTool, ghostsLine, offTheDrawing, inOrder, planOf } from '../../src/ghosts-tool.ts';
import type { Tool } from '../../src/tools.ts';

const belt = (x: number, y: number) => ({ name: 'entity-ghost', type: 'entity-ghost', ghost: 'transport-belt', position: { x, y }, direction: 8 });
function rig(ghosts: ReturnType<typeof belt>[], bag: Record<string, number>) {
  const calls: any[] = [];
  const plan = { name: 'build_plan', description: '', input_schema: {}, run: async (_h: unknown, i: any) => { calls.push(i); ghosts.splice(0, i.entities.length); return { ok: true, placed: { 'transport-belt': i.entities.length } }; } } as unknown as Tool;
  const memory = new Memory();
  const h = { nearby: async () => [...ghosts], self: async () => ({ position: { x: 0, y: 0 }, tick: 100 }), looks: { memory, combat: async () => ({ tick: 100, position: { x: 0, y: 0 }, enemies: [], turrets: [], alerts: [] }), inventory: async () => ({ value: Object.entries(bag).map(([name, count]) => ({ name, count })) }) } } as any;
  return { tool: buildGhostsTool(plan), h, calls, memory };
}

test('a belt of ghosts is built from the near end on, facing as drawn, as far as the bag goes', async () => {
  const r = rig([belt(0.5, 9.5), belt(0.5, 7.5), belt(0.5, 8.5)], { 'transport-belt': 2 });
  const out: any = await r.tool.run(r.h, { x: 0, y: 8, dry_run: false });
  assert.deepEqual(r.calls[0].entities, [{ name: 'transport-belt', x: 0.5, y: 7.5, direction: 'south' }, { name: 'transport-belt', x: 0.5, y: 8.5, direction: 'south' }]);
  assert.deepEqual([out.ok, out.ghosts_left, out.short_of], [true, 1, { 'transport-belt': 1 }]);
  assert.match(out.next, /short_of/);
  assert.match(ghostsLine(r.memory, 200)!, /Open job, before your goal: a player drew a plan of ghosts near 0\.5, 8\.5 \(1 seen\)/); // it stays on the mind until it stands
  await r.tool.run(r.h, { x: 0, y: 8, dry_run: false });
  assert.equal(ghostsLine(r.memory, 300), undefined);
});

test('short of parts and of magazines: the next step names both', async () => {
  const r = rig([belt(0.5, 7.5), belt(0.5, 8.5)], { 'transport-belt': 1 });
  const plan = { name: 'build_plan', description: '', input_schema: {}, run: async () => ({ ok: true, turrets: 'placed and loaded 0 of 1: ...' }) } as unknown as Tool;
  const out: any = await buildGhostsTool(plan).run(r.h, { x: 0, y: 8, dry_run: false });
  assert.match(out.next, /short_of names and magazines for the turrets/);
});

test('dry_run counts and builds nothing; an empty bag and no ghosts say so', async () => {
  const r = rig([belt(0.5, 7.5)], {});
  assert.deepEqual(await r.tool.run(r.h, { x: 0, y: 8, dry_run: true }), { ok: true, dry_run: true, ghosts: 1, needs: { 'transport-belt': 1 }, short_of: { 'transport-belt': 1 } });
  assert.match(((await r.tool.run(r.h, { x: 0, y: 8, dry_run: false })) as any).reason, /bag holds none/);
  assert.equal(r.calls.length, 0);
  const none = rig([], {});
  assert.match(((await none.tool.run(none.h, { x: 0, y: 8, dry_run: false })) as any).reason, /no ghosts within/);
});

test('order walks on to the nearest ghost left; an underground keeps its end', () => {
  const g = (x: number) => ({ name: 'pipe', x, y: 0, direction: 0 });
  assert.deepEqual(inOrder([g(5), g(1), g(3)], { x: 0, y: 0 }).map((e) => e.x), [1, 3, 5]);
  assert.deepEqual(planOf({ name: 'underground-belt', x: 1, y: 2, direction: 4, underground: 'input' }), { name: 'underground-belt', x: 1, y: 2, direction: 'east', underground: 'input' });
});

test('an area takes one part of a big plan: needs and what is left count that part', async () => {
  const r = rig([belt(0.5, 7.5), belt(0.5, 18.5), belt(0.5, 19.5)], { 'transport-belt': 9 });
  const area = { area: '-5, 0, 5, 11' };
  assert.deepEqual(((await r.tool.run(r.h, { x: 0, y: 8, dry_run: true, ...area })) as any).needs, { 'transport-belt': 1 });
  const out: any = await r.tool.run(r.h, { x: 0, y: 8, dry_run: false, ...area });
  assert.deepEqual([r.calls[0].entities.length, out.ghosts_left], [1, 0]);
  assert.match(((await r.tool.run(r.h, { x: 0, y: 8, dry_run: true, area: '1, 2' })) as any).reason, /four numbers/);
  assert.match(ghostsLine(r.memory, 200)!, /2 seen/, 'the other parts stay an open job');
});

test('while a player\'s smelting array waits as ghosts, furnaces go on its ghosts and nowhere else', async () => {
  const furnace = (x: number) => ({ ...belt(x, 100), ghost: 'stone-furnace' });
  const r = rig(Array.from({ length: 8 }, (_, k) => furnace(-70 + 2 * k)), {});
  assert.match((await offTheDrawing(r.h, 'elsewhere'))!, /ghosts at -70, 100 \(8 furnaces still wait\)/);
  assert.match((await offTheDrawing(r.h, [{ x: -70, y: 100 }, { x: 60, y: 50 }]))!, /not built/);
  assert.equal(await offTheDrawing(r.h, [{ x: -70, y: 100 }]), undefined);
  assert.equal(await offTheDrawing(r.h, []), undefined, 'a plan without furnaces is nobody\'s business');
  assert.match(ghostsLine(r.memory, 200)!, /Open job/, 'the drawing is on the mind from then on');
  assert.equal(await offTheDrawing(rig([furnace(1)], {}).h, 'elsewhere'), undefined, 'one drawn furnace is no array');
});
