// ground-view.ts: a window of an own thing opened from the map. The world here: things on the ground, a map that opens on them, a mouse
// that selects what is under it, one window. Checked: in reach, from the map, not in sight, the wrong thing, a window that does not
// open, a rounded place, a neighbour, another planet on the map, an attack and a stop in the middle; and that the map is closed and no window open however a call ends.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromHere, GROUND_SECONDS, GROUND_TOOL_SETTLE_MS, TRIES, withHands, type GroundHands, type MapLook } from '../../src/routines/ground-view.ts';
import { platformView, type ViewResult } from '../../src/routines/platform-view.ts';
import { SILO_AUTO_SECONDS } from '../../src/routines/silo-auto.ts';
import { limitChest, type LimitHands } from '../../src/chest-limit.ts';
import { Cancelled, inputStop, stoppable } from '../../src/cancel.ts';
import { Player } from '../../src/player.ts';
import { setRecipe } from '../../src/recipes.ts';

type Pos = { x: number; y: number };
const CHEST = { name: 'steel-chest', position: { x: 200.5, y: 40.5 } };
type World = { near?: boolean; dark?: boolean; /** What stands there instead. */ there?: string | null; /** Whose window a click opens; null: none. */ opens?: string | null; /** That many clicks open nothing first. */ deaf?: number; blind?: number; attackAt?: string; noMap?: boolean; stuck?: boolean; aboard?: boolean;
  /** What stands on the ground: name, middle and side of its square; its box reaches `box` from the middle. */ things?: { name: string; position: Pos; side: number; box?: number }[]; /** The surface the map opens on, the one it turns to after the pan, and those in its list. */ shows?: string; turns?: string; rows?: string[]; /** A chest window of 4 slots with this limit; its X and slots stand on the screen. */ limit?: number };

function fake(o: World = {}) {
  const s = { map: false, open: null as string | null, sent: [] as string[], attacked: false, maps: 0, clicks: 0, hand: true, placed: 0, at: CHEST.position as Pos, health: 300, alerts: [] as object[], surface: 'nauvis', limit: o.limit, armed: false, deadWindow: false, mouse: { x: 0, y: 0 } as Pos, middle: { x: 0, y: 0 } as Pos };
  const send = (what: string) => { const c = inputStop(); if (c) throw c; s.sent.push(what); if (o.attackAt === what) s.attacked = true; };
  const world = (p: Pos): Pos => ({ x: s.middle.x + (p.x - 640) / 50, y: s.middle.y + (p.y - 360) / 50 });
  const things: NonNullable<World['things']> = o.things ?? [{ ...CHEST, side: 1, box: 0.35 }];
  const under = () => {
    const w = world(s.mouse), t = things.find((x) => Math.abs(w.x - x.position.x) < x.side / 2 && Math.abs(w.y - x.position.y) < x.side / 2), name = o.there === undefined ? t?.name : o.there;
    return s.map && !s.open && t && name && (s.sent.filter((x) => x === 'mouse').length > (o.blind ?? 0)) ? { name, position: t.position } : null;
  };
  const reply = (code: string): unknown => {
    if (code.includes('physical_position')) return { health: s.health, now: 1000, alerts: s.alerts.length ? s.alerts : s.attacked ? [{ key: 'entity_under_attack 1 1', d: 5, fresh: true, tick: 990 }] : [] };
    if (code.includes('is_chunk_visible')) return o.dark ? [1] : [];
    if (code.includes('cursor_ghost')) { const n = under(); return { surface: s.map ? s.surface : 'nauvis', mode: s.map ? 3 : 1, zoom: 1, opened: s.open ? 1 : 0, tick: 1, ...(n ? { selected: n.name, at: n.position } : {}), ...(s.map && s.hand ? { ghost: 'inserter' } : {}) }; }
    return {};
  };
  const window = () => (s.open ? { name: s.open, type: 'container', position: s.at, status: 'normal', recipe: null, progress: null, inventories: { contents: { size: o.limit === undefined ? 48 : 4, items: [] } }, ...(s.limit === undefined ? {} : { limit: s.limit }) } : null);
  /** The list of surfaces, or the chest window: its X at 400, 200 and four slots from 420 on (points; the tree has pixels). */
  const gui = () => {
    const top = ['12TopContainer', 0, 0, 2560, 1440, 0, 0, -1];
    if (s.open && o.limit !== undefined) return { ok: true, widgets: [top, ['19InventoryWithBarGui', 700, 380, 400, 60, 1, 0, 0], ['10IconButton', 790, 390, 20, 20, 2, 0, 1], ...[0, 1, 2, 3].map((i) => ['16InventoryGuiSlot', 840 + 40 * i, 390, 20, 20, 2, i + 1, 1])] };
    if (s.map && o.rows) return { ok: true, widgets: [top, ...o.rows.map((_, i) => ['N11SurfaceList13SurfaceButtonE', 20, 200 + 40 * i, 300, 36, 1, i, 0])] };
    return { ok: false, error: 'no' };
  };
  /** The X takes a limit away, or arms the next click on a slot. */
  const inChest = (p: Pos) => {
    if (s.deadWindow) return;
    if (p.x < 415) { if (s.limit !== undefined) s.limit = undefined; else s.armed = true; } else if (s.armed) { s.armed = false; s.limit = Math.round((p.x - 425) / 20); }
  };
  const h = {
    name: 'a1', window: { w: 1280, h: 720, pxPerPt: 2 },
    bridge: { raw: async (r: { op: string; code?: string }) => (r.op === 'gui' ? gui() : { ok: true, result: JSON.stringify(reply(r.code ?? '')) }) },
    // As the game answers: by the distance to the collision box, nearest first.
    nearby: async (r: number, q: { center: Pos; names: string[] }) => things.filter((x) => q.names.includes(x.name)).map((x) => {
      const b = x.box ?? x.side / 2 - 0.3, { x: px, y: py } = x.position;
      return { name: x.name, position: x.position, box: { left_top: { x: px - b, y: py - b }, right_bottom: { x: px + b, y: py + b } }, dist: Math.hypot(...[q.center.x - px, q.center.y - py].map((d) => Math.max(0, Math.abs(d) - b))) };
    }).filter((x) => x.dist <= r).sort((a, b) => a.dist - b.dist),
    self: async () => ({ cursor: null }),
    openEntity: async () => { if (s.map) return { ok: false, reason: 'not found' }; if (!o.near) return { ok: false, reason: 'out of reach', distance: 200 }; s.open = CHEST.name; return { ok: true, opened: window() }; },
    opened: async () => window(),
    closeGui: async () => { if (s.open) { send('esc'); s.open = null; } return { ok: true }; },
    clearCursor: async () => { send('hand off'); s.hand = false; return { ok: true }; },
    openMap: async () => { if (!s.map) { send('map'); s.map = true; s.surface = o.shows ?? 'nauvis'; } return { ok: true }; },
    closeMap: async () => { if (s.map && !o.stuck) { send('map off'); s.map = false; } return s.map ? { ok: false, reason: 'map did not close' } : { ok: true }; },
    releaseAll: async () => {},
    view: async () => ({ surface: 'nauvis', position: s.map ? s.middle : { x: 0, y: 0 }, zoom: 1, density: 2, render_mode: s.map ? 'chart_zoomed_in' : 'game', ...(o.aboard ? { aboard: true } : {}) }),
    toScreen: (p: Pos) => ({ x: 640 + (p.x - s.middle.x) * 50, y: 360 + (p.y - s.middle.y) * 50 }),
    moveMouse: async (p: Pos) => { send('mouse'); s.mouse = p; },
    click: async (p: Pos) => { send('click'); s.mouse = p;
      const row = s.map && !s.open && p.x < 160 ? o.rows?.[Math.round((p.y - 109) / 20)] : undefined;
      if (row) { s.surface = row; return; }
      if (s.open) { inChest(p); return; }
      if (s.hand) { s.placed++; return; }
      const n = under();
      if (n && ++s.clicks > (o.deaf ?? 0)) { s.open = o.opens === undefined ? n.name : o.opens; s.at = n.position; } },
    tap: async (k: string) => { send(k); if (k === 'toggle-menu') { assert.ok(s.open, 'Escape with no window open brings up the menu of the game'); s.open = null; } },
    seq: async () => { send('seq'); },
    until: async (read: () => Promise<unknown>, ok: (v: any) => boolean) => { for (let i = 0; ; i++) { const value = await read(); if (ok(value) || i > 3) return { held: ok(value), value }; const c = inputStop(); if (c) throw c; await new Promise((r) => setTimeout(r, 50)); } },
  };
  const looks = { map: async (b: { left_top: Pos; right_bottom: Pos }) => {
    if (o.noMap) return { ok: false, reason: 'map did not open' };
    s.maps++; await h.openMap(); if (o.turns) s.surface = o.turns; s.middle = { x: (b.left_top.x + b.right_bottom.x) / 2, y: (b.left_top.y + b.right_bottom.y) / 2 }; return { ok: true };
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
  assert.deepEqual([f.s.maps, f.s.clicks, f.s.hand, f.s.placed], [1, 1, false, 0]);
  assert.ok(f.s.sent.indexOf('hand off') < f.s.sent.indexOf('map'), 'before the map opens');
  left(f);
  const held = fake(); // the hand cannot be emptied: nothing is clicked with it
  (held.h as any).clearCursor = async () => ({ ok: true });
  const r = await fromHere(held.h, held.looks, CHEST, gesture());
  assert.deepEqual([r.ok, held.s.placed, held.s.sent.includes('click')], [false, 0, false]);
  assert.match(r.not_from_map!, /inserter is in the hand/);
  left(held);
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
  assert.match(r.reason!, /it goes on where it was\. A thing in reach can still be set: walk_to it, then call again$/);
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

test('a stop while an undo fails: why it stopped, and what the chest reads now', async () => {
  const f = fake({ limit: 2 }), stop = new AbortController(), click = f.h.click.bind(f.h);
  (f.h as any).click = async (p: Pos) => { await click(p); if (f.s.open && f.s.limit === undefined && !f.s.deadWindow) { f.s.deadWindow = true; stop.abort(new Cancelled('chat')); } };
  const c = await stoppable(() => fromHere(f.h, f.looks, CHEST, (h) => limitChest(h as unknown as LimitHands, CHEST, 3)), { hands: {}, limitMs: 60_000, signals: [stop.signal] });
  const r = c.value as { ok: boolean; reason?: string; interrupted?: string; not_from_map?: string };
  assert.deepEqual([r.ok, r.interrupted, r.not_from_map, f.s.limit], [false, 'chat', undefined, undefined]);
  assert.equal(r.reason, 'stopped: a chat line is waiting; the old limit is not back: it was 2 open slots, now it is no limit');
  left(f);
});

test('an attack while an undo fails: both are said', async () => {
  const f = fake(), r = await fromHere(f.h, f.looks, CHEST, async (h) => {
    const o = await gesture(async () => { f.s.attacked = true; for (let i = 0; i < 100; i++) { const c = inputStop(); if (c) throw c; await new Promise((x) => setTimeout(x, 100)); } })(h);
    return { ...o, reason: `${o.reason}; a wrong item may still be requested there` };
  });
  assert.equal(r.interrupted, 'alarm');
  assert.match(r.reason!, /your character is in danger.*; a wrong item may still be requested there$/);
  assert.doesNotMatch(r.reason!, /stopped:/);
});

test('a lasting attack stops one call and not the next; a newer, nearer one stops again', async () => {
  const f = fake(), call = () => fromHere(f.h, f.looks, CHEST, gesture()), alert = (x: number, d: number) => ({ key: `entity_under_attack ${x} 0`, d, fresh: true, tick: 990 });
  f.s.alerts = [alert(20, 20)];
  assert.equal((await call()).interrupted, 'alarm');
  assert.deepEqual(await call(), { ok: true, set: 'steel-chest', from_map: true });
  f.s.alerts = [alert(20, 20), alert(10, 10)];
  assert.equal((await call()).interrupted, 'alarm');
  assert.equal((await call()).ok, true);
  left(f);
});

test('lower health than at the last call is no reason to refuse; health falling during a call stops it', async () => {
  const f = fake();
  assert.equal((await fromHere(f.h, f.looks, CHEST, gesture())).ok, true);
  f.s.health = 200;
  assert.deepEqual(await fromHere(f.h, f.looks, CHEST, gesture()), { ok: true, set: 'steel-chest', from_map: true });
  const r = await fromHere(f.h, f.looks, CHEST, gesture(async () => { f.s.health = 150; for (let i = 0; i < 100; i++) { const c = inputStop(); if (c) throw c; await new Promise((x) => setTimeout(x, 100)); } }));
  assert.deepEqual([r.ok, r.interrupted, r.not_from_map], [false, 'alarm', undefined]);
  assert.match(r.reason!, /health falling/);
  left(f);
});

test('a call on the ground leaves what the ship tools remember: an attack 40 tiles off stops them once, not again', async () => {
  const f = fake(), alert = { key: 'entity_under_attack 40 0', d: 40, fresh: true, tick: 990 }, raw = f.h.bridge.raw.bind(f.h.bridge);
  // The game answers with the alerts within the tiles asked for.
  (f.h.bridge as any).raw = async (q: any) => { f.s.alerts = JSON.stringify(q).includes('"tiles":25') || /tiles\D{0,6}25\b/.test(q.code ?? '') ? [] : [alert]; return raw(q); };
  const ship = async () => { const res: ViewResult = { ok: false }; await platformView(f.h, res).guard().catch(() => {}); return res.interrupted; };
  assert.deepEqual([await ship(), await ship()], ['alarm', undefined]);
  assert.equal((await fromHere(f.h, f.looks, CHEST, gesture())).ok, true);
  assert.equal(await ship(), undefined);
});

test('a rounded place finds the thing; of two machines side by side the one that is meant is opened', async () => {
  const things = [{ name: 'assembling-machine-2', position: { x: 200.5, y: 40.5 }, side: 3 }, { name: 'assembling-machine-2', position: { x: 203.5, y: 40.5 }, side: 3 }];
  for (const [x, y, want] of [[200, 41, 200.5], [201, 40, 200.5], [203, 40, 203.5], [204, 41, 203.5], [203.5, 40.5, 203.5]]) {
    const f = fake({ things }), spot = { name: 'assembling-machine-2', position: { x: x!, y: y! } };
    let at: Pos | undefined;
    const r = await fromHere(f.h, f.looks, spot, async (h) => { const o = await h.openEntity(spot); if (!o.ok) return o; at = o.opened.position; await h.closeGui(); return { ok: true }; });
    assert.deepEqual([(r as { from_map?: true }).from_map, at?.x, f.s.maps, f.s.clicks], [true, want, 1, 1], `${x}, ${y}`);
    left(f);
  }
});

test('a rounded place of a chest or an inserter finds it, from the map and by hand; two that fit are not guessed between', async () => {
  for (const [name, box] of [['steel-chest', 0.35], ['inserter', 0.15]] as const) {
    const thing = { name, position: { x: 200.5, y: 40.5 }, side: 1, box };
    for (const near of [false, true]) {
      const f = fake({ things: [thing], near }), spot = { name, position: { x: 201, y: 41 } };
      let asked: Pos | undefined;
      const hand = f.h.openEntity.bind(f.h);
      (f.h as any).openEntity = async (e: { name: string; position: Pos }) => { asked = e.position; return hand(e); };
      const r = await fromHere(f.h, f.looks, spot, async (h) => { const o = await h.openEntity(spot); if (!o.ok) return o; await h.closeGui(); return { ok: true }; });
      assert.deepEqual([r.ok, (r as { from_map?: true }).from_map, f.s.clicks], [true, near ? undefined : true, near ? 0 : 1], `${name} ${near}`);
      if (near) assert.deepEqual(asked, thing.position);
      left(f);
    }
    // Two chests or inserters side by side and the point on the edge between their tiles: the place stays as given.
    const two = fake({ things: [thing, { ...thing, position: { x: 201.5, y: 40.5 } }] }), spot = { name, position: { x: 201, y: 40.5 } };
    const r = await fromHere(two.h, two.looks, spot, async (h) => h.openEntity(spot));
    assert.deepEqual([r.ok, two.s.sent.includes('click')], [false, false], name);
    left(two);
  }
});

test('the map opens on a ship or another planet: back to the own planet by the list of surfaces, then the click', async () => {
  const f = fake({ shows: 'platform-1', rows: ['vulcanus', 'nauvis', 'platform-1'] });
  assert.deepEqual(await fromHere(f.h, f.looks, CHEST, gesture()), { ok: true, set: 'steel-chest', from_map: true });
  assert.deepEqual([f.s.surface, f.s.clicks, f.s.maps], ['nauvis', 1, 1]);
  left(f);
  const open = fake({ rows: ['nauvis'] }); // left open on a ship by the call before
  open.s.map = true; open.s.surface = 'platform-1';
  assert.equal((await fromHere(open.h, open.looks, CHEST, gesture())).from_map, true);
  left(open);
});

test('another planet that cannot be left, or that comes up later: the same place there is not clicked', async () => {
  const f = fake({ shows: 'vulcanus' }), r = await fromHere(f.h, f.looks, CHEST, gesture());
  assert.deepEqual([r.ok, f.s.sent.includes('click')], [false, false]);
  assert.match(r.not_from_map!, /^nauvis was not found in the list of surfaces/);
  left(f);
  const g = fake({ turns: 'vulcanus' }), late = await fromHere(g.h, g.looks, CHEST, gesture());
  assert.deepEqual([late.ok, g.s.sent.includes('click')], [false, false]);
  assert.equal(late.not_from_map, 'the map shows vulcanus, the character is on nauvis');
  left(g);
});

test('the time of silo_auto covers every try from the map, the walk and the window', () => {
  assert.ok(SILO_AUTO_SECONDS >= TRIES * GROUND_SECONDS + 60 + 30);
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

test('a stop just after the X was clicked: the old limit is put back from the map, though that takes over 2 s', async () => {
  const f = fake({ limit: 2 }), stop = new AbortController(), click = f.h.click.bind(f.h);
  let cut = false;
  (f.h as any).click = async (p: Pos) => {
    if (cut) for (const end = Date.now() + 800; Date.now() < end;) { /* a slow server: real time, which the skipped waits do not take */ }
    await click(p);
    if (!cut && f.s.open && f.s.limit === undefined) { cut = true; stop.abort(new Cancelled('chat')); }
  };
  const c = await stoppable(() => fromHere(f.h, f.looks, CHEST, (h) => limitChest(h as unknown as LimitHands, CHEST, 3)), { hands: {}, limitMs: 60_000, settleMs: GROUND_TOOL_SETTLE_MS, signals: [stop.signal] });
  assert.deepEqual([c.settled, (c.value as { reason?: string }).reason, f.s.limit], [true, 'stopped: a chat line is waiting', 2]);
  left(f);
});

test('set_recipe stopped in the window: the answer says what the machine is set to, and what it was', async () => {
  const machine = { name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } };
  for (const shut of [false, true]) {
    let recipe = 'iron-gear-wheel', open = false;
    const window = () => ({ name: machine.name, type: 'assembling-machine', position: machine.position, recipe });
    const p = {
      name: 'a1', window: { w: 1280, h: 720, pxPerPt: 2 },
      bridge: { raw: async (r: { op: string }) => (r.op === 'gui' ? { ok: false, error: 'no' } : { ok: true, result: JSON.stringify({ known: true, enabled: true, can: true, matches: 1, rank: 0, groups: 1, rows: 1 }) }) },
      self: async () => ({ scale: 1.25 }), view: async () => ({ render_mode: 'game' }), nearby: async () => [], moveMouse: async () => {}, closeGui: async () => ({ ok: true }), tap: async () => {},
      openEntity: async () => { open = true; return { ok: true, opened: window() }; },
      opened: async () => (open ? window() : null),
      click: async () => { recipe = 'copper-cable'; open = !shut; throw new Cancelled('timeout'); },
    } as unknown as Player;
    const r = await setRecipe(p, machine, 'pipe') as { ok: boolean; reason?: string; interrupted?: string };
    assert.deepEqual([r.ok, r.interrupted], [false, 'timeout']);
    assert.equal(r.reason, 'stopped: the time for this call ran out; ' + (shut
      ? 'what the machine is set to now was not read (before the call: iron-gear-wheel): look_at it'
      : 'the machine is set to copper-cable now (before the call: iron-gear-wheel)'));
  }
});
