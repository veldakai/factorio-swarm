// mall_cell: one cell of the robot-fed mall for any item, exactly as the owner drew it (rig/src/blueprint.ts): machine, requester chest,
// buffer chest and two inserters with recipe, requests, red wire and condition. It makes the cell's blueprint string, brings it into
// the hand (import-string.ts), checks what the game read from it, clicks it down as ghosts and reads every setting back; a wrong
// placement is undone. Construction robots or build_ghosts then finish it. Only mouse and keyboard; the reads are done with the map
// open or the place on screen. Proven against a fake only.
import { query, type Pos } from '../senses.ts';
import { cellBlueprint, cellFaults, cellOf, CELL, encodeBlueprint, GROUND, INSERTER, MIDDLE, partNames, PARTS, requestFor, REQUESTER, BUFFER, type CellSpec, type CellState, type PartKey } from '../blueprint.ts';
import { cleanup, endWanted, runningSignal } from '../cancel.ts';
import { importString, type ImportHands } from './import-string.ts';
import { pause, refuse, SLOTS_LUA } from './request-window.ts';
import { MOUSE, KEYS } from '../keys.ts';
import type { Looks } from '../looks.ts';
import type { Player } from '../player.ts';

export const MALL_CELL = { name: 'mall_cell', version: 1 } as const;
/** The owner's target when the stack is not smaller. */
export const TARGET = 50;
/** Tried in this order: the first one the network or the bag holds, else the first. */
export const MACHINES = ['assembling-machine-2', 'assembling-machine-3'];
/** A place farther than this is walked to by the tool's wrapper first (it reads 'out of reach'). */
const NEAR = 30;
const REACH = 9;
/** Ghosts this near are compared before and after the click, so that a cell beside its place is found and undone. */
const STRAY = 10;
/** Tiles the map shows round the cell's ground. */
const SHOWN = 10;
const CLOSE_MS = 4000;
/** The same for a stopped call: what import-string.ts leaves of the time a stop gives. */
const STOPPED_MS = 500;
const closing = () => (runningSignal()?.aborted ? STOPPED_MS : CLOSE_MS);

export type MallHands = ImportHands & { looks: Pick<Looks, 'map'> } & Pick<Player, 'self' | 'view' | 'toScreen' | 'moveMouse' | 'seq' | 'closeMap' | 'standForClick' | 'walkTo' | 'releaseAll'>;
export type MallOptions = { item: string; at: Pos; /** 0: one stack, at most TARGET. */ target?: number; dryRun?: boolean };

type Thing = { name: string; x: number; y: number };
export type Site = {
  version: string; visible: boolean; item: boolean; stack: number; full: number;
  recipe?: { name: string; enabled: boolean; machines: string[]; fluid: boolean; products: number; surface?: string; ingredients: { name: string; amount: number }[] };
  /** The item has recipes, but none for an assembling machine. */
  otherwise?: string[];
  blocks: Thing[]; ores: Thing[]; ghosts: Thing[]; near: Thing[]; water: number;
  /** The network whose logistic square holds both chests. */
  network?: { id: number; free: number; all: number };
  /** Parts outside the construction squares of that network. */
  unreached: PartKey[];
  port?: { x: number; y: number; half: number };
  unpowered: PartKey[];
  /** What provider, storage and buffer chests of the network hold, and the bag. */
  supply: Record<string, number>; bag: Record<string, number>;
  cell: CellState;
  /** Machines with this recipe that already have both chests of a cell. */
  cells: Thing[];
  /** What could not be read. */
  unread: string[];
};
export type MallResult = {
  ok: boolean; reason?: string; line?: string; next?: string; placed?: string[]; stands?: string[]; waits?: string[];
  problems?: string[]; notes?: string[]; missing_parts?: Record<string, number>; not_in_network?: string[]; cell?: Record<string, unknown>;
};

const CELL_LUA = SLOTS_LUA + `local P = game.get_player(A.player)
local surf, force = P.surface, P.force
local unread = {}
local function try(what, f) local ok, v = pcall(f) if ok then return v end unread[#unread+1] = what .. ': ' .. tostring(v):sub(1, 120) end
local function nameof(v) if type(v) ~= 'table' and type(v) ~= 'userdata' then return v end local n = v.name if type(n) == 'string' or n == nil then return n end return n.name end
local function inner(e) return e.name == 'entity-ghost' and e.ghost_name or e.name end
local function innertype(e) return e.name == 'entity-ghost' and e.ghost_type or e.type end
local KIND = {machine = 'assembling-machine', requester = 'logistic-container', buffer = 'logistic-container', feeder = 'inserter', taker = 'inserter'}
local function partat(k, x, y)
  local o = A.parts[k]
  for _, e in ipairs(surf.find_entities_filtered{position = {x + o.x, y + o.y}, force = force}) do
    if (e.name == 'entity-ghost' or e.unit_number) and innertype(e) == KIND[k] and math.abs(e.position.x - x - o.x) < 0.1 and math.abs(e.position.y - y - o.y) < 0.1 then return e end
  end
end
local function cellat(x, y)
  local found, o = {}, {}
  for k in pairs(A.parts) do found[k] = partat(k, x, y) end
  for k, e in pairs(found) do
    local p = {name = inner(e), ghost = e.name == 'entity-ghost', direction = e.direction}
    if k == 'machine' then p.recipe = try('recipe', function() local r = e.get_recipe() return r and r.name end)
    elseif KIND[k] == 'logistic-container' then
      p.requests = try('requests of the ' .. k .. ' chest', function()
        local l, s = {}, e.get_logistic_sections()
        for _, q in ipairs(s and s.sections or {}) do if q.active then for _, r in ipairs(slots(q)) do l[#l+1] = {name = r.name, count = r.min} end end end
        return l
      end)
      if k == 'requester' then p.from_buffers = try('request from buffer chests', function() return e.request_from_buffers end) end
    end
    if k ~= 'machine' and k ~= 'requester' then
      try('control of the ' .. k, function()
        local c = e.get_control_behavior()
        if not c then return end
        if k == 'buffer' then p.reads = c.read_contents return end
        local w = c.circuit_condition
        p.condition = {on = c.circuit_enable_disable, signal = w and w.first_signal and nameof(w.first_signal) or nil, comparator = w and w.comparator or nil, constant = w and w.constant or nil}
      end)
    end
    if k == 'feeder' then
      p.red = try('red wire', function()
        local l, w = {}, e.get_wire_connector(defines.wire_connector_id.circuit_red, false)
        for _, c in pairs(w and w.connections or {}) do
          local q = c.target.owner.position
          for n, at in pairs(A.parts) do if math.abs(q.x - x - at.x) < 0.1 and math.abs(q.y - y - at.y) < 0.1 then l[#l+1] = n end end
        end
        return l
      end)
    end
    o[k] = p
  end
  return o
end
local function ghostsnear(r)
  local l = {}
  for _, e in ipairs(surf.find_entities_filtered{area = {{A.x - r, A.y - r}, {A.x + r, A.y + r}}, name = 'entity-ghost'}) do l[#l+1] = {name = e.ghost_name, x = e.position.x, y = e.position.y} end
  return l
end
`;
/** The cell at a place as it stands or is drawn, with every setting, and the ghosts round it. */
export const CELL_READ = CELL_LUA + `return helpers.table_to_json{cell = cellat(A.x, A.y), near = ghostsnear(A.stray), unread = unread}`;

export const SITE = CELL_LUA + `local G = A.ground
local o = {version = helpers.game_version, stack = 0, full = 0, blocks = {}, ores = {}, ghosts = {}, near = ghostsnear(A.stray), water = 0, unreached = {}, unpowered = {}, supply = {}, bag = {}, cells = {}}
local item = prototypes.item[A.item]
o.item = item ~= nil
local function chunk(x, y) return {math.floor(x / 32), math.floor(y / 32)} end
o.visible = true
for _, c in ipairs{{G.x1, G.y1}, {G.x2, G.y1}, {G.x1, G.y2}, {G.x2, G.y2}} do if not force.is_chunk_visible(surf, chunk(A.x + c[1], A.y + c[2])) then o.visible = false end end
if not item then return helpers.table_to_json(o) end
o.stack = item.stack_size
o.full = (prototypes.entity[A.buffer].get_inventory_size(defines.inventory.chest) or 0) * item.stack_size

-- the recipe: the one named like the item, else the first by name; only what an assembling machine can make
local function makes(r) for _, p in ipairs(r.products) do if p.type == 'item' and p.name == A.item then return true end end return false end
local function machines(r)
  local l = {}
  for _, m in ipairs(A.machines) do
    local p, fits = prototypes.entity[m], false
    for _, c in ipairs(r.categories) do if p and p.crafting_categories[c] then fits = true end end
    if fits and #r.ingredients <= (p.ingredient_count or 255) then l[#l+1] = m end
  end
  return l
end
local pick, other = nil, {}
local function look(r)
  if not r or not makes(r) or r.prototype.hidden then return end
  if #machines(r) == 0 then other[#other+1] = r.name return end
  if not pick or (r.enabled and not pick.enabled) or (r.enabled == pick.enabled and pick.name ~= A.item and (r.name == A.item or r.name < pick.name)) then pick = r end
end
for _, r in pairs(force.recipes) do look(r) end
if pick then
  local q = {name = pick.name, enabled = pick.enabled, machines = machines(pick), fluid = false, products = #pick.products, ingredients = {}}
  for _, i in ipairs(pick.ingredients) do if i.type == 'fluid' then q.fluid = true else q.ingredients[#q.ingredients+1] = {name = i.name, amount = i.amount} end end
  for _, p in ipairs(pick.products) do if p.type == 'fluid' then q.fluid = true end end
  for _, c in ipairs(pick.prototype.surface_conditions or {}) do
    local v = surf.get_property(c.property)
    if v and (v < c.min or v > c.max) then q.surface = c.property .. ' ' .. v end
  end
  o.recipe = q
elseif #other > 0 then o.otherwise = other end
if not o.visible then return helpers.table_to_json(o) end

-- the ground
local area = {{A.x + G.x1 + 0.05, A.y + G.y1 + 0.05}, {A.x + G.x2 - 0.05, A.y + G.y2 - 0.05}}
for _, e in ipairs(surf.find_entities_filtered{area = area}) do
  local at = {name = e.name, x = e.position.x, y = e.position.y}
  if e.name == 'entity-ghost' or e.name == 'tile-ghost' then at.name = e.ghost_name o.ghosts[#o.ghosts+1] = at
  elseif e.type == 'resource' then o.ores[#o.ores+1] = at
  elseif e.type ~= 'character' then
    local m = e.prototype.collision_mask
    local l = m and m.layers or {}
    -- pipe-to-ground and rail signals have only is_lower_object of these; items on the ground have it too and are no obstacle
    if l.object or l.is_object or l.player or (l.is_lower_object and e.type ~= 'item-entity') then o.blocks[#o.blocks+1] = at end
  end
end
o.water = #surf.find_tiles_filtered{area = area, collision_mask = 'player'}

-- robots
local function spot(k) return {x = A.x + A.parts[k].x, y = A.y + A.parts[k].y} end
local n1, n2 = surf.find_logistic_network_by_position(spot('requester'), force), surf.find_logistic_network_by_position(spot('buffer'), force)
local net = n1 and n2 and n1.network_id == n2.network_id and n1 or nil
if net then
  o.network = {id = net.network_id, free = net.available_construction_robots, all = net.all_construction_robots}
  for k in pairs(A.parts) do
    local hit = false
    for _, n in pairs(surf.find_logistic_networks_by_construction_area(spot(k), force)) do if n.network_id == net.network_id then hit = true end end
    if not hit then o.unreached[#o.unreached+1] = k end
  end
end
local best
for _, e in ipairs(surf.find_entities_filtered{type = 'roboport', force = force}) do
  local c, d = e.logistic_cell, (e.position.x - A.x) ^ 2 + (e.position.y - A.y) ^ 2
  if c and (not best or d < best) then best = d o.port = {x = e.position.x, y = e.position.y, half = c.logistic_radius} end
end

-- power: a pole on a network whose supply area touches the part
local poles = surf.find_entities_filtered{type = 'electric-pole', force = force, area = {{A.x - 24, A.y - 24}, {A.x + 24, A.y + 24}}}
for k, half in pairs{machine = 1.5, feeder = 0.4, taker = 0.4} do
  local at, hit = spot(k), false
  for _, p in ipairs(poles) do
    local d = p.prototype.get_supply_area_distance(p.quality) + half
    if p.electric_network_id and math.abs(p.position.x - at.x) < d and math.abs(p.position.y - at.y) < d then hit = true end
  end
  if not hit then o.unpowered[#o.unpowered+1] = k end
end

-- what is there of ingredients and parts
local names, inv = {}, P.get_main_inventory()
for _, n in ipairs(A.stock) do names[n] = true end
for _, i in ipairs(o.recipe and o.recipe.ingredients or {}) do names[i.name] = true end
for n in pairs(names) do
  if net then local c = 0 for _, v in pairs(net.get_supply_counts(n)) do if type(v) == 'number' then c = c + v end end o.supply[n] = c end
  o.bag[n] = inv and inv.get_item_count(n) or 0
end

-- cells of this item, where the map shows them live
if pick then
  local function cell(e)
    if not force.is_chunk_visible(surf, chunk(e.position.x, e.position.y)) then return end
    local r = e.get_recipe()
    if not r or r.name ~= pick.name then return end
    local a, b = partat('requester', e.position.x, e.position.y), partat('buffer', e.position.x, e.position.y)
    if a and b and inner(a) == A.requester and inner(b) == A.buffer then o.cells[#o.cells+1] = {name = inner(e), x = e.position.x, y = e.position.y} end
  end
  for _, e in ipairs(surf.find_entities_filtered{type = 'assembling-machine', force = force}) do cell(e) end
  for _, e in ipairs(surf.find_entities_filtered{ghost_type = 'assembling-machine', force = force}) do cell(e) end
end
o.cell = cellat(A.x, A.y)
o.unread = unread
return helpers.table_to_json(o)`;

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const table = <T>(v: unknown): Record<string, T> => (v && !Array.isArray(v) ? (v as Record<string, T>) : {});
/** Lua's empty table comes as {} for a list: the lists of a cell's parts are put right. */
const cellIn = (v: unknown): CellState => Object.fromEntries(Object.entries(table<Record<string, unknown>>(v)).map(([k, p]) => [k, { ...p, ...('requests' in p ? { requests: arr(p.requests) } : {}), ...('red' in p ? { red: arr(p.red) } : {}) }])) as CellState;
type Eyes = Pick<Player, 'bridge' | 'name'>;
const args = (h: Eyes, at: Pos) => ({ player: h.name, x: at.x, y: at.y, parts: CELL, stray: STRAY });

export async function readCell(h: Eyes, at: Pos): Promise<Pick<Site, 'cell' | 'near' | 'unread'>> {
  const r = await query(h.bridge, CELL_READ, args(h, at));
  return { cell: cellIn(r.cell), near: arr(r.near), unread: arr(r.unread) };
}
export async function readMallSite(h: Eyes, item: string, at: Pos): Promise<Site> {
  const r = await query(h.bridge, SITE, { ...args(h, at), item, ground: GROUND, machines: MACHINES, requester: REQUESTER, buffer: BUFFER, stock: [...MACHINES, REQUESTER, BUFFER, INSERTER] });
  return {
    ...r, blocks: arr(r.blocks), ores: arr(r.ores), ghosts: arr(r.ghosts), near: arr(r.near), unreached: arr(r.unreached), unpowered: arr(r.unpowered), cells: arr(r.cells), unread: arr(r.unread),
    supply: table(r.supply), bag: table(r.bag), cell: cellIn(r.cell), ...(r.recipe ? { recipe: { ...r.recipe, machines: arr(r.recipe.machines), ingredients: arr(r.recipe.ingredients) } } : {}),
  };
}

const spots = (l: Thing[]) => `${l.slice(0, 4).map((t) => `${t.name} at ${t.x}, ${t.y}`).join('; ')}${l.length > 4 ? ` and ${l.length - 4} more` : ''}`;
const same = (a: Thing, b: Thing) => a.name === b.name && Math.abs(a.x - b.x) < 0.1 && Math.abs(a.y - b.y) < 0.1;
/** What the cell takes to build: each part once more than stands. */
function partsNeeded(machine: string, cell: CellState): Record<string, number> {
  const out: Record<string, number> = {}, names = partNames(machine);
  for (const k of PARTS) if (!cell[k] || cell[k]!.ghost) { const n = cell[k]?.name ?? names[k]; out[n] = (out[n] ?? 0) + 1; }
  return out;
}

export type MallPlan = { spec?: CellSpec; /** Why nothing can be placed. */ stop: string[]; notes: string[]; missing: Record<string, number>; absent: string[]; /** The cell is there already, whole or in part. */ here: boolean };
/** What the read of the place means for this cell: pure. */
export function mallPlan(s: Site, item: string, at: Pos, asked: number): MallPlan {
  const stop: string[] = [], notes: string[] = [], r = s.recipe, none: MallPlan = { stop, notes, missing: {}, absent: [], here: false };
  if (!s.item) { stop.push(`no such item: ${item}`); return none; }
  if (!r) { stop.push(s.otherwise?.length ? `${item} is not made in an assembling machine (its recipe: ${s.otherwise.slice(0, 3).join(', ')})` : `no recipe makes ${item}`); return none; }
  if (!r.enabled) stop.push(`the recipe ${r.name} is not unlocked yet`);
  if (r.fluid) stop.push(`the recipe ${r.name} has a fluid: this cell has no pipe`);
  else if (r.products > 1) stop.push(`the recipe ${r.name} makes more than one thing: the buffer chest would fill with the other`);
  if (r.surface) stop.push(`the recipe ${r.name} cannot be made here (${r.surface})`);
  if (!s.visible) { stop.push(`${at.x}, ${at.y} is not in sight: walk there first`); return none; }
  const machine = r.machines.find((m) => (s.supply[m] ?? 0) + (s.bag[m] ?? 0) > 0) ?? r.machines[0];
  const target = asked || Math.min(s.stack, TARGET);
  if (!Number.isInteger(target) || target < 1 || target > s.full) stop.push(`target is a whole number from 1 to ${s.full}, or 0 for ${Math.min(s.stack, TARGET)}`);
  const spec: CellSpec = { item, recipe: r.name, machine, target, requests: r.ingredients.map((i) => ({ name: i.name, count: requestFor(i.amount) })), full: s.full };
  const here = s.cells.some((c) => Math.abs(c.x - at.x) < 0.1 && Math.abs(c.y - at.y) < 0.1);
  if (!here) {
    if (s.cells.length) stop.push(`${item} already has a cell: ${spots(s.cells)}`);
    if (s.blocks.length) stop.push(`the place is not free: ${spots(s.blocks)}`);
    if (s.ores.length) stop.push(`ore there: ${[...new Set(s.ores.map((o) => o.name))].join(', ')}`);
    if (s.ghosts.length) stop.push(`somebody has ghosts there, they are never overwritten: ${spots(s.ghosts)}`);
    if (s.water) stop.push(`${s.water} tiles there are water or the like`);
  }
  if (!s.network) stop.push(`the two chests are not inside one roboport's logistic square${s.port ? ` (the nearest roboport, at ${s.port.x}, ${s.port.y}, carries ${s.port.half} tiles to each side)` : ': you have no roboport here'}`);
  if (s.unpowered.length) notes.push(`no power at the ${s.unpowered.map((k) => ({ machine: 'machine', feeder: 'inserter to the machine', taker: 'inserter to the buffer chest' } as Record<string, string>)[k]).join(', ')}: place a pole beside the cell`);
  const absent = s.network ? r.ingredients.map((i) => i.name).filter((n) => !s.supply[n]) : [];
  if (absent.length) notes.push(`no provider, storage or buffer chest of the network holds ${absent.join(', ')}: the cell stands still until one does`);
  const need = partsNeeded(machine, s.cell), missing: Record<string, number> = {};
  for (const [n, c] of Object.entries(need)) { const lack = c - (s.supply[n] ?? 0) - (s.bag[n] ?? 0); if (lack > 0) missing[n] = lack; }
  if (Object.keys(missing).length) notes.push(`parts neither in the network nor in your bag: ${Object.entries(missing).map(([n, c]) => `${c} ${n}`).join(', ')}`);
  if (s.network && !s.network.all) notes.push('the network has no construction robots: build_ghosts finishes the cell');
  else if (s.unreached.length) notes.push(`robots do not reach all of it (outside the construction square: ${s.unreached.join(', ')}): build_ghosts finishes the cell`);
  return { spec, stop, notes, missing, absent, here };
}

/** The cell as it is now, into the answer: what stands, what waits, and what comes next. */
function report(res: MallResult, cell: CellState, at: Pos, s: Site, p: MallPlan): void {
  const row = (k: PartKey) => `${cell[k]!.name} ${at.x + CELL[k].x}, ${at.y + CELL[k].y}`;
  res.stands = PARTS.filter((k) => cell[k] && !cell[k]!.ghost).map(row);
  res.waits = PARTS.filter((k) => cell[k]?.ghost).map(row);
  const byHand = `build_ghosts with x ${at.x}, y ${at.y + 1}`, robots = !!s.network?.all && !s.unreached.length;
  const lack = Object.entries(p.missing).map(([n, c]) => `${c} ${n}`).join(', ');
  res.next = [
    lack && res.waits.length ? `make or fetch ${lack}` : '',
    s.unpowered.length ? 'place a pole beside the cell' : '',
    res.waits.length ? (robots && !lack ? `robots build it; what still waits after 2 minutes: ${byHand}` : byHand) : '',
    p.absent.length ? `bring ${p.absent.join(', ')} into a provider or storage chest of the network` : '',
  ].filter(Boolean).join(', then ') || 'nothing: the cell works by itself';
}

export async function mallCell(h: MallHands, o: MallOptions): Promise<MallResult> {
  const res: MallResult = { ok: false }, item = o.item.trim();
  const at = { x: Math.floor(o.at.x) + 0.5, y: Math.floor(o.at.y) + 0.5 }; // a machine of 3 tiles has its middle on a tile's middle
  let clicked = false, busy = false;
  /** The read of the place, with the map panned to it. */
  const look = async (): Promise<Site> => {
    try {
      const m = await h.looks.map({ left_top: { x: at.x + GROUND.x1 - SHOWN, y: at.y + GROUND.y1 - SHOWN }, right_bottom: { x: at.x + GROUND.x2 + SHOWN, y: at.y + GROUND.y2 + SHOWN } }, { refresh: true, keepOpen: true });
      if (!m.ok) refuse(`the map did not show the place: ${m.reason}`);
      return await readMallSite(h, item, at);
    } finally { await cleanup(() => h.closeMap(), closing()); } // also after a failed look: keepOpen leaves it open
  };
  try {
    if (![at.x, at.y].every(Number.isFinite)) refuse('x and y are the middle of the machine');
    const s = await look(), p = mallPlan(s, item, at, o.target ?? 0), spec = p.spec;
    if (p.notes.length) res.notes = p.notes;
    if (Object.keys(p.missing).length) res.missing_parts = p.missing;
    if (p.absent.length) res.not_in_network = p.absent;
    if (spec) res.cell = { machine: spec.machine, recipe: spec.recipe, at: `${at.x}, ${at.y}`, target: spec.target, requests: Object.fromEntries(spec.requests.map((r) => [r.name, r.count])), full_chest: spec.full };
    if (p.here && spec) { // nothing is placed over it: only said how it is
      const has = s.cell.feeder?.condition, target = !o.target && has?.on && has.constant ? has.constant : spec.target; // no target named: the one it has
      const faults = cellFaults(s.cell, { ...spec, target }, MACHINES);
      report(res, s.cell, at, s, p);
      if (s.unread.length) (res.notes ??= []).push(`not read: ${s.unread.join('; ')}`);
      res.problems = [...faults, ...p.stop];
      res.ok = !res.problems.length;
      res.line = `the cell of ${item} is here already${faults.length ? ', but not as it should be' : ''}; nothing was changed`;
      if (!res.ok) { res.reason = `${res.line}: ${res.problems.join('; ')}`; res.next = 'set the recipe with set_recipe and the requests with chest_request; for a wrong wire or condition take the five parts up and call again'; }
      if (!res.problems.length) delete res.problems;
      return res;
    }
    if (p.stop.length || !spec) { res.problems = p.stop; refuse(`${o.dryRun ? '' : 'nothing was placed: '}${p.stop.join('; ')}`); }
    if (o.dryRun) {
      res.ok = true;
      res.line = `free: a cell of ${item} fits at ${at.x}, ${at.y}${p.notes.length ? ', see notes' : ', with power, robots, parts and ingredients'}`;
      res.next = 'call again with dry_run false';
      return res;
    }

    const me = (await h.self()).position, middle = { x: at.x + MIDDLE.x, y: at.y + MIDDLE.y };
    if (Math.hypot(me.x - at.x, me.y - at.y) > NEAR) { res.reason = 'out of reach'; return res; } // the wrapper walks there and calls again
    if (endWanted()) refuse('nothing was placed: something else came first. Next: call again');
    // Robots do not build where somebody stands.
    if (me.x > at.x + GROUND.x1 - 0.5 && me.x < at.x + GROUND.x2 + 0.5 && me.y > at.y + GROUND.y1 - 0.5 && me.y < at.y + GROUND.y2 + 0.5) await h.walkTo({ x: at.x, y: at.y + GROUND.y2 + 2 }, 1, 15_000);
    const stand = await h.standForClick(middle, REACH);
    if (!stand.ok) refuse(`nothing was placed: no spot to click the place from (${stand.reason})`);

    busy = true;
    const held = cellOf((await importString(h, encodeBlueprint(cellBlueprint(spec!, s.version)))).entities);
    const wrong = [...cellFaults(held.cell, spec!), ...(held.extra ? [`${held.extra} parts too many`] : [])];
    if (wrong.length) refuse(`nothing was placed: the blueprint in the hand is not the cell: ${wrong.join('; ')}. Next: tell a person`);
    // The place once more, now on screen: somebody may have built there meanwhile.
    const now = await readMallSite(h, item, at), taken = [...now.blocks, ...now.ghosts];
    if (taken.length || now.cells.length) refuse(`nothing was placed: meanwhile there is ${spots(taken.length ? taken : now.cells)}`);
    await h.moveMouse(h.toScreen(middle, await h.view()));
    await pause(200);
    const v = await h.view(); // the camera follows the body, so the point is worked out again right before the click
    if (v.render_mode !== 'game') refuse('nothing was placed: the map is open. Next: close_map, then call again');
    clicked = true;
    await h.click(h.toScreen(middle, v));
    const kinds = Object.values(partNames(spec!.machine)); // what a teammate draws near meanwhile is not taken for ours
    const fresh = (n: Pick<Site, 'near'>) => n.near.filter((g) => kinds.includes(g.name) && !now.near.some((b) => same(b, g)));
    const got = await h.until(() => readCell(h, at), (c) => PARTS.every((k) => !!c.cell[k]) || fresh(c).length >= PARTS.length, 2500, 100);
    const emptied = await h.clearCursor();
    busy = false;
    const is = await readCell(h, at), faults = cellFaults(is.cell, spec!);
    if (is.unread.length) (res.notes ??= []).push(`not read, look at it yourself: ${is.unread.join('; ')}`);
    if (faults.length) {
      const mine = fresh(is), built = PARTS.filter((k) => is.cell[k]).length;
      if (!mine.length && !built) refuse('the game did not place the cell (something is in the way that was not seen). Nothing stands there. Next: another place');
      const left = await undo(h, at, now.near);
      res.problems = faults;
      report(res, left.cell, at, s, p);
      refuse(`the cell came out wrong (${got.held ? '' : 'not all of it showed; '}${faults.join('; ')}); ${left.gone ? 'it was undone' : `undone in part, still there: ${spots(left.rest)}`}. Next: tell a person`);
    }
    res.ok = true;
    res.placed = PARTS.map((k) => `${is.cell[k]!.name} ${at.x + CELL[k].x}, ${at.y + CELL[k].y}`);
    report(res, is.cell, at, s, p);
    res.line = `the cell of ${item} is placed at ${at.x}, ${at.y}: works while there are fewer than ${spec!.target}, its chest calls in up to ${spec!.full}`;
    if (!emptied.ok) res.next = `clear the hand (${emptied.reason}), then ${res.next}`;
  } catch (e) {
    res.ok = false;
    res.reason = (e as Error).message;
    if (clicked && busy) res.reason += '. The cell was clicked down and not checked: call again with the same place, it looks and places nothing twice';
  } finally {
    // A stopped call leaves no blueprint in the hand and no map open; the dialog was closed where it was opened.
    if (!res.ok && busy) await cleanup(async () => { await h.releaseAll(); await h.clearCursor(); }, closing()).catch(() => { res.next = 'the hand may still hold a blueprint: call close_gui, then clear the hand'; });
  }
  return res;
}

/** Takes the last placement back with the undo keys, and says what is still there. */
async function undo(h: MallHands, at: Pos, before: Thing[]): Promise<{ gone: boolean; rest: Thing[]; cell: CellState }> {
  const key = (k: string, down: boolean) => ({ op: 'key', key: k, down }), rest = (ms: number) => ({ op: 'wait', ms });
  try {
    await h.seq([key(KEYS.command, true), rest(80), key('Z', true), rest(60), key('Z', false), rest(80), key(KEYS.command, false)]);
  } catch (e) { await cleanup(() => h.releaseAll(), 1000).catch(() => {}); throw e; }
  const left = (c: Pick<Site, 'near' | 'cell'>): Thing[] => [
    ...c.near.filter((g) => !before.some((b) => same(b, g))),
    ...PARTS.flatMap((k) => (c.cell[k] && !c.cell[k]!.ghost ? [{ name: c.cell[k]!.name, x: at.x + CELL[k].x, y: at.y + CELL[k].y }] : [])),
  ];
  const r = await h.until(() => readCell(h, at), (c) => !left(c).length, 2000, 100);
  return { gone: r.held, rest: left(r.value), cell: r.value.cell };
}
