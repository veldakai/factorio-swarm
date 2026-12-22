// By hand: which standing machines still depend on a player's hands. The sense reads, in one rectangle (what the map shows at that
// moment, charted chunks, own force), the machines, inserters, belts and chests and where each inserter and drill points: what a player
// learns by hovering or opening them. assess() (pure) says for every input of every machine whether it arrives by itself.
import type { Bridge } from './bridge.ts';
import { CHARTED, query, type Box } from './senses.ts';
import { SIDE_FEED, shutSaid, type SideFeed } from './build.ts';

export type Part = {
  id: number; name: string; type: string; x: number; y: number; status?: string;
  burner?: boolean;
  /** Items it puts out (recipe products, the ore a drill works). */
  makes?: string[];
  /** Ingredients, or for a lab the science packs of the current research. Fluids are left out. */
  needs?: string[];
  /** A drill that puts out a fluid (a pumpjack): nothing drops on the ground. */
  fluid?: boolean;
  /** Where an inserter takes from, and where an inserter or drill puts: a part id, BEYOND (outside the area), nothing for an empty tile. */
  pick?: number; drop?: number;
  /** Belt pieces that run into this one; more: one of them is outside the area. */
  inputs?: number[]; more?: boolean;
};
export const BEYOND = -1;
export type HandRead = { parts: Part[]; fuels: string[]; ammo: string[]; packs: string[]; cut?: boolean; /** Belts that meet an underground from the side, with what their lanes carry. */ sides?: SideFeed[] };

const MAX_PARTS = 6000;
const TYPES = "{'assembling-machine','lab','furnace','boiler','mining-drill','inserter','ammo-turret','container','logistic-container','transport-belt','underground-belt','splitter'}";

const HAND = `local P = game.get_player(A.player)
` + CHARTED + SIDE_FEED + `
local surf, f, box = P.surface, P.force, A.box
local TYPES = ${TYPES}
local parts, ids, ents, fuels, ammo, packs, cut = {}, {}, {}, {}, {}, {}, false
for _, e in ipairs(surf.find_entities_filtered{area = {{box.left_top.x, box.left_top.y}, {box.right_bottom.x, box.right_bottom.y}}, force = f, type = TYPES}) do
  local p = e.position
  if charted(p.x, p.y) then
    if #parts >= A.max then cut = true break end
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
local function keys(set) local o = {} for k in pairs(set) do o[#o + 1] = k end return #o > 0 and o or nil end
local function idOf(e) return e and (ids[e.unit_number] or -1) end
local function at(pos, self)
  for _, t in ipairs(surf.find_entities_filtered{position = pos, force = f, type = TYPES}) do if t ~= self then return t end end
end
local sides = {}
for _, e in ipairs(ents) do
  if e.type == 'transport-belt' or e.type == 'underground-belt' then sides[#sides + 1] = sideFeed(surf, e) end
end
local status = {}
for k, v in pairs(defines.entity_status) do status[v] = k end
local research = f.current_research
if research then for _, i in ipairs(research.research_unit_ingredients) do packs[#packs + 1] = i.name end end
for n, e in ipairs(ents) do
  local o, t = parts[n], e.type
  o.status = e.status and status[e.status] or nil
  if e.burner then o.burner = true end
  local makes, needs = {}, {}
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
  elseif t == 'mining-drill' then
    local m = e.mining_target
    if m then for _, i in ipairs(m.prototype.mineable_properties.products or {}) do
      if i.type == 'item' then makes[item(i.name)] = true elseif i.type == 'fluid' then o.fluid = true end
    end end
    local d = e.drop_target or (e.drop_position and at(e.drop_position, e))
    o.drop = idOf(d)
  elseif t == 'inserter' then
    o.pick = idOf(e.pickup_target or at(e.pickup_position, e))
    o.drop = idOf(e.drop_target or at(e.drop_position, e))
  elseif t == 'transport-belt' or t == 'underground-belt' or t == 'splitter' then
    local inputs = {}
    local function into(b) local id = idOf(b); if id == -1 then o.more = true elseif id then inputs[#inputs + 1] = id end end
    for _, b in ipairs(e.belt_neighbours.inputs) do into(b) end
    if t == 'underground-belt' and e.belt_to_ground_type == 'output' then into(e.underground_belt_neighbour) end
    if #inputs > 0 then o.inputs = inputs end
  end
  o.makes, o.needs = keys(makes), keys(needs)
end
return helpers.table_to_json({parts = parts, fuels = keys(fuels) or {}, ammo = keys(ammo) or {}, packs = packs, cut = cut, sides = sides})`;

/** The machines, inserters, belts and chests inside `box`. Call it with the map open on that box. */
export async function readByHand(b: Bridge, player: string, box: Box): Promise<HandRead> {
  const r = await query(b, HAND, { player, box, max: MAX_PARTS });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []); // an empty Lua table arrives as {}
  return { parts: list(r.parts), fuels: list(r.fuels), ammo: list(r.ammo), packs: list(r.packs), sides: list(r.sides), ...(r.cut ? { cut: true } : {}) };
}

// ---------- what arrives by itself ----------
// Nothing counts for lying on a belt or in a chest: an item arrives by itself only when a drill or a working machine puts it out and
// belts and inserters carry it there. A drill or machine works by itself only when each of its own inputs arrives that way. So all
// are first taken to work, and those that lack an input are struck out until nothing changes (two coal drills that fuel each other
// stay). Items only start at a drill or machine, so a ring of chests or belts carries nothing.

export type MachineState = {
  name: string; x: number; y: number; status?: string; makes: string[];
  /** How many inputs it needs (fuel, each ingredient or pack, ammunition). */
  inputs: number;
  /** One line per input that does not arrive by itself, without places. Empty: it runs by itself (as far as inputs go). */
  missing: string[];
  /** Where the missing links are. */
  breaks?: string[];
  /** Set when a missing input cannot be told from what was read. */
  unknown?: boolean;
  /** Set when it puts something out that nothing takes away, or mines nothing. */
  output?: string;
};

const BELTS = ['transport-belt', 'underground-belt', 'splitter'];
const CHESTS = ['container', 'logistic-container'];
/** These pass items on: what arrives in them is what an inserter can take out. */
const PASS = [...CHESTS, 'lab', 'ammo-turret'];
const LISTED = ['assembling-machine', 'furnace', 'lab', 'boiler', 'mining-drill', 'inserter', 'ammo-turret'];
const a = (name: string) => `${/^[aeiou]/.test(name) ? 'an' : 'a'} ${name}`;
const HAND_ONLY = 'no inserter puts it in, only hands bring it';
const NOTHING = 'nothing that arrives by itself carries it';

type Need = { label: string; wanted: (item: string) => boolean };
/** Why an input does not arrive. unknown: it may, from where the read does not reach. */
type End = { why: string; at?: Part; unknown?: boolean };
const at = (p: { x: number; y: number }) => `${p.x},${p.y}`;

export function assess(r: HandRead): MachineState[] {
  const byId = new Map(r.parts.map((p) => [p.id, p]));
  const into = new Map<number, Part[]>(); // part id to the inserters and drills that put into it
  const takers = new Map<number, { to: number; by?: number }[]>(); // where the items at a part go, and through which inserter
  const link = (from: number, to: number, by?: number) => takers.set(from, [...(takers.get(from) ?? []), { to, by }]);
  for (const p of r.parts) {
    for (const i of p.inputs ?? []) link(i, p.id);
    if ((p.type !== 'inserter' && p.type !== 'mining-drill') || p.drop === undefined || p.drop === BEYOND) continue;
    into.set(p.drop, [...(into.get(p.drop) ?? []), p]);
    if (p.type === 'mining-drill') link(p.id, p.drop);
    else if (p.pick !== undefined && p.pick !== BEYOND) link(p.pick, p.drop, p.id);
  }

  const needsOf = (m: Part): Need[] => {
    const item = (n: string): Need => ({ label: n, wanted: (i) => i === n });
    const out: Need[] = m.burner ? [{ label: 'fuel', wanted: (i) => r.fuels.includes(i) }] : [];
    if (m.type === 'assembling-machine' || m.type === 'furnace') {
      out.push(...(m.needs ?? []).map(item));
      if (m.type === 'furnace' && !m.needs) out.push({ label: 'ore', wanted: (i) => !r.fuels.includes(i) });
    }
    if (m.type === 'lab') out.push(...(r.packs.length ? r.packs.map(item) : [{ label: 'science packs', wanted: (i: string) => i.endsWith('-science-pack') }]));
    if (m.type === 'ammo-turret') out.push({ label: 'ammunition', wanted: (i) => r.ammo.includes(i) });
    return out;
  };

  const works = new Set(r.parts.map((p) => p.id)); // taken to work until an input is found wanting
  let arrived = new Map<number, Set<string>>();
  const offers = (p: Part): string[] => (BELTS.includes(p.type) || PASS.includes(p.type) ? [...(arrived.get(p.id) ?? [])] : works.has(p.id) ? (p.makes ?? []) : []);
  function flow(): void {
    arrived = new Map();
    const todo: [number, string][] = [];
    const send = (from: Part, item: string) => {
      for (const t of takers.get(from.id) ?? []) if (t.by === undefined || works.has(t.by)) todo.push([t.to, item]);
    };
    for (const p of r.parts) if (!BELTS.includes(p.type) && !PASS.includes(p.type)) for (const i of offers(p)) send(p, i);
    while (todo.length) {
      const [id, item] = todo.pop()!;
      const p = byId.get(id);
      if (!p) continue;
      const have = arrived.get(id) ?? new Set<string>();
      if (have.has(item)) continue;
      arrived.set(id, have.add(item));
      if (BELTS.includes(p.type) || PASS.includes(p.type)) send(p, item);
    }
  }
  /** A burner inserter that carries fuel takes its own from what it moves. */
  const reaches = (m: Part): string[] => {
    const source = m.type === 'inserter' && m.pick !== undefined ? byId.get(m.pick) : undefined;
    return [...(arrived.get(m.id) ?? []), ...(source ? offers(source) : [])];
  };
  const lacks = (m: Part): Need[] => {
    const have = reaches(m);
    return needsOf(m).filter((n) => !have.some(n.wanted));
  };
  for (let changed = true; changed;) {
    flow();
    changed = false;
    for (const p of r.parts) if (works.has(p.id) && lacks(p).length) { works.delete(p.id); changed = true; }
  }

  /** Walks back from what feeds a machine to the nearest broken link for this input. An unread source wins: it may supply it. */
  function broken(m: Part, need: Need): End {
    const feeds = [...(into.get(m.id) ?? []), ...(m.type === 'inserter' ? [m] : [])];
    if (!feeds.length) return { why: HAND_ONLY };
    const ends: End[] = [];
    const seen = new Set<number>([m.id]);
    const queue: { p: Part; feeder: boolean }[] = feeds.map((p) => ({ p, feeder: true }));
    const could = (p: Part) => !p.makes || p.makes.some(need.wanted);
    for (let n = 0; n < queue.length; n++) { // each part is queued once as a source and once as a feeder
      const { p, feeder } = queue[n];
      if (feeder && p.type === 'inserter') {
        if (p !== m && !works.has(p.id)) ends.push({ why: `${a(p.name)} that does not get fuel by itself`, at: p });
        if (p.pick === BEYOND) ends.push({ why: 'an inserter takes from outside the area looked at (look with a larger radius)', at: p, unknown: true });
        const s = p.pick === undefined || p.pick === BEYOND ? undefined : byId.get(p.pick);
        if (!s) { if (p.pick !== BEYOND) ends.push({ why: 'an inserter that takes from an empty tile', at: p }); continue; }
        if (!seen.has(s.id)) { seen.add(s.id); queue.push({ p: s, feeder: false }); }
      } else if (BELTS.includes(p.type) || PASS.includes(p.type)) {
        const line = [p];
        for (let k = 0; k < line.length; k++) {
          for (const i of line[k].inputs ?? []) { const up = byId.get(i); if (up && !seen.has(i)) { seen.add(i); line.push(up); } }
        }
        const out = line.find((b) => b.more);
        if (out) ends.push({ why: 'a belt runs in from outside the area looked at (look with a larger radius)', at: out, unknown: true });
        const from = line.flatMap((b) => into.get(b.id) ?? []);
        if (!from.length && !out) {
          ends.push({ why: BELTS.includes(p.type) ? 'a belt that nothing feeds' : `${a(CHESTS.includes(p.type) ? 'chest' : p.name)} that only hands fill`, at: line[line.length - 1] });
        }
        queue.push(...from.map((f) => ({ p: f, feeder: true })));
      } else if (p.type === 'mining-drill') {
        if (!p.makes) ends.push({ why: 'a drill that mines nothing', at: p });
        else if (could(p) && !works.has(p.id)) ends.push({ why: `${a(p.name)} that does not get fuel by itself`, at: p });
      } else if (!p.makes) {
        if (p.type === 'furnace') ends.push({ why: `what ${a(p.name)} makes cannot be told before it has smelted`, at: p, unknown: true });
        else ends.push({ why: `${a(p.name)} that makes no item`, at: p });
      } else if (could(p) && !works.has(p.id)) {
        ends.push({ why: `${a(p.name)} that does not get ${lacks(p)[0].label} by itself`, at: p });
      }
    }
    return ends.find((e) => e.unknown) ?? ends[0] ?? { why: NOTHING };
  }

  const out: MachineState[] = [];
  for (const m of r.parts) {
    if (!LISTED.includes(m.type) || (m.type === 'inserter' && !m.burner)) continue;
    if (m.type === 'assembling-machine' && !m.needs && !m.makes) continue; // no recipe set
    const missing: string[] = [], breaks: string[] = [];
    let unknown = false;
    for (const need of lacks(m)) {
      const e = broken(m, need);
      const lead = e.unknown ? 'unknown, ' : e.why === HAND_ONLY || e.why === NOTHING ? '' : 'comes from ';
      missing.push(`${need.label}: ${lead}${e.why}`);
      if (e.at && !breaks.includes(at(e.at))) breaks.push(at(e.at));
      unknown ||= e.unknown === true;
    }
    let output: string | undefined;
    if ((m.type === 'assembling-machine' || m.type === 'furnace') && m.makes && !r.parts.some((p) => p.type === 'inserter' && p.pick === m.id)) {
      output = `output (${m.makes.join(', ')}): nothing takes it away`;
    }
    if (m.type === 'mining-drill' && m.status === 'no_minable_resources') output = 'mines nothing: no ore left under it';
    else if (m.type === 'mining-drill' && m.drop === undefined && m.makes && !m.fluid) output = 'output: drops on the ground, nothing takes it away';
    out.push({ name: m.name, x: m.x, y: m.y, ...(m.status ? { status: m.status } : {}), makes: m.makes ?? [], inputs: needsOf(m).length, missing,
      ...(breaks.length ? { breaks } : {}), ...(unknown ? { unknown } : {}), ...(output ? { output } : {}) });
  }
  return out;
}

/** Statuses that mean the machine stands still now for want of something or for a full output. */
const STANDING = new Set(['no_fuel', 'no_ingredients', 'item_ingredient_shortage', 'no_ammo', 'missing_science_packs', 'full_output', 'full_burnt_result_output', 'waiting_for_space_in_destination', 'no_minable_resources']);
const MAX_ROWS = 12;
const MAX_PLACES = 3;

/** The answer: one total and grouped rows, worst first by how many stand still now, then by how many there are. */
export function report(machines: MachineState[], cut = false, /** HandRead.sides: said first, they starve whole lines. */ sides?: SideFeed[]): { total: string; rows: string[] } {
  const counted = machines.filter((m) => m.inputs > 0);
  const byItself = counted.filter((m) => !m.missing.length).length;
  const unknown = counted.filter((m) => m.unknown).length;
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
  const some = (all: string[]) => all.slice(0, MAX_PLACES).join(' ') + (all.length > MAX_PLACES ? ' and more' : '');
  const sorted = [...groups.values()].sort((a, b) => b.standing.length - a.standing.length || b.all.length - a.all.length);
  const rows = sorted.slice(0, MAX_ROWS).map((g) => {
    const places = some([...g.standing, ...g.all.filter((m) => !g.standing.includes(m))].map(at));
    const stand = g.standing.length ? `, ${g.standing.length} standing now (${[...new Set(g.standing.map((m) => m.status))].join(', ')})` : '';
    const links = [...new Set(g.all.flatMap((m) => m.breaks ?? []))];
    return `${g.all.length} ${g.name} at ${places}${stand}. ${g.why}${links.length ? `. Broken at ${some(links)}` : ''}`;
  });
  if (sorted.length > MAX_ROWS) rows.push(`${sorted.length - MAX_ROWS} more groups: look with a smaller radius`);
  const total = `${byItself} of ${counted.length} machines run by themselves${unknown ? `, ${unknown} cannot be told` : ''}` +
    (cut ? `; only ${MAX_PARTS} machines and belts were read, the rest of the area was not: look with a smaller radius` : '');
  return { total, rows: [...shutSaid(sides).slice(0, MAX_PLACES), ...rows] };
}
