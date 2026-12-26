// Robots keep the bag: the set that comes by itself, what is lent for a job and goes back, tools that let robots bring what they lack, and
// the board line about what the network never has.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Bag, Want } from '../../../rig/src/routines/bag-request.ts';
import { ASK_ABOVE, askOnce, BAG_SET, bagDuty, dueRequests, JOB_TICKS, KEEP_FREE, LACK_TICKS, mallMakes, neverHad, noteAsked, noteLacks, PER_TURN, REST_BELOW, robotsBring } from '../../src/bag-duty.ts';
import { bagTool } from '../../src/bag-tool.ts';
import { Board } from '../../src/board.ts';
import { mallItems, mallKey } from '../../src/carry.ts';
import { MAX_OPEN, BACK_MS, PROVE_MS } from '../../src/projects.ts';
import { ToolRegistry, validateInput, type Tool, type ToolResult } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const NAMES = BAG_SET.map((w) => w.item);
const slotsOf = (l: Want[]) => l.map((w, i) => ({ slot: i + 1, name: w.item, min: w.min, ...(w.max === null ? {} : { max: w.max }), plain: true }));
const bagOf = (reqs: readonly Want[] = [], o: Partial<Bag> = {}): Bag => ({
  unlocked: true, on: true, open: false, sections: [{ on: true, manual: true, slots: slotsOf([...reqs]) }], bag: {}, trash: {}, free: 90, locked: [], stack: Object.fromEntries(NAMES.map((n) => [n, 50])),
  net: { id: 1, free: 5, all: 10, has: Object.fromEntries(NAMES.map((n) => [n, 1000])) }, ...o,
});

test('the set holds nothing that is worn, shot or put into a machine, and robots never take any of it away', () => {
  for (const w of BAG_SET) {
    assert.doesNotMatch(w.item, /armor|armour|gun|rifle|launcher|magazine|shell|rocket|grenade|module|shield|battery/);
    assert.equal(w.max, null, w.item);
  }
});

test('a bare bag gets the whole set; what stands, is locked or was ended by the agent is left', () => {
  const m = new Memory();
  assert.deepEqual(dueRequests(bagOf(), m, 0).map((w) => w.item), NAMES);
  noteAsked(m, 'pipe', false);
  const own = { item: 'inserter', min: 5, max: null };
  assert.deepEqual(dueRequests(bagOf([own], { locked: ['requester-chest'] }), m, 0).map((w) => w.item), NAMES.filter((i) => !['pipe', 'inserter', 'requester-chest'].includes(i)));
  assert.ok(dueRequests(bagOf(), new Memory(), 0).some((w) => w.item === 'pipe'));
});

test('KEEP_FREE slots stay free: at the boundary one item more or none', () => {
  assert.deepEqual(dueRequests(bagOf([], { free: KEEP_FREE }), new Memory(), 0), []);
  assert.deepEqual(dueRequests(bagOf([], { free: KEEP_FREE + 1 }), new Memory(), 0).map((w) => w.item), ['medium-electric-pole']);
  assert.ok(dueRequests(bagOf([], { free: KEEP_FREE, bag: { inserter: 5 } }), new Memory(), 0).some((w) => w.item === 'inserter'), 'what the bag holds takes no slot');
});

/** The network holds n of everything. */
const holding = (n: (w: Want) => number, o: Partial<Bag> = {}): Partial<Bag> => ({ net: { id: 1, free: 5, all: 10, has: Object.fromEntries(BAG_SET.map((w) => [w.item, n(w)])) }, ...o });
const cleared = BAG_SET.map((w) => ({ ...w, min: 0 }));

test('the set asks only of plenty: from five times the least on, rests below, and asks again above eight times', () => {
  const m = new Memory(), due = (reqs: readonly Want[], n: (w: Want) => number) => dueRequests(bagOf(reqs, holding(n)), m, 0);
  assert.deepEqual(due([], (w) => REST_BELOW * w.min), [...BAG_SET]);
  assert.deepEqual(due([], (w) => REST_BELOW * w.min - 1), []);
  assert.deepEqual(due(BAG_SET, (w) => REST_BELOW * w.min), []);
  assert.deepEqual(due(BAG_SET, (w) => REST_BELOW * w.min - 1), cleared);
  for (const i of NAMES) m.remember('bag', `rest:${i}`, true, { tick: 0, wall: 0 });
  assert.deepEqual(due([], (w) => ASK_ABOVE * w.min), [], 'no flapping in between');
  assert.deepEqual(due([], (w) => ASK_ABOVE * w.min + 1), [...BAG_SET]);
});

test('an item that rested is noted by the duty, kept over a restart, and forgotten once it is asked for again', async () => {
  const has = Object.fromEntries(BAG_SET.map((w) => [w.item, 1000])), d = duty({ reqs: [...BAG_SET], bag: { net: { id: 1, free: 1, all: 1, has } } });
  const steps = async () => { await d.step(); await d.step(); return d.s.reqs.some((r) => r.item === 'pipe'); };
  has.pipe = 49; assert.equal(await steps(), false);
  assert.deepEqual(d.memory.keys('bag'), ['rest:pipe']);
  has.pipe = 80; assert.equal(await steps(), false);
  has.pipe = 81; assert.equal(await steps(), true);
  assert.ok(!d.memory.keys('bag').includes('rest:pipe'));
});

test('while a rocket is loaded for a ship, or fewer than half of the robots are free, the set asks for nothing; then what the bag lacks rests', () => {
  const at = (reqs: readonly Want[], net: Partial<Bag['net']>, bag = {}) => dueRequests(bagOf(reqs, { bag, net: { ...bagOf().net!, ...net } }), new Memory(), 0);
  assert.deepEqual(at([], { loads: 'mike' }), []);
  assert.deepEqual(at([], { free: 4, all: 10 }), []);
  assert.equal(at([], { free: 5, all: 10 }).length, BAG_SET.length);
  assert.deepEqual(at(BAG_SET, { free: 4, all: 10 }), [], 'what stands stays');
  assert.deepEqual(at(BAG_SET, { loads: 'mike' }, { pipe: 10, inserter: 4 }), cleared.filter((w) => w.item !== 'pipe'), 'what the bag has costs no robot');
});

test('what the agent asked for itself is not bound by the stock or a rocket, nor changed', () => {
  const m = new Memory(), own = { item: 'pipe', min: 10, max: null };
  noteAsked(m, 'pipe', true);
  assert.ok(!dueRequests(bagOf([own], { net: { id: 1, free: 0, all: 9, has: {}, loads: 'mike' } }), m, 0).some((w) => w.item === 'pipe'));
});

test('a request raised for a job goes back once the bag has it, or after JOB_TICKS', () => {
  const due = (was: Omit<Want, 'item'> | null, have: number, tick = 0) => {
    const m = new Memory();
    m.remember('bag', 'job:pipe', { was, until: JOB_TICKS }, { tick: 0, wall: 0 });
    return dueRequests(bagOf(BAG_SET.map((w) => (w.item === 'pipe' ? { ...w, min: 30 } : w)), { bag: { pipe: have } }), m, tick);
  };
  assert.deepEqual(due({ min: 10, max: null }, 29), []);
  assert.deepEqual(due({ min: 10, max: null }, 30), [{ item: 'pipe', min: 10, max: null }]);
  assert.deepEqual(due(null, 30), [{ item: 'pipe', min: 0, max: null }]);
  assert.deepEqual(due(null, 2, JOB_TICKS - 1), []);
  assert.deepEqual(due(null, 2, JOB_TICKS), [{ item: 'pipe', min: 0, max: null }]);
});

/** The duty over a bag whose requests the fake sets. */
const duty = (o: { reqs?: Want[]; bag?: Partial<Bag>; fail?: string[]; opened?: string; trouble?: boolean } = {}) => {
  const memory = new Memory(), s = { reqs: [...(o.reqs ?? [])], on: o.bag?.on ?? true, tick: 1000, calls: [] as string[][], lacks: [] as string[][] };
  const step = bagDuty({
    hands: { self: async () => ({ opened: o.opened ?? 'none', cursor: null }) } as never, memory, tick: async () => s.tick, trouble: () => !!o.trouble,
    lacks: async (l) => { s.lacks.push(l); },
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
  for (const o of [{ bag: { net: undefined } }, { bag: { net: { id: 1, free: 0, all: 0, has: {} } } }, { bag: { unlocked: false } }, { trouble: true }, { opened: 'entity' }]) {
    const d = duty(o as never);
    assert.equal(await d.step(), undefined);
    assert.deepEqual(d.s.calls, []);
  }
});

test('who only passes through a network changes nothing: the set waits for the second look at the same one', async () => {
  const net = { id: 1, free: 1, all: 1, has: {} as Record<string, number> }, d = duty({ reqs: [...BAG_SET], bag: { net } });
  await d.step(); net.id = 2; await d.step(); net.id = 1; await d.step();
  assert.deepEqual([d.s.calls, d.memory.keys('baglack')], [[], []]);
  await d.step();
  assert.equal(d.s.calls.length, 1);
});

test('after a death the switch is off while the requests stand: it goes on again', async () => {
  const d = duty({ reqs: [...BAG_SET], bag: { on: false } });
  assert.equal((await d.step())?.quiet, true);
  assert.deepEqual([d.s.calls, d.s.on], [[[]], true]);
  assert.equal(await d.step(), undefined);
});

test('the switch stays off while the robots load a rocket, unless the agent asked for something itself', async () => {
  const d = duty({ reqs: [...BAG_SET], bag: { on: false, net: { ...bagOf().net!, loads: 'mike' } } });
  await d.step(); await d.step();
  assert.deepEqual([d.s.calls, d.s.on], [[], false]);
  noteAsked(d.memory, 'pipe', true);
  await d.step();
  assert.equal(d.s.on, true);
});

test('an item that cannot be set rests and holds up none of the others', async () => {
  const d = duty({ fail: ['medium-electric-pole'] });
  for (let i = 0; i < 8; i++) await d.step();
  assert.deepEqual(d.s.reqs.map((r) => r.item), NAMES.slice(1));
  assert.equal(d.s.calls.flat().filter((i) => i === 'medium-electric-pole').length, 1);
});

test('what the network never has goes to the board after LACK_TICKS, once; what it had once does not', async () => {
  const d = duty({ reqs: [...BAG_SET], bag: { net: { id: 1, free: 1, all: 1, has: { ...Object.fromEntries(NAMES.map((n) => [n, 999])), pipe: 49 } } } });
  await d.step(); await d.step(); d.s.tick += LACK_TICKS - 1; await d.step();
  assert.deepEqual(d.s.lacks, []);
  d.s.tick += 1; await d.step(); await d.step();
  assert.deepEqual(d.s.lacks, [['pipe']]);
  noteLacks(d.memory, bagOf(), ['pipe'], d.s.tick);
  assert.deepEqual(neverHad(d.memory, d.s.tick), []);
});

test('what a tool lacked once is looked for again: the board hears of it only while the network still has none; plates are no mall job', async () => {
  const has: Record<string, number> = Object.fromEntries(NAMES.map((n) => [n, 999])), d = duty({ reqs: [...BAG_SET], bag: { net: { id: 1, free: 1, all: 1, has } } });
  noteLacks(d.memory, bagOf([], { net: { id: 1, free: 1, all: 1, has: {} } }), ['pipe', 'laser-turret', 'iron-plate'], d.s.tick);
  await d.step(); d.s.tick += LACK_TICKS; await d.step();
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
  const c = wrapped(MISSING, bagOf([], { net: { id: 1, free: 1, all: 1, has: { 'medium-electric-pole': 0 } } }));
  assert.deepEqual(await c.tool.run(c.f.hands, {}), MISSING);
  assert.deepEqual(c.f.memory.keys('baglack'), ['medium-electric-pole']);
  const d = wrapped(MISSING, bagOf([], { net: undefined }));
  assert.deepEqual(await d.tool.run(d.f.hands, {}), MISSING);
  assert.deepEqual(d.f.memory.keys('baglack'), []);
});

test('bag_request: loose numbers reach the routine; no number, or a most under the least, changes nothing', async () => {
  const got: Want[][] = [], jobs: unknown[] = [], f = fakeHands();
  const t = bagTool((async (_h: unknown, w: Want[]) => { got.push(w); return { ok: true }; }) as never, (async (_h: unknown, _m: unknown, item: string, n: number) => { jobs.push([item, n]); return { ok: true }; }) as never);
  assert.equal(validateInput(t.input_schema, { item: 'pipe', count: '20', most: '' }), null);
  await t.run(f.hands, { item: ' pipe ', count: '20', most: 50 });
  await t.run(f.hands, { item: 'pipe', count: 20, most: 0 });
  await t.run(f.hands, { item: '', count: '', most: '' });
  await t.run(f.hands, { item: 'pipe', count: 0, most: 0 });
  assert.deepEqual(got, [[{ item: 'pipe', min: 20, max: 50 }], [], [{ item: 'pipe', min: 0, max: null }]]);
  assert.deepEqual(jobs, [['pipe', 20]], 'without a most: once');
  assert.deepEqual(f.memory.keys('bag'), ['ended:pipe'], 'the set does not bring it back');
  for (const bad of [{ count: '', most: 0 }, { count: 5, most: 'x' }, { count: 5, most: 4 }]) assert.equal((await t.run(f.hands, { item: 'pipe', ...bad })).ok, false);
  assert.equal((await t.run(f.hands, { item: 'pipe', count: 5, most: 5 })).ok, true);
  assert.equal(got.length, 4);
});

test('asked for once: what the bag holds already or has no room for opens no window', async () => {
  const at = (o: Partial<Bag>) => { const w = wrapped(MISSING, bagOf([], o)); return askOnce(w.f.hands as never, w.f.memory, 'pipe', 200, 0).then((r) => [r, w.f.memory.keys('bag')] as const); };
  assert.match(String((await at({ bag: { pipe: 200 } }))[0].line), /holds 200 pipe already/);
  const mine = await at({ sections: bagOf([{ item: 'pipe', min: 1, max: 199 }]).sections });
  assert.match(String(mine[0].reason), /keeps at most 199 pipe.*a most of 200 or more first; nothing was changed/);
  const full = await at({ free: 3 });
  assert.match(String(full[0].reason), /no room for 200 pipe: 3 slots/);
  assert.deepEqual(full[1], []);
});

test('the mall: one project of at most three items, new ones join it while nobody has it; asked for again at the end of the proof it did not hold; given up, its items rest', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mall-')), clock = { t: 1e9 }, board = new Board(dir, { now: () => clock.t });
  const lines = () => board.projects().map((p) => `${p.state} ${p.goal.split('. ')[0]}`);
  try {
    await board.mallLacks('a1', ['pipe']);
    await board.mallLacks('a2', ['pipe']);
    await board.mallLacks('a2', ['inserter', 'pipe']);
    assert.deepEqual(lines(), ['open The mall lacks: pipe, inserter']);
    await board.mallLacks('a2', ['radar', 'boiler', 'pump']);
    assert.deepEqual(lines(), ['open The mall lacks: pipe, inserter, radar']);
    const job = (await board.carryJob('a1', true))!;
    assert.match(job.text, /mall_cell/);
    await board.mallLacks('a2', ['steel-chest']);
    assert.equal(lines().length, 1, 'somebody builds: the next one has it');
    await board.projectWord('a1', job.id, { status: 'done', reason: 'built' });
    clock.t += PROVE_MS / 2; await board.mallLacks('a2', ['pipe']);
    clock.t += PROVE_MS / 2; await board.mallLacks('a2', []);
    assert.equal(board.projects()[0]!.state, 'open');
    assert.match(board.projects()[0]!.last!, /it did not hold: the network still has no pipe/);
    await board.carryJob('a1', true); await board.projectWord('a1', job.id, { status: 'done', reason: 'built' });
    clock.t += PROVE_MS / 2 - 1; await board.mallLacks('a2', ['pipe']); // the cell has only begun
    clock.t += PROVE_MS / 2 + 1; await board.mallLacks('a2', ['steel-chest']);
    assert.deepEqual(lines(), ['done The mall lacks: pipe, inserter, radar', 'open The mall lacks: boiler, pump, steel-chest'], 'and what had no room before, first');
    const next = (await board.carryJob('a1', true))!;
    for (const died of ['1, 1', '1, 1']) await board.carryTried('a1', next.id, { reason: 'dead', died });
    clock.t += BACK_MS - 1; await board.mallLacks('a2', ['steel-chest']);
    assert.equal(lines().at(-1), 'given_up The mall lacks: boiler, pump, steel-chest');
    clock.t += 1; await board.mallLacks('a2', ['steel-chest']);
    assert.equal(lines().at(-1), 'open The mall lacks: boiler, pump, steel-chest');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.deepEqual([mallItems(mallKey(['a', 'b'])), mallItems('coal>lab@1,2')], [['a', 'b'], []]);
});

test('the mall: what is asked for once while nothing can open waits, once each and at most 30, and opens by itself: in the pause, while one is built, with 8 projects open', async () => {
  const made = async (f: (board: Board, clock: { t: number }, see: () => { malls: string[]; wishes: string[] }) => Promise<void>) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mall-')), clock = { t: 1e9 }, board = new Board(dir, { now: () => clock.t });
    try { await f(board, clock, () => ({ malls: board.projects().filter((p) => p.source === 'mall').map((p) => `${p.state} ${p.items!.join(' ')}`), wishes: JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).carry?.wishes ?? [] })); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  await made(async (board, clock, see) => { // the pause
    await board.mallLacks('a1', ['pipe']);
    const j = (await board.carryJob('a1', true))!;
    for (const died of ['1, 1', '1, 1']) await board.carryTried('a1', j.id, { reason: 'dead', died });
    await board.mallLacks('a2', ['radar', 'pipe']); await board.mallLacks('a3', ['radar', 'pump']);
    assert.deepEqual(see(), { malls: ['given_up pipe'], wishes: ['radar', 'pump'] });
    clock.t += 2 * 3600_000 - 1; assert.equal(await board.carryJob('a1', true), undefined);
    clock.t += 1; assert.match((await board.carryJob('a1', true))!.text, /The mall lacks: radar, pump/);
    assert.deepEqual(see(), { malls: ['given_up pipe', 'held radar pump'], wishes: [] });
  });
  await made(async (board, _clock, see) => { // somebody builds
    await board.mallLacks('a1', ['pipe']);
    const j = (await board.carryJob('a1', true))!, many = Array.from({ length: 40 }, (_, i) => `part-${i}`);
    await board.mallLacks('a2', ['pipe', 'radar']); await board.mallLacks('a2', ['radar', ...many]);
    assert.deepEqual([see().malls, see().wishes], [['held pipe'], ['radar', ...many.slice(0, 29)]]);
    await board.projectWord('a1', j.id, { status: 'done', reason: 'built' });
    assert.match((await board.carryJob('a2', true))!.text, /The mall lacks: radar, part-0, part-1/);
  });
  await made(async (board, _clock, see) => { // no room on the board
    const ids: string[] = [];
    for (let i = 0; i < MAX_OPEN; i++) { const r = await board.openProject('a1', { key: `k${i}`, title: 'x', goal: 'x', check: 'x', source: 'test' }); ids.push((r as unknown as { project: { id: string } }).project.id); }
    await board.mallLacks('a1', ['pipe']);
    assert.deepEqual(see(), { malls: [], wishes: ['pipe'] });
    const j = (await board.carryJob('a1', true))!;
    for (const died of ['1, 1', '1, 1']) await board.carryTried('a1', j.id, { reason: 'dead', died });
    await board.carryJob('a2', true);
    assert.deepEqual(see(), { malls: ['open pipe'], wishes: [] });
  });
});
