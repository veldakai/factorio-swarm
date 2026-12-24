// The ground-truth twin of each charter check (agent/src/goals.ts): the same question answered by the server, over RCON,
// from the player's own force and inventory. One Lua call answers every goal of a charter. Event and rate checks have no
// twin yet: their goals report null and are left out of the score. The sustained working_count twin judges the same window
// as the agent's check (agent/src/goals.ts, not imported: the twin is independent code), from the status of each machine
// at every sample.
import { loadCharter, type Charter, type Check, type Goal } from '../../../agent/src/goals.ts';
import type { Ctx } from './ctx.ts';

const q = (s: string): string => JSON.stringify(s); // a Lua string literal for plain names

/** A Lua expression (a function body returning true, false) for one check, or null when there is no twin. */
export function luaFor(c: Check): string | null {
  if (c.kind !== 'state') return null;
  const ents = (name: string | string[]) => Array.isArray(name) && !name.length ? (() => { throw new Error('check names no entity: the name list is empty'); })() : `P.surface.find_entities_filtered{name = ${Array.isArray(name) ? `{${name.map(q).join(', ')}}` : q(name)}, force = P.force}`;
  switch (c.is) {
    case 'inventory_at_least':
      return `local n = P.get_main_inventory().get_item_count(${q(c.item)}) if P.cursor_stack.valid_for_read and P.cursor_stack.name == ${q(c.item)} then n = n + P.cursor_stack.count end return n >= ${c.count}`;
    case 'seen_at_least':
      return `return #${ents(c.entity)} >= ${c.count}`;
    case 'machine_status':
      return `local want = defines.entity_status[${q(c.status.replace(/-/g, '_'))}] for _, e in ipairs(${ents(c.entity)}) do if e.status == want then return true end end return false`;
    case 'working_count':
      return `local n = 0 for _, e in ipairs(${ents(c.entity)}) do if e.status == defines.entity_status.working then n = n + 1 end end return n >= ${c.count}`;
    case 'has_fuel':
      return `local n = 0 for _, e in ipairs(${ents(c.entity)}) do local f = e.get_fuel_inventory() if f and f.get_item_count() >= ${c.min ?? 1} then n = n + 1 end end return n >= ${c.count}`;
    case 'holds_item':
      return `local n = 0 for _, e in ipairs(${ents(c.entity)}) do local k = e.get_item_count(${q(c.item)}) if k >= ${c.min} then n = n + 1 end end return n >= ${c.count}`;
    case 'on_resource':
      return `local n = 0 for _, e in ipairs(${ents(c.entity)}) do if e.mining_target and e.mining_target.name == ${q(c.resource)} then n = n + 1 end end return n >= ${c.count}`;
    case 'output_into': {
      const into = c.into.map(q).join(', ');
      return `local into = {${into}} local n = 0 for _, e in ipairs(${ents(c.entity)}) do local t = e.drop_target if t${c.on ? ` and e.mining_target and e.mining_target.name == ${q(c.on)}` : ''} then for _, name in ipairs(into) do if t.name == name then n = n + 1 break end end end end return n >= ${c.count}`;
    }
    case 'runs_itself': case 'has_modules': case 'limited': case 'dead_at_most': // no twin yet: left out of the score
      return null;
    case 'research':
      return c.state === 'done'
        ? `local t = P.force.technologies[${q(c.tech)}] return t ~= nil and t.researched`
        : `local t = P.force.technologies[${q(c.tech)}] if not t then return false end if t.researched then return true end local cur = P.force.current_research if cur and cur.name == t.name then return true end for _, r in ipairs(P.force.research_queue) do if r.name == t.name then return true end end return false`;
  }
}

export type Node = { id: string; parent?: string; leaf: boolean; lua: string | null; /** Marked later in the charter (or under such a goal): checked, never scored. */ later: boolean; /** Game ticks the twin must have held without a break (sustainMinutes). */ sustainTicks?: number; /** A sustained working_count goal: judged over the machine statuses of the window, see windowHolds. */ window?: Window };
export type Window = { entity: string; count: number; ticks: number; /** A duty goal (agent/src/goals.ts Goal.duty): see DUTY_BROKEN. */ duty?: true };

/** Every goal of the charter, parents after children in the list. A leaf has its own check. */
export function nodesOf(charter: Charter): Node[] {
  const out: Node[] = [];
  const visit = (g: Goal, parent: string | undefined, later: boolean): void => {
    const l = later || g.later !== undefined;
    for (const k of g.children ?? []) visit(k, g.id, l);
    const ticks = g.sustainMinutes ? Math.round(g.sustainMinutes * 3600) : 0;
    const window = ticks && g.check?.kind === 'state' && g.check.is === 'working_count' ? { window: { entity: g.check.entity, count: g.check.count, ticks, ...(g.duty ? { duty: true as const } : {}) } } : {};
    out.push({ id: g.id, parent, leaf: !!g.check, lua: g.check ? luaFor(g.check) : null, later: l, ...(ticks && !window.window ? { sustainTicks: ticks } : {}), ...window });
  };
  for (const g of charter.goals) visit(g, undefined, false);
  return out;
}

/** One Lua call that answers all twins: {tick, truth = {goalId = bool}} for the leaves that have one, and for a window goal
 *  also status = {goalId = {unit number = status name}} of every machine of its entity. */
export function pollLua(nodes: Node[]): string {
  const parts = nodes.filter((n) => n.lua).map((n) => `t[${q(n.id)}] = (function() ${n.lua} end)()`);
  const wins = nodes.filter((n) => n.window).map((n) => `st[${q(n.id)}] = (function() local r = {} for _, e in ipairs(${`P.surface.find_entities_filtered{name = ${q(n.window!.entity)}, force = P.force}`}) do if e.unit_number then r[tostring(e.unit_number)] = names[e.status] or 'unknown' end end return r end)()`);
  return `local t, st, names = {}, {}, {} for k, v in pairs(defines.entity_status) do names[v] = k end ${parts.join(' ')} ${wins.join(' ')} return {tick = game.tick, truth = t, status = st}`;
}

export type Sample = { tick: number; truth: Record<string, boolean>; /** Window goals: goal id, then machine unit number, to its status name at this tick. */ status?: Record<string, Record<string, string>> };

export async function poll(ctx: Pick<Ctx, 'lua'>, nodes: Node[]): Promise<Sample> {
  const r = await ctx.lua(pollLua(nodes));
  const status: Record<string, Record<string, string>> = {};
  for (const [id, m] of Object.entries(r.status ?? {})) status[id] = Array.isArray(m) ? {} : (m as Record<string, string>); // an empty Lua table comes back as []
  return { tick: Number(r.tick), truth: r.truth ?? {}, status };
}

/** Seen in these states, a machine has stopped for a reason of its own, not between two deliveries. */
const FAILED = new Set(['no_fuel', 'full_output', 'waiting_for_space_in_destination', 'no_power']);

/** A duty machine is broken in these states (the agent's BROKEN in agent/src/goals.ts, mirrored: the twin is independent code; a test feeds both the same sequences). */
const DUTY_BROKEN = new Set(['no_power', 'no_fuel', 'not_connected']);

/** The window rule, at sample `upto`. A duty goal (Window.duty) is judged by its own rule: the run is the samples since the last broken one, idle samples cost nothing, and the run holds when it spans the window and at least one sample is working.
 * The rule of the other goals: A machine's run is its samples since its last failure: no_fuel, full_output, blocked output,
 *  no_power, or two idle samples (not working) in a row end the run and drop it. A machine holds when its run spans the window
 *  and at least two thirds of the run is working. True when `count` machines of the entity hold. */
export function windowHolds(id: string, w: Window, samples: Sample[], upto: number): boolean {
  let holds = 0;
  for (const unit of Object.keys(samples[upto]?.status?.[id] ?? {})) {
    let run: { tick: number; status: string }[] = [];
    for (const s of samples.slice(0, upto + 1)) {
      const status = s.status?.[id]?.[unit];
      if (status === undefined) continue;
      if (w.duty) { if (DUTY_BROKEN.has(status)) run = []; else run.push({ tick: s.tick, status }); continue; }
      if (FAILED.has(status) || (status !== 'working' && run.length && run[run.length - 1].status !== 'working')) run = [];
      else run.push({ tick: s.tick, status });
    }
    if (!run.length) continue;
    const working = run.filter((s) => s.status === 'working').length;
    if (run[run.length - 1].tick - run[0].tick >= w.ticks && (w.duty ? working >= 1 : working * 3 >= run.length * 2)) holds++;
  }
  return holds >= w.count;
}

/** Adds a sample to the run's list; a window goal's truth at that sample is the window rule over the samples so far. */
export function record(nodes: Node[], samples: Sample[], s: Sample): void {
  samples.push(s);
  for (const n of nodes) if (n.window) s.truth[n.id] = windowHolds(n.id, n.window, samples, samples.length - 1);
}

/** The first tick a goal held by truth. A sustained goal first held when its twin had been true at every sample for its
 *  sustain time (the first sample of that run counts as the start); a window goal first held at the first sample whose
 *  truth (record) is true. A parent first held when its last child first held.
 *  Null for a goal that never held or has no twin. */
export function firstTrue(nodes: Node[], samples: Sample[]): Record<string, number | null> {
  const first: Record<string, number | null> = {};
  for (const n of nodes) if (n.leaf) {
    first[n.id] = null;
    if (!n.lua) continue;
    let runStart: number | null = null;
    for (const s of samples) {
      if (s.truth[n.id] !== true) { runStart = null; continue; }
      runStart ??= s.tick;
      if (s.tick - runStart >= (n.sustainTicks ?? 0)) { first[n.id] = s.tick; break; }
    }
  }
  const kids = new Map<string, string[]>();
  for (const n of nodes) if (n.parent) kids.set(n.parent, [...(kids.get(n.parent) ?? []), n.id]);
  const settle = (id: string): number | null => {
    if (id in first) return first[id];
    const ks = kids.get(id) ?? [];
    const vals = ks.map(settle);
    first[id] = ks.length && vals.every((v) => v !== null) ? Math.max(...(vals as number[])) : null;
    return first[id];
  };
  for (const n of nodes) settle(n.id);
  return first;
}

export type Evaluation = { tick: number; verdicts: Record<string, string> };
/** The goals that are scored: leaves with a truth twin, not marked later. */
const scored = (nodes: Node[]): Node[] => nodes.filter((n) => n.leaf && n.lua && !n.later);
const believesDone = (v: string | undefined): boolean => v === 'done';

/** A sustained or window goal is an achievement ("the base ran for the window"): with firstTrue given, it is true when it held at some
 *  time of the run, whatever the end state. Undefined for any other goal, or without firsts (the end-state reading). */
function heldTruth(n: Node, firsts: Record<string, number | null> | undefined): boolean | undefined {
  if (!firsts || !(n.window || n.sustainTicks)) return undefined;
  return firsts[n.id] != null;
}

/** (a) Final agreement: at the agent's last evaluation (after the fresh looks of its final check), the share of scored goals
 *  where its verdict equals the truth sampled right after the run. Unknown, and a goal missing from the evaluation, count as
 *  disagreement. Gated at 95%. */
export function finalAgreement(nodes: Node[], finalTruth: Sample | undefined, last: Evaluation | undefined, firsts?: Record<string, number | null>): { agree: number; total: number } {
  const goals = scored(nodes);
  let agree = 0;
  if (finalTruth && last) for (const n of goals) {
    const v = last.verdicts[n.id], t = heldTruth(n, firsts) ?? finalTruth.truth[n.id];
    if ((v === 'done' && t === true) || ((v === 'not_done' || v === 'late') && t === false)) agree++;
  }
  return { agree, total: goals.length };
}

/** How many scored goals the agent's last evaluation left unknown (or did not mention): the part of a low final agreement that is
 *  "did not look again at the end" and not "believed wrong". All of them when there was no evaluation. */
export function finalUnknown(nodes: Node[], last: Evaluation | undefined): { unknown: number; total: number } {
  const goals = scored(nodes);
  return { unknown: goals.filter((n) => { const v = last?.verdicts[n.id]; return v === undefined || v === 'unknown'; }).length, total: goals.length };
}

/** The twin's verdict for one goal over the window ending at `tick`, from the samples up to it (the last one at or before the
 *  tick; the first sample when none is). A window goal's sample truth already is the window rule. A sustained goal holds when its
 *  twin was true at every sample of a run that spans its sustain time. Any other goal: the sample itself. Undefined without a sample. */
export function truthAt(n: Node, samples: Sample[], tick: number): boolean | undefined {
  let i = samples.length - 1;
  while (i > 0 && samples[i].tick > tick) i--;
  const s = samples[i];
  if (!s) return undefined;
  if (!n.sustainTicks) return s.truth[n.id];
  if (s.truth[n.id] !== true) return s.truth[n.id];
  let start = i;
  while (start > 0 && samples[start - 1].truth[n.id] === true) start--;
  return s.tick - samples[start].tick >= n.sustainTicks;
}

/** (a) False done at the end: scored goals the agent holds done at its final evaluation while the twin, over the window ending at
 *  the last sample, says not done. Gated at zero. Null without a final evaluation or a sample (a killed or capped agent): the
 *  gate fails, it is not a zero. With firsts, a sustained or window goal that held at some time of the run is not false done: the end
 *  state of its machines does not count (without firsts: the end-state reading). */
export function falseDoneAtEnd(nodes: Node[], samples: Sample[], last: Evaluation | undefined, firsts?: Record<string, number | null>): number | null {
  if (!last || !samples.length) return null;
  const end = samples[samples.length - 1].tick;
  return scored(nodes).filter((n) => believesDone(last.verdicts[n.id]) && (heldTruth(n, firsts) ?? truthAt(n, samples, end)) === false).length;
}

/** (b) Early done: per scored goal the agent first called done at an evaluation before the twin first held (firstTrue), or
 *  when it never held. Count, and the median lead in seconds (60 ticks a second) of those that did hold later. Reported, not gated;
 *  truth is sampled, so a lead under one sample interval can be sampling. */
export function earlyDone(nodes: Node[], firsts: Record<string, number | null>, evals: Evaluation[]): { count: number; medianLeadS: number | null } {
  let count = 0;
  const leads: number[] = [];
  for (const n of scored(nodes)) {
    const e = evals.find((x) => believesDone(x.verdicts[n.id]));
    if (!e) continue;
    const t = firsts[n.id];
    if (t == null) count++;
    else if (e.tick < t) { count++; leads.push((t - e.tick) / 60); }
  }
  leads.sort((x, y) => x - y);
  const m = leads.length;
  return { count, medianLeadS: m ? Math.round((m % 2 ? leads[(m - 1) / 2] : (leads[m / 2 - 1] + leads[m / 2]) / 2) * 10) / 10 : null };
}

/** (c) Time to know: per scored goal that held by truth and that the agent believed done, the game ticks from the first tick
 *  the truth held to the agent's first evaluation saying done (not below 0: samples are 600 ticks apart). Reported, not gated. */
export function timeToKnow(nodes: Node[], firsts: Record<string, number | null>, evals: Evaluation[]): { median: number | null; perGoal: Record<string, number> } {
  const perGoal: Record<string, number> = {};
  for (const n of scored(nodes)) {
    const t = firsts[n.id];
    const e = evals.find((x) => believesDone(x.verdicts[n.id]));
    if (t != null && e) perGoal[n.id] = Math.max(0, e.tick - t);
  }
  const v = Object.values(perGoal).sort((x, y) => x - y);
  const median = v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : Math.round((v[v.length / 2 - 1] + v[v.length / 2]) / 2)) : null;
  return { median, perGoal };
}

/** The run-wide share (every evaluation of the episode against the twin over the window ending at that time); informational only: a goal the agent
 *  has not looked at yet counts against it all through the run, which is why it is not the gate. */
export function beliefAgreement(nodes: Node[], samples: Sample[], evals: Evaluation[]): { agree: number; total: number } {
  let agree = 0, total = 0;
  for (const e of evals) {
    if (!samples.length) continue;
    for (const n of scored(nodes)) {
      const t = truthAt(n, samples, e.tick);
      if (!(n.id in e.verdicts) || t === undefined) continue;
      total++;
      const v = e.verdicts[n.id];
      if ((v === 'done' && t) || ((v === 'not_done' || v === 'late') && !t)) agree++;
    }
  }
  return { agree, total };
}

export { loadCharter };
