// Routine coal_feed (plain code, no model): a boiler that needs no hand again. Burner drills on a coal patch, a belt that finds its way
// (belt-route.ts) and a burner inserter at every boiler of the row. The drills keep themselves going: each drops on a short side belt, and
// a burner inserter just behind it takes coal from the main belt back into the drill, so every drill feeds itself first and none depends
// on another. Everything burns the coal it carries, so a blackout cannot stop it. planFeed is the pure part; buildCoalFeed looks,
// builds with buildPlan, gives each drill its first coal, then looks whether coal arrives and names the broken link if not.
// Pre: the parts in the bag. Post (ok, no next): coal lies in front of every fed boiler, and each holds fuel (seen once, at the end).
import { Cancelled, rest, runningSignal, STOP_WORDS, stopReason, type StopReason } from '../cancel.ts';
import type { Player } from '../player.ts';
import { viewRect, type Looks } from '../looks.ts';
import { CHARTED, query, type Pos } from '../senses.ts';
import { centre, dirOf, DIRS, opposite, tileOf, turn, vec, type Dir } from '../build.ts';
import type { PlanEntry, Problem } from './build-plan.ts';
import { BELT, BELTS, billOf, boxAround, buildParts, cellAt, copyGround, lacking, lookGround, mark, MARGINS, NATURAL, routeBelt, said, showBox, standing, TAKEN,
  type Built, type Ground, type RouteHands } from './belt-route.ts';
import { coalPatches } from './refuel.ts';

export const COAL_FEED = { name: 'coal_feed', version: 3 } as const;
export const DRILL = 'burner-mining-drill', ARM = 'burner-inserter';
export const FEED_MAX_SECONDS = 360;
export const MIN_DRILLS = 2, MAX_DRILLS = 8;
/** Boilers one feed serves. */
export const MAX_BOILERS = 4;
/** A boiler at full load burns 27 coal a minute (1.8 MW, 4 MJ a coal); a burner drill digs 15 and burns 2.25 of them. */
const BOILER_COAL = 27, DRILL_COAL = 12.5;
export const drillsFor = (boilers: number): number => Math.min(MAX_DRILLS, Math.max(MIN_DRILLS, Math.ceil((BOILER_COAL * boilers) / DRILL_COAL)));
/** The first coal by hand, for the drills only: a drill runs 80 s on it, its inserter brings the next long before. A newly placed burner inserter starts by itself on the first coal in its reach; one that ran completely dry does not (both seen on 2.1.25). */
const FIRST_COAL = 3;
/** For every empty burner inserter of a feed seen dry: 4 MJ, it moves coal far longer than the next coal takes to arrive. */
const ARM_COAL = 1;
/** Tiles round the middle of the patch where drills are looked for. */
const PATCH_HALF = 28;
/** Farthest patch taken without being named (tiles). */
const PATCH_FAR = 250;

// ---------- the plan ----------

export type Boiler = { position: Pos; direction: Dir };
export type Slot = { boiler: Pos; arm: PlanEntry; belt: Pos };
export type FeedPlan = {
  /** Drills with their side belts, inserters and the main belt along them. */ row: PlanEntry[];
  /** The belt from the drills to the last boiler, in the order items travel. */ line: PlanEntry[];
  /** One inserter a boiler. */ arms: PlanEntry[];
  slots: Slot[]; drills: number; length: number; turns: number; undergrounds: number;
};
/** Coal and other ore on a rectangle of tiles: 0 none, 1 coal, 2 something else. */
export type Ore = Ground;

const entry = (name: string, t: Pos, direction: Dir): PlanEntry => ({ name, ...centre(t), direction });

/**
 * A row of n drills to the right of a main belt that starts at tile `at` and runs along `flow`. Seen with the belt running east:
 *
 *     > > > > > >    main belt
 *     ^ i ^ i ^ i    the drill's side belt, then its inserter (it takes from the main belt, one tile after its own coal joined)
 *     D D D D D D    drills, two by two, facing the belt; they drop on their left front tile
 *     D D D D D D
 */
export function drillRow(at: Pos, flow: Dir, n: number): { pieces: PlanEntry[]; ore: Pos[]; tiles: Pos[]; exit: Pos } {
  const f = vec(flow), r = vec(turn(flow, 1)), toBelt = turn(flow, 3);
  const T = (u: number, v: number): Pos => ({ x: at.x + u * f.x + v * r.x, y: at.y + u * f.y + v * r.y });
  const pieces: PlanEntry[] = [], ore: Pos[] = [], tiles: Pos[] = [];
  for (let u = 0; u < 2 * n; u++) { pieces.push(entry(BELT, T(u, 0), flow)); tiles.push(T(u, 0), T(u, 1)); ore.push(T(u, 2), T(u, 3)); }
  for (let k = 0; k < n; k++) {
    const a = centre(T(2 * k, 2)), b = centre(T(2 * k + 1, 3));
    pieces.push({ name: DRILL, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, direction: toBelt }, entry(BELT, T(2 * k, 1), toBelt), entry(ARM, T(2 * k + 1, 1), toBelt)); // an inserter faces the side it takes from
  }
  return { pieces, ore, tiles: [...tiles, ...ore], exit: T(2 * n, 0) };
}

/** Where an inserter and the belt before it fit at a boiler's back (the side away from the steam): the middle first. A boiler is 3 wide and 2 deep. */
export function slotsAt(b: Boiler): Slot[] {
  const back = opposite(b.direction), k = vec(back), s = vec(turn(b.direction, 1));
  return [0, -1, 1].map((o) => {
    const at = (d: number): Pos => tileOf({ x: b.position.x + k.x * d + s.x * o, y: b.position.y + k.y * d + s.y * o });
    return { boiler: b.position, arm: entry(ARM, at(1.5), back), belt: at(2.5) };
  });
}

/** The boilers one straight belt can feed, the named one among them, in order along the row; the rest of the row is left out where the belt cannot pass. */
export function boilerRun(named: Boiler, others: Boiler[], g: Ground): Slot[] {
  const free = (t: Pos) => !(cellAt(g, t) & TAKEN);
  const pick = (b: Boiler) => slotsAt(b).find((s) => free(tileOf(s.arm)) && free(s.belt));
  const first = pick(named);
  if (!first) return [];
  const s = vec(turn(named.direction, 1)), along = (p: Pos) => p.x * s.x + p.y * s.y, across = (p: Pos) => p.x * s.y + p.y * s.x;
  const row = others.filter((b) => b.direction === named.direction && Math.abs(across(b.position) - across(named.position)) < 0.1 && Math.abs(along(b.position) - along(named.position)) > 0.5);
  const run = [first];
  for (const way of [1, -1]) {
    let last = first;
    for (const b of row.filter((x) => (along(x.position) - along(named.position)) * way > 0).sort((a, c) => (along(a.position) - along(c.position)) * way)) {
      const next = pick(b);
      const gap = next ? Math.abs(along(next.belt) - along(last.belt)) : Infinity;
      if (!next || gap > 12 || run.length >= MAX_BOILERS) break;
      if (!between(last.belt, next.belt).every(free)) break;
      if (way > 0) run.push(next); else run.unshift(next);
      last = next;
    }
  }
  return run;
}
/** The tiles from a to b on one line, both included. */
function between(a: Pos, b: Pos): Pos[] {
  const n = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)), dx = Math.sign(b.x - a.x), dy = Math.sign(b.y - a.y);
  return Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + i * dx, y: a.y + i * dy }));
}

/** How deep inside the coal each tile lies: 0 not coal, 1 at the edge, and so on. The middle of a patch is the rich part (amounts are not on the map). */
export function depths(o: Ore): Uint8Array {
  const { w, h, cells } = o, d = new Uint8Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = cells[i] === 1 ? 255 : 0;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : d[y * w + x]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[y * w + x]) d[y * w + x] = Math.min(d[y * w + x], 1 + Math.min(at(x - 1, y), at(x, y - 1), at(x - 1, y - 1), at(x + 1, y - 1)));
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) if (d[y * w + x]) d[y * w + x] = Math.min(d[y * w + x], 1 + Math.min(at(x + 1, y), at(x, y + 1), at(x + 1, y + 1), at(x - 1, y + 1)));
  return d;
}

const DEEP = 5; // deeper than this is not better
const DEPTH_WORTH = 6; // tiles of belt one step deeper into the coal is worth
const ROW_TREES = 6; // trees a row may cost; buildPlan clears ten in one call

/** The whole feed: the best place for n drills, the way to the boilers and the inserters there. Pure. */
export function planFeed(o: { ore: Ore; ground: Ground; run: Slot[]; drills: number; underground: number }): { ok: true; plan: FeedPlan } | { ok: false; reason: string } {
  const { ore, ground } = o, deep = depths(ore);
  if (!o.run.length) return { ok: false, reason: 'no free tile for an inserter with a belt behind it at the back of the boiler' };
  const depth = (t: Pos) => { const x = t.x - ore.x, y = t.y - ore.y; return x < 0 || y < 0 || x >= ore.w || y >= ore.h ? 0 : deep[y * ore.w + x]; };
  const ends = o.run.length > 1 ? [o.run, [...o.run].reverse()] : [o.run];
  const reserved = new Set(o.run.flatMap((s) => [tileOf(s.arm), s.belt]).concat(between(o.run[0].belt, o.run[o.run.length - 1].belt)).map((t) => `${t.x},${t.y}`));
  type Cand = { row: ReturnType<typeof drillRow>; flow: Dir; at: Pos; score: number };
  const best: Cand[] = [];
  for (const flow of DIRS) {
    const list: Cand[] = [];
    for (let y = ore.y - 3; y < ore.y + ore.h + 3; y++) for (let x = ore.x - 3; x < ore.x + ore.w + 3; x++) {
      const first = vec(turn(flow, 1));
      if (!depth({ x: x + 2 * first.x, y: y + 2 * first.y })) continue; // quick no: nothing under the first drill
      const row = drillRow({ x, y }, flow, o.drills);
      const d = Math.min(...row.ore.map(depth));
      if (d < 1) continue;
      const cells = [...row.tiles, row.exit].map((t) => cellAt(ground, t));
      if (cells.some((c) => c & TAKEN) || row.tiles.some((t) => reserved.has(`${t.x},${t.y}`))) continue;
      const trees = cells.filter((c) => c & NATURAL).length;
      if (trees > ROW_TREES) continue;
      const way = Math.min(...ends.map((e) => Math.abs(row.exit.x - e[0].belt.x) + Math.abs(row.exit.y - e[0].belt.y)));
      list.push({ row, flow, at: { x, y }, score: Math.min(d, DEEP) * DEPTH_WORTH - way - 4 * trees });
    }
    list.sort((a, b) => b.score - a.score);
    for (const c of list) { // two places a direction, not next to each other
      const same = best.filter((b) => b.flow === flow);
      if (same.length >= 2) break;
      if (same.every((b) => Math.abs(b.at.x - c.at.x) + Math.abs(b.at.y - c.at.y) >= 5)) best.push(c);
    }
  }
  if (!best.length) return { ok: false, reason: `no free place for ${o.drills} burner drills in a row on that coal` };
  let out: { plan: FeedPlan; worth: number } | undefined, why = '';
  for (const c of best) for (const run of ends) {
    const g = copyGround(ground), first = run[0].belt, last = run[run.length - 1].belt;
    for (const t of c.row.tiles) mark(g, t, TAKEN);
    const stretch = between(first, last);
    for (const s of run) mark(g, tileOf(s.arm), TAKEN);
    for (const t of stretch.slice(1)) mark(g, t, TAKEN);
    const end = run.length > 1 ? DIRS.find((d) => vec(d).x === Math.sign(last.x - first.x) && vec(d).y === Math.sign(last.y - first.y)) : undefined;
    if (end) {
      const past = { x: last.x + vec(end).x, y: last.y + vec(end).y };
      if (cellAt(ground, past) & BELTS) { why = `the end of the line would feed the standing belt at ${past.x},${past.y}`; continue; }
      mark(g, past, TAKEN); // a belt there would be fed by the end of the line
    }
    const r = routeBelt(c.row.exit, first, g, { underground: o.underground, arrive: c.flow, ...(end ? { endDirection: end } : {}) });
    if (!r.ok) { why = r.reason; continue; }
    const worth = Math.min(...c.row.ore.map(depth), DEEP) * DEPTH_WORTH - r.cost;
    if (out && out.worth >= worth) continue;
    out = { worth, plan: {
      row: c.row.pieces, line: [...r.entities, ...stretch.slice(1).map((t) => entry(BELT, t, end!))], arms: run.map((s) => s.arm), slots: run,
      drills: o.drills, length: r.length + stretch.length - 1, turns: r.turns, undergrounds: r.undergrounds,
    } };
  }
  return out ? { ok: true, plan: out.plan } : { ok: false, reason: why };
}

// ---------- the looks ----------

export type FeedHands = RouteHands & Pick<Player, 'nearby' | 'insertInto'> & { looks: Pick<Looks, 'map' | 'setRecipe' | 'memory' | 'at' | 'changed'> };

// One digit a tile: 1 coal, 2 another ore. The map shows both.
const ORE = `local P = game.get_player(A.player)
${CHARTED}local c = {}
for i = 1, A.w * A.h do c[i] = '0' end
for _, e in ipairs(P.surface.find_entities_filtered{area = {{A.x, A.y}, {A.x + A.w, A.y + A.h}}, type = 'resource'}) do
  local x, y = math.floor(e.position.x) - A.x, math.floor(e.position.y) - A.y
  if x >= 0 and y >= 0 and x < A.w and y < A.h and charted(e.position.x, e.position.y) then c[y * A.w + x + 1] = e.name == 'coal' and '1' or '2' end
end
return helpers.table_to_json{table.concat(c)}`;
export async function lookOre(h: FeedHands, middle: Pos, shown: Ground): Promise<Ore> {
  const m = tileOf(middle), x = Math.max(shown.x, m.x - PATCH_HALF), y = Math.max(shown.y, m.y - PATCH_HALF);
  const w = Math.min(shown.x + shown.w, m.x + PATCH_HALF) - x, hh = Math.min(shown.y + shown.h, m.y + PATCH_HALF) - y;
  if (w < 1 || hh < 1) return { x, y, w: 0, h: 0, cells: new Uint8Array() };
  const [s]: [string] = await query(h.bridge, ORE, { player: h.name, x, y, w, h: hh });
  return { x, y, w, h: hh, cells: Uint8Array.from(s, Number) };
}

/** What lies on a belt tile, as the screen shows it: the caller asks only for tiles on the screen. */
export type BeltSeen = { at: Pos; stands: boolean; coal: number; other?: string };
export const ON_BELT = `local P = game.get_player(A.player)
${CHARTED}local out = {}
for i, c in ipairs(A.list) do
  local e = P.surface.find_entities_filtered{name = c.name, position = {c.x, c.y}, radius = 0.3}[1]
  local o = {stands = false, coal = 0}
  if e and shown(e) then
    o.stands = e.direction == c.direction
    for l = 1, 2 do
      local t = e.get_transport_line(l)
      o.coal = o.coal + t.get_item_count('coal')
      for _, it in ipairs(t.get_contents()) do if it.name ~= 'coal' then o.other = it.name end end
    end
  end
  out[i] = o
end
return helpers.table_to_json(out)`;
async function onScreenBelts(h: FeedHands, list: PlanEntry[]): Promise<Map<PlanEntry, BeltSeen>> {
  const v = viewRect(h as unknown as Player, await h.view());
  const seen = list.filter((e) => e.x > v.left_top.x && e.x < v.right_bottom.x && e.y > v.left_top.y && e.y < v.right_bottom.y);
  if (!seen.length) return new Map();
  const r: Omit<BeltSeen, 'at'>[] = await query(h.bridge, ON_BELT, { player: h.name, list: seen.map((e) => ({ name: e.name, x: e.x, y: e.y, direction: DIRS.indexOf(e.direction!) * 4 })) });
  return new Map(seen.map((e, i) => [e, { at: { x: e.x, y: e.y }, ...r[i] }]));
}

const spot = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
/** The first broken link from the drills to the boiler, in the order the coal travels; null when none was seen. */
export function brokenLink(o: { drills: { at: Pos; status?: string }[]; belt: BeltSeen[]; arms: { at: Pos; status?: string; boiler: Pos; fuel: number }[] }): string | null {
  const gap = o.belt.find((b) => !b.stands);
  if (gap) return `the belt at ${spot(gap.at)} is missing or faces the wrong way`;
  const foreign = o.belt.find((b) => b.other);
  if (foreign) return `${foreign.other} lies on the belt at ${spot(foreign.at)}: something else feeds into it`;
  if (o.drills.length && o.drills.every((d) => /no_fuel|no_minable/.test(d.status ?? ''))) return `no drill works: ${o.drills.map((d) => `${d.status} at ${spot(d.at)}`).join(', ')}`;
  const lastCoal = o.belt.findLastIndex((b) => b.coal > 0);
  if (o.belt.length && lastCoal < 0) return 'no coal on the belt yet';
  if (lastCoal >= 0 && lastCoal < o.belt.length - 1) return `the coal has come as far as ${spot(o.belt[lastCoal].at)}, ${o.belt.length - 1 - lastCoal} belts before the last boiler`;
  const arm = o.arms.find((a) => /no_fuel/.test(a.status ?? ''));
  if (arm) return `the inserter at ${spot(arm.at)} has no fuel`;
  const dry = o.arms.find((a) => a.fuel < 1);
  return dry ? `the boiler at ${spot(dry.boiler)} holds no coal although coal lies before its inserter at ${spot(dry.at)}` : null;
}

// ---------- building it ----------

export type FeedOptions = {
  boiler: Pos;
  /** A point on the coal to use. Default: the nearest known patch. */
  patch?: Pos;
  /** Default: enough for the boilers at full load, or as many as the bag holds (2 at least). */
  drills?: number;
  dryRun?: boolean;
  maxSeconds?: number;
  /** Aborted (rig/src/cancel.ts): the call ends within a moment as ok with what stands so far and interrupted: the reason. Default: the signal of the call it runs in. */
  signal?: AbortSignal;
  now?: () => number;
};
type FeedSummary = { drills?: number; boilers?: Pos[]; coalAt?: Pos; beltTiles?: number; undergrounds?: number; needs?: Record<string, number>; missing?: Record<string, number>;
  placed: Record<string, number>; already: number; cleared: Record<string, number>; failed: Problem[]; fuelled?: Record<string, number>; broken?: string; seconds: number };
export type FeedResult = ({ ok: true; interrupted?: StopReason; next?: string } & FeedSummary) | ({ ok: false; reason: string } & FeedSummary);
/** What is remembered of a feed: its plan, whether its drills have had their first coal, and whether it was seen out of fuel (its inserters then need coal too). */
type Known = { plan: FeedPlan; started: boolean; dry?: boolean };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
/** The time of the call is up. */
class TimeUp extends Error {}
class Fail extends Error {}

export async function buildCoalFeed(h: FeedHands, o: FeedOptions): Promise<FeedResult> {
  const now = o.now ?? Date.now, t0 = now(), deadline = t0 + (o.maxSeconds ?? FEED_MAX_SECONDS) * 1000;
  const signal = o.signal ?? runningSignal();
  const stopped = () => { const why = stopReason(signal); if (why) throw new Cancelled(why); };
  const b: Built = { placed: {}, already: 0, turned: 0, failed: [], cleared: {}, stop: null };
  const fuelled: Record<string, number> = {};
  let known: Known | undefined, needs: Record<string, number> | undefined, missing: Record<string, number> = {}, broken: string | undefined;
  const summary = (): FeedSummary => {
    const p = known?.plan;
    return {
      ...(p ? { drills: p.drills, boilers: p.slots.map((s) => s.boiler), coalAt: (({ x, y }) => ({ x, y }))(p.row.find((e) => e.name === DRILL)!), beltTiles: p.length, undergrounds: p.undergrounds } : {}), ...(needs ? { needs } : {}), ...(Object.keys(missing).length ? { missing } : {}),
      placed: b.placed, already: b.already, cleared: b.cleared, failed: b.failed, ...(Object.keys(fuelled).length ? { fuelled } : {}), ...(broken ? { broken } : {}), seconds: Math.round((now() - t0) / 100) / 10,
    };
  };
  const pause = () => { // between two steps
    stopped();
    if (now() > deadline) throw new TimeUp();
  };
  const must = <T extends { ok: true }>(r: T | { ok: false; reason: string }): T => { if (!r.ok) throw new Fail((r as { reason: string }).reason); return r as T; };
  const build = async (list: PlanEntry[]) => {
    await buildParts(h, list, { deadline, now, signal, into: b });
    stopped(); // what looks like a failure is the stop
    if (b.stop?.why === 'failed') throw new Fail(b.stop.reason);
    if (b.stop) throw new TimeUp();
  };
  /** Walks until a thing is well on the screen and in reach. A far one is walked to along the belt: that way is known to go round water and walls. */
  const near = async (p: Pos) => {
    const me = (await h.self()).position, way = known ? [...known.plan.row.filter((e) => e.name === BELT), ...known.plan.line] : [];
    if (way.length && dist(me, p) > 20) {
      const closest = (q: Pos) => way.reduce((b, e, i) => (dist(e, q) < dist(way[b], q) ? i : b), 0);
      const from = closest(me), to = closest(p), step = Math.sign(to - from) * 10;
      for (let i = from; step && (to - i) * step > 0; i += step) { stopped(); await h.walkTo(way[i], 3, 15000); } // a leg that ends short is made good by the next
    }
    if (dist((await h.self()).position, p) > 5) { const w = await h.walkTo(p, 4, 30000); if (!w.ok && dist((await h.self()).position, p) > 7) throw new Fail(`could not walk to ${spot(p)}: ${w.reason}`); }
  };
  const seen = async (name: string, position: Pos) => { await near(position); return h.looks.at({ name, position }, { refresh: true }); };
  /** A little coal by hand into every drill or inserter of the list that holds none. */
  const firstCoal = async (list: PlanEntry[], count: number) => {
    for (const e of list) {
      pause();
      const l = await seen(e.name, e);
      if (l.ok && (l.value.fuel ?? []).some((f) => f.count > 0)) continue;
      const r = await h.insertInto({ name: e.name, position: { x: e.x, y: e.y } }, 'coal', count);
      h.looks.changed('inventory');
      if (!r.ok) throw new Fail(`no coal went into the ${e.name} at ${spot(e)}: ${r.reason}`);
      fuelled[e.name] = (fuelled[e.name] ?? 0) + r.moved;
    }
  };

  try {
    if (![o.boiler.x, o.boiler.y].every(Number.isFinite)) throw new Fail('the boiler needs a finite position');
    if (o.drills !== undefined && !(Number.isInteger(o.drills) && o.drills >= MIN_DRILLS && o.drills <= MAX_DRILLS)) throw new Fail(`drills must be ${MIN_DRILLS} to ${MAX_DRILLS}`);
    must(await h.closeGui());
    const me = await h.self();
    if (!me.reach) throw new Fail('no character');

    // ----- 1. the boiler, and what is known of its feed -----
    must(await showBox(h, boxAround([o.boiler], 14)));
    const all: Boiler[] = (await h.nearby(14, { center: o.boiler, names: ['boiler'], limit: 20 })).flatMap((e) => { const d = dirOf(e.direction); return d ? [{ position: e.position, direction: d }] : []; });
    const named = all.filter((e) => dist(e.position, o.boiler) <= 3).sort((p, q) => dist(p.position, o.boiler) - dist(q.position, o.boiler))[0];
    if (!named) throw new Fail(`no boiler at ${spot(o.boiler)}`);
    const key = `${named.position.x},${named.position.y}`;
    const pieces = (p: FeedPlan) => [...p.row, ...p.line, ...p.arms];
    let stands: boolean[] = [];
    const old = h.looks.memory.recall<Known>('coal_feed', key, { tick: 0, wall: 0 })?.value;
    if (old) {
      must(await showBox(h, boxAround(pieces(old.plan), 2)));
      stands = await standing(h, pieces(old.plan));
      if (stands.some(Boolean)) known = old;
    }

    // ----- 2. plan it -----
    if (!known) {
      let patch = o.patch;
      const clock = { tick: me.tick, wall: now() };
      if (!patch) patch = coalPatches(h.looks.memory, clock, named.position)[0];
      for (const half of patch ? [] : [100, 200]) { // the map round the boiler, wider when no coal shows
        const m = await h.looks.map(boxAround([named.position], half), { refresh: true });
        if (!m.ok) throw new Fail(m.reason);
        patch = m.value.patches.filter((p) => p.resource === 'coal').map((p) => p.centroid).sort((p, q) => dist(p, named.position) - dist(q, named.position))[0];
        if (patch) break;
      }
      if (!patch) throw new Fail('no coal patch on the map near the boiler: explore first, or name one');
      if (dist(patch, named.position) > PATCH_FAR) throw new Fail(`the nearest known coal at ${spot(patch)} is ${Math.round(dist(patch, named.position))} tiles from the boiler, more than ${PATCH_FAR}`);
      const bagged = me.inventory.filter((i) => i.name === DRILL).reduce((n, i) => n + i.count, 0);
      let why = '';
      for (const grow of MARGINS) {
        const area = boxAround([...boxAround2(patch, PATCH_HALF), named.position], grow);
        const g = must(await lookGround(h, area));
        const ore = await lookOre(h, patch, g.ground);
        if (!ore.cells.includes(1)) throw new Fail(`no coal on the map within ${PATCH_HALF} tiles of ${spot(patch)}`);
        const run = boilerRun(named, all, g.ground);
        const full = drillsFor(run.length);
        const wish = o.drills ?? Math.min(full, Math.max(MIN_DRILLS, bagged || full));
        for (let n = wish; n >= (o.drills ?? MIN_DRILLS) && !known; n--) {
          const r = planFeed({ ore, ground: g.ground, run, drills: n, underground: 4 });
          if (r.ok) known = { plan: r.plan, started: false }; else why = r.reason;
        }
        if (known) break;
      }
      if (!known) throw new Fail(why);
      stands = [];
    }
    const feed = known, plan = feed.plan;
    const drills = plan.row.filter((e) => e.name === DRILL);
    const inserters = [...plan.row.filter((e) => e.name === ARM), ...plan.arms];
    const coal = feed.started ? 0 : FIRST_COAL * drills.length + (feed.dry ? ARM_COAL * inserters.length : 0);
    needs = { ...billOf(pieces(plan)), ...(coal ? { coal } : {}) };
    missing = await lacking(h, { ...billOf(pieces(plan).filter((_, i) => !stands[i])), ...(coal ? { coal } : {}) });
    if (o.dryRun) return { ok: true, ...summary() };
    if (Object.keys(missing).length) throw new Fail(`not started: the bag is short of ${said(missing)}`);
    const save = async () => h.looks.memory.remember('coal_feed', key, feed, { tick: (await h.self()).tick, wall: now() });
    await save();

    // ----- 3. the drills, the belt, the inserters -----
    await build(plan.row);
    if (!feed.started) { await firstCoal(drills, FIRST_COAL); feed.started = true; await save(); }
    await build(plan.line);
    await build(plan.arms);
    if (feed.dry) { await firstCoal(inserters, ARM_COAL); feed.dry = false; await save(); }

    // ----- 4. does coal arrive? -----
    const lastSlot = plan.slots[plan.slots.length - 1];
    const lookArms = async () => {
      const out: { at: Pos; status?: string; boiler: Pos; fuel: number }[] = [];
      for (const s of plan.slots) {
        const a = await seen(ARM, s.arm), f = await seen('boiler', s.boiler);
        out.push({ at: { x: s.arm.x, y: s.arm.y }, status: a.ok ? a.value.status : 'not seen', boiler: s.boiler, fuel: f.ok ? (f.value.fuel ?? []).reduce((n, i) => n + i.count, 0) : 0 });
      }
      return out;
    };
    const waitUntil = Math.min(deadline, now() + (30 + plan.length) * 1000); // a belt moves 1.9 tiles a second
    const beltEnds = plan.line.filter((e) => plan.slots.some((s) => s.belt.x === Math.floor(e.x) && s.belt.y === Math.floor(e.y)));
    let arms: Awaited<ReturnType<typeof lookArms>> = [];
    await near(centre(lastSlot.belt));
    while (now() < waitUntil) {
      pause();
      const at = await onScreenBelts(h, beltEnds);
      if (at.size === 0) await near(centre(lastSlot.belt));
      else if ([...at.values()].every((x) => x.coal > 0)) {
        arms = await lookArms();
        if (arms.every((a) => a.fuel > 0 && !/no_fuel/.test(a.status ?? ''))) return { ok: true, ...summary() };
      }
      await rest(1500, signal);
    }
    if (now() >= deadline) throw new TimeUp();

    // ----- 5. it does not: walk the line back and find the first broken link -----
    if (!arms.length) arms = await lookArms();
    const belt = new Map<PlanEntry, BeltSeen>();
    const line = [...plan.row.filter((e) => e.name === BELT), ...plan.line];
    for (let i = line.length - 1; i >= 0; i -= 8) {
      if (belt.has(line[i]) || now() > deadline) continue;
      await near(line[i]);
      for (const [e, v] of await onScreenBelts(h, line)) belt.set(e, v);
    }
    const seenDrills: { at: Pos; status?: string }[] = [];
    for (const d of drills) { const l = await seen(d.name, d); seenDrills.push({ at: { x: d.x, y: d.y }, status: l.ok ? l.value.status : 'not seen' }); }
    // Drills without fuel get their first coal again from the next call, and every empty inserter gets one.
    const dryDrill = seenDrills.some((d) => /no_fuel/.test(d.status ?? ''));
    if (dryDrill) feed.started = false;
    if (dryDrill || arms.some((a) => /no_fuel/.test(a.status ?? ''))) feed.dry = true;
    await save();
    broken = brokenLink({ drills: seenDrills, belt: line.flatMap((e) => belt.get(e) ?? []), arms }) ?? 'no broken link seen: look again in a minute';
    throw new Fail(`built, but no coal reached the boiler in time: ${broken}`);
  } catch (e) {
    await h.releaseAll().catch(() => {});
    await h.clearCursor().catch(() => {});
    const again = 'call build_coal_feed again for the same boiler, it continues';
    const why = stopReason(signal) ?? (e instanceof Cancelled ? e.why : undefined); // after a stop every input throws, whatever the step made of it
    if (why) return { ok: true, interrupted: why, next: `${why === 'chat' ? 'stopped for a chat line: answer it, then' : `stopped (${STOP_WORDS[why]}):`} ${again}`, ...summary() };
    if (e instanceof TimeUp) return { ok: true, next: `time ran out: ${again}`, ...summary() };
    const m = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: e instanceof Fail ? m : /no character|character is nil|nil value/i.test(m) ? 'no character' : `error: ${m}`, ...summary() };
  }
}
/** The corners of the square round a point. */
const boxAround2 = (p: Pos, half: number): Pos[] => [{ x: p.x - half, y: p.y - half }, { x: p.x + half, y: p.y + half }];
