// The fight tool on an attack at the team's outermost turrets: it stands behind the loaded turret nearest to the place and does not go before it,
// unless the place cannot be seen from there; a nest is gone to at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import { fightTool, noteTurrets } from '../../src/fight-tool.ts';

type Case = { /** how far off the screen shows the biter */ sees?: number; half?: { x: number; y: number }; nest?: boolean; /** where a big worm the team knows stands */ worm?: number; /** no biter there */ none?: boolean; /** damage goes on at the place */ alerts?: boolean; ms?: number; seconds?: number };
/** Four loaded turrets seen before, the body in the middle of them, one biter that stays 30 tiles east of the eastern one and dies once the body is within 14 tiles. */
async function battle(at: { x: number; y: number }, o: Case = {}): Promise<{ far: number; r: { ok: boolean; reason: string; enemies_seen: Record<string, number> }; told: boolean }> {
  const memory = new Memory(), none = async () => ({ ok: true });
  const c = { tick: 10_000, position: { x: 50, y: 50 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 10, loadedSlot: 1, selectedSlot: 1, spare: 200, armour: null, enemies: [], turrets: [], friends: [], alerts: [] } as unknown as Combat;
  noteTurrets(memory, { tick: 10_000, turrets: [{ x: 0, y: 0, loaded: true }, { x: 100, y: 0, loaded: true }, { x: 100, y: 100, loaded: true }, { x: 0, y: 100, loaded: true }] });
  if (o.half) c.half = o.half;
  if (o.alerts) c.alerts = [{ type: 'entity_under_attack', name: 'gun-turret', ...at, tick: c.tick }] as never;
  if (o.nest) memory.remember('threats', 'me', { nests: [{ x: 130, y: 0, worm: false }] }, { tick: 9000, wall: Date.now() });
  if (o.worm) memory.remember('threats', 'me', { nests: [{ x: o.worm, y: 0, worm: true, name: 'big-worm-turret' }] }, { tick: 9000, wall: Date.now() });
  let far = c.position.x, dead = !!o.none;
  const hands = {
    looks: { memory, changed: () => {}, map: async () => ({ ok: false }) /* no radar there */ }, name: 'a1',
    bridge: { raw: async () => { const d = Math.hypot(130 - c.position.x, c.position.y); return { ok: true, result: JSON.stringify({ ...c, enemies: !(dead ||= d < 14) && d < (o.sees ?? 40) ? [{ name: 'small-biter', kind: 'unit', count: 1, nearest: { x: 130, y: 0 }, distance: d }] : [] }) }; } },
    self: async () => ({ tick: c.tick, position: c.position }), key: none, tap: none, releaseAll: none, closeMap: none, closeGui: none, wheel: none, moveMouse: none,
    walkTo: async (to: { x: number; y: number }, tolerance = 0.5) => {
      const p = c.position, d = Math.hypot(to.x - p.x, to.y - p.y), k = Math.max(0, Math.min(10, d - tolerance)) / (d || 1);
      c.position = { x: p.x + (to.x - p.x) * k, y: p.y + (to.y - p.y) * k };
      far = Math.max(far, c.position.x);
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true };
    },
    view: async () => ({ position: c.position, zoom: 1, density: 1, render_mode: 'game' }), toScreen: (p: object) => p,
  } as never;
  const end = new AbortController();
  const stop = setTimeout(() => end.abort(new Error('enough')), o.ms ?? 3000);
  const r = await fightTool().run(hands, { ...at, max_seconds: o.seconds ?? 10 }, { signal: end.signal } as never) as never;
  clearTimeout(stop);
  return { far, r, told: !!memory.recall<unknown[]>('attack', 'told', { tick: 10_000, wall: 0 })?.value.length };
}

test('an attack before the outermost turrets is met from behind them', async () => {
  const { far } = await battle({ x: 125, y: 0 });
  assert.ok(far > 85 && far <= 100, String(far));
});

test('quiet at the post, the place 30 tiles before the turret not on the screen: it goes on to it and fights there', async () => {
  const { far, r, told } = await battle({ x: 130, y: 0 }, { sees: 25, ms: 20_000 });
  assert.ok(far > 110, String(far));
  assert.deepEqual([r.ok, r.enemies_seen, told], [true, { 'small-biter': 1 }, true]);
});

test('it is stopped before the place was seen: not ok, and the attack is not marked as told', async () => {
  const { r, told } = await battle({ x: 130, y: 0 }, { sees: 25, ms: 3600 });
  assert.deepEqual([r.ok, told], [false, false], r.reason);
});

test('quiet at the post with the place on the screen: ok from there', async () => {
  const { far, r, told } = await battle({ x: 130, y: 0 }, { none: true, half: { x: 60, y: 40 }, ms: 20_000 });
  assert.ok(far <= 100, String(far));
  assert.deepEqual([r.ok, told], [true, true]);
});

test('the place on the screen from the post and no enemy seen, but damage goes on there: it goes on to the place', async () => {
  const { far, r } = await battle({ x: 130, y: 0 }, { none: true, alerts: true, half: { x: 60, y: 40 }, ms: 20_000 });
  assert.ok(far > 110, `${far} ${r.reason}`);
});

test('a fight aimed at a nest has no post: it goes there', async () => {
  const { far } = await battle({ x: 130, y: 0 }, { sees: 25, nest: true });
  assert.ok(far > 110, String(far));
});

test('an attack at a place a worm reaches is met from a turret out of that reach, also with the worm close enough to count as a nest', async () => {
  const { far } = await battle({ x: 130, y: 0 }, { sees: 25, worm: 145 });
  assert.ok(far <= 100, String(far));
});
