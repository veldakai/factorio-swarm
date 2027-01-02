// Repairs damaged things with repair packs as a player does: the pack in the hand, the left mouse button held on the entity
// until its health bar is gone. Turrets first, the worst first. What is damaged is read from the health bars on the screen
// (and from an earlier look kept in Memory). Stops at once on an attack and leaves the hand empty.
import type { Player } from '../player.ts';
import type { Memory } from '../memory.ts';
import { MOUSE } from '../keys.ts';
import { cleanup, Cancelled } from '../cancel.ts';
import { alertsNear, readCombat, type Combat } from '../combat.ts';
import { viewRect } from '../looks.ts';
import { query, type Box, type Pos } from '../senses.ts';

export const REPAIR = { name: 'repair_area', version: 1 } as const;
export const PACK = 'repair-pack';
/** Health one repair pack restores (its durability). */
export const PACK_HEALTH = 300;
export const MAX_PACKS = 20;
export const MAX_RADIUS = 40;
/** Damaged things read from one screen; one more is asked for, to tell that there are more. */
export const MAX_DAMAGED = 100;
/** What one repair pack is crafted from, this many of each. */
export const PACK_PARTS = ['iron-gear-wheel', 'electronic-circuit'];
export const PART_COUNT = 2;
export const DEFAULT_SECONDS = 120;
/** A moving enemy this near is an attack. */
export const ATTACK_TILES = 20;
/** An alert of damage this fresh is an attack (game ticks). */
export const ALERT_TICKS = 3600;
/** While it repairs only a hit this near the area and this fresh stops it: the game lists a hit for 10 s and a loss for 30 s, and the round after a fight begins before that. */
export const HIT_TILES = 60, HIT_TICKS = 300;
/** Health that does not rise for this long, with the button held, ends the hold. */
const STALL_MS = 2000;
const HOLD_MS = 30_000;
const CRAFT_MS = 30_000;

export type Damaged = { name: string; type: string; position: Pos; health: number; max: number };
export type RepairHands = Pick<Player, 'self' | 'craft' | 'pickItem' | 'clearCursor' | 'closeGui' | 'walkTo' | 'standForClick' | 'select' | 'aim' | 'moveMouse'> & {
  /** The own things on screen whose health bar shows. */
  damaged(): Promise<Damaged[]>;
  /** Whether the entity still stands (a health bar gone because it was destroyed is no repair). */
  stands(e: Damaged): Promise<boolean>;
  combat(): Promise<Combat>;
  /** Whether the main inventory could take a repair pack (the inventory screen shows free slots). */
  room(): Promise<boolean>;
  /** The left button down and up. */
  button(down: boolean): Promise<void>;
};

const DAMAGED = `local P = game.get_player(A.player)
local b = A.box
local out = {}
for _, e in ipairs(P.surface.find_entities_filtered{area = {{b.left_top.x, b.left_top.y}, {b.right_bottom.x, b.right_bottom.y}}, force = P.force}) do
  if #out <= ${MAX_DAMAGED} and e.type ~= 'character' and e.health and e.max_health and e.health < e.max_health then
    out[#out+1] = {name = e.name, type = e.type, position = e.position, health = e.health, max = e.max_health}
  end
end
return #out > 0 and helpers.table_to_json(out) or '[]'`;

export async function readDamaged(p: Player, box: Box): Promise<Damaged[]> {
  const r = await query(p.bridge, DAMAGED, { player: p.name, box });
  return Array.isArray(r) ? r : [];
}

// Slots are read one by one: can_insert{name = 'repair-pack'} desyncs the client (measured, 2.1.25).
// The hand's reserved slot looks empty and is not; a slot filtered for another item takes no pack.
const ROOM = `local P = game.get_player(A.player)
local inv = P.get_main_inventory()
if not inv then return 'false' end
local hand = P.hand_location
for i = 1, #inv do
  local f = inv.get_filter(i)
  if not inv[i].valid_for_read and not (hand and hand.inventory == inv.index and hand.slot == i) and (not f or (f.name or f) == '${PACK}') then return 'true' end
end
return 'false'`;

export async function readRoom(p: Player): Promise<boolean> {
  return (await query(p.bridge, ROOM, { player: p.name })) === true;
}

/** Packs that mend these, at least 1 and at most MAX_PACKS. */
export const packsNeeded = (list: Damaged[]) => Math.min(MAX_PACKS, Math.max(1, Math.ceil(list.reduce((n, x) => n + x.max - x.health, 0) / PACK_HEALTH)));

export const FULL_BAG = 'the bag has no free slot for a repair pack: put something into a chest, then call again';

/** Why the duty must not craft n packs: it takes parts only when twice as many are in the bag (builds share them). */
export function shortReserve(inventory: { name: string; count: number }[], n: number): string | undefined {
  const want = 2 * PART_COUNT * n;
  const short = PACK_PARTS.filter((p) => inventory.reduce((s, i) => s + (i.name === p ? i.count : 0), 0) < want);
  return short.length ? `crafting ${n} repair pack${n === 1 ? '' : 's'} on the side needs ${want} ${short.join(' and ')} in the bag (half is kept for builds)` : undefined;
}

export function repairHandsOf(p: Player): RepairHands {
  return {
    self: () => p.self(), craft: (r, n) => p.craft(r, n), pickItem: (i) => p.pickItem(i), clearCursor: () => p.clearCursor(), closeGui: () => p.closeGui(),
    walkTo: (t, tol, ms) => p.walkTo(t, tol, ms), standForClick: (t, r, w) => p.standForClick(t, r, w), select: (e) => p.select(e),
    aim: (at, screen, meant) => p.aim(at, screen, meant), moveMouse: (s) => p.moveMouse(s),
    damaged: async () => readDamaged(p, viewRect(p, await p.view())),
    room: () => readRoom(p),
    stands: async (e) => (await p.nearby(0.2, { center: e.position, names: [e.name], limit: 1 })).length > 0,
    combat: () => readCombat(p.bridge, p.name),
    button: async (down) => {
      if (down) { await p.call({ op: 'mouse_button', button: MOUSE.left, down }); return; }
      await cleanup(async () => { await p.call({ op: 'mouse_button', button: MOUSE.left, down }); });
    },
  };
}

/** Why the agent must not stand and repair now: a moving enemy near, or a fresh alert of damage near it or near a place it is to work at. */
export function underAttack(c: Combat, places: Pos[] = [], tick = c.tick): string | undefined {
  const e = c.enemies.find((x) => x.kind !== 'turret' && x.kind !== 'unit-spawner' && x.distance <= ATTACK_TILES);
  if (e) return `attack: ${e.name} ${Math.round(e.distance)} tiles away`;
  const a = alertsNear(c, places).find((x) => x.type !== 'turret_fire' && tick - x.tick <= ALERT_TICKS);
  return a ? `attack: a ${a.name} at ${Math.round(a.x)}, ${Math.round(a.y)} was hit a moment ago` : undefined;
}

const CLASS = ['ammo-turret', 'electric-turret', 'fluid-turret', 'transport-belt', 'underground-belt', 'splitter', 'inserter', 'mining-drill', 'electric-pole'];
const rank = (d: Damaged) => { const i = CLASS.indexOf(d.type); return i < 0 ? CLASS.length : i < 3 ? 0 : i < 6 ? 1 : i - 4; };
/** Turrets first, then belts, inserters, drills, poles, the rest; the worst of each first. */
export const byNeed = (a: Damaged, b: Damaged) => rank(a) - rank(b) || a.health / a.max - b.health / b.max;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const key = (d: { position: Pos }) => `${d.position.x},${d.position.y}`;
const row = (d: Damaged) => ({ name: d.name, x: d.position.x, y: d.position.y, health: Math.round(d.health), max: d.max });

export type RepairOptions = {
  x: number; y: number; radius: number;
  signal?: AbortSignal;
  maxSeconds?: number;
  /** Craft packs only from parts to spare (see shortReserve): for the duty, which nobody asked. */
  keepReserve?: boolean;
  /** Takes the job of one entity (false: a teammate is on it). */
  claim?: (d: Damaged) => Promise<boolean>;
  /** Keeps what was left damaged for a later call. */
  memory?: Memory;
  tick?: number;
};
export type RepairResult = {
  ok: boolean; reason?: string; repaired: ReturnType<typeof row>[]; still_damaged: ReturnType<typeof row>[]; missing?: string;
  packs_used: number; seconds: number; skipped?: string[];
};

export async function repairArea(h: RepairHands, o: RepairOptions): Promise<RepairResult> {
  const t0 = Date.now(), end = t0 + (o.maxSeconds ?? DEFAULT_SECONDS) * 1000;
  const centre = { x: o.x, y: o.y }, radius = Math.min(Math.max(o.radius, 1), MAX_RADIUS);
  const repaired: ReturnType<typeof row>[] = [], left = new Map<string, Damaged>(), done = new Set<string>(), skipped: string[] = [], failed: Damaged[] = [];
  let had = 0, crafted = 0, missing: string | undefined, reason: string | undefined, seenPacks = false, capped = false, notThere: string | undefined;
  const packs = async () => { const s = await h.self(); return s.inventory.reduce((n, i) => n + (i.name === PACK ? i.count : 0), 0) + (s.cursor?.name === PACK ? s.cursor.count : 0); };
  const inArea = (d: { position: Pos }) => dist(d.position, centre) <= radius;
  const stop = async (): Promise<string | undefined> => (o.signal?.aborted ? `stopped: ${String(o.signal.reason)}` : Date.now() > end ? 'time is over' : attacked(await h.combat()));
  const attacked = (c: Combat) => underAttack({ ...c, alerts: c.alerts.filter((a) => c.tick - a.tick <= HIT_TICKS && dist(a, centre) <= HIT_TILES) }, [centre]);
  const scan = async () => {
    const seen = await h.damaged();
    capped = seen.length > MAX_DAMAGED;
    const list = seen.filter(inArea);
    for (const d of list) if (!done.has(key(d))) left.set(key(d), d);
    return list;
  };
  const remembered = (): Damaged[] => (o.memory?.keys('damaged') ?? []).flatMap((k) => { const v = o.memory!.recall<Damaged>('damaged', k, { tick: o.tick ?? 0, wall: 0 })?.value; return v && inArea(v) ? [v] : []; });

  /** Holds the button on one entity until it is whole. Returns why not, or undefined. */
  const hold = async (d: Damaged): Promise<string | undefined> => {
    const sel = await h.select(d);
    if (!sel.ok) return sel.reason;
    const aimed = await h.aim(sel.at, sel.screen, { entity: d });
    if (!aimed.ok) return aimed.reason;
    await h.moveMouse(aimed.screen);
    await h.button(true);
    try {
      let health = d.health, rose = Date.now();
      for (const stopAt = Date.now() + HOLD_MS; Date.now() < stopAt;) {
        await new Promise((r) => setTimeout(r, 100));
        const why = await stop();
        if (why) { reason = why; return why; }
        const now = (await h.damaged()).find((x) => key(x) === key(d) && x.name === d.name);
        if (!now) return (await h.stands(d)) ? undefined : 'destroyed';
        left.set(key(d), now);
        if (now.health > health) { health = now.health; rose = Date.now(); }
        else if (Date.now() - rose > STALL_MS) return (await h.self()).cursor?.name === PACK ? 'its health does not rise' : 'the pack is used up';
      }
      return 'still damaged after a long hold';
    } finally {
      await h.button(false);
    }
  };

  try {
    const me = await h.self();
    if (!me.reach) return { ok: false, reason: 'no character (dead or in remote view)', repaired, still_damaged: [], packs_used: 0, seconds: 0 };
    reason = await stop();
    if (!reason) {
      if (me.opened !== 'none') await h.closeGui();
      if (dist(me.position, centre) > radius) {
        const w = await h.walkTo(centre, Math.max(2, radius - 2), 30_000);
        if (!w.ok && dist((await h.self()).position, centre) > radius) notThere = w.reason;
      }
      await scan();
      for (const d of remembered()) if (!left.has(key(d))) left.set(key(d), d);
      had = await packs();
    }
    const tried = new Map<string, number>();
    while (!reason && left.size) {
      reason = await stop();
      if (reason) break;
      let d = [...left.values()].sort(byNeed)[0]!;
      const have = await packs();
      if (!have) {
        const need = packsNeeded([...left.values()]);
        // Crafting into a full bag takes the parts and no pack ever appears.
        if (!(await h.room())) { reason = `no repair pack, and ${FULL_BAG}`; break; }
        const spare = o.keepReserve ? shortReserve((await h.self()).inventory, need) : undefined;
        if (spare) { missing = spare; reason = 'no repair pack and no parts to spare for one'; break; }
        let c = await h.craft(PACK, need);
        if (!c.ok && need > 1) c = await h.craft(PACK, 1);
        if (!c.ok) { missing = c.reason; reason = 'no repair pack and none can be crafted'; break; }
        for (const until = Date.now() + CRAFT_MS; !(await packs()) && Date.now() < until && !o.signal?.aborted;) await new Promise((r) => setTimeout(r, 200));
        const got = await packs();
        if (!got) { reason = 'the repair pack is not crafted yet'; break; }
        crafted += c.queued;
        seenPacks = true;
      }
      if (o.claim && !(await o.claim(d))) { skipped.push(`${d.name} at ${d.position.x}, ${d.position.y}: a teammate is on it`); done.add(key(d)); left.delete(key(d)); continue; }
      const near = await h.standForClick(d.position, me.reach.reach, true);
      if (!near.ok) { skipped.push(`${d.name} at ${d.position.x}, ${d.position.y}: ${near.reason}`); failed.push(d); done.add(key(d)); left.delete(key(d)); continue; }
      const seen = (await scan()).find((x) => key(x) === key(d));
      if (!seen) { done.add(key(d)); left.delete(key(d)); o.memory?.forget('damaged', key(d)); continue; } // whole or gone by now
      d = seen;
      const p = await h.pickItem(PACK);
      if (!p.ok) { reason = `could not take the repair pack in the hand: ${p.reason}`; break; }
      const shut = await h.closeGui(); // the pack was taken from the character window, which covers the world
      if (!shut.ok) { reason = shut.reason; break; }
      const why = await hold(d);
      if (reason) break;
      if (!why) { repaired.push(row({ ...d, health: d.max })); done.add(key(d)); left.delete(key(d)); o.memory?.forget('damaged', key(d)); continue; }
      tried.set(key(d), (tried.get(key(d)) ?? 0) + 1);
      if (why === 'the pack is used up' && tried.get(key(d))! <= 3) continue; // the next pack
      skipped.push(`${d.name} at ${d.position.x}, ${d.position.y}: ${why}`);
      if (why !== 'destroyed') failed.push(left.get(key(d))!); // reported, not tried again
      done.add(key(d)); left.delete(key(d));
    }
  } catch (e) {
    reason ??= e instanceof Cancelled ? e.message : `repair failed: ${e instanceof Error ? e.message : String(e)}`;
  }
  let used = 0;
  try {
    if (had || seenPacks) used = Math.max(0, had + crafted - (await packs()));
    if ((await h.self()).cursor) await cleanup(async () => { await h.clearCursor(); });
  } catch { /* dead, or the screen cannot be read: the button is up already */ }
  const still = [...left.values(), ...failed].sort(byNeed);
  if (notThere) reason ??= `could not get there: ${notThere}`;
  if (capped) reason ??= `only ${MAX_DAMAGED} damaged things on screen are read at once: call again for the rest`;
  if (o.memory) for (const d of still) o.memory.remember('damaged', key(d), d, { tick: o.tick ?? 0, wall: 0 });
  return {
    ok: !reason && !still.length, ...(reason ? { reason } : still.length ? { reason: 'some are still damaged' } : {}),
    repaired, still_damaged: still.map(row), ...(missing ? { missing } : {}), packs_used: used, seconds: Math.round((Date.now() - t0) / 100) / 10,
    ...(skipped.length ? { skipped } : {}),
  };
}
