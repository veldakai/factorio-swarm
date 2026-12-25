// platform_build: from the ground, in remote view, place ghosts on an own space platform (foundation and entities, with direction,
// recipe, an inserter's item filters and a machine's modules), order a better machine over the one that stands, take things away, and say what stands, what is open, what the hub holds (seen by hovering it) and what rockets still have to bring.
// The hub builds the ghosts by itself from its stock; a delivery that covers only part is built as far as it reaches. Only mouse and keyboard; every action is verified by reading the platform. However a call
// ends, it leaves the remote view with empty hands. Measured on 2.1.28 (docs/routines.md, platform_build).
import * as look from './platform-look.ts';
import { CLEAR, Refused, platformView, wait, type ViewHands, type ViewResult } from './platform-view.ts';
import { picker, recipeButton, centre, type Tree } from '../layout.ts';
import { MOUSE, KEYS } from '../keys.ts';
import { shownName } from '../shown-names.ts';
import { cleanup, inCleanup } from '../cancel.ts';
import { filterText, readItems, setItemFilter, type FilterHands } from '../item-filter.ts';
import { FILTER_ICONS } from '../senses.ts';
import type { Player } from '../player.ts';
import { howMany, LIFT, readKind } from './launch-rocket.ts';
import { AMMO, asteroidsOver, counts, due, faces, gaps, holes, inTheWay, MAGAZINE, PACK_TILES, missing, progress, rockets, silent, silentText, takesFromHub, type Layout, type Rocket } from './platform-layout.ts';
import type { Orders, Proto, Surface, Thing } from './platform-look.ts';
import type { Pos } from '../senses.ts';

export const PLATFORM_BUILD = { name: 'platform_build', version: 5 } as const;
export const PLATFORM_SECONDS = 170;
/** A layout call begins no further step after this long, so that it is back within a minute. */
export const LAYOUT_SECONDS = 42;
export const FOUNDATION = 'space-platform-foundation';
/** How long a look into the hub is remembered. */
export const STOCK_SECONDS = 20;
/** Taking a ghost back may last this long: inside the time a stopped call has to end (SETTLE_MS). */
const TAKE_BACK_MS = 1500;
const seen = new WeakMap<object, Map<string, look.Hub & { at: number }>>();
const DIRECTIONS = { north: 0, east: 4, south: 8, west: 12 } as const;
/** The filter slots of an inserter. */
export const MAX_FILTERS = 5;
export type Direction = keyof typeof DIRECTIONS;

/** x, y: tiles from the hub's middle. An entity: its middle. Foundation: the north-west tile of a w by h rectangle. filters: the only items an inserter takes. modules: what its module slots
 *  hold. remove: take the thing of that name at that place away. */
export type Entry = { name: string; x: number; y: number; direction?: Direction; recipe?: string; filters?: string[]; modules?: string[]; remove?: boolean; w?: number; h?: number };
/** over: the lesser machine that stands there and is upgraded to this one; anyDir: the row names no direction. */
export type Placed = { name: string; x: number; y: number; dir: number; w: number; h: number; recipe?: string; filters?: string[]; modules?: string[]; over?: string; anyDir?: boolean; reach?: look.Reach; collector: boolean; rotates: boolean };
export type Plan = { tiles: [number, number][]; things: Placed[]; removals: Entry[] };
const HUB = 'space-platform-hub';
export type Send = { item: string; count: number; per_rocket: number; rockets: number };

export const key = (x: number, y: number) => `${x},${y}`;
/** The middle the game gives a thing of this width: on a tile's middle for an odd width, on a tile's edge for an even one. */
export const snap = (v: number, size: number): number => (size % 2 ? Math.floor(v) + 0.5 : Math.round(v));

/** The plan as tiles and snapped entities; the faults name entries the game cannot place. */
export function normalize(entries: Entry[], protos: Map<string, Proto>): { plan: Plan; faults: string[] } {
  const tiles = new Map<string, [number, number]>(), things: Placed[] = [], removals: Entry[] = [], faults: string[] = [];
  for (const e of entries) {
    const p = protos.get(e.name);
    if (e.remove && e.name === HUB) { faults.push(`${e.name}: the hub is not removed`); continue; }
    if (!p || p.module) { faults.push(`${e.name}: nothing of that name can be built${p ? ' (modules go into the row of their machine: modules)' : ''}`); continue; }
    if (e.remove) { if (p.tile) faults.push(`${e.name}: foundation is not removed`); else removals.push(e); continue; }
    if (p.refused) { faults.push(`${e.name}: not allowed (${p.refused})`); continue; }
    if (p.tile) {
      if (e.name !== FOUNDATION) { faults.push(`${e.name}: the only floor of a platform is ${FOUNDATION}`); continue; }
      const w = Math.min(64, Math.max(1, Math.floor(e.w ?? 1))), h = Math.min(64, Math.max(1, Math.floor(e.h ?? 1)));
      for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) {
        const x = Math.floor(e.x) + dx, y = Math.floor(e.y) + dy;
        tiles.set(key(x, y), [x, y]);
      }
      continue;
    }
    if (e.filters && !p.reach) { faults.push(`${e.name}: only an inserter takes filters`); continue; }
    if (e.filters && (!e.filters.length || e.filters.length > MAX_FILTERS)) { faults.push(`${e.name}: filters is a list of 1 to ${MAX_FILTERS} item names`); continue; }
    const alien = e.modules?.filter((m) => !protos.get(m)?.module);
    if (alien?.length) { faults.push(`${e.name}: no such module: ${alien.join(', ')}`); continue; }
    if (e.modules && e.modules.length > (p.slots ?? 0)) { faults.push(`${e.name}: it has ${p.slots || 'no'} module slots, not ${e.modules.length}`); continue; }
    const dir = DIRECTIONS[e.direction ?? 'north'];
    if (dir === undefined) { faults.push(`${e.name}: direction is north, east, south or west`); continue; }
    const turned = dir === 4 || dir === 12, w = turned ? p.h : p.w, h = turned ? p.w : p.h;
    things.push({ name: e.name, x: snap(e.x, w), y: snap(e.y, h), dir: p.rotates ? dir : 0, w, h, ...(e.recipe ? { recipe: e.recipe } : {}), ...(e.filters ? { filters: [...new Set(e.filters)] } : {}), ...(e.modules?.length ? { modules: e.modules } : {}), ...(e.direction ? {} : { anyDir: true }), ...(p.reach ? { reach: p.reach } : {}), collector: p.collector, rotates: p.rotates });
  }
  return { plan: { tiles: [...tiles.values()], things, removals }, faults };
}

type Box = { x: number; y: number; w: number; h: number };
export const covered = (b: Box): [number, number][] => {
  const out: [number, number][] = [];
  for (let y = Math.round(b.y - b.h / 2); y < Math.round(b.y + b.h / 2); y++) for (let x = Math.round(b.x - b.w / 2); x < Math.round(b.x + b.w / 2); x++) out.push([x, y]);
  return out;
};
const samePlace = (a: Pos, b: Pos): boolean => Math.abs(a.x - b.x) < 0.1 && Math.abs(a.y - b.y) < 0.1;
/** What stands there is what the row asks for, or the machine it upgrades. */
export const sameSpot = (t: Thing, p: Placed): boolean => (t.name === p.name || t.name === p.over) && samePlace(t, p);

/** Rows over another machine of the same size: a better one is an upgrade; for a lesser one what stands (or its ghost) stays, so that an older plan undoes nothing. */
export function overStanding(plan: Plan, s: Surface, protos: Map<string, Proto>): { plan: Plan; kept: string[] } {
  const kept: string[] = [];
  const things = plan.things.map((p) => {
    const t = s.things.find((x) => x.name !== p.name && samePlace(x, p) && x.w === p.w && x.h === p.h);
    if (!t) return p;
    if (!t.ghost && !t.marked && protos.get(t.name)?.better?.includes(p.name)) return { ...p, over: t.name, ...(p.anyDir ? { dir: t.dir } : {}) };
    if (!protos.get(p.name)?.better?.includes(t.name)) return p;
    kept.push(`${t.name} ${t.x},${t.y}: kept, it is better than ${p.name}`);
    const reach = protos.get(t.name)!.reach;
    return { ...p, name: t.name, ...(reach ? { reach } : {}) };
  });
  return { plan: { ...plan, things }, kept };
}
/** What the rows with remove take away. An empty place is done already; another name there is a fault, unless the plan itself puts it there. */
export function toRemove(plan: Plan, s: Surface): { things: Thing[]; gone: string[]; faults: string[] } {
  const things: Thing[] = [], gone: string[] = [], faults: string[] = [];
  for (const r of plan.removals) {
    const here = s.things.filter((t) => covered(t).some(([x, y]) => x === Math.floor(r.x) && y === Math.floor(r.y))), t = here.find((x) => x.name === r.name);
    const other = here.find((x) => !plan.things.some((p) => p.name === x.name && samePlace(x, p)));
    if (t) { if (!things.includes(t)) things.push(t); }
    else if (other) faults.push(`${r.name} at ${r.x}, ${r.y}: not removed, ${other.name} is there`);
    else gone.push(`${r.name} ${r.x},${r.y}: nothing of that name is there any more`);
  }
  return { things, gone, faults };
}

/** The modules a machine still lacks, each with the slot (from 0) to order it into: empty slots first, then those of modules not wanted. No slot: the machine has too few now. */
export function moduleSteps(want: string[], t: Orders | undefined): { item: string; slot?: number }[] {
  const left = [...want], will = (t?.modules ?? []).map((m, i) => t!.orders?.[i] || m);
  const free = will.flatMap((m, i) => { const k = m ? left.indexOf(m) : -1; if (k < 0) return [i]; left.splice(k, 1); return []; });
  free.sort((a, b) => Number(!!will[a]) - Number(!!will[b]) || a - b);
  return left.map((item, i) => ({ item, ...(free[i] === undefined ? {} : { slot: free[i] }) }));
}
const countText = (names: string[]): string => [...new Set(names)].map((n) => `${names.filter((x) => x === n).length} ${n}`).join(', ');
/** The row of a collector that hangs over empty space: the one it faces (measured on 2.1.28: its tile rules). */
export const overhang = (p: Placed) => (x: number, y: number): boolean => {
  if (!p.collector) return false;
  const dx = x + 0.5 - p.x, dy = y + 0.5 - p.y;
  return p.dir === 0 ? dy < -0.5 : p.dir === 8 ? dy > 0.5 : p.dir === 4 ? dx > 0.5 : dx < -0.5;
};

/** The tile an inserter's hand reaches, given where that is when it faces north. */
const reached = (p: { x: number; y: number; dir: number }, [x, y]: [number, number]): string => {
  const [dx, dy] = p.dir === 4 ? [-y, x] : p.dir === 8 ? [-x, -y] : p.dir === 12 ? [y, -x] : [x, y];
  return key(Math.floor(p.x + dx), Math.floor(p.y + dy));
};
const on = (b: Box, k: string): boolean => covered(b).some(([x, y]) => key(x, y) === k);
/** Whether gun turrets stand and no inserter drops into any of them; one the hub builds at once from its stock counts. On a platform nothing else loads them. */
export function unfed(s: Surface, protos: Map<string, Proto>, stock: Record<string, number>): boolean {
  const guns = s.things.filter((t) => !t.ghost && t.name === 'gun-turret');
  return guns.length > 0 && !s.things.some((t) => { const p = protos.get(t.name); return !!p?.reach && (!t.ghost || (stock[p.item] ?? 0) > 0) && guns.some((g) => on(g, reached(t, p.reach!.drop))); });
}
/** Whether it takes from the hub and drops where there is neither floor nor a thing (nor will be): the game deletes what falls there. */
export function spills(p: Placed, plan: Plan, s: Surface): boolean {
  if (!p.reach) return false;
  const from = reached(p, p.reach.pick), to = reached(p, p.reach.drop);
  return s.things.some((t) => t.name === HUB && on(t, from))
    && ![...s.tiles, ...s.tileGhosts, ...plan.tiles].some(([x, y]) => key(x, y) === to) && ![...s.things, ...plan.things].some((b) => on(b, to));
}
/** The rows that would empty the hub into space: without filters, and nothing filtered stands there. */
export const throwers = (plan: Plan, s: Surface): string[] => plan.things
  .filter((p) => !p.filters && spills(p, plan, s) && s.things.find((t) => sameSpot(t, p))?.filter?.mode !== 'whitelist')
  .map((p) => `${p.name} at ${p.x}, ${p.y}: without filters it would throw the whole hub into space (give the row filters: the items to throw out)`);
/** Whether a thing's icons show just these items; with FILTER_ICONS of them there may be one more. */
export const filtersShown = (t: Thing | undefined, want: string[]): boolean => {
  const has = t?.filter?.mode === 'whitelist' ? t.filter.items ?? [] : [];
  return has.length === Math.min(want.length, FILTER_ICONS) && has.every((n) => want.includes(n));
};

/** An upgrade turns the machine to the ghost in the hand until it is turned back (measured): an inserter that could throw the hub into space meanwhile. */
export const riskyTurns = (plan: Plan, s: Surface): string[] => plan.things
  .filter((p) => p.over && s.things.find((t) => sameSpot(t, p))?.filter?.mode !== 'whitelist' && Object.values(DIRECTIONS).some((dir) => spills({ ...p, dir }, plan, s)))
  .map((p) => `${p.name} at ${p.x}, ${p.y}: the upgrade could turn it for a moment and throw the hub into space. Remove ${p.over} first, then place it`);

/** Rows that take away a machine which another row upgrades in place, with no better one in the hub: only a ghost would be left. */
export const emptied = (plan: Plan, goes: Thing[], protos: Map<string, Proto>, stock: Record<string, number>): string[] => plan.things.flatMap((p) => {
  const item = protos.get(p.name)!.item;
  const t = goes.find((x) => !x.ghost && !x.marked && samePlace(x, p) && x.w === p.w && x.h === p.h && protos.get(x.name)?.better?.includes(p.name));
  return !p.reach && t && !stock[item] ? [`${p.name} at ${p.x}, ${p.y}: removing ${t.name} for it would leave only a ghost, the hub holds no ${item}. Send only the row with the better machine, not the remove row`] : [];
});
/** An inserter upgrade turns it to the ghost in the hand: without a direction, a call that stops or is repeated leaves it turned north. */
export const unaimed = (plan: Plan): string[] => plan.things
  .filter((p) => p.over && p.reach && p.anyDir)
  .map((p) => `${p.name} at ${p.x}, ${p.y}: an inserter upgrade needs direction, ${p.over} there faces ${face(p.dir)}`);

/** What of the plan cannot go where it is meant to: on top of something else, off the foundation, a collector with no space ahead. */
export function misfits(plan: Plan, s: Surface): string[] {
  const floor = new Set([...s.tiles, ...s.tileGhosts, ...plan.tiles].map(([x, y]) => key(x, y)));
  const used = new Map<string, string>();
  for (const t of s.things) for (const [x, y] of covered(t)) used.set(key(x, y), t.name);
  const out: string[] = [];
  for (const p of plan.things) {
    if (s.things.some((t) => sameSpot(t, p))) continue; // stands or is a ghost already
    const at = `${p.name} at ${p.x}, ${p.y}`, over = overhang(p);
    let fault = '';
    for (const [x, y] of covered(p)) {
      const other = used.get(key(x, y));
      if (other) fault = `overlaps ${other}${other === HUB || !s.things.some((t) => t.name === other) ? '' : ' (to replace it, add a row with its name and place and remove true)'}`;
      else if (over(x, y)) { if (floor.has(key(x, y))) fault = 'its front row must hang over empty space, not foundation'; }
      else if (!floor.has(key(x, y))) fault = `no foundation under tile ${x}, ${y} (add it to the plan)`;
      if (fault) break;
    }
    if (fault) out.push(`${at}: ${fault}`);
    else for (const [x, y] of covered(p)) used.set(key(x, y), p.name);
  }
  return out;
}

/** The items the hub still has to take from its stock: every open ghost and every part of the plan that is not there yet. */
export function needs(plan: Plan, s: Surface, protos: Map<string, Proto>): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (name: string, n = 1) => { const item = protos.get(name)?.item ?? name; if (n) out[item] = (out[item] ?? 0) + n; };
  const floor = new Set([...s.tiles, ...s.tileGhosts].map(([x, y]) => key(x, y)));
  add(FOUNDATION, s.tileGhosts.length + plan.tiles.filter(([x, y]) => !floor.has(key(x, y))).length);
  for (const t of s.things) {
    if (t.ghost) add(t.name);
    if (t.upgrade) add(t.upgrade);
    for (const m of t.orders ?? []) if (m) add(m);
  }
  for (const p of plan.things) {
    const t = s.things.find((x) => sameSpot(x, p));
    if (!t || (t.name !== p.name && t.upgrade !== p.name)) add(p.name);
    for (const m of moduleSteps(p.modules ?? [], t)) add(m.item);
  }
  return out;
}

/** The plan's entities that are neither built nor a ghost. */
export const unplaced = (plan: Plan, s: Surface): Placed[] => plan.things.filter((p) => !s.things.some((t) => sameSpot(t, p)));
/** Whether the built floor carries a thing now: a collector cannot stand on floor that is only a ghost. */
export function floorBuilt(p: Placed, s: Surface): boolean {
  const built = new Set(s.tiles.map(([x, y]) => key(x, y))), over = overhang(p);
  return covered(p).every(([x, y]) => over(x, y) || built.has(key(x, y)));
}

/** What rockets have to bring: what is needed and the hub does not hold, one item to a rocket. */
export function shipping(need: Record<string, number>, stock: Record<string, number>, grams: Record<string, number>): Send[] {
  return Object.entries(need).flatMap(([item, n]) => {
    const count = n - (stock[item] ?? 0);
    if (count <= 0) return [];
    const per = Math.max(1, howMany(LIFT, grams[item] || LIFT));
    return [{ item, count, per_rocket: per, rockets: Math.ceil(count / per) }];
  });
}

/** What is to be sent as mixed loads, each the cargo of one rocket: the heaviest pieces first, each into the first rocket with room. */
export function loads(send: Send[], grams: Record<string, number>): { item: string; count: number }[][] {
  const out: { left: number; cargo: { item: string; count: number }[] }[] = [];
  const weight = (item: string) => grams[item] || LIFT;
  for (const { item, count } of [...send].sort((a, b) => weight(b.item) - weight(a.item))) {
    let open = count;
    for (let i = 0; open > 0; i++) {
      const r = out[i] ??= { left: LIFT, cargo: [] };
      // A piece heavier than the lift still gets a rocket of its own.
      const n = Math.min(open, r.cargo.length ? howMany(r.left, weight(item)) : Math.max(1, howMany(r.left, weight(item))));
      if (!n) continue;
      r.cargo.push({ item, count: n });
      r.left -= n * weight(item);
      open -= n;
    }
  }
  return out.map((r) => r.cargo);
}

/** The loads as launch_rocket takes them, equal ones once. */
function loadText(all: { item: string; count: number }[][]): string {
  const same = new Map<string, number>();
  for (const l of all) { const t = `[${l.map((c) => `{"item": "${c.item}", "count": ${c.count}}`).join(', ')}]`; same.set(t, (same.get(t) ?? 0) + 1); }
  return [...same].map(([t, n]) => `cargo ${t}${n > 1 ? ` (${n} rockets)` : ''}`).join('; ');
}

/** The missing foundation as horizontal runs, the runs that touch the floor there is first. */
export function runs(tiles: [number, number][], max = 16): { y: number; x0: number; x1: number }[] {
  const out: { y: number; x0: number; x1: number }[] = [];
  for (const [x, y] of [...tiles].sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && last.y === y && last.x1 === x - 1 && x - last.x0 < max) last.x1 = x;
    else out.push({ y, x0: x, x1: x });
  }
  return out.sort((a, b) => Math.abs(a.y) - Math.abs(b.y));
}

/** The zoom at which the box round the hub fits the clear part of the screen; a tile is 32 * zoom * density / pxPerPt points. */
export function fitZoom(maxX: number, maxY: number, window: { w: number; h: number }, ptsAtZoom1: number): number {
  const halfX = Math.min(window.w / 2 - CLEAR.x0, CLEAR.x1 - window.w / 2), halfY = Math.min(window.h / 2 - CLEAR.y0, CLEAR.y1 - window.h / 2);
  return Math.min(1, halfX / (maxX * ptsAtZoom1), halfY / (maxY * ptsAtZoom1));
}

export type BuildHands = ViewHands & Pick<Player, 'type' | 'zoom' | 'until'>;
/** fresh: look into the hub now, not at what was seen a moment ago. */
export type BuildOptions = { platform?: string; entities?: Entry[]; /** A ready plan instead of entities: each call does the next part of it. */ layout?: Layout; dryRun?: boolean; fresh?: boolean; /** How long a layout call may work, for tests. */ seconds?: number };
export type BuildResult = ViewResult & {
  line?: string;
  foundation?: { tiles: number; ghosts: number; from: [number, number]; to: [number, number] };
  stands?: string[]; ghosts?: string[]; not_placed?: string[]; stock?: Record<string, number>; stock_seen_seconds_ago?: number;
  slots?: look.Slots; needs?: Record<string, number>; send?: Send[]; launches?: number; problems?: string[];
  placed?: number;
  /** Upgrades, modules and removals of the plan: what was done, or with dry_run would be. */
  changes?: string[];
  /** The filters of the plan's inserters as their windows or icons show them now. */
  filters?: string[];
  /** A layout: whether all of it stands as the file says, what does not (recipe, direction, filters), what is in its way, the rockets still to send in their order, and the same as counts to make on the ground. */
  layout?: string; finished?: boolean; wrong?: string[]; in_the_way?: string[]; loads?: Rocket[]; make?: Record<string, number>;
};

const face = (dir: number) => Object.keys(DIRECTIONS)[dir / 4] ?? String(dir);
const modulesText = (t: Thing): string => {
  const has = (t.modules ?? []).filter((m, i) => m && !t.orders?.[i]), want = (t.orders ?? []).filter(Boolean);
  return `${has.length ? ` (modules: ${countText(has)})` : ''}${want.length ? ` (modules ordered: ${countText(want)})` : ''}`;
};
const row = (t: Thing) => `${t.name} ${t.x},${t.y}${t.dir ? ` ${face(t.dir)}` : ''}${t.recipe ? ` (${t.recipe})` : ''}${t.filter ? ` (${filterText('inserter', t.filter, true)})` : ''}${modulesText(t)}${t.upgrade ? ` (upgrade to ${t.upgrade} ordered)` : ''}${t.marked ? ' (marked for removal)' : ''}`;

export async function platformBuild(h: BuildHands, o: BuildOptions): Promise<BuildResult> {
  const res: BuildResult = { ok: false };
  const remote = platformView(h, res);
  const { refuse, screen, tree, guard, until, closeWindows, emptyHand, pointOf } = remote;
  const platform = () => look.readSurface(h);

  /** The hub's stock: hover the hub and read what it shows, or what was seen there a moment ago. */
  const stockOf = async (surface: string, hub: Pos, fresh = o.fresh): Promise<Record<string, number>> => {
    const memory = seen.get(h.bridge) ?? new Map<string, look.Hub & { at: number }>();
    seen.set(h.bridge, memory);
    let known = memory.get(surface);
    if (fresh || !known || Date.now() - known.at > STOCK_SECONDS * 1000) {
      await emptyHand();
      await h.moveMouse(await pointOf(hub));
      const got = await until(() => look.readStock(h), (v) => v !== null, 1500);
      const hubSeen = got.value ?? refuse('the hub could not be looked into (the cursor did not select it). Next: call again; when it stays so, tell a person');
      memory.set(surface, known = { at: Date.now(), ...hubSeen });
    }
    res.stock_seen_seconds_ago = Math.round((Date.now() - known.at) / 1000);
    res.slots = known.slots;
    return known.stock;
  };

  /** A window of the picker kind: search, type, click the cell of what is wanted, confirm when the game asks. */
  const choose = async (label: string, index: number, tab: number, first: boolean, find: (t: Tree) => ReturnType<typeof picker>): Promise<boolean> => {
    let p = (await until(tree, (t) => !!t && !!find(t), 2000)).value;
    const open = p && find(p);
    if (!open) return false;
    if (!open.field) await h.click(centre(open.search));
    await until(tree, (t) => !!t && !!find(t)?.field, 1000);
    // The box keeps the words of the search before: select them, so that typing replaces them.
    await h.seq([{ op: 'key', key: KEYS.command, down: true }, { op: 'wait', ms: 40 }, { op: 'key', key: 'A', down: true }, { op: 'wait', ms: 40 }, { op: 'key', key: 'A', down: false }, { op: 'key', key: KEYS.command, down: false }]);
    await h.type(label);
    await wait(250);
    if (!first) {
      const tabs = (await tree())?.widgets.filter((w) => w.cls === 'ItemGroupTab' && w.clip) ?? [];
      if (tabs[tab]) { await h.click(centre(tabs[tab].rect)); await wait(200); }
    }
    p = await tree();
    const cell = p && find(p)?.cells[index];
    if (!cell) return false;
    await h.click(centre(cell));
    await wait(250);
    const after = await tree(), confirm = after && find(after)?.confirm;
    if (confirm) await h.click(centre(confirm));
    return true;
  };
  /** The ghost picker (E in remote view), laid out as the recipe picker is. */
  const ghostPicker = (t: Tree) => {
    const g = t.widgets.find((w) => w.cls === 'GhostPickerGui');
    return g ? picker({ widgets: t.widgets.map((w) => (w === g ? { ...w, cls: 'IDSelectListGui' } : w)), children: t.children }) : null;
  };

  /** The ghost of an item in the hand. */
  const holdGhost = async (item: string): Promise<void> => {
    // A picker that was not ready or a click that did not take: up to three tries, each with a fresh look.
    for (let attempt = 0; attempt < 3; attempt++) {
      if ((await screen()).ghost === item) return;
      await emptyHand();
      await closeWindows();
      const c = await look.readCells(h, item, 'item');
      const guess = c.names.indexOf(item);
      if (guess < 0) refuse(`the ghost picker does not list ${item}. Next: tell a person`);
      const order = [guess, ...c.names.map((_, i) => i).filter((i) => i !== guess)].slice(0, 6);
      for (const i of order) {
        await guard();
        await closeWindows();
        await h.tap('open-character-gui');
        if (!await choose(shownName(item), i, c.tab, c.first, ghostPicker)) break;
        const got = await until(screen, (s) => !!s.ghost, 800);
        await closeWindows();
        if (got.value.ghost === item) return;
        await emptyHand();
      }
    }
    await closeWindows();
    refuse(`could not take a ${item} ghost into the hand. Next: call again; when it stays so, tell a person`);
  };

  /** Foundation ghosts, painted row by row with the button held, until late says to stop. */
  const paint = async (want: [number, number][], late = () => false): Promise<void> => {
    for (let pass = 0; pass < 3; pass++) {
      const s = await platform();
      const floor = new Set([...s.tiles, ...s.tileGhosts].map(([x, y]) => key(x, y)));
      const open = want.filter(([x, y]) => !floor.has(key(x, y)));
      if (!open.length) return;
      await holdGhost(FOUNDATION);
      // The floor brush is 2 x 2 or wider unless made small (measured): the game shows its size only on screen.
      for (let i = 0; i < 8; i++) await h.tap(KEYS['brush-smaller']);
      for (const r of runs(open)) {
        if (late()) return;
        await guard();
        const a = await pointOf({ x: r.x0 + 0.5, y: r.y + 0.5 }), b = await pointOf({ x: r.x1 + 0.5, y: r.y + 0.5 }), n = r.x1 - r.x0;
        await h.seq([
          { op: 'mouse_move', x: a.x, y: a.y }, { op: 'wait', ms: 40 }, { op: 'mouse_button', button: MOUSE.left, down: true }, { op: 'wait', ms: 40 },
          ...Array.from({ length: n }, (_, i) => [{ op: 'mouse_move', x: a.x + ((b.x - a.x) * (i + 1)) / n, y: a.y }, { op: 'wait', ms: 35 }]).flat(),
          { op: 'mouse_button', button: MOUSE.left, down: false }, { op: 'wait', ms: 40 },
        ]);
      }
      await wait(200);
    }
  };

  /** Which way the ghost in the hand of each item faces, as far as this call has seen. */
  const facing = new Map<string, number>();
  const thingAt = async (p: Placed): Promise<Thing | undefined> => (await platform()).things.find((t) => sameSpot(t, p));
  const turn = async (times: number) => { for (let i = 0; i < times; i++) { await h.tap('rotate'); await wait(80); } };
  const put = async (p: Placed, item: string): Promise<string | null> => {
    await holdGhost(item);
    const at = await pointOf(p);
    if (p.rotates && facing.has(item)) { await turn((p.dir - facing.get(item)! + 16) % 16 / 4); facing.set(item, p.dir); }
    await h.moveMouse(at);
    await wait(120);
    for (let attempt = 0; attempt < (p.rotates ? 4 : 1); attempt++) {
      await guard();
      await h.click(at);
      const got = await until(() => thingAt(p), (t) => !!t, 500);
      if (got.value) { facing.set(item, got.value.dir); return null; }
      if (p.rotates) await turn(1);
    }
    return `${p.name} at ${p.x}, ${p.y}: the game did not take the ghost there`;
  };
  /** A thing that faces another way than asked is turned with R under an empty hand. */
  const setFacing = async (p: Placed): Promise<string | null> => {
    const t = await thingAt(p);
    if (!t || !p.rotates || t.dir === p.dir) return null;
    await emptyHand();
    await h.moveMouse(await pointOf(p));
    await wait(150);
    // One press at a time: a thing that is not square may turn by half a circle at once.
    let dir = t.dir;
    for (let i = 0; i < 4 && dir !== p.dir; i++) {
      await turn(1);
      dir = (await until(() => thingAt(p), (x) => x?.dir !== dir, 500)).value?.dir ?? dir;
    }
    return dir === p.dir ? null : `${p.name} at ${p.x}, ${p.y}: faces ${face(dir)}, not ${face(p.dir)}`;
  };
  const setRecipe = async (p: Placed): Promise<string | null> => {
    const fail = (why: string) => `${p.name} at ${p.x}, ${p.y}: ${why}`;
    const stands = await thingAt(p);
    if (stands?.recipe === p.recipe) return null;
    const c = await look.readCells(h, p.recipe!, 'recipe', stands?.name ?? p.name);
    const index = c.names.indexOf(p.recipe!);
    if (index < 0) return fail(`it cannot make ${p.recipe}, or the recipe is not researched`);
    await emptyHand();
    await closeWindows();
    await guard();
    await h.click(await pointOf(p));
    if (!(await until(screen, (s) => s.opened !== 0, 1500)).held) return fail('its window did not open for the recipe');
    const t = await tree();
    if (t && !picker(t)) { const b = recipeButton(t); if (b) await h.click(centre(b)); }
    const chosen = await choose(shownName(p.recipe!), index, c.tab, c.first, picker);
    const got = chosen ? await until(() => thingAt(p), (x) => x?.recipe === p.recipe, 1500) : null;
    await closeWindows();
    return got?.held ? null : fail(`the recipe could not be set to ${p.recipe}`);
  };

  /** The better machine's ghost clicked onto the lesser one: the game marks the upgrade, the hub carries it out with the item. */
  const upgrade = async (p: Placed, item: string, inHub: boolean): Promise<string | null> => {
    const done = (t: Thing | undefined) => t?.name === p.name || t?.upgrade === p.name;
    if (!done(await thingAt(p))) {
      await guard();
      await holdGhost(item);
      if (p.reach && facing.has(item)) { await turn((p.dir - facing.get(item)! + 16) % 16 / 4); facing.set(item, p.dir); }
      const at = await pointOf(p);
      await h.moveMouse(at);
      await wait(120);
      await h.click(at);
      const got = await until(() => thingAt(p), done, 1000);
      await emptyHand();
      if (!got.held) return `${p.name} at ${p.x}, ${p.y}: the game did not take the upgrade of ${p.over}`;
      if (p.reach) facing.set(item, got.value!.dir);
    }
    if (inHub) await until(() => thingAt(p), (t) => t?.name === p.name, 5000);
    return null;
  };
  /** Holds the right button on a thing until it is gone or marked; the hub then takes it, a full one leaves it standing. */
  const takeAway = async (t: Thing): Promise<string | null> => {
    const what = `${t.name} ${t.x},${t.y}`, now = async () => (await platform()).things.find((x) => x.name === t.name && samePlace(x, t));
    if (!t.marked) {
      await guard();
      await emptyHand();
      await closeWindows();
      await h.moveMouse(await pointOf(t));
      const under = await until(screen, (x) => x.selected === (t.ghost ? 'entity-ghost' : t.name) && !!x.at && samePlace(x.at, t), 1000);
      if (!under.held) return `${what}: not removed, the cursor did not select it`;
      await h.seq([{ op: 'mouse_button', button: MOUSE.right, down: true }]);
      const got = await until(now, (x) => !x || !!x.marked, 1500).finally(() => h.seq([{ op: 'mouse_button', button: MOUSE.right, down: false }]));
      if (!got.held) return `${what}: the game did not remove it`;
    }
    const left = await until(now, (x) => !x, 2500);
    (res.changes ??= []).push(`${what}: ${left.held ? `removed${t.ghost ? ' (a ghost)' : ''}` : 'marked for removal, the hub has not taken it yet (a full hub takes nothing)'}`);
    return null;
  };
  /** The module slots in the open window of a machine: its last slot table of that size. */
  const slotTable = (t: Tree | null, size: number) => {
    const tables = new Map<number, Tree['widgets']>();
    for (const w of t?.widgets ?? []) {
      if (w.cls !== 'InventoryGuiSlot' || !w.clip) continue;
      let up = w.parent;
      while (up >= 0 && t!.widgets[up].cls !== 'InventoryGui') up = t!.widgets[up].parent;
      if (up >= 0) tables.set(w.parent, [...(tables.get(w.parent) ?? []), w]);
    }
    return [...tables.values()].filter((x) => x.length === size).pop() ?? null;
  };
  /** Each kind of module as a ghost in the hand, clicked into the slots of the machine's window; what the machine has no slot for yet is left open. */
  const setModules = async (p: Placed): Promise<string | null> => {
    const fail = async (why: string) => { await closeWindows(); return `${p.name} at ${p.x}, ${p.y}: ${why}`; };
    const t = await thingAt(p);
    if (!t || t.marked) return null;
    for (const item of new Set(moduleSteps(p.modules!, t).flatMap((m) => (m.slot === undefined ? [] : [m.item])))) {
      await guard();
      await holdGhost(item);
      await h.click(await pointOf(p));
      const w = await until(() => look.readModuleWindow(h), (x) => !!x && (x.name === p.name || x.name === p.over) && samePlace(x, p), 1500);
      if (!w.held) return fail('its window did not open for the modules');
      const size = w.value!.modules?.length ?? 0;
      const slots = slotTable((await until(tree, (x) => !!slotTable(x, size), 1500)).value, size);
      if (!slots) return fail('its window shows no module slots (a machine without a recipe shows only the recipes: give the row its recipe)');
      for (const m of moduleSteps(p.modules!, w.value!)) {
        if (m.item !== item || m.slot === undefined) continue;
        const at = m.slot;
        await h.click(centre(slots[at].rect));
        const took = await until(() => look.readModuleWindow(h), (x) => (x?.orders?.[at] || x?.modules?.[at]) === item, 1000);
        if (!took.held) return fail(`the game did not take ${item} in slot ${at + 1} (it may not be allowed there)`);
      }
      await closeWindows();
    }
    return null;
  };

  // From here to setFilters: no wait that a stopped call skips, for the cleanup uses them too.
  const shut = async (): Promise<boolean> => {
    for (let i = 0; i < 4 && (await screen()).opened !== 0; i++) { await h.tap('toggle-menu'); await h.until(screen, (s) => s.opened === 0, 400); }
    return (await screen()).opened === 0;
  };
  /** What the filter gesture (item-filter.ts) needs, on a thing in the remote view. mine: placed by this call, so it is taken back and not mended. */
  const filterHands = (mine: boolean): FilterHands => ({
    bridge: h.bridge, name: h.name, window: h.window,
    click: (at, button) => h.click(at, button), tap: (k) => h.tap(k), type: (t) => h.type(t),
    until: (read, ok, ms, every) => h.until(read, ok, ms, every),
    opened: () => look.readFilterWindow(h),
    closeGui: async () => (await shut() ? { ok: true } : { ok: false, reason: 'the window did not close' }),
    openEntity: async (e) => {
      if (mine && inCleanup()) return { ok: false, reason: 'the call was stopped' };
      await h.click(await pointOf(e.position));
      const got = (await h.until(() => look.readFilterWindow(h), (w) => w !== null, 1500)).value;
      if (got && got.name === e.name && Math.hypot(got.position.x - e.position.x, got.position.y - e.position.y) < 0.1) return { ok: true, opened: got };
      return { ok: false, reason: got ? `the window of ${got.name} opened instead` : 'its window did not open' };
    },
  });
  /** Takes back what this call placed and could not filter: a ghost is removed (right button held); built meanwhile, a thrower is turned round. */
  const takeBack = async (p: Placed, thrower: boolean): Promise<string> => {
    const t = (await h.until(() => thingAt(p), (x) => !!x, 300)).value; // the last click may not show yet
    if (!t) return 'no ghost was left there';
    await shut();
    if ((await screen()).ghost) { await h.tap('clear-cursor'); await h.until(screen, (s) => !s.ghost, 400); }
    await h.moveMouse(await pointOf(p));
    if (t.ghost) {
      await h.seq([{ op: 'wait', ms: 80 }, { op: 'mouse_button', button: MOUSE.right, down: true }]);
      try {
        const left = await h.until(() => thingAt(p), (x) => !x, 1000);
        if (left.held) return 'the ghost was removed';
        if (left.value!.ghost) return 'its ghost is still there and could not be removed: send no inserter up, tell a person';
      } finally { await h.seq([{ op: 'mouse_button', button: MOUSE.right, down: false }]); }
    }
    if (!thrower) return 'it is built already and has no filter: call again';
    await h.seq([{ op: 'wait', ms: 80 }]);
    const away = (p.dir + 8) % 16; // it may not face as asked yet
    for (let i = (away - ((await thingAt(p))?.dir ?? t.dir) + 16) % 16 / 4; i > 0; i--) { await h.tap('rotate'); await h.seq([{ op: 'wait', ms: 80 }]); }
    return (await h.until(() => thingAt(p), (x) => x?.dir === away, 500)).held
      ? 'it was built already, so it was turned round and takes nothing from the hub: call again with its filters'
      : 'it was built already and throws the hub into space: tell a person at once';
  };
  /** Sets the filters of an inserter or its ghost in its window; what they are now goes into the answer. */
  const setFilters = async (p: Placed, mine: boolean, thrower: boolean): Promise<string | null> => {
    const say = (words: string) => { (res.filters ??= []).push(`${p.name} ${p.x},${p.y}: ${words}`); };
    const t = await thingAt(p);
    if (t?.filter && p.filters!.length < FILTER_ICONS && filtersShown(t, p.filters!)) { say(filterText('inserter', t.filter)); return null; }
    await emptyHand();
    await closeWindows();
    await guard();
    const r = await setItemFilter(filterHands(mine), { name: t?.name ?? p.name, position: { x: p.x, y: p.y } }, { items: p.filters! });
    if (r.ok) { say(r.filter); return null; }
    if (!mine && r.filter) say(r.filter);
    const cause = mine ? r.reason.split('; the filter could not be read')[0] : r.reason; // what is taken back needs no look
    const why = `${p.name} at ${p.x}, ${p.y}: the filters could not be set (${cause})`;
    return mine ? `${why}; ${await cleanup(() => takeBack(p, thrower), TAKE_BACK_MS)}` : why;
  };
  /** A ghost and its filters right after it; whatever goes wrong in between, no ghost without its filter is left. */
  const putFiltered = async (p: Placed, item: string, thrower: boolean): Promise<string | null> => {
    let why: string | null;
    try {
      why = await put(p, item);
      if (why) return why;
      why = await setFilters(p, true, thrower);
    } catch (e) {
      res.problems = [`${p.name} at ${p.x}, ${p.y}: the call ended before its filters were set; ${await cleanup(() => takeBack(p, thrower), TAKE_BACK_MS).catch(() => 'look whether its ghost is still there')}`];
      throw e;
    }
    if (why) { res.problems = [why]; await wait(0); } // a stopped call ends here and still says it
    return why;
  };

  /** How many things the plan still takes away. */
  let going = 0;
  /** The planet the platform is over; null on its way. */
  let over: string | null = null;
  /** What became of the plan's upgrades and modules, or (looked: nothing was done) what would. */
  const orders = (s: Surface, plan: Plan, looked: boolean): string[] => plan.things.flatMap((p) => {
    const t = s.things.find((x) => sameSpot(x, p)), at = `${p.name} ${p.x},${p.y}`, out: string[] = [];
    const recipe = t?.recipe ? `, recipe ${t.recipe} stays` : '';
    if (p.over && t) out.push(t.name === p.name ? `${at}: upgraded from ${p.over}${recipe}` : `${at}: upgrade of ${p.over} ${t.upgrade === p.name ? 'is' : looked ? 'would be' : 'not'} ordered${recipe}`);
    if (p.modules) {
      const open = moduleSteps(p.modules, t).map((m) => m.item), has = (t?.modules ?? []).filter((m, i) => m && !t!.orders?.[i]), sent = (t?.orders ?? []).filter(Boolean);
      out.push(`${at}: modules ${[has.length ? `in it: ${countText(has)}` : '', sent.length ? `ordered: ${countText(sent)}` : '', open.length ? `${looked ? 'would be ordered' : 'not ordered yet'}: ${countText(open)}` : ''].filter(Boolean).join('; ')}`);
    }
    return out;
  });
  const report = (s: Surface, plan: Plan, protos: Map<string, Proto>, grams: Record<string, number>, stock: Record<string, number>, onBelts: Record<string, number>, looked: boolean): void => {
    const changes = [...(res.changes ?? []), ...orders(s, plan, looked)];
    if (changes.length) res.changes = changes.slice(0, 40);
    const built = s.things.filter((t) => !t.ghost), ghosts = s.things.filter((t) => t.ghost);
    const xs = s.tiles.map((t) => t[0]), ys = s.tiles.map((t) => t[1]);
    res.foundation = { tiles: s.tiles.length, ghosts: s.tileGhosts.length, from: [Math.min(...xs), Math.min(...ys)], to: [Math.max(...xs), Math.max(...ys)] };
    res.stands = built.slice(0, 80).map(row);
    res.ghosts = ghosts.slice(0, 80).map(row);
    const left = unplaced(plan, s), floor = new Set([...s.tiles, ...s.tileGhosts].map(([x, y]) => key(x, y)));
    const bare = plan.tiles.filter(([x, y]) => !floor.has(key(x, y))).length;
    if (left.length) res.not_placed = left.slice(0, 80).map((p) => `${p.name} ${p.x},${p.y}`);
    res.stock = stock;
    res.needs = needs(plan, s, protos);
    res.send = shipping(res.needs, stock, grams);
    const rockets = loads(res.send, grams);
    res.launches = rockets.length;
    res.line = `${s.tiles.length} foundation, ${built.length} things stand, ${ghosts.length + s.tileGhosts.length} ghosts open`;
    const unset = plan.things.flatMap((p) => {
      const t = p.recipe ? s.things.find((x) => sameSpot(x, p)) : undefined;
      return t && t.recipe !== p.recipe ? [`${p.name} ${p.x},${p.y} (${p.recipe})`] : [];
    });
    const bald = plan.things.filter((p) => { const t = p.filters && s.things.find((x) => sameSpot(x, p)); return t && !filtersShown(t, p.filters!); }).map((p) => `${p.name} ${p.x},${p.y}`);
    const find = (p: Placed) => s.things.find((x) => sameSpot(x, p));
    const lesser = plan.things.filter((p) => { const t = p.over && find(p); return t && t.name !== p.name && t.upgrade !== p.name; });
    const unmoduled = plan.things.filter((p) => { const t = p.modules && find(p); return t && moduleSteps(p.modules!, t).length; }).map((p) => `${p.name} ${p.x},${p.y}`);
    const away = looked ? going : 0;
    const waits = s.things.filter((t) => t.upgrade || t.orders?.some(Boolean)).length;
    const open = left.length + bare + lesser.length + away, again = 'call platform_build again with the same entities and dry_run false';
    const noRecipe = [unset.length ? `recipe not set yet: ${unset.slice(0, 8).join(', ')}` : '', bald.length ? `filters not set yet: ${bald.slice(0, 8).join(', ')}` : '', unmoduled.length ? `modules not ordered yet: ${unmoduled.slice(0, 8).join(', ')}` : ''].filter(Boolean).join('; ');
    if (bald.length) res.line += `, ${bald.length} without their filters`;
    if (unset.length) res.line += `, ${unset.length} without their recipe`;
    if (waits) res.line += `, ${waits} with an upgrade or modules ordered`;
    if (res.slots) res.line += `; ${look.hubLine(res.slots, stock)}`;
    res.next = res.send.length
      ? `still to be launched, in ${rockets.length} rocket${rockets.length > 1 ? 's' : ''}: launch_rocket, target ${res.platform}, ${loadText(rockets)}. Your bag has to hold the counts; after it arrives ${open || noRecipe ? again : `the hub ${waits ? 'does what is ordered' : 'builds the ghosts'}`}${noRecipe ? `. Open too, ${noRecipe}` : ''}`
      : open ? `${open} parts of the plan are not ${lesser.length + away ? 'done' : 'placed'} yet: ${again}${noRecipe ? `. Open too, ${noRecipe}` : ''}`
      : noRecipe ? `${noRecipe}: ${again}`
      : ghosts.length + s.tileGhosts.length ? 'the hub is building the ghosts from its stock: look again in a minute'
      : waits ? 'the hub is carrying out the upgrades and modules from its stock: look again in a minute' : 'nothing is open';
    // An inserter in the hub before the ghost has its filters would be built without them.
    const edge = plan.things.filter((p) => { const t = s.things.find((x) => sameSpot(x, p)); return (!t || (t.ghost && !filtersShown(t, p.filters ?? []))) && spills(p, plan, s); }).map((p) => `${p.name} ${p.x},${p.y}`);
    if (edge.length) res.next = `launch no inserter yet: first ${res.problems ? 'solve what problems says, then ' : ''}${again}, which gives the ghost of ${edge.join(', ')} its filters. Launch inserters after that`;
    res.next = armFirst(s, protos, stock, onBelts) + res.next;
  };

  /** The magazines on the belts, read only where the hub has none and guns that stand need them. */
  const ammoOnBelts = async (s: Surface, stock: Record<string, number>): Promise<Record<string, number>> => {
    const out: Record<string, number> = {};
    if (asteroidsOver(over) && silent(s, stock).magazines) for (const item of AMMO) out[item] = await look.readOnBelts(h, item);
    return out;
  };

  /** What to send before all else when guns stand that cannot shoot. */
  const armFirst = (s: Surface, protos: Map<string, Proto>, stock: Record<string, number>, onBelts: Record<string, number>): string => {
    const why = { ...silent(s, stock, onBelts), unfed: unfed(s, protos, stock) }, text = silentText(why, over);
    if (!text) return '';
    const n = Math.min(100, 10 * s.things.filter((t) => !t.ghost && t.name === 'gun-turret').length);
    return `${text}. Send first: ${[why.magazines ? `launch_rocket, target ${res.platform}, cargo [{"item":"firearm-magazine","count":${n}}]` : '', why.unfed ? 'an inserter for each gun-turret, with a row for it here' : '', why.power ? 'a solar-panel, with a row for it here' : ''].filter(Boolean).join(', and ')}. After that: `;
  };

  /** Zooms so that all these places are on the screen. */
  const showAll = async (reach: Pos[]): Promise<void> => {
    const max = (a: 'x' | 'y') => Math.max(4, ...reach.map((p) => Math.abs(p[a]) + 1));
    const v = await h.view();
    const k = (32 * v.density) / h.window.pxPerPt;
    const zoom = fitZoom(max('x'), max('y'), h.window, k);
    if (zoom < 0.2) refuse('the plan reaches too far from the hub to see at once. Next: keep it within 40 tiles');
    const notches = Math.floor(Math.log(zoom / v.zoom) / Math.log(2 ** (1 / 3)) + 1e-6);
    if (notches) await h.zoom(notches);
    await wait(200);
  };

  /** A layout: the next part of it, group by group, as far as the time reaches; then how far it is and what to send up next. */
  const runLayout = async (layout: Layout): Promise<void> => {
    const end = Date.now() + (o.seconds ?? LAYOUT_SECONDS) * 1000, late = () => Date.now() > end;
    res.layout = layout.name;
    await guard();
    const { surface: surfaceName, platform: { location } } = await remote.enter(o.platform);
    let s = await platform();
    const rows = layout.groups.flatMap((g) => g.rows), extras = Object.keys({ ...layout.spares, ...layout.hub, [MAGAZINE]: 0 });
    const protos = await look.readProtos(h, [...new Set([FOUNDATION, ...rows.map((r) => r.name), ...extras, ...s.things.map((t) => t.name)])], surfaceName);
    const grams: Record<string, number> = Object.fromEntries([...protos.values()].map((p) => [p.item, p.weight]));
    for (const item of extras) grams[item] ||= (await readKind(h, item)).weight ?? 0;
    const read = normalize(rows, protos);
    for (const floor of [PACK_TILES, [...s.tiles, ...s.tileGhosts]]) read.plan.tiles.push(...holes([...floor, ...read.plan.tiles]));
    const plan = overStanding(read.plan, s, protos).plan;
    // The things of each group, as they are in the whole plan.
    const groups = layout.groups.map((g) => ({ name: g.name, things: normalize(g.rows, protos).plan.things.map((p) => plan.things.find((x) => samePlace(x, p))!) }));
    const itemOf = (name: string) => protos.get(name)?.item ?? name;
    /** Turns a thing; one that has no room to turn (a crusher between others) is taken away and laid again. The first ghost of a kind may come out of the hand any way round, the next one not. */
    const aim = async (p: Placed): Promise<string | null> => {
      let why = await setFacing(p);
      for (let i = 0; why && i < 2; i++) {
        const t = await thingAt(p), kept = res.changes;
        why = (t && await takeAway(t)) ?? await put(p, itemOf(p.name));
        res.changes = kept;
        if (!why) why = (await thingAt(p))?.dir === p.dir ? null : `${p.name} at ${p.x}, ${p.y}: could not be laid the right way round`;
      }
      return why;
    };
    const locked = await look.readLocked(h, [...new Set(rows.flatMap((r) => [itemOf(r.name), ...(r.recipe ? [r.recipe] : [])]))]);
    /** Whether its ghost can be taken into the hand. */
    const free = (p: Placed) => !locked.includes(itemOf(p.name));

    const say = async (failed: string[]): Promise<void> => {
      // The hub first: what it builds between the two looks is then not taken for missing.
      const stock = await stockOf(surfaceName, s.hub!, true), onBelts: Record<string, number> = {};
      s = await platform();
      for (const item of new Set([...Object.keys(layout.hub), ...plan.things.flatMap((p) => (p.filters && takesFromHub(p, s) ? p.filters : []))])) onBelts[item] = await look.readOnBelts(h, item);
      const at = progress(groups, plan.tiles, s), lack = missing(layout, groups, needs(plan, s, protos), itemOf, stock, s, grams, onBelts, asteroidsOver(location)), list = rockets(lack, grams), n = list.reduce((a, r) => a + r.rockets, 0);
      res.finished = at.built === at.total && !at.wrong.length;
      res.line = `${res.finished ? 'finished: ' : ''}${at.line}`;
      if (at.wrong.length) { res.wrong = at.wrong.slice(0, 12); res.line += `; ${at.wrong.length} not as the layout says`; }
      if (res.slots) res.line += `; ${look.hubLine(res.slots, stock)}`;
      if (failed.length || locked.length) res.problems = [...(locked.length ? [`not researched yet, so left out: ${locked.join(', ')}`] : []), ...failed].slice(0, 12);
      if (o.dryRun) { res.loads = list; res.make = counts(lack); }
      // What waits for its turn (the guns come first) or only for its floor to be built is no work for this moment.
      const now = due(plan.tiles, plan.things, s), floor = new Set([...s.tiles, ...s.tileGhosts].map(([x, y]) => key(x, y))), bare = now.tiles.filter(([x, y]) => !floor.has(key(x, y))).length;
      const work = at.open.filter((p) => now.things.includes(p) && free(p) && (!p.collector || floorBuilt(p, s))).length + bare + at.wrong.filter((w) => !locked.some((n) => w.endsWith(` ${n}`))).length;
      const again = `platform_build with layout ${layout.name} and dry_run false`, later = at.open.length || at.bare ? `, then ${again}` : '';
      const load = list.length ? `launch_rocket, target ${res.platform}, cargo ${JSON.stringify(list[0].cargo)}${list[0].rockets > 1 ? ` (${list[0].rockets} such rockets)` : ''}; ${n} rockets still to send${o.dryRun ? ' (loads, in this order)' : ', dry_run true lists them'}` : '';
      const alarm = silentText(silent(s, stock, onBelts), location);
      res.next = work ? `call ${again}${load ? '. After that send up: ' + load : ''}`
        : load ? `send up: ${load}${later}`
        : !res.finished ? `the hub is building from its stock: look again with dry_run true in a minute${later}`
        : 'the platform stands as planned: give it its flight plan with platform_go (playbook ship-flight)';
      // What the guns lack is the first load of the list.
      const bald = now.things.some((p) => { const t = p.filters && s.things.find((x) => sameSpot(x, p)); return p.filters && (!t || !filtersShown(t, p.filters)); });
      if (alarm) res.next = `${alarm}. ${load && !bald ? `Send first: ${load}. Then ${again}` : res.next}`;
      if (locked.length) res.next += `. Research first what opens ${locked.join(', ')} (start_research)`;
    };

    const way = inTheWay(plan, s), faults = [...read.faults, ...gaps(plan, s), ...(way.length ? [] : misfits(plan, s))];
    if (way.length || faults.length) {
      if (way.length) res.in_the_way = [...way.slice(0, 12), ...(way.length > 12 ? [`and ${way.length - 12} more`] : [])];
      if (faults.length) res.problems = faults.slice(0, 12);
      res.finished = false;
      res.next = way.length ? 'build this layout on a platform of its own (launch_rocket, target new, brings one), or take away what is in the way with remove rows if nobody needs it' : 'tell a person: the layout does not fit here';
      return refuse(`${layout.name} does not fit on ${res.platform}, nothing was changed: ${way.length ? `in the way: ${way.slice(0, 5).join('; ')}${way.length > 5 ? ` and ${way.length - 5} more` : ''}` : faults[0]}`);
    }
    if (o.dryRun) { await say([]); res.ok = true; return; }

    const failed: string[] = [];
    const before = progress(groups, plan.tiles, s);
    res.placed = 0;
    if (before.bare || before.open.length || before.wrong.length) {
      const now = due(plan.tiles, plan.things, s);
      await showAll([...plan.tiles.map(([x, y]) => ({ x: x + 0.5, y: y + 0.5 })), ...plan.things]);
      await paint(now.tiles, late);
      const filtered = new Set<Placed>();
      let stuck = false;
      for (const g of groups.map((x) => ({ things: x.things.filter((p) => now.things.includes(p)) }))) {
        if (late() || stuck) break;
        // An inserter for the hub is laid with its back to it, gets its filters, and is turned to it then.
        s = await platform();
        for (const p of g.things.filter((x) => !s.things.some((t) => sameSpot(t, x))).sort((a, b) => a.name.localeCompare(b.name) || a.dir - b.dir || a.y - b.y || a.x - b.x)) {
          if (late()) break;
          if (!free(p) || (p.collector && !floorBuilt(p, s))) continue;
          let why: string | null;
          try { why = await put(p.filters && takesFromHub(p, s) ? { ...p, dir: (p.dir + 8) % 16 } : p, itemOf(p.name)); } catch (e) {
            if (!(e instanceof Refused) || res.interrupted) throw e;
            failed.push(e.message);
            stuck = true;
            break;
          }
          if (why) failed.push(why); else res.placed++;
        }
        await emptyHand();
        s = await platform();
        for (const p of g.things) {
          if (late()) break;
          const t = s.things.find((x) => sameSpot(x, p));
          if (!t) continue;
          if (p.filters && !filtersShown(t, p.filters)) { const why = await setFilters(p, false, false); if (why) { failed.push(why); continue; } }
          if (p.filters) filtered.add(p);
          const right = faces(p, t), turned = right ? null : await aim(p), made = p.recipe && (!right || t.recipe !== p.recipe) && !locked.includes(p.recipe) ? await setRecipe(p) : null;
          failed.push(...[turned, made].filter((why) => why !== null));
        }
        // No other inserter before these have their filters.
        if (g.things.some((p) => p.filters && !filtered.has(p))) break;
      }
    }
    await say(failed);
    if (failed.length) { res.reason = `${failed.length} parts are not as the layout says: ${failed[0]}. Next: call again, it does what is left`; return; }
    res.ok = true;
  };

  const run = async (): Promise<void> => {
    await guard();
    const { surface: surfaceName, platform: at } = await remote.enter(o.platform);
    over = at.location;
    let s = await platform();
    const entries = o.entities ?? [];
    const names = [...new Set([FOUNDATION, ...entries.flatMap((e) => [e.name, ...(e.modules ?? [])]), ...s.things.flatMap((t) => [t.name, ...(t.upgrade ? [t.upgrade] : []), ...(t.orders ?? []).filter(Boolean)])])];
    const protos = await look.readProtos(h, names, surfaceName);
    let stock = await stockOf(surfaceName, s.hub!);
    const { plan: asked, faults } = normalize(entries, protos);
    const goes = toRemove(asked, s);
    going = goes.things.length;
    const now = s; // before anything is taken away
    s = { ...s, things: s.things.filter((t) => !goes.things.includes(t)) };
    const { plan, kept } = overStanding(asked, s, protos);
    faults.push(...goes.faults);
    if (goes.gone.length + kept.length) res.changes = [...goes.gone, ...kept];
    const grams = Object.fromEntries([...protos.values()].map((p) => [p.item, p.weight]));
    const wanted = plan.things.flatMap((p) => p.filters ?? []);
    if (wanted.length) for (const n of (await readItems(h, '-', wanted)).unknown) faults.push(`filters: no such item: ${n}`);
    // The hub builds a ghost within a second when it holds the item (measured): too soon to filter it.
    const early = unplaced(plan, s).filter((p) => p.filters && spills(p, plan, s));
    if (early.length) stock = await stockOf(surfaceName, s.hub!, true);
    for (const p of early) {
      const item = protos.get(p.name)!.item, back = goes.things.filter((t) => !t.ghost && protos.get(t.name)?.item === item).length; // what is removed goes into the hub
      const held = (stock[item] ?? 0) + back;
      if (held) faults.push(`${p.name} at ${p.x}, ${p.y}: the hub holds ${held} ${item}${back ? ' once the removal is done' : ''} and would build it before its filters are set, so it would throw the hub into space. First bring them down (orbital_drop, item ${item}) or leave this row out until they are used up; launch ${item} again after the ghost has its filters`);
    }
    const problems = [...faults, ...emptied(plan, goes.things, protos, stock), ...unaimed(plan), ...throwers(plan, s), ...riskyTurns(plan, s), ...misfits(plan, s), ...gaps(plan, s)];
    if (problems.length) res.problems = problems.slice(0, 20);
    if (o.dryRun || !entries.length || problems.length) {
      if (goes.things.length) (res.changes ??= []).push(...goes.things.map((t) => `${t.name} ${t.x},${t.y}: would be removed${t.ghost ? ' (a ghost)' : ''}`));
      // Counted as it will be, shown as it is.
      report(s, plan, protos, grams, stock, await ammoOnBelts(s, stock), true);
      res.stands = now.things.filter((t) => !t.ghost).slice(0, 80).map(row);
      res.ghosts = now.things.filter((t) => t.ghost).slice(0, 80).map(row);
    }
    if (o.dryRun || !entries.length) { res.ok = !problems.length; if (problems.length) res.reason = 'the plan does not fit, see problems'; return; }
    if (problems.length) refuse(`the plan does not fit, nothing was placed: ${problems[0]}. Next: change the plan (dry_run true checks it)`);

    await showAll([...plan.tiles.map(([x, y]) => ({ x: x + 0.5, y: y + 0.5 })), ...plan.things, ...goes.things]);

    const failed: string[] = [];
    for (const t of goes.things) { const why = await takeAway(t); if (why) failed.push(why); }
    if (goes.things.length) s = await platform();
    await paint(plan.tiles);
    const open = plan.things.filter((p) => !s.things.some((t) => sameSpot(t, p)));
    // A collector needs built floor: wait while the hub goes on building it.
    if (open.some((p) => p.collector)) {
      let left = -1, since = Date.now();
      for (const end = Date.now() + 30_000; Date.now() < end;) {
        await guard();
        const n = (await platform()).tileGhosts.length;
        if (n !== left) { left = n; since = Date.now(); }
        if (!n || Date.now() - since > 3000) break;
        await wait(500);
      }
    }
    const floored = await platform();
    res.placed = 0;
    const unfiltered = new Set<Placed>(); // not turned below: a turned inserter may take from the hub
    for (const p of [...open].sort((a, b) => a.name.localeCompare(b.name) || a.y - b.y || a.x - b.x)) {
      if (p.collector && !floorBuilt(p, floored)) continue; // its floor is not there yet: reported as not placed
      const item = protos.get(p.name)!.item, why = p.filters ? await putFiltered(p, item, spills(p, plan, s)) : await put(p, item);
      if (why) { failed.push(why); if (p.filters) unfiltered.add(p); } else res.placed++;
    }
    for (const p of plan.things) if (p.over) { const item = protos.get(p.name)!.item, why = await upgrade(p, item, !!stock[item]); if (why) failed.push(why); }
    await emptyHand();
    // The filters of what stood already, before it is turned.
    for (const p of plan.things) if (p.filters && !open.includes(p) && await thingAt(p)) { const why = await setFilters(p, false, false); if (why) { failed.push(why); unfiltered.add(p); } }
    for (const p of plan.things) if (!unfiltered.has(p)) { const why = await setFacing(p); if (why) failed.push(why); }
    for (const p of plan.things) if (p.recipe && await thingAt(p)) { const why = await setRecipe(p); if (why) failed.push(why); }
    // After the recipe: a machine without one shows no module slots.
    for (const p of plan.things) if (p.modules && await thingAt(p)) { const why = await setModules(p); if (why) failed.push(why); }
    if (plan.things.some((p) => p.modules)) { await emptyHand(); await closeWindows(); }

    s = await platform();
    seen.get(h.bridge)?.delete(surfaceName); // the hub has been taking from its stock
    stock = await stockOf(surfaceName, s.hub!);
    report(s, plan, protos, grams, stock, await ammoOnBelts(s, stock), false);
    const floor = new Set([...s.tiles, ...s.tileGhosts].map(([x, y]) => key(x, y)));
    const bare = plan.tiles.filter(([x, y]) => !floor.has(key(x, y))).length;
    if (bare) failed.push(`${bare} foundation tiles were not taken (they must touch the floor there is)`);
    if (failed.length) { res.problems = failed.slice(0, 20); res.reason = `${failed.length} parts of the plan are not as asked: ${failed[0]}. Next: call again with the same plan, it does what is left`; return; }
    res.ok = true;
  };

  await remote.run(o.layout ? () => runLayout(o.layout!) : run, PLATFORM_SECONDS);
  const why = res.reason ?? '';
  if (o.layout && !res.ok && /^(name one platform|no platform)/.test(why)) res.next ??= 'call again with platform set to one of the names in reason, and the same layout';
  else if (o.layout && !res.ok && (res.interrupted || /^timeout/.test(why))) res.next ??= 'call again with the same layout: it goes on from what stands, nothing is lost';
  return res;
}
