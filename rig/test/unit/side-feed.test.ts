// Unit: the one-lane rule of a belt into the side of an underground, and every place that says or avoids it. The case is the one seen
// in a game: green packs on an eastbound belt at y 90.5 into the side of an entrance facing north at 21.5,90.5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laneIn, shutSaid, sideNotes, type Dir, type Lane, type UnderEnd } from '../../src/build.ts';
import { groundOf, routeBelt } from '../../src/routines/belt-route.ts';
import { beltLine, lineText } from '../../src/belt-line.ts';
import { readByHand, report } from '../../src/by-hand.ts';

test('laneIn: an entrance takes the lane away from its front, an exit the lane in front; not from behind or head on', () => {
  const table: [UnderEnd, Dir, Dir, Lane | null][] = [
    ['input', 'north', 'east', 'right'], ['input', 'north', 'west', 'left'],
    ['input', 'east', 'south', 'right'], ['input', 'east', 'north', 'left'],
    ['input', 'south', 'west', 'right'], ['input', 'south', 'east', 'left'],
    ['input', 'west', 'north', 'right'], ['input', 'west', 'south', 'left'],
    ['output', 'north', 'east', 'left'], ['output', 'north', 'west', 'right'],
    ['output', 'east', 'south', 'left'], ['output', 'east', 'north', 'right'],
    ['output', 'south', 'west', 'left'], ['output', 'south', 'east', 'right'],
    ['output', 'west', 'north', 'left'], ['output', 'west', 'south', 'right'],
    ['input', 'north', 'north', null], ['input', 'north', 'south', null], ['output', 'east', 'east', null], ['output', 'east', 'west', null],
  ];
  for (const [end, facing, feed, lane] of table) assert.equal(laneIn(end, facing, feed), lane, `${end} ${facing} fed ${feed}`);
});

// eastbound into the north-facing entrance: the north (left) lane is shut
const SIDE = { x: 21.5, y: 90.5, end: 'input' as const, facing: 0, feed: 4 };
const PACKS = 'logistic-science-pack';
const SAID = `only one lane enters the underground at 21.5, 90.5 from the side; these items lie on the other lane and stop there: ${PACKS}; put a plain belt that turns in front of it`;

test('shutSaid: names the tile only when items lie on the shut lane', () => {
  assert.deepEqual(shutSaid([{ ...SIDE, left: [PACKS], right: {} }, { ...SIDE, left: [PACKS] }]), [SAID]);
  assert.deepEqual(shutSaid([{ ...SIDE, right: [PACKS] }]), []);
  assert.deepEqual(shutSaid({}), []);
});

const bridge = (reply: unknown, sent: string[] = []) => ({ raw: async (r: { code: string }) => { sent.push(r.code); return { ok: true, result: JSON.stringify(reply) }; } }) as any;

test('the look at a belt line and look_by_hand say it', async () => {
  const sides = [{ ...SIDE, left: [PACKS], right: {} }];
  const line = (await beltLine(bridge({ belts: 9, loaded_by: {}, also_loaded_downstream: {}, feeds: {}, ends: {}, sides }), 'a1', { x: 20.5, y: 90.5 }))!;
  assert.ok(lineText(line).endsWith(`. ${SAID}`), lineText(line));
  const sent: string[] = [];
  const read = await readByHand(bridge({ parts: {}, sides }, sent), 'a1', { left_top: { x: 0, y: 0 }, right_bottom: { x: 40, y: 100 } });
  assert.match(sent[0]!, /local function sideFeed[\s\S]*shown\(u\)/);
  assert.deepEqual(report([], false, read.sides).rows, [SAID]);
});

test('sideNotes: a planned entry into a standing underground, and an underground set against a standing belt', async () => {
  const under = { x: 21.5, y: 90.5, direction: 0, end: 'input' };
  const belt = { x: 20.5, y: 90.5, direction: 4 };
  const want = /the belt at 20\.5, 90\.5 runs into the side of the underground at 21\.5, 90\.5: only one lane enters/;
  for (const [standing, mine] of [[under, { ...belt, direction: 'east' as Dir }], [belt, { x: 21.5, y: 90.5, direction: 'north' as Dir, end: 'input' as const }]] as const) {
    const out = await sideNotes(bridge([standing]), 'a1', [mine]);
    assert.equal(out.length, 1);
    assert.match(out[0]!, want);
  }
  assert.deepEqual(await sideNotes(bridge([under]), 'a1', [{ x: 21.5, y: 91.5, direction: 'north' }]), [], 'from behind is fine');
});

test('route_belt never ends in the side of an underground: another arrival, or a reason that names the tile behind it', () => {
  const g = { ...groundOf(10, 80, 20, 20), unders: [{ x: 21.5, y: 90.5, direction: 'north' as Dir, end: 'input' as const }] };
  g.cells[(90 - 80) * 20 + (21 - 10)] = 1 | 16 | 2;
  const forced = routeBelt({ x: 15, y: 90 }, { x: 20, y: 90 }, g, { join: true, endDirection: 'east' });
  assert.ok(!forced.ok && /side of the underground at 21,90.*21,91, with end_direction north/.test(forced.reason), JSON.stringify(forced));
  const free = routeBelt({ x: 15, y: 90 }, { x: 20, y: 90 }, g, { join: true });
  assert.ok(free.ok);
  assert.notEqual(free.entities.at(-1)!.direction, 'east');
});
