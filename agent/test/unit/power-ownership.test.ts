// Unit: what setup_power builds goes through the guarded hands, so it is recorded as placed by the agent (fuel upkeep and the
// hands guard work by who placed an entity) and a human's protected area refuses the pump like it does for the place tool.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { guardHands, powerHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { fakeHands } from './helpers.ts';

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'powerown-'));
  const board = new Board(dir);
  const own = new Ownership(dir, 'a1');
  const f = fakeHands({ place: async (name: string, position: any) => ({ ok: true, entity: { name, position, box: { left_top: { x: position.x - 1, y: position.y - 1 }, right_bottom: { x: position.x + 1, y: position.y + 1 } }, direction: 0, type: 'x' } }) }, {});
  const h = guardHands(f.hands, { board, agent: 'a1', own, mode: 'norm' });
  return { dir, board, own, f, h, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('setup_power hands: what the routine places is recorded as the agent\'s own, saved for a restart', async () => {
  const r = rig();
  const hands = powerHands(r.h);
  for (const [name, x, y] of [['offshore-pump', 57.5, 29.5], ['boiler', 58, 27.5], ['steam-engine', 61.5, 27.5], ['small-electric-pole', 64.5, 25.5]] as const) {
    assert.equal((await hands.place(name, { x, y }, { direction: 'east' })).ok, true);
  }
  assert.equal(r.own.owns('boiler', { x: 58, y: 27.5 }), true);
  assert.equal(r.own.owns('offshore-pump', { x: 57.5, y: 29.5 }), true);
  assert.equal(r.own.owns('small-electric-pole', { x: 64.5, y: 25.5 }), true);
  assert.equal(new Ownership(r.dir, 'a1').owns('steam-engine', { x: 61.5, y: 27.5 }), true); // owned-a1.json on disk
  r.done();
});

test('setup_power hands: a pump spot inside a human\'s protected area is refused with the usual reason, nothing is placed', async () => {
  const r = rig();
  await r.board.protect('ana', { x1: 50, y1: 20, x2: 70, y2: 40 }, 'my house');
  const out: any = await powerHands(r.h).place('offshore-pump', { x: 57.5, y: 29.5 }, { direction: 'south' });
  assert.equal(out.ok, false);
  assert.equal(out.refused, true);
  assert.match(out.reason, /ana/);
  assert.equal(r.f.calls.some((c) => c[0] === 'place'), false);
  assert.equal(r.own.owns('offshore-pump', { x: 57.5, y: 29.5 }), false);
  r.done();
});
