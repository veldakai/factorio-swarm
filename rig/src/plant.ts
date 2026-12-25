// The steam plant as the open map and the hovered boilers show it, read only: boilers with their water, steam and fuel, engines, offshore
// pumps, and the pipe runs from boilers and pumps with their open ends. And plain code that says why a boiler makes no steam: it faces the
// wrong way, a gap in the pipe, no pump, no fuel. Used by fix_power and rebuild_losses.
import type { Bridge } from './bridge.ts';
import { CHARTED, query, type Box, type Pos } from './senses.ts';
import { DIR_NUM, dirOf, opposite } from './build.ts';

/** Pieces of pipe one read follows, and open ends one run lists. */
const MAX_PIECES = 4000, MAX_ENDS = 300;
/** The longest gap in a straight pipe that is taken for one (tiles). */
export const GAP_TILES = 12;
/** No boiler is turned while a part of a plant is missing this near (tiles, to either side) to it or its engine. */
export const NEAR_TILES = 6;

/** Of a boiler or engine: the first ghost of a part of a plant within NEAR_TILES. edge: the map shown ends nearer than that. */
type Round = { ghost?: Pos & { name: string }; edge?: boolean };

/** Where a fluid connection leads: the tile outside the thing, the step that way, and what is joined there. */
export type Port = Pos & { dx: number; dy: number; to?: string; /** Nothing is joined, but a ghost of this lies there. */ ghost?: string };
export type Boiler = Pos & Round & { name: string; direction: number; box: Box; status?: string; /** Pieces of fuel in it (one burning counts); absent when it burns none. */ fuel?: number; /** The belt an inserter feeds it from. */ belt?: Pos & { /** Of that inserter. */ status?: string }; water: number; steam: number; ports: Port[]; out: Port[]; run: number };
export type Engine = Pos & Round & { name: string; box: Box; status?: string; steam: number; ports: Port[] };
export type Pump = Pos & { name: string; status?: string; run: number };
/** An open side of a run. dead: the last piece there (one neighbour at most), not just the free side of a pipe. */
export type End = Port & { name: string; of: Pos; dead?: boolean };
export type Run = { id: number; pieces: number; pumps: number; water: boolean; /** It goes on beyond the map shown. */ leaves?: boolean; ends: End[] };
export type Plant = { boilers: Boiler[]; engines: Engine[]; pumps: Pump[]; runs: Run[]; /** Too many pieces: not all was followed. */ cut?: boolean; /** Parts the team noted as destroyed and not built again, put in by the caller. */ lost?: Lost[] | 'unknown' };
export type Lost = Pos & { name: string };

export const PLANT = `local P = game.get_player(A.player)
${CHARTED}local S, bx = P.surface, A.box
local out = {boilers = {}, engines = {}, pumps = {}, runs = {}}
local function inside(p) return p.x >= bx.left_top.x and p.x <= bx.right_bottom.x and p.y >= bx.left_top.y and p.y <= bx.right_bottom.y end
local function status(e) for k, v in pairs(defines.entity_status) do if v == e.status then return k end end end
local function amount(e, i) local f = e.get_fluid(i) return f and f.amount or 0 end
local function port(c)
  local t, p = c.target_position, c.position
  local x, y = math.floor(t.x) + 0.5, math.floor(t.y) + 0.5
  local dx, dy = t.x - p.x, t.y - p.y
  if math.abs(dx) > math.abs(dy) then dx, dy = dx > 0 and 1 or -1, 0 else dx, dy = 0, dy > 0 and 1 or -1 end
  local g = not c.target and charted(x, y) and S.find_entities_filtered{position = {x, y}, type = 'entity-ghost', force = P.force, limit = 1}[1]
  return {x = x, y = y, dx = dx, dy = dy, to = c.target and shown(c.target) and c.target.name or nil, ghost = g and g.ghost_name or nil}
end
local function ports(e, i) local l = {} for _, c in ipairs(e.get_fluid_box_pipe_connections(i) or {}) do l[#l + 1] = port(c) end return l end
local PARTS = {'boiler', 'generator', 'pipe', 'pipe-to-ground', 'pump', 'offshore-pump', 'storage-tank'}
-- The first ghost of a part of a plant near this place, and whether not all of the ground there is shown.
local function round(p)
  local x1, y1, x2, y2 = p.x - A.near, p.y - A.near, p.x + A.near, p.y + A.near
  local edge = not (inside{x = x1, y = y1} and inside{x = x2, y = y2} and charted(x1, y1) and charted(x2, y1) and charted(x1, y2) and charted(x2, y2))
  for _, g in ipairs(S.find_entities_filtered{area = {{x1, y1}, {x2, y2}}, type = 'entity-ghost', ghost_type = PARTS, force = P.force}) do
    local q = g.position
    if q.x >= x1 and q.x <= x2 and q.y >= y1 and q.y <= y2 and inside(q) and charted(q.x, q.y) then return {name = g.ghost_name, x = q.x, y = q.y}, edge or nil end
  end
  return nil, edge or nil
end
local BELTS = {['transport-belt'] = true, ['underground-belt'] = true, splitter = true}
-- The belt an inserter beside a boiler takes from for it, first by one that has power.
local UNPOWERED = {no_power = true, not_plugged_in_electric_network = true}
local function belt(e)
  local b, dark = e.bounding_box, nil
  for _, i in ipairs(S.find_entities_filtered{area = {{b.left_top.x - 3, b.left_top.y - 3}, {b.right_bottom.x + 3, b.right_bottom.y + 3}}, type = 'inserter', force = P.force}) do
    local t = i.drop_target == e and i.pickup_target
    if t and BELTS[t.type] then
      local r = {x = t.position.x, y = t.position.y, status = status(i)}
      if not UNPOWERED[r.status] then return r end
      dark = r
    end
  end
  return dark
end
local runOf, pieces = {}, 0
local function walk(e, i)
  local key = e.unit_number .. ':' .. i
  if runOf[key] then return runOf[key] end
  local r = {id = #out.runs + 1, pieces = 0, pumps = 0, water = false, ends = {}}
  out.runs[r.id] = r
  runOf[key] = r.id
  local q, h, loose = {{e, i}}, 1, {}
  while q[h] do
    if pieces >= A.max then out.cut = true break end
    local c, k = q[h][1], q[h][2]
    h, pieces, r.pieces = h + 1, pieces + 1, r.pieces + 1
    if c.type == 'offshore-pump' then r.pumps = r.pumps + 1 end
    local f = c.get_fluid(k)
    if f and f.name == 'water' and f.amount > 0 then r.water = true end
    local links, open = 0, {}
    for _, x in ipairs(c.get_fluid_box_pipe_connections(k) or {}) do
      local t = x.target
      if not t then if x.connection_type ~= 'underground' then open[#open + 1] = x end
      elseif shown(t) and inside(t.position) then
        links = links + 1
        local n = t.unit_number .. ':' .. x.target_fluidbox_index
        if not runOf[n] then runOf[n] = r.id q[#q + 1] = {t, x.target_fluidbox_index} end
      else links = links + 1 r.leaves = true end
    end
    local dead = links <= 1 or (c.type ~= 'pipe' and c.type ~= 'storage-tank')
    for _, x in ipairs(open) do
      local n = port(x)
      n.name, n.of, n.dead = c.name, {x = c.position.x, y = c.position.y}, dead or nil
      if dead then if #r.ends < A.ends then r.ends[#r.ends + 1] = n end elseif #loose < A.ends then loose[#loose + 1] = n end
    end
  end
  for _, n in ipairs(loose) do if #r.ends < A.ends then r.ends[#r.ends + 1] = n end end
  return r.id
end
for _, e in ipairs(S.find_entities_filtered{area = {{bx.left_top.x, bx.left_top.y}, {bx.right_bottom.x, bx.right_bottom.y}}, type = {'boiler', 'generator', 'offshore-pump'}, force = P.force}) do
  local p = e.position
  if inside(p) and shown(e) and e.fluids_count > 0 then
    local ghost, edge
    if e.type ~= 'offshore-pump' then ghost, edge = round(p) end
    if e.type == 'boiler' then
      local fuel, inv = nil, e.get_fuel_inventory()
      if inv then
        fuel = e.burner and e.burner.remaining_burning_fuel > 0 and 1 or 0
        for i = 1, #inv do local s = inv[i] if s.valid_for_read then fuel = fuel + s.count end end
      end
      out.boilers[#out.boilers + 1] = {name = e.name, x = p.x, y = p.y, direction = e.direction, box = e.bounding_box, status = status(e), fuel = fuel, belt = fuel and belt(e), water = amount(e, 1), steam = amount(e, 2), ports = ports(e, 1), out = ports(e, 2), run = walk(e, 1), ghost = ghost, edge = edge}
    elseif e.type == 'generator' then
      out.engines[#out.engines + 1] = {name = e.name, x = p.x, y = p.y, box = e.bounding_box, status = status(e), steam = amount(e, 1), ports = ports(e, 1), ghost = ghost, edge = edge}
    else out.pumps[#out.pumps + 1] = {name = e.name, x = p.x, y = p.y, status = status(e), run = walk(e, 1)} end
  end
end
return helpers.table_to_json(out)`;

/** box: what the map or the screen shows. */
export async function readPlant(b: Bridge, player: string, box: Box): Promise<Plant> {
  const r = await query(b, PLANT, { player, box, max: MAX_PIECES, ends: MAX_ENDS, near: NEAR_TILES });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : []); // an empty Lua table arrives as {}
  return {
    boilers: list<Boiler>(r.boilers).map((o) => ({ ...o, ports: list(o.ports), out: list(o.out) })), engines: list<Engine>(r.engines).map((o) => ({ ...o, ports: list(o.ports) })),
    pumps: list(r.pumps), runs: list<Run>(r.runs).map((o) => ({ ...o, ends: list(o.ends) })), ...(r.cut ? { cut: true } : {}),
  };
}

const at = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
const holds = (b: Box, p: Pos) => p.x > b.left_top.x - 0.3 && p.x < b.right_bottom.x + 0.3 && p.y > b.left_top.y - 0.3 && p.y < b.right_bottom.y + 0.3;
const same = (a: Pos, b: Pos) => Math.abs(a.x - b.x) < 0.1 && Math.abs(a.y - b.y) < 0.1;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
/** The same port after the thing was turned round by half a circle. */
const turned = (b: Pos, p: Port): Pos => ({ x: 2 * b.x - p.x, y: 2 * b.y - p.y });
export const facing = (direction: number): string => dirOf(direction) ?? String(direction);
export const turnedRound = (direction: number) => opposite(dirOf(direction) ?? 'north');

/** The engine behind a boiler that joins none in front: turned round the boiler would meet its open end. */
const behind = (b: Boiler, p: Plant): Engine | undefined => (b.out.some((o) => o.to) ? undefined
  : p.engines.find((e) => b.out.some((o) => holds(e.box, turned(b, o))) && e.ports.some((q) => !q.to && holds(b.box, q))));

/** Whether an engine may have a boiler elsewhere: at its other end, through more engines or a pipe, or as a ghost. */
function fedElsewhere(e: Engine, but: Boiler, p: Plant, seen: Set<Engine> = new Set()): boolean {
  seen.add(e);
  return e.ports.some((q) => {
    if (holds(but.box, q)) return false;
    if (!q.to) return !!q.ghost;
    const next = p.engines.find((x) => x !== e && holds(x.box, q));
    return next ? !seen.has(next) && fedElsewhere(next, but, p, seen) : true; // a boiler, or a pipe that may lead to one
  });
}

/** Why it is not sure that everything stands round this boiler or engine: a part of a plant is gone within NEAR_TILES, or that cannot be told. */
function unsure(o: Boiler | Engine, p: Plant): string | undefined {
  if (o.ghost) return `a ghost of a ${o.ghost.name} lies at ${at(o.ghost)}`;
  if (o.edge) return `the map shown ends beside the ${o.name} at ${at(o)}`;
  if (p.lost === 'unknown') return 'the list of losses could not be read';
  const gone = p.lost?.find((l) => Math.max(Math.abs(l.x - o.x), Math.abs(l.y - o.y)) <= NEAR_TILES && ![...p.boilers, ...p.engines, ...p.pumps].some((s) => s.name === l.name && dist(s, l) < 0.5));
  return gone && `the ${gone.name} lost at ${at(gone)} is not built again`;
}

/**
 * Whether the boiler surely stands the wrong way round, and what shows it: it is dry, turned by half a circle it would join a line that holds
 * water and a standing engine that nothing else feeds, and no part of a plant is missing round the two. Else undefined: faultOf names it.
 */
export function wrongWay(b: Boiler, p: Plant): string | undefined {
  const engine = b.water > 0 ? undefined : behind(b, p);
  if (!engine || fedElsewhere(engine, b, p) || unsure(b, p) || unsure(engine, p)) return undefined;
  if (b.ports.some((o) => o.to && o.to !== b.name) || p.boilers.some((o) => o !== b && o.direction === b.direction && o.out.some((q) => q.to) && Math.abs(b.direction % 8 ? o.x - b.x : o.y - b.y) < 0.1)) return undefined; // a pipe on its water side, or its row faces alike and has engines
  const wet = p.runs.filter((r) => r.water && r.id !== b.run).flatMap((r) => r.ends).some((e) => holds(b.box, e) && b.ports.some((o) => same(turned(b, o), { x: e.x - e.dx, y: e.y - e.dy })));
  return wet ? `the ${b.name} at ${at(b)} faces ${facing(b.direction)}, its ${engine.name} stands to the ${facing(DIR_NUM[turnedRound(b.direction)])} of it at ${at(engine)}` : undefined;
}

/** The tiles missing between two runs: both end at one tile, or one points straight at the other. The shortest gap. */
export function pipeGap(a: Run, b: Run): { from: Pos; to: Pos; tiles: number } | undefined {
  let best: { from: Pos; to: Pos; tiles: number } | undefined;
  for (const e of a.ends) for (const f of b.ends) {
    if (!e.dead && !f.dead) continue; // two pipes that only run side by side
    const x = f.x - e.x, y = f.y - e.y, on = x * e.dx + y * e.dy, straight = Math.abs(x * e.dy - y * e.dx) < 0.1 && on > -0.1 && e.dx === -f.dx && e.dy === -f.dy;
    const tiles = same(e, f) ? 1 : straight ? Math.round(on) + 1 : Infinity;
    if (tiles <= GAP_TILES && tiles < (best?.tiles ?? Infinity)) best = { from: { x: e.x, y: e.y }, to: { x: f.x, y: f.y }, tiles };
  }
  return best;
}

/** Why no water comes to a boiler that is not itself the wrong way round, and the next step. */
export function whyDry(b: Boiler, p: Plant): { why: string; next: string } {
  const run = p.runs.find((r) => r.id === b.run), who = `the ${b.name} at ${at(b)} has no water`;
  const other = p.boilers.find((o) => o !== b && wrongWay(o, p) && run?.ends.some((e) => holds(o.box, e)));
  if (other) return { why: `${who}: the ${other.name} at ${at(other)} beside it stands the wrong way round and lets none through`, next: `turn the ${other.name} at ${at(other)}: rotate it to ${turnedRound(other.direction)}` };
  if (run?.pumps) return { why: `${who}, though its pipe is joined to an offshore pump (${p.pumps.find((q) => q.run === run.id)?.status ?? 'status unknown'})`, next: 'look again in a few seconds; if it stays dry, look at the offshore pump' };
  const wet = p.runs.filter((r) => r.id !== b.run && (r.pumps || r.water));
  const gap = run && wet.map((r) => pipeGap(run, r)).filter((g) => !!g).sort((x, y) => x.tiles - y.tiles)[0];
  if (gap) return { why: `${who}: ${gap.tiles === 1 ? `a pipe is missing at ${at(gap.from)}` : `${gap.tiles} pipes are missing from ${at(gap.from)} to ${at(gap.to)}`}`, next: gap.tiles === 1 ? `place a pipe at ${at(gap.from)}` : `route_pipe from ${at(gap.from)} to ${at(gap.to)}` };
  if (run?.leaves) return { why: `${who}: its pipe goes on beyond the map looked at`, next: 'follow the pipe to the offshore pump with look_map' };
  const pump = [...p.pumps].sort((x, y) => dist(x, b) - dist(y, b))[0];
  if (pump) return { why: `${who}: no pipe joins it to an offshore pump, the nearest is at ${at(pump)}`, next: `route_pipe from the offshore pump at ${at(pump)} to the ${b.name}` };
  return { why: `${who}: there is no offshore pump on the map around it`, next: 'build an offshore pump on a shore and a pipe to the boiler, or call setup_power' };
}

/** Whether an inserter brings the fuel from a belt. One without power brings none: then it is put in by hand, so that the power comes back. */
export const beltFeeds = (b: Boiler): boolean => !!b.belt && !/^(no_power|not_plugged_in_electric_network)$/.test(b.belt.status ?? '');

export const noFuel = (b: Boiler): { why: string; next: string } => (b.belt && beltFeeds(b)
  ? { why: `the ${b.name} at ${at(b)} has no fuel; an inserter (${b.belt.status ?? 'status unknown'}) feeds it from the belt at ${at(b.belt)}`, next: `look why no fuel comes on the belt at ${at(b.belt)}, not by hand` }
  : { why: `the ${b.name} at ${at(b)} has no fuel${b.belt ? `, the inserter that feeds it from the belt at ${at(b.belt)} has no power` : ''}`, next: 'put fuel in it (insert_into)' });

export type Fault = { kind: 'turned' | 'water' | 'fuel' | 'engine'; boiler: Boiler; why: string; next: string };
/** What keeps a boiler from giving steam to an engine, the first thing to mend; undefined when nothing does. */
export function faultOf(b: Boiler, p: Plant): Fault | undefined {
  const wrong = wrongWay(b, p);
  if (wrong) return { kind: 'turned', boiler: b, why: `${wrong}: it gets no water and gives no steam`, next: `rotate it to ${turnedRound(b.direction)}` };
  const back = behind(b, p), doubt = back && (unsure(b, p) ?? unsure(back, p));
  const hint = back ? `; the ${back.name} at ${at(back)} behind it has an open end, so it may stand the wrong way round${doubt ? `, but ${doubt}` : ''}` : '';
  if (!(b.water > 0)) { const d = whyDry(b, p); return { kind: 'water', boiler: b, why: d.why + hint, next: d.next }; }
  if (b.fuel === 0) return { kind: 'fuel', boiler: b, ...noFuel(b) };
  if (!b.out.some((o) => o.to)) return { kind: 'engine', boiler: b, why: `no steam engine is joined to the ${b.name} at ${at(b)}${hint}`, next: 'place a steam engine at its steam side' };
  return undefined;
}

/** The boilers whose steam side is at an engine, or that an engine waits for with an open end. */
export const boilersOf = (e: Engine, p: Plant): Boiler[] => p.boilers.filter((b) => b.out.some((o) => holds(e.box, o)) || (e.ports.some((q) => !q.to && holds(b.box, q))));
export const enginesOf = (b: Boiler, p: Plant): Engine[] => p.engines.filter((e) => boilersOf(e, p).includes(b));
