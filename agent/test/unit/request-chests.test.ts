// Unit: what an agent is told of the chests on its surface before it asks the team for an item.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';
import { CHEST_TICKS, mergeChests, type Chest } from '../../src/chests.ts';
import { noteOffers, OLD_TICKS, requestAnswer } from '../../src/request-chests.ts';
import { GAVE_TICKS } from '../../src/stocks.ts';
import { ToolRegistry } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const T = 2_000_000, HERE = { x: 0, y: 0 };
const chest = (x: number, items: Record<string, number>, more: Partial<Chest> = {}): Chest => ({ name: 'steel-chest', x, y: 0, items, tick: T - 60, ...more });

test('500 coal beside an own chest of 2400 that feeds a machine: place, count and what may be taken', () => {
  const list = [chest(28.5, { coal: 2400 }, { feeds: true })];
  assert.equal(requestAnswer(list, 'mira: need 500 coal at Vulcanus for the next rocket', HERE, T).enough, '2400 coal in the steel-chest at 28.5, 0 (seen 1 s ago; it feeds a machine: take at most 500)');
  assert.match(requestAnswer(list, 'need coal', HERE, T).enough, /take at most 600\)$/);
  assert.ok(requestAnswer(list, 'need 600 coal', HERE, T).enough);
  const more = requestAnswer(list, 'need 601 coal', HERE, T);
  assert.equal(more.enough, '');
  assert.match(more.some, /2400 coal/);
  assert.deepEqual(requestAnswer([chest(1, { 'firearm-magazine': 400 }, { feeds: true })], 'need 20 firearm magazines', HERE, T), { enough: '', some: '', offers: [] }); // a turret's supply
});

test('several chests count together; one that is enough alone comes before; numbers in the text decide which items are meant', () => {
  const list = [chest(5, { 'iron-plate': 300 }), chest(9, { 'iron-plate': 250 }), chest(50, { pipe: 80 })];
  assert.match(requestAnswer(list, 'need 550 iron plates', HERE, T).enough, /300 iron-plate .* at 5, 0 .*250 iron-plate .* at 9, 0/);
  assert.equal(requestAnswer(list, 'need 551 iron plates', HERE, T).enough, '');
  assert.doesNotMatch(requestAnswer(list, 'need 260 iron plates', HERE, T).enough, /250/);
  assert.doesNotMatch(requestAnswer(list, 'need 40 iron-plate for a pipe line', HERE, T).enough, /pipe /);
});

test('an old look is told with its age, only when nothing newer is enough, and not for ever', () => {
  const old = chest(5, { coal: 900 }, { tick: T - CHEST_TICKS - 1 }), fresh = chest(70, { coal: 900 });
  assert.match(requestAnswer([old], 'need 500 coal', HERE, T).enough, /at 5, 0 \(seen 30 min ago\)/);
  assert.match(requestAnswer([old, fresh], 'need 500 coal', HERE, T).enough, /^900 coal in the steel-chest at 70, 0/);
  assert.ok(requestAnswer([{ ...old, tick: T - OLD_TICKS }], 'need 500 coal', HERE, T).enough);
  assert.equal(requestAnswer([{ ...old, tick: T - OLD_TICKS - 1 }], 'need 500 coal', HERE, T).enough, '');
});

test('board_request: refused once with the place; a part of it is told with the request; chests of another surface do not count', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'request-chests-')), board = new Board(dir);
  let now = T;
  const tick = async () => now;
  board.surface = 'vulcanus';
  await board.chests('mira', () => [chest(28.5, { coal: 2400 }, { feeds: true })]);
  const ask = withBoard(new ToolRegistry(), board, 'mira', tick).tools.get('board_request')!, h = fakeHands().hands;
  const no = await ask.run(h, { text: 'need: 500 coal at the silo' });
  assert.equal(no.ok, false);
  assert.match(String(no.reason), /^not sent: .*2400 coal in the steel-chest at 28\.5, 0/);
  assert.equal((await ask.run(h, { text: 'need: 500 coal at the silo' })).ok, true);
  now += GAVE_TICKS; // the quarter was told: a new one
  const part = await ask.run(h, { text: 'need: 900 coal at the silo' });
  assert.match(String(part.in_chests), /a part of it lies here meanwhile: 2400 coal/);
  board.surface = 'nauvis';
  assert.equal((await withBoard(new ToolRegistry(), board, 'mira', tick).tools.get('board_request')!.run(h, { text: 'need: 500 coal here' }) as any).in_chests, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('seven asks in ten minutes share one quarter of a feeding chest, taken or not, for the whole team and after a restart', async () => {
  for (const taken of [true, false]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'request-quarter-')), h = fakeHands().hands;
    let now = T, coal = 2400, told = 0;
    const ask = async (n: number) => {
      const board = new Board(dir), who = n % 2 ? 'kit' : 'mira';
      await board.chests(who, (l) => mergeChests(l, [chest(28.5, { coal }, { feeds: true, tick: now })], now));
      const r = await withBoard(new ToolRegistry(), board, who, async () => now).tools.get('board_request')!.run(h, { text: `need: 350 coal at place ${n}` });
      const k = Number(/take at most (\d+)/.exec(JSON.stringify(r))?.[1] ?? 0);
      told += k;
      if (taken) coal -= k;
      return k;
    };
    const got: number[] = [];
    for (let n = 0; n < 7; n++) { got.push(await ask(n)); now += 60; }
    assert.deepEqual(got, [350, 250, 0, 0, 0, 0, 0]);
    assert.equal(told, 600);
    now = T + GAVE_TICKS - 1;
    assert.equal(await ask(7), 0);
    now = T + GAVE_TICKS;
    assert.equal(await ask(8), 350);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('what was told is kept through a newer look, and an old look the board had not is added with it', () => {
  const c = chest(1, { coal: 400 }, { feeds: true }), noted = noteOffers([], [{ chest: c, item: 'coal', n: 60, enough: true }], T);
  assert.deepEqual(noted[0]!.gave, { coal: { n: 60, of: 400, tick: T } });
  const later = mergeChests(noted, [chest(1, { coal: 390 }, { tick: T + 5 })], T + 5);
  assert.match(requestAnswer(later, 'need 100 coal', HERE, T + 5).some, /390 coal .* take at most 40\)$/);
});
