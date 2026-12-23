// Taking defence items out of a chest the way a player does: walk there, open it, right and left click the stacks into the hand
// and put each into the bag (Q). Exactly as many as asked, so that a part of a stock can be left for the others. The bag's free
// space is read slot by slot (can_insert desyncs the client, measured, 2.1.25).
import { query } from '../senses.ts';
import { takesFrom } from '../fed.ts';
import type { Player } from '../player.ts';
import type { Pos } from '../senses.ts';

/** Ammunition of a gun or gun turret, best first. */
export const MAGAZINES = ['uranium-rounds-magazine', 'piercing-rounds-magazine', 'firearm-magazine'];
export const betterAmmo = (a: string, b: string) => MAGAZINES.indexOf(a) >= 0 && MAGAZINES.indexOf(a) < MAGAZINES.indexOf(b);

export type ArmHands = Pick<Player, 'self' | 'walkTo' | 'openEntity' | 'opened' | 'pickFromSlot' | 'clearCursor' | 'closeGui'> & {
  /** How many of the item the main inventory has room for, as the inventory screen shows it. */
  space(item: string): Promise<number>;
  /** Whether an inserter takes from this chest, as one standing beside it sees. */
  emptied?(chest: Chest): Promise<boolean>;
};
export type Chest = { name: string; position: Pos };
/** contents: everything the window showed, less what was taken; absent when the window was never open. */
export type TakeResult = { ok: boolean; reason?: string; taken: number; /** An inserter takes from the chest; absent when it was not seen. */ emptied?: boolean; contents?: { name: string; count: number }[] };
export const WALK_MS = 60_000;
/** What of n may be taken from a chest: all, or a quarter when an inserter empties it, so that what it feeds runs on. gave: taken a short while ago, part of the same quarter. */
export const spare = (n: number, emptied?: boolean, gave = 0) => (emptied ? Math.max(0, Math.floor((n + gave) / 4) - gave) : n);

const SPACE = `local P = game.get_player(A.player)
local inv = P.get_main_inventory()
local p = prototypes.item[A.item]
if not inv or not p then return '0' end
local hand = P.hand_location
local n = 0
for i = 1, #inv do
  local s, f = inv[i], inv.get_filter(i)
  if s.valid_for_read then
    if s.name == A.item then n = n + p.stack_size - s.count end
  elseif not (hand and hand.inventory == inv.index and hand.slot == i) and (not f or (f.name or f) == A.item) then n = n + p.stack_size end
end
return tostring(n)`;

export async function readSpace(p: Player, item: string): Promise<number> {
  return Number(await query(p.bridge, SPACE, { player: p.name, item })) || 0;
}

export const armHandsOf = (p: Player): ArmHands => ({
  self: () => p.self(), walkTo: (a, r, ms) => p.walkTo(a, r, ms), openEntity: (e) => p.openEntity(e), opened: () => p.opened(),
  pickFromSlot: (e, role, slot, n) => p.pickFromSlot(e, role, slot, n), clearCursor: () => p.clearCursor(), closeGui: () => p.closeGui(),
  space: (item) => readSpace(p, item),
  emptied: async (chest) => (await p.nearby(2.6, { center: chest.position, types: ['inserter'], resources: false })).some((i) => takesFrom(i, chest.position)),
});

/** howMany: from the number the chest holds to the number to take; a chest an inserter empties gives at most a quarter (spare). o.emptied: what was known of that before; o.gave: taken of the item lately. Stops at the deadline with what it has. */
export async function takeStock(h: ArmHands, chest: Chest, item: string, howMany: (inChest: number) => number, o: { emptied?: boolean; gave?: number; signal?: AbortSignal; deadline?: number; now?: () => number } = {}): Promise<TakeResult> {
  const now = o.now ?? Date.now;
  const left = () => (o.deadline === undefined ? WALK_MS : o.deadline - now());
  const late = () => o.signal?.aborted || left() <= 0;
  let taken = 0, contents: { name: string; count: number }[] | undefined, emptied: boolean | undefined;
  const done = (ok: boolean, reason?: string): TakeResult => ({ ok, ...(reason ? { reason } : {}), taken, ...(emptied === undefined ? {} : { emptied }), ...(contents ? { contents } : {}) });
  try {
    if (late()) return done(false, 'no time left');
    const w = await h.walkTo(chest.position, 6, Math.min(WALK_MS, left()));
    if (!w.ok) return done(false, w.reason);
    if (late()) return done(false, 'no time left');
    const open = await h.openEntity(chest);
    if (!open.ok) return done(false, open.reason);
    const items = open.opened.inventories.contents?.items ?? [];
    contents = items.map((i) => ({ name: i.name, count: i.count }));
    const stacks = items.filter((i) => i.name === item).sort((a, b) => b.count - a.count);
    const total = stacks.reduce((s, i) => s + i.count, 0);
    if (!total) return done(false, `no ${item} in it`);
    emptied = await h.emptied?.(chest).catch(() => undefined); // not seen: what the caller knew stands
    const wish = Math.min(howMany(total), spare(total, emptied ?? o.emptied, o.gave)), want = Math.min(wish, await h.space(item));
    if (want <= 0) return done(false, wish > 0 ? 'the bag has no room' : 'nothing to take');
    for (const s of stacks) {
      if (taken >= want || late()) break;
      const k = Math.min(s.count, want - taken);
      const r = await h.pickFromSlot(chest, 'contents', s.slot, k);
      if (!r.ok) return done(false, r.reason);
      const c = await h.clearCursor();
      if (!c.ok) return done(false, c.reason);
      taken += k;
      const at = contents.findIndex((x) => x.name === item && x.count === s.count);
      if (at >= 0) contents[at] = { name: item, count: s.count - k };
    }
    return done(taken > 0, taken > 0 ? undefined : 'no time left');
  } catch (e) {
    return done(false, (e instanceof Error ? e.message : String(e)).slice(0, 160));
  } finally {
    await h.clearCursor().catch(() => {});
    await h.closeGui().catch(() => {});
  }
}
