// A tool walks a long way to a thing of ours on its own (tools.ts walkingFirst, own-places.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { walkingFirst, type Tool } from '../../src/tools.ts';
import { ownPlaces, type OwnPlaces } from '../../src/own-places.ts';
import { Board } from '../../src/board.ts';
import type { Chest } from '../../src/chests.ts';
import { Memory } from '../../../rig/src/memory.ts';

const ctx = { signal: new AbortController().signal };
const places = (mine: boolean, nearer?: string): OwnPlaces => ({ own: async () => mine, nearer: async () => nearer });

/** Hands that walk in a straight line to where they are told, or stop at `stop`; the tool works once within 5 tiles. */
function rig(o: { places?: OwnPlaces; stop?: { x: number; why: string }; nests?: { x: number; y: number }[]; name?: string; note?: string } = {}) {
  let x = 0;
  const walks: unknown[][] = [];
  const h = {
    ...(o.places ? { places: o.places } : {}),
    looks: { memory: { recall: () => ({ value: { nests: o.nests ?? [] } }) } },
    self: async () => ({ position: { x, y: 0 } }),
    walkTo: async (p: { x: number; y: number }, ...rest: unknown[]) => {
      walks.push([p, ...rest]);
      if (o.stop) { x = o.stop.x; return { ok: false, reason: o.stop.why, position: { x, y: 0 } }; }
      x = p.x;
      return { ok: true, position: { x, y: 0 }, ...(o.note ? { note: o.note } : {}) };
    },
  } as any;
  const inner = { name: o.name ?? 'open_entity', description: '', input_schema: {} as any, run: async (_h: unknown, i: any) => (Math.abs(x - i.x) < 5 ? { ok: true } : { ok: false, reason: 'out of reach' }) } as Tool;
  const tool = walkingFirst(inner, 'out of reach');
  return { walks, run: (to: number) => tool.run(h, { name: 'iron-chest', x: to, y: 0 }, ctx) as Promise<any> };
}

test('a thing of ours is walked to from up to 800 tiles, with a whole walk of time', async () => {
  const a = rig({ places: places(true) });
  const r = await a.run(800);
  assert.equal(r.ok, true);
  assert.deepEqual(a.walks, [[{ x: 800, y: 0 }, 4, 110_000]]);
  const b = rig({ places: places(true) });
  assert.match((await b.run(801)).reason, /801 tiles \(at most 250, or 800 to a thing of ours: this is farther\)/);
  assert.equal(b.walks.length, 0);
});

test('a far place where nothing of ours is known is refused with the reason', async () => {
  const a = rig({ places: places(false) });
  assert.match((await a.run(281)).reason, /^too far to walk first: 281 tiles \(at most 250, or 800 to a thing of ours: none is known there\)/);
  assert.equal(a.walks.length, 0);
});

test('a way past a nest: refused when one walk cannot go round it, walked round when it can', async () => {
  const wall = Array.from({ length: 41 }, (_, i) => ({ x: 300, y: (i - 20) * 40 }));
  const a = rig({ places: places(true), nests: wall });
  assert.match((await a.run(600)).reason, /600 tiles and the way passes a nest at 300,-?\d+ that one walk cannot go round/);
  assert.equal(a.walks.length, 0);
  const b = rig({ places: places(true), nests: [{ x: 300, y: 0 }], note: 'went round the nest at 300,0 to keep clear' });
  const r = await b.run(600);
  assert.equal(r.ok, true);
  assert.match(r.walk_note, /went round the nest/);
});

test('the seconds of a walk are named over 100 tiles, not at 100', async (t) => {
  let now = 0;
  t.mock.method(Date, 'now', () => (now += 7000));
  assert.equal((await rig().run(101)).walked.seconds, 7);
  assert.equal((await rig().run(100)).walked.seconds, undefined);
});

test('a long walk that is cut says how far it came and that the same call goes on', async (t) => {
  let now = 0;
  t.mock.method(Date, 'now', () => (now += 30_000));
  const r = await rig({ places: places(true), stop: { x: 300, why: 'stopped: under attack' } }).run(700);
  assert.equal(r.reason, 'could not walk there first: stopped: under attack; came 300 tiles in 30 s, the same call goes on from here');
  assert.equal(r.tiles_from_target, 400);
  const stuck = await rig({ places: places(true), stop: { x: 0, why: 'no path' } }).run(700);
  assert.equal(stuck.reason, 'could not walk there first: no path');
});

test('a nearer chest is named for take_from, in the answer and in the refusal, and not for other tools', async () => {
  const near = '50 iron-plate seen in the iron-chest at 10,0, 10 tiles from where you were';
  assert.equal((await rig({ name: 'take_from', places: places(true, near) }).run(600)).nearer_chest, near);
  assert.equal((await rig({ name: 'take_from', places: places(false, near) }).run(600)).nearer_chest, near);
  assert.equal((await rig({ places: places(true, near) }).run(600)).nearer_chest, undefined);
});

test('ours: what is remembered or written on the board, never a nest or an ore', async () => {
  const board = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'long-walks-')));
  await board.chests('kit', () => [
    { name: 'iron-chest', x: 700, y: 0, items: { 'iron-plate': 200 }, tick: 100 },
    { name: 'wooden-chest', x: 40, y: 0, items: { 'iron-plate': 30 }, tick: 100 },
  ]);
  const memory = new Memory();
  memory.remember('placed', 'a', { name: 'stone-furnace', position: { x: 400, y: 0 } }, { tick: 1, wall: 1 });
  memory.remember('at', 'b', { name: 'biter-spawner', type: 'unit-spawner', position: { x: 500, y: 0 } }, { tick: 1, wall: 1 });
  const p = ownPlaces({ agent: 'mira', memory, board, tick: async () => 200 });
  assert.equal(await p.own('iron-chest', { x: 700, y: 0 }), true);
  assert.equal(await p.own('stone-furnace', { x: 401, y: 0 }), true);
  assert.equal(await p.own(undefined, { x: 400, y: 0 }), true);
  assert.equal(await p.own('stone-furnace', { x: 403, y: 0 }), false);
  assert.equal(await p.own(undefined, { x: 500, y: 0 }), false);
  assert.equal(await p.own('iron-ore', { x: 700, y: 0 }), false);
  assert.equal(await p.nearer({ x: 700, y: 0 }, { x: 0, y: 0 }), '30 iron-plate seen in the wooden-chest at 40,0, 40 tiles from where you were');
  assert.equal(await p.nearer({ x: 40, y: 0 }, { x: 0, y: 0 }), undefined);
  // Only the item asked for: the far chest holds more iron, copper is what is wanted.
  await board.chests('kit', () => [
    { name: 'iron-chest', x: 700, y: 0, items: { 'iron-plate': 200, 'copper-plate': 20 }, tick: 100 },
    { name: 'wooden-chest', x: 40, y: 0, items: { 'iron-plate': 30 }, tick: 100 },
    { name: 'steel-chest', x: 90, y: 0, items: { 'copper-plate': 60 }, tick: 100 },
  ] as Chest[]);
  assert.match((await p.nearer({ x: 700, y: 0 }, { x: 0, y: 0 }, 'copper-plate'))!, /^60 copper-plate seen in the steel-chest at 90,0/);
  assert.equal(await p.nearer({ x: 700, y: 0 }, { x: 0, y: 0 }, 'steel-plate'), undefined);
});
