// Unit: the place tool's answer for a floor item: the tile, no entity to remember or hover, and more than one tile said plainly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeMakingRoom, lookingAfterPlace, type Tool } from '../../src/tools.ts';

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
