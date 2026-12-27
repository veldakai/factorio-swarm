// pad_request: the request is set, changed and cleared in the pad's window, a wrong pick is taken back, and no window stays open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { padWindow, parseTree, requestPicker } from '../../src/layout.ts';
import { stoppable } from '../../src/cancel.ts';
import { fromHere } from '../../src/routines/ground-view.ts';
import { mapHands } from './map-hands.ts';
import { MAX_REQUEST, needs, padRequest, type Pad, type PadHands } from '../../src/routines/pad-request.ts';

const PACK = 'space-science-pack', AT = { x: 30, y: 30 };
type Req = { name: string; min: number } | null;
type Options = { reqs?: Req[]; items?: Record<string, number>; free?: number; orbit?: number; platforms?: string[]; on?: boolean; manual?: boolean; noSection?: boolean; tips?: boolean; order?: string[]; unlocked?: string[]; throwAt?: string; deaf?: boolean; open?: { ok: false; reason: string } };
/** A pad window with ten request slots a section, and the selection window over it. order: the cells after a search as the window lists them. */
function fake(o: Options = {}) {
  const s = { pad: false, picker: null as null | { slot: number; field: boolean; text: string; picked: string; low: string; focus: string }, reqs: [...(o.reqs ?? [])] as Req[], section: !o.noSection, seen: [] as string[], typed: [] as string[] };
  const names = o.order ?? [PACK], cells = () => names.filter((n) => (o.unlocked ?? names).includes(n) && (!s.picker!.text || n.replace(/-/g, ' ').includes(s.picker!.text)));
  const gui = () => {
    const w: unknown[][] = [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1]];
    const add = (cls: string, x: number, y: number, ww: number, h: number, depth: number, parent: number) => w.push([cls, x, y, ww, h, depth, 0, parent]) - 1;
    if (s.pad) {
      const win = add('18CargoLandingPadGui', 228, 136, 825, 388, 1, 0), part = add('15ItemLogisticGui', 788, 166, 250, 270, 2, win);
      add('N4agui10TextButtonE', 790, 300, 245, 18, 3, part);
      if (s.section) {
        const sec = add('18LogisticGuiSection', 788, 184, 250, 50, 3, part);
        for (let i = 0; i < 10; i++) add('35ChooseLogisticRequestAndTrashButton', 788 + 25 * i, 209, 25, 25, 4, sec);
      }
      if (o.tips) add('31TipsAndTricksNotificationButton', 780, 200, 60, 40, 2, add('34TipsAndTricksNotificationContainer', 780, 65, 167, 200, 1, 0));
    }
    if (s.picker) {
      const win = add('27ItemAndDoubleCountSelectGui', 788, 234, 280, 308, 1, 0);
      cells().forEach((_, i) => add('10SimpleSlot', 803 + 25 * i, 311, 25, 25, 2, win));
      add('N4agui9TextFieldE', 803, 509, 50, 18, 2, win); add('N4agui12DoubleSliderE', 858, 511, 118, 13, 2, win); add('N4agui9TextFieldE', 980, 509, 50, 18, 2, win); add('10IconButton', 1035, 509, 18, 18, 2, win);
      add('9SearchBar', 1025, 239, 15, 15, 2, win); add('11CloseButton', 1045, 239, 15, 15, 2, win);
      if (s.picker.field) add('N4agui9TextFieldE', 955, 238, 65, 18, 3, add('11SearchPopup', 953, 238, 70, 18, 2, win));
    }
    return { ok: true, widgets: w };
  };
  const lua = (code: string, args: string): unknown => {
    if (o.throwAt && s.seen.includes(o.throwAt) && code.includes('get_logistic_sections')) throw new Error('lost');
    if (code.includes('get_logistic_sections')) {
      if (!s.pad) return {};
      const slots = s.reqs.flatMap((r, i) => (r ? [{ slot: i + 1, name: r.name, min: r.min, plain: true }] : []));
      return { position: AT, planet: 'nauvis', size: 80, free: o.free ?? 80, items: Object.entries(o.items ?? {}).map(([name, count]) => ({ name, count })), way: {}, platforms: o.platforms ?? ['Ramon'],
        orbit: Object.fromEntries(slots.map((r) => [r.name, o.orbit ?? 0])), sections: s.section ? [{ on: o.on ?? true, manual: o.manual ?? true, slots }] : [] };
    }
    const known = [...names, PACK, 'coal'];
    return { list: names.map((n, i) => ({ n, g: 'items', go: 'c', so: 'a', o: String(i), shown: true })), groups: { items: 'c' }, unknown: ['moon-cheese'].filter((n) => args.includes(n) && !known.includes(n)) };
  };
  const press = (x: number, y: number, button: number) => {
    const p = s.picker;
    if (p) {
      if (y > 500) { if (x < 853) { p.focus = 'low'; if (button === 3) p.low = ''; } else if (x > 1035 && p.picked && !o.deaf) { s.reqs[p.slot] = { name: p.picked, min: Number(p.low) }; s.seen.push('set'); s.picker = null; } return; }
      if (y < 258 && x > 1024) { p.field = true; p.focus = 'search'; return; }
      const c = y > 311 && y < 336 ? cells()[Math.floor((x - 803) / 25)] : undefined;
      if (c) { p.picked = c; p.low = '200'; }
      return;
    }
    if (y > 300 && y < 318) { s.section = true; return; }
    const i = Math.floor((x - 788) / 25);
    if (y < 209 || y > 234 || i < 0) return;
    if (button === 3) { s.reqs[i] = null; s.seen.push('cleared'); } else s.picker = { slot: i, field: false, text: '', picked: s.reqs[i]?.name ?? '', low: String(s.reqs[i]?.min ?? ''), focus: '' };
  };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 1 },
    bridge: { raw: async (q: { op: string; code?: string }) => (q.op === 'gui' ? gui() : { ok: true, result: JSON.stringify(lua(q.code ?? '', JSON.stringify(q))) }) },
    openEntity: async () => { if (o.open) return o.open; s.pad = true; return { ok: true, opened: {} }; },
    closeGui: async () => { s.pad = false; s.picker = null; return { ok: true }; },
    click: async (at: { x: number; y: number }, button = 1) => { s.seen.push(`click ${button}`); press(at.x, at.y, button); },
    moveMouse: async () => { s.seen.push('hover'); },
    tap: async () => { if (s.picker?.field) s.picker.field = false; else if (s.picker) s.picker = null; else s.pad = false; },
    type: async (t: string) => { s.typed.push(t); if (s.picker?.focus === 'search') s.picker.text += t; else if (s.picker) s.picker.low += t; },
    until: async (read: () => Promise<unknown>, ok: (v: any) => boolean) => { for (let i = 0; ; i++) { const value = await read(); if (ok(value) || i > 3) return { held: ok(value), value }; } },
  };
  return { h: h as unknown as PadHands, s, reqs: () => s.reqs.filter(Boolean) };
}
const closed = (f: ReturnType<typeof fake>) => assert.deepEqual([f.s.pad, f.s.picker], [false, null]);

test('the window parts: slots by section, the add button, one under a tip is not free; the picker with its number field and check', () => {
  const w = padWindow(parseTree({ widgets: [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1], ['18CargoLandingPadGui', 228, 136, 825, 388, 1, 0, 0], ['15ItemLogisticGui', 788, 166, 250, 270, 2, 0, 1], ['18LogisticGuiSection', 788, 184, 250, 50, 3, 0, 2],
    ['35ChooseLogisticRequestAndTrashButton', 788, 209, 25, 25, 4, 0, 3], ['35ChooseLogisticRequestAndTrashButton', 813, 209, 25, 25, 4, 1, 3], ['N4agui10TextButtonE', 790, 238, 245, 18, 3, 1, 2], ['31TipsAndTricksNotificationButton', 815, 205, 100, 20, 1, 1, 0]] }, 1))!;
  assert.deepEqual([w.sections.length, w.sections[0].map((b) => b.free), w.add?.y], [1, [true, false], 238]);
  assert.equal(padWindow(parseTree({ widgets: [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1]] }, 1)), null);
  assert.equal(requestPicker(parseTree({ widgets: [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1]] }, 1)), null);
});

test('a new request: searched, picked, the number typed, read back, hovered; the window closes', async () => {
  const f = fake({ orbit: 500 });
  const r = await padRequest(f.h, { at: AT, item: PACK, count: 50 });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(f.reqs(), [{ name: PACK, min: 50 }]);
  assert.deepEqual(f.s.typed, ['space science pack', '50']);
  assert.equal(f.s.seen.at(-1), 'hover');
  assert.match(r.line!, /^request set: the cargo-landing-pad at 30, 30 requests 50 space-science-pack \(0 in the pad, 0 on the way, 500 in orbit\)/);
  closed(f);
});

test('a far pad gets its request in the window on the map, also by a rounded place; nobody walks', async () => {
  const f = fake({ orbit: 500 }), m = mapHands(f.h, { things: [{ name: 'cargo-landing-pad', position: AT }], open: () => f.h.openEntity({ name: 'cargo-landing-pad', position: AT }), isOpen: () => f.s.pad, picking: () => !!f.s.picker });
  const at = { x: 30.4, y: 30 }, r = await fromHere(m.h, m.h.looks, { name: 'cargo-landing-pad', position: at }, (h: PadHands) => padRequest(h, { at, item: PACK, count: 50 }));
  assert.deepEqual([r.ok, r.from_map, m.s.maps, m.s.walks, m.s.map], [true, true, 1, 0, false], r.reason);
  assert.deepEqual(f.reqs(), [{ name: PACK, min: 50 }]);
  closed(f);
});

test('another number changes the same slot; the same number clicks nothing; 0 clears it, and 0 without one is fine', async () => {
  const f = fake({ reqs: [{ name: PACK, min: 50 }] });
  assert.equal((await padRequest(f.h, { at: AT, item: PACK, count: 100 })).ok, true);
  assert.deepEqual(f.reqs(), [{ name: PACK, min: 100 }]);
  const n = f.s.seen.filter((x) => x.startsWith('click')).length;
  assert.match((await padRequest(f.h, { at: AT, item: PACK, count: 100 })).line!, /^already set/);
  assert.equal(f.s.seen.filter((x) => x.startsWith('click')).length, n);
  assert.match((await padRequest(f.h, { at: AT, item: PACK, count: 0 })).line!, /^request taken away/);
  assert.deepEqual(f.reqs(), []);
  const none = await padRequest(f.h, { at: AT, item: PACK, count: 0 });
  assert.deepEqual([none.ok, /^there was no such request/.test(none.line!)], [true, true]);
  closed(f);
});

/** The window lists one more cell in front than the recipes tell: the first pick is wrong. */
function misled() {
  const f = fake({ order: ['burner-inserter', 'inserter', 'fast-inserter'] });
  const list = f.h.bridge.raw.bind(f.h.bridge);
  (f.h.bridge as any).raw = async (q: any) => { const r = await list(q) as any; if (q.op !== 'gui' && r.result.includes('"groups"')) { const v = JSON.parse(r.result); v.list = v.list.map((x: any) => ({ ...x, shown: x.n !== 'burner-inserter' })); return { ok: true, result: JSON.stringify(v) }; } return r; };
  return f;
}

test('among several cells one piece is asked for first; a wrong pick is cleared and the next cell tried', async () => {
  const f = misled();
  const r = await padRequest(f.h, { at: AT, item: 'inserter', count: 5 });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(f.reqs(), [{ name: 'inserter', min: 5 }]);
  assert.ok(f.s.seen.includes('cleared'));
  assert.deepEqual(f.s.typed.filter((t) => /\d/.test(t)), ['1', '1', '5']);
  closed(f);
});

test('the pad window closes after a wrong pick: nothing is clicked in the world, the reason says what may stand', async () => {
  const f = misled(), click = f.h.click.bind(f.h);
  (f.h as any).click = async (...a: Parameters<typeof click>) => { await click(...a); if (f.s.seen.at(-1) === 'set') f.s.pad = false; };
  const r = await padRequest(f.h, { at: AT, item: 'inserter', count: 5 });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /pad window closed.*a wrong item may still be requested/);
  assert.equal(f.s.seen.at(-1), 'set');
  assert.deepEqual(f.reqs(), [{ name: 'burner-inserter', min: 1 }]);
  closed(f);
});

test('a pad without a section gets one', async () => {
  const f = fake({ noSection: true });
  assert.equal((await padRequest(f.h, { at: AT, item: PACK, count: 50 })).ok, true);
  assert.deepEqual(f.reqs(), [{ name: PACK, min: 50 }]);
});

test('no item only looks', async () => {
  const f = fake({ reqs: [{ name: PACK, min: 50 }], items: { [PACK]: 50, coal: 3 }, free: 78 });
  const r = await padRequest(f.h, { at: AT });
  assert.deepEqual([r.ok, r.pad, r.pad_slots, r.next], [true, { [PACK]: 50, coal: 3 }, { free: 78, of: 80 }, undefined]);
  assert.deepEqual(r.requests, [{ item: PACK, count: 50, in_pad: 50, on_the_way: 0, in_orbit: 0 }]);
  assert.deepEqual(f.s.seen, []);
  closed(f);
});

test('the look warns under 5 free slots, not at 5', async () => {
  assert.equal((await padRequest(fake({ free: 5 }).h, { at: AT })).warning, undefined);
  assert.match((await padRequest(fake({ free: 4 }).h, { at: AT })).warning!, /^only 4 of 80 slots of the pad are free/);
  assert.match((await padRequest(fake({ free: 0 }).h, { at: AT })).warning!, /^only 0 of 80/);
});

test('refusals leave the requests as they were and close the window', async () => {
  const cases: [Options, object, RegExp][] = [
    [{}, { item: 'moon-cheese', count: 5 }, /no such item: moon-cheese/],
    [{}, { item: PACK, count: -1 }, /whole number from 0/],
    [{}, { item: PACK, count: MAX_REQUEST + 1 }, /whole number from 0/],
    [{ open: { ok: false, reason: 'out of reach' } }, { item: PACK, count: 5 }, /^out of reach$/], // the tool walks on this reason
    [{ open: { ok: false, reason: 'not found' } }, { item: PACK, count: 5 }, /no cargo-landing-pad at 30, 30/],
    [{ unlocked: [] }, { item: PACK, count: 5 }, /not unlocked yet/],
    [{ deaf: true }, { item: PACK, count: 5 }, /did not take space-science-pack/],
    [{ reqs: [{ name: PACK, min: 50 }], manual: false }, { item: PACK, count: 5 }, /circuit network/],
    [{ reqs: [{ name: PACK, min: 50 }], tips: true }, { item: PACK, count: 5 }, /under a tip/],
  ];
  for (const [o, input, why] of cases) {
    const f = fake(o), before = JSON.stringify(f.reqs());
    const r = await padRequest(f.h, { at: AT, ...input });
    assert.deepEqual([r.ok, why.test(r.reason ?? '')], [false, true], r.reason);
    assert.equal(JSON.stringify(f.reqs()), before);
    closed(f);
  }
  assert.equal((await padRequest(fake().h, { at: AT, item: PACK, count: MAX_REQUEST })).ok, true);
});

test('a new request goes past the slots under a tip', async () => {
  const f = fake({ tips: true });
  assert.equal((await padRequest(f.h, { at: AT, item: PACK, count: 5 })).ok, true);
  assert.deepEqual([f.s.reqs[0], f.s.reqs[1], f.s.reqs[2]], [undefined, undefined, { name: PACK, min: 5 }]);
});

test('a read that fails in the middle and a stop both end in a reason and closed windows', async () => {
  const f = fake({ throwAt: 'set' });
  const r = await padRequest(f.h, { at: AT, item: PACK, count: 5 });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /^lost; a wrong item may still be requested/); // the window cannot be read: no click
  closed(f);
  const g = fake(), stop = new AbortController(), click = g.h.click.bind(g.h);
  (g.h as any).click = async (...a: Parameters<typeof click>) => { await click(...a); if (g.s.picker?.field) stop.abort(); };
  (g.h as any).type = async () => { if (stop.signal.aborted) throw new Error('stopped'); };
  const x = await stoppable(() => padRequest(g.h, { at: AT, item: PACK, count: 5 }), { hands: {}, limitMs: 10_000, signals: [stop.signal] });
  assert.equal(x.value?.ok, false);
  assert.deepEqual([x.value!.requests, g.reqs()], [[], []]);
  closed(g);
});

test('what is still needed, in the order a player would find it', () => {
  const pad = (o: Partial<Pad> & { min?: number; on?: boolean } = {}): Pad => ({ position: AT, planet: 'nauvis', size: 80, free: 80, items: [], way: {}, orbit: {}, platforms: ['Ramon'], ...o, sections: [{ on: o.on ?? true, manual: true, slots: [{ slot: 1, name: PACK, min: o.min ?? 50, plain: true }] }] });
  assert.match(needs(pad({ on: false }), PACK), /switched off/);
  assert.match(needs(pad({ free: 0 }), PACK), /the pad is full/);
  assert.equal(needs(pad({ free: 0, items: [{ name: PACK, count: 50 }] }), PACK), '');
  assert.match(needs(pad({ items: [{ name: PACK, count: 49 }] }), PACK), /hold no space-science-pack now/);
  assert.match(needs(pad({ platforms: [] }), PACK), /no space platform of yours is over nauvis/);
  assert.match(needs(pad({ orbit: { [PACK]: 9 } }), PACK), /9 space-science-pack wait in orbit; .*own hub requests/);
  assert.equal(needs(pad({ orbit: { [PACK]: 9 }, way: { [PACK]: 1 } }), PACK), '');
  assert.equal(needs(pad(), 'coal'), '');
});
