// Ready bases (rig/data/bases/NAME.json) as base_layout uses them, the pure part: reading a file, a group's rows as world entries, its end
// points for route_belt and route_pipe, and the search for a place by an anchor's rule. The land comes from the player's charted map only.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boxAt, DIR_NUM, DIRS, snap, vec, type Dir, type Proto } from '../build.ts';
import type { Box, Pos } from '../senses.ts';
import type { PlanEntry } from './build-plan.ts';

/** x, y: tiles from the middle of the anchor tile. type: an underground belt's end. An inserter's direction is the side it takes from. */
export type Row = { name: string; x: number; y: number; direction?: Dir; recipe?: string; type?: 'input' | 'output'; filters?: string[];
  /** Its recipe is unlocked only by what this base makes: until then the machine stands without it, and a later call sets it. */ later?: true };
/** instead_of: it replaces that group; one of the two is built. */
export type Group = { name: string; anchor: string; first?: string; when?: string; instead_of?: string; rows: Row[] };
/** A line between groups. from, to: "ANCHOR x,y", or words. */
export type Run = { what: string; from: string; to: string; why?: string };
export type Stage = { id: string; name: string; groups: Group[]; runs?: Run[]; makes?: string; before?: string };
/** An anchor's rule for the search. on: it stands on this well, yield percent or more; ore: its drills lie on this ore, share of the tiles
 *  under them; free: x0, y0, x1, y1 round it without cliffs, liquid and the ores of no_ore; ways: the shortest sum of these ways wins,
 *  each from a place relative to the anchor to lava or an ore. */
export type Find = { on?: string; yield?: number; ore?: string; share?: number; free?: [number, number, number, number]; no_ore?: string[]; ways?: { to: string; from: [number, number] }[] };
export type Base = { name: string; /** The surface it is for: a search, a check and a build work nowhere else. */ planet: string; about: string; /** What unlocks a recipe that no science pack does: recipe name to what to do. */ unlock?: Record<string, string>;
  /** What each trip of the ship brings, by rocket. */ cargo?: { trips: { trip: number; reaches: string; rockets: { kg: number; items: Record<string, number> }[] }[] }; anchors: Record<string, { is: string; choose: string; find?: Find }>; stages: Stage[] };

export const BASE_DIR = fileURLToPath(new URL('../../data/bases/', import.meta.url));
export const baseNames = (dir = BASE_DIR): string[] => fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
/** The file by name; an empty name is the only one there is. */
export function readBase(name: string, dir = BASE_DIR): Base | { error: string } {
  const known = baseNames(dir), pick = name || (known.length === 1 ? known[0]! : '');
  if (!known.includes(pick)) return { error: `${name ? `no base is called "${name}"; there is` : 'name a layout'}: ${known.join(', ')}` };
  return JSON.parse(fs.readFileSync(path.join(dir, pick + '.json'), 'utf8')) as Base;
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
/** What of these rows stands as planned. at: at one anchor tile, how many and the tiles they take; best: the anchor tile where most stand, when it was begun. */
function standing(l: Land, rows: Row[], protos: Record<string, Proto>): { at: (a: Pos) => { n: number; tiles: Set<number> }; best: () => Pos | undefined } {
  const own = new Map((l.own ?? []).map((t) => [`${t.name}|${t.x}|${t.y}`, t]));
  const parts = !own.size ? [] : rows.flatMap((r) => { const p = protos[r.name], d = r.direction ?? 'north'; if (!p) return []; const pos = snap(p, d, { x: 0.5 + r.x, y: 0.5 + r.y }); return [{ name: r.name, dir: DIR_NUM[d], pos, tiles: tilesIn(boxAt(p, pos, d)) }]; });
  const as = (q: { dir: number }, t: Thing | undefined): t is Thing => !!t && (t.dir === undefined || t.dir === q.dir);
  return {
    at: (a) => {
      const there = parts.filter((q) => as(q, own.get(`${q.name}|${a.x + q.pos.x}|${a.y + q.pos.y}`)));
      return { n: there.length, tiles: new Set(there.flatMap((q) => q.tiles.map((t) => (a.y + t.y - l.y) * l.w + a.x + t.x - l.x))) };
    },
    best: () => {
      const seen = new Map<string, Pos & { n: number; kinds: Set<string> }>();
      for (const t of own.values()) for (const q of parts) if (q.name === t.name && as(q, t)) {
        const a = { x: t.x - q.pos.x, y: t.y - q.pos.y }, k = `${a.x},${a.y}`, s = seen.get(k) ?? { ...a, n: 0, kinds: new Set<string>() };
        s.n++; s.kinds.add(q.name); seen.set(k, s);
      }
      const most = [...seen.values()].filter((s) => s.n >= BEGUN && s.kinds.size > 1).sort((a, b) => b.n - a.n)[0];
      return most && { x: most.x, y: most.y };
    },
  };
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
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

/** Up to three places for a group by its anchor's rule, best first, or in none why there is no such place. */
export function findPlaces(base: Base, group: Group, near: Pos, l: Land, protos: Record<string, Proto>, /** Groups that will not be built, by name: whether they fit does not count. */ leave: string[] = []): { places: Found[]; none?: string; /** Land not charted that may hold a better place. */ note?: string } {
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
    for (const w of l.wells.filter((x) => x.name === rule.on)) {
      const a = { x: Math.floor(w.x), y: Math.floor(w.y) };
      const s = stood.at(a);
      if (!fits(a, under(l, tiles, a, s.tiles))) continue;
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
    const size = (under4[2] - under4[0] + 1) * (under4[3] - under4[1] + 1);
    for (let y = l.y; y < l.y + l.h; y++) for (let x = l.x; x < l.x + l.w; x++) {
      const a = { x, y }, at = ([x0, y0, x1, y1]: typeof area) => [x + x0, y + y0, x + x1, y + y1] as const;
      const share = rule.ore ? ore(...at(under4)) / size : 1;
      if (share < (rule.share ?? 0) || (rule.ore && !share)) continue;
      const [x0, y0, x1, y1] = at(area);
      let has = x0 < l.x || y0 < l.y || x1 >= l.x + l.w || y1 >= l.y + l.h ? L_OUTSIDE : 0;
      if (rule.free) { for (const [b, sum] of bits) if (sum(x0, y0, x1, y1)) has |= b === (L_LAVA | L_BLOCKED | L_THING) ? L_BLOCKED : b; if (no.size && clear(x0, y0, x1, y1)) has |= L_BLOCKED; } else has |= under(l, tiles, a);
      if (!fits(a, has)) continue;
      const long = ways.map((w) => { const tx = x + w.from[0], ty = y + w.from[1]; return tx < l.x || ty < l.y || tx >= l.x + l.w || ty >= l.y + l.h ? -1 : w.d[(ty - l.y) * l.w + tx - l.x]!; });
      if (long.some((n) => n < 0)) continue;
      good.push({ ...a, score: ways.length ? long.reduce((p, n) => p + n, 0) + dist(a, here) / 1000 : dist(a, here), why: () => [
        ...(rule.free ? [`x ${area[0]} to ${area[2]}, y ${area[1]} to ${area[3]} round it is free`] : []), ...(rule.ore ? [`${Math.round(share * 100)} % of the tiles under the drills are ${rule.ore}`] : []),
        ...ways.map((w, i) => `${long[i]} tiles to the ${w.to}`), far(a)].join(', ') + rocks(a) });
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

export type Line = { why: string; with: string; from: string; to: string; /** The last belt feeds the group's own: join true, facing so. */ join?: true; end_direction?: Dir };
/** The lines of a stage that begin or end at this anchor, their known ends as world places: work for route_belt and route_pipe. places: where the anchors are, as far as known. */
export function linesOf(base: Base, stage: Stage, anchor: string, places: Record<string, Pos>): Line[] {
  const end = (text: string): { anchor?: string; rel?: Pos; said: string } => {
    const m = /^([\w-]+) (-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(text);
    if (!m || !base.anchors[m[1]!]) return { said: text };
    const rel = { x: Number(m[2]), y: Number(m[3]) }, at = places[m[1]!];
    return { anchor: m[1]!, rel, said: at ? place({ x: at.x + rel.x, y: at.y + rel.y }) : `${text} (${m[1]} has no place yet)` };
  };
  return (stage.runs ?? []).flatMap((r) => {
    const a = end(r.from), b = end(r.to);
    if (a.anchor !== anchor && b.anchor !== anchor) return [];
    const belt = r.what.endsWith('transport-belt');
    // The belt of the group that takes over beside the last tile says which way the line ends.
    const next = belt && b.rel ? base.stages.flatMap((s) => s.groups).filter((g) => g.anchor === b.anchor).flatMap((g) => g.rows).flatMap((row) => {
      const d = DIRS.find((q) => row.x === b.rel!.x + vec(q).x && row.y === b.rel!.y + vec(q).y);
      return d && /transport-belt$/.test(row.name) && row.direction === d ? [d] : [];
    })[0] : undefined;
    return [{ why: r.why ?? '', with: belt ? 'route_belt' : /^pipe/.test(r.what) ? 'route_pipe' : r.what, from: a.said, to: b.said, ...(next ? { join: true as const, end_direction: next } : {}) }];
  });
}
