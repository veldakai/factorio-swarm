// Tools that only set or read something, called for a thing far off: from the map without a step, and walking only when the map did not
// do it, with the reason in the answer (rig/src/routines/ground-view.ts).
import '../../../rig/test/unit/skip-waits.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

type Pos = { x: number; y: number };
const AT = { x: 61, y: 2 };
/** An own thing at AT, 60 tiles off. The map shows it unless dark; from beside it (after a walk) it opens by hand. */
function far(name: string, o: { dark?: boolean; window?: object; attacked?: boolean } = {}) {
  const s = { map: false, open: false, walked: false };
  const window = { name, type: 'container', position: AT, status: 'normal', recipe: null, progress: null, inventories: { contents: { size: 48, items: [{ slot: 1, name: 'coal', count: 7 }] } }, ...o.window };
  const beside = async () => { if (!s.walked) return { ok: false, reason: 'out of reach', distance: 60 }; s.open = true; return { ok: true, opened: window }; };
  const f = fakeHands({
    self: async () => ({ tick: 5, position: s.walked ? AT : { x: 1, y: 2 }, inventory: [], cursor: null, opened: s.open ? 'entity' : 'none' }),
    walkTo: async (p: Pos) => { s.walked = true; return { ok: true, position: p }; },
    openEntity: beside, opened: async () => (s.open ? window : null),
    closeGui: async () => { s.open = false; return { ok: true }; }, closeMap: async () => { s.map = false; return { ok: true }; },
    view: async () => ({ position: s.map ? AT : { x: 1, y: 2 }, zoom: 1, density: 2, render_mode: s.map ? 'chart_zoomed_in' : 'game' }),
    toScreen: (p: Pos) => ({ x: 640 + (p.x - AT.x) * 50, y: 360 + (p.y - AT.y) * 50 }),
    tap: async () => { s.open = false; }, ...{ click: async () => { s.open = true; }, moveMouse: async () => {} } as object,
  }, { map: async () => { s.map = true; return { ok: true }; }, at: async () => ({ ok: false, reason: 'off screen' }) });
  for (const k of ['click', 'moveMouse']) (f.hands as any)[k] = async () => { f.calls.push([k]); if (k === 'click') s.open = true; };
  (f.hands.bridge as any).raw = async (r: { op: string; code?: string }) => {
    if (r.op === 'gui') return { ok: false, error: 'no' };
    const c = r.code ?? '', out = c.includes('physical_position') ? { health: 300, now: 1000, alerts: o.attacked && s.open ? [{ key: 'entity_under_attack 1 1', d: 3, fresh: true, tick: 999 }] : [] }
      : c.includes('is_chunk_visible') ? (o.dark ? [1] : []) : c.includes('cursor_ghost') ? { opened: s.open ? 1 : 0, ...(s.map ? { selected: name, at: AT } : {}), tick: 1 } : {};
    return { ok: true, result: JSON.stringify(out) };
  };
  return { ...f, s, walks: () => f.calls.filter((c) => c[0] === 'walkTo').length };
}
const run = (name: string, h: unknown, input: Record<string, unknown>): Promise<any> => defaultTools().get(name)!.run(h as never, input);

test('open_entity far off: read on the map without a step, and closed again', async () => {
  const f = far('steel-chest'), r = await run('open_entity', f.hands, { name: 'steel-chest', ...AT });
  assert.deepEqual([r.ok, r.from_map, r.opened.inventories.contents.items, r.walked], [true, true, [{ slot: 1, name: 'coal', count: 7 }], undefined]);
  assert.deepEqual([f.walks(), f.s.map, f.s.open], [0, false, false]);
});

test('open_entity where nobody sees: it walks, and says why', async () => {
  const f = far('steel-chest', { dark: true }), r = await run('open_entity', f.hands, { name: 'steel-chest', ...AT });
  assert.deepEqual([r.ok, r.from_map, r.walked.tiles, f.walks()], [true, undefined, 60, 1]);
  assert.match(r.not_from_map, /no radar, roboport or teammate sees the place now/);
});

test('an attack at the body while the window is open on the map: no walk into it', async () => {
  const f = far('steel-chest', { attacked: true, window: { limit: 4 } });
  const wait = f.hands.closeGui; // the gesture is still in the window when the watch looks
  (f.hands as any).opened = async () => { await new Promise((r) => setTimeout(r, 900)); return f.s.open ? { name: 'steel-chest', type: 'container', position: AT, inventories: { contents: { size: 48, items: [] } } } : null; };
  (f.hands as any).closeGui = wait;
  const r = await run('open_entity', f.hands, { name: 'steel-chest', ...AT });
  assert.deepEqual([f.walks(), f.s.map], [0, false]);
  assert.match(String(r.reason ?? r.next), /in danger/);
});

test('limit_chest far off reads and sets in the window on the map', async () => {
  const f = far('steel-chest', { window: { limit: 4 } }), r = await run('limit_chest', f.hands, { name: 'steel-chest', ...AT, slots: '4', reason: '' });
  assert.deepEqual([r.ok, r.open_slots, r.from_map, f.walks(), f.s.map], [true, 4, true, 0, false], r.reason);
});

test('look_at that walks after all says why the map did not do', async () => {
  const f = far('steel-chest'), at = { ok: true, value: { name: 'steel-chest', type: 'container', position: AT }, tick: 1, ageTicks: 0, remembered: false };
  (f.hands.looks as any).at = async () => (f.s.walked ? at : { ok: false, reason: 'off screen' });
  const r = await run('look_at', f.hands, { name: 'steel-chest', ...AT });
  assert.deepEqual([r.ok, r.walked.tiles, r.not_from_map], [true, 60, 'not in sight on the map']);
});
