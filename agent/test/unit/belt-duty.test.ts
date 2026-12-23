import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beltDuty, GAP_TICKS, type BeltHands } from '../../src/belt-duty.ts';
import { Board } from '../../src/board.ts';
import type { End } from '../../../rig/src/belt-junk.ts';

const jam: End = { tail: [{ x: 0.5, y: -58, items: ['iron-ore'] }], takers: [{ name: 'boiler', x: 0, y: -56, takes: [], waiting: true }], sources: [{ name: 'inserter', x: 9, y: -58, from: 'wooden-chest', items: ['iron-ore'] }] };

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'belt-duty-'));
  const board = new Board(dir);
  let tick = 0;
  const cleared: unknown[] = [];
  const hands: BeltHands = {
    ends: async () => [jam],
    self: async () => ({ position: { x: 0, y: 0 }, opened: 'none', cursor: null }),
    combat: async () => ({ tick: 0, health: 250, enemies: [], alerts: [] }) as never,
    walkTo: async () => ({ ok: true }),
    clear: async (a, z) => { cleared.push([a, z]); return { ok: true } as never; },
  };
  const duty = beltDuty({ agent: 'bj1', hands, board, tick: async () => tick, trouble: () => false });
  return { dir, board, duty, cleared, pass: (t: number) => { tick += t; } };
}

test('clears the jam and says so on the board; a second clog becomes one team job, not another clearing', async () => {
  const r = rig();
  const first = await r.duty();
  assert.equal(first!.ran, true);
  assert.equal(r.cleared.length, 1);
  const msgs = (await r.board.list('bj2')).messages.map((m) => m.text);
  assert.deepEqual(msgs, ['Belt unblocked at 0.5, -58: took iron-ore off (boiler was waiting); it comes from the inserter at 9, -58 (from wooden-chest).']);
  assert.equal(await r.duty(), undefined, 'not again before the gap');
  r.pass(GAP_TICKS);
  const second = await r.duty();
  assert.match(second!.line, /Stop the source of iron-ore .*ends at 0.5, -58: .*inserter at 9, -58/);
  assert.equal(r.cleared.length, 1);
  assert.equal((await r.board.allTasks('bj1')).filter((t) => t.state === 'open').length, 1);
  fs.rmSync(r.dir, { recursive: true, force: true });
});

test('one holder: a teammate with the claim keeps the others off', async () => {
  const r = rig();
  await r.board.claimFuel('bj2', ['belt-junk'], 60_000);
  assert.equal(await r.duty(), undefined);
  assert.equal(r.cleared.length, 0);
  fs.rmSync(r.dir, { recursive: true, force: true });
});
