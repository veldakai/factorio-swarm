// Unit: a fight starts by loading a gun that holds fewer than 10 magazines, when the bag has some.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Combat } from '../../src/combat.ts';
import { fight, type FightHands } from '../../src/routines/fight.ts';

function world(magazines: number, spare: number, near?: number) {
  const w = { order: [] as string[], magazines, spare, loads: [] as (string | undefined)[] };
  let t = 0;
  const hands: FightHands = {
    bridge: undefined as never, name: 'x',
    key: async (_k, down) => { w.order.push(down ? 'shoot' : 'release'); }, tap: async () => {}, closeMap: async () => {}, closeGui: async () => {}, wheel: async () => {}, releaseAll: async () => {},
    walkTo: async () => { t += 500; return { ok: true }; },
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, density: 1, render_mode: 'game' }),
    toScreen: (p) => ({ x: p.x, y: p.y }),
    moveMouse: async () => {},
    loadGun: async (item) => { w.order.push('load'); w.loads.push(item); const n = Math.min(10 - w.magazines, w.spare); w.magazines += n; w.spare -= n; },
  };
  const read = async (): Promise<Combat> => ({
    tick: 0, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: w.magazines ? 'firearm-magazine' : null, magazines: w.magazines,
    loadedSlot: w.magazines ? 1 : null, selectedSlot: 1, spare: w.spare, armour: null, alerts: [], turrets: [], enemies: near !== undefined && t < 1000 ? [{ name: 'small-biter', kind: 'unit', count: 1, nearest: { x: near, y: 0 }, distance: near }] : [],
  });
  const run = () => fight(hands, { target: { x: 0, y: 0 }, maxSeconds: 20, read, now: () => t, sleep: async (ms) => { t += ms; } });
  return { w, run, hands };
}

test('a gun with 2 and magazines in the bag is loaded first', async () => {
  const f = world(2, 30);
  await f.run();
  assert.deepEqual([f.w.loads, f.w.magazines], [['firearm-magazine'], 10]);
});

test('an empty gun is loaded, and the fight goes on instead of refusing', async () => {
  const f = world(0, 30);
  const r = await f.run();
  assert.deepEqual([r.ok, f.w.magazines, f.w.loads.length], [true, 10, 1]);
});

test('9 is loaded, 10 is not', async () => {
  const nine = world(9, 5), ten = world(10, 5);
  await nine.run();
  await ten.run();
  assert.deepEqual([nine.w.loads.length, ten.w.loads.length], [1, 0]);
});

test('nothing in the bag: nothing is loaded', async () => {
  const f = world(2, 0);
  await f.run();
  assert.deepEqual(f.w.loads, []);
});

test('a gun with 3 and an enemy in range shoots first and loads at the next pause', async () => {
  const f = world(3, 30, 10);
  await f.run();
  assert.equal(f.w.order[0], 'shoot');
  assert.ok(f.w.order.indexOf('load') > f.w.order.indexOf('release'));
  assert.equal(f.w.loads.length, 1);
});

test('an enemy at exactly the gun\'s range counts as near, one just beyond does not', async () => {
  const at = world(3, 30, 18), beyond = world(3, 30, 18.1);
  await at.run();
  await beyond.run();
  assert.deepEqual([at.w.order[0], beyond.w.order[0]], ['shoot', 'load']);
});

test('a gun with 2 and an enemy in range is loaded before the first shot', async () => {
  const f = world(2, 30, 5);
  await f.run();
  assert.equal(f.w.order[0], 'load');
});

test('a gun that falls under 3 while it shoots is loaded then, before it is dry', async () => {
  const f = world(3, 30, 5);
  const walk = f.hands.key;
  f.hands.key = async (k, down) => { await walk(k, down); if (down && !f.w.loads.length) f.w.magazines = 2; };
  await f.run();
  assert.deepEqual([f.w.order[0], f.w.loads.length, f.w.magazines], ['shoot', 1, 10]);
});

test('an empty gun loads first, also with an enemy near', async () => {
  const f = world(0, 30, 5);
  await f.run();
  assert.equal(f.w.order[0], 'load');
});
