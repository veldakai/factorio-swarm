// Unit: the fight zooms out until 16 tiles up and down are on screen, puts the zoom back, and does not report success while
// health still drops.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Combat } from '../../src/combat.ts';
import { fight, FIGHT_SEE, STILL_LOSING_MS, type FightHands } from '../../src/routines/fight.ts';

/** A screen 7.5 tiles up and down at notch 0, 1.1 times more per notch out; an enemy 11.5 tiles north until shot. */
function world(o: { health?: (t: number) => number; stuck?: boolean; fail?: () => boolean } = {}) {
  let t = 0, notch = 0, alive = true;
  const wheels: number[] = [], seenAt: number[] = [], reads: number[] = [];
  const half = () => 7.5 * 1.1 ** notch;
  const hands: FightHands = {
    bridge: undefined as never, name: 'x',
    key: async (_k, down) => { if (down) alive = false; }, tap: async () => {}, closeMap: async () => {}, closeGui: async () => {}, releaseAll: async () => {},
    walkTo: async () => ({ ok: true }),
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, density: 1, render_mode: 'game' }),
    toScreen: (w) => w,
    moveMouse: async () => {},
    wheel: async (n) => { wheels.push(n); if (!o.stuck) notch -= n; },
  };
  const read = async (): Promise<Combat> => {
    if (o.fail?.()) throw new Error('sense failed');
    reads.push(t);
    const sees = alive && half() >= 11.5;
    if (sees) seenAt.push(notch);
    return {
      tick: 0, position: { x: 0, y: 0 }, half: { x: half() * 1.8, y: half() }, health: o.health?.(t) ?? 250, maxHealth: 250, gun: 'submachine-gun',
      ammo: 'firearm-magazine', magazines: 100, loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, alerts: [], turrets: [],
      enemies: sees ? [{ name: 'small-spitter', kind: 'unit', count: 1, distance: 11.5, nearest: { x: 0, y: -11.5 }, hp: 10 }] : [],
    };
  };
  const run = () => fight(hands, { target: { x: 0, y: 0 }, maxSeconds: 40, read, now: () => t, sleep: async (ms) => { t += ms; } });
  return { run, wheels, seenAt, reads, notch: () => notch };
}

test('zooms out until 16 tiles up and down are seen, sees the enemy at 11.5, and puts the zoom back', async () => {
  const w = world();
  const r = await w.run();
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.enemies_seen['small-spitter'], 1);
  assert.ok(7.5 * 1.1 ** Math.max(...w.seenAt) >= FIGHT_SEE);
  assert.equal(w.notch(), 0);
  assert.equal(w.wheels.at(-1), 8);
});

test('a wheel that does not zoom is not undone', async () => {
  const w = world({ stuck: true });
  await w.run();
  assert.deepEqual(w.wheels, [-1]);
});

test('the zoom goes back when a read fails in the middle', async () => {
  let reads = 0;
  const w = world({ fail: () => ++reads === 14 });
  const r = await w.run();
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'sense failed');
  assert.equal(w.notch(), 0);
});

test('health lost within the last 2 s: not ok; longer ago: ok', async () => {
  const base = world();
  await base.run();
  const end = base.reads.at(-1)!;
  assert.ok(base.reads.includes(end - STILL_LOSING_MS), 'a read exactly at the boundary');
  const at = async (ago: number) => world({ health: (t) => (t >= end - ago ? 200 : 250) }).run();
  const late = await at(STILL_LOSING_MS);
  assert.equal(late.ok, false, late.reason);
  assert.match(late.reason, /health is still dropping/);
  const early = await at(STILL_LOSING_MS + 250);
  assert.equal(early.ok, true, early.reason);
});
