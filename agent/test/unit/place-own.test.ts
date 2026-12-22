// Unit: the place tool when the spot is not free (own character on it, another thing on it, an item lying there), where a drill
// drops, and the claim holder at its own chest.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { guardTools } from '../../src/board-tools.ts';
import { defaultTools, dropTile } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const SPOT = { x: 10.5, y: 10.5 };
const box = (x: number, y: number, h = 0.5) => ({ left_top: { x: x - h, y: y - h }, right_bottom: { x: x + h, y: y + h } });
const me = (x: number, y: number) => ({ name: 'character', type: 'character', position: { x, y }, box: box(x, y, 0.2), direction: 0, minable: false, dist: 0 });
const placeTool = () => defaultTools().get('place')!;
/** place fails until `opens` returns true (called once per attempt). */
function rig(nearby: any[], opens: () => boolean, self = SPOT) {
  const walks: any[] = [];
  const f = fakeHands({
    self: async () => ({ ...fakeHands().hands && {}, position: self, reach: { build: 10, reach: 10, resource: 2.7 } }),
    nearby: async () => nearby,
    walkTo: async (p: any) => { walks.push(p); if (opens.length === 0) { /* no-op */ } self = p; return { ok: true, position: p }; },
    place: async () => (opens() ? { ok: true, entity: { name: 'wooden-chest', position: SPOT } } : { ok: false, reason: 'not placed (blocked or out of reach)' }),
  });
  return { h: f.hands as any, walks, calls: f.calls };
}

test('own character on the spot: place steps aside to a free tile in reach, then places', async () => {
  let walked = false;
  const r0 = rig([me(SPOT.x, SPOT.y)], () => walked);
  const h = r0.h;
  const w = h.walkTo; h.walkTo = async (...a: any[]) => { walked = true; return w(...a); };
  const r = await placeTool().run(h, { item: 'wooden-chest', x: SPOT.x, y: SPOT.y }) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.stepped_aside, true);
  assert.equal(r0.walks.length, 1);
  const to = r0.walks[0];
  assert.ok(Math.hypot(to.x - SPOT.x, to.y - SPOT.y) >= 1.9 && Math.hypot(to.x - SPOT.x, to.y - SPOT.y) <= 3.1, 'within build reach but off the spot');
});

test("place never steps onto another drill's drop tile", async () => {
  // a burner drill facing east at 14, 10.5 drops at tile 15, 10: every ring tile on that tile is skipped; the rest are fine
  const drill = { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 14, y: 11 }, box: box(14, 11, 1), direction: 2, minable: true, dist: 3 };
  const drop = dropTile('burner-mining-drill', drill.position, 'east')!;
  let walked = false;
  const r0 = rig([me(SPOT.x, SPOT.y), drill], () => walked);
  const w = r0.h.walkTo; r0.h.walkTo = async (...a: any[]) => { walked = true; return w(...a); };
  await placeTool().run(r0.h, { item: 'wooden-chest', x: SPOT.x, y: SPOT.y });
  for (const t of r0.walks) assert.notDeepEqual([Math.floor(t.x), Math.floor(t.y)], [Math.floor(drop.x), Math.floor(drop.y)]);
  for (const t of r0.walks) assert.ok(!(t.x > 13 && t.x < 15 && t.y > 10 && t.y < 12), 'not onto the drill itself');
});

test('blocked by another entity: the failure names it and where', async () => {
  const furnace = { name: 'stone-furnace', type: 'furnace', position: { x: 10.5, y: 10.5 }, box: box(10.5, 10.5, 1), direction: 0, minable: true, dist: 0 };
  const r0 = rig([me(30, 30), furnace], () => false);
  const r = await placeTool().run(r0.h, { item: 'wooden-chest', x: SPOT.x, y: SPOT.y }) as any;
  assert.equal(r.ok, false);
  assert.match(r.reason, /blocked by stone-furnace at 10\.5, 10\.5/);
  assert.deepEqual(r.blocked_by, ['stone-furnace at 10.5, 10.5']);
  assert.equal(r0.walks.length, 0, 'it did not move for something else');
});

test('rubble of a destroyed building is not blamed for a failed placement', async () => {
  const rubble = { name: 'small-electric-pole-remnants', type: 'corpse', position: SPOT, box: box(10.5, 10.5), direction: 0, minable: false, dist: 0 };
  const r = await placeTool().run(rig([me(30, 30), rubble], () => false).h, { item: 'wooden-chest', x: SPOT.x, y: SPOT.y }) as any;
  assert.equal(r.ok, false);
  assert.equal(r.blocked_by, undefined);
  assert.match(r.reason, /rubble there does not block a build/);
});

test("another player's character on the spot is named as such and not walked around", async () => {
  const r0 = rig([me(SPOT.x + 0.1, SPOT.y)], () => false, { x: 20, y: 20 });
  const r = await placeTool().run(r0.h, { item: 'wooden-chest', x: SPOT.x, y: SPOT.y }) as any;
  assert.match(r.reason, /another player's character at 10\.6, 10\.5 is standing on that tile: ask them on the board to step off, or build one tile over/);
  assert.equal(r0.walks.length, 0);
});

test('stepping aside: a failed walk to the first candidate tries the next; three failures end with a clear reason', async () => {
  let walked = false, fails = 1;
  const r0 = rig([me(SPOT.x, SPOT.y)], () => walked);
  const w = r0.h.walkTo;
  r0.h.walkTo = async (...a: any[]) => { if (fails-- > 0) return { ok: false, reason: 'no path' }; walked = true; return w(...a); };
  const ok = await placeTool().run(r0.h, { item: 'wooden-chest', x: SPOT.x, y: SPOT.y }) as any;
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.stepped_aside, true);
  assert.equal(r0.walks.length, 1, 'the second candidate was walked to');
  let calls = 0;
  const r1 = rig([me(SPOT.x, SPOT.y)], () => false);
  r1.h.walkTo = async () => { calls++; return { ok: false, reason: 'no path' }; };
  const bad = await placeTool().run(r1.h, { item: 'wooden-chest', x: SPOT.x, y: SPOT.y }) as any;
  assert.equal(bad.ok, false);
  assert.equal(calls, 3, 'at most three candidates');
  assert.match(bad.reason, /your own character \(it could not step aside: walking to 3 free tiles next to it failed\)/);
});

test('an item lying on the spot does not block and is said so when something else fails', async () => {
  const coal = { name: 'item-on-ground', type: 'item-entity', position: SPOT, box: box(SPOT.x, SPOT.y, 0.1), direction: 0, minable: true, dist: 0 };
  const r0 = rig([coal], () => true);
  assert.equal(((await placeTool().run(r0.h, { item: 'wooden-chest', x: SPOT.x, y: SPOT.y })) as any).ok, true);
  const r1 = rig([coal, me(40, 40)], () => false, { x: 20, y: 20 });
  const r = await placeTool().run(r1.h, { item: 'wooden-chest', x: SPOT.x, y: SPOT.y }) as any;
  assert.match(r.reason, /items on the ground there \(1\) do not block a build/);
});

test('a placed drill says where it drops, turned with its direction', async () => {
  assert.deepEqual(dropTile('burner-mining-drill', { x: 4, y: 26 }, 'north'), { x: 3.5, y: 24.5 }); // measured drop point 3.65, 24.70
  assert.deepEqual(dropTile('burner-mining-drill', { x: -88, y: -40 }, 'north'), { x: -88.5, y: -41.5 }); // the tile mira wanted
  assert.deepEqual(dropTile('burner-mining-drill', { x: 4, y: 26 }, 'east'), { x: 5.5, y: 25.5 });
  assert.deepEqual(dropTile('burner-mining-drill', { x: 4, y: 26 }, 'south'), { x: 4.5, y: 27.5 });
  assert.deepEqual(dropTile('burner-mining-drill', { x: 4, y: 26 }, 'west'), { x: 2.5, y: 26.5 });
  assert.equal(dropTile('stone-furnace', { x: 4, y: 26 }, 'north'), undefined);
  const f = fakeHands({ place: async () => ({ ok: true, entity: { name: 'burner-mining-drill', position: { x: 4, y: 26 } }, direction: 'north' }) });
  const r = await placeTool().run(f.hands as any, { item: 'burner-mining-drill', x: 4, y: 26, direction: 'north' }) as any;
  assert.deepEqual(r.drops_at, { x: 3.5, y: 24.5 });
});

/** a1 owns a chest inside the claim of a2 (a teammate). */
async function claimRig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'placeown-'));
  const board = new Board(dir);
  await board.claimArea('a2', { x1: 0, y1: 0, x2: 40, y2: 40 }, 'hand-mining coal');
  const own = new Ownership(dir, 'a1');
  const f = fakeHands({});
  const hands = guardHands(f.hands, { board, agent: 'a1', own, mode: 'norm' }) as any;
  return { dir, board, own, f, h: hands, a2: new Ownership(dir, 'a2'), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const chest = (x: number, y: number) => ({ name: 'wooden-chest', position: { x, y } });

test('anyone takes items inside a teammate\'s claim; picking the chest up is refused with the owner and the claim named', async () => {
  const r = await claimRig();
  r.own.record('wooden-chest', { x: 10.5, y: 10.5 });
  const mine = await r.h.takeFrom(chest(10.5, 10.5), 'coal');
  assert.equal(mine.ok, true, JSON.stringify(mine));
  r.a2.record('wooden-chest', { x: 20.5, y: 20.5 }); // a2's chest, inside a2's own claim: a1 is not the holder of it
  const taken = await r.h.takeFrom(chest(20.5, 20.5), 'coal');
  assert.equal(taken.ok, true, JSON.stringify(taken));
  const theirs = await r.h.pickUpEntity(chest(20.5, 20.5));
  assert.equal(theirs.ok, false);
  assert.equal(theirs.refused, true);
  assert.match(theirs.reason, /claimed by a2/);
  assert.match(theirs.reason, /hand-mining coal/);
  assert.match(theirs.reason, /placed by a2/);
  r.done();
});

test('picking up a chest of nobody on record inside the claim is refused', async () => {
  const r = await claimRig();
  const out = await r.h.pickUpEntity(chest(30.5, 30.5));
  assert.equal(out.refused, true);
  assert.match(out.reason, /claimed by a2/);
  r.done();
});

test('through the tool guard: items are taken from any chest in a teammate\'s claim, only its placer picks it up; a human\'s chest outside the claim is free', async () => {
  const r = await claimRig();
  const tools = guardTools(defaultTools(), r.board, 'a1');
  const take = (x: number, y: number) => tools.get('take_from')!.run(r.h, { name: 'wooden-chest', x, y, item: 'coal', reason: 'fetch coal for my furnaces' }) as Promise<any>;
  r.own.record('wooden-chest', { x: 10.5, y: 10.5 });
  const mine = await take(10.5, 10.5);
  assert.equal(mine.ok, true, JSON.stringify(mine));
  r.a2.record('wooden-chest', { x: 20.5, y: 20.5 });
  const taken = await take(20.5, 20.5);
  assert.equal(taken.ok, true, JSON.stringify(taken));
  const theirs = await tools.get('pick_up_entity')!.run(r.h, { name: 'wooden-chest', x: 20.5, y: 20.5 }) as any;
  assert.equal(theirs.ok, false);
  assert.match(theirs.reason, /claimed by a2/);
  assert.match(theirs.reason, /placed by a2/);
  const human = await take(110.5, 110.5);
  assert.equal(human.ok, true, JSON.stringify(human));
  const slot = await tools.get('pick_from_slot')!.run(r.h, { name: 'wooden-chest', x: 10.5, y: 10.5, role: 'contents', slot: 1 }) as any;
  assert.equal(slot.ok, true, JSON.stringify(slot));
  const up = await tools.get('pick_up_entity')!.run(r.h, { name: 'wooden-chest', x: 10.5, y: 10.5 }) as any;
  assert.equal(up.ok, true, JSON.stringify(up));
  const upHuman = await tools.get('pick_up_entity')!.run(r.h, { name: 'wooden-chest', x: 110.5, y: 110.5 }) as any;
  assert.equal(upHuman.ok, true, JSON.stringify(upHuman));
  r.done();
});
