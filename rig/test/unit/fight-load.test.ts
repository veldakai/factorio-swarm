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
  const run = (r: () => Promise<Combat> = read) => fight(hands, { target: { x: 0, y: 0 }, maxSeconds: 60, read: r, now: () => t, sleep: async (ms) => { t += ms; } });
  return { w, run, hands, read, t: () => t };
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

test('a gun with 2 and an enemy in range shoots first, out of range loads first', async () => {
  const near = world(2, 30, 5), far = world(2, 30, 25);
  await near.run();
  await far.run();
  assert.deepEqual([near.w.order[0], near.w.loads.length, far.w.order[0]], ['shoot', 1, 'load']);
});

test('an empty gun loads first, also with an enemy near', async () => {
  const f = world(0, 30, 5);
  await f.run();
  assert.equal(f.w.order[0], 'load');
});

test('10 in the gun and 30 in the bag: loaded each time it is dry, never out of ammunition', async () => {
  const f = world(10, 30, 5);
  let shots = 0;
  const read = async (): Promise<Combat> => {
    if (f.w.order.at(-1) === 'shoot' && f.w.magazines) { f.w.magazines--; shots++; }
    const c = await f.read();
    return { ...c, enemies: shots < 39 ? [{ name: 'small-biter', kind: 'unit', count: 1, nearest: { x: 5, y: 0 }, distance: 5 }] : [] };
  };
  const r = await f.run(read);
  assert.deepEqual([r.ok, shots, f.w.loads.length, f.w.spare], [true, 39, 3, 0], r.reason);
});

function crowd(vanishAt: number) {
  const f = world(10, 30);
  let n = 0;
  const read = async (): Promise<Combat> => {
    const c = await f.read();
    n++;
    return { ...c, health: n > 1 ? 47 : 250, enemies: c.tick === 0 && f.t() < 1000 ? [{ name: 'small-biter', kind: 'unit', count: 10, nearest: { x: vanishAt, y: 0 }, distance: vanishAt }] : [] };
  };
  return f.run(read);
}

test('all dead at health 47 is a success that names the health', async () => {
  const r = await crowd(3);
  assert.equal(r.ok, true, r.reason);
  assert.match(r.reason, /every enemy is dead.*47 of 250/);
});

test('a crowd that left the screen from out of reach is not called dead', async () => {
  const r = await crowd(25);
  assert.equal(r.ok, false, r.reason);
});

for (const [kind, name, at] of [['unit-spawner', 'biter-spawner', 19], ['turret', 'small-worm-turret', 20]] as const) {
  test(`a ${name} left at ${at} tiles is a success that names it, not every enemy dead`, async () => {
    for (const biters of [true, false]) {
      const f = world(10, 30, biters ? 3 : undefined);
      const r = await f.run(async () => {
        const c = await f.read();
        return { ...c, enemies: [...c.enemies, { name, kind, count: 1, near: 0, nearest: { x: at, y: 0 }, distance: at }] };
      });
      assert.equal(r.ok, true, r.reason);
      assert.doesNotMatch(r.reason, /every enemy is dead|no enemy on screen/);
      assert.ok(r.reason.includes(`still standing: ${name} at ${at}, 0`), r.reason);
    }
  });
}
