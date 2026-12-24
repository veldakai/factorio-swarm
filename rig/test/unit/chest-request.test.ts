// chest_request: a requester chest's request set and taken away, a storage chest's filter set and cleared, always by clicks
// in the window, and no window stays open. The window trees are made up after the pad's: a client has to confirm them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chestRequest } from '../../src/routines/chest-request.ts';
import type { RequestHands } from '../../src/routines/request-window.ts';

const ITEM = 'iron-gear-wheel', AT = { x: 5, y: 5 };
function fake(mode: 'requester' | 'storage', unlocked = true) {
  const s = { open: false, picker: false, field: false, text: '', picked: '', low: '', focus: '', req: null as null | number, filter: '' };
  const cells = () => (unlocked && ITEM.replace(/-/g, ' ').includes(s.text) ? [ITEM] : []);
  const gui = () => {
    const w: unknown[][] = [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1]];
    const add = (cls: string, x: number, y: number, ww: number, h: number, depth: number, parent: number) => w.push([cls, x, y, ww, h, depth, 0, parent]) - 1;
    if (s.open) {
      const win = add('18LogisticContainerGui', 228, 136, 825, 388, 1, 0);
      if (mode === 'requester') {
        const part = add('15ItemLogisticGui', 788, 166, 250, 270, 2, win), sec = add('18LogisticGuiSection', 788, 184, 250, 50, 3, part);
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
      return { position: AT, mode, items: [], ...(mode === 'storage' ? { ...(s.filter ? { filter: s.filter } : {}), sections: {} } : { sections: [{ on: true, manual: true, slots: s.req === null ? [] : [{ slot: 1, name: ITEM, min: s.req, plain: true }] }] }) };
    }
    return { list: [{ n: ITEM, g: 'items', go: 'c', so: 'a', o: 'a', shown: true }], groups: { items: 'c' } };
  };
  const press = (x: number, y: number, button: number) => {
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
