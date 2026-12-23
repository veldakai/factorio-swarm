// Upgrade in place: the better machine, belt or inserter is taken into the hand and clicked on the old one (fast replace). The game
// keeps direction, recipe, contents and connections and puts the old one into the bag. Which swaps exist is read from the prototypes.
import type { Player } from '../player.ts';
import { CHARTED, query, type Pos } from '../senses.ts';
import { SWAPS, dirOf } from '../build.ts';
import { Cancelled, stopReason } from '../cancel.ts';

export const MAX_UPGRADES = 100;
export const MAX_AREA = 200;
/** This many failures in a row end the call. */
const MAX_FAILS = 4;

// The own things at the points, or of the area, as the map shows them: what each is, whether the item swaps it or it is already the new one.
export const UPGRADE_LOOK = `local P = game.get_player(A.player)
${CHARTED}${SWAPS}local item = prototypes.item[A.item]
local new = item and item.place_result
if not new then return helpers.table_to_json{to = false, list = {}} end
local out = {}
local function add(e, k)
  local r = e.type == 'assembling-machine' and e.get_recipe()
  out[#out+1] = {k = k, name = e.name, position = {x = e.position.x, y = e.position.y}, direction = e.direction, recipe = r and r.name or nil,
    ['end'] = e.type == 'underground-belt' and e.belt_to_ground_type or nil, ok = swaps(e.prototype, new), already = e.name == new.name}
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

export type Found = { k?: number; name: string; position: Pos; direction: number; recipe?: string; end?: string; ok: boolean; already: boolean };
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

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const no = (f: { position: Pos }, reason: string): NotSwapped => ({ x: f.position.x, y: f.position.y, reason });

/** What the swap should have kept and did not. */
function lost(before: Found, after: Found): string | null {
  if (before.direction !== after.direction) return `now faces ${dirOf(after.direction)}, was ${dirOf(before.direction)}`;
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
      const key = `${f.position.x},${f.position.y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (f.already) res.already++;
      else if (o.name && f.name !== o.name) res.not.push(no(f, `it is a ${f.name}, not a ${o.name}`));
      else if (!f.ok) res.not.push(no(f, `the game does not swap a ${f.name} for a ${first.to} in place`));
      else todo.push(f);
    }
    const me = await h.self();
    todo.sort((a, b) => dist(a.position, me.position) - dist(b.position, me.position));
    const limit = Math.min(o.count || MAX_UPGRADES, MAX_UPGRADES);
    todo = todo.slice(0, limit);
    if (!todo.length) return res.already ? { ...res, ok: true } : fail(res.not[0]?.reason ?? 'nothing there to upgrade');
    const have = me.inventory.filter((i) => i.name === o.item).reduce((s, i) => s + i.count, 0) + (me.cursor?.name === o.item ? me.cursor.count : 0);
    if (have < todo.length) res.missing = { item: o.item, need: todo.length, have };
    if (o.dryRun) return { ...res, ok: true, would: todo.map((f) => ({ name: f.name, x: f.position.x, y: f.position.y })) };
    if (!have) return fail(`no ${o.item} in your bag: ${todo.length} needed`);
    let left = have, fails = 0;
    while (todo.length) {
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
      const r = await h.replaceEntity({ name: now.name, position: now.position }, o.item);
      if (!r.ok) {
        res.not.push(no(f, r.reason));
        if (++fails >= MAX_FAILS && todo.length) return fail(`${fails} in a row failed, the last: ${r.reason}; ${todo.length} left`);
        continue;
      }
      fails = 0; left--;
      const after = (await lookUpgrade(h, { item: o.item, points: [f.position] })).list[0];
      const wrong = after?.already ? lost(now, after) : 'the new one is not seen there';
      if (wrong) res.not.push(no(f, `swapped, but ${wrong}`));
      res.swapped.push({ name: first.to, from: now.name, position: now.position, direction: after?.direction ?? now.direction, ...(after?.recipe ? { recipe: after.recipe } : {}), ...(after?.end ? { end: after.end } : {}) });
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
