// Unit: a board that is busy after an act never fails the act. The lock is held by another live process (the test's parent) from the moment
// the hands act; the act's own result comes back, the hands act once, and the note is on the board once the lock is free.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { afterAct, lastNotes, LATE_MS, MAX_LATE, writeLate } from '../../src/after-act.ts';
import { Board, type BoardEvent } from '../../src/board.ts';
import { BoardBusy } from '../../src/board-file.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { noteLosses, type Loss } from '../../src/losses.ts';
import { Ownership } from '../../src/ownership.ts';
import { buildBack } from '../../src/rebuild.ts';
import { researchDuty } from '../../src/research-duty.ts';
import { executeRun } from '../../src/run.ts';
import { calls, say, ScriptedModel } from '../../src/model.ts';
import { fakeHands } from './helpers.ts';

function rig(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'after-act-')), lock = path.join(dir, 'board.lock'), traced: BoardEvent[] = [];
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return {
    dir, traced, board: new Board(dir, { lockWaitMs: 60, onEvent: (e) => { traced.push(e); } }),
    hold: (name = lock) => { fs.mkdirSync(name); fs.writeFileSync(path.join(name, 'pid'), String(process.ppid)); },
    free: () => fs.rmSync(lock, { recursive: true }),
    kinds: () => traced.filter((e) => /^note_/.test(e.kind)).map((e) => [e.kind, e.what]),
  };
}
const settled = () => new Promise((r) => setTimeout(r, 30));
const at = (name: string, x: number, y: number) => ({ name, position: { x, y } });

test('the board gets busy while the hands act: the act stands as it came out, and the notes follow in order when the lock is free', async (t) => {
  const r = rig(t), own = new Ownership(r.dir, 'a1');
  own.record('iron-chest', { x: 20, y: 0 });
  let held = false, acts = 0;
  const act = (out: object) => async () => { acts++; if (!held) { held = true; r.hold(); } return { ok: true, ...out }; };
  const f = fakeHands({ insertInto: act({ moved: 5 }), pickUpEntity: act({ gained: { 'iron-chest': 1 } }), rotateEntity: act({}), nearby: async () => [
    { name: 'stone-furnace', type: 'furnace', position: { x: 0, y: 0 }, box: { left_top: { x: -1, y: -1 }, right_bottom: { x: 1, y: 1 } } }], place: act({ entity: at('iron-chest', 2.5, 0.5) }) });
  const h = guardHands(f.hands, { board: r.board, agent: 'a1', own, mode: 'open' });
  await r.board.heartbeat('a1');
  assert.deepEqual(await h.insertInto(at('stone-furnace', 0, 0), 'coal', 5), { ok: true, moved: 5 });
  assert.equal((await h.pickUpEntity(at('iron-chest', 20, 0))).ok, true, 'its own thing, taken up');
  assert.equal((await h.rotateEntity(at('inserter', 5, 5), 'east')).ok, true);
  assert.equal((await h.place('iron-chest', { x: 2.5, y: 0.5 })).ok, true);
  assert.equal(acts, 4, 'nothing was done twice');
  assert.deepEqual(r.board.events('touch'), []);
  assert.deepEqual(r.kinds(), [['note_late', 'touch insert_into']], 'only the first waited for the lock');
  r.free();
  await r.board.message('a1', 'all', 'any write that gets the lock');
  await settled();
  assert.deepEqual(r.board.events('touch').map((e) => e.act), ['insert_into', 'pick_up_entity', 'rotate', 'place_beside']);
  assert.deepEqual((await r.board.removals('a2')).map((x) => [x.name, x.x]), [['iron-chest', 20]]);
});

const wall = (tick: number, at: number, more = {}): Loss => ({ name: 'stone-wall', kind: 'wall', x: 3.5, y: 4.5, tick, at, direction: 0, ...more }) as unknown as Loss;
const wallHands = { self: async () => ({ position: { x: 0, y: 0 }, crafting: [], tick: 10 }), craft: async () => ({ ok: true }), nearby: async () => [],
  looks: { memory: new Memory(), inventory: async () => ({ ok: true, value: [{ name: 'stone-wall', count: 5 }] }), changed: () => {} } };

test('losses that stand again are answered as built though the board is busy, and are marked done later', async (t) => {
  const r = rig(t), loss = wall(1, Date.now(), { by: 'a1', byAt: Date.now(), running: true });
  await r.board.losses('a1', (b) => { b.list.push(loss); });
  await r.board.heartbeat('a2');
  const build = async () => { r.hold(); return { ok: true, placed: [{ index: 0, name: 'stone-wall' }], already: [], rotated: [], missing: {}, failed: [] }; };
  const out = await buildBack(r.board, 'a1', [structuredClone(loss)], wallHands as never, { build: build as never });
  assert.deepEqual([out.ok, out.rebuilt, out.still_open], [true, 1, 0], JSON.stringify(out));
  assert.equal((await r.board.losses('a2', (b) => b.list, { read: true })).filter((l) => l.done).length, 0);
  r.free();
  await r.board.message('a1', 'all', 'free');
  await settled();
  assert.equal((await r.board.losses('a2', (b) => b.list, { read: true })).filter((l) => l.done).length, 1);
});

test('a kept note closes no loss that fell again since the act, and gives it no refusal', async (t) => {
  for (const [tick, open] of [[1, 0], [2, 1]] as const) for (const failed of [[], [{ index: 0, name: 'stone-wall', position: { x: 3.5, y: 4.5 }, reason: 'water in the way' }]]) {
    const r = rig(t), loss = wall(1, Date.now(), { by: 'a1', byAt: Date.now(), running: true });
    await r.board.losses('a1', (b) => { b.list.push(loss); });
    const build = async () => { r.hold(); return { ok: true, placed: failed.length ? [] : [{ index: 0, name: 'stone-wall' }], already: [], rotated: [], missing: {}, failed }; };
    await buildBack(r.board, 'a1', [structuredClone(loss)], wallHands as never, { build: build as never });
    r.free();
    // the first write of a teammate after that: it fell once more (tick 2), or it is the same loss (tick 1)
    await new Board(r.dir).losses('a2', (b) => { b.list[0]!.tick = tick; });
    await r.board.message('a1', 'all', 'free');
    await settled();
    assert.equal((await r.board.losses('a1', (b) => b.list)).filter((l) => !l.done).length, open, `tick ${tick}, ${failed.length} refused`);
  }
});

test('a removal written late has the time of the act: what was built there and fell since stays a loss', async (t) => {
  for (const [fell, open] of [[-1, 0], [0, 0], [1, 1]] as const) {
    const clock = { t: 1_000_000 }, r = rig(t), b = new Board(r.dir, { lockWaitMs: 60, now: () => clock.t }), own = new Ownership(r.dir, 'a1');
    own.record('stone-wall', { x: 3.5, y: 4.5 });
    const h = guardHands(fakeHands({ pickUpEntity: async () => { r.hold(); return { ok: true, gained: { 'stone-wall': 1 } }; } }).hands, { board: b, agent: 'a1', own, mode: 'open' });
    assert.equal((await h.pickUpEntity(at('stone-wall', 3.5, 4.5))).ok, true);
    r.free();
    clock.t += 60_000;
    await b.message('a1', 'all', 'free');
    await settled();
    assert.deepEqual((await b.removals('a2')).map((x) => x.at), [1_000_000]);
    const left = await b.losses('a2', (book) => {
      book.list.push(wall(5, 1_000_000 + fell));
      noteLosses(book, { tick: 10, position: { x: 0, y: 0 }, lost: [], hot: [], places: [] }, new Memory());
      return book.list.filter((l) => !l.done).length;
    });
    assert.equal(left, open, `fell ${fell} ms after the act`);
  }
});

test('research put first while the record is busy is noted with the next write of the board or the record, unless another was put first since', async (t) => {
  for (const next of ['board', 'record', 'other'] as const) {
    const r = rig(t), lock = path.join(r.dir, 'research.lock'), RED = 'automation-science-pack', MIL = 'military-science-pack';
    const tech = (name: string, packs: string[]) => ({ name, units: 100, seconds: 60, progress: 0, packs: Object.fromEntries(packs.map((p) => [p, 1])) });
    let now = 1_000_000_000, puts = 0;
    const lying = tech('walls', [RED, MIL]), good = tech('belts', [RED]);
    const duty = researchDuty({ now: () => now, board: r.board, record: (f) => r.board.researchRecord(f), goals: async () => [], labs: async () => 10, packs: async () => [RED], rates: async () => ({ [RED]: 100 }), stock: async () => ({ [RED]: 500 }),
      glance: async () => ({ name: 'walls', progress: 0 }), view: async () => ({ current: { name: 'walls', progress: 0 }, queue: ['walls'], researched: [], by_action: [], available: [lying, good] }) as never,
      start: async (name) => { puts++; r.hold(lock); return { ok: true, queue: [name, 'walls'] }; } });
    for (let i = 0; i < 360 && !puts; i++) { now += 10_000; await duty.job(); }
    assert.equal(puts, 1);
    assert.deepEqual(r.kinds(), [['note_late', 'research put first']]);
    fs.rmSync(lock, { recursive: true });
    if (next === 'other') await new Board(r.dir).researchRecord((x) => { x.first = { name: 'mining', at: now + 1, by: 'order' }; });
    if (next === 'record') await r.board.researchRecord(() => {}); else await r.board.message('a1', 'all', 'free');
    await settled();
    const first = await r.board.researchRecord((x) => x.first);
    assert.deepEqual([first?.name, first?.by], next === 'other' ? ['mining', 'order'] : ['belts', 'duty'], next);
  }
});

test('the end of a run tries what waits once more, and tells in the trace what is not written then, also a first try under way', async (t) => {
  const r = rig(t), put = (text: string) => afterAct(r.board, text, () => r.board.message('a1', 'all', text));
  await r.board.heartbeat('a1');
  r.hold();
  await put('one'); await put('two');
  setTimeout(r.free, 30);
  await lastNotes(r.board);
  assert.deepEqual((await r.board.list('a2')).messages.map((m) => m.text), ['one', 'two']);
  assert.deepEqual(r.kinds(), [['note_late', 'one']]);
  r.traced.length = 0; r.hold();
  await put('three');
  await lastNotes(r.board);
  const slow = new Board(r.dir, { lockWaitMs: 200, onEvent: (e) => { r.traced.push(e); } }), under = afterAct(slow, 'four', () => slow.message('a1', 'all', 'four')), from = Date.now();
  await lastNotes(slow, 50);
  assert.ok(Date.now() - from < 190, 'and it does not wait for the lock');
  assert.equal(await under, undefined);
  assert.deepEqual(r.kinds(), [['note_late', 'three'], ['note_dropped', 'three'], ['note_dropped', 'four']]);
  r.free();
  await lastNotes(r.board); // nothing waits
});

test('two writers at once take turns: the second waits for the first and has its answer, or is kept behind it; a note that never had its turn is told too', async (t) => {
  const r = rig(t), did: string[] = [], busy = new Set(['three']); // the first try of three finds it busy, no other
  const note = (name: string) => afterAct(r.board, name, async () => { await new Promise((done) => setTimeout(done, 20)); if (busy.delete(name)) throw new BoardBusy('busy'); did.push(name); return name; });
  assert.deepEqual(await Promise.all([note('one'), note('two')]), ['one', 'two']);
  assert.deepEqual(await Promise.all([note('three'), note('four'), note('five')]), [undefined, undefined, undefined]);
  await lastNotes(r.board);
  assert.deepEqual(did, ['one', 'two', 'three', 'four', 'five']);
  assert.deepEqual(r.kinds(), [['note_late', 'three']]);
  busy.add('six'); r.traced.length = 0;
  const cut = Promise.all([note('six'), note('seven')]);
  await lastNotes(r.board, 5);
  assert.deepEqual(await cut, [undefined, undefined]);
  assert.deepEqual([did.length, r.kinds()], [5, [['note_dropped', 'six'], ['note_dropped', 'seven']]]);
});

test('a run that ends while the board is busy has the kept note in its trace file', async (t) => {
  const r = rig(t), f = fakeHands({ takeFrom: async () => { r.hold(); return { ok: true, taken: { 'iron-plate': 3 } }; } });
  const model = new ScriptedModel([calls([['take_from', { name: 'wooden-chest', x: 50, y: 50, item: 'iron-plate', count: 0, exact: false, reason: '' }]]), say('took the plates')]);
  await executeRun({ agent: 'a1', goal: 'g', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 5 },
    { model, connect: async () => ({ hands: f.hands, close: () => {} }), tracesDir: path.join(r.dir, 'traces'), run: 'r1', spendFile: path.join(r.dir, 'spend.json'), lockFile: path.join(r.dir, 'lock.json'), board: r.board } as never);
  const traces = path.join(r.dir, 'traces'), text = fs.readdirSync(traces, { recursive: true }).map((n) => path.join(traces, String(n))).filter((n) => fs.statSync(n).isFile() && !/model/.test(n)).map((n) => fs.readFileSync(n, 'utf8')).join('');
  assert.match(text, /board note_dropped[^\n]*the run ended/);
});

test('what is not written any more is told in the trace: too many, too old, from another surface, or a write that fails for itself', async (t) => {
  const r = rig(t), did: string[] = [], busy = async () => { throw new BoardBusy('busy'); };
  let open = false;
  const note = (name: string) => afterAct(r.board, name, async () => { if (!open) await busy(); did.push(name); return name; });
  assert.equal(await afterAct(r.board, 'broken', async () => { throw new Error('no space left'); }), undefined);
  assert.equal(await note('n0'), undefined);
  for (let i = 1; i <= MAX_LATE; i++) await note(`n${i}`);
  await settled();
  open = true;
  writeLate(r.board);
  await settled();
  assert.deepEqual(did, Array.from({ length: MAX_LATE }, (_, i) => `n${i + 1}`));
  assert.deepEqual(r.kinds(), [['note_dropped', 'broken'], ['note_late', 'n0'], ['note_dropped', 'n0']]);
  assert.equal(await note('free again'), 'free again');
  open = false; did.length = 0; r.traced.length = 0;
  await note('away');
  r.board.surface = 'vulcanus'; open = true;
  writeLate(r.board);
  open = false;
  await settled();
  await note('old');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + LATE_MS + 1 });
  open = true;
  writeLate(r.board);
  t.mock.timers.reset();
  await settled();
  assert.deepEqual(did, []);
  assert.deepEqual(r.traced.filter((e) => e.kind === 'note_dropped').map((e) => [e.what, e.why]), [['away', 'the agent left that surface'], ['old', 'too old']]);
});

test('a busy board and a busy research record say so in a plain sentence that claims nothing about the hands', async (t) => {
  const r = rig(t);
  await r.board.researchRecord((x) => { x.rest = 7; });
  r.hold(); r.hold(path.join(r.dir, 'research.lock'));
  const says = (text: string) => (e: Error) => e instanceof BoardBusy && e.message === text;
  await assert.rejects(r.board.message('a1', 'all', 'x'), says('The team board is busy: others were using it all the time. This was not written on it.'));
  await assert.rejects(r.board.researchRecord((x) => { x.rest = 8; }), says("The team's research record is busy: others were using it all the time. This was not written in it."));
  fs.rmSync(path.join(r.dir, 'research.lock'), { recursive: true });
  assert.equal(await r.board.researchRecord((x) => x.rest), 7);
});

test('a read and a claim check do not wait behind the notes that are tried again, also when the sign of life is old', async (t) => {
  const r = rig(t), clock = { t: 1_000_000 }, b = new Board(r.dir, { lockWaitMs: 1500, now: () => clock.t }), mine = { x1: 0, y1: 0, x2: 2, y2: 2 };
  const put = (text: string) => afterAct(b, text, () => b.message('a1', 'all', text));
  await b.claimArea('a1', mine, 'mine');
  r.hold();
  await put('one'); // busy after two waits: kept
  await put('two'); // the kept ones are tried again, and nobody waits for that
  clock.t += 60_000;
  const from = Date.now();
  assert.deepEqual(await b.allTasks('a1'), []);
  assert.deepEqual(await b.check('a1', [mine], 'place_entity'), { ok: true });
  assert.deepEqual((await b.list('a1')).messages, []);
  assert.ok(Date.now() - from < 1000, `${Date.now() - from} ms`);
  r.free();
  await lastNotes(b);
  assert.deepEqual((await b.list('a2')).messages.map((m) => m.text), ['one', 'two']);
});

test('a removal written late leaves what was reported working there after the act', async (t) => {
  const clock = { t: 1_000_000 }, r = rig(t), b = new Board(r.dir, { now: () => clock.t }), file = path.join(r.dir, 'board.json');
  await b.heartbeat('a1');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...state, works: { 'stone-furnace@0,0': 999_999, 'assembling-machine-1@0.5,0': 1_000_000, 'electric-mining-drill@0,0.5': 1_000_001 } }));
  await b.noted('a1', 'touch', { act: 'pick_up_entity', entity: 'stone-furnace', x: 0, y: 0 }, 1_000_000);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).works), ['electric-mining-drill@0,0.5']);
});
