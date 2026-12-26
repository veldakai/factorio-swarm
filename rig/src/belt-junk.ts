// Belts that stand because their last tiles hold items nobody there takes: one read-only look at the belt ends on visible
// ground (items on belts, the machines the inserters there feed and whether they wait, what a hover shows) and the pure judge of it.
import type { Bridge } from './bridge.ts';
import { CHARTED, query } from './senses.ts';

type Pos = { x: number; y: number };
/** takes: what of the items lying here the machine behind this inserter accepts; 'any' for chests and other belts. */
/** takes is what it accepts at all, lacks what it is short of now (not told: all of takes); here: what lies on the inserter's pickup tile;
 *  only: every inserter that feeds this machine picks from this line; on: the tile of the tail its inserter picks up from, 0 the end. */
export type Taker = Pos & { name: string; takes: string[] | 'any'; waiting: boolean; lacks?: string[]; here?: string[]; only?: boolean; on?: number;
  /** full: what of the items on the line a chest has no room for (told for chests only). brings: what the inserters that feed this machine from elsewhere
   *  bring, 'unknown' when one of them does not show it; not told: a reading of before. */
  full?: string[]; brings?: string[] | 'unknown';
  /** A lab: packs in takes that the current research does not need; it takes them only until it holds LAB_SPARE of one. */
  spare?: string[];
  /** A chest with a red bar and no room below it: the items it holds. Somebody keeps a stock there on purpose, and it uses them. */
  barred?: string[] };
/** An inserter that puts items into the chest at a source: from what, at which tile, and whether it has a filter. items: what it lets through. */
export type Feed = Pos & { name: string; from: string; at: Pos; items: string[]; filtered: boolean };
/** A drill or inserter upstream that drops items on this line; to: where an inserter drops. filtered: whether it has a filter; fed: who fills its chest. */
export type Source = Pos & { name: string; from?: string; to?: Pos; items: string[]; filtered?: boolean; fed?: Feed[] };
/** A belt end: tail is the run of tiles with items, the end tile first; lanes (left, right) only while the two lanes stay the same ones.
 *  takers: of the whole line. whole false: the line could not be followed to its start (then: takers of the tail only) or not all its takers
 *  are known; unknown: the tail tiles such a taker picks up from. dead: nothing lies ahead. more: where on the line, the end first, items lie
 *  that nobody at the tail takes. */
export type End = { tail: (Pos & { items: string[]; lanes?: [string[], string[]] })[]; takers: Taker[]; sources: Source[]; whole?: boolean; dead?: boolean; unknown?: number[]; more?: (Pos & { item: string })[] };
/** more: stretches further up that hold the same items, in the direction the belt runs, the nearest first.
 *  drain: the foreign items fill more than LONG tiles in a row and nobody uses them: the tile of the stretch nearest to the end, and its length. */
export type Jam = { at: Pos; from: Pos; foreign: string[]; waiting: Taker[]; sources: Source[]; more?: { from: Pos; to: Pos }[]; drain?: { at: Pos; tiles: number };
  /** The line was not read to its start with all takers known: somebody further up may use the items, so no drain is told. */
  partial?: true;
  /** Of the foreign items those a machine on the same line takes: not foreign there. machines: how many take them; sources: what brings
   *  them, which stays (not among sources above). */
  shared?: { items: string[]; machines: number; sources: Source[] } };

/** A foreign item this many tiles from the end or nearer stands at the end of the lane. */
export const FRONT = 3;
/** A lane is called packed from this many tiles in a row on: fewer are a stub. */
export const PACKED = 4;
/** A longer stretch fills again as fast as it is lifted: it needs a drain that stays. */
export const LONG = 12;

/** A lab takes a pack the current research does not need only while it holds fewer of it than this. */
export const LAB_SPARE = 2;

/** Short of something, and nothing it is short of lies where its inserter picks up. */
const starved = (t: Taker) => t.waiting && !(t.here ?? []).some((i) => needs(t).includes(i));
const needs = (t: Taker) => (t.lacks?.length ? t.lacks : (t.takes as string[]));

const isChest = (t: Taker) => t.takes === 'any' || t.full !== undefined;
/** It takes this item off the line, as far as is told: a chest without room for it does not. */
const takesOff = (t: Taker, i: string) => (t.takes === 'any' || t.takes.includes(i)) && !t.full?.includes(i);
/** A machine that another inserter of this line can serve is not starved. */
const served = (e: End, t: Taker) => e.takers.some((o) => o.x === t.x && o.y === t.y && !starved(o) && o.here?.some((i) => needs(t).includes(i)));
/** Whether nobody at this tile of the tail or nearer to the end takes the item off. */
const isLost = (e: End, k: number, i: string) => !e.unknown?.some((u) => u <= k) && !e.takers.some((t) => t.on !== undefined && t.on <= k && takesOff(t, i));

/** An item some taker wants, standing at the end of a lane where every waiting machine is short of another one that can only come on
 *  that lane: the item, and the last tile of the lane that holds it. Undefined whenever a healthy two-item belt could look the same. */
function wrongLane(e: End, waiting: Taker[], lane: 0 | 1): { item: string; last: number } | undefined {
  if (!e.dead || !waiting.length) return undefined;
  const on = (l: 0 | 1) => e.tail.map((t) => t.lanes?.[l] ?? []);
  const mine = on(lane), other = on(lane ? 0 : 1);
  const front = mine.findIndex((i) => i.length);
  if (front < 0 || front >= FRONT || mine[front]!.length !== 1) return undefined;
  const a = mine[front]![0]!;
  // somebody can still use it up: one that lacks it, or one that takes it and is not starving
  if (e.takers.some((t) => t.lacks?.includes(a) || ((t.takes as string[]).includes(a) && !waiting.includes(t)))) return undefined;
  // only what is seen lying behind on this lane: an item may also come by hand or drill on the other one
  const comesHere = (b: string) => !other.some((i) => i.includes(b)) && mine.slice(front + 1).some((i) => i.includes(b));
  if (!waiting.every((t) => t.only && t.lacks?.length && !t.lacks.includes(a) && t.lacks.some(comesHere))) return undefined;
  let last = front;
  mine.forEach((i, k) => { if (i.includes(a)) last = k; });
  return { item: a, last };
}

/** The most tiles of a standing run that are read. */
const MAX_TAIL = 30;
const tile = (p: Pos) => `${Math.floor(p.x)},${Math.floor(p.y)}`;
/** What waits in the chests that an inserter empties onto a lane that is full from the end up to where it drops: it cannot come. */
function inChests(e: End, lane: string[][], front: number): string[] {
  const gap = lane.findIndex((i, k) => k >= front && !i.length), full = gap < 0 ? lane.length : gap;
  const run = new Set(e.tail.slice(0, full).map(tile));
  return e.sources.filter((s) => /chest$/.test(s.from ?? '') && s.to && (full >= MAX_TAIL || run.has(tile(s.to)))).flatMap((s) => s.items);
}

/** An item nobody takes, at the end of a lane, with something a waiting machine needs held behind it on that same lane or in a chest
 *  that is emptied onto it: the items and the last tile of the lane that holds one. Tiles whose lanes are not told hold nothing here. */
function inTheWay(e: End, waiting: Taker[], taken: Set<string>, lane: 0 | 1): { items: string[]; last: number } | undefined {
  const mine = e.tail.map((t) => t.lanes?.[lane] ?? []);
  const foreign = mine.map((i) => i.filter((x) => !taken.has(x)));
  const front = foreign.slice(0, FRONT).findIndex((i) => i.length);
  const behind = [...mine.slice(front + 1).flat(), ...(front < 0 ? [] : inChests(e, mine, front))];
  if (front < 0 || !waiting.some((t) => needs(t).some((b) => behind.includes(b)))) return undefined;
  return { items: foreign.flat(), last: foreign.reduce((last, i, k) => (i.length ? k : last), front) };
}

type Way = { items: string[]; last: number };
/** The whole line is known, with every taker: what stands in the way of the machines it feeds. */
function onLine(e: End): { jams: Way[]; waiting: Taker[] } {
  if (e.whole === false || e.takers.some((t) => t.takes === 'any')) return { jams: [], waiting: [] };
  const taken = new Set(e.takers.flatMap((t) => (t.takes as string[]).filter((i) => takesOff(t, i))));
  const waiting = e.takers.filter(starved);
  const jams = ([0, 1] as const).flatMap((l) => {
    const way = inTheWay(e, waiting, taken, l), wrong = wrongLane(e, waiting, l);
    return [...(way ? [way] : []), ...(wrong ? [{ items: [wrong.item], last: wrong.last }] : [])];
  });
  return { jams, waiting };
}

/** A dead end, whatever hangs on the line further up: what lies there cannot go back, so only an inserter at its tile or nearer to the end can
 *  ever take it. Blocked: from the end up to the pickup tile of a starving machine a lane holds only what nobody there can take, and what the
 *  machine lacks is held behind it. */
function atDeadEnd(e: End): { jams: Way[]; waiting: Taker[] } {
  const none = { jams: [], waiting: [] };
  if (!e.dead) return none;
  const lost = (k: number, i: string) => isLost(e, k, i);
  const lanes = ([0, 1] as const).map((l) => e.tail.map((t) => t.lanes?.[l] ?? []));
  const stuck = lanes.map((mine) => { const k = mine.findIndex((items, n) => !items.length || !items.every((i) => lost(n, i))); return k < 0 ? mine.length : k; });
  const near = e.takers.filter((t) => t.on !== undefined && !isChest(t) && starved(t) && !served(e, t));
  const waiting = new Set<Taker>();
  const jams = lanes.flatMap((mine, l) => {
    const held = near.filter((t) => {
      if (t.on! >= stuck[l]!) return false;
      // with both lanes stuck, what lies behind is held on whichever lane it comes
      const behind = t.on! < stuck[l ? 0 : 1]! ? e.tail.slice(t.on! + 1).flatMap((x) => x.items) : mine.slice(t.on! + 1).flat();
      return needs(t).some((i) => behind.includes(i) || inChests(e, mine, t.on!).includes(i));
    });
    if (!held.length) return [];
    for (const t of held) waiting.add(t);
    // a spare pack lab up there would take never comes back to it from a dead end
    const wanted = new Set(held.flatMap((t) => (t.takes as string[]).filter((i) => !t.spare?.includes(i))));
    const foreign = mine.map((items, k) => items.filter((i) => !wanted.has(i) && lost(k, i)));
    return foreign.some((i) => i.length) ? [{ items: foreign.flat(), last: foreign.findLastIndex((i) => i.length) }] : [];
  });
  return { jams, waiting: e.takers.filter((t) => waiting.has(t)) };
}

/** The lanes of a dead end, tile by tile, as pairs. Past a side-load they are not told there, but the line that joins from the side is an end of
 *  its own in the same reading: both its lanes go on behind a lane of the last tiles that is full. */
function lanePairs(e: End, ends: End[]): [string[][], string[][]][] {
  const mine = ([0, 1] as const).map((l) => e.tail.map((t) => t.lanes?.[l] ?? [])) as [string[][], string[][]];
  const cut = e.tail.findIndex((t) => !t.lanes);
  const side = cut > 0 ? ends.find((o) => !o.dead && o.tail[0]?.lanes && tile(o.tail[0]) === tile(e.tail[cut]!)) : undefined;
  if (!side) return [mine];
  return mine.filter((l) => l.slice(0, cut).every((i) => i.length)).map((l) => {
    const on = (n: 0 | 1) => [...l.slice(0, cut), ...side.tail.map((t) => t.lanes?.[n] ?? [])].slice(0, e.tail.length);
    return [on(0), on(1)];
  });
}

/** Whether what the machine lacks can come on this line only. */
function onlyHere(e: End, t: Taker, item: string): boolean {
  if (!(t.takes as string[]).includes(item)) return false;
  if (t.only) return true;
  if (t.brings) return t.brings !== 'unknown' && !t.brings.includes(item);
  // not told: its other inserter is known by something the machine has and this line does not hold
  return (t.takes as string[]).some((i) => !t.lacks!.includes(i) && !e.tail.some((x) => x.items.includes(i)));
}

/** A dead end with a lane that stands without a gap from the end past the pickup tile of a starving machine, and there holds only items nobody
 *  on the line uses and no chest has room for: what the machine lacks can never come on it, seen behind or not. */
function packed(e: End, ends: End[]): { jams: Way[]; waiting: Taker[] } {
  if (!e.dead) return { jams: [], waiting: [] };
  // stands: nobody takes it off, or only machines that wait for something else
  const stands = (k: number, i: string) => !e.unknown?.some((u) => u <= k)
    && !e.takers.some((t) => t.on !== undefined && t.on <= k && takesOff(t, i) && (isChest(t) || !t.waiting || !t.lacks?.length || t.lacks.includes(i)));
  const near = e.takers.filter((t) => t.on !== undefined && !isChest(t) && t.lacks?.length && starved(t) && !served(e, t));
  const waiting = new Set<Taker>(), jams: Way[] = [];
  for (const pair of lanePairs(e, ends)) for (const l of [0, 1] as const) {
    const mine = pair[l], other = pair[l ? 0 : 1];
    const gap = mine.findIndex((items, k) => !items.length || !items.every((i) => stands(k, i)));
    const run = mine.slice(0, gap < 0 ? mine.length : gap);
    const foreign = run.map((items, k) => items.every((i) => !used(e, i) && isLost(e, k, i)));
    for (const t of near) {
      // items with a gap on the other lane: it moves, and what is lacked can come on it
      const moving = other.some((x) => x.length) && other.slice(0, t.on! + 1).some((x) => !x.length);
      if (!foreign[t.on!] || moving) continue;
      const first = foreign.lastIndexOf(false, t.on!) + 1, end = foreign.indexOf(false, t.on!), last = (end < 0 ? run.length : end) - 1;
      const elsewhere = (i: string) => other.some((x) => x.includes(i)) || e.tail.some((x, k) => k >= t.on! && x.items.includes(i) && !mine[k]?.includes(i));
      if (last - first + 1 < PACKED || !t.lacks!.some((i) => onlyHere(e, t, i) && !elsewhere(i))) continue;
      waiting.add(t);
      jams.push({ items: run.slice(first, last + 1).flat(), last });
    }
  }
  return { jams, waiting: e.takers.filter((t) => waiting.has(t)) };
}

/** Somebody on the line uses the item: a machine takes it, or a chest holds it up to its red bar. */
const used = (e: End, i: string) => e.takers.some((t) => (!isChest(t) && (t.takes as string[]).includes(i)) || t.barred?.includes(i));

/** The machines on the line that take one of these items. */
function machinesTaking(e: End, items: string[]): number {
  return new Set(e.takers.filter((t) => !isChest(t) && items.some((i) => (t.takes as string[]).includes(i))).map((t) => `${t.x},${t.y}`)).size;
}

/** The first stretch of more than LONG tiles in a row that are to be lifted, when no machine on the line uses them. */
function drainOf(e: End, foreign: string[], last: number): Jam['drain'] {
  if (foreign.some((i) => used(e, i))) return undefined;
  const has = e.tail.slice(0, last + 1).map((t) => t.items.some((i) => foreign.includes(i)));
  const first = has.indexOf(true), end = has.indexOf(false, first), tiles = (end < 0 ? has.length : end) - first;
  return tiles > LONG ? { at: { x: e.tail[first]!.x, y: e.tail[first]!.y }, tiles } : undefined;
}

/** What puts the foreign items on the line; of a chest also who puts them in, though the chest itself may be empty now. */
function sourcesOf(e: End, foreign: string[]): Source[] {
  const has = (s: { items: string[] }) => s.items.some((i) => foreign.includes(i));
  return e.sources.map((s) => (s.fed ? { ...s, fed: s.fed.filter(has) } : s)).filter((s) => has(s) || s.fed?.length);
}

/** Where more of the foreign items lies on the line behind the stretch that is lifted. */
function furtherUp(e: End, foreign: string[], last: number): { from: Pos; to: Pos }[] {
  const lifted = new Set(e.tail.slice(0, last + 1).map(tile)), out: { from: Pos; to: Pos }[] = [];
  for (const { x, y, item } of e.more ?? []) {
    if (!foreign.includes(item) || lifted.has(tile({ x, y }))) continue;
    const run = out.at(-1);
    if (run && Math.abs(run.from.x - x) + Math.abs(run.from.y - y) <= 1) run.from = { x, y };
    else out.push({ from: { x, y }, to: { x, y } });
  }
  return out;
}

/** Blocked (or a lane packed for good, see packed): on one lane an item nobody on the whole line takes (or a wanted one on the wrong lane) stands at the end and keeps back
 *  what a machine fed from the line starves for. An end that feeds nothing is a stub. Of a line not known whole only a dead end is judged. */
export function judge(ends: End[]): Jam[] {
  const out: Jam[] = [];
  for (const e of ends) {
    if (!e.tail.length || !e.takers.length) continue;
    const { jams, waiting } = [onLine, atDeadEnd, (x: End) => packed(x, ends)].map((by) => by(e)).find((r) => r.jams.length) ?? { jams: [], waiting: [] };
    if (!jams.length) continue;
    const foreign = [...new Set(jams.flatMap((j) => j.items))].sort();
    // only the stretch that holds foreign items is lifted
    const last = Math.max(...jams.map((j) => j.last));
    const at = e.tail[0]!, from = e.tail[last]!;
    const partial = e.whole === false;
    const more = furtherUp(e, foreign, last), drain = partial ? undefined : drainOf(e, foreign, last);
    // packs before labs have a text of their own (packJam)
    const items = packJam({ foreign, waiting }) ? [] : foreign.filter((i) => machinesTaking(e, [i]));
    const stay = items.length ? sourcesOf(e, items) : [];
    const kept = new Set(stay.map((s) => tile(s)));
    const sources = sourcesOf(e, foreign.filter((i) => !items.includes(i))).filter((s) => !kept.has(tile(s)));
    const shared = items.length ? { shared: { items, machines: machinesTaking(e, items), sources: stay } } : {};
    out.push({ at: { x: at.x, y: at.y }, from: { x: from.x, y: from.y }, foreign, waiting, sources, ...shared, ...(more.length ? { more } : {}), ...(drain ? { drain } : {}), ...(partial ? { partial } : {}) });
  }
  return out;
}

const place = (p: Pos) => `${p.x}, ${p.y}`;
const bare = (filtered?: boolean) => (filtered === false ? ', no filter' : '');
const feedText = (f: Feed) => `the ${f.name} at ${place(f)} (from the ${f.from} at ${place(f.at)}${bare(f.filtered)})`;
export const sourceText = (s: Source[]) =>
  s.length ? s.slice(0, 3).map((x) => `the ${x.name} at ${place(x)}${x.from ? ` (from ${x.from}${bare(x.filtered)}${x.fed?.length ? `; the chest is filled by ${x.fed.slice(0, 2).map(feedText).join(' and ')}` : ''})` : ''}`).join(' and ') : 'somewhere not seen';

/** A lane of packs the current research does not need, in front of waiting labs: another research needs them again, so
 *  what brings them is not to be stopped, and the lasting cure is a drain. */
export const packJam = (j: Pick<Jam, 'foreign' | 'waiting'>) => j.waiting.every((t) => /lab$/.test(t.name)) && j.foreign.every((i) => i.endsWith('science-pack'));

export const JUNK = `local P = game.get_player(A.player)
` + CHARTED + `local s = P.surface
local kinds = {'transport-belt', 'underground-belt', 'splitter'}
local STATUS = {} for k, v in pairs(defines.entity_status) do STATUS[v] = k end
local WAITS = {no_fuel = true, no_ingredients = true, item_ingredient_shortage = true, missing_science_packs = true}
local function seen(e) local p = e.position return e.type ~= 'entity-ghost' and shown(e) and P.force.is_chunk_visible(s, {math.floor(p.x / 32), math.floor(p.y / 32)}) end
local function tilesOf(e) local b, l = e.bounding_box, {}
  for x = math.floor(b.left_top.x + 0.1), math.ceil(b.right_bottom.x - 0.1) - 1 do for y = math.floor(b.left_top.y + 0.1), math.ceil(b.right_bottom.y - 0.1) - 1 do l[#l + 1] = x .. ',' .. y end end
  return l end
local function key(p) return math.floor(p.x) .. ',' .. math.floor(p.y) end
local function contents(e, into) for i = 1, e.get_max_transport_line_index() do for _, c in ipairs(e.get_transport_line(i).get_contents()) do into[c.name] = true end end return into end
local function names(set) local l = {} for n in pairs(set) do l[#l + 1] = n end table.sort(l) return l end
local function step(e, side)
  local l = {}
  for _, n in ipairs(e.belt_neighbours[side]) do if seen(n) then l[#l + 1] = n end end
  if e.type == 'underground-belt' and e.underground_belt_neighbour and (e.belt_to_ground_type == 'input') == (side == 'outputs') and seen(e.underground_belt_neighbour) then l[#l + 1] = e.underground_belt_neighbour end
  return l
end
-- whole: false when a belt on the way is not seen or the line is longer than cap
local function walk(from, side, cap)
  local got, l, k, whole = {}, {}, 1, true
  for _, e in ipairs(from) do got[e.unit_number] = true l[#l + 1] = e end
  while l[k] and #l <= cap do
    local e = l[k]
    for _, n in ipairs(e.belt_neighbours[side]) do if n.type ~= 'entity-ghost' and not seen(n) then whole = false end end
    local u = e.type == 'underground-belt' and e.underground_belt_neighbour
    if u and not seen(u) then whole = false end
    for _, n in ipairs(step(e, side)) do if not got[n.unit_number] then got[n.unit_number] = true l[#l + 1] = n end end
    k = k + 1
  end
  return l, whole and #l <= cap
end
local function lanesOf(e) local l = {{}, {}}
  for i = 1, e.get_max_transport_line_index() do for _, c in ipairs(e.get_transport_line(i).get_contents()) do l[(i - 1) % 2 + 1][c.name] = true end end
  return {names(l[1]), names(l[2])} end
local function isEnd(e)
  if e.type == 'underground-belt' and e.belt_to_ground_type == 'input' then return false end
  local out = e.belt_neighbours.outputs
  if #out == 0 then return true end
  local t = out[1]
  if #out > 1 or (e.direction - t.direction) % 8 ~= 4 then return false end
  return t.type ~= 'transport-belt' or t.belt_shape == 'straight' -- into the side of a line, not round a corner
end
-- which items the filter of an inserter lets through; nil without a filter
local function filterOf(i)
  if not i.use_filters then return nil end
  local set, only = {}, i.inserter_filter_mode ~= 'blacklist'
  for k = 1, i.filter_slot_count do local f = i.get_filter(k) local n = f and f.name if n then set[type(n) == 'string' and n or n.name] = true end end
  return function(n) return (set[n] == true) == only end, only and set or nil
end
local function through(i, set) local ok = filterOf(i) if not ok then return set end
  local out = {} for n in pairs(set) do if ok(n) then out[n] = true end end return out end
local function isBox(m) return m.type == 'container' or m.type == 'logistic-container' end
-- of a chest: which of these items it has no room for
local function full(d, items)
  local inv, l = isBox(d) and d.get_inventory(defines.inventory.chest), {}
  if not inv then return nil end
  -- a free slot (not one behind the red bar) takes anything; else a slot with a stack that is not whole takes more of its item
  if inv.count_empty_stacks(false, false) > 0 then return l end
  local room = {}
  for k = 1, inv.supports_bar() and math.min(#inv, inv.get_bar() - 1) or #inv do
    local t = inv[k]
    if t.valid_for_read and t.quality.name == 'normal' and t.count < t.prototype.stack_size then room[t.name] = true end
  end
  for _, n in ipairs(items) do if not room[n] then l[#l + 1] = n end end
  return l
end
local function researched()
  local r = P.force.current_research
  if not r then return nil end
  local set = {} for _, i in ipairs(r.research_unit_ingredients) do set[i.name] = true end
  return set
end
-- of a chest with a red bar and no room for more of an item it holds below it
local function barred(d, items)
  local inv, l = isBox(d) and d.get_inventory(defines.inventory.chest), {}
  if not inv or not inv.supports_bar() or inv.get_bar() > #inv then return nil end
  local none = {} for _, n in ipairs(full(d, items)) do none[n] = true end
  for k = 1, inv.get_bar() - 1 do local t = inv[k] if t.valid_for_read and none[t.name] then l[t.name] = true end end
  return names(l)
end
local function takes(d, items)
  if d.type == 'container' or d.type == 'logistic-container' or d.type:find('belt') or d.type == 'splitter' then return 'any' end
  local set, known = {}, false
  local burner = d.prototype.burner_prototype
  if burner then known = true for _, n in ipairs(items) do for _, c in pairs(prototypes.item[n].fuel_categories or {}) do if burner.fuel_categories[c] then set[n] = true end end end end
  if d.type == 'assembling-machine' or d.type == 'rocket-silo' or d.type == 'furnace' then
    local r = d.get_recipe()
    if not r and d.type == 'furnace' then local prev = d.previous_recipe r = prev and prototypes.recipe[type(prev.name) == 'string' and prev.name or prev.name.name] end
    if not r then return nil end -- nobody knows what it will take
    known = true
    for _, i in ipairs(r.ingredients) do if i.type == 'item' then set[i.name] = true end end
  elseif d.type == 'lab' then known = true
    -- the packs of the current research; another one only while it holds fewer than LAB_SPARE. No research: all, and it does not wait
    local need, inv = researched(), d.get_inventory(defines.inventory.lab_input)
    for _, n in ipairs(items) do if n:find('science%-pack$') and (not need or need[n] or inv.get_item_count(n) < ${LAB_SPARE}) then set[n] = true end end
  elseif d.type:find('turret') then known = true for _, n in ipairs(items) do if prototypes.item[n].type == 'ammo' then set[n] = true end end end
  if not known then return 'any' end
  return names(set)
end
-- of what a lab takes, what the current research does not need
local function spare(d, t)
  local need, l = d.type == 'lab' and researched(), {}
  if need and t ~= 'any' then for _, n in ipairs(t) do if not need[n] then l[#l + 1] = n end end end
  return l
end
-- what it is short of now, as its window shows: ingredients below the recipe's amount, an empty fuel slot
local function lacks(d, items)
  local set = {}
  local fuel = d.get_fuel_inventory and d.get_fuel_inventory()
  if d.prototype.burner_prototype and fuel and fuel.get_item_count() < 5 then
    for _, n in ipairs(items) do for _, c in pairs(prototypes.item[n].fuel_categories or {}) do if d.prototype.burner_prototype.fuel_categories[c] then set[n] = true end end end end
  if d.type == 'assembling-machine' or d.type == 'furnace' or d.type == 'rocket-silo' then
    local r = d.get_recipe()
    if not r and d.type == 'furnace' then local prev = d.previous_recipe r = prev and prototypes.recipe[type(prev.name) == 'string' and prev.name or prev.name.name] end
    local input = d.get_inventory(defines.inventory.crafter_input)
    if r and input then for _, i in ipairs(r.ingredients) do if i.type == 'item' and input.get_item_count(i.name) < i.amount then set[i.name] = true end end end
  end
  local need = d.type == 'lab' and researched()
  if need then
    local inv = d.get_inventory(defines.inventory.lab_input)
    for n in pairs(need) do if inv.get_item_count(n) == 0 then set[n] = true end end
  end
  return names(set)
end
local function waits(i, d)
  if WAITS[STATUS[d.status]] then return true end
  -- a hand-fed burner: its inserter finds nothing to bring and the slot runs low
  local fuel = d.get_fuel_inventory and d.get_fuel_inventory()
  return fuel ~= nil and STATUS[i.status] == 'waiting_for_source_items' and fuel.get_item_count() < 5
end
local function box(l) local a
  for _, e in ipairs(l) do local p = e.position a = a or {p.x, p.y, p.x, p.y} a = {math.min(a[1], p.x), math.min(a[2], p.y), math.max(a[3], p.x), math.max(a[4], p.y)} end
  return {{a[1] - 4, a[2] - 4}, {a[3] + 4, a[4] + 4}} end
local function tileSet(l) local t = {} for _, e in ipairs(l) do for _, k in ipairs(tilesOf(e)) do t[k] = true end end return t end
local function products(m, into)
  if m.type == 'container' or m.type == 'logistic-container' then for _, c in ipairs(m.get_inventory(defines.inventory.chest).get_contents()) do into[c.name] = true end
  elseif m.type == 'furnace' or m.type == 'assembling-machine' then
    local r = m.get_recipe()
    if not r and m.type == 'furnace' then local prev = m.previous_recipe r = prev and prototypes.recipe[type(prev.name) == 'string' and prev.name or prev.name.name] end
    if r then for _, p in ipairs(r.products) do into[p.name] = true end end
    local out = m.get_output_inventory() if out then for _, c in ipairs(out.get_contents()) do into[c.name] = true end end
  elseif m.type:find('belt') or m.type == 'splitter' then contents(m, into) end
  return into
end
-- what an inserter moves: what lies at its source or in its hand, as far as its filter lets it
local function moves(i, m)
  local set = products(m, {})
  local hand = i.held_stack
  if hand and hand.valid_for_read then set[hand.name] = true end
  return through(i, set)
end
-- what this inserter brings its machine; nil when that does not show now
local function bringsOf(f)
  local _, only = filterOf(f)
  if only and next(only) then return only end
  local m = f.pickup_target
  local set = m and seen(m) and moves(f, m)
  return set and next(set) and set or nil
end
-- the inserters that fill a chest
local function feeds(c)
  local b, l = c.bounding_box, {}
  for _, f in ipairs(s.find_entities_filtered{type = 'inserter', area = {{b.left_top.x - 2, b.left_top.y - 2}, {b.right_bottom.x + 2, b.right_bottom.y + 2}}}) do
    local m = #l < 4 and seen(f) and f.drop_target == c and f.pickup_target
    if m and seen(m) then l[#l + 1] = {name = f.name, x = f.position.x, y = f.position.y, from = m.name, at = {x = m.position.x, y = m.position.y}, items = names(moves(f, m)), filtered = f.use_filters} end
  end
  return l
end
-- whether a machine waits that takes from these belts
local function anyWaits(l)
  local on = tileSet(l)
  for _, i in ipairs(s.find_entities_filtered{type = 'inserter', area = box(l)}) do
    local d = on[key(i.pickup_position)] and seen(i) and i.drop_target
    if d and shown(d) and waits(i, d) then return true end
  end
  return false
end
local ends = {}
local function readEnd(last)
    local tail, run, all, e, got, straight = {}, {}, {}, last, {}, true
    while e and #tail < 30 and not got[e.unit_number] do
      got[e.unit_number] = true
      local here = contents(e, {})
      if not next(here) then break end
      for n in pairs(here) do all[n] = true end
      if e.type == 'splitter' then straight = false end
      tail[#tail + 1] = {x = e.position.x, y = e.position.y, items = names(here), lanes = straight and lanesOf(e) or nil}
      run[#run + 1] = e
      local back = step(e, 'inputs')
      -- a side-load mixes the lanes: past one, which lane is which is not told
      if #e.belt_neighbours.inputs > 1 then straight = false end
      local nxt = back[1]
      for _, n in ipairs(back) do if n.direction == e.direction then nxt = n end end
      if nxt and nxt.direction ~= e.direction and e.type ~= 'transport-belt' then straight = false end
      e = nxt
    end
    -- takers: on the standing run, and, for an end into the side of a line, along that line
    local up, whole = walk({last}, 'inputs', 400)
    local after, dead = {}, #last.belt_neighbours.outputs == 0
    if not dead then
      local more
      after, more = walk(step(last, 'outputs'), 'outputs', 400)
      whole = whole and more
    end
    local reach = {} for _, x in ipairs(up) do reach[#reach + 1] = x end for _, x in ipairs(after) do reach[#reach + 1] = x end
    -- the other branches behind a splitter: their machines want the items too, but this end does not starve them
    local mine, splits = tileSet(reach), {}
    for _, x in ipairs(up) do if x.type == 'splitter' then splits[#splits + 1] = x end end
    if #splits > 0 then
      local branches, more = walk(splits, 'outputs', 400)
      whole = whole and more
      for _, x in ipairs(branches) do reach[#reach + 1] = x end
    end
    local work = #reach
    -- of a line not known whole only a dead end is judged, by who takes at its last tiles
    if not whole then reach = dead and run or {} end
    if #reach == 0 or not anyWaits(reach) then return work end
    for _, x in ipairs(reach) do contents(x, all) end
    -- who puts onto the line; what a chest among them holds may be just what a machine here waits for
    local upon, sources = tileSet(up), {}
    for _, i in ipairs(s.find_entities_filtered{type = 'inserter', area = box(up)}) do
      local m = seen(i) and upon[key(i.drop_position)] and i.pickup_target
      if m and shown(m) then
        sources[#sources + 1] = {name = i.name, x = i.position.x, y = i.position.y, from = m.name, to = {x = i.drop_position.x, y = i.drop_position.y}, items = names(moves(i, m)), filtered = i.use_filters, fed = isBox(m) and feeds(m) or nil}
        if m.type == 'container' or m.type == 'logistic-container' then products(m, all) end
      end
    end
    local items = names(all)
    local on, takers = tileSet(reach), {}
    local nth, unknown = {}, {}
    for k, x in ipairs(run) do for _, t in ipairs(tilesOf(x)) do nth[t] = k - 1 end end
    for _, i in ipairs(s.find_entities_filtered{type = 'inserter', area = box(reach)}) do
      local k = nth[key(i.pickup_position)]
      -- once a taker is not known, only those at the tail still count
      if i.type ~= 'entity-ghost' and on[key(i.pickup_position)] and (whole or dead and k) then
        local d = seen(i) and i.drop_target
        if not d or not shown(d) then whole = false unknown[#unknown + 1] = k else
          local only, brings = true, {}
          local b = d.bounding_box
          for _, f in ipairs(s.find_entities_filtered{type = 'inserter', area = {{b.left_top.x - 3, b.left_top.y - 3}, {b.right_bottom.x + 3, b.right_bottom.y + 3}}}) do
            if f.drop_target == d and not on[key(f.pickup_position)] then
              only = false
              local more = k and brings and bringsOf(f)
              if more then for n in pairs(more) do brings[n] = true end else brings = nil end
            end
          end
          local here = {}
          for _, belt in ipairs(s.find_entities_filtered{type = kinds, position = i.pickup_position}) do contents(belt, here) end
          local t = takes(d, items)
          if not t then whole = false unknown[#unknown + 1] = k else
            local ok = filterOf(i)
            if ok then
              local l = {}
              for _, n in ipairs(t == 'any' and items or t) do if ok(n) then l[#l + 1] = n end end
              t = l
            end
            takers[#takers + 1] = {name = d.name, x = d.position.x, y = d.position.y, takes = t, full = full(d, items), barred = barred(d, items), brings = k and (brings and names(brings) or 'unknown') or nil, lacks = lacks(d, items), spare = d.type == 'lab' and spare(d, t) or nil, here = names(here), only = only, on = k, waiting = mine[key(i.pickup_position)] == true and waits(i, d)}
          end
        end
      end
    end
    work = work + 8 * #takers -- each looks round its machine
    if #takers > 0 then
      for _, d in ipairs(s.find_entities_filtered{type = 'mining-drill', area = box(up)}) do
        if seen(d) and d.mining_target and upon[key(d.drop_position)] then sources[#sources + 1] = {name = d.name, x = d.position.x, y = d.position.y, items = {d.mining_target.name}} end
      end
      -- where on the line lies what nobody at the tail can take
      local more, lost = {}, {}
      if dead then
        for k, x in ipairs(tail) do for _, n in ipairs(x.items) do
          local wanted = false
          for _, t in ipairs(takers) do if t.on and t.on < k then
            if t.takes == 'any' then wanted = true else for _, w in ipairs(t.takes) do if w == n then wanted = true end end end
          end end
          if not wanted then lost[n] = true end
        end end
        for _, x in ipairs(up) do for n in pairs(contents(x, {})) do if lost[n] and #more < 60 then more[#more + 1] = {x = x.position.x, y = x.position.y, item = n} end end end
      end
      ends[#ends + 1] = {tail = tail, takers = takers, sources = sources, whole = whole, dead = dead, unknown = unknown, more = more}
    end
    return work
end
-- the first read lists the chunks seen now that hold belts
local chunks = A.chunks
if not chunks then
  chunks = {}
  for c in s.get_chunks() do
    if P.force.is_chunk_visible(s, c) and s.count_entities_filtered{area = c.area, type = kinds, force = P.force, limit = 1} > 0 then chunks[#chunks + 1] = {x = c.x, y = c.y} end
  end
end
-- A.budget belts a read, a walked line counted by its length and its takers; the next read goes on behind the chunks done, at belt from
local c, at, work = 1, A.from, 0
while chunks[c] and work < A.budget do
  local cx, cy = chunks[c].x, chunks[c].y
  local belts = s.find_entities_filtered{type = kinds, force = P.force, area = {{cx * 32, cy * 32}, {cx * 32 + 32, cy * 32 + 32}}}
  while belts[at] and work < A.budget do
    local last = belts[at]
    local p = last.position
    at, work = at + 1, work + 1
    if math.floor(p.x / 32) == cx and math.floor(p.y / 32) == cy and seen(last) and isEnd(last) and next(contents(last, {})) then work = work + readEnd(last) end
  end
  if not belts[at] then c, at = c + 1, 1 end
end
return helpers.table_to_json{ends = ends, done = c - 1, from = at, chunks = not A.chunks and chunks or nil}`;

/** Belts gone through in one read, so that no read holds the picture longer than 30 ms. */
const BUDGET = 400;
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []); // an empty Lua table comes as {}

/** All belt ends with standing items where a machine waits, on ground this player can see now. Read a few belt lines at a time. */
export async function beltEnds(b: Bridge, player: string): Promise<End[]> {
  const ends: any[] = [];
  let chunks: Pos[] | undefined, at = 0, from = 1;
  do {
    const r: any = await query(b, JUNK, { player, chunks: chunks?.slice(at, at + 50), from, budget: BUDGET });
    if (!r || !('ends' in r)) throw new Error('the belt end read gave nothing');
    ends.push(...list<any>(r.ends));
    chunks ??= list<Pos>(r.chunks);
    at += r.done;
    from = r.from;
  } while (at < chunks.length);
  return ends.map((e) => ({
    whole: e.whole === true, dead: e.dead === true, unknown: list<number>(e.unknown), more: list<any>(e.more),
    tail: list<any>(e.tail).map((t) => ({ ...t, items: list<string>(t.items), ...(t.lanes ? { lanes: [list<string>(t.lanes[0]), list<string>(t.lanes[1])] as [string[], string[]] } : {}) })),
    takers: list<any>(e.takers).map((t) => ({ ...t, takes: t.takes === 'any' ? 'any' : list<string>(t.takes), lacks: list<string>(t.lacks), here: list<string>(t.here),
      ...(t.full ? { full: list<string>(t.full) } : {}), ...(t.spare ? { spare: list<string>(t.spare) } : {}), ...(t.barred ? { barred: list<string>(t.barred) } : {}), ...(t.brings ? { brings: t.brings === 'unknown' ? 'unknown' as const : list<string>(t.brings) } : {}) })),
    sources: list<any>(e.sources).map((s) => ({ ...s, items: list<string>(s.items), ...(s.fed ? { fed: list<any>(s.fed).map((f) => ({ ...f, items: list<string>(f.items) })) } : {}) })),
  }));
}
