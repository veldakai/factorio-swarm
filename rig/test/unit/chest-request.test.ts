// chest_request: a requester chest's request set and taken away, a storage chest's filter set and cleared, always by clicks
// in the window, and no window stays open. The boxes of the requester window stand as measured on 2.1.28; the storage chest's is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chestRequest, tickChests, TICKING_MS, type Off, type TickHands } from '../../src/routines/chest-request.ts';
import type { RequestHands } from '../../src/routines/request-window.ts';
import { fromHere } from '../../src/routines/ground-view.ts';
import { mapHands } from './map-hands.ts';

const ITEM = 'iron-gear-wheel', AT = { x: 5, y: 5 };
function fake(mode: 'requester' | 'storage', unlocked = true, o: { req?: number; tick?: boolean; circle?: string; boxes?: number } = {}) {
  const s = { tick: o.tick ?? false, trash: false, clicks: 0, open: false, picker: false, field: false, text: '', picked: '', low: '', focus: '', req: (o.req ?? null) as null | number, filter: '' };
  const cells = () => (unlocked && ITEM.replace(/-/g, ' ').includes(s.text) ? [ITEM] : []);
  const gui = () => {
    const w: unknown[][] = [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1]];
    const add = (cls: string, x: number, y: number, ww: number, h: number, depth: number, parent: number) => w.push([cls, x, y, ww, h, depth, 0, parent]) - 1;
    if (s.open) {
      const win = add('18LogisticContainerGui', 228, 136, 825, 388, 1, 0);
      if (mode === 'requester') {
        const part = add('15ItemLogisticGui', 788, 166, 250, 270, 2, win), sec = add('18LogisticGuiSection', 788, 184, 250, 50, 3, part);
        for (let i = 0; i < (o.boxes ?? 2); i++) add('N4agui8CheckBoxE', 788, 171 + 6.5 * i, i ? 112 : 250, 6, 3, part); // trash unrequested, request from buffer chests
        add('N4agui8CheckBoxE', 795, 186, 88, 12, 4, sec);
        for (let i = 0; i < 10; i++) add('35ChooseLogisticRequestAndTrashButton', 788 + 25 * i, 209, 25, 25, 4, sec);
      } else add('12ChooseButton', 800, 170, 25, 25, 2, win);
    }
    if (s.picker) {
      const win = add(mode === 'requester' ? '27ItemAndDoubleCountSelectGui' : '15FilterSelectGui', 788, 234, 280, 308, 1, 0);
      cells().forEach((_, i) => add('10SimpleSlot', 803 + 25 * i, 311, 25, 25, 2, win));
      if (mode === 'requester') { add('N4agui9TextFieldE', 803, 509, 50, 18, 2, win); add('N4agui12DoubleSliderE', 858, 511, 118, 13, 2, win); add('10IconButton', 1035, 509, 18, 18, 2, win); }
      add('9SearchBar', 1025, 239, 15, 15, 2, win);
      if (s.field) add('N4agui9TextFieldE', 955, 238, 65, 18, 3, add('11SearchPopup', 953, 238, 70, 18, 2, win));
    }
    return { ok: true, widgets: w };
  };
  const lua = (code: string): unknown => {
    if (code.includes('logistic_mode')) {
      if (!s.open) return {};
      return { position: AT, mode, items: [], ...(mode === 'requester' ? { from_buffers: s.tick, ...(o.circle ? { circle: o.circle } : {}) } : {}), ...(mode === 'storage' ? { ...(s.filter ? { filter: s.filter } : {}), sections: {} } : { sections: [{ on: true, manual: true, slots: s.req === null ? [] : [{ slot: 1, name: ITEM, min: s.req, plain: true }] }] }) };
    }
    return { list: [{ n: ITEM, g: 'items', go: 'c', so: 'a', o: 'a', shown: true }], groups: { items: 'c' } };
  };
  const press = (x: number, y: number, button: number) => {
    s.clicks++;
    if (mode === 'requester' && s.open && !s.picker && y >= 171 && y < 184) { if (y < 177) s.trash = !s.trash; else s.tick = !s.tick; return; }
    if (s.picker) {
      if (y > 500) { if (x > 1035) { s.req = Number(s.low); s.picker = false; } else if (button === 3) s.low = ''; else s.focus = 'low'; return; }
      if (y < 258 && x > 1024) { s.field = true; s.focus = 'search'; return; }
      if (y > 311 && y < 336 && cells()[0]) { s.picked = cells()[0]!; s.low = '1'; if (mode === 'storage') { s.filter = s.picked; s.picker = false; s.field = false; } }
      return;
    }
    if (mode === 'storage') { if (button === 3) s.filter = ''; else { s.picker = true; s.text = ''; s.field = false; } return; }
    if (y < 209 || y > 234) return;
    if (button === 3) s.req = null; else { s.picker = true; s.text = ''; s.field = false; s.low = String(s.req ?? ''); }
  };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 1 },
    bridge: { raw: async (q: { op: string; code?: string }) => (q.op === 'gui' ? gui() : { ok: true, result: JSON.stringify(lua(q.code ?? '')) }) },
    openEntity: async () => { s.open = true; return { ok: true, opened: {} }; },
    closeGui: async () => { s.open = false; s.picker = false; return { ok: true }; },
    click: async (at: { x: number; y: number }, button = 1) => press(at.x, at.y, button),
    moveMouse: async () => {},
    tap: async () => { if (s.field) s.field = false; else s.picker = false; },
    type: async (t: string) => { if (s.focus === 'search') s.text += t; else s.low += t; },
    until: async (read: () => Promise<unknown>, ok: (v: any) => boolean) => { for (let i = 0; ; i++) { const value = await read(); if (ok(value) || i > 3) return { held: ok(value), value }; } },
  };
  return { h: h as unknown as RequestHands, s };
}
const closed = (s: ReturnType<typeof fake>['s']) => assert.deepEqual([s.open, s.picker], [false, false]);

test('a requester chest: the request is set with the number, and taken away with count 0', async () => {
  const f = fake('requester');
  const r = await chestRequest(f.h, { name: 'requester-chest', at: AT, item: ITEM, count: 40 });
  assert.deepEqual([r.ok, r.reason, f.s.req, r.requests], [true, undefined, 40, [{ item: ITEM, count: 40 }]]);
  closed(f.s);
  assert.equal((await chestRequest(f.h, { name: 'requester-chest', at: AT, item: ITEM, count: 0 })).ok, true);
  assert.equal(f.s.req, null);
  closed(f.s);
});

test('a storage chest: the filter is picked and cleared', async () => {
  const f = fake('storage');
  const r = await chestRequest(f.h, { name: 'storage-chest', at: AT, item: ITEM, count: 1 });
  assert.deepEqual([r.ok, r.reason, r.filter], [true, undefined, ITEM]);
  assert.equal((await chestRequest(f.h, { name: 'storage-chest', at: AT, item: ITEM, count: 0 })).filter, 'none');
  closed(f.s);
});

test('a locked item fails with every window closed; a provider chest is refused without a click', async () => {
  const f = fake('requester', false);
  const r = await chestRequest(f.h, { name: 'requester-chest', at: AT, item: ITEM, count: 5 });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /not unlocked yet/);
  closed(f.s);
  assert.match((await chestRequest(f.h, { name: 'passive-provider-chest', at: AT, item: ITEM, count: 5 })).reason!, /provider chest takes no request/);
});

test('a request brings the tick for buffer chests; on one that stands only the tick is set, and it says so', async () => {
  const f = fake('requester'), r = await chestRequest(f.h, { name: 'requester-chest', at: AT, item: ITEM, count: 40 });
  assert.deepEqual([r.ok, r.ticked, r.from_buffers, f.s.tick, f.s.trash], [true, true, true, true, false], r.reason);
  assert.match(r.line!, /^request set, the tick for buffer chests set now: the requester chest at 5, 5 requests 40 iron-gear-wheel, also from buffer chests$/);
  const g = fake('requester', true, { req: 40 }), only = await chestRequest(g.h, { name: 'requester-chest', at: AT, item: ITEM, count: 40 });
  assert.deepEqual([only.ok, only.ticked, g.s.clicks, g.s.tick, g.s.req], [true, true, 1, true, 40]);
  assert.match(only.line!, /^already set, the tick for buffer chests set now: /);
  closed(g.s);
  const had = await chestRequest(g.h, { name: 'requester-chest', at: AT, item: ITEM, count: 40 });
  assert.deepEqual([had.ok, had.ticked, g.s.clicks, g.s.tick], [true, undefined, 1, true], 'a second call does not take it off');
});

test('no tick by a look, by taking a request away, or in a circle; a window that looks different is clicked nowhere', async () => {
  const run = async (o: Parameters<typeof fake>[2], item: string, count: number) => { const f = fake('requester', true, { req: 40, ...o }), r = await chestRequest(f.h, { name: 'requester-chest', at: AT, item, count }); closed(f.s); return { r, s: f.s }; };
  const look = await run({}, '', 0);
  assert.deepEqual([look.r.ok, look.s.tick, look.s.clicks], [true, false, 0]);
  assert.match(look.r.line!, /requests 40 iron-gear-wheel, not from buffer chests$/);
  assert.equal((await run({}, ITEM, 0)).s.tick, false);
  const round = await run({ circle: ITEM }, ITEM, 40);
  assert.deepEqual([round.r.ok, round.r.from_buffers, round.s.clicks], [true, false, 0]);
  assert.match(round.r.line!, /its iron-gear-wheel goes back into a buffer chest from here, so it is left so$/);
  for (const boxes of [1, 3]) {
    const odd = await run({ boxes }, ITEM, 40);
    assert.deepEqual([odd.r.ok, odd.s.clicks, odd.s.tick], [false, 0, false]);
    assert.match(odd.r.reason!, /not found on screen .* it is not ticked\. Next: tell a person/);
  }
});

test('a far chest gets its request and its tick in the window on the map, nobody walks', async () => {
  const f = fake('requester'), chest = { name: 'requester-chest', position: AT };
  const m = mapHands(f.h, { things: [chest], open: () => f.h.openEntity(chest), isOpen: () => f.s.open, picking: () => f.s.picker });
  const r = await fromHere(m.h, m.h.looks, chest, (h: RequestHands) => chestRequest(h, { name: chest.name, at: AT, item: ITEM, count: 40 }));
  assert.deepEqual([r.ok, r.from_map, f.s.req, f.s.tick, m.s.maps, m.s.walks, m.s.map], [true, true, 40, true, 1, 0, false], r.reason);
  closed(f.s);
});

/** Chests in a row, each with a window of its own. */
function row(list: Off[], o: { /** The map shows the chests out of reach. */ seen?: boolean;  foes?: (k: number) => number; /** What the k-th look at the enemies shows. */ sights?: (k: number) => { tick: number; units: { x: number; y: number }[] }; walk?: (x: number) => boolean; ms?: number; boxes?: number } = {}) {
  const f = fake('requester', true, { req: 5, ...(o.boxes ? { boxes: o.boxes } : {}) }), me = { x: 0, y: 0 }, opened: string[] = [], ticks = new Set<string>(), log: string[] = [];
  let at = '', looks = 0, t = 0;
  const h = f.h as unknown as TickHands & Record<string, unknown>, raw = (h.bridge as unknown as { raw: (q: { op: string; code?: string }) => Promise<unknown> }).raw;
  Object.assign(h, {
    bridge: { raw: async (q: { op: string; code?: string }) => {
      // Nobody sees the chests far off now, so that each is walked to; with seen (below) they are ticked from the map.
      const c = q.code ?? '', own = c.includes('o.dark') ? { list, dark: 0 } : c.includes('physical_position') ? { health: 300, now: 0, alerts: [] } : c.includes('is_chunk_visible') ? [1] : c.includes('cursor_ghost') ? { opened: 0, tick: 1 } : undefined;
      return own ? { ok: true, result: JSON.stringify(own) } : raw(q);
    } },
    clearCursor: async () => ({ ok: true }), nearby: async () => [], view: async () => ({ position: me, zoom: 1, density: 1, render_mode: 'chart_zoomed_in' }),
    self: async () => ({ position: { ...me } }), closeMap: async () => { log.push('map closed'); return { ok: true }; }, looks: { map: async () => { log.push('map'); return { ok: true }; } },
    walkTo: async (p: { x: number; y: number }) => { if (o.walk && !o.walk(p.x)) return { ok: false, reason: 'no way' }; Object.assign(me, p); return { ok: true, position: p }; },
    openEntity: async (e: { position: { x: number; y: number } }) => { if (Math.hypot(e.position.x - me.x, e.position.y - me.y) > 9) return { ok: false, reason: 'out of reach' }; if (at && f.s.tick) ticks.add(at); at = `${e.position.x}`; opened.push(at); f.s.open = true; f.s.tick = false; t += o.ms ?? 0; return { ok: true, opened: {} }; },
  });
  const beside = h.openEntity as unknown as (e: Off & { position: { x: number; y: number } }) => Promise<unknown>;
  const m = o.seen ? mapHands(h, { things: list.map((c) => ({ name: c.name, position: { x: c.x, y: c.y } })), isOpen: () => f.s.open, picking: () => f.s.picker,
    open: async (t) => { const was = { ...me }; Object.assign(me, t.position); await beside(t as never); Object.assign(me, was); } }) : undefined;
  if (m) m.h.openEntity = async (e: { position: { x: number; y: number } }) => (Math.hypot(e.position.x, e.position.y) > 9 ? { ok: false, reason: 'out of reach' } : beside(e as never));
  const run = (more: object = {}) => tickChests(m?.h ?? h, { at: { x: 0, y: 0 }, radius: 30, now: () => t, foes: (async () => o.sights ? { nests: [], ...o.sights(looks++) } : ({ tick: 0, nests: [], units: Array.from({ length: o.foes?.(looks++) ?? 0 }, () => ({ x: 0, y: 0 })) })) as never, ...more });
  return { run, opened, log, s: f.s, m: m?.s };
}
const OFF = (x: number, circle?: string): Off => ({ x, y: 0.5, name: 'requester-chest', ...(circle ? { circle } : {}) });

test('all chests round a place: nearest first, one window each, a circle and a claimed one left; the map is closed before', async () => {
  const g = row([OFF(20.5), OFF(3.5), OFF(12.5, ITEM), OFF(8.5)]), r = await g.run({ claimed: async (b: { left_top: { x: number } }) => (b.left_top.x === 8 ? 'claimed by kit' : undefined) });
  assert.deepEqual([r.ok, g.opened, r.ticked, r.left], [true, ['3.5', '20.5'], ['3.5, 0.5', '20.5, 0.5'], undefined], r.reason);
  assert.deepEqual(r.kept, ['12.5, 0.5: its iron-gear-wheel goes back into a buffer chest from there', '8.5, 0.5: claimed by kit']);
  assert.deepEqual([g.log.slice(0, 2), g.s.open], [['map', 'map closed'], false]);
  const none = await row([]).run();
  assert.deepEqual([none.ok, none.line], [true, 'no requester chest in sight there lacks the tick for buffer chests']);
});

test('the chests out of reach are ticked from the map, one after the other, without a step', async () => {
  const g = row([OFF(20.5), OFF(3.5), OFF(12.5)], { seen: true }), r = await g.run();
  assert.deepEqual([r.ok, g.opened, r.ticked, r.failed], [true, ['3.5', '12.5', '20.5'], ['3.5, 0.5', '12.5, 0.5', '20.5, 0.5'], undefined], JSON.stringify(r));
  assert.deepEqual([g.m!.walks, g.m!.maps, g.m!.map, g.s.open], [0, 3, false, false], 'one look over all, one map for each of the two');
});

test('it stops between two chests: an enemy in sight, or the time is up; what is left is said', async () => {
  const foe = row([OFF(3.5), OFF(4.5), OFF(5.5)], { foes: (k) => (k === 1 ? 2 : 0) }), r = await foe.run();
  assert.deepEqual([r.ok, r.ticked, r.left, foe.s.open], [false, ['3.5, 0.5'], 2, false]);
  assert.match(r.reason!, /1 of 3 .* 2 are left: enemies are near or come/);
  const exact = await row([OFF(3.5), OFF(4.5)], { ms: TICKING_MS }).run(), late = await row([OFF(3.5), OFF(4.5)], { ms: TICKING_MS + 1 }).run();
  assert.deepEqual([exact.ok, late.ok, late.left], [true, false, 1]);
  const far = await row([OFF(20.5), OFF(3.5)], { walk: () => false }).run();
  assert.deepEqual([far.ok, far.ticked, far.failed, far.kept], [true, ['3.5, 0.5'], ['20.5, 0.5: no way'], undefined]);
  assert.equal(far.line, '1 of 2 requester chests got the tick for buffer chests; 1 failed: 20.5, 0.5: no way');
  assert.match((await row([]).run({ radius: 33 })).reason!, /whole number from 1 to 32/);
});

test('biters that stay at their nest do not stop it; those that come do, and so does one within 40 tiles', async () => {
  const three = [OFF(3.5), OFF(4.5), OFF(5.5)], stay = { x: 100, y: 0 };
  const run = async (at: (k: number) => { x: number; y: number }) => { const g = row(three, { sights: (k) => ({ tick: 1000 + 30 * k, units: [at(k)] }) }), r = await g.run(); return [r.ok, r.ticked?.length ?? 0, r.left]; };
  assert.deepEqual(await run((k) => ({ x: stay.x + (k % 2), y: 0 })), [true, 3, undefined], 'they wander at the nest');
  assert.deepEqual(await run((k) => ({ x: 100 - 4 * k, y: 0 })), [false, 0, 3], '8 tiles a second towards it');
  assert.deepEqual(await run(() => ({ x: 40, y: 0 })), [false, 0, 3], 'near: at 40 tiles');
  assert.deepEqual(await run(() => ({ x: 45.6, y: 0.5 })), [true, 3, undefined], 'never within 40 of the place it stands at');
});

test('a chest with the tick whose request goes round: the new request says so, and so does a look; nothing is clicked for it', async () => {
  const told = /also from buffer chests, but robots carry its iron-gear-wheel round: it goes back into a buffer chest from here\. Next: take its request for iron-gear-wheel away with count 0, or the inserter that takes it$/;
  const f = fake('requester', true, { circle: ITEM });
  f.s.tick = true;
  const r = await chestRequest(f.h, { name: 'requester-chest', at: AT, item: ITEM, count: 40 });
  assert.deepEqual([r.ok, r.ticked, f.s.req, f.s.tick], [true, undefined, 40, true], r.reason);
  assert.match(r.line!, told);
  assert.match(r.line!, /^request set: /);
  const before = f.s.clicks;
  assert.match((await chestRequest(f.h, { name: 'requester-chest', at: AT })).line!, told);
  assert.equal(f.s.clicks, before);
  const fine = fake('requester', true, { req: 40 });
  fine.s.tick = true;
  assert.match((await chestRequest(fine.h, { name: 'requester-chest', at: AT })).line!, /also from buffer chests$/);
});

test('when no chest got the tick it is not ok: how many failed and why; a teammate alone there likewise', async () => {
  const five = [20.5, 21.5, 22.5, 23.5, 24.5].map((x) => OFF(x)), none = await row(five, { walk: () => false }).run();
  assert.deepEqual([none.ok, none.ticked, none.failed!.length, none.left], [false, undefined, 5, undefined]);
  assert.equal(none.reason, '0 of 5 requester chests got the tick for buffer chests; 5 failed: 20.5, 0.5: no way; 21.5, 0.5: no way; 22.5, 0.5: no way; and 2 more');
  assert.match(none.next!, /mend what the reasons say/);
  const box = row([OFF(3.5)], { boxes: 3 }), odd = await box.run();
  assert.deepEqual([odd.ok, box.s.open], [false, false]);
  assert.match(odd.reason!, /^0 of 1 .*; 1 failed: 3\.5, 0\.5: .*box 'Request from buffer chests' was not found/);
  const kit = await row([OFF(3.5)]).run({ claimed: async () => 'claimed by kit' });
  assert.deepEqual([kit.ok, kit.kept, kit.failed], [false, ['3.5, 0.5: claimed by kit'], undefined]);
  assert.match(kit.reason!, /1 on ground of a teammate left alone/);
  const round = await row([OFF(12.5, ITEM)]).run();
  assert.deepEqual([round.ok, round.kept!.length], [true, 1], 'a circle alone: nothing was to do');
});
