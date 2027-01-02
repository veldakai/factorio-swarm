// The long_belt tool around the routine: its arguments and deadline, what the model reads, what it leaves in the memory; and what the team
// keeps of a long belt: who lays it, which tiles are its own, that it is broken.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LossRead, Lost } from '../../../rig/src/losses.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { LONG_SECONDS } from '../../../rig/src/routines/long-belt.ts';
import { Board } from '../../src/board.ts';
import { knownLines } from '../../src/known.ts';
import { addTiles, BUSY_MS, takeWay, TELL_MS, tilesOf } from '../../src/long-ways.ts';
import { useNests } from '../../src/losses-nests.ts';
import { lossTracker, QUIET_MS } from '../../src/losses.ts';
import { defaultTools, notAgain, validateInput } from '../../src/tools.ts';

const input = (more: object = {}) => ({ from_x: 0, from_y: 0, to_x: 499, to_y: 0, end_direction: 'any', dry_run: false, join: false, reason: '', ...more });

/** Hands before open land on which this belt stands: 'e' tiles run east from 0,0. */
function land(length: number, bag = 0) {
  const memory = new Memory();
  const h: any = {
    name: 'a1', window: { w: 1280, h: 720, pxPerPt: 2 }, ptsPerTile: () => 48, guiRects: async () => [],
    self: async () => ({ tick: 5, position: { x: 0, y: 0 }, render_mode: 'game', cursor: null, reach: { build: 10, reach: 10 }, scale: 1, inventory: bag ? [{ name: 'transport-belt', count: bag }] : [] }),
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1.5, render_mode: 'game', density: 2 }),
    closeGui: async () => ({ ok: true }), closeMap: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => {},
    looks: { memory, map: async (a: any) => ({ ok: true, value: { rect: a } }), changed: () => {} },
    bridge: { raw: async (r: any) => {
      const A = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]), code: string = r.code;
      const answer = code.includes('string.format') ? Array.from({ length: A.h }, (_, y) => Array.from({ length: A.w }, (_, x) => (A.y + y === 0 && A.x + x >= 0 && A.x + x < length ? 'h' : '0')).join(''))
        : code.includes('{belts = belts, drops = drops}') ? { belts: Array.from({ length }, (_, x) => [x + 0.5, 0.5, 4, 0, 'transport-belt']), drops: {} }
        : code.includes('polluted') ? { nests: [{ x: 100, y: 80, worm: false }], own: {}, polluted: {}, turrets: {} }
        : code.includes('fluidbox_prototypes') ? { 'underground-belt': { name: 'underground-belt', item: 'underground-belt', max_underground: 5, box: { left_top: { x: -0.4, y: -0.4 }, right_bottom: { x: 0.4, y: 0.4 } } } } : {};
      return { ok: true, result: JSON.stringify(answer) };
    } },
  };
  return { h, memory };
}
const run = async (h: any, more: object) => defaultTools().get('long_belt')!.run(h, input(more) as any) as Promise<any>;

test('arguments, and a deadline that covers the routine', () => {
  const t = defaultTools().get('long_belt')!;
  assert.equal(validateInput(t.input_schema, input()), null);
  assert.match(validateInput(t.input_schema, input({ end_direction: 'up' }))!, /one of/);
  assert.ok(t.deadlineSeconds!(input()) > LONG_SECONDS);
});

test('dry run in the words of the model: what stands, what is missing, the nest by the way', async () => {
  const { h, memory } = land(200, 100), r = await run(h, { dry_run: true });
  assert.ok(r.ok && r.dry_run && !r.finished, JSON.stringify(r));
  assert.deepEqual([r.tiles, r.parts_standing, r.parts_left, r.reached, r.next_tile], [500, 200, 300, { x: 199, y: 0 }, { x: 200, y: 0 }]);
  assert.deepEqual([r.needs, r.missing, r.keeps_off_nests], [{ 'transport-belt': 300 }, { 'transport-belt': 200 }, 64]);
  assert.deepEqual(r.nests, ['79 tiles off the way: nest at 100,80']);
  assert.ok(!('line' in r));
  assert.equal(memory.keys('placed').length, 0);
});

test('a finished belt: said to be so, and every tile of it is known to the memory', async () => {
  const { h, memory } = land(500), r = await run(h, {});
  assert.ok(r.ok && r.finished && r.parts_left === 0 && !r.next, JSON.stringify(r));
  assert.equal(memory.keys('placed').length, 500);
});

/** A team's board, and a hand of it. */
function team(t: { after(f: () => void): void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'longways-')), clock = { t: 1_000_000 };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const member = (agent: string, memory = new Memory()) => { const board = new Board(dir, { now: () => clock.t }); useNests(memory, board, agent); return { board, memory }; };
  return { clock, member };
}
const A = { x: 0, y: 0 }, B = { x: 999, y: 0 }, row = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => ({ x: a + i, y: 0 }));

test('a lost piece of a long belt: over 200 tiles from the base it is one line for the team, at most every ten minutes, and no job; nearer it is a job', async (t) => {
  const { clock, member } = team(t), { board, memory } = member('a1');
  let tick = 1000;
  memory.remember('placed', 'stone-furnace@-20,0', { name: 'stone-furnace', position: { x: -20, y: 0 } }, { tick: 1, wall: 0 });
  const way = await takeWay(memory, A, B);
  await way.laying(row(0, 999));
  await way.end(true);
  for (let x = 0; x < 1000; x++) memory.remember('built', `${x + 0.5},0.5`, { name: 'transport-belt', position: { x: x + 0.5, y: 0.5 }, direction: 4 }, { tick: 1, wall: 0 }); // build_plan's note
  let lost: Lost[] = [];
  const read = async (): Promise<LossRead> => ({ tick: ++tick, position: { x: 0, y: 0 }, lost, hot: [], places: [] });
  const tracker = lossTracker({ board, agent: 'a1', memory, read, now: () => clock.t });
  const after = async (ms: number) => { clock.t += ms; await tracker.fresh(); return (await board.list('a2')).messages.map((m) => m.text).filter((x) => /long belt/.test(x)).length; };
  lost = [500, 501, 502].map((x) => ({ name: 'transport-belt', kind: 'transport-belt', x: x + 0.5, y: 0.5, tick: 900 }));
  assert.equal(await after(5000), 1);
  const said = (await board.list('a2')).messages.map((m) => m.text).find((x) => /long belt/.test(x));
  assert.equal(said, 'the long belt 0,0 to 999,0 is broken at 500,0: long_belt with the same ends mends it. Only for one with 100 magazines in the bag');
  assert.equal(await after(QUIET_MS), 1);
  assert.equal(await tracker.job(), undefined, 'nobody is sent there');
  assert.equal(TELL_MS, 600_000);
  assert.equal(await after(TELL_MS - QUIET_MS - 1000), 1);
  assert.equal(await after(1000), 2, 'after ten minutes it is said again');
  lost = [];
  assert.equal(await after(60 * 60_000), 3, 'also when the list has let it go');
  assert.deepEqual((await takeWay(memory, A, B, true)).broken, { x: 500, y: 0 });
  // mended: followed from end to end
  await (await takeWay(memory, A, B)).end(true);
  assert.equal(await after(TELL_MS), 3);
  // 150 tiles from the base it is a job as before
  lost = [{ name: 'transport-belt', kind: 'transport-belt', x: 150.5, y: 0.5, tick }];
  await after(5000);
  lost = [];
  await after(QUIET_MS);
  assert.match(await tracker.job() ?? '', /1 transport-belt round 151, 1/);
});

test('two agents on one way: the second call says who is at it and ends; a dead one holds it for a minute at most', async (t) => {
  const { clock, member } = team(t), one = member('mira'), two = land(500, 1000);
  member('pax', two.memory);
  const to = { x: 499, y: 0 }, held = await takeWay(one.memory, A, to, false, 1e9);
  await held.laying(row(0, 9));
  const r = await run(two.h, {});
  assert.ok(!r.ok && r.laid_by === 'mira' && /^mira is laying this belt now: nothing was done/.test(r.reason), JSON.stringify(r));
  assert.ok((await run(two.h, { dry_run: true })).laid_by === 'mira', 'looking is free');
  clock.t += BUSY_MS - 1;
  assert.equal((await takeWay(two.memory, A, to)).by, 'mira');
  clock.t += 1;
  const taken = await takeWay(two.memory, A, to);
  assert.equal(taken.by, undefined);
  assert.equal(taken.laid.size, 10, 'what the other laid is known');
  await held.end(true); // late: it is no longer its own
  assert.equal((await takeWay(one.memory, A, to)).by, 'pax');
  await taken.end(false);
  assert.ok((await run(two.h, {})).finished);
  assert.equal((await takeWay(one.memory, A, to, true)).by, undefined, 'the call gave it back');
});

test('it gives a sign while it works, so nobody takes the way from a long call', async (t) => {
  const { clock, member } = team(t), one = member('mira'), two = member('pax'), held = await takeWay(one.memory, A, B, false, 20);
  clock.t += BUSY_MS;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await takeWay(two.memory, A, B)).by, 'mira');
  await held.end(false);
});

test('what stopped a call is known to the next, by whoever, and after a restart; without a team in the memory of the agent', async (t) => {
  const { clock, member } = team(t), held = await takeWay(member('mira').memory, A, B);
  await held.met({ x: 300, y: 5, count: 10, at: 1 });
  await held.end(false);
  clock.t += 60_000;
  assert.deepEqual((await takeWay(member('pax').memory, A, B, true)).crowds, [{ x: 300, y: 5, count: 10, at: clock.t - 60_000 }]);
  clock.t += 2 * 60_000;
  assert.deepEqual((await takeWay(member('pax').memory, A, B, true)).crowds, []);
  const alone = new Memory(), own = await takeWay(alone, A, B);
  await own.laying(row(0, 20));
  await own.end(false);
  assert.equal((await takeWay(alone, A, B, true)).laid.size, 21);
  assert.equal((await takeWay(alone, A, { x: 998, y: 0 }, true)).laid.size, 0, 'other ends, another belt');
});

test('laid tiles are kept as straight stretches', () => {
  const l = addTiles(addTiles([], [...row(0, 5), { x: 5, y: 1 }, { x: 5, y: 2 }]), [{ x: 4, y: 0 }, { x: 5, y: 3 }, { x: 9, y: 3 }, { x: 8, y: 3 }]);
  assert.deepEqual(l, [[0, 0, 5, 0], [5, 1, 5, 2], [5, 3, 5, 3], [9, 3, 8, 3]]);
  assert.equal(tilesOf(l).size, 11);
});

test('a long belt is one line of what the model reads as known; the machines keep theirs', async () => {
  const { h, memory } = land(500);
  await run(h, {});
  for (let i = 0; i < 5; i++) memory.remember('placed', `stone-furnace@${i * 3},40`, { name: 'stone-furnace', position: { x: i * 3, y: 40 } }, { tick: 5, wall: 0 });
  const lines = knownLines(memory, { tick: 10, wall: 0 }, { x: 100, y: 0 });
  assert.equal(lines.filter((l) => /stone-furnace/.test(l)).length, 5, lines.join('\n'));
  assert.deepEqual(lines.filter((l) => /belt/.test(l)), ['- long belt 0,0 to 499,0: 500 parts of it stood when you laid or checked it with long_belt (1 tiles away)']);
});

test('the third dry run like two refused ones looks at the map again: the same land gets their answer without a search, a changed one is searched', async () => {
  const { h } = land(0);
  const raw = h.bridge.raw;
  let wall = true;
  // a wall of taken tiles over the whole height at x 250
  h.bridge.raw = async (r: any) => {
    const A = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]);
    if (!wall || !r.code.includes('string.format')) return raw(r);
    return { ok: true, result: JSON.stringify(Array.from({ length: A.h }, (_, y) => Array.from({ length: A.w }, (_, x) => (A.x + x >= 240 && A.x + x <= 260 ? '1' : '0')).join(''))) };
  };
  const tool = notAgain(defaultTools().get('long_belt')!);
  const ask = (more: object = {}) => tool.run(h, input({ dry_run: true, ...more }) as any) as Promise<any>;
  const first = await ask(), second = await ask({ to_x: 501 });
  assert.ok(!first.ok && !second.ok && !/you asked this before/.test(second.reason) && !('seen' in second), JSON.stringify(second));
  const third = await ask({ to_x: 503 });
  assert.equal(third.reason, `you asked this before, and the map shows nothing changed since: ${second.reason}`);
  assert.ok(!/you asked this before/.test((await ask({ to_x: 700 })).reason), 'another end is searched');
  await ask(); await ask();
  wall = false;
  const after = await ask();
  assert.ok(after.ok, JSON.stringify(after));
});
