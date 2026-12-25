// bag_request: the personal logistic requests of the own character, set, changed and taken away by hand in the character window
// (request-window.ts does the editing). Robots of the network the character stands in bring what is under the least and take what is over
// the most. Measured on 2.1.28 (docs/routines.md, bag_request): requests outlive death, the switch does not; what is over the most goes to
// the trash slots at once, also outside every network, and stays there until robots fetch it.
import { query } from '../senses.ts';
import { centre, personalSwitch, readTree, trashSlots } from '../layout.ts';
import { cleanup, runningSignal, SETTLE_MS } from '../cancel.ts';
import type { Player } from '../player.ts';
import { editRequest, refuse, SLOTS_LUA, type Answer, type RequestHands, type Section } from './request-window.ts';

export const BAG_REQUEST = { name: 'bag_request', version: 1 } as const;
const CLOSE_MS = 6000;

export type BagHands = RequestHands & Pick<Player, 'openInventory' | 'clearCursor'>;
/** min 0 with a max: robots only take away; min 0 without one: no request. max null: no limit. */
export type Want = { item: string; min: number; max: number | null };
export type Bag = {
  /** Personal logistics are researched. */ unlocked: boolean;
  /** The switch 'Personal logistics'. */ on: boolean;
  /** The character window is open. */ open: boolean;
  sections: Section[]; bag: Record<string, number>; trash: Record<string, number>; free: number;
  /** The robot network the character stands in: its logistic robots, and what it holds of the items asked about. */
  net?: { id: number; free: number; all: number; has: Record<string, number>; /** The platform a silo in this network is having its rocket loaded for. */ loads?: string };
  /** Of the items asked about: those not researched yet, and how many make a stack. */
  locked: string[]; stack: Record<string, number>;
};
export type BagResult = Answer & {
  requests?: { item: string; count: number; most?: number; in_bag: number; in_network: number; off?: true }[];
  /** On its way out of the bag. */ trash?: Record<string, number>;
  /** What stands as asked for now. */ set?: string[];
};

/** The own bag, its requests and the network at the own feet, for the items requested and those of A.names. null: no character, or on another view. */
export const BAG = SLOTS_LUA + `local P = game.get_player(A.player)
local c = P.character
if not c or not c.valid or P.controller_type ~= defines.controllers.character then return '{}' end
local lp, iv, tr = c.get_requester_point(), P.get_main_inventory(), P.get_inventory(defines.inventory.character_trash)
local o = {unlocked = P.force.character_logistic_requests, on = lp ~= nil and lp.enabled, open = P.opened_gui_type == defines.gui_type.controller,
  sections = {}, bag = {}, trash = {}, free = iv.count_empty_stacks(false, false), locked = {}, stack = {}}
for _, x in ipairs(iv.get_contents()) do o.bag[x.name] = (o.bag[x.name] or 0) + x.count end
for _, x in ipairs(tr and tr.get_contents() or {}) do o.trash[x.name] = (o.trash[x.name] or 0) + x.count end
local names = {}
for _, n in ipairs(A.names) do names[n] = true end
local ls = o.unlocked and c.get_logistic_sections()
for _, s in ipairs(ls and ls.sections or {}) do
  local l = slots(s)
  for _, x in ipairs(l) do names[x.name] = true end
  o.sections[#o.sections+1] = {on = s.active, manual = s.is_manual, slots = l}
end
local n = c.surface.find_logistic_network_by_position(c.position, c.force)
if n then o.net = {id = n.network_id, free = n.available_logistic_robots, all = n.all_logistic_robots, has = {}}
  for _, e in ipairs(c.surface.find_entities_filtered{name = 'rocket-silo', force = P.force}) do
    local t, m = e.transitional_request_target, c.surface.find_logistic_network_by_position(e.position, P.force)
    if t and t.valid and m and m.network_id == n.network_id then o.net.loads = t.name end
  end
end
for name in pairs(names) do
  local p = prototypes.item[name]
  if p then
    if n then o.net.has[name] = n.get_item_count(name) end
    o.stack[name] = p.stack_size
    local r = P.force.recipes[name]
    if r and not r.enabled then o.locked[#o.locked+1] = name end
  end
end
return helpers.table_to_json(o)`;

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
/** An empty Lua table comes as a list. */
const map = (v: unknown): Record<string, number> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, number>) : {});
export async function readBag(h: Pick<Player, 'bridge' | 'name'>, names: string[] = []): Promise<Bag | null> {
  const r = await query(h.bridge, BAG, { player: h.name, names });
  if (r.free === undefined) return null;
  return { ...r, bag: map(r.bag), trash: map(r.trash), stack: map(r.stack), locked: list(r.locked), sections: list<Section>(r.sections).map((s) => ({ ...s, slots: list(s.slots) })),
    ...(r.net ? { net: { ...r.net, has: map(r.net.has) } } : {}) };
}

/** The requests that count, by item. */
export const requestsOf = (b: Bag): Record<string, { min: number; max: number | null }> =>
  Object.fromEntries(b.sections.filter((s) => s.on).flatMap((s) => s.slots.filter((x) => x.plain).map((x) => [x.name, { min: x.min, max: x.max ?? null }])));

/** Why robots do not bring what is under its least, in plain words; '' when they do or nothing is. */
export function bagNeeds(b: Bag): string {
  const short = Object.entries(requestsOf(b)).filter(([i, r]) => (b.bag[i] ?? 0) < r.min).map(([i]) => i), trash = Object.keys(b.trash).length > 0;
  if (!short.length && !trash) return '';
  if (!b.on) return 'the switch Personal logistics is off: a call with an item puts it on';
  if (!b.net) return 'you stand in no robot network: robots come once you are inside the logistic square of a roboport (look_robots)';
  if (!b.net.all) return 'the network here has no logistic robots';
  const none = short.filter((i) => !b.net!.has[i]);
  return none.length ? `the network here holds no ${none.join(', ')}: robots bring it once it does` : '';
}

function tell(res: BagResult, b: Bag): void {
  res.requests = b.sections.flatMap((s) => s.slots.map((x) => ({ item: x.name, count: x.min, ...(x.max === undefined ? {} : { most: x.max }), in_bag: b.bag[x.name] ?? 0, in_network: b.net?.has[x.name] ?? 0, ...(s.on ? {} : { off: true as const }) })));
  if (Object.keys(b.trash).length) res.trash = b.trash; else delete res.trash;
  res.line = `your bag requests ${res.requests.map((r) => `${r.count}${r.most === undefined ? '' : ` to ${r.most}`} ${r.item} (has ${r.in_bag}, network ${r.in_network}${r.off ? ', switched off' : ''})`).join(', ') || 'nothing'}${b.net ? `; ${b.net.free} of ${b.net.all} logistic robots here are free` : ''}`;
  const next = bagNeeds(b);
  if (next) res.next = next; else delete res.next;
}

/** Clicks the switch of the open character window and reads it back. */
async function flip(h: BagHands, read: () => Promise<Bag | null>, on: boolean): Promise<Bag> {
  const t = await readTree(h.bridge, h.window.pxPerPt), at = t && personalSwitch(t);
  if (!at) refuse('the switch Personal logistics was not found in the character window. Next: tell a person');
  await h.click(centre(at!));
  const now = await h.until(read, (x) => x?.on === on, 1500, 60);
  return now.held ? now.value! : refuse(`the switch Personal logistics did not go ${on ? 'on' : 'off'}. Next: call again`);
}
const TRASH = `local P = game.get_player(A.player)
local o, iv = {}, P.get_inventory(defines.inventory.character_trash)
for i = 1, iv and #iv or 0 do if iv[i].valid_for_read then o[#o+1] = i end end
return #o > 0 and helpers.table_to_json(o) or '[]'`;
/** The own trash slots that hold something, by number. */
export const readTrash = (h: Pick<Player, 'bridge' | 'name'>): Promise<number[]> => query(h.bridge, TRASH, { player: h.name });
/** Takes everything out of the own trash slots back into the bag, as far as it has room; with the switch on it would go straight back. Leaves no window open. */
export async function trashToBag(h: BagHands & Pick<Player, 'ctrlClick'>): Promise<Answer> {
  const read = () => readTrash(h);
  try {
    const gui = await h.openInventory();
    if (!gui.ok) refuse(gui.reason);
    const t = await readTree(h.bridge, h.window.pxPerPt), at = t ? trashSlots(t) : [], full = await read();
    if (full.some((i) => !at[i - 1])) refuse('the trash slots were not found in the character window: clicked nothing. Next: tell a person');
    for (const i of full) {
      await h.ctrlClick(centre(at[i - 1]!));
      if (!(await h.until(read, (l) => !l.includes(i), 1000, 60)).held) refuse('the bag took no more out of the trash slots');
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  } finally {
    await cleanup(async () => { await h.closeGui(); }, runningSignal()?.aborted ? SETTLE_MS - 300 : CLOSE_MS).catch(() => {});
  }
}
/** Switches personal logistics off, with the requests left as they are: robots bring nothing more. Leaves no window open. */
export async function bagOff(h: BagHands): Promise<Answer> {
  const read = async (): Promise<Bag | null> => { const b = await readBag(h); return b?.open ? b : null; };
  try {
    const gui = await h.openInventory();
    if (!gui.ok) refuse(gui.reason);
    if ((await read())?.on) await flip(h, read, false);
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  } finally {
    await cleanup(async () => { await h.closeGui(); }, runningSignal()?.aborted ? SETTLE_MS - 300 : CLOSE_MS).catch(() => {});
  }
}

/** Sets each of want in one opening of the character window (none: only looks), the switch on first (on: also without any). Leaves no window open, however it ends. */
export async function bagRequest(h: BagHands, want: Want[], on = want.length > 0): Promise<BagResult> {
  const res: BagResult = { ok: false }, done: string[] = [], refused: string[] = [], names = want.map((w) => w.item);
  const read = async (): Promise<Bag | null> => { const b = await readBag(h, names); return b?.open ? b : null; };
  let opened = false;
  try {
    const first = (await readBag(h, names)) ?? refuse('no character of yours is here to carry a bag');
    if (!first.unlocked) refuse('personal logistic requests are not researched yet (logistic-robotics)');
    const hand = await h.clearCursor(); // a click on a slot with something in the hand would request that
    if (!hand.ok) refuse(hand.reason);
    opened = true;
    const gui = await h.openInventory();
    if (!gui.ok) refuse(gui.reason);
    let b = (await read()) ?? refuse('the character window closed during the call. Next: call again');
    if (!b.on && on) b = await flip(h, read, true);
    tell(res, b);
    for (const w of want) {
      const one: BagResult = { ok: false };
      await editRequest<Bag>(h, { noun: 'character', name: 'character', at: { x: 0, y: 0 }, item: w.item, count: w.min, max: w.max, inside: true, read, tell }, one);
      if (one.ok) { done.push(w.item); Object.assign(res, one); continue; }
      refused.push(`${w.item}: ${one.reason}`);
      if (runningSignal()?.aborted || !(await read())) break;
    }
    if (want.length > 1) { const now = await read(); if (now) tell(res, now); }
    if (refused.length) refuse(refused.join('; '));
    res.ok = true;
  } catch (e) {
    res.ok = false;
    res.reason = (e as Error).message;
  } finally {
    if (done.length) res.set = done;
    if (opened) await cleanup(async () => { if (!(await h.closeGui()).ok) res.next = 'the character window did not close: call close_gui'; }, runningSignal()?.aborted ? SETTLE_MS - 300 : CLOSE_MS).catch(() => {});
  }
  return res;
}
