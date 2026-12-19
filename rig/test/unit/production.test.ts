// Unit tests: the production window look on a fake player: frame choice, layout, the read, and the failure paths (chat box, never opens, read error).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FRAMES, frameFor, lookProduction, readWindow, onTargetRun, PRODUCTION_LAYOUTS } from '../../src/production.ts';
import { Looks } from '../../src/looks.ts';

type Fake = { p: any; log: string[]; state: { opened: string; chat: boolean; cursor: string | null; read: unknown } };
function fake(over: { chat?: boolean; neverOpens?: boolean; readThrows?: boolean; closeFails?: boolean } = {}): Fake {
  const log: string[] = [];
  const state = { opened: 'none', chat: over.chat ?? false, cursor: null as string | null, read: { open: true, rows: [{ item: 'iron-plate', produced: 29.996, consumed: 12 }] } as unknown };
  const p: any = {
    name: 's1', window: { w: 1280, h: 720, pxPerPt: 2 },
    bridge: { raw: async (r: { code: string }) => {
      log.push('lua');
      if (r.code.includes('game.tick')) return { ok: true, result: JSON.stringify('1000') };
      if (over.readThrows) return { ok: false, error: 'boom' };
      return { ok: true, result: JSON.stringify(state.opened === 'production' ? state.read : { open: false }) };
    } },
    self: async () => ({ opened: state.opened, render_mode: 'game', scale: 1.25, selected: null, tick: 1, cursor: state.cursor ? { name: state.cursor, count: 1 } : null }),
    clearCursor: async () => { log.push('clear cursor'); state.cursor = null; return { ok: true }; },
    view: async () => ({ render_mode: 'game' }),
    nearby: async () => [],
    tap: async (k: string) => {
      log.push('tap ' + k);
      if (k === 'production-statistics') { if (state.chat) return; state.opened = over.neverOpens ? 'none' : state.opened === 'production' ? 'none' : 'production'; }
      if (k === 'toggle-menu') { if (state.chat) state.chat = false; else if (state.opened !== 'none') state.opened = over.closeFails ? state.opened : 'none'; }
    },
    click: async (pt: { x: number; y: number }) => { log.push(`click ${pt.x},${pt.y}`); },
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

test('layout: the frame buttons run left to right on one row, the Items tab is below', () => {
  const l = PRODUCTION_LAYOUTS['1280x720@1.25'];
  assert.ok(l.frames['1m'].x < l.frames['10m'].x && l.frames['10m'].x < l.frames['1h'].x);
  assert.equal(l.frames['1m'].y, l.frames['1h'].y);
  assert.ok(l.itemsTab.y > l.frames['1m'].y);
});

test('look: P opens it, Items and the frame are clicked, rates are read and rounded, the window is closed', async () => {
  const { p, log, state } = fake();
  const r = await lookProduction(p, '10m');
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.view, { frame: '10m', rows: [{ item: 'iron-plate', produced: 30, consumed: 12 }] });
  assert.deepEqual(Object.keys(r.view).sort(), ['frame', 'rows']); // nothing but what the window shows
  assert.deepEqual(Object.keys(r.view.rows[0]).sort(), ['consumed', 'item', 'produced']);
  const l = PRODUCTION_LAYOUTS['1280x720@1.25'];
  const order = log.filter((x) => x !== 'lua');
  assert.deepEqual(order.slice(1, 4), ['tap production-statistics', `click ${l.itemsTab.x},${l.itemsTab.y}`, `click ${l.frames['10m'].x},${l.frames['10m'].y}`]);
  assert.equal(state.opened, 'none');
  assert.equal(log.at(-2), 'release');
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

test('look: already open at the start is read and closed; an unknown frame and a map view are refused without input', async () => {
  const a = fake(); a.state.opened = 'production';
  assert.ok((await lookProduction(a.p, '1m')).ok);
  assert.ok(!a.log.includes('tap production-statistics')); // no blind toggle: it would close it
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
  const l = PRODUCTION_LAYOUTS['1280x720@1.25'];
  for (const f of ['1m', '10m', '1h'] as const) {
    const a = fake();
    await lookProduction(a.p, f);
    const clicks = a.log.filter((x) => x.startsWith('click'));
    assert.deepEqual(clicks.at(-1), `click ${l.frames[f].x},${l.frames[f].y}`);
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
