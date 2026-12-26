// chest_request: a request of a requester or buffer chest, or the filter of a storage chest, set and cleared by hand in its
// window. The request editing is the cargo landing pad's (request-window.ts). A requester chest that gets a request also gets the tick
// 'Request from buffer chests', else what the cells of the mall make lies in their buffer chests for nobody. tickChests sets it on the
// chests that stand already, one window each.
import { query, type Box, type Pos } from '../senses.ts';
import { bufferBox, centre, lastTreeError, readTree, storageFilter, filterPicker, type FilterPicker, type Tree } from '../layout.ts';
import { guessCell, readItems } from '../item-filter.ts';
import { MOUSE } from '../keys.ts';
import { shownName } from '../shown-names.ts';
import { cleanup, endWanted, runningSignal, SETTLE_MS } from '../cancel.ts';
import { enemiesInSight, type InSight } from '../threats.ts';
import { CHASE_TICKS, chasing } from './drive-to.ts';
import { CIRCLE_LUA } from '../request-why.ts';
import type { Looks } from '../looks.ts';
import type { Player } from '../player.ts';
import { fromHere, type FromMap, type GroundHands } from './ground-view.ts';
import { editRequest, MAX_REQUEST, pause, refuse, searchAndClick, SLOTS_LUA, stepToward, waitFor, type RequestHands, type Section } from './request-window.ts';

export const CHEST_REQUEST = { name: 'chest_request', version: 2 } as const;
export const REQUEST_CHESTS = ['requester-chest', 'buffer-chest', 'storage-chest'];
/** Cells tried for the filter's item. */
const PICKS = 4;
const CLOSE_MS = 6000;

export type ChestOptions = { name: string; at: Pos; /** Empty: only look. */ item?: string; /** 0 takes the request or filter away. */ count?: number };
export type ChestWindow = { position: Pos; mode: string; items: { name: string; count: number }[]; sections: Section[]; filter?: string; from_buffers?: boolean; /** What it asks for that comes back into a buffer chest from here: see CIRCLE_LUA. */ circle?: string };
export type ChestResult = {
  ok: boolean; reason?: string; line?: string; next?: string;
  requests?: { item: string; count: number; off?: true }[]; holds?: Record<string, number>; filter?: string;
  /** The tick 'Request from buffer chests' of a requester chest, and whether this call set it. */ from_buffers?: boolean; ticked?: true;
};

/** What the open logistic chest window shows: its mode, contents, request sections or storage filter. */
export const OPEN_CHEST = SLOTS_LUA + CIRCLE_LUA + `local P = game.get_player(A.player)
local e = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not e or not e.valid or e.type ~= 'logistic-container' or e.force ~= P.force then return '{}' end
local mode = e.prototype.logistic_mode
local o = {position = e.position, mode = mode, items = {}, sections = {}}
for _, c in ipairs(e.get_inventory(defines.inventory.chest).get_contents()) do o.items[#o.items+1] = {name = c.name, count = c.count} end
if mode == 'requester' or mode == 'buffer' then
  for _, s in ipairs(e.get_logistic_sections().sections) do o.sections[#o.sections+1] = {on = s.active, manual = s.is_manual, slots = slots(s)} end
  if mode == 'requester' then o.from_buffers = e.request_from_buffers o.circle = circle(e) end
elseif mode == 'storage' then
  local f = e.storage_filter
  if f then local n = f.name if type(n) ~= 'string' then n = n and n.name end o.filter = n end
end
return helpers.table_to_json(o)`;

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
/** The chest window as it is open now; null when no logistic chest is open. */
export async function readChest(h: Pick<RequestHands, 'bridge' | 'name'>): Promise<ChestWindow | null> {
  const r = await query(h.bridge, OPEN_CHEST, { player: h.name });
  if (!r.mode) return null;
  return { ...r, items: list(r.items), sections: list<Section>(r.sections).map((s) => ({ ...s, slots: list(s.slots) })) };
}

const held = (p: ChestWindow) => Object.fromEntries(p.items.map((i) => [i.name, i.count]));
function tell(res: ChestResult, p: ChestWindow): void {
  res.holds = held(p);
  if (p.mode === 'storage') {
    res.filter = p.filter ?? 'none';
    res.line = `the storage chest at ${p.position.x}, ${p.position.y} has ${p.filter ? `the filter ${p.filter}` : 'no filter'}`;
    return;
  }
  res.requests = p.sections.flatMap((s) => s.slots.map((x) => ({ item: x.name, count: x.min, ...(s.on ? {} : { off: true as const }) })));
  res.line = `the ${p.mode} chest at ${p.position.x}, ${p.position.y} requests ${res.requests.map((r) => `${r.count} ${r.item}`).join(', ') || 'nothing'}${p.mode !== 'requester' || !res.requests.length ? '' : p.from_buffers ? `, also from buffer chests${p.circle ? `, but robots carry its ${p.circle} round: it goes back into a buffer chest from here. Next: take its request for ${p.circle} away with count 0, or the inserter that takes it` : ''}` : ', not from buffer chests'}`;
  if (p.mode === 'requester') res.from_buffers = p.from_buffers === true;
}

/** The tick 'Request from buffer chests' in the open window: set by a click on its box and read back. Left off where it would carry in a circle. */
async function setTick(h: RequestHands, res: ChestResult, p: ChestWindow): Promise<void> {
  if (p.mode !== 'requester' || p.from_buffers || !p.sections.some((s) => s.slots.length)) return;
  if (p.circle) { res.line = `${res.line}: its ${p.circle} goes back into a buffer chest from here, so it is left so`; return; }
  const t = await readTree(h.bridge, h.window.pxPerPt), box = t && bufferBox(t);
  if (!box) return refuse(`${res.line}, but the box 'Request from buffer chests' was not found on screen (${lastTreeError() || 'the window looks different'}): it is not ticked. Next: tell a person`);
  await h.click({ x: box.x + box.h / 2, y: box.y + box.h / 2 }); // the box itself, at the left of its words
  const now = (await h.until(async () => (await readChest(h)) ?? refuse('the chest window closed during the call. Next: call again'), (x) => x.from_buffers === true, 3000, 60)).value;
  const before = res.line!.split(':')[0]!;
  tell(res, now);
  if (!now.from_buffers) refuse(`${res.line}: the tick for them did not hold. Next: call again`);
  res.ticked = true;
  res.line = `${/^(already|request) set$/.test(before) ? `${before}, ` : ''}the tick for buffer chests set now: ${res.line}`;
}

export async function chestRequest(h: RequestHands, o: ChestOptions): Promise<ChestResult> {
  const res: ChestResult = { ok: false };
  if (!REQUEST_CHESTS.includes(o.name)) return { ok: false, reason: `chest_request is for ${REQUEST_CHESTS.join(', ')}: a provider chest takes no request` };
  const item = (o.item ?? '').trim(), count = o.count ?? 0;
  if (o.name === 'storage-chest') await setStorageFilter(h, { ...o, item, count }, res);
  else await editRequest<ChestWindow>(h, { noun: 'chest', name: o.name, at: o.at, item, count, read: () => readChest(h), tell, ...(item && count > 0 ? { last: (r: ChestResult, p: ChestWindow) => setTick(h, r, p) } : {}) }, res);
  return res;
}

/** The storage chest's one filter: clicked empty with the right button, or picked in the selection window. */
async function setStorageFilter(h: RequestHands, o: Required<ChestOptions>, res: ChestResult): Promise<void> {
  const { item, count } = o;
  const tree = () => readTree(h.bridge, h.window.pxPerPt);
  const picker = (ms: number, ok?: (p: FilterPicker) => boolean) => waitFor(h, filterPicker, ms, ok);
  const read = async (): Promise<ChestWindow> => (await readChest(h)) ?? refuse('the chest window closed during the call. Next: call again');
  const until = async (ok: (p: ChestWindow) => boolean) => (await h.until(read, ok, 1500, 60)).value;
  const slot = async () => {
    const t: Tree | null = await tree(), s = t && storageFilter(t);
    return s ?? refuse(`the filter slot of the chest window was not found on screen (${lastTreeError() || 'it looks different'}): clicked nothing. Next: tell a person`);
  };
  try {
    if (!Number.isInteger(count) || count < 0 || count > MAX_REQUEST) refuse(`count is a whole number from 0 to ${MAX_REQUEST}`);
    if (item && (await readItems(h, '-', [item])).unknown.length) refuse(`no such item: ${item}; clicked nothing`);
    const none = await h.closeGui();
    if (!none.ok) refuse(none.reason);
    const e = await h.openEntity({ name: o.name, position: o.at });
    if (!e.ok) refuse(e.reason === 'not found' ? `no ${o.name} at ${o.at.x}, ${o.at.y}. Next: look_around for it and give its place` : e.reason);
    let p = await read();
    tell(res, p);
    if (item) {
      if (!count) {
        if (p.filter !== item) { res.line = `the filter was not ${item}: ${res.line}`; res.ok = true; return; }
        await h.click(centre(await slot()), MOUSE.right);
        p = await until((x) => !x.filter);
        if (p.filter) refuse('the filter could not be cleared. Next: call again');
      } else if (p.filter !== item) {
        const found = await readItems(h, shownName(item), []);
        const cell = guessCell(found.list, found.groups, item) ?? refuse(`the selection window has no ${item}`);
        for (let k = 0; k < PICKS && p.filter !== item; k++) {
          await h.click(centre(await slot()));
          const first = (await picker(1500)) ?? refuse('the selection window of the filter did not open. Next: call again');
          await searchAndClick(h, picker, first, item, found, cell);
          const confirm = (await picker(0))?.confirm; // with quality a click only selects
          if (confirm) await h.click(centre(confirm));
          const before = p.filter;
          p = await until((x) => x.filter !== before);
          if (p.filter && p.filter !== item) stepToward(cell, found, p.filter, item);
        }
        if (p.filter !== item) refuse(`${item} was not found in the selection window: probably not unlocked yet`);
      }
      tell(res, p);
    }
    res.ok = true;
  } catch (e) {
    res.ok = false;
    res.reason = (e as Error).message;
  } finally {
    const stopped = runningSignal()?.aborted ?? false;
    await cleanup(async () => {
      for (let k = 0; k < 2; k++) {
        const t = await tree();
        if (!t || !filterPicker(t)) break;
        await h.tap('toggle-menu');
        await pause(150);
      }
      if (!res.ok) { const p = await readChest(h).catch(() => null); if (p) tell(res, p); }
      if (!(await h.closeGui()).ok) res.next = 'the chest window did not close: call close_gui';
    }, stopped ? SETTLE_MS - 300 : CLOSE_MS).catch(() => {});
  }
}

// ---------- the chests that stand already ----------

/** The most tiles to each side that one call looks at: what the map shows at once. */
export const MAX_RADIUS = 32;
/** No further chest is begun after this. */
export const TICKING_MS = 200_000;
const REACH = 9, WALK_MS = 30_000, SECOND_LOOK_MS = 400, TOLD = 3;
/** A requester chest without the tick. */
export type Off = { x: number; y: number; name: string; circle?: string };
/** Requester chests with requests and without the tick, where the map shows them live. */
export const OFF_CHESTS = SLOTS_LUA + CIRCLE_LUA + `local P = game.get_player(A.player)
local o = {list = {}, dark = 0}
for x = math.floor(A.x1 / 32), math.floor(A.x2 / 32) do for y = math.floor(A.y1 / 32), math.floor(A.y2 / 32) do if not P.force.is_chunk_visible(P.surface, {x, y}) then o.dark = o.dark + 1 end end end
for _, e in ipairs(P.surface.find_entities_filtered{type = 'logistic-container', force = P.force, area = {{A.x1, A.y1}, {A.x2, A.y2}}}) do
  if e.prototype.logistic_mode == 'requester' and not e.request_from_buffers and P.force.is_chunk_visible(P.surface, {math.floor(e.position.x / 32), math.floor(e.position.y / 32)}) then
    local a = asked(e)
    if next(a) then o.list[#o.list+1] = {x = e.position.x, y = e.position.y, name = e.name, circle = circle(e)} end
  end
end
return helpers.table_to_json(o)`;
/** Call it with the map open on the box. dark: chunks of it that are not in sight. */
export async function readOff(h: Pick<RequestHands, 'bridge' | 'name'>, b: Box): Promise<{ list: Off[]; dark: number }> {
  const r = await query(h.bridge, OFF_CHESTS, { player: h.name, x1: b.left_top.x, y1: b.left_top.y, x2: b.right_bottom.x, y2: b.right_bottom.y });
  return { list: list<Off>(r.list), dark: r.dark ?? 0 };
}

export type TickHands = RequestHands & GroundHands & Pick<Player, 'self' | 'walkTo' | 'closeMap'> & { looks: Pick<Looks, 'map'> };
export type TickResult = { ok: boolean; reason?: string; line?: string; next?: string; ticked?: string[]; /** Chests left as they are on purpose, each with why. */ kept?: string[]; /** Chests that should have it and did not get it, each with why. */ failed?: string[]; left?: number };
/**
 * The tick on every requester chest round a place that asks for something and has it not: the nearest first, one window each. It stops
 * between two chests when enemies are near or come (those that stay at their nest do not count), when something else came first and when the time is up; the next call goes on.
 * claimed: why this ground is not to be touched, a teammate builds there.
 */
export async function tickChests(h: TickHands, o: { at: Pos; radius: number; claimed?: (b: Box) => Promise<string | undefined>; /** For tests. */ foes?: typeof enemiesInSight; now?: () => number }): Promise<TickResult> {
  const res: TickResult = { ok: false, ticked: [], kept: [], failed: [] }, r = o.radius, now = o.now ?? Date.now, spot = (c: Pos) => `${c.x}, ${c.y}`;
  let todo: Off[] = [], stop = '', claims = 0, was: InSight | undefined;
  /** Enemies near this place or on their way to it, as the self-defence judges them: whether they come shows in two looks, the second at once. */
  const comes = async (at: Pos): Promise<boolean> => {
    const look = () => (o.foes ?? enemiesInSight)(h.bridge, h.name);
    let s = await look();
    if (chasing(s.units, at).length) return true;
    const paired = () => !!was && s.tick - was.tick >= CHASE_TICKS[0] && s.tick - was.tick <= CHASE_TICKS[1];
    if (s.units.length && !paired()) { was = s; await pause(SECOND_LOOK_MS); s = await look(); }
    const before = paired() ? was : undefined;
    was = s;
    return chasing(s.units, at, before?.units, before ? (s.tick - before.tick) / 60 : 0).length > 0;
  };
  try {
    if (!Number.isInteger(r) || r < 1 || r > MAX_RADIUS) refuse(`radius is a whole number from 1 to ${MAX_RADIUS}`);
    const box: Box = { left_top: { x: o.at.x - r, y: o.at.y - r }, right_bottom: { x: o.at.x + r, y: o.at.y + r } };
    const none = await h.closeGui();
    if (!none.ok) refuse(none.reason);
    let seen: Awaited<ReturnType<typeof readOff>>;
    try {
      const m = await h.looks.map(box, { refresh: true, keepOpen: true });
      if (!m.ok) refuse(`the map did not show the place: ${m.reason}`);
      seen = await readOff(h, box);
    } finally { await cleanup(() => h.closeMap(), CLOSE_MS); }
    for (const c of seen.list) if (c.circle) res.kept!.push(`${spot(c)}: its ${c.circle} goes back into a buffer chest from there`); else todo.push(c);
    const found = todo.length, end = now() + TICKING_MS;
    while (todo.length) {
      if (runningSignal()?.aborted || endWanted()) { stop = 'something else came first'; break; }
      if (now() > end) { stop = 'the time for one call is up'; break; }
      const me = (await h.self()).position;
      if (await comes(me)) { stop = 'enemies are near or come'; break; }
      const far = (c: Pos) => Math.hypot(c.x - me.x, c.y - me.y);
      const c = todo.sort((a, b) => far(a) - far(b))[0]!;
      const why = await o.claimed?.({ left_top: { x: c.x - 0.5, y: c.y - 0.5 }, right_bottom: { x: c.x + 0.5, y: c.y + 0.5 } });
      let one: ChestResult & FromMap = { ok: false, reason: why };
      if (!why) {
        const tick = async (x: RequestHands): Promise<ChestResult> => {
          const r: ChestResult = { ok: false };
          await editRequest<ChestWindow>(x, { noun: 'chest', name: c.name, at: { x: c.x, y: c.y }, item: '', count: 0, read: () => readChest(x), tell, last: (y: ChestResult, p) => setTick(x, y, p) }, r);
          return r;
        };
        one = far(c) > REACH ? await fromHere(h, h.looks, { name: c.name, position: { x: c.x, y: c.y } }, tick) : await tick(h);
        if (one.not_from_map) {
          const w = await h.walkTo({ x: c.x, y: c.y + 2 }, 3, WALK_MS);
          one = w.ok ? await tick(h) : { ok: false, reason: w.reason };
        }
      }
      if (!one.ok && runningSignal()?.aborted) { stop = 'something else came first'; break; }
      if (one.interrupted === 'alarm') { stop = 'enemies are near or come'; break; }
      todo.shift();
      if (why) claims++;
      if (one.from_buffers) res.ticked!.push(spot(c)); else (one.ok || why ? res.kept : res.failed)!.push(`${spot(c)}: ${one.reason ?? one.line}`);
    }
    if (todo.length) res.left = todo.length;
    const bad = res.failed!, more = bad.length - TOLD;
    res.ok = !stop && (res.ticked!.length > 0 || !(bad.length + claims));
    res.line = `${found ? `${res.ticked!.length} of ${found} requester chests got the tick for buffer chests` : 'no requester chest in sight there lacks the tick for buffer chests'}${bad.length ? `; ${bad.length} failed: ${bad.slice(0, TOLD).join('; ')}${more > 0 ? `; and ${more} more` : ''}` : ''}${claims ? `; ${claims} on ground of a teammate left alone` : ''}${seen.dark ? `; ${seen.dark} chunks there are not in sight` : ''}`;
    if (stop) { res.reason = `${res.line}; ${todo.length} are left: ${stop}`; res.next = 'call again later with the same place: it goes on'; }
    else if (!res.ok) { res.reason = res.line; res.next = bad.length ? 'mend what the reasons say, then call again with the same place' : 'call again when the teammate is done there'; }
  } catch (e) {
    res.ok = false;
    if (todo.length) res.left = todo.length;
    res.reason = `${(e as Error).message}${res.ticked!.length ? `; ${res.ticked!.length} chests got the tick before` : ''}`;
  }
  if (!res.kept!.length) delete res.kept;
  if (!res.ticked!.length) delete res.ticked;
  if (!res.failed!.length) delete res.failed;
  return res;
}
