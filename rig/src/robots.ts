// The robot networks as a player sees them: the roboports and logistic chests of the own force on the charted map (their
// ranges are drawn there), each network's totals and contents as the network window lists them, and, only where the map
// shows the place live (radar or sight), what a roboport window or a hover over a chest shows. Pure helpers say what
// robots can do on their own at a place.
import type { Bridge } from './bridge.ts';
import { CIRCLE_LUA, UNFILLED_LUA, unfilledText, type Unfilled } from './request-why.ts';
import { query, type Pos } from './senses.ts';

/** The most roboports and chests a read returns; more are counted in omitted. */
export const MAX_PORTS = 60;
export const MAX_CHESTS = 60;
/** For code: a big base has more than MAX_PORTS (99 on 26 Dec 2026), and a place past the cap would count as one no robot reaches. */
export const ALL_PORTS = 1000;
/** For code that looks for one chest among all: a player owns hundreds, and the game's order puts any of them past MAX_CHESTS. */
export const ALL_CHESTS = 2000;

export type Count = { name: string; count: number };
export type Robots = { free: number; all: number };
export type Network = { id: number; construction: Robots; logistic: Robots; items: Count[] };
export type Port = {
  name: string; position: Pos; construction: number; logistic: number; network?: number;
  /** Only where the place is in sight; on: unknown otherwise, and then nothing is left to its robots. */
  on?: boolean;
  robots?: { construction: number; logistic: number }; charging?: number; waiting?: number; repair_packs?: number;
};
export type Chest = {
  name: string; position: Pos; mode: string; network?: number;
  /** Only where the place is in sight. */
  items?: Count[]; requests?: { name: string; count: number }[]; filter?: string; from_buffers?: boolean; /** Without that tick: the item robots would carry round with it (CIRCLE_LUA). */ circle?: string;
};
export type RobotView = { ports: Port[]; chests: Chest[]; networks: Network[]; omitted: { ports: number; chests: number } };

export const ROBOTS = CIRCLE_LUA + `local P = game.get_player(A.player)
local surf, force = P.surface, P.force
local function chunk(p) return {math.floor(p.x / 32), math.floor(p.y / 32)} end
local function list(c) local o = {} for _, x in ipairs(c) do o[#o+1] = {name = x.name, count = x.count} end return o end
local function iname(v) if type(v) == 'string' or v == nil then return v end local n = v.name if type(n) == 'string' or n == nil then return n end return n.name end
local ports, chests, nets = {}, {}, {}
local omitted = {ports = 0, chests = 0}
local function net(n)
  if not n then return nil end
  if not nets[n.network_id] then
    nets[n.network_id] = {id = n.network_id,
      construction = {free = n.available_construction_robots, all = n.all_construction_robots},
      logistic = {free = n.available_logistic_robots, all = n.all_logistic_robots},
      items = list(n.get_contents())}
  end
  return n.network_id
end
for _, e in ipairs(surf.find_entities_filtered{type = 'roboport', force = force}) do
  if force.is_chunk_charted(surf, chunk(e.position)) then
    local c = e.logistic_cell
    if #ports >= A.max_ports then omitted.ports = omitted.ports + 1
    else
      local p = {name = e.name, position = e.position, construction = c and c.construction_radius or 0, logistic = c and c.logistic_radius or 0,
        network = net(c and c.logistic_network)}
      if c and force.is_chunk_visible(surf, chunk(e.position)) then
        p.on = c.transmitting
        p.robots = {construction = c.stationed_construction_robot_count, logistic = c.stationed_logistic_robot_count}
        p.charging, p.waiting = c.charging_robot_count, c.to_charge_robot_count
        local m = e.get_inventory(defines.inventory.roboport_material)
        p.repair_packs = m and m.get_item_count('repair-pack') or 0
      end
      ports[#ports+1] = p
    end
  end
end
for _, e in ipairs(surf.find_entities_filtered{type = 'logistic-container', force = force}) do
  if force.is_chunk_charted(surf, chunk(e.position)) then
    if #chests >= A.max_chests then omitted.chests = omitted.chests + 1
    else
      local mode = e.prototype.logistic_mode
      local q = {name = e.name, position = e.position, mode = mode, network = net(force.find_logistic_network_by_position(e.position, surf))}
      if force.is_chunk_visible(surf, chunk(e.position)) then
        q.items = list(e.get_inventory(defines.inventory.chest).get_contents())
        if mode == 'storage' then q.filter = iname(e.storage_filter) end
        if mode == 'requester' or mode == 'buffer' then
          q.requests = {}
          local s = e.get_logistic_sections()
          for _, x in ipairs(s and s.sections or {}) do
            for i = 1, x.active and x.filters_count or 0 do
              local f = x.get_slot(i)
              if f.value then q.requests[#q.requests+1] = {name = iname(f.value), count = f.min or 0} end
            end
          end
          if mode == 'requester' then q.from_buffers = e.request_from_buffers if not q.from_buffers then q.circle = circle(e) end end
        end
      end
      chests[#chests+1] = q
    end
  end
end
local networks = {}
for _, n in pairs(nets) do networks[#networks+1] = n end
return helpers.table_to_json{ports = ports, chests = chests, networks = networks, omitted = omitted}`;

/** A machine that makes construction robots, where the map shows it live. lacks: ingredients it holds less of than one takes. asks: why the requests of the chest that feeds it are not filled. */
export type RobotMaker = { name: string; x: number; y: number; status?: string; lacks: string[]; asks: Unfilled[] };
export const MAKERS = UNFILLED_LUA + `local P = game.get_player(A.player)
local surf, force, rev, l = P.surface, P.force, {}, {}
for k, v in pairs(defines.entity_status) do rev[v] = k end
for _, m in ipairs(surf.find_entities_filtered{type = 'assembling-machine', force = force}) do
  local p, r = m.position, m.get_recipe()
  if r and r.name == 'construction-robot' and force.is_chunk_visible(surf, {math.floor(p.x / 32), math.floor(p.y / 32)}) then
    local q, inv = {name = m.name, x = p.x, y = p.y, status = rev[m.status], lacks = {}, asks = {}}, m.get_inventory(defines.inventory.crafter_input)
    for _, i in ipairs(r.ingredients) do if i.type ~= 'fluid' and inv.get_item_count(i.name) < i.amount then q.lacks[#q.lacks+1] = i.name end end
    for _, i in ipairs(surf.find_entities_filtered{type = 'inserter', force = force, area = {{p.x - 4, p.y - 4}, {p.x + 4, p.y + 4}}}) do
      if i.drop_target == m and i.pickup_target then for _, u in ipairs(unfilled(i.pickup_target) or {}) do q.asks[#q.asks+1] = u end end
    end
    l[#l+1] = q
  end
end
return helpers.table_to_json{makers = l, ghosts = surf.count_entities_filtered{type = 'entity-ghost', force = force}}`;

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** maxChests: for a look that must find one certain chest. Code gets every roboport; what a model reads (look_robots) keeps to MAX_PORTS and MAX_CHESTS. */
export async function readRobots(b: Bridge, player: string, maxChests = MAX_CHESTS, maxPorts = ALL_PORTS): Promise<RobotView> {
  const r = await query(b, ROBOTS, { player, max_ports: maxPorts, max_chests: maxChests });
  return {
    ports: arr<Port>(r.ports),
    chests: arr<Chest>(r.chests).map((c) => ({ ...c, ...(c.items ? { items: arr<Count>(c.items) } : {}), ...(c.requests ? { requests: arr<Count>(c.requests) } : {}) })),
    networks: arr<Network>(r.networks).map((n) => ({ ...n, items: arr<Count>(n.items) })),
    omitted: r.omitted ?? { ports: 0, chests: 0 },
  };
}

/** What makes construction robots, and how many ghosts the map shows. */
export async function readMakers(b: Bridge, player: string): Promise<{ makers: RobotMaker[]; ghosts: number }> {
  const r = await query(b, MAKERS, { player });
  return { ghosts: r.ghosts ?? 0, makers: arr<RobotMaker>(r.makers).map((m) => ({ ...m, lacks: arr<string>(m.lacks), asks: arr<Unfilled>(m.asks) })) };
}
/** Fewer construction robots than this are few. */
export const FEW_ROBOTS = 10;
const few = (n: Network, ghosts: number): boolean => n.construction.all < FEW_ROBOTS || (!n.construction.free && ghosts > 0);
/** Whether the makers are worth a look: a network may be short of construction robots. */
export const shortOfRobots = (v: RobotView): boolean => v.networks.some((n) => few(n, 1));
/** When construction robots are few or all busy while ghosts wait: which network, and what the machine that makes them lacks. */
export function fewRobotsText(v: RobotView, r: { makers: RobotMaker[]; ghosts: number }): string | undefined {
  const l = v.networks.filter((n) => few(n, r.ghosts)).sort((a, b) => b.items.length - a.items.length);
  if (!l.length) return undefined;
  const nets = l.slice(0, 2).map((n) => `network ${n.id} has ${n.construction.all < FEW_ROBOTS ? 'only ' : ''}${n.construction.all} construction robots, ${n.construction.free} free`).join('; ') + (r.ghosts ? `; ${r.ghosts} ghosts wait` : '');
  const ready = l.reduce((k, n) => k + (n.items.find((i) => i.name === 'construction-robot')?.count ?? 0), 0);
  const made = r.makers.slice(0, 2).map((m) => {
    const asks = m.asks.filter((u) => m.lacks.includes(u.item));
    return `the cell of construction-robot at ${m.x}, ${m.y} ${m.lacks.length ? `lacks ${m.lacks.join(', ')}${asks.length ? `: its chest ${unfilledText(asks)}` : ''}` : m.status === 'working' ? 'is at work' : `stands (${(m.status ?? 'unknown').replace(/_/g, ' ')})`}`;
  });
  return [nets, ready ? `${ready} construction-robot lie in the chests: put them into a roboport` : '', ...(made.length ? made : ['no machine in sight makes construction-robot: mall_cell'])].filter(Boolean).join('. ');
}

/** Items that are placed under another name. */
const ITEM_OF: Record<string, string> = { 'straight-rail': 'rail', 'curved-rail-a': 'rail', 'curved-rail-b': 'rail', 'half-diagonal-rail': 'rail' };
export const itemOf = (entity: string): string => ITEM_OF[entity] ?? entity;

export type Spot = { name: string; x: number; y: number };
export const spotKey = (s: Spot): string => `${s.name}@${s.x},${s.y}`;

/** The chest to put an item into so that the robots of these networks can take it: one that holds it already, else the nearest to `from`. */
export function chestToFill(chests: Chest[], networks: number[], item: string, from: Pos): Chest | undefined {
  const holds = (c: Chest) => Number(c.items?.some((i) => i.name === item) ?? false), far = (c: Chest) => Math.hypot(c.position.x - from.x, c.position.y - from.y);
  return chests.filter((c) => (c.mode === 'passive-provider' || (c.mode === 'storage' && (!c.filter || c.filter === item))) && c.network !== undefined && networks.includes(c.network))
    .sort((a, b) => holds(b) - holds(a) || far(a) - far(b))[0];
}

/** The networks whose construction square (a powered roboport's) holds this place. */
export function networksAt(v: RobotView, s: { x: number; y: number }): Network[] {
  const ids = new Set(v.ports.filter((p) => p.on && p.network !== undefined && Math.abs(p.position.x - s.x) <= p.construction && Math.abs(p.position.y - s.y) <= p.construction).map((p) => p.network));
  return v.networks.filter((n) => ids.has(n.id));
}

/**
 * The places where robots would build on their own now: in the construction range of a network with a free construction
 * robot whose chests hold the item. Each item is given out once, so three belts and one belt in stock leave only one.
 */
export function buildable<S extends Spot>(v: RobotView, spots: S[]): S[] {
  const stock = new Map<number, Map<string, number>>();
  return spots.filter((s) => {
    const item = itemOf(s.name);
    for (const n of networksAt(v, s)) {
      if (n.construction.free < 1) continue;
      let have = stock.get(n.id);
      if (!have) stock.set(n.id, have = n.items.reduce((m, i) => m.set(i.name, (m.get(i.name) ?? 0) + i.count), new Map<string, number>()));
      const left = have.get(item) ?? 0;
      if (left > 0) { have.set(item, left - 1); return true; }
    }
    return false;
  });
}
