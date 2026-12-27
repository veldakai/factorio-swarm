// Unit: the place tool's answer for a floor item: the tile, no entity to remember or hover, and more than one tile said plainly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { guardHands, TILE_ITEMS } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { placeMakingRoom, lookingAfterPlace, type Tool } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const laying = (laid: number) => ({ place: async () => ({ ok: true, entity: { name: 'landfill', position: { x: 1.5, y: 1.5 } }, tile: { name: 'landfill', was: 'water', laid, x: 1.5, y: 1.5 } }) }) as any;

test('place: a laid tile answers with the tile, not an entity', async () => {
  const r = await placeMakingRoom(laying(1), 'landfill', { x: 1.5, y: 1.5 }, undefined) as any;
  assert.deepEqual(r, { ok: true, tile: { name: 'landfill', was: 'water', laid: 1, x: 1.5, y: 1.5 } });
});

test('place: more than one tile laid is said', async () => {
  const r = await placeMakingRoom(laying(4), 'landfill', { x: 1.5, y: 1.5 }, undefined) as any;
  assert.match(r.note, /^4 landfill were laid/);
});

test('place: a laid tile is not hovered afterwards', async () => {
  let looked = 0;
  const tool = lookingAfterPlace({ run: async () => ({ ok: true, tile: {} }) } as unknown as Tool);
  await tool.run({ looks: { at: async () => { looked++; return { ok: false }; } } } as any, { item: 'landfill', x: 1, y: 1 }, {} as any);
  assert.equal(looked, 0);
});

test('place: landfill beside a teammate\'s transport-belt records nothing and refuses nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tile-'));
  try {
    const board = new Board(dir), own = new Ownership(dir, 'a1'), said: string[] = [];
    const belt = { name: 'transport-belt', type: 'transport-belt', position: { x: 11.5, y: 10.5 }, box: { left_top: { x: 11.1, y: 10.1 }, right_bottom: { x: 11.9, y: 10.9 } } };
    new Ownership(dir, 'a2').record(belt.name, belt.position);
    const f = fakeHands({
      nearby: async () => [belt],
      place: async () => ({ ok: true, entity: { name: 'landfill', position: { x: 10.5, y: 10.5 } }, tile: { name: 'landfill', was: 'water', laid: 1, x: 10.5, y: 10.5 } }),
    });
    const h = guardHands(f.hands, { board, agent: 'a1', own, mode: 'norm', say: async (t: string) => { said.push(t); } }) as any;
    for (const item of ['landfill', 'concrete']) {
      const r = await h.place(item, { x: 10.5, y: 10.5 });
      assert.equal(r.ok, true, JSON.stringify(r));
    }
    assert.deepEqual([board.events('touch'), said, own.owns('landfill', { x: 10.5, y: 10.5 })], [[], [], false]);
    assert.ok(TILE_ITEMS.has('landfill'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
