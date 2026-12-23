// Sets the item filter of an inserter or a splitter the way a human does: opens it, ticks the filter box, clicks a slot, searches the
// item in the selection window and clicks it. Measured on 2.1.25: a click on the words beside a switch sets that side (the switch itself
// has a middle); a right click empties a slot; choosing a splitter's item turns its output priority on (left) when it was off; unticking the
// output priority also takes the filter away. Everything is read back from the open window after each click.
import { query, type Pos, type ShownFilter, FILTER_ICONS } from './senses.ts';
import { readTree, centre, lastTreeError, filterControls, filterPicker, type FilterControls, type FilterPicker, type Rect } from './layout.ts';
import type { OpenedFilter } from './machines.ts';
import { MOUSE } from './keys.ts';
import { SHOWN_NAMES, WORDS_LUA, shownName } from './shown-names.ts';
import type { Player } from './player.ts';
import { Cancelled, cleanup, inCleanup, SETTLE_MS } from './cancel.ts';

export type FilterHands = Pick<Player, 'openEntity' | 'opened' | 'closeGui' | 'click' | 'tap' | 'type' | 'until' | 'bridge' | 'window' | 'name'>;
export type FilterWish = { /** What the filter names; [] takes it away. */ items: string[]; /** Inserters: default whitelist. */ mode?: 'whitelist' | 'blacklist'; /** Splitters: where the item goes, seen along the belt; default as it is, left when none was set. */ side?: 'left' | 'right' };
export type FilterResult = { ok: true; name: string; position: Pos; filter: string } | { ok: false; reason: string; filter?: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Selections tried for one item before giving up. */
const PICKS = 6;
/** A stopped call has SETTLE_MS to report: the undo gets this much of it (about one search in the selection window), the rest is for noticing the stop and closing the window. */
const UNDO_MS = SETTLE_MS - 600, CLOSE_MS = 300;
/** What the last click before the end of that time did is read for at most this long. */
const LATE_MS = 150;
/** The undo after any other error. */
const ERROR_UNDO_MS = 10_000;
/** Taking new items out of a filter that was off may last this long, then the box is unticked in any case. */
const OUT_MS = 500;
const UNKNOWN = '; the filter could not be read or put back after that: look at it';

/** The filter in words. icons: read from the icons on the entity, which show at most FILTER_ICONS items. */
export function filterText(type: string, f: ShownFilter, icons = false): string {
  const items = (f.items ?? []).join(', ');
  if (type === 'splitter') {
    const out = f.output && `${items ? `${items} goes to the ${f.output} output, all else to the ${f.output === 'left' ? 'right' : 'left'}` : `no filter, output priority ${f.output}`}`;
    return `${out ?? (items ? `${items}, no output side` : 'none')}${f.input ? `; input priority ${f.input}` : ''}`;
  }
  if (!f.mode) return 'none';
  if (!items) return f.mode === 'whitelist' ? 'on but empty: takes nothing' : 'on but empty: takes everything';
  return `takes ${f.mode === 'whitelist' ? 'only' : 'all but'} ${items}${icons && f.items!.length >= FILTER_ICONS ? ` (only ${FILTER_ICONS} icons show, there may be a fifth)` : ''}`;
}
/** The same for what the open window shows. */
export const openedFilterText = (type: string, f: OpenedFilter): string =>
  filterText(type, { ...(f.on && f.mode ? { mode: f.mode } : {}), items: f.slots.filter(Boolean), output: f.output, input: f.input });

export type ItemRow = { n: string; g: string; go: string; so: string; o: string; shown: boolean };
/** Items whose shown words hold the text, the groups that have a tab, as far as the recipes known to the player tell, and which of the asked names are items. */
export const ITEMS = WORDS_LUA + `local P = game.get_player(A.player)
local J = helpers.table_to_json
local seen = {wood = true, coal = true, stone = true, ['iron-ore'] = true, ['copper-ore'] = true}
for _, r in pairs(P.force.recipes) do
  if r.enabled and not r.hidden then for _, p in ipairs(r.products) do if p.type == 'item' then seen[p.name] = true end end end
end
local list, groups = {}, {}
for n, it in pairs(prototypes.item) do
  if not it.hidden and not it.parameter then
    if seen[n] then groups[it.group.name] = it.group.order end
    if words(n):find(A.text, 1, true) then list[#list+1] = {n = n, g = it.group.name, go = it.group.order, so = it.subgroup.order, o = it.order, shown = seen[n] == true} end
  end
end
local unknown = {}
for _, n in ipairs(A.names) do local it = prototypes.item[n] if not it or it.hidden then unknown[#unknown+1] = n end end
return J{list = #list > 0 and list or nil, groups = groups, unknown = #unknown > 0 and unknown or nil}`;

const byKeys = (...keys: ((r: ItemRow) => string)[]) => (a: ItemRow, b: ItemRow) => { for (const k of keys) if (k(a) !== k(b)) return k(a) < k(b) ? -1 : 1; return 0; };
/** Items in the order the selection window lists them. */
export const inOrder = (l: ItemRow[]): ItemRow[] => [...l].sort(byKeys((r) => r.go, (r) => r.so, (r) => r.o, (r) => r.n));
/** The tab and the cell the item should be at: among the items the player has unlocked, itself always. */
export function guessCell(list: ItemRow[], groups: Record<string, string>, item: string): { tab: number; cell: number } | null {
  const me = list.find((r) => r.n === item);
  if (!me) return null;
  const orders = Object.entries({ ...groups, [me.g]: me.go }).sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)).map(([g]) => g);
  return { tab: orders.indexOf(me.g), cell: inOrder(list.filter((r) => r.g === me.g && (r.shown || r === me))).indexOf(me) };
}

// The two items whose shown name keeps its hyphen (English, 2.1.25).
const WORDS: Record<string, string> = { ...SHOWN_NAMES, 'uranium-235': 'uranium-235', 'uranium-238': 'uranium-238' };
const wordsOf = (item: string) => WORDS[item] ?? shownName(item);
/** Reads ITEMS for a search text and the names asked for. */
export const readItems = async (h: Pick<FilterHands, 'bridge' | 'name'>, text: string, names: string[]): Promise<{ list: ItemRow[]; groups: Record<string, string>; unknown: string[] }> => {
  const r = await query(h.bridge, ITEMS, { player: h.name, text, names, shown: WORDS });
  return { list: Array.isArray(r.list) ? r.list : [], groups: r.groups ?? {}, unknown: Array.isArray(r.unknown) ? r.unknown : [] };
};

/** Leaves no window open and, when it fails or is stopped half way, the filter as it was; what could not be put back in time is said. */
export async function setItemFilter(h: FilterHands, e: { name: string; position: Pos }, wish: FilterWish): Promise<FilterResult> {
  const items = [...new Set(wish.items)];
  let type = '', now: OpenedFilter | undefined; // as last read
  let stopped = false; // the undo of a stopped call is in a hurry: shorter waits, which an idle client does not need at all (measured)
  let undo: ((why: string) => Promise<FilterResult>) | undefined; // set before the first click
  const fail = (reason: string): FilterResult => ({ ok: false, reason, ...(now ? { filter: openedFilterText(type, now) } : {}) });
  const read = async () => { const f = (await h.opened())?.filter; if (f) now = f; return f; };
  /** Clicks, then waits for the window to show it. */
  const click = async (at: Rect, done: (f: OpenedFilter) => boolean, button: number = MOUSE.left): Promise<boolean> => {
    await h.click(centre(at), button);
    return (await h.until(read, (f) => !!f && done(f), 1500)).held;
  };
  const picker = async (ms: number, ok: (p: FilterPicker) => boolean = () => true): Promise<FilterPicker | null> => {
    const r = await h.until(async () => { const t = await readTree(h.bridge, h.window.pxPerPt); return t && filterPicker(t); }, (p) => !!p && ok(p), ms, stopped ? 20 : 100);
    return r.held ? r.value : null;
  };
  const pause = (ms: number) => sleep(stopped ? Math.min(ms, 60) : ms);
  /** Escape leaves the search box, the selection window and the window one by one. The first two are read from the window tree, for closeGui sees only the last and waits long for it after each key. */
  const shut = async () => {
    for (let k = 0; k < 2; k++) {
      const p = await picker(0);
      if (!p) break;
      await h.tap('toggle-menu');
      await h.until(async () => { const t = await readTree(h.bridge, h.window.pxPerPt); return t && filterPicker(t); }, (x) => !x || (!!p.field && !x.field), 500, 20);
    }
    return h.closeGui();
  };

  /** Chooses the item for a slot in the selection window; a reason when it did not come out. */
  const choose = async (slot: Rect, i: number, item: string): Promise<string | undefined> => {
    const text = wordsOf(item), { list, groups } = await readItems(h, text, []);
    const order = inOrder(list), place = (n: string) => order.findIndex((r) => r.n === n), me = place(item);
    const at = guessCell(list, groups, item);
    if (!at) return `the selection window has no ${item}`;
    for (let k = 0; k < PICKS; k++) {
      const before = now!.slots[i];
      if (!await picker(stopped ? 0 : 100)) await h.click(centre(slot));
      let p = await picker(1500);
      if (!p) return 'the selection window did not open';
      if (!p.field) {
        await h.click(centre(p.search));
        if (!await picker(1000, (x) => !!x.field)) return 'the search box of the selection window did not open';
        await pause(250); // the box takes the keyboard a frame after it shows
        await h.type(text);
        await pause(300);
      }
      // The search has worked once no more cells show than items match.
      p = await picker(1500, (x) => x.cells.length <= list.length);
      if (!p) return 'the search of the selection window did not filter the items';
      if (!p.cells.length) return `${item} is not in the selection window: not unlocked yet`;
      if (p.tabs.length > 1) {
        await h.click(centre(p.tabs[Math.max(0, Math.min(at.tab, p.tabs.length - 1))]));
        await pause(200);
        p = await picker(1000);
        if (!p?.cells.length) return 'the selection window shows no item';
      }
      await h.click(centre(p.cells[Math.max(0, Math.min(at.cell, p.cells.length - 1))]));
      const changed = (f: OpenedFilter | undefined) => !!f && f.slots[i] !== before;
      // The slot shows the item, or with quality unlocked a click on a cell only selects it and the check mark must be clicked: whichever is seen first.
      let confirm: Rect | null = null;
      await h.until(async () => changed(await read()) || !!(confirm = (await picker(0))?.confirm ?? null), (seen) => seen, 500, stopped ? 20 : 50);
      if (confirm) { await h.click(centre(confirm)); await h.until(read, changed, 1000, stopped ? 20 : 50); }
      const got = now!.slots[i];
      if (got === item) return undefined;
      // Another item came out: the place was guessed from the recipes known, so step toward the right one. Nothing came out: the same again.
      if (got && got !== before) { const g = order[place(got)], mine = order[me]; if (g && g.g !== mine.g) at.tab += g.go < mine.go ? 1 : -1; else at.cell += place(got) < me ? 1 : -1; }
    }
    return `${item} was not found in the selection window${list.find((r) => r.n === item)!.shown ? '' : ': probably not unlocked yet'}`;
  };

  try {
    // A window closed and opened again has no selection window left on it from an earlier call.
    const none = await h.closeGui();
    if (!none.ok) return { ok: false, reason: none.reason };
    const o = await h.openEntity(e);
    if (!o.ok) return { ok: false, reason: o.reason };
    ({ type } = o.opened);
    now = o.opened.filter;
    if (!now) return { ok: false, reason: `the ${o.opened.name} has no item filter` };
    const splitter = type === 'splitter', max = now.slots.length;
    if (items.length > max) return fail(`the ${o.opened.name} takes at most ${max} item${max === 1 ? '' : 's'}: clicked nothing`);
    if (splitter && wish.mode === 'blacklist') return fail('a splitter has no blacklist, only the output side of its one item: clicked nothing');
    const { unknown } = await readItems(h, '-', items);
    if (unknown.length) return fail(`no such item: ${unknown.join(', ')}; clicked nothing`);
    const controls = async (): Promise<FilterControls | null> => { const t = await readTree(h.bridge, h.window.pxPerPt); const c = t && filterControls(t); return c && c.slots.length === max ? c : null; };
    const c = await controls();
    if (!c) return fail(`cannot find the filter in the ${o.opened.name} window (${lastTreeError() || 'its controls look different'}): clicked nothing`);

    const was = now;
    /** Puts back what this call changed, on the window opened anew: a selection window would take the clicks, and a click just before a stop may not be read yet. */
    const back = undo = async (why: string): Promise<FilterResult> => {
      now = undefined; // until it is read again
      if (!(await shut()).ok || !(await h.openEntity(e)).ok || !await read()) return { ok: false, reason: why + UNKNOWN };
      const f = () => now!, side = (x: OpenedFilter) => (splitter ? x.output : x.mode);
      try {
        const tick = () => click(c.tick, (x) => x.on === was.on);
        if (was.on && !f().on) await tick(); // greyed, the rest takes no click (measured), so a filter that was off goes off last
        if (f().on && side(was) && side(f()) !== side(was)) await click(['whitelist', 'left'].includes(side(was)!) ? c.left : c.right, (x) => side(x) === side(was));
        const end = Date.now() + OUT_MS;
        const out = async () => { for (let i = 0; i < max && (was.on || Date.now() < end); i++) if (f().slots[i] && !was.slots[i]) await click(c.slots[i], (x) => !x.slots[i], MOUSE.right); };
        if (!was.on) {
          if (f().on && !splitter) await out(); // a splitter's item goes with its tick
          if (f().on) await tick();
          return fail(why); // off again: what lies in greyed slots does nothing
        }
        // A stop leaves time for one search. With more old items to put back, or none left in, the new ones go last: so the inserter never waits
        // for nothing. An old item's empty slot is filled before one that holds a new item, for the same reason.
        const lost = was.slots.flatMap((s, i) => (s && !f().slots.includes(s) ? [i] : [])).sort((a, b) => Number(!!f().slots[a]) - Number(!!f().slots[b]));
        if (lost.length < 2 && f().slots.some((s) => s && was.slots.includes(s))) await out();
        for (const i of lost) await choose(c.slots[i], i, was.slots[i]);
        await out();
      } catch (err) {
        if (!(err instanceof Cancelled) || !inCleanup()) throw err; // stopped now, not out of time: the catch below runs this once more
        // The last click may not show yet: read on until the slots hold what they held, for a moment.
        const whole = () => was.slots.every((s) => !s || f().slots.includes(s)) && f().slots.every((s) => !s || was.slots.includes(s));
        for (const end = Date.now() + LATE_MS; ; await sleep(20)) { await read().catch(() => undefined); if (whole() || Date.now() >= end) break; }
      }
      const gone = was.slots.filter((s) => s && !f().slots.includes(s)), extra = f().slots.filter((s) => s && !was.slots.includes(s));
      return fail(`${why}${gone.length ? `; not put back into the filter: ${gone.join(', ')}` : ''}${extra.length ? `; still in it: ${extra.join(', ')}` : ''}`);
    };
    if (splitter && !items.length && !wish.side) {
      if (now.on && !await click(c.tick, (f) => !f.on)) return await back('the output priority did not go off');
    } else if (!splitter && items.length && !now.on && !await click(c.tick, (f) => f.on)) return await back('the filter box could not be ticked');
    // The new items first, into empty slots, else over old ones; then the old ones out. An item that cannot be had so leaves the old filter.
    for (const item of items) {
      if (now.slots.includes(item)) continue;
      const empty = now.slots.indexOf(''), i = empty >= 0 ? empty : now.slots.findIndex((s) => !items.includes(s));
      const why = await choose(c.slots[i], i, item);
      if (why) return await back(why);
    }
    const nothing = !splitter && !items.length && !now.on; // no filter works: what lies in the greyed slots does not matter
    for (let i = 0; i < max && !nothing; i++) {
      const old = now.slots[i];
      if (old && (!items.includes(old) || now.slots.indexOf(old) < i) && !await click(c.slots[i], (f) => !f.slots[i], MOUSE.right)) return await back(`${old} could not be taken out of the filter`);
    }
    const mode = wish.mode ?? 'whitelist';
    if (!splitter && items.length && now.mode !== mode && !await click(mode === 'whitelist' ? c.left : c.right, (f) => f.mode === mode)) return await back(`the filter did not change to ${mode}`);
    if (splitter && wish.side && now.output !== wish.side && !await click(wish.side === 'left' ? c.left : c.right, (f) => f.output === wish.side)) return await back(`the output priority did not change to ${wish.side}`);
    if (!splitter && !items.length && now.on && !await click(c.tick, (f) => !f.on)) return await back('the filter box could not be unticked');
    return { ok: true, name: o.opened.name, position: o.opened.position, filter: openedFilterText(type, now) };
  } catch (err) {
    const why = (err as Error).message;
    stopped = err instanceof Cancelled;
    if (!undo) return fail(why);
    const f = undo;
    return await cleanup(() => f(why), stopped ? UNDO_MS : ERROR_UNDO_MS).catch(() => ({ ok: false, reason: why + UNKNOWN }));
  } finally {
    await cleanup(async () => { if (!(await shut()).ok) await h.closeGui(); }, stopped ? CLOSE_MS : ERROR_UNDO_MS).catch(() => {});
  }
}
