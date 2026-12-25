// The part of fix_power for the steam plant (plain code, no model): why a boiler, steam engine or offshore pump does not run, and the repair.
// The map is opened over the plant, the boilers, pipes and engines on it are read (plant.ts), a boiler that stands the wrong way round is
// turned with R, an empty one gets fuel from the bag unless an inserter with power feeds it from a belt. A gap in the pipe or a missing pump is named with its tile, not mended.
// Steam may come by pipe from a heat exchanger or a chemical plant as well: the steam pipe of an engine is followed to what makes the steam.
import type { Player } from '../player.ts';
import { CHARTED, query, type Box, type Hovered, type Pos } from '../senses.ts';
import { Cancelled, rest } from '../cancel.ts';
import { beltFeeds, boilersOf, enginesOf, facing, faultOf, noFuel, readPlant, turnedRound, wrongWay, type Boiler, type Plant } from '../plant.ts';

export type PlantHands = Pick<Player, 'self' | 'rotateEntity' | 'insertInto' | 'bridge' | 'name'>;
/** What the running fix_power call lends. left: the time left, throws when it is over or the call is stopped. */
export type PlantCall = {
  h: PlantHands; map: (area: Box) => Promise<{ rect: Box } | { why: string }>; left: () => number; because: (cause: string) => void; did: string[];
  look: (e: { name: string; position: Pos }) => Promise<{ v: Hovered } | { why: string }>; now: () => number; signal?: AbortSignal;
  /** Offshore pumps the agent remembers. */ pumps: Pos[];
  /** Default the read of the map; tests pass their own. */ read?: (rect: Box) => Promise<Plant>;
  /** Default the read of one steam pipe on the map; tests pass their own. */ steam?: (rect: Box, engine: Pos) => Promise<SteamNet>;
  /** Between two looks at a starved steam pipe. */ gapMs?: number;
};

/** What makes steam into a pipe: a boiler or heat exchanger, or a machine with such a recipe (needs: what that recipe takes). */
export type Source = Pos & { name: string; type: string; recipe?: string; needs?: { name: string; fluid?: boolean }[] };
/** The engines on one steam pipe with the steam in them, and what makes it. leaves: the pipe goes on beyond the map shown. */
export type SteamNet = { engines: (Pos & { name: string; steam: number })[]; sources: Source[]; leaves?: boolean };

export const STEAM_PIPE = `local P = game.get_player(A.player)
${CHARTED}local S, bx = P.surface, A.box
local out = {engines = {}, sources = {}}
local function inside(p) return p.x >= bx.left_top.x and p.x <= bx.right_bottom.x and p.y >= bx.left_top.y and p.y <= bx.right_bottom.y end
local start = S.find_entities_filtered{position = A.at, type = 'generator', force = P.force, limit = 1}[1]
if not (start and inside(start.position) and shown(start)) then return helpers.table_to_json(out) end
local q, h, seen, listed = {{start, 1}}, 1, {[start.unit_number .. ':1'] = true}, {}
while q[h] do
  if h > A.max then out.leaves = true break end
  local e, k = q[h][1], q[h][2]
  h = h + 1
  if not listed[e.unit_number] then
    local p, t = e.position, e.type
    if t == 'generator' then
      listed[e.unit_number] = true
      local f = e.get_fluid(1)
      out.engines[#out.engines + 1] = {name = e.name, x = p.x, y = p.y, steam = f and f.amount or 0}
    elseif t == 'boiler' and k == 2 then
      listed[e.unit_number] = true
      out.sources[#out.sources + 1] = {name = e.name, type = t, x = p.x, y = p.y}
    elseif t == 'assembling-machine' or t == 'furnace' then
      local r = e.get_recipe()
      local makes = false
      for _, o in ipairs(r and r.products or {}) do if o.name == 'steam' then makes = true end end
      if makes then
        listed[e.unit_number] = true
        local needs = {}
        for _, i in ipairs(r.ingredients) do needs[#needs + 1] = {name = i.name, fluid = i.type == 'fluid' or nil} end
        out.sources[#out.sources + 1] = {name = e.name, type = t, x = p.x, y = p.y, recipe = r.name, needs = needs}
      end
    end
  end
  for _, c in ipairs(e.get_fluid_box_pipe_connections(k) or {}) do
    local t = c.target
    if t then
      if shown(t) and inside(t.position) then
        local n = t.unit_number .. ':' .. c.target_fluidbox_index
        if not seen[n] then seen[n] = true q[#q + 1] = {t, c.target_fluidbox_index} end
      else out.leaves = true end
    end
  end
end
return helpers.table_to_json(out)`;

const MAX_PIPE = 1500, MAX_SOURCES = 8, PIPE_READS = 2, PIPE_GAP_MS = 3000;

/** The steam pipe of the engine at this place, as far as the map shown goes. */
export async function readSteam(h: Pick<Player, 'bridge' | 'name'>, box: Box, engine: Pos): Promise<SteamNet> {
  const r = await query(h.bridge, STEAM_PIPE, { player: h.name, box, at: engine, max: MAX_PIPE });
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : []);
  return { engines: list(r.engines), sources: list<Source>(r.sources).map((s) => ({ ...s, needs: list(s.needs) })), ...(r.leaves ? { leaves: true } : {}) };
}

/** Why a source gives no steam, from its hover panel; undefined when the panel shows no reason. */
function lackOf(s: Source, v: Hovered): string | undefined {
  const status = v.status ?? '', needs = s.needs ?? [], of = (l: typeof needs) => l.map((n) => n.name).join(' and ');
  if (/^(no_power|not_plugged_in_electric_network)$/.test(status)) return 'has no power';
  if (status === 'low_power') return 'has too little power';
  if (status === 'no_fuel') return 'has no fuel';
  if (status === 'low_temperature') return 'gets too little heat';
  if (s.type === 'boiler') return status === 'no_input_fluid' || status === 'fluid_ingredient_shortage' ? 'has no water' : undefined;
  if (status === 'no_input_fluid' || status === 'fluid_ingredient_shortage') return `has too little ${of(needs.filter((n) => n.fluid))}`;
  if (status === 'item_ingredient_shortage' || status === 'no_ingredients') {
    const gone = needs.filter((n) => !n.fluid && !v.contents?.some((i) => i.name === n.name));
    return `has too little ${of(gone.length ? gone : needs.filter((n) => status === 'no_ingredients' ? n.fluid : !n.fluid))}`;
  }
  return undefined;
}

export type SteamCall = Pick<PlantCall, 'h' | 'left' | 'because' | 'look' | 'signal' | 'map' | 'steam' | 'gapMs'>;

/**
 * Why a steam engine has no steam, told from its pipe: what makes the steam and why it gives none, or that it is too small (engines that
 * have steam at one look and none at the next). Only a pipe that leads to no source at all gets the advice to build one. sawDry: the
 * caller has seen the engine without steam. first: the pipe as the caller has just read it in rect; it counts as one of the two reads.
 * undefined: every engine on the pipe has steam at the last look and none ran dry between the looks.
 */
export async function steamTrouble(c: SteamCall, rect: Box, engine: Pos & { name: string }, sawDry: boolean, first?: SteamNet): Promise<{ reason: string } | undefined> {
  const who = `the ${engine.name} at ${at(engine)}`;
  const read = c.steam ?? ((r: Box, p: Pos) => readSteam(c.h, r, p));
  const unread = { reason: `the steam pipe of ${who} could not be read: call fix_power again, and place no boiler before that` };
  let box = rect, reads = first ? 1 : 0;
  /** One read of the pipe; undefined when it could not be read. Only the read's own error is caught: the time and a stop pass on. */
  const readPipe = async (): Promise<SteamNet | undefined> => {
    reads++;
    try { return await read(box, engine); }
    catch (e) { if (e instanceof Cancelled) throw e; return undefined; }
  };
  const fail = () => { c.because(`${who} has no steam`); return unread; };
  c.left();
  let net = first ?? await readPipe();
  if (net && !net.sources.length && net.leaves) {
    const g = await c.map({ left_top: { x: engine.x - HALVES[1]!, y: engine.y - HALVES[1]! }, right_bottom: { x: engine.x + HALVES[1]!, y: engine.y + HALVES[1]! } });
    if (!('why' in g)) { box = g.rect; net = await readPipe(); }
  }
  if (!net?.engines.length) return fail();
  if (!sawDry && net.engines.every((e) => e.steam > 0)) return undefined;
  const looks: SteamNet[] = [net];
  while (reads < PIPE_READS) {
    await rest(Math.min(c.gapMs ?? PIPE_GAP_MS, c.left()), c.signal);
    const next = await readPipe();
    if (!next) return fail();
    looks.push(next);
  }
  const key = (e: Pos) => `${e.x},${e.y}`, wet = new Set<string>();
  let flaps = false; // wet and then dry on the same engine; dry and then wet is a plant that warms up
  for (const e of looks.flatMap((l) => l.engines)) {
    if (e.steam > 0) wet.add(key(e));
    else flaps ||= wet.has(key(e));
  }
  if (!flaps && looks.at(-1)!.engines.every((e) => e.steam > 0)) return undefined;
  const small = flaps ? 'the source of the steam is too small (engines on the pipe have steam at one look and none at the next)' : '';

  if (!net.sources.length) {
    if (net.leaves) { c.because(`${who} has no steam${small && `: ${small}`}`); return { reason: 'its pipe goes on beyond the map looked at: follow it with look_map to what makes the steam, do not place a boiler' }; }
    if (wet.size) { c.because(`${who} has no steam${small && `: ${small}`}`); return { reason: 'other engines on its pipe have steam, so something makes it: follow the pipe with look_map and add to that, do not place a boiler' }; }
    const me = await c.h.self();
    c.because(`${who} gets no steam and no boiler stands beside it: its pipe leads to nothing that makes steam`);
    return { reason: me.aboard || /^(vulcanus$|platform-)/.test(me.surface ?? '')
      ? me.surface === 'vulcanus' && !me.aboard
        ? 'there is no water here, so place no boiler: join a chemical plant with the recipe acid-neutralisation (sulfuric-acid and calcite give steam) to the pipe of the engine'
        : 'place no boiler on a platform: join a heat exchanger to the pipe of the engine, or use solar panels'
      : 'place a boiler with its steam side at an end of the engine, or call setup_power' };
  }
  let named: { s: Source; lack?: string; unseen?: string } | undefined;
  for (const s of net.sources.slice(0, MAX_SOURCES)) {
    c.left();
    const v = await c.look({ name: s.name, position: { x: s.x, y: s.y } });
    const next = 'why' in v ? { s, unseen: v.why } : { s, ...(lackOf(s, v.v) ? { lack: lackOf(s, v.v)! } : {}) };
    if (!named || ('lack' in next && !named.lack)) named = next;
    if (named.lack) break;
  }
  const { s, lack, unseen } = named!;
  const source = `the ${s.name} at ${at(s)}${s.recipe ? ` (recipe ${s.recipe})` : ''} that makes its steam`;
  const why = lack ? `${source} ${lack}` : unseen ? `${source} could not be looked at: ${unseen}` : `${source} shows no fault`;
  c.because(`${who} has no steam: ${small ? `${small}; ` : ''}${why}`);
  if (lack) return { reason: `${small ? `${small}: ` : ''}${why}. Supply that; no boiler is needed` };
  if (flaps || wet.size) return { reason: `${small || 'the source of the steam is too small'}: add to ${source}, or take load off` };
  return { reason: `${why}: look again in half a minute, no boiler is needed` };
}

export type PlantResult = ({ ok: true } | { ok: false; reason: string; missing?: Record<string, number> }) & { /** Other boilers near that do not run, and why. */ also?: string[] };

/** Half sides of the map around the machine; the second when the water comes from farther off. */
const HALVES = [40, 110];
/** Boilers this near (tiles) belong to the plant looked after. */
export const PLANT_TILES = 32;
const MAX_TURNED = 12, MAX_ROUNDS = 6, MAX_ALSO = 6;
/** Water runs through a row, steam comes after the fuel. */
const WATER_MS = 10_000, STEAM_MS = 25_000, BELT_MS = 15_000, STEP_MS = 700, SETTLE_MS = 300;

const r1 = (n: number) => Math.round(n * 10) / 10;
const at = (p: Pos) => `${r1(p.x)}, ${r1(p.y)}`;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const spot = (b: Boiler) => ({ name: b.name, position: { x: b.x, y: b.y } });

/** Fuel a boiler takes, what the bag gives first, and how much of it at most. */
const FUEL: [item: string, most: number][] = [['coal', 20], ['solid-fuel', 20], ['wood', 40], ['rocket-fuel', 5]];
/** What the bag holds of the first fuel in it. */
export async function fuelInBag(h: Pick<Player, 'self'>): Promise<{ item: string; count: number } | undefined> {
  const bag = (await h.self()).inventory;
  for (const [item, most] of FUEL) { const n = bag.reduce((a, i) => a + (i.name === item ? i.count : 0), 0); if (n) return { item, count: Math.min(n, most) }; }
  return undefined;
}

/**
 * Turns the boilers near that surely stand the wrong way round, one after the other: water has to reach one before the next is sure, so the
 * plant is read again after each. One that cannot be turned (a teammate's claim, no way there) is passed over and
 * named in left; passed keeps them, so that they are not tried again in this call.
 */
export async function turnWrong(c: Pick<PlantCall, 'h' | 'left' | 'because' | 'did' | 'look' | 'signal'>, p: Plant, near: Pos, passed: Map<string, string>, again: () => Promise<Plant>): Promise<{ turned: Boiler[]; plant: Plant }> {
  const turned: Boiler[] = [];
  for (let n = 0; n < MAX_TURNED; n++) {
    const [b] = p.boilers.filter((x) => dist(x, near) <= PLANT_TILES && !passed.has(at(x)) && !turned.some((o) => at(o) === at(x)) && wrongWay(x, p)).sort((x, y) => dist(x, near) - dist(y, near));
    if (!b) break;
    const why = wrongWay(b, p);
    c.because(`${why}: no water and no steam passes`);
    c.left();
    const to = turnedRound(b.direction), s = await c.look(spot(b)), r = 'why' in s ? { ok: false as const, reason: s.why } : await c.h.rotateEntity(spot(b), to);
    if (!r.ok) { c.left(); passed.set(at(b), `could not turn the ${b.name} at ${at(b)} to ${to}: ${r.reason}`); continue; }
    c.did.push(`turned the ${b.name} at ${at(b)} from ${facing(b.direction)} to ${to}`);
    turned.push(b);
    await rest(SETTLE_MS, c.signal);
    p = await again();
  }
  return { turned, plant: p };
}

export async function fixPlant(c: PlantCall, m: { name: string; type: string; position: Pos }): Promise<PlantResult> {
  const who = `the ${m.name} at ${at(m.position)}`;
  const read = c.read ?? ((rect: Box) => readPlant(c.h.bridge, c.h.name, rect));
  const is = (o: Pos & { name: string }) => o.name === m.name && dist(o, m.position) < 0.5;
  /** The boilers this call is about: the one asked for, those of the engine, those on the line of the pump (else the nearest). */
  const mine = (p: Plant): Boiler[] => {
    if (m.type === 'boiler') return p.boilers.filter(is);
    if (m.type === 'generator') { const e = p.engines.find(is); return e ? boilersOf(e, p) : []; }
    const pump = p.pumps.find(is), on = p.boilers.filter((b) => b.run === pump?.run);
    return on.length ? on : [...p.boilers].sort((a, b) => dist(a, m.position) - dist(b, m.position)).slice(0, 1);
  };
  /** The wrong ones that could not be turned, and why. */
  const passed = new Map<string, string>(), turnedHere: Boiler[] = [];
  const also = (p: Plant): { also?: string[] } => {
    const own = mine(p), list = p.boilers.filter((b) => !own.includes(b) && dist(b, m.position) <= PLANT_TILES).flatMap((b) => passed.get(at(b)) ?? faultOf(b, p)?.why ?? []);
    return list.length ? { also: [...list.slice(0, MAX_ALSO), ...(list.length > MAX_ALSO ? [`and ${list.length - MAX_ALSO} more`] : [])] } : {};
  };

  let rect: Box | undefined, p: Plant | undefined;
  for (const half of HALVES) {
    c.left();
    const far = half === HALVES[0] ? [] : c.pumps, xs = [m.position.x - half, m.position.x + half, ...far.map((q) => q.x)], ys = [m.position.y - half, m.position.y + half, ...far.map((q) => q.y)];
    const g = await c.map({ left_top: { x: Math.min(...xs), y: Math.min(...ys) }, right_bottom: { x: Math.max(...xs), y: Math.max(...ys) } });
    if ('why' in g) { if (rect) break; return { ok: false, reason: `could not look at the map: ${g.why}` }; }
    rect = g.rect;
    p = await read(rect);
    const now = p, dry = mine(now).filter((b) => faultOf(b, now)?.kind === 'water');
    if (!dry.length || dry.every((b) => { const run = now.runs.find((r) => r.id === b.run); return run?.pumps && !run.leaves; })) break;
    if (now.pumps.length && !dry.some((b) => now.runs.find((r) => r.id === b.run)?.leaves)) break; // the break is in sight
  }
  const again = async () => (p = await read(rect!));
  /** Reads until this holds or the time is over. */
  const until = async (ms: number, held: (p: Plant) => boolean) => {
    for (const end = c.now() + ms; !held(p!) && c.now() < end; await again()) await rest(Math.min(STEP_MS, c.left()), c.signal);
    return held(p!);
  };

  let changed = false, starved = false; // an engine seen without steam before anything was done
  const tried = new Set<string>(); // boilers fuelled by this call, once each
  for (let round = 0; round < MAX_ROUNDS; round++) {
    c.left();
    const t = await turnWrong(c, p!, m.position, passed, again);
    turnedHere.push(...t.turned);
    if (t.turned.length) { changed = true; continue; }
    const own = mine(p!);
    starved ||= !changed && m.type === 'generator' && p!.engines.some((e) => is(e) && !(e.steam > 0));
    if (!own.length && m.type === 'generator') { // no boiler beside it: the steam may come by pipe
      const t = await steamTrouble(c, rect!, { ...m.position, name: m.name }, starved);
      if (t) return { ok: false, ...t, ...also(p!) };
      c.because(`nothing is wrong: ${who} has steam`);
      return { ok: true, ...also(p!) };
    }
    if (!own.length) {
      c.because(m.type === 'boiler' ? `${who} is not on the map shown` : `no boiler is on the map round ${who}`);
      return { ok: false, reason: 'look at the place with look_map', ...also(p!) };
    }
    if (changed) await until(WATER_MS, (q) => mine(q).every((b) => b.water > 0));
    const stuck = mine(p!).find((b) => passed.has(at(b)));
    if (stuck) return { ok: false, reason: passed.get(at(stuck))!, ...also(p!) };
    // fuel first, whatever else is wrong: those asked about and those just turned, not what an inserter with power feeds from a belt
    const cares = (q: Plant) => { const own = mine(q); return [...own, ...q.boilers.filter((b) => !own.includes(b) && turnedHere.some((o) => dist(o, b) < 0.5))]; };
    let fed = false, lack: { reason: string; missing?: Record<string, number> } | undefined;
    for (const b of cares(p!).filter((b) => b.fuel === 0 && !beltFeeds(b) && !tried.has(at(b)))) {
      tried.add(at(b));
      const asked = mine(p!).includes(b);
      if (asked) c.because(noFuel(b).why);
      const fuel = await fuelInBag(c.h);
      if (!fuel) { if (asked) lack = { reason: 'you carry no coal or other fuel (solid-fuel, wood): get some, then call fix_power again', missing: { coal: 20 } }; continue; }
      const s = await c.look(spot(b));
      c.left();
      const r = 'why' in s ? { ok: false as const, reason: s.why } : await c.h.insertInto(spot(b), fuel.item, fuel.count);
      if (!r.ok) { if (asked) lack = { reason: `could not put ${fuel.item} in the boiler at ${at(b)}: ${r.reason}` }; continue; }
      c.did.push(`put ${r.moved} ${fuel.item} in the boiler at ${at(b)}`);
      fed = changed = true;
    }
    if (fed) await again();
    const faults = mine(p!).flatMap((b) => faultOf(b, p!) ?? []);
    const hard = faults.find((f) => f.kind === 'water' || f.kind === 'engine');
    if (hard) { c.because(hard.why); return { ok: false, reason: hard.next, ...also(p!) }; }
    if (lack) return { ok: false, ...lack, ...also(p!) };
    if (faults.some((f) => f.kind === 'fuel')) { // a belt brings it, perhaps in a moment
      if (!await until(BELT_MS, (q) => mine(q).every((b) => b.fuel !== 0))) {
        const f = noFuel(mine(p!).find((b) => b.fuel === 0)!);
        c.because(f.why);
        return { ok: false, reason: f.next, ...also(p!) };
      }
      changed = true;
    }
    const engines = (q: Plant) => (m.type === 'generator' ? q.engines.filter(is) : mine(q).flatMap((b) => enginesOf(b, q)));
    const steam = await until(changed ? STEAM_MS : STEP_MS, (q) => engines(q).every((e) => e.steam > 0));
    if (!steam) {
      const e = engines(p!).find((x) => !(x.steam > 0))!;
      const t = await steamTrouble(c, rect!, e, true);
      if (t && /too small/.test(t.reason)) return { ok: false, ...t, ...also(p!) };
      c.because(`the ${e.name} at ${at(e)} has no steam although its boiler has water and fuel`);
      return { ok: false, reason: 'the boiler still heats up: look again in half a minute', ...also(p!) };
    }
    if (!changed && starved) {
      const t = await steamTrouble(c, rect!, { ...m.position, name: m.name }, true);
      if (t) return { ok: false, ...t, ...also(p!) };
    }
    if (!changed) c.because(`nothing is wrong: ${m.type === 'boiler' ? `${who} has` : 'the boilers have'} water and fuel, and the steam engine has steam`);
    return { ok: true, ...also(p!) };
  }
  return { ok: false, reason: `${who} still does not run after ${MAX_ROUNDS} repairs`, ...also(p!) };
}
