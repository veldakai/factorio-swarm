// What the looks say of a dead player's body: look_at and look_around give the used slots and the five largest amounts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookAround, lookAt } from '../../src/tools.ts';
import { BODIES } from '../../src/unclaimed.ts';
import { fakeHands } from './helpers.ts';

const NAME = 'character-corpse';
const contents = ['a', 'b', 'c', 'd', 'e', 'f'].map((name, i) => ({ name, count: 10 * (i + 1) }));
const text = '60 f, 50 e, 40 d, 30 c, 20 b and 1 more kinds';

function rig(n: number, self: object = {}, enemies: object[] = []) {
  const hovered: number[] = [], entities = Array.from({ length: n }, (_, i) => ({ name: NAME, type: NAME, position: { x: i, y: 2 }, dist: i }));
  const rect = { left_top: { x: -20, y: -11 }, right_bottom: { x: 20, y: 11 } };
  const f = fakeHands({}, {
    at: async (t: any) => { hovered.push(t.position.x); return { ok: true, value: { name: NAME, type: NAME, position: t.position, slots: 7, contents }, tick: 1, ageTicks: 0, remembered: false }; },
    around: async () => ({ ok: true, value: { rect, entities, resources: [] }, tick: 1, ageTicks: 0, remembered: false }),
  });
  const base = f.hands.self;
  (f.hands as any).self = async () => ({ ...(await base()), ...self });
  (f.hands.looks as any).p = {
    name: 'a1', window: { w: 1280, h: 720 }, ptsPerTile: () => 32, view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: 'game' }),
    bridge: { raw: async (q: { code: string }) => ({ ok: true, result: q.code.includes('unclaimed_cargo') ? '{"surface":"nauvis","pods":{},"ground":{}}' : JSON.stringify({ surface: 'nauvis', health: 1, enemies, alerts: {}, tick: 1 }) }) },
  };
  return { ...f, hovered };
}

test('look_at a body: slots, the five largest amounts, no full list', async () => {
  const r = await lookAt.run(rig(1).hands, { name: NAME, x: 0, y: 2 }) as any;
  assert.deepEqual([r.slots, r.holds, r.more_kinds, r.contents], [7, { f: 60, e: 50, d: 40, c: 30, b: 20 }, 1, undefined]);
});

test('look_around names the bodies and what they hold, a few at most', async () => {
  const r = rig(BODIES + 2), said = (await lookAround.run(r.hands, {}) as any).bodies;
  assert.equal(said[0], `character-corpse at 0, 2: 7 slots, ${text}; take_from it (no item, count 0) empties it, only when the way and the place are open, else leave it`);
  assert.deepEqual([said.length, said.at(-1), r.hovered.length], [BODIES + 1, 'and 2 more', BODIES]);
  assert.equal((await lookAround.run(rig(0).hands, {}) as any).bodies, undefined);
});

test('with a window open or something in the hand no body is pointed at', async () => {
  for (const self of [{ opened: 'entity' }, { cursor: { name: 'pipe', count: 1 } }]) {
    const r = rig(1, self);
    assert.match((await lookAround.run(r.hands, {}) as any).bodies[0], /not looked at yet: look_at it/);
    assert.deepEqual(r.hovered, []);
  }
});
