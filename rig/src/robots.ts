// The robot networks as a player sees them: the roboports and logistic chests of the own force on the charted map (their
// ranges are drawn there), each network's totals and contents as the network window lists them, and, only where the map
// shows the place live (radar or sight), what a roboport window or a hover over a chest shows. Pure helpers say what
// robots can do on their own at a place.
import type { Bridge } from './bridge.ts';
import { query, type Pos } from './senses.ts';

/** The most roboports and chests a read returns; more are counted in omitted. */
export const MAX_PORTS = 60;
export const MAX_CHESTS = 60;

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
  items?: Count[]; requests?: { name: string; count: number }[]; filter?: string; from_buffers?: boolean;
};
export type RobotView = { ports: Port[]; chests: Chest[]; networks: Network[]; omitted: { ports: number; chests: number } };

export const ROBOTS = `local P = game.get_player(A.player)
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
          if mode == 'requester' then q.from_buffers = e.request_from_buffers end
        end
      end
      chests[#chests+1] = q
    end
  end
end
local networks = {}
for _, n in pairs(nets) do networks[#networks+1] = n end
return helpers.table_to_json{ports = ports, chests = chests, networks = networks, omitted = omitted}`;

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

export async function readRobots(b: Bridge, player: string): Promise<RobotView> {
  const r = await query(b, ROBOTS, { player, max_ports: MAX_PORTS, max_chests: MAX_CHESTS });
  return {
    ports: arr<Port>(r.ports),
    chests: arr<Chest>(r.chests).map((c) => ({ ...c, ...(c.items ? { items: arr<Count>(c.items) } : {}), ...(c.requests ? { requests: arr<Count>(c.requests) } : {}) })),
    networks: arr<Network>(r.networks).map((n) => ({ ...n, items: arr<Count>(n.items) })),
    omitted: r.omitted ?? { ports: 0, chests: 0 },
  };
}

/** Items that are placed under another name. */
const ITEM_OF: Record<string, string> = { 'straight-rail': 'rail', 'curved-rail-a': 'rail', 'curved-rail-b': 'rail', 'half-diagonal-rail': 'rail' };
export const itemOf = (entity: string): string => ITEM_OF[entity] ?? entity;

export type Spot = { name: string; x: number; y: number };
export const spotKey = (s: Spot): string => `${s.name}@${s.x},${s.y}`;

/** The chest to put an item into so that the robots of these networks can take it: one that holds it already, else the nearest to `from`. */
export function chestToFill(chests: Chest[], networks: number[], item: string, from: Pos): Chest | undefined {
  const holds = (c: Chest) => Number(c.items?.some((i) => i.name === item) ?? false), far = (c: Chest) => Math.hypot(c.position.x - from.x, c.position.y - from.y);
  return chests.filter((c) => (c.mode === 'passive-provider' || (c.mode === 'storage' && (!c.filter || c.filter === item))) && c.items && c.network !== undefined && networks.includes(c.network))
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
