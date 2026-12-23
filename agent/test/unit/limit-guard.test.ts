// limit_chest goes through the guard: claims, the ownership record, the chat notice and read-only hands.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { guardHands, readOnlyHands } from '../../src/hands-guard.ts';
import { limitChestTool } from '../../src/limit-tool.ts';
import { Ownership } from '../../src/ownership.ts';
import { fakeHands } from './helpers.ts';

const CHEST = { name: 'wooden-chest', position: { x: 10, y: 10 } };
const input = (reason = '') => ({ name: CHEST.name, x: 10, y: 10, slots: '4', reason });

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'limitguard-'));
  const board = new Board(dir);
  const said: string[] = [];
  // The window already shows 4 open slots, so the gesture reads it and clicks nothing.
  const f = fakeHands({ openEntity: async () => ({ ok: true, opened: { ...CHEST, type: 'container', limit: 4, inventories: { contents: { size: 16, items: [] } } } }) });
  const h = guardHands(f.hands, { board, agent: 'juno', own: new Ownership(dir, 'juno'), mode: 'norm', say: async (l) => { said.push(l); } });
  const opened = () => f.calls.filter((c) => c[0] === 'openEntity').length;
  return { dir, board, h, f, said, opened, pax: new Ownership(dir, 'pax') };
}

test('a claim of another agent refuses the limit and no window is opened', async () => {
  const r = rig();
  await r.board.claimArea('pax', { x1: 0, y1: 0, x2: 20, y2: 20 }, 'smelting');
  const res = await limitChestTool.run(r.h, input()) as any;
  assert.equal(res.ok, false);
  assert.equal(res.refused, true);
  assert.equal(r.opened(), 0);
});

test("a teammate's chest: the reason reaches the chat notice and the touch record", async () => {
  const r = rig();
  r.pax.record(CHEST.name, CHEST.position);
  const res = await limitChestTool.run(r.h, input('it takes all the plates')) as any;
  assert.equal(res.ok, true);
  assert.equal(r.said.length, 1);
  assert.match(r.said[0], /^juno: set limit on the .*it takes all the plates$/);
  assert.deepEqual(r.board.events('touch').map((e) => [e.act, e.group, e.owner, e.reason]), [['set_limit_on', 'changing', 'pax', 'it takes all the plates']]);
});

test("a limit the chest cannot take is not told in chat", async () => {
  const r = rig();
  r.pax.record(CHEST.name, CHEST.position);
  const res = await limitChestTool.run(r.h, { ...input('it takes all the plates'), slots: '17' }) as any;
  assert.equal(res.ok, false);
  assert.equal(r.opened(), 1);
  assert.deepEqual(r.said, []);
  assert.deepEqual(r.board.events('touch'), []);
});

test('read-only hands refuse and open nothing', async () => {
  const r = rig();
  const res = await limitChestTool.run(readOnlyHands(r.f.hands), input()) as any;
  assert.equal(res.ok, false);
  assert.equal(res.refused, true);
  assert.equal(r.opened(), 0);
});
