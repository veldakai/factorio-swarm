// platform_build: the plan's geometry and counting, and that the call leaves the remote view however it ends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitZoom, misfits, needs, normalize, platformBuild, runs, shipping, snap, FOUNDATION, type BuildHands, type Entry } from '../../src/routines/platform-build.ts';
import type { Proto, Surface } from '../../src/routines/platform-look.ts';

const proto = (name: string, w: number, h: number, more: Partial<Proto> = {}): [string, Proto] =>
  [name, { name, w, h, item: name, tile: false, weight: 20000, refused: null, rotates: true, collector: false, ...more }];
const PROTOS = new Map([
  proto(FOUNDATION, 1, 1, { tile: true }), proto('crusher', 2, 3, { weight: 100000 }), proto('inserter', 1, 1),
  proto('asteroid-collector', 3, 3, { collector: true, weight: 100000 }), proto('iron-chest', 1, 1, { refused: 'gravity 0' }),
]);
const floor = (x0: number, y0: number, x1: number, y1: number): [number, number][] =>
  Array.from({ length: (x1 - x0 + 1) * (y1 - y0 + 1) }, (_, i) => [x0 + (i % (x1 - x0 + 1)), y0 + Math.floor(i / (x1 - x0 + 1))]);
const surface = (more: Partial<Surface> = {}): Surface =>
  ({ surface: 'platform-1', hub: { x: 0, y: 0 }, stock: {}, tiles: floor(-5, -5, 4, 4), tileGhosts: [], things: [{ name: 'space-platform-hub', ghost: false, x: 0, y: 0, dir: 0, w: 8, h: 8 }], ...more });
const plan = (e: Entry[]) => normalize(e, PROTOS).plan;

test('middles snap as the game does, and a turned crusher is 3 wide', () => {
  assert.equal(snap(-6.2, 2), -6);
  assert.equal(snap(2, 3), 2.5);
  const [c] = plan([{ name: 'crusher', x: 6, y: 1.5, direction: 'east' }]).things;
  assert.deepEqual([c.x, c.y, c.w, c.h, c.dir], [6.5, 2, 3, 2, 4]);
});

test('a foundation rectangle counts each tile once; chests and unknown names are faults', () => {
  const n = normalize([{ name: FOUNDATION, x: 5, y: 0, w: 2, h: 2 }, { name: FOUNDATION, x: 6, y: 0 }, { name: 'iron-chest', x: 0, y: 0 }, { name: 'nothing', x: 0, y: 0 }], PROTOS);
  assert.equal(n.plan.tiles.length, 4);
  assert.equal(n.faults.length, 2);
});

test('misfits: overlap, no floor, and a collector needs space ahead', () => {
  const s = surface();
  assert.match(misfits(plan([{ name: 'inserter', x: 0.5, y: 0.5 }]), s)[0], /overlaps space-platform-hub/);
  assert.match(misfits(plan([{ name: 'inserter', x: 9.5, y: 0.5 }]), s)[0], /no foundation/);
  const collector: Entry = { name: 'asteroid-collector', x: -2.5, y: -6.5 };
  assert.deepEqual(misfits(plan([{ name: FOUNDATION, x: -4, y: -7, w: 3, h: 2 }, collector]), s), []);
  assert.match(misfits(plan([{ name: FOUNDATION, x: -4, y: -8, w: 3, h: 3 }, collector]), s)[0], /hang over empty space/);
});

test('what stands or is a ghost already is not asked twice; the hub stock comes off the rockets', () => {
  const s = surface({ tileGhosts: [[5, 0]], things: [{ name: 'inserter', ghost: false, x: 4.5, y: 0.5, dir: 0, w: 1, h: 1 }, { name: 'crusher', ghost: true, x: 6, y: 1.5, dir: 0, w: 2, h: 3 }] });
  const p = plan([{ name: FOUNDATION, x: 5, y: 0, w: 2 }, { name: 'inserter', x: 4.5, y: 0.5 }, { name: 'inserter', x: 4.5, y: 1.5 }, { name: 'crusher', x: 6, y: 1.5 }]);
  assert.deepEqual(needs(p, s, PROTOS), { [FOUNDATION]: 2, crusher: 1, inserter: 1 });
});

test('one ton to a rocket, rounded up per item', () => {
  const grams = { [FOUNDATION]: 20000, crusher: 100000 };
  assert.deepEqual(shipping({ [FOUNDATION]: 101, crusher: 3 }, { [FOUNDATION]: 1, crusher: 3 }, grams), [{ item: FOUNDATION, count: 100, per_rocket: 50, rockets: 2 }]);
  assert.equal(shipping({ [FOUNDATION]: 51 }, {}, grams)[0].rockets, 2);
});

test('floor runs: rows by nearness to the hub, split at gaps and at the longest drag', () => {
  assert.deepEqual(runs([[0, 6], [1, 6], [3, 6], [0, -5]]), [{ y: -5, x0: 0, x1: 0 }, { y: 6, x0: 0, x1: 1 }, { y: 6, x0: 3, x1: 3 }]);
  assert.equal(runs(floor(0, 0, 19, 0), 16).length, 2);
});

test('the zoom keeps the plan clear of the side panels and the hotbar', () => {
  const z = fitZoom(15, 8, { w: 1280, h: 720 }, 32);
  assert.ok(15 * 32 * z <= 455 + 1e-9 && 8 * 32 * z <= 280 + 1e-9);
  assert.equal(fitZoom(1, 1, { w: 1280, h: 720 }, 32), 1);
});

/** A game that answers the reads by their Lua, with a remote view that opens on M and a ghost cursor. */
function fake(o: { enemies?: number; throwAt?: string } = {}) {
  const state = { mode: 1, surface: 'nauvis', opened: 0, ghost: 'inserter' as string | null };
  const sent: string[] = [];
  const reply = (lua: string): unknown => {
    if (o.throwAt && lua.includes(o.throwAt)) throw new Error('lost');
    if (lua.includes('physical_position')) return { health: 300, enemies: o.enemies ?? 0 };
    if (lua.includes('cursor_ghost')) return { ...state, zoom: 0.5, tick: 1 };
    if (lua.includes('space_platform_state')) return { here: 'nauvis', list: [{ index: 1, name: 'one', location: 'nauvis', state: 'waiting_at_station', hub: true }] };
    if (lua.includes('q.surface.name')) return { name: 'platform-1' };
    if (lua.includes('tileGhosts')) return { surface: state.surface, hub: { x: 0, y: 0 }, stock: {}, tiles: floor(-5, -5, 4, 4), tileGhosts: [], things: [] };
    return [];
  };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 2 },
    bridge: { raw: async (req: { op: string; code?: string }) => (req.op === 'gui' ? { ok: false, error: 'no' } : { ok: true, result: JSON.stringify(reply(req.code ?? '')) }) },
    openMap: async () => { state.mode = 3; state.surface = 'platform-1'; return { ok: true }; },
    closeMap: async () => { state.mode = 1; state.surface = 'nauvis'; return { ok: true }; },
    releaseAll: async () => { sent.push('release'); },
    tap: async (key: string) => { sent.push(key); if (key === 'clear-cursor') state.ghost = null; },
  };
  return { h: h as unknown as BuildHands, state, sent };
}

test('a dry run looks, empties the hand and leaves the remote view', async () => {
  const f = fake();
  const r = await platformBuild(f.h, { dryRun: true, entities: [{ name: 'x', x: 0, y: 0 }] });
  assert.equal(r.platform, 'one');
  assert.deepEqual([f.state.mode, f.state.ghost], [1, null]);
});

test('a fight at the character ends the call before the view is opened', async () => {
  const f = fake({ enemies: 2 });
  const r = await platformBuild(f.h, {});
  assert.equal(r.ok, false);
  assert.match(r.reason!, /in danger/);
  assert.equal(f.state.surface, 'nauvis');
});

test('a read that throws mid-run still ends in the normal view with empty hands', async () => {
  const f = fake({ throwAt: 'tileGhosts' });
  const r = await platformBuild(f.h, {});
  assert.equal(r.ok, false);
  assert.match(r.reason!, /broke off/);
  assert.deepEqual([f.state.mode, f.state.ghost], [1, null]);
});
