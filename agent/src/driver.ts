// The charter driver: hands the operator the next unfinished goal, lets it work one task, checks the goal
// from what the agent has looked at (Memory), and repeats until the charter is done or the run must stop.
// Pure logic: the task runner, the Memory, the game clock and the tracer are passed in.
import type { Memory } from '../../rig/src/memory.ts';
import { frameFor, type Frame } from '../../rig/src/production.ts';
import { evaluate, latchOf, next, rateFrames, type Charter, type Goal, type GameEvent, type Results, type Verdict } from './goals.ts';
import type { Outcome, StopCause } from './loop.ts';
import type { Span, Tracer } from './trace.ts';
import type { Planner, PlanEvent, TaskOutcome } from './planner.ts';

export const MAX_ATTEMPTS = 3;
/** Plans one run may ask for, a stop against a planner that keeps changing the tree. */
export const MAX_REPLANS = 30;
const REPORT_CHARS = 400;

/** Runs one task for this goal text. It must open its task span through the tracer it is given. */
export type RunOne = (goal: string, tracer: Tracer, hooks: TaskHooks) => Promise<Outcome>;
/** Passed to runTask as afterTool: after each look the driver evaluates the charter, latches what is done, and stops the task when its goal is. */
export type TaskHooks = { afterTool(tool: string): Promise<'stop' | void> };

export type DriverOptions = {
  agent: string;
  charter: Charter;
  memory: Memory;
  /** Recorded game events; the driver appends goal_done. */
  events: GameEvent[];
  runOne: RunOne;
  /** The game tick, for fact ages and deadlines. */
  clock: { tick(): Promise<number> };
  tracer: Tracer;
  limits?: { maxAttempts?: number };
  /** Makes the production look for these frames (the gesture: open the statistics window, pick the frame). Called before a run is called complete. */
  lookProduction?: (frames: Frame[]) => Promise<void>;
  /** The planner rung (swarm agent run --planner). Without it the charter's tree is walked as written. */
  planner?: Pick<Planner, 'due' | 'plan' | 'ownerChanged' | 'hint'>;
};

export type GoalLine = { id: string; title: string; depth: number; status: Verdict['status']; reason: string };

/** What the operator declared with finish_task, next to what the checks said right after that task. */
export type Claim = { goal: string; status: 'done' | 'blocked'; reason: string; check: Verdict['status']; checkReason: string };

export type CharterResult = {
  /** blocked: the operator declared a goal blocked. stopped: budget, timeout, refusal or model error (a task that hit its step cap is not one). */
  outcome: 'complete' | 'stuck' | 'blocked' | 'stopped';
  /** Why it ended: the last report for stuck, the claim for blocked, the stop reason and detail for stopped. */
  detail: string;
  stopReason?: StopCause;
  goals: GoalLine[];
  tasks: number;
  steps: number;
  costUsd: number;
  claims: Claim[];
  /** Tasks that ended at their step cap. They count as attempts, not as errors. */
  capped: number;
};

/** How a goal's check reads in plain words. */
export function howChecked(g: Goal): string {
  const s = howCheck(g);
  return g.sustainMinutes ? `${s}, and it still holds after ${g.sustainMinutes} game minutes of looking again (the wait tool lets time pass)` : s;
}
function howCheck(g: Goal): string {
  const c = g.check;
  if (!c) return 'when all its parts are done';
  if (c.kind === 'event') {
    const where = Object.entries(c.where ?? {}).map(([k, v]) => `${k} ${JSON.stringify(v)}`).join(', ');
    return `when the game records the event "${c.name}"${where ? ` (${where})` : ''}`;
  }
  if (c.kind === 'rate') return `when the production window (look_production, time frame ${frameFor(c.windowMinutes) ?? 'none: at most 60 minutes'}) shows ${c.item} made at ${c.perMinute} per minute or more`;
  if (c.is === 'output_into') return `when you have looked at ${c.count} ${c.entity} (hover each)${c.on ? ` that mines ${c.on} and` : ''} whose output arrow points into a ${c.into.join(' or ')}`;
  if (c.is === 'on_resource') return `when you have looked at ${c.count} ${c.entity} (hover each) and it is mining ${c.resource}`;
  if (c.is === 'has_fuel') return `when you have looked at ${c.count} ${c.entity} (hover each) and each holds ${(c.min ?? 1) > 1 ? `at least ${c.min}` : 'some'} fuel`;
  if (c.is === 'holds_item') return `when you have looked at ${c.count} ${c.entity} (hover each) and each holds at least ${c.min} ${c.item}`;
  if (c.is === 'working_count') return `when you have looked at ${c.count} ${c.entity} (hover each) and its status is working`;
  if (c.is === 'research') return c.state === 'done' ? `when the research screen (look_technologies) shows ${c.tech} researched` : `when ${c.tech} is being researched or queued (look_technologies or look_research)`;
  if (c.is === 'inventory_at_least') return `when you have looked at your inventory and it holds at least ${c.count} ${c.item}`;
  if (c.is === 'seen_at_least') return `when you have looked around and seen at least ${c.count} ${c.entity}`;
  return `when you have looked at a ${c.entity} and its status is ${c.status}`;
}

/** The goal text one task gets. Nothing from earlier tasks except the short last-attempt line. */
export function goalText(charter: Charter, goal: Goal, verdict: Verdict | undefined, lastReport?: string, outline?: string[]): string {
  const profile = Object.entries(charter.profile).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`).join('; ');
  const lines = [
    `Charter ${charter.name} v${charter.version}: ${charter.text}`,
    ...(profile ? [`Profile: ${profile}`] : []),
    ...(outline?.length ? ['The charter expects these goals, in this order (x = done):', ...outline] : []),
    `Your goal now: ${goal.title}`,
    `It counts as done ${howChecked(goal)}. Only what you have looked at counts, so look before you finish.`,
  ];
  if (verdict?.status === 'unknown' && verdict.look) lines.push(`Right now it is unknown (${verdict.reason}); the look ${verdict.look} would settle it.`);
  else if (verdict) lines.push(`Right now: ${verdict.reason}.`);
  if (lastReport !== undefined) lines.push(lastReport ? `last attempt reported: ${lastReport}` : 'last attempt ended without a report');
  lines.push('When you are done, or cannot go on, call finish_task with status done or blocked and a short reason (what you did and saw; for blocked, what stops you). Your claim is recorded next to what the checks say, and the task stops there. The task also ends by itself when the check turns done after one of your looks.');
  return lines.join('\n');
}

const flatten = (gs: Goal[], depth = 0, later = false): { g: Goal; depth: number; later: boolean }[] =>
  gs.flatMap((g) => { const l = later || !!g.later; return [{ g, depth, later: l }, ...flatten(g.children ?? [], depth + 1, l)]; });

/** "all 6 goals done (5 tasks, 1 milestones)": counts the goals the tree lists, later ones apart. */
function completeText(nodes: { g: Goal; later: boolean }[]): string {
  const now = nodes.filter((n) => !n.later), later = nodes.length - now.length;
  const part = `${now.filter((n) => n.g.kind === 'task').length} tasks, ${now.filter((n) => n.g.kind === 'milestone').length} milestones`;
  return later ? `all ${now.length} goals not marked later done (${part}); ${later} later goals open` : `all ${now.length} goals done (${part})`;
}

const FINAL = 'final-check';

export async function runCharter(o: DriverOptions): Promise<CharterResult> {
  const { memory, events } = o;
  let charter = o.charter; // the planner may replace the tree
  const maxAttempts = o.limits?.maxAttempts ?? MAX_ATTEMPTS;
  let nodes = flatten(charter.goals);
  const latched = new Map<string, Verdict>();
  const since = new Map<string, number>();
  const attempts = new Map<string, number>();
  const reports = new Map<string, string>();
  const blockedBy = new Map<string, string>(); // the reason of the last blocked claim on a goal, cleared by any other attempt
  const doneCount = (r: Results) => nodes.filter((n) => r.get(n.g.id)?.status === 'done').length;
  // Checks that are true only now (fuel, working, where a drill drops) are read again, with fresh looks, before the run is complete.
  const finalsOf = () => nodes.filter((n) => !n.later && n.g.check && latchOf(n.g.check) === 'final').map((n) => n.g);
  let finals = finalsOf();

  const span = o.tracer.startSpan('charter', { attributes: {
    'swarm.agent': o.agent, 'swarm.charter': charter.name, 'swarm.charter_version': charter.version, 'swarm.goals_total': nodes.length,
  } });
  // Task spans the runner opens without a parent hang under the charter span.
  const tracer: Tracer = { startSpan: (name, opts) => o.tracer.startSpan(name, { ...opts, parent: opts?.parent ?? span }), ...(o.tracer.record ? { record: o.tracer.record } : {}) };

  // Evaluate from Memory. A goal whose check is latched stays done once it was; final ones are also kept in live (the verdict now).
  let live: Results = new Map();
  const check = async (quiet = false): Promise<Results> => {
    const tick = await o.clock.tick();
    const raw = evaluate(charter, { memory, events, tick, since });
    live = raw;
    const out: Results = new Map();
    const settle = (g: Goal): Verdict => {
      const kids = (g.children ?? []).map(settle);
      let v = latched.get(g.id) ?? raw.get(g.id)!;
      if (!latched.has(g.id) && !g.check && kids.length && kids.every((k) => k.status === 'done')) v = { status: 'done', reason: `all ${kids.length} done` };
      if (v.status === 'done' && !latched.has(g.id)) {
        latched.set(g.id, v);
        events.push({ tick, name: 'goal_done', data: { id: g.id } });
      }
      out.set(g.id, v);
      return v;
    };
    for (const g of charter.goals) settle(g);
    if (!quiet) {
      const ev = o.tracer.startSpan('evaluate', { parent: span, attributes: {
        'swarm.goals_done': doneCount(out), 'swarm.goals_total': nodes.length, 'swarm.tick': tick,
        'swarm.finals_open': finalsOpen().length,
      } });
      for (const n of nodes) { const v = out.get(n.g.id)!; ev.setAttributes({ [`swarm.goal.${n.g.id}`]: `${v.status}: ${v.reason}` }); }
      ev.end();
    }
    return out;
  };
  const finalsOpen = () => finals.filter((g) => live.get(g.id)?.status !== 'done');
  const lines = (r: Results): GoalLine[] => nodes.map((n) => ({ id: n.g.id, title: n.g.title, depth: n.depth, ...(r.get(n.g.id) ?? { status: 'unknown' as const, reason: 'not evaluated' }) }));
  const outline = (r: Results) => nodes.filter((n) => n.g.check && !n.later).map((n) => `${'  '.repeat(Math.max(0, n.depth - 1))}[${r.get(n.g.id)?.status === 'done' ? 'x' : ' '}] ${n.g.title}`);

  let tasks = 0, steps = 0, costUsd = 0, capped = 0;
  const claims: Claim[] = [];
  let results: Results = new Map();
  const end = (outcome: CharterResult['outcome'], detail: string, stopReason?: StopCause): CharterResult => {
    span.setAttributes({ 'swarm.outcome': outcome, 'swarm.tasks': tasks, 'swarm.steps': steps, 'swarm.cost_usd': costUsd, 'swarm.goals_done': doneCount(results), 'swarm.capped_tasks': capped });
    for (const n of nodes) { const v = results.get(n.g.id); if (v) span.setAttributes({ [`swarm.goal.${n.g.id}`]: `${v.status}: ${v.reason}` }); }
    for (const c of claims) span.setAttributes({ [`swarm.claim.${c.goal}`]: `${c.status}: ${c.reason} | check ${c.check}: ${c.checkReason}` });
    if (outcome === 'complete') span.setStatus('OK'); else span.setStatus('ERROR', `${outcome}: ${detail}`);
    span.end();
    return { outcome, detail, ...(stopReason ? { stopReason } : {}), goals: lines(results), tasks, steps, costUsd, claims, capped };
  };
  const finalGoal: Goal = { id: FINAL, title: 'Final check', kind: 'task' };
  const finalText = () => [
    `Charter ${charter.name} v${charter.version}: ${charter.text}`,
    'Final check: every goal below was true once, but these are true only right now. Look at each one again now (hover each machine, open the chest), fix what is no longer true, and look again. The run is complete only when all of them hold at the same time.',
    ...finalsOpen().map((g) => `- ${g.title} (it counts when ${howChecked(g)}); now: ${live.get(g.id)?.reason ?? 'not looked at'}`),
    ...(reports.get(FINAL) ? [`last attempt reported: ${reports.get(FINAL)}`] : []),
    'When you are done, or cannot go on, call finish_task with status done or blocked and a short reason. The task also ends by itself when everything holds after one of your looks.',
  ].join('\n');

  // The planner rung: asked at the start, on a finished milestone, a blocked or exhausted goal, an owner instruction, and every N game minutes.
  const outcomes: TaskOutcome[] = [];
  const seenMilestones = new Set<string>();
  let replans = 0;
  /** True when the planner was asked and changed the tree; the goal's attempts then start again. */
  const replan = async (ev: PlanEvent, goalId?: string): Promise<boolean> => {
    const p = o.planner;
    if (!p || replans >= MAX_REPLANS) return false;
    const tick = await o.clock.tick();
    if (!p.due(ev, tick)) return false;
    replans++;
    const r = await p.plan(ev, { goals: charter.goals, results, outcomes, tick, parent: span });
    costUsd += r.costUsd;
    if (r.kind !== 'plan' || !r.changed) return false;
    charter = { ...charter, goals: r.goals };
    nodes = flatten(charter.goals);
    finals = finalsOf();
    if (goalId) attempts.delete(goalId);
    span.setAttributes({ 'swarm.goals_total': nodes.length, 'swarm.replans': replans });
    results = await check();
    return true;
  };
  const newMilestones = () => nodes.filter((n) => n.g.kind === 'milestone' && results.get(n.g.id)?.status === 'done' && !seenMilestones.has(n.g.id)).map((n) => { seenMilestones.add(n.g.id); return n.g.id; });

  try {
    results = await check();
    await replan('start');
    newMilestones();
    for (;;) {
      if (o.planner) await replan(o.planner.ownerChanged() ? 'owner_instruction' : 'tick');
      let goal = next(charter, results);
      const final = !goal;
      if (!goal) {
        const frames = rateFrames(charter);
        if (o.lookProduction && frames.length) { await o.lookProduction(frames); results = await check(); }
        if (!finalsOpen().length) return end('complete', completeText(nodes));
        goal = finalGoal;
      }
      const n = attempts.get(goal.id) ?? 0;
      if (n >= maxAttempts) {
        if (goal.id !== FINAL && await replan('attempts_exhausted', goal.id)) continue;
        if (blockedBy.has(goal.id)) return end('blocked', `${goal.id}: ${blockedBy.get(goal.id)} (declared blocked in ${n} attempts)`);
        return end('stuck', `${goal.id} not done after ${n} attempts; last report: ${reports.get(goal.id) || 'the last attempt ended without a report'}`);
      }
      const hint = final ? undefined : o.planner?.hint(goal.id);
      const text = final ? finalText() : goalText(charter, goal, results.get(goal.id), reports.get(goal.id), outline(results))
        + (hint ? `\nThe planner chose this goal now because: ${hint.reason}${hint.playbooks.length ? ` (playbooks that apply: ${hint.playbooks.join(', ')})` : ''}.` : '');
      const hooks: TaskHooks = { afterTool: async (tool) => {
        if (!tool.startsWith('look_')) return; // only a look adds a fact
        const r = await check(true);
        return (final ? finalsOpen().length === 0 : r.get(goal!.id)?.status === 'done') ? 'stop' : undefined;
      } };
      const out = await o.runOne(text, tracer, hooks);
      tasks++; steps += out.steps; costUsd += out.costUsd;
      attempts.set(goal.id, n + 1);
      blockedBy.delete(goal.id);
      results = await check(); // after every task, so a claim is recorded next to what the checks say
      if (o.planner) outcomes.push({ goal: goal.id, status: out.kind === 'stopped' ? 'capped' : out.claim ? out.claim.status : 'ended', reason: (out.kind === 'stopped' ? `stopped: ${out.detail}` : out.claim ? out.claim.reason : out.text).replace(/\s+/g, ' ').slice(0, 300) });
      if (out.kind === 'done' && newMilestones().length) await replan('milestone_done');
      if (out.kind === 'stopped') {
        if (out.reason === 'max_steps') { // the task used its steps: an attempt like any other, not an error
          capped++;
          reports.set(goal.id, `the last attempt reached its limit of ${out.steps} steps without finishing`);
          continue;
        }
        return end('stopped', `${out.reason}: ${out.detail}`, out.reason);
      }
      if (out.claim) {
        const v: Verdict = final ? (finalsOpen().length ? { status: 'not_done', reason: `still open: ${finalsOpen().map((g) => g.id).join(', ')}` } : { status: 'done', reason: 'all final checks hold' }) : results.get(goal.id)!;
        const claim: Claim = { goal: goal.id, status: out.claim.status, reason: out.claim.reason, check: v.status, checkReason: v.reason };
        claims.push(claim);
        o.tracer.startSpan('claim', { parent: span, attributes: {
          'swarm.goal_id': goal.id, 'swarm.claim_status': claim.status, 'swarm.claim_reason': claim.reason.slice(0, 500), 'swarm.check_status': v.status, 'swarm.check_reason': v.reason,
        } }).end();
        if (claim.status === 'blocked') {
          // One attempt like any other: the next one is shown the reason; at the attempt limit the run ends as blocked.
          blockedBy.set(goal.id, claim.reason);
          reports.set(goal.id, `you declared this blocked: ${claim.reason.slice(0, REPORT_CHARS)}`);
          if (goal.id !== FINAL) await replan('task_blocked', goal.id);
          continue;
        }
        reports.set(goal.id, v.status === 'done' ? claim.reason.slice(0, REPORT_CHARS)
          : `you declared this done, but the check says ${v.status}: ${v.reason}${v.look ? ` (${v.look} would settle it)` : ''}`);
        continue;
      }
      reports.set(goal.id, out.text.replace(/\s+/g, ' ').trim().slice(0, REPORT_CHARS));
    }
  } catch (e) {
    span.setAttributes({ 'swarm.tasks': tasks });
    span.setStatus('ERROR', (e as Error).message);
    span.end();
    throw e;
  }
}

/** The lines the CLI prints. The first starts with complete, stuck, blocked or stopped. */
export function describeCharter(r: CharterResult, charter: Charter, traceFile: string): string[] {
  const head = r.outcome === 'complete' ? `complete: charter ${charter.name} v${charter.version}, ${r.detail}`
    : r.outcome === 'stuck' ? `stuck: ${r.detail}` : r.outcome === 'blocked' ? `blocked: the operator declared ${r.detail}`
      : `stopped (${r.stopReason}): ${r.detail.slice(r.detail.indexOf(': ') + 2)}`;
  return [head, ...r.goals.map((g) => `${'  '.repeat(g.depth)}[${g.status}] ${g.id}: ${g.reason}`),
    ...r.claims.map((c) => `claim ${c.goal}: ${c.status} (${c.reason.slice(0, 200)}); the check says ${c.check}: ${c.checkReason}`),
    `tasks ${r.tasks}${r.capped ? ` (${r.capped} at the step limit)` : ''}, steps ${r.steps}, cost $${r.costUsd.toFixed(4)}`, `trace ${traceFile}`];
}
