// Unit: the limits on heard teammate lines, supply chests, waits that made progress, the board read of a wait and item names.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ears, TOLD_MS, TOLD_PER_HOUR } from '../../src/ears.ts';
import { Rulebook } from '../../src/rulebook.ts';
import { Board } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';
import { chestsWith, mergeChests, ownChests } from '../../src/chests.ts';
import { seenLying } from '../../src/seen-lying.ts';
import { defaultTools } from '../../src/tools.ts';
import type { ConsoleLine } from '../../../rig/src/senses.ts';
import { fakeHands } from './helpers.ts';

const newBoard = () => new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'team-limits-')));

/** An hour in 5 s steps between kit and mira. chatter: both ask every step; else each asks only when a line reached it. */
async function hour(chatter: boolean) {
  const lines: ConsoleLine[] = [];
  let now = 1_000_000, tick = 0;
  const agents = ['kit', 'mira'].map((me) => {
    const other = me === 'kit' ? 'mira' : 'kit';
    const ears = new Ears({ heard: async (s) => lines.filter((l) => l.tick > s), say: async () => {}, book: new Rulebook(), me, agentNames: [other], isAgent: (n) => n === other, ask: {} as never, minGapMs: 0, nowMs: () => now, asked: async () => ({ id: 'r1', at: now }) });
    return { me, other, ears, turns: 0, due: false };
  });
  const say = (a: (typeof agents)[number]) => lines.push({ tick: ++tick, kind: 'chat', from: a.me, text: `${a.other}, done with yours?`, pings: [] });
  say(agents[0]!);
  for (let step = 0; step < 720; step++, now += 5000) {
    for (const a of agents) {
      if (await a.ears.poll()) { a.turns++; a.due = true; a.ears.handled(); }
    }
    for (const a of agents) { if (chatter || a.due) say(a); a.due = false; }
  }
  return { lines: lines.length, turns: agents.map((a) => a.turns) };
}

test('two agents that end every line with a question: at most 12 heard an hour each', async (t) => {
  const reply = await hour(false), chatter = await hour(true);
  t.diagnostic(`reply chain ${JSON.stringify(reply)}, both talking every 5 s ${JSON.stringify(chatter)}`);
  assert.ok(reply.lines < 5);
  assert.deepEqual(chatter.turns, [TOLD_PER_HOUR, TOLD_PER_HOUR]);
});

test('the hourly cap holds across teammates and a new question does not open the gap', async () => {
  const lines: ConsoleLine[] = [];
  let now = 1_000_000, tick = 0, heard = 0;
  const team = Array.from({ length: 20 }, (_, i) => `bo${i}`);
  const ears = new Ears({ heard: async (s) => lines.filter((l) => l.tick > s), say: async () => {}, book: new Rulebook(), me: 'kit', agentNames: team, isAgent: (n) => team.includes(n), ask: {} as never, minGapMs: 0, nowMs: () => now });
  const one = async (from: string) => { lines.push({ tick: ++tick, kind: 'chat', from, text: 'kit, here?', pings: [] }); if (await ears.poll()) heard++; ears.handled(); };
  await one('bo0');
  now += TOLD_MS - 1; await one('bo0');
  assert.equal(heard, 1);
  now += 1; await one('bo0');
  assert.equal(heard, 2);
  for (const n of team) await one(n);
  assert.equal(heard, TOLD_PER_HOUR);
});

const box = (x: number, item = 'iron-plate') => ({ name: 'iron-chest', type: 'container', position: { x, y: 0.5 }, contents: [{ name: item, count: 800 }] });
const arm = (from: number, type: string) => ({ name: 'inserter', type: 'inserter', position: { x: from + 1, y: 0.5 }, ends: { pickup: { position: { x: from, y: 0.5 }, name: 'iron-chest', type: 'container' }, drop: { position: { x: from + 2, y: 0.5 }, name: type, type } } });

test('chests that feed a machine, turret or belt, or hold a turret\'s magazines, are not offered', () => {
  const h = fakeHands(), now = { tick: 100, wall: Date.now() };
  const facts = [box(0.5), arm(0.5, 'furnace'), box(10.5), arm(10.5, 'ammo-turret'), box(20.5), arm(20.5, 'transport-belt'), box(30.5), arm(30.5, 'container'),
    box(50.5, 'firearm-magazine'), { name: 'gun-turret', type: 'ammo-turret', position: { x: 53, y: 1 } }, box(80.5)];
  facts.forEach((f, i) => h.memory.remember('at', `${f.name}@${i}`, f, now));
  const list = ownChests(h.memory);
  assert.deepEqual(list.filter((c) => !c.feeds).map((c) => c.x).sort((a, b) => a - b), [30.5, 80.5]);
  const offered = chestsWith(list, 'iron plates and firearm magazines', { x: 0, y: 0 }, 200);
  assert.match(offered, /30\.5.*80\.5/);
  assert.doesNotMatch(offered, /magazine|at (0|10|20)\.5/);
  assert.doesNotMatch(seenLying(h.memory, 'firearm magazine'), /firearm/);
  // the inserter seen by one agent, the contents by another: still a supply
  const other = fakeHands();
  other.memory.remember('at', 'a', arm(0.5, 'furnace'), now);
  const merged = mergeChests(ownChests(other.memory), [{ name: 'iron-chest', x: 0.5, y: 0.5, items: { 'iron-plate': 800 }, tick: 150 }], 200);
  assert.equal(chestsWith(merged, 'iron plate', { x: 0, y: 0 }, 200), '');
});

test('the longest item name that matches is taken', () => {
  const list = [{ name: 'iron-chest', x: 0, y: 0, items: { stone: 500 }, tick: 1 }];
  assert.equal(chestsWith(list, 'need: 1 stone furnace', { x: 0, y: 0 }, 2), '');
  assert.match(chestsWith(list, 'need: a stone furnace and 20 stone', { x: 0, y: 0 }, 2), /500 stone/);
});

test('a wait that brought some of the item is not refused after', async () => {
  let have = 0, gain = 10;
  const waiter = { wait: async () => { have += gain; return { held: false, waited: 8, idle: 0, lines: ['a', 'b'] }; } };
  const wait = withBoard(defaultTools({ waiter: waiter as never }), newBoard(), 'kit', async () => 1).tools.get('wait_until')!;
  const kit = fakeHands({ self: async () => ({ position: { x: 0, y: 0 }, inventory: [{ name: 'iron-plate', count: have }], crafting: [] }) });
  const input = { until: 'items', what: 'iron-plate', where: 'inventory', count: 170, max_seconds: 90 };
  assert.equal((await wait.run(kit.hands, input)).ok, true);
  assert.equal((await wait.run(kit.hands, input)).ok, true);
  gain = 0;
  assert.equal((await wait.run(kit.hands, input)).ok, true);
  assert.equal((await wait.run(kit.hands, input)).ok, false);
  have += 1;
  assert.equal((await wait.run(kit.hands, input)).ok, true);
});

test('reading my open request writes nothing', async () => {
  const board = newBoard();
  assert.equal(board.lastRequest('kit'), undefined);
  const r = await board.request('kit', 'need: 5 coal');
  const file = path.join((board as unknown as { dir: string }).dir, 'board.json');
  fs.utimesSync(file, 1, 1);
  assert.equal(r.ok && board.lastRequest('kit')?.id, r.ok && r.request.id);
  assert.equal(board.lastRequest('mira'), undefined);
  assert.equal(fs.statSync(file).mtimeMs, 1000);
});
