// What the wire tool sees of two things: the wires drawn between them and others, the condition their window shows.
import { query } from '../senses.ts';
import type { Player } from '../player.ts';
import type { Color, Thing } from './wire.ts';

export type End = { x: number; y: number; type: string; wires: { red: string[]; green: string[] } };
export type WireState = {
  from?: End; to?: End;
  wired: boolean; /** The wire of the other colour joins the two directly. */ other?: boolean; reach: boolean; distance: number; longest: number;
  condition?: { on: boolean; item?: string; comparator: string; count: number; /** The second signal, when it compares with one instead of the number. */ second?: string };
  /** Whether from has an enable/disable condition at all (a chest has none). */ switchable?: boolean;
  /** The value of the condition's signal on the wires of from. */ signal?: number;
  status?: string; /** Whether the far thing puts its contents on the wire; absent when it cannot be told. */ sends?: boolean;
  hand: string;
};

const LUA = `local P = game.get_player(A.player)
local surf, D = P.surface, defines
local ids = {red = D.wire_connector_id.circuit_red, green = D.wire_connector_id.circuit_green}
-- The things whose window has "enable/disable"; chests, walls, speakers and rail signals have none.
local SWITCH = {inserter=true, ['assembling-machine']=true, furnace=true, lamp=true, ['transport-belt']=true, ['mining-drill']=true, pump=true, ['offshore-pump']=true,
  ['ammo-turret']=true, ['electric-turret']=true, ['fluid-turret']=true, ['artillery-turret']=true, turret=true, ['train-stop']=true, boiler=true, loader=true,
  ['loader-1x1']=true, ['land-mine']=true, ['asteroid-collector']=true, ['agricultural-tower']=true, ['power-switch']=true}
local function signal(s) if s and s.name then return (s.type or 'item') == 'item' and s.name or s.type .. ':' .. s.name end end
local function find(t)
  local q = {name = t.name, position = {t.x, t.y}, force = P.force, limit = 1}
  local e = surf.find_entities_filtered(q)[1]
  if not e then q.radius = 0.5 e = surf.find_entities_filtered(q)[1] end
  return e
end
local function links(e, id)
  local l, c = {}, e.get_wire_connector(id, false)
  for _, w in pairs(c and c.connections or {}) do l[#l+1] = w.target.owner end
  return l
end
local function at(e) return string.format('%s %g,%g', e.name, e.position.x, e.position.y) end
local function end_(e)
  local o = {x = e.position.x, y = e.position.y, type = e.type, wires = {}}
  for c, id in pairs(ids) do o.wires[c] = {} for _, b in ipairs(links(e, id)) do o.wires[c][#o.wires[c]+1] = at(b) end end
  return o
end
local c = P.cursor_stack
local o = {hand = c and c.valid_for_read and c.name or '', wired = false, reach = false, distance = 0, longest = 0}
local a, b = find(A.from), A.to and find(A.to)
if a then
  o.from = end_(a)
  for k, v in pairs(D.entity_status) do if v == a.status then o.status = k end end
  o.switchable = SWITCH[a.type] == true
  local cb = a.get_control_behavior()
  if cb then
    -- A behaviour without enable/disable (a logistic chest) raises on the read.
    local ok, on, w = pcall(function() return cb.circuit_enable_disable, cb.circuit_condition end)
    if ok and w then
      local s = w.first_signal
      o.condition = {on = on, item = signal(s), second = signal(w.second_signal), comparator = w.comparator, count = w.constant or 0}
      if s then o.signal = a.get_signal(s, ids.red, ids.green) end
    end
  end
end
if a and b then
  o.to = end_(b)
  for c, id in pairs(ids) do for _, x in ipairs(links(a, id)) do if x == b then o[c == A.color and 'wired' or 'other'] = true end end end
  o.reach = a.can_wires_reach(b)
  o.distance = math.floor(((a.position.x - b.position.x)^2 + (a.position.y - b.position.y)^2)^0.5 * 10 + 0.5) / 10
  o.longest = math.min(a.prototype.get_max_circuit_wire_distance(a.quality), b.prototype.get_max_circuit_wire_distance(b.quality))
  if b.type == 'container' or b.type == 'logistic-container' then
    local cb = b.get_control_behavior()
    if cb then o.sends = cb.read_contents else o.sends = true end
  elseif b.type == 'space-platform-hub' then
    local cb = b.get_control_behavior()
    if cb then o.sends = cb.read_contents else o.sends = true end
  elseif b.type == 'storage-tank' or b.type == 'constant-combinator' then o.sends = true end
end
return helpers.table_to_json(o)`;

export type SignalRow = { id: string; kind: 'item' | 'fluid' | 'virtual'; /** What to type into the search. */ text: string; /** The tab of its group, counted from the left. */ tab: number };
/** The signal a name means (item, fluid:NAME, virtual:NAME, or the bare name of one) and where the selection window has it. */
export const SIGNAL = `local P = game.get_player(A.player)
local kind, name = A.name:match('^(%a+):(.+)$')
name = name or A.name
local found, k
for _, t in ipairs({{'item', prototypes.item}, {'fluid', prototypes.fluid}, {'virtual', prototypes.virtual_signal}}) do
  if not found and (not kind or kind == t[1]) and t[2][name] then found, k = t[2][name], t[1] end
end
if not found or found.hidden then return helpers.table_to_json{unknown = true} end
local groups = {}
for _, r in pairs(P.force.recipes) do
  if r.enabled and not r.hidden then for _, p in ipairs(r.products) do
    local it = p.type == 'item' and prototypes.item[p.name]
    if it then groups[it.group.name] = it.group.order end
  end end
end
for _, t in ipairs({prototypes.fluid, prototypes.virtual_signal}) do
  for _, x in pairs(t) do if not x.hidden then groups[x.group.name] = x.group.order end end
end
local tab = 0
for g, order in pairs(groups) do if order < found.group.order then tab = tab + 1 end end
return helpers.table_to_json{id = k == 'item' and name or k .. ':' .. name, kind = k, tab = tab,
  text = k == 'virtual' and name:gsub('-', ' '):lower() or name:gsub('-', ' ')}`;
export async function readSignal(h: Pick<Player, 'bridge' | 'name'>, name: string): Promise<SignalRow | undefined> {
  const r = await query(h.bridge, SIGNAL, { player: h.name, name });
  if (r.unknown) return undefined;
  return r.id ? r : { id: name, kind: 'item', text: '', tab: 0 }; // only an item name passes through as it is
}

/** The logistic condition of one thing, as its window shows it. */
export const LOGISTIC = `local P = game.get_player(A.player)
local q = {name = A.name, position = {A.x, A.y}, force = P.force, limit = 1}
local e = P.surface.find_entities_filtered(q)[1]
if not e then q.radius = 0.5 e = P.surface.find_entities_filtered(q)[1] end
local o = {switchable = false}
if e then
  for k, v in pairs(defines.entity_status) do if v == e.status then o.status = k end end
  local cb = e.get_control_behavior()
  local ok, on, w = pcall(function() return cb.connect_to_logistic_network, cb.logistic_condition end)
  if cb and ok and w then
    local function signal(s) if s and s.name then return (s.type or 'item') == 'item' and s.name or s.type .. ':' .. s.name end end
    o.switchable = true
    o.condition = {on = on, item = signal(w.first_signal), second = signal(w.second_signal), comparator = w.comparator, count = w.constant or 0}
  elseif not cb then
    -- No behaviour yet: nothing was ever set.
    o.switchable = ({inserter=true, ['assembling-machine']=true, furnace=true, lamp=true, ['transport-belt']=true, ['mining-drill']=true, pump=true})[e.type] == true
  end
end
return helpers.table_to_json(o)`;
export async function readLogistic(h: Pick<Player, 'bridge' | 'name'>, from: Thing): Promise<WireState> {
  const r = await query(h.bridge, LOGISTIC, { player: h.name, name: from.name, x: from.position.x, y: from.position.y });
  return { wired: false, reach: false, distance: 0, longest: 0, hand: '', ...r };
}

export async function readWire(h: Pick<Player, 'bridge' | 'name'>, from: Thing, to: Thing | undefined, color: Color): Promise<WireState> {
  const thing = (t: Thing) => ({ name: t.name, x: t.position.x, y: t.position.y });
  const r = await query(h.bridge, LUA, { player: h.name, from: thing(from), ...(to ? { to: thing(to) } : {}), color });
  for (const e of [r.from, r.to]) if (e) for (const c of ['red', 'green']) if (!Array.isArray(e.wires[c])) e.wires[c] = [];
  return r;
}
