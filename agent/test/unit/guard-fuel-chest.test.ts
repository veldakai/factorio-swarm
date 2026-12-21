// Unit: coded upkeep may take fuel (coal, wood) from a chest a teammate AGENT placed, leaves its keep amount and says so on the board once
// per chest per 10 minutes; a human's chest and non-fuel items stay off limits to coded routines.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { takeCoalFromChests, COAL_CHEST_KEEP } from '../../../rig/src/routines/refuel.ts';
import { Board } from '../../src/board.ts';
import { guardHands, codedHands, FUEL_TAKE_NOTE_MS } from '../../src/hands-guard.ts';
import { upkeepHandsOf } from '../../src/upkeep.ts';
import { Ownership } from '../../src/ownership.ts';
import { fakeHands } from './helpers.ts';

const CHEST = { name: 'wooden-chest', position: { x: 10, y: 10 } };
function rig(take: (item: string) => Record<string, number> = (i) => ({ [i]: 20 }), stash: (e: any, item: string, n: number) => Promise<unknown> = async () => ({ ok: true, moved: 0 })) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuelchest-'));
  const board = new Board(dir);
  const own = new Ownership(dir, 'juno');
  const f = fakeHands({ takeFrom: async (_e: any, item: string) => ({ ok: true, taken: take(item) }), stashInto: stash });
  const clock = { t: 0 };
  const h = guardHands(f.hands, { board, agent: 'juno', own, mode: 'norm', now: () => clock.t, agentNames: ['juno', 'pax'] }) as any;
  const pax = new Ownership(dir, 'pax');
  return { dir, board, h, coded: codedHands(h) as any, pax, f, clock, lines: async () => (await board.list('lead')).messages.filter((m) => /for the boiler/.test(m.text)) };
}

test('a teammate agent\'s chest: coded take of coal is let through, is not remembered as off limits, and the board hears it once per 10 minutes', async () => {
  const r = rig();
  r.pax.record('wooden-chest', CHEST.position);
  assert.equal((await r.coded.takeFrom(CHEST, 'coal')).ok, true);
  assert.equal(r.f.calls.filter((c) => c[0] === 'takeFrom').length, 1);
  assert.equal(r.h.touches().codedSkipped, 0);
  assert.equal(r.h.spots.refused(CHEST.position), false, 'not off limits afterwards');
  assert.equal((await r.coded.takeFrom(CHEST, 'wood')).ok, true, 'wood is fuel too');
  let l = await r.lines();
  assert.equal(l.length, 1, 'one line per chest');
  assert.equal(l[0].text, 'juno took 20 coal from the chest at 10, 10 for the boiler');
  r.clock.t = FUEL_TAKE_NOTE_MS - 1; await r.coded.takeFrom(CHEST, 'coal');
  assert.equal((await r.lines()).length, 1, 'not before 10 minutes');
  r.clock.t = FUEL_TAKE_NOTE_MS; await r.coded.takeFrom(CHEST, 'coal');
  assert.equal((await r.lines()).length, 2, 'again at 10 minutes');
});

test('the take leaves the keep amount in the teammate\'s chest (through the real guard)', async () => {
  const r = rig(() => ({ coal: 300 }), async (_e, _i, n) => ({ ok: true, moved: n }));
  r.pax.record('wooden-chest', CHEST.position);
  const mem = new Memory();
  mem.remember('at', 'c', { ...CHEST, type: 'container', contents: [{ name: 'coal', count: 60 }] }, { tick: 0, wall: 0 });
  let bag = 0, put = 0;
  const hands = {
    carried: async () => bag, position: async () => ({ x: 10, y: 8 }), walkTo: async () => ({ ok: true as const }),
    takeFrom: async (e: any, item: string) => { const t = await r.coded.takeFrom(e, item); if (t.ok) bag += t.taken.coal ?? 0; return t; },
    putStacks: async (e: any, item: string, n: number) => { const t = await r.coded.stashInto(e, item, n); if (t.ok) { bag -= t.moved; put += t.moved; } return t; },
    changed: () => {}, look: async () => {},
  };
  const res = await takeCoalFromChests(hands as any, mem, { now: { tick: 0, wall: 0 }, need: 20, left: () => 60000 });
  assert.equal(put, 250, 'the bag keeps the need of 20 rounded up to one stack (50); whole stacks go back');
  assert.equal(res.carried, 50);
  assert.equal(r.h.touches().codedSkipped, 0);
});

test('the upkeep adapter returns several stacks in one call through the guarded hands, and clears the hand', async () => {
  const r = rig(undefined, async (_e, _i, n) => ({ ok: true, moved: n }));
  const hands = upkeepHandsOf(r.h);
  const out = await hands.putStacks!(CHEST, 'coal', 250);
  assert.deepEqual(out, { ok: true, moved: 250 });
  assert.deepEqual(r.f.calls.filter((c) => c[0] === 'stashInto').map((c) => c.slice(1)), [[CHEST, 'coal', 250]]);
  assert.equal(typeof hands.clearCursor, 'function');
});

test('a human\'s chest (nobody placed it) stays skipped for coded routines, as before', async () => {
  const r = rig();
  const t = await r.coded.takeFrom(CHEST, 'coal');
  assert.equal(t.ok, false);
  assert.match(t.reason, /coded routine/);
  assert.equal(r.f.calls.filter((c) => c[0] === 'takeFrom').length, 0);
  assert.equal(r.h.touches().codedSkipped, 1);
  assert.equal((await r.lines()).length, 0);
});

test('iron plates from a teammate agent\'s chest stay skipped for coded routines; the model with a reason is unchanged', async () => {
  const r = rig();
  r.pax.record('wooden-chest', CHEST.position);
  const t = await r.coded.takeFrom(CHEST, 'iron-plate');
  assert.equal(t.ok, false);
  assert.match(t.reason, /coded routine/);
  assert.equal(r.f.calls.filter((c) => c[0] === 'takeFrom').length, 0);
  assert.equal((await r.lines()).length, 0);
  // the model's own take of coal still needs a reason (norm), as before
  const m = await r.h.takeFrom(CHEST, 'coal');
  assert.equal(m.ok, false);
  assert.equal(m.thinkFirst, true);
});

test('without agentNames the teammate\'s chest is skipped as before', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuelchest-'));
  const f = fakeHands({});
  const h = guardHands(f.hands, { board: new Board(dir), agent: 'juno', own: new Ownership(dir, 'juno'), mode: 'norm' }) as any;
  new Ownership(dir, 'pax').record('wooden-chest', CHEST.position);
  assert.equal((await codedHands(h).takeFrom(CHEST, 'coal')).ok, false);
});
