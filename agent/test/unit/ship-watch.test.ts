import test from 'node:test';
import assert from 'node:assert/strict';
import { moved, watch, ROCKET_MS, type ShipWatch } from '../../src/ship-stall.ts';
import { shipChecker, SHIP_CHECK_MS } from '../../src/ship-watch.ts';

const at = (place: string | null, state = place ? 'waiting_at_station' : 'on_the_path') => ({ platform: 'P', state, at: place });

test('the captain is told of each arrival, departure and stop once, and of nothing else', () => {
  const w: Record<string, ShipWatch> = {};
  assert.equal(moved(w, at('gleba'), 0), undefined, 'nobody waits');
  watch(w, { ...at(null), km_to_go: 100, speed_km_s: 2 }, 0, 'mira');
  assert.equal(w.P.due, 50_000);
  assert.equal(moved(w, at(null), 30_000), undefined);
  assert.deepEqual(moved(w, at('gleba'), 60_000), { to: 'mira', text: 'Ship P has arrived over gleba.' });
  assert.equal(moved(w, at('gleba'), 90_000), undefined);
  assert.match(moved(w, at(null), 100_000)!.text, /has left gleba/);
  assert.match(moved(w, at('nauvis', 'no_path'), 200_000)!.text, /does not move: over nauvis \(no path\)/);
});

test('a ship a rocket held is called for again once the rocket should be in', () => {
  const w: Record<string, ShipWatch> = {};
  watch(w, at('vulcanus', 'no_schedule'), 0, 'mira');
  assert.equal(moved(w, at('vulcanus', 'no_schedule'), ROCKET_MS - 1), undefined);
  assert.match(moved(w, at('vulcanus', 'no_schedule'), ROCKET_MS)!.text, /start true/);
  assert.equal(moved(w, at('vulcanus', 'no_schedule'), ROCKET_MS * 3), undefined, 'told once');
});

test('the check opens the map only while a ship is waited for, and not more often than its interval', async () => {
  let t = 0, looks = 0, waits: Record<string, ShipWatch> = {};
  const check = shipChecker({
    agent: 'mira', now: () => t,
    board: { shipWaits: () => waits, shipsMoved: async () => true, raiseStalls: async () => {} },
    hands: () => ({ openMap: async () => { looks++; return { ok: true }; }, closeMap: async () => {} }) as never,
    platforms: async () => ({ list: [] }) as never,
  });
  assert.equal(await check(), false);
  assert.equal(looks, 0);
  waits = { P: { to: 'mira', at: '', stuck: '' } };
  assert.equal(await check(), true);
  t += SHIP_CHECK_MS - 1;
  assert.equal(await check(), false);
  t += 1;
  await check();
  assert.equal(looks, 2);
});
