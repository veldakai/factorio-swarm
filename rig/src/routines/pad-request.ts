// pad_request: a standing request on a cargo landing pad, so that space platforms in orbit send the item down by themselves. Opens the pad,
// sets, changes or clears the request by mouse and reads it back from the open window. Measured on 2.1.28 (docs/routines.md, pad_request).
import { query, type Pos } from '../senses.ts';
import { centre, lastTreeError, padWindow, readTree, requestPicker, type Rect, type RequestPicker } from '../layout.ts';
import { guessCell, inOrder, readItems } from '../item-filter.ts';
import { MOUSE } from '../keys.ts';
import { shownName } from '../shown-names.ts';
import { cleanup, runningSignal, SETTLE_MS } from '../cancel.ts';
import { LANDING_SECONDS, totals } from './orbital-drop.ts';
import type { Player } from '../player.ts';

export const PAD_REQUEST = { name: 'pad_request', version: 1 } as const;
export const PAD = 'cargo-landing-pad';
/** The most a call may ask for: more than a pad holds without cargo bays of nearly every item. */
export const MAX_REQUEST = 100_000;
/** Cells tried in the selection window for one item. */
const PICKS = 4;
/** Closing the windows of a call that was not stopped. */
const CLOSE_MS = 6000;

export type PadHands = Pick<Player, 'openEntity' | 'closeGui' | 'click' | 'moveMouse' | 'tap' | 'type' | 'until' | 'bridge' | 'window' | 'name'>;
export type PadOptions = { at: Pos; /** Empty: only look. */ item?: string; /** 0 takes the request away. */ count?: number };
/** One request slot of a section, as the window draws it. */
export type Slot = { slot: number; name: string; min: number; plain: boolean };
export type Section = { on: boolean; manual: boolean; slots: Slot[] };
/** The open window of a pad; way: on the way in cargo pods, orbit: held by platforms over this planet (the request's hover box says both). */
export type Pad = { position: Pos; planet: string; size: number; free: number; items: { name: string; count: number }[]; sections: Section[]; way: Record<string, number>; orbit: Record<string, number>; platforms: string[] };
export type PadResult = {
  ok: boolean; reason?: string; line?: string; next?: string;
  requests?: { item: string; count: number; in_pad: number; on_the_way: number; in_orbit: number; off?: true }[];
  pad?: Record<string, number>; pad_slots?: { free: number; of: number };
};

/** What the open pad window shows: slots, request sections, and for each requested item what hovering its slot tells. */
export const OPEN_PAD = `local P = game.get_player(A.player)
local e = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not e or not e.valid or e.type ~= 'cargo-landing-pad' or e.force ~= P.force then return '{}' end
local iv = e.get_inventory(1)
local planet = e.surface.planet and e.surface.planet.name or ''
local o = {position = e.position, planet = planet, size = #iv, free = iv.count_empty_stacks(), items = {}, sections = {}, way = {}, orbit = {}, platforms = {}}
for _, c in ipairs(iv.get_contents()) do o.items[#o.items+1] = {name = c.name, count = c.count} end
local lp = e.get_requester_point()local hubs = {}
for _, q in pairs(P.force.platforms) do
  if q.hub and q.hub.valid and q.space_location and q.space_location.name == planet then hubs[#hubs+1] = q.hub o.platforms[#o.platforms+1] = q.name end
end
for _, s in ipairs(e.get_logistic_sections().sections) do
  local l = {}
  for i = 1, s.filters_count do
    local f = s.get_slot(i)
    local v = f.value
    if v then
      local n = type(v) == 'string' and v or v.name
      local item = type(v) == 'string' or not v.type or v.type == 'item'
      l[#l+1] = {slot = i, name = n, min = f.min or 0, plain = item and (type(v) == 'string' or ((v.quality or 'normal') == 'normal' and (v.comparator or '=') == '='))}
      if item and prototypes.item[n] and not o.orbit[n] then
        local k = 0
        for _, h in ipairs(hubs) do k = k + h.get_inventory(defines.inventory.hub_main).get_item_count(n) end
        o.orbit[n] = k
        o.way[n] = 0
      end
    end
  end
  o.sections[#o.sections+1] = {on = s.active, manual = s.is_manual, slots = l}
end
if lp then for _, d in ipairs(lp.targeted_items_deliver) do if o.way[d.name] then o.way[d.name] = o.way[d.name] + d.count end end end
return helpers.table_to_json(o)`;
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
/** The pad window as it is open now; null when no pad is open. */
export async function readPad(h: Pick<Player, 'bridge' | 'name'>): Promise<Pad | null> {
  const r = await query(h.bridge, OPEN_PAD, { player: h.name });
  if (!r.size) return null;
  return { ...r, items: list(r.items), platforms: list(r.platforms), sections: list<Section>(r.sections).map((s) => ({ ...s, slots: list<Slot>(s.slots) })) };
}

/** The request of an item, if there is one: its section and slot. Requests of another quality are left alone. */
export function findRequest(p: Pad, item: string): { section: number; slot: Slot } | null {
  for (const [section, s] of p.sections.entries()) {
    const slot = s.slots.find((x) => x.name === item && x.plain);
    if (slot) return { section, slot };
  }
  return null;
}

const held = (p: Pad, item: string) => totals(p.items)[item] ?? 0;
const words = (c: Record<string, number>): string => {
  const all = Object.entries(c).sort((a, b) => b[1] - a[1]);
  return all.slice(0, 8).map(([n, k]) => `${k} ${n}`).join(', ') + (all.length > 8 ? ` and ${all.length - 8} more kinds` : '') || 'nothing';
};
const requests = (p: Pad): NonNullable<PadResult['requests']> => p.sections.flatMap((s) => s.slots.map((x) => ({
  item: x.name, count: x.min, in_pad: held(p, x.name), on_the_way: p.way[x.name] ?? 0, in_orbit: p.orbit[x.name] ?? 0, ...(s.on ? {} : { off: true as const }),
})));

/** What is still needed before the item comes down by itself, in plain words; '' when nothing is. */
export function needs(p: Pad, item: string): string {
  const r = requests(p).find((x) => x.item === item);
  if (!r) return '';
  const missing = r.count - r.in_pad - r.on_the_way;
  if (r.off) return 'the section of this request is switched off in the pad window: nothing comes until its box is ticked';
  if (!p.free && missing > 0) return `the pad is full: nothing comes down before slots are free; take_from the ${PAD} what is not needed`;
  if (missing <= 0) return '';
  if (!p.platforms.length) return `no space platform of yours is over ${p.planet}: it sends when it arrives there`;
  if (!r.in_orbit) return `the platforms over ${p.planet} (${p.platforms.join(', ')}) hold no ${item} now: they send it as soon as their hub has some`;
  if (!r.on_the_way) return `${r.in_orbit} ${item} wait in orbit; a pod leaves within about 10 s. When none does, the platform's own hub requests ${item} from ${p.planet}: that request must go`;
  return '';
}

/** The answer's facts from the open window. */
function tell(res: PadResult, p: Pad, item?: string): void {
  res.requests = requests(p);
  res.pad = totals(p.items);
  res.pad_slots = { free: p.free, of: p.size };
  const asked = res.requests.map((r) => `${r.count} ${r.item} (${r.in_pad} in the pad, ${r.on_the_way} on the way, ${r.in_orbit} in orbit${r.off ? ', switched off' : ''})`).join(', ') || 'nothing';
  res.line = `the ${PAD} at ${p.position.x}, ${p.position.y} requests ${asked}; it holds ${words(res.pad)}, ${p.free} of ${p.size} slots free`;
  const open = (item ? [item] : res.requests.map((r) => r.item)).map((n) => needs(p, n)).filter(Boolean);
  if (open.length) res.next = [...new Set(open)].join('; ');
}

class Refused extends Error {}
const refuse = (why: string): never => { throw new Refused(why); };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Leaves no window open, however it ends. */
export async function padRequest(h: PadHands, o: PadOptions): Promise<PadResult> {
  const res: PadResult = { ok: false };
  const item = (o.item ?? '').trim(), count = o.count ?? 0;
  /** A slot this call filled with another item by mistake: cleared before it ends. */
  let wrong: Rect | null = null;
  const read = async (): Promise<Pad> => (await readPad(h)) ?? refuse('the pad window closed during the call. Next: call again');
  const tree = () => readTree(h.bridge, h.window.pxPerPt);
  const picker = async (ms: number, ok: (p: RequestPicker) => boolean = () => true): Promise<RequestPicker | null> => {
    const r = await h.until(async () => { const t = await tree(); return t && requestPicker(t); }, (p) => !!p && ok(p), ms, 80);
    return r.held ? r.value : null;
  };
  /** Clicks, then waits until the open pad shows it. */
  const until = (ok: (p: Pad) => boolean, ms = 1500) => h.until(read, ok, ms, 60);
  const minOf = (p: Pad): number | undefined => findRequest(p, item)?.slot.min;

  /** The button of a request slot, checked against what the window should show. */
  const button = async (p: Pad, section: number, slot?: number): Promise<{ at: Rect; slot: number }> => {
    const t = await tree(), w = t && padWindow(t);
    if (!w || w.sections.length !== p.sections.length) return refuse(`the requests of the pad window were not found on screen (${lastTreeError() || 'it looks different'}): clicked nothing. Next: call again; when it stays so, tell a person`);
    const all = w.sections[section];
    const n = slot ?? all.findIndex((b, i) => b.free && !p.sections[section].slots.some((s) => s.slot === i + 1)) + 1;
    const b = all[n - 1];
    if (!b?.free) return refuse('the request slot is hidden in the pad window (scrolled away or under a tip): clicked nothing. Next: tell a person');
    return { at: b.rect, slot: n };
  };
  /** Types the number into the open selection window and confirms; whether the window closed. */
  const confirm = async (n: number): Promise<boolean> => {
    const p = (await picker(500)) ?? refuse('the selection window closed. Next: call again');
    await h.click(centre(p.low), MOUSE.right); // empties the field
    await pause(100);
    await h.click(centre(p.low));
    await pause(100);
    await h.type(String(n));
    await pause(100);
    await h.click(centre(p.ok));
    return (await h.until(async () => { const t = await tree(); return !!t && !requestPicker(t); }, (gone) => gone, 1500, 60)).held;
  };
  /** Opens the selection window of a slot. */
  const open = async (at: Rect): Promise<RequestPicker> => {
    await h.click(centre(at));
    return (await picker(1500)) ?? refuse('the selection window of the request slot did not open. Next: call again');
  };
  const change = async (p: Pad): Promise<Pad> => {
    for (let k = 0; k < 2 && minOf(p) !== count; k++) {
      const r = findRequest(p, item)!;
      await open((await button(p, r.section, r.slot.slot)).at);
      if (!await confirm(count)) refuse('the selection window did not take the number. Next: call again');
      p = (await until((x) => minOf(x) === count)).value;
    }
    return p;
  };
  const add = async (p: Pad): Promise<Pad> => {
    const text = shownName(item), { list: found, groups } = await readItems(h, text, []);
    const order = inOrder(found), place = (n: string) => order.findIndex((r) => r.n === n), me = place(item);
    const cell = guessCell(found, groups, item) ?? refuse(`the selection window has no ${item}`);
    let section = p.sections.findIndex((s) => s.on && s.manual);
    if (section < 0) { // every section was removed or switched off
      const t = await tree(), w = t && padWindow(t);
      if (!w?.add) return refuse('the pad window has no section to add a request to. Next: tell a person');
      await h.click(centre(w.add));
      p = (await until((x) => x.sections.some((s) => s.on && s.manual))).value;
      section = p.sections.findIndex((s) => s.on && s.manual);
      if (section < 0) refuse('no section could be added in the pad window. Next: call again');
      await pause(150);
    }
    for (let k = 0; k < PICKS; k++) {
      const b = await button(p, section);
      const first = await open(b.at);
      await h.click(centre(first.search));
      if (!await picker(1000, (x) => !!x.field)) refuse('the search box of the selection window did not open. Next: call again');
      await pause(250); // the box takes the keyboard a frame after it shows
      await h.type(text);
      await pause(300);
      // The search has worked once no more cells show than items match.
      let s = (await picker(1500, (x) => x.cells.length <= found.length)) ?? refuse('the search of the selection window did not filter the items. Next: call again');
      if (!s.cells.length) refuse(`${item} is not in the selection window: not unlocked yet`);
      if (s.tabs.length > 1) {
        await h.click(centre(s.tabs[Math.max(0, Math.min(cell.tab, s.tabs.length - 1))]));
        await pause(200);
        s = (await picker(1000, (x) => x.cells.length > 0)) ?? refuse('the selection window shows no item. Next: call again');
      }
      await h.click(centre(s.cells[Math.max(0, Math.min(cell.cell, s.cells.length - 1))]));
      await pause(150);
      // Among several items the place is a guess: ask for one first, so that a wrong guess brings down no load of something else.
      const before = new Set(p.sections[section].slots.map((x) => x.slot));
      wrong = b.at;
      if (!await confirm(s.cells.length === 1 ? count : 1)) refuse(`the selection window did not take ${item}. Next: call again`);
      p = (await until((x) => x.sections[section].slots.some((y) => !before.has(y.slot)))).value;
      if (findRequest(p, item)) { wrong = null; return minOf(p) === count ? p : change(p); }
      const got = p.sections[section].slots.find((y) => !before.has(y.slot));
      if (!got) { wrong = null; continue; }
      await h.click(centre(b.at), MOUSE.right);
      p = (await until((x) => !x.sections[section].slots.some((y) => y.slot === got.slot))).value;
      if (p.sections[section].slots.some((y) => y.slot === got.slot)) refuse(`${got.name} was requested by mistake and could not be cleared`);
      wrong = null;
      const g = order[place(got.name)], mine = order[me];
      if (g && g.g !== mine.g) cell.tab += g.go < mine.go ? 1 : -1; else cell.cell += place(got.name) < me ? 1 : -1;
    }
    return refuse(`${item} was not found in the selection window: probably not unlocked yet`);
  };

  try {
    if (!Number.isInteger(count) || count < 0 || count > MAX_REQUEST) refuse(`count is a whole number from 0 to ${MAX_REQUEST}`);
    if (item && (await readItems(h, '-', [item])).unknown.length) refuse(`no such item: ${item}; clicked nothing`);
    const none = await h.closeGui();
    if (!none.ok) refuse(none.reason);
    const e = await h.openEntity({ name: PAD, position: o.at });
    if (!e.ok) refuse(e.reason === 'not found' ? `no ${PAD} at ${o.at.x}, ${o.at.y}. Next: look_around for it and give its place` : e.reason);
    let p = await read();
    tell(res, p);
    if (item) {
      const had = findRequest(p, item);
      if (had && !p.sections[had.section].manual) refuse('this request is set by the circuit network and cannot be changed in the window');
      if (had && !count) {
        await h.click(centre((await button(p, had.section, had.slot.slot)).at), MOUSE.right);
        p = (await until((x) => !findRequest(x, item))).value;
      } else if (had) p = await change(p);
      else if (count) p = await add(p);
      tell(res, p);
      if ((minOf(p) ?? 0) !== count) refuse(`the request reads ${minOf(p) ?? 0} ${item} instead of ${count}. Next: call again`);
      const r = findRequest(p, item);
      if (r) { // hover it, as a player does to see what is on the way
        await h.moveMouse(centre((await button(p, r.section, r.slot.slot)).at));
        // The pod is ordered a moment after the request is set.
        p = (await until((x) => !needs(x, item), 1000)).value;
        tell(res, p, item);
        const more = count - held(p, item);
        if (more > 0 && !res.next) res.next = `a pod is on its way and lands about ${LANDING_SECONDS} s after it left; from now on the platforms send what is missing by themselves`;
      } else delete res.next;
      res.line = `${had && had.slot.min === count ? 'already set' : count ? 'request set' : had ? 'request taken away' : 'there was no such request'}: ${res.line}`;
    }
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
        if (await readPad(h).catch(() => null)) await h.click(centre(wrong), MOUSE.right);
        else res.reason = `${res.reason}; a wrong item may still be requested there. Next: call with an empty item to see the requests`;
      }
      if (!res.ok) { const p = await readPad(h).catch(() => null); if (p) tell(res, p); } // what stands now, also after a stop
      if (!(await h.closeGui()).ok) res.next = 'the pad window did not close: call close_gui';
    }, stopped ? SETTLE_MS - 300 : CLOSE_MS).catch(() => {});
  }
  return res;
}
