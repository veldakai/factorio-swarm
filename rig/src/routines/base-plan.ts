// Ready bases (rig/data/bases/NAME.json) as base_layout uses them, the pure part: reading a file, a group's rows as world entries, its end
// points for route_belt and route_pipe, and the search for a place by an anchor's rule. The land comes from the player's charted map only.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boxAt, DIR_NUM, DIRS, snap, vec, type Dir, type Proto } from '../build.ts';
import type { Box, Pos } from '../senses.ts';
import type { PlanEntry } from './build-plan.ts';
import { layoutNames } from './build-layout.ts';

/** x, y: tiles from the middle of the anchor tile. type: an underground belt's end. An inserter's direction is the side it takes from. */
export type Row = { name: string; x: number; y: number; direction?: Dir; recipe?: string; type?: 'input' | 'output'; filters?: string[];
  /** Its recipe is unlocked only by what this base makes: until then the machine stands without it, and a later call sets it. */ later?: true };
/** instead_of: it replaces that group; one of the two is built. from_bag: only when the bag has its machines, not because they are researched.
 *  like: in the file, in place of rows: the same rows as that group. */
export type Group = { name: string; anchor: string; first?: string; when?: string; instead_of?: string; from_bag?: true; like?: string; rows: Row[] };
/** A line between groups. from, to: "ANCHOR x,y", or words. */
export type Run = { what: string; from: string; to: string; why?: string };
export type Stage = { id: string; name: string; groups: Group[]; runs?: Run[]; makes?: string; before?: string };
/** An anchor's rule for the search. on: it stands on this well, yield percent or more; ore: its drills lie on this ore, share of the tiles
 *  under them; free: x0, y0, x1, y1 round it without cliffs, liquid and the ores of no_ore; ways: the shortest sum of these ways wins,
 *  each from a place relative to the anchor to lava or an ore; beside: the place at x, y from another anchor comes first, where the groups of both
 *  meet without a line, and only the group itself has to fit there. */
export type Find = { beside?: [string, number, number]; on?: string; yield?: number; ore?: string; share?: number; free?: [number, number, number, number]; no_ore?: string[]; ways?: { to: string; from: [number, number] }[] };
export type Base = { name: string; /** The surface it is for: a search, a check and a build work nowhere else. */ planet: string; about: string; /** What unlocks a recipe that no science pack does: recipe name to what to do. */ unlock?: Record<string, string>;
  /** What each trip of the ship brings, by rocket. */ cargo?: { trips: { trip: number; reaches: string; rockets: { kg: number; items: Record<string, number> }[] }[] }; anchors: Record<string, { is: string; choose: string; find?: Find }>; stages: Stage[] };

export const BASE_DIR = fileURLToPath(new URL('../../data/bases/', import.meta.url));
export const baseNames = (dir = BASE_DIR): string[] => fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
const fileOf = (name: string, dir: string): Base => JSON.parse(fs.readFileSync(path.join(dir, name + '.json'), 'utf8')) as Base;
/** The file by name; an empty name is the one base of the planet, when exactly one is for it. */
export function readBase(name: string, dir = BASE_DIR, planet?: string): Base | { error: string } {
  const known = baseNames(dir), here = name ? [] : known.filter((n) => fileOf(n, dir).planet === planet), pick = name || (here.length === 1 ? here[0]! : '');
  if (!known.includes(pick)) {
    if (!name) return { error: here.length ? `name a layout, several are for ${planet}: ${here.join(', ')}` : `no ready base exists for ${planet ?? 'an unknown planet'}; each base works on its own planet only: ${known.map((n) => `${n} (${fileOf(n, dir).planet})`).join(', ')}` };
    const builds = layoutNames();
    if (builds.includes(name)) return { error: `"${name}" is a build layout, not a ready base: call build_layout with name ${name}` };
    return { error: `no base is called "${name}"; there is: ${known.join(', ')} (base_layout). No build layout is called that either; build_layout has: ${builds.join(', ')}` };
  }
  const base = fileOf(pick, dir), all = base.stages.flatMap((s) => s.groups);
  for (const g of all) if (g.like) g.rows = all.find((o) => o.name === g.like)!.rows;
  return base;
}

/** The stage (by id or name) and group asked for; a group's name alone is enough when only one stage has it. */
export function pickGroup(base: Base, stage: string, group: string): { stage: Stage; group: Group } | { error: string } {
  const is = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const stages = stage ? base.stages.filter((s) => is(s.id, stage) || is(s.name, stage)) : base.stages;
  if (!stages.length) return { error: `no stage "${stage}"; there is: ${base.stages.map((s) => `${s.id} (${s.name})`).join(', ')}` };
  const hits = stages.flatMap((s) => s.groups.filter((g) => is(g.name, group)).map((g) => ({ stage: s, group: g })));
  if (hits.length === 1) return hits[0]!;
  return { error: `${hits.length ? 'several stages have a' : 'no'} group "${group}"; there is: ${stages.map((s) => `${s.id}: ${s.groups.map((g) => g.name).join(', ')}`).join('; ')}` };
}

/** The group that this one replaces, or that replaces it. */
export const rivalOf = (base: Base, g: Group): Group | undefined => base.stages.flatMap((s) => s.groups).find((o) => o.anchor === g.anchor && (o.instead_of === g.name || g.instead_of === o.name));
/** The rows of a group that its rival does not have. */
export const ownRows = (g: Group, rival: Group): Row[] => g.rows.filter((r) => !rival.rows.some((o) => o.name === r.name && o.x === r.x && o.y === r.y));

/** The middle of the tile a position lies on: what a row is relative to. */
export const anchorAt = (p: Pos): Pos => ({ x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + 0.5 });
export const entryOf = (r: Row, at: Pos): PlanEntry => ({
  name: r.name, x: at.x + r.x, y: at.y + r.y, ...(r.direction ? { direction: r.direction } : {}), ...(r.recipe ? { recipe: r.recipe } : {}), ...(r.type ? { underground: r.type } : {}),
});
/** Where the anchors of a base are is remembered under this kind and key. The key has the planet: nothing is placed or remembered on another surface. */
export const KIND = 'base';
export const keyOf = (base: Pick<Base, 'planet' | 'name'>, anchor: string): string => `${base.planet}|${base.name}|${anchor}`;
export const place = (p: Pos): string => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
/** The words of a group with every place "at x,y" (or "at x,y and x,y") as world coordinates. */
export const inWorld = (text: string, at: Pos): string => text.replace(/\b(at|At|and) (-?\d+(?:\.\d+)?), ?(-?\d+(?:\.\d+)?)/g, (_, w, x, y) => `${w} ${place({ x: at.x + Number(x), y: at.y + Number(y) })}`);

// ---------- the land ----------

export const L_LAVA = 1, L_BLOCKED = 2, L_THING = 4, L_NATURE = 8, L_GUARDED = 16, L_UNKNOWN = 32;
/** Beyond the piece of land that was looked at. */
export const L_OUTSIDE = 64;
/** In the live claim of another agent. */
export const L_CLAIMED = 128;
/** Bits a place must not have. Rocks and trees are no obstacle, they are mined first. */
const BAD = L_LAVA | L_BLOCKED | L_THING | L_GUARDED | L_UNKNOWN | L_OUTSIDE | L_CLAIMED;
const BIT_WORDS: [number, string][] = [[L_OUTSIDE, 'beyond the land looked at'], [L_UNKNOWN, 'land not charted'], [L_GUARDED, 'a demolisher area'], [L_CLAIMED, 'the claim of another agent'], [L_LAVA, 'lava'], [L_BLOCKED, 'a cliff or water'], [L_THING, 'something that stands there']];
export type Well = { name: string; x: number; y: number; yield: number };
/** A rock or tree, with the ground it takes. */
export type Rock = { name: string; x: number; y: number; box?: Box };
/** A thing of the own force. dir: only of what is placed facing one way for good (belts, inserters, pipes to ground); a machine may be turned later. */
export type Thing = { name: string; x: number; y: number; dir?: number };
/** cells: the bits above for each tile; ore: 0, or 1 + the index of the ore in ores; own: the own things that were asked for. */
export type Land = { x: number; y: number; w: number; h: number; cells: Uint8Array; ore: Uint8Array; ores: string[]; wells: Well[]; rocks: Rock[]; own?: Thing[] };
export const landAt = (l: Land, x: number, y: number): number => (x < l.x || y < l.y || x >= l.x + l.w || y >= l.y + l.h ? L_OUTSIDE : l.cells[(y - l.y) * l.w + x - l.x]!);

/** Marks the areas that are closed to this agent. A tile more on every side: the hands judge a part with half a tile round it. */
export function markClaims(l: Land, claims: Box[]): void {
  for (const { left_top: a, right_bottom: b } of claims) for (let y = Math.max(l.y, Math.floor(a.y) - 1); y < Math.min(l.y + l.h, b.y + 1); y++)
    for (let x = Math.max(l.x, Math.floor(a.x) - 1); x < Math.min(l.x + l.w, b.x + 1); x++) l.cells[(y - l.y) * l.w + x - l.x]! |= L_CLAIMED;
}

export const tilesIn = (b: Box): Pos[] => {
  const out: Pos[] = [];
  for (let y = Math.floor(b.left_top.y + 0.05); y < b.right_bottom.y - 0.05; y++) for (let x = Math.floor(b.left_top.x + 0.05); x < b.right_bottom.x - 0.05; x++) out.push({ x, y });
  return out;
};
/** The tiles a group covers, relative to the anchor tile. */
export function footprint(rows: Row[], protos: Record<string, Proto>): Pos[] {
  const at = { x: 0.5, y: 0.5 };
  return rows.flatMap((r) => { const p = protos[r.name]; if (!p) return []; const d = r.direction ?? 'north'; return tilesIn(boxAt(p, snap(p, d, { x: at.x + r.x, y: at.y + r.y }), d)); });
}
/** All bits under a footprint at an anchor tile. ours: tiles (by index) whose thing belongs there. */
const under = (l: Land, tiles: Pos[], a: Pos, ours?: Set<number>): number => tiles.reduce((bits, t) => {
  const x = a.x + t.x, y = a.y + t.y, b = landAt(l, x, y);
  return bits | (ours?.has((y - l.y) * l.w + x - l.x) ? b & ~L_THING : b);
}, 0);

/** So many parts, of two kinds or more, say that a base was begun at a place: one chest or a straight belt lies anywhere. */
export const BEGUN = 3;
type Spot = Pos & { n: number; kinds: Set<string> };
/** What lines are made of. Such parts alone say nothing where the rows have others: they fit a layout by chance (an acid line did, six tiles
 *  beside a cell of the plastic block, and the cell was built there). */
const isLine = (n: string): boolean => /belt$|splitter$|^pipe|pole$|^substation$/.test(n);
const begunAt = (s: Spot, rows: Row[]): boolean => s.n >= BEGUN && s.kinds.size > 1 && (rows.every((r) => isLine(r.name)) || [...s.kinds].some((n) => !isLine(n)));
/** What of these rows stands as planned. at: at one anchor tile, how many, which things and the tiles they take; all: the anchor tiles where any
 *  stand, most first; best: the first of them, when it was begun. */
function standing(l: Land, rows: Row[], protos: Record<string, Proto>): { at: (a: Pos) => { n: number; things: Thing[]; tiles: Set<number> }; all: () => Spot[]; best: (/** Anchor tiles that count. */ ok?: (a: Pos) => boolean) => Pos | undefined } {
  const own = new Map((l.own ?? []).map((t) => [`${t.name}|${t.x}|${t.y}`, t]));
  const parts = !own.size ? [] : rows.flatMap((r) => { const p = protos[r.name], d = r.direction ?? 'north'; if (!p) return []; const pos = snap(p, d, { x: 0.5 + r.x, y: 0.5 + r.y }); return [{ name: r.name, dir: DIR_NUM[d], pos, tiles: tilesIn(boxAt(p, pos, d)) }]; });
  const as = (q: { dir: number }, t: Thing | undefined): t is Thing => !!t && (t.dir === undefined || t.dir === q.dir);
  const thing = (q: (typeof parts)[number], a: Pos) => own.get(`${q.name}|${a.x + q.pos.x}|${a.y + q.pos.y}`);
  const all = (): Spot[] => {
    const seen = new Map<string, Spot>();
    for (const t of own.values()) for (const q of parts) if (q.name === t.name && as(q, t)) {
      const a = { x: t.x - q.pos.x, y: t.y - q.pos.y }, k = `${a.x},${a.y}`, s = seen.get(k) ?? { ...a, n: 0, kinds: new Set<string>() };
      s.n++; s.kinds.add(q.name); seen.set(k, s);
    }
    return [...seen.values()].sort((a, b) => b.n - a.n);
  };
  return {
    all,
    at: (a) => {
      const there = parts.filter((q) => as(q, thing(q, a)));
      return { n: there.length, things: there.map((q) => thing(q, a)!), tiles: new Set(there.flatMap((q) => q.tiles.map((t) => (a.y + t.y - l.y) * l.w + a.x + t.x - l.x))) };
    },
    best: (ok) => { const most = all().find((s) => begunAt(s, rows) && (!ok || ok(s))); return most && { x: most.x, y: most.y }; },
  };
}
/** The land without the parts of these rows that stand right for the anchor tile a. */
export function apartFrom(l: Land, rows: Row[], protos: Record<string, Proto>, a: Pos): Land {
  const right = new Set(rows.flatMap((r) => { const p = protos[r.name], d = r.direction ?? 'north'; if (!p) return []; const s = snap(p, d, { x: a.x + 0.5 + r.x, y: a.y + 0.5 + r.y }); return [`${r.name}|${s.x}|${s.y}`]; }));
  return { ...l, own: (l.own ?? []).filter((t) => !right.has(`${t.name}|${t.x}|${t.y}`)) };
}
/** x, y this near (tiles, each axis) to the place an anchor has mean that place: the groups of an anchor join each other tile on tile, and no
 *  two places of one anchor fit closer together (the smallest, a mine, is 7 tiles high). */
export const SAME_PLACE = 6;
export const samePlace = (a: Pos, b: Pos): boolean => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= SAME_PLACE;
/** The place that is meant by a point near it: where most parts of the groups of this anchor stand within SAME_PLACE, else the point. Parts say
 *  that from BEGUN of two kinds on, or when a group too small for that stands whole. had: the place remembered; it stays the place while
 *  groups stand at two places and it has half as many parts as the other or more. left: things at the place remembered, too few to say
 *  that it is still the place. Another well right under the point is a place of its own. */
export function realPlace(l: Land, groups: Row[][], protos: Record<string, Proto>, given: Pos, had?: Pos, well?: string): { at: Pos; left: Thing[] } {
  const t = tileAt(given), old = had && tileAt(had), rows = groups.flat(), middle = (a: Pos): Pos => ({ x: a.x + 0.5, y: a.y + 0.5 });
  if (well && l.wells.some((w) => w.name === well && key(tileAt(w)) === key(t))) return { at: given, left: [] };
  // What stands at a place farther off is no sign of one here: rows that repeat fit themselves a few tiles on.
  const far = [old, standing(l, rows, protos).best()].filter((a): a is Pos => !!a && !samePlace(a, t)), rest = far.reduce<Land>((m, a) => apartFrom(m, rows, protos, a), l);
  const s = standing(rest, rows, protos), small = groups.filter((g) => g.length < BEGUN || new Set(g.map((r) => r.name)).size < 2).map((g) => ({ n: g.length, at: standing(rest, g, protos).at }));
  const near = s.all().filter((a) => samePlace(a, t) && (begunAt(a, rows) || (old && key(a) === key(old) && a.n >= BEGUN && a.kinds.size > 1) || small.some((g) => g.at(a).n === g.n))), most = near.filter((a) => a.n === near[0]!.n);
  const first = (a?: Pos) => a && most.find((m) => key(m) === key(a)), top = first(old) ?? first(t) ?? most[0]; // of equal ones the one known
  if (!top) return { at: given, left: old && samePlace(old, t) && key(old) !== key(t) ? s.at(old).things : [] };
  const kept = old && near.find((a) => key(a) === key(old));
  // Rows that repeat fit a place beside their own too: only what does not belong to the other place speaks for this one.
  if (kept && kept !== top && kept.n * 2 >= top.n && standing(apartFrom(rest, rows, protos, top), rows, protos).all().some((a) => key(a) === key(kept) && begunAt(a, rows))) return { at: middle(kept), left: [] };
  return { at: middle(top), left: [] };
}
/** Where a group stands beside the place it should have, and how many of its parts: at least half, and more than stand at that place.
 *  anchorRows: the rows of all groups of the anchor; what of them stands where it belongs says nothing about another place. */
export function standsOff(l: Land, rows: Row[], anchorRows: Row[], protos: Record<string, Proto>, at: Pos): { at: Pos; n: number } | undefined {
  const t = { x: Math.floor(at.x), y: Math.floor(at.y) }, a = standing(apartFrom(l, anchorRows, protos, t), anchorRows, protos).best((b) => samePlace(b, t));
  if (!a || (a.x === t.x && a.y === t.y)) return undefined;
  const s = standing(l, rows, protos), n = s.at(a).n;
  return n * 2 >= rows.length && n > s.at(t).n ? { at: { x: a.x + 0.5, y: a.y + 0.5 }, n } : undefined;
}
export const words = (bits: number): string => BIT_WORDS.filter(([b]) => bits & b).map(([, w]) => w).join(', ');

/** Sums over rectangles of tiles. */
function sums(l: Land, is: (i: number) => boolean): (x0: number, y0: number, x1: number, y1: number) => number {
  const W = l.w + 1, s = new Int32Array(W * (l.h + 1));
  for (let y = 0; y < l.h; y++) for (let x = 0; x < l.w; x++) s[(y + 1) * W + x + 1] = s[y * W + x + 1]! + s[(y + 1) * W + x]! - s[y * W + x]! + (is(y * l.w + x) ? 1 : 0);
  return (x0, y0, x1, y1) => {
    const a = Math.max(0, x0 - l.x), b = Math.max(0, y0 - l.y), c = Math.min(l.w, x1 + 1 - l.x), d = Math.min(l.h, y1 + 1 - l.y);
    return c <= a || d <= b ? 0 : s[d * W + c]! - s[b * W + c]! - s[d * W + a]! + s[b * W + a]!;
  };
}
/** Tiles to go from every tile to the nearest source, round lava, cliffs and things. -1: no way. */
export function waysTo(l: Land, source: (i: number) => boolean): Int32Array {
  const d = new Int32Array(l.w * l.h).fill(-1), queue: number[] = [];
  for (let i = 0; i < d.length; i++) if (source(i)) { d[i] = 0; queue.push(i); }
  for (let k = 0; k < queue.length; k++) {
    const i = queue[k]!, x = i % l.w;
    for (const j of [x ? i - 1 : -1, x < l.w - 1 ? i + 1 : -1, i - l.w, i + l.w]) if (j >= 0 && j < d.length && d[j]! < 0 && !(l.cells[j]! & BAD)) { d[j] = d[i]! + 1; queue.push(j); }
  }
  return d;
}

export type Found = { x: number; y: number; why: string };
export const PLACES = 3;
/** Tiles between two places offered: closer ones are the same choice. */
export const APART = 12;
/** Tiles farther that a place may be, for each group more that can join on to it there. */
const NO_ROOM = 30;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
/** An end of a line as the file has it: anchor, x, y. */
const END = /^([\w-]+) (-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/;

/** Up to three places for a group by its anchor's rule, best first, or in none why there is no such place. */
export function findPlaces(base: Base, group: Group, near: Pos, l: Land, protos: Record<string, Proto>, /** Groups that will not be built, by name: whether they fit does not count. */ leave: string[] = [], /** The place of the rule's beside. */ joins?: Pos): { places: Found[]; none?: string; /** Land not charted that may hold a better place. */ note?: string } {
  const rule: Find = base.anchors[group.anchor]?.find ?? {};
  const here = anchorAt(near), tiles = footprint(group.rows, protos);
  const rocksIn = (x0: number, y0: number, x1: number, y1: number) => l.rocks.filter((r) => r.x >= x0 && r.x < x1 + 1 && r.y >= y0 && r.y < y1 + 1).length;
  const xs = tiles.map((t) => t.x), ys = tiles.map((t) => t.y);
  const area: [number, number, number, number] = rule.free ?? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const rocks = (a: Pos) => { const n = rocksIn(a.x + area[0], a.y + area[1], a.x + area[2], a.y + area[3]); return n ? `; ${n} rocks and trees in that area, those in the way are mined first` : ''; };
  const far = (a: Pos) => `${Math.round(dist({ x: a.x + 0.5, y: a.y + 0.5 }, here))} tiles from the point asked`;
  type Cand = Pos & { score: number; /** Groups of the anchor that do not fit there. */ lacks?: number; why: () => string };
  const good: Cand[] = [], unseen: Pos[] = [], guarded: Pos[] = [], claimed: Pos[] = [], beyond: Pos[] = [];
  /** Sorts a candidate that does not fit; true when it does. */
  const fits = (a: Pos, bits: number): boolean => {
    if (!(bits & BAD)) return true;
    if (!(bits & BAD & ~L_UNKNOWN)) unseen.push(a);
    else if (!(bits & BAD & ~(L_CLAIMED | L_UNKNOWN))) claimed.push(a);
    else if (!(bits & BAD & ~(L_OUTSIDE | L_UNKNOWN))) beyond.push(a);
    else if (!(bits & BAD & ~(L_GUARDED | L_UNKNOWN))) guarded.push(a);
    return false;
  };

  // Parts of the groups of this anchor that stand as planned are no obstacle at their place: a base that was begun goes on there.
  const beside = base.stages.flatMap((s) => s.groups).filter((g) => g.anchor === group.anchor && g !== group && !leave.includes(g.name));
  const stood = standing(l, [group, ...beside].flatMap((g) => g.rows), protos);
  const begun = (n: number) => (n ? `${n} parts of the groups of this place stand there already, ` : '');
  const old = rule.on ? undefined : stood.best(), kept = old && stood.at(old); // chosen before: only what is still to be built has to fit
  if (old && kept && fits(old, under(l, tiles, old, kept.tiles))) good.push({ ...old, score: dist(old, here) / 1000, why: () => `${begun(kept.n)}the rest fits, ${far(old)}${rocks(old)}` });

  if (rule.on) {
    const others = beside.map((g) => ({ name: g.name, tiles: footprint(g.rows, protos) }));
    // Where the pipe of the well begins, and the tile after that, straight out: a pipe keeps off the sides of a pumpjack.
    const mouths = base.stages.flatMap((s) => s.runs ?? []).filter((r) => r.what.startsWith('pipe')).flatMap((r) => [r.from, r.to]).flatMap((text) => { const m = END.exec(text); return m?.[1] === group.anchor ? [{ x: Number(m[2]), y: Number(m[3]) }] : []; })
      .flatMap((e) => [e, ...DIRS.map(vec).filter((v) => tiles.some((t) => t.x === e.x - v.x && t.y === e.y - v.y)).map((v) => ({ x: e.x + v.x, y: e.y + v.y }))]);
    for (const w of l.wells.filter((x) => x.name === rule.on)) {
      const a = { x: Math.floor(w.x), y: Math.floor(w.y) };
      const s = stood.at(a);
      if (!fits(a, under(l, s.n ? tiles : [...tiles, ...mouths], a, s.tiles))) continue;
      const also = others.map((g) => ({ name: g.name, bits: under(l, g.tiles, a, s.tiles) & BAD })), no = also.filter((g) => g.bits), rich = w.yield >= (rule.yield ?? 0);
      if (no.length && no.every((g) => !(g.bits & ~(L_OUTSIDE | L_UNKNOWN)))) beyond.push(a);
      good.push({ ...a, lacks: no.length, score: (s.n >= BEGUN ? 0 : (rich ? 0 : 100_000) + no.length * 10_000) + dist(a, here), why: () => `${begun(s.n)}${w.name} of ${w.yield} %${rich ? '' : ` (less than the ${rule.yield} % it should have)`}, ${group.name} fits`
        + `${also.length > no.length ? `, so do ${also.filter((g) => !g.bits).map((g) => g.name).join(', ')}` : ''}${no.length ? `, not ${no.map((g) => `${g.name} (${words(g.bits)})`).join(', ')}` : ''}; ${far(a)}${rocks(a)}` });
    }
  } else if (rule.free || rule.ore) {
    const bits = [L_LAVA | L_BLOCKED | L_THING, L_GUARDED, L_UNKNOWN, L_CLAIMED].map((b) => [b, sums(l, (i) => !!(l.cells[i]! & b))] as const);
    const id = rule.ore ? l.ores.indexOf(rule.ore) + 1 : 0, ore = sums(l, (i) => id > 0 && l.ore[i] === id);
    const no = new Set((rule.no_ore ?? []).map((n) => l.ores.indexOf(n) + 1).filter((n) => n > 0)), clear = sums(l, (i) => no.has(l.ore[i]!));
    const ways = (rule.ways ?? []).map((w) => { const n = l.ores.indexOf(w.to) + 1; return { ...w, d: waysTo(l, w.to === 'lava' ? (i) => !!(l.cells[i]! & L_LAVA) : (i) => n > 0 && l.ore[i] === n) }; });
    const drills = rule.ore ? footprint(group.rows.filter((r) => /mining-drill$/.test(r.name)), protos) : [];
    const under4: [number, number, number, number] = drills.length ? [Math.min(...drills.map((t) => t.x)), Math.min(...drills.map((t) => t.y)), Math.max(...drills.map((t) => t.x)), Math.max(...drills.map((t) => t.y))] : area;
    const next = joins && tileAt(joins), box = (t: Pos[]): typeof area => [Math.min(...t.map((p) => p.x)), Math.min(...t.map((p) => p.y)), Math.max(...t.map((p) => p.x)), Math.max(...t.map((p) => p.y))];
    // The groups that join on to this one, and those that join on to them: where they are to stand, seen from here.
    const more: { name: string; box: typeof area }[] = [];
    for (let from = group.anchor, dx = 0, dy = 0, e; (e = Object.entries(base.anchors).find(([, r]) => r.find?.beside?.[0] === from)); [from] = e) {
      const [, x, y] = e[1].find!.beside!, g = base.stages.flatMap((s) => s.groups).find((o) => o.anchor === e![0])!;
      dx += x; dy += y;
      more.push({ name: g.name, box: box(footprint(g.rows, protos).map((t) => ({ x: t.x + dx, y: t.y + dy }))) });
    }
    const size = (under4[2] - under4[0] + 1) * (under4[3] - under4[1] + 1);
    for (let y = l.y; y < l.y + l.h; y++) for (let x = l.x; x < l.x + l.w; x++) {
      const a = { x, y }, at = ([x0, y0, x1, y1]: typeof area) => [x + x0, y + y0, x + x1, y + y1] as const;
      const share = rule.ore ? ore(...at(under4)) / size : 1;
      if (share < (rule.share ?? 0) || (rule.ore && !share)) continue;
      const [x0, y0, x1, y1] = at(area), meets = x === next?.x && y === next.y;
      let has = meets ? 0 : x0 < l.x || y0 < l.y || x1 >= l.x + l.w || y1 >= l.y + l.h ? L_OUTSIDE : 0;
      if (rule.free && !meets) { for (const [b, sum] of bits) if (sum(x0, y0, x1, y1)) has |= b === (L_LAVA | L_BLOCKED | L_THING) ? L_BLOCKED : b; if (no.size && clear(x0, y0, x1, y1)) has |= L_BLOCKED; } else has |= under(l, tiles, a);
      if (!fits(a, has)) continue;
      const long = ways.map((w) => { const tx = x + w.from[0], ty = y + w.from[1]; return tx < l.x || ty < l.y || tx >= l.x + l.w || ty >= l.y + l.h ? -1 : w.d[(ty - l.y) * l.w + tx - l.x]!; });
      if (long.some((n) => n < 0)) continue;
      const none = more.findIndex((m) => { const [p, q, r, t] = at(m.box); return p < l.x || q < l.y || r >= l.x + l.w || t >= l.y + l.h || bits.some(([, sum]) => sum(p, q, r, t)) || (id > 0 && ore(p, q, r, t) < (rule.share ?? 0) * (r - p + 1) * (t - q + 1)); }), room = none < 0 ? more.length : none;
      const also = more.length ? `, ${room ? `${more.slice(0, room).map((m) => m.name).join(' and ')} fit beside it too` : ''}${room && room < more.length ? ', ' : ''}${room < more.length ? `no room beside it for ${more[room]!.name}` : ''}` : '';
      if (meets) { good.push({ ...a, score: -1, why: () => `it meets the ${rule.beside![0]} there: belts, pipes and power join without a line${also}${rocks(a)}` }); continue; }
      good.push({ ...a, score: ways.length ? long.reduce((p, n) => p + n, 0) + dist(a, here) / 1000 : dist(a, here) + (more.length - room) * NO_ROOM, why: () => [
        ...(rule.free ? [`x ${area[0]} to ${area[2]}, y ${area[1]} to ${area[3]} round it is free`] : []), ...(rule.ore ? [`${Math.round(share * 100)} % of the tiles under the drills are ${rule.ore}`] : []),
        ...ways.map((w, i) => `${long[i]} tiles to the ${w.to}`), far(a)].join(', ') + also + rocks(a) });
    }
  } else {
    for (let y = l.y; y < l.y + l.h; y++) for (let x = l.x; x < l.x + l.w; x++) if (fits({ x, y }, under(l, tiles, { x, y }))) good.push({ x, y, score: dist({ x, y }, here), why: () => `the group fits, ${far({ x, y })}${rocks({ x, y })}` });
  }

  const places: Found[] = [], took: Cand[] = [];
  for (const c of good.sort((a, b) => a.score - b.score)) {
    if (places.length >= PLACES) break;
    if (took.some((t) => Math.max(Math.abs(t.x - c.x), Math.abs(t.y - c.y)) < APART)) continue;
    took.push(c);
    places.push({ x: c.x + 0.5, y: c.y + 0.5, why: c.why() });
  }
  const nearest = (list: Pos[]) => list.reduce((a, b) => (dist(b, here) < dist(a, here) ? b : a));
  if (places.length) {
    const u = unseen.length ? nearest(unseen) : undefined;
    if (took[0]!.lacks) return { places, note: `no place here fits every group of the ${group.anchor}: ${beyond.length ? `one near ${place(nearest(beyond))}, at the edge of the land looked at, may: find again near it` : u ? `near ${place(u)} the land is not charted: walk there and find again` : 'find again near another point before you build'}` };
    return { places, ...(u && dist(u, here) < dist(places[0]!, here) ? { note: `a nearer place may be near ${place(u)}, where part of the land is not charted: walk there and find again` } : {}) };
  }
  const thing = rule.on ?? rule.ore, seen = !thing || (rule.on ? l.wells.some((w) => w.name === thing) : l.ores.includes(thing));
  const none = !seen ? `no ${thing} on the charted map within this area: search near a patch (look_map), or walk on to chart more`
    : unseen.length ? `no place on charted land; near ${place(nearest(unseen))} it could fit, but part of that is not charted: walk there, then find again`
    : claimed.length ? `the only places (the nearest at ${place(nearest(claimed))}) lie in the claim of another agent: search near another point, or ask its owner on the board`
    : guarded.length ? `the only places (the nearest at ${place(nearest(guarded))}) lie in the area of a living demolisher`
    : 'nothing here fits: search near another point';
  return { places: [], none };
}

// ---------- the lines between groups ----------

export type Line = { why: string; with: string; from: string; to: string; /** The last belt feeds the group's own: join true, facing so. */ join?: true; end_direction?: Dir;
  /** Whether it is laid and joined at both ends (only where it was looked at). */ state?: string };
/** One end of a line: its anchor and the world place when that anchor has one. */
export type LineEnd = { anchor?: string; at?: Pos; said: string };
export type LineRun = { run: Run; belt: boolean; pipe: boolean; from: LineEnd; to: LineEnd; line: Line };
/** The lines of a stage with their known ends as world places. places: where the anchors are, as far as known. */
export function runsOf(base: Base, stage: Stage, places: Record<string, Pos>): LineRun[] {
  const end = (text: string): LineEnd & { rel?: Pos } => {
    const m = END.exec(text);
    if (!m || !base.anchors[m[1]!]) return { said: text };
    const rel = { x: Number(m[2]), y: Number(m[3]) }, p = places[m[1]!], at = p && { x: p.x + rel.x, y: p.y + rel.y };
    return { anchor: m[1]!, rel, ...(at ? { at } : {}), said: at ? place(at) : `${text} (${m[1]} has no place yet)` };
  }, groups = base.stages.flatMap((s) => s.groups);
  // A line to a place that is only wanted sometimes, and is not there, is no line yet.
  const unwanted = (e: LineEnd) => { const g = e.anchor && !e.at ? groups.filter((x) => x.anchor === e.anchor) : []; return g.length > 0 && g.every((x) => x.when); };
  return (stage.runs ?? []).map((r) => ({ r, a: end(r.from), b: end(r.to) })).filter(({ a, b }) => !unwanted(a) && !unwanted(b)).map(({ r, a, b }) => {
    const belt = r.what.endsWith('transport-belt'), pipe = /^pipe/.test(r.what);
    // The belt of the group that takes over beside the last tile says which way the line ends.
    const next = belt && b.rel ? groups.filter((g) => g.anchor === b.anchor).flatMap((g) => g.rows).flatMap((row) => {
      const d = DIRS.find((q) => row.x === b.rel!.x + vec(q).x && row.y === b.rel!.y + vec(q).y);
      return d && /transport-belt$/.test(row.name) && row.direction === d ? [d] : [];
    })[0] : undefined;
    return { run: r, belt, pipe, from: a, to: b, line: { why: r.why ?? '', with: belt ? 'route_belt' : pipe ? 'route_pipe' : r.what, from: a.said, to: b.said, ...(next ? { join: true as const, end_direction: next } : {}) } };
  });
}
/** The lines of a stage that begin or end at this anchor: work for route_belt and route_pipe. */
export const linesOf = (base: Base, stage: Stage, anchor: string, places: Record<string, Pos>): Line[] =>
  // Where two groups meet, the line would begin on a part of the other one: there is none to lay.
  runsOf(base, stage, places).filter((r) => (r.from.anchor === anchor || r.to.anchor === anchor) && !(r.from.at && rowsAt(base, r.to, places).some((x) => x.x === r.from.at!.x && x.y === r.from.at!.y))).map((r) => r.line);

const tileAt = (p: Pos): Pos => ({ x: Math.floor(p.x), y: Math.floor(p.y) });
const key = (t: Pos): string => `${t.x},${t.y}`;
const ahead = (t: Pos, d: number, k = 1): Pos => { const v = vec(DIRS[(d / 4) % 4]!); return { x: t.x + v.x * k, y: t.y + v.y * k }; };
/** The tiles of the belt line that begins at a tile, in the way items travel, through underground pairs and splitters. */
export function followBelt(things: Thing[], start: Pos, /** Farthest the ends of an underground pair may be apart, in tiles. */ reach: number): Pos[] {
  const on = new Map<string, Thing>(), out: Pos[] = [], seen = new Set<string>();
  for (const t of things) {
    if (!/(transport-belt|underground-belt|splitter)$/.test(t.name) || t.dir === undefined) continue;
    const c = tileAt(t);
    on.set(key(c), t);
    if (t.name.endsWith('splitter')) on.set(key(t.dir % 8 ? { x: c.x, y: c.y - 1 } : { x: c.x - 1, y: c.y }), t); // two wide, its middle on the edge between
  }
  for (let t = start, from: Thing | undefined; ;) {
    const b = on.get(key(t));
    if (!b || seen.has(key(t)) || (from && (from.dir! + 8) % 16 === b.dir)) return out;
    seen.add(key(t)); out.push(t); from = b;
    if (b.name.endsWith('underground-belt')) {
      const k = Array.from({ length: reach }, (_, i) => i + 1).find((i) => { const o = on.get(key(ahead(t, b.dir!, i))); return o?.name === b.name && o.dir === b.dir; });
      if (k) { t = ahead(t, b.dir!, k); seen.add(key(t)); out.push(t); }
    }
    t = ahead(t, b.dir!);
  }
}

/** What a look at a line says. ok: joined at both ends; open: nothing of it is laid; last: the tile where it ends without joining. */
export type LineState = { ok: boolean; open?: true; last?: Pos; said: string };
const mid = (t: Pos): string => place({ x: t.x + 0.5, y: t.y + 0.5 });
const OPEN: LineState = { ok: false, open: true, said: 'open: not laid yet' }, JOINED: LineState = { ok: true, said: 'laid, joined at both ends' };
/** The rows of all groups of an anchor in the world. */
const rowsAt = (base: Base, end: LineEnd, places: Record<string, Pos>): PlanEntry[] => (end.anchor && places[end.anchor] ? base.stages.flatMap((s) => s.groups).filter((g) => g.anchor === end.anchor).flatMap((g) => g.rows).map((r) => entryOf(r, places[end.anchor!]!)) : []);

/** Whether a belt line is laid and hands over at both ends. things: the own belts on the land looked at. */
export function beltState(base: Base, r: LineRun, places: Record<string, Pos>, things: Thing[], reach: number): LineState {
  if (!r.from.at) return { ok: false, said: 'not looked at: its beginning has no place yet' };
  const F = tileAt(r.from.at), way = followBelt(things, F, reach);
  if (!way.length) return OPEN;
  const belts = (e: LineEnd) => rowsAt(base, e, places).filter((x) => /transport-belt$/.test(x.name));
  const is = (x: PlanEntry) => things.find((t) => t.name === x.name && t.x === x.x && t.y === x.y && t.dir === DIR_NUM[x.direction ?? 'north']);
  const feeds = belts(r.from).filter((x) => key(ahead(tileAt(x), DIR_NUM[x.direction ?? 'north'])) === key(F)), first = things.find((t) => key(tileAt(t)) === key(F) && t.dir !== undefined);
  if (feeds.length && !feeds.some((x) => is(x) && (DIR_NUM[x.direction ?? 'north'] + 8) % 16 !== first?.dir)) return { ok: false, said: `laid, but the belt of its group does not feed it at ${mid(F)}` };
  if (!r.to.at) return { ok: true, said: `laid up to ${mid(way.at(-1)!)}; whether it does its work there was not looked at` };
  const T = tileAt(r.to.at), theirs = new Set(belts(r.to).filter(is).map((x) => key(tileAt(x)))), last = way.findIndex((t) => theirs.has(key(t)));
  if (last >= 0 || (!r.line.end_direction && way.some((t) => key(t) === key(T)))) return JOINED;
  const L = way.at(-1)!;
  return { ok: false, last: L, said: key(L) === key(T) ? `laid to its end ${mid(T)}, but the last belt feeds nothing there: it has to face ${r.line.end_direction} into the belt of the group` : `laid, but it ends at ${mid(L)} and joins nothing there: its end is ${mid(T)}` };
}
/** A piece with a fluid box as route_pipe reads it: the tiles it takes and where its connections lead. */
export type PipeThing = { name: string; type: string; x0: number; y0: number; x1: number; y1: number; conns: { to?: Pos }[] };
/** Whether a pipe line is laid and joined at both ends. */
export function pipeState(base: Base, r: LineRun, places: Record<string, Pos>, pieces: PipeThing[]): LineState {
  if (!r.from.at) return { ok: false, said: 'not looked at: its beginning has no place yet' };
  const at = (t: Pos) => pieces.find((p) => t.x >= p.x0 && t.x <= p.x1 && t.y >= p.y0 && t.y <= p.y1), F = tileAt(r.from.at), start = at(F);
  if (!start || !/^pipe/.test(start.type)) return OPEN;
  const own = (e: LineEnd) => { const rows = rowsAt(base, e, places); return (p: PipeThing) => rows.some((x) => x.name === p.name && x.x > p.x0 && x.x < p.x1 + 1 && x.y > p.y0 && x.y < p.y1 + 1); };
  const mine = own(r.from), theirs = own(r.to), seen = new Set([start]);
  let begins = false, ends = false;
  for (const p of seen) for (const c of p.conns) {
    const q = c.to && at(c.to);
    if (!q || seen.has(q)) continue;
    if (theirs(q)) ends = true; else if (mine(q)) begins = true; else if (/^pipe/.test(q.type)) seen.add(q);
  }
  if (!begins && r.from.anchor) return { ok: false, said: `laid, but its beginning at ${mid(F)} joins nothing of its group` };
  if (!r.to.at) return { ok: true, said: 'laid; whether its other end does its work was not looked at' };
  if (ends) return JOINED;
  const T = tileAt(r.to.at), near = [...seen].map((p) => ({ x: p.x0, y: p.y0 })).sort((a, b) => dist(a, T) - dist(b, T))[0]!;
  return { ok: false, last: near, said: key(near) === key(T) ? `laid to its end ${mid(T)}, but it joins nothing there: the pipe of its group is missing` : `laid, but it ends at ${mid(near)} and joins nothing there: its end is ${mid(T)}` };
}
/** What puts a line right, as the next step. */
export function lineNext(r: LineRun, s: LineState): string {
  const to = `${r.line.to}${r.belt ? `, undergrounds true${r.line.join ? `, join true, end_direction ${r.line.end_direction}` : ''}` : ''}`;
  if (s.open || !s.last || !r.belt) return `${r.line.with} from ${r.line.from} to ${to}${s.open ? '' : ' again: it goes on from the open end'} (${r.line.why})`;
  return `mine the last belt at ${mid(s.last)}, then ${r.line.with} from there to ${to} (${r.line.why})`;
}

/** Tiles beside a line's end within which an end is taken for a slip. */
export const BESIDE = 2;
/** Ends of the lines of ready bases on this surface that one of these tiles lies beside, not on. at: the place an anchor has (by its memory key). */
export function endsBeside(at: (key: string) => Pos | undefined, surface: string | undefined, tiles: Pos[], belt: boolean): { tile: Pos; right: Pos; why: string }[] {
  const ends = baseNames().flatMap((n) => {
    const base = readBase(n);
    if ('error' in base || base.planet !== surface) return [];
    const places = Object.fromEntries(Object.keys(base.anchors).flatMap((a) => { const p = at(keyOf(base, a)); return p ? [[a, p] as const] : []; }));
    return base.stages.flatMap((s) => runsOf(base, s, places)).filter((r) => (belt ? r.belt : r.pipe)).flatMap((r) => [r.from, r.to].flatMap((e) => (e.at ? [{ right: tileAt(e.at), why: r.line.why || r.run.what }] : [])));
  });
  return tiles.flatMap((t) => {
    if (ends.some((e) => key(e.right) === key(t))) return [];
    const off = (e: { right: Pos }) => Math.max(Math.abs(e.right.x - t.x), Math.abs(e.right.y - t.y));
    const e = ends.filter((x) => off(x) <= BESIDE).sort((a, b) => off(a) - off(b))[0];
    return e ? [{ tile: t, ...e }] : [];
  });
}
/** The sentence about such an end. */
export const besideSaid = (e: { tile: Pos; right: Pos; why: string }): string => `the end ${mid(e.tile)} lies beside ${mid(e.right)}, an open end of the line for ${e.why} in the base you build, and joins nothing: the right tile is ${mid(e.right)}`;

// ---------- big poles ----------

export const BIG_POLE = 'big-electric-pole';
/** Most tiles between two big poles: below the 32 of their wire. */
export const POLE_SPAN = 28;
/** Tiles kept below the reach of a shorter wire. */
const SLACK = 0.3;
const MAX_POLES = 40;
export type PoleAt = Pos & { name: string; /** How far its wire reaches. */ wire: number };
/** Steps of the search between two pauses: about 20 ms of work. */
const POLE_WORK = 2_000_000;
/** Lets everything else of the process go on. */
const breathe = (): Promise<void> => new Promise((r) => { setImmediate(r); });
/** Places for big poles that join two lines, from the first to the second: as few as can be, then the shortest way. The place of a pole is the
 *  corner its four tiles share. cost: of standing on a tile, Infinity where nothing can stand. undefined: no way inside the box.
 *  A wide box takes seconds, so it pauses all the time; what pause throws ends the search. */
export async function polesBetween(from: PoleAt[], to: PoleAt[], box: Box, cost: (tile: Pos) => number, pause: () => Promise<void> = breathe): Promise<Pos[] | undefined> {
  const X = Math.ceil(box.left_top.x) + 1, Y = Math.ceil(box.left_top.y) + 1, W = Math.floor(box.right_bottom.x) - X, H = Math.floor(box.right_bottom.y) - Y;
  if (W < 1 || H < 1) return undefined;
  const tile = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y <= H; y++) for (let x = 0; x <= W; x++) tile[y * (W + 1) + x] = cost({ x: X - 1 + x, y: Y - 1 + y });
  const stand = (i: number) => { const k = Math.floor(i / W) * (W + 1) + (i % W); return tile[k]! + tile[k + 1]! + tile[k + W + 1]! + tile[k + W + 2]!; };
  const N = W * H, own = Float64Array.from({ length: N }, (_, i) => stand(i)), at = (i: number): Pos => ({ x: X + (i % W), y: Y + Math.floor(i / W) });
  const hop = (p: PoleAt) => Math.min(p.wire - SLACK, POLE_SPAN);
  /** The way to the nearest of these poles that a wire reaches from place i. */
  const reached = (i: number, list: PoleAt[]) => { const p = at(i); return list.reduce((n, q) => { const d = dist(p, q); return d <= hop(q) && d < n ? d : n; }, Infinity); };
  const total = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  let edge: number[] = [], work = 0;
  const tired = (n: number) => (work += n) >= POLE_WORK && ((work = 0), true);
  await pause();
  for (let i = 0; i < N; i++) if (own[i]! < Infinity) { if (tired(from.length)) await pause(); const d = reached(i, from); if (d < Infinity) { total[i] = d + own[i]!; edge.push(i); } }
  const steps: { dx: number; dy: number; d: number }[] = [];
  for (let dy = -POLE_SPAN; dy <= POLE_SPAN; dy++) for (let dx = -POLE_SPAN; dx <= POLE_SPAN; dx++) { const d = Math.hypot(dx, dy); if (d > 1 && d <= POLE_SPAN) steps.push({ dx, dy, d }); }
  for (let n = 1; n <= MAX_POLES && edge.length; n++) {
    let best = -1, least = Infinity;
    for (const i of edge) { if (tired(to.length)) await pause(); done[i] = 1; const d = total[i]! + reached(i, to); if (d < least) { least = d; best = i; } }
    if (best >= 0) { const out: Pos[] = []; for (let i = best; i >= 0; i = prev[i]!) out.unshift(at(i)); return out; }
    const next = new Set<number>();
    for (const i of edge) {
      if (tired(steps.length)) await pause();
      const x = i % W, y = Math.floor(i / W);
      for (const s of steps) {
        const u = x + s.dx, v = y + s.dy;
        if (u < 0 || v < 0 || u >= W || v >= H) continue;
        const j = v * W + u, t = total[i]! + s.d + own[j]!;
        if (done[j] || t >= total[j]!) continue;
        total[j] = t; prev[j] = i; next.add(j);
      }
    }
    edge = [...next];
  }
  return undefined;
}
