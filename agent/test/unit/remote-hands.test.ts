// Tools that only set or read something, called for a thing far off: from the map without a step, and walking only when the map did not
// do it, with the reason in the answer (rig/src/routines/ground-view.ts).
import '../../../rig/test/unit/skip-waits.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultTools, type Tool } from '../../src/tools.ts';
import { callTool } from '../../src/loop.ts';
import { Cancelled } from '../../../rig/src/cancel.ts';
import { fakeHands } from './helpers.ts';
import { WALK_SECONDS } from '../../src/tools.ts';
import { GROUND_SECONDS, GROUND_TOOL_SETTLE_MS, TRIES } from '../../../rig/src/routines/ground-view.ts';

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

test('set_recipe and set_filter far off reach the window on the map', async () => {
  const f = far('assembling-machine-1');
  (f.hands.looks as any).setRecipe = async (m: object, recipe: string, from: any) => from(f.hands, async (p: any) => { const o = await p.openEntity(m); if (!o.ok) return o; await p.closeGui(); return { ok: true, recipe }; });
  const r = await run('set_recipe', f.hands, { name: 'assembling-machine-1', ...AT, recipe: 'pipe' });
  assert.deepEqual([r.ok, r.recipe, r.from_map, f.walks(), f.s.map, f.s.open], [true, 'pipe', true, 0, false, false], r.reason);
  const g = far('inserter', { window: { type: 'inserter', filter: { slots: ['coal', null, null, null, null], on: true, mode: 'whitelist' } } });
  const s = await run('set_filter', g.hands, { name: 'inserter', ...AT, items: ['coal'], mode: 'whitelist', side: '', reason: '' });
  // This fake draws no window tree: the gesture gets as far as its window, opened on the map, and clicks nothing in it.
  assert.deepEqual([s.from_map, g.walks(), g.s.map, g.s.open], [true, 0, false, false], s.reason);
  assert.match(s.reason, /cannot find the filter in the inserter window/);
});

test('pad_request and chest_request far off read the requests on the map', async () => {
  for (const [tool, name, mark, own] of [
    ['pad_request', 'cargo-landing-pad', "~= 'cargo-landing-pad'", { planet: 'nauvis', size: 80, free: 80, way: {}, orbit: {}, platforms: [] }],
    ['chest_request', 'requester-chest', 'logistic_mode', { mode: 'requester', from_buffers: true }],
  ] as const) {
    const f = far(name), raw = (f.hands.bridge as any).raw;
    (f.hands.bridge as any).raw = async (q: { op: string; code?: string }) => (q.code?.includes(mark)
      ? { ok: true, result: JSON.stringify(f.s.open ? { position: AT, items: [], sections: [{ on: true, manual: true, slots: [{ slot: 1, name: 'coal', min: 9, plain: true }] }], ...own } : {}) } : raw(q));
    const r = await run(tool, f.hands, { name, ...AT, item: '', count: 0, radius: 0 });
    assert.deepEqual([r.ok, r.from_map, r.requests?.[0]?.count, f.walks(), f.s.map, f.s.open], [true, true, 9, 0, false, false], JSON.stringify(r));
  }
});

test('silo_auto far off looks on the map; where nobody sees it walks and says why', async () => {
  for (const dark of [false, true]) {
    const f = far('rocket-silo', { dark }), raw = (f.hands.bridge as any).raw;
    (f.hands as any).nearby = async () => [{ name: 'rocket-silo', position: AT, reachable: false }];
    (f.hands.bridge as any).raw = async (q: { op: string; code?: string }) => (q.code?.includes('use_transitional_requests')
      ? { ok: true, result: JSON.stringify(f.s.open ? { ...AT, on: false, asks: {}, cargo: {}, trash: {}, covered: true, robots: 5 } : {}) } : raw(q));
    const r = await run('silo_auto', f.hands, { ...AT, on: 'look' });
    assert.deepEqual([r.ok, r.automatic, r.from_map, f.walks(), f.s.map, f.s.open], [true, false, dark ? undefined : true, dark ? 1 : 0, false, false], r.reason);
    if (dark) assert.match(r.not_from_map, /no radar, roboport or teammate sees/); else assert.equal(r.not_from_map, undefined);
  }
});

test('launch_rocket: a dry run looks into the silo on the map, a real one walks there', async () => {
  for (const dry of [true, false]) {
    const f = far('rocket-silo', { window: { type: 'rocket-silo', recipe: 'rocket-part', progress: 0, rocket: { parts: 3, parts_needed: 50, stage: 'building_rocket' }, inventories: { input: { size: 3, items: [] }, cargo: { size: 10, items: [] } } } }), raw = (f.hands.bridge as any).raw;
    (f.hands as any).nearby = async () => [{ name: 'rocket-silo', position: AT, reachable: false }];
    (f.hands.bridge as any).raw = async (q: { op: string; code?: string }) => {
      const c = q.code ?? '', own = c.includes('use_transitional_requests') ? {} : c.includes('return tostring(game.tick)') ? 5 : c.includes('force.platforms') ? { here: 'nauvis', list: [] }
        : c.includes('cursor_ghost') || c.includes('physical_position') || c.includes('is_chunk_visible') || q.op === 'gui' ? undefined : [{ name: 'rocket-fuel', amount: 1, stack: 20 }];
      return own === undefined ? raw(q) : { ok: true, result: JSON.stringify(own) };
    };
    const r = await run('launch_rocket', f.hands, { ...AT, target: 'new', cargo: [], count: 0, dry_run: dry, wait_seconds: 0 });
    assert.deepEqual([r.silo?.parts, r.from_map, f.walks(), f.s.map, r.launched], [3, dry ? true : undefined, dry ? 0 : 1, false, false], JSON.stringify(r));
  }
});

test('look_at that walks after all says why the map did not do', async () => {
  const f = far('steel-chest'), at = { ok: true, value: { name: 'steel-chest', type: 'container', position: AT }, tick: 1, ageTicks: 0, remembered: false };
  (f.hands.looks as any).at = async () => (f.s.walked ? at : { ok: false, reason: 'off screen' });
  const r = await run('look_at', f.hands, { name: 'steel-chest', ...AT });
  assert.deepEqual([r.ok, r.walked.tiles, r.not_from_map], [true, 60, 'not in sight on the map']);
});

test('every tool that sets from the map declares time for both tries, the whole walk and the window', () => {
  for (const name of ['open_entity', 'set_recipe', 'set_filter', 'limit_chest', 'pad_request', 'chest_request']) {
    const t = defaultTools().get(name)!;
    assert.ok(t.deadlineSeconds!({ name: 'steel-chest', ...AT, radius: 0 }) >= TRIES * GROUND_SECONDS + WALK_SECONDS + 30, name);
  }
});

test('a stopped call of a tool with a longer settle still gives its own answer', async () => {
  for (const name of ['limit_chest', 'set_recipe']) assert.equal(defaultTools().get(name)!.settleMs, GROUND_TOOL_SETTLE_MS, name);
  const stop = new AbortController();
  // Real time: the settle is counted by a timer, which the skipped waits would end at once.
  const slow: Tool = { name: 'limit_chest', description: '', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, settleMs: 20_000,
    run: async () => { stop.abort(new Cancelled('chat')); await new Promise((r) => setImmediate(r)); return { ok: false, reason: 'put back', interrupted: 'chat' }; } };
  const c = await callTool(slow, fakeHands({}).hands as never, {}, { limitMs: 60_000, signals: [stop.signal] });
  assert.equal((c.result as { reason?: string }).reason, 'put back');
});
