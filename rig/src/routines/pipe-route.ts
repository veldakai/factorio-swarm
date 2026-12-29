// Routine route_pipe (plain code, no model): lays a pipe from one tile to another and says what its ends joined. The path search, the
// look at the land and the building are route_belt's (belt-route.ts); a pipe differs in preferring pipe-to-ground pairs at their full
// reach and in keeping a tile off everything with a fluid box, since pipes join every neighbour. Pre: pipes and pipe-to-ground in the
// bag. Post (ok): every part stands, read back. The path is remembered by its ends, so the same call again finishes or repairs it.
// The world is looked at again before going on and before each part: a fluid thing that is not of this line, on the remaining way or
// with a connection into it, is never joined. The path is planned anew from the last own tile, or the call stops and names the tile.
// Without a remembered path (a reload, another agent) the standing line is followed from the start tile by its pipe connections.
// A plain pipe on an end tile is joined only when it is a lone stub (notStub): the run ends on it.
// With a fluid named, what holds or is set to that fluid is of this line (ofTap): tapped, passed beside and ended on; so is a dry run
// that feeds machines of that fluid and no other. A refusal never says to pick up anything but a lone stub.
import { Cancelled, STOP_WORDS, runningSignal, stopReason, type StopReason } from '../cancel.ts';
import { centre, DIR_NUM, DIRS, NOT_CHARTED, opposite, protos, tileOf, vec } from '../build.ts';
import { CHARTED, query, type Pos } from '../senses.ts';
import { BELTS, BESIDE, billOf, boxAround, buildParts, cellAt, copyGround, intoArea, lacking, lookGround, leftOut, opensPair, parts, routeBelt, said, showBox, MARGINS, PIPE, PIPE_UNDER, TAKEN, UNDER_EW, UNDER_NS, UNKNOWN, type Built, type Ground, type PipeEndRule, type Route, type RouteHands, type RouteOptions } from './belt-route.ts';
import { crossesSaid, reservedGround, tellCrossing, TOLD } from './reserved.ts';
import { besideSaid, endsBeside, KIND } from './base-plan.ts';
import type { PlanEntry, Problem } from './build-plan.ts';

export const ROUTE_PIPE = { name: 'route_pipe', version: 8 } as const;
export const PIPE_MAX_SECONDS = 240;
/** Longest run asked for, as tiles straight across and down. */
export const PIPE_MAX_RUN = 600;
/** Times one call plans a new way round something foreign. */
const REPLANS = 3;
/** Parts one buildPlan call takes: a part of pipe pairs spans far more land than the same number of belts, and must fit one map view. */
const PART = 24;

/** Iron plates one pipe and one pipe-to-ground cost, from the recipes (what the recipe tooltip shows). */
const IRON = `local function iron(n)
  local r = prototypes.recipe[n]
  if n == 'iron-plate' then return 1 end
  if not r then return 0 end
  local sum, out = 0, 1
  for _, p in ipairs(r.products) do if p.name == n then out = p.amount or 1 end end
  for _, i in ipairs(r.ingredients) do sum = sum + i.amount * iron(i.name) end
  return sum / out
end
return helpers.table_to_json({iron('pipe'), iron('pipe-to-ground')})`;

/** What the pipe on a tile joined: every fluid box beside it whose connection leads to that tile, and the fluid in the pipe. */
export const PIPE_END = `local P = game.get_player(A.player)
${CHARTED}local s, x, y = P.surface, A.x, A.y
local me = s.find_entities_filtered{area = {{x + 0.1, y + 0.1}, {x + 0.9, y + 0.9}}, type = {'pipe', 'pipe-to-ground'}}[1]
if not me or not shown(me) then return '{}' end
local out, own = {}, {}
for _, p in ipairs(A.own or {}) do own[p.x .. ',' .. p.y] = true end
for _, e in ipairs(s.find_entities_filtered{area = {{x - 0.9, y - 0.9}, {x + 1.9, y + 1.9}}}) do
  if e ~= me and shown(e) and e.type ~= 'character' and not own[math.floor(e.position.x) .. ',' .. math.floor(e.position.y)] and e.fluids_count > 0 then
    for i = 1, e.fluids_count do
      for _, c in ipairs(e.get_fluid_box_pipe_connections(i) or {}) do
        if c.target == me then
          local f = e.get_fluid(i)
          out[#out + 1] = {name = e.name, position = e.position, fluidbox = i, flow = c.flow_direction, fluid = f and f.name or nil}
        end
      end
    end
  end
end
local f = me.get_fluid(1)
return helpers.table_to_json({joined = out, fluid = f and f.name or nil})`;

export type PipeJoin = { name: string; position: Pos; fluidbox: number; flow: string; fluid?: string };
export type PipeEnd = { joined: PipeJoin[]; fluid?: string };
export async function pipeEnd(h: Pick<RouteHands, 'bridge' | 'name'>, at: Pos, /** Tiles of the run itself, left out of joined. */ own: Pos[] = []): Promise<PipeEnd> {
  const t = tileOf(at), r = await query(h.bridge, PIPE_END, { player: h.name, x: t.x, y: t.y, own: own.map(tileOf) });
  return { joined: Array.isArray(r.joined) ? r.joined : [], ...(r.fluid ? { fluid: r.fluid } : {}) };
}

// ---------- what stands: the line, and what is foreign to it ----------

/** Everything with a fluid box in a box of land, with where its connections lead. */
export const PIPES = `local P = game.get_player(A.player)
${CHARTED}local out = {}
local function tile(p) return {x = math.floor(p.x), y = math.floor(p.y)} end
-- The fluid of one box: what the recipe wants or gives there, what the drill mines or needs, else what is in it or its filter.
local function boxFluid(e, i)
  local crafts = e.type == 'assembling-machine' or e.type == 'furnace'
  if crafts or e.type == 'mining-drill' then
    local proto = e.get_fluid_box_prototype(i)
    if proto and not proto.object_name then proto = proto[1] end
    local side = proto and proto.production_type
    local r = crafts and e.get_recipe()
    if r and (side == 'input' or side == 'output') then
      local n = 0
      for j = 1, i do
        local q = e.get_fluid_box_prototype(j)
        if q and not q.object_name then q = q[1] end
        if q and q.production_type == side then n = n + 1 end
      end
      local fluids = {}
      for _, x in ipairs(side == 'input' and r.ingredients or r.products) do
        if x.type == 'fluid' then
          if x.fluidbox_index == n then return x.name end
          fluids[#fluids + 1] = x.name
        end
      end
      if fluids[n] then return fluids[n] end
    end
    local t = not crafts and e.mining_target
    if t then
      local m = t.prototype.mineable_properties
      if side ~= 'output' and m.required_fluid then return m.required_fluid end
      for _, x in ipairs(side == 'output' and m.products or {}) do if x.type == 'fluid' then return x.name end end
    end
  end
  local f = e.get_fluid(i) or e.get_fluid_filter(i)
  return f and f.name or nil
end
for _, e in ipairs(P.surface.find_entities_filtered{area = {{A.x, A.y}, {A.x + A.w, A.y + A.h}}}) do
  if e.type ~= 'character' and e.type ~= 'entity-ghost' and e.fluids_count > 0 and shown(e) then
    local b = e.bounding_box
    local p = {name = e.name, type = e.type, d = e.direction, x0 = math.floor(b.left_top.x + 0.1), y0 = math.floor(b.left_top.y + 0.1),
      x1 = math.ceil(b.right_bottom.x - 0.1) - 1, y1 = math.ceil(b.right_bottom.y - 0.1) - 1, conns = {}}
    -- whose it is, as its tooltip says (last user)
    if e.type == 'pipe-to-ground' and e.last_user and e.last_user.name == A.player then p.mine = true end
    for i = 1, e.fluids_count do
      local f = e.get_fluid(i)
      if f and not p.fluid then p.fluid = f.name end
      local wants = boxFluid(e, i)
      for _, c in ipairs(e.get_fluid_box_pipe_connections(i) or {}) do
        local t = c.target
        p.conns[#p.conns + 1] = {at = tile(c.target_position), under = c.connection_type == 'underground' or nil, fluid = wants, to = t and shown(t) and tile(t.position) or nil}
      end
    end
    out[#out + 1] = p
  end
end
return helpers.table_to_json(out)`;
export type Piece = { name: string; type: string; d: number; x0: number; y0: number; x1: number; y1: number; fluid?: string; /** A pipe-to-ground this player placed. */ mine?: boolean; conns: { at: Pos; under?: boolean; to?: Pos; /** Of this very connection's fluid box. */ fluid?: string }[] };
/** tap: the fluid the caller named for the line. */
type Pieces = Map<string, Piece> & { tap?: string };
/** What carries a fluid on: a run is followed through these. */
const through = (p: Piece) => isPipe(p) || p.type === 'storage-tank';
/** The connected run of a piece, as far as it was read: the fluids of the machine ports on it, the fluids held or set in it, and
 *  whether all of it was read. */
function runOf(w: Pieces, p: Piece): { ports: Set<string>; held: Set<string>; whole: boolean } {
  const ports = new Set<string>(), held = new Set<string>(), seen = new Set([p]), queue = [p];
  let whole = true;
  for (const q of queue) {
    if (q.fluid) held.add(q.fluid);
    const next = new Set<Piece>([...w.values()].filter((m) => m !== q && m.conns.some((c) => !c.under && covers(q, c.at))));
    for (const c of q.conns) {
      if (c.fluid) held.add(c.fluid);
      const n = c.to && pieceAt(w, c.to);
      if (n && n !== q) next.add(n);
      else if (c.to && !n) whole = false;
    }
    for (const n of next) {
      if (through(n)) { if (!seen.has(n)) { seen.add(n); queue.push(n); } continue; }
      // a pump or an infinity pipe is no machine: its fluid counts as held
      for (const c of n.conns) if (!c.under && c.fluid && covers(q, c.at)) (NOT_A_PORT.has(n.type) ? held : ports).add(c.fluid);
    }
  }
  return { ports, held, whole };
}
/** The fluid other than the wanted one that the run of a piece belongs to; 'another line' when it goes on out of what was read. */
function foreignRun(w: Pieces, p: Piece, want: string | undefined): string | undefined {
  const r = runOf(w, p);
  return [...r.ports, ...r.held].find((f) => f !== want) ?? (r.whole ? undefined : 'another line');
}
/** A dry pipe or tank whose run feeds a machine of the named fluid and nothing of another. */
const dryTap = (w: Pieces, p: Piece): boolean => !p.fluid && p.conns.every((c) => !c.fluid) && !foreignRun(w, p, w.tap) && runOf(w, p).ports.has(w.tap!);
/** A standing pipe or tank of the named fluid, of no other. */
const ofTap = (w: Pieces, p: Piece): boolean =>
  !!w.tap && through(p) && (dryTap(w, p)
    || ((p.fluid === w.tap || p.conns.some((c) => c.fluid === w.tap)) && (!p.fluid || p.fluid === w.tap) && p.conns.every((c) => !c.fluid || c.fluid === w.tap)));
/** A piece joined to nothing: no pipe, no machine port, no partner underground. Only such a one is ever said to be picked up. */
const loneStub = (w: Pieces, p: Piece): boolean => !p.conns.some((c) => c.to) && ![...w.values()].some((q) => q !== p && q.conns.some((c) => !c.under && covers(p, c.at)));
/** Where those stand (the middle tile, as the ground read finds them). */
const tapped = (w: Pieces): Pos[] => [...w.values()].filter((p) => ofTap(w, p)).map((p) => ({ x: Math.floor((p.x0 + p.x1 + 1) / 2), y: Math.floor((p.y0 + p.y1 + 1) / 2) }));
const HINT = '. If this line is to carry that fluid, call again with fluid set to it';
const k = (t: Pos) => `${t.x},${t.y}`;
const covers = (p: Piece, t: Pos) => t.x >= p.x0 && t.x <= p.x1 && t.y >= p.y0 && t.y <= p.y1;
const pieceAt = (w: Pieces, t: Pos): Piece | undefined => [...w.values()].find((p) => covers(p, t));
const home = (p: Piece): Pos => ({ x: p.x0, y: p.y0 });
const isPipe = (p: Piece) => p.type === 'pipe' || p.type === 'pipe-to-ground';
const gap = (a: Pos, b: Pos) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const listOf = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []);

/** Takes a piece up. The look before it leaves the map open, and on the map nothing can be mined. */
async function takeUp(h: RouteHands, name: string, position: Pos): Promise<{ ok: true } | { ok: false; reason: string }> {
  const m = await h.closeMap();
  if (!m.ok) return { ok: false, reason: m.reason };
  const r = await h.mine({ name, position });
  return r.ok ? { ok: true } : { ok: false, reason: r.reason };
}

/** Narrowest land asked of the map, in tiles across. */
const MIN_LOOK = 96;
/** Shows a box as a player would and adds what stands in it to the world read so far (a fresh read replaces an old one). */
async function lookPipes(h: RouteHands, box: { left_top: Pos; right_bottom: Pos }, into: Pieces): Promise<void> {
  const l = tileOf(box.left_top), r = { x: Math.ceil(box.right_bottom.x) + 1, y: Math.ceil(box.right_bottom.y) + 1 };
  // A small box far off makes a close map that will not pan that far: ask for a wide one.
  const gx = Math.max(0, Math.ceil((MIN_LOOK - (r.x - l.x)) / 2)), gy = Math.max(0, Math.ceil((MIN_LOOK / 2 - (r.y - l.y)) / 2));
  const s = await showBox(h, { left_top: { x: l.x - gx, y: l.y - gy }, right_bottom: { x: r.x + gx, y: r.y + gy } });
  if (!s.ok) throw new Error(s.reason);
  const { left_top: a, right_bottom: b } = s.box;
  for (const [key, p] of into) if (p.x0 >= a.x && p.x1 < b.x && p.y0 >= a.y && p.y1 < b.y) into.delete(key);
  for (const p of await piecesIn(h, s.box)) into.set(k(home(p)), p);
}
/** Everything with a fluid box in a box of tiles. Ask only for what was just shown. */
export async function piecesIn(h: Pick<RouteHands, 'bridge' | 'name'>, box: { left_top: Pos; right_bottom: Pos }): Promise<Piece[]> {
  const { left_top: a, right_bottom: b } = box;
  return listOf<Piece>(await query(h.bridge, PIPES, { player: h.name, x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y })).map((p) => ({ ...p, conns: listOf(p.conns) }));
}

const stands = (w: Pieces, e: PlanEntry): Piece | undefined => {
  const t = tileOf(e), p = pieceAt(w, t);
  return p && p.name === e.name && (!e.direction || p.d === DIR_NUM[e.direction]) ? p : undefined;
};

/** The connection of a piece that leads to a tile. */
const connAt = (p: Piece, t: Pos) => p.conns.find((c) => !c.under && k(c.at) === k(t));

/** The fluid of the connection of a machine or tank that an end touches. */
const endFluid = (w: Pieces, ends: Pos[]): string | undefined => {
  for (const t of ends) for (const p of w.values()) {
    const fluid = isPipe(p) ? undefined : connAt(p, t)?.fluid;
    if (fluid) return fluid;
  }
  return undefined;
};

/** Things that are no machine port: a stub touching one of these is never joined. */
const NOT_A_PORT = new Set(['pipe', 'pipe-to-ground', 'infinity-pipe', 'storage-tank', 'pump']);
/** Why a plain pipe cannot be joined to a line of this fluid. Only a lone stub is joined: empty or of the line's fluid, and beside
 *  nothing but the line itself and at most one machine port, which takes that fluid or has none set. */
function notStub(w: Pieces, line: Map<string, Piece>, p: Piece, fluid: string | undefined): { neighbour?: Piece; port?: Piece; other?: string } | undefined {
  if (ofTap(w, p)) return undefined;
  const t = home(p), beside = new Set<Piece>();
  for (const q of w.values()) if (q !== p && connAt(q, t)) beside.add(q);
  for (const c of p.conns) { const q = c.to && pieceAt(w, c.to); if (q && q !== p) beside.add(q); }
  const [first, second] = [...beside].filter((q) => !line.has(k(home(q))));
  const bad = first && NOT_A_PORT.has(first.type) ? first : second && (NOT_A_PORT.has(second.type) ? second : first);
  if (bad) return { neighbour: bad };
  const want = first ? connAt(first, t)?.fluid : undefined;
  if (first && want && fluid && want !== fluid) return { port: first, other: want };
  return p.fluid && p.fluid !== (fluid ?? want ?? p.fluid) ? { other: p.fluid } : undefined;
}
/** The end tiles that hold a plain pipe the line may end (or begin) on. */
const joinsAt = (w: Pieces, line: Map<string, Piece>, ends: Pos[], fluid: string | undefined): Pos[] =>
  ends.filter((t) => { const p = pieceAt(w, t); return p?.type === 'pipe' && !notStub(w, line, p, fluid); });
/** Why a plain pipe on an end tile cannot be joined, and that tile. alone: the first tile's pipe is all the line there is, with no
 *  remembered path. */
function foreignEnd(w: Pieces, line: Map<string, Piece>, A: Pos, B: Pos, fluid: string | undefined, alone: boolean): { at: Pos; reason: string } | undefined {
  for (const [t, what] of [[A, 'first'], [B, 'last']] as const) {
    const p = pieceAt(w, t);
    const why = p?.type === 'pipe' && (!line.has(k(home(p))) || (alone && what === 'first')) ? notStub(w, line, p, fluid) : undefined;
    if (!why) continue;
    const where = `the pipe on the ${what} tile ${t.x},${t.y}`, carries = fluid ? `, this line carries ${fluid}` : '';
    const said = why.neighbour ? `is joined to the ${why.neighbour.name} at ${why.neighbour.x0},${why.neighbour.y0}`
      : why.port ? `leads to a port of the ${why.port.name} at ${why.port.x0},${why.port.y0} for ${why.other}${carries}` : `holds ${why.other}${carries}`;
    return { at: t, reason: `${where} ${said}: never joined` };
  }
  return undefined;
}

/** Foreign pipes named in a refusal, at most this many and no farther than this from an end. */
const BLOCKERS = 4, BLOCKER_REACH = 5;
/** For no way at all: the pipes of other fluids nearest the two ends, taken in turns, and what to do. Empty when there are none. */
function blockersSaid(w: Pieces, line: Map<string, Piece>, ends: Pos[], fluid: string | undefined): string {
  const foreign = [...w.values()].filter((p) => isPipe(p) && !!p.fluid && p.fluid !== fluid && !line.has(k(home(p))));
  const lists = ends.map((t) => foreign.filter((p) => gap(home(p), t) <= BLOCKER_REACH).sort((a, b) => gap(home(a), t) - gap(home(b), t)));
  const found = new Set<Piece>();
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (l[i] && found.size < BLOCKERS) found.add(l[i]!);
  const one = !w.tap && new Set([...found].map((p) => p.fluid)).size === 1;
  return found.size ? `. Blocking: ${[...found].map((p) => `${p.name} at ${p.x0},${p.y0} (${p.fluid})`).join(', ')}. Those are lines of other fluids: leave them standing${one ? HINT : ''}` : '';
}
/** Reach no pipe-to-ground has: a way that opens with it was stopped by something wider than a real pair spans. */
const LONG_REACH = 100;
/** Whether the plan's own rules (rule.dive, reach, axis, a free landing tile) let a pipe-to-ground pair leave the first tile (step 1) or
 *  come into the last (step -1), over taken tiles beside it. */
function tunnels(ground: Ground, t: Pos, rule: PipeEndRule | undefined, step: 1 | -1, reach: number): boolean {
  return !!rule && rule.dive.some((d) => {
    const v = vec(d), axis = v.x ? UNDER_EW : UNDER_NS;
    for (let n = 0; n <= reach + 1; n++) {
      const cell = cellAt(ground, { x: t.x + v.x * n * step, y: t.y + v.y * n * step });
      if (cell & axis) return false;
      if (n >= 2 && !(cell & TAKEN)) return true;
    }
    return false;
  });
}
/** For no way at all, one sentence on what stops it, from the land the plan has looked at: an end with every tile beside it taken and no
 *  pipe-to-ground able to leave or reach it;
 *  else something wider than a pair spans (a way opens with a longer one); else lines of other fluids (a way opens without them). */
function whySaid(w: Pieces, line: Map<string, Piece>, ground: Ground, A: Pos, B: Pos, fluid: string | undefined, o: RouteOptions): string {
  for (const [t, what] of [[B, 'last'], [A, 'first']] as const) {
    const by: string[] = [];
    for (const d of DIRS) {
      const n = { x: t.x + vec(d).x, y: t.y + vec(d).y }, cell = cellAt(ground, n), p = pieceAt(w, n);
      if (cell & TAKEN) by.push(`${d} ${p ? `${p.name}${p.fluid ? ` holding ${p.fluid}` : ''}` : cell === UNKNOWN ? 'uncharted land' : cell & BELTS ? 'a belt' : 'something with no fluid'}`);
    }
    if (by.length === DIRS.length && !(o.underground && tunnels(ground, t, what === 'first' ? o.first : o.last, what === 'first' ? 1 : -1, o.underground))) return `The ${what} tile ${k(t)} is enclosed: every tile beside it is taken (${by.join(', ')})`;
  }
  const foreign = new Set([...w.values()].filter((p) => isPipe(p) && !!p.fluid && p.fluid !== fluid && !line.has(k(home(p)))));
  const free = copyGround(ground);
  for (const p of foreign) for (const t of [home(p), ...DIRS.map((d) => ({ x: p.x0 + vec(d).x, y: p.y0 + vec(d).y }))]) {
    const x = t.x - free.x, y = t.y - free.y, on = pieceAt(w, t);
    if (x < 0 || y < 0 || x >= free.w || y >= free.h) continue;
    if (on === p) free.cells[y * free.w + x]! &= ~TAKEN;
    // beside a foreign line only: nothing else with a fluid box there keeps a plain pipe off
    if (DIRS.every((d) => { const q = pieceAt(w, { x: t.x + vec(d).x, y: t.y + vec(d).y }); return !q || foreign.has(q); })) free.cells[y * free.w + x]! &= ~BESIDE;
  }
  const cut = routeBelt(A, B, free, o).ok ? [...new Set([...foreign].map((p) => p.fluid))].join(', ') : '';
  const span = `${o.underground} tiles between its ends`;
  if (o.underground && routeBelt(A, B, ground, { ...o, underground: LONG_REACH }).ok) return `${cut ? `The lines of other fluids across the way (${cut}) are` : 'What is across the way is'} wider than a pipe-to-ground reaches (${span})`;
  if (!cut) return 'The plan cannot tell why';
  return `The way is cut by lines of other fluids (${cut}): ${o.underground ? `pipe-to-ground pairs (${span}) were tried and none gets under them from the free tiles there` : 'no pipe-to-ground is known, so none was tried'}`;
}
const sentence = (why: (() => string) | undefined): string => (why ? `. ${why()}` : '');
/** The reason for no way, with the foreign pipes in place of the single thing in the way. */
const noWay = (reason: string, w: Pieces, line: Map<string, Piece>, ends: Pos[], fluid: string | undefined): string => {
  const said = reason.startsWith('no way for a pipe') ? blockersSaid(w, line, ends, fluid) : '';
  return said ? reason.split(/; in the way: | \(tried /)[0] + said : reason;
};

/** A piece joined to the line that is not of it: it holds another fluid. A machine or tank at an end is there to be joined. */
function joinedForeign(w: Pieces, line: Map<string, Piece>, fluid: string | undefined, ends: Pos[]): { piece: Piece; at: Pos } | undefined {
  for (const [key, p] of line) for (const c of p.conns) {
    if (!c.to) continue;
    const q = pieceAt(w, c.to);
    if (!q || line.has(k(home(q)))) continue;
    // a machine or tank holds a fluid per connection: the one that touches this piece counts
    const theirs = isPipe(q) ? q.fluid : connAt(q, home(p))?.fluid;
    if (!theirs || theirs === fluid) continue;
    if (!isPipe(q) && ends.some((e) => k(e) === key)) continue;
    return { piece: { ...q, fluid: theirs }, at: c.to };
  }
  return undefined;
}

/** The pieces of a remembered path that are this line: those built before, and those joined to the start through the path. */
function lineOf(w: Pieces, entries: PlanEntry[], built: number, fluid: string | undefined): Map<string, Piece> {
  const line = new Map<string, Piece>();
  let joined = true;
  entries.forEach((e, i) => {
    const p = stands(w, e);
    const prev = i ? line.get(k(tileOf(entries[i - 1]))) : undefined;
    joined &&= !!p && (i === 0 || !!prev?.conns.some((c) => c.to && covers(p, c.to)));
    if (p && (i < built || joined) && (!p.fluid || p.fluid === fluid || i < built)) line.set(k(home(p)), p);
  });
  return line;
}

/** Why the tiles of these entries that are not of the line cannot be built on as planned: something stands there, or a foreign connection leads there.
 *  joins: the end pipes the line may join. */
function trouble(w: Pieces, entries: PlanEntry[], line: Map<string, Piece>, from: number, to: number, joins: Pos[]): { at: Pos; piece: Piece } | undefined {
  for (let i = from; i < to; i++) {
    const t = tileOf(entries[i]);
    if (line.has(k(t))) continue;
    const on = pieceAt(w, t);
    if (on && joins.some((j) => k(j) === k(t))) continue;
    if (on) return { at: home(on), piece: on };
    if (i === 0 || i === entries.length - 1) continue; // the ends are there to join
    // a pipe-to-ground joins only at its mouth: what stands on its other sides is no trouble
    const e = entries[i]!, mouth = e.name === PIPE_UNDER && e.direction ? { x: t.x + vec(e.direction).x, y: t.y + vec(e.direction).y } : undefined;
    for (const [key, p] of w) if (!line.has(key) && !ofTap(w, p) && !joins.some((j) => covers(p, j)) && (!mouth || covers(p, mouth)) && p.conns.some((c) => !c.under && k(c.at) === k(t))) return { at: home(p), piece: p };
  }
  return undefined;
}
const named = (x: { at: Pos; piece: Piece }) => `the ${x.piece.name}${x.piece.fluid ? ` holding ${x.piece.fluid}` : ''} at ${x.at.x},${x.at.y}`;
const joinedSaid = (w: Pieces, x: { at: Pos; piece: Piece }) => `the line is joined to ${named(x)}, which is not of this line: it may be a working line, leave it standing${w.tap ? '' : HINT}`;

/** What an end tile allows: a plain pipe there joins all four neighbours. side: the first tile's pipe-to-ground runs away from what it
 *  meets, the last tile's towards it. */
function endRule(w: Pieces, line: Map<string, Piece>, t: Pos, fluid: string | undefined, side: 'first' | 'last'): PipeEndRule {
  const rule: PipeEndRule = { dive: [], tight: false };
  if (pieceAt(w, t)) return rule;
  for (const d of DIRS) {
    const n = { x: t.x + vec(d).x, y: t.y + vec(d).y }, p = pieceAt(w, n), c = p && connAt(p, t);
    if (!p || !c) continue;
    const theirs = isPipe(p) ? p.fluid : c.fluid;
    const out = !line.has(k(home(p)));
    // with a fluid named, an empty pipe or tank of another line is joined only when it is a lone stub
    const strange = !!w.tap && !theirs && (isPipe(p) || p.type === 'storage-tank') && !!notStub(w, line, p, fluid);
    if (out && (strange || (theirs && fluid && theirs !== fluid))) rule.tight = true;
    else rule.dive.push(side === 'first' ? opposite(d) : d);
  }
  return rule;
}
const rulesFor = (w: Pieces, line: Map<string, Piece>, A: Pos, B: Pos, fluid: string | undefined): Pick<RouteOptions, 'first' | 'last'> =>
  ({ first: endRule(w, line, A, fluid, 'first'), last: endRule(w, line, B, fluid, 'last') });

/** Follows the standing line from the start tile through pipes and pipe-to-ground holding its fluid or none. */
async function followLine(h: RouteHands, w: Pieces, start: Pos, fluid: string | undefined): Promise<Map<string, Piece>> {
  const line = new Map<string, Piece>(), queue = [start], looked: Pos[] = [start];
  while (queue.length) {
    const t = queue.pop()!;
    // the land round a tile is looked at when the last look may not have reached it
    if (!looked.some((c) => Math.abs(c.x - t.x) <= 12 && Math.abs(c.y - t.y) <= 12)) { await lookPipes(h, boxAround([t], 24), w); looked.push(t); }
    const p = pieceAt(w, t);
    if (!p || line.has(k(home(p))) || !isPipe(p) || (p.fluid && p.fluid !== fluid)) continue;
    line.set(k(home(p)), p);
    for (const c of p.conns) if (c.to) queue.push(c.to);
    if (line.size > PIPE_MAX_RUN * 2) break;
  }
  return line;
}

/** Open ends of the line tried for a way out. */
const ENDS_TRIED = 6;

/** Where the line can go on, nearest the goal first: the open piece, and the first tile of what is added. */
function openEnds(w: Pieces, line: Map<string, Piece>, goal: Pos): { ends: { tail: Pos; start: Pos }[]; reason: string; /** A pipe-to-ground without its pair. */ lone?: Piece } {
  const open = [...line.values()].filter((p) => p.conns.some((c) => !c.to)).sort((a, b) => gap(home(a), goal) - gap(home(b), goal));
  const ends: { tail: Pos; start: Pos }[] = [];
  let reason = '', lone: Piece | undefined;
  for (const p of open) {
    const tail = home(p);
    if (p.type === 'pipe') {
      // a pipe with a fluid thing on every side has no way out
      if (p.conns.some((c) => !c.to && !pieceAt(w, c.at))) ends.push({ tail, start: tail });
    } else {
      const mouth = p.conns.find((c) => !c.under && !c.to);
      if (mouth && p.conns.some((c) => c.under && c.to)) ends.push({ tail, start: mouth.at });
      else if (!p.conns.some((c) => c.under && c.to)) lone ??= p;
      // only an own piece that joins nothing is ever said to be picked up
      if (lone === p) reason ||= `the line ends in a pipe-to-ground without its pair at ${tail.x},${tail.y}: ${p.mine && loneStub(w, p) ? 'pick it up, then call again' : 'leave it standing'}`;
    }
    if (ends.length >= ENDS_TRIED) break;
  }
  return { ends, reason: reason || 'the standing line has no open end to go on from', ...(lone ? { lone } : {}) };
}

// ---------- the way ----------

/** What stands on a tile that stopped a way, and the fluid things beside it. Read where the land was just looked at. */
export const WHAT = `local P = game.get_player(A.player)
${CHARTED}local s = P.surface
local skip = {resource = true, ['item-entity'] = true, corpse = true, ['character-corpse'] = true, ['entity-ghost'] = true, ['tile-ghost'] = true, fish = true, character = true}
local function things(x, y)
  local out = {}
  for _, e in ipairs(s.find_entities_filtered{area = {{x + 0.1, y + 0.1}, {x + 0.9, y + 0.9}}}) do
    local m = e.prototype.collision_mask
    if not skip[e.type] and m and next(m.layers) and shown(e) then
      local f = e.fluids_count > 0 and e.get_fluid(1)
      out[#out + 1] = {name = e.name, x = math.floor(e.position.x), y = math.floor(e.position.y), fluid = f and f.name or nil, box = e.fluids_count > 0 or nil}
    end
  end
  return out
end
local x, y = A.x, A.y
if not P.force.is_chunk_charted(s, {math.floor(x / 32), math.floor(y / 32)}) then return '{}' end
local beside = {}
for _, q in ipairs({{0, -1}, {1, 0}, {0, 1}, {-1, 0}}) do
  for _, t in ipairs(things(x + q[1], y + q[2])) do if t.box then beside[#beside + 1] = t end end
end
local tile = s.get_tile(x, y)
-- shallow water and wetland have water_tile only: a player walks there, nothing is built
local wet = tile.collides_with('water_tile') and not tile.collides_with('lava_tile')
return helpers.table_to_json({on = things(x, y), beside = beside, ground = (wet or tile.collides_with('player')) and tile.name or nil, water = wet or nil})`;
export type Stands = { name: string; x: number; y: number; fluid?: string };
/** The words for what stands on or beside a tile. A read that fails is said, not swallowed. say: the caller's own words from the thing on
 *  the tile and the ground nothing is built on (route_belt, for a taken end). */
export async function whatStands(h: Pick<RouteHands, 'bridge' | 'name'>, t: Pos, say?: (on?: Stands, ground?: string) => string): Promise<string> {
  const of = (e: Stands) => `${e.name}${e.fluid ? ` holding ${e.fluid}` : ''} at ${e.x},${e.y}`;
  try {
    const r = await query(h.bridge, WHAT, { player: h.name, x: t.x, y: t.y }) as { on?: unknown; beside?: unknown; ground?: string; water?: boolean };
    const on = listOf<Stands>(r.on)[0], by = listOf<Stands>(r.beside)[0];
    if (say) return say(on, r.ground);
    if (on) return of(on);
    if (r.ground) return r.water ? `water (${r.ground}) at ${t.x},${t.y}` : `${r.ground} at ${t.x},${t.y}`;
    if (by) return `${t.x},${t.y}, beside the ${of(by)}`;
    return `${t.x},${t.y} (nothing seen there: uncharted, kept for a ready base, or not to be built on)`;
  } catch (e) {
    return `${t.x},${t.y} (what stands there could not be read: ${e instanceof Error ? e.message : String(e)})`;
  }
}

/** Plans from a tile to the other end over land looked at now. own: the standing piece the new way goes on from. crosses: the groups of a
 *  ready base that still need ground it lies on, when no way keeps off it. */
async function plan(h: RouteHands, A: Pos, B: Pos, reach: number, rules: Pick<RouteOptions, 'first' | 'last'>, own?: Pos, /** End pipes to join. */ joins: Pos[] = [], /** Standing pieces of the named fluid: the way may go beside them. */ beside: Pos[] = [], /** What was read, for the sentence on no way. */ seen?: { world: Pieces; line: Map<string, Piece>; fluid: string | undefined }): Promise<{ ok: true; route: Route; crosses: string[] } | { ok: false; reason: string; /** The end tile that is taken. */ at?: Pos; /** No way at all: what stops it, worked out when asked. */ why?: () => string }> {
  let why = '', stop: Pos | undefined, atEnd = false;
  /** The reason with the tile and thing that stopped the way, and whether a pipe-to-ground was tried. */
  const told = async () => (stop && !why.includes(NOT_CHARTED) ? `${why}; in the way: ${await whatStands(h, stop)}${atEnd ? '' : reach ? `. Pipe-to-ground pairs (at most ${reach - 1} tiles between the ends) were tried` : '. No pipe-to-ground is known, so none was tried'}` : why);
  const kept = await reservedGround(h, [A, B], { reach }), looked: Ground[] = [];
  for (const keep of kept ? [kept, undefined] : [undefined]) {
    for (const [n, grow] of MARGINS.entries()) {
      if (!looked[n]) {
        const g = await lookGround(h, boxAround([A, B], grow), undefined, { ends: [A, B], reach, ...(own || joins.length || beside.length ? { own: [...(own ? [own] : []), ...joins, ...beside] } : {}) });
        if (!g.ok) return g;
        for (const t of [...(own && k(own) === k(A) ? [A] : []), ...joins]) g.ground.cells[(t.y - g.ground.y) * g.ground.w + t.x - g.ground.x] = 0;
        looked[n] = g.ground;
      }
      const ground = keep ? keep.on(looked[n]!) : looked[n]!, o = { pipe: true, underground: reach ? reach - 1 : 0, ...rules };
      // first with single pipes at both ends; only then may a pipe-to-ground begin or end the run where what it meets is known
      const plain = (e?: PipeEndRule) => e && (e.tight ? e : { dive: [], tight: false });
      let r = routeBelt(A, B, ground, { ...o, first: plain(rules.first), last: plain(rules.last) });
      if (!r.ok && !r.at && (rules.first?.dive.length || rules.last?.dive.length)) r = routeBelt(A, B, ground, o);
      if (r.ok) return { ok: true, route: r, crosses: kept?.under(r.entities) ?? [] };
      why = uncharted(ground, A, B, o) ?? r.reason.replace('a belt', 'a pipe').replace(': allow undergrounds', '');
      stop = r.blocked ?? r.at;
      atEnd = !!r.at;
      if (r.at && !why.includes(NOT_CHARTED)) return { ok: false, reason: await told(), at: r.at }; // an end that is taken stays taken
    }
  }
  const reason = await told(), ground = looked.filter(Boolean).at(-1), o = { pipe: true, underground: reach ? reach - 1 : 0, ...rules };
  // only for a way the search did not find: not for uncharted land, nor for one tile that may not hold a pipe
  if (!ground || !why.startsWith('no way for a pipe from')) return { ok: false, reason };
  const w = seen?.world;
  return { ok: false, reason, ...(w ? { why: () => whySaid(w, seen.line, ground, A, B, seen.fluid, o) } : {}) };
}

/** Tiles tried with a plan for another end. */
const OTHER_ENDS = 3;

/** For an end tile that is taken: the one next call. Another end that has a way, checked by planning it: a machine gives its free ports, a
 *  pipe-to-ground the tile at its mouth, anything that is no fluid thing the free tiles beside it. A dry or wet pipe whose run has one fluid is ended on by naming it. A pipe of
 *  another line gets no tile: it stays, and the pipe ends elsewhere. With none, only what stands there is said: nothing is ever to be
 *  picked up but a lone stub. */
async function otherEnd(h: RouteHands, w: Pieces, at: Pos, other: Pos, end: 'first' | 'last', fluid: string | undefined, reach: number, line: Map<string, Piece>, own?: Pos): Promise<string> {
  await lookPipes(h, boxAround([at], 16), w);
  const on = pieceAt(w, at), machine = on && !isPipe(on) ? on : undefined, pipe = on && isPipe(on) ? on : undefined;
  const arg = end === 'first' ? 'from' : 'to';
  const call = (t: Pos) => `call route_pipe with ${arg}_x ${t.x + 0.5}, ${arg}_y ${t.y + 0.5}`;
  /** Plans with this tile as the end. named: the fluid the next call names, to end on a standing pipe of it. */
  const way = async (t: Pos, want: string | undefined, named?: string) => {
    const [A, B] = end === 'first' ? [t, other] : [other, t], tap = w.tap;
    w.tap = named ?? tap;
    try { return (await plan(h, A, B, reach, rulesFor(w, line, A, B, want), own, joinsAt(w, line, [A, B], want), tapped(w))).ok; } finally { w.tap = tap; }
  };
  // the pipe there is ended on when the call names the one fluid of its run
  if (pipe?.type === 'pipe' && !w.tap) {
    const r = runOf(w, pipe), all = [...new Set([...r.ports, ...r.held])];
    if (all.length === 1) {
      const f = all[0]!;
      w.tap = f;
      const joins = ofTap(w, pipe);
      w.tap = undefined;
      if (joins && await way(at, f, f)) return `. Next: call route_pipe with the same ends and fluid "${f}": it ends on that pipe`;
    }
  }
  if (pipe && loneStub(w, pipe) && pipe.fluid && fluid && pipe.fluid !== fluid) return `. Next: pick up the ${pipe.name} at ${k(home(pipe))} (pick_up_entity), then call route_pipe with the same ends`;
  /** The line a taken pipe belongs to, when it is not this one: it stays. */
  const theirLine = pipe && (pipe.type === 'pipe' ? foreignRun(w, pipe, fluid) ?? 'another line' : foreignRun(w, pipe, fluid ?? pipe.fluid));
  const belongs = !theirLine ? '' : theirLine === 'another line' ? '. The pipe there is part of a line: leave it standing' : `. The line there belongs to ${theirLine}: leave it standing`;
  // a tile beside another line would only be a stub that joins nothing: no tile is named
  if (theirLine) return `${belongs} and end the pipe elsewhere, at a port or pipe of your own fluid`;
  // a pipe-to-ground joins only at its mouth
  const tiles = machine ? machine.conns.filter((c) => !c.under).map((c) => ({ t: c.at, want: fluid ?? c.fluid, port: c.fluid }))
    : pipe ? pipe.conns.filter((c) => !c.under).map((c) => ({ t: c.at, want: fluid ?? pipe.fluid, port: undefined }))
    : DIRS.map((d) => ({ t: { x: at.x + vec(d).x, y: at.y + vec(d).y }, want: fluid, port: undefined }));
  const fits = tiles.filter((c) => !fluid || !c.port || c.port === fluid).sort((a, b) => gap(a.t, other) - gap(b.t, other));
  /** Why the first port that cannot be ended on cannot. */
  let blocked = '', tried = 0;
  for (const { t, want, port } of fits) {
    if (k(t) === k(other)) continue;
    const at1 = `. Its port at ${k(t)}`, there = pieceAt(w, t);
    if (there) {
      // a port that has its pipe already: the line ends on that pipe
      if (machine && want && there.type === 'pipe' && (!there.fluid || there.fluid === want) && await way(t, want, want)) return `. Next: ${call(t)} and fluid "${want}": the ${want} pipe on that port of the ${machine.name}`;
      blocked ||= `${at1} is taken by the ${there.name} at ${k(home(there))}${there.fluid ? ` holding ${there.fluid}` : ''}`;
      continue;
    }
    let theirs: string | undefined;
    const feeds = [...w.values()].find((p) => p.conns.some((c) => {
      if (c.under || k(c.at) !== k(t)) return false;
      // nothing of another fluid may lead to the tile
      theirs = isPipe(p) ? p.fluid ?? (want ? foreignRun(w, p, want) : undefined) : c.fluid;
      return !!theirs && theirs !== want;
    }));
    if (feeds) { blocked ||= `${at1} is reached by the ${theirs ?? 'line'} of the ${feeds.name} at ${k(home(feeds))}: never joined`; continue; }
    const seen = await query(h.bridge, WHAT, { player: h.name, x: t.x, y: t.y }) as { on?: unknown; beside?: unknown; ground?: string };
    const stands = listOf<Stands>(seen.on)[0];
    if (stands) { blocked ||= `${at1} is blocked by the ${stands.name} at ${k(stands)}`; continue; }
    if (!seen.beside || seen.ground) { blocked ||= `${at1} cannot be built on`; continue; }
    if (++tried > OTHER_ENDS) break;
    if (!await way(t, want)) { blocked ||= `${at1} has no way from ${k(other)}`; continue; }
    const what = machine ? `a free port of the ${machine.name}${port ? ` (${port})` : ''}` : pipe ? `beside it, where a pipe joins its ${pipe.fluid ?? 'empty line'}` : 'the free tile beside it';
    return `. Next: ${call(t)} (${what}: there is a way to it)`;
  }
  return machine ? blocked || `. The ${machine.name} has no port${fluid ? ` for ${fluid}` : ''}` : '';
}

/** The pipe-to-ground pieces of a path that stand without the other end of their pair, by index. */
export function loneEnds(l: PlanEntry[], up: (e: PlanEntry) => boolean): number[] {
  return l.flatMap((_, i) => (opensPair(l, i) && up(l[i]) !== up(l[i + 1]) ? [up(l[i]) ? i : i + 1] : []));
}

/** When a way would be there were the unknown land free: where it first enters that land. */
function uncharted(g: Ground, A: Pos, B: Pos, o: { pipe: boolean; underground: number }): string | undefined {
  const free = copyGround(g);
  free.cells.forEach((c, i) => { if (c === UNKNOWN) free.cells[i] = 0; });
  const r = routeBelt(A, B, free, o);
  if (!r.ok) return undefined;
  const way = r.entities.map(tileOf);
  for (let i = 0, t = way[0]; i < way.length;) {
    if (cellAt(g, t) === UNKNOWN) return `no way over the charted land: ${t.x},${t.y} on the way is ${NOT_CHARTED}`;
    if (k(t) === k(way[i])) i++;
    if (i < way.length) t = { x: t.x + Math.sign(way[i].x - t.x), y: t.y + Math.sign(way[i].y - t.y) };
  }
  return undefined;
}

/** The path as one: what is kept of the old one, and the new part (its first entry dropped when that piece stands already). */
function joinRoute(kept: PlanEntry[], r: Route, tail: Pos | undefined): Route {
  const add = tail && k(tileOf(r.entities[0])) === k(tail) && kept.length ? r.entities.slice(1) : r.entities;
  const entities = [...kept, ...add];
  return { ...r, entities, length: tilesAlong(entities) + 1, undergrounds: Math.floor(entities.filter((e) => e.name === PIPE_UNDER).length / 2), bill: billOf(entities) };
}
/** Tiles from one entry of a path to its end. */
const tilesAlong = (l: PlanEntry[], from = 0): number => l.slice(from + 1).reduce((n, e, i) => n + gap(tileOf(e), tileOf(l[from + i])), 0);
/** The longest unbroken stretch of pieces: what a player cannot walk across. */
export const longestWall = (l: PlanEntry[]): number => l.reduce((a, e, i) => { const run = i && gap(tileOf(e), tileOf(l[i - 1])) === 1 ? a.run + 1 : 1; return { run, max: Math.max(a.max, run) }; }, { run: 0, max: 0 }).max;

export type PipeOptions = { from: Pos; to: Pos; /** The fluid this line is to carry: standing pipes, tanks and ports of it are of the line. */ fluid?: string; dryRun?: boolean; maxSeconds?: number; signal?: AbortSignal; now?: () => number; /** Tests only. */ build?: typeof buildParts };
type Kept = Route & { built?: number; fluid?: string; began?: Pos };
type PipeSummary = {
  /** The piece of the standing line the way goes on from, when no remembered path gave it: not always the tile asked for. */ began_at?: Pos;
  tiles?: number; turns?: number; pairs?: number; needs?: Record<string, number>; missing?: Record<string, number>;
  /** It lies on ground that a group of a ready base still needs. */ crosses?: string;
  /** An end lies beside an open end of a line of a ready base: the right tile. */ beside?: string;
  /** Ends of pairs that could not be finished, taken up again. */ taken_up?: Pos[];
  /** A dry run: the pipe-to-ground pairs it would place, entrance and exit (the first TUNNELS). */ tunnels?: string[];
  /** Iron plates for everything needed, and for what the bag lacks. */ iron_plates?: { all: number; missing: number };
  from_end?: PipeEnd; to_end?: PipeEnd;
  /** Tiles still to get a piece (those passed underground are free), and the longest unbroken stretch of pieces. */ surface_tiles?: number; longest_wall?: number;
  placed: Record<string, number>; already: number; cleared: Record<string, number>; failed: Problem[]; seconds: number;
};
export type PipeResult = ({ ok: true; interrupted?: StopReason; next?: string } & PipeSummary) | ({ ok: false; reason: string; next?: string } & PipeSummary);

/** Lone ends of its own line one call takes up before it plans on. */
const LONE_TRIED = 3;

/** Pairs a dry run lists. */
const TUNNELS = 20;
const tunnelsOf = (l: PlanEntry[]): string[] => l.flatMap((e, i) => (opensPair(l, i) ? [`${k(tileOf(e))} to ${k(tileOf(l[i + 1]!))}`] : [])).slice(0, TUNNELS);

/** Ends of a pipe that lie beside an open end of a line of a ready base and join nothing, with the right tile. */
async function pipeBeside(h: RouteHands, ends: Pos[], route: Route, w: Pieces, line: Map<string, Piece>): Promise<string | undefined> {
  const at = (key: string) => h.looks.memory.recall<Pos>(KIND, key, { tick: 0, wall: 0 })?.value;
  const loose = ends.filter((t) => ![...w].some(([key, p]) => !line.has(key) && connAt(p, t)));
  return endsBeside(at, (await h.self()).surface, loose, false).filter((e) => !pieceAt(w, e.right) && !route.entities.some((x) => k(tileOf(x)) === k(e.right))).map(besideSaid).join('; ') || undefined;
}

export async function layPipe(h: RouteHands, o: PipeOptions): Promise<PipeResult> {
  const now = o.now ?? Date.now, t0 = now(), deadline = t0 + (o.maxSeconds ?? PIPE_MAX_SECONDS) * 1000;
  const b: Built = { placed: {}, already: 0, turned: 0, failed: [], cleared: {}, stop: null };
  let route: Route | undefined, missing: Record<string, number> = {}, iron: { all: number; missing: number } | undefined, surface: number | undefined;
  let ends: { from_end: PipeEnd; to_end: PipeEnd } | undefined;
  /** How many entries of the route stand, counted from the start. */
  let done = 0;
  let began: Pos | undefined, crosses: string | undefined, beside: string | undefined;
  const takenUp: Pos[] = [];
  const summary = (): PipeSummary => ({
    ...(began ? { began_at: began } : {}), ...(crosses ? { crosses } : {}), ...(beside ? { beside } : {}), ...(takenUp.length ? { taken_up: takenUp } : {}),
    ...(route ? { tiles: route.length, turns: route.turns, pairs: route.undergrounds, needs: route.bill, surface_tiles: surface, longest_wall: longestWall(route.entities) } : {}),
    ...(route && o.dryRun ? { tunnels: tunnelsOf(route.entities) } : {}),
    ...(Object.keys(missing).length ? { missing } : {}), ...(iron ? { iron_plates: iron } : {}), ...ends,
    placed: b.placed, already: b.already, cleared: b.cleared, failed: b.failed, seconds: Math.round((now() - t0) / 100) / 10,
  });
  const signal = o.signal ?? runningSignal();
  /** What is left and where it goes on from, for a result that stops short. */
  const goOn = (): string => {
    if (!route || done >= route.entities.length) return 'call route_pipe again with the same ends, it goes on';
    const t = tileOf(route.entities[Math.max(0, done - 1)]), left = done ? tilesAlong(route.entities, done - 1) : route.length;
    return `${left} tiles left: call route_pipe again with the same ends, it goes on from ${t.x},${t.y}`;
  };
  const stopped = (why: StopReason): PipeResult => ({
    ok: true, interrupted: why, ...summary(),
    next: `${why === 'chat' ? 'stopped for a chat line: answer it, then' : `stopped (${STOP_WORDS[why]}):`} ${goOn()}`,
  });
  // A look or a click that ran into a stop is no failure of its own.
  const fail = (reason: string): PipeResult => (signal?.aborted ? stopped(stopReason(signal)!) : { ok: false, reason, ...summary() });
  try {
    const A = tileOf(o.from);
    let B = tileOf(o.to);
    if (![A.x, A.y, B.x, B.y].every(Number.isFinite)) return fail('from and to need finite coordinates');
    if (Math.abs(A.x - B.x) + Math.abs(A.y - B.y) > PIPE_MAX_RUN) return fail(`the ends are more than ${PIPE_MAX_RUN} tiles apart: lay it in stretches`);
    const c = await h.closeGui();
    if (!c.ok) return fail(c.reason);
    const reach = (await protos(h.bridge, [PIPE_UNDER]))[PIPE_UNDER]?.pipeUnderground ?? 0;
    const key = `pipe:${A.x},${A.y}>${B.x},${B.y}`;
    const old = h.looks.memory.recall<Kept>('route', key, { tick: 0, wall: 0 })?.value;
    const world: Pieces = new Map();
    if (o.fluid) world.tap = o.fluid;
    /** A port at an end that takes another fluid than the named one. */
    const otherPort = (): string | undefined => {
      for (const t of o.fluid ? [A, B] : []) for (const p of world.values()) {
        const f = isPipe(p) ? undefined : connAt(p, t)?.fluid;
        if (f && f !== o.fluid) return `the ${p.name} at ${p.x0},${p.y0} takes or gives ${f} at ${t.x},${t.y}, this line is to carry ${o.fluid}: never joined, end somewhere else`;
      }
      return undefined;
    };
    /** A pipe-to-ground of the named fluid joins at its mouth only: the way ends there. */
    const toMouth = () => {
      const p = pieceAt(world, B);
      if (p?.name === PIPE_UNDER && ofTap(world, p) && !line.has(k(home(p)))) B = p.conns.find((c) => !c.under)?.at ?? B;
    };
    let fluid: string | undefined, built = 0;
    let line = new Map<string, Piece>();
    /** Looks along entries of the path, a part at a time. */
    const lookAlong = async (l: PlanEntry[]) => {
      for (const part of parts(l, PART)) await lookPipes(h, boxAround(part, 2), world);
      for (const key of [...line.keys()]) { const p = world.get(key); if (p) line.set(key, p); else line.delete(key); }
    };
    const remember = async () => h.looks.memory.remember('route', key, { ...route!, built, fluid, began } satisfies Kept, { tick: (await h.self()).tick, wall: now() });

    /** What to do about a taken end, to go behind the reason. A hint that cannot be worked out is left away: the reason stands. */
    const hint = async (at: Pos | undefined, A: Pos, B: Pos, /** The standing piece the way goes on from. */ own?: Pos): Promise<string> => {
      const end = at && k(at) === k(A) ? 'first' : at && k(at) === k(B) ? 'last' : undefined;
      if (!at || !end) return '';
      try {
        return await otherEnd(h, world, at, end === 'first' ? B : A, end, fluid, reach, line, own);
      } catch (e) {
        return `. Another end could not be looked for: ${e instanceof Error ? e.message : String(e)}`;
      }
    };

    /** The standing line as it is now, its path, and a new way where the old one is not free. A reason when it cannot go on. */
    const survey = async (kept: PlanEntry[] | undefined): Promise<string | undefined> => {
      if (kept) {
        await lookAlong(kept);
        fluid = o.fluid ?? endFluid(world, [A, B]) ?? fluid;
        line = lineOf(world, kept, built, fluid);
      }
      if (!kept || !line.size) {
        await lookPipes(h, boxAround([A], 16), world);
        await lookPipes(h, boxAround([B], 16), world);
        const start = pieceAt(world, A);
        fluid = o.fluid ?? endFluid(world, [A, B]) ?? (start && isPipe(start) ? start.fluid : undefined);
        if (start && isPipe(start) && start.fluid && start.fluid !== fluid) return `the pipe on the first tile ${A.x},${A.y} holds ${start.fluid}, ${o.fluid ? 'this line is to carry' : 'the ends give'} ${fluid}: never joined${await hint(A, A, B)}`;
        line = start && isPipe(start) ? await followLine(h, world, A, fluid) : new Map();
        toMouth();
      }
      const wrong = otherPort();
      if (wrong) return wrong;
      const bad = joinedForeign(world, line, fluid, [A, B]);
      if (bad) return joinedSaid(world, bad);
      const refused = foreignEnd(world, line, A, B, fluid, !kept && line.size === 1);
      if (refused) return refused.reason + await hint(refused.at, A, B);
      // an empty line takes the fluid of the pipe it ends on
      fluid ??= joinsAt(world, line, [B], fluid).map((t) => pieceAt(world, t)!.fluid).find(Boolean);
      if (kept && line.size) {
        const hit = trouble(world, kept, line, 0, kept.length, joinsAt(world, line, [A, B], fluid));
        if (!hit) { route = { ...route!, entities: kept }; return undefined; }
      }
      if (!line.size) {
        const p = await plan(h, A, B, reach, rulesFor(world, line, A, B, fluid), undefined, joinsAt(world, line, [A, B], fluid), tapped(world), { world, line, fluid });
        if (!p.ok) return noWay(p.reason, world, line, [A, B], fluid) + sentence(p.why) + await hint(p.at, A, B);
        route = p.route; built = 0; crosses = p.crosses.length ? crossesSaid(p.crosses) : undefined;
        return undefined;
      }
      // go on from the standing line: a remembered path keeps its standing start, else the line's open end
      const stood: PlanEntry[] = [];
      for (const e of kept ?? []) { if (!line.has(k(tileOf(e)))) break; stood.push(e); }
      const goal = pieceAt(world, B);
      if (goal && line.has(k(home(goal)))) { route = { ok: true, entities: [{ name: goal.name, x: B.x + 0.5, y: B.y + 0.5 }], length: 1, turns: 0, undergrounds: 0, bill: {}, cost: 0 }; return undefined; }
      const ends = () => openEnds(world, stood.length ? new Map([[k(tileOf(stood.at(-1)!)), line.get(k(tileOf(stood.at(-1)!)))!]]) : line, B);
      let open = ends();
      // An end of a pair without the other one is no way on: an own one is taken up, and the way goes on from the piece before it. One that
      // a teammate placed stays: it may be half of a pair still being laid.
      for (let n = 0; open.lone?.mine && (!open.ends.length || gap(home(open.lone), B) < gap(open.ends[0]!.tail, B)) && !o.dryRun && n < LONE_TRIED; n++) {
        const t = home(open.lone), r = await takeUp(h, open.lone.name, centre(t));
        if (!r.ok) return `${open.reason} (it could not be picked up: ${r.reason})`;
        takenUp.push(t);
        line.delete(k(t)); world.delete(k(t));
        if (stood.length) stood.pop();
        await lookPipes(h, boxAround([t], 16), world);
        for (const key of [...line.keys()]) { const p = world.get(key); if (p) line.set(key, p); else line.delete(key); }
        if (!line.size) { built = 0; return survey(undefined); }
        open = ends();
      }
      let end = open.ends[0], p: Awaited<ReturnType<typeof plan>> = { ok: false, reason: open.reason };
      let first = '', firstWhy: (() => string) | undefined;
      for (const next of open.ends) {
        end = next;
        p = await plan(h, end.start, B, reach, rulesFor(world, line, end.start, B, fluid), end.tail, joinsAt(world, line, [B], fluid), tapped(world), { world, line, fluid });
        if (p.ok) break;
        if (!first) { first = p.reason; firstWhy = p.why; }
      }
      if (!p.ok) {
        const theirs = open.ends.length && open.lone && !open.lone.mine ? `; ${open.reason}` : '';
        // a taken end stays taken from every open end: only the next call for it is said
        const why = p.at ? first || p.reason : (open.ends.length > 1 ? `${first} (tried ${open.ends.length} open ends of the line)` : first || p.reason) + theirs;
        const hit = kept ? trouble(world, kept, line, 0, kept.length, joinsAt(world, line, [A, B], fluid)) : undefined;
        // planned from the nearest open end of the standing line, as the next call would
        const near = open.ends[0];
        const other = near && p.at && k(p.at) === k(B) ? await hint(p.at, near.start, B, near.tail) : '';
        const blocked = open.ends.length ? noWay(first || p.reason, world, line, [open.ends[0]!.tail, B], fluid) : why;
        if (!p.at && blocked !== (first || p.reason) && open.ends.length) return blocked + sentence(firstWhy) + theirs + other;
        return (hit ? `${named(hit)} is across the way and there is none round it: ${why}` : why) + sentence(p.at ? undefined : firstWhy) + other;
      }
      crosses = p.crosses.length ? crossesSaid(p.crosses) : undefined;
      if (!stood.length) began = end.tail;
      // without a kept start, the piece the new way goes on from is its first entry
      route = joinRoute(stood, p.route, end.tail);
      built = stood.length;
      return undefined;
    };

    if (old) { route = old; fluid = old.fluid; built = old.built ?? 0; began = old.began; }
    // a way to a pipe-to-ground ended at its mouth: so does the same call again
    if (old && o.fluid) B = tileOf(old.entities.at(-1)!);
    const why = await survey(old?.entities);
    if (why) return fail(why);
    const count = () => { let n = 0; while (n < route!.entities.length && stands(world, route!.entities[n]) && (n < built || line.has(k(tileOf(route!.entities[n]))))) n++; return n; };
    done = count();
    beside = await pipeBeside(h, [A, B], route!, world, line);
    // an end pipe that is joined stands already: nothing is needed for it
    const joined = joinsAt(world, line, [A, B], fluid);
    const rest = route!.entities.filter((e) => !line.has(k(tileOf(e))) && !(joined.some((t) => k(t) === k(tileOf(e))) && stands(world, e)));
    surface = rest.length;
    const todo = billOf(rest);
    missing = await lacking(h, todo);
    const [pipe, under] = await query(h.bridge, IRON, {}) as [number, number];
    const plates = (l: Record<string, number>) => Math.ceil((l[PIPE] ?? 0) * pipe + (l[PIPE_UNDER] ?? 0) * under);
    iron = { all: plates(todo), missing: plates(missing) };
    const barred = await intoArea(h, rest);
    if (barred) return fail(barred);
    if (o.dryRun) { await tellCrossing(h, key, crosses, now()); return { ok: true, ...summary() }; }
    if (Object.keys(missing).length) return fail(`not started: the bag is short of ${said(missing)}`);
    const told = await tellCrossing(h, key, crosses, now());
    if (told) return fail(told);
    h.looks.memory.forget(TOLD, key);
    await remember();
    let replans = 0;
    for (let i = 0; i < route!.entities.length;) {
      const part = parts(route!.entities.slice(i), PART)[0];
      if (part.every((e) => line.has(k(tileOf(e))))) { i += part.length; continue; }
      if (signal?.aborted) return stopped(stopReason(signal)!);
      // the part about to be built is looked at again
      await lookAlong(part);
      const bad = joinedForeign(world, line, fluid, [A, B]);
      if (bad) return fail(joinedSaid(world, bad));
      const hit = trouble(world, route!.entities, line, i, i + part.length, joinsAt(world, line, [A, B], fluid));
      if (hit) {
        if (++replans > REPLANS) return fail(`${named(hit)} is in the way, after ${REPLANS} new ways: ${goOn()}`);
        const again = await survey(route!.entities);
        if (again) return fail(again);
        done = count();
        const more = billOf(route!.entities.filter((e) => !line.has(k(tileOf(e)))));
        const short = await lacking(h, more);
        if (Object.keys(short).length) { missing = short; return fail(`a new way round ${named(hit)} needs more: the bag is short of ${said(short)}`); }
        const across = await intoArea(h, route!.entities.filter((e) => !line.has(k(tileOf(e))))) ?? await tellCrossing(h, key, crosses, now());
        if (across) return fail(across);
        await remember();
        i = 0;
        continue;
      }
      const before = b.already + Object.values(b.placed).reduce((n, x) => n + x, 0);
      const lost = b.failed.length;
      await (o.build ?? buildParts)(h, part, { deadline, now, signal, into: b, size: PART, leaveOut: true });
      const gaps = new Set(b.failed.slice(lost).map((f) => k(tileOf(f.position))));
      const first = part.findIndex((e) => gaps.has(k(tileOf(e))));
      const stood = first >= 0 ? first : Math.min(part.length, b.already + Object.values(b.placed).reduce((n, x) => n + x, 0) - before);
      // past a part left out, the count of what stands from the start goes no further
      if (done >= i) { done = i + stood; built = Math.max(built, done); }
      for (const e of part.slice(0, stood)) line.set(k(tileOf(e)), { name: e.name, type: e.name, d: 0, x0: tileOf(e).x, y0: tileOf(e).y, x1: tileOf(e).x, y1: tileOf(e).y, conns: [] });
      await remember().catch(() => {});
      if (b.stop) break;
      // the pieces just built are read, so their joins are checked with the next part
      await lookAlong(part);
      for (const e of part) { const p = stands(world, e); if (p) line.set(k(home(p)), p); }
      fluid ??= endFluid(world, [A, B]);
      i += part.length;
    }
    if (b.stop?.interrupted) return stopped(b.stop.interrupted);
    // A pair is built whole or not at all: an end whose other end could not be built is taken up again.
    if (b.stop || b.failed.length) {
      await lookAlong(route!.entities);
      for (const i of loneEnds(route!.entities, (e) => !!stands(world, e))) {
        if (!stands(world, route!.entities[i]!)?.mine) continue; // a teammate's
        const e = route!.entities[i]!, r = await takeUp(h, e.name, { x: e.x, y: e.y });
        if (r.ok) { takenUp.push(tileOf(e)); line.delete(k(tileOf(e))); done = Math.min(done, i); built = Math.min(built, i); }
      }
      await remember().catch(() => {});
    }
    // What counts is what stands: the whole path is looked at again.
    await lookAlong(route!.entities);
    const gone = route!.entities.filter((e) => !stands(world, e));
    if (gone.length) {
      const total = route!.entities.length, first = route!.entities.indexOf(gone[0]);
      done = Math.min(done, first);
      const next = b.stop ? `${b.stop.reason}, ${goOn()}` : goOn();
      const why = leftOut(b.failed) || b.stop?.reason || `${gone[0].name} at ${tileOf(gone[0]).x},${tileOf(gone[0]).y} does not stand`;
      return { ok: false, reason: `${total - gone.length} of ${total} parts stand, ${gone.length} missing: ${why} (${next})`, next, ...summary() };
    }
    // the ends are shown again (the walk may have left them off screen), then read
    const at: PipeEnd[] = [];
    for (const t of [A, B]) {
      const s = await showBox(h, boxAround([t], 16));
      if (!s.ok) return fail(`built, but the ends could not be looked at: ${s.reason}`);
      at.push(await pipeEnd(h, t, route!.entities));
    }
    // what the last part joined, now that all of it stands
    await lookAlong(route!.entities);
    const bad = joinedForeign(world, line, fluid, [A, B]);
    ends = { from_end: at[0], to_end: at[1] };
    if (bad) return fail(`built, but the line is joined to ${named(bad)}, which is not of this line: it may be a working line, leave it standing`);
    return { ok: true, ...summary() };
  } catch (e) {
    await h.releaseAll().catch(() => {});
    await h.clearCursor().catch(() => {});
    if (e instanceof Cancelled) return stopped(stopReason(signal) ?? e.why);
    const m = e instanceof Error ? e.message : String(e);
    return fail(/no character|character is nil|nil value/i.test(m) ? 'no character' : `error: ${m}`);
  }
}
