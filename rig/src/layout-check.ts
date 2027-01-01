// Offline checks of the layout files (docs/layouts/*.json, rig/data/platforms/*.json): faults a program can find before
// anything reaches the game. Pure but for reading the files; sizes, recipes and pole supply come from data/gamedata.json.
import fs from 'node:fs';
import { loadGameData, type GameData } from './gamedata.ts';
import { REACH as BELT_REACH } from './routines/platform-layout.ts';

export type Rule = 'name' | 'overlap' | 'bounds' | 'recipe' | 'underground' | 'power' | 'lightning' | 'hub-slots' | 'parts';
export type Finding = { layout: string; rule: Rule; where: string; text: string };
export type Row = { name: string; x: number; y: number; direction?: string; recipe?: string; type?: string; filter?: string; filters?: string[];
  requests?: Record<string, number>; modules?: string[] | Record<string, number>; w?: number; h?: number; remove?: boolean };
export type File = {
  surface?: string; area?: { left_top: [number, number]; right_bottom: [number, number] };
  groups: { name: string; entities?: Row[]; rows?: Row[] }[];
  parts?: Record<string, number | { count: number }>; tiles?: number; hub?: Record<string, number>; spares?: Record<string, number>;
  cargo?: Record<string, number>; depart?: number; wires?: { item: string; comparator: string; count: number }[];
};

export const LAYOUT_DIRS = { ground: new URL('../../docs/layouts/', import.meta.url), platform: new URL('../data/platforms/', import.meta.url) };
/** The layouts of one base, in building order: a later one stands on the poles and rods of those before it. */
const TOGETHER = ['fulgora-start', 'fulgora-scrap', 'fulgora-science'];
const FOUNDATION = 'space-platform-foundation', HUB = 'space-platform-hub';
/** The starter pack's floor is 10 by 10 tiles, and it brings 10 foundation of the ones a file's rows lay. */
const PACK = 10, PACK_ITEMS = 10;
/** max_underground_distance of pipe-to-ground (2.1.28). */
const PIPE_REACH = 10;
/** Tiles from a lightning rod that every part on Fulgora has to be within. */
export const ROD_REACH = 15;
export const HUB_SLOTS = 59;
const BAY_SLOTS = 20;
/** stack_size of 2.1.28, of what a hub is asked to hold (gamedata.json has none). An item that is missing here is a finding. */
const STACKS: Record<string, number> = {
  rocket: 100, 'firearm-magazine': 100, explosives: 50, 'iron-plate': 100, 'iron-ore': 50, carbon: 50, ice: 50, 'metallic-asteroid-chunk': 1, 'carbonic-asteroid-chunk': 1,
  'oxide-asteroid-chunk': 1, [FOUNDATION]: 100, 'rocket-turret': 10, 'gun-turret': 50, thruster: 10, 'asteroid-collector': 10, 'storage-tank': 50, pipe: 100,
  'transport-belt': 100, inserter: 50, 'fast-inserter': 50, 'solar-panel': 50, 'repair-pack': 100,
};
const DELTA: Record<string, [number, number]> = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] };
const OPPOSITE: Record<string, string> = { north: 'south', south: 'north', east: 'west', west: 'east' };
const POWERED = ['assembling-machine', 'furnace', 'inserter', 'mining-drill', 'roboport', 'rocket-silo', 'lab', 'pump', 'radar', 'beacon', 'accumulator'];

let data: GameData | undefined;
const game = (): GameData => (data ??= loadGameData());
const spot = (e: Row) => `${e.name} ${e.x},${e.y}`;
const rowsOf = (f: File): Row[] => f.groups.flatMap((g) => g.entities ?? g.rows ?? []);

/** Tiles east-west and north-south as the entity stands; undefined: no size is known. */
export function sizeOf(e: Row): [number, number] | undefined {
  if (e.name === HUB) return [8, 8];
  const size = game().tiers[e.name]?.size;
  if (!size) return undefined;
  const [w, h] = size.split('x').map(Number) as [number, number];
  return e.direction === 'east' || e.direction === 'west' ? [h, w] : [w, h];
}
function tiles(e: Row, [w, h]: [number, number]): string[] {
  const out: string[] = [];
  for (let y = Math.round(e.y - h / 2); y < Math.round(e.y + h / 2); y++) for (let x = Math.round(e.x - w / 2); x < Math.round(e.x + w / 2); x++) out.push(`${x},${y}`);
  return out;
}

/** What stands after all rows, on a platform: a remove row takes its thing away, and a row in the same place and size replaces it. */
function standingRows(rows: Row[]): Row[] {
  let out: Row[] = [];
  for (const r of rows) {
    if (r.name === FOUNDATION) continue;
    const same = (o: Row) => o.x === r.x && o.y === r.y && String(sizeOf(o)) === String(sizeOf(r));
    if (r.remove) out = out.filter((o) => !(o.name === r.name && o.x === r.x && o.y === r.y));
    else out = [...out.filter((o) => !same(o)), r];
  }
  return out;
}

/** before: the layouts of the same base that are built before this one. */
export function checkLayout(layout: string, file: File, before: File[] = []): Finding[] {
  const out: Finding[] = [];
  const add = (rule: Rule, where: string, text: string) => out.push({ layout, rule, where, text });
  const g = game(), platform = file.groups.some((x) => x.rows);
  const raw = rowsOf(file);
  const own = platform ? standingRows(raw) : raw;
  const earlier = before.flatMap(rowsOf), all = [...earlier, ...own];

  // ----- names -----
  const items = new Set([...Object.keys(g.tiers), ...Object.keys(g.fuels), ...Object.values(g.recipes).flatMap((r) => [...r.ingredients, ...r.results].map((p) => p.name))]);
  const item = (name: string, where: string) => { if (!items.has(name)) add('name', where, `no item is called ${name}`); };
  for (const e of raw) {
    if (!g.tiers[e.name] && e.name !== HUB && e.name !== FOUNDATION) add('name', spot(e), `no entity is called ${e.name}`);
    for (const i of [...(e.filter ? [e.filter] : []), ...(e.filters ?? []), ...Object.keys(e.requests ?? {}), ...(Array.isArray(e.modules) ? e.modules : Object.keys(e.modules ?? {}))]) item(i, spot(e));
  }
  for (const key of ['hub', 'spares', 'cargo', 'parts'] as const) for (const i of Object.keys(file[key] ?? {})) item(i, key);
  for (const w of file.wires ?? []) item(w.item, 'wires');

  // ----- overlap, and the floor or the area -----
  const pack = platform ? Array.from({ length: PACK * PACK }, (_, i) => `${(i % PACK) - PACK / 2},${Math.floor(i / PACK) - PACK / 2}`) : [];
  const floor = new Set(pack);
  for (const r of raw) if (r.name === FOUNDATION) for (let dy = 0; dy < (r.h ?? 1); dy++) for (let dx = 0; dx < (r.w ?? 1); dx++) floor.add(`${r.x + dx},${r.y + dy}`);
  const taken = new Map<string, Row>(platform ? tiles({ name: HUB, x: 0, y: 0 }, [8, 8]).map((t): [string, Row] => [t, { name: HUB, x: 0, y: 0 }]) : []);
  for (const e of all) {
    const size = sizeOf(e), mine = !earlier.includes(e);
    if (!size) continue;
    const covers = tiles(e, size), hit = covers.map((t) => taken.get(t)).find(Boolean);
    if (hit && mine) add('overlap', spot(e), `${spot(e)} stands on ${spot(hit)}`);
    for (const t of covers) taken.set(t, e);
    if (!mine) continue;
    const a = file.area;
    if (a && (e.x - size[0] / 2 < a.left_top[0] || e.y - size[1] / 2 < a.left_top[1] || e.x + size[0] / 2 > a.right_bottom[0] || e.y + size[1] / 2 > a.right_bottom[1])) add('bounds', spot(e), `${spot(e)} leaves the area of the file`);
    // A collector's front row hangs over empty space.
    if (platform && file.tiles !== undefined && e.name !== 'asteroid-collector' && covers.some((t) => !floor.has(t))) add('bounds', spot(e), `${spot(e)} has no foundation under it`);
  }

  // ----- recipes -----
  for (const e of raw) {
    if (!e.recipe) continue;
    const recipe = g.recipes[e.recipe], machine = g.machines[e.name];
    if (!recipe) add('recipe', spot(e), `no recipe is called ${e.recipe}`);
    else if (g.tiers[e.name]?.type === 'furnace') add('recipe', spot(e), `${e.name} takes no recipe (given ${e.recipe}): the build would never be complete`);
    else if (!machine || !recipe.categories.some((c) => machine.categories.includes(c))) add('recipe', spot(e), `${e.name} cannot make ${e.recipe} (${recipe.categories.join(', ')})`);
  }

  // ----- underground belts and pipes -----
  // A platform row names no end: there, as platform_build pairs them, each takes the next one ahead that is free.
  const paired = new Set<Row>();
  const along = (e: Row) => { const [dx, dy] = DELTA[e.direction ?? 'north']!; return e.x * dx + e.y * dy; };
  for (const e of [...own].sort((a, b) => along(a) - along(b))) {
    const belt = e.name.endsWith('underground-belt'), pipe = e.name === 'pipe-to-ground';
    if ((!belt && !pipe) || paired.has(e)) continue;
    const dir = e.direction ?? 'north', reach = belt ? BELT_REACH[e.name]! : PIPE_REACH, loose = belt && e.type === undefined;
    // A belt input looks ahead and an output back; a pipe looks away from its open end, to one that opens the other way.
    const [dx, dy] = DELTA[pipe || e.type === 'output' ? OPPOSITE[dir]! : dir]!;
    const way = pipe ? OPPOSITE[dir]! : dir;
    let partner: Row | undefined;
    for (let n = 1; n <= reach && !partner; n++) partner = all.find((o) => o.name === e.name && o.x === e.x + n * dx && o.y === e.y + n * dy && (o.direction ?? 'north') === way && !(loose && paired.has(o)));
    if (loose && partner) paired.add(e).add(partner);
    if (!partner || (belt && !loose && partner.type === e.type)) add('underground', spot(e), `${spot(e)}${e.type ? ` (${e.type})` : ''} has no partner within ${reach} tiles`);
  }

  // ----- power: only where the base brings poles of its own -----
  const poles = all.filter((p) => g.tiers[p.name]?.type === 'electric-pole');
  if (!platform && poles.length) {
    for (const e of own) {
      const t = g.tiers[e.name], size = sizeOf(e);
      if (!t || !size || t.burns || !POWERED.includes(t.type)) continue;
      const fed = poles.some((p) => { const r = g.tiers[p.name]!.rate!; return Math.abs(e.x - p.x) < r + size[0] / 2 && Math.abs(e.y - p.y) < r + size[1] / 2; });
      if (!fed) add('power', spot(e), `${spot(e)} is in the supply area of no pole of the layout`);
    }
  }

  // ----- lightning -----
  if (file.surface === 'fulgora') {
    const rods = all.filter((r) => r.name === 'lightning-rod' || r.name === 'lightning-collector');
    for (const e of own) {
      const far = Math.min(Infinity, ...rods.map((r) => Math.hypot(e.x - r.x, e.y - r.y)));
      if (far > ROD_REACH) add('lightning', spot(e), `${spot(e)} is ${far === Infinity ? 'covered by no rod' : `${far.toFixed(1)} tiles from the next rod`}`);
    }
  }

  // ----- hub slots for the stock the file asks for: what it is loaded with, what wires let pile up, and the spares -----
  if (platform && (file.hub || file.spares)) {
    const most: Record<string, number> = { ...file.hub };
    const atLeast = (i: string, n: number) => { most[i] = Math.max(most[i] ?? 0, n); };
    if (file.depart) atLeast('firearm-magazine', file.depart);
    for (const w of file.wires ?? []) if (w.comparator === '<') atLeast(w.item, w.count);
    let slots = 0;
    for (const [i, n] of [...Object.entries(most), ...Object.entries(file.spares ?? {})]) {
      if (STACKS[i]) slots += Math.ceil(n / STACKS[i]);
      else add('hub-slots', i, `the stack size of ${i} is not in layout-check's table`);
    }
    const room = HUB_SLOTS + BAY_SLOTS * own.filter((e) => e.name === 'cargo-bay').length;
    if (slots > room) add('hub-slots', 'hub', `the stated stock needs ${slots} slots, the hub and its cargo bays give ${room}`);
  }

  // ----- the bill of materials -----
  if (file.parts) {
    const count: Record<string, number> = {};
    for (const e of own) count[e.name] = (count[e.name] ?? 0) + 1;
    if (platform) {
      const laid = floor.size - pack.length;
      if (file.tiles !== undefined && floor.size !== file.tiles) add('parts', 'tiles', `tiles says ${file.tiles}, the floor is ${floor.size}`);
      count[FOUNDATION] = laid - PACK_ITEMS;
    }
    for (const name of new Set([...Object.keys(count), ...Object.keys(file.parts)])) {
      const p = file.parts[name], stated = typeof p === 'number' ? p : p?.count ?? 0;
      if (stated !== (count[name] ?? 0)) add('parts', name, `parts says ${stated} ${name}, the rows need ${count[name] ?? 0}`);
    }
  }
  return out;
}

const read = (dir: URL, name: string): File => JSON.parse(fs.readFileSync(new URL(`${name}.json`, dir), 'utf8')) as File;
const namesIn = (dir: URL): string[] => fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();

/** The findings of one layout file of the repository. */
export function checkNamed(name: string, dir: URL = LAYOUT_DIRS.ground): Finding[] {
  const at = TOGETHER.indexOf(name);
  return checkLayout(name, read(dir, name), at > 0 ? TOGETHER.slice(0, at).map((n) => read(dir, n)) : []);
}
/** Every layout file of the repository. */
export const checkAll = (): Finding[] => Object.values(LAYOUT_DIRS).flatMap((dir) => namesIn(dir).flatMap((n) => checkNamed(n, dir)));
