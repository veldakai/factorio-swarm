// bag_request: personal requests are set with the least and the most, a limit is lifted without ever emptying its field (that would be 0),
// the switch goes on first, and the character window is closed however it ends. The window trees are cut down from a client's (2.1.28).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bagNeeds, bagRequest, readBag, requestsOf, type Bag, type BagHands } from '../../src/routines/bag-request.ts';
import { parseTree, personalSwitch } from '../../src/layout.ts';

type Req = { item: string; min: number; max: number | null };
const ITEMS = ['inserter', 'iron-plate', 'pipe'];
function fake(o: { on?: boolean; unlocked?: boolean; reqs?: (Req | null)[]; hides?: string[]; character?: boolean } = {}) {
  const s = { open: false, on: o.on ?? true, reqs: [...(o.reqs ?? [])] as (Req | null)[], slot: -1, picked: '', low: '', high: '', touched: false, field: false, text: '', focus: '', clicks: 0, opens: 0, maxZero: false };
  const cells = () => ITEMS.filter((i) => !o.hides?.includes(i) && s.text && i.replace(/-/g, ' ').includes(s.text));
  const gui = () => {
    const w: unknown[][] = [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1]];
    const add = (cls: string, x: number, y: number, ww: number, h: number, depth: number, parent: number) => w.push([cls, x, y, ww, h, depth, 0, parent]) - 1;
    if (s.open) {
      const win = add('13ControllerGui', 227, 96, 825, 467, 1, 0), part = add('15ItemLogisticGui', 515, 126, 250, 325, 2, win);
      add('N4agui8CheckBoxE', 515, 126, 76, 12, 3, part); add('N4agui8CheckBoxE', 596, 126, 151, 12, 3, part);
      const sec = add('18LogisticGuiSection', 515, 143, 250, 50, 3, part);
      add('N4agui8CheckBoxE', 522, 149, 88, 12, 4, sec);
      for (let i = 0; i < 10; i++) add('35ChooseLogisticRequestAndTrashButton', 515 + 25 * i, 168, 25, 25, 4, sec);
    }
    if (s.slot >= 0) {
      const win = add('27ItemAndDoubleCountSelectGui', 515, 193, 280, 505, 1, 0);
      cells().forEach((_, i) => add('10SimpleSlot', 530 + 25 * i, 271, 25, 25, 2, win));
      add('N4agui9TextFieldE', 530, 666, 50, 17, 2, win); add('N4agui12DoubleSliderE', 585, 668, 117, 12, 2, win); add('N4agui9TextFieldE', 707, 666, 50, 17, 2, win); add('10IconButton', 762, 666, 17, 17, 2, win);
      add('9SearchBar', 752, 198, 15, 15, 2, win);
      if (s.field) add('N4agui9TextFieldE', 680, 198, 65, 17, 3, add('11SearchPopup', 678, 198, 70, 17, 2, win));
    }
    return { ok: true, widgets: w };
  };
  const lua = (code: string, at: { names?: string[] }): unknown => {
    if (code.includes('character_trash')) {
      if (o.character === false) return {};
      const slots = s.reqs.flatMap((r, i) => (r ? [{ slot: i + 1, name: r.item, min: r.min, ...(r.max === null ? {} : { max: r.max }), plain: true }] : []));
      return { unlocked: o.unlocked ?? true, on: s.on, open: s.open, sections: [{ on: true, manual: true, slots }], bag: { inserter: 3 }, trash: [], free: 80, locked: [], stack: {}, net: { id: 1, free: 4, all: 10, has: Object.fromEntries((at.names ?? []).map((n) => [n, 7])) } };
    }
    return { list: ITEMS.map((n) => ({ n, g: 'items', go: 'c', so: 'a', o: n, shown: true })), groups: { items: 'c' } };
  };
  const press = (x: number, y: number, button: number) => {
    s.clicks++;
    if (s.slot >= 0) {
      if (y > 660) {
        if (x > 762) {
          const max = s.high === 'inf.' ? null : Number(s.high);
          if (max === 0) s.maxZero = true;
          if (s.picked) s.reqs[s.slot] = { item: s.picked, min: Number(s.low), max };
          s.slot = -1; return;
        }
        const f = x > 700 ? 'high' : 'low';
        if (button === 3) { s[f] = ''; if (f === 'high') s.touched = true; } else s.focus = f;
      } else if (y < 220 && x > 750) { s.field = true; s.focus = 'search'; }
      else if (y > 271 && y < 297) { const c = cells()[Math.floor((x - 530) / 25)]; if (c) { s.picked = c; s.low = '1'; s.high = 'inf.'; } }
      return;
    }
    if (!s.open) return;
    if (y > 126 && y < 138 && x < 592) { s.on = !s.on; return; }
    if (y < 168 || y > 193) return;
    const n = Math.floor((x - 515) / 25);
    if (button === 3) { s.reqs[n] = null; return; }
    const r = s.reqs[n];
    Object.assign(s, { slot: n, text: '', field: false, picked: r?.item ?? '', low: String(r?.min ?? 1), high: r?.max == null ? 'inf.' : String(r.max) });
  };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 1 },
    bridge: { raw: async (q: { op: string; code?: string }) => {
      if (q.op === 'gui') return gui();
      const names = /names\s*=\s*\{([^}]*)\}/.exec(q.code ?? '')?.[1], j = /"names":\[([^\]]*)\]/.exec(q.code ?? '')?.[1];
      return { ok: true, result: JSON.stringify(lua(q.code ?? '', { names: [...(names ?? j ?? '').matchAll(/[a-z][a-z-]+/g)].map((m) => m[0]) })) };
    } },
    clearCursor: async () => ({ ok: true }),
    openInventory: async () => { s.open = true; s.opens++; return { ok: true }; },
    closeGui: async () => { s.open = false; s.slot = -1; return { ok: true }; },
    click: async (at: { x: number; y: number }, button = 1) => press(at.x, at.y, button),
    moveMouse: async () => {},
    tap: async () => { if (s.field) s.field = false; else s.slot = -1; },
    type: async (t: string) => { if (s.focus === 'search') s.text += t; else if (s.focus === 'high') s.high += t; else s.low += t; },
    until: async (read: () => Promise<unknown>, ok: (v: any) => boolean) => { for (let i = 0; ; i++) { const value = await read(); if (ok(value) || i > 3) return { held: ok(value), value }; } },
  };
  return { h: h as unknown as BagHands, s };
}
const stands = (s: ReturnType<typeof fake>['s']) => s.reqs.filter(Boolean);
const closed = (s: ReturnType<typeof fake>['s']) => assert.deepEqual([s.open, s.slot], [false, -1]);

test('several requests in one opening, each with its least and most; one is changed and one is ended', async () => {
  const f = fake();
  const r = await bagRequest(f.h, [{ item: 'inserter', min: 20, max: 50 }, { item: 'pipe', min: 20, max: null }]);
  assert.deepEqual([r.ok, r.reason, r.set, f.s.opens], [true, undefined, ['inserter', 'pipe'], 1]);
  assert.deepEqual(stands(f.s), [{ item: 'inserter', min: 20, max: 50 }, { item: 'pipe', min: 20, max: null }]);
  closed(f.s);
  assert.equal((await bagRequest(f.h, [{ item: 'inserter', min: 30, max: 60 }, { item: 'pipe', min: 0, max: null }])).ok, true);
  assert.deepEqual(stands(f.s), [{ item: 'inserter', min: 30, max: 60 }]);
  closed(f.s);
});

test('a limit is lifted by a new request: its field is never left empty, which would be 0', async () => {
  const f = fake({ reqs: [{ item: 'inserter', min: 20, max: 50 }] });
  assert.equal((await bagRequest(f.h, [{ item: 'inserter', min: 23, max: null }])).ok, true);
  assert.deepEqual([stands(f.s), f.s.maxZero, f.s.touched], [[{ item: 'inserter', min: 23, max: null }], false, false]);
});

test('least 0 with a most stands: robots only take away', async () => {
  const f = fake();
  assert.equal((await bagRequest(f.h, [{ item: 'pipe', min: 0, max: 30 }])).ok, true);
  assert.deepEqual(stands(f.s), [{ item: 'pipe', min: 0, max: 30 }]);
});

test('the switch goes on with a request, or when asked; a look leaves it', async () => {
  const f = fake({ on: false, reqs: [{ item: 'pipe', min: 20, max: null }] });
  const look = await bagRequest(f.h, []);
  assert.deepEqual([look.ok, f.s.on, f.s.clicks], [true, false, 0]);
  assert.match(look.next!, /switch Personal logistics is off/);
  assert.equal((await bagRequest(f.h, [], true)).ok, true);
  assert.equal(f.s.on, true);
  closed(f.s);
});

test('an item the window does not show fails alone; the others are set and every window closes', async () => {
  const f = fake({ hides: ['inserter'] });
  const r = await bagRequest(f.h, [{ item: 'inserter', min: 1, max: null }, { item: 'pipe', min: 5, max: null }]);
  assert.deepEqual([r.ok, r.set, stands(f.s)], [false, ['pipe'], [{ item: 'pipe', min: 5, max: null }]]);
  assert.match(r.reason!, /inserter .*not unlocked yet/);
  closed(f.s);
});

test('not researched, or no character: nothing is opened', async () => {
  for (const [o, why] of [[{ unlocked: false }, /not researched yet/], [{ character: false }, /no character/]] as const) {
    const f = fake(o), r = await bagRequest(f.h, [{ item: 'pipe', min: 5, max: null }]);
    assert.equal(r.ok, false);
    assert.match(r.reason!, why);
    assert.equal(f.s.opens, 0);
  }
  assert.equal(await readBag(fake({ character: false }).h), null);
});

test('a sense that throws in the middle: no error escapes, the window closes', async () => {
  const f = fake(), raw = f.h.bridge.raw.bind(f.h.bridge);
  (f.h.bridge as any).raw = async (q: { op: string }) => { if (f.s.slot >= 0 && q.op === 'gui') throw new Error('client gone'); return raw(q as never); };
  const r = await bagRequest(f.h, [{ item: 'pipe', min: 5, max: null }]);
  assert.equal(r.ok, false);
  closed(f.s);
});

const bag = (o: Partial<Bag>): Bag => ({ unlocked: true, on: true, open: false, sections: [{ on: true, manual: true, slots: [{ slot: 1, name: 'pipe', min: 20, max: 50, plain: true }] }], bag: {}, trash: {}, free: 50, locked: [], stack: {}, ...o });
test('why nothing comes, in words: no network, no robots, none held; nothing when the bag is full', () => {
  assert.match(bagNeeds(bag({})), /no robot network/);
  assert.match(bagNeeds(bag({ net: { id: 1, free: 0, all: 0, has: {} } })), /no logistic robots/);
  assert.match(bagNeeds(bag({ net: { id: 1, free: 1, all: 1, has: { pipe: 0 } } })), /holds no pipe/);
  assert.equal(bagNeeds(bag({ net: { id: 1, free: 1, all: 1, has: { pipe: 5 } } })), '');
  assert.equal(bagNeeds(bag({ bag: { pipe: 20 } })), '');
  assert.deepEqual(requestsOf(bag({})), { pipe: { min: 20, max: 50 } });
});

test('the switch is found in the character window of a client, and nowhere else', () => {
  const f = JSON.parse(fs.readFileSync(new URL('./fixtures/gui-character-2.1.25-1280x720.json', import.meta.url), 'utf8'));
  const t = parseTree({ widgets: f.trees['character-researched'] }, 2);
  assert.deepEqual(personalSwitch(t), { x: 515, y: 126, w: 76.5, h: 12.5 });
  assert.equal(personalSwitch(parseTree({ widgets: f.trees.character }, 2)), null);
});
