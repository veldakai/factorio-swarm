// Unit tests: the production window look on a fake player: frame choice, layout, the read, and the failure paths (chat box, never opens, read error).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FRAMES, frameFor, lookProduction, readWindow, onTargetRun } from '../../src/production.ts';
import { Looks } from '../../src/looks.ts';

type State = { opened: string; chat: boolean; cursor: string | null; frame: number; made: number; used: number; noLists: boolean; surface: string; queries: any[]; read: unknown };
type Fake = { p: any; log: string[]; state: State };
const ITEMS = { x: 314.5, y: 83 }, FLUIDS = { x: 367.5, y: 83 };
const button = (i: number) => ({ x: 322.5 + i * 79, y: 53 }); // the centre of the i-th frame button
/** What the bridge's gui op lists of the window (2 pixels a point): frame buttons, tabs, the lists of things made and used. */
function guiReply(s: State) {
  const w: unknown[][] = [];
  const add = (parent: number, cls: string, r: number[] = [0, 0, 2560, 1440], toggled: boolean | null = null): number =>
    w.push([cls, ...r, parent < 0 ? 0 : (w[parent][5] as number) + 1, 0, parent, toggled]) - 1;
  const root = add(-1, 'agui::TopContainer');
  if (s.opened === 'production') {
    const win = add(root, 'ProductionGui');
    const bar = add(win, 'agui::HorizontalFlow');
    for (let i = 0; i < 9; i++) add(bar, 'agui::TextButton', [(button(i).x - 38) * 2, 88, 152, 36], i === s.frame);
    const tabs = add(win, 'agui::TabbedPane');
    const bar2 = add(tabs, 'agui::Table');
    for (const t of [ITEMS, FLUIDS]) add(bar2, 'agui::Tab', [(t.x - 26) * 2, 144, 104, 44]);
    if (!s.noLists) for (const n of [s.made, s.used]) {
      const list = add(add(add(tabs, 'agui::VerticalScrollPane'), 'agui::VerticalFlow'), 'agui::Table');
      for (let i = 0; i < n; i++) add(list, 'FlowDataFrame', [578, 498 + i * 70, 696, 70]);
    }
  }
  return { ok: true, widgets: w, fields: ['class', 'x', 'y', 'w', 'h', 'depth', 'index', 'parent', 'toggled'] };
}
function fake(over: { chat?: boolean; neverOpens?: boolean; readThrows?: boolean; closeFails?: boolean; noGui?: boolean } = {}): Fake {
  const log: string[] = [];
  const state: State = { opened: 'none', chat: over.chat ?? false, cursor: null, frame: 0, made: 1, used: 1, noLists: false, surface: 'nauvis', queries: [], read: { open: true, rows: [{ item: 'iron-plate', produced: 29.996, consumed: 12 }] } as unknown };
  const p: any = {
    name: 's1', window: { w: 1280, h: 720, pxPerPt: 2 },
    bridge: { raw: async (r: { op: string; code: string }) => {
      if (r.op === 'gui') return over.noGui ? { ok: false, error: 'unknown op gui' } : guiReply(state);
      log.push('lua');
      const args = JSON.parse(/\[==\[(.*?)\]==\]/.exec(r.code)![1]);
      const stats = r.code.includes('get_item_production_statistics');
      if (stats) state.queries.push(args);
      else if (r.code.includes('surface = P.surface.name')) return { ok: true, result: JSON.stringify({ surface: state.surface }) };
      if (stats && args.surface !== state.surface) return { ok: true, result: JSON.stringify({ open: true, changed: true }) };
      if (r.code.includes('game.tick')) return { ok: true, result: JSON.stringify('1000') };
      if (over.readThrows) return { ok: false, error: 'boom' };
      return { ok: true, result: JSON.stringify(state.opened === 'production' ? state.read : { open: false }) };
    } },
    self: async () => ({ surface: state.surface, opened: state.opened, render_mode: 'game', scale: 1.25, selected: null, tick: 1, cursor: state.cursor ? { name: state.cursor, count: 1 } : null }),
    clearCursor: async () => { log.push('clear cursor'); state.cursor = null; return { ok: true }; },
    view: async () => ({ render_mode: 'game' }),
    nearby: async () => [],
    tap: async (k: string) => {
      log.push('tap ' + k);
      if (k === 'production-statistics') { if (state.chat) return; state.opened = over.neverOpens ? 'none' : state.opened === 'production' ? 'none' : 'production'; }
      if (k === 'toggle-menu') { if (state.chat) state.chat = false; else if (state.opened !== 'none') state.opened = over.closeFails ? state.opened : 'none'; }
    },
    click: async (pt: { x: number; y: number }) => { log.push(`click ${pt.x},${pt.y}`); if (pt.y === button(0).y) state.frame = Math.round((pt.x - button(0).x) / 79); },
    until: async (read: () => Promise<any>, pred: (v: any) => boolean) => { const v = await read(); return { held: pred(v), value: v }; },
    releaseAll: async () => { log.push('release'); },
    closeGui: async () => { if (state.opened !== 'none') await p.tap('toggle-menu'); return state.opened === 'none' ? { ok: true } : { ok: false, reason: 'gui still open' }; },
  };
  return { p, log, state };
}

test('frames: the shortest one that covers the window, none beyond an hour', () => {
  assert.equal(frameFor(1), '1m');
  assert.equal(frameFor(2), '10m');
  assert.equal(frameFor(10), '10m'); // exactly the frame
  assert.equal(frameFor(10.5), '1h');
  assert.equal(frameFor(60), '1h');
  assert.equal(frameFor(60.5), null);
  assert.deepEqual(Object.keys(FRAMES), ['1m', '10m', '1h']);
});

test('look: a window without a row says nothing was made and the statistics are not asked for (asking creates them: a desync)', async () => {
  const { p, state } = fake(); state.made = 0; state.used = 0;
  state.read = { open: true, rows: {} }; // an empty Lua table
  assert.deepEqual(await lookProduction(p, '1m'), { ok: true, view: { frame: '1m', rows: [] } });
  assert.deepEqual(state.queries.map((q) => q.made), [false]);
  assert.equal(state.opened, 'none');
});

test('look: one row on either side proves the statistics exist', async () => {
  for (const [made, used] of [[1, 0], [0, 1]]) {
    const { p, state } = fake(); state.made = made; state.used = used;
    assert.ok((await lookProduction(p, '1m')).ok);
    assert.deepEqual(state.queries.map((q) => q.made), [true]);
  }
});

test('look: lists not found on screen, or no gui op: refused with a reason, the statistics are not asked for', async () => {
  const a = fake(); a.state.noLists = true;
  assert.deepEqual(await lookProduction(a.p, '1m'), { ok: false, reason: 'production look failed: the rows of the production window were not found on screen' });
  assert.deepEqual(a.state.queries.map((q) => q.made), [false]);
  assert.equal(a.state.opened, 'none');
  const b = fake({ noGui: true });
  assert.deepEqual(await lookProduction(b.p, '1m'), { ok: false, reason: 'the screen cannot be read: unknown op gui' });
  assert.deepEqual(b.state.queries, []);
  assert.deepEqual(b.log, []);
});

test('look: P opens it, Items and the frame are clicked, rates are read and rounded, the window is closed', async () => {
  const { p, log, state } = fake();
  const r = await lookProduction(p, '10m');
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.view, { frame: '10m', rows: [{ item: 'iron-plate', produced: 30, consumed: 12 }] });
  assert.deepEqual(Object.keys(r.view).sort(), ['frame', 'rows']); // nothing but what the window shows
  assert.deepEqual(Object.keys(r.view.rows[0]).sort(), ['consumed', 'item', 'produced']);
  const order = log.filter((x) => x !== 'lua');
  assert.deepEqual(order.slice(1, 4), ['tap production-statistics', `click ${ITEMS.x},${ITEMS.y}`, `click ${button(2).x},${button(2).y}`]);
  assert.equal(state.opened, 'none');
  assert.equal(log.at(-2), 'release');
});

test('look: a surface that changes between the rows seen and the statistics fails the look; the Lua compares before it asks', async () => {
  const { p, state } = fake();
  const raw = p.bridge.raw;
  let code = '';
  p.bridge.raw = async (r: { op: string; code: string }) => {
    if (r.op === 'lua' && r.code.includes('get_item_production_statistics')) { code = r.code; state.surface = 'other'; } // moved after the rows were seen
    return raw(r);
  };
  assert.deepEqual(await lookProduction(p, '1m'), { ok: false, reason: 'production look failed: surface changed during the look' });
  assert.deepEqual(state.queries.map((q) => q.surface), ['nauvis']);
  assert.ok(code.indexOf('P.surface.name ~= A.surface') > 0 && code.indexOf('P.surface.name ~= A.surface') < code.indexOf('get_item_production_statistics('));
  assert.equal(state.opened, 'none');
});

test('look with graphs: the Fluids tab is clicked after the items were read, both graphs come back, and the window is closed', async () => {
  const { p, log, state } = fake();
  const flow = { made: [1, 2], used: [0, 1] };
  Object.defineProperty(state, 'read', { get: () => (state.queries.at(-1).fluids ? { open: true, rows: [], graph: { 'crude-oil': flow } } : { open: true, rows: [], graph: { coal: flow } }) });
  const looks = new Looks(p), r = await looks.production('1h', { graph: { items: ['coal'], fluids: ['crude-oil'] } });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.value.graph, { coal: flow, 'crude-oil': flow });
  assert.deepEqual(state.queries.map((q) => [q.graph, q.fluids ?? false, q.per]), [[['coal'], false, 5], [['crude-oil'], true, 5]]);
  assert.deepEqual(log.filter((x) => x.startsWith('click')).at(-1), `click ${FLUIDS.x},${FLUIDS.y}`);
  assert.equal(state.opened, 'none');
  const again = await looks.production('1h');
  assert.ok(again.ok && again.remembered && again.value.graph === undefined, 'the graph is not remembered');
});

test('the statistics of fluids are asked for only when a pumpjack holds what it pumped (asking creates them: a desync)', async () => {
  const { p } = fake(), raw = p.bridge.raw;
  let code = '';
  p.bridge.raw = async (r: { op: string; code: string }) => { if (r.op === 'lua' && r.code.includes('get_fluid_production_statistics')) code = r.code; return raw(r); };
  await lookProduction(p, '1h');
  const proof = code.indexOf('if not pumped then return');
  assert.ok(proof > 0 && proof < code.indexOf('P.force.get_fluid_production_statistics('));
});

test('readWindow: nothing when the window is not open', async () => {
  const { p } = fake();
  assert.deepEqual(await readWindow(p, '1m'), { open: false, rows: [] });
});

test('look: a chat box that swallowed P is closed by Escape, then P opens it', async () => {
  const { p, log, state } = fake({ chat: true });
  const r = await lookProduction(p, '1m');
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(log.includes('tap toggle-menu'));
  assert.equal(state.opened, 'none');
});

test('look: a window that never opens fails with a reason and leaves nothing held', async () => {
  const { p, log, state } = fake({ neverOpens: true });
  const r = await lookProduction(p, '1h');
  assert.deepEqual(r, { ok: false, reason: 'production window did not open' });
  assert.equal(state.opened, 'none');
  assert.ok(log.includes('release'));
});

test('look: a read error in the middle closes the window and returns ok false', async () => {
  const { p, log, state } = fake({ readThrows: true });
  const r = await lookProduction(p, '1m');
  assert.equal(r.ok, false);
  assert.match((r as any).reason, /production look failed/);
  assert.equal(state.opened, 'none');
  assert.ok(log.includes('release'));
});

test('look: already open at the start is closed and opened anew (a "Universe statistics" tick shows rows of other surfaces); an unknown frame and a map view are refused without input', async () => {
  const a = fake(); a.state.opened = 'production';
  assert.ok((await lookProduction(a.p, '1m')).ok);
  assert.deepEqual(a.log.filter((x) => x.startsWith('tap')).slice(0, 2), ['tap toggle-menu', 'tap production-statistics']);
  assert.equal(a.state.opened, 'none');
  const b = fake();
  assert.equal((await lookProduction(b.p, '2m' as any)).ok, false);
  assert.deepEqual(b.log, []);
  const c = fake(); c.p.self = async () => ({ opened: 'none', render_mode: 'chart', scale: 1.25 });
  assert.deepEqual(await lookProduction(c.p, '1m'), { ok: false, reason: 'map view is open: close it first' });
  assert.ok(!c.log.some((x) => x.startsWith('tap')));
});

test('Looks.production: remembered per frame with its own freshness; the second call makes no gesture', async () => {
  const { p, log } = fake();
  const looks = new Looks(p);
  const a = await looks.production('1m');
  assert.ok(a.ok, JSON.stringify(a));
  assert.equal(a.remembered, false);
  assert.equal(looks.memory.windowOf('production_1m'), 1800);
  assert.equal(looks.memory.windowOf('production_10m'), 18000);
  assert.equal(looks.memory.windowOf('production_1h'), 108000);
  const gestures = () => log.filter((x) => x !== 'lua').length;
  const n = gestures();
  const b = await looks.production('1m');
  assert.ok(b.ok && b.remembered);
  assert.equal(gestures(), n, 'no new gesture');
  const c = await looks.production('10m'); // another frame is another fact
  assert.ok(c.ok && !c.remembered);
});

test('look: a character screen and an item in hand are cleared first, before P is pressed', async () => {
  const a = fake(); a.state.opened = 'controller'; a.state.cursor = 'assembling-machine-1';
  const r = await lookProduction(a.p, '1m');
  assert.ok(r.ok, JSON.stringify(r));
  const order = a.log.filter((x) => x !== 'lua');
  assert.equal(order[0], 'clear cursor');
  assert.ok(order.indexOf('tap toggle-menu') < order.indexOf('tap production-statistics'), 'the character screen is closed before P');
  assert.equal(a.state.cursor, null);
  assert.equal(a.state.opened, 'none');
});

test('look: a hand that cannot be emptied refuses before any click on the world', async () => {
  const a = fake(); a.p.clearCursor = async () => ({ ok: false, reason: 'cursor not cleared' });
  assert.deepEqual(await lookProduction(a.p, '1m'), { ok: false, reason: 'cursor not cleared' });
  assert.ok(!a.log.some((x) => x.startsWith('click') || x === 'tap production-statistics'));
});

test('look: each requested frame clicks its own button (a different frame is a different point)', async () => {
  for (const [i, f] of (['1m', '10m', '1h'] as const).entries()) {
    const a = fake();
    await lookProduction(a.p, f);
    const clicks = a.log.filter((x) => x.startsWith('click'));
    assert.deepEqual(clicks.at(-1), `click ${button(i + 1).x},${button(i + 1).y}`);
    assert.equal(new Set(clicks).size, 2);
  }
});

test('look: when the window cannot be closed it is pressed shut only if it is still seen open; never when it is already closed', async () => {
  const stuck = fake({ closeFails: true });
  const r = await lookProduction(stuck.p, '1m');
  assert.ok(r.ok);
  assert.ok(stuck.log.filter((x) => x === 'tap production-statistics').length >= 2, 'a last P closes a window still seen open');
  const closed = fake(); closed.p.closeGui = async () => ({ ok: false, reason: 'boom' });
  closed.state.opened = 'none';
  const never = fake({ neverOpens: true });
  await lookProduction(never.p, '1m');
  assert.equal(never.log.filter((x) => x === 'tap production-statistics').length, 2, 'two tries to open, no blind press afterwards');
});

test('onTargetRun: boundaries of the run of looks a frame apart', () => {
  const h = (xs: [number, number][]) => xs.map(([tick, produced]) => ({ tick, rows: [{ item: 'x', produced, consumed: 0 }] }));
  assert.equal(onTargetRun([], 'x', 10, '1m'), null);
  assert.deepEqual(onTargetRun(h([[0, 10]]), 'x', 10, '1m'), { spanTicks: 3600, looks: 1 }); // exactly the target counts
  assert.equal(onTargetRun(h([[0, 9.99]]), 'x', 10, '1m'), null);
  assert.deepEqual(onTargetRun(h([[0, 10], [3600, 10]]), 'x', 10, '1m'), { spanTicks: 7200, looks: 2 });
  assert.deepEqual(onTargetRun(h([[0, 10], [3961, 10]]), 'x', 10, '1m'), { spanTicks: 3600, looks: 1 });
  assert.deepEqual(onTargetRun(h([[0, 10], [36000, 10]]), 'x', 10, '10m'), { spanTicks: 72000, looks: 2 });
});
