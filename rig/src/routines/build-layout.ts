// Routine build_layout (plain code, no model): builds a ready-made plan of docs/layouts group by group with build_plan. It first looks
// (a dry run of every group) at what stands, skips that, and stops at the first group that does not stand in full, so the same call
// goes on after a stop, a death or a restart. A group that lies in the construction square of a powered network with construction
// robots is drawn as ghosts with robot_build; only what that routine does not draw (undergrounds) and the other groups are built by
// hand, all of it before the first ghost, so that the robots' pipes never wall the body in. The plan comes from the repository,
// never from the game. A row may carry settings (filter, slots, modules, requests): they are set right after the entities of its group
// stand, by the same gestures as the single tools; one that is right already costs no click, so the next call does what is open.
// No group is begun while a filter of an earlier one is not known to be right; the other settings hold up nothing.
import { readdirSync, readFileSync } from 'node:fs';
import { checkNamed } from '../layout-check.ts';
import { buildPlan, planSeconds, MAX_ENTRIES, type PlanEntry, type PlanHands, type PlanResult, type Problem } from './build-plan.ts';
import { FILTER_LUA, nearby, query, type Box, type Item, type Pos, type ShownFilter } from '../senses.ts';
import { cleanup, endingSoon, endWanted, runningSignal, stopReason, type StopReason } from '../cancel.ts';
import { limitChest, type LimitHands } from '../chest-limit.ts';
import { setItemFilter, type FilterHands } from '../item-filter.ts';
import { isModule } from '../module-slots.ts';
import { CIRCLE_LUA } from '../request-why.ts';
import { chestRequest } from './chest-request.ts';
import { SLOTS_LUA, type RequestHands } from './request-window.ts';
import { robotBuild, type RobotBuildHands, type RobotBuildOptions, type RobotBuildResult } from './robot-build.ts';
import { itemOf, networksAt, readRobots, type RobotView } from '../robots.ts';
import type { Looks } from '../looks.ts';
import { dirOf, type Dir } from '../build.ts';
import type { Player } from '../player.ts';

export const BUILD_LAYOUT = { name: 'build_layout', version: 4 } as const;
export const DEFAULT_GROUPS = 6;
/** The largest area (tiles) whose ghosts one robot_build call draws: it has to fit on one map picture. */
const BATCH_SPAN = 50;
const LIST = 8;
/** What lies in every plan in numbers: counted, but no places are named for it. */
const PLENTY = /(belt|splitter|inserter|pole|chest|rail|pipe|pipe-to-ground)$|^substation$/;
const PLACES_NAMED = 8;
const GHOSTS_FIRST = 'first look at your ghosts and at what stands already (stands_at): construction robots may have set parts from the landing pad or the chests into them. Only then fetch or craft what is still missing';
/** robot_build draws no undergrounds and no rails. */
const BY_HAND = /(underground-belt|pipe-to-ground)$|rail/;
/** Built by hand also in a robot group: what robot_build does not draw, a splitter (it goes into a standing belt), and a boiler
 *  (measured: its 3 by 2 ghost came out the other way round, which robot_build does not mend). */
const byHandOnly = (name: string) => BY_HAND.test(name) || name.endsWith('splitter') || name === 'boiler';
const PRIMING = /priming pipe/i;
const WORKS = ['working', 'full_output'];
const RELAY_MS = 20_000;
/** One call starts no further group that would likely end after this. */
export const LAYOUT_SECONDS = 420;
const DIRS = ['north', 'east', 'south', 'west'];
const NAME = /^[a-z0-9-]+$/;
const DIR = new URL('../../../docs/layouts/', import.meta.url);

/** How long one call waits for the robots at a group whose filters come before the next group. */
const FILTER_WATCH = 45;
/** Within this many tiles a click opens the entity without a walk; a walk to it may take so long, and after so many failed ones no further is tried. */
const REACH = 9, WALK_MS = 30_000, WALKS = 2;
/** The longest one setting may take: the walk to it, then 15 s for the gesture. */
const SETTING_SECONDS = WALK_MS / 1000 + 15;

/** In the order they are set within a group. */
const KINDS = ['filter', 'slots', 'modules', 'requests'] as const;
/** What a row says about its entity besides place and recipe. entry: its index in the group. item: of a filter, a request or a module; count: open slots, pieces asked for, modules. */
export type Setting = { entry: number; kind: (typeof KINDS)[number]; item?: string; count?: number };
export type Group = { name: string; note?: string; entities: PlanEntry[]; settings?: Setting[] };
export type Layout = { name: string; surface: string; groups: Group[] };

/** The settings of one row, checked. */
function settingsOf(e: Record<string, unknown>, entry: number, bad: (why: string) => never): Setting[] {
  const name = e.name as string, out: Setting[] = [];
  const items = (field: string, ok: (item: string) => boolean = () => true): [string, number][] => {
    const m = e[field];
    if (typeof m !== 'object' || m === null || Array.isArray(m) || !Object.entries(m).every(([i, n]) => NAME.test(i) && ok(i) && Number.isInteger(n) && (n as number) > 0)) bad(`${field} must be item names with whole numbers above 0`);
    return Object.entries(m as Record<string, number>);
  };
  if (e.filter !== undefined) {
    if (typeof e.filter !== 'string' || !NAME.test(e.filter) || !name.endsWith('inserter')) bad('filter is one item name, on an inserter');
    out.push({ entry, kind: 'filter', item: e.filter as string });
  }
  if (e.slots !== undefined) {
    if (!Number.isInteger(e.slots) || (e.slots as number) < 0 || !name.endsWith('chest')) bad('slots is a whole number, on a chest');
    out.push({ entry, kind: 'slots', count: e.slots as number });
  }
  if (e.modules !== undefined) for (const [item, count] of items('modules', isModule)) out.push({ entry, kind: 'modules', item, count });
  if (e.requests !== undefined) {
    if (name !== 'requester-chest' && name !== 'buffer-chest') bad('requests stand on a requester or buffer chest');
    for (const [item, count] of items('requests')) out.push({ entry, kind: 'requests', item, count });
  }
  return out;
}

/** The settings a file lists for itself instead of in the rows: chest_requests and chest_limits by place, modules by machine. A text there is a remark. Gives the row with them. */
function rowsWith(d: Record<string, unknown>, bad: (why: string) => never): (e: Record<string, unknown>) => Record<string, unknown> {
  const by = new Map<string, Record<string, unknown>>();
  for (const [list, from, to] of [['chest_requests', 'request', 'requests'], ['chest_limits', 'slots', 'slots']] as const) {
    if (!Array.isArray(d[list])) continue;
    for (const r of d[list] as Record<string, unknown>[]) by.set(`${r.x},${r.y}`, { ...by.get(`${r.x},${r.y}`), [to]: r[from] });
  }
  const mods = (typeof d.modules === 'object' && d.modules !== null ? d.modules : {}) as Record<string, unknown>;
  const chests = new Set((d.groups as { entities?: { name?: unknown; x: number; y: number }[] }[]).flatMap((g) => (Array.isArray(g?.entities) ? g.entities : []).filter((e) => String(e?.name).endsWith('chest')).map((e) => `${e.x},${e.y}`)));
  for (const at of by.keys()) if (!chests.has(at)) bad(`chest_requests or chest_limits name ${at}, where no chest is planned`);
  return (e) => ({ ...(typeof e?.name === 'string' && mods[e.name] ? { modules: mods[e.name] } : {}), ...(String(e?.name).endsWith('chest') ? by.get(`${e.x},${e.y}`) : {}), ...e });
}

/** Checks the form of a plan file and gives it as build_plan reads it (type: input/output becomes underground). Throws with the fault. */
export function parseLayout(data: unknown, name: string): Layout {
  const bad = (why: string): never => { throw new Error(`layout ${name}: ${why}`); };
  const d = data as { surface?: unknown; groups?: unknown };
  if (typeof d?.surface !== 'string' || !Array.isArray(d.groups) || !d.groups.length) bad('needs a surface and groups');
  const row = rowsWith(d as Record<string, unknown>, bad);
  const groups = (d.groups as Record<string, unknown>[]).map((g, k): Group => {
    const where = `group ${k + 1}`;
    if (typeof g?.name !== 'string' || !g.name || (g.note !== undefined && typeof g.note !== 'string')) bad(`${where} needs a name, and a note is text`);
    if (!Array.isArray(g.entities) || !g.entities.length || g.entities.length > MAX_ENTRIES) bad(`${where} needs 1 to ${MAX_ENTRIES} entities`);
    const entities = (g.entities as Record<string, unknown>[]).map((e, j): PlanEntry => {
      const at = `${where}, entry ${j + 1}`;
      const half = (v: unknown) => typeof v === 'number' && Number.isInteger(v * 2);
      if (typeof e?.name !== 'string' || !NAME.test(e.name)) bad(`${at}: not an entity name`);
      if (!half(e.x) || !half(e.y)) bad(`${at}: x and y must be whole or half tiles`);
      if (e.direction !== undefined && !DIRS.includes(e.direction as string)) bad(`${at}: unknown direction`);
      if (e.recipe !== undefined && (typeof e.recipe !== 'string' || !NAME.test(e.recipe))) bad(`${at}: not a recipe name`);
      const under = /underground-belt$/.test(e.name as string);
      if (under ? (e.type !== 'input' && e.type !== 'output') || !e.direction : e.type !== undefined) bad(`${at}: an underground belt, and only it, needs type input or output and a direction`);
      return { name: e.name as string, x: e.x as number, y: e.y as number, ...(e.direction ? { direction: e.direction as Dir } : {}),
        ...(e.recipe ? { recipe: e.recipe as string } : {}), ...(under ? { underground: e.type as 'input' | 'output' } : {}) };
    });
    const settings = (g.entities as Record<string, unknown>[]).flatMap((e, j) => settingsOf(row(e), j, (why) => bad(`${where}, entry ${j + 1}: ${why}`)));
    return { name: g.name as string, ...(g.note ? { note: g.note as string } : {}), entities, ...(settings.length ? { settings } : {}) };
  });
  return { name, surface: d.surface as string, groups };
}

const loaded = new Map<string, Layout>();
export const layoutNames = (): string[] => readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
/** The plan of that name, read and checked once; null: there is none. */
export function loadLayout(name: string): Layout | null {
  if (!NAME.test(name) || !layoutNames().includes(name)) return null;
  let l = loaded.get(name);
  if (!l) loaded.set(name, l = parseLayout(JSON.parse(readFileSync(new URL(`${name}.json`, DIR), 'utf8')), name));
  return l;
}
/** The plan moved by whole tiles (a copy: the loaded plan is shared). The settings go by entry index and move along. */
export function movedLayout(l: Layout, by: Pos): Layout {
  return by.x || by.y ? { ...l, groups: l.groups.map((g) => ({ ...g, entities: g.entities.map((e) => ({ ...e, x: e.x + by.x, y: e.y + by.y })) })) } : l;
}
/** What a plan makes, in one line. */
export function layoutLine(l: Layout): string {
  const all = l.groups.flatMap((g) => g.entities);
  const makes = [...new Set(all.flatMap((e) => e.recipe ?? []))];
  return `${l.name}: on ${l.surface}, ${makes.length ? `runs ${makes.join(', ')}` : 'no recipes'} (${all.length} entities in ${l.groups.length} groups)`;
}

/** What a player reads of those settings on one entity. No limit: no red X. no_tick: a requester chest that asks for something and does not take from buffer chests, though nothing would go round in a circle. */
export type RowState = { filter?: ShownFilter; limit?: number; requests?: { name: string; count: number }[]; no_tick?: boolean; modules?: { empty: number; items?: Item[] } };
const ROWS = FILTER_LUA + SLOTS_LUA + CIRCLE_LUA + `local P = game.get_player(A.player)
local out = {}
for i, c in ipairs(A.list) do
  out[i] = false
  local e = P.force.is_chunk_visible(P.surface, {math.floor(c.x / 32), math.floor(c.y / 32)}) and P.surface.find_entities_filtered{position = {c.x, c.y}, radius = 0.1, name = c.name, force = P.force, limit = 1}[1]
  if e then
    local o = {filter = e.type == 'inserter' and shownFilter(e) or nil}
    if e.type == 'container' or e.type == 'logistic-container' then
      local v = e.get_inventory(defines.inventory.chest)
      if v and v.supports_bar() and v.get_bar() <= #v then o.limit = v.get_bar() - 1 end
    end
    local mode = e.type == 'logistic-container' and e.prototype.logistic_mode
    if mode == 'requester' or mode == 'buffer' then
      o.requests = {}
      for _, s in ipairs(e.get_logistic_sections().sections) do
        if s.active then for _, r in ipairs(slots(s)) do if r.plain then o.requests[#o.requests+1] = {name = r.name, count = r.min} end end end
      end
      o.no_tick = mode == 'requester' and #o.requests > 0 and not e.request_from_buffers and not circle(e) or nil
    end
    local m = e.get_module_inventory()
    if m and #m > 0 then o.modules = {empty = m.count_empty_stacks(), items = m.get_contents()} end
    out[i] = o
  end
end
return helpers.table_to_json(out)`;
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
/** The settings of these entities, the map or the body being there; undefined: not in sight, or it does not stand. */
export async function readRows(h: Pick<Player, 'bridge' | 'name'>, rows: { name: string; x: number; y: number }[]): Promise<(RowState | undefined)[]> {
  const r = arr<RowState | false>(await query(h.bridge, ROWS, { player: h.name, list: rows.map(({ name, x, y }) => ({ name, x, y })) }));
  return rows.map((_, i) => { const s = r[i]; return s ? { ...s, ...(s.requests ? { requests: arr(s.requests) } : {}), ...(s.modules ? { modules: { ...s.modules, items: arr(s.modules.items) } } : {}) } : undefined; });
}
/** How much of a setting is still to do; 0: it is right. Module slots that are full with others count as right: somebody chose them. */
export function lacks(s: Setting, now: RowState): number {
  if (s.kind === 'filter') return now.filter?.mode === 'whitelist' && now.filter.items?.length === 1 && now.filter.items[0] === s.item ? 0 : 1;
  if (s.kind === 'slots') return now.limit === s.count ? 0 : 1;
  if (s.kind === 'requests') return !now.no_tick && now.requests?.some((r) => r.name === s.item && r.count === s.count) ? 0 : 1;
  const has = (now.modules?.items ?? []).filter((i) => i.name === s.item).reduce((n, i) => n + i.count, 0);
  return now.modules ? Math.max(0, Math.min(s.count! - has, now.modules.empty)) : s.count!;
}

export type LayoutHands = PlanHands & Pick<Player, 'freeSlots' | 'insertInto'>;
type Done = { ok: boolean; reason?: string };
export type LayoutOptions = {
  name: string; from?: string; groups?: number; dryRun?: boolean; signal?: AbortSignal;
  /** Build the whole plan this many whole tiles away; the same on every call. A dry run of a moved plan also lists in failed what the game refuses. */
  offset?: Pos;
  now?: () => number; build?: typeof buildPlan; /** For tests: this plan instead of the file. */ layout?: Layout;
  /** The belts standing around a place (a read of what is on screen). */
  beltsAt?: (at: Pos) => Promise<{ name: string; position: Pos; direction: number }[]>;
  /** The robot networks (the look_robots read), the map having been looked at on the site. */
  robots?: (site: Box) => Promise<RobotView>;
  draw?: typeof robotBuild;
  /** Whether a teammate's claim lies on one of these, and whose: such a robot group gets no ghosts. */
  claimed?: (entities: PlanEntry[]) => Promise<{ owner?: string } | undefined>;
  /** As robot_build's: told of the ghosts before they are drawn. */
  drawing?: RobotBuildOptions['drawing'];
  /** Whether that machine of the plan works, as its hover panel says; undefined: could not be read. */
  working?: (e: PlanEntry) => Promise<boolean | undefined>;
  /** The settings that stand, and the gestures of set_filter, limit_chest and chest_request: the tool gives the guarded ones. */
  rows?: (rows: PlanEntry[]) => Promise<(RowState | undefined)[]>;
  setFilter?: (e: { name: string; position: Pos }, item: string) => Promise<Done>;
  limit?: (e: { name: string; position: Pos }, slots: number) => Promise<Done>;
  request?: (e: { name: string; position: Pos }, item: string, count: number) => Promise<Done>;
};
export type GroupAt = { group: number; name: string; note?: string };
export type Part = { item: string; count: number; have: number };
export type LayoutResult = {
  ok: boolean; reason?: string; layouts?: string[];
  /** Group numbers, as "1-4, 7". drawn: ghosts for the robots, not all standing yet. */ standing?: string; open?: string; drawn?: string;
  /** Groups for the robots left alone for a teammate's claim. */ claimed?: { group: number; name: string; owner?: string }[];
  /** Priming groups that are not built because both refineries work. */ left_out?: string;
  /** Groups two looks could not read; nothing was done there. */ not_seen?: string;
  /** What drawn ghosts wait for, as robot_build says it. */ waits?: string[]; notes?: string[];
  /** Only for a layout that stands in part: how many of each kind stand and do not (a ghost or nothing: this call does not tell them apart), and where the machines stand. */
  stands?: Record<string, number>; not_standing?: Record<string, number>; stands_at?: string[]; next_step?: string;
  /** Entities placed by this call, by name. */ placed?: Record<string, number>;
  at_group?: GroupAt; failed?: Problem[]; missing?: Record<string, number>;
  /** What the bag must hold for the open groups built by hand, for each item it is short of (bag_request item and count). */
  parts?: Part[];
  /** What the robot network lacks for the open groups the robots build. */
  network?: Part[];
  /** Only for a plan with settings. set: done by this call. open: all that are not right yet, those of entities that do not stand included.
   *  not_set: the open ones on standing groups, by name with the reason. not_read: why nothing is known of them. */
  settings?: { set?: number; open: number; not_set?: string[] } | { not_read: string };
  next?: GroupAt; interrupted?: string;
};

export function ranges(n: number[]): string {
  const out: string[] = [];
  for (let i = 0, j = 0; i < n.length; i = j + 1) {
    for (j = i; n[j + 1] === n[j]! + 1; j++);
    out.push(i === j ? `${n[i]}` : `${n[i]}-${n[j]}`);
  }
  return out.join(', ') || 'none';
}
const textOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)) || 'unknown error';
const tally = (names: string[], into: Record<string, number> = {}) => { for (const n of names) into[n] = (into[n] ?? 0) + 1; return into; };
/** The two tiles a splitter covers. */
const tilesOf = (e: PlanEntry): Pos[] => (e.direction === 'east' || e.direction === 'west'
  ? [{ x: e.x, y: e.y - 0.5 }, { x: e.x, y: e.y + 0.5 }] : [{ x: e.x - 0.5, y: e.y }, { x: e.x + 0.5, y: e.y }]);

export async function buildLayout(h: LayoutHands, o: LayoutOptions): Promise<LayoutResult> {
  const found = o.layout ?? loadLayout(o.name);
  if (!found) return { ok: false, reason: `there is no layout "${o.name}"`, layouts: layoutNames().map((n) => layoutLine(loadLayout(n)!)) };
  const by = o.offset ?? { x: 0, y: 0 };
  if (!Number.isInteger(by.x) || !Number.isInteger(by.y)) return { ok: false, reason: 'the offset is whole tiles' };
  const layout = movedLayout(found, by), refused: Problem[] = [];
  const { groups } = layout;
  const wanted = (o.from ?? '').trim().toLowerCase();
  let start = 0;
  if (wanted) {
    start = /^\d+$/.test(wanted) ? Number(wanted) - 1 : groups.findIndex((g) => g.name.toLowerCase() === wanted);
    if (!groups[start]) return { ok: false, reason: `no group "${o.from}": give 1 to ${groups.length} or a name (${groups.map((g) => g.name).join('; ')})` };
  }
  const build = o.build ?? buildPlan, now = o.now ?? Date.now, t0 = now();
  const late = (seconds: number) => (now() - t0) / 1000 + seconds > LAYOUT_SECONDS;
  const beltsAt = o.beltsAt ?? ((at: Pos) => nearby(h.bridge, h.name, 1.2, { center: at, types: ['transport-belt'], limit: 10, resources: false }));
  const robots = o.robots ?? (async (site: Box) => {
    await h.looks.map(site, { refresh: true }); // the gesture the read goes with
    const v = await readRobots(h.bridge, h.name, 0);
    await h.closeMap();
    return v;
  });
  const draw = o.draw ?? robotBuild;
  const working = async (e: PlanEntry) => { try { return await (o.working ?? hovered)(e); } catch { return undefined; } };
  const hovered = (async (e: PlanEntry) => {
    const target = { name: e.name, position: { x: e.x, y: e.y } };
    const looks = h.looks as unknown as Pick<Looks, 'at' | 'atOnMap'>;
    let seen = await looks.at(target, { refresh: true });
    if (!seen.ok) seen = await looks.atOnMap(target);
    return seen.ok ? WORKS.includes(seen.value.status ?? '') : undefined;
  });
  const signal = o.signal ? { signal: o.signal } : {};
  const info = (k: number): GroupAt => ({ group: k + 1, name: groups[k]!.name, ...(groups[k]!.note ? { note: groups[k]!.note } : {}) });
  const standing = new Set<number>(), stands: Set<number>[] = [], placed: string[] = [];
  const unseen = new Set<number>(), leftOut = new Set<number>(), drawn = new Set<number>(), notes: string[] = [], waits: string[] = [];
  const all = groups.map((_, k) => k);
  const said = (set: Iterable<number>) => ranges([...set].sort((a, b) => a - b).map((k) => k + 1));
  let network: Part[] = [];
  const held = new Map<number, NonNullable<LayoutResult['claimed']>[number]>();
  const claimedNow = async (k: number) => {
    const c = await o.claimed?.(groups[k]!.entities);
    if (c) held.set(k, { group: k + 1, name: groups[k]!.name, ...(c.owner ? { owner: c.owner } : {}) });
    else held.delete(k);
    return !!c;
  };

  // ----- the settings of the rows -----
  const carries = groups.some((g) => g.settings);
  const states = new Map<PlanEntry, RowState>(), whyNot = new Map<Setting, string>();
  let settled = 0, lostWalks = 0, notRead = '';
  const rowOf = (k: number, s: Setting) => groups[k]!.entities[s.entry]!;
  const lack = (k: number, s: Setting): number => { const now = states.get(rowOf(k, s)); return now ? lacks(s, now) : s.count || 1; };
  const openSettings = (k: number): Setting[] => (groups[k]!.settings ?? []).filter((s) => lack(k, s) > 0);
  /** The filters of a group are set before the next group is begun (waitsFor): no belt may run past an inserter that takes everything. */
  const filters = (k: number) => !!groups[k]!.settings?.some((s) => s.kind === 'filter');
  const readStates = async (ks: number[]): Promise<void> => {
    const rows = [...new Set(ks.flatMap((k) => (groups[k]!.settings ?? []).map((s) => rowOf(k, s))))];
    if (!rows.length) return;
    const now = await (o.rows ?? ((list: PlanEntry[]) => readRows(h, list)))(rows);
    rows.forEach((e, i) => { if (now[i]) states.set(e, now[i]); else states.delete(e); });
  };
  const wordsOf = (k: number, s: Setting): string => {
    const e = rowOf(k, s), what = s.kind === 'filter' ? `filter ${s.item}` : s.kind === 'slots' ? `limit ${s.count} slots` : s.kind === 'modules' ? `${lack(k, s)} ${s.item}` : `request ${s.count} ${s.item}`;
    const why = whyNot.get(s) ?? (states.has(e) ? '' : 'not in sight');
    return `${e.name} at ${e.x}, ${e.y}: ${what}${why ? ` (${why})` : ''}`;
  };
  const stopped = (): StopReason | undefined => stopReason(o.signal ?? runningSignal()) ?? (endWanted() ? 'takeover' : undefined);
  /** One setting: near it, then the gesture of the single tool, which reads it back in the open window. */
  const setOne = async (k: number, s: Setting): Promise<Done> => {
    const e = rowOf(k, s), it = { name: e.name, position: { x: e.x, y: e.y } }, held = await o.claimed?.([e]);
    if (held) return { ok: false, reason: `a teammate's ground${held.owner ? `: ${held.owner}` : ''}` };
    const me = await h.self();
    if (s.kind === 'modules' && !me.inventory.some((i) => i.name === s.item && i.count > 0)) return { ok: false, reason: 'none in your bag: bag_request' };
    if (Math.hypot(me.position.x - e.x, me.position.y - e.y) > REACH) {
      if (lostWalks >= WALKS) return { ok: false, reason: 'not reached' };
      const w = await h.walkTo({ x: e.x, y: e.y + 2 }, 3, WALK_MS);
      if (!w.ok) { lostWalks++; return { ok: false, reason: `not reached: ${w.reason}` }; }
    }
    if (s.kind === 'filter') return o.setFilter ? o.setFilter(it, s.item!) : setItemFilter(h as unknown as FilterHands, it, { items: [s.item!], mode: 'whitelist' });
    if (s.kind === 'slots') return o.limit ? o.limit(it, s.count!) : limitChest(h as unknown as LimitHands, it, s.count!);
    if (s.kind === 'requests') return o.request ? o.request(it, s.item!, s.count!) : chestRequest(h as unknown as RequestHands, { name: e.name, at: it.position, item: s.item!, count: s.count! });
    if (!states.has(e)) await readStates([k]); // out of sight before the walk: how many are in it already
    const need = lack(k, s), have = me.inventory.reduce((n, i) => n + (i.name === s.item ? i.count : 0), 0);
    if (!need) return { ok: true };
    const r = await h.insertInto(it, s.item!, Math.min(need, have));
    return r.ok && have < need ? { ok: false, reason: `only ${have} in your bag: bag_request` } : r;
  };
  /** Why group k may not be begun: the inserters of earlier groups whose filter is not known to be right. The power is free of this: it is built first and carries no belt. */
  const waitsFor = (k: number): { at: number; reason: string } | undefined => {
    const words: string[] = [];
    let at: number | undefined;
    for (const j of all.filter((j) => j < k && !isPower(k) && filters(j) && !leftOut.has(j))) {
      const owner = held.get(j)?.owner;
      const whole = unseen.has(j) ? 'was not seen' : !standing.has(j) ? (held.has(j) ? `is a teammate's ground${owner ? `: ${owner}` : ''}` : 'does not stand yet') : notRead ? `has filters that could not be read: ${notRead}` : '';
      const list = (whole ? groups[j]!.settings! : openSettings(j)).filter((s) => s.kind === 'filter');
      if (!list.length) continue;
      at ??= j;
      const more = list.length > LIST ? [`${list.length - LIST} more`] : [];
      words.push(whole ? `${[...list.slice(0, LIST).map((s) => rowOf(j, s)).map((e) => `${e.name} at ${e.x}, ${e.y}`), ...more].join('; ')}: group ${j + 1} ${whole}` : [...list.slice(0, LIST).map((s) => wordsOf(j, s)), ...more].join('; '));
    }
    return at === undefined ? undefined : { at, reason: `${words.join('; ')}. No belt may run past an unset filter: group ${k + 1} was not begun. Mend that, then call again${at < start && !standing.has(at) ? ` with from "${at + 1}"` : ''}` };
  };
  /** Sets what is open in a group that stands. One that cannot be set is named and stays for the next call. Why it ended early, if it did. */
  const settle = async (k: number): Promise<StopReason | 'time' | undefined> => {
    if (notRead || !groups[k]!.settings) return undefined;
    const read = async () => { try { await readStates([k]); } catch (e) { notRead = textOf(e); } return !notRead; };
    if (!await read()) return stopped();
    const tried: Setting[] = [];
    let end: StopReason | 'time' | undefined;
    for (const kind of KINDS) {
      const left = openSettings(k).filter((s) => s.kind === kind);
      while (left.length && !end) {
        end = stopped() ?? (late(SETTING_SECONDS) ? 'time' : undefined);
        if (end) break;
        const me = (await h.self()).position, far = (s: Setting) => Math.hypot(rowOf(k, s).x - me.x, rowOf(k, s).y - me.y);
        const s = left.sort((a, b) => far(a) - far(b)).shift()!;
        tried.push(s);
        whyNot.delete(s);
        let r: Done;
        try { r = await setOne(k, s); } catch (e) { r = { ok: false, reason: e instanceof Error ? e.message : String(e) }; }
        if (!r.ok) whyNot.set(s, r.reason ?? 'not set');
      }
    }
    if (tried.length && !await read()) return end ?? stopped();
    for (const s of tried) if (!lack(k, s)) { settled++; whyNot.delete(s); } else if (!whyNot.has(s)) whyNot.set(s, states.has(rowOf(k, s)) ? 'it does not show after it was set' : 'not in sight after it was set');
    return end ?? stopped();
  };
  const settingsNow = (): Pick<LayoutResult, 'settings'> => {
    if (!carries) return {};
    if (notRead) return { settings: { not_read: notRead } };
    const ks = all.filter((k) => !leftOut.has(k)), on = ks.filter((k) => standing.has(k)).flatMap((k) => openSettings(k).map((s) => wordsOf(k, s)));
    return { settings: { ...(settled ? { set: settled } : {}), open: ks.flatMap(openSettings).length, ...(on.length ? { not_set: [...on.slice(0, LIST), ...(on.length > LIST ? [`and ${on.length - LIST} more`] : [])] } : {}) } };
  };
  /** What of the plan stands, when it stands in part; groups that were not seen are not counted. lacking: the result names missing parts. */
  const partly = (lacking: boolean): Partial<LayoutResult> => {
    const there: PlanEntry[] = [], not: string[] = [];
    for (const k of all.filter((k) => !leftOut.has(k) && !unseen.has(k))) groups[k]!.entities.forEach((e, i) => { if (stands[k]?.has(i)) there.push(e); else not.push(e.name); });
    if (!there.length || !not.length) return {};
    const count = tally(there.map((e) => e.name));
    // the rarest kind first, one of each in turn: a few foundries are not hidden behind many furnaces
    const kinds = Object.keys(count).filter((n) => !PLENTY.test(n)).sort((a, b) => count[a]! - count[b]!).map((n) => there.filter((e) => e.name === n));
    const at: string[] = [];
    for (let i = 0; at.length < PLACES_NAMED && kinds.some((l) => i < l.length); i++) for (const l of kinds) if (i < l.length && at.length < PLACES_NAMED) at.push(`${l[i]!.name} at ${l[i]!.x}, ${l[i]!.y}`);
    return { stands: count, not_standing: tally(not), ...(at.length ? { stands_at: at } : {}), ...(lacking ? { next_step: GHOSTS_FIRST } : {}) };
  };
  const result = (more: Partial<LayoutResult>): LayoutResult => {
    const open = all.filter((k) => !standing.has(k) && !leftOut.has(k)), ghosts = [...drawn].filter((k) => !standing.has(k));
    const reason = notRead && !more.reason?.includes(notRead) ? [more.reason, `the settings could not be read: ${notRead}`].filter(Boolean).join('; ') : more.reason;
    return { ok: true, standing: said(standing), open: said(open), ...partly(!!(more.parts?.length || more.missing || network.length)),
      ...(ghosts.length ? { drawn: said(ghosts) } : {}), ...(leftOut.size ? { left_out: said(leftOut) } : {}), ...(unseen.size ? { not_seen: said(unseen) } : {}),
      ...(waits.length ? { waits: waits.slice(0, LIST) } : {}), ...(network.length ? { network } : {}), ...(held.size ? { claimed: [...held.values()] } : {}), ...(notes.length ? { notes } : {}),
      ...(placed.length ? { placed: tally(placed) } : {}), ...settingsNow(), ...(open.length ? { next: info(open.find((k) => k >= start) ?? open[0]!) } : {}), ...more, ...(reason ? { reason } : {}) };
  };
  /** The entries of a group that do not stand. */
  const missingOf = (k: number) => groups[k]!.entities.filter((_, i) => !stands[k]!.has(i));
  const short = (need: Record<string, number>, have: Map<string, number>): Part[] =>
    Object.entries(need).map(([item, count]) => ({ item, count, have: Math.max(0, have.get(item) ?? 0) })) /* a network counts below 0 for what robots have spoken for */.filter((p) => p.have < p.count);
  const counted = (list: { name: string; count: number }[]) => list.reduce((m, s) => m.set(s.name, (m.get(s.name) ?? 0) + s.count), new Map<string, number>());

  /** The robot networks as last looked at. */
  let view: RobotView | null = null;
  const isPower = (k: number) => groups[k]!.entities.some((e) => e.name === 'roboport');
  /** The robots build this group: every entry lies in the square of a powered roboport of a network with construction robots. */
  const reached = (k: number) => !isPower(k) && !!view && groups[k]!.entities.every((e) => networksAt(view!, e).some((n) => n.construction.all > 0));
  const lookRobots = async () => {
    const list = groups.flatMap((g) => g.entities);
    const site = { left_top: { x: Math.min(...list.map((e) => e.x)) - 2, y: Math.min(...list.map((e) => e.y)) - 2 },
      right_bottom: { x: Math.max(...list.map((e) => e.x)) + 2, y: Math.max(...list.map((e) => e.y)) + 2 } };
    try { view = await robots(site); } catch (e) {
      view = null;
      notes.push(`the robot network could not be read (${e instanceof Error ? e.message : String(e)}): built by hand`);
    }
  };
  const lackInNetwork = () => {
    const need: Record<string, number> = {}, stock = new Map<number, Map<string, number>>();
    for (const k of all.filter((k) => !standing.has(k) && !leftOut.has(k) && !unseen.has(k) && reached(k))) {
      for (const e of missingOf(k).filter((e) => !byHandOnly(e.name))) {
        for (const n of networksAt(view!, e)) stock.set(n.id, counted(n.items));
        tally([itemOf(e.name)], need);
      }
    }
    const have = new Map<string, number>();
    for (const m of stock.values()) for (const [item, n] of m) have.set(item, (have.get(item) ?? 0) + n);
    network = short(need, have);
  };

  try {
    const here = (await h.self() as { surface?: string }).surface;
    if (here && here !== layout.surface) return { ok: false, reason: `this layout is for ${layout.surface}, you are on ${here}` };
    // ----- what stands already: build_plan's own look, nothing touched -----
    for (const [k, g] of groups.entries()) {
      let why = '';
      for (let tried = 0; tried < 2; tried++) {
        try {
          const r = await build(h, { entities: g.entities, dryRun: true, ...signal });
          if (r.ok && r.interrupted) return { ok: false, reason: 'stopped while looking: call again', interrupted: r.interrupted };
          if (!r.ok && !r.reason.startsWith('not started')) { why = r.reason; continue; }
          stands[k] = new Set(r.already.map((a) => a.index));
          if (!r.ok) refused.push(...r.failed);
          why = '';
          break;
        } catch (e) { why = e instanceof Error ? e.message : String(e); }
      }
      if (why) { unseen.add(k); stands[k] = new Set(); notes.push(`group ${k + 1} (${g.name}) was not seen: ${why}`); }
      else if (stands[k]!.size === g.entities.length) standing.add(k);
    }
    // The priming pipe is only there to start the loop: not built again once both refineries work.
    const priming = all.filter((k) => PRIMING.test(groups[k]!.name) && !standing.has(k));
    const refineries = groups.flatMap((g, k) => g.entities.map((e, i) => ({ e, k, i }))).filter((x) => x.e.name === 'oil-refinery');
    if (!wanted && priming.length && refineries.length && refineries.every((x) => stands[x.k]!.has(x.i))) {
      const states: (boolean | undefined)[] = [];
      for (const x of refineries) states.push(await working(x.e));
      if (states.every((w) => w === true)) for (const k of priming) leftOut.add(k);
      else if (states.includes(undefined)) notes.push('could not see whether the refineries work: the priming pipe counts as part of the plan');
    }

    const open = all.filter((k) => !standing.has(k) && !leftOut.has(k));
    if (open.length) await lookRobots();
    if (carries) {
      const list = groups.flatMap((g, k) => (g.settings ?? []).map((s) => rowOf(k, s)));
      try {
        const m = await h.looks.map({ left_top: { x: Math.min(...list.map((e) => e.x)) - 2, y: Math.min(...list.map((e) => e.y)) - 2 },
          right_bottom: { x: Math.max(...list.map((e) => e.x)) + 2, y: Math.max(...list.map((e) => e.y)) + 2 } }, { refresh: true, keepOpen: true }); // the gesture the read goes with
        if (!m.ok) notRead = `the map did not show the place: ${m.reason}`;
        else await readStates(all);
      } catch (e) { notRead = textOf(e); } finally { await h.closeMap(); }
    }

    if (o.dryRun) {
      lackInNetwork();
      if (!o.layout) {
        try { notes.push(...checkNamed(o.name).slice(0, LIST).map((f) => `the file: ${f.text}`)); }
        catch (e) { notes.push(`the file could not be checked: ${textOf(e)}`); }
      }
      const need = tally(open.filter((k) => !unseen.has(k)).flatMap((k) => missingOf(k).filter((e) => !reached(k) || byHandOnly(e.name)).map((e) => e.name)));
      if (!notRead) for (const k of all.filter((k) => !leftOut.has(k))) for (const s of openSettings(k)) if (s.kind === 'modules') need[s.item!] = (need[s.item!] ?? 0) + lack(k, s);
      const bag = counted((await h.self()).inventory);
      await h.closeMap();
      if (open.some(isPower)) notes.push('the power group does not stand yet: once it does, its roboport may bring robots to the site; dry_run again then');
      // only for a moved plan: the caller is choosing the site
      const bad = (by.x || by.y) && refused.length ? { failed: refused, reason: 'the game refuses the failed places: move the offset' } : {};
      return result({ parts: short(need, bag), ...bad });
    }

    // from holds for building only: what is open on a group that stands before it is set too
    const todo = all.filter((k) => !unseen.has(k) && (standing.has(k) ? !notRead && openSettings(k).length > 0 : k >= start && open.includes(k)));
    const asked = o.groups && o.groups > 0 ? o.groups : 0;
    const byRobots: number[] = [];
    let handled = 0, byHand = 0, failures: Problem[] = [], failedAt: number | undefined, reason = '';
    let looked = false, barrier: number | undefined, blocked: ReturnType<typeof waitsFor>;
    const TIME = 'time for one call is used up: call again', cutShort = (why: StopReason) => result({ reason: 'stopped while settings were made: call again', interrupted: why });
    // ----- by hand: the power first, then everything the robots will not draw -----
    for (const k of [...todo.filter(isPower), ...todo.filter((k) => !isPower(k))]) {
      // the new roboport has brought its network by now: looked at again before the first other group
      if (!isPower(k) && !looked) { looked = true; if (placed.length && todo.some(isPower)) await lookRobots(); }
      const g = groups[k]!, robot = reached(k);
      if (asked && handled >= asked) break;
      if (standing.has(k)) { // only settings are open
        const end = await settle(k);
        if (end === 'time') { reason = TIME; break; }
        if (end) return cutShort(end);
        continue;
      }
      if (blocked ??= waitsFor(k)) continue; // of the later groups only settings
      if (!robot && !asked && byHand >= DEFAULT_GROUPS) { if (filters(k)) break; continue; }
      if (robot && await claimedNow(k)) continue;
      const hand = robot ? missingOf(k).filter((e) => byHandOnly(e.name)) : g.entities;
      if (handled && hand.length && late(planSeconds(hand))) { reason = TIME; break; }
      handled++;
      if (!robot) byHand++;
      const stop = (r: PlanResult): LayoutResult => result({
        ok: r.ok, reason: r.ok ? r.next?.replace(/call build_plan again with the same list.*$/, 'call build_layout again') : r.reason, at_group: info(k),
        ...(r.failed.length ? { failed: r.failed } : {}), ...(Object.keys(r.missing).length ? { missing: r.missing } : {}), ...(r.ok && r.interrupted ? { interrupted: r.interrupted } : {}),
      });
      let entries = hand;
      // A splitter that goes into a standing belt: the belt under it is taken up first and the splitter set at once.
      for (const [i, e] of g.entities.entries()) {
        if (!/splitter$/.test(e.name) || stands[k]!.has(i)) continue;
        const tiles = tilesOf(e);
        const under = (await beltsAt(e)).filter((b) => tiles.some((t) => Math.abs(t.x - b.position.x) < 0.1 && Math.abs(t.y - b.position.y) < 0.1));
        if (!under.length) continue;
        const refuse = (reason: string) => result({ ok: false, reason, at_group: info(k), failed: [{ index: i, name: e.name, position: { x: e.x, y: e.y }, reason }] });
        if (!(await h.self()).inventory.some((s) => s.name === e.name && s.count > 0)) return refuse(`no ${e.name} in the bag: the belt under it was not touched`);
        if (!(await h.freeSlots())) return refuse('your bag is full, no room for the belt under the splitter: it was not touched');
        const back: PlanEntry[] = [];
        let why = '', set = false, relaid = '';
        try {
          for (const b of under) {
            const m = await h.mine({ name: b.name, position: b.position });
            if (!m.ok) { why = `could not take up the belt under it: ${m.reason}`; break; }
            back.push({ name: b.name, x: b.position.x, y: b.position.y, direction: dirOf(b.direction)! });
          }
          if (!why) {
            const r = await build(h, { entities: [e], ...signal });
            placed.push(...r.placed.map((p) => p.name));
            set = !!(r.placed.length || r.already.length);
            if (!set) why = r.ok ? 'it was not placed (stopped)' : r.failed[0]?.reason ?? r.reason;
          }
        } finally {
          // Never leave the line cut: the belt goes back, also when the call is stopped or asked to end.
          if (!set && back.length) {
            const laid = await endingSoon(() => false, () => cleanup(() => build(h, { entities: back, signal: new AbortController().signal }), RELAY_MS));
            relaid = laid.placed.length === back.length ? '; the belt was laid again' : `; THE BELT IS CUT: lay ${back.map((b) => `${b.name} ${b.direction} at ${b.x}, ${b.y}`).join('; ')}`;
          }
        }
        if (!set) return refuse(`${why}${relaid}`);
        entries = entries.filter((x) => x !== e);
        stands[k]!.add(i);
      }
      if (entries.length) {
        const r = await build(h, { entities: entries, ...signal });
        placed.push(...r.placed.map((p) => p.name));
        // indexes as in the whole group
        const whole = { ...r, failed: r.failed.map((f) => ({ ...f, index: g.entities.indexOf(entries[f.index]!) })) } as PlanResult;
        const cut = r.ok ? r.interrupted : undefined;
        if (robot && !cut && !r.left && (!r.ok || r.failed.length)) { // the other groups are free of this trouble
          failures.push(...whole.failed); failedAt ??= k; reason ||= r.ok ? 'some entries were not built' : r.reason;
          if (filters(k)) break;
          continue;
        }
        if (!r.ok || r.failed.length || r.left || r.interrupted) {
          for (const p of [...r.placed, ...r.already, ...r.rotated]) stands[k]!.add(g.entities.indexOf(entries[p.index]!));
          return stop(whole);
        }
        for (const e of entries) stands[k]!.add(g.entities.indexOf(e));
      }
      if (robot && stands[k]!.size < g.entities.length) {
        byRobots.push(k);
        if (filters(k)) { barrier = k; break; }
      } else {
        standing.add(k);
        const end = await settle(k);
        if (end === 'time') { reason = TIME; break; }
        if (end) return cutShort(end);
      }
    }

    // ----- ghosts for the robots, several groups in one robot_build call -----
    const spots = (k: number) => missingOf(k).filter((e) => !byHandOnly(e.name));
    const batches: number[][] = [];
    for (const k of byRobots) {
      const last = batches.at(-1), list = [...(last ?? []), k].flatMap(spots);
      const span = (v: number[]) => Math.max(...v) - Math.min(...v);
      if (last && k !== barrier && list.length <= MAX_ENTRIES && span(list.map((e) => e.x)) <= BATCH_SPAN && span(list.map((e) => e.y)) <= BATCH_SPAN) last.push(k);
      else batches.push([k]);
    }
    lackInNetwork();
    let interrupted: LayoutResult['interrupted'];
    for (let b = 0; b < batches.length; b++) {
      const batch: number[] = [];
      for (const k of batches[b]!) if (!await claimedNow(k)) batch.push(k); // looked at right before the draw
      if (!batch.length) continue;
      const list = batch.flatMap(spots);
      const watch = barrier !== undefined && batch.includes(barrier) ? FILTER_WATCH : 0;
      if (late(15 + 1.5 * list.length + watch)) { reason ||= TIME; break; }
      const r: RobotBuildResult = await draw(h as unknown as RobotBuildHands, {
        entities: list.map(({ name, x, y, direction, recipe }) => ({ name, x, y, ...(direction ? { direction } : {}), ...(recipe ? { recipe } : {}) })),
        watchSeconds: watch, ...(o.drawing ? { drawing: o.drawing } : {}),
      });
      if (r.interrupted) { interrupted = r.interrupted; reason = r.reason ?? 'stopped: call again'; }
      else if (!r.ok && !r.placed && batch.length > 1) { batches.splice(b + 1, 0, ...batch.map((k) => [k])); continue; } // one group of it is in trouble: each alone
      else if (!r.ok) {
        failedAt ??= batch[0];
        reason ||= r.reason ?? 'not drawn';
        notes.push(`group${batch.length > 1 ? 's' : ''} ${said(batch)}: ${r.problems?.[0] ?? r.reason}`);
      }
      waits.push(...(r.waits ?? []));
      const built = new Set((r.built ?? []).map((p) => `${p.name}@${p.x},${p.y}`));
      for (const k of batch) {
        if (spots(k).every((e) => built.has(`${e.name}@${e.x},${e.y}`)) && missingOf(k).length === spots(k).length) standing.add(k);
        else if (r.ok || r.placed) drawn.add(k);
        groups[k]!.entities.forEach((e, i) => { if (built.has(`${e.name}@${e.x},${e.y}`)) stands[k]!.add(i); });
      }
      if (interrupted) break;
      for (const k of batch) {
        const end = standing.has(k) ? await settle(k) : undefined;
        if (end === 'time') reason ||= TIME; else if (end) return cutShort(end);
      }
    }
    const after = barrier === undefined ? undefined : todo.find((k) => k > barrier! && !standing.has(k) && !isPower(k));
    if (barrier !== undefined && after !== undefined) {
      if (reason !== TIME && (standing.has(barrier) || held.has(barrier))) blocked = waitsFor(after);
      reason ||= standing.has(barrier) ? `the filters of group ${barrier + 1} came first: call again for the groups after it` : `the robots build group ${barrier + 1}, its filters come before the next groups: call again`;
    }
    if (blocked && !interrupted) { failedAt ??= blocked.at; reason = [blocked.reason, reason].filter(Boolean).join('; '); }
    const unset = !notRead && all.some((k) => standing.has(k) && !leftOut.has(k) && openSettings(k).length > 0);
    const pending = [...drawn].some((k) => !standing.has(k));
    return result({
      ...(failedAt !== undefined || interrupted ? { ok: !!interrupted, at_group: failedAt === undefined ? undefined : info(failedAt) } : {}),
      ...(failures.length ? { failed: failures } : {}), ...(interrupted ? { interrupted } : {}),
      ...(reason || pending || held.size || unset ? { reason: reason || (pending ? 'the robots are building the drawn groups: call again later to see what stands'
        : held.size ? 'the claimed groups were not drawn: ask their owner on the board' : 'some settings are open, settings says which and why: mend that, then call again') } : {}),
    });
  } catch (e) {
    return result({ ok: false, reason: `error: ${e instanceof Error ? e.message : String(e)}` });
  }
}
