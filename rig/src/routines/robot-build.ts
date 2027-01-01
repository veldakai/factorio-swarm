// robot_build: draws a list of things as ghosts on the map, inside the construction square of an own roboport, and waits for the robots
// to build them from the network's chests. Nobody walks there: the map is opened and panned as a player does, each ghost comes from the
// ghost picker and is clicked down (ghost-hand.ts, shared with platform_build). One look with the map on the place says before that what
// fits, which roboport reaches it, and what its network lacks. The same call again draws nothing twice and says how far it is.
import { query, CHARTED, type Box, type Pos } from '../senses.ts';
import { boxAt, guardedPlaces, isDir, protos, snap, type Dir } from '../build.ts';
import { planOverlaps, poleGaps, readSite, MAX_ENTRIES, type Item, type PlanHands, type Site } from './build-plan.ts';
import { DIRECTIONS, face, ghostHand } from './ghost-hand.ts';
import { platformView, wait, type ViewHands, type ViewResult } from './platform-view.ts';
import { readLocked } from './platform-look.ts';
import { ALL_CHESTS, chestToFill, itemOf, readRobots, type RobotView, type Spot } from '../robots.ts';
import { MOUSE } from '../keys.ts';
import { Cancelled } from '../cancel.ts';
import { cellAt, readTiles, TAKEN, type Ground } from './belt-route.ts';
import type { Looks } from '../looks.ts';
import type { Player } from '../player.ts';

export const ROBOT_BUILD = { name: 'robot_build', version: 1 } as const;
/** How long the call looks on while the robots build; what is open then is built all the same. */
export const WATCH_SECONDS = 60;
/** The whole call: drawing takes about a second for each thing. */
export const ROBOT_BUILD_SECONDS = 170;
/** About the widest list (middle to middle) the zoomed-in map shows at once: tiles east to west and north to south. Nothing
 *  enforces these numbers: the map's zoom decides (the render_mode check in robotBuild). They guide how to split a list. */
export const SPAN = { x: 100, y: 56 };
/** An attack this near the body ends the call. The place itself may be under fire: that is what this tool is for. */
const BODY_TILES = 25;
/** Worms and spawners are looked for this far round the plan: a big worm shoots 38 tiles. */
const FOE_TILES = 50;
/** Biters notice what is built this near to their spawner. */
const NEST_TILES = 40;
/** The plan's share of the map picture, so that it lies clear of the panels at its edges (CLEAR in platform-view.ts). */
const ROOM = 1.4;
const LIST = 12;

export type RobotEntry = { name: string; x: number; y: number; direction?: string; recipe?: string };
export type RobotBuildOptions = { entities: RobotEntry[]; dryRun?: boolean; /** For tests. */ watchSeconds?: number; /** How near the body an attack ends the call, in tiles; default BODY_TILES. */ alertTiles?: number;
  /** Told of every ghost right before the first is drawn: the team leaves them to the robots. */ drawing?: (ghosts: Spot[]) => Promise<void>;
  /** Whether a teammate claims ground under any of these; without a team board nothing is claimed. */ claimed?: (things: Spot[]) => Promise<boolean> };
export type RobotBuildHands = ViewHands & Pick<Player, 'type'> & { looks: Pick<Looks, 'map'> };
export type RobotBuildResult = ViewResult & {
  line?: string; finished?: boolean; placed?: Record<string, number>; stands?: Record<string, number>; seconds?: number;
  /** What is still a ghost, each with the reason. */ waits?: string[];
  /** What the network lacks and the chest to put it into. */ bring?: string[];
  problems?: string[]; notes?: string[]; built?: Spot[];
};

/** A thing of the list where it goes. item: what the robots take from a chest for it. */
export type Part = Item & { x: number; y: number; dir: number; rotates: boolean; item: string };
export type Port = { x: number; y: number; half: number; on?: boolean; net?: number };
export type Net = { id: number; free: number; all: number; supply: Record<string, number> };
export type Foe = { name: string; x: number; y: number; worm: boolean; range?: number };
export type Reach = {
  /** On a platform there are no robots. */ platform: boolean;
  spots: { electric: boolean; kind: string; charted: boolean; ghost?: { name: string; dir: number; same: boolean } }[];
  ports: Port[]; nets: Net[]; poles: { x: number; y: number; half: number; wire: number }[]; foes: Foe[]; units: number;
};

// With the map open on the place: the own roboports (their squares are drawn on the map, and one without power is in no network, which the
// list of networks shows from anywhere), what the networks that reach the plan hold and
// how many of their robots are free, ghosts and poles there, worms and spawners in sight.
export const REACH = `local P = game.get_player(A.player)
${CHARTED}local surf, force = P.surface, P.force
local o = {platform = surf.platform ~= nil, spots = {}, ports = {}, nets = {}, poles = {}, foes = {}, units = 0}
local near, nets = {}, {}
for _, e in ipairs(surf.find_entities_filtered{type = 'roboport', force = force}) do
  local p, c = e.position, e.logistic_cell
  if c and charted(p.x, p.y) then
    local n = c.logistic_network
    local q = {x = p.x, y = p.y, half = c.construction_radius, on = c.transmitting, net = n and n.network_id or nil}
    o.ports[#o.ports+1] = q
    if n and q.on then near[#near+1] = {q, n} end
  end
end
for i, c in ipairs(A.list) do
  local m = prototypes.entity[c.name]
  local s = {electric = m.electric_energy_source_prototype ~= nil, kind = m.type, charted = charted(c.x, c.y)}
  local b = c.box
  for _, e in ipairs(surf.find_entities_filtered{area = {{b.left_top.x + 0.05, b.left_top.y + 0.05}, {b.right_bottom.x - 0.05, b.right_bottom.y - 0.05}}, type = 'entity-ghost', force = force}) do
    local same = e.ghost_name == c.name and math.abs(e.position.x - c.x) < 0.1 and math.abs(e.position.y - c.y) < 0.1
    if same or not s.ghost then s.ghost = {name = e.ghost_name, dir = e.direction, same = same} end
  end
  for _, q in ipairs(near) do
    if math.abs(q[1].x - c.x) <= q[1].half and math.abs(q[1].y - c.y) <= q[1].half then nets[q[2].network_id] = q[2] end
  end
  o.spots[i] = s
end
for id, n in pairs(nets) do
  -- the network's own supply counts would change it, and the client drops out at the next full checksum (docs/bridge.md)
  local supply = {}
  for _, item in ipairs(A.items) do supply[item] = 0 end
  for _, c in ipairs(n.get_contents()) do if supply[c.name] then supply[c.name] = supply[c.name] + c.count end end
  o.nets[#o.nets+1] = {id = id, free = n.available_construction_robots, all = n.all_construction_robots, supply = supply}
end
local b = A.area
for _, e in ipairs(surf.find_entities_filtered{type = 'electric-pole', force = force, limit = 200, area = {{b.left_top.x - A.wire, b.left_top.y - A.wire}, {b.right_bottom.x + A.wire, b.right_bottom.y + A.wire}}}) do
  if shown(e) then o.poles[#o.poles+1] = {x = e.position.x, y = e.position.y, half = e.prototype.get_supply_area_distance(e.quality), wire = e.prototype.get_max_wire_distance(e.quality)} end
end
local wide = {{b.left_top.x - A.foes, b.left_top.y - A.foes}, {b.right_bottom.x + A.foes, b.right_bottom.y + A.foes}}
for _, e in ipairs(surf.find_entities_filtered{type = {'turret', 'unit-spawner'}, force = 'enemy', area = wide, limit = 100}) do
  if shown(e) then
    local a = e.prototype.attack_parameters
    o.foes[#o.foes+1] = {name = e.name, x = e.position.x, y = e.position.y, worm = e.type == 'turret', range = a and a.range or nil}
  end
end
for _, e in ipairs(surf.find_entities_filtered{type = 'unit', force = 'enemy', area = {{b.left_top.x - 20, b.left_top.y - 20}, {b.right_bottom.x + 20, b.right_bottom.y + 20}}, limit = 100}) do
  if shown(e) then o.units = o.units + 1 end
end
return helpers.table_to_json(o)`;

/** What is at each place now: the thing itself or its ghost. */
export const NOW = `local P = game.get_player(A.player)
local out = {}
for i, c in ipairs(A.list) do
  out[i] = false
  if P.force.is_chunk_charted(P.surface, {math.floor(c.x / 32), math.floor(c.y / 32)}) then
    for _, e in ipairs(P.surface.find_entities_filtered{position = {c.x, c.y}, force = P.force}) do
      local ghost = e.name == 'entity-ghost'
      if (ghost and e.ghost_name or e.name) == c.name and math.abs(e.position.x - c.x) < 0.1 and math.abs(e.position.y - c.y) < 0.1 then
        local r = (ghost and e.ghost_type or e.type) == 'assembling-machine' and e.get_recipe() or nil
        out[i] = {name = c.name, ghost = ghost, dir = e.direction, recipe = r and r.name or nil}
      end
    end
  end
end
return helpers.table_to_json(out)`;
export type Now = { name: string; ghost: boolean; dir: number; recipe?: string };

type Eyes = Pick<Player, 'bridge' | 'name'>;
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const union = (l: Box[]): Box => ({ left_top: { x: Math.min(...l.map((b) => b.left_top.x)), y: Math.min(...l.map((b) => b.left_top.y)) }, right_bottom: { x: Math.max(...l.map((b) => b.right_bottom.x)), y: Math.max(...l.map((b) => b.right_bottom.y)) } });
type Asked = Pick<Part, 'name' | 'x' | 'y' | 'box' | 'item'>;
export async function readReach(h: Eyes, parts: Asked[]): Promise<Reach> {
  const r = await query(h.bridge, REACH, { player: h.name, list: parts.map(({ name, x, y, box }) => ({ name, x, y, box })), items: [...new Set(parts.map((p) => p.item))], area: union(parts.map((p) => p.box)), wire: 32, foes: FOE_TILES });
  return { platform: !!r.platform, spots: arr(r.spots), ports: arr(r.ports), nets: arr<Net>(r.nets).map((n) => ({ ...n, supply: Array.isArray(n.supply) ? {} : n.supply })), poles: arr(r.poles), foes: arr(r.foes), units: r.units ?? 0 };
}
export async function readNow(h: Eyes, parts: Pick<Part, 'name' | 'x' | 'y'>[]): Promise<(Now | undefined)[]> {
  const r = arr<Now | false>(await query(h.bridge, NOW, { player: h.name, list: parts.map(({ name, x, y }) => ({ name, x, y })) }));
  return parts.map((_, i) => r[i] || undefined);
}

const spot = (p: { name: string; x: number; y: number }) => `${p.name} at ${p.x}, ${p.y}`;
const cap = (l: string[]) => [...l.slice(0, LIST), ...(l.length > LIST ? [`and ${l.length - LIST} more`] : [])];
const count = (l: { name: string }[]): Record<string, number> => { const o: Record<string, number> = {}; for (const p of l) o[p.name] = (o[p.name] ?? 0) + 1; return o; };
const said = (o: Record<string, number>) => Object.entries(o).map(([n, c]) => `${c} ${n}`).join(', ');
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const covers = (q: Port, p: Pos) => Math.abs(q.x - p.x) <= q.half && Math.abs(q.y - p.y) <= q.half;
/** How many tiles a place lies beyond a roboport's square. */
export const beyond = (q: Port, p: Pos): number => Math.ceil(Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y)) - q.half);

/** Why the robots do not reach these places, with the nearest roboport; undefined when a working one reaches each. */
export function outOfReach(parts: Pick<Part, 'name' | 'x' | 'y'>[], r: Pick<Reach, 'ports' | 'nets'>): string | undefined {
  if (!r.ports.length) return 'you have no roboport on this planet: build one first (playbook robots), or build by hand with build_plan';
  const works = r.ports.filter((q) => q.on && q.net !== undefined);
  const out = parts.filter((p) => !works.some((q) => covers(q, p)));
  if (!out.length) return r.nets.some((n) => n.all > 0) ? undefined : `the network of the roboport at ${works[0]!.x}, ${works[0]!.y} has no construction robots: insert_into that roboport some construction-robot first`;
  const dark = r.ports.find((q) => !works.includes(q) && covers(q, out[0]!));
  if (dark) return `the roboport at ${dark.x}, ${dark.y} would reach ${spot(out[0]!)}, but it has no power: mend that first`;
  const far = (p: Pos) => works.reduce((a, q) => { const d = beyond(q, p); return !a || d < a.d ? { q, d } : a; }, undefined as { q: Port; d: number } | undefined);
  if (!works.length) return `none of your ${r.ports.length} roboports has power, the first stands at ${r.ports[0]!.x}, ${r.ports[0]!.y}`;
  const worst = out.map((p) => ({ p, n: far(p)! })).sort((a, b) => b.n.d - a.n.d)[0]!, { q, d } = worst.n;
  return `${out.length} of ${parts.length} places lie outside every construction square, the farthest ${spot(worst.p)}: ${d} tiles beyond the square of the nearest roboport, at ${q.x}, ${q.y} (${q.half} tiles to each side). Move the plan ${d} tiles nearer to it, or build another roboport there first`;
}

/** What to say for a list the map does not show at once: its span, the limit, and the most of it that one call would take. */
export function tooFar(parts: Pos[]): string {
  const ends = (l: Pos[], a: 'x' | 'y') => [Math.min(...l.map((p) => p[a])), Math.max(...l.map((p) => p[a]))] as const;
  const wide = (a: 'x' | 'y') => ends(parts, a)[1] - ends(parts, a)[0];
  let best: Pos[] = [];
  for (const { x } of parts) for (const { y } of parts) {
    const l = parts.filter((p) => p.x >= x && p.x <= x + SPAN.x && p.y >= y && p.y <= y + SPAN.y);
    if (l.length > best.length) best = l;
  }
  const next = best.length === parts.length ? 'split it into parts'
    : `send the ${best.length} of ${parts.length} entries with x ${ends(best, 'x').join(' to ')} and y ${ends(best, 'y').join(' to ')}, then the rest`;
  return `nothing was drawn: the list reaches too far to see it at once: it spans ${Math.ceil(wide('x'))} tiles east to west and ${Math.ceil(wide('y'))} north to south${wide('x') > SPAN.x || wide('y') > SPAN.y ? `, and one call takes about ${SPAN.x} by ${SPAN.y}` : ''}. Next: ${next}`;
}

/** A refused list is looked for this far off, each way. */
export const NEAR = 20;
/** Worms and spawners that reach one of these places. */
const reaching = (parts: Pos[], foes: Foe[]) => {
  const away = (f: Foe) => Math.min(...parts.map((p) => dist(p, f)));
  return { away, worms: foes.filter((f) => f.worm && away(f) <= (f.range ?? 0)), nests: foes.filter((f) => !f.worm && away(f) <= NEST_TILES) };
};
const working = (q: Port) => !!q.on && q.net !== undefined;

/** Whether the read made at a shifted place allows naming it: robots for each thing, no worm or nest in reach, no ghost. */
const clear = (parts: Pos[], r: Reach): boolean => {
  const { worms, nests } = reaching(parts, r.foes);
  return !r.platform && !worms.length && !nests.length && parts.every((p, i) => !r.spots[i]?.ghost && r.ports.some((q) => working(q) && covers(q, p) && r.nets.some((n) => n.id === q.net && n.all > 0)));
};

/** The nearest shift by whole tiles at which every footprint lies on free ground of the land read and inside a working square. */
export function nearestFit(parts: Pick<Part, 'name' | 'x' | 'y' | 'box'>[], g: Ground, r: Pick<Reach, 'ports'>): Pos | undefined {
  const shifts: Pos[] = [];
  for (let y = -NEAR; y <= NEAR; y++) for (let x = -NEAR; x <= NEAR; x++) if (x || y) shifts.push({ x, y });
  shifts.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
  const free = (b: Box, s: Pos) => {
    for (let y = Math.floor(b.left_top.y + 0.01) + s.y; y < b.right_bottom.y - 0.01 + s.y; y++) for (let x = Math.floor(b.left_top.x + 0.01) + s.x; x < b.right_bottom.x - 0.01 + s.x; x++) if (cellAt(g, { x, y }) & TAKEN) return false;
    return true;
  };
  return shifts.find((s) => parts.every((p) => free(p.box, s)) && parts.every((p) => r.ports.some((q) => working(q) && covers(q, { x: p.x + s.x, y: p.y + s.y }))));
}

export type Check = { stop: string[]; notes: string[]; todo: Part[]; /** Items the networks have too few of. */ lack: Record<string, number>; trees: Set<Part> };
/** What the look at the place means for the plan: pure. */
export function check(parts: Part[], sites: Site[], r: Reach, view: Pick<RobotView, 'chests'>, areas: (string | undefined)[], locked: string[]): Check {
  const stop: string[] = [], notes: string[] = [], todo: Part[] = [], trees = new Set<Part>();
  const reach = outOfReach(parts, r);
  if (reach) stop.push(reach);
  for (const n of locked) stop.push(`${n} is not researched yet`);
  const need: Part[] = [];
  let people = 0;
  parts.forEach((p, i) => {
    const s = sites[i]!, at = r.spots[i]!, solid = s.hits.filter((x) => !x.natural && x.type !== 'unit');
    if (areas[i]) stop.push(`${spot(p)}: it lies in ${areas[i]}`);
    else if (s.there) { if (p.rotates && s.there.direction !== p.dir) notes.push(`${spot(p)} stands already and faces ${face(s.there.direction)}, not ${face(p.dir)}: it was left so; robots reach it: robot_remove turns it (with direction)`); return; }
    else if (!at.charted) stop.push(`${spot(p)}: not charted yet`);
    else if (s.water) stop.push(`${spot(p)}: water there`);
    else if (solid.length) stop.push(`${spot(p)}: ${solid[0]!.name} stands there`);
    else if (at.ghost && !at.ghost.same) stop.push(`${spot(p)}: a ghost of ${at.ghost.name} is drawn there`);
    if (s.person) people++;
    if (s.hits.some((x) => x.natural)) trees.add(p);
    need.push(p);
    if (!at.ghost) todo.push(p);
  });
  const lack: Record<string, number> = {};
  for (const [item, n] of Object.entries(count(need.map((p) => ({ name: p.item }))))) {
    const have = r.nets.reduce((s, x) => s + (x.all > 0 ? x.supply[item] ?? 0 : 0), 0);
    if (have < n) lack[item] = n - have;
  }
  if (need.length && r.nets.length && r.nets.every((n) => !n.free)) notes.push(`all ${r.nets.reduce((s, n) => s + n.all, 0)} construction robots are busy or charging now: it takes longer`);
  if (trees.size) notes.push(`robots first clear trees or rocks at ${trees.size} places${view.chests.some((c) => c.mode === 'storage' && r.nets.some((n) => n.id === c.network)) ? '' : ': they need a storage chest in the network for the wood'}`);
  if (people) notes.push('somebody stands on the place: robots wait until the ground is free');
  const guns = parts.filter((p, i) => /^(ammo|artillery)-turret$/.test(r.spots[i]!.kind));
  if (guns.length) notes.push(`robots do not load ${said(count(guns))}: they stand empty until a belt with inserters or somebody brings ammunition. laser-turret needs only power`);
  // Power: a pole of the plan or a standing one whose square touches the thing.
  const own = parts.filter((p) => p.proto.supplyArea).map((p) => ({ x: p.x, y: p.y, half: p.proto.supplyArea! }));
  const dark = parts.filter((p, i) => r.spots[i]!.electric && ![...own, ...r.poles].some((q) => p.box.left_top.x < q.x + q.half && p.box.right_bottom.x > q.x - q.half && p.box.left_top.y < q.y + q.half && p.box.right_bottom.y > q.y - q.half));
  if (dark.length) notes.push(`no power: no pole reaches ${dark.slice(0, 3).map(spot).join('; ')}${dark.length > 3 ? ` and ${dark.length - 3} more` : ''}. Add poles to the list and call again`);
  notes.push(...poleGaps([...parts.filter((p) => p.proto.supplyArea && p.proto.wireReach).map((p) => ({ position: { x: p.x, y: p.y }, wire: p.proto.wireReach! })),
    ...r.poles.filter((q) => !parts.some((p) => dist(p, q) < 0.5)).map((q) => ({ position: { x: q.x, y: q.y }, wire: q.wire, standing: true }))]));
  const { away, worms, nests } = reaching(parts, r.foes);
  if (worms.length + nests.length) {
    const byDistance = (l: Foe[]) => [...l].sort((a, b) => away(a) - away(b)), first = byDistance([...worms, ...nests])[0]!, worm = byDistance(worms)[0];
    const shoots = !worm ? '' : worm === first ? `; it shoots ${worm.range} tiles far` : `; the nearest worm, a ${worm.name}, is ${Math.round(away(worm))} tiles from it and shoots ${worm.range} tiles far`;
    notes.push(`in danger: ${said(count([...worms, ...nests]))} reach the place, the nearest ${first.name} at ${Math.round(first.x)}, ${Math.round(first.y)}, ${Math.round(away(first))} tiles from it${shoots}. Robots build there all the same, some may be shot; do not walk there`);
  }
  return { stop, notes, todo, lack, trees };
}

/** What is missing and where to put it: one line for each item. */
export function bringLines(lack: Record<string, number>, r: Pick<Reach, 'nets'>, view: Pick<RobotView, 'chests'>, from: Pos): string[] {
  return Object.entries(lack).map(([item, n]) => {
    const chest = chestToFill(view.chests, r.nets.map((x) => x.id), item, from);
    return `${n} ${item}: put them into ${chest ? `the ${chest.name} at ${chest.position.x}, ${chest.position.y}` : 'a passive-provider-chest or storage-chest inside the logistic square of the roboport (none with room is in sight)'}`;
  });
}

/** Why a ghost still waits. fell: it was built and is a ghost again. */
export function whyWaits(p: Part, r: Reach, o: { lacking: boolean; fell: boolean; tree: boolean }): string {
  const nets = r.nets.filter((n) => r.ports.some((q) => q.on && q.net === n.id && covers(q, p)));
  if (!nets.length) return 'the roboport that reaches it has no power or is gone';
  if (o.fell) return 'it was built and destroyed again: enemies';
  if (o.lacking && !nets.some((n) => n.supply[p.item])) return `no ${p.item} in the network`;
  if (!nets.some((n) => n.all)) return 'no construction robots left';
  if (!nets.some((n) => n.free)) return 'all robots are busy or charging';
  if (r.units) return `${r.units} biters are there`;
  return o.tree ? 'the robots clear trees or rocks there first' : 'a robot is on its way';
}

export async function robotBuild(h: RobotBuildHands, o: RobotBuildOptions): Promise<RobotBuildResult> {
  const res: RobotBuildResult = { ok: false }, t0 = Date.now();
  const remote = platformView(h, res, { alertTiles: o.alertTiles ?? BODY_TILES }), { refuse, guard } = remote;

  const parse = async (): Promise<Part[]> => {
    if (!o.entities.length) refuse('the list is empty');
    if (o.entities.length > MAX_ENTRIES) refuse(`the list has ${o.entities.length} entries: at most ${MAX_ENTRIES} in one call. Next: send the first ${MAX_ENTRIES}, then the rest`);
    const known = await protos(h.bridge, [...new Set(o.entities.map((e) => e.name))]), bad: string[] = [];
    const parts = o.entities.flatMap((e, index): Part[] => {
      const proto = known[e.name], fault = (why: string): Part[] => { bad.push(`${spot(e)}: ${why}`); return []; };
      if (!Number.isFinite(e.x) || !Number.isFinite(e.y)) return fault('needs a finite x and y');
      if (!proto?.item) return fault(proto ? 'cannot be built' : 'no entity of that name exists');
      if (/(underground-belt|pipe-to-ground)$/.test(e.name) || /rail/.test(e.name)) return fault('undergrounds and rails are not drawn by this tool: route_belt or build_plan by hand');
      if (e.direction !== undefined && !isDir(e.direction)) return fault('direction is north, east, south or west');
      const facing = (e.direction ?? 'north') as Dir, position = snap(proto, facing, e);
      // the way a gun, laser or artillery turret looks first does not matter
      const rotates = proto.supportsDirection && !(e.direction === undefined && /^(gun|laser|artillery)-turret$/.test(e.name));
      return [{ name: e.name, ...(e.recipe ? { recipe: e.recipe } : {}), index, proto, position, ...position, box: boxAt(proto, position, facing), turns: rotates, rotates, dir: rotates ? DIRECTIONS[facing] : 0, item: itemOf(e.name) }];
    });
    for (const [j, i] of planOverlaps(parts.map((p) => p.box))) bad.push(`${spot(parts[j]!)}: overlaps ${spot(parts[i]!)} of this list`);
    if (bad.length) { res.problems = cap(bad); refuse(`nothing was drawn: ${bad[0]}${bad.length > 1 ? ` and ${bad.length - 1} more, see problems` : ''}`); }
    return parts;
  };

  /** For a refused list of which nothing stands: one more look, wider, for a shift of the same shapes, named only after the place
   *  there was read too. Empty: no shift is said. */
  const elsewhere = async (parts: Part[], sites: Site[], r: Reach): Promise<string> => {
    // what stands already would be left behind, and a drill or pump needs what lies under it
    if (!r.ports.some(working) || sites.some((s) => s.there) || r.spots.some((s) => s.ghost?.same || s.kind === 'mining-drill' || s.kind === 'offshore-pump')) return '';
    const failed = (why: string): string => { res.notes = [...(res.notes ?? []), `the wider look failed: ${why}`]; return ''; };
    try {
      const u = union(parts.map((p) => p.box));
      const wide = { left_top: { x: Math.floor(u.left_top.x) - NEAR, y: Math.floor(u.left_top.y) - NEAR }, right_bottom: { x: Math.ceil(u.right_bottom.x) + NEAR, y: Math.ceil(u.right_bottom.y) + NEAR } };
      const m = await h.looks.map(wide, { refresh: true, keepOpen: true });
      if (!m.ok) return failed(m.reason);
      if ((await h.view()).render_mode !== 'chart_zoomed_in') return '';
      // only what the map picture shows
      const seen = (m.value as { rect?: Box } | undefined)?.rect ?? wide;
      const box = { left_top: { x: Math.max(wide.left_top.x, Math.ceil(seen.left_top.x)), y: Math.max(wide.left_top.y, Math.ceil(seen.left_top.y)) }, right_bottom: { x: Math.min(wide.right_bottom.x, Math.floor(seen.right_bottom.x)), y: Math.min(wide.right_bottom.y, Math.floor(seen.right_bottom.y)) } };
      const land = await readTiles(h, box);
      if (!land.ok) return failed(land.reason);
      const s = nearestFit(parts, land.ground, r);
      if (!s) return '';
      const moved = parts.map((p) => ({ ...p, x: p.x + s.x, y: p.y + s.y, box: { left_top: { x: p.box.left_top.x + s.x, y: p.box.left_top.y + s.y }, right_bottom: { x: p.box.right_bottom.x + s.x, y: p.box.right_bottom.y + s.y } } }));
      if (!clear(moved, await readReach(h, moved)) || (await guardedPlaces(h.bridge, h.name, moved.map((p) => ({ ...p, position: { x: p.x, y: p.y } })))).some(Boolean) || await o.claimed?.(moved.map(({ name, x, y }) => ({ name, x, y })))) return '';
      return `. The whole list fits shifted by x ${s.x}, y ${s.y} (the nearest such place in sight; ${spot(moved[0]!)} then)`;
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      return failed(e instanceof Error ? e.message : String(e));
    }
  };

  const work = async (): Promise<void> => {
    await guard();
    const parts = await parse();
    // Where the body stands is read before the map is open: then a position is the map's.
    const me = (await h.view()).position;
    const site = union(parts.map((p) => p.box)), mid = { x: (site.left_top.x + site.right_bottom.x) / 2, y: (site.left_top.y + site.right_bottom.y) / 2 };
    const half = (a: 'x' | 'y') => ROOM * Math.max(10, (site.right_bottom[a] - site.left_top[a]) / 2 + 2);
    const m = await h.looks.map({ left_top: { x: mid.x - half('x'), y: mid.y - half('y') }, right_bottom: { x: mid.x + half('x'), y: mid.y + half('y') } }, { refresh: true, keepOpen: true });
    if (!m.ok) refuse(`nothing was drawn: the map did not show the place (${m.reason}). Next: call again`);
    if ((await h.view()).render_mode !== 'chart_zoomed_in') refuse(tooFar(parts));

    const reach = () => readReach(h, parts);
    let r = await reach();
    if (r.platform) refuse('nothing was drawn: this is a space platform. Next: platform_build');
    const view = await readRobots(h.bridge, h.name, ALL_CHESTS);
    const sites = await readSite(h as unknown as PlanHands, parts);
    const locked = await readLocked(h, [...new Set(parts.flatMap((p) => [p.item, ...(p.recipe ? [p.recipe] : [])]))]);
    const c = check(parts, sites, r, view, await guardedPlaces(h.bridge, h.name, parts), locked);
    if (c.notes.length) res.notes = c.notes;
    const bring = bringLines(c.lack, r, view, me);
    if (c.stop.length) { res.problems = cap(c.stop); const other = locked.length ? '' : await elsewhere(parts, sites, r); refuse(`nothing was drawn: ${c.stop[0]}${c.stop.length > 1 ? ` (and ${c.stop.length - 1} more, see problems)` : ''}${other}`); }
    if (bring.length) res.bring = bring;
    const toBring = bring.length ? `bring ${bring.join('; ')}` : '';
    if (o.dryRun) {
      const standing = (await readNow(h, parts)).filter((t) => t && !t.ghost).length;
      res.ok = true;
      res.line = `${c.todo.length} of ${parts.length} can be drawn, ${standing} stand, ${parts.length - standing - c.todo.length} are ghosts already; ${r.nets.reduce((s, n) => s + n.free, 0)} of ${r.nets.reduce((s, n) => s + n.all, 0)} construction robots are free`;
      res.next = `${toBring ? `${toBring}; then or before that ` : ''}call again with dry_run false`;
      return;
    }

    // ----- draw -----
    const thingAt = async (p: Part) => (await readNow(h, [p]))[0];
    // Shift marks the trees and rocks in the way for the robots, as a player's forced ghost does.
    const press = (at: Pos, p: Part) => (c.trees.has(p) ? h.seq([
      { op: 'mouse_move', x: at.x, y: at.y }, { op: 'key', key: 'Left Shift', down: true }, { op: 'wait', ms: 60 }, { op: 'mouse_button', button: MOUSE.left, down: true }, { op: 'wait', ms: 40 },
      { op: 'mouse_button', button: MOUSE.left, down: false }, { op: 'wait', ms: 40 }, { op: 'key', key: 'Left Shift', down: false },
    ]) : h.click(at));
    const { put, turn, facing, setFacing, setRecipe } = ghostHand<Part>(h, remote, thingAt, press);
    const failed: string[] = [], drawn: Part[] = [];
    if (c.todo.length) await o.drawing?.(parts.filter((p) => c.todo.includes(p) || r.spots[p.index]?.ghost).map(({ name, x, y }) => ({ name, x, y })));
    if (c.todo.length) await remote.emptyHand();
    // Poles first, so that what needs power has it when it is built.
    for (const p of [...c.todo].sort((a, b) => Number(!a.proto.supplyArea) - Number(!b.proto.supplyArea) || a.name.localeCompare(b.name) || a.dir - b.dir || a.y - b.y || a.x - b.x)) {
      const why = await put(p, p.item);
      if (why) { failed.push(why); continue; }
      drawn.push(p);
      res.placed = count(drawn);
      // The first ghost of a kind may come out of the hand another way round: the hand is turned and clicks once more, before a robot is there.
      let t = p.rotates ? await thingAt(p) : undefined;
      for (let i = 0; t && t.dir !== p.dir && i < 4; i++) {
        await turn(Math.max(1, ((p.dir - t.dir + 16) % 16) / 4));
        facing.set(p.item, p.dir);
        await press(await remote.pointOf(p), p);
        t = (await remote.until(() => thingAt(p), (x) => x?.dir === p.dir, 500)).value;
      }
    }
    await remote.emptyHand();
    /** What is not set yet. Under a tree a ghost cannot be clicked: once more at the end, when it stands. A recipe somebody set stays. */
    const settle = async (): Promise<string[]> => {
      const out: string[] = [], is = await readNow(h, parts);
      for (const [i, p] of parts.entries()) if (is[i]) for (const why of [drawn.includes(p) ? await setFacing(p) : null, p.recipe && !is[i]!.recipe ? await setRecipe(p) : null]) if (why) out.push(why);
      return out;
    };
    let unset = await settle();

    // ----- watch the robots -----
    const stood = new Set<Part>(), end = Date.now() + (o.watchSeconds ?? WATCH_SECONDS) * 1000;
    let now = await readNow(h, parts);
    const open = () => parts.filter((_, i) => now[i]?.ghost), up = () => parts.filter((_, i) => now[i] && !now[i]!.ghost);
    // Done when nothing is left that the robots have: what they lack somebody has to bring first.
    const idle = () => { const left = { ...c.lack }; return open().every((p) => (left[p.item] ?? 0) > 0 && left[p.item]!-- > 0); };
    const watch = () => { for (const p of up()) stood.add(p); res.built = up().map(({ name, x, y }) => ({ name, x, y })); };
    for (watch(); !idle() && Date.now() < end; watch()) { await guard(); await wait(1000); now = await readNow(h, parts); }
    if (unset.length) unset = await settle();
    now = await readNow(h, parts);
    watch();
    failed.push(...unset);
    r = await reach();
    const waits = open(), gone = parts.filter((_, i) => !now[i] && !failed.length);
    res.stands = count(up());
    res.finished = !waits.length && !failed.length && !gone.length;
    if (waits.length) res.waits = cap(waits.map((p) => `${spot(p)}: ${whyWaits(p, r, { lacking: !!c.lack[p.item], fell: stood.has(p), tree: c.trees.has(p) })}`));
    res.line = `${up().length} of ${parts.length} stand, ${waits.length} are ghosts`;
    if (gone.length) res.notes = [...(res.notes ?? []), `neither thing nor ghost any more: ${gone.slice(0, 3).map(spot).join('; ')}`];
    res.next = res.finished ? 'nothing: all of it stands'
      : [toBring && waits.length ? toBring : '', waits.length ? 'the robots go on by themselves: do other work, do not walk there to build by hand; the same call says how far it is' : 'call again with the same list'].filter(Boolean).join('; ');
    if (failed.length) { res.problems = cap(failed); refuse(`${failed.length} of the list are not as asked: ${failed[0]}. Next: call again with the same list, it does what is left`); }
    res.ok = true;
  };

  await remote.run(work, ROBOT_BUILD_SECONDS);
  res.seconds = Math.round((Date.now() - t0) / 1000);
  if (!res.ok && res.placed) res.next ??= 'call again with the same list: what was drawn stays, nothing is drawn twice';
  return res;
}
