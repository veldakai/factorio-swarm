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
      return `local into = {${into}} local n = 0 for _, e in ipairs(${ents(c.entity)}) do local t = e.drop_target if t then for _, name in ipairs(into) do if t.name == name then n = n + 1 break end end end end return n >= ${c.count}`;
    }
    case 'research':
      return c.state === 'done'
        ? `local t = P.force.technologies[${q(c.tech)}] return t ~= nil and t.researched`
        : `local t = P.force.technologies[${q(c.tech)}] if not t then return false end if t.researched then return true end local cur = P.force.current_research if cur and cur.name == t.name then return true end for _, r in ipairs(P.force.research_queue) do if r.name == t.name then return true end end return false`;
  }
}

export type Node = { id: string; parent?: string; leaf: boolean; lua: string | null };

/** Every goal of the charter, parents after children in the list. A leaf has its own check. */
export function nodesOf(charter: Charter): Node[] {
  const out: Node[] = [];
  const visit = (g: Goal, parent?: string): void => {
    for (const k of g.children ?? []) visit(k, g.id);
    out.push({ id: g.id, parent, leaf: !!g.check, lua: g.check ? luaFor(g.check) : null });
  };
  for (const g of charter.goals) visit(g);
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

/** The first tick each goal held by truth (leaves from their own sample, a parent when all its children held at once is not
 *  required: it first held when its last child first held); null for a goal that never held or has no twin. */
export function firstTrue(nodes: Node[], samples: Sample[]): Record<string, number | null> {
  const first: Record<string, number | null> = {};
  for (const n of nodes) if (n.leaf) {
    first[n.id] = n.lua ? (samples.find((s) => s.truth[n.id] === true)?.tick ?? null) : null;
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

/** Belief agreement: over every evaluation of every leaf goal that has a twin, the share where the agent's verdict equals
 *  the truth at that time (the latest sample at or before the evaluation). Unknown is always a disagreement. */
export type Evaluation = { tick: number; verdicts: Record<string, string> };
export function beliefAgreement(nodes: Node[], samples: Sample[], evals: Evaluation[]): { agree: number; total: number } {
  let agree = 0, total = 0;
  for (const e of evals) {
    const s = [...samples].reverse().find((x) => x.tick <= e.tick) ?? samples[0];
    if (!s) continue;
    for (const n of nodes) {
      if (!n.leaf || !n.lua || !(n.id in e.verdicts) || !(n.id in s.truth)) continue;
      total++;
      const v = e.verdicts[n.id];
      if ((v === 'done' && s.truth[n.id]) || ((v === 'not_done' || v === 'late') && !s.truth[n.id])) agree++;
    }
  }
  return { agree, total };
}

export { loadCharter };
