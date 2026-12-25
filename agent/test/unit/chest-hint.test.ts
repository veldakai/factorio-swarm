// Unit: a craft or a build that fails for want of goods names the chests that held them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { chestsHolding, HINT_MS, lackingIn, namesChests } from '../../src/chest-hint.ts';
import { ownChests, teamChests, type Chest } from '../../src/chests.ts';
import { evaluate } from '../../src/goals.ts';
import { calls } from '../../src/model.ts';
import { executeRun } from '../../src/run.ts';
import { defaultTools, ToolRegistry } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const MIN = 3600, NOW = 100 * MIN;
const self = async () => ({ position: { x: 70, y: 110 }, tick: NOW, inventory: [], crafting: [] });
const chest = (m: Memory, name: string, x: number, y: number, items: Record<string, number>, minAgo: number) =>
  m.remember('at', `${name}@${x},${y}`, { name, type: 'container', position: { x, y }, contents: Object.entries(items).map(([n, count]) => ({ name: n, count })) }, { tick: NOW - minAgo * MIN, wall: 0 });
/** The failed craft of 06:32:39 (runtime/traces/20261224-050845/mira.jsonl line 421). */
const SILO = { ok: false, reason: 'missing ingredients', why: 'missing for 1 rocket silo: 200 processing unit (have 0, need 200; made in a furnace, not by hand), 200 electric engine unit (have 0, need 200; made in a furnace, not by hand)', missing: { 'processing-unit': 200, 'electric-engine-unit': 200 } };
/** What the chests held after 05:18 (the answers of insert_into, runtime/traces/20261224-032727/mira.model.jsonl), and one with other goods. */
const mirasChests = (m: Memory) => {
  chest(m, 'steel-chest', 59.5, 123.5, { 'steel-plate': 4339, 'processing-unit': 100, 'electric-engine-unit': 50 }, 75);
  chest(m, 'iron-chest', 55.5, 123.5, { 'iron-plate': 1282, 'processing-unit': 100, 'electric-engine-unit': 50 }, 75);
  chest(m, 'iron-chest', 50.5, 126.5, { 'processing-unit': 50, 'electric-engine-unit': 141 }, 74);
  chest(m, 'iron-chest', 71.5, 110.5, { 'copper-ore': 600 }, 1);
  m.invalidate('at'); // she built and moved things since
};

test('mira, 06:32: rocket-silo fails with have 0 while three chests of hers hold the parts: the failure names them', async () => {
  const f = fakeHands({ self, craft: async () => SILO });
  mirasChests(f.memory);
  const r = await namesChests(defaultTools()).get('craft')!.run(f.hands, { recipe: 'rocket-silo', count: 1 }) as { ok: boolean; reason: string };
  assert.equal(r.ok, false);
  assert.match(r.reason, /^missing for 1 rocket silo: .*\. In chests: iron-chest at 50\.5, 126\.5: 50 processing-unit and 141 electric-engine-unit \(seen 74 min ago\); /);
  assert.match(r.reason, /steel-chest at 59\.5, 123\.5: 100 processing-unit and 50 electric-engine-unit \(seen 75 min ago\)/);
  assert.match(r.reason, /iron-chest at 55\.5, 123\.5: 100 processing-unit and 50 electric-engine-unit \(seen 75 min ago\)\. Fetch it with take_from$/);
  assert.doesNotMatch(r.reason, /copper-ore|steel-plate|iron-plate/, 'only what is missing');
});

test('a repair without packs lacks packs', () => {
  assert.deepEqual(lackingIn({}, { ok: false, reason: 'no repair pack and none can be crafted', missing: 'no copper plate' }), { 'repair-pack': 5 });
  assert.deepEqual(lackingIn({}, { ok: false, reason: 'no repair pack, and the bag has no free slot' }), {});
});

test('at most three chests, none beyond what is needed, the nearer of two alike, no supply of a machine', () => {
  const c = (x: number, items: Record<string, number>, feeds = false): Chest => ({ name: 'iron-chest', x, y: 0, items, tick: NOW, ...(feeds ? { feeds: true as const } : {}) });
  const at = (list: Chest[], lacking: Record<string, number>) => [...chestsHolding(list, lacking, { x: 0, y: 0 }, NOW).matchAll(/at (\d+), 0/g)].map((m) => Number(m[1]));
  assert.deepEqual(at([c(9, { pipe: 5 }), c(5, { pipe: 5 }), c(7, { pipe: 5 }), c(3, { pipe: 5 })], { pipe: 100 }), [3, 5, 7]);
  assert.deepEqual(at([c(9, { pipe: 100 }), c(5, { pipe: 5 })], { pipe: 100 }), [9]);
  assert.deepEqual(at([c(1, { pipe: 100 }, true), c(5, { wood: 5 })], { pipe: 100 }), []);
  assert.deepEqual(at([c(9, { pipe: 100 }), c(5, { stone: 1 })], { pipe: 100, stone: 50 }), [9, 5], 'each thing that is missing gets its chest');
});

test('a teammate\'s chest is named only from the team\'s record; a newer look at the same chest wins', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chest-hint-'));
  try {
    const board = new Board(dir), juno = new Memory(), f = fakeHands({ self, craft: async () => SILO });
    chest(juno, 'iron-chest', 10.5, 10.5, { 'processing-unit': 200 }, 40);
    chest(f.memory, 'iron-chest', 20.5, 10.5, { 'electric-engine-unit': 200 }, 60);
    const say = async () => ((await namesChests(defaultTools(), { board, agent: 'mira' }).get('craft')!.run(f.hands, { recipe: 'rocket-silo', count: 1 })) as { reason: string }).reason;
    assert.doesNotMatch(await say(), /10\.5, 10\.5/);
    await teamChests(board, 'juno', juno, NOW);
    assert.match(await say(), /iron-chest at 10\.5, 10\.5: 200 processing-unit \(seen 40 min ago\)/);
    chest(juno, 'iron-chest', 20.5, 10.5, {}, 5);
    await teamChests(board, 'juno', juno, NOW);
    assert.doesNotMatch(await say(), /20\.5, 10\.5/, 'juno saw it empty since');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('what an answer says is lacking', () => {
  assert.deepEqual(lackingIn({}, { ok: true, dry_run: true, missing: { pipe: 3, wood: 0 } }), { pipe: 3 });
  assert.deepEqual(lackingIn({}, { ok: true, short_of: { pipe: 3 } }), { pipe: 3 });
  assert.deepEqual(lackingIn({}, { ok: false, reason: 'x', missing: { item: 'fast-inserter', need: 9, have: 2 } }), { 'fast-inserter': 7 });
  assert.deepEqual(lackingIn({ item: 'lab' }, { ok: false, reason: 'not in inventory' }), { lab: 1 });
  assert.deepEqual(lackingIn({ item: 'lab' }, { ok: false, reason: 'not in inventory yet: it is still being crafted' }), {});
  assert.deepEqual(lackingIn({}, { ok: false, reason: 'missing transport-belt: have 3, need 10' }), { 'transport-belt': 7 });
  assert.deepEqual(lackingIn({ item: 'lab' }, { ok: true }), {});
});

test('a dry run that lacks parts says it beside its answer; a look that fails leaves the answer as it was', async () => {
  const plan = { ok: true, dry_run: true, missing: { pipe: 3 } }, reg = () => namesChests(new ToolRegistry().add({ name: 'route_pipe', description: '', input_schema: { type: 'object' } as never, effect: 'act', run: async () => plan } as never));
  const f = fakeHands({ self });
  assert.deepEqual(await reg().get('route_pipe')!.run(f.hands, {}), plan, 'no chest is known');
  chest(f.memory, 'iron-chest', 1.5, 1.5, { pipe: 9 }, 2);
  assert.deepEqual(await reg().get('route_pipe')!.run(f.hands, {}), { ...plan, in_chests: 'iron-chest at 1.5, 1.5: 9 pipe (seen 2 min ago)' });
  const dead = fakeHands({ self: async () => { throw new Error('no character'); } });
  assert.deepEqual(await reg().get('route_pipe')!.run(dead.hands, {}), plan);
});

test('a whole run: the model reads the chests in the answer of the failed craft', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chest-hint-run-')), sent: any[] = [], memory = new Memory(), ctl = new AbortController();
  const stop = setTimeout(() => ctl.abort(), 30_000);
  try {
    mirasChests(memory);
    const f = fakeHands({ self, craft: async () => SILO });
    (f.hands.looks as any).memory = memory;
    const model = { id: 'claude-sonnet-5-5', call: async (req: any) => {
      sent.push(JSON.stringify(req.messages));
      const r = sent.length === 1 ? calls([['craft', { recipe: 'rocket-silo', count: 1 }]]) : calls([['finish_task', { status: 'blocked', reason: 'x' }]]);
      return { ...r, content: r.content.map((b) => ({ ...b, id: `call${sent.length}` })), model: 'claude-sonnet-5-5' };
    } } as never;
    await executeRun({ agent: 'mira', goal: 'craft a silo', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 5 } as any, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal,
      connect: async () => ({ hands: f.hands, close: () => {}, memory, tick: async () => NOW }) } as any);
    assert.match(sent[1], /In chests: iron-chest at 50\.5, 126\.5: 50 processing-unit and 141 electric-engine-unit/);
  } finally { clearTimeout(stop); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('300 chests: the one with 900 pipes is named, also when it is the oldest look and not on the board', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chest-hint-'));
  try {
    const f = fakeHands({ self, craft: async () => ({ ok: false, reason: 'missing ingredients', missing: { pipe: 500 } }) });
    chest(f.memory, 'steel-chest', 900.5, 0.5, { pipe: 900 }, 90);
    for (let i = 0; i < 299; i++) chest(f.memory, 'iron-chest', i + 0.5, 50.5, i < 3 ? { pipe: 1 } : { stone: 5 }, 80 - i / 10);
    for (const team of [undefined, { board: new Board(dir), agent: 'mira' }]) {
      const r = await namesChests(defaultTools(), team).get('craft')!.run(f.hands, { recipe: 'pump', count: 1 }) as { reason: string };
      assert.match(r.reason, /In chests: steel-chest at 900\.5, 0\.5: 900 pipe \(seen 90 min ago\)\. Fetch/);
    }
    // a teammate's old look on the board, which the 299 newer ones push out
    const board = new Board(path.join(dir, 'other')), juno = new Memory();
    chest(juno, 'steel-chest', 800.5, 0.5, { pipe: 901 }, 95);
    await teamChests(board, 'juno', juno, NOW);
    f.memory.forget('at', 'steel-chest@900.5,0.5');
    const r = await namesChests(defaultTools(), { board, agent: 'mira' }).get('craft')!.run(f.hands, { recipe: 'pump', count: 1 }) as { reason: string };
    assert.match(r.reason, /steel-chest at 800\.5, 0\.5: 901 pipe/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the board fails, hangs or the call was stopped: the own looks are named, within the time of the hint', async () => {
  const f = fakeHands({ self, craft: async () => SILO });
  mirasChests(f.memory);
  let asked = 0;
  const go = async (chests: () => Promise<Chest[]>, signal = new AbortController().signal) => {
    const t0 = performance.now(), r = await namesChests(defaultTools(), { board: { chests: () => { asked++; return chests(); } } as unknown as Board, agent: 'mira' }).get('craft')!.run(f.hands, { recipe: 'rocket-silo', count: 1 }, { signal }) as { reason: string };
    assert.match(r.reason, /In chests: iron-chest at 50\.5, 126\.5/);
    return performance.now() - t0;
  };
  await go(async () => { throw new Error('the board is locked'); });
  assert.equal(asked, 1);
  assert.ok(await go(() => new Promise(() => {})) < HINT_MS + 1000, 'a locked board is not waited for');
  assert.equal(asked, 2);
  await go(() => new Promise(() => {}), AbortSignal.abort());
  assert.equal(asked, 2, 'a stopped call does not ask the board');
  assert.equal(HINT_MS, 300);
});

test('a chest is remembered with what take_from and insert_into left in it, also when no look follows or the call was stopped', async () => {
  const go = async (tool: string, input: object, out: object) => {
    const f = fakeHands({ self, takeFrom: async () => out, insertInto: async () => out }, { at: async () => ({ ok: false, reason: 'nothing there' }) });
    chest(f.memory, 'iron-chest', 71.5, 110.5, { pipe: 50, wood: 2 }, 20);
    await defaultTools().get(tool)!.run(f.hands, { name: 'iron-chest', x: 71.5, y: 110.5, ...input });
    return ownChests(f.memory, true).map((c) => [c.items, c.tick]);
  };
  const SEEN = NOW - 20 * MIN; // the age stays that of the last real look
  assert.deepEqual(await go('take_from', { count: 0 }, { ok: true, taken: { pipe: 50, wood: 2 } }), [[{}, SEEN]]);
  assert.deepEqual(await go('take_from', { item: 'pipe', count: 0 }, { ok: false, reason: 'stopped; took 30 pipe before that', interrupted: 'chat', taken: { pipe: 30 } }), [[{ pipe: 20, wood: 2 }, SEEN]]);
  assert.deepEqual(await go('insert_into', { item: 'stone', count: 7 }, { ok: true, moved: 7, requested: 7 }), [[{ pipe: 50, wood: 2, stone: 7 }, SEEN]]);
  assert.deepEqual(await go('take_from', { item: 'pipe', count: 0 }, { ok: false, reason: 'out of reach' }), [[{ pipe: 50, wood: 2 }, SEEN]], 'nothing moved');
});

test('one plate put into a chest last seen 200 hours ago is no look at it: the goal is not met by its 4000 plates; the board hears the new count of a fresher one', async () => {
  const TICK = 300 * 60 * MIN, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chest-hint-'));
  try {
    const put = async (minAgo: number, stale = false) => {
      const board = new Board(fs.mkdtempSync(path.join(dir, 'b-'))), f = fakeHands({ self: async () => ({ ...await self(), tick: TICK }), insertInto: async () => ({ ok: true, moved: 1, requested: 1 }) }, { at: async () => ({ ok: false, reason: 'nothing there' }) });
      f.memory.remember('at', 'c', { name: 'steel-chest', type: 'container', position: { x: 1.5, y: 1.5 }, contents: [{ name: 'iron-plate', count: 4000 }] }, { tick: TICK - minAgo * MIN, wall: 5 });
      await teamChests(board, 'mira', f.memory, TICK);
      if (stale) f.memory.invalidate('at');
      await defaultTools().get('insert_into')!.run(f.hands, { name: 'steel-chest', x: 1.5, y: 1.5, item: 'iron-plate', count: 1 });
      const goal = { name: 'c', version: 1, text: 't', profile: {}, goals: [{ id: 'r', title: 'r', kind: 'task' as const, check: { kind: 'rate' as const, item: 'iron-plate', perMinute: 30, windowMinutes: 10 } }] };
      const own = f.memory.recall<{ contents: { count: number }[] }>('at', 'c', { tick: TICK, wall: 0 })!;
      return { held: own.value.contents[0]!.count, wall: own.wall, stale: own.invalid, goal: evaluate(goal, { memory: f.memory, events: [], tick: TICK }).get('r')!.status, board: (await teamChests(board, 'mira', f.memory, TICK))[0]!.items['iron-plate'] };
    };
    assert.deepEqual(await put(200 * 60), { held: 4001, wall: 5, stale: false, goal: 'unknown', board: 4001 });
    assert.deepEqual(await put(20), { held: 4001, wall: 5, stale: false, goal: 'done', board: 4001 });
    assert.deepEqual(await put(20, true), { held: 4001, wall: 5, stale: true, goal: 'unknown', board: 4000 }, 'a look marked stale stays so');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
