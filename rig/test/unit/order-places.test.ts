import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Board } from '../../../agent/src/board.ts';
import { orderCheck, orderCommand } from '../../src/lead-cmd.ts';
import { mismatch, parsePlaces, placeLine, recentTouches, type PlaceRead, type Seen } from '../../src/order-places.ts';

const xy = (t: string) => parsePlaces(t).map((p) => [p.x, p.y]);

test('parsePlaces reads the ways a place is written', () => {
  assert.deepEqual(xy('go to 12,-3 then -79.5,137.5 and 4.5, 1.5.'), [[12, -3], [-79.5, 137.5], [4.5, 1.5]]);
  assert.deepEqual(xy('turrets at 1,2; 3,4; -5, 6'), [[1, 2], [3, 4], [-5, 6]]);
  assert.deepEqual(xy('the belt at x -79.5, up to y 142'), [[-79.5, 142]]);
  assert.deepEqual(xy('the drill at 16,204 (30,-40)'), [[16, 204], [30, -40]]);
  assert.deepEqual(xy('area -150,100,-40,200'), [[-150, 100], [-40, 200]]);
});

test('parsePlaces takes no numbers for places', () => {
  for (const t of ['make 1,400 plates', 'keep 10,000 ore', '500 to 1000', 'counts 1, 2, 3', 'build 3, 4 furnaces', 'order p4322, 40 plates', 'x -150..-40, y > 100', 'x 5 is wrong, y is 3', 'version 2.1.28']) assert.deepEqual(xy(t), [], t);
});

test('parsePlaces caps at 12 and keeps the planet and the words before', () => {
  assert.equal(parsePlaces(Array.from({ length: 15 }, (_, i) => `at ${i},-1`).join(' ')).length, 12);
  const [p] = parsePlaces('On Vulcanus: fix the inserter at 4.5,1.5');
  assert.equal(p!.planet, 'vulcanus');
  assert.match(p!.before, /inserter at $/);
});

test('parsePlaces: a planet named in passing counts in its own sentence only', () => {
  const planets = (t: string) => parsePlaces(t).map((p) => p.planet);
  assert.deepEqual(planets('Vulcanus: circuits run on nauvis again. Collect them from 76.5,108.5.'), ['vulcanus']);
  assert.deepEqual(planets('Vulcanus: take 1.5,2.5. On nauvis the pad is at 26,138. Then go to 3.5,4.5.'), ['vulcanus', 'nauvis', 'vulcanus']);
  assert.deepEqual(planets('Nauvis: go to 1.5,2.5.\nVulcanus: wait. Then go to 3.5,4.5.'), ['nauvis', 'vulcanus']);
  assert.deepEqual(planets('go to 1.5,2.5'), [undefined]);
});

const belt = (items: string[]): Seen => ({ n: 'transport-belt', x: 4.5, y: 1.5, on: true, d: 'north', lanes: [items, []] });

test('mismatch warns about another thing, material or nothing to take', () => {
  assert.match(mismatch('set the filter inserter at ', [belt(['coal'])])!, /"inserter" named, but transport-belt/);
  assert.match(mismatch('join the iron belt at ', [belt(['plastic-bar'])])!, /carries plastic-bar/);
  assert.equal(mismatch('join the coal belt at ', [belt(['coal'])]), undefined);
  assert.equal(mismatch('build an inserter at ', []), undefined);
  assert.match(mismatch('take the pipe at ', [])!, /none there/);
  assert.match(mismatch('pick up everything at ', [])!, /nothing there/);
});

const worm = (dist: number): PlaceRead => ({ surface: 'nauvis', seen: true, things: [], worm: { n: 'big-worm-turret', x: 4, y: 253, reach: 38, dist }, spawners: 0 });

test('a line says what is there, the danger and the last touch', () => {
  const [p] = parsePlaces('the inserter at 4.5,1.5');
  const touches = [{ agent: 'kit', act: 'place', entity: 'pipe', x: 4.5, y: 2.5, at: 1000 }];
  const line = placeLine(p!, { ...worm(38), things: [belt(['coal'])] }, touches, 61_000);
  assert.equal(line, '4.5,1.5: WARNING "inserter" named, but transport-belt there | transport-belt north [L coal | R -] | DANGER: big-worm-turret at 4,253 reach 38 covers it | kit place pipe at 4.5,2.5 60s ago');
  assert.equal(placeLine(p!, { surface: 'nauvis', seen: false }, [], 0), '4.5,1.5: not seen');
});

test('a worm over a named place holds the order back, --anyway and --check act as said', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'order-places-')), board = new Board(dir);
  const o = { agent: 'kit', texts: ['go to 4,215'], add: false, alarms: [], check: false, anyway: false };
  const look = async () => [worm(38)];
  const open = () => board.read().filter((x) => x.closedAt === undefined).length;
  assert.equal((await orderCommand(board, o, look, [])).held, true);
  assert.equal(open(), 0);
  assert.match((await orderCommand(board, { ...o, check: true }, look, [])).lines.join('\n'), /--anyway\nnothing was sent/);
  assert.equal(open(), 0);
  assert.equal((await orderCommand(board, { ...o, anyway: true }, look, [])).held, false);
  assert.equal(open(), 1);
  assert.equal((await orderCheck('kit', o.texts, async () => [worm(38.1)], [])).held, false);
  assert.match((await orderCheck('kit', o.texts, async () => { throw new Error('no client'); }, [])).lines[0]!, /not checked: no client/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('recentTouches keeps the last five minutes, the boundary included', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'order-places-')), f = path.join(dir, 'events.jsonl');
  const t = (at: number) => JSON.stringify({ kind: 'touch', agent: 'a', act: 'mine', entity: 'pipe', x: 0, y: 0, at });
  fs.writeFileSync(f, [t(0), t(1), '{"kind":"other"}', t(300_000)].join('\n') + '\n');
  assert.deepEqual(recentTouches(f, 300_001).map((x) => x.at), [1, 300_000]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a worm on nauvis does not flag or hold an order to an agent on gleba; on nauvis it still does', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'order-places-')), board = new Board(dir);
  // the text names nauvis in passing only
  const o = { agent: 'kit', texts: ['Science goes to nauvis. Set the pad at 4,215.'], add: false, alarms: [], check: true, anyway: false };
  const look = async (places: { planet?: string }[]) => places.map((p): PlaceRead => (p.planet === 'nauvis' ? worm(38) : { surface: p.planet!, seen: true, things: [] }));
  const lines = async () => (await orderCommand(board, o, look, [])).lines.join('\n');
  assert.match(await lines(), /DANGER/);
  board.surface = 'gleba';
  await board.moved('kit');
  assert.doesNotMatch(await lines(), /DANGER/);
  assert.equal((await orderCommand(board, { ...o, check: false }, look, [])).held, false);
  board.surface = 'nauvis';
  await board.moved('kit');
  assert.match(await lines(), /DANGER/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('parsePlaces: a planet right after the place counts, and the agent planet beats a passing mention', () => {
  const planets = (t: string, on?: string) => parsePlaces(t, 12, on).map((p) => p.planet);
  assert.deepEqual(planets('Packs go to nauvis. Stand at 226.5,300.5 on gleba.'), ['gleba']);
  assert.deepEqual(planets('Packs go to nauvis. Stand at 222,300.', 'gleba'), ['gleba']);
  assert.deepEqual(planets('Nauvis: go to 1.5,2.5.', 'gleba'), ['nauvis']);
});
