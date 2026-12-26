// An agent far off is not taken off its work for an attack that turrets and robots deal with (board.ts, tended). Places and agents of
// 2026-12-26: kit at the front called 470 tiles to 137, 146 (robots there), juno 480 tiles to the coal mine at -755, -262 (none).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, type AlertKind, type Standing } from '../../src/board.ts';

const HIT = 'entity_under_attack', FELL = 'entity_destroyed';
type Spot = { x: number; y: number };
const BASE = { x: 137, y: 146 }, MINE = { x: -755, y: -262 }, FRONT = { x: -335, y: 79 }, NORTH = { x: -332, y: 56 };
/** n lasers with power in rows of 8 round the place. */
const lasers = (at: Spot, n: number) => Array.from({ length: n }, (_, i) => ({ x: at.x - 10 + 3 * (i % 8), y: at.y - 4 - 3 * Math.floor(i / 8), tick: 1, power: true }));
const port = (at: Spot) => [{ name: 'roboport', x: at.x + 30, y: at.y + 30 }];
const stand = (p: Spot, o: Partial<Standing> = {}): Standing => ({ ...p, alive: true, armed: true, armour: true, health: 1, ...o });
async function withBoard(f: (b: Board, clock: { t: number }) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tended-')), clock = { t: 1_000_000 };
  try { await f(new Board(dir, { now: () => clock.t }), clock); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
/** One agent far off looks at one alert. */
async function look(b: Board, type: AlertKind, name: string, at: Spot, tick: number, stands: ({ name: string } & Spot)[] = [], who: Standing = stand(FRONT)) {
  await b.standing('kit', who);
  return (await b.attackLook('kit', [{ type, name, tick, ...at, ...(stands.length ? { stands } : {}) }], who)).verdicts[0]!;
}
const said = async (b: Board) => (await b.list('operator')).messages.map((m) => m.text).filter((t) => t.startsWith('Nobody walks'));

test('robots and turrets there: a drill falls and the agent 470 tiles off is not called, one line says why', () => withBoard(async (b, clock) => {
  await b.laserLooks('otto', lasers(BASE, 32));
  const v = await look(b, FELL, 'electric-mining-drill', BASE, 100, port(BASE));
  assert.deepEqual([v.call, v.by], [false, '']);
  clock.t += 3000;
  assert.equal((await look(b, HIT, 'laser-turret', BASE, 280, port(BASE))).call, false);
  assert.deepEqual(await said(b), ['Nobody walks more than 200 tiles to the attack at 137, 146: 32 working turrets still reach it, and a roboport of ours covers it so its robots can mend.']);
}));

test('no roboport: eight turrets, lasers and a drill fall at the coal mine, and juno 480 tiles off is called', () => withBoard(async (b) => {
  await b.laserLooks('otto', lasers(MINE, 10));
  await look(b, FELL, 'laser-turret', { x: MINE.x - 10, y: MINE.y - 4 }, 100, [], stand(NORTH));
  assert.equal((await look(b, FELL, 'electric-mining-drill', MINE, 200, [], stand(NORTH))).call, true);
  assert.deepEqual(await said(b), []);
}));

test('no robots known there: the same place as the base without its roboport calls', () => withBoard(async (b) => {
  await b.laserLooks('otto', lasers(BASE, 32));
  assert.equal((await look(b, FELL, 'electric-mining-drill', BASE, 100)).call, true);
}));

test('the turrets fall under 8 after the line: the far agent is called', () => withBoard(async (b, clock) => {
  const l = lasers(BASE, 10);
  await b.laserLooks('otto', l);
  assert.equal((await look(b, FELL, 'electric-mining-drill', BASE, 100, port(BASE))).call, false);
  let call = false;
  for (let i = 0; i < 3; i++) { clock.t += 3000; call = (await look(b, FELL, 'laser-turret', l[i]!, 300 + i * 180, port(BASE))).call; }
  assert.equal(call, true);
}));

test('a player is hit there: the far agent is called', () => withBoard(async (b, clock) => {
  await b.laserLooks('otto', lasers(BASE, 32));
  assert.equal((await look(b, FELL, 'electric-mining-drill', BASE, 100, port(BASE))).call, false);
  clock.t += 3000;
  assert.equal((await look(b, HIT, 'character', BASE, 280, port(BASE))).call, true);
}));
