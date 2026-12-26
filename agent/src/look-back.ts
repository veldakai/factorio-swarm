// Look-back, step 1: what an agent's last hour was, as facts, from its records alone. Pure: records in, facts out. It reads no file and no
// clock (the time is a parameter), so any past hour can be replayed. The records are folded in one by one (takeSpan, takeEvent, takeResult):
// look-back-read.ts does it from the files. No judgement and no alarm: repeats are only counted and sorted by what they cost.
import { direction } from '../../rig/src/threats.ts';
import type { AttrValue } from './trace.ts';

export type Kind = 'build' | 'keep' | 'nest' | 'carry' | 'look' | 'move' | 'other';
export const TITLE: Record<Kind, string> = {
  build: 'building new', keep: 'keeping alive', nest: 'removing a cause (nests)', carry: 'carrying and crafting by hand', look: 'looking', move: 'waiting and walking',
  other: 'other (ship, research, talk)',
};
/** The kinds of work that can come back at a place. */
const WORK: readonly Kind[] = ['build', 'keep', 'nest', 'carry'];
/** What each tool is for; one not named here is a look. */
const TOOLS: Partial<Record<Kind, string>> = {
  carry: 'insert_into take_from feed_lab pick_from_slot put_in_slot bag_request craft gather mine unclaimed',
  build: 'build_plan build_ghosts place place_inserter lay_belt route_belt route_pipe long_belt rotate set_recipe set_filter upgrade build_smelter base_layout build_layout ' +
    'platform_build chest_request limit_chest mall_cell robot_build build_mine build_assemblers build_coal_feed setup_power pick_up_entity remove_ghosts',
  keep: 'rebuild_losses repair repair_area refuel_round fix_power gear_up clear_belt fight',
  nest: 'laser_strike clear_nest tank_nest kill_demolisher',
  move: 'walk_to drive_to wait_until wait drop_to_planet',
  other: 'chat finish_task board_list board_message board_request board_done board_request_met board_claim_area board_release board_claim_task board_platform board_plan board_share ' +
    'launch_rocket platform_go orbital_drop pad_request ship_request silo_auto start_research cancel_craft',
};
const KIND = new Map(Object.entries(TOOLS).flatMap(([k, names]) => names.split(' ').map((n) => [n, k as Kind] as const)));

const MIN = 60_000, HOUR = 60 * MIN;
/** Repeats are counted over so many hours. */
export const REPEAT_HOURS = 6;
/** Tiles: places are cells of this size, a cell with its neighbours is one place. */
const CELL = 40;
/** Calls of one agent at one place closer together than this are one time. */
const MERGE = 10 * MIN;
/** Model time counted to the call it led to, at most; more is "no record". */
const THINK = 5 * MIN;
/** An attack answered so long ago still explains a call. */
const ATTACK = 5 * MIN;
/** No record of an agent for longer than this is a hole. */
export const HOLE = 10 * MIN;
/** A look older than this is not "now" but "last seen"; and so long after its last record an agent still counts as on the same surface. */
const NOW = 10 * MIN;
/** Tiles: a nest farther off than this is not named as a source. */
const NEST_FAR = 400;
/** Tiles: two sightings closer than this are the same nest. */
const SAME_NEST = 25;
/** Tiles: the buildings of a nest stand within this of its middle. */
const GONE_TILES = 40;
export const MAX_LINES = 45;

type Pos = { x: number; y: number };
type Call = { start: number; end: number; kind: Kind; tool: string; at?: Pos; label: string; /** Why it failed. */ fail?: string; cut?: boolean };
type Task = { start: number; end: number; goal: string };
type Order = { id: string; to: string; t: number; text: string };
export type Nest = Pos & { spawners: number; worms: number };
/** Nests an agent saw: one look, or the team's memory of all looks (by is then absent, and each nest has its own time). */
type NestLook = { t: number; by?: string; surface: string; nests: (Nest & { seen: number })[]; /** Unlike a look, a memory holds every nest that is known. */ all?: boolean };
type Made = { t: number; frame: string; perMinute: Record<string, number> };
type Of<T> = Map<string, T[]>;

export type Records = {
  calls: Of<Call>; tasks: Of<Task>; made: Of<Made>; answers: Of<Pos & { t: number; surface: string }>;
  /** When an agent was seen on which surface: from its first record there to the last one before it was seen elsewhere. */
  surfaces: Of<{ t: number; until: number; surface: string }>;
  deaths: { t: number; agent: string; at?: Pos }[]; nests: NestLook[]; gone: (Pos & { t: number; surface: string })[];
  /** By order and agent ("p1 ada"): what its last task named that it waits for, and what it said at its end. */
  asked: Map<string, { t: number; waits?: string; said?: string }>;
  orders: Map<string, Order>; removed: Map<string, number>; reports: { t: number; agent: string; id: string; status: string }[];
};

export const emptyRecords = (): Records => ({
  calls: new Map(), tasks: new Map(), made: new Map(), answers: new Map(), surfaces: new Map(), deaths: [], nests: [], gone: [], asked: new Map(), orders: new Map(), removed: new Map(), reports: [],
});

const push = <T>(m: Of<T>, k: string, v: T): void => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
const of = <T>(m: Of<T>, k: string): T[] => m.get(k) ?? [];
const dist = (a: Pos, b: Pos): number => Math.hypot(a.x - b.x, a.y - b.y);
const isPos = (x: unknown, y: unknown): Pos | undefined => (typeof x === 'number' && typeof y === 'number' ? { x, y } : undefined);
function point(text: unknown): Pos | undefined {
  const m = /(-?\d+(?:\.\d+)?), ?(-?\d+(?:\.\d+)?)/.exec(String(text ?? ''));
  return m ? { x: Number(m[1]), y: Number(m[2]) } : undefined;
}
export const short = (text: string, n: number): string => { const s = text.replace(/\s+/g, ' ').trim(); return s.length <= n ? s : s.slice(0, n - 3).trimEnd() + '...'; };

// ----- folding the records in -----

/** The spans takeSpan uses; the others need not even be parsed. */
export const SPANS = /"name":"(tool [a-z_]+|task|coded_trip|line_mended|turret_ammo|self_defence|upkeep|team_wait|stuck_wait|death)"/;

type SpanLike = { name: string; startTimeUnixNano: string; endTimeUnixNano: string; attributes: Record<string, AttrValue> };

export function takeSpan(r: Records, agent: string, s: SpanLike): void {
  const a = s.attributes, start = Number(s.startTimeUnixNano) / 1e6, end = Number(s.endTimeUnixNano) / 1e6;
  /** A job done by code; its seconds are in the span when that was written only at its end. */
  const coded = (kind: Kind, label: string, at?: Pos, seconds?: AttrValue) =>
    push(r.calls, agent, { start: seconds === undefined ? start : end - Number(seconds) * 1000, end, kind, tool: s.name, label, ...(at ? { at } : {}) });
  if (s.name === 'task') push(r.tasks, agent, { start, end, goal: String(a['swarm.goal'] ?? '') });
  else if (s.name === 'coded_trip') coded(a['swarm.trip'] === 'unclaimed items' ? 'carry' : 'keep', String(a['swarm.trip'] ?? ''), point(a['swarm.trip_target']), a['swarm.trip_seconds'] ?? 0);
  else if (s.name === 'line_mended') {
    const what = String(a['swarm.line_what'] ?? '');
    coded('keep', what.split(' round')[0]!.replace(/\d+ /g, '').split(',')[0]!, point(what.split('round').at(-1)), a['swarm.line_seconds'] ?? 0);
  } else if (s.name === 'turret_ammo') coded('keep', 'turret ammunition', a['swarm.ammo_refilled'] || a['swarm.ammo_changed'] ? point(a['swarm.ammo_place']) : undefined, a['swarm.ammo_seconds'] ?? 0);
  else if (s.name === 'self_defence') coded('keep', 'self defence');
  else if (s.name === 'upkeep') { if (a['swarm.upkeep_ran']) coded('keep', 'upkeep'); }
  else if (s.name === 'team_wait' || s.name === 'stuck_wait') coded('move', s.name);
  else if (s.name === 'death') { const at = isPos(a['swarm.death_x'], a['swarm.death_y']); r.deaths.push({ t: end, agent, ...(at ? { at } : {}) }); }
  else if (s.name.startsWith('tool ')) push(r.calls, agent, toolCall(s.name.slice(5), a, start, end));
}

function toolCall(tool: string, a: Record<string, AttrValue>, start: number, end: number): Call {
  let g: Record<string, unknown> = {};
  try { const v: unknown = JSON.parse(String(a['swarm.tool.arguments'] ?? '{}')); if (v && typeof v === 'object') g = v as Record<string, unknown>; } catch { /* cut-off arguments: the call still counts, without a place */ }
  let kind = KIND.get(tool) ?? 'look';
  if ((tool === 'place' || tool === 'pick_up_entity') && ['car', 'tank'].includes(String(g.item ?? g.name))) kind = 'move'; // putting the car down or away is part of a drive
  if (g.dry_run === true) kind = 'look';
  let at = isPos(g.x ?? g.from_x ?? g.anchor_x, g.y ?? g.from_y ?? g.anchor_y);
  const first = Array.isArray(g.entities) ? g.entities[0] as Record<string, unknown> | undefined : undefined;
  if (tool === 'build_plan' || tool === 'robot_build') at = isPos(first?.x, first?.y) ?? at;
  if (tool === 'upgrade' && g.at) at = point(Array.isArray(g.at) ? g.at[0] : g.at);
  if (['bag_request', 'craft', 'gather'].includes(tool)) at = undefined;
  const thing = String(g.name ?? ''), item = String(g.item ?? g.recipe ?? g.pack ?? '');
  const failed = a['swarm.tool.ok'] === false, cut = failed && Boolean(a['swarm.tool.interrupted']);
  return { start, end, kind, tool, label: (item && tool === 'insert_into' ? `${item} into ${thing}` : thing) || tool, ...(at ? { at } : {}), ...(cut ? { cut } : {}), ...(failed && !cut ? { fail: String(a['swarm.tool.reason'] ?? '') } : {}) };
}

/** One line of the board log (events.jsonl). */
export function takeEvent(r: Records, e: Record<string, unknown>): void {
  const t = Number(e.at), agent = String(e.agent ?? ''), surface = String(e.surface ?? 'nauvis');
  if (e.kind === 'order_noted') { // written straight after what the same task waits for, if it named something
    const k = `${e.plan} ${agent}`, waits = r.asked.get(k);
    r.asked.set(k, { t, ...(waits && t - waits.t < 1000 && !waits.said ? { waits: waits.waits! } : {}), said: String(e.text ?? '') });
  }
  if (['touch', 'message', 'order_noted', 'making'].includes(String(e.kind))) {
    const last = of(r.surfaces, agent).at(-1);
    if (last?.surface === surface) last.until = t; else push(r.surfaces, agent, { t, until: t, surface });
  } else if (e.kind === 'plan_posted' && agent.startsWith('human')) {
    const m = /^(?:(?:NOW|URGENT)\s+)*(\w+)[:,]?\s*(?:(?:(?:NOW|URGENT)\s+)*\1[:,]\s*)?([\s\S]*)$/.exec(String(e.text ?? ''));
    if (m) r.orders.set(String(e.plan), { id: String(e.plan), to: m[1]!, t, text: m[2]! });
  } else if (e.kind === 'plan_removed') r.removed.set(String(e.plan), t);
  else if (e.kind === 'order_reported') r.reports.push({ t, agent, id: String(e.plan), status: String(e.status) });
  else if (e.kind === 'order_waits') r.asked.set(`${e.plan} ${agent}`, { t, waits: String(e.waits_for ?? '') });
  else if (e.kind === 'attack_answer') { const at = isPos(e.x, e.y); if (at) push(r.answers, agent, { ...at, t, surface }); }
}

/** What a look returned to the model: look_production and look_threats are recognised by their fields, anything else is passed over. */
export function takeResult(r: Records, agent: string, t: number, text: string): void {
  let v: Record<string, unknown>;
  try { v = JSON.parse(text) as Record<string, unknown>; } catch { return; } // not every tool answers in JSON
  if (!v || v.ok !== true) return;
  const seen = t - (Number(v.age_ticks) || 0) / 60 * 1000; // a remembered look is as old as it says
  if (v.produced_per_minute && typeof v.produced_per_minute === 'object') push(r.made, agent, { t: seen, frame: String(v.frame ?? ''), perMinute: v.produced_per_minute as Record<string, number> });
  else if (Array.isArray(v.lines)) {
    const nests = v.lines.flatMap((l) => {
      const m = /^Nest at (-?\d+), (-?\d+),.*?: (\d+) spawners?, (\d+) worms?;/.exec(String(l));
      return m ? [{ x: Number(m[1]), y: Number(m[2]), spawners: Number(m[3]), worms: Number(m[4]), seen }] : [];
    });
    if (nests.length) r.nests.push({ t: seen, by: agent, surface: '', nests });
  }
}

/** The team's memory of the nests on one surface (nests.json), each with the time it was last seen. */
export function takeNests(r: Records, surface: string, t: number, nests: (Nest & { seen: number })[]): void {
  r.nests.push({ t, surface, all: true, nests });
}
/** Nest buildings the team saw to be gone, each with the time of that look. */
export function takeGone(r: Records, surface: string, gone: (Pos & { t: number })[]): void { r.gone.push(...gone.map((g) => ({ ...g, surface }))); }

// ----- what the calls were for -----

function surfaceAt(r: Records, agent: string, t: number): string {
  let s = 'nauvis';
  for (const c of of(r.surfaces, agent)) { if (c.t > t) break; s = c.surface; }
  return s;
}

/** As surfaceAt, but undefined when the records leave it open: on the way between two surfaces, or long after the last record. */
export function knownSurface(r: Records, agent: string, t: number): string | undefined {
  const l = of(r.surfaces, agent), i = l.findLastIndex((c) => c.t <= t), c = l[i];
  if (!l.length) return 'nauvis';
  return c && (t <= c.until || (i === l.length - 1 && t - c.until <= NOW)) ? c.surface : undefined;
}

type Work = Pos & { t: number; agent: string; kind: Kind; surface: string; ms: number; label: string; attack: boolean };
type Spent = { t: number; kind: Kind; ms: number; call: Call };

/** Each call of an agent with the time it took: from the end of the call before, so that thinking belongs to the call it led to. */
function charge(r: Records, agent: string, at: number): { spent: Spent[]; work: Work[] } {
  const calls = of(r.calls, agent).filter((c) => c.end <= at).sort((a, b) => a.end - b.end), spent: Spent[] = [], work: Work[] = [];
  const tasks = of(r.tasks, agent).filter((t) => t.end <= at).sort((a, b) => a.start - b.start), answers = of(r.answers, agent).filter((a) => a.t <= at).sort((a, b) => a.t - b.t);
  let ti = 0, ai = 0, prev: number | undefined;
  for (const c of calls) {
    while (ti + 1 < tasks.length && tasks[ti + 1]!.start <= c.start) ti++;
    while (ai < answers.length && answers[ai]!.t <= c.end) ai++;
    const task = tasks[ti], last = answers[ai - 1], attack = last && c.end - last.t <= ATTACK ? last : undefined;
    const goal = (task && task.start <= c.start && task.end >= c.start ? task.goal : '').replace(/^You are \w+, one of the players[^\n]*\n/, '').replace(/^Your order was withdrawn[^\n]*\n/, '');
    let kind = c.kind, place = c.at;
    if (c.tool === 'fight' && !attack && (goal.startsWith('Combat role') || /\b(nest|strike|creep)\b/.test(goal.slice(0, 900)))) kind = 'nest';
    if (attack && kind === 'move' && place && dist(place, attack) <= 60) kind = 'keep'; // the way to an attack
    if (/^(Rebuild first|Turrets come first)/.test(goal) && kind !== 'nest' && kind !== 'other') {
      kind = 'keep';
      place ??= goal.slice(0, 400).includes(' round ') ? point(goal.split(' round ')[1]) : undefined;
    }
    const ms = Math.max(0, Math.min(c.end - (prev ?? c.start), Math.max(THINK, c.end - c.start + MIN)));
    prev = Math.max(prev ?? 0, c.end);
    spent.push({ t: c.end, kind, ms, call: c });
    if (WORK.includes(kind) && place) work.push({ ...place, t: c.end, agent, kind, surface: surfaceAt(r, agent, c.end), ms, label: c.label, attack: c.tool === 'fight' });
  }
  for (const a of answers) work.push({ x: a.x, y: a.y, t: a.t, agent, kind: 'keep', surface: a.surface, ms: 0, label: 'attack answered', attack: true });
  return { spent, work: work.sort((a, b) => a.t - b.t) };
}

// ----- repeats -----

/** Times, sorted: work of one agent within MERGE of its last one is the same time. */
function times(list: { t: number; agent: string }[]): { t: number; agent: string }[] {
  const last = new Map<string, number>();
  return list.filter((w) => { const l = last.get(w.agent); last.set(w.agent, w.t); return l === undefined || w.t - l > MERGE; });
}
const countBy = (list: string[]): [string, number][] => {
  const n = new Map<string, number>();
  for (const s of list) n.set(s, (n.get(s) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]);
};
const median = (l: number[]): number => { const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return Math.round(s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2); };

export type KnownNest = Nest & { tiles: number; direction: string; ageMin: number; by?: string };
export type Repeat = {
  /** undefined: the same failure, wherever it happened. */
  kind?: Kind; surface: string; at?: Pos; what: string; n: number; byAgent: [string, number][]; perHour: number[]; minutes: number; deaths: number;
  /** Times an agent answered an attack or fought there. */
  attacks: number; /** Only for a place with attacks; empty: none known to the agents. */ nests?: KnownNest[];
};

/** A call that named its arguments wrong says nothing about the game. */
const MISUSE = /^(bad arguments|name one )/;
const plain = (reason: string): string => reason.replace(/\s+/g, ' ').replace(/[a-z]+(-[a-z0-9]+)+ at (?=-?\d)/g, 'THING at ').replace(/-?\d+(\.\d+)?/g, '#').replace(/(#, )+#/g, '#').slice(0, 80);

function repeatsOf(r: Records, all: Map<string, { spent: Spent[]; work: Work[] }>, at: number): Repeat[] {
  const since = at - REPEAT_HOURS * HOUR, inside = (t: number) => t >= since && t < at, out: Repeat[] = [];
  const cell = (p: Pos) => `${Math.floor(p.x / CELL)},${Math.floor(p.y / CELL)}`;
  const counted = (list: { t: number; agent: string }[]) => {
    const ts = times(list), perHour = Array<number>(REPEAT_HOURS).fill(0);
    for (const w of ts) perHour[Math.floor((w.t - since) / HOUR)]!++;
    return { n: ts.length, byAgent: countBy(ts.map((w) => w.agent)), perHour };
  };
  const byPlace = (a: string, b: string) => { const [p, q] = [a.split(',').map(Number), b.split(',').map(Number)]; return p[0]! - q[0]! || p[1]! - q[1]!; }; // equally busy cells: a fixed order
  const groups = new Map<string, Map<string, Work[]>>(), cellsOf = new Map<Repeat, string[]>();
  for (const w of [...all.values()].flatMap((a) => a.work).filter((w) => inside(w.t)).sort((a, b) => a.t - b.t)) {
    const key = `${w.kind} ${w.surface}`, cells = groups.get(key) ?? new Map<string, Work[]>();
    groups.set(key, cells);
    push(cells, cell(w), w);
  }
  for (const cells of groups.values()) {
    // the busiest cell takes its neighbours, then the next one that is left
    for (const c of [...cells.keys()].sort((a, b) => cells.get(b)!.length - cells.get(a)!.length || byPlace(a, b))) {
      if (!cells.has(c)) continue;
      const [cx, cy] = c.split(',').map(Number) as [number, number], took: string[] = [], ws: Work[] = [];
      for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) { const k = `${cx + i},${cy + j}`, l = cells.get(k); if (l) { took.push(k); ws.push(...l); cells.delete(k); } }
      ws.sort((a, b) => a.t - b.t);
      const { kind, surface } = ws[0]!;
      const g: Repeat = { kind, surface, at: { x: median(ws.map((w) => w.x)), y: median(ws.map((w) => w.y)) }, what: countBy(ws.map((w) => w.label)).slice(0, 3).map(([l]) => l).join(', '), ...counted(ws),
        minutes: ws.reduce((s, w) => s + w.ms, 0) / MIN, deaths: 0, attacks: times(ws.filter((w) => w.attack)).length };
      cellsOf.set(g, took);
      out.push(g);
    }
  }
  const fails = new Map<string, { t: number; agent: string; ms: number; text: string }[]>();
  for (const [agent, a] of all) for (const s of a.spent) {
    if (inside(s.t) && s.call.fail !== undefined && !MISUSE.test(s.call.fail)) push(fails, `${s.call.tool}: ${plain(s.call.fail)}`, { t: s.t, agent, ms: s.ms, text: `${s.call.tool}: ${s.call.fail}` });
  }
  for (const f of fails.values()) {
    f.sort((a, b) => a.t - b.t);
    out.push({ surface: '', what: f.at(-1)!.text, ...counted(f), minutes: f.reduce((s, x) => s + x.ms, 0) / MIN, deaths: 0, attacks: 0 });
  }
  const repeats = out.filter((g) => g.n >= 2);
  for (const d of r.deaths) { // each one once: for the kind of work that took the most minutes there
    if (!d.at || !inside(d.t)) continue;
    const c = cell(d.at), surface = surfaceAt(r, d.agent, d.t - 30_000), there = repeats.filter((g) => g.surface === surface && cellsOf.get(g)?.includes(c));
    if (there.length) there.reduce((a, b) => (b.minutes > a.minutes ? b : a)).deaths++;
  }
  return repeats.sort((a, b) => Math.round(b.minutes) - Math.round(a.minutes) || b.deaths - a.deaths || b.n - a.n);
}

// ----- nests -----

type Sighting = NestLook['nests'][number] & { by?: string };
/** Whether the team saw, after this sighting, that most of the nest is gone. A look that does not list a nest does not say so: it lists only the six worst. */
const isGone = (r: Records, surface: string, n: Sighting, at: number): boolean =>
  r.gone.filter((g) => g.surface === surface && g.t > n.seen && g.t <= at && dist(g, n) <= GONE_TILES).length * 2 >= n.spawners + n.worms;
/** The nests known at a time on a surface, each at its last sighting. */
function nestsAt(r: Records, surface: string, at: number): Sighting[] {
  let known: Sighting[] = [];
  for (const l of r.nests.filter((l) => l.t <= at && (l.by ? surfaceAt(r, l.by, l.t) : l.surface) === surface).sort((a, b) => a.t - b.t)) {
    if (l.all) { known = l.nests.map((n) => ({ ...n })); continue; }
    known = known.filter((n) => !l.nests.some((m) => dist(m, n) < SAME_NEST));
    known.push(...l.nests.map((n) => ({ ...n, by: l.by })));
  }
  return known.filter((n) => !isGone(r, surface, n, at));
}

const units = (n: Nest): string => `${n.spawners} spawner${n.spawners === 1 ? '' : 's'}, ${n.worms} worm${n.worms === 1 ? '' : 's'}`;
const nearest = (known: Sighting[], from: Pos, at: number): KnownNest[] => known.filter((n) => n.spawners > 0 && dist(n, from) <= NEST_FAR) // worms alone send nobody
  .sort((a, b) => dist(a, from) - dist(b, from)).slice(0, 2)
  .map((n) => ({ x: Math.round(n.x), y: Math.round(n.y), spawners: n.spawners, worms: n.worms, tiles: Math.round(dist(n, from)), direction: direction(from, n), ageMin: Math.max(0, Math.round((at - n.seen) / MIN)), ...(n.by ? { by: n.by } : {}) }));

// ----- the goal and its number -----

/** then: about the start of the hour; now: a look of the last NOW minutes; last: the last look of the hour when it is older. Each with the time of its look. */
export type GoalNumber = { order: string; what: string; then?: string; now?: string; last?: string };
export type OrderFact = { id: string; given: number; text: string; minutes: number; end?: { t: number; how: string } };

/** The open ones first, the one worked last before the others: the first is what the agent is at now. Then those that are over, by the work of this hour. */
function ordersOf(r: Records, agent: string, at: number): OrderFact[] {
  const told = new Map<string, { t: number; how: string }>(), spent = new Map<string, number>(), worked = new Map<string, number>();
  for (const x of r.reports) if (x.agent === agent && x.t <= at) told.set(x.id, { t: x.t, how: `reported ${x.status}` });
  for (const t of of(r.tasks, agent)) {
    const id = /from the owner's side: "(p\d+):/.exec(t.goal)?.[1];
    if (id && t.end <= at) worked.set(id, Math.max(worked.get(id) ?? 0, t.end));
    if (id && t.end <= at && t.end > at - HOUR) spent.set(id, (spent.get(id) ?? 0) + (t.end - Math.max(t.start, at - HOUR)) / MIN);
  }
  return [...r.orders.values()].filter((o) => o.to === agent && o.t <= at).flatMap((o) => {
    const gone = r.removed.get(o.id), said = told.get(o.id), end = gone !== undefined && gone <= at && (!said || gone < said.t) ? { t: gone, how: 'withdrawn or closed' } : said;
    if (!spent.has(o.id) && end) return []; // over, and no work of this hour
    return [{ id: o.id, given: o.t, text: o.text, minutes: spent.get(o.id) ?? 0, ...(end ? { end } : {}) }];
  }).sort((a, b) => Number(!!a.end) - Number(!!b.end) || (a.end ? 0 : (worked.get(b.id) ?? 0) - (worked.get(a.id) ?? 0)) || Math.round(b.minutes) - Math.round(a.minutes) || b.given - a.given);
}

/** The value at the start of the hour (the last look before it, at most an hour older, else the first one in it) and at its end. Nothing when no look shows it. */
function thenAndNow(looks: { t: number; v: string }[], at: number): { then?: string; now?: string; last?: string } | undefined {
  const start = at - HOUR, end = looks.filter((l) => l.t >= start && l.t <= at).at(-1), say = (x: { t: number; v: string }) => `${x.v} (${hm(x.t)})`;
  const then = looks.filter((l) => l.t < start && l.t >= start - HOUR).at(-1) ?? looks.find((l) => l.t >= start && l.t <= at);
  if (!then) return undefined;
  return { ...(end && end.t - then.t < MIN ? {} : { then: say(then) }), ...(end ? { [at - end.t <= NOW ? 'now' : 'last']: say(end) } : {}) };
}

/** What people call an item, and its name in the production window. */
const CALLED: [RegExp, string][] = ([
  ['(automation|logistic|military|chemical|production|utility|space|metallurgic)[ -](?:science[ -]packs?|science|packs?)', '$1-science-pack'],
  ...Object.entries({ red: 'automation', green: 'logistic', blue: 'chemical', purple: 'production', yellow: 'utility' }).map(([c, n]) => [`${c} (?:science packs?|science|packs?)`, `${n}-science-pack`]),
  ['green circuits?', 'electronic-circuit'], ['red circuits?', 'advanced-circuit'], ['blue circuits?|processors?|processing units?', 'processing-unit'],
  ['plastic(?: bars?)?', 'plastic-bar'], ['steel(?: plates?)?', 'steel-plate'], ['batteries', 'battery'], ['(iron|copper) (ore|plate)s?', '$1-$2'], ['(rocket|solid) fuel', '$1-fuel'],
] as [string, string][]).map(([a, b]) => [new RegExp(`(?<![\\w-])(?:${a})(?![\\w-])`, 'g'), b]);

const PLANET = '(?:nauvis|vulcanus|gleba|fulgora|aquilo)', NUM = '\\d+(?:,\\d{3})*(?:\\.\\d+)?', ITEM = '([a-z]+(?:-[a-z0-9]+)+|coal|stone|sulfur|battery|pipe|rail)', PER = '(?:a|per) minute';
const WHERE = `(?: (?:made )?(?:on|for|in) ${PLANET}| in the (?:main )?base)*`, OVER = '(?: ?(?:over|above|at|to|at least|more than))?';
/** "60 ITEM a minute", or "ITEM from 15 to 60 a minute", with nothing after it that makes it a part of what is made ("from the field at", "reach the labs", "more"). */
const RATE = new RegExp(`(?:(?:look_production shows|${PLANET} makes) )?(?:${OVER} ?${NUM} (?:or more )?${ITEM}${WHERE} ${PER}|${ITEM}(?: packs)?${WHERE}(?: (?:is|are|runs?|makes?|made))?${WHERE}[,:]?(?: from ${NUM})?${OVER} ${NUM}(?: packs)? ${PER})${WHERE}` +
  '(?=$|[,:)]| \\(| (?:and|without|with nobody|with no hand|by itself|by robots|in look_production|(?:for|over) \\d+ min))', 'g');
/** Between "goal" and its rate stand only such words; else the rate may belong to something else. */
const FILLER = new RegExp(`^(?:[ ,:=]|for the next hour|until it is reached|you decide the steps|stays|is|now|at home|on ${PLANET})*$`);

/** The one rate an order has as its goal: an item, and the planet when the goal names it. Anything unclear, or a second one: undefined. */
function rateGoal(text: string): { item: string; planet?: string } | undefined {
  const found: { item: string; planet?: string }[] = [], marked = /\b(?:goals?|aim|target)\b|(?<!well )\bdone(?= ?[=:]| when)/g;
  const read = (rest: string, list: boolean, before: string): boolean => { // false: a rate that cannot be read for certain
    const left = rest.replace(RATE, (all: string, a: string | undefined, b: string | undefined, i: number) => {
      const lead = rest.slice(0, i);
      if (!(FILLER.test(lead) || (list && /(?:^|[,:=)]|\band|\bwhen|\bis) ?$/.test(lead)))) return all;
      const planet = new RegExp(PLANET).exec(all)?.[0] ?? before;
      found.push({ item: (a ?? b)!, ...(planet ? { planet } : {}) });
      return '';
    });
    return !/\d[^.;]*\b(?:a|per|each|every) minute\b|\/ ?min\b/.test(left);
  };
  const sentences = text.split(/[.;!?](?=\s|$)/), goals = sentences.flatMap((s) => { const m = [...s.matchAll(marked)][0]; return m ? [{ s, m }] : []; });
  for (const { s, m } of goals) {
    if (!read(s.slice(m.index + m[0].length), m[0] === 'done', new RegExp(`\\bon (${PLANET}),? (?:your|the) (?:next )?$`).exec(s.slice(0, m.index))?.[1] ?? '')) return undefined;
  }
  if (!goals.length) {
    for (const s of sentences) { const m = /(?:^|[:,)]|\bthen) ?(?:make|raise|bring) /.exec(s); if (m && !read(s.slice(m.index + m[0].length), false, '')) return undefined; }
  }
  return new Set(found.map((f) => f.item)).size === 1 && new Set(found.map((f) => f.planet).filter(Boolean)).size <= 1 ? { item: found[0]!.item, ...found.find((f) => f.planet) } : undefined;
}

const SPOT = `(?:[ ,:]|at|near|round|on ${PLANET}|(?:at|on) the [a-z]+(?: [a-z]+)?)*? ?(-?\\d+), ?(-?\\d+)`;
/** The one nest an order is to clear: "clear the nest at", "next nest:", "Done = the nest at ... is gone". One that is only mentioned (keep away, supply the strike there) is none. */
function nestGoal(text: string): (Pos & { planet?: string }) | undefined {
  const forms = [
    `(?:^|[.:,)] ?|\\bthen )(?:clear|kill|destroy) (?:the |that )?nest${SPOT}`,
    `(?:\\b(?:next|now)|\\bgoal|\\byour work is)(?:[ ,:]|target|goal|on ${PLANET}|is|you decide the steps|the|a|young|big|stone)*\\bnest${SPOT}`,
    `(?<!well )\\bdone (?:=|when) (?:the )?nest${SPOT} (?:is )?(?:gone|dead)`,
  ].flatMap((f) => [...text.matchAll(new RegExp(f + `(?: ?,? on (${PLANET}))?(?! (?:is|are) (?:gone|dead))`, 'g'))]);
  const spots = forms.map((m) => ({ x: Number(m[1]), y: Number(m[2]), planet: m[3] ?? new RegExp(PLANET).exec(m[0])?.[0] }));
  const first = spots[0];
  if (!first || spots.some((s) => dist(s, first) > SAME_NEST)) return undefined;
  const planet = spots.find((s) => s.planet)?.planet;
  return { x: first.x, y: first.y, ...(planet ? { planet } : {}) };
}

type Look = { t: number; v: string };
/** The number of an order with the looks that showed it, only when it is certain: its text has one goal with a number (a rate of one item, or one nest) and the agent's own looks on that planet show it. A rate has one for each window it was looked at with, the last one first. */
function looksAt(r: Records, agent: string, at: number, o: OrderFact): { what: string; looks: Look[] }[] {
  const text = CALLED.reduce((s, [a, b]) => s.replace(a, b), o.text.toLowerCase().replace(/\s+/g, ' ')), rate = rateGoal(text), nest = nestGoal(text);
  if (!rate === !nest) return [];
  // a planet the goal names, else the one the order begins with, else where its agent was: an order is for that planet (board.ts)
  const was = knownSurface(r, agent, o.given), names: string[] = text.match(new RegExp(`\\b${PLANET}\\b`, 'g')) ?? [];
  const planet = (rate ?? nest)!.planet ?? new RegExp(`^(?:now )?(${PLANET})[,:]`).exec(text)?.[1] ?? (names.length && !names.includes(was ?? '') ? undefined : was);
  if (!planet) return [];
  if (nest) {
    const seen = r.nests.filter((l) => l.by === agent && l.t <= at && knownSurface(r, agent, l.t) === planet).sort((a, b) => a.t - b.t).flatMap((l) => {
      const n = l.nests.filter((n) => dist(n, nest) < SAME_NEST).sort((a, b) => dist(a, nest) - dist(b, nest))[0];
      return n ? [{ n, t: n.seen, v: units(n) }] : [];
    });
    const last = seen.at(-1);
    if (last) {
      const all = last.n.spawners + last.n.worms, gone = r.gone.filter((g) => g.surface === planet && g.t > last.t && g.t <= at && dist(g, last.n) <= GONE_TILES);
      if (gone.length) seen.push({ n: last.n, t: Math.max(...gone.map((g) => g.t)), v: gone.length >= all ? 'gone' : `${gone.length} of its ${all} buildings gone` });
    }
    return [{ what: `nest near ${nest.x},${nest.y} on ${planet}`, looks: seen }];
  }
  const looks = of(r.made, agent).filter((l) => l.t <= at && knownSurface(r, agent, l.t) === planet).sort((a, b) => a.t - b.t);
  const item = [rate!.item, rate!.item.replace(/s$/, '')].find((i) => looks.some((l) => i in l.perMinute));
  if (!item) return [];
  const shown = looks.filter((l) => item in l.perMinute); // an item the look leaves out is not zero: the list is cut
  // the same window (1m, 10m, ...) then and now, else the two cannot be compared; the one looked at last goes first
  return [...new Set(shown.map((l) => l.frame).reverse())].map((frame) => ({ what: `${item} made per minute on ${planet} (window ${frame})`, looks: shown.filter((l) => l.frame === frame).map((l) => ({ t: l.t, v: String(l.perMinute[item]!) })) }));
}
const numberOf = (r: Records, agent: string, at: number, o: OrderFact): GoalNumber | undefined =>
  best(looksAt(r, agent, at, o).flatMap((n): GoalNumber[] => { const values = thenAndNow(n.looks, at); return values ? [{ order: o.id, what: n.what, ...values }] : []; }));
/** The first that is known then and now, else then and later, else any. */
const best = (l: GoalNumber[]): GoalNumber | undefined => l.find((n) => n.then && n.now) ?? l.find((n) => n.then && n.last) ?? l[0];

// ----- the facts -----

export type AgentHour = { agent: string; orders: OrderFact[]; given: number; number?: GoalNumber; minutes: Record<Kind, number>; noRecord: number; cut: number; deaths: number };
export type Facts = {
  at: number; hour: AgentHour[]; repeats: Repeat[];
  /** Calls of the last hours refused for a wrong argument, per agent. */ misuse: [string, number][];
  /** Stretches without any record of an agent: the counts are too low there. */ holes: { agent: string; from: number; to: number }[];
};

function hourOf(r: Records, agent: string, at: number, spent: Spent[]): AgentHour {
  const minutes = { build: 0, keep: 0, nest: 0, carry: 0, look: 0, move: 0, other: 0 } as Record<Kind, number>, inside = (t: number) => t >= at - HOUR && t < at;
  const mine = spent.filter((s) => inside(s.t));
  for (const s of mine) minutes[s.kind] += Math.min(s.ms, s.t - (at - HOUR)) / MIN;
  const orders = ordersOf(r, agent, at), open = orders.filter((o) => !o.end), number = best((open.length ? open : orders).slice(0, 3).flatMap((o) => numberOf(r, agent, at, o) ?? []));
  return { agent, orders, given: [...r.orders.values()].filter((o) => o.to === agent && inside(o.t)).length, ...(number ? { number } : {}), minutes,
    noRecord: Math.max(0, 60 - Object.values(minutes).reduce((a, b) => a + b, 0)), cut: mine.filter((s) => s.call.cut).length, deaths: r.deaths.filter((d) => d.agent === agent && inside(d.t)).length };
}

function holesOf(r: Records, agent: string, at: number): Facts['holes'] {
  const out: Facts['holes'] = [], since = at - REPEAT_HOURS * HOUR;
  let upTo = since;
  for (const c of [...of(r.calls, agent), ...of(r.tasks, agent)].filter((c) => c.end > since && c.start < at && c.end <= at).sort((a, b) => a.start - b.start)) {
    if (c.start - upTo > HOLE) out.push({ agent, from: upTo, to: c.start });
    upTo = Math.max(upTo, c.end);
  }
  if (at - upTo > HOLE) out.push({ agent, from: upTo, to: at });
  return out;
}

/** The facts of the hour that ends at `at` (ms), for these agents; the repeats are those of the whole team. Nothing recorded later is used. */
export function facts(r: Records, agents: string[], at: number): Facts {
  const team = [...new Set([...r.calls.keys(), ...r.answers.keys(), ...agents])].sort(), all = new Map(team.map((a) => [a, charge(r, a, at)]));
  const repeats = repeatsOf(r, all, at), known = new Map<string, Sighting[]>();
  for (const g of repeats) {
    if (!g.at || !g.attacks) continue;
    if (!known.has(g.surface)) known.set(g.surface, nestsAt(r, g.surface, at));
    g.nests = nearest(known.get(g.surface)!, g.at, at);
  }
  const wrong = team.map((a): [string, number] => [a, all.get(a)!.spent.filter((s) => s.t >= at - REPEAT_HOURS * HOUR && MISUSE.test(s.call.fail ?? '')).length]);
  return { at, hour: agents.map((a) => hourOf(r, a, at, all.get(a)!.spent)), repeats, misuse: wrong.filter(([, n]) => n), holes: team.flatMap((a) => holesOf(r, a, at)) };
}

/** The open orders of the lead and the players at a time, the newest first; to: whom each is for. */
export const openOrders = (r: Records, at: number): { id: string; to: string; t: number; text: string }[] =>
  [...r.orders.values()].filter((o) => o.t <= at && !((r.removed.get(o.id) ?? Infinity) <= at) && !r.reports.some((x) => x.id === o.id && x.agent === o.to && x.t <= at)).sort((a, b) => b.t - a.t);

/** Where the agent knows a nest to be, on the surface it is on. */
export const nestsKnown = (r: Records, agent: string, at: number): Pos[] => nestsAt(r, surfaceAt(r, agent, at), at).map((n) => ({ x: Math.round(n.x), y: Math.round(n.y) }));

/** Every "x,y" in a text. */
export const pointsIn = (text: string): Pos[] => [...text.matchAll(/(-?\d+(?:\.\d+)?), ?(-?\d+(?:\.\d+)?)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
/** Building this near (tiles) to a place a step names is work on that step. */
const STEP_TILES = 40;
/** Whether the agent began a step since then: it built or fought at a place the step names, or called a tool the step names, and that did not fail. */
export function begunSince(r: Records, agent: string, step: string, from: number, at: number): boolean {
  const places = pointsIn(step), tools: string[] = step.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [];
  return of(r.calls, agent).some((c) => c.start >= from && c.end <= at && c.fail === undefined && !c.cut
    && (tools.includes(c.tool.replace(/^tool /, '')) || ((c.kind === 'build' || c.kind === 'nest') && !!c.at && places.some((p) => dist(p, c.at!) <= STEP_TILES))));
}

// ----- one number, to be read again later -----

/** goal: the number of the goal; place: agent minutes an hour the team spends on this kind of work there; fail: times an hour the same failure came; own: the agent's own minutes an hour of a kind; deaths: its own, an hour. */
export type Gauge = { k: 'goal'; what: string } | { k: 'place'; kind: Kind; surface: string; x: number; y: number } | { k: 'fail'; tool: string; reason: string } | { k: 'own'; kind: Kind } | { k: 'deaths' };
/** A place with its neighbours (CELL): work this near its middle is work there. */
const GAUGE_TILES = 60;
/** A window shorter than this says nothing (ms). */
const GAUGE_MIN = 5 * MIN;

/** A value of the goal's number as one figure: a rate, or how many buildings of a nest are left. */
export function figure(text: string): number | undefined {
  const nest = /^(\d+) spawners?, (\d+) worms?/.exec(text), part = /^(\d+) of its (\d+) buildings gone/.exec(text), n = parseFloat(text);
  return nest ? Number(nest[1]) + Number(nest[2]) : part ? Number(part[2]) - Number(part[1]) : /^gone/.test(text) ? 0 : Number.isNaN(n) ? undefined : n;
}

/** The gauge over the time from `from` to `at`, an hour of it. Undefined: nobody can tell, such as a goal nobody looked at since. */
export function gauge(r: Records, agent: string, g: Gauge, from: number, at: number): number | undefined {
  const hours = (at - from) / HOUR, inside = (t: number) => t >= from && t < at;
  if (at - from < GAUGE_MIN) return undefined;
  if (g.k === 'goal') {
    const n = ordersOf(r, agent, at).slice(0, 3).flatMap((o) => looksAt(r, agent, at, o)).find((n) => n.what === g.what);
    const seen = (n?.looks ?? []).filter((l) => inside(l.t)).flatMap((l) => figure(l.v) ?? []);
    return !seen.length ? undefined : /^nest /.test(g.what) ? seen.at(-1) : seen.reduce((a, b) => a + b, 0) / seen.length; // a rate: the mean of the looks in this time
  }
  if (g.k === 'deaths') return r.deaths.filter((d) => d.agent === agent && inside(d.t)).length / hours;
  if (![...r.calls.values()].some((l) => l.some((c) => inside(c.end)))) return undefined; // no record is not "none"
  if (g.k === 'own') return charge(r, agent, at).spent.filter((s) => s.kind === g.kind && inside(s.t)).reduce((sum, s) => sum + Math.min(s.ms, s.t - from), 0) / MIN / hours;
  const all = [...new Set([...r.calls.keys(), ...r.answers.keys()])].map((a) => charge(r, a, at));
  if (g.k === 'fail') return times(all.flatMap((a, i) => a.spent.filter((s) => inside(s.t) && s.call.tool === g.tool && s.call.fail !== undefined && plain(s.call.fail) === plain(g.reason)).map((s) => ({ t: s.t, agent: String(i) })))).length / hours;
  return all.flatMap((a) => a.work).filter((w) => w.kind === g.kind && w.surface === g.surface && inside(w.t) && dist(w, g) <= GAUGE_TILES).reduce((sum, w) => sum + Math.min(w.ms, w.t - from), 0) / MIN / hours;
}

// ----- as text -----

const hm = (t: number): string => new Date(t).toISOString().slice(11, 16);
const day = (t: number): string => `${new Date(t).toISOString().slice(8, 10)}. ${hm(t)}`;
const age = (min: number): string => (min < 120 ? `seen ${min} min ago` : Number.isFinite(min) ? `seen ${Math.round(min / 60)} hours ago` : 'seen at an unknown time');

export const numberLine = (h: AgentHour): string => (h.number ? `${h.number.what} (order ${h.number.order}): then ${h.number.then ?? 'unknown'}, ${h.number.last ? `last seen ${h.number.last}` : `now ${h.number.now ?? 'unknown'}`}` : 'unknown');
const timeLine = (h: AgentHour): string => [...Object.entries(h.minutes).map(([k, m]) => `${TITLE[k as Kind]} ${Math.round(m)}`), `no record ${Math.round(h.noRecord)}`].join('; ');

export function repeatLines(g: Repeat, i: number, label = `${i + 1}.`): string[] {
  const where = g.at ? `${TITLE[g.kind!]} at ${g.surface === 'nauvis' ? '' : `${g.surface} `}${g.at.x},${g.at.y} (${short(g.what, 70)})` : `the same failure (${short(g.what, 110)})`;
  const out = [`${label} ${where}: ${Math.round(g.minutes)} agent min, ${g.deaths} deaths; ${g.n} times (${g.byAgent.map(([a, n]) => `${a} ${n}`).join(', ')}); per hour ${g.perHour.join(' ')}`];
  if (g.nests) {
    out.push(`   attacks answered ${g.attacks} times; nearest nests the agents know: ` + (g.nests.map((n) => `${n.x},${n.y}, ${n.tiles} tiles ${n.direction}, ${units(n)}, ${age(n.ageMin)}${n.by ? ` by ${n.by}` : ''}`).join('; ') || 'unknown'));
  }
  return out;
}

function tailLines(f: Facts, agent?: string): string[] {
  const n = f.misuse.reduce((s, [, k]) => s + k, 0), mine = agent ? f.misuse.find(([a]) => a === agent)?.[1] ?? 0 : 0;
  const holes = f.holes.slice(0, 6).map((h) => `${h.agent} ${hm(h.from)} to ${hm(h.to)}`).join(', ') + (f.holes.length > 6 ? ` and ${f.holes.length - 6} more` : '');
  return [`- calls refused for a wrong argument, not counted above: ${n} by the team${agent ? `, ${mine} by ${agent}` : ''}`, ...(f.holes.length ? [`- no records, so the counts are too low: ${holes}`] : [])];
}

const REPEATS = `REPEATS of the last ${REPEAT_HOURS} hours, whole team, largest cost first (per hour: oldest first)`;

/** One agent's sheet. */
export function agentLines(f: Facts): string[] {
  const h = f.hour[0]!, repeats = f.repeats.slice(0, 6).flatMap((g, i) => repeatLines(g, i));
  return [
    `FACTS for ${h.agent}, ${day(f.at - HOUR)} to ${hm(f.at)} UTC, from the records`, '', 'GOAL',
    ...h.orders.slice(0, 3).map((o) => `- order ${o.id}, given ${day(o.given)}, ${o.end ? `${o.end.how} ${hm(o.end.t)}` : 'still stands'}, ${Math.round(o.minutes)} min of finished work in this hour: ${short(o.text, 190)}`),
    ...(!h.orders.length ? ['- no order in this hour'] : h.orders[0]!.end ? ['- no open order now'] : []),
    `- its number: ${numberLine(h)}`, `- orders given in this hour: ${h.given}`, '',
    'TIME, minutes of 60 (thinking belongs to the call it led to)', `- ${timeLine(h)}`, `- calls cut short by an alarm or a new order: ${h.cut}; own deaths: ${h.deaths}`, '',
    REPEATS, ...(repeats.length ? repeats : ['- none']), ...tailLines(f, h.agent),
  ].slice(0, MAX_LINES);
}

/** The team's sheet: a goal and a time line for each agent, and more of the repeats. */
export function teamLines(f: Facts): string[] {
  const repeats = f.repeats.slice(0, 10).flatMap((g, i) => repeatLines(g, i));
  return [
    `FACTS for the team, ${day(f.at - HOUR)} to ${hm(f.at)} UTC, from the records`, '', 'GOALS',
    ...f.hour.map((h) => { const o = h.orders.find((o) => o.id === h.number?.order) ?? h.orders[0]; return `- ${h.agent}: ${o ? `order ${o.id}: ${short(o.text, 110)}` : 'no order in this hour'}; its number: ${numberLine(h)}`; }), '',
    'TIME, minutes of 60', ...f.hour.map((h) => `- ${h.agent}: ${timeLine(h)}; deaths ${h.deaths}`), '',
    REPEATS, ...(repeats.length ? repeats : ['- none']), ...tailLines(f),
  ].slice(0, MAX_LINES);
}
