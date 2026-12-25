// remove_ghosts as a model calls it: what reaches the routine, whose ghosts stay, that the team forgets the losses, gaps and open drawings of the ghosts
// that went and hears one line, and that the places that say "leave it alone" name the call.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { RemoveOptions } from '../../../rig/src/routines/remove-ghosts.ts';
import { Board } from '../../src/board.ts';
import { ghostsLine, rememberGhosts } from '../../src/ghosts-tool.ts';
import { offLine, sortOut, TeamNests, useNests, type Marked, type Nest } from '../../src/losses-nests.ts';
import { noteLosses } from '../../src/losses.ts';
import { drawnForRobots } from '../../src/robots-wait.ts';
import { removeGhostsTool } from '../../src/remove-ghosts-tool.ts';
import { validateInput } from '../../src/tools.ts';
import { unbuildable, useUnbuildable } from '../../src/unbuildable.ts';

type G = { name: string; x: number; y: number };
/** The board's list of what fell knows these: nobody drew them. */
const fell = (board: Board, ...l: G[]) => board.losses('kit', (book) => { book.list.push(...l.map((g) => loss(g))); });
const laser = (x: number, y: number): G => ({ name: 'laser-turret', x, y });
const loss = (g: G, tick = 100): Marked => ({ ...g, kind: 'electric-turret', tick, at: Date.now() });
const input = { x1: 27, y1: 243, x2: 15, y2: 218, names: '', dry_run: false };
async function setup(f: (s: { dir: string; board: Board; memory: Memory; hands: never; tool: (ghosts: G[], got?: RemoveOptions[]) => ReturnType<typeof removeGhostsTool> }) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remove-'));
  try {
    const board = new Board(dir), memory = new Memory();
    useNests(memory, board, 'mira'); useUnbuildable(memory, unbuildable(dir));
    const hands = { looks: { memory, changed: () => {} }, self: async () => ({ tick: 500 }) } as never;
    // a routine that takes what the team does not spare
    const tool = (ghosts: G[], got: RemoveOptions[] = []) => removeGhostsTool(undefined, (async (_h: unknown, o: RemoveOptions) => {
      got.push(o);
      const spared = await o.spare!(ghosts), gone = ghosts.filter((g) => !spared.has(g));
      return { ok: true, line: 'x', left: [...spared.values()], spared: [...spared.keys()], gone: o.dryRun ? [] : gone };
    }) as never);
    await f({ dir, board, memory, hands, tool });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('the area in any order and the names reach the routine; numbers that are none call nothing', () => setup(async ({ hands, tool }) => {
  const got: RemoveOptions[] = [], t = tool([], got);
  assert.equal(validateInput(t.input_schema, input), null);
  await t.run(hands, { ...input, names: 'laser-turret, gun-turret', dry_run: 'true' });
  assert.deepEqual([got[0]!.x1, got[0]!.y1, got[0]!.x2, got[0]!.y2, got[0]!.names, got[0]!.dryRun], [15, 218, 27, 243, ['laser-turret', 'gun-turret'], true]);
  assert.equal((await t.run(hands, { ...input, x1: 'west' })).ok, false);
  assert.equal(got.length, 1);
}));

test('the losses of the ghosts that went are closed for the whole team, a late alert adds none, one line is told', () => setup(async ({ board, hands, tool }) => {
  const [a, b, other] = [laser(20, 220), laser(20, 223), laser(60, 220)];
  await board.losses('kit', (book) => { book.list.push(loss(a), loss(other), { ...loss(b), done: true }); });
  const r = await tool([a, b]).run(hands, input);
  assert.deepEqual([r.ok, 'gone' in r], [true, false]);
  const open = () => board.losses('kit', (book) => book.list.filter((l) => !l.done).map((l) => l.x));
  assert.deepEqual(await open(), [60]);
  const memory = new Memory();
  await board.losses('kit', (book) => noteLosses(book, { tick: 600, position: { x: 20, y: 220 }, lost: [loss(a), loss(b, 400)], hot: [], places: [] } as never, memory));
  assert.deepEqual(await open(), [60], 'alerts from before the removal');
  const said = (await board.list('kit')).messages.map((m) => m.text);
  assert.deepEqual(said, ['Took 2 ghosts off the map round 20, 222 (2 laser-turret): the place is given up, do not rebuild it.']);
}));

test('a dry run tells nobody and closes nothing', () => setup(async ({ board, hands, tool }) => {
  await board.losses('kit', (book) => { book.list.push(loss(laser(20, 220))); });
  await tool([laser(20, 220)]).run(hands, { ...input, dry_run: true });
  assert.equal(await board.losses('kit', (book) => book.list.filter((l) => !l.done).length), 1);
  assert.equal((await board.list('kit')).messages.length, 0);
}));

test('ghosts in a claim of a teammate stay, and go only when named with an area inside the claim', () => setup(async ({ board, hands, tool }) => {
  const claimed = await board.claimArea('kit', { x1: 14, y1: 217, x2: 28, y2: 230 }, 'new wall');
  assert.equal(claimed.ok, true);
  await fell(board, laser(20, 220));
  const left = async (i: object) => ((await tool([laser(20, 220)]).run(hands, { ...input, dry_run: true, ...i })) as { left?: string[] }).left!;
  assert.match((await left({}))[0]!, /^kit has claimed 14, 217 to 28, 230 for "new wall"/);
  assert.equal((await left({ names: 'laser-turret' })).length, 1, 'the area reaches out of the claim');
  assert.equal((await left({ y1: 218, y2: 230 })).length, 1, 'not named');
  assert.equal((await left({ y1: 218, y2: 230, names: 'laser-turret' })).length, 0);
}));

test('an open drawing whose ghosts were taken away is no job any more for a teammate; one drawn anew is', () => setup(async ({ dir, hands, tool }) => {
  const near = { ...input, x1: 19, y1: 219, x2: 21, y2: 221, names: 'laser-turret' }; // a human's drawing, named as such
  const mate = new Memory(), key = (g: G) => `${g.name}@${g.x},${g.y}`, [a, b] = [laser(20, 220), laser(50, 220)];
  useUnbuildable(mate, unbuildable(dir));
  rememberGhosts(mate, 2, a, { tick: 400, wall: 0 }, [a, b].map(key));
  assert.match(ghostsLine(mate, 450)!, /near 20, 220 \(2 seen\)/);
  await tool([a]).run(hands, near);
  assert.match(ghostsLine(mate, 510)!, /near 50, 220 \(1 seen\)/);
  await tool([b]).run(hands, { ...near, x1: 49, x2: 51 });
  assert.equal(ghostsLine(mate, 510), undefined);
  rememberGhosts(mate, 1, a, { tick: 700, wall: 0 }, [key(a)]);
  assert.match(ghostsLine(mate, 710)!, /near 20, 220 \(1 seen\)/);
}));

test('what a teammate drew for the robots stays, and what a human drew, each counted by whose it is; losses, own drawings and what an assault left go', () => setup(async ({ board, memory, hands, tool }) => {
  const mate = new Memory(), lost = laser(16, 220), kits = [laser(20, 220), laser(23, 220)], mine = laser(16, 230), pole = { name: 'medium-electric-pole', x: 25, y: 240 }, wall = { name: 'stone-wall', x: 25, y: 241 }, spot = laser(26, 225), human = [pole, wall];
  useNests(mate, board, 'kit');
  await fell(board, lost);
  await drawnForRobots({ memory: mate }, kits);
  await drawnForRobots({ memory }, [mine]);
  await board.strikes('kit', (book) => { book.assault.push({ ...spot, until: book.now + 1e6 }); });
  const all = [lost, ...kits, mine, ...human, spot], call = async (i: object, ghosts = all) => (await tool(ghosts).run(hands, { ...input, dry_run: true, ...i })) as unknown as { left: string[]; spared: G[] };
  const wide = await call({ names: 'laser-turret, medium-electric-pole, stone-wall' });
  assert.deepEqual(wide.spared, [...kits, ...human]);
  assert.match(wide.left[0]!, /^kit drew them for the robots.* ask kit.* remove_ghosts with x1 20, y1 220, x2 23, y2 220, names "laser-turret"$/);
  assert.match(wide.left[2]!, /^a human's drawing, it seems: .* remove_ghosts with x1 25, y1 240, x2 25, y2 241, names "medium-electric-pole, stone-wall"$/);
  // only their own area and their names together take them
  const area = { x1: 20, y1: 220, x2: 23, y2: 220 }, h = { x1: 25, y1: 240, x2: 25, y2: 241 };
  assert.deepEqual((await call({ ...area, names: 'laser-turret' }, kits)).spared, []);
  assert.equal((await call({ ...area, names: '' }, kits)).spared.length, 2, 'not named');
  assert.equal((await call({ ...area, x1: 16, names: 'laser-turret' }, kits)).spared.length, 2, 'a wider area');
  assert.deepEqual((await call({ ...h, names: 'medium-electric-pole, stone-wall' }, human)).spared, []);
  assert.equal((await call({ ...h, names: '' }, human)).spared.length, 2);
  assert.equal((await call({ ...area, names: 'laser-turret' }, [...kits, laser(21, 220)])).spared.length, 3, 'no such drawing of kit: a human put one between');
}));

test('a drawing that stood and fell again is a loss, not the teammate\'s drawing any more; one an agent plans there is known; without a file of waits nothing breaks', () => setup(async ({ board, memory, hands, tool }) => {
  const mate = new Memory(), g = laser(20, 220);
  useNests(mate, board, 'kit');
  const spared = async (ghosts: G[]) => ((await tool(ghosts).run(hands, { ...input, dry_run: true })) as unknown as { spared: G[] }).spared.length;
  await fell(board, g);
  assert.equal(await spared([g]), 0);
  await drawnForRobots({ memory: mate }, [g], Date.now() + 1000);
  assert.equal(await spared([g]), 1, 'drawn after it fell');
  await board.losses('kit', (book) => { book.list[0]!.at = Date.now() + 2000; });
  assert.equal(await spared([g]), 0, 'fell after it was drawn');
  memory.remember('placed', 'laser-turret@24,220', { name: 'laser-turret', position: { x: 24, y: 220 } }, { tick: 1, wall: 0 });
  assert.deepEqual([await spared([laser(24, 220)]), await spared([laser(27, 220)])], [0, 1], 'what this agent put there itself');
}));

const worm: Nest[] = [{ x: 8, y: 270, worm: true, name: 'big-worm-turret' }]; // reaches 38 tiles
const nestless = (l: Marked, why: 'again' | 'nest'): Marked => ({ ...l, ...(why === 'again' ? { falls: [Date.now(), Date.now()] } : {}) });
test('a place no agent can clear names the call: the kinds and the area of just what the worm reaches, the first time and after that', () => setup(async ({ board, memory }) => {
  const lost = [laser(16, 225), { name: 'stone-wall', x: 30, y: 226 }, laser(26, 242), { name: 'gun-turret', x: 20, y: 240.5 }], call = /If robots rebuild it there again and again: remove_ghosts with x1 20, y1 240, x2 26, y2 242, names "laser-turret, gun-turret" ends that\./;
  const say = (noClear: boolean) => board.losses('mira', (book) => { if (!book.list.length) book.list.push(...lost.map((l) => loss(l))); return sortOut(book, 'mira', book.list, worm, undefined, noClear).left!; });
  for (let i = 0; i < 2; i++) assert.match(await say(true), call);
  assert.doesNotMatch(await say(false), /remove_ghosts/, 'the nest can be cleared');
  const off = lost.map((g) => ({ g, leave: { why: 'nest' as const, x: 8, y: 270, what: 'near a worm' } })), ghosts = () => offLine(memory, 500, off, true);
  await board.losses('mira', () => new TeamNests(board.dir).saw(worm, 400));
  assert.doesNotMatch(ghosts(), /remove_ghosts/);
  await board.losses('mira', () => new TeamNests(board.dir).addKinds({ 'behemoth-biter': 400 }, 400));
  assert.match(ghosts(), call);
}));

test('no worm or nest reaches the place: rebuilt twice in vain, lost lately or a death there names no removal', () => setup(async ({ board, memory }) => {
  const again = await board.losses('mira', (book) => { book.list.push(nestless(loss(laser(16, 100)), 'again')); return sortOut(book, 'mira', book.list, worm, undefined, true).left!; });
  assert.match(again, /left alone: /);
  assert.doesNotMatch(again, /remove_ghosts/);
  await board.losses('mira', () => { const n = new TeamNests(board.dir); n.saw(worm, 400); n.addKinds({ 'behemoth-biter': 400 }, 400); });
  for (const why of ['lost', 'death'] as const) assert.doesNotMatch(offLine(memory, 500, [{ g: laser(16, 100), leave: { why, x: 16, y: 100, what: 'things fell there' } }], true), /remove_ghosts/);
}));
