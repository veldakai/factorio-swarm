// Unit: the lines about unclaimed items, and what glance, look_around and look_map do to know them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { glance, lookAround, lookMap } from '../../src/tools.ts';
import { unclaimedLines, HOVERS, type SeenPod } from '../../src/unclaimed.ts';
import { fakeHands } from './helpers.ts';

const POD = 'cargo-pod-container';
const pod = (x: number, y: number, item?: string, count = 1): SeenPod => ({ name: POD, x, y, onScreen: true, ...(item ? { holds: [{ name: item, count }] } : {}) });

test('one pod, several near each other, far ones, and items on the ground', () => {
  assert.deepEqual(unclaimedLines([pod(-9.5, 8.5, 'inserter', 20)], []), ['unclaimed items at -9.5, 8.5: 20 inserter; take them (take_from cargo-pod-container)']);
  assert.deepEqual(unclaimedLines([pod(-2.5, -5.5, 'pipe', 50), pod(6.5, 3.5), pod(80, 0, 'coal', 5)], []), [
    'unclaimed items in 2 landed pods: at -2.5, -5.5 50 pipe; at 6.5, 3.5 not looked inside yet; take them (take_from cargo-pod-container at each)',
    'unclaimed items at 80, 0: 5 coal; take them (take_from cargo-pod-container)']);
  assert.deepEqual(unclaimedLines([], [{ item: 'iron-plate', count: 3, x: 1.5, y: 2.5 }, { item: 'coal', count: 9, x: 4.5, y: 2.5 }]),
    ['items on the ground at 1.5, 2.5: 9 coal, 3 iron-plate; take them (mine item-on-ground there)']);
  assert.deepEqual(unclaimedLines([], []), []);
});

/** Hands with a client whose read answers with these pods; pointing at one gives 20 inserters. */
function rig(pods: object[], self: object = {}, fails = false) {
  const asked: { box?: unknown }[] = [];
  const f = fakeHands({}, { at: async (t: any) => { f.memory.remember('at', `${t.name}@${t.position.x},${t.position.y}`, { name: t.name, position: t.position, contents: [{ name: 'inserter', count: 20 }] }, { tick: 1, wall: Date.now() }); hovered.push(t.position.x); return { ok: true, value: { ...t, contents: [{ name: 'inserter', count: 20 }] }, tick: 1, ageTicks: 0, remembered: false }; } });
  const hovered: number[] = [];
  const base = f.hands.self;
  (f.hands as any).self = async () => ({ ...(await base()), ...self });
  (f.hands.looks as any).p = {
    name: 'a1', window: { w: 1280, h: 720 }, ptsPerTile: () => 32, view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: (self as any).render_mode ?? 'game' }),
    bridge: { raw: async (q: { code: string }) => { if (!q.code.includes('unclaimed_cargo')) return { ok: true, result: '{"none":true,"surface":"nauvis"}' }; if (fails) return { ok: false, error: 'boom' }; asked.push(JSON.parse(/\[==\[(.*)\]==\]/.exec(q.code)![1]!)); return { ok: true, result: JSON.stringify({ surface: 'vulcanus', pods, ground: {} }) }; } },
  };
  return { ...f, asked, hovered };
}
const near = { name: POD, x: -9.5, y: 8.5, onScreen: true }, alert = { name: POD, x: 90, y: 0, onScreen: false };

test('glance and look_around name what a pod holds: pointed at once, then remembered', async () => {
  const r = rig([near]);
  const line = ['unclaimed items at -9.5, 8.5: 20 inserter; take them (take_from cargo-pod-container)'];
  assert.deepEqual((await glance.run(r.hands, {}) as any).unclaimed, line);
  assert.deepEqual((await lookAround.run(r.hands, {}) as any).unclaimed, line);
  assert.deepEqual(r.hovered, [-9.5]);
  assert.ok(r.asked[0]!.box, 'only the screen is read');
});

test('with a window open, something in the hand or the map open nothing is pointed at', async () => {
  for (const self of [{ opened: 'entity' }, { cursor: { name: 'pipe', count: 1 } }, { walking: { walking: true, direction: 0 } }, { render_mode: 'chart' }]) {
    const r = rig([near], self);
    assert.match((await glance.run(r.hands, {}) as any).unclaimed[0], /not looked inside yet/);
    assert.deepEqual(r.hovered, []);
    if ('render_mode' in self) assert.equal(r.asked[0]!.box, undefined);
  }
});

test('at most a few pods are pointed at in one look, and one off the screen never', async () => {
  const r = rig([...Array.from({ length: HOVERS + 2 }, (_, i) => ({ ...near, x: i })), alert]);
  const said = (await glance.run(r.hands, {}) as any).unclaimed;
  assert.equal(r.hovered.length, HOVERS);
  assert.equal(said.length, 2);
  assert.match(said[1], /at 90, 0: not looked inside yet/);
});

test('look_map names only pods inside its picture; a read that fails is said; nothing there, no field', async () => {
  const area = { x1: -20, y1: -20, x2: 20, y2: 20 };
  const said = (await lookMap.run(rig([near, alert]).hands, area) as any).unclaimed;
  assert.equal(said?.length ?? 0, 1);
  assert.match(said[0], /at 90, 0:/); // the fake map look shows 0, 0 to 100, 100
  assert.match((await glance.run(rig([], {}, true).hands, {}) as any).unclaimed[0], /^not read: .*boom/);
  assert.equal('unclaimed' in (await glance.run(rig([]).hands, {})), false);
  assert.equal('unclaimed' in (await glance.run(fakeHands().hands, {})), false);
});

test('with an enemy in sight, or an attack a moment ago, the mouse is not pointed at pods', async () => {
  const worm = { name: 'small-worm-turret', kind: 'turret', count: 1, nearest: { x: 20, y: 0 }, distance: 20 }, hit = { type: 'entity_destroyed', name: 'pipe', x: 0, y: 0, tick: 100 };
  for (const [combat, points] of [[{ enemies: [worm] }, 0], [{ alerts: [hit] }, 0], [{}, 1]] as const) {
    const r = rig([near]), bridge = (r.hands.looks as any).p.bridge, raw = bridge.raw;
    bridge.raw = async (q: { code: string }) => (q.code.includes('maxAlerts') ? { ok: true, result: JSON.stringify({ tick: 110, position: { x: 0, y: 0 }, health: 250, surface: 'nauvis', ...combat }) } : raw(q));
    const said = (await glance.run(r.hands, {}) as any).unclaimed[0];
    assert.equal(r.hovered.length, points);
    assert.match(said, points ? /20 inserter/ : /not looked inside yet/);
  }
});
