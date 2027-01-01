// The coded look at the production window (run.ts, productionLook) is left out when it would disturb the agent.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { productionLook } from '../../src/run.ts';
import { NEW_ALERT_TICKS } from '../../src/fight-tool.ts';

type Opts = Parameters<typeof productionLook>[0];
const free = { opened: 'none', cursor: null, cursor_ghost: null };
const calm = { tick: 100_000, health: 250, position: { x: 0, y: 0 }, enemies: [], alerts: [] } as any;
const item = { name: 'iron-plate', count: 1, quality: 'normal' };

async function looks(o: Partial<Opts>): Promise<string[]> {
  const seen: string[] = [];
  await productionLook({ self: async () => free, routine: () => false, trouble: () => false, combat: async () => calm, look: async (f) => { seen.push(f); }, ...o })(['1m', '10m']);
  return seen;
}

test('looks when the hands are free and all is calm', async () => {
  assert.deepEqual(await looks({}), ['1m', '10m']);
  assert.deepEqual(await looks({ combat: undefined }), ['1m', '10m']);
});

test('not with a window open', async () => {
  assert.deepEqual(await looks({ self: async () => ({ ...free, opened: 'entity' }) }), []);
});

test('not with an item or a ghost in the cursor', async () => {
  assert.deepEqual(await looks({ self: async () => ({ ...free, cursor: item }) }), []);
  assert.deepEqual(await looks({ self: async () => ({ ...free, cursor_ghost: 'inserter' }) }), []);
});

test('not during a fight', async () => {
  assert.deepEqual(await looks({ trouble: () => true }), []);
  assert.deepEqual(await looks({ combat: async () => ({ ...calm, enemies: [{ name: 'small-biter', kind: 'unit', count: 1, distance: 5, nearest: { x: 5, y: 0 } }] }) }), []);
});

test('not during an attack alert, up to its age limit', async () => {
  const alert = (type: string, age: number) => async () => ({ ...calm, alerts: [{ type, name: 'pipe', x: 0, y: 0, tick: calm.tick - age }] });
  assert.deepEqual(await looks({ combat: alert('entity_under_attack', NEW_ALERT_TICKS) }), []);
  assert.deepEqual(await looks({ combat: alert('entity_destroyed', 0) }), []);
  assert.deepEqual(await looks({ combat: alert('entity_under_attack', NEW_ALERT_TICKS + 1) }), ['1m', '10m']);
  assert.deepEqual(await looks({ combat: alert('turret_fire', 0) }), ['1m', '10m']);
});

test('an alert far from the body does not stop the look, a near one does', async () => {
  const alert = (x: number) => async () => ({ ...calm, alerts: [{ type: 'entity_under_attack', name: 'pipe', x, y: 0, tick: calm.tick }] });
  assert.deepEqual(await looks({ combat: alert(100) }), []);
  assert.deepEqual(await looks({ combat: alert(101) }), ['1m', '10m']);
});

test('not while a coded routine runs, also one that starts between two frames', async () => {
  assert.deepEqual(await looks({ routine: () => true }), []);
  let running = false;
  const seen: string[] = [];
  await looks({ routine: () => running, look: async (f) => { seen.push(f); running = true; } });
  assert.deepEqual(seen, ['1m']);
});

test('not when the hands or the screen cannot be read', async () => {
  assert.deepEqual(await looks({ self: async () => { throw new Error('dead'); } }), []);
  assert.deepEqual(await looks({ combat: async () => { throw new Error('dead'); } }), []);
});
