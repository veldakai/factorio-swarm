// Routine build_mine (plain code, no model): rows of electric mining drills along belts on an ore patch, small poles that power them,
// and one output belt to route on from. It is safe to call again: what stands already is kept and the rest is added.
//
// Design (drawn with the output to the east; every other side is the same turned):
//   row -4   small poles (shared with the trunk above)
//   row -3..-1  drills, 3x3, side by side, dropping south onto the belt
//   row  0   the trunk belt, running east
//   row  1..3   drills dropping north onto the belt, so both lanes fill
//   row  4   small poles
// Trunks are 8 rows apart. A pole at the west end of each trunk joins its two pole rows. A second trunk and every further one turns
// north east of the drills and joins the northmost trunk through a splitter, which keeps both lanes.
import { Cancelled, STOP_WORDS, runningSignal, stopReason, type StopReason } from '../cancel.ts';
import type { Player } from '../player.ts';
import { viewRect } from '../looks.ts';
import { CHARTED, query, type Box, type Pos } from '../senses.ts';
import { turn, turnsFor, vec, type Dir } from '../build.ts';
import type { PlanEntry, Problem } from './build-plan.ts';
import { billOf, boxAround, buildParts, cellAt, lacking, lookGround, parts, routeBelt, said, showBox, TAKEN, type Built, type Ground, type RouteHands, type Route, type NoRoute } from './belt-route.ts';
import { lanesAt, type Lanes } from './smelter.ts';

export const MINE = { name: 'build_mine', version: 1 } as const;
export const MIN_DRILLS = 4;
export const MAX_DRILLS = 60;
/** One electric mining drill: 0.5 ore a second. */
export const ORE_PER_MINUTE = 30;
/** A yellow belt carries 15 items a second. */
export const BELT_PER_MINUTE = 900;
export const MINE_SECONDS = 420;
const DRILL = 'electric-mining-drill', POLE = 'small-electric-pole', BELT = 'transport-belt', UNDER = 'underground-belt', SPLITTER = 'splitter';
/** Small pole: supplies 5x5, wires reach 7.5. A drill mines 5x5 around its centre. */
const WIRE = 7.4, SUPPLY = 2, MINES = 2;
const PITCH = 8;
/** Tiles a basic underground pair passes under. */
const UNDERPASS = 4;
/** How far (tiles) from the given point the patch is looked at, each way. */
export const LOOK = 32;

export type Stand = { name: string; type: string; x: number; y: number; direction: Dir | null; underground?: 'input' | 'output' };
/** What the look showed. ore: the resource names on a tile, by "x,y" of the tile. */
export type MineSurvey = { ground: Ground; ore: Map<string, string[]>; entities: Stand[] };
export type MineWish = { ore: string; at: Pos; side: Dir; drills: number; to?: Pos };
export type MinePlan = {
  /** Belts and splitters, then drills, then poles, in the order they are built. World coordinates. */
  belts: PlanEntry[]; drills: PlanEntry[]; poles: PlanEntry[];
  /** How many of them stood already, right name and direction. */ standing: number;
  output: { position: Pos; direction: Dir }; trunks: number; perMinute: number;
  notes: string[];
};
export const entriesOf = (p: MinePlan): PlanEntry[] => [...p.belts, ...p.drills, ...p.poles];

const key = (x: number, y: number) => `${x},${y}`;
const at = (p: Pos) => `${p.x}, ${p.y}`;
const centreOf = (p: Pos): Pos => ({ x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + 0.5 });

/** Plans the mine from what the look showed. Pure. */
export function planMine(w: MineSurvey, o: MineWish): { ok: true; plan: MinePlan } | { ok: false; reason: string } {
  const q = turnsFor('east', o.side), anchor = centreOf(o.at), g = w.ground;
  const spin = (u: number, v: number): Pos => { for (let k = 0; k < q; k++) [u, v] = [-v, u]; return { x: anchor.x + u, y: anchor.y + v }; };
  const back = (p: Pos): Pos => { let u = p.x - anchor.x, v = p.y - anchor.y; for (let k = 0; k < (4 - q) % 4; k++) [u, v] = [-v, u]; return { x: u + 0, y: v + 0 }; };
  const facing = (d: Dir) => turn(d, q);
  const tileKey = (p: Pos) => key(Math.floor(p.x), Math.floor(p.y));

  // ----- the patch: the wanted ore connected (gaps of one tile allowed) to the tile nearest the given point -----
  const mine = [...w.ore].filter(([, n]) => n.includes(o.ore)).map(([k]) => k);
  const xy = (k: string) => k.split(',').map(Number) as [number, number];
  let seed: string | undefined, best = 8;
  for (const k of mine) { const [x, y] = xy(k), d = Math.hypot(x + 0.5 - o.at.x, y + 0.5 - o.at.y); if (d < best) { best = d; seed = k; } }
  if (!seed) return { ok: false, reason: `no ${o.ore} seen within 8 tiles of ${at(o.at)}: give a point on the patch` };
  const patch = new Set([seed]), todo = [seed];
  while (todo.length) {
    const [x, y] = xy(todo.pop()!);
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
      const k = key(x + dx, y + dy);
      if (!patch.has(k) && w.ore.get(k)?.includes(o.ore)) { patch.add(k); todo.push(k); }
    }
  }
  const local = [...patch].map((k) => { const [x, y] = xy(k); return back({ x: x + 0.5, y: y + 0.5 }); });
  const u1 = Math.min(...local.map((p) => p.x)), u2 = Math.max(...local.map((p) => p.x));
  const v1 = Math.min(...local.map((p) => p.y)), v2 = Math.max(...local.map((p) => p.y));

  // ----- what stands -----
  const stands = new Map<string, Stand>(); // by name and centre
  for (const e of w.entities) stands.set(`${e.name}@${e.x},${e.y}`, e);
  const isThere = (e: PlanEntry): boolean => {
    const s = stands.get(`${e.name}@${e.x},${e.y}`);
    return !!s && (!e.direction || s.direction === e.direction) && (!e.underground || s.underground === e.underground);
  };
  /** Tiles an entity of the list covers. */
  const tiles = (e: { name: string; x: number; y: number; direction?: Dir }): string[] => {
    const half = e.name === DRILL ? [1, 1] : e.name === SPLITTER ? (e.direction === 'east' || e.direction === 'west' ? [0, 0.5] : [0.5, 0]) : [0, 0];
    const out: string[] = [];
    for (let x = e.x - half[0]; x <= e.x + half[0]; x++) for (let y = e.y - half[1]; y <= e.y + half[1]; y++) out.push(tileKey({ x, y }));
    return out;
  };
  const occupied = new Set(w.entities.flatMap((e) => tiles({ ...e, direction: e.direction ?? undefined })));
  const free = (p: Pos) => {
    const c = cellAt(g, { x: Math.floor(p.x), y: Math.floor(p.y) });
    return c !== 7 && !(c & TAKEN) && !occupied.has(tileKey(p));
  };
  /** A tile an entry may use: free, or one of its own name already stands exactly there. A tile only marked taken because an own belt or drill drops on it is free. */
  const dropped = new Set<string>();
  for (const e of w.entities) if (e.direction && (e.type === 'transport-belt' || e.type === 'mining-drill' || e.type === 'splitter')) {
    const n = e.type === 'mining-drill' ? (e.name === DRILL ? 2 : 1.5) : 1, p = { x: e.x + n * vec(e.direction).x, y: e.y + n * vec(e.direction).y };
    dropped.add(tileKey(p));
    if (e.type === 'splitter') dropped.add(tileKey({ x: p.x + Math.abs(vec(e.direction).y) * 0.5, y: p.y + Math.abs(vec(e.direction).x) * 0.5 })).add(tileKey({ x: p.x - Math.abs(vec(e.direction).y) * 0.5, y: p.y - Math.abs(vec(e.direction).x) * 0.5 }));
  }
  const open = (p: Pos) => free(p) || (dropped.has(tileKey(p)) && !occupied.has(tileKey(p)) && cellAt(g, { x: Math.floor(p.x), y: Math.floor(p.y) }) !== 7);
  const fits = (e: PlanEntry) => isThere(e) || tiles(e).every((k) => { const [x, y] = xy(k); return open({ x: x + 0.5, y: y + 0.5 }); });

  // ----- drills -----
  let mixed = 0;
  const mixedSeen = new Set<string>();
  /** The drill at local (u, v), v the side of the trunk at row r; null when it cannot or must not stand. ore: tiles of it that the drill mines. */
  const drillAt = (u: number, r: number, s: -1 | 1) => {
    const e: PlanEntry = { name: DRILL, ...spin(u, r + 2 * s), direction: facing(s < 0 ? 'south' : 'north') };
    let ore = 0, other = false;
    for (let du = -MINES; du <= MINES; du++) for (let dv = -MINES; dv <= MINES; dv++) {
      const names = w.ore.get(tileKey(spin(u + du, r + 2 * s + dv)));
      if (names?.includes(o.ore)) ore++;
      if (names?.some((n) => n !== o.ore)) other = true;
    }
    // It drops onto the belt tile beside it: no belt there, no drill.
    if (!ore || !fits({ name: BELT, ...spin(u, r), direction: facing('east') })) return null;
    if (other) { const k = key(e.x, e.y); if (!mixedSeen.has(k)) { mixedSeen.add(k); mixed++; } return null; }
    return fits(e) ? { u, s, e, ore, there: isThere(e) } : null;
  };
  type Drill = NonNullable<ReturnType<typeof drillAt>>;

  /** One choice of trunk rows and drill columns, filled with the richest rows first. */
  const lay = (phaseU: number, phaseV: number) => {
    const rows: { r: number; drills: Drill[]; ore: number; there: number }[] = [];
    for (let r = v1 - 2 + phaseV; r <= v2 + 2; r += PITCH) {
      const drills: Drill[] = [];
      for (let u = u1 - 1 + phaseU; u <= u2 + 1; u += 3) for (const s of [-1, 1] as const) { const d = drillAt(u, r, s); if (d) drills.push(d); }
      if (drills.length) rows.push({ r, drills, ore: drills.reduce((n, d) => n + d.ore, 0), there: drills.filter((d) => d.there).length });
    }
    rows.sort((a, b) => b.there - a.there || b.ore - a.ore || a.r - b.r);
    const chosen: { r: number; drills: Drill[] }[] = [];
    let left = o.drills;
    for (const row of rows) {
      if (left <= 0) break;
      // standing ones first, then from the output end back, both sides of a column together
      const take = [...row.drills].sort((a, b) => Number(b.there) - Number(a.there) || b.u - a.u || a.s - b.s).slice(0, left);
      left -= take.length;
      chosen.push({ r: row.r, drills: take });
    }
    const all = chosen.flatMap((c) => c.drills);
    return { chosen: chosen.sort((a, b) => a.r - b.r), count: all.length, ore: all.reduce((n, d) => n + d.ore, 0), there: all.filter((d) => d.there).length };
  };
  let pick: ReturnType<typeof lay> | undefined;
  for (let pu = 0; pu < 3; pu++) for (let pv = 0; pv < PITCH; pv++) {
    const l = lay(pu, pv);
    const better = !pick || l.there > pick.there || (l.there === pick.there && (l.count > pick.count || (l.count === pick.count && (l.chosen.length < pick.chosen.length || (l.chosen.length === pick.chosen.length && l.ore > pick.ore)))));
    if (better) pick = l;
  }
  if (!pick!.count) return { ok: false, reason: `no drill fits on the ${o.ore} at ${at(o.at)}${mixed ? `: ${mixed} places would mine another ore too` : ': the ground is taken'}` };
  const { chosen } = pick!;

  // ----- belts -----
  const notes: string[] = [];
  const belts: PlanEntry[] = [], used = new Set<string>(chosen.flatMap((c) => c.drills.flatMap((d) => tiles(d.e))));
  const put = (list: PlanEntry[], e: PlanEntry) => { list.push(e); for (const k of tiles(e)) used.add(k); };
  const belt = (u: number, v: number, d: Dir) => put(belts, { name: BELT, ...spin(u, v), direction: facing(d) });
  /** Belt tiles from a to b (inclusive) on one line, going under what is in the way; a reason when there is no way. */
  const run = (from: [number, number], to: [number, number], d: Dir): string | null => {
    const step = vec(d), n = (to[0] - from[0]) * step.x + (to[1] - from[1]) * step.y;
    const p = (i: number): [number, number] => [from[0] + i * step.x, from[1] + i * step.y];
    const ok = (i: number) => fits({ name: BELT, ...spin(...p(i)), direction: facing(d) }) && !used.has(tileKey(spin(...p(i))));
    for (let i = 0; i <= n; i++) {
      const under = (name: 'input' | 'output', j: number): PlanEntry => ({ name: UNDER, ...spin(...p(j)), direction: facing(d), underground: name });
      if (isThere(under('input', i))) {
        let j = i + 1; while (j <= i + UNDERPASS + 1 && !isThere(under('output', j))) j++;
        if (j <= i + UNDERPASS + 1) { put(belts, under('input', i)); put(belts, under('output', j)); i = j; continue; }
      }
      if (ok(i) && (i === n || ok(i + 1))) { belt(...p(i), d); continue; }
      let j = i + 1; while (j <= n && j <= i + UNDERPASS + 1 && !ok(j)) j++;
      if (i < n && ok(i) && j <= n && j <= i + UNDERPASS + 1 && fits(under('input', i)) && fits(under('output', j))) { put(belts, under('input', i)); put(belts, under('output', j)); i = j; continue; }
      if (ok(i)) { belt(...p(i), d); continue; }
      return `the belt cannot pass ${at(spin(...p(i)))}`;
    }
    return null;
  };
  // A drill whose drop tile the belt cannot use (behind a long obstacle) is left out: each trunk begins after the last such gap.
  const east = Math.max(...chosen.flatMap((c) => c.drills.map((d) => d.u)));
  const trunks: { r: number; start: number; drills: Drill[] }[] = [];
  for (const c of chosen) {
    let start = Math.min(...c.drills.map((d) => d.u)), gap = 0;
    for (let u = start; u <= east + 1; u++) {
      if (fits({ name: BELT, ...spin(u, c.r), direction: facing('east') }) || isThere({ name: UNDER, ...spin(u, c.r), direction: facing('east') })) gap = 0;
      else if (++gap > UNDERPASS) start = u + 1;
    }
    while (start <= east && !fits({ name: BELT, ...spin(start, c.r), direction: facing('east') })) start++;
    const drills = c.drills.filter((d) => d.u >= start);
    if (drills.length < c.drills.length) notes.push(`${c.drills.length - drills.length} drills left out: an obstacle on the belt row at ${at(spin(start - 1, c.r))}`);
    if (drills.length) trunks.push({ r: c.r, start: Math.min(...drills.map((d) => d.u)), drills });
  }
  if (!trunks.length) return { ok: false, reason: 'obstacles on every belt row' };
  const r0 = trunks[0].r, n = trunks.length;
  // Splitter i (from 1) at column s(i), over rows r0 and r0+1; trunk i turns north at column c(i).
  const c = (i: number) => east + 2 + 4 * (i - 1), s = (i: number) => c(i) + 2;
  for (let i = 1; i < n; i++) {
    const e: PlanEntry = { name: SPLITTER, ...spin(s(i), r0 + 0.5), direction: facing('east') };
    if (!fits(e)) return { ok: false, reason: `no room for a splitter at ${at(e)}` };
    put(belts, e);
    // Its second output stays empty.
    used.add(tileKey(spin(s(i) + 1, r0 + 1)));
  }
  let end = n > 1 ? s(n - 1) + 2 : east + 2;
  const ways: (string | null)[] = [];
  // The northmost trunk, through the splitters to the output.
  let from = trunks[0].start;
  for (let i = 1; i < n; i++) { ways.push(run([from, r0], [s(i) - 1, r0], 'east')); from = s(i) + 1; }
  ways.push(run([from, r0], [end, r0], 'east'));
  for (let i = 1; i < n; i++) {
    const t = trunks[i];
    ways.push(run([t.start, t.r], [c(i) - 1, t.r], 'east'), run([c(i), t.r], [c(i), r0 + 2], 'north'), run([c(i), r0 + 1], [s(i) - 1, r0 + 1], 'east'));
  }
  const wrong = ways.find((x) => x);
  if (wrong) return { ok: false, reason: wrong };

  // ----- poles -----
  const poles: PlanEntry[] = [], standingPoles = w.entities.filter((e) => e.type === 'electric-pole').map((e) => back(e));
  const poleAt = (u: number, v: number): PlanEntry => ({ name: POLE, ...spin(u, v) });
  const poleFree = (u: number, v: number) => { const e = poleAt(u, v); return isThere(e) || (!used.has(tileKey(e)) && fits(e)); };
  const place = (u: number, v: number) => { if (!poles.some((p) => p.x === poleAt(u, v).x && p.y === poleAt(u, v).y)) put(poles, poleAt(u, v)); };
  const lines = new Map<number, { us: number[]; link: number }>();
  let unpowered = 0;
  for (const t of trunks) {
    const link = [t.start - 1, t.start - 2].find((u) => poleFree(u, t.r)) ?? t.start - 1;
    if (poleFree(link, t.r)) place(link, t.r);
    else notes.push(`no room for the pole that joins the two pole rows at ${at(spin(link, t.r))}`);
    for (const d of t.drills) {
      const v = t.r + 4 * d.s, l = lines.get(v) ?? { us: [], link };
      l.us.push(d.u); l.link = Math.min(l.link, link); lines.set(v, l);
    }
  }
  for (const [v, l] of [...lines].sort((a, b) => a[0] - b[0])) {
    // The first pole of a row reaches the joining pole four rows off, so it is at most 6 tiles along.
    let last = l.link, k = 0, step = 6;
    const us = [...new Set(l.us)].sort((a, b) => a - b);
    const covered = (u: number) => poles.map((p) => back(p)).some((p) => p.y === v && Math.abs(p.x - u) <= SUPPLY + 1);
    while (k < us.length) {
      const u = us[k];
      if (covered(u)) { k++; continue; }
      // the farthest pole that still powers this drill and reaches back to the one before
      let found = standingPoles.filter((p) => p.y === v && p.x > last && p.x <= Math.min(u + SUPPLY + 1, last + step)).map((p) => p.x).sort((a, b) => b - a)[0] as number | undefined;
      for (let p = Math.min(u + SUPPLY + 1, last + step, east + 1); p > last && found === undefined; p--) if (poleFree(p, v)) found = p;
      if (found === undefined) { unpowered++; k++; continue; }
      place(found, v);
      last = found;
      step = 7;
    }
  }
  if (unpowered) notes.push(`${unpowered} drill columns have no free tile for a pole`);
  if (mixed) notes.push(`${mixed} drill places skipped: they would mine another ore too`);

  const drills = trunks.flatMap((t) => [...t.drills].sort((a, b) => b.u - a.u || a.s - b.s).map((d) => d.e));
  if (drills.length < o.drills) notes.push(`only ${drills.length} of ${o.drills} drills fit on this patch`);

  // ----- on to the exit -----
  if (o.to) {
    const blocked = { ...g, cells: g.cells.slice() };
    for (const k of used) { const [x, y] = xy(k), i = (y - g.y) * g.w + x - g.x; if (x >= g.x && y >= g.y && x < g.x + g.w && y < g.y + g.h) blocked.cells[i] |= TAKEN; }
    const start = spin(end + 1, r0);
    let r: Route | NoRoute = routeBelt(start, centreOf(o.to), blocked, { arrive: o.side });
    if (!r.ok) r = routeBelt(start, centreOf(o.to), blocked, { arrive: o.side, underground: UNDERPASS });
    if (!r.ok) return { ok: false, reason: `no way for the belt from ${at(start)} to ${at(centreOf(o.to))}: ${r.reason}. Give no exit and route_belt from the output` };
    belts.push(...r.entities);
  }
  const last = o.to ? belts.at(-1)! : { ...spin(end, r0), direction: o.side };
  const planned = [...belts, ...drills, ...poles];
  return { ok: true, plan: {
    belts, drills, poles, standing: planned.filter(isThere).length, output: { position: { x: last.x, y: last.y }, direction: last.direction as Dir }, trunks: n,
    perMinute: Math.min(BELT_PER_MINUTE, drills.length * ORE_PER_MINUTE), notes,
  } };
}

// ---------- the look ----------

/** The resources and the buildings in a box that was just shown: what the map and the screen draw there, with the way each part faces. */
export const MINE_LOOK = `local P = game.get_player(A.player)
${CHARTED}local s = P.surface
local area = {{A.x1, A.y1}, {A.x2, A.y2}}
local ways = {[0] = 'north', [4] = 'east', [8] = 'south', [12] = 'west'}
local ore, ents = {}, {}
for _, e in ipairs(s.find_entities_filtered{area = area, type = 'resource'}) do
  if shown(e) then ore[#ore + 1] = {math.floor(e.position.x), math.floor(e.position.y), e.name} end
end
for _, e in ipairs(s.find_entities_filtered{area = area, force = P.force}) do
  if e.type ~= 'character' and shown(e) then
    ents[#ents + 1] = {name = e.name, type = e.type, x = e.position.x, y = e.position.y, direction = e.supports_direction and ways[e.direction] or nil,
      underground = e.type == 'underground-belt' and e.belt_to_ground_type or nil}
  end
end
return helpers.table_to_json{ore = ore, ents = ents}`;

/** What the drills in a box on the screen show: the status icon over each. */
export const MINE_DRILLS = `local P = game.get_player(A.player)
${CHARTED}local out = {}
for _, e in ipairs(P.surface.find_entities_filtered{area = {{A.x1, A.y1}, {A.x2, A.y2}}, name = 'electric-mining-drill', force = P.force}) do
  if shown(e) then
    local status = 'unknown'
    for k, v in pairs(defines.entity_status) do if v == e.status then status = k end end
    out[#out + 1] = {x = e.position.x, y = e.position.y, status = status}
  end
end
return helpers.table_to_json(out)`;

// ---------- the routine ----------

export type MineHands = RouteHands & Pick<Player, 'view'>;
export type MineOptions = MineWish & { dryRun?: boolean; maxSeconds?: number; signal?: AbortSignal; now?: () => number };
export type MineCheck = {
  /** Drills seen, by status. */ status: Record<string, number>;
  /** Drills that are not working, with where and why. */ wrong: string[];
  /** Items on the output tile, per lane, at that moment. */ output?: Lanes;
};
type MineSummary = {
  output?: { position: Pos; direction: Dir }; drills?: number; trunks?: number; orePerMinute?: number; needs: Record<string, number>; missing: Record<string, number>;
  placed: Record<string, number>; already: number; failed: Problem[]; built: PlanEntry[]; notes: string[]; check?: MineCheck; seconds: number;
};
export type MineResult = ({ ok: true; interrupted?: StopReason; next?: string } & MineSummary) | ({ ok: false; reason: string } & MineSummary);
const AGAIN = 'call build_mine again with the same arguments: it keeps what stands';

export async function buildMine(h: MineHands, o: MineOptions): Promise<MineResult> {
  const now = o.now ?? Date.now, started = now(), signal = o.signal ?? runningSignal();
  const deadline = started + (o.maxSeconds ?? MINE_SECONDS) * 1000;
  const b: Built = { placed: {}, already: 0, turned: 0, failed: [], cleared: {}, stop: null };
  const sum: MineSummary = { needs: {}, missing: {}, placed: b.placed, already: 0, failed: b.failed, built: [], notes: [], seconds: 0 };
  const done = () => { sum.already = b.already; sum.seconds = Math.round((now() - started) / 100) / 10; return sum; };
  const fail = (reason: string): MineResult => ({ ok: false, reason, ...done() });
  const stopped = (why: StopReason): MineResult => ({ ok: true, interrupted: why, next: `${STOP_WORDS[why]}: ${AGAIN}`, ...done() });

  const run = async (): Promise<MineResult> => {
    if (!Number.isInteger(o.drills) || o.drills < MIN_DRILLS || o.drills > MAX_DRILLS) return fail(`drills must be a whole number from ${MIN_DRILLS} to ${MAX_DRILLS}`);
    if (!(await h.self()).reach) return fail('no character');
    const closed = await h.closeGui();
    if (!closed.ok) return fail(closed.reason);

    // ----- 1. look and plan -----
    const area = boxAround([o.at, ...(o.to ? [o.to] : [])], LOOK);
    const ground = await lookGround(h, area);
    if (!ground.ok) return fail(ground.reason);
    const gr = ground.ground;
    const seen = await query(h.bridge, MINE_LOOK, { player: h.name, x1: gr.x, y1: gr.y, x2: gr.x + gr.w, y2: gr.y + gr.h });
    const ore = new Map<string, string[]>();
    for (const [x, y, name] of Object.values(seen.ore ?? {}) as [number, number, string][]) ore.set(key(x, y), [...(ore.get(key(x, y)) ?? []), name]);
    const planned = planMine({ ground: gr, ore, entities: Object.values(seen.ents ?? {}) as Stand[] }, o);
    if (!planned.ok) return fail(planned.reason);
    const plan = planned.plan, all = entriesOf(plan);
    Object.assign(sum, { output: plan.output, drills: plan.drills.length, trunks: plan.trunks, orePerMinute: plan.perMinute, notes: plan.notes });
    sum.needs = billOf(all);
    const stands = new Set(Object.values(seen.ents ?? {}).map((e: any) => `${e.name}@${e.x},${e.y}`));
    const toBuild = all.filter((e) => !stands.has(`${e.name}@${e.x},${e.y}`));
    sum.missing = await lacking(h, billOf(toBuild));
    if (o.dryRun) return { ok: true, ...done() };
    if (Object.keys(sum.missing).length) return fail(`not started: the bag is short of ${said(sum.missing)}`);

    // ----- 2. build: the belts first, so no drill drops on the ground -----
    for (const list of [plan.belts, plan.drills, plan.poles].flatMap((l) => parts(l, 20))) {
      await stepOff(list, all);
      await buildParts(h, list, { deadline, now, signal, into: b, size: 20 });
      if (b.stop?.why === 'interrupted') { sum.built = all; return stopped(b.stop.interrupted!); }
      if (b.stop?.why === 'failed') { sum.built = all; return fail(`${b.stop.reason}. When that is solved, ${AGAIN}`); }
      if (b.stop) { sum.built = all; return { ok: true, next: `${b.stop.reason}: ${AGAIN}`, ...done() }; }
    }
    sum.built = all;

    // ----- 3. does it run -----
    if (signal?.aborted) return stopped(stopReason(signal)!);
    if ((deadline - now()) / 1000 < 20) return { ok: true, next: 'everything stands, no time left to check it: call build_mine again with the same arguments, it only looks', ...done() };
    sum.check = await check(plan);
    if (signal?.aborted) return stopped(stopReason(signal)!);
    return { ok: true, ...(sum.check.wrong.length ? { next: `the mine stands but ${sum.check.wrong.length} drills do not work: see wrong` } : {}), ...done() };
  };

  /**
   * build_plan judges a place before it walks, and a body standing in it refuses the whole part ("no ore under it"): so leave the
   * footprints of the next part first, for a spot that no drill of the plan covers.
   */
  const stepOff = async (list: PlanEntry[], all: PlanEntry[]) => {
    const inside = (p: Pos, e: PlanEntry) => { const half = (e.name === DRILL ? 1.5 : e.name === SPLITTER ? 1 : 0.5) + 0.35; return Math.abs(p.x - e.x) < half && Math.abs(p.y - e.y) < half; };
    const solid = list.filter((e) => e.name !== BELT && e.name !== UNDER);
    const me = (await h.self()).position;
    if (!solid.some((e) => inside(me, e))) return;
    const spots: Pos[] = [];
    for (let dx = -10; dx <= 10; dx++) for (let dy = -10; dy <= 10; dy++) {
      const p = { x: Math.floor(me.x) + dx + 0.5, y: Math.floor(me.y) + dy + 0.5 };
      if (!all.some((e) => e.name === DRILL && inside(p, e)) && !solid.some((e) => inside(p, e))) spots.push(p);
    }
    for (const p of spots.sort((a, z) => Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(z.x - me.x, z.y - me.y)).filter((_, i) => i % 5 === 0).slice(0, 3)) {
      if ((await h.walkTo(p, 0.4, 15000)).ok) return;
    }
  };

  /** Walks past the drills and reads what each shows while it is on the screen, then the output tile. */
  const check = async (plan: MinePlan): Promise<MineCheck> => {
    const out: MineCheck = { status: {}, wrong: [] };
    const left = new Map(plan.drills.map((d) => [key(d.x, d.y), d]));
    const read = async () => {
      const v = viewRect(h as unknown as Player, await h.view());
      const box: Box = { left_top: { x: v.left_top.x + 1, y: v.left_top.y + 1 }, right_bottom: { x: v.right_bottom.x - 1, y: v.right_bottom.y - 1 } };
      const rows = Object.values(await query(h.bridge, MINE_DRILLS, { player: h.name, x1: box.left_top.x, y1: box.left_top.y, x2: box.right_bottom.x, y2: box.right_bottom.y })) as { x: number; y: number; status: string }[];
      const poles = Object.values((await query(h.bridge, MINE_LOOK, { player: h.name, x1: box.left_top.x - 4, y1: box.left_top.y - 4, x2: box.right_bottom.x + 4, y2: box.right_bottom.y + 4 })).ents ?? {}) as Stand[];
      for (const r of rows) {
        const d = left.get(key(r.x, r.y));
        if (!d) continue;
        left.delete(key(r.x, r.y));
        out.status[r.status] = (out.status[r.status] ?? 0) + 1;
        // Full: the output belt backs up because nothing takes from it yet. The mine is not at fault.
        if (r.status === 'working' || r.status === 'waiting_for_space_in_destination') continue;
        const way = vec(d.direction!), drop = { x: d.x + 2 * way.x, y: d.y + 2 * way.y };
        let why = `drill at ${at(d)} (drops at ${at(drop)}): ${r.status}`;
        if (r.status === 'no_power') {
          const near = poles.filter((p) => p.type === 'electric-pole').map((p) => ({ p, d: Math.hypot(p.x - d.x, p.y - d.y) })).sort((a, z) => a.d - z.d)[0];
          why += near ? `, nearest pole at ${at(near.p)}, ${Math.round(near.d * 10) / 10} tiles off: is it on a live network?` : ', no pole in sight';
        }
        out.wrong.push(why);
      }
    };
    const near = async (p: Pos) => {
      const me = (await h.self()).position;
      if (Math.abs(p.x - me.x) <= 6 && Math.abs(p.y - me.y) <= 4) return true;
      for (const [dx, dy] of [[0, 4], [0, -4], [5, 0], [-5, 0]]) if ((await h.walkTo({ x: p.x + dx, y: p.y + dy }, 2, 20000)).ok) return true;
      return false;
    };
    await read();
    while (left.size && !signal?.aborted && now() < deadline - 10_000) {
      const [k, d] = left.entries().next().value!;
      await near(d);
      await read();
      if (left.delete(k)) out.wrong.push(`drill at ${at(d)} could not be seen`);
    }
    if (left.size) out.wrong.push(`${left.size} drills were not looked at`);
    if (!signal?.aborted && now() < deadline - 10_000 && await near(plan.output.position)) out.output = (await lanesAt(h, [plan.output.position]))[0];
    return out;
  };

  let r: MineResult;
  try { r = await run(); } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    r = e instanceof Cancelled ? stopped(stopReason(signal) ?? e.why) : fail(/no character|character is nil|nil value/i.test(m) ? 'no character' : `error: ${m}`);
  }
  try { await h.releaseAll(); } catch (e) { r = fail(`could not release the keys: ${(e as Error).message}`); }
  return r;
}
