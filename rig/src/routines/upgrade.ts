// Upgrade in place: the better machine, belt or inserter is taken into the hand and clicked on the old one (fast replace). The game
// keeps direction, recipe, contents and connections and puts the old one into the bag. Which swaps exist is read from the prototypes.
import type { Player } from '../player.ts';
import { CHARTED, query, type Pos } from '../senses.ts';
import { SWAPS, WORSE, facingName } from '../build.ts';
import { Cancelled, stopReason } from '../cancel.ts';
import { loadGameData, type GameData } from '../gamedata.ts';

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
export type Missing = { item: string; need: number; have: number };
export type UpgradeResult = { ok: boolean; reason?: string; to?: string; swapped: Swapped[]; already: number; not: NotSwapped[];
  would?: { name: string; x: number; y: number }[]; missing?: Missing; also_missing?: Missing[];
  /** Belt pieces of a lower tier that still stand in the line (LINE_NAMED named). */ slower?: { count: number; named: string[] } };

export async function lookUpgrade(h: Pick<UpgradeHands, 'bridge' | 'name'>, o: Pick<UpgradeOptions, 'item' | 'points' | 'area' | 'name'>): Promise<{ to: string | false; list: Found[] }> {
  const r = await query(h.bridge, UPGRADE_LOOK, { player: h.name, item: o.item, points: o.points ?? [], area: o.area, name: o.name || undefined }) as { to: string | false; list: Found[] };
  return { to: r.to, list: Array.isArray(r.list) ? r.list : [] }; // an empty Lua table arrives as {}
}

// ---------- a belt line: belts, undergrounds and splitters of one tier ----------

const TIERS = ['', 'fast-', 'express-', 'turbo-'];
const PARTS = ['transport-belt', 'underground-belt', 'splitter'];
/** How far past the area the line is followed for slower pieces; an underground pair reaches 11 tiles. */
export const LINE_MARGIN = 12;
export const LINE_NAMED = 8;
const piece = (name: string): { tier: number; part: string } | null => {
  const m = /^(fast-|express-|turbo-)?(transport-belt|underground-belt|splitter)$/.exec(name);
  return m ? { tier: TIERS.indexOf(m[1] ?? ''), part: m[2]! } : null;
};

/** A found thing with what goes into the hand for it, what it becomes, and the old name `name` of the call stands for on it. */
type Piece = Found & { item: string; to: string; want?: string };

/** The items of a call: a belt for the belts of a line brings the underground and the splitter of its tier along. */
function itemsOf(o: Pick<UpgradeOptions, 'item' | 'name'>): { item: string; name?: string }[] {
  const t = piece(o.item), old = o.name ? piece(o.name) : null;
  if (!t || t.part !== 'transport-belt' || !t.tier || (o.name && old?.part !== 'transport-belt')) return [{ item: o.item, name: o.name || undefined }];
  return PARTS.map((part) => ({ item: TIERS[t.tier] + part, name: old ? TIERS[old.tier] + part : undefined }));
}

/** One look for each item, merged: by area their finds add up, by point the one that fits the thing there wins. */
async function lookFamily(h: Pick<UpgradeHands, 'bridge' | 'name'>, o: Pick<UpgradeOptions, 'item' | 'points' | 'area' | 'name'>): Promise<{ to: string | false; list: Piece[] }> {
  const items = itemsOf(o), list: Piece[] = [];
  let to: string | false = false;
  for (const i of items) {
    // the name is filtered by the read only for a single item; a line's pieces are checked here
    const r = await lookUpgrade(h, { ...o, item: i.item, name: i.name });
    if (i.item === o.item) to = r.to;
    if (!r.to) continue;
    for (const f of r.list) {
      const p: Piece = { ...f, item: i.item, to: r.to, want: i.name };
      const j = list.findIndex((q) => (o.area ? q.position.x === p.position.x && q.position.y === p.position.y : q.k === p.k));
      if (j < 0) list.push(p);
      else if (piece(p.name)?.part === piece(p.item)?.part) list[j] = p;
    }
  }
  return { to, list };
}

const STEP: Record<number, [number, number]> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };
const tilesOf = (f: Found): string[] => {
  const half = piece(f.name)?.part !== 'splitter' ? [[0, 0]] : STEP[f.direction]?.[0] === 0 ? [[-0.5, 0], [0.5, 0]] : [[0, -0.5], [0, 0.5]];
  return half.map(([x, y]) => `${Math.floor(f.position.x + x!)},${Math.floor(f.position.y + y!)}`);
};

/** The seeds and all that feeds them or is fed by them, along the arrows: before and after, never back into a side branch. */
function lineOf(all: Found[], seeds: Found[]): Found[] {
  const by = new Map<string, Found>();
  for (const f of all) for (const t of tilesOf(f)) by.set(t, f);
  const next = new Map<Found, Found[]>(all.map((f) => [f, []])), prev = new Map<Found, Found[]>(all.map((f) => [f, []]));
  const link = (a: Found, b: Found) => { next.get(a)!.push(b); prev.get(b)!.push(a); };
  for (const f of all) {
    if (f.end === 'input') {
      const out = f.pair && by.get(`${Math.floor(f.pair.x)},${Math.floor(f.pair.y)}`);
      if (out) link(f, out);
      continue;
    }
    const [dx, dy] = STEP[f.direction] ?? [0, 0];
    for (const tile of tilesOf(f)) {
      const [x, y] = tile.split(',').map(Number), g = by.get(`${x! + dx},${y! + dy}`);
      if (!g || g === f || next.get(f)!.includes(g)) continue;
      const same = g.direction === f.direction, headOn = (g.direction - f.direction + 16) % 16 === 8;
      if (piece(g.name)?.part === 'splitter' ? same : !headOn && !(g.end === 'output' && same)) link(f, g);
    }
  }
  const found = new Set(seeds.map((s) => by.get(tilesOf(s)[0]!)).filter((f): f is Found => !!f));
  const line = new Set(found);
  // both walks start at the seeds only: from a piece found downstream the backward walk would climb a side branch
  for (const way of [next, prev]) {
    const queue = [...found], seen = new Set(queue);
    for (let f = queue.shift(); f; f = queue.shift()) for (const g of way.get(f)!) if (!seen.has(g)) { seen.add(g); queue.push(g); }
    for (const f of seen) line.add(f);
  }
  return [...line];
}

/** The slower pieces that stand in the area (or at the points) and before and after it on the same line. A read only. */
async function slowerLeft(h: UpgradeHands, o: UpgradeOptions, target: number): Promise<Found[]> {
  const xs = (o.points ?? []).map((p) => p.x), ys = (o.points ?? []).map((p) => p.y);
  const box = o.area ?? { x1: Math.min(...xs) - 0.5, y1: Math.min(...ys) - 0.5, x2: Math.max(...xs) + 0.5, y2: Math.max(...ys) + 0.5 };
  if (box.x2 - box.x1 > MAX_AREA || box.y2 - box.y1 > MAX_AREA) throw new Error(`the places span more than ${MAX_AREA} tiles`);
  const wide = { x1: box.x1 - LINE_MARGIN, y1: box.y1 - LINE_MARGIN, x2: box.x2 + LINE_MARGIN, y2: box.y2 + LINE_MARGIN };
  const all: Found[] = [];
  for (const part of PARTS) all.push(...(await lookUpgrade(h, { item: TIERS[target] + part, area: wide })).list.filter((f) => piece(f.name)?.part === part));
  const inBox = (p: Pos) => (o.area ? p.x > box.x1 - 0.5 && p.x < box.x2 + 0.5 && p.y > box.y1 - 0.5 && p.y < box.y2 + 0.5
    : o.points!.some((q) => Math.abs(q.x - p.x) <= 0.5 && Math.abs(q.y - p.y) <= 0.5));
  return lineOf(all, all.filter((f) => inBox(f.position))).filter((f) => piece(f.name)!.tier < target);
}

/** "2 fast-underground-belt (2 a craft of 40 iron-gear-wheel and 2 underground-belt)" */
function shortText(m: Missing, data: GameData | null): string {
  const r = data?.recipes[m.item], made = r?.results[0]?.amount ?? 1;
  return `${m.need - m.have} ${m.item}${r ? ` (${made > 1 ? `${made} a craft of ` : 'made of '}${r.ingredients.map((i) => `${i.amount} ${i.name}`).join(', ')})` : ''}`;
}

/** Ends a run over a belt line: what slower still stands there, said first and ok false when it was for want of undergrounds or splitters. */
async function endLine(h: UpgradeHands, o: UpgradeOptions, res: UpgradeResult): Promise<UpgradeResult> {
  const target = piece(o.item)?.tier;
  if (!target || !res.to || o.dryRun) return res;
  const short = [res.missing, ...(res.also_missing ?? [])].filter((m): m is Missing => !!m && piece(m.item)?.part !== 'transport-belt');
  let data: GameData | null = null;
  try { data = loadGameData(); } catch { /* the message goes without rates and recipes */ }
  const shorts = () => `Short: ${short.map((m) => shortText(m, data)).join('; ')}`;
  let left: Found[];
  try { left = await slowerLeft(h, o, target); }
  catch (e) {
    const why = `the line was not looked at for slower pieces: ${(e as Error).message}`;
    if (!short.length) return { ...res, reason: [res.reason, why].filter(Boolean).join('; ') };
    return { ...res, ok: false, reason: [`${why}. ${shorts()}`, res.reason].filter(Boolean).join('. ') };
  }
  if (!left.length) return res;
  const named = left.slice(0, LINE_NAMED).map((f) => `${f.name} at ${f.position.x}, ${f.position.y}`);
  const out = { ...res, slower: { count: left.length, named } };
  if (!short.length) return out;
  const lane = Math.min(...left.map((f) => data?.belts[TIERS[piece(f.name)!.tier] + 'transport-belt'] ?? Infinity));
  const line = `${left.length} slower pieces are left in this line${Number.isFinite(lane) ? `, they hold it at ${lane * 120} a minute` : ''}: ${named.join('; ')}` +
    `${left.length > named.length ? ` and ${left.length - named.length} more` : ''}. ${shorts()}`;
  return { ...out, ok: false, reason: [line, res.reason].filter(Boolean).join('. ') };
}

const at = (p: Pos) => `${p.x},${p.y}`;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const no = (f: { position: Pos }, reason: string): NotSwapped => ({ x: f.position.x, y: f.position.y, reason });

/** The longest underground of any tier (turbo): entrance and exit lie at most this many tiles apart. */
const REACH = 11;

/** Why an underground (a pair, or a lone end) must stay as it is: with the target tier it would take over or cut a pair of that tier facing the same way. */
async function inTheWay(h: UpgradeHands, item: string, end: Found, other?: Pos): Promise<string | undefined> {
  const [dx, dy] = STEP[end.direction] ?? [0, 0];
  const along = (p: Pos) => p.x * dx + p.y * dy;
  const near = other && along(other) < along(end.position) ? other : end.position;
  const far = near === end.position ? other ?? end.position : end.position;
  const look = async (n: number, sx: number, sy: number) => n < 1 ? [] : (await lookUpgrade(h, { item, points: Array.from({ length: n }, (_, i) => ({ x: near.x + sx * (i + 1), y: near.y + sy * (i + 1) })) }))
    .list.filter((q) => q.already && piece(q.name)?.part === 'underground-belt' && q.direction === end.direction);
  const span = Math.round(dist(near, far));
  const [between] = await look(span - 1, dx, dy);
  if (between) return `a ${between.name} at ${between.position.x}, ${between.position.y} faces the same way between the two ends: with one tier they would connect to it instead`;
  const outer = (await look(REACH - span - 1, -dx, -dy)).find((q) => q.end === 'input' && q.pair && along(q.pair) > along(far));
  return outer && `the ${outer.name} pair from ${outer.position.x}, ${outer.position.y} to ${outer.pair!.x}, ${outer.pair!.y} runs around it the same way: with one tier it would cut that belt`;
}

/** What the swap should have kept and did not. */
function lost(before: Found, after: Found): string | null {
  if (before.direction !== after.direction) return `now faces ${facingName(after.direction)}, was ${facingName(before.direction)}`;
  if (before.recipe !== after.recipe) return `its recipe is now ${after.recipe ?? 'not set'}, was ${before.recipe ?? 'not set'}`;
  if (before.end !== after.end) return `it is now the ${after.end}, was the ${before.end}`;
  return null;
}

export async function upgrade(h: UpgradeHands, o: UpgradeOptions): Promise<UpgradeResult> {
  return endLine(h, o, await swap(h, o));
}

async function swap(h: UpgradeHands, o: UpgradeOptions): Promise<UpgradeResult> {
  const res: UpgradeResult = { ok: false, swapped: [], already: 0, not: [] };
  const fail = (reason: string): UpgradeResult => ({ ...res, reason });
  try {
    if (o.area && (o.area.x2 - o.area.x1 > MAX_AREA || o.area.y2 - o.area.y1 > MAX_AREA)) return fail(`the area is larger than ${MAX_AREA} tiles a side`);
    const first = await lookFamily(h, o);
    if (!first.to) return fail(`${o.item} cannot be placed`);
    res.to = first.to;
    const points = o.area ? [] : o.points ?? [];
    points.forEach((p, i) => { if (!first.list.some((f) => f.k === i + 1)) res.not.push({ ...p, reason: 'nothing of yours or your team stands there (or not charted)' }); });
    let todo: Piece[] = [];
    const seen = new Set<string>();
    for (const f of first.list) {
      const key = at(f.position);
      if (seen.has(key)) continue;
      seen.add(key);
      if (f.already) res.already++;
      else if (f.want && f.name !== f.want) res.not.push(no(f, `it is a ${f.name}, not a ${o.name}`));
      else if (!f.ok) res.not.push(no(f, f.why ?? `the game does not swap a ${f.name} for a ${f.to} in place`));
      else todo.push(f);
    }
    const me = await h.self();
    todo.sort((a, b) => dist(a.position, me.position) - dist(b.position, me.position));
    const limit = Math.min(o.count || MAX_UPGRADES, MAX_UPGRADES);
    // Both ends of an underground pair go together, also an end the call did not name.
    const listed = new Set(todo.map((f) => at(f.position)));
    const total = new Map<string, number>();
    const count = (item: string) => total.set(item, (total.get(item) ?? 0) + 1);
    for (const f of todo) {
      count(f.item);
      if (f.pair && !listed.has(at(f.pair))) { listed.add(at(f.pair)); count(f.item); }
    }
    if (!todo.length) return res.already ? { ...res, ok: true } : fail(res.not[0]?.reason ?? 'nothing there to upgrade');
    const left = new Map([...total.keys()].map((item) => [item,
      me.inventory.filter((i) => i.name === item).reduce((s, i) => s + i.count, 0) + (me.cursor?.name === item ? me.cursor.count : 0)]));
    const short = [...total].map(([item, n]) => ({ item, need: Math.min(n, limit), have: left.get(item)! })).filter((m) => m.have < m.need);
    if (short.length) res.missing = short[0];
    if (short.length > 1) res.also_missing = short.slice(1);
    if (o.dryRun) return { ...res, ok: true, would: todo.slice(0, limit).map((f) => ({ name: f.name, x: f.position.x, y: f.position.y })) };
    if (![...left.values()].some(Boolean)) return fail(`no ${short[0]!.item} in your bag: ${short[0]!.need} needed`);
    let fails = 0;
    const record = async (f: Piece, was: Found) => {
      const after = (await lookUpgrade(h, { item: f.item, points: [f.position] })).list[0];
      const wrong = after?.already ? lost(was, after) : 'the new one is not seen there';
      if (wrong) res.not.push(no(f, `swapped, but ${wrong}`));
      res.swapped.push({ name: f.to, from: was.name, position: was.position, direction: after?.direction ?? was.direction, ...(after?.recipe ? { recipe: after.recipe } : {}), ...(after?.end ? { end: after.end } : {}) });
    };
    while (todo.length && res.swapped.length < limit) {
      if (o.signal?.aborted) return fail(`stopped (${stopReason(o.signal)}): ${todo.length} left, call again`);
      // The nearest next: the walk goes along the row.
      const from = (await h.self()).position;
      let i = 0;
      for (let k = 1; k < todo.length; k++) if (dist(todo[k].position, from) < dist(todo[i].position, from)) i = k;
      const [f] = todo.splice(i, 1);
      const have = left.get(f.item)!;
      if (!have) { res.not.push(no(f, `no more ${f.item} in your bag`)); continue; }
      const now = (await lookUpgrade(h, { item: f.item, points: [f.position] })).list[0];
      if (now?.already) { res.already++; continue; } // a teammate, or the other end of an underground pair
      if (!now || !now.ok) { res.not.push(no(f, `the ${f.name} is no longer there`)); continue; }
      // One end of a pair alone would cut the belt: two in hand, or neither end.
      const mate = now.pair ? (await lookUpgrade(h, { item: f.item, points: [now.pair] })).list[0] : undefined;
      const pair = mate && !mate.already ? mate : undefined;
      const n = pair ? 2 : 1;
      const drop = () => { const j = pair ? todo.findIndex((t) => at(t.position) === at(pair.position)) : -1; return j < 0 ? undefined : todo.splice(j, 1)[0]; };
      const block = piece(now.name)?.part === 'underground-belt' ? await inTheWay(h, f.item, now, pair?.position) : undefined;
      if (block) {
        for (const e of [f, drop()]) if (e) res.not.push(no(e, `${block}, so ${pair ? 'neither end' : 'it is not'} swapped`));
        continue;
      }
      if (have < n || limit - res.swapped.length < n) {
        const why = have < n ? `you carry ${have} ${f.item}` : `count leaves ${limit - res.swapped.length}`;
        for (const e of [f, drop()]) if (e) res.not.push(no(e, `an underground belt pair takes 2 and ${why}: neither end swapped`));
        continue;
      }
      // With no room the game drops the old one on the ground. Only a last single item frees its own slot for it.
      if (now.room < n && !(n === 1 && have === 1)) return fail(`your bag has no room for the old ${now.back}: free a slot, then call again for the rest`);
      const r = await h.replaceEntity({ name: now.name, position: now.position }, f.item);
      if (!r.ok) {
        res.not.push(no(f, r.reason));
        if (++fails >= MAX_FAILS && todo.length) return fail(`${fails} in a row failed, the last: ${r.reason}; ${todo.length} left`);
        continue;
      }
      fails = 0; left.set(f.item, have - 1);
      await record(f, now);
      if (pair) {
        drop();
        let other = (await lookUpgrade(h, { item: f.item, points: [pair.position] })).list[0];
        // The game swaps the other end with the same click; if it did not, click it too.
        const second = other && !other.already ? await h.replaceEntity({ name: other.name, position: other.position }, f.item) : undefined;
        if (second?.ok) other = (await lookUpgrade(h, { item: f.item, points: [pair.position] })).list[0];
        if (other?.already) { left.set(f.item, have - 2); await record({ ...pair, item: f.item, to: f.to }, pair); }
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
