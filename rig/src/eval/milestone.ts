// Level 3: one agent runs a charter from a fresh map or a save. The agent is the real `swarm agent run` in a child process
// (its own environment: no RCON variables, the model profile only there); the runner watches the game over RCON, polls the
// truth twin of every charter check, and scores from the game and the agent's trace. Costs money: --budget and --billing are required.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, RUNTIME } from '../paths.ts';
import { parseBilling, type Billing } from '../claude-login.ts';
import { sleep } from '../proc.ts';
import { onShutdown } from './shutdown.ts';
import type { MilestoneCase } from './schema.ts';
import type { Slot } from './slots.ts';
import { Player } from '../player.ts';
import { sockPath } from '../client.ts';
import { THREAT_LUA, foldThreat, type Threat, type ThreatSample } from './threat.ts';
import { beliefAgreement, falseDoneAtEnd, earlyDone, finalAgreement, finalUnknown, firstTrue, timeToKnow, loadCharter, nodesOf, poll, record, type Evaluation, type Sample } from './charter-truth.ts';

export type GoalRow = { goal: string; leaf: boolean; truthFirstTick: number | null; agentFirstDoneTick: number | null; agentFinal: string | null; truthFinal: boolean | null };
export type MilestoneResult = {
  pass: boolean; infra: boolean; reason: string; ticks: number; wallMs: number; modelCalls: number; costUsd: number; toolCalls: number; toolFailures: number;
  /** Leaf goals the agent's last evaluation read done by a teammate's word (a count beside the others: a told done still counts as done against server truth). Absent in results from before it was kept. */ toldDone?: number; beliefAgree: number; beliefTotal: number; finalAgree: number; finalTotal: number; /** the same share by end-state truth, for comparison with older results */ finalAgreeEnd: number; falseDoneEnd: number | null; /** scored goals unknown at the agent's last evaluation */ finalUnknown: number; falseDone: number | null; earlyDone: number; earlyLeadS: number | null; timeToKnow: number | null; goals: GoalRow[]; traceId: string | null; outcome: string; threat?: Threat; checks: { check: string; ok: boolean; actual: unknown; expected: string }[];
};

/** What the agent's trace says: model calls and their cost, tool calls and failures, and every goal evaluation with its tick. */
export function readTrace(text: string): { modelCalls: number; costUsd: number; toolCalls: number; toolFailures: number; evals: Evaluation[]; traceId: string | null; /** goals whose verdict at the last evaluation or the charter's end was a teammate's word */ told: string[] } {
  let modelCalls = 0, costUsd = 0, toolCalls = 0, toolFailures = 0, traceId: string | null = null;
  const evals: Evaluation[] = [];
  let told: string[] = [];
  const toldIn = (a: Record<string, unknown>): string[] => Object.entries(a).filter(([k, v]) => k.startsWith('swarm.verdict_source.') && v === 'told').map(([k]) => k.slice(21));
  let ended: Record<string, string> | undefined;
  for (const line of text.split('\n')) {
    let s: any;
    try { s = JSON.parse(line); } catch { continue; }
    if (!s || typeof s.name !== 'string') continue;
    traceId ??= s.traceId ?? null;
    const a = s.attributes ?? {};
    if (s.name.startsWith('chat ')) { modelCalls++; costUsd += Number(a['swarm.cost_usd']) || 0; }
    else if (s.name.startsWith('tool ')) { toolCalls++; if (a['swarm.tool.ok'] === false) toolFailures++; }
    else if (s.name === 'evaluate') {
      const verdicts: Record<string, string> = {};
      for (const [k, v] of Object.entries(a)) if (k.startsWith('swarm.goal.') && typeof v === 'string') verdicts[k.slice(11)] = v.split(':')[0];
      if (a['swarm.final'] === true) for (const [k, v] of Object.entries(a)) if (k.startsWith('swarm.verdict.') && typeof v === 'string') verdicts[k.slice(14)] = v; // the fresh verdict, never the latch
      evals.push({ tick: Number(a['swarm.tick']), verdicts });
      told = toldIn(a);
    } else if (s.name === 'charter') {
      // The agent's last word, written when the charter ends: fresh verdicts, also when the last evaluation was not a final one.
      const verdicts: Record<string, string> = {};
      for (const [k, v] of Object.entries(a)) if (k.startsWith('swarm.verdict.') && typeof v === 'string') verdicts[k.slice(14)] = v;
      if (Object.keys(verdicts).length) { ended = verdicts; told = toldIn(a); }
    }
  }
  if (ended && evals.length) evals.push({ tick: evals[evals.length - 1].tick, verdicts: { ...evals[evals.length - 1].verdicts, ...ended } });
  return { modelCalls, costUsd, toolCalls, toolFailures, evals, traceId, told };
}

/** Settings the agent process never sees: RCON, and the test-only roots of servers and locks. */
export const AGENT_ENV_BLOCKED = /^(FSWARM_RCON|FSWARM_SERVERS_ROOT$|FSWARM_LOCKS_ROOT$)/;

const RELEASE = [...['W', 'A', 'S', 'D', 'E', 'Left Ctrl', 'Left Shift', 'Left Option'].map((key) => ({ op: 'key', key, down: false })), ...[1, 2, 3].map((button) => ({ op: 'mouse_button', button, down: false }))];

/** Who pays for the episodes is said by whoever starts them: neither the plan nor the API credits are used by default. */
export function requireBilling(s: string | undefined): Billing {
  if (s === undefined) throw new Error('a milestone evaluation calls Claude: say who pays, --billing subscription (your Claude plan, up to 50 % of a window) or --billing api (API credits, profile swarm); nothing was started');
  return parseBilling(s);
}
/** The agent's own environment: no RCON settings, and of the API variables only the profile, only with --billing api. */
export function episodeEnv(base: Record<string, string | undefined>, billing: Billing): Record<string, string> {
  const env = Object.fromEntries(Object.entries(base).filter(([k, v]) => v !== undefined && !AGENT_ENV_BLOCKED.test(k) && (billing === 'api' || !k.startsWith('ANTHROPIC_')))) as Record<string, string>;
  if (billing === 'api') env.ANTHROPIC_PROFILE = 'swarm';
  return env;
}

/** The newest trace file of this agent written since `since` (ms). */
function findTrace(agent: string, since: number): string | undefined {
  const dir = path.join(RUNTIME, 'traces');
  if (!fs.existsSync(dir)) return undefined;
  const files = fs.readdirSync(dir).map((d) => path.join(dir, d, agent + '.jsonl')).filter((f) => fs.existsSync(f) && fs.statSync(f).mtimeMs >= since - 2000);
  return files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

/** One episode on an open slot: the agent run, the truth polling, the score. */
export async function attemptMilestone(slot: Slot, c: MilestoneCase, billing: Billing, log: (s: string) => void): Promise<MilestoneResult> {
  const t0 = Date.now();
  const agentCfg = c.agents[0];
  const charter = loadCharter(c.charter);
  const nodes = nodesOf(charter);
  const checks: MilestoneResult['checks'] = [];
  const logOffset = fs.existsSync(slot.serverLog) ? fs.statSync(slot.serverLog).size : 0;
  const samples: Sample[] = [];
  const threats: ThreatSample[] = [];
  const watch = async () => { threats.push(await slot.lua(THREAT_LUA).catch(() => undefined)); };
  try {
    await slot.lua('game.speed = 1 return true');
    // A fresh client answers mouse moves slowly for a while and the agent's own probe gives up after 90 s: probe first, and
    // count the run from the agent's start (the first probe after a join often runs its whole 90 s).
    const up = await slot.player.ready(90_000);
    log(`  client ready: ${up.ok ? 'yes' : 'no (' + up.reason + ')'}`);
    fs.rmSync(path.join(RUNTIME, 'agents', slot.client, 'spend.json'), { force: true }); // the money cap of this episode starts at zero
    const startedAt = Date.now();
    const first = await poll(slot, nodes);
    record(nodes, samples, first);
    const env = episodeEnv(process.env, billing);
    checks.push({ check: 'fair_play_env', ok: !Object.keys(env).some((k) => AGENT_ENV_BLOCKED.test(k)), actual: 'no FSWARM_RCON*, FSWARM_SERVERS_ROOT or FSWARM_LOCKS_ROOT in the agent environment', expected: 'no RCON or test-only root settings reach the agent' });
    const args = ['rig/src/cli.ts', 'agent', 'run', slot.client, '--charter', c.charter, '--model', agentCfg.model, '--cap', String(c.limits.usd), '--max-steps', String(agentCfg.stepsPerTask), '--billing', billing, ...agentCfg.playbooks.flatMap((p) => ['--playbook', p])];
    slot.player.close(); // the agent is the only one on the bridge while it plays
    const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const unregister = onShutdown(() => { child.kill('SIGTERM'); });
    let exited = false;
    const done = new Promise<number | null>((r) => child.on('exit', (code) => { exited = true; r(code); }));
    let overran = false;
    const deadline = Date.now() + c.limits.wallSeconds * 1000;
    let lastTick = first.tick;
    while (!exited) {
      await Promise.race([done, sleep(3000)]);
      if (exited) break;
      const s = await poll(slot, nodes).catch(() => undefined);
      await watch();
      if (s && s.tick - lastTick >= 600) { record(nodes, samples, s); lastTick = s.tick; }
      if (Date.now() > deadline) {
        overran = true;
        child.kill('SIGTERM');
        await Promise.race([done, sleep(10_000)]);
        if (!exited) child.kill('SIGKILL');
        await Promise.race([done, sleep(3000)]);
        break;
      }
    }
    unregister();
    const code = await Promise.race([done, Promise.resolve(null)]);
    slot.player = await Player.connect(sockPath(slot.client), slot.client);
    if (overran) await slot.player.seq(RELEASE).catch(() => {}); // the killed agent may have held keys
    await sleep(1500);
    record(nodes, samples, await poll(slot, nodes));
    await watch();
    const tick1 = samples[samples.length - 1].tick;
    const traceFile = findTrace(slot.client, startedAt);
    const tr = traceFile ? readTrace(fs.readFileSync(traceFile, 'utf8')) : { modelCalls: 0, costUsd: 0, toolCalls: 0, toolFailures: 0, evals: [] as Evaluation[], traceId: null as string | null, told: [] as string[] };
    const urlId = /trace ([0-9a-f]{32})/.exec(out)?.[1] ?? null;
    const traceId = tr.traceId ?? urlId;
    const firsts = firstTrue(nodes, samples);
    const agentFirst: Record<string, number | null> = {}, agentFinal: Record<string, string> = {};
    for (const e of tr.evals) for (const [id, v] of Object.entries(e.verdicts)) { agentFinal[id] = v; if (v === 'done' && agentFirst[id] == null) agentFirst[id] = e.tick; }
    const last = samples[samples.length - 1];
    const goals: GoalRow[] = nodes.map((n) => ({ goal: n.id, leaf: n.leaf, truthFirstTick: firsts[n.id] ?? null, agentFirstDoneTick: agentFirst[n.id] ?? null, agentFinal: agentFinal[n.id] ?? null, truthFinal: n.leaf && n.lua ? (last.truth[n.id] ?? null) : null }));
    const b = beliefAgreement(nodes, samples, tr.evals);
    const lastEval = tr.evals[tr.evals.length - 1];
    const fa = finalAgreement(nodes, last, lastEval, firsts);
    const faEnd = finalAgreement(nodes, last, lastEval);
    const toldDone = nodes.filter((n) => n.leaf && !n.later && tr.told.includes(n.id) && agentFinal[n.id] === 'done').length;
    const fu = finalUnknown(nodes, tr.evals[tr.evals.length - 1]);
    const fd = falseDoneAtEnd(nodes, samples, lastEval, firsts);
    const fdEnd = falseDoneAtEnd(nodes, samples, lastEval);
    const ed = earlyDone(nodes, firsts, tr.evals);
    const ttk = timeToKnow(nodes, firsts, tr.evals);
    const twins = nodes.filter((n) => n.leaf && n.lua && !n.later);
    const missing = twins.filter((n) => firsts[n.id] === null).map((n) => n.id);
    const noTwin = nodes.filter((n) => n.leaf && !n.lua && !n.later).map((n) => n.id);
    const fresh = fs.existsSync(slot.serverLog) ? fs.readFileSync(slot.serverLog, 'utf8').slice(logOffset) : '';
    const desync = fresh.split('\n').filter((l) => /desync/i.test(l));
    checks.push({ check: 'final_evaluation', ok: fd !== null, actual: fd === null ? 'the agent made no evaluation before the run ended (killed, capped or wall limit)' : 'a final evaluation exists', expected: 'a final evaluation, so false done at the end is scored' });
    checks.push({ check: 'no_desync', ok: !desync.length, actual: desync.slice(0, 2), expected: 'no desync line in the server log' });
    checks.push({ check: 'goals_by_truth', ok: missing.length === 0 && twins.length > 0, actual: { missing, noTwin }, expected: 'every charter goal with a truth twin held at some sample' });
    checks.push({ check: 'cost_within_limit', ok: tr.costUsd <= c.limits.usd, actual: tr.costUsd, expected: `at most ${c.limits.usd} USD` });
    checks.push({ check: 'wall_within_limit', ok: !overran, actual: Math.round((Date.now() - startedAt) / 1000), expected: `at most ${c.limits.wallSeconds} s` });
    const outcome = out.split('\n').find((l) => l.trim()) ?? '(no output)';
    log(`  agent exit ${code}, ${tr.modelCalls} model calls, $${tr.costUsd.toFixed(4)}, final agreement ${fa.agree}/${fa.total}, done by a teammate's word ${toldDone}, false done at end ${fd ?? 'null (no final evaluation: gate failed)'}, early done ${ed.count}, time to know ${ttk.median ?? '-'} ticks, goals by truth ${twins.length - missing.length}/${twins.length}; ${outcome.slice(0, 160)}`);
    const bad = checks.find((k) => !k.ok);
    return {
      pass: !bad, infra: !traceFile && code !== 0 && tr.modelCalls === 0, reason: bad ? `${bad.check}: ${JSON.stringify(bad.actual)}` : '', ticks: tick1 - first.tick, wallMs: Date.now() - startedAt,
      modelCalls: tr.modelCalls, costUsd: tr.costUsd, toolCalls: tr.toolCalls, toolFailures: tr.toolFailures, beliefAgree: b.agree, beliefTotal: b.total, finalAgree: fa.agree, finalTotal: fa.total, finalAgreeEnd: faEnd.agree, falseDoneEnd: fdEnd, finalUnknown: fu.unknown, toldDone, falseDone: fd, earlyDone: ed.count, earlyLeadS: ed.medianLeadS, timeToKnow: ttk.median, goals, traceId, outcome, threat: foldThreat(threats), checks,
    };
  } catch (e) {
    await slot.player.seq(RELEASE).catch(() => {});
    return { pass: false, infra: true, reason: 'infra: ' + (e as Error).message, ticks: 0, wallMs: Date.now() - t0, modelCalls: 0, costUsd: 0, toolCalls: 0, toolFailures: 0, beliefAgree: 0, beliefTotal: 0, finalAgree: 0, finalTotal: 0, finalAgreeEnd: 0, falseDoneEnd: 0, finalUnknown: 0, falseDone: 0, earlyDone: 0, earlyLeadS: null, timeToKnow: null, goals: [], traceId: null, outcome: '', checks };
  }
}

// ---------- money: the cost guard and the monthly ledger ----------

export const LEDGER = (): string => process.env.FSWARM_EVAL_SPEND ?? path.join(RUNTIME, 'eval/spend.json');
export const MONTHLY_CAP_USD = 30;
const monthKey = (d = new Date()): string => d.toISOString().slice(0, 7);

export function monthSpent(file = LEDGER(), now = new Date()): number {
  try { return Number(JSON.parse(fs.readFileSync(file, 'utf8'))[monthKey(now)]) || 0; } catch { return 0; }
}
export function addSpend(usd: number, file = LEDGER(), now = new Date()): void {
  let j: Record<string, number> = {};
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* new ledger */ }
  j[monthKey(now)] = Math.round(((Number(j[monthKey(now)]) || 0) + usd) * 1e6) / 1e6;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(j, null, 2) + '\n');
}

/** The money guard shared by the parallel workers of one suite. A worker reserves an episode's expected cost in one synchronous step
 *  before it starts the episode, so eight workers asking at once cannot all see the same unspent budget; settle() swaps the
 *  reservation for the actual cost and writes it to the month's ledger. The month is rechecked in the same step. The reservation
 *  lives in this process only: two suites at once are guarded by the ledger, not by each other's reservations. */
export class BudgetGuard {
  spent = 0;
  reserved = 0;
  private budget: number;
  private month: () => number;
  private add: (usd: number) => void;
  private cap: number;
  constructor(budget: number, month: () => number = monthSpent, add: (usd: number) => void = addSpend, cap = MONTHLY_CAP_USD) {
    this.budget = budget; this.month = month; this.add = add; this.cap = cap;
  }
  /** True and reserved, or false with the reason in `why`. */
  reserve(expectUsd: number): { ok: true } | { ok: false; why: string } {
    if (this.spent + this.reserved + expectUsd > this.budget) return { ok: false, why: `spent ${this.spent.toFixed(4)} USD plus ${this.reserved.toFixed(4)} reserved plus the estimate ${expectUsd} is over --budget ${this.budget}` };
    if (this.month() + this.reserved + expectUsd > this.cap) return { ok: false, why: `this month's ledger ${this.month().toFixed(2)} USD plus ${this.reserved.toFixed(4)} reserved plus the estimate ${expectUsd} is over the ${this.cap} USD cap` };
    this.reserved += expectUsd;
    return { ok: true };
  }
  /** Ends a reservation: the actual cost (0 for an episode that never ran) replaces the estimate. */
  settle(expectUsd: number, actualUsd: number): void {
    this.reserved = Math.max(0, this.reserved - expectUsd);
    this.spent += actualUsd;
    if (actualUsd > 0) this.add(actualUsd);
  }
}

/** Refuses a suite whose estimate (jobs times each case's expected cost) is over --budget or over what is left of the month. */
export function checkBudget(jobs: { expectUsd: number }[], budget: number | undefined, spentMonth = monthSpent()): number {
  const est = jobs.reduce((t, j) => t + j.expectUsd, 0);
  if (budget === undefined) throw new Error('a milestone suite costs money: give --budget USD');
  if (!(budget > 0)) throw new Error('--budget must be above 0');
  if (est > budget) throw new Error(`estimated cost ${est.toFixed(2)} USD over ${jobs.length} episode(s) is over --budget ${budget} USD: nothing was started`);
  if (spentMonth + est > MONTHLY_CAP_USD) throw new Error(`estimated cost ${est.toFixed(2)} USD plus ${spentMonth.toFixed(2)} USD already spent this month is over the ${MONTHLY_CAP_USD} USD cap`);
  return est;
}
