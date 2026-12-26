// The note of a laser_strike on the team board (strike-note.ts): a strike that is stopped leaves it, the next agent, also after a restart, clears
// the ghosts before anything else and only then the note goes; a running strike is left alone; its parts are no losses. Fakes for the map.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { LossRead } from '../../../rig/src/losses.ts';
import type { StrikeOptions, StrikePlace, StrikeResult } from '../../../rig/src/routines/laser-strike.ts';
import { Board } from '../../src/board.ts';
import { boardTools } from '../../src/board-tools.ts';
import { calls } from '../../src/model.ts';
import { laserStrikeTool } from '../../src/laser-strike-tool.ts';
import { lossTracker, QUIET_MS } from '../../src/losses.ts';
import { useNests } from '../../src/losses-nests.ts';
import { executeRun } from '../../src/run.ts';
import { ROBOT_BUILD_SECONDS } from '../../../rig/src/routines/robot-build.ts';
import { AGAIN_MS, BEHIND_TICKS, heldNear, isLeft, noteStrike, SILENT_MS, STRIKE_KEPT_MS, strikeSweep, TAKEN_MS, TRIES, wakeStrikes, type StrikeNote } from '../../src/strike-note.ts';
import { createTracer } from '../../src/trace.ts';
import { Turns } from '../../src/turn.ts';
import { Waiter } from '../../src/wait.ts';
import { fakeHands } from './helpers.ts';

const PLACE: StrikePlace = { box: { left_top: { x: 38, y: -124 }, right_bottom: { x: 48, y: -118 } }, lasers: [{ x: 40, y: -122 }, { x: 43, y: -122 }], poles: [{ name: 'medium-electric-pole', x: 41.5, y: -119.5 }], ways: [{ name: 'medium-electric-pole', x: 41.5, y: -111.5 }] };
const DEAD = 2 ** 22 + 1; // above the highest process id of macOS
function world(t: { after(f: () => void): void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strike-note-')), clock = { t: 1_000_000 };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  /** A board object of its own, as another process has it. */
  const board = () => new Board(dir, { now: () => clock.t });
  const notes = () => board().strikes('x', (b) => b.list.map((n) => ({ ...n })));
  const change = (f: (n: StrikeNote) => void) => board().strikes('x', (b) => { b.list.forEach(f); });
  /** Another agent that sweeps; swept holds the places it cleared. */
  const agent = (name: string, answer: StrikeResult | (() => Promise<StrikeResult>) = { ok: true, clean: true, line: 'cleared' }, tick = 500) => {
    const swept: StrikePlace[] = [];
    return { swept, step: strikeSweep({ agent: name, board: board(), tick: async () => tick, now: () => clock.t, sweep: async (p) => { swept.push(p); return typeof answer === 'function' ? answer() : answer; } }) };
  };
  return { dir, clock, board, notes, change, agent };
}
/** The tool of kit; what the strike does after its note. */
function kit(w: ReturnType<typeof world>, then: () => Promise<StrikeResult>) {
  const memory = new Memory();
  useNests(memory, w.board(), 'kit');
  const tool = laserStrikeTool(undefined, (async (_h: unknown, o: { note?: (p: StrikePlace) => Promise<void> }) => { await o.note?.(PLACE); return then(); }) as never);
  return () => tool.run({ self: async () => ({ tick: 400 }), looks: { memory, changed: () => {} } } as never, { action: 'strike', x: 40, y: -140, dry_run: false });
}

test('the tool tells the board the lasers that the strike saw standing', async (t) => {
  const w = world(t), memory = new Memory();
  useNests(memory, w.board(), 'kit');
  const tool = laserStrikeTool(undefined, (async (_h: unknown, o: StrikeOptions) => { await o.seen!.tell([{ x: 40, y: -122, power: true }], await o.seen!.tick()); return { ok: true }; }) as never);
  await tool.run({ self: async () => ({ tick: 400 }), looks: { memory, changed: () => {} } } as never, { action: 'creep', x: 40, y: -140, dry_run: false });
  const seen = await w.board().losses('x', (b) => (b.lasers ?? []).map(({ x, y, tick, power }) => ({ x, y, tick, power })), { read: true });
  assert.deepEqual(seen, [{ x: 40, y: -122, tick: 400, power: true }]);
});

test('a stopped strike leaves its note, another agent clears the ghosts first and only then the note goes', async (t) => {
  for (const [what, end] of [['alarm', async () => ({ ok: false, interrupted: 'alarm' })], ['a throw', async () => { throw new Error('gone'); }]] as const) {
    const w = world(t);
    let during: StrikeNote[] = [];
    const r = await kit(w, async () => { during = await w.notes(); return end() as Promise<StrikeResult>; })().catch((e: Error) => ({ reason: e.message }));
    assert.equal('clean' in r, false, 'the model is not told of the inner word');
    assert.deepEqual([during.length, during[0]!.left, during[0]!.box], [1, undefined, PLACE.box], what);
    assert.equal((await w.notes())[0]!.left, true, what);
    let stood = 0;
    const juno = w.agent('juno', async () => { stood = (await w.notes()).length; return { ok: true, clean: true, line: 'cleared' }; });
    assert.equal(await juno.step(), 'cleared');
    assert.deepEqual([juno.swept.length, juno.swept[0]!.ways, stood], [1, PLACE.ways, 1], 'the note stands while it clears');
    assert.deepEqual([await w.notes(), await juno.step(), juno.swept.length], [[], undefined, 1]);
    assert.deepEqual(w.board().events().map((e) => e.kind).filter((k) => k.startsWith('strike')), ['strike_noted', 'strike_left', 'strike_cleared']);
  }
});

test('a strike that came to its end leaves no note; a note that cannot be written reaches the strike', async (t) => {
  const w = world(t);
  await kit(w, async () => ({ ok: true, clean: true }))();
  assert.deepEqual(await w.notes(), []);
  const juno = w.agent('juno');
  await juno.step();
  assert.equal(juno.swept.length, 0);
  await assert.rejects(noteStrike({ agent: 'kit', board: { strikes: async () => { throw new Error('locked'); } } }, PLACE, 1), /locked/);
});

test('a running strike is left alone up to exactly the longest silence; one whose process is gone is cleared at once, also after a restart of its own agent', async (t) => {
  const w = world(t);
  const held = await noteStrike({ board: w.board(), agent: 'kit' }, PLACE, 400);
  const n = (await w.notes())[0]!;
  assert.deepEqual([isLeft(n, n.seen + SILENT_MS), isLeft(n, n.seen + SILENT_MS + 1), isLeft({ ...n, pid: DEAD }, n.seen)], [false, true, true]);
  assert.equal(isLeft(n, n.seen + ROBOT_BUILD_SECONDS * 1000), false, 'a live process that draws for as long as it may, without a beat');
  const juno = w.agent('juno');
  assert.deepEqual([await juno.step(), juno.swept.length], [undefined, 0]);
  await w.change((x) => { x.pid = DEAD; });
  const again = w.agent('kit');
  assert.deepEqual([await again.step(), again.swept.length, await w.notes()], ['cleared', 1, []]);
  await held.end({}); // the call that was given up ends late: it brings nothing back
  assert.deepEqual(await w.notes(), []);
});

test('a sweep that leaves ghosts keeps the note and rests; after three tries of the team the note says so and sleeps; an alarm does not count', async (t) => {
  const w = world(t);
  await (await noteStrike({ board: w.board(), agent: 'kit' }, PLACE, 400)).end({});
  const danger = w.agent('mira', { ok: false, interrupted: 'alarm' });
  for (let i = 0; i < TRIES + 1; i++) { await danger.step(); w.clock.t += AGAIN_MS; }
  assert.deepEqual([danger.swept.length, (await w.notes())[0]!.tries], [TRIES + 1, undefined]);
  const juno = w.agent('juno', { ok: false, clean: false, reason: '2 ghosts' });
  assert.deepEqual([await juno.step(), await juno.step(), juno.swept.length], [undefined, undefined, 1], 'it rests');
  for (let i = 2; i < TRIES; i++) { w.clock.t += AGAIN_MS; assert.equal(await juno.step(), undefined); }
  w.clock.t += AGAIN_MS;
  assert.match((await juno.step())!, /may still wait at 43, -121 \(2 ghosts\): remove_ghosts with x1 -?\d+, y1 -?\d+, x2 -?\d+, y2 -?\d+, names "laser-turret, [a-z-]+", or the robots/);
  const [n] = await w.notes();
  assert.deepEqual([TRIES, juno.swept.length, n!.given_up, n!.asleep, w.board().strikesNoted()], [3, 3, '2 ghosts', w.clock.t, false]);
  assert.equal(w.board().events().filter((e) => e.kind === 'strike_not_cleared').at(-1)!.given_up, true);
  await w.board().losses('mira', (book) => { book.list.push({ name: 'laser-turret', x: 40, y: -122, at: w.clock.t + 1 } as never); });
  assert.equal(w.board().strikesNoted(), false, 'no later loss holds a turn for it');
});

test('a sweep that runs out of time is a try: ghosts that nobody can take away hold the team for three sweeps, not for ever', async (t) => {
  const w = world(t);
  await (await noteStrike({ board: w.board(), agent: 'kit' }, PLACE, 400)).end({});
  const juno = w.agent('juno', { ok: false, interrupted: 'timeout' }), lines: (string | undefined)[] = [];
  for (let i = 0; i < 30; i++) { lines.push(await juno.step()); w.clock.t += 70_000 + AGAIN_MS; }
  assert.deepEqual([juno.swept.length, w.board().strikesNoted(), lines.filter(Boolean).length], [3, false, 1]);
  assert.match(lines[2]!, /may still wait at 43, -121 \(timeout\)/);
});

test('a client some ticks behind the one that drew leaves the note of a running strike', async (t) => {
  const w = world(t);
  for (const [ahead, kept] of [[1, 1], [BEHIND_TICKS, 1], [BEHIND_TICKS + 1, 0]] as const) {
    const held = await noteStrike({ board: w.board(), agent: 'kit' }, PLACE, 500 + ahead), juno = w.agent('juno');
    await juno.step();
    assert.deepEqual([juno.swept.length, (await w.notes()).length], [0, kept], `${ahead} ticks`);
    await held.end({ clean: true });
  }
});

test('one agent clears at a time; when it is gone or takes too long another does', async (t) => {
  const w = world(t);
  await (await noteStrike({ board: w.board(), agent: 'kit' }, PLACE, 400)).end({});
  const at = w.clock.t, juno = w.agent('juno', { ok: false });
  await w.change((n) => { n.taker = { by: 'mira', pid: process.pid, at }; });
  w.clock.t = at + TAKEN_MS;
  await juno.step();
  assert.equal(juno.swept.length, 0);
  w.clock.t++;
  await juno.step();
  assert.equal(juno.swept.length, 1);
  await w.change((n) => { n.taker = { by: 'mira', pid: DEAD, at: w.clock.t }; });
  w.clock.t += AGAIN_MS;
  await juno.step();
  assert.equal(juno.swept.length, 2);
});

test('a note belongs to its surface and to its game', async (t) => {
  const w = world(t), there = w.board();
  there.surface = 'vulcanus';
  await (await noteStrike({ board: there, agent: 'kit' }, PLACE, 400)).end({});
  assert.deepEqual([there.strikesNoted(), w.board().strikesNoted()], [true, false]);
  await (await noteStrike({ board: w.board(), agent: 'kit' }, PLACE, 5000)).end({});
  const juno = w.agent('juno'); // at tick 500: an older save was loaded
  await juno.step();
  assert.deepEqual([juno.swept.length, await w.notes()], [0, []]);
});

test('lasers and poles of a strike are no losses, while the nest lives and after it is dead, each time one falls; others are', async (t) => {
  const w = world(t), memory = new Memory(), worm = { x: 40, y: -140, worm: true, name: 'medium-worm-turret' };
  memory.remember('placed', 'stone-furnace@0,0', { name: 'stone-furnace', position: { x: 0, y: 0 } }, { tick: 1, wall: 0 });
  memory.remember('threats', 'me', { nests: [worm] }, { tick: 50, wall: 0 });
  await (await noteStrike({ board: w.board(), agent: 'kit' }, PLACE, 90)).end({ clean: true });
  let tick = 200, lost: LossRead['lost'] = [];
  const fall = (name: string, x: number, y: number, at: number) => ({ name, kind: /turret/.test(name) ? 'electric-turret' : 'electric-pole', x, y, tick: at });
  const all = (at: number) => [fall('laser-turret', 40, -122, at), fall('laser-turret', 43, -122, at), fall('medium-electric-pole', 41.5, -119.5, at), fall('medium-electric-pole', 41.5, -111.5, at)];
  const board = w.board(), tracker = lossTracker({ board, agent: 'juno', memory, read: async () => ({ tick: tick++, position: { x: 0, y: 0 }, lost, hot: [], places: [] }), now: () => w.clock.t });
  const listed = async () => ((await boardTools(board, 'juno').find((x) => x.name === 'board_list')!.run({} as never, { drop: [] })) as unknown as { to_rebuild: string[] }).to_rebuild;
  const scan = async () => { await tracker.scan(); w.clock.t += 5000; await tracker.scan(); };
  lost = all(100);
  await scan();
  assert.deepEqual(await listed(), []);
  memory.remember('threats', 'me', { nests: [] }, { tick: 300, wall: 0 });
  tick = 400;
  w.clock.t += QUIET_MS + 60_000;
  lost = all(390); // the robots had built them again
  await scan();
  assert.deepEqual([await listed(), await tracker.job()], [[], undefined]);
  lost = [fall('laser-turret', 46, -122, 401)];
  await scan();
  assert.equal((await listed()).length, 1, 'a laser that is no part of it');
  w.clock.t += STRIKE_KEPT_MS;
  lost = all(tick + 10); tick += 20;
  await scan();
  assert.match((await listed()).join(), /laser-turret/, 'much later the place is the base\'s');
});

test('lasers that still stand after the sweep: the note sleeps, and the first of them that falls has its ghost cleared too; an hour later it is over', async (t) => {
  for (const by of ['sweep', 'strike']) {
    const w = world(t), memory = new Memory(), stands = { ok: true, clean: true, remains: true, line: 'cleared' };
    memory.remember('placed', 'stone-furnace@0,0', { name: 'stone-furnace', position: { x: 0, y: 0 } }, { tick: 1, wall: 0 });
    const juno = w.agent('juno', stands);
    const held = await noteStrike({ board: w.board(), agent: 'kit' }, PLACE, 90);
    await held.end(by === 'strike' ? stands : {}); // a strike that gave up, or one that was stopped
    await juno.step();
    const before = by === 'strike' ? 0 : 1;
    assert.deepEqual([juno.swept.length, w.board().strikesNoted(), (await w.notes()).length], [before, false, 1]);
    let lost: LossRead['lost'] = [{ name: 'laser-turret', kind: 'electric-turret', x: 60, y: -122, tick: 100 }];
    const tracker = lossTracker({ board: w.board(), agent: 'mira', memory, read: async () => ({ tick: 200, position: { x: 0, y: 0 }, lost, hot: [], places: [] }), now: () => w.clock.t });
    w.clock.t += 5000;
    await tracker.scan();
    assert.equal(w.board().strikesNoted(), false, 'a laser outside its box');
    lost = [{ name: 'laser-turret', kind: 'electric-turret', x: 40, y: -122, tick: 110 }];
    w.clock.t += 5000;
    await tracker.scan();
    assert.equal(w.board().strikesNoted(), true);
    await juno.step();
    assert.deepEqual([juno.swept.length, w.board().strikesNoted()], [before + 1, false]);
    w.clock.t += 5000;
    await tracker.scan();
    assert.equal(w.board().strikesNoted(), false, 'the same loss wakes it once');
    w.clock.t += STRIKE_KEPT_MS;
    await noteStrike({ board: w.board(), agent: 'kit' }, { ...PLACE, box: { left_top: { x: 0, y: 0 }, right_bottom: { x: 1, y: 1 } } }, 90);
    await juno.step();
    assert.equal((await w.notes()).length, 1, 'the old one is over');
  }
});

test('under an urgent order, which holds the rest of the coded work back, the first work still runs, and its line reaches the model once', async () => {
  const tracer = createTracer({ sink: () => {} }), parent = tracer.startSpan('charter'), killed = () => false, did: string[] = [];
  let line: string | undefined = 'cleared';
  const turns = new Turns({ agent: 'juno', tracer, parent, stay: true, killed, waiter: new Waiter({ tracer, parent, killed, upkeep: async () => {} }), say: async () => {}, runOne: async () => { throw new Error('none'); }, urgent: async () => true,
    upkeep: { first: async () => { did.push('first'); const l = line; line = undefined; return l; }, step: async () => { did.push('step'); return undefined; } } as never });
  assert.equal(await turns.upkeep({ boundary: true }), undefined); // in a wait nobody reads it
  assert.deepEqual([did, line], [['first'], undefined]);
  line = 'cleared again';
  assert.equal((await turns.upkeep({ boundary: true, read: true }))?.line, 'cleared again');
});

test('a whole run: a new process goes for the ghosts of a killed strike before its first model call, also under an urgent order', { timeout: 60_000 }, async (t) => {
  const w = world(t), dir = w.dir, ctl = new AbortController(), boardDir = path.join(dir, 'board');
  const board = new Board(boardDir);
  await (await noteStrike({ board, agent: 'kit' }, PLACE, 90)).end({});
  await board.postHuman('human:lead', 'mira', ['NOW mira: URGENT craft a gear']);
  fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'Collect.', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] }));
  const tried = () => board.events().filter((e) => e.kind === 'strike_not_cleared').length; // the fake body has no map
  let before = -1, tick = 100;
  const model = { id: 'claude-sonnet-5-5', call: async () => { before = tried(); ctl.abort(); return { ...calls([['finish_task', { status: 'blocked', reason: 'x' }]]), model: 'claude-sonnet-5-5' }; } };
  const stop = setTimeout(() => ctl.abort(), 30_000);
  await executeRun({ agent: 'mira', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 5 }, {
    model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board: new Board(boardDir),
    connect: async () => ({ hands: fakeHands().hands, close: () => {}, memory: new Memory(), tick: async () => (tick += 10) }) } as any);
  clearTimeout(stop);
  assert.equal(before, 1);
});

test('a block that holds: its note sleeps and nobody sweeps it; exactly two thirds left it sleeps on, one fewer and it is looked at; the next strike there takes its place', async (t) => {
  const w = world(t), lasers = [0, 3, 6].map((x) => ({ x: 39 + x, y: -122 })), place = { ...PLACE, lasers }, a = w.board();
  const n = await noteStrike({ board: a, agent: 'kit' }, place, 400);
  await n.end({ holds: true });
  const [note] = await w.notes(), ada = w.agent('ada', { ok: true, clean: true, holds: true, line: 'holds' });
  assert.deepEqual([note!.holds, note!.left, note!.asleep], [true, undefined, w.clock.t]);
  assert.equal(await ada.step(), undefined);
  const at = w.clock.t + 1, fell = (i: number) => ({ name: 'laser-turret', ...lasers[i]!, at });
  wakeStrikes([note!], [fell(0), fell(0)]);
  assert.notEqual(note!.asleep, undefined, 'one of three, twice: robots mend it');
  wakeStrikes([note!], [fell(0), fell(1)]);
  assert.deepEqual([note!.asleep, note!.left], [undefined, true]);
  await w.change((x) => { delete x.asleep; x.left = true; });
  assert.equal(await ada.step(), 'holds', 'looked at: it holds, so it sleeps again');
  assert.deepEqual([(await w.notes())[0]!.holds, (await w.notes())[0]!.left], [true, undefined]);
  assert.deepEqual(await heldNear(a, 'kit', { x: 42, y: -160 }), [place]);
  assert.deepEqual(await heldNear(a, 'kit', { x: 42, y: -260 }), []);
  const again = await noteStrike({ board: a, agent: 'kit' }, place, 500);
  assert.equal((await w.notes()).length, 1);
  await again.end({ clean: true });
  assert.equal((await w.notes()).length, 0);
});
