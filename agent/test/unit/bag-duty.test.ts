// Robots keep the bag: the set that comes by itself, what is lent for a job and goes back, tools that let robots bring what they lack, and
// the board line about what the network never has.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Bag, Want } from '../../../rig/src/routines/bag-request.ts';
import { BAG_SET, bagDuty, dueRequests, KEEP_FREE, LACK_TICKS, LOAN_TICKS, mallMakes, neverHad, noteAsked, noteLacks, PER_TURN, robotsBring } from '../../src/bag-duty.ts';
import { bagTool } from '../../src/bag-tool.ts';
import { Board } from '../../src/board.ts';
import { CARRY_REST_MS, mallItems, mallKey } from '../../src/carry.ts';
import { ToolRegistry, validateInput, type Tool, type ToolResult } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const NAMES = BAG_SET.map((w) => w.item);
const slotsOf = (l: Want[]) => l.map((w, i) => ({ slot: i + 1, name: w.item, min: w.min, ...(w.max === null ? {} : { max: w.max }), plain: true }));
const bagOf = (reqs: readonly Want[] = [], o: Partial<Bag> = {}): Bag => ({
  unlocked: true, on: true, open: false, sections: [{ on: true, manual: true, slots: slotsOf([...reqs]) }], bag: {}, trash: {}, free: 90, locked: [], stack: Object.fromEntries(NAMES.map((n) => [n, 50])),
  net: { free: 5, all: 10, has: Object.fromEntries(NAMES.map((n) => [n, 1000])) }, ...o,
});
const none = new Set<string>();

test('the set holds nothing that is worn, shot or put into a machine, and the most is over the least', () => {
  for (const w of BAG_SET) {
    assert.doesNotMatch(w.item, /armor|armour|gun|rifle|launcher|magazine|shell|rocket|grenade|module|shield|battery/);
    assert.ok(w.max! > w.min, w.item);
  }
});

test('a bare bag gets the whole set; what stands, is locked or was ended by the agent is left', () => {
  const m = new Memory();
  assert.deepEqual(dueRequests(bagOf(), m, none, 0).map((w) => w.item), NAMES);
  noteAsked(m, 'pipe', false);
  const own = { item: 'inserter', min: 5, max: null };
  assert.deepEqual(dueRequests(bagOf([own], { locked: ['requester-chest'] }), m, none, 0).map((w) => w.item), NAMES.filter((i) => !['pipe', 'inserter', 'requester-chest'].includes(i)));
  noteAsked(m, 'pipe', true);
  assert.ok(dueRequests(bagOf(), m, none, 0).some((w) => w.item === 'pipe'));
});

test('KEEP_FREE slots stay free: at the boundary one item more or none', () => {
  assert.deepEqual(dueRequests(bagOf([], { free: KEEP_FREE }), new Memory(), none, 0), []);
  assert.deepEqual(dueRequests(bagOf([], { free: KEEP_FREE + 1 }), new Memory(), none, 0).map((w) => w.item), ['medium-electric-pole']);
  assert.ok(dueRequests(bagOf([], { free: KEEP_FREE, bag: { inserter: 20 } }), new Memory(), none, 0).some((w) => w.item === 'inserter'), 'what the bag holds takes no slot');
});

test('an item the order names has no limit while it does, and gets it back afterwards', () => {
  const m = new Memory(), pipes = BAG_SET.find((w) => w.item === 'pipe')!;
  assert.deepEqual(dueRequests(bagOf(BAG_SET), m, new Set(['pipe']), 0), [{ item: 'pipe', min: 20, max: null }]);
  m.remember('bag', 'loan:pipe', { was: { min: 20, max: 100 }, until: 1000 }, { tick: 0, wall: 0 });
  const lifted = BAG_SET.map((w) => (w === pipes ? { ...w, max: null } : w));
  assert.deepEqual(dueRequests(bagOf(lifted), m, none, 999), []);
  assert.deepEqual(dueRequests(bagOf(lifted), m, new Set(['pipe']), 1000), [], 'still named: longer');
  assert.deepEqual(dueRequests(bagOf(lifted), m, none, 1000), []);
  assert.deepEqual(dueRequests(bagOf(lifted), m, none, 1000 + LOAN_TICKS), [pipes]);
});

/** The duty over a bag whose requests the fake sets. */
const duty = (o: { reqs?: Want[]; bag?: Partial<Bag>; orders?: string[]; fail?: string[]; opened?: string; trouble?: boolean } = {}) => {
  const memory = new Memory(), s = { reqs: [...(o.reqs ?? [])], on: o.bag?.on ?? true, tick: 1000, calls: [] as string[][], lacks: [] as string[][] };
  const step = bagDuty({
    hands: { self: async () => ({ opened: o.opened ?? 'none', cursor: null }) } as never, memory, tick: async () => s.tick, trouble: () => !!o.trouble,
    orders: async () => o.orders ?? [], lacks: async (l) => { s.lacks.push(l); },
    read: async () => bagOf(s.reqs, { ...o.bag, on: s.on }),
    request: async (_h, want) => {
      s.calls.push(want.map((w) => w.item)); s.on = true;
      const ok = want.filter((w) => !o.fail?.includes(w.item));
      for (const w of ok) { s.reqs = s.reqs.filter((r) => r.item !== w.item); if (w.min || w.max !== null) s.reqs.push(w); }
      return { ok: ok.length === want.length, set: ok.map((w) => w.item), ...(ok.length < want.length ? { reason: 'x' } : {}) };
    },
  });
  return { s, step, memory };
};

test('the duty sets a few in each turn until the set stands, tells the model once, and then does nothing', async () => {
  const d = duty(), said: string[] = [];
  for (let i = 0; i < 8; i++) { const r = await d.step(); if (r && !r.quiet) said.push(r.line); }
  assert.equal(d.s.calls.length, Math.ceil(BAG_SET.length / PER_TURN));
  assert.ok(d.s.calls.every((c) => c.length <= PER_TURN));
  assert.deepEqual(d.s.reqs, [...BAG_SET]);
  assert.equal(said.length, 1);
});

test('outside a network, without robots, without the research, in trouble or with a window open it touches nothing', async () => {
  for (const o of [{ bag: { net: undefined } }, { bag: { net: { free: 0, all: 0, has: {} } } }, { bag: { unlocked: false } }, { trouble: true }, { opened: 'entity' }]) {
    const d = duty(o as never);
    assert.equal(await d.step(), undefined);
    assert.deepEqual(d.s.calls, []);
  }
});

test('after a death the switch is off while the requests stand: it goes on again', async () => {
  const d = duty({ reqs: [...BAG_SET], bag: { on: false } });
  assert.equal((await d.step())?.quiet, true);
  assert.deepEqual([d.s.calls, d.s.on], [[[]], true]);
  assert.equal(await d.step(), undefined);
});

test('an item that cannot be set rests and holds up none of the others', async () => {
  const d = duty({ fail: ['medium-electric-pole'] });
  for (let i = 0; i < 8; i++) await d.step();
  assert.deepEqual(d.s.reqs.map((r) => r.item), NAMES.slice(1));
  assert.equal(d.s.calls.flat().filter((i) => i === 'medium-electric-pole').length, 1);
});

test('what the network never has goes to the board after LACK_TICKS, once; what it had once does not', async () => {
  const d = duty({ reqs: [...BAG_SET], bag: { net: { free: 1, all: 1, has: { ...Object.fromEntries(NAMES.map((n) => [n, 9])), pipe: 0 } } } });
  await d.step(); d.s.tick += LACK_TICKS - 1; await d.step();
  assert.deepEqual(d.s.lacks, []);
  d.s.tick += 1; await d.step(); await d.step();
  assert.deepEqual(d.s.lacks, [['pipe']]);
  noteLacks(d.memory, bagOf(), ['pipe'], d.s.tick);
  assert.deepEqual(neverHad(d.memory, d.s.tick), []);
});

test('what a tool lacked once is looked for again: the board hears of it only while the network still has none; plates are no mall job', async () => {
  const has: Record<string, number> = Object.fromEntries(NAMES.map((n) => [n, 9])), d = duty({ reqs: [...BAG_SET], bag: { net: { free: 1, all: 1, has } } });
  noteLacks(d.memory, bagOf([], { net: { free: 1, all: 1, has: {} } }), ['pipe', 'laser-turret', 'iron-plate'], d.s.tick);
  d.s.tick += LACK_TICKS; await d.step();
  assert.deepEqual(d.s.lacks, [['laser-turret']], 'pipes and plates are there by now');
  assert.deepEqual(['medium-electric-pole', 'electronic-circuit', 'iron-plate', 'wood', 'processing-unit'].map((i) => mallMakes(i)), [true, true, false, false, false]);
});

/** A tool that fails, in front of a network that holds what is lacking. */
const failing = (r: ToolResult, name = 'craft'): Tool => ({ name, description: 'x'.repeat(41), input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, run: async () => r }) as Tool;
const wrapped = (r: ToolResult, b: Bag, name?: string) => {
  const f = fakeHands();
  (f.hands as any).name = 'a1';
  (f.hands as any).bridge = { raw: async (q: { code?: string }) => ({ ok: true, result: JSON.stringify(q.code?.includes('character_trash') ? b : {}) }) };
  return { f, tool: robotsBring(new ToolRegistry().add(failing(r, name))).get(name ?? 'craft')! };
};
const MISSING = { ok: false as const, reason: 'missing medium-electric-pole: have 0, need 3', missing: { 'medium-electric-pole': 3 } };

test('a dry run or many pieces: the answer says how to ask; none in the network: the answer stays and it is noted', async () => {
  const a = wrapped(MISSING, bagOf());
  assert.match(String((await a.tool.run(a.f.hands, { dry_run: true })).reason), /need 3\. Robots bring 3 medium-electric-pole: bag_request medium-electric-pole 3$/);
  const b = wrapped({ ok: true, missing: { pipe: 500 } }, bagOf());
  assert.match(String((await b.tool.run(b.f.hands, {})).by_robots), /bag_request pipe 500/);
  const c = wrapped(MISSING, bagOf([], { net: { free: 1, all: 1, has: { 'medium-electric-pole': 0 } } }));
  assert.deepEqual(await c.tool.run(c.f.hands, {}), MISSING);
  assert.deepEqual(c.f.memory.keys('baglack'), ['medium-electric-pole']);
  const d = wrapped(MISSING, bagOf([], { net: undefined }));
  assert.deepEqual(await d.tool.run(d.f.hands, {}), MISSING);
  assert.deepEqual(d.f.memory.keys('baglack'), []);
});

test('bag_request: loose numbers reach the routine; no number, or a most under the least, changes nothing', async () => {
  const got: Want[][] = [], f = fakeHands();
  const t = bagTool((async (_h: unknown, w: Want[]) => { got.push(w); return { ok: true }; }) as never);
  assert.equal(validateInput(t.input_schema, { item: 'pipe', count: '20', most: '' }), null);
  await t.run(f.hands, { item: ' pipe ', count: '20', most: 50 });
  await t.run(f.hands, { item: 'pipe', count: 20, most: 0 });
  await t.run(f.hands, { item: '', count: '', most: '' });
  await t.run(f.hands, { item: 'pipe', count: 0, most: 0 });
  assert.deepEqual(got, [[{ item: 'pipe', min: 20, max: 50 }], [{ item: 'pipe', min: 20, max: null }], [], [{ item: 'pipe', min: 0, max: null }]]);
  assert.deepEqual(f.memory.keys('bag'), ['ended:pipe'], 'the set does not bring it back');
  for (const bad of [{ count: '', most: 0 }, { count: 5, most: 'x' }, { count: 5, most: 4 }]) assert.equal((await t.run(f.hands, { item: 'pipe', ...bad })).ok, false);
  assert.equal((await t.run(f.hands, { item: 'pipe', count: 5, most: 5 })).ok, true);
  assert.equal(got.length, 5);
});

test('the mall line: one for the team, new items join it while nobody has it, its items rest after its end', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mall-')), clock = { t: 1e9 }, board = new Board(dir, { now: () => clock.t });
  const lines = async () => (await board.allTasks('lead')).map((t) => `${t.state} ${t.goal.split('. ')[0]}`);
  try {
    await board.mallLacks('a1', ['pipe']);
    await board.mallLacks('a2', ['pipe']);
    await board.mallLacks('a2', ['inserter', 'pipe']);
    assert.deepEqual(await lines(), ['open The mall lacks: pipe, inserter']);
    const job = await board.carryJob('a1', true);
    assert.match(job!.goal, /mall_cell/);
    await board.mallLacks('a2', ['steel-chest']);
    assert.equal((await lines()).length, 1, 'somebody builds: the next line has it');
    await board.complete(job!.id, 'a1', 'done', 'built');
    await board.mallLacks('a2', ['pipe', 'steel-chest']);
    assert.deepEqual(await lines(), ['done The mall lacks: pipe, inserter', 'open The mall lacks: steel-chest']);
    await board.complete((await board.carryJob('a1', true))!.id, 'a1', 'failed', 'no steel');
    clock.t += CARRY_REST_MS - 1; await board.mallLacks('a2', ['steel-chest']);
    assert.equal((await lines()).length, 2);
    clock.t += 1; await board.mallLacks('a2', ['steel-chest']);
    assert.equal((await lines()).at(-1), 'open The mall lacks: steel-chest');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.deepEqual([mallItems(mallKey(['a', 'b'])), mallItems('coal>lab@1,2')], [['a', 'b'], []]);
});
