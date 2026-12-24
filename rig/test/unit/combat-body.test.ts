// The combat sense reads round the body in the normal view; while the player looks elsewhere only what that screen shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readCombat, COMBAT, FIRE_TILES, MAX_ALERTS, MAX_HALF, PLACE_TILES, SIGHT_TILES } from '../../src/combat.ts';
import { hasLua, runLua, type World } from './lua-fake.ts';
import type { Bridge } from '../../src/bridge.ts';

test('the combat sense asks for the body\'s place and surface, never the view\'s', async () => {
  let lua = '';
  const b = { raw: async (r: { code?: string }) => { lua = r.code ?? ''; return { ok: true, result: JSON.stringify({ tick: 1, position: { x: 3, y: 4 }, maxHealth: 250 }) }; } };
  const c = await readCombat(b as unknown as Bridge, 'a');
  assert.deepEqual(c.position, { x: 3, y: 4 });
  assert.match(lua, /P\.physical_surface, P\.physical_position/);
  assert.doesNotMatch(lua, /\bq\.(position|surface)\b/); // a teammate is where its body is
});

const biter = (x: number, y: number) => ({ name: 'small-biter', type: 'unit', x, y });
/** A biter beside the body and one beside a place 300 tiles off, with an alert at the body. */
const scene = (more: World): World => ({ health: 200, enemies: [biter(5, 0), biter(305, 0)], alerts: [{ kind: 'entity_under_attack', x: 4, y: 0, tick: 9990 }], ...more });
const read = (w: World) => runLua(COMBAT, { player: 'a', maxAlerts: 30, half: MAX_HALF, close: 20, sight: SIGHT_TILES }, w);
const nearest = (r: any): number[] => (Array.isArray(r.enemies) ? r.enemies.flatMap((e: any) => e.groups.map((g: any) => g.x)) : []);

test('the normal view: the enemies round the body and how far was looked, as before', { skip: !hasLua }, () => {
  const r = read(scene({}));
  assert.deepEqual(nearest(r), [5]);
  assert.deepEqual(r.half, { x: 20, y: 11.25 });
});

test('looking elsewhere: nothing round the body, only the screen there; the alerts and health stay', { skip: !hasLua }, () => {
  const r = read(scene({ mode: 3, view: { x: 300, y: 0 } }));
  assert.deepEqual(nearest(r), [305]);
  assert.equal(r.half, undefined);
  assert.equal(r.alerts.length, 1);
  assert.equal(r.health, 200);
  assert.deepEqual(r.position, { x: 0, y: 0 }); // the body's
});

test('a remote view that has the body on its screen shows the enemy beside it', { skip: !hasLua }, () => {
  assert.deepEqual(nearest(read(scene({ mode: 3, view: { x: 2, y: 0 } }))), [5]);
});

test('the chart, and another surface, show none of the enemies', { skip: !hasLua }, () => {
  assert.deepEqual(nearest(read(scene({ mode: 2 }))), []);
  assert.deepEqual(nearest(read(scene({ mode: 3, viewSurface: 'other' }))), []);
});

test('40 turrets that fire do not push a hit elsewhere off the list: hits and losses come first, the turrets of one area are one entry', { skip: !hasLua }, () => {
  const fire = (x: number, y: number, tick: number) => ({ kind: 'turret_fire' as const, x, y, tick });
  const { alerts } = read(scene({ alerts: [
    ...Array.from({ length: 40 }, (_, i) => fire(100 + 2 * (i % 7), 2 * Math.floor(i / 7), 9950 + i)),
    fire(108 - FIRE_TILES - 1, 10, 9940), // the newest shot is at 108, 10: just outside that area
    { kind: 'entity_under_attack', x: 500, y: 0, tick: 9800 }, { kind: 'entity_destroyed', x: 502, y: 0, tick: 9900 },
  ] }));
  assert.deepEqual(alerts.map((a: any) => [a.type, a.x, a.y, a.tick, a.count]), [
    ['entity_destroyed', 502, 0, 9900, undefined], ['entity_under_attack', 500, 0, 9800, undefined], ['turret_fire', 108, 10, 9989, 40], ['turret_fire', 91, 10, 9940, 1],
  ]);
});

const west = (n: number, kind: 'entity_under_attack' | 'entity_destroyed' = 'entity_under_attack') => Array.from({ length: n }, (_, i) => ({ kind, x: -150 + i % 8, y: Math.floor(i / 8), tick: 9900 + i }));
const spots = (w: World) => read(w).alerts.map((a: any) => [a.type, a.x, a.y, a.tick]);

test('40 newer hits in the west do not hide an older fallen turret in the south', { skip: !hasLua }, () => {
  const got = spots(scene({ alerts: [...west(40), { kind: 'entity_destroyed', x: 0, y: 180, tick: 9000 }] }));
  assert.equal(got.length, MAX_ALERTS);
  assert.deepEqual(got[0], ['entity_destroyed', 0, 180, 9000]);
  assert.deepEqual(got.slice(1).map((a: any) => a[3]), Array.from({ length: MAX_ALERTS - 1 }, (_, i) => 9939 - i)); // one entry per building hit, newest first
});

test('nor an older hit there: the newest hit of each place comes before the others, the same for losses', { skip: !hasLua }, () => {
  for (const kind of ['entity_under_attack', 'entity_destroyed'] as const) {
    const got = spots(scene({ alerts: [...west(40, kind), { kind, x: 0, y: 180, tick: 9000 }, { kind, x: 0, y: 181, tick: 8999 }] }));
    assert.deepEqual(got.slice(0, 3), [[kind, -143, 4, 9939], [kind, 0, 180, 9000], [kind, -144, 4, 9938]]);
    assert.equal(got.length, MAX_ALERTS);
  }
});

test('a hit PLACE_TILES from a newer one is of its place, one farther off is another', { skip: !hasLua }, () => {
  const hit = (x: number, tick: number) => ({ kind: 'entity_under_attack' as const, x, y: 0, tick });
  const order = (x: number) => spots(scene({ alerts: [hit(100, 9900), hit(101, 9800), hit(x, 9700)] })).map((a: any) => a[1]);
  assert.deepEqual(order(100 + PLACE_TILES), [100, 101, 100 + PLACE_TILES]);
  assert.deepEqual(order(101 + PLACE_TILES), [100, 101 + PLACE_TILES, 101]);
});
