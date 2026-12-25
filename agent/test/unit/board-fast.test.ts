// The board under load: no write of four processes is lost, a read needs no lock and never sees half a write, nothing handed out leads back into
// what this process keeps, and what ends each list that would grow for ever.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { BEAT_MS, Board, CLAIM_TTL_MS, REQUEST_KEEP_MS, REQUEST_TTL_MS, TASK_KEEP_MS } from '../../src/board.ts';
import { BoardBusy, changedTexts, EventLog, fieldsOf, own, stateOf } from '../../src/board-file.ts';
import { KEEP_MS, noteLosses, type Loss } from '../../src/losses.ts';
import type { Marked } from '../../src/losses-nests.ts';

const NAMES = ['p1', 'p2', 'p3', 'p4'];
function tmp(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-fast-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const start = (dir: string, mode: string, name: string, n = 20) => spawn(process.execPath, [path.join(import.meta.dirname, '../fixtures/board-load.ts'), dir, mode, name, String(n)], { timeout: 120_000 });
const load = (dir: string, mode: string, name: string, n?: number) => new Promise<void>((resolve, reject) => {
  const c = start(dir, mode, name, n);
  let err = '';
  c.stderr.on('data', (d) => (err += d));
  c.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${name} exit ${code}: ${err}`))));
});
const saved = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8'));
const inode = (dir: string) => fs.statSync(path.join(dir, 'board.json')).ino;

test('four processes write different fields at once, with reads between: nothing is lost', { timeout: 180_000 }, async (t) => {
  const dir = tmp(t), n = 20;
  await Promise.all(NAMES.map((name) => load(dir, 'all-kinds', name, n)));
  const s = saved(dir), all = (f: (name: string, i: number) => string) => NAMES.flatMap((name) => Array.from({ length: n }, (_, i) => f(name, i))).sort();
  assert.deepEqual(s.messages.map((m: { text: string }) => m.text).sort(), all((name, i) => `${name} says ${i}`));
  assert.deepEqual(s.tasks.map((x: { goal: string }) => x.goal).sort(), all((name, i) => `${name} posts ${i}`));
  assert.deepEqual(Object.keys(s.fuelClaims).sort(), all((name, i) => `${name} machine ${i}`));
  assert.equal(s.hot.length, 4 * n);
  assert.equal(s.seq, 2 * 4 * n);
  assert.deepEqual([...s.agents].sort(), NAMES);
  assert.equal(new Board(dir).events('message').length, 4 * n, 'and every event is in the log');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['board.json', 'events.jsonl']);
});

test('reads while another process writes see whole states only, each at least as new as the one before', { timeout: 180_000 }, async (t) => {
  const dir = tmp(t), b = new Board(dir), n = 60;
  await b.post('first');
  let over = false, last = 1, seen = 0;
  const writing = Promise.all([load(dir, 'pairs', 'p1', n), load(dir, 'pairs', 'p2', n)]).finally(() => { over = true; });
  while (!over) {
    const tasks = await b.allTasks('reader'), raw = saved(dir);
    assert.equal(tasks.at(-1)!.id, 't' + tasks.length);
    assert.equal(raw.tasks.length, raw.seq);
    assert.ok(tasks.length >= last);
    if (tasks.length > last) seen++;
    last = tasks.length;
    await new Promise((r) => setTimeout(r, 1));
  }
  await writing;
  assert.ok(seen > 10, `${seen} different states seen`);
  assert.equal((await b.allTasks('p1')).length, 1 + 2 * n);
});

test('while another process holds the lock reads answer at once, and a write says in a plain sentence that it could not be done', { timeout: 60_000 }, async (t) => {
  const dir = tmp(t), b = new Board(dir, { lockWaitMs: 150 }), rect = { x1: 0, y1: 0, x2: 2, y2: 2 };
  await b.claimArea('a1', rect, 'mine');
  await b.message('a1', 'all', 'hello');
  await b.heartbeat('a2');
  const c = start(dir, 'hold', 'p1');
  t.after(() => c.kill());
  await new Promise((r) => c.stdout.once('data', r));
  const before = inode(dir);
  assert.equal((await b.list('a2')).messages.length, 1);
  assert.deepEqual(await b.allTasks('a2'), []);
  assert.equal((await b.myClaims('a1')).length, 1);
  assert.deepEqual(await b.check('a2', [{ x1: 9, y1: 9, x2: 9, y2: 9 }], 'place_entity'), { ok: true });
  assert.equal((await b.check('a2', [rect], 'place_entity', { probe: true })).ok, false);
  assert.deepEqual(await b.losses('a2', (book) => book.list, { read: true }), []);
  await b.heartbeat('a2');
  assert.equal(inode(dir), before);
  await assert.rejects(b.message('a2', 'all', 'lost'), (e: Error) => e instanceof BoardBusy && /^The team board is busy: .* This was not written on it\.$/.test(e.message) && !/pid|\//.test(e.message));
  // the one more try: it is free by then
  const said = new Board(dir, { lockWaitMs: 1000 }).message('a2', 'all', 'late');
  setTimeout(() => c.stdin.end(), 1200);
  assert.equal((await said).text, 'late');
  assert.deepEqual((await b.list('a1')).messages.map((m) => m.text), ['late']);
});

test('what a caller does with an answer does not come back: neither in the next answer nor in the file', async (t) => {
  const dir = tmp(t), b = new Board(dir);
  const made = await b.post('dig');
  made.goal = 'changed';
  await b.addPlan('human:pat', 'NOW a1: build the wall');
  await b.request('a1', 'need: coal');
  await b.claimArea('a1', { x1: 0, y1: 0, x2: 2, y2: 2 }, 'mine');
  await b.setCombat('a1');
  const answers = async () => [await b.allTasks('a1'), await b.list('a1'), await b.orders('a1'), await b.posted('a1'), b.read(), await b.plans(), await b.myClaims('a1'), b.combat(), b.lastRequest('a1'), b.wordState(), await b.seenAll(), await b.awayAgents(), await b.ensureTask('dig')];
  const first = await answers(), text = JSON.stringify(first), file = fs.readFileSync(path.join(dir, 'board.json'), 'utf8');
  const spoil = (x: unknown): void => { if (!x || typeof x !== 'object') return; for (const v of Object.values(x)) spoil(v); if (Array.isArray(x)) x.length = 0; else for (const k of Object.keys(x)) delete (x as Record<string, unknown>)[k]; };
  spoil(first);
  assert.equal(JSON.stringify(await answers()), text);
  assert.equal(fs.readFileSync(path.join(dir, 'board.json'), 'utf8'), file);
  await b.losses('a1', (book) => { book.list.push({ name: 'x' } as Loss); book.hot.push({ x: 1, y: 1, at: 1 }); }, { read: true });
  assert.deepEqual([await b.losses('a1', (book) => [book.list, book.hot], { read: true }), fs.readFileSync(path.join(dir, 'board.json'), 'utf8')], [[[], []], file]);
});

test('a read comes after what this process asked for before it, also when nobody waited for that', async (t) => {
  const b = new Board(tmp(t));
  await b.heartbeat('a1');
  void b.post('one');
  void b.message('a2', 'all', 'hello');
  assert.deepEqual([(await b.allTasks('a1')).length, (await b.list('a1')).messages.length], [1, 1]);
});

test('a read keeps its place: what this process asked for after it is not in its answer', async (t) => {
  const b = new Board(tmp(t));
  await b.heartbeat('a1');
  const one = b.post('one'), read = b.allTasks('a1'), two = b.post('two');
  assert.deepEqual((await read).map((x) => x.goal), ['one']);
  assert.deepEqual([(await one).id, (await two).id], ['t1', 't2']);
});

test('a read that was answered while a write waits for another process leaves the queue as it is: the writes come in the order they were asked for', { timeout: 60_000 }, async (t) => {
  const dir = tmp(t), b = new Board(dir);
  await b.heartbeat('a2');
  const c = start(dir, 'hold', 'p1');
  t.after(() => c.kill());
  await new Promise((r) => c.stdout.once('data', r));
  const one = b.post('one'), read = b.allTasks('a2');
  assert.deepEqual(await read, []);
  const two = b.post('two'), later = b.allTasks('a2');
  assert.deepEqual(await later, []);
  c.stdin.end();
  assert.deepEqual([(await one).id, (await two).id], ['t1', 't2']);
  assert.deepEqual((await b.allTasks('a2')).map((x) => x.goal), ['one', 'two']);
});

test('a claim that has run out is gone from a read too, and its end is logged once', async (t) => {
  const st = { now: 1e9 }, b = new Board(tmp(t), { now: () => st.now });
  await b.claimArea('a1', { x1: 0, y1: 0, x2: 2, y2: 2 }, 'mine');
  st.now += CLAIM_TTL_MS;
  assert.deepEqual(await b.myClaims('a1'), []);
  assert.deepEqual(await b.closedTo('a2'), []);
  assert.equal(b.events('claim_expired').length, 1);
});

test('a sign of life alone is written once in BEAT_MS, to the millisecond, and a call that writes something else is written at once', async (t) => {
  const st = { now: 1e9 }, dir = tmp(t), b = new Board(dir, { now: () => st.now });
  await b.claimArea('a1', { x1: 0, y1: 0, x2: 2, y2: 2 }, 'mine');
  const first = inode(dir), here = [{ x1: 1, y1: 1, x2: 1, y2: 1 }];
  st.now += BEAT_MS - 1;
  await b.heartbeat('a1'); await b.allTasks('a1'); await b.list('a1'); await b.worked('a1', here);
  assert.deepEqual([(await b.check('a1', here, 'place_entity')).ok, inode(dir), saved(dir).seen.a1], [true, first, 1e9]);
  st.now += 1;
  await b.check('a1', here, 'place_entity');
  assert.notEqual(inode(dir), first);
  const { seen, claims } = saved(dir);
  assert.deepEqual([seen.a1, claims[0].usedAt, claims[0].expiresAt], [st.now, st.now, st.now + CLAIM_TTL_MS]);
  await b.message('a1', 'all', 'x');
  assert.equal(saved(dir).messages.length, 1);
});

test('requests leave the file an hour after they were made, met or not, when the next one comes; until then one can still be closed', async (t) => {
  const st = { now: 1e9 }, dir = tmp(t), b = new Board(dir, { now: () => st.now }), ids = () => saved(dir).requests.map((r: { id: string }) => r.id);
  const ask = async (text: string) => { const r = await b.request('a1', text); assert.ok(r.ok); return r.request.id; };
  const met = await ask('one'), open = await ask('two');
  await b.meetRequest(met, 'a2');
  st.now += REQUEST_KEEP_MS - 1;
  const late = await ask('three');
  assert.deepEqual(ids(), [met, open, late]);
  assert.ok((await b.meetRequest(open, 'a2')).ok);
  st.now += 1;
  const next = await ask('four');
  assert.deepEqual(ids(), [late, next]);
  assert.ok(REQUEST_KEEP_MS > REQUEST_TTL_MS, 'nothing goes that a prompt still shows');
});

test('a re-check that is done leaves the file after an hour when the next task comes; units, failed ones, open ones and jobs stay', async (t) => {
  const st = { now: 1e9 }, dir = tmp(t), b = new Board(dir, { now: () => st.now }), goals = () => saved(dir).tasks.map((x: { goal: string }) => x.goal);
  const did = async (goal: string, state?: 'done' | 'failed') => { const x = await b.ensureTask(goal, 'team'); if (state) { await b.claimTask(x.id, 'a1'); await b.complete(x.id, 'a1', state, 'looked'); } };
  await did('iron: Iron by machine', 'done');
  await did('recheck iron #1', 'done');
  await did('recheck iron #2', 'failed');
  await did('recheck iron #3');
  await did('End the carrying of coal', 'done');
  st.now += TASK_KEEP_MS;
  await did('recheck iron #4');
  assert.equal(goals().length, 6);
  st.now += 1;
  await did('recheck iron #5');
  assert.deepEqual(goals(), ['iron: Iron by machine', 'recheck iron #2', 'recheck iron #3', 'End the carrying of coal', 'recheck iron #4', 'recheck iron #5']);
});

test('a loss beside a nest leaves the list an hour after it fell once it is done; one that is not done stays', async (t) => {
  const st = { now: 1e9 }, b = new Board(tmp(t), { now: () => st.now }), memory = new Memory();
  const loss = (x: number, more: Partial<Marked>): Marked => ({ name: 'gun-turret', kind: 'ammo-turret', x, y: 0, tick: 5, at: st.now, leave: { why: 'nest', x: 0, y: 40, what: 'a spawner' }, ...more } as Marked);
  await b.losses('a1', (book) => { book.list.push(loss(0, { done: true }), loss(10, {}), loss(20, { done: true, at: st.now + 1 })); });
  st.now += KEEP_MS;
  const left = await b.losses('a1', (book) => { noteLosses(book, { tick: 10, position: { x: 0, y: 0 }, lost: [], hot: [], places: [] } as never, memory); return book.list.map((l) => l.x); });
  assert.deepEqual(left, [10, 20]);
});

test('the file: only the fields that are used are parsed, any text comes back as it was, and files of older versions are read', () => {
  const state = { seq: 3, 'odd key': 1, text: 'tab\t, line\n, "quote", back\\slash, }', list: [{ a: [1, 2] }], none: null, empty: {} };
  const once = (from: string, change: (s: Record<string, unknown>) => void = () => {}) => { const f = fieldsOf(from), s = stateOf(own(f)); change(s); return changedTexts(s, f); };
  for (const old of [JSON.stringify(state), JSON.stringify(state, null, 1), JSON.stringify(state, null, '\t')]) assert.deepEqual({ ...stateOf(fieldsOf(old)) }, state);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-text-'));
  try {
    fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ ...state, tasks: [], claims: [], messages: [] }));
    return new Board(dir).post('x').then(() => {
      const text = fs.readFileSync(path.join(dir, 'board.json'), 'utf8'), fields = fieldsOf(text);
      assert.equal(text.split('\n').length, 1);
      const { tasks, seq, ...rest } = JSON.parse(text);
      assert.deepEqual([tasks.length, seq, rest.text, rest.list, rest.none, rest['odd key']], [1, 4, state.text, state.list, null, 1]);
      const s = stateOf(fields) as typeof state;
      assert.equal(s.seq, 4);
      assert.deepEqual([...fields].filter(([, f]) => f.loaded).map(([k]) => k), ['seq']);
      assert.equal(once(text), undefined);
      assert.equal(once(text, (x) => { (x.list as { a: number[] }[])[0]!.a.push(3); })!.get('list'), '[{"a":[1,2,3]}]');
      assert.equal(once(text, (x) => { delete x.none; })!.has('none'), false);
      assert.equal(once(text, (x) => { x.none = undefined; })!.has('none'), false);
    }).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
  } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
});

test('the log of events is read on from where the last read ended: no event twice, none missed, half a line waits', (t) => {
  const file = path.join(tmp(t), 'events.jsonl'), log = new EventLog(file), line = (n: number, kind = 'message') => JSON.stringify({ kind, at: n, text: 'ž "kind":"message"' }) + '\n';
  const at = (kind: string) => log.list(kind).map((e) => e.at);
  assert.deepEqual(at('message'), []);
  fs.writeFileSync(file, line(1) + line(2, 'making') + line(3));
  assert.deepEqual([at('message'), at('making'), at('')], [[1, 3], [2], [1, 2, 3]]);
  const half = Buffer.from(line(4)), cut = half.indexOf(Buffer.from('ž')) + 1; // in the middle of a letter
  fs.appendFileSync(file, half.subarray(0, cut));
  assert.deepEqual(at('message'), [1, 3]);
  fs.appendFileSync(file, half.subarray(cut));
  assert.deepEqual(at('message'), [1, 3, 4]);
  fs.writeFileSync(file, line(9)); // another game's log
  assert.deepEqual(at('message'), [9]);
});
