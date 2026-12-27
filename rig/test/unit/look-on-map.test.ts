// Looks.atOnMap with a fake player: a lab keeps what its window showed, and a stop (an alarm) closes the map.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Looks, sawInside } from '../../src/looks.ts';
import { Memory } from '../../src/memory.ts';
import { neutralState } from '../../src/player.ts';
import { MAX_NESTS, readThreats, useKnown } from '../../src/threats.ts';
import { Cancelled, stoppable } from '../../src/cancel.ts';

const LAB = { name: 'lab', type: 'lab', position: { x: 10, y: 10 }, health: 150 };

/** A player whose map opens and closes; the sense behind until answers with `seen`, or never (hangs). */
function player(seen: object | 'hang') {
  const st = { map: false, closes: 0 };
  const view = () => ({ position: { x: 10, y: 10 }, zoom: 1, render_mode: st.map ? 'chart_zoomed_in' : 'game', density: 2 });
  const p = {
    name: 'a1', window: { w: 1200, h: 800, pxPerPt: 2 },
    bridge: { raw: async ({ code }: { code: string }) => ({ ok: true, result: /game\.tick/.test(code) && !/chunks/.test(code) ? '100' : '[]' }) },
    openMap: async () => { st.map = true; return { ok: true }; },
    closeMap: async () => { st.map = false; st.closes++; return { ok: true }; },
    closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => {},
    self: async () => ({ position: { x: 0, y: 0 }, render_mode: view().render_mode, opened: 'none', cursor: null, walking: { walking: false } }),
    view: async () => view(), ptsPerTile: () => 16, toScreen: () => ({ x: 600, y: 400 }), moveMouse: async () => {},
    until: async () => (seen === 'hang' ? new Promise(() => {}) : { held: true, value: seen }),
  };
  return { p, st };
}

test('a lab seen on the map keeps what its window showed, with its age', async () => {
  const { p, st } = player(LAB), memory = new Memory();
  memory.remember('at', 'lab@10,10', { ...LAB, contents: [{ name: 'automation-science-pack', count: 3 }] }, { tick: 40, wall: 7 });
  const r = await new Looks(p as any, memory).atOnMap({ position: LAB.position });
  assert.equal(r.ok, true);
  const kept = memory.recall<any>('lab', 'lab@10,10', { tick: 100, wall: 8 });
  assert.equal(kept?.tick, 40);
  assert.ok(sawInside(kept!.value));
  assert.ok((r as { area?: object }).area);
  assert.equal(st.map, false);
});

test('an alarm while the map is open closes it, also when the look never comes back', async () => {
  const { p, st } = player('hang'), stop = new AbortController();
  setTimeout(() => stop.abort(new Cancelled('alarm')), 30);
  const c = await stoppable(() => new Looks(p as any).atOnMap({ position: LAB.position }), {
    hands: { releaseAll: p.releaseAll, neutral: (ms: number) => neutralState(p as any, { timeoutMs: ms }) }, limitMs: 60_000, signals: [stop.signal], settleMs: 50,
  });
  assert.equal(c.why, 'alarm');
  assert.equal(st.map, false);
  assert.ok(st.closes >= 1);
});

const GUN = { name: 'artillery-turret', type: 'artillery-turret', position: { x: -427.5, y: 478.5 }, health: 2000 };
const ASKED = { name: GUN.name, position: { x: -427, y: 479 } }; // inside the 3x3 gun, 0.7 tiles from its centre

/** As player(), with a hover that keeps showing `shown` and an until that asks its predicate. */
function hovering(shown: object, zoom = 1) {
  const { p, st } = player(shown);
  const view = p.view;
  return { st, p: { ...p, view: async () => ({ ...(await view()), zoom }), zoom: async () => ({ ok: false }), hover: async () => ({ ok: true }),
    bridge: { raw: async ({ code }: { code: string }) => ({ ok: true, result: /P\.selected/.test(code) ? JSON.stringify(shown) : /game\.tick/.test(code) && !/chunks/.test(code) ? '100' : '[]' }) },
    until: async (read: () => Promise<unknown>, pred: (v: unknown) => boolean) => { const value = await read(); return { held: pred(value), value }; } } };
}

test('a thing asked at a point on it, off its centre, is found on the map and on screen', async () => {
  for (const look of ['atOnMap', 'at'] as const) {
    const at = { ...ASKED, position: { x: 10.5, y: 10.5 } }, gun = { ...GUN, position: { x: 10, y: 10 } };
    const r = await new Looks(hovering(gun).p as any)[look](at, { onIt: true });
    assert.equal(r.ok && r.value.name, GUN.name, look);
    assert.deepEqual(await new Looks(hovering({ ...gun, name: 'laser-turret' }).p as any)[look](at, { onIt: true }).then((x) => !x.ok && x.reason), 'nothing there', look);
    // Callers that name the centre (building checks) still take no other place for it.
    assert.equal((await new Looks(hovering(gun).p as any)[look](at)).ok, false, look);
  }
});

test('a map that did not come to the hover zoom is no word on the place', async () => {
  const { p, st } = hovering(GUN, 0.2);
  const r = await new Looks(p as any).atOnMap({ name: GUN.name, position: { x: 10, y: 10 } }, { onIt: true });
  assert.ok(!r.ok && r.reason !== 'nothing there', JSON.stringify(r));
  assert.equal(st.map, false);
});

test('a read of a rectangle cut off at its most entries drops nothing; a whole one drops what it does not show', async () => {
  const run = async (listed: number) => {
    const nests = Array.from({ length: listed }, (_, i) => ({ x: i % 30, y: Math.floor(i / 30), worm: false })), lost: object[] = [];
    const bridge = { raw: async () => ({ ok: true, result: JSON.stringify({ nests }) }) } as never;
    useKnown(bridge, { gone: async (n: object[]) => { lost.push(...n); } } as never);
    await readThreats(bridge, 'a1', { left_top: { x: -100, y: -100 }, right_bottom: { x: 100, y: 100 } }, [{ x: 50, y: 50 }]);
    return lost.length;
  };
  assert.equal(await run(MAX_NESTS), 0);
  assert.equal(await run(MAX_NESTS - 1), 1);
});
