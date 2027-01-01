// laser_strike: kills a nest with laser turrets that construction robots place. One call looks at the nest on the map, works out the block
// (strike-plan.ts), refuses with what is missing, draws the poles and, when they have power, all lasers through robot_build, looks on for a minute,
// and takes the ghosts away again when too little stands, so that nothing trickles into the fire. Creep does so block after block towards the
// nest; a block that worms outrange stays as bait. It also takes a used block back. The character
// stays where it is. Plain code, no model; only mouse and keyboard, every read is of the open map.
import { query, CHARTED, type Box, type Pos } from '../senses.ts';
import { readStrikeDim } from '../in-sight.ts';import { canPlace, protos } from '../build.ts';
import { readCombat } from '../combat.ts';
import { readReach, robotBuild, ROBOT_BUILD_SECONDS, type RobotBuildHands, type RobotBuildResult } from './robot-build.ts';
import { CLEAR, platformView, wait, type ViewResult } from './platform-view.ts';
import { ALL_CHESTS, chestToFill, readRobots, type Spot } from '../robots.ts';
import { ghostHands, removeText } from './remove-ghosts.ts';
import { knownTo, seenSoFar } from '../threats.ts';
import { blockAt, blockOf, carried, CREEP, creepFront, creepPlaces, creepWay, dimChunks, ENOUGH, groupsClearOf, joined, lacking, fireWatts, BURST_SECONDS, lowestSolar, SOLAR_SECONDS, sunFor, nearerPorts, PORT_GAIN, LASER, LASER_WATTS, LASER_RANGE, LASERS, lasersFor, leastOf, robotsFor, MOST_DIM, MOST_TREES, NEST_TILES, nestAt, nextPorts, outranged, places, portSpots, reachOf, shotAt, SPARE_LASERS, SPARE_POLES, stepLasers, strengthFor, wave, waysBack,
  atGuardSpot, FORWARD, GUARD, GUARD_SPOTS, guardOf,
  type Block, type Enemy, type Have, type Kind, type Power, type StandPole, type Thing } from './strike-plan.ts';

export const LASER_STRIKE = { name: 'laser_strike', version: 2 } as const;
/** How long the call looks on after the last ghost, and when too few lasers with power end it. */
export const WATCH_SECONDS = 60, JUDGE_SECONDS = 25;
/** Robots without speed research fly 3.6 tiles a second: the block is judged this long after the flight from the chest, at the earliest at JUDGE_SECONDS. */
const LANDED_SECONDS = 12;
/** After giving up: ghosts of lasers that fall now are taken away for so long, or until nothing fell for a few seconds. */
const SWEEP_SECONDS = 45;
const LOOK_SECONDS = 60, BACK_SECONDS = 110;
/** The whole sweep after a strike that was stopped, below the limit of the hook it runs in (HOOK_TIMEOUT_MS in agent/src/loop.ts). */
export const STRIKE_SWEEP_SECONDS = SWEEP_SECONDS + 25;
/** The accumulators have to last so long. */
const FIRE_SECONDS = LOOK_SECONDS + ROBOT_BUILD_SECONDS + WATCH_SECONDS + 60;
/** Poles stand first and alone: lasers draw every enemy at once and cannot shoot without power. So long after drawing them, at the least, the block's poles
 *  must stand on the network, or no laser is drawn. */
export const POWER_SECONDS = 45;
/** The wait for the poles ends early once every construction robot of the network is idle in two looks in a row: none is on the way. */
const DISPATCH_SECONDS = 10, IDLE_LOOK_SECONDS = 5;
/** So often in one call the lasers that wait are taken off again because a pole of the block fell, until it stands. */
const MOST_RELIGHTS = 3;
export const LASER_STRIKE_SECONDS = FIRE_SECONDS + ROBOT_BUILD_SECONDS + POWER_SECONDS;
/** A creep begins no further step after so long; a step is watched for so long; a block that lost a third is waited for so long; it goes on when nothing
 *  died any more for so long. */
export const CREEP_SECONDS = 240, STEP_SECONDS = 90, MEND_SECONDS = 45, SETTLE_SECONDS = 20;
export const LASER_CREEP_SECONDS = CREEP_SECONDS + LASER_STRIKE_SECONDS + MEND_SECONDS;
/** So often in one call a creep waits for a front block that still shoots before it looks for the next place. */
const MOST_WAITS = 4;
/** Lasers that stay of a block as an outpost; the rest comes back. */
export const OUTPOST = 6;
/** So many poles of the network are clicked for its window, the later ones if possible this far from those that failed. */
const POLE_TRIES = 4, POLE_APART = 8;
const MEDIUM = 'medium-electric-pole', SUBSTATION = 'substation', PACK = 'repair-pack';
/** Things of ours whose ghosts take the strike's parts. */
const PARTS = [LASER, MEDIUM, SUBSTATION];
/** How far round the point the map is read. */
const READ_TILES = 110;
/** A laser is offered for mining only this near to the point on both axes: farther out it may face a nest beyond the read. */
const CANDIDATE_TILES = READ_TILES - 40;
/** An attack this near the body ends the call; farther off the body is safe, the block itself is under fire. */
const BODY_TILES = 10;
/** An alert so near a bait block of the creep is the bait's (as agent/src/bait-call.ts), and no enemy that moves may be so near the body. */
const BAIT_TILES = 15, CALM_TILES = 25;
/** readReach counts units this far round the box it is given; its answer is kept so long. */
const UNIT_MARGIN = 20, CALM_MS = 1000;
/** Nobody without armour this near to the block. */
const PEOPLE_TILES = 40;
/** take_back takes what is this near to the point. */
const BACK_TILES = 16;
/** Lasers of an earlier block this near to the nest draw its biters too. */
const BEHIND_TILES = 45;
/** Lasers this near to each other count as one block when no note tells of it. */
const BLOCK_TILES = 12;
/** So few old ghosts are only taken off the stock: a laser that just fell is one. */
const FEW_GHOSTS = 2;
/** Places for the block that are tried against the ground. */
const MOST_PLACES = 600;
/** How the store stays full without trips. */
/** Own lasers that may be mined: none within GUARD.tiles of a roboport (they shield the store), none within BLOCK_TILES of a laser of the front,
 *  the planned block or a bait, out of the reach of every known worm and spawner, and far enough inside the read that a nest in their reach was read. What else one guards (drills, belts, walls) is not read, so they
 *  are only candidates. Grouped, the nearest to the store first. */
function laserCandidates(r: SiteRead, aim: Pos, home: Pos, used: Pos[]): string {
  const inside = (l: Pos) => Math.abs(l.x - aim.x) <= CANDIDATE_TILES && Math.abs(l.y - aim.y) <= CANDIDATE_TILES;
  let free = r.lasers.filter((l) => inside(l) && !r.ports.some((p) => dist(l, p) <= GUARD.tiles) && !used.some((u) => dist(u, l) <= BLOCK_TILES) && r.foes.every((f) => dist(f, l) > Math.max(LASER_RANGE, f.worm ? reachOf(f) : 0))).sort((a, b) => dist(a, home) - dist(b, home));
  const groups: string[] = [];
  while (free.length && groups.length < CANDIDATE_GROUPS) {
    const group = [free[0]!];
    for (let i = 0; i < group.length; i++) group.push(...free.filter((l) => !group.includes(l) && dist(l, group[i]!) <= BLOCK_TILES));
    free = free.filter((l) => !group.includes(l));
    groups.push(`${group.length} ${LASER}, the nearest at ${group[0]!.x}, ${group[0]!.y}`);
  }
  return groups.length ? `candidates to mine before any trip home (keep any that guard the store, a roboport, the front, drills, belts, walls, a power line or an outpost): ${groups.join('; ')}` : '';
}
/** So many groups of candidates are named. */
const CANDIDATE_GROUPS = 3;
/** A creep's bait dies with the robots that would mend it under fire. */
const NO_PACKS = 'for a creep keep repair packs out of the roboport and the store until the nest is dead; bait is replaced, not mended';
/** So long a creep waits between two stages for robots that fly or charge, when its network has this many at all. */
export const IDLE_SECONDS = 40;
export const SEEN_MS = 10_000;
const IDLE_FLEET = 10;
const KEEP_FILLED = "To keep the store filled without trips: a buffer-chest there with chest_request for these amounts, when the roboport's network also reaches the mall; robots build from it. They never take from a requester-chest: from that an inserter has to fill a passive-provider-chest";
const NATURAL = /^(tree|dead-|dry-|.*-rock|rock-|.*-tree)/;

/** What a strike draws: the block with its box, and the two pole lines outside it. */
export type StrikePlace = { box: Box; lasers: Pos[]; poles: Thing[]; ways: Thing[];
  /** Construction robots of the network when the creep that noted it began: a later call counts the losses from there. */ robots?: number;
  /** Worms it cannot reach shoot at it. It stays on purpose while the nest lives, keeps them busy and is mended as long as the network has lasers. */ bait?: boolean };
/** sweep: takes away the ghosts of the strike at `place`, which was stopped; no player asks for it, the runtime does (agent/src/strike-note.ts). */
export type StrikeOptions = { x: number; y: number; action: 'strike' | 'creep' | 'take_back' | 'outpost' | 'sweep'; dryRun?: boolean; place?: StrikePlace;
  /** Told of the whole block before the first ghost, so that whoever comes later can take it away. A throw: nothing is drawn. */ note?: (place: StrikePlace) => Promise<void>;
  /** Told of every ghost before the first is drawn: the team leaves them to the robots. */ drawing?: (ghosts: Spot[]) => Promise<void>; /** Blocks of earlier calls that held when somebody last looked (strike-note.ts): one of them that still does is gone on with. */ from?: StrikePlace[];
  /** Told which lasers a look found standing, per block at most once in SEEN_MS; the tick is read before the look. */ seen?: { tick: () => Promise<number>; tell: (lasers: (Pos & { power: boolean })[], tick: number) => Promise<void> };
  /** For tests. */ creepSeconds?: number; idleSeconds?: number; watchSeconds?: number; build?: typeof robotBuild; /** For measurements in the lab: so many lasers, whatever the rule says. */ lasers?: number };
export type StrikeHands = RobotBuildHands;
export type StrikeResult = ViewResult & {
  line?: string; plan?: string; rule?: string; /** What has to be there first, each with the next step. */ missing?: string[]; notes?: string[];
  /** Where a roboport would reach the nest from. */ roboport_at?: Pos;
  lasers?: { asked: number; stand: number; with_power: number; have_shot: number }; nest?: { killed: string; left: string[] }; /** The middle of the block, for take_back. */ block?: Pos;
  taken?: number; seconds?: number; built?: Spot[];
  /** No ghost of this strike waits any more, or it came to its end and holds. Not set: a stop came between. */ clean?: boolean;
  /** Lasers of a strike that did not hold still stand: each that falls leaves a new ghost. */ remains?: boolean;
  /** Blocks that a creep placed in this call, and for each block it noted, in order, whether it holds now. */ steps?: number; held?: boolean[];
  /** Where the body may stand. */ stay?: string;
  /** The store has no guard: the lasers and poles that make one round its roboport. */ guard?: { at: Pos; spots: Thing[] };
  /** The call was stopped, but enough lasers stand with power: the block stays, its ghosts are its mending. */ holds?: boolean;
  /** No worm or spawner of the nest at x, y is left. */ dead?: boolean;
};

type PortRead = Pos & { half: number; on: boolean; /** Repair packs in it: robots carry them there from the chests and take them from there. */ packs?: number; net?: number; grid?: number };
type NetRead = { id: number; free: number; all: number; supply: Record<string, number>; /** Laser turrets its construction robots carry now. */ flying?: number };
type SiteRead = { platform: boolean; ports: PortRead[]; nets: NetRead[]; poles: (StandPole & { name: string; grid: number })[]; foes: Enemy[]; seen: boolean; ghosts: (Thing & { net: number })[]; lasers: (Pos & { /** With power. */ on?: boolean })[]; /** Own turrets of other kinds that can fire. */ turrets: Pos[]; bare: { name: string; x: number; y: number }[]; units: number; /** Of a construction robot, tiles a second. */ speed: number; /** Damage times speed that research gives a laser turret, 1 without. */ strength: number; /** The speed alone: every shot takes its energy. */ rate: number };

// With the map open on the nest: own roboports with their squares and power line, what their networks hold, poles, worms and spawners in
// sight, old ghosts of the strike's parts in the squares (each belongs to the network that reaches it), and people without armour.
export const STRIKE_SITE = `local P = game.get_player(A.player)
${CHARTED}local surf, force = P.surface, P.force
local o = {platform = surf.platform ~= nil, ports = {}, nets = {}, poles = {}, foes = {}, ghosts = {}, lasers = {}, turrets = {}, bare = {}, units = 0, speed = prototypes.entity['construction-robot'].speed * 60 * (1 + force.worker_robots_speed_modifier), rate = 1 + force.get_gun_speed_modifier('laser'), strength = (1 + force.get_ammo_damage_modifier('laser')) * (1 + force.get_gun_speed_modifier('laser')) * (1 + force.get_turret_attack_modifier('laser-turret')), seen = P.force.is_chunk_visible(surf, chunk(A.at.x, A.at.y))}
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
  local flying = 0
  for _, b in ipairs(n.construction_robots) do
    if b.surface == surf and shown(b) then
      local hand = b.get_inventory(defines.inventory.robot_cargo)
      if hand then flying = flying + hand.get_item_count(A.parts[1]) end
    end
  end
  o.nets[#o.nets+1] = {id = id, free = n.available_construction_robots, all = n.all_construction_robots, supply = supply, flying = flying}
end
for _, e in ipairs(surf.find_entities_filtered{name = A.parts[1], force = force, area = area, limit = 300}) do
  if shown(e) then o.lasers[#o.lasers+1] = {x = e.position.x, y = e.position.y, on = e.electric_network_id ~= nil and e.status ~= defines.entity_status.no_power} end
end
for _, e in ipairs(surf.find_entities_filtered{type = {'ammo-turret', 'electric-turret', 'fluid-turret'}, force = force, area = area, limit = 300}) do
  local s = e.status
  if shown(e) and e.name ~= A.parts[1] and s ~= defines.entity_status.no_ammo and s ~= defines.entity_status.no_power and s ~= defines.entity_status.no_fluid then o.turrets[#o.turrets+1] = {x = e.position.x, y = e.position.y} end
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
type Now = { /** Biters near, when asked. */ units: number; spots: SpotNow[]; foes: Enemy[]; ghosts: GhostNow[]; marked: number };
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
  if A.units then
    o.units = 0
    for _, e in ipairs(surf.find_entities_filtered{type = 'unit', force = 'enemy', position = A.at, radius = 60, limit = 500}) do if shown(e) then o.units = o.units + 1 end end
  end
end
return helpers.table_to_json(o)`;
// The open window of the pole: what the network can give and what it asks for, by kind, and the charge of its accumulators. The time of day, as
// the light shows it, and at night the number of the force's panels here.
export const STRIKE_POWER = `local P = game.get_player(A.player)
local e = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not e or not e.valid or e.type ~= 'electric-pole' or not e.electric_network then return 'null' end
local f = e.electric_network.parent_network.flow_last_tick
local s, peak = P.surface, nil
if f.solar_output == 0 then peak = s.count_entities_filtered{type = 'solar-panel', force = P.force} * 60000 * s.get_property('solar-power') / 100 end
return helpers.table_to_json{peak = peak, day = {daytime = s.daytime, dusk = s.dusk, evening = s.evening, morning = s.morning, dawn = s.dawn, ticks_per_day = s.ticks_per_day}, satisfaction = f.consumption_satisfaction, steady = (f.primary_output + f.secondary_output) * 60, solar = f.solar_output * 60, demand = (f.primary_demand + f.secondary_demand) * 60, stored = f.accumulator_energy}`;
// Which of these chunks the open map shows under fog, or not at all.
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
  return { platform: !!r.platform, seen: !!r.seen, units: r.units ?? 0, speed: r.speed, strength: r.strength ?? 1, rate: r.rate ?? 1, ports: arr(r.ports), poles: arr(r.poles), foes: arr(r.foes), ghosts: arr(r.ghosts), lasers: arr(r.lasers), turrets: arr(r.turrets), bare: arr(r.bare), nets: arr<NetRead>(r.nets).map((n) => ({ ...n, supply: obj(n.supply) })) };
}
export async function readStrikeNow(h: Eyes, list: Thing[], o: { box?: Box; grid?: number; at?: Pos; radius?: number; known?: Enemy[]; units?: boolean } = {}): Promise<Now> {
  const r = await query(h.bridge, STRIKE_NOW, { player: h.name, list: list.map(({ name, x, y }) => ({ name, x, y })), ...o, known: o.known ?? [] });
  return { spots: arr(r.spots), foes: arr(r.foes), ghosts: arr(r.ghosts), marked: r.marked ?? 0, units: r.units ?? 0 };
}
export async function readStrikeNear(h: Eyes, at: Pos, tiles: number, names: string[]): Promise<(Thing & { marked: boolean })[]> {
  return arr(await query(h.bridge, STRIKE_NEAR, { player: h.name, at, tiles, names }));
}

/** The open pole window, or null when none is open. */
export const readStrikePower = async (h: Eyes): Promise<Power | null> => (await query(h.bridge, STRIKE_POWER, { player: h.name })) ?? null;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const around = (p: Pos, half: number): Box => ({ left_top: { x: p.x - half, y: p.y - half }, right_bottom: { x: p.x + half, y: p.y + half } });
const middle = (b: Box): Pos => ({ x: Math.round((b.left_top.x + b.right_bottom.x) / 2), y: Math.round((b.left_top.y + b.right_bottom.y) / 2) });
const grown = (b: Box, by: number): Box => ({ left_top: { x: b.left_top.x - by, y: b.left_top.y - by }, right_bottom: { x: b.right_bottom.x + by, y: b.right_bottom.y + by } });
const round = (p: Pos) => `${Math.round(p.x)}, ${Math.round(p.y)}`;
const said = (l: Enemy[]): string => { const o = new Map<string, number>(); for (const e of l) { const n = e.name ?? (e.worm ? 'worm' : 'spawner'); o.set(n, (o.get(n) ?? 0) + 1); } return [...o].map(([n, c]) => `${c} ${n}`).join(', ') || 'nothing'; };

type Plan = Block & { bait?: boolean; front: number; ways: Thing[]; joins: Pos[]; kind: Kind; trees: number };
/** The guard that the store lacks. least: so many of its lasers must have power. why: it cannot be drawn. */
type Guard = Plan & { at: Pos; least: number; why?: string; /** What the block still lacks: the guard goes up alone. */ short?: string[] };

export async function laserStrike(h: StrikeHands, o: StrikeOptions): Promise<StrikeResult> {
  const res: StrikeResult = { ok: false }, t0 = Date.now(), aim = { x: o.x, y: o.y };
  const known: Enemy[] = [];
  /** Bait blocks this call knows beyond those noted from earlier ones; where the body is, seen before any map is opened. */
  const underFire: StrikePlace[] = [];
  let body: Pos | undefined, fullHealth: number | undefined, calm: { at: number; value: boolean } | undefined;
  if (o.action === 'creep') { const v = await h.view().catch(() => undefined); if (v?.render_mode === 'game') body = v.position; }
  /** Alerts of the creep's own bait end no call while the body has full health and no enemy that moves is near it. A read that fails: they count. */
  const expected = async (alerts: Pos[], health: number): Promise<boolean[]> => {
    const at = body, blocks = [...underFire, ...[...(o.from ?? []), ...steps].filter((b) => b.bait)];
    const mine = alerts.map((a) => blocks.some(({ box }) => { const q = grown(box, BAIT_TILES); return a.x >= q.left_top.x && a.x <= q.right_bottom.x && a.y >= q.left_top.y && a.y <= q.right_bottom.y; }));
    if (!at || !mine.includes(true)) return [];
    try {
      fullHealth ??= (await readCombat(h.bridge, h.name)).maxHealth;
      if (health < fullHealth) return [];
      if (!calm || Date.now() - calm.at >= CALM_MS) {
        const name = 'small-electric-pole', near = await readReach(h, [{ name, item: name, x: at.x, y: at.y, box: around(at, CALM_TILES - UNIT_MARGIN) }]);
        calm = { at: Date.now(), value: near.units === 0 };
      }
      return calm.value ? mine : [];
    } catch { return []; }
  };
  const own = platformView(h, res, { alertTiles: BODY_TILES, expected }), { refuse, guard, until, pointOf, screen } = own;
  const toldAt = new Map<string, number>(), blockKey = (b: StrikePlace) => `${b.box.left_top.x},${b.box.left_top.y}`;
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
  let unguarded: Guard | undefined, posts = `4 ${MEDIUM}`;
  const newGuard = () => `its guard of lasers goes up first, before any goods go in: ${GUARD.most} ${LASER} and ${posts}`;
  const creeping = o.action === 'creep';
  /** Blocks this creep noted; why it draws no further one; the front block lost too much and is put up again. */
  const steps: StrikePlace[] = [];
  let over: 'dead' | 'edge' | 'busy' | undefined, mends = false;
  /** Why the creep ends at the square although no roboport would help. */
  let stuck: string | undefined;
  /** What was left of the nest when the call began to wait for the front block; construction robots of the network when the call began. */
  let waitedFor: number | undefined, robots: number | undefined;
  /** Bait the network can mend no more: it goes back into the chests. rushing: bait stands, the next block goes up now. */
  let retreat: StrikePlace[] = [], rushing = false;
  /** The last look lacked idle robots and nothing else. */
  let idle: { net: number; need: number } | undefined;
  /** Enough of the block's lasers stand with power, by the look at the site. */
  const holding = (p: StrikePlace, r: SiteRead) => p.lasers.filter((l) => r.lasers.some((q) => q.on !== false && dist(l, q) < 0.1)).length >= p.lasers.length * ENOUGH;
  /** The front block of a creep: known by its note, else by what stands and waits round the foremost laser. */
  const frontPlace = (r: SiteRead, front: Pos[]): StrikePlace => {
    const away = (p: Pos) => Math.min(...nest.map((e) => dist(e, p))), first = front.reduce((a, b) => (away(b) < away(a) ? b : a));
    let b = [...steps, ...(o.from ?? [])].find((q) => q.lasers.some((l) => dist(l, first) < 0.1));
    if (!b) {
      const near = (l: Pos) => dist(l, first) <= BLOCK_TILES, ghosts = r.ghosts.filter(near), lasers = [...r.lasers.filter(near), ...ghosts.filter((g) => g.name === LASER)].map(({ x, y }) => ({ x, y }));
      const box = lasers.reduce((q, l) => ({ left_top: { x: Math.min(q.left_top.x, l.x - 1), y: Math.min(q.left_top.y, l.y - 1) }, right_bottom: { x: Math.max(q.right_bottom.x, l.x + 1), y: Math.max(q.right_bottom.y, l.y + 1) } }), around(first, 1));
      const poles = [...r.poles.filter(near), ...ghosts.filter((g) => g.name !== LASER)].filter((q) => PARTS.includes(q.name)).map(({ name, x, y }) => ({ name, x, y }));
      b = { box, lasers, poles: [...new Map(poles.map((q) => [`${q.x},${q.y}`, q])).values()], ways: [] };
    }
    return b;
  };
  const planOf = (b: StrikePlace): Plan => ({ lasers: b.lasers.map((l) => ({ name: LASER, ...l })), poles: b.poles, ways: b.ways, box: b.box, ends: [middle(b.box), middle(b.box)], front: 0, joins: [], kind: { name: b.poles[0]?.name ?? MEDIUM, supply: 0, wire: 0 }, trees: 0, ...(b.bait ? { bait: true } : {}) });
  const sameBlock = (a: { box: Box }, b: { box: Box }) => dist(a.box.left_top, b.box.left_top) < 0.1 && dist(a.box.right_bottom, b.box.right_bottom) < 0.1;
  const look = async (): Promise<void> => {
    await guard();
    const me = (await h.view()).position;
    await showMap(around(aim, 45));
    known.length = 0;
    known.push(...[...new Map([...((await knownTo(h.bridge)?.dangers()) ?? []), ...seenSoFar(h.bridge)].filter((d) => !d.died && d.worm !== undefined && dist(d, aim) < READ_TILES)
      .map((d) => [`${d.x},${d.y}`, { x: d.x, y: d.y, worm: !!d.worm, ...(d.name ? { name: d.name } : {}) }])).values()]);
    const r = await readStrikeSite(h, aim, known);
    if (r.platform) refuse('this is a space platform');
    nest = nestAt(aim, r.foes);
    if (!nest.length && steps.length) { over = 'dead'; res.ok = true; return; }
    if (!nest.length) refuse(`no worm or spawner is known within ${NEST_TILES} tiles of ${round(aim)}${r.seen ? '' : ', and the place is not in sight'}. Next: look_threats names the nests`);
    const shoots = Math.max(0, ...r.foes.filter((f) => f.worm).map(reachOf)), charged = r.lasers.filter((l) => l.on !== false), forward = charged.filter((l) => !atGuardSpot(l, r.ports)), front = creeping ? creepFront(forward, nest, r.foes) : [];
    const danger = r.foes.find((f) => f.worm && dist(f, me) <= reachOf(f));
    const stayAt = () => { const store = r.ports.filter((q) => q.on).sort((a, b) => dist(a, aim) - dist(b, aim))[0] ?? me; res.stay = `stay at the store by the roboport at ${round(store)} or farther back, not behind the front block, and out of every worm's reach (${shoots} tiles)${danger ? `: you stand ${Math.round(dist(danger, me))} tiles from the worm at ${round(danger)}, go back now` : ''}`; };
    const held = creeping ? undefined : o.from?.find((p) => holding(p, r) && nest.some((e) => shotAt(p.lasers, e)));
    if (held) {
      plan = planOf(held);
      onward = true;
      res.block = middle(held.box);
      res.plan = `the block of ${held.lasers.length} lasers round ${round(res.block)} from an earlier call holds and has the nest in reach: go on from it, nothing new is drawn`;
      res.ok = true;
      return;
    }
    const behind = forward.filter((l) => nest.some((e) => dist(l, e) <= BEHIND_TILES)).length;
    // Aimed at its edge a large nest is no smaller: what stands near the edge comes too.
    const home0 = r.ports.length ? r.ports.reduce((a, b) => (dist(b, aim) < dist(a, aim) ? b : a)) : me, edge = nest.reduce((a, b) => (dist(b, home0) < dist(a, home0) ? b : a));
    const comes = r.foes.filter((e) => nest.includes(e) || dist(e, edge) <= BEHIND_TILES);
    const one = lasersFor(comes, r.strength), stepping = front.length >= CREEP.cover;
    const under = creeping ? outranged(front, r.foes) : [], foremost = front.length ? frontPlace(r, front) : undefined;
    /** The blocks under fire: noted ones, and the front. */
    const baits = !under.length || !foremost ? [] : [...steps, ...(o.from ?? []), foremost].filter((b, i, l) => l.findIndex((q) => sameBlock(q, b)) === i && b.lasers.some((q) => front.some((f) => dist(f, q) < 0.1)) && outranged(b.lasers, r.foes).length > 0);
    underFire.push(...baits);
    /** Nothing is left to mend the bait with: what reaches nothing goes back, instead of falling laser by laser. */
    const goBack = (): string => {
      retreat = baits.filter((b) => !r.foes.some((e) => shotAt(b.lasers, e)));
      return retreat.length ? `${said(under)} shoot at ${retreat.length} blocks that cannot reach them, and the network has nothing left to mend them: robots take them back. ` : '';
    };
    // Robots that mend bait die in the worms' fire: after a third of those the call began with, nothing more is redrawn.
    const fleet = r.nets.find((n) => n.id === r.ports.filter((p) => p.on && p.net !== undefined).sort((a, b) => dist(a, aim) - dist(b, aim))[0]?.net)?.all;
    const noted_ = (o.from ?? []).flatMap((b) => (b.robots === undefined ? [] : [b.robots]));
    robots ??= noted_.length && fleet !== undefined ? Math.max(fleet, ...noted_) : fleet;
    const waste = foremost && baits.length && robots && fleet !== undefined && (robots - fleet) * 3 > robots ? baits.filter((b) => !holding(b, r) || r.ghosts.some((g) => g.name === LASER && b.lasers.some((l) => dist(l, g) < 0.1))) : [];
    if (waste.length) {
      for (const b of waste) { await showMap(grown(b.box, 6)); await wipe(b.box, b.lasers.map((l) => ({ name: LASER, ...l }))); }
      stayAt();
      res.block = middle(foremost!.box);
      refuse(`${robots! - fleet!} of the ${robots} construction robots this call began with are lost mending bait under ${said(under)}: it is not redrawn any more, its ghosts are taken away. Next: call a nest from a side the worms do not reach, or action take_back at ${round(res.block!)}`);
    }
    if (foremost) {
      const b = holding(foremost, r) ? undefined : foremost;
      if (b) {
        const missing = (l: Pos[]) => b.lasers.filter((q) => !l.some((t) => dist(t, q) < 0.1)).length, gone = missing(r.lasers), dark = missing(charged);
        const port = r.ports.find((p) => p.on && p.net !== undefined && p.grid !== undefined && b.lasers.every((l) => Math.abs(p.x - l.x) <= p.half && Math.abs(p.y - l.y) <= p.half)), net = r.nets.find((n) => n.id === port?.net);
        if (port && net) main = { grid: port.grid!, net: net.id };
        res.block = middle(b.box);
        stayAt();
        const has = (net?.supply[LASER] ?? 0) + (net?.flying ?? 0);
        if (has < gone) {
          res.missing = [`bring in one trip into the chest of the roboport: ${gone - has} ${LASER} (${has} of ${gone})`];
          const take = laserCandidates(r, aim, port ?? me, [...front, ...b.lasers, ...baits.flatMap((q) => q.lasers)]);
          if (take) (res.notes ??= []).push(take);
          refuse(`${goBack()}mending comes first: ${b.lasers.length - dark} of ${b.lasers.length} lasers of the front block round ${round(res.block)} stand with power, and the network lacks ${gone - has} ${LASER}. Next: ${take ? `${take}; bring what is still missing` : 'bring them'}, then call again`);
        }
        plan = planOf(b);
        res.plan = `mending first: ${dark} of ${b.lasers.length} lasers of the front block round ${round(res.block)} are gone or dark`;
        mends = res.ok = true;
        return;
      }
    }
    const full = o.lasers ?? (creeping ? stepping ? stepLasers(one) : one : lasersFor(comes, r.strength, behind)), wanted = Math.min(LASERS.most, full);
    res.rule = `${wanted} lasers for ${said(comes)}: one point for each spawner and worm, two for a big worm, 1.75 lasers a point${r.strength > 1.005 ? `, divided by ${Math.round(Math.sqrt(r.strength) * 100) / 100} for your laser research` : ''}${behind ? `, half of the ${behind} lasers that stand there already taken off` : ''}, 8 to 30, because the biters of all spawners come at once; ${leastOf(wanted)} are enough to go`;
    if (creeping) res.rule = stepping ? `the next block of a creep: ${wanted} lasers, 8 to 10 tiles ahead of the last and covered by it` : `the first block of a creep: ${wanted} lasers${one > LASERS.most ? `, out of every worm's reach (${shoots} tiles): the biters come to it and die` : ''}`;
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
    // ----- the guard of the store -----
    const guardAt = async (port: PortRead, c: NetRead): Promise<Guard | undefined> => {
      if (!r.foes.some((f) => dist(f, port) <= FORWARD)) return undefined;
      const near = [...charged, ...r.turrets].filter((l) => dist(l, port) <= GUARD.tiles).length;
      if (near >= GUARD.least) return undefined;
      const sub = (c.supply[SUBSTATION] ?? 0) > 0, kind = kindOf(sub ? SUBSTATION : MEDIUM), off = (x: number, y: number) => ({ x: port.x + x, y: port.y + y });
      const posts: Thing[] = (sub ? [[3, 0], [-3, 0], [0, 3], [0, -3]] : [[2.5, 2.5], [-2.5, -2.5], [-2.5, 2.5], [2.5, -2.5]]).map(([x, y]) => ({ name: kind.name, ...off(x!, y!) }));
      const spots: Thing[] = GUARD_SPOTS.map((q) => ({ name: LASER, ...off(q.x, q.y) }));
      await ask([...posts, ...spots]);
      // Poles that stand on the network of the port supply a spot as well as new ones.
      const standing_ = r.poles.filter((p) => p.grid === port.grid && dist(p, port) <= GUARD.tiles), supplies = await protos(h.bridge, [...new Set([MEDIUM, SUBSTATION, ...standing_.map((p) => p.name)])]);
      const covers = (p: Pos, supply: number, q: Pos) => Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y)) < supply + 1;
      const powered_ = (q: Pos) => standing_.some((p) => covers(p, supplies[p.name]?.supplyArea ?? 0, q));
      const safe = (q: Pos) => r.foes.every((f) => !f.worm || dist(f, q) > reachOf(f));
      const free = posts.filter((q) => ground.get(key(q)) === 0 && safe(q)), poles: Thing[] = [], lasers: Thing[] = [];
      const apart = (a: Pos, b: Pos) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) >= 3;
      // First the spots that have power already, then those a new post gives it to.
      for (const posted of [false, true]) for (const q of spots) {
        if (lasers.length >= GUARD.most - near) break;
        if (ground.get(key(q)) !== 0 || !safe(q) || ![...lasers, ...r.lasers].every((l) => apart(l, q))) continue;
        if (!posted) { if (powered_(q)) lasers.push(q); continue; }
        let post = poles.find((p) => covers(p, kind.supply, q));
        if (!post && poles.length < (sub ? 1 : 4) && (post = free.find((p) => covers(p, kind.supply, q)))) poles.push(post);
        if (post) lasers.push(q);
      }
      const all = [...lasers, ...poles], xs = all.map((t) => t.x), ys = all.map((t) => t.y);
      const g: Guard = { at: { x: port.x, y: port.y }, least: GUARD.least - near, lasers, poles, ways: [], joins: [], kind, trees: 0, front: 0, ends: [port, port], box: { left_top: { x: Math.min(port.x, ...xs) - 1, y: Math.min(port.y, ...ys) - 1 }, right_bottom: { x: Math.max(port.x, ...xs) + 1, y: Math.max(port.y, ...ys) + 1 } } };
      if (lasers.length < g.least) return { ...g, why: `only ${lasers.length} free places for lasers round it out of the worms' reach, ${g.least} are needed` };
      if (!poles.length) return g;
      const w = await waysBack({ ...g, ends: [poles[0]!, poles.at(-1)!] }, r.poles.filter((p) => p.grid === port.grid), kind, async (list) => { await ask(list); return list.map((t) => ground.get(key(t)) === 0); });
      return 'why' in w ? { ...g, why: w.why } : { ...g, ways: w.poles, joins: w.joins };
    };
    if (nets.some((n) => (n.net.supply[SUBSTATION] ?? 0) > 0)) posts = `1 ${SUBSTATION}`;
    if (nets[0]) unguarded = await guardAt(homeOf(nets[0].ports) as PortRead, nets[0].net);
    if (full > LASERS.most && !creeping) refuse(`this nest is too strong for one block: ${full} lasers for ${said(comes)}, one call places at most ${LASERS.most}; too few are overrun, and the roboport behind them too. One block would do with laser damage and laser shooting speed making ${Math.ceil(strengthFor(comes) * 10) / 10} times together (now ${Math.round(r.strength * 10) / 10}), but weak lasers are no reason to wait. Next: call laser_strike with action creep at the same place, block after block towards the nest`);

    /** No footprint of a block on the guard round a roboport, standing or planned. */
    const offGuard = async (port: PortRead, c: NetRead): Promise<(t: Thing) => boolean> => {
      const g = await guardAt(port, c), half = (name: string) => (name === MEDIUM || name === 'small-electric-pole' ? 0.5 : 1);
      const by = (p: Pos, tiles: number) => r.ports.some((q) => dist(p, q) <= tiles);
      const taken: Thing[] = [...guardOf(r.lasers, r.ports).map(({ x, y }) => ({ name: LASER, x, y })), ...r.ghosts.filter((q) => atGuardSpot(q, r.ports) || (q.name !== LASER && by(q, GUARD_SPOTS[0]!.x))),
        ...r.poles.filter((p) => by(p, GUARD_SPOTS[0]!.x)), ...(g && !g.why ? [...g.lasers, ...g.poles, ...g.ways] : [])];
      return (t) => taken.every((q) => Math.max(Math.abs(q.x - t.x), Math.abs(q.y - t.y)) >= half(q.name) + half(t.name) - 0.1);
    };
    const clearBy = (clear: (t: Thing) => boolean) => (b: { lasers: Thing[]; poles: Thing[] }) => [...b.lasers, ...b.poles].every(clear);

    let why = '';
    const search = async (n: number, kind: Kind, ports: PortRead[], clear: (t: Thing) => boolean): Promise<Plan | undefined> => {
      const all = (creeping ? creepPlaces({ nest, all: r.foes, front, home: homeOf(ports), squares: ports, full: one, kind }) : places(nest, r.foes, homeOf(ports), ports, n, kind)).filter(clearBy(clear)).slice(0, MOST_PLACES);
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
      if (!fits.length) { why = `no free ground for ${n} lasers ${creeping ? 'of the next block' : '16 to 20 tiles from the nearest worm'} on your side of the nest: water, cliffs, buildings or more than ${MOST_TREES} trees stand on all ${all.length} places tried. Next: clear trees there (robots take what the deconstruction planner marks), or call for another nest`; return undefined; }
      for (const b of fits.sort((x, y) => Number(!!x.alone) - Number(!!y.alone) || x.trees - y.trees)) {
        const w = await waysBack(b, standing, kind, async (list) => { await ask(list); return list.map((t) => ground.get(key(t)) === 0 && clear(t)); });
        if ('why' in w) { why = `${w.why}. Next: put poles from there towards the block first (robot_build)`; continue; }
        // A ghost outside every construction square of the network is never built: the wait for it would be lost.
        const bare = w.poles.filter((t) => !ports.some((q) => Math.abs(q.x - t.x) <= q.half && Math.abs(q.y - t.y) <= q.half));
        if (bare.length) { why = `no construction square of the roboport's network covers ${bare.length} of the ${w.poles.length} ${kind.name} of the pole line, the first at ${round(bare[0]!)}: robots cannot build there. Next: put a roboport of that network there, or poles by hand from there towards the block`; continue; }
        const line = joined([...b.poles, ...w.poles], standing, kind.wire);
        if (!line.all) { why = 'the pole line does not join the network. Next: put poles nearer to the nest first (robot_build)'; continue; }
        return { ...b, ways: w.poles, joins: w.joins, kind };
      }
      return undefined;
    };
    // Substations: one of each for the block and its ways, no spares, so that what is there is used.
    const enough = (p: Plan, stock: Record<string, number>) => (stock[p.kind.name] ?? 0) >= p.poles.length + p.ways.length;
    let net: NetRead | undefined, ports: PortRead[] = [], kept: (t: Thing) => boolean = () => true;
    const best = async (n: number): Promise<Plan | undefined> => {
      for (const c of net ? [{ net, ports }] : nets) {
        let p: Plan | undefined;
        const clear = await offGuard(homeOf(c.ports) as PortRead, c.net);
        if ((c.net.supply[SUBSTATION] ?? 0) > 0) { p = await search(n, kindOf(SUBSTATION), c.ports, clear); if (p && !enough(p, c.net.supply)) p = undefined; }
        p ??= await search(n, kindOf(MEDIUM), c.ports, clear);
        if (p) { net = c.net; ports = c.ports; kept = clear; return p; }
      }
      return undefined;
    };
    plan = await best(wanted);
    const squareEnds = async (): Promise<void> => {
      const last = front.reduce((a, b) => (Math.min(...nest.map((e) => dist(e, b))) < Math.min(...nest.map((e) => dist(e, a))) ? b : a)), near = front.filter((l) => dist(l, last) <= BLOCK_TILES);
      stayAt();
      res.block = middle({ left_top: last, right_bottom: last });
      res.ok = true;
      // Waiting is worth it only for what the front block itself shoots at, and only while the nest gets smaller.
      const block = front.filter((l) => foremost!.lasers.some((q) => dist(q, l) < 0.1));
      if (nest.some((e) => shotAt(block, e)) && (waitedFor === undefined || nest.length < waitedFor)) { waitedFor = nest.length; over = 'busy'; plan = planOf(foremost!); return; }      const spots = nearerPorts([...nextPorts(near, r.foes, homeOf(live), live), ...portSpots(nest, r.foes, last)], live, nest), ok = spots.length ? await canPlace(h.bridge, h.name, spots.map((p) => ({ name: 'roboport', position: p, direction: 'north' }))) : [];
      const at = spots[ok.findIndex((x) => x.ok)];
      if (at) res.roboport_at = at;
      // A strike is named only where one block takes the nest: else it would send the caller back to creep.
      else stuck = `no block fits ahead of the front at ${round(res.block)}, and another roboport would not help: no free place out of the worms' reach stands ${PORT_GAIN} tiles nearer to the nest than the one at ${round(live.reduce((a, b) => (Math.min(...nest.map((e) => dist(e, b))) < Math.min(...nest.map((e) => dist(e, a))) ? b : a)))}. A next block needs each laser within 16 tiles of 4 charged ones, ${CREEP.worm} from a worm, 10 from a spawner and inside the roboport's square. Next: ${lasersFor(comes, r.strength, behind) <= LASERS.most ? `action strike at ${round(aim)}, or call creep from another side` : 'call creep from another side of the nest, or from a foothold nearer to it (a roboport with its own power and construction robots out of every reach there)'}`;
      over = 'edge';
    };
    if (!plan && !why && stepping) return squareEnds();
    if (!plan && !why) {
      // ----- no roboport reaches a place: where one would -----
      const from = homeOf(r.ports.length ? r.ports : r.poles), rings = portSpots(nest, r.foes, from), spots = live.length ? nearerPorts(rings, live, nest) : rings;
      const ok = await canPlace(h.bridge, h.name, spots.map((p) => ({ name: 'roboport', position: p, direction: 'north' }))), at = spots[ok.findIndex((x) => x.ok)];
      const dark = r.ports.find((p) => !live.includes(p) && dist(p, aim) < 75);
      if (at) res.roboport_at = at;
      if (!dark && live.length && rings.length && !spots.length) refuse(`the roboport at ${round(homeOf(live))} reaches the nest, but no block of ${wanted} lasers has a place there inside its square (out of every worm's reach, or 16 to 20 tiles from the nearest worm); a roboport ${PORT_GAIN} tiles nearer to the nest would stand in reach of a worm or spawner. Next: call from another side of the nest`);
      refuse(`${dark ? `the roboport at ${round(dark)} has no power or no construction robots` : `no working roboport reaches a place ${creeping && one > LASERS.most ? "just out of every worm's reach" : '16 to 20 tiles from the nearest worm'}`}. Next: ${dark && live.length && !at ? 'mend that' : `${dark ? 'mend that, or ' : ''}${at ? `build a roboport at ${round(at)}, outside every worm's reach, on the power network, with construction robots, and a passive-provider-chest and a storage-chest beside it` : 'build a roboport 35 to 50 tiles from the nest (no free place was found)'}${creeping ? `; ${newGuard()}` : ''}`}; then call again`);
    }
    if (!plan) refuse(why);
    const way = creeping ? creepWay({ nest, all: r.foes, charged: front, home: homeOf(ports), squares: ports, full: one, kind: plan!.kind, clear: clearBy(kept) }) : undefined, blocks = way?.blocks ?? [], waves = blocks.length ? wave(blocks) : 1;
    // Bait with none after it in this square that reaches the worms is only damaged: the next roboport comes first.
    if (stepping && !waves) { plan = undefined; return squareEnds(); }

    // ----- the stock and the power -----
    // All poles of a grid show the same network: where one window does not open, others are tried, nearest first.
    const grid = ports.find((p) => dist(p, homeOf(ports)) < 0.1)!.grid!, gridPoles = r.poles.filter((p) => p.grid === grid).sort((a, b) => dist(a, plan!.joins[0]!) - dist(b, plan!.joins[0]!));
    const tried: StandPole[] = [];
    let w: Power | null = null;
    while (!w && tried.length < POLE_TRIES) {
      // Better one away from those that failed: what lies over one may lie over its neighbour too.
      const left = gridPoles.filter((p) => !tried.includes(p)), pole = left.find((p) => tried.every((t) => dist(t, p) >= POLE_APART)) ?? left[0];
      if (!pole) break;
      tried.push(pole);
      await showMap(around(pole, 20));
      await h.click(await pointOf(pole));
      w = (await until(() => readStrikePower(h), (x) => x !== null, 1500)).value;
      // Charging lasers make the demand jump: two readings in the same window, the lower demand counts.
      if (w) { await wait(2000); const again = await readStrikePower(h); if (again) w = { ...w, demand: Math.min(w.demand, again.demand) }; }
      // One Escape, then wait: a game that answers late takes a second one for the map itself, and every map key after it is out of step (measured).
      // Without the pole's window, one only when another window is open.
      if (w || (await own.screen()).opened !== 0) { await h.tap('toggle-menu'); if (!(await until(own.screen, (s) => s.opened === 0, 4000)).held) await own.closeWindows(); }
    }
    if (!w) refuse(`the window of ${tried.length} ${tried.length === 1 ? 'pole' : 'poles'} of the network did not open (the last at ${round(tried.at(-1)!)}): the power to spare is unknown. Next: walk 20 tiles and call again, or close_gui first when a window is open`);
    // What fell of the blocks of this creep is their mending, not in the way.
    const ours = (g: Pos) => creeping && (front.some((l) => dist(l, g) <= BLOCK_TILES) || [...steps, ...(o.from ?? [])].some((b) => [...b.lasers, ...b.poles, ...b.ways].some((t) => dist(t, g) < 0.1)));
    const old = r.ghosts.filter((q) => q.net === net!.id && !ours(q) && !atGuardSpot(q, r.ports)), few = old.length <= FEW_GHOSTS ? old : [], owed = (name: string) => few.filter((g) => g.name === name).length;
    const have = (p: Plan): Have => ({ lasers: (net!.supply[LASER] ?? 0) + (net!.flying ?? 0) - owed(LASER), poles: (net!.supply[p.kind.name] ?? 0) - owed(p.kind.name), packs: (net!.supply[PACK] ?? 0) + ports.reduce((s, q) => s + (q.packs ?? 0), 0), robots: net!.free - few.length, watts: fireWatts(w!, FIRE_SECONDS), each: LASER_WATTS * r.rate, sun: (short) => sunFor(w!, FIRE_SECONDS, short) });
    const parts = (p: Plan) => p.poles.length + p.ways.length;
    // A creep asks for its whole way at once, and for half as many lasers again: they replace what falls.
    const sum = (l: Block[]) => l.reduce((k, b) => k + b.lasers.length, 0), polesOf = (l: Block[]) => l.reduce((k, b) => k + b.poles.length + 2, 0), spare = (k: number) => Math.ceil(k * (1 + SPARE_LASERS)), thirds = (l: { lasers: Pos[] }[]) => l.reduce((k, b) => k + Math.ceil(b.lasers.length / 3), 0);
    const rest = blocks.slice(1), next = rest.slice(0, Math.max(0, waves - 1)), total = plan!.lasers.length + sum(rest);
    const big = plan!.kind.name === SUBSTATION, poled = big ? parts(plan!) : SPARE_POLES * parts(plan!), after = (l: Block[]) => (big ? l.reduce((k, b) => k + b.poles.length, 0) : polesOf(l));
    const whole = way ? { lasers: spare(total), poles: poled + after(rest), packs: total } : { lasers: wanted, poles: poled, packs: wanted };
    // Where bait stands or will stand: all blocks up to the one that reaches the worms, and what the bait loses meanwhile. Else the block and half as many again.
    const waiting = r.ghosts.filter((g) => g.net === net!.id && g.name === LASER && ours(g)).length, mending = Math.max(waiting, thirds(baits)) + thirds(blocks.slice(0, next.length)), packsBehind = baits.reduce((k, b) => k + b.lasers.length, 0);
    // The first block is drawn with that block alone in the store, and half the packs: it is bait that the biters come to, and what follows it is named.
    const opening = !!way && (!stepping || (!!plan!.alone && !baits.length));
    let inStore = opening ? [] : next;
    const all = plan!.lasers.length + sum(next) + packsBehind;
    let least = !way ? undefined : opening ? { lasers: plan!.lasers.length, poles: poled, packs: Math.ceil(all / 2) }
      : { lasers: Math.max(plan!.lasers.length + sum(next) + mending, baits.length ? 0 : spare(plan!.lasers.length)), poles: poled + after(next), packs: all };
    const less = creeping ? wanted : Math.max(leastOf(wanted), carried(wanted, parts(plan!), plan!.trees, have(plan!)));
    if (less < wanted) { await showMap(around(aim, 45)); plan = (await best(less)) ?? plan; }
    if (plan!.alone) res.rule = `a block on its own of ${plan!.lasers.length} lasers, a step forward out of every worm's reach: the lasers in front cannot cover a next one`;
    const p = plan!, view = await readRobots(h.bridge, h.name, ALL_CHESTS), chest = chestToFill(view.chests, [net!.id], LASER, homeOf(ports));
    main = { grid, net: net!.id };
    const missing: string[] = w!.satisfaction < 0.99 ? [`power: the network is short already (${Math.round(w!.satisfaction * 100)} % of what is asked): mend that first`] : [];
    const g = unguarded = await guardAt(homeOf(ports) as PortRead, net!), supplied: string[] = [];
    let gl = g?.lasers.length ?? 0, gp = g ? g.poles.length + g.ways.length : 0;
    if (g?.why) { notes.push(noRoom(g)); gl = gp = 0; }
    const own_ = g && !g.why ? g : undefined;
    // A creep under way that lacks lasers for the whole wave draws its next block alone, when that one is whole, no smaller than a guard and no
    // worm outranges it (bait needs the blocks after it). What the bait in front needs for mending stays asked for.
    const mend = Math.max(waiting, thirds(baits)), inNet = have(p).lasers;
    const short = !!least && !opening && !p.alone && inNet < least.lasers + gl && inNet >= p.lasers.length + mend + gl && p.lasers.length >= GUARD.least && !outranged(p.lasers, r.foes).length;
    const leftOut = short ? least!.lasers - p.lasers.length - mend : 0;
    if (short) { least = { lasers: p.lasers.length + mend, poles: poled, packs: least!.packs }; inStore = []; }
    // A block on its own is drawn whole with four fifths of its lasers in the store: fewer do not hold it, and no block covers it.
    // At two thirds, the least that stand, one lost laser would have it given up.
    const aloneLeast = Math.ceil((p.lasers.length * 4) / 5);
    if (p.alone && least) { least = { lasers: aloneLeast + (baits.length ? mend : 0), poles: poled, packs: least.packs }; inStore = []; }
    // Block by block: a substation as long as the store has one, medium poles only for the blocks that have none.
    const sub = kindOf(SUBSTATION), medium = kindOf(MEDIUM), polesFor = (n: number, k: Kind) => blockAt({ x: 0, y: 0 }, { x: 0, y: 1 }, n, k).poles.length;
    const stored = (name: string) => Math.max(0, (net!.supply[name] ?? 0) - owed(name));
    let subs = stored(SUBSTATION) - (own_?.kind.name === SUBSTATION ? gp : 0), asked = 0, mediums = 0;
    for (const [i, b] of [p, ...inStore].entries()) {
      const big_ = p.kind.name === SUBSTATION, one_ = i === 0 && big_ ? parts(p) : polesFor(b.lasers.length, sub);
      asked += one_;
      if (big_ && subs >= one_) subs -= one_;
      else mediums += !big_ ? (i === 0 ? SPARE_POLES * parts(p) : b.poles.length + 2) : polesFor(b.lasers.length, medium) + 2;
    }
    const fewPoles = mediums > stored(MEDIUM), isSub = p.kind.name === SUBSTATION;
    const poleName = !fewPoles || (!isSub && stored(SUBSTATION) > 0) ? p.kind.name : isSub ? `${SUBSTATION} (or as substitute ${mediums} ${MEDIUM}, there ${stored(MEDIUM)})` : `${SUBSTATION} (${asked}), or as substitute ${MEDIUM}`;
    const poles_ = isSub ? { there: stored(SUBSTATION), need: fewPoles ? asked : Math.min(asked, stored(SUBSTATION)) } : { there: stored(MEDIUM), need: mediums };
    // The guard comes out of the same store, before the block.
    const same = own_?.kind.name === p.kind.name ? gp : 0, besides = least ? Math.max(waiting, thirds(baits)) : 0;
    whole.lasers += gl; whole.packs += gl; whole.poles += same;
    const need = { lasers: (least?.lasers ?? p.lasers.length) + gl, packs: creeping ? 0 : p.lasers.length + gl, poles: poles_.need + same };
    const where = { chest: chest ? `the ${chest.name} at ${chest.position.x}, ${chest.position.y}` : 'a passive-provider-chest inside the logistic square of the roboport' }, job = { besides, stage: opening ? 1 : Math.max(p.lasers.length + besides, parts(p) + p.trees) }; // 1: the fewest robots there are (10) do for the opening
    // A refused block on its own asks for all of it and not only the least to go: one trip.
    const toBring = (h_: { lasers: number; poles: number }, l: typeof need) => (p.alone && (h_.lasers < l.lasers || h_.poles < l.poles) ? { ...l, lasers: l.lasers + p.lasers.length - aloneLeast } : l);
    const here = { ...have(p), poles: poles_.there };
    supplied.push(...lacking(p.lasers.length + gl, parts(p) + same, poleName, p.trees, here, where, { ...job, whole, least: toBring(here, need) }));
    if (own_ && !same) {
      const there = stored(own_.kind.name), line = `${own_.kind.name} needed ${gp}, there ${there}`, list = supplied.findIndex((m) => m.startsWith('bring in one trip'));
      // For a block on its own the guard's poles of another kind stand in the same list.
      if (p.alone && list >= 0) supplied[list] += `; for the guard of the store ${line}, missing ${Math.max(0, gp - there)}`;
      else if (there < gp) supplied.push(`bring for the guard of the store: ${line}`);
    }
    missing.push(...supplied);
    if (way) notes.push(`the way as far as the roboport reaches: ${1 + rest.length} blocks, ${total} lasers, ${Math.round((total * LASER_WATTS * r.rate) / 1e5) / 10} MW when all fire at once${way.left.length ? `; ${said(way.left)} stand beyond it and need the next roboport` : ''}`);
    if (short) notes.push(`drawn with what is there: this block of ${p.lasers.length} ${LASER} alone, the store holds ${inNet}. Left out: ${leftOut} ${LASER} for ${next.length ? `the ${next.length} blocks after it (${sum(next)}) and their mending` : 'the spare that replaces what falls'}; bring them before the next stage`);
    else if (p.alone) { if (inNet < p.lasers.length + gl) notes.push(`a block on its own of ${p.lasers.length} ${LASER}, the store holds ${inNet}: the ghosts left over wait, bring ${p.lasers.length + gl - inNet} ${LASER}`); }
    else if (next.length) notes.push(`worms outrange a laser: a block on the way is bait that keeps them busy, and the next one follows at once in its cover. ${opening
      ? `This first block is drawn with ${p.lasers.length} lasers in the store; the next one needs ${next[0]!.lasers.length} more, the blocks up to the one that reaches the worms ${sum(next)} more`
      : `So the store holds ${next.length + 1} blocks and the mending, ${least!.lasers} lasers, before the next ghost`}`);
    if (creeping && outranged(p.lasers, r.foes).length) p.bait = true;
    if (supplied.some((m) => m.startsWith('bring'))) notes.push(creeping ? KEEP_FILLED : `packs in the roboports count. ${KEEP_FILLED}`);
    if (w!.solar > 0 && fireWatts(w!, FIRE_SECONDS) < p.lasers.length * LASER_WATTS * r.rate) notes.push(`of the ${Math.round(w!.solar / 1e5) / 10} MW of the solar panels ${Math.round(lowestSolar(w!) / 1e5) / 10} MW count: the least they give in the next ${SOLAR_SECONDS / 60} minutes. Accumulators count with what is stored in them: the whole draw of the block has to be fed for ${BURST_SECONDS} seconds, half of it over the whole strike`);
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
    stayAt();
    if (danger) notes.push(res.stay!);
    res.plan = `${p.lasers.length} ${LASER} in ${p.lasers.length > 16 ? 3 : 2} rows round ${round(res.block)}, front ${Math.round(p.front)} tiles from the nearest ${nest.some((e) => e.worm) ? 'worm' : 'spawner'}; ${parts(p)} ${p.kind.name}, joined to the network at ${p.joins.map(round).join(' and ')}`;
    if (own_) { res.plan += `; before it a guard of ${gl} ${LASER} and ${gp} ${own_.kind.name} round the store at ${round(own_.at)}`; res.guard = { at: own_.at, spots: [...own_.poles, ...own_.ways, ...own_.lasers] }; }
    flight = dist(chest?.position ?? homeOf(ports), res.block) / r.speed;
    if (dist(p.joins[0]!, p.joins[1]!) < 0.1) notes.push('both pole lines end at the same standing pole: a second one there makes it safer');
    if (p.trees) notes.push(`robots first clear trees or rocks at ${p.trees} places`);
    if (r.units) notes.push(`${r.units} biters are in sight near the nest`);
    if (!view.omitted.chests && !view.chests.some((c) => c.mode === 'storage' && c.network === net!.id)) notes.push('the network has no storage-chest, and without one robots cannot put lasers back: build one inside the logistic square of the roboport');
    notes.push(`for the whole nest${way ? ', as far as the roboport reaches' : ''}: ${whole.lasers} ${LASER}, ${whole.poles} ${p.kind.name}${creeping ? '' : `, ${whole.packs} ${PACK}`}`);
    if (notes.length) res.notes = notes;
    // Bait stays while the network can mend it; only when that runs out it goes back.
    const stock = have(p), stayed = !baits.length ? '' : stock.lasers < Math.max(1, waiting) ? goBack() : `the front block round ${round(middle(foremost!.box))} stays as bait for ${said(under)} and is mended: leave it and its ghosts. `;
    // Supply for the guard or the block but not both: the guard goes up alone.
    const h_ = have(p), each = h_.each;
    if (own_ && !o.dryRun && supplied.length && missing.length === supplied.length && h_.lasers >= gl && (creeping || h_.packs >= gl) && stored(own_.kind.name) >= gp && h_.robots > 0 && h_.watts >= gl * each) {
      const after_ = { ...h_, lasers: h_.lasers - gl, packs: h_.packs - gl, poles: poles_.there - same, watts: h_.watts - gl * each };
      own_.short = lacking(p.lasers.length, parts(p), poleName, p.trees, after_, where,
        { ...job, whole: { lasers: whole.lasers - gl, packs: whole.packs - gl, poles: whole.poles - same }, least: toBring(after_, { lasers: need.lasers - gl, packs: creeping ? 0 : need.packs - gl, poles: need.poles - same }) });
      missing.length = 0;
    }
    // Only robots lack: between two stages of a creep they are waited for.
    if (creeping && missing.length === 1 && h_.robots < robotsFor(job.stage) && (net!.all >= IDLE_FLEET)) idle = { net: net!.id, need: robotsFor(job.stage) + few.length };
    const take = short || inNet < need.lasers ? laserCandidates(r, aim, homeOf(ports), [...front, ...p.lasers, ...baits.flatMap((b) => b.lasers)]) : '';
    if (take && !notes.includes(take)) { notes.push(take); res.notes = notes; }
    if (missing.length) { res.missing = missing; refuse(`${stayed}not ready, nothing was drawn: ${missing[0]}${missing.length > 1 ? ` (and ${missing.length - 1} more, see missing)` : ''}. Next: ${take && inNet < need.lasers ? `${take}; bring what is still missing` : 'bring all of that'}, then call again`); }
    res.ok = true;
  };

  // ---------- draw: poles, then lasers ----------
  const placeOf = (p: Plan): StrikePlace => ({ box: p.box, lasers: p.lasers.map(({ x, y }) => ({ x, y })), poles: p.poles, ways: p.ways, ...(p.bait ? { bait: true } : {}) });
  let count = { stand: 0, power: 0, shot: 0 }, gaveUp = false, flight = 0, relight = false, relights = 0;
  /** Waits until the poles of the block stand on the network. Else their ghosts go, and the call says why. */
  const powered = async (p: Plan): Promise<void> => {
    const poles = [...p.poles, ...p.ways], n = p.poles.length, limit = Math.max(POWER_SECONDS, flight + LANDED_SECONDS), t = Date.now();
    await showMap(grown(p.box, 6));
    let up = 0, lit = 0, look = t + DISPATCH_SECONDS * 1000, idle = 0, none = false;
    for (;;) {
      const l = (await readStrikeNow(h, poles, main ? { grid: main.grid } : {})).spots.slice(0, n);
      up = l.filter((q) => q.state === 'up').length;
      lit = l.filter((q) => q.state === 'up' && q.power).length;
      if (lit >= n) { res.ok = true; return; }
      if (Date.now() - t >= limit * 1000) break;
      if (Date.now() >= look) {
        look = Date.now() + IDLE_LOOK_SECONDS * 1000;
        const n_ = (await readStrikeSite(h, aim, known)).nets.find((q) => q.id === main?.net);
        idle = n_ && n_.free >= n_.all ? idle + 1 : 0;
        if ((none = idle >= 2)) break;
      }
      await guard();
      await wait(1000);
    }
    const waited = Math.round((Date.now() - t) / 1000);
    const r = await readStrikeSite(h, aim, known), net = r.nets.find((q) => q.id === main?.net), name = p.kind.name;
    const why = up >= n ? 'they stand, but no wire joins them to the network with power' : !net ? 'the network of the roboport is gone' : !net.supply[name] ? `no ${name} is left in the network` : !net.free ? 'no construction robot is idle' : r.units ? `${r.units} biters are there` : 'the robots did not bring them in that time';
    const onWay = none ? ` No construction robot is on the way, all ${net?.all} are idle.` : '';
    gaveUp = true;
    const { left, stand } = await sweep(placeOf(p));
    res.clean = !left.length;
    res.remains = stand > 0;
    refuse(`no laser was drawn: ${waited} s after the drawing ${up} of ${n} ${name} of the block stand and ${lit} have power: ${why}.${onWay} Without power lasers only draw the enemy. Next: mend that, then call again`);
  };
  /** The block as ghosts in two stages: the poles alone, and only when they stand with power all lasers at once. False: res says why not. */
  const draw = async (p: Plan): Promise<boolean> => {
    const put = async (list: Thing[]): Promise<boolean> => {
      const built: RobotBuildResult = await (o.build ?? robotBuild)(h, { alertTiles: BODY_TILES, entities: list.map(({ name, x, y }) => ({ name, x, y })), watchSeconds: 0, ...(o.drawing ? { drawing: o.drawing } : {}) });
      if (built.interrupted) res.interrupted = built.interrupted;
      if (built.ok || built.placed) return true;
      if (!built.interrupted) res.clean = true;
      if (built.reason) res.reason = built.reason;
      if (built.next) res.next = built.next;
      return false;
    };
    const poles = [...p.poles, ...p.ways];
    if (poles.length) {
      if (!await put(poles)) return false;
      // Stopped with some poles placed: nothing further is drawn, lasers would only draw the enemy to a body that had an alarm.
      if (res.interrupted) { res.next ??= `the call ended before a laser was drawn: ghosts of poles may wait there: ${removeText(poles)} takes them away`; return false; }
      await own.run(() => powered(p), Math.max(POWER_SECONDS, flight + LANDED_SECONDS) + SWEEP_SECONDS + 15);
      if (!res.ok) { if (!gaveUp && !res.next) res.next = `the call ended before a laser was drawn: ghosts of poles may wait there: ${removeText(poles)} takes them away`; return false; }
      res.ok = false;
    }
    return put(p.lasers);
  };

  const noRoom = (g: Guard) => `the store at ${round(g.at)} has no guard and none fits: ${g.why}`;
  /** A refused call still says that the store stands bare, and where the guard goes. */
  const bare = (ok = false) => {
    const g = unguarded;
    if (res.ok !== ok || !g) return;
    if (g.why) { if (!res.notes?.includes(noRoom(g))) (res.notes ??= []).push(noRoom(g)); return; }
    const spots = [...g.poles, ...g.ways, ...g.lasers];
    res.guard = { at: g.at, spots };
    const text = `the store at ${round(g.at)} has no guard (${GUARD.least - g.least} of ${GUARD.least} charged lasers within ${GUARD.tiles} tiles)`;
    if (ok) (res.notes ??= []).push(text);
    else res.reason = `${res.reason ?? 'not ready'}. Also ${text}`;
    const hint = `place it now, robot_build the poles and when they have power the lasers: ${spots.map((t) => `${t.name} ${t.x}, ${t.y}`).join('; ')}`;
    const supply_ = res.next ?? (res.missing ? 'bring all of that, then call again' : undefined);
    res.next = supply_ ? `${supply_}. The guard alone: ${hint}` : hint;
  };
  /** The guard goes up and charges before the first block. False: res says why not. */
  const raise = async (g: Guard): Promise<boolean> => {
    if (g.why) return true;
    if (!await draw(g)) return false;
    const limit = Math.max(POWER_SECONDS, flight + LANDED_SECONDS);
    await own.run(async () => {
      await showMap(grown(g.box, 6));
      for (const t = Date.now(); ;) {
        const lit = (await readStrikeNow(h, g.lasers, main ? { grid: main.grid } : {})).spots.filter((q) => q.state === 'up' && q.power).length;
        if (lit >= g.least) { res.ok = true; return; }
        if (Date.now() - t >= limit * 1000) refuse(`the guard of the store at ${round(g.at)} is not up: ${lit} of ${g.lasers.length} lasers have power after ${Math.round(limit)} s, no block is drawn. Next: its ghosts stay for the robots, call again`);
        await guard();
        await wait(1000);
      }
    }, limit + 10);
    if (!res.ok) return false;
    res.ok = false;
    unguarded = undefined;
    if (g.short?.length) {
      res.clean = true;
      res.missing = g.short;
      res.reason = `the guard of the store at ${round(g.at)} is up; no block is drawn: ${g.short[0]}`;
      res.next = 'bring all of that, then call again';
      return false;
    }
    return true;
  };

  // ---------- strike: watch and end ----------
  /** One look at the block and at the nest; of a creep also at its other blocks: held says which hold, in the order they were noted. */
  const reader = (p: Plan) => {
    const isThis = (b: StrikePlace) => sameBlock(b, p), before = steps.filter((b) => !isThis(b));
    const all = [...p.lasers, ...p.poles, ...p.ways], n = p.lasers.length, list = [...all, ...before.flatMap((b) => b.lasers.map((l) => ({ name: LASER, ...l })))];
    const centre = nest.length ? { x: nest.reduce((s, foe) => s + foe.x, 0) / nest.length, y: nest.reduce((s, foe) => s + foe.y, 0) / nest.length } : aim;
    const alive = (now: Now) => nest.filter((e) => now.foes.some((f) => dist(e, f) < 0.6));
    return async () => {
      const due = o.seen ? [p, ...before].filter((b) => Date.now() - (toldAt.get(blockKey(b)) ?? -Infinity) >= SEEN_MS) : [];
      // A tick that cannot be read: nothing is told this time.
      const tick = due.length ? await o.seen!.tick().catch(() => undefined) : undefined;
      const now = await readStrikeNow(h, list, { box: p.box, ...(main ? { grid: main.grid } : {}), at: centre, radius: NEST_TILES + 20, known, ...(creeping ? { units: true } : {}) });
      const l = now.spots.slice(0, n);
      count = { stand: l.filter((s) => s.state === 'up').length, power: l.filter((s) => s.state === 'up' && s.power).length, shot: l.filter((s) => s.shot).length };
      res.lasers = { asked: n, stand: count.stand, with_power: count.power, have_shot: count.shot };
      const left = alive(now);
      res.nest = { killed: said(nest.filter((e) => !left.includes(e))), left: left.map((e) => `${e.name ?? (e.worm ? 'worm' : 'spawner')} at ${round(e)}`) };
      const up = all.filter((_, i) => now.spots[i]?.state === 'up').map(({ name, x, y }) => ({ name, x, y }));
      res.built = [...(res.built ?? []).filter((b) => !all.some((t) => dist(t, b) < 0.1)), ...up];
      if (tick !== undefined) {
        const up: (Pos & { power: boolean })[] = [];
        let k = all.length;
        for (const b of [p, ...before]) {
          const spots = b === p ? l : now.spots.slice(k, k += b.lasers.length);
          if (!due.includes(b)) continue;
          toldAt.set(blockKey(b), Date.now());
          b.lasers.forEach(({ x, y }, j) => { if (spots[j]?.state === 'up') up.push({ x, y, power: !!spots[j]!.power }); });
        }
        if (up.length) await o.seen!.tell(up, tick).catch(() => undefined);
      }
      let i = all.length;
      if (creeping) res.held = steps.map((b) => {
        const mine = isThis(b) ? [] : now.spots.slice(i, i += b.lasers.length).filter((s) => s.state === 'up'), up = isThis(b) ? count.stand : mine.length, lit = isThis(b) ? count.power : mine.filter((s) => s.power).length;
        return up > 0 && (!!b.bait || lit >= b.lasers.length * ENOUGH);
      });
      /** A pole of the block is down while fallen lasers wait as ghosts: they would stand dark in the fire. */
      const dark = now.spots.slice(n, n + p.poles.length).some((s) => s.state !== 'up') && l.some((s) => s.state === 'ghost');
      return { now, left, dark };
    };
  };
  /** A lost pole is mended before any laser: the lasers that wait go off the map and are drawn again when it stands (draw). */
  const darkness = async (p: Plan, dark: boolean): Promise<boolean> => {
    if (!dark || relights >= MOST_RELIGHTS) return false;
    relights++;
    relight = true;
    await wipe(p.box, p.lasers);
    return true;
  };
  /** The block did not hold: its ghosts go, so that nothing trickles into the fire. */
  const giveUp = async (p: Plan, how: string, best: number): Promise<never> => {
    gaveUp = true;
    const n = p.lasers.length, then = { ...res.lasers! }, { left: open, stand } = await sweep(placeOf(p)), at = round(middle(p.box));
    res.clean = !open.length;
    res.remains = stand > 0;
    res.lasers = { ...res.lasers!, stand };
    res.line = `given up: ${how} ${then.with_power} of ${n} lasers stood with power, ${then.have_shot} had shot (at most ${best} at once)`;
    res.next = `${open.length ? `${open.length} ghosts are still there: ${removeText(open)}` : 'all remaining ghosts were taken away'}${!stand ? '' : creeping ? `; ${stand} lasers still stand and stay, the next call mends the block` : `; ${stand} lasers still stand: action take_back at ${at}, their ghosts would call robots when they fall`}. Look why (robots, power, a wave of biters), then ${o.action} again when dry_run finds all ready`;
    return refuse(`the ${creeping ? `block of step ${steps.length}` : 'strike'} did not hold: ${then.with_power} of ${n} lasers stood with power`);
  };
  const watch = async (drawn: number): Promise<void> => {
    const p = plan!, n = p.lasers.length, box = p.box;
    await showMap(grown(box, 6));
    const read = reader(p);
    const seconds = () => (Date.now() - drawn) / 1000, limit = o.watchSeconds ?? WATCH_SECONDS, judge = Math.min(Math.max(JUDGE_SECONDS, flight + LANDED_SECONDS), limit);
    let last = await read(), quiet = 0, best = 0;
    for (;;) {
      best = Math.max(best, count.power);
      const reached = last.left.some((e) => p.lasers.some((l) => dist(l, e) <= LASER_RANGE));
      if (await darkness(p, last.dark)) return;
      if (seconds() >= judge && (count.power < n * ENOUGH || (reached && !count.shot))) await giveUp(p, `${Math.round(judge)} s after the drawing only`, best);
      quiet = !reached && count.power >= n * ENOUGH ? quiet + 1 : 0;
      if (quiet >= 3 || seconds() >= limit) break;
      await guard();
      await wait(1000);
      last = await read();
    }
    const next = last.left.length ? last.left.reduce((a, b) => (dist(b, middle(box)) < dist(a, middle(box)) ? b : a)) : undefined, at = round(middle(box));
    res.line = `${count.stand} of ${n} lasers stand, ${count.power} with power, ${count.shot} have shot; killed: ${res.nest!.killed}; left: ${said(last.left)}`;
    res.next = next
      ? `forward: laser_strike at ${round(next)}, a new block nearer to what is left${last.left.some((e) => p.lasers.some((l) => dist(l, e) <= LASER_RANGE)) ? ' (this one still shoots at some of it: look again in half a minute first)' : ''}; when that stands, take this one back: action take_back at ${at}`
      : `the nest is dead. Forward: laser_strike at the next nest look_threats names; then, or when none is left, take this block back: action take_back at ${at}, or action outpost there: ${OUTPOST} lasers stay as an outpost, the rest comes back`;
    res.ok = res.clean = true;
    if (!next) res.dead = true;
  };

  /** A call that was stopped: enough lasers stood with power at the last look, so the block stays. */
  const stays = (n: number, at: Pos): boolean => {
    if (!count.stand || count.power < n * ENOUGH) return false;
    res.holds = true;
    res.line ??= `${count.stand} of ${n} lasers stand, ${count.power} with power`;
    res.next = `the block round ${round(at)} holds and shoots on, robots mend it: leave its ghosts. When you are safe, make the same call again: it goes on from there`;
    return true;
  };
  /** Told to the team before the first ghost. False: nothing is drawn. */
  const noted = async (place: StrikePlace): Promise<boolean> => {
    try { await o.note?.(place); return true; } catch (e) {
      res.clean = true;
      res.reason = `nothing was drawn: the strike could not be noted for the team (${(e as Error).message.slice(0, 120)}), and without that nobody takes its ghosts away when it is stopped. Next: call again`;
      return false;
    }
  };
  /** Draws the block and looks on; when a pole fell, once more from the poles on. False: it was not drawn, res says why. */
  const place = async (p: Plan, look: () => Promise<void>, seconds: number): Promise<boolean> => {
    count = { stand: 0, power: 0, shot: 0 };
    for (let standing = onward; ; standing = false) {
      if (!standing && !await draw(p)) return false;
      relight = false;
      await own.run(look, seconds);
      if (!relight || res.interrupted) return true;
      res.ok = false;
    }
  };
  const strike = async (): Promise<void> => {
    await own.run(look, LOOK_SECONDS);
    if (!res.ok || !plan) { res.clean = true; bare(); return; }
    const p = plan;
    if (o.dryRun) { res.clean = true; res.line = `ready: ${res.plan}`; res.next = 'call again with dry_run false'; return; }
    res.ok = false;
    if (unguarded && !onward && !await raise(unguarded)) return;
    if (!await noted(placeOf(p))) return;
    let drawn = 0;
    if (!await place(p, () => { drawn = Date.now(); return watch(drawn); }, WATCH_SECONDS + 60)) return;
    if (!res.ok && !gaveUp && stays(p.lasers.length, middle(p.box))) return;
    if (!res.ok && !gaveUp && !res.next) res.next = `the call ended before the strike did: ghosts may wait there: ${removeText([...p.poles, ...p.ways, ...p.lasers])} takes them away, when the lasers do not hold`;
  };

  // ---------- creep ----------
  /** Until the block stands charged and nothing dies any more. A block that lost a third is waited for: no step goes on from it. */
  const hold = async (p: Plan, patient = false): Promise<void> => {
    const n = p.lasers.length, need = n * ENOUGH, whole = leastOf(n), drawn = Date.now(), limit = o.watchSeconds ?? STEP_SECONDS;
    const judge = Math.min(Math.max(JUDGE_SECONDS, flight + LANDED_SECONDS) + (mends ? MEND_SECONDS : 0), limit), read = reader(p);
    await showMap(grown(p.box, 6));
    let last = await read(), best = 0, charged = 0, left = last.left.length, killAt = drawn, least = Infinity, fellAt = drawn, lostAt: number | undefined;
    for (;;) {
      const now = Date.now(), seconds = (now - drawn) / 1000;
      if (await darkness(p, last.dark)) return;
      best = Math.max(best, count.power);
      charged = count.power >= whole ? charged + 1 : 0; // a laser fills its store in a tenth of a second: two looks with power are enough
      if (last.left.length < left) { left = last.left.length; killAt = now; }
      if (last.now.units < least * 0.95) { least = last.now.units; fellAt = now; }
      if (best >= need && count.power < need) lostAt ??= now; else if (count.power >= whole) lostAt = undefined;
      // Worms it cannot reach shoot at it: to wait until it is whole loses lasers for nothing. It stays as bait, and the next block goes up in its cover.
      const bait = !patient && outranged(p.lasers, last.now.foes).length > 0;
      if (bait) underFire.push(placeOf(p));
      if (bait && count.power >= need) { rushing = true; break; }
      // Bait is not given up: the next look mends it, or takes it back when nothing is left to mend it with.
      if (bait && count.stand > 0 && ((lostAt !== undefined && now - lostAt >= MEND_SECONDS * 1000) || (best < need && seconds >= judge))) break;
      if (lostAt !== undefined && now - lostAt >= MEND_SECONDS * 1000) await giveUp(p, `more than a third of the block was lost and not mended in ${MEND_SECONDS} s:`, best);
      if (best < need && seconds >= judge) await giveUp(p, `${Math.round(judge)} s after the drawing only`, best);
      const shooting = last.left.some((e) => shotAt(p.lasers, e)) && now - killAt < SETTLE_SECONDS * 1000, crowd = last.now.units > n && now - fellAt < SETTLE_SECONDS * 1000;
      if (lostAt === undefined && ((charged >= 2 && !shooting && !crowd) || (best >= need && seconds >= limit))) break;
      await guard();
      await wait(1000);
      last = await read();
    }
    res.line = `step ${steps.length}: ${count.stand} of ${n} lasers stand, ${count.power} with power; left of the nest: ${said(last.left)}${rushing ? '; worms it cannot reach shoot at it, it stays as bait' : ''}`;
    res.ok = true;
  };
  /** Takes bait that nothing mends any more back into the chests; what the call says stays as it is. */
  const withdraw = async (): Promise<void> => {
    const { ok, reason } = res;
    let taken = 0;
    await own.run(async () => {
      for (const b of retreat) {
        const lasers = b.lasers.map((l) => ({ name: LASER, ...l }));
        await showMap(grown(b.box, 6));
        await wipe(b.box, lasers);
        const now = (await readStrikeNow(h, lasers)).spots;
        for (const [i, l] of lasers.entries()) if (now[i]?.state === 'up' && (now[i]!.marked || await takeAway(l, false))) taken++;
      }
    }, BACK_SECONDS);
    res.taken = taken;
    if (res.held) res.held = steps.map((q, i) => !!res.held![i] && !retreat.some((b) => sameBlock(b, q)));
    if (res.interrupted) return;
    if (res.reason !== reason) (res.notes ??= []).push(`not all of it could be marked: ${res.reason}. Next: action take_back at ${round(middle(retreat[0]!.box))}`);
    res.ok = ok;
    if (reason === undefined) delete res.reason; else res.reason = reason;
  };
  const creep = async (): Promise<void> => {
    const until = Date.now() + (o.creepSeconds ?? CREEP_SECONDS) * 1000;
    let waits = 0, idleFrom: number | undefined;
    for (;;) {
      for (const k of ['missing', 'reason', 'notes', 'next', 'roboport_at'] as const) delete res[k];
      plan = main = unguarded = undefined;
      mends = false;
      over = stuck = undefined;
      idle = undefined;
      await own.run(look, LOOK_SECONDS);
      const front = plan as Plan | undefined;
      if (res.ok && (over as string | undefined) === 'busy' && front && !o.dryRun && waits++ < MOST_WAITS && Date.now() < until) {
        await own.run(() => hold(front, true), STEP_SECONDS + 2 * MEND_SECONDS + SWEEP_SECONDS + 15);
        if (!res.ok) break;
        continue;
      }
      const lack = idle as { net: number; need: number } | undefined;
      if (!res.ok && lack && steps.length && !o.dryRun && !res.interrupted) {
        const end = (idleFrom ??= Date.now()) + (o.idleSeconds ?? IDLE_SECONDS) * 1000;
        if (Date.now() < end) {
          let free = false;
          await own.run(async () => {
            while (!free && Date.now() < end) {
              await guard();
              await wait(1000);
              free = (await readStrikeSite(h, aim, [])).nets.some((n) => n.id === lack.net && n.free >= lack.need);
            }
          }, IDLE_SECONDS + 10);
          if (res.interrupted) break;
          if (free) continue;
        }
      }
      if (!res.ok) bare();
      if (!res.ok || over || !plan) break;
      const p = plan, at = placeOf(p), again = steps.some((q) => sameBlock(q, at));
      if (o.dryRun) { res.clean = true; res.line = `ready: ${res.plan}`; res.next = 'call again with dry_run false'; return; }
      res.ok = rushing = false;
      idleFrom = undefined;
      if (unguarded && !await raise(unguarded)) break;
      if (!again) { if (!await noted({ ...at, ...(robots === undefined ? {} : { robots }) })) break; steps.push(at); }
      if (!await place(p, () => hold(p), STEP_SECONDS + 2 * MEND_SECONDS + SWEEP_SECONDS + 15) || !res.ok) break;
      if (Date.now() >= until) break;
    }
    if (retreat.length && !o.dryRun && !res.interrupted) await withdraw();
    if (!steps.length && !res.interrupted) res.clean = true;
    if (steps.length) res.steps = steps.length;
    const front = steps.at(-1), blocks = [...(o.from ?? []).filter((b) => !steps.some((q) => sameBlock(q, b))), ...steps].map((b) => round(middle(b.box)));
    if (!res.ok) {
      if (!gaveUp && front && res.interrupted && !stays(front.lasers.length, middle(front.box))) res.next ??= `the call ended before the block round ${round(middle(front.box))} stood: call again, it looks at the map and goes on`;
      if (!res.interrupted && !gaveUp && front && res.reason) { res.reason = `the creep stopped after ${steps.length} blocks: ${res.reason}`; }
      return;
    }
    if (over === 'dead') {
      res.clean = res.dead = true;
      delete res.held;
      res.line = `the nest is dead: no worm or spawner is left within ${NEST_TILES} tiles of ${round(aim)}`;
      res.next = `action outpost at ${blocks.at(-1)}: ${OUTPOST} lasers stay there as an outpost${blocks.length > 1 ? `; action take_back at ${blocks.slice(0, -1).join(', then at ')}: robots bring those back for the next nest` : ', the rest comes back'}`;
    } else if (over === 'edge' && stuck) {
      res.next = stuck;
      bare(true);
    } else if (over === 'edge') {
      res.next = `the square of the roboport ends here: robot_build a roboport at ${round(res.roboport_at!)} with a substation that joins it; ${newGuard()}; then put construction robots into it and the store beside it, then action creep again`;
      bare(true);
    } else if (over === 'busy') res.next = 'the front block still shoots at the nearest of the nest, and no block fits nearer: call again in half a minute';
    else res.next = 'the time of this call is over and the front block holds: action creep again at the same place goes on from it';
  };

  // ---------- take back ----------
  const back = async (): Promise<void> => {
    await guard();
    await showMap(around(aim, BACK_TILES + 1));
    const near = () => readStrikeNear(h, aim, BACK_TILES, [LASER]), found = await near(), r = await readStrikeSite(h, aim, []);
    // The guard of a roboport that stands stays.
    const guards = guardOf([...r.lasers, ...found.filter((t) => !r.lasers.some((l) => dist(l, t) < 0.1))], r.ports), kept = found.filter((t) => guards.some((l) => dist(l, t) < 0.1));
    const all = found.filter((t) => !kept.includes(t)), whole = blockOf(all, aim), first = whole[0], keep = o.action === 'outpost' ? OUTPOST : 0;
    if (kept.length) res.notes = [`${kept.length} lasers round the roboport at ${round(r.ports.reduce((a, b) => (dist(b, kept[0]!) < dist(a, kept[0]!) ? b : a)))} are the guard of the store and stay`];
    if (kept.length && !all.length) { res.ok = true; res.line = `only the guard of the store stands within ${BACK_TILES} tiles of ${round(aim)}: nothing is taken back`; return; }
    // An outpost is the corner round the laser nearest to the point: they cover each other.
    const list = first ? [...whole].sort((a, b) => dist(a, first) - dist(b, first)).slice(keep) : whole;
    if (first && !list.length) { res.ok = true; res.line = `the block has only ${whole.length} lasers: all stay as an outpost`; return; }
    // Only this block: the next one, that stands farther forward, may be nearer than its own width.
    const find = async () => (await near()).filter((t) => list.some((q) => dist(q, t) < 0.1));
    if (!list.length) refuse(`no laser turrets of yours within ${BACK_TILES} tiles of ${round(aim)}`);
    const port = (t: Pos) => r.ports.find((q) => q.on && r.nets.some((n) => n.id === q.net && n.all > 0) && Math.abs(q.x - t.x) <= q.half && Math.abs(q.y - t.y) <= q.half);
    const out = list.filter((t) => !port(t));
    if (out.length) refuse(`no working roboport with construction robots reaches ${out.length} of ${list.length} lasers, the first at ${round(out[0]!)}. Next: pick_up_entity them by hand`);
    const view = await readRobots(h.bridge, h.name, ALL_CHESTS);
    if (!view.chests.some((c) => c.mode === 'storage' && list.some((t) => port(t)!.net === c.network))) refuse(view.omitted.chests
      ? `no storage-chest of the network is among the ${view.chests.length} logistic chests that were read, and ${view.omitted.chests} more were not read: whether it has one is unknown, so nothing is taken back. Next: pick_up_entity the lasers by hand`
      : 'the network has no storage-chest: the robots would not know where to put the lasers. Next: build one inside the logistic square of the roboport');
    const alive = r.foes.filter((f) => list.some((t) => dist(t, f) <= (f.worm ? reachOf(f) : LASER_RANGE)));
    if (alive.length) (res.notes ??= []).push(`${said(alive)} still live near: without the lasers their biters are free to come`);
    if (whole.length < all.length) (res.notes ??= []).push(`${all.length - whole.length} more lasers within ${BACK_TILES} tiles are of another block and stay, the first at ${round(all.find((t) => !whole.includes(t))!)}`);
    if (o.dryRun) { res.ok = true; res.line = `${list.length} laser turrets would be taken back round ${round(aim)}${keep ? `, ${whole.length - list.length} stay` : ''}`; res.next = 'call again with dry_run false'; return; }
    const failed: Thing[] = [];
    for (const t of list) if (!t.marked && !await takeAway(t, false)) failed.push(t);
    let left = await find();
    for (const end = Date.now() + (o.watchSeconds ?? WATCH_SECONDS) * 1000; left.length && Date.now() < end; left = await find()) { await guard(); await wait(1000); }
    res.taken = list.length - left.length;
    res.line = `${res.taken} of ${list.length} laser turrets are on their way into the chests${keep ? `, ${whole.length - list.length} stay as an outpost` : ''}`;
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
    // Bait is mended as long as the network can: only without that its ghosts go.
    const mended = async () => { const r = await readStrikeSite(h, middle(b.box), []); return r.nets.some((q) => (q.supply[LASER] ?? 0) > 0 && r.ports.some((t) => t.on && t.net === q.id && Math.abs(t.x - middle(b.box).x) <= t.half && Math.abs(t.y - middle(b.box).y) <= t.half)); };
    if (power && (power >= n * ENOUGH || (b.bait && await mended()))) {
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

  if (o.action === 'strike') await strike(); else if (creeping) { await creep(); if ((over as string | undefined) !== 'dead') (res.notes ??= []).push(NO_PACKS); } else if (o.action === 'sweep') await own.run(sweepUp, STRIKE_SWEEP_SECONDS); else await own.run(back, BACK_SECONDS);
  res.seconds = Math.round((Date.now() - t0) / 1000);
  return res;
}
