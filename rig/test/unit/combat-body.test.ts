// The combat sense reads round the body in the normal view; while the player looks elsewhere only what that screen shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readCombat, COMBAT, MAX_HALF } from '../../src/combat.ts';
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
const read = (w: World) => runLua(COMBAT, { player: 'a', maxAlerts: 30, half: MAX_HALF, close: 20 }, w);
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
