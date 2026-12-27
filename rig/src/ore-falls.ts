// A raw good that runs dry, noticed from afar: the graph of the production window (P) says that far less of it is dug than in the hour before,
// though it was used, and a look at the map says how the drills or pumpjacks stand that dig it. Read only. The duty is agent/src/fall-duty.ts.
import { clusters, dugAt, EMPTY, FIELD_GAP, LINES, MANY, noteDug } from './dry-drills.ts';
import type { Looks } from './looks.ts';
import type { Memory } from './memory.ts';
import type { Player } from './player.ts';
import type { Flow, Flows } from './production.ts';
import { CHARTED, query, type Box, type Pos } from './senses.ts';
import { clipBox } from './shore.ts';

/** What the team digs and pumps. */
export const GOODS = { items: ['coal', 'stone', 'iron-ore', 'copper-ore', 'calcite', 'tungsten-ore'], fluids: ['crude-oil', 'sulfuric-acid'] };
/** The rate now: the mean of the last minutes, steadier than the last one alone. The coal on Vulcanus of 2026-12-25 stood at a third for 3 minutes: 5 would not have shown it. */
export const NOW_MINUTES = 3;
/** Under this share of the mean of the hour it is a fall. */
export const FALL_BELOW = 0.5;
/** It was dug for so many minutes before the fall: a new mine, or one that ran for a moment, has no rate to fall from. */
export const STEADY_MINUTES = 15;
/** Less than this a minute before the fall is hand work or a trickle. */
export const LEAST = 10;
/** Goods that fell within so many minutes of each other fell at once. */
export const AT_ONCE_MINUTES = 2;

const mean = (l: number[]) => (l.length ? l.reduce((n, v) => n + v, 0) / l.length : 0);
/** For how many minutes, the newest first, it was under the line. */
const under = (l: number[], line: number) => { const i = l.findIndex((v) => v >= line); return i < 0 ? l.length : i; };

/** now, before: a minute. minutes: how long ago it fell; usedMinutes: how long ago its use fell, 0 when it did not. rising: the last minute is no fall any more. */
export type Fall = { good: string; now: number; before: number; minutes: number; usedMinutes: number; rising?: true };

/** Whether it was dug and used all along, up to some minutes ago. */
function steady(f: Flow, ago: number, line: number): boolean {
  const made = f.made.slice(ago), used = f.used.slice(ago), dug = made.filter((v) => v >= line && v > 0).length;
  // used in half of those minutes at least, and a tenth of what was dug: what goes into chests or is needed now and then stands full by itself
  return dug >= STEADY_MINUTES && mean(made.slice(0, dug)) >= LEAST && used.slice(0, dug).filter((v) => v > 0).length >= dug / 2 && mean(used) >= mean(made) / 10;
}

/** The fall of a good, by its graph of the last hour in minutes. */
export function fallOf(good: string, f: Flow): Fall | undefined {
  const line = mean(f.made) * FALL_BELOW, now = mean(f.made.slice(0, NOW_MINUTES));
  if (now >= line) return undefined;
  const rising = f.made.findIndex((v) => v < line), minutes = rising + under(f.made.slice(rising), line);
  if (!steady(f, minutes, line)) return undefined;
  const dug = f.made.slice(minutes).filter((v) => v >= line);
  return { good, now: Math.round(now), before: Math.round(mean(dug)), minutes, usedMinutes: under(f.used, mean(f.used) * FALL_BELOW), ...(rising > 0 ? { rising: true as const } : {}) };
}

/** The falls, the oldest first. together: every good that was dug steadily fell, two or more, and at one time: that is no matter of one field. */
export function fallsOf(graph: Flows): { falls: Fall[]; together: boolean } {
  const falls = Object.entries(graph).flatMap(([good, f]) => fallOf(good, f) ?? []).sort((a, b) => b.minutes - a.minutes);
  const goesOn = Object.entries(graph).some(([good, f]) => !falls.some((x) => x.good === good) && steady(f, 0, mean(f.made) * FALL_BELOW));
  return { falls, together: falls.length > 1 && !goesOn && falls[0]!.minutes - falls.at(-1)!.minutes <= AT_ONCE_MINUTES };
}

/** The mean of the last minutes. */
export const rateNow = (f: Flow | undefined): number => (f ? mean(f.made.slice(0, NOW_MINUTES)) : 0);

/** A drill, pumpjack or pump. ore: whether the map shows the good, or only another ore, under it. status: only in sight. */
export type Digger = { name: string; x: number; y: number; ore?: 'good' | 'other'; status?: string };

/** Lua: oresUnder(e), the ores a drill has under it. In sight those that are there; under the fog those whose colour the map shows there, as it was when
 *  the map last changed (every second tile of ore is coloured, also under drills and belts: 2.1.28). None is no proof that the ground is empty.
 *  What a pumpjack stands on is hidden by it and never gone. Needs CHARTED and s. */
const ORES_UNDER = `local colours, charts = {}, {}
for n, q in pairs(prototypes.get_entity_filtered{{filter = 'type', type = 'resource'}}) do
  local c = q.map_color
  local k = (c.r > 1 or c.g > 1 or c.b > 1) and 1 or 255
  colours[n] = math.floor(c.r * k / 8) * 2048 + math.floor(c.g * k / 4) * 32 + math.floor(c.b * k / 8) -- two bytes a tile
end
local function pixel(x, y)
  local cx, cy = math.floor(x / 32), math.floor(y / 32)
  local key = cx .. ',' .. cy
  if charts[key] == nil then charts[key] = P.force.is_chunk_charted(s, {cx, cy}) and P.force.get_chunk_chart(s, {cx, cy}) or false end
  local d, i = charts[key], ((y - cy * 32) * 32 + x - cx * 32) * 2 + 1
  return d and d:byte(i) + 256 * d:byte(i + 1)
end
local function oresUnder(e)
  local m, p, ores = e.mining_area, e.position, {}
  if P.force.is_chunk_visible(s, chunk(p.x, p.y)) or e.prototype.resource_categories['basic-fluid'] then
    for n in pairs(colours) do if s.count_entities_filtered{name = n, area = m, limit = 1} > 0 then ores[n] = true end end
    return ores
  end
  for x = math.floor(m.left_top.x + 0.1), math.ceil(m.right_bottom.x - 0.1) - 1 do for y = math.floor(m.left_top.y + 0.1), math.ceil(m.right_bottom.y - 0.1) - 1 do
    local v = pixel(x, y)
    for n, c in pairs(colours) do if c == v then ores[n] = true end end
  end end
  return ores
end
`;

/** Lua: leadsTo(x, y), the lines of belt (lineAt) that feed the machine there, also by way of one chest, and the machines whose inserter puts into it
 *  or that chest; handsAt(e, side) its inserters by 'pickup_target' or 'drop_target'. Needs LINES. */
export const LEADS = `local function handsAt(e, side)
  local b, l = e.bounding_box, {}
  for _, i in ipairs(s.find_entities_filtered{type = 'inserter', force = P.force, area = {{b.left_top.x - 3, b.left_top.y - 3}, {b.right_bottom.x + 3, b.right_bottom.y + 3}}}) do
    if i[side] == e then l[#l + 1] = i end
  end
  return l
end
local function isChest(e) return e and (e.type == 'container' or e.type == 'logistic-container') end
local function leadsTo(x, y)
  local lines, hand = {}, {}
  local m = s.find_entities_filtered{position = {x, y}, type = {'assembling-machine', 'furnace'}, limit = 1}[1]
  local function feeders(e, chest)
    for _, i in ipairs(handsAt(e, 'drop_target')) do
      local from = i.pickup_target
      if isChest(from) then if chest then feeders(from, false) end
      elseif from and from.unit_number and not from.type:find('belt') and from.type ~= 'splitter' then hand[from.unit_number] = true
      else local id = lineAt(math.floor(i.pickup_position.x), math.floor(i.pickup_position.y)) if id then lines[id] = true end end
    end
  end
  if m then feeders(m, true) end
  return lines, hand
end
`;

/** Lua: the own drills and pumpjacks on charted ground (in A.box), and the pumps in sight that hold the good. The status only of those in A.box that
 *  the force sees now: under the fog the map shows where a thing stands, not how it does. A.at: only those whose belt leads to the machines there. */
export const DIGGERS = `local P = game.get_player(A.player)
${CHARTED}local s, gives, out = P.surface, {}, {}
${LINES}${LEADS}${ORES_UNDER}for n, q in pairs(prototypes.get_entity_filtered{{filter = 'type', type = 'resource'}}) do
  for _, m in ipairs(q.mineable_properties.products or {}) do if m.name == A.good then gives[n] = true end end
end
if not next(gives) then return helpers.table_to_json{diggers = {}} end
local leads
if A.at then
  leads = {}
  for _, t in ipairs(A.at) do
    for id in pairs((leadsTo(t.x, t.y))) do leads[id] = true end
  end
end
local function leadsThere(e) local d = e.drop_position local b = beltAt(math.floor(d.x), math.floor(d.y)) return b and leads[lineOf[b.unit_number] or 0] end
local area = A.box and {{A.box.left_top.x, A.box.left_top.y}, {A.box.right_bottom.x, A.box.right_bottom.y}} or nil
for _, e in ipairs(s.find_entities_filtered{type = {'mining-drill', 'pump'}, force = P.force, area = area}) do
  local p = e.position
  local seen = area and P.force.is_chunk_visible(s, chunk(p.x, p.y))
  if (e.type == 'mining-drill' and charted(p.x, p.y) or seen and (e.get_fluid_contents()[A.good] or 0) > 0) and (not leads or leadsThere(e)) then
    local o = {name = e.name, x = p.x, y = p.y}
    if e.type == 'pump' then o.ore = 'good' else for n in pairs(oresUnder(e)) do if gives[n] then o.ore = 'good' elseif not o.ore then o.ore = 'other' end end end
    if seen then for k, v in pairs(defines.entity_status) do if v == e.status then o.status = k end end end
    out[#out + 1] = o
  end
end
return helpers.table_to_json{diggers = out}`;

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []); // an empty Lua table arrives as {}
type DigHands = Pick<Player, 'bridge' | 'name'>;
/** of: only what lies in this box, or only what digs onto the belts of the machines at these places. */
export async function readDiggers(p: DigHands, good: string, of: { box?: Box; at?: Pos[] } = {}): Promise<Digger[]> {
  return list((await query(p.bridge, DIGGERS, { player: p.name, good, ...of })).diggers);
}

/** Lua: every own drill on charted ground, the ores under it (oresUnder) and, in sight, whether it is out of ore, without power, or neither. */
const MINES = `local P = game.get_player(A.player)
${CHARTED}local s, out = P.surface, {}
${ORES_UNDER}for _, e in ipairs(s.find_entities_filtered{type = 'mining-drill', force = P.force}) do
  local p = e.position
  if charted(p.x, p.y) and not e.prototype.resource_categories['basic-fluid'] then
    local o = {name = e.name, x = p.x, y = p.y, ores = {}}
    for n in pairs(oresUnder(e)) do o.ores[#o.ores + 1] = n end
    if P.force.is_chunk_visible(s, chunk(p.x, p.y)) then
      local d = defines.entity_status
      o.seen = e.status == d.no_minable_resources and 'empty' or (e.status == d.no_power or e.status == d.low_power) and 'dark' or 'other'
    end
    out[#out + 1] = o
  end
end
return helpers.table_to_json{mines = out, tick = game.tick, surface = s.name}`;
/** A drill as the map shows it. seen: how it stands, in sight only (of anybody on the team: the sight is shared). */
export type Mine = { name: string; x: number; y: number; ores: string[]; seen?: 'empty' | 'dark' | 'other' };
export async function readMines(p: DigHands): Promise<{ mines: Mine[]; tick: number; surface: string }> {
  const r = await query(p.bridge, MINES, { player: p.name });
  return { mines: list<Mine>(r.mines).map((m) => ({ ...m, ores: list(m.ores) })), tick: r.tick, surface: r.surface };
}

/** A field in the memory of this agent. stands: it does not deliver: first met so, fell, or fell and the team knows it; beside: the fields of that good
 *  when it fell. */
type Field = Pos & { good: string; stands?: 'met' | 'fell' | 'said'; beside?: Pos[] };
const KNOWN_FIELDS = 'ore-fields', EMPTY_DRILLS = 'empty-drills', SAME = 25;
/** empty: its drills that were seen without ore, now or before. known: the team was told of it. moved: a field that was not there when it fell delivers. */
export type FieldFall = { good: string; at: Pos; diggers: Digger[]; empty: Digger[]; known?: true; moved?: true };
type FieldMemory = Pick<Memory, 'recall' | 'remember'>;
const knownFields = (memory: FieldMemory): Field[] => memory.recall<Field[]>(KNOWN_FIELDS, 'all', { tick: 0, wall: 0 })?.value ?? [];
/** The one of the same good nearest to a place: a field keeps its record while drills are moved a little. */
const nearest = (all: Field[], good: string, at: Pos) => all.filter((o) => o.good === good && Math.hypot(o.x - at.x, o.y - at.y) <= SAME).sort((a, b) => Math.hypot(a.x - at.x, a.y - at.y) - Math.hypot(b.x - at.x, b.y - at.y))[0];

/** Whether a drill was seen without ore the last time somebody saw it. */
const seenEmpty = (memory: Pick<Memory, 'recall'>, d: Pos) => memory.recall<boolean>(EMPTY_DRILLS, `${d.x},${d.y}`, { tick: 0, wall: 0 })?.value === true;

/** The fields that delivered and do not now: half of their drills or more were seen without ore or stand without power. runs: those seen to deliver. dark: a drill without power is in sight. A field first met standing has nothing to fall from. */
export function fieldFalls(r: { mines: Mine[]; tick: number }, memory: FieldMemory, wall: number): { fell: FieldFall[]; runs: (Pos & { good: string })[]; /** The drills of each field of runs, in the same order. */ drills?: Digger[][]; dark: boolean } {
  const clock = { tick: r.tick, wall }, old = knownFields(memory), now: Field[] = [], fell: FieldFall[] = [], runs: (Pos & { good: string })[] = [], drills: Digger[][] = [];
  noteDug(memory, r.mines.map((m) => ({ x: m.x, y: m.y, ...(m.ores.length === 1 ? { ore: m.ores[0]! } : {}) })), clock);
  const wasEmpty = (m: Mine) => seenEmpty(memory, m), far = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y) > SAME;
  for (const m of r.mines) if (m.seen && (m.seen === 'empty') !== wasEmpty(m)) memory.remember(EMPTY_DRILLS, `${m.x},${m.y}`, m.seen === 'empty', clock); // ground that is empty stays so, also under the fog
  for (const good of GOODS.items) {
    const all = r.mines.map((m) => ({ name: m.name, x: m.x, y: m.y, mine: m, ...(m.ores.length ? { ore: m.ores.includes(good) ? 'good' as const : 'other' as const } : {}) }));
    for (const f of fieldsFor(all, (d) => { const ore = dugAt(memory, d); return ore === undefined ? undefined : ore === good; })) {
      if (f.guess || f.diggers.length < MANY) continue;
      const mines = (f.diggers as typeof all).map((d) => d.mine), at = { x: mean(mines.map((d) => d.x)), y: mean(mines.map((d) => d.y)) };
      const stand = mines.filter((m) => m.seen === 'dark' || wasEmpty(m)).length, stopped = stand >= MANY && stand >= mines.length / 2, before = nearest(old, good, at);
      const plain = ({ name, x, y, ore }: Digger): Digger => ({ name, x, y, ...(ore ? { ore } : {}) });
      const stands = !stopped ? undefined : before ? before.stands ?? 'fell' as const : 'met' as const, beside = before?.beside ?? [at, ...old.filter((o) => o.good === good).map(({ x, y }) => ({ x, y }))];
      if (stands && stands !== 'met') fell.push({ good, at, diggers: f.diggers.map(plain), empty: (f.diggers as typeof all).filter((d) => wasEmpty(d.mine)).map(plain), ...(stands === 'said' ? { known: true as const } : {}) });
      if (!stopped && mines.filter((m) => m.seen).length >= mines.length / 2) { runs.push({ good, ...at }); drills.push(f.diggers.map(plain)); }
      now.push({ good, ...at, ...(stands ? { stands, beside } : {}) });
    }
  }
  memory.remember(KNOWN_FIELDS, 'all', now, clock);
  for (const f of fell) if (runs.some((r) => r.good === f.good && nearest(now, f.good, f.at)!.beside!.every((b) => far(b, r)))) f.moved = true;
  return { fell, runs, ...(runs.length ? { drills } : {}), dark: r.mines.some((m) => m.seen === 'dark') };
}
/** The team knows of this one now, until it delivers again. */
export function fieldSaid(memory: FieldMemory, f: FieldFall, clock: { tick: number; wall: number }): void {
  const all = knownFields(memory), one = nearest(all, f.good, f.at);
  memory.remember(KNOWN_FIELDS, 'all', all.map((o) => (o === one ? { ...o, stands: 'said' as const } : o)), clock);
}

/** How a field stands. dry: no ore left; power; full: they wait with a full output; works; unseen: under the fog; else the status that most show. */
export type FieldLook = { state: string; name: string; /** One that stands so, near the middle. */ at: Pos; /** How many stand so, of those in sight (unseen: of all). */ count: number; of: number; /** Nobody saw what they dig. */ guess?: true; };
/** Pumpjacks stand farther apart than drills. */
const PUMP_GAP = 40;
const isPump = (d: Digger) => /pump/.test(d.name);

/** The fields where the good is dug, the largest first; then those where nobody knows what was dug: the ore may be gone to the last bit. */
export function fieldsFor(all: Digger[], knownAs: (d: Digger) => boolean | undefined): { diggers: Digger[]; guess: boolean }[] {
  const others: Digger[] = [], mine = all.flatMap((d) => { const good = d.ore ? d.ore === 'good' : knownAs(d); if (good === false) others.push(d); return good === false ? [] : [{ d, good: good === true }]; });
  return clusters(mine, (a, b) => Math.hypot(a.d.x - b.d.x, a.d.y - b.d.y) <= (isPump(a.d) && isPump(b.d) ? PUMP_GAP : FIELD_GAP))
    .map((l) => ({ diggers: l.map((m) => m.d), guess: !l.some((m) => m.good) }))
    // beside drills of another ore they dug that one
    .filter((f) => !f.guess || !others.some((o) => f.diggers.some((d) => Math.hypot(o.x - d.x, o.y - d.y) <= FIELD_GAP)))
    .sort((a, b) => Number(a.guess) - Number(b.guess) || b.diggers.length - a.diggers.length);
}

const STATES: Record<string, string> = { [EMPTY]: 'dry', no_power: 'power', low_power: 'power', waiting_for_space_in_destination: 'full', full_output: 'full' };
export function judgeField(diggers: Digger[], guess = false): FieldLook {
  const seen = diggers.filter((d) => d.status !== undefined), groups = new Map<string, Digger[]>();
  for (const d of seen) { const s = STATES[d.status!] ?? d.status!; groups.set(s, [...groups.get(s) ?? [], d]); }
  // no power first: nothing else shows then. Drills without ore tell more than others beside them that work, not more than others that wait: there is ore
  // enough then; else what half of them show
  const dark = groups.get('power') ?? [], dry = groups.get('dry') ?? [], waits = groups.get('full')?.length ?? 0, most = [...groups].sort((a, b) => b[1].length - a[1].length).find(([s, l]) => s !== 'working' && l.length >= seen.length / 2);
  const [state, list] = !seen.length ? ['unseen', diggers] as const : dark.length >= seen.length / 2 ? ['power', dark] as const : dry.length > waits && dry.length >= Math.min(MANY, seen.length / 2) ? ['dry', dry] as const : most ?? (['working', seen] as const);
  const mid = { x: mean(list.map((d) => d.x)), y: mean(list.map((d) => d.y)) };
  const d = [...list].sort((a, b) => Math.hypot(a.x - mid.x, a.y - mid.y) - Math.hypot(b.x - mid.x, b.y - mid.y))[0]!;
  return { state, name: d.name, at: { x: d.x, y: d.y }, count: list.length, of: seen.length || diggers.length, ...(guess ? { guess: true as const } : {}) };
}

export type FieldHands = Pick<Player, 'bridge' | 'name'> & { looks: Pick<Looks, 'map'>; closeMap(): Promise<unknown> };
/** Every look at the map goes through this, with a name for what is looked at: whoever calls may answer from what was seen a moment ago, or throw to
 *  stop here and call again later. */
export type Gate = <T>(what: string, look: () => Promise<T>) => Promise<T>;
export const openGate: Gate = (_, look) => look();
/** So many fields one look goes to (some 2 s each), and so much of one it shows. */
const FIELDS = 3, HALF = 50;
const CAUSE = new Set(['dry', 'power']);

/** Opens the map at the fields where the good is dug and says how they stand; none: nothing digs it on this planet. The map is closed again.
 *  only: the drills of one field; at: only the fields whose belt leads to the machines at these places, when there are such. */
export async function lookAtFields(h: FieldHands, good: string, memory?: Pick<Memory, 'recall'>, of: { only?: Digger[]; at?: Pos[] } = {}, gate: Gate = openGate): Promise<FieldLook[]> {
  const known = (d: Digger) => { const ore = memory && dugAt(memory, d); return ore === undefined ? undefined : ore === good; };
  const out: FieldLook[] = [], fed = of.at?.length ? await readDiggers(h, good, { at: of.at }) : [];
  const fields = fieldsFor(of.only ?? (fed.length ? fed : await readDiggers(h, good)), known).filter((f) => !f.guess || !GOODS.fluids.includes(good)).slice(0, FIELDS);
  if (!fields.length) return out;
  try {
    for (const f of fields) {
      if (out.some((l) => CAUSE.has(l.state) || (f.guess && ['unseen', 'full'].includes(l.state)))) break; // found, or to be found there; or there is enough of it
      const xs = f.diggers.map((d) => d.x), ys = f.diggers.map((d) => d.y), mid = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
      const edge = GOODS.fluids.includes(good) ? 30 : 8; // the pump of a pipe stands some way off
      const box = { left_top: { x: Math.max(Math.min(...xs) - edge, mid.x - HALF), y: Math.max(Math.min(...ys) - edge, mid.y - HALF) }, right_bottom: { x: Math.min(Math.max(...xs) + edge, mid.x + HALF), y: Math.min(Math.max(...ys) + edge, mid.y + HALF) } };
      const seen = await gate(`${good} ${JSON.stringify(box)}`, async () => {
        const m = await h.looks.map(box, { refresh: true, keepOpen: true }), shown = m.ok ? clipBox(box, m.value.rect) : null;
        return shown ? readDiggers(h, good, { box: shown }) : [];
      });
      const status = new Map(seen.map((d) => [`${d.x},${d.y}`, d]));
      const pumps = seen.filter((d) => d.status === 'no_power' && !f.diggers.some((x) => x.x === d.x && x.y === d.y) && !/pumpjack|drill/.test(d.name));
      const now = f.diggers.map((d) => status.get(`${d.x},${d.y}`) ?? d);
      // what was seen empty stays empty under the fog; a few such drills say nothing of the others that nobody sees
      const all = now.map((d) => (d.status === undefined && memory && seenEmpty(memory, d) ? { ...d, status: EMPTY } : d)), gone = all.filter((d) => d.status === EMPTY).length;
      const field = judgeField(gone >= all.length / 2 ? all : now, f.guess);
      out.push(field.state === 'full' && pumps.length ? judgeField(pumps) : field); // pumpjacks are full because the pump behind them stands
    }
    return out;
  } finally {
    await h.closeMap();
  }
}
