// setItemFilter against fake inserter and splitter windows that behave as measured on 2.1.25.
import './skip-waits.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { filterText, guessCell, openedFilterText, setItemFilter, type FilterHands, type ItemRow } from '../../src/item-filter.ts';
import { Cancelled, inCleanup, inputStop } from '../../src/cancel.ts';
import type { OpenedFilter } from '../../src/machines.ts';

const row = (n: string, go: string, o: string, shown = true): ItemRow => ({ n, g: 'group-' + go, go, so: 'a', o, shown });
/** What the search for each word finds; the selection window shows the unlocked ones. */
const FOUND: Record<string, ItemRow[]> = {
  coal: [row('coal', 'c', 'a')],
  'iron plate': [row('iron-plate', 'c', 'b')],
  inserter: [row('inserter', 'a', 'b'), row('burner-inserter', 'a', 'a'), row('fast-inserter', 'a', 'c')],
  'solid fuel': [row('solid-fuel', 'c', 'd', false)],
  stone: [row('stone', 'c', 'e')], wood: [row('wood', 'c', 'f')], 'iron ore': [row('iron-ore', 'c', 'g')], 'copper plate': [row('copper-plate', 'c', 'h')],
  'bulk inserter': [row('bulk-inserter', 'a', 'd', false), row('stack-inserter', 'a', 'e')],
};
const GROUPS = { 'group-a': 'a', 'group-c': 'c' };

type Fake = { type?: 'inserter' | 'splitter' | 'container'; filter?: Partial<OpenedFilter>; /** Wired to a circuit network: the window has the circuit panel too. */ wired?: boolean; /** quality is unlocked: a cell is only selected until confirmed. */ quality?: boolean; /** Items the selection window does not show though the recipes say they are unlocked. */ missing?: string[]; throwOnType?: boolean; deaf?: boolean;
  /** Once this holds the call is stopped: input throws Cancelled except in a cleanup, as the real Player's does. */ stop?: (clicks: string[], typing: boolean) => boolean; /** ... and what the last click did is not read any more. */ unread?: boolean; /** Typing takes this long after the stop. */ slowMs?: number;
  /** A click on an item after the stop returns only when the time of the undo is over, and the window shows the item this much later. */ lateMs?: number; /** Waits poll as the real Player's do. */ polls?: boolean };
function fake(o: Fake = {}) {
  const type = o.type ?? 'inserter', max = type === 'splitter' ? 1 : 5;
  const f: OpenedFilter = { on: false, ...(type === 'inserter' ? { mode: 'whitelist' as const } : {}), slots: Array(max).fill(''), ...o.filter };
  let open = false, pick: { slot: number; text?: string; box: boolean; chosen?: string } | null = null;
  const clicks: string[] = [];
  let stopped = false, stale: OpenedFilter | undefined, shownAt = 0, reads = 0; // reads of the filter since the last click
  const readsAtConfirm: number[] = [];
  const gate = (typing = false) => {
    stopped ||= !!o.stop?.(clicks, typing);
    if (stopped && !inCleanup()) throw new Cancelled('alarm');
    const c = inputStop();
    if (c) throw c; // the time of the cleanup is over
  };
  const cells = () => { const l = (FOUND[pick!.text ?? ''] ?? []).filter((r) => r.shown && !o.missing?.includes(r.n)).sort((a, b) => (a.o < b.o ? -1 : 1)); return pick!.text === undefined ? [row('x', 'a', 'a')] : l; };
  const set = (item: string) => { f.slots[pick!.slot] = item; if (type === 'splitter' && !f.on) { f.on = true; f.output = 'left'; } pick = null; };
  // Every control is a 10 by 10 box at its own x; the row says which window: y 0 the machine, y 100 the selection window.
  const spots: Record<string, [number, number]> = { tick: [0, 0], left: [10, 0], right: [30, 0], search: [0, 100], tab0: [10, 100], tab1: [20, 100], confirm: [30, 100] };
  const slotX = (i: number) => 100 + i * 10;
  const W = (cls: string, at: [number, number], depth: number, parent: number, size = 10) => [cls, at[0], at[1], size, 10, depth, 0, parent];
  const widgets = () => {
    if (!open) return [];
    const w: unknown[][] = [];
    const add = (...a: Parameters<typeof W>) => w.push(W(...a)) - 1;
    const root = add(type === 'splitter' ? '11SplitterGui' : '11InserterGui', [0, 0], 1, -1, 900);
    if (type === 'splitter') { add('N4agui8CheckBoxE', [500, 0], 2, root); const s = add('13LabeledSwitch', [510, 0], 2, root, 30); add('N4agui5LabelE', [510, 0], 3, s); add('N4agui6SwitchE', [520, 0], 3, s); add('N4agui5LabelE', [530, 0], 3, s); }
    add('N4agui8CheckBoxE', spots.tick, 2, root);
    const s = add('13LabeledSwitch', [10, 0], 2, root, 30);
    add('N4agui5LabelE', spots.left, 3, s); add('N4agui6SwitchE', [20, 0], 3, s); add('N4agui5LabelE', spots.right, 3, s);
    for (let i = 0; i < max; i++) add('12ChooseButton', [slotX(i), 0], 2, root);
    // The circuit panel of a wired entity: signal buttons of its own, after the filter.
    if (o.wired) { const c = add('N4agui5FrameE', [600, 0], 2, root, 200); add('12ChooseButton', [610, 0], 3, c); add('12ChooseButton', [640, 0], 3, c); }
    if (pick) {
      const p = add('15FilterSelectGui', [0, 100], 1, -1, 900);
      add('9SearchBar', spots.search, 2, p); if (pick.box) add('N4agui9TextFieldE', [900, 100], 2, p);
      add('12ItemGroupTab', spots.tab0, 2, p); add('12ItemGroupTab', spots.tab1, 2, p);
      cells().forEach((_, i) => add('10SimpleSlot', [slotX(i), 100], 2, p));
      if (o.quality) { const q = add('N4agui5FrameE', [30, 100], 2, p, 900); add('19QualityConditionGui', [40, 100], 3, q); add('10IconButton', spots.confirm, 3, q); }
    }
    // agui names are written with their real lengths, the parser reads them
    return w.map((x) => [String(x[0]).replace(/^N4agui\d+(\w+)E$/, (_, n: string) => `N4agui${n.length}${n}E`).replace(/^\d+(\w+)$/, (_, n: string) => `${n.length}${n}`), ...x.slice(1)]);
  };
  const h = {
    name: 'a1', window: { pxPerPt: 1 },
    bridge: { raw: async (q: { op: string; code?: string }) => {
      if (q.op === 'gui') return { ok: true, widgets: widgets() };
      const A = JSON.parse(/\[==\[(.*?)\]==\]/s.exec(q.code!)![1]);
      return { ok: true, result: JSON.stringify({ list: FOUND[A.text], groups: GROUPS, unknown: A.names.filter((n: string) => n === 'nonsense') }) };
    } },
    tap: async () => { gate(); if (pick?.box) { pick.box = false; pick.text = undefined; } else if (pick) pick = null; else open = false; },
    closeGui: async () => { if (open) gate(); open = false; pick = null; return { ok: true }; },
    openEntity: async () => { gate(); open = true; return { ok: true, opened: { name: type === 'container' ? 'iron-chest' : type, type, position: { x: 1, y: 2 }, inventories: {}, ...(type === 'container' ? {} : { filter: structured(f) }) } }; },
    opened: async () => { reads++; return open ? { filter: structured(stale && Date.now() < shownAt ? stale : f) } : null; },
    until: async (read: () => Promise<unknown>, pred: (v: any) => boolean, ms = 2000, every = 50) => { let value = await read(); for (const end = Date.now() + ms; o.polls && !pred(value) && Date.now() <= end; value = await read()) await new Promise((r) => setTimeout(r, every)); if (o.unread) gate(); return { held: pred(value), value }; },
    type: async (t: string) => { gate(true); if (stopped && o.slowMs) await new Promise((r) => setTimeout(r, o.slowMs)); if (o.throwOnType) throw new Error('the character died'); pick!.text = t; },
    click: async (p: { x: number; y: number }, button = 1) => {
      gate();
      const at = (n: string) => Math.abs(p.x - spots[n][0] - 5) < 5 && Math.abs(p.y - spots[n][1] - 5) < 5, i = Math.round((p.x - 105) / 10);
      if (p.y > 100) { // the selection window
        if (at('search')) { pick!.box = true; return; }
        if (at('confirm')) { clicks.push('confirm'); readsAtConfirm.push(reads); set(pick!.chosen!); return; }
        if (p.x < 100) return;
        const item = cells()[i].n;
        clicks.push(item);
        reads = 0;
        if (stopped && o.lateMs) stale = structured(f);
        if (o.quality) pick!.chosen = item; else set(item);
        if (stale) { await new Promise((r) => setTimeout(r, 1450)); shownAt = Date.now() + o.lateMs!; }
        return;
      }
      if (o.deaf) return;
      if (at('tick')) { clicks.push('tick'); f.on = !f.on; if (type === 'splitter') { f.output = f.on ? 'left' : undefined; f.slots[0] = f.on ? f.slots[0] : ''; } }
      else if (at('left') || at('right')) { const l = at('left'); clicks.push(l ? 'left' : 'right'); if (type === 'splitter') { f.on = true; f.output = l ? 'left' : 'right'; } else if (f.on) f.mode = l ? 'whitelist' : 'blacklist'; }
      else if (i >= 0) { if (type === 'inserter' && !f.on) return; if (button === 3) { clicks.push('out ' + f.slots[i]); f.slots[i] = ''; } else if (type === 'splitter' || f.on) pick = { slot: i, box: false }; }
    },
  };
  return { h: h as unknown as FilterHands, f, clicks, readsAtConfirm, open: () => open };
}
const structured = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const e = { name: 'inserter', position: { x: 1, y: 2 } };
const five = (...items: string[]) => [...items, '', '', '', '', ''].slice(0, 5);

test('an inserter: ticks the box, chooses each item in its window, reads back, closes', async () => {
  for (const quality of [false, true]) {
    const w = fake({ quality });
    const r = await setItemFilter(w.h, e, { items: ['coal', 'inserter'] });
    assert.deepEqual(r, { ok: true, name: 'inserter', position: e.position, filter: 'takes only coal, inserter' });
    assert.deepEqual(w.clicks, quality ? ['tick', 'coal', 'confirm', 'inserter', 'confirm'] : ['tick', 'coal', 'inserter']);
    assert.equal(w.open(), false);
  }
});

test('an inserter wired to a circuit network: the signal buttons of the circuit panel are no filter slots', async () => {
  const w = fake({ wired: true });
  const r = await setItemFilter(w.h, e, { items: ['coal'] });
  assert.equal(r.ok && r.filter, 'takes only coal');
});

test('what stands already is not clicked; old items go after the new are in; the mode comes last', async () => {
  const w = fake({ filter: { on: true, slots: five('coal', 'iron-ore') } });
  assert.equal((await setItemFilter(w.h, e, { items: ['coal', 'iron-ore'] })).ok, true);
  assert.deepEqual(w.clicks, []);
  const r = await setItemFilter(w.h, e, { items: ['coal', 'iron-plate'], mode: 'blacklist' });
  assert.equal(r.ok && r.filter, 'takes all but coal, iron-plate');
  assert.deepEqual(w.clicks, ['iron-plate', 'out iron-ore', 'right']);
});

test('five old items: a new one goes over an old one', async () => {
  const w = fake({ filter: { on: true, slots: ['a', 'b', 'c', 'd', 'e'] } });
  assert.equal((await setItemFilter(w.h, e, { items: ['coal'] })).ok, true);
  assert.deepEqual(w.f.slots.filter(Boolean), ['coal']);
});

test('an empty list takes the filter off; off already, it clicks nothing', async () => {
  const w = fake({ filter: { on: true, slots: five('coal') } });
  const r = await setItemFilter(w.h, e, { items: [] });
  assert.equal(r.ok && r.filter, 'none');
  assert.deepEqual([w.f.on, w.f.slots], [false, five()]);
  const n = w.clicks.length;
  assert.equal((await setItemFilter(w.h, e, { items: [] })).ok, true);
  assert.equal(w.clicks.length, n);
});

test('a splitter: item and side; the side alone; both off', async () => {
  const w = fake({ type: 'splitter' }), s = { ...e, name: 'splitter' };
  let r = await setItemFilter(w.h, s, { items: ['coal'], side: 'right' });
  assert.equal(r.ok && r.filter, 'coal goes to the right output, all else to the left');
  r = await setItemFilter(w.h, s, { items: ['iron-plate'] });
  assert.equal(r.ok && r.filter, 'iron-plate goes to the right output, all else to the left', 'the side stays');
  r = await setItemFilter(w.h, s, { items: [], side: 'left' });
  assert.equal(r.ok && r.filter, 'no filter, output priority left');
  r = await setItemFilter(w.h, s, { items: [] });
  assert.equal(r.ok && r.filter, 'none');
});

test('another item than meant came out: it steps toward the right one; one that never comes leaves nothing behind', async () => {
  const w = fake({ missing: ['burner-inserter'] });
  const r = await setItemFilter(w.h, e, { items: ['inserter'] });
  assert.equal(r.ok && r.filter, 'takes only inserter');
  assert.deepEqual(w.clicks, ['tick', 'fast-inserter', 'inserter']);
  const n = fake({ missing: ['inserter'] });
  assert.deepEqual(await setItemFilter(n.h, e, { items: ['inserter'] }), { ok: false, reason: 'inserter was not found in the selection window', filter: 'none' });
  assert.deepEqual([n.f.on, n.f.slots], [false, five()]);
  assert.equal(n.clicks.filter((c) => /inserter$/.test(c) && !c.startsWith('out')).length, 6, 'six picks at most');
});

test('an item not unlocked: the reason says so and the old filter stands', async () => {
  const w = fake();
  assert.deepEqual(await setItemFilter(w.h, e, { items: ['solid-fuel'] }), { ok: false, reason: 'solid-fuel is not in the selection window: not unlocked yet', filter: 'none' });
  assert.equal(w.f.on, false);
  const old = fake({ filter: { on: true, slots: five('coal') } });
  const r = await setItemFilter(old.h, e, { items: ['iron-plate', 'solid-fuel'] });
  assert.equal(!r.ok && r.filter, 'takes only coal');
  assert.equal(old.open(), false);
});

test('refusals click nothing and close the window', async () => {
  for (const [w, items, why] of [
    [fake(), ['nonsense'], /no such item: nonsense/], [fake(), ['a', 'b', 'c', 'd', 'e', 'f'], /at most 5 items/],
    [fake({ type: 'splitter' }), ['coal', 'inserter'], /at most 1 item:/], [fake({ type: 'splitter' }), ['coal'], /has no blacklist/], [fake({ type: 'container' }), ['coal'], /has no item filter/],
  ] as const) {
    const r = await setItemFilter(w.h, e, { items: [...items], ...(/blacklist/.test(why.source) ? { mode: 'blacklist' as const } : {}) });
    assert.match(r.ok ? '' : r.reason, why);
    assert.deepEqual(w.clicks, []);
    assert.equal(w.open(), false);
  }
});

test('an error in the selection window, and a click that does nothing, give a reason and leave no window', async () => {
  const w = fake({ throwOnType: true });
  assert.deepEqual(await setItemFilter(w.h, e, { items: ['coal'] }), { ok: false, reason: 'the character died', filter: 'none' });
  assert.deepEqual([w.f.on, w.open()], [false, false]);
  const d = fake({ deaf: true });
  assert.deepEqual(await setItemFilter(d.h, e, { items: ['coal'] }), { ok: false, reason: 'the filter box could not be ticked', filter: 'none' });
  assert.equal(d.open(), false);
});

const STOPPED = 'stopped: something needs you at once';
test('stopped after the tick, while typing and after the first of two items: the filter is off and empty again, the window closed', async () => {
  for (const stop of [(c: string[]) => c.includes('tick'), (_: string[], typing: boolean) => typing, (c: string[]) => c.includes('coal')]) {
    const w = fake({ stop, quality: true });
    assert.deepEqual(await setItemFilter(w.h, e, { items: ['coal', 'iron-plate'] }), { ok: false, reason: STOPPED, filter: 'none' });
    assert.deepEqual([w.f.on, w.f.slots, w.open()], [false, five(), false], w.clicks.join());
  }
});

test('stopped with an old filter on: items, mode and the side of a splitter stand as before', async () => {
  for (const stop of [(c: string[]) => c.includes('iron-plate'), (c: string[]) => c.includes('out coal'), (c: string[]) => c.includes('right')]) {
    const w = fake({ stop, unread: true, filter: { on: true, slots: five('coal', 'stone') } });
    const r = await setItemFilter(w.h, e, { items: ['iron-plate', 'stone'], mode: 'blacklist' });
    assert.deepEqual(r, { ok: false, reason: STOPPED, filter: 'takes only coal, stone' });
    assert.deepEqual([w.f.slots, w.f.mode, w.open()], [five('coal', 'stone'), 'whitelist', false], w.clicks.join());
  }
  const s = fake({ type: 'splitter', filter: { on: true, output: 'right', slots: ['coal'] }, unread: true, stop: (c) => c.includes('left') });
  assert.deepEqual(await setItemFilter(s.h, e, { items: ['iron-plate'], side: 'left' }), { ok: false, reason: STOPPED, filter: 'coal goes to the right output, all else to the left' });
  const off = fake({ type: 'splitter', filter: { on: true, output: 'right', slots: ['coal'] }, unread: true, stop: (c) => c.includes('tick') });
  assert.deepEqual(await setItemFilter(off.h, e, { items: [] }), { ok: false, reason: STOPPED, filter: 'coal goes to the right output, all else to the left' });
  const none = fake({ type: 'splitter', stop: (c) => c.includes('coal') });
  assert.deepEqual(await setItemFilter(none.h, e, { items: ['coal'], side: 'right' }), { ok: false, reason: STOPPED, filter: 'none' });
});

const OLD = ['stone', 'wood', 'iron-ore', 'copper-plate', 'iron-plate'];
test('five old items and a locked one: the item that was put over an old one goes, the old one comes back', async () => {
  const w = fake({ filter: { on: true, slots: [...OLD] } });
  const r = await setItemFilter(w.h, e, { items: ['coal', 'solid-fuel'] });
  assert.deepEqual(r, { ok: false, reason: 'solid-fuel is not in the selection window: not unlocked yet', filter: `takes only ${OLD.join(', ')}` });
  assert.deepEqual(w.f.slots, OLD);
});

test('no time to put all back: the reason names what is missing and what is still in, and the inserter keeps a filter that takes something', async () => {
  const w = fake({ filter: { on: true, slots: [...OLD] }, stop: (c) => c.includes('out iron-ore'), slowMs: 800 });
  const r = await setItemFilter(w.h, e, { items: ['coal'] });
  assert.deepEqual(r, { ok: false, reason: `${STOPPED}; not put back into the filter: stone, iron-ore; still in it: coal`, filter: 'takes only coal, wood, copper-plate, iron-plate' });
  assert.equal(w.f.on, true);
});

test('stopped while a failed change is put back: it is put back all the same', async () => {
  const w = fake({ filter: { on: true, slots: [...OLD] }, stop: (c) => c.includes('coal') && c.at(-1) === 'stone' });
  await setItemFilter(w.h, e, { items: ['coal', 'solid-fuel'] });
  assert.deepEqual([w.f.slots, w.open()], [OLD, false]);
  const m = fake({ stop: (c) => c.includes('out coal') });
  assert.deepEqual(await setItemFilter(m.h, e, { items: ['coal', 'solid-fuel'] }), { ok: false, reason: STOPPED, filter: 'none' });
  assert.deepEqual([m.f.on, m.f.slots], [false, five()]);
});

test('quality unlocked: the check mark is clicked as soon as it is seen, not after a wait for the slot, so a stopped call has its item back in time', async () => {
  const w = fake({ quality: true, polls: true, filter: { on: true, slots: five('coal') }, stop: (c) => c.includes('out coal') });
  const r = await setItemFilter(w.h, e, { items: [] });
  assert.deepEqual(r, { ok: false, reason: STOPPED, filter: 'takes only coal' });
  assert.deepEqual([w.clicks, w.f.on, w.f.slots, w.open()], [['out coal', 'coal', 'confirm'], true, five('coal'), false]);
  assert.deepEqual(w.readsAtConfirm, [1]);
});

test('out of time right after the last click: the item that shows a moment later is not called missing, one that does not show is', async () => {
  for (const [lateMs, reason, filter] of [[60, STOPPED, 'takes only coal'], [5000, `${STOPPED}; not put back into the filter: coal`, 'on but empty: takes nothing']] as const) {
    const w = fake({ filter: { on: true, slots: five('coal') }, unread: true, lateMs, stop: (c) => c.includes('out coal') });
    const t = Date.now();
    assert.deepEqual(await setItemFilter(w.h, e, { items: [] }), { ok: false, reason, filter });
    assert.ok(Date.now() - t < 2000, 'within the time a stopped call has');
  }
});

test('an item that never comes and that no known recipe makes: the reason says it is probably locked', async () => {
  const w = fake();
  const r = await setItemFilter(w.h, e, { items: ['bulk-inserter'] });
  assert.deepEqual(r, { ok: false, reason: 'bulk-inserter was not found in the selection window: probably not unlocked yet', filter: 'none' });
});

test('where an item is looked for: its tab among the groups unlocked, its place among the unlocked of the group', () => {
  assert.deepEqual(guessCell(FOUND.inserter, GROUPS, 'inserter'), { tab: 0, cell: 1 });
  assert.deepEqual(guessCell([row('a', 'c', 'a', false), row('b', 'c', 'b')], GROUPS, 'b'), { tab: 1, cell: 0 });
  assert.deepEqual(guessCell([row('a', 'b', 'a', false)], GROUPS, 'a'), { tab: 1, cell: 0 });
  assert.equal(guessCell(FOUND.coal, GROUPS, 'wood'), null);
});

test('the words: a filter that is off, one that is empty, and four icons that may hide a fifth item', () => {
  assert.equal(openedFilterText('inserter', { on: false, mode: 'whitelist', slots: five('coal') }), 'none');
  assert.equal(openedFilterText('inserter', { on: true, mode: 'whitelist', slots: five() }), 'on but empty: takes nothing');
  assert.equal(openedFilterText('inserter', { on: true, mode: 'blacklist', slots: five() }), 'on but empty: takes everything');
  assert.match(filterText('inserter', { mode: 'whitelist', items: ['a', 'b', 'c', 'd'] }, true), /^takes only a, b, c, d \(only 4 icons show/);
  assert.equal(filterText('inserter', { mode: 'whitelist', items: ['a', 'b', 'c'] }, true), 'takes only a, b, c');
  assert.equal(filterText('splitter', { input: 'right' }), 'none; input priority right');
});
