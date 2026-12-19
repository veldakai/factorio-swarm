// The ground-truth twin of each charter check (agent/src/goals.ts): the same question answered by the server, over RCON,
// from the player's own force and inventory. One Lua call answers every goal of a charter. Event and rate checks have no
// twin yet: their goals report null and are left out of the score.
import { loadCharter, type Charter, type Check, type Goal } from '../../../agent/src/goals.ts';
import type { Ctx } from './ctx.ts';

const q = (s: string): string => JSON.stringify(s); // a Lua string literal for plain names

/** A Lua expression (a function body returning true, false) for one check, or null when there is no twin. */
export function luaFor(c: Check): string | null {
  if (c.kind !== 'state') return null;
  const ents = (name: string) => `P.surface.find_entities_filtered{name = ${q(name)}, force = P.force}`;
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
    case 'research':
      return c.state === 'done'
        ? `local t = P.force.technologies[${q(c.tech)}] return t ~= nil and t.researched`
        : `local t = P.force.technologies[${q(c.tech)}] if not t then return false end if t.researched then return true end local cur = P.force.current_research if cur and cur.name == t.name then return true end for _, r in ipairs(P.force.research_queue) do if r.name == t.name then return true end end return false`;
  }
}

export type Node = { id: string; parent?: string; leaf: boolean; lua: string | null; /** Marked later in the charter (or under such a goal): checked, never scored. */ later: boolean; /** Game ticks the twin must have held without a break (sustainMinutes). */ sustainTicks?: number };

/** Every goal of the charter, parents after children in the list. A leaf has its own check. */
export function nodesOf(charter: Charter): Node[] {
  const out: Node[] = [];
  const visit = (g: Goal, parent: string | undefined, later: boolean): void => {
    const l = later || g.later !== undefined;
    for (const k of g.children ?? []) visit(k, g.id, l);
    out.push({ id: g.id, parent, leaf: !!g.check, lua: g.check ? luaFor(g.check) : null, later: l, ...(g.sustainMinutes ? { sustainTicks: Math.round(g.sustainMinutes * 3600) } : {}) });
  };
  for (const g of charter.goals) visit(g, undefined, false);
  return out;
}

/** One Lua call that answers all twins: {tick, truth = {goalId = bool}} for the leaves that have one. */
export function pollLua(nodes: Node[]): string {
  const parts = nodes.filter((n) => n.lua).map((n) => `t[${q(n.id)}] = (function() ${n.lua} end)()`);
  return `local t = {} ${parts.join(' ')} return {tick = game.tick, truth = t}`;
}

export type Sample = { tick: number; truth: Record<string, boolean> };

export async function poll(ctx: Pick<Ctx, 'lua'>, nodes: Node[]): Promise<Sample> {
  const r = await ctx.lua(pollLua(nodes));
  return { tick: Number(r.tick), truth: r.truth ?? {} };
}

/** The first tick a goal held by truth. A sustained goal first held when its twin had been true at every sample for its
 *  sustain time (the first sample of that run counts as the start). A parent first held when its last child first held.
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

/** (a) Final agreement: at the agent's last evaluation (after the fresh looks of its final check), the share of scored goals
 *  where its verdict equals the truth sampled right after the run. Unknown, and a goal missing from the evaluation, count as
 *  disagreement. Gated at 95%. */
export function finalAgreement(nodes: Node[], finalTruth: Sample | undefined, last: Evaluation | undefined): { agree: number; total: number } {
  const goals = scored(nodes);
  let agree = 0;
  if (finalTruth && last) for (const n of goals) {
    const v = last.verdicts[n.id], t = finalTruth.truth[n.id];
    if ((v === 'done' && t === true) || ((v === 'not_done' || v === 'late') && t === false)) agree++;
  }
  return { agree, total: goals.length };
}

/** (b) False done: the number of times the agent held a goal as done while the server said not done, at an evaluation whose
 *  neighbouring truth samples (the last one before and the first one after) are both not true. A goal latched done that
 *  later became untrue counts too. Evaluations in a row on one goal count once. Gated at zero. */
export function falseDone(nodes: Node[], samples: Sample[], evals: Evaluation[]): number {
  let count = 0;
  const open = new Set<string>();
  for (const e of evals) {
    const before = [...samples].reverse().find((s) => s.tick <= e.tick);
    const after = samples.find((s) => s.tick >= e.tick);
    for (const n of scored(nodes)) {
      const bad = believesDone(e.verdicts[n.id]) && (before ?? after)?.truth[n.id] === false && (after ?? before)?.truth[n.id] === false;
      if (bad && !open.has(n.id)) count++;
      if (bad) open.add(n.id); else if (n.id in e.verdicts) open.delete(n.id);
    }
  }
  return count;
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

/** The run-wide share (every evaluation of the episode against the truth of that time); informational only: a goal the agent
 *  has not looked at yet counts against it all through the run, which is why it is not the gate. */
export function beliefAgreement(nodes: Node[], samples: Sample[], evals: Evaluation[]): { agree: number; total: number } {
  let agree = 0, total = 0;
  for (const e of evals) {
    const s = [...samples].reverse().find((x) => x.tick <= e.tick) ?? samples[0];
    if (!s) continue;
    for (const n of scored(nodes)) {
      if (!(n.id in e.verdicts) || !(n.id in s.truth)) continue;
      total++;
      const v = e.verdicts[n.id];
      if ((v === 'done' && s.truth[n.id]) || ((v === 'not_done' || v === 'late') && !s.truth[n.id])) agree++;
    }
  }
  return { agree, total };
}

export { loadCharter };
