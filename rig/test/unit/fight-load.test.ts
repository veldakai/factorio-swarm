// Unit: a fight starts by loading a gun that holds fewer than 10 magazines, when the bag has some.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Combat } from '../../src/combat.ts';
import { fight, type FightHands } from '../../src/routines/fight.ts';

function world(magazines: number, spare: number) {
  const w = { magazines, spare, loads: [] as (string | undefined)[] };
  let t = 0;
  const hands: FightHands = {
    bridge: undefined as never, name: 'x',
    key: async () => {}, tap: async () => {}, closeMap: async () => {}, closeGui: async () => {}, wheel: async () => {}, releaseAll: async () => {},
    walkTo: async () => ({ ok: true }),
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, density: 1, render_mode: 'game' }),
    toScreen: (p) => ({ x: p.x, y: p.y }),
    moveMouse: async () => {},
    loadGun: async (item) => { w.loads.push(item); const n = Math.min(10 - w.magazines, w.spare); w.magazines += n; w.spare -= n; },
  };
  const read = async (): Promise<Combat> => ({
    tick: 0, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: w.magazines ? 'firearm-magazine' : null, magazines: w.magazines,
    loadedSlot: w.magazines ? 1 : null, selectedSlot: 1, spare: w.spare, armour: null, alerts: [], turrets: [], enemies: [],
  });
  const run = () => fight(hands, { target: { x: 0, y: 0 }, maxSeconds: 20, read, now: () => t, sleep: async (ms) => { t += ms; } });
  return { w, run };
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
