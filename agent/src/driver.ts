// The charter driver: hands the operator the next unfinished goal, lets it work one task, checks the goal
// from what the agent has looked at (Memory), and repeats until the charter is done or the run must stop.
// Pure logic: the task runner, the Memory, the game clock and the tracer are passed in.
import type { Memory } from '../../rig/src/memory.ts';
import { evaluate, next, type Charter, type Goal, type GameEvent, type Results, type Verdict } from './goals.ts';
import type { Outcome, StopCause } from './loop.ts';
import type { Span, Tracer } from './trace.ts';

export const MAX_ATTEMPTS = 3;
const REPORT_CHARS = 400;

/** Runs one task for this goal text. It must open its task span through the tracer it is given. */
export type RunOne = (goal: string, tracer: Tracer) => Promise<Outcome>;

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
};

export type GoalLine = { id: string; title: string; depth: number; status: Verdict['status']; reason: string };

export type CharterResult = {
  outcome: 'complete' | 'stuck' | 'stopped';
  /** Why it ended: the last report for stuck, the stop reason and detail for stopped. */
  detail: string;
  stopReason?: StopCause;
  goals: GoalLine[];
  tasks: number;
  steps: number;
  costUsd: number;
};

/** How a goal's check reads in plain words. */
export function howChecked(g: Goal): string {
  const c = g.check;
  if (!c) return 'when all its parts are done';
  if (c.kind === 'event') {
    const where = Object.entries(c.where ?? {}).map(([k, v]) => `${k} ${JSON.stringify(v)}`).join(', ');
    return `when the game records the event "${c.name}"${where ? ` (${where})` : ''}`;
  }
  if (c.kind === 'rate') return `when production statistics show ${c.item} at ${c.perMinute} per minute over ${c.windowMinutes} minutes (not checkable yet)`;
  if (c.is === 'inventory_at_least') return `when you have looked at your inventory and it holds at least ${c.count} ${c.item}`;
  if (c.is === 'seen_at_least') return `when you have looked around and seen at least ${c.count} ${c.entity}`;
  return `when you have looked at a ${c.entity} and its status is ${c.status}`;
}

/** The goal text one task gets. Nothing from earlier tasks except the short last-attempt line. */
export function goalText(charter: Charter, goal: Goal, verdict: Verdict | undefined, lastReport?: string): string {
  const profile = Object.entries(charter.profile).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`).join('; ');
  const lines = [
    `Charter ${charter.name} v${charter.version}: ${charter.text}`,
    ...(profile ? [`Profile: ${profile}`] : []),
    `Your goal now: ${goal.title}`,
    `It counts as done ${howChecked(goal)}. Only what you have looked at counts, so look before you finish.`,
  ];
  if (verdict?.status === 'unknown' && verdict.look) lines.push(`Right now it is unknown (${verdict.reason}); the look ${verdict.look} would settle it.`);
  else if (verdict) lines.push(`Right now: ${verdict.reason}.`);
  if (lastReport !== undefined) lines.push(lastReport ? `last attempt reported: ${lastReport}` : 'last attempt ended without a report');
  lines.push('Finish with a short report of what you did and saw. If you cannot go on, start the report with PROBLEM.');
  return lines.join('\n');
}

const flatten = (gs: Goal[], depth = 0): { g: Goal; depth: number }[] =>
  gs.flatMap((g) => [{ g, depth }, ...flatten(g.children ?? [], depth + 1)]);

export async function runCharter(o: DriverOptions): Promise<CharterResult> {
  const { charter, memory, events } = o;
  const maxAttempts = o.limits?.maxAttempts ?? MAX_ATTEMPTS;
  const nodes = flatten(charter.goals);
  const latched = new Map<string, Verdict>();
  const attempts = new Map<string, number>();
  const reports = new Map<string, string>();
  const doneCount = (r: Results) => nodes.filter((n) => r.get(n.g.id)?.status === 'done').length;

  const span = o.tracer.startSpan('charter', { attributes: {
    'swarm.agent': o.agent, 'swarm.charter': charter.name, 'swarm.charter_version': charter.version, 'swarm.goals_total': nodes.length,
  } });
  // Task spans the runner opens without a parent hang under the charter span.
  const tracer: Tracer = { startSpan: (name, opts) => o.tracer.startSpan(name, { ...opts, parent: opts?.parent ?? span }) };

  // Evaluate from Memory; a goal that was ever done stays done (later work may consume what was seen).
  const check = async (): Promise<Results> => {
    const tick = await o.clock.tick();
    const raw = evaluate(charter, { memory, events, tick });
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
    const ev = o.tracer.startSpan('evaluate', { parent: span, attributes: {
      'swarm.goals_done': doneCount(out), 'swarm.goals_total': nodes.length, 'swarm.tick': tick
    } });
    for (const n of nodes) { const v = out.get(n.g.id)!; ev.setAttributes({ [`swarm.goal.${n.g.id}`]: `${v.status}: ${v.reason}` }); }
    ev.end();
    return out;
  };
  const lines = (r: Results): GoalLine[] => nodes.map((n) => ({ id: n.g.id, title: n.g.title, depth: n.depth, ...(r.get(n.g.id) ?? { status: 'unknown' as const, reason: 'not evaluated' }) }));

  let tasks = 0, steps = 0, costUsd = 0;
  let results: Results = new Map();
  const end = (outcome: CharterResult['outcome'], detail: string, stopReason?: StopCause): CharterResult => {
    span.setAttributes({ 'swarm.outcome': outcome, 'swarm.tasks': tasks, 'swarm.steps': steps, 'swarm.cost_usd': costUsd, 'swarm.goals_done': doneCount(results) });
    for (const n of nodes) { const v = results.get(n.g.id); if (v) span.setAttributes({ [`swarm.goal.${n.g.id}`]: `${v.status}: ${v.reason}` }); }
    if (outcome === 'complete') span.setStatus('OK'); else span.setStatus('ERROR', `${outcome}: ${detail}`);
    span.end();
    return { outcome, detail, ...(stopReason ? { stopReason } : {}), goals: lines(results), tasks, steps, costUsd };
  };

  try {
    for (;;) {
      const goal = next(charter, (results = await check()));
      if (!goal) return end('complete', `all ${nodes.length} goals done`);
      const n = attempts.get(goal.id) ?? 0;
      if (n >= maxAttempts) {
        return end('stuck', `${goal.id} not done after ${n} attempts; last report: ${reports.get(goal.id) || 'the last attempt ended without a report'}`);
      }
      const out = await o.runOne(goalText(charter, goal, results.get(goal.id), reports.get(goal.id)), tracer);
      tasks++; steps += out.steps; costUsd += out.costUsd;
      attempts.set(goal.id, n + 1);
      if (out.kind === 'stopped') {
        results = await check();
        return end('stopped', `${out.reason}: ${out.detail}`, out.reason);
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

/** The lines the CLI prints. The first starts with complete, stuck or stopped. */
export function describeCharter(r: CharterResult, charter: Charter, traceFile: string): string[] {
  const head = r.outcome === 'complete' ? `complete: charter ${charter.name} v${charter.version}, ${r.detail}`
    : r.outcome === 'stuck' ? `stuck: ${r.detail}` : `stopped (${r.stopReason}): ${r.detail.slice(r.detail.indexOf(': ') + 2)}`;
  return [head, ...r.goals.map((g) => `${'  '.repeat(g.depth)}[${g.status}] ${g.id}: ${g.reason}`),
    `tasks ${r.tasks}, steps ${r.steps}, cost $${r.costUsd.toFixed(4)}`, `trace ${traceFile}`];
}
