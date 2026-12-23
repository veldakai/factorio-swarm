// Upgrade in place: the better machine, belt or inserter is taken into the hand and clicked on the old one (fast replace). The game
// keeps direction, recipe, contents and connections and puts the old one into the bag. Which swaps exist is read from the prototypes.
import type { Player } from '../player.ts';
import { CHARTED, query, type Pos } from '../senses.ts';
import { SWAPS, WORSE, facingName } from '../build.ts';
import { Cancelled, stopReason } from '../cancel.ts';

export const MAX_UPGRADES = 100;
export const MAX_AREA = 200;
/** This many failures in a row end the call. */
const MAX_FAILS = 4;

// The own things at the points, or of the area, as the map shows them: what each is, whether the item swaps it or it is already the new one.
export const UPGRADE_LOOK = `local P = game.get_player(A.player)
${CHARTED}${SWAPS}${WORSE}local item = prototypes.item[A.item]
local new = item and item.place_result
if not new then return helpers.table_to_json{to = false, list = {}} end
local out = {}
local bag = P.get_main_inventory()
-- The slot of the stack in the hand counts as empty but is kept for that stack: the game drops an old one rather than use it.
local h = P.cursor_stack and P.cursor_stack.valid_for_read and P.hand_location
local held = h and bag and h.inventory == bag.index and not bag[h.slot].valid_for_read
local function room(item) return math.max(0, bag.get_insertable_count(item) - (held and prototypes.item[item].stack_size or 0)) end
local function add(e, k)
  local r = e.type == 'assembling-machine' and e.get_recipe()
  local u = e.type == 'underground-belt' and e.underground_belt_neighbour
  local back = e.prototype.items_to_place_this
  local can = swaps(e.prototype, new)
  local why = can and worse(e.prototype, new) or nil
  out[#out+1] = {k = k, why = why, pair = u and shown(u) and {x = u.position.x, y = u.position.y} or nil,
    back = back and back[1].name or e.name, room = back and bag and room(back[1].name) or 0, name = e.name, position = {x = e.position.x, y = e.position.y}, direction = e.direction, recipe = r and r.name or nil,
    ['end'] = e.type == 'underground-belt' and e.belt_to_ground_type or nil, ok = can and not why, already = e.name == new.name}
end
if A.area then
  local a = A.area
  for _, e in ipairs(P.surface.find_entities_filtered{area = {{a.x1, a.y1}, {a.x2, a.y2}}, force = P.force}) do
    if shown(e) and e.type ~= 'character' and (e.name == new.name or swaps(e.prototype, new)) and (not A.name or e.name == A.name or e.name == new.name) then add(e) end
  end
else
  for k, p in ipairs(A.points) do
    for _, e in ipairs(P.surface.find_entities_filtered{position = p, force = P.force}) do
      if shown(e) and e.type ~= 'character' then add(e, k) break end
    end
  end
end
return helpers.table_to_json{to = new.name, list = out}`;

export type Found = { k?: number; name: string; position: Pos; direction: number; recipe?: string; end?: string; ok: boolean; already: boolean;
  /** Why it is refused though the game would swap it. */ why?: string;
  /** The other end of an underground belt: the game swaps both with one click when the hand holds two. */ pair?: Pos;
  /** The item the old one turns into, and how many of it the bag can still take. */ back: string; room: number };
export type Area = { x1: number; y1: number; x2: number; y2: number };
export type UpgradeHands = Pick<Player, 'self' | 'replaceEntity' | 'clearCursor' | 'releaseAll' | 'bridge' | 'name'>;
export type UpgradeOptions = { item: string; points?: Pos[]; area?: Area; name?: string; count?: number; dryRun?: boolean; signal?: AbortSignal };
export type Swapped = { name: string; from: string; position: Pos; direction: number; recipe?: string; end?: string };
export type NotSwapped = { x: number; y: number; reason: string };
export type UpgradeResult = { ok: boolean; reason?: string; to?: string; swapped: Swapped[]; already: number; not: NotSwapped[];
  would?: { name: string; x: number; y: number }[]; missing?: { item: string; need: number; have: number } };

export async function lookUpgrade(h: Pick<UpgradeHands, 'bridge' | 'name'>, o: Pick<UpgradeOptions, 'item' | 'points' | 'area' | 'name'>): Promise<{ to: string | false; list: Found[] }> {
  const r = await query(h.bridge, UPGRADE_LOOK, { player: h.name, item: o.item, points: o.points ?? [], area: o.area, name: o.name || undefined }) as { to: string | false; list: Found[] };
  return { to: r.to, list: Array.isArray(r.list) ? r.list : [] }; // an empty Lua table arrives as {}
}

const at = (p: Pos) => `${p.x},${p.y}`;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const no = (f: { position: Pos }, reason: string): NotSwapped => ({ x: f.position.x, y: f.position.y, reason });

/** What the swap should have kept and did not. */
function lost(before: Found, after: Found): string | null {
  if (before.direction !== after.direction) return `now faces ${facingName(after.direction)}, was ${facingName(before.direction)}`;
  if (before.recipe !== after.recipe) return `its recipe is now ${after.recipe ?? 'not set'}, was ${before.recipe ?? 'not set'}`;
  if (before.end !== after.end) return `it is now the ${after.end}, was the ${before.end}`;
  return null;
}

export async function upgrade(h: UpgradeHands, o: UpgradeOptions): Promise<UpgradeResult> {
  const res: UpgradeResult = { ok: false, swapped: [], already: 0, not: [] };
  const fail = (reason: string): UpgradeResult => ({ ...res, reason });
  try {
    if (o.area && (o.area.x2 - o.area.x1 > MAX_AREA || o.area.y2 - o.area.y1 > MAX_AREA)) return fail(`the area is larger than ${MAX_AREA} tiles a side`);
    const first = await lookUpgrade(h, o);
    if (!first.to) return fail(`${o.item} cannot be placed`);
    res.to = first.to;
    const points = o.area ? [] : o.points ?? [];
    points.forEach((p, i) => { if (!first.list.some((f) => f.k === i + 1)) res.not.push({ ...p, reason: 'nothing of yours or your team stands there (or not charted)' }); });
    let todo: Found[] = [];
    const seen = new Set<string>();
    for (const f of first.list) {
      const key = at(f.position);
      if (seen.has(key)) continue;
      seen.add(key);
      if (f.already) res.already++;
      else if (o.name && f.name !== o.name) res.not.push(no(f, `it is a ${f.name}, not a ${o.name}`));
      else if (!f.ok) res.not.push(no(f, f.why ?? `the game does not swap a ${f.name} for a ${first.to} in place`));
      else todo.push(f);
    }
    const me = await h.self();
    todo.sort((a, b) => dist(a.position, me.position) - dist(b.position, me.position));
    const limit = Math.min(o.count || MAX_UPGRADES, MAX_UPGRADES);
    // Both ends of an underground pair go together, also an end the call did not name.
    const listed = new Set(todo.map((f) => at(f.position)));
    let total = todo.length;
    for (const f of todo) if (f.pair && !listed.has(at(f.pair))) { listed.add(at(f.pair)); total++; }
    if (!todo.length) return res.already ? { ...res, ok: true } : fail(res.not[0]?.reason ?? 'nothing there to upgrade');
    const have = me.inventory.filter((i) => i.name === o.item).reduce((s, i) => s + i.count, 0) + (me.cursor?.name === o.item ? me.cursor.count : 0);
    const need = Math.min(total, limit);
    if (have < need) res.missing = { item: o.item, need, have };
    if (o.dryRun) return { ...res, ok: true, would: todo.slice(0, limit).map((f) => ({ name: f.name, x: f.position.x, y: f.position.y })) };
    if (!have) return fail(`no ${o.item} in your bag: ${need} needed`);
    let left = have, fails = 0;
    const record = async (f: Found, was: Found) => {
      const after = (await lookUpgrade(h, { item: o.item, points: [f.position] })).list[0];
      const wrong = after?.already ? lost(was, after) : 'the new one is not seen there';
      if (wrong) res.not.push(no(f, `swapped, but ${wrong}`));
      res.swapped.push({ name: first.to as string, from: was.name, position: was.position, direction: after?.direction ?? was.direction, ...(after?.recipe ? { recipe: after.recipe } : {}), ...(after?.end ? { end: after.end } : {}) });
    };
    while (todo.length && res.swapped.length < limit) {
      if (o.signal?.aborted) return fail(`stopped (${stopReason(o.signal)}): ${todo.length} left, call again`);
      // The nearest next: the walk goes along the row.
      const from = (await h.self()).position;
      let i = 0;
      for (let k = 1; k < todo.length; k++) if (dist(todo[k].position, from) < dist(todo[i].position, from)) i = k;
      const [f] = todo.splice(i, 1);
      if (!left) { res.not.push(no(f, `no more ${o.item} in your bag`)); continue; }
      const now = (await lookUpgrade(h, { item: o.item, points: [f.position] })).list[0];
      if (now?.already) { res.already++; continue; } // a teammate, or the other end of an underground pair
      if (!now || !now.ok) { res.not.push(no(f, `the ${f.name} is no longer there`)); continue; }
      // One end of a pair alone would cut the belt: two in hand, or neither end.
      const mate = now.pair ? (await lookUpgrade(h, { item: o.item, points: [now.pair] })).list[0] : undefined;
      const pair = mate && !mate.already ? mate : undefined;
      const n = pair ? 2 : 1;
      const drop = () => { const j = pair ? todo.findIndex((t) => at(t.position) === at(pair.position)) : -1; return j < 0 ? undefined : todo.splice(j, 1)[0]; };
      if (left < n || limit - res.swapped.length < n) {
        const why = left < n ? `you carry ${left} ${o.item}` : `count leaves ${limit - res.swapped.length}`;
        for (const e of [f, drop()]) if (e) res.not.push(no(e, `an underground belt pair takes 2 and ${why}: neither end swapped`));
        continue;
      }
      // With no room the game drops the old one on the ground. Only a last single item frees its own slot for it.
      if (now.room < n && !(n === 1 && left === 1)) return fail(`your bag has no room for the old ${now.back}: free a slot, then call again for the rest`);
      const r = await h.replaceEntity({ name: now.name, position: now.position }, o.item);
      if (!r.ok) {
        res.not.push(no(f, r.reason));
        if (++fails >= MAX_FAILS && todo.length) return fail(`${fails} in a row failed, the last: ${r.reason}; ${todo.length} left`);
        continue;
      }
      fails = 0; left--;
      await record(f, now);
      if (pair) {
        drop();
        let other = (await lookUpgrade(h, { item: o.item, points: [pair.position] })).list[0];
        // The game swaps the other end with the same click; if it did not, click it too.
        const second = other && !other.already ? await h.replaceEntity({ name: other.name, position: other.position }, o.item) : undefined;
        if (second?.ok) other = (await lookUpgrade(h, { item: o.item, points: [pair.position] })).list[0];
        if (other?.already) { left--; await record(pair, pair); }
        else res.not.push(no(pair, `the belt is cut: its other end is swapped, this one is not (${second && !second.ok ? second.reason : 'not seen'})`));
      }
    }
    return res.swapped.length || res.already ? { ...res, ok: true } : fail(res.not[0]?.reason ?? 'nothing was swapped');
  } catch (e) {
    if (e instanceof Cancelled) return fail(`${e.message}: call again for the rest`);
    await h.releaseAll().catch(() => {});
    return fail(`failed: ${(e as Error).message}`);
  } finally {
    await h.clearCursor().catch(() => {}); // a stopped call sends nothing more: the cleanup of the stop empties the hand
  }
}
