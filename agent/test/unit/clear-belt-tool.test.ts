// Unit: clear_belt through the guarded hands and the board, as a live agent calls it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

test('clear_belt works through the guard and the board', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clear-'));
  try {
    const did: string[] = [];
    const f = fakeHands({ pickUpEntity: async () => { did.push('up'); return { ok: true, gained: {} }; }, place: async () => { did.push('place'); return { ok: true, entity: {} }; } } as never);
    Object.assign(f.hands, {
      name: 'a1',
      bridge: { raw: async () => ({ ok: true, result: JSON.stringify({ path: [{ x: 0.5, y: 0.5, name: 'transport-belt', d: 4 }], load: { coal: 8 } }) }) },
    });
    const board = new Board(dir), own = new Ownership(dir, 'a1');
    const hands = guardHands(f.hands, { board, agent: 'a1', own, mode: 'norm', say: Object.assign(async () => {}, { flush: async () => {}, drain: async () => {} }), agentNames: [] });
    const { tools } = withBoard(defaultTools(), board, 'a1', async () => 100, own);
    const r = await tools.get('clear_belt')!.run(hands, { from_x: 0.5, from_y: 0.5, to_x: 3.5, to_y: 0.5, reason: 'coal on the ore belt' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(did, ['up', 'place']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
