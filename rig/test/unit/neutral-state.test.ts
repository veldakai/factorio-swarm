// Unit: neutralState and ready(settle) with the real Player over a fake client: map open, window open, cursor held, something that stays open.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player, neutralState } from '../../src/player.ts';
import { ready } from '../../src/senses.ts';
import { KEYS } from '../../src/keys.ts';

type Req = Record<string, any>;
/** A client whose map, window and cursor answer the real keys: M toggles the map, Escape closes the window, Q clears the cursor. */
function fake(start: { map?: boolean; aboard?: boolean; opened?: string; cursor?: string; research?: boolean; menu?: string[] }, stuck: { map?: boolean; window?: boolean } = {}) {
  const st = { map: !!start.map, opened: start.opened ?? 'none', cursor: start.cursor ?? null as string | null, research: !!start.research, menu: [...(start.menu ?? [])], alt: false };
  const keys: string[] = [];
  const down = new Set<string>();
  const json = () => JSON.stringify({ name: 't', position: { x: 0, y: 0 }, zoom: 1, density: 2, tick: 1, health: 250, reach: { build: 10, reach: 10, resource: 2.7 },
    render_mode: st.map ? 'chart_zoomed_in' : 'game', ...(start.aboard ? { aboard: true } : {}), opened: st.opened, cursor: st.cursor ? { name: st.cursor, count: 1 } : '\0', inventory: [], crafting: [] });
  const bridge = { raw: async (r: Req) => {
    if (r.op === 'lua') { // ready() also reads alt mode and the tick for its input probe
      return { ok: true, result: r.code.includes('show_entity_info') ? JSON.stringify({ on: st.alt }) : r.code.includes('tostring(game.tick)') ? '1' : json() };
    }
    // The research screen has no gui_type: only the widget tree shows it (class TechnologyGui at depth 1).
    if (r.op === 'gui') return { ok: true, widgets: st.menu.length ? [[st.menu.at(-1), 0, 0, 552, 870, 1, 0, -1]] : st.research ? [['13TechnologyGui', 0, 0, 2560, 1440, 1, 0, -1]] : [] };
    for (const s of r.op === 'seq' ? r.steps : [r]) {
      if (s.op !== 'key') continue;
      if (s.down) down.add(s.key); else down.delete(s.key);
      if (!s.down) continue;
      keys.push(s.key);
      if (st.menu.length) { if (s.key === KEYS['toggle-menu']) st.menu.pop(); continue; } // the menu takes every key; Escape goes back one level
      if (s.key === KEYS['show-info']) st.alt = !st.alt;
      if (s.key === KEYS['toggle-map'] && !stuck.map) st.map = !st.map;
      if (s.key === KEYS['toggle-menu'] && !stuck.window) { if (st.research) st.research = false; else st.opened = 'none'; }
      if (s.key === KEYS['clear-cursor']) st.cursor = null;
    }
    return { ok: true };
  }, close() {} };
  return { p: new Player(bridge as any, 't'), bridge: bridge as any, st, keys, down };
}

test('map open: neutralState closes it with the map key and reports ok', async () => {
  const f = fake({ map: true });
  const n = await neutralState(f.p);
  assert.deepEqual(n, { ok: true, open: [] });
  assert.equal(f.st.map, false);
  assert.deepEqual(f.keys, [KEYS['toggle-map']]);
});

test('aboard a platform its view is the plain one: ready, neutral and closeMap press no map key; a window is still closed', async () => {
  const f = fake({ map: true, aboard: true, opened: 'entity' });
  assert.deepEqual(await neutralState(f.p), { ok: true, open: [] });
  assert.deepEqual(f.keys, [KEYS['toggle-menu']]);
  assert.equal((await ready(f.bridge, 't', 2000, async () => {})).ok, true);
  assert.equal((await ready(f.bridge, 't', 2000)).ok, true);
  assert.equal((await f.p.closeMap()).ok, true);
  assert.deepEqual(f.keys, [KEYS['toggle-menu']]);
});

test('window and cursor open: closed with Escape and Q, in that order', async () => {
  const f = fake({ opened: 'entity', cursor: 'iron-plate' });
  assert.equal((await neutralState(f.p)).ok, true);
  assert.deepEqual(f.keys, [KEYS['toggle-menu'], KEYS['clear-cursor']]);
});

test('the settings screen of the game menu with an item in the hand: Escape until it is closed, then Q', async () => {
  const f = fake({ cursor: 'wooden-chest', menu: ['11GameMenuGui', '16OtherSettingsGui'] });
  assert.deepEqual(await neutralState(f.p, { timeoutMs: 8000 }), { ok: true, open: [] });
  assert.deepEqual(f.keys, [KEYS['toggle-menu'], KEYS['toggle-menu'], KEYS['clear-cursor']]);
  const g = fake({ menu: ['16OtherSettingsGui'] });
  assert.equal((await g.p.closeGui()).ok, true);
  assert.deepEqual(g.keys, [KEYS['toggle-menu']], 'a tool that starts by closing windows closes it too');
});

test('a key held when the run stopped is released first', async () => {
  const f = fake({});
  await f.p.key('w', true);
  assert.equal(f.down.size, 1);
  assert.equal((await neutralState(f.p)).ok, true);
  assert.equal(f.down.size, 0);
});

test('nothing open: no input at all', async () => {
  const f = fake({});
  assert.equal((await neutralState(f.p)).ok, true);
  assert.deepEqual(f.keys, []);
});

test('a map that does not close: false after the timeout and the answer names it', async () => {
  const f = fake({ map: true }, { map: true });
  const n = await neutralState(f.p, { timeoutMs: 1500 });
  assert.equal(n.ok, false);
  assert.deepEqual(n.open, ['the map (chart_zoomed_in)']);
});

test('ready: start with the map open closes it and proceeds', async () => {
  const f = fake({ map: true });
  const r = await ready(f.bridge, 't', 20_000, () => neutralState(f.p));
  assert.equal(r.ok, true);
  assert.equal(f.st.map, false);
});

test('ready: start with a window and an item on the cursor closes both and proceeds', async () => {
  const f = fake({ opened: 'controller', cursor: 'coal' });
  const r = await ready(f.bridge, 't', 20_000, () => neutralState(f.p));
  assert.equal(r.ok, true);
  assert.deepEqual([f.st.opened, f.st.cursor], ['none', null]);
});

test('ready: something that cannot be closed fails after the tries and names it', async () => {
  const f = fake({ opened: 'entity' }, { window: true });
  const t0 = Date.now();
  const r = await ready(f.bridge, 't', 60_000, () => neutralState(f.p, { timeoutMs: 600 }));
  assert.equal(r.ok, false);
  assert.match((r as any).reason, /^player t not ready after \d+ s: still open: a window \(entity\) after 3 tries to close it$/);
  assert.ok(Date.now() - t0 < 15_000); // the tries, not the whole 60 s
});

test('ready without settle keeps its old meaning: only the view counts', async () => {
  const f = fake({ opened: 'entity' });
  assert.equal((await ready(f.bridge, 't', 300)).ok, true);
  const m = fake({ map: true });
  const r = await ready(m.bridge, 't', 300);
  assert.match((r as any).reason, /view is chart_zoomed_in, not the game/);
});

test('the research screen (no gui_type, self() shows a clean game) is seen in the widget tree and closed with one Escape', async () => {
  const f = fake({ research: true });
  const n = await neutralState(f.p);
  assert.deepEqual(n, { ok: true, open: [] });
  assert.equal(f.st.research, false);
  assert.deepEqual(f.keys, [KEYS['toggle-menu']]);
});

test('no research screen: neutralState presses no Escape (it would open the game menu)', async () => {
  const f = fake({});
  assert.equal((await neutralState(f.p)).ok, true);
  assert.deepEqual(f.keys, []);
});

test('a research screen that will not close: false after the timeout, named', async () => {
  const f = fake({ research: true }, { window: true });
  const n = await neutralState(f.p, { timeoutMs: 1500 });
  assert.equal(n.ok, false);
  assert.deepEqual(n.open, ['a covering window (TechnologyGui)']);
});

test('without a readable widget tree the research screen is not guessed: no Escape', async () => {
  const f = fake({ research: true });
  const raw = f.bridge.raw;
  f.bridge.raw = async (r: Req) => (r.op === 'gui' ? { ok: false, error: 'unknown op gui' } : raw(r));
  assert.equal((await neutralState(f.p)).ok, true);
  assert.deepEqual(f.keys, []);
});

test('Player.ready: a research screen left open by a stopped tool is closed before the input probe, and ready says so when it cannot', async () => {
  const f = fake({ research: true });
  const r = await f.p.ready(20_000);
  assert.equal(r.ok, true);
  assert.equal(f.st.research, false);
  const g = fake({ research: true }, { window: true });
  const bad = await g.p.ready(20_000);
  assert.equal(bad.ok, false);
  assert.match((bad as any).reason, /^player t not ready: still open: a covering window \(TechnologyGui\)$/);
});

test('halted: an input call rejects at once, senses still read, releaseAll and neutralState still send', async () => {
  const f = fake({ map: true });
  await f.p.key('w', true);
  f.p.halt();
  const before = f.keys.length;
  await assert.rejects(f.p.tap('toggle-map'), /halted: the run is stopping/);
  await assert.rejects(f.p.key('a', true), /halted/);
  await assert.rejects(f.p.seq([{ op: 'key', key: 'q', down: true }]), /halted/);
  assert.equal(f.keys.length, before, 'nothing reached the bridge');
  assert.equal((await f.p.self()).render_mode, 'chart_zoomed_in', 'senses still read');
  assert.equal((await neutralState(f.p)).ok, true);
  assert.equal(f.st.map, false);
  assert.equal(f.down.size, 0, 'the held key was released');
  await assert.rejects(f.p.tap('toggle-map'), /halted/); // still latched after neutral
});

test('an abandoned tool that keeps sending cannot reopen the map after neutralState', async () => {
  const f = fake({});
  let rejected = '';
  const tool = (async () => { for (;;) { await f.p.tap('toggle-map'); await new Promise((r) => setTimeout(r, 20)); } })().catch((e) => { rejected = e.message; });
  await new Promise((r) => setTimeout(r, 110));
  f.p.halt();
  const n = await neutralState(f.p);
  const sent = f.keys.length;
  await new Promise((r) => setTimeout(r, 200));
  await tool;
  assert.equal(n.ok, true);
  assert.match(rejected, /halted/);
  assert.equal(f.keys.length, sent, 'no input after the latch except neutral own');
  assert.equal(f.st.map, false);
});
