// By hand: which standing machines still depend on a player's hands. The sense reads, in one rectangle (what the map shows at that
// moment, charted chunks, own force), the machines, inserters, belts and chests and where each inserter and drill points: what a player
// learns by hovering or opening them. assess() (pure) says for every input of every machine whether it arrives by itself.
import type { Bridge } from './bridge.ts';
import { CHARTED, query, type Box } from './senses.ts';

export type Part = {
  id: number; name: string; type: string; x: number; y: number; status?: string;
  burner?: boolean;
  /** Items it puts out (recipe products, the ore a drill works). */
  makes?: string[];
  /** Ingredients, or for a lab the science packs of the current research. Fluids are left out. */
  needs?: string[];
  /** Items lying in a chest or on a belt, or in a furnace's output. */
  holds?: string[];
  /** Where an inserter takes from, and where an inserter or drill puts: a part id, BEYOND (outside the area), nothing for an empty tile. */
  pick?: number; drop?: number;
  /** Belt pieces that run into this one; more: one of them is outside the area. */
  inputs?: number[]; more?: boolean;
};
export const BEYOND = -1;
export type HandRead = { parts: Part[]; fuels: string[]; ammo: string[]; packs: string[] };

const MAX_PARTS = 6000;
const TYPES = "{'assembling-machine','lab','furnace','boiler','mining-drill','inserter','ammo-turret','container','logistic-container','transport-belt','underground-belt','splitter'}";

const HAND = `local P = game.get_player(A.player)
` + CHARTED + `
local surf, f, box = P.surface, P.force, A.box
local TYPES = ${TYPES}
local parts, ids, ents, fuels, ammo, packs = {}, {}, {}, {}, {}, {}
for _, e in ipairs(surf.find_entities_filtered{area = {{box.left_top.x, box.left_top.y}, {box.right_bottom.x, box.right_bottom.y}}, force = f, type = TYPES}) do
  local p = e.position
  if #parts < A.max and charted(p.x, p.y) then
    local n = #parts + 1
    ids[e.unit_number] = n
    ents[n] = e
    parts[n] = {id = n, name = e.name, type = e.type, x = p.x, y = p.y}
  end
end
local function item(n)
  local pr = prototypes.item[n]
  if pr and pr.fuel_value > 0 then fuels[n] = true end
  if pr and pr.type == 'ammo' then ammo[n] = true end
  return n
end
local function contents(set, inv) if inv then for _, s in ipairs(inv.get_contents()) do set[item(s.name)] = true end end end
local function keys(set) local o = {} for k in pairs(set) do o[#o + 1] = k end return #o > 0 and o or nil end
local function idOf(e) return e and (ids[e.unit_number] or -1) end
local function at(pos, self)
  for _, t in ipairs(surf.find_entities_filtered{position = pos, force = f, type = TYPES}) do if t ~= self then return t end end
end
local status = {}
for k, v in pairs(defines.entity_status) do status[v] = k end
local research = f.current_research
if research then for _, i in ipairs(research.research_unit_ingredients) do packs[#packs + 1] = i.name end end
for n, e in ipairs(ents) do
  local o, t = parts[n], e.type
  o.status = e.status and status[e.status] or nil
  if e.burner then o.burner = true end
  local makes, needs, holds = {}, {}, {}
  if t == 'assembling-machine' or t == 'furnace' then
    local r = e.get_recipe()
    if not r and t == 'furnace' then
      local pr = e.previous_recipe
      if pr then r = type(pr.name) == 'string' and prototypes.recipe[pr.name] or pr.name end
    end
    if r then
      o.recipe = r.name
      for _, i in ipairs(r.ingredients) do if i.type == 'item' then needs[item(i.name)] = true end end
      for _, i in ipairs(r.products) do if i.type == 'item' then makes[item(i.name)] = true end end
    end
    if t == 'furnace' then contents(holds, e.get_output_inventory()) end
  elseif t == 'mining-drill' then
    local m = e.mining_target
    if m then for _, i in ipairs(m.prototype.mineable_properties.products or {}) do if i.type == 'item' then makes[item(i.name)] = true end end end
    local d = e.drop_target or (e.drop_position and at(e.drop_position, e))
    o.drop = idOf(d)
  elseif t == 'inserter' then
    o.pick = idOf(e.pickup_target or at(e.pickup_position, e))
    o.drop = idOf(e.drop_target or at(e.drop_position, e))
  elseif t == 'container' or t == 'logistic-container' then
    contents(holds, e.get_inventory(defines.inventory.chest))
  elseif t == 'transport-belt' or t == 'underground-belt' or t == 'splitter' then
    for i = 1, e.get_max_transport_line_index() do for _, s in ipairs(e.get_transport_line(i).get_contents()) do holds[item(s.name)] = true end end
    local inputs = {}
    local function into(b) local id = idOf(b); if id == -1 then o.more = true elseif id then inputs[#inputs + 1] = id end end
    for _, b in ipairs(e.belt_neighbours.inputs) do into(b) end
    if t == 'underground-belt' and e.belt_to_ground_type == 'output' then into(e.neighbours) end
    if #inputs > 0 then o.inputs = inputs end
  end
  o.makes, o.needs, o.holds = keys(makes), keys(needs), keys(holds)
end
return helpers.table_to_json({parts = parts, fuels = keys(fuels) or {}, ammo = keys(ammo) or {}, packs = packs})`;

/** The machines, inserters, belts and chests inside `box`. Call it with the map open on that box. */
export async function readByHand(b: Bridge, player: string, box: Box): Promise<HandRead> {
  const r = await query(b, HAND, { player, box, max: MAX_PARTS });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []); // an empty Lua table arrives as {}
  return { parts: list(r.parts), fuels: list(r.fuels), ammo: list(r.ammo), packs: list(r.packs) };
}

// ---------- what arrives by itself ----------

export type MachineState = {
  name: string; x: number; y: number; status?: string; makes: string[];
  /** How many inputs it needs (fuel, each ingredient or pack, ammunition). */
  inputs: number;
  /** One line per input that does not arrive by itself. Empty: it runs by itself (as far as inputs go). */
  missing: string[];
  /** Set when it puts something out that nothing takes away. */
  output?: string;
};

const BELTS = ['transport-belt', 'underground-belt', 'splitter'];
const CHESTS = ['container', 'logistic-container'];
/** These pass items on: what an inserter takes out of them is what arrives in them. */
const PASS = [...CHESTS, 'lab', 'ammo-turret'];
const LISTED = ['assembling-machine', 'furnace', 'lab', 'boiler', 'mining-drill', 'inserter', 'ammo-turret'];
const HAND_ONLY = 'no inserter puts it in, only hands bring it';

/** auto: what comes out of the source arrives there without hands. items: what that is (empty: cannot be told, anything may be). */
type Source = { auto: boolean; items: string[]; why?: string };
const at = (p: { x: number; y: number }) => `${p.x},${p.y}`;
const union = (a: Source[]) => (a.some((s) => !s.items.length) ? [] : [...new Set(a.flatMap((s) => s.items))]);

export function assess(r: HandRead): MachineState[] {
  const byId = new Map(r.parts.map((p) => [p.id, p]));
  const into = new Map<number, Part[]>(); // part id to the inserters and drills that put into it
  for (const p of r.parts) {
    if ((p.type === 'inserter' || p.type === 'mining-drill') && p.drop !== undefined && p.drop !== BEYOND) into.set(p.drop, [...(into.get(p.drop) ?? []), p]);
  }

  /** What one inserter or drill delivers. */
  const delivers = (f: Part, seen: Set<number>): Source => (f.type === 'mining-drill' ? { auto: true, items: f.makes ?? [] } : taken(f, seen));
  /** What an inserter takes from. */
  function taken(ins: Part, seen: Set<number>): Source {
    if (ins.pick === BEYOND) return { auto: false, items: [], why: `the inserter at ${at(ins)} takes from outside the area looked at (look with a larger radius)` };
    const s = ins.pick === undefined ? undefined : byId.get(ins.pick);
    if (!s) return { auto: false, items: [], why: `the inserter at ${at(ins)} takes from an empty tile` };
    if (BELTS.includes(s.type)) return belt(s, seen);
    if (PASS.includes(s.type)) return chest(s, seen);
    return { auto: true, items: s.makes ?? [] }; // a machine or drill: its output
  }
  function chest(c: Part, seen: Set<number>): Source {
    const hand = `the ${CHESTS.includes(c.type) ? 'chest' : c.name} at ${at(c)} that only hands fill`;
    if (seen.has(c.id)) return { auto: false, items: [], why: hand };
    seen.add(c.id);
    const feeds = (into.get(c.id) ?? []).map((f) => delivers(f, seen));
    seen.delete(c.id);
    const auto = feeds.filter((s) => s.auto);
    if (auto.length) return { auto: true, items: union(auto) };
    return { auto: false, items: c.holds ?? [], why: feeds[0]?.why ?? hand };
  }
  function belt(start: Part, seen: Set<number>): Source {
    if (seen.has(start.id)) return { auto: false, items: [], why: `the belt at ${at(start)} that only feeds itself` };
    const line: Part[] = [], done = new Set<number>(), todo = [start];
    while (todo.length) {
      const b = todo.pop()!;
      if (done.has(b.id)) continue;
      done.add(b.id);
      line.push(b);
      for (const i of b.inputs ?? []) { const n = byId.get(i); if (n) todo.push(n); }
    }
    for (const b of line) seen.add(b.id);
    const feeds = line.flatMap((b) => into.get(b.id) ?? []).map((f) => delivers(f, seen));
    for (const b of line) seen.delete(b.id);
    const holds = [...new Set(line.flatMap((b) => b.holds ?? []))];
    const auto = feeds.filter((s) => s.auto);
    if (auto.length) {
      const items = union(auto);
      return { auto: true, items: items.length ? [...new Set([...items, ...holds])] : [] };
    }
    if (line.some((b) => b.more)) return { auto: false, items: holds, why: `the belt at ${at(start)} runs out of the area looked at (look with a larger radius)` };
    return { auto: false, items: holds, why: feeds[0]?.why ?? `the belt at ${at(start)} that nothing feeds${holds.length ? '' : ' (belt empty)'}` };
  }

  const out: MachineState[] = [];
  for (const m of r.parts) {
    if (!LISTED.includes(m.type) || (m.type === 'inserter' && !m.burner)) continue;
    if (m.type === 'assembling-machine' && !m.needs && !m.makes) continue; // no recipe set
    const feeds = (into.get(m.id) ?? []).map((f) => delivers(f, new Set([m.id])));
    const missing: string[] = [];
    let inputs = 0;
    /** One input: it arrives when a feed that runs by itself can carry it (any item of `wanted`). */
    const need = (label: string, wanted: (item: string) => boolean, also: Source[] = []) => {
      inputs++;
      const all = [...feeds, ...also];
      if (all.some((s) => s.auto && (!s.items.length || s.items.some(wanted)))) return;
      const manual = all.find((s) => !s.auto);
      missing.push(`${label}: ${!all.length ? HAND_ONLY : manual ? `comes from ${manual.why}` : 'nothing that arrives by itself carries it'}`);
    };
    // A burner inserter that carries fuel takes its own from what it moves.
    const self = m.type === 'inserter' ? [taken(m, new Set([m.id]))] : [];
    if (m.burner) need('fuel', (i) => r.fuels.includes(i), self);
    if (m.type === 'assembling-machine' || m.type === 'furnace') {
      for (const n of m.needs ?? []) need(n, (i) => i === n);
      if (m.type === 'furnace' && !m.needs) need('ore', (i) => !r.fuels.includes(i));
    }
    if (m.type === 'lab') {
      if (r.packs.length) for (const n of r.packs) need(n, (i) => i === n);
      else need('science packs', (i) => i.endsWith('-science-pack'));
    }
    if (m.type === 'ammo-turret') need('ammunition', (i) => r.ammo.includes(i));
    let output: string | undefined;
    if ((m.type === 'assembling-machine' || m.type === 'furnace') && m.makes && !r.parts.some((p) => p.type === 'inserter' && p.pick === m.id)) {
      output = `output (${m.makes.join(', ')}): nothing takes it away`;
    }
    if (m.type === 'mining-drill' && m.drop === undefined) output = 'output: drops on the ground, nothing takes it away';
    out.push({ name: m.name, x: m.x, y: m.y, ...(m.status ? { status: m.status } : {}), makes: m.makes ?? [], inputs, missing, ...(output ? { output } : {}) });
  }
  return out;
}

/** Statuses that mean the machine stands still now for want of something or for a full output. */
const STANDING = new Set(['no_fuel', 'no_ingredients', 'item_ingredient_shortage', 'no_ammo', 'missing_science_packs', 'full_output', 'full_burnt_result_output', 'waiting_for_space_in_destination']);
const MAX_ROWS = 12;
const MAX_PLACES = 5;

/** The answer: one total and grouped rows, worst first by how many stand still now, then by how many there are. */
export function report(machines: MachineState[]): { total: string; rows: string[] } {
  const counted = machines.filter((m) => m.inputs > 0);
  const byItself = counted.filter((m) => !m.missing.length).length;
  const groups = new Map<string, { name: string; why: string; all: MachineState[]; standing: MachineState[] }>();
  for (const m of machines) {
    const why = [...m.missing, ...(m.output ? [m.output] : [])].join('; ');
    if (!why) continue;
    const key = `${m.name}|${why}`;
    const g = groups.get(key) ?? { name: m.name, why, all: [], standing: [] };
    groups.set(key, g);
    g.all.push(m);
    if (m.status && STANDING.has(m.status)) g.standing.push(m);
  }
  const sorted = [...groups.values()].sort((a, b) => b.standing.length - a.standing.length || b.all.length - a.all.length);
  const rows = sorted.slice(0, MAX_ROWS).map((g) => {
    const places = [...g.standing, ...g.all.filter((m) => !g.standing.includes(m))].slice(0, MAX_PLACES).map(at).join(' ');
    const stand = g.standing.length ? `, ${g.standing.length} standing now (${[...new Set(g.standing.map((m) => m.status))].join(', ')})` : '';
    return `${g.all.length} ${g.name} at ${places}${g.all.length > MAX_PLACES ? ' ...' : ''}${stand}. ${g.why}`;
  });
  if (sorted.length > MAX_ROWS) rows.push(`${sorted.length - MAX_ROWS} more groups: look with a smaller radius`);
  return { total: `${byItself} of ${counted.length} machines run by themselves`, rows };
}
