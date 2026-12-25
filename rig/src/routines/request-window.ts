// The logistic requests in an entity window (a cargo landing pad, a requester or buffer chest) or the own character's, set, changed and
// cleared by hand, and the item pick of a selection window. pad-request.ts, chest-request.ts, ship-request.ts (a hub) and bag-request.ts share it.
// Measured on 2.1.28 in the windows of a pad, a hub and a requester chest; the character's is built of the same parts (it counts the most to keep, too).
import { query, type Pos } from '../senses.ts';
import { centre, lastTreeError, originList, padWindow, readTree, requestPicker, type Rect, type RequestPicker, type Tree } from '../layout.ts';
import { guessCell, inOrder, readItems } from '../item-filter.ts';
import { MOUSE } from '../keys.ts';
import { shownName } from '../shown-names.ts';
import { cleanup, runningSignal, SETTLE_MS } from '../cancel.ts';
import type { Player } from '../player.ts';

/** The most a call may ask for: more than a pad holds without cargo bays of nearly every item. */
export const MAX_REQUEST = 100_000;
/** Cells tried in the selection window for one item. */
const PICKS = 4;
/** Closing the windows of a call that was not stopped. */
const CLOSE_MS = 6000;

export type RequestHands = Pick<Player, 'openEntity' | 'closeGui' | 'click' | 'moveMouse' | 'tap' | 'type' | 'until' | 'bridge' | 'window' | 'name'>;
/** One request slot of a section, as the window draws it. */
export type Slot = { slot: number; name: string; min: number; /** The most to keep; none: no limit. */ max?: number; plain: boolean; /** A hub's: the planet to import from (none: any), and the smallest load of a rocket when it is not the full one. */ from?: string; least?: number };
export type Section = { on: boolean; manual: boolean; slots: Slot[] };
export type Requests = { sections: Section[] };

/** The Lua of a section's slots, for the reads of the windows: the item, the minimum, and plain for a normal-quality item. */
export const SLOTS_LUA = `local function slots(s)
  local l = {}
  for i = 1, s.filters_count do
    local f = s.get_slot(i)
    local v = f.value
    if v then
      local n = type(v) == 'string' and v or v.name
      local item = type(v) == 'string' or not v.type or v.type == 'item'
      local at = f.import_from
      l[#l+1] = {slot = i, name = n, min = f.min or 0, max = f.max, from = at and (type(at) == 'string' and at or at.name) or nil, least = f.minimum_delivery_count, plain = item and (type(v) == 'string' or ((v.quality or 'normal') == 'normal' and (v.comparator or '=') == '='))}
    end
  end
  return l
end
`;

/** The request of an item, if there is one: its section and slot. Requests of another quality are left alone. mine: which of several is meant. */
export function findRequest(p: Requests, item: string, mine: (s: Slot) => boolean = () => true): { section: number; slot: Slot } | null {
  for (const [section, s] of p.sections.entries()) {
    const slot = s.slots.find((x) => x.name === item && x.plain && mine(x));
    if (slot) return { section, slot };
  }
  return null;
}

export class Refused extends Error {}
export const refuse = (why: string): never => { throw new Refused(why); };
export const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What a selection window shows that an item pick needs. */
export type Cells = { search: Rect; field: Rect | null; tabs: Rect[]; cells: Rect[] };

/** Reads the window tree until the part is there and ok, or ms passed. */
export function waitFor<T>(h: Pick<RequestHands, 'until' | 'bridge' | 'window'>, find: (t: Tree) => T | null, ms: number, ok: (p: T) => boolean = () => true): Promise<T | null> {
  return h.until(async () => { const t = await readTree(h.bridge, h.window.pxPerPt); return t && find(t); }, (p) => !!p && ok(p as T), ms, 80).then((r) => (r.held ? (r.value as T) : null));
}

export type Found = Awaited<ReturnType<typeof readItems>>;
/**
 * In an open selection window: searches the item's words, takes its tab and clicks the cell the item should be at. Returns
 * how many cells matched; refuses when the item is not there. read: the window as it is now, after at most ms.
 */
export async function searchAndClick(h: RequestHands, read: (ms: number, ok?: (p: Cells) => boolean) => Promise<Cells | null>, first: Cells, item: string, found: Found, cell: { tab: number; cell: number }): Promise<number> {
  const text = shownName(item);
  await h.click(centre(first.search));
  if (!await read(1000, (x) => !!x.field)) refuse('the search box of the selection window did not open. Next: call again');
  await pause(250); // the box takes the keyboard a frame after it shows
  await h.type(text);
  await pause(300);
  // The search has worked once no more cells show than items match.
  let s = (await read(1500, (x) => x.cells.length <= found.list.length)) ?? refuse('the search of the selection window did not filter the items. Next: call again');
  if (!s.cells.length) refuse(`${item} is not in the selection window: not unlocked yet`);
  if (s.tabs.length > 1) {
    await h.click(centre(s.tabs[Math.max(0, Math.min(cell.tab, s.tabs.length - 1))]));
    await pause(200);
    s = (await read(1000, (x) => x.cells.length > 0)) ?? refuse('the selection window shows no item. Next: call again');
  }
  await h.click(centre(s.cells[Math.max(0, Math.min(cell.cell, s.cells.length - 1))]));
  await pause(150);
  return s.cells.length;
}

/** Steps cell from the item that came out instead toward the wanted one. */
export function stepToward(cell: { tab: number; cell: number }, found: Found, got: string, item: string): void {
  const order = inOrder(found.list), place = (n: string) => order.findIndex((r) => r.n === n);
  const g = order[place(got)], mine = order[place(item)];
  if (g && mine && g.g !== mine.g) cell.tab += g.go < mine.go ? 1 : -1; else cell.cell += place(got) < place(item) ? 1 : -1;
}

export type Edit<P> = {
  /** 'pad' or 'chest', for the words said. */
  noun: string;
  name: string;
  at: Pos;
  item: string;
  count: number;
  /** The most to keep, for a character: what is over it goes to the trash slots. undefined: not looked at or changed; null: no limit. */
  max?: number | null;
  /** The caller has the window open and closes it (always so with a hub). */
  inside?: boolean;
  /** The open window; null when it is not open. */
  read: () => Promise<P | null>;
  /** Writes the facts of the window into the answer. */
  tell: (res: Answer, p: P, item?: string) => void;
  /** After a request stands and was hovered: waits for what follows from it (a pod being ordered). */
  settled?: (p: P) => boolean;
  finish?: (res: Answer, p: P) => void;
  /** Something more to set in the open window, after the request stands or, with an empty item, was looked at. */
  last?: (res: Answer, p: P) => Promise<void>;
  /** A platform's hub, seen in remote view: the caller has it open and closes it, and a request has more to it than item and count. */
  hub?: {
    /** Which request of the item is meant. */
    mine: (s: Slot) => boolean;
    /** Whether a request has the rest asked for, too. */
    right: (s: Slot) => boolean;
    /** Sets the rest in the open selection window, before the check mark. was: the request that is changed. */
    fill: (p: RequestPicker, was?: Slot) => Promise<void>;
  };
};
export type Answer = { ok: boolean; reason?: string; line?: string; next?: string };

/** Sets, changes or takes away (count 0) the request of item in the entity's window; an empty item only looks. Leaves no window open, however it ends. */
export async function editRequest<P extends Requests>(h: RequestHands, o: Edit<P>, res: Answer): Promise<void> {
  const { item, count, noun, max } = o, inside = !!o.inside || !!o.hub, limited = typeof max === 'number', clear = !count && !limited;
  /** A slot this call filled with another item by mistake: cleared before it ends. */
  let wrong: Rect | null = null;
  const read = async (): Promise<P> => (await o.read()) ?? refuse(`the ${noun} window closed during the call. Next: call again`);
  const tree = () => readTree(h.bridge, h.window.pxPerPt);
  const picker = (ms: number, ok?: (p: RequestPicker) => boolean) => waitFor(h, requestPicker, ms, ok);
  /** Clicks, then waits until the open pad shows it. */
  const until = (ok: (p: P) => boolean, ms = 1500) => h.until(read, ok, ms, 60);
  const find = (p: P) => findRequest(p, item, o.hub?.mine);
  const minOf = (p: P): number | undefined => find(p)?.slot.min;
  /** The request stands as asked for. */
  const stands = (p: P): boolean => { const r = find(p); return (r ? r.slot.min === count && !clear : clear) && (!r || ((max === undefined || (r.slot.max ?? null) === max) && (!o.hub || o.hub.right(r.slot)))); };

  /** What the search showed, for the words of a failure. */
  let searched = '';
  /** What a click that did not work left on screen, in words. */
  const seen = async (): Promise<string> => {
    const t = await tree(), p = await o.read().catch(() => null), r = p && find(p);
    return [searched, t && originList(t) ? 'the list of planets is open over the selection window' : t && requestPicker(t) ? 'the selection window is still open' : 'the selection window is closed',
      !p ? `the ${noun} window cannot be read` : r ? `the ${noun} requests ${r.slot.min} ${item}${r.slot.from ? ` from ${r.slot.from}` : ''}` : `the ${noun} has no request of ${item}`].filter(Boolean).join(', ');
  };

  /** The button of a request slot, checked against what the window should show. */
  const button = async (p: P, section: number, slot?: number): Promise<{ at: Rect; slot: number }> => {
    const t = await tree(), w = t && padWindow(t);
    if (!w || w.sections.length !== p.sections.length) return refuse(`the requests of the ${noun} window were not found on screen (${lastTreeError() || 'it looks different'}): clicked nothing. Next: call again; when it stays so, tell a person`);
    const all = w.sections[section];
    const n = slot ?? all.findIndex((b, i) => b.free && !p.sections[section].slots.some((s) => s.slot === i + 1)) + 1;
    const b = all[n - 1];
    if (!b?.free) return refuse(`the request slot is hidden in the ${noun} window (scrolled away or under a tip): clicked nothing. Next: tell a person`);
    return { at: b.rect, slot: n };
  };
  /** Types the number into the open selection window and confirms; whether the window closed. The most only where the right item stands (most). */
  const confirm = async (n: number, was?: Slot, most = false): Promise<boolean> => {
    const p = (await picker(500)) ?? refuse('the selection window closed. Next: call again');
    const fill = async (field: Rect, v: number) => {
      await h.click(centre(field), MOUSE.right); // empties the field
      await pause(100);
      await h.click(centre(field));
      await pause(100);
      await h.type(String(v));
      await pause(100);
    };
    await fill(p.low, n);
    // After the least, which pushes it up. Left alone it says "inf."; emptied it would be 0, and robots would take all of the item away (measured).
    if (most && limited) await fill(p.high ?? refuse('the selection window has no field for the most to keep. Next: tell a person'), Math.max(n, max));
    if (o.hub) await o.hub.fill(p, was);
    await h.click(centre(p.ok));
    return (await h.until(async () => { const t = await tree(); return !!t && !requestPicker(t); }, (gone) => gone, 1500, 60)).held;
  };
  /** Opens the selection window of a slot. */
  const open = async (at: Rect): Promise<RequestPicker> => {
    await h.click(centre(at));
    return (await picker(1500)) ?? refuse('the selection window of the request slot did not open. Next: call again');
  };
  const change = async (p: P): Promise<P> => {
    if (max === null && find(p)!.slot.max !== undefined) { // no number typed means no limit: a new request has none
      const r = find(p)!;
      await h.click(centre((await button(p, r.section, r.slot.slot)).at), MOUSE.right);
      p = (await until((x) => !find(x))).value;
      return find(p) ? p : add(p);
    }
    for (let k = 0; k < 2 && !stands(p); k++) {
      const r = find(p)!;
      await open((await button(p, r.section, r.slot.slot)).at);
      if (!await confirm(count, r.slot, true)) refuse(`the selection window did not take the number: ${await seen()}. Next: call again`);
      p = (await until(stands)).value;
    }
    return p;
  };
  const add = async (p: P): Promise<P> => {
    const found = await readItems(h, shownName(item), []);
    const cell = guessCell(found.list, found.groups, item) ?? refuse(`the selection window has no ${item}`);
    let section = p.sections.findIndex((s) => s.on && s.manual);
    if (section < 0) { // every section was removed or switched off
      const t = await tree(), w = t && padWindow(t);
      if (!w?.add) return refuse(`the ${noun} window has no section to add a request to. Next: tell a person`);
      await h.click(centre(w.add));
      p = (await until((x) => x.sections.some((s) => s.on && s.manual))).value;
      section = p.sections.findIndex((s) => s.on && s.manual);
      if (section < 0) refuse(`no section could be added in the ${noun} window. Next: call again`);
      await pause(150);
    }
    for (let k = 0; k < PICKS; k++) {
      const b = await button(p, section);
      const first = await open(b.at);
      // Among several items the place is a guess: ask for one first, so that a wrong guess brings down no load of something else.
      // With a most of something else robots would take that away: change() types it once the right item is seen in the slot.
      // To a hub even one piece brings a whole rocket (measured): none is asked for there.
      const before = new Set(p.sections[section].slots.map((x) => x.slot));
      const cells = await searchAndClick(h, picker as (ms: number, ok?: (c: Cells) => boolean) => Promise<Cells | null>, first, item, found, cell);
      wrong = b.at;
      const tab = found.list.find((x) => x.n === item)?.g;
      searched = `the search for "${shownName(item)}" showed ${cells} item${cells === 1 ? '' : 's'}${tab ? ` in the tab ${tab}` : ''} and ${cells === 1 ? 'its' : 'a'} cell was clicked`;
      if (!await confirm(o.hub && cells > 1 ? 0 : cells === 1 && !limited ? count : 1)) refuse(`the selection window did not take ${item}: ${await seen()}. Next: call again`);
      p = (await until((x) => x.sections[section].slots.some((y) => !before.has(y.slot)))).value;
      if (find(p)) { wrong = null; return stands(p) ? p : change(p); }
      const got = p.sections[section].slots.find((y) => !before.has(y.slot));
      if (!got) { wrong = null; continue; }
      await h.click(centre(b.at), MOUSE.right);
      p = (await until((x) => !x.sections[section].slots.some((y) => y.slot === got.slot))).value;
      if (p.sections[section].slots.some((y) => y.slot === got.slot)) refuse(`${got.name} was requested by mistake and could not be cleared`);
      wrong = null;
      stepToward(cell, found, got.name, item);
    }
    return refuse(`${item} was not found in the selection window: probably not unlocked yet`);
  };

  try {
    if (!Number.isInteger(count) || count < 0 || count > MAX_REQUEST) refuse(`count is a whole number from 0 to ${MAX_REQUEST}`);
    if (item && (await readItems(h, '-', [item])).unknown.length) refuse(`no such item: ${item}; clicked nothing`);
    if (!inside) {
      const none = await h.closeGui();
      if (!none.ok) refuse(none.reason);
      const e = await h.openEntity({ name: o.name, position: o.at });
      if (!e.ok) refuse(e.reason === 'not found' ? `no ${o.name} at ${o.at.x}, ${o.at.y}. Next: look_around for it and give its place` : e.reason);
    }
    let p = await read();
    o.tell(res, p);
    if (item) {
      const had = find(p), same = stands(p);
      if (had && !p.sections[had.section].manual) refuse('this request is set by the circuit network and cannot be changed in the window');
      if (had && clear) {
        await h.click(centre((await button(p, had.section, had.slot.slot)).at), MOUSE.right);
        p = (await until((x) => !find(x))).value;
      } else if (had) p = await change(p);
      else if (!clear) p = await add(p);
      o.tell(res, p);
      if ((minOf(p) ?? 0) !== count) refuse(`the request reads ${minOf(p) ?? 0} ${item} instead of ${count}. Next: call again`);
      if (!stands(p)) refuse(`the request of ${count} ${item} stands, but not ${o.hub ? 'its planet or smallest load' : 'the most to keep'} as asked. Next: call again`);
      const r = find(p);
      if (r && o.settled) { // hover it, as a player does to see what is on the way
        await h.moveMouse(centre((await button(p, r.section, r.slot.slot)).at));
        // The pod is ordered a moment after the request is set.
        p = (await until((x) => o.settled!(x), 1000)).value;
        o.tell(res, p, item);
        o.finish?.(res, p);
      } else if (!r) delete res.next;
      res.line = `${had && same ? 'already set' : !clear ? 'request set' : had ? 'request taken away' : 'there was no such request'}: ${res.line}`;
    }
    await o.last?.(res, p);
    res.ok = true;
  } catch (e) {
    res.ok = false;
    res.reason = (e as Error).message;
  } finally {
    const stopped = runningSignal()?.aborted ?? false;
    await cleanup(async () => {
      for (let k = 0; k < 2; k++) { // Escape leaves the search box, then the selection window; closeGui does not see them
        const t = await tree();
        if (!t || !requestPicker(t)) break;
        await h.tap('toggle-menu');
        await pause(150);
      }
      if (wrong) { // without the window the click would land in the world
        if (await o.read().catch(() => null)) await h.click(centre(wrong), MOUSE.right);
        else res.reason = `${res.reason}; a wrong item may still be requested there. Next: call with an empty item to see the requests`;
      }
      if (!res.ok) { const p = await o.read().catch(() => null); if (p) o.tell(res, p); } // what stands now, also after a stop
      if (!inside && !(await h.closeGui()).ok) res.next = `the ${noun} window did not close: call close_gui`;
    }, stopped ? SETTLE_MS - 300 : CLOSE_MS).catch(() => {});
  }
}
