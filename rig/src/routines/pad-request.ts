// pad_request: a standing request on a cargo landing pad, so that space platforms in orbit send the item down by themselves. Opens the pad,
// sets, changes or clears the request by mouse and reads it back from the open window. Measured on 2.1.28 (docs/routines.md, pad_request).
import { query, type Pos } from '../senses.ts';
import { LANDING_SECONDS, totals } from './orbital-drop.ts';
import { editRequest, findRequest, MAX_REQUEST, SLOTS_LUA, type RequestHands, type Section, type Slot } from './request-window.ts';

export const PAD_REQUEST = { name: 'pad_request', version: 2 } as const;
export const PAD = 'cargo-landing-pad';
export { findRequest, MAX_REQUEST };
export type { Section, Slot };

export type PadHands = RequestHands;
export type PadOptions = { at: Pos; /** Empty: only look. */ item?: string; /** 0 takes the request away. */ count?: number };
/** The open window of a pad; way: on the way in cargo pods, orbit: held by platforms over this planet (the request's hover box says both). */
export type Pad = { position: Pos; planet: string; size: number; free: number; items: { name: string; count: number }[]; sections: Section[]; way: Record<string, number>; orbit: Record<string, number>; platforms: string[] };
export type PadResult = {
  ok: boolean; reason?: string; line?: string; next?: string; warning?: string;
  requests?: { item: string; count: number; in_pad: number; on_the_way: number; in_orbit: number; off?: true }[];
  pad?: Record<string, number>; pad_slots?: { free: number; of: number };
};

/** What the open pad window shows: slots, request sections, and for each requested item what hovering its slot tells. */
export const OPEN_PAD = SLOTS_LUA + `local P = game.get_player(A.player)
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
  local l = slots(s)
  for _, x in ipairs(l) do
    local n = x.name
    if prototypes.item[n] and not o.orbit[n] then
      local k = 0
      for _, h in ipairs(hubs) do k = k + h.get_inventory(defines.inventory.hub_main).get_item_count(n) end
      o.orbit[n] = k
      o.way[n] = 0
    end
  end
  o.sections[#o.sections+1] = {on = s.active, manual = s.is_manual, slots = l}
end
if lp then for _, d in ipairs(lp.targeted_items_deliver) do if o.way[d.name] then o.way[d.name] = o.way[d.name] + d.count end end end
return helpers.table_to_json(o)`;
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
/** The standing requests of your own landing pads on one planet, without opening them: what their windows show. */
export const PAD_ASKS = SLOTS_LUA + `local P = game.get_player(A.player)
local w, out = game.planets[A.planet], {}
for _, z in ipairs(w and w.surface and w.surface.find_entities_filtered{name = 'cargo-landing-pad', force = P.force} or {}) do
  local asks, has = {}, z.get_inventory(1)
  for _, s in ipairs(z.get_logistic_sections().sections) do if s.active then for _, x in ipairs(slots(s)) do if prototypes.item[x.name] then asks[x.name] = (asks[x.name] or 0) + x.min end end end end
  for n, k in pairs(asks) do if k > 0 then out[#out+1] = {x = z.position.x, y = z.position.y, item = n, count = k, has = has.get_item_count(n)} end end
end
return helpers.table_to_json(out)`;
export type PadAsk = { x: number; y: number; item: string; count: number; has: number };
export const readPadAsks = async (h: Pick<PadHands, 'bridge' | 'name'>, planet: string): Promise<PadAsk[]> => list<PadAsk>(await query(h.bridge, PAD_ASKS, { player: h.name, planet }));
/** The pad window as it is open now; null when no pad is open. */
export async function readPad(h: Pick<PadHands, 'bridge' | 'name'>): Promise<Pad | null> {
  const r = await query(h.bridge, OPEN_PAD, { player: h.name });
  if (!r.size) return null;
  return { ...r, items: list(r.items), platforms: list(r.platforms), sections: list<Section>(r.sections).map((s) => ({ ...s, slots: list<Slot>(s.slots) })) };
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

/** Under this many free slots the answer warns: a pad with none takes nothing more down. */
export const LOW_SLOTS = 5;
/** The answer's facts from the open window. */
function tell(res: PadResult, p: Pad, item?: string): void {
  res.requests = requests(p);
  res.pad = totals(p.items);
  res.pad_slots = { free: p.free, of: p.size };
  res.warning = p.free < LOW_SLOTS ? `only ${p.free} of ${p.size} slots of the pad are free: with none, nothing more comes down. Let requester chests or a hand take things out` : undefined;
  const asked = res.requests.map((r) => `${r.count} ${r.item} (${r.in_pad} in the pad, ${r.on_the_way} on the way, ${r.in_orbit} in orbit${r.off ? ', switched off' : ''})`).join(', ') || 'nothing';
  res.line = `the ${PAD} at ${p.position.x}, ${p.position.y} requests ${asked}; it holds ${words(res.pad)}, ${p.free} of ${p.size} slots free`;
  const open = (item ? [item] : res.requests.map((r) => r.item)).map((n) => needs(p, n)).filter(Boolean);
  if (open.length) res.next = [...new Set(open)].join('; ');
}

/** Leaves no window open, however it ends. */
export async function padRequest(h: PadHands, o: PadOptions): Promise<PadResult> {
  const res: PadResult = { ok: false };
  const item = (o.item ?? '').trim(), count = o.count ?? 0;
  await editRequest<Pad>(h, {
    noun: 'pad', name: PAD, at: o.at, item, count, read: () => readPad(h), tell,
    settled: (p) => !needs(p, item),
    finish: (r: PadResult, p) => {
      if (count - held(p, item) > 0 && !r.next) r.next = `a pod is on its way and lands about ${LANDING_SECONDS} s after it left; from now on the platforms send what is missing by themselves`;
    },
  }, res);
  return res;
}
