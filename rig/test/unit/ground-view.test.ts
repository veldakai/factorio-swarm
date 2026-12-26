// ground-view.ts: a window of an own thing opened from the map. The world here: things on the ground, a map that opens on them, a mouse
// that selects what is under it, one window. Checked: in reach, from the map, not in sight, the wrong thing, a window that does not
// open, an attack and a stop in the middle; and that the map is closed and no window open however a call ends.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromHere, withHands, type GroundHands, type MapLook } from '../../src/routines/ground-view.ts';
import { limitChest, type LimitHands } from '../../src/chest-limit.ts';
import { Cancelled, inputStop, stoppable } from '../../src/cancel.ts';
import { Player } from '../../src/player.ts';

type Pos = { x: number; y: number };
const CHEST = { name: 'steel-chest', position: { x: 200.5, y: 40.5 } };
type World = { near?: boolean; dark?: boolean; /** What stands there instead. */ there?: string | null; /** Whose window a click opens; null: none. */ opens?: string | null; /** That many clicks open nothing first. */ deaf?: number; blind?: number; attackAt?: string; noMap?: boolean; stuck?: boolean; aboard?: boolean };

function fake(o: World = {}) {
  const s = { map: false, open: null as string | null, sent: [] as string[], attacked: false, maps: 0, clicks: 0, hand: true, mouse: { x: 0, y: 0 } as Pos, middle: { x: 0, y: 0 } as Pos };
  const send = (what: string) => { const c = inputStop(); if (c) throw c; s.sent.push(what); if (o.attackAt === what) s.attacked = true; };
  const world = (p: Pos): Pos => ({ x: s.middle.x + (p.x - 640) / 50, y: s.middle.y + (p.y - 360) / 50 });
  const under = () => {
    const w = world(s.mouse), name = o.there === undefined ? CHEST.name : o.there;
    return s.map && !s.open && name && Math.abs(w.x - CHEST.position.x) < 0.5 && Math.abs(w.y - CHEST.position.y) < 0.5 && (s.sent.filter((x) => x === 'mouse').length > (o.blind ?? 0)) ? name : null;
  };
  const reply = (code: string): unknown => {
    if (code.includes('physical_position')) return { health: 300, now: 1000, alerts: s.attacked ? [{ key: 'entity_under_attack 1 1', d: 5, fresh: true, tick: 990 }] : [] };
    if (code.includes('is_chunk_visible')) return o.dark ? [1] : [];
    if (code.includes('cursor_ghost')) { const n = under(); return { surface: 'nauvis', mode: s.map ? 3 : 1, zoom: 1, opened: s.open ? 1 : 0, tick: 1, ...(n ? { selected: n, at: CHEST.position } : {}) }; }
    return {};
  };
  const window = () => (s.open ? { name: s.open, type: 'container', position: CHEST.position, status: 'normal', recipe: null, progress: null, inventories: { contents: { size: 48, items: [] } } } : null);
  const h = {
    name: 'a1', window: { w: 1280, h: 720, pxPerPt: 2 },
    bridge: { raw: async (r: { op: string; code?: string }) => (r.op === 'gui' ? { ok: false, error: 'no' } : { ok: true, result: JSON.stringify(reply(r.code ?? '')) }) },
    openEntity: async () => { if (!o.near) return { ok: false, reason: 'out of reach', distance: 200 }; s.open = CHEST.name; return { ok: true, opened: window() }; },
    opened: async () => window(),
    closeGui: async () => { if (s.open) { send('esc'); s.open = null; } return { ok: true }; },
    clearCursor: async () => { s.hand = false; return { ok: true }; },
    openMap: async () => { send('map'); s.map = true; return { ok: true }; },
    closeMap: async () => { if (s.map && !o.stuck) { send('map off'); s.map = false; } return s.map ? { ok: false, reason: 'map did not close' } : { ok: true }; },
    releaseAll: async () => {},
    view: async () => ({ position: s.map ? s.middle : { x: 0, y: 0 }, zoom: 1, density: 2, render_mode: s.map ? 'chart_zoomed_in' : 'game', ...(o.aboard ? { aboard: true } : {}) }),
    toScreen: (p: Pos) => ({ x: 640 + (p.x - s.middle.x) * 50, y: 360 + (p.y - s.middle.y) * 50 }),
    moveMouse: async (p: Pos) => { send('mouse'); s.mouse = p; },
    click: async (p: Pos) => { send('click'); s.mouse = p; const n = under(); if (n && ++s.clicks > (o.deaf ?? 0)) s.open = o.opens === undefined ? n : o.opens; },
    tap: async (k: string) => { send(k); if (k === 'toggle-menu') { assert.ok(s.open, 'Escape with no window open brings up the menu of the game'); s.open = null; } },
    seq: async () => { send('seq'); },
    until: async (read: () => Promise<unknown>, ok: (v: any) => boolean) => { for (let i = 0; ; i++) { const value = await read(); if (ok(value) || i > 3) return { held: ok(value), value }; const c = inputStop(); if (c) throw c; await new Promise((r) => setTimeout(r, 50)); } },
  };
  const looks = { map: async (b: { left_top: Pos; right_bottom: Pos }) => {
    if (o.noMap) return { ok: false, reason: 'map did not open' };
    s.maps++; await h.openMap(); s.middle = { x: (b.left_top.x + b.right_bottom.x) / 2, y: (b.left_top.y + b.right_bottom.y) / 2 }; return { ok: true };
  } };
  return { h: h as unknown as GroundHands, looks: looks as unknown as MapLook, s };
}
/** A gesture as the tools have it: opens the window, does its work, closes it. A tap in its middle can bring the attack or the stop. */
const gesture = (during?: () => Promise<void>) => async (h: GroundHands): Promise<{ ok: boolean; reason?: string; next?: string; set?: string }> => {
  const o = await h.openEntity(CHEST);
  if (!o.ok) return { ok: false, reason: o.reason };
  try { await during?.(); return { ok: true, set: o.opened.name }; }
  catch (e) { return { ok: false, reason: (e as Error).message }; }
  finally { await h.closeGui().catch(() => {}); }
};
const left = (f: ReturnType<typeof fake>) => assert.deepEqual([f.s.map, f.s.open], [false, null]);

test('in reach: the hands do it as before, the map stays shut', async () => {
  const f = fake({ near: true });
  assert.deepEqual(await fromHere(f.h, f.looks, CHEST, gesture()), { ok: true, set: 'steel-chest' });
  assert.equal(f.s.maps, 0);
  left(f);
});

test('out of reach: opened from the map, said so, the hand emptied first, map and window closed', async () => {
  const f = fake();
  assert.deepEqual(await fromHere(f.h, f.looks, CHEST, gesture()), { ok: true, set: 'steel-chest', from_map: true });
  assert.deepEqual([f.s.maps, f.s.clicks, f.s.hand], [1, 1, false]);
  left(f);
  const slow = fake({ blind: 1 }); // the first move of the mouse is lost
  assert.equal((await fromHere(slow.h, slow.looks, CHEST, gesture())).from_map, true);
});

test('not in sight: nothing is clicked, one try, and the answer tells the caller to walk and why', async () => {
  const f = fake({ dark: true }), r = await fromHere(f.h, f.looks, CHEST, gesture());
  assert.deepEqual([r.ok, r.reason, f.s.maps, f.s.clicks], [false, 'out of reach', 1, 0]);
  assert.match(r.not_from_map!, /no radar, roboport or teammate sees the place/);
  left(f);
});

test('another thing stands there, or nothing: never clicked, two tries, then the caller walks', async () => {
  for (const [there, why] of [['iron-chest', /^iron-chest is under the mouse there, not steel-chest/], [null, /finds no steel-chest there/]] as const) {
    const f = fake({ there }), r = await fromHere(f.h, f.looks, CHEST, gesture());
    assert.deepEqual([r.ok, r.reason, f.s.maps, f.s.sent.includes('click')], [false, 'out of reach', 2, false]);
    assert.match(r.not_from_map!, why);
    left(f);
  }
});

test('the window does not open, or another one does: once more, then the caller walks', async () => {
  const f = fake({ opens: null }), r = await fromHere(f.h, f.looks, CHEST, gesture());
  assert.deepEqual([r.reason, r.not_from_map, f.s.maps], ['out of reach', 'the window of steel-chest did not open', 2]);
  left(f);
  const g = fake({ opens: 'inserter' });
  assert.match((await fromHere(g.h, g.looks, CHEST, gesture())).not_from_map!, /the window of inserter opened instead/);
  left(g);
  const once = fake({ deaf: 1 }); // the second try does it
  assert.deepEqual([(await fromHere(once.h, once.looks, CHEST, gesture())).from_map, once.s.maps], [true, 2]);
  const none = fake({ noMap: true });
  assert.match((await fromHere(none.h, none.looks, CHEST, gesture())).not_from_map!, /the map did not show the place \(map did not open\)/);
});

test('a failure inside the window is the answer: no second try, no walk', async () => {
  const f = fake(), r = await fromHere(f.h, f.looks, CHEST, gesture(async () => { throw new Error('no such item: moon-cheese'); }));
  assert.deepEqual([r.reason, r.from_map, r.not_from_map, f.s.maps], ['no such item: moon-cheese', true, undefined, 1]);
  left(f);
});

test('an attack near the body in the middle ends the call at once, closed up, and nobody walks', async () => {
  const f = fake(), r = await fromHere(f.h, f.looks, CHEST, gesture(async () => { f.s.attacked = true; for (let i = 0; i < 100; i++) { const c = inputStop(); if (c) throw c; await new Promise((x) => setTimeout(x, 100)); } }));
  assert.deepEqual([r.ok, r.interrupted, r.not_from_map, f.s.maps], [false, 'alarm', undefined, 1]);
  assert.match(r.reason!, /your character is in danger.*get safe/);
  assert.doesNotMatch(r.reason!, /out of reach|off screen/);
  left(f);
  const before = fake(); before.s.attacked = true; // already under attack
  assert.deepEqual([(await fromHere(before.h, before.looks, CHEST, gesture())).interrupted, before.s.clicks], ['alarm', 0]);
  left(before);
});

test('a stop from outside: the map is closed, and nothing of the call is sent after it', async () => {
  const f = fake(), stop = new AbortController();
  const c = await stoppable(() => fromHere(f.h, f.looks, CHEST, gesture(async () => { stop.abort(new Cancelled('chat')); const x = inputStop(); if (x) throw x; })), { hands: {}, limitMs: 60_000, signals: [stop.signal] });
  assert.deepEqual([c.why, c.value?.ok, c.value?.interrupted, f.s.maps], ['chat', false, 'chat', 1]);
  left(f);
  const n = f.s.sent.length;
  await new Promise((r) => setTimeout(r, 5000));
  assert.equal(f.s.sent.length, n);
});

test('a map that does not close is said, and nobody walks with it open', async () => {
  const f = fake({ stuck: true }), r = await fromHere(f.h, f.looks, CHEST, gesture());
  assert.match(r.next!, /call close_map before anything else/);
  assert.equal(r.not_from_map, undefined);
});

test('a real gesture through it: the limit of a far chest is read in its window', async () => {
  const f = fake(), r = await fromHere(f.h, f.looks, CHEST, (h) => limitChest(h as unknown as LimitHands, CHEST, 'none'));
  assert.deepEqual([r.ok, r.from_map, r.ok && r.open_slots], [true, true, 48]);
  left(f);
});

test('withHands on the real Player: its own state still works, the replaced hand is the one called', async () => {
  const p = new Player({ raw: async () => ({ ok: true, result: '{"render_mode":"game"}' }), on: () => {}, close: () => {} } as never, 'a1');
  const h = withHands(p, { openEntity: async () => ({ ok: false, reason: 'replaced' }) });
  assert.deepEqual([h.name, (await h.openEntity(CHEST) as { reason?: string }).reason, (await h.view()).render_mode], ['a1', 'replaced', 'game']);
  assert.equal(p.openEntity === h.openEntity, false);
});
