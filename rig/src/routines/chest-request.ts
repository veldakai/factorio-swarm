// chest_request: a request of a requester or buffer chest, or the filter of a storage chest, set and cleared by hand in its
// window. The request editing is the cargo landing pad's (request-window.ts). Not measured in a client yet.
import { query, type Pos } from '../senses.ts';
import { centre, lastTreeError, readTree, storageFilter, filterPicker, type FilterPicker, type Tree } from '../layout.ts';
import { guessCell, readItems } from '../item-filter.ts';
import { MOUSE } from '../keys.ts';
import { shownName } from '../shown-names.ts';
import { cleanup, runningSignal, SETTLE_MS } from '../cancel.ts';
import { editRequest, MAX_REQUEST, pause, refuse, searchAndClick, SLOTS_LUA, stepToward, waitFor, type RequestHands, type Section } from './request-window.ts';

export const CHEST_REQUEST = { name: 'chest_request', version: 1 } as const;
export const REQUEST_CHESTS = ['requester-chest', 'buffer-chest', 'storage-chest'];
/** Cells tried for the filter's item. */
const PICKS = 4;
const CLOSE_MS = 6000;

export type ChestOptions = { name: string; at: Pos; /** Empty: only look. */ item?: string; /** 0 takes the request or filter away. */ count?: number };
export type ChestWindow = { position: Pos; mode: string; items: { name: string; count: number }[]; sections: Section[]; filter?: string; from_buffers?: boolean };
export type ChestResult = {
  ok: boolean; reason?: string; line?: string; next?: string;
  requests?: { item: string; count: number; off?: true }[]; holds?: Record<string, number>; filter?: string;
};

/** What the open logistic chest window shows: its mode, contents, request sections or storage filter. */
export const OPEN_CHEST = SLOTS_LUA + `local P = game.get_player(A.player)
local e = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not e or not e.valid or e.type ~= 'logistic-container' or e.force ~= P.force then return '{}' end
local mode = e.prototype.logistic_mode
local o = {position = e.position, mode = mode, items = {}, sections = {}}
for _, c in ipairs(e.get_inventory(defines.inventory.chest).get_contents()) do o.items[#o.items+1] = {name = c.name, count = c.count} end
if mode == 'requester' or mode == 'buffer' then
  for _, s in ipairs(e.get_logistic_sections().sections) do o.sections[#o.sections+1] = {on = s.active, manual = s.is_manual, slots = slots(s)} end
  if mode == 'requester' then o.from_buffers = e.request_from_buffers end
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
  res.line = `the ${p.mode} chest at ${p.position.x}, ${p.position.y} requests ${res.requests.map((r) => `${r.count} ${r.item}`).join(', ') || 'nothing'}`;
}

export async function chestRequest(h: RequestHands, o: ChestOptions): Promise<ChestResult> {
  const res: ChestResult = { ok: false };
  if (!REQUEST_CHESTS.includes(o.name)) return { ok: false, reason: `chest_request is for ${REQUEST_CHESTS.join(', ')}: a provider chest takes no request` };
  const item = (o.item ?? '').trim(), count = o.count ?? 0;
  if (o.name === 'storage-chest') await setStorageFilter(h, { ...o, item, count }, res);
  else await editRequest<ChestWindow>(h, { noun: 'chest', name: o.name, at: o.at, item, count, read: () => readChest(h), tell }, res);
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
