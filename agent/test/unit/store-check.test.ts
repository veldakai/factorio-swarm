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
const recipes = Object.fromEntries([recipe('pipe', [['iron-plate', 1]]), recipe('pipe-to-ground', [['pipe', 10], ['iron-plate', 5]]), recipe('iron-plate', [['iron-ore', 1]], 'smelting'), recipe('electric-mining-drill', [['iron-plate', 17]]), recipe('processing-unit', [['electronic-circuit', 20]]), recipe('engine-unit', [['iron-plate', 1]], 'advanced-crafting')].map((r) => [r.name, r]));

const JUNO = 'the pipe needs 8 more pipe-to-ground and no iron plates are in my bag';
const OTTO = 'the electric option needs 17 drills and 6 poles and I have 4 iron plates';

/** A check over a supply page of nauvis with this store. */
function checker(store: Record<string, number>, bag: Record<string, number> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-check-'));
  let at = 1_000_000;
  fs.writeFileSync(path.join(dir, 'supply-nauvis.json'), JSON.stringify({ game: 'g', at, rows: Object.entries(store).map(([item, n]) => ({ item, store: n })) }));
  const c = storeCheck({ dir, game: () => 'g', recipes: () => recipes, now: () => at });
  const memory = { surface: 'nauvis' };
  const h = { looks: { memory }, self: async () => ({ position: { x: 0, y: 0 }, tick: 100, inventory: Object.entries(bag).map(([name, count]) => ({ name, count })) }) } as unknown as Hands;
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
  assert.match(v.refuse!, /pipe-to-ground is crafted from pipe \(20 in the robots' store\) and iron-plate \(1,000 in the robots' store\): bag_request pipe 20, bag_request iron-plate 10, then craft pipe-to-ground 2\./);
  assert.deepEqual(await c.say('I need pipe-to-ground for the crossing'), { again: true });
});

test('an item not in store, a smelted one and a text without an item name are accepted', async () => {
  assert.deepEqual(await checker({ 'copper-plate': 9 }).say(JUNO), {});
  assert.deepEqual(await checker({ 'iron-ore': 900 }).say('no iron plates'), {});
  assert.deepEqual(await checker({ 'iron-plate': 9 }).say('the gate is shut and the drills have no room'), {});
});

test('an advanced-crafting recipe is not advised as a hand craft', async () => {
  assert.deepEqual(await checker({ 'iron-plate': 900 }).say('I need an engine unit'), {});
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
  const tool = c.finish(reg('named'), reg('plain'), 20, 'order').get('finish_task')!;
  const call = async (status: string) => (await tool.run(c.h, { status, reason: JUNO })) as { reason: string };
  assert.equal((await call('done')).reason, 'named');
  assert.match((await call('blocked')).reason, /^not taken yet/);
  assert.equal((await call('blocked')).reason, 'plain');
});

test("board_done: a failed order is held back once, by its reason or the order's recorded need", async () => {
  const c = checker({ 'iron-plate': 9 });
  const reported: string[] = [];
  const board = {
    need: () => ({ kind: 'item', what: 'iron-plate', count: 4 }),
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

test('the advised count is over what the bag holds: bag_request fills up to it', async () => {
  const c = checker({ 'iron-plate': 1000 }, { 'iron-plate': 4 });
  assert.match((await c.say(JUNO)).refuse!, /bag_request iron-plate 54,/);
  const few = checker({ 'iron-plate': 9 }, { 'iron-plate': 4 });
  assert.match((await few.say('I need 30 iron plates')).refuse!, /bag_request iron-plate 13,/);
});

test('crafting counts in what the bag holds and asks for nothing already there', async () => {
  const c = checker({ pipe: 20, 'iron-plate': 1000 }, { 'iron-plate': 40 });
  assert.match((await c.say('I need 2 more pipes to ground')).refuse!, /: bag_request pipe 20, then craft pipe-to-ground 2\./);
});

test('finish_task is not refused in the last 2 steps of a task', async () => {
  const run = async (before: number) => {
    const c = checker({ 'iron-plate': 9 }), r = new ToolRegistry();
    for (const [name, reason] of [['finish_task', 'taken'], ['walk_to', 'walked']]) r.add({ name, description: '', input_schema: {}, run: async () => ({ ok: false, reason }) } as unknown as Tool);
    const out = c.finish(r, r, 5, 'order');
    for (let n = 0; n < before; n++) await out.get('walk_to')!.run(c.h, {}, {} as never);
    return ((await out.get('finish_task')!.run(c.h, { status: 'blocked', reason: JUNO }, {} as never)) as { reason: string }).reason;
  };
  assert.match(await run(2), /^not taken yet/); // step 3 of 5
  assert.equal(await run(3), 'taken'); // step 4
  assert.equal(await run(4), 'taken');
});

test('an item counts only as a whole mention of something missing', async () => {
  const c = () => checker({ pipe: 9, 'pipe-to-ground': 9, 'iron-plate': 9, 'processing-unit': 9 });
  const items = async (text: string) => [...((await c().say(text)).refuse ?? '').matchAll(/holds 9 ([\w-]+):/g)].map((m) => m[1]);
  assert.deepEqual(await items('I am out of pipes to ground'), ['pipe-to-ground']);
  assert.deepEqual(await items('the pipe is not connected'), []);
  assert.deepEqual(await items('no iron plates'), ['iron-plate']);
  assert.deepEqual(await items('no pipe-to-ground left'), ['pipe-to-ground']);
  assert.deepEqual(await items('the assembler lacks processing units'), ['processing-unit']);
  assert.deepEqual(await items('the pipes at 3, 4 are not yet placed'), []);
  assert.deepEqual(await items('the drill is not connected and I have no pipe'), ['pipe']);
});

test('after two refusals of one order in 10 minutes anything is taken; another order is still looked at', async () => {
  const c = checker({ pipe: 9, 'iron-plate': 9, 'processing-unit': 9 }), of = async (text: string, id: string) => c.check(c.h, text, undefined, id);
  assert.ok((await of('no pipe', 'p1')).refuse);
  c.pass(1000);
  assert.ok((await of('no iron plates', 'p1')).refuse);
  assert.deepEqual(await of('no processing units', 'p1'), { again: true });
  assert.ok((await of('no processing units', 'p2')).refuse);
  c.pass(AGAIN_MS - 1000);
  assert.ok((await of('no pipe', 'p1')).refuse, 'the first refusal is 10 minutes old');
});

/** finish_task blocked, once, over a store with these items: the refusal, or 'named' when the report goes on to the tool. */
const finished = async (store: Record<string, number>, reason: string, waits_for?: string) => {
  const c = checker(store), r = new ToolRegistry();
  r.add({ name: 'finish_task', description: '', input_schema: {}, run: async () => ({ ok: false, reason: 'named' }) } as unknown as Tool);
  const input = { status: 'blocked', reason, ...(waits_for === undefined ? {} : { waits_for }) };
  return ((await c.finish(r, r, 20, 'order').get('finish_task')!.run(c.h, input, {} as never)) as { reason: string }).reason;
};
const MENTIONED = 'the pipe is short, iron plates and drills too';
const STORE = { pipe: 9, 'iron-plate': 9, 'electric-mining-drill': 9, 'processing-unit': 9 };

test('a waits_for that is no item (a rate, a ship state, a place) leaves the store unasked', async () => {
  for (const waits of ['iron-plate production of about 600 a minute (more drills on iron)', 'pipes, 60 per minute', 'iron-plate 30/min',
    'platform Nirahiel back over vulcanus', 'clear 10,20']) {
    assert.equal(await finished(STORE, MENTIONED, waits), 'named', waits);
  }
});

test('only a real rate skips the store check: the word production or "a minute ago" does not', async () => {
  const store = { ...STORE, 'production-science-pack': 9, 'chemical-plant': 9, 'plastic-bar': 9 };
  for (const waits of ['production-science-pack 60', 'iron-plate 200 for the production line', 'chemical-plant 10 for plastic production',
    'iron-plate 50, I looked a minute ago']) {
    assert.match(await finished(store, 'stuck', waits), /^not taken yet/, waits);
  }
  assert.match(await finished(store, 'I looked a minute ago', 'iron-plate 50'), /^not taken yet/);
  for (const waits of ['plastic-bar production of about 600 a minute (more chemical plants on plastic)', 'iron-plate 600/min',
    'iron plates production', 'iron-plate, 600 per min']) {
    assert.equal(await finished(store, 'stuck', waits), 'named', waits);
  }
});

test('a waits_for item is the only one looked at, whatever the reason names', async () => {
  assert.equal(await finished(STORE, MENTIONED, '440 plastic-bar'), 'named');
  const no = await finished({ ...STORE, 'plastic-bar': 900 }, MENTIONED, 'plastic-bar 200');
  assert.match(no, /holds 900 plastic-bar: bag_request plastic-bar 200,/);
  assert.doesNotMatch(no, /pipe|iron-plate|drill/);
  assert.match(await finished({ ...STORE, 'pipe-to-ground': 4 }, 'stuck', '2 pipes to ground'), /holds 4 pipe-to-ground:/);
});

test('with waits_for empty or absent the reason says what is lacking', async () => {
  for (const waits of ['', undefined, 'none']) assert.match(await finished(STORE, 'no iron plates', waits), /^not taken yet: .*9 iron-plate/, String(waits));
});
