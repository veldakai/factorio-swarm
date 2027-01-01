// ship_request: a standing request of a space platform's hub, set from the ground in remote view, so that a rocket silo with the box
// 'Automatic requests from space platforms' (silo-auto.ts) sends the item up by itself: robots load the rocket, it starts when a load is in.
// Sets, changes or clears the request by mouse, reads it back from the open hub window and says what deliveries still lack.
// Measured on 2.1.28 (docs/routines.md, ship_request).
import { query, type Pos } from '../senses.ts';
import { readPadAsks } from './ship-ledger.ts';
import { centre, originCells, originList, readTree, type RequestPicker } from '../layout.ts';
import { MOUSE } from '../keys.ts';
import { hubSlots, readKind, SILO } from './launch-rocket.ts';
import { totals } from './orbital-drop.ts';
import { mendGroups } from './ship-groups.ts';
import { platformView, wait, type ViewHands, type ViewResult } from './platform-view.ts';
import { editRequest, findRequest, refuse, SLOTS_LUA, type RequestHands, type Section, type Slot } from './request-window.ts';

export const SHIP_REQUEST = { name: 'ship_request', version: 2 } as const;
export const SHIP_REQUEST_SECONDS = 75;
/** Slots a hub keeps free for the magazines made on board: a full one makes none, and the guns run dry. */
const MAGAZINE_SLOTS = 5;

/**
 * The smallest load the tool sets when none is given; 0: none. Without one a rocket starts only with a full ton, and the last ones of a count that
 * share no full rocket stay below for ever (measured: 1333 of 2000 plastic-bar, 835 more in the chests). With one it takes all the chests hold, up to
 * a ton. A third of a load is worth a rocket; so is a smaller count, down to a tenth.
 */
export function leastFor(count: number, load: number): number {
  const n = Math.min(count, Math.ceil(load / 3));
  return n < load && n * 10 >= load ? n : 0;
}

/** Hands for the hub in remote view: no entity in reach is opened. */
export type ShipHands = ViewHands & Omit<RequestHands, 'openEntity' | 'closeGui'>;
export type ShipOptions = { platform?: string; /** Empty: only look. */ item?: string; /** 0 takes the request away. */ count?: number; /** The planet it comes from. */ from?: string; /** The least a rocket may start with; 0 or omitted: leastFor chooses. */ least?: number; /** Move a request that names another planet; without it such a call is refused. */ move?: boolean };
/** A rocket silo on the planet of origin. box: automatic requests; covered: in the area of a roboport; robots: logistic ones of that network; has: of each requested item in its chests. */
export type OriginSilo = { x: number; y: number; box: boolean; covered: boolean; robots: number; has: Record<string, number>; stage: string; /** The platform whose request it fills now. */ target?: string; /** What robots bring into its rocket for this platform. */ fills?: Record<string, number>; parts: number; needed: number };
/** What one item's description says. load: how many a full rocket carries. */
export type LoadOf = { load: number; stack: number };
/** The open hub window. over: the planet it stands over, null under way. way: on the way up in rockets and pods. silos: by planet of origin.
 *  construction: what the game itself requests for ghosts and repairs. */
export type Ship = {
  platform: string; over: string | null; size: number; free: number; items: { name: string; count: number }[]; sections: Section[];
  way: Record<string, number>; construction: Record<string, number>; loads: Record<string, LoadOf>; silos: Record<string, OriginSilo[]>;
};
export type ShownRequest = { item: string; count: number; from: string; smallest_load?: number; in_hub: number; on_the_way: number; off?: true };
export type ShipResult = ViewResult & {
  line?: string; note?: string; requests?: ShownRequest[]; hub?: Record<string, number>; hub_slots?: { free: number; of: number };
  silos?: { planet: string; x: number; y: number; automatic: boolean; robots: number; rocket: string }[];
};

/** The hub window as it is open, with what hovering its requests tells: on the way, available on the planet, silos that take requests. */
export const OPEN_SHIP = SLOTS_LUA + `local P = game.get_player(A.player)
local e = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not e or not e.valid or e.type ~= 'space-platform-hub' or e.force ~= P.force then return '{}' end
local q, iv = e.surface.platform, e.get_inventory(defines.inventory.hub_main)
local stage = {} for k, x in pairs(defines.rocket_silo_status) do stage[x] = k end
local lift = prototypes.entity[A.silo].lift_weight or 0
local o = {platform = q.name, over = q.space_location and q.space_location.name or false, size = #iv, free = iv.count_empty_stacks(), items = {}, sections = {}, way = {}, construction = {}, loads = {}, silos = {}}
for _, c in ipairs(iv.get_contents()) do o.items[#o.items+1] = {name = c.name, count = c.count} end
local asked = {}
for i, s in ipairs(e.get_logistic_sections().sections) do
  local l = slots(s)
  for _, x in ipairs(l) do
    local p = prototypes.item[x.name]
    if p then
      if not s.is_manual then o.construction[x.name] = x.min
      elseif x.from then asked[x.from] = asked[x.from] or {} asked[x.from][x.name] = true end
      o.loads[x.name] = {load = p.weight > 0 and math.floor((lift + 0.5) / p.weight) or 0, stack = p.stack_size}
    end
  end
  o.sections[i] = {on = s.active, manual = s.is_manual, slots = s.is_manual and l or {}}
end
local point = e.get_requester_point()
if point then for _, d in ipairs(point.targeted_items_deliver) do o.way[d.name] = (o.way[d.name] or 0) + d.count end end
for planet, items in pairs(asked) do
  local l, w = {}, game.planets[planet]
  for _, z in ipairs(w and w.surface and w.surface.find_entities_filtered{name = A.silo, force = P.force} or {}) do
    local net = w.surface.find_logistic_network_by_position(z.position, P.force)
    local has = {}
    for n in pairs(items) do has[n] = net and net.get_item_count(n, 'providers') + net.get_item_count(n, 'storage') or 0 end
    local t, fills = z.transitional_request_target, nil
    if t and t.valid and t == q then
      fills = {}
      local g = z.get_logistic_sections()
      for _, s in ipairs(g and g.sections or {}) do for _, x in ipairs(slots(s)) do fills[x.name] = x.min end end
    end
    l[#l+1] = {x = z.position.x, y = z.position.y, box = z.use_transitional_requests, covered = net ~= nil, robots = net and net.all_logistic_robots or 0, has = has,
      stage = stage[z.rocket_silo_status] or '', target = t and t.valid and t.name or nil, fills = fills, parts = z.rocket_parts, needed = z.prototype.rocket_parts_required}
  end
  o.silos[planet] = l
end
return helpers.table_to_json(o)`;
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const dict = <T>(v: unknown): Record<string, T> => (Array.isArray(v) || !v ? {} : v as Record<string, T>);
/** The hub window as it is open now; null when no hub is open. */
export async function readShip(h: Pick<ShipHands, 'bridge' | 'name'>): Promise<Ship | null> {
  const r = await query(h.bridge, OPEN_SHIP, { player: h.name, silo: SILO });
  if (!r.size) return null;
  return { ...r, over: r.over || null, items: list(r.items), way: dict(r.way), construction: dict(r.construction), loads: dict(r.loads),
    sections: list<Section>(r.sections).map((s) => ({ ...s, slots: list<Slot>(s.slots) })),
    silos: Object.fromEntries(Object.entries(dict<unknown>(r.silos)).map(([p, l]) => [p, list<OriginSilo>(l).map((s) => ({ ...s, has: dict(s.has), fills: dict(s.fills) }))])) };
}

/** The places the list of planets shows, in its order. */
const ORIGINS = `local l = {}
for n, p in pairs(prototypes.space_location) do if not p.hidden then l[#l+1] = {n = n, o = p.order, planet = game.planets[n] ~= nil} end end
table.sort(l, function(a, b) if a.o ~= b.o then return a.o < b.o end return a.n < b.n end)
return helpers.table_to_json(l)`;
export const readOrigins = async (h: Pick<ShipHands, 'bridge'>): Promise<{ n: string; planet: boolean }[]> => list(await query(h.bridge, ORIGINS, {}));

/** Failures in a row, by agent, platform and item. Lost when the agent's process ends: it then counts anew. */
const failures = new Map<string, number>();
const ANY = 'any planet';
const held = (p: Ship, item: string): number => totals(p.items)[item] ?? 0;
const at = (s: { x: number; y: number }): string => `${s.x}, ${s.y}`;
export const requestsOf = (p: Ship): ShownRequest[] => p.sections.flatMap((s) => s.slots.map((x) => ({
  item: x.name, count: x.min, from: x.from ?? ANY, ...(x.least ? { smallest_load: x.least } : {}), in_hub: held(p, x.name), on_the_way: p.way[x.name] ?? 0, ...(s.on ? {} : { off: true as const }),
})));

const READY = /^(rocket_ready|launch|engine|arms_retract|rocket_flying)/;
/** A finished rocket that fills no request of a platform. */
const idle = (s: OriginSilo): boolean => s.box && s.stage === 'rocket_ready' && !s.target;
const rocketOf = (s: OriginSilo): string => (s.target ? `is being loaded for ${s.target}` : idle(s) ? 'stands ready, fills no request now' : READY.test(s.stage) ? 'stands ready or is starting' : s.stage === 'building_rocket' ? `${s.parts} of ${s.needed} parts made` : 'is being raised');

const missing = (r: ShownRequest): number => Math.max(0, r.count - r.in_hub - r.on_the_way);
/** Whether the requests from one planet fill a ton together with what the silo's chests hold: each its missing ones, one of them more (measured). */
function shareTon(p: Ship, s: OriginSilo, from: string): boolean {
  const parts = requestsOf(p).filter((r) => !r.off && r.from === from && missing(r) && p.loads[r.item]?.load).map((r) => {
    const { load } = p.loads[r.item], has = Math.min(s.has[r.item] ?? 0, load), n = Math.min(has, missing(r));
    return n < Math.min(missing(r), r.smallest_load ?? 0) ? { n: 0, more: 0 } : { n: n / load, more: (has - n) / load };
  });
  return parts.reduce((n, x) => n + x.n, 0) + Math.max(0, ...parts.map((x) => x.more)) >= 0.999;
}

/** What one silo lacks to send the item, in the order it is to be put right. shared: other requests fill the rocket with it. */
function lacks(s: OriginSilo, r: ShownRequest, load: number, shared: boolean): string[] {
  const out: string[] = [], least = r.smallest_load ?? load, has = s.has[r.item] ?? 0;
  if (!s.box) out.push(`the box for automatic requests of the silo at ${at(s)} is off: call silo_auto with x, y and on true`);
  if (!s.covered) out.push(`no roboport covers the silo at ${at(s)}: place one within 25 tiles of it`);
  else if (!s.robots) out.push(`the roboport at the silo has no logistic-robot: insert_into it, 10 or more`);
  if (s.fills?.[r.item]) return out; // it leaves the chests now
  if (s.covered && !has) out.push(`no chest in the area of its roboport holds ${r.item}: put it into a passive-provider-chest there, by inserter from the belt`);
  else if (s.covered && has < least && !shared) {
    const tail = !r.smallest_load && missing(r) < load, own = tail ? leastFor(r.count, load) : 0;
    out.push(`${tail ? `${r.item} ${r.in_hub} of ${r.count}: the missing ${missing(r)} are under a full ton and its smallest load is not set; ` : ''}its chests hold only ${has} ${r.item} and a rocket starts with ${least} or more${r.smallest_load || !has ? '' : own ? `: bring more, or set the same request again, smallest_load 0 then sets ${own}` : ': bring more, or give smallest_load'}`);
  }
  return out;
}

/** What keeps a request from being delivered, in plain words; empty when it comes by itself or enough is there. */
export function obstacles(p: Ship, r: ShownRequest): string[] {
  if (r.off) return ['the section of this request is switched off in the hub window: nothing comes until its box is ticked'];
  if (r.from === ANY) return [`the request of ${r.item} names no planet: every planet with an automatic silo fills it, and over a landing pad's planet the hub keeps its ${r.item}. Set it again with from`];
  if (r.in_hub + r.on_the_way >= r.count) return [];
  const { load, stack } = p.loads[r.item] ?? { load: 0, stack: 1 }, silos = p.silos[r.from] ?? [], out: string[] = [];
  // The game wants room for what the rocket takes: a full load, or with a smaller smallest load all that the chests hold up to one (measured).
  const most = Math.max(0, ...silos.map((s) => s.has[r.item] ?? 0)), brings = r.smallest_load ? Math.min(load, Math.max(most, r.smallest_load)) : load;
  const takes = hubSlots({ [r.item]: brings }, totals(p.items), { [r.item]: { stack } });
  if (takes > p.free) out.push(`the hub has ${p.free} free slots and a rocket of ${r.item} needs ${takes} (${brings})${brings === load ? ', also with a smallest_load' : ''}: nothing comes until they are free (orbital_drop, or let the pad on the other planet take it)`);
  if (!silos.length) return [...out, `you have no rocket silo on ${r.from}`];
  const each = silos.map((s) => lacks(s, r, load, shareTon(p, s, r.from))), fewest = Math.min(...each.map((x) => x.length));
  return [...out, ...each.find((x) => x.length === fewest)!];
}
/** Why the item a stop waits for does not come to the hub over the planet; '' when it comes or was never requested from there. */
export function whyWaits(p: Ship, item: string): string {
  const r = requestsOf(p).find((x) => x.item === item && x.from === p.over), open = r ? obstacles(p, r) : [];
  if (!r || !open.length) return '';
  return `the ${item} does not come: ${(p.silos[r.from] ?? []).some(idle) ? `a finished rocket stands on ${r.from} and fills no request; ` : ''}${open.join('; ')}`;
}
/** Slots the hub may come to: a rocket always brings a full ton, so up to a load less one comes on top of a request; other goods stay as they are. */
export function mostSlots(p: Ship): number {
  const all = requestsOf(p).filter((r) => r.count && p.loads[r.item]), stacks = (r: ShownRequest, n: number) => Math.ceil(n / p.loads[r.item].stack);
  return p.size - p.free + all.reduce((n, r) => n - stacks(r, r.in_hub) + stacks(r, Math.max(r.in_hub, r.count + p.loads[r.item].load - 1)), 0);
}

/** The answer's facts from the open window. */
function tell(res: ShipResult, p: Ship, item?: string): void {
  const all = res.requests = requestsOf(p);
  res.platform = p.platform;
  res.hub = totals(p.items);
  res.hub_slots = { free: p.free, of: p.size };
  res.silos = Object.entries(p.silos).flatMap(([planet, l]) => l.map((s) => ({ planet, x: s.x, y: s.y, automatic: s.box, robots: s.robots, rocket: rocketOf(s) })));
  const asked = all.map((r) => `${r.count} ${r.item} from ${r.from} (${r.in_hub} in the hub, ${r.on_the_way} on the way${r.smallest_load ? `, smallest load ${r.smallest_load}` : ''}${r.off ? ', switched off' : ''})`).join(', ') || 'nothing';
  res.line = `the hub of ${p.platform} ${p.over ? `over ${p.over}` : 'under way'} requests ${asked}; ${p.free} of ${p.size} slots free`;
  const open = [...new Set(all.filter((r) => !item || r.item === item).flatMap((r) => obstacles(p, r)))], notes: string[] = [];
  if (open.length) res.next = open.join('; '); else delete res.next;
  const away = [...new Set(all.filter((r) => r.from !== ANY && r.from !== p.over && r.in_hub < r.count).map((r) => r.from))];
  if (away.length) notes.push(`rockets start only while ${p.platform} stands over ${away.join(' or ')}`);
  const most = all.some((r) => r.count) ? mostSlots(p) : 0;
  if (most > p.size) notes.push(`each rocket brings a full ton, so with what else is in the hub these requests can take ${most} slots and it has ${p.size}: a stop that waits for their counts may then wait for ever, and no slot is left for firearm-magazine, so the guns run dry. Ask for less, or free slots`);
  else if (most > p.size - MAGAZINE_SLOTS) notes.push(`each rocket brings a full ton, so with what else is in the hub these requests can take ${most} of ${p.size} slots and leave ${p.size - most}: keep ${MAGAZINE_SLOTS} free for firearm-magazine, a full hub makes none and the guns run dry. Ask for less, or free slots`);
  const built = Object.entries(p.construction).filter(([, k]) => k > 0);
  if (built.length) notes.push(`the hub also requests for ghosts and repairs ${built.map(([n, k]) => `${k} ${n}`).join(', ')}: a stop that waits "until requests_satisfied" waits for these too, so wait for item and count`);
  if (notes.length) res.note = notes.join('. '); else delete res.note;
}

export async function shipRequest(h: ShipHands, o: ShipOptions): Promise<ShipResult> {
  const res: ShipResult = { ok: false };
  const item = (o.item ?? '').trim(), count = o.count ?? 0, from = (o.from ?? '').trim().toLowerCase();
  let least = o.least || undefined;
  const remote = platformView(h, res);
  /** The platform asked for. A late click on another row can turn the view: another one's hub is neither read out nor changed. */
  let mine = '', mended = '';
  /** The platform stands over a planet. */
  let standing = false;
  const read = async (): Promise<Ship | null> => {
    const p = await readShip(h);
    if (p && p.platform !== mine) remote.refuse(`the hub window that opened is of ${p.platform}, not of ${mine}: changed nothing there. Next: call again`);
    return p;
  };

  /** Chooses the planet, and the smallest load, in the open selection window. */
  const fill = (cell: number, cells: number) => async (p: RequestPicker, was?: Slot): Promise<void> => {
    const w = p.orbital ?? refuse('the selection window of the hub has no planet button: chose nothing. Next: tell a person');
    if (was?.from !== from) {
      await h.click(centre(w.planet));
      const got = (await h.until(async () => { const t = await readTree(h.bridge, h.window.pxPerPt); return t && originCells(t); }, (x) => x?.length === cells, 1500, 80)).value;
      if (got?.length !== cells) refuse(`the list of planets shows ${got?.length ?? 'no'} places, not the ${cells} expected: chose nothing. Next: tell a person`);
      await h.click(centre(got![cell]));
      // A click on the planet that is chosen already (a new request starts with nauvis) does nothing: the list stays open, and the next click
      // would only close it. Another planet closes it within a frame or two (10 ms measured).
      const list = async () => { const t = await readTree(h.bridge, h.window.pxPerPt); return t ? originList(t) : undefined; };
      const gone = (l: Awaited<ReturnType<typeof list>>): boolean => l === null;
      const left = await h.until(list, gone, 700, 60);
      if (!left.held) {
        await h.click(centre(left.value?.close ?? refuse('the list of planets stays open and shows no cross: chose nothing. Next: call again')));
        if (!(await h.until(list, gone, 1500, 60)).held) refuse('the list of planets did not close: chose nothing. Next: call again');
      }
    }
    if (was?.least === least) return;
    if (!was?.least !== !least) { await h.click(centre(w.box)); await wait(120); }
    if (!least) return;
    await h.click(centre(w.least), MOUSE.right); // empties the field
    await wait(100);
    await h.click(centre(w.least));
    await wait(100);
    await h.type(String(least));
    await wait(100);
  };

  const run = async (): Promise<void> => {
    await remote.guard();
    const { hub, surface, platform } = await remote.enter(o.platform);
    mine = platform.name;
    standing = platform.location !== null;    const origins = item && count ? await readOrigins(h) : [], cell = origins.findIndex((x) => x.n === from && x.planet);
    if (item && count && cell < 0) remote.refuse(`${from ? `${from} is no planet` : 'name the planet the item comes from'}: ${origins.filter((x) => x.planet).map((x) => x.n).join(', ')}; nothing was changed`);
    const point = await remote.pointOf(hub);
    if ((await remote.screen()).surface !== surface) remote.refuse(`the remote view turned to another platform before the hub of ${mine} was clicked: clicked nothing. Next: call again`);
    await h.click(point);
    const open = await remote.until(read, (x) => x !== null, 2000);
    if (!open.held) remote.refuse('the hub window did not open. Next: call again');
    mended = await mendGroups(h, remote.tree);
    const before = findRequest(open.value!, item)?.slot;
    // A hub has one request of an item: another planet takes it from the first, and there the pad may then take the item off the ship.
    if (count && before?.from && before.from !== from && !o.move) {
      const call = JSON.stringify({ platform: mine, item, count, from, smallest_load: o.least ?? 0, move: true });
      remote.refuse(`${mine}'s hub already requests ${before.min} ${item} from ${before.from}, and a hub keeps one request per item: asking from ${from} moves it, so the ship no longer keeps ${item} at ${before.from} and the landing pad there may take it. Nothing was changed. To move it anyway: ship_request ${call}`);
    }
    const kind = item && count ? await readKind(h, item) : {}, load = open.value!.loads[item]?.load ?? (kind.weight ? Math.floor((kind.lift! + 0.5) / kind.weight) : 0);
    if (least && load && least > load) remote.refuse(`smallest_load ${least} is more than the ${load} ${item} a rocket lifts; nothing was changed`);
    const chosen = !least && count > 0 && load > 0;
    if (chosen) least = leastFor(count, load) || undefined;
    await editRequest<Ship>(h as unknown as RequestHands, {
      noun: 'hub', name: 'space-platform-hub', at: hub as Pos, item, count,
      read, tell,
      settled: (p) => { const r = requestsOf(p).find((x) => x.item === item && x.from === from); return !r || r.on_the_way > 0 || r.in_hub >= r.count; },
      hub: {
        // The window takes an item once: for another planet its request is changed. Taking away means the one of the planet named.
        mine: (s) => count > 0 || !from || s.from === from,
        right: (s) => !count || (s.from === from && (s.least ?? 0) === (least ?? 0)),
        fill: fill(cell, origins.length),
      },
    }, res);
    if (res.ok && chosen) res.note = [least ? `smallest load ${least} chosen, so that the last ones come too: a rocket starts with ${least} or more and takes what the chests hold, up to ${load}`
      : `no smallest load set, ${count} are ${load < 2 ? 'full loads' : `too few for a rocket of their own (${load} fill it)`}: they come with other requests that fill it, or when the chests hold ${load}. To send them alone give smallest_load`, res.note].filter(Boolean).join('. ');
    if (res.ok && count && standing) {
      try {
        const pad = await readPadAsks(h);
        if (pad?.items.includes(item)) res.note = [`the landing pad on ${pad.planet} requests ${item} too: it would take it from the hub when the ship stands there`, res.note].filter(Boolean).join('. ');
      } catch (e) { res.note = [`what the landing pad below requests could not be read (${(e as Error).message})`, res.note].filter(Boolean).join('. '); }
    }
    if (res.ok && count && before && before.from !== from) res.note = [`it came from ${before.from ?? ANY} before: a hub has one request of an item`, res.note].filter(Boolean).join('. ');
  };
  await remote.run(run, SHIP_REQUEST_SECONDS);
  if (standing && res.hub_slots?.free === 0) res.note = [`the hub of ${res.platform} is full: the request loads as room frees up`, res.note].filter(Boolean).join('. ');
  if (mended) res.note = [mended, res.note].filter(Boolean).join('. ');
  const key = [h.name, res.platform, item].join('|'), again = /Next: call again$/;
  if (res.ok) failures.delete(key);
  else if (count && !res.interrupted && again.test(res.reason ?? '')) {
    const n = (failures.get(key) ?? 0) + 1;
    failures.set(key, n);
    if (n > 1) res.reason = res.reason!.replace(again, `This failed ${n} times in a row. Next: by hand: silo_auto at the silo with on "false", launch_rocket to ${res.platform} with this cargo, then silo_auto with on "true"`);
  }
  return res;
}
