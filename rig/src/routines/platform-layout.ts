// Ready plans for a space platform (rig/data/platforms/NAME.json), as platform_build places them group by group: reading a
// file, what stands in its way, what is built and what is not as the file says, and the rockets that bring the rest. Only
// counting: the clicks are in platform-build.ts.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { covered, filtersShown, FOUNDATION, key, overhang, sameSpot, type Entry, type Placed, type Plan } from './platform-build.ts';
import { howMany, LIFT } from './launch-rocket.ts';
import type { Surface, Thing } from './platform-look.ts';

/** groups: in building order, foundation first. hub: what the hub holds before the ship can live from its own work. spares: for repairs on the way.
 *  A ship also has depart, the magazines in the hub for a round trip, depart_fluid, the fuel and the oxidizer for it, per_minute, what it makes of each
 *  fluid and of magazines over a planet (below 0: its guns use more than it makes), proven, the planets it was flown between in the lab without a loss,
 *  and no_supply, those of them where nothing can be sent up to it, with the magazines a round trip there leaves Nauvis with. */
export type Rate = { fluid: number; magazines?: number };
export type Layout = { name: string; depart?: number; depart_fluid?: number; per_minute?: Record<string, Rate>; proven?: string[]; no_supply?: Record<string, { depart: number }>; hub: Record<string, number>; spares: Record<string, number>; groups: { name: string; rows: Entry[] }[] };
export const LAYOUT_DIR = fileURLToPath(new URL('../../data/platforms/', import.meta.url));
export const layoutNames = (dir = LAYOUT_DIR): string[] => fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
export function readLayout(name: string, dir = LAYOUT_DIR): Layout | { error: string } {
  const known = layoutNames(dir);
  if (!known.includes(name)) return { error: `no layout is called "${name}"; there is: ${known.join(', ')}. Nothing was placed` };
  return JSON.parse(fs.readFileSync(path.join(dir, name + '.json'), 'utf8')) as Layout;
}

/** The ship these thrusters belong to: the layout that has just them, in these places (tiles from the hub's middle). */
export function shipOf(thrusters: { x: number; y: number }[], hub = { x: 0, y: 0 }, dir = LAYOUT_DIR): Layout | null {
  for (const name of layoutNames(dir)) {
    const l = readLayout(name, dir) as Layout, own = l.proven ? l.groups.flatMap((g) => g.rows).filter((r) => r.name === 'thruster') : [];
    if (own.length && own.length === thrusters.length && own.every((r) => thrusters.some((t) => t.x - hub.x === r.x && t.y - hub.y === r.y))) return l;
  }
  return null;
}

const HUB = 'space-platform-hub';
const HUB_TILES: [number, number][] = Array.from({ length: 64 }, (_, i) => [(i % 8) - 4, Math.floor(i / 8) - 4]);
const spot = (t: { name: string; x: number; y: number }) => `${t.name} ${t.x},${t.y}`;
/** The tiles beside a thing that have to stay empty space, by the game's placement rules (read on 2.1.28): four rows from a
 *  collector's middle on, and 90 tiles behind a thruster. */
export function mustBeEmpty(p: Placed): [number, number][] {
  const out: [number, number][] = [];
  if (p.collector) {
    for (let ahead = 1; ahead <= 4; ahead++) for (let side = -1; side <= 1; side++) {
      const [dx, dy] = p.dir === 0 ? [side, -ahead] : p.dir === 8 ? [side, ahead] : p.dir === 4 ? [ahead, side] : [-ahead, side];
      out.push([Math.floor(p.x + dx), Math.floor(p.y + dy)]);
    }
  } else if (p.name === 'thruster') {
    for (let y = Math.round(p.y + p.h / 2); y < p.y + 90; y++) for (let x = Math.round(p.x - p.w / 2); x < p.x + p.w / 2; x++) out.push([x, y]);
  }
  return out;
}
/** What stands (or is a ghost) where the layout has something else, and floor where it needs empty space. */
export function inTheWay(plan: Plan, s: Surface): string[] {
  const wanted = new Map<string, Placed>(), empty = new Map<string, Placed>();
  for (const p of plan.things) {
    for (const [x, y] of covered(p)) wanted.set(key(x, y), p);
    for (const [x, y] of mustBeEmpty(p)) empty.set(key(x, y), p);
  }
  const out: string[] = [];
  for (const t of s.things) {
    const over = covered(t).map(([x, y]) => wanted.get(key(x, y))).find((p) => p && !(t.name === p.name && sameSpot(t, p)));
    if (over) out.push(`${spot(t)}${t.ghost ? ' (a ghost)' : ''} where ${over.name} goes`);
  }
  const floor = [...s.tiles, ...s.tileGhosts].filter(([x, y]) => empty.has(key(x, y)));
  if (floor.length) out.push(`${floor.length} foundation (the first at ${floor[0].join(',')}) where ${empty.get(key(...floor[0]))!.name} needs empty space`);
  return out;
}

/** The floor a starter pack lays round the hub. */
export const PACK_TILES: [number, number][] = Array.from({ length: 100 }, (_, i) => [(i % 10) - 5, Math.floor(i / 10) - 5]);
/** Empty tiles that this floor shuts in. The game lets no platform have a hole ("cannot form doughnuts", measured on 2.1.28): the hub
 *  leaves out the last tile of every ring, and with it whatever stands there, for good. So they are floor too. */
export function holes(floor: [number, number][]): [number, number][] {
  const solid = new Set(floor.map(([x, y]) => key(x, y))), xs = floor.map((t) => t[0]), ys = floor.map((t) => t[1]);
  const x0 = Math.min(...xs) - 1, x1 = Math.max(...xs) + 1, y0 = Math.min(...ys) - 1, y1 = Math.max(...ys) + 1;
  const outside = new Set([key(x0, y0)]), todo: [number, number][] = [[x0, y0]];
  for (let t = todo.pop(); t; t = todo.pop()) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const x = t[0] + dx, y = t[1] + dy, k = key(x, y);
    if (x < x0 || x > x1 || y < y0 || y > y1 || solid.has(k) || outside.has(k)) continue;
    outside.add(k);
    todo.push([x, y]);
  }
  const out: [number, number][] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (!solid.has(key(x, y)) && !outside.has(key(x, y))) out.push([x, y]);
  return out;
}

/** How far an underground belt reaches, entry to exit, in tiles (2.1.28). */
export const REACH: Record<string, number> = { 'underground-belt': 5, 'fast-underground-belt': 7, 'express-underground-belt': 9, 'turbo-underground-belt': 11 };
/** Pairs of underground belts with empty space between them: they do not connect (measured on 2.1.28). */
export function gaps(plan: Plan, s: Surface): string[] {
  const floor = new Set([...s.tiles, ...s.tileGhosts, ...plan.tiles].map(([x, y]) => key(x, y)));
  const all: { name: string; x: number; y: number; dir: number; planned: boolean }[] = plan.things.filter((p) => REACH[p.name]).map((p) => ({ ...p, planned: true }));
  for (const t of s.things) if (REACH[t.name] && !all.some((p) => p.x === t.x && p.y === t.y)) all.push({ ...t, planned: false });
  const out: string[] = [], used = new Set<object>();
  const along = (b: { x: number; y: number; dir: number }) => (b.dir === 0 ? -b.y : b.dir === 8 ? b.y : b.dir === 4 ? b.x : -b.x);
  for (const a of all.sort((p, q) => along(p) - along(q))) {
    if (used.has(a)) continue;
    const across = a.dir === 0 || a.dir === 8;
    const b = all.find((c) => c !== a && !used.has(c) && c.name === a.name && c.dir === a.dir && (across ? c.x === a.x : c.y === a.y) && along(c) > along(a) && along(c) - along(a) <= REACH[a.name]);
    if (!b) continue;
    used.add(a).add(b);
    const n = along(b) - along(a);
    for (let i = 1; i < n; i++) {
      const x = Math.floor(a.x + ((b.x - a.x) * i) / n), y = Math.floor(a.y + ((b.y - a.y) * i) / n);
      if (floor.has(key(x, y)) || !(a.planned || b.planned)) continue;
      out.push(`${spot(a)} to ${b.x},${b.y}: an underground belt does not connect across empty space (no foundation at ${x},${y}). Lay foundation between them, or lead the belt round`);
      break;
    }
  }
  return out;
}

const WAYS: Record<number, string> = { 0: 'north', 4: 'east', 8: 'south', 12: 'west' };
/** Whether it faces as its row says; a row without direction does not care (a gun turret turns when it shoots). */
export const faces = (p: Placed, t: Thing): boolean => !p.rotates || !!p.anyDir || t.dir === p.dir;
/** Where a thing that stands or its ghost is not as its row says. */
export function wrong(p: Placed, t: Thing): string[] {
  const out: string[] = [];
  if (p.recipe && t.recipe !== p.recipe) out.push(`${spot(p)} has ${t.recipe ? `recipe ${t.recipe}` : 'no recipe'}, it needs ${p.recipe}`);
  if (!faces(p, t)) out.push(`${spot(p)} faces ${WAYS[t.dir] ?? t.dir}, it needs ${WAYS[p.dir]}`);
  if (p.filters && !filtersShown(t, p.filters)) out.push(`${spot(p)} lacks its filters (${p.filters.join(', ')})`);
  return out;
}

export type Progress = { line: string; built: number; ghosts: number; total: number; wrong: string[]; open: Placed[]; bare: number };
/** How much of each group stands, and what of it is a ghost, not there at all (open, bare) or not as the file says. */
export function progress(groups: { name: string; things: Placed[] }[], tiles: [number, number][], s: Surface): Progress {
  const built = new Set(s.tiles.map(([x, y]) => key(x, y))), ghosted = new Set(s.tileGhosts.map(([x, y]) => key(x, y)));
  const res: Progress = { line: '', built: 0, ghosts: 0, total: 0, wrong: [], open: [], bare: 0 };
  const parts: string[] = [];
  const count = (name: string, stands: number, ghosts: number, total: number) => {
    res.built += stands; res.ghosts += ghosts; res.total += total;
    parts.push(`${name} ${stands} of ${total}${ghosts ? ` (${ghosts} ghosts)` : ''}`);
  };
  const stands = tiles.filter(([x, y]) => built.has(key(x, y))).length, ghosts = tiles.filter(([x, y]) => ghosted.has(key(x, y))).length;
  res.bare = tiles.length - stands - ghosts;
  count('foundation', stands, ghosts, tiles.length);
  for (const g of groups) {
    if (!g.things.length) continue;
    const here = g.things.map((p) => s.things.find((t) => sameSpot(t, p)));
    count(g.name, here.filter((t) => t && !t.ghost).length, here.filter((t) => t?.ghost).length, g.things.length);
    here.forEach((t, i) => { if (!t) res.open.push(g.things[i]); else res.wrong.push(...wrong(g.things[i], t)); });
  }
  res.line = parts.join(', ');
  return res;
}

/** Whether a thing takes from the hub: what it would carry off without a filter is the whole stock. */
export function takesFromHub(p: Placed, s: Surface): boolean {
  if (!p.reach) return false;
  const [x, y] = p.reach.pick, [dx, dy] = p.dir === 4 ? [-y, x] : p.dir === 8 ? [-x, -y] : p.dir === 12 ? [y, -x] : [x, y];
  const from = key(Math.floor(p.x + dx), Math.floor(p.y + dy));
  return s.things.some((t) => t.name === HUB && covered(t).some(([a, b]) => key(a, b) === from));
}

export const MAGAZINE = 'firearm-magazine', PLATE = 'iron-plate';
/** Why plates are the better cargo for a ship that platesFeed is true of (4 plates a magazine, 10 kg a magazine, 1 kg a plate); follows its name. */
export const PLATES_BETTER = `makes magazines itself from the ${PLATE} in its hub: a rocket of 1000 ${PLATE} becomes 250 ${MAGAZINE} on board, one of magazines brings 100 (it makes about 12 a minute of them, so 20 minutes for the lot). So send ${PLATE}, and ready magazines only as many as empty guns need at once`;
/** Whether an inserter that stands carries plates from the hub to an assembling machine that makes magazines. */
export function platesFeed(things: Thing[]): boolean {
  const stands = things.filter((t) => !t.ghost), over = (t: Thing, x: number, y: number) => Math.abs(x - t.x) < t.w / 2 && Math.abs(y - t.y) < t.h / 2;
  return stands.some((i) => {
    if (!i.name.endsWith('inserter')) return false;
    const n = i.name === 'long-handed-inserter' ? 2 : 1, dx = i.dir === 4 ? n : i.dir === 12 ? -n : 0, dy = i.dir === 8 ? n : i.dir === 0 ? -n : 0;
    // It faces the side it takes from. Without icons (no filter, or alt mode off) it takes what the machine wants.
    const passes = !i.filter || (i.filter.items ?? []).includes(PLATE) !== (i.filter.mode === 'blacklist');
    return passes && stands.some((t) => t.name === HUB && over(t, i.x + dx, i.y + dy)) && stands.some((t) => t.recipe === MAGAZINE && over(t, i.x - dx, i.y - dy));
  });
}
const TURRET = 'gun-turret', PANEL = 'solar-panel', BELT = 'transport-belt';
/** One solar panel feeds so many fast inserters that reload guns: one is enough for the six of cargo-ship over Vulcanus (measured on 2.1.28). */
const RELOADERS_A_PANEL = 8;
const next = (p: Placed, [x, y]: [number, number]): string => {
  const [dx, dy] = p.dir === 4 ? [-y, x] : p.dir === 8 ? [-x, -y] : p.dir === 12 ? [y, -x] : [x, y];
  return key(Math.floor(p.x + dx), Math.floor(p.y + dy));
};
/** These things and all that carries something to them: inserters with what they take from, belts from end to end with the collectors and
 *  the hub's inserters that fill them, and what clears such a belt. A machine that only gives back to the belt is not followed. */
function fedBy(seeds: Placed[], things: Placed[]): Placed[] {
  const part = new Set(seeds), at = new Map<string, Placed | 'hub'>(things.flatMap((p) => covered(p).map(([x, y]): [string, Placed] => [key(x, y), p])));
  for (const [x, y] of HUB_TILES) at.set(key(x, y), 'hub');
  const belt = (p: Placed | 'hub' | undefined) => p !== undefined && p !== 'hub' && p.name === BELT, has = (p: Placed | 'hub' | undefined) => p !== undefined && p !== 'hub' && part.has(p);
  for (let n = -1; n !== part.size;) {
    n = part.size;
    for (const p of things) {
      if (belt(p)) {
        const to = at.get(next(p, [0, -1]));
        if (belt(to) && (has(p) || has(to))) part.add(p).add(to as Placed);
      }
      if (!p.reach || part.has(p)) continue;
      const from = at.get(next(p, p.reach.pick)), to = at.get(next(p, p.reach.drop));
      const feeds = has(to) && (!belt(to) || from === 'hub' || has(from) || (from as Placed | undefined)?.collector);
      const clears = has(from) && (belt(from) ? !to : to === 'hub');
      if (!feeds && !clears) continue;
      part.add(p);
      if (from && from !== 'hub') part.add(from);
    }
  }
  return [...part];
}
/** What a layout with gun turrets is built from first, so that it can defend itself where asteroids come (measured over Vulcanus: a bare
 *  floor loses about 20 tiles in 8 minutes, and the more the bigger it is): the turrets with what reloads them and one solar panel, then what makes
 *  magazines on board with the other panels, then the rest. A layout without turrets has one stage. */
export function stages(things: Placed[]): Placed[][] {
  const turrets = things.filter((p) => p.name === TURRET);
  if (!turrets.length) return [things];
  const pack = new Set(PACK_TILES.map(([x, y]) => key(x, y))), bare = (p: Placed) => covered(p).filter(([x, y]) => !pack.has(key(x, y))).length;
  const guns = fedBy(turrets, things), panels = things.filter((p) => p.name === PANEL).sort((a, b) => bare(a) - bare(b));
  guns.push(...panels.slice(0, Math.ceil(guns.filter((p) => p.reach).length / RELOADERS_A_PANEL)));
  const maker = things.filter((p) => p.recipe === MAGAZINE);
  const line = maker.length ? [...fedBy(maker, things), ...panels].filter((p) => !guns.includes(p)) : [];
  return [...[guns, line].filter((l) => l.length), things.filter((p) => !guns.includes(p) && !line.includes(p))];
}
/** The floor these things stand on, with the tiles that it shuts in. */
const floorOf = (things: Placed[]): [number, number][] => {
  const floor = new Map(things.flatMap((p) => covered(p).filter(([x, y]) => !overhang(p)(x, y))).map((t) => [key(...t), t]));
  return [...floor.values(), ...holes([...PACK_TILES, ...floor.values()])];
};
/** What to lay now: the first stages up to the one whose floor does not stand yet. The hub lays open floor in no order (measured on
 *  2.1.28), so with all of it on order at once the floor of the guns comes last as often as first. */
export function due(tiles: [number, number][], things: Placed[], s: Surface): { tiles: [number, number][]; things: Placed[] } {
  const built = new Set(s.tiles.map(([x, y]) => key(x, y))), now: Placed[] = [], all = stages(things);
  for (const stage of all.slice(0, -1)) {
    now.push(...stage);
    const floor = floorOf(now);
    if (floor.some(([x, y]) => !built.has(key(x, y)))) return { tiles: floor, things: now };
  }
  return { tiles, things };
}
/** Where no asteroid does harm to a platform that stands still. */
const CALM = ['nauvis'];
/** Whether a platform over this planet is shot at by asteroids; on its way (null) no rocket reaches it. */
export const asteroidsOver = (location: string | null): boolean => location !== null && !CALM.includes(location);
export const AMMO = [MAGAZINE, 'piercing-rounds-magazine', 'uranium-rounds-magazine'], POWER = [PANEL, 'accumulator', 'steam-turbine', 'steam-engine', 'fusion-generator'];
/** What keeps the guns that stand from shooting: no magazine in the hub (what is in the turrets is soon gone), inserters without any power. */
export function silent(s: Surface, stock: Record<string, number>, onBelts: Record<string, number> = {}): { magazines: boolean; power: boolean } {
  const stands = s.things.filter((t) => !t.ghost), guns = stands.some((t) => t.name === TURRET);
  return {
    magazines: guns && !AMMO.some((a) => (stock[a] ?? 0) + (onBelts[a] ?? 0) > 0),
    power: guns && stands.some((t) => t.name.endsWith('inserter')) && !stands.some((t) => POWER.includes(t.name)),
  };
}
/** The same in words, or '' where nothing comes. */
export const silentText = (why: { magazines: boolean; power: boolean; unfed?: boolean }, location: string | null): string => (asteroidsOver(location) && (why.magazines || why.power || why.unfed)
  ? `the guns fall silent and asteroids come over ${location}: ${[why.magazines ? 'no magazine in the hub' : '', why.power ? 'no power for the inserters' : '', why.unfed ? 'no inserter loads them' : ''].filter(Boolean).join(', ')}` : '');

/** An inserter fills a gun turret up to this many magazines; so many of a kind at least are worth sending while inserters carry it about. */
const TURRET_HOLDS = 10, IN_HANDS = 20;
/** Where asteroids come, a hub with fewer magazines than this gets them with the next rocket. */
const UNDERWAY = 20;
export type Item = { item: string; count: number };
/** What the hub lacks, in the order it is needed: the stages of a layout with guns one by one, magazines with the first; of the rest foundation,
 *  then each kind with the last group that uses it (an inserter after the machines); the spares, and what the hub starts with.
 *  danger: asteroids come where the platform is. need: what the open parts take (needs in platform-build.ts). */
export function missing(layout: Layout, groups: { name: string; things: Placed[] }[], need: Record<string, number>, itemOf: (name: string) => string, stock: Record<string, number>, s: Surface, grams: Record<string, number>, onBelts: Record<string, number> = {}, danger = false): Item[] {
  const stage = (item: string) => (item === FOUNDATION ? -1 : groups.findLastIndex((g) => g.things.some((p) => itemOf(p.name) === item)));
  const things = groups.flatMap((g) => g.things), built = new Set(s.tiles.map(([x, y]) => key(x, y))), left = { ...need }, held = { ...stock };
  /** So many of what is needed, less what the hub holds; the rest stays for the later stages. */
  const take = (item: string, n: number): Item[] => {
    const now = Math.min(n, left[item] ?? 0), has = Math.min(now, held[item] ?? 0);
    left[item] = (left[item] ?? 0) - now;
    held[item] = (held[item] ?? 0) - has;
    return now > has ? [{ item, count: now - has }] : [];
  };
  const out: Item[] = [], all = stages(things), sofar: Placed[] = [];
  const guns = things.filter((p) => p.name === TURRET).length, lies = guns ? (stock[MAGAZINE] ?? 0) + (onBelts[MAGAZINE] ?? 0) : 0;
  let magazines = 0;
  all.slice(0, -1).forEach((part, i) => {
    sofar.push(...part);
    const count: Record<string, number> = { [FOUNDATION]: floorOf(sofar).filter(([x, y]) => !built.has(key(x, y))).length };
    for (const p of part) if (!s.things.some((t) => !t.ghost && sameSpot(t, p))) count[itemOf(p.name)] = (count[itemOf(p.name)] ?? 0) + 1;
    const items = Object.entries(count).flatMap(([item, n]) => take(item, n));
    // With the first guns: magazines as far as their rockets have room. Later only where they are shot away.
    if (!i) {
      const g = items.reduce((n, x) => n + x.count * (grams[x.item] || LIFT), 0), room = Math.floor((Math.ceil(g / LIFT) * LIFT - g) / (grams[MAGAZINE] || LIFT));
      magazines = Math.max(0, (!s.things.some((t) => !t.ghost && t.name === TURRET) ? Math.min(guns * TURRET_HOLDS, room) : danger ? UNDERWAY : 0) - lies);
      items.push({ item: MAGAZINE, count: magazines });
    }
    out.push(...items);
  });
  out.push(...Object.keys(left).flatMap((item) => take(item, left[item])).sort((a, b) => stage(a.item) - stage(b.item) || (grams[b.item] ?? 0) - (grams[a.item] ?? 0)));
  const extra = (list: Record<string, number>) => Object.entries(list).map(([item, n]) => ({ item, count: n - Math.max(0, (stock[item] ?? 0) - (need[item] ?? 0)) })).sort((a, b) => (grams[b.item] ?? 0) - (grams[a.item] ?? 0));
  out.push(...extra(layout.spares));
  // Once an inserter carries an item out of the hub, what lies on the belt and in the turrets counts too; what is in the hands of inserters is not worth a rocket.
  const works = (item: string) => groups.some((g) => g.things.some((p) => p.filters?.includes(item) && takesFromHub(p, s) && s.things.some((t) => !t.ghost && sameSpot(t, p))));
  const turrets = s.things.filter((t) => !t.ghost && t.name === 'gun-turret').length;
  for (const x of extra(layout.hub)) {
    if (x.item === MAGAZINE) x.count -= magazines;
    if (!works(x.item)) { out.push(x); continue; }
    const lies = onBelts[x.item] ?? 0, count = x.count - lies - (lies ? turrets * TURRET_HOLDS : 0);
    if (count >= IN_HANDS) out.push({ ...x, count });
  }
  return out.filter((x) => x.count > 0);
}

export type Rocket = { rockets: number; kg: number; cargo: Item[] };
/** The items as rockets of at most a ton, in their order: each goes into the first rocket with room, so a later small one fills an earlier gap. */
export function rockets(items: Item[], grams: Record<string, number>): Rocket[] {
  const all: { left: number; cargo: Item[] }[] = [];
  for (const { item, count } of items) {
    const weight = grams[item] || LIFT;
    let open = count;
    for (let i = 0; open > 0; i++) {
      const r = all[i] ??= { left: LIFT, cargo: [] };
      const n = Math.min(open, r.cargo.length ? howMany(r.left, weight) : Math.max(1, howMany(r.left, weight))); // a piece above a ton gets a rocket of its own
      if (!n) continue;
      const same = r.cargo.find((c) => c.item === item);
      if (same) same.count += n; else r.cargo.push({ item, count: n });
      r.left -= n * weight;
      open -= n;
    }
  }
  const out: Rocket[] = [];
  for (const { left, cargo } of all) {
    const last = out.at(-1);
    if (last && JSON.stringify(last.cargo) === JSON.stringify(cargo)) last.rockets++;
    else out.push({ rockets: 1, kg: Math.round((LIFT - left) / 100) / 10, cargo });
  }
  return out;
}
/** The items as plain counts, each kind once. */
export function counts(items: Item[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { item, count } of items) out[item] = (out[item] ?? 0) + count;
  return out;
}
