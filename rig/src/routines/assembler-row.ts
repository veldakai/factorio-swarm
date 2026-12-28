// Routine build_assemblers (plain code, no model): builds a row of assembling machines on one recipe, fed by one belt with an ingredient
// on each lane and emptied by a belt, by chests or by labs, and says afterwards whether it runs, or which link is broken.
//
// Design (drawn growing east with the machines on the right; every other direction is the same turned, the left side is it mirrored):
//   row -1     only with three ingredients: a second input belt, reached over the first by long-handed inserters. Assembling machine 1 and
//              the long-handed inserter come with the same technology (automation), so no way round without them is needed.
//   row 0      input belt. Its first tile (the start) is fed from both sides, a lane each; an empty stub behind it keeps it straight.
//              One belt that brings one ingredient, or both on its two lanes, runs straight into the start instead.
//              An ingredient from a chest is put on the stub by an inserter, on the lane the other one does not use.
//   row 1      input inserters: one or two for a machine, as many as its speed asks for.
//   rows 2-4   the machines in pairs, 7 tiles a pair, with one small pole between the two: it powers their inserters on both sides.
//   row 5      output inserters.
//   row 6      output belt: it runs back and ends beside the start, so a longer row leaves its end where it is. Or a chest per inserter.
//   labs       rows 7-10: the output belt runs past a lab for each machine; more labs stand in rows 11-14 and get packs from the first ones.
import { Cancelled, STOP_WORDS, rest, runningSignal, stopReason, type StopReason } from '../cancel.ts';
import { viewRect } from '../looks.ts';
import type { Player } from '../player.ts';
import { query, type Box, type Hovered, type Pos } from '../senses.ts';
import { centre, dirOf, opposite, tileOf, turn, turnsFor, vec, type Dir } from '../build.ts';
import { buildPlan, type PlanEntry } from './build-plan.ts';
import { brokenSaid, type BrokenBelt } from './belt-guard.ts';
import { BELT, BELTS, billOf, boxAround, buildParts, cellAt, copyGround, lacking, lookGround, mark, NATURAL, parts, routeBelt, said, showBox, standing, TAKEN, UNKNOWN, type Built, type Ground } from './belt-route.ts';
import { endOf, lanesAt, nextBelt, type Belt, type BeltEnd, type SmelterHands } from './smelter.ts';

export const ASSEMBLERS = { name: 'build_assemblers', version: 3 } as const;
export const MAX_MACHINES = 12;
export const MAX_LABS = 10;
export const MACHINES = ['assembling-machine-1', 'assembling-machine-2'] as const;
/** Items a second one inserter moves between belt, machine and chest, rounded down from the 0.83 the game shows; the long-handed one is faster (1.2). */
export const HAND_PER_SECOND = 0.8, LONG_HAND_PER_SECOND = 1.1;
/** Items a minute on one lane of the basic belt. */
export const LANE_PER_MINUTE = 450;
const POLE = 'small-electric-pole', HAND = 'inserter', LONG = 'long-handed-inserter', CHEST = 'wooden-chest', LAB = 'lab';
/** Small poles: tiles between two of them (the wire reaches 7.5). */
const WIRE = 7.4;

export type Feed = 'belt' | 'chest';
export type Output = 'belt' | 'chest' | 'labs';
export type RowSpec = {
  recipe: string; machine: string; machines: number;
  /** Where each ingredient comes from, 1 to 3 of them; the third goes on the second belt. */ feeds: Feed[];
  /** The first two come on the two lanes of one belt. */ joined?: boolean;
  /** Exchanges the sides the first two come from. */ swap?: boolean;
  /** Inserters for each machine. */ handsIn: number; handsOut: number;
  output: Output; labs?: number;
  /** The way the row grows. */ grows: Dir; /** Where the machines stand, seen along the row. */ side: 'left' | 'right';
};
export type MachineSpot = { position: Pos; inputs: Pos[]; outputs: Pos[] };
export type RowLayout = {
  /** Relative to the centre of the start tile. */ entries: PlanEntry[];
  machines: MachineSpot[]; labs: { position: Pos; inserter: Pos }[]; chests: Pos[];
  /** By ingredient: the tile whose belt runs into the row, and the way it runs; or the chest to fill. */ feeds: ({ belt: BeltEnd } | { chest: Pos; inserter: Pos })[];
  /** The tiles of the input belts, first to last; second is the one with the third ingredient. */ input: Pos[]; second: Pos[];
  /** The last tile of the output belt and the way it runs; null with chests. */ end: BeltEnd | null;
  /** With labs: end a belt here, running this way, and its packs go to the labs on the free lane. */ packs: BeltEnd | null;
  /** Tiles the dead ends of the belts point at. */ keepFree: Pos[];
};

/** The row as a list for buildPlan. Pure: no game, no map. */
export function layoutRow(s: RowSpec): RowLayout {
  const n = s.machines, labs = s.output === 'labs' ? s.labs ?? 0 : 0;
  if (!Number.isInteger(n) || n < 1 || n > MAX_MACHINES) throw new Error('machines must be a whole number from 1 to ' + MAX_MACHINES + ', not ' + n);
  if (s.feeds.length < 1 || s.feeds.length > 3) throw new Error('a row takes 1 to 3 ingredients, not ' + s.feeds.length);
  if (s.output === 'labs' && (!Number.isInteger(labs) || labs < 1 || labs > Math.min(MAX_LABS, 2 * n))) throw new Error('labs must be a whole number from 1 to ' + Math.min(MAX_LABS, 2 * n) + ' beside ' + n + ' machines, not ' + labs);
  const q = turnsFor('east', s.grows), m = s.side === 'right' ? 1 : -1;
  const spin = (x: number, y: number): Pos => { y *= m; for (let k = 0; k < q; k++) [x, y] = [-y, x]; return { x: x + 0, y: y + 0 }; }; // + 0: never -0
  const facing = (d: Dir) => turn(m < 0 && (d === 'north' || d === 'south') ? opposite(d) : d, q);
  const entries: PlanEntry[] = [], keepFree: Pos[] = [], machines: MachineSpot[] = [], chests: Pos[] = [], labSpots: RowLayout['labs'] = [];
  const put = (name: string, x: number, y: number, d?: Dir, more?: Partial<PlanEntry>) => { const p = spin(x, y); entries.push({ name, ...p, ...(d ? { direction: facing(d) } : {}), ...more }); return p; };

  const third = s.feeds.length === 3, first = third ? 4 : 1; // the first tile of the first machine
  const spots = Array.from({ length: n }, (_, k) => { // near: the inserter tile next to the pole, mid: the one before it; the pole reaches both
    const pair = first + 7 * Math.floor(k / 2), second = k % 2 === 1, x = pair + (second ? 4 : 0);
    return { x, pole: pair + 3, near: second ? x : x + 2, mid: x + 1, lead: !second };
  });
  const last = spots[n - 1], inX = (k: number) => [spots[k].near, spots[k].mid].slice(0, third ? 1 : s.handsIn), outX = (k: number) => [spots[k].near, spots[k].mid].slice(0, s.handsOut);

  // ----- the input belts and what leads into them -----
  const straight = s.feeds[0] === 'belt' && (s.feeds.length === 1 || s.joined === true);
  const input: Pos[] = [], second: Pos[] = [];
  if (!straight) put(BELT, -1, 0, 'east'); // the stub
  const inEnd = Math.max(...inX(n - 1));
  for (let x = 0; x <= inEnd; x++) input.push(put(BELT, x, 0, 'east'));
  keepFree.push(spin(inEnd + 1, 0));
  const feeds: RowLayout['feeds'] = s.feeds.slice(0, 2).map((f, i) => {
    if (straight) return { belt: { position: spin(-1, 0), direction: facing('east') } };
    const y = (i === 0) !== (s.swap === true) ? -1 : 1; // the lane of this side
    if (f === 'belt') return { belt: { position: spin(0, y), direction: facing(y < 0 ? 'south' : 'north') } };
    // An inserter drops on the far lane, so it stands on the other side; its direction is the side it picks up from.
    return { inserter: put(HAND, -1, -y, y < 0 ? 'south' : 'north'), chest: put(CHEST, -1, -2 * y) };
  });
  if (!straight && s.feeds.slice(0, 2).includes('chest')) put(POLE, -2, 0);
  if (third) {
    for (let x = 3; x <= last.mid; x++) second.push(put(BELT, x, -1, 'east'));
    keepFree.push(spin(last.mid + 1, -1));
    if (s.feeds[2] === 'belt') feeds.push({ belt: { position: spin(2, -1), direction: facing('east') } });
    else { feeds.push({ inserter: put(HAND, 2, -1, 'west'), chest: put(CHEST, 1, -1) }); put(POLE, 2, -2); }
  }

  // ----- the machines -----
  spots.forEach((p, k) => {
    const position = put(s.machine, p.x + 1, 3, undefined, { recipe: s.recipe });
    if (p.lead) put(POLE, p.pole, 3);
    const inputs = inX(k).map((x) => put(HAND, x, 1, 'north'));
    if (third) inputs.push(put(LONG, p.mid, 1, 'north'));
    const outputs = outX(k).map((x) => put(HAND, x, 5, 'north'));
    if (s.output === 'chest') for (const x of outX(k)) chests.push(put(CHEST, x, 6));
    machines.push({ position, inputs, outputs });
  });

  // ----- where the products go -----
  let end: RowLayout['end'] = null, packs: RowLayout['packs'] = null;
  if (s.output !== 'chest') {
    // With labs the belt begins two tiles behind the machines: a belt from the machines' side fills the lane that the inserters leave free.
    const from = s.output === 'labs' ? last.x + 4 : Math.max(...outX(n - 1)), to = s.output === 'labs' ? spots[0].mid : 0;
    for (let x = from; x >= to; x--) put(BELT, x, 6, 'west');
    end = { position: spin(to, 6), direction: facing('west') };
    keepFree.push(spin(to - 1, 6));
    if (s.output === 'labs') packs = { position: spin(from - 1, 5), direction: facing('south') };
  }
  for (let k = 0; k < labs; k++) {
    const row = Math.floor(k / n), p = spots[k % n], y = 9 + 4 * row;
    labSpots.push({ inserter: put(HAND, p.near, y - 2, 'north'), position: put(LAB, p.x + 1, y) });
    if (p.lead) put(POLE, p.pole, y);
  }
  return { entries, machines, labs: labSpots, chests, feeds, input, second, end, packs, keepFree };
}

// ---------- the recipe and its numbers ----------

export type Amount = { name: string; amount: number; fluid?: boolean };
export type RecipeFacts = { known: boolean; enabled: boolean; can: boolean; speed: number; energy: number; ingredients: Amount[]; products: Amount[]; machineKnown: boolean; longHanded: boolean };
/** What the recipe tooltip and the machine's tooltip show. */
export const RECIPE = `local P = game.get_player(A.player)
local r, m = P.force.recipes[A.recipe], prototypes.entity[A.machine]
local function open(n) local x = P.force.recipes[n] return x ~= nil and x.enabled end
if not r or not m then return helpers.table_to_json{known = false} end
local function list(from) local o = {} for i, x in ipairs(from) do o[i] = {name = x.name, amount = (x.amount or ((x.amount_min or 0) + (x.amount_max or 0)) / 2) * (x.probability or 1), fluid = x.type == 'fluid' or nil} end return o end
local can, cats = false, m.crafting_categories or {}
for _, k in ipairs(r.prototype.categories) do if cats[k] then can = true end end
return helpers.table_to_json{known = true, enabled = r.enabled, can = can, speed = m.get_crafting_speed(), energy = r.energy, ingredients = list(r.ingredients), products = list(r.products), machineKnown = open(A.machine), longHanded = open('long-handed-inserter')}`;

export type RowRates = {
  /** Products a minute of the whole row when every input arrives. */ perMinute: number;
  /** What each ingredient's source must bring a minute for that. */ needs: { name: string; perMinute: number }[];
  /** What holds the row back. */ limit: 'machines' | 'inserters' | 'belt lane' | 'chest inserter';
  handsIn: number; handsOut: number;
};
const round1 = (x: number) => Math.round(x * 10) / 10;
/** How fast the row runs, counting what inserters and belt lanes can carry, and how many inserters each machine gets for it. */
export function rowRates(r: Pick<RecipeFacts, 'speed' | 'energy' | 'ingredients' | 'products'>, machines: number, feeds: Feed[]): RowRates {
  const crafts = r.speed / r.energy, out = r.products[0].amount, near = r.ingredients.slice(0, 2).reduce((a, i) => a + i.amount, 0), third = r.ingredients[2];
  const handsIn = !third && near * crafts > HAND_PER_SECOND ? 2 : 1, handsOut = out * crafts > HAND_PER_SECOND ? 2 : 1;
  const each = Math.min(crafts, (HAND_PER_SECOND * handsIn) / near, (HAND_PER_SECOND * handsOut) / out, third ? LONG_HAND_PER_SECOND / third.amount : Infinity);
  let limit: RowRates['limit'] = each < crafts ? 'inserters' : 'machines', row = each * machines;
  const cap = (max: number, why: RowRates['limit']) => { if (max < row) { row = max; limit = why; } };
  r.ingredients.forEach((i, k) => {
    if (feeds[k] === 'chest') cap(HAND_PER_SECOND / i.amount, 'chest inserter');
    else cap((LANE_PER_MINUTE * (r.ingredients.length === 1 || k === 2 ? 2 : 1)) / 60 / i.amount, 'belt lane');
  });
  cap(LANE_PER_MINUTE / 60 / out, 'belt lane');
  return { perMinute: round1(row * out * 60), needs: r.ingredients.map((i) => ({ name: i.name, perMinute: round1(row * i.amount * 60) })), limit, handsIn, handsOut };
}

// ---------- the power line ----------

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const plus = (a: Pos, b: Pos): Pos => ({ x: a.x + b.x, y: a.y + b.y });
const step = (p: Pos, d: Dir, k = 1): Pos => ({ x: p.x + k * vec(d).x, y: p.y + k * vec(d).y });
const at = (p: Pos) => round1(p.x) + ', ' + round1(p.y);
const same = (a: Pos, b: Pos) => dist(a, b) < 0.1;
/** Poles in a line at most. */
const MAX_POLES = 15;
/** The fewest small poles on free tiles that join one of the standing poles to one of the row's, from the network on. Null: no way. */
export function poleLine(g: Ground, standingPoles: Pos[], own: Pos[]): Pos[] | null {
  const goal = (p: Pos) => own.some((o) => dist(o, p) <= WIRE), left = (p: Pos) => Math.min(...own.map((o) => dist(o, p)));
  if (standingPoles.some(goal)) return [];
  type Node = { p: Pos; from: Node | null };
  const seen = new Set<string>();
  let wave: Node[] = [...standingPoles].sort((a, b) => left(a) - left(b)).slice(0, 200).map((p) => ({ p, from: null }));
  for (let hop = 1; hop <= MAX_POLES && wave.length; hop++) {
    const next: Node[] = [];
    for (const node of wave) for (let dx = -8; dx <= 8; dx++) for (let dy = -8; dy <= 8; dy++) {
      const p = { x: Math.floor(node.p.x) + dx + 0.5, y: Math.floor(node.p.y) + dy + 0.5 }, k = at(p);
      if (seen.has(k) || dist(p, node.p) > WIRE || cellAt(g, tileOf(p)) !== 0) continue;
      seen.add(k); next.push({ p, from: node });
    }
    next.sort((a, b) => left(a.p) - left(b.p));
    const hit = next.find((x) => goal(x.p));
    if (hit) { const out: Pos[] = []; for (let x: Node = hit; x.from; x = x.from) out.unshift(x.p); return out; }
    wave = next.slice(0, 200); // the nearest ones are enough to get round things
  }
  return null;
}

// ---------- the place and the ways to it ----------

/** What the look at the land showed: the tiles as a belt sees them and the buildings. */
export type RowSurvey = { ground: Ground; entities: Belt[]; /** The ore under the box, tile by tile. */ ore?: Ore[] };
export type Ore = { name: string; position: Pos };
/** The first ore tile under a part that must stay off ore: every part but the belts, unless it stands there already. */
function oreUnder(parts: PlanEntry[], ore: Ore[], entities: Belt[]): { ore: string; part: string; at: Pos } | null {
  const under = new Map(ore.map((o) => [at(centre(tileOf(o.position))), o.name]));
  for (const e of parts) {
    if (e.name === BELT || e.underground || entities.some((x) => x.name === e.name && same(x.position, e))) continue;
    for (const t of tilesOf(e)) { const name = under.get(at(centre(t))); if (name) return { ore: name, part: e.name, at: centre(t) }; }
  }
  return null;
}
const oreSaid = (u: { ore: string; part: string; at: Pos }) => u.ore + ' under the ' + u.part + ' at ' + at(u.at) + ' (belts may cross ore; machines, inserters, poles and labs stay off it)';
export type Source = BeltEnd | 'chest';
/** Belts and undergrounds a route may reuse: every one but the belt that brings an ingredient and what leads into it, and the row's own. */
function reusable(entities: Belt[], ends: BeltEnd[], row: PlanEntry[]): Belt[] {
  const mine = new Set(row.map((e) => at(e)));
  const source = entities.filter((e) => ends.some((s) => same(s.position, e.position)));
  for (let k = 0; k < source.length && k < 200; k++) source.push(...entities.filter((e) => !source.includes(e) && nextBelt(entities, e) === source[k]));
  return entities.filter((e) => (e.type === 'transport-belt' || e.type === 'underground-belt') && !source.includes(e) && !mine.has(at(e.position)));
}
/**
 * A belt from one tile to the start of the row over ground where the pieces of an earlier try count as free: they are taken back into the
 * route when the same piece is asked for there. A standing belt that does not fit, or that would feed the route from outside, is another's.
 */
function relink(from: Pos, d: Dir, to: Pos, endDirection: Dir, g: Ground, candidates: Belt[], entities: Belt[], under: number, taken: Set<string>): PlanEntry[] | null {
  let free = candidates;
  const source = step(from, d, -1), fed: Pos[] = []; // fed: tiles a belt that is not ours runs into
  for (let tries = 0; tries < 8; tries++) {
    const clean = copyGround(g);
    for (const b of free) for (const p of [b.position, step(b.position, dirOf(b.direction)!)]) {
      const t = tileOf(p), solid = entities.some((e) => covers(e, p) && !free.includes(e) && e.type !== 'character' && e.type !== 'resource');
      if (!solid && !taken.has(at(centre(t))) && cellAt(g, t) !== UNKNOWN) clean.cells[(t.y - clean.y) * clean.w + t.x - clean.x] &= ~(TAKEN | BELTS);
    }
    for (const p of fed) mark(clean, tileOf(p), TAKEN);
    const r = routeBelt(from, to, clean, { arrive: d, endDirection, underground: under, join: true });
    if (!r.ok) return null;
    const way = new Map(r.entities.map((e) => [at(e), e]));
    const wrong = free.filter((b) => {
      const e = way.get(at(b.position));
      if (e) return dirOf(b.direction) !== e.direction || (b.type === 'underground-belt') !== !!e.underground;
      return way.has(at(step(b.position, dirOf(b.direction)!)));
    });
    // Every standing belt, the dropped ones too: what runs into the route from outside it would bring its items along.
    const into = entities.flatMap((e) => {
      const dir = dirOf(e.direction);
      if (!dir || way.has(at(e.position)) || same(e.position, source)) return [];
      if (e.type === 'splitter') { // two tiles side by side, each runs on
        const side = turn(dir, 1);
        return [-0.5, 0.5].map((k) => step(step(e.position, side, k), dir)).filter((p) => way.has(at(p)));
      }
      if (!/belt$/.test(e.type)) return [];
      const next = nextBelt(entities, e), p = next?.position ?? step(e.position, dir);
      if (!next && entities.some((x) => /belt$/.test(x.type) && same(x.position, p))) return []; // head on
      return way.has(at(p)) ? [p] : [];
    });
    if (!wrong.length && !into.length) return r.entities;
    fed.push(...into);
    free = free.filter((b) => !wrong.includes(b) && !into.some((p) => same(p, b.position)));
  }
  return null;
}
/** Whether standing belts already lead from this tile to that one. */
function led(entities: Belt[], from: Pos, to: Pos, d: Dir): boolean {
  const seen = new Set<Belt>();
  for (let b = entities.find((e) => /belt$/.test(e.type) && same(e.position, from)); b && !seen.has(b); b = nextBelt(entities, b)) {
    if (same(b.position, to)) return dirOf(b.direction) === d;
    seen.add(b);
  }
  return false;
}

export type RowPlace = { start: Pos; swap: boolean; /** Which source goes to which place: first lane, second lane, second belt. */ order: number[]; /** The belts from the sources to the row. */ links: PlanEntry[]; /** The poles from the network to the row. */ line: PlanEntry[]; trees: number };
/** How far (tiles, each axis) a free place for the start is looked for when the one given does not fit. */
export const MAX_MOVE = 14;
/** Trees and rocks on the site at most: each takes a few seconds to clear. */
const MAX_TREES = 20;
/** Tiles a basic underground pair passes under. */
const UNDERPASS = 4;
const half = (name: string) => (name === LAB || name.startsWith('assembling-machine') ? 1 : 0);
/** The tiles (top left corners) a part stands on. */
export const tilesOf = (e: { name: string; x: number; y: number }): Pos[] => { const r = half(e.name), out: Pos[] = []; for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) out.push(tileOf({ x: e.x + dx, y: e.y + dy })); return out; };
const covers = (e: { box: Box }, p: Pos) => p.x > e.box.left_top.x - 0.4 && p.x < e.box.right_bottom.x + 0.4 && p.y > e.box.left_top.y - 0.4 && p.y < e.box.right_bottom.y + 0.4;
const placed = (l: RowLayout, start: Pos): PlanEntry[] => l.entries.map((e) => ({ ...e, ...plus(e, start) }));

/**
 * Whether the row fits with its start on this tile, and the belts and poles that join it. Pure. stands: parts of the row are there already,
 * so the ground under it is not judged (build_plan does that part by part).
 */
export function placeRow(w: RowSurvey, spec: Omit<RowSpec, 'swap'>, start: Pos, sources: Source[], poles: Pos[], stands?: { swap: boolean }): { ok: true; place: RowPlace } | { ok: false; reason: string; fits?: Pos } {
  const base = copyGround(w.ground), ends = sources.filter((s): s is BeltEnd => s !== 'chest');
  // The tile in front of a belt's end counts as taken for every other belt; for the belts that go on here it is the way.
  for (const e of ends) {
    const p = step(e.position, e.direction), t = tileOf(p);
    if (cellAt(base, t) === TAKEN && !w.entities.some((x) => covers(x, p) && x.type !== 'character' && x.type !== 'resource')) base.cells[(t.y - base.y) * base.w + t.x - base.x] = 0;
  }
  const judge = (l: RowLayout, s: Pos): { bad: string | null; trees: number } => {
    let trees = 0;
    const onOre = oreUnder(placed(l, s), w.ore ?? [], w.entities);
    if (onOre) return { bad: oreSaid(onOre), trees };
    const entry = l.feeds.flatMap((f, i) => ('belt' in f && !(sources[i] !== 'chest' && same((sources[i] as BeltEnd).position, plus(f.belt.position, s))) ? [tileOf(plus(f.belt.position, s))] : []));
    for (const t of [...placed(l, s).flatMap(tilesOf), ...l.keepFree.map((p) => tileOf(plus(p, s))), ...entry]) {
      const c = cellAt(base, t);
      if (c === UNKNOWN) return { bad: 'land that is not on the map yet at ' + at(centre(t)), trees };
      if (c & TAKEN) { const e = w.entities.find((x) => covers(x, centre(t)) && x.type !== 'character' && x.type !== 'resource'); return { bad: (e?.name ?? 'water or a cliff, or the end of another belt') + ' in the way at ' + at(centre(t)), trees }; }
      if (c & NATURAL) trees++;
    }
    return { bad: trees > MAX_TREES ? trees + ' trees and rocks on the site' : null, trees };
  };
  const swaps = stands ? [stands.swap] : spec.feeds.length > 1 && !spec.joined ? [false, true] : [false];
  // The row does not mind which of three belts is the second one: the order that needs no crossing wins.
  const orders = spec.feeds.length === 3 && !spec.joined && !spec.feeds.includes('chest') ? [[0, 1, 2], [0, 2, 1], [1, 2, 0]] : [spec.feeds.map((_, i) => i)];
  let trees = 0;
  if (!stands) {
    const l = layoutRow({ ...spec, swap: false }), j = judge(l, start);
    trees = j.trees;
    if (j.bad) {
      const moves: Pos[] = [];
      for (let x = -MAX_MOVE; x <= MAX_MOVE; x++) for (let y = -MAX_MOVE; y <= MAX_MOVE; y++) if (x || y) moves.push({ x, y });
      const go = moves.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y)).find((v) => !judge(l, plus(start, v)).bad);
      return { ok: false, reason: 'the row does not fit with its start at ' + at(start) + ': ' + j.bad + (go ? '. It fits with the start at ' + at(plus(start, go)) : '. No free place within ' + MAX_MOVE + ' tiles: choose another start or side, or fewer machines'), ...(go ? { fits: plus(start, go) } : {}) };
    }
  }
  if (stands) { // the row is judged part by part when it is built; the game lets an inserter stand on ore, so that is asked here
    const onOre = oreUnder(placed(layoutRow({ ...spec, swap: stands.swap }), start), w.ore ?? [], w.entities);
    if (onOre) return { ok: false, reason: oreSaid(onOre) };
  }
  const found: (RowPlace & { score: number })[] = [];
  let why = '';
  // Room to make the row longer stays free when there is a way round it.
  for (const room of spec.machines + 2 <= MAX_MACHINES ? [2, 0] : [0]) {
    for (const order of orders) for (const swap of swaps) for (const turns of [[0, 1, 2], [1, 0, 2]].slice(0, spec.feeds.length > 1 && !spec.joined ? 2 : 1)) {
      const l = layoutRow({ ...spec, swap }), g = copyGround(base);
      const taken = new Set<string>();
      const take = (list: Pos[]) => { for (const t of list) { mark(g, t, TAKEN); taken.add(at(centre(t))); } };
      if (room) take(placed(layoutRow({ ...spec, swap, machines: spec.machines + room }), start).flatMap(tilesOf));
      take([...placed(l, start).flatMap(tilesOf), ...l.keepFree.map((p) => tileOf(plus(p, start)))]);
      const links: PlanEntry[] = [];
      let bad = '';
      for (const i of turns.filter((k) => k < spec.feeds.length && !(spec.joined && k === 1))) {
        const s = sources[order[i]], f = l.feeds[i];
        if (s === 'chest' || !('belt' in f)) continue;
        const to = plus(f.belt.position, start), d = f.belt.direction;
        if (same(s.position, to) && s.direction === d) continue; // the belt given runs into the row already
        const from = step(s.position, s.direction);
        if (led(w.entities, from, to, d)) continue; // led there by an earlier call
        let laid = false;
        const old = reusable(w.entities, ends, placed(l, start));
        for (const underground of [0, UNDERPASS]) {
          // A half-laid link is in the way of a second one: first the way it would have had without its pieces.
          let way = old.length ? relink(from, s.direction, to, d, g, old, w.entities, underground, taken) : null;
          if (!way) { const r = routeBelt(from, to, g, { arrive: s.direction, endDirection: d, underground, join: true }); way = r.ok ? r.entities : null; }
          if (!way) continue;
          links.push(...way); take(way.map(tileOf)); laid = true;
          break;
        }
        if (!laid) { bad = 'no way for a belt from ' + at(s.position) + ' to the start of the row at ' + at(to); break; }
      }
      if (bad) { why ||= bad; continue; }
      const bare = copyGround(g); // for the poles: ore is as taken as a building
      for (const x of w.ore ?? []) mark(bare, tileOf(x.position), TAKEN);
      const line = poleLine(bare, poles, l.entries.filter((e) => e.name === POLE).map((e) => plus(e, start)));
      if (!line) { why ||= 'no way for a line of poles from the nearest pole to the row'; continue; }
      found.push({ start, swap, order, links, line: line.map((p) => ({ name: POLE, ...p })), trees, score: links.length + 15 * links.filter((e) => e.underground).length }); // undergrounds need a technology of their own
    }
    if (found.length) break;
  }
  if (!found.length) return { ok: false, reason: why };
  const { score: _, ...place } = found.reduce((a, x) => (x.score < a.score ? x : a));
  return { ok: true, place };
}

// ---------- does it run ----------

export type RowFlow = { running: boolean; /** The first broken link; absent when it runs. */ broken?: string; /** What the hover shows at the first and the last machine, and at the first and last lab. */ first?: string; last?: string; labs?: string[]; /** Products were seen at the end of their way. */ output: boolean; seconds: number };
/** Seconds the check waits at most: for the first machine, for the last one, for products at the end of the output belt. */
export const ROW_WAITS = { first: 40, last: 60, output: 45 } as const;

// ---------- the routine ----------

export type RowHands = SmelterHands;
export type RowRect = { x1: number; y1: number; x2: number; y2: number };
/**
 * Claims this ground on the team board, or with probe only asks. ok false only when a teammate holds part of it (holder: their name); a
 * claim the board does not take for another reason is no obstacle.
 */
export type ClaimGround = (rect: RowRect, probe: boolean) => Promise<{ ok: true } | { ok: false; holder: string }>;
/** The rectangle round every tile of these parts. */
export function rectOfParts(list: PlanEntry[]): RowRect {
  const t = list.flatMap(tilesOf), xs = t.map((p) => p.x), ys = t.map((p) => p.y);
  return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs) + 1, y2: Math.max(...ys) + 1 };
}
/** Starts laid out at most, fitting or not, each with its belts and poles, when a teammate holds the ground. */
const CLAIM_TRIES = 8;

export type RowOptions = {
  /** Without it (no team board) nothing is claimed. */ claim?: ClaimGround;
  recipe: string; machines: number; machine: (typeof MACHINES)[number];
  start: Pos; grows: Dir; side: 'left' | 'right';
  /** For each ingredient the last tile of the belt that brings it and the way it runs, or a new chest beside the start. The first two may name the same belt. */ sources: Source[];
  output: Output; labs?: number;
  /** A standing pole to take the power from. Default: the nearest by the way. */ pole?: Pos;
  dryRun?: boolean;
  /** Default ASSEMBLERS_SECONDS. */ maxSeconds?: number;
  /** Aborted (rig/src/cancel.ts): the call ends within a moment as ok with what stands so far and interrupted: the reason. Default: the signal of the call it runs in. */ signal?: AbortSignal;
  now?: () => number;
  /** How the check waits between two looks (tests). */ sleep?: (ms: number) => Promise<unknown>;
};
export type RowSummary = {
  row?: { start: Pos; first: Pos; last: Pos; chests: Pos[]; labs: Pos[]; end: BeltEnd | null; packs: BeltEnd | null; trees: number };
  rates?: RowRates; inputs?: { item: string; perMinute: number; from: string }[];
  /** Everything the row needs, standing parts included. */ bill: Record<string, number>;
  /** What the bag is short of for the parts that do not stand yet. */ missing: Record<string, number>;
  belts_repaired?: BrokenBelt[]; belts_broken?: BrokenBelt[];
  /** The nearest start where the row fits, when the one given does not. */ fits?: Pos;
  placed: Record<string, number>; already: number; failed: Built['failed']; built: PlanEntry[];
  note?: string; flow?: RowFlow; seconds: number;
};
export type RowResult = ({ ok: true; interrupted?: StopReason; next?: string } & RowSummary) | ({ ok: false; reason: string; next?: string } & RowSummary);
export const ASSEMBLERS_SECONDS = 330;
const AGAIN = 'call build_assemblers again with the same arguments: it goes on where it stopped';
/** What build_plan says of an entry when a click, a turn or a step had no effect (the first four measured on a loaded machine, the others are refusals of Player.aim); a second pass mends each. */
const LOST_CLICK = /^(not placed \(blocked or out of reach\)|out of reach|your own character stands on the spot|stands, but faces (north|east|south|west)|(the cursor is not on the target|still walking|off screen|off screen \(under the hotbar or the side panel\)): nothing clicked)$/;
/** Steps tried once more in one call at most. */
export const MAX_REPEATS = 2;
const count = (o: Record<string, number>) => Object.values(o).reduce((a, n) => a + n, 0);
const MACHINE_TILES = 30; // land looked at round the row when no pole is seen nearer

export async function buildAssemblers(h: RowHands, o: RowOptions): Promise<RowResult> {
  const now = o.now ?? Date.now, sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const t0 = now(), deadline = t0 + (o.maxSeconds ?? ASSEMBLERS_SECONDS) * 1000;
  const b: Built = { placed: {}, already: 0, turned: 0, failed: [], cleared: {}, stop: null };
  const sum: Omit<RowSummary, 'seconds' | 'placed' | 'already' | 'failed'> = { bill: {}, missing: {}, built: [] };
  const done = (): RowSummary => ({ ...sum, placed: b.placed, already: b.already, failed: b.failed, seconds: Math.round((now() - t0) / 100) / 10,
    ...(b.belts_repaired ? { belts_repaired: b.belts_repaired } : {}), ...(b.belts_broken ? { belts_broken: b.belts_broken } : {}) });
  const signal = o.signal ?? runningSignal();
  let standsAll = false;
  const stopped = (why: StopReason): RowResult => ({
    ok: true, interrupted: why, ...done(),
    next: (standsAll ? 'everything stands. ' : '') + (why === 'chat' ? 'Stopped for a chat line: answer it, then' : 'Stopped (' + STOP_WORDS[why] + '):') + ' ' + (standsAll ? 'call build_assemblers again with the same arguments: it only looks whether the row runs' : AGAIN),
  });
  // A look or a click that ran into a stop is no failure of its own.
  const fail = (reason: string): RowResult => (signal?.aborted ? stopped(stopReason(signal)!) : { ok: false, reason, ...done() });

  /** What is wrong with the belt end that is to bring an ingredient, or null; no belt there yet is a note. */
  const wrongEnd = (entities: Belt[], end: BeltEnd, what: string, notes: string[]): string | null => {
    const belt = entities.find((e) => e.type === 'transport-belt' && same(e.position, end.position));
    const give = (x: Belt) => { const last = endOf(entities, x); return 'it ends at ' + at(last.position) + ' running ' + dirOf(last.direction) + ': give that tile and direction'; };
    if (!belt) {
      const near = entities.filter((e) => /belt$/.test(e.type) && dist(e.position, end.position) < 2.9).sort((x, y) => dist(x.position, end.position) - dist(y.position, end.position))[0];
      if (near) return 'there is no belt with ' + what + ' at ' + at(end.position) + ', but one near it: ' + give(near);
      notes.push('nothing brings ' + what + ' to ' + at(end.position) + ' yet: end its belt there, running ' + end.direction);
      return null;
    }
    if (dirOf(belt.direction) !== end.direction) return 'the belt at ' + at(belt.position) + ' runs ' + dirOf(belt.direction) + ', not ' + end.direction + ': give the last tile of the belt and the way it runs';
    return null;
  };

  const run = async (): Promise<RowResult> => {
    // ----- 1. the recipe and its numbers -----
    if (!Number.isInteger(o.machines) || o.machines < 1 || o.machines > MAX_MACHINES) return fail('machines must be a whole number from 1 to ' + MAX_MACHINES);
    if (!(await h.self()).reach) return fail('no character');
    const f = await query(h.bridge, RECIPE, { player: h.name, recipe: o.recipe, machine: o.machine }) as RecipeFacts;
    if (!f.known) return fail('unknown recipe ' + o.recipe);
    if (!f.enabled) return fail('the recipe ' + o.recipe + ' is not researched');
    if (!f.machineKnown) return fail(o.machine + ' is not researched');
    if (!f.can) return fail(o.machine + ' cannot make ' + o.recipe);
    const names = f.ingredients.map((i) => i.name), list = names.join(', ');
    if ([...f.ingredients, ...f.products].some((i) => i.fluid)) return fail(o.recipe + ' needs or makes a fluid: this row only has belts');
    if (names.length < 1 || names.length > 3) return fail(o.recipe + ' has ' + names.length + ' ingredients (' + list + '): this row takes 1 to 3');
    if (names.length === 3 && !f.longHanded) return fail(o.recipe + ' has 3 ingredients (' + list + '): the third belt lane needs long-handed inserters, which are not researched');
    if (o.sources.length !== names.length) return fail(o.recipe + ' takes ' + names.length + ' ingredient' + (names.length > 1 ? 's' : '') + ' (' + list + '), but ' + o.sources.length + ' input' + (o.sources.length === 1 ? ' is' : 's are') + ' given');
    if (o.output === 'labs' && !/science-pack$/.test(f.products[0].name)) return fail('labs take science packs, not ' + f.products[0].name + ': choose belt or chest');
    const start = centre(o.start), sources = o.sources.map((s): Source => (s === 'chest' ? s : { position: centre(s.position), direction: s.direction }));
    const isEnd = (s: Source): s is BeltEnd => s !== 'chest', [s0, s1, s2] = sources;
    const joined = sources.length > 1 && isEnd(s0) && isEnd(s1) && same(s0.position, s1.position);
    if (s2 && isEnd(s2) && [s0, s1].some((x) => isEnd(x) && same(x.position, s2.position))) return fail('the third ingredient (' + names[2] + ') needs a belt of its own');
    const feeds = sources.map((s): Feed => (s === 'chest' ? 'chest' : 'belt'));
    const inOrder = (order: number[]): RecipeFacts => ({ ...f, ingredients: order.map((i) => f.ingredients[i]) });
    const ratesFor = (order: number[]): RowRates => {
      const r = rowRates(inOrder(order), o.machines, order.map((i) => feeds[i]));
      sum.rates = r;
      sum.inputs = names.map((item, k) => { const s = sources[k]; return { item, perMinute: r.needs.find((x) => x.name === item)!.perMinute, from: isEnd(s) ? 'belt ending at ' + at(s.position) : 'chest' }; });
      return r;
    };
    const rates = ratesFor(names.map((_, i) => i));
    const spec: Omit<RowSpec, 'swap'> = { recipe: o.recipe, machine: o.machine, machines: o.machines, feeds, joined, handsIn: rates.handsIn, handsOut: rates.handsOut, output: o.output, ...(o.labs !== undefined ? { labs: o.labs } : {}), grows: o.grows, side: o.side };
    let shape: RowLayout;
    try { shape = layoutRow(spec); } catch (e) { return fail((e as Error).message); }
    const c = await h.closeGui();
    if (!c.ok) return fail(c.reason);

    // ----- 2. the place: the ways an earlier call chose for this start, also for a longer row, unless nothing of it is left -----
    const key = [at(start), o.grows, o.side, o.recipe, ...sources.map((s) => (isEnd(s) ? at(s.position) + ' ' + s.direction : s)), o.output].join('|');
    let place = h.looks.memory.recall<RowPlace>('assemblers', key, { tick: 0, wall: 0 })?.value;
    const allOf = (p: RowPlace): PlanEntry[] => { const own = placed(layoutRow({ ...spec, swap: p.swap }), start), head = own.find((e) => same(e, start))!; const far = (e: PlanEntry) => (e.x - start.x) * vec(o.grows).x + (e.y - start.y) * vec(o.grows).y; return [...p.line, ...own.filter((e) => e !== head).sort((x, y) => far(x) - far(y)), ...p.links, head]; }; // the start last, so nothing moves before the lanes are right
    let stands: boolean[] = [];
    let looked: { survey: RowSurvey; poles: Pos[] } | undefined; // for a free start when the ground is claimed
    /** The ore on the land just looked at. */
    const oreIn = async (box: Box): Promise<Ore[]> => {
      const mid = { x: (box.left_top.x + box.right_bottom.x) / 2, y: (box.left_top.y + box.right_bottom.y) / 2 }, r = Math.hypot(box.right_bottom.x - box.left_top.x, box.right_bottom.y - box.left_top.y) / 2;
      return (await h.nearby(r, { center: mid, types: ['resource'], limit: 5000 })).filter((e) => e.type === 'resource' && e.position.x > box.left_top.x && e.position.y > box.left_top.y && e.position.x < box.right_bottom.x && e.position.y < box.right_bottom.y);
    };
    if (place) {
      const s = await showBox(h, boxAround(allOf(place), 2));
      if (!s.ok) return fail(s.reason);
      stands = await standing(h, allOf(place));
      if (!stands.some(Boolean)) place = undefined;
      else if (oreUnder(allOf(place).filter((_, i) => !stands[i]), await oreIn(boxAround(allOf(place), 2)), [])) place = undefined; // a longer row would reach onto ore: judge the place anew
    }
    if (!place) {
      let survey: RowSurvey | undefined, poles: Pos[] = [];
      for (const grow of [MAX_MOVE + 2, MACHINE_TILES + 15]) {
        const box = boxAround([...placed(shape, start), ...sources.filter(isEnd).map((s) => s.position), ...(o.pole ? [o.pole] : [])], grow);
        const g = await lookGround(h, box);
        if (!g.ok) return fail(g.reason);
        const { x, y, w, h: hh } = g.ground, mid = { x: x + w / 2, y: y + hh / 2 };
        const entities = (await h.nearby(Math.hypot(w, hh) / 2, { center: mid, limit: 5000, resources: false })).filter((e) => e.position.x > x && e.position.y > y && e.position.x < x + w && e.position.y < y + hh);
        survey = { ground: g.ground, entities, ore: await oreIn({ left_top: { x, y }, right_bottom: { x: x + w, y: y + hh } }) };
        poles = entities.filter((e) => e.type === 'electric-pole').map((e) => e.position);
        if (o.pole) { poles = poles.filter((p) => dist(p, o.pole!) < 1.5); if (!poles.length) return fail('there is no electric pole at ' + at(o.pole)); }
        if (poles.length) break;
      }
      if (!poles.length) return fail('no electric pole near the row: lead a line of poles there first, or start nearer to the network');
      const notes: string[] = [];
      for (const [k, s] of sources.entries()) if (isEnd(s) && !(joined && k === 1)) {
        const what = joined && k === 0 ? names[0] + ' and ' + names[1] : names[k];
        const wrong = wrongEnd(survey!.entities, s, what, notes);
        if (wrong) return fail(wrong);
      }
      if (notes.length) sum.note = notes.join('; ');
      // Parts of the row that stand although nothing is remembered (another game session): go on with them.
      const seen = [];
      for (const swap of [false, true]) seen.push({ swap, n: (await standing(h, placed(layoutRow({ ...spec, swap }), start))).filter(Boolean).length });
      const most = seen[1].n > seen[0].n ? seen[1] : seen[0];
      const rowStands = most.n >= 3;
      if (!rowStands) for (const s of sources) if (isEnd(s)) {
        const belt = survey!.entities.find((e) => e.type === 'transport-belt' && same(e.position, s.position)), on = belt && nextBelt(survey!.entities, belt);
        if (on) return fail('the belt goes on past ' + at(s.position) + ': it ends at ' + at(endOf(survey!.entities, on).position) + ' running ' + dirOf(endOf(survey!.entities, on).direction) + ': give that tile and direction');
        const v = viewRect(h as unknown as Player, await h.view()), p = s.position;
        if (!belt || p.x < v.left_top.x || p.x > v.right_bottom.x || p.y < v.left_top.y || p.y > v.right_bottom.y) continue;
        const l = (await lanesAt(h, [p]))[0], alien = [...l.left, ...l.right].find((n) => !names.includes(n));
        if (alien) return fail('the belt at ' + at(p) + ' carries ' + alien + ', which ' + o.recipe + ' does not take (it takes ' + list + ')');
      }
      if (!rowStands) looked = { survey: survey!, poles };
      const r = placeRow(survey!, spec, start, sources, poles, rowStands ? { swap: most.swap } : undefined);
      if (!r.ok) { if (r.fits) sum.fits = r.fits; return fail(r.reason); }
      place = r.place;
      stands = rowStands ? await standing(h, allOf(place)) : [];
      if (!rowStands) for (const part of parts(allOf(place))) { // what the tiles do not tell, the game does
        const d = await buildPlan(h, { entities: part, dryRun: true, now, ...(signal ? { signal } : {}) });
        if (d.failed[0]) return fail('the row does not fit: ' + d.failed[0].name + ' at ' + at(d.failed[0].position) + ': ' + d.failed[0].reason);
        if (!d.ok && !Object.keys(d.missing).length) return fail(d.reason);
      }
    }
    ratesFor(place.order);
    const all = allOf(place), l = layoutRow({ ...spec, swap: place.swap }), abs = (p: Pos) => plus(p, start), end = (e: BeltEnd | null) => e && { position: abs(e.position), direction: e.direction };
    sum.row = { start, first: abs(l.machines[0].position), last: abs(l.machines.at(-1)!.position), chests: l.chests.map(abs), labs: l.labs.map((x) => abs(x.position)), end: end(l.end), packs: end(l.packs), trees: place.trees };
    l.feeds.forEach((x, k) => { if ('chest' in x) sum.inputs![k].from = 'chest at ' + at(abs(x.chest)); });
    sum.bill = billOf(all);
    sum.missing = await lacking(h, billOf(all.filter((_, i) => !stands[i])));
    if (o.claim) { // before the first part, so a teammate does not start on the same spot
      const c = await o.claim(rectOfParts(all), true);
      if (!c.ok) {
        const fits = looked && await unclaimed(looked.survey, looked.poles, spec, start, sources, o.claim);
        if (fits) sum.fits = fits;
        return fail('not started: ' + c.holder + ' has claimed part of the ground the row and its belts need' + (fits ? '. It fits with the start at ' + at(fits) : ': choose another start or side, or ask ' + c.holder + ' on the board'));
      }
    }
    if (o.dryRun) return { ok: true, ...done() };
    if (Object.keys(sum.missing).length) return fail('not started: the bag is short of ' + said(sum.missing));

    // ----- 3. build -----
    if (o.claim) { const c = await o.claim(rectOfParts(all), false); if (!c.ok) return fail('not started: ' + c.holder + ' has just claimed part of the ground'); }
    h.looks.memory.remember('assemblers', key, place, { tick: (await h.self()).tick, wall: now() });
    // Poles one by one: a line cut short still hangs on the network.
    let repeats = 0;
    // The row before its belts: a call stopped in a link leaves a row the next call knows, also without the memory.
    const belts = all.length - 1 - place.links.length;
    for (const step of [...place.line.map((p) => [p]), all.slice(place.line.length, belts), all.slice(belts, -1), all.slice(-1)].filter((x) => x.length)) {
      const placedBefore = { ...b.placed }, alreadyBefore = b.already;
      await buildParts(h, step, { deadline, now, signal, into: b });
      // On a loaded machine the game loses some clicks (measured: up to half of them in a bad minute, none in a good one). What was only
      // not placed, with nothing named in the way, is tried once more; the parts that stand are skipped.
      while (b.stop?.why === 'failed' && !b.belts_broken && !signal?.aborted && b.failed.length > 0 && b.failed.every((x) => LOST_CLICK.test(x.reason)) && repeats < MAX_REPEATS) {
        repeats++;
        const again = await buildParts(h, step, { deadline, now, signal });
        const before = count(b.placed) - count(placedBefore);
        for (const [k, n] of Object.entries(again.placed)) b.placed[k] = (b.placed[k] ?? 0) + n;
        b.already = alreadyBefore + Math.max(0, again.already - before);
        b.failed = again.failed; b.stop = again.stop;
        if (again.belts_repaired) (b.belts_repaired ??= []).push(...again.belts_repaired);
        if (again.belts_broken) b.belts_broken = again.belts_broken;
      }
      // Not through fail(): a stopped call is ok, and no call is while a standing belt is broken.
      if (b.belts_broken) return { ok: false, reason: brokenSaid(b.belts_broken), ...done() };
      if (b.stop?.interrupted) return stopped(b.stop.interrupted);
      if (b.stop?.why === 'failed') return fail(b.stop.reason + '. When that is solved, ' + AGAIN);
      if (b.stop) return { ok: false, reason: (b.already + count(b.placed)) + ' parts stand, the row is not all built: ' + b.stop.reason + ' (' + AGAIN + ')', next: AGAIN, ...done() };
      sum.built.push(...step);
    }

    // ----- 4. does it run -----
    standsAll = true;
    if (signal?.aborted) return stopped(stopReason(signal)!);
    if ((deadline - now()) / 1000 < 20) return { ok: true, next: 'everything stands, no time left to see it run: call build_assemblers again with the same arguments, it only looks', ...done() };
    const seen = await watch(l, place, inOrder(place.order), place.order.map((i) => sources[i]), start);
    if (seen === 'stopped' || signal?.aborted) return stopped(stopReason(signal)!);
    sum.flow = seen;
    return { ok: true, ...(seen.broken ? { next: 'the row stands but does not run: ' + seen.broken } : {}), ...done() };
  };

  /** The nearest start whose row, belts and poles all lie on ground nobody else holds. */
  const unclaimed = async (survey: RowSurvey, poles: Pos[], spec: Omit<RowSpec, 'swap'>, start: Pos, sources: Source[], claim: ClaimGround): Promise<Pos | undefined> => {
    const moves: Pos[] = [], body = layoutRow({ ...spec, swap: false }).entries;
    for (let x = -MAX_MOVE; x <= MAX_MOVE; x++) for (let y = -MAX_MOVE; y <= MAX_MOVE; y++) if (x || y) moves.push({ x, y });
    let tries = 0; // of placeRow: each takes a good part of a second when the row does not fit
    for (const v of moves.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))) {
      await new Promise<void>((r) => setImmediate(r)); // a stop can only arrive between candidates
      if (signal?.aborted || now() >= deadline) break;
      const s = plus(start, v);
      if (!(await claim(rectOfParts(body.map((e) => ({ ...e, ...plus(e, s) }))), true)).ok) continue;
      const r = placeRow(survey, spec, s, sources, poles);
      if (r.ok) {
        const own = placed(layoutRow({ ...spec, swap: r.place.swap }), s);
        if ((await claim(rectOfParts([...own, ...r.place.links, ...r.place.line]), true)).ok) return s;
      }
      if (++tries >= CLAIM_TRIES) break;
    }
    return undefined;
  };

  /** Looks at the first and the last machine and at the end of the products' way, waiting for things to arrive; names the first broken link. */
  const watch = async (l: RowLayout, place: RowPlace, f: RecipeFacts, sources: Source[], start: Pos): Promise<RowFlow | 'stopped'> => {
    const abs = (p: Pos) => plus(p, start), t1 = now(), product = f.products[0].name, names = f.ingredients.map((i) => i.name);
    const own = new Set(allTiles(place, l, start).map(at));
    const flow: RowFlow = { running: false, output: false, seconds: 0 };
    const end = (broken?: string): RowFlow => ({ ...flow, running: !broken, ...(broken ? { broken } : {}), seconds: Math.round((now() - t1) / 100) / 10 });
    /** Walks to where p is well on the screen, unless it is already. */
    const goTo = async (p: Pos) => {
      const me = (await h.self()).position;
      if (Math.abs(p.x - me.x) <= 8 && Math.abs(p.y - me.y) <= 5) return;
      const spots: Pos[] = [];
      for (let dx = -7; dx <= 7; dx++) for (let dy = -4; dy <= 4; dy++) { const s = plus(centre(p), { x: dx, y: dy }); if (!own.has(at(tileOf(s)))) spots.push(s); }
      for (const s of spots.sort((x, y) => dist(x, me) - dist(y, me)).filter((_, k) => k % 7 === 0).slice(0, 3)) if ((await h.walkTo(s, 0.6, 20000)).ok) return; // a tree or a wall: another spot
    };
    const hover = async (name: string, p: Pos): Promise<Hovered | null> => { await goTo(p); const r = await h.looks.at({ name, position: p }, { refresh: true }); return r.ok ? r.value : null; };
    /** Asks until yes, at most this long; a stop ends it. */
    const until = async (seconds: number, ask: () => Promise<boolean>): Promise<boolean | 'stopped'> => {
      for (const last = Math.min(now() + seconds * 1000, deadline - 10_000);;) {
        if (await ask()) return true;
        if (signal?.aborted) return 'stopped';
        if (now() >= last) return false;
        await Promise.race([sleep(1500), ...(signal ? [rest(1500, signal)] : [])]);
      }
    };
    const lanes = async (p: Pos) => { await goTo(p); return (await lanesAt(h, [p]))[0]; };
    const dark = (v: Hovered | null) => v?.status === 'no_power' || v?.electric?.connected === false;
    const DARK = 'has no power: check the poles that lead to it, the boiler and the steam engine';
    const buried = new Set(place.links.filter((e) => e.underground).map((e) => at(e)));

    /** Why an ingredient does not reach a machine: its way from the source on, link by link. */
    const trace = async (item: string, m: MachineSpot): Promise<string> => {
      let k = names.indexOf(item);
      // The belts may bring the ingredients the other way round than they were named: each has its place in the row, so that is no fault.
      const carries = async (s: Source) => { if (s === 'chest') return false; const on = await lanes(s.position); return [...on.left, ...on.right].includes(item); };
      if (sources[k] !== 'chest' && !(await carries(sources[k]))) for (const [i, s] of sources.entries()) if (i !== k && await carries(s)) { k = i; break; }
      const third = k === 2;
      const feed = l.feeds[k], source = sources[k], belt = third ? l.second : l.input, hand = abs(third ? m.inputs.at(-1)! : m.inputs[0]);
      const atMachine = third ? step(hand, dirAcross(l, m), 2) : step(hand, dirAcross(l, m)); // the belt tile the inserter takes from
      const chain: { what: string; position: Pos }[] = [];
      if ('chest' in feed) {
        const chest = abs(feed.chest), v = await hover(CHEST, chest);
        if (v && !(v.contents ?? []).some((i) => i.name === item)) return 'the chest at ' + at(chest) + ' has no ' + item + ': put some in it';
        const a = await hover(HAND, abs(feed.inserter));
        if (dark(a)) return 'the inserter at ' + at(abs(feed.inserter)) + ' ' + DARK;
      } else {
        chain.push({ what: 'the end of its belt', position: (source as BeltEnd).position });
        chain.push({ what: 'the last belt before the row', position: abs(feed.belt.position) });
      }
      chain.push({ what: 'the start of the input belt', position: abs(belt[0]) }, { what: 'the input belt at the machine', position: atMachine });
      let before: (typeof chain)[number] | null = null;
      for (const link of chain.filter((x) => !buried.has(at(x.position)))) {
        const on = await lanes(link.position), seen = [...on.left, ...on.right], alien = seen.find((n) => !names.includes(n));
        if (alien) return 'wrong item: ' + alien + ' lies on ' + link.what + ' (' + at(link.position) + '), take it off the belt and find where it comes from';
        const full = names.find((n) => n !== item && on.left.length > 0 && on.right.length > 0 && seen.every((x) => x === n));
        if (!seen.includes(item)) return full ? 'both lanes at ' + link.what + ' (' + at(link.position) + ') carry ' + full + ', so ' + item + ' has no lane'
          : before ? item + ' stops between ' + before.what + ' (' + at(before.position) + ') and ' + link.what + ' (' + at(link.position) + ')' : 'no ' + item + ' at ' + link.what + ' (' + at(link.position) + ')';
        before = link;
      }
      const v = await hover(third ? LONG : HAND, hand);
      return item + ' is there, but the inserter at ' + at(hand) + ' ' + (!v ? 'was not seen' : dark(v) ? DARK : 'shows ' + v.status);
    };

    const spots = l.machines.length > 1 ? [['first', l.machines[0], ROW_WAITS.first], ['last', l.machines.at(-1)!, ROW_WAITS.last]] as const : [['first', l.machines[0], ROW_WAITS.first]] as const;
    let empty = false; // a chest nobody has filled yet: no use waiting for the machines
    for (const x of l.feeds) if ('chest' in x && !((await hover(CHEST, abs(x.chest)))?.contents ?? []).length) empty = true;
    for (const [which, m, wait] of spots) {
      const p = abs(m.position), from = now();
      let v: Hovered | null = null;
      const good = await until(empty ? 0 : wait, async () => {
        v = await hover(o.machine, p);
        if (v?.status) flow[which] = v.status;
        return v?.status === 'working' || v?.status === 'full_output' || (dark(v) && now() - from > 4000);
      });
      if (good === 'stopped') return 'stopped';
      const seen = v as Hovered | null, name = which + ' machine at ' + at(p);
      if (!seen) return end('the ' + name + ' could not be looked at');
      if (seen.status === 'working') continue;
      if (dark(seen)) return end('no power: the ' + name + ' ' + DARK);
      if (seen.status === 'no_recipe') return end('no recipe: the ' + name + ' makes nothing yet, ' + AGAIN);
      if (seen.status === 'full_output') return end('full output: the ' + name + ' is full of ' + product + ', ' + (l.end ? 'the output belt ends at ' + at(abs(l.end.position)) + ' running ' + l.end.direction + (l.labs.length ? ' and the labs take no more: start a research' : ': lead it on with route_belt from the next tile') : 'its chest is full: take some out'));
      const has = (i: Amount) => (seen.contents ?? []).find((x) => x.name === i.name)?.count ?? 0;
      const lacks = f.ingredients.find((i) => has(i) < i.amount) ?? f.ingredients[0];
      return end('no ingredients: the ' + name + ' has no ' + lacks.name + ': ' + await trace(lacks.name, m));
    }
    if (l.labs.length) {
      flow.labs = [];
      for (const x of l.labs.length > 1 ? [l.labs[0], l.labs.at(-1)!] : [l.labs[0]]) {
        const v = await hover(LAB, abs(x.position));
        flow.labs.push(v?.status ?? 'not seen');
        if (dark(v)) return end('no power: the lab at ' + at(abs(x.position)) + ' ' + DARK);
      }
    }
    if (!l.end) { // a chest at every output inserter
      const got = await until(ROW_WAITS.output, async () => ((await hover(CHEST, abs(l.chests[0])))?.contents ?? []).some((i) => i.name === product));
      if (got === 'stopped') return 'stopped';
      flow.output = got;
      return end();
    }
    const last = abs(l.end.position), got = await until(ROW_WAITS.output, async () => { const on = await lanes(last); return [...on.left, ...on.right].includes(product); });
    if (got === 'stopped') return 'stopped';
    flow.output = got; // slow recipes take longer than the wait: machines that work are proof enough
    return end();
  };

  let r: RowResult;
  try { r = await run(); } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    r = e instanceof Cancelled ? stopped(stopReason(signal) ?? e.why) : fail(/no character|character is nil|nil value/i.test(m) ? 'no character' : 'error: ' + m);
  }
  try { await h.releaseAll(); } catch (e) { r = fail('could not release the keys: ' + (e as Error).message); }
  return r;
}

/** The side of an input inserter its belt is on. */
const dirAcross = (l: RowLayout, m: MachineSpot): Dir => l.entries.find((e) => same(e, m.inputs[0]))!.direction!;
const allTiles = (place: RowPlace, l: RowLayout, start: Pos): Pos[] => [...placed(l, start), ...place.links, ...place.line].flatMap(tilesOf);
