// laser_strike: kills a nest with laser turrets that construction robots place in one blow. One call looks at the nest on the map, works out the
// block (strike-plan.ts), refuses with what is missing, draws all ghosts through robot_build, looks on for a minute, and takes the ghosts away
// again when too little stands, so that nothing trickles into the fire. It also takes a used block back. The character
// stays where it is. Plain code, no model; only mouse and keyboard, every read is of the open map.
import { query, CHARTED, type Box, type Pos } from '../senses.ts';
import { canPlace, protos } from '../build.ts';
import { robotBuild, ROBOT_BUILD_SECONDS, type RobotBuildHands, type RobotBuildResult } from './robot-build.ts';
import { CLEAR, platformView, wait, type ViewResult } from './platform-view.ts';
import { chestToFill, readRobots, type Spot } from '../robots.ts';
import { ghostHands, removeText } from './remove-ghosts.ts';
import { knownTo, seenSoFar } from '../threats.ts';
import { blockOf, carried, dimChunks, ENOUGH, groupsClearOf, joined, lacking, lastingWatts, LASER, LASER_WATTS, LASER_RANGE, LASERS, lasersFor, leastOf, MOST_DIM, MOST_TREES, NEST_TILES, nestAt, places, portSpots, reachOf, SPARE_POLES, strengthFor, waysBack,
  type Block, type Enemy, type Have, type Kind, type Power, type StandPole, type Thing } from './strike-plan.ts';

export const LASER_STRIKE = { name: 'laser_strike', version: 1 } as const;
/** How long the call looks on after the last ghost, and when too few lasers with power end it. */
export const WATCH_SECONDS = 60, JUDGE_SECONDS = 25;
/** Robots without speed research fly 3.6 tiles a second: the block is judged this long after the flight from the chest, at the earliest at JUDGE_SECONDS. */
const LANDED_SECONDS = 12;
/** After giving up: ghosts of lasers that fall now are taken away for so long, or until nothing fell for a few seconds. */
const SWEEP_SECONDS = 45;
const LOOK_SECONDS = 60, BACK_SECONDS = 110;
/** The whole sweep after a strike that was stopped, below the limit of the hook it runs in (HOOK_TIMEOUT_MS in agent/src/loop.ts). */
export const STRIKE_SWEEP_SECONDS = SWEEP_SECONDS + 25;
export const LASER_STRIKE_SECONDS = LOOK_SECONDS + ROBOT_BUILD_SECONDS + WATCH_SECONDS + 60;
const MEDIUM = 'medium-electric-pole', SUBSTATION = 'substation', PACK = 'repair-pack';
/** Things of ours whose ghosts take the strike's parts. */
const PARTS = [LASER, MEDIUM, SUBSTATION];
/** How far round the point the map is read. */
const READ_TILES = 110;
/** An attack this near the body ends the call; farther off the body is safe, the block itself is under fire. */
const BODY_TILES = 10;
/** Nobody without armour this near to the block. */
const PEOPLE_TILES = 40;
/** take_back takes what is this near to the point. */
const BACK_TILES = 16;
/** Lasers of an earlier block this near to the nest draw its biters too. */
const BEHIND_TILES = 45;
/** So few old ghosts are only taken off the stock: a laser that just fell is one. */
const FEW_GHOSTS = 2;
/** Places for the block that are tried against the ground. */
const MOST_PLACES = 600;
/** How the store stays full without trips. */
const KEEP_FILLED = "packs in the roboports count. To keep the store filled without trips: a buffer-chest there with chest_request for these amounts, when the roboport's network also reaches the mall; robots build from it. They never take from a requester-chest: from that an inserter has to fill a passive-provider-chest";
const NATURAL = /^(tree|dead-|dry-|.*-rock|rock-|.*-tree)/;

/** What a strike draws: the block with its box, and the two pole lines outside it. */
export type StrikePlace = { box: Box; lasers: Pos[]; poles: Thing[]; ways: Thing[] };
/** sweep: takes away the ghosts of the strike at `place`, which was stopped; no player asks for it, the runtime does (agent/src/strike-note.ts). */
export type StrikeOptions = { x: number; y: number; action: 'strike' | 'take_back' | 'sweep'; dryRun?: boolean; place?: StrikePlace;
  /** Told of the whole block before the first ghost, so that whoever comes later can take it away. A throw: nothing is drawn. */ note?: (place: StrikePlace) => Promise<void>;
  /** Told of every ghost before the first is drawn: the team leaves them to the robots. */ drawing?: (ghosts: Spot[]) => Promise<void>; /** Blocks of earlier calls that held when somebody last looked (strike-note.ts): one of them that still does is gone on with. */ from?: StrikePlace[];
  /** For tests. */ watchSeconds?: number; build?: typeof robotBuild; /** For measurements in the lab: so many lasers, whatever the rule says. */ lasers?: number };
export type StrikeHands = RobotBuildHands;
export type StrikeResult = ViewResult & {
  line?: string; plan?: string; rule?: string; /** What has to be there first, each with the next step. */ missing?: string[]; notes?: string[];
  /** Where a roboport would reach the nest from. */ roboport_at?: Pos;
  lasers?: { asked: number; stand: number; with_power: number; have_shot: number }; nest?: { killed: string; left: string[] }; /** The middle of the block, for take_back. */ block?: Pos;
  taken?: number; seconds?: number; built?: Spot[];
  /** No ghost of this strike waits any more, or it came to its end and holds. Not set: a stop came between. */ clean?: boolean;
  /** Lasers of a strike that did not hold still stand: each that falls leaves a new ghost. */ remains?: boolean;
  /** The call was stopped, but enough lasers stand with power: the block stays, its ghosts are its mending. */ holds?: boolean;
};

type PortRead = Pos & { half: number; on: boolean; /** Repair packs in it: robots carry them there from the chests and take them from there. */ packs?: number; net?: number; grid?: number };
type NetRead = { id: number; free: number; all: number; supply: Record<string, number> };
type SiteRead = { platform: boolean; ports: PortRead[]; nets: NetRead[]; poles: (StandPole & { name: string; grid: number })[]; foes: Enemy[]; seen: boolean; ghosts: (Thing & { net: number })[]; lasers: (Pos & { /** With power. */ on?: boolean })[]; bare: { name: string; x: number; y: number }[]; units: number; /** Of a construction robot, tiles a second. */ speed: number; /** Damage times speed that research gives a laser turret, 1 without. */ strength: number; /** The speed alone: every shot takes its energy. */ rate: number };

// With the map open on the nest: own roboports with their squares and power line, what their networks hold, poles, worms and spawners in
// sight, old ghosts of the strike's parts in the squares (each belongs to the network that reaches it), and people without armour.
export const STRIKE_SITE = `local P = game.get_player(A.player)
${CHARTED}local surf, force = P.surface, P.force
local o = {platform = surf.platform ~= nil, ports = {}, nets = {}, poles = {}, foes = {}, ghosts = {}, lasers = {}, bare = {}, units = 0, speed = prototypes.entity['construction-robot'].speed * 60 * (1 + force.worker_robots_speed_modifier), rate = 1 + force.get_gun_speed_modifier('laser'), strength = (1 + force.get_ammo_damage_modifier('laser')) * (1 + force.get_gun_speed_modifier('laser')) * (1 + force.get_turret_attack_modifier('laser-turret')), seen = P.force.is_chunk_visible(surf, chunk(A.at.x, A.at.y))}
local area = {{A.at.x - A.tiles, A.at.y - A.tiles}, {A.at.x + A.tiles, A.at.y + A.tiles}}
local nets, had, parts = {}, {}, {}
for _, n in ipairs(A.parts) do parts[n] = true end
for _, e in ipairs(surf.find_entities_filtered{type = 'roboport', force = force}) do
  local p, c = e.position, e.logistic_cell
  if c and charted(p.x, p.y) then
    local n, mat = c.logistic_network, e.get_inventory(defines.inventory.roboport_material)
    o.ports[#o.ports+1] = {x = p.x, y = p.y, half = c.construction_radius, packs = mat and mat.get_item_count(A.items[#A.items]) or 0, on = c.transmitting and e.electric_network_id ~= nil, net = n and n.network_id or nil, grid = e.electric_network_id}
    if n then
      nets[n.network_id] = n
      local r = c.construction_radius
      for _, g in ipairs(surf.find_entities_filtered{type = 'entity-ghost', force = force, area = {{p.x - r, p.y - r}, {p.x + r, p.y + r}}, limit = 2000}) do
        local key = n.network_id .. ' ' .. g.position.x .. ' ' .. g.position.y
        if parts[g.ghost_name] and not had[key] and #o.ghosts < 300 then had[key] = true o.ghosts[#o.ghosts+1] = {name = g.ghost_name, x = g.position.x, y = g.position.y, net = n.network_id} end
      end
    end
  end
end
for id, n in pairs(nets) do
  local supply = {}
  for _, c in ipairs(n.get_contents()) do for _, i in ipairs(A.items) do if c.name == i then supply[i] = (supply[i] or 0) + c.count end end end
  o.nets[#o.nets+1] = {id = id, free = n.available_construction_robots, all = n.all_construction_robots, supply = supply}
end
for _, e in ipairs(surf.find_entities_filtered{name = A.parts[1], force = force, area = area, limit = 300}) do
  if shown(e) and e.electric_network_id then o.lasers[#o.lasers+1] = {x = e.position.x, y = e.position.y, on = e.status ~= defines.entity_status.no_power} end
end
for _, e in ipairs(surf.find_entities_filtered{type = 'electric-pole', force = force, area = area, limit = 1500}) do
  if shown(e) then o.poles[#o.poles+1] = {name = e.name, x = e.position.x, y = e.position.y, wire = e.prototype.get_max_wire_distance(e.quality), grid = e.electric_network_id} end
end
for _, e in ipairs(surf.find_entities_filtered{type = {'turret', 'unit-spawner'}, force = 'enemy', area = area, limit = 400}) do
  if shown(e) then
    local a = e.prototype.attack_parameters
    o.foes[#o.foes+1] = {name = e.name, x = e.position.x, y = e.position.y, worm = e.type == 'turret', range = a and a.range or nil}
  end
end
for _, k in ipairs(A.known) do if not P.force.is_chunk_visible(surf, chunk(k.x, k.y)) then o.foes[#o.foes+1] = k end end
for _, e in ipairs(surf.find_entities_filtered{type = 'unit', force = 'enemy', area = {{A.at.x - 60, A.at.y - 60}, {A.at.x + 60, A.at.y + 60}}, limit = 500}) do if shown(e) then o.units = o.units + 1 end end
for _, e in ipairs(surf.find_entities_filtered{type = 'character', area = area}) do
  if shown(e) then
    local inv = e.get_inventory(defines.inventory.character_armor)
    if inv and inv.is_empty() then o.bare[#o.bare+1] = {name = e.player and e.player.name or 'a player', x = e.position.x, y = e.position.y} end
  end
end
return helpers.table_to_json(o)`;

/** A ghost in the box, whoever drew it, with the square it takes. */ type GhostNow = Thing & { box: Box };
type SpotNow = { state: 'up' | 'ghost' | ''; power?: boolean; shot?: boolean; marked?: boolean };
type Now = { spots: SpotNow[]; foes: Enemy[]; ghosts: GhostNow[]; marked: number };
// Of the block: what stands, hangs on the network, has power, has dealt damage (the turret's own window says so); all ghosts and crossed
// things inside its box; worms and spawners in sight round the nest, and those known there under fog.
export const STRIKE_NOW = `local P = game.get_player(A.player)
${CHARTED}local surf, st = P.surface, defines.entity_status
local o = {spots = {}, foes = {}, ghosts = {}, marked = 0}
for i, c in ipairs(A.list) do
  local s = {state = ''}
  for _, e in ipairs(surf.find_entities_filtered{position = {c.x, c.y}, force = P.force}) do
    local ghost = e.type == 'entity-ghost'
    if shown(e) and (ghost and e.ghost_name or e.name) == c.name and math.abs(e.position.x - c.x) < 0.1 and math.abs(e.position.y - c.y) < 0.1 then
      s.state = ghost and 'ghost' or 'up'
      if not ghost then
        s.marked = e.to_be_deconstructed()
        s.power = e.electric_network_id ~= nil and (not A.grid or e.electric_network_id == A.grid) and e.status ~= st.no_power -- low_power shows for a moment after every shot
        s.shot = e.type == 'electric-turret' and e.damage_dealt > 0 or nil
      end
    end
  end
  o.spots[i] = s
end
local b = A.box
if b then
  for _, e in ipairs(surf.find_entities_filtered{force = P.force, area = {{b.left_top.x, b.left_top.y}, {b.right_bottom.x, b.right_bottom.y}}, limit = 2000}) do
    if shown(e) then
      if e.type == 'entity-ghost' then local q = e.selection_box o.ghosts[#o.ghosts+1] = {name = e.ghost_name, x = e.position.x, y = e.position.y, box = {left_top = {x = q.left_top.x, y = q.left_top.y}, right_bottom = {x = q.right_bottom.x, y = q.right_bottom.y}}}
      elseif e.to_be_deconstructed() then o.marked = o.marked + 1 end
    end
  end
end
if A.at then
  for _, e in ipairs(surf.find_entities_filtered{type = {'turret', 'unit-spawner'}, force = 'enemy', position = A.at, radius = A.radius}) do
    if shown(e) then o.foes[#o.foes+1] = {name = e.name, x = e.position.x, y = e.position.y, worm = e.type == 'turret'} end
  end
  for _, k in ipairs(A.known) do if not P.force.is_chunk_visible(surf, chunk(k.x, k.y)) then o.foes[#o.foes+1] = k end end
end
return helpers.table_to_json(o)`;
// The open window of the pole: what the network can give and what it asks for, by kind, and the charge of its accumulators.
export const STRIKE_POWER = `local P = game.get_player(A.player)
local e = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not e or not e.valid or e.type ~= 'electric-pole' or not e.electric_network then return 'null' end
local f = e.electric_network.parent_network.flow_last_tick
return helpers.table_to_json{satisfaction = f.consumption_satisfaction, steady = (f.primary_output + f.secondary_output) * 60, solar = f.solar_output * 60, demand = (f.primary_demand + f.secondary_demand) * 60, stored = f.accumulator_energy}`;
// Which of these chunks the open map shows under fog, or not at all.
export const STRIKE_DIM = `local P = game.get_player(A.player)
local o = {}
for i, c in ipairs(A.chunks) do if not P.force.is_chunk_visible(P.surface, {c.x, c.y}) then o[#o+1] = i end end
return helpers.table_to_json(o)`;
// Own lasers round a point on the open map.
export const STRIKE_NEAR = `local P = game.get_player(A.player)
${CHARTED}local o, want = {}, {}
for _, n in ipairs(A.names) do want[n] = true end
for _, e in ipairs(P.surface.find_entities_filtered{force = P.force, type = 'electric-turret', area = {{A.at.x - A.tiles, A.at.y - A.tiles}, {A.at.x + A.tiles, A.at.y + A.tiles}}, limit = 200}) do
  if want[e.name] and shown(e) then o[#o+1] = {name = e.name, x = e.position.x, y = e.position.y, marked = e.to_be_deconstructed()} end
end
return helpers.table_to_json(o)`;

type Eyes = Pick<StrikeHands, 'bridge' | 'name'>;
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const obj = <T extends object>(v: T | unknown[]): T => (Array.isArray(v) ? ({} as T) : v);
export async function readStrikeSite(h: Eyes, at: Pos, known: Enemy[] = []): Promise<SiteRead> {
  const r = await query(h.bridge, STRIKE_SITE, { player: h.name, at, tiles: READ_TILES, parts: PARTS, items: [...PARTS, PACK], known });
  return { platform: !!r.platform, seen: !!r.seen, units: r.units ?? 0, speed: r.speed, strength: r.strength ?? 1, rate: r.rate ?? 1, ports: arr(r.ports), poles: arr(r.poles), foes: arr(r.foes), ghosts: arr(r.ghosts), lasers: arr(r.lasers), bare: arr(r.bare), nets: arr<NetRead>(r.nets).map((n) => ({ ...n, supply: obj(n.supply) })) };
}
export async function readStrikeNow(h: Eyes, list: Thing[], o: { box?: Box; grid?: number; at?: Pos; radius?: number; known?: Enemy[] } = {}): Promise<Now> {
  const r = await query(h.bridge, STRIKE_NOW, { player: h.name, list: list.map(({ name, x, y }) => ({ name, x, y })), ...o, known: o.known ?? [] });
  return { spots: arr(r.spots), foes: arr(r.foes), ghosts: arr(r.ghosts), marked: r.marked ?? 0 };
}
export async function readStrikeNear(h: Eyes, at: Pos, tiles: number, names: string[]): Promise<(Thing & { marked: boolean })[]> {
  return arr(await query(h.bridge, STRIKE_NEAR, { player: h.name, at, tiles, names }));
}

/** The open pole window, or null when none is open. */
export const readStrikePower = async (h: Eyes): Promise<Power | null> => (await query(h.bridge, STRIKE_POWER, { player: h.name })) ?? null;
/** Those of the chunks that are not in sight now. */
export const readStrikeDim = async (h: Eyes, chunks: Pos[]): Promise<Pos[]> => arr<number>(await query(h.bridge, STRIKE_DIM, { player: h.name, chunks })).map((i) => chunks[i - 1]!);

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const around = (p: Pos, half: number): Box => ({ left_top: { x: p.x - half, y: p.y - half }, right_bottom: { x: p.x + half, y: p.y + half } });
const middle = (b: Box): Pos => ({ x: Math.round((b.left_top.x + b.right_bottom.x) / 2), y: Math.round((b.left_top.y + b.right_bottom.y) / 2) });
const grown = (b: Box, by: number): Box => ({ left_top: { x: b.left_top.x - by, y: b.left_top.y - by }, right_bottom: { x: b.right_bottom.x + by, y: b.right_bottom.y + by } });
const round = (p: Pos) => `${Math.round(p.x)}, ${Math.round(p.y)}`;
const said = (l: Enemy[]): string => { const o = new Map<string, number>(); for (const e of l) { const n = e.name ?? (e.worm ? 'worm' : 'spawner'); o.set(n, (o.get(n) ?? 0) + 1); } return [...o].map(([n, c]) => `${c} ${n}`).join(', ') || 'nothing'; };

type Plan = Block & { front: number; ways: Thing[]; joins: Pos[]; kind: Kind; trees: number };

export async function laserStrike(h: StrikeHands, o: StrikeOptions): Promise<StrikeResult> {
  const res: StrikeResult = { ok: false }, t0 = Date.now(), aim = { x: o.x, y: o.y };
  const known: Enemy[] = [];
  const own = platformView(h, res, { alertTiles: BODY_TILES }), { refuse, guard, until, pointOf, screen } = own;
  const showMap = async (box: Box) => {
    const m = await h.looks.map(box, { refresh: true, keepOpen: true });
    if (!m.ok) refuse(`the map did not show the place (${m.reason}). Next: call again`);
    if ((await h.view()).render_mode !== 'chart_zoomed_in') refuse('the map cannot show the place at once from so far. Next: call again');
  };

  const onMap = (t: Pos, v: Awaited<ReturnType<StrikeHands['view']>>) => { const q = h.toScreen(t, v); return q.x >= CLEAR.x0 && q.x <= CLEAR.x1 && q.y >= CLEAR.y0 && q.y <= CLEAR.y1; };

  // ---------- hands ----------
  const hands = ghostHands(h, own);
  const takeAway = (t: Thing, ghost: boolean): Promise<boolean> =>
    hands.takeAway(t, ghost ? 'entity-ghost' : t.name, async () => { const s = (await readStrikeNow(h, [t])).spots[0]; return s?.state !== (ghost ? 'ghost' : 'up') || !!s.marked; });
  /** The ghosts of these parts; ghosts of somebody else stay. The lasers that stand among them may lie under the rectangle: it has to be quick, and
   *  their cross is taken off again. */
  const wipe = (box: Box, parts: Thing[]): Promise<void> => hands.wipe(parts, async () => {
    const now = await readStrikeNow(h, parts, { box: grown(box, 0.5) });
    return { mine: parts.filter((_, i) => now.spots[i]?.state === 'ghost'), keep: now.ghosts.filter((g) => !parts.some((q) => q.name === g.name && dist(q, g) < 0.1)).map((g) => g.box), marked: now.marked };
  });

  /** Takes the ghosts of a block and its pole lines away, and those of what falls now, until nothing fell for a few seconds; only what the strike drew, by name
   *  and place. How many of its ghosts are left, how many of its lasers stand. */
  const sweep = async (b: StrikePlace): Promise<{ left: Thing[]; stand: number }> => {
    const n = b.lasers.length, block = [...b.lasers.map((l) => ({ name: LASER, ...l })), ...b.poles], list = [...block, ...b.ways];
    const look = async () => {
      const now = await readStrikeNow(h, list), open = list.filter((_, i) => now.spots[i]?.state === 'ghost'), ways = open.filter((t) => b.ways.includes(t));
      return { inside: open.length - ways.length, ways, left: open, stand: now.spots.slice(0, n).filter((s) => s.state === 'up').length };
    };
    await showMap(grown(b.box, 6));
    let last = await look();
    for (let still = 0, end = Date.now() + SWEEP_SECONDS * 1000; ; last = await look()) {
      if (last.inside) await wipe(b.box, block);
      for (const w of last.ways) { if (!onMap(w, await h.view())) await showMap(around(w, 20)); await takeAway(w, true); }
      if (last.ways.length) await showMap(grown(b.box, 6));
      still = last.left.length ? 0 : still + 1;
      if (still >= (last.stand ? 8 : 2) || Date.now() >= end) break;
      await wait(1000);
    }
    const { left, stand } = last.left.length ? await look() : last;
    return { left, stand };
  };

  // ---------- strike: look and judge ----------
  let main: { grid: number; net: number } | undefined, plan: Plan | undefined, nest: Enemy[] = [], onward = false;
  /** Enough of the block's lasers stand with power, by the look at the site. */
  const holding = (p: StrikePlace, r: SiteRead) => p.lasers.filter((l) => r.lasers.some((q) => q.on !== false && dist(l, q) < 0.1)).length >= p.lasers.length * ENOUGH;
  const look = async (): Promise<void> => {
    await guard();
    const me = (await h.view()).position;
    await showMap(around(aim, 45));
    known.push(...[...new Map([...((await knownTo(h.bridge)?.dangers()) ?? []), ...seenSoFar(h.bridge)].filter((d) => !d.died && d.worm !== undefined && dist(d, aim) < READ_TILES)
      .map((d) => [`${d.x},${d.y}`, { x: d.x, y: d.y, worm: !!d.worm, ...(d.name ? { name: d.name } : {}) }])).values()]);
    const r = await readStrikeSite(h, aim, known);
    if (r.platform) refuse('this is a space platform');
    nest = nestAt(aim, r.foes);
    if (!nest.length) refuse(`no worm or spawner is known within ${NEST_TILES} tiles of ${round(aim)}${r.seen ? '' : ', and the place is not in sight'}. Next: look_threats names the nests`);
    const held = o.from?.find((p) => holding(p, r) && nest.some((e) => p.lasers.some((l) => dist(l, e) <= LASER_RANGE)));
    if (held) {
      plan = { lasers: held.lasers.map((l) => ({ name: LASER, ...l })), poles: held.poles, ways: held.ways, box: held.box, ends: [middle(held.box), middle(held.box)], front: 0, joins: [], kind: { name: held.poles[0]?.name ?? MEDIUM, supply: 0, wire: 0 }, trees: 0 };
      onward = true;
      res.block = middle(held.box);
      res.plan = `the block of ${held.lasers.length} lasers round ${round(res.block)} from an earlier call holds and has the nest in reach: go on from it, nothing new is drawn`;
      res.ok = true;
      return;
    }
    const behind = r.lasers.filter((l) => nest.some((e) => dist(l, e) <= BEHIND_TILES)).length;
    // Aimed at its edge a large nest is no smaller: what stands near the edge comes too.
    const home0 = r.ports.length ? r.ports.reduce((a, b) => (dist(b, aim) < dist(a, aim) ? b : a)) : me, edge = nest.reduce((a, b) => (dist(b, home0) < dist(a, home0) ? b : a));
    const comes = r.foes.filter((e) => nest.includes(e) || dist(e, edge) <= BEHIND_TILES);
    const full = o.lasers ?? lasersFor(comes, r.strength, behind), wanted = Math.min(LASERS.most, full);
    res.rule = `${wanted} lasers for ${said(comes)}: one point for each spawner and worm, two for a big worm, 1.75 lasers a point${r.strength > 1.005 ? `, divided by ${Math.round(Math.sqrt(r.strength) * 100) / 100} for your laser research` : ''}${behind ? `, half of the ${behind} lasers that stand there already taken off` : ''}, 8 to 30, because the biters of all spawners come at once; ${leastOf(wanted)} are enough to go`;
    if (full > LASERS.most) refuse(`this nest is too strong for one block: ${full} lasers for ${said(comes)}, one call places at most ${LASERS.most}; too few are overrun, and the roboport behind them too. Next: research laser damage and laser shooting speed until both together make ${Math.ceil(strengthFor(comes) * 10) / 10} times (now ${Math.round(r.strength * 10) / 10}), or take a smaller nest first`);
    const notes: string[] = [];
    if (!r.seen) notes.push('the nest is not in sight: how it goes will not be seen. A roboport or radar nearer to it shows it');

    // ----- the roboport -----
    const live = r.ports.filter((p) => p.on && p.net !== undefined && p.grid !== undefined && r.nets.some((n) => n.id === p.net && n.all > 0));
    const known_ = await protos(h.bridge, [MEDIUM, SUBSTATION]), kindOf = (name: string): Kind => ({ name, supply: known_[name]!.supplyArea!, wire: known_[name]!.wireReach! });
    const homeOf = (l: Pos[]): Pos => l.reduce((a, b) => (dist(b, aim) < dist(a, aim) ? b : a), l[0] ?? me);
    const nets = [...new Set(live.map((p) => p.net!))].map((id) => ({ net: r.nets.find((n) => n.id === id)!, ports: live.filter((p) => p.net === id) })).sort((a, b) => dist(homeOf(a.ports), aim) - dist(homeOf(b.ports), aim));

    // ----- free ground, asked once for each place -----
    const ground = new Map<string, 0 | 1 | 2>(), key = (t: Thing) => `${t.name} ${t.x} ${t.y}`;
    const ask = async (list: Thing[]): Promise<void> => {
      const open = [...new Map(list.filter((t) => !ground.has(key(t))).map((t) => [key(t), t])).values()];
      for (let i = 0; i < open.length; i += 300) {
        const part = open.slice(i, i + 300), ok = await canPlace(h.bridge, h.name, part.map((t) => ({ name: t.name, position: { x: t.x, y: t.y }, direction: 'north' })));
        part.forEach((t, j) => ground.set(key(t), ok[j]!.ok ? 0 : ok[j]!.blockedBy?.split(', ').every((n) => NATURAL.test(n)) ? 1 : 2));
      }
    };
    let why = '';
    const search = async (n: number, kind: Kind, ports: PortRead[]): Promise<Plan | undefined> => {
      const all = places(nest, r.foes, homeOf(ports), ports, n, kind).slice(0, MOST_PLACES);
      if (!all.length) return undefined;
      const grid = ports.find((p) => dist(p, homeOf(ports)) < 0.1)!.grid!, standing = r.poles.filter((p) => p.grid === grid);
      const fits: (typeof all[number] & { trees: number })[] = [];
      for (let i = 0; i < all.length && fits.length < 5; i += 30) {
        const part = all.slice(i, i + 30);
        await ask(part.flatMap((b) => [...b.lasers, ...b.poles]));
        for (const b of part) {
          const on = [...b.lasers, ...b.poles].map((t) => ground.get(key(t))!), trees = on.filter((x) => x === 1).length;
          if (!on.includes(2) && trees <= MOST_TREES) fits.push({ ...b, trees });
        }
      }
      if (!fits.length) { why = `no free ground for ${n} lasers 16 to 20 tiles from the nearest worm on your side of the nest: water, cliffs, buildings or more than ${MOST_TREES} trees stand on all ${all.length} places tried. Next: clear trees there (robots take what the deconstruction planner marks), or call for another nest`; return undefined; }
      for (const b of fits.sort((x, y) => x.trees - y.trees)) {
        const w = await waysBack(b, standing, kind, async (list) => { await ask(list); return list.map((t) => ground.get(key(t)) === 0); });
        if ('why' in w) { why = `${w.why}. Next: put poles from there towards the block first (robot_build)`; continue; }
        const line = joined([...b.poles, ...w.poles], standing, kind.wire);
        if (!line.all) { why = 'the pole line does not join the network. Next: put poles nearer to the nest first (robot_build)'; continue; }
        return { ...b, ways: w.poles, joins: w.joins, kind };
      }
      return undefined;
    };
    const enough = (p: Plan, stock: Record<string, number>) => (stock[p.kind.name] ?? 0) >= SPARE_POLES * (p.poles.length + p.ways.length);
    let net: NetRead | undefined, ports: PortRead[] = [];
    const best = async (n: number): Promise<Plan | undefined> => {
      for (const c of net ? [{ net, ports }] : nets) {
        let p: Plan | undefined;
        if ((c.net.supply[SUBSTATION] ?? 0) >= 2 * SPARE_POLES) { p = await search(n, kindOf(SUBSTATION), c.ports); if (p && !enough(p, c.net.supply)) p = undefined; }
        p ??= await search(n, kindOf(MEDIUM), c.ports);
        if (p) { net = c.net; ports = c.ports; return p; }
      }
      return undefined;
    };
    plan = await best(wanted);
    if (!plan && !why) {
      // ----- no roboport reaches a place: where one would -----
      const from = homeOf(r.ports.length ? r.ports : r.poles), spots = portSpots(nest, r.foes, from);
      const ok = await canPlace(h.bridge, h.name, spots.map((p) => ({ name: 'roboport', position: p, direction: 'north' }))), at = spots[ok.findIndex((x) => x.ok)];
      const dark = r.ports.find((p) => !live.includes(p) && dist(p, aim) < 75);
      if (at) res.roboport_at = at;
      refuse(`${dark ? `the roboport at ${round(dark)} has no power or no construction robots` : 'no working roboport reaches a place 16 to 20 tiles from the nearest worm'}. Next: ${dark ? 'mend that, or ' : ''}${at ? `build a roboport at ${round(at)}, outside every worm's reach, on the power network, with construction robots, and a passive-provider-chest and a storage-chest beside it` : 'build a roboport 35 to 50 tiles from the nest (no free place was found)'}; then call again`);
    }
    if (!plan) refuse(why);

    // ----- the stock and the power -----
    const grid = ports.find((p) => dist(p, homeOf(ports)) < 0.1)!.grid!, pole = r.poles.filter((p) => p.grid === grid).sort((a, b) => dist(a, plan!.joins[0]!) - dist(b, plan!.joins[0]!))[0]!;
    await showMap(around(pole, 20));
    await h.click(await pointOf(pole));
    const w = (await until(() => readStrikePower(h), (x) => x !== null, 1500)).value;
    // One Escape, then wait: a game that answers late takes a second one for the map itself, and every map key after it is out of step (measured).
    if (w) { await h.tap('toggle-menu'); if (!(await until(own.screen, (s) => s.opened === 0, 4000)).held) await own.closeWindows(); }
    if (!w) refuse(`the window of the pole at ${round(pole)} did not open: the power to spare is unknown. Next: call again`);
    const old = r.ghosts.filter((g) => g.net === net!.id), few = old.length <= FEW_GHOSTS ? old : [], owed = (name: string) => few.filter((g) => g.name === name).length;
    const have = (p: Plan): Have => ({ lasers: (net!.supply[LASER] ?? 0) - owed(LASER), poles: (net!.supply[p.kind.name] ?? 0) - owed(p.kind.name), packs: (net!.supply[PACK] ?? 0) + ports.reduce((s, q) => s + (q.packs ?? 0), 0), robots: net!.free - few.length, watts: lastingWatts(w!, LASER_STRIKE_SECONDS), each: LASER_WATTS * r.rate });
    const parts = (p: Plan) => p.poles.length + p.ways.length;
    const whole = { lasers: wanted, poles: SPARE_POLES * parts(plan!), packs: wanted };
    const less = Math.max(leastOf(wanted), carried(wanted, parts(plan!), plan!.trees, have(plan!)));
    if (less < wanted) { await showMap(around(aim, 45)); plan = (await best(less)) ?? plan; }
    const p = plan!, view = await readRobots(h.bridge, h.name), chest = chestToFill(view.chests, [net!.id], LASER, homeOf(ports));
    main = { grid, net: net!.id };
    const missing: string[] = w!.satisfaction < 0.99 ? [`power: the network is short already (${Math.round(w!.satisfaction * 100)} % of what is asked): mend that first`] : [];
    missing.push(...lacking(p.lasers.length, parts(p), p.kind.name, p.trees, have(p), { chest: chest ? `the ${chest.name} at ${chest.position.x}, ${chest.position.y}` : 'a passive-provider-chest inside the logistic square of the roboport' }, { whole }));
    if (missing.some((m) => m.startsWith('bring'))) notes.push(KEEP_FILLED);
    if (w!.solar > 0 && lastingWatts(w!, LASER_STRIKE_SECONDS) < p.lasers.length * LASER_WATTS * r.rate) notes.push(`the ${Math.round(w!.solar / 1e5) / 10} MW of the solar panels do not count: they give nothing at night. Accumulators count with what is stored in them, spread over the strike`);
    // A worm nobody sees shoots at the block too.
    await showMap(around(middle(p.box), 45));
    const reach = Math.max(reachOf({ x: 0, y: 0, worm: true }), ...r.foes.filter((f) => f.worm).map(reachOf)), chunks = dimChunks(p.box, reach), dim = await readStrikeDim(h, chunks);
    if (dim.length) {
      const where = `${dim.length} of ${chunks.length} chunks from which a worm reaches the block are not in sight, round ${dim.map((c) => `${c.x * 32 + 16}, ${c.y * 32 + 16}`).join('; ')}`;
      if (dim.length > chunks.length * MOST_DIM) missing.push(`sight: ${where}: unknown worms may stand there. Put a radar beside the roboport, or a roboport nearer, and wait until the map shows them`);
      else notes.push(`${where}: a worm there would not be known`);
    }
    if (old.length > FEW_GHOSTS) {
      const foe = r.foes.find((f) => f.worm && old.some((g) => dist(f, g) <= reachOf(f))), shot = foe ? old.filter((g) => dist(foe, g) <= reachOf(foe)) : [];
      missing.push(`${old.length} old ghosts of ${[...new Set(old.map((g) => g.name))].join(', ')} in the network would take the parts, the first at ${round(old[0]!)}: ${shot.length ? `${removeText(shot)} takes the ${shot.length} a worm reaches${shot.length < old.length ? '; let the robots finish the others' : ''}` : 'let the robots finish them; those nobody needs go with remove_ghosts'}`);
    }
    const near = r.bare.filter((b) => p.lasers.some((l) => dist(l, b) < PEOPLE_TILES) || r.foes.some((f) => f.worm && dist(f, b) < reachOf(f)));
    for (const b of near) missing.push(`${b.name === h.name ? 'you stand' : `${b.name} stands`} at ${round(b)} without armour: ${b.name === h.name ? 'go back or gear_up' : 'ask in chat to go back'} first`);
    res.block = middle(p.box);
    res.plan = `${p.lasers.length} ${LASER} in ${p.lasers.length > 16 ? 3 : 2} rows round ${round(res.block)}, front ${Math.round(p.front)} tiles from the nearest ${nest.some((e) => e.worm) ? 'worm' : 'spawner'}; ${parts(p)} ${p.kind.name}, joined to the network at ${p.joins.map(round).join(' and ')}`;
    flight = dist(chest?.position ?? homeOf(ports), res.block) / r.speed;
    if (dist(p.joins[0]!, p.joins[1]!) < 0.1) notes.push('both pole lines end at the same standing pole: a second one there makes it safer');
    if (p.trees) notes.push(`robots first clear trees or rocks at ${p.trees} places`);
    if (r.units) notes.push(`${r.units} biters are in sight near the nest`);
    if (notes.length) res.notes = notes;
    if (missing.length) { res.missing = missing; refuse(`not ready, nothing was drawn: ${missing[0]}${missing.length > 1 ? ` (and ${missing.length - 1} more, see missing)` : ''}. Next: bring all of that, then call again`); }
    res.ok = true;
  };

  // ---------- strike: watch and end ----------
  const placeOf = (p: Plan): StrikePlace => ({ box: p.box, lasers: p.lasers.map(({ x, y }) => ({ x, y })), poles: p.poles, ways: p.ways });
  let count = { stand: 0, power: 0, shot: 0 }, gaveUp = false, flight = 0;
  const watch = async (drawn: number): Promise<void> => {
    const p = plan!, all = [...p.lasers, ...p.poles, ...p.ways], n = p.lasers.length, box = p.box;
    const centre = { x: nest.reduce((s, e) => s + e.x, 0) / nest.length, y: nest.reduce((s, e) => s + e.y, 0) / nest.length };
    await showMap(grown(box, 6));
    const alive = (now: Now) => nest.filter((e) => now.foes.some((f) => dist(e, f) < 0.6));
    const read = async () => {
      const now = await readStrikeNow(h, all, { box, ...(main ? { grid: main.grid } : {}), at: centre, radius: NEST_TILES + 20, known });
      const l = now.spots.slice(0, n);
      count = { stand: l.filter((s) => s.state === 'up').length, power: l.filter((s) => s.state === 'up' && s.power).length, shot: l.filter((s) => s.shot).length };
      res.lasers = { asked: n, stand: count.stand, with_power: count.power, have_shot: count.shot };
      const left = alive(now);
      res.nest = { killed: said(nest.filter((e) => !left.includes(e))), left: left.map((e) => `${e.name ?? (e.worm ? 'worm' : 'spawner')} at ${round(e)}`) };
      res.built = all.filter((_, i) => now.spots[i]?.state === 'up').map(({ name, x, y }) => ({ name, x, y }));
      return { now, left };
    };
    const seconds = () => (Date.now() - drawn) / 1000, limit = o.watchSeconds ?? WATCH_SECONDS, judge = Math.min(Math.max(JUDGE_SECONDS, flight + LANDED_SECONDS), limit);
    let last = await read(), quiet = 0, best = 0;
    for (;;) {
      best = Math.max(best, count.power);
      const reached = last.left.some((e) => p.lasers.some((l) => dist(l, e) <= LASER_RANGE));
      if (seconds() >= judge && (count.power < n * ENOUGH || (reached && !count.shot))) { gaveUp = true; break; }
      quiet = !reached && count.power >= n * ENOUGH ? quiet + 1 : 0;
      if (quiet >= 3 || seconds() >= limit) break;
      await guard();
      await wait(1000);
      last = await read();
    }
    if (gaveUp) {
      const then = { ...res.lasers! };
      const { left: open, stand } = await sweep(placeOf(p));
      res.clean = !open.length;
      res.remains = stand > 0;
      res.lasers = { ...res.lasers!, stand };
      res.line = `given up: ${Math.round(judge)} s after the drawing only ${then.with_power} of ${n} lasers stood with power, ${then.have_shot} had shot (at most ${best} at once)`;
      res.next = `${open.length ? `${open.length} ghosts are still there: ${removeText(open)}` : 'all remaining ghosts were taken away'}${stand ? `; ${stand} lasers still stand: action take_back at ${round(middle(box))}, their ghosts would call robots when they fall` : ''}. Look why (robots, power, a wave of biters), then strike again when dry_run finds all ready`;
      refuse(`the strike did not hold: ${then.with_power} of ${n} lasers stood with power`);
    }
    const next = last.left.length ? last.left.reduce((a, b) => (dist(b, middle(box)) < dist(a, middle(box)) ? b : a)) : undefined, at = round(middle(box));
    res.line = `${count.stand} of ${n} lasers stand, ${count.power} with power, ${count.shot} have shot; killed: ${res.nest!.killed}; left: ${said(last.left)}`;
    res.next = next
      ? `forward: laser_strike at ${round(next)}, a new block nearer to what is left${last.left.some((e) => p.lasers.some((l) => dist(l, e) <= LASER_RANGE)) ? ' (this one still shoots at some of it: look again in half a minute first)' : ''}; when that stands, take this one back: action take_back at ${at}`
      : `the nest is dead. Forward: laser_strike at the next nest look_threats names; then, or when none is left, take this block back: action take_back at ${at}`;
    res.ok = res.clean = true;
  };

  /** A call that was stopped: enough lasers stood with power at the last look, so the block stays. */
  const stays = (n: number, at: Pos): boolean => {
    if (!count.stand || count.power < n * ENOUGH) return false;
    res.holds = true;
    res.line ??= `${count.stand} of ${n} lasers stand, ${count.power} with power`;
    res.next = `the block round ${round(at)} holds and shoots on, robots mend it: leave its ghosts. When you are safe, make the same call again: it goes on from there`;
    return true;
  };
  const strike = async (): Promise<void> => {
    await own.run(look, LOOK_SECONDS);
    if (!res.ok || !plan) { res.clean = true; return; }
    const p = plan, all = [...p.poles, ...p.ways, ...p.lasers];
    if (o.dryRun) { res.clean = true; res.line = `ready: ${res.plan}`; res.next = 'call again with dry_run false'; return; }
    res.ok = false;
    count = { stand: 0, power: 0, shot: 0 };
    try { await o.note?.(placeOf(p)); } catch (e) {
      res.clean = true;
      res.reason = `nothing was drawn: the strike could not be noted for the team (${(e as Error).message.slice(0, 120)}), and without that nobody takes its ghosts away when it is stopped. Next: call again`;
      return;
    }
    const built: RobotBuildResult = onward ? { ok: true } : await (o.build ?? robotBuild)(h, { alertTiles: BODY_TILES, entities: all.map(({ name, x, y }) => ({ name, x, y })), watchSeconds: 0, ...(o.drawing ? { drawing: o.drawing } : {}) });
    const drawn = Date.now();
    if (!built.ok && !built.placed) { if (!built.interrupted) res.clean = true; res.reason = built.reason; if (built.next) res.next = built.next; if (built.interrupted) res.interrupted = built.interrupted; return; }
    if (built.interrupted) res.interrupted = built.interrupted;
    await own.run(() => watch(drawn), WATCH_SECONDS + 60);
    if (!res.ok && !gaveUp && stays(p.lasers.length, middle(p.box))) return;
    if (!res.ok && !gaveUp && !res.next) res.next = `the call ended before the strike did: ghosts may wait there: ${removeText(all)} takes them away, when the lasers do not hold`;
  };

  // ---------- take back ----------
  const back = async (): Promise<void> => {
    await guard();
    await showMap(around(aim, BACK_TILES + 1));
    const near = () => readStrikeNear(h, aim, BACK_TILES, [LASER]), all = await near(), list = blockOf(all, aim);
    // Only this block: the next one, that stands farther forward, may be nearer than its own width.
    const find = async () => (await near()).filter((t) => list.some((q) => dist(q, t) < 0.1));
    if (!list.length) refuse(`no laser turrets of yours within ${BACK_TILES} tiles of ${round(aim)}`);
    const r = await readStrikeSite(h, aim, []), port = (t: Pos) => r.ports.find((q) => q.on && r.nets.some((n) => n.id === q.net && n.all > 0) && Math.abs(q.x - t.x) <= q.half && Math.abs(q.y - t.y) <= q.half);
    const out = list.filter((t) => !port(t));
    if (out.length) refuse(`no working roboport with construction robots reaches ${out.length} of ${list.length} lasers, the first at ${round(out[0]!)}. Next: pick_up_entity them by hand`);
    if (!(await readRobots(h.bridge, h.name)).chests.some((c) => c.mode === 'storage' && list.some((t) => port(t)!.net === c.network))) refuse('the network has no storage-chest: the robots would not know where to put the lasers. Next: build one inside the logistic square of the roboport');
    const alive = r.foes.filter((f) => list.some((t) => dist(t, f) <= (f.worm ? reachOf(f) : LASER_RANGE)));
    if (alive.length) res.notes = [`${said(alive)} still live near: without the lasers their biters are free to come`];
    if (list.length < all.length) (res.notes ??= []).push(`${all.length - list.length} more lasers within ${BACK_TILES} tiles are of another block and stay, the first at ${round(all.find((t) => !list.includes(t))!)}`);
    if (o.dryRun) { res.ok = true; res.line = `${list.length} laser turrets would be taken back round ${round(aim)}`; res.next = 'call again with dry_run false'; return; }
    const failed: Thing[] = [];
    for (const t of list) if (!t.marked && !await takeAway(t, false)) failed.push(t);
    let left = await find();
    for (const end = Date.now() + (o.watchSeconds ?? WATCH_SECONDS) * 1000; left.length && Date.now() < end; left = await find()) { await guard(); await wait(1000); }
    res.taken = list.length - left.length;
    res.line = `${res.taken} of ${list.length} laser turrets are on their way into the chests`;
    if (failed.length) refuse(`${failed.length} could not be marked, the first ${failed[0]!.name} at ${round(failed[0]!)}. Next: call again`);
    res.next = left.length ? 'the robots go on by themselves; the same call says how far it is' : 'the lasers lie in the network for the next strike; the poles stay, the next block can join them';
    res.ok = true;
  };

  // ---------- the ghosts of a strike that was stopped ----------
  const sweepUp = async (): Promise<void> => {
    await guard();
    const b = o.place!, at = round(middle(b.box)), n = b.lasers.length;
    await showMap(grown(b.box, 6));
    const power = (await readStrikeNow(h, b.lasers.map((l) => ({ name: LASER, ...l })))).spots.filter((s) => s.state === 'up' && s.power).length;
    if (power && power >= n * ENOUGH) {
      res.ok = res.clean = res.holds = true;
      res.line = `The block of the laser_strike at ${at}, whose call was stopped, holds: ${power} of ${n} lasers stand with power. Its ghosts stay for the robots; the next laser_strike there goes on from it.`;
      return;
    }
    const { left, stand } = await sweep(b);
    res.clean = !left.length;
    res.remains = stand > 0;
    if (left.length) refuse(`${left.length} ghosts of the strike at ${at} are still there`);
    res.line = `The ghosts of the laser_strike at ${at}, which was stopped, are taken away${stand ? `; ${stand} of its lasers still stand: action take_back at ${at}, or their ghosts call robots when they fall` : ''}.`;
    res.ok = true;
  };

  if (o.action === 'strike') await strike(); else if (o.action === 'sweep') await own.run(sweepUp, STRIKE_SWEEP_SECONDS); else await own.run(back, BACK_SECONDS);
  res.seconds = Math.round((Date.now() - t0) / 1000);
  return res;
}
