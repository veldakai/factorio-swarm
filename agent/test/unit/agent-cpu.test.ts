// What an agent's program goes through again and again stays small: counted in reads, not in milliseconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Burn } from '../../../rig/src/routines/refuel.ts';
import { Board } from '../../src/board.ts';
import { factsOf } from '../../src/details.ts';
import { knownStanding, lookedAt, seenAnchors } from '../../src/losses.ts';
import { makeUpkeep, type UpkeepHands } from '../../src/upkeep.ts';

class Counted extends Memory {
  passes: Record<string, number> = {};
  override keys(kind: string): string[] { this.passes[kind] = (this.passes[kind] ?? 0) + 1; return super.keys(kind); }
}
const now = { tick: 1000, wall: 0 };

test('a step goes through what was placed as often with 12 boilers as with 2', async () => {
  const passes = async (boilers: number) => {
    const memory = new Counted();
    for (let n = 0; n < boilers; n++) memory.remember('at', `boiler ${n}`, { name: 'boiler', type: 'boiler', position: { x: 10.5 + 4 * n, y: 20 }, status: 'working', fuel: [{ name: 'coal', count: 40 }] }, now);
    for (let n = 0; n < 50; n++) memory.remember('placed', `belt ${n}`, { name: 'transport-belt', position: { x: n + 0.5, y: 0.5 } }, now);
    const hands: UpkeepHands = {
      guiOpen: async () => false, cursor: async () => null, position: async () => ({ x: 0, y: 0 }), carried: async () => 100, walkTo: async () => ({ ok: true }),
      takeFrom: async () => ({ ok: false, reason: 'no' }), changed: () => {}, round: async () => ({ ok: false, reason: 'no' }) as never,
    };
    const burn: Burn = { watts: () => 0, joules: () => 4e6 } as unknown as Burn;
    await makeUpkeep({ memory, tick: async () => 1000, hands, burn, now: () => 0 }).step();
    return memory.passes.placed ?? 0;
  };
  const few = await passes(2);
  assert.ok(few > 0);
  assert.equal(await passes(12), few);
});

test('a board call that changes nothing leaves the file as it is, one that does writes it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpu-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const board = new Board(dir, { now: () => 1e6 }), ino = () => fs.statSync(path.join(dir, 'board.json')).ino;
  await board.post('smelt iron');
  await board.seenAll();
  const before = ino();
  await board.seenAll();
  await board.plans();
  assert.equal(ino(), before);
  await board.post('smelt copper');
  assert.notEqual(ino(), before);
  assert.equal((await new Board(dir, { now: () => 1e6 }).list('a')).tasks.length, 2);
});

test('what many looks say alike is told once, with the newest tick, and nothing that was known is lost', () => {
  const memory = new Memory(), at = { x: 3.5, y: 4.5 }, rect = { left_top: { x: -20, y: -10 }, right_bottom: { x: 20, y: 10 } };
  for (let k = 0; k < 300; k++) memory.remember('around', `look ${k}`, { rect, entities: [{ name: 'transport-belt', position: at, direction: k < 200 ? 4 : 8 }, { name: 'gun-turret', position: { x: 0, y: 0 }, direction: 0 }] }, { tick: k, wall: 0 });
  memory.remember('at', 'lab', { name: 'lab', position: { x: 9, y: 9 }, status: 'working' }, { tick: 50, wall: 0 });
  assert.deepEqual(factsOf(memory).filter((f) => f.name === 'transport-belt').map((f) => [f.direction, f.tick]), [[4, 199], [8, 299]]);
  assert.equal(lookedAt(memory, 'transport-belt', at).direction, 8);
  assert.deepEqual(lookedAt(memory, 'fast-transport-belt', at), {});
  const places = (list: readonly { name?: string; x: number; y: number; worked?: number }[]) => [...new Set(list.map((p) => `${p.name} ${p.x},${p.y} ${p.worked}`))].sort();
  assert.deepEqual(places(knownStanding(memory)), places(seenAnchors(memory)));
  assert.equal(knownStanding(memory).length, 4, 'the belt faced two ways');
});
