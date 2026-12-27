import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Recipe } from '../../../rig/src/gamedata.ts';
import { boardTools } from '../../src/board-tools.ts';
import type { Board } from '../../src/board.ts';
import { AGAIN_MS, storeCheck } from '../../src/store-check.ts';
import { ToolRegistry, type Hands, type Tool } from '../../src/tools.ts';

const recipe = (name: string, ingredients: [string, number][], category = 'crafting'): Recipe => ({ name, categories: [category], time: 1, ingredients: ingredients.map(([n, amount]) => ({ name: n, amount })), results: [{ name, amount: 1 }] }) as Recipe;
const recipes = Object.fromEntries([recipe('pipe', [['iron-plate', 1]]), recipe('pipe-to-ground', [['pipe', 10], ['iron-plate', 5]]), recipe('iron-plate', [['iron-ore', 1]], 'smelting'), recipe('electric-mining-drill', [['iron-plate', 17]])].map((r) => [r.name, r]));

const JUNO = 'the pipe needs 8 more pipe-to-ground and no iron plates are in my bag';
const OTTO = 'the electric option needs 17 drills and 6 poles and I have 4 iron plates';

/** A check over a supply page of nauvis with this store. */
function checker(store: Record<string, number>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-check-'));
  let at = 1_000_000;
  fs.writeFileSync(path.join(dir, 'supply-nauvis.json'), JSON.stringify({ game: 'g', at, rows: Object.entries(store).map(([item, n]) => ({ item, store: n })) }));
  const c = storeCheck({ dir, game: () => 'g', recipes: () => recipes, now: () => at });
  const memory = { surface: 'nauvis' };
  const h = { looks: { memory }, self: async () => ({ position: { x: 0, y: 0 }, tick: 100 }) } as unknown as Hands;
  return { ...c, h, pass: (ms: number) => { at += ms; }, say: (text: string) => c.check(h, text) };
}

test("juno's report is refused once, with the count in the store", async () => {
  const c = checker({ 'iron-plate': 1000 });
  const v = await c.say(JUNO);
  assert.match(v.refuse!, /holds 1,000 iron-plate: bag_request iron-plate 50/);
  assert.deepEqual(await c.say(JUNO), { again: true });
});

test("otto's report is refused for the item it names exactly", async () => {
  const v = await checker({ 'iron-plate': 500, 'electric-mining-drill': 58 }).say(OTTO);
  assert.match(v.refuse!, /holds 500 iron-plate/);
  assert.doesNotMatch(v.refuse!, /electric-mining-drill/); // "drills" is no item name
});

test('ingredients in store are named when the item is not there', async () => {
  const c = checker({ pipe: 20, 'iron-plate': 1000 });
  const v = await c.say('I need pipe-to-ground for the crossing');
  assert.match(v.refuse!, /pipe-to-ground is crafted from pipe \(20 in the robots' store\) and iron-plate \(1,000 in the robots' store\)/);
  assert.deepEqual(await c.say('I need pipe-to-ground for the crossing'), { again: true });
});

test('an item not in store, a smelted one and a text without an item name are accepted', async () => {
  assert.deepEqual(await checker({ 'copper-plate': 9 }).say(JUNO), {});
  assert.deepEqual(await checker({ 'iron-ore': 900 }).say('no iron plates'), {});
  assert.deepEqual(await checker({ 'iron-plate': 9 }).say('the gate is shut and the drills have no room'), {});
});

test('after 10 minutes the same item is refused again', async () => {
  const c = checker({ 'iron-plate': 9 });
  assert.ok((await c.say(JUNO)).refuse);
  c.pass(AGAIN_MS - 1);
  assert.ok((await c.say(JUNO)).again);
  c.pass(1);
  assert.ok((await c.say(JUNO)).refuse);
});

test('finish_task: blocked is refused once, then goes past the other refusals; done is not looked at', async () => {
  const c = checker({ 'iron-plate': 9 });
  const reg = (reason: string) => { const r = new ToolRegistry(); r.add({ name: 'finish_task', description: '', input_schema: {}, run: async () => ({ ok: false, reason }) } as unknown as Tool); return r; };
  const tool = c.finish(reg('named'), reg('plain')).get('finish_task')!;
  const call = async (status: string) => (await tool.run(c.h, { status, reason: JUNO })) as { reason: string };
  assert.equal((await call('done')).reason, 'named');
  assert.match((await call('blocked')).reason, /^not taken yet/);
  assert.equal((await call('blocked')).reason, 'plain');
});

test("board_done: a failed order is held back once, by its reason or the order's recorded need", async () => {
  const c = checker({ 'iron-plate': 9 });
  const reported: string[] = [];
  const board = {
    orders: async () => [{ id: 'p1', needs: { juno: { kind: 'item', what: 'iron-plate', count: 4 } } }],
    report: async (id: string) => { reported.push(id); return { ok: true }; },
  } as unknown as Board;
  const done = boardTools(board, 'juno', undefined, undefined, c.check).find((t) => t.name === 'board_done')!;
  const first = (await done.run(c.h, { id: 'p1', status: 'failed', reason: 'it cannot be done' }, {} as never)) as { ok: boolean; reason: string };
  assert.equal(first.ok, false);
  assert.match(first.reason, /bag_request iron-plate 4/);
  assert.deepEqual(reported, []);
  assert.equal((await done.run(c.h, { id: 'p1', status: 'failed', reason: 'it cannot be done' }, {} as never)).ok, true);
  assert.deepEqual(reported, ['p1']);
});
