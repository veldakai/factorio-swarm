// A raw good that runs dry, noticed from afar: the graph of the production window (P) says that far less of it is dug than in the hour before,
// though it was used, and a look at the map says how the drills or pumpjacks stand that dig it. Read only. The duty is agent/src/fall-duty.ts.
import { clusters, dugAt, EMPTY, FIELD_GAP, MANY } from './dry-drills.ts';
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

/** Lua: the own drills and pumpjacks on charted ground (in A.box), and the pumps in sight that hold the good. The status only of those in A.box that
 *  the force sees now: under the fog the map shows where a thing stands, not how it does. */
export const DIGGERS = `local P = game.get_player(A.player)
${CHARTED}local s, digs, out = P.surface, {}, {}
for n, q in pairs(prototypes.get_entity_filtered{{filter = 'type', type = 'resource'}}) do
  for _, m in ipairs(q.mineable_properties.products or {}) do if m.name == A.good then digs[#digs + 1] = n end end
end
if #digs == 0 then return helpers.table_to_json{diggers = {}} end
local area = A.box and {{A.box.left_top.x, A.box.left_top.y}, {A.box.right_bottom.x, A.box.right_bottom.y}} or nil
for _, e in ipairs(s.find_entities_filtered{type = {'mining-drill', 'pump'}, force = P.force, area = area}) do
  local p = e.position
  local seen = area and P.force.is_chunk_visible(s, chunk(p.x, p.y))
  if e.type == 'mining-drill' and charted(p.x, p.y) or seen and (e.get_fluid_contents()[A.good] or 0) > 0 then
    local o = {name = e.name, x = p.x, y = p.y}
    if e.type == 'pump' or s.count_entities_filtered{name = digs, area = e.mining_area, limit = 1} > 0 then o.ore = 'good'
    elseif s.count_entities_filtered{type = 'resource', area = e.mining_area, limit = 1} > 0 then o.ore = 'other' end
    if seen then for k, v in pairs(defines.entity_status) do if v == e.status then o.status = k end end end
    out[#out + 1] = o
  end
end
return helpers.table_to_json{diggers = out}`;

export async function readDiggers(p: Pick<Player, 'bridge' | 'name'>, good: string, box?: Box): Promise<Digger[]> {
  const r = await query(p.bridge, DIGGERS, { player: p.name, good, ...(box ? { box } : {}) });
  return Array.isArray(r.diggers) ? r.diggers : [];
}

/** How a field stands. dry: no ore left; power; full: they wait with a full output; works; unseen: under the fog; else the status that most show. */
export type FieldLook = { state: string; name: string; /** One that stands so, near the middle. */ at: Pos; /** How many stand so, of those in sight (unseen: of all). */ count: number; of: number; /** Nobody saw what they dig. */ guess?: true };
/** Pumpjacks stand farther apart than drills. */
const PUMP_GAP = 40;
const isPump = (d: Digger) => /pump/.test(d.name);

/** The fields where the good is dug, the largest first; then those where nobody knows what was dug: the ore may be gone to the last bit. */
export function fieldsFor(all: Digger[], knownAs: (d: Digger) => boolean | undefined): { diggers: Digger[]; guess: boolean }[] {
  const mine = all.flatMap((d) => { const good = d.ore ? d.ore === 'good' : knownAs(d); return good === false ? [] : [{ d, good: good === true }]; });
  return clusters(mine, (a, b) => Math.hypot(a.d.x - b.d.x, a.d.y - b.d.y) <= (isPump(a.d) && isPump(b.d) ? PUMP_GAP : FIELD_GAP))
    .map((l) => ({ diggers: l.map((m) => m.d), guess: !l.some((m) => m.good) }))
    .sort((a, b) => Number(a.guess) - Number(b.guess) || b.diggers.length - a.diggers.length);
}

const STATES: Record<string, string> = { [EMPTY]: 'dry', no_power: 'power', low_power: 'power', waiting_for_space_in_destination: 'full', full_output: 'full' };
export function judgeField(diggers: Digger[], guess = false): FieldLook {
  const seen = diggers.filter((d) => d.status !== undefined), groups = new Map<string, Digger[]>();
  for (const d of seen) { const s = STATES[d.status!] ?? d.status!; groups.set(s, [...groups.get(s) ?? [], d]); }
  // drills without ore tell more than others beside them that work, not more than others that wait: there is ore enough then; else what half of them show
  const dry = groups.get('dry') ?? [], waits = groups.get('full')?.length ?? 0, most = [...groups].sort((a, b) => b[1].length - a[1].length).find(([s, l]) => s !== 'working' && l.length >= seen.length / 2);
  const [state, list] = !seen.length ? ['unseen', diggers] as const : dry.length > waits && dry.length >= Math.min(MANY, seen.length / 2) ? ['dry', dry] as const : most ?? (['working', seen] as const);
  const mid = { x: mean(list.map((d) => d.x)), y: mean(list.map((d) => d.y)) };
  const d = [...list].sort((a, b) => Math.hypot(a.x - mid.x, a.y - mid.y) - Math.hypot(b.x - mid.x, b.y - mid.y))[0]!;
  return { state, name: d.name, at: { x: d.x, y: d.y }, count: list.length, of: seen.length || diggers.length, ...(guess ? { guess: true as const } : {}) };
}

export type FieldHands = Pick<Player, 'bridge' | 'name'> & { looks: Pick<Looks, 'map'>; closeMap(): Promise<unknown> };
/** So many fields one look goes to (some 2 s each), and so much of one it shows. */
const FIELDS = 3, HALF = 50;
const CAUSE = new Set(['dry', 'power']);

/** Opens the map at the fields where the good is dug and says how they stand; none: nothing digs it on this planet. The map is closed again. */
export async function lookAtFields(h: FieldHands, good: string, memory?: Pick<Memory, 'recall'>): Promise<FieldLook[]> {
  const known = (d: Digger) => { const ore = memory && dugAt(memory, d); return ore === undefined ? undefined : ore === good; };
  const out: FieldLook[] = [], fields = fieldsFor(await readDiggers(h, good), known).filter((f) => !f.guess || !GOODS.fluids.includes(good)).slice(0, FIELDS);
  if (!fields.length) return out;
  try {
    for (const f of fields) {
      if (out.some((l) => CAUSE.has(l.state) || (f.guess && l.state === 'unseen'))) break; // found, or to be found there
      const xs = f.diggers.map((d) => d.x), ys = f.diggers.map((d) => d.y), mid = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
      const edge = GOODS.fluids.includes(good) ? 30 : 8; // the pump of a pipe stands some way off
      const box = { left_top: { x: Math.max(Math.min(...xs) - edge, mid.x - HALF), y: Math.max(Math.min(...ys) - edge, mid.y - HALF) }, right_bottom: { x: Math.min(Math.max(...xs) + edge, mid.x + HALF), y: Math.min(Math.max(...ys) + edge, mid.y + HALF) } };
      const m = await h.looks.map(box, { refresh: true, keepOpen: true });
      const shown = m.ok ? clipBox(box, m.value.rect) : null;
      const seen = shown ? await readDiggers(h, good, shown) : [];
      const status = new Map(seen.map((d) => [`${d.x},${d.y}`, d]));
      const pumps = seen.filter((d) => d.status === 'no_power' && !f.diggers.some((x) => x.x === d.x && x.y === d.y) && !/pumpjack|drill/.test(d.name));
      const field = judgeField(f.diggers.map((d) => status.get(`${d.x},${d.y}`) ?? d), f.guess);
      out.push(field.state === 'full' && pumps.length ? judgeField(pumps) : field); // pumpjacks are full because the pump behind them stands
    }
    return out;
  } finally {
    await h.closeMap();
  }
}
