// Unit: kill_demolisher's reckoning, the place of the block, where the body stands for it and how a fight ends (no game).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areasOf } from '../../src/demolishers.ts';
import { areaAt, baitTiles, borderNear, endOf, findBlock, HAND, nextStand, OWN_ROOM, reckon, refusal, STAY_FROM, STAY_TO, type Block, type Power } from '../../src/routines/demolisher-plan.ts';
import { L_BLOCKED, L_GUARDED, L_LAVA, L_NATURE, L_THING, L_UNKNOWN, type Land } from '../../src/routines/base-plan.ts';

import { killDemolisher, type KillHands } from '../../src/routines/kill-demolisher.ts';

type Pos = { x: number; y: number };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
/** As the prototypes of 2.1.28 say, with physical-projectile-damage-5 and weapon-shooting-speed-4. */
const power = (o: Partial<Power> = {}): Power => ({ damage: 8, magazine: 10, cooldown: 6, bullets: 0.8, turret: 0.8, speed: 0.8, foes: {
  'small-demolisher': { health: 30000, heals: 2400, resists: 0.5 }, 'medium-demolisher': { health: 100000, heals: 7800, resists: 0.5 }, 'big-demolisher': { health: 300000, heals: 24000, resists: 0.5 } }, ...o });

test('the reckoning: turrets and rounds with the research of the measured fights, and with less and more', () => {
  assert.deepEqual(reckon(power()), { each: 233, least: 80, turrets: 100, rounds: 8, magazines: 800 });
  const slow = reckon(power({ speed: 0.5 }));
  assert.ok(slow.least > 90 && slow.turrets > 110, JSON.stringify(slow));
  const more = reckon(power({ bullets: 1.2, turret: 1.2, speed: 1.1 }));
  assert.ok(more.least < 50 && more.rounds === 10, JSON.stringify(more)); // faster guns empty more magazines in the same fight
});

test('medium and big ones are refused, a small one or one not seen is not; too little research is a reason', () => {
  const need = reckon(power());
  assert.match(refusal('medium-demolisher', need)!, /medium-demolisher.*all lost/);
  assert.match(refusal('big-demolisher', need)!, /big-demolisher/);
  assert.equal(refusal('small-demolisher', need), undefined);
  assert.equal(refusal(undefined, need), undefined);
  assert.equal(refusal('small-demolisher', { ...need, least: 120 }), undefined);
  assert.match(refusal('small-demolisher', { ...need, least: 121 })!, /research physical-projectile-damage/);
});

/** Land from -160 to 160 with the area of one demolisher east of x 0 (chunks 0 to 3, y -3 to 2). */
const AREA: [number, number][] = [0, 1, 2, 3].flatMap((x) => [-3, -2, -1, 0, 1, 2].map((y) => [x, y] as [number, number]));
function world(bits: (x: number, y: number) => number = () => 0, own: Land['own'] = []): Land {
  const l: Land = { x: -160, y: -160, w: 320, h: 320, cells: new Uint8Array(320 * 320), ore: new Uint8Array(320 * 320), ores: ['calcite'], wells: [], rocks: [], own };
  for (let y = -160; y < 160; y++) for (let x = -160; x < 160; x++) l.cells[(y + 160) * 320 + x + 160] = bits(x, y) | (x >= 0 && x < 128 && y >= -96 && y < 96 ? L_GUARDED : 0);
  return l;
}
const tiles = (c: Pos) => [[c.x - 1, c.y - 1], [c.x, c.y - 1], [c.x - 1, c.y], [c.x, c.y]] as [number, number][];
const isBlock = (b: Block | { reason: string }): Block => { assert.ok('at' in b, JSON.stringify(b)); return b as Block; };

test('open ground: 100 turrets outside the area within reach of the bait, the bait inside, the body far behind', () => {
  const a = areasOf([AREA]), b = isBlock(findBlock(world(), a, 0, 100, 80, { x: 20, y: 0 }, { x: -100, y: 0 }));
  assert.equal(b.spots.length, 100);
  assert.equal(areaAt(a, b.bait), 0);
  const taken = new Set<string>();
  for (const s of b.spots) for (const [x, y] of tiles(s)) {
    assert.ok(!a.chunks.has(`${Math.floor(x / 32)},${Math.floor(y / 32)}`), `${x},${y} lies in the area`);
    assert.ok(!taken.has(`${x},${y}`), 'two turrets on one tile');
    taken.add(`${x},${y}`);
  }
  assert.ok(b.far <= 21, String(b.far));
  const back = dist(b.stay, b.bait);
  assert.ok(back >= STAY_FROM - 1 && back <= STAY_TO + 1 && b.stay.x < 0, JSON.stringify(b.stay));
  assert.ok(dist(b.away, b.bait) > 90);
});

test('no turret on lava, cliffs, rocks, ore or a thing; little ground takes fewer, none says why', () => {
  const a = areasOf([AREA]);
  const l = world((x, y) => (x < 0 && (x + 160) % 9 === 0 ? L_LAVA : 0) | (x < 0 && (y + 160) % 11 === 0 ? L_BLOCKED : 0) | (x === -7 ? L_NATURE : 0) | (x === -12 ? L_THING : 0));
  for (let y = -160; y < 160; y++) l.ore[(y + 160) * 320 - 4 + 160] = 1;
  const r = findBlock(l, a, 0, 60, 30, { x: 20, y: 0 }, { x: -100, y: 0 });
  if ('at' in r) for (const s of r.spots) for (const [x, y] of tiles(s)) { assert.equal(l.cells[(y + 160) * 320 + x + 160], 0); assert.equal(l.ore[(y + 160) * 320 + x + 160], 0); }
  const none = findBlock(world((x, y) => (x < 0 || x >= 128 || y < -96 || y >= 96 ? L_LAVA : 0)), a, 0, 100, 80, { x: 20, y: 0 }, { x: -100, y: 0 });
  assert.ok(!('at' in none) && none.most === 0 && /no place beside its border/.test(none.reason), JSON.stringify(none));
});

test('not beside the area of another demolisher, nor where the land beside is not charted', () => {
  const next: [number, number][] = [-3, -2, -1, 0, 1, 2].map((y) => [-2, y]);
  const b = isBlock(findBlock(world(), areasOf([AREA, next]), 0, 100, 80, { x: 5, y: 0 }, { x: -20, y: 0 }));
  for (const s of b.spots) assert.ok(s.x > 8 || Math.abs(s.y) > 96, `${s.x}, ${s.y} lies between the two areas`);
  const west = findBlock(world((x) => (x < -20 ? L_UNKNOWN : 0)), areasOf([AREA]), 0, 100, 80, { x: 5, y: 0 }, { x: -10, y: 0 });
  assert.ok('at' in west && west.at.x > 0, JSON.stringify(west).slice(0, 200));
});

test('turrets that stand from an earlier call are counted and the block is found again', () => {
  const a = areasOf([AREA]), first = isBlock(findBlock(world(), a, 0, 100, 80, { x: 20, y: 40 }, { x: -100, y: 0 }));
  const stood = first.spots.slice(0, 40), under = new Set(stood.flatMap(tiles).map(String));
  const again = isBlock(findBlock(world((x, y) => (under.has(`${x},${y}`) ? L_THING : 0), stood.map((s) => ({ name: 'gun-turret', ...s }))), a, 0, 100, 80, { x: 20, y: -60 }, { x: 0, y: -90 }));
  assert.equal(again.standing.length, 40);
  assert.ok(dist(again.at, first.at) < 12, `${JSON.stringify(again.at)} ${JSON.stringify(first.at)}`);
});

test('baits: one in each chunk of its area round the block, on free ground, the block\'s own last', () => {
  const a = areasOf([AREA]), l = world((x, y) => (x === 32 ? L_LAVA : 0) | (y === -33 ? L_BLOCKED : 0)), own = { x: 3.5, y: 10.5 }, t = baitTiles(l, a, 0, own);
  assert.deepEqual(t.at(-1), own);
  assert.ok(t.length >= 4, JSON.stringify(t));
  assert.equal(new Set(t.map((p) => `${Math.floor(p.x / 32)},${Math.floor(p.y / 32)}`)).size, t.length);
  for (const p of t) { assert.equal(areaAt(a, p), 0); assert.ok(dist(p, own) <= 34); assert.equal(l.cells[(Math.floor(p.y) + 160) * 320 + Math.floor(p.x) + 160], L_GUARDED); }
  assert.ok(t.every((p, k) => k === 0 || dist(p, own) <= dist(t[k - 1]!, own)));
});

test('a few stands reach every spot, none of them on a turret', () => {
  const l = world(), b = isBlock(findBlock(l, areasOf([AREA]), 0, 100, 80, { x: 20, y: 0 }, { x: -100, y: 0 }));
  let todo = b.spots, me = b.stay, n = 0;
  const solid: Pos[] = [];
  for (; todo.length && n < 20; n++) {
    const s = nextStand(l, todo, solid, me)!;
    assert.ok(s, `${todo.length} left`);
    for (const p of s.spots) { assert.ok(dist(p, s.stand) <= HAND); assert.ok(Math.max(Math.abs(p.x - s.stand.x), Math.abs(p.y - s.stand.y)) >= OWN_ROOM); }
    assert.ok(solid.every((t) => Math.max(Math.abs(t.x - s.stand.x), Math.abs(t.y - s.stand.y)) >= OWN_ROOM), 'stands in a turret');
    solid.push(...s.spots); todo = todo.filter((p) => !s.spots.includes(p)); me = s.stand;
  }
  assert.ok(n <= 9, `${n} stands`);
  assert.equal(nextStand(l, b.spots, [], b.stay, [nextStand(l, b.spots, [], b.stay)!.stand])!.spots.length > 0, true);
});

test('the border nearest to a place, uncharted land left out', () => {
  const a = areasOf([AREA], [[-1, 0]]);
  assert.deepEqual(borderNear(a, 0, { x: 5, y: 20 }), { x: -16, y: 48 });
  assert.equal(borderNear(areasOf([[[0, 0]]], [[-1, 0], [1, 0], [0, 1], [0, -1]]), 0, { x: 0, y: 0 }), undefined);
});

test('how it ends: half the turrets gone and over half its health left is lost, exactly at the border too', () => {
  const s = { stand: 100, of: 100, health: 1, living: true, body: 1 };
  assert.equal(endOf(s), undefined);
  assert.equal(endOf({ ...s, stand: 51, health: 0.9 }), undefined);
  assert.equal(endOf({ ...s, stand: 50, health: 0.51 }), 'lost');
  assert.equal(endOf({ ...s, stand: 50, health: 0.5 }), undefined); // it is being won
  assert.equal(endOf({ ...s, stand: 50, health: undefined }), 'lost'); // not in sight: taken as whole
  assert.equal(endOf({ ...s, stand: 0, health: 0.01 }), 'lost');
  assert.equal(endOf({ ...s, stand: 0, of: 0 }), undefined); // nothing was put down yet
  assert.equal(endOf({ ...s, stand: 30, living: false }), 'killed');
  assert.equal(endOf({ ...s, body: null, living: false }), 'dead');
});

test('a sense that fails comes back as a reason, and keys, map, windows and the hand are let go', async () => {
  const done: string[] = [], say = (n: string) => async () => { done.push(n); };
  const h = { name: 'kit', bridge: { lua: async () => { throw new Error('the bridge is gone'); } }, closeMap: say('map'), closeGui: say('gui'), releaseAll: say('keys'), clearCursor: say('hand'),
    self: async () => ({ position: { x: 0, y: 0 }, surface: 'vulcanus', inventory: [], cursor: null }) } as unknown as KillHands;
  const r = await killDemolisher(h, { at: { x: 1, y: 1 }, dryRun: false });
  assert.equal(r.ok, false);
  assert.ok(r.reason, JSON.stringify(r));
  assert.deepEqual(done.slice(-4).sort(), ['gui', 'hand', 'keys', 'map']);
});
