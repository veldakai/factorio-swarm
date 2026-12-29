// orbital_drop: from the ground, in remote view, open a space platform's hub and move items from it into its orbital drop slots; the
// game sends a cargo pod down to the planet the platform orbits. Only mouse and keyboard; every move is verified by reading the
// open hub window. However a call ends, it leaves the remote view. Measured on 2.1.28 (docs/routines.md, orbital_drop).
import * as senses from '../senses.ts';
import { centre, hubSlots, HUB_COLUMNS } from '../layout.ts';
import { platformView, wait, type ViewHands, type ViewResult } from './platform-view.ts';
import type { Player } from '../player.ts';
import type { Pos } from '../senses.ts';

export const ORBITAL_DROP = { name: 'orbital_drop', version: 2 } as const;
/** What a call may take, and when it stops moving more by itself: the last pod still has to leave and the view to be closed. */
export const DROP_SECONDS = 60;
const MOVING_MS = 35_000;
/** A pod leaves when the drop slots are full or about 2 s after the last item, and is down about 20 s later. */
const POD_MS = 12_000;
export const LANDING_SECONDS = 20;
/** Clicks in a row that move nothing before the call gives up. */
const MISSES = 3;
const POD = 'cargo-pod-container', PAD = 'cargo-landing-pad';

export type Stack = { slot: number; name: string; count: number };
/** The open hub window: its inventory and its drop slots. free: empty slots. */
export type Hub = { size: number; free: number; stacks: Stack[]; dropSize: number; drop: Stack[] };
/** Where a pod from this planet's orbit comes down: a landing pad of the own side, else near the spawn point. */
export type Landing = { pads: Pos[]; spawn: Pos | null; /** What the windows of those pads show; a pad that could not be read is not in it. */ stores?: PadStore[] };
/** slots: how many slots the item holds; room: how many more of it fit into its part-filled ones. */
export type PadStore = Pos & { size: number; free: number; items: { name: string; slots: number; count: number; room: number }[] };

export type DropHands = ViewHands & Pick<Player, 'wheel'>;
export type DropOptions = { platform?: string; item?: string; count?: number; dryRun?: boolean };
export type DropResult = ViewResult & {
  line?: string;
  /** What went into the drop slots in this call. */
  sent?: Record<string, number>;
  hub?: Record<string, number>; hub_slots?: { free: number; of: number }; drop_slots?: Record<string, number>;
  planet?: string; landing_pad?: Pos; /** Without a landing pad: the spawn point the pods come down near. */ pods_near?: Pos; note?: string; /** The landing pad has no free slot, or one does not hold up yet. */ warning?: string;
};

const HUB = `local P = game.get_player(A.player)
local h = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not h or not h.valid or h.type ~= 'space-platform-hub' or h.force ~= P.force then return '{}' end
local function stacks(iv)
  local o = {}
  for i = 1, #iv do local s = iv[i] if s.valid_for_read then o[#o+1] = {slot = i, name = s.name, count = s.count} end end
  return o
end
local m, d = h.get_inventory(defines.inventory.hub_main), h.get_inventory(defines.inventory.hub_trash)
return helpers.table_to_json{size = #m, free = m.count_empty_stacks(), stacks = stacks(m), dropSize = #d, drop = stacks(d)}`;
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
/** The hub window as it is open now; null when no hub is open. */
export async function readHub(h: Pick<Player, 'bridge' | 'name'>): Promise<Hub | null> {
  const r = await senses.query(h.bridge, HUB, { player: h.name });
  return r.size ? { size: r.size, free: r.free, stacks: list(r.stacks), dropSize: r.dropSize, drop: list(r.drop) } : null;
}

/** The own side's landing pads on a planet (own buildings stay on the player's map) and its spawn point. */
const LANDING = `local P = game.get_player(A.player)
local q = game.planets[A.planet]
local s = q and q.surface
if not s then return '{}' end
local pads, stores = {}, {}
for _, e in ipairs(s.find_entities_filtered{type = 'cargo-landing-pad', force = P.force}) do
  pads[#pads+1] = e.position
  -- A pad whose store cannot be read is left out of stores: the drop goes on and nothing is said about its room.
  local ok, store = pcall(function()
    local iv = e.get_inventory(defines.inventory.cargo_landing_pad_main)
    if not iv then return nil end
    local by, items = {}, {}
    for i = 1, #iv do
      local k = iv[i]
      if k.valid_for_read then
        local x = by[k.name]
        if not x then x = {name = k.name, slots = 0, count = 0, room = 0} by[k.name] = x items[#items+1] = x end
        x.slots, x.count, x.room = x.slots + 1, x.count + k.count, x.room + prototypes.item[k.name].stack_size - k.count
      end
    end
    return {x = e.position.x, y = e.position.y, size = #iv, free = iv.count_empty_stacks(false, false), items = items}
  end)
  if ok then stores[#stores+1] = store end
end
return helpers.table_to_json{pads = pads, stores = stores, spawn = P.force.get_spawn_position(s)}`;
export async function readLanding(h: Pick<Player, 'bridge' | 'name'>, planet: string): Promise<Landing> {
  const r = await senses.query(h.bridge, LANDING, { player: h.name, planet });
  return { pads: list(r.pads), spawn: r.spawn ?? null, stores: list<PadStore>(r.stores).map((p) => ({ ...p, items: list(p.items) })) };
}

export const totals = (stacks: { name: string; count: number }[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const s of stacks) out[s.name] = (out[s.name] ?? 0) + s.count;
  return out;
};
const words = (c: Record<string, number>, max = 12): string => {
  const all = Object.entries(c).sort((a, b) => b[1] - a[1]);
  return all.slice(0, max).map(([n, k]) => `${k} ${n}`).join(', ') + (all.length > max ? ` and ${all.length - max} more kinds` : '') || 'nothing';
};

/**
 * The next stack to click. all: with Control, which moves every stack of the item that fits into the drop slots; else with Shift, one
 * stack. A drop moves whole stacks (halves are not taken in remote view), so the last one may be more than what is left.
 */
export function nextClick(stacks: Stack[], left: number): { slot: number; all: boolean } | null {
  if (!stacks.length || left <= 0) return null;
  // The middle one: the hub sorts itself while things arrive, and its neighbours hold the same item.
  if (stacks.reduce((n, s) => n + s.count, 0) <= left) return { slot: stacks[Math.floor(stacks.length / 2)].slot, all: true };
  const fits = stacks.filter((s) => s.count <= left), most = Math.max(...fits.map((s) => s.count)), least = Math.min(...stacks.map((s) => s.count));
  const same = stacks.filter((s) => s.count === (fits.length ? most : least));
  return { slot: same[Math.floor(same.length / 2)].slot, all: false };
}

const at = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
/** Where the pods come down, in plain words. */
export function landing(planet: string, l: Landing): string {
  if (l.pads.length) return `the cargo landing pad on ${planet} at ${l.pads.map(at).join(' or ')}`;
  return `a place near the spawn point of ${planet}${l.spawn ? ` (${at(l.spawn)})` : ''}, as you have no cargo landing pad there`;
}
/** The hub lacks the item: a platform sends down by itself what a landing pad requests, so it may be there already. */
export const mayBeDown = (item: string, l: Landing): string => (item && l.pads.length
  ? `${item} may be in the ${PAD} at ${at(l.pads[0])} already: a ship sends down by itself what the pad requests (pad_request with an empty item shows what the pad holds)` : '');
/** Said when every landing pad there was read and none has a free slot, else ''. */
export function fullPad(planet: string, l: Landing): string {
  const s = l.stores ?? [];
  if (!s.length || s.length !== l.pads.length || s.some((p) => p.free !== 0)) return '';
  return s.map((p) => {
    const most = [...p.items].sort((a, b) => b.slots - a.slots).slice(0, 3).map((x) => `${x.count} ${x.name} in ${x.slots} slots`).join(', ');
    return `the ${PAD} on ${planet} at ${at(p)} has 0 of ${p.size} slots free${most ? `, most of them hold ${most}` : ''}`;
  }).join('; ');
}
/** A full pad still takes more of an item whose stack is not full. */
const roomFor = (l: Landing, item: string): boolean => (l.stores ?? []).some((p) => p.items.some((x) => x.name === item && x.room > 0));
const EMPTY_PAD = 'let requester chests or a hand take them out of the pad, then call again';
const LEFT_BEHIND = 'a ship that leaves takes them along';
const CHUNKS = 'each asteroid chunk takes a whole slot of the landing pad and nothing on the planet uses them: let them be crushed or thrown overboard on the platform instead';
/** How to get at what came down. */
export const pickUp = (planet: string, l: Landing): string => (l.pads.length
  ? `take_from the ${PAD} at ${at(l.pads[0])}`
  : `on ${planet}, walk_to ${l.spawn ? at(l.spawn) : 'the spawn point'}, look_around for ${POD} and take_from it; it waits there until it is emptied`);

export async function orbitalDrop(h: DropHands, o: DropOptions): Promise<DropResult> {
  const res: DropResult = { ok: false };
  const remote = platformView(h, res);
  const { refuse, tree, guard, until, pointOf } = remote;
  const sent: Record<string, number> = {};
  const hub = async (): Promise<Hub> => (await readHub(h)) ?? refuse('the hub window closed during the call. Next: call again');
  const ofItem = (s: Stack[], item: string) => s.filter((x) => x.name === item);
  const count = (s: Stack[], item: string) => totals(ofItem(s, item))[item] ?? 0;
  const show = (b: Hub) => { res.hub = totals(b.stacks); res.hub_slots = { free: b.free, of: b.size }; res.drop_slots = totals(b.drop); };

  /** The point of a hub slot, scrolled into sight when the hub has more slots than its window shows. */
  const slotPoint = async (slot: number, b: Hub): Promise<{ at: Pos; moved: boolean }> => {
    for (let i = 0; i < 10; i++) {
      const t = await tree(), s = t && hubSlots(t, b.size);
      if (!s) return refuse('the slots of the hub window were not found on screen: clicked nothing. Next: call again; when it stays so, tell a person');
      const w = s.get(slot);
      if (w?.shown) return { at: centre(w.rect), moved: i > 0 };
      const seen = [...s].filter(([, x]) => x.shown).map(([n]) => n);
      if (!seen.length) break;
      const first = Math.min(...seen), last = Math.max(...seen), rows = Math.max(1, Math.ceil(Math.abs(slot - (slot < first ? first : last)) / HUB_COLUMNS));
      await h.moveMouse(centre(s.get(first)!.rect));
      await h.wheel(slot < first ? rows : -rows); // one notch is one row
      await wait(120);
    }
    return refuse('the slot could not be scrolled into sight in the hub window. Next: call again; when it stays so, tell a person');
  };
  const modClick = (p: Pos, key: 'Left Ctrl' | 'Left Shift') => h.seq([
    { op: 'mouse_move', x: p.x, y: p.y }, { op: 'wait', ms: 40 }, { op: 'key', key, down: true }, { op: 'wait', ms: 40 },
    { op: 'mouse_button', button: 1, down: true }, { op: 'wait', ms: 40 }, { op: 'mouse_button', button: 1, down: false }, { op: 'wait', ms: 40 },
    { op: 'key', key, down: false },
  ]);

  const run = async (): Promise<void> => {
    await guard();
    const item = (o.item ?? '').trim();
    const { hub: middle, platform } = await remote.enter(o.platform);
    if (!platform.location) refuse(`${platform.name} is travelling: a pod goes down only while the platform stands over a planet. Next: call again when it has arrived`);
    const planet = platform.location!;
    res.planet = planet;
    const land = await readLanding(h, planet);
    if (land.pads.length) res.landing_pad = land.pads[0];
    await h.click(await pointOf(middle));
    if (!(await until(() => readHub(h), (x) => x !== null, 2000)).held) refuse('the hub window did not open. Next: call again');
    let b = await hub();
    show(b);
    const full = fullPad(planet, land), shut = !!full && !roomFor(land, item);
    const has = count(b.stacks, item);
    const warn = (pad: string) => {
      const all = [pad, has && item.endsWith('-asteroid-chunk') ? CHUNKS : ''].filter(Boolean).join('; ');
      if (all) res.warning = all;
    };
    warn(full);
    const state = `hub of ${platform.name} over ${planet}: ${b.free} of ${b.size} slots free, holds ${words(res.hub!)}; drop slots: ${b.drop.length ? words(res.drop_slots!) : 'empty'}${full ? `; ${full}` : ''}`;
    if (o.dryRun) {
      res.line = `${state}. A pod would land in ${landing(planet, land)}`;
      res.next = full && (!item || shut) ? EMPTY_PAD : has ? `call orbital_drop with dry_run false to send ${item} down` : ['call orbital_drop with an item the hub holds and dry_run false', mayBeDown(item, land)].filter(Boolean).join('; ');
      res.ok = true;
      return;
    }
    if (!has) refuse(`${item ? `no ${item} in the ${state}` : `no item named; ${state}`}. Next: ${[mayBeDown(item, land), 'call again with an item the hub holds'].filter(Boolean).join('; or ')}`);
    if (shut) refuse(`nothing went down (clicked nothing): ${state}${b.drop.length ? `; what is in the drop slots has not gone down, ${LEFT_BEHIND}` : ''}. Next: ${EMPTY_PAD}`);

    // Full drop slots that no pod takes stay so for minutes: said before anything is clicked. A pod about to leave gets a moment.
    if (b.drop.length >= b.dropSize && !(await until(hub, (x) => x.drop.length < x.dropSize, POD_MS)).held) {
      refuse(`nothing went down: the drop slots are full and no cargo pod takes them (clicked nothing); ${state}. Next: do other work and call again in about 2 minutes; when they are still full then, tell a person`);
    }

    const asked = o.count && o.count > 0 ? Math.floor(o.count) : Infinity;
    const others = new Set(b.drop.map((s) => s.name));
    const end = Date.now() + MOVING_MS;
    let gone = 0, misses = 0, stuck = '';
    while (gone < asked && Date.now() < end) {
      await guard();
      b = await hub();
      if (!count(b.stacks, item)) break;
      if (b.drop.length >= b.dropSize) { // the pod takes them all at once
        const left = await until(hub, (x) => x.drop.length < x.dropSize, POD_MS);
        if (!left.held) { stuck = 'the drop slots are full and no cargo pod takes them'; break; }
        continue;
      }
      let click = nextClick(ofItem(b.stacks, item), asked - gone)!;
      const spot = await slotPoint(click.slot, b);
      if (spot.moved) { // scrolling took a while: the slots may hold something else now
        b = await hub();
        const again = nextClick(ofItem(b.stacks, item), asked - gone);
        if (!again || again.slot !== click.slot) continue;
        click = again;
      }
      const had = count(b.stacks, item), before = count(b.drop, item);
      await modClick(spot.at, click.all ? 'Left Ctrl' : 'Left Shift');
      // More of the item may arrive in the hub meanwhile, and a pod may empty the slots: either count shows the move.
      const moved = (x: Hub) => Math.max(had - count(x.stacks, item), count(x.drop, item) - before);
      const after = await until(hub, (x) => moved(x) > 0, 1200);
      for (const s of after.value.drop) if (s.name !== item && !others.has(s.name)) res.note = `${s.name} went into the drop slots too: the hub sorted itself during a click`;
      if (!after.held) { if (++misses >= MISSES) { stuck = 'the clicks move nothing into the drop slots'; break; } continue; }
      misses = 0;
      gone += moved(after.value);
      sent[item] = gone;
      res.sent = sent;
      show(after.value); // a stop from here on still tells the hub as it is
    }
    // The last pod waits a moment for more before it leaves.
    const last = gone ? await until(hub, (x) => !count(x.drop, item), POD_MS) : null;
    // A second look that fails keeps what the wait saw: what still hangs in the drop slots does not go down.
    b = !last ? await hub() : await hub().catch(() => { res.note = [res.note, 'the hub could not be read once more at the end'].filter(Boolean).join('; '); return last.value; });
    show(b);
    const left = count(b.stacks, item);
    if (!gone) refuse(`nothing went down: ${stuck || 'the time ran out'}; ${state}. Next: call with dry_run true and look; when it stays so, tell a person`);
    if (asked !== Infinity && gone > asked) res.note = [`${gone} instead of ${asked}: only whole stacks go into the drop slots`, res.note].filter(Boolean).join('; ');
    const waiting = count(b.drop, item);
    if (waiting) {
      let now = '', unread = '';
      try { now = fullPad(planet, await readLanding(h, planet)); } catch { unread = `; the landing place on ${planet} could not be read again`; }
      if (now) warn(now);
      const out = Math.max(0, gone - waiting);
      const fell = out ? `; ${out} ${item} left the slots and land in about ${LANDING_SECONDS} s in ${landing(planet, land)}` : '';
      refuse(`not done: ${gone} ${item} moved into the drop slots of ${platform.name}, but ${waiting} are still in them and no cargo pod has taken them; ${LEFT_BEHIND}${left ? `; the hub still holds ${left} ${item}` : ''}${now ? `; ${now}` : ''}${unread}${fell}. Next: ${now ? EMPTY_PAD : 'do not send the ship off, look again with dry_run true in about a minute'}${out ? `; for what left the slots: ${pickUp(planet, land)}` : ''}`);
    }
    res.line = `${gone} ${item} ${last!.held ? 'went down' : 'left the drop slots late'} from ${platform.name}; the hub has ${b.free} of ${b.size} slots free now${left ? ` and still holds ${left} ${item}` : ''}. It lands in about ${LANDING_SECONDS} s in ${landing(planet, land)}`;
    res.next = pickUp(planet, land);
    if (!land.pads.length && land.spawn) res.pods_near = land.spawn;
    const short = gone < asked && left > 0;
    if (short) res.next = `${stuck ? `${stuck}; ` : ''}call again with the same item for the ${asked === Infinity ? left : Math.min(left, asked - gone)} left; then ${res.next}`;
    else if (gone < asked && asked !== Infinity) res.note = [`the hub held only ${gone} of the ${asked} asked`, res.note].filter(Boolean).join('; ');
    res.ok = true;
  };

  await remote.run(run, DROP_SECONDS);
  // Stopped in the middle: what went into the slots goes down all the same.
  if (!res.ok && sent[(o.item ?? '').trim()] && !res.reason?.startsWith('not done:')) res.reason = `${res.reason} (${words(sent)} went into the drop slots before that and goes down)`;
  return res;
}
