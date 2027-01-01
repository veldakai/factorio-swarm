// The planner rung: owns the goal tree of a run. From the charter (intent), the tree with states, a summary of what the look
// Memory knows, the calculator's numbers, recent task outcomes, the owner's rules and the budget left, one model call returns the
// updated tree, the next tasks and the looks wanted. Code decides when it runs (planDue) and whether the answer is acceptable
// (validatePlan); the model decides what. Off unless swarm agent run is given --planner.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import type { Memory, Clock } from '../../rig/src/memory.ts';
import { plan as calcPlan, formatPlan, techCost, type Plan } from '../../rig/src/calc.ts';
import { loadGameData } from '../../rig/src/gamedata.ts';
import { costUsd, priceFor, type Budget, type Usage } from './budget.ts';
import { entityNames, loadCharter, TICKS_PER_HOUR, type Charter, type Goal, type Results } from './goals.ts';
import { toModelError, ModelError } from './model.ts';
import { defaultTools } from './tools.ts';
import type { Span, Tracer } from './trace.ts';

export const PLANNER_MODEL = 'claude-opus-5-5';
export const PLANNER_CAP_USD_PER_HOUR = 0.5;
export const PLAN_INTERVAL_MINUTES = 10;
export const MAX_GOALS = 60;
export const MAX_DEPTH = 4;
export const MAX_TASKS = 3;
export const PLAN_MAX_TOKENS = 12_000;
export const PLAN_CALL_MS = 180_000;
const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** The looks the operator has (agent/src/tools.ts). A plan may ask for these before it can decide better. */
export const LOOKS = ['look_inventory', 'look_around', 'look_at', 'look_map', 'find_on_map', 'look_patch_richness', 'look_crafting', 'look_research', 'look_technologies', 'area_status'];

/** What no tool does yet. Fixed text; the tools themselves come from the registry (handsSection). */
export const NOT_POSSIBLE = [
  'routed pipes beyond a pump to a boiler',
  'belts around obstacles beyond two L routes',
  'combat',
  'trains',
  'construction and logistic bots',
];

/** What varies per call: whether a rate check can be read. Part of the user message. */
export const handsLimits = (rateReadable: boolean): string[] => [
  rateReadable ? 'A rate check is read from the production window (look_production) and can be worked on and checked.' : 'There is no production statistics look yet: a rate check always reads unknown, so a goal with a rate check must carry later.',
];

export type ToolSpec = { name: string; description: string };

/** The first sentence of a tool description, at most 160 characters. */
export function oneLine(description: string): string {
  const flat = description.replace(/\s+/g, ' ').trim();
  const m = /^.*?[.!?](?=\s|$)/.exec(flat);
  const first = m ? m[0] : flat;
  return first.length > 160 ? first.slice(0, 157) + '...' : first;
}

/** What the hands can do: every registered tool, sorted by name so the bytes do not change within a run, then what is not possible. */
export function handsSection(tools: ToolSpec[]): string {
  const lines = [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((t) => `- ${t.name}: ${oneLine(t.description)}`);
  return ['WHAT THE HANDS CAN DO (the operator\'s tools; plan with these, do not park a goal as later when a tool below does it):', ...lines,
    'NOT POSSIBLE YET (park goals that need these as later, with the reason): ' + NOT_POSSIBLE.join('; ') + '.'].join('\n');
}

// ---------- the answer ----------

export type PlanTask = { goal: string; reason: string; playbooks: string[] };
export type PlanLook = { look: string; why: string };
export type RawPlan = {
  goals: { id: string; title: string; kind: string; parent: string | null; check?: Record<string, unknown>; countNote?: string; later?: string; deadlineHours?: number; sustainMinutes?: number; duty?: boolean }[];
  drops: { id: string; reason: string }[];
  tasks: { goal: string; reason: string; playbooks: string[] }[];
  looks: PlanLook[];
  note: string;
};

const CHECK_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['state', 'rate'] },
    is: { type: 'string', enum: ['inventory_at_least', 'seen_at_least', 'machine_status', 'output_into', 'on_resource', 'has_fuel', 'holds_item', 'working_count', 'runs_itself', 'research'] },
    entity: { type: 'string' }, item: { type: 'string' }, resource: { type: 'string' }, tech: { type: 'string' }, status: { type: 'string' }, on: { type: 'string' },
    state: { type: 'string', enum: ['started', 'done'] },
    into: { type: 'array', items: { type: 'string' } },
    count: { type: 'number' }, min: { type: 'number' }, perMinute: { type: 'number' }, windowMinutes: { type: 'number' },
  },
  required: ['kind'],
  additionalProperties: false,
};

/** The JSON schema of the answer (structured outputs). A flat goal list with parent ids: no recursion, order is priority order. */
export const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    goals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' }, title: { type: 'string' }, kind: { type: 'string', enum: ['milestone', 'task'] },
          parent: { type: ['string', 'null'] }, check: CHECK_SCHEMA, countNote: { type: 'string' }, later: { type: 'string' }, deadlineHours: { type: 'number' }, sustainMinutes: { type: 'number' }, duty: { type: 'boolean' },
        },
        required: ['id', 'title', 'kind', 'parent'],
        additionalProperties: false,
      },
    },
    drops: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, reason: { type: 'string' } }, required: ['id', 'reason'], additionalProperties: false } },
    tasks: { type: 'array', items: { type: 'object', properties: { goal: { type: 'string' }, reason: { type: 'string' }, playbooks: { type: 'array', items: { type: 'string' } } }, required: ['goal', 'reason', 'playbooks'], additionalProperties: false } },
    looks: { type: 'array', items: { type: 'object', properties: { look: { type: 'string' }, why: { type: 'string' } }, required: ['look', 'why'], additionalProperties: false } },
    note: { type: 'string' },
  },
  required: ['goals', 'drops', 'tasks', 'looks', 'note'],
  additionalProperties: false,
};

// ---------- validation ----------

export type ValidateCtx = {
  /** The tree before this plan. */
  old: Goal[];
  results: Results;
  playbooks: Set<string>;
  looks?: Set<string>;
  /** True once a look can read production rates; until then a rate goal must be later. */
  rateReadable?: boolean;
  /** What the calculator needs, by machine ("stone-furnace") and by machine on a resource ("burner-mining-drill@iron-ore"). */
  required?: Map<string, number>;
};
export type Validated = { ok: true; goals: Goal[]; changed: boolean; tasks: PlanTask[]; looks: PlanLook[]; drops: { id: string; reason: string }[]; note: string; flags: { goal: string; reason: string }[] } | { ok: false; errors: string[] };

const flat = (gs: Goal[]): Goal[] => gs.flatMap((g) => [g, ...flat(g.children ?? [])]);
/** The tree without the fields that do not change what it means, for comparing two trees. */
const canon = (gs: Goal[]): unknown => gs.map((g) => ({ id: g.id, title: g.title, kind: g.kind, check: g.check ?? null, later: g.later ?? null, deadlineHours: g.deadlineHours ?? null, sustainMinutes: g.sustainMinutes ?? null, ...(g.duty ? { duty: true } : {}), children: canon(g.children ?? []) }));
// Fields each check reads. The model fills the others with zeros or empty strings when it can, so they are cut before the check is read.
const CHECK_FIELDS: Record<string, string[]> = {
  rate: ['kind', 'item', 'perMinute', 'windowMinutes'],
  inventory_at_least: ['kind', 'is', 'item', 'count'], seen_at_least: ['kind', 'is', 'entity', 'count'], machine_status: ['kind', 'is', 'entity', 'status'],
  output_into: ['kind', 'is', 'entity', 'into', 'count', 'on'], on_resource: ['kind', 'is', 'entity', 'resource', 'count'], has_fuel: ['kind', 'is', 'entity', 'count', 'min'],
  holds_item: ['kind', 'is', 'entity', 'item', 'min', 'count'], working_count: ['kind', 'is', 'entity', 'count'], runs_itself: ['kind', 'is', 'entity', 'count', 'item'], research: ['kind', 'is', 'tech', 'state'],
};
const OPTIONAL = ['min', 'on'];
// item is what a runs_itself machine makes: optional there, required by holds_item
const optional = (check: unknown, k: string) => OPTIONAL.includes(k) || (check === 'runs_itself' && k === 'item');
function normCheck(c: Record<string, unknown>): Record<string, unknown> {
  const keep = CHECK_FIELDS[c.kind === 'rate' ? 'rate' : String(c.is)];
  if (!keep) return c; // an unknown state word: left as it is, the loader names it
  const out: Record<string, unknown> = {};
  for (const k of keep) if (c[k] !== undefined && c[k] !== null && !(optional(c.is, k) && (c[k] === 0 || c[k] === ''))) out[k] = c[k];
  if (keep.includes('count') && !out.count) out.count = 1; // a count of zero or none means one entity: the model leaves it at 0 when the minimum carries the meaning
  return out;
}
/** The old tree as flat answer entries (parent ids), in tree order. */
function oldEntries(gs: Goal[], parent: string | null = null): RawPlan['goals'] {
  return gs.flatMap((g) => [{ id: g.id, title: g.title, kind: g.kind, parent, ...(g.check ? { check: g.check as unknown as Record<string, unknown> } : {}), ...(g.later ? { later: g.later } : {}), ...(g.deadlineHours !== undefined ? { deadlineHours: g.deadlineHours } : {}), ...(g.sustainMinutes !== undefined ? { sustainMinutes: g.sustainMinutes } : {}), ...(g.duty ? { duty: true } : {}) }, ...oldEntries(g.children ?? [], g.id)]);
}
const depthOf = (gs: Goal[]): number => gs.length ? 1 + Math.max(...gs.map((g) => depthOf(g.children ?? []))) : 0;
const str = (v: unknown) => typeof v === 'string' && v.trim().length > 0;

/**
 * Turns the model's answer into a valid tree or a list of reasons for rejecting it. The checks of every goal go through the same
 * loader a charter file goes through, so a goal the checker could not read never gets in. Guard rails, all in code:
 * ids unique and well formed, no cycles, no orphan parents, at most MAX_GOALS goals and MAX_DEPTH levels; a leaf has a check;
 * a rate check needs later (it cannot be read yet); a goal that was done stays, with its check unchanged; a goal that is gone must be
 * named in drops with a reason; tasks name leaves that exist and are not done and not later, at most MAX_TASKS, with known playbooks.
 */
export function validatePlan(raw: unknown, ctx: ValidateCtx): Validated {
  const errors: string[] = [];
  const bad = (m: string) => { if (errors.length < 12) errors.push(m); };
  const r0 = raw as Partial<RawPlan> | null;
  if (!r0 || typeof r0 !== 'object' || !Array.isArray(r0.goals) || !Array.isArray(r0.drops) || !Array.isArray(r0.tasks) || !Array.isArray(r0.looks)) return { ok: false, errors: ['the answer must be an object with goals, drops, tasks and looks lists'] };
  // Finished goals are read-only: they come from the old tree, whatever the answer holds about them. The answer carries only open goals.
  const doneIds = new Set(flat(ctx.old).filter((g) => ctx.results.get(g.id)?.status === 'done').map((g) => g.id));
  const r: RawPlan = { ...(r0 as RawPlan), goals: [...oldEntries(ctx.old).filter((e) => doneIds.has(e.id)), ...r0.goals.filter((g) => !doneIds.has(g?.id))] };
  if (!r.goals.length) bad('the tree is empty');
  if (r.goals.length > MAX_GOALS) bad(`the tree has ${r.goals.length} goals, the most allowed is ${MAX_GOALS}`);

  const byId = new Map<string, RawPlan['goals'][number]>();
  for (const g of r.goals) {
    if (!g || typeof g !== 'object' || !str(g.id) || !NAME.test(g.id)) { bad(`goal id ${JSON.stringify((g as any)?.id)} must be lowercase letters, digits and dashes`); continue; }
    if (byId.has(g.id)) { bad(`duplicate goal id "${g.id}"`); continue; }
    byId.set(g.id, g);
  }
  // parents: every parent exists, and walking up from any goal ends at the top (no cycle)
  for (const g of byId.values()) {
    if (g.parent !== null && g.parent !== undefined && !byId.has(g.parent)) bad(`goal "${g.id}" has the parent "${g.parent}" which is not in the tree`);
    const seen = new Set<string>();
    for (let c: string | null | undefined = g.id; c; c = byId.get(c)?.parent) {
      if (seen.has(c)) { bad(`goal "${g.id}" is part of a cycle through "${c}"`); break; }
      seen.add(c);
    }
  }
  if (errors.length) return { ok: false, errors };

  const build = (parent: string | null): Goal[] => r.goals!.filter((g) => (g.parent ?? null) === parent && byId.get(g.id) === g).map((g) => {
    const kids = build(g.id);
    const out: Goal = { id: g.id, title: g.title, kind: g.kind as Goal['kind'] };
    if (g.check) out.check = normCheck(g.check) as unknown as Goal['check'];
    if (g.later !== undefined && g.later !== '') out.later = g.later;
    if (g.deadlineHours !== undefined) out.deadlineHours = g.deadlineHours;
    if (g.sustainMinutes !== undefined) out.sustainMinutes = g.sustainMinutes;
    if (g.duty === true) out.duty = true;
    if (kids.length) out.children = kids;
    return out;
  });
  const goals = build(null);
  const flags: { goal: string; reason: string }[] = [];
  if (depthOf(goals) > MAX_DEPTH) bad(`the tree is ${depthOf(goals)} levels deep, the most allowed is ${MAX_DEPTH}`);
  for (const g of flat(goals)) {
    if (g.check?.kind === 'rate' && !g.later && !ctx.rateReadable) bad(`goal "${g.id}" has a rate check, which cannot be read yet: give it later (the reason)`);
    const want = ctx.required && g.check && !doneIds.has(g.id) ? requiredFor(g.check, ctx.required) : undefined;
    const have = (g.check as { count?: number } | undefined)?.count;
    if (want !== undefined && have !== undefined && Math.abs(have - want) > Math.max(1, Math.ceil(want * 0.2))) {
      const note = byId.get(g.id)?.countNote;
      if (str(note)) flags.push({ goal: g.id, reason: note!.slice(0, 200) });
      else bad(`goal "${g.id}" asks for ${have} but the calculator needs ${want}: use ${want}, or say why in countNote (a staged step)`);
    }
    if (g.duty && !(g.sustainMinutes !== undefined && g.check?.kind === 'state' && g.check.is === 'working_count')) bad(`goal "${g.id}": duty is true only with sustainMinutes on a working_count check`);
    if (g.check?.kind === 'event') bad(`goal "${g.id}": event checks are not available to the planner`);
    if (g.kind === 'task' && g.children?.length) bad(`goal "${g.id}" is a task with children: make it a milestone`);
  }
  // the loader is the one authority on what a goal and its check may look like
  if (!errors.length) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-'));
    try {
      fs.writeFileSync(path.join(dir, 'candidate.json'), JSON.stringify({ name: 'candidate', version: 1, text: 'candidate', profile: {}, goals }));
      loadCharter('candidate', dir);
    } catch (e) { bad((e as Error).message.replace(/^charter "candidate": /, '')); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  if (errors.length) return { ok: false, errors };

  // against the tree before: finished goals stay, a goal that goes is named with a reason
  const now = new Map(flat(goals).map((g) => [g.id, g]));
  const dropped = new Map<string, string>();
  for (const d of r.drops) {
    if (!d || !str(d.id) || !str(d.reason)) { bad('a drop needs an id and a reason'); continue; }
    dropped.set(d.id, d.reason);
  }
  for (const o of flat(ctx.old)) {
    const isDone = ctx.results.get(o.id)?.status === 'done';
    const n = now.get(o.id);
    if (n) {
      if (dropped.has(o.id)) bad(`goal "${o.id}" is both kept and dropped`);
      if (isDone) { // a finished goal keeps its own check, whatever the model wrote
        if (o.check) n.check = o.check; else delete n.check;
      }
    } else if (isDone) bad(`goal "${o.id}" is done and must stay in the tree`);
    else if (!dropped.has(o.id)) bad(`goal "${o.id}" is gone from the tree without a reason in drops`);
  }
  const oldIds = new Set(flat(ctx.old).map((g) => g.id));
  for (const id of dropped.keys()) if (!oldIds.has(id)) bad(`drop "${id}" is not a goal of the old tree`);

  const laterIds = new Set<string>();
  const markLater = (gs: Goal[], later: boolean) => gs.forEach((g) => { const l = later || !!g.later; if (l) laterIds.add(g.id); markLater(g.children ?? [], l); });
  markLater(goals, false);
  const tasks: PlanTask[] = [];
  if (r.tasks.length > MAX_TASKS) bad(`${r.tasks.length} tasks given, the most allowed is ${MAX_TASKS}`);
  for (const t of r.tasks.slice(0, MAX_TASKS)) {
    const g = now.get(t?.goal);
    if (!g) { bad(`task goal "${t?.goal}" is not in the tree`); continue; }
    if (g.children?.length) bad(`task goal "${g.id}" is not a leaf`);
    else if (laterIds.has(g.id)) bad(`task goal "${g.id}" is marked later`);
    else if (ctx.results.get(g.id)?.status === 'done') bad(`task goal "${g.id}" is already done`);
    if (!str(t.reason)) bad(`task for "${g.id}" has no reason`);
    const books = Array.isArray(t.playbooks) ? t.playbooks : [];
    for (const p of books) if (!ctx.playbooks.has(p)) bad(`task for "${g.id}" names the playbook "${p}", which does not exist`);
    tasks.push({ goal: g.id, reason: String(t.reason ?? '').trim().slice(0, 240), playbooks: [...new Set(books)] });
  }
  const looksOk = ctx.looks ?? new Set(LOOKS);
  for (const l of r.looks) if (!l || !looksOk.has(l.look)) bad(`look "${l?.look}" is not a look the operator has`);
  if (errors.length) return { ok: false, errors };
  const changed = JSON.stringify(canon(goals)) !== JSON.stringify(canon(ctx.old)) || dropped.size > 0;
  return { ok: true, goals, changed, tasks, looks: r.looks.map((l) => ({ look: l.look, why: String(l.why ?? '').slice(0, 160) })), drops: [...dropped].map(([id, reason]) => ({ id, reason })), flags, note: String(r.note ?? '').slice(0, 300) };
}

// ---------- when ----------

export type PlanEvent = 'start' | 'milestone_done' | 'task_blocked' | 'attempts_exhausted' | 'owner_instruction' | 'tick';

/**
 * Code decides when the planner runs: at the start, on a finished milestone, a blocked task, a goal out of attempts and an owner
 * instruction, always; otherwise (tick) only when intervalMinutes of game time have passed since the last plan. The start runs once.
 */
export function planDue(ev: PlanEvent, lastPlanTick: number | undefined, tick: number, intervalMinutes = PLAN_INTERVAL_MINUTES): boolean {
  if (ev === 'start') return lastPlanTick === undefined;
  if (ev !== 'tick') return true;
  return lastPlanTick === undefined || tick - lastPlanTick >= intervalMinutes * 3600;
}

// ---------- input ----------

export type TaskOutcome = { goal: string; status: 'done' | 'blocked' | 'goes_on' | 'capped' | 'ended'; reason: string };

/** What the look Memory knows, in a few lines: each kind with its age, and what was never looked at. Nothing else about the world. */
export function worldSummary(memory: Memory, tick: number): string {
  const now: Clock = { tick, wall: 0 };
  const age = (t: number) => `${((tick - t) / 3600).toFixed(1)} game min old`;
  const lines: string[] = [];
  const seen = (kind: string, key: string) => memory.recall<any>(kind, key, now);
  const inv = seen('inventory', 'me');
  lines.push(inv ? `inventory (${age(inv.tick)}${inv.stale ? ', stale' : ''}): ${(inv.value as { name: string; count: number }[]).map((i) => `${i.count} ${i.name}`).join(', ') || 'empty'}` : 'inventory: never looked at');
  const at = new Map<string, { n: number; fresh: number; status: Set<string>; newest: number }>();
  for (const k of memory.keys('at')) {
    const f = seen('at', k);
    if (!f?.value?.name) continue;
    const e = at.get(f.value.name) ?? { n: 0, fresh: 0, status: new Set<string>(), newest: -1 };
    e.n++; if (!f.stale) e.fresh++; if (f.value.status) e.status.add(f.value.status); e.newest = Math.max(e.newest, f.tick);
    at.set(f.value.name, e);
  }
  lines.push(at.size ? 'hovered entities: ' + [...at].map(([n, e]) => `${e.n} ${n} (${e.fresh} fresh; ${[...e.status].join('/') || 'no status'}; newest ${age(e.newest)})`).join('; ') : 'hovered entities: none looked at');
  let around = -1, aroundTick = -1;
  const names = new Map<string, number>();
  for (const k of memory.keys('around')) {
    const f = seen('around', k);
    if (!f) continue;
    if (f.tick > aroundTick) { aroundTick = f.tick; around = 1; names.clear(); for (const e of f.value.entities ?? []) names.set(e.name, (names.get(e.name) ?? 0) + 1); }
  }
  lines.push(around < 0 ? 'screen (look_around): never looked' : `screen (look_around, ${age(aroundTick)}): ${[...names].map(([n, c]) => `${c} ${n}`).join(', ') || 'nothing of note'}`);
  const tech = seen('technologies', 'me');
  lines.push(tech ? `research screen (${age(tech.tick)}): researching ${tech.value.current?.name ?? 'nothing'}; queue [${(tech.value.queue ?? []).join(', ')}]; ${tech.value.researched?.length ?? '?'} researched` : 'research screen: never looked at');
  for (const kind of ['map', 'richness']) {
    const ks = memory.keys(kind);
    if (!ks.length) { lines.push(`${kind}: never looked at`); continue; }
    const f = seen(kind, ks[ks.length - 1])!;
    lines.push(`${kind} (${ks.length} looks, newest ${age(f.tick)}): ${JSON.stringify(f.value).slice(0, 300)}`);
  }
  return lines.join('\n');
}

/** The calculator's count for what a check counts: drills on a resource, or all machines of that name; undefined when the plan has none. */
export function requiredFor(c: NonNullable<Goal['check']>, req: Map<string, number>): number | undefined {
  if (c.kind !== 'state') return undefined;
  if (c.is === 'on_resource') return req.get(c.entity + '@' + c.resource);
  if (c.is === 'output_into') return c.on ? req.get(c.entity + '@' + c.on) : undefined;
  if (c.is === 'has_fuel' || c.is === 'working_count' || c.is === 'seen_at_least') return req.get(entityNames(c)[0]);
  return undefined;
}

/** Machine counts the calculator needs for the targets and the rate goals (the larger when both name an item). */
export function calcRequirements(goals: Goal[], targets: Record<string, number> = {}, planFn?: (item: string, perMin: number) => Plan): Map<string, number> {
  const want = new Map<string, number>(Object.entries(targets));
  for (const g of flat(goals)) if (g.check?.kind === 'rate') want.set(g.check.item, Math.max(g.check.perMinute, want.get(g.check.item) ?? 0));
  const one = planFn ?? ((item, perMin) => calcPlan(loadGameData(), { [item]: perMin }, { machines: 'burner' }));
  const out = new Map<string, number>();
  const add = (k: string, n: number) => out.set(k, (out.get(k) ?? 0) + n);
  for (const [item, perMin] of want) {
    let p: Plan;
    try { p = one(item, perMin); } catch { continue; }
    for (const st of p.steps) add(st.machine, st.machines);
    for (const m of p.miners) { add(m.machine, m.count); add(m.machine + '@' + m.resource, m.count); }
  }
  return out;
}

/** Numbers from the calculator for every rate goal in the tree and for the profile's targets ({item: perMinute}); never asks the model for them. */
export function calcSummary(goals: Goal[], targets: Record<string, number> = {}, opts: { calc?: (item: string, perMin: number) => string } = {}): string {
  const want = new Map<string, number>(Object.entries(targets));
  for (const g of flat(goals)) if (g.check?.kind === 'rate') want.set(g.check.item, g.check.perMinute);
  const one = opts.calc ?? ((item, perMin) => formatPlan(calcPlan(loadGameData(), { [item]: perMin }, { machines: 'burner' })));
  const out: string[] = [];
  for (const [item, perMin] of want) {
    try { out.push(one(item, perMin).slice(0, 1800)); } catch (e) { out.push(`${item} ${perMin}/min: calculator refused: ${(e as Error).message.slice(0, 160)}`); }
  }
  for (const g of flat(goals)) {
    if (g.check?.kind === 'state' && g.check.is === 'research' && g.check.state === 'done') {
      try { const t = techCost(loadGameData(), g.check.tech, true); out.push(`research ${g.check.tech} with its prerequisites: ${Object.entries(t.packs).map(([p, n]) => `${n} ${p}`).join(', ')}, ${t.labSeconds} lab seconds`); } catch { /* unknown tech: no line */ }
    }
  }
  return out.length ? out.join('\n\n') : 'no rate goals or targets yet';
}

export type PlanInput = {
  charter: Charter;
  goals: Goal[];
  results: Results;
  tick: number;
  event: PlanEvent;
  world: string;
  calc: string;
  outcomes: TaskOutcome[];
  rules: string[];
  playbooks: { name: string; description: string }[];
  budget: { spent: number; cap: number };
  rateReadable?: boolean;
  /** Lines like "burner-mining-drill@iron-ore 4". */
  required?: string[];
  retry?: string[];
};

const tickMin = (t: number) => (t / 3600).toFixed(1);

/** The user message. Everything that varies is here; the system prompt stays the same bytes. */
export function buildPrompt(i: PlanInput): string {
  const tree: string[] = [];
  const finished: string[] = [];
  const walk = (gs: Goal[], parent: string, depth: number) => gs.forEach((g) => {
    const v = i.results.get(g.id);
    if (v?.status === 'done') { finished.push(`- ${g.id} (in ${parent || 'top'}): ${g.title}`); walk(g.children ?? [], g.id, depth + 1); return; }
    tree.push(JSON.stringify({ id: g.id, parent: parent || null, kind: g.kind, title: g.title, state: v ? `${v.status}: ${v.reason}` : 'not evaluated', ...(g.check ? { check: g.check } : {}), ...(g.later ? { later: g.later } : {}) }));
    walk(g.children ?? [], g.id, depth + 1);
  });
  walk(i.goals, '', 0);
  const profile = Object.entries(i.charter.profile).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join('\n');
  return [
    `TRIGGER: ${i.event}. Game time ${tickMin(i.tick)} minutes.`,
    `CHARTER ${i.charter.name} v${i.charter.version}:
${i.charter.text}
${profile}`,
    `OWNER RULES (active):
${i.rules.length ? i.rules.map((r) => `- ${r}`).join('\n') : '- none'}`,
    `HANDS (this run):
${handsLimits(!!i.rateReadable).map((l) => `- ${l}`).join('\n')}`,
    `FINISHED GOALS (read-only, kept for you; do not output them; you may name them as a parent):
${finished.join('\n') || '- none'}`,
    `OPEN GOALS (one per line, in priority order; empty means you build the tree):
${tree.join('\n') || '(empty)'}`,
    ...(i.required?.length ? [`CALCULATOR COUNTS (machines the targets need; a goal that counts these must use the number, or explain a staged step in countNote):\n${i.required.map((r) => `- ${r}`).join('\n')}`] : []),
    `WORLD (only what has been looked at):
${i.world}`,
    `CALCULATOR (exact figures, use them):
${i.calc}`,
    `RECENT TASK OUTCOMES (newest last):
${i.outcomes.length ? i.outcomes.slice(-8).map((o) => `- ${o.goal}: ${o.status}: ${o.reason.slice(0, 240)}`).join('\n') : '- none yet'}`,
    `PLAYBOOKS you may name per task:
${i.playbooks.length ? i.playbooks.map((p) => `- ${p.name}: ${p.description}`).join('\n') : '- none'}`,
    `LOOKS you may ask for: ${LOOKS.join(', ')}`,
    `BUDGET: $${i.budget.spent.toFixed(2)} of $${i.budget.cap.toFixed(2)} per hour spent on planning. Keep the answer short.`,
    ...(i.retry ? [`YOUR LAST ANSWER WAS REJECTED. Fix exactly these and answer again:
${i.retry.map((e) => `- ${e}`).join('\n')}`] : []),
  ].join('\n\n');
}

/** Byte-stable for one tool list: no dates, ids or counts. Everything that changes between calls is in the user message. */
export const plannerSystem = (tools: ToolSpec[]): string => [
  'You are the planner of an AI player in Factorio (Space Age) who plays through its own game client with keyboard and mouse. You own the goal tree of one run. An operator model works one task at a time from the tree; you do not play, you plan.',
  '',
  'Your answer is one JSON object (the schema is enforced): goals, drops, tasks, looks, note.',
  '',
  'GOALS. A flat list in priority order; parent is another goal id or null. Order within one parent is the order they should be worked in. A milestone has children and no check (it is done when all its children are). A task is a leaf and must carry a check. Ids are lowercase letters, digits and dashes. Keep the tree small: at most 60 goals, 4 levels. Split a goal that failed or blocked into smaller checkable steps; do not repeat it unchanged. Prefer a few milestones of 2 to 5 tasks each.',
  'Every leaf needs a check, and a check is one of these, nothing else:',
  '- state inventory_at_least {item, count}: the bag holds that many.',
  '- state seen_at_least {entity, count}: that many seen on screen (placed things).',
  '- state on_resource {entity, resource, count}: drills standing on that ore (hovered).',
  '- state output_into {entity, into:[names], count, on?}: drills whose output lands in a furnace or chest.',
  '- state has_fuel {entity, count, min?}, holds_item {entity, item, min, count}, working_count {entity, count}, machine_status {entity, status}: hovered machines in that condition. These are checked again at the end of the run.',
  '- state runs_itself {entity, count, item?}: that many of the machine (making item) get every ingredient, pack, fuel and ammunition by belt and inserter, nothing by hand; seen with look_by_hand. The check to use for automation.',
  '- state research {tech, state: started|done}.',
  '- rate {item, perMinute, windowMinutes}: production per minute. HANDS says whether it can be read yet; if not, a goal with a rate check must also carry later (the reason). A goal marked later is shown but never handed out and a run is complete without it.',
  'Every count, min, perMinute and windowMinutes is a number above 0. A goal that is true when something is absent or zero cannot be a check: leave it out.',
  'An agent only knows a goal is done by having looked, so the check must be something a look can show. Never use an inventory check for something its own milestone consumes (stone spent on a furnace no longer counts): check the outcome (placed, working) instead.',
  '',
  'FINISHED GOALS are read-only and are kept for you: do not output them. Output only open goals (the ones under OPEN GOALS, changed, split or new); a finished goal or open goal may be named as a parent. An open goal you leave out must be listed in drops with a reason, or the answer is invalid.',
  'COUNTS. CALCULATOR COUNTS gives the machines the targets need. A goal that counts one of them uses that number. A staged step with a different count says why in countNote.',
  '',
  'TASKS. The next one to three leaves to work, most important first, each with a one-line reason and the playbooks (from the list given) the operator should load for it, or none. Choose tasks that are not done, not later and not blocked by something that is unknown. Use the outcomes: a task that was blocked or ran out of steps needs a different approach or smaller pieces, not the same task again.',
  'LOOKS. List the looks (from the list given) whose result would let you plan better next time, with why. Leave it empty when nothing is missing. What the world summary does not show is unknown, not absent.',
  '',
  'Numbers come from the CALCULATOR section; copy its counts and rates, never estimate ratios yourself. Respect the charter profile and the owner rules; if a rule says what to do, do it. Respect WHAT THE HANDS CAN DO and NOT POSSIBLE YET below: plan with the tools listed, and park only what needs something not possible as later goals with the reason. Be honest: if the charter cannot be reached with today\'s hands, say so in note.',
  'note: one sentence on what you changed and why; empty if nothing changed.',
  '',
  handsSection(tools),
].join('\n');

/** The system prompt for the default tool set (the registry as the operator has it). */
export const PLANNER_SYSTEM = plannerSystem(defaultTools().specs());

// ---------- the model ----------

export type PlanReply = { text: string; stopReason: string; usage: Usage; model: string; stopDetails?: { category: string | null; explanation?: string | null } };
export interface PlanModel { readonly id: string; call(system: string, user: string, signal: AbortSignal): Promise<PlanReply> }

/** Opus 5.5, adaptive thinking, a JSON schema output, the system prompt cached, a refused request retried server side on the fallback. */
export class AnthropicPlanModel implements PlanModel {
  readonly id: string;
  private readonly client: Pick<Anthropic, 'beta'>;
  private readonly effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';

  constructor(o: { model?: string; client?: Pick<Anthropic, 'beta'>; effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' } = {}) {
    this.id = o.model ?? PLANNER_MODEL;
    this.client = o.client ?? new Anthropic({ timeout: PLAN_CALL_MS - 10_000 });
    this.effort = o.effort ?? 'medium';
  }

  async call(system: string, user: string, signal: AbortSignal): Promise<PlanReply> {
    let res;
    try {
      res = await this.client.beta.messages.create({
        model: this.id, max_tokens: PLAN_MAX_TOKENS,
        thinking: { type: 'adaptive' },
        output_config: { effort: this.effort, format: { type: 'json_schema', schema: PLAN_SCHEMA } },
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: user }],
        ...(priceFor(this.id).fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      }, { signal });
    } catch (e) { throw toModelError(e); }
    const u = res.usage;
    return {
      text: res.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join(''),
      stopReason: res.stop_reason ?? 'end_turn',
      usage: { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 },
      model: res.model,
      stopDetails: res.stop_details ? { category: res.stop_details.category, explanation: res.stop_details.explanation } : undefined,
    };
  }
}

// ---------- the planner ----------

export type PlanResult =
  | { kind: 'plan'; goals: Goal[]; changed: boolean; tasks: PlanTask[]; looks: PlanLook[]; drops: { id: string; reason: string }[]; note: string; costUsd: number }
  | { kind: 'skipped' | 'refused' | 'truncated' | 'rejected' | 'error'; reason: string; costUsd: number };

export type PlannerOptions = {
  model: PlanModel;
  /** The planner's own hourly cap: a Budget of its own, not the operator's. */
  budget: Budget;
  /** The agent's spend record (the operator's Budget): every plan call is added there too, so one cap and the Cost page cover both. */
  agentBudget?: Budget;
  memory: Memory;
  charter: Charter;
  tracer: Tracer;
  /** Active owner rules in words, oldest first. */
  rules?: () => string[];
  playbooks?: { name: string; description: string }[];
  intervalMinutes?: number;
  /** True once a look can read production rates (a rate goal then need not be later). */
  rateReadable?: boolean;
  /** Replaces the calculator's plan in tests. */
  planFn?: (item: string, perMin: number) => Plan;
  /** The operator's tools (name, description); default is the default registry. The system prompt is built from them once per planner. */
  tools?: ToolSpec[];
  /** Replaces the calculator text in tests. */
  calc?: (item: string, perMin: number) => string;
};
export type PlanContext = { goals: Goal[]; results: Results; outcomes: TaskOutcome[]; tick: number; /** The span the plan hangs under (the charter span). */ parent?: Span };

const capText = (t: string, n: number) => (t.length > n ? t.slice(0, n - 3) + '...' : t);

/** The goal list as one compact attribute: id, check kind, parent, later flag per goal ("id:kind<parent!"); at most 1500 characters. */
export function planGoals(goals: Goal[]): string {
  const parts: string[] = [];
  const walk = (gs: Goal[], parent: string) => gs.forEach((g) => {
    parts.push(`${g.id}:${g.check ? (g.check.kind === 'state' ? g.check.is : g.check.kind) : 'milestone'}<${parent || '-'}${g.later ? '!' : ''}`);
    walk(g.children ?? [], g.id);
  });
  walk(goals, '');
  return capText(parts.join(' '), 1500);
}

/** The most one call can cost: all output tokens and an input estimate of the prompt, at the model's own prices. */
export function worstCaseUsd(model: string, promptChars: number): number {
  return costUsd(model, { input: Math.ceil(promptChars / 3) + 1500, output: PLAN_MAX_TOKENS, cacheRead: 0, cacheWrite: 0 });
}

export class Planner {
  private readonly o: PlannerOptions;
  private readonly system: string;
  private lastTick: number | undefined;
  private lastRules = '';
  private hints = new Map<string, PlanTask>();
  /** Looks the last plan asked for. */
  wantedLooks: PlanLook[] = [];

  constructor(o: PlannerOptions) { this.o = o; this.system = o.tools ? plannerSystem(o.tools) : PLANNER_SYSTEM; this.lastRules = JSON.stringify(o.rules?.() ?? []); }

  due(ev: PlanEvent, tick: number): boolean { return planDue(ev, this.lastTick, tick, this.o.intervalMinutes); }

  /** True once when the owner's active rules differ from what the last plan saw. */
  ownerChanged(): boolean { return JSON.stringify(this.o.rules?.() ?? []) !== this.lastRules; }

  /** The reason and playbooks the last plan gave for this goal, if it named it. */
  hint(goal: string): PlanTask | undefined { return this.hints.get(goal); }

  async plan(ev: PlanEvent, ctx: PlanContext): Promise<PlanResult> {
    const o = this.o;
    const span = o.tracer.startSpan(`chat ${o.model.id}`, { ...(ctx.parent ? { parent: ctx.parent } : {}), kind: 'CLIENT', attributes: { 'gen_ai.operation.name': 'chat', 'gen_ai.system': 'anthropic', 'gen_ai.request.model': o.model.id, 'swarm.rung': 'planner', 'swarm.plan': true, 'swarm.trigger': ev, 'swarm.tick': ctx.tick, 'swarm.goals_before': flat(ctx.goals).length } });
    let cost = 0;
    const tok = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }; // over both attempts: the span is the whole plan
    const finish = (r: PlanResult): PlanResult => {
      span.setAttributes({ 'swarm.cost_usd': cost, 'swarm.outcome': r.kind, 'swarm.plan_outcome': r.kind === 'plan' ? 'accepted' : 'rejected', ...(r.kind === 'plan' ? { 'swarm.changed': r.changed, 'swarm.goals_after': flat(r.goals).length, 'swarm.tasks': r.tasks.length, 'swarm.note': r.note, 'swarm.plan_goals': planGoals(r.goals) } : { 'swarm.reason': r.reason.slice(0, 300) }) });
      span.setStatus(r.kind === 'plan' ? 'OK' : 'ERROR', r.kind === 'plan' ? undefined : r.reason.slice(0, 200));
      span.end();
      return r;
    };
    this.lastTick = ctx.tick; // also after a failure: a broken call is not retried every step
    this.lastRules = JSON.stringify(o.rules?.() ?? []);
    const required = calcRequirements(ctx.goals, (o.charter.profile.targets ?? {}) as Record<string, number>, o.planFn);
    const input: PlanInput = {
      required: [...required].map(([k, n]) => `${k} ${n}`),
      charter: o.charter, goals: ctx.goals, results: ctx.results, tick: ctx.tick, event: ev,
      world: worldSummary(o.memory, ctx.tick), calc: calcSummary(ctx.goals, (o.charter.profile.targets ?? {}) as Record<string, number>, { calc: o.calc }),
      outcomes: ctx.outcomes, rateReadable: o.rateReadable, rules: o.rules?.() ?? [], playbooks: o.playbooks ?? [], budget: { spent: o.budget.spent(), cap: o.budget.capUsdPerHour },
    };
    const vctx: ValidateCtx = { old: ctx.goals, results: ctx.results, playbooks: new Set((o.playbooks ?? []).map((p) => p.name)), rateReadable: o.rateReadable, required };
    let errors: string[] | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      const prompt = buildPrompt({ ...input, budget: { spent: o.budget.spent(), cap: o.budget.capUsdPerHour }, ...(errors ? { retry: errors } : {}) });
      // The cap holds: refuse a call that could end above it, not only one that starts above it.
      const c = o.budget.check();
      const worst = worstCaseUsd(o.model.id, this.system.length + prompt.length);
      if (!c.ok) return finish({ kind: 'skipped', reason: c.reason, costUsd: cost });
      if (c.spent + worst > c.cap) return finish({ kind: 'skipped', reason: `planner cap: $${c.spent.toFixed(3)} spent of $${c.cap.toFixed(2)} per hour, and one plan can cost up to $${worst.toFixed(3)}`, costUsd: cost });
      let rep: PlanReply;
      try {
        rep = await o.model.call(this.system, prompt, AbortSignal.timeout(PLAN_CALL_MS));
      } catch (e) {
        const m = e instanceof ModelError ? e : toModelError(e);
        return finish({ kind: 'error', reason: `${m.kind}: ${m.message.replace(/\s+/g, ' ').slice(0, 200)}`, costUsd: cost });
      }
      const usd = costUsd(rep.model, rep.usage);
      cost += usd; o.budget.spend(usd); o.agentBudget?.spend(usd);
      tok.input += rep.usage.input; tok.output += rep.usage.output; tok.cacheRead += rep.usage.cacheRead; tok.cacheWrite += rep.usage.cacheWrite;
      span.setAttributes({ 'gen_ai.response.model': rep.model, 'gen_ai.usage.input_tokens': tok.input, 'gen_ai.usage.output_tokens': tok.output, 'gen_ai.usage.cache_read.input_tokens': tok.cacheRead, 'gen_ai.usage.cache_creation.input_tokens': tok.cacheWrite, 'swarm.stop_reason': rep.stopReason, 'swarm.calls': attempt + 1 });
      if (rep.stopReason === 'refusal') return finish({ kind: 'refused', reason: `refused${rep.stopDetails?.category ? ` (${rep.stopDetails.category})` : ''}`, costUsd: cost });
      if (rep.stopReason === 'max_tokens') return finish({ kind: 'truncated', reason: 'the answer hit max_tokens before the plan was complete', costUsd: cost });
      let raw: unknown;
      try { raw = JSON.parse(rep.text); } catch { errors = ['the answer was not valid JSON']; continue; }
      const v = validatePlan(raw, vctx);
      if (!v.ok) { errors = v.errors; span.setAttributes({ [`swarm.rejected_${attempt}`]: capText(v.errors.join(' | '), 500) }); continue; }
      if (v.changed) this.hints.clear();
      for (const t of v.tasks) this.hints.set(t.goal, t);
      this.wantedLooks = v.looks;
      return finish({ kind: 'plan', goals: v.changed ? v.goals : ctx.goals, changed: v.changed, tasks: v.tasks, looks: v.looks, drops: v.drops, note: v.note, costUsd: cost });
    }
    return finish({ kind: 'rejected', reason: `the plan was rejected twice: ${(errors ?? []).join('; ').slice(0, 300)}`, costUsd: cost });
  }
}

/**
 * A charter written as intent only: charters/NAME.json with name, version, text and profile (preferences, targets) and no goal tree;
 * the planner builds the tree. goals may hold a seed tree. Unlike loadCharter this accepts an empty or missing goals list.
 */
export function loadIntent(name: string, dir?: string): Charter {
  if (!NAME.test(name)) throw new Error(`charter "${name}": name must be lowercase letters, digits and dashes`);
  const d = dir ?? path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'charters');
  const file = path.join(d, `${name}.json`);
  let j: any;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`charter "${name}": cannot read ${file} (${(e as Error).message.slice(0, 80)})`); }
  if (j?.name !== name || !Number.isInteger(j.version) || j.version < 1 || !str(j.text)) throw new Error(`charter "${name}": needs name (the file name), version and text`);
  if (j.goals !== undefined && !(Array.isArray(j.goals) && !j.goals.length)) {
    // a seed tree goes through the normal loader
    return loadCharter(name, d);
  }
  return { name, version: j.version, text: j.text, profile: j.profile ?? {}, goals: [], ...(j.owners ? { owners: j.owners } : {}) };
}

export { TICKS_PER_HOUR };
